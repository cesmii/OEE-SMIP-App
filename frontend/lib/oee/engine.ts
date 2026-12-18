import { z } from "zod";

import type { CountSignal, MachineConfig, MetricKey } from "./config";
import { bindingsFor, metricKeys, readPointer } from "./config";
import type { TimeWindow } from "./signals";
import { countTotal, plannedIntervals, stateTotals } from "./signals";
import { reportingWindow } from "./time";
import type { VQT } from "../i3x/types";



export type OeeStatus = "valid" | "incomplete" | "invalid" | "stale";
export interface OeeResult {
  metrics: Record<MetricKey, number | null>;
  status: OeeStatus;
  issues: string[];
  inputs: Record<string, unknown>;
  timestamp?: string;
  periodStart?: string;
  periodEnd?: string;
}

const emptyMetrics = (): OeeResult["metrics"] => ({
  availability: null,
  performance: null,
  quality: null,
  oee: null,
});

/** Pure calculation boundary. Operates identically in a browser, worker, or service. */
export function evaluateOee(
  machine: MachineConfig,
  values: Map<string, VQT>,
  now = new Date(),
): OeeResult {
  const { result, fail } = makeResult();
  if(machine.mode === "signals") {
    fail("incomplete", "Signals mode is evaluated from history; see evaluateSignals");
    return result;
  }
  const timestamps: number[] = [];
  for(const [ key, binding ] of bindingsFor(machine)) {
    const sample = values.get(binding.elementId);
    const value = sample ? readPointer(sample.value, binding.path) : undefined;
    result.inputs[key] = value;
    if(value === null || value === undefined) {
      fail("incomplete", `${key}: no value`);
      continue;
    }
    if(sample?.quality !== "Good") {
      fail("invalid", `${key}: quality is ${sample?.quality ?? "unknown"}`);
      continue;
    }
    const timestamp = Date.parse(sample.timestamp);
    if(!Number.isFinite(timestamp) || timestamp > now.getTime() + 5000) {
      fail("invalid", `${key}: invalid or future timestamp`);
      continue;
    }
    if(!binding.static) {
      timestamps.push(timestamp);
      if(now.getTime() - timestamp > machine.staleAfterSeconds * 1000)
        fail("stale", `${key}: source data is stale`);
    }
  }
  if(timestamps.length) {
    result.timestamp = new Date(Math.min(...timestamps)).toISOString();
    if(
      Math.max(...timestamps) - Math.min(...timestamps)
      > machine.maxSkewSeconds * 1000
    )
      fail(
        "invalid",
        "Source timestamps are too far apart to form one OEE snapshot",
      );
  }
  const { periodStart, periodEnd } = result.inputs;
  const timestampSchema = z.string().datetime({ offset: true });
  if(
    typeof periodStart === "string"
    && typeof periodEnd === "string"
    && timestampSchema.safeParse(periodStart).success
    && timestampSchema.safeParse(periodEnd).success
  ) {
    const start = Date.parse(periodStart);
    const end = Date.parse(periodEnd);
    const window = reportingWindow(now, machine.timeZone, machine.dayStart);
    if(
      !Number.isFinite(start)
      || !Number.isFinite(end)
      || start !== window.start.getTime()
      || end <= start
      || end > now.getTime() + 5000
      || end > window.end.getTime()
    ) {
      fail(
        "invalid",
        "The source reporting period does not match the machine's current production day",
      );
    } else {
      result.periodStart = periodStart;
      result.periodEnd = periodEnd;
      if(now.getTime() - end > machine.staleAfterSeconds * 1000)
        fail("stale", "The source reporting period has not advanced");
    }
  } else if(periodStart !== undefined && periodEnd !== undefined) {
    fail(
      "invalid",
      "Reporting period boundaries must be RFC 3339 timestamp strings",
    );
  }
  if(result.status !== "valid") return result;

  const numeric
    = machine.mode === "calculated"
      ? [
          "plannedProductionSeconds",
          "runSeconds",
          "totalCount",
          "goodCount",
          "idealCycleSeconds",
        ]
      : [ ...metricKeys ];
  for(const key of numeric) {
    const value = result.inputs[key];
    if(typeof value !== "number" || !Number.isFinite(value) || value < 0)
      fail("invalid", `${key}: expected a finite, nonnegative number`);
  }
  if(result.status !== "valid") return result;

  if(machine.mode === "precomputed") {
    const scale = machine.percentScale === "ratio" ? 100 : 1;
    for(const key of metricKeys)
      result.metrics[key] = (result.inputs[key] as number) * scale;
    const expected
      = (result.metrics.availability!
      * result.metrics.performance!
      * result.metrics.quality!)
      / 10000;
    if(Math.abs(result.metrics.oee! - expected) > 0.15)
      fail(
        "invalid",
        "Reported OEE does not match availability × performance × quality",
      );
  } else {
    const {
      plannedProductionSeconds: planned,
      runSeconds: run,
      totalCount: total,
      goodCount: good,
      idealCycleSeconds: ideal,
    } = result.inputs as Record<string, number>;
    applyFormula(
      result,
      {
        planned,
        run,
        total,
        good,
        ideal,
        periodSeconds:
          (Date.parse(result.periodEnd!) - Date.parse(result.periodStart!)) / 1000,
      },
      fail,
    );
  }
  return finish(result, fail);
}

type Fail = (status: OeeStatus, message: string) => void;

function makeResult(): { result: OeeResult; fail: Fail } {
  const result: OeeResult = {
    metrics: emptyMetrics(),
    status: "valid",
    issues: [],
    inputs: {},
  };
  const priorities = { valid: 0, incomplete: 1, stale: 2, invalid: 3 };
  const fail: Fail = (status, message) => {
    if(priorities[status] > priorities[result.status]) result.status = status;
    result.issues.push(message);
  };

  return { result, fail };
}

/** Range check shared by every mode; an invalid result never shows numbers. */
function finish(result: OeeResult, fail: Fail) {
  if(
    Object.values(result.metrics).some(
      (value) =>
        value !== null
        && (!Number.isFinite(value) || value > 100 + 1e-6 || value < 0),
    )
  ) {
    fail(
      "invalid",
      "An OEE component is outside 0–100%; check units, counters, and ideal cycle time",
    );
  }
  if(result.status === "invalid") result.metrics = emptyMetrics();
  return result;
}

/** OEE from period quantities, with the consistency checks every mode shares. */
function applyFormula(
  result: OeeResult,
  quantities: {
    planned: number;
    run: number;
    total: number;
    good: number;
    ideal: number;
    periodSeconds: number;
  },
  fail: Fail,
) {
  const { planned, run, total, good, ideal, periodSeconds } = quantities;
  const before = result.issues.length;
  if(
    !Number.isSafeInteger(total)
    || !Number.isSafeInteger(good)
    || good > total
  )
    fail(
      "invalid",
      "Good and total counts must be safe integers, with good count no greater than total count",
    );
  if(ideal <= 0)
    fail("invalid", "Ideal cycle time must be greater than zero");
  if(run > planned)
    fail("invalid", "Run time exceeds planned production time");
  if(planned > periodSeconds + 1)
    fail(
      "invalid",
      "Planned production time exceeds the elapsed reporting period",
    );
  if(run === 0 && total > 0)
    fail("invalid", "Production counts are present with zero run time");
  if(result.issues.length > before && result.status === "invalid") return;
  if(planned === 0)
    fail("incomplete", "No planned production time in this reporting period");
  if(total === 0)
    fail(
      "incomplete",
      "No completed production: quality and OEE are unavailable",
    );
  result.metrics.availability = planned > 0 ? (run / planned) * 100 : null;
  result.metrics.performance = run > 0 ? ((ideal * total) / run) * 100 : null;
  result.metrics.quality = total > 0 ? (good / total) * 100 : null;
  if(result.status === "valid")
    result.metrics.oee
      = (result.metrics.availability!
      * result.metrics.performance!
      * result.metrics.quality!)
      / 10000;
}

/**
 * OEE for any window from raw signal histories (signals mode). `histories`
 * holds each element's samples from (window.start - lookback) to window.end.
 */
export function evaluateSignals(
  machine: MachineConfig,
  histories: Map<string, VQT[]>,
  window: TimeWindow,
): OeeResult {
  const { result, fail } = makeResult();
  const signals = machine.signals;
  if(machine.mode !== "signals" || !signals) {
    fail("invalid", "This machine is not mapped in signals mode");
    return finish(result, fail);
  }
  if(!(window.end > window.start)) {
    fail("invalid", "The reporting window is empty");
    return finish(result, fail);
  }
  result.periodStart = new Date(window.start).toISOString();
  result.periodEnd = new Date(window.end).toISOString();
  const history = (elementId: string) => histories.get(elementId) ?? [];

  const planned = plannedIntervals(window, machine.timeZone, signals.shifts);
  const state = stateTotals(history(signals.state.elementId), signals.state, planned);
  if(state.unknownSeconds > 0)
    fail(
      "incomplete",
      `Machine state unknown for ${Math.round(state.unknownSeconds / 60)} min of planned time`,
    );
  const counted = (label: string, signal: CountSignal | undefined) => {
    if(!signal) return undefined;
    const { count, issues } = countTotal(history(signal.elementId), signal, window, planned);
    for(const issue of issues) fail(count === null ? "incomplete" : "valid", `${label}: ${issue}`);
    if(count === null && !issues.length) fail("incomplete", `${label}: no value`);
    return count;
  };
  const total = counted("totalCount", signals.totalCount);
  const goodSource = counted("goodCount", signals.goodCount);
  const rejects = counted("rejectCount", signals.rejectCount);
  const good
    = goodSource !== undefined
      ? goodSource
      : rejects === null || rejects === undefined || total === null || total === undefined
        ? null
        : total - rejects;

  result.inputs = {
    plannedProductionSeconds: state.plannedSeconds,
    runSeconds: state.runSeconds,
    unknownStateSeconds: state.unknownSeconds,
    totalCount: total,
    goodCount: good,
    idealCycleSeconds: signals.idealCycleSeconds,
    stateSeconds: Object.fromEntries(state.stateSeconds),
  };
  if(total === null || total === undefined || good === null) {
    result.status = result.status === "valid" ? "incomplete" : result.status;
    return finish(result, fail);
  }
  if(good < 0) {
    fail("invalid", "More rejects than total production in this window");
    return finish(result, fail);
  }
  if(state.unknownSeconds > 0) {
    // Time-based components need the full state history; quality needs only counts.
    if(Number.isSafeInteger(total) && Number.isSafeInteger(good) && good <= total && total > 0)
      result.metrics.quality = (good / total) * 100;
    else if(good > total)
      fail("invalid", "Good count is greater than total count");
    return finish(result, fail);
  }
  applyFormula(
    result,
    {
      planned: state.plannedSeconds,
      run: state.runSeconds,
      total,
      good,
      ideal: signals.idealCycleSeconds,
      periodSeconds: (window.end - window.start) / 1000,
    },
    fail,
  );
  return finish(result, fail);
}

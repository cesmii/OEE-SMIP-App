import { z } from "zod";

import type { MachineConfig, MetricKey } from "./config";
import { bindingsFor, metricKeys, readPointer } from "./config";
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
  const result: OeeResult = {
    metrics: emptyMetrics(),
    status: "valid",
    issues: [],
    inputs: {},
  };
  const timestamps: number[] = [];
  const fail = (status: OeeStatus, message: string) => {
    const priorities = { valid: 0, incomplete: 1, stale: 2, invalid: 3 };
    if(priorities[status] > priorities[result.status]) result.status = status;
    result.issues.push(message);
  };
  const isInvalid = () => result.status === "invalid";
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
    const duration
      = (Date.parse(result.periodEnd!) - Date.parse(result.periodStart!)) / 1000;
    if(planned > duration + 1)
      fail(
        "invalid",
        "Planned production time exceeds the elapsed reporting period",
      );
    if(run === 0 && total > 0)
      fail("invalid", "Production counts are present with zero run time");
    if(isInvalid()) return result;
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
  if(isInvalid()) result.metrics = emptyMetrics();
  return result;
}

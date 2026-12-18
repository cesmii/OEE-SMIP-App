import { Temporal } from "@js-temporal/polyfill";

import type { CountSignal, ShiftConfig, StateSignal } from "./config";
import { readPointer } from "./config";
import type { VQT } from "../i3x/types";



/**
 * Raw-signal normalization: turns machine-state and count histories into the
 * period quantities OEE needs (planned time, run time, total and good count)
 * for any window. Pure functions, no network access.
 *
 * Time where the state is unknown (before the first sample, or while samples
 * are not Good quality) is counted neither as planned nor as run time, and is
 * reported, so the result is marked incomplete instead of silently guessing.
 */

export interface TimeWindow {
  start: number;
  end: number;
}

export interface StateTotals {
  plannedSeconds: number;
  runSeconds: number;
  unknownSeconds: number;
  /** Seconds inside planned shift time spent in each state value. */
  stateSeconds: Map<string, number>;
}

export interface CountTotal {
  count: number | null;
  issues: string[];
}

const usable = (sample: VQT) => sample.quality === "Good";
const byTime = (samples: VQT[]) =>
  samples
    .map((sample) => ({ sample, at: Date.parse(sample.timestamp) }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => a.at - b.at);

/** Planned production intervals inside the window, from the machine's shifts. */
export function plannedIntervals(
  window: TimeWindow,
  timeZone: string,
  shifts: ShiftConfig[],
): TimeWindow[] {
  if(!shifts.length) return [ window ];
  const first = Temporal.Instant.fromEpochMilliseconds(window.start)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate()
    .subtract({ days: 1 });
  const last = Temporal.Instant.fromEpochMilliseconds(window.end)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  const intervals: TimeWindow[] = [];
  for(
    let date = first;
    Temporal.PlainDate.compare(date, last) <= 0;
    date = date.add({ days: 1 })
  ) {
    for(const shift of shifts) {
      const startTime = Temporal.PlainTime.from(shift.start);
      const endTime = Temporal.PlainTime.from(shift.end);
      const overnight = Temporal.PlainTime.compare(endTime, startTime) <= 0;
      const start = date.toZonedDateTime({ timeZone, plainTime: startTime })
        .epochMilliseconds;
      const end = (overnight ? date.add({ days: 1 }) : date).toZonedDateTime({
        timeZone,
        plainTime: endTime,
      }).epochMilliseconds;
      const clipped = {
        start: Math.max(start, window.start),
        end: Math.min(end, window.end),
      };
      if(clipped.end > clipped.start) intervals.push(clipped);
    }
  }
  intervals.sort((a, b) => a.start - b.start);
  // Merge overlapping shifts so time is never counted twice.
  return intervals.reduce<TimeWindow[]>((merged, interval) => {
    const previous = merged.at(-1);
    if(previous && interval.start <= previous.end)
      previous.end = Math.max(previous.end, interval.end);
    else merged.push({ ...interval });
    return merged;
  }, []);
}

const stateKey = (value: unknown) =>
  typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);

/** Planned, run and unknown seconds from a machine-state history. */
export function stateTotals(
  samples: VQT[],
  signal: StateSignal,
  planned: TimeWindow[],
): StateTotals {
  const running = new Set(signal.runningValues.map(stateKey));
  const plannedStops = new Set(signal.plannedStopValues.map(stateKey));
  // Each segment: [from, to) with a known state value, or null when unknown.
  const ordered = byTime(samples);
  const totals: StateTotals = {
    plannedSeconds: 0,
    runSeconds: 0,
    unknownSeconds: 0,
    stateSeconds: new Map(),
  };
  for(const interval of planned) {
    // State in force at the interval start: the last sample at or before it.
    let index = ordered.findLastIndex((entry) => entry.at <= interval.start);
    let cursor = interval.start;
    let current: string | null
      = index >= 0 && usable(ordered[index].sample)
        ? stateKey(readPointer(ordered[index].sample.value, signal.path))
        : null;
    const add = (until: number) => {
      const seconds = (until - cursor) / 1000;
      if(seconds <= 0) return;
      if(current === null || current === "undefined" || current === "null") {
        totals.unknownSeconds += seconds;
        return;
      }
      totals.stateSeconds.set(
        current,
        (totals.stateSeconds.get(current) ?? 0) + seconds,
      );
      if(plannedStops.has(current)) return;
      totals.plannedSeconds += seconds;
      if(running.has(current)) totals.runSeconds += seconds;
    };
    for(index += 1; index < ordered.length; index++) {
      const { sample, at } = ordered[index];
      if(at >= interval.end) break;
      add(at);
      cursor = at;
      current = usable(sample)
        ? stateKey(readPointer(sample.value, signal.path))
        : null;
    }
    add(interval.end);
  }
  return totals;
}

/** Production counted inside the window, following the signal's semantics. */
export function countTotal(
  samples: VQT[],
  signal: CountSignal,
  window: TimeWindow,
  planned: TimeWindow[] = [ window ],
): CountTotal {
  // Production is attributed to the moment it is reported. Only production
  // reported during planned time counts, matching how run time is measured.
  // A count reported exactly at a shift's end describes that shift.
  const isPlanned = (at: number) =>
    planned.some((interval) => at >= interval.start && at <= interval.end);
  let outside = 0;
  const issues: string[] = [];
  const ordered = byTime(samples);
  const numberAt = (entry: { sample: VQT }) => {
    const value = readPointer(entry.sample.value, signal.path);

    return typeof value === "number" && Number.isFinite(value) ? value : null;
  };
  // Events count from the window start; a counter reading at the start is its baseline.
  const inside = ordered.filter(
    (entry) =>
      (signal.kind === "events" ? entry.at >= window.start : entry.at > window.start)
      && entry.at < window.end,
  );
  const bad = inside.filter(
    (entry) => !usable(entry.sample) || numberAt(entry) === null,
  );
  // GoodNoData marks "nothing recorded" rather than a lost value.
  const lost = bad.filter((entry) => entry.sample.quality !== "GoodNoData");
  if(lost.length)
    issues.push(`${lost.length} count sample(s) were not usable (bad quality or not a number)`);
  const good = inside.filter((entry) => usable(entry.sample) && numberAt(entry) !== null);

  const report = (count: number) => {
    if(outside > 0)
      issues.push(`${outside} produced outside planned time ${outside === 1 ? "was" : "were"} not counted`);
    return { count: lost.length ? null : count, issues };
  };

  if(signal.kind === "events") {
    let count = 0;
    for(const entry of good) {
      if(isPlanned(entry.at)) count += numberAt(entry)!;
      else outside += numberAt(entry)!;
    }
    return report(count);
  }

  // Counter or period total: sum increases; a drop is a reset to zero, after
  // which the new value is production since the reset.
  const before = ordered.findLast(
    (entry) =>
      entry.at <= window.start && usable(entry.sample) && numberAt(entry) !== null,
  );
  let previous: number | null = before ? numberAt(before) : null;
  if(previous === null) {
    if(signal.kind === "counter") {
      issues.push("No counter value before the window start, so production in the window cannot be measured");
      return { count: null, issues };
    }
    // A period total restarts from zero at the period start.
    previous = 0;
  }
  let count = 0;
  for(const entry of good) {
    const value = numberAt(entry)!;
    const produced = value >= previous ? value - previous : value;
    if(isPlanned(entry.at)) count += produced;
    else outside += produced;
    previous = value;
  }
  return report(count);
}

import { describe, expect, it } from "vitest";

import type { VQT } from "../lib/i3x/types";
import { machineSchema, readPointer } from "../lib/oee/config";
import { evaluateOee } from "../lib/oee/engine";
import { reportingWindow } from "../lib/oee/time";



const now = new Date("2026-11-17T20:00:00Z");
const input = {
  plannedProductionSeconds: 21600,
  runSeconds: 18000,
  totalCount: 540,
  goodCount: 513,
  idealCycleSeconds: 30,
  periodStart: "2026-11-17T14:00:00Z",
  periodEnd: now.toISOString(),
};
const machine = machineSchema.parse({
  id: "machine",
  displayName: "Machine",
  timeZone: "America/Los_Angeles",
  dayStart: "06:00",
  mode: "calculated",
  inputs: Object.fromEntries(
    Object.keys(input).map((key) => [
      key,
      { elementId: "period", path: `/${key}` },
    ]),
  ),
});
const sample = (
  value: unknown = input,
  overrides: Partial<VQT> = {},
): Map<string, VQT> =>
  new Map([
    [
      "period",
      { value, timestamp: now.toISOString(), quality: "Good", ...overrides },
    ],
  ]);

describe("OEE calculations", () => {
  it("calculates independently verifiable A, P, Q and OEE", () => {
    const result = evaluateOee(machine, sample(), now);
    expect(result.status).toBe("valid");
    expect(result.metrics.availability).toBeCloseTo(83.333333);
    expect(result.metrics.performance).toBe(90);
    expect(result.metrics.quality).toBe(95);
    expect(result.metrics.oee).toBeCloseTo(71.25);
  });
  it("does not substitute 100% for missing quality", () => {
    const result = evaluateOee(
      machine,
      sample({ ...input, goodCount: null }),
      now,
    );
    expect(result.status).toBe("incomplete");
    expect(result.metrics.oee).toBeNull();
  });
  it("preserves a valid zero good count", () => {
    const result = evaluateOee(
      machine,
      sample({ ...input, goodCount: 0 }),
      now,
    );
    expect(result.metrics.quality).toBe(0);
    expect(result.metrics.oee).toBe(0);
  });
  it("withholds stale data even if it was just downloaded", () => {
    expect(
      evaluateOee(
        machine,
        sample(input, { timestamp: "2026-11-17T19:00:00Z" }),
        now,
      ).status,
    ).toBe("stale");
  });
  it("rejects a fresh timestamp covering yesterday's production", () => {
    const result = evaluateOee(
      machine,
      sample({ ...input, periodStart: "2026-11-16T14:00:00Z" }),
      now,
    );
    expect(result.status).toBe("invalid");
    expect(result.metrics.oee).toBeNull();
  });
  it.each([ "Bad", "Uncertain", "GoodNoData" ])(
    "withholds %s source quality",
    (quality) => {
      expect(
        evaluateOee(machine, sample(input, { quality }), now).metrics.oee,
      ).toBeNull();
    },
  );
  it.each([
    { goodCount: 600 },
    { totalCount: -1 },
    { totalCount: 1.5 },
    { idealCycleSeconds: 0 },
    { runSeconds: 30000 },
    { idealCycleSeconds: 60 },
    { plannedProductionSeconds: 50000 },
    { goodCount: "513" },
    { totalCount: Infinity },
    { runSeconds: 0 },
  ])("rejects impossible or mistyped input %j", (change) => {
    const result = evaluateOee(machine, sample({ ...input, ...change }), now);
    expect(result.status).toBe("invalid");
    expect(result.metrics.oee).toBeNull();
  });
  it("handles zero production without dividing by zero", () => {
    const result = evaluateOee(
      machine,
      sample({
        ...input,
        plannedProductionSeconds: 0,
        runSeconds: 0,
        totalCount: 0,
        goodCount: 0,
      }),
      now,
    );
    expect(result.status).toBe("incomplete");
    expect(
      Object.values(result.metrics).every(
        (value) => value === null || Number.isFinite(value),
      ),
    ).toBe(true);
  });
  it("rejects inconsistent timestamps across scalar sources", () => {
    const split = machineSchema.parse({
      ...machine,
      maxSkewSeconds: 10,
      inputs: { ...machine.inputs, goodCount: { elementId: "good", path: "" } },
    });
    const values = sample();
    values.set("good", {
      value: 513,
      quality: "Good",
      timestamp: "2026-11-17T19:59:00Z",
    });
    expect(evaluateOee(split, values, now).status).toBe("invalid");
  });
  it("supports explicitly scaled precomputed metrics and checks their product", () => {
    const metrics = {
      availability: 0.8,
      performance: 0.9,
      quality: 0.95,
      oee: 0.684,
    };
    const config = machineSchema.parse({
      ...machine,
      mode: "precomputed",
      percentScale: "ratio",
      metrics: Object.fromEntries(
        Object.keys(metrics).map((key) => [
          key,
          { elementId: "period", path: `/${key}` },
        ]),
      ),
    });
    expect(
      evaluateOee(config, sample({ ...input, ...metrics }), now).metrics.oee,
    ).toBeCloseTo(68.4);
    expect(
      evaluateOee(config, sample({ ...input, ...metrics, oee: 0.9 }), now)
        .status,
    ).toBe("invalid");
  });
});

describe("machine reporting periods", () => {
  it("uses the previous production day before its start time", () => {
    const window = reportingWindow(
      new Date("2026-11-17T12:00:00Z"),
      "America/Los_Angeles",
      "06:00",
    );
    expect(window.start.toISOString()).toBe("2026-11-16T14:00:00.000Z");
  });
  it.each([
    [ "2026-03-08T20:00:00Z", 23 ],
    [ "2026-11-01T20:00:00Z", 25 ],
  ])("handles DST at %s", (date, hours) => {
    const window = reportingWindow(
      new Date(date),
      "America/Los_Angeles",
      "00:00",
    );
    expect((window.end.getTime() - window.start.getTime()) / 3600000).toBe(
      hours,
    );
  });
  it("supports UTC and escaped JSON Pointer property names", () => {
    expect(reportingWindow(now, "UTC", "00:00").start.toISOString()).toBe(
      "2026-11-17T00:00:00.000Z",
    );
    expect(readPointer({ "a/b": { "~count": 0 } }, "/a~1b/~0count")).toBe(0);
    expect(readPointer({}, "/constructor")).toBeUndefined();
  });
});

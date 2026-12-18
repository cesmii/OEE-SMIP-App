import { describe, expect, it } from "vitest";

import type { VQT } from "../lib/i3x/types";
import { machineSchema, signalIds, sourceIds } from "../lib/oee/config";
import { evaluateOee, evaluateSignals } from "../lib/oee/engine";
import { countTotal, plannedIntervals } from "../lib/oee/signals";



/*
 * Reference scenario (acceptance test): one 8-hour shift, 06:00-14:00 in
 * America/Los_Angeles on 2026-11-17 (UTC-8). Two 30-minute stops.
 *   planned 480 min, run 420 min, ideal cycle 60 s, total 400, good 380
 *   => A 87.50 %, P 95.24 %, Q 95.00 %, OEE 79.17 %
 * The same production is encoded three ways; every encoding must agree.
 */
const at = (time: string, day = 17) => {
  const [ hours, minutes ] = time.split(":").map(Number);

  return new Date(Date.UTC(2026, 10, day, hours + 8, minutes)).toISOString();
};
const good = (value: unknown, time: string, day?: number): VQT => ({
  value,
  quality: "Good",
  timestamp: at(time, day),
});
// The app's reporting window: production day from 06:00 until "now" (14:30).
const window = { start: Date.parse(at("06:00")), end: Date.parse(at("14:30")) };

const state: VQT[] = [
  good("Idle", "05:00"), // in force before the window, found via lookback
  good("Running", "06:00"),
  good("Down", "08:00"),
  good("Running", "08:30"),
  good("Down", "11:00"),
  good("Running", "11:30"),
  good("Idle", "14:00"),
];

const machineWith = (counts: Record<string, unknown>) =>
  machineSchema.parse({
    id: "line-1",
    displayName: "Line 1",
    timeZone: "America/Los_Angeles",
    dayStart: "06:00",
    mode: "signals",
    signals: {
      state: { elementId: "state", runningValues: [ "Running" ] },
      idealCycleSeconds: 60,
      shifts: [ { start: "06:00", end: "14:00" } ],
      ...counts,
    },
  });

const expectReference = (result: ReturnType<typeof evaluateSignals>) => {
  expect(result.issues).toEqual([]);
  expect(result.status).toBe("valid");
  expect(result.inputs).toMatchObject({
    plannedProductionSeconds: 480 * 60,
    runSeconds: 420 * 60,
    totalCount: 400,
    goodCount: 380,
  });
  expect(result.metrics.availability).toBeCloseTo(87.5, 6);
  expect(result.metrics.performance).toBeCloseTo(95.238095, 5);
  expect(result.metrics.quality).toBeCloseTo(95, 6);
  expect(result.metrics.oee).toBeCloseTo(79.166667, 5);
};

describe("reference scenario: same OEE from every encoding", () => {
  it("cumulative counters, including a mid-shift reset", () => {
    const machine = machineWith({
      totalCount: { elementId: "total", kind: "counter" },
      goodCount: { elementId: "good", kind: "counter" },
    });
    const histories = new Map<string, VQT[]>([
      [ "state", state ],
      [
        "total",
        [
          good(10000, "05:50"),
          good(10100, "07:00"),
          good(10200, "09:00"),
          good(0, "10:00"), // counter reset
          good(50, "10:30"),
          good(150, "12:00"),
          good(200, "13:59"),
        ],
      ],
      [
        "good",
        [
          good(9000, "05:50"),
          good(9095, "07:00"),
          good(9190, "09:00"),
          good(0, "10:00"),
          good(48, "10:30"),
          good(143, "12:00"),
          good(190, "13:59"),
        ],
      ],
    ]);
    expectReference(evaluateSignals(machine, histories, window));
  });

  it("individual production and reject events", () => {
    const machine = machineWith({
      totalCount: { elementId: "parts", kind: "events" },
      rejectCount: { elementId: "rejects", kind: "events" },
    });
    // 400 parts, one per 63 s of running time; one event before the window must not count.
    const parts: VQT[] = [ good(1, "05:59") ];
    for(let i = 0; i < 400; i++) {
      const offset = i * 63;
      parts.push({
        value: 1,
        quality: "Good",
        timestamp: new Date(window.start + offset * 1000).toISOString(),
      });
    }
    const rejects = Array.from({ length: 20 }, (_, i) => ({
      value: 1,
      quality: "Good",
      timestamp: new Date(window.start + (i * 1200 + 30) * 1000).toISOString(),
    }));
    const histories = new Map<string, VQT[]>([
      [ "state", state ],
      [ "parts", parts ],
      [ "rejects", rejects ],
    ]);
    expectReference(evaluateSignals(machine, histories, window));
  });

  it("period totals that reset at the start of the production day", () => {
    const machine = machineWith({
      totalCount: { elementId: "total", kind: "total" },
      goodCount: { elementId: "good", kind: "total" },
    });
    const histories = new Map<string, VQT[]>([
      [ "state", state ],
      [
        "total",
        [ good(950, "05:30"), good(0, "06:00"), good(120, "08:00"), good(400, "14:00") ],
      ],
      [
        "good",
        [ good(900, "05:30"), good(0, "06:00"), good(114, "08:00"), good(380, "14:00") ],
      ],
    ]);
    expectReference(evaluateSignals(machine, histories, window));
  });
});

describe("signals mode safeguards", () => {
  const counterMachine = machineWith({
    totalCount: { elementId: "total", kind: "counter" },
    goodCount: { elementId: "good", kind: "counter" },
  });
  const counts = (total: VQT[], goodCounts: VQT[]) =>
    new Map<string, VQT[]>([
      [ "state", state ],
      [ "total", total ],
      [ "good", goodCounts ],
    ]);

  it("marks the result incomplete when the state at the window start is unknown", () => {
    const result = evaluateSignals(
      counterMachine,
      new Map([
        [ "state", state.slice(2) ], // first known state at 08:00
        [ "total", [ good(0, "05:50"), good(400, "13:59") ] ],
        [ "good", [ good(0, "05:50"), good(380, "13:59") ] ],
      ]),
      window,
    );
    expect(result.status).toBe("incomplete");
    expect(result.issues.join()).toMatch(/state unknown for 120 min/);
    expect(result.metrics.oee).toBeNull();
  });

  it("will not guess a counter's starting value", () => {
    const result = evaluateSignals(
      counterMachine,
      counts([ good(10100, "07:00"), good(10400, "13:59") ], [ good(9000, "05:50"), good(9380, "13:59") ]),
      window,
    );
    expect(result.status).toBe("incomplete");
    expect(result.issues.join()).toMatch(/No counter value before the window start/);
    expect(result.metrics.oee).toBeNull();
  });

  it("treats bad-quality state samples as unknown time, not as running", () => {
    const withBad = state.map((sample) =>
      sample.timestamp === at("08:30") ? { ...sample, quality: "Bad" } : sample);
    const result = evaluateSignals(
      counterMachine,
      new Map([
        [ "state", withBad ],
        [ "total", [ good(0, "05:50"), good(400, "13:59") ] ],
        [ "good", [ good(0, "05:50"), good(380, "13:59") ] ],
      ]),
      window,
    );
    expect(result.status).toBe("incomplete");
    expect(result.inputs.unknownStateSeconds).toBe(150 * 60);
    expect(result.metrics.availability).toBeNull();
    expect(result.metrics.performance).toBeNull();
    expect(result.metrics.quality).toBeCloseTo(95, 6);
  });

  it("excludes planned stops from planned production time", () => {
    const machine = machineSchema.parse({
      ...counterMachine,
      signals: {
        ...counterMachine.signals,
        state: { elementId: "state", runningValues: [ "Running" ], plannedStopValues: [ "Break" ] },
      },
    });
    const withBreak = state.map((sample) =>
      sample.value === "Down" && sample.timestamp === at("11:00") ? { ...sample, value: "Break" } : sample);
    const result = evaluateSignals(
      machine,
      new Map([
        [ "state", withBreak ],
        [ "total", [ good(0, "05:50"), good(400, "13:59") ] ],
        [ "good", [ good(0, "05:50"), good(380, "13:59") ] ],
      ]),
      window,
    );
    expect(result.inputs.plannedProductionSeconds).toBe(450 * 60);
    expect(result.metrics.availability).toBeCloseTo((420 / 450) * 100, 6);
  });

  it("leaves out production reported outside planned time, and says so", () => {
    const result = evaluateSignals(
      counterMachine,
      counts(
        [ good(0, "05:50"), good(400, "13:59"), good(430, "14:20") ],
        [ good(0, "05:50"), good(380, "13:59"), good(409, "14:20") ],
      ),
      window,
    );
    expect(result.inputs).toMatchObject({ totalCount: 400, goodCount: 380 });
    expect(result.issues.join()).toMatch(/30 produced outside planned time were not counted/);
    expect(result.status).toBe("valid");
    expect(result.metrics.oee).toBeCloseTo(79.166667, 5);
  });

  it("uses a counter reading exactly at the window start as the baseline", () => {
    const result = countTotal(
      [ good(5000, "05:00"), good(5100, "06:00"), good(5500, "13:00") ],
      { elementId: "c", path: "", kind: "counter" },
      window,
    );
    expect(result.count).toBe(400);
  });

  it("rejects impossible results instead of showing them", () => {
    const result = evaluateSignals(
      counterMachine,
      counts([ good(0, "05:50"), good(400, "13:59") ], [ good(0, "05:50"), good(401, "13:59") ]),
      window,
    );
    expect(result.status).toBe("invalid");
    expect(result.metrics.oee).toBeNull();
  });

  it("sums period totals across days for multi-day windows", () => {
    const twoDays = {
      start: Date.parse(at("06:00", 16)),
      end: Date.parse(at("06:00", 18)),
    };
    const total: VQT[] = [
      good(700, "05:30", 16),
      good(0, "06:00", 16),
      good(350, "14:00", 16),
      good(0, "06:00", 17),
      good(400, "14:00", 17),
    ];
    expect(countTotal(total, { elementId: "t", path: "", kind: "total" }, twoDays).count).toBe(750);
  });

  it("handles overnight shifts", () => {
    const day = { start: Date.parse(at("06:00")), end: Date.parse(at("06:00", 18)) };
    const intervals = plannedIntervals(day, "America/Los_Angeles", [
      { start: "06:00", end: "14:00" },
      { start: "22:00", end: "06:00" },
    ]);
    expect(intervals.map(({ start, end }) => (end - start) / 3600000)).toEqual([ 8, 8 ]);
  });
});

describe("signals mapping contract", () => {
  const base = {
    id: "m",
    displayName: "M",
    timeZone: "UTC",
    dayStart: "06:00",
    mode: "signals",
  };
  const signals = {
    state: { elementId: "s", runningValues: [ 1 ] },
    totalCount: { elementId: "t", kind: "counter" },
    goodCount: { elementId: "g", kind: "counter" },
    idealCycleSeconds: 30,
  };

  it("needs a signals mapping in signals mode", () => {
    expect(machineSchema.safeParse(base).success).toBe(false);
    expect(machineSchema.safeParse({ ...base, signals }).success).toBe(true);
  });
  it("needs exactly one of good or reject counts", () => {
    expect(
      machineSchema.safeParse({
        ...base,
        signals: { ...signals, rejectCount: { elementId: "r", kind: "events" } },
      }).success,
    ).toBe(false);
  });
  it("reads every mapped signal and nothing else", () => {
    const machine = machineSchema.parse({ ...base, signals });
    expect(signalIds(machine)).toEqual([ "s", "t", "g" ]);
    expect(sourceIds([ machine ])).toEqual([ "s", "t", "g" ]);
  });
  it("does not evaluate signals machines from a single snapshot", () => {
    const machine = machineSchema.parse({ ...base, signals });
    expect(evaluateOee(machine, new Map()).status).toBe("incomplete");
  });
});

describe("signals mode through the i3X API", () => {
  it("reads history from before the window, pages capped replies, and matches the reference", async () => {
    const { I3xClient } = await import("../lib/i3x/client");
    const { OeeService } = await import("../lib/oee/service");
    const machine = machineWith({
      totalCount: { elementId: "urn:tag:total", kind: "total" },
      goodCount: { elementId: "urn:tag:good", kind: "total" },
      state: { elementId: "urn:tag:state", runningValues: [ "Running" ] },
    });
    const data: Record<string, VQT[]> = {
      "urn:tag:state": state,
      "urn:tag:total": [ good(950, "05:30"), good(0, "06:00"), good(120, "08:00"), good(400, "14:00") ],
      "urn:tag:good": [ good(900, "05:30"), good(0, "06:00"), good(114, "08:00"), good(380, "14:00") ],
    };
    const requested: string[] = [];
    const cap = 3; // like Atlas' per-object cap, but tiny
    const fetch = async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      requested.push(body.startTime);
      let truncated = false;
      const results = body.elementIds.map((elementId: string) => {
        const from = Date.parse(body.startTime);
        const inRange = data[elementId].filter(
          (sample) => Date.parse(sample.timestamp) >= from && Date.parse(sample.timestamp) <= Date.parse(body.endTime),
        );
        if(inRange.length > cap) truncated = true;
        return { success: true, elementId, result: { isComposition: false, values: inRange.slice(0, cap) } };
      });

      return Response.json({ success: true, results }, { status: truncated ? 206 : 200 });
    };
    const service = new OeeService(new I3xClient("https://i3x.example/v1", { fetch }));
    const result = await service.signalWindow(machine, window);
    expect(requested[0]).toBe(new Date(window.start - 86400 * 1000).toISOString());
    expectReference(result);
  });
});

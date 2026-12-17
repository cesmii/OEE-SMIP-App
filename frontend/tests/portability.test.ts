import { describe, expect, it } from "vitest";

import { I3xClient } from "../lib/i3x/client";
import { createDemoFetch, demoConfig } from "../lib/i3x/demo";
import { machineSchema } from "../lib/oee/config";
import { evaluateOee } from "../lib/oee/engine";
import { OeeService } from "../lib/oee/service";



const now = new Date("2026-11-17T20:00:00Z");

describe("portability and history", () => {
  it("produces the same OEE from structured objects and independently exposed scalar inputs", async () => {
    const structured = new OeeService(
      new I3xClient("https://structured.example/v1", {
        fetch: createDemoFetch(() => now),
      }),
    );
    const machine = demoConfig.machines[0];
    const snapshot = await structured.current([ machine ]);
    const fields = snapshot.values.get(machine.id)!.value as Record<
      string,
      unknown
    >;
    const scalarMachine = machineSchema.parse({
      ...machine,
      id: "unrelated-id",
      inputs: Object.fromEntries(
        Object.keys(fields).map((key) => [
          key,
          { elementId: `sensor:${key}`, path: "" },
        ]),
      ),
    });
    const scalar = new OeeService(
      new I3xClient("https://scalar.example/v1", {
        fetch: async (_url, init) => {
          const request = JSON.parse(String(init?.body));

          return Response.json({
            success: true,
            results: request.elementIds.map((elementId: string) => ({
              success: true,
              elementId,
              result: {
                value: fields[elementId.slice(7)],
                quality: "Good",
                timestamp: now.toISOString(),
                isComposition: false,
              },
            })),
          });
        },
      }),
    );
    const other = await scalar.current([ scalarMachine ]);
    expect(evaluateOee(scalarMachine, other.values, now).metrics).toEqual(
      evaluateOee(machine, snapshot.values, now).metrics,
    );
  });
  it("shows healthy, incomplete, and stale demo machines through the real transport", async () => {
    const service = new OeeService(
      new I3xClient("https://demo.example/v1", {
        fetch: createDemoFetch(() => now),
      }),
    );
    const snapshot = await service.current(demoConfig.machines);
    expect(
      demoConfig.machines.map(
        (machine) => evaluateOee(machine, snapshot.values, now).status,
      ),
    ).toEqual([ "valid", "incomplete", "stale" ]);
  });
  it("queries the machine reporting window and evaluates historical snapshots", async () => {
    const service = new OeeService(
      new I3xClient("https://demo.example/v1", {
        fetch: createDemoFetch(() => now),
      }),
    );
    const history = await service.history(demoConfig.machines[0], now);
    expect(history.window.start.toISOString()).toBe("2026-11-17T14:00:00.000Z");
    expect(history.points).toHaveLength(60);
    expect(history.points.at(-1)?.metrics.oee).toBeGreaterThan(74);
    const missing = await service.history(demoConfig.machines[1], now);
    expect(missing.points.every((point) => point.metrics.oee === null)).toBe(
      true,
    );
  });
  it("rejects truncated current and historical reads", async () => {
    const wire = createDemoFetch(() => now);
    const service = new OeeService(
      new I3xClient("https://demo.example/v1", {
        fetch: async (url, init) => {
          const response = await wire(url, init);

          return Response.json(await response.json(), { status: 206 });
        },
      }),
    );
    await expect(service.current([ demoConfig.machines[0] ])).rejects.toThrow(
      "truncated",
    );
    await expect(service.history(demoConfig.machines[0], now)).rejects.toThrow(
      "incomplete",
    );
  });
});

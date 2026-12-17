import { describe, expect, it } from "vitest";

import { I3xClient, ValueSubscription } from "../lib/i3x/client";
import { demoConfig } from "../lib/i3x/demo";
import type { Fetch } from "../lib/i3x/types";
import { sourceIds } from "../lib/oee/config";
import { OeeService } from "../lib/oee/service";
import { reportingWindow } from "../lib/oee/time";



// Behaviours documented for Timebase Historian and Atlas 2.0 (docs.timebase.com, i3X API).
const json = (body: unknown, status = 200) => Response.json(body, { status });
const path = (url: string) => new URL(url).pathname.split("/v1/")[1];

describe("Timebase 2.0 compatibility", () => {
  it("explains an HTML page from the pre-1.0 /i3x/ base path", async () => {
    const client = new I3xClient("http://localhost:4511/i3x", {
      fetch: async () =>
        new Response("<html>Historian</html>", {
          headers: { "content-type": "text/html" },
        }),
    });
    await expect(client.serverInfo()).rejects.toThrow("/i3x/v1");
  });

  it("accepts register results that echo something other than null", async () => {
    const fetch: Fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if(path(url) === "subscriptions")
        return json({
          success: true,
          result: { clientId: body.clientId, subscriptionId: "s1" },
        });
      if(path(url) === "subscriptions/register")
        return json({
          success: true,
          results: body.elementIds.map((elementId: string) => ({
            success: true,
            elementId,
            result: { elementId },
          })),
        });
      return json({ success: true, result: [] });
    };
    const subscription = new ValueSubscription(
      new I3xClient("https://tb.example/i3x/v1", { fetch }),
      [ "urn:historian:i3x:tag:Line1:GoodCount" ],
    );
    await expect(subscription.open()).resolves.toBeUndefined();
  });

  it("reports a sync queue overflow (206 without a result) as a gap", async () => {
    const fetch: Fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body));
      if(path(url) === "subscriptions")
        return json({
          success: true,
          result: { clientId: body.clientId, subscriptionId: "s1" },
        });
      if(path(url) === "subscriptions/register")
        return json({
          success: true,
          results: [ { success: true, elementId: "a", result: null } ],
        });
      return json(
        {
          success: false,
          responseDetail: { title: "Partial Content", status: 206, detail: "Queue overflowed" },
        },
        206,
      );
    };
    const subscription = new ValueSubscription(
      new I3xClient("https://tb.example/i3x/v1", { fetch }),
      [ "a" ],
    );
    await subscription.open();
    let sawGap = false;
    await subscription.read(async (_updates, gap) => {
      sawGap = gap;
    });
    expect(sawGap).toBe(true);
  });

  it("pages through history capped per object (206) instead of withholding the chart", async () => {
    const now = new Date("2026-11-17T20:00:00Z");
    const machine = demoConfig.machines[0];
    const window = reportingWindow(now, machine.timeZone, machine.dayStart);
    const samples = Array.from({ length: 10 }, (_, i) => ({
      value: { n: i },
      quality: "Good",
      timestamp: new Date(window.start.getTime() + i * 60_000).toISOString(),
    }));
    const cap = 4;
    let calls = 0;
    const fetch: Fetch = async (url, init) => {
      calls++;
      const body = JSON.parse(String(init?.body));
      const from = Date.parse(body.startTime);
      const inRange = samples.filter((s) => Date.parse(s.timestamp) >= from);
      const page = inRange.slice(0, cap);

      return json(
        {
          success: true,
          results: body.elementIds.map((elementId: string) => ({
            success: true,
            elementId,
            result: { isComposition: false, values: page },
          })),
        },
        inRange.length > cap ? 206 : 200,
      );
    };
    const service = new OeeService(
      new I3xClient("https://atlas.example/i3x/v1", { fetch }),
    );
    const history = await service.history(machine, now);
    expect(history.points).toHaveLength(samples.length);
    expect(calls).toBeGreaterThan(sourceIds([ machine ]).length);
  });
});

import { describe, expect, it, vi } from "vitest";

import {
  I3xClient,
  isInsecureEndpoint,
  normalizeEndpoint,
  ValueSubscription,
} from "../lib/i3x/client";
import { createDemoFetch, demoConfig } from "../lib/i3x/demo";
import type { Fetch } from "../lib/i3x/types";
import { objectTypeSchema } from "../lib/i3x/types";



const info = {
  specVersion: "1.0",
  capabilities: {
    query: { history: false },
    update: { current: false, history: false },
    subscribe: { stream: false },
  },
};
const makeClient = (fetch: Fetch) =>
  new I3xClient("https://server.example/v1/", { fetch });

describe("i3X HTTP contract", () => {
  it.each([ info, { success: true, result: info } ])(
    "reads bare and wrapped capability responses",
    async (body) => {
      expect(await makeClient(async () => Response.json(body)).info()).toEqual(
        info,
      );
    },
  );
  it("preserves partial per-object failures", async () => {
    const client = makeClient(async () =>
      Response.json({
        success: false,
        results: [
          {
            success: true,
            elementId: "a",
            result: {
              value: 0,
              quality: "Good",
              timestamp: "2026-11-17T20:00:00Z",
            },
          },
          {
            success: false,
            elementId: "b",
            responseDetail: { detail: "Not authorized" },
          },
        ],
      }));
    const response = await client.values([ "a", "b" ]);
    expect(response.items[0].value?.value).toBe(0);
    expect(response.items[1].error).toBe("Not authorized");
  });
  it("sets JSON headers, passes authentication, and does not follow credential redirects", async () => {
    const transport = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(info));
    await new I3xClient("https://server.example/v1", {
      fetch: transport,
      headers: { Authorization: "Bearer test-only" },
    }).info();
    expect(transport.mock.calls[0][1]).toMatchObject({
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "Authorization": "Bearer test-only",
        "Accept": "application/json",
        "Content-Type": "application/json",
      },
    });
  });
  it("rejects malformed or reordered bulk replies", async () => {
    const client = makeClient(async () =>
      Response.json({
        success: true,
        results: [ { success: true, elementId: "other", result: null } ],
      }));
    await expect(client.values([ "a" ])).rejects.toThrow(
      "unexpected object identifiers",
    );
  });
  it("reports authentication failures", async () => {
    await expect(
      makeClient(async () =>
        Response.json(
          { success: false, responseDetail: { detail: "Expired credential" } },
          { status: 401 },
        )).info(),
    ).rejects.toMatchObject({ status: 401, message: "Expired credential" });
  });
  it("reports non-JSON gateways and unsupported versions", async () => {
    await expect(
      makeClient(
        async () => new Response("<html>bad gateway</html>", { status: 502 }),
      ).info(),
    ).rejects.toThrow("non-JSON");
    await expect(
      makeClient(async () =>
        Response.json({
          success: true,
          result: { ...info, specVersion: "2.0" },
        })).info(),
    ).rejects.toThrow();
  });
  it.each([
    "https://user:pass@server.example/v1",
    "https://server.example/v1?token=secret",
    "file:///tmp/data",
  ])("rejects unsafe endpoint %s", (url) => {
    expect(() => normalizeEndpoint(url)).toThrow();
  });
  it("allows localhost development", () =>
    expect(normalizeEndpoint("http://localhost:8000/v1/")).toBe(
      "http://localhost:8000/v1",
    ));
  it("allows plain HTTP on a plant network but marks it insecure", () => {
    expect(normalizeEndpoint("http://historian:4511/i3x/")).toBe(
      "http://historian:4511/i3x",
    );
    expect(isInsecureEndpoint("http://historian:4511/i3x")).toBe(true);
    expect(isInsecureEndpoint("http://localhost:4511/i3x")).toBe(false);
    expect(isInsecureEndpoint("https://server.example/v1")).toBe(false);
  });
  it.each([ 404, 405, 501 ])(
    "assumes read-only capabilities when /info is missing (%i)",
    async (status) => {
      const result = await makeClient(async () =>
        new Response("Not Found", { status })).serverInfo();
      expect(result).toMatchObject({
        reported: false,
        capabilities: { query: { history: true }, subscribe: { stream: false } },
      });
      expect(result.specVersion).toBeUndefined();
    },
  );
  it("still rejects a server that reports an unsupported version", async () => {
    await expect(
      makeClient(async () =>
        Response.json({ ...info, specVersion: "2.0" })).serverInfo(),
    ).rejects.toThrow();
  });
  it("does not hide authentication failures behind the /info fallback", async () => {
    await expect(
      makeClient(async () =>
        Response.json(
          { success: false, responseDetail: { detail: "Expired credential" } },
          { status: 401 },
        )).serverInfo(),
    ).rejects.toMatchObject({ status: 401 });
  });
  it("accepts flat tag objects without structure fields", async () => {
    const client = makeClient(async () =>
      Response.json({
        success: true,
        result: [ { elementId: "Line1:GoodCount", displayName: "GoodCount", typeElementId: "tag" } ],
      }));
    expect((await client.objects())[0]).toMatchObject({
      parentId: null,
      isComposition: false,
      isExtended: false,
    });
  });
});

describe("subscription recovery", () => {
  it("acknowledges only batches successfully applied by the consumer", async () => {
    const wire = createDemoFetch(() => new Date("2026-11-17T20:00:00Z"));
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    const client = makeClient(async (url, init) => {
      requests.push({
        path: new URL(url).pathname,
        body: init?.body ? JSON.parse(String(init.body)) : {},
      });
      return wire(url, init);
    });
    const subscription = new ValueSubscription(client, [ demoConfig.machines[0].id ]);
    await subscription.open();
    await expect(
      subscription.read(async () => {
        throw new Error("consumer failed");
      }),
    ).rejects.toThrow("consumer failed");
    await subscription.read(async () => undefined);
    await subscription.read(async () => undefined);
    const syncs = requests.filter((request) => request.path.endsWith("/sync"));
    expect(syncs[0].body.lastSequenceNumber).toBeUndefined();
    expect(syncs[1].body.lastSequenceNumber).toBeUndefined();
    expect(syncs[2].body.lastSequenceNumber).toBe(2);
    await subscription.close();
    expect(requests.at(-1)?.path).toBe("/v1/subscriptions/delete");
  });
  it("surfaces queue overflow rather than silently skipping updates", async () => {
    const wire = createDemoFetch();
    const client = makeClient(async (url, init) =>
      url.endsWith("/sync")
        ? Response.json(
          { success: true, result: [ { sequenceNumber: 151, updates: [] } ] },
          { status: 206 },
        )
        : wire(url, init));
    const subscription = new ValueSubscription(client, [ demoConfig.machines[0].id ]);
    await subscription.open();
    const apply = vi.fn(async () => undefined);
    await subscription.read(apply);
    expect(apply).toHaveBeenCalledWith([], true);
    await subscription.close();
  });
});

describe("reference server compatibility and replay", () => {
  it("accepts an explicitly null optional type version as returned by the reference server", () => {
    expect(
      objectTypeSchema.parse({
        elementId: "type",
        displayName: "Type",
        sourceTypeId: "Type",
        namespaceUri: "urn:example",
        schema: { type: "number" },
        version: null,
      }).version,
    ).toBeNull();
  });
  it("never moves an acknowledgement backwards on a replayed batch", async () => {
    const wire = createDemoFetch();
    const acknowledgements: (number | undefined)[] = [];
    let sequence = 5;
    const client = makeClient(async (url, init) => {
      if(!url.endsWith("/sync")) return wire(url, init);
      acknowledgements.push(JSON.parse(String(init?.body)).lastSequenceNumber);
      return Response.json({
        success: true,
        result: [ { sequenceNumber: sequence--, updates: [] } ],
      });
    });
    const subscription = new ValueSubscription(client, [ demoConfig.machines[0].id ]);
    await subscription.open();
    await subscription.read(async () => undefined);
    await subscription.read(async () => undefined);
    await subscription.read(async () => undefined);
    expect(acknowledgements).toEqual([ undefined, 5, 5 ]);
    await subscription.close();
  });
});

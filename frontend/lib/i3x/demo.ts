import type { Fetch, VQT } from "./types";
import { configSchema } from "../oee/config";
import { reportingWindow } from "../oee/time";



export const demoConfig = configSchema.parse({
  version: 1,
  machines: [ "Packaging line", "Inspection cell", "Assembly station" ].map(
    (displayName, index) => {
      const id = `demo/machine ${index + 1}`;

      return {
        id,
        displayName,
        timeZone: "America/Los_Angeles",
        dayStart: "06:00",
        mode: "calculated",
        inputs: Object.fromEntries(
          [
            "plannedProductionSeconds",
            "runSeconds",
            "totalCount",
            "goodCount",
            "idealCycleSeconds",
            "periodStart",
            "periodEnd",
          ].map((key) => [ key, { elementId: id, path: `/${key}` } ]),
        ),
      };
    },
  ),
});

/** In-memory HTTP fixture; demo exercises the real client, parser, and calculator. */
export function createDemoFetch(clock: () => Date = () => new Date()): Fetch {
  const subscriptions = new Map<
    string,
    { clientId: string; elementIds: string[]; sequence: number }
  >();
  const objects = demoConfig.machines.map((machine) => ({
    elementId: machine.id,
    displayName: machine.displayName,
    typeElementId: "OeePeriodInputs",
    parentId: null,
    isComposition: false,
    isExtended: false,
    metadata: {
      typeNamespaceUri: "urn:cesmii:apps:oee:demo",
      sourceTypeId: "OeePeriodInputs",
    },
  }));
  const sample = (id: string, time: Date): VQT => {
    const machine = demoConfig.machines.find((item) => item.id === id)!;
    const sourceTime = new Date(time.getTime() - (id.endsWith("3") ? 600000 : 0));
    const window = reportingWindow(sourceTime, machine.timeZone, machine.dayStart);
    const planned = Math.max(
      1,
      (sourceTime.getTime() - window.start.getTime()) / 1000,
    );
    const run = planned * 0.85;
    const total = Math.floor((run * 0.9) / 2);

    return {
      value: {
        plannedProductionSeconds: planned,
        runSeconds: run,
        totalCount: total,
        goodCount: id.endsWith("2") ? null : Math.floor(total * 0.98),
        idealCycleSeconds: 2,
        periodStart: window.start.toISOString(),
        periodEnd: sourceTime.toISOString(),
      },
      timestamp: sourceTime.toISOString(),
      quality: "Good",
      isComposition: false,
    };
  };

  return async (input, init) => {
    const path = new URL(input).pathname.replace(/^\/v1\//, "");
    const body = init?.body ? JSON.parse(init.body as string) : {};
    const result = (value: unknown) =>
      Response.json({ success: true, result: value });
    const bulk = (read: (id: string) => unknown) => {
      const rows = (body.elementIds as string[]).map((elementId) =>
        objects.some((object) => object.elementId === elementId)
          ? { success: true, elementId, result: read(elementId) }
          : {
              success: false,
              elementId,
              responseDetail: { title: "Not Found", detail: "Unknown object" },
            });

      return Response.json({
        success: rows.every((row) => row.success),
        results: rows,
      });
    };
    switch (path) {
      case "info":
        return result({
          specVersion: "1.0",
          serverName: "Local OEE demonstration",
          serverVersion: "1",
          capabilities: {
            query: { history: true },
            update: { current: false, history: false },
            subscribe: { stream: false },
          },
        });
      case "namespaces":
        return result([
          {
            uri: "urn:cesmii:apps:oee:demo",
            displayName: "OEE demo (application contract)",
          },
        ]);
      case "objecttypes":
        return result([
          {
            elementId: "OeePeriodInputs",
            displayName: "OEE period inputs",
            namespaceUri: "urn:cesmii:apps:oee:demo",
            sourceTypeId: "OeePeriodInputs",
            version: "1.0.0",
            schema: {
              type: "object",
              properties: Object.fromEntries(
                Object.keys(
                  sample(objects[0].elementId, clock()).value as object,
                ).map((key) => [
                  key,
                  {
                    type: key.startsWith("period")
                      ? "string"
                      : [ "number", "null" ],
                  },
                ]),
              ),
            },
          },
        ]);
      case "objects":
        return result(objects);
      case "objects/related":
        return bulk(() => []);
      case "objects/value":
        return bulk((id) => sample(id, clock()));
      case "objects/history":
        return bulk((id) => ({
          isComposition: false,
          values: Array.from({ length: 60 }, (_, index) =>
            sample(
              id,
              new Date(
                Date.parse(body.startTime)
                + ((Date.parse(body.endTime) - Date.parse(body.startTime))
                * (index + 1))
                / 60,
              ),
            )),
        }));
      case "subscriptions": {
        const id = crypto.randomUUID();
        subscriptions.set(id, {
          clientId: body.clientId,
          elementIds: [],
          sequence: 0,
        });
        return result({
          subscriptionId: id,
          clientId: body.clientId,
          displayName: body.displayName,
        });
      }
      case "subscriptions/register": {
        const subscription = subscriptions.get(body.subscriptionId);
        if(!subscription || subscription.clientId !== body.clientId) break;
        subscription.elementIds = body.elementIds;
        return bulk(() => null);
      }
      case "subscriptions/sync": {
        const subscription = subscriptions.get(body.subscriptionId);
        if(!subscription || subscription.clientId !== body.clientId) break;
        subscription.sequence++;
        return result([
          {
            sequenceNumber: subscription.sequence,
            updates: subscription.elementIds.map((elementId) => ({
              elementId,
              ...sample(elementId, clock()),
            })),
          },
        ]);
      }
      case "subscriptions/delete": {
        for(const id of body.subscriptionIds)
          if(subscriptions.get(id)?.clientId === body.clientId)
            subscriptions.delete(id);
        return Response.json({
          success: true,
          results: body.subscriptionIds.map((subscriptionId: string) => ({
            success: true,
            subscriptionId,
            result: null,
          })),
        });
      }
    }
    return Response.json(
      { success: false, responseDetail: { title: "Not Found" } },
      { status: 404 },
    );
  };
}

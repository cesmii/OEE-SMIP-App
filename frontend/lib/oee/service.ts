import type { MachineConfig } from "./config";
import { sourceIds } from "./config";
import { evaluateOee } from "./engine";
import { reportingWindow } from "./time";
import type { I3xClient } from "../i3x/client";
import type { VQT } from "../i3x/types";


/** Framework-free orchestration; never depends on a vendor script runtime. */
export class OeeService {
  constructor(readonly client: I3xClient) {}

  async current(machines: MachineConfig[]) {
    const response = await this.client.values(sourceIds(machines));
    if(response.partial)
      throw new Error(
        "The server returned a truncated snapshot. OEE cannot be calculated from partial data.",
      );
    return {
      values: new Map(
        response.items
          .filter((item) => item.value)
          .map((item) => [ item.elementId, item.value! ]),
      ),
      errors: response.items
        .filter((item) => item.error)
        .map((item) => `${item.elementId}: ${item.error}`),
    };
  }

  async history(machine: MachineConfig, now = new Date()) {
    const window = reportingWindow(now, machine.timeZone, machine.dayStart);
    const ids = sourceIds([ machine ]);
    const start = window.start.toISOString();
    const end = now.toISOString();
    let response = await this.client.history(ids, start, end);
    // Servers cap entries per object (Atlas: 10,000) and answer 206 keeping the
    // earliest. Fetch each object's remainder page by page instead of failing.
    if(response.partial)
      response = {
        items: await Promise.all(
          ids.map((id) => this.pagedHistory(id, start, end)),
        ),
        partial: false,
      };
    if(response.partial || response.items.some((item) => item.error))
      throw new Error("History is incomplete; the chart has been withheld.");
    const events = response.items
      .flatMap((item) =>
        item.value!.values.map((value) => ({
          elementId: item.elementId,
          sample: value,
        })))
      .sort(
        (a, b) =>
          Date.parse(a.sample.timestamp) - Date.parse(b.sample.timestamp),
      );
    const values = new Map<string, VQT>();
    const points: {
      timestamp: number;
      metrics: ReturnType<typeof evaluateOee>["metrics"];
    }[] = [];
    for(let i = 0; i < events.length;) {
      const timestamp = Date.parse(events[i].sample.timestamp);
      if(timestamp < window.start.getTime() || timestamp > now.getTime()) {
        i++;
        continue;
      }
      while(
        i < events.length
        && Date.parse(events[i].sample.timestamp) === timestamp
      ) {
        values.set(events[i].elementId, events[i].sample);
        i++;
      }
      points.push({
        timestamp,
        metrics: evaluateOee(machine, values, new Date(timestamp)).metrics,
      });
    }
    return { window, points };
  }

  private async pagedHistory(
    elementId: string,
    startTime: string,
    endTime: string,
    maxPages = 50,
  ) {
    const values: VQT[] = [];
    let from = startTime;
    for(let page = 0; page < maxPages; page++) {
      const response = await this.client.history([ elementId ], from, endTime);
      const item = response.items[0];
      if(item.error) return item;
      const batch = item.value!.values;
      // Each page opens with the value in force at its start, which is the
      // last sample of the previous page; skip timestamps already held.
      const last = values.at(-1);
      values.push(
        ...batch.filter(
          (sample) =>
            !last || Date.parse(sample.timestamp) > Date.parse(last.timestamp),
        ),
      );
      const next = values.at(-1)?.timestamp;
      if(!response.partial) return { elementId, value: { values } };
      if(!next || Date.parse(next) <= Date.parse(from))
        return { elementId, error: "History paging made no progress" };
      from = next;
    }
    return { elementId, error: `History exceeds ${maxPages} pages` };
  }
}

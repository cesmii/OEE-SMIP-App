import { z } from "zod";

import type { Fetch, ReadResult, ServerInfo, VQT } from "./types";
import { infoSchema, objectSchema, objectTypeSchema, vqtSchema } from "./types";



const MISSING_ENDPOINT_STATUSES = new Set([ 404, 405, 501 ]);
const ASSUMED_CAPABILITIES: Omit<ServerInfo, "reported"> = {
  capabilities: {
    query: { history: true },
    update: { current: false, history: false },
    subscribe: { stream: false },
  },
};



const detailSchema = z
  .object({ title: z.string().optional(), detail: z.string().optional() })
  .passthrough();
const envelopeSchema = z.object({
  success: z.boolean(),
  result: z.unknown().optional(),
  results: z
    .array(
      z.object({
        success: z.boolean(),
        elementId: z.string().optional(),
        subscriptionId: z.string().optional(),
        result: z.unknown().optional(),
        responseDetail: detailSchema.optional(),
      }),
    )
    .optional(),
  responseDetail: detailSchema.optional(),
});

export class I3xError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "I3xError";
  }
}

export function normalizeEndpoint(endpoint: string): string {
  const url = new URL(endpoint);
  if(url.username || url.password || url.search || url.hash) {
    throw new Error(
      "Use an API base URL without credentials, query parameters, or a fragment.",
    );
  }
  // Plain HTTP is allowed because plant-network servers (e.g. Timebase on
  // http://historian:4511/i3x/v1) often have no TLS. The login page refuses to
  // send credentials to such endpoints; see isInsecureEndpoint.
  if(url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Use an http:// or https:// API base URL.");
  }
  return url.toString().replace(/\/+$/, "");
}

/** True for plain HTTP to anything other than this computer. */
export function isInsecureEndpoint(endpoint: string): boolean {
  const url = new URL(endpoint);
  const loopback = [ "localhost", "127.0.0.1", "[::1]" ].includes(url.hostname);

  return url.protocol === "http:" && !loopback;
}

/** i3X 1.0 HTTP boundary. No GraphQL or platform-specific model assumptions. */
export class I3xClient {
  readonly endpoint: string;

  constructor(
    endpoint: string,
    private readonly options: {
      fetch?: Fetch;
      headers?: Record<string, string>;
      signal?: AbortSignal;
      timeoutMs?: number;
    } = {},
  ) {
    this.endpoint = normalizeEndpoint(endpoint);
  }

  private async request(path: string, body?: unknown) {
    let response: Response;
    let json: unknown;
    const controller = new AbortController();
    const abort = () => controller.abort(this.options.signal?.reason);
    this.options.signal?.addEventListener("abort", abort, { once: true });
    if(this.options.signal?.aborted) abort();
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? 15000,
    );
    try {
      response = await (this.options.fetch ?? fetch)(
        `${this.endpoint}/${path}`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            ...this.options.headers,
            "Accept": "application/json",
            "Content-Type": "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        },
      );
      try {
        json = await response.json();
      } catch{
        if(response.headers.get("content-type")?.includes("text/html"))
          throw new I3xError(
            "The server returned a web page instead of i3X JSON. Check that the URL ends with the API version path, for example /i3x/v1 on Timebase.",
            response.status,
          );
        throw new I3xError(
          `The server returned a non-JSON or interrupted response (${response.status}).`,
          response.status,
        );
      }
    } catch(error) {
      if(this.options.signal?.aborted) throw error;
      if(error instanceof I3xError) throw error;
      throw new I3xError(
        "Could not reach the i3X server. Check its URL, authentication, CORS settings, and network connection.",
      );
    } finally {
      clearTimeout(timeout);
      this.options.signal?.removeEventListener("abort", abort);
    }
    // The guide shows bare /info; the reference server wraps it in an envelope.
    if(path === "info" && response.ok && infoSchema.safeParse(json).success) {
      return { body: { success: true, result: json }, partial: false };
    }
    const parsed = envelopeSchema.safeParse(json);
    if(!parsed.success)
      throw new I3xError(
        "The server response does not match i3X 1.0.",
        response.status,
      );
    const data = parsed.data;
    // 206 is a partial answer (e.g. a sync queue overflow), not a failure.
    if(
      !response.ok
      || (!data.success && !data.results && response.status !== 206)
    ) {
      throw new I3xError(
        data.responseDetail?.detail
        ?? data.responseDetail?.title
        ?? `i3X request failed (${response.status}).`,
        response.status,
      );
    }
    return { body: data, partial: response.status === 206 };
  }

  private async list<T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
    const response = await this.request(path);
    if(response.partial)
      throw new I3xError(
        "Discovery was truncated; a complete address space is required.",
        206,
      );
    return z.array(schema).parse(response.body.result);
  }

  private async bulk<T>(
    path: string,
    body: { elementIds: string[]; [key: string]: unknown },
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<ReadResult<T>> {
    if(body.elementIds.length === 0) return { items: [], partial: false };
    const response = await this.request(path, body);
    const rows = response.body.results;
    if(!rows || rows.length !== body.elementIds.length)
      throw new I3xError("The i3X bulk response is incomplete.");
    const items = rows.map((row, index) => {
      if(row.elementId !== body.elementIds[index])
        throw new I3xError(
          "The i3X bulk response returned unexpected object identifiers.",
        );
      if(!row.success)
        return {
          elementId: row.elementId,
          error: row.responseDetail?.detail ?? "Object read failed",
        };
      const parsed = schema.safeParse(row.result);

      return parsed.success
        ? { elementId: row.elementId, value: parsed.data }
        : {
            elementId: row.elementId,
            error:
              "Object response does not match the expected i3X value shape",
          };
    });

    return { items, partial: response.partial };
  }

  async info() {
    return infoSchema.parse((await this.request("info")).body.result);
  }

  /**
   * /info when the server has it. Some i3X servers (Timebase Historian 1.3)
   * do not implement /info; for those, assume a read-only server and let
   * history and subscriptions prove themselves when first used. A server that
   * does report an unsupported version is still rejected.
   */
  async serverInfo(): Promise<ServerInfo> {
    try {
      return { ...(await this.info()), reported: true };
    } catch(error) {
      if(
        error instanceof I3xError
        && error.status !== undefined
        && MISSING_ENDPOINT_STATUSES.has(error.status)
      )
        return { ...ASSUMED_CAPABILITIES, reported: false };
      throw error;
    }
  }

  namespaces() {
    return this.list(
      "namespaces",
      z.object({ uri: z.string(), displayName: z.string() }),
    );
  }

  objectTypes() {
    return this.list("objecttypes", objectTypeSchema);
  }

  objects() {
    return this.list("objects?includeMetadata=true", objectSchema);
  }

  related(elementIds: string[], relationshipType?: string) {
    return this.bulk(
      "objects/related",
      { elementIds, relationshipType, includeMetadata: true },
      z.array(
        z.object({ sourceRelationship: z.string(), object: objectSchema }),
      ),
    );
  }

  values(elementIds: string[]) {
    return this.bulk("objects/value", { elementIds, maxDepth: 1 }, vqtSchema);
  }

  history(elementIds: string[], startTime: string, endTime: string) {
    return this.bulk(
      "objects/history",
      { elementIds, startTime, endTime, maxDepth: 1 },
      z.object({ values: z.array(vqtSchema) }).passthrough(),
    );
  }

  async createSubscription(clientId: string) {
    const response = await this.request("subscriptions", {
      clientId,
      displayName: "OEE dashboard",
    });

    return z
      .object({ subscriptionId: z.string().min(1) })
      .parse(response.body.result).subscriptionId;
  }

  async register(
    clientId: string,
    subscriptionId: string,
    elementIds: string[],
  ) {
    const response = await this.bulk(
      "subscriptions/register",
      { clientId, subscriptionId, elementIds, maxDepth: 1 },
      // Servers differ in what they echo per registered item; only success matters.
      z.unknown(),
    );
    const failure = response.items.find((item) => item.error);
    if(response.partial || failure)
      throw new I3xError(
        failure?.error ?? "Subscription registration was truncated",
      );
  }

  async sync(
    clientId: string,
    subscriptionId: string,
    lastSequenceNumber?: number,
  ) {
    const response = await this.request("subscriptions/sync", {
      clientId,
      subscriptionId,
      lastSequenceNumber,
    });
    const batches = z
      .array(
        z.object({
          // Reject numbers JS cannot acknowledge without precision loss.
          sequenceNumber: z
            .number()
            .int()
            .nonnegative()
            .max(Number.MAX_SAFE_INTEGER),
          updates: z.array(vqtSchema.extend({ elementId: z.string() })),
        }),
      )
      // An overflow 206 may carry only a responseDetail; the gap is reported via partial.
      .parse(response.body.result ?? (response.partial ? [] : undefined));

    return { batches, partial: response.partial };
  }

  async deleteSubscription(clientId: string, subscriptionId: string) {
    await this.request("subscriptions/delete", {
      clientId,
      subscriptionIds: [ subscriptionId ],
    });
  }
}

/** Acknowledge only after the caller has successfully applied a complete batch. */
export class ValueSubscription {
  private subscriptionId?: string;
  private lastSequenceNumber?: number;
  private readonly clientId = crypto.randomUUID();

  constructor(
    private readonly client: I3xClient,
    private readonly elementIds: string[],
  ) {}

  async open() {
    this.subscriptionId = await this.client.createSubscription(this.clientId);
    try {
      await this.client.register(
        this.clientId,
        this.subscriptionId,
        this.elementIds,
      );
    } catch(error) {
      await this.close();
      throw error;
    }
  }

  async read(
    apply: (
      updates: (VQT & { elementId: string })[],
      gap: boolean,
    ) => Promise<void>,
  ) {
    if(!this.subscriptionId) throw new I3xError("Subscription is not open");
    const { batches, partial } = await this.client.sync(
      this.clientId,
      this.subscriptionId,
      this.lastSequenceNumber,
    );
    const ordered = [ ...batches ].sort(
      (a, b) => a.sequenceNumber - b.sequenceNumber,
    );
    let previous = this.lastSequenceNumber;
    let gap = partial;
    for(const batch of ordered) {
      if(previous !== undefined && batch.sequenceNumber > previous + 1)
        gap = true;
      previous = batch.sequenceNumber;
    }
    const fresh = ordered.filter(
      (batch) =>
        this.lastSequenceNumber === undefined
        || batch.sequenceNumber > this.lastSequenceNumber,
    );
    await apply(
      fresh.flatMap((batch) => batch.updates),
      gap,
    );
    const latest = ordered.at(-1)?.sequenceNumber;
    if(latest !== undefined)
      this.lastSequenceNumber = Math.max(this.lastSequenceNumber ?? 0, latest);
  }

  async close() {
    const id = this.subscriptionId;
    this.subscriptionId = undefined;
    this.lastSequenceNumber = undefined;
    if(id)
      await this.client
        .deleteSubscription(this.clientId, id)
        .catch(() => undefined);
  }
}

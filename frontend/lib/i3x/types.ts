import { z } from "zod";



export const vqtSchema = z
  .object({
    value: z.unknown(),
    quality: z.string(),
    timestamp: z.string().datetime({ offset: true }),
    isComposition: z.boolean().optional(),
  })
  .passthrough();
export type VQT = z.infer<typeof vqtSchema>;

// Optional fields default rather than fail: servers such as Timebase Historian
// expose a flat tag list and omit structure fields a modeled server would send.
export const objectSchema = z.object({
  elementId: z.string(),
  displayName: z.string(),
  typeElementId: z.string(),
  parentId: z
    .string()
    .nullish()
    .transform((value) => value ?? null),
  isComposition: z.boolean().default(false),
  isExtended: z.boolean().default(false),
  metadata: z.record(z.unknown()).optional(),
});
export type I3xObject = z.infer<typeof objectSchema>;

export const objectTypeSchema = z.object({
  elementId: z.string(),
  displayName: z.string(),
  namespaceUri: z.string().default(""),
  sourceTypeId: z.string().optional(),
  version: z.string().nullish(),
  schema: z.record(z.unknown()).default({}),
});
export type I3xObjectType = z.infer<typeof objectTypeSchema>;

export const infoSchema = z.object({
  specVersion: z
    .string()
    .regex(/^1\.0(?:\.\d+)?$/, "This app supports i3X 1.0"),
  serverName: z.string().optional(),
  serverVersion: z.string().optional(),
  capabilities: z.object({
    query: z.object({ history: z.boolean() }),
    update: z.object({ current: z.boolean(), history: z.boolean() }),
    subscribe: z.object({ stream: z.boolean() }),
  }),
});
export type I3xInfo = z.infer<typeof infoSchema>;

/**
 * What the app knows about a server. `reported` is false when the server has
 * no /info endpoint and the capabilities below are assumptions.
 */
export interface ServerInfo extends Omit<I3xInfo, "specVersion"> {
  specVersion?: string;
  reported: boolean;
}

export interface ItemResult<T> {
  elementId: string;
  value?: T;
  error?: string;
}

export interface ReadResult<T> {
  items: ItemResult<T>[];
  partial: boolean;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

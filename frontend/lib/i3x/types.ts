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

export const objectSchema = z.object({
  elementId: z.string(),
  displayName: z.string(),
  typeElementId: z.string(),
  parentId: z.string().nullable(),
  isComposition: z.boolean(),
  isExtended: z.boolean(),
  metadata: z.record(z.unknown()).optional(),
});
export type I3xObject = z.infer<typeof objectSchema>;

export const objectTypeSchema = z.object({
  elementId: z.string(),
  displayName: z.string(),
  namespaceUri: z.string(),
  sourceTypeId: z.string(),
  version: z.string().nullish(),
  schema: z.record(z.unknown()),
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

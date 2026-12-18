import { z } from "zod";



export const metricKeys = [
  "availability",
  "performance",
  "quality",
  "oee",
] as const;
export type MetricKey = (typeof metricKeys)[number];
export const inputKeys = [
  "plannedProductionSeconds",
  "runSeconds",
  "totalCount",
  "goodCount",
  "idealCycleSeconds",
  "periodStart",
  "periodEnd",
] as const;
export type InputKey = (typeof inputKeys)[number];

const bindingSchema = z
  .object({
    elementId: z.string().min(1),
    // RFC 6901 pointer into VQT.value; empty string selects a scalar value.
    path: z
      .string()
      .refine(
        (value) => value === "" || value.startsWith("/"),
        "Use an empty path or a JSON Pointer starting with /",
      ),
    static: z.boolean().default(false),
  })
  .strict();
export type Binding = z.infer<typeof bindingSchema>;

const pointerSchema = z
  .string()
  .refine(
    (value) => value === "" || value.startsWith("/"),
    "Use an empty path or a JSON Pointer starting with /",
  );
const stateValueSchema = z.union([ z.string(), z.number(), z.boolean() ]);
const localTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

/** A machine-state tag and which of its values mean running or a planned stop. */
const stateSignalSchema = z
  .object({
    elementId: z.string().min(1),
    path: pointerSchema.default(""),
    runningValues: z.array(stateValueSchema).min(1),
    // Planned stops (breaks, planned maintenance) are excluded from planned time.
    plannedStopValues: z.array(stateValueSchema).default([]),
  })
  .strict();
export type StateSignal = z.infer<typeof stateSignalSchema>;

/**
 * A production count tag and how its values accumulate:
 * counter = cumulative, may reset; events = one sample per produced amount;
 * total = count since the period start, reset each period.
 */
const countSignalSchema = z
  .object({
    elementId: z.string().min(1),
    path: pointerSchema.default(""),
    kind: z.enum([ "counter", "events", "total" ]),
  })
  .strict();
export type CountSignal = z.infer<typeof countSignalSchema>;

/** Planned production hours in machine time; an end at or before the start runs overnight. */
const shiftSchema = z
  .object({ start: localTimeSchema, end: localTimeSchema })
  .strict();
export type ShiftConfig = z.infer<typeof shiftSchema>;

const signalsSchema = z
  .object({
    state: stateSignalSchema,
    totalCount: countSignalSchema,
    goodCount: countSignalSchema.optional(),
    rejectCount: countSignalSchema.optional(),
    // Configured in the app: ideal cycle time is usually product data, not a tag.
    idealCycleSeconds: z.number().positive(),
    // No shifts means the whole window is planned production time.
    shifts: z.array(shiftSchema).max(12)
      .default([]),
    // How far before a window to look for the state and counter values in force at its start.
    lookbackSeconds: z.number().positive()
      .max(7 * 86400)
      .default(86400),
  })
  .strict()
  .refine(
    (signals) => (signals.goodCount === undefined) !== (signals.rejectCount === undefined),
    "Map exactly one of goodCount or rejectCount",
  );
export type SignalsConfig = z.infer<typeof signalsSchema>;

export const machineSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    timeZone: z.string().refine((value) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: value });
        return true;
      } catch{
        return false;
      }
    }, "Use an IANA timezone such as America/Los_Angeles"),
    dayStart: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    staleAfterSeconds: z.number().positive()
      .max(86400)
      .default(300),
    maxSkewSeconds: z.number().nonnegative()
      .max(3600)
      .default(60),
    mode: z.enum([ "calculated", "precomputed", "signals" ]),
    percentScale: z.enum([ "percent", "ratio" ]).default("percent"),
    inputs: z
      .object(
        Object.fromEntries(
          inputKeys.map((key) => [ key, bindingSchema.optional() ]),
        ) as Record<InputKey, z.ZodOptional<typeof bindingSchema>>,
      )
      .strict()
      .default({}),
    signals: signalsSchema.optional(),
    metrics: z
      .object(
        Object.fromEntries(
          metricKeys.map((key) => [ key, bindingSchema.optional() ]),
        ) as Record<MetricKey, z.ZodOptional<typeof bindingSchema>>,
      )
      .strict()
      .default({}),
  })
  .strict()
  .superRefine((machine, ctx) => {
    if(machine.mode === "signals") {
      if(!machine.signals)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [ "signals" ],
          message: "Signals mode needs a signals mapping",
        });
      return;
    }
    if(machine.signals)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [ "signals" ],
        message: "A signals mapping is only used in signals mode",
      });
    const requiredInputs: InputKey[]
      = machine.mode === "calculated"
        ? [ ...inputKeys ]
        : [ "periodStart", "periodEnd" ];
    for(const key of requiredInputs) {
      if(!machine.inputs[key])
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [ "inputs", key ],
          message: "A binding is required",
        });
    }
    if(machine.mode === "precomputed") {
      for(const key of metricKeys) {
        if(!machine.metrics[key])
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [ "metrics", key ],
            message: "A binding is required",
          });
      }
    }
    for(const [ key, binding ] of Object.entries(machine.inputs)) {
      if(binding?.static && key !== "idealCycleSeconds")
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [ "inputs", key ],
          message: "Only ideal cycle time may be static",
        });
    }
    for(const [ key, binding ] of Object.entries(machine.metrics)) {
      if(binding?.static)
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [ "metrics", key ],
          message: "Metrics must carry current timestamps",
        });
    }
  });
export type MachineConfig = z.infer<typeof machineSchema>;

/** This is an application binding contract, not a new normative i3X profile. */
export const configSchema = z
  .object({
    version: z.literal(1),
    machines: z.array(machineSchema).min(1)
      .max(200),
  })
  .strict()
  .superRefine((config, ctx) => {
    if(
      new Set(config.machines.map((machine) => machine.id)).size
        !== config.machines.length
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [ "machines" ],
        message: "Machine IDs must be unique",
      });
    }
  });
export type OeeConfig = z.infer<typeof configSchema>;

export function bindingsFor(machine: MachineConfig) {
  if(machine.mode === "signals") return [];
  return [
    ...Object.entries(machine.inputs).filter(
      ([ key ]) =>
        machine.mode === "calculated"
        || key === "periodStart"
        || key === "periodEnd",
    ),
    ...(machine.mode === "precomputed" ? Object.entries(machine.metrics) : []),
  ].filter((entry): entry is [string, Binding] => entry[1] !== undefined);
}

export function sourceIds(machines: MachineConfig[]) {
  return [
    ...new Set(
      machines.flatMap((machine) => [
        ...bindingsFor(machine).map(([ , binding ]) => binding.elementId),
        ...signalIds(machine),
      ]),
    ),
  ];
}

/** Element IDs a signals-mode machine reads. */
export function signalIds(machine: MachineConfig) {
  const signals = machine.signals;
  if(machine.mode !== "signals" || !signals) return [];
  return [
    signals.state.elementId,
    signals.totalCount.elementId,
    signals.goodCount?.elementId,
    signals.rejectCount?.elementId,
  ].filter((elementId): elementId is string => elementId !== undefined);
}

export function readPointer(value: unknown, pointer: string): unknown {
  if(pointer === "") return value;
  return pointer
    .slice(1)
    .split("/")
    .reduce<unknown>((current, segment) => {
      const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
      if(
        typeof current !== "object"
        || current === null
        || !Object.hasOwn(current, key)
      )
        return undefined;
      return (current as Record<string, unknown>)[key];
    }, value);
}

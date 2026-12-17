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
    mode: z.enum([ "calculated", "precomputed" ]),
    percentScale: z.enum([ "percent", "ratio" ]).default("percent"),
    inputs: z
      .object(
        Object.fromEntries(
          inputKeys.map((key) => [ key, bindingSchema.optional() ]),
        ) as Record<InputKey, z.ZodOptional<typeof bindingSchema>>,
      )
      .strict(),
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
      machines.flatMap((machine) =>
        bindingsFor(machine).map(([ , binding ]) => binding.elementId)),
    ),
  ];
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

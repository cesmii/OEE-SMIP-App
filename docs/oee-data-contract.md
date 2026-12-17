# OEE application data contract

## Machine configuration

A version-1 binding document contains a `machines` array. Every machine declares an opaque ID, display name, IANA `timeZone`, local `dayStart` (`HH:mm`), `mode`, source freshness limit (default 300 seconds), and maximum timestamp skew (default 60 seconds). IDs must be unique.

Each binding names an i3X `elementId` and an RFC 6901 JSON Pointer `path` into the returned **VQT.value**. An empty path selects a scalar value. For a structured period object, `/runSeconds` selects that property. Escaped field names use `~1` for `/` and `~0` for `~`. Bind component objects by their own IDs rather than assuming unlimited recursive reads.

This is the app's semantic contract, not a new normative CESMII OEE profile. A platform can expose other field names and units, but it must normalize the required semantics before they are bound to this contract.

## Calculated mode

| Input | Type/unit | Meaning |
| --- | --- | --- |
| `plannedProductionSeconds` | Nonnegative number, seconds | Elapsed scheduled production within the reporting period, excluding planned non-production. Do not supply the full future shift duration. |
| `runSeconds` | Nonnegative number, seconds | Actual operating duration within that same scheduled production period. |
| `totalCount` | Nonnegative safe integer, units | All completed units, including rejected units. Never count only good units here. |
| `goodCount` | Nonnegative safe integer, units | Accepted units; cannot exceed totalCount. |
| `idealCycleSeconds` | Positive number, seconds/unit | Ideal time to produce one unit for this product and process. |
| `periodStart` | RFC 3339 timestamp string | Start of the machine production day. |
| `periodEnd` | RFC 3339 timestamp string | End of the elapsed interval represented by every bound aggregate. |

The mapping owner must ensure that all inputs represent the same period and product mix. Source timestamps alone cannot prove this. Prefer one structured, atomically published period snapshot. Scalar objects must be synchronized within `maxSkewSeconds` and carry the same declared period semantics.

Only ideal cycle time may be marked `static: true` to exempt it from freshness/skew checks. Its quality and numeric validity are still checked. For product changes, publish an appropriately weighted ideal production duration upstream or split the reporting period; a single fixed ideal cycle time is insufficient for arbitrary mixed products.

Equations (displayed as percentages):

- Availability = runSeconds / plannedProductionSeconds × 100
- Performance = idealCycleSeconds × totalCount / runSeconds × 100
- Quality = goodCount / totalCount × 100
- OEE = Availability × Performance × Quality / 10000

## Precomputed mode

Bind `periodStart` and `periodEnd` under `inputs`, and bind all four `metrics`: `availability`, `performance`, `quality`, `oee`. Select `percentScale: "percent"` for 0–100 or `"ratio"` for 0–1. The app does not guess the scale or mix reported components with locally calculated ones. Reported OEE must agree with the product of its components within 0.15 percentage points to accommodate rounded source values.

## Validity

Only exact i3X `quality: "Good"` is accepted. Bad, uncertain, no-data, missing, non-finite, negative, stale, future, or excessively skewed inputs withhold OEE. Ratios outside 0–100% are flagged rather than silently clamped. Zero good count is valid and yields zero quality. Zero total count makes quality and OEE unavailable. Zero scheduled time makes availability unavailable.

Every snapshot must start at the current machine production-day boundary, end after its start and no later than now, and advance within the freshness limit. Planned elapsed production cannot exceed the reporting duration. Day arithmetic uses the IANA timezone, including DST. Invalid history points become gaps. No current value is substituted into a past sample.

This release consumes period aggregates. Accurate generation of run duration from timestamped machine-state events, counter rollover/reset handling, schedules, and planned-break classification belongs to the source normalization boundary or a separately deployed service. The old once-per-minute ThinkIQ counters are not reused.

## Example

Use `frontend/public/examples/oee-bindings.json` for a single structured period object. Replace the source ID, machine ID, timezone, and pointers with values from discovery. Keep the object ID and path exact; the app does not infer mappings from labels.

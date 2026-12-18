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

## Signals mode

For servers that expose raw signals rather than period totals. Set `mode: "signals"` and map a `signals` object; `inputs` and `metrics` are not used.

| Field | Meaning |
| --- | --- |
| `state` | Machine-state tag: `elementId`, `path`, `runningValues` (values that mean running) and optional `plannedStopValues` (breaks, planned maintenance; excluded from planned time). Values match by their text form, so `1` and `"1"` are the same. |
| `totalCount` | Total production tag with a `kind` (below). |
| `goodCount` or `rejectCount` | Exactly one. Good = total − rejects when rejects are mapped. |
| `idealCycleSeconds` | Configured in the app, because it is usually product data rather than a tag. |
| `shifts` | Planned production hours in machine time, such as `{ "start": "06:00", "end": "14:00" }`. An end at or before the start runs overnight. No shifts means the whole window is planned. |
| `lookbackSeconds` | How far before a window to read, to find the state and counter values in force at its start. Default one day. |

Count `kind` describes how the values accumulate:

- `counter`: a cumulative count. Increases are summed; a drop is a reset to zero, after which the new value is production since the reset. A reading at or before the window start is required as the baseline, otherwise the count is withheld.
- `events`: one sample per produced amount, usually 1. Sample values in the window are summed.
- `total`: production since the period start, reset each period. Handled like a counter, with a baseline of zero when no earlier reading exists. Across a multi-day window the daily totals add up.

For any window the app reads each signal's history from `start − lookback` to the window end and derives:

- Planned time: shift time inside the window, minus time in a planned-stop state.
- Run time: planned time in a running state.
- Counts: production reported during planned time. A count reported exactly at a shift's end belongs to that shift. Production reported outside planned time is left out and reported as an issue, matching how its time is left out.

State time that is unknown (before the first reading, or while readings are not `Good`) counts as neither planned nor run time. The result is then incomplete: availability, performance and OEE are withheld, and quality is still shown because it depends only on counts. The same formulas and consistency checks as calculated mode then apply. Staleness is not judged in this mode, because state and counter tags legitimately stay unchanged while a machine is stopped.

Acceptance test (`frontend/tests/signals.test.ts`): planned 480 min, run 420 min, ideal cycle 60 s, total 400, good 380 gives A 87.50 %, P 95.24 %, Q 95.00 %, OEE 79.17 %, identically from cumulative counters with a reset, from individual events, and from daily totals, including through the i3X history API with capped (206) replies.

```json
{
  "id": "line-1",
  "displayName": "Line 1",
  "timeZone": "America/Los_Angeles",
  "dayStart": "06:00",
  "mode": "signals",
  "signals": {
    "state": { "elementId": "<state tag>", "runningValues": ["Running"], "plannedStopValues": ["Break"] },
    "totalCount": { "elementId": "<total counter>", "kind": "counter" },
    "goodCount": { "elementId": "<good counter>", "kind": "counter" },
    "idealCycleSeconds": 60,
    "shifts": [{ "start": "06:00", "end": "14:00" }]
  }
}
```

The dashboard calculates signals-mode machines for the current production day on each full refresh. The per-machine trend chart is not yet available in this mode.

## Validity

Only exact i3X `quality: "Good"` is accepted. Bad, uncertain, no-data, missing, non-finite, negative, stale, future, or excessively skewed inputs withhold OEE. Ratios outside 0–100% are flagged rather than silently clamped. Zero good count is valid and yields zero quality. Zero total count makes quality and OEE unavailable. Zero scheduled time makes availability unavailable.

Every snapshot must start at the current machine production-day boundary, end after its start and no later than now, and advance within the freshness limit. Planned elapsed production cannot exceed the reporting duration. Day arithmetic uses the IANA timezone, including DST. Invalid history points become gaps. No current value is substituted into a past sample.

Calculated and precomputed modes consume period aggregates prepared by the source. Signals mode (below) derives them in the app from raw machine-state and count history. The old once-per-minute ThinkIQ counters are not reused.

## Example

Use `frontend/public/examples/oee-bindings.json` for a single structured period object. Replace the source ID, machine ID, timezone, and pointers with values from discovery. Keep the object ID and path exact; the app does not infer mappings from labels.

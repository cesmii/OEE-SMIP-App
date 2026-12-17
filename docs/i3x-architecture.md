# i3X OEE architecture

## Responsibilities

| Layer | Implementation | Responsibility |
| --- | --- | --- |
| Presentation | Vue pages and Vuetify components | Display metrics, source validity, reporting periods, inputs, and history |
| Page orchestration | `frontend/lib/hooks/useOeeDashboard.ts` | Initial snapshots, sync updates, polling recovery, periodic reconciliation, cleanup |
| OEE service | `frontend/lib/oee/service.ts` | Batch source reads and reconstruct historical snapshots without looking ahead |
| Domain | `frontend/lib/oee/engine.ts`, `config.ts`, `time.ts` | Equations, binding validation, periods, units, timestamps, quality, and consistency |
| Protocol boundary | `frontend/lib/i3x/client.ts`, `types.ts` | i3X 1.0 requests, wire validation, capability discovery, per-item errors |
| Session | `frontend/stores/connection.ts` | Endpoint, in-memory authentication, discovery results, validated bindings |

The service and domain layers have no Vue, Pinia, DOM, or ThinkIQ dependency. They can be hosted by a worker or backend process without rewriting the OEE logic. This release runs them in the browser and does not create a persistent background service.

## Data access

1. Validate the endpoint and call `/info`; reject unsupported specification versions. If the server has no `/info` (404/405/501, as with Timebase Historian 1.3), continue with assumed read-only capabilities and label the version "not reported"; history and subscriptions are then tried and fall back visibly if absent.
2. Discover namespaces, object types (including their JSON Schemas), and objects.
3. Validate explicit machine bindings against the discovered source object IDs.
4. Batch `POST /objects/value` requests with `maxDepth: 1`. Bind composition leaves explicitly; do not depend on recursive vendor-specific layouts.
5. Create and register a subscription, then use `/subscriptions/sync` every five seconds. Acknowledge only after successful consumption. Reconcile with full snapshots every 30 seconds.
6. On queue overflow, flag the gap and re-read current values and history. On subscription expiry, recreate it. Other subscription failures fall back to visible 15-second snapshot polling.
7. Fetch current production-day history only when the server advertises it. If a server caps entries per object and answers 206 (Timebase Atlas keeps the earliest 10,000), fetch the rest page by page from the last timestamp received. A historical point is calculated exclusively from samples at or before that point. Invalid snapshots create null chart values.
8. Close subscriptions when leaving the page. Server TTL remains the fallback for abrupt browser closure.

Current reads are read-only. Subscription lifecycle calls only allocate and clean up temporary monitoring resources. No source values or history are written.

## Authentication and browser deployment

The app supports bearer tokens, configurable API-key headers, and anonymous access. i3X does not standardize token issuance; platform SSO/token acquisition remains outside this client. Configure server CORS to allow the app origin and required headers. Plain HTTP is accepted for any host, because plant-network servers often lack TLS, but the app shows a warning and refuses to send credentials over HTTP to anything other than localhost. Use HTTPS whenever authentication is needed. Requests do not follow redirects carrying credentials. No credential is persisted to local/session storage or cookies.

When a server blocks cross-origin browser calls (Timebase 2.0 rejects the CORS preflight of authenticated routes with 401), set `I3X_PROXY_TARGET` so the app's own server forwards `/i3x-proxy/*` to that one target; see `frontend/README.md`. For managed enterprise authentication, insert a separately secured gateway or backend-for-frontend. Do not embed a shared platform secret in frontend assets.

## Semantics and portability

i3X standardizes access, not the meaning of a production count or planned downtime. The application contract therefore defines units, period semantics, count interpretation, quality requirements, and explicit bindings. Type schemas and IDs are inspected rather than matching `oee_interface` or equipment names. Machine IDs are opaque strings, including spaces and slashes; links use router encoding.

The former ThinkIQ GraphQL client, JWT challenge flow, generated types, and PHP runtime dependency are removed from the application path. The original model exports remain as references.

## Verification boundary

The test suite compares structured-object and scalar-object sources through the same client/service/domain code. These are contract fixtures, not two independently certified vendor implementations. Before production, run a known production dataset against the actual target endpoints and reconcile all components with expected values.

The protocol implementation was reviewed against CESMII's i3X `1.0` implementation guide at commit `9ffc352470b9807a0143cd5c43f9680cb5779550`. The client accepts bare or wrapped `/info` responses because the guide and reference server differ there. It rejects sequence numbers above JavaScript's exact integer range instead of acknowledging an incorrectly rounded value.

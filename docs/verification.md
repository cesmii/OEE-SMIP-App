# Verification of the i3X migration

Verified on November 17, 2026.

| Check | Result |
| --- | --- |
| Vitest | 53 tests passed across calculation, client, portability/history, and Vue component/lifecycle suites |
| Nuxt/Vue TypeScript check | Passed |
| ESLint | Passed with no warnings |
| Production Nuxt build | Passed |
| Public i3X reference server | Read-only capability discovery, namespace/type/object discovery, and current-value read passed |

The public server smoke check discovered 4 namespaces, 12 types, and 14 objects. The sampled value had `GoodNoData` quality, which is intentionally not accepted as a valid OEE input. The reference endpoint did not provide this app's machine-specific OEE bindings; this is a protocol connectivity check, not proof of production OEE correctness.

Vue component tests exercise unavailable values, reactive metric updates, encoded navigation for opaque IDs, connection persistence without credentials, live demo snapshots, and withholding cached metrics after failed reads. These run in a DOM simulator. Full visual/browser verification could not run: Chromium launch was restricted in the executor, and the separate cloud browser could not reach its localhost server.

The build retains upstream dependency warnings about Node deprecation, Browserslist data age, and bundle size. They did not fail the build. A dependency modernization is separate from this API migration.

Before production sign-off:

1. Supply the intended i3X endpoint, supported authentication, and source model.
2. Confirm every machine binding's units, reporting period, schedule exclusions, and count semantics.
3. Validate expected A/P/Q/OEE against a known dataset on the actual target platforms; the current portability tests use contract fixtures.
4. Verify browser CORS, the full connection flow, layout, and route navigation in the deployment environment.
5. If continuous calculation or persisted results are required, deploy the framework-independent service in a managed backend and define its storage and recovery contract. This release calculates in the browser from source period aggregates.

No live manufacturing values, historical records, or production deployments were changed.

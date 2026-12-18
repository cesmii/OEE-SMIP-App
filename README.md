# i3X OEE Dashboard

A Vue/Nuxt OEE application using the vendor-neutral **i3X 1.0** API. It discovers typed objects, reads current values and history, and follows live updates through subscription sync. No ThinkIQ GraphQL API, authentication mutations, or PHP calculation runtime is required.

## Run locally

Install Bun 1.4.4, then:

```sh
cd frontend
bun install --frozen-lockfile
bun run dev
```

Open `http://localhost:3000` and choose **Explore demo**. The in-memory demo exercises the real HTTP client and calculation engine with healthy, incomplete, and stale examples. Demo data is clearly labeled.

For a real server, enter its API base URL (including `/v1`), choose authentication, and select **Discover server**. Inspect its object IDs and schemas, then supply machine bindings and open the dashboard. Endpoints and bindings persist locally; credentials remain in memory and must be re-entered after a reload.

- [Architecture and migration boundaries](docs/i3x-architecture.md)
- [OEE inputs, reporting periods, and bindings](docs/oee-data-contract.md)
- [Build, deployment, and verification](frontend/README.md)
- [Example bindings](frontend/public/examples/oee-bindings.json)

## Scope

This implementation calculates OEE in three ways: from **period aggregate inputs**, from explicit precomputed A/P/Q/OEE values, or (signals mode) from **raw machine-state and count history** with shift schedules configured in the app. The calculation service is framework-independent TypeScript, currently hosted by the browser. It does not deploy a continuously running calculation daemon or write results back to a server. See `docs/oee-data-contract.md`.

The `smip/` export and OPC UA NodeSet remain as historical modeling references; the running app does not load them. The binding format is an application contract, not a claim that i3X defines a standard OEE model.

## Validation

```sh
cd frontend
bun run test
bun run check
bun run lint
bun run build
```

`simulator/` is an independent reference machine simulator that writes known production (including the reference scenario: A 87.50 %, P 95.24 %, Q 95.00 %, OEE 79.17 %) into a Timebase Historian, for end-to-end tests through i3X. See `simulator/README.md`.

Tests cover equations, invalid and missing inputs, source freshness, production-day/DST boundaries, partial API failures, subscription acknowledgements and overflow, historical snapshots, and equivalent results from differently shaped i3X data. Production interoperability still needs verification against the intended servers and their actual OEE models.

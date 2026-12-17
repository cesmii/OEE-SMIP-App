# i3X OEE frontend

Vue 3 / Nuxt 3 / Vuetify dashboard. Bun 1.4.4 is used for dependency management and execution. `bun.lock` is committed; builds do not fetch a GraphQL schema or require a live platform.

## Development

```sh
bun install --frozen-lockfile
bun run dev
```

Visit `http://localhost:3000` and choose **Explore demo**, or configure an i3X 1.0 endpoint and machine mappings. Authentication is held in memory. Browser refresh returns to the connection screen; endpoint/mappings are remembered, credentials are not.

## Servers that block browsers (Timebase 2.0)

Timebase 2.0 answers the browser's CORS preflight for authenticated i3X routes with 401 and no `Access-Control-*` headers, so a browser on another origin can read `/info` but nothing else. The app's own server can forward i3X calls instead, so the browser only talks to the app's origin. Set the target when starting the app (PowerShell shown; `NODE_EXTRA_CA_CERTS` is only needed for a private certificate authority such as Timebase Pulse):

```powershell
$env:I3X_PROXY_TARGET = "https://localhost:4512/i3x/v1"
$env:NODE_EXTRA_CA_CERTS = "C:\dev\Timebase\pulse-ca.cer"
bunx nuxt dev --port 3001
```

Then use `http://localhost:3001/i3x-proxy` as the API base URL. The bearer token is forwarded unchanged, and requests only ever go to the configured target. The same variables work with `bun run start` and the Docker image. The static GitHub Pages build has no server, so it cannot proxy.

## Checks

```sh
bun run test
bun run check
bun run lint
bun run build
```

An optional read-only smoke check against a real server:

```sh
I3X_ENDPOINT=https://your-server.example/v1 bun run scripts/check-i3x.ts
```

Set `I3X_TOKEN` in your shell environment when bearer authentication is required. The script prints only capability/discovery counts and one sample's quality, never credentials or source values. This checks API connectivity, not OEE semantic correctness or browser CORS.

## Production

```sh
bun run build
bun run start
```

Or use the Docker image:

```sh
docker build -t i3x-oee .
docker run --rm -p 3000:3000 i3x-oee
```

The app is client-rendered. A static host must serve the SPA fallback for arbitrary `/equipment/...` routes. `bun run generate` emits static output; configure the host's base path and fallback as appropriate. No equipment IDs are hardcoded in prerender routes.

The service worker caches app shell assets only; i3X requests use `cache: no-store` and are not configured for runtime caching. The dashboard never labels disconnected cached values as live.

See [architecture](../docs/i3x-architecture.md) and [input semantics](../docs/oee-data-contract.md) before connecting production data.

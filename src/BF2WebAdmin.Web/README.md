# BF2WebAdmin.Web

The web UI of BF2WebAdmin: a client-side React app (Vite, TypeScript, TanStack Query and Router, shadcn/ui on Base UI,
Tailwind CSS). In production the server serves its build from `wwwroot`; there is no server-side rendering.

## Data

- **Web API** (`/api`, `src/BF2WebAdmin.Server/Api/ApiEndpoints.cs`): every query and command. `src/api/client.ts`
  wraps it in typed React Query hooks: `api.useQuery('get', '/api/servers')`, `api.useMutation('post', ...)`. A
  non-2xx response throws an `ApiError`; a 401 anywhere goes to the login page. Login is a cookie
  (`POST /api/auth/login`).
- **Server hub** (`/hubs/server`, SignalR, JSON): live updates only. `src/api/hub.ts` holds the one connection.
  `useHubEvent` listens to an event; `useServerSubscription` joins a server's group. The events patch the React Query
  cache (`src/hooks/use-servers.ts` for the server list, `src/hooks/use-server-live.ts` for a server page). Player
  positions go to a ref that the map canvas draws from, not to the cache.

A server page subscribes first and fetches its snapshot (`GET /api/servers/{id}`) after, so no event falls in
between. After a hub reconnect it subscribes again and refetches.

## Types

`src/api/schema.d.ts` is generated from the server's OpenAPI document. After changing the web API:

```powershell
npm run api    # builds the server with OpenApiGenerateDocuments=true (src/api/openapi.json), then runs openapi-typescript
```

The hub's event types are not in the OpenAPI document: `src/api/events.ts` mirrors `IServerHubClient` by hand.

## Development

Node 24 (pinned for Volta in `package.json`). From the repository root, `aspire run` starts the server and this app's
dev server; Vite proxies `/api` and `/hubs` to the server, so the login cookie works as in production. Without Aspire,
run the server (`http://localhost:5001`) and `npm run dev`.

Page URLs write server ids `ip:port` as `1-2-3-4_16567` (`src/lib/server-id.ts`): a dot in the last path segment would
look like a file to the server's fallback route.

## The replay player

`/replays` lists the recorded matches (`src/pages/replays.tsx`); `/replays/<id>` plays one over the whole window
(`src/pages/replay.tsx`). The file, its recorder and the web API are in [docs/replays.md](../../docs/replays.md).

| In `src/replay/` | What |
|---|---|
| `match.ts`, `stats.ts`, `director.ts` | What a recording says, computed once when it opens: crews (followed when the teams swap), rounds, kills, what became of every missile; the statistics; the auto-director's shot list |
| `hull.ts` | How near a TV missile came to the hull, in metres: from its steps to the triangles of the hitbox mesh, where the server tested it (blue) and where it was (red). Measured while loading, in slices; without a mesh (the Havoc) the distances are from the centre, and the texts say so |
| `url-state.ts` | A link to a moment: `?tick=` (exact, from the start), `player`, `cam`, `shot`, `paused`. Older links with `?t=` (seconds) still open |
| `format-json.ts`, `format-error.ts` | The types of a file's JSON parts, checked when it is read: a damaged or made-up file is a `ReplayFormatError`, not an exception while drawing. The limits of a segment are in `format.ts` |
| `clock.ts`, `track.ts`, `world.ts` | The tick shown (speed, loop, dead time, instant replay) and the world at a tick, blended between the samples |
| `scene.ts` | The engine: it runs its own frame loop outside React and publishes the HUD's state about 12 times a second (`hud-store.ts`) |
| `cameras.ts` | A rig per camera, from the replay at a tick; they stay in front of walls and pick a side with a clear view |
| `analysis.ts` | A missile's hit or miss: red where the helicopter was, blue where the server tested its hull |
| `hud/` | The broadcast graphics, the timeline and the panels |
| `arena*.ts`, `helis.ts`, `effects.ts` | The map, the helicopters, and tracers, smoke and explosions |

The pure files (the first five rows) import with `.ts` and without `@/`, so `npm test` runs them in Node. In development
`/replays/mock` is a made-up match with lag, and `/replays?mock` a list of them; neither needs a server or a file.

```powershell
npm test
node scripts/replay-shots.mjs --out <dir> [--file match.bf2r] [--only name,name] [--perf]   # pictures, frame times
node scripts/replay-check.mjs --out <dir> --file match.bf2r                                  # uses the pages like a visitor
node scripts/replay-soak.mjs --file match.bf2r                                               # plays it all, watches the memory
```

The scripts need a dev server on port 5188 (`UI_FIXTURES=1`, see below).

## Build

`npm run build` type-checks and builds into `dist`. `dotnet publish` of the server does this and publishes `dist` as
`wwwroot`; Aspire's publish copies it into the server image (`PublishWithContainerFiles`).

## Fixture mode and the UI review loop

With `UI_FIXTURES=1` the dev server needs no BF2WebAdmin.Server: `fixtures-plugin.ts` answers every web API request
from the fixed data in `src/fixtures/data.ts` (five servers in three groups, a 2v2 match in progress, an hour of health
history, bans, layouts, ...) and `src/fixtures/signalr.ts` stands in for the hub. The chat commands and the modules are
the server's own: the plugin reads `../BF2WebAdmin.Server/commands.txt` and the `[ModuleInfo]`, `[LoadedWith]` and
`[Command]` attributes in its source (`src/fixtures/server-source.ts`). The cookie `ui-fixture` picks a scenario:
`default`, `empty` (a new install without servers), `loggedout` or `lost` (the offline server's connection was lost).
Nothing of it is in a build.

```powershell
$env:UI_FIXTURES = '1'; npx vite --port 5199 --strictPort
node scripts/ui-capture.mjs --out <dir>      # screenshots of every page and state, desktop and phone, plus checks.json
node scripts/ui-gallery.mjs <run dir>        # the gallery of a review run
```

`scripts/ui-capture.mjs` fixes the browser's clock to the fixtures' time and covers the WebGL views, so two builds give
comparable screenshots; it uses the installed Chrome. The review loop that uses them is the `ui-climb` skill in
`.claude/skills/ui-climb`.

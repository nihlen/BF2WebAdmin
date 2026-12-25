# Match replays (`.bf2r`)

WebAdmin records matches at the game's 30 ticks a second into small files and plays them back in the browser
(`/replays`). A recording needs nothing new on the game server: it is made of the admin channel's streams. This is not
`.replay` (the kill replay inside the game, [replay.md](replay.md)) and not the round paths in the database (4 Hz, which
are still written: BF2v2 reads them).

## Coordinates

Everything is in BF2 coordinates as on the wire: positions `[x, y (up), z]` in metres, rotations `[yaw, pitch, roll]` in
degrees (yaw 0 north, 90 east; positive pitch nose down; positive roll bank left). `src/viewer/coords.ts`
(`vecToWorld`, `rotToQuaternion`) turns them into three.js's. Time is in ticks, 30 a second.

## The file

Little-endian. `BF2R`, `u8` version (1), 3 zero bytes, then chunks: 4 ASCII bytes type, `u32` payload length, `u32` CRC-32
of the payload, payload. A file is only ever appended to, so one cut off by a crash plays up to its last whole chunk.

| Chunk | Payload |
|---|---|
| `HEAD` | raw-deflated JSON, `ReplayHead`: first chunk |
| `SEGM` | up to 60 s of ticks, entropy coded; decodable on its own |
| `EVNT` | raw-deflated JSON array of `ReplayEvent`: the events of the segment before it |
| `FOOT` | raw-deflated JSON, `ReplayFoot`: last chunk, followed by `u32` its offset and `BF2E` |

The JSON shapes and the decoded tracks are in `src/BF2WebAdmin.Web/src/replay/types.ts`. Unknown chunks are skipped.

## API

Signed in like the rest of `/api`.

| Request | Answer |
|---|---|
| `GET /api/replays?serverId=&map=&player=&skip=&take=` | `{ items: ReplaySummary[], total }`, newest first |
| `GET /api/replays/{id}` | `ReplaySummary` |
| `GET /api/replays/{id}/file` | the file (`application/octet-stream`, ranges supported); while recording, what is written so far |
| `DELETE /api/replays/{id}` | deletes the file |
| `GET /api/servers/{serverId}/recording` | `{ state: 'idle' \| 'armed' \| 'recording', replayId, startedAt, trigger, autoRecord }` |
| `POST /api/servers/{serverId}/recording` | body `{ action: 'start' \| 'stop' \| 'mark', label? }`, answers the state |

## The arena assets

The player's own maps and models are under `${viewerAssets()}/arena/`, beside the live viewer's (`maps/`, `models/`), which
it falls back to for a map without an arena build. The download for one map with its models stays under 20 MB in total.

# Match replays (`.bf2r`)

WebAdmin records matches at the game's 30 ticks a second into small files and plays them back in the browser
(`/replays`). It is made of the admin channel's streams. Everything but the TV missiles' crosshairs and the radio
messages works with any module; those need one with stream 23 on an engine with its hook
([The TV crosshair](#the-tv-crosshair)) and one with stream 24 ([Spotting and the radio](#spotting-and-the-radio)). This is not
`.replay` (the kill replay inside the game, [replay.md](replay.md)) and not the round paths in the database (4 Hz, which
are still written: BF2v2's simple player reads them).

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
`node scripts/replay-info.ts <file>` (in `src/BF2WebAdmin.Web`) prints what a file holds and where its bytes go.

### Precision and size

Every tick is kept: positions to 5 mm, rotations to 0.01 degree, the cameras and weapons in their vehicle's frame, the
flights of TV missiles and rockets, every shot, every hit's damage, every message of a TV gunner's crosshair, and for each
TV missile where the server tested its targets (the blue hitboxes; the red ones are where the vehicles are). A 2v2 match with bots takes 20 KB a minute, of
which a tenth is the crosshairs, so half an hour is well under a megabyte. The module sends a stream's latest frame only, so a few ticks are missing under
load; the player blends over gaps of up to 4 ticks.

### How a segment is coded

`SymbolCoder.cs` and `ReplaySegment.cs` (`Replays/`), read by `src/replay/format.ts`. After `u32` first and last tick
comes one range-coded stream (LZMA's binary coder, 12-bit probabilities, each the mean of a fast and a slow estimate):
the strings, then for each kind of track (`ReplaySegment.Layout`) its tracks, each with its key, its ticks and its
columns. A column is the errors of a prediction from the one, two or three values before (the smallest, in 2 bits; 0 is a
column that never changes), as a zero flag, a sign, a bit length and its bits; how large the last errors were chooses the
probabilities. The same C# methods encode and decode, so the two cannot differ. **A change to them or to the layout is a
change of `ReplayFile.Version` and of `format.ts`.** The units are in the head (`scale`) and can change freely.

## Recording

`ReplayRecorder` (one per game server) gets the admin channel's frames and events from `AdminStateApplier`.
`DemoModule`, on every server, tells it about the 2v2 matches.

- **On its own** (`Replays:AutoRecord`, on by default): when a crew says ready, the recorder is *armed*: the streams go to
  30 Hz and it keeps the last 20 seconds. The first round starts a recording with those seconds. It ends 6 s after the
  match, after 10 minutes without a round (30 when the last one was dropped; the next round starts a new file with the same
  `matchId`), or when the game
  server's link closes.
- **By hand**: `.demo start`, `.demo stop` and `.demo mark` (a bookmark) in game, or the web UI, on any server and in any
  game mode. `.demo` tells anyone whether the game is recorded. Such a recording goes on through matches and ends after
  `Replays:MaxManualMinutes` at the latest.
- **One map a file.** A map change ends a recording; one started by hand goes on in a new file.
- **Stopped by hand** holds for the rest of that match: its next rounds do not start a recording again. The next match
  records on its own.

While it records, the module also sends `Damage`, `ProjectileFired`/`ProjectileHit`, `WeaponFire`, `TvAim`, `Spotted` and
`Radio` events. The modules
and the live viewer see none of the difference: they get the same rates and projectiles as before.

A minute is written when it is over. When WebAdmin stops it finishes the files; after a crash the store finishes a
cut-off file at the next start, which then lacks at most the last minute (one that ended in its first minute is deleted: it holds nothing).

### The map builder's objects

What the [map builder](map-builder.md) has on the map is in the recording, however it was built (the web UI, `.o`, a loaded
layout or a vote): its objects and the pads of its helipads. `MapBuilder` tells the recorder after every change, and the
recording gets `build` events: one at its first tick with everything that stands there, then one per change with what was
`added` and the ids that were `removed` (one that was moved is in both). Spawn points are not in it: nobody sees them. Nor
is what a game module makes with console lines of its own (Chopper Mayhem's towers).

The player (`src/replay/built.ts`) shows each object from the tick it was added until it is removed. Nearly all of them are
of templates the level itself uses, so they are drawn with the map's own models, textured, in full sun and without the
lightmaps the level's own have. A template the arena build does not have is drawn with the builder's model
(`src/replay/built-models.ts`), and one without a model as a box of its size. After a round restart the objects are gone
from the game for about a second; the recording leaves that out.

### What it costs

Measured with four bots on the local test server on 2026-12-25: the game server's process used 2.3 % of a core without a
recording and 2.5 % with one, and sent 22 and 53 KB a second (to WebAdmin and the bots together).

## Files

`Replays:Directory` (default `Replays` in the working directory, **a volume in a container**), a folder per month:
`2026-12/20261225-045150_dalian_2_v_2_7a2780de720f.bf2r`. There is no database: `ReplayStore` reads the ends of the files
when WebAdmin starts, so files can be copied in and out while it is stopped. `Replays:MaxAgeDays` and
`Replays:MaxTotalMegabytes` (0, the default: no limit) delete the oldest.

A file holds the players' names and a hash of their key (`ReplayFile.PlayerId`), not their CD-key hash or address, so it
can be given to others. It does hold the chat.

## API

Signed in like the rest of `/api`.

| Request | Answer |
|---|---|
| `GET /api/replays?serverId=&map=&player=&skip=&take=` | `{ items: ReplaySummary[], total }`, newest first |
| `GET /api/replays/{id}` | `ReplaySummary` |
| `GET /api/replays/{id}/file` | the file (`application/octet-stream`, ranges supported); while recording, what is written so far |
| `GET /api/replays/{id}/live?delaySeconds=` | how far a running recording may be watched: [Watching live](#watching-live) |
| `DELETE /api/replays/{id}` | deletes the file |
| `GET /api/servers/{serverId}/recording` | `{ state: 'idle' \| 'armed' \| 'recording', replayId, startedAt, trigger, autoRecord }` |
| `POST /api/servers/{serverId}/recording` | body `{ action: 'start' \| 'stop' \| 'mark', label? }`, answers the state |

### Watching live

A recording that still runs is watched like a live stream: the player opens at the live point and stays there; the
timeline goes back to any moment before it, and "Live" (or `End`) returns. Someone who watches must not be able to tell a
player what the enemy does now, so another site shows it later than WebAdmin's admins see it, and **the delay is the
server's**: `/live` says how much of the file is that old, and only that much may be given out.

`GET /api/replays/{id}/live?delaySeconds=120` (0 to 600) answers:

| Field | Meaning |
|---|---|
| `sizeBytes` | the first so many bytes of the file are at least the delay old, and end after a whole piece; 0: none yet |
| `endTick`, `durationSeconds`, `rounds` | the last tick in them, its time and the rounds until there |
| `ageSeconds` | how long ago `endTick` was |
| `behindSeconds` | how far behind the game the live point is: the delay, the minute a piece is long, and 10 s |
| `nextSeconds` | when there will be more |
| `ended` | the recording is over and this is all of it |

The file grows by a piece (`SEGM` and `EVNT`) a minute, so the live point is a minute more than the delay behind: at that
distance the next piece is there before it is needed. With 120 s it is a little over three minutes behind the game. The end
of a recording comes as late as everything else in it. A server that gives the file to others asks `/live` and cuts the
file at `sizeBytes`; it must not pass on `/file` or a summary of a recording that runs, nor of one that ended less than the
delay ago, for these have everything.

In the browser `src/replay/live.ts` asks `/live`, gets the new bytes with a range request and decodes them in a worker
(`live-worker.ts`), so that the picture does not stop; `ReplayScene.extend` then goes on with the longer recording. The live
point moves with the clock on the wall. When a piece is late it waits, and when the recording ends it becomes an ordinary
replay. The scoreboard, the missiles and the statistics know only what is before the live point.

## What the player makes of it

The player corrects two things when it opens a file (`src/replay/settle.ts`); the file keeps what the server had:

- A TV missile's flight ends where it exploded. The server keeps the missile standing there for about half a second (15
  ticks), and the hit's event comes when it goes; the player cuts that and moves the hit to the explosion.
- A seat's camera that moves less than 3 cm in its vehicle stands still. The recorded place is rounded in the world and
  not in the helicopter, so the cockpit and the crew shook around a camera that was itself smooth.

**The cameras of a player are the game's own** (`src/viewer/cameras.ts`, from OpenBF2's `Camera.cpp` and `FreeCamera.cpp`
and the values in `ahe_*.tweak`), with its field of view of 1.1 radians (63 degrees, the TV's 0.6):

- **Player's view and cockpit:** the recorded camera object. The cockpit has the game's fixed light, not the sun's.
- **Chase:** 23 m (AH-1Z) or 28 m (Z-10) from a point 6 m ahead of and 2.5 m above the helicopter, along its own back axis
  tilted up by a quarter, swinging after it by 2 a second. It tilts with the helicopter and goes through walls, as in the
  game; dragging and the wheel are the player's own addition.
- **Shot down:** it backs out of the wreck to three radii and swings until the killer is behind it, then stays where the
  wreck was last, until they spawn again.
- **Fly-by:** the game's points and field of view. The next point comes when the helicopter has flown past, not on a timer.

**A picked TV missile** (the Missiles panel) plays at 0.25x; a slow speed chosen while looking at one stays for the next. It
is seen from behind (the camera turns around the missile, which keeps its place in the picture), from its own TV camera or
from the side, where it hit or passed. Closing the panel goes back to the camera and the speed from before.

A jump into a chase, a death or a TV missile's camera works out the seconds before, so that a paused link shows what
playing up to there does.
Orbit, versus, tactical, the camera behind a missile and the one at a hit are not in the game; "Field of view" in the View
panel is for them and the free camera.

Two views choose their camera themselves. **Auto** (`5`) is the chase camera of the picked player's helicopter and rides
their crew's TV missiles while they fly; a replay opens in it, on the first USMC player. The **Director** (`G`) plans shots
over the whole match (`src/replay/director.ts`) and starts with the same player. It stays on a missile through its hit: from
the missile's nose the picture goes white, then the camera backs away along the missile's path with the wreck in view.
Both leave a miss 0.6 s after it has passed its target, or, when it came near nobody, when its gunner no longer turns it
(`rideEnd` in `src/replay/match.ts`); the Director then goes to the helicopter that got away, and never spends more than
2.4 s on a missile that comes near nobody.

The **Team's view** (`6`) has two pictures: the pilot's own over the whole screen and the gunner's own in a corner of it,
with the TV missile's picture and the game's HUD, whoever of the two is picked. It can be dragged and resized, also down
in front of the game's HUD and behind the timeline; the browser remembers where it is (`src/replay/inset.ts`,
`hud/team-inset.tsx`), and the panels make way for it. There is none while the
gunner is dead: both then see the same wreck. The scene is drawn twice on one canvas (`ReplayScene.draw`), so a clip and a
saved picture have both. What is in the scene depends on whose picture it is (the cockpit, silhouettes, sprites that face
the camera, levels of detail), so `draw` sets all of it for each: something new that looks at the camera or its frame
belongs there, and takes its size from the renderer's viewport, not from the canvas.

A gunner can leave their missile while it flies, but never get back on it: in the launcher again they see the launcher's
picture. `Launch.left` is the last tick their recorded camera was on it; the player's view shows the missile up to there,
and Auto too unless it hits. A bot's camera stays in the launcher on the server (`left` is -1), so its missile's picture is
worked out from the flight. In the first 3 ticks it swings out before it is back there, up to 10 m from an AH-1Z: they do
not count as a ride.

A TV missile's explosion whitens the picture (`src/replay/flash.ts`): fully for the gunner if their own view was on the
missile until then, less with the distance for a camera near it. A gunner who left it before sees no white,
unless it was in the last 5 ticks before it hit a helicopter: many right-click as they hit.

### The TV crosshair

A gunner's game tells the server where to steer: while they hold fire it sends where their camera is and the point under
the crosshair. The module passes these messages on (`TvAim`, stream 23) and a recording has all of them (`tvAims`), exact to
the file's units. They say where in the world the crosshair was, not where on the screen, nor of what moment the picture
was: the gunner sees the missile later than the server flies it. `src/replay/tv-cursor.ts` gets both from the flight:

1. It moves the game's missile camera along the recorded flight. That camera hangs behind the missile and swings after it by
   6 a second, so in a turn it looks to where the missile was heading a sixth of a second before.
2. The moment of a message is when that camera was where the message's was.
3. The message's direction in that camera is the crosshair's place in the picture, shown at that moment. A replay's picture
   is then the one the gunner had, with the crosshair on the same spot of the screen and of the ground.

On real shots recorded from the game's own client in October 2026, that camera looked where the game's did to about half a
degree (the median; 1.5 % of the picture's height).

Nothing is sent while fire is not held: the crosshair then stays where it was last, and before the launch it is in the
middle. A message whose camera was nowhere near the missile (a bot aims from where it likes) counts for the tick it came.

A flight without any message (an older module or engine, or a gunner who never held fire) gets an **estimate** from how
fast the missile turns: it turns in proportion to how far the crosshair is from the middle, up to its limit. A crosshair
further out than that looks the same as one at the limit. The server applies a player's steering in bursts, a turn in one
tick and none in the next, so the estimate is an average over about a tenth of a second to each side.

### Spotting and the radio

A click in the game's radio menu (Q) reaches the server as a radio message, and "Spotted" also as a spot, unless the player
pointed at the sky. The module sends both (stream 24) and a recording has them as events, for players of any team:

| Event | Fields |
|---|---|
| `spot` | `player`, `root` (the net id of the vehicle or soldier that was spotted; 0 when there was none, and the game put its question mark on the ground), `x` and `z` (where the click was, on the map) |
| `radio` | `player`, `say`: `spotted`, `roger`, `negative`, `thanks`, `sorry`, `backup`, `getIn`, `ammo`, `repair`, `bailOut`, `go`, `pickup`, `medic`, `follow`; other messages (the commander's, the game's own) are not recorded |

A spot comes with its `radio` event a tick or two before or after it. The player's own game decides what was spotted: an
enemy near the crosshair and within its view (610 m), in a vehicle or on foot. The replay player shows both kinds alike. In the player's
own picture the menu opens as in the game, with what they clicked lit (`src/replay/radio.ts`); in every other view the
message is at their helicopter's name for 2.5 s. When Q was pressed is not known: the menu is drawn open for a tenth of a
second before a click on "Spotted", which is where the pointer starts, and for a quarter before another line. Page Up and
Page Down send "Roger that" and "Negative" without the menu; the server cannot tell, so the menu is drawn for them too.
"Radio messages and spotting" in the View panel hides all of it.

"Line from your TV launcher" in the View panel, off at first, draws a red line from the TV launcher of the picked
player's helicopter, all the time: the way a missile fired at that moment goes when it is not turned, for pilots who learn
to line up for their gunner (`src/replay/launch-path.ts`). It is 40 m long, or 10 to 100 m with the slider below it. The launchers point five degrees down (the Mi-28's ten), and the
missile keeps the helicopter's own speed, so the line bends off in a sideways flight. The gunner cannot turn a missile in
its first 0.17 s, 12 to 17 m. The crew sees the line through their cockpit, and in red in the black and white TV picture;
the other crew's helicopter has none.

### Many rounds, and which missiles were special

With more than 30 rounds in view the timeline draws who is ahead and by how much instead of a block per round, and with
more than ten minutes in view it leaves out the kills and missiles: the wheel zooms in on them. A crew has one colour in all of
it, that of the team it is on at that moment, also for rounds it played on the other one. The clock at the top opens the
list of rounds. "Results ahead on the timeline" in the View panel, switched off, leaves out what was not played yet.

The Missiles panel says for each hit which part it was on and how the server tested it: "rewound" is where the shooter saw
it, "direct" where it was. The server rewinds only the hull and the crew. Nearly every hit is on the rewound hull; "Rare hits"
lists the others (`hitOn` in `src/replay/format-text.ts`).

### Its controls and the game's HUD

A recording of one player alone (by hand, with no opponent) has only their side in the score bar and the panels. Without
rounds there is no score.

`H` goes from everything to only the game's own HUD, then to no HUD, and back; in the last two the player's plates, trails
and marks are gone too. `Esc` brings everything back.

While it plays the controls go when the mouse rests, and the crew and player panels and the minimap with them; the View panel has a
switch for each. The bars of the game's HUD, over the controls until then, go down to the edge of the picture.

In a background tab a replay stands still and goes on when the tab is back in front, a live one at the live point; in a window
without the focus it plays on. With "Pause in a background tab" in the View panel switched off it is then as far on as if it
had played. Nothing is drawn in a background tab either way.

Paused, the picture is drawn only when something in it changes (`needsDrawing` in `src/replay/scene.ts`), and the water and the
trees stand still. What changes the picture other than by the clock or a camera has to set `lastHud` to 0.

A helicopter's rotor turns when it has a pilot, and stops as the game's does (`ReplayWorld.rotor`, from `EngineBase.cpp` and
`Rotor.cpp`): the recording has no engine state, but who sits where. While it turns the game's blur disc is drawn, also
when the replay is paused or slow: the blades' angle is not recorded.

In a player's own picture (pilot, gunner, TV launcher and TV missile) the player draws the game's own HUD
(`src/replay/hud/game-hud`, setting "Battlefield 2 HUD in first person") from files `tools/arena-hud` makes, under
`arena/hud/`. Heading, climb, height, bank, the hover mark, the seats, the vehicle's health and where the gunner looks are
recorded. Not recorded, and worked out: torque (an estimate from climb and tilt), ammunition and reloads (counted from the
recorded shots since the helicopter was new or the round began), and the soldier's health (full while they live). The
speed is in real km/h, where the game shows ten times the metres a second. The game's minimap and tickets are left out:
the player has its own.

The TV picture's black and white and its grain are drawn in WebGL (`tv-picture.ts`), so a clip and a saved picture have
them too. As a CSS filter with the grain on the HUD's canvas they took Firefox down to 12 frames a second at 2560x1280.

### The player on another site

`src/replay/player.tsx` (`ReplayPlayer`) knows nothing of the admin UI: it gets a function that loads the recording
(`readReplay` for a finished one, `readLive` for one that runs, both in `read.ts`), a way back, and whether to show the
chat. `src/pages/replay.tsx` is WebAdmin's page around it. **BF2v2 has a copy** of it, made by
`npm run sync-replay-player` in its `app/`, which follows the imports of `player.tsx` and `read.ts`: copy it again after a
change to the player, and before WebAdmin records in a changed format. What the player imports must stay free of the web
API, the router and the hub, and `src/lib/static-assets.ts` is replaced there: a new export in it is needed there too.
BF2v2 reads the recordings through `/api/replays` with the API key.

## The arena assets

The player's own maps and models are under `${viewerAssets()}/arena/`, beside the live viewer's (`maps/`, `models/`), which
it falls back to for a map without an arena build. The download for one map with its models stays under 20 MB in total.

The arena has the game's fog: it grows with the cube of the distance and ends the view (at 610 m on Dalian 2v2), as the
players saw it. For a camera outside the helicopters that is more than 200 m over the sea the fog moves away with the height, or
Tactical would show nothing else. "Fog: Thin" in the View panel shows the whole map (`setFog` in `arena.ts`).

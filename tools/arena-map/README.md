# Arena maps

Builds a level of the game into the map the match replays play on (`src/BF2WebAdmin.Web/src/replay/arena.ts` loads it):
the ground with its detail textures and lightmaps, roads, static objects, plants, grass, the sea, the sky and the land
around the level, drawn with the formulas of the game's own shaders. The files are made of the game's, so they are not in
git: the output folder is ignored.

```
python tools/arena-map/build_arena.py --name dalian_2_v_2 --level <input>/Dalian_2_v_2 --objects <input> --out src/BF2WebAdmin.Web/public/viewer/arena
```

Needs Python 3.10 or later with numpy and Pillow (`pip install numpy pillow`), and takes less than half a minute.

| Argument | What |
|---|---|
| `--name` | The map's name in lower case, as the game server reports it; the folder made in `--out` |
| `--level` | The level's folder, with its `server.zip` and `client.zip` extracted into `server/` and `client/` |
| `--objects` | The folder with `Objects_client/` (extracted `Objects_client.zip`) and `Common_client.zip` |
| `--out` | Where the map's folder goes |

## What it writes

`arena.json`, with the sea level, the play area's bounds (around the spawns of the 2v2 mode), sun, sky, fog, light
colours, the object templates, the files with their sizes and an index of the sections in them:

| File | Sections |
|---|---|
| `terrain.bin` | The heightmap (2 m) and the coarse land around it |
| `objects.bin` | Vertices and indices of the objects (near and far level of detail) and roads, and the objects' places |
| `minimap.webp` | The level's minimap, a pixel a metre |
| `textures.bin` | WebP images: colour map, lightmaps, detail weights and textures, object textures and lightmaps, sky, waves, grass |

Numbers are stored as differences, zigzag coded, split into byte planes and deflated (`pack.py`; `arena-pack.ts` reads
them). dalian_2_v_2 has a budget of 16 MB; the build prints what each part takes.

The level's ground textures are tiles with their rows from north to south, and the heightmap's go from south to north:
`stitch()` turns them over. Shadows and dirt that lie beside their buildings mean that it is wrong. Templates under
`/roads/` (the helipads too) are marked `ground`: they lie in the ground's surface, and the player draws them just above
it.

A plant is lit as a whole, by the overgrowth's shadow map (`OvergrowthShadowmap.raw`: 1 in the sun, about 0.55 in a hill's
shade), not by the terrain's lightmap: neighbours are equally bright. `version` in `arena.json` goes up when the player
needs new data (2 since the plants have that light, 3 since the sea has the game's waves and the fog is the game's); the player shows no arena of another version.

The sea is the game's Water3D shader with `Water.con`'s numbers and the slices of its wave volume
(`Common_client.zip/Textures/watervolume.dds`, `waves0` to `waves7`). Its highlight is wide (power 12): towards the sun half
the sea is white, as in the game. `arena.json` has two fogs: the game's (`Sky.con`: the view ends at 610 m) and a thin one to
look across the map. Objects whose lightmap has no sky light (the oil tanks) have all of it, as the game reads those files.

Some of it is not the game's: the sea gets clear at the shore by the heightmap's depth, where the game's ends in steps, and
the grass is a little larger and denser.

## Looking at it

In `src/BF2WebAdmin.Web`, with `npx vite --port 5211 --strictPort` running:

- `/dev/arena.html` shows the arena alone (`?q=low` the low quality, `?fog=thin` the thin fog, `?shadow=1` a box with a shadow, `?map=` another map)
- `node dev/arena-shoot.mjs --out ../../artifacts/arena` takes screenshots from fixed cameras and prints draw calls,
  triangles and frame times
- `node dev/arena-check.mjs` checks raycasts, dispose, an abort and the fallback to the live viewer's map

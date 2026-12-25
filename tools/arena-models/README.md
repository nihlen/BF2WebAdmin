# Arena models

Builds the replay viewer's helicopters (AH-1Z, Z-10, Mi-28), the TV missile, the rocket and the effect sprites from the
extracted game files, into `src/BF2WebAdmin.Web/public/viewer/arena/models/`. The output is made of the game's files:
it is ignored by git and served from the viewer assets' base like the other models. `src/replay/helis.ts` and
`src/replay/effects.ts` load it; without it they fall back to the live viewer's models and to plain sprites.

From the repo's root, in this order (Blender 4.4, then Python 3.10 with numpy and Pillow; about 20 s together):

```powershell
$objects = '<folder with Objects_client\>'
$out = 'src\BF2WebAdmin.Web\public\viewer\arena\models'
& 'C:\Program Files\Blender Foundation\Blender 4.4\blender.exe' -b --factory-startup --python tools\arena-models\build_models.py -- --objects $objects --out $out
python tools\arena-models\build_textures.py --objects $objects --out $out
```

`build_textures.py` goes last: it writes `manifest.json` (the files and their sizes), which the loader reads first.

| File | What |
|---|---|
| `helis.glb` | The meshes, Draco compressed, without textures. The nodes are described in `build_models.py` |
| `helis.json` | Per helicopter: the hubs, the seats, where the damage smoke comes from and at which health (percent) |
| `<heli>_c`, `_n`, `_r`, `_cockpit`, `_blur` `.webp` | Colour, normal, roughness and metalness (from the game's gloss, the colour map's alpha), the first-person cockpit, the spinning rotor |
| `<heli>_crew.webp` | The pilot and gunner: uniform, pilot kit and head in one texture |
| `weapons_c.webp` | The missile's and rocket's colour map |
| `effects.webp`, `effects.json` | One atlas with every effect sprite and where each is |

The crews (`crew.py`) are the game's soldiers with the pilot kit, posed by the frame of the seat's animation and baked, so
nothing is skinned in the browser. `python tools\arena-models\crew.py <folder with Objects_client>` checks the readers: the
skeleton at rest must undo the meshes' own bone matrices ("off by" near 0).

## Checking

`src/BF2WebAdmin.Web/dev/effects.html` is a harness with synthetic tracks, served by the dev server only, and
`dev/effects-shoot.mjs` takes screenshots of it with the installed Chrome. `*-hitbox-*.png` draw the server's collision
meshes (`models/heli-hitboxes.json`) over the models: they must coincide, since the viewer relies on both having the same
origin and scale.

```powershell
cd src\BF2WebAdmin.Web
$env:UI_FIXTURES = 1; $env:PORT = 5317; npx vite --strictPort
node dev\effects-shoot.mjs ..\..\artifacts\arena-models models   # or: effects, scrub, perf (COMPILE=1: shaders compiled first)
```

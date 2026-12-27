# The game's HUD

Packs Battlefield 2's own HUD for the first person views of the match replays
(`src/BF2WebAdmin.Web/src/replay/hud/game-hud` draws it): the instruments of the pilot and the gunner of the AH-1Z, Z-10
and Mi-28, the TV launcher's and missile's screen, the bars at the bottom, and the radio menu. The files are made of the game's, so they
are not in git: the output folder is ignored. Without them the player shows its own TV sight and plates.

```
python tools/arena-hud/build_hud.py --input <input> --fonts <game>/mods/bf2/Fonts_client.zip --out src/BF2WebAdmin.Web/public/viewer/arena/hud
```

Needs Python 3.10 or later with numpy and Pillow (`pip install numpy pillow`), and takes a few seconds.

| Argument | What |
|---|---|
| `--input` | The folder with `Menu_client/`, the extracted `Menu_client.zip` |
| `--fonts` | The game's `Fonts_client.zip`: the digits are not in `Menu_client.zip` |
| `--out` | Where the three files go |

## What it writes

About 100 kB; the build stops above 350 kB.

| File | What |
|---|---|
| `masks.webp` | The shapes the game colours itself (only their alpha is kept), and the fonts |
| `colours.webp` | What has colours of its own: the TV's frame, the helicopters' icons, the seats, the bars' panels, the radio menu |
| `hud.json` | Where everything is in the two, the fonts' measures, and the layout: per helicopter what the pilot, the gunner and the TV picture show where, the weapons' magazines, the blocks at the bottom, and the radio menu |

The layout is written out in `build_hud.py`, in the game's 800x600, from `Menu/HUD/HudSetup/**.con` and the weapons'
`.tweak` files. The game stretches the 800x600 to the whole window, and so does the player. Where the menu code moves
things (the blocks at the bottom), and the transparency of their panels, come from measuring screenshots.

A changed layout needs a new build; a changed meaning of its fields a new `version` (`assets.ts` refuses any other).

"""
Writes the replay viewer's textures as WebP: the helicopters' (colour, normal, roughness, cockpit, rotor blur) and one
atlas with every effect sprite, plus atlas.json with where each is. See README.md for the command.

The sources are the PNG copies next to the game's DDS files.
"""
import argparse
import json
import os

import numpy as np
from PIL import Image

from crew import ATLAS, ATLAS_SIZE, Crew

# (vehicle, size of the colour map, of the normal map, of the roughness map)
VEHICLES = [
    ("ah1z", (2048, 512), (2048, 512), (2048, 512)),
    ("z10", (1024, 1024), (1024, 1024), (1024, 1024)),
    ("havoc", (2048, 1024), (2048, 1024), (512, 256)),
]

# Effect sprites: name -> (file under Effects/Textures, size of the whole sheet, frames per row, rows)
SPRITES = {
    "fire2smoke": ("animated/anim_fireball_02", 512, 4, 4),
    "blast": ("animated/anim_grenade2", 512, 4, 4),
    "cloud": ("animated/exp_cloud06", 512, 4, 4),
    "burning": ("animated/anim_firetest", 512, 4, 4),
    "dirtblast": ("animated/anim_dirtexp_2", 512, 4, 4),
    "smoke": ("animated/Anim_smoke2", 256, 2, 2),
    "smoke2": ("animated/Anim_smoke", 256, 2, 2),
    "flame": ("animated/anim_flame2", 256, 2, 2),
    "dirt": ("animated/anim_dirt_speed2", 256, 2, 2),
    "gravel": ("animated/anim_gravel_02", 256, 2, 2),
    "burst": ("dirt/dirt_bigburst", 256, 1, 1),
    "spray": ("water/waterSpray", 256, 1, 1),
    "ripples": ("water/waterRipples", 256, 1, 1),
    "draft": ("water/rotrodraft_1", 256, 1, 1),
    "flash": ("singles/flash", 128, 1, 1),
    "fireball": ("fire/fireball_single5", 256, 1, 1),
    "streaks": ("streaks/exp_streaks", 256, 1, 1),
    "muzzle": ("fire/muzz_25mm_o", 128, 1, 1),
    "spark": ("streaks/metal_spark", 128, 1, 1),
    "sparks": ("streaks/sparks2", 128, 1, 1),
    "star": ("small_singles/flare_star1", 128, 1, 1),
    "glow": ("small_singles/glow", 64, 1, 1),
    "point": ("point/point", 64, 1, 1),
}
ATLAS_WIDTH = 2048


def parse_args():
    p = argparse.ArgumentParser()
    p.add_argument("--objects", required=True, help="The folder with Objects_client/")
    p.add_argument("--out", required=True)
    return p.parse_args()


def index_pngs(root):
    return {n.lower(): os.path.join(r, n) for r, _, names in os.walk(root) for n in names if n.lower().endswith(".png")}


def bleed(rgba):
    """Fills the colour of transparent pixels from their neighbours, so filtering and mipmaps don't darken the edges"""
    rgb = np.asarray(rgba.convert("RGB"), float)
    a = np.asarray(rgba.split()[3], float)[..., None] / 255
    out = np.zeros_like(rgb)
    # A pyramid: each level averages by alpha, and the holes take the next coarser level's colour
    levels = [(rgb * a, a)]
    while min(levels[-1][0].shape[:2]) > 2:
        c, w = levels[-1]
        levels.append(tuple(v[0::2, 0::2] + v[1::2, 0::2] + v[0::2, 1::2] + v[1::2, 1::2] for v in (c, w)))
    out = levels[-1][0] / np.maximum(levels[-1][1], 1e-4)
    for c, w in reversed(levels[:-1]):
        out = np.repeat(np.repeat(out, 2, 0), 2, 1)
        own = np.clip(w * 4, 0, 1)
        out = out * (1 - own) + c / np.maximum(w, 1e-4) * own
    return Image.merge("RGBA", (*Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).split(), rgba.split()[3]))


def main():
    args = parse_args()
    client = os.path.join(args.objects, "Objects_client")
    air = index_pngs(os.path.join(client, "Vehicles", "Air"))
    sizes = {}

    def save(image, name, **options):
        path = os.path.join(args.out, name)
        image.save(path, "WEBP", method=6, **options)
        sizes[name] = os.path.getsize(path) / 1024

    for v, color, normal, rough in VEHICLES:
        c = Image.open(air[f"ahe_{v}_c.png"]).convert("RGBA")
        save(c.convert("RGB").resize(color, Image.LANCZOS), f"{v}_c.webp", quality=90)
        save(Image.open(air[f"ahe_{v}_b.png"]).convert("RGB").resize(normal, Image.LANCZOS), f"{v}_n.webp", quality=92)
        # The colour map's alpha is the game's gloss. three.js takes roughness from green and metalness from blue: bright
        # gloss is bare metal and glass, the paint's low values spread over the matt half
        gloss = np.asarray(c.split()[3].resize(rough, Image.LANCZOS), float) / 255
        roughness = np.clip(0.88 - 0.75 * np.sqrt(gloss) * 0.9, 0.18, 0.95)
        metal = np.clip((gloss - 0.35) * 1.5, 0, 0.8)
        orm = np.stack([np.ones_like(gloss), roughness, metal], 2)
        save(Image.fromarray((orm * 255).astype(np.uint8)), f"{v}_r.webp", quality=82)
        save(Image.open(air[f"ahe_{v}_cockpit_c.png"]).convert("RGB").resize((1024, 1024), Image.LANCZOS), f"{v}_cockpit.webp", quality=84)
    people = {**index_pngs(os.path.join(client, "soldiers")), **index_pngs(os.path.join(client, "Kits"))}
    for v, *_ in VEHICLES:
        sheet = Image.new("RGB", ATLAS_SIZE)
        for part, texture in Crew(client, f"ahe_{v}").textures.items():
            left, top, width, height = (round(f * s) for f, s in zip(ATLAS[part], ATLAS_SIZE * 2))
            sheet.paste(Image.open(people[f"{texture}.png"]).convert("RGB").resize((width, height), Image.LANCZOS), (left, top))
        save(sheet, f"{v}_crew.webp", quality=76)
    for v, main_blur, tail_blur in (("ah1z", "ahe_ah1z_rotor_c", None), ("z10", "ahe_z10_rotor_c", "ahe_z10_tailrotor_c"),
                                    ("havoc", "ahe_havoc_mainrotor_blurred_c", "ahe_havoc_tailrotor_blurred_c")):
        save(bleed(Image.open(air[f"{main_blur}.png"]).convert("RGBA").resize((256, 256), Image.LANCZOS)), f"{v}_blur.webp", quality=80)
        if tail_blur:
            save(bleed(Image.open(air[f"{tail_blur}.png"]).convert("RGBA").resize((256, 256), Image.LANCZOS)), f"{v}_tail_blur.webp", quality=80)
    weapons = index_pngs(os.path.join(client, "Weapons", "Armament", "missiles", "textures"))
    save(Image.open(weapons["us_projectiles_c.png"]).convert("RGB").resize((512, 512), Image.LANCZOS), "weapons_c.webp", quality=80)

    # The atlas: shelves of descending height
    effects = os.path.join(client, "Effects", "Textures")
    order = sorted(SPRITES.items(), key=lambda s: -s[1][1])
    x = y = shelf = 0
    placed, images = {}, {}
    for name, (file, size, cols, rows) in order:
        if x + size > ATLAS_WIDTH:
            x, y, shelf = 0, y + shelf, 0
        placed[name] = {"x": x, "y": y, "s": size, "cols": cols, "rows": rows}
        images[name] = bleed(Image.open(os.path.join(effects, file + ".png")).convert("RGBA").resize((size, size), Image.LANCZOS))
        x, shelf = x + size, max(shelf, size)
    height = (y + shelf + 255) // 256 * 256
    atlas = Image.new("RGBA", (ATLAS_WIDTH, height))
    for name, p in placed.items():
        atlas.paste(images[name], (p["x"], p["y"]))
    save(atlas, "effects.webp", quality=82, alpha_quality=88, exact=True)
    json.dump({"width": ATLAS_WIDTH, "height": height, "sprites": placed}, open(os.path.join(args.out, "effects.json"), "w"), separators=(",", ":"))

    for name, kb in sorted(sizes.items(), key=lambda s: -s[1]):
        print(f"ARENA {name}: {kb:.0f} KB")
    # What the loader's progress counts with; last, so it stands for a finished build
    files = {f: os.path.getsize(os.path.join(args.out, f)) for f in sorted(os.listdir(args.out)) if f != "manifest.json"}
    json.dump({"files": files}, open(os.path.join(args.out, "manifest.json"), "w"), separators=(",", ":"))
    total = sum(os.path.getsize(os.path.join(args.out, f)) for f in os.listdir(args.out))
    print(f"ARENA the whole folder: {total / 1024:.0f} KB, atlas {ATLAS_WIDTH}x{height}")


main()

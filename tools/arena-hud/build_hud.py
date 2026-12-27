"""Packs the game's own HUD for the replay player's first person views.

Reads the HUD's textures and fonts and writes two WebP atlases and hud.json (where everything is in them, and what every
seat of every attack helicopter shows where), which src/BF2WebAdmin.Web/src/replay/hud/game-hud draws. See README.md.
"""
import argparse
import io
import json
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

BUDGET = 350_000
AIR = "Vehicles/Icons/Hud/Air/Attack"

# ----------------------------------------------------------------------------------------------------------------------
# The textures. Nearly all are a white shape in the alpha channel that the game colours: those are masks, the rest keep
# their own colours. A crop leaves out what the game draws outside its 800x600 picture

MASKS = {
    # AH-1Z
    "ah1z_climbbar": f"{AIR}/Ah1z/ah1z_climbbar.dds",
    "ah1z_climbarrow": f"{AIR}/Ah1z/ah1z_climdarrow.dds",
    "ah1z_compass": f"{AIR}/Ah1z/ah1z_compas.dds",
    "ah1z_compassarrow": f"{AIR}/Ah1z/ah1z_compasarrow.dds",
    "ah1z_crosshair": f"{AIR}/Ah1z/ah1z_crosshair.dds",
    "ah1z_gunnerbar": f"{AIR}/Ah1z/ah1z_gunnerbar.dds",
    "ah1z_gunnercross": f"{AIR}/Ah1z/ah1z_gunnercross.dds",
    "ah1z_gunnerview": f"{AIR}/Ah1z/ah1z_gunnerwiew.dds",
    "ah1z_hover": f"{AIR}/Ah1z/ah1z_hoverpos.dds",
    "ah1z_percent": f"{AIR}/Ah1z/ah1z_procent.dds",
    "ah1z_torque": f"{AIR}/Ah1z/ah1z_torque.dds",
    "ah1z_horizon": f"{AIR}/F15/Navigation/horizon.dds",
    # Z-10
    "z10_climbbar": f"{AIR}/Z10/z10_climbbar.tga",
    "z10_compass": f"{AIR}/Z10/z10_compas.dds",
    "z10_compassarrow": f"{AIR}/Z10/z10_compasarrow.tga",
    "z10_crosshair": f"{AIR}/Z10/z10_crosshair.tga",
    "z10_gunnerbar": f"{AIR}/Z10/z10_gunnerbar.dds",
    "z10_gunnercross": f"{AIR}/Z10/z10_gunnercrosshair.tga",
    "z10_gunnerview": f"{AIR}/Z10/z10_gunnerwiew.dds",
    "z10_hover": f"{AIR}/Z10/z10_hoverpos.tga",
    "z10_km": f"{AIR}/Z10/z10_km.tga",
    "z10_needle": f"{AIR}/Z10/z10_meterarrowOld.dds",
    "z10_percent": f"{AIR}/Z10/z10_procent.tga",
    "z10_torque": f"{AIR}/Z10/z10_torque.tga",
    "su30_horizon": f"{AIR}/Su30/Navigation/horizon.tga",
    # Mi-28
    "havoc_climbbar": f"{AIR}/havoc/havoc_climbbar.dds",
    "havoc_compass": f"{AIR}/havoc/havoc_compas.dds",
    "havoc_compassarrow": f"{AIR}/havoc/havoc_compasarrow.dds",
    "havoc_crosshair": f"{AIR}/havoc/havoc_crosshair.dds",
    "havoc_gunnerbar": f"{AIR}/havoc/havoc_gunnerbar.dds",
    "havoc_gunnercross": f"{AIR}/havoc/havoc_gunnercross.dds",
    "havoc_gunnerview": f"{AIR}/havoc/havoc_gunnerwiew.dds",
    "havoc_hover": f"{AIR}/havoc/havoc_hoverpos.dds",
    "havoc_needle": f"{AIR}/havoc/havoc_meterarrow.dds",
    "havoc_speed": f"{AIR}/havoc/havoc_speed.dds",
    "havoc_torque": f"{AIR}/havoc/havoc_torque.dds",
    # The TV picture
    "tv_ticks": (f"{AIR}/F15/LaserGuided/laserHud.dds", (113, 0, 913, 512)),
    "tv_ticks_havoc": (f"{AIR}/Su34/LaserGuided/laserHud.dds", (113, 0, 913, 512)),
    "tv_box_havoc": f"{AIR}/Su34/TVGuided/tvGuided_Trackbox.dds",
    "tv_box": f"{AIR}/F15/TVGuided/tvGuided_Trackbox.dds",
    "tv_feed": f"{AIR}/F15/TVGuided/tvGuidedtext_MissileCameraFeed.dds",
    "tv_cursor": f"{AIR}/Su34/TVGuided/tvGuided_Crosshair.dds",
    # The bars at the bottom
    "container_long": "Bars/healthContainer.tga",
    "container_short": "Bars/shortHealthContainer.tga",
    "container_weapon": "Bars/weaponContainer.tga",
    "container_reload": "Bars/reloadContainer.tga",
    "bar_long": "Bars/longHealthSprintBar.tga",
    "bar_short": "Bars/shortHealthSprintBar.tga",
    "bar_shot": "Bars/oneShotAmmobar.tga",
    "back_digits": "Bars/DigitalNumberBackround_FourDigit.tga",
    "icon_health": "Player/Icons/Hud/healthIcon.dds",
    "icon_sprint": "Player/Icons/Hud/sprintIcon.tga",
    "icon_armor": "Vehicles/Common/armorIcon.dds",
    "icon_eternal": "Weapons/Icons/Hud/eternal.tga",
    "icon_reload": "Weapons/Icons/Hud/reload.tga",
}
COLOURS = {
    "tv_frame": (f"{AIR}/F15/LaserGuided/laserFrame.dds", (0, 0, 800, 600)),
    "back_health": "Bars/healthBackground.tga",
    "back_ammo": "Bars/ammoBackground.tga",
    "ah1z_icon": "Vehicles/Icons/Hud/VehicleIcons/cobra.tga",
    "z10_icon": "Vehicles/Icons/Hud/VehicleIcons/Z10_Mangusta.tga",
    "havoc_icon": "Vehicles/Icons/Hud/VehicleIcons/havoc.tga",
    "seat_own": "Vehicles/Icons/Hud/Positions/vehiclePositionPlayerBlue.tga",
    "seat_mate": "Vehicles/Icons/Hud/Positions/vehiclePositionTeamBlue.tga",
    "seat_empty": "Vehicles/Icons/Hud/Positions/vehiclePositionEmpty.tga",
}
ROSE_PARTS = ("circle", "top", "bottom", *(f"{side}0{n}" for side in "LR" for n in range(1, 5)))
for part in ROSE_PARTS:
    COLOURS[f"rose_{part}"] = f"Communication/Rose/unSelected_{part}.tga"
    COLOURS[f"rose_{part}_lit"] = f"Communication/Rose/Selected_{part}.tga"
# The file, and the characters used of it
FONTS = {
    "vehicle": ("vehicleHudFont_6", "0123456789-"), "digits": ("digitalNumbers", "0123456789-"), "small": ("digitalSmallNumbers", "0123456789-"),
    "rose": ("English/commRoseFontLocalBold_9", "ABCDEFGHIJKLMNOPQRSTUVWXYZ, "),
}

# ----------------------------------------------------------------------------------------------------------------------
# What is shown where, in the game's 800x600, from Menu/HUD/HudSetup (Vehicles/Air/*, HudSetupMain, the vehicle and
# weapon parts) and measured in the running game where the menu code moves them.
#
#   pic    a picture; bank: turned with the horizon, and moved with the nose
#   strip  a longer picture behind a window: border is what the texture has beyond one turn, offset where 0 is
#   bar    a picture shown up to a value, from: the side it is full at last, snap: the width of one piece
#   text   a number in one of the fonts
#   hover  the picture that drifts from the middle of its window when the helicopter hovers
#   tint   hud (the helicopter's), cream, faded, black; none: its own colours
#   when   only then (game-hud/values.ts)


def pic(img, x, y, w, h, tint="hud", **more):
    return {"k": "pic", "img": img, "at": [x, y, w, h], "tint": tint, **more}


def strip(img, x, y, w, h, size, axis, value, border, offset, tint="hud", **more):
    return {"k": "strip", "img": img, "at": [x, y, w, h], "size": size, "axis": axis, "value": value, "border": border,
            "offset": offset, "tint": tint, **more}


def bar(img, x, y, w, h, start, value, snap, tint="cream", **more):
    return {"k": "bar", "img": img, "at": [x, y, w, h], "from": start, "value": value, "snap": snap, "tint": tint, **more}


def text(font, x, y, w, h, align, value, tint="hud", **more):
    return {"k": "text", "font": font, "at": [x, y, w, h], "align": align, "value": value, "tint": tint, **more}


AH1Z_PILOT = [
    strip("ah1z_compass", 340, 100, 128, 32, [256, 32], "x", "heading", 76, 19, wrap=True),
    pic("ah1z_compassarrow", 393, 131, 16, 16),
    pic("ah1z_horizon", 272, 296, 256, 8, bank=True),
    pic("ah1z_crosshair", 384, 284, 32, 32),
    {"k": "hover", "img": "ah1z_hover", "at": [280, 100, 240, 360], "middle": [385, 280], "size": [32, 32], "tint": "hud"},
    pic("ah1z_climbbar", 520, 110, 32, 256),
    strip("ah1z_climbarrow", 520, 191, 16, 148, [16, 256], "y", "climb", 35, -70, snap=[4, 4]),
    pic("ah1z_torque", 252, 189, 32, 256),
    bar(None, 262, 198, 5, 141, "bottom", "torque", 1, "hud"),
    text("vehicle", 251, 263, 40, 10, "right", "torqueText"),
    pic("ah1z_percent", 290, 261, 16, 16),
    text("vehicle", 230, 372, 40, 10, "right", "speed"),
    text("vehicle", 506, 372, 40, 10, "center", "altitude"),
    pic("ah1z_gunnerbar", 362, 380, 128, 32),
    strip("ah1z_gunnerview", 335, 384, 123, 16, [128, 16], "x", "gunner", 22, -61, wrap=True),
]
AH1Z_GUNNER = [pic("ah1z_gunnercross", 369, 269, 64, 64)]

Z10_PILOT = [
    strip("z10_compass", 324, 156, 149, 24, [512, 32], "x", "heading", 223, 32, wrap=True),
    pic("z10_compassarrow", 397, 156, 7, 16),
    pic("su30_horizon", 285, 296, 231, 3, bank=True),
    pic("z10_crosshair", 391, 290, 17, 17),
    {"k": "hover", "img": "z10_hover", "at": [278, 156, 243, 287], "middle": [385, 280], "size": [27, 27], "tint": "hud"},
    pic("z10_climbbar", 520, 192, 17, 170),
    strip("z10_needle", 520, 205, 24, 153, [24, 256], "y", "climb", 115, -65, snap=[15, 15]),
    pic("z10_torque", 250, 190, 41, 173),
    strip("z10_needle", 265, 205, 24, 153, [24, 256], "y", "torqueAngle", 115, -136, snap=[15, 15]),
    text("vehicle", 253, 281, 40, 10, "right", "torqueText"),
    pic("z10_percent", 293, 282, 13, 9),
    text("vehicle", 227, 364, 40, 10, "right", "speed"),
    pic("z10_km", 267, 366, 15, 8),
    text("vehicle", 508, 364, 40, 10, "center", "altitude"),
    pic("z10_gunnerbar", 359, 397, 128, 34),
    strip("z10_gunnerview", 359, 402, 79, 12, [128, 12], "x", "gunner", 22, -34),
]
Z10_GUNNER = [pic("z10_gunnercross", 384, 284, 31, 31, alpha=0.9)]

HAVOC_PILOT = [
    strip("havoc_compass", 290, 125, 200, 32, [512, 32], "x", "heading", 152, 121, wrap=True),
    pic("havoc_compassarrow", 393, 156, 16, 16),
    pic("su30_horizon", 285, 296, 231, 3, bank=True),
    pic("havoc_crosshair", 385, 284, 32, 32),
    {"k": "hover", "img": "havoc_hover", "at": [280, 100, 240, 360], "middle": [385, 280], "size": [32, 32], "tint": "hud"},
    pic("havoc_climbbar", 490, 200, 64, 256),
    strip("havoc_needle", 494, 225, 32, 115, [32, 256], "y", "climb", 141, -45, snap=[13, 13]),
    pic("havoc_torque", 252, 190, 64, 256),
    strip("havoc_needle", 257, 215, 32, 163, [32, 256], "y", "torqueAngle", 92, -150, snap=[13, 13]),
    text("vehicle", 241, 201, 40, 10, "right", "torqueText"),
    pic("havoc_speed", 485, 393, 128, 32),
    text("vehicle", 478, 408, 40, 10, "right", "speed"),
    text("vehicle", 496, 212, 40, 10, "center", "altitude"),
    pic("havoc_gunnerbar", 362, 397, 128, 32),
    strip("havoc_gunnerview", 365, 405, 79, 16, [128, 16], "x", "gunner", 8, -34),
]
HAVOC_GUNNER = [pic("havoc_gunnercross", 369, 269, 64, 64)]


def tv(feed=False, kind=""):
    nodes = [
        pic(f"tv_ticks{kind}", 0, 39, 800, 512, "black"),
        pic(f"tv_box{kind}", 274, 183, 256, 256, "black"),
        {"k": "cursor", "img": "tv_cursor", "size": [128, 128], "tint": "black"},
    ]
    if feed:
        nodes += [
            pic("tv_feed", 350, 469, 128, 16, "black", when="feed"),
            bar(None, 365, 488, 130, 7, "left", "missileLife", 1, "black", when="missile"),
        ]
    return nodes + [pic("tv_frame", 0, 0, 800, 600, None)]


# The texture's own panels are drawn at the player's menu transparency: 0.15 in the screenshots
PANEL = 0.15


def bottom_left(icon, seats):
    return [
        pic("back_health", -103, -2, 400, 39, None, alpha=PANEL),
        pic("container_long", 6, 12, 133, 6, "cream"),
        pic("icon_health", 8, 5, 16, 16, "cream"),
        pic("bar_long", 24, 7, 111, 8, "faded"),
        bar("bar_long", 24, 7, 111, 8, "left", "health", 4, low=True),
        pic("container_long", 6, 26, 133, 6, "faded"),
        pic("icon_sprint", 6, 23, 13, 5, "faded"),
        pic("bar_long", 24, 24, 111, 5, "faded"),
        pic(icon, 149, 1, 80, 35, None),
        *[{"k": "seat", "seat": i, "at": [149 + x, 1 + y, 8, 8]} for i, (x, y) in enumerate(seats)],
        pic("container_short", 233, 12, 100, 6, "cream"),
        pic("icon_armor", 234, 5, 16, 16, "cream"),
        pic("bar_short", 250, 7, 79, 8, "faded"),
        bar("bar_short", 250, 7, 79, 8, "left", "armor", 4, low=True),
        pic("container_short", 233, 26, 100, 6, "faded"),
        pic("icon_sprint", 232, 23, 13, 5, "faded"),
        pic("bar_short", 250, 24, 79, 5, "faded"),
    ]


BOTTOM_RIGHT = [
    pic("back_ammo", 301, 64, 400, 39, None, alpha=PANEL),
    pic("container_weapon", 321, 78, 133, 6, "cream"),
    pic("bar_short", 325, 73, 79, 8, "faded", when="magazine"),
    bar("bar_short", 325, 73, 79, 8, "right", "ammo", 4, when="magazine", low=True),
    pic("bar_shot", 325, 73, 79, 8, "faded", when="single"),
    bar("bar_shot", 325, 73, 79, 8, "right", "ammo", 1, when="single"),
    pic("back_digits", 412, 71, 34, 10, "faded"),
    text("digits", 414, 70, 34, 10, "right", "rounds", "cream", low="ammo"),
    text("small", 449, 65, 30, 16, "left", "magazines", "cream", when="counted"),
    pic("container_reload", 321, 93, 88, 5, "faded", when="ready"),
    pic("container_reload", 321, 93, 88, 5, "cream", when="reloading"),
    pic("bar_short", 325, 90, 79, 5, "faded"),
    bar("bar_short", 325, 90, 79, 5, "right", "reload", 4, when="reloading"),
    pic("icon_reload", 412, 88, 32, 12, "cream", when="reloading"),
    pic("icon_eternal", 412, 88, 32, 12, "cream", when="eternal"),
]

# The radio menu of a vehicle (Communication/RadioVehicle.con and HudElementsRadioVehicleComm.con): what a player says, its
# bar and where, the side it slides in from (radians), and its text's place. The one in the middle stays where it is


def said(say, img, x, y, side, label_x, label_y, label_width, label):
    return {"say": say, "img": f"rose_{img}", "at": [x, y], "side": side, "label": [label_x, label_y, label_width, 10], "text": label}


ROSE = [
    said("spotted", "circle", 345, 245, None, 376, 293, 47, "SPOTTED"),
    said("go", "top", 285, 222, -1.57, 353, 229, 85, "GO, GO, GO"),
    said("getIn", "R01", 426, 248, -2.44, 481, 254, 85, "GET IN"),
    said("negative", "R02", 449, 273, 3.14, 503, 279, 85, "NEGATIVE"),
    said("sorry", "R03", 449, 298, 3.14, 503, 304, 85, "SORRY"),
    said("ammo", "R04", 426, 324, 2.44, 481, 330, 85, "NEED AMMO"),
    said("bailOut", "bottom", 285, 350, 1.57, 353, 356, 85, "BAIL OUT"),
    said("repair", "L04", 181, 324, 0.7, 235, 330, 85, "NEED REPAIRS"),
    said("thanks", "L03", 150, 298, 0, 208, 304, 85, "THANK YOU"),
    said("roger", "L02", 150, 273, 0, 208, 279, 85, "ROGER THAT"),
    said("backup", "L01", 182, 248, -0.7, 235, 254, 85, "NEED BACKUP"),
]

# Rounds in a magazine, magazines (0: never runs out) and seconds to load one, from the weapons' .tweak files
ROCKETS = {"rounds": 8, "magazines": 5, "reload": 8}
MISSILES = {"rounds": 1, "magazines": 8, "reload": 6.65}
GUN = {"rounds": 900, "magazines": 0, "reload": 8}

LAYOUT = {
    "size": [800, 600],
    # The corner blocks' places: the menu code slides them in
    "left": [-1, 563],
    "right": [337, 497],
    "tints": {
        "cream": [0.8275, 0.8235, 0.702], "faded": [0.384, 0.376, 0.321, PANEL], "black": [0, 0, 0], "low": [0.949, 0.184, 0.184],
        "rose": [0.937, 0.929, 0.831],
    },
    "helis": {
        "ahe_ah1z": {
            "tint": [0, 0.8, 0], "pilot": AH1Z_PILOT, "gunner": AH1Z_GUNNER, "tv": tv(feed=True),
            "left": bottom_left("ah1z_icon", [(56, 14), (64, 14)]), "weapons": {"pilot": ROCKETS, "gun": GUN, "tv": MISSILES},
        },
        "ahe_z10": {
            "tint": [0.5725, 0.8666, 0.2352], "pilot": Z10_PILOT, "gunner": Z10_GUNNER, "tv": tv(),
            "left": bottom_left("z10_icon", [(49, 13), (62, 13)]), "weapons": {"pilot": ROCKETS, "gun": GUN, "tv": MISSILES},
        },
        "ahe_havoc": {
            "tint": [0.925, 0.424, 0.267], "pilot": HAVOC_PILOT, "gunner": HAVOC_GUNNER, "tv": tv(kind="_havoc"),
            "left": bottom_left("havoc_icon", [(55, 13), (64, 13)]), "weapons": {"pilot": ROCKETS, "gun": {**GUN, "rounds": 450}, "tv": MISSILES},
        },
    },
    "right_nodes": BOTTOM_RIGHT,
    "rose": ROSE,
}

# ----------------------------------------------------------------------------------------------------------------------


def pack(images, width):
    """Rows of falling height, two empty pixels between the images: name -> place, and the atlas"""
    gap = 2
    x = y = row = 0
    places = {}
    for name, image in sorted(images.items(), key=lambda item: (-item[1].height, -item[1].width, item[0])):
        if x + image.width > width:
            x, y, row = 0, y + row + gap, 0
        places[name] = [x, y, image.width, image.height]
        x += image.width + gap
        row = max(row, image.height)
    atlas = Image.new("RGBA", (width, y + row))
    for name, image in images.items():
        atlas.paste(image, tuple(places[name][:2]))
    return places, atlas


def spread(image):
    """Colours for the see-through pixels, from their neighbours: nothing dark bleeds in when the picture is scaled"""
    data = np.asarray(image).astype(np.float32)
    colour, weight = data[..., :3] * (data[..., 3:] > 0), (data[..., 3:] > 0).astype(np.float32)
    for _ in range(12):
        near = sum(np.roll(colour, s, a) for a in (0, 1) for s in (-1, 1))
        count = sum(np.roll(weight, s, a) for a in (0, 1) for s in (-1, 1))
        new = (weight == 0) & (count > 0)
        colour = np.where(new, near / np.maximum(count, 1), colour)
        weight = np.where(new, 1, weight)
    data[..., :3] = np.where(weight > 0, colour, 60)
    return Image.fromarray(data.round().astype(np.uint8), "RGBA")


def read(folder, source):
    file, box = source if isinstance(source, tuple) else (source, None)
    image = Image.open(folder / file).convert("RGBA")
    return image.crop(box) if box else image


def read_font(archive, name, characters):
    """A .dif: per character its left bearing, width, right bearing and drop, and its box in the texture"""
    # The folders in the archive are for lower resolutions
    names = {n.lower(): n for n in archive.namelist()}
    find = lambda ending: archive.read(names[f"{name.lower()}{ending}"])
    image = Image.open(io.BytesIO(find(".dds"))).convert("RGBA")
    glyphs = {}
    for line in find(".dif").decode("latin-1").splitlines():
        parts = line.split()
        if len(parts) != 9:
            continue
        left, width, right = (round(float(p), 2) for p in parts[1:4])
        char, drop, x0, y0, x1, y1 = (int(parts[i]) for i in (0, 4, 5, 6, 7, 8))
        if chr(char) in characters:
            glyphs[chr(char)] = [left, width, right, drop, x0, y0, x1 - x0, y1 - y0]
    # Only the rows they are in
    return image.crop((0, 0, image.width, max(g[5] + g[7] for g in glyphs.values()))), glyphs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True, help="the folder with Menu_client/ (extracted Menu_client.zip)")
    parser.add_argument("--fonts", type=Path, required=True, help="the game's Fonts_client.zip")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    folder = args.input / "Menu_client/HUD/Texture/Ingame"
    masks = {name: read(folder, source) for name, source in MASKS.items()}
    fonts = {}
    with zipfile.ZipFile(args.fonts) as archive:
        for name, font in FONTS.items():
            masks[f"font_{name}"], fonts[name] = read_font(archive, *font)
    # The colour is the player's: what is left is the shape
    for name, image in masks.items():
        white = Image.new("RGBA", image.size, (255, 255, 255, 0))
        white.putalpha(image.getchannel("A"))
        masks[name] = white
    colours = {name: spread(read(folder, source)) for name, source in COLOURS.items()}

    args.out.mkdir(parents=True, exist_ok=True)
    mask_places, mask_atlas = pack(masks, 1024)
    colour_places, colour_atlas = pack(colours, 1024)
    mask_atlas.save(args.out / "masks.webp", lossless=True, quality=100, method=6)
    colour_atlas.save(args.out / "colours.webp", quality=88, alpha_quality=90, method=6)
    layout = {"version": 1, "masks": mask_places, "colours": colour_places, "fonts": fonts, **LAYOUT}
    (args.out / "hud.json").write_text(json.dumps(layout, separators=(",", ":")), "utf-8")

    total = 0
    for file in ("masks.webp", "colours.webp", "hud.json"):
        size = (args.out / file).stat().st_size
        total += size
        print(f"{file:14} {size / 1000:7.1f} kB")
    print(f"{'total':14} {total / 1000:7.1f} kB of {BUDGET / 1000:.0f}")
    if total > BUDGET:
        raise SystemExit("over the budget")


if __name__ == "__main__":
    main()

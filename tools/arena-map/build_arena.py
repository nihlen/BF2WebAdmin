"""
Builds the match replay viewer's arena (arena.json, *.bin) of a BF2 level from the extracted game files. See README.md.
"""
import argparse
import collections
import concurrent.futures as futures
import glob
import io
import json
import math
import os
import re
import struct
import zipfile

import numpy as np
from PIL import Image

import bf2files
from pack import Pack, webp

HEIGHT_STEP = 0.02      # m, the heightmap's resolution in the download
POSITION_STEP = 1 / 256  # m, of object vertices
UV_STEP = 1 / 2048
LIGHTMAP_UV_STEP = 1 / 4096
LIGHTMAP_PAGE = 2048
DETAIL_SIZE = (512, 2048)
BASE_SIZE = (512, 2048)
DIRT_SIZE = (256, 2048)
LEAF_SIZE = 1024
NEAR_MAX_TRIS = 7000    # the most detailed LOD with at most this many triangles is the near one
SKYDOME_U0 = 0.22       # see BF2v2 build_map.py: u = this + (azimuth + dome rotation) / 360
SUN_GLOW = ((0.7, 2.2), (0.25, 9.0))
COLOR_LAYERS = ("Base", "Detail", "Dirt", "Crack")


# The depth in metres that is white in the waterDepth image
WATER_DEPTH = 5


def bf2_to_world(d):
    return [round(d[0], 5), round(d[1], 5), round(-d[2], 5)]


def srgb_hex(c):
    return "#" + "".join(f"{int(round(min(max(v, 0), 1) * 255)):02x}" for v in c)


class Builder:
    def __init__(self, args):
        self.args = args
        self.level = args.level
        self.root = os.path.join(args.objects, "Objects_client")
        self.common = zipfile.ZipFile(os.path.join(args.objects, "Common_client.zip"))
        self.common_names = {n.lower(): n for n in self.common.namelist()}
        self.pack = Pack()
        self.meta = {"version": 3, "name": args.name}
        self.pool = futures.ThreadPoolExecutor(8)
        self.images = []
        self.meshes = {}
        for path in glob.glob(os.path.join(self.root, "**", "*.staticmesh"), recursive=True):
            self.meshes.setdefault(os.path.basename(path)[: -len(".staticmesh")].lower(), path)

    # -- helpers

    def image(self, file, name, pixels, **options):
        """Queues an image: encoded in the pool, added in this order at the end"""
        self.images.append((file, name, self.pool.submit(webp, np.ascontiguousarray(pixels), **options), (pixels.shape[1], pixels.shape[0])))

    def flush_images(self):
        for file, name, job, size in self.images:
            self.pack.image(file, name, job.result(), size)
        self.images = []

    def common_image(self, path):
        name = self.common_names[re.sub(r"^common/", "", path.replace("\\", "/").lower()) + ".dds"]
        return np.asarray(Image.open(io.BytesIO(self.common.read(name))).convert("RGBA"))

    def object_image(self, path):
        path = re.sub(r"^objects/", "", path.replace("\\", "/").lower())
        if not path.endswith(".dds"):
            path += ".dds"
        full = os.path.join(self.root, path)
        return np.asarray(Image.open(full).convert("RGBA")) if os.path.exists(full) else None

    def stitch(self, folder, size, suffix="", fill=(0, 0, 0, 255)):
        """The level's 8x8 tiles as one image, north up: both the tiles and the rows in them count from the south"""
        out = np.empty((8 * size, 8 * size, 4), np.uint8)
        out[:] = fill
        for x in range(8):
            for y in range(8):
                path = f"{self.level}/client/{folder}/tx{x:02}x{y:02}{suffix}.dds"
                if os.path.exists(path):
                    out[y * size:(y + 1) * size, x * size:(x + 1) * size] = np.asarray(Image.open(path).convert("RGBA"))
        return out[::-1]

    # -- terrain

    def terrain(self):
        data = bf2files.parse_heightdata(f"{self.level}/server/Heightdata.con")
        self.sea = data["sea_level"]
        primary = next(m for m in data["maps"] if (m["x"], m["y"]) == (0, 0))
        self.heights = bf2files.load_heightmap(self.level, primary)
        n, step = primary["size"], primary["scale"][0]
        self.extent = (n - 1) * step
        self.pack.grid("terrain.bin", "heights", np.round(self.heights / HEIGHT_STEP))
        self.meta.update(seaLevel=self.sea, extent=self.extent, heightStep=HEIGHT_STEP)

        # The eight outer tiles as one 3x3 raster, thinned; their 1.6 m height steps are smoothed away from the seam
        outer = [m for m in data["maps"] if m is not primary]
        size, scale = outer[0]["size"], outer[0]["scale"][0]
        raster = np.zeros((3 * (size - 1) + 1,) * 2)
        inner = self.heights[:: int(scale / step), :: int(scale / step)]
        for hm in outer + [None]:
            h = inner if hm is None else bf2files.load_heightmap(self.level, hm)
            cx, cy = (0, 0) if hm is None else (hm["x"], hm["y"])
            r, c = (1 - cy) * (size - 1), (cx + 1) * (size - 1)  # y = -1 is south, row 0 is north
            raster[r:r + size, c:c + size] = h
        smooth = raster.copy()
        for _ in range(12):
            p = np.pad(smooth, 1, mode="edge")
            smooth = (p[:-2, 1:-1] + p[2:, 1:-1] + p[1:-1, :-2] + p[1:-1, 2:] + 4 * smooth) / 8
            smooth[size - 1:2 * size - 1, size - 1:2 * size - 1] = inner
        thin = 4
        self.pack.grid("terrain.bin", "outerHeights", np.round(smooth[::thin, ::thin] / (HEIGHT_STEP * 10)))
        self.meta["outer"] = {"cells": (size - 1) // thin, "cell": scale * thin, "heightStep": HEIGHT_STEP * 10}

        color = self.stitch("Colormaps", 512, fill=(166, 146, 109, 255))[..., :3]
        self.image("textures.bin", "color", color, quality=88)
        light = self.stitch("Lightmaps", 512)  # r = water opacity, g = sun (with the surface's angle to it), b = sky
        self.sun_map = light[..., 1].astype(np.float32) / 255
        self.image("textures.bin", "sun", light[..., 1], quality=80)
        self.image("textures.bin", "sky", np.asarray(Image.fromarray(light[..., 2]).resize((1024, 1024), Image.BOX)), quality=85)
        # The sea's depth, to 5 m: the lightmap's own water channel ends in steps at the shore
        at = (np.arange(2048) + 0.5) / 2048 * (n - 1)
        i, f = at.astype(int), at % 1
        rows = self.heights[i] * (1 - f[:, None]) + self.heights[i + 1] * f[:, None]
        depth = np.clip((self.sea - rows[:, i] * (1 - f) - rows[:, i + 1] * f) / WATER_DEPTH, 0, 1)
        self.image("textures.bin", "waterDepth", np.round(depth * 255).astype(np.uint8), quality=90)
        self.meta["waterDepth"] = WATER_DEPTH

        # The six detail layers' weights: three per file, blue first. They are nearly on or off: 2 bits are enough.
        # Open sea has no files: dirt
        details = bf2files.read_terrain_details(f"{self.level}/client/terraindata.raw")
        weights = np.concatenate([self.stitch("Detailmaps", 256, "_1", (255, 0, 0, 255))[..., 2::-1], self.stitch("Detailmaps", 256, "_2")[..., 2::-1]], -1)
        weights = ((weights.astype(int) * 3 + 127) // 255 * 85).astype(np.uint8)
        for i in range(2):
            self.image("textures.bin", f"weights{i}", weights[..., 3 * i:3 * i + 3], lossless=True)
        self.meta["details"] = []
        for i, (texture, side, su, sv, top) in enumerate(details):
            self.image("textures.bin", f"ground{i}", self.common_image(texture)[..., :3], quality=90)
            self.meta["details"].append({"top": top / 256, "side": [su / 256, sv * 0.0061514801] if side else None})
        low = np.asarray(Image.open(f"{self.level}/client/lowdetailtexture.dds").convert("RGB"))
        # Its channels are three independent patterns, which lossy chroma would mix: one grey strip
        self.image("textures.bin", "groundLow", np.concatenate([low[..., i] for i in range(3)], 1), quality=82)

        tiles = [np.asarray(Image.open(f"{self.level}/client/Colormaps/tx_s{i}.dds").convert("RGB")) for i in range(8)]
        # Clockwise from the north-west, each side's turned its own way (matched to the slopes of the heightmaps)
        cells = [(0, 0), (1, 0), (2, 0), (2, 1), (2, 2), (1, 2), (0, 2), (0, 1)]
        turns = {1: 2, 2: 2, 3: 3, 4: 3, 5: 0, 6: 0, 7: 1, 0: 1}
        sheet = np.zeros((1536, 1536, 3), np.uint8)
        sheet[512:1024, 512:1024] = np.asarray(Image.fromarray(color).resize((512, 512), Image.BOX))
        for i, (col, row) in enumerate(cells):
            sheet[row * 512:(row + 1) * 512, col * 512:(col + 1) * 512] = np.rot90(tiles[i], turns[i])[:, ::-1]
        self.image("textures.bin", "outer", sheet, quality=75)

        cover = np.fromfile(f"{self.level}/client/Undergrowth.raw", np.uint8).reshape(1025, 1025)[::-1]
        self.image("textures.bin", "cover", np.where(cover == 2, 128, np.where(cover == 5, 255, 0)).astype(np.uint8), lossless=True)
        grass = np.asarray(Image.open(f"{self.level}/client/UndergrowthAtlas0.dds").convert("RGBA"))
        self.image("textures.bin", "grass", grass[:, : grass.shape[1] * 3 // 4], quality=80)

    # -- roads

    def roads(self):
        templates = {os.path.basename(p)[: -len("_compiled.dat")].lower(): p for p in glob.glob(os.path.join(self.root, "Roads", "**", "*_compiled.dat"), recursive=True)}
        textures, parts = [], []

        def layer(path):
            if path not in textures:
                textures.append(path)
            return textures.index(path)

        for road in bf2files.parse_objects(f"{self.level}/server/CompiledRoads.con"):
            template = bf2files.read_road_template(templates[road["name"]])
            mesh = bf2files.read_road(f"{self.level}/client/Roads/{road['mesh']}")
            p = mesh["positions"] + road["pos"]
            layers = np.tile([layer(t) for t in template["textures"]], (len(p), 1))
            table = np.column_stack([
                np.round(p * [1, 1, -1] / POSITION_STEP), np.round(np.column_stack([mesh["uv0"], mesh["uv1"] * 0.1]) / UV_STEP),
                np.round(mesh["alpha"] * 255), layers,
            ]).astype(np.int64)
            parts.append((template["priority"], table, mesh["tris"][:, [0, 2, 1]]))
            self.meta["roads"] = {"blend": template["blend"], "fade": template["fade"]}
        parts.sort(key=lambda p: p[0])
        vertices, indices, base = [], [], 0
        for _, table, tris in parts:
            table, tris = weld(table, tris)
            vertices.append(table)
            indices.append(tris + base)
            base += len(table)
        self.pack.ints("objects.bin", "roadVertices", np.concatenate(vertices))
        self.pack.ints("objects.bin", "roadIndices", watermark(np.concatenate(indices)))
        self.meta["roads"]["layers"] = len(textures)
        for i, t in enumerate(textures):
            self.image("textures.bin", f"road{i}", self.object_image(t), quality=80)
        print(f"roads: {base} vertices, {sum(len(i) for i in indices)} triangles, {textures}")

    # -- static objects

    def objects(self):
        placed = bf2files.parse_objects(f"{self.level}/server/StaticObjects.con")
        overgrowth = f"{self.level}/server/Overgrowth/OvergrowthCollision.con"
        if os.path.exists(overgrowth):
            placed += bf2files.parse_objects(overgrowth)
        shade = f"{self.level}/server/Overgrowth/OvergrowthShadowmap.raw"
        shade = np.fromfile(shade, np.uint8).reshape(1025, 1025) / 255 if os.path.exists(shade) else np.ones((1025, 1025))
        missing = collections.Counter(o["name"] for o in placed if o["name"] not in self.meshes)
        placed = [o for o in placed if o["name"] in self.meshes]
        print("without a static mesh:", dict(missing))

        self.layers = {k: {} for k in ("Base", "Detail", "Dirt", "Crack", "Leaf", "LeafLod")}
        self.geometries = {g: {"vertices": [], "indices": [], "ranges": []} for g in ("solid", "cutout", "leaf")}
        self.lightmaps = self.read_lightmap_index()
        self.lightmap_rects = {}
        templates, numbers, instances = [], {}, []
        for o in placed:
            if o["name"] not in numbers:
                numbers[o["name"]] = len(templates)
                templates.append(self.template(o["name"]))
            t = templates[numbers[o["name"]]]
            m = np.diag([1, 1, -1]) @ o["rotation"].T @ np.diag([1, 1, -1])
            p = o["pos"] * [1, 1, -1]
            near, far = (self.lightmap(o, lod) for lod in t["lods"])
            sun = self.plant_light(shade, o["pos"]) if t["plant"] else self.sun_at(o["pos"])
            instances.append(np.concatenate([[numbers[o["name"]]], m.ravel(), p, near, far, [sun]]))
        # Rects are known once every lightmap is requested: put the packed places in
        places = self.pack_lightmaps()
        table = np.array([np.concatenate([i[:13], *(places.get(int(k), (0, 0, 0, 0, -1)) for k in i[13:15]), i[15:]]) for i in instances])
        self.pack.floats("objects.bin", "instances", table)
        self.meta["templates"] = templates
        for v in self.geometries["leaf"]["vertices"]:
            v[:, 7] = np.where(v[:, 7] < 0, len(self.layers["Leaf"]) - 1 - v[:, 7], v[:, 7])
        for name, g in self.geometries.items():
            self.pack.ints("objects.bin", f"{name}Vertices", np.concatenate(g["vertices"]))
            self.pack.ints("objects.bin", f"{name}Indices", np.concatenate(g["indices"]))
            self.meta[name] = g["ranges"]
            print(f"{name}: {len(g['ranges'])} geometries, {sum(r[1] for r in g['ranges'])} vertices, {sum(r[3] for r in g['ranges']) // 3} triangles")
        self.object_textures()
        near = sum(self.geometries[g]["ranges"][i][3] // 3 for o in placed for g, i in templates[numbers[o["name"]]]["near"].items())
        far = sum(self.geometries[g]["ranges"][i][3] // 3 for o in placed for g, i in templates[numbers[o["name"]]]["far"].items())
        print(f"{len(placed)} objects of {len(templates)} templates, {near} triangles near, {far} far")

    @staticmethod
    def plant_light(shade, pos):
        """The game's light on a whole plant: from the overgrowth's shadow map (south first, 2 m a step), also for the plants of
        StaticObjects.con, which are marked isOvergrowth"""
        x, z = pos[0] / 2 + 512, pos[2] / 2 + 512
        c, r = int(x), int(z)
        u, v = x - c, z - r
        (a, b), (d, e) = shade[r:r + 2, c:c + 2]
        return float((a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v)

    def sun_at(self, pos, radius=10):
        """How much of the sun reaches an object without a lightmap: the brighter part of the terrain's lightmap around it,
        as the object's own shadow is in there too"""
        n = self.sun_map.shape[0]
        k = n / self.extent
        c, r = int((pos[0] + self.extent / 2) * k), int((self.extent / 2 - pos[2]) * k)
        d = int(radius * k)
        area = self.sun_map[max(r - d, 0):r + d, max(c - d, 0):c + d]
        return float(np.clip(np.percentile(area, 80) / 0.33, 0, 1)) if area.size else 1.0

    def template(self, name):
        mesh = bf2files.read_staticmesh(self.meshes[name])
        tris = [sum(m["inum"] for m in lod) // 3 for lod in mesh["lods"]]
        near = next((i for i, t in enumerate(tris) if t <= NEAR_MAX_TRIS), len(tris) - 1)
        far = len(tris) - 1
        while far > near and tris[far] < 0.04 * tris[near] and tris[far] < 200:
            far -= 1
        vegetation = "/vegitation/" in self.meshes[name].replace("\\", "/").lower()
        radius = float(np.linalg.norm(mesh["positions"], axis=1).max())
        ground = "/roads/" in self.meshes[name].replace("\\", "/").lower()
        result = {"name": name, "lods": (near, far), "radius": round(radius, 2), "plant": vegetation, **({"ground": True} if ground else {}), "near": self.geometry(mesh, near, vegetation)}
        result["far"] = result["near"] if far == near else self.geometry(mesh, far, vegetation)
        return result

    def geometry(self, mesh, lod, vegetation):
        """Adds a LOD's triangles to the groups they are drawn in; {group: number of the geometry in it}"""
        parts = collections.defaultdict(list)
        n = len(mesh["positions"])
        for m in mesh["lods"][lod]:
            maps = {}
            uv_set = 0
            # e.g. BaseDetailDirtNDetail -> Base, Detail, Dirt, NDetail. Maps are listed in the same order, and the
            # texture coordinate sets too
            for name, path in zip(re.findall(r"N?[A-Z][a-z]*", m["technique"]), m["maps"]):
                if name in COLOR_LAYERS:
                    maps[name] = (path.lower(), uv_set)
                    uv_set += 1
            if "Crack" in maps and "Dirt" not in maps and len(mesh["uvs"]) >= 5:
                maps["Crack"] = (maps["Crack"][0], 3)
            leaf = vegetation and "Detail" not in maps
            group = "leaf" if leaf else "cutout" if m["alpha"] else "solid"
            columns = [np.round(mesh["positions"] * [1, 1, -1] / POSITION_STEP), octahedral(mesh["normals"] * [1, 1, -1])]
            if leaf:
                uv = mesh["uvs"][0]
                path = maps["Base"][0]
                # Some of the far leaves' textures are the near ones' again, in the same places
                path = path.replace("_mix_de_le.dds", "_mix_de.dds")
                if path.endswith("_le.dds") or path.endswith("_lod.dds"):
                    # Four in a layer, after the near leaves' layers (numbered from -1 down until those are counted)
                    cell = self.layers["LeafLod"].setdefault(path, len(self.layers["LeafLod"]))
                    uv = (np.clip(uv, 0.005, 0.995) + [cell % 2, cell % 4 // 2]) / 2
                    layer = -1 - cell // 4
                else:
                    layer = self.layers["Leaf"].setdefault(path, len(self.layers["Leaf"]))
                columns += [np.round(uv / UV_STEP), np.full((n, 1), layer)]
            else:
                numbers = []
                for name in COLOR_LAYERS:
                    path, k = maps.get(name, (None, 0))
                    if path is None:
                        columns.append(np.zeros((n, 2)))
                        numbers.append(-1)
                    else:
                        columns.append(np.round(mesh["uvs"][k] / UV_STEP))
                        numbers.append(self.layers[name].setdefault(path, len(self.layers[name])))
                columns.append(np.round(mesh["uvs"][-1] / LIGHTMAP_UV_STEP) if len(mesh["uvs"]) > 2 else np.zeros((n, 2)))
                columns.append(np.tile(numbers, (n, 1)))
            t = mesh["indices"][m["istart"]:m["istart"] + m["inum"]].reshape(-1, 3) + m["vstart"]
            parts[group].append((np.column_stack(columns).astype(np.int64), t[:, [0, 2, 1]]))
        result = {}
        for group, meshes in parts.items():
            vertices = np.concatenate([v for v, _ in meshes])
            tris = np.concatenate([t + i * n for i, (_, t) in enumerate(meshes)])
            vertices, tris = weld(vertices, tris)
            if not len(tris):
                continue
            g = self.geometries[group]
            first_vertex = sum(len(v) for v in g["vertices"])
            first_index = sum(len(i) for i in g["indices"])
            g["vertices"].append(vertices)
            g["indices"].append(watermark(tris))
            g["ranges"].append([first_vertex, len(vertices), first_index, tris.size])
            result[group] = len(g["ranges"]) - 1
        return result

    # -- object lightmaps

    def read_lightmap_index(self):
        """{(template, lod): [(x, y, z, atlas file, u, v, width, height)]}"""
        folder = f"{self.level}/client/Lightmaps/Objects"
        result = collections.defaultdict(list)
        pattern = re.compile(r"/([^/=]+)=(\d+)=(-?\d+)=(-?\d+)=(-?\d+)\.dds\s+\S*/(\w+\.dds),\s*\d+,\s*(.+)", re.I)
        for line in open(f"{self.level}/server/Lightmaps/Objects/LightmapAtlas.tai", encoding="latin-1"):
            m = pattern.search(line)
            if m and not line.startswith("#"):
                result[m[1].lower(), int(m[2])].append((int(m[3]), int(m[4]), int(m[5]), f"{folder}/{m[6]}", *(float(v) for v in m[7].split(","))))
        for path in glob.glob(folder + "/*=*.dds"):
            name, lod, x, y, z = os.path.basename(path)[:-4].split("=")
            result[name.lower(), int(lod)].append((int(x), int(y), int(z), path, 0.0, 0.0, 1.0, 1.0))
        return result

    def lightmap(self, o, lod):
        """A key for the lightmap of an object's LOD, or [-1]"""
        found = [e for e in self.lightmaps.get((o["name"], lod), []) if np.abs(np.array(e[:3]) - o["pos"]).max() < 1.5]
        if not found:
            return [-1]
        e = min(found, key=lambda e: np.abs(np.array(e[:3]) - o["pos"]).sum())
        return [self.lightmap_rects.setdefault((e, lod), len(self.lightmap_rects))]

    def pack_lightmaps(self):
        """Packs the used lightmaps, at half resolution, into pages: {key: (u, v, width, height, page)}"""
        atlases = {}
        items = []
        for (e, _), key in self.lightmap_rects.items():
            path, u, v, w, h = e[3:]
            if path not in atlases:
                atlases[path] = np.asarray(Image.open(path).convert("RGB"))
            a = atlases[path]
            H, W = a.shape[:2]
            if a[..., 2].max() == 0:
                # Some were made without the sky's light. The game has it full on them (the oil tanks of dalian_2_v_2)
                a = np.dstack([a[..., 0], a[..., 1], np.full((H, W), 255, np.uint8)])
            crop = a[round(v * H):round((v + h) * H), round(u * W):round((u + w) * W)]
            size = (max(crop.shape[1] // 2, 4), max(crop.shape[0] // 2, 4))
            items.append((key, np.asarray(Image.fromarray(crop).resize(size, Image.BOX))))
        items.sort(key=lambda i: (-i[1].shape[0], -i[1].shape[1]))
        pages, places = [], {}
        x = y = row = LIGHTMAP_PAGE
        for key, crop in items:
            h, w = crop.shape[:2]
            if x + w > LIGHTMAP_PAGE:
                x, y, row = 0, y + row, h
            if y + h > LIGHTMAP_PAGE:
                pages.append(np.zeros((LIGHTMAP_PAGE, LIGHTMAP_PAGE, 3), np.uint8))
                x, y, row = 0, 0, h
            pages[-1][y:y + h, x:x + w] = crop
            # Half a texel in, so filtering stays within the object's own part
            places[key] = ((x + 0.5) / LIGHTMAP_PAGE, (y + 0.5) / LIGHTMAP_PAGE, (w - 1) / LIGHTMAP_PAGE, (h - 1) / LIGHTMAP_PAGE, len(pages) - 1)
            x += w
        used = round(y + row) if pages else 0
        for i, page in enumerate(pages):
            # r = lamps, g = sun, b = sky. The lamps go into the sky's
            self.image("textures.bin", f"objectSun{i}", page[..., 1], quality=80)
            sky = np.clip(page[..., 2] + page[..., 0].astype(float) * 1.3, 0, 255).astype(np.uint8)
            self.image("textures.bin", f"objectSky{i}", sky, quality=60)
        self.meta["lightmapPages"] = len(pages)
        print(f"object lightmaps: {len(items)}, {len(pages)} pages, the last {used} high")
        return places

    # -- textures of the objects

    def object_textures(self):
        def shrink(a, size):
            w, h = min(a.shape[1], size[0]), min(a.shape[0], size[1])
            return a if (w, h) == (a.shape[1], a.shape[0]) else np.asarray(Image.fromarray(a).resize((w, h), Image.LANCZOS))

        for path, i in self.layers["Base"].items():
            self.image("textures.bin", f"base{i}", shrink(self.object_image(path), BASE_SIZE)[..., :3], quality=88)
        cutouts = set()
        for path, i in self.layers["Detail"].items():
            a = self.object_image(path)
            holes = "alpha" in path or "sign" in path or bool(re.search(r"wirefence|grate", path))
            cutouts |= {path} if holes else set()
            self.image("textures.bin", f"detail{i}", shrink(a if holes else a[..., :3], DETAIL_SIZE), quality=86)
            # The normal map (its x and y) with the gloss, the detail map's alpha, as its blue
            normal = self.object_image(re.sub(r"(_de|_signs)\.dds$", lambda m: m[1] + "b.dds", path))
            gloss = np.asarray(Image.fromarray(a[..., 3]).resize((normal.shape[1], normal.shape[0]), Image.BOX)) if normal is not None and not holes else None
            if normal is None:
                print("no normal map for", path)
                normal = np.full((8, 8, 4), 128, np.uint8)
            n = normal[..., :3].copy()
            n[..., 2] = 0 if gloss is None else gloss
            self.image("textures.bin", f"normal{i}", shrink(n, (DETAIL_SIZE[0] // 2, DETAIL_SIZE[1] // 2)), quality=75)
        for path, i in self.layers["Dirt"].items():
            self.image("textures.bin", f"dirt{i}", shrink(self.object_image(path), DIRT_SIZE)[..., :3], quality=78)
        for path, i in self.layers["Crack"].items():
            self.image("textures.bin", f"crack{i}", shrink(self.object_image(path), (256, 2048)), quality=75)
        for path, i in self.layers["Leaf"].items():
            self.image("textures.bin", f"leaf{i}", shrink(self.object_image(path), (LEAF_SIZE, LEAF_SIZE)), quality=78)
        half = LEAF_SIZE // 2
        sheets = [np.zeros((LEAF_SIZE, LEAF_SIZE, 4), np.uint8) for _ in range(0, len(self.layers["LeafLod"]), 4)]
        for path, i in self.layers["LeafLod"].items():
            x, y = i % 2 * half, i % 4 // 2 * half
            sheets[i // 4][y:y + half, x:x + half] = np.asarray(Image.fromarray(self.object_image(path)).resize((half, half), Image.LANCZOS))
        for i, sheet in enumerate(sheets):
            self.image("textures.bin", f"leaf{len(self.layers['Leaf']) + i}", sheet, quality=78)
        self.meta["layers"] = {k.lower(): len(v) for k, v in self.layers.items() if k != "LeafLod"}
        self.meta["layers"]["leaf"] += len(sheets)
        self.meta["sizes"] = {"base": BASE_SIZE, "detail": DETAIL_SIZE, "dirt": DIRT_SIZE, "crack": (256, 2048), "leaf": (LEAF_SIZE,) * 2}
        print({k: [os.path.basename(p) for p in v] for k, v in self.layers.items()}, "cutouts", len(cutouts))

    # -- sky, sun and water

    def sky(self):
        con = bf2files.con_values(f"{self.level}/server/Sky.con")

        def vec(key):
            return np.array([float(v) for v in con[key].split("/")])

        rgb = self.common_image(con["skydome.skytexture"])[..., :3] / 255
        h, w = rgb.shape[:2]
        u_offset = SKYDOME_U0 + float(con["skydome.domerotation"]) / 360
        flare = -vec("skydome.flaredirection")
        flare /= np.linalg.norm(flare)
        rows, cols = np.mgrid[0:h, 0:w]
        elevation = np.radians(90 * (1 - (rows + 0.5) / h))
        azimuth = np.radians(((cols + 0.5) / w - u_offset) * 360)
        dirs = np.stack([np.cos(elevation) * np.cos(azimuth), np.sin(elevation), np.cos(elevation) * np.sin(azimuth)], -1)
        angle = np.degrees(np.arccos(np.clip(dirs @ flare, -1, 1)))
        glow = sum(strength * np.exp(-((angle / size) ** 2)) for strength, size in SUN_GLOW)
        # Blue sky lets the sun through, clouds mostly hide it
        clear = np.clip((rgb[..., 2] - rgb[..., 0] - 0.12) / 0.3, 0, 1)
        glow = (glow * (0.25 + 0.75 * clear))[..., None] * np.array([1.0, 0.96, 0.88])
        rgb = np.clip(1 - (1 - rgb) * (1 - glow), 0, 1)
        self.image("textures.bin", "skydome", np.round(rgb * 255).astype(np.uint8), quality=92)
        horizon = rgb[int(h * 0.84): int(h * 0.9)].reshape(-1, 3).mean(axis=0)
        sun = -vec("lightmanager.sundirection")
        sun /= np.linalg.norm(sun)
        self.meta["sky"] = {"uOffset": round(u_offset, 4), "horizonColor": srgb_hex(horizon)}
        self.meta["sun"] = {"direction": bf2_to_world(sun), "flare": bf2_to_world(flare)}
        # The game's own light colours, used in its gamma space maths
        self.meta["light"] = {name: vec(key).tolist() for name, key in {
            "terrainSun": "terrain.suncolor", "terrainSky": "terrain.gicolor", "staticSun": "lightmanager.staticsuncolor",
            "staticSky": "lightmanager.staticskycolor", "treeSun": "lightmanager.treesuncolor", "treeAmbient": "lightmanager.treeambientcolor",
        }.items()}
        # The game's own fog, which ends its view, and a much thinner one to look across the map
        start, end, base, _ = vec("renderer.fogstartendandbase")
        assert start == 0 and base == 0, "arena-shading.ts knows the fog of levels that start it at 0 and have no base"
        self.meta["fog"] = {"color": srgb_hex(horizon), "density": 0.00055, "game": {"color": srgb_hex(vec("renderer.fogcolor") / 255), "end": end}}
        water = bf2files.con_values(f"{self.level}/server/Water.con")
        color, specular, scroll = ([float(v) for v in water[k].split("/")] for k in ("renderer.watercolor", "renderer.waterspecularcolor", "renderer.waterscroll"))
        self.meta["water"] = {
            "color": color[:3], "specular": specular, "power": float(water["renderer.waterspecularpower"]),
            "scroll": scroll, "cycle": float(water["renderer.wateranimspeed"]),
        }
        waves = self.water_volume()
        self.meta["water"]["waves"] = len(waves)
        for i, layer in enumerate(waves):
            self.image("textures.bin", f"waves{i}", layer, lossless=True)

    def water_volume(self):
        """The game's waves: the slices of a 3D normal map, 16 bits a texel"""
        data = self.common.read("Textures/watervolume.dds")
        height, width, _, depth = struct.unpack("<4I", data[12:28])
        assert struct.unpack("<I", data[88:92])[0] == 16, "watervolume.dds is not R5G6B5"
        v = np.frombuffer(data, "<u2", width * height * depth, 128).reshape(depth, height, width)
        channels = [(v >> 11) / 31, ((v >> 5) & 63) / 63, (v & 31) / 31]
        return np.round(np.stack(channels, -1) * 255).astype(np.uint8)

    def play_area(self):
        """Around the helicopters' spawns in the 2v2 game mode"""
        spawns = [o["pos"] for o in bf2files.parse_objects(f"{self.level}/server/GameModes/gpm_cq/16/GamePlayObjects.con") if o["pos"] is not None]
        p = np.array(spawns)
        lo, hi = p.min(axis=0) - 250, p.max(axis=0) + 250
        self.meta["bounds"] = {"min": bf2_to_world([lo[0], self.sea, hi[2]]), "max": bf2_to_world([hi[0], self.sea + 300, lo[2]])}

    def write(self):
        self.flush_images()
        out = os.path.join(self.args.out, self.args.name)
        os.makedirs(out, exist_ok=True)
        self.meta["files"] = []
        for name, data in self.pack.files.items():
            with open(os.path.join(out, name), "wb") as f:
                f.write(data)
            self.meta["files"].append({"name": name, "bytes": len(data)})
        # On its own: the player's minimap draws it as an image, where the one of static.nihlen.net is a PNG of 5 MB
        minimap = os.path.join(out, "minimap.webp")
        Image.open(f"{self.level}/client/Hud/Minimap/ingameMap.dds").convert("RGB").save(minimap, "WEBP", quality=70, method=6)
        self.meta["sections"] = self.pack.sections
        text = json.dumps(self.meta, separators=(",", ":"))
        with open(os.path.join(out, "arena.json"), "w") as f:
            f.write(text)
        groups = collections.Counter()
        for name, s in self.pack.sections.items():
            groups[re.sub(r"\d+$", "", name)] += s["bytes"]
        for name, size in groups.most_common():
            print(f"  {name:16} {size / 1024:8.0f} kB")
        total = sum(f["bytes"] for f in self.meta["files"]) + len(text) + os.path.getsize(minimap)
        print(", ".join(f"{f['name']} {f['bytes'] / 1e6:.2f} MB" for f in self.meta["files"]), f"arena.json {len(text) / 1e3:.0f} kB, minimap.webp {os.path.getsize(minimap) / 1e3:.0f} kB, total {total / 1e6:.2f} MB")


def octahedral(n):
    n = n / np.maximum(np.abs(n).sum(axis=1, keepdims=True), 1e-9)
    xy = n[:, :2].copy()
    fold = (1 - np.abs(n[:, 1::-1])) * np.where(n[:, :2] >= 0, 1, -1)
    xy[n[:, 2] < 0] = fold[n[:, 2] < 0]
    return np.round(xy * 127)


def weld(vertices, tris):
    """Drops degenerate triangles, merges equal vertices and orders them by first use"""
    unique, inverse = np.unique(vertices[tris.ravel()], axis=0, return_inverse=True)
    t = inverse.reshape(-1, 3)
    t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
    if not len(t):
        return unique[:0], t
    used, first = np.unique(t.ravel(), return_index=True)
    order = used[np.argsort(first)]
    number = np.empty(len(unique), np.int64)
    number[order] = np.arange(len(order))
    return unique[order], number[t]


def watermark(tris):
    """Indices as their distance below the highest one so far + 1: small numbers, most of them 0"""
    i = tris.ravel()
    high = np.maximum.accumulate(np.concatenate([[-1], i[:-1]])) + 1
    return (high - i).reshape(-1, 1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--name", required=True, help="Map name in lower case, the output folder")
    p.add_argument("--level", required=True, help="The extracted level, with client/ and server/")
    p.add_argument("--objects", required=True, help="Folder with Objects_client/ and Common_client.zip")
    p.add_argument("--out", required=True, help="Folder for <name>/, src/BF2WebAdmin.Web/public/viewer/arena")
    b = Builder(p.parse_args())
    b.terrain()
    b.roads()
    b.objects()
    b.sky()
    b.play_area()
    b.write()


if __name__ == "__main__":
    main()

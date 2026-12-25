"""
Readers for the Battlefield 2 files the arena map is made of: static meshes, compiled roads, heightmaps and the level's
.con files. The mesh and level parsing started as BF2v2 tools/replay-map (bf2mesh.py, build_map.py).
"""
import math
import os
import re
import struct

import numpy as np

USAGE_POSITION, USAGE_NORMAL, USAGE_TEXCOORD = 0, 3, 5


class _Reader:
    def __init__(self, data):
        self.d, self.o = data, 0

    def rd(self, fmt):
        v = struct.unpack_from("<" + fmt, self.d, self.o)
        self.o += struct.calcsize("<" + fmt)
        return v

    def u32(self):
        return self.rd("I")[0]

    def string(self):
        n = self.u32()
        s = self.d[self.o:self.o + n].decode("latin-1")
        self.o += n
        return s


def read_staticmesh(path):
    """
    {"lods": [materials] of the first geometry, "positions", "normals": Nx3, "uvs": [Nx2 per set], "indices"}, all in the
    object's BF2 space. A material's triangles are indices[istart:istart + inum] + vstart, in D3D (clockwise) winding
    """
    r = _Reader(open(path, "rb").read())
    version = r.rd("5I")[1]
    r.rd("B")
    geoms = [r.u32() for _ in range(r.u32())]
    attribs = [r.rd("4H") for _ in range(r.u32())]  # flag, offset, type, usage
    _, stride, vnum = r.rd("3I")
    vdata = np.frombuffer(r.d, np.uint8, stride * vnum, r.o).reshape(vnum, stride)
    r.o += stride * vnum
    inum = r.u32()
    indices = np.frombuffer(r.d, "<u2", inum, r.o).astype(np.int64)
    r.o += inum * 2
    r.u32()
    for lodnum in geoms:
        for _ in range(lodnum):
            r.rd("6f")  # bounds
            if version <= 6:
                r.rd("3f")  # pivot
            nodes = r.u32()
            r.o += 64 * nodes  # node matrices
    lods = []
    for _ in range(sum(geoms)):
        materials = []
        for _ in range(r.u32()):
            alpha = r.u32()
            r.string()  # effect file
            technique = r.string()
            maps = [r.string() for _ in range(r.u32())]
            vstart, istart, count, vcount = r.rd("4I")
            r.rd("2I")
            if version == 11:
                r.rd("6f")  # bounds
            materials.append({"alpha": alpha, "technique": technique, "maps": maps, "vstart": vstart, "istart": istart, "inum": count})
        lods.append(materials)
    if r.o != len(r.d):
        raise ValueError(f"{path}: parsed {r.o} of {len(r.d)} bytes, unexpected layout")

    def floats(offset, n):
        return vdata[:, offset:offset + 4 * n].copy().view("<f4").astype(np.float64)

    attr = {usage: offset for flag, offset, _, usage in attribs if flag != 255}
    uvs = []
    while USAGE_TEXCOORD | len(uvs) << 8 in attr:  # set k has usage TEXCOORD | k << 8
        uvs.append(floats(attr[USAGE_TEXCOORD | len(uvs) << 8], 2))
    return {
        "lods": lods[:geoms[0]], "positions": floats(attr[USAGE_POSITION], 3), "normals": floats(attr[USAGE_NORMAL], 3),
        "uvs": uvs, "indices": indices,
    }


def read_road(path):
    """A *_compiled.mesh: positions relative to the road object, the two texture coordinate sets, alpha, triangles"""
    r = _Reader(open(path, "rb").read())
    minor, major = r.rd("2H")
    r.rd("3f")  # origin
    r.rd("7f")  # radius, bounds
    r.u32()  # order
    vnum = r.u32()
    if (major, minor) == (1, 2):
        raise ValueError(f"{path}: road version 1.2 is not supported")
    has_alpha = major >= 1 and minor >= 3
    n = 8 if has_alpha else 7
    v = np.frombuffer(r.d, "<f4", vnum * n, r.o).reshape(vnum, n).astype(np.float64)
    r.o += vnum * n * 4
    inum = r.u32()
    indices = np.frombuffer(r.d, "<u2", inum, r.o).astype(np.int64)
    return {"positions": v[:, :3], "uv0": v[:, 3:5], "uv1": v[:, 5:7], "alpha": v[:, 7] if has_alpha else np.ones(vnum), "tris": indices.reshape(-1, 3)}


def read_road_template(path):
    """A road template's *_compiled.dat: its two textures, their blend, the fade distances and the draw order"""
    d = open(path, "rb").read()
    a = d.index(b"\n")
    b = d.index(b"\n", a + 1)
    blend, near, far, priority = struct.unpack_from("<3fI", d, b + 1)
    return {"textures": (d[:a].decode().strip(), d[a + 1:b].decode().strip()), "blend": blend, "fade": (near, far), "priority": priority}


def read_terrain_details(path, count=6):
    """The detail textures named in terraindata.raw: [(texture, side mapped, side tiling u, v, top tiling)] per 256 m patch"""
    d = open(path, "rb").read(4096)
    o = d.index(b"common\\terrain")
    result = []
    for _ in range(count):
        e = d.index(b"\n", o)
        side, su, sv, top, _, _ = struct.unpack_from("<B4fB", d, e + 1)
        result.append((d[o:e].decode(), bool(side), su, sv, top))
        o = e + 19
    return result


def parse_heightdata(path):
    result, current = {"maps": [], "sea_level": 0.0}, None
    for line in open(path, encoding="latin-1"):
        parts = line.split()
        if not parts:
            continue
        cmd = parts[0].lower()
        if cmd == "heightmapcluster.addheightmap":
            current = {"x": int(parts[2]), "y": int(parts[3])}
            result["maps"].append(current)
        elif cmd == "heightmapcluster.setseawaterlevel":
            result["sea_level"] = float(parts[1])
        elif current is not None and cmd == "heightmap.setsize":
            current["size"] = int(parts[1])
        elif current is not None and cmd == "heightmap.setscale":
            current["scale"] = [float(v) for v in parts[1].split("/")]
        elif current is not None and cmd == "heightmap.setbitresolution":
            current["bits"] = int(parts[1])
        elif current is not None and cmd == "heightmap.loadheightdata":
            current["file"] = os.path.basename(parts[1].replace("\\", "/"))
    return result


def load_heightmap(level, hm):
    """Heights in metres, row 0 = north (the file starts at the south edge)"""
    n = hm["size"]
    data = np.fromfile(os.path.join(level, "server", hm["file"]), dtype="<u2" if hm["bits"] == 16 else "u1")
    return data[: n * n].reshape(n, n)[::-1].astype(np.float64) * hm["scale"][1]


def con_values(path):
    """Every 'name value' line of a .con, last one wins, names lower-cased"""
    result = {}
    for line in open(path, encoding="latin-1"):
        parts = line.split(None, 1)
        if len(parts) == 2:
            result[parts[0].lower()] = parts[1].strip()
    return result


def rotation_matrix(yaw, pitch, roll):
    """Object.rotation in degrees -> 3x3 for local @ m (row vectors), yaw 0 faces +Z (north), 90 +X (east)"""
    y, p, r = (math.radians(v) for v in (yaw, pitch, roll))
    ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    rz = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return (ry @ rx @ rz).T


def parse_objects(path):
    """Objects of StaticObjects.con or OvergrowthCollision.con: {"name", "pos", "rotation": 3x3 for local @ m}"""
    objects, current = [], None
    for line in open(path, encoding="latin-1"):
        parts = line.split()
        if len(parts) < 2:
            continue
        cmd = parts[0].lower()
        if cmd == "object.create":
            current = {"name": parts[1].lower(), "pos": None, "rotation": np.eye(3)}
            objects.append(current)
        elif current is None:
            continue
        elif cmd == "object.absoluteposition":
            current["pos"] = np.array([float(v) for v in parts[1].split("/")])
        elif cmd == "object.rotation":
            current["rotation"] = rotation_matrix(*(float(v) for v in parts[1].split("/")))
        elif cmd == "object.absolutetransformation":
            rows = [[float(v) for v in row.split("/")] for row in re.findall(r"\[([^\]]+)\]", parts[1])]
            current["rotation"] = np.array([row[:3] for row in rows[:3]])
            current["pos"] = np.array(rows[3][:3])
        elif cmd == "object.geometry.loadmesh":
            current["mesh"] = parts[1].replace("\\", "/").rsplit("/", 1)[-1]
    return [o for o in objects if o["pos"] is not None]

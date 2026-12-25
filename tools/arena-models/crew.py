"""
The helicopters' crews: the game's soldiers with their pilot kit, posed by the seat animation and baked. Reads .ske
(skeleton), .baf (animation) and .skinnedmesh files; the poses are single frames, so nothing is skinned at run time.
"""
import os
import struct

import numpy as np

# helicopter -> (soldier mesh, kit mesh), under Objects_client
CREWS = {
    "ahe_ah1z": ("soldiers/Us/meshes/us_light_soldier.skinnedmesh", "Kits/US/Meshes/us_kits.skinnedMesh"),
    "ahe_z10": ("soldiers/ch/meshes/ch_light_soldier.skinnedmesh", "Kits/ch/meshes/ch_kits.skinnedmesh"),
    "ahe_havoc": ("soldiers/mec/meshes/mec_light_soldier.skinnedmesh", "Kits/Mec/meshes/MEC_Kits.skinnedMesh"),
}
PILOT_KIT = 9  # the helicopters' ObjectTemplate.crewKitIndex
# Where a crew's textures are in its one texture, as fractions (left, top, width, height)
ATLAS = {"body": (0, 0, 0.5, 1), "kit": (0.5, 0, 0.5, 0.5), "head": (0.5, 0.5, 0.25, 0.25)}
ATLAS_SIZE = (768, 384)
ORIGIN = np.array([0, 1.0, 0])  # a soldier's origin is this far above its feet, where the skeleton starts


def rotation(x, y, z, w):
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def matrix(f):
    """A bone's (quaternion x y z w, position) relative to its parent; the files store the rotation's inverse"""
    q = np.array(f[:4], float)
    m = np.eye(4)
    n = np.linalg.norm(q)
    if n > 1e-6:
        x, y, z, w = q / n
        m[:3, :3] = rotation(-x, -y, -z, w)
    m[:3, 3] = f[4:7]
    return m


def read_skeleton(path):
    """[(name, parent, (quaternion, position))]"""
    d = open(path, "rb").read()
    count = struct.unpack_from("<2I", d)[1]
    o, bones = 8, []
    for _ in range(count):
        n = struct.unpack_from("<H", d, o)[0]
        name = d[o + 2:o + 2 + n].split(b"\0")[0].decode()
        o += 2 + n
        bones.append((name, struct.unpack_from("<h", d, o)[0], struct.unpack_from("<7f", d, o + 2)))
        o += 30
    assert o == len(d), path
    return bones


def read_animation(path, frame=0):
    """{bone: (quaternion, position)} of one frame. Seven run-length coded streams of 16-bit values per bone"""
    d = open(path, "rb").read()
    count = struct.unpack_from("<IH", d)[1]
    bones = struct.unpack_from(f"<{count}H", d, 6)
    o = 6 + 2 * count
    frames, precision = struct.unpack_from("<IB", d, o)
    o += 5
    out = {}
    for bone in bones:
        o += 2
        values = []
        for stream in range(7):
            scale = 32767 / (1 << (15 - (15 if stream < 4 else precision)))
            left = struct.unpack_from("<H", d, o)[0]
            o += 2
            track = []
            while left > 0:
                head, words = d[o], d[o + 1]
                o += 2
                n = head & 0x7F
                if head & 0x80:
                    track += [struct.unpack_from("<h", d, o)[0]] * n
                    o += 2
                else:
                    track += struct.unpack_from(f"<{n}h", d, o)
                    o += 2 * n
                left -= words
            assert len(track) == frames, path
            values.append(track[frame] / scale)
        out[bone] = tuple(values)
    assert o == len(d), path
    return out


def world(skeleton, pose=None):
    """Each bone's matrix in the soldier's space"""
    out = []
    for i, (_, parent, rest) in enumerate(skeleton):
        m = matrix((pose or {}).get(i, rest))
        out.append(m if parent < 0 else out[parent] @ m)
    return out


def read_skinnedmesh(path):
    """[{geom, lod, materials: [{map, positions, normals, uvs, weights, bones (N x 2), triangles, inverse: {bone: 4x4}}]}]"""
    d = open(path, "rb").read()
    o = 21

    def u32():
        nonlocal o
        o += 4
        return struct.unpack_from("<I", d, o - 4)[0]

    def text():
        nonlocal o
        n = u32()
        o += n
        return d[o - n:o].decode("latin-1")

    geoms = [u32() for _ in range(u32())]
    n = u32()
    attribs = {usage: offset for flag, offset, _, usage in (struct.unpack_from("<4H", d, o + 8 * i) for i in range(n)) if flag != 255}
    o += 8 * n
    u32()
    stride, vnum = u32(), u32()
    v = np.frombuffer(d, np.uint8, stride * vnum, o).reshape(vnum, stride)
    o += stride * vnum
    inum = u32()
    indices = np.frombuffer(d, "<u2", inum, o).astype(np.int64)
    o += 2 * inum
    floats = lambda usage, k: v[:, attribs[usage]:attribs[usage] + 4 * k].copy().view("<f4").astype(float)
    positions, normals, uvs, weights = floats(0, 3), floats(3, 3), floats(5, 2), floats(1, 1)[:, 0]
    bones = v[:, attribs[2]:attribs[2] + 2].astype(np.int64)

    lods = []
    for g, count in enumerate(geoms):
        for l in range(count):
            o += 24
            rigs = []
            for _ in range(u32()):
                rig = []
                for _ in range(u32()):
                    bone = u32()
                    rig.append((bone, np.array(struct.unpack_from("<16f", d, o)).reshape(4, 4).T))
                    o += 64
                rigs.append(rig)
            lods.append({"geom": g, "lod": l, "rigs": rigs, "materials": []})
    for lod in lods:
        for i in range(u32()):
            text(), text()
            maps = [text() for _ in range(u32())]
            vstart, istart, icount, vcount = struct.unpack_from("<4I", d, o)
            o += 24
            s = slice(vstart, vstart + vcount)
            rig = lod["rigs"][i]
            if not rig:  # a kit dropped on the ground
                continue
            lod["materials"].append({
                "map": maps[0].replace("\\", "/").split("/")[-1].lower().rsplit(".", 1)[0], "positions": positions[s], "normals": normals[s],
                "uvs": uvs[s], "weights": weights[s], "bones": np.array([b for b, _ in rig])[np.minimum(bones[s], len(rig) - 1)],
                "triangles": indices[istart:istart + icount].reshape(-1, 3), "inverse": dict(rig),
            })
    assert o == len(d), path
    return lods


def pose(material, bones):
    """The material's vertices and normals with the bones where they are"""
    n = len(material["positions"])
    p = np.column_stack([material["positions"], np.ones(n)])
    out, normals = np.zeros((n, 3)), np.zeros((n, 3))
    skin = {b: bones[b] @ inv for b, inv in material["inverse"].items()}
    for k, w in ((0, material["weights"]), (1, 1 - material["weights"])):
        m = np.array([skin[b] for b in material["bones"][:, k]])
        out += w[:, None] * np.einsum("nij,nj->ni", m, p)[:, :3]
        normals += w[:, None] * np.einsum("nij,nj->ni", m[:, :3, :3], material["normals"])
    return out, normals


def sheet_of(texture):
    return "head" if "head" in texture else "kit" if "kit" in texture else "body"


class Crew:
    """A helicopter's crew: the pieces of a soldier in a seat, in the soldier's own frame"""

    def __init__(self, client, vehicle):
        soldier, kit = (read_skinnedmesh(os.path.join(client, m)) for m in CREWS[vehicle])
        pick = lambda lods, geom, lod: next(l for l in lods if (l["geom"], l["lod"]) == (geom, lod))["materials"]
        self.materials = pick(soldier, 1, 1) + pick(kit, PILOT_KIT, 0)
        self.textures = {sheet_of(m["map"]): m["map"] for m in self.materials}
        self.client = client
        self.skeleton = read_skeleton(os.path.join(client, "soldiers/Common/Animations/3p_setup.ske"))

    def seated(self, animation):
        """[(positions, normals, uvs in the crew's texture, triangles)], and where the head is"""
        folder = os.path.join(self.client, "Vehicles/Common/Animations/3p")
        bones = world(self.skeleton, read_animation(os.path.join(folder, animation.lower().replace("_animsys.inc", "_static.baf"))))
        out = []
        for m in self.materials:
            left, top, width, height = ATLAS[sheet_of(m["map"])]
            p, n = pose(m, bones)
            uv = np.clip(m["uvs"], 0, 1) * (width, height) + (left, top)
            out.append((p - ORIGIN, n, uv, m["triangles"]))
        return out, bones[47][:3, 3] - ORIGIN


if __name__ == "__main__":  # a check of the readers: at rest, each bone's matrix times the mesh's inverse is the identity
    import sys
    client = os.path.join(sys.argv[1], "Objects_client")
    skeleton = read_skeleton(os.path.join(client, "soldiers/Common/Animations/3p_setup.ske"))
    rest = world(skeleton)
    print("root", skeleton[0], skeleton[1])
    for vehicle, meshes in CREWS.items():
        for mesh in meshes:
            for lod in read_skinnedmesh(os.path.join(client, mesh)):
                if (lod["geom"], lod["lod"]) in ((1, 0), (1, 1), (9, 0)):
                    for m in lod["materials"]:
                        err = max(np.abs(rest[b] @ inv - np.eye(4)).max() for b, inv in m["inverse"].items())
                        print(vehicle, lod["geom"], lod["lod"], m["map"], len(m["triangles"]), f"off by {err:.4f}", "uv", m["uvs"].min(0).round(2), m["uvs"].max(0).round(2))
    for name in ("pilot_a", "copilot_a", "copilot_b"):
        b = world(skeleton, read_animation(os.path.join(client, f"Vehicles/Common/Animations/3p/3p_aircraft{name}_static.baf")))
        print(name, {skeleton[i][0]: b[i][:3, 3].round(2).tolist() for i in (0, 1, 13, 47, 19, 35, 4, 5, 8, 9)})

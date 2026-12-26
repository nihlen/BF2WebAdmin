"""
Builds the replay viewer's helicopters, missile and rocket from the game's meshes into one GLB (geometry only; the
textures are build_textures.py's). See README.md for the command.

Every helicopter is a node <vehicle> with the children
    (each name with the vehicle's short name before it: ah1z_body)
    body, glass             the outside, the game's most detailed level (geometry 1, LOD 0)
    turret > barrel > spin  the gun: turret turns around Y, barrel around X, spin (the AH-1Z's and Z-10's) around its axis
    sensors > optics        the TV camera's ball, which turns with the gunner's aim
    main_rotor, tail_rotor  at their hubs: blades and hub to spin around Y and X, with a child *_blur (the game's disc)
    interior                the cockpit the game draws for its own crew (geometry 0)
    interior_glass          the frame of its head-up display's glass, where it has one
    wreck                   the game's burnt-out hull (geometry 2)
    crew0, crew1            the pilot and the gunner in their seats
    hull                    a small welded shell for the outline and the silhouette
and `missile` and `rocket` on their own. A mesh's material name says which texture it takes. Everything faces -Z
with +Y up, origin as in the game: the same frame as helis.glb and heli-hitboxes.json.
"""
import argparse
import json
import math
import os
import sys

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "builder-assets"))
sys.path.insert(0, HERE)
from bf2mesh import read_bundledmesh  # noqa: E402
from contree import Tree, rotation_matrix  # noqa: E402
from crew import Crew  # noqa: E402

VEHICLES = ["ahe_ah1z", "ahe_z10", "ahe_havoc"]

# BF2 (x, y up, z forward) -> Blender (x, z, y); the exporter's Y-up step then gives (x, y, -z)
P = np.array([[1, 0, 0], [0, 0, 1], [0, 1, 0]], float)


def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--objects", required=True, help="The folder with Objects_client/")
    p.add_argument("--out", required=True, help="The folder to write to")
    p.add_argument("--interior-ratio", type=float, default=0.8)
    return p.parse_args(argv)


def read_normals(path, count):
    """The vertex normals, which bf2mesh does not read: same header, attribute usage 3"""
    import struct
    d = open(path, "rb").read()
    o = 21
    n = struct.unpack_from("<I", d, o)[0]
    o += 4 + 4 * n
    n = struct.unpack_from("<I", d, o)[0]
    o += 4
    attribs = [struct.unpack_from("<4H", d, o + 8 * i) for i in range(n)]
    o += 8 * n
    _, stride, vnum = struct.unpack_from("<3I", d, o)
    o += 12
    assert vnum == count, path
    offset = next(a[1] for a in attribs if a[0] != 255 and a[3] == 3)
    v = np.frombuffer(d, np.uint8, stride * vnum, o).reshape(vnum, stride)
    return v[:, offset:offset + 12].copy().view("<f4").astype(float)


class Mesh:
    def __init__(self, path):
        self.m = read_bundledmesh(path)
        self.normals = read_normals(path, len(self.m["positions"]))

    def geometry(self, geom, lod):
        """[(material kind, positions, normals, uvs, parts, triangles)] of one LOD, each in its parts' own frames"""
        out = []
        entry = next(l for l in self.m["lods"] if l["geom"] == geom and l["lod"] == lod)
        for mt in entry["materials"]:
            if not mt["inum"]:
                continue
            # The vertex normals say the triangles are counter-clockwise in the game's left-handed frame; the mirror to
            # glTF's turns them, so they are turned back here
            idx = (self.m["indices"][mt["istart"]:mt["istart"] + mt["inum"]] + mt["vstart"]).reshape(-1, 3)[:, ::-1].ravel()
            used, tris = np.unique(idx, return_inverse=True)
            out.append((
                kind_of(mt), self.m["positions"][used].astype(float), self.normals[used],
                self.m["uvs"][0][used].astype(float), self.m["part"][used], tris.reshape(-1, 3),
            ))
        return out


def kind_of(mt):
    technique, color = mt["technique"].lower(), mt["maps"][0].lower()
    if "vehicleglass" in color:
        return "glass"
    if "rotor" in color.replace("\\", "/").split("/")[-1] and "alpha" in technique:
        return "tail_blur" if "tailrotor" in color else "blur"
    if "projectiles" in color or "hydra" in color or "hellfire" in color:
        return "weapons"
    return "cockpit" if "cockpit" in color else "body"


materials = {}


def material(name):
    if name not in materials:
        materials[name] = bpy.data.materials.new(name)
        materials[name].use_nodes = True
    return materials[name]


def matrix4(rot, pos):
    """A BF2 transform as a Blender matrix"""
    import mathutils
    m = np.eye(4)
    m[:3, :3] = P @ rot @ P.T
    m[:3, 3] = P @ np.array(pos, float)
    return mathutils.Matrix(m.tolist())


def make_object(name, pieces, parent=None, rot=np.eye(3), pos=(0, 0, 0)):
    """An object of pieces [(material name, positions, normals, uvs, triangles)] in its own BF2 frame"""
    mesh = bpy.data.meshes.new(name) if pieces else None
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if pieces:
        offsets = np.cumsum([0] + [len(p[1]) for p in pieces])
        positions = np.concatenate([p[1] for p in pieces])
        normals = np.concatenate([p[2] for p in pieces])
        uvs = np.concatenate([p[3] for p in pieces])
        tris = np.concatenate([p[4] + o for p, o in zip(pieces, offsets)])
        slots = []
        index = []
        for p in pieces:
            if p[0] not in slots:
                slots.append(p[0])
            index += [slots.index(p[0])] * len(p[4])
        # Zero-area triangles upset validate(); drop them with their slot
        a, b, c = (positions[tris[:, k]] for k in range(3))
        good = np.linalg.norm(np.cross(b - a, c - a), axis=1) > 1e-9
        tris, index = tris[good], np.array(index)[good]
        mesh.from_pydata((positions @ P.T).tolist(), [], tris.tolist())
        layer = mesh.uv_layers.new(name="UVMap")
        loops = np.zeros(len(mesh.loops), np.int64)
        mesh.loops.foreach_get("vertex_index", loops)
        flipped = np.column_stack([uvs[:, 0], 1 - uvs[:, 1]])
        layer.data.foreach_set("uv", flipped[loops].ravel())
        for s in slots:
            mesh.materials.append(material(s))
        mesh.polygons.foreach_set("material_index", index.astype(np.int32))
        mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), bool))
        length = np.linalg.norm(normals, axis=1, keepdims=True)
        n = normals / np.where(length > 1e-6, length, 1)
        mesh.normals_split_custom_set((n @ P.T)[loops].tolist())
        mesh.update()
    if parent is not None:
        obj.parent = parent
    obj.matrix_local = matrix4(rot, pos)
    return obj


def hull_object(name, pieces, parent, triangles):
    """One welded, simplified shell of all the pieces with smooth normals"""
    positions = np.concatenate([p[1] for p in pieces])
    offsets = np.cumsum([0] + [len(p[1]) for p in pieces])
    tris = np.concatenate([p[4] + o for p, o in zip(pieces, offsets)])
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata((positions @ P.T).tolist(), [], tris.tolist())
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    weld = obj.modifiers.new("weld", "WELD")
    weld.merge_threshold = 0.03
    if len(tris) > triangles:
        dec = obj.modifiers.new("decimate", "DECIMATE")
        dec.ratio = triangles / len(tris)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    for m in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    mesh = obj.data
    mesh.validate()
    mesh.polygons.foreach_set("use_smooth", np.ones(len(mesh.polygons), bool))
    mesh.materials.append(material("hull"))
    obj.parent = parent
    return obj


def group_of(tree, vehicle):
    """
    Geometry part -> (group, rotation, position in the group's frame), and the groups' own transforms. The groups are the
    nodes that turn: a part goes with the nearest of them above it
    """
    names = {"gunturret": "turret", "gunturret1": "turret", "barrel_base": "barrel", "gunbarrels_base": "barrel",
             "barrel": "spin", "gunbarrels": "spin", "gun": "muzzle", "sensors1": "sensors", "sensors": "sensors", "sensors2": "optics"}
    parts, groups = {0: ("body", np.eye(3), np.zeros(3))}, {}

    def visit(name, group, rot, pos, depth):
        t = tree.templates.get(name)
        if t is None or depth > 12:
            return
        suffix = name[len(vehicle) + 1:] if name.startswith(vehicle + "_") else ""
        if suffix in names and names[suffix] not in groups:
            groups[names[suffix]] = (group, rot, pos)
            group, rot, pos = names[suffix], np.eye(3), np.zeros(3)
        if t["part"] is not None and t["part"] not in parts:
            parts[t["part"]] = (group, rot, pos)
        for c in t["children"]:
            visit(c["name"], group, rot @ rotation_matrix(*c["rot"]), pos + rot @ np.array(c["pos"]), depth + 1)

    visit(vehicle, "body", np.eye(3), np.zeros(3), 0)
    return parts, groups


def split(geometry, parts, prefix):
    """The pieces of each group: {group: [(material, positions, normals, uvs, triangles)]}"""
    out = {}
    for kind, pos, nor, uv, part, tris in geometry:
        tri_part = part[tris[:, 0]]
        for p in np.unique(tri_part):
            group, rot, offset = parts.get(int(p), ("body", np.eye(3), np.zeros(3)))
            sel = tris[tri_part == p]
            used, local = np.unique(sel, return_inverse=True)
            name = kind if kind in ("glass", "weapons") else f"{prefix}_{kind}"
            out.setdefault(group, []).append((name, pos[used] @ rot.T + offset, nor[used] @ rot.T, uv[used], local.reshape(-1, 3)))
    return out


def place(pieces, rot, offset):
    return [(m, p @ rot.T + offset, n @ rot.T, uv, t) for m, p, n, uv, t in pieces]


def whole(geometry, prefix=""):
    return [(k if k in ("glass", "weapons") else f"{prefix}_{k}", p, n, uv, t) for k, p, n, uv, _, t in geometry]


def main():
    args = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    client = os.path.join(args.objects, "Objects_client")
    air = os.path.join(client, "Vehicles", "Air")
    missiles = os.path.join(client, "Weapons", "Armament", "missiles")
    info = {}

    hellfire = whole(Mesh(os.path.join(missiles, "agm114_hellfire", "meshes", "agm114_hellfire.bundledmesh")).geometry(0, 0))
    # The nose lens is a glass material with the projectiles' texture
    hellfire = [("weapons", *p[1:]) for p in hellfire]
    make_object("missile", hellfire)
    hydra = whole(Mesh(os.path.join(missiles, "hydra_70", "meshes", "hydra_70.bundledmesh")).geometry(0, 0))
    make_object("rocket", [("weapons", *p[1:]) for p in hydra])

    for vehicle in VEHICLES:
        short = vehicle.replace("ahe_", "")
        tree = Tree(os.path.join(air, vehicle))
        mesh = Mesh(os.path.join(air, vehicle, "meshes", f"{vehicle}.bundledmesh"))
        parts, groups = group_of(tree, vehicle)
        root = make_object(vehicle, [])
        outside = split(mesh.geometry(1, 0), parts, short)
        children = tree.templates[vehicle]["children"]
        for c in children:  # the Hellfires on the pylons
            if c["name"] == "agm114_hellfiredummy":
                outside["body"] += place(hellfire, rotation_matrix(*c["rot"]), np.array(c["pos"]))

        objects = {"body": make_object(f"{short}_body", [p for p in outside["body"] if p[0] != "glass"], root)}
        make_object(f"{short}_glass", [p for p in outside["body"] if p[0] == "glass"], root)
        for name, (parent, rot, pos) in groups.items():
            objects[name] = make_object(f"{short}_{name}", outside.get(name, []), root if parent == "body" else objects[parent], rot, pos)

        # The game's first-person mesh, in one piece at rest
        rest = {g: (np.eye(3), np.zeros(3)) for g in ("body",)}
        for name, (parent, rot, pos) in groups.items():
            prot, ppos = rest[parent]
            rest[name] = (prot @ rot, ppos + prot @ pos)
        inside = [q for g, ps in split(mesh.geometry(0, 0), parts, short).items() for q in place(ps, *rest[g])]
        make_object(f"{short}_interior", [p for p in inside if p[0] != "glass"], root)
        # The frame of the head-up display's glass, close before the pilot's eyes
        combiner = [("combiner", *p[1:]) for p in inside if p[0] == "glass"]
        if combiner:
            make_object(f"{short}_interior_glass", combiner, root)

        make_object(f"{short}_wreck", whole(mesh.geometry(2, 0), short), root)
        low = split(mesh.geometry(1, 2), parts, short)
        hull_object(f"{short}_hull", [q for g, ps in low.items() for q in place(ps, *rest[g])], root, 1500)

        for rotor, axis in (("mainrotor", "main_rotor"), ("tailrotor", "tail_rotor")):
            name = f"{vehicle}_{rotor}"
            c = next(c for c in children if c["name"] == name)
            rmesh = Mesh(os.path.join(air, vehicle, name, "meshes", f"{name}.bundledmesh"))
            rot = rotation_matrix(*c["rot"])
            hub = make_object(f"{short}_{axis}", whole(rmesh.geometry(0, 0), short), root, rot, c["pos"])
            blur = make_object(f"{short}_{axis}_blur", whole(rmesh.geometry(1, 0), short), hub)
            info.setdefault(vehicle, {})[axis] = [round(v, 3) for v in c["pos"]]
            assert blur
        crew = Crew(client, vehicle)
        gunner = f"{vehicle}_cogunner"
        gunner_at = np.array(next(c["pos"] for c in children if c["name"] == gunner))
        for seat, at in enumerate((np.array(tree.seats[vehicle]), gunner_at + tree.seats[gunner])):
            pieces, head = crew.seated(tree.poses[vehicle if seat == 0 else gunner])
            make_object(f"{short}_crew{seat}", [(f"{short}_crew", p + at, n, uv, t[:, ::-1]) for p, n, uv, t in pieces], root)
            print(f"ARENA {vehicle}: seat {seat} at {at.round(2)}, head at {(at + head).round(2)}")
        effects = tree.effects.get(vehicle, [])
        info[vehicle].update(
            smoke=next(([round(v, 3) for v in e["pos"]] for e in effects if "smoke" in e["name"] and e["at"] > 0), [0, 0.8, -2.5]),
            smokeAt=sorted((e["at"] for e in effects if e["at"] > 0 and "smoke" in e["name"]), reverse=True),
            maxHp=tree.hp.get(vehicle),
            seats={k: v for k, v in tree.seats.items()},
        )
        print(f"ARENA {vehicle}: groups {sorted(groups)}, {sum(len(p[4]) for ps in outside.values() for p in ps)} triangles outside,"
              f" {sum(len(p[4]) for p in inside)} inside")

    os.makedirs(args.out, exist_ok=True)
    path = os.path.join(args.out, "helis.glb")
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_image_format="NONE", export_yup=True, export_normals=True,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=10,
        export_draco_position_quantization=14, export_draco_normal_quantization=9, export_draco_texcoord_quantization=12,
    )
    json.dump(info, open(os.path.join(args.out, "helis.json"), "w"), separators=(",", ":"))
    print(f"ARENA wrote {path} ({os.path.getsize(path) / 1024:.0f} KB)", json.dumps(info))


main()

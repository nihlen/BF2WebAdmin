"""Reads what the arena models need of a vehicle's .con and .tweak files: the template tree, seats and damage effects"""
import math
import os

import numpy as np


def rotation_matrix(yaw, pitch, roll):
    """BF2 rotation (degrees) -> 3x3 matrix in BF2 space (yaw 0 = +Z forward, positive pitch = nose down)"""
    y, p, r = (math.radians(v) for v in (yaw, pitch, roll))
    ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    rx = np.array([[1, 0, 0], [0, math.cos(p), -math.sin(p)], [0, math.sin(p), math.cos(p)]])
    rz = np.array([[math.cos(r), -math.sin(r), 0], [math.sin(r), math.cos(r), 0], [0, 0, 1]])
    return ry @ rx @ rz


def vec(text):
    return tuple(float(v) for v in text.split("/"))


class Tree:
    def __init__(self, folder):
        self.templates, self.effects, self.hp, self.seats, self.poses = {}, {}, {}, {}, {}
        files = [os.path.join(r, n) for r, _, names in os.walk(folder) for n in names if n.endswith((".con", ".tweak"))]
        for path in sorted(files, key=lambda f: (f.endswith(".tweak"), f)):
            self._read(path)

    def _read(self, path):
        current = child = None
        for line in open(path, encoding="latin-1"):
            parts = line.split()
            if len(parts) < 2:
                continue
            cmd = parts[0].lower().removeprefix("objecttemplate.")
            if cmd in ("create", "activesafe") and len(parts) >= 3:
                current, child = parts[2].lower(), None
                self.templates.setdefault(current, {"part": None, "children": []})
            elif current is None:
                continue
            elif cmd == "geometrypart":
                self.templates[current]["part"] = int(parts[1])
            elif cmd == "addtemplate":
                child = {"name": parts[1].lower(), "pos": (0.0, 0.0, 0.0), "rot": (0.0, 0.0, 0.0)}
                self.templates[current]["children"].append(child)
            elif cmd == "setposition" and child is not None:
                child["pos"] = vec(parts[1])
            elif cmd == "setrotation" and child is not None:
                child["rot"] = vec(parts[1])
            elif cmd == "seatinformation" and len(parts) >= 3:
                self.seats[parts[1].lower()] = [round(v, 3) for v in vec(parts[2])]
            elif cmd == "seatanimationsystem":
                self.poses[current] = parts[1].split("/")[-1]
            elif cmd == "armor.maxhitpoints":
                self.hp[current] = float(parts[1])
            elif cmd == "armor.addarmoreffect" and len(parts) >= 4:
                self.effects.setdefault(current, []).append({"at": float(parts[1]), "name": parts[2].lower(), "pos": vec(parts[3])})

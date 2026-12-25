"""
The arena's container: numbers and images as sections of a few .bin files, indexed by arena.json.

A number section is an N x C table of integers. Each column is replaced by the difference with the row above (codec
'delta'), or, for a grid (codec 'grid'), by the difference with what the left and upper neighbours predict; then made
unsigned (zigzag), split into byte planes and deflated. src/replay/arena-pack.ts reads them. An image section is a WebP
file as it is.
"""
import io
import zlib

import numpy as np
from PIL import Image


def webp(pixels, quality=80, lossless=False, alpha_quality=90):
    b = io.BytesIO()
    Image.fromarray(pixels).save(b, "WEBP", quality=quality, lossless=lossless, method=4 if lossless else 6, exact=True, alpha_quality=alpha_quality)
    return b.getvalue()


def _planes(residual):
    """Zigzag, column by column, byte planes, deflate"""
    r = residual.astype(np.int64)
    z = np.where(r >= 0, 2 * r, -2 * r - 1).astype(np.uint32)
    width = 1 if z.max(initial=0) < 1 << 8 else 2 if z.max() < 1 << 16 else 4
    b = z.T.reshape(-1).astype("<u4").view(np.uint8).reshape(-1, 4)[:, :width]
    c = zlib.compressobj(9, zlib.DEFLATED, -15)
    return c.compress(b.T.tobytes()) + c.flush(), width


class Pack:
    def __init__(self):
        self.files, self.sections = {}, {}

    def _add(self, file, name, data, meta):
        f = self.files.setdefault(file, bytearray())
        self.sections[name] = {"file": file, "offset": len(f), "bytes": len(data), **meta}
        f += data

    def ints(self, file, name, table):
        t = np.asarray(table, dtype=np.int64)
        t = t.reshape(len(t), -1)
        data, width = _planes(np.diff(t, axis=0, prepend=np.zeros((1, t.shape[1]), np.int64)))
        self._add(file, name, data, {"codec": "delta", "rows": t.shape[0], "columns": t.shape[1], "width": width})

    def grid(self, file, name, table):
        t = np.asarray(table, dtype=np.int64)
        d = np.diff(np.diff(t, axis=0, prepend=0), axis=1, prepend=0)
        data, width = _planes(d.reshape(-1, 1))
        self._add(file, name, data, {"codec": "grid", "rows": t.shape[0], "columns": t.shape[1], "width": width})

    def floats(self, file, name, table):
        t = np.asarray(table, dtype="<f4")
        c = zlib.compressobj(9, zlib.DEFLATED, -15)
        self._add(file, name, c.compress(t.tobytes()) + c.flush(), {"codec": "float", "rows": t.shape[0], "columns": t.shape[1]})

    def image(self, file, name, data, size):
        self._add(file, name, data, {"codec": "webp", "size": list(size)})

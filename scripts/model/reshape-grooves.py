"""Reshape the four slider grooves of app/assets/stemplayer.glb.

The model came with each groove as a shallow channel: a floor about 0.012
below the dome from 0.28 to 0.78 along the arm, with steep walls. The real
Stem Player's grooves are soft valleys moulded into the dome, and STEM's own
model of it (stem1.mesh in Stem Desktop) measures as:

- across the groove, a raised cosine 0.036 deep and 0.16 either side of the
  centre line;
- along it, a ramp from the surface at 0.28 to full depth at 0.47, level to
  0.69, then back to the surface by 0.86.

Those are in STEM's units, where the device is 2.010 wide; they are scaled to
this model, which is 1.993 wide.

Only the shell's top changes. The other primitives and the textures keep
their exact bytes. The triangles around each groove are split in four so
the valley curves smoothly, then the valley is cut into the surface:

- the surface the valley is cut into is the dome: the top's height along the
  four diagonals between the arms, which have no features, interpolated by
  angle between the two nearest. The old channel floor is no guide to it.
- at the valley's edge that gives way to the old surface, so the valley
  meets the untouched top with no step. The old surface sits up to 0.0015
  off the dome there, so the blend runs over the valley's outer part, where
  it is less than 40% of its depth, not at a line. A vertex on the old
  channel's floor or walls never takes its old height.

Normals come from the dome and the valley alone. The old normals on the
channel's rim lean down its steep walls, and any share of them drew a line
round the old channel.

Usage: python3 -I scripts/model/reshape-grooves.py IN.glb OUT.glb
IN is the model from before the change: git show 992c73a:app/assets/stemplayer.glb
"""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from glb import GLB  # noqa: E402

SCALE = 1.993 / 2.010
DEPTH = 0.036 * SCALE
HALF_W = 0.16 * SCALE
RAMP_IN = (0.28 * SCALE, 0.47 * SCALE)
RAMP_OUT = (0.69 * SCALE, 0.86 * SCALE)
# Triangles with a corner in this box around each arm are rebuilt.
ZONE_ALONG = (0.24, 0.88)
ZONE_ACROSS = 0.19
SUBDIVISIONS = 1
# Below this share of the valley's depth, the old surface blends in.
BLEND_TO = 0.4
# A vertex this far below the dome is on the old channel's floor or walls.
OLD_CHANNEL_BELOW = 0.003


def ease(t):
    t = np.clip(t, 0.0, 1.0)
    return 0.5 - 0.5 * np.cos(np.pi * t)


def arm_coords(x, z):
    """Distance along the nearest groove's axis, and signed offset across it."""
    on_x = np.abs(x) > np.abs(z)
    return np.where(on_x, np.abs(x), np.abs(z)), np.where(on_x, z, x)


def depth(x, z):
    along, across = arm_coords(x, z)
    c = np.where(np.abs(across) < HALF_W, 0.5 + 0.5 * np.cos(np.pi * across / HALF_W), 0.0)
    a = ease((along - RAMP_IN[0]) / (RAMP_IN[1] - RAMP_IN[0])) * (
        1.0 - ease((along - RAMP_OUT[0]) / (RAMP_OUT[1] - RAMP_OUT[0]))
    )
    return DEPTH * c * a


def surface_height(tris, xs, zs):
    """Height of the upward-facing surface above each (x, z), by triangle."""
    a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
    e0, e1 = (b - a)[:, [0, 2]], (c - a)[:, [0, 2]]
    den = e0[:, 0] * e1[:, 1] - e1[:, 0] * e0[:, 1]
    out = np.full(len(xs), np.nan)
    for i, (x, z) in enumerate(zip(xs, zs)):
        p = np.array([x, z]) - a[:, [0, 2]]
        u = (p[:, 0] * e1[:, 1] - e1[:, 0] * p[:, 1]) / den
        w = (e0[:, 0] * p[:, 1] - p[:, 0] * e0[:, 1]) / den
        hit = np.flatnonzero((u >= -1e-9) & (w >= -1e-9) & (u + w <= 1 + 1e-9))
        if len(hit):
            j = hit[np.argmax(a[hit, 1])]
            out[i] = a[j, 1] + u[j] * (b[j, 1] - a[j, 1]) + w[j] * (c[j, 1] - a[j, 1])
    return out


class Dome:
    """The top's height away from the grooves: a smooth fit in r along each
    diagonal, blended by angle between the two nearest diagonals."""

    ANGLES = np.radians([45.0, 135.0, 225.0, 315.0])

    def __init__(self, q, faces):
        tri = q[faces]
        up = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])[:, 1] > 0
        tri = tri[up & (tri[:, :, 1].min(1) > 0)]
        rs = np.linspace(0.15, 0.88, 147)
        self.coef = []
        for t in self.ANGLES:
            h = surface_height(tri, rs * np.cos(t), rs * np.sin(t))
            coef = np.polyfit(rs, h, 8)
            res = h - np.polyval(coef, rs)
            print(f"dome at {np.degrees(t):.0f}°: residual rms {res.std():.5f}, max {np.abs(res).max():.5f}")
            self.coef.append(coef)

    def __call__(self, x, z):
        r = np.hypot(x, z)
        theta = np.arctan2(z, x) % (2 * np.pi)
        k = np.floor((theta - np.pi / 4) / (np.pi / 2)) % 4
        t = ((theta - self.ANGLES[0]) % (np.pi / 2)) / (np.pi / 2)
        h = np.stack([np.polyval(c, r) for c in self.coef])
        lo = h[k.astype(int), np.arange(len(r))]
        hi = h[((k + 1) % 4).astype(int), np.arange(len(r))]
        return lo + (hi - lo) * t


def subdivide(tris, chosen, pos, nrm, uv, levels):
    """Split each chosen triangle into 4, `levels` times. Returns the new
    triangles and the vertices on edges shared with an untouched triangle,
    which must stay on those edges or they would open a crack."""
    pos, nrm, uv = list(pos), list(nrm), list(uv)

    def edges(t):
        return [(min(a, b), max(a, b)) for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))]

    kept_edges = {e for t in tris[~chosen] for e in edges(t)}
    border = {e for t in tris[chosen] for e in edges(t) if e in kept_edges}
    pinned = set()
    work = [tuple(t) for t in tris[chosen]]
    for _ in range(levels):
        mids, next_border = {}, set()

        def mid(a, b):
            k = (min(a, b), max(a, b))
            if k not in mids:
                m = mids[k] = len(pos)
                pos.append((pos[a] + pos[b]) / 2)
                n = nrm[a] + nrm[b]
                nrm.append(n / np.linalg.norm(n))
                uv.append((uv[a] + uv[b]) / 2)
                if k in border:
                    pinned.add(m)
                    next_border.update({(min(a, m), max(a, m)), (min(b, m), max(b, m))})
            return mids[k]

        out = []
        for a, b, c in work:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            out += [(a, ab, ca), (ab, b, bc), (ca, bc, c), (ab, bc, ca)]
        work, border = out, next_border
    return np.array(work), np.array(pos), np.array(nrm), np.array(uv), pinned


def main(src, dst):
    g = GLB.read(src)
    prim = g.gltf["meshes"][0]["primitives"][0]
    assert g.gltf["materials"][prim["material"]]["name"] == "Stemplayer"
    pos_i, nrm_i, uv_i = (prim["attributes"][k] for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    P = g.accessor(pos_i).astype(np.float64)
    tris = g.accessor(prim["indices"]).reshape(-1, 3).astype(np.int64)
    # The shader centres on the bounding box, so measure from the same point.
    centre = (P.min(0) + P.max(0)) / 2
    dome = Dome(P - centre, tris)

    q = P - centre
    along, across = arm_coords(q[:, 0], q[:, 2])
    in_zone = (q[:, 1] > 0.1) & (along > ZONE_ALONG[0]) & (along < ZONE_ALONG[1]) & (np.abs(across) < ZONE_ACROSS)
    chosen = in_zone[tris].any(1) & (q[tris][:, :, 1] > 0.1).all(1)
    print(f"rebuilding {chosen.sum()} of {len(tris)} triangles")
    new_tris, pos, nrm, uv, pinned = subdivide(
        tris, chosen, P, g.accessor(nrm_i).astype(np.float64), g.accessor(uv_i).astype(np.float64), SUBDIVISIONS
    )

    q = pos - centre
    x, z = q[:, 0], q[:, 2]
    d = depth(x, z)
    move = np.zeros(len(pos), bool)
    move[np.unique(new_tris)] = True
    move &= d > 0
    move[list(pinned)] = False
    base = dome(x, z)
    # 0 at the valley's edge (old surface), 1 from BLEND_TO of its depth in (dome).
    old = q[:, 1] < base - OLD_CHANNEL_BELOW
    w = np.where(old, 1.0, ease(d / (DEPTH * BLEND_TO)))
    print(f"{move.sum()} vertices moved, {(move & old).sum()} of them on the old channel")

    h = 1e-4

    def grad(f):
        return (f(x + h, z) - f(x - h, z)) / (2 * h), (f(x, z + h) - f(x, z - h)) / (2 * h)

    ddx, ddz = grad(depth)
    bdx, bdz = grad(dome)
    gx, gz = bdx - ddx, bdz - ddz
    q[move, 1] = (q[:, 1] + (base - q[:, 1]) * w)[move] - d[move]
    n = np.stack([-gx, np.ones_like(gx), -gz], 1)
    nrm[move] = (n / np.linalg.norm(n, axis=1, keepdims=True))[move]
    pos = q + centre

    faces = np.concatenate([tris[~chosen], new_tris])
    fn = np.cross(pos[new_tris[:, 1]] - pos[new_tris[:, 0]], pos[new_tris[:, 2]] - pos[new_tris[:, 0]])
    area = np.linalg.norm(fn, axis=1) / 2
    # No vertex moves sideways, so a triangle faces down now only if it did
    # before: a few of the old channel's walls were cut slightly under. Once
    # the wall is gone they are slivers, and only their size matters.
    flipped = fn[:, 1] < 0
    print(f"{len(faces)} triangles; {flipped.sum()} rebuilt ones face down, {area[flipped].sum():.2e} in area")
    if area[flipped].sum() > 1e-4:
        raise SystemExit("rebuilt triangles facing down cover too much of the surface")

    used = np.unique(faces)
    remap = np.full(len(pos), -1)
    remap[used] = np.arange(len(used))
    faces, pos, nrm, uv = remap[faces], pos[used], nrm[used], uv[used]

    inter = np.zeros(len(pos), dtype=[("p", "<f4", 3), ("n", "<f4", 3), ("t", "<f4", 2)])
    inter["p"], inter["n"], inter["t"] = pos, nrm, uv
    big = len(pos) > 65535
    acc = g.gltf["accessors"]
    for i in (pos_i, nrm_i, uv_i):
        acc[i]["count"] = len(pos)
    acc[pos_i]["min"], acc[pos_i]["max"] = pos.min(0).tolist(), pos.max(0).tolist()
    views = [g.view_bytes(i) for i in range(len(g.gltf["bufferViews"]))]
    assert sum(a.get("bufferView") == acc[pos_i]["bufferView"] for a in acc) == 3, "vertex view is shared"
    views[acc[pos_i]["bufferView"]] = inter.tobytes()

    # Every part's indices live in one view, so it is repacked: the shell's
    # new ones first, then the others' bytes as they were.
    iv = acc[prim["indices"]]["bufferView"]
    old_view = views[iv]
    packed = bytearray(faces.astype("<u4" if big else "<u2").tobytes())
    acc[prim["indices"]].update(count=faces.size, componentType=5125 if big else 5123, byteOffset=0)
    for i, a in enumerate(acc):
        if a.get("bufferView") != iv or i == prim["indices"]:
            continue
        size = a["count"] * {5121: 1, 5123: 2, 5125: 4}[a["componentType"]]
        start = a.get("byteOffset", 0)
        packed += b"\0" * (-len(packed) % 4)
        a["byteOffset"] = len(packed)
        packed += old_view[start : start + size]
    views[iv] = bytes(packed)
    g.write(dst, views)
    print(f"wrote {dst}: {len(pos)} vertices, {Path(dst).stat().st_size} bytes")


if __name__ == "__main__":
    main(*sys.argv[1:3])

"""Rearrange the side of app/assets/stemplayer.glb to STEM's layout.

The model's side has the same parts as STEM's own model of the device
(stem1.mesh in Stem Desktop), in a different order. Going round the rim
(angles are atan2(x, z) about the device's axis, as in DeviceCanvas.tsx):

| | This model | STEM's |
|---|---|---|
| about 13° | volume pad, + then − | next/prev pad, two dots |
| about 56° | pad with two dots | volume pad, − then + |
| about 90° | plain pad | power pad |
| 117° to 159° | speaker grille | speaker grille |
| about 228° | port pad, USB-C then jack | port pad, jack then USB-C |

Mirroring two stretches of the rim gives STEM's order: the stretch across
the first two pads, about the line halfway between them, which swaps them
and turns the volume pad round; and the port pad, about its own centre,
which swaps the two ports. The rim is round to within 0.001, so a mirrored
stretch fits back into it.

Each stretch is cut out along four clean lines (two vertical planes through
the axis, two horizontal ones) in plain wall, mirrored, and stitched back:
the cut edges on both sides of each seam are split at each other's points
so no crack opens, and the mirrored side takes the wall's own positions and
normals along the seam. The parts inside the USB-C port (Black metal, Gold)
are mirrored with the port pad. The grille, the top and the underside keep
their exact geometry; the textures keep their bytes.

Usage: python3 -I scripts/model/side-layout.py IN.glb OUT.glb
IN is the model from before the change: git show c345eec:app/assets/stemplayer.glb
"""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from glb import GLB  # noqa: E402

# Heights (model space) of the horizontal cuts: plain wall above and below
# every pad and port.
BAND = (-0.02, 0.34)
# Stretches of rim to mirror, in degrees, each about its own middle. Both
# ends are in plain wall.
STRETCHES = {
    "buttons": (-9.0, 78.0),
    "ports": (204.0, 253.0),
}
# Parts mirrored whole with a stretch.
INNER_PARTS = {"ports": ("Black metal", "Gold")}
ON_PLANE = 1e-6
# Seam points closer than this (model units) are one point.
SAME_POINT = 2e-5


def angle(p):
    return np.degrees(np.arctan2(p[..., 0], p[..., 2]))


def wrap(a):
    return (a + 180.0) % 360.0 - 180.0


class Mesh:
    """The shell as growable vertex lists, for cutting and stitching."""

    def __init__(self, pos, nrm, uv, tris):
        self.pos = [tuple(p) for p in pos]
        self.nrm = [tuple(n) for n in nrm]
        self.uv = [tuple(t) for t in uv]
        self.tris = [tuple(t) for t in tris]

    def add(self, p, n, t):
        n = np.asarray(n, float)
        n = n / (np.linalg.norm(n) or 1.0)
        self.pos.append(tuple(p))
        self.nrm.append(tuple(n))
        self.uv.append(tuple(t))
        return len(self.pos) - 1

    def lerp(self, i, j, t):
        pi, pj = np.array(self.pos[i]), np.array(self.pos[j])
        ni, nj = np.array(self.nrm[i]), np.array(self.nrm[j])
        ui, uj = np.array(self.uv[i]), np.array(self.uv[j])
        return self.add(pi + (pj - pi) * t, ni + (nj - ni) * t, ui + (uj - ui) * t)

    def cut(self, s, edge_ok):
        """Split every edge where s changes sign and edge_ok(i, j) holds, and
        re-triangulate each triangle that has a split edge. Splitting by edge,
        not by triangle, leaves no T-junctions where the cut stops."""
        split = {}
        out = []
        for tri in self.tris:
            mids = []
            for k in range(3):
                i, j = tri[k], tri[(k + 1) % 3]
                key = (min(i, j), max(i, j))
                if key not in split:
                    si, sj = s(i), s(j)
                    if abs(si) > ON_PLANE and abs(sj) > ON_PLANE and (si > 0) != (sj > 0) and edge_ok(i, j):
                        a, b = key
                        sa, sb = s(a), s(b)
                        split[key] = self.lerp(a, b, sa / (sa - sb))
                    else:
                        split[key] = None
                mids.append(split[key])
            n = sum(m is not None for m in mids)
            a, b, c = tri
            if n == 0:
                out.append(tri)
            elif n == 1:
                k = next(k for k in range(3) if mids[k] is not None)
                a, b, c = tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]
                m = mids[k]
                out += [(a, m, c), (m, b, c)]
            elif n == 2:
                # The corner between the two split edges is alone on its side.
                k = next(k for k in range(3) if mids[k] is not None and mids[(k + 1) % 3] is not None)
                a, b, c = tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]
                m1, m2 = mids[k], mids[(k + 1) % 3]
                out += [(m1, b, m2), (a, m1, m2), (a, m2, c)]
            else:
                raise RuntimeError("a plane cut all three edges of a triangle")
        self.tris = out


def mirror_matrix(deg):
    """Reflection of (x, y, z) across the vertical plane through the axis at deg."""
    c = np.radians(deg)
    d = np.array([np.sin(c), 0.0, np.cos(c)])
    m = 2 * np.outer(d, d) - np.eye(3)
    m[1] = [0, 1, 0]
    m[:, 1] = [0, 1, 0]
    return m


def stitch(mesh, side_of, on_seam, param, seam_name, tol):
    """Make both sides of a seam share the same points, positioned on the
    unmirrored wall. side_of[t] is True for the mirrored triangles."""
    report = 0.0
    def seam_edges():
        params = {True: set(), False: set()}
        edges = {True: [], False: []}
        for ti, tri in enumerate(mesh.tris):
            for k in range(3):
                i, j = tri[k], tri[(k + 1) % 3]
                if on_seam(i) and on_seam(j):
                    edges[side_of[ti]].append((ti, k))
                    params[side_of[ti]].update((param(i), param(j)))
        return params, edges

    for _ in range(4):
        changed = False
        for side in (True, False):
            params, edges = seam_edges()
            other = np.array(sorted(params[not side]))
            replaced = {}
            for ti, k in edges[side]:
                if ti in replaced:
                    continue
                tri = mesh.tris[ti]
                u, v, w = tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]
                tu, tv = param(u), param(v)
                lo, hi = min(tu, tv), max(tu, tv)
                inside = other[(other > lo + tol) & (other < hi - tol)]
                if not len(inside):
                    continue
                inside = inside if tu < tv else inside[::-1]
                chain = [u]
                for t in inside:
                    chain.append(mesh.lerp(u, v, (t - tu) / (tv - tu)))
                chain.append(v)
                replaced[ti] = [(chain[m], chain[m + 1], w) for m in range(len(chain) - 1)]
            if replaced:
                changed = True
                tris, sides = [], []
                for ti, tri in enumerate(mesh.tris):
                    for t in replaced.get(ti, [tri]):
                        tris.append(t)
                        sides.append(side_of[ti])
                mesh.tris = tris
                side_of[:] = sides
        if not changed:
            break
    # Snap the mirrored side's seam points onto the wall's.
    mine, wall = set(), set()
    for ti, tri in enumerate(mesh.tris):
        for i in tri:
            if on_seam(i):
                (mine if side_of[ti] else wall).add(i)
    wall = sorted(wall, key=param)
    wp = np.array([param(i) for i in wall])
    for i in mine:
        j = wall[int(np.argmin(np.abs(wp - param(i))))]
        if abs(param(j) - param(i)) > tol:
            raise RuntimeError(f"{seam_name}: no wall point to match {param(i)}")
        report = max(report, float(np.linalg.norm(np.subtract(mesh.pos[i], mesh.pos[j]))))
        mesh.pos[i] = mesh.pos[j]
        mesh.nrm[i] = mesh.nrm[j]
    return report


def boundary_edges(tris, pos):
    """Open and non-manifold edges, with coincident points counted as one:
    the two sides of a seam keep their own vertices (their texture
    coordinates differ) at the same positions."""
    key_of = {}
    ids = [key_of.setdefault(tuple(np.round(p, 7)), len(key_of)) for p in pos]
    tris = [(ids[a], ids[b], ids[c]) for a, b, c in tris]
    count = {}
    for a, b, c in tris:
        for i, j in ((a, b), (b, c), (c, a)):
            key = (min(i, j), max(i, j))
            count[key] = count.get(key, 0) + 1
    return sum(1 for v in count.values() if v == 1), sum(1 for v in count.values() if v > 2)


def main(src, dst):
    g = GLB.read(src)
    acc = g.gltf["accessors"]
    prims = {g.gltf["materials"][p["material"]]["name"]: p for p in g.gltf["meshes"][0]["primitives"]}
    body = prims["Stemplayer"]
    pos_i, nrm_i, uv_i = (body["attributes"][k] for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    tris = g.accessor(body["indices"]).reshape(-1, 3)
    mesh = Mesh(g.accessor(pos_i), g.accessor(nrm_i), g.accessor(uv_i), tris)
    open_before = boundary_edges(mesh.tris, mesh.pos)

    for name, (lo, hi) in STRETCHES.items():
        mid = (lo + hi) / 2
        b0, b1 = BAND

        def P(i):
            return mesh.pos[i]

        def near(i, j, deg, span):
            p = (np.array(P(i)) + np.array(P(j))) / 2
            return abs(wrap(angle(p) - deg)) < span and np.hypot(p[0], p[2]) > 0.3

        for b in (b0, b1):
            mesh.cut(lambda i, b=b: P(i)[1] - b, lambda i, j: near(i, j, mid, (hi - lo) / 2 + 3))

        def in_band(i, j):
            return all(b0 - 1e-6 <= P(k)[1] <= b1 + 1e-6 for k in (i, j))

        for a in (lo, hi):
            ca, sa = np.cos(np.radians(a)), np.sin(np.radians(a))
            mesh.cut(
                lambda i, ca=ca, sa=sa: P(i)[0] * ca - P(i)[2] * sa,
                lambda i, j, a=a: in_band(i, j) and near(i, j, a, 20),
            )

        pos = np.array(mesh.pos)
        cen = pos[np.array(mesh.tris)].mean(1)
        inside = (
            (np.abs(wrap(angle(cen) - mid)) < (hi - lo) / 2)
            & (cen[:, 1] > b0)
            & (cen[:, 1] < b1)
            & (np.hypot(cen[:, 0], cen[:, 2]) > 0.3)
        )
        # The mirrored stretch gets its own copies of the vertices it shares.
        m = mirror_matrix(mid)
        copy = {}
        for t in np.flatnonzero(inside):
            for i in mesh.tris[t]:
                if i not in copy:
                    copy[i] = mesh.add(m @ np.array(mesh.pos[i]), m @ np.array(mesh.nrm[i]), mesh.uv[i])
        mesh.tris = [
            (copy[c], copy[b], copy[a]) if inside[t] else (a, b, c) for t, (a, b, c) in enumerate(mesh.tris)
        ]
        side_of = list(inside)
        mirrored = set(copy.values())

        def on_v(a):
            ca, sa = np.cos(np.radians(a)), np.sin(np.radians(a))
            return lambda i: (
                abs(P(i)[0] * ca - P(i)[2] * sa) <= ON_PLANE
                and b0 - 1e-6 <= P(i)[1] <= b1 + 1e-6
                and abs(wrap(angle(np.array(P(i))) - a)) < 30
            )

        def on_h(b):
            return lambda i: (
                abs(P(i)[1] - b) <= ON_PLANE
                and abs(wrap(angle(np.array(P(i))) - mid)) <= (hi - lo) / 2 + 1e-4
                and np.hypot(P(i)[0], P(i)[2]) > 0.3
            )

        worst = 0.0
        for a in (lo, hi):
            worst = max(worst, stitch(mesh, side_of, on_v(a), lambda i: P(i)[1], f"{name} {a}°", SAME_POINT))
        for b in (b0, b1):
            worst = max(
                worst, stitch(
                    mesh,
                    side_of,
                    on_h(b),
                    lambda i: wrap(angle(np.array(P(i))) - mid),
                    f"{name} y={b}",
                    np.degrees(SAME_POINT),
                ),
            )
        print(f"{name}: {int(inside.sum())} triangles mirrored about {mid}°, seams moved up to {worst:.5f}")
        assert mirrored

        for part in INNER_PARTS.get(name, ()):
            prim = prims[part]
            pi, ni = prim["attributes"]["POSITION"], prim["attributes"]["NORMAL"]
            p, n = g.accessor(pi).astype(np.float64) @ m.T, g.accessor(ni).astype(np.float64) @ m.T
            idx = g.accessor(prim["indices"]).reshape(-1, 3)[:, ::-1]
            prim["_new"] = (p, n, idx)
            print(f"{name}: {part} mirrored")

    open_after = boundary_edges(mesh.tris, mesh.pos)
    print(f"open edges {open_before[0]} -> {open_after[0]}, non-manifold {open_before[1]} -> {open_after[1]}")
    if open_after != open_before:
        raise SystemExit("the stitched shell has gaps the original did not")

    faces = np.array(mesh.tris)
    pos, nrm, uv = np.array(mesh.pos), np.array(mesh.nrm), np.array(mesh.uv)
    used = np.unique(faces)
    remap = np.full(len(pos), -1)
    remap[used] = np.arange(len(used))
    faces, pos, nrm, uv = remap[faces], pos[used], nrm[used], uv[used]
    if len(pos) > 65535:
        raise SystemExit("too many vertices for 16-bit indices")

    views = [g.view_bytes(i) for i in range(len(g.gltf["bufferViews"]))]
    inter = np.zeros(len(pos), dtype=[("p", "<f4", 3), ("n", "<f4", 3), ("t", "<f4", 2)])
    inter["p"], inter["n"], inter["t"] = pos, nrm, uv
    for i in (pos_i, nrm_i, uv_i):
        acc[i]["count"] = len(pos)
    acc[pos_i]["min"], acc[pos_i]["max"] = pos.min(0).tolist(), pos.max(0).tolist()
    assert sum(a.get("bufferView") == acc[pos_i]["bufferView"] for a in acc) == 3, "vertex view is shared"
    views[acc[pos_i]["bufferView"]] = inter.tobytes()

    new_indices = {body["indices"]: faces}
    for prim in prims.values():
        if "_new" not in prim:
            continue
        p, n, idx = prim.pop("_new")
        pi = prim["attributes"]["POSITION"]
        v = acc[pi]["bufferView"]
        assert sum(a.get("bufferView") == v for a in acc) == 2, "vertex view is shared"
        inner = np.zeros(len(p), dtype=[("p", "<f4", 3), ("n", "<f4", 3)])
        inner["p"], inner["n"] = p, n
        views[v] = inner.tobytes()
        acc[pi]["min"], acc[pi]["max"] = p.min(0).tolist(), p.max(0).tolist()
        new_indices[prim["indices"]] = idx

    # Every part's indices live in one view, so it is repacked in order.
    iv = acc[body["indices"]]["bufferView"]
    old_view = views[iv]
    packed = bytearray()
    for i, a in enumerate(acc):
        if a.get("bufferView") != iv:
            continue
        size = a["count"] * {5121: 1, 5123: 2, 5125: 4}[a["componentType"]]
        start = a.get("byteOffset", 0)
        packed += b"\0" * (-len(packed) % 4)
        if i in new_indices:
            data = new_indices[i].astype("<u2").tobytes()
            a.update(count=new_indices[i].size, componentType=5123)
        else:
            data = old_view[start : start + size]
        a["byteOffset"] = len(packed)
        packed += data
    views[iv] = bytes(packed)
    g.write(dst, views)
    print(f"wrote {dst}: {len(pos)} vertices, {len(faces)} triangles, {Path(dst).stat().st_size} bytes")


if __name__ == "__main__":
    main(*sys.argv[1:3])

"""Cutting and stitching for the device model scripts: cut a stretch of the
shell's side out along clean lines, replace it, and stitch it back in with
no cracks. Angles are atan2(x, z) about the device's axis, in degrees, as in
DeviceCanvas.tsx; heights are model space."""

import numpy as np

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


def cut_stretch(mesh, lo, hi, band, margin=3.0):
    """Cut the shell along the stretch's four edges (two vertical planes
    through the axis at lo and hi degrees, two horizontal ones at the band's
    heights) and return which triangles are inside it. The horizontal cuts
    run margin degrees past each end, which must be more than the widest
    triangle there."""
    mid = (lo + hi) / 2
    b0, b1 = band

    def P(i):
        return mesh.pos[i]

    def near(i, j, deg, span):
        p = (np.array(P(i)) + np.array(P(j))) / 2
        return abs(wrap(angle(p) - deg)) < span and np.hypot(p[0], p[2]) > 0.3

    for b in (b0, b1):
        mesh.cut(lambda i, b=b: P(i)[1] - b, lambda i, j: near(i, j, mid, (hi - lo) / 2 + margin))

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
    return (
        (np.abs(wrap(angle(cen) - mid)) < (hi - lo) / 2)
        & (cen[:, 1] > b0)
        & (cen[:, 1] < b1)
        & (np.hypot(cen[:, 0], cen[:, 2]) > 0.3)
    )


def stitch_stretch(mesh, side_of, lo, hi, band, name):
    """Stitch the four seams round a replaced stretch; side_of[t] is True for
    the new triangles. Returns how far the new side's seam points moved."""
    mid = (lo + hi) / 2
    b0, b1 = band

    def P(i):
        return mesh.pos[i]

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
        param = lambda i: wrap(angle(np.array(P(i))) - mid)  # noqa: E731
        worst = max(worst, stitch(mesh, side_of, on_h(b), param, f"{name} y={b}", np.degrees(SAME_POINT)))
    return worst

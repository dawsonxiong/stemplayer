"""Exact holes in the shell: round ones, and stadium-shaped slots.

STEM's holes are hand-shaped and coarse. Round each group of holes (the
grille, the ports) the shell is cut along a rectangle and rebuilt as a plate:
a fresh triangulation with each hole's outline in it. Its surface is the
device's wall with a pad or pocket (Pad, Recess) sunk into it, or else a
smooth fit of the surface it replaces near the holes, turning into that
surface at its edge. Each hole then gets a rounded lip in the shell's own
material and an inside of its own: a plain dark tube with a flat back, or a
headphone jack or USB-C socket (see insides). Holes go straight into the
device, along the radius.

Positions are worked out on the wall, flattened: u is arc length round the
axis from the rectangle's middle (at radius ARC_R), v is the height y.
"""

import numpy as np

from meshcut import angle, cut_stretch, stitch_stretch, wrap

ARC_R = 0.965
SPACING = 0.005  # between the plate's points near holes and pockets' walls
COARSE = 3  # times that elsewhere
FINE_NEAR = 0.02  # past a lip, how far the fine spacing reaches
LIP_STEPS = 6  # down the lip's quarter round
NEAR = 0.008  # past a lip, where the pad round a hole is measured
EDGE_BLEND = 0.012  # in from the plate's edge, where it turns into the old surface


class Hole:
    """centre angle (degrees) and height y, the tube's half length along the
    wall (0 for a round hole) and radius, the lip's radius, the depth of the
    back from the surface, and what is inside: None (a plain tube), "jack"
    or "usb-c"."""

    def __init__(self, deg, y, half, radius, lip, depth, kind=None):
        self.deg, self.y, self.half, self.radius, self.lip, self.depth = deg, y, half, radius, lip, depth
        self.kind = kind

    def centre(self, mid):
        return np.array([[np.radians(wrap(self.deg - mid)) * ARC_R, self.y]])

    def distance(self, uv, mid):
        """Signed distance from the tube's wall, for flattened points about mid."""
        c = self.centre(mid)[0]
        q = np.maximum(np.abs(uv[:, 0] - c[0]) - self.half, 0)
        return np.hypot(q, uv[:, 1] - c[1]) - self.radius

    def outline(self, offset, mid):
        """Points round the tube's wall pushed out by offset, counter-clockwise
        in the flattened plane, starting at the right; flattened about mid.
        The count depends only on the hole, so every ring of it matches."""
        r = self.radius + offset
        n = 4 * max(8, int(round((4 * self.half + 2 * np.pi * (self.radius + self.lip)) / SPACING / 4)))
        total = 4 * self.half + 2 * np.pi * r
        pts = []
        for x in np.linspace(0, total, n, endpoint=False) - np.pi * r / 2:
            x %= total
            if x < np.pi * r:
                a = x / r - np.pi / 2
                pts.append((self.half + r * np.cos(a), r * np.sin(a)))
            elif x < np.pi * r + 2 * self.half:
                pts.append((self.half - (x - np.pi * r), r))
            elif x < 2 * np.pi * r + 2 * self.half:
                a = (x - np.pi * r - 2 * self.half) / r + np.pi / 2
                pts.append((-self.half + r * np.cos(a), r * np.sin(a)))
            else:
                pts.append((-self.half + (x - 2 * np.pi * r - 2 * self.half), -r))
        return np.array(pts) + self.centre(mid)


class Recess:
    """A rounded-rectangle pocket: centre angle and height, half width and
    height at its top edge, corner radius, depth, and the width of its
    sloping wall."""

    def __init__(self, deg, y, half_u, half_v, corner, depth, wall):
        self.deg, self.y, self.half_u, self.half_v = deg, y, half_u, half_v
        self.corner, self.depth, self.wall = corner, depth, wall

    def outside(self, uv, mid):
        """Signed distance outside the pocket's top edge."""
        u = uv[:, 0] - np.radians(wrap(self.deg - mid)) * ARC_R
        v = uv[:, 1] - self.y
        qu = np.abs(u) - (self.half_u - self.corner)
        qv = np.abs(v) - (self.half_v - self.corner)
        return np.hypot(np.maximum(qu, 0), np.maximum(qv, 0)) + np.minimum(np.maximum(qu, qv), 0) - self.corner

    def depth_at(self, uv, mid):
        return self.depth * smoothstep(-self.outside(uv, mid) / self.wall)

    def fine(self, uv, mid):
        """Where the plate needs its fine spacing: on the pocket's wall."""
        out = self.outside(uv, mid)
        return (out > -self.wall - 2 * SPACING) & (out < 2 * SPACING)


class Pad(Recess):
    """A sunk stadium floor ringed by a ridge at the wall's height, with a
    groove round that: centre angle and height, half width and height at
    the ridge's crest, the floor's depth and the width of its slope up to
    the crest, and the groove's depth, distance out from the crest and half
    width."""

    def __init__(self, deg, y, half_u, half_v, depth, wall, groove, groove_at, groove_half):
        super().__init__(deg, y, half_u, half_v, half_v, depth, wall)
        self.groove, self.groove_at, self.groove_half = groove, groove_at, groove_half

    def depth_at(self, uv, mid):
        d = self.outside(uv, mid)
        x = np.clip((d - self.groove_at) / self.groove_half, -1, 1)
        return np.where(d <= 0, self.depth * smoothstep(-d / self.wall), self.groove * (1 + np.cos(np.pi * x)) / 2)

    def fine(self, uv, mid):
        """Where the plate needs its fine spacing: the floor's slope, the
        ridge and the groove."""
        out = self.outside(uv, mid)
        return (out > -self.wall - 2 * SPACING) & (out < self.groove_at + self.groove_half + 2 * SPACING)


def flatten(p, mid):
    p = np.atleast_2d(np.asarray(p, float))
    return np.stack([np.radians(wrap(angle(p) - mid)) * ARC_R, p[:, 1]], 1)


def place(uv, radius, mid):
    a = np.radians(mid) + uv[:, 0] / ARC_R
    return np.stack([radius * np.sin(a), uv[:, 1], radius * np.cos(a)], 1)


def delaunay(pts):
    """Bowyer-Watson: counter-clockwise triangles over 2D points."""
    lo, hi = pts.min(0), pts.max(0)
    c, s = (lo + hi) / 2, (hi - lo).max() * 20
    allp = np.vstack([pts, c + [-s, -s], c + [s, -s], c + [0, s]])
    n = len(pts)
    tris = [(n, n + 1, n + 2)]

    def circle(t):
        a, b, cc = allp[list(t)]
        d = 2 * (a[0] * (b[1] - cc[1]) + b[0] * (cc[1] - a[1]) + cc[0] * (a[1] - b[1]))
        ux = ((a @ a) * (b[1] - cc[1]) + (b @ b) * (cc[1] - a[1]) + (cc @ cc) * (a[1] - b[1])) / d
        uy = ((a @ a) * (cc[0] - b[0]) + (b @ b) * (a[0] - cc[0]) + (cc @ cc) * (b[0] - a[0])) / d
        return ux, uy, (a[0] - ux) ** 2 + (a[1] - uy) ** 2

    cen = np.array([circle(tris[0])])
    for i in np.argsort(pts[:, 0] + pts[:, 1] * 1e-3):
        p = allp[i]
        bad = (cen[:, 0] - p[0]) ** 2 + (cen[:, 1] - p[1]) ** 2 < cen[:, 2] * (1 + 1e-12)
        bad_idx = np.flatnonzero(bad)
        count = {}
        for t in bad_idx:
            a, b, cc = tris[t]
            for e in ((a, b), (b, cc), (cc, a)):
                k = (min(e), max(e))
                count[k] = count.get(k, 0) + 1
        edges = []
        for t in bad_idx:
            a, b, cc = tris[t]
            for e in ((a, b), (b, cc), (cc, a)):
                if count[min(e), max(e)] == 1:
                    edges.append(e)
        keep = np.flatnonzero(~bad)
        tris = [tris[t] for t in keep]
        cen = cen[keep]
        new = [(a, b, i) for a, b in edges]
        tris += new
        cen = np.vstack([cen, [circle(t) for t in new]])
    out = np.array([t for t in tris if max(t) < n])
    a, b, cc = pts[out[:, 0]], pts[out[:, 1]], pts[out[:, 2]]
    cw = (b[:, 0] - a[:, 0]) * (cc[:, 1] - a[:, 1]) - (b[:, 1] - a[:, 1]) * (cc[:, 0] - a[:, 0]) < 0
    out[cw] = out[cw][:, [0, 2, 1]]
    return out


def strip(a, b):
    """Triangles between two rings of indices, each counter-clockwise."""
    n = len(a)
    out = []
    for i in range(n):
        j = (i + 1) % n
        out += [(a[i], a[j], b[j]), (a[i], b[j], b[i])]
    return out


def vertex_normals(pos, tris):
    n = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    out = np.zeros_like(pos)
    for k in range(3):
        np.add.at(out, tris[:, k], n)
    return out / np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-20)


def surface_under(q, tri_uv, tri_r):
    """The old surface's radius at each point: the outermost removed triangle
    over it (holes' walls sit under the pad), or nan."""
    a, b, c = tri_uv[:, 0], tri_uv[:, 1], tri_uv[:, 2]
    det = (b[:, 1] - c[:, 1]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 1] - c[:, 1])
    ok = np.abs(det) > 1e-14
    a, b, c, det, tr = a[ok], b[ok], c[ok], det[ok], tri_r[ok]
    out = np.full(len(q), np.nan)
    for k, p in enumerate(q):
        l1 = ((b[:, 1] - c[:, 1]) * (p[0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (p[1] - c[:, 1])) / det
        l2 = ((c[:, 1] - a[:, 1]) * (p[0] - c[:, 0]) + (a[:, 0] - c[:, 0]) * (p[1] - c[:, 1])) / det
        l3 = 1 - l1 - l2
        inside = (l1 > -1e-9) & (l2 > -1e-9) & (l3 > -1e-9)
        if inside.any():
            out[k] = (l1 * tr[:, 0] + l2 * tr[:, 1] + l3 * tr[:, 2])[inside].max()
    return out


def quadratic_fit(uv, r):
    def terms(q):
        return np.stack([np.ones(len(q)), q[:, 0], q[:, 1], q[:, 0] ** 2, q[:, 0] * q[:, 1], q[:, 1] ** 2], 1)

    coef = np.linalg.lstsq(terms(uv), r, rcond=None)[0]
    return lambda q: terms(q) @ coef


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


# Inside the ports. A USB-C socket: dark plastic for a short way in, then a
# metal sleeve round a dark tongue with gold contacts on both faces. A jack:
# a dark bore that steps in at a metal ring to a narrower one.
SOCKET_LIP = 0.006  # how far the sleeve or the narrower bore steps in
SOCKET_SHELF = 0.008  # below the lip, where it steps in
TONGUE = (0.68, 0.26)  # of the sleeve's inner length and height
TONGUE_SET = 0.012  # from the step to the tongue's front
CONTACTS = 12  # a face
CONTACT_LEN = 0.026  # back from the tongue's front
JACK_BORE = 0.62  # of the hole's radius
JACK_DEPTH = 0.11


def insides(h, fit, mid):
    """A hole's inside from its lip down, as two lists of (points, triangles,
    material): the cavity, closed against the shell, and the fittings in it."""

    def ring(offset, depth):
        q = h.outline(offset, mid)
        return place(q, fit(q) - depth, mid)

    def band(a, b):
        """A strip between two rings, as a part of its own."""
        n = len(a)
        i = np.arange(n)
        return np.vstack([a, b]), np.array(strip(i, i + n))

    def disc(r, depth):
        """A ring closed with a fan to its middle."""
        n = len(r)
        c = r.mean(0, keepdims=True)
        return np.vstack([r, c]), np.array([(i, (i + 1) % n, n) for i in range(n)])

    if h.kind is None:
        return [(*band(ring(0, h.lip), ring(0, h.depth)), "Port"), (*disc(ring(0, h.depth), h.depth), "Port")], []

    shelf = h.lip + SOCKET_SHELF
    tube = (*band(ring(0, h.lip), ring(0, shelf)), "Port")
    step = band(ring(0, shelf), ring(-SOCKET_LIP, shelf))
    if h.kind == "jack":
        bore = h.radius * JACK_BORE - h.radius
        parts = [
            (*band(ring(-SOCKET_LIP, shelf), ring(bore, shelf)), "Black metal"),
            (*step, "Port"),
            (*band(ring(bore, shelf), ring(bore, JACK_DEPTH)), "Port"),
            (*disc(ring(bore, JACK_DEPTH), JACK_DEPTH), "Port"),
        ]
        return [tube] + parts, []

    sleeve = band(ring(-SOCKET_LIP, shelf), ring(-SOCKET_LIP, h.depth))
    cavity = [tube, (*step, "Port"), (*sleeve, "Black metal"), (*disc(ring(-SOCKET_LIP, h.depth), h.depth), "Port")]

    # The tongue: a rounded slab across the middle of the sleeve.
    c = h.centre(mid)[0]
    r0 = float(fit(h.centre(mid))[0])
    half_u = (h.half + h.radius - SOCKET_LIP) * TONGUE[0]
    half_v = (h.radius - SOCKET_LIP) * TONGUE[1]
    front, back = shelf + TONGUE_SET, h.depth
    corner = half_v * 0.9
    outline = []
    for cu, cv, a0 in ((half_u - corner, half_v - corner, 0), (-half_u + corner, half_v - corner, 90),
                       (-half_u + corner, -half_v + corner, 180), (half_u - corner, -half_v + corner, 270)):
        for a in np.radians(a0 + np.linspace(0, 90, 7)):
            outline.append((c[0] + cu + corner * np.cos(a), c[1] + cv + corner * np.sin(a)))
    outline = np.array(outline)
    face = place(outline, np.full(len(outline), r0 - front), mid)
    rear = place(outline, np.full(len(outline), r0 - back), mid)
    parts = [(*disc(face, front), "Port"), (*band(face, rear), "Port")]

    # Contacts: thin gold strips just proud of each face, running back from the front.
    pitch = 2 * half_u * 0.86 / CONTACTS
    for side in (1, -1):
        v = c[1] + side * (half_v + 0.0004)
        for k in range(CONTACTS):
            u = c[0] - half_u * 0.86 + pitch * (k + 0.5)
            w = pitch * 0.3
            quad = np.array([[u - w, v], [u + w, v], [u + w, v], [u - w, v]])
            radii = np.array([r0 - front - 0.002, r0 - front - 0.002, r0 - front - CONTACT_LEN, r0 - front - CONTACT_LEN])
            parts.append((place(quad, radii, mid), np.array([(0, 1, 2), (0, 2, 3)]), "Gold"))
    return cavity, parts


def plate(mesh, name, lo, hi, band, holes, plain_uv, wall=None, recess=None):
    """Rebuild the shell between angles lo..hi and heights band as a plate
    with these holes in it. Its pad is a smooth fit of the surface it replaces,
    or given wall (a radius by height), the device's own wall; a Recess
    sinks part of it. Returns the holes' cavities, closed against the shell,
    and the fittings in them, each a list of (points, triangles, material)."""
    mid = (lo + hi) / 2
    inside = cut_stretch(mesh, lo, hi, band, margin=15)
    tris = np.array(mesh.tris)
    pos = np.array(mesh.pos)
    gone = tris[inside]
    gone_uv = flatten(pos[gone.ravel()], mid).reshape(-1, 3, 2)
    gone_r = np.hypot(pos[gone.ravel(), 0], pos[gone.ravel(), 2]).reshape(-1, 3)

    # The plate's points: its edge, each hole's opening, and a grid between.
    u0, u1 = (np.radians(wrap(np.array([lo, hi]) - mid)) * ARC_R).tolist()
    v0, v1 = band
    coarse = SPACING * COARSE
    edge = []
    for a, b in (((u0, v0), (u1, v0)), ((u1, v0), (u1, v1)), ((u1, v1), (u0, v1)), ((u0, v1), (u0, v0))):
        k = max(2, int(np.ceil(np.hypot(b[0] - a[0], b[1] - a[1]) / SPACING)))
        t = np.linspace(0, 1, k, endpoint=False)[:, None]
        edge.append(np.array(a) + t * (np.array(b) - np.array(a)))
    edge = np.vstack(edge)
    openings = [h.outline(h.lip, mid) for h in holes]

    def grid(step):
        gu, gv = np.meshgrid(np.arange(u0, u1, step), np.arange(v0, v1, step * np.sqrt(3) / 2))
        gu = gu + (np.arange(gu.shape[0])[:, None] % 2) * step / 2
        return np.stack([gu.ravel(), gv.ravel()], 1)

    def detail(q):
        """Whether a point needs the fine grid: near a hole or the plate's edge
        (where it turns into the old surface), or on a pocket's wall."""
        near = np.min([h.distance(q, mid) - h.lip for h in holes], 0) < FINE_NEAR
        near |= np.minimum.reduce([q[:, 0] - u0, u1 - q[:, 0], q[:, 1] - v0, v1 - q[:, 1]]) < EDGE_BLEND + SPACING
        if recess is not None:
            near |= recess.fine(q, mid)
        return near

    fine, rough = grid(SPACING), grid(coarse)
    fine = fine[detail(fine)]
    # A coarse point keeps clear of the fine region by its own spacing.
    rough_d = np.min([h.distance(rough, mid) - h.lip for h in holes], 0)
    far = rough_d > FINE_NEAR + coarse / 2
    for du in (-coarse / 2, 0, coarse / 2):
        for dv in (-coarse / 2, 0, coarse / 2):
            far &= ~detail(rough + [du, dv])
    rough = rough[far]
    inner = np.vstack([fine, rough])
    clear = np.min([h.distance(inner, mid) - h.lip for h in holes], 0) > 0.6 * SPACING
    clear &= (inner[:, 0] > u0 + 0.6 * SPACING) & (inner[:, 0] < u1 - 0.6 * SPACING)
    clear &= (inner[:, 1] > v0 + 0.6 * SPACING) & (inner[:, 1] < v1 - 0.6 * SPACING)
    pts = np.vstack([edge] + openings + [inner[clear]])
    flat_tris = delaunay(pts)
    cen = pts[flat_tris].mean(1)
    in_hole = np.min([h.distance(cen, mid) - h.lip for h in holes], 0) < 0
    flat_tris = flat_tris[~in_hole]

    # Every opening's and the edge's sides must be in the triangulation.
    have = {(min(a, b), max(a, b)) for t in flat_tris for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
    start, missing = len(edge), 0
    rings = []
    for o in openings:
        idx = np.arange(start, start + len(o))
        rings.append(idx)
        missing += sum((min(a, b), max(a, b)) not in have for a, b in zip(idx, np.roll(idx, -1)))
        start += len(o)
    e = np.arange(len(edge))
    missing += sum((min(a, b), max(a, b)) not in have for a, b in zip(e, np.roll(e, -1)))
    if missing:
        raise SystemExit(f"{name}: {missing} outline sides missing from the plate's triangulation")

    # Heights: a smooth fit of the pad, turning into the old surface over
    # EDGE_BLEND at the plate's edge, where it meets the shell it was cut from.
    gone_flat = gone_uv.reshape(-1, 2)
    gone_flat_r = gone_r.ravel()
    gd = np.min([h.distance(gone_flat, mid) - h.lip for h in holes], 0)
    if wall is not None:
        fit = lambda q: wall(q[:, 1])  # noqa: E731
    else:
        pad = (gd > NEAR) & (gone_flat_r > np.median(gone_flat_r) - 0.0015)  # not down one of STEM's holes
        fit = quadratic_fit(gone_flat[pad], gone_flat_r[pad])
    if recess is not None:
        base = fit
        fit = lambda q: base(q) - recess.depth_at(q, mid)  # noqa: E731
    old = surface_under(pts, gone_uv, gone_r)
    old = np.where(np.isnan(old), fit(pts), old)
    to_edge = np.minimum.reduce([pts[:, 0] - u0, u1 - pts[:, 0], pts[:, 1] - v0, v1 - pts[:, 1]])
    blend = smoothstep(1 - to_edge / EDGE_BLEND)
    radius = fit(pts) * (1 - blend) + old * blend

    # The plate and each hole's lip, for the shell; its tube and back, dark.
    all_p = [place(pts, radius, mid)]
    count = len(pts)
    shell = [flat_tris]
    darks, parts = [], []
    for h, ring in zip(holes, rings):
        prev = ring
        for k in range(1, LIP_STEPS + 1):
            th = np.pi / 2 * k / LIP_STEPS
            q = h.outline(h.lip * (1 - np.sin(th)), mid)
            idx = np.arange(count, count + len(q))
            all_p.append(place(q, fit(q) - h.lip * (1 - np.cos(th)), mid))
            shell.append(np.array(strip(prev, idx)))
            prev = idx
            count += len(q)
        cavity, fittings = insides(h, fit, mid)
        darks += cavity
        parts += fittings
    all_p = np.vstack(all_p)
    shell = np.vstack(shell)
    nrm = vertex_normals(all_p, shell)

    first = len(mesh.pos)
    for p, nn in zip(all_p, nrm):
        mesh.add(p, nn, plain_uv)
    kept = [t for t, ins in zip(mesh.tris, inside) if not ins]
    mesh.tris = kept + [tuple(int(x) + first for x in t) for t in shell]
    side_of = [False] * len(kept) + [True] * len(shell)
    worst = stitch_stretch(mesh, side_of, lo, hi, band, name)
    print(f"{name}: plate of {len(shell)} triangles round {len(holes)} holes; seams moved up to {worst:.5f}")
    return darks, parts

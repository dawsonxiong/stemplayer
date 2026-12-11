"""Graft the side detail of STEM's own model onto app/assets/stemplayer.glb.

STEM's model of the device (stem1.mesh in Stem Desktop, converted to
docs/research/models/stem1.glb) has its side moulded properly: pads with
raised, rounded rims, sculpted + and − glyphs, a grille of deep holes and
deep port openings. This model had the same parts in the same places
(scripts/model/side-layout.py put them in STEM's order) as thin outlines,
shallow holes and engraved glyphs.

Rotated 45° about the axis and moved up so the equators meet, STEM's parts
land on this model's. Two stretches of this model's side are cut out and
replaced with STEM's surface:

- from -12° to 166°: the next/prev, volume and power pads and the grille;
- from 198° to 254°: the port pad (headphone jack and USB-C);

each from 0.2 below the equator to 0.2 above it, all plain wall at the edges.

STEM's surface is slightly lumpy, like a cleaned-up scan (about ±0.004), and
not quite round. So its relief is measured against its own wall (a smooth
fit to the plain wall round each stretch) and set into this model's wall,
which is round to within 0.001: inside each part's outline at full depth,
fading to nothing just outside it, so the plain wall in between is this
model's own. Normals come from the new surface. The seams are stitched as in
side-layout.py.

Relief shallower than 0.015 is smoothed a little, which takes out the scan's
ragged edges round the pads without blurring the holes. The inside of each
hole (STEM's "port" part) becomes a new dark primitive, Port. The parts the old shallow
holes had behind them would cut through the new deep ones, so they are
dropped from the mesh: the speaker cloth and the USB-C connector (Black
metal, Gold), whose shape doesn't fit STEM's opening.

Usage: python3 -I scripts/model/stem-side.py IN.glb STEM.glb OUT.glb
IN is the model from before the change: git show af18721:app/assets/stemplayer.glb
STEM is docs/research/models/stem1.glb
"""

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from glb import GLB  # noqa: E402
from meshcut import Mesh, angle, boundary_edges, cut_stretch, stitch_stretch, wrap  # noqa: E402

# STEM's port pad is an insert in a recess, with a narrow gap about 0.08 deep
# all round it that reads as a ragged, folded edge. Outside the two holes
# (centre angle, height, half sizes, superellipse power) nothing on the pad
# sinks past its floor.
PORT_HOLES = [(215.5, 0.01, 6.0, 0.10, 2), (232.5, 0.01, 10.0, 0.10, 4)]
PORT_PAD_DEPTH = 0.006
# How far the middle point of a slit may sit off the edge across from it.
SLIT_WIDTH = 0.002
# The app bumps the shell with its colour map, which is plain but for the
# underside's printed text. Every new point takes one plain spot of it: UVs
# borrowed from nearby points made triangles that spanned the text, which
# showed as fine dark lines.
PLAIN_UV = (0.25, 0.25)
# This model's equator, and STEM's, in model space.
EQUATOR = 0.157
STEM_EQUATOR = 0.003
# STEM's model turned by this much about the axis puts its grooves on this
# model's, and its side parts on this model's.
STEM_TURN = -45.0
BAND = (EQUATOR - 0.2, EQUATOR + 0.2)
STRETCHES = {"buttons and grille": (-12.0, 166.0), "ports": (198.0, 254.0)}
# Each part's outline on the side, as (from°, to°, half-height about the
# equator), taken from STEM's relief. Its relief is kept inside, fading out
# over FADE beyond.
OUTLINES = [
    (-9.0, 29.0, 0.10),  # next/prev
    (35.0, 77.0, 0.10),  # volume
    (80.0, 102.0, 0.10),  # power
    (114.0, 158.0, 0.145),  # grille
    (204.0, 250.0, 0.16),  # ports
]
FADE = 0.025
# Relief shallower than this is smoothed a little, which takes out the
# scan's ragged edges without blurring the holes.
SMOOTH_BELOW = 0.015
SMOOTH_STEPS = 6


def ease(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3 - 2 * t)


def outline_weight(deg, h):
    """1 inside a part's outline, 0 a FADE beyond it (arc length on a unit rim)."""
    w = np.zeros_like(deg)
    for lo, hi, half in OUTLINES:
        mid = (lo + hi) / 2
        da = np.maximum(np.abs(wrap(deg - mid)) - (hi - lo) / 2, 0) * np.pi / 180
        dh = np.maximum(np.abs(h) - half, 0)
        w = np.maximum(w, 1 - ease(np.hypot(da, dh) / FADE))
    return w


def wall_fit(deg, h, r, mid, degree=(4, 6)):
    """A smooth wall, r(angle, height), fitted to points on plain wall."""
    a = wrap(deg - mid) / 90

    def terms(a, h):
        return np.stack([a**i * h**j for i in range(degree[0] + 1) for j in range(degree[1] + 1)], 1)

    coef = np.linalg.lstsq(terms(a, h), r, rcond=None)[0]
    return lambda deg, h: terms(wrap(deg - mid) / 90, h) @ coef


def insert_gap(deg, h, relief):
    """Points down the gap round STEM's port insert: on the port pad, sunk past
    its floor, and outside both holes (a circle and a stadium, by superellipse)."""
    lo, hi, half = OUTLINES[-1]
    on_pad = (np.abs(wrap(deg - (lo + hi) / 2)) <= (hi - lo) / 2) & (np.abs(h) <= half)
    in_hole = np.zeros_like(on_pad)
    for mid, height, da, dh, power in PORT_HOLES:
        in_hole |= (np.abs(wrap(deg - mid)) / da) ** power + (np.abs(h - height) / dh) ** power <= 1
    return on_pad & ~in_hole & (relief > PORT_PAD_DEPTH)


def smooth_shallow(relief, tris):
    """Average each shallow point's relief with its neighbours', a few times."""
    edges = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    edges = np.concatenate([edges, edges[:, ::-1]])
    count = np.bincount(edges[:, 0], minlength=len(relief)).astype(float)
    out = relief.copy()
    shallow = (np.abs(relief) < SMOOTH_BELOW) & (count > 0)
    for _ in range(SMOOTH_STEPS):
        total = np.bincount(edges[:, 0], weights=out[edges[:, 1]], minlength=len(relief))
        avg = total / np.maximum(count, 1)
        out[shallow] = 0.5 * out[shallow] + 0.5 * avg[shallow]
    return out


def vertex_normals(pos, tris):
    n = np.zeros_like(pos)
    fn = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
    for k in range(3):
        np.add.at(n, tris[:, k], fn)
    return n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)


def close_slits(mesh, port_tris):
    """Close the slits STEM's port insert leaves where it meets its recess: two
    open edges a-b, b-c in a row on the outside, with b about on the line a-c.
    A triangle a, c, b lies over each. Returns how many it closed."""
    pos = mesh.pos + [tuple(p) for sp_new, _ in port_tris for p in sp_new]
    tris = list(mesh.tris)
    offset = len(mesh.pos)
    for sp_new, t in port_tris:
        tris += [tuple(x + offset) for x in t]
        offset += len(sp_new)
    key = {}
    ids = [key.setdefault(tuple(np.round(p, 7)), len(key)) for p in pos]
    count = {}
    for tri in tris:
        for k in range(3):
            e = (ids[tri[k]], ids[tri[(k + 1) % 3]])
            count[min(e), max(e)] = count.get((min(e), max(e)), 0) + 1
    after = {}
    for tri in mesh.tris:
        for k in range(3):
            a, b = tri[k], tri[(k + 1) % 3]
            if count[min(ids[a], ids[b]), max(ids[a], ids[b])] == 1:
                m = (np.array(pos[a]) + np.array(pos[b])) / 2
                if np.hypot(m[0], m[2]) > 0.8 and abs(m[1] - EQUATOR) < BAND[1] - EQUATOR:
                    after[ids[a]] = (a, b)
    closed = 0
    for a, b in list(after.values()):
        if ids[b] not in after:
            continue
        c = after[ids[b]][1]
        pa, pb, pc = (np.array(pos[i]) for i in (a, b, c))
        along = np.clip(np.dot(pb - pa, pc - pa) / np.dot(pc - pa, pc - pa), 0, 1)
        if np.linalg.norm(pa + along * (pc - pa) - pb) > SLIT_WIDTH:
            continue
        mesh.tris.append((a, c, b))
        closed += 1
    return closed


def gaps(tris, pos):
    """Open edges on the outside of the replaced stretches, with coincident
    points as one: (those along the seams, those off the port pad). The port
    pad has some where the gap's folds were dropped, under the layers kept."""
    key_of = {}
    ids = [key_of.setdefault(tuple(np.round(p, 7)), len(key_of)) for p in pos]
    first = {}
    for k, v in enumerate(ids):
        first.setdefault(v, k)
    count = {}
    for a, b, c in tris:
        for i, j in ((ids[a], ids[b]), (ids[b], ids[c]), (ids[c], ids[a])):
            if i != j:
                key = (min(i, j), max(i, j))
                count[key] = count.get(key, 0) + 1
    seams = everywhere = 0
    for (i, j), c in count.items():
        if c != 1:
            continue
        m = (np.array(pos[first[i]]) + np.array(pos[first[j]])) / 2
        d, y = angle(m[None])[0], m[1]
        if np.hypot(m[0], m[2]) < 0.8:
            continue
        for lo, hi in STRETCHES.values():
            mid, half = (lo + hi) / 2, (hi - lo) / 2
            inside = abs(wrap(d - mid)) <= half + 1e-3 and BAND[0] - 1e-5 <= y <= BAND[1] + 1e-5
            on_h = min(abs(y - BAND[0]), abs(y - BAND[1])) < 1e-5
            on_v = min(abs(wrap(d - lo)), abs(wrap(d - hi))) < 1e-3
            plo, phi, phalf = OUTLINES[-1]
            on_pad = abs(wrap(d - (plo + phi) / 2)) <= (phi - plo) / 2 and abs(y - EQUATOR) <= phalf
            everywhere += inside and not on_pad
            seams += inside and (on_h or on_v)
    return seams, everywhere


def polar(p):
    return np.hypot(p[:, 0], p[:, 2]), angle(p), p[:, 1]


def from_polar(r, deg, y):
    a = np.radians(deg)
    return np.stack([r * np.sin(a), y, r * np.cos(a)], 1)


def main(src, stem_src, dst):
    g = GLB.read(src)
    acc = g.gltf["accessors"]
    meshdef = g.gltf["meshes"][0]
    prims = {g.gltf["materials"][p["material"]]["name"]: p for p in meshdef["primitives"]}
    body = prims["Stemplayer"]
    pos_i, nrm_i, uv_i = (body["attributes"][k] for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    mesh = Mesh(g.accessor(pos_i), g.accessor(nrm_i), g.accessor(uv_i), g.accessor(body["indices"]).reshape(-1, 3))
    open_before = boundary_edges(mesh.tris, mesh.pos)

    # This model's wall is round: its radius at each height.
    P0 = np.array(mesh.pos)
    r0, d0, y0 = polar(P0)
    plain0 = (outline_weight(d0, y0 - EQUATOR) == 0) & (r0 > 0.8) & (np.abs(y0 - EQUATOR) < 0.25)
    our_wall = np.polynomial.Polynomial.fit(y0[plain0], r0[plain0], 10)

    # STEM's model, turned and moved onto this one.
    s = GLB.read(stem_src)
    centre = next(n for n in s.gltf["nodes"] if n.get("name") == "centre")["translation"]
    sprims = {s.gltf["materials"][p["material"]]["name"]: p for p in s.gltf["meshes"][0]["primitives"]}
    SP = s.accessor(sprims["body"]["attributes"]["POSITION"]).astype(np.float64)
    SP = SP - [centre[0], 0, centre[2]]
    sr, sd, sy = polar(SP)
    sd = wrap(sd + STEM_TURN)
    sy = sy - STEM_EQUATOR + EQUATOR
    SP = from_polar(sr, sd, sy)
    s_body = s.accessor(sprims["body"]["indices"]).reshape(-1, 3)
    s_port = s.accessor(sprims["port"]["indices"]).reshape(-1, 3)

    # STEM's mesh stores many points twice (inside its shell, and where the
    # holes' insides meet it). Welded, every copy moves together.
    key = {}
    weld = np.array([key.setdefault(tuple(np.round(p, 6)), i) for i, p in enumerate(SP)])
    s_body, s_port = weld[s_body], weld[s_port]

    port_tris = []
    for name, (lo, hi) in STRETCHES.items():
        mid = (lo + hi) / 2
        inside = cut_stretch(mesh, lo, hi, BAND, margin=15)
        
        # STEM's surface over the same stretch, cut along the same lines.
        stem = Mesh(SP, np.zeros_like(SP), np.zeros((len(SP), 2)), s_body)
        keep = cut_stretch(stem, lo, hi, BAND, margin=15)
        piece = np.array(stem.tris)[keep]
        sp = np.array(stem.pos)
        r, d, y = polar(sp)
        h = y - EQUATOR
        w = outline_weight(d, h)
        near = (np.abs(wrap(d - mid)) < (hi - lo) / 2 + 10) & (np.abs(h) < 0.25) & (r > 0.75)
        their_wall = wall_fit(d[near & (w == 0)], h[near & (w == 0)], r[near & (w == 0)], mid)
        relief = their_wall(d, h) - r  # how far in from STEM's wall
        gap = insert_gap(d, h, relief)
        relief = np.where(gap, PORT_PAD_DEPTH, relief)
        relief = smooth_shallow(relief, piece)
        r_new = our_wall(y) - relief * w
        sp_new = from_polar(r_new, d, y)
        # Flattened, the gap's walls fold back over the pad: drop the layer
        # that now faces in, which the app would show as a hole.
        tn = np.cross(sp_new[piece[:, 1]] - sp_new[piece[:, 0]], sp_new[piece[:, 2]] - sp_new[piece[:, 0]])
        out = sp_new[piece].mean(1) * [1, 0, 1]
        folded = gap[piece].any(1) & ((tn * out).sum(1) < 0)
        piece = piece[~folded]

        # Holes' insides that belong to this stretch.
        pc = sp_new[s_port].mean(1)
        mine = (np.abs(wrap(angle(pc) - mid)) < (hi - lo) / 2) & (np.abs(pc[:, 1] - EQUATOR) < 0.2)
        # Not the bits of STEM's port part that sit in the gap round its insert.
        pcd, pch = angle(pc), pc[:, 1] - EQUATOR
        mine &= ~insert_gap(pcd, pch, np.full(len(pc), np.inf))
        port_tris.append((sp_new, s_port[mine]))

        pv = np.unique(piece)
        nrm = vertex_normals(sp_new, piece)
        new_index = {}
        for v in pv:
            new_index[v] = mesh.add(sp_new[v], nrm[v], PLAIN_UV)
        mesh.tris = [t for t, ins in zip(mesh.tris, inside) if not ins] + [
            tuple(new_index[v] for v in t) for t in piece
        ]
        side_of = [False] * (len(mesh.tris) - len(piece)) + [True] * len(piece)
        worst = stitch_stretch(mesh, side_of, lo, hi, BAND, name)
        print(
            f"{name}: {int(inside.sum())} triangles replaced by STEM's {len(piece)}, "
            f"{int(mine.sum())} inside holes; seams moved up to {worst:.5f}"
        )

    # The shell alone now has open edges where it meets the holes' insides,
    # and STEM's mesh has a few edges shared by three triangles, so the
    # shell's own counts change. With the insides, the outside must be closed
    # but on the port pad, where the gap's folds were dropped.
    slits = close_slits(mesh, port_tris)
    allpos = mesh.pos + [tuple(p) for sp_new, _ in port_tris for p in sp_new]
    offset, alltris = len(mesh.pos), list(mesh.tris)
    for sp_new, tris in port_tris:
        alltris += [tuple(t + offset) for t in tris]
        offset += len(sp_new)
    cracks, outside = gaps(alltris, allpos)
    open_after = boundary_edges(mesh.tris, mesh.pos)
    print(f"open edges {open_before[0]} -> {open_after[0]}, non-manifold {open_before[1]} -> {open_after[1]}")
    print(f"open edges on the outside, off the port pad: {outside}, along the seams: {cracks}; slits closed: {slits}")
    if cracks or outside:
        raise SystemExit("the graft left gaps in the shell")

    faces = np.array(mesh.tris)
    pos, nrm, uv = np.array(mesh.pos), np.array(mesh.nrm), np.array(mesh.uv)
    keep_v = np.unique(faces)
    remap = np.full(len(pos), -1)
    remap[keep_v] = np.arange(len(keep_v))
    faces, pos, nrm, uv = remap[faces], pos[keep_v], nrm[keep_v], uv[keep_v]
    if len(pos) > 65535:
        raise SystemExit("too many vertices for 16-bit indices")

    # The holes' insides, as one primitive.
    pp, pt = [], []
    base = 0
    for sp_new, tris in port_tris:
        vs = np.unique(tris)
        m = np.full(len(sp_new), -1)
        m[vs] = np.arange(len(vs)) + base
        pp.append(sp_new[vs])
        pt.append(m[tris])
        base += len(vs)
    port_pos = np.concatenate(pp)
    port_tris = np.concatenate(pt)
    port_nrm = vertex_normals(port_pos, port_tris)

    views = [g.view_bytes(i) for i in range(len(g.gltf["bufferViews"]))]
    inter = np.zeros(len(pos), dtype=[("p", "<f4", 3), ("n", "<f4", 3), ("t", "<f4", 2)])
    inter["p"], inter["n"], inter["t"] = pos, nrm, uv
    for i in (pos_i, nrm_i, uv_i):
        acc[i]["count"] = len(pos)
    acc[pos_i]["min"], acc[pos_i]["max"] = pos.min(0).tolist(), pos.max(0).tolist()
    views[acc[pos_i]["bufferView"]] = inter.tobytes()
    iv = acc[body["indices"]]["bufferView"]
    old_view = views[iv]
    packed = bytearray()
    for i, a in enumerate(acc):
        if a.get("bufferView") != iv:
            continue
        size = a["count"] * {5121: 1, 5123: 2, 5125: 4}[a["componentType"]]
        start = a.get("byteOffset", 0)
        packed += b"\0" * (-len(packed) % 4)
        if i == body["indices"]:
            data = faces.astype("<u2").tobytes()
            a.update(count=faces.size, componentType=5123)
        else:
            data = old_view[start : start + size]
        a["byteOffset"] = len(packed)
        packed += data
    views[iv] = bytes(packed)

    # The Port primitive: new views, accessors and a dark matte material.
    pv = np.zeros(len(port_pos), dtype=[("p", "<f4", 3), ("n", "<f4", 3)])
    pv["p"], pv["n"] = port_pos, port_nrm
    bv = g.gltf["bufferViews"]
    bv.append({"buffer": 0, "byteStride": 24, "target": 34962})
    views.append(pv.tobytes())
    bv.append({"buffer": 0, "target": 34963})
    views.append(port_tris.astype("<u2").tobytes())
    n_acc = len(acc)
    acc += [
        {
            "bufferView": len(bv) - 2,
            "componentType": 5126,
            "count": len(port_pos),
            "type": "VEC3",
            "min": port_pos.min(0).tolist(),
            "max": port_pos.max(0).tolist(),
        },
        {"bufferView": len(bv) - 2, "byteOffset": 12, "componentType": 5126, "count": len(port_pos), "type": "VEC3"},
        {"bufferView": len(bv) - 1, "componentType": 5123, "count": port_tris.size, "type": "SCALAR"},
    ]
    g.gltf["materials"].append(
        {
            "name": "Port",
            "doubleSided": True,
            "pbrMetallicRoughness": {"baseColorFactor": [0.02, 0.02, 0.02, 1], "metallicFactor": 0, "roughnessFactor": 0.8},
        }
    )
    dropped = [prims[n] for n in ("Speaker mesh", "Black metal", "Gold")]
    meshdef["primitives"] = [p for p in meshdef["primitives"] if not any(p is d for d in dropped)] + [
        {"attributes": {"POSITION": n_acc, "NORMAL": n_acc + 1}, "indices": n_acc + 2, "material": len(g.gltf["materials"]) - 1}
    ]
    g.write(dst, views)
    print(f"wrote {dst}: shell {len(pos)} vertices, {len(faces)} triangles; port {len(port_tris)} triangles")


if __name__ == "__main__":
    main(*sys.argv[1:4])

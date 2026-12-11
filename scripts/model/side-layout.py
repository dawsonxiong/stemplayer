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
from meshcut import Mesh, boundary_edges, cut_stretch, stitch_stretch  # noqa: E402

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


def mirror_matrix(deg):
    """Reflection of (x, y, z) across the vertical plane through the axis at deg."""
    c = np.radians(deg)
    d = np.array([np.sin(c), 0.0, np.cos(c)])
    m = 2 * np.outer(d, d) - np.eye(3)
    m[1] = [0, 1, 0]
    m[:, 1] = [0, 1, 0]
    return m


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
        inside = cut_stretch(mesh, lo, hi, BAND)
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
        worst = stitch_stretch(mesh, side_of, lo, hi, BAND, name)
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

"""Convert Stem Desktop's device models (models/*.mesh) to GLB.

Stem Desktop draws the Stem Player (stem1.mesh) and Stem 2 (stem2.mesh) with
its own WebGL code from a small binary format, "SM3D":

    char[4]  "SM3D"
    u32      version (1)
    u32      header length n
    n bytes  JSON header: kind, verts, tris, sizeUnits, parts, anchors
    pad to 4
    i16[verts*3]  positions, normalised to -1..1 (z is up)
    pad to 4
    i8[verts*4]   normal xyz normalised to -1..1; w is the part's material
    u32[tris*3]   triangle indices

`parts` are runs of triangles with one material each: 0 body, 1 grille,
2 button, 3 glyph, 4 port. `anchors` are named points on the device (LEDs,
buttons, ports), each with a position `p`, an outward normal `n` and a
radius `r`.

The GLB has one primitive per part, coloured as Stem Desktop colours them,
and one empty node per anchor, named after it, with its normal and radius in
the node's extras. Axes become glTF's: y up, so SM3D's (x, y, z) is written
as (x, z, -y). Units are SM3D's, about 2 across.

Usage: python3 -I scripts/model/sm3d-to-glb.py IN.mesh OUT.glb
"""

import json
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from glb import GLB  # noqa: E402

PART_NAMES = {0: "body", 1: "grille", 2: "button", 3: "glyph", 4: "port"}
# Stem Desktop's default skin colours, and how it shades each part from them.
SKIN = {"stem1": "#B9937F", "stem2": "#C9C2A9"}
PART_SHADE = {0: 1.0, 1: 0.78, 2: 0.96, 3: 0.22, 4: 0.3}


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def read_sm3d(path):
    b = Path(path).read_bytes()
    magic, version, n = struct.unpack_from("<4sII", b, 0)
    if magic != b"SM3D" or version != 1:
        raise ValueError(f"{path}: not an SM3D v1 file")
    head = json.loads(b[12 : 12 + n])
    o = 12 + ((n + 3) & ~3)
    v, t = head["verts"], head["tris"]
    pos = np.frombuffer(b, np.int16, v * 3, o).reshape(-1, 3) / 32767.0
    o = (o + v * 6 + 3) & ~3
    nrm = np.frombuffer(b, np.int8, v * 4, o).reshape(-1, 4)
    o += v * 4
    idx = np.frombuffer(b, np.uint32, t * 3, o).reshape(-1, 3)
    if o + t * 12 > len(b):
        raise ValueError(f"{path}: file is short")
    return head, pos, nrm, idx


def to_y_up(a):
    a = np.asarray(a, np.float64)
    return np.stack([a[..., 0], a[..., 2], -a[..., 1]], -1)


def main(src, dst):
    head, pos, nrm, idx = read_sm3d(src)
    p = to_y_up(pos).astype("<f4")
    n = to_y_up(np.clip(nrm[:, :3] / 127.0, -1, 1))
    n = (n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)).astype("<f4")

    skin = SKIN.get(head["kind"], "#B9937F")
    rgb = [srgb_to_linear(int(skin[i : i + 2], 16) / 255) for i in (1, 3, 5)]

    gltf = {
        "asset": {"version": "2.0", "generator": "stemplayer scripts/model/sm3d-to-glb.py"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": head["kind"], "mesh": 0, "children": []}],
        "meshes": [{"name": head["kind"], "primitives": []}],
        "materials": [],
        "accessors": [],
        "bufferViews": [],
        "buffers": [],
    }
    views = [p.tobytes(), n.tobytes()]
    gltf["bufferViews"] += [{"buffer": 0, "target": 34962}, {"buffer": 0, "target": 34962}]
    gltf["accessors"] += [
        {"bufferView": 0, "componentType": 5126, "count": len(p), "type": "VEC3",
         "min": p.min(0).tolist(), "max": p.max(0).tolist()},
        {"bufferView": 1, "componentType": 5126, "count": len(n), "type": "VEC3"},
    ]
    for part in head["parts"]:
        m = part["material"]
        shade = PART_SHADE.get(m, 1.0)
        gltf["materials"].append({
            "name": PART_NAMES.get(m, f"material{m}"),
            "pbrMetallicRoughness": {
                "baseColorFactor": [c * shade for c in rgb] + [1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 0.6,
            },
        })
        tri = idx[part["start"] : part["start"] + part["count"]]
        views.append(tri.astype("<u4").tobytes())
        gltf["bufferViews"].append({"buffer": 0, "target": 34963})
        gltf["accessors"].append({"bufferView": len(views) - 1, "componentType": 5125,
                                  "count": tri.size, "type": "SCALAR"})
        gltf["meshes"][0]["primitives"].append({
            "attributes": {"POSITION": 0, "NORMAL": 1},
            "indices": len(gltf["accessors"]) - 1,
            "material": len(gltf["materials"]) - 1,
        })
    for a in head["anchors"]:
        gltf["nodes"][0]["children"].append(len(gltf["nodes"]))
        gltf["nodes"].append({
            "name": a["name"],
            "translation": to_y_up(a["p"]).tolist(),
            "extras": {"normal": to_y_up(a["n"]).tolist(), "radius": a["r"]},
        })
    gltf["nodes"][0]["extras"] = {"sizeUnits": head["sizeUnits"], "source": Path(src).name}

    g = GLB(gltf, b"")
    g.write(dst, views)
    print(f"{dst}: {head['kind']}, {head['verts']} vertices, {head['tris']} triangles, "
          f"{len(head['parts'])} parts, {len(head['anchors'])} anchors")


if __name__ == "__main__":
    main(*sys.argv[1:3])

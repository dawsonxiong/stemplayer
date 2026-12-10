"""Minimal GLB reader/writer for the device model scripts (numpy only)."""

import json
import struct

import numpy as np

_COMP = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


class GLB:
    def __init__(self, gltf: dict, bin_: bytes):
        self.gltf = gltf
        self.bin = bin_

    @classmethod
    def read(cls, path: str) -> "GLB":
        data = open(path, "rb").read()
        magic, version, _ = struct.unpack_from("<4sII", data, 0)
        if magic != b"glTF" or version != 2:
            raise ValueError(f"{path}: not a glTF 2 binary")
        jlen, jtype = struct.unpack_from("<I4s", data, 12)
        gltf = json.loads(data[20 : 20 + jlen])
        blen, btype = struct.unpack_from("<I4s", data, 20 + jlen)
        if jtype != b"JSON" or btype != b"BIN\0":
            raise ValueError(f"{path}: unexpected chunks")
        return cls(gltf, data[28 + jlen : 28 + jlen + blen])

    def view_bytes(self, index: int) -> bytes:
        v = self.gltf["bufferViews"][index]
        start = v.get("byteOffset", 0)
        return self.bin[start : start + v["byteLength"]]

    def accessor(self, index: int) -> np.ndarray:
        a = self.gltf["accessors"][index]
        v = self.gltf["bufferViews"][a["bufferView"]]
        dtype = np.dtype(_COMP[a["componentType"]])
        k = _WIDTH[a["type"]]
        stride = v.get("byteStride") or dtype.itemsize * k
        start = v.get("byteOffset", 0) + a.get("byteOffset", 0)
        raw = np.frombuffer(self.bin, np.uint8, stride * (a["count"] - 1) + dtype.itemsize * k, start)
        rows = np.lib.stride_tricks.as_strided(raw, (a["count"], dtype.itemsize * k), (stride, 1))
        out = np.ascontiguousarray(rows).view(dtype).reshape(a["count"], k)
        return out if k > 1 else out[:, 0]

    def write(self, path: str, views: list[bytes]) -> None:
        """Write with the given bytes for every bufferView, in order."""
        chunks = bytearray()
        for i, b in enumerate(views):
            while len(chunks) % 4:
                chunks.append(0)
            self.gltf["bufferViews"][i]["byteOffset"] = len(chunks)
            self.gltf["bufferViews"][i]["byteLength"] = len(b)
            chunks += b
        while len(chunks) % 4:
            chunks.append(0)
        self.gltf["buffers"] = [{"byteLength": len(chunks)}]
        j = json.dumps(self.gltf, separators=(",", ":")).encode()
        j += b" " * (-len(j) % 4)
        total = 12 + 8 + len(j) + 8 + len(chunks)
        with open(path, "wb") as f:
            f.write(struct.pack("<4sII", b"glTF", 2, total))
            f.write(struct.pack("<I4s", len(j), b"JSON") + j)
            f.write(struct.pack("<I4s", len(chunks), b"BIN\0") + bytes(chunks))

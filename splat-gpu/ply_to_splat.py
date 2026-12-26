#!/usr/bin/env python3
"""3DGS `.ply`(3D Gaussian Splatting 표준 PLY) → antimatter15 `.splat` 변환기.

- 외부 의존성 없이 numpy 만으로 동작한다 (plyfile 불필요 — 최소 PLY 파서 내장).
- `.splat` 레코드는 가우시안 1개당 정확히 32바이트:
    position  float32[3]  (12B, little-endian)
    scale     float32[3]  (12B, little-endian — 학습 PLY의 log-scale 를 exp 한 값)
    color     uint8[4]    (RGB + A, 0..255 — SH DC 항을 0..1 색으로 바꾼 값, A=opacity)
    rotation  uint8[4]    (w,x,y,z 쿼터니언을 정규화 후 (q*128+128) 로 양자화)
- 정렬 기준은 antimatter15 공식 변환기와 동일하게
  importance = exp(scale_0+scale_1+scale_2) / (1+exp(-opacity)) 내림차순.

사용:
    python3 ply_to_splat.py room.ply -o room.splat
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any

import numpy as np

SPLAT_BYTES_PER_SPLAT = 32
SH_C0 = 0.28209479177387814

# 3DGS PLY 에 반드시 있어야 하는 vertex 속성
REQUIRED_PROPERTIES = (
    "x", "y", "z",
    "f_dc_0", "f_dc_1", "f_dc_2",
    "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
)

# PLY 스칼라 타입 → numpy base dtype (엔디언은 나중에 붙인다)
_PLY_SCALAR_TYPES = {
    "char": "i1", "int8": "i1",
    "uchar": "u1", "uint8": "u1",
    "short": "i2", "int16": "i2",
    "ushort": "u2", "uint16": "u2",
    "int": "i4", "int32": "i4",
    "uint": "u4", "uint32": "u4",
    "float": "f4", "float32": "f4",
    "double": "f8", "float64": "f8",
}

# .splat 레코드 레이아웃 (32 bytes)
SPLAT_DTYPE = np.dtype([
    ("position", "<f4", (3,)),
    ("scale", "<f4", (3,)),
    ("color", "u1", (4,)),
    ("rotation", "u1", (4,)),
])
assert SPLAT_DTYPE.itemsize == SPLAT_BYTES_PER_SPLAT


class PlyParseError(ValueError):
    """PLY 헤더/본문을 해석할 수 없을 때."""


def _sigmoid(x: np.ndarray) -> np.ndarray:
    """오버플로 없는 sigmoid (float64)."""
    x = np.asarray(x, dtype=np.float64)
    out = np.empty_like(x)
    pos = x >= 0
    out[pos] = 1.0 / (1.0 + np.exp(-x[pos]))
    ex = np.exp(x[~pos])
    out[~pos] = ex / (1.0 + ex)
    return out


def _parse_header(data: bytes) -> tuple[str, list[dict[str, Any]], int]:
    """PLY 헤더를 파싱해 (format, elements, body_offset) 반환."""
    if not data.startswith(b"ply"):
        raise PlyParseError("PLY 파일이 아닙니다 (매직 바이트 'ply' 없음)")
    end = data.find(b"end_header")
    if end < 0:
        raise PlyParseError("헤더에 end_header 가 없습니다")
    nl = data.find(b"\n", end)
    body_offset = len(data) if nl < 0 else nl + 1
    header_text = data[:body_offset].decode("ascii", errors="replace")
    lines = header_text.splitlines()

    fmt: str | None = None
    elements: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for raw in lines[1:]:
        parts = raw.strip().split()
        if not parts:
            continue
        key = parts[0]
        if key == "format":
            fmt = parts[1] if len(parts) > 1 else None
        elif key == "element":
            if len(parts) < 3:
                raise PlyParseError(f"element 줄이 잘못됐습니다: {raw!r}")
            cur = {"name": parts[1], "count": int(parts[2]), "properties": []}
            elements.append(cur)
        elif key == "property":
            if cur is None:
                raise PlyParseError("element 선언 전에 property 가 나왔습니다")
            if len(parts) >= 5 and parts[1] == "list":
                cur["properties"].append({"name": parts[4], "type": "list",
                                          "count_type": parts[2], "item_type": parts[3]})
            elif len(parts) >= 3:
                cur["properties"].append({"name": parts[2], "type": parts[1]})
            else:
                raise PlyParseError(f"property 줄이 잘못됐습니다: {raw!r}")
        elif key in ("comment", "obj_info", "end_header"):
            continue
        # 그 밖의 알 수 없는 헤더 줄은 무시
    if fmt is None:
        raise PlyParseError("헤더에 format 이 없습니다")
    if fmt not in ("ascii", "binary_little_endian", "binary_big_endian"):
        raise PlyParseError(f"지원하지 않는 PLY format: {fmt!r}")
    if not elements:
        raise PlyParseError("헤더에 element 가 없습니다")
    return fmt, elements, body_offset


def _element_dtype(props: list[dict[str, Any]], byteorder: str) -> np.dtype:
    fields = []
    for p in props:
        if "count_type" in p:
            raise PlyParseError(f"vertex 의 list 속성({p['name']})은 지원하지 않습니다")
        base = _PLY_SCALAR_TYPES.get(p["type"])
        if base is None:
            raise PlyParseError(f"지원하지 않는 PLY 속성 타입: {p['type']!r} ({p['name']})")
        fields.append((p["name"], np.dtype(base).newbyteorder(byteorder)))
    return np.dtype(fields)


def read_ply_vertices(source: str | Path | bytes | bytearray | memoryview) -> dict[str, np.ndarray]:
    """3DGS PLY 의 vertex 속성을 {이름: 1D numpy 배열} 로 읽는다.

    - binary_little_endian / binary_big_endian / ascii 지원
    - 첫 element 가 `vertex` 여야 한다 (gsplat·nerfstudio·원본 3DGS 출력은 모두 이 형태).
      뒤따르는 다른 element 는 무시한다.
    """
    if isinstance(source, (bytes, bytearray, memoryview)):
        data = bytes(source)
    else:
        data = Path(source).read_bytes()

    fmt, elements, offset = _parse_header(data)
    if elements[0]["name"] != "vertex":
        raise PlyParseError(
            f"첫 element 가 vertex 가 아닙니다: {elements[0]['name']!r}"
        )
    vertex = elements[0]
    count = int(vertex["count"])
    props = vertex["properties"]
    if not props:
        raise PlyParseError("vertex element 에 속성이 없습니다")

    if fmt == "ascii":
        body = data[offset:].decode("ascii", errors="replace")
        if count == 0:
            return {p["name"]: np.zeros(0, dtype=np.float64) for p in props}
        # list 속성이 있으면 열 수가 줄마다 달라질 수 있어 지원하지 않음(위에서 이미 막음)
        rows = []
        for line in body.splitlines():
            line = line.strip()
            if not line:
                continue
            rows.append(line.split())
            if len(rows) >= count:
                break
        if len(rows) < count:
            raise PlyParseError(
                f"ASCII 본문 줄 수({len(rows)})가 헤더의 vertex 개수({count})보다 적습니다"
            )
        arr = np.array(rows, dtype=np.float64)
        if arr.ndim != 2 or arr.shape[1] < len(props):
            raise PlyParseError("ASCII 본문의 열 수가 속성 개수와 다릅니다")
        return {p["name"]: arr[:, i] for i, p in enumerate(props)}

    byteorder = "<" if fmt == "binary_little_endian" else ">"
    dtype = _element_dtype(props, byteorder)
    need = count * dtype.itemsize
    if len(data) - offset < need:
        raise PlyParseError(
            f"바이너리 본문이 짧습니다: 필요 {need}바이트, 실제 {len(data) - offset}바이트"
        )
    rec = np.frombuffer(data, dtype=dtype, count=count, offset=offset)
    return {p["name"]: np.asarray(rec[p["name"]], dtype=np.float64) for p in props}


def count_ply_vertices(data: bytes) -> int:
    """PLY 헤더만 보고 vertex 개수를 돌려준다 (.ply 헤더 문자열이 필요)."""
    _, elements, _ = _parse_header(data[:4096] + b"\nend_header\n")
    for el in elements:
        if el["name"] == "vertex":
            return int(el["count"])
    raise PlyParseError("vertex element 가 없습니다")


def convert_vertices_to_splat(vertices: dict[str, np.ndarray]) -> bytes:
    """vertex 속성 dict → `.splat` 바이트 (32 bytes/splat)."""
    missing = [n for n in REQUIRED_PROPERTIES if n not in vertices]
    if missing:
        raise ValueError(
            "3DGS PLY 필수 속성이 없습니다: " + ", ".join(missing)
        )
    n = len(vertices["x"])
    for name in REQUIRED_PROPERTIES:
        if len(vertices[name]) != n:
            raise ValueError(f"속성 {name!r} 길이({len(vertices[name])})가 x({n})와 다릅니다")
    if n == 0:
        raise ValueError("vertex 가 0개인 PLY 는 변환할 수 없습니다")

    f = {k: np.asarray(vertices[k], dtype=np.float64) for k in REQUIRED_PROPERTIES}

    # 1) 정렬: importance = exp(sum log-scale) / (1+exp(-opacity)) 내림차순
    log_scale_sum = np.clip(f["scale_0"] + f["scale_1"] + f["scale_2"], -80.0, 80.0)
    importance = np.exp(log_scale_sum) * _sigmoid(f["opacity"])
    importance = np.where(np.isfinite(importance), importance, 0.0)
    order = np.argsort(-importance, kind="stable")

    # 2) position (float32)
    pos = np.stack([f["x"], f["y"], f["z"]], axis=1)[order].astype("<f4")

    # 3) scale: log-scale → exp → float32 (폭주 방지 위해 ±60 클램프)
    log_sc = np.stack([f["scale_0"], f["scale_1"], f["scale_2"]], axis=1)[order]
    scales = np.exp(np.clip(log_sc, -60.0, 60.0)).astype("<f4")

    # 4) color: RGB = 0.5 + SH_C0 * f_dc, A = sigmoid(opacity), 0..255 uint8
    rgb = 0.5 + SH_C0 * np.stack([f["f_dc_0"], f["f_dc_1"], f["f_dc_2"]], axis=1)[order]
    alpha = _sigmoid(f["opacity"])[order]
    rgba01 = np.concatenate([rgb, alpha[:, None]], axis=1)
    rgba01 = np.nan_to_num(rgba01, nan=0.0, posinf=1.0, neginf=0.0)
    color = np.clip(rgba01 * 255.0, 0.0, 255.0).astype(np.uint8)

    # 5) rotation: 정규화 후 (q*128+128) → uint8. 길이 0 은 항등 쿼터니언(w=1)로 대체
    rot = np.stack([f["rot_0"], f["rot_1"], f["rot_2"], f["rot_3"]], axis=1)[order]
    norms = np.linalg.norm(rot, axis=1, keepdims=True)
    bad = (~np.isfinite(norms[:, 0])) | (norms[:, 0] < 1e-12)
    safe = np.where(bad[:, None], 1.0, norms)
    rot = rot / safe
    rot[bad] = np.array([1.0, 0.0, 0.0, 0.0])
    rot[~np.isfinite(rot)] = 0.0
    rot_u8 = np.clip(rot * 128.0 + 128.0, 0.0, 255.0).astype(np.uint8)

    out = np.zeros(n, dtype=SPLAT_DTYPE)
    out["position"] = pos
    out["scale"] = scales
    out["color"] = color
    out["rotation"] = rot_u8
    return out.tobytes()


def convert_ply_bytes(data: bytes) -> tuple[bytes, dict[str, int]]:
    """PLY 바이트 → (.splat 바이트, 통계)."""
    vertices = read_ply_vertices(data)
    splat = convert_vertices_to_splat(vertices)
    stats = {"splats": len(splat) // SPLAT_BYTES_PER_SPLAT, "splat_bytes": len(splat)}
    return splat, stats


def convert_ply_file(input_path: str | Path, output_path: str | Path | None = None) -> dict[str, Any]:
    """PLY 파일 → .splat 파일 변환. 반환: 통계 dict."""
    in_path = Path(input_path)
    out_path = Path(output_path) if output_path else in_path.with_suffix(".splat")
    raw = in_path.read_bytes()
    splat, stats = convert_ply_bytes(raw)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = out_path.with_name(out_path.name + ".tmp")
    tmp.write_bytes(splat)
    tmp.replace(out_path)
    stats.update({
        "input": str(in_path),
        "output": str(out_path),
        "ply_bytes": len(raw),
    })
    return stats


def decode_splat(data: bytes) -> dict[str, np.ndarray]:
    """`.splat` 바이트를 풀어 필드별 배열로 돌려준다 (검증·테스트·디버그용)."""
    if len(data) % SPLAT_BYTES_PER_SPLAT != 0:
        raise ValueError(
            f".splat 길이({len(data)})가 32의 배수가 아닙니다"
        )
    rec = np.frombuffer(data, dtype=SPLAT_DTYPE)
    return {
        "position": rec["position"].astype(np.float64).copy(),
        "scale": rec["scale"].astype(np.float64).copy(),
        "color": rec["color"].copy(),
        "rotation_u8": rec["rotation"].copy(),
        "rotation": (rec["rotation"].astype(np.float64) - 128.0) / 128.0,
    }


def _fmt_mb(n: int) -> str:
    return f"{n / (1024 * 1024):.2f} MB"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="3DGS .ply (3D Gaussian Splatting PLY) → antimatter15 .splat 변환"
    )
    parser.add_argument("input", help="입력 .ply 파일")
    parser.add_argument("-o", "--output", default=None, help="출력 .splat 파일 (기본: 입력과 같은 이름.splat)")
    parser.add_argument("-q", "--quiet", action="store_true", help="성공 메시지 출력 안 함")
    args = parser.parse_args(argv)

    try:
        stats = convert_ply_file(args.input, args.output)
    except (OSError, ValueError) as exc:
        print(f"변환 실패: {exc}", file=sys.stderr)
        return 2
    if not args.quiet:
        print(
            f"변환 완료: {stats['splats']:,}개 가우시안 · "
            f"PLY {_fmt_mb(stats['ply_bytes'])} → SPLAT {_fmt_mb(stats['splat_bytes'])} · {stats['output']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

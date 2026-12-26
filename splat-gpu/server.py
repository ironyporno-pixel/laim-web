"""라임(LAIM) 360° 로드뷰 — SaladCloud GPU 3D Gaussian Splatting 서버.

`projects/laim-splat-gpu/modal_app.py`(Modal 전용)의 FastAPI HTTP 계약을 그대로 유지하면서
SaladCloud Container Group(단일 GPU 인스턴스 · 컨테이너 게이트웨이)에서 돌도록 옮긴 버전.

  ffmpeg 프레임 추출 → COLMAP 카메라 포즈 → gsplat 3DGS 학습 → .ply / .splat 내보내기

Modal 과 다른 점
  · Modal Volume 대신 인스턴스의 로컬 디스크(`/data`, SaladCloud ephemeral disk 30GB)에 잡 상태·결과를 둔다.
    → 인스턴스가 다른 노드로 재할당되면 잡 상태·결과도 사라진다(재시도 전제).
  · Modal `.spawn()` 대신 프로세스 안의 단일 스레드 실행기(ThreadPoolExecutor(max_workers=1))가
    잡을 하나씩 백그라운드로 처리한다.
  · 컨테이너 게이트웨이는 IPv6/듀얼스택 바인딩(`host ::`, 포트 8000)을 요구한다.

HTTP API (modal_app.py 와 동일)
    GET  /health                                   인증 없음 · { ok, service, version }
    GET  /                                         서비스 정보
    POST /jobs                                     Bearer 토큰 · JSON(video_url / image_urls) 또는 multipart 업로드
    GET  /jobs/{job_id}                            상태·단계·진행률·에러·결과 URL
    GET  /jobs/{job_id}/result?format=splat|ply    결과 바이너리 다운로드 (CORS 허용)

실행:
    python server.py          (HOST 기본 "::", PORT 기본 8000 — 환경변수 HOST/PORT 로 변경)
"""

# (참고: `from __future__ import annotations` 를 쓰지 않는다 — FastAPI 가 `request: Request`
#  타입 힌트를 런타임에 해석해야 하는데, Request 는 `_build_web_app` 안에서 import 하기 때문)
import hmac
import ipaddress
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

# ─────────────────────────── 설정 ───────────────────────────
SERVICE = "laim-splat-gpu"
VERSION = "0.1.0"

DATA_ROOT = Path(os.environ.get("LAIM_SPLAT_DATA", "/data"))
JOBS_ROOT = DATA_ROOT / "jobs"

HOST = os.environ.get("HOST", "::")          # 컨테이너 게이트웨이는 IPv6/듀얼스택 필요
PORT = int(os.environ.get("PORT", "8000"))

JOB_TIMEOUT = 2100             # GPU 잡 최대 실행 시간(초)
MAX_ACTIVE_TOTAL = 4           # 대기+실행 중 잡이 이보다 많으면 429

MAX_FRAMES_CAP = 120
MAX_VIDEO_BYTES = 400 * 1024 * 1024
MAX_IMAGE_BYTES = 25 * 1024 * 1024
MAX_IMAGE_COUNT = 120
RESULT_KEEP_DAYS = 14

GSPLAT_DIR = os.environ.get("GSPLAT_DIR", "/opt/gsplat")

JOB_ID_RE = re.compile(r"^[0-9a-f]{24}$")
VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# 품질 프리셋: 빠름/표준/고품질. (eval_steps 기본 7000 보다 실제 스텝이 작게 유지)
PRESETS: dict[str, dict[str, Any]] = {
    "fast": {
        "max_steps": 3000, "steps_scaler": 1.0, "data_factor": 2,
        "max_frames": 60, "frame_max_edge": 1280,
        "desc": "빠른 테스트용 (약 1~3분 GPU)",
    },
    "standard": {
        "max_steps": 5000, "steps_scaler": 1.0, "data_factor": 2,
        "max_frames": 90, "frame_max_edge": 1440,
        "desc": "기본값 (약 2~4분 GPU)",
    },
    "quality": {
        # steps_scaler 2.0 → 실제 12,000 스텝 (eval_steps 7000*2=14000 보다 작아 평가 단계는 건너뜀)
        "max_steps": 6000, "steps_scaler": 2.0, "data_factor": 1,
        "max_frames": 120, "frame_max_edge": 1600,
        "desc": "고품질 (약 6~10분 GPU)",
    },
}


# ─────────────────────────── 공통 헬퍼 (상태 · 정리) ───────────────────────────
def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


_STAGE_LOGS = {
    "extracting": "extract.log",
    "colmap": "colmap.log",
    "training": "train.log",
    "exporting": "pipeline.log",
}


def _job_dir(job_id: str) -> Path:
    return JOBS_ROOT / job_id


def _status_path(job_id: str) -> Path:
    return _job_dir(job_id) / "status.json"


def _read_status(job_id: str) -> dict[str, Any] | None:
    p = _status_path(job_id)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text("utf-8"))
    except Exception:
        return None


def _write_status(job_id: str, status: dict[str, Any]) -> None:
    """status.json 원자적 쓰기 (로컬 디스크)."""
    d = _job_dir(job_id)
    d.mkdir(parents=True, exist_ok=True)
    status["updated_at"] = _now_iso()
    tmp = d / "status.json.tmp"
    tmp.write_text(json.dumps(status, ensure_ascii=False, indent=2), "utf-8")
    tmp.replace(d / "status.json")


def _prune_old_jobs(keep_days: int = RESULT_KEEP_DAYS) -> None:
    """오래된 완료/실패 잡 폴더 정리 (디스크 용량 절약)."""
    try:
        cutoff = time.time() - keep_days * 86400
        if not JOBS_ROOT.exists():
            return
        for d in JOBS_ROOT.iterdir():
            if not d.is_dir():
                continue
            st = _read_status(d.name) or {}
            if st.get("status") not in ("done", "failed"):
                continue
            created = st.get("created_at")
            try:
                ts = datetime.fromisoformat(created).timestamp() if created else d.stat().st_mtime
            except Exception:
                ts = d.stat().st_mtime
            if ts < cutoff:
                shutil.rmtree(d, ignore_errors=True)
    except Exception as exc:  # 정리 실패는 잡 자체를 막지 않는다
        print(f"[{SERVICE}] prune failed: {exc}")


def _tail(path: Path, lines: int = 25) -> str:
    try:
        text = path.read_text("utf-8", errors="replace")
    except Exception:
        return "(로그 없음)"
    tail = text[-8000:].splitlines()[-lines:]
    return "\n".join(tail) if tail else "(빈 로그)"


# ─────────────────────────── URL · 다운로드 ───────────────────────────
def _is_public_http_url(url: str) -> bool:
    """http/https 이고 사설·루프백 주소가 아닌지 확인 (SSRF 방지)."""
    try:
        u = urllib.parse.urlparse(url)
        if u.scheme not in ("http", "https") or not u.hostname:
            return False
        port = u.port or (443 if u.scheme == "https" else 80)
        infos = socket.getaddrinfo(u.hostname, port, type=socket.SOCK_STREAM)
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if (ip.is_private or ip.is_loopback or ip.is_link_local
                    or ip.is_multicast or ip.is_reserved or ip.is_unspecified):
                return False
        return bool(infos)
    except Exception:
        return False


def _download_file(url: str, dest: Path, max_bytes: int = MAX_VIDEO_BYTES, timeout: int = 180) -> int:
    """URL → 로컬 파일 (최대 크기 제한)."""
    if not _is_public_http_url(url):
        raise ValueError(f"허용되지 않는 URL 입니다(https 공개 주소만 허용): {url[:80]}")
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": f"{SERVICE}/{VERSION}"})
    total = 0
    with urllib.request.urlopen(req, timeout=timeout) as resp, dest.open("wb") as out:
        clen = resp.headers.get("Content-Length")
        if clen and clen.isdigit() and int(clen) > max_bytes:
            raise ValueError(f"파일이 너무 큽니다({int(clen) / 1048576:.0f}MB > {max_bytes // 1048576}MB)")
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"다운로드 용량 초과(최대 {max_bytes // 1048576}MB)")
            out.write(chunk)
    if total == 0:
        raise ValueError("빈 파일을 내려받았습니다")
    return total


# ─────────────────────────── 서브프로세스 헬퍼 ───────────────────────────
def _run_cmd(cmd: Iterable[Any], log_file: Path, cwd: Path | None = None,
             env: dict[str, str] | None = None, timeout: int | None = None) -> None:
    args = [str(c) for c in cmd]
    log_file.parent.mkdir(parents=True, exist_ok=True)
    with log_file.open("ab") as lf:
        lf.write(f"\n$ {' '.join(args)}\n".encode("utf-8"))
        lf.flush()
        try:
            proc = subprocess.run(args, cwd=str(cwd) if cwd else None, stdout=lf,
                                  stderr=subprocess.STDOUT, env=env, timeout=timeout)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError(f"{Path(args[0]).name}: 시간 초과({timeout}s)") from exc
        except FileNotFoundError as exc:
            raise RuntimeError(f"실행 파일을 찾을 수 없습니다: {args[0]}") from exc
    if proc.returncode != 0:
        raise RuntimeError(
            f"{Path(args[0]).name} 실패 (exit {proc.returncode})\n최근 로그:\n{_tail(log_file, 20)}"
        )


def _run_cmd_streaming(cmd: list[str], log_file: Path, cwd: Path | None,
                       on_line, timeout: int) -> None:
    """stdout 을 줄 단위(\r 포함)로 읽으며 진행률 콜백을 호출한다 (학습용)."""
    log_file.parent.mkdir(parents=True, exist_ok=True)
    start = time.time()
    with log_file.open("ab") as lf:
        lf.write(f"\n$ {' '.join(cmd)}\n".encode("utf-8"))
        lf.flush()
        proc = subprocess.Popen(cmd, cwd=str(cwd) if cwd else None,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0)
        buf = b""
        try:
            while True:
                chunk = proc.stdout.read(512)
                if not chunk:
                    break
                lf.write(chunk)
                lf.flush()
                buf += chunk
                parts = re.split(rb"[\r\n]", buf)
                buf = parts[-1][-600:]
                for line in parts[:-1]:
                    on_line(line.decode("utf-8", errors="replace"))
                if time.time() - start > timeout:
                    proc.kill()
                    raise RuntimeError(f"학습 시간 초과({timeout}s)")
        finally:
            proc.wait()
    if proc.returncode != 0:
        raise RuntimeError(f"학습 실패 (exit {proc.returncode})\n최근 로그:\n{_tail(log_file, 20)}")


# ─────────────────────────── 파이프라인 단계 ───────────────────────────
def _write_downsampled(images_dir: Path, factor: int) -> None:
    """gsplat Parser(data_factor>1)는 data/images_{factor} 폴더가 이미 있어야 한다.
    (없으면 `Image folder .../images_2 does not exist` 로 실패). 원본의 1/factor 크기 PNG 를 만든다."""
    from PIL import Image

    if factor <= 1:
        return
    out_dir = images_dir.parent / f"images_{factor}"
    out_dir.mkdir(parents=True, exist_ok=True)
    for src in sorted(images_dir.glob("*.jpg")):
        dst = out_dir / (src.stem + ".png")
        if dst.exists():
            continue
        with Image.open(src) as im:
            w, h = im.size
            im = im.convert("RGB").resize((max(1, round(w / factor)), max(1, round(h / factor))), Image.BICUBIC)
            im.save(dst, "PNG")


def _probe_duration(video_path: Path) -> float:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", str(video_path)],
            capture_output=True, text=True, timeout=30,
        )
        return max(0.2, float(out.stdout.strip() or "0"))
    except Exception:
        return 0.0


def _stage_extract(job_dir: Path, spec: dict[str, Any], preset: dict[str, Any],
                   log_file: Path) -> tuple[int, bool]:
    """입력(영상/사진) → data/images/*.jpg. 반환: (프레임 수, sequential 매칭 여부)."""
    from PIL import Image  # GPU 이미지 안에서만 import

    inp = job_dir / "input"
    images_dir = job_dir / "data" / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    max_frames = min(int(preset["max_frames"]), MAX_FRAMES_CAP)
    max_edge = int(preset["frame_max_edge"])
    src = spec["source"]

    if src["type"] == "video":
        if src.get("url"):
            video_path = inp / "video.mp4"
            _download_file(src["url"], video_path, max_bytes=MAX_VIDEO_BYTES)
        else:
            video_path = inp / src["file"]
        if not video_path.exists():
            raise FileNotFoundError(f"업로드된 영상이 없습니다: {video_path.name}")
        duration = _probe_duration(video_path)
        fps = min(8.0, max(0.2, max_frames / max(duration, 0.5)))
        vf = (f"fps={fps:.5f},"
              f"scale='min({max_edge},iw)':'min({max_edge},ih)':force_original_aspect_ratio=decrease:"
              f"force_divisible_by=2")
        _run_cmd([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(video_path),
            "-vf", vf, "-q:v", "2", str(images_dir / "frame_%04d.jpg"),
        ], log_file=log_file, timeout=300)
        frames = sorted(images_dir.glob("frame_*.jpg"))
        if not frames:
            raise RuntimeError("영상에서 프레임을 추출하지 못했습니다 (ffmpeg 결과 0장)")
        if len(frames) > max_frames:  # 균등 간격으로 줄이고 나머지 삭제
            keep_idx = {round(i * (len(frames) - 1) / (max_frames - 1)) for i in range(max_frames)} if max_frames > 1 else {0}
            for i, f in enumerate(frames):
                if i not in keep_idx:
                    f.unlink(missing_ok=True)
            frames = sorted(images_dir.glob("frame_*.jpg"))
        try:
            video_path.unlink()  # 원본 영상은 제거 (용량 절약)
        except Exception:
            pass
        _write_downsampled(images_dir, int(preset.get("data_factor", 1)))
        return len(frames), True

    # 사진 목록: URL 목록 또는 업로드 파일
    files: list[Path] = []
    if src.get("urls"):
        for i, url in enumerate(src["urls"][:MAX_IMAGE_COUNT]):
            dest = inp / f"photo_{i:04d}{_guess_ext(url)}"
            _download_file(url, dest, max_bytes=MAX_IMAGE_BYTES, timeout=120)
            files.append(dest)
    else:
        files = [inp / name for name in src.get("files", [])]
    files = [f for f in files if f.exists()]
    if not files:
        raise RuntimeError("처리할 사진이 없습니다")

    count = 0
    for f in files[:MAX_IMAGE_COUNT]:
        with Image.open(f) as im:
            im = im.convert("RGB")
            im.thumbnail((max_edge, max_edge), Image.LANCZOS)
            count += 1
            im.save(images_dir / f"photo_{count:04d}.jpg", "JPEG", quality=92)
    _write_downsampled(images_dir, int(preset.get("data_factor", 1)))
    return count, False


def _guess_ext(url: str) -> str:
    path = urllib.parse.urlparse(url).path.lower()
    ext = Path(path).suffix
    if ext in IMAGE_EXTS:
        return ".jpg" if ext == ".jpeg" else ext
    return ".jpg"


def _count_registered_images(sparse_dir: Path) -> int:
    """COLMAP images.bin 앞부분의 등록 이미지 수(uint64)를 읽는다."""
    p = sparse_dir / "images.bin"
    try:
        with p.open("rb") as f:
            head = f.read(8)
        if len(head) < 8:
            return 0
        return int.from_bytes(head, "little")
    except Exception:
        return 0


def _stage_colmap(job_dir: Path, log_file: Path, sequential: bool) -> int:
    """COLMAP feature_extractor → sequential/exhaustive matcher → mapper. 등록 이미지 수 반환."""
    data_dir = job_dir / "data"
    images_dir = data_dir / "images"
    colmap_dir = job_dir / "colmap"
    colmap_dir.mkdir(parents=True, exist_ok=True)
    db = colmap_dir / "database.db"
    sparse = data_dir / "sparse"
    if sparse.exists():
        shutil.rmtree(sparse, ignore_errors=True)
    sparse.mkdir(parents=True, exist_ok=True)

    n_img = len(list(images_dir.glob("*.jpg")))
    feat_args = [
        "--database_path", db, "--image_path", images_dir,
        "--ImageReader.camera_model", "SIMPLE_RADIAL",
        "--ImageReader.single_camera", "1",
        "--SiftExtraction.max_image_size", "1600",
    ]
    # GPU SIFT 시도 → 실패하면 CPU 로 재시도
    try:
        _run_cmd(["colmap", "feature_extractor", *feat_args, "--SiftExtraction.use_gpu", "1"],
                 log_file=log_file, timeout=600)
    except RuntimeError:
        _run_cmd(["colmap", "feature_extractor", *feat_args, "--SiftExtraction.use_gpu", "0"],
                 log_file=log_file, timeout=900)

    def _match(kind: str) -> None:
        if kind == "sequential":
            args = ["colmap", "sequential_matcher", "--database_path", db,
                    "--SequentialMatching.overlap", "10"]
        else:
            args = ["colmap", "exhaustive_matcher", "--database_path", db]
        try:
            _run_cmd([*args, "--SiftMatching.use_gpu", "1"], log_file=log_file, timeout=600)
        except RuntimeError:
            _run_cmd([*args, "--SiftMatching.use_gpu", "0"], log_file=log_file, timeout=900)

    def _map() -> None:
        _run_cmd([
            "colmap", "mapper", "--database_path", db, "--image_path", images_dir,
            "--output_path", sparse,
            "--Mapper.ba_global_function_tolerance", "0.000001",
        ], log_file=log_file, timeout=900)

    _match("sequential" if sequential else "exhaustive")
    _map()
    model = sparse / "0"
    registered = _count_registered_images(model) if model.exists() else 0
    if registered < 5 and n_img >= 8:
        # 첫 시도가 부족하면 다른 매칭 방식으로 한 번 더
        print(f"[{SERVICE}] COLMAP 1차 등록 {registered}장 — 다른 매칭으로 재시도")
        shutil.rmtree(sparse, ignore_errors=True)
        sparse.mkdir(parents=True, exist_ok=True)
        _match("exhaustive" if sequential else "sequential")
        _map()
        model = sparse / "0"
        registered = _count_registered_images(model) if model.exists() else 0
    if registered < 3:
        raise RuntimeError(
            f"COLMAP 카메라 포즈 추정 실패: 등록된 이미지 {registered}/{n_img}장. "
            "영상이 너무 흔들리거나 특징이 적은 장면이면 결과가 나오지 않을 수 있습니다."
        )
    return registered


def _stage_train(job_dir: Path, preset: dict[str, Any], log_file: Path, on_progress) -> Path:
    """gsplat simple_trainer 로 3DGS 학습 → 최종 .ply 경로 반환."""
    data_dir = job_dir / "data"
    result_dir = job_dir / "train"
    trainer = Path(GSPLAT_DIR) / "examples" / "simple_trainer.py"
    cmd = [
        sys.executable, "-u", str(trainer), "default",
        "--data_dir", str(data_dir),
        "--data_factor", str(preset["data_factor"]),
        "--result_dir", str(result_dir),
        "--max_steps", str(preset["max_steps"]),
        "--steps_scaler", str(preset["steps_scaler"]),
        "--save_ply",
        "--disable_viewer",
        "--disable_video",
    ]
    print(f"[{SERVICE}] train: {' '.join(cmd)}")
    _run_cmd_streaming(cmd, log_file, cwd=trainer.parent, on_line=on_progress, timeout=JOB_TIMEOUT - 300)

    ply_dir = result_dir / "ply"
    plys = sorted(ply_dir.glob("*.ply"), key=lambda p: p.stat().st_mtime) if ply_dir.exists() else []
    if not plys:
        raise RuntimeError("학습은 끝났지만 .ply 파일이 생성되지 않았습니다 (ply 폴더 비어 있음)")
    return plys[-1]


def _stage_export(job_dir: Path, ply_path: Path, log_file: Path) -> dict[str, Any]:
    """최종 .ply → result/room.ply + result/room.splat 저장."""
    import ply_to_splat

    result_dir = job_dir / "result"
    result_dir.mkdir(parents=True, exist_ok=True)
    out_ply = result_dir / "room.ply"
    shutil.copy2(ply_path, out_ply)
    stats = ply_to_splat.convert_ply_file(out_ply, result_dir / "room.splat")
    with log_file.open("a", encoding="utf-8") as lf:
        lf.write(f"\nexport: {stats['splats']} gaussians, ply={stats['ply_bytes']}B, splat={stats['splat_bytes']}B\n")
    return {
        "gaussians": int(stats["splats"]),
        "ply_bytes": int(stats["ply_bytes"]),
        "splat_bytes": int(stats["splat_bytes"]),
    }


# ─────────────────────────── GPU 파이프라인 (백그라운드 실행) ───────────────────────────
def _reconstruct_room(job_id: str, spec: dict[str, Any]) -> dict[str, Any]:
    """GPU 워커: 잡 1개를 통째로 처리한다 (POST /jobs 가 실행기로 백그라운드 실행)."""
    job_dir = _job_dir(job_id)
    log_dir = job_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    pipe_log = log_dir / "pipeline.log"
    preset_name = str(spec.get("preset", "standard"))
    preset = PRESETS.get(preset_name, PRESETS["standard"])

    status = _read_status(job_id) or {
        "job_id": job_id, "service": SERVICE, "version": VERSION, "preset": preset_name,
        "created_at": _now_iso(),
    }
    status.update(status="running", stage="extracting", progress=0.02, error=None,
                  started_at=_now_iso())
    _write_status(job_id, status)

    timings: dict[str, float] = {}
    t_all = time.time()

    def set_stage(stage: str, progress: float, **extra: Any) -> None:
        status.update(stage=stage, progress=round(float(progress), 3), **extra)
        _write_status(job_id, status)

    try:
        _prune_old_jobs()

        # 1) 프레임 추출 / 사진 준비
        t = time.time()
        frame_count, sequential = _stage_extract(job_dir, spec, preset, log_dir / "extract.log")
        timings["extracting_sec"] = round(time.time() - t, 1)
        set_stage("colmap", 0.12, meta={"frames": frame_count, "source_type": spec["source"]["type"]})

        # 2) COLMAP 카메라 포즈
        t = time.time()
        registered = _stage_colmap(job_dir, log_dir / "colmap.log", sequential=sequential)
        timings["colmap_sec"] = round(time.time() - t, 1)
        set_stage("colmap", 0.32, meta={**status.get("meta", {}), "registered_images": registered})

        # 3) gsplat 3DGS 학습 (진행률 스트리밍)
        t = time.time()
        last = {"t": 0.0, "pct": -1}
        total_steps = int(preset["max_steps"] * preset["steps_scaler"])

        def on_line(line: str) -> None:
            m = re.search(r"(\d+)/(\d+)\s*\[", line)
            if not m:
                return
            step, tot = int(m.group(1)), int(m.group(2))
            pct = int(step * 100 / max(tot, 1))
            now = time.time()
            if pct != last["pct"] and (now - last["t"] > 8.0 or pct >= 100):
                last["pct"] = pct
                last["t"] = now
                set_stage("training", 0.32 + 0.55 * min(1.0, step / max(tot, 1)),
                          meta={**status.get("meta", {}), "train_step": step, "train_total": tot})

        ply_path = _stage_train(job_dir, preset, log_dir / "train.log", on_line)
        timings["training_sec"] = round(time.time() - t, 1)
        set_stage("exporting", 0.9)

        # 4) .ply → .splat 변환 · 결과 저장
        t = time.time()
        export_stats = _stage_export(job_dir, ply_path, pipe_log)
        timings["exporting_sec"] = round(time.time() - t, 1)
        timings["total_sec"] = round(time.time() - t_all, 1)

        # 중간 산출물 정리 (용량 절약)
        for p in (job_dir / "train" / "ckpts", job_dir / "train" / "tb", job_dir / "train" / "stats"):
            shutil.rmtree(p, ignore_errors=True)
        (job_dir / "colmap" / "database.db").unlink(missing_ok=True)

        status.update(
            status="done", stage="done", progress=1.0, error=None,
            finished_at=_now_iso(), timings=timings,
            meta={**status.get("meta", {}), "gaussians": export_stats["gaussians"],
                  "train_total": total_steps},
            result={
                "format": "splat",
                "gaussians": export_stats["gaussians"],
                "splat": {
                    "file": "result/room.splat",
                    "url": f"/jobs/{job_id}/result?format=splat",
                    "bytes": export_stats["splat_bytes"],
                },
                "ply": {
                    "file": "result/room.ply",
                    "url": f"/jobs/{job_id}/result?format=ply",
                    "bytes": export_stats["ply_bytes"],
                },
            },
        )
        _write_status(job_id, status)
        print(f"[{SERVICE}] job {job_id} done: {export_stats['gaussians']} gaussians, {timings}")
        return {"job_id": job_id, "status": "done", "gaussians": export_stats["gaussians"]}

    except Exception as exc:
        msg = f"{type(exc).__name__}: {exc}"
        print(f"[{SERVICE}] job {job_id} failed: {msg}")
        traceback.print_exc()
        try:
            with pipe_log.open("a", encoding="utf-8") as lf:
                lf.write(f"\nFAILED at stage={status.get('stage')}: {msg}\n{traceback.format_exc()[-4000:]}\n")
        except Exception:
            pass
        timings["total_sec"] = round(time.time() - t_all, 1)
        stage_log = log_dir / _STAGE_LOGS.get(str(status.get("stage") or ""), "pipeline.log")
        status.update(
            status="failed", error=msg, finished_at=_now_iso(), timings=timings,
            log_tail=_tail(stage_log if stage_log.exists() else pipe_log, 15),
        )
        _write_status(job_id, status)
        return {"job_id": job_id, "status": "failed", "error": msg}


# 단일 GPU 인스턴스 → 잡 하나씩 순서대로 (Modal max_containers=1 과 같은 효과)
_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="splat-job")
_START_LOCK = threading.Lock()


def _submit_job(job_id: str, spec: dict[str, Any]) -> None:
    _EXECUTOR.submit(_reconstruct_room, job_id, spec)


def _count_active_jobs() -> int:
    n = 0
    if not JOBS_ROOT.exists():
        return 0
    for d in JOBS_ROOT.iterdir():
        if not d.is_dir():
            continue
        st = _read_status(d.name)
        if st and st.get("status") in ("queued", "running"):
            n += 1
    return n


def _public_source(spec: dict[str, Any]) -> dict[str, Any]:
    src = spec.get("source", {})
    if src.get("type") == "video":
        return {"type": "video", **({"url": src["url"]} if src.get("url") else {"file": src.get("file")})}
    return {"type": "images",
            **({"urls": src.get("urls", [])[:3]} if src.get("urls") else {"files": len(src.get("files", []))})}


# ─────────────────────────── HTTP API (FastAPI) ───────────────────────────
def _build_web_app():
    from fastapi import FastAPI, HTTPException, Query, Request
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import FileResponse, JSONResponse

    web_app = FastAPI(
        title="LAIM Splat GPU", version=VERSION,
        description="라임 360° 로드뷰용 3D Gaussian Splatting 서버",
    )
    web_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Length", "Content-Disposition", "Content-Range", "Accept-Ranges"],
    )

    def require_token(request: Request) -> None:
        expected = os.environ.get("SPLAT_API_TOKEN", "")
        auth = request.headers.get("authorization", "")
        supplied = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        if not expected or not supplied or not hmac.compare_digest(supplied, expected):
            raise HTTPException(
                status_code=401, detail="Invalid or missing bearer token",
                headers={"WWW-Authenticate": "Bearer"},
            )

    def validate_job_id(job_id: str) -> None:
        if not JOB_ID_RE.match(job_id):
            raise HTTPException(status_code=404, detail="job not found")

    def public_status(st: dict[str, Any]) -> dict[str, Any]:
        out = dict(st)
        out.setdefault("service", SERVICE)
        out.setdefault("version", VERSION)
        res = st.get("result") or None
        if st.get("status") == "done" and isinstance(res, dict):
            out["download_url"] = (res.get("splat") or {}).get("url") or (res.get("ply") or {}).get("url")
            out["download_url_ply"] = (res.get("ply") or {}).get("url")
        else:
            out["download_url"] = None
        if st.get("status") != "failed":
            out.pop("log_tail", None)
        return out

    async def save_upload(upload, dest: Path, max_bytes: int) -> int:
        dest.parent.mkdir(parents=True, exist_ok=True)
        total = 0
        with dest.open("wb") as f:
            while True:
                chunk = await upload.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"파일이 너무 큽니다 (최대 {max_bytes // 1048576}MB)",
                    )
                f.write(chunk)
        return total

    @web_app.get("/")
    def index() -> dict[str, Any]:
        return {
            "ok": True, "service": SERVICE, "version": VERSION,
            "endpoints": {
                "health": "GET /health",
                "create_job": "POST /jobs (Authorization: Bearer <SPLAT_API_TOKEN>)",
                "job_status": "GET /jobs/{job_id}",
                "job_result": "GET /jobs/{job_id}/result?format=splat|ply",
            },
            "presets": {k: v["desc"] for k, v in PRESETS.items()},
        }

    @web_app.get("/health")
    def health() -> dict[str, Any]:
        return {"ok": True, "service": SERVICE, "version": VERSION}

    @web_app.post("/jobs")
    async def create_job(request: Request):
        """잡 생성: JSON {video_url} | {image_urls:[...]} 또는 multipart (video 파일 / images 파일들, quality)."""
        require_token(request)
        ctype = (request.headers.get("content-type") or "").lower()
        quality: str | None = None
        video_url: str | None = None
        image_urls: Any = None
        upload_video: Any = None
        upload_images: list[Any] = []

        if ctype.startswith("multipart/form-data") or ctype.startswith("application/x-www-form-urlencoded"):
            try:
                form = await request.form()
            except Exception as exc:
                raise HTTPException(status_code=400, detail=f"multipart 양식을 읽지 못했습니다: {exc}")
            q = form.get("quality")
            quality = str(q).lower() if q else None
            vf = form.get("video")
            if hasattr(vf, "filename") and getattr(vf, "filename", ""):
                upload_video = vf
            elif isinstance(vf, str) and vf.strip():
                video_url = vf.strip()
            vq = form.get("video_url")
            if vq and not video_url:
                video_url = str(vq)
            for key in ("images", "photos", "files"):
                upload_images.extend([v for v in form.getlist(key) if hasattr(v, "filename") and getattr(v, "filename", "")])
        else:
            try:
                body = await request.json()
            except Exception:
                raise HTTPException(status_code=400, detail="JSON 본문이 필요합니다")
            if not isinstance(body, dict):
                raise HTTPException(status_code=400, detail="JSON 객체가 필요합니다")
            quality = str(body.get("quality") or "standard").lower()
            video_url = body.get("video_url")
            image_urls = body.get("image_urls") or body.get("images") or body.get("photos")
            src = body.get("source") if isinstance(body.get("source"), dict) else None
            if src:
                if src.get("type") in ("video", "mp4") and src.get("url"):
                    video_url = src["url"]
                elif src.get("type") in ("images", "photos") and src.get("urls"):
                    image_urls = src["urls"]
        quality = (quality or "standard").lower()
        if quality not in PRESETS:
            raise HTTPException(status_code=400, detail=f"quality 는 {list(PRESETS)} 중 하나여야 합니다")

        if bool(video_url) + bool(upload_video) + bool(image_urls) + bool(upload_images) == 0:
            raise HTTPException(status_code=400, detail="video_url · image_urls · video 파일 · images 파일 중 하나가 필요합니다")
        if (video_url or upload_video) and (image_urls or upload_images):
            raise HTTPException(status_code=400, detail="영상과 사진을 한 번에 보낼 수는 없어요. 하나만 보내 주세요")

        with _START_LOCK:
            job_id = secrets.token_hex(12)
            job_dir = _job_dir(job_id)
            inp_dir = job_dir / "input"

            try:
                active = _count_active_jobs()
                if active >= MAX_ACTIVE_TOTAL:
                    raise HTTPException(status_code=429, detail=f"처리 중인 잡이 너무 많습니다 ({active}개). 잠시 후 다시 시도해 주세요.")

                spec: dict[str, Any] = {"preset": quality}
                if video_url:
                    if not isinstance(video_url, str) or not _is_public_http_url(video_url):
                        raise HTTPException(status_code=400, detail="video_url 은 공개 https/http 주소여야 합니다")
                    spec["source"] = {"type": "video", "url": video_url}
                elif upload_video:
                    ext = Path(str(upload_video.filename or "")).suffix.lower()
                    if ext not in VIDEO_EXTS:
                        raise HTTPException(status_code=400, detail=f"지원하지 않는 영상 형식입니다: {ext or '(확장자 없음)'} — {sorted(VIDEO_EXTS)}")
                    inp_dir.mkdir(parents=True, exist_ok=True)
                    name = f"video{ext}"
                    size = await save_upload(upload_video, inp_dir / name, MAX_VIDEO_BYTES)
                    if size == 0:
                        raise HTTPException(status_code=400, detail="빈 영상 파일입니다")
                    spec["source"] = {"type": "video", "file": name}
                elif image_urls:
                    if not isinstance(image_urls, list) or not all(isinstance(u, str) for u in image_urls):
                        raise HTTPException(status_code=400, detail="image_urls 는 URL 문자열 배열이어야 합니다")
                    if not (1 <= len(image_urls) <= MAX_IMAGE_COUNT):
                        raise HTTPException(status_code=400, detail=f"image_urls 는 1~{MAX_IMAGE_COUNT}장이어야 합니다")
                    if not all(_is_public_http_url(u) for u in image_urls):
                        raise HTTPException(status_code=400, detail="image_urls 에 공개 https/http 주소가 아닌 값이 있습니다")
                    spec["source"] = {"type": "images", "urls": list(image_urls)}
                else:
                    if len(upload_images) > MAX_IMAGE_COUNT:
                        raise HTTPException(status_code=400, detail=f"사진은 최대 {MAX_IMAGE_COUNT}장까지 올릴 수 있습니다")
                    inp_dir.mkdir(parents=True, exist_ok=True)
                    names: list[str] = []
                    for i, up in enumerate(upload_images):
                        ext = Path(str(up.filename or "")).suffix.lower()
                        if ext not in IMAGE_EXTS:
                            raise HTTPException(status_code=400, detail=f"지원하지 않는 사진 형식입니다: {ext or '(확장자 없음)'} — {sorted(IMAGE_EXTS)}")
                        name = f"photo_{i:04d}{ext}"
                        size = await save_upload(up, inp_dir / name, MAX_IMAGE_BYTES)
                        if size == 0:
                            (inp_dir / name).unlink(missing_ok=True)
                            continue
                        names.append(name)
                    if not names:
                        raise HTTPException(status_code=400, detail="올라온 사진이 없습니다")
                    spec["source"] = {"type": "images", "files": names}

                status = {
                    "job_id": job_id, "service": SERVICE, "version": VERSION,
                    "status": "queued", "stage": None, "progress": 0.0, "preset": quality,
                    "queue_ahead": active,
                    "created_at": _now_iso(), "updated_at": _now_iso(),
                    "started_at": None, "finished_at": None, "error": None, "result": None,
                    "source": _public_source(spec),
                }
                _write_status(job_id, status)
                # 백그라운드 GPU 잡 시작 (즉시 반환)
                _submit_job(job_id, spec)
            except HTTPException:
                shutil.rmtree(job_dir, ignore_errors=True)
                raise
            except Exception as exc:
                try:
                    _write_status(job_id, {
                        "job_id": job_id, "service": SERVICE, "version": VERSION, "status": "failed",
                        "stage": None, "progress": 0.0, "preset": quality, "created_at": _now_iso(),
                        "error": f"{type(exc).__name__}: {exc}", "result": None,
                    })
                except Exception:
                    pass
                raise HTTPException(status_code=500, detail=f"잡을 시작하지 못했습니다: {exc}")

        return JSONResponse(status_code=202, content={
            "job_id": job_id, "status": "queued",
            "status_url": f"/jobs/{job_id}",
            "result_url": f"/jobs/{job_id}/result?format=splat",
            "poll_interval_sec": 3,
        })

    @web_app.get("/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        validate_job_id(job_id)
        st = _read_status(job_id)
        if st is None:
            raise HTTPException(status_code=404, detail="job not found")
        return public_status(st)

    @web_app.get("/jobs/{job_id}/result")
    def get_result(job_id: str, format: str = Query("splat")):
        validate_job_id(job_id)
        fmt = (format or "splat").lower()
        if fmt not in ("splat", "ply"):
            raise HTTPException(status_code=400, detail="format 은 splat 또는 ply 입니다")
        st = _read_status(job_id)
        if st is None:
            raise HTTPException(status_code=404, detail="job not found")
        if st.get("status") != "done":
            raise HTTPException(status_code=409, detail=f"job is {st.get('status')}")
        path = _job_dir(job_id) / "result" / ("room.splat" if fmt == "splat" else "room.ply")
        if not path.exists():
            raise HTTPException(status_code=404, detail=f"result file missing: {fmt}")
        return FileResponse(
            str(path), media_type="application/octet-stream",
            filename=f"laim-{job_id}.{fmt}",
            headers={"Cache-Control": "private, max-age=3600"},
        )

    return web_app


app = _build_web_app()


def main() -> None:
    import uvicorn

    JOBS_ROOT.mkdir(parents=True, exist_ok=True)
    # uvicorn: IPv6/듀얼스택(::) 바인딩 — 컨테이너 게이트웨이가 IPv6 로 들어온다
    uvicorn.run(app, host=HOST, port=PORT, log_level="info", access_log=True)


if __name__ == "__main__":
    main()

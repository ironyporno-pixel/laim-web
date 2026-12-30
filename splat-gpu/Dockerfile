# syntax=docker/dockerfile:1.7
# ─────────────────────────────────────────────────────────────────────────────
# 라임(LAIM) 360° 로드뷰 — SaladCloud GPU 3D Gaussian Splatting 서버 이미지
#
#   builder  : nvidia/cuda:*devel* (nvcc) — PyTorch(cu124) + gsplat v1.5.3 + fused-ssim CUDA 확장 컴파일
#   runtime  : nvidia/cuda:*base* — CUDA 런타임은 torch cu124 pip 휠이 함께 싣는다 (이미지 크기 절약)
#
# 모델 콤보(torch 2.5.1+cu124 / gsplat v1.5.3 / fused-ssim 핀)는 Modal 빌드(458초 성공)에서 검증된 그대로다.
# GPU 대상: RTX 3090(8.6 — Salad 그룹 gpu_class a5db5c50-cbcb-4596-ae80-6a0c8090d80f = RTX 3090 24GB)
#          + 확장 여지로 L4·L40S·RTX 4090(8.9)까지 컴파일.
#          2026-12-28 이미지 다이어트: 그룹에 없는 T4(7.5)·A100(8.0) cubin 제거 (7.5;8.0;8.6;8.9 → 8.6;8.9).
# ─────────────────────────────────────────────────────────────────────────────
ARG CUDA_DEVEL=nvidia/cuda:12.4.1-devel-ubuntu22.04
ARG CUDA_BASE=nvidia/cuda:12.4.1-base-ubuntu22.04

# ─────────────────────────── builder ───────────────────────────
FROM ${CUDA_DEVEL} AS builder

ENV DEBIAN_FRONTEND=noninteractive \
    TORCH_CUDA_ARCH_LIST="8.6;8.9" \
    MAX_JOBS=4 \
    QT_QPA_PLATFORM=offscreen \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

ARG TORCH_VERSION=2.5.1
ARG TORCHVISION_VERSION=0.20.1
ARG GSPLAT_REV=v1.5.3
ARG FUSED_SSIM_REV=1272e21a282342e89537159e4bad508b19b34157

# Python 3.11 (deadsnakes) + 빌드 도구
RUN apt-get update && apt-get install -y --no-install-recommends \
      software-properties-common ca-certificates curl git build-essential ninja-build \
    && add-apt-repository -y ppa:deadsnakes/ppa \
    && apt-get update \
    && apt-get install -y --no-install-recommends python3.11 python3.11-dev python3.11-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3.11 -m venv /opt/venv \
    && /opt/venv/bin/pip install -q --upgrade pip setuptools wheel

# PyTorch 2.5.1 + CUDA 12.4
RUN /opt/venv/bin/pip install -q \
      "torch==${TORCH_VERSION}" "torchvision==${TORCHVISION_VERSION}" \
      --index-url https://download.pytorch.org/whl/cu124

# gsplat 학습에 필요한 파이썬 패키지 — simple_trainer.py(+그 transitive import)와 server.py 가
# 실제로 top-level import 하는 것만 남긴다.
#   · 유지(필수)
#       - numpy<2, tqdm, tyro, pyyaml, Pillow, opencv-python-headless(cv2: gsplat_colmap.py)
#       - imageio (png imread/imwrite 만 사용. server 는 --disable_video 로 실행해 ffmpeg 플러그인 불필요
#                  — 영상 프레임 추출은 apt ffmpeg/ffprobe CLI 가 담당)
#       - scikit-learn + matplotlib (examples/utils.py 가 top-level import)
#       - tensorboard (simple_trainer top-level: from torch.utils.tensorboard import SummaryWriter)
#       - viser + nerfview (simple_trainer·gsplat_viewer 가 --disable_viewer 여도 top-level import)
#       - splines : nerfview/render_panel.py 가 top-level 로 import (splines.quaternion 포함) — 빼면 ImportError
#       - torchmetrics[image] (PSNR·SSIM·LPIPS top-level import), rich + jaxtyping (gsplat·nerfview 의존성)
#       - pycolmap==3.12.6 (gsplat_colmap.py — 공식 Reconstruction API 사용, 바로 핀 고정)
#       - fastapi + uvicorn (server.py) + python-multipart (request.form())
#   · 제거(2026-12-28 다이어트)
#       - imageio[ffmpeg] → imageio : imageio-ffmpeg(내장 ffmpeg 바이너리 ~68MB 휠) 제거
#       - tensorly : examples/lib_bilagrid.py 에서 --use_bilateral_grid 일 때만 lazy import (server 는 미사용)
#       - fastapi[standard] → fastapi + uvicorn : fastapi-cli·fastapi-cloud-cli·opentelemetry·sentry-sdk·
#         httpx·uvloop·watchfiles·email-validator 등 부수 패키지 35개 제거
RUN /opt/venv/bin/pip install -q \
      "numpy<2" \
      "rich" "jaxtyping" \
      "pycolmap==3.12.6" \
      "viser" \
      "git+https://github.com/nerfstudio-project/nerfview@4538024fe0d15fd1a0e4d760f3695fc44ca72787" \
      "splines" \
      "imageio" \
      "scikit-learn" \
      "tqdm" \
      "torchmetrics[image]" \
      "opencv-python-headless" \
      "tyro>=0.8.8" \
      "Pillow" \
      "tensorboard" \
      "pyyaml" \
      "matplotlib" \
      "fastapi" \
      "uvicorn" \
      "python-multipart" \
    && /opt/venv/bin/python -c "import pycolmap; assert pycolmap.__version__.startswith('3.12'), pycolmap.__version__; print('pycolmap', pycolmap.__version__, hasattr(pycolmap, 'Reconstruction'))"

# gsplat v1.5.3 소스 (glm 이 서브모듈이라 recurse-submodules 필수) → 예제(simple_trainer.py)도 런타임에 쓴다
RUN git clone --depth 1 --branch ${GSPLAT_REV} --recurse-submodules --shallow-submodules \
      https://github.com/nerfstudio-project/gsplat.git /opt/gsplat

# CUDA 확장 두 개를 휠로 빌드 (CXX=c++ : CUDA 이미지의 CXX 기본값(clang++) 문제 회피)
RUN mkdir -p /wheels \
    && CXX=c++ /opt/venv/bin/pip wheel --no-build-isolation --no-deps \
         "git+https://github.com/rahul-goel/fused-ssim@${FUSED_SSIM_REV}" -w /wheels \
    && CXX=c++ /opt/venv/bin/pip wheel --no-build-isolation --no-deps /opt/gsplat -w /wheels \
    && ls -la /wheels \
    && /opt/venv/bin/pip install -q --no-deps /wheels/*.whl \
    && /opt/venv/bin/python - <<'PY'
import torch, gsplat
from fused_ssim import fused_ssim
from gsplat import csrc  # noqa: F401  (미리 컴파일된 CUDA 확장이 wheel 에 들어갔는지 확인)
from gsplat import rasterization  # noqa: F401
print("BUILD SMOKE OK:", torch.__version__, "cuda", torch.version.cuda, "gsplat", gsplat.__version__)
PY

# gsplat v1.5.3 예제(examples/datasets/colmap.py)는 SceneManager 가 있는 pycolmap 포크를 전제로 하는데,
# 공식 pycolmap(>=3.10, 지금은 4.x)에는 SceneManager 가 없다 → 공식 Reconstruction API 로 고친 Parser 로 덮어쓴다.
# (pycolmap 은 위에서 3.12.6 으로 바로 핀 고정 — 예전처럼 4.x 를 받았다가 내리는 두 번째 설치 단계가 필요 없다.)
COPY gsplat_colmap.py /opt/gsplat/examples/datasets/colmap.py

# triton 은 torch 의존성이지만 이 서버는 torch.compile/inductor 를 쓰지 않고 gsplat v1.5.3 도 triton 을 import 하지 않는다.
# (런타임 스모크에서 import torch·simple_trainer 를 그대로 돌려 확인한다.) 휠 ~210MB → 설치 후 제거.
RUN /opt/venv/bin/pip uninstall -y -q triton \
    && /opt/venv/bin/python -c "import importlib.util; assert importlib.util.find_spec('triton') is None; print('triton removed')"

# ─────────────────────────── runtime ───────────────────────────
FROM ${CUDA_BASE} AS runtime

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    QT_QPA_PLATFORM=offscreen \
    PATH=/opt/venv/bin:$PATH \
    GSPLAT_DIR=/opt/gsplat \
    LAIM_SPLAT_DATA=/data \
    HOST=:: \
    PORT=8000

# 런타임 apt
#   · python3.11 : builder 의 /opt/venv 가 이 인터프리터를 가리킨다
#   · ffmpeg/ffprobe : server.py 가 subprocess 로 직접 호출 (프레임 추출 · 영상 길이)
#   · colmap : server.py 가 `colmap feature_extractor / sequential_matcher·exhaustive_matcher / mapper` 를
#              subprocess 로 직접 호출한다 (pycolmap 은 gsplat 예제 파서용) → 제거 불가
#   · libgl1·libglib2.0-0·libgomp1 : opencv-python-headless · torch 런타임 라이브러리
#   · software-properties-common 은 deadsnakes PPA 를 추가할 때만 필요 → python3.11 설치 직후 purge --auto-remove
RUN apt-get update && apt-get install -y --no-install-recommends \
      software-properties-common ca-certificates \
    && add-apt-repository -y ppa:deadsnakes/ppa \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
      python3.11 \
      ffmpeg \
      colmap \
      libgl1 \
      libglib2.0-0 \
      libgomp1 \
    && apt-get purge -y --auto-remove software-properties-common \
    && rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/* /etc/apt/sources.list.d/deadsnakes*

COPY --from=builder /opt/venv /opt/venv
# 런타임에는 gsplat 예제(simple_trainer.py · datasets · utils 등 약 0.3MB)만 필요하다.
# gsplat 패키지·CUDA 확장은 /opt/venv site-packages 에 설치돼 있고, .git·docs·glm 서브모듈·테스트는 빌드 전용이다.
COPY --from=builder /opt/gsplat/examples /opt/gsplat/examples
COPY server.py ply_to_splat.py /app/

# 빌드 시점 스모크 — 서버 앱 + 컴파일된 CUDA 확장 + CLI 바이너리 + simple_trainer 실제 import/CLI 경로까지 확인
RUN cd /app \
    && /opt/venv/bin/python -c "import server, uvicorn, pycolmap; print('APP OK', server.SERVICE, server.VERSION, 'pycolmap', pycolmap.__version__, 'uvicorn', uvicorn.__version__)" \
    && grep -q 'Reconstruction' /opt/gsplat/examples/datasets/colmap.py && echo 'colmap.py patched' \
    && /opt/venv/bin/python -c "import torch, gsplat, fused_ssim; from gsplat import csrc; print('TORCH/GSPLAT OK', torch.__version__, 'gsplat', gsplat.__version__)" \
    && /opt/venv/bin/python -c "import imageio.v2 as iio, numpy as np; iio.imwrite('/tmp/_smoke.png', np.zeros((8, 8, 3), dtype=np.uint8)); print('IMAGEIO PNG OK')" \
    && ffmpeg -version | head -1 \
    && ffprobe -version | head -1 \
    && which colmap \
    && cd /opt/gsplat/examples \
    && /opt/venv/bin/python -c "import simple_trainer; print('TRAINER IMPORT OK')" \
    && /opt/venv/bin/python simple_trainer.py default --help > /tmp/trainer_help.txt \
    && grep -q -- '--scale-reg' /tmp/trainer_help.txt \
    && grep -q -- '--opacity-reg' /tmp/trainer_help.txt \
    && echo 'TRAINER CLI OK (scale-reg · opacity-reg flags present)'

WORKDIR /app
EXPOSE 8000

# 컨테이너 게이트웨이는 IPv6/듀얼스택(::) 바인딩으로 들어온다 (server.py HOST=::)
CMD ["/opt/venv/bin/python", "-u", "/app/server.py"]

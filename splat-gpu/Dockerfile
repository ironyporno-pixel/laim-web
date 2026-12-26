# syntax=docker/dockerfile:1.7
# ─────────────────────────────────────────────────────────────────────────────
# 라임(LAIM) 360° 로드뷰 — SaladCloud GPU 3D Gaussian Splatting 서버 이미지
#
#   builder  : nvidia/cuda:*devel* (nvcc) — PyTorch(cu124) + gsplat v1.5.3 + fused-ssim CUDA 확장 컴파일
#   runtime  : nvidia/cuda:*base* — CUDA 런타임은 torch cu124 pip 휠이 함께 싣는다 (이미지 크기 절약)
#
# 모델 콤보(torch 2.5.1+cu124 / gsplat v1.5.3 / fused-ssim 핀)는 Modal 빌드(458초 성공)에서 검증된 그대로다.
# GPU 대상: T4(7.5) / A100(8.0) / A30·A10G·RTX 3090(8.6) / L4·L40S·RTX 4090(8.9)
# ─────────────────────────────────────────────────────────────────────────────
ARG CUDA_DEVEL=nvidia/cuda:12.4.1-devel-ubuntu22.04
ARG CUDA_BASE=nvidia/cuda:12.4.1-base-ubuntu22.04

# ─────────────────────────── builder ───────────────────────────
FROM ${CUDA_DEVEL} AS builder

ENV DEBIAN_FRONTEND=noninteractive \
    TORCH_CUDA_ARCH_LIST="7.5;8.0;8.6;8.9" \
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

# gsplat 학습에 필요한 파이썬 패키지 (modal_app.py 이미지와 같은 구성)
RUN /opt/venv/bin/pip install -q \
      "numpy<2" \
      "rich" "jaxtyping" \
      "pycolmap>=3.10" \
      "viser" \
      "git+https://github.com/nerfstudio-project/nerfview@4538024fe0d15fd1a0e4d760f3695fc44ca72787" \
      "imageio[ffmpeg]" \
      "scikit-learn" \
      "tqdm" \
      "torchmetrics[image]" \
      "opencv-python-headless" \
      "tyro>=0.8.8" \
      "Pillow" \
      "tensorboard" \
      "tensorly" \
      "pyyaml" \
      "matplotlib" \
      "splines" \
      "fastapi[standard]" \
      "python-multipart"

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
from gsplat import rasterization  # noqa: F401
print("BUILD SMOKE OK:", torch.__version__, "cuda", torch.version.cuda, "gsplat", gsplat.__version__)
PY

# gsplat v1.5.3 예제(examples/datasets/colmap.py)는 SceneManager 가 있는 pycolmap 포크를 전제로 하는데,
# 공식 pycolmap(>=3.10, 지금은 4.x)에는 SceneManager 가 없다 → 공식 Reconstruction API 로 고친 Parser 로 덮어쓴다.
# (pip 의존성 목록은 위 그대로 두고, 여기서 버전만 3.12.x 로 내려 빌드 캐시를 살린다.)
RUN /opt/venv/bin/pip install -q --no-deps --force-reinstall "pycolmap==3.12.6" \
    && /opt/venv/bin/python -c "import pycolmap; print('pycolmap', pycolmap.__version__, hasattr(pycolmap, 'Reconstruction'))"
COPY gsplat_colmap.py /opt/gsplat/examples/datasets/colmap.py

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
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/venv /opt/venv
COPY --from=builder /opt/gsplat /opt/gsplat
COPY server.py ply_to_splat.py /app/

RUN cd /app && /opt/venv/bin/python -c "import server, pycolmap; print('APP OK', server.SERVICE, server.VERSION, 'pycolmap', pycolmap.__version__)" \
    && grep -q 'Reconstruction' /opt/gsplat/examples/datasets/colmap.py && echo 'colmap.py patched' \
    && ffmpeg -version | head -1 \
    && which colmap

WORKDIR /app
EXPOSE 8000

# 컨테이너 게이트웨이는 IPv6/듀얼스택(::) 바인딩으로 들어온다 (server.py HOST=::)
CMD ["/opt/venv/bin/python", "-u", "/app/server.py"]

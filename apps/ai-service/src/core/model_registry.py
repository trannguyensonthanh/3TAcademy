"""
Model Registry & Capability Inspector (`model_registry.py`)
----------------------------------------------------------
Centralizes local model paths (`apps/ai-service/models/`), hardware execution provider
resolution (`CUDAExecutionProvider` vs `CPUExecutionProvider`), and runtime feature detection
so every core AI pipeline (ASR, RAG Reranker, LangGraph Agent, Proctoring CV) reports its
exact active execution tier transparently for observability & evaluation.
"""

import importlib.util
import os
from pathlib import Path
import sys
from typing import Any, Dict, List

from .config import get_gemini_domain_key_status, has_any_valid_gemini_key, settings
from .logging import logger

os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")

# Giữ tham chiếu handle của `os.add_dll_directory` ở cấp module trên Windows để GC không thu hồi đường dẫn DLL CUDA 12.
_dll_dir_handles: List[Any] = []
_cuda_dlls_bootstrapped: bool = False
_ort_dlls_preloaded: bool = False


def bootstrap_cuda_dll_directories() -> List[str]:
    """Đăng ký tự động thư mục trọng số CUDA của pip (`nvidia/*/bin` trên Windows, `nvidia/*/lib` trên Linux)
    vào `PATH`/Windows DLL loader (ONNX) và `LD_LIBRARY_PATH` (CTranslate2/Faster-Whisper trên Linux).

    Trên Linux, các gói pip như `nvidia-cublas-cu12` đặt file `.so` trong `nvidia/<pkg>/lib/`, không phải `bin/`;
    và chỉ sửa `PATH` (như code gốc) không đủ vì `ld.so` tìm thư viện chia sẻ qua `LD_LIBRARY_PATH`, không phải `PATH`.
    Thiếu bước này khiến CTranslate2 báo `Library libcublas.so.12 is not found` và âm thầm rơi về CPU int8
    dù GPU vẫn sẵn sàng (đã quan sát thực tế trên server Linux prod).
    """
    global _cuda_dlls_bootstrapped
    added_dirs: List[str] = []
    site_roots = [
        Path(sys.prefix) / "Lib" / "site-packages",
        Path(sys.prefix) / "lib" / f"python{sys.version_info.major}.{sys.version_info.minor}" / "site-packages",
    ]
    current_path = os.environ.get("PATH", "")
    path_parts = current_path.split(os.pathsep) if current_path else []
    seen_norm = {os.path.normcase(os.path.normpath(p)) for p in path_parts if p}

    candidate_bins: List[Path] = []
    for root in site_roots:
        torch_lib = root / "torch" / "lib"
        if torch_lib.is_dir():
            candidate_bins.append(torch_lib)
        nvidia_root = root / "nvidia"
        if nvidia_root.exists():
            for bin_dir in sorted(nvidia_root.rglob("bin")):
                if bin_dir.is_dir():
                    candidate_bins.append(bin_dir)
            for lib_dir in sorted(nvidia_root.rglob("lib")):
                if lib_dir.is_dir():
                    candidate_bins.append(lib_dir)
        ort_capi = root / "onnxruntime" / "capi"
        if ort_capi.is_dir():
            candidate_bins.append(ort_capi)

    for bin_dir in candidate_bins:
        dir_str = str(bin_dir)
        norm = os.path.normcase(os.path.normpath(dir_str))
        if norm not in seen_norm:
            path_parts.insert(0, dir_str)
            seen_norm.add(norm)
            added_dirs.append(dir_str)
        if os.name == "nt" and hasattr(os, "add_dll_directory") and not _cuda_dlls_bootstrapped:
            try:
                _dll_dir_handles.append(os.add_dll_directory(dir_str))
            except Exception:
                pass

    if added_dirs:
        os.environ["PATH"] = os.pathsep.join(path_parts)
        if os.name != "nt":
            ld_current = os.environ.get("LD_LIBRARY_PATH", "")
            ld_parts = ld_current.split(os.pathsep) if ld_current else []
            ld_seen = {os.path.normpath(p) for p in ld_parts if p}
            for d in added_dirs:
                norm_d = os.path.normpath(d)
                if norm_d not in ld_seen:
                    ld_parts.insert(0, d)
                    ld_seen.add(norm_d)
            os.environ["LD_LIBRARY_PATH"] = os.pathsep.join(ld_parts)
            # glibc đọc LD_LIBRARY_PATH của tiến trình MỘT LẦN lúc khởi động (qua ld.so), nên set
            # os.environ sau khi process đã chạy KHÔNG đổi được đường dò tìm `dlopen()` theo tên ngắn
            # (ví dụ "libcublas.so.12") của CTranslate2/onnxruntime gọi sau đó — đã xác nhận thực tế
            # trên Linux: CDLL theo tên ngắn vẫn "cannot open shared object file" dù LD_LIBRARY_PATH đúng,
            # còn CDLL theo đường dẫn tuyệt đối thì thành công. Khắc phục bằng cách preload trực tiếp mọi
            # `.so*` tìm được bằng đường dẫn tuyệt đối với `RTLD_GLOBAL`: một khi soname đã nằm trong bảng
            # thư viện đã nạp của tiến trình, lần `dlopen()` theo tên ngắn sau đó sẽ khớp ngay, không cần dò path.
            # Chỉ preload đúng 2 thư mục CTranslate2/Faster-Whisper cần (`nvidia/cublas`, `nvidia/cudnn`,
            # CUDA 12.x) — KHÔNG đụng tới `nvidia/cu13` (CUDA 13, dành riêng cho onnxruntime-gpu) hay
            # `onnxruntime/capi` (chứa cả module C-extension Python, dlopen trực tiếp gây segfault đã
            # quan sát thực tế: nạp lẫn 2 bộ CUDA toolkit + extension Python qua ctypes làm tiến trình crash).
            import ctypes

            so_files: List[str] = []
            for d in added_dirs:
                norm_d = os.path.normpath(d).replace("\\", "/")
                if "/nvidia/cublas/" not in norm_d and "/nvidia/cudnn/" not in norm_d:
                    continue
                try:
                    for entry in sorted(os.listdir(d)):
                        full = os.path.join(d, entry)
                        if ".so" in entry and os.path.isfile(full) and not entry.endswith(".py"):
                            so_files.append(full)
                except OSError:
                    continue
            pending = so_files
            for _ in range(3):
                if not pending:
                    break
                still_pending = []
                for so_path in pending:
                    try:
                        ctypes.CDLL(so_path, mode=ctypes.RTLD_GLOBAL)
                    except OSError:
                        still_pending.append(so_path)
                if len(still_pending) == len(pending):
                    break
                pending = still_pending
    _cuda_dlls_bootstrapped = True
    return added_dirs


bootstrap_cuda_dll_directories()

# Khai báo cây thư mục chuẩn lưu trọng số AI cục bộ trong `apps/ai-service/models/`.
SERVICE_ROOT = Path(__file__).resolve().parent.parent.parent
MODELS_ROOT = SERVICE_ROOT / "models"

WHISPER_MODELS_DIR = MODELS_ROOT / "whisper"
PROCTORING_MODELS_DIR = MODELS_ROOT / "proctoring"
EMBEDDING_MODELS_DIR = MODELS_ROOT / "embeddings"
RERANKER_MODELS_DIR = MODELS_ROOT / "reranker"
ANALYTICS_MODELS_DIR = MODELS_ROOT / "analytics"
DROPOUT_LGBM_V2_PATH = ANALYTICS_MODELS_DIR / "dropout_lgbm_v2.txt"

# Đường dẫn file trọng số ONNX / MediaPipe Tasks cục bộ; cho phép đổi model YOLO qua `settings.PROCTOR_YOLO_MODEL`.
YUNET_ONNX_PATH = PROCTORING_MODELS_DIR / "face_detection_yunet_2023mar.onnx"
FACE_LANDMARKER_TASK_PATH = PROCTORING_MODELS_DIR / "face_landmarker.task"
ARCFACE_MBF_ONNX_PATH = PROCTORING_MODELS_DIR / "w600k_mbf.onnx"
SILERO_VAD_ONNX_PATH = PROCTORING_MODELS_DIR / "silero_vad.onnx"
YOLOV8N_ONNX_PATH = PROCTORING_MODELS_DIR / "yolov8n.onnx"
YOLO11S_ONNX_PATH = PROCTORING_MODELS_DIR / "yolo11s.onnx"
YOLO11M_ONNX_PATH = PROCTORING_MODELS_DIR / "yolo11m.onnx"
YOLO11N_PROCTOR_ONNX_PATH = PROCTORING_MODELS_DIR / "yolo11n_proctor.onnx"
YOLO11S_PROCTOR_ONNX_PATH = PROCTORING_MODELS_DIR / "yolo11s_proctor.onnx"
YOLO11M_PROCTOR_ONNX_PATH = PROCTORING_MODELS_DIR / "yolo11m_proctor.onnx"


def has_package(pkg_name: str) -> bool:
    """Kiểm tra nhanh một thư viện Python đã được cài đặt hay chưa mà KHÔNG cần import nặng vào RAM."""
    try:
        return importlib.util.find_spec(pkg_name) is not None
    except Exception:
        return False


def has_mediapipe_legacy_mesh() -> bool:
    """Kiểm tra gói `mediapipe` hiện tại có hỗ trợ API `mp.solutions.face_mesh` cũ hay không."""
    if not has_package("mediapipe"):
        return False
    try:
        import mediapipe as mp

        return hasattr(mp, "solutions") and hasattr(mp.solutions, "face_mesh")
    except Exception:
        return False


def has_mediapipe_face_landmarker() -> bool:
    """Kiểm tra Server có sẵn sàng chạy `MediaPipe 478 Face + Iris` (qua `Tasks FaceLandmarker` mới hoặc `solutions` cũ)."""
    if has_mediapipe_legacy_mesh():
        return True
    if not has_package("mediapipe"):
        return False
    if not (FACE_LANDMARKER_TASK_PATH.exists() and FACE_LANDMARKER_TASK_PATH.stat().st_size > 500_000):
        return False
    try:
        import mediapipe as mp

        return hasattr(mp, "tasks") and hasattr(mp.tasks, "vision") and hasattr(mp.tasks.vision, "FaceLandmarker")
    except Exception:
        return False


def resolve_onnx_providers(preferred_device: str | None = None) -> List[str]:
    """Tự động chọn danh sách ExecutionProvider cho ONNX Runtime (`CUDA` -> `CPU`) theo cấu hình `AI_DEVICE`."""
    global _ort_dlls_preloaded
    pref = (preferred_device or settings.AI_DEVICE or "auto").strip().lower()
    if pref == "cpu" or not has_package("onnxruntime"):
        return ["CPUExecutionProvider"]
    bootstrap_cuda_dll_directories()
    try:
        import onnxruntime as ort

        if not _ort_dlls_preloaded and hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls(directory="")
            except Exception:
                pass
            _ort_dlls_preloaded = True

        available = ort.get_available_providers()
        if pref in ("auto", "cuda", "gpu") and "CUDAExecutionProvider" in available:
            return ["CUDAExecutionProvider", "CPUExecutionProvider"]
    except Exception:
        pass
    return ["CPUExecutionProvider"]


def resolve_compute_device(preferred_device: str | None = None) -> str:
    """Xác định thiết bị tính toán thực tế (`cuda` hoặc `cpu`) dùng thống nhất cho ONNX và CTranslate2."""
    bootstrap_cuda_dll_directories()
    providers = resolve_onnx_providers(preferred_device)
    if "CUDAExecutionProvider" in providers:
        return "cuda"
    pref = (preferred_device or settings.AI_DEVICE or "auto").strip().lower()
    if pref in ("auto", "cuda", "gpu") and has_package("ctranslate2"):
        try:
            import ctranslate2

            if ctranslate2.get_cuda_device_count() > 0:
                return "cuda"
        except Exception:
            pass
    return "cpu"


def get_proctor_yolo_path(
    model_override: str | None = None, preferred_device: str | None = None
) -> Path:
    """Trả về đường dẫn file ONNX YOLO: ở chế độ `auto`, tự động ưu tiên bản Fine-tuned 4 lớp (`yolo11s_proctor.onnx`) nếu đã nạp."""
    configured = (model_override or settings.PROCTOR_YOLO_MODEL or "auto").strip()
    if configured.lower() == "auto":
        dev = resolve_compute_device(preferred_device)
        priority = (
            (
                YOLO11S_PROCTOR_ONNX_PATH,
                YOLO11M_PROCTOR_ONNX_PATH,
                YOLO11N_PROCTOR_ONNX_PATH,
                YOLO11S_ONNX_PATH,
                YOLOV8N_ONNX_PATH,
                YOLO11M_ONNX_PATH,
            )
            if dev == "cuda"
            else (
                YOLO11N_PROCTOR_ONNX_PATH,
                YOLO11S_PROCTOR_ONNX_PATH,
                YOLOV8N_ONNX_PATH,
                YOLO11S_ONNX_PATH,
                YOLO11M_PROCTOR_ONNX_PATH,
            )
        )
        for cand_path in priority:
            if cand_path.exists() and cand_path.stat().st_size > 1_000_000:
                return cand_path
        return YOLOV8N_ONNX_PATH

    cand = Path(configured)
    if cand.is_absolute():
        return cand
    return PROCTORING_MODELS_DIR / configured


def ensure_model_directories() -> None:
    """Đảm bảo 4 thư mục con lưu trọng số mô hình local luôn tồn tại trên ổ đĩa."""
    for d in (WHISPER_MODELS_DIR, PROCTORING_MODELS_DIR, EMBEDDING_MODELS_DIR, RERANKER_MODELS_DIR):
        d.mkdir(parents=True, exist_ok=True)


def warmup_core_ai_models() -> None:
    """Nạp NGAY (không lazy) các mô hình AI nặng nhất khi server khởi động, để demo/thi phỏng vấn
    chạy mượt ngay từ request đầu tiên, thay vì bị "đứng hình" (treo cả event loop) 1-2 phút khi
    lần đầu tải trọng số Embedding/Reranker/Whisper giữa lúc đang phục vụ người dùng.

    Mỗi mô hình được bọc `try/except` riêng: nếu một mô hình lỗi (thiếu VRAM, thiếu package),
    các mô hình còn lại vẫn tiếp tục nạp, không làm sập tiến trình khởi động server.
    """
    from ..rag.embedder import compute_semantic_embedding_1024
    from ..rag.reranker import rerank_candidates

    try:
        compute_semantic_embedding_1024("Khởi động mô hình Embedding ngữ nghĩa", 1024)
        logger.info("Warmup: Embedding model sẵn sàng")
    except Exception as exc:
        logger.warning("Warmup Embedding model thất bại, sẽ nạp lại khi có request đầu tiên", error=str(exc))

    try:
        rerank_candidates(
            "khởi động hệ thống",
            [{"title": "warmup", "content": "khởi động mô hình Cross-Encoder Reranker"}],
            top_k=1,
        )
        logger.info("Warmup: Reranker model sẵn sàng")
    except Exception as exc:
        logger.warning("Warmup Reranker model thất bại, sẽ nạp lại khi có request đầu tiên", error=str(exc))

    try:
        from ..live_copilot.asr_whisper import _get_whisper_model

        _get_whisper_model(language="vi")
        logger.info("Warmup: Whisper ASR model sẵn sàng")
    except Exception as exc:
        logger.warning("Warmup Whisper model thất bại, sẽ nạp lại khi có request đầu tiên", error=str(exc))


def _dir_has_files(directory: Path) -> bool:
    """Kiểm tra một thư mục model đã có file trọng số cache thực sự hay chưa (bỏ qua file ẩn như `.gitkeep`)."""
    if not directory.exists():
        return False
    return any(p.is_file() and not p.name.startswith(".") for p in directory.rglob("*"))


def get_models_registry_status(gemini_configured: bool | None = None) -> Dict[str, Any]:
    """Quét và tổng hợp báo cáo trạng thái toàn bộ runtime, thiết bị tính toán, trọng số local và pipeline AI."""
    ensure_model_directories()
    if gemini_configured is None:
        gemini_configured = has_any_valid_gemini_key()

    has_faster_whisper = has_package("faster_whisper")
    has_mediapipe = has_mediapipe_face_landmarker()
    has_cv2 = has_package("cv2")
    has_ort = has_package("onnxruntime")
    has_fastembed = has_package("fastembed")
    has_langgraph = has_package("langgraph")

    active_device = resolve_compute_device()
    ort_providers = resolve_onnx_providers()

    yolo_path = get_proctor_yolo_path(preferred_device=active_device)
    yunet_ready = YUNET_ONNX_PATH.exists() and YUNET_ONNX_PATH.stat().st_size > 50_000
    landmarker_ready = FACE_LANDMARKER_TASK_PATH.exists() and FACE_LANDMARKER_TASK_PATH.stat().st_size > 500_000
    yolo_ready = yolo_path.exists() and yolo_path.stat().st_size > 1_000_000
    whisper_cached = _dir_has_files(WHISPER_MODELS_DIR)
    whisper_vi_repo = (getattr(settings, "WHISPER_VI_MODEL", "") or "").strip()
    whisper_vi_slug = "models--" + whisper_vi_repo.strip("/").replace("/", "--") if whisper_vi_repo else ""
    whisper_vi_cached = bool(
        whisper_vi_repo
        and (WHISPER_MODELS_DIR / whisper_vi_slug / "snapshots").exists()
        and any((WHISPER_MODELS_DIR / whisper_vi_slug / "snapshots").rglob("model.bin"))
    )
    reranker_cached = _dir_has_files(RERANKER_MODELS_DIR)
    embedder_cached = _dir_has_files(EMBEDDING_MODELS_DIR)

    yolo_variants = {
        p.name: {
            "present": p.exists() and p.stat().st_size > 1_000_000,
            "sizeKb": round(p.stat().st_size / 1024, 1) if p.exists() else 0,
        }
        for p in (
            YOLO11N_PROCTOR_ONNX_PATH,
            YOLO11S_PROCTOR_ONNX_PATH,
            YOLO11M_PROCTOR_ONNX_PATH,
            YOLOV8N_ONNX_PATH,
            YOLO11S_ONNX_PATH,
            YOLO11M_ONNX_PATH,
        )
    }
    domain_keys = get_gemini_domain_key_status()

    return {
        "modelsRoot": str(MODELS_ROOT),
        "hardware": {
            "configuredDevice": settings.AI_DEVICE,
            "activeDevice": active_device,
            "onnxProviders": ort_providers,
        },
        "geminiDomains": domain_keys,
        "runtimes": {
            "opencv": has_cv2,
            "onnxruntime": has_ort,
            "mediapipe": has_mediapipe,
            "faster_whisper": has_faster_whisper,
            "fastembed": has_fastembed,
            "langgraph": has_langgraph,
            "gemini_multimodal": gemini_configured,
        },
        "weights": {
            "yunet_face_onnx": {
                "path": str(YUNET_ONNX_PATH),
                "present": yunet_ready,
                "sizeKb": round(YUNET_ONNX_PATH.stat().st_size / 1024, 1) if yunet_ready else 0,
            },
            "mediapipe_face_landmarker_task": {
                "path": str(FACE_LANDMARKER_TASK_PATH),
                "present": landmarker_ready,
                "sizeKb": round(FACE_LANDMARKER_TASK_PATH.stat().st_size / 1024, 1) if landmarker_ready else 0,
            },
            "yolo_prohibited_objects_onnx": {
                "configured": settings.PROCTOR_YOLO_MODEL,
                "model": yolo_path.name,
                "path": str(yolo_path),
                "inputSize": settings.PROCTOR_INPUT_SIZE,
                "present": yolo_ready,
                "sizeKb": round(yolo_path.stat().st_size / 1024, 1) if yolo_ready else 0,
                "variants": yolo_variants,
            },
            "faster_whisper_ctranslate2": {
                "modelSize": settings.WHISPER_MODEL_SIZE,
                "directory": str(WHISPER_MODELS_DIR),
                "cached": whisper_cached,
            },
            "phowhisper_vi_specialized": {
                "configuredRepo": whisper_vi_repo or None,
                "enabled": bool(whisper_vi_repo),
                "cached": whisper_vi_cached,
            },
            "cross_encoder_reranker_onnx": {
                "modelName": settings.RERANKER_MODEL_NAME,
                "directory": str(RERANKER_MODELS_DIR),
                "cached": reranker_cached,
            },
            "neural_bi_encoder_onnx": {
                "modelName": settings.EMBEDDING_MODEL_NAME,
                "directory": str(EMBEDDING_MODELS_DIR),
                "cached": embedder_cached,
            },
            "arcface_512_onnx": {
                "path": str(ARCFACE_MBF_ONNX_PATH),
                "present": ARCFACE_MBF_ONNX_PATH.exists() and ARCFACE_MBF_ONNX_PATH.stat().st_size > 1_000_000,
                "sizeKb": round(ARCFACE_MBF_ONNX_PATH.stat().st_size / 1024, 1) if ARCFACE_MBF_ONNX_PATH.exists() else 0,
            },
            "silero_vad_onnx": {
                "path": str(SILERO_VAD_ONNX_PATH),
                "present": SILERO_VAD_ONNX_PATH.exists() and SILERO_VAD_ONNX_PATH.stat().st_size > 100_000,
                "sizeKb": round(SILERO_VAD_ONNX_PATH.stat().st_size / 1024, 1) if SILERO_VAD_ONNX_PATH.exists() else 0,
            },
            "dropout_lightgbm_v2": {
                "path": str(DROPOUT_LGBM_V2_PATH),
                "present": DROPOUT_LGBM_V2_PATH.exists() and DROPOUT_LGBM_V2_PATH.stat().st_size > 10_000,
                "sizeKb": round(DROPOUT_LGBM_V2_PATH.stat().st_size / 1024, 1) if DROPOUT_LGBM_V2_PATH.exists() else 0,
            },
        },
        "activePipelines": {
            "speechAsr": (
                (
                    f"PHOWHISPER_VI_{active_device.upper()}_PLUS_MULTILINGUAL_FALLBACK"
                    if whisper_vi_repo
                    else f"FASTER_WHISPER_{settings.WHISPER_MODEL_SIZE.upper()}_{active_device.upper()}"
                )
                if has_faster_whisper
                else ("GEMINI_AUDIO_AND_VAD" if gemini_configured else "ACOUSTIC_VAD_VTT_SYNC")
            ),
            "topicAndSummary": "TEXTTILING_COSINE_SHIFT_AND_MMR_EXTRACTIVE",
            "embeddingBiEncoder": (
                f"FASTEMBED_ONNX_{settings.EMBEDDING_MODEL_NAME}"
                if has_fastembed
                else "SIGNED_FEATURE_HASH_FALLBACK_1024"
            ),
            "ragRetrieval": (
                "PGVECTOR_HNSW_BM25_RRF_PLUS_ONNX_CROSS_ENCODER"
                if has_fastembed
                else "PGVECTOR_HNSW_BM25_RRF_PLUS_CALIBRATED_CROSS_SCORER"
            ),
            "agentOrchestration": (
                "LANGGRAPH_NATIVE_CRAG_STATEGRAPH"
                if has_langgraph
                else "BUILT_IN_DETERMINISTIC_CRAG_STATEGRAPH"
            ),
            "proctoringEdgeTier1": (
                "MEDIAPIPE_SOLVEPNP_PLUS_YOLO_ONNX"
                if (has_mediapipe and yolo_ready and has_ort)
                else (
                    "OPENCV_YUNET_SOLVEPNP_PLUS_YOLO_ONNX"
                    if (has_cv2 and yunet_ready and yolo_ready and has_ort)
                    else ("OPENCV_CASCADE_SOLVEPNP_CV" if has_cv2 else "HEURISTIC_FRAME_GUARD")
                )
            ),
            "proctoringCloudTier2": (
                "GEMINI_VISION_ESCALATION_ACTIVE" if gemini_configured else "LOCAL_CV_VERDICT_ONLY"
            ),
            "dropoutEarlyWarning": (
                "LIGHTGBM_MONOTONE_PLUS_EXACT_TREESHAP_V2"
                if (has_package("lightgbm") and DROPOUT_LGBM_V2_PATH.exists())
                else "MULTI_FEATURE_DOMAIN_HEURISTIC_V1"
            ),
        },
    }

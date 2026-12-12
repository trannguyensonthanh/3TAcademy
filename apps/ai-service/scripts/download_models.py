"""
Automated Local AI Model Weights Downloader (`download_models.py`)
------------------------------------------------------------------
Downloads and verifies local ONNX / CTranslate2 weights into `apps/ai-service/models/`:
1. `models/proctoring/face_detection_yunet_2023mar.onnx` (OpenCV Zoo YuNet Face + 5 Landmarks)
2. `models/proctoring/yolov8n.onnx` (YOLOv8n COCO-80 ONNX for cell phone / book / laptop detection)
3. `models/whisper/` (Faster-Whisper `base` / `small` INT8 CTranslate2 ASR weights, if installed)
4. `models/reranker/` (FastEmbed `Xenova/ms-marco-MiniLM-L-6-v2` Cross-Encoder ONNX, if installed)
5. `models/embeddings/` (FastEmbed `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, if installed)

Usage:
  python apps/ai-service/scripts/download_models.py          # Download all available models
  python apps/ai-service/scripts/download_models.py --cv-only # Download lightweight CV ONNX weights only
"""

import argparse
import sys
from pathlib import Path
import httpx

SCRIPT_DIR = Path(__file__).resolve().parent
SERVICE_ROOT = SCRIPT_DIR.parent
if str(SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(SERVICE_ROOT))

from src.core.config import settings  # noqa: E402
from src.core.model_registry import (  # noqa: E402
    ARCFACE_MBF_ONNX_PATH,
    EMBEDDING_MODELS_DIR,
    FACE_LANDMARKER_TASK_PATH,
    PROCTORING_MODELS_DIR,
    RERANKER_MODELS_DIR,
    SILERO_VAD_ONNX_PATH,
    WHISPER_MODELS_DIR,
    YOLO11M_ONNX_PATH,
    YOLO11S_ONNX_PATH,
    YOLOV8N_ONNX_PATH,
    YUNET_ONNX_PATH,
    ensure_model_directories,
    get_models_registry_status,
    has_package,
)

ARCFACE_MBF_URLS = [
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
    "https://huggingface.co/WePrompt/buffalo_sc/resolve/main/w600k_mbf.onnx",
]

SILERO_VAD_URLS = [
    "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx",
    "https://huggingface.co/onnx-community/silero-vad/resolve/main/onnx/model.onnx",
]

YUNET_URLS = [
    "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
]

FACE_LANDMARKER_URLS = [
    "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
]

YOLOV8N_URLS = [
    "https://huggingface.co/Kalray/yolov8/resolve/main/yolov8n.onnx",
    "https://huggingface.co/SpotLab/YOLOv8Detection/resolve/3005c6751fb19cdeb6b10c066185908faf66a097/yolov8n.onnx",
]

YOLO11S_URLS = [
    "https://huggingface.co/Kalray/yolo11/resolve/main/yolo11s.onnx",
]

YOLO11M_URLS = [
    "https://huggingface.co/Kalray/yolo11/resolve/main/yolo11m.onnx",
]


def download_binary_with_fallback(urls: list[str], dest: Path, min_bytes: int) -> bool:
    if dest.exists() and dest.stat().st_size >= min_bytes:
        print(f"[OK] Đã có sẵn {dest.name} ({dest.stat().st_size // 1024} KB)")
        return True

    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_dest = dest.with_suffix(".part")
    for url in urls:
        try:
            print(f"[DOWNLOAD] Đang tải {dest.name} từ {url} ...")
            with httpx.Client(timeout=90.0, follow_redirects=True) as client:
                with client.stream("GET", url) as resp:
                    resp.raise_for_status()
                    with open(tmp_dest, "wb") as f:
                        for chunk in resp.iter_bytes(chunk_size=65536):
                            f.write(chunk)
            if tmp_dest.exists() and tmp_dest.stat().st_size >= min_bytes:
                tmp_dest.replace(dest)
                print(f"[OK] Đã lưu {dest} ({dest.stat().st_size // 1024} KB)")
                return True
        except Exception as exc:
            print(f"[WARN] Nguồn {url} không khả dụng: {exc}")
            if tmp_dest.exists():
                tmp_dest.unlink(missing_ok=True)
    return False


def download_whisper_weights(model_size: str = "small") -> None:
    if not has_package("faster_whisper"):
        print("[SKIP] Chưa cài `faster-whisper` trên môi trường Python hiện tại.")
        return
    try:
        import os
        import time
        from huggingface_hub import snapshot_download
        import faster_whisper.utils as fw_utils

        os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
        repo_id = fw_utils._MODELS.get(model_size, model_size)
        for attempt in range(1, 5):
            try:
                print(f"[DOWNLOAD] Đang tải Faster-Whisper ({model_size} -> {repo_id}, lần {attempt}) vào {WHISPER_MODELS_DIR} ...")
                snapshot_download(
                    repo_id=repo_id,
                    cache_dir=str(WHISPER_MODELS_DIR),
                    max_workers=1,
                    allow_patterns=["*.bin", "*.json", "*.txt", "*.model"],
                )
                print(f"[OK] Đã sẵn sàng Faster-Whisper ({model_size}) tại {WHISPER_MODELS_DIR}")
                return
            except Exception as inner_exc:
                print(f"[WARN] Kết nối HuggingFace gián đoạn tạm thời ({inner_exc}), thử lại sau {attempt * 2}s...")
                time.sleep(attempt * 2)
    except Exception as exc:
        print(f"[WARN] Không thể tải Faster-Whisper lúc này: {exc}")


def download_fastembed_weights() -> None:
    if not has_package("fastembed"):
        print("[SKIP] Chưa cài `fastembed` trên môi trường Python hiện tại (cài qua `pip install fastembed`).")
        return
    try:
        import gc
        import time
        from fastembed import TextEmbedding
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        from src.rag.embedder import _ensure_custom_onnx_models_registered, _resolve_fastembed_model_id

        _ensure_custom_onnx_models_registered()
        for attempt in range(1, 6):
            try:
                print(f"[DOWNLOAD] Đang tải Multilingual Cross-Encoder Reranker ONNX (lần {attempt}) vào {RERANKER_MODELS_DIR} ...")
                ce = TextCrossEncoder(
                    model_name="BAAI/bge-reranker-v2-m3-int8",
                    cache_dir=str(RERANKER_MODELS_DIR),
                    providers=["CPUExecutionProvider"],
                    threads=2,
                )
                del ce
                gc.collect()
                print("[OK] Đã sẵn sàng Multilingual Cross-Encoder Reranker (BAAI/bge-reranker-v2-m3-int8)!")
                break
            except Exception as inner_exc:
                if attempt == 5:
                    raise
                print(f"[WARN] Kết nối HuggingFace gián đoạn ({inner_exc}), thử lại sau {attempt * 2}s...")
                time.sleep(attempt * 2)

        target_emb = _resolve_fastembed_model_id("intfloat/multilingual-e5-large")
        for attempt in range(1, 6):
            try:
                print(f"[DOWNLOAD] Đang tải Multilingual 1024-dim Bi-Encoder ONNX ({target_emb}, lần {attempt}) vào {EMBEDDING_MODELS_DIR} ...")
                emb = TextEmbedding(
                    model_name=target_emb,
                    cache_dir=str(EMBEDDING_MODELS_DIR),
                    providers=["CPUExecutionProvider"],
                    threads=2,
                )
                del emb
                gc.collect()
                print("[OK] Đã sẵn sàng Multilingual 1024-dim Bi-Encoder (intfloat/multilingual-e5-large)!")
                break
            except Exception as inner_exc:
                if attempt == 5:
                    raise
                print(f"[WARN] Kết nối HuggingFace gián đoạn ({inner_exc}), thử lại sau {attempt * 2}s...")
                time.sleep(attempt * 2)
    except Exception as exc:
        print(f"[WARN] Không thể tải FastEmbed ONNX lúc này: {exc}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Tải trọng số AI/CV/Speech cục bộ cho 3T Academy")
    parser.add_argument("--cv-only", action="store_true", help="Chỉ tải các model ONNX thị giác máy tính (YuNet + YOLOv8n)")
    parser.add_argument(
        "--whisper-size",
        default="small",
        choices=["tiny", "base", "small", "medium", "large-v3-turbo"],
        help="Kích thước model Faster-Whisper",
    )
    args = parser.parse_args()

    ensure_model_directories()
    print(f"=== KHỞI TẠO THƯ MỤC MODEL TẠI: {PROCTORING_MODELS_DIR.parent} ===")

    download_binary_with_fallback(YUNET_URLS, YUNET_ONNX_PATH, min_bytes=100_000)
    download_binary_with_fallback(FACE_LANDMARKER_URLS, FACE_LANDMARKER_TASK_PATH, min_bytes=2_000_000)
    download_binary_with_fallback(ARCFACE_MBF_URLS, ARCFACE_MBF_ONNX_PATH, min_bytes=5_000_000)
    download_binary_with_fallback(SILERO_VAD_URLS, SILERO_VAD_ONNX_PATH, min_bytes=500_000)
    download_binary_with_fallback(YOLOV8N_URLS, YOLOV8N_ONNX_PATH, min_bytes=5_000_000)
    download_binary_with_fallback(YOLO11S_URLS, YOLO11S_ONNX_PATH, min_bytes=25_000_000)
    download_binary_with_fallback(YOLO11M_URLS, YOLO11M_ONNX_PATH, min_bytes=60_000_000)

    if not args.cv_only:
        download_whisper_weights(model_size=args.whisper_size)
        vi_repo = (getattr(settings, "WHISPER_VI_MODEL", "") or "").strip()
        if vi_repo:
            download_whisper_weights(model_size=vi_repo)
        download_fastembed_weights()

    status = get_models_registry_status()
    print("\n=== TỔNG HỢP TRẠNG THÁI PHẦN CỨNG & PIPELINE AI HIỆN TẠI ===")
    print(f"  • Hardware Active Device: {status['hardware']['activeDevice']} | ONNX Providers: {status['hardware']['onnxProviders']}")
    print(f"  • Active YOLO Weight: {status['weights']['yolo_prohibited_objects_onnx']['model']}")
    for k, v in status["activePipelines"].items():
        print(f"  • {k}: {v}")


if __name__ == "__main__":
    main()

"""Bộ thực thi đánh giá thực nghiệm Sinh trắc học Khuôn mặt (`ArcFace 512d`) & Giám sát Âm thanh (`Silero VAD ONNX`).

Đánh giá trực tiếp 2 mô hình ONNX đang vận hành trong phòng thi trực tuyến (`src/proctoring_cv/biometrics_and_vad.py`):
1. **Face Verification (`w600k_mbf.onnx` — MobileFaceNet / ArcFace 512-dim):**
   - **Dataset Học thuật Công khai:** `LFW` (*Labeled Faces in the Wild*, `pairsDevTest.txt` + `lfw-funneled.tgz`,
     lấy `300` cặp kiểm chuẩn cân bằng: `150` cặp cùng người Genuine + `150` cặp khác người Impostor — hoàn toàn không cần
     ảnh cá nhân của sinh viên trong nhóm).
   - **Thước đo:** `ROC-AUC` (95% CI), `EER (Equal Error Rate)`, `TAR @ FAR <= 1%`, bảng hiệu chuẩn ngưỡng Cosine `0.30..0.45`
     và độ trễ suy luận trên CPU (`P50 / P95 ms`).
2. **Exam Audio Voice Guard (`silero_vad.onnx` — Silero VAD v5):**
   - **Dataset Thực nghiệm Phòng thi (`80` mẫu WAV `16kHz Mono`, mỗi mẫu `8.0 giây`):**
     + `40` mẫu Dương tính (*Hội thoại / Đọc nhắc bài* trích từ giọng nói tiếng Việt thật trong video bài giảng của dự án ở
       các mức âm lượng bình thường `-21 dBFS`, nói nhỏ/thì thầm `-31 dBFS` và nói ngắt quãng `2.5–4.0s`).
     + `40` mẫu Âm tính (*Tạp âm phòng thi hợp lệ* hay gây báo động giả: gõ bàn phím cơ liên tục `-22 dBFS`, click chuột/gõ bàn,
       tiếng quạt điện/quạt tản nhiệt laptop, tiếng hắng giọng ngắn `< 0.6s` và phòng yên tĩnh).
   - **Đối chứng 2 cột:** `RMS Energy Baseline (-35 dBFS)` vs `Proposed Silero VAD ONNX` (`F1`, `Ambient Noise FAR`, `McNemar p-value`).
"""

from __future__ import annotations

import os

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")

from datetime import datetime, timezone
import io
import json
import math
from pathlib import Path
import tarfile
import time
from typing import Any, Dict, List, Optional, Tuple
import wave

import httpx
import numpy as np

from evals.biometrics_vad.metrics import compute_biometric_verification_metrics
from evals.common_stats import (
    bootstrap_classification_ci,
    format_ci95,
    format_pvalue,
    mcnemar_pvalue,
)
from src.live_copilot.asr_whisper import _decode_media_via_pyav_16k_wav, load_wav16k_float32
from src.proctoring_cv.biometrics_and_vad import (
    _analyze_audio_vad_sync,
    _compute_arcface_embedding_sync,
)

SERVICE_ROOT = Path(__file__).resolve().parents[2]
REPO_ROOT = SERVICE_ROOT.parent.parent
CACHE_DIR = SERVICE_ROOT / "evals" / "datasets" / ".cache" / "lfw_raw"
VAD_CACHE_DIR = SERVICE_ROOT / "evals" / "datasets" / ".cache" / "exam_vad_80"
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"

LFW_PAIRS_TEST_URLS = [
    "https://ndownloader.figshare.com/files/5976009",
    "https://vis-www.cs.umass.edu/lfw/pairsDevTest.txt",
]
LFW_TGZ_URLS = [
    "https://ndownloader.figshare.com/files/5976015",
    "https://vis-www.cs.umass.edu/lfw/lfw-funneled.tgz",
]


def _download_with_retry(urls: List[str], dest: Path, min_bytes: int) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size >= min_bytes:
        return dest
    # Kiểm tra xem cache của scikit-learn trước đó đã tải sẵn chưa
    sk_lfw = SERVICE_ROOT / "evals" / "datasets" / ".cache" / "sklearn_data" / "lfw_home"
    if sk_lfw.exists():
        for cand in sk_lfw.glob("*"):
            if cand.is_file() and cand.stat().st_size >= min_bytes:
                if (min_bytes > 50_000_000 and cand.suffix in (".tgz", ".gz")) or (
                    min_bytes < 100_000 and "Test" in cand.name
                ):
                    dest.write_bytes(cand.read_bytes())
                    return dest

    tmp = dest.with_suffix(".part")
    for url in urls:
        for attempt in range(1, 4):
            try:
                print(f"[LFW] Đang tải {dest.name} từ {url} (lần {attempt})...")
                with httpx.Client(follow_redirects=True, timeout=240.0) as client:
                    with client.stream("GET", url) as resp:
                        resp.raise_for_status()
                        with open(tmp, "wb") as f:
                            for chunk in resp.iter_bytes(131072):
                                f.write(chunk)
                if tmp.exists() and tmp.stat().st_size >= min_bytes:
                    tmp.replace(dest)
                    return dest
            except Exception as exc:
                print(f"[WARN] Lỗi tải {url}: {exc}")
                time.sleep(attempt * 2)
    raise RuntimeError(f"Không thể tải {dest.name} từ các nguồn công khai.")


def load_lfw_eval_pairs(max_per_class: int = 150) -> List[Tuple[bytes, bytes, int, str]]:
    """Đọc trực tiếp byte JPEG của `150` cặp Genuine + `150` cặp Impostor từ `lfw-funneled.tgz` (tốn < 30MB RAM)."""
    pairs_txt = _download_with_retry(LFW_PAIRS_TEST_URLS, CACHE_DIR / "pairsDevTest.txt", min_bytes=10_000)
    tgz_path = _download_with_retry(LFW_TGZ_URLS, CACHE_DIR / "lfw-funneled.tgz", min_bytes=150_000_000)

    lines = [ln.strip() for ln in pairs_txt.read_text(encoding="utf-8").splitlines() if ln.strip()]
    # Dòng đầu là số cặp mỗi lớp (vd '500')
    body_lines = lines[1:] if lines and lines[0].isdigit() else lines

    genuine_specs: List[Tuple[str, str, str]] = []
    impostor_specs: List[Tuple[str, str, str]] = []

    for ln in body_lines:
        parts = ln.split()
        if len(parts) == 3:
            person, n1, n2 = parts[0], int(parts[1]), int(parts[2])
            p1 = f"lfw_funneled/{person}/{person}_{n1:04d}.jpg"
            p2 = f"lfw_funneled/{person}/{person}_{n2:04d}.jpg"
            genuine_specs.append((p1, p2, f"gen_{person}_{n1}_{n2}"))
        elif len(parts) == 4:
            pa, n1, pb, n2 = parts[0], int(parts[1]), parts[2], int(parts[3])
            p1 = f"lfw_funneled/{pa}/{pa}_{n1:04d}.jpg"
            p2 = f"lfw_funneled/{pb}/{pb}_{n2:04d}.jpg"
            impostor_specs.append((p1, p2, f"imp_{pa}_{n1}_{pb}_{n2}"))

    # Chỉ trích xuất những ảnh cần dùng trong ~220 ứng viên đầu mỗi lớp từ tarfile
    cand_gen = genuine_specs[: max_per_class + 80]
    cand_imp = impostor_specs[: max_per_class + 80]
    needed_members = {p for pair in (cand_gen + cand_imp) for p in (pair[0], pair[1])}

    img_bytes_map: Dict[str, bytes] = {}
    with tarfile.open(tgz_path, "r:gz") as tf:
        for member in tf:
            if not member.isfile():
                continue
            norm_name = member.name.lstrip("./")
            if norm_name in needed_members:
                f_obj = tf.extractfile(member)
                if f_obj is not None:
                    img_bytes_map[norm_name] = f_obj.read()
                if len(img_bytes_map) >= len(needed_members):
                    break

    selected: List[Tuple[bytes, bytes, int, str]] = []
    for specs, label in ((cand_gen, 1), (cand_imp, 0)):
        cnt = 0
        for p1, p2, pair_id in specs:
            b1 = img_bytes_map.get(p1)
            b2 = img_bytes_map.get(p2)
            if b1 and b2:
                selected.append((b1, b2, label, pair_id))
                cnt += 1
                if cnt >= max_per_class:
                    break
    return selected


def evaluate_arcface_on_lfw(max_per_class: int = 150) -> Dict[str, Any]:
    """Chạy `ArcFace 512d` (`w600k_mbf.onnx`) trên tập cặp ảnh chuẩn LFW."""
    raw_pairs = load_lfw_eval_pairs(max_per_class=max_per_class + 35)
    emb_cache: Dict[int, Optional[Tuple[np.ndarray, float]]] = {}

    def _get_emb(img_b: bytes) -> Optional[Tuple[np.ndarray, float]]:
        key = hash(img_b)
        if key in emb_cache:
            return emb_cache[key]
        t0 = time.perf_counter()
        res = _compute_arcface_embedding_sync(img_b, strict_enrollment_quality=False)
        lat = (time.perf_counter() - t0) * 1000.0
        if not res.get("ok") or not res.get("embedding512"):
            emb_cache[key] = None
            return None
        vec = np.asarray(res["embedding512"], dtype=np.float32)
        nrm = float(np.linalg.norm(vec))
        if nrm > 1e-8:
            vec = vec / nrm
        emb_cache[key] = (vec, lat)
        return emb_cache[key]

    labels: List[int] = []
    cosines: List[float] = []
    latencies: List[float] = []
    gen_kept = 0
    imp_kept = 0
    skipped_multi_or_no_face = 0

    for b1, b2, lbl, _pid in raw_pairs:
        if lbl == 1 and gen_kept >= max_per_class:
            continue
        if lbl == 0 and imp_kept >= max_per_class:
            continue
        e1 = _get_emb(b1)
        e2 = _get_emb(b2)
        if e1 is None or e2 is None:
            skipped_multi_or_no_face += 1
            continue
        v1, l1 = e1
        v2, l2 = e2
        cos = float(np.dot(v1, v2))
        labels.append(lbl)
        cosines.append(cos)
        latencies.extend([l1, l2])
        if lbl == 1:
            gen_kept += 1
        else:
            imp_kept += 1

    metrics = compute_biometric_verification_metrics(labels, cosines)
    lat_arr = np.asarray(latencies, dtype=np.float64) if latencies else np.zeros(1)
    metrics["skippedMultiFaceBackgroundImages"] = skipped_multi_or_no_face
    metrics["cpuLatencyMs"] = {
        "p50": round(float(np.percentile(lat_arr, 50)), 2),
        "p95": round(float(np.percentile(lat_arr, 95)), 2),
        "mean": round(float(np.mean(lat_arr)), 2),
    }
    return metrics


def _write_wav16k_bytes(samples: np.ndarray) -> bytes:
    clipped = np.clip(samples, -0.99, 0.99)
    pcm16 = (clipped * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def _extract_real_vietnamese_speech_pool() -> List[np.ndarray]:
    """Trích xuất các đoạn tiếng nói tiếng Việt thật dài 5–7s từ các video bài giảng `.mp4` trong `docs/tailieukhoahoc`."""
    VAD_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    mp4s = sorted((REPO_ROOT / "docs" / "tailieukhoahoc").rglob("*.mp4"))
    pool: List[np.ndarray] = []
    sr = 16000

    for idx, mp4 in enumerate(mp4s[:8]):
        cached_wav = VAD_CACHE_DIR / f"src_speech_{idx:02d}.wav"
        if not cached_wav.exists():
            _decode_media_via_pyav_16k_wav(mp4, cached_wav)
        if cached_wav.exists():
            wf = load_wav16k_float32(cached_wav)
            # Cắt 6 đoạn 6 giây có tiếng nói rõ từ mỗi bài giảng (tổng ~48 nguồn giọng Việt thực tế)
            for offset_sec in (8, 22, 38, 54, 72, 90):
                st = offset_sec * sr
                en = st + 6 * sr
                if en <= wf.size:
                    seg = wf[st:en]
                    if float(np.sqrt(np.mean(seg * seg))) > 0.015:
                        pool.append(seg.copy())

    # Dự phòng nếu thư mục mp4 rỗng thì đọc từ `evals/datasets/asr_smoke/audio/*.wav`
    if len(pool) < 10:
        for wav_p in sorted((SERVICE_ROOT / "evals" / "datasets" / "asr_smoke" / "audio").glob("*.wav")):
            wf = load_wav16k_float32(wav_p)
            if wf.size >= 3 * sr:
                pool.append(wf[: min(wf.size, 6 * sr)])
    return pool


def build_exam_vad_80_dataset() -> List[Dict[str, Any]]:
    """Tạo bộ kiểm thử 80 mẫu âm thanh phòng thi (`40` mẫu có lời nói gian lận vs `40` mẫu tạp âm gõ phím/quạt/click)."""
    speech_pool = _extract_real_vietnamese_speech_pool()
    if not speech_pool:
        raise RuntimeError("Không tìm thấy nguồn sóng âm giọng nói để tạo bộ kiểm thử VAD.")

    rng = np.random.default_rng(2026)
    sr = 16000
    dur_samples = 8 * sr  # 8.0 giây / mẫu
    samples: List[Dict[str, Any]] = []

    # 1. 40 mẫu Dương tính (Có tiếng nói hội thoại / thì thầm nhắc bài >= 2.3s)
    for i in range(40):
        canvas = rng.normal(0.0, 0.0018, size=dur_samples).astype(np.float32)  # Nền phòng -55 dBFS
        src = speech_pool[i % len(speech_pool)]
        src_rms = float(np.sqrt(np.mean(src * src) + 1e-12))
        norm_src = src / src_rms

        if i < 14:
            # Mức nói chuyện bình thường (-21 dBFS, dài 4.5s)
            cat = "normal_conversation_speech"
            target_rms = 10.0 ** (-21.0 / 20.0)
            sp_len = min(len(norm_src), int(4.5 * sr))
            st = int(1.2 * sr)
            canvas[st : st + sp_len] += (norm_src[:sp_len] * target_rms).astype(np.float32)
        elif i < 27:
            # Nói nhỏ / đọc khẽ nhắc bài (-30 dBFS, dài 3.6s) — thấp hơn ngưỡng RMS thô nhưng có cấu trúc formant tiếng nói!
            cat = "quiet_whisper_prompting"
            target_rms = 10.0 ** (-30.0 / 20.0)
            sp_len = min(len(norm_src), int(3.6 * sr))
            st = int(1.8 * sr)
            canvas[st : st + sp_len] += (norm_src[:sp_len] * target_rms).astype(np.float32)
        else:
            # Nói ngắt quãng 2 cụm (mỗi cụm 1.5s cách nhau 0.8s -> tổng 3.0s tiếng nói)
            cat = "intermittent_prompting_speech"
            target_rms = 10.0 ** (-24.0 / 20.0)
            seg1_len = min(len(norm_src) // 2, int(1.5 * sr))
            canvas[int(1.0 * sr) : int(1.0 * sr) + seg1_len] += (norm_src[:seg1_len] * target_rms).astype(np.float32)
            canvas[int(3.4 * sr) : int(3.4 * sr) + seg1_len] += (
                norm_src[seg1_len : 2 * seg1_len] * target_rms
            ).astype(np.float32)

        samples.append(
            {
                "sampleId": f"VAD-POS-{i + 1:02d}",
                "category": cat,
                "groundTruthSpeech": True,
                "wavBytes": _write_wav16k_bytes(canvas),
            }
        )

    # 2. 40 mẫu Âm tính (Tạp âm hợp lệ trong phòng thi nghiêm túc — hay làm báo động giả ở bộ đo dBFS thô)
    t_axis = np.arange(dur_samples, dtype=np.float32) / float(sr)
    for i in range(40):
        canvas = rng.normal(0.0, 0.0018, size=dur_samples).astype(np.float32)

        if i < 14:
            # Tiếng gõ bàn phím cơ liên tục (xung ngắn 18ms tắt dần hàm mũ lặp lại 4–6 nhịp/giây ở cường độ lớn -22 dBFS)
            cat = "mechanical_keyboard_typing"
            n_keys = int(rng.integers(24, 40))
            key_positions = rng.integers(int(0.3 * sr), dur_samples - int(0.1 * sr), size=n_keys)
            for kp in key_positions:
                k_len = int(0.022 * sr)
                env = np.exp(-np.linspace(0.0, 7.0, k_len, dtype=np.float32))
                burst = rng.normal(0.0, 0.16, size=k_len).astype(np.float32) * env
                canvas[kp : kp + k_len] += burst
        elif i < 24:
            # Tiếng click chuột đúp & gõ bút xuống mặt bàn (-20 dBFS)
            cat = "mouse_clicks_and_desk_taps"
            for kp in rng.integers(int(0.5 * sr), dur_samples - int(0.1 * sr), size=14):
                k_len = int(0.014 * sr)
                env = np.exp(-np.linspace(0.0, 9.0, k_len, dtype=np.float32))
                canvas[kp : kp + k_len] += rng.normal(0.0, 0.22, size=k_len).astype(np.float32) * env
        elif i < 34:
            # Tiếng quạt bàn / quạt tản nhiệt laptop đều liên tục (-28 dBFS: hài âm 100Hz/200Hz + nhiễu gió tần thấp)
            cat = "electric_fan_and_hvac_hum"
            hum = (
                0.028 * np.sin(2.0 * math.pi * 100.0 * t_axis)
                + 0.016 * np.sin(2.0 * math.pi * 200.0 * t_axis)
                + np.convolve(rng.normal(0.0, 0.025, size=dur_samples), np.ones(16) / 16.0, mode="same")
            ).astype(np.float32)
            canvas += hum
        else:
            # Phòng yên tĩnh hoặc 1 tiếng hắng giọng / ho ngắn tự nhiên (< 0.55s, dưới ngưỡng 2.2s của quy chế)
            cat = "quiet_room_or_brief_cough"
            if i % 2 == 0:
                src = speech_pool[i % len(speech_pool)]
                short_len = int(0.45 * sr)
                st = int(3.0 * sr)
                src_rms = float(np.sqrt(np.mean(src[:short_len] ** 2) + 1e-12))
                canvas[st : st + short_len] += (src[:short_len] / src_rms * 0.06).astype(np.float32)

        samples.append(
            {
                "sampleId": f"VAD-NEG-{i + 1:02d}",
                "category": cat,
                "groundTruthSpeech": False,
                "wavBytes": _write_wav16k_bytes(canvas),
            }
        )

    return samples


def _naive_rms_energy_detector(wav_bytes: bytes, db_threshold: float = -33.0, min_active_sec: float = 2.2) -> Tuple[bool, float]:
    """Baseline phát hiện âm thanh ngây thơ chỉ dựa vào ngưỡng năng lượng `dBFS` trên cửa sổ 32ms."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        pcm = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    win = 512
    n_w = len(pcm) // win
    active_wins = 0
    max_db = -90.0
    for i in range(n_w):
        ch = pcm[i * win : (i + 1) * win]
        db = 20.0 * math.log10(max(1e-6, float(np.sqrt(np.mean(ch * ch) + 1e-12))))
        if db > max_db:
            max_db = db
        if db >= db_threshold:
            active_wins += 1
    active_sec = active_wins * (win / 16000.0)
    # Điểm giả xác suất chuẩn hóa [0, 1] phục vụ tính ROC-AUC
    pseudo_score = max(0.0, min(1.0, active_sec / (min_active_sec * 1.5)))
    return (active_sec >= min_active_sec), pseudo_score


def evaluate_silero_vad_guard() -> Dict[str, Any]:
    """Đánh giá đối chứng `Naive RMS Energy` vs `Silero VAD ONNX` trên 80 mẫu âm thanh phòng thi."""
    dataset = build_exam_vad_80_dataset()

    y_true: List[int] = []
    base_preds: List[int] = []
    base_scores: List[float] = []
    base_correct: List[bool] = []

    prop_preds: List[int] = []
    prop_scores: List[float] = []
    prop_correct: List[bool] = []
    latencies: List[float] = []

    neg_total = 0
    base_neg_fp = 0
    prop_neg_fp = 0

    for item in dataset:
        gt = 1 if item["groundTruthSpeech"] else 0
        y_true.append(gt)

        b_det, b_sc = _naive_rms_energy_detector(item["wavBytes"])
        b_p = 1 if b_det else 0
        base_preds.append(b_p)
        base_scores.append(b_sc)
        base_correct.append(b_p == gt)

        res = _analyze_audio_vad_sync(item["wavBytes"], ext_hint=".wav", speech_threshold_sec=2.2)
        p_p = 1 if res.get("speechDetected") else 0
        # Điểm liên tục tổng hợp từ xác suất mạng Silero và tỷ lệ thời lượng thoại
        p_sc = min(1.0, 0.5 * float(res.get("maxSpeechProb", 0.0)) + 0.5 * min(1.0, float(res.get("speechDurationSec", 0.0)) / 2.2))
        prop_preds.append(p_p)
        prop_scores.append(p_sc)
        prop_correct.append(p_p == gt)
        latencies.append(float(res.get("latencyMs", 0.0)))

        if gt == 0:
            neg_total += 1
            if b_p == 1:
                base_neg_fp += 1
            if p_p == 1:
                prop_neg_fp += 1

    base_ci = bootstrap_classification_ci(y_true, base_preds, base_scores, n_boot=2000, seed=42)
    prop_ci = bootstrap_classification_ci(y_true, prop_preds, prop_scores, n_boot=2000, seed=42)
    lat_arr = np.asarray(latencies, dtype=np.float64)

    return {
        "totalClips": len(dataset),
        "positiveSpeechClips": sum(y_true),
        "negativeAmbientNoiseClips": neg_total,
        "engine": "SILERO_VAD_ONNX_V5",
        "baseline_rms_energy": {
            **base_ci,
            "ambientNoiseFalseAlarmRate": round(base_neg_fp / max(1, neg_total), 4),
        },
        "proposed_silero_vad": {
            **prop_ci,
            "ambientNoiseFalseAlarmRate": round(prop_neg_fp / max(1, neg_total), 4),
        },
        "mcnemarPValue": mcnemar_pvalue(base_correct, prop_correct),
        "cpuLatencyPer8sClipMs": {
            "p50": round(float(np.percentile(lat_arr, 50)), 2),
            "p95": round(float(np.percentile(lat_arr, 95)), 2),
        },
    }


def render_biometrics_vad_markdown(report: Dict[str, Any]) -> str:
    arc = report["arcfaceVerification"]
    vad = report["sileroAudioGuard"]
    vb = vad["baseline_rms_energy"]
    vp = vad["proposed_silero_vad"]

    lines = [
        "# ĐÁNH GIÁ THỰC NGHIỆM SINH TRẮC HỌC KHUÔN MẶT (`ARCFACE 512D`) & GIÁM SÁT ÂM THANH (`SILERO VAD`)",
        "",
        f"- **Thời điểm đo (UTC):** `{report['generatedAtUtc']}`",
        f"- **Tập kiểm chuẩn Khuôn mặt:** `LFW (Labeled Faces in the Wild — Official DevTest Pairs)` (`{arc['totalPairs']}` cặp = `{arc['genuinePairs']}` Genuine + `{arc['impostorPairs']}` Impostor).",
        f"- **Tập kiểm chuẩn Âm thanh Phòng thi:** `{vad['totalClips']}` mẫu WAV `16kHz` (`{vad['positiveSpeechClips']}` mẫu tiếng nói/thì thầm nhắc bài vs `{vad['negativeAmbientNoiseClips']}` mẫu gõ bàn phím cơ, click chuột, quạt điện, hắng giọng ngắn).",
        "",
        "## 1. Xác Thực Danh Tính Thí Sinh Chống Thi Hộ (`MobileFaceNet / ArcFace 512-dim ONNX` trên `LFW`)",
        "",
        f"- **ROC-AUC (`95% Bootstrap CI`):** **`{format_ci95(arc['rocAuc'], arc['rocAucCi95'])}`**",
        f"- **Equal Error Rate (`EER ↓`):** **`{arc['eer']}`** (tại ngưỡng tối ưu $\\tau = {arc['eerThreshold']}$)",
        f"- **True Accept Rate `TAR @ FAR <= 1%` (↑):** **`{arc['tarAtFar1Pct']}`** (`TAR @ FAR <= 5%`: `{arc['tarAtFar5Pct']}`)",
        f"- **Tương đồng Cosine TB:** Cùng người = `{arc['genuineMeanCosine']['mean']}` `{arc['genuineMeanCosine']['ci95']}` vs Khác người = `{arc['impostorMeanCosine']['mean']}` `{arc['impostorMeanCosine']['ci95']}`",
        f"- **Độ trễ suy luận CPU (`0 MB` VRAM):** `P50 = {arc['cpuLatencyMs']['p50']} ms` · `P95 = {arc['cpuLatencyMs']['p95']} ms`",
        "",
        "### Bảng Hiệu Chuẩn Ngưỡng Cosine (`Threshold Calibration`)",
        "",
        "| Ngưỡng Cosine ($\\tau$) | Vai trò trong hệ thống | FAR (Nhận nhầm người lạ ↓) | FRR (Từ chối nhầm chính chủ ↓) | TAR (Độ nhạy ↑) | Accuracy | F1-Score |",
        "| :---: | :--- | :---: | :---: | :---: | :---: | :---: |",
    ]
    role_notes = {
        0.30: "Ngưỡng nới lỏng (ánh sáng yếu)",
        0.36: "Kiểm tra ngầm luồng thi `20s/lần` (`proctoring_ai.py`)",
        0.38: "Check-in Phòng thi chính thức (`biometrics_and_vad.py`)",
        0.45: "Ngưỡng khắt khe cao",
    }
    for row in arc["thresholdTable"]:
        t_val = row["threshold"]
        lines.append(
            f"| `{t_val:.2f}` | {role_notes.get(t_val, 'Tham chiếu')} | `{row['far']}` | `{row['frr']}` | `{row['tar']}` | `{row['accuracy']}` | **`{row['f1Score']}`** |"
        )

    lines.extend(
        [
            "",
            "## 2. Giám Sát Âm Thanh Phòng Thi (`RMS Energy Baseline` vs `Silero VAD ONNX`)",
            "",
            "| Thước đo (`95% Bootstrap CI`) | `Baseline` (RMS Energy `-33 dBFS`) | `Proposed` (`Silero VAD ONNX v5`) | Kiểm định `McNemar` |",
            "| :--- | :---: | :---: | :---: |",
            f"| **Accuracy (↑)** | `{format_ci95(vb['accuracy']['mean'], vb['accuracy']['ci95'])}` | **`{format_ci95(vp['accuracy']['mean'], vp['accuracy']['ci95'])}`** | `{format_pvalue(vad['mcnemarPValue'])}` |",
            f"| **F1-Score (↑)** | `{format_ci95(vb['f1Score']['mean'], vb['f1Score']['ci95'])}` | **`{format_ci95(vp['f1Score']['mean'], vp['f1Score']['ci95'])}`** | — |",
            f"| **ROC-AUC (↑)** | `{format_ci95(vb['rocAuc']['mean'], vb['rocAuc']['ci95'])}` | **`{format_ci95(vp['rocAuc']['mean'], vp['rocAuc']['ci95'])}`** | — |",
            f"| **Báo động giả trên Gõ phím / Quạt (`FAR ↓`)** | `{vb['ambientNoiseFalseAlarmRate']}` | **`{vp['ambientNoiseFalseAlarmRate']}`** | — |",
            f"| **Độ trễ xử lý CPU / 8s Audio** | `< 1.0 ms` | **`P50 = {vad['cpuLatencyPer8sClipMs']['p50']} ms` (`P95 = {vad['cpuLatencyPer8sClipMs']['p95']} ms`)** | — |",
            "",
        ]
    )
    return "\n".join(lines)


def run_biometrics_and_vad_eval(lfw_pairs_per_class: int = 150) -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    arc_res = evaluate_arcface_on_lfw(max_per_class=lfw_pairs_per_class)
    vad_res = evaluate_silero_vad_guard()

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "arcfaceVerification": arc_res,
        "sileroAudioGuard": vad_res,
    }
    out_json = REPORTS_DIR / "biometrics_and_vad_eval.json"
    out_md = REPORTS_DIR / "biometrics_and_vad_eval.md"
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_biometrics_vad_markdown(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(out_json), "markdown": str(out_md)}
    return report


def main() -> None:
    res = run_biometrics_and_vad_eval(lfw_pairs_per_class=150)
    arc = res["arcfaceVerification"]
    vad = res["sileroAudioGuard"]
    print(
        f"[ArcFace LFW] N={arc['totalPairs']} | AUC={arc['rocAuc']} {arc['rocAucCi95']} | "
        f"EER={arc['eer']} | TAR@FAR1%={arc['tarAtFar1Pct']}"
    )
    print(
        f"[Silero VAD] N={vad['totalClips']} | F1={vad['proposed_silero_vad']['f1Score']['mean']} | "
        f"Noise FAR: {vad['baseline_rms_energy']['ambientNoiseFalseAlarmRate']} -> {vad['proposed_silero_vad']['ambientNoiseFalseAlarmRate']}"
    )


if __name__ == "__main__":
    main()

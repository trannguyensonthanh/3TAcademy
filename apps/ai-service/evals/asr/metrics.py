"""Bộ công thức toán học đánh giá Nhận dạng Giọng nói Bài giảng (`evals/asr/metrics.py`).

Bao gồm 4 nhóm chỉ số chuẩn Quốc tế cho ASR chuyên ngành kỹ thuật:
1. `WER` (Word Error Rate): Khoảng cách chỉnh sửa Levenshtein cấp độ từ `(S + D + I) / N_ref_words`.
2. `CER` (Character Error Rate): Khoảng cách chỉnh sửa Levenshtein cấp độ ký tự `(S_c + D_c + I_c) / N_ref_chars`.
3. `Technical Term Recall`: Tỷ lệ nhận dạng đúng chính tả các thuật ngữ công nghệ cốt lõi (`pgvector`, `HNSW`,
   `FastAPI`, `PySpark`, `PostgreSQL`, `Idempotent`...) — chỉ số sống còn để không làm hỏng chỉ mục RAG phía sau!
4. `RTF` (Real-Time Factor): `Tổng thời gian suy luận / Tổng thời lượng audio` (`RTF < 1.0` nghĩa là nhanh hơn thời gian thực).
"""

import re
from typing import Any, Dict, List, Sequence
import numpy as np

from evals.proctoring.metrics import summarize_latency


def _levenshtein_distance(seq_a: Sequence[Any], seq_b: Sequence[Any]) -> int:
    """Tính khoảng cách chỉnh sửa quy hoạch động Levenshtein tối ưu bộ nhớ `O(min(M, N))`."""
    if len(seq_a) < len(seq_b):
        seq_a, seq_b = seq_b, seq_a
    if len(seq_b) == 0:
        return len(seq_a)

    prev_row = list(range(len(seq_b) + 1))
    for i, item_a in enumerate(seq_a, start=1):
        curr_row = [i]
        for j, item_b in enumerate(seq_b, start=1):
            insert_cost = curr_row[j - 1] + 1
            delete_cost = prev_row[j] + 1
            replace_cost = prev_row[j - 1] + (0 if item_a == item_b else 1)
            curr_row.append(min(insert_cost, delete_cost, replace_cost))
        prev_row = curr_row
    return prev_row[-1]


# Bảng chuẩn hóa chữ số đếm tiếng Việt độc lập (theo thông lệ chuẩn đánh giá ASR như NIST sclite / Whisper Normalizer)
# để khi người đọc nói "hai mươi" còn model xuất "20" không bị tính sai oan từ, đồng thời KHÔNG chạm vào mã như 40p01.
_VI_SPOKEN_NUMBER_MAP = (
    (re.compile(r"\b20\b"), "hai mươi"),
    (re.compile(r"\b10\b"), "mười"),
    (re.compile(r"\b1\b"), "một"),
    (re.compile(r"\b2\b"), "hai"),
    (re.compile(r"\b3\b"), "ba"),
    (re.compile(r"\b4\b"), "bốn"),
    (re.compile(r"\b5\b"), "năm"),
    (re.compile(r"\b6\b"), "sáu"),
    (re.compile(r"\b7\b"), "bảy"),
    (re.compile(r"\b8\b"), "tám"),
    (re.compile(r"\b9\b"), "chín"),
)


def normalize_asr_eval_text(text: str) -> str:
    """Chuẩn hóa chữ thường, bỏ dấu câu trang trí và đồng nhất số đếm độc lập trên câu tiếng Việt trước khi tính WER/CER."""
    lowered = (text or "").lower()
    has_vi = bool(re.search(r"[à-ỹ]", lowered))
    cleaned = re.sub(r"[^\w\sà-ỹ_-]", " ", lowered, flags=re.UNICODE)
    # Đồng bộ gạch nối giữa thuật ngữ ghép (ví dụ 'cross-encoder' <-> 'cross encoder')
    cleaned = re.sub(r"(?<=[a-z0-9])-(?=[a-z0-9])", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if has_vi:
        for pat, spoken in _VI_SPOKEN_NUMBER_MAP:
            cleaned = pat.sub(spoken, cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def compute_wer(reference_text: str, hypothesis_text: str) -> Dict[str, Any]:
    ref_words = normalize_asr_eval_text(reference_text).split()
    hyp_words = normalize_asr_eval_text(hypothesis_text).split()
    if not ref_words:
        return {"wer": 0.0 if not hyp_words else 1.0, "editDistance": len(hyp_words), "refWordCount": 0}
    dist = _levenshtein_distance(ref_words, hyp_words)
    return {
        "wer": round(dist / float(len(ref_words)), 4),
        "editDistance": dist,
        "refWordCount": len(ref_words),
    }


def compute_cer(reference_text: str, hypothesis_text: str) -> Dict[str, Any]:
    ref_chars = list(normalize_asr_eval_text(reference_text))
    hyp_chars = list(normalize_asr_eval_text(hypothesis_text))
    if not ref_chars:
        return {"cer": 0.0 if not hyp_chars else 1.0, "editDistance": len(hyp_chars), "refCharCount": 0}
    dist = _levenshtein_distance(ref_chars, hyp_chars)
    return {
        "cer": round(dist / float(len(ref_chars)), 4),
        "editDistance": dist,
        "refCharCount": len(ref_chars),
    }


def compute_technical_term_recall(
    hypothesis_text: str, technical_terms: Sequence[str]
) -> Dict[str, Any]:
    """Đo tỷ lệ thuật ngữ kỹ thuật chuyên ngành được nhận dạng nguyên vẹn (không bị vỡ chữ đồng âm)."""
    if not technical_terms:
        return {"recall": 1.0, "matchedTerms": 0, "totalTerms": 0}
    hyp_norm = f" {normalize_asr_eval_text(hypothesis_text)} "
    matched = 0
    for term in technical_terms:
        term_norm = normalize_asr_eval_text(term)
        if term_norm and f" {term_norm} " in hyp_norm:
            matched += 1
    return {
        "recall": round(matched / float(len(technical_terms)), 4),
        "matchedTerms": matched,
        "totalTerms": len(technical_terms),
    }


def evaluate_asr_records(records: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """Tổng hợp toàn bộ chỉ số Corpus WER, CER, Technical Term Recall, RTF và phân rã theo lát cắt."""
    if not records:
        return {
            "sampleCount": 0,
            "corpusWer": 0.0,
            "meanSampleWer": 0.0,
            "corpusCer": 0.0,
            "technicalTermRecall": 0.0,
            "totalAudioDurationSec": 0.0,
            "totalInferenceSec": 0.0,
            "realTimeFactorRtf": 0.0,
            "speedupOverRealtime": 0.0,
            "latency": summarize_latency([]),
            "sliceBreakdown": {},
        }

    def _agg(subset: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
        tot_w_dist = sum(int(r["wer"]["editDistance"]) for r in subset)
        tot_w_ref = sum(int(r["wer"]["refWordCount"]) for r in subset)
        tot_c_dist = sum(int(r["cer"]["editDistance"]) for r in subset)
        tot_c_ref = sum(int(r["cer"]["refCharCount"]) for r in subset)
        tot_t_hit = sum(int(r["techRecall"]["matchedTerms"]) for r in subset)
        tot_t_all = sum(int(r["techRecall"]["totalTerms"]) for r in subset)
        tot_audio = sum(float(r["audioDurationSec"]) for r in subset)
        tot_inf = sum(float(r["latencyMs"]) / 1000.0 for r in subset)
        rtf = tot_inf / max(1e-6, tot_audio) if tot_audio > 0 else 0.0
        return {
            "sampleCount": len(subset),
            "corpusWer": round(tot_w_dist / max(1, tot_w_ref), 4),
            "meanSampleWer": round(float(np.mean([float(r["wer"]["wer"]) for r in subset])), 4),
            "corpusCer": round(tot_c_dist / max(1, tot_c_ref), 4),
            "technicalTermRecall": round(tot_t_hit / max(1, tot_t_all), 4) if tot_t_all > 0 else 1.0,
            "matchedTechTerms": tot_t_hit,
            "totalTechTerms": tot_t_all,
            "totalAudioDurationSec": round(tot_audio, 2),
            "totalInferenceSec": round(tot_inf, 2),
            "realTimeFactorRtf": round(rtf, 4),
            "speedupOverRealtime": round(1.0 / rtf, 2) if rtf > 1e-6 else 0.0,
            "latency": summarize_latency([float(r["latencyMs"]) for r in subset]),
        }

    overall = _agg(records)
    by_slice: Dict[str, List[Dict[str, Any]]] = {}
    for rec in records:
        for tag in rec.get("slice_tags") or []:
            by_slice.setdefault(tag, []).append(rec)
    overall["sliceBreakdown"] = {tag: _agg(sub) for tag, sub in sorted(by_slice.items())}
    return overall

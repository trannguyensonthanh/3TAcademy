"""
Cosine-Shift Topic Segmentation & MMR Extractive Summarizer (`topic_segmenter.py`)
----------------------------------------------------------------------------------
Implements two classical NLP/IR research algorithms without requiring LLM calls:
1. TextTiling Cosine-Shift Segmentation (Hearst, 1997 adapted to dense embeddings):
   Detects semantic valleys between sliding adjacent windows to generate Auto-Chapters.
2. Maximal Marginal Relevance — MMR (Carbonell & Goldstein, 1998):
   Selects top key takeaways balancing document centrality (lambda) vs redundancy (1 - lambda).

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Đảm nhận tầng phân tích ngữ nghĩa bài giảng hoàn toàn không tốn chi phí LLM token (chạy nội bộ 100% CPU):
  + Tự động chia mục lục chương (`autoChapters`) cho video bài giảng từ danh sách đoạn phụ đề có mốc thời gian.
  + Rút trích các câu trọng tâm đại diện (`extractiveSummary`) có gắn timestamp `[MM:SS]` đảm bảo bao phủ rộng
    chủ đề mà không lặp ý.

Liên kết chéo (Cross-layer):
- Được gọi bởi `src/api/routes/media_ai.py` (`POST /api/v1/ai/media/transcribe-and-summarize`) và
  tác vụ nền `process_live_recording()` trong `src/worker/tasks.py`.
- Sử dụng vector 1024 chiều từ `compute_semantic_embedding_1024()` trong `src/rag/embedder.py`.
"""

import math
import re
from collections import Counter
from typing import Any, Dict, List
import numpy as np

from ..rag.embedder import compute_semantic_embedding_1024

# Danh sách từ dừng & từ đệm hội thoại tiếng Việt cần loại bỏ khi tạo tiêu đề chương tự động.
VI_STOPWORDS = {
    "và", "là", "của", "các", "trong", "cho", "với", "để", "khi", "một", "những",
    "được", "trên", "theo", "tại", "từ", "này", "đó", "như", "có", "không", "sẽ",
    "chúng", "ta", "bạn", "hệ", "thống", "phần", "cách", "việc", "bằng", "hoặc",
    "rất", "nhiều", "hơn", "nhất", "cũng", "đã", "đang", "vào", "ra", "lên", "xuống",
    "thì", "mà", "vì", "nên", "nếu", "hay", "còn", "lại", "nhưng", "tới", "đến",
    "cùng", "qua", "mỗi", "mọi", "toàn", "bộ", "giúp", "làm", "dùng", "sử", "dụng",
    "thực", "tế", "chiến", "hiện", "đại", "kinh", "điển", "ví", "dụ", "bài", "giảng",
    "buổi", "học", "viên", "thầy", "cô", "mình", "anh", "em", "nhé", "nha", "luôn",
    "thấy", "biết", "hiểu", "nói", "xem", "nhìn", "đầu", "tiên", "tiếp", "cuối",
    "ngay", "tuyệt", "đối", "chào", "mừng", "hôm", "nay", "chỉ", "cần", "phải",
    "đây", "đấy", "vậy", "sao", "nào", "thế", "nhá", "rồi", "xong", "chưa",
    "the", "and", "for", "with", "from", "that", "this",
}

# Các âm tiết tiếng Việt không dấu thường gặp để không nhận nhầm thành thuật ngữ tiếng Anh CNTT
VI_ASCII_SYLLABLES = {
    "ngay", "sinh", "danh", "truy", "nhanh", "xong", "chao", "mung", "hom", "nay",
    "phan", "theo", "nhau", "khac", "thay", "cung", "them", "giup", "dung", "luon",
    "chua", "phai", "bang", "nhung", "hoac", "tren", "duoi", "trong", "ngoai", "giua",
    "truoc", "sau", "dau", "cuoi", "tiep", "xem", "nhin", "nghe", "hieu", "biet",
    "lam", "tao", "chay", "viet", "doc", "ghi", "xoa", "sua", "tim", "kiem", "chon",
    "chia", "tach", "gom", "gop", "gan", "dat", "goi", "tra", "gui", "nhan", "mo",
    "dong", "bat", "tat", "tang", "giam", "cao", "thap", "lon", "nho", "tot", "xau",
    "moi", "cu", "dung", "sai", "du", "thieu", "nhieu", "it", "het", "con", "van",
    "rat", "qua", "lam", "hon", "nhat", "cac", "mot", "hai", "ba", "bon", "nam",
    "sau", "bay", "tam", "chin", "muoi", "tram", "nghin", "trieu", "ty", "lan",
    "buoc", "diem", "cho", "noi", "luc", "khi", "neu", "thi", "ma", "vi", "nen",
    "do", "di", "da", "se", "co", "la", "va", "tu", "so", "bo", "ca", "ho", "ta",
    "an", "on", "in", "up", "to", "of", "by", "at", "or", "as", "is", "be", "we",
}


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    """Tính độ tương đồng Cosine giữa hai vector NumPy (`(a · b) / (||a|| * ||b||)`), an toàn khi chia cho 0."""
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom <= 1e-9:
        return 0.0
    return float(np.dot(a, b) / denom)


def _extract_top_keyphrases(text: str, limit: int = 3) -> List[str]:
    """Trích xuất thuật ngữ chuyên ngành CNTT & cụm từ ghép tiếng Việt có nghĩa để đặt tên chương rõ ràng.

    Ưu tiên:
      1. Thuật ngữ kỹ thuật tiếng Anh / định danh lập trình (`Generator`, `Type Hints`, `PostgreSQL`, `HNSW`, `AsyncIO`...).
      2. Cụm từ ghép 2 tiếng tiếng Việt không chứa hư từ (`cấu trúc`, `dữ liệu`, `bộ nhớ`, `bảng băm`, `chỉ mục`...).
    """
    clean_text = re.sub(r"\s+", " ", (text or "").strip())
    if not clean_text:
        return []

    phrase_scores: Counter[str] = Counter()
    canonical_display: Dict[str, str] = {}

    # 1. Bắt các thuật ngữ kỹ thuật chữ Latinh không dấu (ưu tiên từ chuyên ngành CNTT)
    for m in re.finditer(r"\b[A-Za-z][A-Za-z0-9_+#.-]{1,26}(?:\s+[A-Z][A-Za-z0-9_+#.-]{1,20})?\b", clean_text):
        raw_term = m.group(0).strip("._-")
        if len(raw_term) < 2 or raw_term.isdigit():
            continue
        if any(ord(ch) > 127 for ch in raw_term):
            continue
        low = raw_term.lower()
        if low in VI_STOPWORDS or low in VI_ASCII_SYLLABLES:
            continue
        has_tech_shape = (
            any(c.isdigit() or c in "_+#.-" for c in raw_term)
            or sum(1 for c in raw_term if c.isupper()) >= 2
            or (len(raw_term) >= 5 and low not in VI_ASCII_SYLLABLES)
        )
        if not has_tech_shape:
            continue
        phrase_scores[low] += 3
        prev = canonical_display.get(low)
        if prev is None or sum(1 for c in raw_term if c.isupper()) > sum(1 for c in prev if c.isupper()):
            canonical_display[low] = raw_term

    # 2. Bắt cụm 2 từ tiếng Việt liền kề tạo thành từ ghép có nghĩa (tránh cắt vụn 1 âm tiết như "liệu", "nhớ")
    words = re.findall(r"[A-Za-zÀ-ỹ0-9_+-]{2,}", clean_text)
    for idx in range(len(words) - 1):
        w1, w2 = words[idx], words[idx + 1]
        l1, l2 = w1.lower(), w2.lower()
        if l1 in VI_STOPWORDS or l2 in VI_STOPWORDS:
            continue
        if w1.isdigit() or w2.isdigit():
            continue
        # Chỉ ghép bigram khi ít nhất 1 từ có dấu tiếng Việt
        if any(ord(c) > 127 for c in (w1 + w2)):
            bg_key = f"{l1} {l2}"
            phrase_scores[bg_key] += 2
            canonical_display.setdefault(bg_key, f"{l1} {l2}")

    # 3. Dự phòng từ đơn nếu đoạn thoại quá ngắn chưa đủ cụm từ
    if not phrase_scores:
        for w in words:
            lw = w.lower()
            if len(lw) >= 3 and lw not in VI_STOPWORDS and not lw.isdigit():
                phrase_scores[lw] += 1
                canonical_display.setdefault(lw, w)

    ranked = sorted(
        phrase_scores.items(),
        key=lambda kv: (-kv[1], -len(kv[0])),
    )
    selected: List[str] = []
    used_tokens: set[str] = set()
    for key, _score in ranked:
        key_parts = set(key.split())
        # Tránh lặp lại cùng một từ trong tiêu đề chương (vd vừa có "dữ liệu" vừa có "kiểu dữ")
        if key_parts & used_tokens and len(selected) >= 1:
            continue
        disp = canonical_display.get(key, key)
        if disp and disp[0].islower() and any(ord(c) > 127 for c in disp):
            disp = disp[0].upper() + disp[1:]
        selected.append(disp)
        used_tokens.update(key_parts)
        if len(selected) >= limit:
            break

    return selected


def segment_topics_cosine_shift(
    segments: List[Dict[str, Any]],
    window_size: int = 3,
    max_chapters: int = 7,
) -> List[Dict[str, Any]]:
    """Phân đoạn chủ đề tự động (Auto-Chapters) bằng thuật toán TextTiling Cosine-Shift có kiểm soát thời lượng chương.

    Mục tiêu:
        - Phát hiện các điểm chuyển đổi chủ đề sâu nhất trong bài giảng (`d_t = 0.5 * ((peak_L - sim_t) + (peak_R - sim_t))`).
        - Đảm bảo mỗi chương trên bài giảng thực tế (6–15 phút) có độ dài hợp lý (`~50s–110s`, tối đa `max_chapters` chương),
          không bao giờ cắt vụn thành hàng chục đoạn 3–5 giây gây rối thanh điều hướng video.
    """
    if not segments:
        return []
    if len(segments) <= 2:
        joined = " ".join(str(s.get("text", "")) for s in segments).strip()
        kws = _extract_top_keyphrases(joined, 3)
        return [
            {
                "chapterOrder": 1,
                "startSec": float(segments[0].get("startSec", 0.0)),
                "endSec": float(segments[-1].get("endSec", 0.0)),
                "title": f"Trọng tâm: {', '.join(kws)}" if kws else "Nội dung bài giảng",
                "keyConcepts": kws,
                "summary": joined[:240],
            }
        ]

    vecs = [
        np.array(compute_semantic_embedding_1024(str(s.get("text", ""))), dtype=np.float32)
        for s in segments
    ]
    n = len(segments)
    # Tự động mở rộng cửa sổ ngữ cảnh theo tổng số câu thoại để lọc nhiễu câu ngắn
    adaptive_w = max(window_size, min(6, n // 14))
    w = max(1, min(adaptive_w, n // 2))

    sims: List[float] = []
    for i in range(n - 1):
        l_start = max(0, i - w + 1)
        r_end = min(n, i + 1 + w)
        v_left = np.mean(vecs[l_start : i + 1], axis=0)
        v_right = np.mean(vecs[i + 1 : r_end], axis=0)
        sims.append(_cosine(v_left, v_right))

    depths: List[float] = []
    for i, s_val in enumerate(sims):
        peak_l = s_val
        for j in range(i - 1, -1, -1):
            if sims[j] >= peak_l:
                peak_l = sims[j]
            else:
                break
        peak_r = s_val
        for j in range(i + 1, len(sims)):
            if sims[j] >= peak_r:
                peak_r = sims[j]
            else:
                break
        depths.append(0.5 * ((peak_l - s_val) + (peak_r - s_val)))

    first_sec = float(segments[0].get("startSec", 0.0))
    last_sec = float(segments[-1].get("endSec", first_sec))
    total_dur = max(1.0, last_sec - first_sec)
    min_chapter_sec = (
        max(48.0, total_dur / float(max_chapters + 1))
        if total_dur >= 180.0
        else max(8.0, total_dur / 5.0)
    )

    mean_d = float(np.mean(depths)) if depths else 0.0
    std_d = float(np.std(depths)) if depths else 0.0
    cutoff = mean_d + 0.30 * std_d

    # Xếp hạng các điểm thung lũng ngữ nghĩa sâu nhất trước, chỉ nhận ranh giới đảm bảo độ dài chương tối thiểu
    candidate_splits = sorted(
        [(d_val, i + 1) for i, d_val in enumerate(depths) if d_val >= cutoff and d_val > 0.02],
        key=lambda pair: -pair[0],
    )

    chosen_indices: List[int] = []
    for _depth_score, cand_idx in candidate_splits:
        if len(chosen_indices) >= max(1, max_chapters - 1):
            break
        cand_sec = float(segments[cand_idx].get("startSec", 0.0))
        if (cand_sec - first_sec) < min_chapter_sec or (last_sec - cand_sec) < min_chapter_sec * 0.75:
            continue
        if any(
            abs(cand_sec - float(segments[existing_idx].get("startSec", 0.0))) < min_chapter_sec
            for existing_idx in chosen_indices
        ):
            continue
        chosen_indices.append(cand_idx)

    boundaries = [0, *sorted(chosen_indices), n]

    chapters: List[Dict[str, Any]] = []
    for c_idx in range(len(boundaries) - 1):
        st_i, en_i = boundaries[c_idx], boundaries[c_idx + 1]
        chunk_segs = segments[st_i:en_i]
        if not chunk_segs:
            continue
        chapter_text = " ".join(str(s.get("text", "")) for s in chunk_segs).strip()
        kws = _extract_top_keyphrases(chapter_text, 3)
        chapters.append(
            {
                "chapterOrder": len(chapters) + 1,
                "startSec": round(float(chunk_segs[0].get("startSec", 0.0)), 2),
                "endSec": round(float(chunk_segs[-1].get("endSec", 0.0)), 2),
                "title": f"Phần {len(chapters) + 1}: {', '.join(kws)}" if kws else f"Phần {len(chapters) + 1}",
                "keyConcepts": kws,
                "summary": chapter_text[:280],
            }
        )
    return chapters


def summarize_extractive_mmr(
    segments: List[Dict[str, Any]],
    max_sentences: int = 4,
    lambda_param: float = 0.72,
) -> Dict[str, Any]:
    """Tóm tắt trích chọn giảm trùng lặp bằng thuật toán Maximal Marginal Relevance — MMR (Carbonell & Goldstein, 1998).

    Mục tiêu:
        Chọn ra tối đa `max_sentences` câu nguyên gốc từ bài giảng (100% trung thực, không bịa đặt như LLM)
        thỏa mãn tối đa hóa đồng thời 2 tiêu chí đối nghịch:
        - **Độ đại diện (Relevance/Centrality, trọng số `lambda = 0.72`):** Gần với vector tâm `D_centroid` của toàn bài giảng.
        - **Độ đa dạng (Diversity, trọng số `1 - lambda = 0.28`):** Khác biệt tối đa với các câu đã chọn trước đó trong tập `S`.
        Công thức chọn tham lam từng bước:
        `MMR = argmax_{s_i in R \\ S} [ lambda * Sim(s_i, D_centroid) - (1 - lambda) * max_{s_j in S} Sim(s_i, s_j) ]`.
    Liên kết luồng (Cross-layer):
        Được gọi bởi `src/api/routes/media_ai.py` và `src/worker/tasks.py` (ghi vào `class_sessions.ai_summary_md`).
    Đầu vào / Đầu ra:
        - Input: `segments` (list đoạn phụ đề), `max_sentences` (số câu tóm tắt), `lambda_param` (hệ số cân bằng).
        - Output: Dict `{"algorithm": str, "bullets": list[dict], "summaryMd": str}`.
    """
    # Maximal Marginal Relevance (MMR) Extractive Summarizer:
    #   MMR = argmax_{s_i in R \ S} [ lambda * Sim(s_i, D_centroid) - (1 - lambda) * max_{s_j in S} Sim(s_i, s_j) ]
    # Bước 1: Tách các đoạn thoại thành danh sách câu ứng viên (>= 5 từ để loại câu cảm thán ngắn) kèm mốc thời gian.
    candidates: List[Dict[str, Any]] = []
    for seg in segments:
        raw_txt = str(seg.get("text", "")).strip()
        for sent in re.split(r"(?<=[.!?])\s+", raw_txt):
            clean = sent.strip()
            if len(clean.split()) >= 5:
                candidates.append(
                    {
                        "text": clean,
                        "startSec": float(seg.get("startSec", 0.0)),
                        "endSec": float(seg.get("endSec", 0.0)),
                    }
                )

    if not candidates:
        return {"bullets": [], "summaryMd": "", "algorithm": "MMR_EXTRACTIVE"}

    # Bước 2: Mã hóa từng câu ứng viên sang vector 1024 chiều và tính vector tâm (`centroid`) chuẩn hóa của toàn bài giảng.
    vecs = [
        np.array(compute_semantic_embedding_1024(c["text"]), dtype=np.float32)
        for c in candidates
    ]
    centroid = np.mean(vecs, axis=0)
    norm_c = float(np.linalg.norm(centroid))
    if norm_c > 1e-9:
        centroid = centroid / norm_c

    # Bước 3: Lặp tham lam chọn từng câu tối đa hóa điểm MMR = `lambda * centrality - (1 - lambda) * redundancy`.
    doc_sims = [_cosine(v, centroid) for v in vecs]
    selected_indices: List[int] = []
    k = min(max_sentences, len(candidates))

    while len(selected_indices) < k:
        best_idx = -1
        best_mmr = -1e9
        for idx in range(len(candidates)):
            if idx in selected_indices:
                continue
            redundancy = (
                max(_cosine(vecs[idx], vecs[sel]) for sel in selected_indices)
                if selected_indices
                else 0.0
            )
            mmr_score = lambda_param * doc_sims[idx] - (1.0 - lambda_param) * redundancy
            if mmr_score > best_mmr:
                best_mmr = mmr_score
                best_idx = idx
        if best_idx < 0:
            break
        selected_indices.append(best_idx)

    # Bước 4: Sắp xếp lại các câu đã chọn theo đúng trình tự thời gian bài giảng và định dạng Markdown kèm `[MM:SS]`.
    # Sort selected highlights chronologically for natural lecture reading order
    selected_indices.sort()
    bullets: List[Dict[str, Any]] = []
    md_lines = ["### Tóm tắt Trọng tâm Bài giảng (MMR Extractive)"]
    for idx in selected_indices:
        item = candidates[idx]
        mm = int(math.floor(item["startSec"] // 60))
        ss = int(math.floor(item["startSec"] % 60))
        stamp = f"{mm:02d}:{ss:02d}"
        bullets.append(
            {
                "timestamp": stamp,
                "startSec": round(item["startSec"], 2),
                "text": item["text"],
                "centralityScore": round(doc_sims[idx], 3),
            }
        )
        md_lines.append(f"- **[{stamp}]** {item['text']}")

    return {
        "algorithm": f"MMR_EXTRACTIVE (lambda={lambda_param})",
        "bullets": bullets,
        "summaryMd": "\n".join(md_lines),
    }

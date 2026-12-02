"""Bộ máy Bóc tách CV 2 Tầng (`PyMuPDF 2D` + `Gemini PDF Vision`), Giọng nói Đôi (`edge-tts` + `Faster-Whisper`)
và Hội đồng Phỏng vấn Kỹ thuật 4 Lượt Chống Ảo Giác Độ Dài (`interview_engine.py`).

Nguyên tắc thiết kế cốt lõi:
1. **CV PDF Parsing Tiết kiệm Quota & Zero-Fabrication:**
   - Cache SHA-256 nội dung tệp PDF / văn bản (tải lại cùng 1 file tốn `0ms`, `0` request API).
   - Tầng 1 (`PyMuPDF` `page.get_text("blocks")`): Bóc tách khối văn bản theo tọa độ 2D `(x0, y0, x1, y1)`,
     nhận diện bố cục 2 cột (Canva/TopCV) để không trộn cột trái với cột phải, tốn `0` token hình ảnh.
   - Tầng 2 (`Gemini Multimodal application/pdf`): Chỉ kích hoạt khi PDF là bản chụp ảnh scan (`< 80` ký tự chữ).
   - `prune_unverified_cv_skills()`: Cắt bỏ 100% kỹ năng do LLM tự suy diễn không xuất hiện trong tài liệu gốc.
2. **Đường ống Giọng nói Đôi (`0đ API`):**
   - `normalize_tech_speech_vi()` + `edge-tts` (`vi-VN-NamMinhNeural` / `vi-VN-HoaiMyNeural`): Quy tắc hình thái
     tách từ viết tắt (`SQL`, `JWT`, `HNSW`), `CamelCase` (`FastAPI`, `PySpark`) và đơn vị (`p95`, `120ms`) giúp đọc
     mượt tiếng Việt pha thuật ngữ Anh mà KHÔNG tốn thêm bất kỳ lời gọi LLM nào.
   - `Faster-Whisper GPU` + `Dynamic CV/JD Glossary`: Giải mã mọi định dạng ghi âm trình duyệt qua `PyAV` sang
     `16kHz Mono PCM WAV`, đo chính xác `durationSeconds` thực tế và gỡ băng chuẩn xác thuật ngữ chuyên ngành.
3. **Chấm điểm Công tâm (`Substance & Honesty Rubric`) & Phong thái Tech Lead Người Thật:**
   - Không phạt sự ngập ngừng tự nhiên (*"à, ừm, kiểu như, để em nhớ lại..."*) của văn nói suy nghĩ thật.
   - Tôn trọng câu trả lời trung thực *"Em chưa biết / chưa từng làm"* (`HONEST_UNFAMILIAR`), chỉ cảnh báo lệch hồ sơ
     (`cvClaimMismatch`) nếu ứng viên tự ghi khống kỹ năng đó trong CV.
   - Khóa trần điểm thấp (`<= 24/100`) đối với câu trả lời dài dòng nhưng lạc đề / sáo rỗng (`OFF_TOPIC_OR_EVASIVE`).
   - Cấm tuyệt đối văn mẫu khen nịnh của AI (*"Tuyệt vời!"*, *"Rất ấn tượng!"*).
"""

import asyncio
import base64
from collections import OrderedDict
import hashlib
import io
from pathlib import Path
import re
import tempfile
import threading
from typing import Any, Dict, List, Optional, Sequence, Tuple
import numpy as np

from ..core.config import (
    mask_api_key,
    resolve_domain_gemini_key_candidates,
    settings,
)
from ..core.llm_gateway import (
    LLMGateway,
    get_http_client,
    is_key_model_available,
    mark_key_model_cooldown,
)
from ..core.logging import logger
from ..live_copilot.asr_whisper import (
    analyze_acoustic_vad,
    extract_dynamic_technical_glossary,
    normalize_technical_transcript,
    transcribe_media_pipeline,
)
from ..rag.embedder import compute_semantic_embedding_1024

# Bộ đệm LRU trong RAM cho kết quả bóc tách PDF CV và file âm thanh MP3 của Giám khảo
_cv_parse_cache_lock = threading.Lock()
_cv_parse_cache: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_tts_audio_cache_lock = threading.Lock()
_tts_audio_cache: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()

GENERIC_SKILL_STOPWORDS = frozenset(
    {
        "and", "or", "for", "with", "the", "system", "systems", "framework", "library",
        "developer", "engineer", "engineering", "programming", "software", "application",
        "modern", "advanced", "basic", "practical", "data", "model", "models", "service",
        "lập", "trình", "hệ", "thống", "kỹ", "thuật", "cơ", "bản", "nâng", "cao", "thực",
        "chiến", "quản", "lý", "dữ", "liệu", "thiết", "kế", "phát", "triển", "ứng", "dụng",
        "triển", "khai", "vận", "hành", "mô", "hình", "công", "cụ", "tối", "ưu", "cơ", "sở",
    }
)

# Từ viết tắt CNTT đọc đánh vần từng chữ cái trong tiếng Việt kỹ thuật (không áp dụng cho từ đọc liền như RAG, REST, JSON)
SPELLED_TECH_ACRONYMS = frozenset(
    {
        "SQL", "API", "JWT", "ORM", "SDK", "SLA", "SLO", "CPU", "GPU", "RAM", "SSD", "HDD",
        "TCP", "UDP", "HTTP", "HTTPS", "TLS", "SSL", "SSH", "DNS", "CDN", "VPC", "IAM",
        "CORS", "CSRF", "XSS", "RBAC", "ABAC", "IDOR", "ACID", "CDC", "ETL", "ELT", "OLTP",
        "OLAP", "LLM", "VLM", "ASR", "TTS", "STT", "WER", "CER", "MMR", "RRF", "HNSW",
        "CTE", "WAL", "MVCC", "GIL", "SSE", "RPC", "GRPC", "UUID", "HMAC", "HTML", "CSS",
    }
)

COMPOUND_TECH_PRONUNCIATIONS: List[Tuple[str, str]] = [
    (r"\bfastapi\b", "Fast A P I"),
    (r"\bpostgresql\b", "Postgres Q L"),
    (r"\bmysql\b", "My S Q L"),
    (r"\bnosql\b", "No S Q L"),
    (r"\bgraphql\b", "Graph Q L"),
    (r"\bpgvector\b", "P G vector"),
    (r"\basyncpg\b", "async P G"),
    (r"\basyncio\b", "async I O"),
    (r"\bpyspark\b", "Py Spark"),
    (r"\bpytorch\b", "Py Torch"),
    (r"\bpytest\b", "Py test"),
    (r"\blanggraph\b", "Lang Graph"),
    (r"\blangchain\b", "Lang Chain"),
    (r"\blivekit\b", "Live Kit"),
    (r"\btypescript\b", "Type Script"),
    (r"\bjavascript\b", "Java Script"),
    (r"\bnode\.?js\b", "Node J S"),
    (r"\bnext\.?js\b", "Next J S"),
    (r"\bnest\.?js\b", "Nest J S"),
    (r"\bllmops\b", "L L M Ops"),
    (r"\bdevops\b", "Dev Ops"),
    (r"\bci/cd\b", "C I C D"),
]

HONEST_UNFAMILIAR_PATTERNS = [
    r"\b(?:em|mình|tôi)\s+(?:chưa|không)\s+(?:biết|rõ|nắm\s+rõ|nắm|chắc|học\s+tới|từng\s+làm|từng\s+đụng|đụng\s+tới|có\s+kinh\s+nghiệm|trải\s+nghiệm)\b",
    r"\b(?:phần|câu|công\s+nghệ|cơ\s+chế|thuật\s+toán)(?:\s+[a-z0-9_+#.-]+){0,3}\s+này\s+(?:em|mình)\s+(?:chưa|không)\s+(?:biết|từng\s+làm|nắm|học\s+tới)\b",
    r"\bxin\s+phép\s+(?:bỏ\s+qua|chưa\s+trả\s+lời\s+được)\b",
    r"\bi\s+don'?t\s+know\b|\bhaven'?t\s+(?:worked\s+with|used)\b",
]

AI_FLATTERY_PREFIX_PATTERNS = [
    r"^(?:tuyệt\s+vời|rất\s+tuyệt\s+vời|xuất\s+sắc|hoàn\s+hảo|rất\s+ấn\s+tượng|thật\s+ấn\s+tượng|quá\s+tốt)[!.,\s]*",
    r"^(?:câu\s+trả\s+lời\s+(?:của\s+bạn\s+)?(?:rất|khá|vô\s+cùng)\s+(?:hay|sâu\s+sắc|thú\s+vị|chi\s+tiết|tốt|ấn\s+tượng))[!.,\s]*",
    r"^(?:cảm\s+ơn\s+(?:bạn\s+)?(?:rất\s+nhiều\s+)?vì\s+(?:phần\s+)?chia\s+sẻ\s+(?:rất\s+)?(?:thú\s+vị|sâu\s+sắc|chi\s+tiết|tâm\s+huyết))[!.,\s]*",
]

GENERIC_BUZZWORD_PATTERNS = [
    r"\bcông\s+nghệ\s+hiện\s+đại\b",
    r"\bcode\s+sạch\b",
    r"\blàm\s+việc\s+nhóm\b",
    r"\bphối\s+hợp\s+chặt\s+chẽ\b",
    r"\btinh\s+thần\s+học\s+hỏi\b",
    r"\bhệ\s+thống\s+chạy\s+nhanh\s+hơn\b",
    r"\báp\s+dụng\s+best\s+practice\b",
]


def strip_ai_flattery_vi(text: str) -> str:
    """Loại bỏ triệt để các câu khen sáo rỗng kiểu AI ở đầu lời thoại của Giám khảo kỹ thuật."""
    cleaned = (text or "").strip()
    changed = True
    while changed and cleaned:
        changed = False
        for pat in AI_FLATTERY_PREFIX_PATTERNS:
            next_str = re.sub(pat, "", cleaned, flags=re.IGNORECASE).strip()
            if next_str != cleaned:
                cleaned = next_str
                changed = True
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned


def extract_pdf_2d_layout_text(pdf_bytes: bytes, max_pages: int = 6) -> Dict[str, Any]:
    """Bóc tách văn bản PDF theo tọa độ khối 2D (`PyMuPDF`), bảo toàn thứ tự đọc của cả CV 1 cột lẫn CV 2 cột."""
    if not pdf_bytes:
        return {
            "text": "",
            "pageCount": 0,
            "charCount": 0,
            "isScannedOrEmpty": True,
            "twoColumnDetected": False,
        }
    try:
        try:
            import pymupdf as pdf_engine  # type: ignore[import-not-found]
        except ImportError:
            import fitz as pdf_engine  # type: ignore[import-not-found]

        doc = pdf_engine.open(stream=pdf_bytes, filetype="pdf")
        page_texts: List[str] = []
        extracted_uris: List[str] = []
        two_col_any = False
        n_pages = min(len(doc), max_pages)

        for page_idx in range(n_pages):
            page = doc[page_idx]
            rect = page.rect
            width = float(rect.width) or 595.0
            height = float(rect.height) or 842.0
            raw_blocks = page.get_text("blocks") or []

            # Trích xuất liên kết nhúng ẩn trong PDF (LaTeX \href / Canva clickable icon cho GitHub, LinkedIn, Email)
            try:
                for lnk in (page.get_links() or []):
                    uri = str(lnk.get("uri") or "").strip()
                    if uri and uri not in extracted_uris and any(
                        dom in uri.lower() for dom in ("github.com/", "linkedin.com/in/", "mailto:")
                    ):
                        extracted_uris.append(uri)
            except Exception:
                pass

            text_blocks: List[Tuple[float, float, float, float, str]] = []
            for blk in raw_blocks:
                if len(blk) >= 7 and int(blk[6]) != 0:
                    continue
                b_txt = str(blk[4] or "").strip()
                if not b_txt:
                    continue
                text_blocks.append(
                    (float(blk[0]), float(blk[1]), float(blk[2]), float(blk[3]), b_txt)
                )

            if not text_blocks:
                continue

            # Phân biệt chính xác CV 1 cột (LaTeX/Word có ngày tháng căn phải) với CV 2 cột thật (Canva/TopCV):
            # Nếu vùng thân trang (y0 >= 15% chiều cao) có >= 2 khối văn bản trải ngang qua trục giữa (> 55% chiều rộng),
            # đây chắc chắn là bố cục 1 cột -> tuyệt đối KHÔNG tách cột để giữ đúng thứ tự đọc từ trên xuống dưới!
            wide_body_count = sum(
                1
                for x0, y0, x1, _y1, _txt in text_blocks
                if 0.15 * height <= y0 <= 0.90 * height and (x1 - x0) > 0.55 * width
            )

            header_blocks: List[Tuple[float, float, str]] = []
            left_col: List[Tuple[float, float, str]] = []
            right_col: List[Tuple[float, float, str]] = []
            body_other: List[Tuple[float, float, str]] = []

            for x0, y0, x1, _y1, b_txt in text_blocks:
                span_w = x1 - x0
                if y0 < 0.13 * height or span_w > 0.62 * width:
                    header_blocks.append((y0, x0, b_txt))
                elif x1 <= 0.48 * width:
                    left_col.append((y0, x0, b_txt))
                elif x0 >= 0.36 * width:
                    right_col.append((y0, x0, b_txt))
                else:
                    body_other.append((y0, x0, b_txt))

            left_chars = sum(len(t[2]) for t in left_col)
            right_chars = sum(len(t[2]) for t in right_col)
            is_true_two_col = (
                wide_body_count <= 1
                and len(left_col) >= 2
                and len(right_col) >= 2
                and left_chars >= 80
                and right_chars >= 80
            )

            if is_true_two_col:
                two_col_any = True
                header_blocks.sort(key=lambda t: (round(t[0] / 6.0), t[1]))
                left_col.sort(key=lambda t: (round(t[0] / 6.0), t[1]))
                right_col.sort(key=lambda t: (round(t[0] / 6.0), t[1]))
                body_other.sort(key=lambda t: (round(t[0] / 6.0), t[1]))
                ordered = [
                    *(t[2] for t in header_blocks),
                    *(t[2] for t in left_col),
                    *(t[2] for t in right_col),
                    *(t[2] for t in body_other),
                ]
            else:
                all_sorted = sorted(
                    text_blocks, key=lambda b: (round(b[1] / 5.0), round(b[0] / 10.0))
                )
                ordered = [b[4] for b in all_sorted]

            page_texts.append("\n".join(ordered))

        total_pages = len(doc)
        doc.close()
        if extracted_uris:
            page_texts.append("\n".join(extracted_uris))
        full_text = "\n\n".join(page_texts).strip()
        alpha_count = len(re.findall(r"[A-Za-zÀ-ỹ0-9]", full_text))
        return {
            "text": full_text,
            "pageCount": total_pages,
            "charCount": len(full_text),
            "isScannedOrEmpty": alpha_count < 80,
            "twoColumnDetected": two_col_any,
        }
    except Exception as exc:
        logger.warning("PyMuPDF layout extraction failed", error=str(exc))
        return {
            "text": "",
            "pageCount": 0,
            "charCount": 0,
            "isScannedOrEmpty": True,
            "twoColumnDetected": False,
        }


def prune_unverified_cv_skills(
    candidate_skills: Sequence[str],
    source_text: str,
) -> List[str]:
    """Bộ lọc Zero-Fabrication tất định: cắt bỏ mọi kỹ năng do LLM tự suy diễn không có mặt trong CV gốc."""
    src_lower = (source_text or "").lower()
    if not src_lower.strip():
        return []

    verified: List[str] = []
    seen_norm: set[str] = set()

    for raw_sk in candidate_skills:
        sk = str(raw_sk or "").strip()
        if not sk:
            continue
        sk_lower = sk.lower()
        if sk_lower in seen_norm:
            continue

        # 1. Khớp nguyên cụm trực tiếp trong văn bản gốc
        is_supported = sk_lower in src_lower

        # 2. Nếu là nhãn nhóm chuẩn (ví dụ "Python & FastAPI"), kiểm tra ít nhất 1 định danh kỹ thuật đặc trưng có thật trong CV
        if not is_supported:
            tokens = [
                tk.strip(".,;:()[]{}")
                for tk in re.findall(r"[a-zà-ỹ0-9+#._-]{2,}", sk_lower)
            ]
            distinctive = [
                tk
                for tk in tokens
                if len(tk) >= 2 and tk not in GENERIC_SKILL_STOPWORDS
            ]
            for tk in distinctive:
                escaped = re.escape(tk)
                if re.search(rf"(?<![a-z0-9]){escaped}(?![a-z0-9])", src_lower):
                    is_supported = True
                    break

        if is_supported:
            seen_norm.add(sk_lower)
            verified.append(sk)

    return verified


def extract_cv_6_blocks_deterministic(text: str, known_skills_table: Sequence[Any]) -> Dict[str, Any]:
    """Bộ phân tích mục 6 khối CV cục bộ không tốn LLM (dùng làm nền kiểm chứng và fallback offline)."""
    clean_text = (text or "").strip()
    lower = clean_text.lower()

    # 1. Liên hệ cơ bản (Email, SĐT quốc tế/VN, GitHub, LinkedIn kể cả khi thiếu https://)
    email_m = re.search(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", clean_text)
    phone_m = re.search(r"(?:\+?84|0)(?:[\s.-]*\d){8,10}", clean_text)
    github_m = re.search(r"(?:https?://)?(?:www\.)?github\.com/[A-Za-z0-9_.-]+", clean_text, re.I)
    linkedin_m = re.search(r"(?:https?://)?(?:www\.)?linkedin\.com/in/[A-Za-z0-9_.-]+", clean_text, re.I)

    def _ensure_https(raw_url: Optional[str]) -> Optional[str]:
        if not raw_url:
            return None
        u = raw_url.strip().rstrip(".,;)")
        return u if u.lower().startswith("http") else f"https://{u}"

    # 2. Kỹ năng thực chứng xuất hiện trực tiếp trong CV
    explicit_tech_tokens = [
        "Python", "FastAPI", "AsyncIO", "Pydantic", "Pytest", "TypeScript", "JavaScript", "C++",
        "Node.js", "Express.js", "Express", "NestJS", "React", "Next.js", "Tailwind CSS", "Three.js",
        "PostgreSQL", "SQL Server", "MySQL", "MongoDB", "Redis", "pgvector", "SQL", "Socket.IO",
        "Docker", "Kubernetes", "GitHub Actions", "CI/CD", "Linux", "Git",
        "LangGraph", "LangChain", "Hybrid RAG", "ONNX Runtime", "PyTorch", "OpenCV", "OpenVINO",
        "Deep Learning", "Computer Vision", "XGBoost", "CLIP", "Faster-Whisper",
        "Apache Kafka", "PySpark", "Apache Spark", "Apache Iceberg", "Airflow", "dbt", "Drizzle ORM",
    ]
    detected_skills: List[str] = []
    for kw in explicit_tech_tokens:
        pat = rf"(?<![a-z0-9]){re.escape(kw.lower())}(?![a-z0-9])"
        if re.search(pat, lower):
            detected_skills.append(kw)

    if not detected_skills:
        for label, _w, patterns in known_skills_table:
            if any(re.search(p, lower) for p in patterns):
                detected_skills.append(str(label))

    # 3. Chia dòng theo từng mục tiêu đề (Section-Aware Line Grouping, hỗ trợ cả CV tiếng Anh LaTeX & tiếng Việt)
    lines = [
        re.sub(r"^[§ïƒ#\uf000-\uf8ff]+\s*", "", re.sub(r"\s+", " ", ln)).strip()
        for ln in clean_text.splitlines()
        if ln.strip()
    ]
    lines = [ln for ln in lines if ln]
    full_name = ""
    headline = ""
    if lines:
        first_ln = lines[0]
        if " - " in first_ln and len(first_ln) <= 90 and "@" not in first_ln:
            parts = [p.strip() for p in first_ln.split(" - ", 1)]
            full_name = parts[0]
            headline = parts[1]
        elif len(first_ln) <= 55 and not any(ch.isdigit() for ch in first_ln) and "@" not in first_ln:
            full_name = first_ln
            if len(lines) > 1 and len(lines[1]) <= 80 and "@" not in lines[1] and ":" not in lines[1]:
                headline = lines[1]

    section_headers = {
        "OBJECTIVE": r"^(?:mục\s+tiêu(?:\s+nghề\s+nghiệp)?|career\s+objective|(?:professional\s+)?summary|profile|about\s+me|giới\s+thiệu)\s*:?$",
        "PROJECTS": r"^(?:dự\s+án(?:\s+thực\s+tế|\s+cá\s+nhân|\s+tiêu\s+biểu)?|(?:featured\s+|selected\s+|personal\s+|academic\s+|key\s+)?projects?)\s*:?$",
        "EXPERIENCE": r"^(?:kinh\s+nghiệm(?:\s+làm\s+việc)?|(?:work\s+|professional\s+)?experience|employment)\s*:?$",
        "EDUCATION": r"^(?:học\s+vấn|education|trình\s+độ\s+học\s+vấn)\s*:?$",
        "AWARDS": r"^(?:chứng\s+chỉ(?:\s*[&và]+\s*giải\s+thưởng)?|giải\s+thưởng|certificates?|certifications?|(?:honors?\s*&\s*)?awards?(?:\s*&\s*(?:honors?|recognition|certifications?))?)\s*:?$",
        "SKILLS": r"^(?:kỹ\s+năng(?:\s+công\s+nghệ|\s+chuyên\s+môn)?|(?:technical\s+|core\s+)?skills?)\s*:?$",
    }

    sections: Dict[str, List[str]] = {k: [] for k in section_headers}
    current_sec: Optional[str] = None
    for ln in lines:
        matched_sec = None
        for sec_key, sec_pat in section_headers.items():
            if re.match(sec_pat, ln, flags=re.IGNORECASE):
                matched_sec = sec_key
                break
        if matched_sec:
            current_sec = matched_sec
            continue
        if current_sec:
            sections[current_sec].append(ln)

    career_objective = " ".join(sections["OBJECTIVE"][:3]).strip()[:500]

    # Dự án (Projects — hỗ trợ cả bố cục có dòng công nghệ phụ dưới tiêu đề dự án trước các gạch đầu dòng •)
    projects: List[Dict[str, Any]] = []
    proj_lines = sections["PROJECTS"]
    idx = 0
    while idx < len(proj_lines) and len(projects) < 6:
        ln = proj_lines[idx]
        if not ln.startswith(("-", "•", "*")) and 4 <= len(ln) <= 130:
            subtitle_tech = ""
            j = idx + 1
            if (
                j < len(proj_lines)
                and not proj_lines[j].startswith(("-", "•", "*"))
                and j + 1 < len(proj_lines)
                and proj_lines[j + 1].startswith(("-", "•", "*"))
            ):
                subtitle_tech = proj_lines[j]
                j += 1
            bullets: List[str] = []
            while j < len(proj_lines) and proj_lines[j].startswith(("-", "•", "*")):
                b_item = proj_lines[j].lstrip("-•* ").strip()
                k = j + 1
                while (
                    k < len(proj_lines)
                    and not proj_lines[k].startswith(("-", "•", "*"))
                    and not re.search(r"(?:0?\d/)?20\d{2}\s*[-–]\s*(?:(?:0?\d/)?20\d{2}|nay|present|current)", proj_lines[k], re.I)
                    and len(proj_lines[k]) > 35
                ):
                    b_item = f"{b_item} {proj_lines[k].strip()}"
                    k += 1
                bullets.append(b_item)
                j = k
            if bullets:
                period_m = re.search(r"((?:0?\d/)?20\d{2}\s*[-–]\s*(?:(?:0?\d/)?20\d{2}|nay|present|current))", ln, re.I)
                period_str = period_m.group(1) if period_m else ""
                clean_title = ln.replace(period_str, "").strip(" -–—|()")
                tech_str = subtitle_tech or ", ".join(
                    prune_unverified_cv_skills(detected_skills, " ".join([ln, *bullets]))[:6]
                )
                projects.append(
                    {
                        "id": f"proj-{len(projects) + 1}",
                        "name": clean_title or ln,
                        "role": "AI / Full-Stack Developer",
                        "period": period_str,
                        "techStack": tech_str,
                        "highlights": bullets[:4],
                        "bullets": bullets[:4],
                    }
                )
                idx = j
                continue
        idx += 1

    # Kinh nghiệm làm việc (Work Experience)
    work_exp: List[Dict[str, Any]] = []
    exp_lines = sections["EXPERIENCE"]
    idx = 0
    while idx < len(exp_lines) and len(work_exp) < 4:
        ln = exp_lines[idx]
        if not ln.startswith(("-", "•", "*")) and len(ln) <= 120:
            bullets = []
            j = idx + 1
            while j < len(exp_lines) and exp_lines[j].startswith(("-", "•", "*")):
                bullets.append(exp_lines[j].lstrip("-•* ").strip())
                j += 1
            parts = [p.strip() for p in re.split(r"\s*[|–-]\s*", ln) if p.strip()]
            company = parts[0] if parts else ln
            position = parts[1] if len(parts) >= 2 else "Software Engineer Intern / Developer"
            period = parts[2] if len(parts) >= 3 else ""
            work_exp.append(
                {
                    "id": f"exp-{len(work_exp) + 1}",
                    "company": company,
                    "position": position,
                    "period": period,
                    "summary": " ".join(bullets) if bullets else "",
                }
            )
            idx = max(idx + 1, j)
        else:
            idx += 1

    # Học vấn (Education)
    education: List[Dict[str, Any]] = []
    for ed_ln in sections["EDUCATION"][:3]:
        if ed_ln.startswith(("-", "•", "*")):
            ed_ln = ed_ln.lstrip("-•* ").strip()
        if len(ed_ln) >= 6:
            gpa_m = re.search(r"(?:GPA\s*[:=]?\s*\d\.\d{1,2}(?:/4\.0)?)", ed_ln, re.I)
            yr_m = re.search(r"(20\d{2}\s*[-–]\s*(?:20\d{2}|nay|present))", ed_ln, re.I)
            education.append(
                {
                    "id": f"edu-{len(education) + 1}",
                    "school": ed_ln.split("|")[0].split("–")[0].strip(),
                    "degree": ed_ln,
                    "period": yr_m.group(1) if yr_m else "",
                    "gpaOrHonors": gpa_m.group(0) if gpa_m else "",
                }
            )

    # Chứng chỉ & Giải thưởng (Awards & Certifications)
    awards: List[Dict[str, Any]] = []
    for aw_ln in sections["AWARDS"][:5]:
        clean_aw = aw_ln.lstrip("-•* ").strip()
        if len(clean_aw) >= 4:
            awards.append(
                {
                    "id": f"cert-{len(awards) + 1}",
                    "title": clean_aw,
                    "issuer": "",
                    "dateOrCode": "",
                }
            )

    return {
        "fullName": full_name or None,
        "headline": headline or None,
        "careerObjective": career_objective or None,
        "email": email_m.group(0) if email_m else None,
        "phone": re.sub(r"\s+", "", phone_m.group(0)) if phone_m else None,
        "githubUrl": _ensure_https(github_m.group(0)) if github_m else None,
        "linkedinUrl": _ensure_https(linkedin_m.group(0)) if linkedin_m else None,
        "skills": detected_skills[:18],
        "projects": projects,
        "workExperience": work_exp,
        "education": education,
        "awardsAndCerts": awards,
    }


def get_cached_cv_parse(cache_digest: str) -> Optional[Dict[str, Any]]:
    with _cv_parse_cache_lock:
        hit = _cv_parse_cache.get(cache_digest)
        if hit is not None:
            _cv_parse_cache.move_to_end(cache_digest)
            return dict(hit)
    return None


def set_cached_cv_parse(cache_digest: str, result: Dict[str, Any]) -> None:
    with _cv_parse_cache_lock:
        _cv_parse_cache[cache_digest] = dict(result)
        _cv_parse_cache.move_to_end(cache_digest)
        while len(_cv_parse_cache) > 96:
            _cv_parse_cache.popitem(last=False)


def normalize_tech_speech_vi(text: str) -> str:
    """Chuẩn hóa hình thái ký hiệu kỹ thuật cho bộ đọc `edge-tts` (`< 0.1ms`, 0 LLM call).

    Giữ nguyên các từ tiếng Anh đọc tự nhiên (`Python`, `database`, `transaction`, `pipeline`, `Docker`, `RAG`)
    và chỉ tách các từ viết tắt đánh vần chữ cái (`SQL` -> `S Q L`, `JWT` -> `J W T`), từ ghép kỹ thuật
    (`FastAPI` -> `Fast A P I`, `pgvector` -> `P G vector`) cùng đơn vị đo lường (`p95`, `120ms`).
    """
    s = (text or "").strip()
    if not s:
        return ""

    # Xóa ký hiệu định dạng Markdown để bộ đọc không đọc dấu sao / dấu thăng
    s = re.sub(r"[`*_#~]+", " ", s)
    s = re.sub(r"\s*·\s*", ", ", s)

    # Đơn vị kỹ thuật và độ phức tạp thuật toán
    s = re.sub(r"\b[pP](50|90|95|99)\b", r"P \1", s)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*ms\b", r"\1 mili giây", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*rps\b", r"\1 request trên giây", s, flags=re.I)
    s = re.sub(r"\bO\(1\)", "O 1", s)
    s = re.sub(r"\bO\(log\s*n\)", "O log N", s, flags=re.I)
    s = re.sub(r"\bO\(n\)", "O N", s, flags=re.I)

    # Từ ghép công nghệ phổ biến
    for pat, replacement in COMPOUND_TECH_PRONUNCIATIONS:
        s = re.sub(pat, replacement, s, flags=re.IGNORECASE)

    # Tách định danh rắn có dấu gạch dưới `gateway_txn_id` -> `gateway txn id`
    s = re.sub(r"\b([A-Za-z0-9]+)_([A-Za-z0-9_]+)\b", lambda m: m.group(0).replace("_", " "), s)

    # Tách các từ viết tắt chữ HOA đánh vần từng chữ cái (`SQL` -> `S Q L`, `HNSW` -> `H N S W`)
    def _expand_acronym(match: re.Match[str]) -> str:
        word = match.group(0)
        if word.upper() in SPELLED_TECH_ACRONYMS:
            return " ".join(list(word.upper()))
        return word

    s = re.sub(r"\b[A-Z]{2,5}\b", _expand_acronym, s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


NATURAL_VI_TECH_PHONETICS: List[Tuple[str, str]] = [
    (r"\bfastapi\b", "phát ây pi ai"),
    (r"\bpostgresql\b", "pốt grét ét kiu eo"),
    (r"\bpostgres\b", "pốt grét"),
    (r"\bmysql\b", "mai ét kiu eo"),
    (r"\bnosql\b", "nô ét kiu eo"),
    (r"\bsqlite\b", "ét kiu lai"),
    (r"\bgraphql\b", "gráp kiu eo"),
    (r"\bpgvector\b", "pi di véc tơ"),
    (r"\basyncpg\b", "ây xinh pi di"),
    (r"\basyncio\b", "ây xinh ai ô"),
    (r"\bpyspark\b", "pai spác"),
    (r"\bpytorch\b", "pai tót"),
    (r"\bpytest\b", "pai tét"),
    (r"\blanggraph\b", "lang gráp"),
    (r"\blangchain\b", "lang chên"),
    (r"\blivekit\b", "lai kít"),
    (r"\btypescript\b", "tai scờ ríp"),
    (r"\bjavascript\b", "gia va scờ ríp"),
    (r"\bnode\.?js\b", "nốt dây ét"),
    (r"\bnext\.?js\b", "nếch dây ét"),
    (r"\bnest\.?js\b", "nét dây ét"),
    (r"\bllmops\b", "eo eo em ốp"),
    (r"\bmlops\b", "em eo ốp"),
    (r"\bdevops\b", "đép ốp"),
    (r"\bci/cd\b", "xi ai xi đi"),
    (r"\brestful\s+api\b", "rét phun ây pi ai"),
    (r"\brest\s+api\b", "rét ây pi ai"),
    (r"\bui/ux\b", "iu ai iu ích"),
    (r"\bapi\b", "ây pi ai"),
    (r"\bsql\b", "ét kiu eo"),
    (r"\bjwt\b", "dây đắp bồ liu ti"),
    (r"\bllm\b", "eo eo em"),
    (r"\bvlm\b", "vi eo em"),
    (r"\bsdk\b", "ét đi cây"),
    (r"\boop\b", "ô ô pi"),
    (r"\bcpu\b", "xi pi iu"),
    (r"\bgpu\b", "di pi iu"),
    (r"\bhttp\b", "hát tê tê pê"),
    (r"\bhttps\b", "hát tê tê pê ét"),
    (r"\bjson\b", "dây sơn"),
    (r"\brbac\b", "a bi ây xi"),
    (r"\bacid\b", "ây xít"),
    (r"\bhnsw\b", "hát en ét đắp bồ liu"),
    (r"\brrf\b", "a a ép"),
]

GEMINI_TTS_MODELS: Tuple[str, ...] = (
    "gemini-3.8-flash-lite-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-preview-tts",
)


def format_natural_vi_spoken_phonetics(text: str) -> str:
    """Chuyển đổi câu hỏi kỹ thuật sang dạng phiên âm Việt-Anh mềm mại cho tầng dự phòng `edge-tts` (tránh đánh vần 'Ét Quy Lờ')."""
    s = (text or "").strip()
    if not s:
        return ""
    s = re.sub(r"[`*_#~]+", " ", s)
    s = re.sub(r"\s*·\s*", ", ", s)
    s = re.sub(r"\b[pP](50|90|95|99)\b", r"pi \1", s)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*ms\b", r"\1 mili giây", s, flags=re.I)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*rps\b", r"\1 request trên giây", s, flags=re.I)
    s = re.sub(r"\b([A-Za-z0-9]+)_([A-Za-z0-9_]+)\b", lambda m: m.group(0).replace("_", " "), s)
    for pat, replacement in NATURAL_VI_TECH_PHONETICS:
        s = re.sub(pat, replacement, s, flags=re.IGNORECASE)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _wrap_pcm24k_as_wav(pcm_bytes: bytes, sample_rate: int = 24000) -> bytes:
    """Đóng gói luồng PCM `audio/L16;rate=24000` của Gemini TTS thành tệp RIFF WAV chuẩn trình duyệt trong `0.1ms`."""
    import wave

    wav_buf = io.BytesIO()
    with wave.open(wav_buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm_bytes)
    return wav_buf.getvalue()


def strip_tts_meta_instruction_prefix(text: str) -> str:
    """Loại bỏ triệt để mọi tiền tố hướng dẫn vai diễn / system prompt nếu vô tình lọt vào chuỗi đầu vào TTS."""
    s = (text or "").strip()
    if not s:
        return ""
    s = re.sub(
        r"^(?:system\s*prompt\s*:\s*|hãy\s+(?:đóng\s+vai|đọc\s+lời\s+trao\s+đổi|phát\s+âm)[^\n:]*[:\n]\s*)+",
        "",
        s,
        flags=re.IGNORECASE,
    ).strip()
    s = re.sub(r'^["“”]+|["“”]+$', "", s).strip()
    return s


async def _try_synthesize_gemini_native_tts(
    clean_text: str,
    is_female: bool,
) -> Optional[Dict[str, Any]]:
    """Tầng 1: Gọi Gemini Native Multilingual TTS xoay vòng trên bể 13 khóa.
    QUAN TRỌNG: Endpoint `*-tts` là bộ tổng hợp tiếng nói thuần túy (đọc nguyên văn mọi ký tự trong `parts[0].text`),
    do đó TUYỆT ĐỐI CHỈ truyền đúng lời thoại `spoken_dialogue`, KHÔNG ghép bất kỳ câu lệnh hướng dẫn vai diễn nào!
    """
    spoken_dialogue = strip_tts_meta_instruction_prefix(clean_text)
    if not spoken_dialogue:
        return None

    candidate_keys = resolve_domain_gemini_key_candidates("career", advance_rr=True)
    if not candidate_keys:
        return None

    voice_name = "Aoede" if is_female else "Orus"

    attempts: List[Tuple[str, str]] = []
    for tts_model in GEMINI_TTS_MODELS:
        for key in candidate_keys:
            if is_key_model_available(key, tts_model):
                attempts.append((key, tts_model))
                if len(attempts) >= 2:
                    break
        if len(attempts) >= 2:
            break

    if not attempts:
        return None

    client = get_http_client()
    for api_key, tts_model in attempts:
        try:
            res = await client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{tts_model}:generateContent",
                headers={"x-goog-api-key": api_key},
                json={
                    "contents": [{"parts": [{"text": spoken_dialogue}]}],
                    "generationConfig": {
                        "responseModalities": ["AUDIO"],
                        "speechConfig": {
                            "voiceConfig": {
                                "prebuiltVoiceConfig": {"voiceName": voice_name}
                            }
                        },
                    },
                },
                timeout=6.0,
            )
            if res.status_code in (400, 403, 404, 429, 503):
                err_txt = res.text[:220] if isinstance(getattr(res, "text", None), str) else ""
                mark_key_model_cooldown(api_key, tts_model, res.status_code, err_txt)
                continue
            res.raise_for_status()
            parts = ((res.json().get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            for p in parts:
                inline = p.get("inlineData") or {}
                b64_data = str(inline.get("data") or "").strip()
                mime = str(inline.get("mimeType") or "").lower()
                if b64_data:
                    raw_audio = base64.b64decode(b64_data)
                    if len(raw_audio) < 256:
                        continue
                    if "l16" in mime or "pcm" in mime:
                        rate_match = re.search(r"rate=(\d+)", mime)
                        sr = int(rate_match.group(1)) if rate_match else 24000
                        wav_bytes = _wrap_pcm24k_as_wav(raw_audio, sample_rate=sr)
                        return {
                            "audioBase64": base64.b64encode(wav_bytes).decode("ascii"),
                            "mimeType": "audio/wav",
                            "voiceId": f"{tts_model}:{voice_name}",
                            "normalizedText": spoken_dialogue,
                            "byteLength": len(wav_bytes),
                        }
                    return {
                        "audioBase64": b64_data,
                        "mimeType": inline.get("mimeType") or "audio/wav",
                        "voiceId": f"{tts_model}:{voice_name}",
                        "normalizedText": spoken_dialogue,
                        "byteLength": len(raw_audio),
                    }
        except Exception as exc:
            logger.warning(
                "Gemini Native TTS attempt skipped, rotating/falling back",
                key_mask=mask_api_key(api_key),
                model=tts_model,
                error=str(exc),
            )
    return None


async def synthesize_interviewer_speech_mp3(
    text: str,
    persona_gender: str = "male",
    voice_override: Optional[str] = None,
) -> Dict[str, Any]:
    """Tổng hợp giọng nói Người phỏng vấn 2 tầng: `Gemini Native Multilingual TTS` (thuần lời thoại) -> dự phòng `Edge-TTS` phiên âm tự nhiên."""
    import edge_tts

    raw_clean = re.sub(r"[`*_#~]+", " ", (text or "").strip())
    raw_clean = strip_tts_meta_instruction_prefix(re.sub(r"\s+", " ", raw_clean).strip())
    if not raw_clean:
        raise ValueError("Nội dung câu hỏi cần đọc trống")

    is_female = str(persona_gender or "").strip().lower() in ("female", "nu", "nữ", "hoaimy")
    cache_key = hashlib.sha256(
        f"v3_pure_tts|{is_female}|{voice_override or ''}|{raw_clean}".encode("utf-8")
    ).hexdigest()
    with _tts_audio_cache_lock:
        cached = _tts_audio_cache.get(cache_key)
        if cached is not None:
            _tts_audio_cache.move_to_end(cache_key)
            return dict(cached)

    if not voice_override:
        gemini_tts = await _try_synthesize_gemini_native_tts(raw_clean, is_female=is_female)
        if gemini_tts is not None:
            with _tts_audio_cache_lock:
                _tts_audio_cache[cache_key] = dict(gemini_tts)
                _tts_audio_cache.move_to_end(cache_key)
                while len(_tts_audio_cache) > 128:
                    _tts_audio_cache.popitem(last=False)
            return gemini_tts

    phonetic_text = format_natural_vi_spoken_phonetics(raw_clean)
    voice_id = voice_override or (
        "vi-VN-HoaiMyNeural" if is_female else "vi-VN-NamMinhNeural"
    )
    rate = "+0%"
    pitch = "+0Hz"

    async def _stream_edge_tts_once() -> bytes:
        communicate = edge_tts.Communicate(
            text=phonetic_text,
            voice=voice_id,
            rate=rate,
            pitch=pitch,
        )
        mp3_buf = io.BytesIO()
        async for chunk in communicate.stream():
            if chunk.get("type") == "audio" and chunk.get("data"):
                mp3_buf.write(chunk["data"])
        return mp3_buf.getvalue()

    mp3_bytes = b""
    last_tts_err: Optional[Exception] = None
    for attempt in range(3):
        try:
            mp3_bytes = await asyncio.wait_for(_stream_edge_tts_once(), timeout=4.5)
            if len(mp3_bytes) >= 128:
                break
        except Exception as exc:
            last_tts_err = exc
        if attempt < 2:
            await asyncio.sleep(0.2 * (attempt + 1))

    if len(mp3_bytes) < 128:
        raise RuntimeError(
            f"edge-tts returned empty audio stream: {last_tts_err or '0 bytes'}"
        )

    payload = {
        "audioBase64": base64.b64encode(mp3_bytes).decode("ascii"),
        "mimeType": "audio/mpeg",
        "voiceId": voice_id,
        "normalizedText": phonetic_text,
        "byteLength": len(mp3_bytes),
    }
    with _tts_audio_cache_lock:
        _tts_audio_cache[cache_key] = dict(payload)
        _tts_audio_cache.move_to_end(cache_key)
        while len(_tts_audio_cache) > 128:
            _tts_audio_cache.popitem(last=False)
    return payload


def _decode_browser_audio_to_16k_wav(audio_bytes: bytes, ext_hint: str = ".webm") -> Tuple[Path, float]:
    """Giải mã âm thanh thu từ trình duyệt (`.webm`/`.ogg`/`.wav`/`.mp4`) sang chuẩn `16kHz Mono PCM WAV` bằng `PyAV`."""
    import av
    import wave

    tmp_dir = Path(tempfile.mkdtemp(prefix="interview_stt_"))
    raw_in = tmp_dir / f"in{ext_hint if ext_hint.startswith('.') else '.' + ext_hint}"
    wav_out = tmp_dir / "resampled_16k.wav"
    raw_in.write_bytes(audio_bytes)

    container = av.open(str(raw_in))
    resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
    pcm_chunks: List[bytes] = []
    total_samples = 0

    for frame in container.decode(audio=0):
        out_frames = resampler.resample(frame)
        if not isinstance(out_frames, list):
            out_frames = [out_frames] if out_frames is not None else []
        for of in out_frames:
            arr = of.to_ndarray()
            pcm_bytes = arr.astype(np.int16, copy=False).tobytes()
            pcm_chunks.append(pcm_bytes)
            total_samples += int(arr.size)

    # Flush resampler
    flushed = resampler.resample(None)
    if flushed:
        if not isinstance(flushed, list):
            flushed = [flushed]
        for of in flushed:
            arr = of.to_ndarray()
            pcm_chunks.append(arr.astype(np.int16, copy=False).tobytes())
            total_samples += int(arr.size)
    container.close()

    with wave.open(str(wav_out), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"".join(pcm_chunks))

    duration_sec = round(total_samples / 16000.0, 2)
    try:
        raw_in.unlink(missing_ok=True)
    except Exception:
        pass
    return wav_out, max(0.5, duration_sec)


WHISPER_SILENCE_HALLUCINATION_PATTERNS: Tuple[str, ...] = (
    r"cảm\s+ơn\s+(?:các\s+bạn|quý\s+vị)\s+đã\s+(?:theo\s+dõi|xem|lắng\s+nghe)",
    r"hãy\s+(?:đăng\s+ký|subscribe|like\s+và\s+share)\s+kênh",
    r"thời\s+điểm\s+hiện\s+tại\s+khi\s+mà\s+thị\s+trường\s+việc\s+làm\s+đang\s+có\s+rất\s+là\s+nhiều\s+biến\s+động",
    r"subtitles?\s+by|amara\.org|la\s+la\s+school|ghiền\s+mì\s+gõ",
    r"^[\s.,!?…\-–—]+$",
)


def _is_whisper_hallucination(text: str, voiced_sec: float) -> bool:
    """Loại bỏ các câu ảo giác kinh điển của Whisper khi đầu vào là tiếng thở, tiếng click chuột hoặc khoảng lặng."""
    clean = (text or "").strip()
    if not clean:
        return True
    low = clean.lower()
    for pat in WHISPER_SILENCE_HALLUCINATION_PATTERNS:
        if re.search(pat, low, flags=re.IGNORECASE):
            return True
    # Phát hiện lặp cụm từ vô nghĩa ("Dạ vâng. Dạ vâng. Dạ vâng.") trên đoạn ghi âm ngắn
    words = low.split()
    if len(words) >= 8 and len(set(words)) <= 2:
        return True
    if voiced_sec < 0.65 and len(words) >= 14:
        return True
    return False


def _build_pure_interview_tech_glossary(context_hints: Sequence[str]) -> str:
    """Trích xuất danh sách thuần từ khóa công nghệ & tên đồ án (ngăn cách bằng dấu phẩy, KHÔNG có câu dẫn văn xuôi)
    để mồi cho `whisper-large-v3-turbo` mà không gây ảo giác nối tiếp câu YouTube.
    """
    raw_glossary = extract_dynamic_technical_glossary(
        [h for h in context_hints if h and str(h).strip()],
        title_context="",
        max_terms=42,
        max_chars=480,
    )
    # Gỡ bỏ tiền tố 'Bài giảng ...:' để chỉ giữ chuỗi từ khóa thuần túy
    pure_terms = re.sub(r"^[^:]{0,60}:\s*", "", raw_glossary).rstrip(".")
    base_core = "Python, FastAPI, PyTorch, TensorFlow, OpenCV, PostgreSQL, pgvector, Hybrid RAG, Docker, Git, REST API"
    merged_items: List[str] = []
    seen_lower: set[str] = set()
    for token in [*(t.strip() for t in pure_terms.split(",")), *(t.strip() for t in base_core.split(","))]:
        if token and token.lower() not in seen_lower:
            seen_lower.add(token.lower())
            merged_items.append(token)
    return ", ".join(merged_items[:44])[:520]


async def _try_transcribe_groq_whisper_turbo(
    wav_path: Path,
    pure_glossary: str,
    voiced_sec: float,
) -> Optional[Tuple[str, str]]:
    """Tầng 1 (SOTA ~300ms): Gọi `whisper-large-v3-turbo` (809M tham số) trên Groq LPU để nhận diện cực chuẩn tiếng Việt pha thuật ngữ tiếng Anh."""
    groq_key = (settings.GROQ_API_KEY or "").strip()
    if not groq_key or not wav_path.exists() or wav_path.stat().st_size > 18 * 1024 * 1024:
        return None

    wav_bytes = wav_path.read_bytes()
    client = get_http_client()
    for groq_model in ("whisper-large-v3-turbo", "whisper-large-v3"):
        try:
            res = await client.post(
                "https://api.groq.com/openai/v1/audio/transcriptions",
                headers={"Authorization": f"Bearer {groq_key}"},
                data={
                    "model": groq_model,
                    "language": "vi",
                    "temperature": "0",
                    "response_format": "verbose_json",
                    "prompt": pure_glossary[:480],
                },
                files={"file": ("answer_16k.wav", wav_bytes, "audio/wav")},
                timeout=10.0,
            )
            if res.status_code in (401, 403, 429, 503):
                continue
            res.raise_for_status()
            payload = res.json()
            raw_segments = payload.get("segments")
            if isinstance(raw_segments, list) and raw_segments:
                kept: List[str] = []
                for seg in raw_segments:
                    if not isinstance(seg, dict):
                        continue
                    no_speech_p = float(seg.get("no_speech_prob") or 0.0)
                    avg_lp = float(seg.get("avg_logprob") or 0.0)
                    seg_txt = str(seg.get("text") or "").strip()
                    if not seg_txt:
                        continue
                    if no_speech_p > 0.72 and avg_lp < -1.0:
                        continue
                    kept.append(seg_txt)
                joined = normalize_technical_transcript(" ".join(kept).strip())
            else:
                joined = normalize_technical_transcript(str(payload.get("text") or "").strip())

            if joined and not _is_whisper_hallucination(joined, voiced_sec):
                return joined, f"GROQ_{groq_model.upper().replace('-', '_')}"
        except Exception as exc:
            logger.warning("Groq Whisper STT attempt skipped", model=groq_model, error=str(exc))
    return None


async def _try_transcribe_gemini_multimodal_audio(
    wav_path: Path,
    pure_glossary: str,
    voiced_sec: float,
) -> Optional[Tuple[str, str]]:
    """Tầng 2: Dự phòng nhận diện giọng nói song ngữ Việt-Anh qua bể 13 khóa Gemini Multimodal Audio khi Groq bận."""
    if not wav_path.exists() or wav_path.stat().st_size > 10 * 1024 * 1024:
        return None
    try:
        mm_res = await LLMGateway.generate_multimodal_json(
            system_instruction=(
                "Bạn là bộ gỡ băng giọng nói phỏng vấn kỹ thuật CNTT song ngữ Việt - Anh chính xác nguyên văn. "
                "Chỉ ghi lại đúng lời người nói thực sự phát âm trong file âm thanh, giữ chuẩn tên công nghệ tiếng Anh "
                f"(ưu tiên đối chiếu chính tả các từ khóa nếu có phát âm tương ứng: {pure_glossary[:360]}). "
                "Nếu file âm thanh chỉ có tiếng ồn hoặc im lặng không có lời nói, trả về chuỗi rỗng."
            ),
            prompt='Trả về JSON thuần: {"transcript": "nguyên văn câu trả lời nghe được hoặc chuỗi rỗng"}',
            media_bytes=wav_path.read_bytes(),
            mime_type="audio/wav",
            temperature=0.0,
            domain="career",
        )
        txt = normalize_technical_transcript(str(mm_res.get("transcript") or "").strip())
        if txt and not _is_whisper_hallucination(txt, voiced_sec):
            return txt, "GEMINI_MULTIMODAL_AUDIO_STT"
    except Exception as exc:
        logger.warning("Gemini Multimodal Audio STT fallback skipped", error=str(exc))
    return None


async def transcribe_interview_answer_audio(
    audio_base64: str,
    mime_type: str = "audio/webm",
    context_hints: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """Gỡ băng câu trả lời phỏng vấn 3 tầng độ chính xác cao:
    `VAD Chống Ảo Giác Khoảng Lặng` -> `Groq whisper-large-v3-turbo (809M)` -> `Gemini Audio Pool` -> `Faster-Whisper Local`.
    """
    clean_b64 = re.sub(r"^data:[^;]+;base64,", "", (audio_base64 or "").strip())
    audio_bytes = base64.b64decode(clean_b64)
    if len(audio_bytes) < 64:
        raise ValueError("Dữ liệu âm thanh quá ngắn hoặc rỗng")

    lower_mime = (mime_type or "").lower()
    ext = ".wav" if "wav" in lower_mime else (".ogg" if "ogg" in lower_mime else (".mp4" if "mp4" in lower_mime else ".webm"))

    wav_path: Optional[Path] = None
    try:
        wav_path, total_dur_sec = _decode_browser_audio_to_16k_wav(audio_bytes, ext_hint=ext)
        vad_info = analyze_acoustic_vad(wav_path)
        intervals = vad_info.get("voicedIntervals") or []
        speech_ratio = float(vad_info.get("speechRatio") or 0.0)
        measured_voiced_sec = round(
            sum(max(0.0, float(iv[1]) - float(iv[0])) for iv in intervals if len(iv) == 2),
            2,
        )
        voiced_sec = measured_voiced_sec if intervals else round(total_dur_sec * speech_ratio, 2)

        pure_glossary = _build_pure_interview_tech_glossary(list(context_hints or []))

        # Chặn đứng ảo giác Whisper khi người dùng bấm nhầm Micro nhưng im lặng hoàn toàn
        if voiced_sec < 0.35 or speech_ratio < 0.03:
            return {
                "transcript": "",
                "durationSeconds": round(total_dur_sec, 2),
                "voicedDurationSeconds": round(voiced_sec, 2),
                "asrEngine": "VAD_SILENCE_GUARD",
                "glossaryUsed": pure_glossary,
            }

        # Tầng 1: Groq Cloud `whisper-large-v3-turbo` (809M params, cực nhạy tiếng Việt lẫn thuật ngữ tiếng Anh)
        groq_hit = await _try_transcribe_groq_whisper_turbo(wav_path, pure_glossary, voiced_sec)
        if groq_hit is not None:
            transcript_txt, engine_name = groq_hit
            return {
                "transcript": transcript_txt,
                "durationSeconds": round(total_dur_sec, 2),
                "voicedDurationSeconds": round(max(0.5, voiced_sec), 2),
                "asrEngine": engine_name,
                "glossaryUsed": pure_glossary,
            }

        # Tầng 2: Bể 13 khóa Gemini Multimodal Audio
        gemini_hit = await _try_transcribe_gemini_multimodal_audio(wav_path, pure_glossary, voiced_sec)
        if gemini_hit is not None:
            transcript_txt, engine_name = gemini_hit
            return {
                "transcript": transcript_txt,
                "durationSeconds": round(total_dur_sec, 2),
                "voicedDurationSeconds": round(max(0.5, voiced_sec), 2),
                "asrEngine": engine_name,
                "glossaryUsed": pure_glossary,
            }

        # Tầng 3: Faster-Whisper nội bộ trên GPU / CPU (offline fallback)
        asr_res = await transcribe_media_pipeline(
            media_path=str(wav_path),
            language="vi",
            domain_glossary=pure_glossary,
            model_size_override=settings.WHISPER_MODEL_SIZE,
            enable_vad=True,
        )
        segments = asr_res.get("segments") or []
        transcript = " ".join(str(seg.get("text") or "").strip() for seg in segments).strip()
        if _is_whisper_hallucination(transcript, voiced_sec):
            transcript = ""
        return {
            "transcript": transcript,
            "durationSeconds": round(total_dur_sec, 2),
            "voicedDurationSeconds": round(max(0.5, voiced_sec), 2),
            "asrEngine": asr_res.get("engine", "FASTER_WHISPER"),
            "glossaryUsed": pure_glossary,
        }
    finally:
        if wav_path is not None:
            try:
                parent = wav_path.parent
                wav_path.unlink(missing_ok=True)
                parent.rmdir()
            except Exception:
                pass


def detect_honest_unfamiliar(answer_text: str) -> bool:
    """Nhận diện ứng viên trả lời trung thực rằng mình chưa biết / chưa từng làm phần kỹ thuật đang hỏi."""
    clean = (answer_text or "").strip().lower()
    if not clean:
        return False
    word_count = len(clean.split())
    if word_count > 55:
        return False
    return any(re.search(pat, clean, flags=re.IGNORECASE) for pat in HONEST_UNFAMILIAR_PATTERNS)


def build_4_turn_blueprint_deterministic(
    candidate_name: str,
    cv_data: Dict[str, Any],
    target_role: str,
    target_level: str,
    jd_raw_text: str,
) -> List[Dict[str, Any]]:
    """Khung kịch bản phỏng vấn 4 lượt chuẩn Hội đồng Kỹ thuật (kèm neo kiến thức bắt buộc `expectedMechanisms`)."""
    projects = cv_data.get("projects") if isinstance(cv_data.get("projects"), list) else []
    first_proj = projects[0] if projects and isinstance(projects[0], dict) else {}
    proj_name = str(first_proj.get("name") or first_proj.get("title") or "").strip()
    proj_tech = str(first_proj.get("techStack") or "").strip()
    short_name = (candidate_name or "bạn").strip().split()[-1] if candidate_name else "bạn"

    combined = f"{target_role} {jd_raw_text}".lower()
    lvl = (target_level or "FRESHER").upper()

    proj_ref = f'dự án "{proj_name}"' if proj_name else "dự án kỹ thuật chính trong CV"
    tech_hint = f" ({proj_tech})" if proj_tech else ""

    t1 = {
        "turnIndex": 0,
        "stageTag": "Lượt 1/4 · Xác minh Đồ án thực tế trong CV",
        "focusSkill": proj_tech.split(",")[0].strip() if proj_tech else "Architecture",
        "questionText": (
            f"Chào {short_name}, mình đi thẳng vào hồ sơ nhé. Trong {proj_ref}{tech_hint}, "
            "bạn trực tiếp thiết kế luồng xử lý cốt lõi nào và điểm nghẽn kỹ thuật khó nhất bạn đã giải quyết là gì?"
        ),
        "expectedMechanisms": [
            "luồng dữ liệu / kiến trúc thành phần cụ thể",
            "nguyên nhân gây nghẽn hoặc lỗi thực tế",
            "giải pháp kỹ thuật đã áp dụng và kết quả",
        ],
    }

    t2_placeholder = {
        "turnIndex": 1,
        "stageTag": "Lượt 2/4 · Hỏi vặn sâu từ câu trả lời Lượt 1",
        "focusSkill": t1["focusSkill"],
        "questionText": (
            f"Từ thiết kế của {proj_ref} bạn vừa nêu, nếu lưu lượng truy cập tăng đột biến gấp 10 lần "
            "hoặc một dịch vụ phụ thuộc bị chậm, thành phần nào sẽ vỡ trước và bạn bảo vệ nó thế nào?"
        ),
        "expectedMechanisms": [
            "xác định đúng điểm nghẽn cổ chai (DB connection, lock, memory, timeout)",
            "cơ chế chịu lỗi (caching, queue, rate-limit, timeout/circuit breaker)",
        ],
    }

    if "kafka" in combined or "spark" in combined or "lakehouse" in combined or "dữ liệu" in combined:
        t3 = {
            "turnIndex": 2,
            "stageTag": f"Lượt 3/4 · Kỹ thuật Cốt lõi theo JD ({lvl})",
            "focusSkill": "Kafka / PySpark Streaming",
            "questionText": (
                "Sang yêu cầu chính của vị trí này nhé: khi luồng sự kiện từ Kafka vào PySpark gặp bản tin gửi trùng "
                "và đến trễ vài phút, bạn kết hợp Watermark với cơ chế chống ghi đúp xuống tầng Silver như thế nào?"
            ),
            "expectedMechanisms": ["withWatermark", "idempotent / deduplication theo event_id", "window state cleanup"],
        }
        t4 = {
            "turnIndex": 3,
            "stageTag": "Lượt 4/4 · Chẩn đoán Sự cố Production",
            "focusSkill": "Data Skew & Query Tuning",
            "questionText": (
                "Câu cuối: một job tổng hợp dữ liệu ban đêm bình thường chạy 15 phút nay treo ở 99% suốt 2 tiếng "
                "do một phân vùng bị lệch dữ liệu nặng (Data Skew). Bước đầu tiên bạn kiểm tra và xử lý là gì?"
            ),
            "expectedMechanisms": ["kiểm tra Spark UI / phân phối khóa (hot key)", "Broadcast Join hoặc Salting key"],
        }
    elif "backend" in combined or "distributed" in combined or "typescript" in combined or "redis" in combined:
        t3 = {
            "turnIndex": 2,
            "stageTag": f"Lượt 3/4 · Giao dịch ACID & Concurrency ({lvl})",
            "focusSkill": "PostgreSQL Transaction & Idempotency",
            "questionText": (
                "Giả sử cổng thanh toán bắn đồng thời 3 webhook trùng nhau cho cùng một đơn hàng do mạng chập chờn. "
                "Ở tầng PostgreSQL, bạn khóa và kiểm tra ràng buộc thế nào để không cộng tiền hoặc kích hoạt hai lần?"
            ),
            "expectedMechanisms": ["UNIQUE constraint / idempotency key", "SELECT FOR UPDATE hoặc ON CONFLICT", "ACID transaction"],
        }
        t4 = {
            "turnIndex": 3,
            "stageTag": "Lượt 4/4 · Chẩn đoán Sự cố Độ trễ P95",
            "focusSkill": "PostgreSQL Indexing & Redis Cache",
            "questionText": (
                "Câu cuối: trên môi trường Production, độ trễ P95 của API danh sách chính bỗng vọt từ 80ms lên 4 giây "
                "và CPU PostgreSQL chạm 95%. Bạn khoanh vùng nguyên nhân và hạ nhiệt theo thứ tự nào?"
            ),
            "expectedMechanisms": ["pg_stat_activity / slow query EXPLAIN ANALYZE", "thiếu index / full scan / lock contention", "connection pool hoặc cache"],
        }
    else:
        t3 = {
            "turnIndex": 2,
            "stageTag": f"Lượt 3/4 · Kiến trúc RAG & Vector DB ({lvl})",
            "focusSkill": "Hybrid RAG & pgvector",
            "questionText": (
                "Sang mảng hệ thống AI theo JD nhé: vì sao tìm kiếm thuần Vector dễ trượt các mã lỗi hoặc tên hàm chính xác, "
                "và khi lọc quyền truy cập tài liệu theo phòng ban trên PostgreSQL bạn đặt điều kiện lọc ở bước nào?"
            ),
            "expectedMechanisms": ["kết hợp BM25/tsvector với Dense Vector (Hybrid/RRF)", "pre-filtering RBAC ngay trong mệnh đề WHERE SQL trước khi đưa vào LLM"],
        }
        t4 = {
            "turnIndex": 3,
            "stageTag": "Lượt 4/4 · Kiểm soát Ảo giác & Độ trễ Production",
            "focusSkill": "LLMOps & Guardrails",
            "questionText": (
                "Câu cuối: nếu tài liệu nội bộ không có thông tin cho câu hỏi của người dùng hoặc API mô hình chính bị lỗi 429 quá tải, "
                "bạn thiết kế rào chắn từ chối và cơ chế dự phòng ra sao để hệ thống không bịa câu trả lời?"
            ),
            "expectedMechanisms": ["ngưỡng điểm tin cậy (relevance threshold) / kiểm chứng trích dẫn", "fallback model / circuit breaker / retry-after"],
        }

    return [t1, t2_placeholder, t3, t4]


KNOWN_ENTERPRISE_NAMES: List[Tuple[str, str]] = [
    (r"\bfpt\s+software\b|\bcông\s+ty\s+tnhh\s+phần\s+mềm\s+fpt\b", "FPT Software"),
    (r"\bfpt\s+smart\s+cloud\b", "FPT Smart Cloud"),
    (r"\bvng\s+digital\s+business\b|\bvng\s+corporation\b|\bvng\b", "VNG Corporation"),
    (r"\bshopee\b", "Shopee Vietnam"),
    (r"\bviettel\b", "Viettel Digital"),
    (r"\bmomo\b", "MoMo"),
    (r"\bzalo\b", "Zalo"),
    (r"\btiki\b", "Tiki"),
    (r"\bgrab\b", "Grab Vietnam"),
    (r"\bkms\s+technology\b", "KMS Technology"),
    (r"\bnab\s+innovation\b|\bnab\b", "NAB Innovation Centre Vietnam"),
    (r"\bbosch\b", "Bosch Global Software Technologies"),
    (r"\bvinai\b|\bvingroup\b|\bvinbigdata\b", "VinBigData / Vingroup"),
]


def extract_jd_structured_meta(jd_text: str, file_name: str = "") -> Dict[str, Any]:
    """Trích xuất tên công ty, chức danh, cấp bậc gợi ý, người phỏng vấn và tách riêng phần Bắt buộc vs Điểm cộng từ JD."""
    raw = (jd_text or "").strip()
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    joined_top = "\n".join(lines[:25])
    lower_all = raw.lower()

    # 1. Nhận diện tên công ty (chống dính cứng VNG và loại bỏ placeholder kiểu `[Tên công ty / Đơn vị tuyển dụng]`)
    company_name = ""
    for pat, canonical_comp in KNOWN_ENTERPRISE_NAMES:
        if re.search(pat, f"{joined_top}\n{file_name}", flags=re.IGNORECASE):
            company_name = canonical_comp
            break

    if not company_name:
        for ln in lines[:12]:
            if "[" in ln and "]" in ln:
                continue
            m_comp = re.search(
                r"(?:Công\s+ty\s+(?:TNHH|Cổ\s+phần|CP)?\s*[^—\-|()\[\]\n]{3,55}|Tập\s+đoàn\s+[^—\-|()\[\]\n]{3,45})",
                ln,
                flags=re.IGNORECASE,
            )
            if m_comp:
                cand = m_comp.group(0).strip(" ·-—|,.")
                if "tên công ty" not in cand.lower() and "đơn vị tuyển dụng" not in cand.lower():
                    company_name = cand
                    break

    if not company_name:
        company_name = "Doanh nghiệp tuyển dụng"

    # 2. Nhận diện Chức danh ứng tuyển (roleTitle)
    generic_headers = (
        "bản mô tả công việc",
        "job description",
        "thông tin tổng quan",
        "tổng quan vị trí",
        "mô tả công việc",
        "yêu cầu ứng viên",
    )
    role_title = ""
    m_table_role = re.search(
        r"Chức\s+danh\s*[:\t ]+([^\n]{4,75})(?:\n\s*([^\n:]{2,35}))?",
        joined_top,
        flags=re.IGNORECASE,
    )
    if m_table_role:
        part1 = m_table_role.group(1).strip()
        part2 = (m_table_role.group(2) or "").strip()
        if part1.endswith("/") or (part1.count("(") > part1.count(")") and part2):
            role_title = f"{part1} {part2}".strip()
        elif not re.search(r"\b(cấp\s+bậc|hình\s+thức|thu\s+nhập)\b", part1, flags=re.I):
            role_title = re.split(r"\s{2,}|\t|Cấp\s+bậc", part1)[0].strip()

    if not role_title:
        for ln in lines[:10]:
            cleaned_ln = re.sub(
                r"^.*?(?:bản\s+mô\s+tả\s+công\s+việc|job\s+description)\s*[()·\-—:]*\s*",
                "",
                ln,
                flags=re.IGNORECASE,
            ).strip()
            low_ln = cleaned_ln.lower()
            if (
                4 <= len(cleaned_ln) <= 85
                and not any(low_ln.startswith(g) for g in generic_headers)
                and "[" not in cleaned_ln
                and not low_ln.startswith(("công ty", "được thành lập", "chúng tôi"))
            ):
                role_title = cleaned_ln
                break

    if not role_title and file_name:
        stem = re.sub(r"\.[a-z0-9]{2,4}$", "", file_name, flags=re.I)
        stem = re.sub(r"^(?:mô\s+tả\s+công\s+việc|jd)[_\-\s—]*", "", stem, flags=re.I).strip()
        if 4 <= len(stem) <= 80:
            role_title = stem

    if not role_title:
        role_title = "Kỹ sư Phần mềm / AI"

    # 3. Nhận diện Cấp bậc gợi ý (detectedLevel)
    detected_level = "FRESHER"
    lvl_context = f"{role_title}\n" + "\n".join(lines[:18])
    if re.search(r"\b(intern|thực\s+tập\s+sinh|thực\s+tập)\b", lvl_context, flags=re.I):
        detected_level = "INTERN"
    elif re.search(r"\b(fresher|0\s*[-–]\s*1\s*năm|mới\s+tốt\s+nghiệp)\b", lvl_context, flags=re.I):
        detected_level = "FRESHER"
    elif re.search(r"\b(junior)\b", lvl_context, flags=re.I):
        detected_level = "JUNIOR"
    elif re.search(r"\b(senior|middle|tech\s+lead|principal|trưởng\s+nhóm)\b", lvl_context, flags=re.I):
        detected_level = "SENIOR"

    # 4. Tách vùng Yêu cầu bắt buộc vs Điểm cộng ưu tiên (hỗ trợ cả tiêu đề xuống dòng lẫn tiêu đề có dấu hai chấm trên cùng 1 dòng)
    bonus_split = re.split(
        r"\n\s*(?:\d+(?:\.\d+)?\s*[.)]?\s*)?(?:điểm\s+cộng|ưu\s+tiên|không\s+bắt\s+buộc|nice\s+to\s+have|preferred|bonus\s+skills?)(?:[^\n:]*[:\-–]|\s*[^\n]*\n)",
        raw,
        maxsplit=1,
        flags=re.IGNORECASE,
    )
    must_have_text = bonus_split[0]
    nice_to_have_text = ""
    if len(bonus_split) > 1:
        after_bonus = re.split(
            r"\n\s*(?:\d+\s*[.)]\s*)?(?:quyền\s+lợi|chế\s+độ|phúc\s+lợi|quy\s+trình\s+tuyển\s+dụng|cách\s+thức\s+ứng\s+tuyển|kỹ\s+năng\s+mềm)[^\n]*\n",
            bonus_split[1],
            maxsplit=1,
            flags=re.IGNORECASE,
        )
        nice_to_have_text = after_bonus[0]

    # 5. Chọn chân dung Người phỏng vấn tự nhiên theo mảng chuyên môn của JD
    role_and_body = f"{role_title} {must_have_text[:1200]}".lower()
    if any(k in role_and_body for k in ("android", "ios", "kotlin", "swift", "mobile", "flutter", "react native")):
        persona = {
            "name": "Anh Trần Quốc Bảo",
            "title": "Mobile Tech Lead",
            "gender": "male",
            "domainFamily": "MOBILE",
        }
    elif any(k in role_and_body for k in ("kafka", "spark", "pyspark", "data engineer", "data pipeline", "lakehouse")):
        persona = {
            "name": "Chị Nguyễn Thu Hà",
            "title": "Engineering Manager · Data Platform",
            "gender": "female",
            "domainFamily": "DATA",
        }
    elif any(k in role_and_body for k in ("pytorch", "tensorflow", "machine learning", "deep learning", "rag", "llm", "computer vision", "ai engineer", "trí tuệ nhân tạo")):
        persona = {
            "name": "Anh Lê Minh Khoa",
            "title": "AI Tech Lead",
            "gender": "male",
            "domainFamily": "AI",
        }
    else:
        persona = {
            "name": "Anh Phạm Hoàng Nam",
            "title": "Backend Tech Lead",
            "gender": "male",
            "domainFamily": "BACKEND",
        }

    return {
        "companyName": company_name,
        "roleTitle": role_title,
        "detectedLevel": detected_level,
        "mustHaveText": must_have_text.strip(),
        "niceToHaveText": nice_to_have_text.strip(),
        "interviewerPersona": persona,
    }


def build_dynamic_interview_spine_deterministic(
    candidate_name: str,
    cv_data: Dict[str, Any],
    target_role: str,
    target_level: str,
    jd_raw_text: str,
    persona_gender: str = "male",
) -> List[Dict[str, Any]]:
    """Sinh khung chủ đề phỏng vấn tự nhiên 5-6 chặng (ẩn hoàn toàn số lượt, văn nói đối thoại như người thật)."""
    projects = cv_data.get("projects") if isinstance(cv_data.get("projects"), list) else []
    first_proj = projects[0] if projects and isinstance(projects[0], dict) else {}
    second_proj = projects[1] if len(projects) > 1 and isinstance(projects[1], dict) else {}
    proj_name = str(first_proj.get("name") or first_proj.get("title") or "").strip()
    proj_2_name = str(second_proj.get("name") or second_proj.get("title") or "").strip()
    proj_tech = str(first_proj.get("techStack") or "").strip()
    short_name = (candidate_name or "em").strip().split()[-1] if candidate_name else "em"
    pronoun = "chị" if str(persona_gender).lower() == "female" else "anh"

    combined = f"{target_role} {jd_raw_text}".lower()
    proj_ref = f'dự án "{proj_name}"' if proj_name else "dự án chính trong CV"

    spine: List[Dict[str, Any]] = [
        {
            "turnIndex": 0,
            "stageTag": "Trao đổi dự án trong hồ sơ",
            "focusSkill": proj_tech.split(",")[0].strip() if proj_tech else "Kiến trúc dự án",
            "questionText": (
                f"Chào {short_name}, {pronoun} vừa xem qua CV của em và khá ấn tượng với {proj_ref}. "
                f"Em kể ngắn gọn giúp {pronoun} phần luồng xử lý chính mà em tự tay làm trong dự án này và chỗ khó nhất lúc triển khai là gì nhé?"
            ),
            "expectedMechanisms": [
                "luồng dữ liệu và thành phần trực tiếp xây dựng",
                "vấn đề kỹ thuật thực tế phát sinh và hướng xử lý",
            ],
        },
        {
            "turnIndex": 1,
            "stageTag": "Đào sâu chi tiết triển khai",
            "focusSkill": proj_tech.split(",")[0].strip() if proj_tech else "Hiệu năng & Độ tin cậy",
            "questionText": (
                f"Ở {proj_ref} vừa rồi, nếu lượng dữ liệu đầu vào hoặc số người gọi API tăng lên gấp nhiều lần cùng lúc, "
                f"theo em khâu nào trong thiết kế hiện tại sẽ chậm đi đầu tiên và em xử lý ra sao?"
            ),
            "expectedMechanisms": [
                "xác định đúng điểm nghẽn (I/O, Database, GPU/CPU hoặc bộ nhớ)",
                "cơ chế giảm tải (batching, caching, hàng đợi hoặc giới hạn kết nối)",
            ],
        },
    ]

    if proj_2_name:
        spine.append(
            {
                "turnIndex": len(spine),
                "stageTag": "Kiểm chứng kinh nghiệm thực hành",
                "focusSkill": str(second_proj.get("techStack") or "Thực nghiệm & Đo kiểm").split(",")[0].strip(),
                "questionText": (
                    f"Ngoài ra {pronoun} thấy em còn đề cập tới dự án \"{proj_2_name}\". "
                    f"Lúc đánh giá chất lượng kết quả ở dự án đó, em dựa vào chỉ số đo lường nào để biết giải pháp của mình thực sự tốt hơn?"
                ),
                "expectedMechanisms": [
                    "chỉ số đo kiểm cụ thể (F1, accuracy, độ trễ ms, hoặc kiểm thử biên)",
                    "cách đối chiếu trước và sau khi tối ưu",
                ],
            }
        )

    if any(k in combined for k in ("pytorch", "tensorflow", "deep learning", "machine learning", "ai engineer", "trí tuệ nhân tạo", "rag")):
        spine.extend(
            [
                {
                    "turnIndex": len(spine),
                    "stageTag": "Kiến thức chuyên môn vị trí",
                    "focusSkill": "Huấn luyện & Đánh giá Mô hình / RAG",
                    "questionText": (
                        f"Mình chuyển sang yêu cầu chuyên môn của vị trí nhé. Khi đưa một mô hình AI hoặc hệ thống truy xuất vào chạy thực tế "
                        f"mà gặp các trường hợp dữ liệu nhiễu ngoài tập huấn luyện, em thường kiểm soát sai số và độ trễ suy luận bằng cách nào?"
                    ),
                    "expectedMechanisms": [
                        "chuẩn hóa/lọc dữ liệu đầu vào hoặc ngưỡng độ tin cậy (confidence threshold)",
                        "tối ưu suy luận (ONNX, batching, caching hoặc lượng tử hóa)",
                    ],
                },
                {
                    "turnIndex": len(spine) + 1,
                    "stageTag": "Kết nối API & Hệ thống",
                    "focusSkill": "FastAPI, Docker & Database",
                    "questionText": (
                        f"Khi đóng gói dịch vụ AI thành API qua FastAPI và Docker để đội Backend gọi sang, "
                        f"em tổ chức luồng xử lý bất đồng bộ và kiểm tra sức khỏe dịch vụ thế nào để một tác vụ nặng không làm treo cả server?"
                    ),
                    "expectedMechanisms": [
                        "tách tác vụ nặng sang worker/threadpool thay vì chặn event loop",
                        "timeout, healthcheck và giới hạn tài nguyên container",
                    ],
                },
                {
                    "turnIndex": len(spine) + 2,
                    "stageTag": "Xử lý tình huống vận hành",
                    "focusSkill": "Giám sát chất lượng Production",
                    "questionText": (
                        f"Thêm một tình huống thực tế nhé: sau vài tháng vận hành, kết quả dự đoán của mô hình bắt đầu lệch dần so với ban đầu "
                        f"dù code không đổi. Em sẽ kiểm tra những gì đầu tiên để tìm nguyên nhân?"
                    ),
                    "expectedMechanisms": [
                        "kiểm tra phân phối dữ liệu thực tế thay đổi (data drift)",
                        "thu thập mẫu lỗi thực tế để đánh giá lại và cập nhật dữ liệu huấn luyện",
                    ],
                },
            ]
        )
    elif any(k in combined for k in ("kafka", "spark", "pyspark", "data")):
        spine.extend(
            [
                {
                    "turnIndex": len(spine),
                    "stageTag": "Kiến thức chuyên môn vị trí",
                    "focusSkill": "Xử lý luồng dữ liệu & Chống trùng lặp",
                    "questionText": (
                        f"Sang mảng kỹ thuật dữ liệu của vị trí nhé: khi đọc luồng sự kiện thời gian thực mà có bản tin bị gửi lặp hoặc đến trễ vài phút, "
                        f"em kết hợp cơ chế cửa sổ thời gian và chống ghi trùng xuống kho dữ liệu như thế nào?"
                    ),
                    "expectedMechanisms": ["watermark", "khóa định danh chống ghi trùng (idempotent/deduplication)"],
                },
                {
                    "turnIndex": len(spine) + 1,
                    "stageTag": "Xử lý tình huống vận hành",
                    "focusSkill": "Chẩn đoán nghẽn Data Skew",
                    "questionText": (
                        f"Giả sử một tiến trình tổng hợp dữ liệu ban đêm mọi hôm chạy 15 phút là xong, hôm nay lại kẹt ở những phần trăm cuối suốt cả tiếng "
                        f"do lệch phân vùng dữ liệu. Bước đầu tiên em kiểm tra và gỡ nghẽn là gì?"
                    ),
                    "expectedMechanisms": ["kiểm tra phân phối khóa nóng (hot key)", "broadcast join hoặc salting key"],
                },
            ]
        )
    else:
        spine.extend(
            [
                {
                    "turnIndex": len(spine),
                    "stageTag": "Kiến thức chuyên môn vị trí",
                    "focusSkill": "Giao dịch Database & Chống trùng lặp",
                    "questionText": (
                        f"Sang phần kỹ thuật cốt lõi của vị trí nhé: giả sử đối tác thanh toán gửi lặp 3 request webhook cùng lúc cho một đơn hàng, "
                        f"ở tầng Database em đặt ràng buộc và khóa giao dịch thế nào để không xử lý trùng hai lần?"
                    ),
                    "expectedMechanisms": ["ràng buộc khóa duy nhất (UNIQUE / idempotency key)", "SELECT FOR UPDATE hoặc ON CONFLICT trong transaction"],
                },
                {
                    "turnIndex": len(spine) + 1,
                    "stageTag": "Xử lý tình huống vận hành",
                    "focusSkill": "Chẩn đoán độ trễ API & PostgreSQL",
                    "questionText": (
                        f"Tình huống thực tế nhé: nếu API danh sách chính đang phản hồi dưới 100ms tự nhiên vọt lên 4 giây và CPU Database tăng vọt, "
                        f"em sẽ khoanh vùng nguyên nhân theo trình tự nào?"
                    ),
                    "expectedMechanisms": ["kiểm tra truy vấn chậm EXPLAIN ANALYZE / pg_stat_activity", "index, lock contention hoặc connection pool"],
                },
            ]
        )

    for idx, item in enumerate(spine):
        item["turnIndex"] = idx
    return spine


EXTENDED_FLUFF_PATTERNS = [
    *GENERIC_BUZZWORD_PATTERNS,
    r"\btối\s+ưu\s+hóa\s+toàn\s+diện\b",
    r"\bkiến\s+trúc\s+tiên\s+tiến\b",
    r"\bnâng\s+cao\s+trải\s+nghiệm\s+người\s+dùng\b",
    r"\bđảm\s+bảo\s+hiệu\s+năng\s+vượt\s+trội\b",
    r"\btuân\s+thủ\s+quy\s+trình\s+agile\b",
    r"\ban\s+toàn\s+bảo\s+mật\s+tuyệt\s+đối\b",
]

CONCRETE_ENGINEERING_MECHANISM_PATTERNS = [
    # Database, Concurrency & Backend Architecture
    r"\bselect\s+for\s+update\b", r"\bon\s+conflict\b", r"\bunique\s+(?:index|constraint|key)\b",
    r"\bidempoten(?:t|cy)\b", r"\btransaction\b", r"\bacid\b", r"\bmvcc\b", r"\bdeadlock\b",
    r"\bindex\b", r"\bb-?tree\b", r"\bhnsw\b", r"\bpgvector\b", r"\btsvector\b", r"\bbm25\b",
    r"\brrf\b", r"\bexplain\s+analyze\b", r"\bpg_stat_activity\b", r"\bconnection\s+pool\b",
    r"\bredis\b", r"\bttl\b", r"\bcache\s+stampede\b", r"\bmutex\b", r"\brate\s*limit\b",
    r"\bcircuit\s+breaker\b", r"\bretry\b", r"\bbackoff\b", r"\btimeout\b", r"\bwebhook\b",
    r"\bthread\s*pool\b", r"\bworker\b", r"\bqueue\b", r"\bevent\s+loop\b", r"\bbatch(?:ing)?\b",
    # Streaming & Data Engineering
    r"\bwatermark\b", r"\bwithwatermark\b", r"\bkafka\b", r"\boffset\b", r"\bpartition\b",
    r"\bsalting\b", r"\bbroadcast\s+join\b", r"\bdata\s+skew\b", r"\bspark\b", r"\bpyspark\b",
    # Deep Learning, Computer Vision, NLP, RAG & MLOps
    r"\bchunk(?:ing)?\b", r"\bembedding\b", r"\bcross-?encoder\b", r"\brerank(?:er)?\b",
    r"\bpytorch\b", r"\btensorflow\b", r"\bopencv\b", r"\byolo\w*\b", r"\bcnn\b", r"\bresnet\w*\b",
    r"\btransformer\b", r"\battention\b", r"\bencoder\b", r"\bdecoder\b", r"\bocr\b", r"\bctc\b",
    r"\bstn\b", r"\bcbam\b", r"\bloss\b", r"\bcross-?entropy\b", r"\bfocal\s+loss\b", r"\bepoch\b",
    r"\baugmentation\b", r"\bk-?fold\b", r"\bensemble\b", r"\btta\b", r"\bonnx\b", r"\btensorrt\b",
    r"\bquantiz\w*\b", r"\bfine-?tun\w*\b", r"\blora\b", r"\bdata\s+drift\b", r"\bmodel\s+drift\b",
    r"\bf1(?:-?score)?\b", r"\baccuracy\b", r"\bprecision\b", r"\brecall\b", r"\biou\b", r"\bmap\b",
    r"\bvram\b", r"\bgpu\b", r"\blatency\b", r"\bthroughput\b",
    # Mobile, Web & DevOps
    r"\bkotlin\b", r"\bswift\w*\b", r"\bjetpack\b", r"\bcoroutine\w*\b", r"\bflutter\b",
    r"\bwhere\b", r"\brbac\b", r"\bjwt\b", r"\bdocker\b", r"\bfastapi\b", r"\basyncio\b",
    # Khái niệm kỹ thuật tiếng Việt thực chất (khi ứng viên diễn đạt thuần Việt qua giọng nói)
    r"\btiền\s+xử\s+lý\b", r"\btrích\s+xuất\s+đặc\s+trưng\b", r"\bhàm\s+mất\s+mát\b",
    r"\bhuấn\s+luyện\b", r"\bsuy\s+luận\b", r"\blượng\s+tử\s+hóa\b", r"\btăng\s+cường\s+dữ\s+liệu\b",
    r"\bkiểm\s+định\s+chéo\b", r"\bđộ\s+phân\s+giải\b", r"\bkhung\s+hình\b", r"\bngưỡng\s+tin\s+cậy\b",
    r"\bbất\s+đồng\s+bộ\b", r"\bhàng\s+đợi\b", r"\bchỉ\s+mục\b", r"\bkhóa\s+giao\s+dịch\b",
    r"\bchống\s+trùng\b", r"\bđiểm\s+nghẽn\b", r"\bphân\s+phối\s+dữ\s+liệu\b",
    # Con số định lượng
    r"\b\d+(?:\.\d+)?\s*(?:ms|s|rps|fps|%|gb|mb|px|pixel|x)\b", r"\bp(?:50|90|95|99)\b",
]

NATURAL_SPOKEN_HESITATION_PATTERNS = [
    r"\bà\b", r"\bừm\b", r"\bờ\b", r"\bưm\b",
    r"\bkiểu\s+như\b", r"\bthì\s+là\b",
    r"\bđể\s+(?:em|mình)\s+(?:nhớ|nghĩ)\b",
    r"\bnói\s+sao\s+nhỉ\b",
]


def is_skill_claimed_in_cv(
    focus_skill: str,
    question: str,
    cv_skills: Sequence[str],
) -> bool:
    """Kiểm tra xem kỹ năng ứng viên vừa nói 'không biết' có đang được tự khai trong CV hay không."""
    if not cv_skills:
        return False
    cv_blob = " ".join(str(s or "") for s in cv_skills).lower()
    if not cv_blob.strip():
        return False

    probe_source = (focus_skill or "").strip().lower()
    if not probe_source or probe_source in ("architecture", "system design"):
        probe_source = (question or "").lower()

    tokens = [
        tk.strip(".,;:()[]{}/")
        for tk in re.findall(r"[a-z0-9+#._-]{2,}", probe_source)
    ]
    tech_tokens = [
        tk for tk in tokens
        if tk not in GENERIC_SKILL_STOPWORDS
        and tk not in {"lượt", "câu", "khi", "làm", "sao", "như", "thế", "nào", "bạn", "tầng", "cổng", "luồng"}
        and len(tk) >= 3
    ]
    for tk in tech_tokens:
        if re.search(rf"(?<![a-z0-9]){re.escape(tk)}(?![a-z0-9])", cv_blob):
            return True
    return False


def compute_fair_spoken_clarity_score(
    answer_text: str,
    duration_seconds: float,
) -> Tuple[float, Dict[str, Any]]:
    """Đánh giá độ mạch lạc giao tiếp công bằng với văn nói tự nhiên (KHÔNG phạt từ đệm suy nghĩ 'à, ừm, kiểu như')."""
    clean = (answer_text or "").strip()
    words = [w for w in re.split(r"\s+", clean) if w]
    word_count = len(words)
    safe_dur = max(3.0, float(duration_seconds or 15.0))
    wpm = round((word_count / safe_dur) * 60.0, 1)

    filler_hits = sum(len(re.findall(pat, clean.lower())) for pat in NATURAL_SPOKEN_HESITATION_PATTERNS)
    filler_ratio = filler_hits / max(1, word_count)

    # Văn nói suy nghĩ tự nhiên từ 45..215 WPM đều được tôn trọng (không ép nói liến thoắng như học thuộc)
    if 50.0 <= wpm <= 210.0:
        pace_factor = 0.92
    elif wpm < 50.0:
        pace_factor = max(0.74, 0.92 - (50.0 - wpm) / 180.0)
    else:
        pace_factor = max(0.76, 0.92 - (wpm - 210.0) / 300.0)

    has_logical_connectors = bool(
        re.search(
            r"\b(vì|do|nên|đầu tiên|sau đó|tiếp theo|kết hợp|giúp|bằng cách|nhờ đó|kết quả)\b",
            clean.lower(),
        )
    )
    structure_bonus = 6.0 if has_logical_connectors else 0.0

    # Chỉ trừ nhẹ tối đa 5 điểm nếu tỷ lệ từ đệm vượt quá 35% tổng số từ
    excess_filler_penalty = max(0.0, (filler_ratio - 0.35) * 20.0) if filler_ratio > 0.35 else 0.0
    clarity_score = round(
        max(55.0, min(96.0, pace_factor * 94.0 + structure_bonus - excess_filler_penalty)),
        1,
    )
    return clarity_score, {
        "wordCount": word_count,
        "wordsPerMinute": wpm,
        "fillerCount": filler_hits,
        "hesitationPenalized": filler_ratio > 0.35,
    }


def assess_technical_substance(
    question: str,
    answer_text: str,
    expected_keywords: Sequence[str],
    dense_cosine_score: float,
) -> Dict[str, Any]:
    """Đo lường thực chất kỹ thuật để khóa trần điểm (`<= 24/100`) các câu trả lời dài dòng lạc đề / chém gió sáo rỗng."""
    ans_lower = (answer_text or "").lower()
    q_lower = (question or "").lower()

    # 1. Khớp từ khóa / cơ chế kỳ vọng (hỗ trợ cả cụm từ lẫn từng token kỹ thuật chính)
    kw_hits = 0
    for kw in expected_keywords:
        kw_l = str(kw or "").strip().lower()
        if not kw_l:
            continue
        if kw_l in ans_lower:
            kw_hits += 1
            continue
        sub_tokens = [
            t for t in re.findall(r"[a-z0-9_+#-]{3,}", kw_l)
            if t not in GENERIC_SKILL_STOPWORDS and t not in {"hoặc", "theo", "trong", "trước", "khi", "với"}
        ]
        if sub_tokens and any(
            re.search(rf"(?<![a-z0-9]){re.escape(st)}(?![a-z0-9])", ans_lower)
            for st in sub_tokens
        ):
            kw_hits += 1

    kw_recall = (kw_hits / len(expected_keywords)) if expected_keywords else 0.0

    # 2. Đếm số cơ chế kỹ thuật / con số định lượng cụ thể có trong câu trả lời
    concrete_hits = sum(
        1 for pat in CONCRETE_ENGINEERING_MECHANISM_PATTERNS
        if re.search(pat, ans_lower, flags=re.IGNORECASE)
    )
    fluff_hits = sum(
        1 for pat in EXTENDED_FLUFF_PATTERNS
        if re.search(pat, ans_lower, flags=re.IGNORECASE)
    )

    # 3. Độ trùng khớp thực thể kỹ thuật với câu hỏi
    q_tech_tokens = [
        t for t in re.findall(r"[a-z0-9_+#-]{3,}", q_lower)
        if t not in GENERIC_SKILL_STOPWORDS
        and t not in {"làm", "sao", "như", "thế", "nào", "bạn", "hãy", "nêu", "cách", "giải", "quyết", "khi", "trong", "câu", "cuối"}
    ]
    q_overlap = sum(1 for t in set(q_tech_tokens) if t in ans_lower)

    is_off_topic_or_bullshit = False
    if kw_hits == 0 and concrete_hits == 0:
        if fluff_hits >= 1 or (q_overlap == 0 and dense_cosine_score < 0.36):
            is_off_topic_or_bullshit = True

    return {
        "kwHits": kw_hits,
        "kwRecall": round(kw_recall, 4),
        "concreteMechanismCount": concrete_hits,
        "fluffCount": fluff_hits,
        "questionTechOverlap": q_overlap,
        "isOffTopicOrBullshit": is_off_topic_or_bullshit,
    }


def build_adaptive_turn2_probe_deterministic(
    transcript_answer: str,
    answer_category: str,
    fallback_question: str,
) -> str:
    """Sinh câu hỏi vặn Lượt 2 bám sát công nghệ thực tế ứng viên vừa nêu ở Lượt 1 (không khen sáo rỗng)."""
    if answer_category in ("HONEST_UNFAMILIAR", "HONEST_UNFAMILIAR_CV_MISMATCH", "OFF_TOPIC_OR_EVASIVE"):
        return (
            "Mình hỏi cụ thể hơn vào phần bạn trực tiếp code nhé: trong dự án ghi trên CV, "
            "khi một request gửi lên API cho tới lúc ghi xuống Database, dữ liệu đi qua bảng và hàm kiểm tra chính nào?"
        )

    lower = (transcript_answer or "").lower()
    if any(k in lower for k in ("pgvector", "hnsw", "vector", "embedding", "rag", "chunk")):
        return (
            "Bạn vừa nhắc tới tầng truy xuất Vector trong dự án. Vậy khi tài liệu gốc được sửa hoặc thu hồi quyền truy cập, "
            "bạn cập nhật các bản ghi chunk và chỉ mục HNSW như thế nào để tránh trả về dữ liệu cũ?"
        )
    if any(k in lower for k in ("redis", "cache", "ttl")):
        return (
            "Bạn vừa đề cập cơ chế Redis Cache. Nếu đúng lúc khóa cache hết hạn có 500 request đồng thời cùng truy vấn "
            "xuống Database (Cache Stampede), bạn khóa hoặc làm mới cache ra sao để DB không sập?"
        )
    if any(k in lower for k in ("kafka", "queue", "bullmq", "rabbitmq", "worker", "stream")):
        return (
            "Từ luồng hàng đợi bất đồng bộ bạn vừa nêu, nếu worker xử lý xong nghiệp vụ chính nhưng bị crash ngay trước khi "
            "gửi ACK, bạn thiết kế khóa chống xử lý trùng (idempotency) ở tầng lưu trữ như thế nào?"
        )
    if any(k in lower for k in ("postgres", "postgresql", "sql", "index", "transaction", "select for update")):
        return (
            "Từ thiết kế truy vấn Database bạn vừa trình bày, nếu hai tiến trình cập nhật đồng thời cùng một dòng dữ liệu "
            "hoặc bảng phình lên hàng chục triệu bản ghi, điểm nghẽn lock/index nào sẽ phát sinh trước?"
        )
    return strip_ai_flattery_vi(fallback_question)


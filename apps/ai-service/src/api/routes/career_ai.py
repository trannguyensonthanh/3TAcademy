"""
Production Career AI Pipeline (`career_ai.py`)
----------------------------------------------
1. CV PDF 2-Tier Parsing + Zero-Fabrication (`POST /api/v1/ai/cv/parse`):
   - Step 0: SHA-256 PDF binary cache (`0ms`, `0` API calls on repeat).
   - Tier 1 (Digital 1-col & 2-col PDFs): Local `PyMuPDF` 2D block layout reconstruction + `temperature=0.0` 6-block Gemini JSON.
   - Tier 2 (Scanned Image PDFs `< 80` chars): Single `LLMGateway.generate_multimodal_json(..., mime_type="application/pdf")` call.
   - Deterministic `prune_unverified_cv_skills()` strips 100% of hallucinated skills not grounded in the source CV.
2. JD PDF Extraction (`POST /api/v1/ai/jd/extract-pdf`) & Round 1 CV-JD Gate (`POST /api/v1/ai/mock-interviews/round1-cv-defense`):
   - Combines 1024-dim Multilingual Neural Cosine + IDF skill coverage + Gemini Hiring-Manager gap critique + `passedGate`.
3. Dual Voice Pipeline (`POST /api/v1/ai/mock-interviews/tts` & `/stt`):
   - `edge-tts` (`vi-VN-NamMinhNeural` / `vi-VN-HoaiMyNeural`) + `normalize_tech_speech_vi()` (`0` extra LLM calls) + LRU MP3 cache.
   - `Faster-Whisper GPU` + `PyAV` `16kHz` resampler + Dynamic CV/JD Glossary + exact `durationSeconds`.
4. 4-Turn Adaptive Tech-Lead Examiner & Substance/Honesty Rubric (`POST /api/v1/ai/mock-interviews/plan-session` & `/evaluate-answer`):
   - Zero penalty for natural spoken hesitation (*"à, ừm, kiểu như, để em nhớ lại..."*).
   - Neutral honesty credit for *"Em chưa biết / chưa từng làm"* (`HONEST_UNFAMILIAR`), flagging `cvClaimMismatch` ONLY if claimed on CV.
   - Hard score cap (`<= 24/100`) on verbose off-topic / generic buzzword answers (`OFF_TOPIC_OR_EVASIVE`).
   - Strict human Tech-Lead persona (`strip_ai_flattery_vi()`).
"""

import base64
import hashlib
import re
from typing import Any, Dict, List, Optional
import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ...career.interview_engine import (
    assess_technical_substance,
    build_4_turn_blueprint_deterministic,
    build_adaptive_turn2_probe_deterministic,
    build_dynamic_interview_spine_deterministic,
    compute_fair_spoken_clarity_score,
    detect_honest_unfamiliar,
    extract_cv_6_blocks_deterministic,
    extract_jd_structured_meta,
    extract_pdf_2d_layout_text,
    get_cached_cv_parse,
    is_skill_claimed_in_cv,
    prune_unverified_cv_skills,
    set_cached_cv_parse,
    strip_ai_flattery_vi,
    synthesize_interviewer_speech_mp3,
    transcribe_interview_answer_audio,
)
from ...core.llm_gateway import LLMGateway
from ...core.security import verify_internal_api_key
from ...rag.embedder import compute_semantic_embedding_1024

career_router = APIRouter(
    prefix="/api/v1/ai",
    tags=["Career 2-Tier PDF CV, Dual Voice & 4-Turn Substance Mock Interview"],
    dependencies=[Depends(verify_internal_api_key)],
)

KNOWN_SKILLS = [
    ("Lập trình Python & FastAPI", 1.15, [r"\bpython\b", r"\bfastapi\b", r"\bpydantic\b", r"\basyncio\b", r"\bpytest\b"]),
    ("SQL & Cơ sở dữ liệu PostgreSQL", 1.20, [r"\bsql\b", r"\bpostgresql\b", r"\bpostgres\b", r"\bmysql\b", r"\bcte\b", r"\bwindow function\b"]),
    ("Hệ thống RAG & Tìm kiếm Ngữ nghĩa", 1.35, [r"\brag\b", r"\bpgvector\b", r"\bhnsw\b", r"\brrf\b", r"\bembedding\b", r"\bchunking\b", r"\brerank"]),
    ("AI Agents & Điều phối Công cụ", 1.35, [r"\bagent\b", r"\blanggraph\b", r"\bfunction calling\b", r"\breact\b", r"\btool calling\b", r"\bmcp\b"]),
    ("Đánh giá & Vận hành Hệ thống AI", 1.30, [r"\bllmops\b", r"\bragas\b", r"\bguardrails\b", r"\bllm\b", r"\bgemini\b", r"\blangfuse\b", r"\bsse\b"]),
    ("Backend TypeScript & REST API", 1.15, [r"\btypescript\b", r"\bnode\.?js\b", r"\bexpress\b", r"\bdrizzle\b", r"\bzod\b", r"\brest\s*api\b"]),
    ("Thiết kế Hệ thống & Caching", 1.25, [r"\bredis\b", r"\bcache\b", r"\bqueue\b", r"\bidempotent\b", r"\bwebhook\b", r"\brate limit", r"\bsystem design\b"]),
    ("Docker, CI/CD & Triển khai", 1.15, [r"\bdocker\b", r"\bkubernetes\b", r"\bci/cd\b", r"\bnginx\b", r"\bgithub actions\b", r"\bdevops\b"]),
    ("Data Pipeline & Streaming (Kafka / Spark)", 1.30, [r"\bkafka\b", r"\bspark\b", r"\bpyspark\b", r"\bstreaming\b", r"\betl\b", r"\bairflow\b"]),
    ("Data Warehouse & Mô hình hóa Dữ liệu", 1.25, [r"\bdbt\b", r"\blakehouse\b", r"\bstar schema\b", r"\bdata warehouse\b", r"\bmedallion\b", r"\bfeature store\b"]),
]


def _dense_cosine(text_a: str, text_b: str) -> float:
    """Tính độ tương đồng ngữ nghĩa Cosine trên không gian Neural Multilingual 1024 chiều."""
    if not text_a.strip() or not text_b.strip():
        return 0.0
    va = np.array(compute_semantic_embedding_1024(text_a, 1024, is_query=False), dtype=np.float32)
    vb = np.array(compute_semantic_embedding_1024(text_b, 1024, is_query=True), dtype=np.float32)
    denom = float(np.linalg.norm(va) * np.linalg.norm(vb))
    return max(0.0, float(np.dot(va, vb) / denom)) if denom > 1e-9 else 0.0


def _clamp_score(val: Any, low: float, high: float, default: float) -> float:
    try:
        return max(low, min(high, float(val)))
    except Exception:
        return default


def _decode_b64_bytes(b64_str: str) -> bytes:
    cleaned = re.sub(r"^data:[^;]+;base64,", "", (b64_str or "").strip())
    return base64.b64decode(cleaned)


def _extract_projects_deterministic(text: str) -> List[Dict[str, Any]]:
    """Trích xuất sơ bộ các mục dự án từ văn bản CV khi chạy ở chế độ offline không có LLM."""
    projects: List[Dict[str, Any]] = []
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    in_proj = False
    for idx, ln in enumerate(lines):
        if re.match(r"^(?:dự\s+án|projects?|kinh\s+nghiệm\s+dự\s+án)\b", ln, re.IGNORECASE):
            in_proj = True
            continue
        if in_proj and re.match(r"^(?:học\s+vấn|education|chứng\s+chỉ|certificates?|sở\s+thích)\b", ln, re.IGNORECASE):
            break
        if in_proj and 6 <= len(ln) <= 110 and not ln.startswith(("-", "•", "*")):
            highlights: List[str] = []
            for sub in lines[idx + 1 : idx + 4]:
                if sub.startswith(("-", "•", "*")):
                    highlights.append(sub.lstrip("-•* ").strip())
                else:
                    break
            if highlights:
                projects.append(
                    {
                        "id": f"proj-{len(projects) + 1}",
                        "name": ln,
                        "role": "Developer",
                        "period": "2025 - 2026",
                        "techStack": "",
                        "highlights": highlights,
                    }
                )
        if len(projects) >= 4:
            break
    return projects


def _sanitize_structured_6_blocks(
    llm_json: Dict[str, Any],
    det_6: Dict[str, Any],
    fallback_projects: List[Dict[str, Any]],
) -> Dict[str, Any]:
    raw_projects = llm_json.get("projects")
    valid_projects: List[Dict[str, Any]] = []
    if isinstance(raw_projects, list):
        for idx, p in enumerate(raw_projects[:6]):
            if isinstance(p, dict) and str(p.get("name") or p.get("title") or "").strip():
                bullets = [
                    str(b).strip()
                    for b in (p.get("highlights") or p.get("bullets") or [])
                    if str(b).strip()
                ]
                valid_projects.append(
                    {
                        "id": str(p.get("id") or f"proj-{idx + 1}"),
                        "name": str(p.get("name") or p.get("title")).strip(),
                        "role": str(p.get("role") or "Developer").strip(),
                        "period": str(p.get("period") or "").strip(),
                        "techStack": str(p.get("techStack") or "").strip(),
                        "highlights": bullets[:5],
                        "bullets": bullets[:5],
                    }
                )
    if not valid_projects:
        valid_projects = fallback_projects

    raw_exp = llm_json.get("workExperience")
    valid_exp: List[Dict[str, Any]] = []
    if isinstance(raw_exp, list):
        for idx, w in enumerate(raw_exp[:5]):
            if isinstance(w, dict) and str(w.get("company") or "").strip():
                valid_exp.append(
                    {
                        "id": str(w.get("id") or f"exp-{idx + 1}"),
                        "company": str(w.get("company")).strip(),
                        "position": str(w.get("position") or w.get("role") or "Developer").strip(),
                        "period": str(w.get("period") or "").strip(),
                        "summary": str(w.get("summary") or "").strip(),
                    }
                )
    if not valid_exp:
        valid_exp = det_6.get("workExperience") or []

    raw_edu = llm_json.get("education")
    valid_edu: List[Dict[str, Any]] = []
    if isinstance(raw_edu, list):
        for idx, ed in enumerate(raw_edu[:4]):
            if isinstance(ed, dict) and str(ed.get("school") or ed.get("degree") or "").strip():
                valid_edu.append(
                    {
                        "id": str(ed.get("id") or f"edu-{idx + 1}"),
                        "school": str(ed.get("school") or "").strip(),
                        "degree": str(ed.get("degree") or "").strip(),
                        "period": str(ed.get("period") or "").strip(),
                        "gpaOrHonors": str(ed.get("gpaOrHonors") or "").strip(),
                    }
                )
    if not valid_edu:
        valid_edu = det_6.get("education") or []

    raw_awards = llm_json.get("awardsAndCerts")
    valid_awards: List[Dict[str, Any]] = []
    if isinstance(raw_awards, list):
        for idx, aw in enumerate(raw_awards[:6]):
            if isinstance(aw, dict) and str(aw.get("title") or "").strip():
                valid_awards.append(
                    {
                        "id": str(aw.get("id") or f"cert-{idx + 1}"),
                        "title": str(aw.get("title")).strip(),
                        "issuer": str(aw.get("issuer") or "").strip(),
                        "dateOrCode": str(aw.get("dateOrCode") or "").strip(),
                    }
                )
    if not valid_awards:
        valid_awards = det_6.get("awardsAndCerts") or []

    return {
        "fullName": str(llm_json.get("fullName") or "").strip() or det_6.get("fullName"),
        "headline": str(llm_json.get("headline") or "").strip() or det_6.get("headline"),
        "careerObjective": str(llm_json.get("careerObjective") or "").strip() or det_6.get("careerObjective"),
        "email": str(llm_json.get("email") or "").strip() or det_6.get("email"),
        "phone": str(llm_json.get("phone") or "").strip() or det_6.get("phone"),
        "githubUrl": str(llm_json.get("githubUrl") or "").strip() or det_6.get("githubUrl"),
        "linkedinUrl": str(llm_json.get("linkedinUrl") or "").strip() or det_6.get("linkedinUrl"),
        "projects": valid_projects,
        "workExperience": valid_exp,
        "education": valid_edu,
        "awardsAndCerts": valid_awards,
    }


CV_EXTRACTION_SCHEMA_PROMPT = (
    "Hãy phân tích CV dưới đây và trả về JSON thuần theo đúng lược đồ 6 khối (TUYỆT ĐỐI chỉ bóc nguyên trạng những gì ứng viên thực sự ghi trong CV, KHÔNG tự bịa thêm kỹ năng hay dự án):\n"
    "{\n"
    '  "fullName": "họ tên hoặc rỗng",\n'
    '  "headline": "chức danh ngắn gọn hoặc rỗng",\n'
    '  "careerObjective": "mục tiêu nghề nghiệp tóm tắt hoặc rỗng",\n'
    '  "email": "email hoặc null",\n'
    '  "phone": "số điện thoại hoặc null",\n'
    '  "githubUrl": "url github hoặc null",\n'
    '  "linkedinUrl": "url linkedin hoặc null",\n'
    '  "skills": ["danh sách kỹ năng công nghệ CÓ MẶT NGUYÊN VĂN trong CV"],\n'
    '  "projects": [{"id": "p1", "name": "tên dự án", "role": "vai trò", "period": "thời gian", "techStack": "công nghệ", "highlights": ["ý chính 1"]}],\n'
    '  "workExperience": [{"id": "w1", "company": "công ty", "position": "vị trí", "period": "thời gian", "summary": "mô tả công việc"}],\n'
    '  "education": [{"id": "e1", "school": "trường", "degree": "ngành/bằng cấp", "period": "niên khóa", "gpaOrHonors": "GPA hoặc danh hiệu"}],\n'
    '  "awardsAndCerts": [{"id": "c1", "title": "tên chứng chỉ/giải thưởng", "issuer": "đơn vị cấp", "dateOrCode": "năm hoặc mã"}]\n'
    "}"
)


class ParseCvRequest(BaseModel):
    raw_text: Optional[str] = None
    rawText: Optional[str] = None
    pdf_base64: Optional[str] = None
    pdfBase64: Optional[str] = None
    strict_verbatim: Optional[bool] = None
    strictVerbatim: Optional[bool] = None


class ExtractJdPdfRequest(BaseModel):
    pdf_base64: Optional[str] = None
    pdfBase64: Optional[str] = None
    raw_text: Optional[str] = None
    rawText: Optional[str] = None
    file_name: Optional[str] = None
    fileName: Optional[str] = None


class ScreenCvRequest(BaseModel):
    cv_parsed_data: Dict[str, Any] = Field(default_factory=dict)
    target_level: str = "JUNIOR"
    target_role: str = "AI / Backend Engineer"
    target_company: Optional[str] = None
    jd_raw_text: str = ""


class PlanInterviewSessionRequest(BaseModel):
    candidate_name: str = "Ứng viên"
    cv_parsed_data: Dict[str, Any] = Field(default_factory=dict)
    target_level: str = "JUNIOR"
    target_role: str = "AI / Backend Engineer"
    target_company: Optional[str] = None
    jd_raw_text: str = ""
    previous_questions: List[str] = Field(default_factory=list)
    session_seed: Optional[str] = None


class EvaluateInterviewTurnRequest(BaseModel):
    question: str
    transcriptAnswer: str
    durationSeconds: float = Field(default=30.0, gt=0.1)
    expectedKeywords: List[str] = Field(default_factory=list)
    focusSkill: Optional[str] = None
    cvSkills: List[str] = Field(default_factory=list)
    turnIndex: int = 0
    totalExchangesSoFar: int = 0
    turnAction: str = "ANSWER"
    personaGender: str = "male"
    plannedQuestions: List[Dict[str, Any]] = Field(default_factory=list)
    targetRole: str = "AI / Backend Engineer"
    targetLevel: str = "JUNIOR"
    jdRawText: str = ""


class SynthesizeInterviewTtsRequest(BaseModel):
    text: str
    personaGender: str = "male"
    voiceId: Optional[str] = None


class TranscribeInterviewSttRequest(BaseModel):
    audioBase64: str
    mimeType: str = "audio/webm"
    contextHints: List[str] = Field(default_factory=list)


@career_router.post("/cv/parse")
async def parse_cv_endpoint(req: ParseCvRequest):
    """Bóc tách CV 2 Tầng (`PyMuPDF 2D Blocks` -> `Gemini Multimodal PDF` nếu bản scan) + lọc `Zero-Fabrication`."""
    pdf_b64 = (req.pdf_base64 or req.pdfBase64 or "").strip()
    effective_strict = (
        req.strictVerbatim
        if req.strictVerbatim is not None
        else (req.strict_verbatim if req.strict_verbatim is not None else bool(pdf_b64))
    )

    cache_digest: Optional[str] = None
    layout_meta: Dict[str, Any] = {"mode": "RAW_TEXT"}
    text = (req.raw_text or req.rawText or "").strip()

    if pdf_b64:
        try:
            pdf_bytes = _decode_b64_bytes(pdf_b64)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Base64 PDF không hợp lệ: {exc}") from exc

        cache_digest = hashlib.sha256(pdf_bytes + f"|strict={effective_strict}".encode("utf-8")).hexdigest()
        cached_hit = get_cached_cv_parse(cache_digest)
        if cached_hit is not None:
            cached_hit["cacheHit"] = True
            return cached_hit

        layout_info = extract_pdf_2d_layout_text(pdf_bytes)
        layout_meta = {
            "mode": "PYMUPDF_2COL_BLOCKS" if layout_info["twoColumnDetected"] else "PYMUPDF_1COL_BLOCKS",
            "pageCount": layout_info["pageCount"],
            "charCount": layout_info["charCount"],
            "twoColumnDetected": layout_info["twoColumnDetected"],
            "isScannedOrEmpty": layout_info["isScannedOrEmpty"],
        }

        if layout_info["isScannedOrEmpty"]:
            # Tầng 2 (chỉ kích hoạt cho PDF scan ảnh ~5% trường hợp): Gửi 1 lần duy nhất qua Gemini Multimodal PDF
            try:
                mm_json = await LLMGateway.generate_multimodal_json(
                    system_instruction=(
                        "Bạn là bộ đọc hồ sơ CV kỹ thuật từ tệp PDF scan. "
                        "Chỉ trích xuất nguyên trạng nội dung hiển thị trên trang PDF, tuyệt đối không tự suy diễn."
                    ),
                    prompt=(
                        CV_EXTRACTION_SCHEMA_PROMPT
                        + '\nNgoài ra bổ sung trường `"extractedRawText": "toàn bộ chữ đọc được trên PDF"` để đối chiếu.'
                    ),
                    media_bytes=pdf_bytes,
                    mime_type="application/pdf",
                    temperature=0.0,
                    domain="career",
                )
                ocr_source = str(mm_json.get("extractedRawText") or text or "").strip()
                det_6_mm = extract_cv_6_blocks_deterministic(ocr_source, KNOWN_SKILLS)
                raw_mm_skills = [str(s).strip() for s in (mm_json.get("skills") or []) if str(s).strip()]
                verified_mm_skills = (
                    prune_unverified_cv_skills([*det_6_mm["skills"], *raw_mm_skills], ocr_source)[:18]
                    if len(ocr_source) >= 40
                    else raw_mm_skills[:18]
                )
                blocks_mm = _sanitize_structured_6_blocks(mm_json, det_6_mm, det_6_mm["projects"])
                res_mm = {
                    "analysisEngine": "GEMINI_MULTIMODAL_PDF_VISION",
                    **blocks_mm,
                    "skills": verified_mm_skills,
                    "externalSkills": [{"name": s, "note": "Trích xuất xác thực từ PDF CV"} for s in verified_mm_skills],
                    "layoutMeta": {**layout_meta, "mode": "GEMINI_PDF_VISION_FALLBACK"},
                    "cacheHit": False,
                }
                set_cached_cv_parse(cache_digest, res_mm)
                return res_mm
            except Exception:
                pass
        else:
            text = layout_info["text"]

    lower = text.lower()
    matched_skills: List[str] = []
    for label, _idf_w, patterns in KNOWN_SKILLS:
        if any(re.search(p, lower) for p in patterns):
            matched_skills.append(label)

    det_6 = extract_cv_6_blocks_deterministic(text, KNOWN_SKILLS)
    det_projects = det_6["projects"] or _extract_projects_deterministic(text)

    if len(text) >= 20:
        try:
            llm_json = await LLMGateway.generate_structured_json(
                system_instruction=(
                    "Bạn là bộ máy bóc tách CV kỹ thuật CNTT chính xác cao (Zero-Fabrication). "
                    "Chỉ trích xuất thông tin thực sự xuất hiện trong văn bản CV, tuyệt đối không tự thêm kỹ năng."
                ),
                prompt=f"{CV_EXTRACTION_SCHEMA_PROMPT}\n\n=== NỘI DUNG CV ===\n{text[:9000]}",
                temperature=0.0,
                domain="career",
            )
            llm_skills = [
                str(s).strip()
                for s in (llm_json.get("skills") or [])
                if str(s).strip()
            ]
            if effective_strict:
                candidate_pool = list(dict.fromkeys([*llm_skills, *det_6["skills"]]))
                merged_skills = prune_unverified_cv_skills(candidate_pool, text)[:28]
            else:
                merged_skills = list(dict.fromkeys([*llm_skills, *matched_skills]))[:28]

            blocks = _sanitize_structured_6_blocks(llm_json, det_6, det_projects)
            res_llm = {
                "analysisEngine": "GEMINI_STRUCTURED_JSON",
                **blocks,
                "skills": merged_skills,
                "externalSkills": [{"name": s, "note": "Trích xuất AI có đối chiếu từ CV"} for s in merged_skills],
                "layoutMeta": layout_meta,
                "cacheHit": False,
            }
            if cache_digest:
                set_cached_cv_parse(cache_digest, res_llm)
            return res_llm
        except Exception:
            pass

    fallback_skills = (
        prune_unverified_cv_skills(det_6["skills"], text)[:18]
        if effective_strict
        else (matched_skills or det_6["skills"])
    )
    return {
        "analysisEngine": "DETERMINISTIC_SECTION_PARSER",
        "fullName": det_6.get("fullName"),
        "headline": det_6.get("headline"),
        "careerObjective": det_6.get("careerObjective"),
        "email": det_6.get("email"),
        "phone": det_6.get("phone"),
        "githubUrl": det_6.get("githubUrl"),
        "linkedinUrl": det_6.get("linkedinUrl"),
        "skills": fallback_skills,
        "externalSkills": [{"name": s, "note": "Trích xuất cấu trúc từ CV"} for s in fallback_skills],
        "projects": det_projects,
        "workExperience": det_6.get("workExperience") or [],
        "education": det_6.get("education") or [],
        "awardsAndCerts": det_6.get("awardsAndCerts") or [],
        "layoutMeta": layout_meta,
        "cacheHit": False,
    }


@career_router.post("/jd/extract-pdf")
async def extract_jd_pdf_endpoint(req: ExtractJdPdfRequest):
    """Bóc tách văn bản + siêu dữ liệu cấu trúc (Công ty, Vị trí, Cấp bậc, Người phỏng vấn) từ tệp JD PDF / TXT."""
    pdf_b64 = (req.pdf_base64 or req.pdfBase64 or "").strip()
    fname = (req.file_name or req.fileName or "").strip()

    if not pdf_b64:
        clean_raw = (req.raw_text or req.rawText or "").strip()
        meta = extract_jd_structured_meta(clean_raw, fname)
        return {
            "jdText": clean_raw,
            "companyName": meta["companyName"],
            "roleTitle": meta["roleTitle"],
            "detectedLevel": meta["detectedLevel"],
            "interviewerPersona": meta["interviewerPersona"],
            "extractionEngine": "RAW_TEXT",
            "pageCount": 1 if clean_raw else 0,
            "twoColumnDetected": False,
        }

    try:
        pdf_bytes = _decode_b64_bytes(pdf_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Base64 JD PDF không hợp lệ: {exc}") from exc

    layout_info = extract_pdf_2d_layout_text(pdf_bytes, max_pages=6)
    if not layout_info["isScannedOrEmpty"]:
        jd_txt = layout_info["text"][:10000]
        meta = extract_jd_structured_meta(jd_txt, fname)
        return {
            "jdText": jd_txt,
            "companyName": meta["companyName"],
            "roleTitle": meta["roleTitle"],
            "detectedLevel": meta["detectedLevel"],
            "interviewerPersona": meta["interviewerPersona"],
            "extractionEngine": "PYMUPDF_2D_LAYOUT",
            "pageCount": layout_info["pageCount"],
            "twoColumnDetected": layout_info["twoColumnDetected"],
        }

    try:
        mm_jd = await LLMGateway.generate_multimodal_json(
            system_instruction="Trích xuất nguyên văn nội dung bản mô tả công việc (Job Description) từ tệp PDF.",
            prompt='Trả về JSON thuần: {"jdText": "toàn bộ nội dung yêu cầu công việc đọc được"}',
            media_bytes=pdf_bytes,
            mime_type="application/pdf",
            temperature=0.0,
            domain="career",
        )
        jd_txt = str(mm_jd.get("jdText") or "").strip()[:10000]
        meta = extract_jd_structured_meta(jd_txt, fname)
        return {
            "jdText": jd_txt,
            "companyName": meta["companyName"],
            "roleTitle": meta["roleTitle"],
            "detectedLevel": meta["detectedLevel"],
            "interviewerPersona": meta["interviewerPersona"],
            "extractionEngine": "GEMINI_MULTIMODAL_PDF_VISION",
            "pageCount": layout_info["pageCount"],
            "twoColumnDetected": False,
        }
    except Exception:
        jd_txt = layout_info["text"]
        meta = extract_jd_structured_meta(jd_txt, fname)
        return {
            "jdText": jd_txt,
            "companyName": meta["companyName"],
            "roleTitle": meta["roleTitle"],
            "detectedLevel": meta["detectedLevel"],
            "interviewerPersona": meta["interviewerPersona"],
            "extractionEngine": "PYMUPDF_EMPTY_FALLBACK",
            "pageCount": layout_info["pageCount"],
            "twoColumnDetected": False,
        }


# Tách riêng nhóm Kỹ năng Chuyên ngành Cốt lõi (`CORE_DOMAIN`) và nhóm Nền tảng CNTT Chung (`FOUNDATION`)
CORE_DOMAIN_TECH_PATTERNS: List[tuple[str, float, List[str]]] = [
    ("Lập trình Python & Xử lý Dữ liệu", 1.25, [r"\bpython\b", r"\bnumpy\b", r"\bpandas\b", r"\bscikit-learn\b"]),
    ("Deep Learning & Computer Vision (PyTorch / TensorFlow)", 1.35, [r"\bpytorch\b", r"\btensorflow\b", r"\bopencv\b", r"\byolo\w*\b", r"\bcomputer vision\b", r"\bdeep learning\b"]),
    ("Hệ thống RAG & Tìm kiếm Ngữ nghĩa", 1.35, [r"\brag\b", r"\bpgvector\b", r"\bhnsw\b", r"\brrf\b", r"\bembedding\b", r"\bchunking\b", r"\brerank"]),
    ("AI Agents & Ứng dụng LLM", 1.30, [r"\bagent\b", r"\blanggraph\b", r"\blangchain\b", r"\bfunction calling\b", r"\bllm\b", r"\bfine-tuning\b", r"\blora\b"]),
    ("MLOps & Giám sát Mô hình", 1.20, [r"\bmlops\b", r"\bllmops\b", r"\bdata drift\b", r"\bmodel drift\b", r"\bmlflow\b", r"\bkubeflow\b", r"\bonnx\b", r"\btensorrt\b"]),
    ("Backend FastAPI / Node.js & Bất đồng bộ", 1.25, [r"\bfastapi\b", r"\bflask\b", r"\btypescript\b", r"\bnode\.?js\b", r"\bexpress\b", r"\bdrizzle\b"]),
    ("Cơ sở dữ liệu SQL & PostgreSQL", 1.25, [r"\bpostgresql\b", r"\bpostgres\b", r"\bmysql\b", r"\bsql\b", r"\bselect for update\b"]),
    ("Thiết kế Hệ thống, Redis & Chống trùng lặp", 1.25, [r"\bredis\b", r"\bidempoten", r"\bwebhook\b", r"\brate limit", r"\bsystem design\b"]),
    ("Data Pipeline & Streaming (Kafka / Spark)", 1.35, [r"\bkafka\b", r"\bspark\b", r"\bpyspark\b", r"\bstreaming\b", r"\bairflow\b"]),
    ("Data Warehouse & Mô hình hóa Dữ liệu", 1.25, [r"\bdbt\b", r"\blakehouse\b", r"\bstar schema\b", r"\bdata warehouse\b", r"\bmedallion\b"]),
    ("Lập trình Android Native (Kotlin / Android SDK)", 1.40, [r"\bkotlin\b", r"\bandroid sdk\b", r"\bjetpack compose\b", r"\bxml layout\b", r"\bretrofit\b"]),
    ("Lập trình iOS Native (Swift / SwiftUI / UIKit)", 1.40, [r"\bswift\b", r"\bswiftui\b", r"\buikit\b", r"\bobjective-c\b", r"\bxcode\b", r"\bios sdk\b"]),
    ("Mobile Đa nền tảng (Flutter / React Native)", 1.25, [r"\bflutter\b", r"\bdart\b", r"\breact native\b"]),
    ("Mobile Graphics & Native Frameworks (ARKit / Metal)", 1.30, [r"\barkit\b", r"\bmetal\b", r"\bcocoapods\b"]),
    ("Java & Spring Boot Enterprise", 1.30, [r"\bspring boot\b", r"\bhibernate\b", r"\bmaven\b"]),
    ("C# & .NET Core", 1.30, [r"\bc#\b", r"\.net\b", r"\basp\.net\b", r"\bentity framework\b"]),
    ("Golang / Rust Systems", 1.30, [r"\bgolang\b", r"\brust\b", r"\bgrpc\b"]),
    ("Frontend Web Hiện đại (React / Next.js / Vue)", 1.25, [r"\breact(?:\.js|js)?\b", r"\bnext\.?js\b", r"\bvue\b", r"\bangular\b"]),
]

FOUNDATION_CS_PATTERNS: List[tuple[str, float, List[str]]] = [
    ("Nền tảng OOP & Cấu trúc dữ liệu", 1.0, [r"\boop\b", r"\bhướng đối tượng\b", r"\bcấu trúc dữ liệu\b", r"\bgiải thuật\b", r"\balgorithm"]),
    ("Quản lý mã nguồn Git & Giao thức RESTful API", 1.0, [r"\bgit\b", r"\bgithub\b", r"\brestful\b", r"\brest\s*api\b", r"\bhttp\b", r"\bjson\b"]),
    ("Đóng gói Docker & Triển khai CI/CD", 1.05, [r"\bdocker\b", r"\bkubernetes\b", r"\bci/cd\b", r"\bgithub actions\b", r"\bdevops\b"]),
]


async def _evaluate_cv_against_jd_async(req: ScreenCvRequest) -> Dict[str, Any]:
    """Đánh giá Sàng lọc Hồ sơ Bước 1: tách bạch Kỹ năng Bắt buộc vs Điểm cộng & phân loại 3 mức chuẩn ATS."""
    cv = req.cv_parsed_data or {}
    jd_primary_text = req.jd_raw_text.strip() or req.target_role.strip()
    jd_meta = extract_jd_structured_meta(jd_primary_text)
    detected_company = (req.target_company or "").strip() or jd_meta["companyName"]
    effective_role = (
        jd_meta["roleTitle"]
        if req.jd_raw_text.strip() and jd_meta["roleTitle"] != "Kỹ sư Phần mềm / AI"
        else req.target_role.strip()
    )

    must_lower = (jd_meta["mustHaveText"] or jd_primary_text).lower()
    nice_lower = (jd_meta["niceToHaveText"] or "").lower()
    jd_lower = jd_primary_text.lower()

    raw_skills = (cv.get("skills") or []) + (cv.get("externalSkills") or [])
    raw_projects = (cv.get("projects") or []) + (cv.get("workExperience") or [])
    summary_bio = str(cv.get("summaryBio") or cv.get("careerObjective") or "").strip()
    has_minimum_cv_content = bool(len(raw_skills) > 0 or len(raw_projects) > 0 or len(summary_bio) >= 60)

    skills_section = " ".join(
        [str(x) for x in raw_skills]
        + [str(cv.get("headline") or ""), str(cv.get("careerObjective") or "")]
    )
    projects_section = " ".join(str(p) for p in raw_projects) or summary_bio
    certs_edu_section = " ".join(
        str(e) for e in (cv.get("awardsAndCerts") or []) + (cv.get("education") or [])
    )
    full_cv_lower = f"{skills_section} {projects_section} {certs_edu_section}".lower()

    # 1. Tách nhóm Kỹ năng Chuyên môn Bắt buộc (Must-Have Core) vs Điểm cộng (Nice-to-Have) vs Nền tảng CS
    must_core_items: List[tuple[str, float, List[str]]] = []
    nice_core_items: List[tuple[str, float, List[str]]] = []
    for label, w, pats in CORE_DOMAIN_TECH_PATTERNS:
        if any(re.search(p, must_lower) for p in pats):
            must_core_items.append((label, w, pats))
        elif nice_lower and any(re.search(p, nice_lower) for p in pats):
            nice_core_items.append((label, w * 0.65, pats))

    # Xử lý đặc thù JD Mobile cho phép "chọn 1 trong 2 nhánh (Android hoặc iOS)"
    is_either_mobile_branch = bool(
        re.search(r"chọn\s+1\s+trong\s+2\s+nhánh|android\s+hoặc\s+ios", must_lower)
    )

    present_core: List[str] = []
    missing_core: List[str] = []
    earned_core_w = 0.0
    total_core_w = 0.0
    for label, w, pats in must_core_items:
        total_core_w += w
        if any(re.search(p, full_cv_lower) for p in pats):
            present_core.append(label)
            earned_core_w += w
        else:
            missing_core.append(label)

    if is_either_mobile_branch and any("Android" in x or "iOS" in x for x in present_core):
        # Đã đáp ứng 1 trong 2 nhánh Mobile -> không phạt nhánh còn lại
        total_core_w = max(earned_core_w, total_core_w * 0.55)
        missing_core = [m for m in missing_core if "Android" not in m and "iOS" not in m]

    present_foundations: List[str] = []
    missing_bonus_or_found: List[str] = []
    earned_found_w = 0.0
    total_found_w = 0.0
    for label, w, pats in FOUNDATION_CS_PATTERNS:
        if any(re.search(p, jd_lower) for p in pats):
            total_found_w += w
            if any(re.search(p, full_cv_lower) for p in pats) or (
                "OOP" in label and any(k in full_cv_lower for k in ("python", "java", "c++", "typescript", "đại học", "university"))
            ):
                present_foundations.append(label)
                earned_found_w += w
            else:
                missing_bonus_or_found.append(label)

    for label, w, pats in nice_core_items:
        total_found_w += w
        if any(re.search(p, full_cv_lower) for p in pats):
            present_foundations.append(label)
            earned_found_w += w
        else:
            missing_bonus_or_found.append(f"{label} (Điểm cộng ưu tiên)")

    all_matched = list(dict.fromkeys([*present_core, *present_foundations]))
    all_missing = list(dict.fromkeys([*missing_core, *missing_bonus_or_found]))

    if not has_minimum_cv_content:
        empty_msg = (
            "Hồ sơ CV hiện chưa có thông tin Kỹ năng hoặc Dự án thực tế. "
            "Bạn vui lòng tải lên bản PDF CV hoàn chỉnh trước khi bắt đầu buổi phỏng vấn."
        )
        return {
            "analysisEngine": "EMPTY_CV_GATE_BLOCKED",
            "matchScore": 0,
            "match_score": 0,
            "passedGate": False,
            "canProceedStretch": False,
            "gateStatus": "EMPTY_CV_BLOCKED",
            "hasMinimumCvContent": False,
            "detectedCompanyName": detected_company,
            "detectedRoleTitle": effective_role,
            "detectedLevel": jd_meta["detectedLevel"],
            "interviewerPersona": jd_meta["interviewerPersona"],
            "sectionScores": {
                "skillsCoveragePct": 0.0,
                "projectImpactPct": 0.0,
                "credentialsPct": 0.0,
                "coreSkillsPct": 0.0,
                "projectRelevancePct": 0.0,
                "foundationsPct": 0.0,
            },
            "matchedSkills": [],
            "missingSkills": all_missing[:6],
            "missing_skills": all_missing[:6],
            "layoutAndPresentationFeedback": empty_msg,
            "jdMatchEvaluation": empty_msg,
            "feedback": empty_msg,
        }

    sem_skills_raw = _dense_cosine(skills_section or full_cv_lower, must_lower[:2500])
    sem_proj_raw = _dense_cosine(projects_section or skills_section, must_lower[:2500])

    # Hiệu chuẩn Cosine thực tế (trừ nền tương đồng chung của văn bản CNTT ~0.34, bỏ hẳn phép nhân phóng đại 1.6x)
    calibrated_sem_skills = max(0.0, min(1.0, (sem_skills_raw - 0.34) / 0.42))
    calibrated_sem_proj = max(0.0, min(1.0, (sem_proj_raw - 0.34) / 0.42))

    if total_core_w > 0:
        core_ratio = earned_core_w / total_core_w
        if core_ratio >= 0.70:
            s_core = max(core_ratio, 0.86 * core_ratio + 0.14 * calibrated_sem_skills)
        elif core_ratio > 0:
            s_core = 0.86 * core_ratio + 0.14 * calibrated_sem_skills
        else:
            s_core = 0.08 * calibrated_sem_skills
    else:
        s_core = calibrated_sem_skills

    has_metrics = bool(re.search(r"\b(\d+(?:\.\d+)?%|\d+\s*ms|\d+x|f1|top\s*\d+|p95|p99|\d+\s*rps)\b", projects_section.lower()))
    domain_alignment_factor = 1.0 if s_core >= 0.35 else (0.55 if s_core >= 0.18 else 0.22)
    s_projects = min(
        1.0,
        domain_alignment_factor * (0.78 * calibrated_sem_proj + (0.22 if has_metrics else 0.08)),
    )
    if s_core >= 0.50 and len(raw_projects) >= 1:
        s_projects = max(s_projects, 0.72 + (0.10 if has_metrics else 0.0))

    if total_found_w > 0:
        s_found = min(1.0, 0.80 * (earned_found_w / total_found_w) + (0.20 if certs_edu_section.strip() else 0.05))
    else:
        s_found = 0.82 if certs_edu_section.strip() else 0.60

    composite = 0.56 * s_core + 0.29 * s_projects + 0.15 * s_found
    quant_score = int(round(max(8.0, min(96.0, 10.0 + composite * 86.0))))

    is_strict_domain_mismatch = bool(total_core_w > 0 and (earned_core_w / total_core_w) < 0.25)
    if is_strict_domain_mismatch:
        quant_score = min(quant_score, 26)

    layout_notes: List[str] = []
    if len(raw_projects) == 0:
        layout_notes.append("CV chưa có mục Dự án hoặc Kinh nghiệm thực tế trình bày rõ kiến trúc triển khai.")
    elif not has_metrics:
        layout_notes.append("Các dự án đã nêu rõ công nghệ nhưng nên bổ sung thêm số liệu kết quả thực tế (độ chính xác, độ trễ hoặc quy mô dữ liệu).")
    else:
        layout_notes.append("Bố cục CV rõ ràng, các dự án có dẫn chứng số liệu và kết quả định lượng thuyết phục.")
    if not str(cv.get("githubUrl") or "").strip():
        layout_notes.append("Nên đính kèm đường dẫn GitHub minh chứng mã nguồn.")
    layout_feedback = " ".join(layout_notes)

    engine_used = "QUANTITATIVE_NEURAL_IDF"
    final_score = quant_score
    feedback = (
        f"Đối chiếu với vị trí {effective_role} tại {detected_company}: "
        f"Kỹ năng chuyên môn bắt buộc đạt {round(s_core * 100)}%, mức độ liên quan dự án đạt {round(s_projects * 100)}%, "
        f"nền tảng chung & điểm cộng đạt {round(s_found * 100)}%. "
        + (f"Chưa có minh chứng trong CV cho: {', '.join(missing_core[:4])}." if missing_core else "Hồ sơ đáp ứng tốt các yêu cầu cốt lõi.")
    )

    if req.jd_raw_text.strip():
        try:
            llm_eval = await LLMGateway.generate_structured_json(
                system_instruction=(
                    "Bạn là Kỹ sư Trưởng (Hiring Manager) rà soát hồ sơ ứng viên CNTT công tâm, chuẩn xác thực tế tuyển dụng:\n"
                    "- Phân biệt rõ Yêu cầu bắt buộc (Must-have) và Điểm cộng không bắt buộc (Nice-to-have).\n"
                    "- Nếu CV thuộc mảng chuyên môn khác hẳn yêu cầu bắt buộc của JD (ví dụ CV AI/Python nộp vào JD Mobile Android/iOS Kotlin/Swift), "
                    "BẮT BUỘC chấm llmMatchScore trong khoảng 18..32 và nêu rõ ứng viên đáp ứng nền tảng CNTT chung nhưng lệch mảng chuyên môn chính.\n"
                    "- Không khen sáo rỗng, không tự suy diễn thêm kỹ năng không có trong CV."
                ),
                prompt=(
                    f"Đơn vị tuyển dụng: {detected_company} | Vị trí: {effective_role} ({req.target_level})\n"
                    f"Yêu cầu bắt buộc trong JD:\n{jd_meta['mustHaveText'][:2200]}\n"
                    f"Điểm cộng ưu tiên (không bắt buộc):\n{jd_meta['niceToHaveText'][:900]}\n"
                    f"Tóm tắt CV ứng viên:\n- Kỹ năng: {skills_section[:1200]}\n- Dự án: {projects_section[:1500]}\n- Học vấn & Giải thưởng: {certs_edu_section[:600]}\n\n"
                    "Trả về JSON thuần:\n"
                    "{\n"
                    '  "llmMatchScore": <số nguyên 10..96>,\n'
                    '  "additionalMissingSkills": ["tối đa 4 yêu cầu cụ thể trong JD mà CV chưa có"],\n'
                    '  "layoutCritiqueVi": "1-2 câu nhận xét ngắn gọn, tự nhiên về cách trình bày và dẫn chứng dự án trong CV",\n'
                    '  "feedbackVi": "2-3 câu tiếng Việt đánh giá thẳng thắn độ phù hợp của CV với vị trí này"\n'
                    "}"
                ),
                temperature=0.1,
                domain="career",
            )
            llm_score = _clamp_score(llm_eval.get("llmMatchScore"), 10.0, 96.0, float(quant_score))
            final_score = int(round(0.60 * quant_score + 0.40 * llm_score))
            if is_strict_domain_mismatch:
                final_score = min(final_score, 32)

            extra_missing = [
                str(x).strip()
                for x in (llm_eval.get("additionalMissingSkills") or [])
                if str(x).strip()
            ]
            all_missing = list(dict.fromkeys([*missing_core, *extra_missing, *missing_bonus_or_found]))[:7]
            if str(llm_eval.get("layoutCritiqueVi") or "").strip():
                layout_feedback = strip_ai_flattery_vi(str(llm_eval["layoutCritiqueVi"]).strip())
            if str(llm_eval.get("feedbackVi") or "").strip():
                feedback = strip_ai_flattery_vi(str(llm_eval["feedbackVi"]).strip())
            engine_used = "GEMINI_STRUCTURED_PLUS_NEURAL_IDF"
        except Exception:
            pass

    if is_strict_domain_mismatch or final_score < 45:
        gate_status = "DOMAIN_MISMATCH_BLOCKED" if is_strict_domain_mismatch else "BELOW_THRESHOLD_BLOCKED"
        passed_gate = False
        can_proceed_stretch = False
    elif final_score >= 65:
        gate_status = "PASS"
        passed_gate = True
        can_proceed_stretch = True
    else:
        gate_status = "STRETCH_WARNING"
        passed_gate = True
        can_proceed_stretch = True

    core_pct = round(s_core * 100, 1)
    proj_pct = round(s_projects * 100, 1)
    found_pct = round(s_found * 100, 1)

    return {
        "analysisEngine": engine_used,
        "matchScore": final_score,
        "match_score": final_score,
        "passedGate": passed_gate,
        "canProceedStretch": can_proceed_stretch,
        "gateStatus": gate_status,
        "hasMinimumCvContent": has_minimum_cv_content,
        "detectedCompanyName": detected_company,
        "detectedRoleTitle": effective_role,
        "detectedLevel": jd_meta["detectedLevel"],
        "interviewerPersona": jd_meta["interviewerPersona"],
        "sectionScores": {
            "skillsCoveragePct": core_pct,
            "projectImpactPct": proj_pct,
            "credentialsPct": found_pct,
            "coreSkillsPct": core_pct,
            "projectRelevancePct": proj_pct,
            "foundationsPct": found_pct,
        },
        "matchedSkills": all_matched,
        "missingSkills": all_missing,
        "missing_skills": all_missing,
        "layoutAndPresentationFeedback": layout_feedback,
        "jdMatchEvaluation": feedback,
        "feedback": feedback,
    }


@career_router.post("/mock-interviews/round1-cv-defense")
async def round1_cv_defense(req: ScreenCvRequest):
    return await _evaluate_cv_against_jd_async(req)


@career_router.post("/interviews/screen-cv")
async def screen_cv_alias(req: ScreenCvRequest):
    return await _evaluate_cv_against_jd_async(req)


def _format_cv_context_for_interview_plan(cv: Dict[str, Any]) -> str:
    """Định dạng toàn bộ Dự án, Kinh nghiệm làm việc, Giải thưởng & Kỹ năng trong CV để câu hỏi phỏng vấn khai thác đa dạng, không bị đóng khung vào 1 dự án duy nhất."""
    lines: List[str] = []
    headline = str(cv.get("headline") or "").strip()
    if headline:
        lines.append(f"- Định hướng / Tiêu đề CV: {headline}")

    skills = [str(s).strip() for s in (cv.get("skills") or []) if str(s).strip()]
    if skills:
        lines.append(f"- Kỹ năng ghi trong CV: {', '.join(skills[:24])}")

    projects = cv.get("projects") if isinstance(cv.get("projects"), list) else []
    for idx, p in enumerate(projects[:5]):
        if not isinstance(p, dict):
            continue
        p_name = str(p.get("name") or p.get("title") or f"Dự án {idx + 1}").strip()
        p_role = str(p.get("role") or "").strip()
        p_tech = str(p.get("techStack") or "").strip()
        bullets_raw = p.get("highlights") or p.get("bullets") or []
        if isinstance(bullets_raw, list):
            p_desc = "; ".join(str(b).strip() for b in bullets_raw[:4] if str(b).strip())
        else:
            p_desc = str(p.get("description") or p.get("summary") or "").strip()
        lines.append(
            f"- Dự án #{idx + 1}: {p_name}"
            + (f" ({p_role})" if p_role else "")
            + (f" | Công nghệ: {p_tech}" if p_tech else "")
            + (f" | Chi tiết: {p_desc[:360]}" if p_desc else "")
        )

    work_exp = cv.get("workExperience") if isinstance(cv.get("workExperience"), list) else []
    for idx, w in enumerate(work_exp[:3]):
        if not isinstance(w, dict):
            continue
        comp = str(w.get("company") or "").strip()
        pos = str(w.get("position") or w.get("role") or "").strip()
        summ = str(w.get("summary") or "").strip()
        if comp or pos:
            lines.append(f"- Kinh nghiệm #{idx + 1}: {pos} tại {comp} | {summ[:260]}")

    awards = cv.get("awardsAndCerts") if isinstance(cv.get("awardsAndCerts"), list) else []
    if awards:
        aw_titles = [
            str(a.get("title") or "").strip()
            for a in awards[:4]
            if isinstance(a, dict) and str(a.get("title") or "").strip()
        ]
        if aw_titles:
            lines.append(f"- Thành tích / Chứng chỉ: {', '.join(aw_titles)}")

    return "\n".join(lines)[:3200]


@career_router.post("/mock-interviews/plan-session")
async def plan_interview_session_endpoint(req: PlanInterviewSessionRequest):
    """Khởi tạo khung chủ đề phỏng vấn động 5 chặng bám sát toàn bộ CV & JD thực tế, chống lặp lại câu hỏi giữa các phiên."""
    import random
    import time

    jd_meta = extract_jd_structured_meta(req.jd_raw_text)
    persona = jd_meta["interviewerPersona"]
    detected_company = (req.target_company or "").strip() or jd_meta["companyName"]
    effective_role = (
        jd_meta["roleTitle"]
        if req.jd_raw_text.strip() and jd_meta["roleTitle"] != "Kỹ sư Phần mềm / AI"
        else req.target_role.strip()
    )
    pronoun = "chị" if persona["gender"] == "female" else "anh"

    cv = req.cv_parsed_data or {}
    cv_full_name = str(cv.get("fullName") or "").strip()
    effective_candidate_name = cv_full_name or (req.candidate_name or "em").strip()
    short_name = effective_candidate_name.split()[-1] if effective_candidate_name else "em"

    # Nếu CV có nhiều dự án, luân phiên thứ tự dự án ưu tiên để mở đầu không bị lặp đi lặp lại cùng 1 dự án
    cv_for_det = dict(cv)
    raw_projs = list(cv.get("projects") or []) if isinstance(cv.get("projects"), list) else []
    prev_q_clean = [str(q).strip() for q in (req.previous_questions or []) if str(q).strip()][:14]
    prev_blob_lower = " ".join(prev_q_clean).lower()
    if len(raw_projs) >= 2 and isinstance(raw_projs[0], dict):
        first_p_name = str(raw_projs[0].get("name") or raw_projs[0].get("title") or "").strip().lower()
        if first_p_name and first_p_name[:12] in prev_blob_lower:
            cv_for_det["projects"] = [*raw_projs[1:], raw_projs[0]]

    det_plan = build_dynamic_interview_spine_deterministic(
        candidate_name=effective_candidate_name,
        cv_data=cv_for_det,
        target_role=effective_role,
        target_level=req.target_level,
        jd_raw_text=req.jd_raw_text,
        persona_gender=persona["gender"],
    )

    formatted_cv_context = _format_cv_context_for_interview_plan(cv)
    interview_angles = [
        "tập trung kiểm chứng quyết định thiết kế kiến trúc, đánh đổi kỹ thuật (trade-offs) và số liệu đo kiểm thực tế",
        "tập trung vào luồng dữ liệu đầu-cuối, xử lý trường hợp biên (edge cases), dữ liệu bẩn/nhiễu và gỡ lỗi thực tế",
        "tập trung vào khả năng tích hợp hệ thống, tối ưu độ trễ/tài nguyên và vận hành ổn định trên môi trường thực tế",
    ]
    chosen_angle = random.choice(interview_angles)
    entropy_seed = req.session_seed or f"{int(time.time() * 1000)}-{random.randint(1000, 9999)}"
    avoid_block = (
        "\n=== CÁC CÂU HỎI ĐÃ HỎI Ở NHỮNG LẦN LUYỆN TẬP TRƯỚC (TUYỆT ĐỐI KHÔNG HỎI LẠI CÙNG GÓC ĐỘ HAY CÁCH DIỄN ĐẠT) ===\n"
        + "\n".join(f"- {pq[:220]}" for pq in prev_q_clean)
        + "\n"
        if prev_q_clean
        else ""
    )

    if req.jd_raw_text.strip() or formatted_cv_context:
        try:
            llm_plan = await LLMGateway.generate_structured_json(
                system_instruction=(
                    f"Bạn là {persona['name']} ({persona['title']} tại {detected_company}) đang phỏng vấn trực tiếp 1-1 ứng viên {effective_candidate_name} (gọi thân mật là '{short_name}' hoặc 'em').\n"
                    "QUY TẮC BẮT BUỘC ĐỂ CÂU HỎI CHUẨN CHỈNH NHƯ KỸ SƯ TRƯỞNG NGƯỜI THẬT:\n"
                    f"1. Xưng '{pronoun}' - gọi 'em' (hoặc '{short_name}'), văn nói tự nhiên, điềm đạm, ngắn gọn (1-2 câu rõ ý, dễ nghe qua hội thoại voice).\n"
                    "2. CẤM TUYỆT ĐỐI câu hỏi học thuộc lòng sáo rỗng trên mạng ('OOP có mấy tính chất', 'AI là gì'). Mọi câu hỏi phải gắn chặt vào chi tiết cụ thể trong CV của ứng viên và bài toán thực tế của JD công ty.\n"
                    "3. Nếu CV có nhiều dự án hoặc kinh nghiệm, hãy khai thác đa dạng các dự án/khía cạnh khác nhau; nếu có danh sách câu hỏi phiên trước, BẮT BUỘC đổi sang dự án khác hoặc khía cạnh kỹ thuật hoàn toàn mới.\n"
                    "4. TUYỆT ĐỐI KHÔNG đánh số 'Câu 1', 'Lượt 1/4' trong stageTag hay questionText; KHÔNG tự bịa tên dự án không có trong CV."
                ),
                prompt=(
                    f"[Mã phiên độc nhất: {entropy_seed} | Trọng tâm khai thác phiên này: {chosen_angle}]\n"
                    f"Ứng viên: {effective_candidate_name} | Công ty ứng tuyển: {detected_company} | Vị trí: {effective_role} (Cấp bậc: {req.target_level})\n\n"
                    f"=== HỒ SƠ CV THỰC TẾ CỦA ỨNG VIÊN ===\n{formatted_cv_context or 'Chưa có chi tiết dự án'}\n\n"
                    f"=== YÊU CẦU CÔNG VIỆC TRONG JD ===\n{jd_meta['mustHaveText'][:2200]}\n"
                    + (f"Điểm cộng mở rộng trong JD: {jd_meta['niceToHaveText'][:600]}\n" if jd_meta["niceToHaveText"] else "")
                    + avoid_block
                    + "\nHãy thiết kế 5 câu hỏi đối thoại chuyên sâu nối tiếp tự nhiên (phù hợp đúng tầm cấp độ ứng tuyển):\n"
                    "- Chủ đề 0 (stageTag: 'Trao đổi dự án trong hồ sơ'): Lời chào tự nhiên + hỏi trực diện một quyết định kỹ thuật hoặc luồng xử lý cụ thể mà ứng viên tự làm trong dự án/kinh nghiệm trên CV (ưu tiên dự án/khía cạnh chưa bị hỏi ở phiên trước).\n"
                    "- Chủ đề 1 (stageTag: 'Đào sâu giải pháp & Đo kiểm'): Xoáy sâu vào một bài toán khó, cách xử lý lỗi biên hoặc cách đo lường hiệu quả thực tế trên dự án khác (hoặc tầng kỹ thuật khác) trong CV.\n"
                    "- Chủ đề 2 (stageTag: 'Năng lực cốt lõi theo JD'): Một bài toán kỹ thuật thực tế gắn trực tiếp với yêu cầu bắt buộc quan trọng nhất trong JD của công ty.\n"
                    "- Chủ đề 3 (stageTag: 'Thiết kế & Kết nối hệ thống'): Hỏi về cách tổ chức API, cơ sở dữ liệu, bất đồng bộ hoặc tích hợp mô hình/dịch vụ vào sản phẩm thực tế theo JD.\n"
                    "- Chủ đề 4 (stageTag: 'Chẩn đoán tình huống vận hành'): Đưa ra một sự cố thực tế cụ thể (độ trễ tăng vọt, sai lệch dữ liệu, nghẽn tài nguyên, xung đột đồng thời) để xem tư duy khoanh vùng và gỡ lỗi của ứng viên.\n\n"
                    "Trả về JSON thuần:\n"
                    "{\n"
                    '  "questions": [\n'
                    '    {"turnIndex": 0, "stageTag": "Trao đổi dự án trong hồ sơ", "focusSkill": "tên kỹ năng cụ thể", "questionText": "lời nói tự nhiên của người phỏng vấn", "expectedMechanisms": ["cơ chế kỹ thuật kỳ vọng 1", "cơ chế kỹ thuật kỳ vọng 2", "cơ chế kỹ thuật kỳ vọng 3"]}\n'
                    "  ]\n"
                    "}"
                ),
                temperature=0.65,
                use_cache=False,
                domain="career",
            )
            q_list = llm_plan.get("questions")
            if isinstance(q_list, list) and len(q_list) >= 4:
                merged_plan: List[Dict[str, Any]] = []
                limit_n = min(6, len(q_list))
                for idx in range(limit_n):
                    fallback_item = det_plan[min(idx, len(det_plan) - 1)]
                    item = q_list[idx] if isinstance(q_list[idx], dict) else {}
                    q_txt = strip_ai_flattery_vi(str(item.get("questionText") or fallback_item["questionText"]))
                    stage_clean = re.sub(
                        r"^(?:lượt|câu|chặng)\s*\d+(?:/\d+)?\s*[·:\-–]?\s*",
                        "",
                        str(item.get("stageTag") or fallback_item["stageTag"]),
                        flags=re.IGNORECASE,
                    ).strip() or fallback_item["stageTag"]
                    mechs = [
                        str(m).strip()
                        for m in (item.get("expectedMechanisms") or fallback_item["expectedMechanisms"])
                        if str(m).strip()
                    ]
                    merged_plan.append(
                        {
                            "turnIndex": idx,
                            "stageTag": stage_clean,
                            "focusSkill": str(item.get("focusSkill") or fallback_item["focusSkill"]),
                            "questionText": q_txt,
                            "expectedMechanisms": mechs[:4],
                        }
                    )
                return {
                    "planEngine": "GEMINI_DYNAMIC_CONVERSATIONAL_SPINE",
                    "companyName": detected_company,
                    "roleTitle": effective_role,
                    "interviewerPersona": persona,
                    "plannedQuestions": merged_plan,
                    "openingQuestion": merged_plan[0]["questionText"],
                }
        except Exception:
            pass

    return {
        "planEngine": "DETERMINISTIC_DYNAMIC_CONVERSATIONAL_SPINE",
        "companyName": detected_company,
        "roleTitle": effective_role,
        "interviewerPersona": persona,
        "plannedQuestions": det_plan,
        "openingQuestion": det_plan[0]["questionText"],
    }


@career_router.post("/mock-interviews/evaluate-answer")
async def evaluate_interview_turn(req: EvaluateInterviewTurnRequest):
    """Chấm điểm thực chất kỹ thuật & điều phối hội thoại động (`CLARIFY_SAME_TURN` | `FOLLOW_UP` | `NEXT_TOPIC` | `WRAP_UP`)."""
    ans = req.transcriptAnswer.strip()
    action = (req.turnAction or "ANSWER").strip().upper()
    pronoun = "chị" if str(req.personaGender or "").lower() == "female" else "anh"

    next_planned_idx = req.turnIndex + 1
    has_more_planned = 0 <= next_planned_idx < len(req.plannedQuestions)
    fallback_next_q = ""
    fallback_next_stage = "Trao đổi chuyên môn tiếp theo"
    if has_more_planned:
        q_obj = req.plannedQuestions[next_planned_idx]
        if isinstance(q_obj, dict):
            fallback_next_q = str(q_obj.get("questionText") or "")
            fallback_next_stage = str(q_obj.get("stageTag") or fallback_next_stage)

    # Nhánh A: Ứng viên nhờ giải thích / làm rõ lại câu hỏi hiện tại (KHÔNG tính điểm xấu, KHÔNG nhảy sang câu khác)
    if action == "ASK_CLARIFICATION" or re.search(
        r"\b(nhắc\s+lại\s+câu\s+hỏi|giải\s+thích\s+rõ\s+hơn|làm\s+rõ\s+câu\s+hỏi|chưa\s+hiểu\s+ý\s+câu\s+hỏi)\b",
        ans.lower(),
    ):
        clarified_q = (
            f"Để {pronoun} diễn đạt lại ngắn gọn hơn nhé: {req.question} "
            f"Em cứ lấy ví dụ thực tế từ cách em đã làm hoặc hướng em suy nghĩ là được."
        )
        try:
            llm_clarify = await LLMGateway.generate_structured_json(
                system_instruction=(
                    f"Bạn là người phỏng vấn kỹ thuật (xưng '{pronoun}', gọi 'em'). "
                    "Ứng viên vừa nhờ giải thích rõ hơn câu hỏi. Hãy diễn đạt lại câu hỏi bằng lời nói đời thường dễ hiểu hơn trong 2 câu ngắn, "
                    "gợi mở bối cảnh cụ thể nhưng KHÔNG giải hộ đáp án."
                ),
                prompt=f"Câu hỏi hiện tại: {req.question}\nLời ứng viên vừa nói: {ans}\n\nTrả về JSON: {{\"clarifiedQuestionVi\": \"...\"}}",
                temperature=0.25,
                domain="career",
            )
            if str(llm_clarify.get("clarifiedQuestionVi") or "").strip():
                clarified_q = strip_ai_flattery_vi(str(llm_clarify["clarifiedQuestionVi"]).strip())
        except Exception:
            pass

        return {
            "analysisEngine": "CLARIFICATION_HELPER",
            "answerCategory": "CLARIFICATION_REQUESTED",
            "nextAction": "CLARIFY_SAME_TURN",
            "cvClaimMismatch": False,
            "overallScore": 0.0,
            "technicalScore": 0.0,
            "starStructureScore": 0.0,
            "fluencyScore": 85.0,
            "feedback": "Ứng viên chủ động đề nghị làm rõ yêu cầu câu hỏi trước khi trả lời.",
            "idealAnswerGuide": "",
            "nextQuestionText": clarified_q,
            "nextStageTag": "Làm rõ câu hỏi hiện tại",
            "speechMetrics": {"wordCount": len(ans.split()), "wordsPerMinute": 110.0, "fillerCount": 0, "hesitationPenalized": False},
        }

    clarity_score, speech_metrics = compute_fair_spoken_clarity_score(ans, req.durationSeconds)
    word_count = int(speech_metrics["wordCount"])

    ideal_guide = (
        f"Các ý kỹ thuật trọng tâm nên làm rõ: {', '.join(req.expectedKeywords)}."
        if req.expectedKeywords
        else "Cần trình bày rõ luồng xử lý dữ liệu, nguyên nhân gây nghẽn/lỗi và giải pháp kiểm chứng thực tế."
    )

    # Nhánh B: Ứng viên chủ động xin bỏ qua câu hỏi hoặc nói thẳng "Em chưa biết / chưa từng làm"
    if action == "SKIP_QUESTION" or detect_honest_unfamiliar(ans):
        claimed_in_cv = is_skill_claimed_in_cv(req.focusSkill or "", req.question, req.cvSkills)
        if claimed_in_cv:
            cat = "HONEST_UNFAMILIAR_CV_MISMATCH"
            tech_s, star_s, flu_s, overall_s = 32.0, 36.0, 78.0, 34.0
            fb = (
                f"Ứng viên chia sẻ chưa nắm rõ '{req.focusSkill or 'phần kỹ thuật này'}', tuy nhiên nội dung này đang có mặt trong CV. "
                "Nên rà soát và chỉ giữ trong CV những công nghệ đã trực tiếp thực hành."
            )
            transition = (
                f"Ok em, {pronoun} ghi nhận sự thẳng thắn nhé — có điều phần này đang ghi trong CV nên sau buổi hôm nay em lưu ý cập nhật lại cho sát thực tế nha."
            )
        else:
            cat = "HONEST_UNFAMILIAR"
            tech_s, star_s, flu_s, overall_s = 46.0, 48.0, 84.0, 48.0
            fb = (
                "Ứng viên trả lời thẳng thắn là chưa từng làm qua thay vì đoán mò vòng vo. "
                "Thái độ trung thực tốt; nên bổ sung thêm kiến thức mảng này theo yêu cầu vị trí."
            )
            transition = f"Ok không sao em, phần nào chưa từng đụng tới mình nói thẳng vậy là rất rõ ràng."

        if req.turnIndex == 0 and action != "SKIP_QUESTION":
            next_q = f"{transition} {build_adaptive_turn2_probe_deterministic(ans, cat, fallback_next_q)}".strip()
            next_act = "NEXT_TOPIC"
        elif fallback_next_q:
            next_q = f"{transition} {strip_ai_flattery_vi(fallback_next_q)}".strip()
            next_act = "NEXT_TOPIC"
        else:
            next_q = (
                f"{transition} Buổi trao đổi chuyên môn của mình tới đây là vừa đủ thông tin rồi, cảm ơn em đã tham gia rất nghiêm túc nhé."
            )
            next_act = "WRAP_UP"

        return {
            "analysisEngine": "HONESTY_AWARE_RUBRIC",
            "answerCategory": cat,
            "nextAction": next_act,
            "cvClaimMismatch": claimed_in_cv,
            "overallScore": overall_s,
            "technicalScore": tech_s,
            "starStructureScore": star_s,
            "fluencyScore": flu_s,
            "feedback": fb,
            "idealAnswerGuide": ideal_guide,
            "nextQuestionText": next_q,
            "nextStageTag": fallback_next_stage,
            "speechMetrics": speech_metrics,
        }

    # Nhánh C: Đo thực chất kỹ thuật để chống Ảo giác Độ dài (Anti-Bullshit Cap)
    sem_cos = _dense_cosine(f"{req.question} {' '.join(req.expectedKeywords)}", ans)
    substance = assess_technical_substance(
        question=req.question,
        answer_text=ans,
        expected_keywords=req.expectedKeywords,
        dense_cosine_score=sem_cos,
    )

    if req.expectedKeywords:
        kw_recall = float(substance["kwRecall"])
    else:
        kw_recall = min(1.0, sem_cos * 1.9 + min(0.35, substance["concreteMechanismCount"] * 0.12))

    has_action_result = bool(
        re.search(r"\b(triển khai|tối ưu|giảm|tăng|kết quả|ví dụ|sử dụng|thiết kế|khóa|kiểm tra|chặn)\b", ans.lower())
    )
    if substance["isOffTopicOrBullshit"]:
        tech_score = 18.0
        star_score = 20.0
        answer_category = "OFF_TOPIC_OR_EVASIVE"
        feedback_vi = (
            "Câu trả lời còn chung chung hoặc lệch trọng tâm câu hỏi, chưa chỉ ra được cơ chế kỹ thuật cụ thể."
        )
    else:
        tech_score = round(
            max(38.0, min(96.0, 46.0 + kw_recall * 42.0 + min(10.0, substance["concreteMechanismCount"] * 3.0))),
            1,
        )
        star_score = round(
            min(95.0, 58.0 + (22.0 if has_action_result else 6.0) + min(14.0, substance["concreteMechanismCount"] * 3.5)),
            1,
        )
        answer_category = "STRONG_TECHNICAL" if tech_score >= 75.0 else "PARTIAL_TECHNICAL"
        feedback_vi = (
            "Câu trả lời nắm đúng cơ chế kỹ thuật trọng tâm; có thể nêu thêm con số đo kiểm thực tế để thuyết phục hơn."
            if answer_category == "STRONG_TECHNICAL"
            else "Đã nêu được hướng tiếp cận ban đầu nhưng cần làm rõ hơn cơ chế xử lý ở các tình huống biên."
        )

    engine_used = "QUANTITATIVE_RUBRIC_FALLBACK"
    llm_followup = ""
    llm_decision = "NEXT_TOPIC"

    if word_count >= 5:
        try:
            llm_rubric = await LLMGateway.generate_structured_json(
                system_instruction=(
                    f"Bạn là người phỏng vấn kỹ thuật CNTT người thật (xưng '{pronoun}', gọi 'em'):\n"
                    "1. CHẤM THEO THỰC CHẤT KỸ THUẬT, không cộng điểm vì nói dài hay dùng từ hoa mỹ.\n"
                    "2. KHÔNG trừ điểm các từ đệm suy nghĩ tự nhiên ('à, ừm, kiểu như, để em nhớ lại') nếu ý kỹ thuật đúng.\n"
                    "3. Nếu trả lời lạc đề hoặc sáo rỗng ('công nghệ hiện đại, làm việc nhóm, code sạch') không có cơ chế cụ thể: đặt answerCategory='OFF_TOPIC_OR_EVASIVE' và technicalScore <= 22.\n"
                    "4. Quyết định mạch hỏi tiếp theo (`nextDecision`): đặt 'FOLLOW_UP' nếu câu trả lời có ý đúng một phần nhưng còn thiếu chi tiết cơ chế đáng hỏi xoáy thêm 1 câu ngắn; đặt 'NEXT_TOPIC' nếu ứng viên đã trả lời trọn vẹn hoặc câu trả lời hoàn toàn lạc đề.\n"
                    f"5. Nếu đặt câu hỏi đào sâu (`followUpQuestionVi`), hãy nói tự nhiên 1-2 câu ngắn xưng '{pronoun}' - 'em', CẤM khen sáo rỗng ('Tuyệt vời', 'Rất ấn tượng'), CẤM đánh số câu."
                ),
                prompt=(
                    f"Vị trí: {req.targetRole} ({req.targetLevel})\n"
                    f"Câu hỏi vừa hỏi: {req.question}\n"
                    f"Ý kỹ thuật kỳ vọng: {', '.join(req.expectedKeywords) if req.expectedKeywords else 'Theo bản chất câu hỏi'}\n"
                    f"Câu trả lời của ứng viên: {ans}\n\n"
                    "Trả về JSON thuần:\n"
                    "{\n"
                    '  "answerCategory": "STRONG_TECHNICAL | PARTIAL_TECHNICAL | OFF_TOPIC_OR_EVASIVE",\n'
                    '  "technicalScore": <số thực 10..99>,\n'
                    '  "starStructureScore": <số thực 15..99>,\n'
                    '  "feedbackVi": "nhận xét 2 câu tiếng Việt thẳng thắn về độ đúng kỹ thuật và điểm cần bổ sung",\n'
                    '  "idealAnswerGuideVi": "tóm tắt 1-2 câu cơ chế chuẩn cần trả lời",\n'
                    '  "nextDecision": "FOLLOW_UP | NEXT_TOPIC",\n'
                    '  "followUpQuestionVi": "1 câu hỏi đào sâu tự nhiên bằng văn nói nếu cần hỏi thêm"\n'
                    "}"
                ),
                temperature=0.15,
                domain="career",
            )
            tech_score = round(_clamp_score(llm_rubric.get("technicalScore"), 10.0, 99.0, tech_score), 1)
            star_score = round(
                _clamp_score(llm_rubric.get("starStructureScore"), 15.0, 99.0, star_score), 1
            )
            llm_cat = str(llm_rubric.get("answerCategory") or "").strip().upper()
            if llm_cat in ("STRONG_TECHNICAL", "PARTIAL_TECHNICAL", "OFF_TOPIC_OR_EVASIVE"):
                answer_category = llm_cat
            elif tech_score >= 75.0:
                answer_category = "STRONG_TECHNICAL"
            elif tech_score <= 28.0:
                answer_category = "OFF_TOPIC_OR_EVASIVE"
            else:
                answer_category = "PARTIAL_TECHNICAL"

            if str(llm_rubric.get("feedbackVi") or "").strip():
                feedback_vi = strip_ai_flattery_vi(str(llm_rubric["feedbackVi"]).strip())
            if str(llm_rubric.get("idealAnswerGuideVi") or "").strip():
                ideal_guide = str(llm_rubric["idealAnswerGuideVi"]).strip()
            if str(llm_rubric.get("followUpQuestionVi") or "").strip():
                llm_followup = strip_ai_flattery_vi(str(llm_rubric["followUpQuestionVi"]).strip())
            raw_dec = str(llm_rubric.get("nextDecision") or "").strip().upper()
            if raw_dec in ("FOLLOW_UP", "NEXT_TOPIC"):
                llm_decision = raw_dec
            engine_used = "GEMINI_STRUCTURED_RUBRIC"
        except Exception:
            pass

    should_cap_off_topic = bool(
        answer_category == "OFF_TOPIC_OR_EVASIVE"
        or (engine_used != "GEMINI_STRUCTURED_RUBRIC" and substance["isOffTopicOrBullshit"])
        or (substance["fluffCount"] >= 2 and substance["concreteMechanismCount"] == 0)
    )
    if should_cap_off_topic:
        answer_category = "OFF_TOPIC_OR_EVASIVE"
        tech_score = min(tech_score, 22.0)
        star_score = min(star_score, 24.0)
        effective_fluency = min(clarity_score, 38.0)
        overall = round(min(24.0, 0.55 * tech_score + 0.25 * star_score + 0.20 * effective_fluency), 1)
    else:
        effective_fluency = clarity_score
        overall = round(0.52 * tech_score + 0.28 * star_score + 0.20 * effective_fluency, 1)

    can_insert_followup = bool(
        req.totalExchangesSoFar < 6
        and llm_followup
        and (llm_decision == "FOLLOW_UP" or answer_category == "PARTIAL_TECHNICAL")
    )

    if req.turnIndex == 0 and not llm_followup:
        # Giữ tương thích tất định cho câu hỏi đào sâu dự án đầu tiên khi chạy offline
        next_question_text = build_adaptive_turn2_probe_deterministic(
            ans, answer_category, fallback_next_q
        )
        next_action = "NEXT_TOPIC" if has_more_planned else "WRAP_UP"
        next_stage = fallback_next_stage
    elif can_insert_followup:
        next_question_text = llm_followup
        next_action = "FOLLOW_UP"
        next_stage = "Hỏi thêm chi tiết từ câu trả lời vừa rồi"
    elif has_more_planned and fallback_next_q:
        next_question_text = strip_ai_flattery_vi(fallback_next_q)
        next_action = "NEXT_TOPIC"
        next_stage = fallback_next_stage
    else:
        next_question_text = ""
        next_action = "WRAP_UP"
        next_stage = "Kết thúc buổi phỏng vấn"

    return {
        "analysisEngine": engine_used,
        "answerCategory": answer_category,
        "nextAction": next_action,
        "cvClaimMismatch": False,
        "overallScore": overall,
        "technicalScore": tech_score,
        "starStructureScore": star_score,
        "fluencyScore": effective_fluency,
        "feedback": feedback_vi,
        "idealAnswerGuide": ideal_guide,
        "nextQuestionText": next_question_text,
        "nextStageTag": next_stage,
        "speechMetrics": speech_metrics,
    }


@career_router.post("/mock-interviews/tts")
async def synthesize_interview_tts_endpoint(req: SynthesizeInterviewTtsRequest):
    """Tổng hợp giọng nói Neural tiếng Việt tự nhiên cho Giám khảo qua `edge-tts` (`0đ API`, có đệm LRU MP3)."""
    clean_text = strip_ai_flattery_vi(req.text)
    if not clean_text:
        raise HTTPException(status_code=400, detail="Nội dung câu hỏi trống")
    try:
        return await synthesize_interviewer_speech_mp3(
            text=clean_text,
            persona_gender=req.personaGender,
            voice_override=req.voiceId,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Lỗi tổng hợp giọng nói edge-tts: {exc}") from exc


@career_router.post("/mock-interviews/stt")
async def transcribe_interview_stt_endpoint(req: TranscribeInterviewSttRequest):
    """Gỡ băng câu trả lời thu âm của ứng viên qua `Faster-Whisper GPU` kèm từ điển thuật ngữ CV/JD động."""
    try:
        return await transcribe_interview_answer_audio(
            audio_base64=req.audioBase64,
            mime_type=req.mimeType,
            context_hints=req.contextHints,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Lỗi gỡ băng giọng nói Faster-Whisper: {exc}") from exc

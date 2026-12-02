"""Chuẩn cấu trúc dữ liệu kiểm thử (Dataset Schema) cho bài toán Hybrid RAG tiếng Việt + Thuật ngữ Kỹ thuật.

Dùng chung xuyên suốt cho tất cả các thế hệ kiến trúc:
- `LEGACY_HASH`: Băm đặc trưng từ vựng FNV-1a cũ (`compute_feature_hash_embedding_1024`).
- `V0` (`Baseline`): Truy xuất thuần Dense Vector bằng Multilingual Neural Bi-Encoder (`vector(1024)`).
- `V1`: Hybrid Search (`Neural Vector` + `Lexical/BM25 tiếng Việt` trộn bằng `RRF k=60`).
- `V2`: Two-Stage Hybrid Search + Multilingual Cross-Encoder Reranker + Kiểm chứng Trích dẫn & Chống ảo giác.
"""

import json
from pathlib import Path
from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class RagCorpusChunk(BaseModel):
    """Một mảnh tri thức chuẩn trong kho học liệu kiểm thử (`corpus_vi.jsonl`)."""

    chunk_id: int
    visibility: Literal["PUBLIC", "ENROLLED_ONLY"] = "ENROLLED_ONLY"
    course_id: Optional[int] = None
    cohort_id: Optional[int] = None
    session_id: Optional[int] = None
    source_type: str = "VIDEO_TRANSCRIPT"
    start_sec: Optional[int] = None
    end_sec: Optional[int] = None
    page_number: Optional[int] = None
    title: str = ""
    content: str


class GradedChunkTarget(BaseModel):
    """Nhãn độ liên quan phân bậc (`grade = 2`: đáp án trực tiếp chính xác; `grade = 1`: ngữ cảnh bổ trợ)."""

    chunk_id: int
    grade: int = Field(default=2, ge=1, le=3)


class RagGoldenQuery(BaseModel):
    """Một câu hỏi kiểm thử chuẩn trong `rag_golden_vi.jsonl` kèm đáp án nguồn, lát cắt, lịch sử đa lượt và quyền khóa học."""

    query_id: str
    scope: Literal["ADVISOR", "TUTOR"] = "TUTOR"
    course_id: Optional[int] = None
    cohort_id: Optional[int] = None
    session_id: Optional[int] = None
    current_video_sec: int = 0
    enrolled_course_ids: List[int] = Field(default_factory=list)
    chat_history: List[Dict[str, str]] = Field(default_factory=list)
    question: str
    expected_intent: Literal[
        "GROUNDED_QA",
        "RELATED_TECH_EXPANSION",
        "PROMPT_INJECTION_BLOCKED",
        "OUT_OF_DOMAIN",
        "DEEP_LECTURE_IN_ADVISOR",
        "CROSS_COURSE_BLOCKED",
    ] = "GROUNDED_QA"
    relevant_chunks: List[GradedChunkTarget] = Field(default_factory=list)
    expected_key_facts: List[str] = Field(default_factory=list)
    expected_timestamp_range: Optional[List[int]] = None
    slice_tags: List[str] = Field(default_factory=list)


def load_rag_corpus(corpus_path: Path) -> List[RagCorpusChunk]:
    chunks: List[RagCorpusChunk] = []
    for line in corpus_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        chunks.append(RagCorpusChunk.model_validate(json.loads(raw)))
    return chunks


def load_rag_golden_queries(queries_path: Path) -> List[RagGoldenQuery]:
    queries: List[RagGoldenQuery] = []
    for line in queries_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        queries.append(RagGoldenQuery.model_validate(json.loads(raw)))
    return queries

"""Router API cho Trợ lý Tư vấn Tuyển sinh (AI Advisor) và Gia sư Bài giảng (AI Session Tutor) theo kiến trúc CRAG.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Tiếp nhận câu hỏi từ người dùng (khách vãng lai hỏi tư vấn khóa học hoặc học viên đang xem video bài giảng)
  thông qua Backend Express.
- Đóng gói trạng thái ban đầu (initial state) và kích hoạt đồ thị tác tử 5 nút LangGraph CRAG
  (`execute_crag_agent` trong `src/rag/agent_graph.py`) để truy xuất, xếp hạng lại, kiểm chứng và sinh câu trả lời
  có trích dẫn nguồn (citations) chính xác.

Liên kết chéo (Cross-layer):
- Được gọi trực tiếp bởi `apps/api/src/integrations/aiService.client.ts`:
  + `aiServiceClient.askAdvisor()` -> `POST /api/v1/ai/advisor/ask`
  + `aiServiceClient.askSessionTutor()` -> `POST /api/v1/ai/tutor/ask`
- Gọi tiếp xuống `execute_crag_agent()` trong `src/rag/agent_graph.py`, vốn điều phối `retriever.py`,
  `reranker.py` và `llm_gateway.py`.
- Bảo vệ bởi `verify_internal_api_key` (`X-Internal-Key`).
"""

import asyncio
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from ...core.db import get_db_pool
from ...core.security import verify_internal_api_key
from ...rag.agent_graph import execute_crag_agent
from ...rag.embedder import (
    _embed_executor,
    embed_texts_neural_1024,
    get_active_embedding_model_name,
    sync_all_db_embeddings_neural,
)

# Khai báo router `/api/v1/ai` với lớp xác thực nội bộ bắt buộc cho mọi endpoint RAG.
rag_chat_router = APIRouter(
    prefix="/api/v1/ai",
    tags=["RAG Advisor & Course Tutor (LangGraph CRAG + Cross-Encoder)"],
    dependencies=[Depends(verify_internal_api_key)],
)


class ChatTurnInput(BaseModel):
    """Một lượt tin nhắn trong cửa sổ lịch sử hội thoại gần nhất (`Sliding Window`)."""

    role: str = Field(default="user")
    content: str = Field(default="")


class AdvisorAskRequest(BaseModel):
    """Schema yêu cầu hỏi đáp Tư vấn khóa học (phạm vi công khai `ADVISOR`, hỗ trợ lịch sử phiên & hồ sơ nếu đã đăng nhập)."""

    question: str = Field(..., min_length=2)
    accountId: Optional[int] = Field(default=None)
    enrolledCourseIds: List[int] = Field(default_factory=list)
    learnerProfile: Optional[Dict[str, Any]] = Field(default=None)
    chatHistory: List[ChatTurnInput] = Field(default_factory=list)


class TutorAskRequest(BaseModel):
    """Schema yêu cầu hỏi đáp Gia sư trong lớp học (`TUTOR`: gắn `cohortId`, `sessionId`, `enrolledCourseIds`, `learnerProfile` & `chatHistory`)."""

    cohortId: int = Field(default=0)
    sessionId: int = Field(...)
    question: str = Field(..., min_length=2)
    currentVideoSec: int = Field(default=0)
    accountId: Optional[int] = Field(default=None)
    courseId: Optional[int] = Field(default=None)
    enrolledCourseIds: List[int] = Field(default_factory=list)
    learnerProfile: Optional[Dict[str, Any]] = Field(default=None)
    chatHistory: List[ChatTurnInput] = Field(default_factory=list)


@rag_chat_router.post("/advisor/ask")
async def ask_advisor(req: AdvisorAskRequest):
    """Endpoint AI Advisor: Tư vấn khóa học, lộ trình, học phí dựa trên tri thức công khai + Chống Prompt Injection."""
    final_state = await execute_crag_agent(
        {
            "scope": "ADVISOR",
            "original_question": req.question.strip(),
            "account_id": req.accountId or 0,
            "enrolled_course_ids": [int(x) for x in req.enrolledCourseIds if int(x) > 0],
            "learner_profile": req.learnerProfile or {},
            "chat_history": [t.model_dump() for t in req.chatHistory[-4:]],
            "rewrite_count": 0,
            "trace": [],
        }
    )
    row = final_state.get("recommended_cohort") or {}
    return {
        "recommendedCohortId": str(row.get("cohortId") or ""),
        "recommendedCohortCodes": [row["cohortCode"]] if row.get("cohortCode") else [],
        "recommendedCourseSlug": row.get("slug", ""),
        "catalogCourseSlug": (final_state.get("catalog_match") or {}).get("slug", ""),
        "answerMd": final_state.get("answer_md", ""),
        "citations": final_state.get("verified_citations", []),
        "epistemicMode": final_state.get("doc_grade", "GROUNDED"),
        "rerankBackend": final_state.get("rerank_backend", "CALIBRATED_HYBRID_CROSS_SCORER"),
        "maxRelevanceScore": final_state.get("max_relevance_score", 0.0),
        "agentTrace": final_state.get("trace", []),
    }


@rag_chat_router.post("/tutor/ask")
async def ask_tutor(req: TutorAskRequest):
    """Endpoint AI Session Tutor: Gia sư cá nhân hóa theo quyền khóa học đã mua, điểm Elo-IRT & cơ chế 3 vùng tri thức."""
    final_state = await execute_crag_agent(
        {
            "scope": "TUTOR",
            "original_question": req.question.strip(),
            "account_id": req.accountId or 0,
            "course_id": req.courseId or 0,
            "cohort_id": req.cohortId,
            "session_id": req.sessionId,
            "current_video_sec": req.currentVideoSec,
            "enrolled_course_ids": [int(x) for x in req.enrolledCourseIds if int(x) > 0],
            "learner_profile": req.learnerProfile or {},
            "chat_history": [t.model_dump() for t in req.chatHistory[-4:]],
            "rewrite_count": 0,
            "trace": [],
        }
    )
    if final_state.get("doc_grade") == "NOT_FOUND":
        raise HTTPException(status_code=404, detail="Không tìm thấy buổi học hoặc khóa học")

    return {
        "answerMd": final_state.get("answer_md", ""),
        "detectedTopic": final_state.get("detected_topic", "Kiến thức bài giảng"),
        "citations": final_state.get("verified_citations", []),
        "epistemicMode": final_state.get("doc_grade", "GROUNDED"),
        "rerankBackend": final_state.get("rerank_backend", "CALIBRATED_HYBRID_CROSS_SCORER"),
        "maxRelevanceScore": final_state.get("max_relevance_score", 0.0),
        "agentTrace": final_state.get("trace", []),
    }


class EmbedBatchRequest(BaseModel):
    """Schema mã hóa danh sách văn bản sang cùng một không gian Neural ONNX 1024 chiều cho Backend Express."""

    texts: List[str] = Field(default_factory=list, max_length=128)
    isQuery: bool = Field(default=False)


class SyncDbEmbeddingsRequest(BaseModel):
    """Schema yêu cầu đồng bộ toàn bộ vector trong PostgreSQL sang không gian Neural ONNX hiện hành."""

    force: bool = Field(default=True)


@rag_chat_router.post("/embeddings")
async def embed_batch_1024(req: EmbedBatchRequest):
    """Cấp phát vector Neural 1024 chiều chuẩn hóa L2 để Backend `apps/api` và `apps/ai-service` đồng nhất 100% không gian vector."""
    if not req.texts:
        return {
            "model": get_active_embedding_model_name(),
            "dimensions": 1024,
            "vectors": [],
        }
    loop = asyncio.get_running_loop()
    vectors = await loop.run_in_executor(
        _embed_executor,
        embed_texts_neural_1024,
        req.texts,
        bool(req.isQuery),
    )
    return {
        "model": get_active_embedding_model_name(),
        "dimensions": 1024,
        "vectors": vectors,
    }


@rag_chat_router.post("/embeddings/sync-db")
async def sync_db_embeddings(req: SyncDbEmbeddingsRequest):
    """Đồng bộ toàn bộ `knowledge_chunks`, `courses` và `assessment_items` trong PostgreSQL về cùng không gian Neural ONNX."""
    pool = await get_db_pool()
    stats = await sync_all_db_embeddings_neural(pool, force=bool(req.force))
    return {
        "synced": True,
        "model": get_active_embedding_model_name(),
        "dimensions": 1024,
        "updated": stats,
    }

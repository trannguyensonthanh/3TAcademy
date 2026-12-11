"""Bộ truy xuất lai Hybrid Search (Stage 1 RAG): pgvector HNSW Cosine + PostgreSQL Full-Text Search (tsvector) + RRF k=60 + Lọc RBAC.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Thực thi Giai đoạn 1 (Recall Stage) của hệ thống Two-Stage Retrieval cho cả AI Advisor (tri thức công khai)
  và AI Session Tutor (tri thức nội bộ khóa học).
- Kết hợp 2 kênh tìm kiếm bổ trợ nhau trong PostgreSQL:
  1. **Dense Vector Search (`pgvector` HNSW Cosine `<=>`):** Bắt tốt ý nghĩa tổng quát và từ đồng nghĩa.
  2. **Sparse Lexical Search (`GIN search_tsv` + `ts_rank_cd` kiểu BM25):** Bắt chính xác mã lỗi, tên hàm, thuật ngữ chuyên ngành.
  3. **Reciprocal Rank Fusion (RRF, `k = 60`):** Trộn 2 danh sách xếp hạng không cần chuẩn hóa thang điểm tuyệt đối
     (`score = ∑ 1 / (60 + rank)`), kèm cộng điểm ưu tiên nhẹ (`+0.008`) cho buổi học hiện tại của sinh viên.
- **Bảo mật dữ liệu theo vai trò (RBAC Isolation ngay tầng SQL):**
  + Advisor chỉ được đọc `visibility = 'PUBLIC'`.
  + Tutor bị cách ly nghiêm ngặt trong `visibility = 'ENROLLED_ONLY' AND course_id = $1 AND (cohort_id = $2 OR cohort_id IS NULL)`
    nhằm ngăn tuyệt đối rò rỉ tài liệu giữa các khóa học khác nhau.

Liên kết chéo (Cross-layer):
- Được gọi bởi node Retrieve của đồ thị CRAG trong `src/rag/agent_graph.py`.
- Sử dụng `get_db_pool()` (`src/core/db.py`) và `embed_query_1024()`, `format_pgvector_literal()` (`src/rag/embedder.py`).
- Truy vấn trực tiếp các bảng PostgreSQL: `knowledge_chunks`, `courses`, `cohorts`, `class_sessions`, `course_skills`, `skills`.
"""

from collections import Counter
import math
import re
from typing import Any, Dict, List, Optional, Sequence
from ..core.db import get_db_pool
from .embedder import (
    embed_query_1024,
    ensure_db_knowledge_chunks_neural_synced,
    format_pgvector_literal,
)

# Hằng số làm mượt xếp hạng k=60 theo bài báo gốc Reciprocal Rank Fusion (Cormack et al., SIGIR 2009),
# giúp giảm tác động quá mạnh của thứ hạng ngoại lai và cân bằng hài hòa giữa Vector Search và Full-Text Search.
RRF_K = 60

# Danh sách từ đệm giao tiếp / hư từ tiếng Việt cần loại bỏ trước khi tạo truy vấn Full-Text Search / BM25
# (khắc phục triệt để lỗi `websearch_to_tsquery` nối `AND` toàn bộ từ đệm làm trả về 0 kết quả).
VI_CONVERSATIONAL_STOPWORDS = frozenset(
    {
        "dạ", "ơi", "cho", "mình", "bạn", "em", "anh", "chị", "thầy", "cô", "trợ", "giảng",
        "hỏi", "xíu", "chút", "nhé", "nha", "nhỉ", "ạ", "vậy", "thế", "là", "và", "của",
        "các", "trong", "với", "để", "khi", "một", "những", "được", "trên", "theo", "tại",
        "từ", "này", "đó", "như", "có", "không", "sẽ", "làm", "sao", "cách", "nào", "gì",
        "ra", "vào", "lên", "xuống", "lúc", "nãy", "vừa", "rồi", "đoạn", "phần", "giúp",
        "giải", "thích", "tóm", "tắt", "lại", "thêm", "câu", "bài", "học", "về", "thì", "mà",
        "vẫn", "bị", "do", "hay", "hoặc", "nên", "cần", "muốn", "biết", "xem", "đi", "với",
    }
)


def tokenize_vietnamese_lexical(text: str, drop_stopwords: bool = True) -> List[str]:
    """Tách từ khóa tiếng Việt + mã định danh kỹ thuật (`40p01`, `ef_construction`, `k=60`, `m=16`, `sha-256`)."""
    lowered = (text or "").lower()
    cleaned: List[str] = []
    # Bảo toàn biểu thức tham số ngắn dạng k=60, m=16, p=95 thành cả dạng nguyên cụm lẫn trị số
    for param_m in re.finditer(r"\b([a-z]{1,4})\s*=\s*(\d{1,4})\b", lowered):
        cleaned.append(f"{param_m.group(1)}={param_m.group(2)}")
        cleaned.append(param_m.group(2))

    raw_tokens = re.findall(r"[a-zà-ỹ0-9_+-]{2,}", lowered)
    for tk in raw_tokens:
        tk_norm = tk.strip("+-_")
        if len(tk_norm) < 2:
            continue
        if drop_stopwords and tk_norm in VI_CONVERSATIONAL_STOPWORDS:
            continue
        cleaned.append(tk_norm)
    return cleaned


def build_vietnamese_tsquery_or(question: str, max_terms: int = 16) -> str:
    """Biên dịch câu hỏi hội thoại tiếng Việt thành chuỗi `to_tsquery('simple', ...)` nối `|` (`OR`) an toàn.

    Mục tiêu:
        Loại bỏ từ đệm giao tiếp, ưu tiên giữ mã lỗi / tên hàm / thuật ngữ chuyên ngành ở đầu danh sách,
        để chỉ mục GIN `search_tsv` luôn bắt trúng các đoạn chứa từ khóa quan trọng và để `ts_rank_cd`
        chấm điểm cao nhất cho đoạn khớp đồng thời nhiều thuật ngữ nhất.
    """
    tokens = tokenize_vietnamese_lexical(question, drop_stopwords=True)
    # Chỉ giữ ký tự chữ/số/gạch dưới hợp lệ với cú pháp `to_tsquery` của PostgreSQL
    safe_terms: List[str] = []
    seen: set[str] = set()
    for tk in tokens:
        for sub in re.findall(r"[a-zà-ỹ0-9_]{2,}", tk):
            if sub not in seen and sub not in VI_CONVERSATIONAL_STOPWORDS:
                seen.add(sub)
                safe_terms.append(sub)

    # Sắp xếp ưu tiên các định danh kỹ thuật (có số, dấu `_`, hoặc từ dài) nếu câu quá dài
    safe_terms.sort(
        key=lambda t: (
            -(1 if ("_" in t or any(c.isdigit() for c in t)) else 0),
            -len(t),
        )
    )
    selected = safe_terms[:max_terms]
    return " | ".join(selected)


def rank_lexical_bm25_vi(
    question: str,
    documents: Sequence[Dict[str, Any]],
    top_k: int = 12,
    k1: float = 1.5,
    b: float = 0.75,
) -> List[Dict[str, Any]]:
    """Xếp hạng từ khóa chuẩn Okapi BM25 (`k1=1.5, b=0.75`) có loại bỏ từ đệm tiếng Việt & ưu tiên mã định danh."""
    if not documents:
        return []
    q_terms = tokenize_vietnamese_lexical(question, drop_stopwords=True)
    if not q_terms:
        return []

    doc_tokens_list: List[List[str]] = []
    df_counts: Counter[str] = Counter()
    for doc in documents:
        title_part = str(doc.get("title") or "")
        body_part = str(doc.get("content") or "")
        toks = tokenize_vietnamese_lexical(f"{title_part} {body_part}", drop_stopwords=True)
        doc_tokens_list.append(toks)
        for uniq_t in set(toks):
            df_counts[uniq_t] += 1

    n_docs = len(documents)
    avgdl = sum(len(toks) for toks in doc_tokens_list) / max(1, n_docs)
    if avgdl <= 0:
        return []

    unique_q_terms = list(dict.fromkeys(q_terms))
    scored: List[tuple[float, int, Dict[str, Any]]] = []
    for doc, toks in zip(documents, doc_tokens_list):
        if not toks:
            continue
        tf_map = Counter(toks)
        dl = len(toks)
        score = 0.0
        for qt in unique_q_terms:
            tf = tf_map.get(qt, 0)
            if tf <= 0:
                continue
            df = df_counts.get(qt, 0)
            idf = math.log(1.0 + (n_docs - df + 0.5) / (df + 0.5))
            denom = tf + k1 * (1.0 - b + b * (dl / avgdl))
            term_boost = (
                1.8
                if ("_" in qt or "-" in qt or (any(c.isdigit() for c in qt) and any(c.isalpha() for c in qt)))
                else 1.0
            )
            score += term_boost * idf * ((tf * (k1 + 1.0)) / denom)

        if score > 0.0:
            cid = int(doc.get("id") or doc.get("chunk_id") or 0)
            enriched = dict(doc)
            enriched["lexical_bm25"] = round(score, 4)
            scored.append((score, cid, enriched))

    scored.sort(key=lambda item: (-item[0], item[1]))
    return [item[2] for item in scored[:top_k]]


def _fuse_rrf(
    vector_rows: List[Dict[str, Any]],
    fts_rows: List[Dict[str, Any]],
    top_k: int,
    boost_session_id: Optional[int] = None,
    boost_course_id: Optional[int] = None,
    linked_course_ids: Optional[Sequence[int]] = None,
) -> List[Dict[str, Any]]:
    """Trộn kết quả từ Vector Search và Full-Text Search bằng công thức Reciprocal Rank Fusion (RRF).

    Mục tiêu:
        Hợp nhất 2 bảng xếp hạng có thang điểm khác bản chất (Cosine ∈ [-1, 1] vs `ts_rank_cd` không cố định biên)
        thành một điểm duy nhất `RRF(d) = 1/(60 + rank_vec) + 1/(60 + rank_fts)`, đồng thời ưu tiên phân tầng:
        - Khi hỏi liên môn sang khóa khác đã sở hữu (`linked_course_ids`): cộng ưu tiên `+0.016` cho học liệu khóa đích.
        - Khi hỏi trong phạm vi buổi hiện tại: ưu tiên mạnh đúng buổi video đang mở (`+0.018`) > cùng khóa học (`+0.005`).
    """
    by_id: Dict[int, Dict[str, Any]] = {}
    scores: Dict[int, float] = {}
    linked_set = {int(x) for x in (linked_course_ids or []) if int(x) > 0}

    # Bước 1: Cộng điểm nghịch đảo thứ hạng cho các ứng viên đến từ kênh tìm kiếm Vector HNSW.
    for rank, row in enumerate(vector_rows):
        cid = int(row["id"])
        by_id[cid] = row
        scores[cid] = scores.get(cid, 0.0) + 1.0 / (RRF_K + rank + 1)

    # Bước 2: Cộng dồn điểm nghịch đảo thứ hạng cho các ứng viên đến từ kênh tìm kiếm Từ khóa (tsvector FTS).
    for rank, row in enumerate(fts_rows):
        cid = int(row["id"])
        if cid not in by_id:
            by_id[cid] = row
        scores[cid] = scores.get(cid, 0.0) + 1.0 / (RRF_K + rank + 1)

    # Bước 3: Áp dụng ưu tiên phân tầng theo ngữ cảnh trang đang đứng hoặc câu hỏi liên môn đã sở hữu.
    if linked_set:
        for cid, row in by_id.items():
            if int(row.get("course_id") or 0) in linked_set:
                scores[cid] = scores.get(cid, 0.0) + 0.016
    else:
        if boost_course_id is not None:
            for cid, row in by_id.items():
                if row.get("course_id") == boost_course_id:
                    scores[cid] = scores.get(cid, 0.0) + 0.005

        if boost_session_id is not None:
            for cid, row in by_id.items():
                if row.get("session_id") == boost_session_id:
                    scores[cid] = scores.get(cid, 0.0) + 0.018

    # Bước 4: Sắp xếp giảm dần theo `rrf_score` (phá hòa tất định theo `cid` tăng dần) và cắt lấy `top_k`.
    ranked_ids = sorted(scores.keys(), key=lambda cid: (-scores[cid], cid))[:top_k]
    result: List[Dict[str, Any]] = []
    for cid in ranked_ids:
        item = dict(by_id[cid])
        item["rrf_score"] = scores[cid]
        result.append(item)
    return result


async def retrieve_public_advisor_context(
    question: str, top_k: int = 4, retrieval_mode: str = "hybrid"
) -> Dict[str, Any]:
    """Truy xuất ngữ cảnh lai (Hybrid RRF + danh mục khóa học công khai) cho trợ lý tư vấn AI Advisor.

    Mục tiêu:
        Tìm top ứng viên tri thức từ bảng `knowledge_chunks` với ràng buộc cứng `visibility = 'PUBLIC'`
        kết hợp dữ liệu thực thời về các khóa học/đợt tuyển sinh đang mở (`courses` LEFT JOIN `cohorts`)
        để AI tư vấn chính xác học phí, lịch khai giảng và lộ trình.
    Liên kết luồng (Cross-layer):
        - Được gọi bởi node `retrieve_node` trong `src/rag/agent_graph.py` khi `scope == "ADVISOR"`.
        - Truy vấn bảng `knowledge_chunks`, `courses`, `cohorts` trong PostgreSQL thông qua `get_db_pool()`.
    Đầu vào / Đầu ra:
        - Input: `question` (câu hỏi người dùng hoặc câu hỏi đã được viết lại bởi CRAG), `top_k` (số ứng viên cần lấy).
        - Output: Dict `{"chunks": [...], "catalog": [...]}`.
    """
    # Hybrid RRF retrieval (HNSW cosine index `<=>` + GIN `search_tsv` full-text index)
    # strictly restricted to `visibility = 'PUBLIC'` chunks.
    # Notice `ORDER BY kc.embedding <=> $1::vector ASC` is unwrapped so PostgreSQL uses `idx_chunks_embedding_hnsw`.
    # Bước 1: Đồng bộ không gian vector Neural cho DB (1 lần/tiến trình) và mã hóa câu hỏi thành vector 1024 chiều.
    pool = await get_db_pool()
    await ensure_db_knowledge_chunks_neural_synced(pool)
    query_vec = await embed_query_1024(question)
    vec_literal = format_pgvector_literal(query_vec)

    async with pool.acquire() as conn:
        # Bước 2: Kênh Dense Vector Search — giữ nguyên `ORDER BY kc.embedding <=> $1::vector ASC` (không bọc biểu thức)
        # để PostgreSQL Query Planner kích hoạt chỉ mục HNSW (`idx_chunks_embedding_hnsw`) chạy trong vài mili-giây.
        vec_rows = await conn.fetch(
            """
            SELECT
                kc.id,
                kc.source_type,
                kc.course_id,
                kc.content,
                1 - (kc.embedding <=> $1::vector) AS similarity
            FROM knowledge_chunks kc
            WHERE kc.visibility = 'PUBLIC'
              AND kc.embedding IS NOT NULL
            ORDER BY kc.embedding <=> $1::vector ASC
            LIMIT 12
            """,
            vec_literal,
        )

        # Bước 3: Kênh Sparse Full-Text Search — biên dịch câu hỏi qua `build_vietnamese_tsquery_or`
        # để loại bỏ từ đệm giao tiếp tiếng Việt (tránh lỗi nối `AND` toàn câu trả về 0 dòng của `websearch_to_tsquery`).
        tsq_or = build_vietnamese_tsquery_or(question)
        fts_rows = (
            await conn.fetch(
                """
                SELECT
                    kc.id,
                    kc.source_type,
                    kc.course_id,
                    kc.content,
                    ts_rank_cd(kc.search_tsv, to_tsquery('simple', $1)) AS similarity
                FROM knowledge_chunks kc
                WHERE kc.visibility = 'PUBLIC'
                  AND kc.search_tsv @@ to_tsquery('simple', $1)
                ORDER BY ts_rank_cd(kc.search_tsv, to_tsquery('simple', $1)) DESC
                LIMIT 12
                """,
                tsq_or,
            )
            if tsq_or
            else []
        )

        # Bước 4: Nạp danh mục khóa học đã xuất bản kèm đợt học đang mở (`OPENING`/`ONGOING`) để chống sai lệch học phí/lịch.
        course_rows = await conn.fetch(
            """
            SELECT
                c.id,
                c.slug,
                c.title,
                c.short_description,
                c.difficulty_level,
                ch.id AS cohort_id,
                ch.code AS cohort_code,
                ch.name AS cohort_name,
                ch.status AS cohort_status,
                ch.tuition_vnd,
                ch.start_date,
                ch.end_date
            FROM courses c
            LEFT JOIN cohorts ch ON ch.course_id = c.id AND ch.status IN ('OPENING', 'ONGOING')
            WHERE c.status = 'PUBLISHED'
            ORDER BY c.id ASC, ch.start_date ASC
            """
        )

    # Bước 5: Trộn 2 danh sách bằng RRF (`k=60`) hoặc giữ thuần Dense Vector nếu `retrieval_mode == 'vector_only'`.
    if retrieval_mode == "vector_only":
        fused = [dict(r, rrf_score=float(r.get("similarity") or 0.0)) for r in vec_rows[:top_k]]
    else:
        fused = _fuse_rrf([dict(r) for r in vec_rows], [dict(r) for r in fts_rows], top_k)

    chunks = [
        {
            "chunkId": int(row["id"]),
            "sourceType": str(row["source_type"]),
            "courseId": int(row["course_id"]) if row["course_id"] is not None else None,
            "content": str(row["content"]),
            "similarity": float(row.get("similarity") or 0.0),
            "rrfScore": float(row.get("rrf_score") or 0.0),
            "snippet": str(row["content"])[:160],
        }
        for row in fused
    ]

    catalog_items = [
        {
            "courseId": int(r["id"]),
            "slug": str(r["slug"]),
            "title": str(r["title"]),
            "shortDescription": str(r["short_description"]),
            "difficultyLevel": int(r["difficulty_level"]),
            "cohortId": int(r["cohort_id"]) if r["cohort_id"] is not None else None,
            "cohortCode": str(r["cohort_code"] or ""),
            "cohortName": str(r["cohort_name"] or ""),
            "cohortStatus": str(r["cohort_status"] or ""),
            "tuitionVnd": int(r["tuition_vnd"]) if r["tuition_vnd"] is not None else None,
            "startDate": str(r["start_date"] or ""),
        }
        for r in course_rows
    ]

    return {
        "chunks": chunks,
        "catalog": catalog_items,
    }


async def retrieve_course_scoped_tutor_context(
    cohort_id: int,
    session_id: int,
    question: str,
    current_video_sec: int = 0,
    top_k: int = 4,
    retrieval_mode: str = "hybrid",
    account_id: Optional[int] = None,
    enrolled_course_ids: Optional[Sequence[int]] = None,
    expand_owned_course_ids: Optional[Sequence[int]] = None,
) -> Optional[Dict[str, Any]]:
    """Truy xuất ngữ cảnh bài giảng theo kiến trúc Context-First + Entitlement-Aware RBAC cho AI Session Tutor.

    Mục tiêu:
        - Mặc định khóa chặt truy xuất trong `course_id` & `cohort_id` hiện tại để tránh nhiễm chéo không gian Vector.
        - Khi học viên đã mua nhiều khóa học (`ownedCourseIds`) và đặt câu hỏi liên hệ kiến thức sang khóa khác đã sở hữu
          (`expand_owned_course_ids`), mở rộng truy xuất an toàn sang đúng các khóa đã mua đó kèm trọng số ưu tiên khóa hiện tại.
        - Đồng thời nạp hồ sơ năng lực cấu trúc (`student_skill_states` + `user_profiles.career_goal`) nếu truyền `account_id`.
    """
    pool = await get_db_pool()
    await ensure_db_knowledge_chunks_neural_synced(pool)
    query_vec = await embed_query_1024(question)
    vec_literal = format_pgvector_literal(query_vec)

    db_enrolled_course_ids: List[int] = []
    db_learner_profile: Dict[str, Any] = {}

    async with pool.acquire() as conn:
        # Bước 2: Xác thực sự tồn tại của buổi học (`session_id`) và lấy siêu dữ liệu khóa học/đợt học tương ứng.
        session_row = await conn.fetchrow(
            """
            SELECT
                s.id AS session_id,
                s.session_order,
                s.title AS session_title,
                s.description_md AS session_description,
                s.ai_summary_md,
                ch.id AS cohort_id,
                ch.code AS cohort_code,
                ch.tech_stack_notes,
                c.id AS course_id,
                c.slug AS course_slug,
                c.title AS course_title,
                c.short_description AS course_short_description,
                c.syllabus_template
            FROM class_sessions s
            INNER JOIN cohorts ch ON ch.id = s.cohort_id
            INNER JOIN courses c ON c.id = ch.course_id
            WHERE s.id = $1 AND ($2::bigint IS NULL OR ch.id = $2)
            LIMIT 1
            """,
            session_id,
            cohort_id if cohort_id > 0 else None,
        )

        if not session_row:
            return None

        course_id = int(session_row["course_id"])
        resolved_cohort_id = int(session_row["cohort_id"])

        # Bước 2B: Nếu có `account_id`, đọc danh sách khóa học đã mua thật + điểm kỹ năng Elo-IRT từ PostgreSQL.
        if account_id is not None and int(account_id) > 0:
            enr_rows = await conn.fetch(
                """
                SELECT DISTINCT ch.course_id, c.title AS course_title
                FROM enrollments e
                INNER JOIN cohorts ch ON ch.id = e.cohort_id
                INNER JOIN courses c ON c.id = ch.course_id
                WHERE e.account_id = $1 AND e.status IN ('ACTIVE', 'COMPLETED')
                """,
                int(account_id),
            )
            db_enrolled_course_ids = [int(r["course_id"]) for r in enr_rows]

            prof_row = await conn.fetchrow(
                """
                SELECT full_name, career_goal
                FROM user_profiles
                WHERE account_id = $1
                LIMIT 1
                """,
                int(account_id),
            )
            mastery_rows = await conn.fetch(
                """
                SELECT sk.code, sk.name, sss.mastery_score
                FROM student_skill_states sss
                INNER JOIN skills sk ON sk.id = sss.skill_id
                WHERE sss.account_id = $1
                ORDER BY sss.updated_at DESC
                LIMIT 8
                """,
                int(account_id),
            )
            db_learner_profile = {
                "fullName": str(prof_row["full_name"] or "") if prof_row else "",
                "careerGoal": str(prof_row["career_goal"] or "") if prof_row else "",
                "enrolledCourseTitles": [str(r["course_title"]) for r in enr_rows],
                "skillMastery": [
                    {
                        "code": str(r["code"]),
                        "name": str(r["name"]),
                        "score": round(
                            float(r["mastery_score"]) * 100.0
                            if float(r["mastery_score"]) <= 1.0
                            else float(r["mastery_score"])
                        ),
                    }
                    for r in mastery_rows
                ],
            }

        owned_set = {course_id}
        for cid_raw in (enrolled_course_ids or []):
            if int(cid_raw) > 0:
                owned_set.add(int(cid_raw))
        for cid_db in db_enrolled_course_ids:
            if cid_db > 0:
                owned_set.add(cid_db)
        owned_course_ids = sorted(owned_set)

        # Chỉ mở rộng sang khóa học khác khi khóa đó ĐÃ SỞ HỮU (`in owned_set`) VÀ câu hỏi thực sự đề cập tới nó
        search_course_set = {course_id}
        for extra_cid in (expand_owned_course_ids or []):
            if int(extra_cid) in owned_set:
                search_course_set.add(int(extra_cid))
        search_course_ids = sorted(search_course_set)

        # Bước 3: Lấy bảng kỹ năng mục tiêu của khóa học và danh sách khóa học khác.
        skill_rows = await conn.fetch(
            """
            SELECT sk.code, sk.name, sk.description, cs.skill_role
            FROM course_skills cs
            INNER JOIN skills sk ON sk.id = cs.skill_id
            WHERE cs.course_id = $1
            """,
            course_id,
        )

        other_courses_rows = await conn.fetch(
            """
            SELECT c.id, c.title, c.short_description
            FROM courses c
            WHERE c.id != $1
            """,
            course_id,
        )

        # Bước 4: Kênh Vector Search HNSW có khóa chặt phạm vi RBAC (`visibility='ENROLLED_ONLY'`, `search_course_ids`).
        vec_rows = await conn.fetch(
            """
            SELECT
                kc.id,
                kc.course_id,
                kc.session_id,
                kc.attachment_id,
                sa.file_name AS attachment_file_name,
                kc.source_type,
                kc.start_sec,
                kc.end_sec,
                kc.page_number,
                kc.content,
                1 - (kc.embedding <=> $3::vector) AS vector_similarity
            FROM knowledge_chunks kc
            LEFT JOIN session_attachments sa ON sa.id = kc.attachment_id
            WHERE kc.visibility = 'ENROLLED_ONLY'
              AND kc.course_id = ANY($1::bigint[])
              AND (kc.course_id != $4 OR kc.cohort_id = $2 OR kc.cohort_id IS NULL)
              AND kc.embedding IS NOT NULL
            ORDER BY kc.embedding <=> $3::vector ASC
            LIMIT 12
            """,
            search_course_ids,
            resolved_cohort_id,
            vec_literal,
            course_id,
        )

        # Bước 5: Kênh Full-Text Search (tsvector GIN) với truy vấn đã lọc từ đệm tiếng Việt.
        tsq_or = build_vietnamese_tsquery_or(question)
        fts_rows = (
            await conn.fetch(
                """
                SELECT
                    kc.id,
                    kc.course_id,
                    kc.session_id,
                    kc.attachment_id,
                    sa.file_name AS attachment_file_name,
                    kc.source_type,
                    kc.start_sec,
                    kc.end_sec,
                    kc.page_number,
                    kc.content,
                    ts_rank_cd(kc.search_tsv, to_tsquery('simple', $3)) AS vector_similarity
                FROM knowledge_chunks kc
                LEFT JOIN session_attachments sa ON sa.id = kc.attachment_id
                WHERE kc.visibility = 'ENROLLED_ONLY'
                  AND kc.course_id = ANY($1::bigint[])
                  AND (kc.course_id != $4 OR kc.cohort_id = $2 OR kc.cohort_id IS NULL)
                  AND kc.search_tsv @@ to_tsquery('simple', $3)
                ORDER BY ts_rank_cd(kc.search_tsv, to_tsquery('simple', $3)) DESC
                LIMIT 12
                """,
                search_course_ids,
                resolved_cohort_id,
                tsq_or,
                course_id,
            )
            if tsq_or
            else []
        )

    # Bước 6: Hợp nhất kết quả bằng RRF kèm ưu tiên phân tầng (Buổi hiện tại > Khóa hiện tại, hoặc ưu tiên Khóa liên môn đã mua).
    active_linked_others = [
        int(x) for x in (expand_owned_course_ids or []) if int(x) in owned_set and int(x) != course_id
    ]
    if retrieval_mode == "vector_only":
        fused = [dict(r, rrf_score=float(r.get("vector_similarity") or 0.0)) for r in vec_rows[:top_k]]
    else:
        fused = _fuse_rrf(
            [dict(r) for r in vec_rows],
            [dict(r) for r in fts_rows],
            top_k,
            boost_session_id=session_id,
            boost_course_id=course_id,
            linked_course_ids=active_linked_others,
        )

    return {
        "courseId": course_id,
        "courseSlug": str(session_row["course_slug"]),
        "courseTitle": str(session_row["course_title"]),
        "courseShortDescription": str(session_row["course_short_description"]),
        "cohortId": resolved_cohort_id,
        "cohortCode": str(session_row["cohort_code"]),
        "techStackNotes": str(session_row["tech_stack_notes"] or ""),
        "sessionId": int(session_row["session_id"]),
        "sessionOrder": int(session_row["session_order"]),
        "sessionTitle": str(session_row["session_title"]),
        "sessionDescription": str(session_row["session_description"] or ""),
        "sessionSummary": str(session_row["ai_summary_md"] or ""),
        "ownedCourseIds": owned_course_ids,
        "dbLearnerProfile": db_learner_profile,
        "skills": [
            {
                "code": str(r["code"]),
                "name": str(r["name"]),
                "description": str(r["description"] or ""),
                "role": str(r["skill_role"]),
            }
            for r in skill_rows
        ],
        "otherCourses": [
            {
                "id": int(r["id"]),
                "title": str(r["title"]),
                "shortDescription": str(r["short_description"]),
            }
            for r in other_courses_rows
        ],
        "chunks": [
            {
                "chunkId": int(r["id"]),
                "courseId": int(r["course_id"]) if r.get("course_id") is not None else course_id,
                "sessionId": int(r["session_id"]) if r["session_id"] is not None else None,
                "attachmentId": int(r["attachment_id"]) if r.get("attachment_id") is not None else None,
                "attachmentFileName": str(r["attachment_file_name"]) if r.get("attachment_file_name") else None,
                "sourceType": str(r["source_type"]),
                "startSec": int(r["start_sec"]) if r["start_sec"] is not None else None,
                "endSec": int(r["end_sec"]) if r["end_sec"] is not None else None,
                "pageNumber": int(r["page_number"]) if r["page_number"] is not None else None,
                "content": str(r["content"]),
                "similarity": float(r.get("vector_similarity") or 0.0),
                "rrfScore": float(r.get("rrf_score") or 0.0),
                "snippet": str(r["content"])[:180],
            }
            for r in fused
        ],
    }

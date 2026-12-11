"""Động cơ Khuyến nghị Khóa học Cá nhân hóa Lai 4 Thành phần (`src/recommendation/engine.py`).

Kiến trúc học thuật phục vụ Khóa luận (Mục 3.1 & Mục 3.3):
- Trích xuất **Vector Đặc trưng Người học** (`1024-dim` Multilingual Neural ONNX Bi-Encoder) từ mục tiêu nghề nghiệp,
  tiểu sử, dữ liệu CV đã bóc tách, điểm thông thạo kỹ năng (`student_skill_states`) và chuỗi tương tác gần đây.
- Trích xuất **Vector Đặc trưng Khóa học** (`1024-dim`) kết hợp đồ thị kỹ năng đầu vào (`PREREQUISITE`),
  kỹ năng đầu ra (`LEARNING_OUTCOME`) và độ khó (`1..5`).
- Hỗ trợ 3 chế độ xếp hạng tường minh phục vụ cả Production (`v2`) lẫn Thực nghiệm Đối chứng (`v0 -> v1 -> v2`):
  + `v0` (Popularity + Lexical Overlap Baseline): Khớp từ khóa bề mặt + độ phổ biến khóa học.
  + `v1` (Pure Semantic Bi-Encoder): Chỉ dùng độ tương đồng Cosine trong không gian Neural Embedding 1024 chiều.
  + `v2` (Hybrid Multi-Signal Personalized): Kết hợp 4 tín hiệu chuẩn hóa `[0, 1]`:
      S(u, c) = w_sem * Sim_sem(u, c)
              + w_gap * SkillGap(u, c)
              + w_pre * PrereqFit(u, c)
              + w_beh * BehaviorPop(u, c)
    kèm cơ chế tự điều chỉnh trọng số Cold-Start (khi hồ sơ rỗng nhưng có lịch sử tìm kiếm/xem khóa học)
    và sinh lời giải thích cá nhân hóa (Explainable AI Recommendation).
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Literal, Optional, Sequence, Set, Tuple
from pydantic import BaseModel, Field

from ..rag.embedder import compute_semantic_embedding_1024, get_active_embedding_model_name

RecommendationMode = Literal["v0", "v1", "v2"]


class CourseSkillSpec(BaseModel):
    code: str = ""
    name: str = ""
    role: Literal["PREREQUISITE", "LEARNING_OUTCOME"] = "LEARNING_OUTCOME"
    weight: float = 1.0


class RecommendedCohortBrief(BaseModel):
    id: str
    code: str
    name: str = ""
    startDate: str = ""
    tuitionVnd: int = 0
    scheduleLabel: str = ""
    remainingSeats: int = 35


class CourseCandidate(BaseModel):
    id: int
    slug: str
    title: str
    categoryName: str = ""
    shortDescription: str = ""
    descriptionMd: str = ""
    thumbnailUrl: Optional[str] = None
    difficultyLevel: int = 2
    syllabusTopics: List[str] = Field(default_factory=list)
    skills: List[CourseSkillSpec] = Field(default_factory=list)
    enrolledStudentsCount: int = 0
    ratingAvg: float = 4.8
    reviewCount: int = 0
    embedding1024: Optional[List[float]] = None
    openingCohort: Optional[RecommendedCohortBrief] = None


class InteractionEventInput(BaseModel):
    interactionType: str
    courseId: Optional[int] = None
    queryText: Optional[str] = None
    weight: float = 1.0
    ageHours: float = 0.0


class LearnerProfileInput(BaseModel):
    accountId: Optional[int] = None
    fullName: str = ""
    careerGoal: str = ""
    bio: str = ""
    cvHeadline: str = ""
    cvObjective: str = ""
    cvSkills: List[str] = Field(default_factory=list)
    cvProjectsText: str = ""
    skillMasteryByCode: Dict[str, float] = Field(default_factory=dict)
    enrolledCourseIds: List[int] = Field(default_factory=list)
    completedCourseIds: List[int] = Field(default_factory=list)
    interactions: List[InteractionEventInput] = Field(default_factory=list)
    goalEmbedding1024: Optional[List[float]] = None


_BEGINNER_MARKERS = (
    "trái ngành",
    "chưa biết lập trình",
    "chưa biết code",
    "mới bắt đầu",
    "từ con số 0",
    "mất gốc",
    "nhập môn",
    "chưa có nền tảng",
    "chưa từng lập trình",
    "sinh viên năm nhất",
    "người mới",
)

_NEGATION_PATTERNS = (
    r"(?:chưa\s+biết|không\s+biết|chưa\s+học|chưa\s+vững|chưa\s+có\s+kinh\s+nghiệm|yếu|mất\s+gốc)[^.,;\n]{0,45}",
)

_CANONICAL_SKILL_ALIASES: Dict[str, Tuple[str, ...]] = {
    "python": ("python", "python 3", "asyncio", "pytest", "oop python", "generator"),
    "sql": ("sql", "postgresql", "postgres", "window function", "cte", "truy vấn sql", "database"),
    "web_basics": ("javascript", "typescript", "nodejs", "node.js", "express", "fastapi", "rest api", "restful api", "git"),
    "linux_net": ("linux", "bash shell", "tcp/ip", "dns", "ssh", "hệ điều hành linux", "mạng máy tính"),
    "rag": ("rag", "hybrid rag", "pgvector", "vector search", "embedding", "semantic search", "rerank", "rrf", "bm25"),
    "llm_agents": ("llm", "agent", "langgraph", "react agent", "function calling", "prompt engineering", "llmops", "chatbot ai", "ai engineer", "kỹ sư ai", "multi-agent"),
    "backend_arch": ("backend_arch", "redis_acid", "backend-architecture", "clean architecture", "clean layered", "distributed", "hệ thống phân tán", "microservices", "acid", "select for update", "idempotent", "redis", "bullmq", "idor", "presigned url", "explain analyze", "kiến trúc backend", "senior backend", "backend engineer", "backend chuyên sâu", "race condition", "zod", "saga", "outbox", "redlock"),
    "data_eng": ("kafka_spark", "lakehouse_dbt", "kafka", "spark", "pyspark", "lakehouse", "parquet", "dbt", "medallion", "streaming", "data engineer", "kỹ sư dữ liệu", "data pipeline", "etl", "star schema"),
    "ml_tabular": ("ml_tabular", "lightgbm", "xgboost", "scikit-learn", "treeshap", "shap", "machine learning", "học máy", "dự báo", "tabular", "feature engineering", "mlops", "mlflow", "data drift", "feature store"),
    "computer_vision": ("computer_vision", "computer vision", "thị giác máy tính", "opencv", "yolo", "yolov8", "yolo11", "nhận diện khuôn mặt", "arcface", "mediapipe", "xử lý ảnh", "bytetrack", "anti-spoofing", "multi-object tracking"),
    "devops_cloud": ("devops_cloud", "kubernetes", "k8s", "terraform", "ci/cd", "github actions", "aws", "cloud", "devops", "prometheus", "grafana", "helm", "argocd", "docker đa tầng", "docker production"),
    "cybersec": ("cybersec", "an toàn thông tin", "bảo mật ứng dụng", "devsecops", "owasp", "pentest", "zero trust", "oauth2", "oauth 2", "oidc", "argon2", "waf", "soc"),
    "frontend_ui": ("frontend_ui", "react", "next.js", "nextjs", "tailwind", "frontend", "design system", "state management", "zustand", "core web vitals", "turborepo"),
    "qa_automation": ("qa_automation", "playwright", "selenium", "cypress", "kiểm thử tự động", "automation test", "qa engineer", "k6", "contract testing", "chaos engineering"),
    "golang_sys": ("golang_sys", "golang", "go concurrency", "grpc", "protobuf", "high throughput", "goroutine", "goroutines"),
    "bi_analytics": ("bi_analytics", "powerbi", "power bi", "tableau", "dax", "bi analyst", "phân tích kinh doanh", "cohort", "a/b testing", "dashboard"),
}


def _normalize_vi(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").lower().strip())


def _strip_negated_clauses(text: str) -> str:
    cleaned = _normalize_vi(text)
    for pat in _NEGATION_PATTERNS:
        cleaned = re.sub(pat, " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _tokenize_keywords(text: str) -> Set[str]:
    norm = _normalize_vi(text)
    tokens = re.findall(r"[\w+#.-]{2,}", norm)
    stop = {
        "và", "của", "cho", "các", "trong", "với", "để", "học", "khóa", "mình",
        "em", "tôi", "muốn", "làm", "trở", "thành", "theo", "tại", "nào", "như",
    }
    return {t for t in tokens if t not in stop and len(t) >= 2}


def _cosine_1024(a: Sequence[float], b: Sequence[float]) -> float:
    if not a or not b:
        return 0.0
    n = min(len(a), len(b))
    dot = 0.0
    na = 0.0
    nb = 0.0
    for i in range(n):
        va = float(a[i])
        vb = float(b[i])
        dot += va * vb
        na += va * va
        nb += vb * vb
    denom = math.sqrt(na) * math.sqrt(nb)
    if denom <= 1e-12:
        return 0.0
    return max(-1.0, min(1.0, dot / denom))


def _map_text_to_canonical_domains(text: str) -> Set[str]:
    norm = _normalize_vi(text)
    matched: Set[str] = set()
    for domain, aliases in _CANONICAL_SKILL_ALIASES.items():
        for alias in aliases:
            if alias in norm:
                matched.add(domain)
                break
    return matched


def _analyze_learner_competency(
    learner: LearnerProfileInput,
    all_courses: Sequence[CourseCandidate],
) -> Tuple[bool, Dict[str, float], Set[str]]:
    """Phân tích trình độ nền tảng (`is_beginner`), điểm thông thạo chuẩn hóa `[0..1]` theo miền kỹ năng,
    và tập miền mục tiêu nghề nghiệp (`target_domains`) của người học.
    """
    raw_profile_blob = " ".join(
        [learner.careerGoal, learner.bio, learner.cvHeadline, learner.cvObjective]
    )
    norm_blob = _normalize_vi(raw_profile_blob)
    explicit_beginner = any(marker in norm_blob for marker in _BEGINNER_MARKERS)

    # Trích xuất kỹ năng người học ĐÃ CÓ (loại trừ mệnh đề phủ định "chưa biết Python...")
    positive_bio_cv = " ".join(
        [
            _strip_negated_clauses(learner.bio),
            _strip_negated_clauses(learner.cvHeadline),
            " ".join(learner.cvSkills),
            learner.cvProjectsText,
        ]
    )
    domain_mastery: Dict[str, float] = {}

    # 1. Từ kỹ năng trong CV & kinh nghiệm tự khai tích cực
    for domain in _map_text_to_canonical_domains(positive_bio_cv):
        if not explicit_beginner:
            domain_mastery[domain] = max(domain_mastery.get(domain, 0.0), 0.75)

    # 2. Từ điểm bài kiểm tra thực tế `student_skill_states` (0..100 -> 0..1)
    for raw_key, raw_score in learner.skillMasteryByCode.items():
        norm_score = max(0.0, min(1.0, float(raw_score) / 100.0))
        domain_hits = _map_text_to_canonical_domains(raw_key)
        for d in domain_hits:
            domain_mastery[d] = max(domain_mastery.get(d, 0.0), norm_score)
        domain_mastery[_normalize_vi(raw_key)] = max(
            domain_mastery.get(_normalize_vi(raw_key), 0.0), norm_score
        )

    # 3. Từ các khóa học đã hoàn thành (`completedCourseIds`)
    completed_set = set(learner.completedCourseIds)
    for c in all_courses:
        if c.id in completed_set:
            c_domains = _map_text_to_canonical_domains(
                f"{c.title} {c.slug} " + " ".join(s.name for s in c.skills)
            )
            for d in c_domains:
                domain_mastery[d] = max(domain_mastery.get(d, 0.0), 0.85)

    python_mastery = domain_mastery.get("python", 0.0)
    sql_mastery = domain_mastery.get("sql", 0.0)
    backend_mastery = max(
        domain_mastery.get("web_basics", 0.0),
        domain_mastery.get("backend_arch", 0.0),
    )
    has_coding_foundation = (
        python_mastery >= 0.60
        or (python_mastery >= 0.45 and sql_mastery >= 0.45)
        or backend_mastery >= 0.65
    )

    is_beginner = explicit_beginner or (
        not has_coding_foundation
        and len(learner.cvSkills) == 0
        and len(learner.completedCourseIds) == 0
        and max(domain_mastery.values(), default=0.0) < 0.55
        # Nếu câu mục tiêu/bio không nói đã có kinh nghiệm lập trình
        and not any(
            kw in _strip_negated_clauses(norm_blob)
            for kw in (
                "đã biết python",
                "đã học python",
                "vững python",
                "biết sql",
                "data analyst",
                "backend dev",
                "lập trình viên",
                "software engineer",
                "kinh nghiệm",
                "năm làm",
                "biết cơ bản python",
            )
        )
    )

    # Tập miền mục tiêu nghề nghiệp từ careerGoal + cvObjective + tìm kiếm gần đây
    primary_goal = (learner.careerGoal or learner.cvObjective or "").strip()
    recent_query_text = " ".join(
        ev.queryText or ""
        for ev in learner.interactions
        if ev.queryText and ev.ageHours <= 336
    )
    target_domains = _map_text_to_canonical_domains(
        f"{primary_goal} {recent_query_text}"
    )

    return is_beginner, domain_mastery, target_domains


def _build_course_semantic_text(course: CourseCandidate) -> str:
    outcomes = ", ".join(
        s.name or s.code for s in course.skills if s.role == "LEARNING_OUTCOME"
    )
    prereqs = ", ".join(
        s.name or s.code for s in course.skills if s.role == "PREREQUISITE"
    )
    topics = ", ".join(course.syllabusTopics[:6])
    return (
        f"{course.title}. Lĩnh vực: {course.categoryName}. "
        f"Mô tả: {course.shortDescription}. "
        f"Kỹ năng đầu ra: {outcomes}. Kỹ năng nền tảng: {prereqs}. "
        f"Nội dung chính: {topics}."
    )


def _is_foundational_course(course: CourseCandidate) -> bool:
    if any(s.role == "PREREQUISITE" for s in course.skills):
        return False
    slug_title = _normalize_vi(f"{course.slug} {course.title} {course.categoryName}")
    if "chuyên sâu" in slug_title or "hiện đại" in slug_title or "thực chiến: rag" in slug_title:
        return False
    if course.difficultyLevel <= 1:
        return True
    if ("python" in slug_title and "sql" in slug_title) or "nền tảng" in slug_title or "nhập môn" in slug_title:
        return True
    return False


def _compute_course_prereq_domains(course: CourseCandidate) -> Set[str]:
    explicit_prereqs = [s for s in course.skills if s.role == "PREREQUISITE"]
    if explicit_prereqs:
        domains: Set[str] = set()
        for sp in explicit_prereqs:
            domains |= _map_text_to_canonical_domains(f"{sp.code} {sp.name}")
        if domains:
            return domains

    if _is_foundational_course(course):
        return set()

    c_domains = _map_text_to_canonical_domains(f"{course.slug} {course.title}")
    if "rag" in c_domains or "llm_agents" in c_domains or "data_eng" in c_domains:
        return {"python", "sql"}
    if "backend_arch" in c_domains:
        return {"sql"}
    return {"python"}


def _is_matching_beginner_bridge(outcome_domains: Set[str], target_domains: Set[str]) -> bool:
    """Kiểm tra khóa nền tảng Level-1 có cung cấp đúng kỹ năng cầu nối bắt buộc cho miền mục tiêu nâng cao không."""
    if {"python", "sql"} <= outcome_domains:
        return bool(
            target_domains
            & {"rag", "llm_agents", "data_eng", "ml_tabular", "computer_vision", "backend_arch", "python", "sql"}
        )
    if "linux_net" in outcome_domains:
        return bool(target_domains & {"devops_cloud", "linux_net"})
    if "web_basics" in outcome_domains:
        return bool(target_domains & {"frontend_ui", "qa_automation", "cybersec", "golang_sys", "web_basics"})
    if "bi_analytics" in outcome_domains:
        return "bi_analytics" in target_domains
    return False


def _compute_skill_gap_score(
    course: CourseCandidate,
    is_beginner: bool,
    domain_mastery: Dict[str, float],
    target_domains: Set[str],
    max_completed_level: int = 0,
) -> Tuple[float, List[str]]:
    """Đo mức độ khóa học bù đắp đúng các kỹ năng ĐẦU RA (`LEARNING_OUTCOME`) người học đang thiếu."""
    outcome_specs = [s for s in course.skills if s.role == "LEARNING_OUTCOME"] or list(course.skills)
    raw_outcome_domains = _map_text_to_canonical_domains(
        " ".join(f"{s.code} {s.name}" for s in outcome_specs)
    ) or _map_text_to_canonical_domains(f"{course.slug} {course.title}")
    prereq_domains_for_gap = _compute_course_prereq_domains(course)
    pure_outcomes = raw_outcome_domains - prereq_domains_for_gap
    course_domains = pure_outcomes if pure_outcomes else raw_outcome_domains

    # Nếu khóa học ở bậc kiến trúc chuyên sâu (`Level >= 3`) cao hơn bậc tối đa học viên từng hoàn thành,
    # điểm thông thạo bậc thấp chỉ tính tối đa `0.25` đối với chuẩn đầu ra bậc kiến trúc.
    tier_cap = 0.25 if (course.difficultyLevel >= 3 and max_completed_level < course.difficultyLevel) else 1.0

    skills_to_gain: List[str] = []
    for sp in outcome_specs:
        label = (sp.name or sp.code).strip()
        if label and label not in skills_to_gain:
            sp_domains = _map_text_to_canonical_domains(f"{sp.code} {sp.name}")
            current_m = min(
                tier_cap,
                max(
                    [domain_mastery.get(_normalize_vi(sp.code), 0.0)]
                    + [domain_mastery.get(d, 0.0) for d in sp_domains]
                ),
            )
            if current_m < 0.72:
                skills_to_gain.append(label)

    if not course_domains:
        return 0.55, skills_to_gain[:3]

    avg_existing = (
        sum(min(tier_cap, domain_mastery.get(d, 0.0)) for d in course_domains)
        / max(1, len(course_domains))
    )
    unmet_ratio = max(0.0, 1.0 - avg_existing)

    # Khớp mục tiêu theo tỷ lệ F1/Jaccard thay vì nhị phân `> 0` (tránh khóa chỉ khớp 1 nửa kỹ năng hòa điểm khóa khớp 100%)
    inter_cnt = len(course_domains & target_domains)
    foundational = _is_foundational_course(course)
    if inter_cnt > 0 and (not is_beginner or foundational):
        cov_t = inter_cnt / max(1, len(target_domains))
        cov_c = inter_cnt / max(1, len(course_domains))
        overlap_quality = 0.60 * cov_t + 0.40 * cov_c
        if is_beginner and foundational and _is_matching_beginner_bridge(course_domains, target_domains):
            goal_multiplier = max(0.94, overlap_quality)
        else:
            goal_multiplier = 0.52 + 0.48 * overlap_quality
    elif is_beginner and foundational:
        if _is_matching_beginner_bridge(course_domains, target_domains):
            goal_multiplier = 0.96
        elif not target_domains:
            goal_multiplier = 0.88 if ({"python", "sql"} <= course_domains) else 0.55
        else:
            goal_multiplier = 0.30
    elif inter_cnt > 0:
        goal_multiplier = 0.82
    elif not target_domains:
        goal_multiplier = 0.70
    else:
        goal_multiplier = 0.25

    score = max(0.0, min(1.0, unmet_ratio * goal_multiplier))
    return score, skills_to_gain[:4]


def _compute_prereq_readiness_score(
    course: CourseCandidate,
    is_beginner: bool,
    domain_mastery: Dict[str, float],
) -> Tuple[float, bool, str]:
    """Đánh giá độ vừa sức & tiên quyết bậc thang (Zone of Proximal Development)."""
    foundational = _is_foundational_course(course)
    prereq_domains = _compute_course_prereq_domains(course)
    course_domains = _map_text_to_canonical_domains(f"{course.slug} {course.title}")
    avg_course_mastery = (
        sum(domain_mastery.get(d, 0.0) for d in course_domains) / len(course_domains)
        if course_domains
        else 0.0
    )

    if foundational:
        if avg_course_mastery >= 0.72 and not is_beginner:
            return (
                0.18,
                True,
                "Bạn đã nắm vững kiến thức nền tảng của khóa này, nên ưu tiên khóa chuyên sâu tiếp theo.",
            )
        if is_beginner:
            return (
                1.0,
                True,
                "Không yêu cầu nền tảng trước — bước khởi đầu chuẩn xác nhất để xây gốc vững chắc.",
            )
        return (
            0.55,
            True,
            "Phù hợp để hệ thống hóa và củng cố lại tư duy nền tảng thực chiến.",
        )

    # Khóa Trung cấp / Chuyên sâu
    if not prereq_domains:
        prereq_ratio = 0.5 if is_beginner else 0.9
    else:
        prereq_ratio = sum(
            1.0 if domain_mastery.get(d, 0.0) >= 0.55 else (0.4 if domain_mastery.get(d, 0.0) >= 0.30 else 0.0)
            for d in prereq_domains
        ) / len(prereq_domains)

    if is_beginner and prereq_ratio < 0.50:
        return (
            0.12,
            False,
            "Khóa chuyên sâu yêu cầu nền tảng Python/SQL trước — nên học sau khóa nền tảng để không bị ngợp.",
        )

    if prereq_ratio >= 0.80:
        return (
            0.96,
            True,
            "Bạn đã đáp ứng tốt nền tảng tiên quyết để bước thẳng vào lộ trình chuyên sâu này.",
        )

    if course.difficultyLevel >= 3 and prereq_ratio < 0.80:
        return (
            0.34,
            False,
            "Khóa kiến trúc chuyên sâu bậc 3 yêu cầu hoàn thành học phần kỹ nghệ cốt lõi bậc 2 trước.",
        )

    return (
        0.58,
        True,
        "Có thể theo học song song nếu bạn đã quen lập trình cơ bản.",
    )


def _compute_behavior_and_popularity_score(
    course: CourseCandidate,
    learner: LearnerProfileInput,
    max_enrolled_across_catalog: int,
) -> Tuple[float, bool]:
    """Kết hợp tín hiệu hành vi tương tác suy giảm theo thời gian (`exp(-ageHours/72)`) và độ uy tín khóa học."""
    pop_part = 0.5 * (
        min(1.0, course.enrolledStudentsCount / max(10, max_enrolled_across_catalog))
    ) + 0.5 * max(0.0, min(1.0, (course.ratingAvg - 3.5) / 1.5))

    if not learner.interactions:
        return round(pop_part, 4), False

    course_text = _normalize_vi(
        f"{course.title} {course.slug} {course.categoryName} {course.shortDescription} "
        + " ".join(f"{s.code} {s.name}" for s in course.skills)
    )
    course_domains = _map_text_to_canonical_domains(course_text)

    interaction_accum = 0.0
    matched_behavior = False
    for ev in learner.interactions:
        decay = math.exp(-max(0.0, float(ev.ageHours)) / 72.0)
        base_w = max(0.2, min(3.0, float(ev.weight or 1.0))) * decay
        if ev.courseId is not None and int(ev.courseId) == int(course.id):
            interaction_accum += 0.55 * base_w
            matched_behavior = True
        elif ev.queryText:
            q_norm = _normalize_vi(ev.queryText)
            q_domains = _map_text_to_canonical_domains(q_norm)
            if q_domains and (q_domains & course_domains):
                interaction_accum += 0.48 * base_w
                matched_behavior = True
            elif q_norm and any(tok in course_text for tok in _tokenize_keywords(q_norm)):
                interaction_accum += 0.35 * base_w
                matched_behavior = True

    beh_score = 1.0 - math.exp(-interaction_accum)
    if matched_behavior:
        return round(min(1.0, 0.78 * beh_score + 0.22 * pop_part), 4), True
    return round(0.35 * pop_part, 4), False


def _build_explanation_vi(
    course: CourseCandidate,
    learner: LearnerProfileInput,
    stage: str,
    skills_to_gain: List[str],
    prereq_satisfied: bool,
    matched_behavior: bool,
    is_beginner: bool,
) -> str:
    goal_snippet = (learner.careerGoal or learner.cvObjective or "").strip()
    short_goal = goal_snippet[:75] + ("..." if len(goal_snippet) > 75 else "")
    gain_text = ", ".join(skills_to_gain[:3]) if skills_to_gain else course.categoryName

    if stage == "FOUNDATION_START":
        if short_goal:
            return (
                f"Bước khởi đầu vững chắc nhất cho mục tiêu \"{short_goal}\": trang bị trọn bộ nền tảng "
                f"{gain_text} trước khi tiến lên các khóa kiến trúc chuyên sâu."
            )
        return (
            f"Lộ trình nền tảng dễ tiếp cận dành cho người mới bắt đầu, giúp bạn nắm chắc {gain_text} qua bài tập thực chiến."
        )

    if stage == "CAREER_ADVANCEMENT":
        return (
            f"Bạn đã có nền tảng lập trình phù hợp nên có thể tiến thẳng lên khóa chuyên sâu này để làm chủ {gain_text}"
            + (f", bám sát định hướng \"{short_goal}\"." if short_goal else ".")
        )

    if matched_behavior and not short_goal:
        return (
            f"Gợi ý dựa trên các chủ đề bạn vừa tìm kiếm và quan tâm gần đây — tập trung thực hành chuyên sâu {gain_text}."
        )

    if not prereq_satisfied and is_beginner:
        return (
            f"Khóa chuyên sâu giúp đạt {gain_text}, tuy nhiên bạn nên hoàn thành khóa nền tảng Python & SQL trước để theo kịp tiến độ."
        )

    if short_goal:
        return (
            f"Khớp cao với mục tiêu \"{short_goal}\" và trực tiếp bù đắp nhóm kỹ năng trọng tâm: {gain_text}."
        )
    return f"Chương trình thực chiến đánh giá cao tại học viện, giúp bạn bổ sung kỹ năng {gain_text}."


def rank_courses_for_learner(
    learner: LearnerProfileInput,
    courses: Sequence[CourseCandidate],
    top_k: int = 4,
    mode: RecommendationMode = "v2",
    exclude_enrolled: bool = True,
) -> List[Dict[str, Any]]:
    """Xếp hạng và giải thích danh sách khóa học khuyến nghị cá nhân hóa cho người học."""
    excluded_ids = (
        set(learner.enrolledCourseIds) | set(learner.completedCourseIds)
        if exclude_enrolled
        else set()
    )
    candidates = [c for c in courses if c.id not in excluded_ids]
    if not candidates:
        candidates = list(courses)

    max_enrolled = max((c.enrolledStudentsCount for c in courses), default=10)
    is_beginner, domain_mastery, target_domains = _analyze_learner_competency(learner, courses)

    recent_query_text = " ".join(
        ev.queryText.strip()
        for ev in learner.interactions[:8]
        if ev.queryText and ev.queryText.strip()
    )
    intent_parts = [
        p.strip()
        for p in [
            learner.careerGoal or learner.cvObjective,
            learner.cvHeadline if not learner.careerGoal else "",
            _strip_negated_clauses(learner.bio),
            recent_query_text,
        ]
        if p and p.strip()
    ]
    learner_intent_text = ". ".join(intent_parts)
    has_profile_text = bool(
        (learner.careerGoal or "").strip()
        or (learner.cvObjective or "").strip()
        or (learner.cvHeadline or "").strip()
        or learner.cvSkills
    )

    learner_vec: Optional[List[float]] = None
    if mode in ("v1", "v2"):
        if learner_intent_text:
            learner_vec = compute_semantic_embedding_1024(learner_intent_text, is_query=True)
        elif learner.goalEmbedding1024 and len(learner.goalEmbedding1024) == 1024:
            learner_vec = learner.goalEmbedding1024

    learner_kw = _tokenize_keywords(learner_intent_text)

    completed_ids_set = set(learner.completedCourseIds)
    max_completed_level = max(
        (c.difficultyLevel for c in courses if c.id in completed_ids_set),
        default=0,
    )

    scored_items: List[Dict[str, Any]] = []
    for course in candidates:
        course_doc = _build_course_semantic_text(course)
        outcome_specs_c = [s for s in course.skills if s.role == "LEARNING_OUTCOME"] or list(course.skills)
        course_domains = _map_text_to_canonical_domains(
            " ".join(f"{s.code} {s.name}" for s in outcome_specs_c)
        ) or _map_text_to_canonical_domains(course_doc)

        # 1. Lexical overlap (phục vụ V0 baseline)
        course_kw = _tokenize_keywords(course_doc)
        if learner_kw and course_kw:
            lex_overlap = len(learner_kw & course_kw) / max(1.0, math.sqrt(len(learner_kw) * len(course_kw)))
            lex_score = min(1.0, lex_overlap * 2.2)
        else:
            lex_score = 0.25

        # 2. Semantic Bi-Encoder Cosine Similarity (V1 & V2)
        if learner_vec is not None:
            c_vec = (
                course.embedding1024
                if course.embedding1024 and len(course.embedding1024) == 1024
                else compute_semantic_embedding_1024(course_doc, is_query=False)
            )
            raw_cos = _cosine_1024(learner_vec, c_vec)
            # Hiệu chuẩn miền Cosine theo họ mô hình:
            # - E5 (`InfoNCE tau=0.01`) nén cosine vào `[0.68 .. 0.94]`
            # - BGE-M3 phân bố trong `[0.24 .. 0.88]`
            # - MiniLM (`CosineSimilarityLoss`) phân bố trong `[0.08 .. 0.76]`
            active_emb = get_active_embedding_model_name().lower()
            if "e5" in active_emb:
                cos_lo, cos_span = 0.66, 0.28
            elif "bge-m3" in active_emb:
                cos_lo, cos_span = 0.24, 0.64
            else:
                cos_lo, cos_span = 0.08, 0.68
            neural_sim = max(0.05, min(0.99, (raw_cos - cos_lo) / cos_span))
            inter_dom = len(course_domains & target_domains)
            if target_domains and (
                inter_dom > 0
                or (is_beginner and _is_foundational_course(course) and _is_matching_beginner_bridge(course_domains, target_domains))
            ):
                if inter_dom > 0:
                    ov_q = 0.60 * (inter_dom / max(1, len(target_domains))) + 0.40 * (inter_dom / max(1, len(course_domains)))
                    domain_align = max(0.88, ov_q) if (is_beginner and _is_foundational_course(course) and _is_matching_beginner_bridge(course_domains, target_domains)) else (0.55 + 0.45 * ov_q)
                else:
                    domain_align = 0.96
            elif not target_domains:
                domain_align = 0.55
            else:
                domain_align = 0.22
            sem_score = (
                neural_sim
                if mode == "v1"
                else (0.76 * neural_sim + 0.24 * domain_align)
            )
        else:
            sem_score = 0.50

        # 3. Skill-Gap Coverage & Prerequisite Readiness & Behavior/Popularity
        gap_score, skills_to_gain = _compute_skill_gap_score(
            course, is_beginner, domain_mastery, target_domains, max_completed_level=max_completed_level
        )
        prereq_score, prereq_ok, prereq_note = _compute_prereq_readiness_score(
            course, is_beginner, domain_mastery
        )
        beh_score, matched_beh = _compute_behavior_and_popularity_score(
            course, learner, max_enrolled
        )

        if mode == "v0":
            pop_only = 0.6 * min(1.0, course.enrolledStudentsCount / max(10, max_enrolled)) + 0.4 * (
                max(0.0, min(1.0, (course.ratingAvg - 3.5) / 1.5))
            )
            final_score = 0.55 * lex_score + 0.45 * pop_only
        elif mode == "v1":
            final_score = sem_score
        else:
            # Chế độ V2 Hybrid: nếu người học Cold-Start chưa điền hồ sơ nhưng có tương tác tìm kiếm/xem bài,
            # tự động tăng trọng số tín hiệu hành vi để cá nhân hóa tức thời.
            if not has_profile_text and matched_beh:
                w_sem, w_gap, w_pre, w_beh = 0.34, 0.20, 0.14, 0.32
            else:
                w_sem, w_gap, w_pre, w_beh = 0.48, 0.25, 0.19, 0.08
            final_score = (
                w_sem * sem_score
                + w_gap * gap_score
                + w_pre * prereq_score
                + w_beh * beh_score
            )
            # Chốt an toàn sư phạm: nếu người mới hoàn toàn chưa biết code, khóa chuyên sâu thiếu tiên quyết
            # không được vượt mặt khóa nền tảng khởi đầu.
            if is_beginner and not prereq_ok:
                final_score *= 0.68

        final_score = max(0.05, min(0.99, final_score))
        match_pct = int(round(52 + final_score * 46))
        match_pct = max(55, min(98, match_pct))

        if is_beginner and _is_foundational_course(course):
            stage = "FOUNDATION_START"
            stage_badge = "Nền tảng khởi đầu"
        elif not _is_foundational_course(course) and prereq_ok and (
            learner.completedCourseIds or not is_beginner
        ):
            stage = "CAREER_ADVANCEMENT"
            stage_badge = "Bước tiến cấp tiếp theo"
        elif matched_beh and not has_profile_text:
            stage = "TRENDING_EXPLORATION"
            stage_badge = "Khớp mối quan tâm gần đây"
        else:
            stage = "SKILL_GAP_BRIDGE"
            stage_badge = "Bù đắp kỹ năng trọng tâm"

        explanation_vi = _build_explanation_vi(
            course=course,
            learner=learner,
            stage=stage,
            skills_to_gain=skills_to_gain,
            prereq_satisfied=prereq_ok,
            matched_behavior=matched_beh,
            is_beginner=is_beginner,
        )

        scored_items.append(
            {
                "courseId": str(course.id),
                "slug": course.slug,
                "title": course.title,
                "category": course.categoryName,
                "shortDescription": course.shortDescription,
                "thumbnailUrl": course.thumbnailUrl,
                "difficultyLevel": course.difficultyLevel,
                "ratingAvg": course.ratingAvg,
                "reviewCount": course.reviewCount,
                "enrolledStudentsCount": course.enrolledStudentsCount,
                "rawScore": round(final_score, 4),
                "matchScorePct": match_pct,
                "recommendationStage": stage,
                "stageBadgeVi": stage_badge,
                "scoreBreakdown": {
                    "semanticFitPct": int(round(sem_score * 100)),
                    "skillGapPct": int(round(gap_score * 100)),
                    "prerequisiteFitPct": int(round(prereq_score * 100)),
                    "behaviorAffinityPct": int(round(beh_score * 100)),
                },
                "targetSkillsToGain": skills_to_gain,
                "prerequisiteStatus": {
                    "satisfied": prereq_ok,
                    "summaryVi": prereq_note,
                },
                "explanationVi": explanation_vi,
                "recommendedCohort": (
                    course.openingCohort.model_dump() if course.openingCohort else None
                ),
            }
        )

    scored_items.sort(key=lambda item: (item["rawScore"], item["ratingAvg"]), reverse=True)
    return scored_items[: max(1, top_k)]

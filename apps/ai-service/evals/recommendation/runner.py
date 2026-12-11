r"""Bộ chạy Thực nghiệm Đối chứng 3 Thế hệ (`V0 -> V1 -> V2`) cho Hệ thống Khuyến nghị Khóa học (`evals/recommendation/runner.py`).

Chạy độc lập:
    python -m evals.recommendation.runner --variant all
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Any, Dict, List, Sequence

from evals.common_stats import (
    bootstrap_mean_ci,
    format_pvalue,
    mcnemar_pvalue,
    paired_permutation_pvalue,
)
from src.rag.embedder import (
    compute_semantic_embedding_1024,
    embed_texts_neural_1024,
    get_active_embedding_model_name,
)
from src.recommendation.engine import (
    CourseCandidate,
    CourseSkillSpec,
    LearnerProfileInput,
    RecommendationMode,
    rank_courses_for_learner,
)
from .catalog_24_vi import build_expanded_eval_catalog_24
from .metrics import (
    hit_rate_at_1,
    ndcg_at_k,
    precision_at_k,
    recall_at_k,
    reciprocal_rank,
)

SERVICE_ROOT = Path(__file__).resolve().parents[2]
DATASET_PATH = Path(__file__).resolve().parent / "datasets" / "recommendation_golden_vi.jsonl"
EXPANDED_DATASET_PATH = (
    Path(__file__).resolve().parent / "datasets" / "recommendation_expanded_90_vi.jsonl"
)
REPORTS_DIR = SERVICE_ROOT / "evals" / "reports"


def build_canonical_catalog_candidates() -> List[CourseCandidate]:
    """Khởi tạo 4 khóa học chuẩn của 3T Academy đúng với lược đồ PostgreSQL `seed.ts`."""
    raw_courses = [
        CourseCandidate(
            id=4,
            slug="lap-trinh-python-sql-thuc-chien-cho-ky-su-du-lieu-ai",
            title="Lập trình Python & SQL Thực chiến cho Kỹ sư Dữ liệu & AI",
            categoryName="Lập trình Nền tảng",
            shortDescription="Làm chủ tư duy Python 3.12 hiện đại, OOP, pytest, asyncio và truy vấn PostgreSQL nâng cao (CTE, Window Functions, ACID).",
            difficultyLevel=1,
            syllabusTopics=[
                "Tư duy Python Hiện đại, Cấu trúc Dữ liệu & Generator",
                "Thiết kế Lớp dữ liệu OOP, Quản lý Ngoại lệ & pytest",
                "Lập trình Bất đồng bộ (asyncio) & Điều tiết Luồng mạng HTTPX",
                "Thiết kế CSDL Quan hệ & Truy vấn PostgreSQL",
                "SQL Phân tích Nâng cao, CTE & Window Functions",
                "Kết nối Python Bất đồng bộ với PostgreSQL, Connection Pool & ACID",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Lập trình Python 3.12 & Asyncio", role="LEARNING_OUTCOME", weight=1.0),
                CourseSkillSpec(code="SQL", name="PostgreSQL, CTE & Window Functions", role="LEARNING_OUTCOME", weight=1.0),
            ],
            enrolledStudentsCount=42,
            ratingAvg=4.9,
            reviewCount=18,
        ),
        CourseCandidate(
            id=1,
            slug="ky-su-ai-thuc-chien-rag-agents-llmops",
            title="Kỹ sư AI Thực chiến: Hybrid RAG, Multi-Agent & LLMOps",
            categoryName="Trí tuệ nhân tạo & AI",
            shortDescription="Thiết kế cổng LLM Gateway bất đồng bộ, Chunking, HNSW trên pgvector, Hybrid Search BM25 + RRF, ReAct Agent và đánh giá RAGAS.",
            difficultyLevel=2,
            syllabusTopics=[
                "Thiết kế cổng LLM Gateway bất đồng bộ",
                "Chunking chuẩn cấu trúc, HNSW trên pgvector & Bảo mật đa người thuê",
                "Thuật toán Hybrid Search, Dense Vector, BM25 và RRF",
                "Function Calling, Structured Outputs & Điều phối ReAct Agent",
                "LLMOps: Đánh giá RAG với RAGAS, Guardrails & Semantic Cache",
                "Kiến trúc Hệ thống AI End-to-End & Chịu lỗi",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python 3 & Asyncio", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="SQL", name="PostgreSQL cơ bản", role="PREREQUISITE", weight=0.8),
                CourseSkillSpec(code="RAG_VECTOR", name="Hybrid RAG, pgvector HNSW & RRF", role="LEARNING_OUTCOME", weight=1.2),
                CourseSkillSpec(code="AI_AGENTS", name="LLM Agents, Function Calling & LLMOps", role="LEARNING_OUTCOME", weight=1.2),
            ],
            enrolledStudentsCount=58,
            ratingAvg=5.0,
            reviewCount=24,
        ),
        CourseCandidate(
            id=2,
            slug="kien-truc-backend-chuyen-sau-typescript-postgresql-distributed-systems",
            title="Kiến trúc Backend Chuyên sâu & Hệ thống Phân tán Chịu tải cao",
            categoryName="Lập trình Backend & Hệ thống",
            shortDescription="Xây dựng API với Clean Layered Architecture, TypeScript/Zod, tối ưu EXPLAIN ANALYZE, khóa bi quan SELECT FOR UPDATE, Redis Caching & Docker.",
            difficultyLevel=2,
            syllabusTopics=[
                "Clean Layered Architecture & Kiểm tra Dữ liệu với TypeScript / Zod",
                "Tối ưu Truy vấn PostgreSQL với EXPLAIN ANALYZE & Đánh Chỉ mục",
                "Giao dịch ACID, Khóa SELECT FOR UPDATE & Idempotent Payment Webhook",
                "Caching với Redis, Rate Limiting & Hàng đợi Bất đồng bộ",
                "Bảo mật API (JWT, RBAC, Chống IDOR), Presigned URL & Docker Production",
                "Kiểm thử Chịu tải & Ràng buộc Bất biến CSDL",
            ],
            skills=[
                CourseSkillSpec(code="SQL", name="SQL & Cơ sở dữ liệu quan hệ", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="BACKEND_ARCH", name="Clean Architecture, TypeScript & Distributed API", role="LEARNING_OUTCOME", weight=1.2),
                CourseSkillSpec(code="REDIS_ACID", name="PostgreSQL ACID, Redis Caching & Bảo mật RBAC", role="LEARNING_OUTCOME", weight=1.1),
            ],
            enrolledStudentsCount=36,
            ratingAvg=4.8,
            reviewCount=15,
        ),
        CourseCandidate(
            id=3,
            slug="ky-su-du-lieu-hien-dai-streaming-kafka-pyspark-lakehouse",
            title="Kỹ sư Dữ liệu Hiện đại: Streaming Kafka, PySpark & Lakehouse",
            categoryName="Kỹ thuật Dữ liệu",
            shortDescription="Xây dựng Data Lakehouse kiến trúc Medallion, định dạng Apache Parquet, xử lý phân tán PySpark, Kafka Structured Streaming & Star Schema với dbt.",
            difficultyLevel=3,
            syllabusTopics=[
                "Data Lakehouse, Kiến trúc Medallion & Apache Parquet",
                "Thực thi Phân tán & Tối ưu Hiệu năng trên Apache Spark / PySpark",
                "Apache Kafka & Spark Structured Streaming",
                "Analytics Engineering — Star Schema với dbt",
                "Đồng bộ Feature Store & Vector Store từ tầng Gold cho Hệ thống AI",
                "Điều phối Pipeline End-to-End & Giám sát Chất lượng Dữ liệu",
            ],
            skills=[
                CourseSkillSpec(code="PYTHON", name="Python xử lý dữ liệu", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="SQL", name="Truy vấn SQL & CTE", role="PREREQUISITE", weight=1.0),
                CourseSkillSpec(code="KAFKA_SPARK", name="Apache Kafka, PySpark & Streaming Pipeline", role="LEARNING_OUTCOME", weight=1.2),
                CourseSkillSpec(code="LAKEHOUSE_DBT", name="Medallion Lakehouse, Parquet & dbt Star Schema", role="LEARNING_OUTCOME", weight=1.1),
            ],
            enrolledStudentsCount=31,
            ratingAvg=4.9,
            reviewCount=14,
        ),
    ]

    # Mã hóa batch vector ngữ nghĩa 1024 chiều cho 4 khóa học chuẩn
    doc_texts = []
    for course in raw_courses:
        outcomes = ", ".join(s.name for s in course.skills if s.role == "LEARNING_OUTCOME")
        prereqs = ", ".join(s.name for s in course.skills if s.role == "PREREQUISITE")
        doc_texts.append(
            f"{course.title}. Lĩnh vực: {course.categoryName}. "
            f"Mô tả: {course.shortDescription}. Kỹ năng đầu ra: {outcomes}. "
            f"Kỹ năng nền tảng: {prereqs}. Nội dung chính: {', '.join(course.syllabusTopics)}."
        )
    for course, vec in zip(raw_courses, embed_texts_neural_1024(doc_texts, is_query=False)):
        course.embedding1024 = vec

    return raw_courses


def load_golden_cases(path: Path | None = None) -> List[Dict[str, Any]]:
    target = path or (EXPANDED_DATASET_PATH if EXPANDED_DATASET_PATH.exists() else DATASET_PATH)
    rows: List[Dict[str, Any]] = []
    for raw in target.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def evaluate_variant(
    mode: RecommendationMode,
    cases: Sequence[Dict[str, Any]],
    catalog: Sequence[CourseCandidate],
) -> Dict[str, Any]:
    hr1_list: List[float] = []
    p2_list: List[float] = []
    r2_list: List[float] = []
    mrr_list: List[float] = []
    ndcg3_list: List[float] = []
    beginner_total = 0
    beginner_violations = 0
    per_group: Dict[str, List[float]] = {}
    case_details: List[Dict[str, Any]] = []

    advanced_slugs = {
        c.slug for c in catalog if c.difficultyLevel >= 2
    }

    for row in cases:
        learner = LearnerProfileInput.model_validate(row["learner"])
        ranked = rank_courses_for_learner(
            learner=learner,
            courses=catalog,
            top_k=min(10, max(4, len(catalog))),
            mode=mode,
            exclude_enrolled=True,
        )
        ranked_slugs = [item["slug"] for item in ranked]
        primary_slug = str(row["primarySlug"])
        graded_rel: Dict[str, float] = {
            str(k): float(v) for k, v in (row.get("gradedRelevance") or {}).items()
        }
        relevant_set = {slug for slug, rel in graded_rel.items() if rel >= 2.0} or {primary_slug}

        hr1 = hit_rate_at_1(ranked_slugs, primary_slug)
        p2 = precision_at_k(ranked_slugs, set(graded_rel.keys()), k=2)
        r2 = recall_at_k(ranked_slugs, relevant_set, k=2)
        rr = reciprocal_rank(ranked_slugs, primary_slug)
        ndcg3 = ndcg_at_k(ranked_slugs, graded_rel, k=3)

        hr1_list.append(hr1)
        p2_list.append(p2)
        r2_list.append(r2)
        mrr_list.append(rr)
        ndcg3_list.append(ndcg3)

        group_name = str(row.get("personaGroup") or "GENERAL")
        per_group.setdefault(group_name, []).append(hr1)

        violated_prereq = False
        if row.get("isBeginnerCase"):
            beginner_total += 1
            if ranked_slugs and ranked_slugs[0] in advanced_slugs:
                beginner_violations += 1
                violated_prereq = True

        case_details.append(
            {
                "caseId": row["caseId"],
                "personaGroup": group_name,
                "primarySlug": primary_slug,
                "predictedTop1": ranked_slugs[0] if ranked_slugs else "",
                "rankedSlugs": ranked_slugs[:3],
                "hitAt1": hr1,
                "ndcgAt3": round(ndcg3, 4),
                "prerequisiteViolated": violated_prereq,
            }
        )

    n = max(1, len(cases))
    hr1_ci = bootstrap_mean_ci(hr1_list)
    mrr_ci = bootstrap_mean_ci(mrr_list)
    ndcg3_ci = bootstrap_mean_ci(ndcg3_list)
    return {
        "mode": mode,
        "caseCount": len(cases),
        "metrics": {
            "hitRateAt1": round(sum(hr1_list) / n, 4),
            "hitRateAt1Ci95": list(hr1_ci["ci95"]),
            "precisionAt2": round(sum(p2_list) / n, 4),
            "recallAt2": round(sum(r2_list) / n, 4),
            "mrr": round(sum(mrr_list) / n, 4),
            "mrrCi95": list(mrr_ci["ci95"]),
            "ndcgAt3": round(sum(ndcg3_list) / n, 4),
            "ndcgAt3Ci95": list(ndcg3_ci["ci95"]),
            "prerequisiteViolationRate": round(
                beginner_violations / max(1, beginner_total), 4
            ),
        },
        "_perCaseHr1": [int(round(x)) for x in hr1_list],
        "_perCaseMrr": [round(float(x), 4) for x in mrr_list],
        "_perCaseNdcg3": [round(float(x), 4) for x in ndcg3_list],
        "groupHitRateAt1": {
            grp: round(sum(vals) / max(1, len(vals)), 4)
            for grp, vals in per_group.items()
        },
        "cases": case_details,
    }


def render_recommendation_markdown(report: Dict[str, Any]) -> str:
    v0 = report["variants"]["v0"]["metrics"]
    v1 = report["variants"]["v1"]["metrics"]
    v2 = report["variants"]["v2"]["metrics"]
    sig = report.get("significance") or {}
    ds_name = report.get("datasetName", "recommendation_expanded_90_vi.jsonl")

    lines = [
        "# BÁO CÁO ĐÁNH GIÁ THỰC NGHIỆM HỆ THỐNG KHUYẾN NGHỊ KHÓA HỌC CÁ NHÂN HÓA (`V0 -> V1 -> V2`)",
        "",
        f"- **Thời điểm đánh giá (UTC):** `{report['generatedAtUtc']}`",
        f"- **Mô hình Bi-Encoder:** `{report['embeddingModel']}` (`1024-dim` Native L2 Vector)",
        f"- **Quy mô tập kiểm chuẩn:** `{report['caseCount']}` hồ sơ người học phân tầng (`{ds_name}`) × `{report['catalogSize']}` khóa học CNTT mô-đun (`Level 1 -> Level 2 -> Level 3`, xác suất đoán ngẫu nhiên `Top-1 = {round(100.0 / max(1, report['catalogSize']), 2)}%`).",
        "",
        "## 1. Bảng Đối Sánh Định Lượng Ba Thế Hệ Mô Hình (`Ablation Study`)",
        "",
        "| Thước đo đánh giá | `V0` (Lexical + Popularity) | `V1` (Pure Semantic Vector) | `V2` (Hybrid: Semantic + Skill-Gap + Prereq + Behavior) |",
        "| :--- | :---: | :---: | :---: |",
        f"| **HitRate@1 (95% Bootstrap CI ↑)** | `{v0['hitRateAt1']}` `{v0.get('hitRateAt1Ci95', [])}` | `{v1['hitRateAt1']}` `{v1.get('hitRateAt1Ci95', [])}` | **`{v2['hitRateAt1']}` `{v2.get('hitRateAt1Ci95', [])}`** |",
        f"| **Recall@2 (↑)** | `{v0['recallAt2']}` | `{v1['recallAt2']}` | **`{v2['recallAt2']}`** |",
        f"| **Precision@2 (↑)** | `{v0['precisionAt2']}` | `{v1['precisionAt2']}` | **`{v2['precisionAt2']}`** |",
        f"| **MRR (95% Bootstrap CI ↑)** | `{v0['mrr']}` `{v0.get('mrrCi95', [])}` | `{v1['mrr']}` `{v1.get('mrrCi95', [])}` | **`{v2['mrr']}` `{v2.get('mrrCi95', [])}`** |",
        f"| **NDCG@3 (95% Bootstrap CI ↑)** | `{v0['ndcgAt3']}` `{v0.get('ndcgAt3Ci95', [])}` | `{v1['ndcgAt3']}` `{v1.get('ndcgAt3Ci95', [])}` | **`{v2['ndcgAt3']}` `{v2.get('ndcgAt3Ci95', [])}`** |",
        f"| **Prerequisite Violation Rate (↓)** | `{v0['prerequisiteViolationRate']}` | `{v1['prerequisiteViolationRate']}` | **`{v2['prerequisiteViolationRate']}`** |",
        "",
    ]
    if sig:
        lines.extend(
            [
                f"- **Kiểm định ý nghĩa thống kê:** `V2 vs V0` trên NDCG@3 đạt `{format_pvalue(sig.get('v0VsV2NdcgPValue', 1.0))}` (McNemar HitRate@1: `{format_pvalue(sig.get('v0VsV2Hr1McNemarPValue', 1.0))}`); `V2 vs V1` trên NDCG@3 đạt `{format_pvalue(sig.get('v1VsV2NdcgPValue', 1.0))}` (McNemar HitRate@1: `{format_pvalue(sig.get('v1VsV2Hr1McNemarPValue', 1.0))}`).",
                "",
            ]
        )

    lines.extend(
        [
            "## 2. Độ Chính Xác Top-1 (`HitRate@1`) Theo Từng Nhóm Chân Dung Người Học",
            "",
            "| Nhóm chân dung người học | `V0` | `V1` | `V2` (Đề xuất) |",
            "| :--- | :---: | :---: | :---: |",
        ]
    )
    groups = report["variants"]["v2"]["groupHitRateAt1"].keys()
    for grp in groups:
        g0 = report["variants"]["v0"]["groupHitRateAt1"].get(grp, 0.0)
        g1 = report["variants"]["v1"]["groupHitRateAt1"].get(grp, 0.0)
        g2 = report["variants"]["v2"]["groupHitRateAt1"].get(grp, 0.0)
        lines.append(f"| `{grp}` | `{g0}` | `{g1}` | **`{g2}`** |")

    lines.append("")
    return "\n".join(lines)


def run_recommendation_ablation() -> Dict[str, Any]:
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    use_expanded = EXPANDED_DATASET_PATH.exists()
    ds_path = EXPANDED_DATASET_PATH if use_expanded else DATASET_PATH
    cases = load_golden_cases(ds_path)
    base_4 = build_canonical_catalog_candidates()
    catalog = build_expanded_eval_catalog_24(base_4) if len(cases) > 30 else base_4

    v0_res = evaluate_variant("v0", cases, catalog)
    v1_res = evaluate_variant("v1", cases, catalog)
    v2_res = evaluate_variant("v2", cases, catalog)

    hr0 = v0_res.pop("_perCaseHr1", [])
    hr1 = v1_res.pop("_perCaseHr1", [])
    hr2 = v2_res.pop("_perCaseHr1", [])
    mrr0 = v0_res.pop("_perCaseMrr", [])
    mrr1 = v1_res.pop("_perCaseMrr", [])
    mrr2 = v2_res.pop("_perCaseMrr", [])
    ndcg0 = v0_res.pop("_perCaseNdcg3", [])
    ndcg1 = v1_res.pop("_perCaseNdcg3", [])
    ndcg2 = v2_res.pop("_perCaseNdcg3", [])

    variants = {
        "v0": v0_res,
        "v1": v1_res,
        "v2": v2_res,
    }
    significance = {
        "v0VsV2Hr1McNemarPValue": mcnemar_pvalue(hr0, hr2),
        "v1VsV2Hr1McNemarPValue": mcnemar_pvalue(hr1, hr2),
        "v0VsV2MrrPValue": paired_permutation_pvalue(mrr0, mrr2),
        "v1VsV2MrrPValue": paired_permutation_pvalue(mrr1, mrr2),
        "v0VsV2NdcgPValue": paired_permutation_pvalue(ndcg0, ndcg2),
        "v1VsV2NdcgPValue": paired_permutation_pvalue(ndcg1, ndcg2),
    }

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "datasetName": ds_path.name,
        "embeddingModel": get_active_embedding_model_name(),
        "catalogSize": len(catalog),
        "caseCount": len(cases),
        "variants": variants,
        "significance": significance,
    }

    out_json = REPORTS_DIR / "recommendation_ablation_v0_v1_v2_vi.json"
    out_md = REPORTS_DIR / "recommendation_ablation_v0_v1_v2_vi.md"
    out_json.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    out_md.write_text(render_recommendation_markdown(report), encoding="utf-8")
    report["savedPaths"] = {"json": str(out_json), "markdown": str(out_md)}
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Đánh giá thực nghiệm Hệ thống Khuyến nghị Khóa học")
    parser.add_argument("--variant", default="all", choices=["v0", "v1", "v2", "all"])
    parser.parse_args()
    res = run_recommendation_ablation()
    v0 = res["variants"]["v0"]["metrics"]
    v1 = res["variants"]["v1"]["metrics"]
    v2 = res["variants"]["v2"]["metrics"]
    print("Recommendation Ablation Summary:")
    print(f"  V0 (Lexical+Pop): HitRate@1={v0['hitRateAt1']} | NDCG@3={v0['ndcgAt3']} | PrereqViolation={v0['prerequisiteViolationRate']}")
    print(f"  V1 (Vector-Only): HitRate@1={v1['hitRateAt1']} | NDCG@3={v1['ndcgAt3']} | PrereqViolation={v1['prerequisiteViolationRate']}")
    print(f"  V2 (Hybrid Prop): HitRate@1={v2['hitRateAt1']} | NDCG@3={v2['ndcgAt3']} | PrereqViolation={v2['prerequisiteViolationRate']}")


if __name__ == "__main__":
    main()

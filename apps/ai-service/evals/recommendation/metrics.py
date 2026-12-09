"""Các độ đo chuẩn đánh giá Hệ thống Khuyến nghị Khóa học (`HitRate@1`, `Precision@K`, `Recall@K`, `MRR`, `NDCG@K`, `PrerequisiteViolationRate`)."""

from __future__ import annotations

import math
from typing import Dict, Sequence, Set


def hit_rate_at_1(ranked_slugs: Sequence[str], primary_slug: str) -> float:
    if not ranked_slugs:
        return 0.0
    return 1.0 if ranked_slugs[0] == primary_slug else 0.0


def precision_at_k(ranked_slugs: Sequence[str], relevant_slugs: Set[str], k: int = 2) -> float:
    top = list(ranked_slugs[: max(1, k)])
    if not top:
        return 0.0
    hits = sum(1 for slug in top if slug in relevant_slugs)
    return hits / len(top)


def recall_at_k(ranked_slugs: Sequence[str], relevant_slugs: Set[str], k: int = 2) -> float:
    if not relevant_slugs:
        return 1.0
    top = list(ranked_slugs[: max(1, k)])
    hits = sum(1 for slug in top if slug in relevant_slugs)
    return hits / len(relevant_slugs)


def reciprocal_rank(ranked_slugs: Sequence[str], primary_slug: str) -> float:
    for idx, slug in enumerate(ranked_slugs, start=1):
        if slug == primary_slug:
            return 1.0 / idx
    return 0.0


def ndcg_at_k(
    ranked_slugs: Sequence[str],
    graded_relevance: Dict[str, float],
    k: int = 3,
) -> float:
    top = list(ranked_slugs[: max(1, k)])
    dcg = 0.0
    for idx, slug in enumerate(top):
        rel = float(graded_relevance.get(slug, 0.0))
        if rel > 0:
            dcg += (2.0**rel - 1.0) / math.log2(idx + 2.0)

    ideal_rels = sorted((float(v) for v in graded_relevance.values() if v > 0), reverse=True)[: max(1, k)]
    idcg = sum((2.0**rel - 1.0) / math.log2(idx + 2.0) for idx, rel in enumerate(ideal_rels))
    if idcg <= 1e-12:
        return 0.0
    return min(1.0, dcg / idcg)

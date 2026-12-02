"""Các chỉ số đo lường định lượng cho Bóc tách CV Zero-Fabrication & Chấm Phỏng vấn Thực chất (`metrics.py`)."""

from typing import Any, Dict, List, Sequence


def compute_zero_fabrication_metrics(
    extracted_skills: Sequence[str],
    ground_truth_present_skills: Sequence[str],
    injected_hallucinated_skills: Sequence[str],
) -> Dict[str, float]:
    ext_lower = {s.strip().lower() for s in extracted_skills if s.strip()}
    gt_lower = {s.strip().lower() for s in ground_truth_present_skills if s.strip()}
    hallu_lower = {s.strip().lower() for s in injected_hallucinated_skills if s.strip()}

    recalled = sum(1 for g in gt_lower if g in ext_lower)
    leaked_hallu = sum(1 for h in hallu_lower if h in ext_lower)

    skill_recall = recalled / max(1, len(gt_lower))
    hallucination_rate = leaked_hallu / max(1, len(hallu_lower))
    return {
        "skillRecall": round(skill_recall, 4),
        "hallucinatedSkillLeakRate": round(hallucination_rate, 4),
        "zeroFabricationPass": 1.0 if leaked_hallu == 0 else 0.0,
    }


def summarize_pairwise_rubric_results(records: List[Dict[str, Any]]) -> Dict[str, float]:
    if not records:
        return {
            "pairwiseWinRate": 0.0,
            "meanHesitantCorrectScore": 0.0,
            "meanVerboseBullshitScore": 0.0,
            "meanScoreMargin": 0.0,
            "bullshitCapComplianceRate": 0.0,
        }

    wins = sum(1 for r in records if r["hesitantScore"] > r["bullshitScore"] + 15.0)
    capped = sum(1 for r in records if r["bullshitScore"] <= 25.0)
    mean_h = sum(float(r["hesitantScore"]) for r in records) / len(records)
    mean_b = sum(float(r["bullshitScore"]) for r in records) / len(records)

    return {
        "pairwiseWinRate": round(wins / len(records), 4),
        "meanHesitantCorrectScore": round(mean_h, 2),
        "meanVerboseBullshitScore": round(mean_b, 2),
        "meanScoreMargin": round(mean_h - mean_b, 2),
        "bullshitCapComplianceRate": round(capped / len(records), 4),
    }

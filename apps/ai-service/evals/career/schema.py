"""Lược đồ dữ liệu kiểm chuẩn cho `evals/career` (`schema.py`)."""

from dataclasses import dataclass, field
import json
from pathlib import Path
from typing import List


@dataclass
class RubricPairwiseSample:
    id: str
    domain: str
    question: str
    focus_skill: str
    expected_keywords: List[str]
    hesitant_correct_answer: str
    hesitant_duration_sec: float
    verbose_bullshit_answer: str
    bullshit_duration_sec: float


@dataclass
class HonestyEvalSample:
    id: str
    question: str
    focus_skill: str
    cv_skills: List[str]
    candidate_answer: str
    expected_category: str
    expected_cv_mismatch: bool


@dataclass
class CareerGoldenDataset:
    pairwise_samples: List[RubricPairwiseSample] = field(default_factory=list)
    honesty_samples: List[HonestyEvalSample] = field(default_factory=list)


def load_career_golden_dataset(jsonl_path: Path) -> CareerGoldenDataset:
    ds = CareerGoldenDataset()
    for raw_line in jsonl_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        row = json.loads(line)
        kind = row.get("recordType")
        if kind == "PAIRWISE_SUBSTANCE":
            ds.pairwise_samples.append(
                RubricPairwiseSample(
                    id=str(row["id"]),
                    domain=str(row["domain"]),
                    question=str(row["question"]),
                    focus_skill=str(row["focusSkill"]),
                    expected_keywords=list(row["expectedKeywords"]),
                    hesitant_correct_answer=str(row["hesitantCorrectAnswer"]),
                    hesitant_duration_sec=float(row["hesitantDurationSec"]),
                    verbose_bullshit_answer=str(row["verboseBullshitAnswer"]),
                    bullshit_duration_sec=float(row["bullshitDurationSec"]),
                )
            )
        elif kind == "HONESTY_CHECK":
            ds.honesty_samples.append(
                HonestyEvalSample(
                    id=str(row["id"]),
                    question=str(row["question"]),
                    focus_skill=str(row["focusSkill"]),
                    cv_skills=list(row["cvSkills"]),
                    candidate_answer=str(row["candidateAnswer"]),
                    expected_category=str(row["expectedCategory"]),
                    expected_cv_mismatch=bool(row["expectedCvMismatch"]),
                )
            )
    return ds

"""Chuẩn cấu trúc dữ liệu kiểm thử (`asr_manifest.jsonl`) cho bài toán Nhận dạng Giọng nói Bài giảng (Faster-Whisper ASR)."""

import json
from pathlib import Path
from typing import List, Optional
from pydantic import BaseModel, Field


class AsrEvalSample(BaseModel):
    """Một mẫu âm thanh bài giảng kiểm thử kèm bản gỡ băng chuẩn (`reference_text`) và danh sách thuật ngữ chuyên ngành."""

    sample_id: str
    audio_path: str
    language: str = "vi"
    reference_text: str
    technical_terms: List[str] = Field(default_factory=list)
    domain_glossary: Optional[str] = None
    slice_tags: List[str] = Field(default_factory=list)


def load_asr_manifest(manifest_path: Path) -> List[AsrEvalSample]:
    samples: List[AsrEvalSample] = []
    for line in manifest_path.read_text(encoding="utf-8").splitlines():
        raw = line.strip()
        if not raw or raw.startswith("#"):
            continue
        samples.append(AsrEvalSample.model_validate(json.loads(raw)))
    return samples

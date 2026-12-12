"""Paired generation evaluation with frozen synthetic evidence and a pinned Groq, Gemini or self-hosted vLLM model."""
import argparse
import asyncio
import hashlib
import json
import math
import os
import re
import statistics
from pathlib import Path
from unittest.mock import patch

import httpx
from dotenv import dotenv_values

from src.rag.agent_graph import node_generate_and_verify_citations

DATA = Path(__file__).with_name("datasets") / "answer_cases_vi.jsonl"


def score(answer, case):
    missing = [p for p in case["required"] if not re.search(p, answer, re.I)]
    forbidden = [p for p in case["forbidden"] if re.search(p, answer, re.I)]
    # Numbers in Markdown list markers are formatting, not factual assertions.
    prose = re.sub(r"^\s*\d+[.)]\s+", "", answer, flags=re.M)
    prose = re.sub(r"\bchunk\s*#\s*1\b", "", prose, flags=re.I)  # The fixed evidence has chunkId=1.
    prose = re.sub(r"\b(?:buổi\s+1|3T Academy)\b", "", prose, flags=re.I)  # Stable system/session metadata.
    bullets = re.findall(r"^\s*(\d+)[.)]\s+", answer, flags=re.M)
    if bullets and [int(n) for n in bullets] == list(range(1, len(bullets) + 1)):
        prose = re.sub(rf"\b{len(bullets)}\s+(?:điều kiện|thứ|mục|bước|ý)\b", "", prose, flags=re.I)
    numbers = set(re.findall(r"\d+(?:[.,:/-]\d+)*", prose))
    extra = sorted(numbers - set(re.findall(r"\d+(?:[.,:/-]\d+)*", case["source"])))
    return {"passed": bool(answer.strip()) and not (missing or forbidden or extra),
            "missing": missing, "forbidden": forbidden, "unsupportedNumbers": extra}


def compare(records):
    pairs = {}
    for r in records:
        pairs.setdefault((r["id"], r["repeat"]), {})[r["variant"]] = r
    per_case = {}
    wins = losses = ties = excluded = passed_a = passed_b = 0
    for (case_id, _), pair in pairs.items():
        if (any("score" not in pair.get(v, {}) for v in ("A", "B"))
                or pair["A"].get("actualModel") != pair["B"].get("actualModel")):
            excluded += 1
            continue
        passed_a += bool(pair["A"]["score"]["passed"])
        passed_b += bool(pair["B"]["score"]["passed"])
        diff = int(pair["B"]["score"]["passed"]) - int(pair["A"]["score"]["passed"])
        per_case.setdefault(case_id, []).append(diff)
        wins += diff > 0
        losses += diff < 0
        ties += diff == 0
    means = [statistics.mean(values) for values in per_case.values()]
    up, down = sum(m > 0 for m in means), sum(m < 0 for m in means)
    n = up + down
    p = min(1, 2 * sum(math.comb(n, k) for k in range(min(up, down) + 1)) / 2**n) if n else 1
    return dict(passedA=passed_a, passedB=passed_b, pairedWins=wins, pairedLosses=losses, pairedTies=ties, excludedPairs=excluded,
                deltaPassPoints=round(100 * statistics.mean(means), 2) if means else None,
                signTestP=round(p, 5), improvedCases=up, regressedCases=down)


def rescore(report_path):
    report = json.loads(report_path.read_text(encoding="utf8"))
    if report["fixtureHash"] != hashlib.sha256(DATA.read_bytes()).hexdigest():
        raise SystemExit("Evidence changed; generate a new report.")
    cases = {c["id"]: c for c in map(json.loads, DATA.read_text(encoding="utf8").splitlines())}
    for row in report["records"]:
        if "answer" in row:
            row["score"] = score(row["answer"], cases[row["id"]])
    report["summary"].update(compare(report["records"]))
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(report["summary"]))


async def run(args):
    cases = [json.loads(line) for line in DATA.read_text(encoding="utf8").splitlines()]
    if args.limit:
        cases = cases[:args.limit]
    env = dotenv_values(Path(__file__).resolve().parents[4] / ".env")
    is_vllm = args.provider == "vllm"
    if args.model is None:
        args.model = (os.getenv("VLLM_MODEL") or env.get("VLLM_MODEL") or "Qwen/Qwen2.5-7B-Instruct") if is_vllm else "qwen/qwen3.8-27b"
    is_gemini = args.provider == "gemini" or (args.provider == "auto" and args.model.startswith("gemini-"))
    provider = "Gemini" if is_gemini else ("vLLM" if is_vllm else "Groq")
    vllm_base = (os.getenv("VLLM_API_BASE") or env.get("VLLM_API_BASE") or "http://localhost:8001/v1").rstrip("/")
    if is_vllm:
        key = os.getenv("VLLM_API_KEY") or env.get("VLLM_API_KEY") or ""
    else:
        names = ("GEMINI_API_KEY_RAG", "GEMINI_API_KEY") if is_gemini else ("GROQ_API_KEY",)
        key = next((os.getenv(n) or env.get(n) for n in names if os.getenv(n) or env.get(n)), None)
        if not key:
            raise SystemExit(f"A configured {provider} key is required for live generation.")
    variants = {"A": (args.temperature_a, args.instruction_a), "B": (args.temperature_b, args.instruction_b)}
    records = []
    fixture_hash = hashlib.sha256(DATA.read_bytes()).hexdigest()
    previous = {}
    if args.resume and args.output.exists():
        prior = json.loads(args.output.read_text(encoding="utf8"))
        if (prior["model"] != args.model or prior["fixtureHash"] != fixture_hash
                or prior["variants"] != {v: list(options) for v, options in variants.items()}):
            raise SystemExit("Previous run has different settings or fixtures")
        previous = {(r["id"], r["repeat"], r["variant"]): r for r in prior["records"] if "answer" in r}
    async with httpx.AsyncClient(timeout=30) as client:
        for rep in range(args.repeats):
            for idx, case in enumerate(cases):
                for variant in ("AB" if (rep + idx) % 2 == 0 else "BA"):
                    temp, suffix = variants[variant]
                    result = dict(id=case["id"], repeat=rep + 1, variant=variant, temperature=temp)
                    async def generate(prompt, system_instruction, **kwargs):
                        instruction = (system_instruction + "\n" + suffix).strip()
                        result["promptHash"] = hashlib.sha256((instruction + "\n" + prompt).encode()).hexdigest()
                        saved = previous.get((case["id"], rep + 1, variant))
                        if saved and saved["promptHash"] == result["promptHash"]:
                            result["actualModel"] = saved["actualModel"]
                            return saved.get("rawAnswer", saved["answer"])
                        if is_gemini:
                            response = await client.post(
                                f"https://generativelanguage.googleapis.com/v1beta/models/{args.model}:generateContent",
                                headers={"x-goog-api-key": key},
                                json={"systemInstruction": {"parts": [{"text": instruction}]},
                                      "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                                      "generationConfig": {"temperature": temp, "maxOutputTokens": 650}})
                        elif is_vllm:
                            headers = {"Authorization": "Bearer " + key} if key else {}
                            response = await client.post(f"{vllm_base}/chat/completions",
                                headers=headers,
                                json={"model": args.model, "temperature": temp, "max_tokens": 650,
                                      "messages": [{"role": "system", "content": instruction}, {"role": "user", "content": prompt}],
                                      "chat_template_kwargs": {"enable_thinking": False}})
                        else:
                            response = await client.post("https://api.groq.com/openai/v1/chat/completions",
                                headers={"Authorization": "Bearer " + key},
                                json={"model": args.model, "temperature": temp, "max_tokens": 650,
                                      "messages": [{"role": "system", "content": instruction}, {"role": "user", "content": prompt}]})
                        if response.status_code == 429:
                            try:
                                delay = float(response.headers.get("retry-after", "30"))
                            except ValueError:
                                delay = 30
                            if 0 <= delay <= 65:
                                wait = max(10, delay + 1)
                                print(f"Rate limit; retrying in {wait:.0f}s", flush=True)
                                await asyncio.sleep(wait)
                                response = await client.send(response.request)
                        response.raise_for_status()
                        body = response.json()
                        if is_gemini:
                            result["actualModel"] = body["modelVersion"]
                            parts = body["candidates"][0]["content"]["parts"]
                            answer = "".join(part.get("text", "") for part in parts if not part.get("thought"))
                        else:
                            if not is_vllm and body["model"] != args.model:
                                raise ValueError("Provider returned a different model")
                            result["actualModel"] = body.get("model", args.model)
                            answer = body["choices"][0]["message"]["content"]
                        if not answer or not answer.strip():
                            raise ValueError("Empty generation")
                        result["rawAnswer"] = answer
                        return answer

                    # Intercept only the provider transport. Use the product's prompt and postprocessing.
                    async def checked_generate(**kwargs):
                        try:
                            return await generate(**kwargs)
                        except Exception as exc:
                            result["error"] = (f"HTTP {exc.response.status_code}" if isinstance(exc, httpx.HTTPStatusError)
                                               else type(exc).__name__)
                            raise RuntimeError(result["error"]) from None

                    chunk = dict(chunkId=1, courseId=1, sessionId=1, sourceType="ATTACHMENT_DOC",
                                 snippet=case["source"], content=case["source"], rerankScore=0.9)
                    state = dict(scope=case["scope"], original_question=case["question"], doc_grade="GROUNDED",
                                 course_id=1, session_id=1, graded_chunks=[chunk],
                                 context_meta=dict(courseTitle="Lớp thử nghiệm", sessionOrder=1, sessionTitle="Học liệu thử nghiệm"))
                    with patch("src.rag.agent_graph.LLMGateway.generate_text", checked_generate):
                        output = await node_generate_and_verify_citations(state)
                    if "actualModel" in result and "error" not in result:
                        result["answer"] = output["answer_md"]
                        result["score"] = score(result["answer"], case)
                    else:
                        result.setdefault("error", "No live generation")
                    records.append(result)
                    print(case["id"], variant, result.get("error", result.get("score", {}).get("passed")), flush=True)
                    if result.get("error") in {"ConnectError", "ProxyError", "HTTP 401", "HTTP 403", "HTTP 404", "HTTP 429"}:
                        break
                else:
                    continue
                break
            else:
                continue
            break
    summary = compare(records)
    summary["plannedPairs"] = len(cases) * args.repeats
    summary["completedPairs"] = sum(summary[k] for k in ("pairedWins", "pairedLosses", "pairedTies"))
    report = dict(provider=provider, model=args.model, fixtureHash=fixture_hash,
                  variants=variants, summary=summary, records=records)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(summary))
    return int(summary["completedPairs"] < summary["plannedPairs"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=["auto", "gemini", "groq", "vllm"], default="auto",
                         help="Chọn tường minh provider; 'vllm' gọi thẳng VLLM_API_BASE tự host (model mặc định đọc từ VLLM_MODEL nếu --model không set khác).")
    parser.add_argument("--model", default=None, help="Mặc định: qwen/qwen3.8-27b (Groq) hoặc VLLM_MODEL từ .env khi --provider vllm.")
    parser.add_argument("--temperature-a", type=float, default=0.2)
    parser.add_argument("--temperature-b", type=float, default=0.5)
    parser.add_argument("--instruction-a", default="")
    parser.add_argument("--instruction-b", default="")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--rescore", action="store_true", help="Apply the scorer locally to the saved responses")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--limit", type=int)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.repeats < 1 or (args.limit is not None and args.limit < 1):
        parser.error("repeats and limit must be positive")
    if args.rescore:
        rescore(args.output)
    else:
        raise SystemExit(asyncio.run(run(args)))

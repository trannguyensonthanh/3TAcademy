"""Router API Khảo thí AI: Sinh bộ câu hỏi trắc nghiệm 4 lựa chọn tự động từ nội dung buổi học.

Vai trò trong kiến trúc 3 tầng (Frontend `apps/web` <-> Backend `apps/api` <-> AI Service `apps/ai-service`):
- Phục vụ giảng viên (Instructor) trên trang giảng dạy tạo nhanh bộ câu hỏi trắc nghiệm A, B, C, D bám sát phụ đề buổi học
  (`/api/v1/ai/assessments/generate-quiz`).
- Kết hợp gọi LLM qua `LLMGateway.generate_text()` (chuỗi fallback Gemini -> vLLM) với tầng dự phòng tất định
  (`_build_deterministic_quiz_items`) để hệ thống không bao giờ trả lỗi trắng khi mất mạng hoặc hết quota LLM.

Liên kết chéo (Cross-layer):
- Được gọi từ `apps/api/src/modules/teach/teach.routes.ts` (dòng ~1924) thông qua
  `aiServiceClient.generateQuizDraft()` trong `apps/api/src/integrations/aiService.client.ts`.
- Gọi sang `LLMGateway.generate_text()` (`src/core/llm_gateway.py`); bảo vệ bởi `verify_internal_api_key`.
"""

import json
import re
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from ...core.llm_gateway import LLMGateway
from ...core.logging import logger
from ...core.security import verify_internal_api_key

# Khai báo router khảo thí AI (`/api/v1/ai/assessments`) với xác thực `X-Internal-Key`.
grading_router = APIRouter(
    prefix="/api/v1/ai/assessments",
    tags=["ai-assessments"],
    dependencies=[Depends(verify_internal_api_key)],
)


from typing import Literal


class GenerateQuizRequest(BaseModel):
    """Schema đầu vào để AI sinh bộ câu hỏi trắc nghiệm 4 đáp án gắn với `session_id`, độ khó và định hướng riêng của giảng viên."""

    session_id: int
    session_title: str
    transcript_text: str = ""
    skill_ids: list[int] = Field(default_factory=list)
    question_count: int = Field(default=5, ge=1, le=25)
    difficulty: Literal["EASY", "MEDIUM", "HARD", "MIXED"] = "MIXED"
    instructor_prompt: str = Field(default="", max_length=2500)


DIFFICULTY_GUIDANCE_VI: dict[str, str] = {
    "EASY": (
        "MỨC ĐỘ CƠ BẢN (Nhớ & Hiểu khái niệm): Đặt câu hỏi rõ ràng, ngắn gọn, dễ tiếp cận cho người mới bắt đầu. "
        "Kiểm tra khả năng nhận diện đúng khái niệm, vai trò của từng thành phần và nguyên lý nền tảng được giảng trong bài. "
        "Tránh đánh đố phức tạp hoặc lồng ghép nhiều tầng bẫy."
    ),
    "MEDIUM": (
        "MỨC ĐỘ TRUNG BÌNH (Hiểu & Vận dụng thực hành): Kết hợp kiểm tra hiểu đúng bản chất với cách áp dụng vào bài toán thực hành tiêu chuẩn trong buổi học. "
        "Các phương án nhiễu phản ánh những nhầm lẫn thường gặp khi mới bắt tay vào code hoặc thiết kế."
    ),
    "HARD": (
        "MỨC ĐỘ NÂNG CAO (Phân tích tình huống, Trade-offs & Chẩn đoán lỗi): Đặt học viên vào tình huống thực tế trên hệ thống, "
        "yêu cầu phân tích nguyên nhân gốc rễ (Why/How), đánh đổi kiến trúc (trade-offs) và nhận diện các lỗi ngầm dễ mắc phải."
    ),
    "MIXED": (
        "MỨC ĐỘ PHÂN HÓA CÂN ĐỐI (Mặc định): Phân bổ hài hòa khoảng 30% câu cơ bản kiểm tra nắm vững khái niệm cốt lõi, "
        "40% câu vận dụng thực hành bám sát bài giảng, và 30% câu tình huống phân tích chuyên sâu."
    ),
}


def _build_deterministic_quiz_items(req: GenerateQuizRequest) -> list[dict]:
    """Tạo bộ câu hỏi trắc nghiệm dự phòng theo ngữ cảnh buổi học khi LLM không khả dụng hoặc parse JSON lỗi.

    Mục tiêu:
        Đảm bảo tính khả dụng 100% cho luồng tạo nháp Quiz của giảng viên; câu hỏi dự phòng vẫn lồng ghép
        tiêu đề buổi học, trích đoạn câu đầu của transcript và giữ đúng định dạng kép (camelCase + snake_case)
        tương thích với cả Frontend lẫn DB schema của `apps/api`.
    Liên kết luồng (Cross-layer):
        Được gọi nội bộ trong `generate_session_quiz()` khi khối `try` gọi `LLMGateway` thất bại.
    Đầu vào / Đầu ra:
        - Input: `req` (`GenerateQuizRequest`).
        - Output: Danh sách `req.question_count` dict câu hỏi trắc nghiệm đầy đủ `prompt_config` và `grading_config`.
    """
    # Bước 1: Trích tiêu đề buổi học và câu mở đầu transcript (giới hạn 120 ký tự) để cá nhân hóa nội dung câu hỏi.
    title = req.session_title.strip() or f"Buổi học #{req.session_id}"
    snippet = (req.transcript_text or "").strip()
    first_sentence = (
        snippet.split(".")[0].strip()[:120]
        if snippet
        else f"nguyên lý thiết kế thực chiến trong {title}"
    )

    # Bước 2: Định nghĩa 4 mẫu câu hỏi chuẩn kỹ thuật phần mềm (kiến trúc, kiểm thử, tránh lỗi phổ biến, mở rộng)
    # có phân bổ vị trí đáp án đúng (`correct_idx`) đa dạng.
    templates = [
        (
            f"Trong nội dung '{title}', nguyên tắc kiến trúc cốt lõi nào giúp hệ thống vận hành ổn định trên môi trường Production?",
            [
                f"Thiết kế tách lớp rõ ràng, kiểm soát timeout và áp dụng chuẩn {first_sentence}",
                "Gộp toàn bộ nghiệp vụ và truy vấn vào một hàm đồng bộ duy nhất trên client",
                "Tắt hoàn toàn cơ chế xác thực và logging để giảm độ trễ",
                "Lưu cứng toàn bộ cấu hình nhạy cảm trực tiếp trong mã nguồn giao diện",
            ],
            0,
            f"Bám sát trọng tâm của '{title}': tách lớp trách nhiệm, bảo toàn tính nhất quán dữ liệu và kiểm soát lỗi.",
        ),
        (
            f"Khi kiểm thử và nghiệm thu kỹ thuật cho '{title}', tiêu chí nào phản ánh đúng độ tin cậy của giải pháp?",
            [
                "Chỉ kiểm tra trường hợp đầu vào lý tưởng trên máy cá nhân",
                "Đo lường latency P95, kiểm chứng tính idempotent và xử lý triệt để các edge cases",
                "Bỏ qua ràng buộc toàn vẹn dữ liệu ở tầng cơ sở dữ liệu",
                "Tăng kích thước payload trả về không giới hạn",
            ],
            1,
            "Hệ thống thực chiến luôn đòi hỏi kiểm chứng P95 latency, idempotency và xử lý ngoại lệ rõ ràng.",
        ),
        (
            f"Đâu là sai lầm phổ biến nhất cần tránh khi triển khai thực tế chủ đề '{title}'?",
            [
                "Viết unit test tự động cho các nhánh logic quan trọng",
                "Theo dõi structured logs kèm correlation ID",
                "Thực hiện truy vấn tuần tự N+1 hoặc khóa tài nguyên quá lâu gây nghẽn cổ chai",
                "Sử dụng chỉ mục (index) phù hợp với mẫu truy vấn thực tế",
            ],
            2,
            "Truy vấn N+1 và giữ lock lâu là nguyên nhân hàng đầu gây suy giảm hiệu năng khi tải tăng cao.",
        ),
        (
            f"Để tối ưu khả năng mở rộng và bảo trì cho bài toán trong '{title}', hướng tiếp cận nào được khuyến nghị?",
            [
                "Sao chép logic nghiệp vụ ra nhiều nơi không đồng bộ",
                "Chuẩn hóa hợp đồng dữ liệu (schema validation), tách rõ boundary và giám sát chỉ số vận hành",
                "Bỏ qua bước kiểm tra kiểu dữ liệu đầu vào",
                "Dùng biến toàn cục lưu trạng thái phiên làm việc trong bộ nhớ tiến trình đơn lẻ",
            ],
            1,
            "Chuẩn hóa hợp đồng API/DB và stateless boundary giúp hệ thống dễ mở rộng ngang và an toàn khi nâng cấp.",
        ),
    ]

    # Bước 3: Lặp xoay vòng theo `question_count` và gán vòng tròn `skill_id` để phân bổ đều năng lực cần đánh giá.
    custom_focus = (req.instructor_prompt or "").strip()
    items: list[dict] = []
    for idx in range(req.question_count):
        tpl = templates[idx % len(templates)]
        cycle_round = idx // len(templates)
        skill_id = req.skill_ids[idx % len(req.skill_ids)] if req.skill_ids else 1
        base_prompt, options, correct_idx, explanation = tpl
        prompt_text = (
            f"{base_prompt} (Trọng tâm yêu cầu: {custom_focus[:90]})"
            if custom_focus and idx == 0
            else (f"Câu mở rộng #{idx + 1} — {base_prompt}" if cycle_round > 0 else base_prompt)
        )
        option_letters = ["A", "B", "C", "D"]
        items.append(
            {
                "prompt": prompt_text,
                "options": options,
                "correctIndex": correct_idx,
                "explanationMd": explanation,
                "skillId": skill_id,
                "item_type": "SINGLE_CHOICE",
                "skill_id": skill_id,
                "points": 2.5,
                "prompt_config": {
                    "question_md": prompt_text,
                    "options": [
                        {"id": option_letters[i], "text": opt}
                        for i, opt in enumerate(options)
                    ],
                },
                "grading_config": {
                    "correctIndex": correct_idx,
                    "correct_option_id": option_letters[correct_idx],
                },
                "explanation_md": explanation,
            }
        )
    return items


@grading_router.post("/generate-quiz")
async def generate_session_quiz(req: GenerateQuizRequest):
    """Sinh nháp bộ câu hỏi trắc nghiệm từ tiêu đề, học liệu buổi học, độ khó và định hướng riêng của giảng viên."""
    try:
        difficulty_key = (req.difficulty or "MIXED").upper()
        difficulty_guide = DIFFICULTY_GUIDANCE_VI.get(
            difficulty_key, DIFFICULTY_GUIDANCE_VI["MIXED"]
        )
        custom_prompt = (req.instructor_prompt or "").strip()

        if custom_prompt:
            pedagogical_directive = (
                "ƯU TIÊN CAO NHẤT — TUÂN THỦ ĐỊNH HƯỚNG RA ĐỀ RIÊNG CỦA GIẢNG VIÊN:\n"
                f'"""\n{custom_prompt}\n"""\n'
                f"Đồng thời kết hợp mức độ khó tham chiếu ({difficulty_key}): {difficulty_guide}"
            )
        else:
            pedagogical_directive = (
                f"CHẾ ĐỘ MẶC ĐỊNH THEO ĐỘ KHÓ ({difficulty_key}):\n"
                f"{difficulty_guide}\n"
                "Tập trung đánh giá sự hiểu biết thực chất dựa trên nội dung bài giảng và tài liệu đi kèm; "
                "cả 3 phương án nhiễu (distractors) đều phải hợp lý về ngữ cảnh kỹ thuật, không viết phương án ngô nghê cho đủ chỗ."
            )

        sys_inst = (
            "Bạn là Giảng viên phụ trách chuyên môn tại 3T Academy. "
            f"Từ nội dung bài giảng và tài liệu đi kèm, hãy biên soạn ĐÚNG {req.question_count} câu hỏi trắc nghiệm 4 lựa chọn (A, B, C, D).\n\n"
            f"{pedagogical_directive}\n\n"
            "QUY TẮC BẮT BUỘC:\n"
            "1. Bám sát kiến thức có thật trong bài giảng/tài liệu buổi học; KHÔNG bịa đặt số liệu ngoài luồng.\n"
            f"2. Tạo đúng {req.question_count} câu hỏi không trùng lặp ý nhau.\n"
            "3. Phân bổ vị trí đáp án đúng (`correctIndex`) đa dạng giữa 0, 1, 2, 3.\n"
            "4. Trường `explanationMd` giải thích ngắn gọn, rõ ràng vì sao đáp án đó đúng để học viên ôn tập sau khi nộp bài.\n"
            "5. Chỉ trả về mảng JSON thuần (không bọc markdown codeblock) theo đúng cấu trúc:\n"
            '[{"prompt": "...", "options": ["...", "...", "...", "..."], "correctIndex": 0, "explanationMd": "..."}]'
        )
        # Cho phép đọc tới 14.000 ký tự học liệu (trải đều toàn bộ video + Slide PDF)
        full_transcript = (req.transcript_text or "").strip()
        if len(full_transcript) > 14000:
            sampled_transcript = full_transcript[:7000] + "\n...\n" + full_transcript[-7000:]
        else:
            sampled_transcript = full_transcript
        user_prompt = (
            f"Tiêu đề buổi học: {req.session_title}\n"
            f"Số lượng câu hỏi bắt buộc: {req.question_count} câu\n"
            f"Độ khó yêu cầu: {difficulty_key}\n"
            + (f"Định hướng riêng từ giảng viên: {custom_prompt}\n" if custom_prompt else "")
            + f"Nội dung tóm tắt / lời giảng & slide bài giảng:\n{sampled_transcript}"
        )
        # Bước 2: Gọi LLM bất đồng bộ qua `LLMGateway` (tự động fallback qua các model Gemini và vLLM).
        raw_json = await LLMGateway.generate_text(
            prompt=user_prompt,
            system_instruction=sys_inst,
            temperature=0.3,
            domain="grading",
        )
        # Bước 3: Lột bỏ vỏ ```json ... ``` nếu LLM vẫn sinh markdown fence, sau đó giải mã JSON.
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_json.strip(), flags=re.IGNORECASE)
        parsed = json.loads(cleaned)
        # Bước 4: Chuẩn hóa dữ liệu (đảm bảo luôn đủ 4 phương án, `correctIndex` thuộc [0..3], gắn `skill_id`).
        if isinstance(parsed, list) and len(parsed) > 0:
            items: list[dict] = []
            option_letters = ["A", "B", "C", "D"]
            for idx, entry in enumerate(parsed[: req.question_count]):
                opts = [str(o) for o in (entry.get("options") or [])][:4]
                while len(opts) < 4:
                    opts.append(f"Phương án bổ sung {len(opts) + 1}")
                c_idx = int(entry.get("correctIndex", idx % 4))
                if c_idx < 0 or c_idx > 3:
                    c_idx = 0
                skill_id = req.skill_ids[idx % len(req.skill_ids)] if req.skill_ids else 1
                p_text = str(entry.get("prompt") or f"Câu hỏi {idx + 1} - {req.session_title}")
                exp_md = str(entry.get("explanationMd") or "Đối chiếu trực tiếp nội dung bài giảng.")
                items.append(
                    {
                        "prompt": p_text,
                        "options": opts,
                        "correctIndex": c_idx,
                        "explanationMd": exp_md,
                        "skillId": skill_id,
                        "item_type": "SINGLE_CHOICE",
                        "skill_id": skill_id,
                        "points": 2.5,
                        "prompt_config": {
                            "question_md": p_text,
                            "options": [
                                {"id": option_letters[i], "text": opt}
                                for i, opt in enumerate(opts)
                            ],
                        },
                        "grading_config": {
                            "correctIndex": c_idx,
                            "correct_option_id": option_letters[c_idx],
                        },
                        "explanation_md": exp_md,
                    }
                )
            return {"session_id": req.session_id, "generated_items": items}
    except Exception as exc:
        # Bước 5: Ghi log và chuyển mượt sang bộ sinh câu hỏi tất định nếu LLM lỗi hoặc trả JSON sai cú pháp.
        logger.info("Using deterministic contextual quiz generator fallback", reason=str(exc))

    return {
        "session_id": req.session_id,
        "generated_items": _build_deterministic_quiz_items(req),
    }

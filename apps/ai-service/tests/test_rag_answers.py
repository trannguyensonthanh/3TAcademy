import unittest

from evals.rag.answer_ab import compare, score
from src.rag.agent_graph import node_grade_documents, node_generate_and_verify_citations, select_grounded_citations
from src.api.routes.rag_chat import AdvisorAskRequest, ask_advisor
from unittest.mock import patch


class AdvisorContract(unittest.IsolatedAsyncioTestCase):
    def rows(self):
        return [
            dict(courseId=4, title="Lập trình Python & SQL cho Kỹ sư Dữ liệu", slug="python-sql",
                 shortDescription="Kiến thức Python", cohortId=8, cohortCode="PY-SQL-K01",
                 cohortStatus="OPENING", tuitionVnd=10000, startDate="2026-01-05"),
            dict(courseId=3, title="Kỹ sư Dữ liệu Hiện đại: Kafka", slug="data", shortDescription="Xử lý dữ liệu lớn",
                 cohortId=7, cohortCode="DATA-PIPE-K01", cohortStatus="OPENING", tuitionVnd=0, startDate="2026-12-05"),
        ]

    async def ask(self, question, rows):
        with patch("src.rag.agent_graph.retrieve_public_advisor_context", return_value=dict(catalog=rows, chunks=[])), patch(
            "src.rag.agent_graph.LLMGateway.generate_structured_json", return_value={"goal": "xử lý dữ liệu", "skill": "Xử lý dữ liệu lớn"}
        ):
            return await ask_advisor(AdvisorAskRequest(question=question))

    async def test_demo_and_catalog_mutation(self):
        rows = self.rows()
        q = "Em đã biết Python, muốn học xử lý dữ liệu thì nên chọn khóa nào?"
        answer = await self.ask(q, rows)
        self.assertEqual(answer["recommendedCohortCodes"], ["DATA-PIPE-K01"])
        self.assertEqual(answer["recommendedCohortId"], "7")
        self.assertIn("DATA-PIPE-K01", answer["answerMd"])
        self.assertIn("«xử lý dữ liệu»", answer["answerMd"])
        self.assertIn("miễn phí", answer["answerMd"])
        self.assertNotIn("PY-SQL-K01", answer["answerMd"])
        rows[1].update(tuitionVnd=72000, startDate="2027-01-15")
        updated = await self.ask(q, rows)
        self.assertIn("72.000", updated["answerMd"])
        self.assertIn("2027-01-15", updated["answerMd"])

    async def test_missing_fee_without_registerable_cohort(self):
        rows = self.rows()
        rows[1].update(tuitionVnd=None, cohortStatus="ONGOING")
        answer = await self.ask("Học phí lớp DATA-PIPE-K01?", rows)
        self.assertEqual(answer["epistemicMode"], "PARTIAL_EVIDENCE")
        self.assertIn("chưa có thông tin", answer["answerMd"])
        self.assertEqual(answer["recommendedCohortCodes"], [])

    async def test_unknown_code_does_not_recommend_a_near_match(self):
        answer = await self.ask("Học phí DATA-PIPE-K99 bao nhiêu?", self.rows())
        self.assertEqual(answer["epistemicMode"], "INSUFFICIENT_EVIDENCE")
        self.assertEqual(answer["recommendedCohortCodes"], [])

    async def test_weak_after_rewrite(self):
        state = dict(original_question="Chính sách hoàn tiền cho lớp này?", scope="ADVISOR",
                     rewrite_count=1, context_meta={"catalog": self.rows()})
        grade = await node_grade_documents(state)
        self.assertEqual(grade["doc_grade"], "INSUFFICIENT_EVIDENCE")
        answer = await node_generate_and_verify_citations({**state, **grade})
        self.assertEqual(answer["verified_citations"], [])
        self.assertNotIn("10.000", answer["answer_md"])

    def test_video_origin_and_zero(self):
        base = dict(chunkId=1, courseId=2, sessionId=3, startSec=0, endSec=31, sourceType="VIDEO_TRANSCRIPT")
        def cite(**changes):
            return select_grounded_citations([{**base, **changes}], active_session_id=3, active_course_id=2)[0]
        self.assertEqual(cite()["jumpSec"], 0)
        self.assertNotIn("jumpSec", cite(sessionId=7))
        self.assertNotIn("jumpSec", cite(sourceType="ATTACHMENT_DOC"))
        self.assertNotIn("jumpSec", cite(startSec=None))
        self.assertNotIn("pageNumber", cite())

    def test_ab_rejects_wrong_number_and_counts_pairs(self):
        case = dict(required=["đăng ký"], forbidden=[], source="Đăng ký qua diễn đàn.")
        self.assertFalse(score("Đăng ký trước 7 ngày", case)["passed"])
        self.assertTrue(score("Đăng ký qua diễn đàn.", case)["passed"])
        rows = [dict(id="x", repeat=1, variant=v, score={"passed": v == "B"}) for v in "AB"]
        rows.append(dict(id="y", repeat=1, variant="A", error="HTTP 429"))
        report = compare(rows)
        self.assertEqual((report["pairedWins"], report["excludedPairs"]), (1, 1))

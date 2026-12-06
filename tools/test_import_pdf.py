"""Regression tests for tools/import_pdf.py and tools/validate_dataset.py."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TOOLS_DIR.parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import import_pdf
import validate_dataset


def _sample_books() -> list[dict]:
    return [
        {
            "id": "01-trial",
            "name": "01 高频体验池",
            "description": "免费体验册",
            "access": "free",
            "sort": 0,
            "version": 1,
            "updatedAt": "2026-12-06T12:00:00Z",
        },
        {
            "id": "02-law",
            "name": "02 法律常识",
            "description": "法律册",
            "access": "paid",
            "sort": 1,
            "version": 1,
            "updatedAt": "2026-12-06T12:00:00Z",
        },
        {
            "id": "03-politics-economy",
            "name": "03 政治经济",
            "description": "政经册",
            "access": "paid",
            "sort": 2,
            "version": 1,
            "updatedAt": "2026-12-06T12:00:00Z",
        },
        {
            "id": "04-history-culture",
            "name": "04 历史人文",
            "description": "历史册",
            "access": "paid",
            "sort": 3,
            "version": 1,
            "updatedAt": "2026-12-06T12:00:00Z",
        },
        {
            "id": "05-geo-tech",
            "name": "05 地理科技",
            "description": "地科册",
            "access": "paid",
            "sort": 4,
            "version": 1,
            "updatedAt": "2026-12-06T12:00:00Z",
        },
    ]


def _sample_questions() -> list[dict]:
    return [
        {
            "id": "q-1",
            "bookId": "01-trial",
            "type": "single",
            "stem": "我国现行宪法的颁布年份是？",
            "options": ["1954年", "1975年", "1978年", "1982年"],
            "answer": 3,
            "explanation": "现行宪法为1982年宪法，历经五次修正。",
            "sourceRef": "测试-1",
            "version": 1,
            "revisions": [],
        },
        {
            "id": "q-2",
            "bookId": "02-law",
            "type": "judge",
            "stem": "自然人的民事权利能力始于出生，终于死亡。",
            "options": ["对", "错"],
            "answer": True,
            "explanation": "《民法典》第十三条明确规定自然人从出生时起到死亡时止具有民事权利能力。",
            "sourceRef": "测试-2",
            "version": 1,
            "revisions": [],
        },
        {
            "id": "q-3",
            "bookId": "03-politics-economy",
            "type": "multi",
            "stem": "下列属于货币政策工具的有哪些？",
            "options": ["存款准备金率", "再贴现率", "公开市场业务", "转移支付"],
            "answer": [0, 1, 2],
            "explanation": "转移支付属于财政政策工具，前三项为传统三大货币政策工具。",
            "sourceRef": "测试-3",
            "version": 1,
            "revisions": [],
        },
        {
            "id": "q-4",
            "bookId": "04-history-culture",
            "type": "recall",
            "stem": "《清明上河图》的作者是北宋哪位画家？",
            "answer": "张择端",
            "explanation": "北宋风俗画《清明上河图》作者为张择端，现藏故宫博物院。",
            "sourceRef": "测试-4",
            "version": 1,
            "revisions": [],
        },
        {
            "id": "q-5",
            "bookId": "05-geo-tech",
            "type": "single",
            "stem": "2020年中尼联合公布的珠穆朗玛峰雪面高程为？",
            "options": ["8844.43米", "8848.13米", "8848.86米", "8850.00米"],
            "answer": 2,
            "explanation": "2020年12月8日，中尼双方共同宣布珠峰最新高程为8848.86米。",
            "sourceRef": "测试-5",
            "version": 1,
            "revisions": [],
        },
    ]


class TestImportPdf(unittest.TestCase):
    def test_judge_parsing_true_and_false_answers(self) -> None:
        for answer in ("对", "正确", "是", "是的", "有", "能", "可以", "会", "要", "属于"):
            item = import_pdf.to_question("j-t", "刮痧是我国民间传统方法，对吗?", answer)
            self.assertEqual(item["type"], "judge")
            self.assertIs(item["answer"], True)

        for answer in ("错", "不对", "错误", "不是", "否", "没有", "不能", "不可以", "不会", "不属于"):
            item = import_pdf.to_question("j-f", "海豚属于鱼类吗?", answer)
            self.assertEqual(item["type"], "judge")
            self.assertIs(item["answer"], False)

    def test_judge_contextual_guards(self) -> None:
        ending_shi = import_pdf.to_question("c-1", "被称为“诗仙”的是", "是")
        self.assertEqual(ending_shi["type"], "recall")

        no_question_mark = import_pdf.to_question("c-2", "违反强制性规定的合同效力", "无效")
        self.assertEqual(no_question_mark["type"], "recall")

        with_question_mark = import_pdf.to_question("c-3", "无民事行为能力人订立的合同是否有效?", "无效")
        self.assertEqual(with_question_mark["type"], "judge")
        self.assertIs(with_question_mark["answer"], False)

    def test_question_514_answer_separator_edge_case(self) -> None:
        lines = [
            "100.前置题->答案1",
            "200.前置题->答案2",
            "300.前置题->答案3",
            "400.前置题->答案4",
            "500.前置题->答案5",
            "513.萝卜呈黄色是因为含有->叶黄素,",
            "514.狗的鼻尖为什么经常是湿乎乎的? 答：滋润嗅觉细胞的分泌物,",
            "515.大洲中面积第二的是：->非洲,",
        ]
        grouped = import_pdf.group(lines)
        by_num = dict(grouped)
        self.assertIn(514, by_num)

        issues: list[tuple[str, str]] = []
        parsed_514 = import_pdf.pairs("514", by_num[514], issues)
        self.assertEqual(issues, [])
        self.assertEqual(len(parsed_514), 1)

        item = import_pdf.to_question("514", parsed_514[0][0], parsed_514[0][1])
        self.assertEqual(
            item,
            {
                "id": "514",
                "type": "recall",
                "q": "狗的鼻尖为什么经常是湿乎乎的?",
                "answer": "滋润嗅觉细胞的分泌物",
            },
        )

        ascii_issues: list[tuple[str, str]] = []
        ascii_pairs = import_pdf.pairs("514b", "狗的鼻尖为什么经常湿润? 答:分泌物", ascii_issues)
        self.assertEqual(ascii_issues, [])
        self.assertEqual(ascii_pairs, [("狗的鼻尖为什么经常湿润? ", "分泌物")])

    def test_group_and_multi_question_lines(self) -> None:
        lines = [
            "21.给折枝山茶花保鲜应该用什么?->淡盐水, 樟脑丸的主要成分是：->萘,",
            "22.一海里约合",
            "1.852 公里->正确",
            "23.（多选）下列行星中哪两个没有天然卫星?->金星、水星",
            "24.世界上最大的宫殿——故宫",
        ]
        grouped = import_pdf.group(lines)
        self.assertEqual([n for n, _ in grouped], [21, 22, 23, 24])

        issues: list[tuple[str, str]] = []
        p21 = import_pdf.pairs("21", grouped[0][1], issues)
        self.assertEqual(issues, [])
        self.assertEqual(len(p21), 2)
        self.assertEqual(import_pdf.to_question("21", *p21[0])["answer"], "淡盐水")
        self.assertEqual(import_pdf.to_question("21-2", *p21[1])["answer"], "萘")

        p23 = import_pdf.pairs("23", grouped[2][1], issues)
        q23 = import_pdf.to_question("23", *p23[0])
        self.assertEqual(q23["type"], "multi")
        self.assertEqual(q23["answer"], ["金星", "水星"])

        p24 = import_pdf.pairs("24", grouped[3][1], issues)
        self.assertEqual(import_pdf.to_question("24", *p24[0])["answer"], "故宫")

        missing_issues: list[tuple[str, str]] = []
        self.assertEqual(import_pdf.pairs("99", "这是一条缺少分隔符的残缺题", missing_issues), [])
        self.assertEqual(len(missing_issues), 1)

    def test_golden_page1_structure_and_check_helper(self) -> None:
        golden_path = TOOLS_DIR / "golden" / "page1.json"
        golden = json.loads(golden_path.read_text(encoding="utf-8"))
        self.assertEqual(len(golden), 39)

        ids = {item["id"] for item in golden}
        self.assertIn("21-2", ids)
        self.assertIn("26-2", ids)
        self.assertIn("33", ids)

        for item in golden:
            self.assertEqual(set(item.keys()), {"id", "type", "q", "answer"})
            self.assertIn(item["type"], {"recall", "judge", "multi"})
            if item["type"] == "judge":
                self.assertIsInstance(item["answer"], bool)
            elif item["type"] == "multi":
                self.assertIsInstance(item["answer"], list)
                self.assertGreaterEqual(len(item["answer"]), 2)
            else:
                self.assertIsInstance(item["answer"], str)
                self.assertTrue(item["answer"])

        self.assertTrue(import_pdf.check(golden, str(golden_path)))
        tampered = [*golden[:-1], {**golden[-1], "answer": "篡改答案"}]
        self.assertFalse(import_pdf.check(tampered, str(golden_path)))

    def test_existing_4600q_snapshot_if_present(self) -> None:
        snapshot_path = REPO_ROOT / "data" / "4600q.json"
        if not snapshot_path.exists():
            self.skipTest("data/4600q.json not present")
        items = json.loads(snapshot_path.read_text(encoding="utf-8"))
        judge_count = sum(1 for item in items if item["type"] == "judge")
        self.assertGreaterEqual(judge_count, 350)
        q514 = next((item for item in items if item["id"] == "514"), None)
        self.assertIsNotNone(q514)
        self.assertEqual(q514["answer"], "滋润嗅觉细胞的分泌物")
        self.assertTrue(import_pdf.check(items, str(TOOLS_DIR / "golden" / "page1.json")))


class TestValidateDataset(unittest.TestCase):
    def test_valid_five_book_dataset_passes(self) -> None:
        errors, summary = validate_dataset.validate_dataset(_sample_books(), _sample_questions())
        self.assertEqual(errors, [])
        self.assertEqual(summary["books"], 5)
        self.assertEqual(summary["questions"], 5)

    def test_single_choice_option_and_answer_validation(self) -> None:
        books = _sample_books()

        short_options = _sample_questions()
        short_options[0]["options"] = ["1954年", "1978年", "1982年"]
        short_options[0]["answer"] = 2
        errors, _ = validate_dataset.validate_dataset(books, short_options)
        self.assertTrue(any("at least 4 options" in err for err in errors))

        out_of_range = _sample_questions()
        out_of_range[0]["answer"] = 4
        errors, _ = validate_dataset.validate_dataset(books, out_of_range)
        self.assertTrue(any("out of range" in err for err in errors))

        bool_answer = _sample_questions()
        bool_answer[0]["answer"] = True
        errors, _ = validate_dataset.validate_dataset(books, bool_answer)
        self.assertTrue(any("out of range" in err for err in errors))

        dup_options = _sample_questions()
        dup_options[0]["options"] = ["1982年", "1982年", "1978年", "1954年"]
        errors, _ = validate_dataset.validate_dataset(books, dup_options)
        self.assertTrue(any("duplicate options" in err for err in errors))

    def test_rejects_bad_book_ref_empty_explanation_and_invalid_judge(self) -> None:
        books = _sample_books()
        questions = _sample_questions()
        questions[0]["bookId"] = "non-existent"
        questions[1]["options"] = ["是", "否"]
        questions[1]["answer"] = "对"
        questions[3]["explanation"] = "   "

        errors, _ = validate_dataset.validate_dataset(books, questions)
        self.assertTrue(any("unknown bookId" in err for err in errors))
        self.assertTrue(any("['对', '错']" in err for err in errors))
        self.assertTrue(any("must be boolean" in err for err in errors))
        self.assertTrue(any("explanation" in err for err in errors))


if __name__ == "__main__":
    unittest.main()

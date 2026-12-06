import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import normalize_quotes, shuffle_options, write_json
from stage1_clean import run_clean
from stage2_select import classify_discipline, run_select
from stage3_mcq import conversion_status, export_batches, import_batches
from stage4_validate import run_validate_and_build


class PipelineTests(unittest.TestCase):
    def test_normalize_quotes(self):
        self.assertEqual(normalize_quotes('"六一居士”是谁的别号?'), "“六一居士”是谁的别号?")
        self.assertEqual(normalize_quotes('被称为"命运交响曲"的是'), "被称为“命运交响曲”的是")
        self.assertEqual(normalize_quotes("获得”环境标志"), "获得环境标志")

    def test_shuffle_options_deterministic(self):
        opts = ["甲", "乙", "丙", "丁"]
        o1, a1 = shuffle_options(opts, 0, "trial-1:1")
        o2, a2 = shuffle_options(opts, 0, "trial-1:1")
        self.assertEqual(o1, o2)
        self.assertEqual(a1, a2)
        self.assertEqual(o1[a1], "甲")
        self.assertEqual(set(o1), set(opts))

    def test_discipline_refinements(self):
        d1, _, _ = classify_discipline("黄河大合唱中的最后一个乐章是什么？", "怒吼吧,黄河")
        self.assertEqual(d1, "history_culture")
        d2, _, _ = classify_discipline("西欧农奴没有以下哪种权利义务？", "定期服兵役")
        self.assertEqual(d2, "history_culture")
        d3, _, _ = classify_discipline("根据《公司法》规定，股份有限公司发起人股份几年内不能转让？", "1年")
        self.assertEqual(d3, "law")

    def test_end_to_end_pipeline_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            curated_dir = root / "curated"

            sample_raw = [
                {
                    "id": "72",
                    "type": "recall",
                    "q": "按照公司法规定，股份有限公司发起人的股份在公司设立几年内不能转让?",
                    "answer": "3年",
                },
                {
                    "id": "72b",
                    "type": "recall",
                    "q": "按照公司法规定，股份有限公司发起人的股份在公司设立几年内不能转让?",
                    "answer": "3",
                },
                {
                    "id": "33",
                    "type": "judge",
                    "q": "刮痧是我国民间传统的简易治疗方法，对吗?",
                    "answer": True,
                },
                {
                    "id": "863",
                    "type": "recall",
                    "q": "我国的南北分界线是：",
                    "answer": "秦岭-淮河",
                },
                {
                    "id": "754",
                    "type": "judge",
                    "q": "夫妻俩同在一亏损企业，工厂能否安排他们同时下岗吗?",
                    "answer": False,
                },
                {
                    "id": "3631",
                    "type": "recall",
                    "q": "我国章回小说的开山作品是：",
                    "answer": "《三国演义》",
                },
            ]
            write_json(raw_path, sample_raw)

            c_res = run_clean(raw_path=raw_path, out_dir=pipe_dir)
            self.assertEqual(c_res["cleanedCount"], 5)
            self.assertEqual(c_res["droppedDups"], 1)

            s_res = run_select(
                out_dir=pipe_dir,
                quotas={"trial": 2, "law": 2, "pol_eco": 2, "history_culture": 2, "geo_env": 2, "sci_tech": 2},
            )
            self.assertGreaterEqual(s_res["selectedCount"], 3)

            e_res = export_batches(out_dir=pipe_dir, batch_size=10)
            self.assertEqual(e_res["pendingCount"], s_res["selectedCount"])
            self.assertEqual(e_res["batchCount"], 1)

            selected = json.loads((pipe_dir / "02_selected.json").read_text(encoding="utf-8"))
            batch_out = []
            for item in selected:
                if item["targetType"] == "judge":
                    batch_out.append({
                        "id": item["id"],
                        "type": "judge",
                        "stem": item["stem"],
                        "options": ["对", "错"],
                        "answer": item["answer"],
                        "explanation": "该说法符合常识与现行权威表述。",
                        "lawVerified": True,
                        "revision": None,
                    })
                else:
                    rev = None
                    ans_text = str(item["answer"])
                    if item["sourceId"] == "72":
                        ans_text = "1年"
                        rev = {
                            "kind": "law",
                            "field": "answer",
                            "before": "3年",
                            "after": "1年",
                            "reason": "2023年修订《公司法》将发起人股份转让限制期定为1年",
                            "basis": "《中华人民共和国公司法》第160条",
                            "basisUrl": None,
                        }
                    batch_out.append({
                        "id": item["id"],
                        "type": "single",
                        "stem": item["stem"],
                        "options": [ans_text, "干扰项B", "干扰项C", "干扰项D"],
                        "answer": 0,
                        "explanation": "本题考察公考高频基础知识点，结合权威出处即可快速排除干扰项。",
                        "lawVerified": True,
                        "revision": rev,
                    })

            write_json(pipe_dir / "batches" / "out" / "batch_001.json", batch_out)
            i_res = import_batches(out_dir=pipe_dir)
            self.assertEqual(i_res["errors"], [])
            self.assertEqual(i_res["imported"], len(selected))

            st = conversion_status(out_dir=pipe_dir)
            self.assertEqual(st["remaining"], 0)

            v_res = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir)
            self.assertTrue(v_res["passed"], v_res["errors"])
            self.assertEqual(v_res["questionCount"], len(selected))
            self.assertEqual(v_res["revisionCount"], 1)

            questions = json.loads((curated_dir / "questions.json").read_text(encoding="utf-8"))
            books = json.loads((curated_dir / "books.json").read_text(encoding="utf-8"))
            self.assertEqual(len(books), 6)
            self.assertEqual(len(questions), len(selected))


if __name__ == "__main__":
    unittest.main()

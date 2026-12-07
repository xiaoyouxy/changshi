import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from common import normalize_quotes, shuffle_options, write_json, write_jsonl
from stage1_clean import run_clean
from stage2_select import classify_discipline, run_select
from stage3_mcq import conversion_status, export_batches, fill_passthrough, import_batches
from stage4_validate import run_validate_and_build


class PipelineTests(unittest.TestCase):
    def test_normalize_quotes(self):
        self.assertEqual(normalize_quotes('"六一居士”是谁的别号?'), "“六一居士”是谁的别号?")
        self.assertEqual(normalize_quotes('被称为"命运交响曲"的是'), "被称为“命运交响曲”的是")
        self.assertEqual(normalize_quotes("获得”环境标志"), "获得环境标志")
        self.assertEqual(normalize_quotes("<<义勇军进行曲>>是哪部电影的主题歌?"), "《义勇军进行曲》是哪部电影的主题歌?")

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
        d3, _, s3 = classify_discipline("根据《公司法》规定，股份有限公司发起人股份几年内不能转让？", "1年")
        self.assertEqual(d3, "law")
        self.assertEqual(s3["history_culture"], 0)

        d4, _, s4 = classify_discipline("下列不适用《产品质量法》的有", "建设工程")
        self.assertEqual(d4, "law")
        self.assertEqual(s4["history_culture"], 0)

        d5, _, s5 = classify_discipline("《中华人民共和国证券法》从何时起开始实行的？", "1999年7月1日")
        self.assertEqual(d5, "law")
        self.assertEqual(s5["history_culture"], 0)

        d6, _, s6 = classify_discipline("《联合国宪章》规定，会员国签订条约应在哪登记？", "在联合国秘书处")
        self.assertEqual(d6, "pol_eco")
        self.assertEqual(s6["history_culture"], 0)

        d7, _, _ = classify_discipline("某行政人员在上班时间擅自离开工作岗位，去协助朋友打架斗殴受害者应该起诉", "该行政工作人员")
        self.assertEqual(d7, "law")

        d8, _, _ = classify_discipline("民间故事《梁祝》突出反映了我国现行《婚姻法》的哪项基本制度？", "婚姻自由")
        self.assertEqual(d8, "law")

        self.assertEqual(classify_discipline("《孙子兵法》的作者是", "孙武")[0], "history_culture")
        self.assertEqual(classify_discipline("小说《包法利夫人》的作者是", "福楼拜")[0], "history_culture")
        self.assertEqual(classify_discipline("古代女子成年行什么礼？", "笄礼")[0], "history_culture")
        self.assertEqual(classify_discipline("属于国家一类保护动物的是", "丹顶鹤")[0], "geo_env")
        self.assertEqual(classify_discipline("中国最热的地方在哪里？", "吐鲁番盆地")[0], "geo_env")
        self.assertEqual(classify_discipline("声音在哪里传播更快？", "固体")[0], "sci_tech")
        self.assertEqual(
            classify_discipline("房地产开发企业应在商品房交付之日起多少天内递交办理产权证资料？", "90天")[0],
            "law",
        )
        self.assertEqual(
            classify_discipline("下列战役中，被陈毅元帅称作“人民群众用小车推出来的”是", "淮海战役")[0],
            "pol_eco",
        )

    def test_clean_near_duplicate_merges(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            sample_raw = [
                {"id": "3383", "type": "recall", "q": "超市保安在什麽情况下可以对顾客进行搜身", "answer": "任何情况下都不行"},
                {"id": "4361", "type": "recall", "q": "超市保安在什么情况下可以对顾客搜身?", "answer": "任何情况下都不行"},
                {"id": "1351", "type": "recall", "q": "名画《最后的晚餐》是谁的作品?", "answer": "达·芬奇"},
                {"id": "1440", "type": "recall", "q": "油画《最后的晚餐》作者是", "answer": "达·芬奇"},
                {"id": "1658", "type": "recall", "q": "“一衣带水”的水是指哪条河流?", "answer": "长江"},
                {"id": "4362", "type": "recall", "q": "成语“一衣带水”中的“水”原意是指", "answer": "长江"},
                {"id": "43", "type": "recall", "q": "“六一居士”是谁的别号?", "answer": "欧阳修"},
                {"id": "1785", "type": "recall", "q": "号“六一居士”的是", "answer": "欧阳修"},
                {"id": "1832", "type": "recall", "q": "“刘三姐”是我国哪个少数民族民间传说中的人物?", "answer": "壮族"},
                {"id": "3534", "type": "recall", "q": "刘三姐是我国哪个民族民间传说中的人物?", "answer": "壮族"},
                {
                    "id": "296",
                    "type": "recall",
                    "q": "设立股份有限公司，应有几个以上发起人?",
                    "answer": "2人以上200人以下，其中须有半数以上的发起人在中国境内有住所",
                },
                {"id": "3884", "type": "recall", "q": "设立股份有限公司应当有几个以上的发起人?", "answer": "5人"},
                {"id": "2248", "type": "recall", "q": "以下节气中哪几个反映了自然界生物的物候现象?", "answer": "惊蛰"},
                {"id": "3781", "type": "multi", "q": "以上节气中哪几个反映了自然界生物的物候现象?", "answer": ["惊蛰", "小满", "芒种"]},
                {"id": "3302", "type": "recall", "q": "成语“信口雌黄”中的“雌黄”原指什么?", "answer": "矿物"},
                {"id": "3771", "type": "recall", "q": '成语"信口雌黄"中的"雌黄"原指:', "answer": "一种石头"},
                {"id": "3496", "type": "recall", "q": "下面哪部名著不是莎士比亚的“四大悲剧”之一?", "answer": "《俄狄浦斯王》"},
                {"id": "3936", "type": "recall", "q": '下列哪一部作品不属于莎士比亚的"四大悲剧"?', "answer": "《罗密欧与朱丽叶》"},
                {"id": "815", "type": "recall", "q": "中外合营企业的注册资本在该企业合营期内不得：", "answer": "减少"},
                {"id": "896", "type": "recall", "q": "中外合资企业在合营期内是否可以减少注册资本", "answer": "不得减少"},
            ]
            write_json(raw_path, sample_raw)

            c_res = run_clean(raw_path=raw_path, out_dir=pipe_dir)
            self.assertEqual(c_res["cleanedCount"], 10)
            self.assertEqual(c_res["droppedExactDups"], 0)
            self.assertEqual(c_res["droppedNearDups"], 10)
            self.assertEqual(c_res["droppedDups"], 10)

            cleaned = json.loads((pipe_dir / "01_cleaned.json").read_text(encoding="utf-8"))
            kept_ids = {item["sourceId"] for item in cleaned}
            self.assertIn("4361", kept_ids)
            self.assertNotIn("3383", kept_ids)
            self.assertIn("296", kept_ids)
            self.assertNotIn("3884", kept_ids)
            self.assertIn("3781", kept_ids)
            self.assertNotIn("2248", kept_ids)
            self.assertIn("896", kept_ids)
            self.assertNotIn("815", kept_ids)

            report = (pipe_dir / "01_clean.report.md").read_text(encoding="utf-8")
            self.assertIn("精确重复 0 题，近重复 10 题", report)

            c_preserve = run_clean(raw_path=raw_path, out_dir=pipe_dir / "preserved", preserve_ids={"3884"})
            self.assertEqual(c_preserve["cleanedCount"], 10)
            preserved_cleaned = json.loads((pipe_dir / "preserved" / "01_cleaned.json").read_text(encoding="utf-8"))
            self.assertIn("3884", {item["sourceId"] for item in preserved_cleaned})

    def test_clean_non_merge_guardrails(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            distinct_raw = [
                {"id": "1304", "type": "recall", "q": "《第九交响曲》(即《合唱交响曲》)的作者是", "answer": "贝多芬"},
                {"id": "2303", "type": "recall", "q": "《第五交响曲》(即《命运交响曲》)的作者是", "answer": "贝多芬"},
                {"id": "1140", "type": "recall", "q": "遗产继承的第二顺序是", "answer": "兄弟姐妹、祖父母、外祖父母"},
                {"id": "2776", "type": "recall", "q": "遗产继承的第一顺序是", "answer": "配偶、子女、父母"},
                {"id": "1852", "type": "recall", "q": "请问在相等分量下，下面哪种食物胆固醇含量最低?", "answer": "兔肉"},
                {"id": "3812", "type": "recall", "q": "请问在相等分量下，下面哪种食物胆固醇含量最高?", "answer": "鹌鹑蛋"},
                {"id": "462", "type": "recall", "q": "目前人类已知的最软的石头是：", "answer": "滑石"},
                {"id": "1463", "type": "recall", "q": "目前人类已知的最硬的石头是：", "answer": "钻石"},
                {"id": "786", "type": "recall", "q": "被称为杏月的月份是：", "answer": "二月"},
                {"id": "1536", "type": "recall", "q": "被称为荷月的月份是：", "answer": "六月"},
                {"id": "2581", "type": "recall", "q": "被称为菊月的月份是：", "answer": "九月"},
                {"id": "1504", "type": "judge", "q": "每年都会发生月食吗?", "answer": False},
                {"id": "4018", "type": "judge", "q": "每年都会发生日食吗?", "answer": True},
                {"id": "859", "type": "recall", "q": "人体最大的器官是", "answer": "皮肤"},
                {"id": "878", "type": "recall", "q": "人体最大的解毒器官是：", "answer": "肝脏"},
                {"id": "301", "type": "recall", "q": "中国农业银行发行的信用卡是：", "answer": "金穗卡"},
                {"id": "1240", "type": "recall", "q": "中国银行发行的信用卡是：", "answer": "长城卡"},
                {"id": "2735", "type": "recall", "q": "中国工商银行发行的信用卡是：", "answer": "牡丹卡"},
                {"id": "365", "type": "recall", "q": "月亮金字塔坐落在哪里?", "answer": "墨西哥"},
                {"id": "1217", "type": "recall", "q": "太阳金字塔坐落在哪里?", "answer": "墨西哥"},
                {"id": "9001", "type": "recall", "q": "我国最长的河流是哪一条?", "answer": "长江"},
                {"id": "9002", "type": "recall", "q": "世界最长的河流是哪一条?", "answer": "尼罗河"},
            ]
            write_json(raw_path, distinct_raw)

            c_res = run_clean(raw_path=raw_path, out_dir=pipe_dir)
            self.assertEqual(c_res["cleanedCount"], len(distinct_raw))
            self.assertEqual(c_res["droppedDups"], 0)

    def test_select_preserves_cached_trial_without_paid_overlap(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            sample_raw = [
                {"id": "1044", "type": "recall", "q": "长篇小说《尘埃落定》的作者是", "answer": "阿来"},
                {"id": "2001", "type": "recall", "q": "我国章回小说的开山作品是：", "answer": "《三国演义》"},
                {"id": "2002", "type": "recall", "q": "《红楼梦》的作者是：", "answer": "曹雪芹"},
                {"id": "3001", "type": "recall", "q": "根据《公司法》规定，股份有限公司发起人股份几年内不能转让？", "answer": "1年"},
                {"id": "3002", "type": "recall", "q": "根据《刑法》规定，拘役的期限一般为：", "answer": "1个月以上6个月以下"},
            ]
            write_json(raw_path, sample_raw)
            run_clean(raw_path=raw_path, out_dir=pipe_dir)

            write_jsonl(
                pipe_dir / "03_mcq_cache.jsonl",
                [
                    {
                        "id": "trial-1044",
                        "bookId": "trial",
                        "sourceId": "1044",
                        "sourceRef": "原题本第 1044 题",
                        "type": "single",
                        "stem": "获得茅盾文学奖的长篇小说《尘埃落定》的作者是谁？",
                        "options": ["阿来", "莫言", "余华", "路遥"],
                        "answer": 0,
                        "explanation": "阿来凭《尘埃落定》获得第五届茅盾文学奖。",
                        "lawVerified": True,
                        "revision": None,
                    }
                ],
            )

            s_res = run_select(
                out_dir=pipe_dir,
                quotas={"trial": 2, "law": 2, "pol_eco": 1, "history_culture": 2, "geo_env": 1, "sci_tech": 1},
                preserve_cached_books=("trial",),
            )
            self.assertEqual(s_res["preservedCachedCount"], 1)
            selected = json.loads((pipe_dir / "02_selected.json").read_text(encoding="utf-8"))
            trial_items = [x for x in selected if x["bookId"] == "trial"]
            paid_items = [x for x in selected if x["bookId"] != "trial"]

            self.assertIn("trial-1044", {x["id"] for x in trial_items})
            self.assertNotIn("1044", {x["sourceId"] for x in paid_items})
            self.assertEqual(
                {x["sourceId"] for x in trial_items} & {x["sourceId"] for x in paid_items},
                set(),
            )

    def test_stage4_cross_book_near_duplicate_guard(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pipe_dir = root / "pipeline"
            curated_dir = root / "curated"

            selected = [
                {"id": "trial-1351", "bookId": "trial", "sourceId": "1351", "sourceRef": "原题本第 1351 题", "needsLawReview": False},
                {"id": "history_culture-1440", "bookId": "history_culture", "sourceId": "1440", "sourceRef": "原题本第 1440 题", "needsLawReview": False},
                {"id": "trial-1304", "bookId": "trial", "sourceId": "1304", "sourceRef": "原题本第 1304 题", "needsLawReview": False},
                {"id": "history_culture-2303", "bookId": "history_culture", "sourceId": "2303", "sourceRef": "原题本第 2303 题", "needsLawReview": False},
            ]
            write_json(pipe_dir / "02_selected.json", selected)
            write_jsonl(
                pipe_dir / "03_mcq_cache.jsonl",
                [
                    {
                        "id": "trial-1351",
                        "bookId": "trial",
                        "sourceId": "1351",
                        "sourceRef": "原题本第 1351 题",
                        "type": "single",
                        "stem": "名画《最后的晚餐》是谁的作品？",
                        "options": ["达·芬奇", "米开朗基罗", "拉斐尔", "毕加索"],
                        "answer": 0,
                        "explanation": "《最后的晚餐》是文艺复兴大师达·芬奇的壁画代表作。",
                        "lawVerified": True,
                        "revision": None,
                    },
                    {
                        "id": "history_culture-1440",
                        "bookId": "history_culture",
                        "sourceId": "1440",
                        "sourceRef": "原题本第 1440 题",
                        "type": "single",
                        "stem": "油画《最后的晚餐》的作者是谁？",
                        "options": ["拉斐尔", "达·芬奇", "米开朗基罗", "梵高"],
                        "answer": 1,
                        "explanation": "《最后的晚餐》由达·芬奇创作于米兰圣玛丽亚感恩教堂。",
                        "lawVerified": True,
                        "revision": None,
                    },
                    {
                        "id": "trial-1304",
                        "bookId": "trial",
                        "sourceId": "1304",
                        "sourceRef": "原题本第 1304 题",
                        "type": "single",
                        "stem": "《第九交响曲》（即《合唱交响曲》）的作者是谁？",
                        "options": ["巴赫", "莫扎特", "柴可夫斯基", "贝多芬"],
                        "answer": 3,
                        "explanation": "贝多芬创作了《第九交响曲》，末乐章加入合唱《欢乐颂》。",
                        "lawVerified": True,
                        "revision": None,
                    },
                    {
                        "id": "history_culture-2303",
                        "bookId": "history_culture",
                        "sourceId": "2303",
                        "sourceRef": "原题本第 2303 题",
                        "type": "single",
                        "stem": "《第五交响曲》（即《命运交响曲》）的作者是谁？",
                        "options": ["肖邦", "海顿", "舒伯特", "贝多芬"],
                        "answer": 3,
                        "explanation": "贝多芬创作的《第五交响曲》因开头动机被称为《命运交响曲》。",
                        "lawVerified": True,
                        "revision": None,
                    },
                ],
            )

            v_fail = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir)
            self.assertFalse(v_fail["passed"])
            self.assertEqual(v_fail["nearDupErrors"], 1)
            report = (curated_dir / "curated.report.md").read_text(encoding="utf-8")
            self.assertIn("跨册近重复检查：阻断 1 对", report)

            write_json(pipe_dir / "02_selected.json", selected[2:])
            v_ok = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir / "ok")
            self.assertTrue(v_ok["passed"], v_ok["errors"])
            self.assertEqual(v_ok["nearDupErrors"], 0)
            self.assertEqual(v_ok["nearDupWarnings"], 0)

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
            self.assertEqual(len(books), 7)
            self.assertEqual(len(questions), len(selected))

    def test_select_include_all_preserves_cache_and_routes_life_pedia(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            sample_raw = [
                {"id": "101", "type": "recall", "q": "长篇小说《尘埃落定》的作者是谁？", "answer": "阿来"},
                {"id": "102", "type": "recall", "q": "根据《公司法》规定，股份有限公司发起人股份几年内不能转让？", "answer": "1年"},
                {"id": "103", "type": "recall", "q": "中国男足首次进入世界杯决赛圈是哪一年？", "answer": "2002年"},
                {"id": "104", "type": "judge", "q": "世界乒乓球锦标赛女子团体冠军奖杯是考比伦杯吗？", "answer": True},
                {"id": "105", "type": "recall", "q": "我国的南北分界线是：", "answer": "秦岭-淮河"},
            ]
            write_json(raw_path, sample_raw)
            run_clean(raw_path=raw_path, out_dir=pipe_dir)

            cached_rows = [
                {
                    "id": "trial-101",
                    "bookId": "trial",
                    "sourceId": "101",
                    "sourceRef": "原题本第 101 题",
                    "type": "single",
                    "stem": "长篇小说《尘埃落定》的作者是谁？",
                    "options": ["阿来", "莫言", "余华", "路遥"],
                    "answer": 0,
                    "explanation": "阿来凭《尘埃落定》获得第五届茅盾文学奖。",
                    "lawVerified": True,
                    "revision": None,
                },
                {
                    "id": "law-102",
                    "bookId": "law",
                    "sourceId": "102",
                    "sourceRef": "原题本第 102 题",
                    "type": "single",
                    "stem": "根据现行《公司法》，股份有限公司发起人股份几年内不得转让？",
                    "options": ["1年", "2年", "3年", "5年"],
                    "answer": 0,
                    "explanation": "现行《公司法》规定发起人股份自成立之日起一年内不得转让。",
                    "lawVerified": True,
                    "revision": None,
                },
            ]
            write_jsonl(pipe_dir / "03_mcq_cache.jsonl", cached_rows)

            s_res = run_select(out_dir=pipe_dir, include_all=True)
            self.assertEqual(s_res["selectedCount"], 5)
            self.assertEqual(s_res["preservedCachedCount"], 2)
            self.assertEqual(s_res["expansionCount"], 0)
            self.assertEqual(s_res["rejectedCount"], 0)

            selected = json.loads((pipe_dir / "02_selected.json").read_text(encoding="utf-8"))
            by_source = {x["sourceId"]: x for x in selected}
            self.assertEqual(len(by_source), 5)
            self.assertEqual(by_source["101"]["id"], "trial-101")
            self.assertEqual(by_source["101"]["bookId"], "trial")
            self.assertEqual(by_source["101"]["targetType"], "single")
            self.assertEqual(by_source["102"]["id"], "law-102")
            self.assertEqual(by_source["102"]["bookId"], "law")
            self.assertEqual(by_source["103"]["bookId"], "life_pedia")
            self.assertEqual(by_source["103"]["id"], "life_pedia-103")
            self.assertEqual(by_source["103"]["targetType"], "recall")
            self.assertTrue(by_source["103"]["passthroughEligible"])
            self.assertEqual(by_source["104"]["bookId"], "life_pedia")
            self.assertEqual(by_source["104"]["targetType"], "judge")
            self.assertTrue(by_source["104"]["passthroughEligible"])
            self.assertEqual(by_source["105"]["bookId"], "geo_env")

            self.assertEqual(json.loads((pipe_dir / "02_expansion_pool.json").read_text(encoding="utf-8")), [])
            self.assertEqual(json.loads((pipe_dir / "02_rejected.json").read_text(encoding="utf-8")), [])
            report = (pipe_dir / "02_select.report.md").read_text(encoding="utf-8")
            self.assertIn("`life_pedia`", report)

    def test_fill_passthrough_routes_only_clean_items_and_preserves_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            raw_path = root / "raw.json"
            pipe_dir = root / "pipeline"
            sample_raw = [
                {"id": "201", "type": "recall", "q": "我国最长的河流是哪一条？", "answer": "长江"},
                {"id": "202", "type": "judge", "q": "太阳系中体积最大的行星是木星吗？", "answer": True},
                {"id": "203", "type": "recall", "q": "下列哪项不属于四大发明？", "answer": "造船术"},
                {"id": "204", "type": "multi", "q": "我国四大名著包含哪些作品？", "answer": ["红楼梦", "西游记"]},
                {"id": "205", "type": "recall", "q": "根据《民法典》，自然人年满多少周岁为完全民事行为能力人？", "answer": "18周岁"},
                {"id": "206", "type": "recall", "q": "短题干", "answer": "测试"},
                {"id": "207", "type": "recall", "q": "中国古代科举制度始于哪个朝代——请作答", "answer": "隋朝"},
                {"id": "208", "type": "recall", "q": "世界最高的山峰是哪座 A.珠穆朗玛峰", "answer": "珠穆朗玛峰"},
                {"id": "209", "type": "recall", "q": "世界面积最大的海洋是哪一个大洋？", "answer": "太平洋"},
            ]
            write_json(raw_path, sample_raw)
            run_clean(raw_path=raw_path, out_dir=pipe_dir)

            original_cached = {
                "id": "geo_env-209",
                "bookId": "geo_env",
                "sourceId": "209",
                "sourceRef": "原题本第 209 题",
                "type": "single",
                "stem": "世界面积最大的海洋是哪一个大洋？",
                "options": ["太平洋", "大西洋", "印度洋", "北冰洋"],
                "answer": 0,
                "explanation": "既有手工单选解析，不能被覆盖。",
                "lawVerified": True,
                "revision": None,
            }
            write_jsonl(pipe_dir / "03_mcq_cache.jsonl", [original_cached])

            run_select(out_dir=pipe_dir, include_all=True)
            f1 = fill_passthrough(out_dir=pipe_dir)
            self.assertEqual(f1["filled"], 2)
            self.assertEqual(f1["filledByType"], {"recall": 1, "judge": 1})
            self.assertEqual(f1["cachedCount"], 3)
            self.assertEqual(f1["remainingForLlm"], 6)

            f2 = fill_passthrough(out_dir=pipe_dir)
            self.assertEqual(f2["filled"], 0)
            self.assertEqual(f2["cachedCount"], 3)
            self.assertEqual(f2["remainingForLlm"], 6)

            cached_by_id = {
                row["id"]: row
                for row in (json.loads(line) for line in (pipe_dir / "03_mcq_cache.jsonl").read_text(encoding="utf-8").splitlines() if line.strip())
            }
            self.assertEqual(cached_by_id["geo_env-209"], original_cached)
            self.assertEqual(cached_by_id["geo_env-201"]["type"], "recall")
            self.assertIsNone(cached_by_id["geo_env-201"]["options"])
            self.assertEqual(cached_by_id["geo_env-201"]["answer"], "长江")
            self.assertEqual(cached_by_id["geo_env-202"]["type"], "judge")
            self.assertEqual(cached_by_id["geo_env-202"]["options"], ["对", "错"])
            self.assertIs(cached_by_id["geo_env-202"]["answer"], True)

            selected = json.loads((pipe_dir / "02_selected.json").read_text(encoding="utf-8"))
            pending_sources = {x["sourceId"] for x in selected if x["id"] not in cached_by_id}
            self.assertEqual(pending_sources, {"203", "204", "205", "206", "207", "208"})

    def test_stage4_validate_mixed_types_7_books_and_separator_guards(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pipe_dir = root / "pipeline"
            curated_dir = root / "curated"

            selected = [
                {"id": "trial-1", "bookId": "trial", "sourceId": "1", "sourceRef": "原题本第 1 题", "needsLawReview": False},
                {"id": "life_pedia-2", "bookId": "life_pedia", "sourceId": "2", "sourceRef": "原题本第 2 题", "needsLawReview": False},
                {"id": "geo_env-3", "bookId": "geo_env", "sourceId": "3", "sourceRef": "原题本第 3 题", "needsLawReview": False},
            ]
            valid_cache = [
                {
                    "id": "trial-1",
                    "bookId": "trial",
                    "sourceId": "1",
                    "sourceRef": "原题本第 1 题",
                    "type": "single",
                    "stem": "中国古代四大发明中最早出现的是哪一项？",
                    "options": ["造纸术", "火药", "指南针", "活字印刷术"],
                    "answer": 0,
                    "explanation": "西汉时期已出现早期造纸术，东汉蔡伦改进造纸工艺。",
                    "lawVerified": True,
                    "revision": None,
                },
                {
                    "id": "life_pedia-2",
                    "bookId": "life_pedia",
                    "sourceId": "2",
                    "sourceRef": "原题本第 2 题",
                    "type": "recall",
                    "stem": "国际奥委会总部位于瑞士哪座城市？",
                    "options": None,
                    "answer": "洛桑",
                    "explanation": "参考答案：洛桑（出处：原题本第 2 题，适用于翻卡自测与考前速览）。",
                    "lawVerified": True,
                    "revision": None,
                },
                {
                    "id": "geo_env-3",
                    "bookId": "geo_env",
                    "sourceId": "3",
                    "sourceRef": "原题本第 3 题",
                    "type": "judge",
                    "stem": "吐鲁番盆地是我国陆地海拔最低的盆地吗？",
                    "options": ["对", "错"],
                    "answer": True,
                    "explanation": "本题为常识判断题，参考答案为「对」（出处：原题本第 3 题）。",
                    "lawVerified": True,
                    "revision": None,
                },
            ]
            write_json(pipe_dir / "02_selected.json", selected)
            write_jsonl(pipe_dir / "03_mcq_cache.jsonl", valid_cache)

            v_ok = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir / "ok")
            self.assertTrue(v_ok["passed"], v_ok["errors"])
            books = json.loads((curated_dir / "ok" / "books.json").read_text(encoding="utf-8"))
            self.assertEqual(len(books), 7)
            self.assertIn("life_pedia", {b["id"] for b in books})

            bad_sep_cache = [
                *valid_cache[:1],
                {**valid_cache[1], "stem": "国际奥委会总部位于哪座城市——瑞士"},
                valid_cache[2],
            ]
            write_jsonl(pipe_dir / "03_mcq_cache.jsonl", bad_sep_cache)
            v_sep = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir / "bad_sep")
            self.assertFalse(v_sep["passed"])
            self.assertTrue(any("原始分隔符" in e for e in v_sep["errors"]))

            bad_choice_cache = [
                *valid_cache[:1],
                {**valid_cache[1], "stem": "国际奥委会总部位于瑞士哪座城市 A.洛桑"},
                valid_cache[2],
            ]
            write_jsonl(pipe_dir / "03_mcq_cache.jsonl", bad_choice_cache)
            v_choice = run_validate_and_build(pipeline_dir=pipe_dir, curated_dir=curated_dir / "bad_choice")
            self.assertFalse(v_choice["passed"])
            self.assertTrue(any("残缺选项标记" in e for e in v_choice["errors"]))


if __name__ == "__main__":
    unittest.main()

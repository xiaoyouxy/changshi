"""把「问->答」格式的题本 PDF 转成题库 JSON，并输出校验报告。

用法: python3 -I tools/import_pdf.py <pdf> <out.json> [--check golden.json]
依赖: pdftotext (poppler)
"""
import json
import re
import subprocess
import sys
from collections import Counter

DROP = [
    re.compile(r"^公考资料.*微信"),             # 页脚水印
    re.compile(r"^常识\s*\d+\s*问([（(]|$)"),
    re.compile(r"^\d{4}-\d{2}-\d{2} .*来源"),    # 分节日期
    re.compile(r"^-\d+-$"),
]
ITEM = re.compile(r"^[,，]?(\d+)\s*\.(.*)")
NEXT_Q = re.compile(r"^(.*)[,，]\s+(.+)$")       # 「答案, 下一问」
NEXT_Q_TIGHT = re.compile(r"^(.*)[,，](.+)$")
ANSWER_SEP = re.compile(r"答[:：]")
NON_ASCII_SPACE = re.compile(r"\s+(?=[^\x00-\x7f])|(?<=[^\x00-\x7f])\s+")
MULTI = re.compile(r"[(（]多选[)）]")
JUDGE_TRUE = frozenset({"对", "正确", "是", "是的", "有", "能", "可以", "会", "要", "属于"})
JUDGE_FALSE = frozenset({
    "错", "不对", "错误", "不是", "否", "没有", "不能",
    "不可以", "不会", "不要", "不需要", "无", "无效", "不合法", "不属于",
})
CONTEXTUAL_JUDGE = frozenset({"无效", "不合法"})


def lines_of(pdf):
    text = subprocess.run(["pdftotext", "-enc", "UTF-8", pdf, "-"],
                          capture_output=True, text=True, check=True).stdout
    for line in text.replace("\f", "\n").splitlines():
        line = line.strip()
        if line and not any(p.search(line) for p in DROP):
            yield line


def group(lines):
    """按行首编号切题。原文编号有重复、缺号和跳号(1899->1990)，所以只要求
    编号离上一题不远，避免把折行的「1.852 公里」当成新题。"""
    items, last = [], 0
    for line in lines:
        m = ITEM.match(line)
        if m and last - 20 <= int(m[1]) <= last + 120:
            last = int(m[1])
            items.append([last, m[2]])
        elif items:
            items[-1][1] += " " + line
    return items


def clean(s):
    s = NON_ASCII_SPACE.sub("", s)
    return re.sub(r"\s+", " ", s).strip().rstrip(",，").strip()


def pairs(n, body, issues):
    body = body.strip().rstrip(",，")
    if "->" in body:
        parts = body.split("->")
        out, q = [], parts[0]
        for mid in parts[1:-1]:
            m = NEXT_Q.match(mid) or NEXT_Q_TIGHT.match(mid)
            if not m:
                issues.append((str(n), f"一行多问但找不到分隔: {clean(mid)[:30]}"))
                return []
            out.append((q, m[1]))
            q = m[2]
        return out + [(q, parts[-1])]
    if "——" in body:
        q, a = body.split("——", 1)
        return [(q, a)]
    if ANSWER_SEP.search(body):
        q, a = ANSWER_SEP.split(body, maxsplit=1)
        return [(q, a)]
    issues.append((str(n), f"没有 -> 或 ——: {clean(body)[:30]}"))
    return []


def split_multi(a):
    parts = [x for x in (clean(y) for y in re.split(r"[,，]", a)) if x]
    if len(parts) <= 1 and "、" in a:
        parts = [x for x in (clean(y) for y in a.split("、")) if x]
    return parts


def parse_judge(q, a):
    if q.endswith("是"):
        return None
    if a in CONTEXTUAL_JUDGE and not re.search(r"[？?]|是否", q):
        return None
    if a in JUDGE_TRUE:
        return True
    if a in JUDGE_FALSE:
        return False
    return None


def to_question(qid, q, a):
    q, a = clean(q), clean(a)
    if MULTI.search(q):
        return {"id": qid, "type": "multi", "q": clean(MULTI.sub("", q)),
                "answer": split_multi(a)}
    judged = parse_judge(q, a)
    if judged is not None:
        return {"id": qid, "type": "judge", "q": q, "answer": judged}
    return {"id": qid, "type": "recall", "q": q, "answer": a}


def parse(pdf):
    """id 用原文编号；原文重号的依次加 b、c、d，一行多问的加 -2、-3。"""
    issues, out, seen = [], [], Counter()
    for n, body in group(lines_of(pdf)):
        seen[n] += 1
        base = str(n) + ("" if seen[n] == 1 else "_bcdefgh"[seen[n] - 1])
        for k, (q, a) in enumerate(pairs(base, body, issues)):
            out.append(to_question(base if k == 0 else f"{base}-{k + 1}", q, a))
    return out, issues, seen


def suspicious(item):
    q, a = item["q"], item["answer"]
    text = a if isinstance(a, str) else "".join(a) if isinstance(a, list) else ""
    if not q or (isinstance(a, (str, list)) and not a):
        return "问或答为空"
    if "->" in q + text or "——" in q + text:
        return "残留分隔符"
    if len(text) > 40:
        return f"答案过长({len(text)}字)"
    if '"' in q + text:
        return "半角引号"
    return None


def report(items, issues, seen):
    rows = [(i["id"], why) for i in items if (why := suspicious(i))]
    types = Counter(i["type"] for i in items)
    missing = [n for n in range(1, max(seen) + 1) if n not in seen]
    dup_nums = sorted(n for n, c in seen.items() if c > 1)
    dup_q = [q for q, c in Counter(i["q"] for i in items).items() if c > 1]
    md = [
        "# 导入报告", "",
        f"- 题目 {len(items)} 条（原文编号最大 {max(seen)}）",
        f"- 类型: " + "，".join(f"{k} {v}" for k, v in types.most_common()),
        f"- 一行多问拆出: {sum('-' in i['id'] for i in items)} 条",
        f"- 原文缺号 {len(missing)} 个，重号 {len(dup_nums)} 个，题干完全重复 {len(dup_q)} 组",
        f"- 解析失败: {len(issues)} 处，可疑: {len(rows)} 条", "",
        "## 解析失败", "", *(f"- {i}: {w}" for i, w in issues), "",
        "## 可疑（需人工看）", "", *(f"- {i}: {w}" for i, w in rows), "",
        "## 原文缺号", "", " ".join(map(str, missing)), "",
        "## 原文重号", "", " ".join(map(str, dup_nums)), "",
        "## 题干完全重复", "", *(f"- {q}" for q in dup_q),
    ]
    return "\n".join(md) + "\n"


def check(items, golden_path):
    golden = json.load(open(golden_path, encoding="utf-8"))
    got = {i["id"]: i for i in items}
    bad = [(g, got.get(g["id"])) for g in golden if got.get(g["id"]) != g]
    for g, i in bad:
        print(f"差异 {g['id']}:\n  期望 {g}\n  实际 {i}")
    print(f"标准答案对照: {len(golden) - len(bad)}/{len(golden)} 一致")
    return not bad


def main(argv):
    pdf, out = argv[1], argv[2]
    items, issues, seen = parse(pdf)
    json.dump(items, open(out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    rep = report(items, issues, seen)
    open(re.sub(r"\.json$", "", out) + ".report.md", "w", encoding="utf-8").write(rep)
    print(rep.split("\n## ")[0])
    if "--check" in argv:
        return 0 if check(items, argv[argv.index("--check") + 1]) else 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

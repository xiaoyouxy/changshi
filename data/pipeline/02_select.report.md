# 阶段 2：学科筛选与分册报告

- 输入清洗池：4502 题
- 精选第一期池：**800 题**（免费体验册 120 题，付费 5 册 680 题）
- 留作第二期扩充池：989 题
- 淘汰池：2713 题
- 需法条核对队列：87 题（已导出至 `02_law_review_queue.json`）
- 目标题型分布：single 729，judge 70，recall 1

## 各册题量分布

| 题册 ID | 名称 | 权限 | 题量 | 需法条核对 | 目标单选 | 目标判断 | 其他 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `trial` | 高频精选体验册 | `free` | 120 | 31 | 113 | 7 | 0 |
| `law` | 法律常识 | `paid` | 150 | 54 | 121 | 28 | 1 |
| `pol_eco` | 政治经济 | `paid` | 110 | 0 | 103 | 7 | 0 |
| `history_culture` | 历史人文 | `paid` | 160 | 2 | 153 | 7 | 0 |
| `geo_env` | 地理国情 | `paid` | 130 | 0 | 120 | 10 | 0 |
| `sci_tech` | 科技生活 | `paid` | 130 | 0 | 119 | 11 | 0 |

## 淘汰原因统计

- `non_core_discipline`：2623 题
- `era_obsolete`：39 题
- `trivial_entertainment_or_lifestyle`：25 题
- `low_exam_relevance`：13 题
- `stem_too_short`：11 题
- `disputed_or_estimated_source`：2 题

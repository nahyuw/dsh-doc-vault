# 论文导读的落库约定

> 进文档库时读。文档库自己的 `AGENTS.md` 是权威，这里是同一套约定的写法说明。

## 1. 一篇论文一篇文档

一篇论文导读就是一篇文档。即使成组阅读（同一主题的 5 篇、一次专题），
也要一篇论文一篇文档——合并写会让每篇的锚点、术语账本、局限判断互相污染。

## 2. 位置：二级目录下的 `papers/`

论文导读放在它所属主题目录的 `papers/` 子目录里：

```
bigdata/model/papers/the-dataflow-model.md
bigdata/model/papers/dbsp.md
bigdata/streaming/papers/xxx.md
```

规则：**用户说「放到二级目录」时，落到该二级目录的 `papers/`**，不要直接放在二级目录根下。
二级目录指领域目录下的主题目录（`bigdata/model/`、`bigdata/streaming/`、`ai/harness/`）。

## 3. 标题：`[发布会议 年份] 论文标题`

- 会议用简写，年份跟在后面：`[VLDB 2015] The Dataflow Model`、`[PODS 2012] Mergeable Summaries`。
- 没有正式发表的（只有 arXiv 预印本）用 `[arXiv <年份>]`。
- 文件名用论文标题的 kebab-case：`the-dataflow-model.md`、`dbsp.md`。

### 常用会议简写

| 领域 | 简写 |
| --- | --- |
| 数据管理 | VLDB（论文集为 PVLDB）、SIGMOD、ICDE、EDBT、DASFAA、ICDT、CIKM、BTW、DEAD、SEVLDB、MOD、DaMoN、TODS、TPDS、VLDB Journal、SIGMOD Record |
| 系统 | OSDI、NSDI、EuroSys、SOSP、OSDI、FAST、USENIX ATC、HotOS、ASPLOS、PLDI、OOPSLA、POPL、ICSE、EuroSys、HiPEAC |
| 信息检索与数据挖掘 | SIGIR、WWW/KDD、WSDM、ICWSM、CIKM |
| 机器学习与 AI | ICML、NeurIPS、ICLR、AAAI、IJCAI、ACL、EMNLP、NAACL、CVPR、ICCV、ECCV、COLT、AISTATS、UAI |
| 理论计算机 | STOC、ICALP、MFCS、LICS、CADE、CSL、CCC、ESA、APPROX |
| 未正式发表 | arXiv |

同一篇论文在不同年份有不同版本时，用正式发表的那一届；
只有预印本版本才用 `[arXiv 年份]`。

## 4. 体裁与归档

| 情形 | genre | `.inbox/` 归档 |
| --- | --- | --- |
| 单篇论文导读 | `explanation` | 需要 |
| 成组论文对比阅读 | `report` | 需要 |
| 以复现与实现细节为主 | `case-study` | 按体裁判定豁免 |

归档文件名：`.inbox/YYYY-MM-DD-<论文-slug>-research.md`，frontmatter 写 `doc:` 指向文章路径。

## 5. 开头与原文的固定样式

- 章节：第一章写成 `# 1 结论与初见印象`（结论在前，初见印象在后，小节连续编号 1.1、1.2…），
  第二层从 `# 2` 开始。
- 论文地址：H1 之后紧跟一行 `**论文地址**：[arXiv:xxxx.xxxxx](…) · [官方 PDF](…) ·
  [DOI …](…)`；有 arXiv 就把 arXiv 放第一个，确实没有预印本写「无 arXiv 预印本」。
- 原文引用：一律写成 `<!-- callout concept|◈ 原文引用 -->` + 空行 + `> 原文行` + 空行 +
  `<!-- /callout -->`。裸的 `>` 引用块在文档站渲染成导语段落（`p.lead`），读者看不出是论文原话。

## 6. 入库前

1. 查 `CATALOG.md`：有没有能容纳这篇的已有文章（扩写优先于新建）。
2. frontmatter 只留 6 个字段：`title` / `tags` / `created` / `updated` / `scope` / `genre`。
3. `scope` 写成两行纯文本：先「覆盖：」后「不覆盖：」，每行约 30 字。
4. 跑 `build_index.py` 与 `validate_assets.py`，全绿再提交。

---
title: "一份规格贯通全链路：OpenCorvus 自述撰写、8 角色独立审稿并交付可交互溯源的系统论文"
description: "一份严格规范驱动的双专家团闭环实录：看 OpenCorvus（GPT-6.2 Sol）盘点自身 740,310 行源码、经 Fact-Checker 拦截返工与 8 角色独立同行审稿，在 Stage 3 单次 52 分 55 秒运行中一次性解决全部 13/13 意见，交付内置 9,061 条可检索主张账本的交互式网页论文与 19 页出版级 PDF。"
locale: "zh-cn"
key: "self-authored-paper"
category: "cases"
order: 1
eyebrow: "研究 · 交互式论文全链路实录"
publishedAt: "2026 年 12 月 8 日"
readingTime: "约 10 分钟阅读"
featured: false
editorial: true
heroImage: "/media/showcase/case-self-paper-html-hero-v2.png"
heroAlt: "OpenCorvus 交付的 6.39 MB 零外部依赖 Distill 风格交互式网页论文首页：四维核心证据卡、左侧固定目录与可点击 C01..CN 主张溯源芯片"
heroCaption: "6.39 MB 零外部依赖 Distill 风格交互式系统论文（支持点击任意 C01..CN 芯片即时检索 9,061 条主张账本），同步配套 TeX Live 2025 编译 19 页双栏出版级 PDF。"
caseHref: "/zh-cn/cases/self-authored-paper/"
caseLabel: "查看完整一手实证档案"
paperHtmlHref: "/papers/self-authored-paper/"
paperPdfHref: "/papers/self-authored-paper/opencorvus-systems-paper.pdf"
paperReviewHref: "/papers/self-authored-paper/review-register.md"
---

大多数 AI Agent 演示都被精心设计成九十秒内收尾：输入一句漂亮的提示词，看侧边栏顺滑地跑完三次工具调用，截一张赏心悦目的代码图，趁复杂问题还没冒头就合上电脑。

但真实的工程与研究工作从不按九十秒的剧本走。真实任务会拉长到几个小时：第二小时写下的结论可能悄悄偏离第一小时算出的 CSV；中途一次网络抖动会把长流式连接直接掐断；而最危险的往往不是报错，而是模型用极其流畅的学术腔，把“请求保留 82 个文件”悄无声息地润色成“已独立验证全部字节不变”。

我们想做一次**没法靠话术蒙混过关的压力测试**。于是，我们在一个干净的隔离项目里，把 OpenCorvus（全链路运行 **`openai/gpt-6.2-sol`**）置于主仓提交 `ae772b1d5af8`（`v0.1.63`）的冻结快照面前，下达了一个既诚实又苛刻的委托：

> **请以中立学术系统论文的标准，写一篇介绍 OpenCorvus 自己的论文。每一条架构断言都必须追溯到真实源码，每一个数字都必须由可复现脚本算出来，用 TeX Live 真实编译出双栏 PDF——然后，把你的成稿交给另一支完全独立的 8 角色审稿专家团，让他们放手挑刺。**

4 小时 34 分钟后——历经 3 个任务、21 个 Agent 会话、2 支内置专家团、一次毫不留情的 Fact-Checker 拦截、一次真实的长程上下文压缩触顶、一次中途 `ECONNRESET` 断网续跑，外加最后一场痛快淋漓的“颜值抢救”——我们拿到的不只是 19 页双栏 PDF，更是一份关于**多 Agent 长程执行究竟如何运转、又会在哪里卡壳**的一手现场记录。

<figure class="story-fig">
  <img src="/media/blog/self-paper-story-arc-zh.svg" alt="4 小时 34 分双专家团自述论文实验的四幕叙事时间轴：第一幕初稿与拦截、第二幕 8 角色独立审稿、第三幕 Camera-Ready v2 闭环、尾声出版级视觉抢救" />
  <figcaption>在 <code>openai/gpt-6.2-sol</code> 上横跨 4 小时 34 分、21 个 Agent 会话的四幕完整轨迹：每一幕都保留精确任务编号、审计产物与真实的运行摩擦。</figcaption>
</figure>

## 写稿之前：先立一份“禁止自夸”的规矩

如果你只丢给大模型一句“帮我写一篇介绍 OpenCorvus 的论文”，结果几乎是注定的：洋洋洒洒十几页正确的废话、连线随意的装饰性架构图、似是而非的提升倍率，外加几条看着像真论文的编造引文。

为了让这篇论文绝不沦为“自我吹嘘的宣传册”，我们先用确定性脚本从主仓 `HEAD` 冻结了一份只读一手证据目录 `./sources/`：**11 个包**、**740,310 行源码**、**310,055 行测试**、**9 个 SQLite 迁移**、**21 份架构规范**、**71 个内置工具**、**87 个模型 Provider / 2,579 个目录模型**、**13 个就绪与 14 个规划渠道**，以及 **119 个打包目录专家团（共 677 个专业角色）**。同期封存的还有冻结版 AutomationBench 评测数据（`landing-benchmark.ts`）、此前 5 小时上下文压缩研究的已验收导出表（`28,800` 组离线结果），以及 4 个已完成生产案例实录。

在需求书 `PAPER_BRIEF.md` 里，我们钉死了一条不可退让的红线：**四层证据绝不混池**——静态源码盘点（Tier A）、冻结 AutomationBench 报告通过率（Tier B）、离线轨迹压缩复算（Tier C）与精选实跑案例（Tier D）各自回答不同问题；所有数值必须由 `reproduce_metrics.py` 自动产出，并写入 `claim-ledger.json`，让正文中每一个主张编号（`C01..CN`）都能一键回溯到源文件与公式。

## 第一幕：18 页初稿诞生，以及系统第一次说“不”

第一阶段在 **`builtin/research-studio`**（`tsk_g00VdDGPWx00bCvKjdAL`）上启动。角色分工的价值几乎在第一分钟就显现出来。

`research-studio-researcher` 与 `research-studio-analyst` 并没有急着动笔写摘要，而是先花了半小时通读 21 份架构规范与源码目录，写出近 60 KB 的确定性核算脚本 `reproduce_metrics.py`，把所有压缩均值、置信区间和 Holm-Bonferroni 校正逐项复算入账，生成 `repo-metrics.json`、`empirical-tables.json` 与巨量主张账本 `claim-ledger.json`。直到第一轮独立 `research-studio-fact-checker` 放行后，`research-studio-writer` 才开始撰写 9 大章节、绘制 5 张矢量图、调用本机 TeX Live 2025 编译 PDF，并构建零依赖独立 HTML 阅读版。

跑到第 90 分钟时，工作区里已经躺着一份 18 页双栏 PDF、12,701 词正文、零未定义引用的漂亮初稿。换作普通的单循环 Agent，这里大概已经弹出绿色烟花宣布“圆满完成”了。

但编排器把第 68 版草稿送进了第二轮 **`research-studio-fact-checker`** 独立复核。十分钟后，返回的不是掌声，而是一盆冷水：

> **“第 68 版未能通过零误差事实核验门禁。结构化审计记录了 7 项已核实发现、4 处必须修正项与 3 处未解缺口。”**

有意思的是，Fact-Checker 拦下的并不是加减乘除算错，而是**话术滑坡**：正文写“混合策略取得全部可用综合均值第一”，但导出表里只有 4 种策略具备按预算拆分的长程均值，必须明确限定为“四策略可重建均值”；正文讲终态重开案例时，必须区分“操作员要求保留 82 份文件”与“独立验证了全部字节”；甚至在核对 AutoGen 会议 PDF 时，远端返回了 HTTP 403，核验员干脆拒绝宣称字节级核对了会议版，而是老老实实记下“依据作者预印本完成核验”。

编排器随即打回重写。`research-studio-writer` 删掉了架构图中未经规范授权的隐含连线、收窄了图注并重新编译；随后修复稿与增量引文复核双双顺利结算（`terminal/completed`）。

紧接着，一次真实的长程运行边界出现了：连续编排近三小时后，第一阶段编排器在同源上下文压缩后试图一次性读入两份庞大的 worker 回执，单轮触发了 500K 上下文窗口溢出，任务在临门一脚停在了 `failed`。我们没有删档重来假装无事发生——相反，我们把这段真实溢出原封不动写进了案例档案，因为承认边界本身就是系统论文的底线。

## 第二幕：把自己的论文送上 8 角色独立审稿席

拿着这份冻结的 18 页初稿，我们在隔离环境中安装了另一支完全独立的内置专家团——**`builtin/academic-paper-review`**，正式启动第二阶段只读同行审稿（`tsk_g00VdDzt2f006L1UMTWJ`）。

这支专家团不是泛泛而谈的“请帮我润色”，而是按顶会审稿流程拆出 **8 个独立角色**：审稿章程规划师、文献版图审查员、新颖性审查员、逻辑论证审查员、方法与事实复算员（独立重写了 `recalculate.py` 验算全部数字）、引文与幻觉审计员、呈现质量审查员（真实跑了 `1440px` 桌面端与 `390px` 移动端渲染探针），以及负责在不抹平分歧的前提下汇总总台账的整合编辑。

<figure class="story-fig">
  <img src="/media/showcase/case-self-paper-review-dark-zh.png" alt="OpenCorvus 极简暗色工作台展示阶段 2 Academic Paper Review 独立同行审稿完成态，右侧交付栏完整列出 11 份审计文件" />
  <figcaption>OpenCorvus 工作台内的第二阶段现场：<code>builtin/academic-paper-review</code>（<code>openai/gpt-6.2-sol</code>）全部 7 位专业审稿人与整合编辑协同完成 11 份可溯源审计文件并绿色封版。</figcaption>
</figure>

审稿跑到第 29 分钟——恰好在 7 位并行审稿人全部交卷、即将进入整合编辑的那一刻——一条瞬时 TCP `ECONNRESET` 掐断了连接。好在 OpenCorvus 的每个已完成会话与结算产物都持久化在本地 SQLite 中，发送一条恢复指令后任务无缝切入 Epoch 2，11 分 40 秒后整合编辑便交付了 `review/review-register.md` 并绿色封版（`completed`）。

打开这份审稿总台账的瞬间，你很难不联想到 SOSP 审稿人那种既冷静又犀利的笔锋：

- **0 条 CRITICAL 违规**：在全部已核查的数值、源码与引文中，未发现任何虚构参考文献或学术诚信问题；
- **8 条 MAJOR 实质性意见（`R01–R08`）**，条条打在要害上：
  - **`R01`（重开保真的精确口径）**：不得暗示 82 份 v1 文件均经过独立全量字节比对，必须如实写明“操作员请求保留 + 历史审计执行了 9 项不可变引用核查并审阅了生成方比对记录”；
  - **`R04`（AutomationBench 因果边界）**：必须把 `8.07%` 与 `34.00%`（`+25.93 pp`、`4.21×` 倍率）明确标注为**报告严格通过率**而非因果增益，且 `N=100` 仅属于冻结样本块，与 4 项官方 held-out 参考值（`19.63%–30.44%`）彻底隔离；
  - **`R05`（补齐最相近的同行评审工作）**：收紧 Table 1，用 `NE`（所引论文未确立）替代含糊对比，并补入同行评审文献 **Durable Functions**（`DOI: 10.1145/3485510`）与 **in-toto**（USENIX Security 2019）；
  - **`R06`（绝不掩盖分歧记录）**：首次提及时即声明 4 个实跑案例属于精选委托展示、非可靠性抽样，并显式保留未入选案例 `tank-battle.mdx` 中 `242 通过` 与 `241 通过 / 1 失败` 的记录分歧；
  - **`R07`（同模型自审透明披露）**：在署名与引言第一段即坦承撰写与审稿共享 `openai/gpt-6.2-sol`、OpenCorvus 框架与冻结语料，绝不把角色隔离包装成外部人类盲审。
- **5 条 MINOR 呈现与复现打磨（`R09–R13`）**：补齐 Figure 4 的刻度锚点、在 Figure 2 明确区分源码行与覆盖率、按 `1→5` 展示顺序重排图号、统一 BibTeX 会议录格式，并发布实测通过的 `artifact-manifest.json`。

## 第三幕：Camera-Ready v2 闭环，以及一场坦诚的“颜值抢救”

第三阶段（`tsk_g00VdEAlEj00TaEbCJOl`）在干净的上下文窗口中重启 `builtin/research-studio`，目标极其聚焦：**逐条解决全部 13 项审稿意见（`R01–R13`）、写出正式的点对点作者回复信 `paper/revision-response.md`、重编双形态论文、通过独立复核与新鲜浏览器视觉检查。**

52 分 55 秒后，第三阶段绿色封版（`completed`）：54 条文件修改记录、右侧栏完整沉淀 **42 项可下载交付物**，独立复核确认零数值与引文回归。

<figure class="story-fig">
  <img src="/media/showcase/case-self-paper-pdf-arch-v2.png" alt="编译版 PDF 第 5 页内嵌矢量 Figure 1 系统架构图与 Figure 2 主仓量化图，以及第 17 页 Figure 5 AutomationBench 隔离对比与实录案例" />
  <figcaption>TeX Live 2025 编译版 PDF 第 5 页与第 17 页：每一处架构分层、主仓统计与基准口径都与一手证据层精确对应。</figcaption>
</figure>

故事到这里本来已经足够硬核——但当我们把编译出来的 PDF 摊开细看时，忍不住冒出了一句所有工程师都懂的大实话：**“内容挑不出毛病，但这排版和图表也太丑了，抢救一下！”** 默认的 Computer Modern 字体、标题第二行孤零零挂着一个单词 `Work`、每段末尾一长串刺眼的黑色上标 `C01 C02 C03...`，还有挤满密密麻麻文字、几乎看不出趋势的纯文本表格图。

于是我们决定做一次**零数值改动的出版级视觉重构**——保留全部经审稿核验的文字、数字、表格与 `R01–R13` 边界，只升级排版与信息设计：

- **LaTeX 排版跃升**：换用 **Libertinus Serif + Libertinus Sans + Inconsolata** 字体组合，加入深蓝-青绿双色品牌顶栏、均衡双行标题、左侧强调条浅灰摘要卡与 4 维核心 KPI 概览条；把刺眼上标收束为低噪冷灰等宽标号 `[C01·C02·C06·C11]`，为全部 `booktabs` 表格增加浅蓝表头着色，重新编译出 **19 页出版级双栏 PDF（0 未定义引用）**。
- **重绘全部 5 张矢量出版图**：直接从冻结的 `repo-metrics.json` 与 `empirical-tables.json` 重绘 SVG 与真矢量 PDF。最直观的变化在 Figure 4——它从一张密密麻麻的文字表蜕变为**多系列收敛折线图 + 色彩编码 150 轮失效热力矩阵**，`Hybrid Salience-Pointer` 在 4K/8K 预算把三类错误全部压到翠绿 `0.00` 的对比一秒入眼。
- **Distill 风格独立 HTML 论文**：将 6.39 MB 零外部依赖交互式 HTML 升级为暖白纸面（`#FAF9F6`）、极简出版刊头、4 张核心证据卡片、悬浮左侧目录与药丸式可点击 Claim Ledger 芯片。

<figure class="story-fig">
  <img src="/media/showcase/case-self-paper-fig4-v2.png" alt="重绘后的 Nature 级 Figure 4：多系列收敛折线图配色彩编码 150 轮失效热力矩阵" />
  <figcaption>独立 HTML 论文中的重绘 Figure 4：翠绿零误差格（<code>0.00</code>）与警示红基线失效（<code>4.00–6.00</code>）形成鲜明对比，同时完整保留第二阶段审稿要求的全部口径注解（4/6/8 策略范围、每格 80 条轨迹与 <code>NR</code> 标记）。</figcaption>
</figure>

<figure class="story-fig">
  <img src="/media/showcase/case-self-paper-ledger-v2.png" alt="交互式 HTML 论文内置的 Claim Ledger 溯源检索界面：支持按关键词与 A/B/C/D 证据层级筛选 9,061 条主张，展开即见源码路径与行号锚点" />
  <figcaption>内置 9,061 条主张的交互式 Claim Ledger：在浏览器中离线即时搜索、按 Tier A–D 筛选并一键展开任意主张的精确源码行号、核验口径与边界声明。</figcaption>
</figure>

## 这场四个半小时的实验，真正教会了我们什么

看着 21 个 Agent 会话在四个半小时里反复盘点、争论、被拒、断线续跑再修订自己的系统论文，有三件事比任何跑分数字都更令人印象深刻：

1. **持久化的“权责账本”，比单纯拉长上下文更关键。** 即便 `openai/gpt-6.2-sol` 拥有 50 万 Token 上下文，第一阶段编排器依然在同时吞下两份巨型回执时撞上了压缩墙。真正兜住整个长程流水线的，不是更长的窗口，而是每一条已接受输入、每一次专家结算与每一份审计产物都带着唯一身份持久化在 SQLite 中——哪怕连接被 `ECONNRESET` 掐断，已完成的工作也无需重猜、无需重跑。
2. **即便共享同一模型，角色隔离依然能抓出真实的“过度宣称”。** 撰写与审稿都在 `openai/gpt-6.2-sol` 上运行，但独立的 `academic-paper-review` 专家团依然挑出了 13 项扎实的范围、文献与呈现缺陷（`R01–R13`）。它不能替代外部人类同行盲审——论文第一页就直白写明了这一点——但它证明：结构化的独立审查契约，能把交付稿进入人类视野前的认知底线抬高一大截。
3. **如实记录失败与拦截，比完美无瑕的宣传片更有说服力。** 整个过程中最让我们对 OpenCorvus 产生信任的瞬间，并不是最后跳出的绿色 `Completed` 徽章，而是 `research-studio-fact-checker` 拒绝放行第 68 版的那一刻、引文审计员拒绝为 HTTP 403 会议 PDF 背书的那一刻，以及论文宁可保留 `242` 与 `241/1` 的记录分歧也不删掉那行数据的那一刻。

长程 AI 工作不会因为“假装从不出错”而变得可信。只有当每一句主张都能溯源到文件、每一次交接都留有回执、每一位审查者都有权说“不”，并且最终成品清晰优雅到人类几分钟就能一眼核验时，它才真正配得上托付。

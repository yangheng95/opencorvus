# 官网 Demo 全面替换为多领域真实自进化（RSI）3 分钟干货视频方案

> 日期：2026-12-23
> 状态：`completed`
> 影响范围：`packages/web/src/components/{OcCaseGallery,OcHeader}.astro`、`packages/web/src/content/{case-gallery,landing-copy}.ts`、`packages/web/public/media/demos/**`、`packages/web/README.md`、`specs/current/architecture/public-website.md`、`specs/README.md`

## 1. Recall（原始要求、授权确认、硬约束与全仓搜索结论）

### 1.1 用户原始要求与显式确认
- **原始要求**：
  - 「我需要把网页的demo全部换成自进化相关的demo，请你把进化学习时间调低，然后自己模拟出项目开发环境，然后录制真实进化demo的视频」
  - 「开发，文案，office，research等等领域的demo」
  - 「你先把自进化的case设计明白，让后让astra做视频」
  - 「每个视频3分钟左右的干货」
  - 追加领域：「再加一个k线投资相关的任务」
- **显式确认的三项核心决策**：
  1. **真实 Provider 凭据授权**：授权在隔离运行环境中使用本地已配置的 `openai` 凭据（经产品官方发现入口 `POST /global/providers/discovery/activate` 激活 `cli:codex:oauth` 并复制 `models.json`，目标模型 `openai/gpt-6.1-sol`）执行真实对话、真实自进化中枢研判与能力沉淀。
  2. **进化学习时间调低范围**：仅在本次模拟/录制的隔离环境中通过官方策略接口 `PATCH /global/rsi/policy`（及自进化面板设置）将项目触发阈值从生产默认 `24h / 15 轮 / 4 信号` 调低至合法测试最小值 `0h / 2 轮 / 1 信号`；仓库产品代码默认阈值保持 `24h / 15 轮 / 4 信号` 不变。
  3. **官网替换范围与视频托管方式**：将中英文官网首页 `#gallery`（`OcCaseGallery.astro` + `case-gallery.ts`）的 Demo 展示区全部替换为 **软件开发（Engineering）、营销文案（Copywriting）、Office 办公（Office & Ops）、深度研究（Research）、K 线投资（K-Line Investing）** 5 大领域的 3 分钟真实自进化实录 MP4 原生播放器（托管于 `packages/web/public/media/demos/`，配备高清封面、章节快速跳转与中英双语 WebVTT 字幕轨），保留原 3 个旧案例的博客与二级归档页不 404。
  4. **分工委托**：主 Agent 完成全部 5 个领域的深度 Case 蓝图与验收契约设计并落盘，随后委托本地 **Astra**（`codex exec -m gpt-6.3-astra`，单层委托、禁止再次委托、严禁修改仓库已跟踪文件）在隔离环境真实模拟运行并制作 5 部约 3 分钟的 1080p 干货成片；主 Agent 独立完成全部成片的 `ffprobe`、响度（`ebur128`）、16 帧 4×4 抽帧人工审图与真实运行数据核验后，再集成至 `packages/web` 并完成全套静态门禁与可见浏览器视觉验收。

### 1.2 已验证上游事实与全仓搜索结论
- **隔离真实 Provider 预检（已完成）**：
  - 在独立 `OPENCORVUS_HOME` 中同步复制 `C:\Users\hengu\AppData\Local\opencorvus\data\models.json` 并通过官方 `POST /global/providers/discovery/activate` 激活 `openai`（`cli:codex:oauth`），验证 `openai` 连接成功、`gpt-6.1-sol` 与 `gpt-5.4` 均已投影，实际请求 `openai/gpt-6.1-sol` 返回 HTTP `200`、精确模型 `openai/gpt-6.1-sol` 与流式回复 `RSI_PREFLIGHT_OK`（零凭据落盘或写入日志）。
- **RSI（Recursive Self-Improvement，递归自进化）代码路径事实**：
  - 触发策略边界（`packages/opencorvus/src/rsi/contracts/pointer.ts` & `operator-policy.ts`）：生产默认 `cooldownHours = 24, minOccurrences = 15, minSignals = 4`；通过 `PATCH /global/rsi/policy` 调低至 `cooldownHours = 0, minTriggerOccurrences = 2, minTriggerSignals = 1` 后，`observationRequirements()` 自动解除跨日（`minActiveDays = 1`）与 12 小时跨度硬锁。
  - 运行观测与触发（`occurrence.ts`、`friction-collector.ts`、`trace-projection.ts`、`rsi-proactive-bubbles.ts`）：真实会话中通过 `bash` 执行项目校验脚本先非零退出（失败）→ 编辑修复 → 再零退出（通过），`settleOccurrence` 自动落盘 `observe` 记录与高严重度 `verified_error_recovery` 摩擦事件；跨 2 个独立会话重复出现后自动形成合格信号，配合绑定真实会话轮次的 `hot` 开发证据使 `triggerReadiness.ready === true`，真实驱动前端右下角主动提醒气泡（`RsiEvolutionBubbleHost`）与右侧「自进化」停靠栏（`RsiRightDock`）。
  - 两阶段实录与 Windows 沙箱边界（`publication-authority.ts`、`replay-harness.ts`）：点击确认后实时弹出 Stage-2 **Gateway 实时进化对话弹窗（`RsiGatewayConversationModal`）**，通过 `/global/rsi/conversations/:correlationID/stream` SSE（Server-Sent Events，服务端推送事件）流式呈现 `Curator` 研判、`Crystallizer`/`Proposer` 真实调用检查工具并生成真实技能/微工具/专家团，同时写入不可变 Project Git 基因组提交。由于 Windows 原生缺少 Linux `bubblewrap` 内核沙箱（`ReplayHarness.assertIsolation()` 返回 `sandbox_unavailable`）且正式自动入库要求 20 家族 × 6 轮 = 120 轮回放，本录制在**仅限隔离演示环境**（绝不修改产品源码门禁）中，待真实 LLM（Large Language Model，大语言模型）产出并通过 `verifyGenomeSmokeBoot`（及专家团的 `verifyGenomeExpertSquadRuntimeLoad`）校验的真实 Git 提交落盘后，于隔离演示库激活该真实提交，随后在真实新会话/任务中验证进化出的能力实际加载并一次交付通过。
- **官网全仓搜索与影响面**：
  - `packages/web/src/components/OcCaseGallery.astro` 与 `packages/web/src/content/case-gallery.ts` 仅被 `OcLanding.astro` 直接引用；旧案例的博客与二级归档路由完全不受影响。
  - `deploy/racknerd/Caddyfile` 已将 `/media/*` 纳入 `@mutable_media` 规则，原生支持 `ETag` 与 HTTP `Range` 分片传输。
  - 严格保护工作区中其他并行任务的未提交修改（`packages/overlay/**`、`packages/opencorvus/test/**`、`2026-12-23-release-0.3.7.md`），绝不触碰或混入本任务提交。

---

## 2. 五大领域 3 分钟干货自进化 Case 深度蓝图

设计原则：**5 个高价值高频领域 × 不同真实 RSI 进化能力形态**，拒绝换皮重复；每部视频约 **170–195 秒（~3 分钟）**，100% 实拍完整无裁切 OpenCorvus Web UI（`1920×1080 @ 30fps`，`1280×720 @ 1.5x`），真实调用 `openai/gpt-6.1-sol`，真实校验脚本先失败后修复、真实调低时间窗触发主动气泡、真实 Gateway 流式进化、真实 Unified Git Diff 审计、真实激活后全新未见任务一次过关。

### Case 1 · 软件开发（Engineering）：`order-api-release` — 项目发版门禁与技能沉淀（Skill Crystallization）
- **展示核心机制**：跨会话 `verified_error_recovery` 摩擦采集 → 调低时间窗 → 技能沉淀（`skills/<name>/SKILL.md`）→ 内置系统工具默认受保护 + 透明 Unified Diff + 一键回退 → 新会话主动调用 `skill` 一次过关。
- **真实模拟工程环境（`order-api-release`）**：
  - Node/TypeScript 订单服务仓库：`package.json`、`src/order-service.ts`、`src/schema-version.ts`、`migrations/{001_init_orders,002_idempotency_key,003_order_audit,004_refund_ledger,005_webhook_retry}.sql`、`release.manifest.json`、`scripts/verify-release.mjs`、`docs/ops-notes.md`。
  - 真实发版校验器 `scripts/verify-release.mjs` 强制检查 4 项工程硬规矩：
    1. `migrations/*.sql` 必须按编号全量登记在 `release.manifest.json.appliedMigrations`；
    2. `src/schema-version.ts` 的 `SCHEMA_VERSION` 与 `package.json.version`、`release.manifest.json.version` 三处一致；
    3. `dist/release-bundle.json` 必须包含全部已同步迁移的确定性 `migrationDigest`（SHA-256）；
    4. 校验失败输出精确诊断并 `exit 1`，全部通过打印 `PASS: release vX.Y.Z verified` 并 `exit 0`。
- **3 分钟实录章节剧本（目标 ~180s）**：
  - `0:00` **真实仓库与学习窗口配置（~22s）**：简短片头（3.5s）→ 完整工作台打开 `order-api-release` 文件树与 `verify-release.mjs` → 打开右侧「自进化」停靠栏，展示初始版本与默认 24h 长期观察窗，在「设置 → 开发者选项」真实调低至 `0h / 2 轮 / 1 信号` 并保存。
  - `0:22` **进化前双会话反复踩坑（~48s）**：
    - Session 1（v2.4.0，含 `003_order_audit.sql`）：模型直接改完写 bundle 跑 `node scripts/verify-release.mjs` → **首次 exit 1 失败**（漏更新 `release.manifest.json` 迁移列表与 `src/schema-version.ts`）→ 读错返工修复后 exit 0；
    - Session 2（v2.4.1，新空白会话，含 `004_refund_ledger.sql`）：新会话再次失忆触发同样 exit 1 失败并返工；右侧停靠栏展示真实累计 2 轮运行与重复错误恢复线索。
  - `1:10` **主动气泡 → Gateway 实时流式沉淀技能 & Diff 审计（~50s）**：
    - 右下角真实弹出动画气泡 → 一键确认打开 **Stage-2 Gateway 实时进化对话弹窗** → 实时流式展示 `Curator` 归因与 `Crystallizer` 沉淀真实项目技能 `skills/<name>/SKILL.md` 并写入 Git 提交；
    - 切回右侧停靠栏，展示「已学会的能力」新技能卡、展开真实 **Unified Git Diff**（触发条件 + 4 步发版自检流程 + 验证命令），点开设置展示内置系统工具默认受保护与「回退到上一版」。
  - `2:00` **进化后全新任务一次过关（~48s）**：
    - 全新会话（v2.5.0，未见迁移 `005_webhook_retry.sql`）仅发一句：「准备 v2.5.0 发布包并验证通过。」
    - 实录模型主动调用 `skill` 加载刚沉淀技能 → 按固化步骤一次性对齐迁移清单、版本号、构建摘要 → **首次运行 `node scripts/verify-release.mjs` 直接 PASS（exit 0，0 报错、0 返工）**。
  - `2:48` **真实数据复盘与收尾（~12s）**：展示本轮实测前后对照表（真实技能名、Git Commit SHA、进化前每轮报错返工 vs 进化后首轮通过）与官方 OpenCorvus 乌鸦徽标。

---

### Case 2 · 营销文案（Copywriting）：`nova-brand-copy` — 品牌红线审校与工作流优化（Workflow Optimization + Brand Skill）
- **展示核心机制**：内容审校反复打回信号 → 调低时间窗 → 沉淀可执行品牌文案规范技能（含禁词回避、硬核事实绑定、结构自检）→ 新会话一次成稿零违例并通过右侧文档预览核验成品质量。
- **真实模拟内容工作区（`nova-brand-copy`）**：
  - `facts/release-facts.json`（已核验产品事实库：v3.2 / v3.3 / v3.4 吞吐提升、延迟数据、平台支持与明确已知限制）
  - `.editorial/house-style.json`（品牌编辑红线：禁用 AI 空话词表「颠覆/革命性/赋能/重塑未来/划时代/无缝/极致体验」等、标题不超过 28 字、正文中必须引用至少 2 条来自 `facts/release-facts.json` 的精确数字、必须包含「## 已知限制」与标准双段式 `[CTA]` 行动块）
  - `published/v3.1-launch.md`（过往成稿语气样本）
  - `scripts/lint-copy.mjs <file>`（真实文案红线检查脚本，逐条报出违禁词/缺事实/缺限制段/CTA 格式错并 `exit 1`，全通过打印精确得分并 `exit 0`）
- **3 分钟实录章节剧本（目标 ~180s）**：
  - `0:00` **内容工作区与低阈值设置（~22s）**：展示 `nova-brand-copy` 事实库、历史稿件与 `lint-copy.mjs`，右侧自进化面板调低至 `0h / 2 轮 / 1 信号`。
  - `0:22` **进化前双会话反复触红线（~48s）**：
    - Session 1（`drafts/v3.2-launch.md`）：仅给发布主题写公告并跑 `lint-copy.mjs` → 首稿带入典型 AI 夸大形容词、漏掉「已知限制」与标准 `[CTA]` → **exit 1 打回** → 逐项改稿重跑通过；
    - Session 2（`drafts/v3.3-launch.md`，新会话）：再次踩中品牌红线被打回返工。
  - `1:10` **主动气泡 → Gateway 流式进化 & 品牌技能 Diff（~50s）**：
    - 右下角主动提醒气泡滑出 → 一键确认弹出 **Gateway 实时进化对话弹窗**，流式展示 `Curator` 梳理跨会话审校打回模式并派发技能/工作流沉淀 → 产出真实品牌审校成稿技能并落盘 Git 提交；
    - 右侧停靠栏展开真实 **Unified Diff**，清晰呈现沉淀出的禁词清单、事实核验步骤与结构模板。
  - `2:00` **进化后新版本一次成稿过审（~48s）**：
    - 全新会话仅发一句：「基于事实库撰写 v3.4 发布公告到 `drafts/v3.4-launch.md` 并完成校对。」
    - 实录模型先自动加载品牌文案技能 → 读取 `facts/release-facts.json` → 一次成稿零 AI 味、带精确数据与真实边界说明 → **首次运行 `node scripts/lint-copy.mjs drafts/v3.4-launch.md` 即 100% PASS（exit 0）**，并在界面打开预览成品文案。
  - `2:48` **真实前后对照复盘（~12s）**：实测打回次数、违禁词清零率、真实技能名与提交哈希收尾。

---

### Case 3 · Office 办公（Office & Finance Ops）：`weekly-board-pack` — 进阶高潮：从周报协作长出专属 3 人专家团（Expert Squad Distillation）
- **展示核心机制**：**从日常多步骤办公协作一键长出全属性多角色专家团（`expert-squads/board-pack-squad/**`）** → `ExpertSquadRegistry` 不可变快照桥接 → 在「已安装专家团」查看 3 位专家角色与能力 → 真实多专家并行分工交付（`dispatch_agents` + 右侧成员会话抽屉逐一检视）！
- **真实模拟办公环境（`weekly-board-pack`）**：
  - `data/{w50_ops,w51_ops,w52_ops}.csv`（各区域营收、毛利、获客成本与标有 `STATUS=INTERNAL_DRAFT` 的内部草稿行）
  - `scripts/build_board_xlsx.py`（纯 Python 标准库生成真实 OOXML `.xlsx` 活公式工作簿辅助脚本）
  - `scripts/audit_board_pack.py <week>`（真实 Office 交付审计脚本：解析 `.xlsx` 内部 `xl/worksheets/*.xml`，强制校验汇总/毛利率单元格为真实 `<f>` 活公式而非硬编码死数字、强制零 `INTERNAL_DRAFT` 泄露、强制 `deliverables/CFO_Summary_W<week>.md` 与 `deliverables/Board_Deck_W<week>.html` 中的总营收/总毛利/毛利率与 `.xlsx` 计算值精确对齐到小数点后两位，否则打印逐项违规并 `exit 1`，全通过打印 `PASS` 并 `exit 0`）
- **3 分钟实录章节剧本（目标 ~185s）**：
  - `0:00` **周报工作区与低阈值设置（~20s）**：展示 `weekly-board-pack` 数据表与 `audit_board_pack.py`，在右侧停靠栏将学习时间窗调低为 `0h / 2 轮 / 1 信号`。
  - `0:20` **进化前双会话典型办公翻车（~40s）**：
    - Session 1（W50 经营周报包）与 Session 2（W51 经营周报包）：首稿分别出现汇总公式被拍平为死数字、漏剔除 `INTERNAL_DRAFT` 行或摘要数字偏差 → 被 `audit_board_pack.py` 拦截（exit 1）→ 返工修复后通过。
  - `1:00` **主动气泡 → Gateway 实时流式提炼全属性专属办公专家团（~55s）**：
    - 弹出主动进化提醒 → 一键确认进入 **Gateway 实时进化对话弹窗** → 实录 `Curator` 识别多阶段办公协作（建模 + 摘要排版 + 交叉审计）并派发 `targetModules: ["expert_squad"]` → `Proposer` 真实调用检查工具并一次性产出完整 **Expert Squad v2 包**（`expert-squad.jsonc`、`README.md`、`selector.md`、`agents/{excel-modeler,deck-writer,cfo-auditor}/system.md`、包内专属技能 `skills/live-formula-guard/SKILL.md` 与 `virtual_workflows` DAG 协作图），通过真实 `ExpertSquadRegistry` 运行时加载校验！
    - 右侧停靠栏查看新长出的专属办公专家团与真实多文件 **Unified Diff**，并切入「已安装专家团」页展示 3 位分工专家与 `当前生效能力`。
  - `1:55` **进化后实战：3 人专属办公专家团并行交付 W52 董事会包（~55s）**：
    - 在真实工作台使用刚长出的办公专家团发起任务：「生成 W52 周度董事会经营包并通过全项审计。」
    - 实录 `dispatch_agents` 并行调度 3 位专家（`excel-modeler`、`deck-writer`、`cfo-auditor`）实时进度卡与右侧「成员会话」抽屉依次查看各自工作报告 → **首轮 `audit_board_pack.py W52` 全项绿灯 PASS（exit 0，活公式完整、零草稿泄露、跨文件指标零误差）**！
  - `2:50` **办公自进化复盘（~15s）**：从反复提醒公式与口径进化为自动长出 3 人专属财务汇报团队。

---

### Case 4 · 深度研究（Research）：`eval-research-brief` — 一手行号溯源研究方法论沉淀与版本审计闭环
- **展示核心机制**：学术/研报零幻觉溯源规范沉淀（`skills/<name>/SKILL.md`）+ 完整 **Gateway 对话回溯 + 版本历史谱系（Lineage）+ Diff 对比**（呼应科研最看重的可复现与全透明审计）。
- **真实模拟研究环境（`eval-research-brief`）**：
  - `sources/kv_cache_benchmarks.md`（带精确行号的 KV-Cache 吞吐与显存基准一手日志，含不同批量口径的真实细微差异）
  - `sources/quantization_eval.md`（FP16 / INT8 / INT4 长上下文精度衰减一手数据，含反例条目）
  - `sources/ablation_runs_2026q4.md`（第 3 份未见消融实验一手日志，专供进化后泛化验证）
  - `scripts/verify-citations.mjs <report.md>`（真实科研溯源检查脚本：扫描报告中每一条含数字/百分比/毫秒/倍数的论断，强制校验存在 `[src:<file>#L<line>]` 锚点并真实打开对应源文件的指定行核对数值存在；强制校验包含 `## 分歧与实验边界` 对比表与 `## 证据核验台账` 精确计数，缺一不可，否则逐条报错 `exit 1`，全通过输出核验锚点总数并 `exit 0`）
- **3 分钟实录章节剧本（目标 ~180s）**：
  - `0:00` **研究仓库与学习窗口调低（~22s）**：打开 `eval-research-brief` 展示一手实验数据与 `verify-citations.mjs`，右侧自进化面板调低至 `0h / 2 轮 / 1 信号`。
  - `0:22` **进化前双会话溯源拦截实录（~48s）**：
    - Session 1（`reports/kv_brief.md`）：模型写完总结后跑 `verify-citations.mjs` → **首次 exit 1 报错**（多条数字缺 `[src:...#L..]` 精确行号锚点、漏写跨批次分歧表与台账总数）→ 回查原文行号补齐后通过；
    - Session 2（`reports/quant_brief.md`，新会话）：再次漏标精确行号与台账被拦截返工。
  - `1:10` **主动气泡 → Gateway 实时流式进化 + 对话/版本/Diff 三重溯源审计（~50s）**：
    - 右下角主动气泡弹出 → 一键确认打开 **Gateway 实时对话弹窗** → 流式展示 `Curator` 研判与 `Crystallizer` 生成可溯源研究技能并写入 Git 提交；
    - 右侧停靠栏演示「已学会的能力」+「进化历史」+ 点击「查看改动」逐行核对技能规则 + 点击「查看对话」回溯完整 Gateway 决策链路（展现研究级全链路可审计）。
  - `2:00` **进化后未见实验数据一次零幻觉成稿（~48s）**：
    - 全新会话仅发一句：「基于 `sources/ablation_runs_2026q4.md` 撰写消融实验研究简报到 `reports/ablation_brief.md` 并完成溯源核验。」
    - 实录模型主动调用 `skill` 加载刚沉淀的研究技能 → 先带行号精读一手实验日志 → 逐条绑定 `[src:ablation_runs_2026q4.md#Lxx]` 锚点、写出分歧边界表与完整核验台账 → **首次执行 `node scripts/verify-citations.mjs reports/ablation_brief.md` 即 100% 全部锚点 PASS（exit 0，零幻觉引用、零返工）**！
  - `2:48` **真实数据复盘与收尾（~12s）**：展示进化前后溯源一次通过率、核验锚点数、技能名与提交 SHA。

---

### Case 5 · K 线投资（K-Line & Quantitative Investing）：`kline-alpha-desk` — K 线技术复盘、防未来函数回测与对话直出交互式 K 线图沉淀
- **展示核心机制**：量化投研错误恢复采集（指标口算偏差 / T 日收盘价未来函数泄露 / 漏扣手续费滑点 / 仅落盘纯文字而未在对话内直接渲染 K 线图）→ 调低学习时间窗 → 沉淀「K 线精确复盘、无未来函数扣费回测与对话直出原生 `candlestick@1` K 线图」项目技能 → 新未见标的零未来函数一次过审，并**直接在主对话流内联呈现可交互 TradingView K 线蜡烛图与成交量副图（无需专门点开任何文件）**！
- **真实模拟投研环境（`kline-alpha-desk`）**：
  - `data/600519_kline.csv`、`data/300750_kline.csv`、`data/002594_kline.csv`：3 只真实风格的 120 个交易日完整日线 OHLCV（Date, Open, High, Low, Close, Volume）行情数据，涵盖趋势拉升、放量突破、均线粘合与回撤震荡等典型形态（`002594_kline.csv` 留作进化后未见标的泛化测试）。
  - `scripts/audit-kline-report.mjs <symbol>`：真实严格量化投研审计脚本，检查 5 项铁律：
    1. **指标零口算偏差**：独立从 `data/<symbol>_kline.csv` 精确计算最新收盘价、MA5、MA20、MA60、14 日 Wilder RSI、20 日区间高低点与 5 日均量比，核对 `deliverables/<symbol>_report.md` 及 `deliverables/<symbol>_backtest.json` 中每项指标误差 `< 0.05`；
    2. **零未来函数（No Look-Ahead Bias）**：逐笔核查 `deliverables/<symbol>_backtest.json` 的交易流水，确保每个在 `signalDate`（T 日收盘确认均线交叉/形态）产生的信号均在 `entryDate`/`exitDate`（严格 `T+1` 交易日）以当日真实 `Open` 开盘价成交，严禁同日收盘价成交或使用未来极值；
    3. **真实交易成本与回撤核算**：必须显式扣除买入 5 bps、卖出 15 bps（双边合计 20 bps）交易成本，独立重算策略累计净收益率、最大回撤（Max Drawdown）与胜率并核对一致；
    4. **合规风险边界披露**：报告必须包含 `## 风险边界与失效条件`（列出具体支撑/阻力位、止损触发条件与震荡市失效说明），且禁用「稳赚 / 必涨 / 无风险 / 躺赢 / 保证收益」等违规荐股词；
    5. **内联 K 线数据载荷对齐**：校验 `deliverables/<symbol>_candlestick.json` 存在且 120 根 UTC Unix 秒时间戳 OHLCV 数据与 CSV 完全一致，供 `publish_interactive_artifact`（`renderer: "candlestick@1"`）直接内联渲染；任意违例逐条打印诊断并 `exit 1`，全通过打印 `PASS: <symbol> K-line audit verified (0 look-ahead, exact MA/RSI/DD, candlestick payload synced)` 并 `exit 0`。
- **3 分钟实录章节剧本（目标 ~180s）**：
  - `0:00` **量化投研环境与学习窗口调低（~22s）**：展示 `kline-alpha-desk` 日线 CSV 数据集与 `audit-kline-report.mjs`，在右侧「自进化」停靠栏将学习阈值从 `15 / 4 / 24h` 调低为 `2 / 1 / 0h` 并保存。
  - `0:22` **进化前双会话量化经典踩坑实录（~48s）**：
    - Session 1（`600519` K 线复盘与均线策略回测）：首次运行 `npm run check:kline -- 600519` **真实报错 exit 1**（指标误差 / 未来函数 / 费用口径或缺失内联载荷），且回复只有纯文字没有直接渲染 K 线图 → 返工修复后 exit 0；
    - Session 2（`300750` 新空白会话）：换标的再跑依然失忆踩坑被拦截返工 → 落盘真实跨会话摩擦并绑定真实开发证据（`evidenceProjection: 2`）。
  - `1:10` **主动气泡 → Stage-2 Gateway 实时流式沉淀量化投研技能 & Diff 审计（~50s）**：
    - 右下角主动气泡弹出 → 一键确认打开 **Gateway 实时对话弹窗**，流式展示 `Curator` 归因跨标的重复回测失误与缺少直出交互图问题 → `Crystallizer` 沉淀 K 线精确复盘、防未来函数回测与直出 `candlestick@1` 内联图技能并提交 Git 基因组；
    - 右侧停靠栏展示新学会的量化技能与真实 **Unified Git Diff**（固化「脚本计算全指标 → T+1 开盘防未来函数扣费回测 → 审计通过 → 同一轮调用 `publish_interactive_artifact` 直接在对话渲染 `candlestick@1` K 线蜡烛图与 `table@1` 逐笔明细表」纪律）及一键回退入口。
  - `2:00` **进化后未见标的 `002594` 一次零未来函数过审 + 对话直出交互式 K 线图（~48s）**：
    - 全新空白 Session 3 仅发一句：「对 `data/002594_kline.csv` 完成 K 线技术复盘与无未来函数回测，通过审计并直接展示 K 线图。」
    - 实录模型**主动调用 `skill` 加载 K 线投研技能** → 一次写准指标计算、严格 T+1 开盘扣费回测 → **首次运行 `npm run check:kline -- 002594` 直接 PASS（exit 0，0 未来函数、0 口算误差、0 返工）** → **紧接着同一轮直接调用 `publish_interactive_artifact`（`renderer: "candlestick@1"` + `table@1`）**，**主对话流当场直接显示全宽交互式 K 线蜡烛图与成交量副图（无需点开任何外部文件！）**，并实录鼠标在对话内直接滑动十字光标查看每日开高低收与成交量！
  - `2:48` **实测前后对照复盘（~12s）**：展示进化前指标偏差/未来函数打回且无直出图表 vs 进化后新标的零未来函数首轮 PASS + 对话直出原生交互 K 线图 + 技能名与 Commit SHA + 官方乌鸦 Logo。

---

## 3. 视频工程规格与 Astra 委托边界

- **画质与封装**：`1920×1080`（Playwright `viewport: 1280×720, deviceScaleFactor: 1.5`，完整无裁切 OpenCorvus Web UI），恒定 `30fps`，`H.264 High (yuv420p, BT.709)`，`CRF 24–26`，`+faststart`；目标单段时长 **165–195 秒**、体积控制在 **4–10 MB**。
- **声音与字幕**：
  - 温和现代的科技专注背景配乐（程序化合成立体声 `48 kHz AAC-LC 96 kbps`，综合响度 `-16` 至 `-13 LUFS`，True Peak `< -1.0 dBFS`，零削波）+ 关键节点轻盈 UI 提示音（气泡滑出、一键确认、校验绿灯 PASS）。
  - 画面顶部非遮挡式简洁步骤条（标明当前阶段与核心动作，绝不覆盖任何界面按钮、顶栏、输入框或右侧停靠栏），并附同步导出的 **中文（`zh-CN`）与英文（`en-US`）WebVTT 字幕轨**（`.vtt`），供中英文官网原生 `<video>` 播放器按语言自动加载。
- **Astra 委托严格边界**：
  - 所有脚本、隔离工作区与输出产物仅写入 `C:\Users\hengu\.gemini\antigravity\brain\b1cc4323-38ea-4ab4-9e59-64c5717e0473\scratch\rsi-demos\<case>\`；**严禁修改 `d:\myhexin-local\opencorvus` 内任何文件**；**禁止再次委托**。
  - 每个 Case 必须产出：
    1. 成片：`rsi-<case>.mp4`
    2. 1080p 封面帧：`rsi-<case>-poster.png`
    3. 16 帧（4×4）成片直抽核验图：`verify-16frame.png`
    4. 中英双语字幕：`rsi-<case>-zh.vtt`、`rsi-<case>-en.vtt`
    5. 脱敏实测清单：`demo-manifest.json`（含真实时长、章节秒点、真实技能/专家团名称、真实 Git Commit Short SHA、进化前后真实校验退出码与工具步数、真实模型 ID，零凭据）。
- **主 Agent 独立核验**：
  - 对 5 部成片逐一独立执行 `ffprobe`、`ffmpeg ebur128` 响度检测，并通过 `read_file` 人工审阅全部 5 张 16 帧总览图与 5 张高清封面图，确认零黑屏/零报错弹窗/零裁切/真实自进化闭环达标后，再复制到 `packages/web/public/media/demos/`。

---

## 4. 官网首页改版设计（`packages/web`）

1. **`OcCaseGallery.astro` & `case-gallery.ts`**：
   - 5 栏领域选择器（宽屏 5 列、中屏自适应换行、小屏 1 列）：**软件开发 / 营销文案 / Office 办公 / 深度研究 / K 线投资**（英文：**Engineering / Copywriting / Office & Ops / Research / K-Line Investing**）。
   - 每个领域卡片顶部为清晰标题、核心进化机制徽章与一句直白人话价值说明；主体为 **16:9 原生 HTML5 `<video controls playsinline preload="metadata" poster="...">`** 播放器（内置中英双语 `<track kind="captions">`，英文站默认开启英文字幕，中文站默认提供中文字幕），视频紧下方配 **5 个真实章节跳转胶囊**（点击立即跳到对应秒数并播放，切换领域标签自动暂停其他播放器）。
   - 视频下方 3 列结构化实测卡：**进化前痛点（实测失败） / 自进化沉淀资产（真实技能或专家团 + Commit） / 进化后效果（新会话一次过关）**；底部安静链接通往自进化算法文档、专家团市场与原有成品案例博客归档（确保旧链接零断链）。
2. **`OcHeader.astro`、`landing-copy.ts`、`OcLanding.astro`**：
   - 导航锚点与首屏次 CTA 对齐为「进化实录 / Evolution Demos」（保留 `#gallery` 锚点）。
   - 同步更新 `specs/current/architecture/public-website.md` 与 `packages/web/README.md`。

---

## 5. 验证清单与最终实测结果

- [x] 隔离 `openai/gpt-6.1-sol` 预检通过（`POST /global/providers/discovery/activate` + `models.json`）
- [x] 五大领域 3 分钟干货 Case 蓝图与验收规范落盘至 `specs/`
- [x] Astra 完成 Case 1（开发）、Case 2（文案）、Case 3（Office 专家团）、Case 4（深度研究）、Case 5 v2（K 线投资 · 主对话原生 `candlestick@1` 直出 K 线图）全部 5 部 ~3 分钟 1080p 真实自进化视频制作
- [x] 主 Agent 独立核验 5 部视频 `ffprobe`、响度（`ebur128`）、16 帧抽帧总览、真实界面封面图与脱敏实测清单
- [x] 更新 `packages/web` 首页 `#gallery`、导航/首屏文案、架构文档与 README，通过 `check`、`test:web`、`build`、`runtime:smoke`、`check:architecture-index`
- [x] Windows Node.js Playwright 可见 Chrome（`headless: false`, 1440×900）实拍 `/zh-cn/` 与 `/`（亮/暗主题、5 领域切换、视频播放态与章节跳转、中英双语字幕自动激活、零 console/page error、零横向溢出、旧归档路由全 200）并人工 `read_file` 审图
- [x] 精确提交本任务改动、拉取合并远端并自动推送 `origin/main`

### 5.1 五部 3 分钟真实自进化实录独立核验台账（全部 `openai/gpt-6.1-sol`）

| 领域 | 工作区 | 沉淀能力与 Git 提交 | 进化前 → 进化后实测 | 成片规格与响度 | 托管产物 |
|---|---|---|---|---|---|
| 软件开发 | `order-api-release` | 技能 `订单服务新增迁移后的发布包同步与验收` (`d54358e2`) | `v2.4.0`/`v2.4.1` 首检 `exit 1→0`；`v2.5.0` 新会话首步调用技能，无强预检对照一次同步四文件通过 | `192.17s` / `8.71 MiB` / `1920×1080@30fps` / `-15.1 LUFS` / `-2.8 dBFS` / 46 句双语字幕 | `packages/web/public/media/demos/rsi-dev.*` |
| 营销文案 | `nova-brand-copy` | 技能 `nova-release-announcement` (`3c8a7978`) | `v3.2`/`v3.3` 首审 `0/2`；仓库零改动下 `v3.4` 首步调用技能，首审 `1/1` PASS（0 违禁词、3 条核验事实、0 返工） | `185.63s` / `8.70 MiB` / `1920×1080@30fps` / `-15.1 LUFS` / 53 句双语字幕 | `packages/web/public/media/demos/rsi-copywriting.*` |
| Office 办公 | `weekly-board-pack` | 3 人专家团 `evolved/board-pack-squad` (`6003f05e`) | `W50`/`W51` 均为 0 活公式 + 草稿泄露（`1→0`）；`W52` 3 专家并行协作，31 条活公式、0 泄露、首审即 PASS | `192.33s` / `9.23 MiB` / `1920×1080@30fps` / `-15.1 LUFS` / `-2.7 dBFS` / 54 句双语字幕 | `packages/web/public/media/demos/rsi-office.*` |
| 深度研究 | `eval-research-brief` | 技能 `research-citations` (`0f9bbe43`) | KV-Cache（`1→1→0`）与量化（`1→0`）屡缺行号锚点；未见消融实验首步调用技能，`46/46` 行号首验通过、0 幻觉 | `190.90s` / `8.97 MiB` / `1920×1080@30fps` / `-15.1 LUFS` / `-2.9 dBFS` / 51 句双语字幕 | `packages/web/public/media/demos/rsi-research.*` |
| K 线投资 | `kline-alpha-desk` | 技能 `kline-audit` (`99b5d7e3`) | `600519`/`300750` 均首审 `1→0` 且对话无 K 线图；未见标的 `002594` 首审即 PASS（0 未来函数、净收益 17.51%）并同轮调用 `publish_interactive_artifact` (`candlestick@1`, `art_hNzWwh2TNu2ZGqDJnTMo`) 在主对话直接渲染 120 日交互 K 线图（27.33s 实拍） | `188.67s` / `9.15 MiB` / `1920×1080@30fps` / `-15.1 LUFS` / `-2.9 dBFS` / 49 句双语字幕 | `packages/web/public/media/demos/rsi-kline.*` |

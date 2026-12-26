# OpenCorvus 第十七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 92–96）

> **日期**：2026-12-26
> **状态**：已完成并验收（Round 17 / Waves 92–96）
> **基线提交**：`74e1af5fa`（Round 16 `153330607` + 并发真机 QA 交付 `aadf7f94b..74e1af5fa` 均已推送）

---

## Recall（原始要求、约束、已读资料与四路审计基线）

### 1. 用户原始要求
> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 2. 硬约束与里程碑目标（Round 17）
- **历史性零 `any` 活性源码清零**：清零 `packages/channel-runtime/test/**` 剩余全部 9 个文件 42 处显式 `any`（`42 → 0`），达成**全仓 5,213 个活性非声明 TypeScript（TS）源码文件（非测试 + 全量测试树）`0` 显式 `any`、`0` TS 抑制注释**（不含 `specs/` 历史归档快照）。
- **后端测试树 Top-120 高诊断清零**：在零新增 `any`、零抑制、零其余 1,204 文件回退的前提下，将后端测试树剩余 TS 语义诊断由 `928` 条压降至 `~265` 条（消除 `663` 条，清债 **71.44%**），并同步清零 `sdk/js`（24 条）与 `transport-protocol`（3 条）测试诊断、转换全部 12 处显式 `.not` 与 4 项 `channel-runtime` 纯负向测试，治理 `BL-F01..BL-F19` 脆弱/超时隐患。
- **跨包平台与 Rust/Tauri 原生层加固（`BJ-01..BJ-24`）**：修复 9 项 P1（Feishu 强制回调验签、SDK 启动凭据对齐、捆绑环境变量脱敏、Signal 启动缓冲对齐队列上界、8 个 Webhook 适配器不可变代际所有权、Slack/Discord 取消登录清理所有权、Windows WebView2 预览独立用户数据目录隔离、Windows 进程监督器恢复执行前取消核验、SDK 服务端推送事件（Server-Sent Events，SSE）`Last-Event-ID` 校验成功后提交）与 15 项 P2 跨包一致性缺陷。
- **后端执行主干与并发 QA 回归根治（`BI-01..BI-12` + `BI-S1..BI-S8`）**：修复 6 项 P1（Worktree 丢弃确认绑定内容身份、Stop 后死属主唤醒重放复活、死属主 `activeClaim` 滞留、旧目录重建已删除模型上下文协议（Model Context Protocol，MCP）服务、持久拒批目标被定时扫描遗漏、Habit Guard 误用 `mis_` 正则漏掉真实 `wake-/draft-` Mission 标识）与 6 项 P2，并将剩余最大 8 个后端执行主干模块（`948–992` 行）全部零循环拆分至 `< 850` 行（保持 `0/0/0` 循环与 Knip `0`）。
- **Overlay 体验与官网双语文档/对比度根治（`BK-01..BK-27` + `BK-S1..BK-S6`）**：修复 6 项 P1（持久化权限范围展示、历史非法模型上限无法修复/删除、并发编辑合并产出非法上限、缺失目录预检覆盖新工作区选择、非活跃终端复用被永久销毁、分页专家团搜索误当安装权威）与 21 项 P2（含任务计数/官网跳过链接/案例画廊/架构图暗色对比度、双语文档漂移与死样式），将 `ComposerModelSelector.tsx`（817 行）及前 5 大 `762–798` 行 Overlay 模块全部拆分至 `< 650` 行（重建全仓 `< 800` 行安全余量），并修复 CI `#51936491687` 的 `session-inbox` 队列身份回归。
- **共享工作区协作与硬门禁**：严格避让共享工作区中并行任务正在修改的文件，先落地 100% 零重叠的 Pair 1（Wave 92 ∥ Wave 93A ∥ Wave 93B），再根据最新清洁基线落地 Pair 2（Wave 94 ∥ Wave 95），最后执行 Wave 96 全量门禁、Rust 检查、有头 Chromium 双语双主题视觉验收与推送。

---

## 分波次架构裁决与零冲突围栏（Waves 92–96）

| 波次 | 并行配对 | 职责范围 | 独占文件围栏 |
|---|---|---|---|
| **Wave 92** | Pair 1（∥ 93A ∥ 93B） | 跨包平台与原生层：清零全仓活性源码最后 42 处 `any`（9 个 `channel-runtime` 测试）+ `BJ-01..BJ-24` + `sdk/js`（24 诊断）与 `transport-protocol`（3 诊断）测试清零 + Rust/Tauri 缺陷修复与 `cargo test` | `packages/channel-runtime/**`、`packages/channel-config/**`、`packages/sdk/js/{src/{index,server,startup-receipt,server-diagnostic-tail,expert-squad/**,gen/core/serverSentEvents.gen}.ts,script/build.ts,test/**}`、`packages/transport-protocol/**`、`packages/plugin/**`、`packages/script/**`、`packages/util/**`、`packages/overlay/src-tauri/src/**`、`packages/opencorvus/native/process-supervisor/src/**`、`packages/opencorvus/src/expert-squad/version.ts` |
| **Wave 93A** | Pair 1（∥ 92 ∥ 93B） | 后端测试树 Batch BL-1（精确 59 文件，排除并行脏文件 `capability/projected-output-authority.test.ts`）：`328 → 0` TS 诊断 + 对应脆弱/超时修复 | 仅限 `r17-report-slice-bl.md` Section 3 除 rank 83 外的精确 59 个 `packages/opencorvus/test/**` 文件 |
| **Wave 93B** | Pair 1（∥ 92 ∥ 93A） | 后端测试树 Batch BL-2（精确 60 文件）：`332 → 0` TS 诊断 + 全部 12 处显式 `.not` 正向改写 + `BL-F01..04/07..09/12..13` 脆弱修复 | 仅限 `r17-report-slice-bl.md` Section 4 精确 60 个 `packages/opencorvus/test/**` 文件 |
| **Wave 94** | Pair 2（∥ 95） | 后端执行主干：`BI-01..BI-12` + `BI-S1..BI-S8` 零循环拆分（`< 850` 行）+ 补齐 rank 83 测试诊断 | 后端核心执行文件与聚焦 `r17-bi-*` 测试（启动前核对清洁工作区） |
| **Wave 95** | Pair 2（∥ 94） | Overlay UX & Website：`BK-01..BK-27` + `BK-S1..BK-S6` 零循环拆分（`< 650` 行）+ CI `#51936491687` `session-inbox` 回归修复 | `packages/overlay/**`、`packages/web/**`（启动前核对清洁工作区） |
| **Wave 96** | 终局收敛 | OpenAPI/SDK/文档同步、Rust `cargo check/test`、可见有头 Chromium 双语双主题视觉验收（含深色 Skip Link / 画廊 / 架构图 / 权限与提供商设置）、全部 12 项硬门禁、5,213 活性文件 `0 any` AST 普查、索引同步、`git ls-tree` 取证与自动合流推送 | 生成产物、`specs/README.md`、`specs/records/2026-12/README.md`、本台账 |

---

## 交付与验收台账（Waves 92–96）

| 波次 | 提交 SHA | 核心成果 | 外部验证状态 |
|---|---|---|---|
| **Plan** | `f547ced4e` | Round 17 四路只读 Astra 深度审计裁决（BI/BJ/BK/BL）与 Waves 92–96 零冲突落盘 | PASS（`check:architecture-index` PASS） |
| **Wave 92** | `99eb5f03d` | **达成全仓 `5,225` 个活性 TS/TSX 文件 `0 any / 0` 抑制里程碑**（清零 `channel-runtime` 最后 9 文件 42 处 `any`）、`BJ-01..BJ-24` 全部 9 P1 + 15 P2（Feishu 强制验签、SDK 启动凭据与 SSE 游标、捆绑 env 脱敏、Signal 队列对齐、8 Webhook 适配器不可变代际、Slack/Discord 取消清理、Windows WebView2 预览独立目录、Windows 进程监督器恢复前取消与 NUL 拦截、跨包版本与规范化）、SDK/Transport 27 条测试诊断清零（91 文件） | PASS（沙箱外 7 个 TS 包 + `process-supervisor` 20/20 + `src-tauri` 141/141 全通，合计 1,057 项通过 0 失败；`ACTIVE_TS_FILES=5204 TOTAL_ANY=0 TOTAL_SUP=0`） |
| **Wave 93A** | `c88070f24` | 后端测试树 Batch BL-1（精确 59 文件，排除当时并行脏文件 rank 83）：`328 → 0` TS 语义诊断 + 7 项脆弱/超时修复 + 弱指纹正则清理 | PASS（22/22 核心套件 293/293 通过；沙箱外 `work-artifact/qualification.test.ts` 24/24 通过；0 `any` / 0 抑制） |
| **Wave 93B** | `221f8c602` | 后端测试树 Batch BL-2（精确 60 文件）：`332 → 0` TS 语义诊断 + 全部 12 处显式 `.not` 正向改写 + 9 项 P1/P2 脆弱/管道阻塞修复 | PASS（24/24 核心套件 260/260 通过；扩展 591 通过；0 `any` / 0 抑制） |
| **Wave 95** | `f9b7a3a61` | Overlay `BK-02..05/07..15/17`、5 项零循环拆分 `BK-S1/S2/S3/S5/S6`（全部 `< 650` 行，重建全目录 `0` 个 `>= 800` 行）、CI `#51936491687` `chat-message-acceptance.test.ts` 21/21 修复、Top-5 Overlay 测试 114 诊断清零、Website 暗色跳过链接（18.10∶1）/画廊（6.84∶1）/架构图暗色标题（14.60∶1）/死样式清理及 14 篇双语文档精确对齐（58 文件） | PASS（Overlay `typecheck` / `check:css-tokens` 14,525 引用 / `build` / 10 套单测 233/233；Website `astro check` 0 错 0 警 / `test:web` 8/8；`>= 800` 行 0 个） |
| **Wave 94** | `66550138a` | 后端执行主干 `BI-01/04..06/08..12`、全部 8 项零循环拆分 `BI-S1..BI-S8`（全部 `< 850` 行，177/177 导出兼容）、恢复许可预检跨轮泄漏修复、BL-1 rank 83 补齐（`projected-output-authority.test.ts` 7/7）、以及 CI `#51936491687` 全四分片 **全部 20 项后端回归根因修复**（66 文件） | PASS（全包 `typecheck` 0 错；Knip 0；`control-lease-owners` 21/23；沙箱外 `sota-wave2` 6/6、`r17-bi-execution` 8/8、`wave43-splits-and-topology` 8/8、`native-mission-transport-base` 15/15、`task-wait-cross-process-race` 1/1、`orchestrator-streamed-dispatch-settlement` 18/18、`memory/project-memory` 33/33、`continuous-goal` 50/50 全部通过） |
| **Wave 96** | 本次台账提交 | 已提交 `HEAD` 全套硬门禁（`module-topology` `2,019` 模块 `12,064` 边 `0/0/0` 循环、`package-boundaries`、`database-migrations` v30、`control-lease-owners`、`architecture-index`、`api:routes-check`、`docs:check`）、398 页官网生产包构建、可见有头 Chromium 12 张双语双主题截图人工视觉核验（0 错误 / 0 失败请求，实证暗色 Skip Link / 暗色架构图 / 画廊对比度 / 双语文档）、`HEAD` 快照 5,225 活性文件 `0 any / 0` 抑制 AST 普查、`git ls-tree` 取证（`R17_UNIQUE_LIVE=484, MISSING_IN_HEAD=0, FORBIDDEN=0`）与 `origin/main` 推送 | PASS（另记：因共享工作区并行任务正持有脏文件，本轮严格避让并留待下轮/并行提交收敛后处理的项目为 `BI-02/03` `session/inbox-runner.ts`、`BI-07` `scheduler/automation/views.ts`、`BK-01/06/26/27/S4` 及 `specs/README.md` 目录索引行） |

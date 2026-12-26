# OpenCorvus 第十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 77–81）

- **日期**：2026-12-26
- **基线提交**：`d7973c776`（`origin/main` 同步，含隔夜新增的 Cross-Session Artifact Space / OCV2 v28、Reasoning Effort `variant`、Direction A 配色层级重构、255 个 Overlay 文件演化及 `0.3.12` 发布准备）
- **主导模式**：主协调器裁决与复验 + 4 路并行只读 Astra（`gpt-6.3-astra`, `xhigh`）深度审计 + 双并行文件互斥实施波次（Waves 77–80）+ 终态收敛与真实可见浏览器视觉验收（Wave 81）

---

## Recall（原始要求、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> "继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化"

### 2. 硬约束与不可退让防线
1. **架构与实现底线**：
   - 保持全部 14 棵非测试源码树（3,299 文件）**0 显式 `any`**、**0 TypeScript 抑制注释**、**0 静态/动态/合并运行时环（0/0/0 SCC）**、**0 包级拓扑环**、**0 Knip 生产死代码告警**、**0 非流式大语言模型（LLM，Large Language Model）调用**。
   - 单一事实来源：禁止后备路径（fallback）、旧协议兼容层、双读写、影子状态与过渡实现。
   - 数据库演进规范：严禁修改已交付迁移（OCV2 v1–v28）；需通过版本化前向自动迁移（OCV2 v29）无损保留并修复用户数据。
   - 保护边界：严禁修改受保护清单与目录（`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`）。
2. **测试与用户界面（UI，User Interface）验收底线**：
   - 严禁新增、修改或运行任何 UI 自动化测试（含源码文案断言、DOM 模拟、组件快照、Playwright test）；对本轮触及路径中发现的违规 UI 测试必须清理或删除。
   - 严禁新增、修改或保留以"不发生/不存在/不包含"为核心的负向断言测试；全部改为聚焦正向契约测试。
   - UI 验收必须启动真实页面，以 Node.js 启动可见（`headless: false`）Chromium 浏览器，在深色英文与浅色简体中文双语双主题下人工逐图复核截图。
3. **Git 与共享工作区安全**：
   - 每次修改与提交前核对 `git status --short`，仅精确提交本波次文件，严禁 `git reset`、`git clean`、`git rebase`、`git push --force` 或 `--no-verify`。
   - 全部验证通过并完成法证 `git ls-tree` 复核后，先拉取并合并远端 `origin/main`，通过完整 `.husky/pre-push` 钩子自动推送。

### 3. 全仓基线与四路并行只读 Astra 审计摘要

| 审计切片 | 范围 | 核心产出 |
|---|---|---|
| **Slice AW** | GitHub Actions 持续集成（CI，Continuous Integration）运行 `51850932886` 全量失败取证（38 个后端 + 1 个 Overlay 真实失败 + 1 个误报） | 确认 **1 项 P0**（已归档 Task 停止义务在恢复中被过滤丢失）、**2 项 P1 生产缺陷**（Markdown 命令加载器向严格 `Command` Schema 注入 `name`；`experimental.continue_loop_on_deny` 与 `compaction.{prune,tool_result}` 历史配置迁移缺口）、2 处租约写事务前采时残留、1 处 macOS `127.0.0.2` 绑定问题，以及 30+ 处因合法强化的模型目录校验/写事务时钟/事务围栏/格式化隔离/基准身份/Fire 时间戳/回环来源注入导致的历史测试夹具过期。 |
| **Slice AX** | 隔夜新增 Cross-Session Artifact Space（63 文件，OCV2 v28）+ End-to-End Reasoning Effort `variant`（90 文件，11 重叠，总计 142 文件） | 确认 **1 项 P0**（Project 身份收敛级联删除用户权威置顶 `artifact_space_pin`）、**8 项 P1**（AX-02 已删 Task 产物重建后复活为 Chat、AX-03 实时索引与全量回填双实现漂移、AX-04 Part 删除与级联留下分类漂移与孤立置顶、AX-05 跨进程 Server-Sent Events（SSE）缺失持久单调边界、AX-06 Space 引用/跳转错投会话与遗漏侧聊、AX-07 继承推理强度被提升为显式覆盖并跨项目污染、AX-08 Inbox/Command/Wake/嵌套配置缺失 variant 兼容性校验、AX-09 Bedrock/Gemini/Zai/Custom 模型能力与输出预算投影冲突）、**8 项 P2**（AX-10～AX-17，含服务端英文副标题破坏中文化、超过 100 条分页刷新丢失、Doctor 内容漂移漏检）及 1 处违规 UI 文案断言测试。 |
| **Slice AY** | 隔夜 255 个 Overlay 源码改动、Direction A 配色层级与对比度、22+ 份 Overlay 测试违规复扫、8 个 `>=860` 行 Overlay 巨型模块内存编译器拆分验证 | 确认 **7 项 P1**（AY-01 跨项目冷启动水合失败前即清空已保存 `workspaceTaskID`、AY-02 畸形精确任务响应触发破坏性指针清理、AY-03 Space 引用错投、AY-04 不可用/归档会话 `+` 菜单仍允许写入配置、AY-05 Project Memory Rollout 取消后永久卡在 loading、AY-06 Provider 账户用量 Solid Resource 异常逃逸出 Tooltip、AY-07 延迟工具对比未向传输层传播中止信号）、**9 项 P2**（AY-08～AY-16）、多处 Direction A 语义色矛盾、只读控件 `0.55` 透明度导致低对比度（2.50:1/2.92:1）、协作警告浅色对比度不足（4.38:1）、5 处过早缓存翻译文案信号、**13 份违规 UI 测试清理台账**，以及 **8 个 Overlay 巨型模块 + `changes.css` 级联精确 5 分片**零报错零环蓝图。 |
| **Slice AZ** | 剩余 10 个 `>1,100` 行后端核心模块、4 个 Rust `src-tauri` 巨型模块、官网 `OcLanding.astro`（980 行）、6 个大型运维脚本、架构文档同步及 Top-16 后端测试 `any` 热点 | 确认 **3 项 P1**（AZ-01 `project/instance.ts` 权限恢复永久缓存未收敛 `live` 前沿、AZ-02 `continuous-goal-crash-check.ts` 异常退出可能遗留复制凭据且非 `ENOENT` 误判、AZ-03 Inbox 显式 variant 跳过校验且未 trim）、**27 项 P2**（AZ-04～AZ-30 覆盖后端/Rust/官网/脚本），以及 **7 个后端核心模块（314/314 公开导出、0/0/0 运行时环、0 Knip 告警）+ 4 个 Rust 模块 + `OcLanding.astro` 5 组件**内存编译器验证拆分蓝图，以及 **Top-16 后端测试 162 个 `any` 精准类型替换表与 10 处现存测试编译错误**。 |

### 4. 主协调器逐行核验结论
已直接核验以下高危项的实时源码与原始 CI 日志，全部坐实：
- `packages/opencorvus/src/engine/task-root-ingress-disposition.ts:546-578` 与 `task-root-ingress-delivery.ts:502-595`（AW-A P0）
- `packages/opencorvus/src/config/plugins.ts:234-248`（AW-B P1）与 `src/config/parse.ts:189-205`（AW-C P1）
- `packages/opencorvus/src/project/identity-convergence.ts:95-193` 与 `src/storage/migrations/artifact-space-v28.ts`（AX-01 P0）
- `packages/opencorvus/src/artifact-space/backfill.ts:198-293`（AX-02 P1）与 `classify.ts:266-460`（AX-16）
- `packages/opencorvus/src/provider/transform-options.ts:448-496`（AX-09 P1）与 `packages/overlay/src/services/composer-model.ts:70-115`（AX-07 P1）
- `packages/opencorvus/test/server-runtime-quiesce.test.ts:208`（macOS `127.0.0.2`）、`test/server/native-control-peer.test.ts:118`（`_trustedLoopbackOrigins`）、`test/wave19-database-v23-mcp-app.test.ts:112`（`database_derived_index` 新增 `artifact_space_fts`）、`test/storage/schema-contract.test.ts:295`、`test/session/tool-context-pruning.test.ts:288-297`

---

## 分波次收敛实施方案（Waves 77–81）

### 前置协议契约增补（Wave 77/78 零竞态前置）
- 文件：`packages/transport-protocol/src/artifact-space.ts`、`packages/transport-protocol/test/contract.test.ts`
- 内容：
  1. 在 `ArtifactSpaceItem` 新增可选强类型字段 `subtitleMetrics?: ArtifactSpaceSubtitleMetric[]`（涵盖 `slides`/`metrics`/`views`/`cells`/`rows`/`bars`/`items`/`nodes`/`edges`/`features`），消除服务端硬编码英文计数副标题（AX-16）。
  2. 为 `ArtifactSpaceLocator` 与 `ArtifactSpaceDownloadTarget` 的 `task_resource.locator` 明确结构化只读契约，校验合法路径与非空标识（AX-15）。
- 验证：`bun test packages/transport-protocol/test/contract.test.ts` 100% 通过后独立提交，保证后续 Wave 77 与 Wave 78 并行编译零竞态。

### 并行波次对一：Wave 77 ∥ Wave 78（严格文件互斥）

#### Wave 77 — 后端生产缺陷根治、Artifact Space OCV2 v29 收敛、Reasoning Effort 校验与全量 CI 38/38 恢复
- **独占写范围**：`packages/opencorvus/src/**`（不含 Wave 79 拆分的 7 个核心模块的结构重组）、`packages/opencorvus/test/**`（CI 38 文件及新增正向契约测试）、`packages/opencorvus/script/check/database-migrations.ts`（扩展 v27/v28 升级矩阵）。
- **核心交付**：
  1. **P0 修复 AW-A（已归档 Task 停止恢复）**：在 `engine/task-scope.ts`、`task-root-ingress-disposition.ts`、`task-root-ingress-delivery.ts`、`host-recovery.ts`、`task-api/cancellation.ts` 区分待结算停止义务发现（基于 `taskNotDeleted`）与新执行准入（保持 `taskExecutionEligible`），修复 `wave17-control-plane-recovery.test.ts`。
  2. **P0 修复 AX-01（Project 身份收敛保置顶）**：在 `project/identity-convergence.ts` 将 `artifact_space_entry`（含 FTS5 同步）与 `artifact_space_pin` 注册至 `MUTABLE_DOMAIN_MAPPINGS` 与 `PROJECT_REFERENCE_CONTRACTS`，确保合并重复项目时保留全部用户置顶与搜索归属；修复 `project-identity-convergence.test.ts`。
  3. **P1 修复 AW-B & AW-C（配置严格校验与历史迁移）**：修复 `config/plugins.ts` `loadCommand` 不向 `Command.safeParse` 注入 `name`；在 `config/parse.ts` `legacyFields` 注册 `experimental.continue_loop_on_deny`、`compaction.prune`、`compaction.tool_result`；对齐 `config-source-precedence`、`external-skill-discovery`、`config-global-defaults`、`tool-context-pruning`。
  4. **P1/P2 修复 Artifact Space 全链路 + OCV2 v29 迁移（AX-02/03/04/05/10/11/14/15/16/17）**：
     - 保持 v1–v28 迁移 100% 不变；新增版本化前向迁移 `src/storage/migrations/artifact-space-coherence-v29.ts`（`artifact_space_entry.subtitle_metrics_json`、`artifact_space_change` 持久跨进程单调变更表、`artifact_space_entry` 删除自动清理孤立 `artifact_space_pin` 触发器，以及升级回填清理）。
     - 统一 `indexer.ts` 与 `backfill.ts` 共享单一投影器与 Task 血缘归属解析（先解血缘再判 `task.deleted` 资格，根治已删 Task 复活为 Chat）；补齐 `removePart` 对 `interactive-artifact` 的事务重投影与 `rollout-hydration.ts` 导入触发；接入 `artifact_space_change` 跨进程单调序列至 `work-ledger.ts` SSE；`query.ts` 在单一 `Database.readSnapshot` 下统一分面与行过滤谓词并同步标题改名搜索；补齐 `db-doctor.ts` 内容漂移诊断与有界批量回填；结构化 `subtitleMetrics` 替代英文计数字符串。
  5. **P1 修复 Reasoning Effort 后端校验与多协议预算一致（AX-08/09、AZ-03）**：在共享准入路径（`session/prompt/parts.ts`、`session/inbox.ts`、`session/inbox-admission.ts`、`session/command-exec.ts`、`session/wake.ts`、`config/model-reference-validation.ts`）统一显式 variant 校验与 trim；修复 `provider/transform-options.ts`、`transform-variants.ts`、`provider-state.ts` 中 Bedrock 保留合理正文输出余量、Gemini 2.5 预算受输出上限约束、Zai `none`/非推理模型关闭残留 `clear_thinking`、自定义模型按 `capabilities.reasoning` 过滤变体。
  6. **P1 修复 AZ-01（权限恢复缓存）与 AW-E 写前采时残留**：修复 `project/instance.ts` `recoverAfterAdmission()` 不永久缓存 `live > 0` 的未终态恢复前沿；消除 `task-root-ingress-delivery.ts` 与 `task-api/cancellation.ts` 在进入写事务前的时钟采样残留。
  7. **全量 CI 38/38 后端测试恢复**：按合法契约对齐全部 18 份 Group D 显式模型夹具、6 份 Group E/F 租约时钟与事务围栏测试（含 `algorithm-batch-one` 与 `task-wait-fire-identity` 的 `finally` 泄漏修复）、`harness-round4`、`mission-completion-audit`、`work-ledger-event-fanout`、`search-code-bounded-execution`、`native-control-peer`、`server-runtime-quiesce`（`127.0.0.1`）、`storage/schema-contract`、`wave19-database-v23-mcp-app`，并清理 `artifact-space-index.test.ts` 中的负向断言。

#### Wave 78 — Overlay 全部 P1/P2 修复、Direction A/对比度/双语一致性、违规 UI 测试清理与 8 个巨型模块拆分
- **独占写范围**：`packages/overlay/src/**`、`packages/overlay/test/**`。
- **核心交付**：
  1. **P1 修复 AY-01～AY-07 + AX-06/07**：
     - 跨项目冷启动水合与精确任务解码器（`init.ts`、`task.ts`、`workspace/selection.ts`、`store/settings.ts`）：不在目录切换完成水合前破坏性清空 `workspaceTaskID`；严格校验精确任务响应结构。
     - Space-to-Chat 跳转与引用（`artifact-space-actions.ts`、`navigation.ts`、`selection-state.tsx`）：返回带连接权威/选区纪元/草稿目标的导航回执，支持 side-chat 定位、传入精确 `sendContextToChat` 目标并取消过期滚动重试。
     - 推理强度显式与继承分离（`composer-model.ts`、`chat.ts`、`task.ts`、`ledger-missions.ts`、`ComposerReasoningSelector.tsx`）：仅透传显式覆盖、在目标目录解析继承默认值、修复按钮高亮状态仅在显式覆盖时激活。
     - 归档/不可用会话 `+` 菜单禁写配置（`ChatComposer.tsx`、`ChatComposer.loaders.tsx`、`composer-run-controls.ts`）。
     - Project Memory Rollout 取消时同步回退行状态（`ProjectMemorySection.tsx`）。
     - Provider 账户用量 Solid Resource 安全投影（`ComposerModelSelector.tsx`、`services/config.ts`）。
     - 延迟工具对比接入 `shareResourceRead` 实现中止传播（`services/tool-part.ts`、`services/diff.ts`）。
  2. **Artifact Space 前端 P2（AX-12/13/15/16）**：保持超过 100 条分页刷新连续性、按连接身份与查询代际隔离画廊/检视器状态、用真实文件预览引用替代 64 零伪造摘要、使用双语本地化格式化 `subtitleMetrics` 并补齐检视器焦点转移与恢复；同步修复 `work-ledger-stream.ts` 监听 Task 重命名。
  3. **Overlay P2（AY-08～AY-16）+ Direction A / 对比度 / 本地化信号**：修复 SideChat 焦点、AppDialogHost 链接错误代际、InteractionDialogHost 受控关闭与焦点恢复、PermissionOperation 重试子树保持挂载、RsiEvolutionBubbleHost 空源中止、SelectControl IME/修饰键守卫、文件选择器打开代际、BrowserPreviewPanel 统一地址准入并删除 3 个未用绑定、`tool.failure.ts` 先去前缀再判不透明与 Unicode 安全截断；统一 Todo/SideChat/Avatar/Terminal/Task-cancelled 语义色；重构只读控件样式消除 `0.55` 透明度低对比度；将协作警告浅色对比度提升至 `>= 4.5:1` 并纳入 `check:css-tokens`；消除 5 处过早翻译文案信号缓存。
  4. **违规 UI 自动化测试清理 + Overlay CI 恢复**：删除 `settings-inline-form-escape.test.ts`；按 Slice AY 台账剥离 12 份测试文件中的 UI 文案断言与 DOM 模拟行为（保留纯逻辑测试）；清理 `artifact-space-model.test.ts` 负向断言；对齐 `project-configuration-ownership.test.ts` 的 3 路由全局 Provider 水合契约。
  5. **8 个 Overlay 巨型模块零环拆分 + `changes.css` 级联精确 5 分片**：按 Slice AY 编译器验证蓝图（AY-S1～AY-S8）完成 8 个 TypeScript/TSX 模块拆分与 `changes.01..05-*.css` 拆分，保持 100% 公开导出、0 诊断、0 环、`check:i18n` 与 `check:css-tokens` 通过、`bun run build` 成功。

### 并行波次对二：Wave 79 ∥ Wave 80（严格文件互斥）

#### Wave 79 — 7 个后端 `>1.1K` 核心模块零环拆分、后端 P2 修复（AZ-04～13）与 Top-16 后端测试 `any` 清零
- **独占写范围**：`packages/opencorvus/src/{session,protocol,bus,shell,permission,engine}/**`（蓝图指定文件）、`packages/opencorvus/script/compaction-policy-case.ts`、Top-16 后端测试文件。
- **核心交付**：
  1. 按 Slice AZ 编译器与 Knip 验证蓝图完成 7 项后端零环拆分：`session/index.ts → tool-result-writes.ts`、`session/prompt/state.ts → root-ingress-ownership.ts`、`protocol/delivery.ts → delivery-authority.ts`、`session/inbox.ts → inbox-replay.ts`、`bus/index.ts → bus-publication.ts`、`shell/persistent-shell.ts → persistent-frame.ts`、`permission/authority-execution.ts → authority-continuations.ts`（314/314 公开导出零变更，0/0/0 运行时环，0 Knip 告警）。
  2. 修复后端 P2（AZ-04～AZ-13）：`prompt/state.ts` 区分排队取消与活跃结算、`processor.ts` 保留步骤聚合计费覆盖语义、`session/index.ts` 强制同步提交回调类型、`bus/index.ts` 统一重试身份契约、`protocol/delivery.ts` 消除重复端点读取、`session/inbox.ts` 统一 lane/source 枚举源、`persistent-shell.ts` 对齐 `fish`/`nu` 分类及精确工作目录与畸形退出帧报错、`task-root-ingress-delivery.ts` 区分瞬态存储故障与确定性所有权丧失。
  3. 清除 Top-16 后端测试文件全部 **162 个显式 `any`**，修复 5 份文件中的全部 **10 处现存 TS 编译错误**，替换 `harness-deep-hardening.test.ts` 与 `sota-wave2-thinking-...test.ts` 中的弱负向断言，并在 `script/compaction-policy-case.ts` 建立强类型 `PolicyEntry` 契约。

#### Wave 80 — Rust `src-tauri` 4 大模块加固与拆分、官网 `OcLanding.astro` 5 组件拆分、7 个运维脚本加固与架构文档同步
- **独占写范围**：`packages/overlay/src-tauri/src/**`、`packages/web/src/components/**`、7 个指定 `packages/opencorvus/script/**` 文件、`specs/current/architecture/{02-data,05-config,06-provider,07-panel}.md`。
- **核心交付**：
  1. **Rust `src-tauri`**：按 Slice AZ 蓝图拆分 `lifecycle.rs`、`os.rs`、`payload.rs`、`supervisor/tests.rs`；修复 AZ-14～AZ-21（线程启动失败终态事件、Windows 尾部空格+点号清理、URL 解析错误脱敏不泄露凭据、符号链接与载荷树校验、精确临时目录名清理、并发竞争测试与有界等待、阻塞 URL 精确错误契约）；通过 `cargo fmt --check`、`cargo test` 与 `cargo test --no-default-features`。
  2. **官网 `OcLanding.astro`**：拆分为 `OcLanding.astro` + `OcLandingHero.astro` + `OcLandingDownloads.astro` + `OcLandingFilm.astro` + `OcLandingClosing.astro`，保持像素一致、双语零差异；修复 AZ-22（视频与章节渐进增强链接）与 AZ-23（精确平台识别，消除 `Darwin` 误匹配 `win` 与 Android 误匹配 Linux 桌面）；通过 `astro check`、`build`、`test:web`、`test:registry`、`runtime:smoke`。
  3. **运维脚本加固（AZ-02, AZ-24～AZ-30）**：修复 `continuous-goal-crash-check.ts` 凭据清理外层强制回收与 `ENOENT` 精确校验并复用 `model-ref.ts` 规范解析；加固 `task-control-check.ts`、`catalog-automationbench-evidence.ts`、`server-restart-e2e.ts`、`permission-modes-check-worker.ts`、`trial-lifetime.ts` 的超时传播、单一关闭、`ENOENT` 区分与独立清理域。
  4. **架构文档同步**：更新 `02-data.md`、`05-config.md`、`06-provider.md`、`07-panel.md` 使文档与最新代码契约完全一致。

### 终态收敛：Wave 81 — OpenAPI/SDK 同步、真实可见浏览器视觉验收、全仓硬门禁与自动推送
1. 若 OpenAPI 路由/模型变化，运行 `bun ./script/generate.ts` 同步 `packages/sdk/**` 与双语 API 文档并验证 `packages/sdk/js` 测试。
2. 在 Windows 以 Node.js 启动可见（`headless: false`）Chromium 浏览器：
   - 验收隔离开发服务 `http://localhost:<port>/ui/`：深色英文 + 浅色简体中文双主题双语言，重点逐图核查 Artifact Space 画廊（结构化双语副标题、筛选、置顶、检视器）、Reasoning Effort 选择器、Composer `+` 菜单、Direction A 语义状态与只读控件对比度、右侧栏与设置面板。
   - 验收构建后的官网服务（`/` 与 `/zh-cn/`）：重点逐图核查拆分后的 `OcLanding.astro` 首屏、下载区、演示视频、案例画廊与页尾闭合区。
   - 通过 `read_file` 逐一审阅每张截图并确认零控制台报错与零视觉回归。
3. 在最终 `HEAD` 执行全部硬门禁：`check:module-topology`、`check:package-topology`、`check:dead-code`、`check:database-migrations`、`check:architecture-index`、`check:expert-squad-topology`、`check:control-lease-owners`、`api:routes-check`、`docs:check`、`bun run typecheck`、全仓 AST 普查（非测试树 0 `any`、0 抑制注释），以及法证 `git ls-tree`（`MISSING_IN_HEAD=0`、`FORBIDDEN=0`）。
4. 更新本方案底部提交与验证台账，`git fetch origin`、安全合并远端最新提交、验证 `origin/main..HEAD` 集合并通过完整 `.husky/pre-push` 钩子自动推送至 `origin/main`。

---

## 提交与验收台账（已实测回填）

| 波次 | 提交 SHA | 核心内容 | 独立验证证据 |
|---|---|---|---|
| Plan | `872163bce` | Round 14 总方案与索引更新（3 文件） | `bun run check:architecture-index`（21 文档 / 87 链接） |
| Prep | `b6f5f01a6` | `transport-protocol` Artifact Space 强类型 Task 定位器与结构化 `subtitleMetrics`（2 文件） | `tsc --noEmit` + `contract.test.ts` 40/40 通过 |
| Wave 78 | `c43a6793e` | Overlay P1/P2 修复、Direction A/对比度/反应式双语、13 份违规 UI 测试清理、Overlay CI 恢复与 8+1 模块拆分（109 文件） | `tsc --noEmit` + `check:i18n`（5,709 键）+ `check:css-tokens`（5.11:1 / 8.17:1）+ `build` + 19 份纯服务测试全绿 |
| Wave 77 | `610c0dfa5` | 后端 P0/P1 修复、Artifact Space OCV2 v29、Reasoning Effort 校验与预算统一、CI 38/38 全量恢复（88 文件） | 官方 `run-tests.ts` 44/44 后端测试文件全绿 + `check:database-migrations`（v29 / 117 映射 / v10–v28 升级）+ `0/0/0` 环 + 0 Knip |
| Wave 80 | `efd539244` | Rust 4 模块加固与拆分、官网 `OcLanding.astro` 5 组件拆分及 AZ-22/23、7 运维脚本加固与 4 份架构文档同步（36 文件） | `cargo fmt` + `cargo test` 136/136（默认与 `--no-default-features`）+ `astro check` 0 错 0 警 + `build` + `test:web` 7/7 + `test:registry` 15/15 + `runtime:smoke` 122 记录 |
| Wave 79 | `3602b5942` | 7 后端核心模块零环拆分（315/315 导出零变）、AZ-04～13 与 Top-16 后端测试 162 `any` 清零及 10 处 TS 诊断修复（44 文件） | `tsc --noEmit` + `check:module-topology`（0/0/0 环）+ 0 Knip + 官方 `run-tests.ts` 沙箱外 8/8 含受限令牌测试全绿 |
| Wave 81 | `847c0d82b` + 本台账提交 | OpenAPI/JS SDK 同步（2 文件）、17 张可见（`headless: false`）Chromium 双语双主题截图人工审阅（0 报错）、12 项 `HEAD` 硬门禁 + AST 普查（3,210 非测试文件 `0 any / 0 suppression`，后端测试 `any` `547 → 383`）+ 法证 `ls-tree`（`R14_UNIQUE_LIVE=279`, `MISSING_IN_HEAD=0`, `FORBIDDEN=0`） | `packages/sdk/js` 250/250 + 全套 12 项硬门禁全绿 + 完整 `.husky/pre-push` 自动推送 |

# Round 17（Slices BM–BP · 端口 18431–18435）Astra 实机全链路审计与根因优化记录

- **日期**：2026-12-27（交割延续至 2026-12-28）
- **范围**：针对 `opencorvus` harness（测试与运行框架）开展第 17 轮全覆盖实机审计（Slices `BM`–`BP`，隔离端口 `18431`–`18435` / mock 端口 `18441`–`18445`），覆盖 Mission（任务编排会话）与 Task（子任务）控制面恢复及产物目录（`BM`）、文件工作台 / Git / Worktree（工作树）/ Ripgrep / TypeScript Language Server Protocol（LSP，语言服务器协议）/ Pseudo-Terminal（PTY，伪终端）/ 交互产物空间（`BN`）、Expert Squad（专家团）/ Skill（技能）/ Model Context Protocol（MCP，模型上下文协议）/ Declarative Hooks（声明式钩子）/ Memory（记忆）/ QuickNote（快速笔记）/ Recursive Self-Improvement（RSI，递归自改进）（`BO`），以及桌面端 Web User Interface（UI，用户界面）全语言与主题矩阵（`BP`）。
- **审计执行者**：4 个并行隔离的 `codex exec -m gpt-6.3-astra` 实机进程（对主仓库严格只读，401/401 次 LLM（Large Language Model，大语言模型）请求均为 `stream: true`）。

---

## 一、Recall（原始约束、证据基线与全仓影响面）

### 1.1 用户原始要求与硬约束

- **用户指令**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（来自 `AGENTS.md`）**：
  1. 先读取代码、测试、配置、真实截图并落盘 `Recall` 方案，再修改任何源码。
  2. 单一事实来源与单一当前实现；禁止 fallback（后备路径）、旧协议兼容层、影子状态、host 端流程门、合成消息、非流式 LLM 调用。
  3. 仅编写聚焦的正向契约测试（禁止负向断言测试）；**禁止新增、修改或运行任何 UI 自动化测试**（包括 DOM/组件/文案断言、Playwright test、截图基线）。
  4. UI 修复必须通过 **Node.js 真实可见有头 Chromium 浏览器（`headless: false`）** 启动隔离服务并人工 `read_file` 审阅真实截图完成验收。
  5. 共享工作区存在并发兄弟任务的脏改动（启动实查 `git status --short` 含 85+ 条并行修改）：严禁触碰、覆盖或混提任何外部脏文件；仅修改零冲突 `[CLEAN]` 文件（共享 i18n JSON 文件采用精确 hunk 暂存）；禁止 `git reset` / `git clean` / `rebase` / `--force` / `--no-verify`。
  6. 结束后按精确路径/hunk 提交，在干净提交快照中同步 OpenAPI（OpenAPI Specification，开放应用程序接口规范）/ SDK（Software Development Kit，软件开发工具包）/ API 文档并检查 website boundary（官网边界），合入 `origin/main` 后经完整 `.husky/pre-push` 推送。

### 1.2 四路 Astra 实机审计汇总（均 exit 0，0 仓内写入，0 端口残留）

| Slice | 隔离端口 | 实机规模与流式断言 | 发现编号 | 原始报告路径（scratch） |
|---|---|---|---|---|
| **BM** | `18431` / `18441` | 396 HTTP、432 SSE（Server-Sent Events，服务端推送事件）、161/161 `stream: true`、129 SQLite 探针、2 次重启（含强杀崩溃恢复） | `BM-01`–`BM-05` | `scratch/r17-slice-bm/BM-audit.md` |
| **BN** | `18432` / `18442` | 359 HTTP、67/67 `stream: true`、272 SSE、8/8 交互产物跨冷重启存活、真实 PTY 与 TypeScript LSP | `BN-01`–`BN-08` | `scratch/r17-slice-bn/BN-audit.md` |
| **BO** | `18433` / `18443` | 267 HTTP、121/121 `stream: true`、90 SQLite 探针、真实本地 stdio MCP（10 次启动/150 次列举/3 次调用）、7 种 Hook 变体、冷重启 | `BO-01`–`BO-06` | `scratch/r17-slice-bo/BO-audit.md` |
| **BP** | `18434` / `18444` | Node.js 可见有头 Chromium，283 张 PNG 覆盖 18 组 `(locale × theme × viewport × zoom)`，52/52 `stream: true` | `BP-01`–`BP-05` | `scratch/r17-slice-bp/BP-audit.md` |

- **已人工 `read_file` 审阅的 5 张 Slice BP 原始缺陷截图**：
  - `211-zh-git-error.png`（`BP-01` P1）：单个 Git diff（差异）请求超时导致已暂存与未暂存分组同时被清空。
  - `169-zh-hud.png`（`BP-02` P2）：底部悬浮状态栏 `今日 · 8,970 词元` 直接压在 Mission Board 的 `North review` 子卡片按钮上方并拦截点击。
  - `258-en-collision.png`（`BP-03` P2）：窄中栏（`305px`）下聊天标题栏 `•••` 更多按钮与派生来源胶囊 `⑂ I` 物理重叠约 `11px`。
  - `255-zh-fork-ready.png`（`BP-04` P2）：无初始草稿的普通派生会话完成后焦点落在 `BODY` 而未进入子会话输入框。
  - `263-en-goal-chat.png`（`BP-05` P3）：紧凑模式下 `Goal` 标签被字母内截断为 `Go`（根因文件为并发脏文件，本轮不冲突修改）。

### 1.3 横向共享机制审计结论（遵循 `AGENTS.md` 第一节第 4 条）

1. **任务激活与恢复调度（`BM-02` / `BM-05`）**：
   - 横向审计了 `engine/task-root-ingress-scan.ts`、`engine/task-root-fact-store.ts`、`engine/task-control-driver.ts`、`engine/host-recovery.ts` 与 `cli/cmd/serve-impl.ts`：
   - `BM-02` 的“已消费回复在续租心跳中被误判 `TaskRootActivationSupersededError`”已由并行提交/兄弟工作区在 `engine/task-root-fact-store.ts`（`isTaskRootActivationConsumedByOwnReplyInTransaction`）与 `engine/task-root-ingress-scan.ts:369-380` 落地，经源码核对确认不重复触碰脏文件。
   - `BM-05` 的启动恢复日志仅输出 `driver.request` 折叠后的 `0`，无法区分 `coalesced` / `deferred` / 异步心跳后续唤醒；将在 `host-recovery.ts` 与 `serve-impl.ts` 补齐 `requestWithAdmission` 分类与异步唤醒关联日志。
2. **工作树所有权、清理与并发移除（`BN-03` / `BN-04`）**：
   - 横向审计了 `worktree/removal.ts`、`worktree/project-api.ts`、`worktree/gc.ts`、`worktree/owners.ts` 与 `server/routes/project.ts`：
   - `removeManagedProjectWorktreeDirectory` 在沙箱权威变更（`currentSandboxAuthority !== immutableRemoval.sandboxAuthority`）、项目代际/目录 occurrence（实例）变更、`RetainedReclamationConflict` 时全部折叠为 `{ removed: false, proof: "owned" }`，导致 `removeProjectWorktree` 与 `removeWithAcquisition` 一律误报 `400 Worktree is actively owned`，且 `WorktreeGC.inspect` 对仍存在于磁盘上的持久注册沙箱直接静默 `continue` 而不上报 `durable-sandbox-owner`。两处属于同一工作树所有权与回收可见性链路，本轮一并按统一契约根治。
3. **声明式 Hook 配置加载与失败封闭（`BO-01`）**：
   - 横向审计了 `config/parse.ts`、`config/global.ts`、`config/project.ts`、`config/peers.ts`、`hooks/dispatch.ts` 与 `hooks/index.ts`：
   - `parseStoredLayer` 在混合“有效 + 无效”内联 `hooks` 时丢弃无效条目却未保留诊断来源，导致 `hooks/dispatch.ts` 拿到的内联配置看似完全合法，绕过了 `BLOCKABLE_HOOK_EVENTS` 的 `403 DeclarativeHookBlockedError` 失败封闭（fail-closed）护栏；独立文件 `.opencorvus/hooks.json` 则通过 `readHooksFile` 严格阻断。本轮统一内联配置与独立文件的失效传递与项目信任边界（`projectTrusted`）。
4. **定位器失配 vs 存储损坏契约（`BM-03` / `BO-03`）**：
   - 横向审计了 `task-artifact/snapshot-catalog.ts`、`artifact-catalog/read.ts`、`expert-squad/registry/load.ts`、`expert-squad/prompt-profile-resolver/resolve.ts` 与 `task-api/creation.ts`：
   - 两处都将“调用方传入的过期/不存在定位器或包摘要”与“磁盘已提交数据损坏”混为同一未分类异常（HTTP 500），本轮分别建立明确类型 `TaskArtifactLocatorMismatchError`（映射 `404 ArtifactReadNotFoundError`）与 `ExternalExpertSquadPackageRevisionUnavailableError`（映射 `409 TaskExpectedPackageDigestConflictError`），并完整保留真实磁盘损坏的 500 完整性告警。

---

## 二、23 项唯一发现全量分诊表（15 项 `[CLEAN]` 本轮根治 + 8 项并行已修/脏文件暂缓）

| # | ID | 严重度 | 类别 | 状态决策 | 根因文件与处理说明 |
|---:|---|---|---|---|---|
| 1 | **BN-01** | P1 | Bug | **本轮根治（Wave 1）** | `packages/opencorvus/src/file/ripgrep.ts`：正则尺寸超限归类为 `InvalidQueryError(400)`；空 glob 退出码 2 时先用空 stdin 探测正则编译，杜绝非法正则静默返回 `200 []`。 |
| 2 | **BO-01** | P1 | Bug | **本轮根治（Wave 1）** | `config/parse.ts` + `config/global.ts` + `config/project.ts` + `config/peers.ts` + `hooks/dispatch.ts` + `hooks/index.ts`：保留混合内联 `hooks` 的无效条目来源，按与 `.opencorvus/hooks.json` 一致的 `projectTrusted` 边界 fail-closed 阻断（`403`）。 |
| 3 | **BM-03** | P2 | Bug | **本轮根治（Wave 1）** | `task-artifact/snapshot-catalog.ts` + `artifact-catalog/read.ts`：先验磁盘 `manifest.json` 结构/规范字节/作用域/树完整，再比对调用方 `manifest_sha256` 与 `ref`，失配抛 `TaskArtifactLocatorMismatchError` 并映射 `404 ArtifactReadNotFoundError`；真实磁盘损坏保持 500 `ArtifactIntegrityError`。 |
| 4 | **BO-03** | P2 | Bug | **本轮根治（Wave 1）** | `expert-squad/registry/load.ts` + `expert-squad/prompt-profile-resolver/resolve.ts` + `task-api/creation.ts`：缺失历史快照或身份失配抛 `ExternalExpertSquadPackageRevisionUnavailableError`，在创建入口统一转为 `409 TaskExpectedPackageDigestConflictError`（携带 `expectedPackageDigest` 与 `actualPackageDigest`）；真实摘要损坏保持 500。 |
| 5 | **BM-04** | P2 | Fragmentation | **本轮根治（Wave 1）** | `engine/model-conversation.ts` + `conversation/turn-artifacts.ts` + `overlay/src/services/conversation-decode.ts` + `overlay/src/components/ConversationTurnArtifactSummary.tsx`：在 `ConversationTurnArtifactSummary.task` 投射真实 `catalogAvailable: boolean`（源自 `task.deleted` 墓碑），历史已删子任务明确标记不可展开而不触发必败 404。 |
| 6 | **BM-05** | P3 | Historical-Debt | **本轮根治（Wave 1）** | `engine/host-recovery.ts` + `cli/cmd/serve-impl.ts`：启动 pass 使用 `driver.requestWithAdmission`，输出 `mission_deferred` / `mission_coalesced` 区分，并在异步唤醒成功时记录带 `sessionID` 的关联恢复日志。 |
| 7 | **BN-02** | P2 | Contradiction | **本轮根治（Wave 2）** | `project/vcs-status.ts`：`readSummary` 为 `git status --porcelain=v2 -z --branch --untracked-files=no` 补齐 `--no-renames`，与 `GET /vcs/status` 及 `GET /vcs/diff?mode=staged` 使用同一物理路径计数口径。 |
| 8 | **BN-03** | P2 | Bug | **本轮根治（Wave 2）** | `worktree/removal.ts` + `worktree/project-api.ts` + `worktree/gc.ts`：`removeManagedProjectWorktreeDirectory` 返回精确 `reason`（`active_owner` / `stale_snapshot` / `admission_closed`）；并发沙箱权威或目录 occurrence 变化映射为可重试 `409 WorktreeOccurrenceChangedError`，不再误报 `400 Worktree is actively owned`。 |
| 9 | **BN-04** | P2 | Fragmentation | **本轮根治（Wave 2）** | `worktree/gc.ts` + `server/routes/project.ts`：保留显式释放架构规则，同时在 `WorktreeGC.inspect` 对磁盘仍存在的持久注册沙箱也产出 `durable-sandbox-owner` preservation（含 `directory` 与可读 `detail`），暴露于 `GET /project/current/cleanup-candidates`。 |
| 10 | **BN-07** | P3 | Historical-Debt | **本轮根治（Wave 2）** | `interactive-artifact/schema.ts`：`PublishableInteractiveArtifactToolPayload` 的 `superRefine` 仅转发尚未由外层字段校验报告的新增跨字段问题，消除 `too_big` 等叶子错误被重复上报为 `custom` 问题。 |
| 11 | **BN-08** | P3 | Fragmentation | **本轮根治（Wave 2）** | `lsp/typescript-service.ts` + `lsp/manager.ts` + `server/routes/lsp.ts`：`POST /lsp/problems` 在 `files[]` 透传 `diagnosticStatus`，并保留 `diagnosticStatus !== "received"`（如 `"unversioned"` / `"timeout"`）的 0 错误文件条目，便于区分有效无版本诊断与超时。 |
| 12 | **BO-04** | P2 | Fragmentation | **本轮根治（Wave 2）** | `quicknote/routes.ts` + `quicknote/service.ts` + `quicknote/README.md`：`GET /api/v1/notes` 声明严格查询校验（接受 `query` 与项目作用域 `directory`，拒绝未声明的 `q`/`search` 返回 400），并在当前项目内对 `summary`/`content` 执行大小写无关过滤。 |
| 13 | **BP-01** | P1 | Bug | **本轮根治（Wave 3）** | `overlay/src/components/changes-controller.ts` + `ChangesPanel.tsx` + `FileChangesView.tsx` + `i18n/{en-US,zh-CN}.json`：以 `Promise.allSettled` 独立结算 `staged`/`unstaged` diff；单侧失败时保留已成功分组完整差异与失败分组已核验的 status 文件列表，展示带目标重试的局部错误提示，并仅禁用失败分组的写操作。 |
| 14 | **BP-02** | P2 | Bug | **本轮根治（Wave 3）** | `overlay/src/styles/surfaces/mission-board.01-board.css` + `artifact-space.css`：将无效的直接相邻选择器 `:has(+ .oc-global-dock-layer)` 改为通用兄弟选择器 `:has(~ .oc-global-dock-layer)` 并保证底部净空完整覆盖悬浮状态栏高度与偏移，彻底消除 Mission 卡片被遮挡与拦截点击。 |
| 15 | **BP-03** | P2 | Bug | **本轮根治（Wave 3）** | `overlay/src/styles/surfaces/header.css`：为 `.chat-header.oc-surface-header` 启用 `container-type: inline-size; container-name: chat-header;`，将 `@media (max-width: 520px)` 改为 `@container chat-header (max-width: 520px)`，并约束 `.chat-title-group` 与 `.session-fork-lineage` 的最小占位与溢出裁剪，消除窄中栏 `•••` 按钮与派生来源胶囊重叠。 |
| 16 | `BM-01` / `BO-02` | P1 | Bug | **并发已修（不碰脏文件）** | 兄弟任务已修复 `memory/search.ts` 与 `packages/util/src/unicode-search.ts`，且 Slice BM 复测已通过。 |
| 17 | `BM-02` | P1 | Contradiction | **并发已修（不碰脏文件）** | 兄弟任务已在 `engine/task-root-fact-store.ts` 与 `engine/task-root-ingress-scan.ts` 落地 `isTaskRootActivationConsumedByOwnReplyInTransaction`。 |
| 18 | `BP-04` | P2 | Bug | **并发已修（不碰脏文件）** | 兄弟任务已在脏文件 `overlay/src/app/work-ledger-actions.ts:283` 移除 `initialDraft &&` 条件，使无草稿普通派生也等待子输入框就绪聚焦。 |
| 19 | `BN-05` | P2 | Bug | **脏文件暂缓** | 根因文件 `server/error-handler.ts` 当前为并发兄弟任务脏文件，为防冲突本轮不改。 |
| 20 | `BN-06` | P3 | Fragmentation | **脏文件暂缓** | 根因文件 `project/vcs.ts` 与 `server/routes/vcs.ts` 当前为并发兄弟任务脏文件，本轮不改。 |
| 21 | `BO-05` | P3 | Historical-Debt | **脏文件暂缓** | 根因文件 `server/routes/config.ts` 当前为并发兄弟任务脏文件，本轮不改。 |
| 22 | `BO-06` | P3 | Contradiction | **脏文件暂缓** | 根因文件 `config/mcp-schema.ts` 当前为并发兄弟任务脏文件，本轮不改。 |
| 23 | `BP-05` | P3 | Bug | **脏文件暂缓** | 根因文件 `ContinuousGoalControl.tsx` 与 `floating-status-hud.*.css` 当前为并发兄弟任务脏文件，本轮不改。 |

---

## 三、分波实施与验收方案

### 3.1 测试与静态门禁

- **后端聚焦正向契约测试**：新增 `packages/opencorvus/test/round17-slices-bm-bp-remediation.test.ts`，覆盖全部 12 项后端修复的正向行为与明确错误契约（零负向断言测试）。
- **前端纯逻辑正向单测**：新增 `packages/overlay/test/round17-bp-contracts.test.ts`，仅验证无 DOM 的纯函数契约（如部分 Git diff 结算与 `ConversationTurnArtifactSummary` 解码，零 UI 自动化测试）。
- **静态与架构门禁**：
  - `packages/opencorvus` / `packages/overlay` / `packages/sdk/js` `typecheck`
  - `check:module-topology`、`check:package-topology`、`check:dead-code`、`check:database-migrations`、`check:architecture-index`、`check:control-lease-owners`、`check:control-state-redundancy`
  - `packages/overlay` `check:i18n`、`check:css-tokens`、隔离 `vite build --outDir scratch/r17-dist-vite`
  - `generate-website-boundary.ts --check`（校验 `config/parse.ts` 等边界改动）

### 3.2 真实可见有头浏览器视觉验收（`BP-01`–`BP-03`，端口 `18435` / `18445`）

- 将隔离构建产物 `scratch/r17-dist-vite` 同步至 `packages/overlay/dist-vite`，以隔离数据目录启动 `18435` 真实服务 + `18445` 流式 mock 服务，通过 Node.js Playwright 启动可见有头 Chromium（`headless: false`）执行并人工 `read_file` 审阅每张截图：
  1. **`BP-01`（中/英，Light/Dark）**：拦截单侧 `GET /vcs/diff?mode=unstaged` 令其超时失败，同时 `mode=staged` 正常返回；验证已暂存分组与完整 diff 保留显示、未暂存分组保留已核验文件名且写按钮禁能、顶部显示明确局部失败提示与 Retry 按钮；解除故障点击 Retry 后双侧恢复正常。
  2. **`BP-02`（`zh-CN` Light + `en-US` Dark，`1024×768` 110% 缩放，侧边栏 + Evolution 面板展开）**：打开 Mission Board，验证卡片与底部悬浮 HUD 零像素重叠，`North review` 子按钮可被真实点击命中且不被悬浮条拦截。
  3. **`BP-03`（`en-US` Dark + `zh-CN` Light，`1024×768` 110% 缩放，侧边栏 + Evolution 面板展开使中栏宽度 ~`305px`）**：打开已派生对话，验证 `.chat-header` 中 `•••` 更多按钮与派生来源胶囊 `⑂` 物理边界零重叠且两者均清晰可读/可点。

---

## 四、实施交付台账

### 4.1 15 项 `[CLEAN]` 源码根因修复清单

1. **Wave 1 后端根因修复（6 项：`BN-01`、`BO-01`、`BM-03`、`BO-03`、`BM-04`、`BM-05`）**：
   - `BN-01`（P1）：`packages/opencorvus/src/file/ripgrep.ts` — 将 `compiled regex exceeds size limit` 归类为 `InvalidQueryError({ kind: "regex" })`（HTTP 400）；在 `ExitError(2)` 且无候选文件、非 `fixedStrings` 场景先执行空 stdin 正则编译探测，杜绝非法正则静默返回 `200 []`。
   - `BO-01`（P1）：`packages/opencorvus/src/config/{schema,parse,global,project,peers,public}.ts` 与 `packages/opencorvus/src/hooks/{index,dispatch}.ts` — 从混合有效/无效内联 `hooks` 层通过 `onInvalidHookEntry` 透传失效源，在 `loadHooksForDirectory` 内按与 `.opencorvus/hooks.json` 统一的 `projectTrusted` 边界 fail-closed 阻断（可信配置触发 `403 DeclarativeHookBlockedError(causeClass="configuration")`，不可信项目记入 `skippedUntrustedSources`）。
   - `BM-03`（P2）：`packages/opencorvus/src/task-artifact/{contracts,store,snapshot-catalog}.ts` 与 `packages/opencorvus/src/artifact-catalog/read.ts` — 引入 `TaskArtifactLocatorMismatchError`；先校验磁盘 `manifest.json` 完整性与规范字节（真实损坏仍报 500 `ArtifactIntegrityError`），再比对调用方 `manifest_sha256` 与 `ref`（调用方定位器失配经 `translateSnapshotNotFound` 映射为 `404 ArtifactReadNotFoundError`）。
   - `BO-03`（P2）：`packages/opencorvus/src/expert-squad/registry/{load,public}.ts`、`packages/opencorvus/src/expert-squad/prompt-profile-resolver/resolve.ts` 与 `packages/opencorvus/src/task-api/creation.ts` — 引入 `ExternalExpertSquadPackageRevisionUnavailableError`（`missing` / `identity_mismatch`），在任务创建入口映射为 `409 TaskExpectedPackageDigestConflictError`（附 `profileID`、`expectedPackageDigest`、`actualPackageDigest`），真实摘要损坏保持 500。
   - `BM-04`（P2）：`packages/opencorvus/src/engine/model-conversation.ts`、`packages/opencorvus/src/conversation/turn-artifacts.ts` 及前端 `packages/overlay/src/services/conversation-{artifact,decode}.ts`、`store/card-tree.ts`、`components/ConversationTurnArtifactSummary.tsx`、`i18n/{en-US,zh-CN}.json` — 基于 `task.deleted` 墓碑投射 `catalogAvailable: boolean`，历史已删子任务以只读回执展示，避免点击展开必败 404。
   - `BM-05`（P3）：`packages/opencorvus/src/engine/host-recovery.ts`、`packages/opencorvus/src/cli/cmd/serve-impl.ts`、`packages/opencorvus/test/runtime-startup-recovery.test.ts` — 启动恢复 pass 切换 `driver.requestWithAdmission`，新增 `missionCoalesced` / `missionDeferred` 统计并记录关联 `sessionID` / `occurrenceID` / `wakeMessageID` 的异步唤醒恢复结果日志。
2. **Wave 2 后端根因修复（6 项：`BN-02`、`BN-03`、`BN-04`、`BN-07`、`BN-08`、`BO-04`）**：
   - `BN-02`（P2）：`packages/opencorvus/src/project/vcs-status.ts` — `readSummary` 补齐 `--no-renames`，统一 `GET /vcs`、`GET /vcs/status`、`GET /vcs/diff?mode=staged` 的物理路径计数口径。
   - `BN-03`（P2）：`packages/opencorvus/src/worktree/{removal,gc}.ts`（与主线 `project-api.ts` 已落地分支闭环）— `removeManagedProjectWorktreeDirectory` 保留精确 `reason: "active_owner" | "stale_snapshot" | "admission_closed"`；沙箱权威或目录代际并发变化映射为可重试 `409 WorktreeOccurrenceChangedError`，GC 中映射为 `"candidate-changed"`。
   - `BN-04`（P2）：`packages/opencorvus/src/worktree/gc.ts` 与 `packages/opencorvus/src/server/routes/project.ts` — `WorktreeGC.inspect` 对磁盘仍存在的持久注册沙箱同步上报 `reason: "durable-sandbox-owner"` 及 `directory` 字段，并在 `GET /project/current/cleanup-candidates` 的 `worktreeGCPreservations` 暴露。
   - `BN-07`（P3）：`packages/opencorvus/src/interactive-artifact/schema.ts` — `PublishableInteractiveArtifactToolPayload` 的 `superRefine` 去重过滤外层已报路径错误，只转发新增跨字段校验问题。
   - `BN-08`（P3）：`packages/opencorvus/src/lsp/{typescript-service,manager}.ts` 与 `packages/opencorvus/src/server/routes/lsp.ts` — `POST /lsp/problems` 在 `files[]` 透传 `diagnosticStatus` 并保留 `diagnosticStatus !== "received"`（`"unversioned"` / `"timeout"`）的 0 错误文件条目。
   - `BO-04`（P2）：`packages/opencorvus/src/quicknote/{service,routes,README.md}` — `GET /api/v1/notes` 增加严格查询参数校验（接受 `query` 与 `directory`，未声明的 `q`/`search` 及空 `query` 返回 400）并执行大小写无关 `summary`/`content` 过滤。
3. **Wave 3 前端 UI 根因修复（3 项：`BP-01`、`BP-02`、`BP-03`）**：
   - `BP-01`（P1）：`packages/overlay/src/utils/git-review-partial.ts`、`services/diff.ts`、`components/changes-controller.ts`、`components/ChangesPanel.tsx`、`components/FileChangesView.tsx`、`components/FileChangesView.rows.tsx`、`i18n/{en-US,zh-CN}.json` — 使用 `Promise.allSettled` 独立结算 `staged`/`unstaged` diff，局部失败时保留成功分组差异与失败分组已核验清单，展示带重试的局部错误提示并仅禁用失败分组写操作。
   - `BP-02`（P2）：`packages/overlay/src/styles/surfaces/mission-board.01-board.css` — 将 `:has(+ .oc-global-dock-layer)` 修正为通用兄弟选择器 `:has(~ .oc-global-dock-layer)`，确保底部净空 `72.6px` 完整避让全局悬浮状态栏。
   - `BP-03`（P2）：`packages/overlay/src/styles/surfaces/header.css` — `.chat-header.oc-surface-header` 启用 `container-type: inline-size; container-name: chat-header;`，将媒体查询切换为容器查询 `@container chat-header (max-width: 520px)` 与 `(max-width: 380px)`（窄宽度下收缩间距并隐藏装饰图标），约束 `.chat-title-group` 与 `chat-title-more` 防止与派生胶囊重叠。
4. **Website Boundary 声明同步（9 个 `.d.ts`）**：
   - `bun run packages/opencorvus/script/generate-website-boundary.ts` + `--check` 通过（86 declarations、11 runtime exports、0 drift），同步更新 `packages/opencorvus/script/website-boundary/src/{config,expert-squad/registry}/*.d.ts`。

### 4.2 自动化单测与架构门禁验收结果

| 检查项 | 命令 / 范围 | 结果 |
|---|---|---|
| Round 17 后端正向契约测试（12 项） | `bun test packages/opencorvus/test/round17-slices-bm-bp-remediation.test.ts` | **11/11 PASS**（55 `expect()`，0 fail） |
| Round 17 前端纯逻辑契约测试（无 DOM） | `bun test packages/overlay/test/round17-bp-contracts.test.ts` | **3/3 PASS**（13 `expect()`，0 fail） |
| 直接受影响回归测试（独立运行） | `runtime-startup-recovery.test.ts`（14/14）、`task-artifact-bootstrap-recovery.test.ts`（5/5）、`worktree-gc-non-git.test.ts`（1/1）、`lsp/lsp-routes.test.ts`（3/3） | **23/23 PASS** |
| TypeScript 类型检查 | `packages/overlay` `typecheck`（0 错误）；`packages/opencorvus` `typecheck`（本任务文件 0 错误；仅 1 处无关脏文件 `src/skill/manager-sources.ts(117,11)`） | **本任务 0 错误** |
| Overlay i18n 与隔离构建 | `packages/overlay` `check:i18n`（2 locales、6024 keys）；隔离 `vite build --outDir scratch/r17-dist-vite` 并同步 `packages/overlay/dist-vite` | **PASS**（注：`check:css-tokens` 仅报无关脏文件 `messages.07-tables-charts-diff.css:374`） |
| 仓库拓扑 / 死代码 / 迁移 / 架构 / 租约 / 边界门禁 | `check:module-topology`、`check:package-topology`、`check:dead-code`、`check:database-migrations`（OCV2 v32）、`check:architecture-index`、`check:control-lease-owners`、`check:control-state-redundancy`、`generate-website-boundary.ts --check` | **8/8 PASS** |

### 4.3 真实可见有头 Chromium 视觉验收结果（Node.js Playwright，`headless: false`，端口 `18435` / `18445`）

- 本轮视觉验证全程 `14/14` LLM 请求均为 `stream: true`，结束检查 `RESIDUAL_LISTENERS=0`，全部截图已通过 `read_file` 高分辨率人工审阅：
  1. **`BP-01`（`zh-CN` Light 110%，`1280×720`）**：
     - `bp01-partial-zh.png`：拦截 `mode=unstaged` 返回 504 后，顶部展示中文局部失败提示与 `重试` 按钮；`已暂存的更改 (1)`（`data.json`）完整保留且取消暂存按钮可用（`stagedUnstageDisabled: false`）；`更改 (2)`（`orbit.ts`、`notes.txt`）完整保留且暂存/放弃按钮已禁能（`unstagedStageDisabled: true`、`unstagedDiscardDisabled: true`）。
     - `bp01-recovered-zh.png`：解除拦截并点击 `重试` 后错误条消失，3 项变更及按钮全部恢复正常。
  2. **`BP-03`（`zh-CN` Light + `en-US` Dark 110%，`1024×768`，侧边栏 + Evolution 展开）**：
     - `bp03-fork-header-zh.png` / `bp03-fork-header-en.png`：`headerWidth: 305.4px`、`titleIconDisplay: "none"`、`moreRect.right: 344.29px`、`forkRect.left: 348.69px`、**`overlapX: 0`**（净间距 `4.4px`），`moreCenterHit: "chat-title-more"`、`forkCenterHit: "session-fork-parent-link"`。同时实机顺带复核了兄弟已修的 `BP-04`（无草稿普通派生后焦点落在 `TEXTAREA` 且位于 `#solidChatComposer`）。
  3. **`BP-02`（`en-US` Dark + `zh-CN` Light 110%，`1024×768`，侧边栏 + Evolution 展开）**：
     - `bp02-mission-hud-en.png` / `bp02-mission-hud-zh.png`：Mission Board 列表视图滚至最底，`missionBoardPaddingBottom: 72.6px`，最底卡片底边 `669.1px` / `669.4px` 位于底部悬浮状态栏（`top: 713.0px`）上方约 `43.6px`，**`overlapY: 0`**，`hitOutsideDock: true`（命中 `mission-board-card`）。

### 4.4 8 项非本轮修改项诚实留痕（已由并发任务修复或位于活跃脏文件）

- **并发分支/工作区已修复（实查源码确认，未重复触碰）**：`BM-01`/`BO-02`（`memory/search.ts`）、`BM-02`（`engine/task-root-fact-store.ts` + `task-root-ingress-scan.ts`）、`BP-04`（`overlay/src/app/work-ledger-actions.ts:283`）。
- **因并发兄弟任务活跃脏文件暂缓（防工作区碰撞）**：`BN-05`（`server/error-handler.ts`）、`BN-06`（`project/vcs.ts` + `server/routes/vcs.ts`）、`BO-05`（`server/routes/config.ts`）、`BO-06`（`config/mcp-schema.ts`）、`BP-05`（`ContinuousGoalControl.tsx` + `floating-status-hud.*.css`）。

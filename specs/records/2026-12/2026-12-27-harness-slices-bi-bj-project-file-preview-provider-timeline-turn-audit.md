# OpenCorvus Harness 深度实机审计（Project Icon Override & Strict Patch / File Mutation Timeout Receipt Reconciliation / Embed Browser Fit Viewport Reactivity / Scheduled Provider Partial Warning / Chinese Timeline Axis Formatting / Independent Stopped User Turn Boundaries，Slices BI–BJ + BI-2 6 项确认缺陷 + 横向根治）源码优化与实机复验方案

> **日期**：2026-12-27
> **审计员**：Astra（`gpt-6.3-astra`，`xhigh`，三路只读实机审计：Slice BI 后端/协议/CLI 端口 `18531`/`18533` + Slice BI-2 实时 `deepseek/deepseek-v4-flash` 执行/调度/Mission/冷重启恢复端口 `18531`/`18533` + Slice BJ 可见有头 Chromium `headless: false` 端口 `18532`/`18534`）
> **状态**：已全部根治、正向契约测试与可见 GUI Chromium 视觉复验全通过，已回填交付台账

---

## 一、Recall（任务基线与硬约束）

### 1. 用户原始要求
- 继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感与任何历史债，并根据调查与知识直接对源码进行根因优化、验证并交付提交。

### 2. 三路实机审计基线与遥测
- **Slice BI（后端 / 工作区与 Worktree / 会话归档与导出 / 文件与 PTY / LSP / 通道 / 钩子 / ACP / CLI，端口 `18531` + 夹具 `18533`）**：
  - 386 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）探测、8 条 SSE（Server-Sent Events，服务端推送事件）流 / 62 帧、33 次 CLI（Command-Line Interface，命令行界面）调用、13 条 ACP（Agent Client Protocol，智能体客户端协议）标准输入输出消息、67 次只读 SQLite 读取、3 次冷重启。
  - 确证 **1 项 100% 干净 P2 源码缺陷（`BI-01`）**，4/4 引用源码文件干净；`REPO_WRITES=0`，`CITED_DIRTY=0`，`PORT_18531_FREE=YES`，`PORT_18533_FREE=YES`。
- **Slice BI-2（实时 `deepseek/deepseek-v4-flash` 流式执行 / 队列、插队与中途取消 / 定时任务真运行与故障恢复 / Mission 派发与冷重启收敛 / 跨项目并发 SSE / ACP 实时取消，端口 `18531` + 夹具 `18533`）**：
  - 824 次 HTTP 探测、68 条 SSE 流 / 7,479 帧、48 轮已完成真实 `deepseek/deepseek-v4-flash` 执行（135/135 对话步骤精确对账，205/205 `provider_usage_event` 精确匹配目标模型与计费）、912 次只读 SQLite 读取、3 次冷重启（含 2 次活跃执行中强杀恢复）、0 卡死执行、0 新增干净源码缺陷；`REPO_WRITES=0`，`CITED_DIRTY=0`，`PORT_18531_FREE=YES`，`PORT_18533_FREE=YES`。
- **Slice BJ（可见有头 Chromium `headless: false` 全工作台与设置审计，端口 `18532` + 夹具 `18534`）**：
  - Node.js v25.7.0 + Playwright 可见 Chromium 159（`headless: false`），通过真实 `http://127.0.0.1:18532/ui/` 访问；233 张完整视口 PNG（Portable Network Graphics，便携式网络图形）截图，覆盖 12 种语言/主题/缩放组合（`zh-CN` 浅色与 `en-US` 深色、`1440×900` 与 `1280×720`、原生 `90% / 100% / 110%` 缩放）；7 轮真实 `deepseek/deepseek-v4-flash` 执行（43 条助手记录，成功发布 10 种指定交互产物）；`pageerror=0`；`REPO_WRITES=0`，`CITED_DIRTY=0`，`PORT_18532_FREE=1`，`PORT_18534_FREE=1`。
  - 确证 **5 项 100% 干净源码缺陷（4 项 P2、1 项 P3：`BJ-01`–`BJ-05`）**，13/13 引用源码文件经逐项核验干净。
- **主 Agent 人工视觉复核**：已逐张高分辨率 `read_file` 查验全部 10 张主辅缺陷截图（`57-create-detail.png`、`79-stale.png`、`91-fit-reset.png`、`93-fit-late.png`、`en-retry.png`、`en-schedule-catalog.png`、`142-time-detail.png`、`143-time-out.png`、`149-folded.png`、`151-edit-body.png`），并已完成全部隔离目录 `auth.json` 凭据清理（`SCRATCH_BI_BJ_AUTH_LEFT=0`）。

### 3. 硬约束与并行工作区安全
- **单一事实来源（Single Source of Truth）**：修复真实根因，零 fallback（后备路径）、零兼容垫片、零双源、零显式 `any` 或 TypeScript 抑制注释。
- **测试边界**：非 UI（User Interface，用户界面）逻辑改动仅新增聚焦**正向契约测试**，禁止新增/保留负向测试；禁止新增、修改或运行任何 UI 自动化 / DOM（Document Object Model，文档对象模型）渲染 / Playwright test 断言。
- **视觉验收**：Overlay 改动后在隔离 `HEAD` 快照内干净构建 `packages/overlay/dist-vite`，在隔离端口 `18535`（夹具 `18536`）启动真实 OpenCorvus 服务，以 Node.js Playwright 启动**可见 GUI（Graphical User Interface，图形用户界面）Chromium (`headless: false`)**，逐项实测并高分辨率 `read_file` 人工复核所有复验截图。
- **共享文件外科手术式暂存**：对于工作区存在并行他人未提交改动的共享文件（`packages/opencorvus/src/server/routes/project.ts`、`packages/overlay/src/components/settings/scheduled-automations/controller.ts`、`packages/overlay/src/i18n/{en-US,zh-CN}.json`），仅修改互不重叠的本任务行段，提交前严格核对暂存区并通过块级精确暂存仅提交本任务差异，完整保留他人更改；严禁 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`。

---

## 二、已读资料与全仓搜索结论

1. **项目更新契约与孤儿 `icon.override`（`BI-01`）**：
   - `packages/opencorvus/src/project/project-contracts.ts:56-68,128-145` 声明了 `icon.override`，但 `project.sql.ts:20-21` 仅存储 `icon_url` 与 `icon_color`，`fromRow` 仅还原 `url`/`color`；全仓检索确认 `icon.override` 仅残留于 `project-contracts.ts:62` 与 `project.ts:425` 死保护条件，零有效消费方。
   - `packages/opencorvus/src/project/project.ts:679-689` 既未对顶层及嵌套 `icon`/`commands` 使用 `.strict()`，也未校验至少提供一项可变字段，导致 `icon.override`、未知顶层字段（如 `time.archived`）和空对象 `{}` 均返回 `200` 并推进 `time_updated`、广播空 `project.updated` 事件。
   - Zod v4 不支持对带 `.refine()`/`.superRefine()` 的对象调用 `.omit()`，因此需在 `Project` 模块单一定义共享 `ProjectIconSchema`、`ProjectCommandsSchema`、`Project.UpdateBody`（路由校验直接引用）与 `Project.update`（合并 `projectID` 并复用同一必填变更校验）。
2. **文件写入响应超时回执核实与防误报（`BJ-01`）**：
   - `packages/overlay/src/services/file-workbench/mutations.ts:184-294` 中 `createFileItem`、`moveFileItem`、`copyFileItem`、`deleteFileItem` 在 `apiJson` 超时或 5xx 时直接抛错并释放 `admission`，未借助现有 `settleMutationReceipt` / `isUncertainMutationReceipt`（`packages/overlay/src/services/mutation-receipt.ts`）做结果核实。
   - 对具备权威物理身份（`expectedEntryIdentity` + `expectedEntryKind`）的 `moveFileItem` 与 `deleteFileItem`：在遇到不确定回执后通过 `POST /file/stat` 按同项目同权威核对源/目标物理身份——`move` 若源路径已消失（或 Windows 仅大小写变更时目标呈现新大小写）且目标具备**完全一致的 `entryIdentity` 与 `entryKind`**，即可 100% 确认已落盘，正常执行 `admission.handle.commit()`（同步重映射已打开编辑器标签如 `测试BJ.txt` → `复核BJ.txt`）与 `bumpFileWorkbenchRevision()`；`delete` 若原物理身份已不存在，同理确认提交并关闭关联标签。
   - 对无法凭物理身份自证归属的 `createFileItem` / `copyFileItem` / `uploadDroppedFiles`，或 `stat` 未能确认的 `move`/`delete`：抛出类型化 `FileMutationUnconfirmedError`（携带 `operation` 与可选 `observedPath`），在 `FileExplorerPanel.feedback.tsx` 与弹窗摘要中呈现诚实的“无法确认是否已完成，请先刷新核对再重试”（而非断言“无法创建/无法重命名”），并在 `FileExplorerPanel.mutations.ts` 中触发受影响目录的刷新，避免诱导重复提交。
3. **内嵌浏览器 `Fit` 响应式预览尺寸同步（`BJ-02`）**：
   - `packages/overlay/src/components/BrowserPreviewPanel.controls.ts:27-56` 将 `stageElement` 存为非响应式局部变量，且 `ResizeObserver` 仅在 `fitTab()`（实时隔离浏览器）时挂载；Embed 模式下 `shownViewport()` 调用 `requestedViewport()` 直接读取非响应式 `stageElement.clientWidth/clientHeight`，导致拖宽右侧栏或调整视口后 `Fit` 宽高输入框停留在旧尺寸。
   - 改为以响应式 `stageElement` 信号搭配单一共享 `ResizeObserver` 维护响应式 `stageSize()`（`{ width, height }`）：`requestedViewport()` 直接订阅 `stageSize()` 使 Embed `Fit` 输入框实时同步；实时隔离浏览器的防抖 `live.resize` 同步复用同一 `stageSize()` 信号，消除双源测量。
4. **定时任务模型服务商部分告警与目录失败分层（`BJ-03`）**：
   - `packages/overlay/src/services/config-load.ts:86-94,138-154,276-315` 已明确区分 `resource: "provider"`（单个服务商凭据/发现告警，此时目录 `GET /provider` 已成功返回可用模型）与 `resource: "catalog" | "auth" | "config"` 或请求抛错（整体目录不可用）。
   - `packages/overlay/src/components/settings/scheduled-automations/controller.ts:345-360` 将所有 `ProviderLoadIssue` 抹平为纯字符串并一律渲染红框 `"Model provider information could not be loaded."`。
   - 在 `scheduled-automations/model.ts` 抽出纯函数 `classifyAutomationProviderLoad`，仅当读取失败或存在非 `"provider"` 级问题时展示错误态 `automations.error.provider_setup_failed`；当目录成功加载、仅存个别服务商 `"provider"` 告警时，展示 `tone: "warning"` 的部分可用提示（列明受影响服务商名称，如 `gitlab, hexin`），并提供直达 `openConfigDialog("providers")` 的“打开服务商设置”操作与重试入口。
5. **中文时间线坐标轴本地化日期顺序（`BJ-04`）**：
   - `packages/overlay/src/services/artifact-timeline.ts:159-166` 仅构造带 `zh-cn` 语言环境的 `moment` 实例，未向 `vis-timeline` 传入本地化 `format: { minorLabels, majorLabels }`，致使 `vis-timeline` 沿用英文默认模板（`ddd D MMMM`、`MMMM YYYY`、`ddd D`），在中文界面输出 `周四 1 一月`、`十二月 2025`。
   - 扩展 `createArtifactTimelinePresentation(locale)` 同时返回完整的 `format`（`zh-CN` 采用 `M月D日 ddd`、`YYYY年M月`、`YYYY年`、`D日` 等中文顺序，`en-US` 保持原有英文格式），并在 `TimelineArtifact.tsx` 的初始挂载 `options` 与响应式 `createEffect`（`timeline?.setOptions({ moment, format })`）两处同步应用。
6. **独立用户输入轮次分段与回复前中止状态展示（`BJ-05`）**：
   - `packages/overlay/src/services/tree/timeline.ts:49-59` 的 `timelineSegmentKey` 对普通用户消息未纳入 `message.id`，当第一轮请求在助手消息持久化前被停止、随后发送第二轮请求时，两条相邻 `role === "user"` 消息命中同一分段键而折叠进同一张卡片，导致仅展示首轮时间、丢失首轮停止态、合并两段正文到同一分支编辑草稿。
   - 在 `timelineSegmentKey` 中对所有用户消息（`isUserStage(stage) || message.role === "user"`）以 `message.id` 作为独立分段边界（自然涵盖原 `habitGuard` 特例），使每条独立持久化用户输入拥有自己的卡片、时间、导航锚点、复制和 `resolveTurnForkBoundary` 草稿；并在 `ChatBubble.tsx` 对持有 `terminalReason === "aborted"`（即无助手消息接管该轮次生命周期）的用户卡片展示 `ChatBubbleFailureState`，让首轮回复前中止状态清晰可辨。

---

## 三、全量修复矩阵（6/6 确认缺陷）

| ID | 级别 | 类别 | 目标源码文件 | 根治方案摘要 |
|---|---|---|---|---|
| **BI-01** | P2 | 矛盾感 / 历史债 | `packages/opencorvus/src/project/project-contracts.ts`, `packages/opencorvus/src/project/project.ts`, `packages/opencorvus/src/server/routes/project.ts` | 移除未持久化的孤儿 `icon.override` 声明与 `discoverIcon` 死保护；对 `ProjectIconSchema`、`ProjectCommandsSchema`、`Project.UpdateBody` 与 `Project.update` 启用 `.strict()` 且要求至少包含一项真实可变字段；`PATCH /project/:projectID` 改为直接使用 `Project.UpdateBody`，拒绝未知字段与空更新并返回类型化 400。 |
| **BJ-01** | P2 | 矛盾感 | `packages/overlay/src/services/file-workbench/mutations.ts`, `packages/overlay/src/services/file-workbench.ts`, `packages/overlay/src/components/FileExplorerPanel.feedback.tsx`, `packages/overlay/src/components/FileExplorerPanel.mutations.ts`, `packages/overlay/src/components/FileExplorerPanel.copy-delete.ts`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` | 引入 `FileMutationUnconfirmedError` 与基于 `settleMutationReceipt` 的 `POST /file/stat` 物理身份核对：`moveFileItem` / `deleteFileItem` 在超时后若 `entryIdentity` + `entryKind` 权威证明变更已落盘，直接复用原成功提交与标签重映射；无法自证归属时（含 `createFileItem` / `copyFileItem` / `uploadDroppedFiles` 或 `stat` 不可达）自动刷新受影响目录并展示诚实“结果未确认”提示，杜绝断言失败与标签陈旧。 |
| **BJ-02** | P2 | 矛盾感 | `packages/overlay/src/components/BrowserPreviewPanel.controls.ts`, `packages/overlay/src/components/BrowserPreviewPanel.tsx` | 将 `stageElement` 升为响应式信号并由单一 `ResizeObserver` 发布 `stageSize()`；Embed `Fit` 输入框与实时隔离浏览器防抖 resize 均订阅该单一尺寸源，拖宽右侧栏或改变窗口时 `Fit` 宽高实时更新。 |
| **BJ-03** | P2 | 历史债 | `packages/overlay/src/components/settings/scheduled-automations/model.ts`, `packages/overlay/src/components/settings/scheduled-automations/controller.ts`, `packages/overlay/src/components/settings/scheduled-automations/views.tsx`, `packages/overlay/src/i18n/{en-US,zh-CN}.json` | 抽出纯函数 `classifyAutomationProviderLoad`，区分 `resource === "provider"` 单项服务商告警与目录级加载失败；目录可用时降级为 `warning` 提示并列明受影响服务商，同时提供直达 `openConfigDialog("providers")` 的操作按钮与重试入口。 |
| **BJ-04** | P3 | 破碎感 | `packages/overlay/src/services/artifact-timeline.ts`, `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx` | 在 `createArtifactTimelinePresentation(locale)` 中按语言输出 `vis-timeline` 完整 `format: { minorLabels, majorLabels }`（`zh-CN` 采用 `M月D日 ddd` / `YYYY年M月` / `YYYY年` 等中文日期顺序，`en-US` 保持英文模板），并在挂载与切换语言时同步更新。 |
| **BJ-05** | P2 | 矛盾感 | `packages/overlay/src/services/tree/timeline.ts`, `packages/overlay/src/components/ChatBubble.tsx` | 在 `timelineSegmentKey` 中以独立用户消息 `message.id` 分段，保证相邻独立提交各享独立卡片、时间、复制与分支编辑草稿；同时在无助手回复接管、直接承载 `terminalReason === "aborted"` 的用户卡片下方展示 `ChatBubbleFailureState`。 |

---

## 四、验证计划

1. **后端正向契约测试**：
   - 新增 `packages/opencorvus/test/harness-slices-bi-bj-backend-remediation.test.ts`，验证 `BI-01`：`PATCH /project/:projectID` 对有效 `name`/`icon.url`/`icon.color`/`commands.start` 持久化并跨读一致；对 `icon.override`、未知字段（如 `time`）及空对象 `{}` / `{ icon: {} }` / `{ commands: {} }` 返回结构化 400 且不推进 `time_updated`。
   - 回归 `packages/opencorvus/test/harness-round8-yz-astra-remediation.test.ts`、`packages/opencorvus/test/worktree-readiness.test.ts` 与 `packages/opencorvus` `typecheck`。
2. **Overlay 纯逻辑正向契约测试与静态检查**：
   - 新增 `packages/overlay/test/harness-slices-bi-bj-ui-contracts.test.ts`（纯逻辑正向契约，不涉 DOM/Playwright），验证 `BJ-01`（`reconcileMoveReceiptFromStat` / `reconcileDeleteReceiptFromStat` / `FileMutationUnconfirmedError` 摘要分类）、`BJ-02`（`computeBrowserPreviewStageViewport`）、`BJ-03`（`classifyAutomationProviderLoad` 区分单项警告与整体失败）、`BJ-04`（`createArtifactTimelinePresentation("zh-CN" | "en-US")` 主次刻度格式输出）与 `BJ-05`（`hydrateConversationView` 在首轮回复前中止 + 二轮提交场景下产出独立用户卡片、独立 `resolveTurnForkBoundary` 草稿与首轮 `aborted` 状态）。
   - 回归 `tree-writer-aborted-turn.test.ts`、`artifact-timeline.test.ts`、`scheduled-automation-dirty.test.ts`、`file-workbench` 相关单测，并执行 `check:i18n`、`check:css-tokens`、`typecheck`。
3. **隔离 `HEAD` 快照实机 HTTP + 可见 GUI Chromium 视觉复验（端口 `18535` / 夹具 `18536`）**：
   - 基于已提交 `HEAD` 干净构建 `packages/overlay/dist-vite`，在隔离端口 `18535` 启动真实 OpenCorvus 服务（复用 `home-bj` 审计库中的真实 `timeline@1` 与双轮停止分支会话，无 `auth.json` 凭据残留），用 Node.js Playwright 启动可见 Chromium (`headless: false`)：
     - 线上 HTTP 实测 `BI-01`（合法 color 更新 200 落库 vs `icon.override` / `{}` / `time` 400 不改 `time_updated`）。
     - 视觉实拍并逐张 `read_file` 复核：`BJ-02`（Embed Fit 拖宽前后宽高同步）、`BJ-03`（`en-US` Dark 与 `zh-CN` Light 定时任务部分服务商警告 + 打开服务商入口，且模型下拉可用）、`BJ-04`（`zh-CN` Light 时间线默认与缩小后全中文日期轴顺序）、`BJ-05`（`en-US` Dark 双轮停止分支独立气泡、首轮 Stopped 标识与独立第二轮分支编辑草稿）及 `BJ-01`（真实请求路由超时注入模拟网络丢回执时，重命名通过 `file/stat` 自动自愈同步打开的标签名，新建超时触发目录刷新并展示诚实未确认警告）。
4. **OpenAPI / SDK / 双语文档同步与推送**：
   - 因 `BI-01` 移除公开 `Project.icon.override` 并收紧 `PATCH /project/:projectID` 请求体 Schema，基于已提交 `HEAD` 同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`api.mdx` 与必要时的 `website-boundary`，独立提交，回填交付台账并通过完整 `.husky/pre-push` 推送至 `origin main`。

---

## 五、交付台账（Delivery Ledger）

### 1. 代码与契约提交记录
- **方案落盘**：`281a1512d` — `docs(specs): record Slices BI-BJ and BI-2 audit Recall and 6-item remediation plan`（含 `specs/README.md` 与 `specs/records/2026-12/README.md` 双索引更新，`bun run check:architecture-index` 通过：`21 current documents indexed, 100 local Markdown targets verified`）。
- **后端根治（`BI-01`）**：`81c0a64fb` — `fix(opencorvus): remove unpersisted project icon.override and enforce strict non-empty PATCH /project updates`
  - 移除未持久化的孤儿 `ProjectContracts.Icon.override` 字段及 `discoverIcon` 死保护条件；抽出共享 `ProjectContracts.Icon` / `ProjectContracts.Commands`（均 `.strict()`）与 `Project.UpdateBody` / `Project.update`（顶层 `.strict()` + `validateUpdatePatch` 校验至少提供一项可变字段）；`PATCH /project/:projectID` 直接校验 `Project.UpdateBody`。
  - 新增正向契约测试：[harness-slices-bi-bj-backend-remediation.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/harness-slices-bi-bj-backend-remediation.test.ts)。
- **Overlay 根治（`BJ-01`–`BJ-05`）**：`abbaa0f6d` — `fix(overlay): reconcile file timeouts, sync embed Fit size, classify provider warnings, localize Chinese timeline axes, and isolate stopped user turns`
  - `BJ-01`：新增 `FileMutationUnconfirmedError` 与基于 `settleMutationReceipt` + `POST /file/stat` 的物理身份核对函数 `reconcileMoveReceiptFromStat` / `reconcileDeleteReceiptFromStat`；超时后已落盘的移动/重命名/删除直接复用原成功提交与打开标签重映射（如 `测试BJ.txt` → `复核BJ.txt`），无法凭物理身份自证归属的创建/复制/上传超时则刷新受影响目录并展示诚实双语“结果未确认”提示。
  - `BJ-02`：将 `BrowserPreviewPanel.controls.ts` 的 `stageElement` 升为响应式信号并抽出纯函数 `resolveBrowserPreviewViewport`，由单一 `ResizeObserver` 驱动 `stageSize()`，Embed `Fit` 宽高输入框与实时隔离浏览器防抖缩放共用同一尺寸源。
  - `BJ-03`：在 `scheduled-automations/model.ts` 新增纯函数 `classifyAutomationProviderLoad`，将仅含 `resource === "provider"` 的单项服务商告警降级为 `warning` 提示并列明受影响服务商名称，附直达 `openConfigDialog("providers")` 的“打开服务商设置 / Open Providers”按钮与重试入口，仅整体目录失败才显示错误态。
  - `BJ-04`：在 `artifact-timeline.ts` 新增 `createArtifactTimelineAxisFormat(locale)`，为 `zh-CN` 输出中文主次刻度模板（`M月D日 ddd`、`YYYY年M月`、`D日`、`M月`、`YYYY年`），`en-US` 保持英文模板，在 `TimelineArtifact.tsx` 挂载及切换语言时同步传入 `{ moment, format }`。
  - `BJ-05`：在 `services/tree/timeline.ts` 的 `timelineSegmentKey` 中对所有用户消息纳入 `userMessageID: message.id`，确保回复前中止后继续发送的多轮独立用户输入各自拥有独立卡片、时间戳与分支编辑草稿；并在 `ChatBubble.tsx` 对无助手消息接管且携带 `terminalReason === "aborted"` 的用户卡片渲染 `ChatBubbleFailureState`。
  - 新增纯逻辑正向契约测试：[harness-slices-bi-bj-ui-contracts.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/harness-slices-bi-bj-ui-contracts.test.ts)。
- **OpenAPI / JS SDK / 文档同步状态**：`HEAD:packages/sdk/openapi.json` 与 `HEAD:packages/sdk/js/src/gen/types.gen.ts` 已核验完全反映 `BI-01` 契约变更（`Project.icon` 移除 `override` 且 `additionalProperties: false`，`PATCH /project/{projectID}` 请求体对顶层、`icon` 与 `commands` 均声明 `additionalProperties: false`）。

### 2. 定向测试与静态检查证据
- **后端定向正向测试**：`bun run --cwd packages/opencorvus test test/harness-slices-bi-bj-backend-remediation.test.ts` — **1 pass, 0 fail, 23 expect() calls (9.1s)**。
- **后端类型检查**：`bun run --cwd packages/opencorvus typecheck` — **PASS（0 错误）**。
- **Overlay 纯逻辑正向测试**：`bun test --cwd packages/overlay --timeout=30000 test/harness-slices-bi-bj-ui-contracts.test.ts test/tree-writer-aborted-turn.test.ts test/artifact-timeline.test.ts test/scheduled-automation-dirty.test.ts` — **19 pass, 0 fail, 70 expect() calls（含 `harness-slices-bi-bj-ui-contracts.test.ts` 5/5 pass, 33 expect() calls）**。
- **Overlay 静态检查**：
  - `bun run --cwd packages/overlay check:i18n` — **PASS**（`2 locales, 6011 top-level keys`）。
  - `bun run --cwd packages/overlay check:css-tokens` — **PASS**（`15181 references across 2 documents; 288 global tokens; 138 stylesheets; 950 TS/TSX files`）。
  - `bun run --cwd packages/overlay typecheck` — **PASS（0 错误）**。

### 3. 隔离提交快照实机 HTTP + 可见 GUI Chromium 视觉复验（端口 `18535` / 夹具 `18536`，快照 `abbaa0f6d`）
- **运行基线**：基于已提交快照 `abbaa0f6d` 干净构建 `packages/overlay/dist-vite`，在隔离目录（无 `auth.json`）启动真实 OpenCorvus 服务（`127.0.0.1:18535`）与本地视口探测页（`127.0.0.1:18536`），以 Node.js Playwright 启动可见有头 Chromium (`headless: false`, `1440×900`)，`pageErrors = 0`，10/10 复验截图均经主 Agent 高分辨率 `read_file` 人工视觉复核确认通过：
  - **`BI-01`（线上 HTTP 实测）**：`PATCH /project/:id` 写入 `{ icon: { url, color: "teal" } }` 返回 `200` 并落库；`icon.override`、`time.archived`、`{}` 与 `{ icon: {} }` 均返回结构化 `400`（`unrecognized_keys` / custom），`GET /project/current` 证实 `time.updated` 严格未推进且 `icon` 保持原值。
  - **`BJ-04`（`v01-bj04-timeline-zh-default.png`、`v02-bj04-timeline-zh-zoomed-out.png`）**：`zh-CN` 浅色展开 `timeline@1` 默认轴渲染 **`1月1日 周四`** / **`1月2日 周五`**，缩小后渲染 **`2025年12月`** / **`2026年1月`** 与 **`12月31日 周三`**–**`1月3日 周六`**，零英文倒序日期。
  - **`BJ-02`（`v03-bj02-fit-before-drag.png`、`v04-bj02-fit-after-drag.png`）**：Embed `自适应（Fit）` 拖动右侧栏分割线前输入框 **`396 × 679`** 与内嵌页面实时 `innerWidth × innerHeight`（`396 x 679`）精确一致；拖宽后实时更新为 **`616 × 739`** 与内嵌页面（`616 x 739`）像素级一致。
  - **`BJ-01`（`v05-bj01-rename-reconciled.png`、`v06-bj01-create-unconfirmed.png`）**：在真实 `PATCH /file/item` 落盘后注入网络超时丢回执，客户端自动经 `POST /file/stat` 按物理 `entryIdentity` 自愈确认，关闭弹窗、更新资源管理器为 `复核BJ.txt`，并同步将已打开编辑器标签从 `测试BJ.txt` 重映射为 **`复核BJ.txt`**；在真实 `POST /file/item` 落盘后注入超时，弹窗展示诚实未确认提示（“创建请求超时，未能确认操作回执，但目录中已出现 docs/中文目录/超时新建BJ.txt。请先核对再决定是否重试。”）且背后目录树自动刷新显示 `超时新建BJ.txt`。
  - **`BJ-03`（`v07-bj03-provider-warning-zh.png`、`v08-bj03-provider-warning-en-dark.png`）**：在真实 `200` 目录注入 `gitlab`/`hexin` 两个 `resource: "provider"` 告警后，`zh-CN` 浅色与 `en-US` 深色定时任务页均显示琥珀色 `warning` 横幅、列出 `(gitlab, hexin)`、保留可用模型并提供直达服务商设置的 `打开服务商设置` / `Open Providers` 与 `重试` / `Retry` 按钮。
  - **`BJ-05`（`v09-bj05-separate-user-bubbles.png`、`v10-bj05-fork-edit-second-only.png`）**：`en-US` 深色打开 `ses_hZsSZmFSRnQij7VKqWoi`（`(fork #1)`），300 条与 350 条两次独立用户输入拆分为 2 个独立用户卡片（各自携带独立 `Fork and edit from here`），点击第二轮分支编辑后新草稿输入框仅含 `Please write 350 numbered unique garden observations now in English, one per line, without tools or files.`（零拼接第一轮内容）。
- **清理与安全核验**：全部隔离测试目录 `auth.json` 残余数为 `0`（`SCRATCH_BI_BJ_AUTH_LEFT=0`），`home-verify` 已自动移除，端口 `18531`–`18536` 无活跃监听进程；并行共享文件（`server/routes/project.ts`、`scheduled-automations/controller.ts`、`en-US.json`、`zh-CN.json`）他人未提交更改均通过块级精确暂存完整保留。

# OpenCorvus Harness 深度实机审计（Continuous Goal Exhausted Ingress / Expert Squad Upgrade Config / Skill Path UTF-8 & Frontmatter / RSI Retryability / Cold Permission Reply Latency / Question Idempotent Replay / Worktree Fork Provenance / Space Standalone Archive / Squad Market Scope / Unsaved Draft Keep-Editing / Fork Pending Feedback / Narrow Markdown Split / Space Pin Dark Contrast / Provider Expand Scroll-Focus / Mission Request Snippet / Evolution Save Focus，Slices BM–BN + BM-2）源码优化与实机复验方案

> **状态**：方案落盘中（实施前）
> **基线提交**：`2abdc3e98`（以及实机审计运行时的已提交主线 `HEAD` 快照）
> **审计轨道**：三路并行只读 Astra (`gpt-6.3-astra`, `xhigh`) 实机审计 — **Slice BM**（端口 `18541`/`18543`，非 LLM 后端运行时与控制面）、**Slice BM-2**（端口 `18545`/`18546`，真实 `deepseek/deepseek-v4-flash` LLM 执行链与冷重启恢复）、**Slice BN**（端口 `18542`/`18544`，Windows Node.js Playwright 可见有头 Chromium 159 `headless: false` 全 12 组双语明暗/视口/缩放组合 + 3 轮真实 LLM 交付）

---

## 一、Recall（原始要求、约束、审计范围与搜索核对）

### 1.1 用户原始要求
- 持续指挥 Astra 对 OpenCorvus Harness（编排与运行时测试框架）执行实机深度测试，发现并实证体验中的破碎感、矛盾感与任何历史债；
- 结合代码调查与架构权威约束，直接对源码实施单一事实来源（Single Source of Truth）根因优化，完成正向契约测试与隔离 `HEAD` 快照下的实机 HTTP（Hypertext Transfer Protocol，超文本传输协议）与可见有头 Chromium（`headless: false`）人工视觉复验，并规范提交与推送。

### 1.2 硬性约束与质量红线
- **单一事实来源与零补丁**：禁用后备路径（fallback）、旧协议兼容层、双读写、影子状态、平行配置、显式 `any` 或 TypeScript 抑制注释。
- **正向契约测试 & 严禁 UI 自动化测试**：后端与 Overlay（前端工作台）纯逻辑单测仅覆盖正向输出/状态/事件/明确错误码契约，严禁负向断言；严禁新增或运行任何 UI（User Interface，用户界面）自动化测试（源码文案断言、DOM 渲染测试、快照、Playwright test 或像素对比）。
- **UI 可见实机复核**：所有 UI 改动必须在隔离 `HEAD` 快照构建产物上通过 Windows Node.js Playwright 以可见有头 Chromium（`headless: false`）交互验证，并逐张通过人工视觉复核确认后方可宣称达成。
- **并发工作区隔离**：严格保留并行任务未提交改动；严禁修改或误提交并行任务持有的未提交文件/片段；不覆盖共享文件他人暂存区；禁止 `git reset`、`git clean`、`git rebase`、`--force` 与 `--no-verify`。
- **凭据安全**：严禁向日志、规格文档或 Git 提交写入任何密钥/令牌；所有临时隔离环境使用完毕后立即彻底擦除 `auth.json` 并确认端口全部释放。

### 1.3 三路只读实机审计证据与人工复核摘要
- **Slice BM**（`scratch/slices-bm-bn/reports/slice-bm-report.md`）：619 次 HTTP 请求（618 次响应）、2 路 SSE（Server-Sent Events，服务器推送事件）/ 4 帧、61 次 SQLite 实表核验、2 次冷重启恢复，发现 **6 项确证缺陷**（`BM-01`–`BM-06`：3 High，3 Medium）。
- **Slice BM-2**（`scratch/slices-bm-bn/reports/slice-bm2-report.md`）：3,071 次 HTTP 探针、9 路 SSE / 3,552 帧、18 轮真实 `deepseek/deepseek-v4-flash` 完整回合（144/144 `provider_usage_event` 行与 17/17 会话账实 100% 吻合）、325 次 SQLite 实表核验、2 次强制冷重启、0 悬空执行/租约，发现 **4 项确证缺陷**（`BM2-01`–`BM2-04`：2 High，2 Medium）。
- **Slice BN**（`scratch/slices-bm-bn/reports/slice-bn-report.md` + `shots-bn/` 153 张全视口 PNG）：可见有头 Chromium 159（`headless: false`）覆盖 `zh-CN` Light 与 `en-US` Dark、`1280×720` 与 `1440×900`、`90%/100%/110%` 全部 12 组矩阵及 3 轮真实 LLM 交付；主 Agent 已高分辨率人工视觉逐张复核全部 15 张代表性缺陷原图（`128-archive-chat.png`、`143-global.png`、`144-project.png`、`72-draft-switch.png`、`73-keep.png`、`108-fork.png`、`110-fork-menu.png`、`90-outline-narrow.png`、`93-scrolled.png`、`43-pins.png`、`104-dark.png`、`23-editor.png`、`140-query.png`、`142-match.png`、`148-after-save.png`），确认 **9 项确证缺陷**（`BN-01`–`BN-09`：5 P2，4 P3）。
- **只读与安全核查**：三路审计结束时确认 `REPO_WRITES=0`、`SCRATCH_BM_BN_AUTH_LEFT=0`、`BUSY_PORTS=NONE`。

### 1.4 并发工作区占用对账（全仓 `git status` 复核结果）
主 Agent 在方案落盘前对 19 项实证缺陷涉及的全部源码执行 `git status --short` 与 `git diff` 逐文件核对：
- **`BM2-01`**（`packages/opencorvus/src/memory/search.ts:120` + `packages/util/src/unicode-search.ts`：`technicalTerms.map(unicodeCaseInsensitiveGlob)` 将数组下标 `0` 误传为 `maxBytes`）：在审计基线 `HEAD` 上确证复现；当前并行工作区差异已完整包含 `(term) => unicodeCaseInsensitiveGlob(term)` 与 `options?: UnicodeGlobOptions` 修复。**本轮不碰这两个文件，避免冲突**。
- **`BM-04`**（`packages/opencorvus/src/skill/manager-bundles.ts:72-112`：`ImportBundleFile` 与 `ImportFileInput` 允许多种互斥字段同时传入）：在审计基线 `HEAD` 上确证复现；当前并行工作区差异已将两者收敛为 `.strict()` 互斥联合类型。**本轮不碰该片段**。
- **`BM-03`**（`packages/opencorvus/src/skill/manager-bundles.ts:223,292`：宽松 `Buffer.from(..., "base64")` 静默吞掉非法字符产出 0 字节/损坏文件）：由于并行任务正在活跃修改 `manager-bundles.ts` 且其未提交 hunk 直接涵盖第 288–293 行，若实施阶段该文件仍处于并行脏状态，将在本轮跳过 `manager-bundles.ts` 改动以避免直接覆盖他人未提交片段（仅在并行任务提交并清洁该文件后才一并落地，且先于 `packages/util/src/base64.ts` 核查复用可能）。
- **其余 16 项确认缺陷（7 项后端/协议：`BM-01`、`BM-02`、`BM-05`、`BM-06`、`BM2-02`、`BM2-03`、`BM2-04`；9 项 UI/Overlay：`BN-01`–`BN-09`）**：所涉文件全部干净或仅存在 100+ 行外完全不重叠片段（如 `rsi/contracts/genome.ts` 与共享双语 `en-US.json`/`zh-CN.json`，采用精确 hunk 暂存），本轮全量根治！

---

## 二、横向共享机制审计（Rule I.4）

针对本轮暴露出的 3 类调度、恢复与终态收敛共性异常，已执行横向全仓审计：
1. **Task 根入口衰竭 → Continuous Goal 终态收敛（`BM-01`）**：
   - 全仓检索 `taskRootIngressContinuationFrontier` 与 `reduceTaskRootIngressFacts`：仅 `packages/opencorvus/src/engine/task-root-ingress-queries.ts` 投影根入口续跑边界，并由 `packages/opencorvus/src/continuous-goal/admission.ts` 与 `controller.ts` 消费。
   - **共性根因**：`taskRootIngressContinuationFrontier` 将 `projection.state === "exhausted"`（不可恢复衰竭，如缺失模型/不可重试错误耗尽重试上限）与普通 `pending/running/waiting` 全部折叠为 `undefined`，导致所有进入 `inspectGoalFrontier` 的连续目标（正常入口、冷重启恢复、重试耗尽、多项目并发）一律停留在 `status: "active"` 且永不写入持久 blocker。
   - **根治**：在 `task-root-ingress-queries.ts` 统一暴露区分 `ready` / `waiting` / `exhausted`（附带持久失败原因）的结构化查询 `inspectTaskRootIngressContinuation`，由 `continuous-goal/admission.ts` 与 `controller.ts` 在所有正常、唤醒与重启恢复路径通过同一 revision-checked blocker 写入链收敛至 `status: "blocked"`；显式人工 `resume` 时重新评估。
2. **冷重启后 Permission 回复与后台 Loop 续跑解耦（`BM2-02`）**：
   - 全仓检索 `resumeRequest`、`resumePermissionContinuation` 与 `resume_existing`：发现 `session/shell-exec.ts:410` 已采用异步移交 `resume({ sessionID, resume_existing: true })` 的标准模式，而 `session/permission-continuation.ts:367` 却在 `PermissionAuthority.reply()` 同步调用链内 `await deps.resumeLoop({ sessionID, resume_existing: true })`。
   - **共性根因**：当进程冷重启后内存 waiter 数为 0（`won && waiterCount === 0`）时，HTTP `POST /permission/:id/reply` 在 SQLite 109ms 持久化裁决后仍阻塞等待整轮后续 LLM 流式生成（可达 100s+），直接触发客户端超时与重复提交风险；而热路径（内存 waiter 存在）立即返回 200，造成冷热路径严重割裂。
   - **根治**：`permission-continuation.ts` 同步完成快速且必须原子的持久工具结算与 `Session.completeRecoveredToolMessage` / `retireMessageContinuations`，当由 HTTP `reply()` 触发且需要续跑后续模型回合时，将 `deps.resumeLoop({ sessionID, resume_existing: true })` 与已获取的 `SessionPromptState` 清晰移交给受管后台异步续跑（内部捕获异常并记录结构化日志、保证在 `resumeLoop` 未接管前绝不泄漏 `SessionPromptState`），使冷重启与热路径 HTTP 回复延时一致收敛至亚秒级；启动恢复扫描及既有直接等待式单元测试维持兼容语义。
3. **Question 终态重放幂等与冲突语义（`BM2-03`）**：
   - 对比 `permission/authority-execution.ts`（同一请求重放同裁决幂等返回 `200`）与 `question/index.ts:547-560`：`question/index.ts` 已通过 `publication.terminalAt(Instance.project.id, slot)` 读取终态事件，却仅处理了 `question.expired`（400）与 `question.abandoned`（410），将 `question.replied` / `question.rejected` 直接跌落到 `404 NotFoundError`。
   - **根治**：在 `question/index.ts` 按终态事实精确区分：同答案重放 `reply` 或重复 `reject` 幂等返回成功（`200 true`）；与已持久终态冲突的回复或跨动作（已答后拒 / 已拒后答）抛出声明式 `QuestionAlreadyResolvedError`（HTTP `409`）；`404` 严格保留给未知 `requestID`。

---

## 三、全量 19 项缺陷根因与实施方案矩阵

| 编号 | 级别 | 类别 | 实证现象与根因 | 根治方案与目标文件 | 状态 |
|---|---|---|---|---|---|
| `BM-01` | High | 后端调度 | Task 根入口衰竭（`exhausted`）被折叠为 `undefined`，Continuous Goal 跨冷重启永久停留在 `active` (`turnsAccepted: 0`) | `engine/task-root-ingress-queries.ts` 新增 `inspectTaskRootIngressContinuation` 区分 `ready`/`waiting`/`exhausted`（含根因）；`continuous-goal/admission.ts` 与 `controller.ts` 将 `exhausted` 通过现有 revision-checked 路径落盘为 `blocked` | 本轮根治 |
| `BM-02` | High | 后端契约 | Expert Squad 升级替换包时未校验既有持久配置与新清单字段类型兼容性（如 `string` 遗留在新 `boolean` 字段上），导致 `configured: true` 且非法值直传工具 | `expert-squad/configuration.ts` 抽取单一字段值校验器并新增 `assertStoredConfigurationCompatible`；`expert-squad/manager/publication.ts` 在原子替换前校验并拒绝不兼容升级（返回 `400 ExpertSquadPackageError` 并列出冲突字段，原包与配置零破坏）；`values()` 同样校验拒绝透传错类型值 | 本轮根治 |
| `BM-03` | High | 后端契约 | `POST /skill/import-file` 对 `contentBase64`/`archiveBase64` 使用宽松 `Buffer.from(..., "base64")` 导致非法载荷静默产出损坏/0 字节文件 | 并行工作区当前持有 `skill/manager-bundles.ts` 含第 292 行未提交 hunk；若实施前并行已清洁则同步落地严格 Base64 校验，否则本轮跳过并登记以免覆盖他人片段 | 视并行状态决定 |
| `BM-04` | Medium | 后端契约 | `POST /skill/import-file` 允许多种载荷形式（`content`/`files`/`archiveBase64`）共存并静默择一 | 并行工作区已于 `skill/manager-bundles.ts:72-112` 完成 `.strict()` 互斥收敛 | 并行已覆盖（跳过） |
| `BM-05` | Medium | 后端契约 | `POST /skill/install` (`kind=path`) 遇非法 UTF-8（`FF FE`）抛 `500 UnknownError`，遇坏 frontmatter 抛 `ConfigFrontmatterError` 而非统一的 `SkillInvalidError`/`SkillImportError` | `skill/manager-sources.ts` 在路径安装校验边界统一归并 `InvalidSkillEncodingError` → `SkillImportError` (`invalid_utf8`, `400`) 与 `ConfigFrontmatterError` → `Skill.InvalidError` (`400`)，与 archive/file 导入契约完全一致 | 本轮根治 |
| `BM-06` | Medium | 后端协议 | RSI `idempotency_conflict` (`409`) 仅因 `status === 409` 被标为 `retryable: true` | `rsi/contracts/genome.ts:375` 改为按领域错误语义分类：`this.code === "lease_busy" \|\| this.status === 429 \|\| this.status === 503`（不与并行第 269 行改动冲突，精确 hunk 暂存） | 本轮根治 |
| `BM2-01` | High | 后端回归 | `memory/search.ts:120` 调用 `technicalTerms.map(unicodeCaseInsensitiveGlob)` 将下标 `0` 误传作 `maxBytes` | 并行工作区已于 `memory/search.ts:120` 与 `packages/util/src/unicode-search.ts` 完整修复 | 并行已覆盖（跳过） |
| `BM2-02` | High | 后端恢复 | 冷重启后 `POST /permission/:id/reply` 同步阻塞等待整轮后续 LLM 生成（100s+ 超时） | `permission/authority-execution.ts` + `session/permission-continuation.ts` 解耦 HTTP 回复与后续 `resumeLoop` 异步执行：同步完成工具结果与消息状态落盘，异步移交受管后台续跑并安全托管 `SessionPromptState` 生命周期 | 本轮根治 |
| `BM2-03` | Medium | 后端幂等 | 已解决 Question 重放相同回复/拒绝返回 `404 NotFoundError` | `question/index.ts` 新增 `Question.AlreadyResolvedError`（HTTP `409`）；`reply`/`reject` 对同终态相同载荷幂等返回 `200`，冲突载荷抛 `409`，未知 ID 仍返回 `404` | 本轮根治 |
| `BM2-04` | Medium | 后端溯源 | 隔离 Worktree Fork 继承历史对话但工作树从已提交 Git `HEAD` 检出，未在谱系元数据中披露源工作区未提交差异 | `session/fork-lineage.ts` 与 `session/fork-session.ts` 为 worktree 隔离 fork 记录权威 Git 基线快照元数据（`worktreeBaseCommit`、`worktreeSourceDirty`），消除静默分叉歧义 | 本轮根治 |
| `BN-01` | P2 | UI 历史债 | 从 Artifact Space 打开独立 `assistant` 会话后点击“归档对话”请求 `PATCH /coding/chat/session/:id/archive` 报 `404 Chat session not found` | `overlay/src/services/conversation-session.selection.ts` & `conversation-session.ts` 识别独立顶层会话（非 right-sidebar work-ledger 会话），将归档/恢复、重命名、删除及校验读取统一路由至规范 `/session/:id` 端点，且隐藏/禁用独立会话不支持的 work-ledger 专属置顶或正确兼容 | 本轮根治 |
| `BN-02` | P2 | UI 矛盾感 | Squad Market 中项目级已装专家团在默认全局范围下同时显示绿色 `Installed` 徽章与主按钮 `Install`，且范围选择器藏在下方本地安装区 | `ExpertSquadMarketPanel.tsx` + `market-model.tsx` + 双语词条：将安装范围选择器提升至精选市场顶部显性联动；卡片徽章按已装范围明确标注（项目/全局/全局与项目）；当另一范围已装而目标范围未装时按钮文案显式标明目标范围（如“安装到所有项目”/“安装到当前项目”） | 本轮根治 |
| `BN-03` | P2 | UI 破碎感 | 已安装专家团列表切向另一专家团触发未保存草稿确认后点击 `Keep editing`，仍停留在列表页且焦点落在竞品行（按 Enter 再次触发弹窗） | `settings/expert-squad/catalog-state.ts`：当 `Keep editing` 被选中且当前处于列表态并持有原专家团未保存草稿时，自动重新打开原专家团详情的 `configuration` 分页并将焦点精准移入草稿输入控件 | 本轮根治 |
| `BN-04` | P2 | UI 历史债 | Worktree 隔离分叉（`Ctrl+K` 或标题更多菜单）耗时 26s+ 期间无任何进行中反馈，且允许重复触发创建冗余工作树 | `app/work-ledger-actions.ts` 增加响应式 `pendingConversationFork` 状态与同会话并发去重锁；`App.chat-title.tsx` 复用 `.chat-header-action-indicator` 展示旋转指示器与双语状态（“正在创建隔离工作树…”/“正在创建对话分支…”）并播报 live region；菜单与命令面板禁用重复触发 | 本轮根治 |
| `BN-05` | P2 | UI 破碎感 | 窄右侧栏（`1280×720` `110%`）下 Markdown Split 同时打开大纲与查找栏时，预览区被挤成窄缝甚至滚出视口 | `styles/surfaces/workspace.02-editor-shell.css` & `workspace.03a-editor-preview.css`：窄屏堆叠 Split 下限制 `.file-editor-outline` 最大高度，并用均衡的可压缩两行网格（`minmax(calc(96px * var(--ui-scale)), 1fr)`）确保源码区与预览区同时完整可见且各自独立滚动 | 本轮根治 |
| `BN-06` | P3 | UI 矛盾感 | Artifact Space 置顶与未置顶图标在暗色模式下完全相同（均为空心轮廓且 RGB 同为 `244,244,245`） | `styles/surfaces/artifact-space.css`：未置顶按钮使用静默低饱和 `var(--text-muted)` 轮廓图标；`[data-pinned="true"]` 实心填充 SVG（`fill: currentColor`）、直立角度/高对比徽章底色与边框，在画廊与列表、明暗双主题下均一眼可辨 | 本轮根治 |
| `BN-07` | P3 | UI 破碎感 | Providers 列表靠近视口底部的服务商按 `Enter` 展开后，编辑器完全落在滚区外且不滚动、不交接焦点 | `components/settings/providers/views.tsx`：展开 `.provider-row-key` 挂载时自动 `scrollIntoView({ block: "nearest", behavior: "smooth" })` 并将键盘焦点平滑移交给编辑器内首个可用交互控件（输入框或连接按钮） | 本轮根治 |
| `BN-08` | P3 | UI 矛盾感 | Mission 搜索命中 `requestText`（如 `人民币`、`华南1100`）但已完成/空闲卡片仅显示标题/项目/时间，隐藏命中原因 | 抽取纯函数 `missionCardSummaryText(mission, searchQuery)` 接入 `mission-card.tsx`：搜索词命中 `requestText` 且未被标题/结果摘要覆盖时展示 `requestText` 片段；无结果摘要与待派发提示时同样回退展示 `requestText` 摘要 | 本轮根治 |
| `BN-09` | P3 | UI 破碎感 | Evolution（RSI）日预算点击 Save 成功后按钮变为 disabled 却未重定位键盘焦点，焦点跌落至 `document.body` | `components/settings/rsi-genome/Preferences.tsx`：保存预算成功后检测焦点是否丢失或仍停留在已禁用的 Save 按钮上，若是则将焦点稳妥移回预算输入框 `budgetInput` | 本轮根治 |

---

## 四、验证计划

1. **后端正向契约单测与类型检查**：
   - 新增 `packages/opencorvus/test/harness-slices-bm-bn-backend-remediation.test.ts`，覆盖 `BM-01`、`BM-02`、`BM-05`、`BM-06`、`BM2-02`、`BM2-03`、`BM2-04` 全部正向行为与显式错误契约；
   - 运行 `bun run --cwd packages/opencorvus test test/harness-slices-bm-bn-backend-remediation.test.ts`、相关既有测试（permission continuation / question / skill / rsi / expert-squad）及 `bun run --cwd packages/opencorvus typecheck`。
2. **前端纯逻辑正向单测、规范检查与类型检查**：
   - 新增 `packages/overlay/test/harness-slices-bm-bn-ui-contracts.test.ts`（纯 `.ts` 逻辑模块单测，0 JSX/DOM/Playwright 断言），覆盖独立会话路由判定、Squad Market 范围徽章/按钮文案判定、Mission 卡片搜索摘要挑选逻辑等；
   - 运行 `bun test packages/overlay/test/harness-slices-bm-bn-ui-contracts.test.ts`、`bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/overlay check:css-tokens` 与 `bun run --cwd packages/overlay typecheck`。
3. **隔离 `HEAD` 快照实机 HTTP + 可见有头 Chromium（`headless: false`）视觉复验（端口 `18547`/`18548`）**：
   - 基于已提交 `HEAD` 构建 `packages/overlay/dist-vite` 并以零凭据复制的 Slice BN 实机库启动隔离服务；
   - 通过真实 HTTP 逐一验证后端接口契约（含 `BM-05`/`BM-06`/`BM2-02`/`BM2-03`），并通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`）在 `zh-CN` Light 与 `en-US` Dark、`1280×720` `110%` 与 `1440×900` `100%` 下逐一实操复验 `BN-01`–`BN-09`，截取全部复验 PNG 并由主 Agent 高分辨率逐张人工视觉核验。
4. **OpenAPI / SDK / 官网文档同步与完整 `.husky/pre-push` 推送**：
   - 在 `HEAD` 快照内预检 `routes.ts`、`render-api-md.ts --check` 与 `generate-website-boundary.ts --check`，如有接口/Schema 变更则从 `HEAD` 快照同步生成并独立提交；
   - 回填本文第五节交付台账，确认临时凭据清零与端口全释放，拉取合并 `origin/main`（绝不 rebase/force）并通过完整 `.husky/pre-push` 推送。

---

## 五、交付台账（Delivery Ledger）

> 待实施与实机复验完成后回填提交列表、测试命令输出、实机 HTTP 复验结果与人工视觉核验截图清单。

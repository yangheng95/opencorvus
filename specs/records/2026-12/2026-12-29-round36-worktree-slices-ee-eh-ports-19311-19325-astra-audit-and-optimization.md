# OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EE–EH，端口 `19311`–`19325`）与源码根因优化方案

- **日期**：2026-12-29
- **隔离工作树**：经用户明确授权创建全新洁净工作树 `D:\myhexin-local\opencorvus-wt-r35-19311`（临时分支 `tmp/r35-19311-ee-eh`，启动基线 `bce420b58`，审计完成后快进同步至最新 `origin/main` `78e261b82` 进行横向核查与洁净实施；验证通过后统一汇入主工作目录 `D:\myhexin-local\opencorvus` 精确提交、合并 `origin/main`、通过完整 `.husky/pre-push` 推送并清理临时工作树）。
- **四路并行只读 Astra 审计**：4 个独立隔离的 `codex exec -m gpt-6.3-astra`（`codex-cli 0.177.0` / `xhigh`）实机进程，全部以 exit 0 完成、仓库零写入、8 个隔离端口 `19311–19314` / `19321–19324` 零残留、累计 **448/448** 次大语言模型（Large Language Model，LLM）请求 100% 严格流式（`nonStreamingCount === 0`）。

---

## 1. Recall（用户原始要求、硬约束、四路实机基线与全仓检索回溯）

- **用户原始要求**：
  > 继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部用户界面（User Interface，UI）缺陷高分辨率截图人工复核、最新基线对照及共享机制横向根因审计，将方案与 `Recall` 落盘至 `specs/records/2026-12/**` 并更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，通过 `bun run check:architecture-index` 后再实施改动。
  2. 每项能力仅保留单一当前实现与单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态、双读写、host 端流程门与合成消息；所有 LLM 交互保持严格流式（`nonStreamingCount === 0`）。
  3. 非 UI 改动必须配备聚焦的正向契约测试（禁止纯负向断言测试）；禁止新增、修改或运行任何 UI 自动化测试（包括文档对象模型 Document Object Model，DOM/组件渲染测试、Playwright test、快照与像素差异断言）。
  4. 所有 UI 改动均接入当前界面语言（中英文一致），零触碰主工作区脏 `i18n/*.json` 与兄弟并行脏文件；UI 验收必须构建真实 `packages/overlay/dist-vite` 并启动隔离 OpenCorvus 服务 `/ui`（端口 `19315`/`19325`），以 Windows Node.js Playwright 可见有头 Chromium（`headless: false`、`--force-device-scale-factor=1`、`deviceScaleFactor: 1`）复验并逐张打开高分辨率截图人工视觉复核。
  5. 严禁从临时工作树直接推送；全部经验证改动在同一轮安全汇入主工作目录 `D:\myhexin-local\opencorvus`（保留主工作区全部无关脏改动），以精确路径提交（`git commit --only -- ...`），执行 `git fetch origin main && git merge origin/main --no-edit`，完整通过 `.husky/pre-push` 推送至 `origin/main` 后核验并清理临时工作树与分支。
- **四路只读 Astra 实机审计汇总（全部 exit 0，448/448 严格流式）**：
  - **Slice EE（`19311`/`19321`，核心运行时/并发编排/连续目标/压缩回退与冷崩溃恢复）**：574 次超文本传输协议（Hypertext Transfer Protocol，HTTP）请求、3,927 条服务端推送事件（Server-Sent Events，SSE）帧、4 次强杀冷重启、11 对 SQLite 完整性与外键检查全过、**169/169** 严格流式（`nonStreamingCount = 0`）；确认 5 项缺陷（`EE-01`–`EE-05`）。
  - **Slice EF（`19312`/`19322`，命令行界面 Command-Line Interface，CLI/智能体客户端协议 Agent Client Protocol，ACP/模型上下文协议 Model Context Protocol，MCP/Hooks/Skills/专家团/伪终端 Pseudo-Terminal，PTY/OpenAPI 与软件开发工具包 Software Development Kit，SDK）**：188 次 CLI、275 次 HTTP、42 次 JS SDK、18 次 ACP、109 条 MCP、19 次 PTY、**86/86** 严格流式（`nonStreamingCount = 0`）；确认 10 项缺陷（`EF-01`–`EF-10`）。
  - **Slice EG（`19313`/`19323`，可见有头 Chromium 主对话/编排器/侧边栏/Work Ledger/Mission/定时任务/归档/用量与全 19 项设置面）**：32 组桌面矩阵（EN/ZH × Light/Dark × 100%/125% × 4 视口 + 150% 压测）、257 张高分辨率截图、0 页错、**89/89** 严格流式（`nonStreamingCount = 0`）；确认 8 项缺陷（`EG-01`–`EG-08`），全部 8 张核心缺陷截图已人工 `read_file`（`high`）视觉复核。
  - **Slice EH（`19314`/`19324`，可见有头 Chromium 右侧工作台/Artifact Space/23 项多类型交互产物/文件浏览器与编辑器/Git Review/终端/隔离浏览器/Side Chat）**：16/16 桌面矩阵、269 张高分辨率截图、0 页错、**104/104** 严格流式（`nonStreamingCount = 0`）；确认 9 项缺陷（`EH-01`–`EH-09`），全部 11 张核心缺陷截图已人工 `read_file`（`high`）视觉复核。
- **最新主线 `78e261b82` 对照与主工作区脏边界分流（共 32 项确证发现）**：
  - **已由最新主线 `78e261b82` 收口（3 项，源码核实）**：
    - `EE-02`（无计量完成回复误记失败尝试）— 已由 `session/provider-activity-facts.ts:107-112` 收口；
    - `EE-05`（内部插件初始化超时误报 400 配置错）— 已由 `config/model-reference-validation.ts:258-267` 升级为 `PluginInitializationUnavailableError` 503；
    - `EG-01`（侧栏双通知托盘 `* 2` 双倍高度遮挡项目列表）— 已由 `conn-banner.css:265-277`（`678d65559`）收口。
  - **本轮 `[CLEAN]` 零冲突全量根治（24 项 = Wave 189 后端/MCP/CLI 9 项 + Wave 190 桌面界面 15 项）**：全部位于主工作区 100% 洁净文件，零触碰主工作区脏 `openapi.json`/`sdk.gen.ts`/`api.mdx`/`en-US.json`/`zh-CN.json` 及兄弟脏源码。
  - **显式顺延边界（5 项）**：
    - `EF-07`–`EF-10`（OpenAPI/JS SDK/双语 API 文档强耦合的 `DefaultSkillRefSchema` 正则暴露、`GET /attachment` `If-None-Match` 声明、`GET /project/current` 持久化注册描述、`GET /expert-squad/inspect` 物理选择器判别类型）：主工作区当前由并行兄弟任务持有 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` 未提交改动；按 `AGENTS.md` 第六节避免覆盖并发 OpenAPI/SDK 产物，显式顺延至兄弟 OpenAPI 提交合并后单源落地。
    - `EH-09`（HTML 预览阻断表单提交后的可见本地化提示文案）：新增双语提示需编辑主工作区当前脏 `packages/overlay/src/i18n/{en-US,zh-CN}.json`，在严守双语一致且不触碰脏词典前提下顺延至词典洁净后补齐。

---

## 2. 共享机制横向审计与单源根治设计（24 项 `[CLEAN]`）

### 2.1 Wave 189 — 后端重试计量、MCP 作用域连接与 CLI 契约（9 项 `[CLEAN]`）

1. **`EE-01`（P2 · Bug）+ `EE-03`（P3 · Contradiction）物理重试尝试在冷崩溃丢失及中止后错误覆写先期失败原因与时间**：
   - **横向审计**：`session/processor-provider-step.ts:349-381` 仅在 `started`（首次发送时）与 `terminal` 时调用 `recordProviderActivityEvent`，忽略全部 `retry` 事件；`session/provider-activity-facts.ts:95-145` 在 `terminal` 统一按单一 `outcome` 与 `event.ts` 批量合成所有未计量行，且 `settleAbandonedProviderActivity` 未传 `attempts` 导致第 3 次尝试被强杀后恢复将 `attempt_count` 坍缩为 `1`、吞掉前 2 次 503 失败。
   - **单源根治**：
     - 抽取单一零环写入原语 `packages/opencorvus/src/usage/unmeasured-attempt.ts`（`unmeasuredAttemptRequestID`、`recordUnmeasuredAttemptInTransaction`、`countActivityUnmeasuredAttemptsInTransaction`、`recordStandaloneUnmeasuredAttempt`），以 `ProviderUnmeasuredAttemptTable` 为唯一事实来源；
     - `session/processor-provider-step.ts` 在 `event.type === "retry"` 且 `!phase.pendingStart` 时同步调用 `recordProviderActivityEvent(input.assistantMessage.id, event)`；
     - `session/provider-activity-facts.ts` 在 `retry` 时立即将第 `event.attempt` 次失败尝试以真实 `outcome: "failed"` 与真实发生时间 `event.ts` 持久化落库；在 `terminal`（含 `settleAbandonedProviderActivity`）读取已落盘的既有重试行数 `existingUnmeasuredCount`，推导出真实 `resolvedAttempts = Math.max(event.attempts ?? (existingUnmeasuredCount + 1), existingUnmeasuredCount + 1)`（当 `event.outcome !== "done"` 或存在 `existingUnmeasuredCount` 时完整保留真实物理尝试次数），仅对先期未补齐的 `1..resolvedAttempts-1` 记 `"failed"`，仅在 `event.outcome !== "done"` 且 `measuredAttempts === 0` 时对最终尝试 `resolvedAttempts` 记 `event.outcome === "aborted" ? "aborted" : "failed"`（带 `event.ts`），彻底保护先期重试的真实 `failed` 归因与时间戳，同时在冷崩溃恢复时精确还原第 3 次中止 + 前 2 次失败。
2. **`EE-04`（P2 · Fragmentation）项目记忆与全部 `collectLLMText` 辅助调用重试绕过未计量尝试账本**：
   - **横向审计**：全仓检索 `collectLLMText` 共 13 处辅助调用点（`memory/project-memory-organizer.ts`、`memory/organizer-runtime.ts`、`session/compaction-fold.ts`、`session/habit-guard.ts`、`session/prompt/title.ts`、`session/composer-prediction.ts`、`project/vcs-commit-message.ts`、`provider/operations.ts`、`rsi/*`），均未向 `collectLLMText` 传递持久化未计量重试记录器，导致 503 重试与失败/中止尝试在 `provider_unmeasured_attempt` 完全消失。
   - **单源根治**：在 `packages/opencorvus/src/llm/activity.ts` 的 `collectLLMText` 统一接入 `recordStandaloneUnmeasuredAttempt`（在 `retry` 写入 `outcome: "failed"`、在非 `"done"` `terminal` 写入最终尝试的 `"aborted"`/`"failed"`），通过 `SessionTable` 核验真实 `session_id`/`project_id`（拒绝写入非会话伪 ID），同时在 `LLMActivityContext` 支持可选 `agentID` 并由 `memory/organizer-runtime.ts` 透传 `agentID: "memory"`；零触碰主工作区脏文件 `memory/project-memory-organizer.ts` 与 `usage/index.ts`，全仓 13 处辅助调用单源自动生效。
3. **`EF-01`（P2 · Bug）直调 `MCP.callScopedTool` 在冷连接报工具缺失并污染缓存快照**：
   - **根因**：`mcp/scoped-tools.ts:161-173` 向 `withScopedClient` 传入 `skipToolListVerification: true`，`mcp/connection-factory.ts:368,386-391` 初始化空 `capabilitySnapshot` 且跳过 `tools/list`，随后 `callScopedTool` 立刻从空快照查找 `toolName` 失败，且 `scoped-connections.ts` 复用该未验证连接导致后续 `scopedToolInfo` 继续读空快照失败。
   - **单源根治**：在 `McpConnection`（`mcp/contracts.ts`、`mcp/connection-factory.ts`、`mcp/inventory.ts`）显式记录 `toolInventoryVerified: boolean`（`skipToolListVerification: true` 建连时为 `false`，经 `refreshConnectionCapabilityInventory(..., "tool")` 或 `commitConnectionCapabilityInventory` 成功提交后置 `true`）；在 `mcp/scoped-tools.ts` 提取单一 `ensureVerifiedToolInventory` 辅助函数，在 `scopedToolInfo` 与 `callScopedTool` 中按需验证刷新工具清单，同时仅在已持有不可变工具定义的 `callScopedToolDefinition` 保留 `skipToolListVerification: true`。
4. **`EF-02`（P2 · Bug）+ `EF-03`（P2 · Bug）`debug rg` 重复标量参数抛出 `TypeError` 且空值参数静默丢弃筛选或上限**：
   - **根因**：`cli/cmd/debug/ripgrep.ts` 缺失 `requiresArg: true`、标量收敛、扁平 `glob` 归一化与统一上限校验。
   - **单源根治**：在 `cli/cmd/debug/ripgrep.ts` 复用 `coerceSingleString` 与 `requiresArg: true` 校验 `--query`（禁止重复与空白），将 `files` 与 `search` 的 `--glob` 统一收敛为非空扁平 `string[]`（`requiresArg: true`），并以单一 `parseRipgrepLimit`（`requiresArg: true`，支持最小值 `0`/`1`，拒绝重复与空白/非法数字）抛出 `CliValidationTypeError`。
5. **`EF-04`（P3 · Fragmentation）附着列表命令 `ledger`/`mission`/`task` 未本地拦截重复或空 `--search`**：
   - **单源根治**：在 `cli/cmd/ledger.ts`、`cli/cmd/mission.ts`、`cli/cmd/task.ts` 为 `--search` 统一启用 `requiresArg: true` 与 `coerce: coerceSingleString("--search")`，保留 `task.ts` 请求边界的 `q` 字段映射。
6. **`EF-05`（P3 · Bug）`debug file tree missing` 抛出原始 `"Unexpected error"` 而非 `CliInputError`**：
   - **单源根治**：在 `cli/cmd/debug/file.ts` 的 `FileTreeCommand` 捕获目标目录缺失（`ENOENT`）或非目录（`ENOTDIR`）错误并统一转为本地化 `CliInputError`，与 `debug file list` 对齐。
7. **`EF-06`（P3 · Contradiction）`OPENCORVUS_LANG=zh-CN` 下 `stats`/`debug rg`/`models` 诊断与帮助回退为英文**：
   - **单源根治**：在 `cli/cmd/stats.ts`、`cli/cmd/debug/ripgrep.ts` 与 `cli/cmd/models.ts` 使用现有 `local(en, zh)` 统一本地化校验报错、Provider 查询诊断与命令说明，完整保留选项名、Provider ID 与数值原貌。

### 2.2 Wave 190 — Overlay 桌面端交互、焦点、一致性与布局（15 项 `[CLEAN]`，零触碰 `i18n/*.json`）

1. **`EG-02`（Medium）定时任务暂停/恢复瞬间将“上次运行”改写为“从未”**：在 `settings/scheduled-automations/controller.ts` 定义单一收据合并函数 `mergeAutomationStatusReceipt`，仅以已确认状态收据更新定义/状态/修订/下次运行字段、保留已确认的 `lastRun`/`failureCount`/`lastError`，并随后触发权威 `load(current.id)` 刷新。
2. **`EG-03`（High）已送达并完成回复的排队消息残留“送达未确认”警告**：在 `services/session-inbox.ts` 与 `components/ChatComposer.submission.ts` 将已发送的 `requestID` 传入 `onDispatch` 并在 `receipt_unconfirmed` 失败状态记录 `{ sessionID, requestID }`；新增响应式对账 effect 同时监听当前 `sessionInboxView(sessionID)` 与已发布会话消息（匹配 `sessionInboxRequestID === requestID`），一旦服务端确认入队或进入对话转录即自动清除该条过期警告，保留新草稿。
3. **`EG-04`（High）已成功派发的 Mission 因后续打开超时被误报为“Mission 操作失败”**：在 `app/ledger-missions.ts` 拆分 `dispatchMission` 与 `openMissionSession` 异常边界（打开失败抛出具名 `MissionDispatchOpenError`）；在 `components/MissionBoard.model.ts` 与 `MissionBoard.tsx` 单独呈现可重试的打开提示（复用现有双语 `automations.error.session_open_failed` 与 `mission_board.draft_saved.open` 按钮），绝不将已成功派发的 Mission 标为派发失败，并在成功打开或刷新确认后自动收敛。
4. **`EG-05`（Medium）命令面板在长共享路径下截断同名项目唯一区分父目录**：在 `components/CommandPalette.commands.ts` 复用 `projectDirectoryHints` 为重名项目计算最短区分父级（如 `alpha`/`beta`），将其前置到提示前缀中（`Project · alpha · <fullPath>`），确保 150% 缩放 `1024×768` 下键盘用户立即可辨。
5. **`EG-06`（Medium）归档永久删除 Mission 确认弹窗遗漏子任务范围**：在 `components/settings/ArchivePanel.tsx` 对 `row.kind === "mission"` 改用现有双语 `t("mission_board.delete.confirm", { title: confirmTitle })`，并在 `row.taskStats.total > 0` 时追加现有双语子任务统计行（`t("mission_board.child_tasks")` + `t("mission_board.task_progress[_one]")`），完整披露删除影响面。
6. **`EG-07`（High）多行草稿下 `@` 引用弹窗列表高度塌陷导致选中项不可见**：在 `components/ComposerMentionMenu.tsx` 与 `styles/surfaces/composer.02-mentions-toolbar.css` 为菜单分配不低于“粘性分类头 + 完整单行选项”的最小可用高度预算，并在上方空间不足时允许浮层贴齐视口上界而非将列表压至不可见，同时补充 `scroll-padding-top` 防止选中行被粘性分类头遮挡。
7. **`EG-08`（Low）Usage 图表项滚出视口后浮层提示滞留屏幕顶部**：在 `components/ui/Tooltip.tsx` 在 `resolvedOpen()` 期间监听滚动祖先的 `scroll` 事件（含捕获阶段与窗口尺寸变化），一旦 `triggerEl` 完整滚出任一裁切滚动容器或视口边界即调用 `closeNow()`，同时完整保留键盘焦点与列表选中状态。
8. **`EH-01`（High）终端“最近命令”将 PowerShell 换行重绘回显混入聊天草稿**：在 `services/terminal-command-capture.ts` 强化 `menuEcho` 剥离与多块/跨行重绘回显清理逻辑，在输出首部按规范化提交命令行识别并剥除跨行/截断重绘前缀（含 PSReadLine 重绘残留），保证历史记录与发送至聊天的文本仅包含真实命令输出。
9. **`EH-02`（High）HTML 交互产物内点击同文档 `#fragment` 链接加载空白应用壳**：在 `utils/html-preview-theme.ts` 的预览文档桥接脚本中接管同文档 `href="#..."` 点击（`event.preventDefault()` + 解码目标 ID / `a[name]` + `scrollIntoView` 与焦距转移、`#`/`#top` 回顶），与 `services/project-html.preview.ts` 保持单源一致，杜绝 `about:srcdoc` 跳离至 `/ui/#...`。
10. **`EH-03`（Medium）Git Review 手动刷新不重读 `/vcs` 元数据导致 Commit 持续禁用**：在 `components/ChangesPanel.tsx` 点击刷新按钮时同步调用 `loadMeta(dir, captureApiAuthority())` 重读项目 VCS 元数据，并在切入 `git`/`branch` 视图且存在 `vcsError` 或缺失 `vcs` 时主动触发恢复读取，使刷新可一键恢复分支切换与提交能力。
11. **`EH-04`（Medium）Git Review 对已知删除文件仍开放“阅读当前文件”导致 404**：在 `services/diff.ts` 与 `components/changes-read.ts` 统一按当前工作树物理存在性（`entry.entryIdentity !== "absent"`）解析 `currentFilePath`——对 `status === "deleted"` 且工作树无重建副本的变更置空 `currentFilePath` 以禁用“阅读当前文件”，同时保留历史版本行点击与“预览此版本”读取删除前内容。
12. **`EH-05`（Medium）紧凑分屏表格视图截断电子表格公式安全警示**：在 `styles/surfaces/workspace.03a-editor-preview.css` 移除 `max-height: 360px` 下 `.file-editor-table-preview .msg-artifact-table__footer-notes > *` 的 `overflow: hidden; text-overflow: ellipsis; white-space: nowrap;`，允许公式警示完整换行可读并保持 `.msg-artifact-table__scroll` 单一滚区。
13. **`EH-06`（Medium）在“已置顶”筛选下取消置顶最后一项后检视器滞留于空列表旁**：在 `components/ArtifactSpace.gallery.ts` 区分画廊列表选择与显式直链选择；`handleTogglePin` 刷新后若当前画廊选中项不再位于结果集，立即切换至相邻存活项，若结果集为空则关闭检视器并将焦点平滑恢复至清空筛选按钮或搜索框。
14. **`EH-07`（Low）时间线键盘导航切换事件后详情区停留在检视器视口外**：在 `components/interactive-artifact/TimelineArtifact.tsx` 在键盘导航更新选中事件后，以 `requestAnimationFrame` 将选中的详情状态条滚入最近滚动容器可见区（`block: "nearest"`），同时不抢走时间线宿主焦点。
15. **`EH-08`（Low）紧凑产物空间检视器首屏被重复元信息与内嵌标题占满**：在 `styles/surfaces/artifact-space.css` 对非展开态检视器收紧顶栏垂直间距与元信息密度，并在内嵌 `.msg-artifact:not(:popover-open) > .msg-artifact__header` 隐藏已被外层检视器完整展示的重复标题与类型徽章（完整保留复制/下载/展开等工具操作），让时间线事件、关系网络节点与表格数据在首屏立即可见。

---

## 3. 分波次实施与验证计划

- **Wave 189（后端/MCP/CLI 9 项 `[CLEAN]`）**：实施 `EE-01`/`EE-03`/`EE-04`/`EF-01`–`EF-06` -> 编写聚焦正向契约测试 `packages/opencorvus/test/round36-worktree-slices-ee-ef-remediation.test.ts` -> 运行新测试 + 关联回归测试 + `packages/opencorvus` `typecheck` + `check:module-topology` + `check:architecture-index`。
- **Wave 190（Overlay 桌面端 15 项 `[CLEAN]`，零触碰 `i18n/*.json`）**：实施 `EG-02`–`EG-08`、`EH-01`–`EH-08` -> 编写纯逻辑正向契约测试 `packages/overlay/test/round36-eg-eh-contracts.test.ts`（零 DOM/UI 自动化）-> 运行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`）-> 启动隔离服务 `19315`/`19325`（严格流式 `nonStreamingCount = 0`），以 Windows Node.js Playwright 有头可见 Chromium（`headless: false`，`--force-device-scale-factor=1`）逐项实机复验并人工 `read_file`（`high`）逐张核验修复后截图。
- **汇入主工作目录、验证推送与清理**：核对主工作目录脏改动边界 -> 将本轮全部洁净文件安全汇入 `D:\myhexin-local\opencorvus` -> 复跑关键校验与精确路径提交 -> `git fetch origin main && git merge origin/main --no-edit` -> 完整通过 `.husky/pre-push` 推送至 `origin/main` -> 核实全部提交已达远端且全部隔离端口空闲后清理 `D:\myhexin-local\opencorvus-wt-r35-19311` 与临时分支 `tmp/r35-19311-ee-eh`。

---

## 4. Delivery Ledger（交付与验证台账）

- **Wave 189 — 后端辅助调用未计量重试、MCP 作用域连接与 CLI 契约（7 项本轮洁净合入：`EE-04`/`EF-01`–`EF-06`；`EE-01`/`EE-03` 在工作树实机根治后于合入前夕已由主线 `1903857bb` 以 `ProviderActivityAttemptTable` 同义收口，本轮保留主线单一事实来源并在正向测试中联合回归验收）**：
  - 变更文件（14 个源码文件 + 1 个新增写入原语 + 1 个正向契约测试文件）：
    - `packages/opencorvus/src/usage/unmeasured-attempt.ts`（新增单一零环写入原语）
    - `packages/opencorvus/src/llm/activity-contract.ts`、`packages/opencorvus/src/llm/activity.ts`、`packages/opencorvus/src/memory/organizer-runtime.ts`
    - `packages/opencorvus/src/mcp/contracts.ts`、`packages/opencorvus/src/mcp/connection-factory.ts`、`packages/opencorvus/src/mcp/inventory.ts`、`packages/opencorvus/src/mcp/scoped-tools.ts`
    - `packages/opencorvus/src/cli/cmd/debug/ripgrep.ts`、`packages/opencorvus/src/cli/cmd/debug/file.ts`、`packages/opencorvus/src/cli/cmd/ledger.ts`、`packages/opencorvus/src/cli/cmd/mission.ts`、`packages/opencorvus/src/cli/cmd/task.ts`、`packages/opencorvus/src/cli/cmd/stats.ts`、`packages/opencorvus/src/cli/cmd/models.ts`
    - `packages/opencorvus/test/round36-worktree-slices-ee-ef-remediation.test.ts`（新增聚焦正向契约测试，同时覆盖 `EE-01`/`EE-03`/`EE-04`/`EF-01`–`EF-06`）
  - 实机与静态验证：
    - `bun run check:module-topology`：通过（`2165 modules, 12995 static edges, static cycles 0; server cycles 0; 11 clean imports passed`）；
    - `bun run --cwd packages/opencorvus typecheck`：通过（0 errors）；
    - `bun test --timeout 120000 test/round36-worktree-slices-ee-ef-remediation.test.ts test/mcp/tool-cancellation-projection.test.ts test/llm/activity.test.ts`：通过（`46 pass, 0 fail, 165 expect() calls`）。
- **Wave 190 — Overlay 桌面端交互、焦点、一致性与布局（15 项 `[CLEAN]`：`EG-02`–`EG-08`/`EH-01`–`EH-08`，零触碰 `i18n/*.json`）**：
  - 变更文件（26 个源码/样式文件 + 1 个纯逻辑正向契约测试文件，零 UI 自动化测试）：
    - `packages/overlay/src/components/settings/scheduled-automations/controller.ts`（`EG-02`）
    - `packages/overlay/src/services/tree/contracts.ts`、`packages/overlay/src/services/tree/message-facts.ts`、`packages/overlay/src/services/tree-writer.ts`、`packages/overlay/src/services/session-inbox.ts`、`packages/overlay/src/services/chat.session.ts`、`packages/overlay/src/services/chat.ts`、`packages/overlay/src/components/ChatComposer.contract.tsx`、`packages/overlay/src/components/ChatComposer.submission.ts`（`EG-03`）
    - `packages/overlay/src/app/ledger-missions.ts`、`packages/overlay/src/components/MissionBoard.model.ts`、`packages/overlay/src/components/MissionBoard.tsx`（`EG-04`）
    - `packages/overlay/src/components/CommandPalette.commands.ts`（`EG-05`）
    - `packages/overlay/src/components/settings/ArchivePanel.tsx`（`EG-06`）
    - `packages/overlay/src/components/ComposerMentionMenu.tsx`、`packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css`（`EG-07`，并在高分辨率截图复核中额外发现并修复了 `.composer-mention-menu` 缺少 `z-index: var(--ui-z-overlay)` 导致多行草稿文字穿透浮层的层叠缺陷及帧间位移防抖动）
    - `packages/overlay/src/components/ui/Tooltip.tsx`（`EG-08`）
    - `packages/overlay/src/services/terminal-command-capture.ts`（`EH-01`）
    - `packages/overlay/src/utils/html-preview-theme.ts`（`EH-02`）
    - `packages/overlay/src/components/ChangesPanel.tsx`（`EH-03`）
    - `packages/overlay/src/services/diff.ts`、`packages/overlay/src/components/changes-read.ts`（`EH-04`）
    - `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`（`EH-05`）
    - `packages/overlay/src/components/ArtifactSpace.gallery.ts`（`EH-06`）
    - `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`（`EH-07`）
    - `packages/overlay/src/styles/surfaces/artifact-space.css`（`EH-08`）
    - `packages/overlay/test/round36-eg-eh-contracts.test.ts`（新增纯 `.ts` 逻辑正向契约测试）
  - 静态校验、构建与真实可见有头 Chromium 视觉复验：
    - `packages/overlay` `check:i18n`（2 locales, 6105 top-level keys）、`check:css-tokens`（15725 references across 2 documents, 296 acyclic tokens）、`typecheck`（0 errors）、`bun test test/round36-eg-eh-contracts.test.ts`（`6 pass, 0 fail, 22 expect() calls`）、`bun run build`（Vite 生产构建 + `check:renderer-surface` 通过）；
    - 隔离服务 `19315`/`19325`（严格流式 **15/15**，`nonStreamingCount = 0`，`pageErrors = []`）下，以 Windows Node.js Playwright 可见有头 Chromium（`headless: false`、`--force-device-scale-factor=1`）逐项实机复验并人工 `read_file`（`high`）逐张复核修复后截图：
      - `EG-05`（`1024×768` Dark `150%`）：命令面板在长共享路径下前置展示 `Project · beta` 与 `Project · alpha`；
      - `EG-06`（`1280×720` `zh-CN` Dark `100%`）：归档永久删除 Mission 弹窗完整披露“及其完整对话记录和子任务历史”；
      - `EG-07`（`1024×768` `zh-CN` Dark `150%`）：30 行多行草稿下 `@` 引用浮层清晰压于输入框之上，列表高 `196px`、完整展示分类头与两条可选技能，零穿透；
      - `EG-08`（`1440×900` `en-US` Light `125%`）：Usage 滚离视口后浮层计数 `1 -> 0` 自动收起；
      - `EH-02`（`1440×900` `en-US` Dark `125%`）：HTML 交互产物内点击 `#link-next` 停留在 `about:srcdoc` 并滚至 `Section Two Target`；
      - `EH-03`/`EH-04`（`1440×900` `en-US` Light `100%`）：模拟 `/vcs` 瞬时 503 后手动刷新恢复分支与提交能力（`commitDisabledAfterRefresh = false`），`deleted.txt` 禁用“阅读当前文件”（`openCurrentDisabled = true`）；
      - `EH-05`（`1100×680` `en-US` Light `100%`）：紧凑表格视图公式安全警示三行完整换行（`whiteSpace = normal`、`scrollWidth = clientWidth = 311`）；
      - `EH-06`（`1100×760` `en-US` Light `100%`）：`Pinned` 筛选下取消置顶最后一项后检视器立即关闭（`inspectorOpenAfterUnpin = 0`、`emptyVisible = true`）；
      - `EH-07`/`EH-08`（`1100×760` `zh-CN` Dark `125%`）：紧凑检视器去重内嵌标题、首屏即见时间线控件与画布，`End` 键将 `West shipment / evt3` 详情自动滚入视口且焦点保留在时间线宿主（`focusOnTimeline = true`）。
- **显式顺延（5 项）**：`EF-07`–`EF-10`（耦合主工作区并行兄弟任务持有的脏 `packages/sdk/openapi.json` / `sdk.gen.ts` / `types.gen.ts` / `api.mdx`）与 `EH-09`（需新增双语词条且主工作区 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 当前脏），待主工作区对应共享产物合入洁净后单源补齐。
- **架构索引与隔离清理**：`bun run check:architecture-index` 通过；全部隔离端口 `19311`–`19325` 核验零残留；全部洁净改动经安全汇入主工作目录 `D:\myhexin-local\opencorvus` 精确提交、合并 `origin/main` 并通过完整 `.husky/pre-push` 推送后删除临时工作树 `D:\myhexin-local\opencorvus-wt-r35-19311` 与分支 `tmp/r35-19311-ee-eh`。

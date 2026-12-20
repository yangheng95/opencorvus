# OpenCorvus `0.3.0beta` 发布前全链路算法与前端深度审计及根因修复方案

- **日期**：2026-12-20
- **审计基线**：`bf0402e04`（含 Wave 28–33、Wave M4-1～M4-4、以及两轮双臂对照实验修复 `e9165e822` 与 `ad1450026`）
- **目标版本**：`0.3.0beta`（规范 Semantic Versioning，简称 SemVer：`0.3.0-beta`）

## Recall

- **用户原始要求**：
  1. 在确定算法与前端无缺陷后发布新版 `0.3.0beta`。
  2. 主动深挖与复查自身负责的算法和前端范围，不因外部状态被动等待。
- **验收指标**：
  - 全部全仓静态检查、架构拓扑检查、控制状态冗余检查、路由/文档/国际化（Internationalization，简称 i18n）/层叠样式表（Cascading Style Sheets，简称 CSS）检查通过。
  - `packages/overlay` 全量 258 个非用户界面（User Interface，简称 UI）服务/状态/协议单元测试（`bun run --cwd packages/overlay test:unit`）100% 通过，`packages/overlay` 生产构建（`dist-vite` + `check:renderer-surface`）通过。
  - 后端核心会话（Session）、消息总线（Bus）、压缩（Compaction）、工作树（Worktree）、工具、渠道运行时（Channel Runtime）、命令行界面（Command-Line Interface，简称 CLI）、原生进程监督器（Process Supervisor）、专家团（Expert Squad）与任务（Mission）测试集 100% 通过。
  - 在构建后的最新 `dist-vite` 上，以真实可见桌面端图形用户界面（Graphical User Interface，简称 GUI，Node.js Playwright `headless: false`、`1440×900`、`en-US` + `zh-CN`、浅色与深色主题）执行端到端交互和人工截图视觉复核，确认无视觉、控制台、网络和状态投影缺陷。
  - 按 `RELEASE.md` 与 `AGENTS.md` 编写中英双语实质性 `CHANGELOG.md`（`## 0.3.0beta - 2026-12-20`），完成 `version:bump` / `version:check`、提交推送与 `./script/release 0.3.0beta` 交付验证。
- **硬约束**：
  - 仅做根因修复，禁止后备路径（fallback）、旧协议兼容层、影子状态或负向断言测试。
  - 禁止新增、修改或运行任何 UI 自动化测试（如 Playwright test、DOM/组件快照断言）。
  - 严禁触碰宿主机 `127.0.0.1:15124` 服务或无关工作区改动；不使用 `--no-verify`、`git reset`、`git clean` 或整仓恢复。
- **已读资料与全仓搜索结果**：
  - 全仓静态门禁：`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`、`turbo run typecheck`（9/9）、`check:module-topology`、`check:control-lease-owners`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:i18n`、`check:css-tokens`、`check:package-topology`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`check:release-mutation-topology`、`packages/web`（`astro check` + `test:web`）均已通过；仅 `check:control-state-redundancy` 报 1 项未分类字段错误。
  - 全量 `packages/overlay` 258 个单元测试文件与多批后端核心套件已完成扫描，并交叉检索 `SessionPromptState`、`SessionPromptOwner`、`Bus.publishForProjectInTransaction`、`Database.effect`、`reloadProjectScope`、`isMcpServerStatus`、`PtyStreamEnd`。

---

## 一、深度审计确认的 6 项根因缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 数据/控制流根因 | 根因修复方案 |
| --- | --- | --- | --- | --- | --- |
| **Bug #7** | P1 | 治理门禁 / SQLite 控制状态 | `bun run check:control-state-redundancy` 失败：`bus_publication_owner.retain_history: unclassified persisted field` | OCV2 v20 迁移（`bus-retention-v20.ts`）为 `BusPublicationOwnerTable` 增加不可变保留策略列 `retain_history`（`0` 可释放 / `1` 保留历史），但 `packages/opencorvus/script/control-state-redundancy-check.ts` 未在 `CONTROL_STATE_INVENTORY.BusPublicationOwnerTable` 中登记 `policy: ["retain_history"]`。 | 在 `CONTROL_STATE_INVENTORY.BusPublicationOwnerTable` 中补充 `policy: ["retain_history"]`，并复跑 `check:control-state-redundancy`。 |
| **Bug #8** | P0 | 会话运行时 / 消息修改接口与独立压缩 | 1）`test/session/compaction-file-observations.test.ts` 10 个用例稳定报错 `Session.BusyError`；2）生产接口 `DELETE /session/:id/message/:msgID` 与 `PATCH/DELETE /session/:id/message/:msgID/part/:partID` 在任意已完成对话处于空闲待命（Idle Standby）态时误报 `409 Busy`。 | 每轮正常结束（`finish: "stop"`）后，`SessionLoop` 主动调用 `SessionPromptState.enterStandby(sessionID, owner, { idle: true })` 保留热待命代际（`match.standby = true`、`active_input_message_id = null`、`SessionStatus = idle`、`callbacks = []`）。Wave 23 引入的 `Session.assertPromptIdle` 仅检查 `hasOwnedPromptInAnyDirectory(sessionID) \|\| currentInTransaction(db, sessionID)`，将空闲待命会话误判为执行中。 | 在 `SessionPromptState` 导出单一权威谓词 `idleStandbyGeneration(sessionID)`（与 `startExclusive` 共享同一空闲待命判定）；`Session.assertPromptIdle` 放行“本进程空闲待命且持久化 `SessionPromptOwner` 同代际且 `active_input_message_id === null`”的会话，继续严格拦截活跃执行、中止中、等待控制、预约中及跨进程活跃持锁会话。补充正向契约测试覆盖待命态外部编辑/删除与活跃态 `BusyError`。 |
| **Bug #9** | P1 | 前端 Overlay 配置作用域所有权 | `packages/overlay/test/config-load-ownership.test.ts`（1 项）与 `packages/overlay/test/project-configuration-ownership.test.ts`（2 项）失败：退出项目或无目录刷新时多发出 `GET global/providers`、`GET global/providers/auth` 与重复 `GET global/config`。 | 首轮修复在 `reloadProjectScope()` 的无目录（`!directory`）分支也调用了 `loadProviderInfo(...)`，而无目录 `loadProviderInfo` 内部会再次请求 `global/config`，破坏了关闭项目时仅请求一次 `global/config` 的单一作用域契约。 | 仅保留非空目录跨项目切换分支中的 `loadProviderInfo(...)`，移除 `!directory` 分支中的冗余调用。 |
| **Bug #11** | P0 | 消息总线 / SQLite 提交后副作用所有权 | `test/session/compaction-single-step.test.ts` 4 个失败恢复用例稳定抛出 `Database.close rejected because 1 post-commit effect(s) are active`。 | 提交 `b6827338c` 在 `Bus.publishForProjectInTransaction` 的本地实时投影分支写成单表达式箭头 `Database.effect(() => Database.runOutsideContext(() => runAsInstanceActivity(() => publishPrepared(...)).catch(...)))`，隐式将异步 `Promise` 返回给 `Database.effect`。这导致 `activeEffects` 与 `effectOwnerContext` 在整个异步订阅分发期间保持占用，不仅使紧邻提交后的 `Database.close()` 失败，还会阻断订阅方触发的数据库生命周期活动；而 `publishPrepared` 本身已通过 `RuntimeExecutionSettlement.reserve("protocol_publication", ...)` 与 `runAsInstanceActivity` 管理异步生命周期（与持久化 outbox 分支一致）。 | 将该 `Database.effect` 回调改为显式同步语句块（`void runAsInstanceActivity(...)`），与持久化 outbox 分支保持同一所有权语义，避免向 `Database.effect` 泄露异步 `Promise`；补充正向契约测试验证本地投影后 `Database.close()` 与实时订阅送达均正常。 |
| **Bug #12** | P1 | 前端 Overlay MCP 测试契约漂移 | `packages/overlay/test/mcp-service.test.ts:110` 失败：`mcp/project returned an invalid status for "browser"`。 | Wave 22（`a753b274c`）已在后端 `MCPStatus` 与前端 `isMcpServerStatus` 中彻底退役 `scope: "execution"` 字段，全仓源码无任何残留调用方，但遗漏更新 `mcp-service.test.ts:99-100` 的过时测试载荷。 | 按现行 `MCPStatus` 契约更新 `mcp-service.test.ts`，保留全部现行状态验证，并正向验证包含已退役 `scope: "execution"` 的非法载荷映射到明确校验错误。 |
| **Bug #14** | P1 | 前端 Overlay 终端 PTY 测试契约漂移 | `packages/overlay/test/pty-service.test.ts` 导入崩溃：`Export named 'resolvePtyProcessExitCode' not found in module '../src/services/pty.ts'`。 | Wave 22 将伪终端（Pseudo Terminal，简称 PTY）退出事件统一为 `@opencorvus-ai/transport-protocol` 的判别联合 `PtyStreamEnd`（`{ type: "exit", exitCode }` / `{ type: "close", code, reason }`），移除了旧 WebSocket 关闭码解析函数 `resolvePtyProcessExitCode` 并更新了 `pty.ts` 与 `TerminalPanel.tsx`，但遗漏更新 `pty-service.test.ts`。 | 按现行 `PtyOutputStreamEvent` 与 `PtyStreamEnd` 契约更新 `pty-service.test.ts`。 |
| **Bug #15** | P1 | 前端 Overlay 独立进程测试缺少语言包初始化 | 全量独立进程运行 `bun run --cwd packages/overlay test:unit` 时，`packages/overlay/test/task-scope-filter.test.ts` 报错 `MissingI18nKeyError: Missing i18n string for locale en-US: quote.pending` / `quote.requirement`。 | `right-dock-chat-bridge.ts` 将需求与目标引用文案接入 `i18n.ts` 的异步语言包后，独立进程单测 `task-scope-filter.test.ts` 未像 `right-dock-chat-bridge.test.ts` 一样先执行 `await setLocale("en-US")`。 | 在 `task-scope-filter.test.ts` 顶层补齐 `await setLocale("en-US")`，并完成全量 258 文件独立进程复验。 |
| **Bug #16** | P0 | 前端 Overlay 首页首次发送消息被静默吞掉 | 在可见桌面端 GUI 验收中发现：用户在欢迎页（`homeActive === true`）输入首条消息并点击发送后，系统虽创建了新的 Quick Workspace 与空白 `Draft` 会话并切入对话页，但首条消息留在输入框中完全未发送，且无任何报错提示。 | 提交 `f20f22914` 将 [App.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/App.tsx) 中的 `{props.composer(...)}` 改写为 `{props.composer(!props.homeActive && props.conversationItem() ? openGoalForm : undefined, renderGoalHud)}`。在 Solid.js 中，JSX 表达式内直接读取响应式信号 `props.homeActive` 与 `props.conversationItem()` 会使 `props.composer` 成为响应式重建工厂：一旦 `createGlobalConversationSession` 选中新会话并将 `homeActive` 从 `true` 切为 `false`（或后续 `conversationItem()` 刷新），Solid.js 会立即销毁并重建 `<ChatComposer />`，触发 `onCleanup(() => { submissionGeneration += 1 })`，使进行中的 `handleSubmit` 在 `submission.onDispatch()` 抛出 `AbortError` 并被静默吞掉，同时还会中断活跃上传与输入框焦点。 | 将 `AppProps.composer` 的 `onGoal` 参数改为稳定的响应式 accessor（`() => (() => void) \| undefined`），在 `App.tsx` 中用 `createMemo` 派生 `composerGoalAction` 传入 `{props.composer(composerGoalAction, renderGoalHud)}`，在 `OverlayRoot.tsx` 中通过 `<ChatComposer onGoal={onGoal()} ... />` 保持细粒度响应式传递，彻底消除 `ChatComposer` 在首页切入对话及会话元数据刷新时的销毁重建。 |

> **注**：审计同时发现 `knip` 报告 3 个仓库既有未使用文件（`packages/opencorvus/src/orchestrator/agent-coordination-session-lifecycle.ts`、`packages/opencorvus/src/rsi/index.ts`、`packages/script/src/packaged-task.ts`），与本任务修复范围无关，遵循 `AGENTS.md` 第二节仅记录不越权删除。

---

## 二、验证计划

1. **定向回归**：重跑 `check:control-state-redundancy`、`compaction-file-observations.test.ts`、`compaction-single-step.test.ts`、`wave23-session-runtime-bus-memory.test.ts`、`bus-*.test.ts`、`config-load-ownership.test.ts`、`project-configuration-ownership.test.ts`、`mcp-service.test.ts`、`pty-service.test.ts`。
2. **全量前端单测与构建**：运行 `bun run --cwd packages/overlay test:unit`（全量 258 文件）与 `bun run --cwd packages/overlay build`（`dist-vite` + `check:renderer-surface`）。
3. **全仓门禁**：复跑 `turbo run typecheck`、`check:module-topology`、`check:control-lease-owners`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:i18n`、`check:css-tokens`。
4. **可见桌面端 GUI 深度验收**：在隔离端口与隔离数据目录启动内置最新 `dist-vite` 的 OpenCorvus 服务，使用可见桌面浏览器（`headless: false`、`1440×900`）覆盖中英双语、浅深主题、对话/流式中止/续聊、右侧停靠栏（文件资源管理器新建重命名删除、多标签编辑器、Git 差异、终端）、任务看板/专家团、跨项目切换与设置/更新日志弹窗，逐张人工查验截图并确认零控制台/网络错误。
5. **版本发布交付**：编写 `CHANGELOG.md`（`## 0.3.0beta - 2026-12-20` 双语内容），通过 `check-release-notes.ts 0.3.0-beta`、`version:bump 0.3.0beta`、`version:check`，提交推送后执行 `./script/release 0.3.0beta` 并验证 GitHub Release 与官网日志。

# Specs Storage Index

- [OpenCorvus 0.3.22 正式版发布](records/2027-01/2027-01-02-release-0.3.22.md)
- [OpenCorvus 0.3.21 正式版发布](records/2027-01/2027-01-02-release-0.3.21.md)
- [桌面端持续实测与修复（Chat 与 Mission，第 106 轮起）](records/2027-01/2027-01-02-goal-desktop-journeys.md)
- [桌面端按需下载安装与 0.3.20 正式发布](records/2027-01/2027-01-01-manual-desktop-update-0.3.20.md)
- [桌面端广度实测与缺陷回归（Chat 与 Mission，第 40 轮起）](records/2027-01/2027-01-01-goal-desktop-journeys.md)

- [OpenCorvus 0.3.19 正式版发布方案与验收](records/2026-12/2026-12-31-release-0.3.19.md)
- [Harness Slices DE & DF Astra 实机审计与源码优化方案（Round 36 · 主工作目录：DF-01 在 `question/publication.ts` 新增 `askedOwnerDirectory` 并在 `question/index.ts` `decide` 跨同项目受管工作树自动路由至所属实例，根治父项目任务页回复/跳过子智能体待答问题 404；DE-01 在 `@opencorvus-ai/util/unicode-search` 新增 `unicodeNormalizedCaseFold` 统一全局个人偏好与 QuickNote 的 NFC 规范化检索；DE-02 在 `server/routes/rsi.ts` 八处只读路由声明 `x-opencorvus-directory` OpenAPI 请求头并统一字段级 400 冲突诊断且同步干净 `HEAD` OpenAPI/JS SDK；DE-03 为 `Instance` 新增 `ProjectAdmissionClosedError` 与 `tryProvide`/`tryProvideProjectIdentity` 使 `continuous-goal/controller.ts` 与 `engine/host-recovery.ts` 优雅跳过删除中项目消除 20 条重复调度错误；DF-03 在 `transport-protocol/tool-results.ts` 与 `tool.failure.ts` 将中途引导抢占 `ToolWavePreemptedError` 归类为 `skipped` 并提供双语文案消除误计失败；DF-07 在 `skill/manager.ts` 与 `skill-market/presentation.ts` 将重复导入技能改为结构化 `SkillImportError(duplicate_identity)` 并指明真实已存在 `SKILL.md` 来源；以及 DF-02 修复 `Dialog.tsx`/`QuickOpenDialog.tsx` 快速关闭抢回工作区搜索焦点落入聊天框、DF-04 预捕获终端分屏焦点状态并在关闭确认后保持焦点留在存活窗格、DF-05 扩展 `conversation-find-scope.ts` 与 `App.chat-title.tsx` 避免隐藏对话劫持全宽文档 `Ctrl+F` 并转发至可见右栏查找、DF-06 解析 `ProviderInUseByAutomationError` 展示阻塞定时任务与“前往定时任务”跳转钮并恢复焦点、DF-08 在 `expert-squad-description.ts` 与 `ConfigurationEditor.tsx` 本地化内置 `frontend-innovate` 配置字段并移除 `Benchmark-scoped` 内部措辞，含可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-31-harness-slices-de-df-astra-audit-and-optimization.md)
- [Harness Slices DC & DD Astra 实机审计与源码优化方案（Round 35 · 主工作目录：DC-01 在 `mcp/inventory.ts` 新增 `tool_and_prompt` 连接校验并在 `connection-factory.ts`/`resources-prompts.ts`/`notifications.ts` 与 `catalog-mcp-publications.ts` 同步淘汰 prompt 名称冲突连接并透出碰撞诊断；DC-02 为 `POST /session/{sessionID}/summarize` 声明 403 `DeclarativeHookBlockedError` 并完成干净 `HEAD` OpenAPI 3.1.1/JS SDK/双语 API 文档同步；DC-03 导出 `BinaryTextFileError` 并在 `tool/write.ts` 将二进制守卫前置到 `FileTime.assert` 之前避免“先 Read”死循环；以及 DD-01 将 SVG 图片经 `<img>` 与 `<canvas>` 光栅化为 PNG 修复灯箱复制失败、DD-02 抽离 `.image-preview-dialog__viewport` 使缩放灯箱复制反馈锚定标题栏下方永不裁切、DD-03 保留 `disabled_providers` 自定义服务商管理行并在项目级启用时显式覆写 `disabled_providers: []`、DD-04 新增 `spreadsheetCellValueState` 与 `document.result_unavailable` 在无缓存公式栏和对话引用中展示 `Result unavailable`/`结果不可用`、DD-05 在 `session-title.ts` 与 `rsi-presentation.ts` 全量本地化中文自进化已完成轮次 `侧聊 ·` 与 `（分支 #N）`，含 9 张可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-31-harness-slices-dc-dd-astra-audit-and-optimization.md)
- [Harness Slices DA & DB Astra 实机审计与源码优化方案（Round 34 · 主工作目录：DA-01 在 `storage/attachment-retention.ts` 同事务重放 `session_inbox_event`/`session_inbox_item` 活跃队列并为 `POST /:sessionID/inbox` 包裹 `withAttachmentAdmissions` 消除待准入附件被删导致重启卡队列；DA-02 在 `mission/projection.ts` 新增 `missionSessionInterruptible` 统一 Mission 状态与工作账本对重启恢复待答 `Question`/`Permission` 的 `running` 与 `interruptible: true` 信号；DA-03 移除私有 `x-opencorvus-compaction-request` 头，统一 `POST /:sessionID/summarize` 接入共享幂等请求身份头/体并在 `POST /:sessionID/abort` 增设 `expectedCompactionRequestID` 与干净 `HEAD` OpenAPI/JS SDK/双语 API 文档/ACP 同步；DA-04/DA-05/DA-06 注册本地与 `--attach` 只读 `project list` 与 `squad list` 命令、统一 `--json`/`--format json` 开关并全量本地化 `debug` 与 `--strict-command` 中文帮助；DB-01/DB-02 前后端全链路仅对 `billing.status === "priced"` 累加费用并在轮次用量弹层统一展示 `Unknown pricing`/`Unpriced tokens` 双语标签；DB-03 在 `App.tsx` 保持归档/恢复唯一稳定 `#solidChatComposer` 节点修复恢复后 `ResizeObserver` 退避失效；DB-04/DB-05 修复 `SelectControl` 选项行叠压并引入 `requestExcerpt` 与双行前置 `#<suffix>` 消歧；DB-06 在 `packages/util/src/dispatch-objective.ts` 确立唯一 `CANONICAL_DISPATCH_OBJECTIVE_HEADINGS` 单源消除后端 360 字预览截断与 `explore` 模板标题泄露；DB-07 抽离 `composerMountAvailableHeight` 扣除底部浏览器通知托盘内边距避免 150% 缩放长草稿裁切发送钮，含 11 张可见有头 Chrome 高分辨率视觉复核并实机复验并发修复 `DB-08`）](records/2026-12/2026-12-30-harness-slices-da-db-astra-audit-and-optimization.md)
- [Harness Slices CY & CZ Astra 实机审计与源码优化方案（Round 33 · 主工作目录：CY-01 新增 `projectRouteRequiresRegisteredProject` 与 `Instance.provide({ requireRegistered })`，在未注册目录上对 `/mcp/connect`、`/mcp/disconnect` 与 `/mcp/auth*` 前置返回 `404 NotFoundError` 消除连接成功即随临时实例销毁并避免复活已删项目；CY-02 与 CY-05 统一直连 MCP 工具结果物化 `title: key` 并在 ACP `projectTool` 中复用 `toolExecutionStatus(part.state, part.tool)` 与 `part.state.title || part.tool`，修正实时推送与 `session/load` 回放中 `is_error: true` 误报 `completed` 及标题清空问题；CY-03 统一 `requiredRequestIdentityOperationMetadata` 与 `requireIdempotentRequestID` 覆盖 `/continuous-goal/{kind}/{ownerID}` 与 `/session/provision`，并在 SDK 生成器中新增 `requireFlatSdkRequestIdentityFromOpenApi` 编译期强约束请求身份联合类型并同步 OpenAPI/SDK/双语文档；CY-04 在 `rsi/contracts/mutations.ts` 集中 `validateExactRsiBudgetUsd` 单源校验，精确区分负值、超上限与微美元精度诊断；以及 CZ-01 持久化右侧停靠栏浏览器模式（`embed`/`isolated`/`real`）并延迟隐藏 live 标签初始化导航消除项目恢复误启后台无头 Chromium、CZ-02 修复连接状态横幅与设置页返回按钮及滚动内容的遮挡和居中权重、CZ-03 在 `ArchivePanel` 监听后端恢复在线状态自动重试读取失败且不重放变更操作、CZ-04 与 CZ-05 为 Reveal.js 幻灯片跳转框补齐不透明主题外观与 `Enter`/`Escape` 退场焦点回归、CZ-06 为收件箱「已归档」空态提供独立中英文文案，含 14 张可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cy-cz-astra-audit-and-optimization.md)
- [桌面端连续实测与缺陷回归（Chat 与 Mission）](records/2026-12/2026-12-31-goal-desktop-journeys.md)

- [Harness Slices CW & CX Astra 实机审计与源码优化方案（Round 32 · 主工作目录：CW-01 为 `ActiveInstanceInput` 增设 `ifProjectClosing: "decline"` 并于 `project/delete.ts` 与 `task-api/cancellation.ts` 在 `assertSessionPromptSubtreeFinished` 前后统一以 `projectDeletionAdmission` 结算待答 `Question` 与 `PermissionAuthority`，消除删除项目 5 秒挂起与 HTTP 409 及后台心跳误报；CW-02 在 `session/snapshot-transfer.ts` 确立唯一 `assertTransferableSnapshotMessages` 规则与 `SessionSnapshotIncompleteToolError`，在 JSON 导出与 `Session.importSnapshot` 同步拦截未结本地 `pending`/`running` 工具调用并保留显式 `copySources` 派生历史；CW-03 在 `memory/search-text.ts` 集中 `classifyMemorySearchQuery` 与 `memoryLiteralExcerpt`，恢复项目记忆 Rollout 检索对 Emoji/符号查询的 NFC 项目隔离字面匹配；CW-04 统一 `cliOutputCapabilities` 与 `resolveTextOrJsonOutputFormat`，为 `models` 与 `stats` 补齐 `--json`/`--format json` 机器可读输出与结构化 `CliInputError` 错误信封；以及 CX-01 终端按窗格单源发布 `paneDisplayTitle` 修复分屏关闭确认误报主窗格名称、CX-02 将聊天顶栏窄容器策略收敛至缩放感知 `34em` 断点并在 Evolution 旁隐藏冗余 Fork 钮与紧凑化运行状态胶囊消除 150%/160% 缩放标题与状态裁切、CX-03 移除 `DiffView` 捕获阶段 `Escape` 劫持恢复版本阅读器内查找分层退场与聚焦回退、CX-04 定时任务暂停/恢复改用后台刷新并保活 `detailStatusButton` 焦点、CX-05 统一本地与市场技能安装结果通知并改用响应式 `details` 回调实现语言切换实时重译、CX-06 为产物空间画廊卡片与列表行补齐外围完整 `--oc-control-focus-shadow` 焦点环，含 15 张可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cw-cx-astra-audit-and-optimization.md)
- [Round 9 / 10 · Astra 实机深度审计（重载恢复/断连重连、并发切换、特殊路径/非 Git 与畸形输入容错）与根因修复方案](records/2026-12/2026-12-30-round09-astra-resilience-edgepaths-fixes.md)
- [Round 8 / 10 · Astra 实机深度审计（多项目隔离/删除、受管 Worktree 脏态与清理、命令面板、快速打开、焦点与 Esc 分层）与根因修复方案](records/2026-12/2026-12-30-round08-astra-multiproject-worktree-palette-fixes.md)
- [Round 7 / 10 · Astra 实机深度审计（完整设置中心：模型服务商、MCP 连接、消息通道、弹窗底栏、侧边导航与用量对账）与根因修复方案](records/2026-12/2026-12-30-round07-astra-settings-hub-fixes.md)
- [Round 6 / 10 · Astra 实机深度审计（专家团市场/配置、技能库、自进化 RSI 与个人/项目记忆）与根因修复方案](records/2026-12/2026-12-30-round06-astra-squads-skills-rsi-memory-fixes.md)
- [Round 5 / 10 · Astra 实机深度审计（产物空间、收件箱、定时任务与持续目标 HUD）与根因修复方案](records/2026-12/2026-12-30-round05-astra-space-mailbox-automations-goals-fixes.md)
- [Round 4 / 10 · Astra 实机深度审计（内置终端/分屏、右侧栏浏览器预览与富交互产物/Mermaid/Vega 图表）与根因修复方案](records/2026-12/2026-12-30-round04-astra-terminal-browser-artifacts-fixes.md)
- [Round 3 / 10 · Astra 实机深度审计（右栏 Review / Git Diff、文件树、编辑器/Markdown 预览、工作区搜索与 Side Chat）与根因修复方案](records/2026-12/2026-12-30-round03-astra-review-files-search-sidechat-fixes.md)
- [Round 2 / 10 · Astra 实机深度审计（多子任务 Mission、Operator Steer、看板/子智能体与简体中文 150% 缩放）与根因修复方案](records/2026-12/2026-12-30-round02-astra-mission-tasks-zh-fixes.md)
- [Round 1 / 10 · Astra 实机深度审计（Chat 生命周期、Composer 弹层、Live Ask 权限与 150% 缩放）与根因修复方案](records/2026-12/2026-12-30-round01-astra-chat-lifecycle-composer-fixes.md)
- [四路并行 Astra 真实大模型端到端 GUI 验收与实测缺陷根因修复方案](records/2026-12/2026-12-30-four-astra-gui-e2e-audit-and-fixes.md)
- [对齐 Codex 的右侧栏浏览器（Side Browser）联动、默认无头隔离启动与对话会话复用方案](records/2026-12/2026-12-30-codex-aligned-side-browser-and-headless-default.md)
- [Harness Slices CS & CT Astra 实机审计与源码优化方案（Round 30 · 主工作目录：CS-01 为 `tool_call: false` 纯文本模型在 `surface-resolver.ts` 发布完整空 routine 投影修复 Chat/Task/Mission 全链路 500 与重试风暴；CS-02 抽离共享 `settleOwnerlessCancelledSessions` 统一三处无主会话取消/归档入口并将取消态工具失败与中断恢复对齐 `MessageAbortedError` 消除冷重启后 `question` 工具永久滞留 `running`；CS-03 在 `opencorvus import --new-id` 与 `Session.importSnapshot` 补齐已完成工具 `artifactID`、嵌套 `attachments[]` 与 `capability_search` 揭示回执重绑定及局部归属校验；CS-04 新增 `StructuredOutputUnsupportedModelError` 在消息持久化前以 OpenAPI 已声明 HTTP 400 拒绝 `tool_call: false` 的 `json_schema` 请求并同步干净 `HEAD` OpenAPI/JS SDK/双语 API 文档；以及 CT-01 拆分最终单条状态栏与早期已结算轮次悬停/聚焦恢复的 Copy/Branch/Rewind 轻量操作条、CT-02 修复 `.msg-artifact-file__pdf-preview > .pdf-reading-layout` `flex: 1 1 auto` 解决内联/右栏/产物空间 Word 与 Excel 预览 0px 塌缩、CT-03 为终端命令捕获引入 `commandIdentified` 边界置信度在 ConPTY 重排失真时切换通用关闭确认文案、CT-04 为安全覆盖项重置加入作用域摘要确认弹窗与 `aria-disabled` 防焦点丢失、CT-05 统一本地化 7 类规范操作者停止/归档原因消除中文多步任务英文残留、CT-06 将图片预览复制反馈胶囊迁入 `.image-preview-dialog__body` 消除 150% 缩放遮挡尺寸栏、CT-07 为多交互产物标签补全渲染器专属图标与共享前缀消歧、CT-08 在归档对话收起重复禁用输入框保留顶部唯一只读横幅与紧凑状态胶囊，含可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cs-ct-astra-audit-and-optimization.md)
- [Harness Slices CU & CV Astra 实机审计与源码优化方案（Round 31 · 主工作目录：CU-01 修复 `continuous-goal/store.ts` 对 Task 根会话移交 Orchestrator 的最终轮次及 Mission 进程崩溃恢复链的持续目标用量归因并守住超预算人工消息隔离边界；CU-02 统一 `engine/mailbox.ts` 单条、全标已读与批量删除的 `GlobalBus` `mailbox.acknowledged` 帧为严格 `MailboxAcknowledgementPayload` 契约；CU-03 修正 `ProviderInUseByAutomationError` 对已暂停/混合状态定时自动化的文案并移除无效暂停建议；CU-04 为 `hooks/execution.ts` 与 `DeclarativeHookBlockedError` 引入独立 `causeClass: "http"` 与脱敏 `httpStatus` 并同步压缩控制重建；以及 CV-01 修正 Web 宿主自源预览卡片与隔离模式引导栏并提供内联“在新标签页打开”按钮、CV-02 抽离 `shouldHandleConversationFindShortcut` 阻止右侧栏表格/演示文稿内 `Ctrl+F` 劫持对话搜索、CV-03 取消右侧栏电子表格 CSV 公式损失提示单行截断实现中英文完整换行、CV-04 扩展 `Dialog` `onKeyDown` 与 `TextDiffView` `onRegisterFind` 使“与磁盘对比”弹窗从初始焦点即可直接响应 `Ctrl+F`、CV-05 为终端产物外包带内边距圆角 `.msg-artifact-terminal__frame` 消除 150% 缩放首字符裁切、CV-06 本地化 9 类规范流式重试原因消除中文状态行英文诊断混排、CV-07 抽离 `work-item-copy.ts` 为归档任务提供独立“任务/恢复任务”横幅与输入框文案，含 11 张可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cu-cv-astra-audit-and-optimization.md)
- [OpenCorvus 0.3.18 正式版发布](records/2026-12/2026-12-30-release-0.3.18.md)
- [GitHub Issues #64 与 #63 解决记录与方案](records/2026-12/2026-12-30-github-issues-63-64-resolution.md)
- [Mission 子任务 500 修复、隐藏 Delegated Message / Control Context 与任务完成态状态栏收敛方案](records/2026-12/2026-12-30-mission-subtask-500-and-transcript-chrome-cleanup.md)
- [创建新 Chat 多秒卡顿根因分析与全链路延迟优化方案](records/2026-12/2026-12-30-new-chat-creation-latency-optimization.md)
- [项目删除时缺失且未记账受管工作树与 Workspace 子项收敛修复方案](records/2026-12/2026-12-30-project-delete-missing-managed-worktree-settlement.md)
- [OpenCorvus 0.3.17 正式版发布](records/2026-12/2026-12-30-release-0.3.17.md)
- [Harness Slices CQ & CR Astra 实机审计与源码优化方案（Round 29 · 主工作目录：CQ-01 补齐 `opencorvus import --new-id` 对 `copySources[].partID`、`AssistantDiagnostics`、用户 `extra` 守卫引用、压缩检查点附件定位器与 MCP 应用元数据的完整重绑定，并在 `Session.importSnapshot` 入口校验局部 `partID` 归属；CQ-02 修正已删除会话导入围栏双语错误文案以准确指引 `--new-id` 与 rollout 迁移；CQ-03 为内嵌 TypeScript 语言服务补全无 `tsconfig` 跨文件 `references` 与 `getNavigationTree` `document_symbols` 实现，达成 `code_intel` 六动作完整对齐；以及 CR-01 修复个人记忆偏好未保存离开弹窗缺失 `cancel: true` 与真值误判导致按 `Escape` 丢草稿的焦点缺陷、CR-02 修复 150% 缩放 Git 历史提交差异容器 `overflow: hidden` 裁切全部变更行的问题、CR-03 修复从设置归档打开跨项目对话时回退焦点残留于另一项目并确保焦点落到 `#archivedWorkNotice`、CR-04 为展开表格接入 Univer `IContextMenuService` 捕获阶段 `Escape` 优先收起右键菜单并同步清理悬浮层、CR-05 为持续目标进度胶囊接入 `tc()` 单复数格式化，含 12 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cq-cr-astra-audit-and-optimization.md)
- [Harness Slices CO & CP Astra 实机审计与源码优化方案（Round 28 · 主工作目录：CO-01/CP-01 为 `isTargetWritable`/`assertEditableTarget` 增加 `allowMissing` 语义恢复 `write`/`edit`/`apply_patch` 新建文件且保留只读与受管附件守卫；CO-02 在执行工具面、结构化输出预算与 `LLM.stream` 全链路按 `capabilities.toolcall` 门控工具声明与 `toolChoice`；CO-03 横向审计并统一 Standalone/Mission/Task 三类归属的 `question` 工具冷重启恢复、归属续跑与取消清理语义；CO-04/CO-05/CO-06 补齐 `summarize` 502 `ContextOverflowError`、`POST /task` 409 `OwnedPromptControllersError` 与 `x-opencorvus-compaction-request` 头 OpenAPI/SDK/双语 API 文档契约；CO-07 为 QuickNote 搜索增加 NFC 规范化并保留原文；以及 CP-02 150%/160% 紧凑单栏右栏避让悬浮真实浏览器胶囊、CP-03 只读/受管附件结构化 `reason` 与中文工具失败标题本地化、CP-04 多步任务未保存离开确认 `inert` 隔离与按钮焦点收敛、CP-05 分屏终端窗格/会话作用域关闭提示、CP-06 Markdown 分栏+大纲 `Ctrl+H` 同时完整展示查找与替换控件、CP-07 定时任务编辑器去重单一内联名称错误，含 13 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-co-cp-astra-audit-and-optimization.md)
- [Harness Slices CM & CN Astra 实机审计与源码优化方案（Round 27 · 主工作目录：验证 CM-01 在 HEAD 已收敛并补齐 `protocol_event` 不可变事件回归测试；CM-02 修复 `file/replace-plan.ts` 保留 UTF-8 BOM；CM-03 统一 `isTargetWritable` 使只读文件在读取投影去 revision 且提交时映射 `400 FileInvalidPathError`；CM-04 统一嵌入式 TypeScript LSP 标识为 `ts`；CN-02 扩展不可变提交对比返回 `changes` 补丁并接入只读 `FileChangesView` 审查历史提交与初始根提交；CN-05 为 `AttachmentInvalidImageError` 补充结构化 `reason` 并全量本地化附件 API 与浏览器异常；CN-07 在语言服务目录中区分不适用非代码文档与真正缺失/禁用的语言服务消除 PNG/CSV/Markdown 误报；以及 CN-01 飞书必填验证令牌占位符、CN-03 磁盘比较 Keep Mine 键盘焦点交接至下一待审块/完成钮、CN-04 空斜杠菜单放行 Tab、CN-06 Web 文件夹拖放前置分类并保活有效兄弟文件、CN-08 150% 磁盘比较精简顶栏与去重表头实现首屏即见改动代码，含干净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 14 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-cm-cn-astra-audit-and-optimization.md)
- [Round 23 · Slices `EM`–`EP`（Ports 19711–19714）Astra 实机深度审计与单源根因优化方案（四路并行 1,079/1,079 严格流式与 6 次冷杀审计确认 30 项发现，收敛 `EM-04`、明确 `EM-05`/`EM-08` 不可变协议契约并单源根治 27 项安全/生命周期/协议/界面根因：自控制面与 Browser Preview 双层 SSRF 单源策略、`.git` 内部边界全路径封堵、`session/rewind` 任务归属与活跃 Task 回退守卫、归档取消整棵子树权限/运行时与标题/浏览器操作 409、暂停连续目标停止计费手动轮次、任务与目标幂等键头体对齐、`DELETE /auth/:providerID` 活跃定时任务 409 与配置删服务商清理会话覆盖、Space/RSI 统一 `selectProjectDirectory`、RSI 策略上下界 400、`DELETE /mcp` 返回合并配置、非 `wellknown` 服务商键禁斜杠、5 处 Config GET 409 与服务商删除 400 OpenAPI 对齐、Windows 目录联结 VCS 状态对齐、`import --new-id` 原子重映射、`session rollout --json` 单对象输出、LSP 404/400 分离与嵌入式 TS `workspace_symbols`、进程存活绑定定时任务租约冷重启即时接管，以及 `EP-01`–`EP-05` 五项桌面 Web UI 布局与视觉修复含 6 图可见有头 Chromium 高分辨率人工复核）](records/2026-12/2026-12-30-round23-slices-em-ep-ports-19711-19714-astra-audit-and-optimization.md)
- [macOS Hardened Runtime 引擎授权清单与签名后运行验收根因修复方案](records/2026-12/2026-12-30-macos-hardened-runtime-engine-entitlements-and-post-sign-verification.md)
- [Harness Slices CI & CJ Astra 实机审计与源码优化方案（Round 26 · 主工作目录：CI-01 修复 `webfetch` 嵌套 HTML 表格重复提取行/列、CI-02 抽离 `optionalJsonRequestBody` 统一 4 处可选 JSON 请求体路由为 OpenAPI 3.1.1 并同步干净 `HEAD` SDK 恢复 `mission.dispatch` 可空 `variant`、CI-03 收紧 HTTP 项目目录选择器与任务预检仅接受未编码绝对路径并返 `400 InvalidDirectoryError(relative-path)`、CJ-02 在检查点资格判定与回退契约中区分 `external_change` 与 `backup_incomplete` 及 `coverageIncomplete`，以及 CJ-01/CJ-03..CJ-11 演示快捷键子模态焦点捕获与二级 Esc、归档收件箱独立计数与中文 `session.error` 本地化、服务商 `enabled_providers` 白名单排除投影与显式允许操作、技能拖放区就近反馈、PPTX 退出恢复展开钮焦点、150% 多步任务看板与定时任务详情无裁剪、重命名输入框单源错误与终端草稿插入文案，含 16 图可见 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-30-harness-slices-ci-cj-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第五十二轮 Astra 实机深度审计（Slices HA–HD，端口 19331–19345，Wave 226 后端 9 项 `[CLEAN]` 根因修复含 `import --new-id` 完整重映射 `acceptedInputMessageIDs`/压缩锚点/`toolPartID`/`sideChat.inheritedMessageIDs`/消息与 part 变更事务强制拦截已归档会话 409/已完成助手消息不可物理删除防 `session_event` 悬空 `ref_id`/Rewind 预览与执行统一校验 checkpoint blob 存在性与 SHA-256 缺失标记 `backup_incomplete`/`import-rollout` 拦截已归档会话并接入删除围栏/`POST /channel/message` 与 `/gateway/channel/:platform/message` 纳入项目注册白名单消除幻影代次 409/Channel 附件限制安全 MIME 并下发 `nosniff` 与 `CSP sandbox` 封堵同源存储型 XSS/Mailbox 确认归档删除广播 `GlobalBus`/RSI 策略 `minEvidence` 下界守卫拒绝低于 20 消除持久化分裂，`HB-04` 显式顺延；Wave 227 桌面界面 10 项零 i18n 冲突修复含 `@` 提及/模型选择器/`/` 斜杠菜单避让 36px 桌面标题栏与矮视口向下翻转/Side Chat 恢复 `user-select: text` 与划词引用 `Escape` 拦截/划词工具栏按滚动视口顶边避让 `.chat-header`/Compare versions 关闭 Wrap 启用横向滚动防静默截断/Git Review 窄容器释放文件列表与 diff 视口高度/Evolution Settings 补齐 `Escape` 退回与焦点归还/Workspace Search 输入框提高 `flex-basis` 防 396px 挤压至 115px/`Find in version text` 弹窗首按 `Escape` 直接关闭，19/20 根治与可见有头 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round52-harness-slices-ha-hd-ports-19331-19345-audit-and-optimization.md)
- [OpenCorvus Harness 第五十一轮 Astra 实机深度审计（Slices GW–GZ，端口 19311–19325，Wave 224 后端 10 项 `[CLEAN]` 根因修复含 Mission 归档/恢复跨周期幂等键状态不一致返回 HTTP 409/RFC 5545 `RDATE` 与 `EXDATE` 补齐夏令时墙钟回环校验/`POST /mission/wake` 切换模型省略变体时校验有效覆盖变体/Continuous Goal 修正 `sliceUtf16` 起始偏移并限长 `requestID` 根治终态收敛死循环/Automations 绑定 Mission 要求 `closure.state === "opened"` 拦截归档恢复草稿与已关闭任务/`POST /file/upload` 接入 `hasProtectedGitSegment` 封堵 `.git/hooks` 写入/`patchJsonc` 纯 `null` 删除不存在路径不再物化幽灵 `{}`/Expert Squad 归档导入复用 `classifyEntryBasename` 与 `isWellFormed` 拦截尾随点与非法字符/MCP Prompt 清单校验与投影统一 `MCP_PROMPT_NAME_SEPARATOR` `:` 消除跨服务器假阳性丢弃/`local_environment.variables` 拦截空键、`=` 与 `\0`；Wave 225 桌面界面 10 项零 i18n 冲突修复含全局定时任务模型过滤项目级自定义服务商/Providers 自定义行复用 Discovery 默认推荐模型消除双源矛盾/Usage 月视图柱宽收窄至 `16px` 消除标准桌面 32px 横向溢出/项目级定时任务详情页 `Model` 跨两列消除 7 格右下空洞与断线/个人偏好编辑脏态按 `Escape` 弹出未保存确认并清理守卫/左侧通知托盘宽度基于 `max(--ui-sidebar-width, --ui-rail-min-width)` 修复 150% 挤压为 `R..`/降低托盘层级至 `--ui-z-overlay` 防穿透模态弹窗/Artifact Space 空态 `min-height: 100%` 防裁切 `Include archived`/Markdown Split 紧凑高度收紧大纲与工具栏/CSV 预览单页隐藏分页栏并单行省略注脚，20/20 全量根治与可见有头 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round51-harness-slices-gw-gz-ports-19311-19325-audit-and-optimization.md)
- [OpenCorvus Harness 第五十轮 Astra 实机深度审计（Slices GS–GV，端口 19291–19305，Wave 222 后端 9 项 `[CLEAN]` 根因修复含 Side Chat 易主产物剥离原所有者首行/存活脱钩 Side Chat 允许 Work Ledger 置顶/项目记忆跨项目 BM25 隔离防词频衰减/标点符号搜索接入已 NFC 归一化 FTS 列匹配分解重音/下划线技术词直走字面子串检索/任务创建幂等键冲突前置返回 400 消除脏目录注册/`POST /shutdown` 补齐 `validateEmptyOptionalJsonBody` 拒绝畸形 JSON/权限答复与 RSI 变更拒绝孤立 UTF-16 代理项/RSI 预算精度动态扩容防止 25 位十进制舍入，`GT-04` 显式顺延；Wave 223 桌面界面 10 项零 i18n 冲突修复含启用停用态失效远程 MCP 免重复校验直接落盘/Add MCP 提交校验失败按表单项顺序精准聚焦并滚显/专家团市场 Load More 滚显并聚焦首个新增包/第二页安装刷新保留分页总量不回退/窄屏重开全屏 Space 焦点回退至可见检查器关闭钮/右栏溢出菜单关闭唯一匹配标签后移焦邻行或筛选框/Side Chat 问答与权限答复还焦所属输入框/紧凑分栏 Side Chat 新权限暂停粘底滚显审批钮/归档恢复反馈移除粘性定位防遮挡删除钮/版本说明 `v` 前缀搜索对齐预览与高亮跳转）与源码优化方案](records/2026-12/2026-12-29-round50-harness-slices-gs-gv-ports-19291-19305-audit-and-optimization.md)
- [OpenCorvus Harness 第四十九轮 Astra 实机深度审计（Slices GO–GR，端口 19271–19285，Wave 220 后端 9 项 `[CLEAN]` 根因修复含 Side Chat 继承用户文本不可变保护/手动压缩 `ContextOverflowError` 统一映射 HTTP 502/外部过期 `orderKey` 漂移映射类型化 HTTP 400/Windows BMP 附件光栅头与像素校验/活跃 PTY 持有可取消 `Instance` 生命周期防跨项目驱逐误杀/手动连接 MCP 校验运行时名称冲突/技能包更新大小写无关目录归属防丢参考文件/技能全局安装拦截 `duplicate_explicit_skill` 冲突名/PTY 帧编码转义 `U+2028` 与 `U+2029` 行分隔符，`GO-02` 显式顺延；Wave 221 桌面界面 10 项零 i18n 冲突修复含电子表格预览隔离层叠上下文防 Find 点击穿透/工作区搜索结果固定尾列动作防悬停抖动/PDF 预览弹性收缩保活工具栏/长替换预览换行展示 `<ins>` 片段/左侧悬浮提示仅重叠时预留右栏底距/首页三行 `max-content` 布局防草稿遮挡建议/命令面板分组标题阻止误点打开首项/归档会话隐藏禁用缩放手柄/终端矮窗格单行可滚查找栏保留输出行/终端复制成功持续工具栏礼貌状态提示）与源码优化方案](records/2026-12/2026-12-29-round49-harness-slices-go-gr-ports-19271-19285-audit-and-optimization.md)
- [OpenCorvus Harness 第四十八轮 Astra 实机深度审计（Slices GK–GN，端口 19251–19265，Wave 218 后端 9 项 `[CLEAN]` 根因修复含 Anthropic 思考预算叠加上限扣除/部分限额覆写跨字段 `output <= context` 校验/会话模型切换仅清理不兼容变体路径/会话角色变体按有效分层模型校验/Provider 连通性测试协议提示防绕过凭据缺失/持续目标 `length` 与 `content-filter` 终态收敛/持续目标 `sliceUtf16` 代理对安全截断/显式夏令时 `RDATE` 展开前免误拒/Channel 确认与入站同 `provider_id` 多根冲突检测，`GL-04` 显式顺延至数据库迁移波次；Wave 219 桌面界面 10 项零 i18n 冲突修复含输入框最大高度钳制防发送按钮跌出窗口/附件条带垂直吸附滚动与细滚动条/流式刷新保活表格与代码块滚动位及焦点/文件读取代码块复制剥离行号/空 `@` 菜单放行 `Tab` 与 `Enter`/Mission 草稿取消警告回焦前滚显复选框/定时任务日历网格尺寸变化重显选中日期/未启动 Mission 草稿复用草稿提示而非关闭告警/150% 缩放持续目标保留步骤统计按钮可达性/子智能体选中卡片高对比度焦点环）与源码优化方案](records/2026-12/2026-12-29-round48-harness-slices-gk-gn-ports-19251-19265-audit-and-optimization.md)
- [OpenCorvus Harness 第四十七轮 Astra 实机深度审计（Slices GG–GJ，端口 19231–19245，Wave 216 后端 10 项 `[CLEAN]` 根因修复含并发加入取消幂等键绑定规范停止事件/Mission 闭包重放回执按 `(source, requestID)` 判定/队列化 Task 输入模型与子 Worker 继承隔离/专家团名册复用 `dispatchCoveredByStop` 投影已停止成员为 `cancelled`/Mission 恢复幂等键持久化防重放清空新归档/零宽替换 UTF-8 字符边界校验与严格解码/空 `usage:{}` 判定 `unknown` 计费/嵌入式 TypeScript 追踪失败解析按需失效缓存/Windows 路径大小写规范化消除伪 TS1261/`code_intel` 统一编码感知磁盘读取修复 UTF-16 误报二进制；Wave 217 桌面界面 10 项零 i18n 冲突修复含个人偏好 `Ctrl+Enter` 焦点与错误可见性/项目记忆阅读器 Esc 返回搜索/浏览器 CDP 端点聚焦期防卸载/Code 与 Work 技能结果焦点外框防裁切/Mission Skills 搜索框 150% 缩放防截断/电子表格全屏门户 `inert` 同步防点击穿透/单栏电子表格弹性收缩跟随键盘选区/时间轴键盘导航高亮与标题联动可见/K 线图紧凑检查器扣除读数高度并聚焦联动/Diff 当前查找命中高对比度）与源码优化方案](records/2026-12/2026-12-29-round47-harness-slices-gg-gj-ports-19231-19245-audit-and-optimization.md)
- [OpenCorvus Harness 第四十六轮 Astra 实机深度审计（Slices GC–GF，端口 19211–19225，Wave 214 后端 7 项 `[CLEAN]` 根因修复含存活 Side Chat 产物易主同事务刷新 `artifact_space_fts` 消除搜索残留旧所有者/Artifact Space 标点字面搜索纳入已 NFC 归一化的 FTS 列匹配含分解重音标题/`patchJsonc` 精准删除尾随逗号单键消除畸形 JSONC 409/`POST /session` 创建前校验 `prompt_profile.active` 拦截未知 profile 400/Windows CLI `config unset` 对 `local_environment.variables` 改用 `envVarIdentity` 大小写无关解析/匿名项目晋升重定位同步更新 `__opencorvusCreateIntent.directory` 恢复幂等重试/重复归档并改标题保持 `time_updated` 单调递增，`GC-01`/`GC-02`/`GC-04` 显式顺延；Wave 215 桌面界面 7 项零 i18n 冲突修复含 CSV 删除按钮获焦与取消返回调用 `revealCell` 避开吸顶表头/Excel 缩放后按已记录命中单元格引用调用 `scrollToCell` 保持高亮可见/Space 打开任务 `orchestrator` 产物来源留在主对话视图不再误入空 Agents 面板/Mission Board 过滤态监听泳道尺寸变化在 150% 缩放后重新显露匹配泳道/检视器取消置顶重排后自动滚显选中卡片且不抢焦/Mission 草稿编辑按原触发按钮存活态优先回焦并在卡片离场时回退搜索框/检视器全宽展开重进 Space 自动聚焦还原按钮，`GE-01`/`GE-04`/`GE-05` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round46-harness-slices-gc-gf-ports-19211-19225-audit-and-optimization.md)
- [OpenCorvus Harness 第四十五轮 Astra 实机深度审计（Slices FY–GB，端口 19191–19205，Wave 212 后端 7 项 `[CLEAN]` 根因修复含压缩转录排除被拒压缩草稿防污染/上下文诊断改用 `isOrdinaryAssistantInfo` 防被拒助手改写上下文上限/压缩控制错误序列化与还原补齐 `ContextOverflowError` 消除重放 `UnknownError`/恢复后重归档铸造严格递增服务端时间戳阻止过期删除确认误删新消息/策略钩子拒绝接入 `recordGoalBlock` 阻止持续目标跨重启无限重试/工具失败归一化使用 `DeclarativeHookBlockedError.toObject()` 保留 `causeClass` 并脱敏 stderr/工作账本序号搜索改用 `unicodeCaseInsensitiveIncludes` 修复希腊语词尾西格玛匹配，`FY-01`/`FY-02`/`FZ-03` 显式顺延；Wave 213 桌面界面 8 项零 i18n 冲突修复含 Add MCP 脏检查纳入非激活类型草稿防 Escape 静默丢弃 Header/版本说明搜索命中直接居中并聚焦命中块/技能库单条结果补齐内嵌焦点环与匹配圆角/进入 About goals 重置弹层滚动顶位/子智能体返回全部列表后 `scrollIntoView` 显露选中行/重命名当前任务同步刷新回合产物交付卡片/工作账本项目重命名重排保护项目选择器焦点/下拉菜单移除对 `--kb-popper-content-available-height` 重复扣除标题栏高度避免 One list 底部裁切 Rename 与隐藏 Archive，`GA-01`/`GA-03` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round45-harness-slices-fy-gb-ports-19191-19205-audit-and-optimization.md)
- [Harness Slices CG & CH Astra 实机审计与源码优化方案（Round 25 · 主工作目录：CG-01 抽离 `FileCheckpoints.inspectRevertEligibility` 与 `buildRewindFiles` 单源预览资格判定使外部改盘冲突在预览与 Web UI 弹窗即显露 `skippedFiles` 与 `partial`、CG-02 `code_intel` 收敛为动作区分联合模式在模型 JSON Schema 与 OpenAI strict 包装中强制 5 项文件动作非空 `filePath` 且保持 `< 820` 字节预算、CG-03 对齐 `task-control-plane.md` 重连按可见窗口各输入轮次最新状态加会话级最新错误与不可变事件 ID 去重契约、CG-04 `normalizeYargsUnknownArgumentsMessage` 剥离 yargs-parser 为未知连字符选项合成的驼峰副本并保持 EN/ZH 单复数与 JSON 错误信封、CG-05 统一 4 处显式 `z.toJSONSchema` 工具声明为 `target: "draft-7"` 通过 Ajv Draft 7 编译，以及 CH-02..CH-07 终端视口显式点击直焦 Shell 不被查找栏劫持、对称主题中性透明棋盘格修复深色 Notebook/独立 SVG/灯箱黑字可读性、多步任务未保存退出确认隐藏主提交钮并阻断表单提交、Markdown 大纲挂载自动入焦与触发钮 Esc 拦截防收缩扩展停靠栏、Markdown 分栏单活查找栏互关与中文 `chat.artifacts.render_failed` 中性化，含 13 图可见有头 Chrome 人工高分辨率视觉复核，CH-01 由并行 Wave 211/`9734e17e0` 合入顺延）](records/2026-12/2026-12-30-harness-slices-cg-ch-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十四轮 Astra 实机深度审计（Slices FU–FX，端口 19171–19185，Wave 210 后端 8 项 `[CLEAN]` 根因修复含全局用户记忆零来源结算强制清空防止已删最后偏好残留/符号搜索摘要改用 `sliceUtf16` 消除孤立代理项/Provider 键禁止含斜杠防模型引用碰撞/显式空白线缆模型 ID 配置准入拦截 400/`Pty.Input` 补齐 `isWellFormedUnicode` 拒绝孤立代理项/MCP 分页仅在 `undefined` 停止保留空串游标/`worker-entry.operator.ts` 修饰键按键抛错在 `finally` 逆序释放防 Shift 卡死/`file/paths.ts` 改用组件感知相对路径保留 Windows `..Draft.CSV` 规范大小写，`FU-01` 与 `FV-04` 显式顺延；Wave 211 桌面界面 8 项零 i18n 冲突修复含 PDF 紧凑工具栏阈值扩至 `580px` 并保留阅读区最小高度防 Fit page 塌缩为 1×1/Artifact Space 窄屏矮视口保持筛选下拉缩放最小宽度不折叠为空椭圆/Timeline 时间轴标签与自身裁剪框求交修剪残缺周刻度/基因组资产抽屉关闭时原行被过滤则回焦搜索框/Git Review 差异导航计数预留 `11ch` 防 Next change 移位/Side Chat 固定斜杠菜单 `minWidth: 0px` 防右侧溢出/关闭 Side Chat 且停靠栏存活时调用 `restoreRightDockFocus` 恢复焦点/本地认证与模型抽屉通过 `aria-labelledby` 关联服务商标题区分同名按钮，`FW-02` 与 `FX-02` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round44-harness-slices-fu-fx-ports-19171-19185-audit-and-optimization.md)
- [OpenCorvus Harness 第四十三轮 Astra 实机深度审计（Slices FQ–FT，端口 19151–19165，Wave 208 后端/通道配置/JS SDK 8 项 `[CLEAN]` 根因修复含通道入站拒绝空白 `task_id`/`validateChannelDestination` 前置非空白通道校验消除 Mattermost/Slack 空白通道入队与 500/`frontmatter.ts` 改用 `JSON_SCHEMA` 保留未加引号日期标量拦截非法日历滚动/无配置声明专家团允许 `null` 清空遗留键/JS SDK 空 `directory` 查询保留显式 `x-opencorvus-directory` 请求头/Rollout 水合拦截重复 `tool_call`/权限规则改用 `Filesystem.contains` 支持合法 `..draft` 目录/`GET /project/current/cleanup-candidates` 对齐项目主 worktree 与项目 ID，`FQ-01` 与 `FR-02` 显式顺延；Wave 209 桌面界面 10/10 零 i18n 冲突修复含首页 composer `min-block-size: max-content` 防长草稿压盖起始按钮/行内 KaTeX 限宽水平滚动不裁切末列/权限弹窗打开直接聚焦可见交互卡片并显露焦点环/`ResizeObserver` 改用 `border-box` 消除底栏渐变遮盖操作钮/分屏 diff 阈值按 `--ui-scale` 缩放并在缩放时重算/Mission 编辑草稿按 Esc 还原原 Edit 按钮/Mission 列表 Page Down 绑定 `.mission-board` 滚动视口/Quick Open 选项获焦时屏蔽指针划过改写索引/Archive 恢复回执吸顶常显/Command Palette 匹配草稿复用 `missionCardMatchExcerpt` 居中展示命中摘要，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round43-harness-slices-fq-ft-ports-19151-19165-audit-and-optimization.md)
- [Harness Slices CE & CF Astra 实机审计与源码优化方案（Round 24 · 主工作目录：CE-01 全局与项目配置补丁复用单源定时自动化模型依赖守卫返回 409 `ProviderInUseByAutomationError`、CE-02 独立会话待答 `question` 工具冷崩溃恢复保活并支持回复/拒绝续跑、CE-03 会话变更路由 409 OpenAPI 补齐 `SessionDeletionFenceError`、CE-04 MCP `resources/templates/list` 纳入作用域清单与 `capability_search`、CE-05 远程 MCP `401`/`500` 保留结构化 `httpStatus` 与 `failureCategory`、CE-06 QuickNote 标题提取按 `Intl.Segmenter` 完整字素簇截断、CE-07 项目记忆支持符号/Emoji 与 NFC 规范化子串检索，以及 CF-01..CF-07 Git 冲突中性双语文案、三端终端关闭警告弹窗随命令完成/退出自动消退还焦、邮箱完成摘录先剥离表格/代码围栏/公式再折叠空白、1280×800 紧凑分屏 `Ctrl+H` 同时完整展示 Find 与 Replace 零裁剪、分屏 Side Chat 空态隐藏遮挡回底按钮、分屏电子表格弹性布局首屏立即可读 9 行数据与 `@` 提及弹层双语明确作用域，含纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 9 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-29-harness-slices-ce-cf-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十二轮 Astra 实机深度审计（Slices FM–FP，端口 19131–19145，Wave 206 后端/运行时根因修复含移除 `typescript-service.ts` 不完整 `getProjectVersion` 消除未保存草稿陈旧诊断/`patch/index.ts` 保留文件名尾随 NBSP 防 `apply_patch` 误改兄弟文件/Mission 关闭态新 abort 键持久化绑定防重放误关重开 Mission/已归档任务 `operator-steer` 透传 `409 TaskExecutionIneligibleError`/`tool/text-file.ts` 已发布文本附件优先参考 `isDecodableText(mime)`/`webfetch.ts` HTML 表格转 Markdown 支持 `rowspan`/`colspan` 二维网格/`run-script-web-globals.ts` `TextDecoder` 支持 `{ stream: true }` 跨块 UTF-8 解码；Wave 207 桌面界面 9 项零 i18n 冲突修复含时区组合框列表高度计入 `--kb-popper-content-available-height` 防顶边溢出/日历弹层 Tab 离焦自动关闭/取消浏览器端点编辑先滚入可见单选组再聚焦/移除 `InstalledSkills.tsx` 双层嵌套 `TextField.Root` 恢复 `aria-invalid` 与错误框/年度 Usage 图表缩放维持贴右对齐/子智能体回复恢复 `user-select: text` 与引用能力/紧凑 Markdown Split 大纲保留整行最小高度/Git Review 导航条保持 `sticky` 不滚出视口/引用浮条按实测高度与缩放间距定位不压盖选区，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round42-harness-slices-fm-fp-ports-19131-19145-audit-and-optimization.md)
- [OpenCorvus Harness 第四十一轮 Astra 实机深度审计（Slices FI–FL，端口 19111–19125，Wave 204 后端/协议 9 项 `[CLEAN]` 根因修复含 `PreCompact` 策略钩子拒绝保留 `HookBlockedError` 映射 403/Rollout 导入校验压缩检查点非空可见文本与终态工具调用结果配对/Windows 倒带按规范路径去重合并单文件删除条目/全局 Provider 删除按项目删除后有效目录清理悬挂会话模型引用/全局用户记忆整理过滤已移动缺失目录消除虚假 `idle`/配置覆盖模式移除 `temperature` 布尔默认值防止改名剥离温度参数/专家团 worker 变体校验解析角色模板继承模型/会话级嵌套 Agent 切模型复用 `modelOnlyVariantClearCandidates` 自动清理不兼容旧变体，`FI-05` 快照输出清单单列跟进；Wave 205 桌面界面 10 项零 i18n 冲突修复含首页多附件输入区 `min-block-size: max-content` 防压盖示例/问答自定义答案增长自动滚入可见区/权限弹窗初始焦点锚定可见请求标题/长代码行恢复可拖拽横向滚动条/模型选择器恢复共享 `:focus-visible` 焦点环/紧凑分屏浏览器预览 Fit 模式保底高度与外滚防 0px 塌缩/矮分屏 Side Chat 底栏单行紧凑保活回复正文/PDF 工具栏固定防翻页移走 Next 钮/Word 查找栏吸顶固定不滚出视口/Screenshots 空态最小高度归零内滚不裁切，含可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round41-harness-slices-fi-fl-ports-19111-19125-audit-and-optimization.md)
- [OpenCorvus Harness 第四十轮 Astra 实机深度审计（Slices FE–FH，端口 19091–19105，Wave 202 后端/协议 10 项 `[CLEAN]` 根因修复含 `operator-steer` 透传规范幂等键/Telegram 共享地址解析强制规范十进制消除双发送认领/Gateway `create_task` 前置复用通道目标校验消除 500/硬删会话重放已决权限审批直接投影账本/墓碑父会话存活 Side Chat 派生普通 fork 沿谱系继承体验/Mission 归档幂等键绑定关闭轮次防重放误关新执行/Worktree 定时任务纯暂停跳过 Git 就绪校验/Worktree 创建使用规范 `Identifier` 模式拦截空或非法 `taskID`/TypeScript LSP 准备阶段刷新根文件成员清零过期 TS2307/Ripgrep `files()` 复用共享 glob 校验与 Windows 反斜杠归一化；Wave 203 桌面界面 10 项零 i18n 冲突修复含 One List 矮屏释放滚轮传递/Archive 按 Esc 滚动显露搜索框/Quick Open 漫游 `tabIndex` 防 Tab 重置选中项/分屏 Artifact Space 检视器操作栏换行不裁切 Quote 与 Pin/看板矮屏收敛泳道底距显露 Start 钮/紧凑分屏代码查找栏限高内滚不遮挡代码行/拆分终端聚焦自动滚入可见区/Provider 本地发现项绑定统一键盘导航与 Esc 回焦/MCP 自定义 Header 空键显露必填校验与无障碍关联/Git Review 缩放相对 `27.7em` 阈值防换行分屏裁切 Stage hunk，20/20 全量零冲突根治与可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round40-harness-slices-fe-fh-ports-19091-19105-audit-and-optimization.md)
- [Harness Slices CC & CD Astra 实机审计与源码优化方案（Round 23 · 主工作目录：CC-01 ACP 会话模型与推理强度持久化至单源配置并在加载/派生保真、CC-02 墓碑已删会话导入报错对齐 `session rollout` 导出重导、CD-01 Mission 子任务投影切换至规范执行轮次与停止边界修复失败子任务误落 Review 泳道、CD-02 HTML 预览外链拦截提示与断连自愈防困灰框、CD-03 离线失败设置页同构建恢复自动重试、CD-04 Side Chat 按 Esc 关闭保草稿与精准还焦触发钮、CD-05 全量 6 路 SSE 统一指数退避+断连立即单飞探测停泊及离线日志去重、CD-06 浏览器预览文案按钮对齐隔离/真实浏览器菜单、CD-07 移除失效 `mailbox.category.decision` 键清零 `MissingI18nKeyError`、CD-08 邮箱摘要剥离与展开态安全 Markdown 渲染、CD-09 时间线边缘裁切刻度自动隐藏，含 17 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-29-harness-slices-cc-cd-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十九轮 Astra 实机深度审计（Slices FA–FD，端口 19071–19085，Wave 200 后端/协议 10 项 `[CLEAN]` 根因修复含首次项目配置写入自动持久化项目注册消除 500/本地 Skill 缓存指纹纳入附属脚本文件/ACP 加载与恢复校验可选模型映射/本地目录安装拦截同源重名 Skill/插件清单分离读取错误 `ConfigReadError` 与 JSON 语法错误/流式用量校验原始计数与总计一致性防错误认证 `priced`/RSI 取消操作过滤已删项目代次退役记录/`task.updated` 与 `project.deleted` 广播 `mailbox.changed`/Artifact Space 联合产出 Side Chat 会话归档态/RSI 预算字段原始 JSON 字面量微美元精度预检；Wave 201 桌面界面 10 项零 i18n 冲突修复含紧凑分屏 Side Chat 错误条防压扁/演示文稿全屏囊括翻页与备注/子智能体展开目标不塌缩转录区/Diff 视图堆叠重建自动显露搜索命中/子智能体展开态呈现完整未截断指令/网络代理保存禁止空 URL 静默删除/服务器连接更名精确清除旧草稿键消除虚假离开警告/记忆列表稳定渲染保活键盘焦点/About 技术详情启用 `user-select: text`/更新日志搜索滚入最高多词命中区块，含可见 Chromium 实机复核与 `FB-03` 前端 `sse.ts` 并发脏文件显式顺延）与源码优化方案](records/2026-12/2026-12-29-round39-harness-slices-fa-fd-ports-19071-19085-audit-and-optimization.md)
- [OpenCorvus 0.3.16 正式版发布](records/2026-12/2026-12-30-release-0.3.16.md)
- [OpenCorvus Harness 第三十八轮 Astra 实机深度审计（Slices EW–EZ，端口 19051–19065，Wave 198 后端/CLI 10 项 `[CLEAN]` 根因修复含 6/6 全部 P1：项目级删 Provider 校验对端 `enabled_providers` 保全共享凭据/Rollout 导入校验目标会话角色不变量防根会话 500/快照导入校验 `configOverlay` 并前移消息归属校验防幽灵项目注册/`skill list --format` 复用 `coerceSingleChoice` 拒绝重复参数/Git 丢弃拒绝覆盖占据已跟踪路径的目录防删未选中与忽略文件/Git Stash 失败保留 `stash@{0}` 恢复引用/Git 暂存目录替换文件精确移除索引项防递归暂存未选中子项/`loadRules` 跳过 `.ignore` 目录消除 `EISDIR` 500/工作区 TS 诊断递归发现 `tsconfig` 项目引用；Wave 199 桌面界面 10 项零 i18n 冲突修复含定时任务切作用域保留工作树隔离/Squad Market 会话级记忆安装范围与筛选/映射 `WorktreeNotGitError` 明确提示/通道表单基于共享目录标示必填字段/MCP 空白表单复用 `isMcpFormDirty` 消除虚假丢弃警告/全局搜索按完整台账编号消除同名会话重排/首页跨模式示例首次点击生效/离线禁用快捷示例防写入禁用框/归档行操作按 Esc 回焦搜索框/组合框清除钮按 Esc 清空并回焦，20/20 全量零冲突根治与可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round38-harness-slices-ew-ez-ports-19051-19065-audit-and-optimization.md)
- [OpenCorvus Harness 第三十九轮隔离工作树 Astra 实机深度审计（Slices EQ–ET，端口 19411–19425，750/750 严格流式，Wave 197 后端/协议/运行时/CLI 7 项 `[CLEAN]` 根因修复含会话快照保真传输 Artifact Space 置顶态并校验归属/`team_collab` 收敛为单一 6 分支 discriminatedUnion/共享浏览器启动失败分类器替代重复 `--user-data-dir` 提示/文件变更路由按注册策略前置门控并隔离同步 `Bus.publishOwned` 抛出/全局配置同行通知过滤未注册目录与 `/skill/*` OpenAPI 400/409 契约对齐/`acp --help` 双语化 `--cwd` 与纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步；Wave 198 桌面界面 14 项零 i18n 冲突修复含 `<Portal>` 空态锚定与多行长草稿 `@` 弹层零遮挡/连续内嵌 Composer 焦点环/文件变更汇总头窄屏防重叠/深浅色通用控件聚焦环 `>= 3:1`/收件箱窄屏双行主题与 Active/Archived 双向归档恢复/Artifact Space 列表零塌缩标题与 1280×720 紧凑检视器首屏呈现/终端菜单回显与 ConPTY 重排提示符剥离/Workspace Search 历史完整保留 include/exclude 与 openEditorsOnly/窄侧栏 Browser Preview 折行全宽地址栏/WorkspaceHtmlPreview 复用单源 `injectAdaptiveHtmlThemeBridge` 深色画布对齐/CSV 追加保真原行尾/短窄屏 Git Review 自动折叠筛选控件，14 图可见有头 Chromium 高分辨率视觉复核，2 项并发脏文件缺陷显式顺延）与源码优化方案](records/2026-12/2026-12-29-round39-worktree-slices-eq-et-ports-19411-19425-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十一轮隔离工作树 Astra 实机深度审计（Slices EY–FB，端口 19811–19825，438/438 严格流式，Wave 195 后端/协议/工具链/SDK 24 项 `[CLEAN]` 根因修复含 7/7 全部 P1：通道入站证据跨项目与已删项目越权隔离及严格十进制游标/RFC 5545 不可能日期 20.3s 事件循环冻结防护、年份偏移与夏令时间隙校验/删除平行通道 URL 校验恢复钉钉 Webhook/并发控制消息 `BusyError` 单源映射 HTTP 409/通道附件扩展名白名单消除 Windows NTFS ADS 写入与 500/通道目标双重校验 `thread` 与 `reply_to` 及 Discord 雪花 ID/通道镜像拦截墓碑删除会话/Gateway `create_task` 幂等裁剪与 `fork_session` 互斥 400/通道与 Gateway 及 `operator-steer` 幂等头校验对齐/已删邮箱项返回 404/删项目清理 `channel_delivery` 残留与移除 `/gateway/control/action` 原始克隆旁路/磁盘删除已挂载 Skill 不再瘫痪目录并支持 `override: null` 自愈/共享 ZIP 安全校验器拦截 Unix 符号链接、控制字符与 Windows 保留名/文件上传 NUL `targetDir` 400/暂停定时任务绑定服务商阻断删除/非 Git `.ignore` 与越界末端符号链接删除修复/`release-payload` 注册与 `oauth/cancel` 对齐/JS SDK 补齐 21 条可选目录全局路由/专家团目录游标严格 Base64URL/Multica 遵循 `OPENCORVUS_HOME`/只读 CLI `debug` 切换 `identity`/代理测试 `.strict()`；Wave 196 桌面界面 15 项零 i18n 冲突修复含 6/6 全部 High：离线 `NetworkPanel` 静态内嵌消除恢复死锁/展开 Mailbox 卡片操作按钮可见可点击/新建 Mission 固定可见前提状态/离线禁用创建与搜索/Memory 项目选择器统一消歧移除悬浮 `<bdi>`/MCP 头部解耦导航条/关闭态 Combobox `Escape` 不穿透关设置/消除系统邮箱三重复标题/Missions 底部状态条净空/修复 `.chat-input` 塌缩与底栏重叠 HUD/纯 `viewBox` SVG 真实尺寸灯箱/紧凑单栏隐藏无效展开钮并同步缩放宽度/统一单一 Markdown 大纲钮/Git Review 精简 2 文件筛选头与隐藏 0 计数胶囊/Cytoscape 布局后几何位置顶层节点上置标签与不透明边标签，全部可见有头 Chromium 高分辨率视觉复核，5 项兄弟脏文件或上游项显式顺延）与源码优化方案](records/2026-12/2026-12-29-round41-worktree-slices-ey-fb-ports-19811-19825-astra-audit-and-optimization.md)
- [Round 38（隔离工作树 · Slices EQ–ET · 端口 25211–25225）Astra 实机深度审计与单源源码根因优化方案（535/535 严格流式，22 张缺陷 PNG 人工高分辨率复核，收口主线 `ER-01`/`ES-01`/`ET-03` 收敛项并交付 13 项净增单源根因修复：项目删除立即终结 Task SSE 事件流、共享非空 Unicode 标题拒收 NUL 字节对齐 SQLite GLOB 搜索、`GET /find/file` 503 OpenAPI 补齐 `ProjectIndexUnavailableError`、ACP 会话级 MCP 复用 RFC HTTP Header 校验返回 `-32602`、专家团与技能更新统一 `PackageUpdateServerNotConfiguredError` 400、Provider 删除同步清除历史 `small_model` 悬挂引用、`<Portal>` 命令行/提及弹层空态锚定与防重叠、流式重试毫秒取整与普通思考脉动 WCAG AA 对比度修复、收件箱本地化来源词项检索与无输出英文尾句抑制及去重任务标题、短需求展开按截断条件去重、自进化侧栏分隔条真实可达 ARIA 区间，含全套正向契约测试与可见有头 Chromium 双语视觉复核）](records/2026-12/2026-12-29-round38-worktree-25211-slices-eq-et-astra-audit-and-optimization.md)
- [Harness Slices CA & CB Astra 实机审计与源码优化方案（Round 22 · 主工作目录：CA-01 显式 MCP 重连存活探针与代次退役、CA-02 直连 Shell 同事务原子采集未检查点补丁、CA-04 ACP 禁用无应答 `question` 工具、CA-05 顶层 `skill list` 子命令，以及 CB-01/CB-02/CB-03/CB-04/CB-05/CB-07 响应式回退弹窗归属自动关闭与退场交焦、离线横幅 `.right-dock-tabs` 9/9 控件净空、150% 窄屏自定义服务商竖向单源堆叠、无已检查点部分回退清晰双语文案、自源预览本地化原因说明与离线 Explorer 降噪自动恢复，含 7 图可见有头 Chrome 人工高分辨率视觉复核，CA-03/CB-06 因并发脏文件显式顺延）](records/2026-12/2026-12-29-harness-slices-ca-cb-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮 Astra 实机深度审计（Slices ES–EV，端口 19031–19045，Wave 197 桌面界面与前端服务 10 项 `[CLEAN]` 零 i18n 冲突根因修复含 5 High + 5 Medium：Markdown 查找恢复可见重算消除假阴性/顶层浮层 `Shift+Tab` 焦点回绕自动显露防屏外丢焦/XLSX 选区接入 `getCellViewportRect` 碰撞避让防操作条遮挡单元格/Markdown 查找支持宽表水平滚动显露/窄聊天栏自动重试状态允许换行与稳态不透明度/终端切换 Profile 与重启复用运行中命令确认守卫/资源管理器 Git 变更筛选统一收窄可见选区防误移隐藏文件/Evolution 全局视图 `scopeQuery` 剥离 `directory` 修复 HTTP 400/分屏浏览器共享响应式书签源与幂等增删防误删/窄分屏 Git Review 提交范围确认按钮允许换行防右缘裁切，含可见 Chromium 实机审图复核）与源码优化方案](records/2026-12/2026-12-29-round37-harness-slices-es-ev-ports-19031-19045-audit-and-optimization.md)
- [OpenCorvus Harness 第二十二轮主工作目录 Astra 实机深度审计（Slices EO–ER，端口 18291–18300，479 次严格流式调用与 340 图四切片并行审计：Phase A 后端/协议 5 项 `[CLEAN]` 根因修复含跨工作树旧 Rollout 导入助手排除防 500 `SnapshotIntegrityError` 并解耦 `session/summary.ts` 保持零循环/删除变更消息与快照部件同步重算并发布空 diff 与 0/0/0 汇总/`projectTaskTurnArtifacts` 与 `readTurnArtifactDetails` 对齐活动 `taskRewindCursor`/Ripgrep `glob` 排除显式文件仍经共享 `validateEmptyScopePattern` 校验非法正则/`SystemTerminal.OpenInput` 严格模式对齐 `openapi.json`；Phase B 桌面界面 11 项零 `i18n/*.json` 冲突根因修复含 P1 归档永久删除父 Mission 联动清退选中子 Task 且 404 `NotFoundError` 终结 Task SSE 零轮询/`409 TaskExecutionIneligibleError` 等预准入拒绝定性为明确失败/短分屏 `1280×720 @ 150%` Side Chat 右对齐悬浮回底与单行完整引用不裁切底边/分屏终端空闲分隔条与 CodeMirror 查找框及复选框达标 WCAG 3:1+/深色 Git 行内评论与 Mission 筛选占位符达标 5.19:1–5.55:1/弹窗快速重开 `initialFocusTarget` 焦点回收/Quick Open 与 Command Palette 键盘选中高对比度内框与 3px 强调边/Usage `Unpriced tokens` 100% 与 125% 完整展示，17 图可见有头 Chromium 高分辨率视觉复核含 `ER-06`/`ER-07` 主线已修复验，6 项并发脏文件缺陷显式顺延）与源码优化方案](records/2026-12/2026-12-29-round22-harness-slices-eo-er-ports-18291-18300-audit-and-optimization.md)
- [Round 22（主工作目录 · Slices ES–EV · 端口 18401–18405）Astra 实机深度审计与单源源码根因优化方案（4 切片 36 项 `[CLEAN]` 实机确认缺陷经基线增量与并发工作区边界分诊，零冲突根治 31 项核心缺陷并同步纯净 HEAD OpenAPI/JS SDK/双语 API 文档：匿名项目晋升移除后置重复注册、Browser-Use 与 `ExtensionHost` 销毁预算与回滚收敛及 30s Peer 日志退避、孤立 UTF-16 代理项与 NUL 路径/尾随分隔符/通配 MIME/流式自递归路径归一化拦截、QuickNote 全 CRUD 持久项目权威对齐、进程存活绑定 `lifecycle` 租约与激活即释、Rewind 权威/归档/并发围栏与链式 `restoredAfter` 校验、错误/中止零令牌用量去重与全局/项目记忆归属隔离、已删会话终态权限幂等答复、`Snapshot.track` 中止透传与空闲待机结算、CLI 严格布尔与 `--no-<flag>=true|false` 及 `requiresArg` 与 `mcp add` 非 TTY 退出码 3、只读路径零幽灵注册、RFC 5545 `VALUE=DATE` 拒收、ACP 事务前置校验与错误映射、JS SDK 空目录查询/`null` 墓碑/Basic Auth Unicode 目录头与 `204` 空体规范化、通道入站严格十进制查询与 RSI 全局/未注册目录作用域校正，以及 8 项桌面界面双语明暗 100%–160% 缩放修复含全部可见有头 Chromium 高分辨率视觉复核，3 项活跃并行脏文件缺陷显式顺延）](records/2026-12/2026-12-29-round22-18401-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第四十轮隔离工作树 Astra 实机深度审计（Slices EU–EX，端口 26111–26125，542/542 严格流式，Wave 195 后端/持久化/记忆/工作树/OpenAPI/工具/LLM/浏览器工进程 11 项根因修复含零消息 v4 Rollout 自包含包与无头/非空目标拒绝/未发布裸体附件 404 与 `restoreSnapshot` 原子提交/重复 JSON 键与致命 UTF-8 校验/fork `copySources` 未结工具往返导入/全局与项目记忆整理持久化 `retryBackoff` 退避/时间线作用域与用量 `purposeBreakdown` 细分/工作树删除透传 `ProjectDirectoryAdmissionClosedError` 409/18 处 RSI OpenAPI 必选请求体/根目录 `glob` 与 `list` 标题 `.`/`streamText` 默认结构化错误日志抑制原始堆栈/浏览器工进程投影 `navigation` 代次；Wave 196 桌面界面 9 项零 i18n 冲突修复含 Usage 月度图零漂移定宽与焦柱可见/禁用服务商测试中性 `Disabled` 徽章与警告反馈/表格+KaTeX 公式混选引用单源序列化/隔离浏览器同 URL 重载按 `navigation` 自动解绑旧批注/短分屏只读 CSV 分页栏可见与翻页保焦/短分屏与冲突态 CSV 搜索框非零固定宽度/窄短 TypeScript 查找替换消除 `Replace all` 盖状态栏/Artifact Space 窄时间线双层主次刻度测量防主日期碰撞/顶部标题高亮标签外置下置不遮字，19/20 根治与可见有头 Chromium 逐项高分辨率审图复核，`EW-04` 因预存脏词典显式顺延）与源码根因优化方案](records/2026-12/2026-12-29-round40-worktree-slices-eu-ex-ports-26111-26125-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮 Astra 实机深度审计（Slices ES–EV，端口 19031–19045，Wave 197 桌面界面与前端服务 10 项 `[CLEAN]` 零 i18n 冲突根因修复含 5 High + 5 Medium：Markdown 查找恢复可见重算消除假阴性/顶层浮层 `Shift+Tab` 焦点回绕自动显露防屏外丢焦/XLSX 选区接入 `getCellViewportRect` 碰撞避让防操作条遮挡单元格/Markdown 查找支持宽表水平滚动显露/窄聊天栏自动重试状态允许换行与稳态不透明度/终端切换 Profile 与重启复用运行中命令确认守卫/资源管理器 Git 变更筛选统一收窄可见选区防误移隐藏文件/Evolution 全局视图 `scopeQuery` 剥离 `directory` 修复 HTTP 400/分屏浏览器共享响应式书签源与幂等增删防误删/窄分屏 Git Review 提交范围确认按钮允许换行防右缘裁切，含可见 Chromium 实机审图复核）与源码优化方案](records/2026-12/2026-12-29-round37-harness-slices-es-ev-ports-19031-19045-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮 Astra 实机深度审计（Slices EO–ER，端口 19011–19025，Wave 195 后端 9 项 `[CLEAN]` 根因修复含空闲背景中止暂停连续目标/共享断连控制流统一 409/定时任务 `lastRun` 按实际首启时间投影/记忆搜索双模式统一原文覆盖判定/单题通道答复保留原样空白交由规范校验/非法问题答复前置语义校验防 409 毒化/已结交互同步清退 `panel_response` 重复引导并保留成功回执/任务通道绑定复用 `validateChannelDestination`/钩子配置拒绝非工具事件 `matcher`，`EO-05` OpenAPI 分支收紧显式顺延；Wave 196 桌面界面 10 项零 i18n 冲突修复含看板数据刷新保活聚焦泳道/Mailbox 展开详情超长文件名换行/Mission 删除按渲染序邻近还焦/列表视图状态快捷滚动外层视口/草稿保存筛选清空显式还焦/Provider 与 Skill 安装草稿接入离开守卫/删除 Provider 同步清退已开编辑态/Deny 策略安装展示拒绝状态/Provider 搜索计数空态与键盘导航纳入本地发现项/月度 Usage 热力图稳宽并滚入聚焦日期，19/20 零冲突根治与可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round36-harness-slices-eo-er-ports-19011-19025-audit-and-optimization.md)
- [Harness Slices BY & BZ Astra 实机审计与源码优化方案（Round 21 · 主工作目录：BY-01 CLI/Web UI 部分回退未检查点文件披露对齐、BY-02 `GET /doc` 自举边界核定、BY-03 `SessionStart` 派生谱系透传与无效钩子事件名脱敏诊断，以及 BZ-01..BZ-06 双分屏 125% Markdown 源码/CSV 分页栏零裁切、运行中多步任务归档前瞻文案与取消回焦、自进化侧栏入口回焦与英文产物空间搜索占位符无截断，含 7 图可见有头 Chrome 人工高分辨率视觉复核）](records/2026-12/2026-12-29-harness-slices-by-bz-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Windows Reserved/Blank Tool Filenames / Slack Token Redirect Leak / File Upload NUL 500 / Ghost Project Registration / Mattermost & LINE & Teams & WhatsApp & Feishu & DingTalk & Signal & Channel-Config Validation / Command Resolve Parity / Apply-Patch Case-Only Rename & Delete ENOENT / Replace-Plan Path Validation / CLI Import Directory EISDIR / Config Prompt & Strict Proxy / Read NUL & Glob/List ENOTDIR & PTY ID / Task Question Crash Recovery / Worktree & Resumed Background Subagent Wakeup / Archive Runtime & Browser Retirement / Continuous Goal Deletion Filter / Worktree Discard Guard / WebFetch Credential & Embedded Image Validation / Dropdown Ctrl+, Freeze / Automations Clock & Calendar Popovers / Interaction Modal Clearance / Forked Draft Sidebar / Narrow Artifact Shell / Settings Sidebar Clip，Slices EM–EN + EM-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-em-en-tools-channels-cli-recovery-archive-webfetch-workbench-audit.md)

- [Round 36 主工作目录四切片实机审计与直接源码优化（Slices EM–EP，端口 18641–18644，Wave 176–179 零冲突根治 17/17 实机确认缺陷含 2/2 全部 P1：收件箱附件引用前置校验防止非法/跨项目附件永久阻塞 `queue.nextTurn`、排队同步提示按返回认领事件精确结算并透传冲突错误、拒绝压缩尝试自项目记忆证据与 Rollout 摘要过滤、收件箱幂等请求头 OpenAPI 补齐；MCP `tools/list_changed` 同步刷新匹配项目活动连接目录、专家团目录并发冲突 409 透传、二进制 MCP 提示模板命名 `McpPromptTemplateError` 502、含附件执行路由 403 `AttachmentProjectBoundaryError` 与运行时项目路由 409 存储配置冲突 OpenAPI 补齐；`PATCH /project/{projectID}` 原地更新活跃实例项目元数据消除无条件 `Instance.refresh()` 导致的 Assistant/Task/Mission 死锁及并发删除 409 契约补齐；以及 6 项桌面界面修复含 Quick Open 切回对话同步 URL、`pointermove` 位移门控消除静止悬停劫持、`DiffView` 移除非法动态 `review.*` 键清零 `MissingI18nKeyError`、基于 CodeMirror 语法树/`lexMarkdown`/`jsonc-parser` 的 TS/Markdown/JSON 符号提取，含 14/14 新增正向契约测试、纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 12/12 EN Dark / ZH Light 双语可见 Chromium 实机审图复核）](records/2026-12/2026-12-29-round36-real-machine-harness-em-ep-audit-and-optimization.md)
- [Round 35 主工作目录四切片实机审计与直接源码优化（Slices EI–EL，端口 18631–18634，Wave 172–175 零冲突根治 30/30 实机确认缺陷含 6/6 全部 P1：LSP 聚合诊断事件循环让出消除 16–40s 跨项目阻塞、文件变更/监视器驱动嵌入式 TS 工作区失效与缺失路径去重、转义逗号搜索与替换单源归一化、`info/exclude` 与 `.rgignore > .ignore > .gitignore` 大小写敏感忽略一致性、工作树删除 409 / 重置 400 OpenAPI 补齐；定时任务拒收 Task 运行时绑定会话并单次永久结算、并发 Mission 首启/重启竞争命名 409、删后已接受 Run Now 幂等回放、RFC 5545 显式 `VALUE=DATE-TIME` 锚定、连续目标孤立 UTF-16 代理项拦截、受保护项目记忆 403 OpenAPI 补齐；服务商删除全作用域候选模型/变体校验、Gateway `fork_session` 幂等键透传与规范标识/互斥边界校验、命令查找头与 404/全局服务商 400/技能挂载 400/Gateway 身份头/Mailbox `uniqueItems` 与可选空体/Multica 重复专家团 ID 拦截；以及 7 项桌面界面修复含副分屏新建终端不抢焦、`Ctrl+\`` 保留当前可见终端、重进资源管理器自动恢复已展开目录、命令面板取消切项目还焦编辑器、终端缩高保活高亮搜索命中、`Ctrl+Shift+F` 自动滚入查询框与窄短 Markdown 分栏查找布局，含 28/28 新增正向契约测试、纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 EN Dark / ZH Light 双语可见 Chromium 实机审图复核）](records/2026-12/2026-12-29-round35-real-machine-harness-ei-el-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮隔离工作树 Astra 实机深度审计（Slices EM–EP，端口 19711–19725，494/494 严格流式，Wave 191 后端/协议/运行时 9 项 `[CLEAN]` 根因修复含显式幂等键关闭隔离防旧 abort 误关新开 Mission/流准入不可变 `projectID` 保全用量归属/有序 Mission 关闭租约占用交接零故障退避/`LLMActivityError` 1-based 物理尝试计数/删会话事务清理 `session_peer_change`/ACP 会话附加 MCP 父级执行授权统一单源/归档会话 `PATCH /session/:id/config` 原子 409/畸形 `.ignore` 退出码 3 映射 `ProjectIgnorePolicyError` 400/ACP 未知模型投射 `ProviderModelNotFoundError` 建议，Wave 192 桌面界面 14 项缺陷 / 13 组零 i18n 冲突根因修复含缺失默认模型提升设置主操作并禁用检查/离线 Evolution 分离 `retired` 警示/离线横幅延伸至双右侧停靠栏头/运行版本解绑易变策略修订号/已安装专家团显式消歧目标项目徽章/记忆面板折叠重开重验刷新/Quick Open 与自进化侧栏碰撞目录消歧/Usage 滚动视口可见时间轴内收刻度/Markdown Split 560px 断点与嵌套 45% 正最小高度防 0px 塌缩/嵌套分屏终端搜索栏测量与自动滚入防裁切/CSV 过滤命中多行单元格解除 2 行截断/窄分屏 Git Review 选中即滚入对比区/Light 主题 6 组独立亮色 ANSI 达标 WCAG AA 4.59:1+，全部 15 图可见有头 Chromium 高分辨率视觉复核，2 项基线已修，19 项并发脏文件或跨协议项显式顺延）与源码优化方案](records/2026-12/2026-12-29-round37-worktree-slices-em-ep-ports-19711-19725-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十五轮 Astra 实机深度审计（Slices EK–EN，端口 18991–19005，Wave 193 后端/MCP/ACP/Skill/Provider 5 项 `[CLEAN]` 根因修复含空目录刷新拒收保护持久化 `models.json`/ACP MCP 环境变量复用规范正则校验并拒绝重复名/MCP 嵌入式文本资源 Prompt 保留 `resource.text` 并对不可表示块显式报错/Skill 目录安装过滤 Mission Skill 路径/模型目录复用 `isModelReference` 拦截含空白模型 ID、Wave 194 桌面界面 10 项零 i18n 冲突修复含英文时间线主刻度紧凑格式消除日期重叠/PDF 缩略图视口缩放自动重对齐选中页/XLSX 展开模态窗关闭恢复展开按钮焦点/DOCX 展开重排后重新揭示当前搜索命中/Vega 键盘浮窗监听祖先滚动自动收起/移除 `.chat-textarea-wrap` 裁切修复 0px 斜杠命令与提及菜单/多附件网格 `grid-auto-rows: max-content` 消除删除钮重叠/Skills & squads 弹层透传 `data-focus-return-id` 恢复命令面板还焦/问答卡自定义文本与选项编号碰撞保护/模型选择器支持跨服务商分组键盘上下移焦，15/15 零冲突根治与可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round35-harness-slices-ek-en-ports-18991-19005-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EI–EL，端口 19611–19625，613/613 严格流式，Wave 191 后端/CLI/ACP/Skill/Provider 8 项净增根因修复含 Rollout 导入助手非本地 `copySources: []` 与剥离 `pendingDelivery` 防冷恢复篡改/跨项目 Rollout 导入消息排除工作区倒带防 500/会话结算零标记工作树前置跳过 `ProjectGitLock` 防中止 409/`PATCH /skill/mount` 前置候选校验返回 `SkillSelectionError`/ACP 终态重放保留结构化 `locations`/严格 CLI `completion` 子命令消除 `--strict-command` 绕过/服务商连通性测试安全投影 `statusCode`/`isRetryable`/`errorKind`/`DefaultSkillRefSchema` 单一正则导出 OpenAPI 格式约束，含 `EL-04` 后端冲突回归与纯净 HEAD OpenAPI/SDK/双语文档同步；Wave 192 桌面界面 12 项零 `i18n/*.json` 冲突修复含归档后端预过滤消歧与删除请求摘录/离线重连横幅 Missions 与 Space 顶距净空/Missions 看板复用 `connectionPresentation` 消除健康确认期误报/Quick Open 非文件模式隐藏分屏提示并本地化符号类别/Squad Market 零命中搜索锁定未筛选库存总数/Side Chat 与收件箱 4xx 拒收轮换幂等消息 ID/Git Review 60 秒超时与在途只读去重/冲突文件名红字补齐/隔离浏览器截图条完整来源标题 URL 与跨标签页琥珀色过期警示/Side Chat 展开错误详情内滚不推出 Dismiss/PPTX 矮分屏 96px 缩略条与紧凑查找概览状态单一真源，13 图双语可见有头 Chromium 高分辨率视觉复核，4 项主线已修，`EK-08` 因预存脏词典显式顺延）与源码根因优化方案](records/2026-12/2026-12-29-round36-worktree-slices-ei-el-ports-19611-19625-audit-and-optimization.md)
- [Round 35（隔离工作树 · Slices EE–EH · 端口 24211–24225）Astra 实机深度审计与单源源码根因优化方案（534/534 严格流式，与最新 `origin/main` 对齐收口 4 项上游已收敛问题并交付 12 项净增单源根因修复：独立会话滞留直接输入冷恢复、冷恢复 `tool_result` 逻辑结束时间基准、Delivery Slice 决策日志结构化 `goalID` 关联、ACP/Prompt/Command/SessionInbox 三态 `variant: string | null | undefined` 显式基础模型、ACP `set_config_option`/`set_mode` 按会话串行化锁、收件箱权限通知结构化 `toolName` 本地化并抑制重复英文模板、File Explorer Git `UU` 合并冲突最高优先级红 `U` 标识、右侧停靠栏去重孤立计数头、预期 4xx/离线提交零 `console.error`、浏览器末书签删除还焦地址栏、MCP 重连触发按钮焦点保活、自进化预算错误闭区间提示与尾零微美元兼容，全套正向契约测试与可见有头 Chromium 双语实机视觉复核全绿）](records/2026-12/2026-12-29-round35-worktree-24211-slices-ee-eh-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EE–EH，端口 19311–19325，448/448 严格流式，Wave 189 后端辅助调用未计量重试账本/冷连接 MCP 作用域工具清单验证/CLI ripgrep 参数与越界、附着搜索、缺失目录及中文诊断 7 项 `[CLEAN]` 合入，含主线 `1903857bb` 同义收口的 `EE-01`/`EE-03` 联合正向回归验收，Wave 190 桌面界面 15 项零 `i18n/*.json` 冲突根因修复含定时任务状态收据合并保留上次运行、队列消息送达对账自动清警告、Mission 派发与打开错误边界分离、命令面板同名项目前置最短父目录、归档删除 Mission 披露子任务范围、多行草稿 `@` 引用浮层高度预算与 `z-index` 层叠防穿透、Usage 滚出视口自动收起浮层、终端最近命令剥除 PSReadLine 跨行回显、HTML 交互产物 `#fragment` 文档内平滑滚动、Git Review 刷新重读 `/vcs` 恢复提交、已知删除文件禁用阅读当前文件、紧凑表格公式安全警示完整换行、Pinned 筛选取消置顶最后一项关闭检视器、时间线键盘导航详情滚入视口与紧凑检视器去重内嵌标题，全部高分辨率可见有头 Chromium 截图人工复核，5 项并发脏文件显式顺延）与源码根因优化方案](records/2026-12/2026-12-29-round36-worktree-slices-ee-eh-ports-19311-19325-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十四轮 Astra 实机深度审计（Slices EG–EJ，端口 18971–18985，Wave 191 后端 9 项 `[CLEAN]` 根因修复含保留 `fork` 创建元数据防伪造谱系与阻断物理删除/会话执行指纹改用规范 JSON 哈希修复键序重放 409/会话创建前置校验 `configOverlay` 模型引用与禁止子会话覆盖/仅改 Agent 变体时继承顶层模型参与校验/Fork 与 Side Chat 统一 200 字符幂等键上限/TypeScript 工作区诊断逐文件让出事件循环消除 62s 跨项目阻塞/Ripgrep 尾随 Windows 排除 glob 分隔符统一归一化/目录引用附件保留前导空格原路径/TS 诊断多发现 1 候选准确报告 `truncated` 与 `incomplete`，`EH-01` 跨协议 OpenAPI 字段扩展单列跟进、Wave 192 桌面界面 10 项零 i18n 冲突修复含编辑器快捷键限定物理子树并避开未保存确认弹窗防误写盘/Markdown 源码滚动清除过期大纲高亮/Diff 跳转变更块移焦防 Tab 跳回顶部/标签页与溢出菜单暴露未保存无障碍描述/CSV 编辑态保留内层滚动固定表头/定时任务与产物空间同名项目目录消歧/Mailbox 按钮移出取消悬停计时器/专家团预览按作用域显示安装按钮文案/网络代理校验失败自动滚入错误提示，19/20 零冲突根治与可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round34-harness-slices-eg-ej-ports-18971-18985-audit-and-optimization.md)
- [Round 21（主工作目录 · Slices EI–EL · 端口 18391–18395）Astra 实机深度审计与单源根因优化方案（20/21 项复现缺陷 + 1 处水平审计兄弟项全量根治含 7/7 全部 P1：QuickNote `PersistedProjectContext` 写入归属与 404 OpenAPI、会话 Harness 与 MCP App 双被动 SSE 切换 `streamGlobalSSE` 解除删项目 60s 阻塞及 `ProjectDeletePendingError` 409、项目图标/命令良构 Unicode 校验、OCV2 v43 已分发 Mission 草稿回执与跨环境无损导入、OCV2 v44 物理模型调用尝试序数持久化防冷崩溃坍缩与重试中止保留前序失败、ACP 孤立代理项 `cwd`/非法远程 MCP URL 前置 `-32602`/只读链接工作树与外层引导零幽灵注册/`root` 会话真实操作名与源会话诊断、JS SDK 可选目录附件路由原始 Unicode 目录头提升与专家团文本孤立代理项拦截、CLI 导入严格 UTF-8 解码，以及 5 项桌面界面 `160%` 缩放与窄分栏修复含 13 图双语明暗可见 Chromium 人工视觉复核，`EI-04` 因脏文件警戒清单显式顺延）](records/2026-12/2026-12-29-round21-18391-astra-real-machine-audit-and-optimization.md)
- [Round 22 · Slices `EI`–`EL`（Ports 19311–19314）Astra 实机深度审计与单源根因优化方案（主工作目录零冲突根治 21 项开放缺陷并复核 3 项已收敛项：失败压缩控制单源解码防重放 500、存活拥有者活跃认领围栏消除收件箱准入窗口虚假暂停、非缩减压缩一等无错 `no_reduction` 终态消除误报 `session.error`、单源权限答复处置分类与 `x-opencorvus-permission-disposition`、通道附件媒体类型与图像字节前置校验防 500/422 残留、任务通道绑定与嵌套附件严格校验、ACP 孤立 UTF-16 代理项拦截、附件精确文件名引用解绑同字节异扩展文件、实验路由严格查询与工作区 412 契约补齐、RSI 流式保留查询键共享剥离与永久拒绝停止盲连自愈、Diff 新增内联高亮/浏览器预览图标/非活动标签关闭钮/空泳道零计数徽章对比度提升与中文专家团恢复标题本地化，含纯净 HEAD OpenAPI/SDK/双语文档同步与可见 Chromium 高分辨率截图复核）](records/2026-12/2026-12-29-round22-slices-ei-el-ports-19311-19314-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十三轮 Astra 实机深度审计（Slices EC–EF，端口 18951–18965，Wave 189 后端/CLI/共享工具 10 项 `[CLEAN]` 根因修复含归档任务消息重放统一回执防 500/归档 Mission 子任务产物单源有效归档过滤/Work Ledger 搜索覆盖编排器子会话与 `task.request`/归档任务消歧后缀与搜索单源有效作用域/Gateway 产物分页游标非法输入分类为 400/CLI 集中拒绝未声明 `--` 尾随参数防绕过删除保护/`POST /project/current/init-git` 自主拥有注册周期防释放后 500/RSI 会话列表复用 `resolveRsiReadScope` 默认全局作用域/RSI 策略清除空上限规范化防虚假修订冲突/`config edit --json` 隔离编辑器 stdout 保持纯净 JSON、Wave 190 桌面界面与共享 URL 校验 10 项零 i18n 冲突修复含 Quick Open 改行号保活选中文件与重置滚入/极矮分屏 Side Chat 斜杠菜单紧凑显露选中项/KaTeX 选区按 `data-math-source` 单份序列化/Quick Open `Alt+Enter` 对齐键盘聚焦行/Escape 全局关闭引用浮条/分屏终端查找栏动态最小轨道防裁切/用量热力图缩放保活聚焦日期/分屏 Browser DevTools 打开自动滚入可见区/共享 `parseHttpDestinationUrl` 拒绝主机名编码空白/中文截图面板内置用户角色本地化，20/20 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round33-harness-slices-ec-ef-ports-18951-18965-audit-and-optimization.md)
- [OpenCorvus Harness 第三十五轮隔离工作树 Astra 实机深度审计（Slices DY–EB，端口 19211–19225，552/552 严格流式，Wave 187 后端/运行时/并发 6 项 `[CLEAN]` 根因修复含 Worktree Provision/Fork/Side Chat 确定性会话 ID 绑定项目代次、Task 取消 `Idempotency-Key` 结算后幂等重放防误杀新轮次、无条件聊天中止清理前事务暂停连续目标、RSI 辅助快照隔离超时与单调完成时间戳、有序持久总线关闭租约前检、只读配置候选校验隔绝跨项目 `bun install`，Wave 188 桌面界面 10 项零冲突根因修复含离线会话用量保留、离线横幅内容列居中净空、One List 父目录消歧、窄看板空闲子任务全宽标题、会话查找 Enter 落点移焦、服务商双模型上限并发报错、自进化侧栏下紧凑编排器零溢出、CSV 磁盘冲突多行编辑表头下显露、深层 JSON 树水平滚动最小轨道宽度与窄 Git 审阅超长路径两行收敛，10/10 可见有头 Chromium 高分辨率视觉复核，12 项兄弟脏文件显式顺延）与源码根因优化方案](records/2026-12/2026-12-29-round35-worktree-slices-dy-eb-ports-19211-19225-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Expert Squad Update Skill-Mount Guard / Channel SSRF & Ingress Identity / Empty-Body Middleware Parity / OpenAPI Error & Strict-Query Parity / RFC 5545 Recurrence & Dead-Schedule Guard / CLI Diagnostics & Duplicate-Key Safety / Cold-Restart Approved Permission Recovery / Chained Rewind Reset / Abort Background Subagent Cascade / Reply-Boundary Whitespace & Artifact Typo / Project-Memory Usage & Continuous-Goal Isolation / Bare-Secret & Hook-Feedback Redaction / Imported Rewind Completeness / Shell Logical-Line & Structured Tail Truncation / Duplicate Tool-Call Phase-1 APIError / Copied-Snapshot Fork Boundary / Home Composer Attachments, Pristine Mission Dialog, Permission Menu Viewport, Dock Empty Shortcuts & Split Markdown Preview，Slices DU–DV + DU-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-du-dv-squad-channels-openapi-recurrence-cli-recovery-rewind-abort-hooks-workbench-audit.md)
- [OpenCorvus Harness 第三十二轮 Astra 实机深度审计（Slices DY–EB，端口 18931–18945，Wave 187 后端/Skill/Mission Skill/专家团 5 项 `[CLEAN]` 根因修复含跨项目全局 Skill 冲突拦截与候选清单卸载自愈/跨已注册项目规范 Mission Skill 边界防护/Skill 导入严格 Base64 校验防静默清空/专家团配置支持 `null` 清理过期字段解除升级死锁/市场详情单源快照推导已装版本与摘要、Wave 188 桌面界面 9 项零 i18n 冲突修复含 Mission Board 项目筛选空词自动滚入首个匹配泳道/定时任务时间选择器消除 260px 空白/Work Ledger 子任务菜单保持父抽屉展开与还焦/邮箱搜索透传服务端查询避免全量双拉/专家团市场卡片就地渲染安装提示/DOCX 搜索水平滚入可见区/PDF 切项目保留命中序号/侧边栏双通知托盘移除 `* 2` 乘数还原项目列表可见性/项目目录校验错误接入字段级无障碍属性，14/14 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round32-harness-slices-dy-eb-ports-18931-18945-audit-and-optimization.md)
- [OpenCorvus Harness 第二十一轮主工作目录 Astra 实机深度审计（Slices EK–EN，端口 18271–18280，20/27 项 `[CLEAN]` 缺陷零冲突全量根治含 3 P1：跨工作树权限续行与答复重入会话所属目录并隔离后台循环租约/项目记忆过期租约 SQL 联合校验 `json_valid` 避免扫描循环空转/Mission 强制关闭联动清理后台进程、持久 Shell 与受管子代理运行/通道入站 `request_id` 跨写入与检视恢复统一裁剪并前置校验控制消息防持久失败占位/CLI 网络参数补齐 `requiresArg` 与非法端口前置拦截/Google Chat 精确消息路径与非空白线程段校验/专家团内置修复去掉空 JSON 体消除 400/双击发送守卫与预派发取消隔离/停止失败与推理强度写入失败内联可重试横幅及原子清除/上游 502 重试退避局部状态投影/Mission 停止 409 关闭中收敛/Artifact Space 表格 `125%` 深色分页无裁切/代码与 DOCX 窄分屏查找布局/Git 审阅复选框与搜索框明暗含聚焦态对比度提升/AppDialog 补齐 W3C `pointerdown` 防双击穿透，17 图双语明暗可见 Chromium 实机视觉复核，4 项并发脏文件缺陷显式顺延）与源码优化方案](records/2026-12/2026-12-29-round21-harness-slices-ek-en-ports-18271-18280-audit-and-optimization.md)
- [OpenCorvus Harness 第二十轮主工作目录 Astra 实机深度审计（Slices EG–EJ，端口 18251–18260，19/26 项 `[CLEAN]` 缺陷零冲突全量根治含全部 4 P1：归档与已关闭 Mission 下子任务执行准入拦截与看板保留/冷重启后台子代理中断结算唤醒与启动幂等补账/内部插件初始化超时 503 分类与恢复重试/会话级 ACP MCP 附件与项目 `mcp-config` 能力目录所有者隔离/JS SDK 生成器 245 处 `mergeHeaders` 修复与永久守卫/Overlay 传输层 `buildUrl` 透传 HTTP 方法修复项目 Pin/Unpin 400/Work Ledger 序号前缀对话检索与 12 项桌面界面交互、焦点与 WCAG AA 对比度修复，18 图可见 Chromium 实机视觉复核，7 项并发脏文件缺陷显式顺延）与源码优化方案](records/2026-12/2026-12-29-round20-harness-slices-eg-ej-ports-18251-18260-audit-and-optimization.md)
- [Round 20（主工作目录 · Slices EE–EH · 端口 18381–18385）Astra 实机深度审计与单源根因优化方案（15/15 项 `[CLEAN]` 缺陷全量根治含 3 P1：已删项目会话双 SSE 流代次终结、优雅停机非取消 SSE 排空补全 RFC 9112 分块尾与 gzip 帧尾、`PluginInitializationUnavailableError` 503 OpenAPI 契约与双语文档同步、链接 Git 工作树沙箱持久注册、成功无计量流零误记失败、定时任务与技能文本良构 Unicode 校验、本地 CLI 预检零幽灵项目、JS SDK 全形态 Unicode `x-opencorvus-directory` 路由提升、ACP 归档会话真实操作名诊断，以及 5 项桌面界面 `160%` 缩放与窄分屏修复含 13 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-29-round20-18381-astra-real-machine-audit-and-optimization.md)
- [Round 21 · Slices `DU`–`DX`（Ports 19211–19214）Astra 实机审计与单源根因优化方案（主工作目录零冲突根治 27/27 项复现缺陷含 2 P1：子代理工作树清理注销沙箱与祖先路径物理身份观测/服务商删除前校验活跃定时任务绑定/Gateway 显式会话校验复用与 `create_session` 幂等/全局与项目记忆整理器进程存活租约回收/项目记忆严格校验与孤立代理项拦截/启动恢复健康度与死亡任务投影/专家团并发快照重试 409/Git 验收检查点输入一致性校验/全局定时任务预检防幽灵项目/本地 CLI 预检零注册/忽略感知搜索过滤/配置损坏 409 与补丁 400 分离/RSI 存在性 428 与未知项目 404/CLI 统计未计量尝试与统一会话 ID 校验/桌面界面 8 项 UX 与对比度修复及可见 Chromium 视觉复核）](records/2026-12/2026-12-29-round21-slices-du-dx-ports-19211-19214-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十一轮 Astra 实机深度审计（Slices DU–DX，端口 18911–18925，Wave 185 后端/运行时/调度/MCP/ACP/插件 9 项 `[CLEAN]` 根因修复含幂等会话 ID 绑定项目代次消除已删项目连续目标污染/定时任务运行历史按项目代次校验会话关联/会话级定时任务持久化 `project_id` 修复先删会话后删项目残留/QuickNote 项目级写操作纳入持久项目权威防孤儿写入/`POST /session` 先校父谱系再注册防失败请求复活已删项目/MCP 提示清单应用级错误保留健康工具连接/ACP 监听 `mcp.prompts.changed` 实时推送斜杠命令更新/无效插件清单统一分类为配置错误防 HTTP 500/ACP `session/new` 透传 `ProviderModelNotFoundError`、Wave 186 桌面界面 10 项零 i18n 冲突修复含 Diff Find 跨外层检视器滚入可见区/Diff 断点重建保活外部搜索焦点/切换模型后发送等待当前会话配置队列落定/命令面板沿 `aria-controls` 恢复非模态弹层触发器焦点/多附件长草稿输入栈高度预算保留对话历史/紧凑分屏 JSON 树形查看器弹性可滚动/终端分屏分隔条动态可达 ARIA 边界/Markdown 分栏预览搜索保留源码可读行高/自进化预算精确微美元前端校验对齐服务端/隐藏右侧停靠栏暂停 File Explorer 后台轮询，19/19 零冲突根治与可见 Chromium 实机截图复核，`DV-05` 因兄弟并发顺延）与源码优化方案](records/2026-12/2026-12-29-round31-harness-slices-du-dx-ports-18911-18925-audit-and-optimization.md)
- [OpenCorvus Harness 第十九轮隔离工作树 Astra 实机深度审计（Slices BY–CB，端口 18231–18240，26/29 项零冲突根因修复含 6 P1：配置代际锁与运行态收敛解耦消除 AB-BA 死锁/直接交付切片绑定需求集/回放 Todo 投影与未结工具导入边界/连续目标后台记忆计费隔离/任务停止收敛重武装/持久总线关闭租约隔离/并发删 MCP 预备刷新与界面空闲收敛/ACP 严格 `mcpServers` 流拦截/Feishu 与路由严格 JSON 与查询校验/原生索引 `OPENCORVUS_PROJECT_INDEX` 与 503/需求声明编号与交付切片引用对齐/动态分屏键盘边界与居中抓手/短分屏两行引用/幻灯片左箭头对比度/Multica 标题与面板正文搜索/收件箱浅色单层悬停与归档及弹窗焦点恢复，17 图可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-29-round19-harness-slices-by-cb-ports-18231-18240-audit-and-optimization.md)
- [OpenCorvus Harness R34 实机深度审计（`pr <number>` 正整数校验消除 `gh pr view NaN/0` 挂起 / `attach-options` 与 `serve` 托管参数与 `debug work-artifact-lifecycle` 诊断收敛并保留启动回执 / 8 处剩余干净零参 HTTP 路由严格空查询对齐与 `openapi.json` 及双语 API 文档同步，R34-01..R34-03，含 13 图活跃工作区双语明暗可见 Chromium 实机复核）与源码根因优化方案](records/2026-12/2026-12-29-harness-real-machine-audit-r34-cli-pr-serve-routes.md)
- [OpenCorvus Harness R33 实机深度审计（13 处干净 HTTP 路由严格查询与无体变更契约及 `openapi.json` 同步 / CLI `question reply --answers` 与 `auth import` 结构化用户输入诊断 / ACP 已归档会话变更保护与提示前附件防泄漏，R33-01..R33-03，含 31 图双语明暗可见 Chromium 实机复核）与源码根因优化方案](records/2026-12/2026-12-29-harness-real-machine-audit-r33-routes-cli-acp.md)
- [OpenCorvus Harness 第三十轮 Astra 实机深度审计（Slices DQ–DT，端口 18871–18885，Wave 183 后端/CLI/隔离浏览器/JS SDK 7 项 `[CLEAN]` 根因修复含冷停止恢复按已接受取消结算 `MessageAbortedError` 与 `terminal/aborted` 并横向对齐 Mission 关闭路径/实例热缓存指纹剥离易变 `.git/HEAD` 修复 `git branch -m` 阻塞中止/Skill 卸载可恢复日志联动清理存活会话覆盖并允许 `override: null` 清除过期挂载/`server/validator.ts` 单源对齐 OpenAPI 全可选对象 0 字节体契约/CLI `--format` 与 `--color` 等选项补齐 `requiresArg: true`/JS SDK 全动词统一 `mergeHeaders` 保全 `options.headers`/隔离浏览器会话级授权回环来源持久化修复 Back/Forward/Reload `ERR_BLOCKED_BY_CLIENT`、Wave 184 桌面界面 7 项零 i18n 与零兄弟文件冲突修复含 Mission 删除与 Work Ledger Stop/Archive 消歧后缀 `(#short4)` 及项目上下文对齐/Providers 警告徽章多行起对齐防双端裁切/CSV 保存冲突置顶反馈与紧凑分屏完整首行可见/Markdown Document Outline 跳转清除过期缺失锚点横幅/Side Chat 状态文案单元素省略号与悬浮提示/分屏分隔条单源千分位精度消除不可达最小值，14/14 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round30-harness-slices-dq-dt-ports-18871-18885-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Scoped Search Whitespace / Channel Address Validation & Local Rejection / Tombstoned Binding 410 / Channel Ingress Preflight / Channel & Gateway OpenAPI Parity / Explicit LSP Declaration Diagnostics / ACP Permission Cancel Settlement / Hierarchical Ignore Parity / RSI Conditional Contract / Feishu Malformed JSON / CLI Stats Project Resolution & Zero-Models Box / PTY UTF-16 Contract / Checkpoint-Authoritative Concurrent Rewind / Bounded Tool-Failure Replay / Nested `run_script` Hook-Rewrite Receipts / Lifecycle Hook Feedback Surface / DOCX Find & Outline Heading Scroll / Model Picker Scroll & Diagnostic Layout / Market Preview Scoped Badges / Squad Update Focus Continuity，Slices DQ–DR + DQ-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-dq-dr-search-channel-gateway-lsp-acp-ignore-rsi-feishu-stats-pty-rewind-error-hooks-workbench-audit.md)
- [Round 34 主工作目录四切片实机审计与直接源码优化（Slices EE–EH，端口 18621–18624，Wave 167–171 零冲突根治 26/29 实机确认缺陷含 6/6 全部 P1：事件总线先于问题实例初始化消除关机丢弃问题终态、`returnControl` 等待在途人工页操作许可收敛、任务首次工作区不匹配结算后释放同代后续目标检查点、快照全图无关序父角色校验与确定性无键部件时间线及待处理工具/倒置时间拦截、RFC 9110 通道附件媒体类型校验、Windows 浏览器进程协同退出回收临时配置目录、重复接管幂等与并发建标签页互斥、稀疏数组/Map/Set 预览、中断零提前 `idle` 与直接/排队 502 统一及 ACP `finalMessageID`、分叉会话账本计费、任务 SSE `Last-Event-ID` 续传、执行者与消息投影对齐、VCS 同路径删替补丁合并，以及 7 项桌面界面修复含 13 图 EN Dark / ZH Light 可见 Chromium 双语视觉复核，3 项依赖同伴脏 `openapi.json` 的 P2 显式顺延）](records/2026-12/2026-12-29-round34-real-machine-harness-ee-eh-audit-and-optimization.md)
- [Round 31 隔离工作树四切片实机审计与直接源码优化（Slices DM–DP，端口 18611–18614，32/32 实机根因缺陷全闭环含 4 P1 + 28 P2、开发态浏览器 Worker source 条件构建修复、双语有头 Chromium 视觉复验与纯净 HEAD OpenAPI/SDK/双语文档同步）](records/2026-12/2026-12-29-round31-real-machine-harness-audit-and-optimization.md)
- [Harness Slices BW & BX Astra 实机审计与源码优化方案（Round 20 · Worktree 隔离交付，11/11 项确认缺陷 + 2 处横向物理租约未归还缺口全部根治含 1 P1 与 8 图可见 Chrome 实机视觉复核）](records/2026-12/2026-12-29-harness-slices-bw-bx-astra-audit-and-optimization.md)
- [Round 20（隔离工作树 · Slices DQ–DT · 端口 19111–19114）Astra 实机全链路审计与根因优化方案](records/2026-12/2026-12-29-round20-worktree-slices-dq-dt-ports-19111-19114-astra-audit-and-optimization.md)
- [Round 19（隔离工作树 · Slices EA–ED · 端口 18371–18375）Astra 实机深度审计与根因优化方案（24/24 项 `[CLEAN]` 缺陷全量根治：CLI `--print` 显式命令保留、HTTP/CLI 零幽灵项目注册、严格空查询与非空白良构 Unicode 契约、Browser/Computer 统一 400 错误信封、可取消 Git 基线检查点、链接工作树执行目录权威与消歧检索、未改名会话幂等、退休全局模型定时任务纯暂停、以及 6 项桌面界面交互与布局修复含 14/14 双语明暗可见 Chromium 实机截图复核）](records/2026-12/2026-12-29-round19-18371-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness R32 实机深度审计（ACP `session/fork` 与 7 处可选体 HTTP 路由 0 字节回归 / `fork` 与 `resume` 失败查询幽灵项目注册 / CLI 输入与空白配置键诊断 / 干净 HTTP 路由严格查询校验 / Overlay 43 处设计 Token 与尺度违规归零恢复 `check:css-tokens` 全绿，R32-01..R32-05）与源码根因优化方案](records/2026-12/2026-12-29-harness-real-machine-audit-r32-acp-fork-cli-ghost-diagnostics-routes-css-tokens.md)
- [OpenCorvus Harness R31 实机深度审计（CLI 失败导入/已有会话操作/只读调试命令防幽灵项目注册 / CLI 输入与只读 SQLite 直出诊断 / 17 处干净 HTTP 路由严格查询校验 / 定时任务新建首屏误报消除 / 服务商元信息折行孤立圆点修复，R31-01..R31-05）与源码根因优化方案](records/2026-12/2026-12-29-harness-real-machine-audit-r31-cli-ghost-projects-errors-routes-scheduled-providers-ui.md)
- [OpenCorvus Harness 第二十九轮 Astra 实机深度审计（Slices DM–DP，端口 18851–18865，Wave 181 后端/传输协议/JS SDK 14 项 `[CLEAN]` 根因修复含冷停止开放文本段封闭结算/编排器中止终态事件保底/消失工作树目录取消终态防误判错误/主项目合法中止链接工作树会话/Task 预检拒绝在消失注册沙箱建 `.git`/未注册 Git 目录 `provision` 与 `panel/message` 权威持久注册/热缓存物理目录与 Git 公共根漂移失效/Mission 删除关闭期重命名与草稿重放 409/浏览器隔离工进程按派发单调分配网络策略代次/JS SDK 统一 `mergeHeaders` 支持 `Headers` 与元组数组及空体 `304 Not Modified`/统一可选 JSON 媒体类型与 0 字节契约/产物空间预可见性消歧映射/Work Ledger 后端预过滤消歧后缀与 `(#short4)` 搜索、Wave 182 桌面界面 10 项零 i18n 冲突修复含电子表格按读取键响应式单源同步防 Space 与 Chat 导出分叉/命令面板稳定消歧与 `(#short4)` 检索/展开产物检视器与卡片操作消歧名/长标题文档弹窗 `minmax(0, 1fr)` 防裁切 Close 按钮/全局单文件替换保留已排除项/短窄分屏 Side Chat 单行紧凑底部释放正文高度/冲突紧凑 CSV 表头与完整数据行最小高度/分屏拖拽与键盘和 `aria-valuenow` 统一物理轨道限幅/Markdown 本地缺失锚点提示与有效跳转清除/退出终端单源 Send 与直达键盘顺序，24/24 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round29-harness-slices-dm-dp-ports-18851-18865-audit-and-optimization.md)
- [OpenCorvus Harness 实机深度审计（Provider Removal Ghost Config & False Residue / Read-Only CLI Ghost Project Registration / CLI Config `set null` & `--global` Isolation / ACP Base-Model Variant Clearing / Strict Query Validation on Clean Routes / CLI Export Description / Multica Import Effective Model Resolution / Mailbox Expanded Spacing, Collapsed Hover Layout, `"host"` Localization & Unresolved CSS Design Tokens，R30-01..R30-08）与源码优化方案](records/2026-12/2026-12-29-harness-real-machine-audit-provider-cli-acp-routes-multica-mailbox-css-tokens.md)
- [OpenCorvus Harness 第二十八轮 Astra 实机深度审计（Slices DI–DL，端口 18811–18825，Wave 179 后端/JS SDK/CLI 13 项 `[CLEAN]` 根因修复含项目初始化独占轮次与待结停止恢复解耦防死锁/Mission 删除首启重放 410 防唯一索引 500/Panel 流式中断严格错误帧 `message` 字段/不可变 `control.request.accepted` 跨物理删除留痕/Session Provision 可选体重试头/多工作树停止请求子目录事件投影/JS SDK 尊重显式目录头/共享可选 JSON 非 JSON 媒体类型拒收/项目会话创建统一重试头/CLI 单字母布尔别名与三态 `--print` 管道保护/定时任务删除空白修订号统一 400/产物空间后端预过滤消歧后缀与短标识搜索、Wave 180 桌面界面 10 项零 i18n 冲突修复含 Mission Board 卡片与子任务非截断消歧及移除 `:focus-within` 撑开防子任务点击移出视口/产物空间全视图与筛选后消歧后缀保活/分屏搜索跳转按目标 `tabID` 绑定 reveal 防旧窗格抢焦/紧凑 CSV 冲突表单一视口滚动与粘性表头协同/已退出终端释放 Tab 顺序到达重启按钮/嵌套运行终端最小轨道与滚动防裁切标题/短分屏 Side Chat 正文可见高度预算，22/22 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round28-harness-slices-di-dl-ports-18811-18825-audit-and-optimization.md)
- [OpenCorvus Harness 第二十七轮 Astra 实机深度审计（Slices DE–DH，端口 18791–18805，Wave 177 后端与 CLI 12 项 `[CLEAN]` 根因修复含 Panel 入队前置目标工作树目录校验/Panel 双传输归档会话拦截/Panel 幂等键删除留痕 410/会话复制与工作树预置统一标准重试头/Panel 本地中止与进程中断 409 分类/四相邻会话写路由空查询校验/按任务共享停止事件因果排空屏障/CLI 单次声明式布尔与别名与分离值扫描器/项目配置禁用态 OpenAPI 400 补齐、Wave 178 桌面界面 14 项零 i18n 冲突修复含归档恢复同步父派生计数/归档与派生菜单与定时任务与产物空间非截断消歧后缀/定时任务短标识搜索/自进化键盘打开焦点交接/无后缀长标题省略号/分屏编辑器冲突 Revert 防兄弟抢焦/HTML 相对 GET 表单遵循 `<base>` 与缺失 CSS/JS 重试解卡/窄分栏 Markdown Split 查找栏与 CSV 冲突表格及短分屏退出终端重启可见性，26/26 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-29-round27-harness-slices-de-dh-ports-18791-18805-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Config Path & Unset Safety / Skill Scope & 409 Parity / Global Origin 403 OpenAPI / Export Missing Attachment & Notebook Fidelity / MCP Connect Typed Diagnostic / Nested `run_script` Permission Continuation & OCV2 v42 / Linked-Worktree Task Orchestrator Binding / `run_script` Unhandled Promise Rejection / Automation `retry_wait` Conflict Projection / Space Cold Source Jump / Split PPTX Find Reveal / In-Flow Telemetry Dock / Split Browser Fit Budget / HTML Preview Inspector Escape / Active Task Archive Focus，Slices DI–DJ + DI-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-di-dj-config-skill-openapi-export-mcp-permission-worktree-script-automation-workbench-audit.md)
- [OpenCorvus Harness 深度实机审计（Worktree Unmerged Guard & 400 OpenAPI Parity / Default-Only Terminal Config / QuickNote Optimistic Revision OCV2 v41 / First-Import Space Byte Size / Strict Project PATCH OpenAPI / Uniform RSI Read Scope / Lossless DB TSV / Independent Background Subagent Lease & Crash-Recovered Durable Wake / Fail-Closed Malformed Hook JSON / Rejected Compaction Context Accounting / Interrupted Tool-Input Copy / Squad Configuration Reload Focus / Provider Discovery Activation Focus / Provider Model Removal Focus，Slices DC–DD + DC-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-dc-dd-worktree-terminal-quicknote-space-project-rsi-db-subagent-wake-hooks-compaction-settings-audit.md)
- [OpenCorvus Harness 深度实机审计（ACP Managed-Session Eligibility & Conflict Mapping / Panel Channel Binding Discriminated Schema / Gateway Missing-Squad 404 & Cursor Error Schema / Panel & Gateway Typed Provider Dependency Error / Doctor Reachability, Auth & Database Diagnostics / Gateway Action Strict Query / Canonical Global Memory Cursor / Strict Task & Artifact Read Queries / Automation & Mission Request/Title/Squad/Authored-Input OpenAPI Parity / Project Memory Unreadable Rollout Pruning / Physical-Attempt Unmeasured Usage Reconciliation / Uncheckpointed Shell Rewind Path Disclosure / Quoted Short-Split Side Chat Layout / Squad Market Preview Install Focus & Package-Scoped Feedback / Local Environment Row Removal Focus，Slices DA–DB + DA-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-da-db-acp-panel-gateway-doctor-memory-usage-rewind-sidechat-market-env-audit.md)
- [OpenCorvus Harness 第二十六轮 Astra 实机深度审计（Slices DA–DD，端口 18771–18785，Wave 175 后端 17 项 `[CLEAN]` 根因修复含项目级 TaskControlDriver 去重与 Orchestrator 物理释放门控/回退水位共享/统一标准重试请求头 Idempotency-Key 与 X-Request-Id/正长度空白可选体拒收/会话与项目与认证与通道与 RSI 及 15 邻近路由严格查询和空体校验/轮间聊天中止暂停连续目标/任务停止通知因果排空/禁用项目配置统一拦截/严格 CLI `--strict-command` 与幽灵别名清理/通道检视路径参数解耦、Wave 176 桌面界面 12 项零 i18n 冲突修复含设置作用域隔离/权限反馈焦点交接/紧凑侧聊引用显露主栏/墓碑状态本地化/紧凑标题与派生非截断后缀/启动器单滚防裁切/350px 编辑器冲突按钮折行与 Revert 清冲突/Git 无重命名筛选文案/HTML 相对 GET 表单拦截/终端搜索内联回底按钮，29/29 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-28-round26-harness-slices-da-dd-ports-18771-18785-audit-and-optimization.md)
- [OpenCorvus Harness 第二十五轮 Astra 实机深度审计（Slices CW–CZ，端口 18751–18765，Wave 173 后端 14 项 `[CLEAN]` 根因修复含定向取消 Worker 独立终态不消耗基础设施恢复预算/Panel 与 Task 统一重试请求头身份/内存与 PTY 及实例销毁空体校验/Mission 空分发可选 JSON 校验/项目与记忆及 RSI 与 LSP 及目录路由严格查询校验、Wave 174 桌面界面 16 项零 i18n 冲突修复含定时任务删除消歧/专家团卸载作用域/Mission 与选定任务和连续目标及产物置顶和 Quick Open 同名消歧/Squad Market 清空搜索保焦与徽章折行/侧边栏非截断后缀/热力图焦点环与零值对比度/CSV 保存未改邻格不误报冲突与表头防遮挡/窄分栏 CodeMirror 与终端搜索和 PDF Fit Page 高度预算，30/30 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-28-round25-harness-slices-cw-cz-ports-18751-18765-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Catalog Read CLI Diagnostic / QuickNotes Identity Context / Stored Config Invalid 409 & Unified OpenAPI Conflict / PTY CreateFailedError 400 Schema / Attachment & Export Strict Query / Base64 & QuickNote Non-Blank OpenAPI Parity / DB Format Flag Conflict / Compaction Recovery Ordinary-Reply Boundary / HTTP SessionStart Instance Activity Lease / Hook-Modified Tool Effective Receipt / Daily Quota RetryInfo Short-Retry Guard / Clipped HTML Split Preview / Stable Filtered Requirement Code / Authoritative Context Meter Unattributed Prefix / Inline Model Discovery Feedback / Post-Delete Worktree Focus Restoration，Slices CW–CX + CW-2）源码优化与实机复验方案](records/2026-12/2026-12-29-harness-slices-cw-cx-catalog-quicknote-config-error-pty-attachment-db-compaction-lease-hook-quota-editor-req-hud-discovery-worktree-audit.md)
- [OpenCorvus Harness 第二十四轮 Astra 实机深度审计（Slices CS–CV，端口 18731–18745，Wave 171 后端 25 项 `[CLEAN]` 根因修复含压缩跨度覆盖闭包/统一空可选 JSON 请求体中间件/单值请求头与幂等对齐/会话删除 409/压缩 `not_smaller` 重放对齐/严格查询与执行模式/原生控制流心跳、Wave 172 桌面界面 15 项零 i18n 冲突修复含归档永久删除消歧/单选与自定义文本共存/队列丢弃焦点交接/搜索与侧边栏任务消歧/紧凑 110% 与 125% Markdown 替换零溢出/目录跳转防过期读取/`viewBox` SVG 尺寸/短分屏 CSV 非遮挡分页/HTML 预览锚点与返回栈保活，40/40 零冲突根治与 15/15 可见 Chromium 实机截图复核）与源码优化方案](records/2026-12/2026-12-28-round24-harness-slices-cs-cv-ports-18731-18745-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Worktree Project Registration / Session Fork Start Hook / CLI Discovery JSON Alias / MCP OpenAPI Schema Parity / Strict Memory, Squad & Sub-Resource Query Validation / Stats Decimal Parser / Phase-Bearing Interruption Recovery / Project-Memory Habit Guard Isolation / Continuous-Goal Chain Recovery & Explicit Resume / Empty-Stop Delivery Classification / Side Chat Short-Split Layout / Scheduled Provider Readiness / Evolution Gateway Return Focus / Space Inspector Persistence / 12-Color Theme-Aware Chart Palette，Slices CU–CV + CU-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-cu-cv-worktree-registration-hooks-mcp-query-stats-recovery-goal-habit-empty-stop-workbench-audit.md)
- [OpenCorvus Harness 深度实机审计（Non-Git Worktree Automation Preflight & Permanent Failure / Strict Write-Route Query Validation / RFC 5545 Recurrence Parameter & VALUE Parity / Paused Automation Target Model Validation / Strict Automation Model & PTY Title OpenAPI Parity / CLI Config Boolean Flag Parity / Checkpoint-Owned Rewind Patch Boundary & Uncheckpointed Shell Completeness / Task Observation Session Anchor / Open Tool-Turn Delay Admission Continuity / Lossless Habit Guard Coverage Integrity / Split Terminal Focus-Toolbar Parity / Standalone Stacked Diff Views / Aligned Tree Artifact Chevron Rail / Short Split PDF Find Reveal / Git Review Colliding-Filename Disambiguation，Slices CS–CT + CS-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-cs-ct-worktree-query-rrule-rewind-delay-habit-terminal-diff-tree-pdf-git-audit.md)
- [OpenCorvus 0.3.15 正式版发布](records/2026-12/2026-12-28-release-0.3.15.md)
- [OpenCorvus Harness 第二十三轮 Astra 实机深度审计（Slices CO–CR，端口 18711–18725，Wave 169 后端 14 项洁净修复与 1 项洁净半部含单源会话删除去重广播/跨进程项目流/取消压缩上下文保全/空键名重复 JSON 检测/目录只读严格查询校验、Wave 170 界面 11 项代码修复与 1 项主线实机复验含 HTML 预览同文档锚点导航/Univer Rendered 生命周期门控/110% 窄分栏替换框/任务与邮箱重名消歧/时钟与挂载及归档跳转焦点交接，12/12 可见 Chromium 实机复核全绿）与源码优化方案](records/2026-12/2026-12-28-round23-harness-slices-co-cr-ports-18711-18725-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Snapshot Root-Role Invariant / Session Create Replay 409 & OpenAPI Parity / Multi-Field Session Search / Markdown Dynamic Fence Export / Strict Message & History Paging Queries / Mission Recovery Habit-Guard Lineage / Crash-Durable Paid Step-Finish Parts / Interrupted Phase Classifier Parity / Discovery Provider Model Count Parity / Chart PNG Direct Blob Export / Cytoscape Label Bounds Refresh & Dark Concentric Selection Ring / Embedded CSV Single Scroll Owner / Expanded Provider Escape-to-Search / Opaque Mermaid Edge-Label Backing / Rounded Mission Card Focus Ring，Slices CO–CP + CO-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-co-cp-import-replay-search-export-paging-recovery-habit-step-phase-chart-network-csv-provider-mermaid-mission-audit.md)
- [OpenCorvus Harness 第二十二轮 Astra 实机深度审计（Slices CK–CN，端口 18651–18665，Wave 167 后端 13 项含 P1 专家团密钥类型升迁防护与压缩快照空库恢复 `orderKey` 修复、Wave 168 界面 12 项含运行中 Mission 归档确认/焦点交接/紧凑 Markdown 分栏与搜索/HTML 预览返页聚焦/终端调整尺寸先于输入排序，25/25 零冲突根治及 13 图可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-28-round22-harness-slices-ck-cn-ports-18651-18665-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Fork Replay Settled Selection / Automation Target Archive Disposition & OCV2 v36 Migration / Automation No-Op Revision Guard / Project Delete Dirty Worktree Guidance / Ledger CLI Dir Filter Help / Strict Pin Schema / OpenAPI Session Schema Parity / Continuous Goal Operator Budget Integrity / Side-Chat Inherited Prefix Immutability / Git Full-Version Diff Reader & Download / Split Dual-Editor Find Height / ViewBox-Only SVG Preview / Stacked Diff Spacer Removal / Adaptive Table Column Budgeting，Slices CK–CL + CK-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-ck-cl-fork-replay-automation-archive-noop-patch-worktree-ledger-goal-budget-sidechat-diff-editor-svg-table-audit.md)
- [记忆整理复用会话模型解析与静默不可用契约方案](records/2026-12/2026-12-28-memory-organizer-conversation-model-and-silent-unavailable.md)
- [OpenCorvus Harness 第二十一轮 Astra 实机深度审计（Slices CG–CJ，端口 18601–18615，Wave 165 后端 13 项含 P1 冷恢复权限归档/中止收敛与重复键校验、Wave 166 界面 13 项含统一设置草稿保留与 Kobalte 菜单焦点交接，26/26 零冲突根治及 13 图可见 Chromium 实机复核）与源码优化方案](records/2026-12/2026-12-28-round21-harness-slices-cg-cj-ports-18601-18614-audit-and-optimization.md)
- [OpenCorvus 0.3.14 正式版发布](records/2026-12/2026-12-28-release-0.3.14.md)
- [OpenCorvus Harness 深度实机审计（Project Registration Boundary / Strict Mission List & Skill Mounts / CLI Search Parity / Mission Bound-Task Retention / Cold-Recovered Permission Cancellation Settlement / Operator Steer Mailbox Attribution / Deleted Task Stream Termination / Expanded Document Quote Focus / Keyboard Vega Chart Inspection / Diagram Expand-Collapse Anchor / Code Caret Collapse Reveal / Narrow CSV Cancel Horizontal Restore / Live HTML Draft Indicator & Space Size Parity，Slices CG–CH + CG-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-cg-ch-project-registration-strict-list-mounts-mission-retention-cold-cancel-mailbox-stream-workbench-audit.md)
- [OpenCorvus Harness 第二十轮 Astra 实机深度审计（Slices CC–CF，端口 18571–18584，Wave 163 后端 9 项含 P1 工作树墓碑持有泄漏/ACP 422 校验对齐与 Wave 164 界面 14 项零冲突根因修复及 14/14 可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-28-round20-harness-slices-cc-cf-ports-18571-18584-audit-and-optimization.md)
- [OpenCorvus 0.3.13 正式版发布](records/2026-12/2026-12-28-release-0.3.13.md)
- [Round 13 Astra 实机深度审计与源码优化方案（Slices AU–AX，端口 `18441`–`18445`，26 项 `[CLEAN]` 后端/SDK/界面根因全量根治含 OpenAPI/SDK/文档同步与 13 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-28-round13-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Bulk Delete Worktree Scope / Strict Sidebar Archive Delete / Persisted Memory Route Context / CLI Fork Title Parity / Provision Replay Conflict / Explicit File Glob Scope / Strict Automation Delete Query / Mission Table Archive Marker / Abort Terminal Settlement Stream Exit / Empty Drain Inbox Capability Publication / Paid-Step Interrupted Finalization Phase / Superseded Error Reconnect Notification / Orphaned Side-Chat Discovery / Mission Activity Cursor Goal & Usage Projection / OCV2 v35 Usage & Unmeasured Attempt Attribution / Goal Draft Composer Preservation / Split Contents Selection Alignment / Stacked Diff Find Reveal / Space Local Code Quote Disclosure / Schedule Incomplete Date Validation / Tree Search Retained Collapse / Timeline Show-Selected Label Bounds / Table Inspector Sticky Headers / Monthly Usage Tooltip Placement / Space Narrow Action Wrapping，Slices CC–CD + CC-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-cc-cd-deletion-scope-archive-memory-fork-provision-glob-stream-inbox-recovery-workbench-audit.md)
- [Round 18 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BU–BX，端口 `18361`–`18365`，22/22 项 `[CLEAN]` 缺陷全量根治含 2 P1、二进制 SDK `parseAs: "blob"` 统一推导与 16 图双语明暗可见 Chromium 视觉复核，`BW-04`/`BW-07` 显式延期）](records/2026-12/2026-12-28-round18-18361-astra-real-machine-audit-and-optimization.md)
- [Harness Slices BU & BV Astra 实机审计与源码优化方案（Round 19，9/9 项 `[CLEAN]` 缺陷零冲突根治含 1 High 终端焦点保护与 7 图可见 Chrome 实机视觉复核，`BU-01` 并发已修、`BU-04`/`BV-04` 显式延期）](records/2026-12/2026-12-28-harness-slices-bu-bv-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十九轮 Astra 实机深度审计（Slices BY–CB，端口 18551–18564，Wave 156 后端 8 项与 Wave 157 界面 10 项零冲突根因修复及 10 图可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-28-round19-harness-slices-by-cb-ports-18551-18564-audit-and-optimization.md)
- [Round 19（Slices BU–BX · 端口 18471–18474）Astra 实机全链路审计与根因优化记录（20 项 `[CLEAN]` 源码根因根治含 2 P1、闭环 Round 18 五项暂缓缺陷与双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-28-round19-slices-bu-bx-ports-18471-18474-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Gateway Page-Truncated Stats / Mission Closure Cursor / Superseded Continuous Goal Replay / Strict Task Event & Search Queries / File Write EntryIdentity / Windows Case-Only Rename Spelling / PTY Confirmed Geometry / OCV2 v34 Durable Unmeasured Attempt Accounting / Crash-Safe Reasoning Draft Checkpointing / Mission Stopped Task Turn Artifacts / Worktree Fork Deletion Disclosure / Memory Rollout Missing-Model Non-Looping / Quick Open Workspace Activation / Preview Find-Copy Alignment / Mission Card Distinguishing Suffix & Match Excerpt / Diagram Fit View Origin / Global Message Search & Unified Shortcuts / Top-Layer Popover Menu Boundary / Chart Unified Download Formats / Flat Ledger Narrow Project Legibility / Release Notes Match Excerpt，Slices BY–BZ + BY-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-by-bz-gateway-cursor-goal-file-pty-accounting-stream-workbench-audit.md)
- [Harness Slices BS & BT Astra 实机审计与源码优化方案（Round 18，10/10 项 `[CLEAN]` 缺陷零冲突根治含 2 P1、解锁 `BQ-05` 与 6 图可见 Chrome 实机视觉复核，`BS-05`/`BT-04` 显式延期）](records/2026-12/2026-12-28-harness-slices-bs-bt-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十八轮 Astra 实机深度审计（Slices BU–BX，端口 18531–18544，15 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-28-round18-harness-slices-bu-bx-ports-18531-18544-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Stale Archive Delete / Task Preflight Side Effects / Global Chat Start Atomicity / Browser Stale Tab Takeover / Task Binding 500s / Global Chat Retention Parity / Strict Automation History Filters / LSP Lookup Availability / Task Cancel Open Reasoning Part / Cold Recovery Dead Standby Owners / Conversation ZIP Artifact Records / Usage Project Attribution OCV2 v33 / Interrupted Attempt Usage Visibility / Preview Bold Target / Closed Tab Rename Remap / Web-Safe New Chat Shortcut / Peak Heatmap Focus / Heatmap Tooltip Placement / Automation Blank Prompt Feedback / Mermaid Pie Palette / Flat Sidebar Heading，Slices BO–BP + BO-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-bo-bp-retention-preflight-browser-recovery-usage-workbench-audit.md)
- [OpenCorvus 第二十九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 153–157）](records/2026-12/2026-12-28-round29-systemic-coherence-audit-and-consolidation.md)
- [Round 17 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BQ–BT，端口 `18351`–`18355`，32/32 项 `[CLEAN]` 缺陷全量根治含 6 P1、上游 SSE 实时流根因修复与 18 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-28-round17-18351-astra-real-machine-audit-and-optimization.md)
- [Round 18（Slices BQ–BT · 端口 18451–18454）Astra 实机全链路审计与根因优化记录（21 项 `[CLEAN]` 源码根因根治含 5 P1 + 5 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round18-slices-bq-bt-ports-18451-18454-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十七轮 Astra 实机深度审计（Slices BQ–BT，端口 18511–18524，10 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-27-round17-harness-slices-bq-bt-ports-18511-18524-audit-and-optimization.md)
- [Harness Slices BQ & BR Astra 实机审计与源码优化方案（Round 17，14/15 项 `[CLEAN]` 缺陷零冲突根治含 2 P1 + 8 图可见 Chrome 视觉验收，`BQ-05` 显式延期）](records/2026-12/2026-12-28-harness-slices-bq-br-astra-audit-and-optimization.md)
- [Round 17（Slices BM–BP · 端口 18431–18435）Astra 实机全链路审计与根因优化记录（15 项 `[CLEAN]` 源码根因根治 + 双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round17-slices-bm-bp-ports-18431-18435-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计（Slices BM–BP，端口 18091–18104，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-27-round16-harness-slices-bm-bp-ports-18091-18104-audit-and-optimization.md)
- [Round 16 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BM–BP，端口 `18341`–`18345`，35/35 项 `[CLEAN]` 缺陷全量根治含 3 P1 与 16 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round16-18341-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十八轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 148–152）](records/2026-12/2026-12-28-round28-systemic-coherence-audit-and-consolidation.md)
- [Harness Slices BK–BL Astra 实机深度审计与源码根因修复记录（14/14 项确证缺陷零冲突全量根治，含通道重放归属与 OpenAPI 查询参数错误横向审计及 10 图可见 Chrome 视觉验收）](records/2026-12/2026-12-27-harness-slices-bk-bl-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Continuous Goal Exhausted Ingress / Expert Squad Upgrade Config / Skill Path UTF-8 & Frontmatter / RSI Retryability / Cold Permission Reply Latency / Question Idempotent Replay / Worktree Fork Provenance / Space Standalone Archive / Squad Market Scope / Unsaved Draft Keep-Editing / Fork Pending Feedback / Narrow Markdown Split / Space Pin Dark Contrast / Provider Expand Scroll-Focus / Mission Request Snippet / Evolution Save Focus，Slices BM–BN + BM-2）源码优化与实机复验方案](records/2026-12/2026-12-28-harness-slices-bm-bn-task-permission-question-squad-skill-rsi-space-workbench-audit.md)
- [OpenCorvus Harness 第十五轮 Astra 实机深度审计（Slices BI–BL，端口 18071–18084，21 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-27-round15-harness-slices-bi-bl-ports-18071-18084-audit-and-optimization.md)
- [Round 15 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BI–BL，端口 `18331`–`18335`，36/36 项 `[CLEAN]` 缺陷全量根治含 2 P1 与 26 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round15-18331-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计与源码优化方案（Slices BI–BL，端口 18411–18415，28/30 项核心根因根治含 4 P1 与双语明暗可见 Chromium 全量复验）](records/2026-12/2026-12-27-round16-slices-bi-bl-ports-18411-18415-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 143–147）](records/2026-12/2026-12-27-round27-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Project Icon Override & Strict Patch / File Mutation Timeout Receipt Reconciliation / Embed Browser Fit Viewport Reactivity / Scheduled Provider Partial Warning / Chinese Timeline Axis Formatting / Independent Stopped User Turn Boundaries，Slices BI–BJ + BI-2 6 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-bi-bj-project-file-preview-provider-timeline-turn-audit.md)
- [Harness Slices BI–BJ Astra 实机深度审计与源码根因修复记录（12/13 项确证缺陷零冲突根治，含归档会话边界与并发压缩收敛横向审计及 9 图可见 Chrome 视觉验收）](records/2026-12/2026-12-27-harness-slices-bi-bj-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十四轮 Astra 实机深度审计（Slices BE–BH，端口 18051–18064，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](records/2026-12/2026-12-27-round14-harness-slices-be-bh-ports-18051-18064-audit-and-optimization.md)
- [Round 14 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BE–BH，端口 `18321`–`18325`，43/43 项 `[CLEAN]` 缺陷全量根治与 21 图双语明暗可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round14-18321-astra-real-machine-audit-and-optimization.md)
- [Harness Slices BG–BH Astra 实机深度审计与源码根因修复记录（13/13 项全量零冲突根治，含 3 P1、系统性队列收敛横向审计与 9 图可见 Chrome 视觉验收）](records/2026-12/2026-12-27-harness-slices-bg-bh-astra-audit-and-optimization.md)
- [OpenCorvus 第二十六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 138–142）](records/2026-12/2026-12-27-round26-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Build Cancellation / Windows File Path Wire Identity / Task Preflight Errors / Operator Stop Attention & Diagnostics / CLI Tree Limit / QuickNote Duplicate Errors / Artifact Modal Backdrop / Schedule Delete Focus / Browser Bookmark Start URL / Candlestick Fit Layout / Terminal Snippet Focus，Slices AS–AT 11 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-as-at-cancellation-files-modal-focus-audit.md)
- [OpenCorvus Harness 第十三轮 Astra 实机深度审计（Slices AW–AZ，端口 18031–18044，20 项确证缺陷 / 18 项零冲突根治）与源码优化方案](records/2026-12/2026-12-27-round13-harness-slices-aw-az-ports-18031-18044-audit-and-optimization.md)
- [Round 13 — OpenCorvus Harness 实机审计与系统性架构优化（Slices AS–AV，端口 `18291`–`18295`，46/46 项 `[CLEAN]` 缺陷全量根治含 OCV2 v32 迁移与 11 图可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round13-18291-astra-real-machine-audit-and-optimization.md)
- [Harness Slices AW–AX Astra 实机深度审计与源码根因修复记录（15/15 项零冲突根治，含 1 P1 与 11 图可见 Chrome 视觉验收）](records/2026-12/2026-12-27-harness-slices-aw-ax-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十二轮 Astra 实机深度审计（Slices AS–AV，端口 18011–18024，23 项确证缺陷 / 17 项零冲突根治与 9 项可见 Chromium 视觉复核）与源码优化方案](records/2026-12/2026-12-27-round12-harness-slices-as-av-ports-18011-18024-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AS–AT，12/12 项确证缺陷全量零冲突根治含可见有头 Chrome 13 图视觉复核）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-as-at-astra-audit-and-optimization.md)
- [OpenCorvus 第二十五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 133–137）](records/2026-12/2026-12-27-round25-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 128–132）](records/2026-12/2026-12-27-round24-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度审计（Slices AK–AN，端口 17991–18004，46 项确证缺陷 / 32 项零冲突根治与 10 项可见 Chromium 视觉复核）与源码优化方案](records/2026-12/2026-12-27-round11-harness-slices-ak-an-ports-17991-18004-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AO–AP，13 项确证缺陷 / 12 项零冲突根治含 1 P1）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-ao-ap-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Provider Auth Prompts & Execute / Archived Session Error Contracts / Attachment Variant Vocabulary / Canonical SessionID Boundaries / Session Update Title Schema / Terminal Clear Focus / Provider Discovery Inventory / SideChat & Main Scroll Overflow / Empty Squad ZIP Localization / Squad Market & Mailbox Focus / Mailbox Markdown Preview，Slices AQ–AR 13 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-aq-ar-provider-session-scroll-focus-audit.md)
- [OpenCorvus Harness 深度实机审计（Panel Task Binding / ACP Protocol / Expert Squad Namespace / RSI Workspace Verifier / Trace Focus / Worktree Actions / SideChat Scroll / Rollout Focus / Git Drawers / Gateway Notes / Document Find，Slices AO–AP 15 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-ao-ap-acp-panel-rsi-workbench-audit.md)
- [Round 12 — OpenCorvus Harness 实机审计与系统性架构优化（Slices AO–AR，端口 `18281`–`18285`，39/39 项 `[CLEAN]` 缺陷全量根治与可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round12-18281-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 123–127）](records/2026-12/2026-12-27-round23-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Blank Prompt / Ledger CLI & Pin / Task Snapshot Space / Artifact-Read / Review Focus & Badge / Settings Focus & Suspense，Slices Y–Z 18 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-y-z-mission-artifacts-review-settings-audit.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度审计（Slices AG–AJ，端口 17971–17984，37 项活跃独立缺陷 / 30 项零冲突根治）与源码优化方案](records/2026-12/2026-12-27-round10-harness-slices-ag-aj-ports-17971-17984-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AG–AH，14 项确证缺陷 / 13 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-ag-ah-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Sidebar Search / Proxy 400 / Mailbox / Global Automations / Heavy Viewers & Table UX，Slices W–X 10 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-w-x-search-mailbox-automation-viewers-audit.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度审计（Slices AG–AJ，端口 18141–18145，33 项确认缺陷 / 32 项零冲突根治与 14 项实机视觉复核）源码优化方案](records/2026-12/2026-12-27-round10-harness-slices-ag-aj-ports-18141-18145-audit-and-optimization.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度测试（Slices AK–AN，端口 18271–18275，25/25 项 `[CLEAN]` 实证缺陷全量根治）与源码根因优化方案](records/2026-12/2026-12-27-round11-18271-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度测试（Slices AG–AJ，端口 18261–18265，32 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-27-round10-18261-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 118–122）](records/2026-12/2026-12-27-round22-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度审计（Slices AK–AN，端口 18151–18155，30/30 项确认缺陷全量零冲突根治与 15 项可见 Chromium 实机视觉复核）源码优化方案](records/2026-12/2026-12-27-round11-harness-slices-ak-an-ports-18151-18155-audit-and-optimization.md)
- [OpenCorvus Harness 第十二轮 Astra 实机深度审计（Slices AO–AR，端口 18161–18165，32 项确认缺陷 / 30 项零冲突根治 + 1 项并发收敛实机复核与 15/15 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round12-harness-slices-ao-ar-ports-18161-18165-audit-and-optimization.md)
- [OpenCorvus Harness 第十三轮 Astra 实机深度审计（Slices BA–BD，端口 18171–18180，29 项确认缺陷 / 28 项零冲突根治与 13/13 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round13-harness-slices-ba-bd-ports-18171-18180-audit-and-optimization.md)
- [OpenCorvus Harness 第十四轮 Astra 实机深度审计（Slices BE–BH，端口 18181–18190，22/22 项确认缺陷全量零冲突根治含 1 P1 与 15/15 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round14-harness-slices-be-bh-ports-18181-18190-audit-and-optimization.md)
- [OpenCorvus Harness 第十五轮 Astra 实机深度审计（Slices BI–BL，端口 18191–18200，22 项确认缺陷 / 19 项零冲突根治含 1 P1 与 10/10 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round15-harness-slices-bi-bl-ports-18191-18200-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计（Slices BM–BP，端口 18201–18210，25 项确认缺陷 / 23 项根因收敛含 1 P0 + 3 P1 与 16/16 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round16-harness-slices-bm-bp-ports-18201-18210-audit-and-optimization.md)
- [OpenCorvus Harness 第十七轮 Astra 实机深度审计（Slices BQ–BT，端口 18211–18220，22 项核查 / 15 项零冲突根因修复含 2 P1 与 12/12 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-27-round17-harness-slices-bq-bt-ports-18211-18220-audit-and-optimization.md)
- [OpenCorvus Harness 第十八轮 Astra 实机深度审计（Slices BU–BX，端口 18221–18230，32 项独立缺陷 / 21 项零冲突根因修复含 2 P1 与 18/18 可见 Chromium 视觉验收）源码优化方案](records/2026-12/2026-12-28-round18-harness-slices-bu-bx-ports-18221-18230-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 17931–17944，29 项独立确证缺陷 / 24 项零冲突根治）与源码优化方案](records/2026-12/2026-12-27-round9-harness-slices-ac-af-ports-17931-17944-audit-and-optimization.md)
- [Round 12 Astra 实机深度审计与源码优化方案（Slices AQ–AT + `AO-09` 补验，端口 18431–18435，39 项确认缺陷零碰撞根治 + 16/16 Overlay 与 17 图可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round12-astra-real-machine-audit-and-optimization.md)
- [Round 11 Astra 实机深度审计与源码优化方案（Slices AM–AP，端口 18421–18425，43 项确认缺陷全链路收敛与 20+ 张可见 Chromium 视觉复核）](records/2026-12/2026-12-27-round11-astra-real-machine-audit-and-optimization.md)
- [Round 10 Astra 实机深度审计与源码优化方案（Slices AI–AL，端口 18411–18415，37 项零碰撞根治与 20 项实机视觉复核）](records/2026-12/2026-12-27-round10-astra-real-machine-audit-and-optimization.md)
- [Round 9 Astra 实机深度审计与源码优化方案（Slices AE–AH + V-05/Y-13，端口 18311–18315，33 项零碰撞根治）](records/2026-12/2026-12-27-round9-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（MCP / Channels / LSP / Cursor Contracts / Workbench UI，Slices U–V 13 项确认缺陷 + 横向根治）源码优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-u-v-mcp-channel-goal-workbench-audit.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AE–AF，15 项确证项 / 14 项根因整改）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-ae-af-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度测试（Slices AC–AF，端口 18241–18245，48 项实证缺陷 / 44 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-27-round9-18241-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 18131–18135，36 项独立缺陷 / 31 项零冲突根治）与源码优化方案](records/2026-12/2026-12-27-round9-harness-slices-ac-af-ports-18131-18135-audit-and-optimization.md)
- [Round 8 Astra 实机深度审计与源码优化方案（Slices Y–AB + Round 7 已解锁项，端口 17901–17905）](records/2026-12/2026-12-27-round8-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AC–AD + 解锁 `T-01`/`P-05` 自定义斜杠命令，20 项确证缺陷 / 18.75 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-ac-ad-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（PTY / Search / Stats / Review / Permission / Terminal / RSI / Space / Mailbox，Slices S–T 13 项确认缺陷）源码根因优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-s-t-pty-search-review-permission-ui-audit.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 17911–17917，43 项确证缺陷 / 35 项零冲突根治）与源码优化交付方案](records/2026-12/2026-12-27-round8-harness-slices-y-ab-ports-17911-17917-audit-and-optimization.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 18121–18125，34 项核验项 / 25 项根治）与源码优化交付方案](records/2026-12/2026-12-27-round8-harness-slices-y-ab-ports-18121-18125-audit-and-optimization.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度测试（Slices Y–AB，端口 17951–17955，44 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-27-round8-slices-y-ab-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices S–T + P-05/P-08 解锁复核，17 项确认缺陷 / 16 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-27-harness-slices-st-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第七轮 Astra 实机深度测试（Slices U–X，41 项实证缺陷 / 40 项独立根因 / 35 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-27-round7-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Permissions / Compaction / Worktree / Artifact Space / Clean UI，Slices Q–R 16 项确认缺陷）源码根因优化与实机复验方案](records/2026-12/2026-12-27-harness-slices-q-r-runtime-worktree-ui-audit-and-optimization.md)
- [OpenCorvus 第二十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 113–117）](records/2026-12/2026-12-27-round21-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 108–112）](records/2026-12/2026-12-27-round20-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十轮全仓系统性边界权威收敛与历史债治理方案（Waves 107–111）](records/2026-12/2026-12-27-round20-systemic-boundary-authority-consolidation.md)
- [OpenCorvus 跨层系统性架构一致性审计、裁决与收敛治理方案（Round 20 · Waves 107–111）](records/2026-12/2026-12-27-round20-cross-layer-coherence-and-architecture-reconciliation.md)
- [OpenCorvus Harness 第六轮 Astra 实机深度测试（Slices Q–T，46 项实证缺陷 / 44 项独立根因 / 38 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-26-round6-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices O–P + 5 项 M–N 解锁遗留，21 项确认缺陷 / 19 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-26-harness-slices-op-astra-audit-and-optimization.md)
- [OpenCorvus 第十九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 102–107）](records/2026-12/2026-12-27-round19-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（CLI / Continuous Goal / Hooks / Workbench，Slices O–P 27 项确认缺陷）源码根因优化与实机复验方案](records/2026-12/2026-12-26-harness-slices-o-p-cli-goal-workbench-audit-and-optimization.md)
- [OpenCorvus Harness 第五轮 Astra 实机深度测试（Slices M–P，62 项新缺陷 / 50 项零冲突根治）与源码根因优化方案](records/2026-12/2026-12-26-round5-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（RSI / Memory / Mission / Workbench，Slices K–L 24 项确认缺陷）源码根因优化与实机复验方案](records/2026-12/2026-12-26-harness-rsi-memory-mission-workbench-audit-and-optimization.md)
- [OpenCorvus v0.3.12 十七轮实机审计（271 项缺陷）对账与分批根因整改方案](records/2026-12/2026-12-26-v0-3-12-harness-271-audit-reconciliation-and-remediation.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices M–N + 6 项 K–L 遗留 + M-12，29 项确认缺陷 / 24 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-26-harness-slices-m-n-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices K–L，23 项确认缺陷 / 17 项零冲突根治）源码优化与复验方案](records/2026-12/2026-12-26-harness-slices-k-l-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第四轮 Astra 实机深度测试（Slices I–L，54 项新缺陷）与源码根因优化方案](records/2026-12/2026-12-26-round4-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness Round 18 实机深度审计（Slices BQ–BT，6/6 项零碰撞根治含筛选表格追加行显露与直编/Markdown 标题下拉焦点保持/非活跃标签与弹窗延迟 LSP 悬浮抑制/产物空间全量 URL 持久化/演示文稿展开首焦与跨断点焦点保护/全屏拒绝优雅反馈及 14 图双语可见 GUI 复验）记录](records/2026-12/2026-12-28-real-machine-audit-round18-remediation.md)
- [OpenCorvus Harness Round 17 实机深度审计（Slices BM–BP，5/5 项零碰撞根治含 1 项 P1 终端启动期输入缓冲与 ConPTY 预提示符捕获/项目代理草稿隔离/CSV 整表复制/Jupyter `.ipynb` 预览及 16 图双语可见 GUI 复验）记录](records/2026-12/2026-12-28-real-machine-audit-round17-remediation.md)
- [OpenCorvus Harness Round 16 实机深度审计（Slices BI–BL，5/5 项零碰撞根治含 4 项 P2 与复验拦截 P0 启动崩溃及 14 图双语可见 GUI 复验）记录](records/2026-12/2026-12-27-real-machine-audit-round16-remediation.md)
- [OpenCorvus Harness Round 15 实机深度审计（Slices BE–BH，7/7 项新增确认缺陷全量零碰撞根治含 3 项 P2 与双语可见 GUI 7 图复验）记录](records/2026-12/2026-12-27-real-machine-audit-round15-remediation.md)
- [OpenCorvus Harness Round 14 实机深度审计（Slices BA–BD，6/6 项零碰撞活跃缺陷全量根治 + 1 项顺延 OpenAPI 契约）与双语可见 GUI 复验记录](records/2026-12/2026-12-27-real-machine-audit-round14-remediation.md)
- [OpenCorvus Harness Round 13 实机深度审计（Slices AW–AZ，6/6 项新增确认缺陷全量零碰撞根治含 1 项 P1）与双语可见 GUI 复验记录](records/2026-12/2026-12-27-real-machine-audit-round13-remediation.md)
- [OpenCorvus Harness Round 12 实机深度审计（Slices AS–AV，5 项新增发现 / 4 项零碰撞源码根治 + 1 项并行任务已覆盖）与双语可见 GUI 复验记录](records/2026-12/2026-12-27-real-machine-audit-round12-remediation.md)
- [OpenCorvus Harness Round 11 实机深度审计（Slices AO–AR，7 项新增确认缺陷全量零碰撞根治）与双语可见 GUI 复验记录](records/2026-12/2026-12-27-real-machine-audit-round11-remediation.md)
- [OpenCorvus Harness Round 10 实机深度审计（Slices AK–AN，8 项新增发现 / 7 项源码零碰撞根治 + 1 项已证上游限制）与实机复验记录](records/2026-12/2026-12-27-real-machine-audit-round10-remediation.md)
- [OpenCorvus Harness Round 9 实机深度审计（Slices AG–AJ，7 项新增发现与零碰撞根因整改）源码优化与复验方案](records/2026-12/2026-12-27-real-machine-audit-round9-remediation.md)
- [OpenCorvus Harness Round 8 实机深度审计（Slices AC–AF，8 项新增缺陷含 1 项 P1）源码根因整改与复验方案](records/2026-12/2026-12-27-real-machine-audit-round8-remediation.md)
- [OpenCorvus Harness Round 7 实机深度审计（Slices U–X，5 项新增缺陷含 1 项 P1）源码根因整改与复验方案](records/2026-12/2026-12-26-real-machine-audit-round7-remediation.md)
- [OpenCorvus Harness Round 6 实机深度审计（Slices Q–T，12 项新增缺陷）源码根因整改与复验方案](records/2026-12/2026-12-26-real-machine-audit-round6-remediation.md)
- [OpenCorvus Harness Round 5 实机深度审计（8 项新增缺陷）源码根因整改与复验方案](records/2026-12/2026-12-26-real-machine-audit-round5-remediation.md)
- [OpenCorvus Harness Round 4 实机深度审计（8 项新增缺陷）源码根因整改与复验方案](records/2026-12/2026-12-26-real-machine-audit-round4-remediation.md)
- [OpenCorvus Harness 核心执行引擎、CLI 与产物空间双切片实机审计（26 项缺陷）源码根因优化与复验方案](records/2026-12/2026-12-26-harness-execution-cli-space-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 实机深度审计（Slices I–J，41 项确认缺陷）源码根因优化与实机复验方案](records/2026-12/2026-12-26-harness-slices-i-j-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 安装版两轮实机测试（93 项缺陷）源码根因整改与实机复验方案](records/2026-12/2026-12-26-real-machine-audit-remediation.md)
- [Round 18 Systemic Coherence Audit and Consolidation Plan (`2026-12-26`)](records/2026-12/2026-12-26-round18-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 92–96）](records/2026-12/2026-12-26-round17-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 87–91）](records/2026-12/2026-12-26-round16-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 82–86）](records/2026-12/2026-12-26-round15-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 77–81）](records/2026-12/2026-12-26-round14-systemic-coherence-audit-and-consolidation.md)
- [折叠态工具行移除外挂来源串与 `SourceParts` 排版清理方案](records/2026-12/2026-12-26-hide-collapsed-tool-sources-and-clean-source-rows.md)
- [Artifact Space（产物空间）跨会话聚合展示多阶段交付方案](records/2026-12/2026-12-26-artifact-space-phased-delivery.md)
- [方向 A 配色层级重构与消息流工具状态降噪方案（黑白建筑基调 + 信号蓝活跃态）](records/2026-12/2026-12-26-color-hierarchy-and-tool-status-redesign.md)
- [将 Skills & Squads（技能与专家团）移入输入框 `+` 菜单方案](records/2026-12/2026-12-26-composer-references-in-plus-menu.md)
- [推理强度（Reasoning Effort / `variant`）全链路补齐方案](records/2026-12/2026-12-26-reasoning-effort-setting.md)
- [Windows 启动即报 `WorkspaceLocationError`（过期 `workspaceTaskID` 持久指针自愈与同项目/删除清理）根因修复方案](records/2026-12/2026-12-25-stale-workspace-task-startup-recovery.md)
- [OpenCorvus 0.3.11 正式版发布](records/2026-12/2026-12-25-release-0.3.11.md)
- [OpenCorvus 第十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 72–76）](records/2026-12/2026-12-25-round13-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 67–71）](records/2026-12/2026-12-25-round12-systemic-coherence-audit-and-consolidation.md)
- [真实浏览器免插件直连卡死根因修复（过滤式 `NativeCdpBridge`）与右侧「浏览器」面板按需显示重构方案](records/2026-12/2026-12-24-native-cdp-bridge-and-browser-panel-redesign.md)
- [OpenCorvus 0.3.10 正式版发布](records/2026-12/2026-12-24-release-0.3.10.md)
- [自定义模型上下文/输出上限配置、发现提取与输出截断修复方案](records/2026-12/2026-12-24-custom-model-limits-and-output-cap.md)
- [未声明上下文长度自定义模型的 Memory Organizer 与 HUD 运行预算回退修复方案](records/2026-12/2026-12-24-unknown-model-context-budget-fallback.md)
- [Chrome / Edge 144+ 原生免插件直连、主线 CI 失败根因修复与 OpenCorvus 0.3.9 正式版发布](records/2026-12/2026-12-24-native-remote-debugging-ci-fixes-and-release-0.3.9.md)
- [真实浏览器插件傻瓜式安装、零学习成本使用与安装路径可靠性根因修复方案](records/2026-12/2026-12-24-foolproof-browser-extension-install-and-usage.md)
- [OpenCorvus 0.3.8 正式版发布](records/2026-12/2026-12-24-release-0.3.8.md)
- [数据库升级防卡死、声明式派生自愈与用户友好恢复体系架构改造方案（Astra 分里程碑实施与验收）](records/2026-12/2026-12-24-database-upgrade-resilience-and-recovery-astra.md)
- [Windows 跨权限 PID 复用导致过期进程归属锁死（`unknown_live`）根因修复方案](records/2026-12/2026-12-24-windows-pid-reuse-system-process-liveness.md)
- [官网 Demo 全面替换为多领域真实自进化（RSI）视频演示方案](records/2026-12/2026-12-23-website-rsi-domain-demos.md)
- [OpenCorvus 自进化（RSI）二期根因修复方案：大规模吞吐、大候选审查闭环、生命周期治理与跨端一致性（Wave 2）](records/2026-12/2026-12-23-rsi-wave2-scalability-reliability-review-fixes.md)
- [OpenCorvus 自进化（RSI）可靠性、规模可扩展性与架构扩展性深度根因修复方案](records/2026-12/2026-12-23-rsi-reliability-scalability-extensibility-hardening.md)
- [OpenCorvus 0.3.7 正式发布](records/2026-12/2026-12-23-release-0.3.7.md)
- [统一左下角 Provider 发现提醒与浏览器插件安装提醒为单一卡片体系方案](records/2026-12/2026-12-23-unified-bottom-left-notice-card-system.md)
- [OpenCorvus 第三轮文献对标深度审计与根因修复方案（Wave 6：流截断终态收敛 / 重放与缓存 / MCP 校验 / 无状态隐私 / 计费一致性 + 桌面与浏览器安全加固）](records/2026-12/2026-12-23-wave6-literature-audit-remediation.md)
- [OpenCorvus 第二轮文献对标深度审计与根因修复方案（Wave 5：Schema / 缓存 / 错误语义 + 浏览器网络与沙箱 / 帧隔离 / 桌面执行安全）](records/2026-12/2026-12-23-wave5-literature-audit-remediation.md)
- [OpenCorvus 文献对标深度审计与全链路缺陷根因修复方案（Wave 4：LLM Provider / AI SDK v7 + Computer Use / Browser Use）](records/2026-12/2026-12-23-literature-audit-provider-and-cua-remediation.md)
- [OpenCorvus CUA 对齐 Codex 短板与全协议 LLM Provider（含 OpenCode `46db28b` 对齐）架构升级方案](records/2026-12/2026-12-23-cua-codex-parity-and-protocol-first-provider-architecture.md)
- [安装 OpenCorvus 后主动提示用户安装真实浏览器插件方案](records/2026-12/2026-12-23-proactive-browser-extension-install-prompt.md)
- [DeepSeek Flash（`deepseek/deepseek-flash`）工具结果多模态图片传输根因修复与 Browser / Desktop Use 端到端实测方案](records/2026-12/2026-12-23-deepseek-flash-multimodal-tool-images.md)
- [全界面冗余边线治理与右侧停靠栏（Right Dock）SOTA 功能区布局重构方案](records/2026-12/2026-12-23-borderless-ui-and-sota-right-dock.md)
- [多操作系统权限安全全链路深度审计、根因修复与全面测试方案](records/2026-12/2026-12-22-comprehensive-multi-os-permission-audit-and-deep-testing.md)
- [多操作系统存储、通知与系统隐私权限审计及根因修复方案](records/2026-12/2026-12-22-multi-os-storage-notification-and-system-permissions.md)
- [多操作系统（OS）权限配置审计与根因修复方案](records/2026-12/2026-12-22-multi-os-permission-configuration-audit-and-fixes.md)
- [对话流工具执行情况两级展开方案](records/2026-12/2026-12-22-two-level-tool-execution-disclosure.md)
- [OpenCorvus 0.3.6 正式版发布](records/2026-12/2026-12-22-release-0.3.6.md)
- [桌面端自动更新通道与 0.3.1-beta 在线升级](records/2026-12/2026-12-22-desktop-update-channels.md)

- [共享工作区剩余 191 项复核与 0.3.4 发布](records/2026-12/2026-12-21-remaining-changes-release-0.3.4.md)

- [共享工作区的 Git 索引恢复与提交保护](records/2026-12/2026-12-21-shared-git-index-recovery.md)
- [OpenCorvus 0.3.3 正式版与 Office 交付复验](records/2026-12/2026-12-21-release-0.3.3.md)
- [OpenCorvus 0.3.2 正式版发布](records/2026-12/2026-12-21-release-0.3.2.md)
- [看板尾延迟与跨轮会话内存](records/2026-12/2026-12-21-board-latency-and-session-retention.md)
- [完整产物校验、控制看板与隔离长测](records/2026-12/2026-12-21-full-verification-board-and-24h.md)
- [长任务资源、工程恢复与诊断投影治理](records/2026-12/2026-12-21-runtime-resource-retention.md)

- [OpenCorvus 第十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 60–66）](records/2026-12/2026-12-21-round11-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 52–59）](records/2026-12/2026-12-21-round10-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 46–51）](records/2026-12/2026-12-21-round9-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第八轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 40–45）](records/2026-12/2026-12-21-round8-systemic-coherence-audit-and-consolidation.md)
- [英文版 Office 场景自进化产品宣传片与英文官网主页更新方案](records/2026-12/2026-12-21-english-office-rsi-video-and-homepage.md)
- [基于用户习惯的智能体交付自动质检与拦截方案（Habit Delivery Guard）](records/2026-12/2026-12-21-habit-delivery-guard.md)
- [官网主页「首屏视频 + 真实成品案例」聚焦改版方案](records/2026-12/2026-12-20-homepage-video-hero-and-cases-redesign.md)
- [OpenCorvus 第七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 34–39）](records/2026-12/2026-12-20-round7-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus `0.3.0beta` 发布前全链路算法与前端深度审计及根因修复方案](records/2026-12/2026-12-20-v0-3-0-beta-pre-release-audit-and-fixes.md)
- [后重构二轮稳定性双臂对照实验（Post-Wave-28 / M4-3）：专家团（Expert Squad）vs 单智能体（Single Agent）执行 `TraceForge` 分布式追踪分析工程任务](records/2026-12/2026-12-20-post-wave28-traceforge-two-arm-experiment.md)
- [OpenCorvus 第六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 28–33）](records/2026-12/2026-12-20-round6-systemic-coherence-audit-and-consolidation.md)
- [大规模重构后稳定性双臂对照实验：专家团（Expert Squad）vs 单智能体（Single Agent）执行中等工程任务与全链路缺陷修复方案](records/2026-12/2026-12-20-post-refactor-two-arm-stability-experiment.md)
- [OpenCorvus 命令行界面（CLI）二轮深度缺口挖掘与全面对齐 SOTA 实施方案（Milestone 4 / Waves M4-1～M4-4）](records/2026-12/2026-12-20-sota-cli-gap-closure-m4.md)
- [本地认证与模型发现通知迁移至左下角悬浮气泡方案](records/2026-12/2026-12-20-bottom-left-discovery-bubble-notification.md)
- [OpenCorvus 第五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 22–27）](records/2026-12/2026-12-20-round5-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 16–21）](records/2026-12/2026-12-20-round4-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 11–15）](records/2026-12/2026-12-20-round3-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 6–10）](records/2026-12/2026-12-20-round2-systemic-coherence-audit-and-consolidation.md)
- [右侧停靠栏（Right Dock）设计语言统一整治与首页 Goal / Explorer 清理方案](records/2026-12/2026-12-20-right-dock-design-language-and-home-cleanup.md)
- [OpenCorvus 命令行界面（CLI）对标 SOTA 体验重构与 Astra 分里程碑实施验收方案](records/2026-12/2026-12-20-sota-cli-experience-overhaul.md)
- [RSI Gateway 生命周期加固与上下文工程优化方案（Astra 审计与实施）](records/2026-12/2026-12-20-rsi-gateway-lifecycle-context-engineering.md)
- [Server memory and resource optimization](records/2026-12/2026-12-20-server-memory-and-resource-optimization.md)
- [自进化面板极简通俗化重构与悬浮键值图标方案](records/2026-12/2026-12-20-rsi-panel-plain-minimal-redesign.md)
- [OpenCorvus 全仓系统性架构审计、裁决与分波次收敛治理方案](records/2026-12/2026-12-19-systemic-coherence-audit-and-consolidation.md)
- [右侧停靠栏文档操作体验调查与升级方案](records/2026-12/2026-12-19-right-dock-document-experience-upgrade.md)
- [OpenCorvus 自进化（RSI）产品概念宣传片方案与交付记录](records/2026-12/2026-12-19-rsi-concept-promo-video.md)
- [自进化（RSI）系统性算法审计、鲁棒性改进与全透明文档方案](records/2026-12/2026-12-19-rsi-systematic-algorithm-audit-and-docs.md)
- [自进化（RSI）专属右侧停靠栏（Right Dock）与工作场景感知动画气泡方案](records/2026-12/2026-12-19-rsi-right-dock-and-animated-bubbles.md)
- [自进化（RSI）全场景测试清单、Codex 审计修复与模拟用户 GUI 验收方案](records/2026-12/2026-12-19-rsi-comprehensive-test-checklist.md)
- [从日常工作流提炼全属性专家团（Expert Squad）的 RSI 基因组进化方案与模拟用户端到端验收](records/2026-12/2026-12-19-rsi-expert-squad-evolution.md)

- [自进化系统全链路复验与审批依赖审计](records/2026-12/2026-12-19-rsi-system-acceptance.md)
- [自进化实测的分组结果与结算记录](artifacts/2026-12-19-rsi-system-results.json)

- [自进化能否改善未见任务表现的预注册对照实验](records/2026-12/2026-12-19-rsi-learning-study.md)

- [Platform Bug #13 超长对话水合与交互性能](records/2026-12/2026-12-19-ultra-long-conversation-ui-hydration-perf.md)

- [Gateway 中枢可配置时间窗经验梳理与按需发起进化架构方案](records/2026-12/2026-12-19-rsi-gateway-window-curation.md)
- [自进化多任务置信度触发、冷却周期与防高频盲改治理方案](records/2026-12/2026-12-19-rsi-multi-occurrence-trigger-confidence.md)
- [自进化独立导航区、界面美感重构、模型智能提示与内置系统工具默认保护方案](records/2026-12/2026-12-19-rsi-nav-aesthetic-and-builtin-tool-guard.md)
- [自进化系统验收缺陷修复与复测](records/2026-12/2026-12-19-rsi-remediation.md)
- [RSI 第三阶段实施与验收](records/2026-12/2026-12-19-rsi-wave3.md)
- [RSI 第二阶段实施与验收](records/2026-12/2026-12-19-rsi-wave2.md)
- [RSI 第一阶段发布与账本实施记录](records/2026-12/2026-12-19-rsi-wave1.md)
- [OpenCorvus RSI-Native Gateway Genome 第二轮深度审计与系统优化实施规格（Codex 实施蓝图）](records/2026-12/2026-12-19-codex-rsi-v2-implementation-blueprint.md)

- [OpenCorvus RSI-Native Gateway Genome & Automatic Skill Crystallization 系统性优化与精炼提案（Codex 深度审计）](records/2026-12/2026-12-19-codex-rsi-systemic-optimization-proposal.md)

- [基于 Gateway 的全局 Git 基因组自进化（RSI-Native Harness）与自动技能沉淀架构实施方案](records/2026-12/2026-12-19-gateway-global-rsi-genome-and-skill-crystallization.md)

- [自进化系统独立验收清单与可用性报告](records/2026-12/2026-12-19-rsi-independent-acceptance.md)
- [自进化系统独立验收的脱敏运行明细](artifacts/2026-12-19-rsi-independent-results.json)

- [HUD Token 生成速率（`token/s`）精确计量、流式实时估算与全链路展示方案](records/2026-12/2026-12-19-hud-token-throughput.md)

- [个人偏好自动抽取整理、上下文占用透明归因与欢迎页个性化快速启动建议方案](records/2026-12/2026-12-18-personal-preferences-context-attribution-and-welcome-suggestions.md)

- [输入区精简模式按钮（Work / Code / Mission 回归左下角）、工作模式持久化防跳变与隐藏右下角 Queue 标识方案](records/2026-12/2026-12-18-composer-compact-modes-cache-and-hide-queue-pill.md)

- [OpenCorvus 动态专家团（`builtin/dynamic`）对标 SOTA 深度分析与完整成熟重构方案](records/2026-12/2026-12-18-dynamic-expert-squad-sota-refactor.md)

- [OpenCorvus 右侧栏（Right Dock）对标 SOTA 深度分析与完整重构方案](records/2026-12/2026-12-18-right-dock-sota-refactor.md)

- [OpenCorvus 右侧栏（Right Dock）第二阶段 SOTA 深度分析与成熟重构方案](records/2026-12/2026-12-18-right-dock-sota-phase2.md)

- [OpenCorvus 右侧栏（Right Dock）第三阶段 SOTA 深度分析与成熟重构方案](records/2026-12/2026-12-18-right-dock-sota-phase3.md)

- [OpenCorvus 右侧栏（Right Dock）第四阶段 SOTA 深度分析与成熟重构方案](records/2026-12/2026-12-18-right-dock-sota-phase4.md)

- [OpenCorvus 右侧栏（Right Dock）第五阶段 SOTA 深度分析与成熟重构方案](records/2026-12/2026-12-18-right-dock-sota-phase5.md)

- [OpenCorvus 右侧栏（Right Dock）第六阶段 SOTA 深度分析与成熟重构方案](records/2026-12/2026-12-19-right-dock-sota-phase6.md)

- [OpenCorvus 右侧栏核心组件深度能力升级与 Astra 分阶段实施验收方案](records/2026-12/2026-12-19-right-dock-deep-capabilities-astra.md)
- [OpenCorvus 真实浏览器扩展插件（一键安装 + Chrome DevTools Protocol 中继）架构设计与 Astra 分阶段验收方案](records/2026-12/2026-12-19-real-browser-extension-plugin.md)
- [Browser Use 真实浏览器体系收敛与全能力兼容性治理方案](records/2026-12/2026-12-19-browser-use-real-browser-architecture-hardening.md)

- [Right Dock Gap Closure, File Explorer Git Status Badges, and Audit Hardening](records/2026-12/2026-12-18-right-dock-gap-closure-and-explorer-git-status.md)

- [本地发现入口收敛为顶栏图标弹层与消息面板隐藏 Goal Controller 卡片方案](records/2026-12/2026-12-18-compact-discovery-trigger-and-hide-goal-controller-section.md)

- [OpenCorvus Harness 全量常见 UX Checklist 与 `openai/gpt-6.1-sol` 逐项实测排查记录](records/2026-12/2026-12-18-harness-ux-checklist-and-sol61-audit.md)

- [对话文档、网页、附件与 Artifact 统一右侧栏（Right Dock）完整打开方案](records/2026-12/2026-12-18-unified-right-dock-opener.md)

- [macOS 对话文件链接下载报错与 `Cannot find module 'koffi'` 根因修复及举一反三治理方案](records/2026-12/2026-12-18-macos-download-csp-and-koffi-realpath.md)

- [输入区三选一模式（Work / Code / Mission）、Mission 重点闪烁引导与消息原生提示禁用方案](records/2026-12/2026-12-18-composer-modes-mission-cue-and-message-tooltips.md)

- [macOS 文件树原生依赖与终端命令授权](records/2026-12/2026-12-18-macos-file-tree-and-shell-approval.md)

- [OpenCorvus 0.2.4 正式版发布](records/2026-12/2026-12-18-release-0.2.4.md)

- [下一句预测盲评数据与换位判分](artifacts/2026-12-18-composer-blind-evaluation.json)

- [Codex 的 Tab 下一句预测与 OpenCorvus 补全方案](records/2026-12/2026-12-18-codex-composer-predictions.md)

- [OpenCorvus 0.2.3beta 发布](records/2026-12/2026-12-17-release-0.2.3beta.md)

- [全生态外部 Skill、指令、命令与 MCP 资产自动扫描及受控集成方案](records/2026-12/2026-12-17-external-skill-and-asset-auto-discovery.md)

- [对标 Codex V2 的两阶段渐进式跨会话记忆与近实时接力架构方案](records/2026-12/2026-12-17-codex-progressive-cross-session-memory.md)

- [模型服务商设置页（`ProvidersPanel`）视觉层级与美感重构方案](records/2026-12/2026-12-17-providers-panel-aesthetic-refinement.md)

- [基于 OpenCorvus（`builtin/game-development` + `openai/gpt-6.3-astra`）研发原创餐厅经营养成游戏《星火食肆：万味烟火录》调研、产品需求文档（PRD）与全链路除错方案](records/2026-12/2026-12-17-ember-bistro-restaurant-sim-prd-and-opencorvus-plan.md)

- [基于 OpenCorvus（`builtin/game-development` + `openai/gpt-6.3-astra`）全自动复刻经典日式角色扮演游戏《吞食天地：诸葛孔明传》全八章工程方案](records/2026-12/2026-12-17-tenchi-wo-kurau-jrpg-full-remake.md)

- [原生内建四大高热度社区插件核心能力方案（`vision_inspect` + `archify` + `open-design` + `nuwa`）](records/2026-12/2026-12-16-builtin-flagship-community-capabilities.md)

- [第一阶段 · 安装和运行 DeepSeek Harness 社区工具](records/2026-12/2026-12-16-dsh-tool-plugins.md)

- [本地 Auth、API Key 与可用模型全生态自动扫描及无感引导方案](records/2026-12/2026-12-16-local-auth-apikey-model-auto-discovery.md)

- [OpenCorvus 兼容 DeepSeek Harness 插件的可行性调查](records/2026-12/2026-12-16-dsh-plugin-feasibility.md)

- [官网只读运行回放准备](records/2026-12/2026-12-16-website-run-replay.md)

- [OpenCorvus 0.2.1beta 发布](records/2026-12/2026-12-16-release-0.2.1beta.md)

- [超长程（>24 小时）原创游戏开发双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`（`openai/gpt-6.3-astra`）](records/2026-12/2026-12-16-ultra-long-horizon-24h-game-ab-study.md)

- [HUD 上下文组成（Context Composition）诊断组件与全链路精确归因方案](records/2026-12/2026-12-16-hud-context-composition.md)

- [第二轮核心新特性与 Web UI 深度压测除错及 `meridian-quant` 全链路续跑方案](records/2026-12/2026-12-16-round2-feature-ui-stress-and-meridian-redo.md)

- [Harness 文件观察与结果交付](records/2026-12/2026-12-15-harness-read-delivery.md)

- [Harness 观察结果与指令交付复核](records/2026-12/2026-12-15-harness-observation-and-context.md)

- [超长程（>24 小时）双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`](records/2026-12/2026-12-15-ultra-long-horizon-24h-pinn-ab-study.md)

- [官网六项案例独立复跑与对照](records/2026-12/2026-12-15-website-six-cases.md)

- [基于当前代码重做官网案例、质量对比与缺陷修复方案](records/2026-12/2026-12-14-website-cases-redo-and-comparison.md)

- [对标 SOTA Harness 的会话分支（Session Fork）架构设计与端到端实现方案](records/2026-12/2026-12-14-sota-session-fork-design-and-implementation.md)

- [Harness 二轮反直觉问题根因修复与三轮深度扫描方案](records/2026-12/2026-12-14-harness-wave2-remediation-and-wave3-audit.md)

- [Harness 反直觉逻辑根因治理、做减法重构与二轮深度扫描方案](records/2026-12/2026-12-14-harness-intuitiveness-subtraction-and-wave2-audit.md)

- [Harness 行为一致性与持续问题挖掘](records/2026-12/2026-12-14-harness-semantic-contracts.md)

- [Harness 十二项复核与目标指令一致性](records/2026-12/2026-12-15-harness-goal-guidance.md)

- [Harness P0/P1/P2 深度收敛与直觉化治理方案（单轮微压缩修复、同前缀压缩与重启连续性、会话级单调能力暴露、队列/工具清单/编辑格式化对齐、`AgentLoop` 扁平化、`task_plan`/记忆瘦身、`HarnessPort` 路由统一与 Windows 原生内核受限令牌沙箱）](records/2026-12/2026-12-14-harness-p0-p1-p2-deep-convergence.md)

- [Harness 直觉化收敛与深度减法重构方案（消除处理器内联幽灵双循环、微压缩预准入落盘收口、`HarnessPort` 实时增量流、压缩单通道系统提示装配、`ExtensionHost` 真消费与 `capability_search` 解耦/前向编辑工具选择/Windows 降级沙箱写重定向守卫）](records/2026-12/2026-12-14-harness-convergence-and-intuitiveness-overhaul.md)

- [Harness 第二十轮根因治理（`reveal-receipt` 单次测量与不可变 `WeakMap` 缓存及零分配有序性检验、`ProviderError` JSONC 快速短路与 $O(R \log R)$ 线性脱敏组装、`Process` 零拷贝 `Uint8Array` 视图与末字节直检、`SessionProcessor` 结构化失败签名 `safeStringify`、`CapabilityRules`/`Wildcard` 逆序零分配求值与通配短路及 `Truncate.cleanup` 懒加载引用扫描）与第二十一轮深度审计方案](records/2026-12/2026-12-14-harness-round20-reveal-error-process-processor-rules-wildcard-truncate-fixes.md)

- [Harness 第十九轮根因治理（`BashTool` 代理对安全截断与零重复预览字节长、`materializeMcpToolResult` 并发落盘与文本内联 `data:` URL 物化、`ApplyPatchTool` 零回读免格式化分支、`PromptComposition` 流式零拷贝消息与工具哈希、`CompactionCoverage` 流式 `canonicalWireSha256` 与未覆盖短路、`ShellOutputAccumulator` 分块队列 $O(N)$ 滞回裁剪及 `PromptAssembler` 去重过滤）与第二十轮深度审计方案](records/2026-12/2026-12-14-harness-round19-bash-mcp-patch-composition-coverage-shell-assembler-fixes.md)

- [Harness 第十八轮根因治理（`Auth` 动态路径与纳秒 `stat` 缓存、`SearchCode` 批量 stat 取消/超时与单遍脱敏、`Format.file` 布尔回执免写后回读及零分配计行、`base64`/`text-mime`/`ProviderTransform` 零分配校验与并发内联、`ToolSurfaceResolver` 消除重复授权提取与嵌套扫描、`LLM.prepare` 单次键枚举与步骤零预算复用及 `Message.fromError` 全量瞬态网络错误码与 `safeStringify`）与第十九轮深度审计方案](records/2026-12/2026-12-14-harness-round18-auth-grep-format-transform-surface-llm-message-fixes.md)

- [Harness 第十七轮根因治理（`turn-budget` 有界真 LRU 隔离 Ajv/零分配负载估算/单源系统估算、`PermissionInvocation` 规范 `attachment:` URI 与 Windows 路径归一化及 `list` 投机只读、`stream-activity` 共享单监听器中止流与 O(1) 错误码查表、`AttachmentStore` 数据库路径命名空间缓存、`AgentLoop` `safeStringify` 安全摘要错误、`SessionPromptState` 反向目录索引/零轮询 `idleWaiters` 唤醒/宿主中立定时器及 `PermissionAuthority` 实例级策略落盘记忆）与第十八轮深度审计方案](records/2026-12/2026-12-14-harness-round17-turn-budget-invocation-stream-attachment-state-authority-fixes.md)

- [Harness 第十六轮根因治理（`repair-hint` 消除原型链碰撞与大小写全量修复、`provider-tool` 真 LRU/安全序列化/零分配调试、`ToolDispatcher` 消除 `attachments` 冗余遍历与跨项目 `projectID`、`CapabilityRevealOwner` SQL 下推与单次索引、`materializeString` 单遍游标扫描、`PromptParts` 宿主中立 URL 与流式 SHA-256 指纹、`ExtensionHost` 钩子分桶索引及常驻工具 Schema 瘦身破 `-50%` 里程碑）与第十七轮深度审计方案](records/2026-12/2026-12-14-harness-round16-repair-provider-tool-dispatcher-reveal-materialization-parts-extension-fixes.md)

- [Harness 第十五轮根因治理（`Provider` 消除双次全量配置解析与跨实例泄漏、`InstructionPrompt` 单次 `readdir` 与有界 `claims`/`sessionID` 作用域、`SkillTool` 有界支持文件采样与 `Filesystem.realpath`、`DelegateAgentTool` SQL 下推子进度、`CanonicalCache` 真 LRU 与 `PromptComposition` 媒体安全指纹、跨模块原语统一及常驻提示词去重瘦身）与第十六轮深度审计方案](records/2026-12/2026-12-14-harness-round15-provider-instruction-skill-delegate-composition-cache-prompt-fixes.md)

- [Harness 第十四轮根因治理（`RunScriptTool` 周期内工具初始化缓存/去重校验/安全有界 IPC 与数字强转、`ListTool` Windows 路径分隔符与 $O(D)$ 树渲染、`SessionRuntimeContext` SQL 检查点下推、`SystemPrompt` 真 LRU 刷新与 `skills()` 瘦身、`ApplyPatchTool` Windows 路径归一及 `SessionContextDiagnostics` 零分配长度统计）与第十五轮深度审计方案](records/2026-12/2026-12-14-harness-round14-runscript-ls-runtime-context-system-patch-diagnostics-fixes.md)

- [Harness 第十三轮根因治理（`SessionSummary` 零工具水合索引快照范围、`SessionStatus` 有界真 LRU 回收与零序列化状态比较/轮次校验复用、`PermissionPolicyRules` 正则 LRU 缓存与单次规范路径解析、`WebFetch`/`WebSearch` 会话级有效配置 + `TurndownService` 复用与数字强转、`TodoStore` 分块查询、`SessionCompaction` `BigInt` 安全投影及剩余常驻工具描述瘦身）与第十四轮深度审计方案](records/2026-12/2026-12-14-harness-round13-summary-status-policy-webfetch-todo-compaction-fixes.md)

- [Harness 第十二轮根因治理（`MessageStore`/`tool-part-facts` 批量分块消除三重 N+1、`File` 项目索引真缓存与体积护栏、`ObservationMicroCompaction` SQL 下推与无整串估算、`SessionEventLog.importJsonl` 批量递增写入、`CodeIntelTool`/`LspClient` 取消信号与脱敏及核心工具 `z.coerce.number()`/Schema 瘦身）与第十三轮深度审计方案](records/2026-12/2026-12-14-harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema-fixes.md)

- [Harness 第十一轮根因治理（`ReadTool` 流式分页与流式 `FileTime` 修订哈希、`EditTool` 大文件有界 Diff 单遍计算、`Format` 扩展名倒排索引与单飞探测、`BashTool` 零重复预览扫描与零数组计行、`tool-output-authority` 有界读与并发 `stat` / `normalizeToolResult` 安全序列化、`Truncate` 快速零切分与异步预筛、`ProviderTransform.schema` `WeakMap` 缓存及 `system.txt`/高频工具参数瘦身）与第十二轮深度审计方案](records/2026-12/2026-12-14-harness-round11-read-edit-format-bash-authority-truncate-transform-fixes.md)

- [Harness 第十轮根因治理（`FileCheckpoints`/`SessionRewind` 原子锁回退与基线刷新、`BackgroundProcessRegistry` 全局上限与分块环形缓冲、`PersistentShellRegistry` 全局壳上限与迟滞截断/锁保护、`text-file` 静态扩展名集合与直扫取消、`canonicalWireSha256` 流式直算、`ApplyPatchTool` 有界 Diff 与锁内落盘及剩余内置工具瘦身）与第十一轮深度审计方案](records/2026-12/2026-12-14-harness-round10-checkpoint-shell-textfile-digest-patch-schemas-fixes.md)

- [Harness 第九轮根因治理（`FileTime` 有界真 LRU 与删除清理、`Snapshot` 有界批读/跳过二进制解码与宿主中立原子 `syncExclude`、`SubagentRuntime` 父会话上限与窗口函数 SQL 查最新消息、`context-tools` 数值强转与静态停用词、`TodoStore` 脱敏去重读、`Question` 零 JSON 映射键及 Top-6 常驻工具瘦身）与第十轮深度审计方案](records/2026-12/2026-12-14-harness-round9-filetime-snapshot-subagent-todo-question-schemas-fixes.md)

- [Harness 第八轮根因治理（`llm/api` Proxy 转发与 `fullStream` 中止、`exa-mcp` 沙箱重定向/DNS 守卫与中止区分、本地二进制附件有界读入与 `PromptInput` 去重序列化、`SkillTool` XML 转义/脱敏/有界与瘦身、`ToolPipeline` 未挂载工具错误配对与投机清理等待、`RequestBudget` 单源系统估算及搜索工具静态化瘦身）与第九轮深度审计方案](records/2026-12/2026-12-14-harness-round8-llmapi-exa-attachment-skill-pipeline-budget-fixes.md)

- [Harness 第七轮根因治理（`Sandbox` 单源重定向守卫与 `InstructionPrompt` 安全/单飞/LRU/扫描去重、`MemoryInjection` 真 LRU 单飞、`SubagentWorktree` 流式哈希与有界预览/并行 Git/脱敏/结算栅栏、`MemoryTool` 参数收口与脱敏及 `LLM`/`ProviderTransform` 边界修复）与第八轮深度审计方案](records/2026-12/2026-12-14-harness-round7-instruction-worktree-memory-llm-fixes.md)

- [Harness 第六轮根因治理（`run_script` 有界脱敏日志与宿主机 RPC 取消传播、`edit`/`apply_patch`/`code_intel` 守卫顺序与回滚、`LspManager` 冷启动单飞去重与路径归一、`Truncate` 线性尾截断、`RequestBudget`/`PromptComposition` 零克隆单遍预算与共享缓存、`SessionContextDiagnostics` 压缩基线与微压缩收据、`SessionHarnessDriver`/`SessionInboxRunner` 结算桥接收口及 `SystemPrompt` 真 LRU 缓存）与第七轮深度审计方案](records/2026-12/2026-12-14-harness-round6-runscript-edit-lsp-truncate-budget-diag-lru-fixes.md)

- [Harness 第五轮根因治理（`search_code` 原生类型过滤与去重异步 stat、`glob` 真最新优先排序、`write` 失败回滚与大文件有界 Diff、沙箱 fail-closed 与 `webfetch` 逐跳重定向 SSRF/DNS 防护、`process` 脱敏与 Schema 瘦身、微压缩零分配码点裁剪、`delegate_agent` 并行巡检收口及 `SessionWakeHub` 溢出/并发修复）与第六轮深度审计方案](records/2026-12/2026-12-14-harness-round5-search-glob-write-sandbox-pruning-delegate-wake-fixes.md)

- [Harness 第四轮根因治理（`BashTool`/`PTY` 后台解绑与有界输出缓冲、`apply_patch` 多文件失败原子回滚、Shell AST 级防误杀进程门禁、投机读取符号链接解析与分类去重、工具 Schema 再瘦身及行尾/签名去重）与第五轮深度审计方案](records/2026-12/2026-12-14-harness-round4-bash-memory-patch-rollback-ast-guard-speculative-and-schema-fixes.md)

- [Harness 第三轮根因治理（分块压缩探活与真实单消息截断、`Retry-After` 与 408/TLS 分类、持久 Shell 有界缓冲与原子建链、首轮 Token 瘦身、声明式 Hook 停机栅栏与后置语义、子代理终态守卫与批量查询）与第四轮深度审计方案](records/2026-12/2026-12-14-harness-round3-compaction-retry-shell-token-hooks-subagent-fixes.md)

- [Harness 第二轮根因治理（微压缩全量系统预算、正交推理归一化、易变尾缓存断点、插件后前缀真值、空记忆零上下文税、异步回环停机栅栏）与第三轮深度审计方案](records/2026-12/2026-12-14-harness-round2-kv-cache-budget-and-lifecycle-fixes.md)

- [Harness 逻辑一致性治理、减法收敛与第二轮深度审计方案](records/2026-12/2026-12-14-harness-logic-coherence-and-subtraction.md)

- [移除早期 2026-09 概念验证论文并将自述系统论文定位为系统介绍方案](records/2026-12/2026-12-14-retire-poc-paper-and-reframe-systems-overview.md)

- [全仓历史 Legacy 代码深度清理与做减法实施方案（Wave 2）](records/2026-12/2026-12-13-historical-legacy-subtraction-wave2.md)

- [Legacy 代码清理与架构减法实施方案（修复 `check:dead-code`、清理孤立 i18n 键、剥离 `browser-mcp-node` 遗留外壳与淘汰 `node-screenshots`）](records/2026-12/2026-12-13-legacy-code-cleanup-and-subtraction.md)

- [新一代 Browser Use 与 Computer Use 架构调查与设计方案（摆脱 Legacy MCP 自环与 45 工具上下文税，升级为 ExtensionHost 原生能力、ARIA Ref 增量快照与 Window/UIA 后台优先控制）](records/2026-12/2026-12-13-next-gen-browser-and-computer-use-architecture.md)

- [Harness 可预测性与一致性四阶段重构方案（子代理隔离与成果保全、能力授权与实时技能目录、角色提示词解耦与按能力装配、可继承运行档案与三轴策略拆解）](records/2026-12/2026-12-13-harness-predictability-and-consistency-plan.md)

- [Harness 运行时上下文真实化按优先级推进方案（重复调用提醒持久化、隐藏运行时提醒收口、观察裁剪可恢复标记、结构化输出强约束）](records/2026-12/2026-12-13-harness-runtime-context-truthfulness.md)

- [SOTA Harness 第四阶段按优先级推进方案（P1：流式只读工具提前并发派发、跨午夜/跨重启无失真日历尾增量、声明式 AgentProfile 常驻工具集 + 按模型收敛主编辑原语 + `cli-minimal` 精简基座）](records/2026-12/2026-12-13-sota-wave4-streaming-reads-profiles-calendar-overhaul.md)

- [SOTA Harness 第三阶段按优先级推进方案（P0：防误拦进展感知重复调用保护、解锁真实模型上下文窗口与 Provider 权威溢出、Windows 沙箱诚实执法披露与统一安全预设、通用系统提示词去矛盾与工具层运行时目录过滤）](records/2026-12/2026-12-13-sota-wave3-harness-ergonomics-p0-overhaul.md)

- [SOTA Harness 第二阶段按优先级递进重构方案（P0 推理思维链同轮/跨轮连续性与默认沙箱零出站网络锁死、P1 前缀缓存安全的水位线观察微压缩 + 双语法 Shell AST `execpolicy` + 子代理 Worktree 物理隔离、P2 跨文件增量 LSP 诊断与 Rollout 量化基准评分卡）](records/2026-12/2026-12-13-sota-wave2-thinking-sandbox-microcompaction-ast-worktree-lsp-eval.md)

- [SOTA Harness 深度对齐与架构收敛重构方案（全类型 KV Cache 尾折叠与技能前缀冻结、跨平台 PowerShell/POSIX 统一持久 Shell、受控可写 PTC `run_script`、沙箱带内单次提权审批、`HarnessPort` 主入口收口与 Cordis 可组合 `RuntimeProfile`）](records/2026-12/2026-12-13-sota-harness-unified-shell-ptc-escalation-protocol-overhaul.md)

- [Harness 深度正确性与前沿对齐加固方案（同前缀热缓存预算、`apply_patch` 工作区授权、持久 Shell 沙箱防漂移、子代理跨重启持久化、`permission_decision` 事件流闭环与微内核二级解耦）](records/2026-12/2026-12-13-harness-correctness-compaction-sandbox-protocol-hardening.md)

- [Harness 架构收敛与做减法深度重构方案（统一执行通道、唤醒中心、持久 Shell 单轨、权限边界与扩展宿主落真）](records/2026-12/2026-12-13-harness-convergence-and-subtraction-refactor.md)

- [SOTA Harness P0+P1 深度重构与端到端对齐方案（全 Provider KV Cache 前缀闭环、同前缀热缓存压缩、`Stop`/`PostToolUseFailure` 真实控制流、`AgentLoop.runTurnCycle` 主循环收口与热路径缓存消重）](records/2026-12/2026-12-13-sota-harness-p0-p1-overhaul.md)

- [数据库框架级重建（Clean `OCV2` 基线 DDL、旧库无损自动归档重建、轻量增量迁移引擎、声明式可重建派生索引注册表）与渐进式暴露纯名录闭环方案](records/2026-12/2026-12-13-database-baseline-rebuild-and-deferred-tool-index.md)

- [SOTA Harness 底层契约解绑与深度瘦身重构方案（砍除 `chat`/`work`/`coding` 首轮 3.7万～5.3万 Token 上下文税、Byte-0 `tools` 全步长 KV Cache 恒等、解锁 OpenAI/Azure 原生并行工具调用、跨多文件事务级 `apply_patch` 原语）](records/2026-12/2026-12-13-sota-harness-context-parallel-patch-overhaul.md)

- [SOTA Harness 四大核心架构深水区重构方案（`UnifiedExec` 持久进程态 Shell 与 PTY 终端引擎、动态表面驱动 PTC Code Mode v2、防失忆确定性台账 + 有界并行 Map-Reduce 压缩引擎、`HarnessProtocol` 双向 `Op`/`Event` 协议缝与 Cordis 级可逆 `ExtensionHost` 微内核）](records/2026-12/2026-12-13-sota-harness-deep-architecture-overhaul.md)

- [对标 SOTA Harness 深度补齐重构方案（批量多文件 `read`/`glob`、动态能力 64 槽位预算治理、沙箱网络与权限模式对齐、Shell `unset`/`trap` 状态保真及 `cli-minimal`/`ExtensionHost` 恢复闭环）](records/2026-12/2026-12-13-sota-harness-alignment-refactor.md)

- [SOTA Harness 深度对齐重构方案（全步长 KV Cache 静态前缀闭环、预准入压缩门禁、多轮/异步子代理生命周期、统一 `yield_time_ms` 终端移交、多块原子编辑与自包含 Rollout 投影）](records/2026-12/2026-12-13-sota-harness-alignment-refactoring.md)

- [项目记忆维护模型归属调查与提示横幅会话区定位修复方案](records/2026-12/2026-12-13-project-memory-banner-conversation-placement.md)

- [侧边栏每轮对话完成未读圆点提醒方案](records/2026-12/2026-12-13-work-ledger-turn-unread-dot.md)

- [接入最新 OpenCode Auth 模块、扩展多方式认证体系与自定义 API 端点可用性审计修复方案](records/2026-12/2026-12-13-opencode-auth-and-custom-endpoints.md)

- [AutomationBench 10-Case Mission 探针评测（`openai/gpt-6.2-sol`）](records/2026-12/2026-12-12-automationbench-sol62-mission-probe.md)

- [基于市场对标的官网“可验收成品交付工作台”定位重构与网页内嵌交互式 Web UI 方案](records/2026-12/2026-12-12-verified-delivery-positioning-and-embedded-webui.md)

- [工作区环境浮层与全站弹出层即时响应重构及 0.2.0beta 正式发布方案](records/2026-12/2026-12-12-popover-instant-open-and-release.md)

- [弱化 Mission / 专家团子 Agent 存在感与消除跨模式 Agent 角色头部方案](records/2026-12/2026-12-12-subagent-minimal-and-roleless-turns.md)

- [工作台高级感重构、官网高转化改版与 GitHub 品牌门面升级方案](records/2026-12/2026-12-12-premium-ui-website-github-overhaul.md)

- [0.2.0beta 完整发布与逐步测试验证方案](records/2026-12/2026-12-12-release-0.2.0beta.md)

- [可视化端到端深度审计（第二轮）与调度 / 投影 / UI 缺陷根因修复方案](records/2026-12/2026-12-12-visual-e2e-audit-round2.md)

- [全仓 UI 设计违规深度审计与根因治理方案](records/2026-12/2026-12-12-ui-design-violations-remediation.md)

- [极简扁平圆角与黑白双色主题体系重构方案](records/2026-12/2026-12-12-flat-rounded-monochrome-themes.md)

- [Harness P0+P1 深度现代化重构方案（Stream-then-Execute、模式化权限授权与默认沙箱、Prompt 装配归口、Hook 单一总线与工具面收敛）](records/2026-12/2026-12-12-harness-p0-p1-modernization.md)

- [6.2 Sol 执行循环与桌面交互实测](records/2026-12/2026-12-12-sol-loop-reliability.md)

- [可视化端到端审计与调度 / UI 缺陷根因修复方案](records/2026-12/2026-12-12-visual-e2e-audit.md)

- [Reactive压缩决定与不可变助手终态](records/2026-12/2026-12-12-reactive-compaction-terminal.md)

- [最终请求预算：准备边界与真实压缩续聊](records/2026-12/2026-12-12-compaction-summary-workspace.md)

- [最终请求预算：原图、三文件更正与完整输出恢复](artifacts/2026-12-12-compaction-summary-workspace-review.zip)

- [已覆盖输入顺序：真实大结果交付与后续未完成证据](artifacts/2026-12-12-compaction-user-chronology-review.zip)

- [已覆盖用户输入的交接顺序与多轮工具恢复](records/2026-12/2026-12-12-compaction-user-chronology.md)

- [摘要连续性：原图、首轮交付与后续未通过证据](artifacts/2026-12-12-compaction-continuity-review.zip)

- [摘要交接在主任务历史中的阶段语义](records/2026-12/2026-12-12-compaction-continuation-phase.md)

- [项目记忆快照与当前执行事实的权威边界](records/2026-12/2026-12-12-project-memory-progress-authority.md)

- [实际预算压力下剩余尾段的有效压缩与控制恢复](records/2026-12/2026-12-12-compaction-retained-tail-recovery.md)

- [摘要交接预览的 Unicode 边界与当前工具结果合同](records/2026-12/2026-12-12-compaction-unicode-boundaries.md)

- [桌面 Cookie 补丁：生产库合同与真实业务复核](artifacts/2026-12-12-desktop-cookie-security-patch-review.zip)

- [桌面 Cookie 安全补丁与依赖告警归属](records/2026-12/2026-12-12-desktop-cookie-security-patch.md)

- [对话轮次统计一致性：真实页面与业务复核](artifacts/2026-12-12-conversation-count-consistency-review.zip)

- [对话轮次统计的一致性](records/2026-12/2026-12-12-conversation-count-consistency.md)

- [交互进程跨轮与 Unicode 输出：真实任务复核](artifacts/2026-12-12-interactive-process-turns-review.zip)

- [交互进程跨轮继续与 Unicode 输出完整性](records/2026-12/2026-12-12-interactive-process-turns.md)

- [上游收敛：真实业务、页面与交付证据](artifacts/2026-12-12-upstream-convergence-review.zip)

- [对话流过程披露、焦点态、间距分组与来源行统一修复方案](records/2026-12/2026-12-12-transcript-disclosure-clarity.md)

- [共享模块迁移、Task 测试与上游同步收敛](records/2026-12/2026-12-12-upstream-convergence.md)

- [Harness 深度缺陷收敛与对标修复方案（KV Cache 前缀守卫、PreToolUse 权限排序、读写并发锁、Linux 沙箱代理桥接与编辑/待机加固）](records/2026-12/2026-12-12-harness-parity-defects-remediation.md)

- [文件读取期间的导航反馈](records/2026-12/2026-12-12-file-navigation-feedback.md)

- [环境修改来源与文档相对文件交接](records/2026-12/2026-12-11-project-change-context.md)
- [专家团任务无状态化重构方案（去除 Task 终态生命周期状态机）](records/2026-12/2026-12-11-stateless-squad-task-architecture.md)
- [文件修改汇总与单条比较的统计语义](records/2026-12/2026-12-11-change-evidence-review.md)

- [Harness 收敛重构 Step 14：统一可逆扩展容器（`ExtensionHost`）与显式 Runtime Profiles](records/2026-12/2026-12-12-harness-step14-extension-host-and-runtime-profiles.md)
- [Harness 收敛重构 Step 13：引入 Append-Only `session_event` 事件日志（版本化无损迁移 `0021`）并消除 `pollDurableWake` 轮询](records/2026-12/2026-12-12-harness-step13-session-event-log-and-event-driven-wake.md)
- [Harness 收敛重构 Step 12：收敛多 Agent 执行底座为统一 `SubagentRuntime` 原语与声明式 `AgentProfile`](records/2026-12/2026-12-12-harness-step12-subagent-runtime-and-agent-profile.md)
- [Harness 收敛重构 Step 07b-2：收敛文件编辑工具面为 `edit` + `write` 单一事实源](records/2026-12/2026-12-12-harness-step07b2-converge-file-edit-surface.md)
- [Harness 收敛重构 Step 07b-1：为 `process` 工具补齐 `action: "input"`（后台进程 `stdin` 交互与 EOF 控制）](records/2026-12/2026-12-12-harness-step07b1-process-stdin-input.md)
- [Harness 收敛重构 Step 05b-2：冻结会话期 `TaskPlan` 基线并将 `ContinuousGoal` 提升至静态 `system[0]` 前缀](records/2026-12/2026-12-12-harness-step05b2-frozen-task-plan-and-continuous-goal-prefix.md)
- [Harness 收敛重构 Step 11：拆分 `session/loop.ts` 为业务无关的 `AgentLoop` 微内核与领域适配器](records/2026-12/2026-12-11-harness-step11-agent-loop-microkernel-and-adapters.md)
- [Harness 收敛重构 Step 10：权限热路径快慢双轨化并从 `session/loop.ts` 抽离 630 行恢复重建分支](records/2026-12/2026-12-11-harness-step10-permission-fast-path-and-recovery-extraction.md)
- [Harness 收敛重构 Step 09：拆除 Capability 落盘存证快照、实施单调追加 Reveal 并抽离精简工具面解析器](records/2026-12/2026-12-11-harness-step09-live-capability-surface-and-resolver.md)
- [Harness 收敛重构 Step 06b：将 Doom-Loop 改造为“软警告可恢复 + 硬阈值熔断”两级机制](records/2026-12/2026-12-11-harness-step06b-two-tier-doom-loop-breaker.md)
- [Harness 收敛重构 Step 08：重写 Compaction 为“Host 确定性保原文 + 单步流式摘要”原语](records/2026-12/2026-12-11-harness-step08-single-step-streaming-compaction.md)
- [Harness 收敛重构 Step 05b-1：从 `continuousGoalSystem` 剥离逐轮易变用量计数，消除 Continuous Goal 提示词前缀漂移](records/2026-12/2026-12-11-harness-step05b1-stable-continuous-goal-system-prompt.md)
- [Harness 收敛重构 Step 05a：移除 90% 上下文阈值原地裁剪历史工具输出，守住 KV Cache 纯追加前缀纪律](records/2026-12/2026-12-11-harness-step05a-remove-retroactive-tool-context-pruning.md)
- [Harness 收敛重构 Step 07a：按需执行 `Snapshot` 与 `SessionSummary`，消除纯文本与只读步的 Git 热路径开销](records/2026-12/2026-12-11-harness-step07a-on-demand-snapshot-and-summary.md)
- [Harness 收敛重构 Step 06a：`Truncate.output` 无 `read` 恢复面时返回确定性头尾预览](records/2026-12/2026-12-11-harness-step06a-truncate-lossy-head-tail-preview.md)
- [Harness 收敛重构 Step 04：解锁会话权限模式动态生效并将只读 `skill`/`mission_skill` 归类为本地观察](records/2026-12/2026-12-11-harness-step04-dynamic-permission-mode-and-skill-readonly.md)
- [Harness 收敛重构 Step 03：`run_script` 收敛至跨平台低资源 QuickJS WASM 内存沙箱](records/2026-12/2026-12-11-harness-step03-run-script-quickjs-wasm-isolation.md)
- [Harness 收敛重构 Step 02：修复 `Stop` Hook 误绑、项目级 Hook 工作区信任门禁与 HTTP Hook SSRF 防护](records/2026-12/2026-12-11-harness-step02-hooks-stop-trust-and-ssrf.md)
- [Harness 收敛重构 Step 01：净化通用 System Prompt 与消除 `routineToolPrompt` 工具描述双源](records/2026-12/2026-12-11-harness-step01-prompt-and-routine-tools-hygiene.md)
- [对标 DeepSeek Harness（`dsh`）对话界面重构方案](records/2026-12/2026-12-11-dsh-conversation-ui-parity.md)

- [MCP错误事实在历史工具结果压缩中的投影](records/2026-12/2026-12-11-mcp-error-context-projection.md)

- [MCP错误状态、图片与历史压缩验收](artifacts/2026-12-11-mcp-error-context-projection-review.zip)

- [未另存工具结果的历史恢复调查](records/2026-12/2026-12-11-unsaved-tool-result-recovery.md)

- [工具结果预览的执行结果中立性](records/2026-12/2026-12-11-tool-preview-outcome-neutrality.md)

- [脚本进程失败的结构化可见原因](records/2026-12/2026-12-11-script-worker-failure-labels.md)

- [单行JSON工具大结果的历史裁剪与真实续读](records/2026-12/2026-12-11-tool-result-json-recovery.md)

- [Markdown表头原文与宽表阅读调查](records/2026-12/2026-12-11-markdown-header-identity.md)

- [工具完整原件的只读入口](records/2026-12/2026-12-11-tool-original-navigation.md)

- [Corvus Studio 精密单色工程工作台重构方案（去大面积染色与子 Agent 卡片专业化）](records/2026-12/2026-12-11-achromatic-studio-workbench-redesign.md)
- [工作区文件编辑器 HTML 实时预览、DOCX 目录真实页码与 Office 图表刻度/合并单元格/冻结列升级方案（Round 20）](records/2026-12/2026-12-11-workspace-html-preview-toc-pagenums-and-office-craft-round20.md)
- [HTML 代码产物实时预览与暗色画布/全屏修复、Office 图表高对比度标签/机构分析线/横向页面升级方案（Round 19）](records/2026-12/2026-12-11-html-artifact-preview-and-office-chart-craft-round19.md)
- [Office 目录实景预览、堆叠图表/财务建模/脚注升级、HTML 文件预览闭环与 Corvus Satin 第十八轮全站收口方案（Round 18）](records/2026-12/2026-12-11-office-toc-stacked-and-corvus-satin-round18.md)
- [Office 渲染 P0 越界修复、P1 专业能力补齐、HTML 产物实时预览与 Corvus Satin 全主题第十七轮改进方案（Round 17）](records/2026-12/2026-12-11-office-p0-render-and-corvus-satin-round17.md)
- [Office 产物引擎 P0+P1 深度视觉修复与多 Agent 面板第十六轮角落改进方案（Corvus Satin Round 16）](records/2026-12/2026-12-11-office-craft-p0-p1-and-multiagent-round16.md)
- [工具结果结构化阅读体验重构与 Skill 加载自动完全收起方案](records/2026-12/2026-12-11-tool-payload-readability-and-skill-collapse.md)
- [多 Agent 子代理失败卡、持续目标弹层、命令面板键帽、顶部菜单与全局基础控件第十五轮深度对比改进方案（Corvus Satin Round 15）](records/2026-12/2026-12-11-multiagent-corners-round15-audit.md)
- [多 Agent 专家团详情模态框、收件箱、会话内查找与内联创建表单第十四轮深度对比改进方案（Corvus Satin Round 14）](records/2026-12/2026-12-11-multiagent-corners-round14-audit.md)
- [运行态多 Agent 浮层、侧边对话、工具明细与深层弹层角落第十三轮深度对比改进方案（Corvus Satin Round 13）](records/2026-12/2026-12-11-multiagent-corners-round13-audit.md)
- [多 Agent 停靠栏、全局 HUD 遮挡、并行度滑块与技能库角落第十二轮深度对比改进方案（Corvus Satin Round 12）](records/2026-12/2026-12-11-multiagent-corners-round12-audit.md)
- [多 Agent 遥测 HUD 诊断浮层、任务错误空态、并行度菜单与权限/专家团概览第十一轮深度对比改进方案（Corvus Satin Round 11）](records/2026-12/2026-12-11-multiagent-corners-round11-audit.md)
- [全局命令面板、多 Agent 工具能力芯片、项目菜单与深层设置角落第十轮深度对比改进方案（Corvus Satin Round 10）](records/2026-12/2026-12-11-multiagent-corners-round10-audit.md)
- [多 Agent 专家能力栅格、持续目标弹层、全仓表单与次级角落第九轮深度对比改进方案（Corvus Satin Round 9）](records/2026-12/2026-12-11-multiagent-corners-round9-audit.md)
- [多 Agent 专家能力页、任务创建弹层与全仓表单材质第八轮深度对比改进方案（Corvus Satin Round 8）](records/2026-12/2026-12-11-multiagent-corners-round8-audit.md)
- [多 Agent 详情视图、任务面板与次级弹层第七轮深度对比改进方案（Corvus Satin Round 7）](records/2026-12/2026-12-11-multiagent-corners-round7-audit.md)
- [多 Agent 角落与工作台次级表面第六轮深度对比改进方案（Corvus Satin Round 6）](records/2026-12/2026-12-11-multiagent-corners-round6-audit.md)
- [多 Agent 扩展面板与全仓角落深度排查及第五轮对比改进方案（Corvus Satin Round 5）](records/2026-12/2026-12-11-multiagent-corners-round5-audit.md)
- [多 Agent 面板与各角落深度排查及第四轮对比改进方案（Corvus Satin Round 4）](records/2026-12/2026-12-11-multiagent-corners-round4-audit.md)
- [Office 产物引擎重构、网页生成质量与按需开源 Skill 体系升级及多 Agent UI 角落收尾方案](records/2026-12/2026-12-11-office-web-craft-skills-and-ui-corners.md)
- [全局悬浮 KV 缓存与运行态状态栏设计方案](records/2026-12/2026-12-10-floating-kv-status-bar.md)
- [OpenCorvus Harness UI/UX 重构方案：「Corvus Satin · 羽缎瓷感」设计系统与设计稿](records/2026-12/2026-12-10-corvus-satin-ui-redesign.md)
- [0.1.64：阅读、附件与交互事实及新版发布](records/2026-12/2026-12-10-release-0.1.64.md)

- [OpenCorvus 自述系统论文旗舰案例（GPT-6.2 Sol 双专家团：撰写 + 独立同行审稿 + Camera-Ready 修订）](records/2026-12/2026-12-08-opencorvus-self-paper-case.md)
- [0.1.63：阅读与导出增量、执行诊断及新版发布](records/2026-12/2026-12-08-release-0.1.63.md)

- [恢复顶部菜单栏常驻展开显示](records/2026-12/2026-12-08-titlebar-menubar-restore.md)
- [静默失败防护修复：循环工具调用检测、定时任务超时与跳过日志、`webfetch` 超时校验](records/2026-12/2026-12-07-quiet-failure-guards.md)
- [0.1.62：工作台交互增量、原生验收调查与新版发布](records/2026-12/2026-12-07-release-0.1.62.md)

- [OpenCorvus 桌面端与网页工作台 UI 视觉改造方案](records/2026-12/2026-12-06-overlay-ui-redesign-proposal.md)

- [0.1.61：依赖审计修复与新版发布](records/2026-12/2026-12-05-release-0.1.61.md)

- [0.1.60：完整三平台 CI 与发布](records/2026-12/2026-12-04-release-0.1.60.md)

- [0.1.59 发布](records/2026-12/2026-12-03-release-0.1.59.md)

- [真实任务控制与取消执行显示](records/2026-12/2026-12-02-task-business-handoff.md)
- [图表异步渲染失败反馈与生命周期](records/2026-12/2026-12-02-vega-render-failure-feedback.md)
- [声明数值与布尔列的稳定标量排序](records/2026-12/2026-12-02-table-declared-scalar-ordering.md)
- [独立记录表长编号与自然文本排序](records/2026-12/2026-12-02-table-string-ordering.md)
- [glob 依赖声明单源与告警核对](records/2026-12/2026-12-02-dependency-alert-reconciliation.md)
- [原件表格操作栏整合](records/2026-12/2026-12-02-delimited-table-embedded-controls.md)
- [声明字符集原件阅读能力](records/2026-12/2026-12-02-declared-charset-original-reading.md)
- [通用媒体 TSV 原件阅读与快照调查](records/2026-12/2026-12-02-generic-tsv-original-reading.md)
- [JPEG 原件图片复制能力调查](records/2026-12/2026-12-02-jpeg-image-copy.md)
- [PNG 原件读图与业务核对调查](records/2026-12/2026-12-02-image-reconciliation.md)
- [NDJSON 正文文件引用定位调查](records/2026-12/2026-12-02-ndjson-file-citations.md)
- [0.1.58 发布](records/2026-12/2026-12-02-release-0.1.58.md)
- [JSON Lines 原件阅读调查](records/2026-12/2026-12-01-json-lines-original-reading.md)
- [日志时间原件与本地显示调查](records/2026-12/2026-12-01-log-timestamp-reading.md)
- [Markdown 文档目录导航调查](records/2026-12/2026-12-01-markdown-outline-navigation.md)
- [ZIP 内图片原件阅读调查](records/2026-12/2026-12-01-zip-image-reading.md)
- [ZIP 内 PDF 原件阅读调查](records/2026-12/2026-12-01-zip-pdf-reading.md)
- [PDF 精确检索体验调查](records/2026-12/2026-12-01-pdf-exact-search.md)
- [图片阅读旋转体验调查](records/2026-12/2026-12-01-image-reading-rotation.md)
- [PDF 目录导航体验调查](records/2026-12/2026-12-01-pdf-outline-navigation.md)
- [ZIP 成员原文阅读能力调查](records/2026-12/2026-12-01-zip-member-reading.md)
- [完整对话导出与附件离线交付调查](records/2026-12/2026-12-01-conversation-export-handoff.md)
- [启动文案本地化与首轮偏好调查](records/2026-12/2026-12-01-startup-localization.md)
- [启动布局就绪与失败恢复调查](records/2026-12/2026-12-01-startup-style-readiness.md)
- [制表符表格交付阅读调查](records/2026-12/2026-12-01-tsv-delivery-reading.md)
- [大 ZIP 成员定位与阅读调查](records/2026-12/2026-12-01-zip-member-navigation.md)
- [ZIP 成员查看、完整诊断与中断续做](records/2026-12/2026-12-01-archive-resume-delivery.md)
- [长折行搜索定位调查](records/2026-12/2026-12-01-wrapped-search-location.md)
- [模型读取带标记Unicode文本调查](records/2026-12/2026-12-01-model-unicode-text-reading.md)
- [编码失败的可读说明](records/2026-12/2026-12-01-text-decoding-feedback.md)
- [文本变更工具编码完整性调查](records/2026-11/2026-11-30-unicode-tool-integrity.md)
- [UTF-16只读阅读与原件下载](records/2026-11/2026-11-30-unicode-project-reading.md)
- [日历真实交付与时间线显示时区](records/2026-11/2026-11-30-calendar-file-delivery.md)
- [逐次审阅保留汇总限制原因](records/2026-11/2026-11-30-created-file-review.md)
- [显式文件链接与SQLite账本交付](records/2026-11/2026-11-30-sqlite-ledger-delivery.md)
- [定位当前工作时只补显所需项目](records/2026-11/2026-11-30-task-outcome-navigation.md)
- [JSONL 项目文件链接的真实路由](records/2026-11/2026-11-30-jsonl-project-file-links.md)
- [代码长行的可控阅读方式](records/2026-11/2026-11-30-code-line-wrapping.md)
- [连续补丁的真实版本汇总](records/2026-11/2026-11-30-patch-review-composition.md)
- [WSL 系统 Bash 的原始程序传输](records/2026-11/2026-11-30-wsl-shell-program-source.md)
- [Windows Shell 程序参数原文传输](records/2026-11/2026-11-30-windows-shell-source-arguments.md)
- [版本冲突时保留草稿副本](records/2026-11/2026-11-30-draft-conflict-copy.md)
- [失败补丁已完成更改的审阅调查](records/2026-11/2026-11-30-partial-patch-review.md)
- [多文件补丁源版本完整性调查](records/2026-11/2026-11-30-patch-source-revision.md)
- [补丁移动目标完整性调查](records/2026-11/2026-11-30-patch-move-safety.md)
- [Code真实多文件任务与差异审阅调查](records/2026-11/2026-11-30-code-review-workflow.md)
- [PDF页边界键盘阅读调查](records/2026-11/2026-11-30-pdf-keyboard-page-boundaries.md)
- [南仓交接文档原生列表调查](records/2026-11/2026-11-30-document-native-lists.md)
- [南仓真实时间间隔图调查](records/2026-11/2026-11-30-spreadsheet-scatter-time.md)
- [多工作表PDF字体缩小调查](records/2026-11/2026-11-30-spreadsheet-pdf-scale.md)
- [南仓事件顺序原生折线图调查](records/2026-11/2026-11-30-spreadsheet-native-line-chart.md)
- [南仓退款工作簿数字格式调查](records/2026-11/2026-11-30-spreadsheet-negative-format.md)
- [结算原始金额与交互表格调查](records/2026-11/2026-11-30-settlement-table-review.md)
- [结算脚本执行与结果交付调查](records/2026-11/2026-11-30-settlement-cli-delivery.md)
- [PDF查找大小写选项](records/2026-11/2026-11-30-pdf-match-case.md)
- [Excel原生汇总图表](records/2026-11/2026-11-30-spreadsheet-native-charts.md)
- [PPTX原生讲者备注](records/2026-11/2026-11-30-presentation-native-notes.md)
- [Markdown宽表阅读密度](records/2026-11/2026-11-30-markdown-table-density.md)
- [北仓接手简报真实交付](records/2026-11/2026-11-30-handoff-presentation-delivery.md)
- [PDF内联阅读密度](records/2026-11/2026-11-30-pdf-inline-reading-density.md)
- [项目记忆提示本地化](records/2026-11/2026-11-30-project-memory-notice-localization.md)
- [Office交付现成呈现语义](records/2026-11/2026-11-30-office-delivery-presentation.md)
- [中文接手清单Office交付](records/2026-11/2026-11-30-handoff-office-checklist.md)
- [接手阅读指南](records/2026-11/2026-11-30-handoff-reading-guide.md)
- [正文附件图片呈现](records/2026-11/2026-11-30-markdown-stored-image-display.md)
- [中文SVG交接流程图](records/2026-11/2026-11-30-handoff-flow-diagram.md)
- [0.1.57 发布](records/2026-11/2026-11-30-release-0.1.57.md)

- [附件下载文件名保真](records/2026-11/2026-11-30-attachment-download-name.md)
- [北仓交接压缩包交付](records/2026-11/2026-11-30-handoff-archive-delivery.md)
- [多段转义串的行内代码呈现](records/2026-11/2026-11-30-markdown-compound-escapes.md)
- [后台命令终态回执](records/2026-11/2026-11-29-background-command-receipt.md)
- [真实结算核对任务交付](records/2026-11/2026-11-29-reconciliation-task-delivery.md)
- [差异查找状态反馈](records/2026-11/2026-11-29-diff-search-feedback.md)
- [差异作品分栏查找入口](records/2026-11/2026-11-29-diff-search-actions.md)
- [编辑器查找大小写与原文定位](records/2026-11/2026-11-29-editor-case-search.md)
- [文件定位大小写与原始路径](records/2026-11/2026-11-29-file-case-search.md)
- [本地文字搜索大小写与来源定位](records/2026-11/2026-11-29-local-case-search.md)
- [Unicode 工作搜索与归档恢复](records/2026-11/2026-11-29-archive-recovery.md)
- [Excel 汇总单元格数值格式](records/2026-11/2026-11-29-aggregate-cell-format.md)
- [Excel 原文保真：换行与首引号](records/2026-11/2026-11-29-spreadsheet-line-ending.md)
- [Office 文本字符合同调查](records/2026-11/2026-11-29-office-xml-text.md)
- [代码复制的原生剪贴板闭环](records/2026-11/2026-11-29-clipboard-native-roundtrip.md)
- [PDF 阅读的键盘交互调查](records/2026-11/2026-11-29-pdf-keyboard-reading.md)
- [附件文本的严格解码与完整字符预算](records/2026-11/2026-11-29-attachment-text-decoding.md)
- [行内分隔符的代码语义](records/2026-11/2026-11-29-markdown-separator-codes.md)
- [文本空字节完整边界](records/2026-11/2026-11-29-nul-text-boundary.md)
- [文本读取严格编码保真](records/2026-11/2026-11-29-strict-text-source-decoding.md)
- [原生金额阈值条件](records/2026-11/2026-11-29-spreadsheet-numeric-conditions.md)
- [文本长行完整续读](records/2026-11/2026-11-29-text-line-continuation.md)
- [Office检查结果完整回读](records/2026-11/2026-11-29-office-result-recovery.md)
- [原生金额最值](records/2026-11/2026-11-29-spreadsheet-extrema.md)
- [预览复核与模型筛选键盘入口](records/2026-11/2026-11-29-artifact-workspace-focus.md)
- [原生电子表格平均金额](records/2026-11/2026-11-29-spreadsheet-average.md)
- [行内转义符代码呈现](records/2026-11/2026-11-29-markdown-escape-codes.md)
- [读取项目已有电子表格](records/2026-11/2026-11-29-spreadsheet-project-read.md)
- [原生表格多行文本](records/2026-11/2026-11-29-spreadsheet-multiline-text.md)
- [原生工作簿记录计数](records/2026-11/2026-11-29-spreadsheet-record-count.md)
- [PDF阅读旋转](records/2026-11/2026-11-29-pdf-reading-rotation.md)
- [跨表原生汇总](records/2026-11/2026-11-29-cross-sheet-aggregates.md)
- [PDF密码解锁](records/2026-11/2026-11-29-pdf-password-unlock.md)
- [PDF原文语义映射](records/2026-11/2026-11-29-pdf-unicode-export.md)
- [PDF文档内查找](records/2026-11/2026-11-29-pdf-document-find.md)
- [Word显式分页](records/2026-11/2026-11-29-docx-explicit-page-breaks.md)
- [记忆标题召回](records/2026-11/2026-11-29-memory-title-recall.md)
- [记忆查询召回](records/2026-11/2026-11-29-memory-query-recall.md)
- [记忆工具摘要本地化](records/2026-11/2026-11-29-memory-tool-localization.md)
- [按类型与状态核对结算](records/2026-11/2026-11-29-multi-condition-settlement.md)
- [对话与引用附件归档](records/2026-11/2026-11-29-conversation-attachment-bundle.md)
- [归档工作簿阅读](records/2026-11/2026-11-29-archived-workbook-reading.md)
- [分类条件汇总](records/2026-11/2026-11-29-conditional-spreadsheet-totals.md)
- [原生工作簿公式](records/2026-11/2026-11-29-native-spreadsheet-formulas.md)
- [结构化搜索结果定位](records/2026-11/2026-11-29-structured-search-reveal.md)
- [结构化回复结果呈现](records/2026-11/2026-11-29-structured-result-reading.md)
- [对象字面量工具声明](records/2026-11/2026-11-29-object-literal-tool-schema.md)
- [流式过载错误与恢复](records/2026-11/2026-11-28-stream-overload-recovery.md)
- [Excel金额精度与数值类型](records/2026-11/2026-11-28-spreadsheet-number-formats.md)
- [对话搜索与附件预览体验](records/2026-11/2026-11-28-search-preview-usability.md)
- [横向图中文分类完整呈现](records/2026-11/2026-11-28-horizontal-chart-labels.md)
- [Word 交接单原生表格](records/2026-11/2026-11-28-document-tables.md)
- [工作文件完整原生错误证据](records/2026-11/2026-11-28-office-diagnostic-evidence.md)
- [演示文本排版的物理尺寸合同](records/2026-11/2026-11-28-presentation-text-geometry.md)
- [演示初始阅读播报随内容更新](records/2026-11/2026-11-28-presentation-announcement.md)
- [北仓结算演示文稿真实交付](records/2026-11/2026-11-28-north-settlement-pptx.md)
- [有限复合值的真实模型声明](records/2026-11/2026-11-28-finite-composite-domain.md)
- [PDF整页阅读与缩放](records/2026-11/2026-11-28-pdf-fit-page.md)
- [有限字面值工具声明的类型投影](records/2026-11/2026-11-28-untyped-literal-schema.md)
- [共用判别值的工具输入完整性](records/2026-11/2026-11-28-shared-discriminator-input.md)
- [通用工具空值语义与原生交接文档](records/2026-11/2026-11-28-tool-null-semantics.md)
- [嵌套工具输入与原生工作簿交付](records/2026-11/2026-11-28-nested-office-input-review.md)
- [跨工作表结算核对的真实任务](records/2026-11/2026-11-28-cross-sheet-settlement-review.md)
- [交付物数值与回复的交叉核对](records/2026-11/2026-11-28-artifact-numeric-reconciliation.md)
- [框选联动图的图例宽度](records/2026-11/2026-11-28-chart-legend-brush.md)
- [图表无障碍描述的实例语言](records/2026-11/2026-11-28-chart-accessible-language.md)
- [带时区交接看板的真实筛选与多视图](records/2026-11/2026-11-28-dashboard-time-review.md)
- [交接图表的时间语义与完整阅读](records/2026-11/2026-11-28-chart-locale-formatting.md)
- [带时区交接记录表的日期排序](records/2026-11/2026-11-28-table-date-order.md)
- [跨对话的项目记忆接续与真实交付](records/2026-11/2026-11-28-memory-session-continuity.md)
- [记忆整理失败后的租约与可重试状态](records/2026-11/2026-11-28-memory-lease-settlement.md)
- [交接文档的来源链接与授权读取](records/2026-11/2026-11-28-document-source-links.md)
- [目录引用的真实阅读与清单交付](records/2026-11/2026-11-28-folder-reference-download.md)
- [文本原件的媒体类型合同](records/2026-11/2026-11-28-text-preview-media-contract.md)
- [文本附件的真实交接阅读](records/2026-11/2026-11-28-text-attachment-reading.md)
- [代码交付的语言与原文件名](records/2026-11/2026-11-28-code-artifact-language.md)
- [销售汇总代码交付的定位与临时阅读](records/2026-11/2026-11-28-code-artifact-reading.md)
- [销售交接演示的逐页讲者备注](records/2026-11/2026-11-28-presentation-notes.md)
- [0.1.56 发布](records/2026-11/2026-11-28-release-0.1.56.md) · 增量日志与公开交付

- [从真实销售脚本生成和导出处理流程图](records/2026-11/2026-11-28-diagram-delivery.md)
- [从真实 Excel 工作簿浏览全部原始单元格](records/2026-11/2026-11-28-workbook-browser.md)
- [销售看板筛选在正文与交付预览间的连续性](records/2026-11/2026-11-28-dashboard-reading-state.md)
- [项目交付预览关闭后的键盘位置](records/2026-11/2026-11-28-delivery-preview-focus.md)
- [从交付文件浏览来源快照](records/2026-11/2026-11-27-source-snapshot-browser.md)
- [快照文件浏览与结构化交付回看](records/2026-11/2026-11-27-snapshot-resource-review.md)
- [CSV交付文件的回看与检索](records/2026-11/2026-11-27-csv-delivery-reading.md)
- [工作簿逐项复核与表格检索](records/2026-11/2026-11-27-workbook-row-review.md)
- [真实聚焦测试执行与结果回看](records/2026-11/2026-11-27-test-run-review.md)
- [笔记本输出通道的阅读核对](records/2026-11/2026-11-27-notebook-output-channel.md)
- [蜡烛图逐条读数与缺失成交量](records/2026-11/2026-11-27-candlestick-bar-details.md)
- [蜡烛图高精度数据阅读调查](records/2026-11/2026-11-27-candlestick-price-reading.md)
- [地图点几何的真实显示核对](records/2026-11/2026-11-27-map-point-geometry.md)
- [时间线短事件的键盘访问](records/2026-11/2026-11-27-timeline-event-navigation.md)
- [真实工具调用的分钟级时间线复核](records/2026-11/2026-11-27-tool-timeline-review.md)
- [销售脚本源码与真实标准流的笔记本交付](records/2026-11/2026-11-27-notebook-run-record.md)
- [订单与区域关系图的真实阅读](records/2026-11/2026-11-27-order-network-review.md)
- [从真实源文件清单阅读目录树](records/2026-11/2026-11-27-tree-source-review.md)
- [从真实对话查找来源并返回阅读上下文](records/2026-11/2026-11-27-conversation-source-search.md)
- [原始报告与来源复核稿的差异阅读](records/2026-11/2026-11-27-report-diff-review.md)
- [真实核对命令的终端记录与搜索](records/2026-11/2026-11-27-terminal-review.md)
- [多页表格数值精度与真实清单往返](records/2026-11/2026-11-27-table-precision.md)
- [作者图表配置与主题缺省的优先级](records/2026-11/2026-11-27-chart-author-style.md)
- [原生图表导出的主题底色](records/2026-11/2026-11-27-chart-export-surface.md)
- [文档来源引用返回与真实文件往返](records/2026-11/2026-11-27-file-review-roundtrip.md)
- [图表主题、重建尺寸与悬停明细](records/2026-11/2026-11-27-chart-theme-text.md)
- [原生图表框选联动与视图状态复验](records/2026-11/2026-11-27-chart-selection-review.md)
- [可筛选销售看板的真实任务与阅读复验](records/2026-11/2026-11-27-filtered-sales-dashboard.md)
- [工具失败摘要与完整诊断的可读呈现](records/2026-11/2026-11-27-tool-failure-readable-summary.md)
- [动态工具执行错误分类](records/2026-11/2026-11-27-dynamic-tool-error-classification.md)
- [可编辑销售表格的公式与导出复验](records/2026-11/2026-11-27-live-spreadsheet-values-and-export.md)
- [新工作销售核对的来源事实复验](records/2026-11/2026-11-27-sales-source-fact-review.md)
- [文件状态统一原生 Git 差异统计](records/2026-11/2026-11-27-file-status-native-diff.md)
- [演示文稿图表原生字号参数](records/2026-11/2026-11-27-presentation-chart-font-controls.md)
- [工作文件校验收据来源错误的明确类型与当前语言摘要](records/2026-11/2026-11-27-work-artifact-receipt-source-error.md)
- [图片预览下载保留原文件名](records/2026-11/2026-11-27-image-preview-download-name.md)
- [演示文稿图片说明保留真实页标题](records/2026-11/2026-11-27-presentation-image-description.md)
- [PPTX 物理字号与最终审阅图绑定](records/2026-11/2026-11-27-presentation-review-render-contract.md)
- [中文销售简报的原生 PPTX 交付](records/2026-11/2026-11-27-sales-presentation-delivery.md)
- [Word 标题与正文的分页语义](records/2026-11/2026-11-27-docx-heading-pagination.md)
- [销售经理 Word 审阅稿真实交付](records/2026-11/2026-11-27-sales-document-delivery.md)
- [销售 Excel 原文件与预览交付](records/2026-11/2026-11-27-sales-workbook-delivery.md)
- [通用工作销售分析的真实交付](records/2026-11/2026-11-27-work-sales-analysis.md)
- [历史代码变更的比较与阅读](records/2026-11/2026-11-27-historical-code-review.md)
- [后续代码修订与历史产物身份](records/2026-11/2026-11-27-followup-artifact-version-identity.md)
- [实际代码修改与产物交付](records/2026-11/2026-11-27-real-code-and-artifact-delivery.md)
- [Task 根输入的物理进程所有者恢复](records/2026-11/2026-11-27-task-ingress-process-owner-recovery.md)
- [无请求次数上限的真实任务恢复验收](records/2026-11/2026-11-27-real-task-recovery-without-request-ceiling.md)
- [真实任务控制与交付验收](records/2026-11/2026-11-26-real-task-control-and-delivery.md)
- [暂存区与工作树分离时的 Git 读取核验](records/2026-11/2026-11-25-git-index-and-worktree-read-review.md)
- [多步任务草稿的字段校验与实际保存](records/2026-11/2026-11-25-mission-draft-validation-and-save-review.md)
- [编辑、草稿下载与保存的原字节核验](records/2026-11/2026-11-25-editor-mixed-endings-and-signature-review.md)
- [同标题记忆的项目范围与原文核验](records/2026-11/2026-11-25-memory-project-search-review.md)
- [返回二进制预览时核对原文件](records/2026-11/2026-11-25-pdf-workbench-live-replacement.md)
- [暂停计划的并发编辑与显式重新保存核验](records/2026-11/2026-11-25-scheduled-concurrent-edit-review.md)
- [文件搜索键盘和批量目标的实页核验](records/2026-11/2026-11-25-explorer-keyboard-selection-and-batch-targets.md)
- [嵌套文件搜索标签使用当前规范项目路径](records/2026-11/2026-11-25-explorer-search-canonical-path-label.md)
- [文件操作确认和结果明确显示带空格的目标](records/2026-11/2026-11-25-explorer-operation-path-labels.md)
- [资源管理器区分带空格的文件名并接入同一显示名搜索](records/2026-11/2026-11-25-explorer-distinguishes-filename-spaces.md)
- [工作对话跨标签归档恢复时保留未发送草稿](records/2026-11/2026-11-25-work-draft-through-archive-restore.md)
- [审阅搜索可直接匹配界面显示的文件名](records/2026-11/2026-11-25-review-search-matches-displayed-filename.md)
- [同名搜索结果翻页时保留会话选择](records/2026-11/2026-11-25-palette-paged-same-title-selection.md)
- [全局搜索区分同名工作对话](records/2026-11/2026-11-25-palette-distinguishes-same-title-conversations.md)
- [旁聊草稿在等价项目路径和新标签中保持归属](records/2026-11/2026-11-25-side-chat-drafts-through-equivalent-directories.md)
- [右侧工作台折叠重开时保留草稿并核对磁盘](records/2026-11/2026-11-25-file-draft-through-dock-collapse.md)
- [审阅可区分带边缘空格的文件名](records/2026-11/2026-11-25-review-distinguishes-filename-spaces.md)
- [保存的会话快照提供可验证的历史比较](records/2026-11/2026-11-25-saved-session-review-proves-snapshot-comparisons.md)
- [工作对话切换后的文件审阅核验](records/2026-11/2026-11-25-review-verifies-work-conversation-scope.md)
- [聊天页头为操作反馈保留可读空间](records/2026-11/2026-11-25-chat-header-keeps-action-feedback-readable.md)
- [长标题聊天导出保留会话标识并可下载](records/2026-11/2026-11-25-conversation-download-keeps-long-title-identity.md)
- [聊天导出文件保留完整标题文本](records/2026-11/2026-11-25-conversation-export-keeps-title-segments.md)
- [主输入区关闭模型选择器时重置搜索](records/2026-11/2026-11-25-composer-clears-search-on-close.md)
- [主输入区区分同一服务商下的同名模型](records/2026-11/2026-11-25-composer-identifies-same-name-models.md)
- [折叠目录发生变更后重新展开时读取当前成员](records/2026-11/2026-11-25-explorer-reloads-changed-collapsed-folders.md)
- [首次展开目录时接纳外部新增的文件](records/2026-11/2026-11-25-explorer-refreshes-inflight-folder-expansion.md)
- [开着的旁聊面板跟进同源会话列表](records/2026-11/2026-11-25-side-chat-list-follows-source-membership.md)
- [收件箱批量选择仅包含展开项目中的消息](records/2026-11/2026-11-25-mailbox-selects-only-visible-project-messages.md)
- [定时运行历史显示每条记录的项目](records/2026-11/2026-11-25-scheduled-history-identifies-project-run-target.md)
- [资源管理器跟随受监视目录成员变化更新搜索](records/2026-11/2026-11-25-explorer-updates-search-for-watched-membership.md)
- [外部文件监视事件触发已打开编辑器核对](records/2026-11/2026-11-25-live-native-file-changes-reach-editor.md)
- [组合搜索优先显示匹配的子任务](records/2026-11/2026-11-25-mission-search-prioritizes-matching-child-tasks.md)
- [多步任务筛选保留仍存在的空项目](records/2026-11/2026-11-25-mission-filter-retains-existing-empty-project.md)
- [普通对话更新保留进行中的多步任务看板读取](records/2026-11/2026-11-25-mission-board-ignores-unrelated-conversation-updates.md)
- [默认设置下重开工作区仍可实时更新 Git 分支](records/2026-11/2026-11-25-default-git-branch-watch-after-reopen.md)
- [启用文件监视的工作区在重开已有会话后恢复 Git 实时状态](records/2026-11/2026-11-25-git-watch-starts-on-reopened-workspace.md)
- [开启文件监视后，外部写入更新已打开的 Git 状态](records/2026-11/2026-11-25-git-refreshes-after-watched-worktree-edits.md)
- [收件箱刷新失败时保留正在阅读的消息](records/2026-11/2026-11-25-mailbox-keeps-reading-after-refresh-failure.md)
- [归档列表后台刷新期间仍可阅读已接受的结果](records/2026-11/2026-11-25-archive-reading-during-background-refresh.md)
- [归档页按会话实际归档状态刷新](records/2026-11/2026-11-25-archive-reads-only-relevant-session-updates.md)
- [定时任务详情显示完整模型标识](records/2026-11/2026-11-25-scheduled-details-show-full-model-identity.md)
- [已打开的定时历史跟随实际运行回执](records/2026-11/2026-11-25-scheduled-run-updates-while-online.md)
- [定时任务重连时更新当前运行历史](records/2026-11/2026-11-25-scheduled-run-history-after-reconnect.md)
- [返回文件编辑器时核对磁盘版本](records/2026-11/2026-11-25-file-rechecks-disk-on-return.md)
- [日志导出跨设置页保留状态](records/2026-11/2026-11-25-log-export-survives-settings-navigation.md)
- [已打开的全局搜索跟进归档和恢复](records/2026-11/2026-11-25-palette-follows-archive-updates.md)
- [文件搜索跟随切换到的 Git 分支](records/2026-11/2026-11-25-explorer-search-after-branch-switch.md)
- [已打开的全局查找跟进项目改名](records/2026-11/2026-11-25-palette-refreshes-renamed-projects.md)
- [同一 Windows 项目使用一份首页草稿](records/2026-11/2026-11-25-project-launcher-draft-canonical-path.md)
- [文件保存确认后续接原来的操作](records/2026-11/2026-11-25-file-save-continues-through-editor-admission.md)
- [重命名已打开的文件时保持资源管理器焦点](records/2026-11/2026-11-25-file-rename-keeps-explorer-focus.md)
- [打开的全局查找跟进会话更名](records/2026-11/2026-11-25-palette-refreshes-renamed-conversations.md)
- [0.1.55 发布](records/2026-11/2026-11-25-release-0.1.55.md) · 增量日志与公开交付
- [环境面板跟进项目工作树更新](records/2026-11/2026-11-25-environment-worktree-project-updates.md)
- [Git 说明生成失败时保留手写正文](records/2026-11/2026-11-25-git-regeneration-retains-authored-subject.md)
- [提交成功后保留在途编辑的新说明](records/2026-11/2026-11-25-git-commit-retains-newer-message-draft.md)
- [文件保存后更新已打开的 Git 工作树状态](records/2026-11/2026-11-25-git-working-tree-state-after-file-save.md)
- [展开环境栏时复用同一项目在途元数据](records/2026-11/2026-11-25-environment-joins-pending-git-metadata.md)
- [提交和推送绑定到已确认的 Git 分支](records/2026-11/2026-11-24-git-action-confirmed-branch.md)
- [环境信息跟随同项目分支切换](records/2026-11/2026-11-24-project-git-branch-peer-refresh.md)
- [比较窗口标明磁盘快照与当前版本的差异](records/2026-11/2026-11-24-file-comparison-observes-newer-disk.md)
- [原文件恢复时结清此前的保存缺失提示](records/2026-11/2026-11-24-file-save-missing-after-original-restored.md)
- [定时计划跟进绑定会话改名](records/2026-11/2026-11-24-scheduled-conversation-title-peer-refresh.md)
- [定时计划跟进项目改名并保留真实绑定](records/2026-11/2026-11-24-scheduled-project-name-peer-refresh.md)
- [定时计划启停和定义修改同步到已打开页面](records/2026-11/2026-11-24-scheduled-definition-peer-refresh.md)
- [原路径缺失时将编辑草稿保存为项目副本](records/2026-11/2026-11-24-save-missing-file-draft-copy.md)
- [父目录改名后立即重查已打开的子文件](records/2026-11/2026-11-24-open-file-after-parent-rename.md)
- [停止确认显示工作所属的完整项目目录](records/2026-11/2026-11-24-work-ledger-stop-project-context.md)
- [归档记录变化后关闭过期的删除确认](records/2026-11/2026-11-24-archive-delete-confirmation-retirement.md)
- [从侧栏取消较早任务时沿用其项目目录](records/2026-11/2026-11-24-task-cancel-from-ledger-row.md)
- [从工作侧栏改名独立任务并保留当前工作](records/2026-11/2026-11-24-task-rename-from-ledger-row.md)
- [独立任务归档删除沿用确认的项目目录](records/2026-11/2026-11-24-archived-task-delete-project-owner.md)
- [已打开的归档列表同步其他标签的变更](records/2026-11/2026-11-24-archive-cross-tab-refresh.md)
- [项目配置跨标签刷新时保留设置草稿](records/2026-11/2026-11-24-settings-drafts-on-project-refresh.md)
- [全局输入栏同步已保存的默认配置](records/2026-11/2026-11-24-global-config-peer-notification.md)
- [实时流重连后核对当前项目配置](records/2026-11/2026-11-24-project-config-after-stream-rejoin.md)
- [项目配置保存后更新同项目的其它标签页](records/2026-11/2026-11-24-project-config-peer-notification.md)
- [在文件资源管理器工具栏直接刷新目录和搜索](records/2026-11/2026-11-24-explorer-toolbar-refresh.md)
- [启动时重新选择同一个项目后加载已保存权限模式](records/2026-11/2026-11-24-project-mode-read-on-reselect.md)
- [项目文件回到原路径时清除过期读取错误](records/2026-11/2026-11-24-file-editor-restored-path.md)
- [资源管理器及时显示另一标签页已创建的文件](records/2026-11/2026-11-24-explorer-peer-change.md)
- [项目输入模式可以保存并按项目恢复](records/2026-11/2026-11-24-project-mode-persistence.md)
- [两个标签页修改不同设置后都能恢复](records/2026-11/2026-11-24-preferences-across-tabs.md)
- [别的标签页保存后及时核对已打开的项目文件](records/2026-11/2026-11-24-open-file-live-save.md)
- [不同标签页中的对话草稿可各自恢复](records/2026-11/2026-11-24-composer-drafts-across-tabs.md)
- [离线提示在当前页面发起连接重试](records/2026-11/2026-11-24-connection-banner-retry.md)
- [重连后重新核对已打开的项目文件](records/2026-11/2026-11-24-open-file-reconnect.md)
- [分支切换后更新已打开的项目文件](records/2026-11/2026-11-24-open-file-branch-switch.md)
- [聊天草稿同名附件的预览与移除](records/2026-11/2026-11-24-composer-same-name-attachment-removal.md)
- [保存会话设置与项目执行准备](records/2026-11/2026-11-24-session-override-project-startup.md)
- [文件改名冲突后的草稿与重试](records/2026-11/2026-11-24-file-draft-after-rename-conflict.md)
- [同名定时计划的暂停、重启和恢复](records/2026-11/2026-11-24-scheduled-lifecycle-across-projects.md)
- [已配置通道按当前配置重启](records/2026-11/2026-11-24-managed-channel-runtime-restart.md)
- [通道目录与项目运行准备的权限边界](records/2026-11/2026-11-24-channel-catalog-project-startup.md)
- [项目交付包下载的读取权限](records/2026-11/2026-11-24-passive-project-archive-download.md)
- [已保存会话的配置读取与项目运行准备](records/2026-11/2026-11-24-passive-session-config-read.md)
- [专家团目录读取不应阻断草稿保存](records/2026-11/2026-11-24-passive-expert-catalog-project-bootstrap.md)
- [多步任务草稿的保存、重启与并发审阅](records/2026-11/2026-11-24-mission-draft-lifecycle-review.md)
- [浏览完整项目笔记列表](records/2026-11/2026-11-24-memory-unfiltered-navigation.md)
- [浏览无关键词的定时任务](records/2026-11/2026-11-24-scheduled-unfiltered-navigation.md)
- [浏览完整模型服务商目录](records/2026-11/2026-11-24-provider-unfiltered-navigation.md)
- [浏览完整归档及续页焦点](records/2026-11/2026-11-24-archive-unfiltered-navigation.md)
- [无关键词时浏览多步任务技能](records/2026-11/2026-11-24-mission-skill-unfiltered-navigation.md)
- [从文件标签跳转到行](records/2026-11/2026-11-24-file-tab-go-to-line.md)
- [完整版本历史的键盘浏览](records/2026-11/2026-11-24-release-history-unfiltered-navigation.md)
- [手动滚动后恢复用量区间焦点](records/2026-11/2026-11-24-usage-activity-focus-after-scroll.md)
- [用量活动图的分页焦点](records/2026-11/2026-11-24-usage-activity-page-focus.md)
- [技能分配搜索的结果内导航](records/2026-11/2026-11-24-capability-skill-result-navigation.md)
- [项目连接分配的分页焦点](records/2026-11/2026-11-24-mcp-assignment-page-focus.md)
- [项目连接列表的分页焦点](records/2026-11/2026-11-24-mcp-connection-page-focus.md)
- [已安装专家团详情的起始位置](records/2026-11/2026-11-24-installed-expert-squad-detail-start.md)
- [已安装专家团目录的分页焦点](records/2026-11/2026-11-24-installed-expert-squad-page-focus.md)
- [已安装技能搜索的结果内导航](records/2026-11/2026-11-24-installed-skill-search-navigation.md)
- [搜索结果方向键的行焦点](records/2026-11/2026-11-24-search-result-row-focus.md)
- [新建多步任务专家团结果的分页焦点](records/2026-11/2026-11-24-mission-squad-search-page-focus.md)
- [服务商搜索结果的分页焦点](records/2026-11/2026-11-24-provider-search-page-focus.md)
- [多步任务技能搜索的分页焦点](records/2026-11/2026-11-24-mission-skill-search-page-focus.md)
- [项目笔记搜索的分页焦点](records/2026-11/2026-11-24-memory-search-page-focus.md)
- [设置侧栏匹配标签的分页焦点](records/2026-11/2026-11-24-settings-search-tab-page-focus.md)
- [更新日志历史翻页跟随当前版本焦点](records/2026-11/2026-11-24-release-history-page-focus.md)
- [从定时任务列表打开详情时看到计划概要](records/2026-11/2026-11-24-scheduled-detail-starts-at-overview.md)
- [定时任务搜索结果分页随焦点浏览](records/2026-11/2026-11-24-scheduled-search-page-focus.md)
- [项目笔记搜索摘要显示原文命中片段](records/2026-11/2026-11-24-memory-search-matching-excerpts.md)
- [项目笔记按笔记分配搜索名额](records/2026-11/2026-11-24-memory-search-distinct-notes.md)
- [在多步任务搜索结果中分页浏览当前布局](records/2026-11/2026-11-24-mission-board-search-page-focus.md)
- [在归档搜索中分页浏览可见记录](records/2026-11/2026-11-24-archive-search-page-focus.md)
- [收件箱翻页时将焦点移到可见通知](records/2026-11/2026-11-24-mailbox-page-navigation-focus.md)
- [在会话标题提示中读取被截断的原标题](records/2026-11/2026-11-24-conversation-header-clipped-title-tooltip.md)
- [全局查找显示已保存会话的完整标题](records/2026-11/2026-11-24-palette-full-conversation-search-titles.md)
- [文件搜索刷新时保留已接受的选区提示和焦点](records/2026-11/2026-11-24-explorer-search-refresh-keeps-selection-context.md)
- [文件资源管理器翻页时移动实际焦点](records/2026-11/2026-11-24-file-explorer-page-focus.md)
- [对话内查找在摘要里标记实际命中](records/2026-11/2026-11-24-conversation-search-highlight-matched-phrase.md)
- [对话内查找等价输入保留当前匹配](records/2026-11/2026-11-24-conversation-search-equivalent-query-focus.md)
- [对话内查找把原消息留在可见区](records/2026-11/2026-11-24-conversation-search-measured-message-landing.md)
- [对话内查找刷新期间保留当前阅读位置](records/2026-11/2026-11-24-conversation-search-refresh-retains-current-result.md)
- [对话内查找切换控件时保留当前消息](records/2026-11/2026-11-24-conversation-search-tab-retains-current-result.md)
- [全局查找翻页保留当前结果](records/2026-11/2026-11-24-palette-continuation-retains-active-result.md)
- [全局查找显示多步任务结果的完整原标题](records/2026-11/2026-11-24-palette-full-mission-search-titles.md)
- [项目层展开后的摘要跟随键盘项目焦点](records/2026-11/2026-11-24-work-ledger-project-preview-priority.md)
- [工作侧栏项目提示在桌面视口内完整显示路径](records/2026-11/2026-11-24-work-ledger-project-tooltip-viewport.md)
- [工作侧栏的项目层展开按钮显示项目数量](records/2026-11/2026-11-24-work-ledger-project-group-count.md)
- [展开工作侧栏前显示剩余工作数](records/2026-11/2026-11-24-work-ledger-disclosure-count.md)
- [切换界面语言后保留键盘工作的预览](records/2026-11/2026-11-24-work-ledger-preview-after-menu.md)
- [工作侧栏的键盘预览随当前焦点显示](records/2026-11/2026-11-24-work-ledger-preview-input-priority.md)
- [键盘展开工作侧栏后聚焦第一条新显示的工作](records/2026-11/2026-11-24-work-ledger-expanded-row-focus.md)
- [展开收件箱消息时显示完整标题](records/2026-11/2026-11-24-mailbox-expanded-subject.md)
- [收件箱键盘浏览时保留未读状态](records/2026-11/2026-11-24-mailbox-explicit-message-disclosure.md)
- [用键盘浏览收件箱搜索结果并返回查询](records/2026-11/2026-11-24-mailbox-search-result-navigation.md)
- [从设置页面的匹配标签返回搜索](records/2026-11/2026-11-24-settings-tab-return-to-search.md)
- [从新建多步任务的专家团结果返回搜索](records/2026-11/2026-11-24-mission-squad-return-to-search.md)
- [从多步任务卡片返回看板搜索](records/2026-11/2026-11-24-mission-board-return-to-search.md)
- [从项目笔记结果返回搜索草稿](records/2026-11/2026-11-24-memory-result-return-to-search.md)
- [从服务商与多步任务技能结果返回搜索](records/2026-11/2026-11-24-catalog-results-return-to-search.md)
- [阅读定时详情时可直接返回列表](records/2026-11/2026-11-24-scheduled-detail-reading-return.md)
- [从定时任务结果返回搜索](records/2026-11/2026-11-24-scheduled-return-to-search.md)
- [从归档结果返回搜索](records/2026-11/2026-11-24-archive-return-to-search.md)
- [从版本结果返回更新日志搜索](records/2026-11/2026-11-24-release-history-return-to-search.md)
- [更新日志的搜索摘要](records/2026-11/2026-11-24-release-search-excerpts.md)
- [设置搜索的匹配结果导航](records/2026-11/2026-11-24-settings-search-match-navigation.md)
- [用量模型表的短表头与间距](records/2026-11/2026-11-24-usage-model-table-density.md)
- [用量周期比较的微小变化](records/2026-11/2026-11-24-usage-comparison-small-changes.md)
- [用量摘要的指标宽度](records/2026-11/2026-11-24-usage-summary-metric-width.md)
- [用量占比的真实端点](records/2026-11/2026-11-24-usage-share-endpoints.md)
- [年度用量热力图区间提示](records/2026-11/2026-11-24-usage-heatmap-tooltip-input-priority.md)
- [公开服务商目录展开后的连接控件顺序](records/2026-11/2026-11-24-provider-catalog-connection-tab-order.md)
- [模型服务商新增和编辑焦点交接](records/2026-11/2026-11-24-provider-form-focus-handoff.md)
- [模型服务商搜索结果键盘导航](records/2026-11/2026-11-24-provider-search-keyboard-navigation.md)
- [定时任务列表跨字段多词搜索](records/2026-11/2026-11-24-scheduled-automation-multi-term-search.md)
- [定时任务详情返回原计划行](records/2026-11/2026-11-24-scheduled-automation-detail-return-focus.md)
- [定时任务筛选结果键盘导航](records/2026-11/2026-11-24-scheduled-automation-search-keyboard.md)
- [右侧工具溢出选择及时交接键盘焦点](records/2026-11/2026-11-24-right-dock-overflow-immediate-focus.md)
- [文件标签上的 Ctrl+F 查找当前文件](records/2026-11/2026-11-24-file-workbench-tab-find.md)
- [右侧工具栏标签与关闭按钮的完整焦点环](records/2026-11/2026-11-24-right-dock-visible-focus-ring.md)
- [右侧工具溢出菜单选择后聚焦实际标签](records/2026-11/2026-11-24-right-dock-overflow-tab-focus.md)
- [文件审阅阅读说明保留列表和比较空间](records/2026-11/2026-11-24-file-review-reading-guide-space.md)
- [文件审阅窄栏保留可辨识文件名](records/2026-11/2026-11-24-file-review-distinguishable-filenames.md)
- [文件审阅列表的 Page Up 和 Page Down](records/2026-11/2026-11-24-file-review-page-navigation.md)
- [0.1.54 发布](records/2026-11/2026-11-24-release-0.1.54.md) · 增量日志与公开交付

- [文件审阅跨虚拟窗口时保持键盘焦点](records/2026-11/2026-11-24-file-review-virtual-keyboard-focus.md)
- [文件审阅的搜索结果可见且可用键盘进入](records/2026-11/2026-11-24-file-review-search-result-focus.md)
- [日志查看器的键盘阅读区](records/2026-11/2026-11-24-log-reading-viewport-keyboard-focus.md)
- [多步任务看板用方向键浏览搜索结果](records/2026-11/2026-11-23-mission-board-search-result-navigation.md)
- [文件版本比较标明行号与实际版本](records/2026-11/2026-11-23-file-comparison-version-line-labels.md)
- [PDF 阅读区域提供明确的键盘焦点](records/2026-11/2026-11-23-pdf-reading-region-keyboard-focus.md)
- [文件工具栏支持跳行快捷键](records/2026-11/2026-11-23-file-workbench-go-to-line-shortcut.md)
- [折叠日志显示请求路径和状态](records/2026-11/2026-11-23-log-http-request-summary.md)
- [按界面语言显示笔记来源](records/2026-11/2026-11-23-memory-note-source-localization.md)
- [用方向键浏览已提交的笔记搜索结果](records/2026-11/2026-11-23-memory-note-result-navigation.md)
- [连续浏览多步任务专家团匹配项](records/2026-11/2026-11-23-mission-squad-result-navigation.md)
- [连续浏览多步任务技能搜索结果](records/2026-11/2026-11-23-mission-skill-result-navigation.md)
- [连续浏览更新日志搜索结果](records/2026-11/2026-11-23-release-history-result-navigation.md)
- [归档搜索结果支持连续方向键浏览](records/2026-11/2026-11-23-archive-search-result-navigation.md)
- [同名文件结果完整显示区分目录](records/2026-11/2026-11-23-explorer-wrapped-duplicate-locations.md)
- [在资源管理器标签上使用文件查找](records/2026-11/2026-11-23-explorer-tab-find-shortcut.md)
- [从文件结果返回搜索输入框](records/2026-11/2026-11-23-explorer-result-return-to-search.md)
- [每周定时编辑保留高级规则星期](records/2026-11/2026-11-23-scheduled-weekday-from-advanced-rule.md)
- [高级定时规则接续当前日程](records/2026-11/2026-11-23-scheduled-advanced-rule-from-calendar.md)
- [从看板打开多步任务后可直接用键盘阅读](records/2026-11/2026-11-23-mission-board-open-reading-focus.md)
- [从看板返回同一草稿时保留阅读位置](records/2026-11/2026-11-23-mission-context-board-return-reading.md)
- [长草稿会话从保存请求的开头呈现](records/2026-11/2026-11-23-mission-context-initial-reading.md)
- [草稿保存回执标明多步任务名称](records/2026-11/2026-11-23-mission-draft-receipt-title.md)
- [编辑已保存的多步任务草稿时从开头开始](records/2026-11/2026-11-23-mission-draft-editor-initial-position.md)
- [菜单回车保留确认对话框并归还入口焦点](records/2026-11/2026-11-23-menu-confirmation-keyboard-handoff.md)
- [上下文菜单打开时聚焦首个可用选项](records/2026-11/2026-11-23-context-menu-initial-item-focus.md)
- [资源管理器键盘菜单同步当前操作选区](records/2026-11/2026-11-23-explorer-keyboard-context-selection.md)
- [文件比较的差异从头到尾使用同一滚动区](records/2026-11/2026-11-23-file-comparison-scroll-owner.md)
- [项目文件入口把键盘焦点交给文件搜索](records/2026-11/2026-11-23-project-files-opener-focus.md)
- [已加载全部内置专家团时结束该筛选的续页](records/2026-11/2026-11-23-expert-squad-built-in-continuation.md)
- [专家团配置操作保持键盘焦点和就地反馈](records/2026-11/2026-11-23-expert-squad-configuration-action-focus.md)
- [专家团配置说明明确安装范围](records/2026-11/2026-11-23-expert-squad-configuration-scope-copy.md)
- [已安装专家团筛选的空状态和续页动作](records/2026-11/2026-11-23-installed-expert-squad-filter-feedback.md)
- [窄桌面专家团详情标签的完整显示](records/2026-11/2026-11-23-expert-squad-detail-tabs-wrap.md)
- [设置导航让键盘焦点随标签列表滚动](records/2026-11/2026-11-23-settings-tablist-scroll-owner.md)
- [0.1.53 发布](records/2026-11/2026-11-23-release-0.1.53.md) · 增量日志、原生与官网交付

- [设置搜索接管焦点时退场导航提示](records/2026-11/2026-11-23-settings-search-dismiss-navigation-tooltip.md)
- [工作区导航提示的绘制层](records/2026-11/2026-11-23-navigation-tooltip-workspace-layer.md)
- [对话框关闭后立即交还键盘](records/2026-11/2026-11-23-dialog-close-keyboard-release.md)
- [项目 MCP 新增表单的键盘焦点](records/2026-11/2026-11-23-mcp-add-form-focus.md)
- [设置标题在狭窄桌面保留项目可读宽度](records/2026-11/2026-11-23-settings-section-header-readable-scope.md)
- [技能库搜索当前项目已安装技能](records/2026-11/2026-11-23-skill-library-installed-filter.md)
- [视图缩放保持键盘可达与可见焦点](records/2026-11/2026-11-23-view-menu-zoom-focus.md)
- [笔记列表完整呈现标题与删除目标](records/2026-11/2026-11-23-memory-note-title-identity.md)
- [跳转到行可在原输入框纠正格式](records/2026-11/2026-11-23-editor-go-to-line-validation.md)
- [输入区引用键盘游标滚入可见区域](records/2026-11/2026-11-23-composer-reference-visible-focus.md)
- [输入区切换引用时保留键盘焦点](records/2026-11/2026-11-23-composer-reference-toggle-focus.md)
- [输入区显示完整市场专家团名称](records/2026-11/2026-11-23-composer-market-squad-titles.md)
- [专家团市场推荐以当前查询的词语证据为准](records/2026-11/2026-11-23-expert-squad-market-query-evidence.md)
- [新建多步任务可用方向键聚焦匹配专家团](records/2026-11/2026-11-23-mission-squad-search-keyboard.md)
- [Shell 阅读视图显示实际输出并保留完整回执](records/2026-11/2026-11-23-shell-output-readable-receipt.md)
- [会话 Shell 保留多行命令和项目设置程序](records/2026-11/2026-11-23-session-shell-preserve-command-source.md)
- [对话内查找按摘要中可见的空白匹配短语](records/2026-11/2026-11-23-conversation-search-visible-spacing.md)
- [对话内查找使用原消息一致的作者显示](records/2026-11/2026-11-23-conversation-search-message-author.md)
- [阅读长更新日志时可直接返回版本列表](records/2026-11/2026-11-23-release-notes-return-during-reading.md)
- [单项复制在原表单中保留目的路径并重试](records/2026-11/2026-11-23-explorer-single-copy-conflict-retry.md)
- [文本比较直接标明纯换行格式变化](records/2026-11/2026-11-23-text-comparison-line-ending-changes.md)
- [在对话能力设置中搜索可用技能](records/2026-11/2026-11-23-conversation-capability-skill-search.md)
- [编辑器快捷键复用当前跳转到行输入](records/2026-11/2026-11-23-editor-go-to-line-single-prompt.md)
- [全图预览按当前窗口适应图像](records/2026-11/2026-11-23-image-preview-fit-current-viewport.md)
- [多步任务技能搜索支持方向键进入结果](records/2026-11/2026-11-23-mission-skill-search-keyboard-entry.md)
- [定时编辑器按城市和地区词查找时区](records/2026-11/2026-11-23-scheduled-time-zone-city-search.md)
- [多步任务草稿可在原编辑框审阅并发版本](records/2026-11/2026-11-23-mission-draft-conflict-review.md)
- [PDF 缩放保持正在阅读的位置](records/2026-11/2026-11-23-pdf-zoom-reading-anchor.md)
- [侧栏项目展开按钮指向各自内容](records/2026-11/2026-11-23-sidebar-project-disclosure-identity.md)
- [单项重命名和移动保留冲突输入](records/2026-11/2026-11-23-explorer-single-transfer-conflict-retry.md)
- [Markdown 源码与预览切换保留阅读位置](records/2026-11/2026-11-23-markdown-source-preview-reading-position.md)
- [日志刷新失败时保留上次读取结果](records/2026-11/2026-11-23-log-refresh-retains-last-read.md)
- [记忆设置按名称或路径查找项目](records/2026-11/2026-11-23-memory-project-picker-search.md)
- [文件审阅可组合搜索路径与修改类型](records/2026-11/2026-11-23-file-change-combined-search.md)
- [视图菜单直接说出切换去往的界面语言](records/2026-11/2026-11-23-titlebar-language-action-destination.md)
- [收件箱断线时区分不可读取与真实空结果](records/2026-11/2026-11-23-mailbox-offline-read-state.md)
- [新建文件与文件夹在同名冲突后可直接修正](records/2026-11/2026-11-23-explorer-create-name-conflict-retry.md)
- [聊天、通用工作与模型服务商设置区分同名项目](records/2026-11/2026-11-23-settings-capability-provider-project-scope.md)
- [窄桌面用量活动图保留同一时间轴](records/2026-11/2026-11-23-usage-activity-desktop-overflow.md)
- [在下载前显示不可预览文件的字节数](records/2026-11/2026-11-23-binary-download-file-size.md)
- [从归档搜索用方向键进入结果](records/2026-11/2026-11-23-archive-search-keyboard-entry.md)
- [跳转到行按提交时的文件内容定位](records/2026-11/2026-11-23-editor-go-to-line-after-reload.md)
- [文件工作台提供跳转到行入口](records/2026-11/2026-11-23-file-workbench-go-to-line.md)
- [命令面板标出当前主题和语言](records/2026-11/2026-11-23-command-palette-current-appearance.md)
- [多步任务技能列表显示用途摘要](records/2026-11/2026-11-23-mission-skill-list-description.md)
- [全图预览显示当前图片的固有宽高](records/2026-11/2026-11-23-image-preview-dimensions.md)
- [PDF 阅读器可直接输入页码导航](records/2026-11/2026-11-23-pdf-direct-page-navigation.md)
- [日志搜索显示已加载结果的精确匹配数](records/2026-11/2026-11-23-log-search-match-count.md)
- [磁盘暂不可读时仍可比较基准版和草稿](records/2026-11/2026-11-23-file-base-draft-without-disk.md)
- [在连接地址字段关联实际校验说明](records/2026-11/2026-11-23-connection-address-field-error.md)
- [文件工作台解释链接指向的章节缺失](records/2026-11/2026-11-23-markdown-missing-linked-section.md)
- [更新日志搜索可用方向键进入真实结果](records/2026-11/2026-11-23-release-history-keyboard-entry.md)
- [定时编辑器显示规则已保存的时区标识](records/2026-11/2026-11-23-scheduled-saved-time-zone-identity.md)
- [外观保存期间保留连续键盘导航](records/2026-11/2026-11-23-appearance-keyboard-focus-during-save.md)
- [收起的记忆项目选择器保留身份区别](records/2026-11/2026-11-23-memory-selected-project-identity.md)
- [在笔记结果中标明实际提交的查询](records/2026-11/2026-11-23-memory-submitted-search-query.md)
- [在搜索命中的目录内新建并保存文件](records/2026-11/2026-11-23-explorer-search-folder-create-save.md)
- [在资源管理器中搜索项目文件夹](records/2026-11/2026-11-23-explorer-search-folder-entries.md)
- [从文件查看器打开所在目录](records/2026-11/2026-11-23-file-editor-containing-folder.md)
- [资源管理器原生剪贴板复验](records/2026-11/2026-11-23-explorer-native-clipboard-recheck.md)
- [从资源管理器复制完整文件路径](records/2026-11/2026-11-23-explorer-copy-full-path.md)
- [资源管理器搜索当前项目的完整文件路径](records/2026-11/2026-11-23-explorer-search-absolute-path.md)
- [在文件草稿决定中标明确切项目位置](records/2026-11/2026-11-23-file-draft-decision-project-location.md)
- [在文件比较窗口标明确切项目位置](records/2026-11/2026-11-23-file-comparison-project-location.md)
- [在会话上下文预览待开始草稿的引用](records/2026-11/2026-11-23-mission-draft-reference-context.md)
- [已选会话工具栏显示当前对象类型](records/2026-11/2026-11-23-composer-selected-context.md)
- [在归档结果中预览已保存的多步任务请求](records/2026-11/2026-11-23-archive-mission-request-preview.md)
- [侧栏在线状态直接显示当前连接端口](records/2026-11/2026-11-23-sidebar-connected-port.md)
- [已选会话加载时显示真实等待状态](records/2026-11/2026-11-23-conversation-opening-status.md)
- [多步任务编辑保存后可直接打开草稿](records/2026-11/2026-11-22-mission-edit-save-feedback.md)
- [聊天首页标明同名项目的当前范围](records/2026-11/2026-11-22-chat-home-same-name-project.md)
- [定时任务建议显示实际预设星期与时间](records/2026-11/2026-11-22-scheduled-suggestion-time-summary.md)
- [浏览器可打开带外层双引号的目录路径](records/2026-11/2026-11-22-quoted-workspace-directory.md)
- [全局搜索为通用设置保留一个入口](records/2026-11/2026-11-22-palette-general-settings-command.md)
- [在文件查看器保留可读的完整位置](records/2026-11/2026-11-22-file-editor-readable-location.md)
- [在资源管理器搜索中区分同名文件](records/2026-11/2026-11-22-explorer-same-name-search.md)
- [用量活动时间提示保留必要日期与偏移](records/2026-11/2026-11-22-usage-interval-time-details.md)
- [设置搜索标明保留的当前页](records/2026-11/2026-11-22-settings-search-retained-page.md)
- [0.1.52 发布](records/2026-11/2026-11-22-release-0.1.52.md) · 准入修复与公开交付
- [在记忆页选择前区分同名项目](records/2026-11/2026-11-19-memory-picker-same-name-projects.md)
- [项目记忆初始状态的正文与元数据](records/2026-11/2026-11-19-project-memory-initial-state.md)
- [定时任务清除筛选后回到搜索框](records/2026-11/2026-11-19-scheduled-clear-filters-focus.md)
- [在工作侧栏提示中区分同名多步任务草稿](records/2026-11/2026-11-19-work-ledger-sidebar-draft-preview.md)
- [归档工作显示只读目标说明](records/2026-11/2026-11-19-archived-continuous-goal-guide.md)
- [按草稿请求查找多步任务](records/2026-11/2026-11-19-work-ledger-draft-request-search.md)
- [侧栏时间提示区分创建和开始](records/2026-11/2026-11-19-work-ledger-tooltip-time-meaning.md)
- [在全局搜索中预览多步任务草稿请求](records/2026-11/2026-11-19-palette-mission-draft-request.md)
- [取消后从搜索范围外移除专家团](records/2026-11/2026-11-19-mission-squad-retained-result.md)
- [新建多步任务显示已选专家团名称](records/2026-11/2026-11-19-mission-squad-selection-names.md)
- [首份多步任务草稿保存后的焦点](records/2026-11/2026-11-19-mission-first-draft-focus.md)
- [设置页空白区域保留 Esc 返回](records/2026-11/2026-11-19-settings-background-escape.md)
- [资源管理器中的查找快捷键聚焦文件搜索](records/2026-11/2026-11-19-explorer-find-shortcut-scope.md)
- [文件栏在窄宽度下优先显示文件名](records/2026-11/2026-11-19-file-header-readable-title.md)
- [资源管理器展开时保持内容排版宽度](records/2026-11/2026-11-19-explorer-opening-readable-width.md)
- [文件正则查找使用真实文档边界](records/2026-11/2026-11-19-editor-regex-document-boundaries.md)
- [文件查找反馈已完成的无匹配结果](records/2026-11/2026-11-19-editor-search-no-matches.md)
- [文件查找提示无效的正则表达式](records/2026-11/2026-11-19-editor-invalid-search-pattern.md)
- [文件草稿确认保留原路径](records/2026-11/2026-11-19-stable-file-draft-confirmation.md)
- [从 Markdown 文件链接返回阅读位置](records/2026-11/2026-11-19-markdown-return-to-document.md)
- [Markdown 显式相对文件链接](records/2026-11/2026-11-19-markdown-explicit-local-files.md)
- [Markdown 跨文档标题链接](records/2026-11/2026-11-19-markdown-cross-file-headings.md)
- [Markdown 相对资源路径保留原样百分号](records/2026-11/2026-11-19-markdown-literal-percent-paths.md)
- [代理前缀下的网页实时事件](records/2026-11/2026-11-19-prefixed-stream-target.md)
- [网页按实际发布位置选择默认服务](records/2026-11/2026-11-19-mounted-ui-server-default.md)
- [同一服务地址保留当前工作区](records/2026-11/2026-11-19-equivalent-connection-endpoint.md)
- [连接设置支持从输入框提交](records/2026-11/2026-11-19-connection-keyboard-submit.md)
- [网络监听参数以命令解析结果决定优先级](records/2026-11/2026-11-19-cli-network-option-precedence.md)
- [从真实监听器发布规范服务来源](records/2026-11/2026-11-19-bound-listener-origin.md)
- [SDK 按逻辑路由绑定项目目录](records/2026-11/2026-11-19-sdk-logical-route-directory.md)
- [附件来源地址指向真实规范原件](records/2026-11/2026-11-19-attachment-source-uri.md)
- [附件媒体声明与模型模态一致](records/2026-11/2026-11-19-attachment-media-modality.md)
- [附件文本按原件声明解码](records/2026-11/2026-11-19-attachment-declared-text-encoding.md)
- [编辑器恢复真实主助手身份](records/2026-11/2026-11-19-acp-persisted-primary-availability.md)
- [按发布媒体选择完整图片显示](records/2026-11/2026-11-19-attachment-image-display.md)
- [原件响应遵循已发布媒体](records/2026-11/2026-11-19-attachment-response-media.md)
- [已发布原件的媒体身份保持不变](records/2026-11/2026-11-19-attachment-published-media-identity.md)
- [附件预览使用明确的媒体声明](records/2026-11/2026-11-19-file-part-declared-media-type.md)
- [编辑器零字节资源与历史原件回放](records/2026-11/2026-11-19-acp-zero-byte-resources.md)
- [附件上传的公开 SDK 接收原始文件请求体](records/2026-11/2026-11-19-attachment-upload-sdk-body.md)
- [编辑器嵌入资源接受可选媒体类型](records/2026-11/2026-11-19-acp-embedded-resource-optional-mime.md)
- [图片缩放按实际图像位置保留查看锚点](records/2026-11/2026-11-19-image-preview-zoom-anchor.md)
- [编辑器资源链接保留声明的媒体类型](records/2026-11/2026-11-19-acp-linked-resource-media-type.md)
- [编辑器加载使用会话模型作用域](records/2026-11/2026-11-19-acp-session-model-scope.md)
- [编辑器历史使用持久会话分页](records/2026-11/2026-11-13-acp-session-history-pagination.md)
- [编辑器附件保留原文件名](records/2026-11/2026-11-13-acp-file-uri-display-name.md)
- [编辑器协议用持久身份区分内容分段](records/2026-11/2026-11-13-acp-content-message-identity.md)
- [目录成员实际变化后刷新当前文件搜索](records/2026-11/2026-11-13-explorer-search-observed-directory-change.md)
- [资源管理器按当前规范化查询读取](records/2026-11/2026-11-13-explorer-search-stable-query-source.md)
- [在资源管理器中恢复历史目录读取](records/2026-11/2026-11-12-explorer-history-folder-retry.md)
- [让成员会话使用现有历史附件操作](records/2026-11/2026-11-12-member-conversation-attachment-actions.md)
- [会话切换时用同一活动记录驱动子会话行](records/2026-11/2026-11-12-subagent-selection-row-ownership.md)
- [在会话中标示本地文件捕获上下文](records/2026-11/2026-11-12-materialized-file-context.md)
- [从历史文件夹引用打开项目资源管理器](records/2026-11/2026-11-12-history-folder-references.md)
- [历史消息中的本地文本文件引用可阅读](records/2026-11/2026-11-12-history-local-file-reference.md)
- [注册命令模板保留文本与主机操作的权限边界](records/2026-11/2026-11-12-command-template-content-authority.md)
- [编辑器斜杠命令保留参数内部空白](records/2026-11/2026-11-12-acp-command-argument-whitespace.md)
- [全图预览的键盘操作菜单](records/2026-11/2026-11-12-image-preview-actions-menu.md)
- [全图预览保留原图的四角和尺寸](records/2026-11/2026-11-12-image-preview-full-frame.md)
- [命令行执行已注册命令时保留文件](records/2026-11/2026-11-12-cli-command-attachments.md)
- [编辑器斜杠命令保留随请求提交的上下文](records/2026-11/2026-11-12-acp-command-context.md)
- [编辑器斜杠命令选择时提示参数](records/2026-11/2026-11-12-acp-slash-input.md)
- [远端命令按声明接收实际参数](records/2026-11/2026-11-12-mcp-command-arguments.md)
- [同一连接配置只推进一次凭据代际](records/2026-11/2026-11-12-mcp-credential-runtime-settlement.md)
- [0.1.51 发布](records/2026-11/2026-11-12-release-0.1.51.md) · 版本准入与公开交付
- [编辑器按声明接入远端连接传输](records/2026-11/2026-11-12-acp-remote-mcp-transport.md)
- [编辑器会话广播已接入连接的命令](records/2026-11/2026-11-12-acp-attached-command-announcement.md)
- [命令目录与模板使用同一当前定义](records/2026-11/2026-11-12-current-command-projection.md)
- [连接操作等待当前配置代际结算](records/2026-11/2026-11-12-mcp-peer-runtime-admission.md)
- [配置写入以真实展开后的候选结算](records/2026-11/2026-11-12-config-write-expanded-projection.md)
- [新增 MCP 连接保留原始名称](records/2026-11/2026-11-12-mcp-add-exact-name.md)
- [项目禁用连接时保留专家团和技能设置](records/2026-11/2026-11-12-squad-catalog-disabled-mcp.md)
- [连接操作通过请求体传递原始名称](records/2026-11/2026-11-12-mcp-exact-operation-routes.md)
- [执行目录和授权保留项目连接原始名称](records/2026-11/2026-11-12-mcp-runtime-exact-project-reference.md)
- [连接分配校验请求中的原始名称](records/2026-11/2026-11-12-mcp-assignment-name-validation.md)
- [MCP 连接行提供桌面授权入口](records/2026-11/2026-11-12-mcp-desktop-authorization-entry.md)
- [MCP 授权必须绑定项目中的确切连接名称](records/2026-11/2026-11-12-mcp-oauth-exact-connection-name.md)
- [批量删除 MCP 回执核对已确认的精确目标](records/2026-11/2026-11-12-mcp-delete-exact-acknowledgment.md)
- [新增 MCP 回执必须包含所提交服务的有效状态](records/2026-11/2026-11-12-mcp-add-exact-acknowledgment.md)
- [MCP 操作按收到的回执描述状态核对](records/2026-11/2026-11-12-mcp-mutation-reply-description.md)
- [项目发现尊重内置 MCP 的执行所有权](records/2026-11/2026-11-12-mcp-execution-owned-project-discovery.md)
- [手动断开和配置禁用的 MCP 状态](records/2026-11/2026-11-12-mcp-manual-disconnect-status.md)
- [默认启用 OAuth 的公共远程 MCP 连接](records/2026-11/2026-11-12-mcp-public-remote-default-oauth.md)
- [新增 MCP 表单用当前语言指出需要修正的字段](records/2026-11/2026-11-12-mcp-add-field-validation.md)
- [新增 MCP 回执中断后保留草稿和当前项目观察结果](records/2026-11/2026-11-12-mcp-add-interrupted-receipt.md)
- [批量删除 MCP 回执中断后读取原项目状态](records/2026-11/2026-11-12-mcp-bulk-delete-interrupted-receipt.md)
- [批量删除 MCP 连接按精确项目与名称确认](records/2026-11/2026-11-12-mcp-bulk-delete-exact-targets.md)
- [新增 MCP 连接保留提交期间的草稿](records/2026-11/2026-11-12-mcp-add-draft-ownership.md)
- [MCP 连接回执中断后核对原项目状态](records/2026-11/2026-11-12-mcp-connection-status-after-interrupted-receipt.md)
- [用量刷新保留已确认报表并可取消](records/2026-11/2026-11-12-usage-refresh-confirmed-report.md)
- [对话快照读取期限和重试诊断](records/2026-11/2026-11-12-conversation-snapshot-read-deadline.md)
- [命令面板等价输入的结果和键盘选项](records/2026-11/2026-11-12-command-palette-equivalent-input-focus.md)
- [归档搜索请求合并与结果计数](records/2026-11/2026-11-12-archive-search-request-coalescing.md)
- [归档永久删除的目标确认与回执恢复](records/2026-11/2026-11-12-archive-permanent-delete-receipt.md)
- [定时规则摘要与精确下次运行](records/2026-11/2026-11-12-scheduled-recurrence-readable-details.md)
- [定时任务绑定会话的可见身份](records/2026-11/2026-11-12-scheduled-conversation-target-identity.md)
- [同名定时任务的项目辨认与确认](records/2026-11/2026-11-12-scheduled-project-target-identity.md)
- [定时任务删除回执与确认交互](records/2026-11/2026-11-12-automation-delete-receipt.md)
- [定时任务编辑回执中断后的原版本确认](records/2026-11/2026-11-12-automation-edit-receipt.md)
- [新建定时任务回执中断后的原定义确认](records/2026-11/2026-11-12-automation-create-receipt.md)
- [定时任务状态冲突后就地检查当前版本](records/2026-11/2026-11-12-automation-status-revision-conflict.md)
- [定时任务暂停和恢复的回执确认](records/2026-11/2026-11-12-automation-status-receipt.md)
- [独立任务归档前说明取消执行](records/2026-11/2026-11-12-task-archive-cancellation-label.md)
- [主动归档回执中断后的状态确认](records/2026-11/2026-11-12-active-archive-receipt.md)
- [多步任务草稿编辑的中断回执确认](records/2026-11/2026-11-12-mission-draft-edit-receipt.md)
- [选中记录重试等待与重复触发](records/2026-11/2026-11-12-work-ledger-selection-read-retry-progress.md)
- [精确读取中断时保留已读内容和重试入口](records/2026-11/2026-11-12-work-ledger-selection-reading-recovery.md)
- [工作台按会话身份刷新选中记录](records/2026-11/2026-11-12-work-ledger-selection-invalidation.md)
- [归档恢复回执中断后的状态确认](records/2026-11/2026-11-12-archive-restore-receipt.md)
- [归档阅读和恢复准确标明多步任务](records/2026-11/2026-11-12-mission-archive-reading-wording.md)
- [从保存确认直接打开确切的多步任务草稿](records/2026-11/2026-11-12-mission-draft-receipt-open.md)
- [草稿文本附件按内容调整阅读高度](records/2026-11/2026-11-12-draft-attachment-reading-height.md)
- [文本附件预览和原件下载共用一次读取](records/2026-11/2026-11-12-text-attachment-shared-read.md)
- [新建多步任务在专家团搜索旁显示安装结果](records/2026-11/2026-11-12-mission-market-install-feedback-placement.md)
- [市场安装回执中断后核对项目安装](records/2026-11/2026-11-12-expert-squad-market-install-receipt.md)
- [输入区市场安装完成后从原搜索继续](records/2026-11/2026-11-12-composer-market-install-trigger-focus.md)
- [专家团市场推荐可原位重试查询](records/2026-11/2026-11-12-expert-squad-market-query-retry.md)
- [新建多步任务只从已确认的搜索结果添加专家团](records/2026-11/2026-11-12-mission-create-squad-search-settlement.md)
- [多步任务的引用术语与搜索范围](records/2026-11/2026-11-12-mission-reference-search-labels.md)
- [内置多步任务技能说明随界面语言显示和搜索](records/2026-11/2026-11-12-mission-skill-description-locale.md)
- [多步任务技能详情可以原位重试目录读取](records/2026-11/2026-11-12-mission-skill-detail-read-retry.md)
- [用量页按请求的时区确认自然周期](records/2026-11/2026-11-12-usage-response-time-zone.md)
- [定时任务草稿区分项目发现的等待、失败和空结果](records/2026-11/2026-11-12-scheduled-authoring-project-discovery.md)
- [服务商保存后的目录等待与恢复反馈](records/2026-11/2026-11-12-provider-save-catalog-feedback.md)
- [配置回执与当前完整配置的发布顺序](records/2026-11/2026-11-12-config-receipt-publication-order.md)
- [已确认配置保存保护当前客户端投影](records/2026-11/2026-11-11-config-read-after-commit.md)
- [主输入区标明上次读取的模型列表](records/2026-11/2026-11-11-composer-model-list-provenance.md)
- [服务商模型数量以目录中的实际条目为准](records/2026-11/2026-11-11-provider-model-catalog-presence.md)
- [目录读取结算时保留已接受的全局配置](records/2026-11/2026-11-11-global-provider-config-settlement.md)
- [关闭项目时一次发布全局读取范围](records/2026-11/2026-11-11-project-close-scope-commit.md)
- [服务商目录更新时保留同一行的控件](records/2026-11/2026-11-11-provider-row-identity.md)
- [服务商读取与重试各显示一次等待状态](records/2026-11/2026-11-11-provider-read-progress.md)
- [模型服务商搜索区分真实结果和上次目录](records/2026-11/2026-11-11-provider-catalog-read-status.md)
- [模型目录刷新等待当前页面读完](records/2026-11/2026-11-11-provider-catalog-refresh-settlement.md)
- [提供方模型目录如实声明可选的自定义地址](records/2026-11/2026-11-11-provider-catalog-optional-api-url.md)
- [文件编辑器明确显示当前保存状态](records/2026-11/2026-11-11-file-editor-save-status.md)
- [文件比较等待同一次磁盘读取完成](records/2026-11/2026-11-10-file-comparison-read-ownership.md)
- [多步任务可以区分同名项目的目录](records/2026-11/2026-11-10-mission-board-project-context.md)
- [多步任务卡片重排时保留键盘焦点](records/2026-11/2026-11-10-mission-board-reorder-focus.md)
- [多步任务草稿的动作可读出所属卡片](records/2026-11/2026-11-10-mission-draft-action-names.md)
- [侧栏显示会话中保留的本地文字草稿](records/2026-11/2026-11-10-sidebar-local-conversation-drafts.md)
- [侧栏布局和排序各自是一组单选项](records/2026-11/2026-11-10-sidebar-preference-single-choice.md)
- [侧栏工作项置顶后可继续键盘操作](records/2026-11/2026-11-10-sidebar-item-pin-focus.md)
- [从侧栏改名后继续当前会话](records/2026-11/2026-11-10-sidebar-rename-actions.md)
- [侧栏中的同名会话可以区分](records/2026-11/2026-11-10-sidebar-duplicate-conversation-labels.md)
- [定时任务草稿在应用内导航后可继续编辑](records/2026-11/2026-11-10-scheduled-authoring-draft-navigation.md)
- [文件搜索在途重试有明确状态](records/2026-11/2026-11-10-explorer-search-retry-pending.md)
- [展开项目列表后接续到新项目](records/2026-11/2026-11-10-sidebar-project-expand-keyboard.md)
- [右侧工具栏的同名标签可区分](records/2026-11/2026-11-10-right-dock-duplicate-tab-labels.md)
- [右侧工具标签的关闭控件读出目标](records/2026-11/2026-11-10-right-dock-tab-close-target.md)
- [全局搜索续页与重试可用键盘接续](records/2026-11/2026-11-10-palette-continuation-keyboard.md)
- [日志查看器随连接更换读取来源](records/2026-11/2026-11-10-log-tail-connection-ownership.md)
- [项目路径与 Git 状态分别结算](records/2026-11/2026-11-10-project-path-and-git-read-settlement.md)
- [文件图片与 PDF 预览的键盘入口](records/2026-11/2026-11-10-file-media-preview-entry-focus.md)
- [不可预览文件的下载入口与恢复](records/2026-11/2026-11-10-file-binary-download-action.md)
- [从技能库已安装区直接选择工作区](records/2026-11/2026-11-10-skill-library-choose-workspace.md)
- [审批记录恢复时从详细信息交回重载焦点](records/2026-11/2026-11-10-permission-record-diagnostic-focus.md)
- [技能库分别结算已安装列表和发现诊断](records/2026-11/2026-11-10-skill-library-read-settlement.md)
- [专家团市场入口的随附目录计数与恢复](records/2026-11/2026-11-10-market-bundled-count-recovery.md)
- [环境信息的工作树读取与恢复](records/2026-11/2026-11-10-worktree-read-recovery.md)
- [能力分配保存保留原复选框和键盘位置](records/2026-11/2026-11-10-capability-assignment-save-focus.md)
- [目录后台刷新保留诊断和键盘位置](records/2026-11/2026-11-10-explorer-directory-refresh-diagnostics.md)
- [首次文件读取失败后进入重试](records/2026-11/2026-11-10-file-editor-first-read-error-focus.md)
- [左侧工作列表重试保留键盘位置和诊断](records/2026-11/2026-11-10-work-ledger-sidebar-read-retry.md)
- [文件搜索返回旧查询文字时保留正确加载状态](records/2026-11/2026-11-10-explorer-returning-query-read-status.md)
- [专家团演进首页刷新保留已读证据](records/2026-11/2026-11-10-evolution-history-head-read-recovery.md)
- [多步任务列表重试与已读结果](records/2026-11/2026-11-10-mission-board-read-recovery.md)
- [多步任务专家团读取重试保留键盘位置](records/2026-11/2026-11-10-mission-squad-context-retry-focus.md)
- [关于页区分任务零值与列表未读回](records/2026-11/2026-11-10-about-accepted-task-list-count.md)
- [从归档打开时把焦点交给只读历史](records/2026-11/2026-11-10-archive-open-reading-focus.md)
- [同名项目的归档操作标明确切目录](records/2026-11/2026-11-10-archive-actions-exact-project-directory.md)
- [归档首读重试保留键盘位置](records/2026-11/2026-11-10-archive-first-page-retry-focus.md)
- [年度用量热图的月份轴与真实周列对齐](records/2026-11/2026-11-10-usage-year-month-axis.md)
- [网络代理可直接区分同名项目](records/2026-11/2026-11-10-network-proxy-same-name-project-context.md)
- [通道设置与编辑器显示实际目标项目](records/2026-11/2026-11-10-channel-active-project-context.md)
- [项目配置和通道目录各自发布读取结果](records/2026-11/2026-11-10-project-config-and-channel-read-settlement.md)
- [通道设置等待项目配置并可原地选择项目](records/2026-11/2026-11-10-channel-confirmed-project-configuration.md)
- [从网络代理设置直接选择项目](records/2026-11/2026-11-10-network-proxy-choose-project.md)
- [通用设置的项目读取提示与原始诊断](records/2026-11/2026-11-10-general-project-read-diagnostics.md)
- [通用设置显示可找到的偏好与诊断分组](records/2026-11/2026-11-10-general-preferences-diagnostics-heading.md)
- [技能安装表单等待真实结果并保留键盘位置](records/2026-11/2026-11-10-skill-install-form-ownership.md)
- [技能库按来源提示并完整使用当前语言](records/2026-11/2026-11-10-skill-library-source-guidance.md)
- [无项目时从 MCP 管理页直接选择工作区](records/2026-11/2026-11-10-mcp-choose-project-first.md)
- [MCP 管理显示实际目标项目](records/2026-11/2026-11-10-mcp-active-project-context.md)
- [从 MCP 管理页直接到项目连接分配区](records/2026-11/2026-11-10-mcp-assignment-navigation.md)
- [MCP 状态读回成功后收起已解决的读取提示](records/2026-11/2026-11-10-mcp-status-read-recovery.md)
- [主输入区区分模型目录读取失败与没有可用模型](records/2026-11/2026-11-10-composer-model-catalog-read-state.md)
- [在当前页面重试模型服务商读取](records/2026-11/2026-11-10-provider-read-retry.md)
- [用当前界面语言阅读演进证据状态](records/2026-11/2026-11-10-evolution-evidence-localized-status.md)
- [在所选演进记录旁阅读详情](records/2026-11/2026-11-10-evolution-history-inline-detail.md)
- [专家团演进历史在原位重试续页](records/2026-11/2026-11-10-evolution-history-continuation-focus.md)
- [专家团演进历史保留最新目录](records/2026-11/2026-11-10-evolution-history-pagination-ownership.md)
- [文件保存回执丢失时核对真实磁盘](records/2026-11/2026-11-10-file-save-receipt-reconciliation.md)
- [定时运行历史保留已确认记录](records/2026-11/2026-11-10-scheduled-run-history-confirmed-read.md)
- [收件箱在已加载消息后重试续页](records/2026-11/2026-11-10-mailbox-continuation-retry.md)
- [定时任务手动运行复用已接受的执行](records/2026-11/2026-11-10-automation-manual-run-replay.md)
- [停止消息卡区分本地化说明和原始诊断](records/2026-11/2026-11-10-stopped-message-diagnostic-disclosure.md)
- [主输入区说明当前停止操作的范围](records/2026-11/2026-11-10-composer-stop-scope.md)
- [Task 跟进模型回执与活动轮次模型](records/2026-11/2026-11-10-task-operator-model-and-active-turn.md)
- [Task 跟进重发复用已接受的消息与轮次](records/2026-11/2026-11-10-task-operator-follow-up-replay.md)
- [主输入区区分消息接收未确认与发送前失败](records/2026-11/2026-11-10-composer-delivery-uncertain-feedback.md)
- [Mission 已接受请求在模型目录变更后的重放](records/2026-11/2026-11-10-mission-accepted-wake-catalog-replay.md)
- [Mission 首次启动重发的项目作用域和执行目标](records/2026-11/2026-11-10-mission-first-wake-request-identity.md)
- [保留删除的 Project 执行所有权与列表可见性](records/2026-11/2026-11-10-retained-execution-owner-and-readers.md)
- [Mission 手动草稿创建的请求身份与原子提交](records/2026-11/2026-11-10-mission-draft-creation-replay.md)
- [无项目 Chat 与 Work 创建的持久分配与数据库升级](records/2026-11/2026-11-10-global-conversation-creation-allocation.md)
- [项目本地环境变量编辑与保存](records/2026-11/2026-11-10-project-conversation-creation-replay.md)
- [项目本地环境变量编辑与保存](records/2026-11/2026-11-10-local-environment-save-acknowledgement.md)
- [项目本地环境变量编辑与保存](records/2026-11/2026-11-10-local-environment-dialog-reachability.md)
- [项目本地环境变量编辑与保存](records/2026-11/2026-11-10-local-environment-variable-edits.md)
- [宿主请求体媒体类型](records/2026-11/2026-11-10-transport-request-content-type.md)
- [多步任务技能就近操作反馈](records/2026-11/2026-11-10-mission-skill-action-feedback.md)
- [任务需求与交付目标读取状态](records/2026-11/2026-11-10-task-scope-board-read-status.md)
- [浏览器预览地址草稿与反馈](records/2026-11/2026-11-10-browser-preview-address-feedback.md)
- [Git 分支菜单打开意图](records/2026-11/2026-11-10-project-branch-menu-intent.md)
- [会话诊断复制归属](records/2026-11/2026-11-10-conversation-diagnostics-copy-ownership.md)
- [连接提示键盘焦点](records/2026-11/2026-11-10-connection-notice-focus.md)
- [对话导出状态与标题](records/2026-11/2026-11-10-conversation-export-feedback.md)
- [对话查找读取状态](records/2026-11/2026-11-10-conversation-search-read-status.md)
- [项目记忆通知动作归属](records/2026-11/2026-11-10-project-memory-notice-action-ownership.md)
- [任务浏览器预览共用目标读取与原地重试](records/2026-11/2026-11-10-browser-preview-target-read.md)
- [通道公网地址保留保存期间继续输入的草稿](records/2026-11/2026-11-10-channel-public-url-draft.md)
- [0.1.50 发布](records/2026-11/2026-11-10-release-0.1.50.md) · 版本准入与公开交付
- [通道目录区分等待、读取失败与实际为空](records/2026-11/2026-11-10-channel-catalog-read-retry.md)
- [重新加载授权模式保留焦点与诊断](records/2026-11/2026-11-10-permission-mode-reload-focus.md)
- [审批与历史刷新保留已确认读取](records/2026-11/2026-11-10-permission-ledger-refresh.md)
- [已安装专家团续页保留可用目录](records/2026-11/2026-11-10-installed-expert-squad-catalog-continuation.md)
- [已安装专家团详情重试保留诊断与焦点](records/2026-11/2026-11-10-installed-expert-squad-detail-retry.md)
- [多步任务技能详情保持打开的身份](records/2026-11/2026-11-09-mission-skill-detail-identity.md)
- [多步任务技能支持跨字段组合搜索](records/2026-11/2026-11-09-mission-skill-search-terms.md)
- [Markdown 本地图重试保留正在读取的请求](records/2026-11/2026-11-09-markdown-local-image-retry.md)
- [附件原件下载重试的诊断和键盘焦点](records/2026-11/2026-11-09-original-download-retry-focus.md)
- [文本附件区分读取失败与编码错误](records/2026-11/2026-11-09-text-preview-failure-recovery.md)
- [更新日志按发布日期查找](records/2026-11/2026-11-09-release-history-date-search.md)
- [能力分配保存未确认时可原地核对](records/2026-11/2026-11-09-capability-assignment-confirmation.md)
- [全局搜索的工作结果重试保持焦点](records/2026-11/2026-11-09-palette-ledger-retry-focus.md)
- [定时列表重试保持原焦点](records/2026-11/2026-11-09-scheduled-list-retry-focus.md)
- [收件箱重试期间保留焦点和原诊断](records/2026-11/2026-11-09-mailbox-retry-focus.md)
- [日志刷新尊重当前阅读位置](records/2026-11/2026-11-09-log-reading-position-on-refresh.md)
- [日志刷新期间保留键盘焦点](records/2026-11/2026-11-09-log-refresh-pending-focus.md)
- [笔记退出搜索时立即回到列表读取](records/2026-11/2026-11-09-memory-return-to-list-retires-results.md)
- [笔记搜索读取期间保留输入焦点](records/2026-11/2026-11-09-memory-search-pending-focus.md)
- [笔记列表重试保留搜索草稿](records/2026-11/2026-11-09-memory-notes-list-retry.md)
- [项目记忆文档失败后原地重试](records/2026-11/2026-11-09-project-memory-document-read-retry.md)
- [笔记原文读取失败后在原条目重试](records/2026-11/2026-11-09-memory-original-read-retry.md)
- [记忆项目刷新失败后保留选择并重试](records/2026-11/2026-11-09-memory-project-refresh-recovery.md)
- [工作列表读取保留现有截止](records/2026-11/2026-11-09-work-ledger-list-read-deadline.md)
- [已恢复工作后的归档刷新可重试](records/2026-11/2026-11-09-archive-committed-refresh-retry.md)
- [目录检查等待时可撤回切换](records/2026-11/2026-11-09-workspace-directory-check-cancel.md)
- [侧栏项目摘要显示完整项目名](records/2026-11/2026-11-09-project-summary-display-name.md)
- [目录检查说明正在检查](records/2026-11/2026-11-09-workspace-directory-check-progress.md)
- [目录检查显示可操作的错误摘要](records/2026-11/2026-11-09-workspace-directory-error-summary.md)
- [浏览器文件夹确认先校验真实目录](records/2026-11/2026-11-09-browser-workspace-directory-admission.md)
- [0.1.49 发布](records/2026-11/2026-11-09-release-0.1.49.md) · 准入修复和公开交付
- [项目行操作显示目标身份](records/2026-11/2026-11-09-project-row-action-identity.md)
- [工作侧栏事件验收代理](records/2026-11/2026-11-09-work-ledger-event-proxy.md)
- [读取重试后的 Explorer 键盘焦点](records/2026-11/2026-11-09-explorer-read-retry-focus.md)
- [根读取重试同步刷新已展开目录](records/2026-11/2026-11-09-explorer-root-retry-tree-refresh.md)
- [项目根读取错误的呈现优先级](records/2026-11/2026-11-09-explorer-root-error-priority.md)
- [已展开空目录的状态反馈](records/2026-11/2026-11-09-explorer-expanded-empty-folder-feedback.md)
- [调试树使用真实目录](records/2026-11/2026-11-09-debug-tree-physical-directories.md)
- [项目搜索索引包含物理空目录](records/2026-11/2026-11-09-project-index-physical-directories.md)
- [官方用量文档链接名称](records/2026-11/2026-11-09-usage-official-docs-accessible-name.md)
- [用量对账的展开选择](records/2026-11/2026-11-09-usage-reconciliation-disclosure-intent.md)
- [用量图表随有效数据展示](records/2026-11/2026-11-09-usage-chart-only-with-accepted-data.md)
- [用量响应周期辨别](records/2026-11/2026-11-09-usage-response-period-qualification.md)
- [代理保存的焦点与较新草稿](records/2026-11/2026-11-09-network-proxy-preserve-newer-draft.md)
- [清除项目代理后的继承回执](records/2026-11/2026-11-09-network-proxy-inherited-clear-receipt.md)
- [代理设置的项目范围](records/2026-11/2026-11-09-network-proxy-project-scope.md)
- [连接健康响应辨别](records/2026-11/2026-11-09-health-response-qualification.md)
- [连接保存与健康检查回执](records/2026-11/2026-11-09-connection-save-health-feedback.md)
- [归档恢复时的焦点归属](records/2026-11/2026-11-09-archive-restore-focus-ownership.md)
- [文件转移后展开深层目的目录](records/2026-11/2026-11-09-file-transfer-deep-destination-reveal.md)
- [移动回执显示已在目标的文件](records/2026-11/2026-11-09-file-move-already-at-destination.md)
- [新建和重命名的目录边界](records/2026-11/2026-11-09-file-entry-name-parent-boundary.md)
- [文件转移的项目相对目的路径](records/2026-11/2026-11-09-file-transfer-project-relative-destination.md)
- [菜单关闭后的键盘交接](records/2026-11/2026-11-09-menu-close-keyboard-handoff.md)
- [批量文件确认来源路径](records/2026-11/2026-11-09-file-batch-transfer-source-review.md)
- [文件多选键盘操作提示](records/2026-11/2026-11-09-file-selection-keyboard-discovery.md)
- [文件搜索结果外选区](records/2026-11/2026-11-09-file-search-outside-selection.md)
- [批量移动后的键盘续接](records/2026-11/2026-11-09-file-multi-move-keyboard-continuity.md)
- [批量复制后的键盘续接](records/2026-11/2026-11-09-file-multi-copy-keyboard-continuity.md)
- [定时日历重新选择同一天可补全日期](records/2026-11/2026-11-09-scheduled-calendar-draft-reselection.md)
- [定时编辑器的鼠标时钟选择](records/2026-11/2026-11-09-scheduled-clock-pointer-picker.md)
- [定时编辑器的应用语言日期与时间](records/2026-11/2026-11-09-scheduled-calendar-field-language.md)
- [定时项目筛选保留既有目标顺序](records/2026-11/2026-11-09-scheduled-project-selection-order.md)
- [定时项目选择的键盘焦点](records/2026-11/2026-11-09-scheduled-project-selection-focus.md)
- [表单内搜索的回车归属](records/2026-11/2026-11-09-form-search-enter-ownership.md)
- [多步任务市场安装与草稿选择](records/2026-11/2026-11-09-mission-market-install-draft-selection.md)
- [撰写器市场安装后的搜索与焦点](records/2026-11/2026-11-09-composer-market-install-continuity.md)
- [专家团市场安装身份](records/2026-11/2026-11-09-expert-squad-market-installation-identity.md)
- [专家团市场游标契约](records/2026-11/2026-11-09-expert-squad-market-cursor-contract.md)
- [专家团目录游标错误契约](records/2026-11/2026-11-09-expert-squad-catalog-cursor-contract.md)
- [专家团诊断续页与目录恢复](records/2026-11/2026-11-09-expert-squad-diagnostics-continuation-recovery.md)
- [专家团诊断披露与续页焦点](records/2026-11/2026-11-09-expert-squad-diagnostic-disclosure.md)
- [专家团目录诊断视图](records/2026-11/2026-11-09-expert-squad-catalog-diagnostics-view.md)
- [专家团物理安装身份](records/2026-11/2026-11-09-expert-squad-installation-scope-labels.md)
- [已安装专家团详情焦点](records/2026-11/2026-11-09-installed-expert-squad-detail-focus.md)
- [多步任务技能刷新焦点](records/2026-11/2026-11-09-mission-skill-refresh-focus.md)
- [多步任务技能局部问题诊断](records/2026-11/2026-11-09-mission-skill-catalog-issue-details.md)
- [多步任务技能目录读取诊断](records/2026-11/2026-11-09-mission-skill-read-diagnostics.md)
- [Mission Skill 详情焦点](records/2026-11/2026-11-09-mission-skill-detail-focus.md)
- [通道编辑返回焦点](records/2026-11/2026-11-09-channel-editor-return-focus.md)
- [通道目录操作名称](records/2026-11/2026-11-09-channel-catalog-action-identity.md)
- [日志来源语言与搜索](records/2026-11/2026-11-09-log-source-language-and-search.md)
- [日志读取失败反馈](records/2026-11/2026-11-09-log-tail-failure-feedback.md)
- [关于页快捷键跟随宿主](records/2026-11/2026-11-09-about-host-shortcuts.md)
- [更新日志版本与功能组合搜索](records/2026-11/2026-11-09-release-history-search-terms.md)
- [关于页 Core 版本](records/2026-11/2026-11-09-about-core-version.md)
- [关于页运行宿主语言](records/2026-11/2026-11-09-about-runtime-language.md)
- [设置搜索方向键入口](records/2026-11/2026-11-09-settings-search-keyboard-entry.md)
- [用量自然周期日期](records/2026-11/2026-11-09-usage-natural-period-date-range.md)
- [用量失败和重试焦点](records/2026-11/2026-11-09-usage-retry-focus-and-diagnostic.md)
- [归档行操作对象](records/2026-11/2026-11-09-archive-action-identity.md)
- [归档成功续页焦点](records/2026-11/2026-11-09-archive-continuation-focus.md)
- [归档分页读取失败](records/2026-11/2026-11-09-archive-page-read-failure.md)
- [记忆搜索失败状态](records/2026-11/2026-11-09-memory-search-failure-state.md)
- [记忆稳定键合同](records/2026-11/2026-11-09-memory-stable-key-contract.md)
- [记忆原文阅读](records/2026-11/2026-11-09-memory-original-reading.md)
- [记忆搜索文件身份](records/2026-11/2026-11-09-memory-search-file-identity.md)
- [记忆分块项目归属](records/2026-11/2026-11-09-memory-chunk-project-ownership.md)
- [记忆搜索结果状态](records/2026-11/2026-11-09-memory-search-result-state.md)
- [记忆条目语言更新](records/2026-11/2026-11-09-memory-row-live-localization.md)
- [记忆项目实时更新](records/2026-11/2026-11-09-memory-project-live-updates.md)
- [记忆项目语言排序](records/2026-11/2026-11-09-memory-project-locale-order.md)
- [文件搜索键盘入口](records/2026-11/2026-11-09-explorer-search-keyboard-entry.md)
- [Planner 会话归属](records/2026-11/2026-11-09-planner-session-ownership.md)
- [Skill/MCP 完整错误诊断](records/2026-11/2026-11-09-extension-error-details.md)
- [市场来源能力](records/2026-11/2026-11-09-skill-market-source-capabilities.md)：完整来源候选与明确的精确检查边界。

- [市场工具输入适配](records/2026-11/2026-11-09-skill-market-tool-inputs.md)：三个真实工具分支到严格服务输入的边界。

- [Skill Market 空搜索](records/2026-11/2026-11-09-skill-market-empty-results.md)：真实成功零项的完成反馈与查询身份。

- [Skill Market 本地化](records/2026-11/2026-11-09-skill-market-locale.md)：公开市场数量、风险及确认信息的当前语言展示。

- [文件读取提示](records/2026-11/2026-11-09-file-read-error-presentation.md)：具名路径、缺失与未知故障的真实界面提示。

- [读取路径拒绝合同](records/2026-11/2026-11-09-file-read-path-errors.md)：现有访问约束下的具名诊断与原路径。

- [目录读取具名错误](records/2026-11/2026-11-09-directory-read-errors.md)：缺失/非目录读取、真实回执与公开错误合同。

- [新建文件夹键盘位置](records/2026-11/2026-11-09-folder-create-focus.md)：目录创建的真实选择与文件编辑器边界。

- [复制键盘接续](records/2026-11/2026-11-09-file-copy-focus.md)：真实目标选择、键盘位置与单Copy焦点归属。

- [Windows设备别名合同](records/2026-11/2026-11-09-windows-device-basename.md)：共享写入前名称分类与持久路径边界。

- [转换名称准入](records/2026-11/2026-11-08-project-promotion-entry-name.md)：宿主basename与真实非法输入、身份原文保持。

- [文件移动键盘接续](records/2026-11/2026-11-08-file-move-focus.md)：真实移动焦点和目录发现能力调查。

- [Mission看板静置时间](records/2026-11/2026-11-08-mission-board-relative-time.md)：真实可见墙钟观察、共享订阅和原更新时间。

- [匿名项目转换合同](records/2026-11/2026-11-08-project-promotion-contracts.md)：真实转换错误、生成声明与诊断键盘调查。

- [文件公开错误合同](records/2026-11/2026-11-08-file-api-error-contracts.md)：真实领域响应、操作声明与生成客户端一致性。

- [Mission保存提示关闭焦点](records/2026-11/2026-11-08-mission-save-dismiss-focus.md)：显式关闭反馈、原创建入口和真实草稿回读。

- [项目下载菜单焦点](records/2026-11/2026-11-08-ledger-download-focus.md)：忙态可聚焦入口、菜单默认回焦与实际下载。

- [项目归档当前文件](records/2026-11/2026-11-08-project-archive-current-files.md)：索引删除项、真实 ZIP 与普通文件投影。

- [通知权限调查](records/2026-11/2026-11-08-notification-permission-feedback.md)：自然页面结果、未验分支与相关正向测试。

- [连接校验反馈](records/2026-11/2026-11-08-connection-validation-feedback.md)：具名错误、当前语言摘要与真实本地拒绝。

- [草稿导出反馈](records/2026-11/2026-11-08-file-draft-export-feedback.md)：保存冲突、导出反馈归属与真实恢复。

- [设置组合词发现](records/2026-11/2026-11-08-settings-multi-term-search.md)：共用目录匹配器、当前页保持与真实双语筛选。

- [日志导出反馈](records/2026-11/2026-11-08-log-export-feedback.md)：原地语言切换、导出按钮焦点与真实归档。

- [Markdown 章节导航](records/2026-11/2026-11-08-markdown-section-navigation.md)：同文档链接、标题目标与真实预览阅读。

- [文件重命名键盘接续](records/2026-11/2026-11-08-file-rename-focus.md)：真实文件操作、行退休与当前焦点归属。

- [全图读取归属与恢复](records/2026-11/2026-11-08-image-preview-read-owner.md)：删除重复预读、统一窗口加载与原位恢复。

- [图像派生错误契约](records/2026-11/2026-11-08-image-rendition-error.md)：真实转换失败、安全公开结果与原件保全。

- [图片原件下载反馈](records/2026-11/2026-11-08-image-download-feedback.md)：真实原件失败、当前下载诊断与显式恢复。

- [媒体附件原位恢复](records/2026-11/2026-11-08-media-preview-retry.md)：真实读取失败、诊断和同源显式重试。

- [下载文件名边界调查](records/2026-11/2026-11-08-download-filename-whitespace.md)：真实浏览器命名、否证方案及保全原字节。

- [终端纯文本复制与导出](records/2026-11/2026-11-08-terminal-plain-text.md)：控制序列根因、共享库及真实导出合同。

- [成功刷新说明随时间推进](records/2026-11/2026-11-08-provider-relative-time.md)：真实静置计时、共享时钟和原成功时间。

- [刷新时间的语言与键盘阅读](records/2026-11/2026-11-08-provider-refresh-time.md)：真实成功时间、统一格式和公共提示层。

- [目录搜索的可见路径优先级](records/2026-11/2026-11-08-directory-search-priority.md)：真实目录索引、截断根因和公开接口验收。

- [0.1.48发布与准入修复](records/2026-11/2026-11-07-release-0.1.48.md)：CI、不可变发布事实和完整原生/官网交付。

- [输入框真实搜索匹配](records/2026-11/2026-11-07-composer-producer-matches.md)：保留中文查询生产者结果、已选引用及原顺序。

- [专家团说明语言](records/2026-11/2026-11-07-expert-description-locale.md)：规范原文绑定、共享中文说明与真实页面。

- [分段选择语义](records/2026-11/2026-11-06-segmented-selection-semantics.md)：共享必选控件、键盘关闭与各实际表面。

- [弹窗关闭与焦点连续性](records/2026-11/2026-11-06-dialog-close-focus-continuity.md)：来源摘录后的未保存取消与共享关闭生命周期。

- [附件来源与只读阅读](records/2026-11/2026-11-06-attachment-source-reading.md)：原附件、保存摘录与只读文件的真实体验。

- [文件保存与冲突恢复](records/2026-11/2026-11-06-file-save-recovery.md)：新隔离项目的真实保存、冲突及恢复体验。

- [文件编辑与未保存决定](records/2026-11/2026-11-06-file-edit-decision.md)：源码、预览与切换/关闭的真实编辑体验。

- [0.1.47发布](records/2026-11/2026-11-06-release-0.1.47.md)：五平台、准确配对官网与双语日志完整公开交付。

- [文件导航与审阅上下文](records/2026-11/2026-11-06-file-navigation-context.md)：缺失路径、当前文件和原变更的真实只读体验。

- [持续目标中的提问与文件交付](records/2026-11/2026-11-06-goal-question-delivery.md)：真实目标、三题作答与文件摘要联合体验。

- [首页目标表单与预算校验](records/2026-11/2026-11-06-home-goal-validation.md)

- [文件修改记录的数量与阅读](records/2026-11/2026-11-06-review-record-reading.md)

- [多文件修改摘要与筛选阅读](records/2026-11/2026-11-06-multi-file-review.md)：修复首次打开统计缺失，在原传输上限内保留完整文件清单。

- [附件读取、三题作答与文件交付](records/2026-11/2026-11-06-attachment-question-delivery.md)：真实Sol上传、三题/五值交付与附件存储位置折叠。

- [文件修改摘要的比较说明](records/2026-11/2026-11-06-file-comparison-explanation.md)：统一比较限制与原始记录的实际核对。

- [来源摘录到当前文件](records/2026-11/2026-11-06-source-current-file-navigation.md)：历史摘录与当前阅读的真实往返。

- [两轮文件交付与历史阅读](records/2026-11/2026-11-06-two-turn-file-revision.md)：真实首版、反馈修订和当前正文。

- [三题回答到文件交付的真实旅程](records/2026-11/2026-11-06-question-delivery-journey.md)：真实模型、答案、修改摘要和交付正文。
- [审阅到当前文件的阅读往返](records/2026-11/2026-11-06-current-file-reading.md)：当前正文、文件作用域和原记录。
- [审阅区的阅读空间](records/2026-11/2026-11-06-review-reading-space.md)：原始记录、比较正文与窄侧栏。
- [协调请求的实际摘要](records/2026-11/2026-11-06-coordination-request-summary.md)：展示原问题，不把交回当决定。

- [产物查询与读取请求摘要](records/2026-11/2026-11-06-artifact-request-summary.md)：原请求项数和中文语义。

- [关闭页面前保存折叠选择](records/2026-11/2026-11-06-fold-preference-save.md)：快速收起、关闭与重开时的原选择。

- [成员记录读取范围摘要](records/2026-11/2026-11-06-member-evidence-summary.md)：区分原成员报告、分配前记录及指定内容。

- [成员活动摘要的可读文本](records/2026-11/2026-11-06-member-activity-reading.md)：保留结构的有界活动和轻量文本预览。

- [技能发现操作与结果摘要](records/2026-11/2026-11-06-skill-discovery-summary.md)：真实技能列表、搜索和数量阅读。

- [文件修改记录的数量含义](records/2026-11/2026-11-06-change-record-count.md)：标题与实际修改记录对应、提问数量复核。

- [分派结果数量与原受理记录](records/2026-11/2026-11-06-dispatch-result-summary.md)：分派结果数量与成员状态。

- [任务操作与产物摘要](records/2026-11/2026-11-06-tool-operation-details.md)：动作语义、原用途与实际文件数。

- [依执行证据显示导航状态](records/2026-11/2026-11-06-status-evidence-navigation.md)：消息记录与真实等待。

- [同轮输入与回复接纳记录](records/2026-11/2026-11-06-input-batch-acceptance.md)：混合输入的真实回复身份。

- [用工作事实说明工具操作](records/2026-11/2026-11-06-tool-result-language.md)：任务名、状态文件及协调主题。

- [工作操作的语言与键盘返回](records/2026-11/2026-11-06-work-kind-language.md)：持续目标范围、工具结果及菜单键盘。

- [审阅中的完整重命名路径](records/2026-11/2026-11-06-review-path-readability.md)：结构化原路径与目标路径。

- [提交回答后的数量与阅读顺序](records/2026-11/2026-11-06-question-reply-summary.md)：原答案同源汇总与中文标点。

- [模型用量的中文单位与数字](records/2026-11/2026-11-05-usage-language-and-number-format.md)：当前语言的数量格式和真实用量。

- [持续目标工具状态的界面语言](records/2026-11/2026-11-05-goal-tool-status-language.md)：规范状态复用现有翻译。

- [默认页到持续目标真实交付](records/2026-11/2026-11-05-goal-entry-journey.md)：入口、上下文与真实本地成果。

- [文件修改审阅路径搜索](records/2026-11/2026-11-05-review-path-search.md)：真实路径与Windows分隔符。

- [侧栏重名项目目录上下文](records/2026-11/2026-11-05-project-name-context.md)：可见区分同名项目。

- [0.1.46发布](records/2026-11/2026-11-05-release-0.1.46.md)：五平台公开交付及后续三平台定向CI复核。

- [提问选择与清空答案体验](records/2026-11/2026-11-05-question-answer-reset.md)：真实原生选择、撤回答案和题数。

- [提问填写方式与题数说明](records/2026-11/2026-11-05-question-answer-hints.md)：纯文字、选项和补充回答的真实呈现。

- [工具结果恢复与读取说明](records/2026-11/2026-11-05-tool-result-online-retry.md)：显式重试验收与本地化读取范围。

- [来源列表阅读核验](records/2026-11/2026-11-05-source-title-reading.md)：真实来源、标题和文件阅读入口。

- [首页示例与草稿](records/2026-11/2026-11-05-home-example-draft.md)：已有未发送内容时的示例操作。

- [历史来源与提问详情](records/2026-11/2026-11-05-source-file-history.md)：来源核验、原问题和选项的完整阅读。

- [设置页面加载与恢复](records/2026-11/2026-11-05-settings-page-load.md)：按需页面的加载、错误与重试。

- [0.1.45发布](records/2026-11/2026-11-05-release-0.1.45.md)：问答恢复、原始来源和审阅改进，五平台与精确配对官网公开交付。

- [工具结果读取重试](records/2026-11/2026-11-05-tool-result-retry.md)：已保存工具详情的错误提示与就地恢复。

- [侧栏排序与数量说明](records/2026-11/2026-11-05-ledger-created-order.md)：创建排序、组织范围与项目数量。

- [对话与项目入口语言](records/2026-11/2026-11-05-conversation-entry-language.md)：新对话、项目作用范围及创建时机。

- [审阅来源与空状态](records/2026-11/2026-11-05-review-source-empty-state.md)：真实来源切换与双语文件修改提示。

- [修改预览失败与恢复](records/2026-11/2026-11-05-review-preview-retry.md)：中文错误、原始诊断与原资源重试。

- [审阅筛选结果数量](records/2026-11/2026-11-05-review-filter-count.md)：全部修改与当前可见记录的数量关系。

- [新问题草稿与实际选择](records/2026-11/2026-11-05-question-choice-intent.md)：原问题、初始进度与实际作答意图。

- [部分作答后的问题历史](records/2026-11/2026-11-05-partial-question-history.md)：原问题位置、真实空答案与中文历史。

- [对话摘要的操作类型](records/2026-11/2026-11-05-summary-operation-labels.md)：文件摘要直接辨认修改、重命名与删除。

- [重命名记录的辨认与搜索](records/2026-11/2026-11-05-rename-reading.md)：操作名称、原路径与当前语言筛选。

- [重命名修改记录的当前文件入口](records/2026-11/2026-11-05-renamed-review-target.md)：比较身份与真实打开路径的完整衔接。

- [文件读取来源的当时摘录](records/2026-11/2026-11-05-read-source-snapshot.md)：真实提问、修改摘要与读取时内容的对照。

- [模型服务商设置范围](records/2026-11/2026-11-05-provider-scope-context.md)：当前项目、全局配置与共享凭据的可读说明。

- [已配置服务商可见性](records/2026-11/2026-11-05-configured-provider-visibility.md)：配置统计、目录优先级与真实连接状态。

- [模型设置语言与引导](records/2026-11/2026-11-05-provider-settings-language.md)：中文术语统一、真实空模型说明与设置入口。

- [交付阅读状态](records/2026-11/2026-11-05-delivery-reading-state.md)：刷新后保留交付记录、文件选择和搜索。

- [交付内容读取重试](records/2026-11/2026-11-05-delivery-content-retry.md)：清晰错误说明、原始详情与真实断连恢复。

- [文件修改统计可读表达](records/2026-11/2026-11-05-readable-change-counts.md)：新增删除行数、未知与非文本状态。

- [提问作答进度](records/2026-11/2026-11-05-question-reading-progress.md)：多问题填写进度与原始历史阅读。

- [长工具记录数量](records/2026-11/2026-11-05-bounded-tool-summary.md)：长问题与批量文件在完整/裁剪结果中的同源数量。

- [工具摘要语言](records/2026-11/2026-11-04-tool-summary-language.md)：提问数量、补丁文件身份和原始记录的共享呈现。

- [已答提问历史恢复](records/2026-11/2026-11-04-question-history-restore.md)：原始请求、终态与冷读/重连的完整显示合同。

- [持续目标等待反馈与继续交付](records/2026-11/2026-11-04-goal-feedback-handoff.md)：真实模型、阶段确认与同一目标的完整交付验收。

- [逐行比较的阅读方向](records/2026-11/2026-11-04-review-reading.md)：真实已记录修改、行号与当前文件的完整阅读体验。

- [保存的来源摘录与阅读操作](records/2026-11/2026-11-04-source-excerpt-reading.md)：已有真实来源、复制与阅读位置的隔离体验。

- [真实流式工作中的来源与交付体验](records/2026-11/2026-11-04-live-source-work.md)：精确Sol请求、运行中来源与实际文件交付验收。

- [0.1.44发布](records/2026-11/2026-11-04-release-0.1.44.md)：八项界面改进、Linux基线修复与五平台/配对官网公开交付。

- [来源文件首次打开的准入调查](records/2026-11/2026-11-03-source-open-admission.md)：真实来源点击、文件准入与面板呈现的控制流调查。

- [空Markdown文件的开始编辑](records/2026-11/2026-11-03-empty-markdown-editing.md)：新建文件、初始视图和真实编辑保存的实页调查。

- [文件浏览的项目语境](records/2026-11/2026-11-03-file-browser-context.md)：文件工具中项目身份、真实目录和原操作范围的实页调查。

- [项目侧栏的折叠与打开](records/2026-11/2026-11-03-project-tree-navigation.md)：分组可见性、项目导航与当前对话的操作边界。

- [持续目标的开始工作上下文](records/2026-11/2026-11-03-goal-start-context.md)：默认页、确认表单和真实执行归属。

- [清除筛选后的键盘焦点](records/2026-11/2026-11-03-filter-recovery-focus.md)：恢复文件列表后继续操作的焦点归属。

- [审阅筛选的状态与恢复](records/2026-11/2026-11-03-change-status-meaning.md)：类型未定含义、无匹配空态与清除全部筛选。

- [0.1.43发布](records/2026-11/2026-11-03-release-0.1.43.md)：冻结327一次32分54秒完整发布，原生、更新、官网与双语随包日志均已验证。

- [文件修改记录的入口与语义](records/2026-11/2026-11-03-file-review-orientation.md)：历史路径、比较入口与真实交付的区分。

- [文件读取失败反馈](records/2026-11/2026-11-03-file-read-feedback.md)：具名错误、真实文件身份与中英恢复提示。

- [审阅中的已记录文件版本](records/2026-11/2026-11-03-recorded-file-versions.md)：历史内容、当前文件和原始版本入口调查。

- [Issues61/62修复](records/2026-11/2026-11-03-issues-61-62.md)：同任务证据交付、压缩步骤进度及共享恢复审计。

- [Office中断后继续交付](records/2026-11/2026-11-03-office-followup.md)：原会话恢复、项目文件及真实下载验收。

- [Excel交付与跟进流程](records/2026-11/2026-11-02-office-workflow.md)：真实Sol工作、规范Excel文件与继续修改验收。

- [共享文件搜索顺序](records/2026-11/2026-11-02-file-search-order.md)：候选扫描、稳定窗口及原路径身份调查。

- [文件搜索结果范围](records/2026-11/2026-11-02-file-search-limit.md)：真实大目录搜索、返回上限和文件导航调查。

- [收件箱筛选批量操作](records/2026-11/2026-11-02-mailbox-search-selection.md)：搜索选择的操作入口、取消及全局已读范围。

- [收件箱项目上下文](records/2026-11/2026-11-02-mailbox-project-context.md)：真实改名、统一分组名称和项目查找刷新。

- [全局查找结果的阅读层次](records/2026-11/2026-11-02-palette-result-reading.md)：原工作标题、完整项目上下文和精确导航。

- [0.1.42 发布](records/2026-11/2026-11-02-release-0.1.42.md)：冻结源码、原生矩阵、官网和双语更新日志验收。

- [演示文稿的完整控件语言](records/2026-11/2026-11-02-presentation-language.md)：原生导航、跳页、暂停和帮助的同实例语言投影。

- [笔记本阅读说明与单元名称](records/2026-11/2026-11-02-notebook-reading.md)：原保存内容、当前语言及只读阅读的真实体验。

- [只读代码预览的自然高度](records/2026-11/2026-11-02-code-preview-density.md)：短代码紧凑阅读、长代码滚动和普通应用内展开。

- [交付记录的可读名称与原始身份](records/2026-11/2026-11-02-delivery-record-labels.md)：本地化阅读名称、完整标识及稳定请求归属。

- [交付文件预览的信息层次](records/2026-11/2026-11-02-artifact-preview-reading.md)：正文优先，文件信息可展开查看完整原值。

- [多步任务卡片中的子任务直达](records/2026-11/2026-11-02-mission-child-task-navigation.md)：独立打开原子任务，复用精确项目导航。

- [创建意图与草稿保存结果](records/2026-11/2026-11-02-mission-create-feedback.md)：明确立即开始与先存草稿，保留筛选并可直达已保存工作。

- [多步任务的列表阅读与状态导航](records/2026-11/2026-11-02-mission-list-reading.md)：默认宽列表、同一看板视图与局部状态跳转。

- [任务看板的可见内容搜索](records/2026-11/2026-11-02-mission-board-search.md)：原请求、结果和子任务检索及相关预览。

- [已归档多步任务的原请求阅读](records/2026-11/2026-11-02-archived-mission-context.md)：当前工作读取器统一归档标题和已保存请求。

- [归档项目身份与项目名检索](records/2026-11/2026-11-02-archive-project-search.md)：共享项目名查询、归档可读身份与真实草稿归档恢复。

- [Mission 受阻事项的直接阅读](records/2026-11/2026-11-02-mission-unmet-requirements.md)：受阻卡片原生展开、真实未满足事项与原会话入口。

- [Mission 任务结果与完成进度](records/2026-11/2026-11-02-mission-task-result-reading.md)：真实完成比例、失败/取消/未完成结果与卡片理解成本。

- [浮动控件的对话框归属](records/2026-11/2026-11-02-floating-control-dialog-ownership.md)：可访问选项、模态边界与原作品浮层归属。

- [Mission 未保存输入](records/2026-11/2026-11-02-mission-unsaved-input.md)：作者退出意图、未保存文字保护及原草稿保存。

- [定时任务时间语境](records/2026-11/2026-11-02-schedule-time-context.md)：任务墙钟时区、实际时刻显示与原位编辑保全。

- [Mission 创建表单校验](records/2026-11/2026-11-02-mission-form-validation.md)：空字段本地化反馈、逐项纠正及真实草稿保存编辑。

- [重命名项目的统一显示](records/2026-11/2026-11-02-project-names.md)：现项目名称读取、旧目录检索与真实手动草稿目标。

- [项目选择中的查找](records/2026-11/2026-11-02-project-discovery.md)：大量项目中的名称/路径搜索、明确选值与草稿保全。

- [多项目选择的身份线索](records/2026-11/2026-11-02-project-choice-reading.md)：同名项目选择、当前目录与真实页面复核。

- [执行记录导航](records/2026-11/2026-11-02-execution-navigation.md)：点击空间、真实身份与轮次时间。

- [工具结构化内容阅读](records/2026-11/2026-11-02-tool-payload-reading.md)：窄栏字段排版、单复数与原始数据阅读。

- [常用操作阅读](records/2026-11/2026-11-02-routine-operation-reading.md)：产物、协调与子任务操作的真实名称和来源。

- [持续目标长文本表单](records/2026-11/2026-11-02-goal-form-reading.md)：目标与完成依据的内容增高、草稿和校验。

- [持续目标操作可读性](records/2026-11/2026-11-02-goal-operation-reading.md)：真实Goal工具名和目录读取身份。

- [默认页与保存任务](records/2026-11/2026-11-02-startup-selection.md)：启动项目、精确任务恢复与默认Goal入口。

- [Markdown 表格阅读](records/2026-11/2026-11-02-table-reading.md)：窄文件面板、长网址与完整表格的可读性。

- [执行与来源阅读](records/2026-11/2026-11-02-execution-reading.md)：真实操作、网页来源与文件成果的理解链路。

- [界面可理解性](records/2026-11/2026-11-01-ui-comprehension.md)：从导航、开始工作到阅读与归档的完整路径。

- [0.1.41发布](records/2026-11/2026-11-01-release-0.1.41.md)：已提交增量、CI修复、原生/官网与失败候选清退。

- [对话管理与真实继续执行](records/2026-11/2026-11-01-session-management-live.md)：改名、归档只读、恢复及真实模型跟进。

- [审阅阅读空间](records/2026-11/2026-11-01-review-content-space.md)：按真实文件内容分配空间及独立滚动复核。

- [模型自产测试的语义覆盖](records/2026-11/2026-11-01-self-verification-coverage.md)：原漏测敏感性、共享修复及新领域修前修后真实自验。

- [文件审阅与继续操作](records/2026-11/2026-11-01-file-review-continuation.md)：真实交付、未知比较证据与原文件审阅。

- [输入语义边界根因修复](records/2026-11/2026-11-01-contract-domain-repair.md)：合法输入分类、字段语义与不同任务的真实最终消费者复验。

- [结果质量选择与交付修复](records/2026-11/2026-11-01-outcome-quality-repair.md)：共享执行/完成合同修复及真实Session、Task前后端到端消费。

- [Goal 真实预算与继续执行](records/2026-11/2026-11-01-goal-live-budget-workflow.md)：真实创建、预算用量、显式恢复与原文件交付。

- [紧凑面板与统一对齐](records/2026-11/2026-11-01-compact-panel.md)：真实截图定位、统一桌面密度与双语面板复核。

- [尺寸观察通知因果](records/2026-11/2026-11-01-resize-delivery-causality.md)：会话切换的真实回调记录及正式构建复验。

- [Goal 操作搜索](records/2026-11/2026-11-01-goal-command-discovery.md)：首页、预算/暂停检索与表单实页体验。

- [Side Chat 连续操作](records/2026-11/2026-11-01-side-chat-request-ownership.md)：真实双击、作者版本与创建请求归属。

- [/side 原稿交接](records/2026-11/2026-11-01-side-chat-draft-handoff.md)：真实创建失败保留、确认交接与旧重试保护新输入。

- [主输入发送接受与草稿归属](records/2026-11/2026-11-01-composer-send-acceptance.md)：真实失败保留、首次模型时序、幂等重试及新稿保护。

- [附件文本与原件保留](records/2026-11/2026-11-01-composer-text-review.md)：源码类型、YAML核对与真实发送发现的共享回收根因。

- [文件空状态与首页标题](records/2026-11/2026-11-01-project-file-empty-layout.md)：未选项目提示/操作范围、同名标题均衡换行与真实新建。

- [项目首页文件入口](records/2026-11/2026-11-01-project-home-files.md)：首页/命令同源Explorer、项目草稿与重复语言键校验。

- [计划项目身份连续性](records/2026-11/2026-11-01-scheduled-project-identity.md)：项目转换后原编辑页保存、混合身份选择与双语详情。

- [计划任务作者与项目目标](records/2026-11/2026-11-01-scheduled-target-review.md)：草稿入口修正、项目搜索与多选保留、只读目标身份。

- [侧边栏当前工作定位](records/2026-11/2026-11-01-sidebar-current-location.md)：主动展开当前路径、精确焦点、保留手动折叠及双语实页。

- [文件工作区连续操作](records/2026-11/2026-11-01-file-workspace-review.md)：统一列表、方向键、滚轮与测量就绪焦点及真实草稿保护。

- [语言选项与命令发现](records/2026-11/2026-11-01-locale-choice-discovery.md)：统一支持目录、当前名称与自称、两入口切换和持久化。

- [持续目标入口与会话切换](records/2026-11/2026-11-01-goal-header-entry.md)：已有对话文字入口、当前投影读取就绪、草稿和只读实测。

- [文件工作台查找与焦点归属](records/2026-11/2026-11-01-file-workbench-find.md)：文件内查找、原草稿与编辑历史、当前区域快捷键。

- [命令、模型与Provider多词查找](records/2026-11/2026-11-01-multi-term-metadata-search.md)：跨真实元数据组合筛选、字面内容边界与双语实页。

- [全局导航与目标发现](records/2026-11/2026-11-01-workspace-navigation-review.md)：全局Goal命令、同一表单与中英文真实导航。

- [应用内普通预览窗](records/2026-11/2026-11-01-in-app-preview-dialogs.md)：默认展开、图片弹窗、稳定编辑器与实际窗口连续性修复。

- [原生Office预览输入复核](records/2026-11/2026-11-01-native-office-card-review.md)：真实历史交付与默认全屏问题的原始页面证据。

- [当前工作表导出文件身份](records/2026-11/2026-11-01-live-spreadsheet-export-identity.md)：当前编辑内容的真实CSV出口与共享命名收敛。

- [交付承诺与验证范围](records/2026-11/2026-11-01-delivery-verification-scope.md)：共享验证选择、完成判断及跨格式真实程序验收。

- [产物导出同名文件身份](records/2026-11/2026-11-01-artifact-export-filename-identity.md)：同名资源、下载集合与派生链接的真实身份。

- [Notebook 与演示媒体导出引用](records/2026-11/2026-11-01-artifact-media-reference-export.md)：特殊文件名、纯文本描述与真实导出交付。

- [Unicode 来源定位实测](records/2026-11/2026-11-01-unicode-source-navigation.md)：中文、emoji、字节顺序标记及混合换行的真实 Sources 定位。

- [当前 Sources 显示复核](records/2026-10/2026-10-31-current-source-display-review.md)：中文摘录语义、八来源展开、真实复制粘贴与原件定位。

- [编码项目文件引用](records/2026-10/2026-10-31-encoded-project-file-references.md)：真实文件名保留字符、正文链接及文档相对图片。

- [模型原文来源链接导航](records/2026-10/2026-10-31-source-citation-navigation.md)：正文原件链接与结构化Sources的实际导航身份。

- [项目配置事件权威](records/2026-10/2026-10-31-project-config-event-authority.md)：独立Project公开事件、附件草稿及Sources真实闭环。

- [匿名项目搜索辨识](records/2026-10/2026-10-31-project-search-identification.md)：侧栏与命令检索共用短名、原目录尾号及真实选择。

- [批量附件上限反馈](records/2026-10/2026-10-31-attachment-limit-feedback.md)：同步接纳反馈、旧上传与新草稿归属及实际容量恢复。

- [音视频附件入口与辨识](records/2026-10/2026-10-31-media-attachment-identification.md)：真实六附件选择、同名播放器可见名与原件下载。

- [项目转换读取交接](records/2026-10/2026-10-31-project-conversion-handoff.md)：旧目录请求竞态、当前工作区生命周期与真实转换验收。

- [当前空闲停止与转换复核](records/2026-10/2026-10-31-idle-stop-current-review.md)：双语停止入口、精确转换引导与原对话继续的真实闭环。

- [历史附件的辨识与原始下载](records/2026-10/2026-10-31-history-attachment-identification.md)：同消息附件位置、历史预览与原始下载身份。

- [同名附件来源的引用辨识](records/2026-10/2026-10-31-same-name-source-references.md)：跨消息小组的同名来源语境与原件引用验收。

- [同名附件的核对与发送身份](records/2026-10/2026-10-31-same-name-attachment-review.md)：同名原件辨识、预览与真实模型发送完整流程。

- [版本日志阅读与返回焦点](records/2026-10/2026-10-31-release-reading-focus.md)：日志历史/详情键盘阅读、筛选及返回位置实页调查。

- [设置项名称的页面发现](records/2026-10/2026-10-31-settings-control-discovery.md)：实际控件名、统一设置检索与显式导航实页验收。

- [用量周期真实账本对照](records/2026-10/2026-10-31-usage-ledger-reconciliation.md)：当前四周期、分组与桶的实际账本和实页复核。

- [计划任务校验与修正](records/2026-10/2026-10-31-scheduled-validation-journey.md)：自定义日历错误、输入保留与修正保存实页调查。

- [文件改名与草稿归属](records/2026-10/2026-10-31-file-rename-draft-journey.md)：文件及父目录改名、未保存决定与真实路径回读。

- [持续目标长度边界](records/2026-10/2026-10-31-goal-objective-length.md)：长草稿输入、真实校验与创建副作用复核。

- [文件来源路径阅读](records/2026-10/2026-10-31-source-path-readability.md)：长目录视觉密度、完整身份与真实阅读回归。

- [空闲对话后台活动停止](records/2026-10/2026-10-31-idle-background-stop.md)：待机停止入口、转换引导与真实用户操作。

- [0.1.40发布](records/2026-10/2026-10-31-release-0.1.40.md)：已提交增量的原生、自动更新与官网交付及失败候选清退。

- [匿名项目整理](records/2026-10/2026-10-31-project-organization.md)：目录选择、项目命名与来源连续性。

- [首页目标代码交付](records/2026-10/2026-10-31-home-goal-delivery.md)：全局首页持续目标的真实模型交付与产物验收。

- [文件来源保存摘要](records/2026-10/2026-10-31-file-source-excerpt.md)：原来源摘要的阅读与取用体验。

- [来源查找阅读上下文](records/2026-10/2026-10-31-source-search-context.md)：原网页和文件来源的查找结果与定位体验。

- [文件冲突恢复](records/2026-10/2026-10-31-file-conflict-recovery.md)：双页面编辑与有修订保护的恢复。

- [网页来源摘录阅读](records/2026-10/2026-10-31-source-excerpt-reading.md)：真实来源的长摘录和现有阅读动作。

- [首页持续目标入口](records/2026-10/2026-10-31-home-goal-entry.md)：首次发现与同一目标表单的可见操作。

- [Markdown本地图片](records/2026-10/2026-10-31-markdown-local-images.md)：文档图片读取及真实视觉验收。

- [Markdown相对导航](records/2026-10/2026-10-30-markdown-relative-navigation.md)：嵌套文档的真实链接与文件身份。

- [Sources与文件创建入口](records/2026-10/2026-10-30-source-and-file-actions.md)：只读附件阅读与现有创建能力的可见入口。

- [Markdown文件工作台预览](records/2026-10/2026-10-30-markdown-file-preview.md)：同一草稿的格式阅读与源码编辑。

- [已完成报告的文件阅读](records/2026-10/2026-10-30-report-file-reading.md)：真实报告阅读、文件工作台与交付入口核对。

- [持续目标自然完成与报告阅读](records/2026-10/2026-10-30-goal-report-completion.md)：真实Sol报告闭环、固定下一目标动作、历史暂停原因及完整数据保全。

- [来源查找的 Unicode 位置单位](records/2026-10/2026-10-30-source-search-unicode-offset.md)：大小写转换扩长后的原来源身份和预览修复。

- [对话原来源查找](records/2026-10/2026-10-30-source-conversation-find.md)：来源标题、位置和摘录检索，原来源展开与定位及真实页面验证。

- [首页与持续目标表单体验复核](records/2026-10/2026-10-30-home-goal-form-review.md)：真实入口、草稿和校验复核，以及可直接核对的预算摘要。

- [对话原消息定位的请求归属](records/2026-10/2026-10-30-conversation-navigation-lifetime.md)：实时更新中的单次定位交接、来源退休与实页复核。

- [0.1.39发布与失败候选清退](records/2026-10/2026-10-30-release-0.1.39.md)：冻结已提交增量、完整原生与官网发布，精确清理未公开失败草稿和标签。

- [Task/Mission 原消息查找](records/2026-10/2026-10-30-task-mission-conversation-find.md)：完整历史接口、真实参与者定位、统一查找入口与实页验证。

- [归档列表阅读入口](records/2026-10/2026-10-30-archive-library-reading.md)：从归档库直接打开原Chat、Work、Task和Mission，保留归档与原执行状态。

- [已有Goal与终态所属对象归档](records/2026-10/2026-10-30-archived-goal-owner-controls.md)：真实暂停/完成目标及Task/Mission归档、只读详情和明确恢复体验。

- [归档会话阅读与恢复](records/2026-10/2026-10-30-archived-conversation-reading.md)：精确选中投影、归档只读阅读与明确恢复，实页和数据保全验证。

- [长程Tool活动所有权](records/2026-10/2026-10-30-heavy-workbench-tool-liveness.md)：真实benchmark揭示20分钟暂停误杀与错误归因、有限可信deadline/取消传播修复和独立审查。

- [Goal 终态所属对象体验](records/2026-10/2026-10-30-goal-terminal-owner-experience.md)：当前已完成 Task 和已关闭 Mission 的持续目标入口调查。

- [附件原件失败恢复](records/2026-10/2026-10-30-attachment-download-recovery.md)：真实缺失原件、错误边界与下载恢复调查。

- [L02发布时间输入资格](records/2026-10/2026-10-30-heavy-workbench-l02-qualification.md)：[最新Recall](records/2026-10/2026-10-29-heavy-workbench-long.md)保旧验收/有效性纠偏；L06已交[原问题任务草稿、运营计划和实际方法对照](artifacts/2026-10-29-heavy-workbench-long/cases/L06/evaluator/reconstruction/README.md)，正式质量/新输入与重型资格仍待，L01原训练继续。；L06三原完整raw构造等价与两预登记新输入全链已实测，质量标尺/整题审查/有效小时未成立；L06真实有理经济界/完整数字正错交付已核，科学整审与重型资格仍待；[实际Codex对照结果](artifacts/2026-10-29-heavy-workbench-long/CODEX-COMPARISON-RESULTS.md)单列原成绩和成本差异，未完成有效重型比较；L06实质完整case收敛及首次整审进行中，尚未启动新模型对照；L06实质完整case首整审集中闭合，待登记同pool/profile后进行必要fresh实际对照，非重型资格 新完整海运题整审闭合后实际fresh Codex/OC已各启动，业务结果仍null。 已直接核真实候选15完整计划，合法性与经济质量分离，实物评价诊断另交。
- [L05跨系统副作用资格](records/2026-10/2026-10-30-heavy-workbench-l05-qualification.md)：完整旧事故/真实在途/持久计划中断续接/双sender/服务重启/monitor/移交整审开发冻，参考100、伪保证94关键失败，非模型成绩。

- [批准后的代码提交验收](records/2026-10/2026-10-30-approved-code-workflow.md)：完整真实改码、测试、批准和范围Git提交的当前版本验收。

- [Mission 创建选择旅程](records/2026-10/2026-10-30-mission-selection-journey.md)：真实搜索、保留选择、类型切换及取消状态调查。

- [Sources 与默认桌面看板](records/2026-10/2026-10-30-source-and-board-desktop.md)：真实来源操作复核及默认展开侧栏时的五列可读性。

- [原代码 Mission 验收收口](records/2026-10/2026-10-30-mission-acceptance-closure.md)：保留原Task和失败历史，验证完整真实证据、交互交付与Mission终态。

- [Artifact 来源声明与文件保全](records/2026-10/2026-10-29-artifact-selection-purpose.md)：真实来源声明的语义边界及同一代码 Task 的独立审阅续跑。

- [Task检查点与用户Git状态](artifacts/2026-10-29-checkpoint-ownership/README.md)：私有对象引用、原暂存/分支保全及真实代码Task验收。

- [Task续跑与失败唤醒验收](artifacts/2026-10-29-task-recovery-integrity/README.md)：同一原Task/Session的真实Sol续跑、104项后端合同与数据和运行结算。

- [终态检查点与协调恢复](records/2026-10/2026-10-29-task-terminal-checkpoint-recovery.md)：真实验收暴露的失败自动提交、重复失败唤醒和压缩来源身份调查，未宣称完整流程通过。

- [L04持久迁移与切换资格](records/2026-10/2026-10-29-heavy-workbench-l04-qualification.md)：合成旧库实跑、事务版本与epoch、受控进程中断；先做便宜可达性，不当重型题完成。

- [协调阶段文件差异](records/2026-10/2026-10-29-build-handoff-observation.md)：Build共享物理终态发布缺口、两模式与多项目正向回归及真实Review验收。

- [L06冻结合同与真实试跑准备](records/2026-10/2026-10-29-heavy-workbench-l06-qualification.md)：L06真实双系统各100、关键项全过，触发独立新版建设；完整小时仍待。

- [项目记忆与检索体验](records/2026-10/2026-10-29-memory-context-journey.md)：修复Task必选错位，真实项目上下文、双语与原对话独立选择。

- [归档与持续目标日常体验](records/2026-10/2026-10-29-archive-goal-journey.md)：首页目标表单与归档搜索/恢复的真实流程、身份和可达性检查。

- [GitHub依赖告警收敛](artifacts/2026-10-29-glib-production-repair/github-after.json)：正常推送、8项fixed、零开放告警与已授权单次重扫回执。

- [GLib生产修复证据](artifacts/2026-10-29-glib-production-repair/README.md)：源码身份、首次构建正向合同与GitHub依赖图只读回读。

- [GLib生产修复与正式构建](records/2026-10/2026-10-29-glib-production-repair.md)：唯一源码回移、Linux实际应用合同和构建入口整合。

- [原生告警与历史证据归属](records/2026-10/2026-10-29-native-advisory-evidence.md)：GLib修复前提、只读环境探针和历史锁原件归档调查。

- [文本编码与结构化附件体验](records/2026-10/2026-10-29-text-encoding-journey.md)：Unicode 原文、JSON 真实发送与侧栏身份调查。

- [H05横向对照与难度升级](records/2026-10/2026-10-29-heavy-workbench-cross-system.md)：两方旧标准100开发点、独立清洁复跑及天花板证据。

- [数小时长程任务资格](records/2026-10/2026-10-29-heavy-workbench-long.md)：[SQLite真实Codex/OC](artifacts/2026-10-29-heavy-workbench-long/cases/sqlite-safe-import/real-pair-20261101/README.md)原0/60pass和嵌套恢复缺口保；[Wasmi准备](artifacts/2026-10-29-heavy-workbench-long/cases/wasmi-coredump/README.md)原reference跨实例失败、未启动模型，不充成果。十题仍0/10、心跳ACTIVE、通用行为根治未证。

- [已发送文本附件的原文回看](records/2026-10/2026-10-29-text-attachment-history.md)：真实附件发送、历史下载与只读回看能力调查。

- [文件附件与跨项目输入体验](records/2026-10/2026-10-29-attachment-workspace-journey.md)：真实文件选择、核对与暂存附件/独立草稿的归属调查。

- [引用卡片与输入焦点](records/2026-10/2026-10-29-quotation-composer-journey.md)：主对话/侧聊引用移除、键盘续写与独立草稿保留。

- [来源失效恢复与大小写改名](records/2026-10/2026-10-29-source-file-recovery-journey.md)：真实文件恢复体验及Windows同目录项改名冲突修复。

- [侧聊继承历史中的代码来源阅读](records/2026-10/2026-10-29-inherited-sources-journey.md)：完整文件、八处行列引用、Dock与双语真实页面复核。

- [持续目标完成依据的原文边界](records/2026-10/2026-10-29-goal-completion-evidence-text.md)：系统代码碰撞的真实误译与完成证据原文复核。

- [持续目标控制原因的语言身份](records/2026-10/2026-10-29-goal-reason-localization.md)：稳定控制原因、原始证据保留及中英文实页复核。

- [持续目标作用域与历史复制](records/2026-10/2026-10-29-goal-owner-control-journey.md)：模型不可用时准备侧聊/副本、规范错误与独立侧聊两轮实际目标验收。

- [菜单与提示层的 Escape 归属](records/2026-10/2026-10-29-menu-escape-ownership.md)：空选择抢占、设置页事件阶段根因与真实键盘复核。

- [项目置顶与键盘连续性](records/2026-10/2026-10-29-project-pin-continuity.md)：跨分区呈现owner、匿名项目真实置顶与单列表/渐进目标规则。

- [项目菜单反馈与可见焦点](records/2026-10/2026-10-29-project-action-focus.md)：隐藏触发器根因、项目Promise错误归属、双语真实失败与确认取消。

- [导航操作结果与焦点归属](records/2026-10/2026-10-29-ledger-action-feedback.md)：归档/置顶真实往返、失败反馈和菜单弹窗生命周期调查。

- [重命名保存与失败反馈](records/2026-10/2026-10-29-rename-feedback-journey.md)：五类名称实际保存、原位错误与输入保留、双语校验和四实例完整收拢。

- [项目搜索与键盘导航](records/2026-10/2026-10-29-project-search-journey.md)：全局项目搜索、目录分行与键盘导航实页复核，修复Windows检查器并发准备的运行文件冲突。

- [0.1.38 发布](records/2026-10/2026-10-29-release-0.1.38.md)：补齐sudo环境边界与真实APT策略验收，新源码完整发布。

- [项目名称与首页作用域](records/2026-10/2026-10-29-project-identity-journey.md)：纯名称修改独立于模型启动，侧栏与首页统一现行项目投影，真实改名/关闭重开/双语验收。

- [0.1.37 发布](records/2026-10/2026-10-29-release-0.1.37.md)：统一CI下载协议、收敛原生资料输入并先完成Intel主分支预检。

- [已完成目标的返回与下一目标草稿](records/2026-10/2026-10-29-completed-goal-return.md)：详情/指南往返保留创建草稿，暂停预算真实保存与首页作用域复核。

- [H05 OpenCorvus真实试跑](records/2026-10/2026-10-29-heavy-workbench-h05-opencorvus.md)：纠正自设额度、无截断自然完成、原交付与两次独立清洁复跑。

- [0.1.36 发布](records/2026-10/2026-10-29-release-0.1.36.md)：官网辅助作业收敛检出输入、保留35公开历史并完整验证新发布。

- [代码与网页来源实际阅读](records/2026-10/2026-10-29-source-reader-journey.md)：摘录改宽与重开保留文字位置，原文件定位/复制、双语与只读告警复核。

- [历史消息附件阅读与对话返回](records/2026-10/2026-10-29-message-reader-journey.md)：紧凑PDF原名、共享阅读器边界焦点、真实归档恢复和双语说明。

- [HeavyWorkBench-10构建与独立审查](records/2026-10/2026-10-29-heavy-workbench.md)：十项全链路重型任务、200项评分、真实诊断/计划检查及成熟度证据边界。

- [0.1.35 发布](records/2026-10/2026-10-29-release-0.1.35.md)：退休过期界面模拟验收、保留34候选历史并以新源码完整发布。

- [0.1.34 发布](records/2026-10/2026-10-29-release-0.1.34.md)：生成登记修复、版本与双语日志、正式五平台及官网交付回执。

- [运行控件保存与连续键盘编辑](records/2026-10/2026-10-28-run-control-save-journey.md)：真实保存结果、局部错误详情、稳定焦点与双语实页验收。

- [待发送附件生命周期调查](records/2026-10/2026-10-28-draft-attachment-lifecycle.md)：旧拷贝回收直接日志、真实上传保留和运行控件问题定位。

- [图库图片资源身份与SVG全图](records/2026-10/2026-10-28-gallery-image-resource-journey.md)：规范原件URI的统一显示映射、真实持久消息图库与下载复核。

- [PDF与SVG附件实际体验](records/2026-10/2026-10-28-attachment-format-journey.md)：修复PDF空白/关闭布局与SVG全图，原件身份和安全派生实证。

- [输入区附件核对与键盘删除](records/2026-10/2026-10-28-composer-attachment-review.md)：真实附件只读预览、原件下载与移除焦点交接。

- [默认页与持续目标使用流程](records/2026-10/2026-10-28-default-goal-journey.md)：首页双语入口提示、真实表单/指南/命令与完成目标详情复核，原图、数据与资源证据。

- [Issue 51、40 与 58–60 跟进](records/2026-10/2026-10-28-issue-followup-51-58-60.md)：复核既有交付，修复结构化交接、输入终态竞态与冻结别名引用并关闭已解决事项。

- [中文Work查找与键盘阅读](records/2026-10/2026-10-28-conversation-search-interaction.md)：真实Esc/Tab、原消息定位和双语归档文案复核。

- [会话分页异步错误合同](records/2026-10/2026-10-28-conversation-page-async-contract.md)：真实公共入口的退休连接错误及共享页读取回归。

- [会话历史定位与正文阅读](records/2026-10/2026-10-28-conversation-reading-journey.md)：真实旧消息、来源与跨项目阅读体验。

- [当前Dependabot告警与父依赖](records/2026-10/2026-10-28-dependabot-current-alerts.md)：授权只读清单、当前锁与历史取证区分及兼容修复调查。

- [对话Markdown交接](records/2026-10/2026-10-28-conversation-markdown-export.md)：同一完整会话快照的可读导出与实际文件验收。

- [设置导航说明与返回](records/2026-10/2026-10-28-settings-navigation-current-journey.md)：当前入口帮助、双语和默认页返回实页复核。

- [停止后续聊与历史定位](records/2026-10/2026-10-28-stopped-session-followup-journey.md)：真实同会话跟进、原停止归属与重命名搜索。

- [当前停止与继续体验](records/2026-10/2026-10-28-stream-stop-current-journey.md)：真实流式输出、停止与同会话继续的当前实页验收。

- [本地MCP空参数保真](records/2026-10/2026-10-28-mcp-empty-arguments.md)：修复显式空参数丢失，真实服务从启动失败恢复连接。

- [MCP连接管理当前体验](records/2026-10/2026-10-28-mcp-connection-current-journey.md)：补齐逐服务连接/断开、项目归属与等待反馈，真实本地服务验收。

- [同组来源批量复制](records/2026-10/2026-10-28-grouped-source-current-journey.md)：真实8项检索、组级复制与双语定位实页验收。

- [Sources 当前阅读体验](records/2026-10/2026-10-28-source-reading-current-journey.md)：文件原件与真实网页来源、摘录和链接完整流程验收。

- [Goal 暂停与恢复体验](records/2026-10/2026-10-28-goal-control-lifecycle-journey.md)：预算耗尽的明确保存选择、三轮实际交付与完成。

- [归档恢复与告警核对](records/2026-10/2026-10-28-archive-journey-and-alert-reconciliation.md)：恢复可见反馈、共享元数据事件修复及实页验收。

- [原生依赖当前告警与修复](records/2026-10/2026-10-28-native-advisory-followup.md)：官方ZIP修复来源、九项漏洞升级及真实原生验收。

- [成果读取与依赖告警](records/2026-10/2026-10-28-artifact-journey-and-dependency-audit.md)：真实预览、来源、下载及共享查询依赖修复。

- [引用开场标题与Goal完整操作](records/2026-10/2026-10-28-opening-reference-title-and-goal.md)：业务标题投影修复及真实Goal创建、预算与自动完成。

- [引用输入的解码与编辑稳定性](records/2026-10/2026-10-28-composer-reference-decoding.md)：修复无效引用造成的编辑停滞和公开会话读取失败。

- [实时Mission部分交付与受阻体验](records/2026-10/2026-10-28-live-mission-blocked-journey.md)：真实缺材料收敛、会话上下文身份根因修复与双语实页验收。

- [Mission正式结果呈现](records/2026-10/2026-10-28-mission-outcome-presentation.md)：统一列表投影和页头、侧栏结果一致性。

- [代码任务本地提交边界](records/2026-10/2026-10-28-code-task-commit-authority.md)：真实约束来源与任务交付调查。

- [代码任务交付与Skill加载](records/2026-10/2026-10-28-code-task-delivery-journey.md)：真实任务、文件交付与内置提示名称合同。

- [Goal用量与完成详情](records/2026-10/2026-10-28-goal-usage-scope.md)：解释请求归属并改善下一目标操作可见性。

- [执行轮次完整消息事实](records/2026-10/2026-10-28-occurrence-timing-projection.md)：修复实时与历史耗时、用量不一致。

- [当前默认页和Goal使用流程](records/2026-10/2026-10-28-goal-home-current-journey.md)：真实目标完成和控制消息紧凑呈现。

- [数据库开库结果日志](records/2026-10/2026-10-28-schema-open-observability.md)：区分初始化、当前版本校验和实际升级。

- [当前Sources与真实模型网络流程](records/2026-10/2026-10-27-current-source-and-network-journey.md)：单代理当前原件、来源和连接体验。

- [附件工作区生命周期](records/2026-10/2026-10-27-attachment-workspace-lifetime.md)：新对话和项目离开时的暂存附件归属。

- [附件存储与HTTP失败阶段](records/2026-10/2026-10-27-attachment-capture-and-http-provenance.md)：离线附件身份、真实请求阶段与列表调查。

- [新对话分配和列表更新](records/2026-10/2026-10-27-composer-allocation-ledger-journey.md)：实际上传、草稿和列表连接调查。

- [附件到回复和来源阅读](records/2026-10/2026-10-27-attachment-source-journey.md)：单代理当前真实Sol与附件完整使用流程。

- [文件路径搜索分隔符一致性](records/2026-10/2026-10-27-file-path-search.md)：嵌套路径查询、原文件身份和跨项目真实验收。

- [文件操作忙态与键盘恢复](records/2026-10/2026-10-27-file-editor-action-focus.md)：保存失败与后续键盘操作完整旅程。

- [保存冲突后的版本比较](records/2026-10/2026-10-27-file-conflict-comparison.md)：保留草稿读取磁盘、比较版本与安全恢复。

- [Goal启动与完成阅读衔接](records/2026-10/2026-10-27-goal-completion-journey.md)：默认页、真实Sol与原目标操作。

- [项目文件操作与编辑衔接](records/2026-10/2026-10-27-file-mutation-journey.md)：目录操作、未保存内容和项目切换调查。

- [应用菜单、搜索与快捷键衔接](records/2026-10/2026-10-27-menu-search-journey.md)：菜单声明、搜索入口与Dialog键盘归属。

- [会话下载与离线历史交付](records/2026-10/2026-10-27-conversation-download-journey.md)：原始对话下载入口、项目身份与完整消息。

- [多页归档恢复与阅读连续性](records/2026-10/2026-10-27-archive-pagination-journey.md)：真实正文、后页恢复和原项目身份。

- [全局查找与跨项目打开体验](records/2026-10/2026-10-27-global-search-journey.md)：历史候选、分页、键盘与真实目标身份。

- [文件差异阅读与版本操作体验](records/2026-10/2026-10-27-file-diff-review-journey.md)：真实写入前后、完整差异与版本操作流程。

- [用量统计与周期阅读体验](records/2026-10/2026-10-27-usage-reading-journey.md)：真实历史统计、周期、空状态和键盘查看流程。

- [收件箱阅读、查找与返回任务](records/2026-10/2026-10-27-mailbox-reading-journey.md)：全局通知、正文与已读、查找和所属任务导航体验。

- [图表筛选、布局与交付体验](records/2026-10/2026-10-27-chart-interaction-journey.md)：原生图表与仪表盘选择、筛选、尺寸/主题和语言的完整使用调查。

- [侧聊与引用回主对话的完整体验](records/2026-10/2026-10-27-side-chat-handoff-journey.md)：真实打开、上下文、发送、引用、草稿和阅读状态调查。

- [作品全屏返回对话的阅读位置](records/2026-10/2026-10-27-artifact-return-navigation.md)：修复原生视口过渡覆盖读位与提前结清，实页复核JSON、表格和背景成员。

- [结构化交付数据的阅读体验](records/2026-10/2026-10-27-json-reading-journey.md)：真实JSON交付、类型与空值的可辨性调查和当前页面验收。

- [文件阅读与编辑交付体验](records/2026-10/2026-10-27-file-reading-editing-journey.md)：全屏文件导航、草稿与文件操作复核，修复只读交付记录的模型误依赖。

- [时间线计划的选择、导航与语言](records/2026-10/2026-10-27-timeline-plan-journey.md)：显式初始视口空白修复、当前语言及同实例导航复核。

- [交互表格原值与语言](records/2026-10/2026-10-27-interactive-table-data-journey.md)：真实混合布尔值、日期语言及原文/显示搜索修复。

- [真实执行与CSV交付体验](records/2026-10/2026-10-27-task-delivery-journey.md)：实际Mission到Task文件交付、CSV表格搜索和精确金额排序。

- [0.1.33 统一资产选择与发布](records/2026-10/2026-10-27-release-0.1.33.md)：生产者与发布器共用完整安装器合同，五平台和配对官网真实验收。

- [专家团理解与明确选择](records/2026-10/2026-10-27-expert-squad-selection-journey.md)：查询保留用户选择、准确空状态、完整说明及固定快照实测。

- [Mission 草稿完整体验](records/2026-10/2026-10-27-mission-authoring-journey.md)：作者操作独立模型、精确项目归属、当前标题及双语失败反馈修复。

- [对话查找、归档与恢复体验](records/2026-10/2026-10-27-conversation-archive-journey.md)：完整原会话数据旅程、搜索分类及菜单对象名称修复。

- [计划任务完整控制体验](records/2026-10/2026-10-27-scheduled-control-journey.md)：暂停状态、真实执行假超时、共享传输修复与中英实页验证。

- [文件保存失败与草稿恢复反馈](records/2026-10/2026-10-27-file-editor-failure-feedback.md)：清楚的操作提示、当前语言与草稿/外部版本保护实测。

- [OCI 执行后端来源调查](records/2026-10/2026-10-27-oci-origin-investigation.md)：追溯实际历史、旧实验环境与引入决策的证据边界。

- [文件操作与模型可用性边界](records/2026-10/2026-10-26-file-operation-model-independence.md)：普通文件写入独立模型、共享插件初始化与真实前后验收。

- [0.1.32 原生通过、传输失败](records/2026-10/2026-10-27-release-0.1.32.md)：Intel缓存命中，上传规则遗漏RPM，草稿未公开。

- [0.1.31 原生公开、联合超时](records/2026-10/2026-10-27-release-0.1.31.md)：统一继承来源、真实Playwright安装与完整联合交付。

- [0.1.30 失败候选](records/2026-10/2026-10-27-release-0.1.30.md)：官方签名HTTPS归档、Linux原生预检与完整联合交付。

- [文件浏览器工具名称统一](records/2026-10/2026-10-26-explorer-tool-identity.md)：资源管理器与文件页的明确区分及全入口同源。

- [文件阅读操作与关闭反馈](records/2026-10/2026-10-26-file-explorer-reading-experience.md)：真实文件链路、准确关闭名称和查找按钮修复。

- [已完成目标摘要与首页体验](records/2026-10/2026-10-26-goal-summary-density.md)：单行摘要、完整详情和真实侧聊复核。

- [用户命令原文与停止结果](records/2026-10/2026-10-26-user-shell-message-and-stop.md)：真实输入、规范取消与输出/退出保留。

- [直接用户命令执行状态](records/2026-10/2026-10-26-shell-execution-lifecycle.md)：规范生命周期与参与者运行、停止、完成状态。

- [Shell 文本输出与停止保留](records/2026-10/2026-10-26-shell-text-encoding.md)：编码、真实进度与当前工具正文的完整链路修复。

- [Task 回复与决定回执](records/2026-10/2026-10-26-task-response-decision-repair.md)：真实重复回复根因、有效控制回执与原问句复测。

- [已接受停止的持续收敛](records/2026-10/2026-10-26-stop-retry-ownership.md)：冷身份下自动重试原取消/关闭，保留真实Task续聊失败现场。

- [停止控制与模型独立性](records/2026-10/2026-10-26-stop-control-model-independence.md)：停止准入、独立取消所有权、冷恢复和真实Sol停止/续聊验收。

- [0.1.29 失败候选](records/2026-10/2026-10-26-release-0.1.29.md)：双Mac通过、标签边界修复及Ubuntu慢下载失败。

- [设置与归档完整体验](records/2026-10/2026-10-26-settings-archive-experience.md)：修复模型不可用时归档/恢复失败，保留真实取消、终态与原历史。

- [Goal 表单与执行控制](records/2026-10/2026-10-26-goal-guide-form-lifetime.md)：说明返回保持输入、无模型控制与共享阻塞收敛及真实Sol执行。

- [0.1.28 失败候选](records/2026-10/2026-10-26-release-0.1.28.md)：原生工具版本协议失败与独立草稿记录。

- [0.1.27 失败候选](records/2026-10/2026-10-26-release-0.1.27.md)：双语准备、Mac Intel DMG失败和原截止取消证据。

- [命令真实结果与执行收尾](records/2026-10/2026-10-26-command-outcome-visibility.md)：真实退出码、长结果与模型可见事实、Shell所有权收尾及重启接续验证。

- [压缩包输入到可下载成果](records/2026-10/2026-10-26-zip-intake-delivery.md)：606/607真实Sol闭环、工具格式说明冲突修正与实际下载。

- [不支持预览的项目文件原件下载](records/2026-10/2026-10-26-binary-file-download.md)：605模型无关原件流、项目边界与真实ZIP恢复下载。

- [当前产品完整操作体验](records/2026-10/2026-10-26-current-product-experience.md)：604文件预览直接下载与真实字节验收。

- [工具内容冲突的可读摘要](records/2026-10/2026-10-26-tool-conflict-presentation.md)：603中英文原因优先、完整原文与诊断保留。

- [工具读取事实与覆写前置条件](records/2026-10/2026-10-25-observed-file-revision.md)：602真实内容版本与Sol外部修改恢复验收。

- [文件格式化与最终保存事实](records/2026-10/2026-10-25-file-formatting.md)：601修复连续保存冲突及附件/复制字节变异。

- [通用文本写入差异](records/2026-10/2026-10-25-text-write-comparison.md)：600真实文本端点、差异状态及Windows路径身份。

- [附件保存的文件变更投影](records/2026-10/2026-10-25-attachment-file-change-projection.md)：599摘要、完整及延迟Tool的原文件新建事实。

- [Office保存与源文件交付](records/2026-10/2026-10-25-office-save-export.md)：598通用附件保存、真实源下载与紧凑PDF。

- [Office真实预览与下载](records/2026-10/2026-10-25-office-preview-download.md)：596原文件继续预览、Windows目录合同与真实下载文件名。

- [Office原请求传输与交付](records/2026-10/2026-10-25-office-provider-transport.md)：595原请求的安全传输事实及实际交付继续验收。

- [Office请求失败与反馈体验](records/2026-10/2026-10-25-office-file-delivery.md)：594原Chat真实请求、连接失败及响应反馈修复。

- [Chat附件与真实文件交付体验](records/2026-10/2026-10-25-chat-file-delivery.md)：593单Chat上传、交付、阅读与下载实际验收。

- [原营销完成后追加修订](records/2026-10/2026-10-25-marketing-completed-revision.md)：全新隔离项目、原营销专家团同Task两轮与完整交付验收。

- [当前产品体验与操作障碍修复](records/2026-10/2026-10-25-current-product-walkthrough.md)：592全面走查、默认选择值和Mission体验修复。

- [原Task成员续跑与渲染生命周期](records/2026-10/2026-10-25-task-member-rendering-lifecycle.md)：591真实来源、长文组件身份与物理收敛边界。

- [CI 依赖与过期测试修复](records/2026-10/2026-10-25-ci-repair.md)：真实 Actions 失败、依赖安全合同及检查闭环。

- [Package Tool RPC 物理寿命](records/2026-10/2026-10-25-package-tool-rpc-lifetime.md)：issue 51 活动传播、取消与 Host 效果结算。

- [运行依赖的内容编码、集合校验与网站补丁](records/2026-10/2026-10-25-runtime-dependency-security.md)：590实际依赖告警、上游修复与正向合同。

- [成员分组与真实事件中的身份变化](records/2026-10/2026-10-25-member-group-identity.md)：589真实事件与正文分组身份调查。

- [既有成员的真实流与 Rendering 生命周期](records/2026-10/2026-10-25-member-live-lifecycle.md)：588原成员自身流式路径和真实渲染所有权。

- [专家团完成后分页反馈与服务重启](records/2026-10/2026-10-25-expert-word-feedback-recovery.md)：原轮失败保全、验收依赖根因与Base五页修订实物复核。

- [专家团追加交付与更正场景](records/2026-10/2026-10-24-expert-steering-recovery-cases.md)：三组真实交付与根输入、PDF、历史投影的共享修复及原生并发证据。

- [专家团未知保全后的恢复与接续](records/2026-10/2026-10-24-expert-recovery-continuation-audit.md)：备份恢复、重复升级及旧恢复与新操作的真实并发抽检。

- [来源摘录与工具附件的共同身份](records/2026-10/2026-10-24-source-attachment-identity.md)：587修复摘录附件编号与真实Tool结果错绑。

- [网页抓取来源摘录](records/2026-10/2026-10-24-webfetch-source-excerpt.md)：586由真实网页正文提供Sources摘录。

- [成员正文与来源的时序归属](records/2026-10/2026-10-24-member-source-order.md)：585真实来源时序与侧栏交互调查。

- [Main虚拟窗口与尺寸测量](records/2026-10/2026-10-24-main-virtual-range.md)：584旧正文回收的范围/缓存/几何调查。

- [流式正文事件与分组身份](records/2026-10/2026-10-24-live-text-event-order.md)：583原事件与正文生命周期调查。

- [来源摘录内部阅读位置](records/2026-10/2026-10-24-source-excerpt-reading.md)：582实际搜索来源与摘录阅读调查。

- [主对话与侧聊的共享阅读恢复](records/2026-10/2026-10-24-main-side-reading.md)：581真实Main/Side阅读与授权Sol预检。

- [来源在视口边缘的尺寸恢复](records/2026-10/2026-10-24-source-viewport-edge.md)：580来源边缘可见性与尺寸变化。

- [字体缩放后的正文阅读位置](records/2026-10/2026-10-24-font-scale-reading.md)：579字符位置与真实布局变化调查。

- [工作区双侧栏的阅读空间分配](records/2026-10/2026-10-24-workspace-pane-allocation.md)：578共享布局分配、偏好保持与实页复验。

- [成员流式正文的瞬时呈现调查](records/2026-10/2026-10-24-member-stream-rendering.md)：577原成员真实Sol流与正文状态观察。

- [成员侧栏恢复时的正文身份](records/2026-10/2026-10-24-member-reconnect-rendering.md)：576真实服务更换、Sources及正文owner观察。

- [持续目标的输入命令](records/2026-10/2026-10-24-goal-composer-command.md)：575以/goal复用加号目标表单、保留原首页布局。

- [成员工具切换与正文所有者调查](records/2026-10/2026-10-24-member-tool-transition.md)：574真实流中草稿接纳与正文连续性调查。

- [成员对话实时 Part 顺序修复](records/2026-10/2026-10-24-source-render-order.md)：573实际重放投影与持久转录顺序收敛。

- [对话加载指示器的状态与无障碍语义](records/2026-10/2026-10-24-conversation-loading-semantics.md)：572统一Task/Chat加载反馈和可访问状态。

- [成员侧栏加载与正文连续性复核](records/2026-10/2026-10-24-member-dock-loading.md)：571慢读取下原成员/Source与真实加载反馈。

- [文件编辑、保存与来源往返](records/2026-10/2026-10-24-file-editor-roundtrip.md)：570真实新文件、保存中编辑和模型Source闭环。

- [文件工作台的文件名优先标题](records/2026-10/2026-10-24-source-file-title.md)：569深目录来源的文件名与无障碍标题。

- [来源文件定位与新焦点归属](records/2026-10/2026-10-24-source-file-focus.md)：568真实慢读取、来源定位及新输入焦点。

- [Sources 复制与成员侧栏阅读](records/2026-10/2026-10-24-source-copy-dock-review.md)：567真实来源复制、折叠与成员侧栏体验。

- [持续目标的流中暂停与恢复](records/2026-10/2026-10-24-goal-live-pause.md)：566真实流中操作、恢复与预算/完成反馈。

- [持续目标的首次读取与后台刷新](records/2026-10/2026-10-24-goal-refresh-readiness.md)：565实际慢读取、目标表单与背景刷新收敛。

- [长回复中的阅读意图与原 Sources](records/2026-10/2026-10-24-side-chat-long-reading.md)：564真实长流中上翻、完成边界与既有成员来源实页复核。

- [侧聊的主动回到底部与发送跟随](records/2026-10/2026-10-24-side-chat-explicit-follow.md)：563补齐暂停阅读后的明确恢复与主动发送跟随。

- [记忆输入的真实来源与首次登记](records/2026-10/2026-10-24-memory-input-provenance.md)：562共享历史复制与消息重放的来源修复及实际侧聊验收。

- [首页启动与项目归属复核](records/2026-10/2026-10-24-home-launcher-scope.md)：561统一Goal帮助与开始按钮，23实图、真实新对话归属和侧聊复核；共享记忆复制来源待续。

- [服务替换后的流恢复](records/2026-10/2026-10-24-stream-reconnect.md)：560修复恢复时全局流重复重建，Sources/草稿真实重连、20实图及六服务完整结算。

- [共享流传输修复](records/2026-10/2026-10-24-stream-socket-transport.md)：559统一WebSocket流，五页/Sources/Goal实图与真实Sol；保留原HTTP客户端归属及未验范围。

- [多页面连接与持久历史读取](records/2026-10/2026-10-24-multiple-page-connection.md)：558复现六流请求/Rendering阻塞，修复Session/Mission只读模型耦合；13实图/10合同，传输待续。

- [复制完成与读取初始化](records/2026-10/2026-10-24-clipboard-completion-observation.md)：557定位新tab专用reader首次旧值边界，修正验收方法并实际通过574/51840字符粘贴。

- [结构化工具输出阅读](records/2026-10/2026-10-24-structured-payload-reading.md)：556修复有界输出改宽跳文，十八实图/0模型；复制旧值异常继续追查。

- [专家团机制抽样](records/2026-10/2026-10-24-expert-squad-mechanism-cases.md)：三个原包真实端到端、共享恢复与权限记忆原子投递、旧源升级和独立裁定。

- [旧权限记忆存量恢复](records/2026-10/2026-10-24-permission-memory-stock-recovery.md)：先只读真实存量，再以原始证据设计保留数据的恢复与真实升级验收。

- [持久投递效果与回执横向审计](records/2026-10/2026-10-24-durable-effect-receipt-audit.md)：其他投递链路的故障矩阵、删除重建、重启、并发及保留数据升级。
- [持久投递独立裁定](records/2026-10/2026-10-24-durable-effect-receipt-verdict.md)：原始证据反证、最终有界矩阵与交付检查。
- [Channel效果与回执恢复](records/2026-10/2026-10-24-channel-effect-receipt-recovery.md)：真实原effect、generation、lease及有界审阅。
- [文件发布效果与回执恢复](records/2026-10/2026-10-24-publication-effect-receipt-recovery.md)：Worktree、Skill及MCP的实际中断与并发。
- [旧Automation保留升级验收](records/2026-10/2026-10-24-legacy-automation-upgrade-acceptance.md)：四份真实旧原件的最终v8升级与未知归属处置。
- [全局专家团回执生命周期](records/2026-10/2026-10-24-expert-global-receipt-lifetime-audit.md)：Manager真实receipt、物理Project删除与全局journal存续的组合验收。

- [持续目标加号入口](records/2026-10/2026-10-24-goal-composer-menu.md)：按用户要求收起首页与无目标常驻区域，复用原目标表单。

- [剪贴板路径对照](records/2026-10/2026-10-24-clipboard-path-investigation.md)：555已知标记校准、三次真实复制粘贴通过；旧43字符异常未复现，0模型/原数据保持。

- [已授权能力执行闭合](records/2026-10/2026-10-24-authorized-capability-execution.md)：Explore Skill、共享结构、真实用途发现及包执行闭合；122包、两Task真实完成与原失败保留。

- [取消事实的统一展示](records/2026-10/2026-10-23-cancellation-presentation.md)：554修复取消语义及历史提示覆盖成功，十五实图/10次Sol；保留资源失败与复制核验限制，最终正常闭合。

- [停止后待批准许可收敛](records/2026-10/2026-10-23-stopped-permission-convergence.md)：553修复共享Message退休及启动恢复、公开账本声明；四实图、4次Sol及完整闭合。

- [Sources与侧栏布局阅读](records/2026-10/2026-10-23-source-layout-reading.md)：552修复工具输出阅读跳转、连续改宽及Side尺寸通知，十九实图/17次Sol/六服务闭合。

- [实时流重试状态](records/2026-10/2026-10-23-stream-retry-status.md)：551修复重试idle瞬态重置提示计时，七张实图、三类流合同与4次Sol闭合。

- [连接状态统一表达](records/2026-10/2026-10-23-connection-status-presentation.md)：550修复Online与不可达提示冲突及恢复提示重建，双语八张实图、10次Sol与五后端/两转发器闭合。

- [重连模型配置读取](records/2026-10/2026-10-23-composer-reconnect-config.md)：549修复SSE先恢复时过期健康状态拦截配置GET；六张实图、9服务合同与8次Sol闭合。

- [Session 成员快照恢复](records/2026-10/2026-10-23-session-member-snapshot.md)：548 修复重连时成员摘要/导航/时间的8.624秒缺口，补齐三类来源公开契约；七张实图与10次Sol闭合。

- [成员活跃流重连](records/2026-10/2026-10-23-member-live-reconnect.md)：[七张实图与原 reader 证明](artifacts/2026-10-23-member-live-reconnect/README.md)，3.062 秒真实恢复、原正文继续增长；修正私有测量工具，27 次 Sol 完整结算。

- [成员离线新增内容恢复](records/2026-10/2026-10-23-member-offline-growth.md)：[七张实图与真实恢复](artifacts/2026-10-23-member-offline-growth/README.md)，修复完整快照未触发成员读取，自动恢复第五来源与新增正文，原 owner 保持。

- [Task 成员同页重连](records/2026-10/2026-10-23-task-member-reconnect.md)：[四张实图与四次 Sol](artifacts/2026-10-23-task-member-reconnect/README.md)，静止成员 14 段正文、5 条来源和阅读位置保持；独立跨 epoch 返回与 UI 请求资格明确区分。

- [侧聊Goal与完整来源滚动](records/2026-10/2026-10-23-side-goal-live-experience.md)：[9张实图/8次Sol](artifacts/2026-10-23-side-goal-live-experience/README.md)，修复完整输出滚轮受阻，真实两轮预算/完成及原来源保留。

- [OpenCorvus热认证实际验收](records/2026-10/2026-10-23-openai-hot-auth-verification.md)：[2次Sol原EOF与正常关闭](artifacts/2026-10-23-openai-hot-auth-verification/README.md)，直接使用App认证和完整相邻目录，真实回复OK、四配对成员退休。

- [已结算Worker生命周期](records/2026-10/2026-10-22-settled-worker-lifecycle.md)：[7实图/5次Sol/四旧轮次恢复](artifacts/2026-10-22-settled-worker-lifecycle/README.md)，修复历史终态缺口与最新成员选择，保留真实资源截止失败。

- [Task Rendering与执行轮次](records/2026-10/2026-10-22-task-rendering-occurrence.md)：[7实图/29次Sol与真实失败](artifacts/2026-10-22-task-rendering-occurrence/README.md)，修复流中快照回读风暴，原B新增来源/复制/自然完成；历史轮次及连续owner仍开放。

- [Task图片处理与中断恢复](records/2026-10/2026-10-22-task-image-recovery.md)：[7实图/29次Sol/原Task恢复](artifacts/2026-10-22-task-image-recovery/README.md)，修复已知epoch零游标漏终态，真实snapshot/SSE/非空delta与两个原Task自然完成。

- [活跃Task来源与正文追加](records/2026-10/2026-10-22-live-task-source-growth.md)：[9实图/26次Sol与原生栈](artifacts/2026-10-22-live-task-source-growth/README.md)，修复成员权限卡丢失，修复本地sharp依赖缺件；保留流式与Task终态未达事实。

- [Task成员来源与live epoch](records/2026-10/2026-10-22-task-source-epoch.md)：[真实Task增量与epoch接管](artifacts/2026-10-22-task-source-epoch/README.md)，修复观测器清理自扰，17实图/10实际Sol，保留活跃流式边界。

- [Sources与成员重连历史](records/2026-10/2026-10-22-source-reconnect-history.md)：[13实图/11次Sol/重连补验](artifacts/2026-10-22-source-reconnect-history/README.md)，一次新来源和35正文/11Source自然恢复；观测工具修复并重跑，Task live delta仍开放。

- [Sources与成员历史首开](records/2026-10/2026-10-22-source-cold-history.md)：[10实图/300事件/零模型](artifacts/2026-10-22-source-cold-history/README.md)，32正文与10来源owner保持，确证首开等待与dock阅读连续性，重连边界仍开放。

- [Goal默认页与真实执行](records/2026-10/2026-10-22-goal-home-run.md)：[26实图/11次真实Sol](artifacts/2026-10-22-goal-home-run/README.md)，5次自动续跑及轮次间暂停/恢复，修复控制消息排版与弹窗换页焦点，完整资源结算。

- [来源落点与Rendering](records/2026-10/2026-10-22-source-parallel-owner.md)：[6实图/6次真实Sol](artifacts/2026-10-22-source-parallel-owner/README.md)，确证native单步串行策略与自然追加owner，未达到同消息并行资格。

- [Dialog归还焦点](records/2026-10/2026-10-22-dialog-opener-focus.md)：[20张Goal与命令面板实图](artifacts/2026-10-22-dialog-opener-focus/README.md)，三条Goal关闭回原按钮，保留专用focus所有权，零模型/完整数据保持。

- [权限提示焦点关闭](records/2026-10/2026-10-22-permission-focus-dismissal.md)：[24实图与12/16 Sol](artifacts/2026-10-22-permission-focus-dismissal/README.md)，修复Tab离开使待决提示消失，保留Esc/pointer；原POST跨五分钟完成。

- [Sources 与成员正文连续性](records/2026-10/2026-10-22-source-live-owner-continuity.md)：[23实图与12/16 Sol](artifacts/2026-10-22-source-live-owner-continuity/README.md)，修复成员总览/详情焦点丢失；正文身份保持，权限关闭归因和原输入超时边界如实保留。

- [任务面板空状态](records/2026-10/2026-10-22-task-scope-empty-state.md)：[13张中英文实图](artifacts/2026-10-22-task-scope-empty-state/README.md)，修复未选Task/已完成任务空需求的虚假分析提示，指向持续目标。

- [空工具页打开焦点](records/2026-10/2026-10-22-dock-tool-launch-focus.md)：[12张真实页面](artifacts/2026-10-22-dock-tool-launch-focus/README.md)，修复Files/Requirements/Browser空页打开后BODY失焦，保留原菜单焦点生命周期。

- [Main 文件来源往返阅读](records/2026-10/2026-10-22-source-main-file-reading.md)：[15张真实页面](artifacts/2026-10-22-source-main-file-reading/README.md)，修复文件工作台关闭后焦点丢失，两列来源、取消草稿及标签关闭实测。

- [代码复制字面实体](records/2026-10/2026-10-22-clipboard-literal.md)：[8图与8/16 Sol](artifacts/2026-10-22-clipboard-literal/README.md)，修复属性重复解码，真实流中复制完整保留原实体/引号/Unicode；首用交接边界保持。

- [新来源与成员正文](records/2026-10/2026-10-22-member-stream-reading.md)：[19张实图与12/24 Sol](artifacts/2026-10-22-member-stream-reading/README.md)，新read/web来源与流中开合，修复共享代码工具条遮挡首行；保留一次流中复制不一致的未明边界。

- [Goal 当前交互复核](records/2026-10/2026-10-22-goal-current-experience.md)：[真实页面与草稿修复](artifacts/2026-10-22-goal-current-experience/README.md)，修复关闭/查看说明后目标和两项预算被重置，按原工作区与composer上下文保留唯一表单。

- [原生查询增量输出](records/2026-10/2026-10-22-native-query-stream.md)：[零模型私有资格](artifacts/2026-10-22-native-query-stream/README.md)，补齐旧整包输出原型的真实首字节、双流和每query取消/终态验证。

- [当前配置全量验证](records/2026-10/2026-10-22-config-current-validation.md)：[168候选/两轮与4真图](artifacts/2026-10-22-config-current-validation/README.md)，520后原保存/恢复约13–14.3秒、完整canonical恢复；20秒读取通过、10/5仍失败，2/4 Sol及原90表/167目录保持。

- [配置来源顺序](records/2026-10/2026-10-22-config-source-order.md)：[42正向合同与7张真图](artifacts/2026-10-22-config-source-order/README.md)，修复global重复合并覆盖custom及Windows别名，保留目录资源；Sol4/8/八成员退休、最终零模型、90表原数据/166目录保持。

- [Git 正式入口解析成本](records/2026-10/2026-10-22-git-selection-cost.md)：[166目录/660次零模型组件诊断](artifacts/2026-10-22-git-selection-cost/README.md)，复用正式入口未获稳定吞吐收益，生产不改；六原scope与90表157001原行完整结算/保持。

- [配置全量验证与准入发现](records/2026-10/2026-10-22-config-admitted-discovery.md)：[166目录两轮实测与九原图](artifacts/2026-10-22-config-admitted-discovery/README.md)，保留完整fresh准入，将保存/恢复约21–23秒降至约14秒；读取20秒通过，10/5秒仍未达，16项正向合同及4/8真实Sol结算。

- [Sources键盘与侧栏焦点](records/2026-10/2026-10-22-source-keyboard-dock.md)：[十张实图](artifacts/2026-10-22-source-keyboard-dock/README.md)，来源/Tool原生Tab、Home/End和整栏焦点链；剪贴板工具观测冲突由真实CtrlV复核，两源正确，零模型/原数据保持。

- [成员流中的语言切换与Sources](records/2026-10/2026-10-22-member-locale-stream.md)：[十张实际截图](artifacts/2026-10-22-member-locale-stream/README.md)，原成员24节真实流中语言切换/来源展开/开合与完成态复制，Sol4/8及原物理/授权/数据结算；未确证新生产问题。

- [离线启动链接与首次连接恢复](records/2026-10/2026-10-22-offline-location-recovery.md)：[十五张实图与原请求/结算](artifacts/2026-10-22-offline-location-recovery/README.md)，Task/Chat自动恢复、跨项目重连和新launcher优先实测；七项控制合同及原数据保持，追加模型配置完整的Sol流式预检2/8、四成员授权副本退休。

- [Sources 导航与权限历史呈现](records/2026-10/2026-10-22-source-entry-navigation.md)：[十张真实页面图](artifacts/2026-10-22-source-entry-navigation/README.md)，来源点击/复制/重开正常；修复历史批准仍显示动作措辞，真实决定槽与退休事实核对，原数据保持。

- [Goal 首页信息层级与默认布局](records/2026-10/2026-10-22-goal-home-hierarchy.md)：[九张真实页面图](artifacts/2026-10-22-goal-home-hierarchy/README.md)，聊天示例紧跟输入，独立持续目标区域说明自动续跑、暂停及预算；中英表单/取消/分栏实测，零模型与原数据保持。

- [同文档事件流断连与恢复](records/2026-10/2026-10-22-native-stream-reconnect.md)：[七张实图、真实断流与原reader](artifacts/2026-10-22-native-stream-reconnect/README.md)，历史/活跃同文档约3秒按当前cursor恢复，原B正文/来源保持；诊断指令判定两项合同通过。

- [成员正文流中刷新与来源恢复](records/2026-10/2026-10-22-live-member-refresh.md)：[十张实图、15次Sol与原reader时段](artifacts/2026-10-22-live-member-refresh/README.md)，B同一消息在整页刷新前后继续流式输出；修正收尾资格与凭据退休耦合，同文档重连仍待验证。

- [启动链接与失效目录发现](records/2026-10/2026-10-22-startup-location-discovery.md)：[13张精选人工图、真实500→200与三项合同](artifacts/2026-10-22-startup-location-discovery/README.md)，修复失效启动根阻断Task链接，复核Goal入口/取消与会话刷新，原152721行保持。

- [成员活动导航身份与朗读名称](records/2026-10/2026-10-22-agent-rail-identity.md)：[20张实图与原始关联描述](artifacts/2026-10-22-agent-rail-identity/README.md)，统一Rail成员身份，名称3937/3948→39、关联描述3943→31；完整原输入在原交接详情可读，双语来源导航实测。

- [活跃成员并发与来源呈现](records/2026-10/2026-10-21-live-member-concurrency.md)：[23张实图与原始读取端](artifacts/2026-10-21-live-member-concurrency/README.md)，29/64次真实流式请求，两成员正文重叠68/66秒；修复私有观察器清理重入，产品未改，同目标侧栏保留实测。

- [正文挂载与Rendering归因](records/2026-10/2026-10-21-render-mount-causality.md)：[16张实图、实际虚拟窗口与成员身份](artifacts/2026-10-21-render-mount-causality/README.md)，15次Main回收对上范围选择，成员正文保留；生产未改，活跃并发/重连仍待验证。

- [当前首页与取消工具呈现](records/2026-10/2026-10-21-home-goal-current-review.md)：[16张人工实图与原始工具事实](artifacts/2026-10-21-home-goal-current/README.md)，修复明确取消被计失败/红色错误，首页Goal与草稿取消实测；90表145033原行保持。

- [权限历史的系统终止语义](records/2026-10/2026-10-21-permission-termination-history.md)：[五张中英文实图、12项合同与完整历史保留](artifacts/2026-10-21-permission-termination-history/README.md)，修复原系统取消显示Reject，原决定/执行/schema不变。

- [新Task成员来源与正文流](records/2026-10/2026-10-21-task-member-stream-review.md)：[12张实图、15次实际Sol和自然Task完成](artifacts/2026-10-21-task-member-stream/README.md)，真实新成员两来源与流中列表/调宽覆盖，生产未改，原141633行源保持。

- [成员真实流与呈现身份](records/2026-10/2026-10-21-member-stream-owner-review.md)：[11张实图、六次实际Sol与精确待机/数据审计](artifacts/2026-10-21-member-stream-owner/README.md)，原20个正文身份观察稳定，生产未改，连续帧/新Task成员仍未完全覆盖。

- [真实交付、变更与只读预览](records/2026-10/2026-10-21-deliverable-completion-review.md)：[30张实图、42项合同及两次真实Sol交付](artifacts/2026-10-21-deliverable-completion/README.md)，修复大结果变更丢失、审批空范围、窄栏Review与无模型预览400。

- [真实交付与取消审批](records/2026-10/2026-10-21-real-deliverable-review.md)：[7张实图、22项合同与完整进程结算](artifacts/2026-10-21-real-deliverable-review/README.md)，修复取消后的残留审批和启动发现，保留两文件交付未达事实。

- [持续目标与交付成果界面](records/2026-10/2026-10-21-goal-deliverable-interface.md)：[16张中英文实图与完整历史保留](artifacts/2026-10-21-goal-deliverable-interface/README.md)，首页持续目标移至输入后、侧栏交付名词区分，明确非空行视觉覆盖缺口。

- [Goal调度的执行需求探测](records/2026-10/2026-10-21-goal-reconciliation-admission.md)：[真实每分钟60次失败归零与全局流式恢复](artifacts/2026-10-21-goal-reconciliation-admission/README.md)，单一计划保留预算耗尽后的已接收输入恢复，41项合同及完整历史保留。

- [持续目标读取的项目权限](records/2026-10/2026-10-21-goal-read-project-authority.md)：[三类真实Goal、六项HTTP合同与五张人工图](artifacts/2026-10-21-goal-read-project-authority/README.md)，修复模型不可用时的持久Goal读取，原90表131156行保持。

- [Markdown分帧替换连续性](records/2026-10/2026-10-21-markdown-batch-continuity.md)：[真实49→1截断、修复后48→50与15张实图](artifacts/2026-10-21-markdown-batch-continuity/README.md)，保留格式失败样本和后台reader原结算。

- [Goal入口与默认布局实测](records/2026-10/2026-10-21-goal-entry-workspace-review.md)：[九张中英文实图与真实单轮目标](artifacts/2026-10-21-goal-entry-workspace-review/README.md)，7次真实Sol请求完整结算，当前入口/来源通过，生产未改。

- [Git暂存区权威读取](records/2026-10/2026-10-21-git-index-authority.md)：[真实漏检/多索引格式与71787输入对照](artifacts/2026-10-21-git-index-authority/README.md)，删除二进制解码、恢复真实内容大小，保留实测成本。

- [推送密钥检查的历史与快照](records/2026-10/2026-10-21-push-secret-snapshots.md)：[中间提交真实拒绝与71757输入前后对照](artifacts/2026-10-21-push-secret-snapshots/README.md)，覆盖历史版本、去重提速并清除错误中的凭据片段。

- [Git启动下限与发布源码](records/2026-10/2026-10-21-git-startup-floor.md)：[1776个真实命令、原生物理与六组对照](artifacts/2026-10-21-git-startup-floor/README.md)，版本输出与仓库查询接近，定位共同创建成本，未改生产。

- [Git可执行路径传递的完整对照](records/2026-10/2026-10-21-git-executable-flow.md)：[四组真实配置、九张人工图与原scope结算](artifacts/2026-10-21-git-executable-flow/README.md)，候选未证明收益已撤回，保留完整性能未达事实。

- [项目身份核验的组件成本](records/2026-10/2026-10-21-project-identity-component-cost.md)：[十个原scope与296项Trace2关联](artifacts/2026-10-21-project-identity-component-cost/README.md)，排除全表扫描/同步rename单一归因，保留完整配置未达状态。

- [短期原生查询作用域](records/2026-10/2026-10-21-native-query-scope.md)：[原149目录交错对照与生命周期](artifacts/2026-10-21-native-query-scope/README.md)，局部17.5/17.9秒降至11.1/11.2秒，完整配置仍未达标，生产未改。

- [Git原生组合与配置发现边界](records/2026-10/2026-10-21-git-native-discovery-batch.md)：[完整149目录八组对照](artifacts/2026-10-21-git-native-discovery-batch/README.md)，整表组合局部减半、隐式合批实际退化，生产未改。

- [网络依赖与开发编辑器安全修复](records/2026-10/2026-10-21-dependency-redirect-hardening.md)：MCP、Hono、重定向及Vite补丁，[14项真实HTTP合同与11张实页](artifacts/2026-10-21-dependency-redirect-hardening/README.md)。

- [成员来源阅读与渲染生命周期](records/2026-10/2026-10-21-member-reading-lifecycle.md)：[21图及真实成员网页流](artifacts/2026-10-21-member-reading-lifecycle/README.md)，六个Sol请求结算，未复现新的Rendering缺陷。

- [持续目标输入反馈](records/2026-10/2026-10-21-goal-form-validation.md)：原生错误本地化、编辑后旧摘要退休与[19张人工页面](artifacts/2026-10-21-goal-form-validation/README.md)。

- [网页工具摘要与Sources阅读](records/2026-10/2026-10-21-web-tool-summary.md)：真实请求地址摘要、展开响应信息与[11张人工实图](artifacts/2026-10-21-web-tool-summary/README.md)。

- [原生helper启动隔离](records/2026-10/2026-10-21-native-launch-isolation.md)：[局部2379次真实命令与完整配置对照、八张实图](artifacts/2026-10-21-native-launch-isolation/README.md)，原性能仍未达标，不交付未完整验证的私有传输。

- [配置物理路径读取成本](records/2026-10/2026-10-21-config-physical-path-cost.md)：[全量交错读取、同一请求原生启动重叠与四张实图](artifacts/2026-10-21-config-physical-path-cost/README.md)，完整保存/恢复仍未达标。

- [真实网页Sources与持续输出](records/2026-10/2026-10-21-web-sources-live-review.md)：共享阅读锚点根因修复及[28张人工实图、真实Sol流与原数据保留](artifacts/2026-10-21-web-sources-live-review/README.md)。

- [Sources阅读边界复核](records/2026-10/2026-10-21-sources-reading-review.md)：[十张实际页面及3665行完整原事实](artifacts/2026-10-21-sources-reading-review/README.md)，明确网页来源覆盖缺口。

- [Goal执行结算后的投影](records/2026-10/2026-10-21-goal-settlement-refresh.md)：共享链路审计与[29ms实际读取、八个流式请求及九张实图](artifacts/2026-10-21-goal-settlement-refresh/README.md)。

- [Goal页面模型选择](records/2026-10/2026-10-20-goal-model-selection-review.md)：首次使用的真实设置、模型选择、[同一目标恢复与Home新建](artifacts/2026-10-21-goal-model-selection-review/README.md)。

- [完整配置保存的关键路径](records/2026-10/2026-10-20-config-critical-path-review.md)：请求持久化/原生启动/清理实际分段与[原物理终态复用验收](artifacts/2026-10-20-config-critical-path-review/README.md)。

- [Goal首次使用与模型恢复](records/2026-10/2026-10-20-goal-first-run-review.md)：缺少模型时的真实静默阻塞修复、[13张实图及同Goal真实恢复](artifacts/2026-10-20-goal-first-run-review/README.md)。

- [Goal预算、暂停与恢复](records/2026-10/2026-10-20-goal-budget-lifecycle-review.md)：长错误弹窗与冲突额度比较修复、[19张实际页面及同Goal六轮证据](artifacts/2026-10-20-goal-budget-lifecycle-review/README.md)。

- [监管命令的启动线程与 Git 包装器](records/2026-10/2026-10-20-process-spawn-thread-cost.md)：[384 次实际命令与线程结算](artifacts/2026-10-20-process-spawn-thread-cost/README.md)，区分主线程响应与完整吞吐，不引入未经全链路证明的新执行路径。

- [配置连续保存与实例初始化](records/2026-10/2026-10-20-physical-comparison-cost.md)：共享目录队列等待环修复、物理读取优化及[17张实图与失败→通过证据](artifacts/2026-10-20-physical-comparison-cost/README.md)。

- [父会话与成员并发阅读](records/2026-10/2026-10-20-parent-member-render-continuity.md)：Sources、Rendering生命周期及[21张实图与审计器修复](artifacts/2026-10-20-parent-member-render-continuity/README.md)。

- [首页Goal的确认边界](records/2026-10/2026-10-20-goal-confirmation-boundary.md)：[10张实图及两个真实有限目标](artifacts/2026-10-20-goal-confirmation-boundary/README.md)，表单确认后才创建会话。

- [普通成员阅读入口的中性名称](records/2026-10/2026-10-20-agent-conversation-label.md)：[中英文侧栏、Sources与Goal页面8张实图](artifacts/2026-10-20-agent-conversation-label/README.md)，记录新发现的草稿关闭残留。

- [调度结果的可见会话身份](records/2026-10/2026-10-20-scheduled-result-visibility.md)：Event及项目Automation的Work结果、版本化历史迁移与[9张实际入口截图](artifacts/2026-10-20-scheduled-result-visibility/README.md)。

- [Sources与成员侧栏当前体验](records/2026-10/2026-10-20-sources-member-review.md)：当前正式前端中的[10张截图和真实直播/完成证据](artifacts/2026-10-20-sources-member-review/README.md)。

- [独立回调的数据库上下文审计](records/2026-10/2026-10-20-independent-callback-context.md)：事件恢复、Session和文件监听的所有权边界与[22例及真实运行](artifacts/2026-10-20-independent-callback-context/README.md)。

- [权限审批与历史的可读呈现](records/2026-10/2026-10-20-permission-readable-review.md)：结构化scope、恢复上下文修复与[17张人工截图](artifacts/2026-10-20-permission-readable-review/README.md)。

- [新Task的真实Goal执行链](records/2026-10/2026-10-20-task-goal-live.md)：只读误审批根因修复、同一Task epoch3自动续跑与[12张截图及结算事实](artifacts/2026-10-20-task-goal-live/README.md)。

- [完整配置保存的日志成本](records/2026-10/2026-10-20-config-log-cost.md)：DEBUG/INFO真实对照、[四张截图和148次原生探针](artifacts/2026-10-20-config-log-cost/README.md)，保留性能失败。

- [配置保存成本与服务商加载反馈](records/2026-10/2026-10-20-config-current-io-cost.md)：真实调用计数、撤回无收益实验与[12张截图及最终加载反馈](artifacts/2026-10-20-config-current-io-cost/README.md)。

- [Task与Mission的Goal入口](records/2026-10/2026-10-20-goal-owner-ui.md)：独立草稿、Mission实跑与[15张截图及同页切换](artifacts/2026-10-20-goal-owner-ui/README.md)。

- [Goal 与真实附件移交](records/2026-10/2026-10-20-goal-attachment-handoff.md)：文件选择、原 Project 归属、宿主菜单与[10张实际截图和持久化事实](artifacts/2026-10-20-goal-attachment-handoff/README.md)。

- [首页草稿与 Goal 创建](records/2026-10/2026-10-20-goal-composer-draft.md)：已有输入、作用域移交与[16张真实截图和两个流式目标](artifacts/2026-10-20-goal-composer-draft/README.md)。

- [按真实开场意图命名会话](records/2026-10/2026-10-20-opening-intent-title.md)：参与者身份、Goal成果标题与[24项合同和实际页面](artifacts/2026-10-20-opening-intent-title/README.md)。

- [内置浏览器中的 Goal 首页复核](records/2026-10/2026-10-20-goal-home-live-review.md)：预算可选说明、[11 张实际截图与自动执行](artifacts/2026-10-20-goal-home-live-review/README.md)。

- [Goal 公开错误合同](records/2026-10/2026-10-20-goal-error-contract.md)：具名错误与共享文档根因、[32 例及实际 SDK/HTTP 证据](artifacts/2026-10-20-goal-error-contract/README.md)。

- [配置读取写回的共享所有权](records/2026-10/2026-10-20-config-read-write-ownership.md)：四个 peer 覆盖失败修复、117 例合同与[真实服务证据](artifacts/2026-10-20-config-read-write-ownership/README.md)。

- [候选插件失败的提交边界](records/2026-10/2026-10-20-candidate-plugin-failure.md)：严格验证与部分成功目录的边界、原canonical保留及全局项目覆盖。

- [候选配置的Provider插件来源](records/2026-10/2026-10-20-candidate-provider-plugins.md)：核对完整候选与实际加载hook的一致性、项目隔离和配置保存。

- [Windows监管管道诊断](records/2026-10/2026-10-20-windows-supervised-stdio.md)：验证标准管道模式的真实启动成本、完整输出与结算。

- [当前配置保存采样](records/2026-10/2026-10-20-config-current-profile.md)：完整目录的读取根因、不可变声明与独立模型投影、98项目实际性能及验收限制。

- [Goal首页说明布局](records/2026-10/2026-10-20-goal-home-copy-layout.md)：追查桌面长说明截断、真实页面复核与入口操作。

- [模型推理选项投影实验](records/2026-10/2026-10-20-model-variant-projection.md)：完整保存未获稳定收益、撤回实验与投影正向回归合同。

- [配置快照工作树边界](records/2026-10/2026-10-20-config-worktree-boundary.md)：已准入身份复用、独立只读发现与真实配置性能。

- [连续写入中的目录读进展](records/2026-10/2026-10-20-catalog-reader-admission.md)：完整请求归因、共享owner入场及原全页面性能验证。

- [原生监管命令的并发压力](records/2026-10/2026-10-20-native-spawn-pressure.md)：真实Process完整结算与主线程启动成本的并发对比。

- [Windows外部函数绑定成本](records/2026-10/2026-10-20-windows-ffi-binding.md)：真实身份/原子文件操作的阶段测量与进程寿命绑定调查。

- [Windows监管直接父查询](records/2026-10/2026-10-20-native-parent-query.md)：原生启动测量、真实父进程合同与完整配置验收。

- [Provider目录可变引用隔离](records/2026-10/2026-10-20-provider-projection-isolation.md)：模型声明与项目投影的深层数据归属。

- [全量配置冷保存CPU剖析](records/2026-10/2026-10-20-config-cold-cpu.md)：区分脚本计算、文件系统与原生进程等待。

- [原生Git监管与目录批处理](records/2026-10/2026-10-20-native-git-cost.md)：真实进程分段、物理命名空间顺序及完整配置保存。

- [候选配置的真实Skill目录](records/2026-10/2026-10-20-candidate-skill-catalog.md)：项目来源误判、同次新增来源/引用及完整保存基准。

- [Goal首页入口与布局](records/2026-10/2026-10-20-goal-home-entry.md)：直接创建真实Chat目标、紧凑首页与人工视觉验收。

- [生命周期与目录租约](records/2026-10/2026-10-20-instance-lifecycle-authority.md)：初始化、refresh/dispose排空与真实subject lease的统一锁序。

- [原始文件目标传递](records/2026-10/2026-10-14-literal-file-targets.md)：主机路径保真、原生编辑器参数与真实进程/界面验收。

- [Sources阅读迭代](records/2026-10/2026-10-14-sources-reading-iteration.md)：多来源展开、长文件身份与准确跳转的单agent真实体验。

- [工作树收敛与 0.1.26 发布](records/2026-10/2026-10-14-release-0.1.26.md)：全部工作树已吸收，五平台与官网已公开；保留联合40分钟超时及补部署回执。

- [侧栏Rendering根因](records/2026-10/2026-10-14-sidebar-render-root.md)：单agent真实流式生命周期、历史修复复核与OpenAPI闭合。

- [Git 源条目写入与单人验收](records/2026-10/2026-10-14-project-metadata-latency.md)：有限暂存、真实链接/文件类型、原子索引、可操作模型提示；47项正向测试及真实桌面闭环。

- [Sources与Rendering复查](records/2026-10/2026-10-14-source-render-review.md)：单agent实际体验、根因修复与截图复验。

- [生产集合委派](records/2026-10/2026-10-14-scheduler-frontier-grants.md)：统一平台/生产包/模板的并发能力及真实重叠验收。

- [通道反馈的当前语言](records/2026-10/2026-10-14-channel-feedback-locale.md)：原错误详情、成功语言冻结与真实配置冲突调查。

- [通道目录与表单当前语言](records/2026-10/2026-10-14-channel-catalog-locale.md)：目录描述协议、真实四状态及编辑器本地化调查。

- [流中成员切换](records/2026-10/2026-10-14-live-member-switching.md)：19条Sol真实失败基线：共享并发入口缺口与取消fence错误；17项契约通过，修复待完成。

- [原生 Git 写入根因](records/2026-10/2026-10-14-project-metadata-latency.md)：修复前真实字节活动、共享期限排查及junction index/dirty语义原证据。

- [完整配置快照替换](records/2026-10/2026-10-14-config-snapshot-replacement.md)：清空已持久化但当前界面旧值残留的共享配置调查。

- [双成员来源与切换](records/2026-10/2026-10-14-dual-member-sources.md)：修复同名成员辨识；15条真实Sol流、21张原图、独立来源与双向阅读恢复。

- [公共URL编辑器保存校验](records/2026-10/2026-10-14-channel-url-validation.md)：原字段约束、真实保存和保留原值的验收调查。

- [网络反馈的当前语言](records/2026-10/2026-10-14-network-feedback-locale.md)：同页切语言、错误摘要和真实保存/删除回填调查。

- [Task持久受理回执](records/2026-10/2026-10-14-task-acceptance-receipt.md)：协调指导及交互回答在持久受理后返回，后台扫描沿原权威继续。

- [Git 源条目读取合同](current/architecture/git-source-entry-enumeration.md)：Git index/ignore与物理entry的唯一枚举，Runtime及Task源数据共享合同。

- [408 保存批准决定与安全升级](records/2026-10/2026-10-14-grant-decision-recovery-408.md)：决定与历史保真修复、版本2安全升级、真实桌面和聚焦验证；按用户要求收尾。

- [代理测试的编辑草稿](records/2026-10/2026-10-14-network-test-draft.md)：在途代理测试、草稿编辑与真实回调所有权调查。

- [活动Task指导与侧栏流式恢复](records/2026-10/2026-10-14-active-task-dock.md)：真实活动协调、成员增量及流中关闭重开验收。

- [命令面板工作项身份](records/2026-10/2026-10-14-palette-item-identity.md)：同名Chat/Work辨识、当前语言类型与真实选择调查。

- [Task成员指导与侧栏流中恢复](records/2026-10/2026-10-14-task-member-guidance.md)：真实Task协调提交、消费与原成员阅读验收。

- [Work体验搜索与归档恢复](records/2026-10/2026-10-14-archive-experience-search.md)：共享experience字段搜索及Mission/Work真实恢复入口调查。

- [成员侧栏实时呈现](records/2026-10/2026-10-14-member-live-rendering.md)：真实已有成员增量、正文与Sources挂载身份调查。

- [归档工作搜索](records/2026-10/2026-10-14-archive-search.md)：既有服务器查询接入、跨分页查找与真实页面验收。

- [407 消息完成与续行退休](records/2026-10/2026-10-14-message-continuation-retirement-407.md)：正常完成同事务退休、真实跨进程与公开错误验收、Sol桌面原图及下一批grant/Question共享边界。

- [首次复制的浏览器观测顺序](records/2026-10/2026-10-14-clipboard-first-observation.md)：区分首次工具交接、页面复制与后续观察的真实顺序。

- [项目元数据慢读取](records/2026-10/2026-10-14-project-metadata-latency.md)：原163秒读取的共享入口、Git/Native阶段资格与根因调查。

- [Sources网页导航与浅色阅读](records/2026-10/2026-10-14-source-navigation.md)：实际网页目标、返回后的阅读所有权与主题资格。

- [定时任务时间语言](records/2026-10/2026-10-14-automation-timestamp-locale.md)：日期/频率的当前语言投影、真实页面及三批正常推送阻塞原件。

- [IPv6 Provider零段位置](records/2026-10/2026-10-14-provider-ipv6-segments.md)：完整地址编码与真实表单冲突调查，Root独立验收。

- [406 原执行者恢复与选项呈现](records/2026-10/2026-10-14-execution-owner-recovery-406.md)：Permission物理权威、55项正向检查、四最终桌面页与49原图；普通Ask退休与Task问题恢复未满足。

- [本地Provider自动标识](records/2026-10/2026-10-14-provider-local-identity.md)：IP/localhost与端口派生、单一表单身份及真实保存调查。

- [命令面板全历史搜索](records/2026-10/2026-10-14-command-search.md)：完整查询、分页、当前可见快捷键与真实Sources入口验收。

- [资源表单反馈位置](records/2026-10/2026-10-14-resource-form-feedback.md)：唯一反馈、16张原图、真实在途收起/换项目与成功安装。

- [本地Skill来源校验](records/2026-10/2026-10-14-skill-source-validation.md)：本地结构输入400合同、10项正向测试与6张真实原图。

- [405 Question恢复与终态反馈](records/2026-10/2026-10-14-task-question-recovery-405.md)：Side重连及Question终态历史修复、六真实页面原证据，Task死亡/存活与Permission共享恢复红态待续修。

- [资源管理反馈](records/2026-10/2026-10-14-resource-feedback.md)：中英短摘要、原诊断/真实请求ID和14张原图；Skill目录500问题单列。

- [Provider 模型摘要](records/2026-10/2026-10-14-provider-model-summary.md)：统一目录数量、摘要和完整模型ID搜索；17张原图及真实读取失败恢复。

- [SQLite 周期回写](records/2026-10/2026-10-14-sqlite-checkpoint.md)：共享连接生命周期、真实回写页数与长历史复制全时段响应。

- [持续目标 UI/UX](records/2026-10/2026-10-14-continuous-goal-ui-ux.md)：三模式统一入口、状态、预算控制和真实桌面验收。

- [404 原始 Git 与 Question 证据](artifacts/2026-10-14-task-git-question-reconnect-404/README.md)：Git基线/read/取消、Question同页草稿与Sol自然问答；24原图和正式回执，保留Task崩溃恢复未满足。

- [相对链接迁移范围与未来树](records/2026-10/2026-10-14-link-relocation-authority.md)：Root独立调查Copy实际链接类型、current/future统一权限与完整整树迁移。

- [Provider Test 在途生命周期](records/2026-10/2026-10-14-provider-test-lifecycle.md)：有效响应跨项目退休修复、并行逐项收敛与22张原图；保留超时窗口局限。

- [长历史分叉耗时](records/2026-10/2026-10-14-fork-latency.md)：真实长引用、运行时采样与原子消息/事件共享机制。

- [404 Task Git 与 Question 重连](records/2026-10/2026-10-14-task-git-question-reconnect-404.md)：Git基线/read/取消、Question同页草稿与Sol自然问答；24原图和正式回执，保留Task崩溃恢复未满足。

- [长正文与来源阅读](records/2026-10/2026-10-14-long-source-reading.md)：36段真实工具/正文、阅读锚点、侧栏和缓存边界验收。

- [Provider Test 的结果事实](records/2026-10/2026-10-14-provider-test-observation.md)：有效模型、当前语言与明确变更归属。

- [当前基线 Sources 阅读](records/2026-10/2026-10-14-source-reading-current-baseline.md)：新隔离运行、真实模型来源、当前页面及逐视图验收边界。

- [Provider 保存与目录观察](records/2026-10/2026-10-14-provider-post-save-observation.md)：已保存事实、后续结果与诊断边界。

- [SQLite 当前基线与自动迁移](records/2026-10/2026-10-14-sqlite-automatic-migrations.md)：旧数据维护、新建版本1、后续事务迁移与备份恢复验收。

- [目录链接浏览与别名目的地](records/2026-10/2026-10-14-directory-target-navigation.md)：Move退休依赖修复、Root独立真实桌面验收与仍待实现的完整浏览/相对迁移合同。

- [删除 MySQL 转换能力](records/2026-10/2026-10-14-remove-mysql-transfer.md)：删除转换实现、三个公开接口及专用测试，保留 SQLite 当前契约。

- [394 原Research Studio历史](artifacts/2026-10-05-connection-workspace-authority/original-research-history-plan-394.md)：原始209来源、真实历史装载和成员侧栏。

- [Explorer 根目录展示](records/2026-10/2026-10-14-explorer-directory-label.md)：规范空目录的当前语言显示、原路径事实和真实页面验收。

- [Capsule 准备与部署权属](records/2026-10/2026-10-14-capsule-preparation-authority.md)：唯一描述输入、原准备能力、终态资源与恢复缺口。

- [401 Dialog关闭名称语言](records/2026-10/2026-10-14-design-dialog-close-locale-401.md)：19语言单源、真实中英普通/全屏关闭与同实例草稿，16张原始截图。

- [Provider 空模型声明保存](records/2026-10/2026-10-13-provider-empty-declarations.md)：字段意图、目录继承与真实保存资格。

- [393 ACP提示结果](artifacts/2026-10-05-connection-workspace-authority/acp-prompt-terminal-plan-393.md)：普通提示、命令、模型错误与结束原因。

- [403 Native关闭收敛](records/2026-10/2026-10-13-native-shutdown-pending-permission-403.md)：统一取消/监听器握手、真实Native正常关闭/重启与5s失败边界，58项正向后台检查。

- [402 独立会话权限批准投影](records/2026-10/2026-10-13-standalone-permission-projection-402.md)：单源pending、canonical时间/正文、完整Board实体标签与拒绝后自然流式答复；真实Main/Side/child/Task审批及Sol允许/拒绝，未验收边界明确。

- [398 表格权限卡片悬停](records/2026-10/2026-10-13-spreadsheet-permission-hover-398.md)：四分发主题修复、真实普通/全屏悬停、中英与浅色对照、明确资格边界。

- [392 委派失败与终态](artifacts/2026-10-05-connection-workspace-authority/delegate-terminal-plan-392.md)：返回消息错误、交接校验及首次终态发布。

- [Config JSONC 诊断与 Provider 反馈](records/2026-10/2026-10-13-config-jsonc-diagnostics.md)：安全producer、真实错误与当前语言反馈。

- [391 历史活动与交接输入](artifacts/2026-10-05-connection-workspace-authority/activity-input-projection-plan-391.md)：真实消息角色、进展与交接上下文的读取合同。

- [397 表格按钮键盘焦点](records/2026-10/2026-10-13-spreadsheet-button-focus-397.md)：原生按钮激活前被夺焦的共性机制与完整消费者审查。

- [进程结算错误屏障](records/2026-10/2026-10-13-process-settlement-barrier.md)：原完整Handle合同、真实原错误与Capsule共享缺口。

- [持续目标重复崩溃与子 Task](records/2026-10/2026-10-13-continuous-goal-repeated-recovery.md)：连续两次真实中断、正式启动恢复和 Mission 子任务计量验收。

- [文件发布后的搜索采集](records/2026-10/2026-10-13-file-search-publication-order.md)：真实并发采集边界、原身份与正向验收。

- [396 表格焦点与读位](records/2026-10/2026-10-13-spreadsheet-focus-scroll-396.md)：隐藏输入焦点的外层滚动根因、完整调用面与真实桌面复核。

- [Provider API Key 配置事实](records/2026-10/2026-10-13-provider-credential-presence.md)：非敏感三态、当前观察与零模型显示。

- [390 执行轮次身份](artifacts/2026-10-05-connection-workspace-authority/execution-actor-identity-plan-390.md)：真实输入、生命周期与成员流式归属。

- [395 稀疏配置层](records/2026-10/2026-10-13-sparse-config-layer-defaults-395.md)：实际文件层默认注入与有效配置继承的根因、影响和单源方案。

- [394 表格权限面板语言](records/2026-10/2026-10-13-spreadsheet-permission-panel-locale-394.md)：标题producer与范围错误派生的当前语言调查和桌面验收。

- [Explorer标签所有者与上传搜索](records/2026-10/2026-10-13-explorer-tab-owner-search.md)：批次完成、跨工具状态和唯一搜索收敛。

- [Native外输出接收端调查](records/2026-10/2026-10-13-native-output-sink-audit.md)：真实管道、逐分支结算和共享生产矩阵。

- [无模型时的 Provider 发现入口](records/2026-10/2026-10-13-provider-discovery-bootstrap.md)：凭据事实、可推理投影与发现恢复。

- [389 成员刷新失败可读性](artifacts/2026-10-05-connection-workspace-authority/child-refresh-retention-plan-389.md)：已有Sources、真实读取错误和重试。

- [393 用户资源与附件归属](records/2026-10/2026-10-13-mcp-user-resource-input-393.md)：空MCP资源与公开Session附件项目绑定的真实输入合同。

- [392 表格无障碍语言](records/2026-10/2026-10-13-spreadsheet-accessibility-locale-392.md)：工作表、侧栏和通知名称的同实例语言订阅与桌面验收。

- [388 参考历史重连身份](artifacts/2026-10-05-connection-workspace-authority/history-render-identity-plan-388.md)：真实完整快照、正文生命周期与侧聊历史稳定性。

- [文件链接条目与回执](records/2026-10/2026-10-13-file-link-entry-contract.md)：终端链接事实、权限与真实移动复制删除。

- [391 表格本地编辑说明](records/2026-10/2026-10-13-spreadsheet-local-edit-guidance-391.md)：编辑寿命、CSV下载提示与同实例布局验收。

- [387 尺寸通知与页面布局](artifacts/2026-10-05-connection-workspace-authority/resize-delivery-plan-387.md)：真实回调归因、共享尺寸实现与实页修复。

- [Explorer操作结果与刷新回执](records/2026-10/2026-10-13-file-operation-outcomes.md)：成员与刷新错误、真实完成事实和并发读取资格。

- [模型数量与服务商搜索计数](records/2026-10/2026-10-13-provider-count-projection.md)：可见集合、复数目录与真实桌面。

- [390 MCP 文件与资源引用](records/2026-10/2026-10-13-mcp-content-boundaries-390.md)：合法空文件、音频附件与资源链接的真实结果和下载验收。

- [386 Sources多文件与刷新实页](artifacts/2026-10-05-connection-workspace-authority/source-reopen-plan-386.md)：当前Sources显示、点击与刷新重开的独立真实模型旅程。

- [385 权限续行消息结算](records/2026-10/2026-10-13-permission-message-settlement-385.md)：物理所有权、完整消息收尾与72项后台合同。

- [文件规则坐标与操作提示](records/2026-10/2026-10-13-file-metadata-feedback.md)：父工作树回执与当前语言事实投影。

- [388 MCP 结构化结果与空资源](records/2026-10/2026-10-13-mcp-structured-result-388.md)：共享物化修复、正式正向测试和真实Sol完整文件恢复验收。

- [Task/Mission 持续目标崩溃恢复](records/2026-10/2026-10-13-continuous-goal-crash-recovery.md)：独立真实 Provider 故障、恢复与修复验收。

- [387 电子表格身份与运行时语言](records/2026-10/2026-10-13-spreadsheet-artifact-identity-387.md)：真实类型/菜单复现、同工作簿语言切换与编辑CSV验证。

- [389 电子表格全屏弹层](records/2026-10/2026-10-13-spreadsheet-fullscreen-popups-389.md)：单实例弹层宿主、菜单关闭归属、真实桌面与编辑导出验收。

- [Venice 用量与共享后台停机](records/2026-10/2026-10-13-venice-stream-usage.md)：唯一适配器计量、共享取消顺序与真实视觉/进程证据。

- [上下文压缩压力测试](records/2026-10/2026-10-13-compaction-stress.md)：1,260次真实请求；修复读页挤掉来源索引，72项契约通过；五轮Luna压缩动作0/5，保留全部失败、原文与工具证据。

- [Provider 地址编辑合同](records/2026-10/2026-10-13-provider-address-intent.md)：真实无效保存根因、显式地址意图与双语验收。

- [384 权限续行消息恢复调查](records/2026-10/2026-10-13-permission-message-recovery-384.md)：同消息过早完成与真实活跃peer消息被改写的两个失败合同。

- [Explorer批量文件操作](records/2026-10/2026-10-13-explorer-copy-convergence.md)：成功回执、根目标准入与真实API根保护。

- [持续目标独立测试与修复](records/2026-10/2026-10-13-continuous-goal-review.md)：独立 agent 审计、恢复路径与正向回归。
- [持续目标独立存储审计](records/2026-10/2026-10-13-continuous-goal-independent-audit.md)：归档范围冲突与保留历史删除的修前复现和修后合同。
- [持续目标独立复核证据](artifacts/2026-10-13-continuous-goal-review/README.md)：独立及主 agent 日志、受控流式跨进程恢复。

- [383 完整工具结果与来源恢复](records/2026-10/2026-10-13-source-result-commit-383.md)：原子结果提交、成功回执恢复、真实OS断点与实页未完成边界。

- [385 能力搜索请求元数据](records/2026-10/2026-10-13-capability-request-metadata-385.md)：共享搜索事务保留不可变请求，覆盖重放、跨进程及多项目。

- [383 投影工具大结果授权](records/2026-10/2026-10-13-projected-output-authority-383.md)：三个结果适配器的真实授权传递与完整输出保存。

- [386 全屏产物菜单键盘循环](records/2026-10/2026-10-13-artifact-fullscreen-menu-386.md)：依赖祖先遍历根因、单一补丁与双语真实桌面验证。

- [384 产物工具栏忙碌焦点](records/2026-10/2026-10-13-artifact-action-focus-384.md)：真实产物复制与下载的键盘连续操作。

- [项目文件点段身份](records/2026-10/2026-10-13-file-alias-identity.md)：词法归属、草稿导航与真实 Git 差异。

- [Chat、Task、Mission 持续目标模式](records/2026-10/2026-10-13-continuous-goal-mode.md)：现状、授权与轮次、预算合同、实施和验收。
- [持续目标验收证据](artifacts/2026-10-13-continuous-goal-mode/README.md)：真实多轮、终态重开、用量与桌面截图。

- [用量时间桶键盘详情](records/2026-10/2026-10-13-usage-keyboard-details.md)：真实不可达基线、成熟集合与双语详情交互。

- [382 网页读取的语义空白保真](records/2026-10/2026-10-13-webfetch-text-fidelity-382.md)：真实HTTP合同、Sol流式读取和桌面工具正文验证。

- [382 工具结果恢复断点](records/2026-10/2026-10-13-source-result-recovery-382.md)：两种授权模式的来源丢失与成功结果误判证据，生产修复待继续。

- [用量自然周期、时间桶与控件生命周期](records/2026-10/2026-10-13-usage-time-boundaries.md)：半小时/午夜夏令时统计与连续键盘操作。

- [381 PDF 文档链接](records/2026-10/2026-10-13-pdf-links-381.md)：共享阅读器的真实网页引用与内部目的地体验。

- [381 Sources 并发持久化](records/2026-10/2026-10-13-source-persistence-381.md)：规范来源唯一性、消息归属与事务发布。

- [模型列表键盘前缀导航](records/2026-10/2026-10-13-model-keyboard.md)：可见模型名称与键盘导航的一致性。

- [清除操作的焦点与保存语义](records/2026-10/2026-10-13-clear-intent.md)：共享搜索控件和代理认证清空的真实前后复核。

- [文件完整字节的文本准入](records/2026-10/2026-10-13-file-text-admission.md)：非法UTF-8与二进制可编辑风险的完整字节验证。

- [Composer 可见模型名称搜索](records/2026-10/2026-10-13-composer-model-search.md)：真实名称搜索失败与单一选项投影修复。

- [持续迭代首批：代理认证原值](records/2026-10/2026-10-13-iteration-proxy-credentials.md)：并行根因调查、原值保真与本地真实传输验收。

- [380 长行读取的 Unicode 边界](records/2026-10/2026-10-13-text-unicode-boundary-380.md)：并行调查、完整字符输出与真实读取验证。

- [379 网页转换链接目标](records/2026-10/2026-10-13-source-link-base-379.md)：保留原网页基址，修复网页引用误开本地文件。

- [378 网页来源字符编码](records/2026-10/2026-10-13-source-charset-378.md)：修复真实中文网页的来源标题和正文乱码。

- [377 语言资源与启动失败](records/2026-10/2026-10-13-locale-bootstrap-377.md)：嵌套页面资源定位与真实失败诊断。

- [376 前端资源快照](records/2026-10/2026-10-13-ui-resource-snapshot-376.md)：重建后保留运行中页面资源，真实私有构建替换与保存验收。

- [375 附件原名与图片引用](records/2026-10/2026-10-13-attachment-display-375.md)：同名附件、图片/PDF呈现，补齐正文图片链接及12图验收。

- [374 项目文件引用身份](records/2026-10/2026-10-13-source-file-identity-374.md)：绝对/相对引用共用草稿、附件文本只读边界与九图真实验收。

- [Dependabot全部升级与测试兼容](records/2026-10/2026-10-13-dependabot-upgrades.md)：十项PR、共享AI SDK图和隔离验收。
- [Dependabot界面验收证据](artifacts/2026-10-13-dependabot-upgrades/README.md)：编辑保存与真实工具发布的时间线截图。

- [CI workflow与依赖修复](records/2026-10/2026-10-12-ci-workflow-dependencies.md)：发布步骤契约、五项审计依赖链与真实远端验收。

- [350 长消息重排阅读位置](records/2026-10/2026-10-12-main-transition-350.md)：段落锚点、宽度恢复与键盘输入优先。

- [0.1.25 更新日志补全](records/2026-10/2026-10-12-release-notes-completeness-0.1.25.md)：按上个公开版本核对产品变化，纠正候选差分与单版页面缺失。

- [349 分散网页来源与长子会话](records/2026-10/2026-10-12-child-history-349.md)：37段真实正文跨缓存数量边界，保留主会话阶段交接跳位线索。

- [348 多来源子侧栏](records/2026-10/2026-10-12-child-dense-348.md)：66条真实来源与同名文件复制控件消歧。

- [347 连续来源目录密度](records/2026-10/2026-10-12-source-context-347.md)：同文件连续命中共享目录说明，保留不同路径分界。

- [0.1.24 / 0.1.25 发布与 Issue 40](records/2026-10/2026-10-12-release-0.1.24.md)：正式版本、Issue回复、联合超时与独立官网补部署回执。

- [346 多来源流式复制反馈](records/2026-10/2026-10-12-source-dense-live-346.md)：实际文本值稳定时保留复制反馈，真实流式对照。

- [Issue 40：Parallel Search MCP 示例](records/2026-10/2026-10-12-parallel-search-issue-40.md)：中英文可选配置与真实匿名搜索/抓取验收。

- [345 活动执行批次](records/2026-10/2026-10-12-activity-occurrence-345.md)：按真实接收批次修复多余Pending活动。

- [344 子侧栏来源复制](records/2026-10/2026-10-12-source-copy-344.md)：完整位置复制与真实子会话阅读复核。

- [343 错误详情复制](records/2026-10/2026-10-12-error-copy-343.md)：原生按钮单击与键盘激活，真实页面对照。

- [342 流式错误展示](records/2026-10/2026-10-12-provider-stream-error-342.md)：真实过载包的可读摘要、诊断详情与非重放终态。

- [341 Skill调用入口](records/2026-10/2026-10-12-skill-loader-341.md)：通用loader直接可用，精确Skill范围由轮次授权持有。

- [340 Skill文件分页](records/2026-10/2026-10-12-skill-page-340.md)：统一分页计数、字节上限与续读事实。

- [339 工具参数保真](records/2026-10/2026-10-12-tool-literal-339.md)：由字段schema决定原始类型与转换。

- [338 读取范围与数量](records/2026-10/2026-10-12-read-facts-338.md)：区分实际文本、目录和二进制结果。

- [337 工具错误正文](records/2026-10/2026-10-12-error-literal-337.md)：保留路径与多行诊断原文。

- [336 读取工具摘要](records/2026-10/2026-10-12-read-summary-336.md)：真实结果名称与Sources一致。

- [335 附件来源名称](records/2026-10/2026-10-12-attachment-source-name-335.md)：保留原名和精确只读定位。

- [334 PDF来源文字选择](records/2026-10/2026-10-12-pdf-selection-334.md)：复用当前阅读器支持原文选择。

- [333 空文本来源与附件预览](records/2026-10/2026-10-12-text-preview-empty-333.md)：区分成功空内容和正在加载。

- [332 PDF文件来源阅读](records/2026-10/2026-10-12-pdf-source-332.md)：复用已有阅读器查看真实PDF来源。

- [331 图片解码失败](records/2026-10/2026-10-12-image-failure-331.md)：共享预览失败与恢复体验。

- [330 文件来源图片查看](records/2026-10/2026-10-12-source-image-330.md)：图片来源查看与引用恢复。

- [329 子会话来源后续生成](records/2026-10/2026-10-12-child-live-329.md)：提前进入来源区观察真实流式正文。

- [328 真实子会话复查](records/2026-10/2026-10-12-child-render-328.md)：Sources与正文流式渲染的当前证据。

- [327 窄侧聊与分隔条](records/2026-10/2026-10-12-source-narrow-327.md)：真实来源读位复核与范围、拖动命中修复。

- [326 来源 URL 可读文字](records/2026-10/2026-10-12-source-url-display-326.md)：保留真实导航的显示层改进。

- [325 来源与附件字节边界](records/2026-10/2026-10-12-source-utf8-325.md)：完整 UTF-8 前缀的统一解码。

- [324 来源纯文本](records/2026-10/2026-10-12-source-text-324.md)：字符实体与正文结构的统一提取。

- [323 来源正文媒体类型](records/2026-10/2026-10-12-source-mime-323.md)：HTML/XHTML实际正文与来源标题的一致性。

- [322 早段正文读取](records/2026-10/2026-10-12-worker-narration-322.md)：保留已结算来源边界的统一Part证据目录。

- [321 真实子侧栏持续输出](records/2026-10/2026-10-12-source-child-stream-321.md)：回到产品Task的真实流式来源与正文。

- [320 长文件来源密度](records/2026-10/2026-10-12-source-density-320.md)：窄侧栏中的长路径与同名文件辨识。

- [319 搜索命中来源](records/2026-10/2026-10-12-search-sources-319.md)：直接打开搜索命中的文件行。

- [318 搜索结果边界](records/2026-10/2026-10-12-search-framing-318.md)：特殊文件名与命中文本的机器协议。

- [317 空正文成员契约](records/2026-10/2026-10-12-source-text-membership-317.md)：真实HTTP空text与已撤回正文的区别。

- [316 子会话补全顺序](records/2026-10/2026-10-12-source-read-order-316.md)：首次读取、来源更新与真实删除观察的接管。

- [315 子会话 Part 成员关系](records/2026-10/2026-10-12-source-part-membership-315.md)：来源与文字撤回后的权威补全。

- [314 子会话删除合并](records/2026-10/2026-10-12-source-removal-314.md)：补全删除与旧实时消息的成员关系。

- [313 子会话终态合并](records/2026-10/2026-10-12-source-settlement-313.md)：持久化终态和实时片段的权威关系。

- [312 来源侧栏渲染调查](records/2026-10/2026-10-12-source-render-312.md)：当前真实流式正文与来源更新。

- [311 来源文件身份](records/2026-10/2026-10-12-source-identity-311.md)：文件名空白、分隔符与真实来源打开。

- [来源路径关系310](records/2026-10/2026-10-12-source-path-310.md)：检查POSIX大小写、Windows分隔符和来源文件归属。

- [来源信息层级309](records/2026-10/2026-10-12-source-hierarchy-309.md)：无标题来源与标题/站点修饰层级调查。

- [子会话来源308](records/2026-10/2026-10-12-child-source-308.md)：完整当前真实Task历史的子面板与阅读返回调查。

- [窄侧聊来源307](records/2026-10/2026-10-12-source-side-307.md)：真实多来源在窄Dock中的层级和流式阅读复核。

- [多来源层级306](records/2026-10/2026-10-12-source-group-306.md)：检查真实多来源的分组、直接链接与阅读操作。

- [SSE压缩305](records/2026-10/2026-10-12-sse-compression-305.md)：修复旧运行时流式解压，真实传输减少95.38%，保持Sources与完整文字恢复。

- [完整流式字段304](records/2026-10/2026-10-11-field-value-304.md)：修复迟到订阅缺字，79 项聚焦检查及真实 Sources/流式返回验收；继续优化实测 53 MB 传输开销。

- [返回正文缺字根因303](records/2026-10/2026-10-11-return-input-303.md)：完整 9714 条输入证明 HTTP 游标跨过未落盘的 7 字符，诊断撤除并正常页面复核，共享修复待继续。

- [生成期间来源返回302](records/2026-10/2026-10-11-active-return-302.md)：两次真实流式返回复核，Sources 位置保持；捕捉第二节瞬时拼接异常，后续继续根因取证。

- [完整快照回放修复301](records/2026-10/2026-10-11-replay-snapshot-301.md)：Task/Session 统一保留最新完整状态，修复历史空正文覆盖；21 项后端回归及真实流式和来源视觉复核。

- [完整渲染观察300](records/2026-10/2026-10-11-render-lifetime-300.md)：完整子侧栏流式稳定观察，复现主会话快照被旧live回放覆盖并开展共享边界审计。

- [工具失败摘要299](records/2026-10/2026-10-11-tool-failure-299.md)：共享结构化failure展示，修复404行误显示markdown，真实原Task复核。

- [子侧栏实时298](records/2026-10/2026-10-11-live-child-298.md)：真实来源与正文生成观察，Provider/Task闭合；保留采样上限与原闪烁待查边界。

- [会话点击297](records/2026-10/2026-10-11-activation-297.md)：真实事件确定滚动时的命中抑制，修复已呈现行的Open/工具/来源交互。

- [来源原文读位296](records/2026-10/2026-10-11-payload-reading-296.md)：修复子侧栏关闭返回后原文跳回开头，真实 Dock/工具/对话/格式返回复核。

- [布局通知295](records/2026-10/2026-10-11-resize-review-295.md)：真实回调记录将复现通知归因到虚拟列表测量；诊断全部移除并复核正常 Sources/Dock。

- [正文流式294](records/2026-10/2026-10-11-stream-reading-294.md)：真实六节正文完成，Sources与回读段落在持续生成时稳定；六次Provider流式正常闭合。

- [实时来源293](records/2026-10/2026-10-11-source-live-293.md)：真实Sources追加阅读及限流错误分层显示；原模型预算失败和未验边界保留。

- [Task返回292](records/2026-10/2026-10-11-task-return-292.md)：修复工具展示状态丢失和选中对象字段残留导致的子侧栏阅读跳动，真实成员/跨项目/整Dock返回通过。

- [来源返回291](records/2026-10/2026-10-11-source-return-291.md)：Sources跨项目对话返回时保留展开与读位，主对话和侧聊引用真实复核。

- [真实差异阅读290](records/2026-10/2026-10-11-diff-review-290.md)：持久产物独立于模型配置读取，双栏键盘/折叠/语言及暗色样式修复，原Provider失败保留。

- [编辑器语言289](records/2026-10/2026-10-11-editor-locale-289.md)：修复当前文案/编辑器名称切换，真实查询、阅读锚点、草稿和Undo保留。

- [文件来源288](records/2026-10/2026-10-11-source-file-288.md)：文件来源只读状态和内置查找可读性修复，真实深浅主题复核。

- [复制反馈287](records/2026-10/2026-10-11-clipboard-feedback-287.md)：完整工具复制与成功反馈真实复核，失败与交付名称验收边界留存。

- [工具内容操作286](records/2026-10/2026-10-11-tool-payload-286.md)：补足操作对象和格式查看行为，中英文真实子侧栏验收。

- [当前子侧栏285](records/2026-10/2026-10-11-child-review-285.md)：已有成员Sources、工具与阅读返回的真实历史页面复核。

- [工具长标题284](records/2026-10/2026-10-11-tool-caption-284.md)：延迟状态的标题字节投影保留真实目标，13项后端与真实UI验收。

- [来源域名283](records/2026-10/2026-10-11-source-provenance-283.md)：长章节截断下保留可见网站身份，单agent真实页面复核。

- [搜索诊断275](records/2026-10/2026-10-10-search-diagnostic-275.md)：共享MCP完整结果/类型错误与Exa单一搜索路径，当前正向协议和真实页面验收。

- [当前来源流式274](records/2026-10/2026-10-10-source-stream-274.md)：真实五来源/摘录和生成中尾部重开，搜索意图不匹配与Exa诊断字段丢失线索留存。

- [工具身份273](records/2026-10/2026-10-10-tool-identity-273.md)：修复来源旁短工具名被长URL压缩，共享工具行空间与真实页面复核。

- [当前子 Dock Sources272](records/2026-10/2026-10-10-child-source-272.md)：真实三来源详情、成员和整 Dock 阅读720保持，完整历史资格与13核心表保管。

- [生成侧聊271](records/2026-10/2026-10-10-side-live-271.md)：实际stream结束前partial关闭重开，前缀/阅读2178.4与来源保持，8EOF/Native0及原边界保留。

- [来源标题270](records/2026-10/2026-10-10-source-title-270.md)：native Markdown发布者标题修复，新Sol真实标题/Tooltip与原全文保管，20断言/5EOF/Native0。

- [侧聊Sources269](records/2026-10/2026-10-10-side-source-269.md)：真实三来源/完成态阅读686.4保持，发现Markdown标题缺失，10EOF/Native0与实时阶段/收尾偏差保留。

- [Windows文件引用268](records/2026-10/2026-10-10-source-link-268.md)：修复明确drive代码路径语法，真实两种路径定位27/Source27–37，5EOF/Native0、未触发交互与收尾余量偏差保留。

- [明确文件引用267](records/2026-10/2026-10-10-source-link-267.md)：新真实Sol三种引用打开/位置1与整文件实际通过，裸code保留，5EOF/原Native0，无生产改动。

- [正文文件引用266](records/2026-10/2026-10-10-source-link-266.md)：实际basename链接404与正常Source对照，修正过度自动动作，普通code/范围和整文件真实复核。

- [整文件来源265](records/2026-10/2026-10-10-source-whole-265.md)：真实Sol范围→整文件旧band修复，单一effect与阅读保持/反向切换，6EOF/Native0。

- [隐藏来源定位264](records/2026-10/2026-10-10-source-range-264.md)：修复共享编辑器提前settle，真实重开/同引用定位206及用户阅读resize保持，原失败保留。

- [只读来源263](records/2026-10/2026-10-10-source-range-263.md)：修复共享键盘焦点入口，真实搜索/Tab/重复定位；整Dock重开仍失败，继续根因修复。

- [文件范围262](records/2026-10/2026-10-10-source-range-262.md)：当前Sol真实两条read范围/目录外只读定位与同文件切换，6EOF/原Native0，反复激活待补。

- [文件来源261](records/2026-10/2026-10-10-source-file-261.md)：Read file/实际README打开与原位返回，去掉Source Tooltip重复身份，单agent真实验收。

- [Sources日期260](records/2026-10/2026-10-10-source-date-260.md)：Tooltip显示本地化出版日、保留原日期精度与事实，真实中英文页面复核。

- [主Sources阅读259](records/2026-10/2026-10-10-source-reading-259.md)：五来源/5211字符摘录与原网页往返，阅读2016保持/Native0；原生预览及宽矩阵仍待。

- [真实停止258](records/2026-10/2026-10-10-stream-stop-258.md)：主动Stop保留835字/后续683字与Sources，9EOF加1真实取消/Native0；Stopped文案与历史视觉复核。

- [待命退出257](records/2026-10/2026-10-10-occurrence-shutdown-257.md)：精确取消对象保留已结束输入，真实Sol退出与新进程历史仍三个idle，来源/导航完整；32数据检查、两次Native0。

- [逐输入状态256](records/2026-10/2026-10-10-occurrence-status-256.md)：普通会话载入/历史/重连按原生命周期收敛，真实三轮旧idle/新running/结束重开三个idle；Sources复核、11EOF/Native0，宽矩阵仍待。

- [真实生成阅读255](records/2026-10/2026-10-10-main-live-reading-255.md)：运行中暂停往返/末尾跟随/暗色Sources实际通过，9EOF/Native0；发现旧输入Running与重复活动行，继续共享修复。

- [Task主阅读254](records/2026-10/2026-10-10-task-main-reading-254.md)：两轮真实来源返回偏移保留，消息锚点持续恢复后978/明确末尾1302保持，历史Sources标题/域名复核与三次Native0。

- [主阅读返回253](records/2026-10/2026-10-10-main-reading-position-253.md)：来源/正文/明确跟随真实保持，Main唯一状态/消息锚点恢复、7EOF/Native0；共享矩阵待补。

- [真实正文/Sources252](records/2026-10/2026-10-10-text-part-time-live-252.md)：新Sol同Part真实70.384秒/三条来源/7EOF与Native0，主会话返回360→末尾失败保留并继续修复。

- [正文片段时间251](records/2026-10/2026-10-10-text-part-time-251.md)：自然结束保留真实start，生产后端24项/108断言与最终五项通过；原失败和夹具/匹配器故障保留。

- [子Dock历史250](records/2026-10/2026-10-10-child-dock-review-250.md)：真实三条来源/完成1m1s与1m15s、成员/列表/整Dock阅读1008保持、Native0与原保管失败；实时范围待明确。

- [完成耗时249](records/2026-10/2026-10-10-completion-duration-249.md)：完成后固定1m9s/真实69809ms、整Dock重开保持；当前执行时钟映射、原类型失败和未验子Dock范围保留。

- [流式 Markdown 248](records/2026-10/2026-10-10-streaming-markdown-248.md)：生成途中列表直接呈现格式，真实Working首段/编号/粗体与来源，原Native0；终态布局与未验收范围保留。

- [共享正文前缀247](records/2026-10/2026-10-10-streaming-prefix-247.md)：修复运行中关闭侧栏丢前文，31项正向后端检查、真实Sol恢复/持久前缀/空输入及两次Native0。

- [Side运行返回246](records/2026-10/2026-10-10-side-stream-return-246.md)：两次真实prefix丢失与共同恢复横审；原请求归属草稿清理已修并实跑，backend前缀仍待修。

- [Sources摘录调查245](records/2026-10/2026-10-10-source-excerpt-245.md)：原Tool/canonical一致，新真实远端响应已有缺字，当前本地codec忠实保留；不伪造补字。

- [Side提交显示244](records/2026-10/2026-10-10-side-submitted-draft-244.md)：真实接受后收起重复草稿，阅读区280→466px，Source流式阅读/结束输入恢复与Native0已复核。

- [Side真实正文流式243](records/2026-10/2026-10-10-side-render-live-243.md)：真实partial帧取得、accepted草稿重复占位；原Native固定期限1失败与完整退役分别保留。

- [最新Sources流式242](records/2026-10/2026-10-09-source-stream-242.md)：新Sol真实Sources8/Side引用6与来源位置保持，11stream EOF/Native0；限定帧未扩大为全Rendering。

- [中文深色Sources241](records/2026-10/2026-10-09-source-dark-241.md)：修复外层参考历史重开默认折叠，原摘要可见3107/outer531保持，ChineseDark实测Native0。

- [Side阅读空间240](records/2026-10/2026-10-09-side-composer-240.md)：修复共享输入框布局失效，真实空框199→72px、Sources阅读区增加127px，Native0闭合。

- [Side历史/状态/位置239](records/2026-10/2026-10-09-side-history-owner-239.md)：修复三处Side读取/重开问题，45数据检查与真实Source/位置720/Native0复核，原失败保留。

- [真实流式阅读238](records/2026-10/2026-10-09-source-stream-review-238.md)：真实Sources阅读保持/八段正文完成；Side重开发现actor drift，原失败和9次Sol EOF/Native0分别保留。

- [来源后的失败提示237](records/2026-10/2026-10-09-source-failure-visibility-237.md)：共享正文错误修复，真实Sources尾部英文/中文深色前后实测，完整历史与Native0闭合。

- [真实会话阅读236](records/2026-10/2026-10-09-source-live-reading-236.md)：真实16条Sources已产生，固定12次请求预算耗尽，最终正文与流式视觉验收未达成；保留原失败与完整闭合证据。

- [摘要阅读位置235](records/2026-10/2026-10-09-source-excerpt-position-235.md)：shared阅读位置修复，excerpt/group/whole Dock及成员往返1636保持，中文深色实测闭合。

- [侧栏关闭焦点233](records/2026-10/2026-10-09-dock-dismiss-focus-233.md)：关闭后接续真实header，File显式依赖修复看板回拉；英文/中文深色实测闭合。

- [工具标签焦点232](records/2026-10/2026-10-09-tool-tab-focus-232.md)：Delete关闭、成功接续及File确认取消恢复，英文/中文深色真实验证。

- [真实共享文本流式231](records/2026-10/2026-10-09-render-stream-231.md)：单agent新Sol回复、Source与阅读滚动实际验收。

- [原网页来源体验230](records/2026-10/2026-10-09-source-url-experience-230.md)：单条直接引用；原自然网页/文件实际打开，切换、重开及中文深色复核，网页after截止失败保留。

- [浏览器标签生命周期229](records/2026-10/2026-10-09-browser-tab-lifecycle-229.md)：工具切换丢失草稿的真实寿命调查。

- [浏览器可用性228](records/2026-10/2026-10-09-browser-availability-228.md)：真实空白反馈与复制结果核查。
- [共用菜单227](records/2026-10/2026-10-09-menu-surface-227.md)：同一菜单renderer和两个互斥宿主呈现。
- [工作树读取226](records/2026-10/2026-10-09-worktree-reader-226.md)：真实工作树模型耦合调查及精确只读入口修复。
- [VCS and Sources225](records/2026-10/2026-10-09-vcs-source-225.md): exact Git-reader authority and actual source-operation experience.

- [Client language224](records/2026-10/2026-10-09-local-language-224.md): client locale persistence and actual Chinese/dark source recovery.

- [Sources and loaded-file reload223](records/2026-10/2026-10-09-source-reload-223.md): current real-source disclosure and reload failure/recovery investigation.

- [File read recovery222](records/2026-10/2026-10-09-file-read-recovery-222.md): concise current failure, complete diagnostics and actual same-source retry recovery.

- [File Sources221](records/2026-10/2026-10-09-source-files-221.md): actual same-name file sources, visible path identity and real file opening.

- [Sources navigation220](records/2026-10/2026-10-09-source-navigation-220.md): real source activation and retained conversation reading context.

- [Child Tool Sources219](records/2026-10/2026-10-09-child-tool-sources-219.md) and [actual scope](artifacts/2026-10-05-connection-workspace-authority/child-tool-sources-219/README.md): current original child Dock Tool/Sources/return inspection with complete canonical history; no Task rearm or model delegation.

- [Current Sol Side Chat218](records/2026-10/2026-10-09-current-sol-side-chat-218.md) and [actual scope](artifacts/2026-10-05-connection-workspace-authority/current-sol-side-chat-218/README.md): complete paired provider/model admission and current real streaming Sources/Side Chat qualification; original failures and remaining matrix explicit.

- [Historical Tool read217](records/2026-10/2026-10-09-historical-tool-read-217.md) and [actual scope](artifacts/2026-10-05-connection-workspace-authority/historical-tool-read-217/README.md): canonical message/Part GET identity admission, cold full output and project isolation contracts; current real page qualification recorded in scope.

- [Deferred Tool error216](records/2026-10/2026-10-09-deferred-tool-error-216.md) and [actual scope](artifacts/2026-10-05-connection-workspace-authority/deferred-tool-error-216/README.md): local resource error ownership and complete-result admission; original whole-card failure retained, current visual and native qualification recorded in scope.

- [Focused subtree215](records/2026-10/2026-10-09-focused-subtree-coordination-215.md) and [actual evidence](artifacts/2026-10-05-connection-workspace-authority/tool-focus-lifetime-215/README.md): real native stack locates Solid replace/reinsert focus loss, existing patched-dependency repair preserves ordered Source/Tool Tab; fresh21502 native0, original deadline1/Tool400 retained, broader matrix explicit.

- [Sources keyboard continuity214](records/2026-10/2026-10-09-source-keyboard-continuity-214.md) and [real scope evidence](artifacts/2026-10-05-connection-workspace-authority/source-keyboard-continuity-214/README.md): focused virtual item retention and shared native reading input, actual Source End/Home and caret qualified; Tool Tab focus remains unmet, all original failures retained, whole history/native0 closed.

- [Long transcript End212/213](records/2026-10/2026-10-09-long-transcript-end-follow-212-213.md) and [actual fix evidence](artifacts/2026-10-05-connection-workspace-authority/transcript-end-follow-213/README.md): explicit follow request survives virtual tail measurement; real long streaming, local Tool End and caret reviewed,8 streamed200/EOF/native0. Original212 UI and503 qualification failures retained; other caller visual matrix remains open.

- [Native Ctrl Home/End211](records/2026-10/2026-10-09-transcript-control-home-end-211.md) and [real before/after](artifacts/2026-10-05-connection-workspace-authority/transcript-control-home-211/README.md): shared modifier recognition fixes native navigation being pulled back or failing to rearm; actual Main/child/caret reviewed, original failures retained, native scope naturally0.

- [Current Sol streamed Sources210](records/2026-10/2026-10-09-current-sol-streaming-sources-210.md) and [actual evidence](artifacts/2026-10-05-connection-workspace-authority/source-streaming-210/README.md): complete paired authority/model admission, actual10 streamed200/settledEOF, genuine singleChat Source reading and pause/resume/growth/return; original missed windows preserved, foreground/native/pair naturally0.

- [Sub-agent Open observation209](records/2026-10/2026-10-09-subagent-open-investigation-209.md) and [real evidence](artifacts/2026-10-05-connection-workspace-authority/subagent-open-audit-209/README.md): screen-outside locator observation reproduced, actual visible pointer/keyboard opening qualified; tool event chronology remains unknown, no speculative product change, native scope naturally closed.

- [Visible web-source identity208](records/2026-10/2026-10-09-visible-source-host-208.md) and [real page evidence](artifacts/2026-10-05-connection-workspace-authority/source-reading-audit-208/README.md): canonical URL host visible beneath expanded titles; genuine light/dark Sources, keyboard Tooltip and real destination tab reviewed, native scope naturally closed; card Open observation remains unclassified.

- [Sub-agent reading continuity206/207](records/2026-10/2026-10-09-subagent-reading-position-206-207.md) and [actual evidence](artifacts/2026-10-05-connection-workspace-authority/subagent-reading-position-206/README.md): canonical scoped viewport handoff and layout-aware restoration; genuine Sources top, middle, All agents and Dock reopening visually reviewed; original failed scenes retained and both native scopes naturally closed.

- [Reader/helper observation126](records/2026-10/2026-10-08-reader-helper-observation.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/reader-helper-observation-126/README.md): single safe reader cause/helper attempt pipeline; focused local contracts passed, integrated types0 after preserved fixture failure;125 original failure and cause UNKNOWN preserved.

- [Complete conversation identity121](records/2026-10/2026-10-08-conversation-message-identity.md) and [fresh125](artifacts/2026-10-05-connection-workspace-authority/child-message-identity-125/README.md): full real identity window and shared parser; backend12/81/service22/58 and real desktop Sources qualified, original all-EOF oracle failure retained.

- [Genuine child identity124 before](records/2026-10/2026-10-08-child-message-identity-before.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/child-live-identity-124/README.md): actual7/6 public identity omission, later10/10 and completed Task; private supervision failure retained, full owned scope closed, pending/download acceptance unmet.

- [Embedded expert squad search123](records/2026-10/2026-10-08-embedded-search-generation.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/dynamic-search-generation-plan-123.md): canonical embedded plus payload identities own one reviewed localization projection;11 focused contracts/types passed, original baselines retained.

- [256k compaction window and stable Task anchor](records/2026-10/2026-10-08-compaction-window-and-task-anchor.md): explicit longer-context configuration and shared repeated/incremental checkpoint reconstruction repair; original failed Task remains immutable.

- [Live Tool payload viewport119 Recall](artifacts/2026-10-05-connection-workspace-authority/live-tool-payload-viewport-plan-119.md): genuine11901 Sources/answer complete; large live-preview viewport after still unmet.

- [Independent large-file11902 plan](artifacts/2026-10-05-connection-workspace-authority/live-tool-payload-viewport-119/large-input-live-plan-11902.md): original900s failure retained, actual300-item partial file and completed Tool effects; Task completion and live viewport unmet, owned scope closed.

- [Child Sources spacing120 Recall](artifacts/2026-10-05-connection-workspace-authority/child-source-spacing-plan-120.md) and [real evidence](artifacts/2026-10-05-connection-workspace-authority/child-source-spacing-120/README.md): child inner inset16→8, genuine wide/narrow Source titles and boundaries reviewed; both credentialless scopes closed and original canonical equality verified.

- [Child pending identity121 Recall](artifacts/2026-10-05-connection-workspace-authority/child-pending-identity-plan-121.md): actual124 identity omission repaired in shared readers/parser; original11902 historical DTO and large pending viewport remain unknown.

- [Narrow evidence table122 Recall](artifacts/2026-10-05-connection-workspace-authority/narrow-evidence-table-plan-122.md) and [real evidence](artifacts/2026-10-05-connection-workspace-authority/narrow-evidence-table-122/README.md): intrinsic table width, local horizontal scrolling and native keyboard focus qualified; first keyboard failure retained, all3 scopes closed.

- [Tool input status118 Recall](artifacts/2026-10-05-connection-workspace-authority/tool-input-status-plan-118.md): real preparation labels captured; fresh11801 failed before execution/Sources; remaining phases and upstream cause unresolved.

- [Future Markdown authoring117 Recall](artifacts/2026-10-05-connection-workspace-authority/markdown-output-plan-117.md): actual116 unsupported emphasis boundaries; one shared guidance paragraph, fresh genuine11701 failed during input preparation; upstream cause and output qualification unresolved.

- [Shared delegated final authority116](records/2026-10/2026-10-08-delegated-final-authority.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/delegated-final-authority-plan-116.md): shared reader/role repair, positive matrix and fresh18-request Sources/answer/native qualification; original115 failure retained.

- [Genuine delegated Sources115](records/2026-10/2026-10-08-sources-delegated.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/sources-delegated-plan-115.md): original live budget failure retained; actual child Source static UI passed; shared prompt/reader fixes pending116.

- [Actual failed-history child Sources115](artifacts/2026-10-05-connection-workspace-authority/sources-delegated-static-plan-115.md): separate credentialless immutable failed-history UI preparation; original budget failure retained.

- [Expanded Sources114](records/2026-10/2026-10-08-sources-expanded.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/sources-expanded-plan-114.md): complete actual wide/narrow/constrained-main titles and native links; shared/file/document/Sources3 limits explicit.

- [Keyboard reading113](records/2026-10/2026-10-08-keyboard-reading.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/keyboard-reading-plan-113.md): actual early intent consumption repaired; main and child Home/End evidence, Sources regression and explicit limits.

- [Main Sources reading112](records/2026-10/2026-10-08-sources-reading.md): actual opening pause repair qualified, original before retained; shared/live matrices unknown.

- [Sources reading112 actual before](records/2026-10/2026-10-08-sources-reading-before.md): Root real pointer/follow symptom and exact closure; no patch/after claim.
- [Sources reading112 Recall](artifacts/2026-10-05-connection-workspace-authority/sources-reading-plan-112.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/sources-reading-112/README.md): shared scroll-owner candidate; genuine before reproduction pending, repair held.

- [Natural Task answer111](records/2026-10/2026-10-08-natural-task-answer.md): genuine three-summary manual wide/narrow acceptance and exact closure; same-entry reply/source checkers0, first custody failure retained.

- [Natural conversational delivery111 Recall](artifacts/2026-10-05-connection-workspace-authority/final-answer-plan-111.md) and [actual before evidence](artifacts/2026-10-05-connection-workspace-authority/final-answer-111/README.md): genuine109 worker summaries versus missing orchestrator answer; three-source contract proposal only, production/test/runtime HELD.

- [History Tool activity110](records/2026-10/2026-10-08-subagent-history-tool-activity.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/subagent-history-tools-110/README.md): restored canonical Tools, Root pixels and exact closure; limits retained.

- [Multiple actual Sources109](records/2026-10/2026-10-08-multiple-actual-sources.md), [Recall](artifacts/2026-10-05-connection-workspace-authority/multiple-sources-plan-109.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/multiple-sources-109/README.md): real3 Sources/15EOF and native closure; missing final prose/Sources3/narrow-title limits retained.

- [Awaited owner lifetime107](records/2026-10/2026-10-08-awaited-owner-lifetime.md), [Recall](artifacts/2026-10-05-connection-workspace-authority/async-lifetime-plan-107.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/async-lifetime-107/README.md): original reference/native failures retained; 18/50 current contracts and types0; broader lifecycle qualification unknown.

- [Subagent pointer activation108](records/2026-10/2026-10-08-subagent-pointer-qualification.md), [Recall](artifacts/2026-10-05-connection-workspace-authority/subagent-open-plan-108.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/subagent-open-108/README.md): stable real pointer/keyboard qualification, clipped/transition hit limits and exact closure; no source fix.

- [Empty completed delivery106](records/2026-10/2026-10-08-empty-completed-delivery.md): one presentation predicate, Root-reviewed actual104 history pixels and exact native closure; preserved branch matrices remain unqualified.
- [Empty completed delivery106 Recall](artifacts/2026-10-05-connection-workspace-authority/empty-delivery-plan-106.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/empty-delivery-106/README.md): source custody, before/after public facts and retained original failures.

- [Whole HTTP body ownership105](records/2026-10/2026-10-08-http-response-body-ownership.md), [Recall](artifacts/2026-10-05-connection-workspace-authority/webfetch-body-plan-105.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/webfetch-body-105/README.md): local ownership contracts, genuine Task/10Sol EOF, Root manual Sources and native/pair closure qualified; normally pushed with106 in79f7b4b4.

- [Actual source titles104](records/2026-10/2026-10-07-actual-source-titles.md): real HTML titles, positive HTTP/source contracts and genuine Sol/CLI/manual Sources acceptance.

- [Actual fetched source titles104 Recall](artifacts/2026-10-05-connection-workspace-authority/source-titles-plan-104.md): actual HTTP HTML title producer and genuine Sources/CLI acceptance admission.

- [Desktop Sources width103](records/2026-10/2026-10-07-source-dock-width.md): actual narrow dock and native expanded-source width repairs, genuine Work/Sol acceptance and original failures retained.

- [Desktop dock width103 Recall](artifacts/2026-10-05-connection-workspace-authority/subagent-dock-width-plan-103.md): align current CSS and resizer width budgets after genuine narrow Sources failure.

- [Optional Expert Squad workflow guidance](records/2026-10/2026-10-07-optional-workflow-guidance.md): remove mandatory graph execution while retaining actual dispatch identity, recovery and acceptance authority.

- [Readable Sources and renderer102](records/2026-10/2026-10-07-readable-conversation-sources.md): actual chronological source identities, shared Markdown input repair and ongoing genuine visual acceptance.
- [Sources and flicker102 Recall](artifacts/2026-10-05-connection-workspace-authority/subagent-rendering-flicker-plan-102.md): human Sources priority, shared renderer/locale impact and genuine occurrence admissions.

- [Non-Git collection101 qualification](records/2026-10/2026-10-07-non-git-worktree-collection.md): real explicit preservation/API/info screenshot and exact native closure.

- [Non-Git collection101 Recall](artifacts/2026-10-05-connection-workspace-authority/non-git-worktree-gc-plan-101.md): actual misleading preservation warning; real baseline preparation before shared collector/API repair.

- [Immutable publication98 qualification](records/2026-10/2026-10-07-immutable-package-publication.md): real UI slow branch and sole-publisher repair qualified; current native scopes closed.

- [Immutable publication98 repair Recall](artifacts/2026-10-05-connection-workspace-authority/skills-load-timeout-98/publication-repair-plan.md): genuine UI EPERM/verified-winner delay proved; sole-publisher repair admitted.

- [Snapshot publication98 trace](artifacts/2026-10-05-connection-workspace-authority/skills-load-timeout-98/snapshot-publication-trace-plan.md): real concurrent package baseline reproduces19.3s; diagnostics admitted and policy repair held.

- [Log search100 and reader/latency checkpoint](records/2026-10/2026-10-07-log-search-and-reader-latency-qualification.md): real search/pixels/Copy closed,97/98/99 remain active.

- [Log search100 Recall](artifacts/2026-10-05-connection-workspace-authority/log-viewer-search-plan-100.md): one loaded-record query/list/Copy projection, source frozen; real manual acceptance pending.

- [Skills98 qualification Recall](artifacts/2026-10-05-connection-workspace-authority/skills-load-timeout-plan-98.md): fresh ordinary DEBUG/cold/warm/parallel/cancel measurement, source repair held.
- [Reader97 measurement Recall](artifacts/2026-10-05-connection-workspace-authority/candidate-reader-measurement-plan-97.md): real Windows physical read fault preparation, production held.

- [Diagnostic95/candidate96 checkpoint](records/2026-10/2026-10-07-diagnostic-envelope-candidate-status.md): canonical logging/native UI/export and shared semantic400 qualification; continuous work remains active.
- [Reader provenance97 investigation](artifacts/2026-10-05-connection-workspace-authority/candidate-reader-provenance-investigation-97.md): genuine fault-probe preparation, source stages corrected; no probe or implementation yet.
- [Skills timeout98 investigation](artifacts/2026-10-05-connection-workspace-authority/skills-load-timeout-investigation-98.md): actual15s client timeout and19439ms backend200; shared cause under investigation.
- [LogViewer scroll99 investigation](artifacts/2026-10-05-connection-workspace-authority/log-viewer-scroll-investigation-99.md): actual scroll/capture failures retained; root cause remains unknown.

- [Physical installation scope93](artifacts/2026-10-05-connection-workspace-authority/manager-installation-scope-plan-93.md)
- [Current builtin runtime identity94](artifacts/2026-10-05-connection-workspace-authority/builtin-collision-runtime-plan-94.md)
- [Canonical diagnostic envelope95](artifacts/2026-10-05-connection-workspace-authority/logger-envelope-plan-95.md)
- [Cold candidate error mapping96 investigation](artifacts/2026-10-05-connection-workspace-authority/cold-config-error-mapping-investigation-96.md)
- [Shared candidate status96 Recall](artifacts/2026-10-05-connection-workspace-authority/cold-config-error-mapping-plan-96.md)

- [Genuine complete-read publication acceptance](artifacts/2026-10-05-connection-workspace-authority/complete-read-live-acceptance-plan.md)

- [Owned qualification settlement](artifacts/2026-10-05-connection-workspace-authority/owned-qualification-settlement-plan.md)

- [Complete resource-read publication and bounded qualification](artifacts/2026-10-05-connection-workspace-authority/complete-read-publication-implementation-plan.md)

- [Genuine Task creator content implementation](artifacts/2026-10-05-connection-workspace-authority/creator-content-implementation-plan.md)
- [Immutable resource materialization repair](artifacts/2026-10-05-connection-workspace-authority/resource-materialization-implementation-plan.md)

- [Connection publication and workspace authority](records/2026-10/2026-10-05-connection-workspace-authority.md)
- [Connection workspace authority investigation and root integration](artifacts/2026-10-05-connection-workspace-authority/README.md)
- [Actual Sol Write and UI receipt qualification](artifacts/2026-10-05-connection-workspace-authority/root-live-sol-write-manual-review.md)
- [Continuous file-result endpoint audit](artifacts/2026-10-05-connection-workspace-authority/live-file-change-endpoint-review.md)
- [Active leased cancellation audit](artifacts/2026-10-05-connection-workspace-authority/leased-recipient-cancellation-review.md)
- [File-change chronology contract audit](artifacts/2026-10-05-connection-workspace-authority/file-change-chronology-continuation-review.md)
- [Composer submit-busy guidance audit](artifacts/2026-10-05-connection-workspace-authority/composer-disabled-guidance-stream-review.md)
- [Actual Sol Edit and Composer repair review](artifacts/2026-10-05-connection-workspace-authority/root-sol-edit-composer-manual-review.md)
- [Actual sequential file-change causal audit](artifacts/2026-10-05-connection-workspace-authority/file-change-actual03-causal-qualification.md)

- [Skill mount cold-start latency qualification](records/2026-10/2026-10-05-skill-mount-cold-start-latency.md)
- [Skill mount latency evidence](artifacts/2026-10-05-skill-mount-cold-start-latency/README.md)
- [Actual Sol Skills timeout recurrence](artifacts/2026-10-05-skill-mount-cold-start-latency/actual-write02-timeout-review.md)
- [Ordinary Skill cold-path diagnostic preparation](artifacts/2026-10-05-skill-mount-cold-start-latency/ordinary-cold-path-next-diagnostic-plan.md)
- [Root ordinary cold-path results](artifacts/2026-10-05-skill-mount-cold-start-latency/ordinary-results-manual-review.md)

- [Server base URL contract and recoverable authoring](records/2026-10/2026-10-05-server-base-url-contract.md)
- [Server base URL investigation and owned before evidence](artifacts/2026-10-05-server-base-url-contract/README.md)

- [Public validation error input projection](records/2026-10/2026-10-05-validation-error-input-projection.md)
- [Validation error input projection evidence](artifacts/2026-10-05-validation-error-input-projection/README.md)

- [Connection Save authority and backend scope](records/2026-10/2026-10-05-connection-save-authority.md)
- [Connection Save authority evidence](artifacts/2026-10-05-connection-save-authority/README.md)

- [Settings search preserves the active authoring page](records/2026-10/2026-10-05-settings-search-authoring-lifetime.md)
- [Settings search authoring evidence](artifacts/2026-10-05-settings-search-authoring-lifetime/README.md)

- [Binary API error projection](records/2026-10/2026-10-05-binary-api-error-projection.md)
- [Binary API error evidence](artifacts/2026-10-05-binary-api-error-projection/README.md)

- [Connection recovery entry](records/2026-10/2026-10-05-connection-recovery-entry.md)
- [Connection recovery evidence](artifacts/2026-10-05-connection-recovery-entry/README.md)

- [HTTP exception response projection and authentication challenge](records/2026-10/2026-10-05-http-exception-response-projection.md)
- [HTTP exception response evidence](artifacts/2026-10-05-http-exception-response-projection/README.md)
- [Timeline selection theme](records/2026-10/2026-10-05-timeline-selection-theme.md)
- [Timeline selection theme evidence](artifacts/2026-10-05-timeline-selection-theme/README.md)

- [Inactive workspace paint isolation with retained geometry](records/2026-10/2026-10-05-inactive-workspace-paint-isolation.md)

- [Diagram work surface: intrinsic width and product typography](records/2026-10/2026-10-05-diagram-work-surface.md)
- [Diagram work surface evidence](artifacts/2026-10-05-diagram-work-surface/README.md)

- [Release checker operational-source boundary](records/2026-10/2026-10-05-release-topology-source-boundary.md)

- [Composer upload lifetime across Project activation](records/2026-10/2026-10-05-composer-upload-lifetime.md)
- [Composer upload lifetime evidence](artifacts/2026-10-05-composer-upload-lifetime/README.md)

- [Dependency remediation: exact alerts and bounded upgrades](records/2026-10/2026-10-05-dependency-remediation.md)
- [Dependency remediation baseline evidence](artifacts/2026-10-05-dependency-remediation/README.md)
- [Compatible parser parent native qualification](artifacts/2026-10-05-dependency-remediation/quickxml-native-03/README.md)
- [Corrected full RustSec and registry audit](artifacts/2026-10-05-dependency-remediation/quickxml-rustsec-audit-02/README.md)

- [Mission draft context in an empty conversation](records/2026-10/2026-10-05-mission-draft-context.md)
- [Mission draft context evidence](artifacts/2026-10-05-mission-draft-context/README.md)

- [Windows restart ownership transfer: qualified failure, repair and acceptance](records/2026-10/2026-10-05-windows-restart-ownership-transfer.md)
- [Windows restart actual evidence](artifacts/2026-10-05-windows-restart-ownership-transfer/README.md)

- [Continuous iteration: admitting changes to authored work](records/2026-10/2026-10-05-authoring-admission.md)

- [Authoring admission evidence](artifacts/2026-10-05-authoring-admission/README.md)

- [Continuous product iteration: protecting authored work](records/2026-10/2026-10-05-product-data-integrity.md)

- [Product data integrity evidence](artifacts/2026-10-05-product-data-integrity/README.md)

- [Product iteration: editable Mission drafts and workbench usability](records/2026-10/2026-10-05-product-iteration.md)

- [Product iteration evidence](artifacts/2026-10-05-product-iteration/README.md)

- [Current-version product experience and functional repair](records/2026-10/2026-10-04-product-experience.md)

- [Product experience screenshots and real model evidence](artifacts/2026-10-04-product-experience/README.md)

- [October 2026 records](records/2026-10/README.md)

- [Transcript disclosures and nonblocking Markdown rendering](records/2026-09/2026-09-30-transcript-disclosure-and-markdown-rendering.md)

- [Transcript visual review](artifacts/2026-09-30-transcript-rendering/README.md)

- [Evidence-preserving worker continuation](records/2026-09/2026-09-30-evidence-preserving-continuation.md)

- [0.1.23 native and website release](records/2026-09/2026-09-30-v0.1.23-release.md)

- [0.1.23 release evidence](artifacts/2026-09-30-v0.1.23-release/README.md)

- [Independent ten-trace Harbor audit](records/2026-09/2026-09-30-harbor-independent-trace-audit.md)

- [Independent audit evidence](artifacts/2026-09-30-harbor-independent-trace-audit/README.md)

- [Reference-style project environment panel](records/2026-09/2026-09-30-environment-reference-style.md)

- [Project environment visual review](artifacts/2026-09-30-environment-style/README.md)

- [Current-runtime Harbor independent final comparison](artifacts/2026-09-30-harbor-runtime-comparison/README.md)

- [Persistent navigation rail across pages](records/2026-09/2026-09-30-persistent-navigation-rail.md)

- [Persistent navigation rail visual and mount evidence](artifacts/2026-09-30-navigation-rail/README.md)

- [Release history and mandatory publication notes](records/2026-09/2026-09-30-release-history-backfill.md)

- [Release-history evidence](artifacts/2026-09-30-release-history/README.md)

- [Parked Task activity projection](records/2026-09/2026-09-30-parked-task-activity.md)

- [Parked Task visual acceptance](artifacts/2026-09-30-parked-task-activity/README.md)

- [Handoff context readability](records/2026-09/2026-09-30-handoff-context-readability.md)

- [Handoff context visual acceptance](artifacts/2026-09-30-handoff-readability/README.md)

- [0.1.22 native and website release](records/2026-09/2026-09-30-v0.1.22-release.md)

- [0.1.22 public release acceptance](artifacts/2026-09-30-v0.1.22-release/README.md)

- [Tool disclosure layout correction](records/2026-09/2026-09-30-tool-disclosure-layout.md)

- [Tool disclosure visual evidence](artifacts/2026-09-30-tool-disclosure/README.md)

- [Current-runtime Harbor full comparison restart](records/2026-09/2026-09-30-harbor-current-runtime-restart.md)

- [Agent execution redesign implementation](records/2026-09/2026-09-30-agent-execution-implementation.md)

- [File editor syntax highlighting](records/2026-09/2026-09-30-file-editor-syntax-highlighting.md)

- [Side chat and quotation](records/2026-09/2026-09-30-side-chat-and-quotation.md)

- [Side chat desktop visual review](artifacts/2026-09-30-side-chat/README.md)

- [Compaction integrity and request budget repair](records/2026-09/2026-09-30-compaction-integrity-and-budget.md)

- [Computer / Browser guidance and ordered actions](records/2026-09/2026-09-30-computer-browser-guidance-and-actions.md)

- [Agent execution redesign: ownership, evidence, convergence and efficiency](records/2026-09/2026-09-30-agent-execution-redesign.md)

- [Reference-led navigation and usage design](records/2026-09/2026-09-29-reference-navigation-usage-style.md)

- [Simplify layered composer pickers](records/2026-09/2026-09-29-popup-layer-simplification.md)

- [Right Dock theme surface consistency](records/2026-09/2026-09-29-right-dock-theme-surfaces.md)

- [Adaptive composer controls and project preferences](records/2026-09/2026-09-29-composer-width-project-preferences.md)

- [Task follow-up closure and historical report access](records/2026-09/2026-09-29-task-followup-report-convergence.md)

- [General settings and permission history readability](records/2026-09/2026-09-29-general-permission-readability.md)

- [Conversation tools, usable deliveries, and environment status](records/2026-09/2026-09-29-conversation-delivery-status-repair.md)

- [Complete the Harbor comparison benchmarks](records/2026-09/2026-09-29-harbor-comparison-completion.md)
- [Harbor benchmark restart on v0.1.18](records/2026-09/2026-09-29-harbor-v0.1.18-restart.md)

- [Runtime process identity across sleep and wake](records/2026-09/2026-09-29-runtime-process-sleep-recovery.md)

- [v0.1.17 native and website release repair](records/2026-09/2026-09-28-v0.1.17-release.md)
- [v0.1.16 native and website release repair](records/2026-09/2026-09-28-v0.1.16-release.md)
- [v0.1.15 native and website release](records/2026-09/2026-09-28-v0.1.15-release.md)

- [Four-arm AutomationBench retry](artifacts/2026-09-28-four-arm-benchmark-retry/README.md)
- [Four-arm run 01 infrastructure result](artifacts/2026-09-28-four-arm-benchmark-retry/run-01-result.md)
- [Four-arm run 02 registration](artifacts/2026-09-28-four-arm-benchmark-retry/run-02-registration.json)
- [Four-arm run 02 result](artifacts/2026-09-28-four-arm-benchmark-retry/run-02-result.md)

- [Supervision mechanism consolidation](records/2026-09/2026-09-27-supervision-mechanism-consolidation.md)

- [Reviewer evidence-standard observation](artifacts/2026-09-27-review-evidence/README.md)

- [Complete team feedback observation](artifacts/2026-09-27-team-feedback/README.md)
- [Complete team feedback result](artifacts/2026-09-27-team-feedback/assessment.md)

- [G64 independent business-evidence review](artifacts/2026-09-27-supervision-review/README.md)

- [G58 fixed operating-analysis diagnostic preparation](artifacts/2026-09-27-evolution-readiness/README.md)

- [AutomationBench environment clock audit](records/2026-09/2026-09-25-automationbench-environment-clock-audit.md)

- [Supervision causal iteration](records/2026-09/2026-09-25-supervision-causal-iteration.md)

- [Acceptance comparison design probe](artifacts/2026-09-25-acceptance-comparison-design/README.md)
- [Acceptance relation and input observation](artifacts/2026-09-25-acceptance-comparison-design/input-observation.md)
- [Method handoff intervention design](artifacts/2026-09-25-acceptance-comparison-design/method-handoff.md)
- [H-E two-episode results](artifacts/2026-09-25-acceptance-comparison-design/he-01-results.md)
- [Archived review input boundary](artifacts/2026-09-25-acceptance-comparison-design/archive-review-ingress.md)
- [Fixed-state business repair design](artifacts/2026-09-25-acceptance-comparison-design/fixed-state-repair-design.md)
- [Repair 01 preregistration](artifacts/2026-09-25-acceptance-comparison-design/repair-01-preregistration.md)
- [Repair 01 results](artifacts/2026-09-25-acceptance-comparison-design/repair-01-results.md)
- [Cross-trajectory mechanism decision](artifacts/2026-09-25-acceptance-comparison-design/mechanism-decision.md)
- [Expectation-first exact design](artifacts/2026-09-25-acceptance-comparison-design/expectation-first-design.md)
- [H-T 01 preregistration](artifacts/2026-09-25-acceptance-comparison-design/ht-01-preregistration.md)
- [H-T 01 results](artifacts/2026-09-25-acceptance-comparison-design/ht-01-results.md)
- [H-B 01 preregistration](artifacts/2026-09-25-acceptance-comparison-design/hb-01-preregistration.md)
- [H-B 01 results](artifacts/2026-09-25-acceptance-comparison-design/hb-01-results.md)
- [G31 incomplete comparator patch](artifacts/2026-09-25-acceptance-comparison-design/comparison-evidence-in-progress.patch) — preserved work, unapplied and unverified.
- [Source dependency and judgment boundary](artifacts/2026-09-25-acceptance-comparison-design/source-dependency-boundary.md)

- [Luna Mission/Task factorial trials](records/2026-09/2026-09-24-luna-mission-task-factorial-trials.md)

- [Supervision acceptance data-flow repair](records/2026-09/2026-09-24-supervision-acceptance-repair.md)

- [Expert Squad feedback evolution algorithm repair](records/2026-09/2026-09-24-expert-squad-evolution-algorithm.md)

- [AutomationBench ten-case automatic revision experiment](records/2026-09/2026-09-24-automationbench-self-evolution.md)

- [Inspect AutomationBench Luna calibration and pilot](records/2026-09/2026-09-24-inspect-automationbench-luna-calibration.md)

- [v0.1.14 release](records/2026-09/2026-09-24-v0.1.14-release.md)

- [About and Usage settings redesign](records/2026-09/2026-09-24-about-usage-visual-redesign.md)

- [Work Ledger stop-action safety](records/2026-09/2026-09-24-work-ledger-stop-safety.md)

- [Sub-agent selector and compact progress preview](records/2026-09/2026-09-23-subagent-selector-and-preview.md)

- [Desktop updater check and in-app installation repair](records/2026-09/2026-09-23-desktop-updater-repair.md)

- [Darwin DMG packaging repair](records/2026-09/2026-09-23-darwin-dmg-repair.md)

- [v0.1.13 Darwin x64 installer failure investigation](records/2026-09/2026-09-23-v0.1.13-darwin-x64-investigation.md)

- [v0.1.13 release](records/2026-09/2026-09-23-v0.1.13-release.md)

- [Tool consolidation synchronization audit](records/2026-09/2026-09-23-tool-consolidation-sync-audit.md)

- [First round of built-in tool consolidation](records/2026-09/2026-09-23-tool-consolidation-round-one.md)

- [Conversation web evidence and NVDA investigation](records/2026-09/2026-09-23-conversation-web-evidence.md)

- [Remember the last Composer model](records/2026-09/2026-09-23-composer-model-memory.md)

- [Inspect AutomationBench residual audit](records/2026-09/2026-09-22-inspect-automationbench-residual-audit.md)

- [Inspect AutomationBench engine and expert squad](records/2026-09/2026-09-22-inspect-automationbench-engine.md)

- [v0.1.12 Windows qualification repair](records/2026-09/2026-09-22-v0.1.12-windows-qualification-repair.md)

- [GitHub Actions retention cleanup](records/2026-09/2026-09-22-actions-retention-cleanup.md)

- [v0.1.12 release](records/2026-09/2026-09-22-v0.1.12-release.md)

- [Additional workspace color themes](records/2026-09/2026-09-22-additional-workspace-themes.md)

- [Outer subagent scrolling and overlay polish](records/2026-09/2026-09-22-subagent-scroll-and-overlay-polish.md)

- [Unattended release with a 40-minute budget](records/2026-09/2026-09-22-unattended-release-40-minutes.md)

- [v0.1.11 release](records/2026-09/2026-09-22-v0.1.11-release.md)

- [Single-column settings and compact capability details](records/2026-09/2026-09-22-single-column-settings.md)

- [Primitive-first frosted workspace implementation](records/2026-09/2026-09-21-primitive-ui-implementation.md)

- [Codex-aligned UI review and design proposal](records/2026-09/2026-09-21-codex-aligned-ui-design.md)

- [2026-08-16-code-smell-report](records/2026-08/2026-08-16-code-smell-report.md)
- [2026-08-16-code-smell-remediation-plan](records/2026-08/2026-08-16-code-smell-remediation-plan.md)
- [2026-08-17-framework-architecture-design](records/2026-08/2026-08-17-framework-architecture-design.md)
- [2026-08-17-host-design-critique](records/2026-08/2026-08-17-host-design-critique.md)
- [2026-08-17-host-reform-plan](records/2026-08/2026-08-17-host-reform-plan.md)
- [2026-08-17-state-audit](records/2026-08/2026-08-17-state-audit.md)
- [2026-08-18-evolution-gate-audit](records/2026-08/2026-08-18-evolution-gate-audit.md)
- [2026-08-18-algorithm-layer-antipatterns](records/2026-08/2026-08-18-algorithm-layer-antipatterns.md)
- [2026-08-18-algorithm-layer-architecture-antipatterns](records/2026-08/2026-08-18-algorithm-layer-architecture-antipatterns.md)
- [2026-08-18-algorithm-layer-architecture-remediation-plan](records/2026-08/2026-08-18-algorithm-layer-architecture-remediation-plan.md)
- [2026-08-18-algorithm-layer-architecture-antipatterns-round2](records/2026-08/2026-08-18-algorithm-layer-architecture-antipatterns-round2.md)
- [2026-08-18-website-restyle-plan](records/2026-08/2026-08-18-website-restyle-plan.md)

- [2026-08-24-character-led-product-video-v8](records/2026-08/2026-08-24-character-led-product-video-v8.md)
- [2026-08-24-minimax-h3-mission-promo-video](records/2026-08/2026-08-24-minimax-h3-mission-promo-video.md)
- [2026-08-24-paper-collage-explainer-v6](records/2026-08/2026-08-24-paper-collage-explainer-v6.md)
- [2026-08-24-site-native-explainer-v7](records/2026-08/2026-08-24-site-native-explainer-v7.md)
- [2026-08-25-bilingual-v5r-website-video](records/2026-08/2026-08-25-bilingual-v5r-website-video.md)
- [2026-08-25-cartoon-task-metaphor-video-v5c](records/2026-08/2026-08-25-cartoon-task-metaphor-video-v5c.md)
- [2026-08-25-desktop-video-v5r](records/2026-08/2026-08-25-desktop-video-v5r.md)
- [2026-08-25-live-type-runtime-video-v9](records/2026-08/2026-08-25-live-type-runtime-video-v9.md)
- [2026-08-25-tech-blog-mission-video-v10](records/2026-08/2026-08-25-tech-blog-mission-video-v10.md)

[Historical scientific mission repair](records/2026-08/2026-08-22-deberta-absa-multi-squad-mission.md).

[0.1.9 Windows local build](records/2026-09/2026-09-21-v0.1.9-local-build.md).

[Artifact batch queries and reads](records/2026-09/2026-09-21-artifact-batch-reads.md).

[CLI run P0 repair](records/2026-09/2026-09-21-cli-run-p0.md).

[RPM bundler short-write repair](records/2026-09/2026-09-21-rpm-short-write-repair.md).

[v0.1.10 native and website release](records/2026-09/2026-09-21-v0.1.10-release.md).

[0.1.10 main Windows package](records/2026-09/2026-09-21-v0.1.10-local-package.md).

[Dispatch continuation input repair](records/2026-09/2026-09-21-dispatch-continuation-input.md).

[v0.1.9 main-branch fixes, native and website release](records/2026-09/2026-09-20-v0.1.9-release.md).

[Browser interaction and evidence publication repair](records/2026-09/2026-09-20-browser-acceptance-publication-repair.md).

[Meaningful verification and repeated-repair evidence](records/2026-09/2026-09-20-meaningful-verification.md).

[Mission-authored Task requests](records/2026-09/2026-09-20-mission-request-authoring.md).

[v0.1.8 native and website release](records/2026-09/2026-09-20-v0.1.8-release.md).

[Browser Preview runtime and PRD execution fidelity](records/2026-09/2026-09-20-browser-preview-prd-execution-fidelity.md).

[Worker continuation attachments and recovery identity](records/2026-09/2026-09-20-worker-continuation-attachment-recovery.md).

[Mission append recovery after Browser MCP disconnect](records/2026-09/2026-09-20-mission-append-browser-mcp-recovery.md).

[v0.1.7 package repair and stable release](records/2026-09/2026-09-20-v0.1.7-release.md).

[CI consolidation and Windows test cleanup](records/2026-09/2026-09-19-ci-consolidation-test-cleanup.md).

[Linux installer job split](records/2026-09/2026-09-19-linux-installer-job-split.md).

[v0.1.6 stable release](records/2026-09/2026-09-19-v0.1.6-release.md).

- [Mission attachment request projection](records/2026-09/2026-09-19-mission-attachment-request-projection.md).

[OAuth flow re-entry and v0.1.5 binary release](records/2026-09/2026-09-19-v0.1.5-oauth-release.md).

[v0.1.4 binary-only release](records/2026-09/2026-09-19-v0.1.4-release.md).

[Sub-agent dock stability and visual hierarchy](records/2026-09/2026-09-19-subagent-dock-stability.md).

[README, website and blog content organization](records/2026-09/2026-09-19-outcome-first-marketing.md).

[v0.1.3 stable release](records/2026-09/2026-09-19-v0.1.3-release.md).

[Release unit test repair](records/2026-09/2026-09-19-release-unit-test-repair.md).

[Expert capability preservation](records/2026-09/2026-09-19-expert-capability-preservation.md).

[v0.1.2-beta publication](records/2026-09/2026-09-18-v0.1.2-beta-release.md).

[Interaction ownership after Project deletion](records/2026-09/2026-09-18-interaction-owner-after-project-deletion.md).

[Deleted Project UI convergence](records/2026-09/2026-09-18-deleted-project-ui-convergence.md).

[Project deletion with worker descriptors](records/2026-09/2026-09-18-project-delete-worker-descriptor.md).

[Windows terminated-process liveness recovery](records/2026-09/2026-09-18-windows-terminated-process-liveness.md).

[Sub-agent dock session switching](records/2026-09/2026-09-18-subagent-dock-session-switch.md).

[Attachment-store authority marker removal](records/2026-09/2026-09-18-attachment-store-authority-removal.md).

[v0.1.1-beta publication](records/2026-09/2026-09-17-v0.1.1-beta-release.md).

[Runtime end-to-end acceptance before benchmark](records/2026-09/2026-09-16-runtime-e2e-acceptance.md).

[Dispatch preparation stall investigation](records/2026-09/2026-09-16-dispatch-preparation-stall.md).

[v0.1.0-beta tested publication](records/2026-09/2026-09-15-v0.1.0-beta-release.md).

[Global Work creation default-config repair](records/2026-09/2026-09-15-global-config-defaults.md).

[Current branch Overlay 0.0.64 package](records/2026-09/2026-09-15-overlay-current-branch-package.md).

Current Luna versus Luna + Base reproduction: [protocol and recovered evidence](records/2026-09/2026-09-12-luna-base-reproduction.md).

Current correction: [outcome-first runtime and Base delivery](records/2026-09/2026-09-12-outcome-first-runtime-correction.md).

The [fixed 100-case Luna comparison](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-full-100-launch.json) is frozen after further infrastructure defects; model execution is stopped and only the 8769 read-only viewer remains. The prior [five-case diagnostic report](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-first-five-diagnostic.md) remains separate. The [manifest audit](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-full-100-manifest-audit.json), [restricted-shell selection receipt](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-restricted-shell-selection.json), [batch-settlement audit](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-batch-settlement-audit.json), and [Base quality/cost root-cause audit](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/current-source-base-quality-root-cause.json) document the corrected evidence authority and the workflow amplification. The current repair also closes post-SIGTERM spawn admission and replaces the ad hoc native Python loop with a repository-owned coordinator. No full-cohort or redundant-call claim is established.

Local live comparison: [results page and viewer instructions](artifacts/opencorvus-paper/experiments/luna-base-2026-09-12/README.md#local-results-page).

Current paper plan (historical): [OpenCorvus academic research and writing plan](records/2026-09/2026-09-10-opencorvus-paper-plan.md).

- [v0.0.64-beta binary publication](records/2026-09/2026-09-11-v0.0.64-beta-release.md).

- [Compiled PoC paper website publication](records/2026-09/2026-09-11-website-poc-paper.md).

Real-project case result: [Luna import repair, patch and acceptance evidence](artifacts/2026-09-10-import-case/RESULT.md).

Prepared case distribution: [LinkedIn and Xiaohongshu copy, not submitted](artifacts/2026-09-10-import-case/SOCIAL.md).

Current website promotional video: [bilingual delivery story and production source](artifacts/2026-09-10-website-story/README.md).

Current first-result demo: [actual Luna deliverable, runnable verification and bilingual media](artifacts/2026-09-09-first-result-media/README.md).

Current discovery diagnostic repair: [oversized package errors](records/2026-09/2026-09-08-discovery-diagnostic-overflow.md).

Current bilingual case brief: [artifact and evidence audit](artifacts/2026-09-08-founder-case-brief/README.md).

Current founder operations and adoption work: [`2026-09-08-founder-operations.md`](records/2026-09/2026-09-08-founder-operations.md).

Current interrupted-task reconciliation: [`2026-09-08-interrupted-task-reconciliation.md`](records/2026-09/2026-09-08-interrupted-task-reconciliation.md).

Current application and website release repair: [`0.0.63-beta`](records/2026-09/2026-09-06-v0.0.63-beta-release-repair.md).

Current scheduling razor remediation: [`2026-09-05-scheduling-razor-remediation.md`](records/2026-09/2026-09-05-scheduling-razor-remediation.md).

Current application and website release preparation: [`0.0.62-beta`](records/2026-09/2026-09-05-v0.0.62-beta-release.md).

Current scheduling razor re-audit: [`2026-09-05-scheduling-razor-reaudit.md`](records/2026-09/2026-09-05-scheduling-razor-reaudit.md).

Current technical direction audit and remediation: [`2026-09-05-technical-direction-remediation.md`](records/2026-09/2026-09-05-technical-direction-remediation.md).

Current application and website release: [`0.0.61-beta`](records/2026-09/2026-09-05-v0.0.61-beta-release.md), published with source-bound runtime and website evidence. The failed 59 and 60 publication boundaries remain recorded separately.

Latest scheduling razor remediation Cut 8c: [`2026-09-02-scheduling-razor-remediation-cut-8c.md`](records/2026-09/2026-09-02-scheduling-razor-remediation-cut-8c.md).

Latest scheduling razor remediation Cut 8: [`2026-09-01-scheduling-razor-remediation-cut-8.md`](records/2026-09/2026-09-01-scheduling-razor-remediation-cut-8.md).

Latest Scheduled busy-Session occurrence E2E repair: [`2026-08-31-scheduled-busy-occurrence-e2e-repair.md`](records/2026-08/2026-08-31-scheduled-busy-occurrence-e2e-repair.md).

Latest search-native Capability Phase C/D implementation plan: [`2026-08-30-search-native-capability-phase-cd.md`](records/2026-08/2026-08-30-search-native-capability-phase-cd.md).

Latest search-native Capability Phase B implementation plan: [`2026-08-30-search-native-capability-phase-b.md`](records/2026-08/2026-08-30-search-native-capability-phase-b.md).

Previous search-native Capability Phase A2 implementation: [`2026-08-30-search-native-capability-phase-a2.md`](records/2026-08/2026-08-30-search-native-capability-phase-a2.md).

Previous search-native Capability Phase A1 implementation: [`2026-08-30-search-native-capability-phase-a1.md`](records/2026-08/2026-08-30-search-native-capability-phase-a1.md).

Latest search-native capability Harness investigation and refactor design: [`2026-08-30-search-native-capability-harness-refactor.md`](records/2026-08/2026-08-30-search-native-capability-harness-refactor.md).

Latest scheduling algorithm razor audit: [`2026-08-30-scheduling-algorithm-razor-audit.md`](records/2026-08/2026-08-30-scheduling-algorithm-razor-audit.md).

Latest scheduling architecture remediation: [`2026-08-30-scheduling-architecture-remediation.md`](records/2026-08/2026-08-30-scheduling-architecture-remediation.md).

Latest Dynamic reliability and token-budget repair: [`2026-08-30-dynamic-frontier-reliability-and-token-budget.md`](records/2026-08/2026-08-30-dynamic-frontier-reliability-and-token-budget.md).

Latest Light real-consultation runtime remediation: [`2026-08-30-light-consulting-runtime-remediation.md`](records/2026-08/2026-08-30-light-consulting-runtime-remediation.md).

Latest Inspect FrontierScience Research GPT-5.6 Luna smoke: [`2026-08-29-inspect-frontier-science-research-luna-smoke.md`](records/2026-08/2026-08-29-inspect-frontier-science-research-luna-smoke.md).

Historical `v0.0.56-beta` through `v0.0.58-beta` application and website release attempts: [`2026-08-29-v0.0.56-beta-release.md`](records/2026-08/2026-08-29-v0.0.56-beta-release.md).

Latest Light consultation and investigation Expert Squad: [`2026-08-29-light-expert-squad.md`](records/2026-08/2026-08-29-light-expert-squad.md).

Latest Mission acceptance Luna-baseline readiness closure: [`2026-08-29-mission-acceptance-baseline-readiness.md`](records/2026-08/2026-08-29-mission-acceptance-baseline-readiness.md).

Latest Mission acceptance delta, ledger, epoch-checkpoint, and dispatch-settlement closure: [`2026-08-28-mission-acceptance-delta-closure.md`](records/2026-08/2026-08-28-mission-acceptance-delta-closure.md).

Latest Overlay Expert Squad handoff startup convergence: [`2026-08-28-overlay-expert-squad-handoff-startup-convergence.md`](records/2026-08/2026-08-28-overlay-expert-squad-handoff-startup-convergence.md).

Latest Overlay panel typography convergence: [`2026-08-28-overlay-panel-typography-convergence.md`](records/2026-08/2026-08-28-overlay-panel-typography-convergence.md).

Latest global Chat start API convergence: [`2026-08-28-global-chat-start-api.md`](records/2026-08/2026-08-28-global-chat-start-api.md).

Latest remaining architecture-debt closure and Mission acceptance plan: [`2026-08-28-remaining-architecture-debt-closure.md`](records/2026-08/2026-08-28-remaining-architecture-debt-closure.md).

Latest ARC-021 immutable shared-package publication: [`2026-08-28-arc-021-immutable-package-publication.md`](records/2026-08/2026-08-28-arc-021-immutable-package-publication.md).

Latest ARC-008 Conversation MCP context-budget convergence: [`2026-08-28-arc-008-conversation-mcp-context-budget.md`](records/2026-08/2026-08-28-arc-008-conversation-mcp-context-budget.md).

Latest Inspect BrowseComp GPT-5.6 Luna smoke: [`2026-08-28-inspect-browsecomp-luna-smoke.md`](records/2026-08/2026-08-28-inspect-browsecomp-luna-smoke.md).

Latest Right Dock component lifecycle and Conversation virtual-bottom convergence: [`2026-08-27-right-dock-lifecycle-and-virtual-bottom-convergence.md`](records/2026-08/2026-08-27-right-dock-lifecycle-and-virtual-bottom-convergence.md).

Latest message-panel Agent activity and type-density convergence: [`2026-08-27-message-panel-agent-activity-and-type-density.md`](records/2026-08/2026-08-27-message-panel-agent-activity-and-type-density.md).

Latest message-panel stream and payload convergence repair: [`2026-08-27-message-panel-stream-and-payload-convergence.md`](records/2026-08/2026-08-27-message-panel-stream-and-payload-convergence.md).

Latest Work Ledger unowned Task visibility repair: [`2026-08-27-work-ledger-unowned-task-visibility.md`](records/2026-08/2026-08-27-work-ledger-unowned-task-visibility.md).

Latest Mission Task causal-order and close convergence repair: [`2026-08-26-mission-task-causal-order-and-close-convergence.md`](records/2026-08/2026-08-26-mission-task-causal-order-and-close-convergence.md).

Latest extensible Inspect AI benchmark framework and Apodex-family integration: [`2026-08-26-extensible-inspect-benchmark-framework.md`](records/2026-08/2026-08-26-extensible-inspect-benchmark-framework.md).

Latest Session stream message cutover convergence: [`2026-08-26-session-stream-message-cutover-convergence.md`](records/2026-08/2026-08-26-session-stream-message-cutover-convergence.md).

Latest Session conversation history visibility repair: [`2026-08-26-session-conversation-history-visibility-repair.md`](records/2026-08/2026-08-26-session-conversation-history-visibility-repair.md).

Latest runtime Skill Market search and exact-install plan: [`2026-08-26-runtime-skill-market-search-install.md`](records/2026-08/2026-08-26-runtime-skill-market-search-install.md).

Latest OpenCorvus paper-production internal evidence foundation: [`2026-08-26-opencorvus-paper-foundation-evidence.md`](records/2026-08/2026-08-26-opencorvus-paper-foundation-evidence.md), with the canonical machine-readable bundle under [`artifacts/opencorvus-paper/`](artifacts/opencorvus-paper/).

Latest bounded `search_code` execution repair: [`2026-08-26-search-code-bounded-execution-repair.md`](records/2026-08/2026-08-26-search-code-bounded-execution-repair.md).

Latest Inspect AI benchmark platform and OpenCorvus Task adapter: [`2026-08-26-inspect-ai-benchmark-adapter.md`](records/2026-08/2026-08-26-inspect-ai-benchmark-adapter.md).

Latest Mission stream-interruption retry-budget repair: [`2026-08-26-mission-stream-interruption-retry-budget.md`](records/2026-08/2026-08-26-mission-stream-interruption-retry-budget.md).

Latest open pull request triage: [`2026-08-25-open-pull-request-triage.md`](records/2026-08/2026-08-25-open-pull-request-triage.md).

Latest landing AutomationBench proof: [`2026-08-25-landing-automationbench-proof.md`](records/2026-08/2026-08-25-landing-automationbench-proof.md).

Landing AutomationBench visual evidence: [`light`](artifacts/landing-benchmark/automationbench-light.png) and [`dark`](artifacts/landing-benchmark/automationbench-dark.png).

Latest landing DeBERTa Mission scale expansion: [`2026-08-25-landing-deberta-mission-scale.md`](records/2026-08/2026-08-25-landing-deberta-mission-scale.md).

Latest `v0.0.54-beta` application and website release: [`2026-08-25-v0.0.54-beta-release.md`](records/2026-08/2026-08-25-v0.0.54-beta-release.md).

Latest public-site version-bound download repair: [`2026-08-25-website-version-bound-download.md`](records/2026-08/2026-08-25-website-version-bound-download.md).

Latest `v0.0.53-beta` application and website release: [`2026-08-24-v0.0.53-beta-release.md`](records/2026-08/2026-08-24-v0.0.53-beta-release.md).

Latest architecture-debt remediation campaign: [`2026-08-25-architecture-debt-remediation.md`](records/2026-08/2026-08-25-architecture-debt-remediation.md).

Latest full-repository architecture-debt saturation audit: [`2026-08-24-repository-architecture-debt-saturation-audit.md`](records/2026-08/2026-08-24-repository-architecture-debt-saturation-audit.md).

Latest Work Ledger double-click rename repair: [`2026-08-24-work-ledger-double-click-rename-repair.md`](records/2026-08/2026-08-24-work-ledger-double-click-rename-repair.md).

Latest Right Dock child-agent navigation and Add-tool menu repair: [`2026-08-24-right-dock-subagent-navigation-and-add-menu.md`](records/2026-08/2026-08-24-right-dock-subagent-navigation-and-add-menu.md).

Latest single-owner Tool disclosure repair: [`2026-08-23-tool-disclosure-single-owner-repair.md`](records/2026-08/2026-08-23-tool-disclosure-single-owner-repair.md).

Latest long-running Tool durable-progress convergence and fresh Mission rerun: [`2026-08-23-tool-pause-durable-progress-convergence.md`](records/2026-08/2026-08-23-tool-pause-durable-progress-convergence.md).

Latest `v0.0.52-beta` application and website release: [`2026-08-22-v0.0.52-beta-release.md`](records/2026-08/2026-08-22-v0.0.52-beta-release.md).

Latest real website data-analysis Expert Squad demonstration: [`2026-08-22-website-data-analysis-expert-squad-demo.md`](records/2026-08/2026-08-22-website-data-analysis-expert-squad-demo.md).

Latest `v0.0.51-beta` application and website release: [`2026-08-22-v0.0.51-beta-release.md`](records/2026-08/2026-08-22-v0.0.51-beta-release.md).

Latest OpenCorvus long-horizon Expert Squad Xiaohongshu promotion package: [`2026-08-19-xiaohongshu-long-horizon-promotion.md`](records/2026-08/2026-08-19-xiaohongshu-long-horizon-promotion.md).

Latest long-horizon and self-evolution repositioning of the public site and READMEs: [`2026-08-19-long-horizon-and-evolution-repositioning.md`](records/2026-08/2026-08-19-long-horizon-and-evolution-repositioning.md).

Latest Overlay performance and scalability investigation: [`2026-08-19-overlay-performance-investigation.md`](records/2026-08/2026-08-19-overlay-performance-investigation.md).

Latest Work Ledger item pin and directory-reference Project authority repair: [`2026-08-19-work-ledger-item-pin-project-authority.md`](records/2026-08/2026-08-19-work-ledger-item-pin-project-authority.md).

Latest sparse candlestick first-sized-layout and bar-spacing repair: [`2026-08-17-sparse-candlestick-visibility-repair.md`](records/2026-08/2026-08-17-sparse-candlestick-visibility-repair.md).

Latest Mission message-origin projection repair: [`2026-08-17-mission-message-origin-projection-repair.md`](records/2026-08/2026-08-17-mission-message-origin-projection-repair.md).

Latest Overlay launcher/Task layout convergence repair: [`2026-08-17-overlay-home-task-layout-convergence.md`](records/2026-08/2026-08-17-overlay-home-task-layout-convergence.md).

Latest sub-agent dock live-follow repair: [`2026-08-17-subagent-dock-live-follow-repair.md`](records/2026-08/2026-08-17-subagent-dock-live-follow-repair.md).

Latest Overlay stream-state and Task-switch latency repair: [`2026-08-17-overlay-stream-state-and-task-switch-latency.md`](records/2026-08/2026-08-17-overlay-stream-state-and-task-switch-latency.md).

Latest desktop updater trust-root, channel, and sidebar-entry repair: [`2026-08-17-desktop-updater-trust-and-sidebar-entry.md`](records/2026-08/2026-08-17-desktop-updater-trust-and-sidebar-entry.md).

Latest minimal-Host reform plan calibration: [`2026-08-17-minimal-host-reform-plan-calibration.md`](records/2026-08/2026-08-17-minimal-host-reform-plan-calibration.md).

Latest Project MEMORY.MD model-authority convergence: [`2026-08-17-project-memory-model-authority-convergence.md`](records/2026-08/2026-08-17-project-memory-model-authority-convergence.md).

Latest Project deletion duplicate-request and admission-conflict repair: [`2026-08-17-project-delete-conflict-contract.md`](records/2026-08/2026-08-17-project-delete-conflict-contract.md).

Latest backend startup recovery/readiness convergence and rebuilt Windows desktop package: [`2026-08-16-backend-recovery-readiness-convergence.md`](records/2026-08/2026-08-16-backend-recovery-readiness-convergence.md).

Latest Task-root compaction, Orchestrator `no_action`, and retained-assistant Artifact causality convergence: [`2026-08-15-task-root-compaction-and-artifact-causality-convergence.md`](records/2026-08/2026-08-15-task-root-compaction-and-artifact-causality-convergence.md).

Latest `v0.0.46-beta` application and website release: [`2026-08-18-v0.0.46-beta-release.md`](records/2026-08/2026-08-18-v0.0.46-beta-release.md).

Latest `v0.0.45-beta` branch and canonical version baseline: [`2026-08-15-v0.0.45-beta-branch-bump.md`](records/2026-08/2026-08-15-v0.0.45-beta-branch-bump.md).

Latest Task-root in-activation decision repair and internal stage Tool identity convergence: [`2026-08-15-task-root-decision-repair-and-stage-tool-identity.md`](records/2026-08/2026-08-15-task-root-decision-repair-and-stage-tool-identity.md).

Latest Task mailbox envelope projection convergence repair: [`2026-08-15-task-mailbox-envelope-projection-convergence.md`](records/2026-08/2026-08-15-task-mailbox-envelope-projection-convergence.md).

Latest Task-root no-action convergence repair: [`2026-08-15-task-root-no-action-convergence.md`](records/2026-08/2026-08-15-task-root-no-action-convergence.md).

Latest full-worktree batched delivery, including the Task-root parallel-decision lock repair: [`2026-08-15-full-worktree-batched-delivery.md`](records/2026-08/2026-08-15-full-worktree-batched-delivery.md).

Latest Task-root multi-step assistant convergence repair: [`2026-08-15-task-root-multistep-assistant-convergence.md`](records/2026-08/2026-08-15-task-root-multistep-assistant-convergence.md).

Latest Permission continuation recovery fault isolation: [`2026-08-15-permission-continuation-recovery-fault-isolation.md`](records/2026-08/2026-08-15-permission-continuation-recovery-fault-isolation.md).

Latest normalized Tool Part bridge and diagnostic-copy repair: [`2026-08-15-normalized-tool-part-bridge-and-diagnostic-copy-repair.md`](records/2026-08/2026-08-15-normalized-tool-part-bridge-and-diagnostic-copy-repair.md).

Latest zero-redundancy Task-root fact-reduction kernel design: [`2026-08-15-task-root-fact-reduction-kernel.md`](records/2026-08/2026-08-15-task-root-fact-reduction-kernel.md).

Latest Task-root ingress decision convergence repair: [`2026-08-15-task-root-ingress-decision-convergence.md`](records/2026-08/2026-08-15-task-root-ingress-decision-convergence.md).

Latest Task-root parallel-decision lock convergence repair: [`2026-08-15-task-root-parallel-decision-lock-convergence.md`](records/2026-08/2026-08-15-task-root-parallel-decision-lock-convergence.md).

Latest every-Agent on-demand MCP Tool-block projection and permission plan: [`2026-08-14-agent-tool-block-projection-plan.md`](records/2026-08/2026-08-14-agent-tool-block-projection-plan.md).

Latest default Browser and Computer native-conversation capability: [`2026-08-14-default-browser-computer-capabilities.md`](records/2026-08/2026-08-14-default-browser-computer-capabilities.md).

Latest public Session message projection and end-to-end repair: [`2026-08-14-session-message-projection-e2e.md`](records/2026-08/2026-08-14-session-message-projection-e2e.md).

Latest `v0.0.44-beta` application and website release: [`2026-08-14-v0.0.44-beta-release.md`](records/2026-08/2026-08-14-v0.0.44-beta-release.md).

Latest Task cancellation and Workload identity convergence repair: [accepted cancellation owns an independent initialized Project Instance](records/2026-08/2026-08-14-task-cancellation-independent-instance-convergence.md).

Latest Mission submit selection-supersession settlement: [`2026-08-14-mission-submit-selection-supersession.md`](records/2026-08/2026-08-14-mission-submit-selection-supersession.md).

Latest Computer Use scope and Project-delete settlement repair: [`2026-08-14-computer-use-scope-and-project-delete-settlement-repair.md`](records/2026-08/2026-08-14-computer-use-scope-and-project-delete-settlement-repair.md).

Latest message-source File layout repair: [`2026-08-14-message-source-file-layout-repair.md`](records/2026-08/2026-08-14-message-source-file-layout-repair.md).

Latest Mission public Session authority P0: [`2026-08-14-mission-public-session-authority-p0.md`](records/2026-08/2026-08-14-mission-public-session-authority-p0.md).

Latest Mission wake activation fence P0: [`2026-08-14-mission-wake-activation-fence-p0.md`](records/2026-08/2026-08-14-mission-wake-activation-fence-p0.md).

Latest `v0.0.43-beta` application and website release: [`2026-08-14-v0.0.43-beta-release.md`](records/2026-08/2026-08-14-v0.0.43-beta-release.md).

Latest Mission closure/recovery P0 convergence: [`2026-08-14-mission-closure-recovery-convergence-p0.md`](records/2026-08/2026-08-14-mission-closure-recovery-convergence-p0.md).

Latest Browser MCP visible-browser and same-session Live View delivery: [`2026-08-13-browser-mcp-live-view.md`](records/2026-08/2026-08-13-browser-mcp-live-view.md).

Browser MCP same-session Live View visual evidence: [`2026-08-13-browser-mcp-live-view.png`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-13-browser-mcp-live-view.png).

Latest compact identity and Host-reference architecture: [`2026-08-13-compact-identities-and-host-references.md`](records/2026-08/2026-08-13-compact-identities-and-host-references.md).

Latest Evolution failure-attribution source-integrity repair: [`2026-08-13-evolution-attribution-source-integrity.md`](records/2026-08/2026-08-13-evolution-attribution-source-integrity.md).

Latest cross-Task Engine resource Catalog visibility repair: [`2026-08-13-cross-task-engine-resource-catalog-visibility.md`](records/2026-08/2026-08-13-cross-task-engine-resource-catalog-visibility.md).

Latest Expert Squad real-GUI zero-intervention sampling program: [`2026-08-13-expert-squad-gui-zero-intervention-sampling.md`](records/2026-08/2026-08-13-expert-squad-gui-zero-intervention-sampling.md).

Latest Work capability incident diagnosis and route-authority hardening: [`2026-08-13-work-capability-unavailable-repair.md`](records/2026-08/2026-08-13-work-capability-unavailable-repair.md).

Work capability connected-page first-screen evidence: [`2026-08-13-work-capability-connected.png`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-13-work-capability-connected.png).

Latest Scheduled global inactivity configuration ownership repair: [`2026-08-13-scheduled-global-inactivity-config-ownership.md`](records/2026-08/2026-08-13-scheduled-global-inactivity-config-ownership.md).

Latest homepage OpenCorvus Harness memory point, first-viewport UI gallery, and bilingual README alignment: [`2026-08-13-homepage-harness-gallery-and-readme.md`](records/2026-08/2026-08-13-homepage-harness-gallery-and-readme.md).

Latest startup-surface visual redesign: [`2026-08-12-startup-surface-visual-redesign.md`](records/2026-08/2026-08-12-startup-surface-visual-redesign.md).

Startup-surface production-page visual evidence: [`dark loading`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-startup-surface-dark-loading.png), [`dark failure`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-startup-surface-dark-failure.png), and [`light loading`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-12-startup-surface-light-loading.png).

Latest Overlay UI/UX continuous audit and repair: [`2026-08-12-overlay-ui-ux-continuous-audit.md`](records/2026-08/2026-08-12-overlay-ui-ux-continuous-audit.md).

Latest repository code-smell remediation program: [`2026-08-12-code-smell-remediation-program.md`](records/2026-08/2026-08-12-code-smell-remediation-program.md).

Current storage-registry remediation: [`CS-028` explicit Storage table registry](records/2026-08/2026-08-13-cs028-explicit-storage-table-registry.md).

Current Project identity remediation: [`CS-002` explicit identity convergence](records/2026-08/2026-08-13-cs002-explicit-project-identity-convergence.md).

Current Mission Session identity remediation: [`CS-003` atomic identity commit](records/2026-08/2026-08-13-cs003-atomic-mission-session-identity.md).

Current Frontend Design visual-evidence runtime remediation: [sidecar argument and bounded retry convergence](records/2026-08/2026-08-16-frontend-visual-sidecar-and-retry-convergence.md).

Current Provider model remediation: [`CS-021` live model refresh](records/2026-08/2026-08-13-cs021-provider-live-model-refresh.md).

Current Conversation ownership remediation: [`CS-033` projector ownership](records/2026-08/2026-08-13-cs033-conversation-projector-ownership.md).

Current saved-auth/config remediation: [`CS-035` read authority](records/2026-08/2026-08-13-cs035-auth-config-read-authority.md).

Current Overlay projection remediation: [`CS-037` prerequisite protocol](records/2026-08/2026-08-13-cs037-overlay-projection-prerequisite-protocol.md).

Current Fact Check settlement remediation: [`CS-075` domain-incomplete review authority](records/2026-08/2026-08-13-cs075-fact-check-domain-incomplete-settlement.md).

Current Requirements settlement remediation: [`CS-077` typed coverage authority](records/2026-08/2026-08-13-cs077-requirements-domain-incomplete-settlement.md).

Current Build terminal publication remediation: [`CS-001` durable terminal fact and cleanup owner](records/2026-08/2026-08-13-cs001-build-terminal-fact-publication.md).

Current public-home delivery: [locale preference and Security / Control / Customization hero priorities](records/2026-08/2026-08-13-public-home-locale-and-hero-priorities.md).

Current Workload coverage settlement remediation: [`CS-078` immutable per-dispatch coverage authority](records/2026-08/2026-08-13-cs078-workload-coverage-settlement.md).

Current Tool-result control remediation: [`CS-005` single typed turn-control protocol](records/2026-08/2026-08-13-cs005-single-tool-result-control-protocol.md).

Current native Agent registry remediation: [`CS-006` shared canonical cache authority](records/2026-08/2026-08-13-cs006-native-agent-registry-cache.md).

Focused code-smell remediation records: [`CS-015` Plugin publication](records/2026-08/2026-08-12-cs015-plugin-publication-source-mutation.md), [`CS-025` Artifact cursor authenticity](records/2026-08/2026-08-12-cs025-artifact-cursor-authenticity.md), [`CS-027` Skill market authority](records/2026-08/2026-08-13-cs027-delete-unconfigurable-skill-registries.md), [`CS-029` Skill source trust identity](records/2026-08/2026-08-12-cs029-skill-source-trust-identity.md), [`CS-030` dead JSON storage removal](records/2026-08/2026-08-12-cs030-delete-dead-json-storage.md), [`CS-031` Provider cache identity](records/2026-08/2026-08-12-cs031-provider-cache-identity.md), [`CS-032` SDK server observer lifecycle](records/2026-08/2026-08-13-cs032-sdk-server-startup-observer-lifecycle.md), [`CS-040` local MCP diagnostics](records/2026-08/2026-08-12-cs040-mcp-diagnostic-redaction.md), [`CS-041` Channel adapter start settlement](records/2026-08/2026-08-12-cs041-channel-adapter-start-settlement.md), [`CS-046` Project sandbox discovery authority](records/2026-08/2026-08-12-cs046-project-sandbox-discovery-authority.md), [`CS-047` Frontend Design domain-incomplete settlement](records/2026-08/2026-08-12-cs047-frontend-design-domain-incomplete-settlement.md), [`CS-053` remote Skill cache publication](records/2026-08/2026-08-12-cs053-remote-skill-cache-publication.md), [`CS-054` Research domain-incomplete settlement](records/2026-08/2026-08-12-cs054-research-domain-incomplete-settlement.md), [`CS-055` Intent blocker settlement](records/2026-08/2026-08-12-cs055-intent-blocker-question-settlement.md), and [`CS-076` native upgrade verification](records/2026-08/2026-08-12-cs076-upgrade-version-verification.md).

Latest repository-wide continuous code-smell audit and refactoring backlog: [`2026-08-12-repository-code-smell-continuous-audit.md`](records/2026-08/2026-08-12-repository-code-smell-continuous-audit.md).

Latest all-green `v0.0.42-beta` release: [`2026-08-12-v0.0.42-beta-actions-green-release.md`](records/2026-08/2026-08-12-v0.0.42-beta-actions-green-release.md).

Latest supervised Work Artifact Harness P0 implementation: [`2026-08-12-work-artifact-harness-p0-implementation.md`](records/2026-08/2026-08-12-work-artifact-harness-p0-implementation.md).

Latest Skill-first Work Artifact Harness and packaged runtime strategy: [`2026-08-12-work-artifact-harness-and-skill-infrastructure.md`](records/2026-08/2026-08-12-work-artifact-harness-and-skill-infrastructure.md).

Latest promotion case engine strategy: [`2026-08-12-promotion-case-engine-strategy.md`](records/2026-08/2026-08-12-promotion-case-engine-strategy.md).

Latest Project `MEMORY.MD` autonomous context-memory plan: [`2026-08-12-project-memory-user-message-ledger.md`](records/2026-08/2026-08-12-project-memory-user-message-ledger.md).

Latest Advanced Requirements `grill-me` projection and end-to-end trial: [`2026-08-12-advanced-requirements-grill-me-trial.md`](records/2026-08/2026-08-12-advanced-requirements-grill-me-trial.md).

Latest public navigation hierarchy and privacy-preserving visitor count: [`2026-08-12-public-navigation-and-visitor-count.md`](records/2026-08/2026-08-12-public-navigation-and-visitor-count.md).

Latest Mission, Task, and scheduler duplex communication convergence: [`2026-08-12-mission-task-scheduler-duplex-communication.md`](records/2026-08/2026-08-12-mission-task-scheduler-duplex-communication.md).

Latest opencorvus.com production database bootstrap configuration: [`2026-08-12-opencorvus-production-database-bootstrap-configuration.md`](records/2026-08/2026-08-12-opencorvus-production-database-bootstrap-configuration.md).

Latest running wake and Session control JSON convergence: [`2026-08-12-running-wake-and-session-control-json-convergence.md`](records/2026-08/2026-08-12-running-wake-and-session-control-json-convergence.md).

Latest v0.0.41-beta database-backed release: [`2026-08-12-v0.0.41-beta-release.md`](records/2026-08/2026-08-12-v0.0.41-beta-release.md).

Latest Scheduled random-isolation end-to-end convergence: [`2026-08-12-scheduled-random-isolation-e2e.md`](records/2026-08/2026-08-12-scheduled-random-isolation-e2e.md).

Latest Orchestrator wake Turn serialization repair: [`2026-08-12-orchestrator-wake-turn-serialization-repair.md`](records/2026-08/2026-08-12-orchestrator-wake-turn-serialization-repair.md).

Latest missing-Project deletion and test-isolation repair: [`2026-08-12-missing-project-deletion-and-test-isolation-repair.md`](records/2026-08/2026-08-12-missing-project-deletion-and-test-isolation-repair.md).

Latest public website database backend and Expert Squad Registry convergence plan: [`2026-08-12-public-website-database-backend.md`](records/2026-08/2026-08-12-public-website-database-backend.md).

Latest local database rebuild and startup recovery: [`2026-08-12-local-database-rebuild-and-startup-recovery.md`](records/2026-08/2026-08-12-local-database-rebuild-and-startup-recovery.md).

Latest permission-system two-mode calibration plan: [`2026-08-12-permission-two-mode-calibration-plan.md`](records/2026-08/2026-08-12-permission-two-mode-calibration-plan.md).

Permission-system two-mode visual evidence: [`permission-two-mode/README.md`](artifacts/permission-two-mode/README.md).

Latest Windows worker and scheduler liveness convergence: [`2026-08-11-windows-worker-scheduler-liveness-convergence.md`](records/2026-08/2026-08-11-windows-worker-scheduler-liveness-convergence.md).

Latest random Expert Squad self-evolution end-to-end automation: [`2026-08-12-random-expert-squad-self-evolution-e2e.md`](records/2026-08/2026-08-12-random-expert-squad-self-evolution-e2e.md).

Latest main delivery history convergence: [`2026-08-12-main-delivery-history-convergence.md`](records/2026-08/2026-08-12-main-delivery-history-convergence.md).

Latest transparent-background platform-icon and website-favicon convergence: [`2026-08-11-hollow-desktop-app-icons.md`](records/2026-08/2026-08-11-hollow-desktop-app-icons.md).

Latest native platform message-notification convergence: [`2026-08-11-native-platform-message-notifications.md`](records/2026-08/2026-08-11-native-platform-message-notifications.md).

Latest Mission Board create-flow, target-project ownership, action, and Right Dock repair: [`2026-08-11-mission-board-create-layout-and-dock-collapse.md`](records/2026-08/2026-08-11-mission-board-create-layout-and-dock-collapse.md).

Latest message source navigation repair: [`2026-08-11-message-source-navigation.md`](records/2026-08/2026-08-11-message-source-navigation.md).

Latest responsive settings and public Squad Market entry plan: [`2026-08-11-settings-responsive-layout-and-market-entry.md`](records/2026-08/2026-08-11-settings-responsive-layout-and-market-entry.md).

Latest `v0.0.40-beta` release: [`2026-08-11-v0.0.40-beta-release.md`](records/2026-08/2026-08-11-v0.0.40-beta-release.md).

Latest-main merge and `0.0.39-beta` Overlay repackage: [`2026-08-11-latest-main-overlay-repackage.md`](records/2026-08/2026-08-11-latest-main-overlay-repackage.md).

Latest scheduler liveness and control convergence repair: [`2026-08-11-scheduler-liveness-and-control-convergence.md`](records/2026-08/2026-08-11-scheduler-liveness-and-control-convergence.md).

Latest sub-agent dock and generating-tail presentation repair: [`2026-08-11-subagent-dock-running-presentation-convergence.md`](records/2026-08/2026-08-11-subagent-dock-running-presentation-convergence.md).

Latest systemic scheduler fault audit and repair: [`2026-08-11-scheduler-systemic-fault-audit-and-repair.md`](records/2026-08/2026-08-11-scheduler-systemic-fault-audit-and-repair.md).

Latest detached worker lifecycle convergence repair: [`2026-08-10-task-detached-worker-lifecycle-convergence-repair.md`](records/2026-08/2026-08-10-task-detached-worker-lifecycle-convergence-repair.md).

Latest standalone Session card ingress projection repair: [`2026-08-10-session-card-ingress-projection-repair.md`](records/2026-08/2026-08-10-session-card-ingress-projection-repair.md).

Latest `v0.0.39-beta` canonical release trigger: [`2026-08-10-v0.0.39-beta-release-trigger.md`](records/2026-08/2026-08-10-v0.0.39-beta-release-trigger.md).

Latest `v0.0.39-beta` Windows repackage: [`2026-08-10-v0.0.39-beta-windows-repackage.md`](records/2026-08/2026-08-10-v0.0.39-beta-windows-repackage.md).

Latest Expert Squad terminology convergence: [`2026-08-11-expert-squad-terminology-convergence.md`](records/2026-08/2026-08-11-expert-squad-terminology-convergence.md).

Latest Mission Market Expert Squad recommendation design: [`2026-08-11-mission-market-expert-squad-recommendations.md`](records/2026-08/2026-08-11-mission-market-expert-squad-recommendations.md).

Latest Conversation Agent-declared output summary repair: [`2026-08-11-conversation-agent-declared-output-summary.md`](records/2026-08/2026-08-11-conversation-agent-declared-output-summary.md).

Latest Provider usage, billing-coverage, natural-cycle API, and statistics dashboard design: [`2026-08-11-provider-usage-natural-cycle-dashboard.md`](records/2026-08/2026-08-11-provider-usage-natural-cycle-dashboard.md).

Latest clipboard API-key Provider prompt design: [`2026-08-11-clipboard-api-key-provider-prompt.md`](records/2026-08/2026-08-11-clipboard-api-key-provider-prompt.md).

Clipboard API-key prompt visual evidence: [`confirmation`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-clipboard-api-key-prompt.png) and [`Providers destination`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-clipboard-api-key-providers.png).
Latest README and homepage alignment: [`2026-08-11-readme-homepage-alignment.md`](records/2026-08/2026-08-11-readme-homepage-alignment.md).

Latest Agent-host website tab: [`2026-08-11-agent-hosts-website-tab.md`](records/2026-08/2026-08-11-agent-hosts-website-tab.md).

Latest Windows glob, Mission process-recovery, and persisted debug convergence: [`2026-08-11-windows-glob-mission-recovery-debug-convergence.md`](records/2026-08/2026-08-11-windows-glob-mission-recovery-debug-convergence.md).

Latest debug-bundle truth and runtime-settlement family audit: [`2026-08-11-debug-bundle-truth-and-runtime-settlement-audit.md`](records/2026-08/2026-08-11-debug-bundle-truth-and-runtime-settlement-audit.md).

Latest Expert Squad on-demand installation design: [`2026-08-11-expert-squad-on-demand-installation.md`](records/2026-08/2026-08-11-expert-squad-on-demand-installation.md).

Latest public website iterative design program: [`2026-08-11-public-website-iterative-design-program.md`](records/2026-08/2026-08-11-public-website-iterative-design-program.md).

Latest public download-page and Release synchronization design: [`2026-08-11-public-download-page-design.md`](records/2026-08/2026-08-11-public-download-page-design.md).

Public website Iteration 1 visual evidence: [`English top`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-en-top.png), [`English work modes`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-en-modes-squads.png), [`English Expert Squads`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-en-squads.png), [`English start and footer`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-en-start-footer.png), [`Simplified Chinese top`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-zh-top.png), [`Simplified Chinese work modes`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-zh-modes-squads.png), [`Simplified Chinese Expert Squads`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-zh-squads.png), [`Simplified Chinese start and footer`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-zh-start-footer.png), [`quickstart top`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-docs-top.png), and [`quickstart bottom`](https://github.com/yangheng95/opencorvus/blob/351d45486a44b2e2a10736026a73efe45cfface0/specs/artifacts/2026-08-11-public-website-iteration-1-docs-bottom.png).

Latest tenth fixed-ten Expert Squad batch: [2026-08-11-tenth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-tenth-ten-domain-expert-squad-batch.md).

Latest ninth fixed-ten Expert Squad batch: [2026-08-11-ninth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-ninth-ten-domain-expert-squad-batch.md).

Latest eighth fixed-ten Expert Squad batch: [2026-08-11-eighth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-eighth-ten-domain-expert-squad-batch.md).

Latest seventh fixed-ten Expert Squad batch: [2026-08-11-seventh-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-seventh-ten-domain-expert-squad-batch.md).

Latest sixth fixed-ten Expert Squad batch: [2026-08-11-sixth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-sixth-ten-domain-expert-squad-batch.md).

Latest fifth fixed-ten Expert Squad batch: [2026-08-11-fifth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-fifth-ten-domain-expert-squad-batch.md).

Latest fourth fixed-ten Expert Squad batch: [2026-08-11-fourth-ten-domain-expert-squad-batch.md](records/2026-08/2026-08-11-fourth-ten-domain-expert-squad-batch.md).

Latest full-worktree non-temporary delivery convergence: [`2026-08-11-full-worktree-delivery-convergence.md`](records/2026-08/2026-08-11-full-worktree-delivery-convergence.md).

Latest GitHub Actions push convergence: [`2026-08-11-github-actions-push-convergence.md`](records/2026-08/2026-08-11-github-actions-push-convergence.md).

Latest Squad SDK authoring Skill research rewrite: [`2026-08-11-squad-sdk-authoring-skill-research-rewrite.md`](records/2026-08/2026-08-11-squad-sdk-authoring-skill-research-rewrite.md).

Latest continuous ten-domain Expert Squad goal: [`2026-08-11-continuous-ten-domain-expert-squad-goal.md`](records/2026-08/2026-08-11-continuous-ten-domain-expert-squad-goal.md).

Latest compact Task identifier design: [`2026-08-10-compact-task-identifiers.md`](records/2026-08/2026-08-10-compact-task-identifiers.md).

Latest ten-domain Expert Squad expansion: [`2026-08-10-ten-domain-expert-squad-expansion.md`](records/2026-08/2026-08-10-ten-domain-expert-squad-expansion.md).

Latest Expert Squad static distribution and RackNerd deployment plan: [`2026-08-10-expert-squad-static-distribution-and-racknerd-deploy.md`](records/2026-08/2026-08-10-expert-squad-static-distribution-and-racknerd-deploy.md).

Latest `opencorvus.com` RackNerd hosting and DNS cutover plan: [`2026-08-10-opencorvus-com-racknerd-hosting.md`](records/2026-08/2026-08-10-opencorvus-com-racknerd-hosting.md).

Latest real Expert Squad generate, hosted upload/download, desktop strict import, and fresh reuse E2E: [`2026-08-10-expert-squad-publish-install-reuse-e2e.md`](records/2026-08/2026-08-10-expert-squad-publish-install-reuse-e2e.md).

Latest Expert Squad roadmap checklist and saved-Skill completeness repair: [`2026-08-10-expert-squad-roadmap-checklist-and-skill-completeness.md`](records/2026-08/2026-08-10-expert-squad-roadmap-checklist-and-skill-completeness.md).

Latest Task control responsiveness and cancellation convergence repair plan: [`2026-08-10-task-control-responsiveness-and-cancellation-convergence-plan.md`](records/2026-08/2026-08-10-task-control-responsiveness-and-cancellation-convergence-plan.md).

Latest destructive-control event-independence repair: [`2026-08-16-destructive-control-event-independence.md`](records/2026-08/2026-08-16-destructive-control-event-independence.md).

Current Task control-plane architecture: [`task-control-plane.md`](current/architecture/task-control-plane.md).

Latest per-Task runtime directory isolation: [`2026-08-10-task-runtime-directory-isolation.md`](records/2026-08/2026-08-10-task-runtime-directory-isolation.md).

Latest Task structured-file replay recovery and local repackage: [`2026-08-10-task-file-replay-and-recovery-repackage.md`](records/2026-08/2026-08-10-task-file-replay-and-recovery-repackage.md).

Latest Work Ledger “Start from scratch” focus repair: [`2026-08-09-work-ledger-start-from-scratch-focus.md`](records/2026-08/2026-08-09-work-ledger-start-from-scratch-focus.md).

Latest autonomous Visual Reviewer dispatch contract: [`2026-08-09-autonomous-visual-review-dispatch.md`](records/2026-08/2026-08-09-autonomous-visual-review-dispatch.md).

Current security, permission, and metric-evaluator architecture: [`security-permission.md`](current/architecture/security-permission.md).

Current per-Task runtime directory architecture: [`task-runtime-directory.md`](current/architecture/task-runtime-directory.md).

Latest P0.1 architecture-debt remediation: [`2026-08-09-architecture-debt-p0-1-remediation.md`](records/2026-08/2026-08-09-architecture-debt-p0-1-remediation.md).

Latest architecture debt remediation plan: [`2026-08-09-architecture-debt-remediation-plan.md`](records/2026-08/2026-08-09-architecture-debt-remediation-plan.md).

Paused backend algorithm test/debug loop evidence: [`2026-08-09-backend-algorithm-test-loop.md`](records/2026-08/2026-08-09-backend-algorithm-test-loop.md).






Latest `v0.0.38-beta` release plan and evidence: [`2026-08-09-v0.0.38-beta-release.md`](records/2026-08/2026-08-09-v0.0.38-beta-release.md).




Latest signed desktop hot-update design: [`2026-08-08-signed-desktop-hot-update-design.md`](records/2026-08/2026-08-08-signed-desktop-hot-update-design.md).

Latest algorithm-bug repair implementation: [`2026-08-08-algorithm-bug-repair-implementation.md`](records/2026-08/2026-08-08-algorithm-bug-repair-implementation.md).

Latest multiparty-reviewed Engine Git raw-byte checkpoint repair plan: [`2026-08-08-engine-git-batched-raw-checkpoint-repair-plan.md`](records/2026-08/2026-08-08-engine-git-batched-raw-checkpoint-repair-plan.md).

Latest multiparty algorithm-bug audit: [`2026-08-08-algorithm-bug-multiparty-audit.md`](records/2026-08/2026-08-08-algorithm-bug-multiparty-audit.md).

Latest machine-learning implementation Expert Squad end-to-end generation attempt and failure evidence: [`2026-08-08-machine-learning-implementation-squad-e2e.md`](records/2026-08/2026-08-08-machine-learning-implementation-squad-e2e.md), with the [real Overlay failure screenshot](artifacts/2026-08-08-machine-learning-squad-e2e-failed.png).

Latest continuous-integration clean-runner and release-trigger repair: [`2026-08-08-ci-clean-runner-and-release-trigger-repair.md`](records/2026-08/2026-08-08-ci-clean-runner-and-release-trigger-repair.md).

Latest Vega Content Security Policy safe Chart and Dashboard rendering repair: [`2026-08-08-vega-csp-safe-rendering-repair.md`](records/2026-08/2026-08-08-vega-csp-safe-rendering-repair.md).

Latest `v0.0.36-beta` Windows release-family bump and matrix compilation: [`2026-08-08-v0.0.36-beta-windows-matrix-compilation.md`](records/2026-08/2026-08-08-v0.0.36-beta-windows-matrix-compilation.md).

Latest `v0.0.35-beta.4` Windows matrix compilation: [`2026-08-08-v0.0.35-beta.4-windows-matrix-compilation.md`](records/2026-08/2026-08-08-v0.0.35-beta.4-windows-matrix-compilation.md).

Latest GitHub release matrix and distribution repair: [`2026-08-08-github-release-matrix-and-distribution.md`](records/2026-08/2026-08-08-github-release-matrix-and-distribution.md).

Latest legacy internal remote sanitation: [`2026-08-07-remove-legacy-remote-records.md`](records/2026-08/2026-08-07-remove-legacy-remote-records.md).

Latest open-source acknowledgement analysis: [`2026-08-07-open-source-acknowledgements.md`](records/2026-08/2026-08-07-open-source-acknowledgements.md).

Latest version changelog initialization from `0.0.35beta`: [`2026-08-07-version-changelog.md`](records/2026-08/2026-08-07-version-changelog.md).

Latest Mission scope-first Expert Squad partitioning and optional-test consent semantics: [`2026-08-07-mission-scope-split-and-test-consent.md`](records/2026-08/2026-08-07-mission-scope-split-and-test-consent.md).

Latest GitHub Actions native package matrix repair: [`2026-08-07-github-actions-native-package-matrix-repair.md`](records/2026-08/2026-08-07-github-actions-native-package-matrix-repair.md).

Latest `v0.0.35beta` branch convergence and release-family bump: [`2026-08-07-v0.0.35beta-branch-bump.md`](records/2026-08/2026-08-07-v0.0.35beta-branch-bump.md).

Latest Frontend Replica default 80% fidelity and end-to-end acceptance plan: [`2026-08-07-frontend-replica-default-fidelity-and-e2e.md`](records/2026-08/2026-08-07-frontend-replica-default-fidelity-and-e2e.md).

Latest `v0.0.34beta` Windows native package: [`2026-08-07-v0.0.34beta-windows-native-package.md`](records/2026-08/2026-08-07-v0.0.34beta-windows-native-package.md).

Latest Zapier MCP secure-credential integration and real acceptance: [`2026-08-07-zapier-mcp-secure-credential-integration.md`](records/2026-08/2026-08-07-zapier-mcp-secure-credential-integration.md).

最新专家团自进化架构审查与中文方案：[`2026-08-06-expert-squad-self-evolution-architecture.md`](records/2026-08/2026-08-06-expert-squad-self-evolution-architecture.md)。

Latest Computer Use end-to-end root-cause repair plan: [`2026-08-07-computer-use-e2e-root-cause-repair-plan.md`](records/2026-08/2026-08-07-computer-use-e2e-root-cause-repair-plan.md).

Latest Mission Board surface and Attention refactor: [`2026-08-07-mission-board-surface-and-attention-refactor.md`](records/2026-08/2026-08-07-mission-board-surface-and-attention-refactor.md).

Latest Mission Board surface visual evidence: [`five lanes with Attention`](artifacts/mission-board-surface-attention-refactor.png) and [`four lanes without Attention`](artifacts/mission-board-surface-no-attention.png).

Latest Mission Board panel-only Task lifecycle end-to-end verification: [`2026-08-07-mission-board-panel-only-task-lifecycle-e2e.md`](records/2026-08/2026-08-07-mission-board-panel-only-task-lifecycle-e2e.md).

Latest Mission Board Artificial Intelligence-primary stable create-dialog plan: [`2026-08-07-mission-board-ai-primary-stable-create-dialog.md`](records/2026-08/2026-08-07-mission-board-ai-primary-stable-create-dialog.md).

Latest Expert Squad Agent roster and layout repair: [`2026-08-07-expert-squad-agent-layout-repair.md`](records/2026-08/2026-08-07-expert-squad-agent-layout-repair.md).

Latest Expert Squad Settings information architecture: [`2026-08-06-expert-squad-settings-information-architecture.md`](records/2026-08/2026-08-06-expert-squad-settings-information-architecture.md).

Latest execution occurrence, managed-process recovery, and status authority repair: [`2026-08-06-turn-occurrence-recovery-and-status-system-repair.md`](records/2026-08/2026-08-06-turn-occurrence-recovery-and-status-system-repair.md).

Latest managed-backend early-exit diagnostic repair: [`2026-08-06-managed-backend-early-exit-diagnostics.md`](records/2026-08/2026-08-06-managed-backend-early-exit-diagnostics.md).

Latest `v0.0.31beta` unmerged-commit recovery: [`2026-08-07-v0031-unmerged-commit-recovery.md`](records/2026-08/2026-08-07-v0031-unmerged-commit-recovery.md).

Latest Research Studio report-contract recovery: [`2026-08-07-research-studio-report-contract-recovery.md`](records/2026-08/2026-08-07-research-studio-report-contract-recovery.md).

Latest Conversation turn toolbar unification: [`2026-08-07-conversation-turn-toolbar-unification.md`](records/2026-08/2026-08-07-conversation-turn-toolbar-unification.md).

Latest Interactive Artifact turn visibility repair: [`2026-08-07-interactive-artifact-turn-visibility.md`](records/2026-08/2026-08-07-interactive-artifact-turn-visibility.md).

Latest assistant-facing OpenCorvus skill plan: [`2026-08-07-assistant-opencorvus-skill.md`](records/2026-08/2026-08-07-assistant-opencorvus-skill.md).

Latest MCP structured-result Interactive Artifact Prompt: [`2026-08-07-mcp-structured-result-interactive-artifact-prompt.md`](records/2026-08/2026-08-07-mcp-structured-result-interactive-artifact-prompt.md).

Latest MCP integration-platform research and reviewed Gmail/TradingView plan: [`2026-08-06-mcp-integration-platform-research-and-plan.md`](records/2026-08/2026-08-06-mcp-integration-platform-research-and-plan.md).

Latest Expert Squad name-field contract: [`2026-08-06-expert-squad-name-field.md`](records/2026-08/2026-08-06-expert-squad-name-field.md).

Latest Squad SDK Expert Squad design: [`2026-08-06-squad-sdk-expert-squad.md`](records/2026-08/2026-08-06-squad-sdk-expert-squad.md).


Latest cognition-aligned verification-budget scheduling research and implementation plan: [`2026-08-06-cognition-aligned-verification-budget-scheduling.md`](records/2026-08/2026-08-06-cognition-aligned-verification-budget-scheduling.md).


Latest Mission Board User Interface repair and permanent-delete plan: [`2026-08-06-mission-board-ui-repair-and-delete.md`](records/2026-08/2026-08-06-mission-board-ui-repair-and-delete.md).

Latest Mission Board creation and summary implementation plan: [`2026-08-06-mission-board-creation-and-summary-implementation-plan.md`](records/2026-08/2026-08-06-mission-board-creation-and-summary-implementation-plan.md).

Latest Mission Board status-summary and creation visual evidence: [
avigation summary`](artifacts/mission-board-summary-and-create.png), [`manual draft`](artifacts/mission-board-manual-draft.png), and [`Artificial Intelligence creation`](artifacts/mission-board-ai-create.png).

Latest Mission Board creation and summary design: [`2026-08-06-mission-board-creation-and-summary-design.md`](records/2026-08/2026-08-06-mission-board-creation-and-summary-design.md).

Latest Mission-first task board implementation plan: [`2026-08-06-mission-board-implementation-plan.md`](records/2026-08/2026-08-06-mission-board-implementation-plan.md).

Latest Mission-first task board design: [`2026-08-06-mission-board-design.md`](records/2026-08/2026-08-06-mission-board-design.md).

Latest Environment HoverCard Settings anchor lifecycle repair: [`2026-08-06-environment-hovercard-settings-anchor-lifecycle.md`](records/2026-08/2026-08-06-environment-hovercard-settings-anchor-lifecycle.md), with [the open Conversation state](artifacts/2026-08-06-environment-open-before-settings.png) and [the clean Work Settings state](artifacts/2026-08-06-environment-closed-on-work-settings.png).

Latest Composer control and intent-menu alignment: [`2026-08-06-composer-control-and-menu-alignment.md`](records/2026-08/2026-08-06-composer-control-and-menu-alignment.md).

Latest transactional schema migration plan: [`2026-08-06-transactional-schema-migration-plan.md`](records/2026-08/2026-08-06-transactional-schema-migration-plan.md).

Latest Conversation bottom turn control and per-model usage plan: [`2026-08-06-conversation-turn-control-and-model-usage.md`](records/2026-08/2026-08-06-conversation-turn-control-and-model-usage.md).


Latest VCS model-context and remote-action repair: [`2026-08-06-vcs-model-context-and-remote-actions-repair.md`](records/2026-08/2026-08-06-vcs-model-context-and-remote-actions-repair.md), with [
o-remote`](artifacts/vcs-no-remote-actions.png) and [`configured-remote`](artifacts/vcs-remote-actions.png) visual evidence.

Latest Session `memory.md` single-source design: [`2026-08-06-session-memory-markdown.md`](records/2026-08/2026-08-06-session-memory-markdown.md).

Latest Conversation Artifact interaction and exact file-review design: [`2026-08-06-conversation-artifact-interaction-and-file-review.md`](records/2026-08/2026-08-06-conversation-artifact-interaction-and-file-review.md).

Latest Session execution cancellation provenance repair: [`2026-08-05-session-execution-cancellation-provenance-repair.md`](records/2026-08/2026-08-05-session-execution-cancellation-provenance-repair.md).

Latest Office Artifact Harness phase-one implementation: [`2026-08-06-office-artifact-harness-implementation.md`](records/2026-08/2026-08-06-office-artifact-harness-implementation.md).

Latest office artifact harness market and architecture strategy: [`2026-08-06-office-artifact-harness-strategy.md`](records/2026-08/2026-08-06-office-artifact-harness-strategy.md).

Latest v0.0.32beta Windows native matrix package: [`2026-08-05-v0.0.32beta-windows-native-matrix-package.md`](records/2026-08/2026-08-05-v0.0.32beta-windows-native-matrix-package.md).

Latest Equity Research and Deep Research Expert Squad integration: [`2026-08-05-equity-and-deep-research-expert-squads.md`](records/2026-08/2026-08-05-equity-and-deep-research-expert-squads.md).

Latest restored-reference attachment authority repair: [`2026-08-06-attachment-authority-restored-reference-rebind.md`](records/2026-08/2026-08-06-attachment-authority-restored-reference-rebind.md).

Latest product-pillar schema-reset recovery: [`2026-08-06-product-pillar-schema-reset-recovery.md`](records/2026-08/2026-08-06-product-pillar-schema-reset-recovery.md).

Latest Composer product and conversation selects plan: [`2026-08-05-composer-product-and-conversation-selects-plan.md`](records/2026-08/2026-08-05-composer-product-and-conversation-selects-plan.md), with the [Work + Chat dropdown mockup](artifacts/2026-08-05-composer-product-and-conversation-selects.png).

Latest Composer personal-model usage hover: [`2026-08-05-composer-personal-model-usage-hover.md`](records/2026-08/2026-08-05-composer-personal-model-usage-hover.md), with the manually reviewed [OpenAI account-usage hover screenshot](artifacts/2026-08-05-composer-openai-account-usage-hover.png).

Latest Environment Popover Right Dock close anchor follow repair: [`2026-08-05-environment-popover-right-dock-close-anchor-follow.md`](records/2026-08/2026-08-05-environment-popover-right-dock-close-anchor-follow.md).

Latest native menu and Environment HoverCard typography convergence: [`2026-08-05-native-menu-hovercard-typography-convergence.md`](records/2026-08/2026-08-05-native-menu-hovercard-typography-convergence.md).

Latest Environment Popover Right Dock opening dismissal: [`2026-08-05-environment-popover-right-dock-open-dismissal.md`](records/2026-08/2026-08-05-environment-popover-right-dock-open-dismissal.md).

Latest OpenCorvus × OpenMirror current fix comparison report plan: [`2026-08-05-opencorvus-openmirror-current-fix-comparison-report.md`](records/2026-08/2026-08-05-opencorvus-openmirror-current-fix-comparison-report.md).

Latest Tool disclosure title-wave scope repair: [`2026-08-05-tool-disclosure-title-wave-scope.md`](records/2026-08/2026-08-05-tool-disclosure-title-wave-scope.md).

Latest Conversation pointer visibility repair: [`2026-08-05-conversation-pointer-visibility.md`](records/2026-08/2026-08-05-conversation-pointer-visibility.md).

Latest Work Ledger, delegated-context, and Todo consistency repair: [`2026-08-05-work-ledger-context-todo-consistency.md`](records/2026-08/2026-08-05-work-ledger-context-todo-consistency.md).

Latest landing distribution artifact-discovery implementation plan: [`2026-08-05-landing-dist-artifact-discovery-implementation-plan.md`](records/2026-08/2026-08-05-landing-dist-artifact-discovery-implementation-plan.md).

Latest landing distribution artifact-discovery design: [`2026-08-05-landing-dist-artifact-discovery-design.md`](records/2026-08/2026-08-05-landing-dist-artifact-discovery-design.md).

Latest landing Web card and hero video layout implementation plan: [`2026-08-05-landing-web-card-and-hero-video-layout-implementation-plan.md`](records/2026-08/2026-08-05-landing-web-card-and-hero-video-layout-implementation-plan.md).

Latest landing Web card, full-width hero, and surface-card evidence: [`landing-hero-video-wide-zh.png`](artifacts/landing-hero-video-wide-zh.png), [`landing-web-card-green.png`](artifacts/landing-web-card-green.png), [`landing-hero-video-wide-en.png`](artifacts/landing-hero-video-wide-en.png), [`landing-surface-cards-compact.png`](artifacts/landing-surface-cards-compact.png), and [`landing-surface-cards-agent-images.png`](artifacts/landing-surface-cards-agent-images.png).

Latest landing Web card and hero video layout design: [`2026-08-05-landing-web-card-and-hero-video-layout-design.md`](records/2026-08/2026-08-05-landing-web-card-and-hero-video-layout-design.md).

Latest Mission acceptance-evidence and source-Task resume design: [`2026-08-05-mission-acceptance-evidence-and-source-task-resume-design.md`](records/2026-08/2026-08-05-mission-acceptance-evidence-and-source-task-resume-design.md).

Latest Task Artifact resource-set ABI and Mirror Watch cohort repair: [`2026-08-05-task-artifact-resource-set-abi-repair.md`](records/2026-08/2026-08-05-task-artifact-resource-set-abi-repair.md).

Latest `dispatch_agent` initial/continuation schema repair: [`2026-08-05-dispatch-agent-initial-continuation-schema-repair.md`](records/2026-08/2026-08-05-dispatch-agent-initial-continuation-schema-repair.md).

Latest Task hydration payload-contract and diagnostic-copy repair: [`2026-08-05-task-hydration-payload-contract-and-debug-copy-repair.md`](records/2026-08/2026-08-05-task-hydration-payload-contract-and-debug-copy-repair.md).

Latest Mirror Watch author-workflow and Prism source-observation convergence: [`2026-08-05-mirror-watch-workflow-provenance-and-prism-convergence.md`](records/2026-08/2026-08-05-mirror-watch-workflow-provenance-and-prism-convergence.md).

Latest landing alignment and preview-scroll implementation plan: [`2026-08-05-landing-alignment-preview-scroll-implementation-plan.md`](records/2026-08/2026-08-05-landing-alignment-preview-scroll-implementation-plan.md).

Latest landing alignment and preview-scroll design: [`2026-08-05-landing-alignment-preview-scroll-design.md`](records/2026-08/2026-08-05-landing-alignment-preview-scroll-design.md).

Latest landing alignment and preview-scroll visual evidence: [`Expert Squads alignment`](artifacts/landing-alignment-expert-squads.png), [`closing copy`](artifacts/landing-alignment-closing.png), [`oversized preview scroll`](artifacts/landing-preview-scroll.png), [`Chinese title rhythm`](artifacts/landing-title-rhythm.png), and [`English Expert Squads rhythm`](artifacts/landing-title-rhythm-en.png).

Latest ContractGraph and Goal fact-projection system repair plan: [`2026-08-05-contract-graph-and-goal-fact-projection-system-repair-plan.md`](records/2026-08/2026-08-05-contract-graph-and-goal-fact-projection-system-repair-plan.md).

Latest Generate Expert Squads project-generation trace design: [`2026-08-07-squad-sdk-project-generation-trace.md`](records/2026-08/2026-08-07-squad-sdk-project-generation-trace.md).

Latest Task resume, queue occurrence, and Overlay recovery repair: [`2026-08-04-task-resume-occurrence-and-overlay-recovery.md`](records/2026-08/2026-08-04-task-resume-occurrence-and-overlay-recovery.md).

Latest shared-database multi-backend startup restoration: [`2026-08-16-shared-database-multi-backend-startup-restoration.md`](records/2026-08/2026-08-16-shared-database-multi-backend-startup-restoration.md).

Latest Work Ledger hover-action focus release: [`2026-08-04-work-ledger-hover-action-focus-release.md`](records/2026-08/2026-08-04-work-ledger-hover-action-focus-release.md).

Latest Environment Popover right-edge alignment: [`2026-08-04-environment-popover-right-edge-alignment.md`](records/2026-08/2026-08-04-environment-popover-right-edge-alignment.md).

Latest Review live-diff resolution repair: [`2026-08-04-review-live-diff-resolution.md`](records/2026-08/2026-08-04-review-live-diff-resolution.md).

Latest landing content and media recomposition implementation plan: [`2026-08-04-landing-content-and-media-recomposition-implementation-plan.md`](records/2026-08/2026-08-04-landing-content-and-media-recomposition-implementation-plan.md).

Latest landing recomposition visual evidence: [`hero and access`](artifacts/landing-recomposition-hero-download.png), [`Expert Squads and runtime scenes`](artifacts/landing-recomposition-squads-runtime.png), [`closing section`](artifacts/landing-recomposition-closing.png), and [`centered consecutive image preview`](artifacts/landing-recomposition-image-preview.png).

Latest landing content and media recomposition design: [`2026-08-04-landing-content-and-media-recomposition-design.md`](records/2026-08/2026-08-04-landing-content-and-media-recomposition-design.md).

Latest `work-lcx-v0.0.30beta` branch convergence plan: [`2026-08-04-work-lcx-v0.0.30beta-branch-convergence-plan.md`](records/2026-08/2026-08-04-work-lcx-v0.0.30beta-branch-convergence-plan.md).

Latest native menu shadow compositing repair: [`2026-08-04-native-menu-shadow-compositing.md`](records/2026-08/2026-08-04-native-menu-shadow-compositing.md).

Latest native menu typography and icon restoration: [`2026-08-05-native-menu-typography-icon-restoration.md`](records/2026-08/2026-08-05-native-menu-typography-icon-restoration.md).

Latest titlebar menu font convergence: [`2026-08-05-titlebar-menu-font-convergence.md`](records/2026-08/2026-08-05-titlebar-menu-font-convergence.md).

Latest Workspace corner tangent repair: [`2026-08-04-workspace-corner-tangent-repair.md`](records/2026-08/2026-08-04-workspace-corner-tangent-repair.md).

Latest Environment Popover anchor-motion and conversation-presentation repair: [`2026-08-04-environment-popover-anchor-motion-and-conversation-presentation.md`](records/2026-08/2026-08-04-environment-popover-anchor-motion-and-conversation-presentation.md).

Latest Work Ledger Mission pointer-expansion repair: [`2026-08-04-work-ledger-mission-pointer-expansion.md`](records/2026-08/2026-08-04-work-ledger-mission-pointer-expansion.md).

Latest Work Ledger single trailing-slot repair: [`2026-08-04-work-ledger-single-trailing-slot.md`](records/2026-08/2026-08-04-work-ledger-single-trailing-slot.md).

Latest global Composer Project activation race repair: [`2026-08-04-global-composer-project-activation-race-repair.md`](records/2026-08/2026-08-04-global-composer-project-activation-race-repair.md).

Latest v0.0.30-beta Windows client package: [`2026-08-04-v0.0.30beta-windows-client-package.md`](records/2026-08/2026-08-04-v0.0.30beta-windows-client-package.md).

Latest landing hero Mission-flow implementation plan: [`2026-08-04-landing-hero-mission-flow-implementation-plan.md`](records/2026-08/2026-08-04-landing-hero-mission-flow-implementation-plan.md).

Latest live landing Mission-flow autoplay record: [`2026-08-04-landing-mission-flow-live-autoplay.md`](records/2026-08/2026-08-04-landing-mission-flow-live-autoplay.md).

Latest landing hero Mission-flow PNG design: [`2026-08-04-landing-hero-mission-flow-design.md`](records/2026-08/2026-08-04-landing-hero-mission-flow-design.md).

Latest landing monochrome navigation cleanup implementation plan: [`2026-08-04-landing-monochrome-navigation-cleanup-implementation-plan.md`](records/2026-08/2026-08-04-landing-monochrome-navigation-cleanup-implementation-plan.md).

Latest landing navigation, version-badge, and monochrome visual design: [`2026-08-04-landing-external-navigation-and-version-badge-cleanup-design.md`](records/2026-08/2026-08-04-landing-external-navigation-and-version-badge-cleanup-design.md).

Latest static landing Windows-download implementation plan: [`2026-08-04-static-landing-windows-download-implementation-plan.md`](records/2026-08/2026-08-04-static-landing-windows-download-implementation-plan.md).

Latest static landing Windows-download distribution design: [`2026-08-04-static-landing-native-downloads-design.md`](records/2026-08/2026-08-04-static-landing-native-downloads-design.md).

Latest desktop proportional-window and warm-startup implementation plan: [`2026-08-04-desktop-window-and-warm-startup-implementation-plan.md`](records/2026-08/2026-08-04-desktop-window-and-warm-startup-implementation-plan.md).

Latest desktop proportional-window and warm-startup design: [`2026-08-04-desktop-window-and-warm-startup-design.md`](records/2026-08/2026-08-04-desktop-window-and-warm-startup-design.md).

Latest landing-page platform download dialog implementation plan: [`2026-08-04-landing-platform-download-dialog-implementation-plan.md`](records/2026-08/2026-08-04-landing-platform-download-dialog-implementation-plan.md).

Latest landing-page platform download dialog design: [`2026-08-04-landing-platform-download-dialog-design.md`](records/2026-08/2026-08-04-landing-platform-download-dialog-design.md).

Latest natural Simplified Chinese landing-page implementation plan: [`2026-08-04-natural-chinese-landing-copy-implementation-plan.md`](records/2026-08/2026-08-04-natural-chinese-landing-copy-implementation-plan.md).

Latest natural Simplified Chinese landing-page copy design: [`2026-08-04-natural-chinese-landing-copy-design.md`](records/2026-08/2026-08-04-natural-chinese-landing-copy-design.md).

Latest independent-developer promotional landing-page implementation plan: [`2026-08-04-independent-developer-landing-page-implementation-plan.md`](records/2026-08/2026-08-04-independent-developer-landing-page-implementation-plan.md).
Latest long Tool-title timing contraction repair: [`2026-08-04-long-tool-title-timing-contraction-repair.md`](records/2026-08/2026-08-04-long-tool-title-timing-contraction-repair.md).

Latest FieldFlow and industrial Internet-of-Things Task closure incidents: [`2026-08-04-fieldflow-iot-task-closure-incidents.md`](records/2026-08/2026-08-04-fieldflow-iot-task-closure-incidents.md).

Latest Task lifecycle-authority incident covering stale operator-wake reopen and false force-majeure closure: [`2026-08-04-terminal-task-stale-operator-wake-reopen-incident.md`](records/2026-08/2026-08-04-terminal-task-stale-operator-wake-reopen-incident.md).

Latest Conversation card border and Tool disclosure repair: [`2026-08-04-conversation-card-border-and-tool-disclosure-repair.md`](records/2026-08/2026-08-04-conversation-card-border-and-tool-disclosure-repair.md).

Latest Work Ledger leaf-only highlight repair: [`2026-08-04-work-ledger-leaf-only-highlight.md`](records/2026-08/2026-08-04-work-ledger-leaf-only-highlight.md).

Latest Work Ledger density and Mission expansion repair: [`2026-08-03-work-ledger-density-and-mission-expansion-repair.md`](records/2026-08/2026-08-03-work-ledger-density-and-mission-expansion-repair.md).

Latest Build existing-Session runtime-ready repair: [`2026-08-03-build-existing-session-runtime-ready-repair.md`](records/2026-08/2026-08-03-build-existing-session-runtime-ready-repair.md).

Latest independent-developer promotional landing-page design: [`2026-08-03-independent-developer-landing-page-design.md`](records/2026-08/2026-08-03-independent-developer-landing-page-design.md).

Latest packaged desktop startup progress implementation plan: [`2026-08-03-packaged-startup-progress.md`](records/2026-08/2026-08-03-packaged-startup-progress.md).

Latest packaged desktop startup handoff repair: [`2026-08-03-packaged-startup-handoff-repair.md`](records/2026-08/2026-08-03-packaged-startup-handoff-repair.md).

Latest neutral Codex-style Tool wave: [`2026-08-04-neutral-codex-tool-wave.md`](records/2026-08/2026-08-04-neutral-codex-tool-wave.md).

Latest streaming conversation terminal activity and structured tool-detail design: [`2026-08-03-streaming-conversation-terminal-activity-design.md`](records/2026-08/2026-08-03-streaming-conversation-terminal-activity-design.md).

Latest streaming conversation terminal activity implementation plan: [`2026-08-03-streaming-conversation-terminal-activity-implementation-plan.md`](records/2026-08/2026-08-03-streaming-conversation-terminal-activity-implementation-plan.md).

Latest live activity rendering mock: [`streaming-conversation-live-activity-prototype.html`](artifacts/streaming-conversation-live-activity-prototype.html).

Latest unified light/dark list interaction design: [`2026-08-03-unified-list-interaction-design.md`](records/2026-08/2026-08-03-unified-list-interaction-design.md).

Latest right-side streaming conversation rendering prototype design: [`2026-08-03-streaming-conversation-rendering-prototype-design.md`](records/2026-08/2026-08-03-streaming-conversation-rendering-prototype-design.md).

Latest right-side streaming conversation rendering prototype implementation plan: [`2026-08-03-streaming-conversation-rendering-prototype-implementation-plan.md`](records/2026-08/2026-08-03-streaming-conversation-rendering-prototype-implementation-plan.md).

Latest right-side streaming conversation empty-state repair: [`2026-08-03-streaming-conversation-empty-state-repair.md`](records/2026-08/2026-08-03-streaming-conversation-empty-state-repair.md).

Latest right-side streaming conversation live activity repair: [`2026-08-03-streaming-conversation-live-activity-repair.md`](records/2026-08/2026-08-03-streaming-conversation-live-activity-repair.md).

Latest delegated context inline disclosure: [`2026-08-03-delegated-context-inline-disclosure.md`](records/2026-08/2026-08-03-delegated-context-inline-disclosure.md).

Latest conversation agent-boundary rhythm: [`2026-08-03-conversation-agent-boundary-rhythm.md`](records/2026-08/2026-08-03-conversation-agent-boundary-rhythm.md).

Latest right-side streaming conversation rendering review artifact: [`streaming-conversation-rendering-prototype.html`](artifacts/streaming-conversation-rendering-prototype.html).

Current Overlay style comparison for the same conversation mock: [`streaming-conversation-current-ui-comparison.html`](artifacts/streaming-conversation-current-ui-comparison.html).

Latest unified list interaction implementation plan: [`2026-08-03-unified-list-interaction-implementation-plan.md`](records/2026-08/2026-08-03-unified-list-interaction-implementation-plan.md).

Latest Overlay hover interaction responsiveness: [`2026-08-03-hover-interaction-responsiveness.md`](records/2026-08/2026-08-03-hover-interaction-responsiveness.md).

Latest native first-frame window reveal: [`2026-07-31-native-first-frame-window-reveal.md`](records/2026-07/2026-07-31-native-first-frame-window-reveal.md).

Latest Overlay runtime interaction performance optimization: [`2026-07-31-overlay-runtime-interaction-performance.md`](records/2026-07/2026-07-31-overlay-runtime-interaction-performance.md).

Latest Overlay startup surface and overscroll containment repair: [`2026-07-31-overlay-startup-and-overscroll-containment.md`](records/2026-07/2026-07-31-overlay-startup-and-overscroll-containment.md).

Latest empty AttachmentStore authority rebind repair: [`2026-07-31-empty-attachment-authority-rebind.md`](records/2026-07/2026-07-31-empty-attachment-authority-rebind.md).

Latest Prism complete subsystem-closure repair: [`2026-08-03-prism-complete-subsystem-closure.md`](records/2026-08/2026-08-03-prism-complete-subsystem-closure.md).

Latest AttachmentStore authority/runtime isolation repair: [`2026-08-03-attachment-authority-runtime-isolation.md`](records/2026-08/2026-08-03-attachment-authority-runtime-isolation.md).

Latest temporary-project Provider catalog invalidation repair: [`2026-08-03-temporary-project-provider-catalog-invalidation.md`](records/2026-08/2026-08-03-temporary-project-provider-catalog-invalidation.md).

Latest Provider runtime transport and global OAuth projection repair: [`2026-08-03-provider-runtime-transport-and-global-oauth-projection.md`](records/2026-08/2026-08-03-provider-runtime-transport-and-global-oauth-projection.md).

Latest Prism universal AInvest convergence repair: [`2026-08-03-prism-universal-ainvest-convergence.md`](records/2026-08/2026-08-03-prism-universal-ainvest-convergence.md).

Latest Prism semantic-evidence and review-closure repair: [`2026-08-03-prism-semantic-evidence-and-review-closure-repair.md`](records/2026-08/2026-08-03-prism-semantic-evidence-and-review-closure-repair.md).
Latest Conversation card status-dot retirement: [`2026-08-04-conversation-card-status-dot-retirement.md`](records/2026-08/2026-08-04-conversation-card-status-dot-retirement.md).

Latest native menu toolbar layout repair: [`2026-08-04-native-menu-toolbar-layout-repair.md`](records/2026-08/2026-08-04-native-menu-toolbar-layout-repair.md).

Latest native Browser popup-surface convergence: [`2026-08-04-native-browser-popup-surface-convergence.md`](records/2026-08/2026-08-04-native-browser-popup-surface-convergence.md).

Latest Browser annotation theme and hover-delay refinement: [`2026-08-04-browser-annotation-theme-and-hover-delay.md`](records/2026-08/2026-08-04-browser-annotation-theme-and-hover-delay.md).

Latest Browser context-menu style isolation: [`2026-08-04-browser-context-menu-style-isolation.md`](records/2026-08/2026-08-04-browser-context-menu-style-isolation.md).

Latest Review workspace scroll and layout repair: [`2026-08-04-review-workspace-scroll-and-layout.md`](records/2026-08/2026-08-04-review-workspace-scroll-and-layout.md).

Latest Workspace depth-shadow restoration: [`2026-08-04-workspace-depth-shadow-restoration.md`](records/2026-08/2026-08-04-workspace-depth-shadow-restoration.md).

Latest Browser-overlap and Review-tab close repair: [`2026-08-04-browser-overlap-and-review-tab-close.md`](records/2026-08/2026-08-04-browser-overlap-and-review-tab-close.md).

Latest shared native styled menu surface: [`2026-08-04-shared-native-styled-menu-surface.md`](records/2026-08/2026-08-04-shared-native-styled-menu-surface.md).

Latest streaming Conversation DOM-identity repair: [`2026-08-04-streaming-conversation-dom-identity.md`](records/2026-08/2026-08-04-streaming-conversation-dom-identity.md).

Latest Browser menu live-surface continuity repair: [`2026-08-04-browser-menu-live-surface-continuity.md`](records/2026-08/2026-08-04-browser-menu-live-surface-continuity.md).

Latest Workspace corner inner-outline correction: [`2026-08-04-workspace-corner-inner-outline.md`](records/2026-08/2026-08-04-workspace-corner-inner-outline.md).

Latest Conversation error-indicator title adjacency repair: [`2026-08-04-conversation-error-indicator-title-adjacency.md`](records/2026-08/2026-08-04-conversation-error-indicator-title-adjacency.md).

Latest Browser chrome control and menu occlusion repair: [`2026-08-03-browser-chrome-control-and-menu-occlusion.md`](records/2026-08/2026-08-03-browser-chrome-control-and-menu-occlusion.md).

Latest desktop Git branch-menu viewport and internal-scroll verification: [`2026-08-03-git-branch-menu-viewport-scroll.md`](records/2026-08/2026-08-03-git-branch-menu-viewport-scroll.md).

Latest Conversation error-indicator repair: [`2026-08-03-conversation-error-indicator.md`](records/2026-08/2026-08-03-conversation-error-indicator.md).

Latest Right Dock message-link navigation repair: [`2026-08-03-right-dock-message-link-navigation.md`](records/2026-08/2026-08-03-right-dock-message-link-navigation.md).

Latest Conversation full-height scrollbar containment repair: [`2026-08-03-conversation-full-height-scrollbar-containment.md`](records/2026-08/2026-08-03-conversation-full-height-scrollbar-containment.md).

Latest Workspace corner border convergence: [`2026-08-03-workspace-corner-border-convergence.md`](records/2026-08/2026-08-03-workspace-corner-border-convergence.md).

Latest Mission-only Work Ledger Task hierarchy repair: [`2026-08-03-work-ledger-mission-only-task-hierarchy.md`](records/2026-08/2026-08-03-work-ledger-mission-only-task-hierarchy.md).

Latest Task-message queued feedback repair: [`2026-08-03-task-message-queued-feedback.md`](records/2026-08/2026-08-03-task-message-queued-feedback.md).

Latest Overlay root-scroll blank-space repair: [`2026-08-03-overlay-root-scroll-blank-space-repair.md`](records/2026-08/2026-08-03-overlay-root-scroll-blank-space-repair.md).

Latest Mission Skill panel spacing repair: [`2026-08-03-mission-skill-panel-spacing.md`](records/2026-08/2026-08-03-mission-skill-panel-spacing.md).

Latest Provider refresh-icon spin repair: [`2026-08-03-provider-refresh-icon-spin.md`](records/2026-08/2026-08-03-provider-refresh-icon-spin.md).

Latest Composer mention-menu adaptive-height repair: [`2026-08-03-composer-mention-menu-adaptive-height.md`](records/2026-08/2026-08-03-composer-mention-menu-adaptive-height.md).

Latest Composer mode-pill height convergence: [`2026-08-03-composer-mode-pill-height-convergence.md`](records/2026-08/2026-08-03-composer-mode-pill-height-convergence.md).

Latest startup anonymous Project allocation repair: [`2026-08-03-startup-anonymous-project-allocation-repair.md`](records/2026-08/2026-08-03-startup-anonymous-project-allocation-repair.md).

Latest first anonymous Mission model handoff repair: [`2026-08-04-first-anonymous-mission-model-handoff-repair.md`](records/2026-08/2026-08-04-first-anonymous-mission-model-handoff-repair.md).

Latest Composer inline at-sign normal-input dismissal repair: [`2026-08-03-composer-inline-at-normal-input-dismissal.md`](records/2026-08/2026-08-03-composer-inline-at-normal-input-dismissal.md).

Latest runtime directory root convergence: [`2026-08-03-runtime-directory-root-convergence.md`](records/2026-08/2026-08-03-runtime-directory-root-convergence.md).

Latest Conversation Agent-divider retirement: [`2026-08-03-conversation-agent-divider-retirement.md`](records/2026-08/2026-08-03-conversation-agent-divider-retirement.md).

Latest Prism original product-design authority repair: [`2026-08-03-prism-original-product-design-authority.md`](records/2026-08/2026-08-03-prism-original-product-design-authority.md).

Latest Agent Session continuation and Prism Planner rearchitecture: [`2026-08-03-agent-session-continuation-and-prism-planner.md`](records/2026-08/2026-08-03-agent-session-continuation-and-prism-planner.md).

Latest Expert Squad canonical namespace display repair: [`2026-08-03-expert-squad-canonical-namespace-display.md`](records/2026-08/2026-08-03-expert-squad-canonical-namespace-display.md).

Latest Work Ledger pointer-geometry repair: [`2026-08-03-work-ledger-pointer-jitter-repair.md`](records/2026-08/2026-08-03-work-ledger-pointer-jitter-repair.md).

Latest Work Ledger Task running-spinner convergence: [`2026-08-03-work-ledger-task-running-spinner.md`](records/2026-08/2026-08-03-work-ledger-task-running-spinner.md).

Latest live-event control-plane resource convergence repair: [`2026-08-02-live-event-control-plane-resource-convergence.md`](records/2026-08/2026-08-02-live-event-control-plane-resource-convergence.md).

Latest progressive-list crisp disclosure label repair: [`2026-08-02-progressive-list-crisp-disclosure-label.md`](records/2026-08/2026-08-02-progressive-list-crisp-disclosure-label.md).

Latest Mission large Task delivery-closure granularity repair: [`2026-08-02-mission-task-delivery-closure-granularity.md`](records/2026-08/2026-08-02-mission-task-delivery-closure-granularity.md).

Latest Session loading performance root repair: [`2026-08-02-session-load-performance-root-repair.md`](records/2026-08/2026-08-02-session-load-performance-root-repair.md).

Latest Scheduled Automation scope rearchitecture: [`2026-08-02-scheduled-automation-scope-rearchitecture.md`](records/2026-08/2026-08-02-scheduled-automation-scope-rearchitecture.md).

Latest running Tool pulse visibility repair: [`2026-08-02-running-tool-pulse-visibility-repair.md`](records/2026-08/2026-08-02-running-tool-pulse-visibility-repair.md).

Latest phase-local Build closure orchestration repair: [`2026-08-02-phase-local-build-closure-orchestration.md`](records/2026-08/2026-08-02-phase-local-build-closure-orchestration.md).

Latest project-bootstrap interrupted-Task recovery lifecycle re-entry repair: [`2026-08-02-project-bootstrap-recovery-lifecycle-reentry-repair.md`](records/2026-08/2026-08-02-project-bootstrap-recovery-lifecycle-reentry-repair.md).

Latest Task acceptance, compaction, and large-Artifact root repair: [`2026-08-02-task-acceptance-compaction-and-large-artifact-repair.md`](records/2026-08/2026-08-02-task-acceptance-compaction-and-large-artifact-repair.md).

Latest same-Task repair-first Orchestrator policy: [`2026-08-02-same-task-repair-first-orchestration.md`](records/2026-08/2026-08-02-same-task-repair-first-orchestration.md).

Latest Sub-agent Right Dock bottom-follow root repair: [`2026-08-02-subagent-dock-bottom-follow-root-repair.md`](records/2026-08/2026-08-02-subagent-dock-bottom-follow-root-repair.md).

Latest large Build observation, coordination continuation, output-budget, and interrupted Task recovery root repair: [`2026-08-02-large-build-observation-and-interrupted-task-recovery.md`](records/2026-08/2026-08-02-large-build-observation-and-interrupted-task-recovery.md).

Latest Composer follow-up suggestion removal: [`2026-08-02-remove-composer-followup-suggestion.md`](records/2026-08/2026-08-02-remove-composer-followup-suggestion.md).

Latest Base optional Integrity and Visual Reviewer design: [`2026-08-02-base-optional-integrity-and-visual-reviewers.md`](records/2026-08/2026-08-02-base-optional-integrity-and-visual-reviewers.md).

Latest Mission held-Squad authority and Orchestrator prompt repair: [`2026-08-02-mission-squad-authority-and-orchestrator-prompt.md`](records/2026-08/2026-08-02-mission-squad-authority-and-orchestrator-prompt.md).

Latest Conversation scroll-owner regression repair: [`2026-08-02-conversation-scroll-owner-regression-repair.md`](records/2026-08/2026-08-02-conversation-scroll-owner-regression-repair.md).

Latest Mission selected-Squad stage-ownership calibration: [`2026-08-02-mission-selected-squad-stage-ownership-calibration.md`](records/2026-08/2026-08-02-mission-selected-squad-stage-ownership-calibration.md).

Latest Composer Expert Squad keyboard-selection and live-authoring repair: [`2026-08-02-composer-expert-squad-keyboard-and-live-authoring.md`](records/2026-08/2026-08-02-composer-expert-squad-keyboard-and-live-authoring.md).

Latest session-scoped Composer model repair: [`2026-08-02-session-scoped-composer-model-repair.md`](records/2026-08/2026-08-02-session-scoped-composer-model-repair.md).

Latest dispatch occurrence process-recovery root repair: [`2026-08-01-dispatch-occurrence-process-recovery-root-repair.md`](records/2026-08/2026-08-01-dispatch-occurrence-process-recovery-root-repair.md).

Latest Conversation Artifact event-routing repair: [`2026-08-01-conversation-artifact-event-routing-repair.md`](records/2026-08/2026-08-01-conversation-artifact-event-routing-repair.md).

Latest global Task-list lean projection repair: [`2026-08-01-global-task-list-lean-projection-restoration.md`](records/2026-08/2026-08-01-global-task-list-lean-projection-restoration.md).

Latest Research Studio built-in Expert Squad design: [`2026-08-01-research-studio-built-in-expert-squad.md`](records/2026-08/2026-08-01-research-studio-built-in-expert-squad.md).

Latest Work Ledger selected Mission-child visibility repair: [`2026-08-01-work-ledger-selected-mission-child-visibility.md`](records/2026-08/2026-08-01-work-ledger-selected-mission-child-visibility.md).

Latest built-in Expert Squad design: [`2026-08-01-advanced-parallel-expert-squad.md`](records/2026-08/2026-08-01-advanced-parallel-expert-squad.md).

Latest image-menu and empty failed-Chat-card repair: [`2026-08-02-image-menu-and-empty-error-card-repair.md`](records/2026-08/2026-08-02-image-menu-and-empty-error-card-repair.md).

Latest Work Ledger active Mission-child path repair: [`2026-08-02-work-ledger-active-mission-child-path.md`](records/2026-08/2026-08-02-work-ledger-active-mission-child-path.md).

Latest consecutive interaction-dialog identity repair: [`2026-08-02-consecutive-interaction-dialog-identity.md`](records/2026-08/2026-08-02-consecutive-interaction-dialog-identity.md).

Latest Composer pasted-image byte-capture repair: [`2026-08-01-composer-pasted-image-byte-capture.md`](records/2026-08/2026-08-01-composer-pasted-image-byte-capture.md).

Latest Base manifest runtime contract repair: [`2026-08-01-base-manifest-runtime-contract-repair.md`](records/2026-08/2026-08-01-base-manifest-runtime-contract-repair.md).

Latest Base default Expert Squad design: [`2026-08-01-base-default-expert-squad.md`](records/2026-08/2026-08-01-base-default-expert-squad.md).

Latest Goal control-plane and Delivery Slice rearchitecture: [`2026-08-01-goal-control-plane-delivery-slice-rearchitecture.md`](records/2026-08/2026-08-01-goal-control-plane-delivery-slice-rearchitecture.md).

Latest Agent output-limit and Architect provenance repair: [`2026-08-01-agent-output-limit-and-architect-provenance-repair.md`](records/2026-08/2026-08-01-agent-output-limit-and-architect-provenance-repair.md).

Latest root README Agent Harness positioning: [`2026-08-07-readme-agent-harness-positioning.md`](records/2026-08/2026-08-07-readme-agent-harness-positioning.md).

August 2026 records: [`specs/records/2026-08/README.md`](records/2026-08/README.md).




Latest general Mission Skill catalog restoration: [`2026-07-31-general-mission-skill-catalog-restoration.md`](records/2026-07/2026-07-31-general-mission-skill-catalog-restoration.md).

Latest Expert Squad continuation-wake provenance repair: [`2026-07-31-expert-squad-continuation-wake-provenance.md`](records/2026-07/2026-07-31-expert-squad-continuation-wake-provenance.md).

Latest global Composer attachment Project-boundary repair: [`2026-07-31-global-composer-attachment-project-boundary.md`](records/2026-07/2026-07-31-global-composer-attachment-project-boundary.md).

Latest built-in Mirror Prism Mission Skill removal: [`2026-07-31-remove-mirror-prism-cluster-mission-skill.md`](records/2026-07/2026-07-31-remove-mirror-prism-cluster-mission-skill.md).

Latest TaskArtifact bootstrap corruption isolation: [`2026-07-31-task-artifact-bootstrap-corruption-isolation.md`](records/2026-07/2026-07-31-task-artifact-bootstrap-corruption-isolation.md).

Latest Environment Popover click-close latency repair: [`2026-07-31-environment-popover-click-close-latency.md`](records/2026-07/2026-07-31-environment-popover-click-close-latency.md).

Latest Goal lifecycle dependency retirement plan: [`2026-07-31-goal-lifecycle-dependency-retirement-plan.md`](records/2026-07/2026-07-31-goal-lifecycle-dependency-retirement-plan.md).

Latest Conversation pending-thinking and empty-stop repair: [`2026-07-31-conversation-pending-thinking-and-empty-stop.md`](records/2026-07/2026-07-31-conversation-pending-thinking-and-empty-stop.md).

Latest Map Artifact basemap and route-rendering repair: [`2026-07-31-map-artifact-basemap-and-route-rendering.md`](records/2026-07/2026-07-31-map-artifact-basemap-and-route-rendering.md).

Latest Composer reference Popover continuity and two-line row repair: [`2026-07-31-composer-reference-popover-continuity-and-two-line-rows.md`](records/2026-07/2026-07-31-composer-reference-popover-continuity-and-two-line-rows.md).

Latest Overlay Worktree row-density refinement: [`2026-07-31-overlay-worktree-row-density.md`](records/2026-07/2026-07-31-overlay-worktree-row-density.md).

Latest Prism Requirement topology and coordination lifecycle repair: [`2026-07-31-prism-requirement-topology-and-coordination-lifecycle-repair.md`](records/2026-07/2026-07-31-prism-requirement-topology-and-coordination-lifecycle-repair.md).

Latest Settings control-plane and AttachmentStore authority isolation repair: [`2026-07-30-settings-control-plane-attachment-authority-isolation.md`](records/2026-07/2026-07-30-settings-control-plane-attachment-authority-isolation.md).

Historical Mission automatic Expert Squad production-phase design, superseded by the Composer-authorized held-Squad boundary: [`2026-07-30-mission-automatic-expert-squad-production-phase.md`](records/2026-07/2026-07-30-mission-automatic-expert-squad-production-phase.md).

Latest terminal-refill and Prompt-loop convergence repair: [`2026-07-30-terminal-refill-and-prompt-loop-convergence.md`](records/2026-07/2026-07-30-terminal-refill-and-prompt-loop-convergence.md).

Latest user-message status settlement repair: [`2026-07-30-user-message-status-settlement.md`](records/2026-07/2026-07-30-user-message-status-settlement.md).

Latest default Agent parallelism-five convergence: [`2026-07-30-default-agent-parallelism-five.md`](records/2026-07/2026-07-30-default-agent-parallelism-five.md).

Latest Orchestrator ready-frontier parallel dispatch repair: [`2026-07-30-orchestrator-ready-frontier-parallel-dispatch.md`](records/2026-07/2026-07-30-orchestrator-ready-frontier-parallel-dispatch.md).

Latest Composer Skill / Expert Squad selector and model-search refinement: [`2026-07-30-composer-reference-selector-and-model-search.md`](records/2026-07/2026-07-30-composer-reference-selector-and-model-search.md).

Latest Overlay close and Conversation chrome repair: [`2026-07-30-overlay-close-and-conversation-chrome-repair.md`](records/2026-07/2026-07-30-overlay-close-and-conversation-chrome-repair.md).

Latest v0.0.26beta work-branch convergence and native package: [`2026-07-30-v0.0.26beta-work-merge-and-native-package.md`](records/2026-07/2026-07-30-v0.0.26beta-work-merge-and-native-package.md).

Latest Mission entry scroll regression repair: [`2026-07-30-mission-entry-scroll-regression.md`](records/2026-07/2026-07-30-mission-entry-scroll-regression.md).

Latest Scheduled reference parity and complete project catalog repair: [`2026-07-30-scheduled-reference-parity-and-project-catalog.md`](records/2026-07/2026-07-30-scheduled-reference-parity-and-project-catalog.md).

Latest Visual QA Browser Preview evidence bridge repair: [`2026-07-30-visual-qa-browser-preview-evidence-bridge.md`](records/2026-07/2026-07-30-visual-qa-browser-preview-evidence-bridge.md).

Latest atomic Conversation source-switch projection repair: [`2026-07-30-conversation-projection-atomic-source-switch.md`](records/2026-07/2026-07-30-conversation-projection-atomic-source-switch.md).

Latest main-message card and compact Sub-agent surface parity: [`2026-07-31-main-message-card-subagent-surface-parity.md`](records/2026-07/2026-07-31-main-message-card-subagent-surface-parity.md).

Main-message card gradient introduction: [`2026-07-30-main-message-card-gradient.md`](records/2026-07/2026-07-30-main-message-card-gradient.md).

Latest OpenCorvus / WorkBuddy / QoderWork / Multica / Codex unified real-requirement benchmark catalog: [`opencorvus-workbuddy-qoderwork-multica-codex-benchmark-catalog.md`](artifacts/opencorvus-workbuddy-qoderwork-multica-codex-benchmark-catalog.md), with its implementation record in [`2026-07-30-cross-product-benchmark-catalog.md`](records/2026-07/2026-07-30-cross-product-benchmark-catalog.md).

Five-client long-chain business and development benchmark requirements: [`五客户端长链路业务与开发需求.md`](artifacts/五客户端长链路业务与开发需求.md).

Latest sub-agent scroll, Composer model, and Dock tab-chooser repair: [`2026-07-30-subagent-scroll-composer-model-and-dock-tab-chooser.md`](records/2026-07/2026-07-30-subagent-scroll-composer-model-and-dock-tab-chooser.md).

Latest rounded Workbench corner without a background layer: [`2026-07-30-workspace-rounded-corner-without-background-layer.md`](records/2026-07/2026-07-30-workspace-rounded-corner-without-background-layer.md).

Latest Conversation Goal badge title placement: [`2026-07-30-conversation-goal-badge-title-placement.md`](records/2026-07/2026-07-30-conversation-goal-badge-title-placement.md).

Latest Conversation running-dot and hover-time refinement: [`2026-07-30-conversation-running-dot-and-hover-time.md`](records/2026-07/2026-07-30-conversation-running-dot-and-hover-time.md).

Latest Right Dock header divider restoration: [`2026-07-30-right-dock-header-divider-restoration.md`](records/2026-07/2026-07-30-right-dock-header-divider-restoration.md).

Latest Project, Goal, and Requirement progressive lists: [`2026-07-30-project-goal-requirement-progressive-lists.md`](records/2026-07/2026-07-30-project-goal-requirement-progressive-lists.md).

Latest progressive-list metric indentation and collapsed occlusion refinement: [`2026-07-30-progressive-list-indentation-and-occlusion.md`](records/2026-07/2026-07-30-progressive-list-indentation-and-occlusion.md).

Latest Tool disclosure text alignment and hierarchy: [`2026-07-30-tool-disclosure-text-alignment-and-hierarchy.md`](records/2026-07/2026-07-30-tool-disclosure-text-alignment-and-hierarchy.md).

Latest Multica-inspired Mailbox workspace redesign: [`2026-07-30-mailbox-multica-inspired-workspace-redesign.md`](records/2026-07/2026-07-30-mailbox-multica-inspired-workspace-redesign.md).

Latest Right Dock Goal and Requirement disclosures: [`2026-07-30-right-dock-goal-requirement-disclosures.md`](records/2026-07/2026-07-30-right-dock-goal-requirement-disclosures.md).

Latest Right Dock Architecture frontend hiding: [`2026-07-30-right-dock-architecture-frontend-hiding.md`](records/2026-07/2026-07-30-right-dock-architecture-frontend-hiding.md).

Latest workspace corner layer removal: [`2026-07-30-workspace-corner-layer-removal.md`](records/2026-07/2026-07-30-workspace-corner-layer-removal.md).

Latest parent execution wave scope: [`2026-07-30-parent-execution-wave-scope.md`](records/2026-07/2026-07-30-parent-execution-wave-scope.md).

Latest Goals workbench leading summary and row composition: [`2026-07-30-goals-workbench-leading-summary-and-row-composition.md`](records/2026-07/2026-07-30-goals-workbench-leading-summary-and-row-composition.md).

Latest Right Dock stable active-tab surface: [`2026-07-30-right-dock-stable-active-tab-surface.md`](records/2026-07/2026-07-30-right-dock-stable-active-tab-surface.md).

Latest Right Dock new-tab active-selection repair: [`2026-07-30-right-dock-new-tab-active-selection.md`](records/2026-07/2026-07-30-right-dock-new-tab-active-selection.md).

Latest delegated-context color harmony: [`2026-07-30-delegated-context-color-harmony.md`](records/2026-07/2026-07-30-delegated-context-color-harmony.md).

Latest Settings Code / Work information architecture convergence: [`2026-07-30-settings-code-work-information-architecture.md`](records/2026-07/2026-07-30-settings-code-work-information-architecture.md).

Latest v0.0.25beta native packaging: [`2026-07-30-v0.0.25beta-native-packaging.md`](records/2026-07/2026-07-30-v0.0.25beta-native-packaging.md).

Latest Sub-Agent tab border and menu-count refinement: [`2026-07-30-subagent-tab-border-and-menu-count.md`](records/2026-07/2026-07-30-subagent-tab-border-and-menu-count.md).

Latest Conversation neutral canvas and message-card colors: [`2026-07-30-conversation-neutral-surface-colors.md`](records/2026-07/2026-07-30-conversation-neutral-surface-colors.md).

Latest static Work-card wave scope correction: [`2026-07-30-work-card-static-wave-scope.md`](records/2026-07/2026-07-30-work-card-static-wave-scope.md).

Latest same-row header icon size convergence: [`2026-07-30-header-row-icon-size-convergence.md`](records/2026-07/2026-07-30-header-row-icon-size-convergence.md).

Latest Orchestrator capability-search startup visibility repair plan: [`2026-07-30-orchestrator-capability-search-startup-visibility-repair-plan.md`](records/2026-07/2026-07-30-orchestrator-capability-search-startup-visibility-repair-plan.md).

Latest Composer context/model-pill visual convergence: [`2026-07-30-composer-context-pill-transparent-convergence.md`](records/2026-07/2026-07-30-composer-context-pill-transparent-convergence.md).

Latest Panel Create Task queue-question retirement: [`2026-07-30-panel-create-task-queue-question-retirement.md`](records/2026-07/2026-07-30-panel-create-task-queue-question-retirement.md).

Latest Composer mention pill and atomic-editing repair: [`2026-07-30-composer-mention-pill-atomic-editing.md`](records/2026-07/2026-07-30-composer-mention-pill-atomic-editing.md).

Latest Task-title debug-copy regression repair: [`2026-07-30-task-title-debug-copy-regression.md`](records/2026-07/2026-07-30-task-title-debug-copy-regression.md).

Latest complete Interactive Artifact rendering audit and repair: [`2026-07-29-interactive-artifact-rendering-completeness.md`](records/2026-07/2026-07-29-interactive-artifact-rendering-completeness.md).

Latest Presentation Artifact display and render-retention repair: [`2026-07-29-presentation-artifact-display-repair.md`](records/2026-07/2026-07-29-presentation-artifact-display-repair.md).

Latest Chat automatic Work-routing removal: [`2026-07-29-chat-automatic-work-routing-removal.md`](records/2026-07/2026-07-29-chat-automatic-work-routing-removal.md).

Current Code and Work Agent platform architecture: [`17-code-work-agent-platform.md`](current/architecture/17-code-work-agent-platform.md).

Latest Work harness and Chat/Mission infrastructure convergence: [`2026-07-29-work-harness-chat-mission-infrastructure-convergence.md`](records/2026-07/2026-07-29-work-harness-chat-mission-infrastructure-convergence.md).

Latest anonymous Project deletion and suffix repair: [`2026-07-29-anonymous-project-deletion-and-suffix.md`](records/2026-07/2026-07-29-anonymous-project-deletion-and-suffix.md).

Latest Provider loading failure isolation: [`2026-07-29-provider-loading-failure-isolation.md`](records/2026-07/2026-07-29-provider-loading-failure-isolation.md).

Latest global New Chat lazy Project persistence repair: [`2026-07-29-global-new-chat-lazy-project-persistence.md`](records/2026-07/2026-07-29-global-new-chat-lazy-project-persistence.md).

Latest global Composer Mission reference routing repair: [`2026-07-29-global-composer-mission-reference-routing.md`](records/2026-07/2026-07-29-global-composer-mission-reference-routing.md).

Latest edge-to-edge Conversation surface correction: [`2026-07-29-conversation-edge-to-edge-surface.md`](records/2026-07/2026-07-29-conversation-edge-to-edge-surface.md).

Latest Agent wave scope and trailing Tool disclosure: [`2026-07-29-agent-wave-and-trailing-tool-disclosure.md`](records/2026-07/2026-07-29-agent-wave-and-trailing-tool-disclosure.md).

Latest left-rail command icon optical sizing: [`2026-07-29-left-rail-command-icon-optical-size.md`](records/2026-07/2026-07-29-left-rail-command-icon-optical-size.md).

Latest Right Dock active-tab hover surface: [`2026-07-29-right-dock-active-tab-hover.md`](records/2026-07/2026-07-29-right-dock-active-tab-hover.md).

Latest Composer model-trigger neutral parity: [`2026-07-29-composer-model-trigger-neutral-parity.md`](records/2026-07/2026-07-29-composer-model-trigger-neutral-parity.md).

Latest Composer shadow parity: [`2026-07-29-composer-shadow-parity.md`](records/2026-07/2026-07-29-composer-shadow-parity.md).

Latest Tool disclosure state icons: [`2026-07-29-tool-disclosure-state-icons.md`](records/2026-07/2026-07-29-tool-disclosure-state-icons.md).

Latest Conversation and Right Dock surface convergence: [`2026-07-29-conversation-dock-surface-convergence.md`](records/2026-07/2026-07-29-conversation-dock-surface-convergence.md).

Latest running execution wave scope and narrative contrast correction: [2026-07-29-running-execution-wave-scope-and-text-contrast.md](records/2026-07/2026-07-29-running-execution-wave-scope-and-text-contrast.md).

Latest Right Dock Chrome-style adaptive tab width: [`2026-07-29-right-dock-chrome-adaptive-tab-width.md`](records/2026-07/2026-07-29-right-dock-chrome-adaptive-tab-width.md).

Latest task rename dialog-title correction: [`2026-07-29-task-rename-dialog-title.md`](records/2026-07/2026-07-29-task-rename-dialog-title.md).

Latest Composer model selection and Multica import boundary: [`2026-07-29-composer-model-selection-and-multica-import.md`](records/2026-07/2026-07-29-composer-model-selection-and-multica-import.md).

Latest Windows database schema restore repair: [`2026-07-29-windows-database-schema-restore.md`](records/2026-07/2026-07-29-windows-database-schema-restore.md).

Latest conversation and running-Tool text wave: [`2026-07-29-conversation-streaming-text-wave.md`](records/2026-07/2026-07-29-conversation-streaming-text-wave.md).

Latest OfficeCLI Windows runtime digest repair: [`2026-07-29-officecli-windows-runtime-digest-repair.md`](records/2026-07/2026-07-29-officecli-windows-runtime-digest-repair.md).

Latest Tool-call tone and rhythm convergence: [`2026-07-29-tool-call-tone-and-rhythm-convergence.md`](records/2026-07/2026-07-29-tool-call-tone-and-rhythm-convergence.md).

Latest Composer Code / Work selected-state contrast: [`2026-07-29-composer-mode-selected-state-contrast.md`](records/2026-07/2026-07-29-composer-mode-selected-state-contrast.md).

Latest workspace corner shadow confinement: [`2026-07-29-workspace-corner-shadow-confinement.md`](records/2026-07/2026-07-29-workspace-corner-shadow-confinement.md).

Latest Windows Task Artifact fsync repair: [`2026-07-29-windows-task-artifact-fsync.md`](records/2026-07/2026-07-29-windows-task-artifact-fsync.md).

Latest Composer mention keyboard-scroll repair: [`2026-07-29-composer-mention-keyboard-scroll.md`](records/2026-07/2026-07-29-composer-mention-keyboard-scroll.md).

Latest Sub-agent progress Codex hover refinement: [`2026-07-29-subagent-progress-codex-hover.md`](records/2026-07/2026-07-29-subagent-progress-codex-hover.md).
Latest Mirror Watch aggregation stability repair: [`2026-07-29-mirror-watch-aggregation-stability.md`](records/2026-07/2026-07-29-mirror-watch-aggregation-stability.md).

Latest UI automated-test prohibition: [`2026-07-29-ui-automated-test-prohibition.md`](records/2026-07/2026-07-29-ui-automated-test-prohibition.md).

Latest single New Chat Dock entry convergence: [`2026-07-29-single-new-chat-dock-entry.md`](records/2026-07/2026-07-29-single-new-chat-dock-entry.md).

Latest Mirror Watch typed expert publication and aggregation boundary: [`2026-07-29-mirror-watch-typed-expert-publication.md`](records/2026-07/2026-07-29-mirror-watch-typed-expert-publication.md).

Latest Code / Work Composer and grouped-reference convergence: [`2026-07-29-code-work-composer-and-grouped-references.md`](records/2026-07/2026-07-29-code-work-composer-and-grouped-references.md).

Latest conversation deliverable-summary correction: [`2026-07-28-conversation-deliverable-summary-correction.md`](records/2026-07/2026-07-28-conversation-deliverable-summary-correction.md).

Latest Conversation full-height scrollbar and Composer alignment repair: [`2026-07-28-conversation-full-height-scrollbar-composer-alignment.md`](records/2026-07/2026-07-28-conversation-full-height-scrollbar-composer-alignment.md).

Latest Sub-agent running surface wave and selection stability repair: [`2026-07-28-subagent-running-surface-wave-and-selection-stability.md`](records/2026-07/2026-07-28-subagent-running-surface-wave-and-selection-stability.md).

Latest Codex-style image preview surface: [`2026-07-28-codex-image-preview-surface.md`](records/2026-07/2026-07-28-codex-image-preview-surface.md).

Latest Screenshot Browser inline group-count repair: [`2026-07-28-screenshot-browser-inline-group-count.md`](records/2026-07/2026-07-28-screenshot-browser-inline-group-count.md).

Latest Goals summary navigation and row convergence: [`2026-07-28-goals-summary-navigation-and-row-convergence.md`](records/2026-07/2026-07-28-goals-summary-navigation-and-row-convergence.md).

Latest Right Dock overflow icon-only repair: [`2026-07-28-right-dock-overflow-icon-only.md`](records/2026-07/2026-07-28-right-dock-overflow-icon-only.md).

Latest Agent-card Goal marker: [`2026-07-28-agent-card-goal-marker.md`](records/2026-07/2026-07-28-agent-card-goal-marker.md).

Latest Review change-agent identity repair: [`2026-07-28-review-change-agent-identity.md`](records/2026-07/2026-07-28-review-change-agent-identity.md).

Latest workspace top-left radius restoration: [`2026-07-28-workspace-top-left-radius-restoration.md`](records/2026-07/2026-07-28-workspace-top-left-radius-restoration.md).

Latest Tool disclosure summary/expanded-row size parity: [`2026-07-28-tool-disclosure-size-parity.md`](records/2026-07/2026-07-28-tool-disclosure-size-parity.md).

Latest Handoff context label: [`2026-07-28-handoff-context-label.md`](records/2026-07/2026-07-28-handoff-context-label.md).

Latest Projects single-section convergence: [`2026-07-28-projects-single-section-convergence.md`](records/2026-07/2026-07-28-projects-single-section-convergence.md).

Latest Review Modified preview-body repair: [`2026-07-28-review-modified-preview-body-repair.md`](records/2026-07/2026-07-28-review-modified-preview-body-repair.md).

Latest Environment Task-heading removal: [`2026-07-28-environment-task-heading-removal.md`](records/2026-07/2026-07-28-environment-task-heading-removal.md).

Latest Environment content-clearance and scrollbar-anchor repair: [`2026-07-28-environment-content-clearance-scrollbar-anchor.md`](records/2026-07/2026-07-28-environment-content-clearance-scrollbar-anchor.md).

Latest Mailbox hover Search visibility repair: [2026-07-28-mailbox-hover-search-visibility.md](records/2026-07/2026-07-28-mailbox-hover-search-visibility.md).

Latest fullscreen Conversation scrollbar repair: [`2026-07-28-conversation-fullscreen-scrollbar-repair.md`](records/2026-07/2026-07-28-conversation-fullscreen-scrollbar-repair.md).

Historical Goal-attempt shutdown and retry design, superseded by the current Delivery Slice architecture: [`2026-07-28-goal-attempt-shutdown-retry-convergence.md`](records/2026-07/2026-07-28-goal-attempt-shutdown-retry-convergence.md).

Latest work-v0.0.23beta-yr-0728 merge and native package: [`2026-07-28-work-v0.0.23beta-yr-0728-merge-and-package.md`](records/2026-07/2026-07-28-work-v0.0.23beta-yr-0728-merge-and-package.md).

Latest v0.0.23beta branch bump and macOS ARM64 matrix package: [`2026-07-28-v0.0.23beta-branch-bump-and-matrix-package.md`](records/2026-07/2026-07-28-v0.0.23beta-branch-bump-and-matrix-package.md).

Latest conversation Turn Artifact projection repair: [`2026-08-02-conversation-turn-artifact-projection-repair.md`](records/2026-08/2026-08-02-conversation-turn-artifact-projection-repair.md).

Latest Scheduled and Settings design-language convergence: [`2026-07-28-scheduled-settings-convergence.md`](records/2026-07/2026-07-28-scheduled-settings-convergence.md).

Latest Prism surface concurrency and Frontend Research screenshot-resource repair: [`2026-07-28-prism-surface-concurrency-and-research-screenshot-resources.md`](records/2026-07/2026-07-28-prism-surface-concurrency-and-research-screenshot-resources.md).

Latest Sub-agent conversation refresh-storm repair: [`2026-07-28-subagent-conversation-refresh-storm-repair.md`](records/2026-07/2026-07-28-subagent-conversation-refresh-storm-repair.md).

Latest external Skill discovery isolation repair: [`2026-07-28-external-skill-discovery-isolation.md`](records/2026-07/2026-07-28-external-skill-discovery-isolation.md).

Latest conversation scrollport/Composer boundary repair: [`2026-07-28-conversation-scrollport-composer-boundary-repair.md`](records/2026-07/2026-07-28-conversation-scrollport-composer-boundary-repair.md).

Latest Overlay runtime database isolation and stale-install cleanup: [`2026-07-28-overlay-runtime-database-isolation.md`](records/2026-07/2026-07-28-overlay-runtime-database-isolation.md).

Latest invalid test and fixture cleanup: [`2026-07-28-invalid-test-fixture-cleanup.md`](records/2026-07/2026-07-28-invalid-test-fixture-cleanup.md).

Latest v0.0.22beta macOS ARM64 repackage: [`2026-07-28-v0.0.22beta-latest-repackage.md`](records/2026-07/2026-07-28-v0.0.22beta-latest-repackage.md).

Latest v0.0.22beta branch bump and macOS ARM64 matrix package: [`2026-07-28-v0.0.22beta-branch-bump-and-matrix-package.md`](records/2026-07/2026-07-28-v0.0.22beta-branch-bump-and-matrix-package.md).

Latest dispatch-agent Tool-name clipping repair: [`2026-07-28-dispatch-agent-tool-name-clipping-repair.md`](records/2026-07/2026-07-28-dispatch-agent-tool-name-clipping-repair.md).

Latest Sub-agent thumbnail height-boundary repair: [`2026-07-28-subagent-thumbnail-height-boundary.md`](records/2026-07/2026-07-28-subagent-thumbnail-height-boundary.md).

Latest Sub-agent card pulse restraint: [`2026-07-28-subagent-card-pulse-restraint.md`](records/2026-07/2026-07-28-subagent-card-pulse-restraint.md).

Latest Architect selection and cancellation attribution repair: [`2026-07-28-architect-selection-cancellation-attribution-repair.md`](records/2026-07/2026-07-28-architect-selection-cancellation-attribution-repair.md).

Latest conversation terminal Artifact overview repair: [`2026-07-28-conversation-terminal-artifact-overview-repair.md`](records/2026-07/2026-07-28-conversation-terminal-artifact-overview-repair.md).

Latest package-tool Artifact publication repair: [`2026-07-28-package-tool-artifact-publication-repair.md`](records/2026-07/2026-07-28-package-tool-artifact-publication-repair.md).

Latest conversation persistent-scrollbar repair: [`2026-07-28-conversation-persistent-scrollbar.md`](records/2026-07/2026-07-28-conversation-persistent-scrollbar.md).

Latest Browser Preview manual address navigation: [`2026-07-28-browser-preview-manual-address-navigation.md`](records/2026-07/2026-07-28-browser-preview-manual-address-navigation.md).

Latest Settings titlebar menu interaction-layer repair: [`2026-07-28-settings-titlebar-menu-interaction-layer-repair.md`](records/2026-07/2026-07-28-settings-titlebar-menu-interaction-layer-repair.md).

Latest landing CTA contrast and remote source repair: [`2026-07-28-landing-cta-contrast-and-remote-source.md`](records/2026-07/2026-07-28-landing-cta-contrast-and-remote-source.md).

Latest promotional landing image preview: [`2026-07-28-landing-image-preview.md`](records/2026-07/2026-07-28-landing-image-preview.md).

Latest empty-home platform task examples: [`2026-07-28-empty-home-platform-task-examples.md`](records/2026-07/2026-07-28-empty-home-platform-task-examples.md).

Latest left Dock normal-typography restoration: [`2026-07-28-left-dock-normal-typography-restoration.md`](records/2026-07/2026-07-28-left-dock-normal-typography-restoration.md).

Latest Environment panel design-language convergence: [`2026-07-28-environment-panel-design-language-convergence.md`](records/2026-07/2026-07-28-environment-panel-design-language-convergence.md).

Latest Overlay header-plane and brand alignment repair: [`2026-07-27-overlay-header-plane-and-brand-alignment.md`](records/2026-07/2026-07-27-overlay-header-plane-and-brand-alignment.md).

Latest Scheduled Automation usability repair: [`2026-07-27-scheduled-automation-usability-repair.md`](records/2026-07/2026-07-27-scheduled-automation-usability-repair.md).

Latest v0.0.21beta work-branch convergence: [`2026-07-27-v0.0.21beta-work-branch-convergence.md`](records/2026-07/2026-07-27-v0.0.21beta-work-branch-convergence.md).

Latest Sub-agent conversation tab-overflow repair: [`2026-07-27-subagent-conversation-tab-overflow.md`](records/2026-07/2026-07-27-subagent-conversation-tab-overflow.md).

Latest message-card border removal: [`2026-07-27-message-card-border-removal.md`](records/2026-07/2026-07-27-message-card-border-removal.md).

Latest Overlay radius and input-weight convergence: [`2026-07-27-overlay-radius-and-input-weight-convergence.md`](records/2026-07/2026-07-27-overlay-radius-and-input-weight-convergence.md).

Latest Settings About navigation-flow repair: [`2026-07-27-settings-about-navigation-flow.md`](records/2026-07/2026-07-27-settings-about-navigation-flow.md).

Latest empty-home practical task examples: [`2026-07-27-empty-home-task-examples.md`](records/2026-07/2026-07-27-empty-home-task-examples.md).

Latest macOS Composer Pinyin Enter and function-key repair: [`2026-07-27-macos-composer-ime-enter-and-function-key-repair.md`](records/2026-07/2026-07-27-macos-composer-ime-enter-and-function-key-repair.md).

Latest conversation Artifact file-summary design: [`2026-07-27-conversation-artifact-file-summary.md`](records/2026-07/2026-07-27-conversation-artifact-file-summary.md).

Latest repository quality audit: [`2026-07-27-repository-quality-audit.md`](records/2026-07/2026-07-27-repository-quality-audit.md).

Latest Goal execution activity projection repair: [`2026-07-27-goal-execution-activity-projection.md`](records/2026-07/2026-07-27-goal-execution-activity-projection.md).

Latest Windows client frame and MOSA visible-brand repair: [`2026-08-04-windows-frame-and-mosa-visible-brand.md`](records/2026-08/2026-08-04-windows-frame-and-mosa-visible-brand.md).

Latest OpenCorvus real-client product recording: [`2026-07-28-real-client-promo-recording.md`](records/2026-07/2026-07-28-real-client-promo-recording.md).

OpenCorvus product-demo landing page foundation: [`2026-07-27-codebuddy-inspired-product-demo-landing.md`](records/2026-07/2026-07-27-codebuddy-inspired-product-demo-landing.md).

Latest Desktop started-Task recovery scope repair: [`2026-07-27-desktop-started-task-recovery-scope-repair.md`](records/2026-07/2026-07-27-desktop-started-task-recovery-scope-repair.md).

Latest side-panel squeeze motion: [`2026-07-27-side-panel-squeeze-motion.md`](records/2026-07/2026-07-27-side-panel-squeeze-motion.md).

Latest Environment click motion and toolbar-order correction: [`2026-07-27-environment-click-motion-and-toolbar-order.md`](records/2026-07/2026-07-27-environment-click-motion-and-toolbar-order.md).

Latest Task-title Mission-child status-index repair: [`2026-07-27-task-title-mission-child-status-index.md`](records/2026-07/2026-07-27-task-title-mission-child-status-index.md).

Latest Environment responsive docking and conversation-aware presentation repair: [`2026-07-27-environment-panel-responsive-docking-and-conversation-presentation.md`](records/2026-07/2026-07-27-environment-panel-responsive-docking-and-conversation-presentation.md).

Latest Composer Chat/Mission pointer-focus ring repair: [`2026-07-27-composer-intent-pointer-focus-ring.md`](records/2026-07/2026-07-27-composer-intent-pointer-focus-ring.md).

Latest Mailbox hover-region lifecycle repair: [`2026-07-27-mailbox-hover-region-lifecycle.md`](records/2026-07/2026-07-27-mailbox-hover-region-lifecycle.md).

Latest task-title usage tooltip refinement: [`2026-07-27-task-title-usage-tooltip.md`](records/2026-07/2026-07-27-task-title-usage-tooltip.md).

Latest Right Dock half-length tab refinement: [`2026-07-27-right-dock-half-length-tabs.md`](records/2026-07/2026-07-27-right-dock-half-length-tabs.md).

Latest Sub-agent card pulse and Tool status-label removal: [`2026-07-27-subagent-card-pulse-and-tool-status-removal.md`](records/2026-07/2026-07-27-subagent-card-pulse-and-tool-status-removal.md).

Latest compiled Artifact Search schema initialization repair: [`2026-07-27-compiled-artifact-search-schema-initialization.md`](records/2026-07/2026-07-27-compiled-artifact-search-schema-initialization.md).

Latest packaged package-tool Zod ownership repair: [`2026-07-27-packaged-package-tool-zod-ownership.md`](records/2026-07/2026-07-27-packaged-package-tool-zod-ownership.md).

Latest message-card uppercase identity and overflow-action refinement: [`2026-07-27-message-card-uppercase-and-overflow-actions.md`](records/2026-07/2026-07-27-message-card-uppercase-and-overflow-actions.md).

Latest Project-row New Chat lazy-persistence repair: [`2026-07-27-project-new-chat-lazy-persistence.md`](records/2026-07/2026-07-27-project-new-chat-lazy-persistence.md).

Latest Sub-agent grid dynamic-split reactivity repair: [`2026-07-27-subagent-grid-dynamic-split-reactivity.md`](records/2026-07/2026-07-27-subagent-grid-dynamic-split-reactivity.md).

Latest anonymous task project and followup convergence repair: [`2026-07-27-anonymous-task-project-and-followup-convergence.md`](records/2026-07/2026-07-27-anonymous-task-project-and-followup-convergence.md).

Latest Work Ledger project-selection order stability repair: [`2026-07-27-work-ledger-project-selection-order-stability.md`](records/2026-07/2026-07-27-work-ledger-project-selection-order-stability.md).

Latest Task Queue descendant-activity heartbeat repair: [`2026-07-27-task-queue-descendant-activity-heartbeat.md`](records/2026-07/2026-07-27-task-queue-descendant-activity-heartbeat.md).

Latest projected-worker Task Artifact publication repair: [`2026-07-27-projected-worker-task-artifact-publication.md`](records/2026-07/2026-07-27-projected-worker-task-artifact-publication.md).

Latest Chat-to-Mission recommendation confirmation: [`2026-07-27-chat-mission-recommendation-confirmation.md`](records/2026-07/2026-07-27-chat-mission-recommendation-confirmation.md).

Latest anonymous-project Mission classification repair: [`2026-07-27-anonymous-project-mission-classification-repair.md`](records/2026-07/2026-07-27-anonymous-project-mission-classification-repair.md).

Latest Overlay Markdown deliverable-link navigation repair: [`2026-07-27-overlay-markdown-deliverable-link-navigation.md`](records/2026-07/2026-07-27-overlay-markdown-deliverable-link-navigation.md).

Latest active Tool motion repair: [`2026-07-27-active-tool-wave-all-agent-surfaces.md`](records/2026-07/2026-07-27-active-tool-wave-all-agent-surfaces.md).

Latest database schema-reset health false-positive repair: [`2026-07-27-database-schema-health-false-positive.md`](records/2026-07/2026-07-27-database-schema-health-false-positive.md).

Latest Prism fresh-21 canonical Artifact persistence incident: [`2026-07-26-prism-fresh-21-canonical-artifact-persistence.md`](records/2026-07/2026-07-26-prism-fresh-21-canonical-artifact-persistence.md).

Latest Subagent delegated-context Markdown and typography repair: [`2026-07-26-subagent-delegated-context-markdown-typography.md`](records/2026-07/2026-07-26-subagent-delegated-context-markdown-typography.md).

Latest Codex-parity Scheduled Automations implementation: [`2026-07-26-codex-parity-scheduled-automations.md`](records/2026-07/2026-07-26-codex-parity-scheduled-automations.md).

Latest conversation, Environment, and Mailbox hover repair: [`2026-07-25-conversation-environment-mailbox-hover-repair.md`](records/2026-07/2026-07-25-conversation-environment-mailbox-hover-repair.md).

Latest Environment Changes and project-local environment implementation: [`2026-07-24-environment-changes-and-local-environment.md`](records/2026-07/2026-07-24-environment-changes-and-local-environment.md).

Latest light-rail reference gradient implementation: [`2026-07-24-light-rail-reference-gradient.md`](records/2026-07/2026-07-24-light-rail-reference-gradient.md).
Latest VS Code Extension product retirement: [`2026-07-26-vscode-extension-retirement.md`](records/2026-07/2026-07-26-vscode-extension-retirement.md).

Latest continuous independent GUI/runtime/single-source quality audit: [`2026-07-26-continuous-independent-gui-quality-audit.md`](records/2026-07/2026-07-26-continuous-independent-gui-quality-audit.md).

Latest active/passive cross-model compaction repair: [`2026-07-26-active-passive-compaction-model-matrix.md`](records/2026-07/2026-07-26-active-passive-compaction-model-matrix.md).

Latest Environment menu, Subagents, and shared-radius refinement: [`2026-07-26-environment-menu-subagents-and-radius-refinement.md`](records/2026-07/2026-07-26-environment-menu-subagents-and-radius-refinement.md).

Latest Agent-card live Tool activity repair: [`2026-07-26-agent-card-live-tool-activity.md`](records/2026-07/2026-07-26-agent-card-live-tool-activity.md).

Latest unified Task Artifact catalog and exact-read protocol: [`2026-07-26-unified-task-artifact-catalog-protocol.md`](records/2026-07/2026-07-26-unified-task-artifact-catalog-protocol.md).

Latest Prism frontend-design runtime incident repair: [`2026-07-26-prism-fresh-18-frontend-design-runtime-incident.md`](records/2026-07/2026-07-26-prism-fresh-18-frontend-design-runtime-incident.md).

Latest Prism RequirementSet handoff lifecycle repair: [`2026-07-26-prism-requirement-set-handoff-lifecycle.md`](records/2026-07/2026-07-26-prism-requirement-set-handoff-lifecycle.md).

Latest Prism source-dispatch input stability repair: [`2026-07-26-prism-source-dispatch-input-stability.md`](records/2026-07/2026-07-26-prism-source-dispatch-input-stability.md).

Latest Task webpage-evidence directory-authority repair: [`2026-07-26-task-webpage-evidence-directory-authority.md`](records/2026-07/2026-07-26-task-webpage-evidence-directory-authority.md).

Latest Prism surface-evidence fan-out and resource-stability repair: [`2026-07-26-prism-surface-evidence-fanout-resource-stability.md`](records/2026-07/2026-07-26-prism-surface-evidence-fanout-resource-stability.md).

Latest Interaction dialog scroll/footer and message-header control convergence: [`2026-07-25-interaction-dialog-scroll-footer-and-header-control-convergence.md`](records/2026-07/2026-07-25-interaction-dialog-scroll-footer-and-header-control-convergence.md).

Latest direct Prism Mission run and Overlay benchmark retirement: [`2026-07-25-overlay-web-benchmark-retirement-and-direct-prism-run.md`](records/2026-07/2026-07-25-overlay-web-benchmark-retirement-and-direct-prism-run.md).

Latest research-to-deliverable E01–E10 execution and repair benchmark: [`2026-07-25-research-deliverable-case-benchmark.md`](records/2026-07/2026-07-25-research-deliverable-case-benchmark.md).

Latest Expert Squad planner-cardinality, collaboration-ownership, SDK cleanup-evidence, and process-test isolation repair: [`2026-07-25-expert-squad-planner-cardinality-and-collaboration-ownership-repair.md`](records/2026-07/2026-07-25-expert-squad-planner-cardinality-and-collaboration-ownership-repair.md).

Latest restart-safe Task cancellation Agent-status settlement: [`2026-07-25-task-cancel-durable-agent-status-settlement.md`](records/2026-07/2026-07-25-task-cancel-durable-agent-status-settlement.md).

Latest sub-agent TODO progress-footer design and repair: [`2026-07-25-subagent-todo-progress-footer.md`](records/2026-07/2026-07-25-subagent-todo-progress-footer.md).

Latest Mission Expert Squad recommendation-catalog projection repair: [`2026-07-25-mission-expert-squad-recommendation-catalog-projection.md`](records/2026-07/2026-07-25-mission-expert-squad-recommendation-catalog-projection.md).

Latest left Dock brand/icon and focus-weight alignment: [`2026-07-25-left-dock-brand-and-focus-weight.md`](records/2026-07/2026-07-25-left-dock-brand-and-focus-weight.md).

Latest Mailbox loading contract repair: [`2026-07-26-mailbox-evidence-locator-contract-repair.md`](records/2026-07/2026-07-26-mailbox-evidence-locator-contract-repair.md).

Latest Mailbox notification content, count, and hover lifecycle repair: [`2026-07-25-mailbox-notification-count-and-hover-lifecycle.md`](records/2026-07/2026-07-25-mailbox-notification-count-and-hover-lifecycle.md).

Latest left Dock project-rename JSON contract repair: [`2026-07-25-left-dock-project-rename-json-contract-repair.md`](records/2026-07/2026-07-25-left-dock-project-rename-json-contract-repair.md).

Historical Goal-scoped delegated-worker projection, superseded by once-per-Task workflow nodes: [`2026-07-25-goal-scoped-delegated-worker-contract-projection.md`](records/2026-07/2026-07-25-goal-scoped-delegated-worker-contract-projection.md).

Latest Sub-agent refresh projection repair: [`2026-07-25-subagent-progress-refresh-projection-repair.md`](records/2026-07/2026-07-25-subagent-progress-refresh-projection-repair.md).

Latest Environment menu typography-density repair: [`2026-07-25-environment-menu-typography-density.md`](records/2026-07/2026-07-25-environment-menu-typography-density.md).

Latest Composer Chat/Mission manual-switch restoration: [`2026-07-25-composer-chat-mission-manual-switch-restoration.md`](records/2026-07/2026-07-25-composer-chat-mission-manual-switch-restoration.md).

Latest Mirror Prism Goal-granularity repair: [`2026-07-25-mirror-prism-goal-granularity-repair.md`](records/2026-07/2026-07-25-mirror-prism-goal-granularity-repair.md).

Latest Environment bounded resource-list repair: [`2026-07-25-environment-bounded-resource-lists.md`](records/2026-07/2026-07-25-environment-bounded-resource-lists.md).

Latest Environment floating message-overlay repair: [`2026-07-25-environment-popover-floating-message-overlay.md`](records/2026-07/2026-07-25-environment-popover-floating-message-overlay.md).

Latest Architect Goal identity and Mirror Prism design-contract repair: [`2026-07-25-architect-goal-identity-and-prism-design-contract-repair.md`](records/2026-07/2026-07-25-architect-goal-identity-and-prism-design-contract-repair.md).

Latest Overlay secondary-menu hover interaction repair: [`2026-07-25-overlay-secondary-menu-hover-interaction.md`](records/2026-07/2026-07-25-overlay-secondary-menu-hover-interaction.md).

Latest production MCP Apps Host completion: [`2026-07-25-mcp-apps-production-host.md`](records/2026-07/2026-07-25-mcp-apps-production-host.md).

Latest Goal worker evidence and continuation repair: [`2026-07-25-goal-worker-evidence-continuation-repair.md`](records/2026-07/2026-07-25-goal-worker-evidence-continuation-repair.md).

Latest left Dock direct launch and alignment repair: [`2026-07-25-left-dock-direct-launch-and-alignment.md`](records/2026-07/2026-07-25-left-dock-direct-launch-and-alignment.md).

Latest Settings system visual and functional audit: [`2026-07-25-settings-system-visual-functional-audit.md`](records/2026-07/2026-07-25-settings-system-visual-functional-audit.md).

Latest OpenMirror report unclosed UI repair: [`2026-07-25-openmirror-report-unclosed-ui-repair.md`](records/2026-07/2026-07-25-openmirror-report-unclosed-ui-repair.md).

Latest Sub-agent progress-grid and complete-conversation Dock design: [`2026-07-25-subagent-progress-grid-and-conversation-dock.md`](records/2026-07/2026-07-25-subagent-progress-grid-and-conversation-dock.md).

Latest Environment Information text-axis alignment repair: [`2026-07-25-environment-information-text-axis-alignment.md`](records/2026-07/2026-07-25-environment-information-text-axis-alignment.md).

Latest API and documentation post-refactor calibration: [`2026-07-25-api-doc-calibration.md`](records/2026-07/2026-07-25-api-doc-calibration.md).

Latest message-card native-tooltip shadow repair: [`2026-07-25-message-card-native-tooltip-shadow-repair.md`](records/2026-07/2026-07-25-message-card-native-tooltip-shadow-repair.md).

Latest Mission directive syntax convergence: [`2026-07-25-mission-directive-syntax.md`](records/2026-07/2026-07-25-mission-directive-syntax.md).

Latest Mission child-count leading-position repair: [`2026-07-26-mission-child-count-leading-position.md`](records/2026-07/2026-07-26-mission-child-count-leading-position.md).

Latest left Dock hierarchical-grid alignment repair: [`2026-07-25-left-dock-hierarchical-grid-alignment.md`](records/2026-07/2026-07-25-left-dock-hierarchical-grid-alignment.md).

Latest anonymous project, Chats promotion, and attachment convergence: [`2026-07-25-anonymous-project-chats-promotion-and-attachments.md`](records/2026-07/2026-07-25-anonymous-project-chats-promotion-and-attachments.md).

Latest titlebar brand wordmark scale adjustment: [`2026-07-25-titlebar-brand-wordmark-scale.md`](records/2026-07/2026-07-25-titlebar-brand-wordmark-scale.md).

Latest Skill supporting-file read-boundary repair: [`2026-07-25-skill-supporting-file-read-boundary.md`](records/2026-07/2026-07-25-skill-supporting-file-read-boundary.md).

Latest Work Ledger Chat running-indicator repair: [`2026-07-26-work-ledger-chat-running-indicator-repair.md`](records/2026-07/2026-07-26-work-ledger-chat-running-indicator-repair.md).

Latest Mission directory-switch Git and prompt-liveness repair: [`2026-07-24-mission-directory-switch-git-liveness.md`](records/2026-07/2026-07-24-mission-directory-switch-git-liveness.md).

Latest conversation Composer scrollbar-occlusion repair: [`2026-07-24-conversation-composer-scrollbar-occlusion.md`](records/2026-07/2026-07-24-conversation-composer-scrollbar-occlusion.md).

Latest Work Ledger Mission/Chat border removal: [`2026-07-24-work-ledger-conversation-border-removal.md`](records/2026-07/2026-07-24-work-ledger-conversation-border-removal.md).

Latest Right Dock and conversation width-boundary repair: [`2026-07-24-right-dock-conversation-width-boundary.md`](records/2026-07/2026-07-24-right-dock-conversation-width-boundary.md).

Latest Work Ledger stable-refresh identity repair: [`2026-07-24-work-ledger-stable-refresh-identity.md`](records/2026-07/2026-07-24-work-ledger-stable-refresh-identity.md).

Latest conversation header icon and transparent Agent-card repair: [`2026-07-24-conversation-error-copy-icon.md`](records/2026-07/2026-07-24-conversation-error-copy-icon.md).

Latest Work Ledger conversation hover and kind-icon repair: [`2026-07-24-work-ledger-conversation-hover-and-kind-icons.md`](records/2026-07/2026-07-24-work-ledger-conversation-hover-and-kind-icons.md).

Latest Work Ledger child-status and Mission-loading repair: [`2026-07-24-work-ledger-child-status-and-mission-loading.md`](records/2026-07/2026-07-24-work-ledger-child-status-and-mission-loading.md).

Latest conversation error-chip and title geometry repair: [`2026-07-24-conversation-error-chip-title-geometry.md`](records/2026-07/2026-07-24-conversation-error-chip-title-geometry.md).

Latest Mailbox global native-notification projection repair: [`2026-07-24-mailbox-global-native-notification-projection.md`](records/2026-07/2026-07-24-mailbox-global-native-notification-projection.md).

Latest completed-refactor regression repair: [`2026-07-24-completed-refactor-regression-repair.md`](records/2026-07/2026-07-24-completed-refactor-regression-repair.md).

Latest tool-result multimodal provider transport repair: [`2026-07-24-tool-result-multimodal-provider-transport-repair.md`](records/2026-07/2026-07-24-tool-result-multimodal-provider-transport-repair.md).

Latest Mirror Prism Goal-native source alignment: [`2026-07-24-mirror-prism-goal-native-source-alignment.md`](records/2026-07/2026-07-24-mirror-prism-goal-native-source-alignment.md).

Latest codebase-text inline-payload normalization repair: [`2026-07-24-codebase-text-inline-payload-normalization.md`](records/2026-07/2026-07-24-codebase-text-inline-payload-normalization.md).

Latest Agent Rail Tooltip transcript-occlusion repair: [`2026-07-24-agent-rail-tooltip-transcript-occlusion.md`](records/2026-07/2026-07-24-agent-rail-tooltip-transcript-occlusion.md).

Latest runtime memory and process-retention convergence plan: [`2026-07-24-runtime-memory-and-process-retention-convergence.md`](records/2026-07/2026-07-24-runtime-memory-and-process-retention-convergence.md).

Latest Expert Squad fact/Turn and SDK calibration: [`2026-07-24-expert-squad-fact-turn-sdk-calibration.md`](records/2026-07/2026-07-24-expert-squad-fact-turn-sdk-calibration.md).

Latest completed message-card auto-collapse repair: [`2026-07-24-completed-message-card-auto-collapse.md`](records/2026-07/2026-07-24-completed-message-card-auto-collapse.md).

Latest delegated-context prominence repair: [`2026-07-24-delegated-context-prominence.md`](records/2026-07/2026-07-24-delegated-context-prominence.md).

Latest Agent card palette and running Tool motion: [`2026-07-24-agent-card-palette-and-running-tool-wave.md`](records/2026-07/2026-07-24-agent-card-palette-and-running-tool-wave.md).

Latest Mirror Prism single-squad cutover: [`2026-07-23-mirror-prism-single-squad-cutover.md`](records/2026-07/2026-07-23-mirror-prism-single-squad-cutover.md).

Latest Mirror Prism scaffold bootstrap restoration: [`2026-07-23-mirror-prism-scaffold-bootstrap-restoration.md`](records/2026-07/2026-07-23-mirror-prism-scaffold-bootstrap-restoration.md).

Latest Mission full execution-surface repair: [`2026-07-23-mission-full-execution-surface.md`](records/2026-07/2026-07-23-mission-full-execution-surface.md).

Superseded initial single-profile Mirror Prism record: [`2026-07-23-mirror-prism-unified-squad.md`](records/2026-07/2026-07-23-mirror-prism-unified-squad.md).

Latest composer Work placeholder: [`2026-07-23-composer-work-placeholder.md`](records/2026-07/2026-07-23-composer-work-placeholder.md).

Current comprehensive Interactive Artifact catalog: [`2026-07-25-interactive-artifact-comprehensive-catalog.md`](records/2026-07/2026-07-25-interactive-artifact-comprehensive-catalog.md).

Latest operator-steer cancellation and terminal-convergence repair: [`2026-07-23-operator-steer-cancellation-terminal-convergence.md`](records/2026-07/2026-07-23-operator-steer-cancellation-terminal-convergence.md).
Latest conversation message-hover timestamp removal: [`2026-07-24-message-hover-timestamp-removal.md`](records/2026-07/2026-07-24-message-hover-timestamp-removal.md).

Latest Environment heading geometry and Mission presentation repair: [`2026-07-23-environment-heading-geometry-and-mission-presentation.md`](records/2026-07/2026-07-23-environment-heading-geometry-and-mission-presentation.md).

Latest Settings MCP, Task Context, Agent Model, and Archive clarity refinement: [`2026-07-23-settings-mcp-context-model-and-archive-clarity.md`](records/2026-07/2026-07-23-settings-mcp-context-model-and-archive-clarity.md).

Latest Settings capability-scope navigation redesign: [`2026-07-24-settings-capability-scope-navigation.md`](records/2026-07/2026-07-24-settings-capability-scope-navigation.md).

Latest Expert Squad Skill Configuration and Overlay interaction refinement: [`2026-07-23-expert-squad-skill-configuration-and-overlay-interaction-refinement.md`](records/2026-07/2026-07-23-expert-squad-skill-configuration-and-overlay-interaction-refinement.md).

Latest execution-liveness and Task Run retirement proposal: [`2026-07-23-retire-execution-liveness-and-task-run.md`](records/2026-07/2026-07-23-retire-execution-liveness-and-task-run.md).

Latest Screenshot columns, Right Dock action sizing, and Environment opt-in repair: [`2026-07-23-screenshot-columns-dock-actions-environment-opt-in.md`](records/2026-07/2026-07-23-screenshot-columns-dock-actions-environment-opt-in.md).

Latest Environment summary, grouped resources, and AI Git actions repair: [`2026-07-23-environment-summary-git-actions-and-resource-groups.md`](records/2026-07/2026-07-23-environment-summary-git-actions-and-resource-groups.md).

Latest Settings menubar, unified Skill hub, and work-status semantics repair: [`2026-07-23-settings-menu-skill-hub-and-work-status-semantics.md`](records/2026-07/2026-07-23-settings-menu-skill-hub-and-work-status-semantics.md).

Latest Agent Rail three-record visibility and Codex hover-motion repair: [`2026-07-23-agent-rail-three-record-smooth-hover.md`](records/2026-07/2026-07-23-agent-rail-three-record-smooth-hover.md).

Latest Overlay section-heading typography standard: [`2026-07-23-overlay-section-heading-typography-standard.md`](records/2026-07/2026-07-23-overlay-section-heading-typography-standard.md).

Latest embedded Goal-title and Windows maximize work-area repair: [`2026-07-23-goal-title-and-windows-maximize-work-area-repair.md`](records/2026-07/2026-07-23-goal-title-and-windows-maximize-work-area-repair.md).

Latest Expert Squad card lifecycle and Details simplification: [`2026-07-23-expert-squad-card-lifecycle-and-detail-simplification.md`](records/2026-07/2026-07-23-expert-squad-card-lifecycle-and-detail-simplification.md).

Latest Environment Popover and Right Dock responsive coexistence repair: [`2026-07-23-environment-popover-right-dock-responsive-coexistence.md`](records/2026-07/2026-07-23-environment-popover-right-dock-responsive-coexistence.md).

Latest Overlay Goal/status alignment, footer Settings entry, and macOS keyboard repair: [`2026-07-23-overlay-goal-status-settings-macos-keyboard-repair.md`](records/2026-07/2026-07-23-overlay-goal-status-settings-macos-keyboard-repair.md).

Latest work-v0.0.17beta-yr-0723 merge: [`2026-07-24-merge-work-v0.0.17beta-yr-0723.md`](records/2026-07/2026-07-24-merge-work-v0.0.17beta-yr-0723.md).

Latest v0.0.18beta macOS ARM64 matrix packaging: [`2026-07-24-v0.0.18beta-matrix-packaging.md`](records/2026-07/2026-07-24-v0.0.18beta-matrix-packaging.md).

Latest v0.0.18beta branch bump: [`2026-07-24-v0.0.18beta-branch-bump.md`](records/2026-07/2026-07-24-v0.0.18beta-branch-bump.md).

Latest v0.0.19beta branch bump: [`2026-07-26-v0.0.19beta-branch-bump.md`](records/2026-07/2026-07-26-v0.0.19beta-branch-bump.md).

Latest v0.0.17beta branch bump: [`2026-07-23-v0.0.17beta-branch-bump.md`](records/2026-07/2026-07-23-v0.0.17beta-branch-bump.md).

Latest Mission Skill Settings tab implementation plan: [`2026-07-23-mission-skill-settings-tab.md`](records/2026-07/2026-07-23-mission-skill-settings-tab.md).

Latest Mirror PRD independent-review evidence ownership repair: [`2026-07-23-mirror-prd-review-evidence-ownership.md`](records/2026-07/2026-07-23-mirror-prd-review-evidence-ownership.md).

Latest coordination-continuation terminal convergence repair: [`2026-07-23-coordination-continuation-terminal-convergence.md`](records/2026-07/2026-07-23-coordination-continuation-terminal-convergence.md).

Latest Mission Skill orchestration implementation: [`2026-07-23-mission-skill-orchestration-implementation.md`](records/2026-07/2026-07-23-mission-skill-orchestration-implementation.md). Reviewed design: [`2026-07-23-mission-skill-orchestration-surface.md`](records/2026-07/2026-07-23-mission-skill-orchestration-surface.md).

Latest Expert Squad SDK legality validation hook: [`2026-07-23-expert-squad-sdk-legality-validation-hook.md`](records/2026-07/2026-07-23-expert-squad-sdk-legality-validation-hook.md).

Latest Mirror Prism source capability completion: [`2026-07-23-mirror-prism-source-capability-completion.md`](records/2026-07/2026-07-23-mirror-prism-source-capability-completion.md).

Latest Mirror PRD Author and reviewer blocker repair: [`2026-07-23-mirror-prd-author-review-blocker-repair.md`](records/2026-07/2026-07-23-mirror-prd-author-review-blocker-repair.md).

Latest Orchestrator descendant tool-activity ownership repair: [`2026-07-23-orchestrator-descendant-tool-activity-ownership.md`](records/2026-07/2026-07-23-orchestrator-descendant-tool-activity-ownership.md).

Latest task-worker session lifecycle audit: [`2026-07-23-task-worker-session-lifecycle-audit.md`](records/2026-07/2026-07-23-task-worker-session-lifecycle-audit.md).

Historical Goal-scoped research Session design, superseded by once-per-Task research nodes: [`2026-07-23-goal-scoped-research-session-ownership-repair.md`](records/2026-07/2026-07-23-goal-scoped-research-session-ownership-repair.md).

Latest v0.0.16beta branch bump: [`2026-07-23-v0.0.16beta-branch-bump.md`](records/2026-07/2026-07-23-v0.0.16beta-branch-bump.md).

Latest expert-squad built-in update version recovery: [`2026-07-23-expert-squad-builtin-update-version-recovery.md`](records/2026-07/2026-07-23-expert-squad-builtin-update-version-recovery.md).

Latest Mirror Prism Debug recovery integration: [`2026-07-23-mirror-prism-debug-recovery-integration.md`](records/2026-07/2026-07-23-mirror-prism-debug-recovery-integration.md).

Latest Mirror PRD initial Architect dispatch repair: [`2026-07-23-mirror-prd-initial-architect-dispatch-repair.md`](records/2026-07/2026-07-23-mirror-prd-initial-architect-dispatch-repair.md).

Latest Expert Squad live-authoring contract repair: [`2026-08-03-expert-squad-live-authoring-contract-repair.md`](records/2026-08/2026-08-03-expert-squad-live-authoring-contract-repair.md).

Latest Expert Squad card-gallery Install and Details redesign: [`2026-07-22-expert-squad-card-gallery-redesign.md`](records/2026-07/2026-07-22-expert-squad-card-gallery-redesign.md).

Latest Bun-on-Windows MirrorTest package-tool build repair: [`2026-07-22-bun-windows-opentest-package-tool-build.md`](records/2026-07/2026-07-22-bun-windows-opentest-package-tool-build.md).

Latest Mailbox system-message projection: [`2026-07-23-mailbox-system-message-projection.md`](records/2026-07/2026-07-23-mailbox-system-message-projection.md).

Latest Mailbox single-row and expanding-search refinement: [`2026-07-22-mailbox-single-row-expanding-search.md`](records/2026-07/2026-07-22-mailbox-single-row-expanding-search.md).

Latest right-Dock Terminal visibility and Mailbox hover-action correction: [`2026-07-22-right-dock-terminal-visibility-and-mailbox-hover-actions.md`](records/2026-07/2026-07-22-right-dock-terminal-visibility-and-mailbox-hover-actions.md).

Latest Multica Artifact-contract calibration: [`2026-07-26-multica-artifact-contract-calibration.md`](records/2026-07/2026-07-26-multica-artifact-contract-calibration.md).

Latest Multica import runtime-adapter and planning-closure repair: [`2026-07-22-multica-import-runtime-adapter-planning-closure-repair.md`](records/2026-07/2026-07-22-multica-import-runtime-adapter-planning-closure-repair.md).

Latest Chat/Mission receipt identity repair: [`2026-07-22-chat-mission-receipt-identity-repair.md`](records/2026-07/2026-07-22-chat-mission-receipt-identity-repair.md).

Latest WorkBuddy-style Expert Squad Settings parity: [`2026-07-22-workbuddy-expert-squad-settings-parity.md`](records/2026-07/2026-07-22-workbuddy-expert-squad-settings-parity.md).

Latest-head v0.0.15beta Darwin ARM64 matrix repackage: [`2026-07-22-v0.0.15beta-latest-head-matrix-repackage.md`](records/2026-07/2026-07-22-v0.0.15beta-latest-head-matrix-repackage.md).

Latest conversational Expert Squad Goal-mode and SDK authoring repair: [`2026-07-22-conversational-expert-squad-authoring-mode.md`](records/2026-07/2026-07-22-conversational-expert-squad-authoring-mode.md).

Latest P0 server-settled project/Chat/Mission/Task deletion lifetime repair: [`2026-07-22-p0-server-settled-deletion-lifetime.md`](records/2026-07/2026-07-22-p0-server-settled-deletion-lifetime.md).

Latest Multica simple-Squad import stability repair: [`2026-07-22-multica-simple-squad-import-stability.md`](records/2026-07/2026-07-22-multica-simple-squad-import-stability.md).

Latest Chat-to-Mission receipt participant identity repair: [`2026-07-22-chat-mission-receipt-participant-identity.md`](records/2026-07/2026-07-22-chat-mission-receipt-participant-identity.md).

Latest `work-v0.0.15beta-yr-0722` merge: [`2026-07-22-work-v0.0.15beta-yr-0722-merge.md`](records/2026-07/2026-07-22-work-v0.0.15beta-yr-0722-merge.md).

Latest post-merge v0.0.15beta Darwin ARM64 matrix repackage: [`2026-07-22-v0.0.15beta-post-merge-matrix-repackage.md`](records/2026-07/2026-07-22-v0.0.15beta-post-merge-matrix-repackage.md).

Latest standalone Mission question hydration repair: [`2026-07-22-standalone-question-hydration-repair.md`](records/2026-07/2026-07-22-standalone-question-hydration-repair.md).

Latest Mission-owned fixed-profile squad stage Task orchestration: [`2026-07-22-mission-squad-stage-task-orchestration.md`](records/2026-07/2026-07-22-mission-squad-stage-task-orchestration.md).

Latest SDK-authored Review and Debug Expert Squad: [`2026-07-22-review-debug-expert-squad.md`](records/2026-07/2026-07-22-review-debug-expert-squad.md).

Historical cross-squad Goal ownership design, superseded by Mission Tasks and exact imported Artifacts: [`2026-07-22-cross-squad-goal-ownership-and-sdk-collaboration-contract.md`](records/2026-07/2026-07-22-cross-squad-goal-ownership-and-sdk-collaboration-contract.md).

Latest v0.0.15beta Darwin ARM64 matrix package: [`2026-07-22-v0.0.15beta-darwin-arm64-matrix-package.md`](records/2026-07/2026-07-22-v0.0.15beta-darwin-arm64-matrix-package.md).

Latest Research Studio SDK-authored Expert Squad: [`2026-07-22-research-studio-expert-squad.md`](records/2026-07/2026-07-22-research-studio-expert-squad.md).

Latest macOS child-WebView arrow input repair: [`2026-07-30-macos-child-webview-arrow-input-repair.md`](records/2026-07/2026-07-30-macos-child-webview-arrow-input-repair.md).

Latest Research Studio common-agent expansion: [`2026-07-25-research-studio-agent-expansion.md`](records/2026-07/2026-07-25-research-studio-agent-expansion.md).

Historical Expert Squad dispatch-scope design, superseded by once-per-Task workflow nodes with Delivery Slice revision subjects: [`2026-07-25-expert-squad-dispatch-scope-and-guardrail-repair.md`](records/2026-07/2026-07-25-expert-squad-dispatch-scope-and-guardrail-repair.md).

Latest Settings app-dialog context-preservation repair: [`2026-07-22-settings-app-dialog-context-preservation.md`](records/2026-07/2026-07-22-settings-app-dialog-context-preservation.md).

Latest Environment Goals density and conversation-scrollbar refinement: [`2026-07-22-environment-goals-density-and-chat-scrollbar.md`](records/2026-07/2026-07-22-environment-goals-density-and-chat-scrollbar.md).

Latest left-rail hover-line removal and action-column convergence: [`2026-07-22-left-rail-hover-and-action-column-convergence.md`](records/2026-07/2026-07-22-left-rail-hover-and-action-column-convergence.md).

Latest v0.0.15beta branch bump: [`2026-07-22-v0.0.15beta-branch-bump.md`](records/2026-07/2026-07-22-v0.0.15beta-branch-bump.md).

Latest card expansion ownership repair: [`2026-07-22-card-expansion-ownership-repair.md`](records/2026-07/2026-07-22-card-expansion-ownership-repair.md).

Latest Chat scroll viewport-ownership repair: [`2026-07-22-chat-scroll-viewport-ownership-repair.md`](records/2026-07/2026-07-22-chat-scroll-viewport-ownership-repair.md).

Latest webpage-evidence and coordination continuation contract repair: [`2026-07-22-webpage-evidence-and-coordination-continuation-contract-repair.md`](records/2026-07/2026-07-22-webpage-evidence-and-coordination-continuation-contract-repair.md).

Latest Windows channel-bundle path repair and native matrix package: [`2026-07-22-windows-channel-bundle-path-repair-and-matrix-package.md`](records/2026-07/2026-07-22-windows-channel-bundle-path-repair-and-matrix-package.md).

Latest Mailbox reading and compact-control refinement: [`2026-07-22-mailbox-reading-and-compact-controls.md`](records/2026-07/2026-07-22-mailbox-reading-and-compact-controls.md).

Latest conversation-card Goal identifier: [`2026-07-22-conversation-card-goal-identifier.md`](records/2026-07/2026-07-22-conversation-card-goal-identifier.md).

Latest Environment Popover anchor-lifecycle and hover-open repair: [`2026-07-22-environment-popover-anchor-lifecycle-and-hover-open.md`](records/2026-07/2026-07-22-environment-popover-anchor-lifecycle-and-hover-open.md).

Latest renderable HTML evidence and generic Visual QA scheduling repair: [`2026-07-22-renderable-html-visual-qa-scheduling.md`](records/2026-07/2026-07-22-renderable-html-visual-qa-scheduling.md).

Latest Mirror Design formal visual-evidence projection repair: [`2026-07-23-mirror-design-visual-evidence-projection-repair.md`](records/2026-07/2026-07-23-mirror-design-visual-evidence-projection-repair.md).

Latest Mirror Prism full-workflow Expert Squad distillation: [`2026-07-22-mirror-prism-full-workflow-distillation.md`](records/2026-07/2026-07-22-mirror-prism-full-workflow-distillation.md).

Latest universal scheduler-only Build capability for Expert Squad presets: [`2026-07-22-universal-scheduler-build-capability.md`](records/2026-07/2026-07-22-universal-scheduler-build-capability.md).

Latest Expert Squad reviewer single-concurrency convergence: [`2026-07-22-expert-squad-reviewer-single-concurrency.md`](records/2026-07/2026-07-22-expert-squad-reviewer-single-concurrency.md).

Latest Mirror Watch Goal-cardinality convergence: [`2026-07-22-mirror-watch-goal-cardinality-convergence.md`](records/2026-07/2026-07-22-mirror-watch-goal-cardinality-convergence.md).

Latest Mirror Prism five-Squad dissolution and secure package configuration plan: [`2026-07-22-mirror-prism-five-squad-dissolution.md`](records/2026-07/2026-07-22-mirror-prism-five-squad-dissolution.md).

Latest v0.0.14beta branch bump and macOS package: [`2026-07-22-v0.0.14beta-branch-bump-and-macos-package.md`](records/2026-07/2026-07-22-v0.0.14beta-branch-bump-and-macos-package.md).

Latest Task F855 coordination-handoff and Mirror Watch planning repair: [`2026-07-22-task-f855-coordination-handoff-and-mirror-watch-planning-repair.md`](records/2026-07/2026-07-22-task-f855-coordination-handoff-and-mirror-watch-planning-repair.md).

Latest workspace editor native-launch repair: [`2026-07-22-workspace-editor-native-launch-repair.md`](records/2026-07/2026-07-22-workspace-editor-native-launch-repair.md).

Latest Task contract-repair and cancellation-convergence record: [`2026-07-22-task-contract-repair-and-cancellation-convergence.md`](records/2026-07/2026-07-22-task-contract-repair-and-cancellation-convergence.md).

Latest non-Mirror-Prism Expert Squad runtime loading and regression repair: [`2026-07-21-expert-squad-runtime-loading-and-regression-repair.md`](records/2026-07/2026-07-21-expert-squad-runtime-loading-and-regression-repair.md).

Latest Expert Squad payload Git-index source repair: [`2026-07-21-expert-squad-payload-git-index-source.md`](records/2026-07/2026-07-21-expert-squad-payload-git-index-source.md).

Latest Mailbox global project grouping and action geometry: [`2026-07-21-mailbox-global-project-grouping-and-action-geometry.md`](records/2026-07/2026-07-21-mailbox-global-project-grouping-and-action-geometry.md).

Latest current-project uncommitted goal attribution repair: [`2026-07-21-current-project-uncommitted-goal-attribution.md`](records/2026-07/2026-07-21-current-project-uncommitted-goal-attribution.md).

Latest Review split-diff and Changes-total convergence: [`2026-07-21-review-split-diff-and-change-total-convergence.md`](records/2026-07/2026-07-21-review-split-diff-and-change-total-convergence.md).

Latest plain-language Tools settings redesign: [`2026-07-21-tools-settings-plain-language-redesign.md`](records/2026-07/2026-07-21-tools-settings-plain-language-redesign.md).

Latest Provider search visible-field parity repair: [`2026-07-21-provider-search-visible-fields.md`](records/2026-07/2026-07-21-provider-search-visible-fields.md).

Latest Environment popover task-start and chat-clearance repair: [`2026-07-21-environment-popover-task-start-and-chat-clearance.md`](records/2026-07/2026-07-21-environment-popover-task-start-and-chat-clearance.md).

Latest channel package closure boundary repair: [`2026-07-22-channel-package-closure-boundary-repair.md`](records/2026-07/2026-07-22-channel-package-closure-boundary-repair.md).

OpenClaw channel parity and provider implementation reuse record: [`2026-07-21-openclaw-channel-parity.md`](records/2026-07/2026-07-21-openclaw-channel-parity.md).

Latest portable Skill platform-token repair: [`2026-07-21-skill-platform-token-portability-repair.md`](records/2026-07/2026-07-21-skill-platform-token-portability-repair.md).

Latest workspace editor hover dropdown repair: [`2026-07-21-workspace-editor-hover-dropdown.md`](records/2026-07/2026-07-21-workspace-editor-hover-dropdown.md).

Latest OpenCorvus business metrics and 1/3/6-month rollout plan: [`2026-07-21-opencorvus-business-metrics-1-3-6-month-plan.md`](records/2026-07/2026-07-21-opencorvus-business-metrics-1-3-6-month-plan.md).

Latest Mirror Prism live E2E configuration: [`2026-07-21-mirror-prism-live-e2e-configuration.md`](records/2026-07/2026-07-21-mirror-prism-live-e2e-configuration.md).

Latest turn-owned Expert Squad projection and delegated-worker coordination-handoff repair: [`2026-07-22-turn-projection-and-coordination-handoff-repair.md`](records/2026-07/2026-07-22-turn-projection-and-coordination-handoff-repair.md).

Latest v0.0.13beta macOS repackage: [`2026-07-21-v0.0.13beta-latest-macos-repackage.md`](records/2026-07/2026-07-21-v0.0.13beta-latest-macos-repackage.md).

Latest Chat-to-Mission inline Conversation handoff: [`2026-07-21-chat-mission-inline-conversation-handoff.md`](records/2026-07/2026-07-21-chat-mission-inline-conversation-handoff.md).

Latest expert-squad Mission-owned Task launch correction: [`2026-07-21-expert-squad-mission-owned-task-launch.md`](records/2026-07/2026-07-21-expert-squad-mission-owned-task-launch.md).

Latest Mirror Prism external Expert Squad SDK port: [`2026-07-21-mirror-prism-external-expert-squad-sdk-port.md`](records/2026-07/2026-07-21-mirror-prism-external-expert-squad-sdk-port.md).

Latest running Composer input and A2A delivery repair: [`2026-07-21-composer-running-input-and-a2a-delivery.md`](records/2026-07/2026-07-21-composer-running-input-and-a2a-delivery.md).

Latest Tools/context spacing consistency repair: [`2026-07-21-tools-context-spacing-consistency.md`](records/2026-07/2026-07-21-tools-context-spacing-consistency.md).

Latest Tool, message, Mailbox, and Dialog refinement: [`2026-07-21-tool-message-mailbox-dialog-refinement.md`](records/2026-07/2026-07-21-tool-message-mailbox-dialog-refinement.md).

Latest Tool tooltip removal: [`2026-07-21-tool-tooltip-removal.md`](records/2026-07/2026-07-21-tool-tooltip-removal.md).

Latest Settings and extension runtime repair plan: [`2026-07-21-settings-extension-runtime-repairs.md`](records/2026-07/2026-07-21-settings-extension-runtime-repairs.md).

Latest OpenCorvus promotional landing-page plan: [`2026-07-21-opencorvus-promotional-landing-page.md`](records/2026-07/2026-07-21-opencorvus-promotional-landing-page.md).

Latest read/LSP provisioning and dispatch-inactivity settlement plan: [`2026-07-21-read-lsp-inactivity-dispatch-settlement.md`](records/2026-07/2026-07-21-read-lsp-inactivity-dispatch-settlement.md).

Latest projected MCP FilePart convergence: [`2026-07-21-projected-mcp-filepart-convergence.md`](records/2026-07/2026-07-21-projected-mcp-filepart-convergence.md).

Latest cross-platform system-proxy bootstrap repair: [`2026-07-21-macos-system-proxy-bootstrap.md`](records/2026-07/2026-07-21-macos-system-proxy-bootstrap.md).

Latest v0.0.13beta branch and version bump: [`2026-07-21-v0.0.13beta-branch-and-version-bump.md`](records/2026-07/2026-07-21-v0.0.13beta-branch-and-version-bump.md).

Latest composer attachment cardinality and whole-folder reference correction: [`2026-07-21-composer-attachment-cardinality-and-folder-reference.md`](records/2026-07/2026-07-21-composer-attachment-cardinality-and-folder-reference.md).

Latest Mission queued-continuation surface repair: [`2026-07-21-mission-prompt-async-surface-continuity.md`](records/2026-07/2026-07-21-mission-prompt-async-surface-continuity.md).

Latest manual attachment index-ingress correction: [`2026-07-21-manual-attachment-index-ingress.md`](records/2026-07/2026-07-21-manual-attachment-index-ingress.md).

Latest Interaction dialog adaptive-height and disabled-hover repair: [`2026-07-21-interaction-dialog-adaptive-height-and-disabled-hover.md`](records/2026-07/2026-07-21-interaction-dialog-adaptive-height-and-disabled-hover.md).

Latest Work Ledger visible action right-edge alignment: [`2026-07-21-work-ledger-visible-action-right-edge-alignment.md`](records/2026-07/2026-07-21-work-ledger-visible-action-right-edge-alignment.md).

Latest Interaction default single-choice repair: [`2026-07-21-interaction-default-single-choice.md`](records/2026-07/2026-07-21-interaction-default-single-choice.md).

Latest Chat session lifecycle convergence: [`2026-07-21-chat-session-lifecycle-convergence.md`](records/2026-07/2026-07-21-chat-session-lifecycle-convergence.md).

Latest Chat message scroll repair: [`2026-07-21-chat-message-scroll-repair.md`](records/2026-07/2026-07-21-chat-message-scroll-repair.md).

Latest Agent Rail helper-session identity repair: [`2026-07-20-agent-rail-helper-session-identity.md`](records/2026-07/2026-07-20-agent-rail-helper-session-identity.md).

Latest legacy assistant conversation identity repair: [`2026-07-20-legacy-assistant-conversation-identity.md`](records/2026-07/2026-07-20-legacy-assistant-conversation-identity.md).

Superseded Composer direct-Task activation record: [`2026-07-20-composer-expert-squad-direct-task-activation.md`](records/2026-07/2026-07-20-composer-expert-squad-direct-task-activation.md); current ownership is documented by [`2026-07-21-expert-squad-mission-owned-task-launch.md`](records/2026-07/2026-07-21-expert-squad-mission-owned-task-launch.md).

Latest build-Agent Browser MCP projection: [`2026-07-20-build-agent-browser-mcp-projection.md`](records/2026-07/2026-07-20-build-agent-browser-mcp-projection.md).

Latest desktop left-rail and Mailbox refinement: [`2026-07-20-desktop-left-rail-and-mailbox-refinement.md`](records/2026-07/2026-07-20-desktop-left-rail-and-mailbox-refinement.md).

Latest Overlay preflight Git bootstrap repair: [`2026-07-20-overlay-preflight-git-bootstrap.md`](records/2026-07/2026-07-20-overlay-preflight-git-bootstrap.md).

Latest Multica import repair-or-cancel dialog: [`2026-07-20-multica-import-repair-dialog.md`](records/2026-07/2026-07-20-multica-import-repair-dialog.md).

Latest yr-0720 merge, v0.0.12beta bump, and matrix build: [`2026-07-20-work-v0.0.11beta-yr-0720-merge-and-v0.0.12beta-bump.md`](records/2026-07/2026-07-20-work-v0.0.11beta-yr-0720-merge-and-v0.0.12beta-bump.md).

Latest MirrorTest builtin execution-evidence and tracked authoring-source correction: [`2026-07-20-opentest-builtin-execution-evidence-integrity.md`](records/2026-07/2026-07-20-opentest-builtin-execution-evidence-integrity.md).

Latest MirrorWatch namespace convergence: [`2026-07-20-mirror-watch-namespace-convergence.md`](records/2026-07/2026-07-20-mirror-watch-namespace-convergence.md).

Latest Chat Browser Preview task-binding repair: [`2026-07-20-chat-browser-preview-task-binding.md`](records/2026-07/2026-07-20-chat-browser-preview-task-binding.md).

Latest v0.0.11beta yr-0720 merge and matrix build: [`2026-07-20-v0.0.11beta-yr-0720-merge-and-matrix-build.md`](records/2026-07/2026-07-20-v0.0.11beta-yr-0720-merge-and-matrix-build.md).

Latest tool-schema budget unit-consistency repair: [`2026-07-20-tool-schema-budget-unit-consistency.md`](records/2026-07/2026-07-20-tool-schema-budget-unit-consistency.md).

Latest task message origin-source projection repair: [`2026-07-20-task-message-origin-source-projection.md`](records/2026-07/2026-07-20-task-message-origin-source-projection.md).

Latest empty-workspace Provider authentication context repair: [`2026-07-20-empty-workspace-provider-auth-context.md`](records/2026-07/2026-07-20-empty-workspace-provider-auth-context.md).

Latest project `.gitignore` runtime-only single-rule convergence: [`2026-07-20-project-gitignore-single-opencorvus-rule.md`](records/2026-07/2026-07-20-project-gitignore-single-opencorvus-rule.md).

Latest Projects toolbar organization/create menu design: [`2026-07-20-projects-toolbar-organization-and-create-menus.md`](records/2026-07/2026-07-20-projects-toolbar-organization-and-create-menus.md).

Latest Windows and Docker Linux GUI matrix packaging record: [`2026-07-20-v0.0.11beta-windows-linux-docker-gui-matrix.md`](records/2026-07/2026-07-20-v0.0.11beta-windows-linux-docker-gui-matrix.md).

Latest post-delivery validation failure repair: [`2026-07-20-post-delivery-validation-failures.md`](records/2026-07/2026-07-20-post-delivery-validation-failures.md).

Latest Task research dispatch and observability systemic repair: [`2026-07-20-task-research-dispatch-observability-systemic-repair.md`](records/2026-07/2026-07-20-task-research-dispatch-observability-systemic-repair.md).

Latest MirrorWatch display and message-card reasoning retirement: [`2026-07-20-mirror-watch-display-and-card-reasoning-retirement.md`](records/2026-07/2026-07-20-mirror-watch-display-and-card-reasoning-retirement.md).

Latest stale Expert Squad self-repair design: [`2026-07-20-stale-expert-squad-self-repair.md`](records/2026-07/2026-07-20-stale-expert-squad-self-repair.md).

Latest empty-workspace Provider and Chat control-plane repair: [`2026-07-20-empty-workspace-provider-chat-control-plane.md`](records/2026-07/2026-07-20-empty-workspace-provider-chat-control-plane.md).

Latest database schema backup/restore strategy: [`2026-07-20-database-schema-backup-restore.md`](records/2026-07/2026-07-20-database-schema-backup-restore.md).

Latest Project/Task hover-boundary repair: [`2026-07-20-project-hover-boundary.md`](records/2026-07/2026-07-20-project-hover-boundary.md).

Latest task-selection settings-width error-boundary repair: [`2026-07-20-task-selection-settings-width-error-boundary.md`](records/2026-07/2026-07-20-task-selection-settings-width-error-boundary.md).

Latest left-sidebar Mailbox and project-wide mark-all-read repair: [`2026-07-20-left-sidebar-mailbox-mark-all-read.md`](records/2026-07/2026-07-20-left-sidebar-mailbox-mark-all-read.md).

Latest Multica question human-readable option-title repair: [`2026-07-20-multica-question-human-readable-option-title.md`](records/2026-07/2026-07-20-multica-question-human-readable-option-title.md).

Latest Multica import confirmation and Expert Squad install-action refinement: [`2026-07-21-multica-import-confirmation-and-install-actions.md`](records/2026-07/2026-07-21-multica-import-confirmation-and-install-actions.md).

Latest folder-picker Projects-list refresh repair: [`2026-07-20-folder-picker-project-list-refresh.md`](records/2026-07/2026-07-20-folder-picker-project-list-refresh.md).

Latest Settings titlebar paint and entry-focus repair: [`2026-07-20-settings-titlebar-and-entry-focus.md`](records/2026-07/2026-07-20-settings-titlebar-and-entry-focus.md).

Historical Goal status color semantics, superseded by fact-derived Delivery Slice progress: [`2026-07-20-goal-status-color-semantics.md`](records/2026-07/2026-07-20-goal-status-color-semantics.md).

Latest Work Ledger Task/Mission/chat pin retirement: [`2026-07-20-work-ledger-session-pin-retirement.md`](records/2026-07/2026-07-20-work-ledger-session-pin-retirement.md).

Latest delegated-context disclosure alignment: [`2026-07-20-delegated-context-disclosure-alignment.md`](records/2026-07/2026-07-20-delegated-context-disclosure-alignment.md).

Latest left-rail resting seam retirement: [`2026-07-20-left-rail-resting-seam-retirement.md`](records/2026-07/2026-07-20-left-rail-resting-seam-retirement.md).

Latest Memory row action visual convergence: [`2026-07-20-memory-row-actions-visual-convergence.md`](records/2026-07/2026-07-20-memory-row-actions-visual-convergence.md).

Latest Agent Rail title-only tooltip header: [`2026-07-20-agent-rail-tooltip-title-only.md`](records/2026-07/2026-07-20-agent-rail-tooltip-title-only.md).

Latest v0.0.11beta branch and version bump: [`2026-07-20-v0.0.11beta-branch-and-version-bump.md`](records/2026-07/2026-07-20-v0.0.11beta-branch-and-version-bump.md).

Latest CMS Java write-side refactor Expert Squad plan: [`2026-07-19-cms-java-write-side-refactor-expert-squad.md`](records/2026-07/2026-07-19-cms-java-write-side-refactor-expert-squad.md).

Latest Multica installed-catalog visibility repair: [`2026-07-19-multica-installed-catalog-visibility.md`](records/2026-07/2026-07-19-multica-installed-catalog-visibility.md).

Latest Multica complete-catalog roster repair: [`2026-07-19-multica-complete-catalog-roster-repair.md`](records/2026-07/2026-07-19-multica-complete-catalog-roster-repair.md).

Latest question timeline-order source repair: [`2026-07-19-question-timeline-order-source.md`](records/2026-07/2026-07-19-question-timeline-order-source.md).

Latest Codex Agent Rail gutter-density convergence: [`2026-07-19-codex-agent-rail-gutter-density.md`](records/2026-07/2026-07-19-codex-agent-rail-gutter-density.md).

Latest Agent Rail bounded content preview: [`2026-07-19-agent-rail-bounded-content-preview.md`](records/2026-07/2026-07-19-agent-rail-bounded-content-preview.md).

Latest Codex button-height primitive convergence: [`2026-07-19-codex-button-height-primitive.md`](records/2026-07/2026-07-19-codex-button-height-primitive.md).

Latest Agent Rail compact right-side hover tooltip repair: [`2026-07-19-agent-rail-hover-tooltip-right-compact.md`](records/2026-07/2026-07-19-agent-rail-hover-tooltip-right-compact.md).

Latest v0.0.10beta branch and version bump: [`2026-07-19-v0.0.10beta-branch-and-version-bump.md`](records/2026-07/2026-07-19-v0.0.10beta-branch-and-version-bump.md).

Latest Work Ledger Project-selection retirement: [`2026-07-19-work-ledger-project-selection-retirement.md`](records/2026-07/2026-07-19-work-ledger-project-selection-retirement.md).

Latest Skill unknown-frontmatter ignore semantics: [`2026-07-20-skill-unknown-frontmatter-ignore.md`](records/2026-07/2026-07-20-skill-unknown-frontmatter-ignore.md).

Latest Agent message file-change evidence design: [`2026-07-19-agent-message-file-change-evidence-design.md`](records/2026-07/2026-07-19-agent-message-file-change-evidence-design.md).

Latest left-rail navigation-row height primitive repair: [`2026-07-19-left-rail-navigation-row-height-primitive.md`](records/2026-07/2026-07-19-left-rail-navigation-row-height-primitive.md).

Latest message-card and Tool tone unification: [`2026-07-19-message-tool-tone-unification.md`](records/2026-07/2026-07-19-message-tool-tone-unification.md).

Latest Codex activity rhythm and Tool detail panel repair: [`2026-07-19-codex-activity-rhythm-and-tool-panel.md`](records/2026-07/2026-07-19-codex-activity-rhythm-and-tool-panel.md).

Latest message/composer edge and scrollbar alignment repair: [`2026-07-19-message-composer-edge-and-scrollbar-alignment.md`](records/2026-07/2026-07-19-message-composer-edge-and-scrollbar-alignment.md).

Latest macOS material and theme-coherence repair: [`2026-07-19-macos-material-theme-coherence.md`](records/2026-07/2026-07-19-macos-material-theme-coherence.md).

Latest Environment Information goal and Dock convergence: [`2026-07-18-environment-popover-goal-and-dock-convergence.md`](records/2026-07/2026-07-18-environment-popover-goal-and-dock-convergence.md).

Latest v0.0.9beta yr-0718 work-line merge: [`2026-07-18-v0.0.9beta-yr-0718-merge.md`](records/2026-07/2026-07-18-v0.0.9beta-yr-0718-merge.md).

Latest Expert Squad and Skill update-source plan: [`2026-07-18-squad-skill-update-sources.md`](records/2026-07/2026-07-18-squad-skill-update-sources.md).

Latest explicit Expert Squad install-scope actions: [`2026-07-18-expert-squad-explicit-install-scope-actions.md`](records/2026-07/2026-07-18-expert-squad-explicit-install-scope-actions.md).

Latest Agent Skill metadata schema repair: [`2026-07-18-agent-skill-metadata-schema-repair.md`](records/2026-07/2026-07-18-agent-skill-metadata-schema-repair.md).

Latest request-language propagation repair: [`2026-07-18-request-language-propagation-repair.md`](records/2026-07/2026-07-18-request-language-propagation-repair.md).

Latest Review Codex reference parity: [`2026-07-18-review-codex-reference-parity.md`](records/2026-07/2026-07-18-review-codex-reference-parity.md).

Latest Codex form-control single-source convergence: [`2026-07-18-codex-form-control-single-source.md`](records/2026-07/2026-07-18-codex-form-control-single-source.md).

Latest Codex control primitive convergence: [`2026-07-18-codex-control-primitives-convergence.md`](records/2026-07/2026-07-18-codex-control-primitives-convergence.md).

Latest Mailbox context-bar attention launcher: [`2026-07-18-mailbox-contextbar-attention-launcher.md`](records/2026-07/2026-07-18-mailbox-contextbar-attention-launcher.md).

Latest Pinned Project label repair: [`2026-07-18-pinned-project-label-convergence.md`](records/2026-07/2026-07-18-pinned-project-label-convergence.md).

Latest screenshot-driven opaque neutral shell and left-rail proportion correction: [`2026-07-20-opaque-neutral-shell-left-rail.md`](records/2026-07/2026-07-20-opaque-neutral-shell-left-rail.md).

Latest Work Ledger Task/Chat/Mission start-time repair: [`2026-07-18-work-ledger-item-start-time.md`](records/2026-07/2026-07-18-work-ledger-item-start-time.md).

Latest conversation interaction chronology repair: [`2026-07-18-interaction-response-chronological-order.md`](records/2026-07/2026-07-18-interaction-response-chronological-order.md).

Latest Work Ledger pin and automatic Right Dock reveal repair: [`2026-07-18-work-ledger-pin-and-automatic-right-dock-reveal.md`](records/2026-07/2026-07-18-work-ledger-pin-and-automatic-right-dock-reveal.md).

Historical one-off long Mission benchmark record: [`2026-07-18-crypto-trading-long-mission-benchmark.md`](records/2026-07/2026-07-18-crypto-trading-long-mission-benchmark.md). Its executable harness and task input have been retired from the platform repository.

Latest v0.0.9beta branch and version bump: [`2026-07-18-v0.0.9beta-branch-and-version-bump.md`](records/2026-07/2026-07-18-v0.0.9beta-branch-and-version-bump.md).

Latest Work Ledger hover and visible Right Dock multi-tab parity: [`2026-07-18-work-ledger-hover-and-right-dock-visible-multi-tabs.md`](records/2026-07/2026-07-18-work-ledger-hover-and-right-dock-visible-multi-tabs.md).

Latest v0.0.8beta work-line merge: [`2026-07-18-v0.0.8beta-latest-work-merge.md`](records/2026-07/2026-07-18-v0.0.8beta-latest-work-merge.md).

Latest Goal single-line and message-hover-time repair: [`2026-07-17-goal-single-line-and-message-hover-time.md`](records/2026-07/2026-07-17-goal-single-line-and-message-hover-time.md).

Latest conversation reading-width reduction: [`2026-07-17-conversation-reading-width-reduction.md`](records/2026-07/2026-07-17-conversation-reading-width-reduction.md).

Latest post-ignore macOS GUI repackage: [`2026-07-17-v0.0.8beta-post-ignore-gui-repackage.md`](records/2026-07/2026-07-17-v0.0.8beta-post-ignore-gui-repackage.md).

Latest generated Overlay artifact ignore repair: [`2026-07-17-overlay-generated-artifact-ignore.md`](records/2026-07/2026-07-17-overlay-generated-artifact-ignore.md).

Latest terminal tool scoping retirement: [`2026-07-17-terminal-tool-scoping-retirement.md`](records/2026-07/2026-07-17-terminal-tool-scoping-retirement.md).

Latest Composer discovery matrix repackage: [`2026-07-17-v0.0.8beta-composer-discovery-matrix-repackage.md`](records/2026-07/2026-07-17-v0.0.8beta-composer-discovery-matrix-repackage.md).

Latest Composer install-more expert-squads action: [`2026-07-17-composer-install-more-expert-squads-option.md`](records/2026-07/2026-07-17-composer-install-more-expert-squads-option.md).

Latest all-expert-squad runtime audit: [`2026-07-17-all-expert-squad-runtime-audit.md`](records/2026-07/2026-07-17-all-expert-squad-runtime-audit.md).

Latest Agent Rail visibility repair: [`2026-07-17-agent-rail-first-activity-visibility.md`](records/2026-07/2026-07-17-agent-rail-first-activity-visibility.md).

Latest v0.0.8beta native-menu matrix repackage: [`2026-07-17-v0.0.8beta-native-menu-matrix-repackage.md`](records/2026-07/2026-07-17-v0.0.8beta-native-menu-matrix-repackage.md).

Latest macOS traffic-light alignment across interface zoom: [`2026-07-31-macos-traffic-light-zoom-alignment.md`](records/2026-07/2026-07-31-macos-traffic-light-zoom-alignment.md).

Native-menu ownership and the canonical 100 percent traffic-light measurement: [`2026-07-17-macos-traffic-light-titlebar-centering.md`](records/2026-07/2026-07-17-macos-traffic-light-titlebar-centering.md).

Latest Composer mention placeholder and cascading-menu repair: [`2026-07-17-composer-mention-cascade.md`](records/2026-07/2026-07-17-composer-mention-cascade.md).

Latest v0.0.8beta remote merge and matrix build: [`2026-07-17-v0.0.8beta-remote-merge-and-matrix-build.md`](records/2026-07/2026-07-17-v0.0.8beta-remote-merge-and-matrix-build.md).

Latest v0.0.8beta matrix repackage: [`2026-07-17-v0.0.8beta-100bb-matrix-repackage.md`](records/2026-07/2026-07-17-v0.0.8beta-100bb-matrix-repackage.md).

Latest v0.0.8beta version correction and macOS repackage: [`2026-07-17-v0.0.8beta-version-correction-and-macos-repackage.md`](records/2026-07/2026-07-17-v0.0.8beta-version-correction-and-macos-repackage.md).

This directory is the single source for OpenCorvus specs and spec-adjacent task artifacts.

Latest fresh temporary-project-per-launch repair: [`2026-07-27-fresh-temporary-project-per-global-launch.md`](records/2026-07/2026-07-27-fresh-temporary-project-per-global-launch.md).

Latest Task Expert Squad selector live-discovery repair: [`2026-07-21-task-expert-squad-selector-live-discovery.md`](records/2026-07/2026-07-21-task-expert-squad-selector-live-discovery.md).

Latest P0 stateful MCP, coordination, and cancellation convergence plan: [`2026-07-21-p0-stateful-mcp-coordination-cancellation-convergence.md`](records/2026-07/2026-07-21-p0-stateful-mcp-coordination-cancellation-convergence.md).

Latest Hexin GPT-5.6 context-profile repair: [`2026-07-20-hexin-gpt-56-context-profile.md`](records/2026-07/2026-07-20-hexin-gpt-56-context-profile.md).

## Current Sources

| Surface                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Source                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Current architecture                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `specs/current/architecture/README.md`                                  |
| July 2026 task records, WIP delivery snapshots, native platform window controls, GUI installer matrix and database schema backup, hidden runtime-dot-directory migration, branch integration and release-version bumps, packaged Windows PTY crash and sidecar-health recovery, Work Ledger pin/Agent-header ordering, titlebar-dropdown/sidebar font parity, conversation/composer width parity, Terminal reference visual parity, Review Changes/empty-Dock alignment, session background-execution ownership, built-in Skill integrations, Composer entity mentions, OpenCode Provider/API resynchronization, startup/chrome parity, Project-row/search and Mission-disclosure alignment, desktop menu/shortcut/icon/budget-hover convergence, project-pin optical sizing, narrow-window and descender-clipping refinement, single-icon card metadata and conversation-scale convergence, Work Ledger/Worktree refinement and task-scope shortcuts, shared Explorer/Review file rows, Button ownership and Codex Settings-format/content-inset convergence including Agent Models states, compact Codex-style tool disclosure, consecutive tool-call grouping, and reasoning terminology convergence, launcher copy, Settings typography/search/MCP/Providers and expert-squad visual/capability redesign, Work Ledger archive/deletion lifecycle and stale-session cancellation settlement, icon/focused-popup unification and seamless project refresh, borderless conversation and small-control chrome, Agent-card time/action chrome, transcript/message-card and outgoing-message visual language, notification lifecycle and material, tool-call timing, composer IME integrity, left-Dock density, Mission launch and deletion integrity, platform/runtime migration, native packaging repairs, expert-squad integrations, Git long-path and catalog-identity repairs, repair logs, i18n/build repairs, frontend integrity recovery, workspace surface continuity, launcher actions, UI repairs, and retirements | `specs/records/2026-07/README.md`                                       |
| June 2026 task records                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `specs/records/2026-06/README.md`                                       |
| Prompt and product-reference artifacts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `specs/artifacts/`                                                      |
| Public product docs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `packages/web/src/content/docs/**`                                      |
| API reference docs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `packages/web/src/content/docs/{reference/api,zh-cn/reference/api}.mdx` |

Latest provider-runtime repair: [`2026-07-16-provider-tls-routing-and-visible-error.md`](records/2026-07/2026-07-16-provider-tls-routing-and-visible-error.md).

Latest conversation-edge, titlebar-brand, and Goals-density refinement: [`2026-07-17-conversation-fade-brand-guide-retirement-and-goal-density.md`](records/2026-07/2026-07-17-conversation-fade-brand-guide-retirement-and-goal-density.md).

Latest cross-platform Mailbox notification repair: [`2026-07-17-cross-platform-mailbox-notification-repair.md`](records/2026-07/2026-07-17-cross-platform-mailbox-notification-repair.md).

Latest Mailbox inline-expansion plan: [`2026-07-18-mailbox-inline-expansion.md`](records/2026-07/2026-07-18-mailbox-inline-expansion.md).

Latest Coding Assistant project-context repair: [`2026-07-17-coding-assistant-project-context-switch.md`](records/2026-07/2026-07-17-coding-assistant-project-context-switch.md).

Latest macOS glob lifecycle repair: [`2026-07-17-macos-glob-process-lifecycle-repair.md`](records/2026-07/2026-07-17-macos-glob-process-lifecycle-repair.md).

Latest global model, expert-squad lifecycle, and Composer stop convergence: [`2026-07-17-global-model-squad-lifecycle-and-composer-stop.md`](records/2026-07/2026-07-17-global-model-squad-lifecycle-and-composer-stop.md).

Latest expert-squad uninstall reference convergence: [`2026-07-17-expert-squad-uninstall-reference-convergence.md`](records/2026-07/2026-07-17-expert-squad-uninstall-reference-convergence.md).

Latest Task-message retry and package-tool schema ownership repair: [`2026-07-17-task-message-retry-package-tool-schema.md`](records/2026-07/2026-07-17-task-message-retry-package-tool-schema.md).

Latest IWC/MirrorTest futures parity and cancelled-E2E record: [`2026-07-17-iwc-opentest-futures-e2e.md`](records/2026-07/2026-07-17-iwc-opentest-futures-e2e.md).

Latest Frontend replica package-protocol and real-E2E convergence plan: [`2026-07-17-frontend-replica-package-protocol-e2e.md`](records/2026-07/2026-07-17-frontend-replica-package-protocol-e2e.md).

Latest global New Chat repair: [`2026-07-16-global-new-chat-implicit-project-and-visible-provider-errors.md`](records/2026-07/2026-07-16-global-new-chat-implicit-project-and-visible-provider-errors.md).

Latest remote-source macOS repackage: [`2026-07-16-remote-latest-macos-arm64-repackage.md`](records/2026-07/2026-07-16-remote-latest-macos-arm64-repackage.md).

Latest packaged-sidecar startup repair: [`2026-07-16-packaged-sidecar-bun-self-hosting-repair.md`](records/2026-07/2026-07-16-packaged-sidecar-bun-self-hosting-repair.md).

Latest managed-sidecar ownership repair: [`2026-07-20-desktop-managed-sidecar-ownership-and-session-diff-failure.md`](records/2026-07/2026-07-20-desktop-managed-sidecar-ownership-and-session-diff-failure.md).

Latest sidecar payload lifecycle repair: [`2026-07-21-sidecar-upgrade-startup-lease-boundary-repair.md`](records/2026-07/2026-07-21-sidecar-upgrade-startup-lease-boundary-repair.md).

Latest native-runtime repair: [`2026-07-16-macos-native-picker-main-thread-freeze.md`](records/2026-07/2026-07-16-macos-native-picker-main-thread-freeze.md).

Latest macOS GUI repackage: [`2026-07-16-macos-picker-fix-gui-repackage.md`](records/2026-07/2026-07-16-macos-picker-fix-gui-repackage.md).

Latest window-chrome repair: [`2026-07-16-single-visible-titlebar.md`](records/2026-07/2026-07-16-single-visible-titlebar.md).

Latest Windows titlebar/left-Dock material-continuity repair: [`2026-07-18-windows-titlebar-left-dock-continuity.md`](records/2026-07/2026-07-18-windows-titlebar-left-dock-continuity.md).

Latest package-matrix record: [`2026-07-16-v0.0.7beta-package-matrix-convergence.md`](records/2026-07/2026-07-16-v0.0.7beta-package-matrix-convergence.md).

Latest package-matrix execution: [`2026-07-17-v0.0.8beta-latest-matrix-build.md`](records/2026-07/2026-07-17-v0.0.8beta-latest-matrix-build.md).

Latest repackage record: [`2026-07-17-v0.0.7beta-c52-macos-repackage.md`](records/2026-07/2026-07-17-v0.0.7beta-c52-macos-repackage.md).

Latest expert-squad SDK record: [`2026-07-16-expert-squad-development-sdk.md`](records/2026-07/2026-07-16-expert-squad-development-sdk.md).

Latest expert-squad icon semantics repair: [`2026-07-17-expert-squad-icon-semantics.md`](records/2026-07/2026-07-17-expert-squad-icon-semantics.md).

Latest Multica global-storage record: [`2026-07-17-multica-global-expert-squad-storage.md`](records/2026-07/2026-07-17-multica-global-expert-squad-storage.md).

Latest platform legacy-debt cleanup record: [`2026-07-16-platform-legacy-debt-cleanup.md`](records/2026-07/2026-07-16-platform-legacy-debt-cleanup.md).

Latest work-branch integration record: [`2026-07-17-work-v0.0.7beta-yr-0716-merge.md`](records/2026-07/2026-07-17-work-v0.0.7beta-yr-0716-merge.md).

Latest Notification UI retirement: [`2026-07-17-notification-ui-retirement.md`](records/2026-07/2026-07-17-notification-ui-retirement.md).

Latest squad Mailbox architecture record: [`2026-07-16-squad-mailbox-and-right-dock.md`](records/2026-07/2026-07-16-squad-mailbox-and-right-dock.md).

Latest Overlay visual refinement: [`2026-07-16-tools-surface-time-pin-visual-refinement.md`](records/2026-07/2026-07-16-tools-surface-time-pin-visual-refinement.md).

Latest conversation/home width alignment: [`2026-07-16-conversation-and-home-width-alignment.md`](records/2026-07/2026-07-16-conversation-and-home-width-alignment.md).

Latest Overlay primitive-system goal: [`2026-07-17-overlay-primitive-system-convergence.md`](records/2026-07/2026-07-17-overlay-primitive-system-convergence.md).

Latest Right Dock tab refinement: [`2026-07-17-right-dock-codex-capsule-tabs.md`](records/2026-07/2026-07-17-right-dock-codex-capsule-tabs.md), building on the single-title Terminal simplification in [`2026-07-17-right-dock-flat-tabs-and-terminal-single-title.md`](records/2026-07/2026-07-17-right-dock-flat-tabs-and-terminal-single-title.md).

Latest Chat fixed-composer correction: [`2026-07-17-chat-composer-fixed-layer.md`](records/2026-07/2026-07-17-chat-composer-fixed-layer.md).

Latest Chat opaque-layer and alignment correction: [`2026-07-17-chat-composer-opaque-layer-alignment.md`](records/2026-07/2026-07-17-chat-composer-opaque-layer-alignment.md).

Latest remote work-branch Chat parity repair: [`2026-07-17-remote-work-branch-chat-parity-repair.md`](records/2026-07/2026-07-17-remote-work-branch-chat-parity-repair.md).

Latest sparse-Chat composer-bottom regression: [`2026-07-17-short-chat-composer-bottom-regression.md`](records/2026-07/2026-07-17-short-chat-composer-bottom-regression.md).

Latest close-confirmation visibility repair: [`2026-07-17-close-confirm-dialog-visibility-repair.md`](records/2026-07/2026-07-17-close-confirm-dialog-visibility-repair.md).

Latest Tools/Reasoning density and card-tone alignment: [`2026-07-17-tools-reasoning-density-card-tone-alignment.md`](records/2026-07/2026-07-17-tools-reasoning-density-card-tone-alignment.md).

Latest Tools/Reasoning plain activity-stream alignment: [`2026-07-17-tools-reasoning-plain-activity-stream.md`](records/2026-07/2026-07-17-tools-reasoning-plain-activity-stream.md).

Latest Tools/Reasoning inline text-flow refinement: [`2026-07-17-tools-reasoning-inline-text-flow.md`](records/2026-07/2026-07-17-tools-reasoning-inline-text-flow.md).

Latest Right Dock launcher typography refinement: [`2026-07-17-right-dock-launcher-normal-font-weight.md`](records/2026-07/2026-07-17-right-dock-launcher-normal-font-weight.md).

Latest left-rail action-axis alignment: [`2026-07-17-workspace-search-project-plus-alignment.md`](records/2026-07/2026-07-17-workspace-search-project-plus-alignment.md).

Latest Work Ledger hover/pin/row parity repair: [`2026-07-17-work-ledger-hover-pin-row-parity.md`](records/2026-07/2026-07-17-work-ledger-hover-pin-row-parity.md).

Latest environment-popover Codex completion: [`2026-07-17-environment-popover-codex-completion.md`](records/2026-07/2026-07-17-environment-popover-codex-completion.md).

Latest environment Right Dock tool shortcuts: [`2026-07-17-environment-right-dock-tool-shortcuts.md`](records/2026-07/2026-07-17-environment-right-dock-tool-shortcuts.md).

Latest left-rail scrollbar/width and workspace-shadow parity repair: [`2026-07-17-left-rail-scrollbar-width-workspace-shadow-parity.md`](records/2026-07/2026-07-17-left-rail-scrollbar-width-workspace-shadow-parity.md).

Platform-specific left-Dock glass material: [`2026-07-17-platform-left-dock-glass-material.md`](records/2026-07/2026-07-17-platform-left-dock-glass-material.md).

Latest Right Dock add-menu disabled-state color repair: [`2026-07-17-right-dock-add-menu-disabled-state-color.md`](records/2026-07/2026-07-17-right-dock-add-menu-disabled-state-color.md).

Latest Task-hover description and borderless Worktree refinement: [`2026-07-17-task-hover-description-and-borderless-worktree.md`](records/2026-07/2026-07-17-task-hover-description-and-borderless-worktree.md).

Latest Work Ledger tooltip identity/path integration: [`2026-07-17-work-ledger-tooltip-identity-path-integration.md`](records/2026-07/2026-07-17-work-ledger-tooltip-identity-path-integration.md).

Latest Work Ledger tooltip compact summary: [`2026-07-17-work-ledger-tooltip-compact-summary.md`](records/2026-07/2026-07-17-work-ledger-tooltip-compact-summary.md).

Latest Environment resource visibility and flat-hover refinement: [`2026-07-17-environment-resource-visibility-and-flat-hover.md`](records/2026-07/2026-07-17-environment-resource-visibility-and-flat-hover.md).

Latest Environment Local and branch control repair: [`2026-07-17-environment-local-and-branch-controls.md`](records/2026-07/2026-07-17-environment-local-and-branch-controls.md).

Latest Overlay conversation and Goal density repair: [`2026-07-17-overlay-conversation-goal-density-repair.md`](records/2026-07/2026-07-17-overlay-conversation-goal-density-repair.md).

Latest inline interactive-artifact protocol: [`2026-07-19-inline-interactive-artifact-protocol.md`](records/2026-07/2026-07-19-inline-interactive-artifact-protocol.md).

Latest Work Ledger compact context tooltips: [`2026-07-17-work-ledger-compact-context-tooltips.md`](records/2026-07/2026-07-17-work-ledger-compact-context-tooltips.md).

Latest Project-row typography repair: [`2026-07-18-project-name-normal-font-weight.md`](records/2026-07/2026-07-18-project-name-normal-font-weight.md).

Latest Overlay interaction, Settings, Mailbox, and Goal refinement: [`2026-07-23-overlay-interaction-settings-and-mailbox-refinement.md`](records/2026-07/2026-07-23-overlay-interaction-settings-and-mailbox-refinement.md).

Latest Mission child-task staggered insertion motion: [`2026-07-24-mission-child-task-staggered-insertion-motion.md`](records/2026-07/2026-07-24-mission-child-task-staggered-insertion-motion.md).

Latest UI log support-bundle export: [`2026-07-26-ui-log-support-bundle-export.md`](records/2026-07/2026-07-26-ui-log-support-bundle-export.md).

Latest Prism bootstrap evidence-boundary repair: [`2026-07-26-prism-bootstrap-evidence-boundary-repair.md`](records/2026-07/2026-07-26-prism-bootstrap-evidence-boundary-repair.md).

Latest Mailbox all-new-mail system-notification repair: [`2026-07-27-mailbox-all-new-mail-system-notification.md`](records/2026-07/2026-07-27-mailbox-all-new-mail-system-notification.md).

Latest Prism generic directory bootstrap repair: [`2026-07-27-prism-generic-directory-bootstrap-repair.md`](records/2026-07/2026-07-27-prism-generic-directory-bootstrap-repair.md).

Historical Goal retry projection, superseded by fact-derived Delivery Slice progress: [`2026-07-27-goal-retry-projection-and-running-icon.md`](records/2026-07/2026-07-27-goal-retry-projection-and-running-icon.md).

Latest Mission Gemini-like icon convergence: [`2026-07-27-mission-gemini-like-icon.md`](records/2026-07/2026-07-27-mission-gemini-like-icon.md).

Latest left Dock concept hover explanations: [`2026-07-27-left-dock-concept-hover-explanations.md`](records/2026-07/2026-07-27-left-dock-concept-hover-explanations.md).

Latest composer explicit-model requirement: [`2026-07-27-composer-requires-model.md`](records/2026-07/2026-07-27-composer-requires-model.md).

Latest GUI installer packaging latency repair: [`2026-07-27-gui-installer-packaging-latency-repair.md`](records/2026-07/2026-07-27-gui-installer-packaging-latency-repair.md).

Latest Chat explicit Skill mention repair: [`2026-07-27-chat-explicit-skill-mention.md`](records/2026-07/2026-07-27-chat-explicit-skill-mention.md).

Latest Agent Rail Tooltip placement restoration: [`2026-07-27-agent-rail-tooltip-right-placement-restoration.md`](records/2026-07/2026-07-27-agent-rail-tooltip-right-placement-restoration.md).

Latest Overlay text contrast deepening: [`2026-07-27-overlay-text-contrast-deepening.md`](records/2026-07/2026-07-27-overlay-text-contrast-deepening.md).

Latest right Dock sub-Agent tab typography repair: [`2026-07-28-right-dock-subagent-tab-standard-typography.md`](records/2026-07/2026-07-28-right-dock-subagent-tab-standard-typography.md).

Latest conversational Expert Squad runtime authoring repair: [`2026-07-28-conversational-expert-squad-runtime-authoring-repair.md`](records/2026-07/2026-07-28-conversational-expert-squad-runtime-authoring-repair.md).

Latest Work conversation experience: [`2026-07-28-work-conversation-experience.md`](records/2026-07/2026-07-28-work-conversation-experience.md).

Latest Conversation-backed Work Office capability: [`2026-07-29-conversation-backed-work-office-capability.md`](records/2026-07/2026-07-29-conversation-backed-work-office-capability.md).

Latest user-message left-card identity repair: [`2026-07-28-user-message-left-card-identity.md`](records/2026-07/2026-07-28-user-message-left-card-identity.md).

Latest Interactive Artifact visual system: [`2026-07-28-interactive-artifact-visual-system.md`](records/2026-07/2026-07-28-interactive-artifact-visual-system.md).

Latest landing demo-description restraint: [`2026-07-28-landing-demo-description-restraint.md`](records/2026-07/2026-07-28-landing-demo-description-restraint.md).

Latest public Web deployment base-path convergence: [`2026-08-04-public-web-deployment-base-path.md`](records/2026-08/2026-08-04-public-web-deployment-base-path.md).

Latest non-network Task convergence repair: [`2026-07-28-non-network-task-convergence-repair.md`](records/2026-07/2026-07-28-non-network-task-convergence-repair.md).

Latest Scheduled real-project end-to-end repair: [`2026-07-28-scheduled-real-project-e2e-repair.md`](records/2026-07/2026-07-28-scheduled-real-project-e2e-repair.md).

Latest Right Dock Chrome tabs and blank-tab gesture: [`2026-07-28-right-dock-chrome-tabs-and-blank-tab.md`](records/2026-07/2026-07-28-right-dock-chrome-tabs-and-blank-tab.md).

Latest Watch Artifact and terminal protocol convergence: [`2026-07-29-watch-artifact-and-terminal-protocol-convergence.md`](records/2026-07/2026-07-29-watch-artifact-and-terminal-protocol-convergence.md).

Latest Prism algorithm stability audit: [`2026-07-29-prism-algorithm-stability-audit.md`](records/2026-07/2026-07-29-prism-algorithm-stability-audit.md).

Latest Mirror Watch and Prism code-volume deck update: [`2026-08-04-mirror-watch-prism-code-volume-deck-update.md`](records/2026-08/2026-08-04-mirror-watch-prism-code-volume-deck-update.md).

Latest Expert Squad SDK stability refactor: [`2026-07-29-expert-squad-sdk-stability-refactor.md`](records/2026-07/2026-07-29-expert-squad-sdk-stability-refactor.md).

Latest Mirror Prism agent flow trim: [`2026-07-29-mirror-prism-agent-flow-trim.md`](records/2026-07/2026-07-29-mirror-prism-agent-flow-trim.md).

Latest Composer model ownership repair: [`2026-07-29-composer-model-single-source-repair.md`](records/2026-07/2026-07-29-composer-model-single-source-repair.md).

Latest Overlay database-reset retirement: [`2026-07-29-overlay-database-reset-retirement.md`](records/2026-07/2026-07-29-overlay-database-reset-retirement.md).

Latest Browser tab and Task Preview separation: [`2026-07-29-browser-tab-task-preview-separation.md`](records/2026-07/2026-07-29-browser-tab-task-preview-separation.md).

Latest Right Dock Codex parity and Browser tab instances: [`2026-07-29-right-dock-codex-parity-and-browser-tab-instances.md`](records/2026-07/2026-07-29-right-dock-codex-parity-and-browser-tab-instances.md).

Latest Settings Memory Task selection repair: [`2026-07-29-settings-memory-task-selection.md`](records/2026-07/2026-07-29-settings-memory-task-selection.md).

Latest Codex task header and Work Ledger actions: [`2026-07-29-codex-task-header-and-ledger-actions.md`](records/2026-07/2026-07-29-codex-task-header-and-ledger-actions.md).
Latest Composer conversation context flags: [`2026-07-29-composer-conversation-context-flags.md`](records/2026-07/2026-07-29-composer-conversation-context-flags.md).

## Storage Model

Latest Mission Task publication and first-render convergence repair: [`2026-08-15-mission-task-publication-convergence-repair.md`](records/2026-08/2026-08-15-mission-task-publication-convergence-repair.md).

Latest large MySQL transfer statement closure: [`2026-08-05-large-mysql-transfer-statement-closure.md`](records/2026-08/2026-08-05-large-mysql-transfer-statement-closure.md).

Latest Task follow-up Orchestrator model convergence repair: [`2026-08-04-task-follow-up-orchestrator-model-convergence.md`](records/2026-08/2026-08-04-task-follow-up-orchestrator-model-convergence.md).

Latest Task queue reply-occurrence settlement repair: [`2026-08-05-task-queue-reply-occurrence-settlement-repair.md`](records/2026-08/2026-08-05-task-queue-reply-occurrence-settlement-repair.md).

Latest Task lifecycle, Session continuation, and closure system repair plan: [`2026-08-04-task-lifecycle-session-closure-system-repair-plan.md`](records/2026-08/2026-08-04-task-lifecycle-session-closure-system-repair-plan.md).

Latest streamed tool-draft and dispatch-continuation repair: [`2026-08-03-stream-tool-draft-and-dispatch-continuation-repair.md`](records/2026-08/2026-08-03-stream-tool-draft-and-dispatch-continuation-repair.md).

Latest ordinary Chat and Work queue concurrency: [`2026-08-03-chat-queue-concurrency-100.md`](records/2026-08/2026-08-03-chat-queue-concurrency-100.md).

Latest current-schema fresh database baseline: [`2026-08-03-current-schema-fresh-database-baseline.md`](records/2026-08/2026-08-03-current-schema-fresh-database-baseline.md).

Latest image-preview reference parity plan: [`2026-07-30-image-preview-reference-parity.md`](records/2026-07/2026-07-30-image-preview-reference-parity.md).

Latest Task activity and Mission completion semantics: [`2026-08-03-task-activity-and-mission-completion-semantics.md`](records/2026-08/2026-08-03-task-activity-and-mission-completion-semantics.md).

Latest Task closure residual escape removal: [`2026-08-03-task-closure-residual-escape-removal.md`](records/2026-08/2026-08-03-task-closure-residual-escape-removal.md).

Latest Work Ledger pinned action color: [`2026-07-30-work-ledger-pinned-action-color.md`](records/2026-07/2026-07-30-work-ledger-pinned-action-color.md).

Latest Hexin private endpoint resolution: [`2026-07-31-hexin-endpoint-resolution.md`](records/2026-07/2026-07-31-hexin-endpoint-resolution.md).

Latest running Conversation action-flicker repair: [`2026-08-03-running-conversation-action-flicker-repair.md`](records/2026-08/2026-08-03-running-conversation-action-flicker-repair.md).

Latest streaming Conversation stable-hover ownership repair: [`2026-08-04-streaming-conversation-stable-hover-owner.md`](records/2026-08/2026-08-04-streaming-conversation-stable-hover-owner.md).

Latest sub-agent live transcript source contract repair: [`2026-09-18-subagent-live-origin-source.md`](records/2026-09/2026-09-18-subagent-live-origin-source.md).

Latest sub-agent dock visual refresh: [`2026-09-18-subagent-dock-visual-refresh.md`](records/2026-09/2026-09-18-subagent-dock-visual-refresh.md).

Latest Handoff and no-action conversation presentation: [`2026-09-19-handoff-no-action-presentation.md`](records/2026-09/2026-09-19-handoff-no-action-presentation.md).

Latest Overlay runtime efficiency root repair: [`2026-07-30-overlay-runtime-efficiency-root-repair.md`](records/2026-07/2026-07-30-overlay-runtime-efficiency-root-repair.md).

Latest Conversation virtualizer source-switch lifecycle repair: [`2026-07-30-conversation-virtualizer-source-switch-lifecycle.md`](records/2026-07/2026-07-30-conversation-virtualizer-source-switch-lifecycle.md).

Latest Handoff disclosure remount continuity repair: [`2026-07-31-handoff-disclosure-remount-continuity.md`](records/2026-07/2026-07-31-handoff-disclosure-remount-continuity.md).

Latest Conversation scroll-bottom Environment-panel alignment: [`2026-07-30-conversation-scroll-bottom-panel-center.md`](records/2026-07/2026-07-30-conversation-scroll-bottom-panel-center.md).

| Location                        | Contents                                                            | Authority                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `specs/current/architecture/**` | Living architecture chapters and diagrams.                          | Current architecture source of truth.                                                                                             |
| `specs/records/YYYY-MM/**`      | Dated monthly plans, investigations, benchmarks, and audit records. | Historical evidence unless the file explicitly declares current authority; individual records are indexed in each monthly README. |
| `specs/artifacts/**`            | Input artifacts such as prompts and product-reference notes.        | Task input only, not architecture authority.                                                                                      |

## Hard Rules

1. No spec file dated before 2026-06-01 is retained in the repository.
2. New dated spec records must live under the matching month directory in `specs/records/YYYY-MM/`.
3. New current architecture work must update `specs/current/architecture/**`; dated investigation notes go to `specs/records/YYYY-MM/**`.
4. Package-local spec trees are not allowed. OpenCorvus package decisions use this root `specs/` tree.
5. Root-level files in `specs/` are limited to this index plus the `current/`, `records/`, and `artifacts/` directories.
6. If a deleted pre-June record must be discussed, use prose such as `deleted pre-June record <name>` rather than recreating a file or link.
7. Every new landed plan, implementation record, or architecture-change record must include a `Recall` section with the user request, acceptance criteria, hard constraints, sources read, whole-repository search evidence, and independent agent feedback.
8. Dated prompt-profile and expert-squad records are indexed through the monthly records README, not as root-level handpicked links.

## Verification

Run the documentation check declared by the root `package.json` after changing
specs:

```bash
bun run docs:check
```



- [2026-08-20-external-agent-benchmark-pilot](records/2026-08/2026-08-20-external-agent-benchmark-pilot.md)

- [2026-08-21-orchestrator-context-economics](records/2026-08/2026-08-21-orchestrator-context-economics.md)

- [2026-08-22-automationbench-adversarial-acceptance-repair](records/2026-08/2026-08-22-automationbench-adversarial-acceptance-repair.md)

- [2026-08-24-sol-base-restricted-shell-authority-repair](records/2026-08/2026-08-24-sol-base-restricted-shell-authority-repair.md)

- [2026-08-25-workbuddybench-luna-mission-base-code](records/2026-08/2026-08-25-workbuddybench-luna-mission-base-code.md)

- [Historical WorkBuddy and fixed-round benchmark source](artifacts/2026-08-25-benchmark-history/README.md): exact committed August experiment materials; current-runtime limitations are explicit.

- [Automatic native and website release repair](records/2026-09/2026-09-21-automatic-native-website-release.md).

- [Same-backend project ABA and queued configuration ownership](artifacts/2026-10-05-connection-workspace-authority/root-review-project-aba.md): follow-up analysis and proposed acceptance for the existing B authority work; no implementation or actual ABA claim.

- [Next real Sol B qualification plan](artifacts/2026-10-05-connection-workspace-authority/live-sol-e2e-next-plan.md): preparation only; exact paired model dependency and independent credential/projection/outbound checks.

The current connection-workspace authority record also includes metadata selection ABA, owner-specific busy settlement and accepted VCS mutation/read-failure service qualification; exact evidence and real-page limits remain in its existing artifact index.

- [Git initialization selection and accepted-result review](artifacts/2026-10-05-connection-workspace-authority/root-review-git-init-selection.md): current-source findings and proposed local qualification; implementation remains pending Root authorization.

- [Expanded Tool input/output detail boundary review](artifacts/2026-10-05-connection-workspace-authority/root-review-tool-detail-label.md): original actual Read ambiguity, independent input/output provenance and Root's bounded implementation admission.
- [Root Read detail manual qualification](artifacts/2026-10-05-connection-workspace-authority/root-tool-detail-manual-review.md): DoU actual screenshots, qualified payload copies/reloaded history, physical cleanup and precise remaining limits.
- [Next bounded Tool result review](artifacts/2026-10-05-connection-workspace-authority/next-product-result-review.md): source-qualified completed Write receipt omission; actual exploration and repair remain pending Root.
- [Shutdown shared scheduler review](artifacts/2026-10-05-connection-workspace-authority/shutdown-scheduler-horizontal-review.md): actual parallel abort aggregation root cause, shared production audit and bounded implementation admission; actual repair qualification in progress.
- [Second ordinary Sol Write plan](artifacts/2026-10-05-connection-workspace-authority/live-sol-write-e2e-plan.md): same-runner preparation and exact real UI/Provider/cleanup acceptance; execution not yet admitted.

- [Live Sol Prompt-controller guard audit](artifacts/2026-10-05-connection-workspace-authority/live-sol-owned-prompt-guard-audit.md): shared ownership/standby/terminal/recovery audit; actual owner classification remains pending Root evidence.

- [Push alert residual review](artifacts/2026-10-05-dependency-remediation/push-alert-residual-review-2026-10-06.md): read-only current graph/advisory reconciliation of the moderate/low GitHub summary.
- [Rand/PHF candidate plan](artifacts/2026-10-05-dependency-remediation/rand-phf-candidate-plan.md): unique parent source/API and true native lookup acceptance; proposed source replacement remains pending Root.
- [GLib backport candidate plan](artifacts/2026-10-05-dependency-remediation/glib-backport-candidate-plan.md): official iterator correction and coherent Linux delivery/qualification; no implementation or platform pass.
- [Compatible Quick-XML parent plan](artifacts/2026-10-05-dependency-remediation/quick-xml-compatible-parent-plan.md): exact released-source/parent compatibility and bounded lock/checker preparation; actual native/platform acceptance pending.

- [Recorded comparison repair and actual Sol04](artifacts/2026-10-05-connection-workspace-authority/root-file-change-qualification.md): complete original six-op/normal Edit Review, manual unknown/Chinese repairs, positive local contracts and precise unqualified boundaries; next proposals remain pending.

- [Next shared directory and artifact plan](artifacts/2026-10-05-connection-workspace-authority/next-directory-artifact-implementation-plan.md): complete Recall, sole existing primitives, bounded Sol ownership and positive/manual actual checker acceptance.

- [Instance primary Git marker convergence](artifacts/2026-10-05-connection-workspace-authority/instance-git-marker-convergence-plan.md): complete Recall/source/runtime distinction and bounded shared repair; active/restart/causal owner matrix remains explicit.

- [Real artifact actions qualification](artifacts/2026-10-05-connection-workspace-authority/artifact-download-manual-sol-plan.md): fresh ordinary Sol publication, manual editor/copy/download evidence and same reviewed paired runtime cleanup.

- [Directory and artifact actual checkpoint](artifacts/2026-10-05-connection-workspace-authority/root-directory-artifact-qualification.md): shared Git/filter runtime repair, real TCP/logical UTF-8 reads, Sol05 manual exact exports and explicit unqualified Task-button/race matrix.

- [Artifact editing and Environment plan](artifacts/2026-10-05-connection-workspace-authority/artifact-editing-environment-implementation-plan.md): actual Sol05 evidence, local-edit clarity, deliberate controlled panel policy and genuine history-only manual acceptance.

- [Actual Code editing and Environment qualification](artifacts/2026-10-05-connection-workspace-authority/root-artifact-editing-qualification.md): final current Code bytes/layout/local guidance, canonical Popover keyboard/layer repair, preserved failed intermediate observations and complete owned physical settlement.

- [Genuine formal Task resource plan](artifacts/2026-10-05-connection-workspace-authority/formal-task-resource-implementation-plan.md): exact Sol identities, complete Task scope/epoch and fixed bounds; actual07 hits cumulative12 and converges to failed, while formal download stays unqualified. Owned cleanup is complete and shared recovery/UI feedback audit continues.

- [Current Task outcome/context plan](artifacts/2026-10-05-connection-workspace-authority/task-outcome-context-implementation-plan.md): separate current terminal feedback and exact selected Task composer context, using genuine failed07 history and existing activity/label/icon owners.

- [Sidebar pointer resize plan](artifacts/2026-10-05-connection-workspace-authority/sidebar-pointer-resize-implementation-plan.md): source-qualified fixed-rail coordinate repair, rendered-width displacement and owned real-page qualification.

- [Settings sidebar geometry plan](artifacts/2026-10-05-connection-workspace-authority/settings-sidebar-geometry-implementation-plan.md): source-qualified initial accessible-width candidate, stable before investigation and required single measured projection.

- [Human participant identity and request presentation](artifacts/2026-10-05-connection-workspace-authority/message-authority-implementation-plan.md): duplicated dynamic identity validation, canonical human reservation and subsequent genuine request display qualification.

- [Genuine Task request presentation](artifacts/2026-10-05-connection-workspace-authority/genuine-request-presentation-implementation-plan.md): canonical author/current main ownership and real retained-history disclosure qualification.

- [Readable Settings navigation](artifacts/2026-10-05-connection-workspace-authority/settings-navigation-implementation-plan.md): supported narrow widths, existing rail primitive and real layout qualification.

- [Panel actor runtime identity](artifacts/2026-10-05-connection-workspace-authority/panel-actor-identity-implementation-plan.md): legitimate explore-base grants, name-based default-query classification and held actual authority qualification.

- [Real explorer and completed resource delivery](artifacts/2026-10-05-connection-workspace-authority/explore-delivery-implementation-plan.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/explore-delivery-implementation/README.md).

- [Immutable resource materialization](artifacts/2026-10-05-connection-workspace-authority/resource-materialization-implementation-plan.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/resource-materialization-implementation/README.md): readonly cache reuse and genuine formal downloads, with failed timed acceptance and next publication audit explicitly retained.

- [Native owned qualification21](artifacts/2026-10-05-connection-workspace-authority/native-owned-qualification-plan.md): one production foreground Job authority replaces the private incomplete-CIM tree inspector; original20 active/recovery and unmet UI/publication evidence remain unchanged.

- [Post-native complete-read acceptance22](artifacts/2026-10-05-connection-workspace-authority/post-native-complete-read-acceptance-plan.md): a fresh real streamed Sol Task and manual formal download after qualified production native ownership21; old20 remains unchanged.

- [Visible conversation runtime status23](artifacts/2026-10-05-connection-workspace-authority/task-runtime-status-implementation-plan.md): current selected execution label/elapsed become visible from the existing single ledger/SSE source; real active/dock/Chat and terminal25 manual UI acceptance pass; original23/24 formal-delivery inactivity failures remain.

- [Draft model inheritance26](artifacts/2026-10-05-connection-workspace-authority/draft-model-inheritance-plan.md): a new draft inherits canonical configuration without a renderer model resolver or explicit preference write; real inherited Code/Work replies, English/Chinese layout and explicit preference restoration pass in owned26; original failures stay unchanged.

- [Shared Select value ownership27](artifacts/2026-10-05-connection-workspace-authority/select-value-ownership-plan.md): installed value registration restores actual control names/current values and manual keyboard behavior in Composer/Appearance; owned27 visual and service closure pass, null/stale variants remain unqualified.

- [Truthful Mission and empty-delivery presentation28](artifacts/2026-10-05-connection-workspace-authority/mission-delivery-copy-plan.md): generic Mission and actual empty-resource copy pass English/Chinese manual UI and genuine Sol text Task in owned28; locale and reference Escape observations proceed separately.

- [Correct selection and dismissal ownership29/30](artifacts/2026-10-05-connection-workspace-authority/selection-events-plan.md): actual locale retention, reference Escape/explicit cancellation and lossless keyboard selection qualified;29 first newline retained, fresh30 full owned closure passes.

- [Composer reference catalog feedback31/32/33](artifacts/2026-10-05-connection-workspace-authority/catalog-feedback-plan.md): actual error masking31 and clipping32 retained; source-qualified feedback, explicit retry and bounded detail scrolling qualified on33 with complete owned closure.

- [Exact Provider response reader observation34](artifacts/2026-10-05-connection-workspace-authority/response-reader-observation-plan.md):38 positive tests and genuine streamed Sol Task/manual UI/whole native cleanup qualified; exact byte/chunk/EOF facts through existing reader, formal caller correlation unknown.

- [Reference keyboard scroll35/36/37](artifacts/2026-10-05-connection-workspace-authority/reference-scroll-plan.md): actual37 Reference/Model/Mention/Scheduled keyboard and scroll fixes qualified; original35/36 failures retained, genuine FileChanges row and broader matrix unqualified.

- [Genuine file row acceptance38](artifacts/2026-10-05-connection-workspace-authority/file-row-live-plan.md): actual streamed Sol26-byte publication, two complete materialized reads, formal completion/download and terminal file-row keys qualified within original bounds; active-update focus/count findings remain.

- [Streaming file-row identity39](artifacts/2026-10-05-connection-workspace-authority/file-row-stability-plan.md): stable complete observation/path identities through For/Virtua; actual39 focus survives genuine updates and keys/filter/file delivery qualify; original big Review loading remains under investigation.

- [Semantic Diff request40](artifacts/2026-10-05-connection-workspace-authority/diff-request-stability-plan.md): exact scope/target/evidence request identity; actual40 large/small Diff, live updates, keys and formal files qualify within bounds; original39 paint and recovered semantic-idle cause remain open.

- [Formal physical caller association41](artifacts/2026-10-05-connection-workspace-authority/stream-request-association-plan.md): immutable request-owned Provider context;33 positive contracts and real41 four Sol caller bindings/EOF/native closure qualify; semantic recovery and vendor limits remain open.

- [Current artifact preview identity42](artifacts/2026-10-05-connection-workspace-authority/artifact-preview-identity-plan.md): current request/result/error/render owner and one browser-safe key; source/data checks pass; original42 semantic-idle failure retained, visuals/files unqualified.

- [Real SDK consumption and semantic decisions43](artifacts/2026-10-05-connection-workspace-authority/sdk-consumption-observation-plan.md): safe consumption and exact activity/attempt observations qualify through real43; original Task fails on whitespace-only Tool deltas, formal delivery remains unmet.

- [Pending Tool structure44](artifacts/2026-10-05-connection-workspace-authority/pending-tool-structure-plan.md): bounded current-attempt JSON and actual outgoing schema shape observation qualified; original real Sol44 Task failed, incomplete JSON/whitespace cause remains open.

- [Current Explorer row identity45](artifacts/2026-10-05-connection-workspace-authority/explorer-row-stability-plan.md): scoped stable render identities and current metadata/menu accessors; actual44 file refresh/focus/menu/current-file visuals passed, extended selection and formal delivery remain open.

- [Explorer selection lifecycle46](artifacts/2026-10-05-connection-workspace-authority/explorer-selection-lifecycle-plan.md): authoritative-list selection reconciliation; real removal/type replacement/filter/hidden-descendant/menu/current-file visuals passed, extended gesture matrices remain open.

- [Explorer initial loading48 and genuine50](artifacts/2026-10-05-connection-workspace-authority/explorer-initial-loading-plan.md): initial Loading→list visuals passed; genuine50 full checks/formal Task/resource/snapshot/native notes download passed, whole886676ms;44 generation cause and pointer candidate51 remain open.

- [Subagent progress activation51](artifacts/2026-10-05-connection-workspace-authority/subagent-progress-activation-plan.md): visible header action qualified by actual54 pointer and natural Tab/Enter; nested collapse focus55 remains under investigation; owned scopes closed.
- [Conversation disclosure focus55](artifacts/2026-10-05-connection-workspace-authority/conversation-disclosure-focus-plan.md): main scrollport policy qualified without diagnostics in actual58 middle/edge/message/narrow cases; focus visibility59 and footer shrink60 retained; owned scopes closed.
- [Conversation viewport59 and summary60](artifacts/2026-10-05-connection-workspace-authority/conversation-viewport-summary-plan.md): actual66 desktop/narrow/multiline focus clearance includes measured Composer plus existing fade; natural footer and complete bottom65/66 qualified; owned scopes closed, live/prepend/wheel limits retained.
- [Conversation following endpoint63](artifacts/2026-10-05-connection-workspace-authority/conversation-follow-endpoint-plan.md): actual62 captures competing endpoints; sole full-scrollport follow qualified without diagnostics65/66; original anonymous asset columns unavailable, live/prepend limits retained.
- [Conversation input and follow67](artifacts/2026-10-05-connection-workspace-authority/conversation-input-follow-plan.md): real main/child wheel static69 and clean75 pass; diagnostic removed, no67 policy patch, side/live input matrix remains unqualified.
- [Ordinary conversation rename70](artifacts/2026-10-05-connection-workspace-authority/conversation-rename-identity-plan.md): real Work/Chat missing-model failures73 fixed; accepted/restored/reloaded titles74 and cold contracts pass, scopes CLOSED.
- [Side-chat historical list72](artifacts/2026-10-05-connection-workspace-authority/side-chat-history-identity-plan.md): real list400 in69 fixed; genuine Work/Task list200 in74/75, lawful creationPOST400 remains; cold contracts pass, scopes CLOSED.
- [MCP OAuth issuer71](artifacts/2026-10-05-connection-workspace-authority/mcp-oauth-issuer-plan.md): SDK1.31.0 and sole credential issuer binding, generated SDK/OpenAPI aligned;81 tests145 assertions pass, no real credential use, old cancelled-fixture limits retained.
- [Public dependency audit](artifacts/2026-10-05-connection-workspace-authority/dependency-audit-2026-10-07.md): anonymous original locked graph11 advisories; MCP71 repaired and SDK graph narrowed, other compatible patches/parent constraints remain documented.
- [Passive workspace metadata73](artifacts/2026-10-05-connection-workspace-authority/passive-workspace-metadata-identity-plan.md):4 exact GETs return200 under unavailable model; genuine Task fixed revision matches original binding75, installed inventory78 remains separate.
- [Request error method76](artifacts/2026-10-05-connection-workspace-authority/request-error-method-plan.md): mandatory dispatched method/exact reader path;38 pure transport tests163 assertions and real POST Details75 pass, aggregate-wrapper80 remains separate.
- [Expert inventory78 investigation](artifacts/2026-10-05-connection-workspace-authority/expert-inventory-identity-plan.md): two exact native GETs200 and five actual Installed rows78 qualified; selected detail83 still model400, Scope78 CLOSED.
- [Task fixed package77](artifacts/2026-10-05-connection-workspace-authority/task-assignment-reference-plan.md): fixed snapshot name/revision and literal original refs separated; actual Task/Session/focus/Escape plus current data contracts pass, owned scopes CLOSED, Mission/narrow/races unqualified.
- [Expert catalog error80](artifacts/2026-10-05-connection-workspace-authority/expert-catalog-error-provenance-plan.md): one original-error owner and true HTTP Details; friendly hint/Retry manually qualified, scoped pagination code guarded, Scope80 CLOSED; other dialogs/races unqualified.
- [Command deadline79](artifacts/2026-10-05-connection-workspace-authority/test-runner-total-deadline-plan.md): sole process facade/byte collector and900s per-command policy, bounded physical/output closure with retained uncertainty; focused native/contracts/types and original81/145 pass, external async callbacks remain separate.
- [Selected Expert readers83](artifacts/2026-10-05-connection-workspace-authority/expert-selected-read-identity-plan.md): three precise identity readers; legal cold3/11 and native full-query inspection/detail200, real overview/Agents/README/no-fields state qualified, Scope83 CLOSED; history86 remains separate.
- [Compatible dependency patches82](artifacts/2026-10-05-connection-workspace-authority/compatible-dependency-patches-plan.md): five exact compatible patches installed and actual parent links repaired; original13 contracts/35 assertions and types pass; full-lock anonymous response five residual advisories; Windows/platform limits retained.
- [Declared capability display](artifacts/2026-10-05-connection-workspace-authority/scheduler-capability-display-plan.md): canonical declared-reference count and truthful title; real QA2 refs in English/Chinese pixels qualified, source/types/i18n/build pass, owned88 CLOSED.
- [Installed selection identity](artifacts/2026-10-05-connection-workspace-authority/installed-squad-selection-identity-plan.md): one full physical selection key/parser and exact transport; genuine Manager21 inventory/page2/detail/no-fields visuals pass, scopes87/91 CLOSED; full refresh/races remain unqualified.
- [Evolution history reader86](artifacts/2026-10-05-connection-workspace-authority/evolution-history-read-identity-plan.md): exact GET history/POST detail identity and named foreign400 mapping; cold data graph/HTTP/types pass, real empty-history Refresh88 qualified/CLOSED; populated native/LM remain unqualified.
- [Review focus scope audit62](artifacts/2026-10-05-connection-workspace-authority/review-focus-scope-audit.md): actual68 common Session navigation retires local Review state; non-reset handoff/global pending lifetime remain unqualified source candidates.
- [Review source scope62 investigation](artifacts/2026-10-05-connection-workspace-authority/review-focus-scope-plan.md): genuine03 A/B/A filter retirement and real file focus pass, scope68 physically closed; no production patch admitted from disproven common-path premise.
- [Build observation read identity64](artifacts/2026-10-05-connection-workspace-authority/build-observation-read-identity-plan.md): exact Project-owned content GET independent of execution model; real Git checker6 tests15 assertions/types and native65 byte/range/Project/config plus manual Diff65/66 pass; owned scopes closed.

- [History and Composer config isolation52](artifacts/2026-10-05-connection-workspace-authority/history-composer-config-isolation-plan.md): single passive-read owner;9 local service tests/43 assertions and real Task/Session history visuals passed; ordinary Session stream400 retained as shared audit53, all52 scopes closed.

- [Session history/stream identity53](artifacts/2026-10-05-connection-workspace-authority/session-history-stream-identity-plan.md): two exact GET reads use current Project identity; cold baselines/final native tail/page/stream/UI qualified, all53 native scopes closed; broader restart/interaction matrices remain unknown.

- [Root declaration/history84–88 manual plan](artifacts/2026-10-05-connection-workspace-authority/root-expert-declaration-history-manual-review.md): actual count/history88 and page2 selection91 reviewed by source owners and Root; all owned pages/native scopes CLOSED, precise contract/visual/execution limits retained.
- [Expert activation89](artifacts/2026-10-05-connection-workspace-authority/expert-squad-activation-eligibility-plan.md): one selected canonical winner and Task-aware action owner; actual Project/Chat/shadow/Details-Retry/fixed-assignment visuals and positive writers pass; scopes CLOSED, Provider/races unqualified.
- [Activation backend admission89](artifacts/2026-10-05-connection-workspace-authority/89-backend-final-admission.md): sole selected envelope/current collision predicate/coherence400 implemented; existing22/122 and new5/49 backend contracts plus types qualified.
- [Activation frontend admission89](artifacts/2026-10-05-connection-workspace-authority/89-frontend-final-admission.md): accepted envelope/winner/button-handler/currentTask scope and original-error Retry implemented; genuine Project/Chat/recovery/shadow/fixed-region screenshots personally reviewed, own page CLOSED.
- [Residual selector parser92](artifacts/2026-10-05-connection-workspace-authority/residual-selector-parser-investigation-92.md): actual two-parent parser6 chain, unsupported major override risks and narrow upstream-backport candidate investigated; no implementation or security closure.
- [Manager target scope93](artifacts/2026-10-05-connection-workspace-authority/manager-cross-scope-installation-investigation-93.md): real reverse-order Project import rejected by broken global same-ID issue; original dynamic facts limited; independent repair not yet admitted.
- [Builtin runtime/mount collision94](artifacts/2026-10-05-connection-workspace-authority/builtin-collision-authority-investigation-94.md): two filtered-item dead checks audited across current/pinned/runtime/config scopes; fixed revisions remain distinct; repair held.
- [Shared logger namespace95](artifacts/2026-10-05-connection-workspace-authority/logger-reserved-fields-investigation-95.md): actual Session subject-time collisions and Pino reserved envelope ownership audited; raw unknown chronology preserved, product repair held.


- [Genuine reader/helper127](records/2026-10/2026-10-08-reader-helper-live.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/reader-helper-live-127/README.md): actual19Solstream200EOF, canonical Memory revision1/coverage, once strict checker0 and Root desktop Sources/reply/full closure;125causeUNKNOWN/enqueuegenuineUNMET preserved.



- [Sources128 actual blocked](artifacts/2026-10-05-connection-workspace-authority/source-file-live-128/README.md), [Recall](artifacts/2026-10-05-connection-workspace-authority/source-file-live-plan-128.md) and [remaining coverage](artifacts/2026-10-05-connection-workspace-authority/sources-remaining-coverage-plan-128.md): original absolute read failed, fileSources/ranges/editor UNMET; whole owned scope CLOSED, actual TaskProcessBoundaryError/native root matched, no persisted error code, no completed oracle or Taskfailed inference.


- [Source-file boundary129](artifacts/2026-10-05-connection-workspace-authority/source-file-boundary-investigation-129.md): shared Task/filesystem integrity versus operator Full access audited; actual128typed boundary/input mismatch verified, no guard repair admitted. No permission bypass or copied-source workaround.



- [Local file Sources130 actual evidence](artifacts/2026-10-05-connection-workspace-authority/source-file-local-live-130/README.md) and [Recall](artifacts/2026-10-05-connection-workspace-authority/source-file-local-live-plan-130.md): Taskcompleted/3inlineReads+persistedSources/22SolEOF/fullclosure; initial range UI failure and originaloncechecker contract failure preserved, no fullpass.


- [Source range131 investigation](artifacts/2026-10-05-connection-workspace-authority/source-file-range-investigation-131.md): initial07-panel170–200 correctfile remainedtop1; repeated loadedtarget laterrevealed, no productionfix or universalpass.

- [File-source checker132 contract](artifacts/2026-10-05-connection-workspace-authority/file-source-checker-contract-plan-132.md): original130oncefailure assumedmandatoryreceipt forpureRead; canonicalinline/deferredunion and persistedSources mustbe respected, sole privatevalidator repaired; offline3unique savedtuples/pure3tests7expect/types0 only, original130once1/UI131failure preserved.



- [Source range133 observation proposal](artifacts/2026-10-05-connection-workspace-authority/source-file-range-observation-plan-133.md): Root temporary metadata diagnosis admitted, rootcauseUNKNOWN;131initialfailure notfixed and diagnosticnotdelivery.

- [Fresh range134 prepared plan](artifacts/2026-10-05-connection-workspace-authority/source-file-range-live-plan-134.md) and [inputs](artifacts/2026-10-05-connection-workspace-authority/source-file-range-live-134/README.md): actualTaskcompleted109273ms/16SolEOF/firstfileoracle0/fullclosure; firstPanelrangeUI failedtwice, sameLoadedrepeat success notfix;135hasRoot136scopedafterqualification, originalbefore remains.



- [Range135 canonical text repair](artifacts/2026-10-05-connection-workspace-authority/source-file-range-repair-plan-135.md): actual134mixedCRLF canonicalequality/no-opreplacement causeproved; RoottoText/doc.eq/insertrepair and133diagnosticremoval have genuine136initial/reopen/repeat rangequalification, no universalUIpass.

- [Fresh range136 after plan](artifacts/2026-10-05-connection-workspace-authority/source-file-range-after-plan-136.md) and [inputs](artifacts/2026-10-05-connection-workspace-authority/source-file-range-after-136/README.md): actual18092Taskdone105181ms/17SolEOF/firstfileoracle0/fullclosure, Rootwide initial/reopen/repeat+narrowPanel170 qualified; Tooltip/document/fullmatrixUNMET, original130/134failures preserved.


- [Sources137 remaining document/URL/Tooltip investigation](artifacts/2026-10-05-connection-workspace-authority/sources-document-tooltip-investigation-137.md): proposal-only source audit, genuine document/longURL/Tooltip coverage unknown; no fix/afterpass claimed.



- [Sources138 identity plan](artifacts/2026-10-05-connection-workspace-authority/source-identity-projection-plan-138.md) and [evidence](artifacts/2026-10-05-connection-workspace-authority/source-identity-projection-138/README.md): one projector preserves exactsemanticfields/displayboundsunchanged; baseline1/3fail→local4tests5expect/types0, genuinehref/longURL/UInotqualified.

- [Genuine keyboard139 prepared plan](artifacts/2026-10-05-connection-workspace-authority/sources-keyboard-live-plan-139.md) and [inputs](artifacts/2026-10-05-connection-workspace-authority/sources-keyboard-live-139/README.md): actual127threeURLrequest copied,18093WorkBaseSol24bounds; actualTaskdone169952ms/18SolEOF/FIRSTcombinedonce0/fullclosure; RootstableintroTooltip/nativekeyboard/W3Cnavigation+narrowgeometryqualified, initialanomaly/longURL/documentunknown, noMemory.




- [Sources lifetime140 investigation](artifacts/2026-10-05-connection-workspace-authority/source-reading-render-lifetime-investigation-140.md):139stablekeyboardqualified/initialfocus0UNKNOWN; initialobject-keyhypothesis laterhasbounded142focusedcleanup evidence, notall139/flickerproof.

- [SourceChip141 temporary observation](artifacts/2026-10-05-connection-workspace-authority/source-chip-lifetime-observation-plan-141.md):Rootmetadata-onlydiagnosticran142 andisremoved143; diagnosticnotfix/samplingnotcadence.

- [Sources lifetime142 genuine preparation](artifacts/2026-10-05-connection-workspace-authority/sources-lifetime-live-plan-142.md) and [inputs](artifacts/2026-10-05-connection-workspace-authority/sources-lifetime-live-142/README.md):actual142closed19SolEOF/focusedcleanup evidence; FIRSTcombinedonce1wrongarchiveprefixbeforeDB retained/notrerun, noSourcequalificationpass.


- [SourceChip143 canonical identity repair](artifacts/2026-10-05-connection-workspace-authority/source-chip-identity-repair-plan-143.md):Rootadmitted/implementedKey1.5.3/typeSIDMIDsourceIdaccessor+explicitdep/oneworkspacelock;141diagremoved, types/build/package/module/docs0+Root144actualsamecitationfocus/Tooltipretainedacrosslive→terminal, scopednotgeneralRenderingfix.

- [Fresh lifetime144 after plan](artifacts/2026-10-05-connection-workspace-authority/sources-lifetime-after-plan-144.md) and [inputs](artifacts/2026-10-05-connection-workspace-authority/sources-lifetime-after-144/README.md):actualRootscopedlivefocus/narrowkeyboard/navqualified, Taskdone209002ms18SolEOF/combinedONCE0/nestedSource0/fullclosure;142originalonce1notwashed/generalRenderingunknown.



- [Markdown lifetime145 临时观察](artifacts/2026-10-05-connection-workspace-authority/subagent-markdown-lifetime-observation-plan-145.md)：147观察完成、三临时代码精确撤除，restore types/build0；Source Key保持，一般Rendering unresolved，诊断不是修复。

- [Theme146只读调查](artifacts/2026-10-05-connection-workspace-authority/theme-transition-investigation-146.md)：139/144自动light→dark原因UNKNOWN，不归因viewport/时钟/Source Key，无主题修复声明。

- [Markdown147 genuine准备](artifacts/2026-10-05-connection-workspace-authority/subagent-markdown-live-plan-147.md)与[输入](artifacts/2026-10-05-connection-workspace-authority/subagent-markdown-live-147/README.md)：新18096 Work/Base/Sol24有限边界，同原三URL字节、无Memory/forced timing；实际Task209393ms/19SolEOF/原combined与nested各ONCE0/full closure，worker与main退休分离；不是Markdown fix。


- [Markdown main148只读调查](artifacts/2026-10-05-connection-workspace-authority/markdown-main-render-retirement-investigation-148.md)：147 full safe样本的main四Parts退休与worker730rows分离；viewport/buffer/epoch原因未证，下一观察仅proposal，无Rendering修复。


- [149 临时观察](artifacts/2026-10-05-connection-workspace-authority/markdown-viewport-lifetime-observation-plan-149.md)：最终 types/build 实际0；诊断不是 Rendering 修复，须在154前移除。

- [150 实际闭合](artifacts/2026-10-05-connection-workspace-authority/markdown-visible-owner-live-150/README.md)：193505ms、19 Sol EOF、原 once0；首次 offscreen 点击失败与误导截图名保留，live child 未验收。

- [151 只读分析](artifacts/2026-10-05-connection-workspace-authority/store-card-node-lifetime-investigation-151.md)：store in-place 反证保留；[152 功能修复](artifacts/2026-10-05-connection-workspace-authority/store-card-accessor-repair-plan-152.md)限定 accessor，不宣称最终视觉通过。


- [153 闭合比较](artifacts/2026-10-05-connection-workspace-authority/store-card-accessor-after-153/README.md)：225041ms、19 Sol EOF、原 once0；live child 未验收。[154 最终准备](artifacts/2026-10-05-connection-workspace-authority/store-card-accessor-final-154/README.md)已实际闭合，限定主区合格、首次live Source阅读失败保留；[156 offscreen 只读线索](artifacts/2026-10-05-connection-workspace-authority/offscreen-markdown-measurement-investigation-156.md)未证明根因。

- [157 Sources UX只读调查](artifacts/2026-10-05-connection-workspace-authority/sources-reading-usability-investigation-157.md)与[158 focus/follow后续计划](artifacts/2026-10-05-connection-workspace-authority/source-reading-focus-follow-plan-158.md)：154首次live Source焦点滚出视口失败保留，后续refocus/窄Tooltip/官方Enter成功分开；158窄SourceParts已按159限定URL阅读场景合格；未采矩阵未知，连续目标 ACTIVE。

- [159 Sources focus闭合](artifacts/2026-10-05-connection-workspace-authority/sources-reading-focus-after-159/README.md)：167830ms、18 Sol EOF、原once0/nested0；首次focus及自然增长/narrow阅读限定合格，154失败保留，file/document/多Source仍UNKNOWN。

- [160 File Sources闭合](artifacts/2026-10-05-connection-workspace-authority/sources-file-focus-live-plan-160.md)与[限定资格](artifacts/2026-10-05-connection-workspace-authority/sources-file-focus-live-160/README.md)：111815ms/16 Sol EOF/原file once0；focus与实际三range边界合格，file live growth UNMET，首次导航失败保留；[161密度调查](artifacts/2026-10-05-connection-workspace-authority/sources-density-investigation-plan-161.md)实际26.667px，无CSS改动。

- [162 scoped密度方案](artifacts/2026-10-05-connection-workspace-authority/subagent-transcript-density-plan-162.md)：仅inspector CSS md8/dead margin16，163实际宽窄seam22.667px限定合格，types/build0；[163准备](artifacts/2026-10-05-connection-workspace-authority/subagent-density-after-plan-163.md)/[说明](artifacts/2026-10-05-connection-workspace-authority/subagent-density-after-163/README.md)18102已闭合/111842ms/16 Sol EOF/file once0，file growth仍UNMET、完整endranges只引用160。

- [164 document producer](artifacts/2026-10-05-connection-workspace-authority/source-document-production-investigation-164.md) / [165 census](artifacts/2026-10-05-connection-workspace-authority/document-source-owned-history-query-165/README.md)：7scopes/26Sessions/15URLPart/6filePart/0docPart，仅owned Part统计，document UI未验；[166闭合](artifacts/2026-10-05-connection-workspace-authority/source-url-plaintext-live-166/README.md)165307ms/17 Sol EOF/once0，窄collapsed辨识失败保留。
- [167 collapsed identity](artifacts/2026-10-05-connection-workspace-authority/source-url-collapsed-identity-investigation-167.md)：path+query·host在168宽380/窄280同站点collapsed区别限定合格，types/build0；[168准备](artifacts/2026-10-05-connection-workspace-authority/source-url-path-first-live-plan-168.md)/[说明](artifacts/2026-10-05-connection-workspace-authority/source-url-path-first-live-168/README.md)已限定验收/176879ms/16 Sol EOF/once0；generalRendering/doc/extremepath/samepath跨host/真实Sources3未知。

- [169多Source入口调查](artifacts/2026-10-05-connection-workspace-authority/source-multiple-production-investigation-169.md)无修复；[170 offscreen候选](artifacts/2026-10-05-connection-workspace-authority/offscreen-markdown-return-investigation-170.md)未实证；[171准备](artifacts/2026-10-05-connection-workspace-authority/source-multiple-search-live-171/README.md)runtime HELD。[173 DATA checker方案](artifacts/2026-10-05-connection-workspace-authority/source-search-result-checker-proposal-173.md)仅ignored checker/contract runner准入，真实场景未run；[174 history准备](artifacts/2026-10-05-connection-workspace-authority/offscreen-return-history-174/README.md)需bindings/deadline/cloneeligible守卫，HELD未adapter。

- [171闭合限定资格](artifacts/2026-10-05-connection-workspace-authority/source-multiple-search-live-171/README.md)：190087ms/24 Sol EOF/173原5argsonce0，真实4/3组/12URLParts非不同documents；[175 URLschema合同](artifacts/2026-10-05-connection-workspace-authority/source-url-validation-plan-175.md)/[证据说明](artifacts/2026-10-05-connection-workspace-authority/source-url-validation-175/README.md)8schema+1persist0，提交待Root；[176长Tooltip调查](artifacts/2026-10-05-connection-workspace-authority/source-long-tooltip-investigation-176.md)实际FAIL/HELD，child growth UNMET。

- [176 excerpt修复](artifacts/2026-10-05-connection-workspace-authority/source-long-tooltip-investigation-176.md) / [177实际人工资格](artifacts/2026-10-05-connection-workspace-authority/source-long-excerpt-live-177/README.md) / [178中断恢复](artifacts/2026-10-05-connection-workspace-authority/source-native-interruption-investigation-178.md)：3256chars/192px正文nativekeyboard+wheel、约70px身份Tooltip；Task180251ms/last-observed23SolEOF。原wholeclosure与173 oracle UNMET，生产orphan recovery1/1后pairclosed；后续单agent。

- [179单Chat深色](artifacts/2026-10-05-connection-workspace-authority/source-single-chat-live-179/README.md) / [180验收scope](artifacts/2026-10-05-connection-workspace-authority/source-qualification-surface-180/README.md) / [181实际after](artifacts/2026-10-05-connection-workspace-authority/source-single-chat-live-181/README.md)：179原launcher1保留；181真实2197chars/192px/nosnippetSource1/explicitbottomfollowtrue，6SolEOF/launcher0/nativewhole+pairclosed。单agent继续，genericRendering未验。

- [182 Side Chat真实错误](artifacts/2026-10-05-connection-workspace-authority/source-side-chat-live-182/README.md) / [183共享投影修复](artifacts/2026-10-05-connection-workspace-authority/side-chat-part-projection-plan-183.md) / [184限定after](artifacts/2026-10-05-connection-workspace-authority/source-side-chat-after-184/README.md) / [185短场景](artifacts/2026-10-05-connection-workspace-authority/side-chat-final-185/README.md)：复用display分类，真实history和Source回复合格；184原maximum1/offlineEnd保留，185actual0/6SolEOF/native+pairclosed；generalRendering仍未知。

- [186原观察](artifacts/2026-10-05-connection-workspace-authority/markdown-panel-return-186/README.md) / [187打开意图](artifacts/2026-10-05-connection-workspace-authority/side-chat-open-intent-plan-187.md) / [188真实重开](artifacts/2026-10-05-connection-workspace-authority/side-chat-open-after-188/README.md) / [189真实断连](artifacts/2026-10-05-connection-workspace-authority/side-chat-lookup-error-189/README.md)：普通打开保留同IDs/草稿，明确New新IDs；查询失败有同lookup重试。实际4/4/3SolEOF与launcher0/native+pairclosed；genericRendering未达成。

- [190 长 Markdown](artifacts/2026-10-05-connection-workspace-authority/markdown-live-return-190/README.md) / [191 结算竞态](artifacts/2026-10-05-connection-workspace-authority/settlement-arbitration-191/README.md) / [192 Sources](artifacts/2026-10-05-connection-workspace-authority/settlement-sources-192/README.md) / [193 最终运行器](artifacts/2026-10-05-connection-workspace-authority/settlement-final-193/README.md)：190原launcher1保留；192/193实际0与6/2SolEOF/native+pair闭合；单owner原因/固定预算DATA11，3889chars/192px摘要人工键盘阅读。genericRendering与offscreen reentry未达成。


- [194 真实 Rendering 复现](artifacts/2026-10-05-connection-workspace-authority/markdown-two-turn-194/README.md) / [195 根因调查](artifacts/2026-10-05-connection-workspace-authority/markdown-return-height-investigation-195.md)：两轮6019/9446chars，真实卸载/同ID返回；完成后Rendering截图、height14391→835和follow重启。实际launcher0/6SolEOF/native+pairclosed，UI失败未修，单agent继续。


- [196 正文重建/滚动修复](artifacts/2026-10-05-connection-workspace-authority/markdown-remount-repair-196/README.md) / [197 长场景](artifacts/2026-10-05-connection-workspace-authority/markdown-remount-197/README.md) / [198 Sources/Side Chat](artifacts/2026-10-05-connection-workspace-authority/markdown-side-sources-198/README.md) / [199 最终页面](artifacts/2026-10-05-connection-workspace-authority/markdown-final-199/README.md)：单renderer结果保留/输入归属修复，真实72/56块返回保持14992高度和阅读pause；197原1在cap保留，198/199实际0/8与2EOF/native+pairclosed。长回合整体0/原child Dock仍未达成。


- [200 最终长回合闭合](artifacts/2026-10-05-connection-workspace-authority/markdown-main-final-200/README.md)：同原输入真实5955/64与9903/70，完成后同ID返回/15047高度/followfalse；原20153=0/6SolEOF/native+pairclosed，补齐final长回合整体资格。197原1不改，原child Dock/更多矩阵继续。

- [201 子侧栏真实历史](artifacts/2026-10-05-connection-workspace-authority/child-history-readonly-census-201/README.md) / [202 当前合同事实](artifacts/2026-10-05-connection-workspace-authority/child-history-frontier-audit-202/README.md) / [203 启动前沿](artifacts/2026-10-05-connection-workspace-authority/child-history-startup-frontiers-203/README.md)：单 agent 只读原153全库，真实子树/Task与发布终态/控制输入和idle记忆；永久进程身份由操作系统确认死亡。未启动副本，子侧栏视觉与完整启动资格待满足。

- [204 原生运行器截止](artifacts/2026-10-05-connection-workspace-authority/native-history-deadline-204/README.md)：修复长驻Host没有实际截止控制，沿用唯一ProcessFacade/原生监督器；6项聚焦功能测试及真实截止/自然退出结算。普通Sol新Host与子侧栏视觉待验，单 agent继续。

- [205 完整真实历史](artifacts/2026-10-05-connection-workspace-authority/child-history-readiness-205/README.md) / [205 子侧栏视觉](artifacts/2026-10-05-connection-workspace-authority/child-sources-history-205/README.md) / [206 阅读位置根因](artifacts/2026-10-05-connection-workspace-authority/subagent-reading-position-plan-206.md)：真实90表逐行一致复制与正常serve/自然0，实际浅色/深色Sources和键盘身份复核；正文返回完整但阅读位置/follow丢失，继续修复。

- [多来源与摘要234](records/2026-10/2026-10-09-sources-multi-review-234.md)：真实4/3分组与长摘要改用正文排版；中文深色/键盘末段复核，嵌套阅读位置新失败保留。

- [代码搜索来源276](artifacts/2026-10-05-connection-workspace-authority/source-code-plan-276.md) / [证据](artifacts/2026-10-05-connection-workspace-authority/source-code-276/README.md) / [月记录](records/2026-10/2026-10-10-source-code-276.md)。

- [原Research Studio来源277](artifacts/2026-10-05-connection-workspace-authority/research-source-277/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/research-source-plan-277.md) / [月记录](records/2026-10/2026-10-10-research-source-277.md)。

- [Side来源/术语误动作278](artifacts/2026-10-05-connection-workspace-authority/side-source-live-278/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/side-source-live-plan-278.md) / [月记录](records/2026-10/2026-10-10-side-source-live-278.md)。

- [Side实时固定阅读279](artifacts/2026-10-05-connection-workspace-authority/side-reading-return-279/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/side-reading-return-plan-279.md) / [月记录](records/2026-10/2026-10-10-side-reading-return-279.md)。

- [来源章节定位280](artifacts/2026-10-05-connection-workspace-authority/source-fragment-280/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-fragment-plan-280.md) / [月记录](records/2026-10/2026-10-11-source-fragment-280.md)。

- [来源章节次行281](artifacts/2026-10-05-connection-workspace-authority/source-location-281/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-location-plan-281.md) / [月记录](records/2026-10/2026-10-11-source-location-281.md)。

- [来源提示焦点与点击穿透282](artifacts/2026-10-05-connection-workspace-authority/source-tooltip-282/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-tooltip-plan-282.md) / [月记录](records/2026-10/2026-10-11-source-tooltip-282.md)。

- [长来源列表阅读与收起351](artifacts/2026-10-05-connection-workspace-authority/source-collapse-351/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-collapse-plan-351.md) / [月记录](records/2026-10/2026-10-12-source-collapse-351.md)。

- [长子会话 Markdown 生命周期352](artifacts/2026-10-05-connection-workspace-authority/markdown-lifetime-352/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/markdown-lifetime-plan-352.md) / [月记录](records/2026-10/2026-10-12-markdown-lifetime-352.md)。

- [同目标子会话呈现保留353](artifacts/2026-10-05-connection-workspace-authority/child-view-retention-353/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/child-view-retention-plan-353.md) / [月记录](records/2026-10/2026-10-12-child-view-retention-353.md)。

- [历史错误的消息归属354](artifacts/2026-10-05-connection-workspace-authority/message-failure-354/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/message-failure-plan-354.md) / [月记录](records/2026-10/2026-10-12-message-failure-354.md)。

- [原失败任务恢复355](artifacts/2026-10-05-connection-workspace-authority/task-recovery-355/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/task-recovery-plan-355.md) / [月记录](records/2026-10/2026-10-12-task-recovery-355.md)。

- [主聊天与Side chat多来源356](artifacts/2026-10-05-connection-workspace-authority/source-surfaces-356/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-surfaces-plan-356.md) / [月记录](records/2026-10/2026-10-13-source-surfaces-356.md)。

- [来源窄侧栏阅读357](artifacts/2026-10-05-connection-workspace-authority/side-width-357/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/side-width-plan-357.md) / [月记录](records/2026-10/2026-10-13-side-width-357.md)。

- [文件来源视觉层级358](artifacts/2026-10-05-connection-workspace-authority/source-density-358/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-density-plan-358.md) / [月记录](records/2026-10/2026-10-13-source-density-358.md)。

- [来源复制边界359](artifacts/2026-10-05-connection-workspace-authority/clipboard-boundary-359/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/clipboard-boundary-plan-359.md)。

- [更新日志与页面国际化](records/2026-10/2026-10-13-release-notes-i18n.md) / [验证证据](artifacts/2026-10-13-release-notes-i18n/README.md)。

- [来源展开与收起360](artifacts/2026-10-05-connection-workspace-authority/source-toggle-360/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-toggle-plan-360.md)。

- [侧栏长正文与来源361](artifacts/2026-10-05-connection-workspace-authority/side-stream-361/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/side-stream-plan-361.md)。

- [Sources与持续输出362](artifacts/2026-10-05-connection-workspace-authority/source-stream-362/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-stream-plan-362.md)。

- [折叠历史与来源读点363](artifacts/2026-10-05-connection-workspace-authority/closed-history-363/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/closed-history-plan-363.md)。

- [文件来源匹配行预览364](artifacts/2026-10-05-connection-workspace-authority/source-preview-364/README.md) / [Recall](artifacts/2026-10-05-connection-workspace-authority/source-preview-plan-364.md)。

- [折叠历史与来源摘要365](records/2026-10/2026-10-13-source-excerpt-hidden-365.md)：真实长摘要读点与隔离复核，未证实新缺陷。

- [超长搜索行命中窗口366](records/2026-10/2026-10-13-source-match-window-366.md)：真实匹配位置、完整字符及一致安全片段。

- [文件来源精确列定位367](records/2026-10/2026-10-13-source-column-367.md)：统一列事实、长行打开与真实验收边界。

- [Unicode文件引用368](records/2026-10/2026-10-13-source-unicode-reference-368.md)：中文及组合字符代码引用的真实导航。

- [历史来源与短文件光标369](records/2026-10/2026-10-13-source-shortened-file-369.md)：实页复现并修复越界引用抢回输入光标。

- [文件行号锚点370](records/2026-10/2026-10-13-source-line-anchor-370.md)：正文单行/范围锚点统一打开，外部页面保留原地址。

- [来源文件保存换行371](records/2026-10/2026-10-13-source-line-endings-371.md)：保留原始及混合换行，真实保存、撤销与重载验收。

- [CR文件来源坐标372](records/2026-10/2026-10-13-source-cr-location-372.md)：修复CR、混合换行、BOM行列及跨行匹配来源。

- [正文冒号行范围引用373](records/2026-10/2026-10-13-source-colon-range-373.md)：Sources范围格式与正文解析的一致性。

- [正文文件链接原始路径](records/2026-10/2026-10-14-literal-reference-click.md)：已解析资源身份的点击传递与真实页面验收。

- [构建数据库边界](records/2026-10/2026-10-14-build-database-boundary.md)：完整Overlay构建链与用户运行数据隔离审计。

- [Sources与成员侧栏继续体验](records/2026-10/2026-10-15-source-member-review.md)：当前真实历史的来源与成员阅读。

- [取消激活原因传播](records/2026-10/2026-10-15-cancellation-activation-provenance.md)：原取消请求与Task-root围栏错误分类。

- [Unicode空白文件身份](records/2026-10/2026-10-15-unicode-workspace-path.md)：修复真实Task源树对合法文件名的误拒绝。

- [独立Prompt取消执行终态](records/2026-10/2026-10-15-orchestrator-cancellation-lifecycle.md)：原typed取消、执行事实一致性及待机回执保留。

- [Sources路径辨识](records/2026-10/2026-10-15-source-path-readability.md)：原文件身份、特殊空白与真实阅读体验。

- [当前会话刷新定位](records/2026-10/2026-10-15-workspace-refresh-location.md)：单一URL定位与真实会话恢复。

- [主流中成员连续性](records/2026-10/2026-10-15-member-parent-stream-continuity.md)：已有成员在主会话流中的真实阅读与生命周期。

- [工作区链接读取失败](records/2026-10/2026-10-19-workspace-location-read-failure.md)：资源读取错误与启动恢复。

- [Goal与默认首页](records/2026-10/2026-10-19-goal-home-discoverability.md)：使用路径及首页布局。

- [首页设置配置归属](records/2026-10/2026-10-19-home-settings-scope.md)：恢复后读取与真实设置。

- [权限配置可用性](records/2026-10/2026-10-19-permission-config-availability.md)：首页与设置的未加载状态和真实重读。

- [配置保存耗时](records/2026-10/2026-10-20-config-write-cost.md)：真实全链路阶段测量与优化。

- [共享目录准入成本](records/2026-10/2026-10-20-directory-admission-cost.md)：冷配置保存的队列与持有阶段。

- [Project 身份读取观察](records/2026-10/2026-10-20-project-identity-observation.md)：冷保存物理观察与真实阶段。

- [配置保存与首次能力初始化](records/2026-10/2026-10-20-physical-identity-scan.md)：共享锁序修复与真实保存验收。

- [活跃Sources正文连续性](records/2026-10/2026-10-22-active-source-rendering.md)：真实原成员流与owner调查。

- [Goal与侧边对话体验](records/2026-10/2026-10-22-goal-docked-experience.md)：首页dock与原侧边表单的真实交互。

- [启动页与模型目录刷新](records/2026-10/2026-10-22-startup-model-refresh.md)：首页布局、上游成本契约与真实刷新验收。
- [真实业务任务创建与成果交接](records/2026-12/2026-12-02-task-business-artifact-handoff.md)
- [MCP工具执行显示身份](records/2026-12/2026-12-02-mcp-tool-display-identity.md)
- [工具原始内容工具栏阅读](records/2026-12/2026-12-02-tool-payload-toolbar-reading.md)
- [MCP执行身份与正文读取](records/2026-12/2026-12-02-mcp-execution-identity.md)
- [产物引用轮次与错误契约](records/2026-12/2026-12-02-artifact-reference-context.md)
- [MCP工具执行错误呈现](records/2026-12/2026-12-02-mcp-error-presentation.md)
- [订单对账与Excel交付真实验收](records/2026-12/2026-12-02-order-workbook-handoff.md)
- [Work独立审阅技能加载修复](records/2026-12/2026-12-02-work-review-skill-access.md)
- [正式Word业务简报原生表格与分页调查](records/2026-12/2026-12-02-native-document-business-handoff.md)
- [DOCX预览多行说明段落流调查](records/2026-12/2026-12-02-office-document-paragraph-flow.md)
- [PDF查找、键盘导航与阅读位置调查](records/2026-12/2026-12-02-pdf-reader-search-navigation.md)
- [从PDF经营简报到可编辑异常订单工作簿](records/2026-12/2026-12-02-pdf-exception-workbook.md)
- [Word预览原生标题目录调查](records/2026-12/2026-12-02-document-preview-outline.md)
- [多页经营例会演示文稿真实交付调查](records/2026-12/2026-12-02-presentation-business-handoff.md)
- [演示跳页取消与展开工作区的 Escape 归属](records/2026-12/2026-12-02-presentation-jump-cancel.md)
- [演示概览页的真实内容显示](records/2026-12/2026-12-02-presentation-overview-images.md)
- [文字演示导出与宽表键盘阅读](records/2026-12/2026-12-02-presentation-text-handoff.md)
- [报价工作表公式与编辑导出](records/2026-12/2026-12-02-spreadsheet-quote-edit.md)
- [多组项目排期与时间线定位](records/2026-12/2026-12-02-timeline-group-navigation.md)
- [时间线时点文字的原生适配边界](records/2026-12/2026-12-02-timeline-point-label-bounds.md)
- [真实 CSV 对账代码任务验收](records/2026-12/2026-12-02-csv-reconciliation-code-task.md)
- [空队列工单仪表盘真实筛选与导出](records/2026-12/2026-12-02-dashboard-empty-category.md)
- [仪表盘原生适配宽度](records/2026-12/2026-12-03-dashboard-native-width.md)
- [图表键盘导出真实文件验收](records/2026-12/2026-12-03-chart-keyboard-export.md)
- [真实项目依赖调查与网络阅读](records/2026-12/2026-12-03-project-network-navigation.md)
- [网络图画布尺寸与自动适配意图](records/2026-12/2026-12-03-network-viewport-fitting.md)
- [CI分析笔记本与可编辑脚本真实交接](records/2026-12/2026-12-03-ci-notebook-handoff.md)
- [CI生成文件的历史修改审阅](records/2026-12/2026-12-03-ci-change-review.md)
- [跨180°观测站地图取景修复](records/2026-12/2026-12-03-map-antimeridian.md)
- [桌面页面健康探测超时调查](records/2026-12/2026-12-03-health-probe-observation.md)
- [地图站点属性与原生键盘查看](records/2026-12/2026-12-03-map-point-inspection.md)
- [真实入库校验与终端双向复核](records/2026-12/2026-12-03-receipt-terminal-search.md)
- [终端原生重排查找定位修复](records/2026-12/2026-12-03-terminal-search-lifecycle.md)
- [真实装配模型与加载相机修复](records/2026-12/2026-12-03-model-assembly-business.md)
- [原生模型播报区域名称本地化](records/2026-12/2026-12-03-model-announcement-region.md)
- [目录树节点属性的阅读与检索](records/2026-12/2026-12-03-tree-node-properties.md)
- [修复共享交付物工具栏布局回归](records/2026-12/2026-12-03-artifact-toolbar-layout.md)
- [JSON 交付快照错误隔离与阅读恢复](records/2026-12/2026-12-03-json-snapshot-recovery.md)
- [含 UTF-8 签名的 JSON 正式交付阅读](records/2026-12/2026-12-03-json-signature-reading.md)
- [快照报告固有宽度与局部滚动修复](records/2026-12/2026-12-03-snapshot-content-width.md)
- [ZIP 成员表格的阅读连续性](records/2026-12/2026-12-03-attachment-table-reading-intent.md)
- [正式任务 ZIP 资源接入共享成员阅读](records/2026-12/2026-12-03-task-zip-inspection.md)
- [工作产物 UTF-8 解码与预算错误修复](records/2026-12/2026-12-03-artifact-utf8-errors.md)
- [原件交付的编码保持与 Git 操作权限](records/2026-12/2026-12-03-encoded-text-delivery.md)
- [依赖流程图主题重绘的阅读连续性修复](records/2026-12/2026-12-03-diagram-dependency-handoff.md)
- [流程图发布与渲染上限统一](records/2026-12/2026-12-03-diagram-source-limit.md)
- [作品展开视图的原生点击焦点修复](records/2026-12/2026-12-03-candlestick-range-recovery.md)
- [时间序列发布的顺序契约与错误反馈](records/2026-12/2026-12-03-candlestick-time-order.md)
- [Diff 公共段查找命中的原生展开修复](records/2026-12/2026-12-03-diff-patch-handoff.md)
- [JSON 正式交付数值原文与精度阅读](records/2026-12/2026-12-03-json-number-reading.md)

- [正式 Markdown 交付中的快照相对图片](records/2026-12/2026-12-03-markdown-snapshot-images.md)

- [显式页面入口与启动项目读取作用域](records/2026-12/2026-12-03-startup-project-scope.md)

- [正式 Markdown 快照内文件导航](records/2026-12/2026-12-03-snapshot-document-links.md)

- [正式源码快照的位置引用与导航面板](records/2026-12/2026-12-03-snapshot-code-locations.md)

- [代码作品本地编辑与真实文件交付](records/2026-12/2026-12-03-code-edit-handoff.md)

- [可编辑表格公式、状态与导出调查](records/2026-12/2026-12-03-spreadsheet-edit-handoff.md)

- [订单明细表查找、排序、分页与导出](records/2026-12/2026-12-03-table-order-review.md)

- [源 CSV 附件精确读取、切换与导出](records/2026-12/2026-12-03-source-csv-reading-review.md)

- [笔记本同名媒体交接与导出调查](records/2026-12/2026-12-04-notebook-media-handoff.md)

- [会话全文搜索与来源定位](records/2026-12/2026-12-04-conversation-search-handoff.md)

- [真实提示音媒体与原件交接](records/2026-12/2026-12-04-audio-artifact-handoff.md)

- [库存对账 Task 执行与成果交接](records/2026-12/2026-12-04-inventory-task-delivery.md)

- [已完成 Task 的命名、归档与恢复](records/2026-12/2026-12-04-task-retention-handoff.md)

- [同名图片输入、视觉盘点与成果交接](records/2026-12/2026-12-04-same-name-image-input.md)

- [三维展示模型的制作、查看与原件交接](records/2026-12/2026-12-04-model3d-delivery.md)

- [外部几何GLB的导入与离线交接](records/2026-12/2026-12-04-glb-resource-boundary.md)

- [上传Word后的英文修订与完整交接](records/2026-12/2026-12-04-docx-english-revision.md)

- [地图路线与区域的原始属性查看](records/2026-12/2026-12-04-map-feature-inspection.md)

- [上传工作簿后的日期与数据保真调查](records/2026-12/2026-12-04-workbook-source-dates.md)

- [演示文稿切换对话后的阅读进度调查](records/2026-12/2026-12-04-presentation-reading-return.md)

- [阅读缓存更新次序与有界保留](records/2026-12/2026-12-04-cache-update-retention.md)

- [Work交付入口与任务成果面板调查](records/2026-12/2026-12-04-work-deliveries-entry.md)

- [表格排序呈现与分页反馈循环调查](records/2026-12/2026-12-04-table-pagination-feedback.md)

- [可编辑工作簿真实交接与导出调查](records/2026-12/2026-12-04-spreadsheet-cell-export.md)

- [工作簿独立系统剪贴板复验](records/2026-12/2026-12-04-workbook-system-copy.md)

- [可编辑工作簿布尔值导出调查](records/2026-12/2026-12-04-workbook-boolean-export.md)

- [时间线跨项目阅读连续性](records/2026-12/2026-12-04-timeline-reading-return.md)

- [时间线缩放与收起后的堆叠布局](records/2026-12/2026-12-04-timeline-resize-stack.md)

- [受限高度时间线的分组滚动](records/2026-12/2026-12-04-timeline-group-scroll.md)

- [重名依赖节点的实际检查](records/2026-12/2026-12-04-network-node-inspection.md)

- [树形交付物完整长名称的实际阅读](records/2026-12/2026-12-04-tree-long-content.md)

- [终端交付物的检索上下文](records/2026-12/2026-12-04-terminal-query-return.md)

- [关系图检索的项目返回](records/2026-12/2026-12-04-network-query-return.md)

- [区间图的数据范围恢复](records/2026-12/2026-12-04-candlestick-fit-content.md)

- [关系图多选与明确清除操作](records/2026-12/2026-12-04-network-selection-clear.md)

- [关系图节点与边的身份隔离](records/2026-12/2026-12-04-network-element-identity.md)

- [关系图连线详情](records/2026-12/2026-12-04-network-edge-inspection.md)

- [仪表盘极小数值的显示精度](records/2026-12/2026-12-04-dashboard-metric-precision.md)

- [关系图匹配节点的键盘阅读](records/2026-12/2026-12-04-network-search-navigation.md)

- [地图恢复全部数据范围](records/2026-12/2026-12-04-map-fit-content.md)

- [仪表盘原始筛选值的可辨识身份](records/2026-12/2026-12-04-dashboard-filter-identity.md)

- [代码对比的查找返回调查](records/2026-12/2026-12-04-diff-search-return.md)

- [代码原件的查找返回调查](records/2026-12/2026-12-04-code-search-return.md)

- [笔记本图像交接调查](records/2026-12/2026-12-04-notebook-image-handoff.md)

- [区间图切换工作后的阅读范围调查](records/2026-12/2026-12-04-candlestick-reading-return.md)

- [区间图日期表示范围调查](records/2026-12/2026-12-04-candlestick-time-range.md)

- [树状交付物键盘阅读调查](records/2026-12/2026-12-05-tree-keyboard-reading.md)

- [树查询展开范围调查](records/2026-12/2026-12-05-tree-query-expansion.md)

- [地图跨工作阅读视角调查](records/2026-12/2026-12-05-map-reading-return.md)

- [合成工单去重交接完整任务](records/2026-12/2026-12-05-ticket-handoff.md)

- [三维交付物跨工作阅读视角调查](records/2026-12/2026-12-05-model3d-reading-return.md)

- [同一工作两轮更正与交接](records/2026-12/2026-12-05-work-followup-handoff.md)

- [网络图跨工作探索状态调查](records/2026-12/2026-12-05-network-reading-return.md)

- [多附件账单对账与完整交接](records/2026-12/2026-12-05-attachment-invoice-handoff.md)

- [账单对话整包交接](records/2026-12/2026-12-05-invoice-conversation-bundle.md)

- [排班容量计算任务的真实交付](records/2026-12/2026-12-05-capacity-task-handoff.md)

- [成员会话末尾的搜索定位收敛](records/2026-12/2026-12-05-conversation-tail-landing.md)

- [会话文件修改的来源与归属](records/2026-12/2026-12-05-file-change-source-labels.md)

- [历史文件修改记录的完整性](records/2026-12/2026-12-05-conversation-change-history.md)

- [同一任务完成后的功能续改与交付](records/2026-12/2026-12-05-task-revision-handoff.md)

- [中文报告文件交付与预览](records/2026-12/2026-12-05-chinese-report-preview.md)

- [中文报告 ZIP 离线交接与成员阅读](records/2026-12/2026-12-05-chinese-archive-handoff.md)

- [英文归档数量文案](records/2026-12/2026-12-05-archive-count-labels.md)

- [项目保存版本到模型交付的交接](records/2026-12/2026-12-05-project-edit-handoff.md)

- [运行中追加要求的交付连续性](records/2026-12/2026-12-05-active-work-followup.md)

- [退款表格分析交付与原始修改阅读](records/2026-12/2026-12-05-refund-table-handoff.md)

- [原生长文档章节阅读与盘点交接](records/2026-12/2026-12-05-native-document-contents.md)

- [温度记录图表交付与原件导出](records/2026-12/2026-12-05-cold-chain-chart-handoff.md)

- [文件格式化后的真实工具回执](records/2026-12/2026-12-05-formatting-feedback.md)

- [文件修改摘要的具体原因](records/2026-12/2026-12-05-change-reason-summary.md)

- [修改摘要中的文件名可辨识度](records/2026-12/2026-12-05-summary-file-identity.md)

- [按需读取前的修改原因误判](records/2026-12/2026-12-05-deferred-change-reason.md)

- [科学计数原文本的排序范围损失](records/2026-12/2026-12-05-extreme-exponent-order.md)

- [树状图的 Unicode 搜索漏项](records/2026-12/2026-12-05-unicode-hierarchy-search.md)

- [网络图的 Unicode 搜索漏项](records/2026-12/2026-12-05-unicode-network-search.md)

- [混合分组时间线的独立事件](records/2026-12/2026-12-05-timeline-ungrouped-events.md)

- [地图空备注后的地点名称](records/2026-12/2026-12-05-map-blank-property-labels.md)

- [日期列中的数字占位](records/2026-12/2026-12-05-date-scalar-preservation.md)

- [长流程图切换工作后的阅读连续性](records/2026-12/2026-12-05-diagram-reading-return.md)

- [长代码审阅的选区、换行与返回位置](records/2026-12/2026-12-06-code-reading-return.md)

- [CSV 原文与表格切换的阅读连续性](records/2026-12/2026-12-06-source-code-table-return.md)

- [原文阅读区焦点与深色选区](records/2026-12/2026-12-06-source-workspace-reading.md)

- [真实多文件修改、执行与交付的一致性](records/2026-12/2026-12-06-work-multifile-delivery.md)

- [文件保存与模型更新后的草稿合并](records/2026-12/2026-12-06-file-save-merge.md)

- [文件自动更新后的阅读位置](records/2026-12/2026-12-06-file-refresh-reading.md)

- [定时工作到期执行与有限规则状态](records/2026-12/2026-12-06-scheduled-work-delivery.md)

- [暂停计划的多项目手动执行](records/2026-12/2026-12-06-paused-multiproject.md)

- [手动执行中的工作导航](records/2026-12/2026-12-06-manual-work-navigation.md)

- [运行中返回计划页的原请求生命周期](records/2026-12/2026-12-06-manual-run-return.md)

- [单项目 CSV 成本工具的真实任务交付](records/2026-12/2026-12-06-task-cost-handoff.md)

- [交互式库存流水的交付、分页与导出](records/2026-12/2026-12-06-work-table-delivery.md)

- [可编辑中文盘点交接单与完整同源预览](records/2026-12/2026-12-06-work-docx-handoff.md)

- [交付 PDF 返回阅读的页码、缩放与旋转](records/2026-12/2026-12-06-pdf-reading-return.md)

- [真实 Excel 盘点汇总、原生公式与同源预览](records/2026-12/2026-12-06-work-xlsx-delivery.md)

- [真实四页演示文稿、原生图表与演讲者备注交付](records/2026-12/2026-12-06-work-pptx-delivery.md)

- [演示文稿概览调整面板后的空白调查](records/2026-12/2026-12-06-presentation-overview-resize.md)

- [真实合成音频制作、原生播放与原件交接调查](records/2026-12/2026-12-06-work-audio-delivery.md)

- [真实横竖视频制作、原生播放与原件交接调查](records/2026-12/2026-12-06-work-video-delivery.md)

- [真实三维命名动画制作与交互交接调查](records/2026-12/2026-12-06-work-animated-model.md)

- [交互图表切换工作后的阅读连续性调查](records/2026-12/2026-12-06-chart-reading-return.md)

- [原生PNG生成与浏览器下载边界调查](records/2026-12/2026-12-06-png-export-boundary.md)

- [图表图片文件名与实际展开交接调查](records/2026-12/2026-12-06-chart-image-filenames.md)

- [电子表格可见撤销重做与真实装箱任务](records/2026-12/2026-12-06-spreadsheet-error-recovery.md)

- [通用工作中止后的自然续聊与分析交付](records/2026-12/2026-12-06-work-stop-resume-analysis.md)

- [工作表栏图标的本地化可访问名称](records/2026-12/2026-12-06-sheetbar-accessibility.md)

- [原生表格缩放的键盘与可访问数值](records/2026-12/2026-12-06-spreadsheet-zoom-keyboard.md)

- [原生缩放拖动监听生命周期](records/2026-12/2026-12-06-slider-pointer-lifecycle.md)

- [两日活动排期真实任务验收](records/2026-12/2026-12-06-event-schedule-audit.md)

- [作者标签与真实路径的导出文件名](records/2026-12/2026-12-06-authored-label-filenames.md)

- [合成模块依赖影响的真实任务调查](records/2026-12/2026-12-06-dependency-impact.md)

- [网络图所选对象的居中阅读](records/2026-12/2026-12-06-network-selection-center.md)

- [合成账目 SQL 真实交付与 Notebook 单元阅读](records/2026-12/2026-12-07-ledger-notebook-reading.md)

- [Notebook 原生整本滚动的阅读返回](records/2026-12/2026-12-07-notebook-body-reading.md)

- [合成库存真实验收与正负柱数值标签指导](records/2026-12/2026-12-07-inventory-reconciliation.md)

- [Markdown 复杂文件身份与章节交接](records/2026-12/2026-12-07-markdown-file-handoff.md)

- [项目首页 Table 控件修复与 ZIP 重名原件交接](records/2026-12/2026-12-07-zip-occurrence-handoff.md)

- [双栏 Diff 阅读返回与成对展开修复](records/2026-12/2026-12-07-diff-reading-return.md)

- [2026-12-07 长 Diff 换行与原生对齐修复](records/2026-12/2026-12-07-diff-wrapped-alignment.md)

- [2026-12-07 原生代码字体一致性修复](records/2026-12/2026-12-07-code-font-consistency.md)

- [2026-12-07 Provider 响应前错误事实保留](records/2026-12/2026-12-07-fetch-failure-facts.md)

- [2026-12-07 原生跳行面板语言与输入调查](records/2026-12/2026-12-07-native-line-prompt-locale.md)

- [2026-12-07 原生跳行重复入口一致性调查](records/2026-12/2026-12-07-native-line-prompt-reentry.md)

- [2026-12-07 终端阅读裁切与无障碍语言](records/2026-12/2026-12-07-terminal-accessibility-locale.md)

- [2026-12-07 同名文件阅读身份与草稿保护](records/2026-12/2026-12-07-same-name-file-workflow.md)

- [2026-12-07 批量移动后的搜索焦点续接](records/2026-12/2026-12-07-file-delivery-transfer.md)

- [历史比较实时更新与重连读取](records/2026-12/2026-12-07-live-snapshot-comparisons.md)

- [审阅默认记录与用户选择归属](records/2026-12/2026-12-07-review-selection-origin.md)

- [搜索结果的键盘导航与真实来源定位](records/2026-12/2026-12-07-search-result-navigation.md)

- [共享翻页键的边界目标与真实键值](records/2026-12/2026-12-07-keyboard-page-boundaries.md)

- [同内容异名上传附件的离线交付](records/2026-12/2026-12-07-attachment-name-bundle.md)

- [图片媒体声明与可视对话导出一致性](records/2026-12/2026-12-07-image-export-media.md)

- [树形档案跨字段多关键词搜索](records/2026-12/2026-12-07-tree-multi-term-search.md)

- [关系图按原节点属性查找](records/2026-12/2026-12-07-network-node-field-search.md)

- [关系图关系标签阅读](records/2026-12/2026-12-07-network-edge-label-reading.md)

- [时间线原始条目与分组身份](records/2026-12/2026-12-07-timeline-original-identities.md)

- [终端长日志阅读返回与真实装箱核验](records/2026-12/2026-12-07-terminal-reading-return.md)

- [真实收款对账与用量账本阅读调查](records/2026-12/2026-12-07-usage-real-ledger.md)

- [媒体作品跨项目返回与真实仓库提示音](records/2026-12/2026-12-07-media-reading-return.md)

- [视频作品跨项目返回与真实巡检分镜](records/2026-12/2026-12-08-video-reading-return.md)

- [PDF查找意图跨项目返回与真实复核文档](records/2026-12/2026-12-08-pdf-find-return.md)

- [单个Task库存流水真实交付与任务体验](records/2026-12/2026-12-08-task-stock-delivery.md)

- [真实Work停止后继续与调拨审计](records/2026-12/2026-12-08-work-stop-resume.md)

- [运行中追加消息与包裹清单双份交付](records/2026-12/2026-12-08-work-live-append.md)

- [排队输入的可见反馈与接纳后消退](records/2026-12/2026-12-08-work-queued-feedback.md)

- [关闭冲突决策中的草稿副本](records/2026-12/2026-12-08-work-review-navigation.md)

- [跨项目文件归属与编辑器完整路径复制](records/2026-12/2026-12-08-work-project-file-admission.md)

- [真实交互提问、选项值和任务续写](records/2026-12/2026-12-08-work-question-roundtrip.md)

- [提问回答历史保留原文换行](records/2026-12/2026-12-08-question-answer-linebreaks.md)

- [自定义回答保留首尾空白](records/2026-12/2026-12-08-question-custom-whitespace.md)

- [当前改版的紧凑来源身份与真实交付](records/2026-12/2026-12-08-compact-source-identity.md)

- [允许一次授权的真实交付与历史](records/2026-12/2026-12-08-permission-once-delivery.md)

- [批准后历史记录的原操作与执行结果](records/2026-12/2026-12-08-permission-history-operations.md)

- [侧边对话上下文、问答与引用闭环](records/2026-12/2026-12-08-side-chat-roundtrip.md)

- [Task交接文件、问答与逐次授权](records/2026-12/2026-12-08-task-question-delivery.md)

- [最新极简桌面工作台旗舰案例制作与官网文档更新方案](records/2026-12/2026-12-08-showcase-cases-and-website-update.md)

- [长程多专家科研工程旗舰案例（v1→v2 终态重开）实跑与官网升级方案](records/2026-12/2026-12-08-long-horizon-research-mission-case.md)

- [授权记录计数与断线体验复核](records/2026-12/2026-12-08-permission-operation-retry.md)

- [授权记录断线状态说明](records/2026-12/2026-12-08-permission-records-disconnected.md)

- [报名文件交付、预览与下载往返](records/2026-12/2026-12-08-file-delivery-roundtrip.md)

- [活动安排重命名与修改审阅往返](records/2026-12/2026-12-08-review-rename-roundtrip.md)

- [2026-12-08 文件批量替换的可见结果反馈](records/2026-12/2026-12-08-replacement-feedback.md)

- [库存核对与多文件交接](records/2026-12/2026-12-08-inventory-handoff.md)

- [附件命名下载链接直达交付](records/2026-12/2026-12-08-attachment-download-intent.md)

- [同名库存附件输入到比较交付](records/2026-12/2026-12-08-stock-upload-comparison.md)

- [同名附件预览编号：Browser Use 复验证据](artifacts/2026-12-08-stock-upload-comparison.zip)

- [同名 PDF 上传、跨页读取与原件交付](records/2026-12/2026-12-08-same-name-pdf-review.md)

- [同名项目中的任务草稿创建与编辑](records/2026-12/2026-12-08-mission-draft-project-review.md)

- [项目记忆笔记与只读操作权限](records/2026-12/2026-12-08-memory-note-refresh-review.md)

- [定时能力查询的权限与事实读取](records/2026-12/2026-12-08-schedule-query-permission-review.md)

- [自动化触发的创建与开始时间](records/2026-12/2026-12-08-automation-fire-time-review.md)

- [定时日历表单的实际创建与编辑](records/2026-12/2026-12-08-scheduled-calendar-form-review.md)

- [定时工具摘要的当前语言与真实结果身份](records/2026-12/2026-12-08-scheduled-tool-summary-review.md)

- [共享表格的内容列宽与完整阅读](records/2026-12/2026-12-09-table-column-reading.md)

- [共享表格的具名阅读焦点](records/2026-12/2026-12-10-table-keyboard-reading.md)

- [Task 应收交付与原文件路径显示](records/2026-12/2026-12-10-task-receivable-review.md)

- [工具结果压缩：DeepSeek Harness 调查与方案纠正](records/2026-12/2026-12-10-tool-result-trimming.md)

- [压力触发的工具历史压缩与原始事实保留](records/2026-12/2026-12-10-context-tool-result-compression.md)

- [精确能力引用与空搜索词输入合同](records/2026-12/2026-12-10-capability-empty-query.md)

- [能力查找结果的可读摘要与完整披露](records/2026-12/2026-12-10-capability-result-reading.md)

- [run_script 原件完整性与真实子进程终态](records/2026-12/2026-12-10-run-script-result-integrity.md)

- [run_script 调用契约调查与偏离方案撤回记录](records/2026-12/2026-12-11-run-script-call-contract.md)

- [工具历史压缩量的真实披露](records/2026-12/2026-12-11-tool-context-pruning-disclosure.md)

- [工具历史压缩后的原始复制保真调查](records/2026-12/2026-12-11-tool-original-copy-fidelity.md)

- [历史对话检索接手、查询脱敏与真实验收](records/2026-12/2026-12-11-conversation-history-search-memory.md)

- [压缩拒绝的语义、本地化和原始诊断](records/2026-12/2026-12-11-compaction-rejection-display.md)

- [原生展开续轮复核与误判更正](records/2026-12/2026-12-11-native-disclosure-continuation.md)

- [历史检索响应预算覆盖元数据](records/2026-12/2026-12-11-history-metadata-budget.md)

- [停止收尾期间新输入的队列交接](records/2026-12/2026-12-11-stop-queue-handoff.md)

- [排队正文多行编辑的原文保留](records/2026-12/2026-12-11-queue-multiline-edit.md)

- [消息展开层级偏移与共享几何来源](records/2026-12/2026-12-11-disclosure-spacing.md)

- [run_script 同步计算响应性与取消修复](records/2026-12/2026-12-11-review-script-bridge.md)

- [审阅入口与摘要展开计数](records/2026-12/2026-12-11-review-disclosure-counts.md)

- [工具诊断复制与同会话恢复](records/2026-12/2026-12-11-tool-failure-review.md)

- [对话导出的工具诊断交接](records/2026-12/2026-12-11-conversation-error-export.md)

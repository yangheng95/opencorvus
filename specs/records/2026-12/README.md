# 2026-12 Records

- [OpenCorvus 0.3.19 正式版发布方案与验收](2026-12-31-release-0.3.19.md)
- [Harness Slices DE & DF Astra 实机审计与源码优化方案（Round 36 · 主工作目录：DF-01 在 `question/publication.ts` 新增 `askedOwnerDirectory` 并在 `question/index.ts` `decide` 跨同项目受管工作树自动路由至所属实例，根治父项目任务页回复/跳过子智能体待答问题 404；DE-01 在 `@opencorvus-ai/util/unicode-search` 新增 `unicodeNormalizedCaseFold` 统一全局个人偏好与 QuickNote 的 NFC 规范化检索；DE-02 在 `server/routes/rsi.ts` 八处只读路由声明 `x-opencorvus-directory` OpenAPI 请求头并统一字段级 400 冲突诊断且同步干净 `HEAD` OpenAPI/JS SDK；DE-03 为 `Instance` 新增 `ProjectAdmissionClosedError` 与 `tryProvide`/`tryProvideProjectIdentity` 使 `continuous-goal/controller.ts` 与 `engine/host-recovery.ts` 优雅跳过删除中项目消除 20 条重复调度错误；DF-03 在 `transport-protocol/tool-results.ts` 与 `tool.failure.ts` 将中途引导抢占 `ToolWavePreemptedError` 归类为 `skipped` 并提供双语文案消除误计失败；DF-07 在 `skill/manager.ts` 与 `skill-market/presentation.ts` 将重复导入技能改为结构化 `SkillImportError(duplicate_identity)` 并指明真实已存在 `SKILL.md` 来源；以及 DF-02 修复 `Dialog.tsx`/`QuickOpenDialog.tsx` 快速关闭抢回工作区搜索焦点落入聊天框、DF-04 预捕获终端分屏焦点状态并在关闭确认后保持焦点留在存活窗格、DF-05 扩展 `conversation-find-scope.ts` 与 `App.chat-title.tsx` 避免隐藏对话劫持全宽文档 `Ctrl+F` 并转发至可见右栏查找、DF-06 解析 `ProviderInUseByAutomationError` 展示阻塞定时任务与“前往定时任务”跳转钮并恢复焦点、DF-08 在 `expert-squad-description.ts` 与 `ConfigurationEditor.tsx` 本地化内置 `frontend-innovate` 配置字段并移除 `Benchmark-scoped` 内部措辞，含可见有头 Chrome 人工高分辨率视觉复核）](2026-12-31-harness-slices-de-df-astra-audit-and-optimization.md)
- [Harness Slices DC & DD Astra 实机审计与源码优化方案（Round 35 · 主工作目录：DC-01 在 `mcp/inventory.ts` 新增 `tool_and_prompt` 连接校验并在 `connection-factory.ts`/`resources-prompts.ts`/`notifications.ts` 与 `catalog-mcp-publications.ts` 同步淘汰 prompt 名称冲突连接并透出碰撞诊断；DC-02 为 `POST /session/{sessionID}/summarize` 声明 403 `DeclarativeHookBlockedError` 并完成干净 `HEAD` OpenAPI 3.1.1/JS SDK/双语 API 文档同步；DC-03 导出 `BinaryTextFileError` 并在 `tool/write.ts` 将二进制守卫前置到 `FileTime.assert` 之前避免“先 Read”死循环；以及 DD-01 将 SVG 图片经 `<img>` 与 `<canvas>` 光栅化为 PNG 修复灯箱复制失败、DD-02 抽离 `.image-preview-dialog__viewport` 使缩放灯箱复制反馈锚定标题栏下方永不裁切、DD-03 保留 `disabled_providers` 自定义服务商管理行并在项目级启用时显式覆写 `disabled_providers: []`、DD-04 新增 `spreadsheetCellValueState` 与 `document.result_unavailable` 在无缓存公式栏和对话引用中展示 `Result unavailable`/`结果不可用`、DD-05 在 `session-title.ts` 与 `rsi-presentation.ts` 全量本地化中文自进化已完成轮次 `侧聊 ·` 与 `（分支 #N）`，含 9 张可见有头 Chrome 人工高分辨率视觉复核）](2026-12-31-harness-slices-dc-dd-astra-audit-and-optimization.md)
- [Harness Slices DA & DB Astra 实机审计与源码优化方案（Round 34 · 主工作目录：DA-01 在 `storage/attachment-retention.ts` 同事务重放 `session_inbox_event`/`session_inbox_item` 活跃队列并为 `POST /:sessionID/inbox` 包裹 `withAttachmentAdmissions` 消除待准入附件被删导致重启卡队列；DA-02 在 `mission/projection.ts` 新增 `missionSessionInterruptible` 统一 Mission 状态与工作账本对重启恢复待答 `Question`/`Permission` 的 `running` 与 `interruptible: true` 信号；DA-03 移除私有 `x-opencorvus-compaction-request` 头，统一 `POST /:sessionID/summarize` 接入共享幂等请求身份头/体并在 `POST /:sessionID/abort` 增设 `expectedCompactionRequestID` 与干净 `HEAD` OpenAPI/JS SDK/双语 API 文档/ACP 同步；DA-04/DA-05/DA-06 注册本地与 `--attach` 只读 `project list` 与 `squad list` 命令、统一 `--json`/`--format json` 开关并全量本地化 `debug` 与 `--strict-command` 中文帮助；DB-01/DB-02 前后端全链路仅对 `billing.status === "priced"` 累加费用并在轮次用量弹层统一展示 `Unknown pricing`/`Unpriced tokens` 双语标签；DB-03 在 `App.tsx` 保持归档/恢复唯一稳定 `#solidChatComposer` 节点修复恢复后 `ResizeObserver` 退避失效；DB-04/DB-05 修复 `SelectControl` 选项行叠压并引入 `requestExcerpt` 与双行前置 `#<suffix>` 消歧；DB-06 在 `packages/util/src/dispatch-objective.ts` 确立唯一 `CANONICAL_DISPATCH_OBJECTIVE_HEADINGS` 单源消除后端 360 字预览截断与 `explore` 模板标题泄露；DB-07 抽离 `composerMountAvailableHeight` 扣除底部浏览器通知托盘内边距避免 150% 缩放长草稿裁切发送钮，含 11 张可见有头 Chrome 高分辨率视觉复核并实机复验并发修复 `DB-08`）](2026-12-30-harness-slices-da-db-astra-audit-and-optimization.md)
- [Harness Slices CY & CZ Astra 实机审计与源码优化方案（Round 33 · 主工作目录：CY-01 新增 `projectRouteRequiresRegisteredProject` 与 `Instance.provide({ requireRegistered })`，在未注册目录上对 `/mcp/connect`、`/mcp/disconnect` 与 `/mcp/auth*` 前置返回 `404 NotFoundError` 消除连接成功即随临时实例销毁并避免复活已删项目；CY-02 与 CY-05 统一直连 MCP 工具结果物化 `title: key` 并在 ACP `projectTool` 中复用 `toolExecutionStatus(part.state, part.tool)` 与 `part.state.title || part.tool`，修正实时推送与 `session/load` 回放中 `is_error: true` 误报 `completed` 及标题清空问题；CY-03 统一 `requiredRequestIdentityOperationMetadata` 与 `requireIdempotentRequestID` 覆盖 `/continuous-goal/{kind}/{ownerID}` 与 `/session/provision`，并在 SDK 生成器中新增 `requireFlatSdkRequestIdentityFromOpenApi` 编译期强约束请求身份联合类型并同步 OpenAPI/SDK/双语文档；CY-04 在 `rsi/contracts/mutations.ts` 集中 `validateExactRsiBudgetUsd` 单源校验，精确区分负值、超上限与微美元精度诊断；以及 CZ-01 持久化右侧停靠栏浏览器模式（`embed`/`isolated`/`real`）并延迟隐藏 live 标签初始化导航消除项目恢复误启后台无头 Chromium、CZ-02 修复连接状态横幅与设置页返回按钮及滚动内容的遮挡和居中权重、CZ-03 在 `ArchivePanel` 监听后端恢复在线状态自动重试读取失败且不重放变更操作、CZ-04 与 CZ-05 为 Reveal.js 幻灯片跳转框补齐不透明主题外观与 `Enter`/`Escape` 退场焦点回归、CZ-06 为收件箱「已归档」空态提供独立中英文文案，含 14 张可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cy-cz-astra-audit-and-optimization.md)
- [桌面端连续实测与缺陷回归（Chat 与 Mission）](2026-12-31-goal-desktop-journeys.md)

- [Harness Slices CW & CX Astra 实机审计与源码优化方案（Round 32 · 主工作目录：CW-01 为 `ActiveInstanceInput` 增设 `ifProjectClosing: "decline"` 并于 `project/delete.ts` 与 `task-api/cancellation.ts` 在 `assertSessionPromptSubtreeFinished` 前后统一以 `projectDeletionAdmission` 结算待答 `Question` 与 `PermissionAuthority`，消除删除项目 5 秒挂起与 HTTP 409 及后台心跳误报；CW-02 在 `session/snapshot-transfer.ts` 确立唯一 `assertTransferableSnapshotMessages` 规则与 `SessionSnapshotIncompleteToolError`，在 JSON 导出与 `Session.importSnapshot` 同步拦截未结本地 `pending`/`running` 工具调用并保留显式 `copySources` 派生历史；CW-03 在 `memory/search-text.ts` 集中 `classifyMemorySearchQuery` 与 `memoryLiteralExcerpt`，恢复项目记忆 Rollout 检索对 Emoji/符号查询的 NFC 项目隔离字面匹配；CW-04 统一 `cliOutputCapabilities` 与 `resolveTextOrJsonOutputFormat`，为 `models` 与 `stats` 补齐 `--json`/`--format json` 机器可读输出与结构化 `CliInputError` 错误信封；以及 CX-01 终端按窗格单源发布 `paneDisplayTitle` 修复分屏关闭确认误报主窗格名称、CX-02 将聊天顶栏窄容器策略收敛至缩放感知 `34em` 断点并在 Evolution 旁隐藏冗余 Fork 钮与紧凑化运行状态胶囊消除 150%/160% 缩放标题与状态裁切、CX-03 移除 `DiffView` 捕获阶段 `Escape` 劫持恢复版本阅读器内查找分层退场与聚焦回退、CX-04 定时任务暂停/恢复改用后台刷新并保活 `detailStatusButton` 焦点、CX-05 统一本地与市场技能安装结果通知并改用响应式 `details` 回调实现语言切换实时重译、CX-06 为产物空间画廊卡片与列表行补齐外围完整 `--oc-control-focus-shadow` 焦点环，含 15 张可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cw-cx-astra-audit-and-optimization.md)
- [Round 9 / 10 · Astra 实机深度审计（重载恢复/断连重连、并发切换、特殊路径/非 Git 与畸形输入容错）与根因修复方案](2026-12-30-round09-astra-resilience-edgepaths-fixes.md)
- [Round 8 / 10 · Astra 实机深度审计（多项目隔离/删除、受管 Worktree 脏态与清理、命令面板、快速打开、焦点与 Esc 分层）与根因修复方案](2026-12-30-round08-astra-multiproject-worktree-palette-fixes.md)
- [Round 7 / 10 · Astra 实机深度审计（完整设置中心：模型服务商、MCP 连接、消息通道、弹窗底栏、侧边导航与用量对账）与根因修复方案](2026-12-30-round07-astra-settings-hub-fixes.md)
- [Round 6 / 10 · Astra 实机深度审计（专家团市场/配置、技能库、自进化 RSI 与个人/项目记忆）与根因修复方案](2026-12-30-round06-astra-squads-skills-rsi-memory-fixes.md)
- [Round 5 / 10 · Astra 实机深度审计（产物空间、收件箱、定时任务与持续目标 HUD）与根因修复方案](2026-12-30-round05-astra-space-mailbox-automations-goals-fixes.md)
- [Round 4 / 10 · Astra 实机深度审计（内置终端/分屏、右侧栏浏览器预览与富交互产物/Mermaid/Vega 图表）与根因修复方案](2026-12-30-round04-astra-terminal-browser-artifacts-fixes.md)
- [Round 3 / 10 · Astra 实机深度审计（右栏 Review / Git Diff、文件树、编辑器/Markdown 预览、工作区搜索与 Side Chat）与根因修复方案](2026-12-30-round03-astra-review-files-search-sidechat-fixes.md)
- [Round 2 / 10 · Astra 实机深度审计（多子任务 Mission、Operator Steer、看板/子智能体与简体中文 150% 缩放）与根因修复方案](2026-12-30-round02-astra-mission-tasks-zh-fixes.md)
- [Round 1 / 10 · Astra 实机深度审计（Chat 生命周期、Composer 弹层、Live Ask 权限与 150% 缩放）与根因修复方案](2026-12-30-round01-astra-chat-lifecycle-composer-fixes.md)
- [四路并行 Astra 真实大模型端到端 GUI 验收与实测缺陷根因修复方案](2026-12-30-four-astra-gui-e2e-audit-and-fixes.md)
- [对齐 Codex 的右侧栏浏览器（Side Browser）联动、默认无头隔离启动与对话会话复用方案](2026-12-30-codex-aligned-side-browser-and-headless-default.md)
- [Harness Slices CS & CT Astra 实机审计与源码优化方案（Round 30 · 主工作目录：CS-01 为 `tool_call: false` 纯文本模型在 `surface-resolver.ts` 发布完整空 routine 投影修复 Chat/Task/Mission 全链路 500 与重试风暴；CS-02 抽离共享 `settleOwnerlessCancelledSessions` 统一三处无主会话取消/归档入口并将取消态工具失败与中断恢复对齐 `MessageAbortedError` 消除冷重启后 `question` 工具永久滞留 `running`；CS-03 在 `opencorvus import --new-id` 与 `Session.importSnapshot` 补齐已完成工具 `artifactID`、嵌套 `attachments[]` 与 `capability_search` 揭示回执重绑定及局部归属校验；CS-04 新增 `StructuredOutputUnsupportedModelError` 在消息持久化前以 OpenAPI 已声明 HTTP 400 拒绝 `tool_call: false` 的 `json_schema` 请求并同步干净 `HEAD` OpenAPI/JS SDK/双语 API 文档；以及 CT-01 拆分最终单条状态栏与早期已结算轮次悬停/聚焦恢复的 Copy/Branch/Rewind 轻量操作条、CT-02 修复 `.msg-artifact-file__pdf-preview > .pdf-reading-layout` `flex: 1 1 auto` 解决内联/右栏/产物空间 Word 与 Excel 预览 0px 塌缩、CT-03 为终端命令捕获引入 `commandIdentified` 边界置信度在 ConPTY 重排失真时切换通用关闭确认文案、CT-04 为安全覆盖项重置加入作用域摘要确认弹窗与 `aria-disabled` 防焦点丢失、CT-05 统一本地化 7 类规范操作者停止/归档原因消除中文多步任务英文残留、CT-06 将图片预览复制反馈胶囊迁入 `.image-preview-dialog__body` 消除 150% 缩放遮挡尺寸栏、CT-07 为多交互产物标签补全渲染器专属图标与共享前缀消歧、CT-08 在归档对话收起重复禁用输入框保留顶部唯一只读横幅与紧凑状态胶囊，含可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cs-ct-astra-audit-and-optimization.md)
- [Harness Slices CU & CV Astra 实机审计与源码优化方案（Round 31 · 主工作目录：CU-01 修复 `continuous-goal/store.ts` 对 Task 根会话移交 Orchestrator 的最终轮次及 Mission 进程崩溃恢复链的持续目标用量归因并守住超预算人工消息隔离边界；CU-02 统一 `engine/mailbox.ts` 单条、全标已读与批量删除的 `GlobalBus` `mailbox.acknowledged` 帧为严格 `MailboxAcknowledgementPayload` 契约；CU-03 修正 `ProviderInUseByAutomationError` 对已暂停/混合状态定时自动化的文案并移除无效暂停建议；CU-04 为 `hooks/execution.ts` 与 `DeclarativeHookBlockedError` 引入独立 `causeClass: "http"` 与脱敏 `httpStatus` 并同步压缩控制重建；以及 CV-01 修正 Web 宿主自源预览卡片与隔离模式引导栏并提供内联“在新标签页打开”按钮、CV-02 抽离 `shouldHandleConversationFindShortcut` 阻止右侧栏表格/演示文稿内 `Ctrl+F` 劫持对话搜索、CV-03 取消右侧栏电子表格 CSV 公式损失提示单行截断实现中英文完整换行、CV-04 扩展 `Dialog` `onKeyDown` 与 `TextDiffView` `onRegisterFind` 使“与磁盘对比”弹窗从初始焦点即可直接响应 `Ctrl+F`、CV-05 为终端产物外包带内边距圆角 `.msg-artifact-terminal__frame` 消除 150% 缩放首字符裁切、CV-06 本地化 9 类规范流式重试原因消除中文状态行英文诊断混排、CV-07 抽离 `work-item-copy.ts` 为归档任务提供独立“任务/恢复任务”横幅与输入框文案，含 11 张可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cu-cv-astra-audit-and-optimization.md)
- [OpenCorvus 0.3.18 正式版发布](2026-12-30-release-0.3.18.md)
- [GitHub Issues #64 与 #63 解决记录与方案](2026-12-30-github-issues-63-64-resolution.md)
- [Mission 子任务 500 修复、隐藏 Delegated Message / Control Context 与任务完成态状态栏收敛方案](2026-12-30-mission-subtask-500-and-transcript-chrome-cleanup.md)
- [创建新 Chat 多秒卡顿根因分析与全链路延迟优化方案](2026-12-30-new-chat-creation-latency-optimization.md)
- [项目删除时缺失且未记账受管工作树与 Workspace 子项收敛修复方案](2026-12-30-project-delete-missing-managed-worktree-settlement.md)
- [OpenCorvus 0.3.17 正式版发布](2026-12-30-release-0.3.17.md)
- [Harness Slices CQ & CR Astra 实机审计与源码优化方案（Round 29 · 主工作目录：CQ-01 补齐 `opencorvus import --new-id` 对 `copySources[].partID`、`AssistantDiagnostics`、用户 `extra` 守卫引用、压缩检查点附件定位器与 MCP 应用元数据的完整重绑定，并在 `Session.importSnapshot` 入口校验局部 `partID` 归属；CQ-02 修正已删除会话导入围栏双语错误文案以准确指引 `--new-id` 与 rollout 迁移；CQ-03 为内嵌 TypeScript 语言服务补全无 `tsconfig` 跨文件 `references` 与 `getNavigationTree` `document_symbols` 实现，达成 `code_intel` 六动作完整对齐；以及 CR-01 修复个人记忆偏好未保存离开弹窗缺失 `cancel: true` 与真值误判导致按 `Escape` 丢草稿的焦点缺陷、CR-02 修复 150% 缩放 Git 历史提交差异容器 `overflow: hidden` 裁切全部变更行的问题、CR-03 修复从设置归档打开跨项目对话时回退焦点残留于另一项目并确保焦点落到 `#archivedWorkNotice`、CR-04 为展开表格接入 Univer `IContextMenuService` 捕获阶段 `Escape` 优先收起右键菜单并同步清理悬浮层、CR-05 为持续目标进度胶囊接入 `tc()` 单复数格式化，含 12 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cq-cr-astra-audit-and-optimization.md)
- [Harness Slices CO & CP Astra 实机审计与源码优化方案（Round 28 · 主工作目录：CO-01/CP-01 为 `isTargetWritable`/`assertEditableTarget` 增加 `allowMissing` 语义恢复 `write`/`edit`/`apply_patch` 新建文件且保留只读与受管附件守卫；CO-02 在执行工具面、结构化输出预算与 `LLM.stream` 全链路按 `capabilities.toolcall` 门控工具声明与 `toolChoice`；CO-03 横向审计并统一 Standalone/Mission/Task 三类归属的 `question` 工具冷重启恢复、归属续跑与取消清理语义；CO-04/CO-05/CO-06 补齐 `summarize` 502 `ContextOverflowError`、`POST /task` 409 `OwnedPromptControllersError` 与 `x-opencorvus-compaction-request` 头 OpenAPI/SDK/双语 API 文档契约；CO-07 为 QuickNote 搜索增加 NFC 规范化并保留原文；以及 CP-02 150%/160% 紧凑单栏右栏避让悬浮真实浏览器胶囊、CP-03 只读/受管附件结构化 `reason` 与中文工具失败标题本地化、CP-04 多步任务未保存离开确认 `inert` 隔离与按钮焦点收敛、CP-05 分屏终端窗格/会话作用域关闭提示、CP-06 Markdown 分栏+大纲 `Ctrl+H` 同时完整展示查找与替换控件、CP-07 定时任务编辑器去重单一内联名称错误，含 13 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-co-cp-astra-audit-and-optimization.md)
- [Harness Slices CM & CN Astra 实机审计与源码优化方案（Round 27 · 主工作目录：验证 CM-01 在 HEAD 已收敛并补齐 `protocol_event` 不可变事件回归测试；CM-02 修复 `file/replace-plan.ts` 保留 UTF-8 BOM；CM-03 统一 `isTargetWritable` 使只读文件在读取投影去 revision 且提交时映射 `400 FileInvalidPathError`；CM-04 统一嵌入式 TypeScript LSP 标识为 `ts`；CN-02 扩展不可变提交对比返回 `changes` 补丁并接入只读 `FileChangesView` 审查历史提交与初始根提交；CN-05 为 `AttachmentInvalidImageError` 补充结构化 `reason` 并全量本地化附件 API 与浏览器异常；CN-07 在语言服务目录中区分不适用非代码文档与真正缺失/禁用的语言服务消除 PNG/CSV/Markdown 误报；以及 CN-01 飞书必填验证令牌占位符、CN-03 磁盘比较 Keep Mine 键盘焦点交接至下一待审块/完成钮、CN-04 空斜杠菜单放行 Tab、CN-06 Web 文件夹拖放前置分类并保活有效兄弟文件、CN-08 150% 磁盘比较精简顶栏与去重表头实现首屏即见改动代码，含干净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 14 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-cm-cn-astra-audit-and-optimization.md)
- [Round 23 · Slices `EM`–`EP`（Ports 19711–19714）Astra 实机深度审计与单源根因优化方案（四路并行 1,079/1,079 严格流式与 6 次冷杀审计确认 30 项发现，收敛 `EM-04`、明确 `EM-05`/`EM-08` 不可变协议契约并单源根治 27 项安全/生命周期/协议/界面根因：自控制面与 Browser Preview 双层 SSRF 单源策略、`.git` 内部边界全路径封堵、`session/rewind` 任务归属与活跃 Task 回退守卫、归档取消整棵子树权限/运行时与标题/浏览器操作 409、暂停连续目标停止计费手动轮次、任务与目标幂等键头体对齐、`DELETE /auth/:providerID` 活跃定时任务 409 与配置删服务商清理会话覆盖、Space/RSI 统一 `selectProjectDirectory`、RSI 策略上下界 400、`DELETE /mcp` 返回合并配置、非 `wellknown` 服务商键禁斜杠、5 处 Config GET 409 与服务商删除 400 OpenAPI 对齐、Windows 目录联结 VCS 状态对齐、`import --new-id` 原子重映射、`session rollout --json` 单对象输出、LSP 404/400 分离与嵌入式 TS `workspace_symbols`、进程存活绑定定时任务租约冷重启即时接管，以及 `EP-01`–`EP-05` 五项桌面 Web UI 布局与视觉修复含 6 图可见有头 Chromium 高分辨率人工复核）](2026-12-30-round23-slices-em-ep-ports-19711-19714-astra-audit-and-optimization.md)
- [macOS Hardened Runtime 引擎授权清单与签名后运行验收根因修复方案](2026-12-30-macos-hardened-runtime-engine-entitlements-and-post-sign-verification.md)
- [Harness Slices CI & CJ Astra 实机审计与源码优化方案（Round 26 · 主工作目录：CI-01 修复 `webfetch` 嵌套 HTML 表格重复提取行/列、CI-02 抽离 `optionalJsonRequestBody` 统一 4 处可选 JSON 请求体路由为 OpenAPI 3.1.1 并同步干净 `HEAD` SDK 恢复 `mission.dispatch` 可空 `variant`、CI-03 收紧 HTTP 项目目录选择器与任务预检仅接受未编码绝对路径并返 `400 InvalidDirectoryError(relative-path)`、CJ-02 在检查点资格判定与回退契约中区分 `external_change` 与 `backup_incomplete` 及 `coverageIncomplete`，以及 CJ-01/CJ-03..CJ-11 演示快捷键子模态焦点捕获与二级 Esc、归档收件箱独立计数与中文 `session.error` 本地化、服务商 `enabled_providers` 白名单排除投影与显式允许操作、技能拖放区就近反馈、PPTX 退出恢复展开钮焦点、150% 多步任务看板与定时任务详情无裁剪、重命名输入框单源错误与终端草稿插入文案，含 16 图可见 Chrome 人工高分辨率视觉复核）](2026-12-30-harness-slices-ci-cj-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第五十二轮 Astra 实机深度审计（Slices HA–HD，端口 19331–19345，Wave 226 后端 9 项 `[CLEAN]` 根因修复含 `import --new-id` 完整重映射 `acceptedInputMessageIDs`/压缩锚点/`toolPartID`/`sideChat.inheritedMessageIDs`/消息与 part 变更事务强制拦截已归档会话 409/已完成助手消息不可物理删除防 `session_event` 悬空 `ref_id`/Rewind 预览与执行统一校验 checkpoint blob 存在性与 SHA-256 缺失标记 `backup_incomplete`/`import-rollout` 拦截已归档会话并接入删除围栏/`POST /channel/message` 与 `/gateway/channel/:platform/message` 纳入项目注册白名单消除幻影代次 409/Channel 附件限制安全 MIME 并下发 `nosniff` 与 `CSP sandbox` 封堵同源存储型 XSS/Mailbox 确认归档删除广播 `GlobalBus`/RSI 策略 `minEvidence` 下界守卫拒绝低于 20 消除持久化分裂，`HB-04` 显式顺延；Wave 227 桌面界面 10 项零 i18n 冲突修复含 `@` 提及/模型选择器/`/` 斜杠菜单避让 36px 桌面标题栏与矮视口向下翻转/Side Chat 恢复 `user-select: text` 与划词引用 `Escape` 拦截/划词工具栏按滚动视口顶边避让 `.chat-header`/Compare versions 关闭 Wrap 启用横向滚动防静默截断/Git Review 窄容器释放文件列表与 diff 视口高度/Evolution Settings 补齐 `Escape` 退回与焦点归还/Workspace Search 输入框提高 `flex-basis` 防 396px 挤压至 115px/`Find in version text` 弹窗首按 `Escape` 直接关闭，19/20 根治与可见有头 Chromium 实机复核）与源码优化方案](2026-12-29-round52-harness-slices-ha-hd-ports-19331-19345-audit-and-optimization.md)
- [OpenCorvus Harness 第五十一轮 Astra 实机深度审计（Slices GW–GZ，端口 19311–19325，Wave 224 后端 10 项 `[CLEAN]` 根因修复含 Mission 归档/恢复跨周期幂等键状态不一致返回 HTTP 409/RFC 5545 `RDATE` 与 `EXDATE` 补齐夏令时墙钟回环校验/`POST /mission/wake` 切换模型省略变体时校验有效覆盖变体/Continuous Goal 修正 `sliceUtf16` 起始偏移并限长 `requestID` 根治终态收敛死循环/Automations 绑定 Mission 要求 `closure.state === "opened"` 拦截归档恢复草稿与已关闭任务/`POST /file/upload` 接入 `hasProtectedGitSegment` 封堵 `.git/hooks` 写入/`patchJsonc` 纯 `null` 删除不存在路径不再物化幽灵 `{}`/Expert Squad 归档导入复用 `classifyEntryBasename` 与 `isWellFormed` 拦截尾随点与非法字符/MCP Prompt 清单校验与投影统一 `MCP_PROMPT_NAME_SEPARATOR` `:` 消除跨服务器假阳性丢弃/`local_environment.variables` 拦截空键、`=` 与 `\0`；Wave 225 桌面界面 10 项零 i18n 冲突修复含全局定时任务模型过滤项目级自定义服务商/Providers 自定义行复用 Discovery 默认推荐模型消除双源矛盾/Usage 月视图柱宽收窄至 `16px` 消除标准桌面 32px 横向溢出/项目级定时任务详情页 `Model` 跨两列消除 7 格右下空洞与断线/个人偏好编辑脏态按 `Escape` 弹出未保存确认并清理守卫/左侧通知托盘宽度基于 `max(--ui-sidebar-width, --ui-rail-min-width)` 修复 150% 挤压为 `R..`/降低托盘层级至 `--ui-z-overlay` 防穿透模态弹窗/Artifact Space 空态 `min-height: 100%` 防裁切 `Include archived`/Markdown Split 紧凑高度收紧大纲与工具栏/CSV 预览单页隐藏分页栏并单行省略注脚，20/20 全量根治与可见有头 Chromium 实机复核）与源码优化方案](2026-12-29-round51-harness-slices-gw-gz-ports-19311-19325-audit-and-optimization.md)
- [OpenCorvus Harness 第五十轮 Astra 实机深度审计（Slices GS–GV，端口 19291–19305，Wave 222 后端 9 项 `[CLEAN]` 根因修复含 Side Chat 易主产物剥离原所有者首行/存活脱钩 Side Chat 允许 Work Ledger 置顶/项目记忆跨项目 BM25 隔离防词频衰减/标点符号搜索接入已 NFC 归一化 FTS 列匹配分解重音/下划线技术词直走字面子串检索/任务创建幂等键冲突前置返回 400 消除脏目录注册/`POST /shutdown` 补齐 `validateEmptyOptionalJsonBody` 拒绝畸形 JSON/权限答复与 RSI 变更拒绝孤立 UTF-16 代理项/RSI 预算精度动态扩容防止 25 位十进制舍入，`GT-04` 显式顺延；Wave 223 桌面界面 10 项零 i18n 冲突修复含启用停用态失效远程 MCP 免重复校验直接落盘/Add MCP 提交校验失败按表单项顺序精准聚焦并滚显/专家团市场 Load More 滚显并聚焦首个新增包/第二页安装刷新保留分页总量不回退/窄屏重开全屏 Space 焦点回退至可见检查器关闭钮/右栏溢出菜单关闭唯一匹配标签后移焦邻行或筛选框/Side Chat 问答与权限答复还焦所属输入框/紧凑分栏 Side Chat 新权限暂停粘底滚显审批钮/归档恢复反馈移除粘性定位防遮挡删除钮/版本说明 `v` 前缀搜索对齐预览与高亮跳转）与源码优化方案](2026-12-29-round50-harness-slices-gs-gv-ports-19291-19305-audit-and-optimization.md)
- [OpenCorvus Harness 第四十九轮 Astra 实机深度审计（Slices GO–GR，端口 19271–19285，Wave 220 后端 9 项 `[CLEAN]` 根因修复含 Side Chat 继承用户文本不可变保护/手动压缩 `ContextOverflowError` 统一映射 HTTP 502/外部过期 `orderKey` 漂移映射类型化 HTTP 400/Windows BMP 附件光栅头与像素校验/活跃 PTY 持有可取消 `Instance` 生命周期防跨项目驱逐误杀/手动连接 MCP 校验运行时名称冲突/技能包更新大小写无关目录归属防丢参考文件/技能全局安装拦截 `duplicate_explicit_skill` 冲突名/PTY 帧编码转义 `U+2028` 与 `U+2029` 行分隔符，`GO-02` 显式顺延；Wave 221 桌面界面 10 项零 i18n 冲突修复含电子表格预览隔离层叠上下文防 Find 点击穿透/工作区搜索结果固定尾列动作防悬停抖动/PDF 预览弹性收缩保活工具栏/长替换预览换行展示 `<ins>` 片段/左侧悬浮提示仅重叠时预留右栏底距/首页三行 `max-content` 布局防草稿遮挡建议/命令面板分组标题阻止误点打开首项/归档会话隐藏禁用缩放手柄/终端矮窗格单行可滚查找栏保留输出行/终端复制成功持续工具栏礼貌状态提示）与源码优化方案](2026-12-29-round49-harness-slices-go-gr-ports-19271-19285-audit-and-optimization.md)
- [OpenCorvus Harness 第四十八轮 Astra 实机深度审计（Slices GK–GN，端口 19251–19265，Wave 218 后端 9 项 `[CLEAN]` 根因修复含 Anthropic 思考预算叠加上限扣除/部分限额覆写跨字段 `output <= context` 校验/会话模型切换仅清理不兼容变体路径/会话角色变体按有效分层模型校验/Provider 连通性测试协议提示防绕过凭据缺失/持续目标 `length` 与 `content-filter` 终态收敛/持续目标 `sliceUtf16` 代理对安全截断/显式夏令时 `RDATE` 展开前免误拒/Channel 确认与入站同 `provider_id` 多根冲突检测，`GL-04` 显式顺延至数据库迁移波次；Wave 219 桌面界面 10 项零 i18n 冲突修复含输入框最大高度钳制防发送按钮跌出窗口/附件条带垂直吸附滚动与细滚动条/流式刷新保活表格与代码块滚动位及焦点/文件读取代码块复制剥离行号/空 `@` 菜单放行 `Tab` 与 `Enter`/Mission 草稿取消警告回焦前滚显复选框/定时任务日历网格尺寸变化重显选中日期/未启动 Mission 草稿复用草稿提示而非关闭告警/150% 缩放持续目标保留步骤统计按钮可达性/子智能体选中卡片高对比度焦点环）与源码优化方案](2026-12-29-round48-harness-slices-gk-gn-ports-19251-19265-audit-and-optimization.md)
- [OpenCorvus Harness 第四十七轮 Astra 实机深度审计（Slices GG–GJ，端口 19231–19245，Wave 216 后端 10 项 `[CLEAN]` 根因修复含并发加入取消幂等键绑定规范停止事件/Mission 闭包重放回执按 `(source, requestID)` 判定/队列化 Task 输入模型与子 Worker 继承隔离/专家团名册复用 `dispatchCoveredByStop` 投影已停止成员为 `cancelled`/Mission 恢复幂等键持久化防重放清空新归档/零宽替换 UTF-8 字符边界校验与严格解码/空 `usage:{}` 判定 `unknown` 计费/嵌入式 TypeScript 追踪失败解析按需失效缓存/Windows 路径大小写规范化消除伪 TS1261/`code_intel` 统一编码感知磁盘读取修复 UTF-16 误报二进制；Wave 217 桌面界面 10 项零 i18n 冲突修复含个人偏好 `Ctrl+Enter` 焦点与错误可见性/项目记忆阅读器 Esc 返回搜索/浏览器 CDP 端点聚焦期防卸载/Code 与 Work 技能结果焦点外框防裁切/Mission Skills 搜索框 150% 缩放防截断/电子表格全屏门户 `inert` 同步防点击穿透/单栏电子表格弹性收缩跟随键盘选区/时间轴键盘导航高亮与标题联动可见/K 线图紧凑检查器扣除读数高度并聚焦联动/Diff 当前查找命中高对比度）与源码优化方案](2026-12-29-round47-harness-slices-gg-gj-ports-19231-19245-audit-and-optimization.md)
- [OpenCorvus Harness 第四十六轮 Astra 实机深度审计（Slices GC–GF，端口 19211–19225，Wave 214 后端 7 项 `[CLEAN]` 根因修复含存活 Side Chat 产物易主同事务刷新 `artifact_space_fts` 消除搜索残留旧所有者/Artifact Space 标点字面搜索纳入已 NFC 归一化的 FTS 列匹配含分解重音标题/`patchJsonc` 精准删除尾随逗号单键消除畸形 JSONC 409/`POST /session` 创建前校验 `prompt_profile.active` 拦截未知 profile 400/Windows CLI `config unset` 对 `local_environment.variables` 改用 `envVarIdentity` 大小写无关解析/匿名项目晋升重定位同步更新 `__opencorvusCreateIntent.directory` 恢复幂等重试/重复归档并改标题保持 `time_updated` 单调递增，`GC-01`/`GC-02`/`GC-04` 显式顺延；Wave 215 桌面界面 7 项零 i18n 冲突修复含 CSV 删除按钮获焦与取消返回调用 `revealCell` 避开吸顶表头/Excel 缩放后按已记录命中单元格引用调用 `scrollToCell` 保持高亮可见/Space 打开任务 `orchestrator` 产物来源留在主对话视图不再误入空 Agents 面板/Mission Board 过滤态监听泳道尺寸变化在 150% 缩放后重新显露匹配泳道/检视器取消置顶重排后自动滚显选中卡片且不抢焦/Mission 草稿编辑按原触发按钮存活态优先回焦并在卡片离场时回退搜索框/检视器全宽展开重进 Space 自动聚焦还原按钮，`GE-01`/`GE-04`/`GE-05` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round46-harness-slices-gc-gf-ports-19211-19225-audit-and-optimization.md)
- [OpenCorvus Harness 第四十五轮 Astra 实机深度审计（Slices FY–GB，端口 19191–19205，Wave 212 后端 7 项 `[CLEAN]` 根因修复含压缩转录排除被拒压缩草稿防污染/上下文诊断改用 `isOrdinaryAssistantInfo` 防被拒助手改写上下文上限/压缩控制错误序列化与还原补齐 `ContextOverflowError` 消除重放 `UnknownError`/恢复后重归档铸造严格递增服务端时间戳阻止过期删除确认误删新消息/策略钩子拒绝接入 `recordGoalBlock` 阻止持续目标跨重启无限重试/工具失败归一化使用 `DeclarativeHookBlockedError.toObject()` 保留 `causeClass` 并脱敏 stderr/工作账本序号搜索改用 `unicodeCaseInsensitiveIncludes` 修复希腊语词尾西格玛匹配，`FY-01`/`FY-02`/`FZ-03` 显式顺延；Wave 213 桌面界面 8 项零 i18n 冲突修复含 Add MCP 脏检查纳入非激活类型草稿防 Escape 静默丢弃 Header/版本说明搜索命中直接居中并聚焦命中块/技能库单条结果补齐内嵌焦点环与匹配圆角/进入 About goals 重置弹层滚动顶位/子智能体返回全部列表后 `scrollIntoView` 显露选中行/重命名当前任务同步刷新回合产物交付卡片/工作账本项目重命名重排保护项目选择器焦点/下拉菜单移除对 `--kb-popper-content-available-height` 重复扣除标题栏高度避免 One list 底部裁切 Rename 与隐藏 Archive，`GA-01`/`GA-03` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round45-harness-slices-fy-gb-ports-19191-19205-audit-and-optimization.md)
- [Harness Slices CG & CH Astra 实机审计与源码优化方案（Round 25 · 主工作目录：CG-01 抽离 `FileCheckpoints.inspectRevertEligibility` 与 `buildRewindFiles` 单源预览资格判定使外部改盘冲突在预览与 Web UI 弹窗即显露 `skippedFiles` 与 `partial`、CG-02 `code_intel` 收敛为动作区分联合模式在模型 JSON Schema 与 OpenAI strict 包装中强制 5 项文件动作非空 `filePath` 且保持 `< 820` 字节预算、CG-03 对齐 `task-control-plane.md` 重连按可见窗口各输入轮次最新状态加会话级最新错误与不可变事件 ID 去重契约、CG-04 `normalizeYargsUnknownArgumentsMessage` 剥离 yargs-parser 为未知连字符选项合成的驼峰副本并保持 EN/ZH 单复数与 JSON 错误信封、CG-05 统一 4 处显式 `z.toJSONSchema` 工具声明为 `target: "draft-7"` 通过 Ajv Draft 7 编译，以及 CH-02..CH-07 终端视口显式点击直焦 Shell 不被查找栏劫持、对称主题中性透明棋盘格修复深色 Notebook/独立 SVG/灯箱黑字可读性、多步任务未保存退出确认隐藏主提交钮并阻断表单提交、Markdown 大纲挂载自动入焦与触发钮 Esc 拦截防收缩扩展停靠栏、Markdown 分栏单活查找栏互关与中文 `chat.artifacts.render_failed` 中性化，含 13 图可见有头 Chrome 人工高分辨率视觉复核，CH-01 由并行 Wave 211/`9734e17e0` 合入顺延）](2026-12-30-harness-slices-cg-ch-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十四轮 Astra 实机深度审计（Slices FU–FX，端口 19171–19185，Wave 210 后端 8 项 `[CLEAN]` 根因修复含全局用户记忆零来源结算强制清空防止已删最后偏好残留/符号搜索摘要改用 `sliceUtf16` 消除孤立代理项/Provider 键禁止含斜杠防模型引用碰撞/显式空白线缆模型 ID 配置准入拦截 400/`Pty.Input` 补齐 `isWellFormedUnicode` 拒绝孤立代理项/MCP 分页仅在 `undefined` 停止保留空串游标/`worker-entry.operator.ts` 修饰键按键抛错在 `finally` 逆序释放防 Shift 卡死/`file/paths.ts` 改用组件感知相对路径保留 Windows `..Draft.CSV` 规范大小写，`FU-01` 与 `FV-04` 显式顺延；Wave 211 桌面界面 8 项零 i18n 冲突修复含 PDF 紧凑工具栏阈值扩至 `580px` 并保留阅读区最小高度防 Fit page 塌缩为 1×1/Artifact Space 窄屏矮视口保持筛选下拉缩放最小宽度不折叠为空椭圆/Timeline 时间轴标签与自身裁剪框求交修剪残缺周刻度/基因组资产抽屉关闭时原行被过滤则回焦搜索框/Git Review 差异导航计数预留 `11ch` 防 Next change 移位/Side Chat 固定斜杠菜单 `minWidth: 0px` 防右侧溢出/关闭 Side Chat 且停靠栏存活时调用 `restoreRightDockFocus` 恢复焦点/本地认证与模型抽屉通过 `aria-labelledby` 关联服务商标题区分同名按钮，`FW-02` 与 `FX-02` 显式顺延，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round44-harness-slices-fu-fx-ports-19171-19185-audit-and-optimization.md)
- [OpenCorvus Harness 第四十三轮 Astra 实机深度审计（Slices FQ–FT，端口 19151–19165，Wave 208 后端/通道配置/JS SDK 8 项 `[CLEAN]` 根因修复含通道入站拒绝空白 `task_id`/`validateChannelDestination` 前置非空白通道校验消除 Mattermost/Slack 空白通道入队与 500/`frontmatter.ts` 改用 `JSON_SCHEMA` 保留未加引号日期标量拦截非法日历滚动/无配置声明专家团允许 `null` 清空遗留键/JS SDK 空 `directory` 查询保留显式 `x-opencorvus-directory` 请求头/Rollout 水合拦截重复 `tool_call`/权限规则改用 `Filesystem.contains` 支持合法 `..draft` 目录/`GET /project/current/cleanup-candidates` 对齐项目主 worktree 与项目 ID，`FQ-01` 与 `FR-02` 显式顺延；Wave 209 桌面界面 10/10 零 i18n 冲突修复含首页 composer `min-block-size: max-content` 防长草稿压盖起始按钮/行内 KaTeX 限宽水平滚动不裁切末列/权限弹窗打开直接聚焦可见交互卡片并显露焦点环/`ResizeObserver` 改用 `border-box` 消除底栏渐变遮盖操作钮/分屏 diff 阈值按 `--ui-scale` 缩放并在缩放时重算/Mission 编辑草稿按 Esc 还原原 Edit 按钮/Mission 列表 Page Down 绑定 `.mission-board` 滚动视口/Quick Open 选项获焦时屏蔽指针划过改写索引/Archive 恢复回执吸顶常显/Command Palette 匹配草稿复用 `missionCardMatchExcerpt` 居中展示命中摘要，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round43-harness-slices-fq-ft-ports-19151-19165-audit-and-optimization.md)
- [Harness Slices CE & CF Astra 实机审计与源码优化方案（Round 24 · 主工作目录：CE-01 全局与项目配置补丁复用单源定时自动化模型依赖守卫返回 409 `ProviderInUseByAutomationError`、CE-02 独立会话待答 `question` 工具冷崩溃恢复保活并支持回复/拒绝续跑、CE-03 会话变更路由 409 OpenAPI 补齐 `SessionDeletionFenceError`、CE-04 MCP `resources/templates/list` 纳入作用域清单与 `capability_search`、CE-05 远程 MCP `401`/`500` 保留结构化 `httpStatus` 与 `failureCategory`、CE-06 QuickNote 标题提取按 `Intl.Segmenter` 完整字素簇截断、CE-07 项目记忆支持符号/Emoji 与 NFC 规范化子串检索，以及 CF-01..CF-07 Git 冲突中性双语文案、三端终端关闭警告弹窗随命令完成/退出自动消退还焦、邮箱完成摘录先剥离表格/代码围栏/公式再折叠空白、1280×800 紧凑分屏 `Ctrl+H` 同时完整展示 Find 与 Replace 零裁剪、分屏 Side Chat 空态隐藏遮挡回底按钮、分屏电子表格弹性布局首屏立即可读 9 行数据与 `@` 提及弹层双语明确作用域，含纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 9 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-29-harness-slices-ce-cf-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十二轮 Astra 实机深度审计（Slices FM–FP，端口 19131–19145，Wave 206 后端/运行时根因修复含移除 `typescript-service.ts` 不完整 `getProjectVersion` 消除未保存草稿陈旧诊断/`patch/index.ts` 保留文件名尾随 NBSP 防 `apply_patch` 误改兄弟文件/Mission 关闭态新 abort 键持久化绑定防重放误关重开 Mission/已归档任务 `operator-steer` 透传 `409 TaskExecutionIneligibleError`/`tool/text-file.ts` 已发布文本附件优先参考 `isDecodableText(mime)`/`webfetch.ts` HTML 表格转 Markdown 支持 `rowspan`/`colspan` 二维网格/`run-script-web-globals.ts` `TextDecoder` 支持 `{ stream: true }` 跨块 UTF-8 解码；Wave 207 桌面界面 9 项零 i18n 冲突修复含时区组合框列表高度计入 `--kb-popper-content-available-height` 防顶边溢出/日历弹层 Tab 离焦自动关闭/取消浏览器端点编辑先滚入可见单选组再聚焦/移除 `InstalledSkills.tsx` 双层嵌套 `TextField.Root` 恢复 `aria-invalid` 与错误框/年度 Usage 图表缩放维持贴右对齐/子智能体回复恢复 `user-select: text` 与引用能力/紧凑 Markdown Split 大纲保留整行最小高度/Git Review 导航条保持 `sticky` 不滚出视口/引用浮条按实测高度与缩放间距定位不压盖选区，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round42-harness-slices-fm-fp-ports-19131-19145-audit-and-optimization.md)
- [OpenCorvus Harness 第四十一轮 Astra 实机深度审计（Slices FI–FL，端口 19111–19125，Wave 204 后端/协议 9 项 `[CLEAN]` 根因修复含 `PreCompact` 策略钩子拒绝保留 `HookBlockedError` 映射 403/Rollout 导入校验压缩检查点非空可见文本与终态工具调用结果配对/Windows 倒带按规范路径去重合并单文件删除条目/全局 Provider 删除按项目删除后有效目录清理悬挂会话模型引用/全局用户记忆整理过滤已移动缺失目录消除虚假 `idle`/配置覆盖模式移除 `temperature` 布尔默认值防止改名剥离温度参数/专家团 worker 变体校验解析角色模板继承模型/会话级嵌套 Agent 切模型复用 `modelOnlyVariantClearCandidates` 自动清理不兼容旧变体，`FI-05` 快照输出清单单列跟进；Wave 205 桌面界面 10 项零 i18n 冲突修复含首页多附件输入区 `min-block-size: max-content` 防压盖示例/问答自定义答案增长自动滚入可见区/权限弹窗初始焦点锚定可见请求标题/长代码行恢复可拖拽横向滚动条/模型选择器恢复共享 `:focus-visible` 焦点环/紧凑分屏浏览器预览 Fit 模式保底高度与外滚防 0px 塌缩/矮分屏 Side Chat 底栏单行紧凑保活回复正文/PDF 工具栏固定防翻页移走 Next 钮/Word 查找栏吸顶固定不滚出视口/Screenshots 空态最小高度归零内滚不裁切，含可见 Chromium 实机复核）与源码优化方案](2026-12-29-round41-harness-slices-fi-fl-ports-19111-19125-audit-and-optimization.md)
- [OpenCorvus Harness 第四十轮 Astra 实机深度审计（Slices FE–FH，端口 19091–19105，Wave 202 后端/协议 10 项 `[CLEAN]` 根因修复含 `operator-steer` 透传规范幂等键/Telegram 共享地址解析强制规范十进制消除双发送认领/Gateway `create_task` 前置复用通道目标校验消除 500/硬删会话重放已决权限审批直接投影账本/墓碑父会话存活 Side Chat 派生普通 fork 沿谱系继承体验/Mission 归档幂等键绑定关闭轮次防重放误关新执行/Worktree 定时任务纯暂停跳过 Git 就绪校验/Worktree 创建使用规范 `Identifier` 模式拦截空或非法 `taskID`/TypeScript LSP 准备阶段刷新根文件成员清零过期 TS2307/Ripgrep `files()` 复用共享 glob 校验与 Windows 反斜杠归一化；Wave 203 桌面界面 10 项零 i18n 冲突修复含 One List 矮屏释放滚轮传递/Archive 按 Esc 滚动显露搜索框/Quick Open 漫游 `tabIndex` 防 Tab 重置选中项/分屏 Artifact Space 检视器操作栏换行不裁切 Quote 与 Pin/看板矮屏收敛泳道底距显露 Start 钮/紧凑分屏代码查找栏限高内滚不遮挡代码行/拆分终端聚焦自动滚入可见区/Provider 本地发现项绑定统一键盘导航与 Esc 回焦/MCP 自定义 Header 空键显露必填校验与无障碍关联/Git Review 缩放相对 `27.7em` 阈值防换行分屏裁切 Stage hunk，20/20 全量零冲突根治与可见 Chromium 实机复核）与源码优化方案](2026-12-29-round40-harness-slices-fe-fh-ports-19091-19105-audit-and-optimization.md)
- [Harness Slices CC & CD Astra 实机审计与源码优化方案（Round 23 · 主工作目录：CC-01 ACP 会话模型与推理强度持久化至单源配置并在加载/派生保真、CC-02 墓碑已删会话导入报错对齐 `session rollout` 导出重导、CD-01 Mission 子任务投影切换至规范执行轮次与停止边界修复失败子任务误落 Review 泳道、CD-02 HTML 预览外链拦截提示与断连自愈防困灰框、CD-03 离线失败设置页同构建恢复自动重试、CD-04 Side Chat 按 Esc 关闭保草稿与精准还焦触发钮、CD-05 全量 6 路 SSE 统一指数退避+断连立即单飞探测停泊及离线日志去重、CD-06 浏览器预览文案按钮对齐隔离/真实浏览器菜单、CD-07 移除失效 `mailbox.category.decision` 键清零 `MissingI18nKeyError`、CD-08 邮箱摘要剥离与展开态安全 Markdown 渲染、CD-09 时间线边缘裁切刻度自动隐藏，含 17 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-29-harness-slices-cc-cd-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十九轮 Astra 实机深度审计（Slices FA–FD，端口 19071–19085，Wave 200 后端/协议 10 项 `[CLEAN]` 根因修复含首次项目配置写入自动持久化项目注册消除 500/本地 Skill 缓存指纹纳入附属脚本文件/ACP 加载与恢复校验可选模型映射/本地目录安装拦截同源重名 Skill/插件清单分离读取错误 `ConfigReadError` 与 JSON 语法错误/流式用量校验原始计数与总计一致性防错误认证 `priced`/RSI 取消操作过滤已删项目代次退役记录/`task.updated` 与 `project.deleted` 广播 `mailbox.changed`/Artifact Space 联合产出 Side Chat 会话归档态/RSI 预算字段原始 JSON 字面量微美元精度预检；Wave 201 桌面界面 10 项零 i18n 冲突修复含紧凑分屏 Side Chat 错误条防压扁/演示文稿全屏囊括翻页与备注/子智能体展开目标不塌缩转录区/Diff 视图堆叠重建自动显露搜索命中/子智能体展开态呈现完整未截断指令/网络代理保存禁止空 URL 静默删除/服务器连接更名精确清除旧草稿键消除虚假离开警告/记忆列表稳定渲染保活键盘焦点/About 技术详情启用 `user-select: text`/更新日志搜索滚入最高多词命中区块，含可见 Chromium 实机复核与 `FB-03` 前端 `sse.ts` 并发脏文件显式顺延）与源码优化方案](2026-12-29-round39-harness-slices-fa-fd-ports-19071-19085-audit-and-optimization.md)
- [OpenCorvus 0.3.16 正式版发布](2026-12-30-release-0.3.16.md)
- [OpenCorvus Harness 第三十八轮 Astra 实机深度审计（Slices EW–EZ，端口 19051–19065，Wave 198 后端/CLI 10 项 `[CLEAN]` 根因修复含 6/6 全部 P1：项目级删 Provider 校验对端 `enabled_providers` 保全共享凭据/Rollout 导入校验目标会话角色不变量防根会话 500/快照导入校验 `configOverlay` 并前移消息归属校验防幽灵项目注册/`skill list --format` 复用 `coerceSingleChoice` 拒绝重复参数/Git 丢弃拒绝覆盖占据已跟踪路径的目录防删未选中与忽略文件/Git Stash 失败保留 `stash@{0}` 恢复引用/Git 暂存目录替换文件精确移除索引项防递归暂存未选中子项/`loadRules` 跳过 `.ignore` 目录消除 `EISDIR` 500/工作区 TS 诊断递归发现 `tsconfig` 项目引用；Wave 199 桌面界面 10 项零 i18n 冲突修复含定时任务切作用域保留工作树隔离/Squad Market 会话级记忆安装范围与筛选/映射 `WorktreeNotGitError` 明确提示/通道表单基于共享目录标示必填字段/MCP 空白表单复用 `isMcpFormDirty` 消除虚假丢弃警告/全局搜索按完整台账编号消除同名会话重排/首页跨模式示例首次点击生效/离线禁用快捷示例防写入禁用框/归档行操作按 Esc 回焦搜索框/组合框清除钮按 Esc 清空并回焦，20/20 全量零冲突根治与可见 Chromium 实机复核）与源码优化方案](2026-12-29-round38-harness-slices-ew-ez-ports-19051-19065-audit-and-optimization.md)
- [OpenCorvus Harness 第三十九轮隔离工作树 Astra 实机深度审计（Slices EQ–ET，端口 19411–19425，750/750 严格流式，Wave 197 后端/协议/运行时/CLI 7 项 `[CLEAN]` 根因修复含会话快照保真传输 Artifact Space 置顶态并校验归属/`team_collab` 收敛为单一 6 分支 discriminatedUnion/共享浏览器启动失败分类器替代重复 `--user-data-dir` 提示/文件变更路由按注册策略前置门控并隔离同步 `Bus.publishOwned` 抛出/全局配置同行通知过滤未注册目录与 `/skill/*` OpenAPI 400/409 契约对齐/`acp --help` 双语化 `--cwd` 与纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步；Wave 198 桌面界面 14 项零 i18n 冲突修复含 `<Portal>` 空态锚定与多行长草稿 `@` 弹层零遮挡/连续内嵌 Composer 焦点环/文件变更汇总头窄屏防重叠/深浅色通用控件聚焦环 `>= 3:1`/收件箱窄屏双行主题与 Active/Archived 双向归档恢复/Artifact Space 列表零塌缩标题与 1280×720 紧凑检视器首屏呈现/终端菜单回显与 ConPTY 重排提示符剥离/Workspace Search 历史完整保留 include/exclude 与 openEditorsOnly/窄侧栏 Browser Preview 折行全宽地址栏/WorkspaceHtmlPreview 复用单源 `injectAdaptiveHtmlThemeBridge` 深色画布对齐/CSV 追加保真原行尾/短窄屏 Git Review 自动折叠筛选控件，14 图可见有头 Chromium 高分辨率视觉复核，2 项并发脏文件缺陷显式顺延）与源码优化方案](2026-12-29-round39-worktree-slices-eq-et-ports-19411-19425-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第四十一轮隔离工作树 Astra 实机深度审计（Slices EY–FB，端口 19811–19825，438/438 严格流式，Wave 195 后端/协议/工具链/SDK 24 项 `[CLEAN]` 根因修复含 7/7 全部 P1：通道入站证据跨项目与已删项目越权隔离及严格十进制游标/RFC 5545 不可能日期 20.3s 事件循环冻结防护、年份偏移与夏令时间隙校验/删除平行通道 URL 校验恢复钉钉 Webhook/并发控制消息 `BusyError` 单源映射 HTTP 409/通道附件扩展名白名单消除 Windows NTFS ADS 写入与 500/通道目标双重校验 `thread` 与 `reply_to` 及 Discord 雪花 ID/通道镜像拦截墓碑删除会话/Gateway `create_task` 幂等裁剪与 `fork_session` 互斥 400/通道与 Gateway 及 `operator-steer` 幂等头校验对齐/已删邮箱项返回 404/删项目清理 `channel_delivery` 残留与移除 `/gateway/control/action` 原始克隆旁路/磁盘删除已挂载 Skill 不再瘫痪目录并支持 `override: null` 自愈/共享 ZIP 安全校验器拦截 Unix 符号链接、控制字符与 Windows 保留名/文件上传 NUL `targetDir` 400/暂停定时任务绑定服务商阻断删除/非 Git `.ignore` 与越界末端符号链接删除修复/`release-payload` 注册与 `oauth/cancel` 对齐/JS SDK 补齐 21 条可选目录全局路由/专家团目录游标严格 Base64URL/Multica 遵循 `OPENCORVUS_HOME`/只读 CLI `debug` 切换 `identity`/代理测试 `.strict()`；Wave 196 桌面界面 15 项零 i18n 冲突修复含 6/6 全部 High：离线 `NetworkPanel` 静态内嵌消除恢复死锁/展开 Mailbox 卡片操作按钮可见可点击/新建 Mission 固定可见前提状态/离线禁用创建与搜索/Memory 项目选择器统一消歧移除悬浮 `<bdi>`/MCP 头部解耦导航条/关闭态 Combobox `Escape` 不穿透关设置/消除系统邮箱三重复标题/Missions 底部状态条净空/修复 `.chat-input` 塌缩与底栏重叠 HUD/纯 `viewBox` SVG 真实尺寸灯箱/紧凑单栏隐藏无效展开钮并同步缩放宽度/统一单一 Markdown 大纲钮/Git Review 精简 2 文件筛选头与隐藏 0 计数胶囊/Cytoscape 布局后几何位置顶层节点上置标签与不透明边标签，全部可见有头 Chromium 高分辨率视觉复核，5 项兄弟脏文件或上游项显式顺延）与源码优化方案](2026-12-29-round41-worktree-slices-ey-fb-ports-19811-19825-astra-audit-and-optimization.md)
- [Round 38（隔离工作树 · Slices EQ–ET · 端口 25211–25225）Astra 实机深度审计与单源源码根因优化方案（535/535 严格流式，22 张缺陷 PNG 人工高分辨率复核，收口主线 `ER-01`/`ES-01`/`ET-03` 收敛项并交付 13 项净增单源根因修复：项目删除立即终结 Task SSE 事件流、共享非空 Unicode 标题拒收 NUL 字节对齐 SQLite GLOB 搜索、`GET /find/file` 503 OpenAPI 补齐 `ProjectIndexUnavailableError`、ACP 会话级 MCP 复用 RFC HTTP Header 校验返回 `-32602`、专家团与技能更新统一 `PackageUpdateServerNotConfiguredError` 400、Provider 删除同步清除历史 `small_model` 悬挂引用、`<Portal>` 命令行/提及弹层空态锚定与防重叠、流式重试毫秒取整与普通思考脉动 WCAG AA 对比度修复、收件箱本地化来源词项检索与无输出英文尾句抑制及去重任务标题、短需求展开按截断条件去重、自进化侧栏分隔条真实可达 ARIA 区间，含全套正向契约测试与可见有头 Chromium 双语视觉复核）](2026-12-29-round38-worktree-25211-slices-eq-et-astra-audit-and-optimization.md)
- [Harness Slices CA & CB Astra 实机审计与源码优化方案（Round 22 · 主工作目录：CA-01 显式 MCP 重连存活探针与代次退役、CA-02 直连 Shell 同事务原子采集未检查点补丁、CA-04 ACP 禁用无应答 `question` 工具、CA-05 顶层 `skill list` 子命令，以及 CB-01/CB-02/CB-03/CB-04/CB-05/CB-07 响应式回退弹窗归属自动关闭与退场交焦、离线横幅 `.right-dock-tabs` 9/9 控件净空、150% 窄屏自定义服务商竖向单源堆叠、无已检查点部分回退清晰双语文案、自源预览本地化原因说明与离线 Explorer 降噪自动恢复，含 7 图可见有头 Chrome 人工高分辨率视觉复核，CA-03/CB-06 因并发脏文件显式顺延）](2026-12-29-harness-slices-ca-cb-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮 Astra 实机深度审计（Slices ES–EV，端口 19031–19045，Wave 197 桌面界面与前端服务 10 项 `[CLEAN]` 零 i18n 冲突根因修复含 5 High + 5 Medium：Markdown 查找恢复可见重算消除假阴性/顶层浮层 `Shift+Tab` 焦点回绕自动显露防屏外丢焦/XLSX 选区接入 `getCellViewportRect` 碰撞避让防操作条遮挡单元格/Markdown 查找支持宽表水平滚动显露/窄聊天栏自动重试状态允许换行与稳态不透明度/终端切换 Profile 与重启复用运行中命令确认守卫/资源管理器 Git 变更筛选统一收窄可见选区防误移隐藏文件/Evolution 全局视图 `scopeQuery` 剥离 `directory` 修复 HTTP 400/分屏浏览器共享响应式书签源与幂等增删防误删/窄分屏 Git Review 提交范围确认按钮允许换行防右缘裁切，含可见 Chromium 实机审图复核）与源码优化方案](2026-12-29-round37-harness-slices-es-ev-ports-19031-19045-audit-and-optimization.md)
- [OpenCorvus Harness 第二十二轮主工作目录 Astra 实机深度审计（Slices EO–ER，端口 18291–18300，479 次严格流式调用与 340 图四切片并行审计：Phase A 后端/协议 5 项 `[CLEAN]` 根因修复含跨工作树旧 Rollout 导入助手排除防 500 `SnapshotIntegrityError` 并解耦 `session/summary.ts` 保持零循环/删除变更消息与快照部件同步重算并发布空 diff 与 0/0/0 汇总/`projectTaskTurnArtifacts` 与 `readTurnArtifactDetails` 对齐活动 `taskRewindCursor`/Ripgrep `glob` 排除显式文件仍经共享 `validateEmptyScopePattern` 校验非法正则/`SystemTerminal.OpenInput` 严格模式对齐 `openapi.json`；Phase B 桌面界面 11 项零 `i18n/*.json` 冲突根因修复含 P1 归档永久删除父 Mission 联动清退选中子 Task 且 404 `NotFoundError` 终结 Task SSE 零轮询/`409 TaskExecutionIneligibleError` 等预准入拒绝定性为明确失败/短分屏 `1280×720 @ 150%` Side Chat 右对齐悬浮回底与单行完整引用不裁切底边/分屏终端空闲分隔条与 CodeMirror 查找框及复选框达标 WCAG 3:1+/深色 Git 行内评论与 Mission 筛选占位符达标 5.19:1–5.55:1/弹窗快速重开 `initialFocusTarget` 焦点回收/Quick Open 与 Command Palette 键盘选中高对比度内框与 3px 强调边/Usage `Unpriced tokens` 100% 与 125% 完整展示，17 图可见有头 Chromium 高分辨率视觉复核含 `ER-06`/`ER-07` 主线已修复验，6 项并发脏文件缺陷显式顺延）与源码优化方案](2026-12-29-round22-harness-slices-eo-er-ports-18291-18300-audit-and-optimization.md)
- [Round 22（主工作目录 · Slices ES–EV · 端口 18401–18405）Astra 实机深度审计与单源源码根因优化方案（4 切片 36 项 `[CLEAN]` 实机确认缺陷经基线增量与并发工作区边界分诊，零冲突根治 31 项核心缺陷并同步纯净 HEAD OpenAPI/JS SDK/双语 API 文档：匿名项目晋升移除后置重复注册、Browser-Use 与 `ExtensionHost` 销毁预算与回滚收敛及 30s Peer 日志退避、孤立 UTF-16 代理项与 NUL 路径/尾随分隔符/通配 MIME/流式自递归路径归一化拦截、QuickNote 全 CRUD 持久项目权威对齐、进程存活绑定 `lifecycle` 租约与激活即释、Rewind 权威/归档/并发围栏与链式 `restoredAfter` 校验、错误/中止零令牌用量去重与全局/项目记忆归属隔离、已删会话终态权限幂等答复、`Snapshot.track` 中止透传与空闲待机结算、CLI 严格布尔与 `--no-<flag>=true|false` 及 `requiresArg` 与 `mcp add` 非 TTY 退出码 3、只读路径零幽灵注册、RFC 5545 `VALUE=DATE` 拒收、ACP 事务前置校验与错误映射、JS SDK 空目录查询/`null` 墓碑/Basic Auth Unicode 目录头与 `204` 空体规范化、通道入站严格十进制查询与 RSI 全局/未注册目录作用域校正，以及 8 项桌面界面双语明暗 100%–160% 缩放修复含全部可见有头 Chromium 高分辨率视觉复核，3 项活跃并行脏文件缺陷显式顺延）](2026-12-29-round22-18401-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第四十轮隔离工作树 Astra 实机深度审计（Slices EU–EX，端口 26111–26125，542/542 严格流式，Wave 195 后端/持久化/记忆/工作树/OpenAPI/工具/LLM/浏览器工进程 11 项根因修复含零消息 v4 Rollout 自包含包与无头/非空目标拒绝/未发布裸体附件 404 与 `restoreSnapshot` 原子提交/重复 JSON 键与致命 UTF-8 校验/fork `copySources` 未结工具往返导入/全局与项目记忆整理持久化 `retryBackoff` 退避/时间线作用域与用量 `purposeBreakdown` 细分/工作树删除透传 `ProjectDirectoryAdmissionClosedError` 409/18 处 RSI OpenAPI 必选请求体/根目录 `glob` 与 `list` 标题 `.`/`streamText` 默认结构化错误日志抑制原始堆栈/浏览器工进程投影 `navigation` 代次；Wave 196 桌面界面 9 项零 i18n 冲突修复含 Usage 月度图零漂移定宽与焦柱可见/禁用服务商测试中性 `Disabled` 徽章与警告反馈/表格+KaTeX 公式混选引用单源序列化/隔离浏览器同 URL 重载按 `navigation` 自动解绑旧批注/短分屏只读 CSV 分页栏可见与翻页保焦/短分屏与冲突态 CSV 搜索框非零固定宽度/窄短 TypeScript 查找替换消除 `Replace all` 盖状态栏/Artifact Space 窄时间线双层主次刻度测量防主日期碰撞/顶部标题高亮标签外置下置不遮字，19/20 根治与可见有头 Chromium 逐项高分辨率审图复核，`EW-04` 因预存脏词典显式顺延）与源码根因优化方案](2026-12-29-round40-worktree-slices-eu-ex-ports-26111-26125-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮 Astra 实机深度审计（Slices ES–EV，端口 19031–19045，Wave 197 桌面界面与前端服务 10 项 `[CLEAN]` 零 i18n 冲突根因修复含 5 High + 5 Medium：Markdown 查找恢复可见重算消除假阴性/顶层浮层 `Shift+Tab` 焦点回绕自动显露防屏外丢焦/XLSX 选区接入 `getCellViewportRect` 碰撞避让防操作条遮挡单元格/Markdown 查找支持宽表水平滚动显露/窄聊天栏自动重试状态允许换行与稳态不透明度/终端切换 Profile 与重启复用运行中命令确认守卫/资源管理器 Git 变更筛选统一收窄可见选区防误移隐藏文件/Evolution 全局视图 `scopeQuery` 剥离 `directory` 修复 HTTP 400/分屏浏览器共享响应式书签源与幂等增删防误删/窄分屏 Git Review 提交范围确认按钮允许换行防右缘裁切，含可见 Chromium 实机审图复核）与源码优化方案](2026-12-29-round37-harness-slices-es-ev-ports-19031-19045-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮 Astra 实机深度审计（Slices EO–ER，端口 19011–19025，Wave 195 后端 9 项 `[CLEAN]` 根因修复含空闲背景中止暂停连续目标/共享断连控制流统一 409/定时任务 `lastRun` 按实际首启时间投影/记忆搜索双模式统一原文覆盖判定/单题通道答复保留原样空白交由规范校验/非法问题答复前置语义校验防 409 毒化/已结交互同步清退 `panel_response` 重复引导并保留成功回执/任务通道绑定复用 `validateChannelDestination`/钩子配置拒绝非工具事件 `matcher`，`EO-05` OpenAPI 分支收紧显式顺延；Wave 196 桌面界面 10 项零 i18n 冲突修复含看板数据刷新保活聚焦泳道/Mailbox 展开详情超长文件名换行/Mission 删除按渲染序邻近还焦/列表视图状态快捷滚动外层视口/草稿保存筛选清空显式还焦/Provider 与 Skill 安装草稿接入离开守卫/删除 Provider 同步清退已开编辑态/Deny 策略安装展示拒绝状态/Provider 搜索计数空态与键盘导航纳入本地发现项/月度 Usage 热力图稳宽并滚入聚焦日期，19/20 零冲突根治与可见 Chromium 实机复核）与源码优化方案](2026-12-29-round36-harness-slices-eo-er-ports-19011-19025-audit-and-optimization.md)
- [Harness Slices BY & BZ Astra 实机审计与源码优化方案（Round 21 · 主工作目录：BY-01 CLI/Web UI 部分回退未检查点文件披露对齐、BY-02 `GET /doc` 自举边界核定、BY-03 `SessionStart` 派生谱系透传与无效钩子事件名脱敏诊断，以及 BZ-01..BZ-06 双分屏 125% Markdown 源码/CSV 分页栏零裁切、运行中多步任务归档前瞻文案与取消回焦、自进化侧栏入口回焦与英文产物空间搜索占位符无截断，含 7 图可见有头 Chrome 人工高分辨率视觉复核）](2026-12-29-harness-slices-by-bz-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Windows Reserved/Blank Tool Filenames / Slack Token Redirect Leak / File Upload NUL 500 / Ghost Project Registration / Mattermost & LINE & Teams & WhatsApp & Feishu & DingTalk & Signal & Channel-Config Validation / Command Resolve Parity / Apply-Patch Case-Only Rename & Delete ENOENT / Replace-Plan Path Validation / CLI Import Directory EISDIR / Config Prompt & Strict Proxy / Read NUL & Glob/List ENOTDIR & PTY ID / Task Question Crash Recovery / Worktree & Resumed Background Subagent Wakeup / Archive Runtime & Browser Retirement / Continuous Goal Deletion Filter / Worktree Discard Guard / WebFetch Credential & Embedded Image Validation / Dropdown Ctrl+, Freeze / Automations Clock & Calendar Popovers / Interaction Modal Clearance / Forked Draft Sidebar / Narrow Artifact Shell / Settings Sidebar Clip，Slices EM–EN + EM-2）源码优化与实机复验方案](2026-12-29-harness-slices-em-en-tools-channels-cli-recovery-archive-webfetch-workbench-audit.md)

- [Round 36 主工作目录四切片实机审计与直接源码优化（Slices EM–EP，端口 18641–18644，Wave 176–179 零冲突根治 17/17 实机确认缺陷含 2/2 全部 P1：收件箱附件引用前置校验防止非法/跨项目附件永久阻塞 `queue.nextTurn`、排队同步提示按返回认领事件精确结算并透传冲突错误、拒绝压缩尝试自项目记忆证据与 Rollout 摘要过滤、收件箱幂等请求头 OpenAPI 补齐；MCP `tools/list_changed` 同步刷新匹配项目活动连接目录、专家团目录并发冲突 409 透传、二进制 MCP 提示模板命名 `McpPromptTemplateError` 502、含附件执行路由 403 `AttachmentProjectBoundaryError` 与运行时项目路由 409 存储配置冲突 OpenAPI 补齐；`PATCH /project/{projectID}` 原地更新活跃实例项目元数据消除无条件 `Instance.refresh()` 导致的 Assistant/Task/Mission 死锁及并发删除 409 契约补齐；以及 6 项桌面界面修复含 Quick Open 切回对话同步 URL、`pointermove` 位移门控消除静止悬停劫持、`DiffView` 移除非法动态 `review.*` 键清零 `MissingI18nKeyError`、基于 CodeMirror 语法树/`lexMarkdown`/`jsonc-parser` 的 TS/Markdown/JSON 符号提取，含 14/14 新增正向契约测试、纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 12/12 EN Dark / ZH Light 双语可见 Chromium 实机审图复核）](2026-12-29-round36-real-machine-harness-em-ep-audit-and-optimization.md)
- [Round 35 主工作目录四切片实机审计与直接源码优化（Slices EI–EL，端口 18631–18634，Wave 172–175 零冲突根治 30/30 实机确认缺陷含 6/6 全部 P1：LSP 聚合诊断事件循环让出消除 16–40s 跨项目阻塞、文件变更/监视器驱动嵌入式 TS 工作区失效与缺失路径去重、转义逗号搜索与替换单源归一化、`info/exclude` 与 `.rgignore > .ignore > .gitignore` 大小写敏感忽略一致性、工作树删除 409 / 重置 400 OpenAPI 补齐；定时任务拒收 Task 运行时绑定会话并单次永久结算、并发 Mission 首启/重启竞争命名 409、删后已接受 Run Now 幂等回放、RFC 5545 显式 `VALUE=DATE-TIME` 锚定、连续目标孤立 UTF-16 代理项拦截、受保护项目记忆 403 OpenAPI 补齐；服务商删除全作用域候选模型/变体校验、Gateway `fork_session` 幂等键透传与规范标识/互斥边界校验、命令查找头与 404/全局服务商 400/技能挂载 400/Gateway 身份头/Mailbox `uniqueItems` 与可选空体/Multica 重复专家团 ID 拦截；以及 7 项桌面界面修复含副分屏新建终端不抢焦、`Ctrl+\`` 保留当前可见终端、重进资源管理器自动恢复已展开目录、命令面板取消切项目还焦编辑器、终端缩高保活高亮搜索命中、`Ctrl+Shift+F` 自动滚入查询框与窄短 Markdown 分栏查找布局，含 28/28 新增正向契约测试、纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步及 EN Dark / ZH Light 双语可见 Chromium 实机审图复核）](2026-12-29-round35-real-machine-harness-ei-el-audit-and-optimization.md)
- [OpenCorvus Harness 第三十七轮隔离工作树 Astra 实机深度审计（Slices EM–EP，端口 19711–19725，494/494 严格流式，Wave 191 后端/协议/运行时 9 项 `[CLEAN]` 根因修复含显式幂等键关闭隔离防旧 abort 误关新开 Mission/流准入不可变 `projectID` 保全用量归属/有序 Mission 关闭租约占用交接零故障退避/`LLMActivityError` 1-based 物理尝试计数/删会话事务清理 `session_peer_change`/ACP 会话附加 MCP 父级执行授权统一单源/归档会话 `PATCH /session/:id/config` 原子 409/畸形 `.ignore` 退出码 3 映射 `ProjectIgnorePolicyError` 400/ACP 未知模型投射 `ProviderModelNotFoundError` 建议，Wave 192 桌面界面 14 项缺陷 / 13 组零 i18n 冲突根因修复含缺失默认模型提升设置主操作并禁用检查/离线 Evolution 分离 `retired` 警示/离线横幅延伸至双右侧停靠栏头/运行版本解绑易变策略修订号/已安装专家团显式消歧目标项目徽章/记忆面板折叠重开重验刷新/Quick Open 与自进化侧栏碰撞目录消歧/Usage 滚动视口可见时间轴内收刻度/Markdown Split 560px 断点与嵌套 45% 正最小高度防 0px 塌缩/嵌套分屏终端搜索栏测量与自动滚入防裁切/CSV 过滤命中多行单元格解除 2 行截断/窄分屏 Git Review 选中即滚入对比区/Light 主题 6 组独立亮色 ANSI 达标 WCAG AA 4.59:1+，全部 15 图可见有头 Chromium 高分辨率视觉复核，2 项基线已修，19 项并发脏文件或跨协议项显式顺延）与源码优化方案](2026-12-29-round37-worktree-slices-em-ep-ports-19711-19725-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十五轮 Astra 实机深度审计（Slices EK–EN，端口 18991–19005，Wave 193 后端/MCP/ACP/Skill/Provider 5 项 `[CLEAN]` 根因修复含空目录刷新拒收保护持久化 `models.json`/ACP MCP 环境变量复用规范正则校验并拒绝重复名/MCP 嵌入式文本资源 Prompt 保留 `resource.text` 并对不可表示块显式报错/Skill 目录安装过滤 Mission Skill 路径/模型目录复用 `isModelReference` 拦截含空白模型 ID、Wave 194 桌面界面 10 项零 i18n 冲突修复含英文时间线主刻度紧凑格式消除日期重叠/PDF 缩略图视口缩放自动重对齐选中页/XLSX 展开模态窗关闭恢复展开按钮焦点/DOCX 展开重排后重新揭示当前搜索命中/Vega 键盘浮窗监听祖先滚动自动收起/移除 `.chat-textarea-wrap` 裁切修复 0px 斜杠命令与提及菜单/多附件网格 `grid-auto-rows: max-content` 消除删除钮重叠/Skills & squads 弹层透传 `data-focus-return-id` 恢复命令面板还焦/问答卡自定义文本与选项编号碰撞保护/模型选择器支持跨服务商分组键盘上下移焦，15/15 零冲突根治与可见 Chromium 实机复核）与源码优化方案](2026-12-29-round35-harness-slices-ek-en-ports-18991-19005-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EI–EL，端口 19611–19625，613/613 严格流式，Wave 191 后端/CLI/ACP/Skill/Provider 8 项净增根因修复含 Rollout 导入助手非本地 `copySources: []` 与剥离 `pendingDelivery` 防冷恢复篡改/跨项目 Rollout 导入消息排除工作区倒带防 500/会话结算零标记工作树前置跳过 `ProjectGitLock` 防中止 409/`PATCH /skill/mount` 前置候选校验返回 `SkillSelectionError`/ACP 终态重放保留结构化 `locations`/严格 CLI `completion` 子命令消除 `--strict-command` 绕过/服务商连通性测试安全投影 `statusCode`/`isRetryable`/`errorKind`/`DefaultSkillRefSchema` 单一正则导出 OpenAPI 格式约束，含 `EL-04` 后端冲突回归与纯净 HEAD OpenAPI/SDK/双语文档同步；Wave 192 桌面界面 12 项零 `i18n/*.json` 冲突修复含归档后端预过滤消歧与删除请求摘录/离线重连横幅 Missions 与 Space 顶距净空/Missions 看板复用 `connectionPresentation` 消除健康确认期误报/Quick Open 非文件模式隐藏分屏提示并本地化符号类别/Squad Market 零命中搜索锁定未筛选库存总数/Side Chat 与收件箱 4xx 拒收轮换幂等消息 ID/Git Review 60 秒超时与在途只读去重/冲突文件名红字补齐/隔离浏览器截图条完整来源标题 URL 与跨标签页琥珀色过期警示/Side Chat 展开错误详情内滚不推出 Dismiss/PPTX 矮分屏 96px 缩略条与紧凑查找概览状态单一真源，13 图双语可见有头 Chromium 高分辨率视觉复核，4 项主线已修，`EK-08` 因预存脏词典显式顺延）与源码根因优化方案](2026-12-29-round36-worktree-slices-ei-el-ports-19611-19625-audit-and-optimization.md)
- [Round 35（隔离工作树 · Slices EE–EH · 端口 24211–24225）Astra 实机深度审计与单源源码根因优化方案（534/534 严格流式，与最新 `origin/main` 对齐收口 4 项上游已收敛问题并交付 12 项净增单源根因修复：独立会话滞留直接输入冷恢复、冷恢复 `tool_result` 逻辑结束时间基准、Delivery Slice 决策日志结构化 `goalID` 关联、ACP/Prompt/Command/SessionInbox 三态 `variant: string | null | undefined` 显式基础模型、ACP `set_config_option`/`set_mode` 按会话串行化锁、收件箱权限通知结构化 `toolName` 本地化并抑制重复英文模板、File Explorer Git `UU` 合并冲突最高优先级红 `U` 标识、右侧停靠栏去重孤立计数头、预期 4xx/离线提交零 `console.error`、浏览器末书签删除还焦地址栏、MCP 重连触发按钮焦点保活、自进化预算错误闭区间提示与尾零微美元兼容，全套正向契约测试与可见有头 Chromium 双语实机视觉复核全绿）](2026-12-29-round35-worktree-24211-slices-ee-eh-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EE–EH，端口 19311–19325，448/448 严格流式，Wave 189 后端辅助调用未计量重试账本/冷连接 MCP 作用域工具清单验证/CLI ripgrep 参数与越界、附着搜索、缺失目录及中文诊断 7 项 `[CLEAN]` 合入，含主线 `1903857bb` 同义收口的 `EE-01`/`EE-03` 联合正向回归验收，Wave 190 桌面界面 15 项零 `i18n/*.json` 冲突根因修复含定时任务状态收据合并保留上次运行、队列消息送达对账自动清警告、Mission 派发与打开错误边界分离、命令面板同名项目前置最短父目录、归档删除 Mission 披露子任务范围、多行草稿 `@` 引用浮层高度预算与 `z-index` 层叠防穿透、Usage 滚出视口自动收起浮层、终端最近命令剥除 PSReadLine 跨行回显、HTML 交互产物 `#fragment` 文档内平滑滚动、Git Review 刷新重读 `/vcs` 恢复提交、已知删除文件禁用阅读当前文件、紧凑表格公式安全警示完整换行、Pinned 筛选取消置顶最后一项关闭检视器、时间线键盘导航详情滚入视口与紧凑检视器去重内嵌标题，全部高分辨率可见有头 Chromium 截图人工复核，5 项并发脏文件显式顺延）与源码根因优化方案](2026-12-29-round36-worktree-slices-ee-eh-ports-19311-19325-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十四轮 Astra 实机深度审计（Slices EG–EJ，端口 18971–18985，Wave 191 后端 9 项 `[CLEAN]` 根因修复含保留 `fork` 创建元数据防伪造谱系与阻断物理删除/会话执行指纹改用规范 JSON 哈希修复键序重放 409/会话创建前置校验 `configOverlay` 模型引用与禁止子会话覆盖/仅改 Agent 变体时继承顶层模型参与校验/Fork 与 Side Chat 统一 200 字符幂等键上限/TypeScript 工作区诊断逐文件让出事件循环消除 62s 跨项目阻塞/Ripgrep 尾随 Windows 排除 glob 分隔符统一归一化/目录引用附件保留前导空格原路径/TS 诊断多发现 1 候选准确报告 `truncated` 与 `incomplete`，`EH-01` 跨协议 OpenAPI 字段扩展单列跟进、Wave 192 桌面界面 10 项零 i18n 冲突修复含编辑器快捷键限定物理子树并避开未保存确认弹窗防误写盘/Markdown 源码滚动清除过期大纲高亮/Diff 跳转变更块移焦防 Tab 跳回顶部/标签页与溢出菜单暴露未保存无障碍描述/CSV 编辑态保留内层滚动固定表头/定时任务与产物空间同名项目目录消歧/Mailbox 按钮移出取消悬停计时器/专家团预览按作用域显示安装按钮文案/网络代理校验失败自动滚入错误提示，19/20 零冲突根治与可见 Chromium 实机复核）与源码优化方案](2026-12-29-round34-harness-slices-eg-ej-ports-18971-18985-audit-and-optimization.md)
- [Round 21（主工作目录 · Slices EI–EL · 端口 18391–18395）Astra 实机深度审计与单源根因优化方案（20/21 项复现缺陷 + 1 处水平审计兄弟项全量根治含 7/7 全部 P1：QuickNote `PersistedProjectContext` 写入归属与 404 OpenAPI、会话 Harness 与 MCP App 双被动 SSE 切换 `streamGlobalSSE` 解除删项目 60s 阻塞及 `ProjectDeletePendingError` 409、项目图标/命令良构 Unicode 校验、OCV2 v43 已分发 Mission 草稿回执与跨环境无损导入、OCV2 v44 物理模型调用尝试序数持久化防冷崩溃坍缩与重试中止保留前序失败、ACP 孤立代理项 `cwd`/非法远程 MCP URL 前置 `-32602`/只读链接工作树与外层引导零幽灵注册/`root` 会话真实操作名与源会话诊断、JS SDK 可选目录附件路由原始 Unicode 目录头提升与专家团文本孤立代理项拦截、CLI 导入严格 UTF-8 解码，以及 5 项桌面界面 `160%` 缩放与窄分栏修复含 13 图双语明暗可见 Chromium 人工视觉复核，`EI-04` 因脏文件警戒清单显式顺延）](2026-12-29-round21-18391-astra-real-machine-audit-and-optimization.md)
- [Round 22 · Slices `EI`–`EL`（Ports 19311–19314）Astra 实机深度审计与单源根因优化方案（主工作目录零冲突根治 21 项开放缺陷并复核 3 项已收敛项：失败压缩控制单源解码防重放 500、存活拥有者活跃认领围栏消除收件箱准入窗口虚假暂停、非缩减压缩一等无错 `no_reduction` 终态消除误报 `session.error`、单源权限答复处置分类与 `x-opencorvus-permission-disposition`、通道附件媒体类型与图像字节前置校验防 500/422 残留、任务通道绑定与嵌套附件严格校验、ACP 孤立 UTF-16 代理项拦截、附件精确文件名引用解绑同字节异扩展文件、实验路由严格查询与工作区 412 契约补齐、RSI 流式保留查询键共享剥离与永久拒绝停止盲连自愈、Diff 新增内联高亮/浏览器预览图标/非活动标签关闭钮/空泳道零计数徽章对比度提升与中文专家团恢复标题本地化，含纯净 HEAD OpenAPI/SDK/双语文档同步与可见 Chromium 高分辨率截图复核）](2026-12-29-round22-slices-ei-el-ports-19311-19314-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十三轮 Astra 实机深度审计（Slices EC–EF，端口 18951–18965，Wave 189 后端/CLI/共享工具 10 项 `[CLEAN]` 根因修复含归档任务消息重放统一回执防 500/归档 Mission 子任务产物单源有效归档过滤/Work Ledger 搜索覆盖编排器子会话与 `task.request`/归档任务消歧后缀与搜索单源有效作用域/Gateway 产物分页游标非法输入分类为 400/CLI 集中拒绝未声明 `--` 尾随参数防绕过删除保护/`POST /project/current/init-git` 自主拥有注册周期防释放后 500/RSI 会话列表复用 `resolveRsiReadScope` 默认全局作用域/RSI 策略清除空上限规范化防虚假修订冲突/`config edit --json` 隔离编辑器 stdout 保持纯净 JSON、Wave 190 桌面界面与共享 URL 校验 10 项零 i18n 冲突修复含 Quick Open 改行号保活选中文件与重置滚入/极矮分屏 Side Chat 斜杠菜单紧凑显露选中项/KaTeX 选区按 `data-math-source` 单份序列化/Quick Open `Alt+Enter` 对齐键盘聚焦行/Escape 全局关闭引用浮条/分屏终端查找栏动态最小轨道防裁切/用量热力图缩放保活聚焦日期/分屏 Browser DevTools 打开自动滚入可见区/共享 `parseHttpDestinationUrl` 拒绝主机名编码空白/中文截图面板内置用户角色本地化，20/20 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round33-harness-slices-ec-ef-ports-18951-18965-audit-and-optimization.md)
- [OpenCorvus Harness 第三十五轮隔离工作树 Astra 实机深度审计（Slices DY–EB，端口 19211–19225，552/552 严格流式，Wave 187 后端/运行时/并发 6 项 `[CLEAN]` 根因修复含 Worktree Provision/Fork/Side Chat 确定性会话 ID 绑定项目代次、Task 取消 `Idempotency-Key` 结算后幂等重放防误杀新轮次、无条件聊天中止清理前事务暂停连续目标、RSI 辅助快照隔离超时与单调完成时间戳、有序持久总线关闭租约前检、只读配置候选校验隔绝跨项目 `bun install`，Wave 188 桌面界面 10 项零冲突根因修复含离线会话用量保留、离线横幅内容列居中净空、One List 父目录消歧、窄看板空闲子任务全宽标题、会话查找 Enter 落点移焦、服务商双模型上限并发报错、自进化侧栏下紧凑编排器零溢出、CSV 磁盘冲突多行编辑表头下显露、深层 JSON 树水平滚动最小轨道宽度与窄 Git 审阅超长路径两行收敛，10/10 可见有头 Chromium 高分辨率视觉复核，12 项兄弟脏文件显式顺延）与源码根因优化方案](2026-12-29-round35-worktree-slices-dy-eb-ports-19211-19225-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Expert Squad Update Skill-Mount Guard / Channel SSRF & Ingress Identity / Empty-Body Middleware Parity / OpenAPI Error & Strict-Query Parity / RFC 5545 Recurrence & Dead-Schedule Guard / CLI Diagnostics & Duplicate-Key Safety / Cold-Restart Approved Permission Recovery / Chained Rewind Reset / Abort Background Subagent Cascade / Reply-Boundary Whitespace & Artifact Typo / Project-Memory Usage & Continuous-Goal Isolation / Bare-Secret & Hook-Feedback Redaction / Imported Rewind Completeness / Shell Logical-Line & Structured Tail Truncation / Duplicate Tool-Call Phase-1 APIError / Copied-Snapshot Fork Boundary / Home Composer Attachments, Pristine Mission Dialog, Permission Menu Viewport, Dock Empty Shortcuts & Split Markdown Preview，Slices DU–DV + DU-2）源码优化与实机复验方案](2026-12-29-harness-slices-du-dv-squad-channels-openapi-recurrence-cli-recovery-rewind-abort-hooks-workbench-audit.md)
- [OpenCorvus Harness 第三十二轮 Astra 实机深度审计（Slices DY–EB，端口 18931–18945，Wave 187 后端/Skill/Mission Skill/专家团 5 项 `[CLEAN]` 根因修复含跨项目全局 Skill 冲突拦截与候选清单卸载自愈/跨已注册项目规范 Mission Skill 边界防护/Skill 导入严格 Base64 校验防静默清空/专家团配置支持 `null` 清理过期字段解除升级死锁/市场详情单源快照推导已装版本与摘要、Wave 188 桌面界面 9 项零 i18n 冲突修复含 Mission Board 项目筛选空词自动滚入首个匹配泳道/定时任务时间选择器消除 260px 空白/Work Ledger 子任务菜单保持父抽屉展开与还焦/邮箱搜索透传服务端查询避免全量双拉/专家团市场卡片就地渲染安装提示/DOCX 搜索水平滚入可见区/PDF 切项目保留命中序号/侧边栏双通知托盘移除 `* 2` 乘数还原项目列表可见性/项目目录校验错误接入字段级无障碍属性，14/14 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round32-harness-slices-dy-eb-ports-18931-18945-audit-and-optimization.md)
- [OpenCorvus Harness 第二十一轮主工作目录 Astra 实机深度审计（Slices EK–EN，端口 18271–18280，20/27 项 `[CLEAN]` 缺陷零冲突全量根治含 3 P1：跨工作树权限续行与答复重入会话所属目录并隔离后台循环租约/项目记忆过期租约 SQL 联合校验 `json_valid` 避免扫描循环空转/Mission 强制关闭联动清理后台进程、持久 Shell 与受管子代理运行/通道入站 `request_id` 跨写入与检视恢复统一裁剪并前置校验控制消息防持久失败占位/CLI 网络参数补齐 `requiresArg` 与非法端口前置拦截/Google Chat 精确消息路径与非空白线程段校验/专家团内置修复去掉空 JSON 体消除 400/双击发送守卫与预派发取消隔离/停止失败与推理强度写入失败内联可重试横幅及原子清除/上游 502 重试退避局部状态投影/Mission 停止 409 关闭中收敛/Artifact Space 表格 `125%` 深色分页无裁切/代码与 DOCX 窄分屏查找布局/Git 审阅复选框与搜索框明暗含聚焦态对比度提升/AppDialog 补齐 W3C `pointerdown` 防双击穿透，17 图双语明暗可见 Chromium 实机视觉复核，4 项并发脏文件缺陷显式顺延）与源码优化方案](2026-12-29-round21-harness-slices-ek-en-ports-18271-18280-audit-and-optimization.md)
- [OpenCorvus Harness 第二十轮主工作目录 Astra 实机深度审计（Slices EG–EJ，端口 18251–18260，19/26 项 `[CLEAN]` 缺陷零冲突全量根治含全部 4 P1：归档与已关闭 Mission 下子任务执行准入拦截与看板保留/冷重启后台子代理中断结算唤醒与启动幂等补账/内部插件初始化超时 503 分类与恢复重试/会话级 ACP MCP 附件与项目 `mcp-config` 能力目录所有者隔离/JS SDK 生成器 245 处 `mergeHeaders` 修复与永久守卫/Overlay 传输层 `buildUrl` 透传 HTTP 方法修复项目 Pin/Unpin 400/Work Ledger 序号前缀对话检索与 12 项桌面界面交互、焦点与 WCAG AA 对比度修复，18 图可见 Chromium 实机视觉复核，7 项并发脏文件缺陷显式顺延）与源码优化方案](2026-12-29-round20-harness-slices-eg-ej-ports-18251-18260-audit-and-optimization.md)
- [Round 20（主工作目录 · Slices EE–EH · 端口 18381–18385）Astra 实机深度审计与单源根因优化方案（15/15 项 `[CLEAN]` 缺陷全量根治含 3 P1：已删项目会话双 SSE 流代次终结、优雅停机非取消 SSE 排空补全 RFC 9112 分块尾与 gzip 帧尾、`PluginInitializationUnavailableError` 503 OpenAPI 契约与双语文档同步、链接 Git 工作树沙箱持久注册、成功无计量流零误记失败、定时任务与技能文本良构 Unicode 校验、本地 CLI 预检零幽灵项目、JS SDK 全形态 Unicode `x-opencorvus-directory` 路由提升、ACP 归档会话真实操作名诊断，以及 5 项桌面界面 `160%` 缩放与窄分屏修复含 13 图双语明暗可见 Chromium 视觉复核）](2026-12-29-round20-18381-astra-real-machine-audit-and-optimization.md)
- [Round 21 · Slices `DU`–`DX`（Ports 19211–19214）Astra 实机审计与单源根因优化方案（主工作目录零冲突根治 27/27 项复现缺陷含 2 P1：子代理工作树清理注销沙箱与祖先路径物理身份观测/服务商删除前校验活跃定时任务绑定/Gateway 显式会话校验复用与 `create_session` 幂等/全局与项目记忆整理器进程存活租约回收/项目记忆严格校验与孤立代理项拦截/启动恢复健康度与死亡任务投影/专家团并发快照重试 409/Git 验收检查点输入一致性校验/全局定时任务预检防幽灵项目/本地 CLI 预检零注册/忽略感知搜索过滤/配置损坏 409 与补丁 400 分离/RSI 存在性 428 与未知项目 404/CLI 统计未计量尝试与统一会话 ID 校验/桌面界面 8 项 UX 与对比度修复及可见 Chromium 视觉复核）](2026-12-29-round21-slices-du-dx-ports-19211-19214-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第三十一轮 Astra 实机深度审计（Slices DU–DX，端口 18911–18925，Wave 185 后端/运行时/调度/MCP/ACP/插件 9 项 `[CLEAN]` 根因修复含幂等会话 ID 绑定项目代次消除已删项目连续目标污染/定时任务运行历史按项目代次校验会话关联/会话级定时任务持久化 `project_id` 修复先删会话后删项目残留/QuickNote 项目级写操作纳入持久项目权威防孤儿写入/`POST /session` 先校父谱系再注册防失败请求复活已删项目/MCP 提示清单应用级错误保留健康工具连接/ACP 监听 `mcp.prompts.changed` 实时推送斜杠命令更新/无效插件清单统一分类为配置错误防 HTTP 500/ACP `session/new` 透传 `ProviderModelNotFoundError`、Wave 186 桌面界面 10 项零 i18n 冲突修复含 Diff Find 跨外层检视器滚入可见区/Diff 断点重建保活外部搜索焦点/切换模型后发送等待当前会话配置队列落定/命令面板沿 `aria-controls` 恢复非模态弹层触发器焦点/多附件长草稿输入栈高度预算保留对话历史/紧凑分屏 JSON 树形查看器弹性可滚动/终端分屏分隔条动态可达 ARIA 边界/Markdown 分栏预览搜索保留源码可读行高/自进化预算精确微美元前端校验对齐服务端/隐藏右侧停靠栏暂停 File Explorer 后台轮询，19/19 零冲突根治与可见 Chromium 实机截图复核，`DV-05` 因兄弟并发顺延）与源码优化方案](2026-12-29-round31-harness-slices-du-dx-ports-18911-18925-audit-and-optimization.md)
- [OpenCorvus Harness 第十九轮隔离工作树 Astra 实机深度审计（Slices BY–CB，端口 18231–18240，26/29 项零冲突根因修复含 6 P1：配置代际锁与运行态收敛解耦消除 AB-BA 死锁/直接交付切片绑定需求集/回放 Todo 投影与未结工具导入边界/连续目标后台记忆计费隔离/任务停止收敛重武装/持久总线关闭租约隔离/并发删 MCP 预备刷新与界面空闲收敛/ACP 严格 `mcpServers` 流拦截/Feishu 与路由严格 JSON 与查询校验/原生索引 `OPENCORVUS_PROJECT_INDEX` 与 503/需求声明编号与交付切片引用对齐/动态分屏键盘边界与居中抓手/短分屏两行引用/幻灯片左箭头对比度/Multica 标题与面板正文搜索/收件箱浅色单层悬停与归档及弹窗焦点恢复，17 图可见 Chromium 实机复核）与源码优化方案](2026-12-29-round19-harness-slices-by-cb-ports-18231-18240-audit-and-optimization.md)
- [OpenCorvus Harness R34 实机深度审计（`pr <number>` 正整数校验消除 `gh pr view NaN/0` 挂起 / `attach-options` 与 `serve` 托管参数与 `debug work-artifact-lifecycle` 诊断收敛并保留启动回执 / 8 处剩余干净零参 HTTP 路由严格空查询对齐与 `openapi.json` 及双语 API 文档同步，R34-01..R34-03，含 13 图活跃工作区双语明暗可见 Chromium 实机复核）与源码根因优化方案](2026-12-29-harness-real-machine-audit-r34-cli-pr-serve-routes.md)
- [OpenCorvus Harness R33 实机深度审计（13 处干净 HTTP 路由严格查询与无体变更契约及 `openapi.json` 同步 / CLI `question reply --answers` 与 `auth import` 结构化用户输入诊断 / ACP 已归档会话变更保护与提示前附件防泄漏，R33-01..R33-03，含 31 图双语明暗可见 Chromium 实机复核）与源码根因优化方案](2026-12-29-harness-real-machine-audit-r33-routes-cli-acp.md)
- [OpenCorvus Harness 第三十轮 Astra 实机深度审计（Slices DQ–DT，端口 18871–18885，Wave 183 后端/CLI/隔离浏览器/JS SDK 7 项 `[CLEAN]` 根因修复含冷停止恢复按已接受取消结算 `MessageAbortedError` 与 `terminal/aborted` 并横向对齐 Mission 关闭路径/实例热缓存指纹剥离易变 `.git/HEAD` 修复 `git branch -m` 阻塞中止/Skill 卸载可恢复日志联动清理存活会话覆盖并允许 `override: null` 清除过期挂载/`server/validator.ts` 单源对齐 OpenAPI 全可选对象 0 字节体契约/CLI `--format` 与 `--color` 等选项补齐 `requiresArg: true`/JS SDK 全动词统一 `mergeHeaders` 保全 `options.headers`/隔离浏览器会话级授权回环来源持久化修复 Back/Forward/Reload `ERR_BLOCKED_BY_CLIENT`、Wave 184 桌面界面 7 项零 i18n 与零兄弟文件冲突修复含 Mission 删除与 Work Ledger Stop/Archive 消歧后缀 `(#short4)` 及项目上下文对齐/Providers 警告徽章多行起对齐防双端裁切/CSV 保存冲突置顶反馈与紧凑分屏完整首行可见/Markdown Document Outline 跳转清除过期缺失锚点横幅/Side Chat 状态文案单元素省略号与悬浮提示/分屏分隔条单源千分位精度消除不可达最小值，14/14 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round30-harness-slices-dq-dt-ports-18871-18885-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Scoped Search Whitespace / Channel Address Validation & Local Rejection / Tombstoned Binding 410 / Channel Ingress Preflight / Channel & Gateway OpenAPI Parity / Explicit LSP Declaration Diagnostics / ACP Permission Cancel Settlement / Hierarchical Ignore Parity / RSI Conditional Contract / Feishu Malformed JSON / CLI Stats Project Resolution & Zero-Models Box / PTY UTF-16 Contract / Checkpoint-Authoritative Concurrent Rewind / Bounded Tool-Failure Replay / Nested `run_script` Hook-Rewrite Receipts / Lifecycle Hook Feedback Surface / DOCX Find & Outline Heading Scroll / Model Picker Scroll & Diagnostic Layout / Market Preview Scoped Badges / Squad Update Focus Continuity，Slices DQ–DR + DQ-2）源码优化与实机复验方案](2026-12-29-harness-slices-dq-dr-search-channel-gateway-lsp-acp-ignore-rsi-feishu-stats-pty-rewind-error-hooks-workbench-audit.md)
- [Round 34 主工作目录四切片实机审计与直接源码优化（Slices EE–EH，端口 18621–18624，Wave 167–171 零冲突根治 26/29 实机确认缺陷含 6/6 全部 P1：事件总线先于问题实例初始化消除关机丢弃问题终态、`returnControl` 等待在途人工页操作许可收敛、任务首次工作区不匹配结算后释放同代后续目标检查点、快照全图无关序父角色校验与确定性无键部件时间线及待处理工具/倒置时间拦截、RFC 9110 通道附件媒体类型校验、Windows 浏览器进程协同退出回收临时配置目录、重复接管幂等与并发建标签页互斥、稀疏数组/Map/Set 预览、中断零提前 `idle` 与直接/排队 502 统一及 ACP `finalMessageID`、分叉会话账本计费、任务 SSE `Last-Event-ID` 续传、执行者与消息投影对齐、VCS 同路径删替补丁合并，以及 7 项桌面界面修复含 13 图 EN Dark / ZH Light 可见 Chromium 双语视觉复核，3 项依赖同伴脏 `openapi.json` 的 P2 显式顺延）](2026-12-29-round34-real-machine-harness-ee-eh-audit-and-optimization.md)
- [Round 31 隔离工作树四切片实机审计与直接源码优化（Slices DM–DP，端口 18611–18614，32/32 实机根因缺陷全闭环含 4 P1 + 28 P2、开发态浏览器 Worker source 条件构建修复、双语有头 Chromium 视觉复验与纯净 HEAD OpenAPI/SDK/双语文档同步）](2026-12-29-round31-real-machine-harness-audit-and-optimization.md)
- [Harness Slices BW & BX Astra 实机审计与源码优化方案（Round 20 · Worktree 隔离交付，11/11 项确认缺陷 + 2 处横向物理租约未归还缺口全部根治含 1 P1 与 8 图可见 Chrome 实机视觉复核）](2026-12-29-harness-slices-bw-bx-astra-audit-and-optimization.md)
- [Round 20（隔离工作树 · Slices DQ–DT · 端口 19111–19114）Astra 实机全链路审计与根因优化方案](2026-12-29-round20-worktree-slices-dq-dt-ports-19111-19114-astra-audit-and-optimization.md)
- [Round 19（隔离工作树 · Slices EA–ED · 端口 18371–18375）Astra 实机深度审计与根因优化方案（24/24 项 `[CLEAN]` 缺陷全量根治：CLI `--print` 显式命令保留、HTTP/CLI 零幽灵项目注册、严格空查询与非空白良构 Unicode 契约、Browser/Computer 统一 400 错误信封、可取消 Git 基线检查点、链接工作树执行目录权威与消歧检索、未改名会话幂等、退休全局模型定时任务纯暂停、以及 6 项桌面界面交互与布局修复含 14/14 双语明暗可见 Chromium 实机截图复核）](2026-12-29-round19-18371-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness R32 实机深度审计（ACP `session/fork` 与 7 处可选体 HTTP 路由 0 字节回归 / `fork` 与 `resume` 失败查询幽灵项目注册 / CLI 输入与空白配置键诊断 / 干净 HTTP 路由严格查询校验 / Overlay 43 处设计 Token 与尺度违规归零恢复 `check:css-tokens` 全绿，R32-01..R32-05）与源码根因优化方案](2026-12-29-harness-real-machine-audit-r32-acp-fork-cli-ghost-diagnostics-routes-css-tokens.md)
- [OpenCorvus Harness R31 实机深度审计（CLI 失败导入/已有会话操作/只读调试命令防幽灵项目注册 / CLI 输入与只读 SQLite 直出诊断 / 17 处干净 HTTP 路由严格查询校验 / 定时任务新建首屏误报消除 / 服务商元信息折行孤立圆点修复，R31-01..R31-05）与源码根因优化方案](2026-12-29-harness-real-machine-audit-r31-cli-ghost-projects-errors-routes-scheduled-providers-ui.md)
- [OpenCorvus Harness 第二十九轮 Astra 实机深度审计（Slices DM–DP，端口 18851–18865，Wave 181 后端/传输协议/JS SDK 14 项 `[CLEAN]` 根因修复含冷停止开放文本段封闭结算/编排器中止终态事件保底/消失工作树目录取消终态防误判错误/主项目合法中止链接工作树会话/Task 预检拒绝在消失注册沙箱建 `.git`/未注册 Git 目录 `provision` 与 `panel/message` 权威持久注册/热缓存物理目录与 Git 公共根漂移失效/Mission 删除关闭期重命名与草稿重放 409/浏览器隔离工进程按派发单调分配网络策略代次/JS SDK 统一 `mergeHeaders` 支持 `Headers` 与元组数组及空体 `304 Not Modified`/统一可选 JSON 媒体类型与 0 字节契约/产物空间预可见性消歧映射/Work Ledger 后端预过滤消歧后缀与 `(#short4)` 搜索、Wave 182 桌面界面 10 项零 i18n 冲突修复含电子表格按读取键响应式单源同步防 Space 与 Chat 导出分叉/命令面板稳定消歧与 `(#short4)` 检索/展开产物检视器与卡片操作消歧名/长标题文档弹窗 `minmax(0, 1fr)` 防裁切 Close 按钮/全局单文件替换保留已排除项/短窄分屏 Side Chat 单行紧凑底部释放正文高度/冲突紧凑 CSV 表头与完整数据行最小高度/分屏拖拽与键盘和 `aria-valuenow` 统一物理轨道限幅/Markdown 本地缺失锚点提示与有效跳转清除/退出终端单源 Send 与直达键盘顺序，24/24 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round29-harness-slices-dm-dp-ports-18851-18865-audit-and-optimization.md)
- [OpenCorvus Harness 实机深度审计（Provider Removal Ghost Config & False Residue / Read-Only CLI Ghost Project Registration / CLI Config `set null` & `--global` Isolation / ACP Base-Model Variant Clearing / Strict Query Validation on Clean Routes / CLI Export Description / Multica Import Effective Model Resolution / Mailbox Expanded Spacing, Collapsed Hover Layout, `"host"` Localization & Unresolved CSS Design Tokens，R30-01..R30-08）与源码优化方案](2026-12-29-harness-real-machine-audit-provider-cli-acp-routes-multica-mailbox-css-tokens.md)
- [OpenCorvus Harness 第二十八轮 Astra 实机深度审计（Slices DI–DL，端口 18811–18825，Wave 179 后端/JS SDK/CLI 13 项 `[CLEAN]` 根因修复含项目初始化独占轮次与待结停止恢复解耦防死锁/Mission 删除首启重放 410 防唯一索引 500/Panel 流式中断严格错误帧 `message` 字段/不可变 `control.request.accepted` 跨物理删除留痕/Session Provision 可选体重试头/多工作树停止请求子目录事件投影/JS SDK 尊重显式目录头/共享可选 JSON 非 JSON 媒体类型拒收/项目会话创建统一重试头/CLI 单字母布尔别名与三态 `--print` 管道保护/定时任务删除空白修订号统一 400/产物空间后端预过滤消歧后缀与短标识搜索、Wave 180 桌面界面 10 项零 i18n 冲突修复含 Mission Board 卡片与子任务非截断消歧及移除 `:focus-within` 撑开防子任务点击移出视口/产物空间全视图与筛选后消歧后缀保活/分屏搜索跳转按目标 `tabID` 绑定 reveal 防旧窗格抢焦/紧凑 CSV 冲突表单一视口滚动与粘性表头协同/已退出终端释放 Tab 顺序到达重启按钮/嵌套运行终端最小轨道与滚动防裁切标题/短分屏 Side Chat 正文可见高度预算，22/22 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round28-harness-slices-di-dl-ports-18811-18825-audit-and-optimization.md)
- [OpenCorvus Harness 第二十七轮 Astra 实机深度审计（Slices DE–DH，端口 18791–18805，Wave 177 后端与 CLI 12 项 `[CLEAN]` 根因修复含 Panel 入队前置目标工作树目录校验/Panel 双传输归档会话拦截/Panel 幂等键删除留痕 410/会话复制与工作树预置统一标准重试头/Panel 本地中止与进程中断 409 分类/四相邻会话写路由空查询校验/按任务共享停止事件因果排空屏障/CLI 单次声明式布尔与别名与分离值扫描器/项目配置禁用态 OpenAPI 400 补齐、Wave 178 桌面界面 14 项零 i18n 冲突修复含归档恢复同步父派生计数/归档与派生菜单与定时任务与产物空间非截断消歧后缀/定时任务短标识搜索/自进化键盘打开焦点交接/无后缀长标题省略号/分屏编辑器冲突 Revert 防兄弟抢焦/HTML 相对 GET 表单遵循 `<base>` 与缺失 CSS/JS 重试解卡/窄分栏 Markdown Split 查找栏与 CSV 冲突表格及短分屏退出终端重启可见性，26/26 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-29-round27-harness-slices-de-dh-ports-18791-18805-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Config Path & Unset Safety / Skill Scope & 409 Parity / Global Origin 403 OpenAPI / Export Missing Attachment & Notebook Fidelity / MCP Connect Typed Diagnostic / Nested `run_script` Permission Continuation & OCV2 v42 / Linked-Worktree Task Orchestrator Binding / `run_script` Unhandled Promise Rejection / Automation `retry_wait` Conflict Projection / Space Cold Source Jump / Split PPTX Find Reveal / In-Flow Telemetry Dock / Split Browser Fit Budget / HTML Preview Inspector Escape / Active Task Archive Focus，Slices DI–DJ + DI-2）源码优化与实机复验方案](2026-12-29-harness-slices-di-dj-config-skill-openapi-export-mcp-permission-worktree-script-automation-workbench-audit.md)
- [OpenCorvus Harness 深度实机审计（Worktree Unmerged Guard & 400 OpenAPI Parity / Default-Only Terminal Config / QuickNote Optimistic Revision OCV2 v41 / First-Import Space Byte Size / Strict Project PATCH OpenAPI / Uniform RSI Read Scope / Lossless DB TSV / Independent Background Subagent Lease & Crash-Recovered Durable Wake / Fail-Closed Malformed Hook JSON / Rejected Compaction Context Accounting / Interrupted Tool-Input Copy / Squad Configuration Reload Focus / Provider Discovery Activation Focus / Provider Model Removal Focus，Slices DC–DD + DC-2）源码优化与实机复验方案](2026-12-29-harness-slices-dc-dd-worktree-terminal-quicknote-space-project-rsi-db-subagent-wake-hooks-compaction-settings-audit.md)
- [OpenCorvus Harness 深度实机审计（ACP Managed-Session Eligibility & Conflict Mapping / Panel Channel Binding Discriminated Schema / Gateway Missing-Squad 404 & Cursor Error Schema / Panel & Gateway Typed Provider Dependency Error / Doctor Reachability, Auth & Database Diagnostics / Gateway Action Strict Query / Canonical Global Memory Cursor / Strict Task & Artifact Read Queries / Automation & Mission Request/Title/Squad/Authored-Input OpenAPI Parity / Project Memory Unreadable Rollout Pruning / Physical-Attempt Unmeasured Usage Reconciliation / Uncheckpointed Shell Rewind Path Disclosure / Quoted Short-Split Side Chat Layout / Squad Market Preview Install Focus & Package-Scoped Feedback / Local Environment Row Removal Focus，Slices DA–DB + DA-2）源码优化与实机复验方案](2026-12-29-harness-slices-da-db-acp-panel-gateway-doctor-memory-usage-rewind-sidechat-market-env-audit.md)
- [OpenCorvus Harness 第二十六轮 Astra 实机深度审计（Slices DA–DD，端口 18771–18785，Wave 175 后端 17 项 `[CLEAN]` 根因修复含项目级 TaskControlDriver 去重与 Orchestrator 物理释放门控/回退水位共享/统一标准重试请求头 Idempotency-Key 与 X-Request-Id/正长度空白可选体拒收/会话与项目与认证与通道与 RSI 及 15 邻近路由严格查询和空体校验/轮间聊天中止暂停连续目标/任务停止通知因果排空/禁用项目配置统一拦截/严格 CLI `--strict-command` 与幽灵别名清理/通道检视路径参数解耦、Wave 176 桌面界面 12 项零 i18n 冲突修复含设置作用域隔离/权限反馈焦点交接/紧凑侧聊引用显露主栏/墓碑状态本地化/紧凑标题与派生非截断后缀/启动器单滚防裁切/350px 编辑器冲突按钮折行与 Revert 清冲突/Git 无重命名筛选文案/HTML 相对 GET 表单拦截/终端搜索内联回底按钮，29/29 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-28-round26-harness-slices-da-dd-ports-18771-18785-audit-and-optimization.md)
- [OpenCorvus Harness 第二十五轮 Astra 实机深度审计（Slices CW–CZ，端口 18751–18765，Wave 173 后端 14 项 `[CLEAN]` 根因修复含定向取消 Worker 独立终态不消耗基础设施恢复预算/Panel 与 Task 统一重试请求头身份/内存与 PTY 及实例销毁空体校验/Mission 空分发可选 JSON 校验/项目与记忆及 RSI 与 LSP 及目录路由严格查询校验、Wave 174 桌面界面 16 项零 i18n 冲突修复含定时任务删除消歧/专家团卸载作用域/Mission 与选定任务和连续目标及产物置顶和 Quick Open 同名消歧/Squad Market 清空搜索保焦与徽章折行/侧边栏非截断后缀/热力图焦点环与零值对比度/CSV 保存未改邻格不误报冲突与表头防遮挡/窄分栏 CodeMirror 与终端搜索和 PDF Fit Page 高度预算，30/30 零冲突根治与可见 Chromium 实机截图复核）与源码优化方案](2026-12-28-round25-harness-slices-cw-cz-ports-18751-18765-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Catalog Read CLI Diagnostic / QuickNotes Identity Context / Stored Config Invalid 409 & Unified OpenAPI Conflict / PTY CreateFailedError 400 Schema / Attachment & Export Strict Query / Base64 & QuickNote Non-Blank OpenAPI Parity / DB Format Flag Conflict / Compaction Recovery Ordinary-Reply Boundary / HTTP SessionStart Instance Activity Lease / Hook-Modified Tool Effective Receipt / Daily Quota RetryInfo Short-Retry Guard / Clipped HTML Split Preview / Stable Filtered Requirement Code / Authoritative Context Meter Unattributed Prefix / Inline Model Discovery Feedback / Post-Delete Worktree Focus Restoration，Slices CW–CX + CW-2）源码优化与实机复验方案](2026-12-29-harness-slices-cw-cx-catalog-quicknote-config-error-pty-attachment-db-compaction-lease-hook-quota-editor-req-hud-discovery-worktree-audit.md)
- [OpenCorvus Harness 第二十四轮 Astra 实机深度审计（Slices CS–CV，端口 18731–18745，Wave 171 后端 25 项 `[CLEAN]` 根因修复含压缩跨度覆盖闭包/统一空可选 JSON 请求体中间件/单值请求头与幂等对齐/会话删除 409/压缩 `not_smaller` 重放对齐/严格查询与执行模式/原生控制流心跳、Wave 172 桌面界面 15 项零 i18n 冲突修复含归档永久删除消歧/单选与自定义文本共存/队列丢弃焦点交接/搜索与侧边栏任务消歧/紧凑 110% 与 125% Markdown 替换零溢出/目录跳转防过期读取/`viewBox` SVG 尺寸/短分屏 CSV 非遮挡分页/HTML 预览锚点与返回栈保活，40/40 零冲突根治与 15/15 可见 Chromium 实机截图复核）与源码优化方案](2026-12-28-round24-harness-slices-cs-cv-ports-18731-18745-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Worktree Project Registration / Session Fork Start Hook / CLI Discovery JSON Alias / MCP OpenAPI Schema Parity / Strict Memory, Squad & Sub-Resource Query Validation / Stats Decimal Parser / Phase-Bearing Interruption Recovery / Project-Memory Habit Guard Isolation / Continuous-Goal Chain Recovery & Explicit Resume / Empty-Stop Delivery Classification / Side Chat Short-Split Layout / Scheduled Provider Readiness / Evolution Gateway Return Focus / Space Inspector Persistence / 12-Color Theme-Aware Chart Palette，Slices CU–CV + CU-2）源码优化与实机复验方案](2026-12-28-harness-slices-cu-cv-worktree-registration-hooks-mcp-query-stats-recovery-goal-habit-empty-stop-workbench-audit.md)
- [OpenCorvus Harness 深度实机审计（Non-Git Worktree Automation Preflight & Permanent Failure / Strict Write-Route Query Validation / RFC 5545 Recurrence Parameter & VALUE Parity / Paused Automation Target Model Validation / Strict Automation Model & PTY Title OpenAPI Parity / CLI Config Boolean Flag Parity / Checkpoint-Owned Rewind Patch Boundary & Uncheckpointed Shell Completeness / Task Observation Session Anchor / Open Tool-Turn Delay Admission Continuity / Lossless Habit Guard Coverage Integrity / Split Terminal Focus-Toolbar Parity / Standalone Stacked Diff Views / Aligned Tree Artifact Chevron Rail / Short Split PDF Find Reveal / Git Review Colliding-Filename Disambiguation，Slices CS–CT + CS-2）源码优化与实机复验方案](2026-12-28-harness-slices-cs-ct-worktree-query-rrule-rewind-delay-habit-terminal-diff-tree-pdf-git-audit.md)
- [OpenCorvus 0.3.15 正式版发布](2026-12-28-release-0.3.15.md)
- [OpenCorvus Harness 第二十三轮 Astra 实机深度审计（Slices CO–CR，端口 18711–18725，Wave 169 后端 14 项洁净修复与 1 项洁净半部含单源会话删除去重广播/跨进程项目流/取消压缩上下文保全/空键名重复 JSON 检测/目录只读严格查询校验、Wave 170 界面 11 项代码修复与 1 项主线实机复验含 HTML 预览同文档锚点导航/Univer Rendered 生命周期门控/110% 窄分栏替换框/任务与邮箱重名消歧/时钟与挂载及归档跳转焦点交接，12/12 可见 Chromium 实机复核全绿）与源码优化方案](2026-12-28-round23-harness-slices-co-cr-ports-18711-18725-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Snapshot Root-Role Invariant / Session Create Replay 409 & OpenAPI Parity / Multi-Field Session Search / Markdown Dynamic Fence Export / Strict Message & History Paging Queries / Mission Recovery Habit-Guard Lineage / Crash-Durable Paid Step-Finish Parts / Interrupted Phase Classifier Parity / Discovery Provider Model Count Parity / Chart PNG Direct Blob Export / Cytoscape Label Bounds Refresh & Dark Concentric Selection Ring / Embedded CSV Single Scroll Owner / Expanded Provider Escape-to-Search / Opaque Mermaid Edge-Label Backing / Rounded Mission Card Focus Ring，Slices CO–CP + CO-2）源码优化与实机复验方案](2026-12-28-harness-slices-co-cp-import-replay-search-export-paging-recovery-habit-step-phase-chart-network-csv-provider-mermaid-mission-audit.md)
- [OpenCorvus Harness 第二十二轮 Astra 实机深度审计（Slices CK–CN，端口 18651–18665，Wave 167 后端 13 项含 P1 专家团密钥类型升迁防护与压缩快照空库恢复 `orderKey` 修复、Wave 168 界面 12 项含运行中 Mission 归档确认/焦点交接/紧凑 Markdown 分栏与搜索/HTML 预览返页聚焦/终端调整尺寸先于输入排序，25/25 零冲突根治及 13 图可见 Chromium 实机复核）与源码优化方案](2026-12-28-round22-harness-slices-ck-cn-ports-18651-18665-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Fork Replay Settled Selection / Automation Target Archive Disposition & OCV2 v36 Migration / Automation No-Op Revision Guard / Project Delete Dirty Worktree Guidance / Ledger CLI Dir Filter Help / Strict Pin Schema / OpenAPI Session Schema Parity / Continuous Goal Operator Budget Integrity / Side-Chat Inherited Prefix Immutability / Git Full-Version Diff Reader & Download / Split Dual-Editor Find Height / ViewBox-Only SVG Preview / Stacked Diff Spacer Removal / Adaptive Table Column Budgeting，Slices CK–CL + CK-2）源码优化与实机复验方案](2026-12-28-harness-slices-ck-cl-fork-replay-automation-archive-noop-patch-worktree-ledger-goal-budget-sidechat-diff-editor-svg-table-audit.md)
- [记忆整理复用会话模型解析与静默不可用契约方案](2026-12-28-memory-organizer-conversation-model-and-silent-unavailable.md)
- [OpenCorvus Harness 第二十一轮 Astra 实机深度审计（Slices CG–CJ，端口 18601–18615，Wave 165 后端 13 项含 P1 冷恢复权限归档/中止收敛与重复键校验、Wave 166 界面 13 项含统一设置草稿保留与 Kobalte 菜单焦点交接，26/26 零冲突根治及 13 图可见 Chromium 实机复核）与源码优化方案](2026-12-28-round21-harness-slices-cg-cj-ports-18601-18614-audit-and-optimization.md)
- [OpenCorvus 0.3.14 正式版发布](2026-12-28-release-0.3.14.md)
- [OpenCorvus Harness 深度实机审计（Project Registration Boundary / Strict Mission List & Skill Mounts / CLI Search Parity / Mission Bound-Task Retention / Cold-Recovered Permission Cancellation Settlement / Operator Steer Mailbox Attribution / Deleted Task Stream Termination / Expanded Document Quote Focus / Keyboard Vega Chart Inspection / Diagram Expand-Collapse Anchor / Code Caret Collapse Reveal / Narrow CSV Cancel Horizontal Restore / Live HTML Draft Indicator & Space Size Parity，Slices CG–CH + CG-2）源码优化与实机复验方案](2026-12-28-harness-slices-cg-ch-project-registration-strict-list-mounts-mission-retention-cold-cancel-mailbox-stream-workbench-audit.md)
- [OpenCorvus Harness 第二十轮 Astra 实机深度审计（Slices CC–CF，端口 18571–18584，Wave 163 后端 9 项含 P1 工作树墓碑持有泄漏/ACP 422 校验对齐与 Wave 164 界面 14 项零冲突根因修复及 14/14 可见 Chromium 实机复验）与源码优化方案](2026-12-28-round20-harness-slices-cc-cf-ports-18571-18584-audit-and-optimization.md)
- [OpenCorvus 0.3.13 正式版发布](2026-12-28-release-0.3.13.md)
- [Round 13 Astra 实机深度审计与源码优化方案（Slices AU–AX，端口 `18441`–`18445`，26 项 `[CLEAN]` 后端/SDK/界面根因全量根治含 OpenAPI/SDK/文档同步与 13 图双语明暗可见 Chromium 视觉复核）](2026-12-28-round13-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Bulk Delete Worktree Scope / Strict Sidebar Archive Delete / Persisted Memory Route Context / CLI Fork Title Parity / Provision Replay Conflict / Explicit File Glob Scope / Strict Automation Delete Query / Mission Table Archive Marker / Abort Terminal Settlement Stream Exit / Empty Drain Inbox Capability Publication / Paid-Step Interrupted Finalization Phase / Superseded Error Reconnect Notification / Orphaned Side-Chat Discovery / Mission Activity Cursor Goal & Usage Projection / OCV2 v35 Usage & Unmeasured Attempt Attribution / Goal Draft Composer Preservation / Split Contents Selection Alignment / Stacked Diff Find Reveal / Space Local Code Quote Disclosure / Schedule Incomplete Date Validation / Tree Search Retained Collapse / Timeline Show-Selected Label Bounds / Table Inspector Sticky Headers / Monthly Usage Tooltip Placement / Space Narrow Action Wrapping，Slices CC–CD + CC-2）源码优化与实机复验方案](2026-12-28-harness-slices-cc-cd-deletion-scope-archive-memory-fork-provision-glob-stream-inbox-recovery-workbench-audit.md)
- [Round 18 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BU–BX，端口 `18361`–`18365`，22/22 项 `[CLEAN]` 缺陷全量根治含 2 P1、二进制 SDK `parseAs: "blob"` 统一推导与 16 图双语明暗可见 Chromium 视觉复核，`BW-04`/`BW-07` 显式延期）](2026-12-28-round18-18361-astra-real-machine-audit-and-optimization.md)
- [Harness Slices BU & BV Astra 实机审计与源码优化方案（Round 19，9/9 项 `[CLEAN]` 缺陷零冲突根治含 1 High 终端焦点保护与 7 图可见 Chrome 实机视觉复核，`BU-01` 并发已修、`BU-04`/`BV-04` 显式延期）](2026-12-28-harness-slices-bu-bv-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十九轮 Astra 实机深度审计（Slices BY–CB，端口 18551–18564，Wave 156 后端 8 项与 Wave 157 界面 10 项零冲突根因修复及 10 图可见 Chromium 实机复验）与源码优化方案](2026-12-28-round19-harness-slices-by-cb-ports-18551-18564-audit-and-optimization.md)
- [Round 19（Slices BU–BX · 端口 18471–18474）Astra 实机全链路审计与根因优化记录（20 项 `[CLEAN]` 源码根因根治含 2 P1、闭环 Round 18 五项暂缓缺陷与双语明暗可见 Chromium 视觉复核）](2026-12-28-round19-slices-bu-bx-ports-18471-18474-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Gateway Page-Truncated Stats / Mission Closure Cursor / Superseded Continuous Goal Replay / Strict Task Event & Search Queries / File Write EntryIdentity / Windows Case-Only Rename Spelling / PTY Confirmed Geometry / OCV2 v34 Durable Unmeasured Attempt Accounting / Crash-Safe Reasoning Draft Checkpointing / Mission Stopped Task Turn Artifacts / Worktree Fork Deletion Disclosure / Memory Rollout Missing-Model Non-Looping / Quick Open Workspace Activation / Preview Find-Copy Alignment / Mission Card Distinguishing Suffix & Match Excerpt / Diagram Fit View Origin / Global Message Search & Unified Shortcuts / Top-Layer Popover Menu Boundary / Chart Unified Download Formats / Flat Ledger Narrow Project Legibility / Release Notes Match Excerpt，Slices BY–BZ + BY-2）源码优化与实机复验方案](2026-12-28-harness-slices-by-bz-gateway-cursor-goal-file-pty-accounting-stream-workbench-audit.md)
- [Harness Slices BS & BT Astra 实机审计与源码优化方案（Round 18，10/10 项 `[CLEAN]` 缺陷零冲突根治含 2 P1、解锁 `BQ-05` 与 6 图可见 Chrome 实机视觉复核，`BS-05`/`BT-04` 显式延期）](2026-12-28-harness-slices-bs-bt-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十八轮 Astra 实机深度审计（Slices BU–BX，端口 18531–18544，15 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案](2026-12-28-round18-harness-slices-bu-bx-ports-18531-18544-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Stale Archive Delete / Task Preflight Side Effects / Global Chat Start Atomicity / Browser Stale Tab Takeover / Task Binding 500s / Global Chat Retention Parity / Strict Automation History Filters / LSP Lookup Availability / Task Cancel Open Reasoning Part / Cold Recovery Dead Standby Owners / Conversation ZIP Artifact Records / Usage Project Attribution OCV2 v33 / Interrupted Attempt Usage Visibility / Preview Bold Target / Closed Tab Rename Remap / Web-Safe New Chat Shortcut / Peak Heatmap Focus / Heatmap Tooltip Placement / Automation Blank Prompt Feedback / Mermaid Pie Palette / Flat Sidebar Heading，Slices BO–BP + BO-2）源码优化与实机复验方案](2026-12-28-harness-slices-bo-bp-retention-preflight-browser-recovery-usage-workbench-audit.md)
- [OpenCorvus 第二十九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 153–157）](2026-12-28-round29-systemic-coherence-audit-and-consolidation.md)
- [Round 17 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BQ–BT，端口 `18351`–`18355`，32/32 项 `[CLEAN]` 缺陷全量根治含 6 P1、上游 SSE 实时流根因修复与 18 图双语明暗可见 Chromium 视觉复核）](2026-12-28-round17-18351-astra-real-machine-audit-and-optimization.md)
- [Round 18（Slices BQ–BT · 端口 18451–18454）Astra 实机全链路审计与根因优化记录（21 项 `[CLEAN]` 源码根因根治含 5 P1 + 5 图双语明暗可见 Chromium 视觉复核）](2026-12-27-round18-slices-bq-bt-ports-18451-18454-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十七轮 Astra 实机深度审计（Slices BQ–BT，端口 18511–18524，10 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案](2026-12-27-round17-harness-slices-bq-bt-ports-18511-18524-audit-and-optimization.md)
- [Harness Slices BQ & BR Astra 实机审计与源码优化方案（Round 17，14/15 项 `[CLEAN]` 缺陷零冲突根治含 2 P1 + 8 图可见 Chrome 视觉验收，`BQ-05` 显式延期）](2026-12-28-harness-slices-bq-br-astra-audit-and-optimization.md)
- [Round 17（Slices BM–BP · 端口 18431–18435）Astra 实机全链路审计与根因优化记录（15 项 `[CLEAN]` 源码根因根治 + 双语明暗可见 Chromium 视觉复核）](2026-12-27-round17-slices-bm-bp-ports-18431-18435-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计（Slices BM–BP，端口 18091–18104，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](2026-12-27-round16-harness-slices-bm-bp-ports-18091-18104-audit-and-optimization.md)
- [Round 16 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BM–BP，端口 `18341`–`18345`，35/35 项 `[CLEAN]` 缺陷全量根治含 3 P1 与 16 图双语明暗可见 Chromium 视觉复核）](2026-12-27-round16-18341-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十八轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 148–152）](2026-12-28-round28-systemic-coherence-audit-and-consolidation.md)
- [Harness Slices BK–BL Astra 实机深度审计与源码根因修复记录（14/14 项确证缺陷零冲突全量根治，含通道重放归属与 OpenAPI 查询参数错误横向审计及 10 图可见 Chrome 视觉验收）](2026-12-27-harness-slices-bk-bl-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Continuous Goal Exhausted Ingress / Expert Squad Upgrade Config / Skill Path UTF-8 & Frontmatter / RSI Retryability / Cold Permission Reply Latency / Question Idempotent Replay / Worktree Fork Provenance / Space Standalone Archive / Squad Market Scope / Unsaved Draft Keep-Editing / Fork Pending Feedback / Narrow Markdown Split / Space Pin Dark Contrast / Provider Expand Scroll-Focus / Mission Request Snippet / Evolution Save Focus，Slices BM–BN + BM-2）源码优化与实机复验方案](2026-12-28-harness-slices-bm-bn-task-permission-question-squad-skill-rsi-space-workbench-audit.md)
- [OpenCorvus Harness 第十五轮 Astra 实机深度审计（Slices BI–BL，端口 18071–18084，21 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](2026-12-27-round15-harness-slices-bi-bl-ports-18071-18084-audit-and-optimization.md)
- [Round 15 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BI–BL，端口 `18331`–`18335`，36/36 项 `[CLEAN]` 缺陷全量根治含 2 P1 与 26 图双语明暗可见 Chromium 视觉复核）](2026-12-27-round15-18331-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计与源码优化方案（Slices BI–BL，端口 18411–18415，28/30 项核心根因根治含 4 P1 与双语明暗可见 Chromium 全量复验）](2026-12-27-round16-slices-bi-bl-ports-18411-18415-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 143–147）](2026-12-27-round27-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Project Icon Override & Strict Patch / File Mutation Timeout Receipt Reconciliation / Embed Browser Fit Viewport Reactivity / Scheduled Provider Partial Warning / Chinese Timeline Axis Formatting / Independent Stopped User Turn Boundaries，Slices BI–BJ + BI-2 6 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-bi-bj-project-file-preview-provider-timeline-turn-audit.md)
- [Harness Slices BI–BJ Astra 实机深度审计与源码根因修复记录（12/13 项确证缺陷零冲突根治，含归档会话边界与并发压缩收敛横向审计及 9 图可见 Chrome 视觉验收）](2026-12-27-harness-slices-bi-bj-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十四轮 Astra 实机深度审计（Slices BE–BH，端口 18051–18064，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案](2026-12-27-round14-harness-slices-be-bh-ports-18051-18064-audit-and-optimization.md)
- [Round 14 — OpenCorvus Harness 实机审计与系统性架构优化（Slices BE–BH，端口 `18321`–`18325`，43/43 项 `[CLEAN]` 缺陷全量根治与 21 图双语明暗可见 Chromium 视觉复核）](2026-12-27-round14-18321-astra-real-machine-audit-and-optimization.md)
- [Harness Slices BG–BH Astra 实机深度审计与源码根因修复记录（13/13 项全量零冲突根治，含 3 P1、系统性队列收敛横向审计与 9 图可见 Chrome 视觉验收）](2026-12-27-harness-slices-bg-bh-astra-audit-and-optimization.md)
- [OpenCorvus 第二十六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 138–142）](2026-12-27-round26-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Build Cancellation / Windows File Path Wire Identity / Task Preflight Errors / Operator Stop Attention & Diagnostics / CLI Tree Limit / QuickNote Duplicate Errors / Artifact Modal Backdrop / Schedule Delete Focus / Browser Bookmark Start URL / Candlestick Fit Layout / Terminal Snippet Focus，Slices AS–AT 11 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-as-at-cancellation-files-modal-focus-audit.md)
- [OpenCorvus Harness 第十三轮 Astra 实机深度审计（Slices AW–AZ，端口 18031–18044，20 项确证缺陷 / 18 项零冲突根治）与源码优化方案](2026-12-27-round13-harness-slices-aw-az-ports-18031-18044-audit-and-optimization.md)
- [Round 13 — OpenCorvus Harness 实机审计与系统性架构优化（Slices AS–AV，端口 `18291`–`18295`，46/46 项 `[CLEAN]` 缺陷全量根治含 OCV2 v32 迁移与 11 图可见 Chromium 视觉复核）](2026-12-27-round13-18291-astra-real-machine-audit-and-optimization.md)
- [Harness Slices AW–AX Astra 实机深度审计与源码根因修复记录（15/15 项零冲突根治，含 1 P1 与 11 图可见 Chrome 视觉验收）](2026-12-27-harness-slices-aw-ax-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第十二轮 Astra 实机深度审计（Slices AS–AV，端口 18011–18024，23 项确证缺陷 / 17 项零冲突根治与 9 项可见 Chromium 视觉复核）与源码优化方案](2026-12-27-round12-harness-slices-as-av-ports-18011-18024-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AS–AT，12/12 项确证缺陷全量零冲突根治含可见有头 Chrome 13 图视觉复核）源码优化与复验方案](2026-12-27-harness-slices-as-at-astra-audit-and-optimization.md)
- [OpenCorvus 第二十五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 133–137）](2026-12-27-round25-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 128–132）](2026-12-27-round24-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度审计（Slices AK–AN，端口 17991–18004，46 项确证缺陷 / 32 项零冲突根治与 10 项可见 Chromium 视觉复核）与源码优化方案](2026-12-27-round11-harness-slices-ak-an-ports-17991-18004-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AO–AP，13 项确证缺陷 / 12 项零冲突根治含 1 P1）源码优化与复验方案](2026-12-27-harness-slices-ao-ap-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Provider Auth Prompts & Execute / Archived Session Error Contracts / Attachment Variant Vocabulary / Canonical SessionID Boundaries / Session Update Title Schema / Terminal Clear Focus / Provider Discovery Inventory / SideChat & Main Scroll Overflow / Empty Squad ZIP Localization / Squad Market & Mailbox Focus / Mailbox Markdown Preview，Slices AQ–AR 13 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-aq-ar-provider-session-scroll-focus-audit.md)
- [OpenCorvus Harness 深度实机审计（Panel Task Binding / ACP Protocol / Expert Squad Namespace / RSI Workspace Verifier / Trace Focus / Worktree Actions / SideChat Scroll / Rollout Focus / Git Drawers / Gateway Notes / Document Find，Slices AO–AP 15 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-ao-ap-acp-panel-rsi-workbench-audit.md)
- [Round 12 — OpenCorvus Harness 实机审计与系统性架构优化（Slices AO–AR，端口 `18281`–`18285`，39/39 项 `[CLEAN]` 缺陷全量根治与可见 Chromium 视觉复核）](2026-12-27-round12-18281-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 123–127）](2026-12-27-round23-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（Blank Prompt / Ledger CLI & Pin / Task Snapshot Space / Artifact-Read / Review Focus & Badge / Settings Focus & Suspense，Slices Y–Z 18 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-y-z-mission-artifacts-review-settings-audit.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度审计（Slices AG–AJ，端口 17971–17984，37 项活跃独立缺陷 / 30 项零冲突根治）与源码优化方案](2026-12-27-round10-harness-slices-ag-aj-ports-17971-17984-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AG–AH，14 项确证缺陷 / 13 项零冲突根治）源码优化与复验方案](2026-12-27-harness-slices-ag-ah-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Sidebar Search / Proxy 400 / Mailbox / Global Automations / Heavy Viewers & Table UX，Slices W–X 10 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-w-x-search-mailbox-automation-viewers-audit.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度审计（Slices AG–AJ，端口 18141–18145，33 项确认缺陷 / 32 项零冲突根治与 14 项实机视觉复核）源码优化方案](2026-12-27-round10-harness-slices-ag-aj-ports-18141-18145-audit-and-optimization.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度测试（Slices AK–AN，端口 18271–18275，25/25 项 `[CLEAN]` 实证缺陷全量根治）与源码根因优化方案](2026-12-27-round11-18271-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第十轮 Astra 实机深度测试（Slices AG–AJ，端口 18261–18265，32 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案](2026-12-27-round10-18261-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus 第二十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 118–122）](2026-12-27-round22-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 第十一轮 Astra 实机深度审计（Slices AK–AN，端口 18151–18155，30/30 项确认缺陷全量零冲突根治与 15 项可见 Chromium 实机视觉复核）源码优化方案](2026-12-27-round11-harness-slices-ak-an-ports-18151-18155-audit-and-optimization.md)
- [OpenCorvus Harness 第十二轮 Astra 实机深度审计（Slices AO–AR，端口 18161–18165，32 项确认缺陷 / 30 项零冲突根治 + 1 项并发收敛实机复核与 15/15 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round12-harness-slices-ao-ar-ports-18161-18165-audit-and-optimization.md)
- [OpenCorvus Harness 第十三轮 Astra 实机深度审计（Slices BA–BD，端口 18171–18180，29 项确认缺陷 / 28 项零冲突根治与 13/13 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round13-harness-slices-ba-bd-ports-18171-18180-audit-and-optimization.md)
- [OpenCorvus Harness 第十四轮 Astra 实机深度审计（Slices BE–BH，端口 18181–18190，22/22 项确认缺陷全量零冲突根治含 1 P1 与 15/15 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round14-harness-slices-be-bh-ports-18181-18190-audit-and-optimization.md)
- [OpenCorvus Harness 第十五轮 Astra 实机深度审计（Slices BI–BL，端口 18191–18200，22 项确认缺陷 / 19 项零冲突根治含 1 P1 与 10/10 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round15-harness-slices-bi-bl-ports-18191-18200-audit-and-optimization.md)
- [OpenCorvus Harness 第十六轮 Astra 实机深度审计（Slices BM–BP，端口 18201–18210，25 项确认缺陷 / 23 项根因收敛含 1 P0 + 3 P1 与 16/16 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round16-harness-slices-bm-bp-ports-18201-18210-audit-and-optimization.md)
- [OpenCorvus Harness 第十七轮 Astra 实机深度审计（Slices BQ–BT，端口 18211–18220，22 项核查 / 15 项零冲突根因修复含 2 P1 与 12/12 可见 Chromium 视觉验收）源码优化方案](2026-12-27-round17-harness-slices-bq-bt-ports-18211-18220-audit-and-optimization.md)
- [OpenCorvus Harness 第十八轮 Astra 实机深度审计（Slices BU–BX，端口 18221–18230，32 项独立缺陷 / 21 项零冲突根因修复含 2 P1 与 18/18 可见 Chromium 视觉验收）源码优化方案](2026-12-28-round18-harness-slices-bu-bx-ports-18221-18230-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 17931–17944，29 项独立确证缺陷 / 24 项零冲突根治）与源码优化方案](2026-12-27-round9-harness-slices-ac-af-ports-17931-17944-audit-and-optimization.md)
- [Round 12 Astra 实机深度审计与源码优化方案（Slices AQ–AT + `AO-09` 补验，端口 18431–18435，39 项确认缺陷零碰撞根治 + 16/16 Overlay 与 17 图可见 Chromium 视觉复核）](2026-12-27-round12-astra-real-machine-audit-and-optimization.md)
- [Round 11 Astra 实机深度审计与源码优化方案（Slices AM–AP，端口 18421–18425，43 项确认缺陷全链路收敛与 20+ 张可见 Chromium 视觉复核）](2026-12-27-round11-astra-real-machine-audit-and-optimization.md)
- [Round 10 Astra 实机深度审计与源码优化方案（Slices AI–AL，端口 18411–18415，37 项零碰撞根治与 20 项实机视觉复核）](2026-12-27-round10-astra-real-machine-audit-and-optimization.md)
- [Round 9 Astra 实机深度审计与源码优化方案（Slices AE–AH + V-05/Y-13，端口 18311–18315，33 项零碰撞根治）](2026-12-27-round9-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（MCP / Channels / LSP / Cursor Contracts / Workbench UI，Slices U–V 13 项确认缺陷 + 横向根治）源码优化与实机复验方案](2026-12-27-harness-slices-u-v-mcp-channel-goal-workbench-audit.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AE–AF，15 项确证项 / 14 项根因整改）源码优化与复验方案](2026-12-27-harness-slices-ae-af-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度测试（Slices AC–AF，端口 18241–18245，48 项实证缺陷 / 44 项零冲突根治）与源码根因优化方案](2026-12-27-round9-18241-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 18131–18135，36 项独立缺陷 / 31 项零冲突根治）与源码优化方案](2026-12-27-round9-harness-slices-ac-af-ports-18131-18135-audit-and-optimization.md)
- [Round 8 Astra 实机深度审计与源码优化方案（Slices Y–AB + Round 7 已解锁项，端口 17901–17905）](2026-12-27-round8-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices AC–AD + 解锁 `T-01`/`P-05` 自定义斜杠命令，20 项确证缺陷 / 18.75 项零冲突根治）源码优化与复验方案](2026-12-27-harness-slices-ac-ad-astra-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（PTY / Search / Stats / Review / Permission / Terminal / RSI / Space / Mailbox，Slices S–T 13 项确认缺陷）源码根因优化与实机复验方案](2026-12-27-harness-slices-s-t-pty-search-review-permission-ui-audit.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 17911–17917，43 项确证缺陷 / 35 项零冲突根治）与源码优化交付方案](2026-12-27-round8-harness-slices-y-ab-ports-17911-17917-audit-and-optimization.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 18121–18125，34 项核验项 / 25 项根治）与源码优化交付方案](2026-12-27-round8-harness-slices-y-ab-ports-18121-18125-audit-and-optimization.md)
- [OpenCorvus Harness 第八轮 Astra 实机深度测试（Slices Y–AB，端口 17951–17955，44 项实证缺陷 / 31 项零冲突根治）与源码根因优化方案](2026-12-27-round8-slices-y-ab-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices S–T + P-05/P-08 解锁复核，17 项确认缺陷 / 16 项零冲突根治）源码优化与复验方案](2026-12-27-harness-slices-st-astra-audit-and-optimization.md)
- [OpenCorvus Harness 第七轮 Astra 实机深度测试（Slices U–X，41 项实证缺陷 / 40 项独立根因 / 35 项零冲突根治）与源码根因优化方案](2026-12-27-round7-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（Permissions / Compaction / Worktree / Artifact Space / Clean UI，Slices Q–R 16 项确认缺陷）源码根因优化与实机复验方案](2026-12-27-harness-slices-q-r-runtime-worktree-ui-audit-and-optimization.md)
- [OpenCorvus 第二十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 113–117）](2026-12-27-round21-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 108–112）](2026-12-27-round20-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二十轮全仓系统性边界权威收敛与历史债治理方案（Waves 107–111）](2026-12-27-round20-systemic-boundary-authority-consolidation.md)
- [OpenCorvus 跨层系统性架构一致性审计、裁决与收敛治理方案（Round 20 · Waves 107–111）](2026-12-27-round20-cross-layer-coherence-and-architecture-reconciliation.md)
- [OpenCorvus Harness 第六轮 Astra 实机深度测试（Slices Q–T，46 项实证缺陷 / 44 项独立根因 / 38 项零冲突根治）与源码根因优化方案](2026-12-26-round6-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices O–P + 5 项 M–N 解锁遗留，21 项确认缺陷 / 19 项零冲突根治）源码优化与复验方案](2026-12-26-harness-slices-op-astra-audit-and-optimization.md)
- [OpenCorvus 第十九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 102–107）](2026-12-27-round19-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus Harness 深度实机审计（CLI / Continuous Goal / Hooks / Workbench，Slices O–P 27 项确认缺陷）源码根因优化与实机复验方案](2026-12-26-harness-slices-o-p-cli-goal-workbench-audit-and-optimization.md)
- [OpenCorvus Harness 第五轮 Astra 实机深度测试（Slices M–P，62 项新缺陷 / 50 项零冲突根治）与源码根因优化方案](2026-12-26-round5-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 深度实机审计（RSI / Memory / Mission / Workbench，Slices K–L 24 项确认缺陷）源码根因优化与实机复验方案](2026-12-26-harness-rsi-memory-mission-workbench-audit-and-optimization.md)
- [OpenCorvus v0.3.12 十七轮实机审计（271 项缺陷）对账与分批根因整改方案](2026-12-26-v0-3-12-harness-271-audit-reconciliation-and-remediation.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices M–N + 6 项 K–L 遗留 + M-12，29 项确认缺陷 / 24 项零冲突根治）源码优化与复验方案](2026-12-26-harness-slices-m-n-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 双切片实机深度审计（Slices K–L，23 项确认缺陷 / 17 项零冲突根治）源码优化与复验方案](2026-12-26-harness-slices-k-l-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 第四轮 Astra 实机深度测试（Slices I–L，54 项新缺陷）与源码根因优化方案](2026-12-26-round4-astra-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness Round 18 实机深度审计（Slices BQ–BT，6/6 项零碰撞根治含筛选表格追加行显露与直编/Markdown 标题下拉焦点保持/非活跃标签与弹窗延迟 LSP 悬浮抑制/产物空间全量 URL 持久化/演示文稿展开首焦与跨断点焦点保护/全屏拒绝优雅反馈及 14 图双语可见 GUI 复验）记录](2026-12-28-real-machine-audit-round18-remediation.md)
- [OpenCorvus Harness Round 17 实机深度审计（Slices BM–BP，5/5 项零碰撞根治含 1 项 P1 终端启动期输入缓冲与 ConPTY 预提示符捕获/项目代理草稿隔离/CSV 整表复制/Jupyter `.ipynb` 预览及 16 图双语可见 GUI 复验）记录](2026-12-28-real-machine-audit-round17-remediation.md)
- [OpenCorvus Harness Round 16 实机深度审计（Slices BI–BL，5/5 项零碰撞根治含 4 项 P2 与复验拦截 P0 启动崩溃及 14 图双语可见 GUI 复验）记录](2026-12-27-real-machine-audit-round16-remediation.md)
- [OpenCorvus Harness Round 15 实机深度审计（Slices BE–BH，7/7 项新增确认缺陷全量零碰撞根治含 3 项 P2 与双语可见 GUI 7 图复验）记录](2026-12-27-real-machine-audit-round15-remediation.md)
- [OpenCorvus Harness Round 14 实机深度审计（Slices BA–BD，6/6 项零碰撞活跃缺陷全量根治 + 1 项顺延 OpenAPI 契约）与双语可见 GUI 复验记录](2026-12-27-real-machine-audit-round14-remediation.md)
- [OpenCorvus Harness Round 13 实机深度审计（Slices AW–AZ，6/6 项新增确认缺陷全量零碰撞根治含 1 项 P1）与双语可见 GUI 复验记录](2026-12-27-real-machine-audit-round13-remediation.md)
- [OpenCorvus Harness Round 12 实机深度审计（Slices AS–AV，5 项新增发现 / 4 项零碰撞源码根治 + 1 项并行任务已覆盖）与双语可见 GUI 复验记录](2026-12-27-real-machine-audit-round12-remediation.md)
- [OpenCorvus Harness Round 11 实机深度审计（Slices AO–AR，7 项新增确认缺陷全量零碰撞根治）与双语可见 GUI 复验记录](2026-12-27-real-machine-audit-round11-remediation.md)
- [OpenCorvus Harness Round 10 实机深度审计（Slices AK–AN，8 项新增发现 / 7 项源码零碰撞根治 + 1 项已证上游限制）与实机复验记录](2026-12-27-real-machine-audit-round10-remediation.md)
- [OpenCorvus Harness Round 9 实机深度审计（Slices AG–AJ，7 项新增发现与零碰撞根因整改）源码优化与复验方案](2026-12-27-real-machine-audit-round9-remediation.md)
- [OpenCorvus Harness Round 8 实机深度审计（Slices AC–AF，8 项新增缺陷含 1 项 P1）源码根因整改与复验方案](2026-12-27-real-machine-audit-round8-remediation.md)
- [OpenCorvus Harness Round 7 实机深度审计（Slices U–X，5 项新增缺陷含 1 项 P1）源码根因整改与复验方案](2026-12-26-real-machine-audit-round7-remediation.md)
- [OpenCorvus Harness Round 6 实机深度审计（Slices Q–T，12 项新增缺陷）源码根因整改与复验方案](2026-12-26-real-machine-audit-round6-remediation.md)
- [OpenCorvus Harness Round 5 实机深度审计（8 项新增缺陷）源码根因整改与复验方案](2026-12-26-real-machine-audit-round5-remediation.md)
- [OpenCorvus Harness Round 4 实机深度审计（8 项新增缺陷）源码根因整改与复验方案](2026-12-26-real-machine-audit-round4-remediation.md)
- [OpenCorvus Harness 核心执行引擎、CLI 与产物空间双切片实机审计（26 项缺陷）源码根因优化与复验方案](2026-12-26-harness-execution-cli-space-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 实机深度审计（Slices I–J，41 项确认缺陷）源码根因优化与实机复验方案](2026-12-26-harness-slices-i-j-real-machine-audit-and-optimization.md)
- [OpenCorvus Harness 安装版两轮实机测试（93 项缺陷）源码根因整改与实机复验方案](2026-12-26-real-machine-audit-remediation.md)
- [Round 18 Systemic Coherence Audit and Consolidation Plan (`2026-12-26`)](2026-12-26-round18-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 92–96）](2026-12-26-round17-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 87–91）](2026-12-26-round16-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 82–86）](2026-12-26-round15-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 77–81）](2026-12-26-round14-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 0.3.12 正式版发布](2026-12-26-release-0.3.12.md)
- [折叠态工具行移除外挂来源串与 `SourceParts` 排版清理方案](2026-12-26-hide-collapsed-tool-sources-and-clean-source-rows.md)
- [Artifact Space（产物空间）跨会话聚合展示多阶段交付方案](2026-12-26-artifact-space-phased-delivery.md)
- [方向 A 配色层级重构与消息流工具状态降噪方案（黑白建筑基调 + 信号蓝活跃态）](2026-12-26-color-hierarchy-and-tool-status-redesign.md)
- [将 Skills & Squads（技能与专家团）移入输入框 `+` 菜单方案](2026-12-26-composer-references-in-plus-menu.md)
- [推理强度（Reasoning Effort / `variant`）全链路补齐方案](2026-12-26-reasoning-effort-setting.md)
- [Windows 启动即报 `WorkspaceLocationError`（过期 `workspaceTaskID` 持久指针自愈与同项目/删除清理）根因修复方案](2026-12-25-stale-workspace-task-startup-recovery.md)
- [OpenCorvus 0.3.11 正式版发布](2026-12-25-release-0.3.11.md)
- [OpenCorvus 第十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 72–76）](2026-12-25-round13-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 67–71）](2026-12-25-round12-systemic-coherence-audit-and-consolidation.md)
- [真实浏览器免插件直连卡死根因修复（过滤式 `NativeCdpBridge`）与右侧「浏览器」面板按需显示重构方案](2026-12-24-native-cdp-bridge-and-browser-panel-redesign.md)
- [OpenCorvus 0.3.10 正式版发布](2026-12-24-release-0.3.10.md)
- [自定义模型上下文/输出上限配置、发现提取与输出截断修复方案](2026-12-24-custom-model-limits-and-output-cap.md)
- [未声明上下文长度自定义模型的 Memory Organizer 与 HUD 运行预算回退修复方案](2026-12-24-unknown-model-context-budget-fallback.md)
- [Chrome / Edge 144+ 原生免插件直连、主线 CI 失败根因修复与 OpenCorvus 0.3.9 正式版发布](2026-12-24-native-remote-debugging-ci-fixes-and-release-0.3.9.md)
- [真实浏览器插件傻瓜式安装、零学习成本使用与安装路径可靠性根因修复方案](2026-12-24-foolproof-browser-extension-install-and-usage.md)
- [OpenCorvus 0.3.8 正式版发布](2026-12-24-release-0.3.8.md)
- [数据库升级防卡死、声明式派生自愈与用户友好恢复体系架构改造方案（Astra 分里程碑实施与验收）](2026-12-24-database-upgrade-resilience-and-recovery-astra.md)
- [Windows 跨权限 PID 复用导致过期进程归属锁死（`unknown_live`）根因修复方案](2026-12-24-windows-pid-reuse-system-process-liveness.md)
- [官网 Demo 全面替换为多领域真实自进化（RSI）视频演示方案](2026-12-23-website-rsi-domain-demos.md)
- [OpenCorvus 自进化（RSI）二期根因修复方案：大规模吞吐、大候选审查闭环、生命周期治理与跨端一致性（Wave 2）](2026-12-23-rsi-wave2-scalability-reliability-review-fixes.md)
- [OpenCorvus 自进化（RSI）可靠性、规模可扩展性与架构扩展性深度根因修复方案](2026-12-23-rsi-reliability-scalability-extensibility-hardening.md)
- [OpenCorvus 0.3.7 正式发布](2026-12-23-release-0.3.7.md)
- [OpenCorvus 第三轮文献对标深度审计与根因修复方案（Wave 6：流截断终态收敛 / 重放与缓存 / MCP 校验 / 无状态隐私 / 计费一致性 + 桌面与浏览器安全加固）](2026-12-23-wave6-literature-audit-remediation.md)
- [OpenCorvus 第二轮文献对标深度审计与根因修复方案（Wave 5：Provider 与浏览器/桌面安全深度加固）](2026-12-23-wave5-literature-audit-remediation.md)
- [OpenCorvus 文献对标深度审计与全链路缺陷根因修复方案（Wave 4）](2026-12-23-literature-audit-provider-and-cua-remediation.md)
- [统一左下角 Provider 发现提醒与浏览器插件安装提醒为单一卡片体系方案](2026-12-23-unified-bottom-left-notice-card-system.md)
- [OpenCorvus CUA 对齐 Codex 短板与全协议 LLM Provider（含 OpenCode `46db28b` 对齐）架构升级方案](2026-12-23-cua-codex-parity-and-protocol-first-provider-architecture.md)
- [安装 OpenCorvus 后主动提示用户安装真实浏览器插件方案](2026-12-23-proactive-browser-extension-install-prompt.md)
- [DeepSeek Flash（`deepseek/deepseek-flash`）工具结果多模态图片传输根因修复与 Browser / Desktop Use 端到端实测方案](2026-12-23-deepseek-flash-multimodal-tool-images.md)
- [全界面冗余边线治理与右侧停靠栏（Right Dock）SOTA 功能区布局重构方案](2026-12-23-borderless-ui-and-sota-right-dock.md)
- [`v0.3.6`（`fc2b39145`）第十九轮 `QueueDock` 驻留队列暂停/编辑锁/一键恢复、分屏双 PTY 终端与搜索、GUI 创建分支与 `Branch` 差异 `Ask AI`、编辑器大纲/多文件 `Save all`/脏标签离开确认、`QuotationChip` 划词引用与置顶及 `110%` 舒适深色 `1280×800` 端到端验证方案](2026-12-22-v0-3-6-round19-parked-queue-split-pty-branch-diff-outline-save-all-quotation-110-dark-e2e.md)
- [`v0.3.6`（`01a0af2c7`）第十八轮多模态图片上传与实机识图、`QueueDock` Steer 实时插队、PDF/ZIP/HTML/CSV 预览与表格行内编辑、指令面板与会话归档恢复、定时任务 CRUD、用量/记忆/自进化设置面及 `1280×720` 笔记本视口端到端验证方案](2026-12-22-v0-3-6-round18-multimodal-steer-pdf-zip-html-csv-palette-archive-scheduled-usage-1280x720-e2e.md)
- [`v0.3.6`（`fa234c6ce`）第十七轮流式排队行内编辑/重排/中止恢复、实时 PTY 终端与内置浏览器预览、文件树 `+ New` 增删改与磁盘冲突对比、产物右栏停靠与 GUI 提交及冷重启持久化与 90% 紧凑深色端到端验证方案](2026-12-22-v0-3-6-round17-queue-edit-reorder-abort-pty-browser-explorer-conflict-commit-cold-restart-compact-dark-e2e.md)
- [`v0.3.6`（`4b4c1e6a9`）第十六轮收官六大未测交互产物（含 3D GLB）、斜杠命令 `/side` 与 `/fork` 谱系、双编辑器分屏、文件树增删改与 JSON 树、运行中排队编辑、更新日志与多主题缩放端到端验证方案](2026-12-22-v0-3-6-round16-final-6-artifacts-model3d-sidechat-fork-split-explorer-queue-release-notes-themes-e2e.md)
- [`v0.3.6`（`2d8fe43e6`）第十五轮多步任务草稿与看板、持续目标、六大未测重型产物渲染器、Markdown 双栏编辑、Git 历史/储藏与收件箱深色回归端到端验证方案](2026-12-22-v0-3-6-round15-mission-draft-kanban-goal-heavy-artifacts-markdown-git-stash-mailbox-dark-e2e.md)
- [`v0.3.6`（`1ab71101b`）第十四轮权限拒绝/永久放行与撤销、交互提问与四大重型产物渲染器、Office 三件套预览、全局搜替、Git 块级暂存与真实 Mission 多代理编排端到端验证方案](2026-12-22-v0-3-6-round14-ask-reject-always-heavy-artifacts-office-search-hunk-mission-e2e.md)
- [`v0.3.6`（`123465a7d`）第十三轮实时权限审批、表格/图表与全屏顶层展开、CSV/HTML/ZIP 预览与编辑、对话生命周期、定时任务与剩余设置面端到端验证方案](2026-12-22-v0-3-6-round13-permission-ask-table-chart-expand-csv-html-zip-lifecycle-scheduled-settings-e2e.md)
- [`v0.3.6`（`6f07fea4d`）第十二轮运行中排队与中止、富交互产物、Git 分支与暂存、编辑器冲突对比、PDF/浏览器预览及专家团市场中文化深色端到端验证方案](2026-12-22-v0-3-6-round12-queue-abort-rich-artifacts-git-branch-stash-editor-conflict-pdf-market-zh-dark-e2e.md)
- [`v0.3.6`（`bfc3f8d13`）第十一轮安全边界实测、多模态附件、侧边对话与分屏、交互终端、Git 流式提交、引用/搜索/资源管理器增删改及遥测弹层端到端验证方案](2026-12-22-v0-3-6-round11-attachments-sidechat-terminal-git-vcs-mentions-hud-e2e.md)
- [`v0.3.6`（`263393934`）第十轮多项目隔离、快速打开与富媒体文档预览、上下文压缩与会话回退、深色主题全设置页及窄屏响应式端到端验证方案](2026-12-22-v0-3-6-round10-dual-project-quickopen-rich-previews-compaction-revert-dark-responsive-e2e.md)
- [`v0.3.6`（`16845636a`）第九轮多操作系统权限实测、交互式产物、并行子代理、分支导出、记忆用量及 RSI 与专家团端到端验证方案](2026-12-22-v0-3-6-round9-permission-hardening-artifacts-subagents-fork-memory-usage-rsi-squad-e2e.md)
- [`v0.3.6`（`20c9dbd84`）第八轮两级工具展开、多题多选与跳过提问、全局搜替与差异审阅、归档恢复删除及简体中文浅色主题端到端验证方案](2026-12-22-v0-3-6-round8-two-level-disclosure-multi-question-search-replace-archive-and-zh-light-e2e.md)
- [对话流工具执行情况两级展开方案](2026-12-22-two-level-tool-execution-disclosure.md)
- [多操作系统权限安全全链路深度审计、根因修复与全面测试方案](2026-12-22-comprehensive-multi-os-permission-audit-and-deep-testing.md)
- [多操作系统存储、通知与系统隐私权限审计及根因修复方案](2026-12-22-multi-os-storage-notification-and-system-permissions.md)
- [多操作系统（OS）权限配置审计与根因修复方案](2026-12-22-multi-os-permission-configuration-audit-and-fixes.md)
- [`v0.3.6`（`f09624caa`）第七轮任务看板、定时自动化、交互提问与拒批恢复、编辑器对比及冷重启队列/目标恢复端到端验证方案](2026-12-22-v0-3-6-round7-mission-board-automations-questions-editor-compare-and-cold-recovery-e2e.md)
- [`v0.3.6`（`3769f22bc`）第六轮流式中断、队列高阶编辑、引用与侧聊、实时终端、权限审批与双会话并发端到端验证方案](2026-12-22-v0-3-6-round6-abort-queue-sidechat-terminal-permissions-and-concurrency-e2e.md)
- [`v0.3.6`（`d3a27d86b`）第五轮并发排队、Worktree 分叉、附件上传、HUD 弹层与多模块真实 OpenAI 端到端验证方案](2026-12-22-v0-3-6-round5-concurrency-worktree-attachments-and-hud-e2e.md)
- [`v0.3.6`（`78172c5d2`）第四轮深度交互面、多模块真实 OpenAI 算法与冷重启恢复端到端验证方案](2026-12-22-v0-3-6-round4-deep-interactive-and-recovery-e2e.md)
- [`v0.3.6`（`36efe9329`）深度全表面可见桌面端 GUI 与真实 OpenAI 算法端到端验证方案](2026-12-22-v0-3-6-deep-surface-and-algorithm-e2e-verification.md)
- [Post-Wave 66（v0.3.5 / `e4b302346`）全链路算法与可见桌面端 GUI 端到端验证与缺陷修复方案](2026-12-22-post-wave66-v0-3-5-e2e-gui-and-algorithm-verification.md)
- [OpenCorvus 0.3.6 正式版发布](2026-12-22-release-0.3.6.md)
- [桌面端自动更新通道与 0.3.1-beta 在线升级](2026-12-22-desktop-update-channels.md)

- [共享工作区剩余 191 项复核与 0.3.4 发布](2026-12-21-remaining-changes-release-0.3.4.md)

- [共享工作区的 Git 索引恢复与提交保护](2026-12-21-shared-git-index-recovery.md)
- [OpenCorvus 0.3.3 正式版与 Office 交付复验](2026-12-21-release-0.3.3.md)
- [OpenCorvus 0.3.2 正式版发布](2026-12-21-release-0.3.2.md)
- [看板尾延迟与跨轮会话内存](2026-12-21-board-latency-and-session-retention.md)
- [完整产物校验、控制看板与隔离长测](2026-12-21-full-verification-board-and-24h.md)
- [长任务资源、工程恢复与诊断投影治理](2026-12-21-runtime-resource-retention.md)

- [OpenCorvus 第十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 60–66）](2026-12-21-round11-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第十轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 52–59）](2026-12-21-round10-systemic-coherence-audit-and-consolidation.md)
- [Post-Wave 47 全链路算法与可见桌面端 GUI 深度端到端验证与缺陷修复方案](2026-12-21-post-wave47-e2e-gui-and-algorithm-verification.md)
- [OpenCorvus 第九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 46–51）](2026-12-21-round9-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第八轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 40–45）](2026-12-21-round8-systemic-coherence-audit-and-consolidation.md)
- [英文版 Office 场景自进化产品宣传片与英文官网主页更新方案](2026-12-21-english-office-rsi-video-and-homepage.md)
- [基于用户习惯的智能体交付自动质检与拦截方案（Habit Delivery Guard）](2026-12-21-habit-delivery-guard.md)
- [官网主页「首屏视频 + 真实成品案例」聚焦改版方案](2026-12-20-homepage-video-hero-and-cases-redesign.md)
- [OpenCorvus 第七轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 34–39）](2026-12-20-round7-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus `0.3.0beta` 发布前全链路算法与前端深度审计及根因修复方案](2026-12-20-v0-3-0-beta-pre-release-audit-and-fixes.md)
- [后重构二轮稳定性双臂对照实验（Post-Wave-28 / M4-3）：专家团（Expert Squad）vs 单智能体（Single Agent）执行 `TraceForge` 分布式追踪分析工程任务](2026-12-20-post-wave28-traceforge-two-arm-experiment.md)
- [OpenCorvus 第六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 28–33）](2026-12-20-round6-systemic-coherence-audit-and-consolidation.md)
- [大规模重构后稳定性双臂对照实验：专家团（Expert Squad）vs 单智能体（Single Agent）执行中等工程任务与全链路缺陷修复方案](2026-12-20-post-refactor-two-arm-stability-experiment.md)
- [OpenCorvus 命令行界面（CLI）二轮深度缺口挖掘与全面对齐 SOTA 实施方案（Milestone 4 / Waves M4-1～M4-4）](2026-12-20-sota-cli-gap-closure-m4.md)
- [本地认证与模型发现通知迁移至左下角悬浮气泡方案](2026-12-20-bottom-left-discovery-bubble-notification.md)
- [OpenCorvus 第五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 22–27）](2026-12-20-round5-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 16–21）](2026-12-20-round4-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 11–15）](2026-12-20-round3-systemic-coherence-audit-and-consolidation.md)
- [OpenCorvus 第二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 6–10）](2026-12-20-round2-systemic-coherence-audit-and-consolidation.md)
- [右侧停靠栏（Right Dock）设计语言统一整治与首页 Goal / Explorer 清理方案](2026-12-20-right-dock-design-language-and-home-cleanup.md)
- [OpenCorvus 命令行界面（CLI）对标 SOTA 体验重构与 Astra 分里程碑实施验收方案](2026-12-20-sota-cli-experience-overhaul.md)
- [RSI Gateway 生命周期加固与上下文工程优化方案（Astra 审计与实施）](2026-12-20-rsi-gateway-lifecycle-context-engineering.md)
- [Server memory and resource optimization](2026-12-20-server-memory-and-resource-optimization.md)
- [自进化面板极简通俗化重构与悬浮键值图标方案](2026-12-20-rsi-panel-plain-minimal-redesign.md)
- [OpenCorvus 全仓系统性架构审计、裁决与分波次收敛治理方案](2026-12-19-systemic-coherence-audit-and-consolidation.md)
- [右侧停靠栏文档操作体验调查与升级方案](2026-12-19-right-dock-document-experience-upgrade.md)
- [OpenCorvus 自进化（RSI）产品概念宣传片方案与交付记录](2026-12-19-rsi-concept-promo-video.md)
- [自进化（RSI）系统性算法审计、鲁棒性改进与全透明文档方案](2026-12-19-rsi-systematic-algorithm-audit-and-docs.md)
- [自进化（RSI）专属右侧停靠栏（Right Dock）与工作场景感知动画气泡方案](2026-12-19-rsi-right-dock-and-animated-bubbles.md)
- [自进化（RSI）全场景测试清单、Codex 审计修复与模拟用户 GUI 验收方案](2026-12-19-rsi-comprehensive-test-checklist.md)
- [从日常工作流提炼全属性专家团（Expert Squad）的 RSI 基因组进化方案与模拟用户端到端验收](2026-12-19-rsi-expert-squad-evolution.md)

- [自进化系统全链路复验与审批依赖审计](2026-12-19-rsi-system-acceptance.md)

- [自进化能否改善未见任务表现的预注册对照实验](2026-12-19-rsi-learning-study.md)

- [Platform Bug #13 超长对话水合与交互性能](2026-12-19-ultra-long-conversation-ui-hydration-perf.md)

- [Gateway 中枢可配置时间窗经验梳理与按需发起进化架构方案](2026-12-19-rsi-gateway-window-curation.md)
- [自进化多任务置信度触发、冷却周期与防高频盲改治理方案](2026-12-19-rsi-multi-occurrence-trigger-confidence.md)
- [自进化独立导航区、界面美感重构、模型智能提示与内置系统工具默认保护方案](2026-12-19-rsi-nav-aesthetic-and-builtin-tool-guard.md)
- [自进化系统验收缺陷修复与复测](2026-12-19-rsi-remediation.md)
- [RSI 第三阶段实施与验收](2026-12-19-rsi-wave3.md)
- [RSI 第二阶段实施与验收](2026-12-19-rsi-wave2.md)
- [RSI 第一阶段发布与账本实施记录](2026-12-19-rsi-wave1.md)
- [OpenCorvus RSI-Native Gateway Genome 第二轮深度审计与系统优化实施规格（Codex 实施蓝图）](2026-12-19-codex-rsi-v2-implementation-blueprint.md)

- [OpenCorvus RSI-Native Gateway Genome & Automatic Skill Crystallization 系统性优化与精炼提案（Codex 深度审计）](2026-12-19-codex-rsi-systemic-optimization-proposal.md)

- [基于 Gateway 的全局 Git 基因组自进化（RSI-Native Harness）与自动技能沉淀架构实施方案](2026-12-19-gateway-global-rsi-genome-and-skill-crystallization.md)

- [自进化系统独立验收清单与可用性报告](2026-12-19-rsi-independent-acceptance.md)

- [HUD Token 生成速率（`token/s`）精确计量、流式实时估算与全链路展示方案](2026-12-19-hud-token-throughput.md)

- [个人偏好自动抽取整理、上下文占用透明归因与欢迎页个性化快速启动建议方案](2026-12-18-personal-preferences-context-attribution-and-welcome-suggestions.md)

- [输入区精简模式按钮（Work / Code / Mission 回归左下角）、工作模式持久化防跳变与隐藏右下角 Queue 标识方案](2026-12-18-composer-compact-modes-cache-and-hide-queue-pill.md)

- [OpenCorvus 动态专家团（`builtin/dynamic`）对标 SOTA 深度分析与完整成熟重构方案](2026-12-18-dynamic-expert-squad-sota-refactor.md)

- [OpenCorvus 右侧栏（Right Dock）对标 SOTA 深度分析与完整重构方案](2026-12-18-right-dock-sota-refactor.md)

- [OpenCorvus 右侧栏（Right Dock）第二阶段 SOTA 深度分析与成熟重构方案](2026-12-18-right-dock-sota-phase2.md)

- [OpenCorvus 右侧栏（Right Dock）第三阶段 SOTA 深度分析与成熟重构方案](2026-12-18-right-dock-sota-phase3.md)

- [OpenCorvus 右侧栏（Right Dock）第四阶段 SOTA 深度分析与成熟重构方案](2026-12-18-right-dock-sota-phase4.md)

- [OpenCorvus 右侧栏（Right Dock）第五阶段 SOTA 深度分析与成熟重构方案](2026-12-18-right-dock-sota-phase5.md)

- [OpenCorvus 右侧栏（Right Dock）第六阶段 SOTA 深度分析与成熟重构方案](2026-12-19-right-dock-sota-phase6.md)

- [OpenCorvus 右侧栏核心组件深度能力升级与 Astra 分阶段实施验收方案](2026-12-19-right-dock-deep-capabilities-astra.md)
- [OpenCorvus 真实浏览器扩展插件（一键安装 + Chrome DevTools Protocol 中继）架构设计与 Astra 分阶段验收方案](2026-12-19-real-browser-extension-plugin.md)
- [Browser Use 真实浏览器体系收敛与全能力兼容性治理方案](2026-12-19-browser-use-real-browser-architecture-hardening.md)

- [Right Dock Gap Closure, File Explorer Git Status Badges, and Audit Hardening](2026-12-18-right-dock-gap-closure-and-explorer-git-status.md)

- [本地发现入口收敛为顶栏图标弹层与消息面板隐藏 Goal Controller 卡片方案](2026-12-18-compact-discovery-trigger-and-hide-goal-controller-section.md)

- [OpenCorvus Harness 全量常见 UX Checklist 与 `openai/gpt-6.1-sol` 逐项实测排查记录](2026-12-18-harness-ux-checklist-and-sol61-audit.md)

- [对话文档、网页、附件与 Artifact 统一右侧栏（Right Dock）完整打开方案](2026-12-18-unified-right-dock-opener.md)

- [macOS 对话文件链接下载报错与 `Cannot find module 'koffi'` 根因修复及举一反三治理方案](2026-12-18-macos-download-csp-and-koffi-realpath.md)

- [输入区三选一模式（Work / Code / Mission）、Mission 重点闪烁引导与消息原生提示禁用方案](2026-12-18-composer-modes-mission-cue-and-message-tooltips.md)

- [macOS 文件树原生依赖与终端命令授权](2026-12-18-macos-file-tree-and-shell-approval.md)

- [OpenCorvus 0.2.4 正式版发布](2026-12-18-release-0.2.4.md)

- [下一句预测盲评数据与换位判分](../../artifacts/2026-12-18-composer-blind-evaluation.json)

- [Codex 的 Tab 下一句预测与 OpenCorvus 补全方案](2026-12-18-codex-composer-predictions.md)

- [OpenCorvus 0.2.3beta 发布](2026-12-17-release-0.2.3beta.md)

- [全生态外部 Skill、指令、命令与 MCP 资产自动扫描及受控集成方案](2026-12-17-external-skill-and-asset-auto-discovery.md)

- [对标 Codex V2 的两阶段渐进式跨会话记忆与近实时接力架构方案](2026-12-17-codex-progressive-cross-session-memory.md)

- [模型服务商设置页（`ProvidersPanel`）视觉层级与美感重构方案](2026-12-17-providers-panel-aesthetic-refinement.md)

- [基于 OpenCorvus（`builtin/game-development` + `openai/gpt-6.3-astra`）研发原创餐厅经营养成游戏《星火食肆：万味烟火录》调研、产品需求文档（PRD）与全链路除错方案](2026-12-17-ember-bistro-restaurant-sim-prd-and-opencorvus-plan.md)

- [基于 OpenCorvus（`builtin/game-development` + `openai/gpt-6.3-astra`）全自动复刻经典日式角色扮演游戏《吞食天地：诸葛孔明传》全八章工程方案](2026-12-17-tenchi-wo-kurau-jrpg-full-remake.md)

- [原生内建四大高热度社区插件核心能力方案（`vision_inspect` + `archify` + `open-design` + `nuwa`）](2026-12-16-builtin-flagship-community-capabilities.md)

- [第一阶段 · 安装和运行 DeepSeek Harness 社区工具](2026-12-16-dsh-tool-plugins.md)

- [本地 Auth、API Key 与可用模型全生态自动扫描及无感引导方案](2026-12-16-local-auth-apikey-model-auto-discovery.md)

- [OpenCorvus 兼容 DeepSeek Harness 插件的可行性调查](2026-12-16-dsh-plugin-feasibility.md)

- [官网只读运行回放准备](2026-12-16-website-run-replay.md)

- [OpenCorvus 0.2.1beta 发布](2026-12-16-release-0.2.1beta.md)

- [超长程（>24 小时）原创游戏开发双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`（`openai/gpt-6.3-astra`）](2026-12-16-ultra-long-horizon-24h-game-ab-study.md)

- [HUD 上下文组成（Context Composition）诊断组件与全链路精确归因方案](2026-12-16-hud-context-composition.md)

- [第二轮核心新特性与 Web UI 深度压测除错及 `meridian-quant` 全链路续跑方案](2026-12-16-round2-feature-ui-stress-and-meridian-redo.md)

- [Harness 文件观察与结果交付](2026-12-15-harness-read-delivery.md)

- [Harness 观察结果与指令交付复核](2026-12-15-harness-observation-and-context.md)

- [超长程（>24 小时）双臂对照实证研究：`Mission + Continuous Goal` vs `Chat + Continuous Goal`](2026-12-15-ultra-long-horizon-24h-pinn-ab-study.md)

- [官网六项案例独立复跑与对照](2026-12-15-website-six-cases.md)

- [基于当前代码重做官网案例、质量对比与缺陷修复方案](2026-12-14-website-cases-redo-and-comparison.md)

- [对标 SOTA Harness 的会话分支（Session Fork）架构设计与端到端实现方案](2026-12-14-sota-session-fork-design-and-implementation.md)

- [Harness 二轮反直觉问题根因修复与三轮深度扫描方案](2026-12-14-harness-wave2-remediation-and-wave3-audit.md)

- [Harness 反直觉逻辑根因治理、做减法重构与二轮深度扫描方案](2026-12-14-harness-intuitiveness-subtraction-and-wave2-audit.md)

- [Harness 行为一致性与持续问题挖掘](2026-12-14-harness-semantic-contracts.md)

- [Harness 十二项复核与目标指令一致性](2026-12-15-harness-goal-guidance.md)

- [Harness P0/P1/P2 深度收敛与直觉化治理方案（单轮微压缩修复、同前缀压缩与重启连续性、会话级单调能力暴露、队列/工具清单/编辑格式化对齐、`AgentLoop` 扁平化、`task_plan`/记忆瘦身、`HarnessPort` 路由统一与 Windows 原生内核受限令牌沙箱）](2026-12-14-harness-p0-p1-p2-deep-convergence.md)

- [Harness 直觉化收敛与深度减法重构方案（消除处理器内联幽灵双循环、微压缩预准入落盘收口、`HarnessPort` 实时增量流、压缩单通道系统提示装配、`ExtensionHost` 真消费与 `capability_search` 解耦/前向编辑工具选择/Windows 降级沙箱写重定向守卫）](2026-12-14-harness-convergence-and-intuitiveness-overhaul.md)

- [Harness 第二十轮根因治理（`reveal-receipt` 单次测量与不可变 `WeakMap` 缓存及零分配有序性检验、`ProviderError` JSONC 快速短路与 $O(R \log R)$ 线性脱敏组装、`Process` 零拷贝 `Uint8Array` 视图与末字节直检、`SessionProcessor` 结构化失败签名 `safeStringify`、`CapabilityRules`/`Wildcard` 逆序零分配求值与通配短路及 `Truncate.cleanup` 懒加载引用扫描）与第二十一轮深度审计方案](2026-12-14-harness-round20-reveal-error-process-processor-rules-wildcard-truncate-fixes.md)

- [Harness 第十九轮根因治理（`BashTool` 代理对安全截断与零重复预览字节长、`materializeMcpToolResult` 并发落盘与文本内联 `data:` URL 物化、`ApplyPatchTool` 零回读免格式化分支、`PromptComposition` 流式零拷贝消息与工具哈希、`CompactionCoverage` 流式 `canonicalWireSha256` 与未覆盖短路、`ShellOutputAccumulator` 分块队列 $O(N)$ 滞回裁剪及 `PromptAssembler` 去重过滤）与第二十轮深度审计方案](2026-12-14-harness-round19-bash-mcp-patch-composition-coverage-shell-assembler-fixes.md)

- [Harness 第十八轮根因治理（`Auth` 动态路径与纳秒 `stat` 缓存、`SearchCode` 批量 stat 取消/超时与单遍脱敏、`Format.file` 布尔回执免写后回读及零分配计行、`base64`/`text-mime`/`ProviderTransform` 零分配校验与并发内联、`ToolSurfaceResolver` 消除重复授权提取与嵌套扫描、`LLM.prepare` 单次键枚举与步骤零预算复用及 `Message.fromError` 全量瞬态网络错误码与 `safeStringify`）与第十九轮深度审计方案](2026-12-14-harness-round18-auth-grep-format-transform-surface-llm-message-fixes.md)

- [Harness 第十七轮根因治理（`turn-budget` 有界真 LRU 隔离 Ajv/零分配负载估算/单源系统估算、`PermissionInvocation` 规范 `attachment:` URI 与 Windows 路径归一化及 `list` 投机只读、`stream-activity` 共享单监听器中止流与 O(1) 错误码查表、`AttachmentStore` 数据库路径命名空间缓存、`AgentLoop` `safeStringify` 安全摘要错误、`SessionPromptState` 反向目录索引/零轮询 `idleWaiters` 唤醒/宿主中立定时器及 `PermissionAuthority` 实例级策略落盘记忆）与第十八轮深度审计方案](2026-12-14-harness-round17-turn-budget-invocation-stream-attachment-state-authority-fixes.md)

- [Harness 第十六轮根因治理（`repair-hint` 消除原型链碰撞与大小写全量修复、`provider-tool` 真 LRU/安全序列化/零分配调试、`ToolDispatcher` 消除 `attachments` 冗余遍历与跨项目 `projectID`、`CapabilityRevealOwner` SQL 下推与单次索引、`materializeString` 单遍游标扫描、`PromptParts` 宿主中立 URL 与流式 SHA-256 指纹、`ExtensionHost` 钩子分桶索引及常驻工具 Schema 瘦身破 `-50%` 里程碑）与第十七轮深度审计方案](2026-12-14-harness-round16-repair-provider-tool-dispatcher-reveal-materialization-parts-extension-fixes.md)

- [Harness 第十五轮根因治理（`Provider` 消除双次全量配置解析与跨实例泄漏、`InstructionPrompt` 单次 `readdir` 与有界 `claims`/`sessionID` 作用域、`SkillTool` 有界支持文件采样与 `Filesystem.realpath`、`DelegateAgentTool` SQL 下推子进度、`CanonicalCache` 真 LRU 与 `PromptComposition` 媒体安全指纹、跨模块原语统一及常驻提示词去重瘦身）与第十六轮深度审计方案](2026-12-14-harness-round15-provider-instruction-skill-delegate-composition-cache-prompt-fixes.md)

- [Harness 第十四轮根因治理（`RunScriptTool` 周期内工具初始化缓存/去重校验/安全有界 IPC 与数字强转、`ListTool` Windows 路径分隔符与 $O(D)$ 树渲染、`SessionRuntimeContext` SQL 检查点下推、`SystemPrompt` 真 LRU 刷新与 `skills()` 瘦身、`ApplyPatchTool` Windows 路径归一及 `SessionContextDiagnostics` 零分配长度统计）与第十五轮深度审计方案](2026-12-14-harness-round14-runscript-ls-runtime-context-system-patch-diagnostics-fixes.md)

- [Harness 第十三轮根因治理（`SessionSummary` 零工具水合索引快照范围、`SessionStatus` 有界真 LRU 回收与零序列化状态比较/轮次校验复用、`PermissionPolicyRules` 正则 LRU 缓存与单次规范路径解析、`WebFetch`/`WebSearch` 会话级有效配置 + `TurndownService` 复用与数字强转、`TodoStore` 分块查询、`SessionCompaction` `BigInt` 安全投影及剩余常驻工具描述瘦身）与第十四轮深度审计方案](2026-12-14-harness-round13-summary-status-policy-webfetch-todo-compaction-fixes.md)

- [Harness 第十二轮根因治理（`MessageStore`/`tool-part-facts` 批量分块消除三重 N+1、`File` 项目索引真缓存与体积护栏、`ObservationMicroCompaction` SQL 下推与无整串估算、`SessionEventLog.importJsonl` 批量递增写入、`CodeIntelTool`/`LspClient` 取消信号与脱敏及核心工具 `z.coerce.number()`/Schema 瘦身）与第十三轮深度审计方案](2026-12-14-harness-round12-message-store-file-index-micro-compaction-event-log-code-intel-schema-fixes.md)

- [Harness 第十一轮根因治理（`ReadTool` 流式分页与流式 `FileTime` 修订哈希、`EditTool` 大文件有界 Diff 单遍计算、`Format` 扩展名倒排索引与单飞探测、`BashTool` 零重复预览扫描与零数组计行、`tool-output-authority` 有界读与并发 `stat` / `normalizeToolResult` 安全序列化、`Truncate` 快速零切分与异步预筛、`ProviderTransform.schema` `WeakMap` 缓存及 `system.txt`/高频工具参数瘦身）与第十二轮深度审计方案](2026-12-14-harness-round11-read-edit-format-bash-authority-truncate-transform-fixes.md)

- [Harness 第十轮根因治理（`FileCheckpoints`/`SessionRewind` 原子锁回退与基线刷新、`BackgroundProcessRegistry` 全局上限与分块环形缓冲、`PersistentShellRegistry` 全局壳上限与迟滞截断/锁保护、`text-file` 静态扩展名集合与直扫取消、`canonicalWireSha256` 流式直算、`ApplyPatchTool` 有界 Diff 与锁内落盘及剩余内置工具瘦身）与第十一轮深度审计方案](2026-12-14-harness-round10-checkpoint-shell-textfile-digest-patch-schemas-fixes.md)

- [Harness 第九轮根因治理（`FileTime` 有界真 LRU 与删除清理、`Snapshot` 有界批读/跳过二进制解码与宿主中立原子 `syncExclude`、`SubagentRuntime` 父会话上限与窗口函数 SQL 查最新消息、`context-tools` 数值强转与静态停用词、`TodoStore` 脱敏去重读、`Question` 零 JSON 映射键及 Top-6 常驻工具瘦身）与第十轮深度审计方案](2026-12-14-harness-round9-filetime-snapshot-subagent-todo-question-schemas-fixes.md)

- [Harness 第八轮根因治理（`llm/api` Proxy 转发与 `fullStream` 中止、`exa-mcp` 沙箱重定向/DNS 守卫与中止区分、本地二进制附件有界读入与 `PromptInput` 去重序列化、`SkillTool` XML 转义/脱敏/有界与瘦身、`ToolPipeline` 未挂载工具错误配对与投机清理等待、`RequestBudget` 单源系统估算及搜索工具静态化瘦身）与第九轮深度审计方案](2026-12-14-harness-round8-llmapi-exa-attachment-skill-pipeline-budget-fixes.md)

- [Harness 第七轮根因治理（`Sandbox` 单源重定向守卫与 `InstructionPrompt` 安全/单飞/LRU/扫描去重、`MemoryInjection` 真 LRU 单飞、`SubagentWorktree` 流式哈希与有界预览/并行 Git/脱敏/结算栅栏、`MemoryTool` 参数收口与脱敏及 `LLM`/`ProviderTransform` 边界修复）与第八轮深度审计方案](2026-12-14-harness-round7-instruction-worktree-memory-llm-fixes.md)

- [Harness 第六轮根因治理（`run_script` 有界脱敏日志与宿主机 RPC 取消传播、`edit`/`apply_patch`/`code_intel` 守卫顺序与回滚、`LspManager` 冷启动单飞去重与路径归一、`Truncate` 线性尾截断、`RequestBudget`/`PromptComposition` 零克隆单遍预算与共享缓存、`SessionContextDiagnostics` 压缩基线与微压缩收据、`SessionHarnessDriver`/`SessionInboxRunner` 结算桥接收口及 `SystemPrompt` 真 LRU 缓存）与第七轮深度审计方案](2026-12-14-harness-round6-runscript-edit-lsp-truncate-budget-diag-lru-fixes.md)

- [Harness 第五轮根因治理（`search_code` 原生类型过滤与去重异步 stat、`glob` 真最新优先排序、`write` 失败回滚与大文件有界 Diff、沙箱 fail-closed 与 `webfetch` 逐跳重定向 SSRF/DNS 防护、`process` 脱敏与 Schema 瘦身、微压缩零分配码点裁剪、`delegate_agent` 并行巡检收口及 `SessionWakeHub` 溢出/并发修复）与第六轮深度审计方案](2026-12-14-harness-round5-search-glob-write-sandbox-pruning-delegate-wake-fixes.md)

- [Harness 第四轮根因治理（`BashTool`/`PTY` 后台解绑与有界输出缓冲、`apply_patch` 多文件失败原子回滚、Shell AST 级防误杀进程门禁、投机读取符号链接解析与分类去重、工具 Schema 再瘦身及行尾/签名去重）与第五轮深度审计方案](2026-12-14-harness-round4-bash-memory-patch-rollback-ast-guard-speculative-and-schema-fixes.md)

- [Harness 第三轮根因治理（分块压缩探活与真实单消息截断、`Retry-After` 与 408/TLS 分类、持久 Shell 有界缓冲与原子建链、首轮 Token 瘦身、声明式 Hook 停机栅栏与后置语义、子代理终态守卫与批量查询）与第四轮深度审计方案](2026-12-14-harness-round3-compaction-retry-shell-token-hooks-subagent-fixes.md)

- [Harness 第二轮根因治理（微压缩全量系统预算、正交推理归一化、易变尾缓存断点、插件后前缀真值、空记忆零上下文税、异步回环停机栅栏）与第三轮深度审计方案](2026-12-14-harness-round2-kv-cache-budget-and-lifecycle-fixes.md)

- [Harness 逻辑一致性治理、减法收敛与第二轮深度审计方案](2026-12-14-harness-logic-coherence-and-subtraction.md)

- [移除早期 2026-09 概念验证论文并将自述系统论文定位为系统介绍方案](2026-12-14-retire-poc-paper-and-reframe-systems-overview.md)

- [全仓历史 Legacy 代码深度清理与做减法实施方案（Wave 2）](2026-12-13-historical-legacy-subtraction-wave2.md)

- [Legacy 代码清理与架构减法实施方案（修复 `check:dead-code`、清理孤立 i18n 键、剥离 `browser-mcp-node` 遗留外壳与淘汰 `node-screenshots`）](2026-12-13-legacy-code-cleanup-and-subtraction.md)

- [新一代 Browser Use 与 Computer Use 架构调查与设计方案（摆脱 Legacy MCP 自环与 45 工具上下文税，升级为 ExtensionHost 原生能力、ARIA Ref 增量快照与 Window/UIA 后台优先控制）](2026-12-13-next-gen-browser-and-computer-use-architecture.md)

- [Harness 可预测性与一致性四阶段重构方案（子代理隔离与成果保全、能力授权与实时技能目录、角色提示词解耦与按能力装配、可继承运行档案与三轴策略拆解）](2026-12-13-harness-predictability-and-consistency-plan.md)

- [Harness 运行时上下文真实化按优先级推进方案（重复调用提醒持久化、隐藏运行时提醒收口、观察裁剪可恢复标记、结构化输出强约束）](2026-12-13-harness-runtime-context-truthfulness.md)

- [SOTA Harness 第四阶段按优先级推进方案（P1：流式只读工具提前并发派发、跨午夜/跨重启无失真日历尾增量、声明式 AgentProfile 常驻工具集 + 按模型收敛主编辑原语 + `cli-minimal` 精简基座）](2026-12-13-sota-wave4-streaming-reads-profiles-calendar-overhaul.md)

- [SOTA Harness 第三阶段按优先级推进方案（P0：防误拦进展感知重复调用保护、解锁真实模型上下文窗口与 Provider 权威溢出、Windows 沙箱诚实执法披露与统一安全预设、通用系统提示词去矛盾与工具层运行时目录过滤）](2026-12-13-sota-wave3-harness-ergonomics-p0-overhaul.md)

- [SOTA Harness 第二阶段按优先级递进重构方案（P0 推理思维链同轮/跨轮连续性与默认沙箱零出站网络锁死、P1 前缀缓存安全的水位线观察微压缩 + 双语法 Shell AST `execpolicy` + 子代理 Worktree 物理隔离、P2 跨文件增量 LSP 诊断与 Rollout 量化基准评分卡）](2026-12-13-sota-wave2-thinking-sandbox-microcompaction-ast-worktree-lsp-eval.md)

- [SOTA Harness 深度对齐与架构收敛重构方案（全类型 KV Cache 尾折叠与技能前缀冻结、跨平台 PowerShell/POSIX 统一持久 Shell、受控可写 PTC `run_script`、沙箱带内单次提权审批、`HarnessPort` 主入口收口与 Cordis 可组合 `RuntimeProfile`）](2026-12-13-sota-harness-unified-shell-ptc-escalation-protocol-overhaul.md)

- [Harness 深度正确性与前沿对齐加固方案（同前缀热缓存预算、`apply_patch` 工作区授权、持久 Shell 沙箱防漂移、子代理跨重启持久化、`permission_decision` 事件流闭环与微内核二级解耦）](2026-12-13-harness-correctness-compaction-sandbox-protocol-hardening.md)

- [Harness 架构收敛与做减法深度重构方案（统一执行通道、唤醒中心、持久 Shell 单轨、权限边界与扩展宿主落真）](2026-12-13-harness-convergence-and-subtraction-refactor.md)

- [SOTA Harness P0+P1 深度重构与端到端对齐方案（全 Provider KV Cache 前缀闭环、同前缀热缓存压缩、`Stop`/`PostToolUseFailure` 真实控制流、`AgentLoop.runTurnCycle` 主循环收口与热路径缓存消重）](2026-12-13-sota-harness-p0-p1-overhaul.md)

- [数据库框架级重建（Clean `OCV2` 基线 DDL、旧库无损自动归档重建、轻量增量迁移引擎、声明式可重建派生索引注册表）与渐进式暴露纯名录闭环方案](2026-12-13-database-baseline-rebuild-and-deferred-tool-index.md)

- [SOTA Harness 底层契约解绑与深度瘦身重构方案（砍除 `chat`/`work`/`coding` 首轮 3.7万～5.3万 Token 上下文税、Byte-0 `tools` 全步长 KV Cache 恒等、解锁 OpenAI/Azure 原生并行工具调用、跨多文件事务级 `apply_patch` 原语）](2026-12-13-sota-harness-context-parallel-patch-overhaul.md)

- [SOTA Harness 四大核心架构深水区重构方案（`UnifiedExec` 持久进程态 Shell 与 PTY 终端引擎、动态表面驱动 PTC Code Mode v2、防失忆确定性台账 + 有界并行 Map-Reduce 压缩引擎、`HarnessProtocol` 双向 `Op`/`Event` 协议缝与 Cordis 级可逆 `ExtensionHost` 微内核）](2026-12-13-sota-harness-deep-architecture-overhaul.md)

- [对标 SOTA Harness 深度补齐重构方案（批量多文件 `read`/`glob`、动态能力 64 槽位预算治理、沙箱网络与权限模式对齐、Shell `unset`/`trap` 状态保真及 `cli-minimal`/`ExtensionHost` 恢复闭环）](2026-12-13-sota-harness-alignment-refactor.md)

- [SOTA Harness 深度对齐重构方案（全步长 KV Cache 静态前缀闭环、预准入压缩门禁、多轮/异步子代理生命周期、统一 `yield_time_ms` 终端移交、多块原子编辑与自包含 Rollout 投影）](2026-12-13-sota-harness-alignment-refactoring.md)

- [项目记忆维护模型归属调查与提示横幅会话区定位修复方案](2026-12-13-project-memory-banner-conversation-placement.md)

- [侧边栏每轮对话完成未读圆点提醒方案](2026-12-13-work-ledger-turn-unread-dot.md)

- [接入最新 OpenCode Auth 模块、扩展多方式认证体系与自定义 API 端点可用性审计修复方案](2026-12-13-opencode-auth-and-custom-endpoints.md)

- [AutomationBench 10-Case Mission 探针评测（`openai/gpt-6.2-sol`）](2026-12-12-automationbench-sol62-mission-probe.md)

- [基于市场对标的官网“可验收成品交付工作台”定位重构与网页内嵌交互式 Web UI 方案](2026-12-12-verified-delivery-positioning-and-embedded-webui.md)

- [工作区环境浮层与全站弹出层即时响应重构及 0.2.0beta 正式发布方案](2026-12-12-popover-instant-open-and-release.md)

- [弱化 Mission / 专家团子 Agent 存在感与消除跨模式 Agent 角色头部方案](2026-12-12-subagent-minimal-and-roleless-turns.md)

- [工作台高级感重构、官网高转化改版与 GitHub 品牌门面升级方案](2026-12-12-premium-ui-website-github-overhaul.md)

- [0.2.0beta 完整发布与逐步测试验证方案](2026-12-12-release-0.2.0beta.md)

- [可视化端到端深度审计（第二轮）与调度 / 投影 / UI 缺陷根因修复方案](2026-12-12-visual-e2e-audit-round2.md)

- [全仓 UI 设计违规深度审计与根因治理方案](2026-12-12-ui-design-violations-remediation.md)

- [极简扁平圆角与黑白双色主题体系重构方案](2026-12-12-flat-rounded-monochrome-themes.md)

- [Harness P0+P1 深度现代化重构方案（Stream-then-Execute、模式化权限授权与默认沙箱、Prompt 装配归口、Hook 单一总线与工具面收敛）](2026-12-12-harness-p0-p1-modernization.md)

- [6.2 Sol 执行循环与桌面交互实测](2026-12-12-sol-loop-reliability.md)

- [可视化端到端审计与调度 / UI 缺陷根因修复方案](2026-12-12-visual-e2e-audit.md)

- [Reactive压缩决定与不可变助手终态](2026-12-12-reactive-compaction-terminal.md)

- [最终请求预算：准备边界与真实压缩续聊](2026-12-12-compaction-summary-workspace.md)

- [最终请求预算：原图、三文件更正与完整输出恢复](../../artifacts/2026-12-12-compaction-summary-workspace-review.zip)

- [已覆盖输入顺序：真实大结果交付与后续未完成证据](../../artifacts/2026-12-12-compaction-user-chronology-review.zip)

- [已覆盖用户输入的交接顺序与多轮工具恢复](2026-12-12-compaction-user-chronology.md)

- [摘要连续性：原图、首轮交付与后续未通过证据](../../artifacts/2026-12-12-compaction-continuity-review.zip)

- [摘要交接在主任务历史中的阶段语义](2026-12-12-compaction-continuation-phase.md)

- [项目记忆快照与当前执行事实的权威边界](2026-12-12-project-memory-progress-authority.md)

- [实际预算压力下剩余尾段的有效压缩与控制恢复](2026-12-12-compaction-retained-tail-recovery.md)

- [摘要交接预览的 Unicode 边界与当前工具结果合同](2026-12-12-compaction-unicode-boundaries.md)

- [桌面 Cookie 补丁：生产库合同与真实业务复核](../../artifacts/2026-12-12-desktop-cookie-security-patch-review.zip)

- [桌面 Cookie 安全补丁与依赖告警归属](2026-12-12-desktop-cookie-security-patch.md)

- [对话轮次统计一致性：真实页面与业务复核](../../artifacts/2026-12-12-conversation-count-consistency-review.zip)

- [对话轮次统计的一致性](2026-12-12-conversation-count-consistency.md)

- [交互进程跨轮与 Unicode 输出：真实任务复核](../../artifacts/2026-12-12-interactive-process-turns-review.zip)

- [交互进程跨轮继续与 Unicode 输出完整性](2026-12-12-interactive-process-turns.md)

- [上游收敛：真实业务、页面与交付证据](../../artifacts/2026-12-12-upstream-convergence-review.zip)

- [对话流过程披露、焦点态、间距分组与来源行统一修复方案](2026-12-12-transcript-disclosure-clarity.md)

- [共享模块迁移、Task 测试与上游同步收敛](2026-12-12-upstream-convergence.md)

- [Harness 深度缺陷收敛与对标修复方案（KV Cache 前缀守卫、PreToolUse 权限排序、读写并发锁、Linux 沙箱代理桥接与编辑/待机加固）](2026-12-12-harness-parity-defects-remediation.md)

- [文件读取期间的导航反馈](2026-12-12-file-navigation-feedback.md)

- [环境修改来源与文档相对文件交接](2026-12-11-project-change-context.md)
- [专家团任务无状态化重构方案（去除 Task 终态生命周期状态机）](2026-12-11-stateless-squad-task-architecture.md)
- [文件修改汇总与单条比较的统计语义](2026-12-11-change-evidence-review.md)

- [Harness 收敛重构 Step 14：统一可逆扩展容器（`ExtensionHost`）与显式 Runtime Profiles](2026-12-12-harness-step14-extension-host-and-runtime-profiles.md)
- [Harness 收敛重构 Step 13：引入 Append-Only `session_event` 事件日志（版本化无损迁移 `0021`）并消除 `pollDurableWake` 轮询](2026-12-12-harness-step13-session-event-log-and-event-driven-wake.md)
- [Harness 收敛重构 Step 12：收敛多 Agent 执行底座为统一 `SubagentRuntime` 原语与声明式 `AgentProfile`](2026-12-12-harness-step12-subagent-runtime-and-agent-profile.md)
- [Harness 收敛重构 Step 07b-2：收敛文件编辑工具面为 `edit` + `write` 单一事实源](2026-12-12-harness-step07b2-converge-file-edit-surface.md)
- [Harness 收敛重构 Step 07b-1：为 `process` 工具补齐 `action: "input"`（后台进程 `stdin` 交互与 EOF 控制）](2026-12-12-harness-step07b1-process-stdin-input.md)
- [Harness 收敛重构 Step 05b-2：冻结会话期 `TaskPlan` 基线并将 `ContinuousGoal` 提升至静态 `system[0]` 前缀](2026-12-12-harness-step05b2-frozen-task-plan-and-continuous-goal-prefix.md)
- [Harness 收敛重构 Step 11：拆分 `session/loop.ts` 为业务无关的 `AgentLoop` 微内核与领域适配器](2026-12-11-harness-step11-agent-loop-microkernel-and-adapters.md)
- [Harness 收敛重构 Step 10：权限热路径快慢双轨化并从 `session/loop.ts` 抽离 630 行恢复重建分支](2026-12-11-harness-step10-permission-fast-path-and-recovery-extraction.md)
- [Harness 收敛重构 Step 09：拆除 Capability 落盘存证快照、实施单调追加 Reveal 并抽离精简工具面解析器](2026-12-11-harness-step09-live-capability-surface-and-resolver.md)
- [全仓横向排查与隐患治理方案：SQLite 热路径索引失效、错误摘要泄漏、会话原标题回退与开源文件图标全覆盖](2026-12-11-horizontal-hardening-sql-errors-icons.md)
- [WebUI 任务加载卡死、`Failed to set directory` 报错、原始堆栈泄漏与顶部菜单栏折叠根因修复](2026-12-11-webui-task-load-stall-and-ui-fixes.md)
- [Harness 收敛重构 Step 06b：将 Doom-Loop 改造为“软警告可恢复 + 硬阈值熔断”两级机制](2026-12-11-harness-step06b-two-tier-doom-loop-breaker.md)
- [Harness 收敛重构 Step 08：重写 Compaction 为“Host 确定性保原文 + 单步流式摘要”原语](2026-12-11-harness-step08-single-step-streaming-compaction.md)
- [Harness 收敛重构 Step 05b-1：从 `continuousGoalSystem` 剥离逐轮易变用量计数，消除 Continuous Goal 提示词前缀漂移](2026-12-11-harness-step05b1-stable-continuous-goal-system-prompt.md)
- [Harness 收敛重构 Step 05a：移除 90% 上下文阈值原地裁剪历史工具输出，守住 KV Cache 纯追加前缀纪律](2026-12-11-harness-step05a-remove-retroactive-tool-context-pruning.md)
- [Harness 收敛重构 Step 07a：按需执行 `Snapshot` 与 `SessionSummary`，消除纯文本与只读步的 Git 热路径开销](2026-12-11-harness-step07a-on-demand-snapshot-and-summary.md)
- [Harness 收敛重构 Step 06a：`Truncate.output` 无 `read` 恢复面时返回确定性头尾预览](2026-12-11-harness-step06a-truncate-lossy-head-tail-preview.md)
- [Harness 收敛重构 Step 04：解锁会话权限模式动态生效并将只读 `skill`/`mission_skill` 归类为本地观察](2026-12-11-harness-step04-dynamic-permission-mode-and-skill-readonly.md)
- [Harness 收敛重构 Step 03：`run_script` 收敛至跨平台低资源 QuickJS WASM 内存沙箱](2026-12-11-harness-step03-run-script-quickjs-wasm-isolation.md)
- [Harness 收敛重构 Step 02：修复 `Stop` Hook 误绑、项目级 Hook 工作区信任门禁与 HTTP Hook SSRF 防护](2026-12-11-harness-step02-hooks-stop-trust-and-ssrf.md)
- [Harness 收敛重构 Step 01：净化通用 System Prompt 与消除 `routineToolPrompt` 工具描述双源](2026-12-11-harness-step01-prompt-and-routine-tools-hygiene.md)
- [对标 DeepSeek Harness（`dsh`）对话界面重构方案](2026-12-11-dsh-conversation-ui-parity.md)
- [Harness 四项根因修复方案：KV Cache 前缀分叉、`process` 轮询误杀、Compaction 多摘录与能力搜索自动授权闭环](2026-12-11-harness-kv-cache-polling-compaction-capability-fixes.md)
- [真实金融投研到上线平台一键项目落地：`Meridian Systematic` 多专家团旗舰案例](2026-12-11-meridian-quant-platform-one-click-landing.md)
- [MCP错误事实在历史工具结果压缩中的投影](2026-12-11-mcp-error-context-projection.md)

- [MCP错误状态、图片与历史压缩验收](../../artifacts/2026-12-11-mcp-error-context-projection-review.zip)

- [未另存工具结果的历史恢复调查](2026-12-11-unsaved-tool-result-recovery.md)

- [工具结果预览的执行结果中立性](2026-12-11-tool-preview-outcome-neutrality.md)

- [脚本进程失败的结构化可见原因](2026-12-11-script-worker-failure-labels.md)

- [单行JSON工具大结果的历史裁剪与真实续读](2026-12-11-tool-result-json-recovery.md)

- [Markdown表头原文与宽表阅读调查](2026-12-11-markdown-header-identity.md)

- [工具完整原件的只读入口](2026-12-11-tool-original-navigation.md)

- [Corvus Studio 精密单色工程工作台重构方案（去大面积染色与子 Agent 卡片专业化）](2026-12-11-achromatic-studio-workbench-redesign.md)
- [工作区文件编辑器 HTML 实时预览、DOCX 目录真实页码与 Office 图表刻度/合并单元格/冻结列升级方案（Round 20）](2026-12-11-workspace-html-preview-toc-pagenums-and-office-craft-round20.md)
- [HTML 代码产物实时预览与暗色画布/全屏修复、Office 图表高对比度标签/机构分析线/横向页面升级方案（Round 19）](2026-12-11-html-artifact-preview-and-office-chart-craft-round19.md)
- [Office 目录实景预览、堆叠图表/财务建模/脚注升级、HTML 文件预览闭环与 Corvus Satin 第十八轮全站收口方案（Round 18）](2026-12-11-office-toc-stacked-and-corvus-satin-round18.md)
- [Office 渲染 P0 越界修复、P1 专业能力补齐、HTML 产物实时预览与 Corvus Satin 全主题第十七轮改进方案（Round 17）](2026-12-11-office-p0-render-and-corvus-satin-round17.md)
- [Office 产物引擎 P0+P1 深度视觉修复与多 Agent 面板第十六轮角落改进方案（Corvus Satin Round 16）](2026-12-11-office-craft-p0-p1-and-multiagent-round16.md)
- [工具结果结构化阅读体验重构与 Skill 加载自动完全收起方案](2026-12-11-tool-payload-readability-and-skill-collapse.md)
- [多 Agent 子代理失败卡、持续目标弹层、命令面板键帽、顶部菜单与全局基础控件第十五轮深度对比改进方案（Corvus Satin Round 15）](2026-12-11-multiagent-corners-round15-audit.md)
- [多 Agent 专家团详情模态框、收件箱、会话内查找与内联创建表单第十四轮深度对比改进方案（Corvus Satin Round 14）](2026-12-11-multiagent-corners-round14-audit.md)
- [运行态多 Agent 浮层、侧边对话、工具明细与深层弹层角落第十三轮深度对比改进方案（Corvus Satin Round 13）](2026-12-11-multiagent-corners-round13-audit.md)
- [多 Agent 停靠栏、全局 HUD 遮挡、并行度滑块与技能库角落第十二轮深度对比改进方案（Corvus Satin Round 12）](2026-12-11-multiagent-corners-round12-audit.md)
- [多 Agent 遥测 HUD 诊断浮层、任务错误空态、并行度菜单与权限/专家团概览第十一轮深度对比改进方案（Corvus Satin Round 11）](2026-12-11-multiagent-corners-round11-audit.md)
- [全局命令面板、多 Agent 工具能力芯片、项目菜单与深层设置角落第十轮深度对比改进方案（Corvus Satin Round 10）](2026-12-11-multiagent-corners-round10-audit.md)
- [多 Agent 专家能力栅格、持续目标弹层、全仓表单与次级角落第九轮深度对比改进方案（Corvus Satin Round 9）](2026-12-11-multiagent-corners-round9-audit.md)
- [多 Agent 专家能力页、任务创建弹层与全仓表单材质第八轮深度对比改进方案（Corvus Satin Round 8）](2026-12-11-multiagent-corners-round8-audit.md)
- [多 Agent 详情视图、任务面板与次级弹层第七轮深度对比改进方案（Corvus Satin Round 7）](2026-12-11-multiagent-corners-round7-audit.md)
- [多 Agent 角落与工作台次级表面第六轮深度对比改进方案（Corvus Satin Round 6）](2026-12-11-multiagent-corners-round6-audit.md)
- [多 Agent 扩展面板与全仓角落深度排查及第五轮对比改进方案（Corvus Satin Round 5）](2026-12-11-multiagent-corners-round5-audit.md)
- [多 Agent 面板与各角落深度排查及第四轮对比改进方案（Corvus Satin Round 4）](2026-12-11-multiagent-corners-round4-audit.md)
- [Office 产物引擎重构、网页生成质量与按需开源 Skill 体系升级及多 Agent UI 角落收尾方案](2026-12-11-office-web-craft-skills-and-ui-corners.md)
- [全局悬浮 KV 缓存与运行态状态栏设计方案](2026-12-10-floating-kv-status-bar.md)
- [OpenCorvus Harness UI/UX 重构方案：「Corvus Satin · 羽缎瓷感」设计系统与设计稿](2026-12-10-corvus-satin-ui-redesign.md)
- [压缩交接上下文折叠、证据读取边界提示与并发构建比较去重修复](2026-12-10-compaction-disclosure-and-evidence-fixes.md)
- [0.1.64：阅读、附件与交互事实及新版发布](2026-12-10-release-0.1.64.md)

- [OpenCorvus 自述系统论文旗舰案例（GPT-6.2 Sol 双专家团：撰写 + 独立同行审稿 + Camera-Ready 修订）](2026-12-08-opencorvus-self-paper-case.md)
- [0.1.63：阅读与导出增量、执行诊断及新版发布](2026-12-08-release-0.1.63.md)

- [恢复顶部菜单栏常驻展开显示](2026-12-08-titlebar-menubar-restore.md)
- [静默失败防护修复：循环工具调用检测、定时任务超时与跳过日志、`webfetch` 超时校验](2026-12-07-quiet-failure-guards.md)
- [0.1.62：工作台交互增量、原生验收调查与新版发布](2026-12-07-release-0.1.62.md)

- [OpenCorvus 桌面端与网页工作台 UI 视觉改造方案](2026-12-06-overlay-ui-redesign-proposal.md)

- [0.1.61：依赖审计修复与新版发布](2026-12-05-release-0.1.61.md)

- [0.1.60：完整三平台 CI 与发布](2026-12-04-release-0.1.60.md)

- [0.1.59 发布](2026-12-03-release-0.1.59.md)

- [真实任务控制与取消执行显示](2026-12-02-task-business-handoff.md)
- [图表异步渲染失败反馈与生命周期](2026-12-02-vega-render-failure-feedback.md)
- [声明数值与布尔列的稳定标量排序](2026-12-02-table-declared-scalar-ordering.md)
- [独立记录表长编号与自然文本排序](2026-12-02-table-string-ordering.md)
- [glob 依赖声明单源与告警核对](2026-12-02-dependency-alert-reconciliation.md)
- [原件表格操作栏整合](2026-12-02-delimited-table-embedded-controls.md)
- [声明字符集原件阅读能力](2026-12-02-declared-charset-original-reading.md)
- [通用媒体 TSV 原件阅读与快照调查](2026-12-02-generic-tsv-original-reading.md)
- [JPEG 原件图片复制能力调查](2026-12-02-jpeg-image-copy.md)
- [PNG 原件读图与业务核对调查](2026-12-02-image-reconciliation.md)
- [NDJSON 正文文件引用定位调查](2026-12-02-ndjson-file-citations.md)
- [0.1.58 发布](2026-12-02-release-0.1.58.md)
- [JSON Lines 原件阅读调查](2026-12-01-json-lines-original-reading.md)
- [日志时间原件与本地显示调查](2026-12-01-log-timestamp-reading.md)
- [Markdown 文档目录导航调查](2026-12-01-markdown-outline-navigation.md)
- [ZIP 内图片原件阅读调查](2026-12-01-zip-image-reading.md)
- [ZIP 内 PDF 原件阅读调查](2026-12-01-zip-pdf-reading.md)
- [PDF 精确检索体验调查](2026-12-01-pdf-exact-search.md)
- [图片阅读旋转体验调查](2026-12-01-image-reading-rotation.md)
- [PDF 目录导航体验调查](2026-12-01-pdf-outline-navigation.md)
- [ZIP 成员原文阅读能力调查](2026-12-01-zip-member-reading.md)
- [完整对话导出与附件离线交付调查](2026-12-01-conversation-export-handoff.md)
- [启动文案本地化与首轮偏好调查](2026-12-01-startup-localization.md)
- [启动布局就绪与失败恢复调查](2026-12-01-startup-style-readiness.md)
- [制表符表格交付阅读调查](2026-12-01-tsv-delivery-reading.md)
- [大 ZIP 成员定位与阅读调查](2026-12-01-zip-member-navigation.md)
- [ZIP 成员查看、完整诊断与中断续做](2026-12-01-archive-resume-delivery.md)
- [长折行搜索定位调查](2026-12-01-wrapped-search-location.md)
- [模型读取带标记Unicode文本调查](2026-12-01-model-unicode-text-reading.md)
- [编码失败的可读说明](2026-12-01-text-decoding-feedback.md)
- [真实业务任务创建与成果交接](2026-12-02-task-business-artifact-handoff.md)
- [MCP工具执行显示身份](2026-12-02-mcp-tool-display-identity.md)
- [工具原始内容工具栏阅读](2026-12-02-tool-payload-toolbar-reading.md)
- [MCP执行身份与正文读取](2026-12-02-mcp-execution-identity.md)
- [产物引用轮次与错误契约](2026-12-02-artifact-reference-context.md)
- [MCP工具执行错误呈现](2026-12-02-mcp-error-presentation.md)
- [订单对账与Excel交付真实验收](2026-12-02-order-workbook-handoff.md)
- [Work独立审阅技能加载修复](2026-12-02-work-review-skill-access.md)
- [正式Word业务简报原生表格与分页调查](2026-12-02-native-document-business-handoff.md)
- [DOCX预览多行说明段落流调查](2026-12-02-office-document-paragraph-flow.md)
- [PDF查找、键盘导航与阅读位置调查](2026-12-02-pdf-reader-search-navigation.md)
- [从PDF经营简报到可编辑异常订单工作簿](2026-12-02-pdf-exception-workbook.md)
- [Word预览原生标题目录调查](2026-12-02-document-preview-outline.md)
- [多页经营例会演示文稿真实交付调查](2026-12-02-presentation-business-handoff.md)
- [演示跳页取消与展开工作区的 Escape 归属](2026-12-02-presentation-jump-cancel.md)
- [演示概览页的真实内容显示](2026-12-02-presentation-overview-images.md)
- [文字演示导出与宽表键盘阅读](2026-12-02-presentation-text-handoff.md)
- [报价工作表公式与编辑导出](2026-12-02-spreadsheet-quote-edit.md)
- [多组项目排期与时间线定位](2026-12-02-timeline-group-navigation.md)
- [时间线时点文字的原生适配边界](2026-12-02-timeline-point-label-bounds.md)
- [真实 CSV 对账代码任务验收](2026-12-02-csv-reconciliation-code-task.md)
- [空队列工单仪表盘真实筛选与导出](2026-12-02-dashboard-empty-category.md)
- [仪表盘原生适配宽度](2026-12-03-dashboard-native-width.md)
- [图表键盘导出真实文件验收](2026-12-03-chart-keyboard-export.md)
- [真实项目依赖调查与网络阅读](2026-12-03-project-network-navigation.md)
- [网络图画布尺寸与自动适配意图](2026-12-03-network-viewport-fitting.md)
- [CI分析笔记本与可编辑脚本真实交接](2026-12-03-ci-notebook-handoff.md)
- [CI生成文件的历史修改审阅](2026-12-03-ci-change-review.md)
- [跨180°观测站地图取景修复](2026-12-03-map-antimeridian.md)
- [桌面页面健康探测超时调查](2026-12-03-health-probe-observation.md)
- [地图站点属性与原生键盘查看](2026-12-03-map-point-inspection.md)
- [真实入库校验与终端双向复核](2026-12-03-receipt-terminal-search.md)
- [终端原生重排查找定位修复](2026-12-03-terminal-search-lifecycle.md)
- [真实装配模型与加载相机修复](2026-12-03-model-assembly-business.md)
- [原生模型播报区域名称本地化](2026-12-03-model-announcement-region.md)
- [目录树节点属性的阅读与检索](2026-12-03-tree-node-properties.md)
- [修复共享交付物工具栏布局回归](2026-12-03-artifact-toolbar-layout.md)
- [JSON 交付快照错误隔离与阅读恢复](2026-12-03-json-snapshot-recovery.md)
- [含 UTF-8 签名的 JSON 正式交付阅读](2026-12-03-json-signature-reading.md)
- [快照报告固有宽度与局部滚动修复](2026-12-03-snapshot-content-width.md)
- [ZIP 成员表格的阅读连续性](2026-12-03-attachment-table-reading-intent.md)
- [正式任务 ZIP 资源接入共享成员阅读](2026-12-03-task-zip-inspection.md)
- [工作产物 UTF-8 解码与预算错误修复](2026-12-03-artifact-utf8-errors.md)
- [原件交付的编码保持与 Git 操作权限](2026-12-03-encoded-text-delivery.md)
- [依赖流程图主题重绘的阅读连续性修复](2026-12-03-diagram-dependency-handoff.md)
- [流程图发布与渲染上限统一](2026-12-03-diagram-source-limit.md)
- [作品展开视图的原生点击焦点修复](2026-12-03-candlestick-range-recovery.md)
- [时间序列发布的顺序契约与错误反馈](2026-12-03-candlestick-time-order.md)
- [Diff 公共段查找命中的原生展开修复](2026-12-03-diff-patch-handoff.md)
- [JSON 正式交付数值原文与精度阅读](2026-12-03-json-number-reading.md)

- [正式 Markdown 交付中的快照相对图片](2026-12-03-markdown-snapshot-images.md)

- [显式页面入口与启动项目读取作用域](2026-12-03-startup-project-scope.md)

- [正式 Markdown 快照内文件导航](2026-12-03-snapshot-document-links.md)

- [正式源码快照的位置引用与导航面板](2026-12-03-snapshot-code-locations.md)

- [代码作品本地编辑与真实文件交付](2026-12-03-code-edit-handoff.md)

- [可编辑表格公式、状态与导出调查](2026-12-03-spreadsheet-edit-handoff.md)

- [订单明细表查找、排序、分页与导出](2026-12-03-table-order-review.md)

- [源 CSV 附件精确读取、切换与导出](2026-12-03-source-csv-reading-review.md)

- [笔记本同名媒体交接与导出调查](2026-12-04-notebook-media-handoff.md)

- [会话全文搜索与来源定位](2026-12-04-conversation-search-handoff.md)

- [真实提示音媒体与原件交接](2026-12-04-audio-artifact-handoff.md)

- [库存对账 Task 执行与成果交接](2026-12-04-inventory-task-delivery.md)

- [已完成 Task 的命名、归档与恢复](2026-12-04-task-retention-handoff.md)

- [同名图片输入、视觉盘点与成果交接](2026-12-04-same-name-image-input.md)

- [三维展示模型的制作、查看与原件交接](2026-12-04-model3d-delivery.md)

- [外部几何GLB的导入与离线交接](2026-12-04-glb-resource-boundary.md)

- [上传Word后的英文修订与完整交接](2026-12-04-docx-english-revision.md)

- [地图路线与区域的原始属性查看](2026-12-04-map-feature-inspection.md)

- [上传工作簿后的日期与数据保真调查](2026-12-04-workbook-source-dates.md)

- [演示文稿切换对话后的阅读进度调查](2026-12-04-presentation-reading-return.md)

- [阅读缓存更新次序与有界保留](2026-12-04-cache-update-retention.md)

- [Work交付入口与任务成果面板调查](2026-12-04-work-deliveries-entry.md)

- [表格排序呈现与分页反馈循环调查](2026-12-04-table-pagination-feedback.md)

- [可编辑工作簿真实交接与导出调查](2026-12-04-spreadsheet-cell-export.md)

- [工作簿独立系统剪贴板复验](2026-12-04-workbook-system-copy.md)

- [可编辑工作簿布尔值导出调查](2026-12-04-workbook-boolean-export.md)

- [时间线跨项目阅读连续性](2026-12-04-timeline-reading-return.md)

- [时间线缩放与收起后的堆叠布局](2026-12-04-timeline-resize-stack.md)

- [受限高度时间线的分组滚动](2026-12-04-timeline-group-scroll.md)

- [重名依赖节点的实际检查](2026-12-04-network-node-inspection.md)

- [树形交付物完整长名称的实际阅读](2026-12-04-tree-long-content.md)

- [终端交付物的检索上下文](2026-12-04-terminal-query-return.md)

- [关系图检索的项目返回](2026-12-04-network-query-return.md)

- [区间图的数据范围恢复](2026-12-04-candlestick-fit-content.md)

- [关系图多选与明确清除操作](2026-12-04-network-selection-clear.md)

- [关系图节点与边的身份隔离](2026-12-04-network-element-identity.md)

- [关系图连线详情](2026-12-04-network-edge-inspection.md)

- [仪表盘极小数值的显示精度](2026-12-04-dashboard-metric-precision.md)

- [关系图匹配节点的键盘阅读](2026-12-04-network-search-navigation.md)

- [地图恢复全部数据范围](2026-12-04-map-fit-content.md)

- [仪表盘原始筛选值的可辨识身份](2026-12-04-dashboard-filter-identity.md)

- [代码对比的查找返回调查](2026-12-04-diff-search-return.md)

- [代码原件的查找返回调查](2026-12-04-code-search-return.md)

- [笔记本图像交接调查](2026-12-04-notebook-image-handoff.md)

- [区间图切换工作后的阅读范围调查](2026-12-04-candlestick-reading-return.md)

- [区间图日期表示范围调查](2026-12-04-candlestick-time-range.md)

- [树状交付物键盘阅读调查](2026-12-05-tree-keyboard-reading.md)

- [树查询展开范围调查](2026-12-05-tree-query-expansion.md)

- [地图跨工作阅读视角调查](2026-12-05-map-reading-return.md)

- [合成工单去重交接完整任务](2026-12-05-ticket-handoff.md)

- [三维交付物跨工作阅读视角调查](2026-12-05-model3d-reading-return.md)

- [同一工作两轮更正与交接](2026-12-05-work-followup-handoff.md)

- [网络图跨工作探索状态调查](2026-12-05-network-reading-return.md)

- [多附件账单对账与完整交接](2026-12-05-attachment-invoice-handoff.md)

- [账单对话整包交接](2026-12-05-invoice-conversation-bundle.md)

- [排班容量计算任务的真实交付](2026-12-05-capacity-task-handoff.md)

- [成员会话末尾的搜索定位收敛](2026-12-05-conversation-tail-landing.md)

- [会话文件修改的来源与归属](2026-12-05-file-change-source-labels.md)

- [历史文件修改记录的完整性](2026-12-05-conversation-change-history.md)

- [同一任务完成后的功能续改与交付](2026-12-05-task-revision-handoff.md)

- [中文报告文件交付与预览](2026-12-05-chinese-report-preview.md)

- [中文报告 ZIP 离线交接与成员阅读](2026-12-05-chinese-archive-handoff.md)

- [英文归档数量文案](2026-12-05-archive-count-labels.md)

- [项目保存版本到模型交付的交接](2026-12-05-project-edit-handoff.md)

- [运行中追加要求的交付连续性](2026-12-05-active-work-followup.md)

- [退款表格分析交付与原始修改阅读](2026-12-05-refund-table-handoff.md)

- [原生长文档章节阅读与盘点交接](2026-12-05-native-document-contents.md)

- [温度记录图表交付与原件导出](2026-12-05-cold-chain-chart-handoff.md)

- [文件格式化后的真实工具回执](2026-12-05-formatting-feedback.md)

- [文件修改摘要的具体原因](2026-12-05-change-reason-summary.md)

- [修改摘要中的文件名可辨识度](2026-12-05-summary-file-identity.md)

- [按需读取前的修改原因误判](2026-12-05-deferred-change-reason.md)

- [科学计数原文本的排序范围损失](2026-12-05-extreme-exponent-order.md)

- [树状图的 Unicode 搜索漏项](2026-12-05-unicode-hierarchy-search.md)

- [网络图的 Unicode 搜索漏项](2026-12-05-unicode-network-search.md)

- [混合分组时间线的独立事件](2026-12-05-timeline-ungrouped-events.md)

- [地图空备注后的地点名称](2026-12-05-map-blank-property-labels.md)

- [日期列中的数字占位](2026-12-05-date-scalar-preservation.md)

- [长流程图切换工作后的阅读连续性](2026-12-05-diagram-reading-return.md)

- [长代码审阅的选区、换行与返回位置](2026-12-06-code-reading-return.md)

- [CSV 原文与表格切换的阅读连续性](2026-12-06-source-code-table-return.md)

- [原文阅读区焦点与深色选区](2026-12-06-source-workspace-reading.md)

- [真实多文件修改、执行与交付的一致性](2026-12-06-work-multifile-delivery.md)

- [文件保存与模型更新后的草稿合并](2026-12-06-file-save-merge.md)

- [文件自动更新后的阅读位置](2026-12-06-file-refresh-reading.md)

- [定时工作到期执行与有限规则状态](2026-12-06-scheduled-work-delivery.md)

- [暂停计划的多项目手动执行](2026-12-06-paused-multiproject.md)

- [手动执行中的工作导航](2026-12-06-manual-work-navigation.md)

- [运行中返回计划页的原请求生命周期](2026-12-06-manual-run-return.md)

- [单项目 CSV 成本工具的真实任务交付](2026-12-06-task-cost-handoff.md)

- [交互式库存流水的交付、分页与导出](2026-12-06-work-table-delivery.md)

- [可编辑中文盘点交接单与完整同源预览](2026-12-06-work-docx-handoff.md)

- [交付 PDF 返回阅读的页码、缩放与旋转](2026-12-06-pdf-reading-return.md)

- [真实 Excel 盘点汇总、原生公式与同源预览](2026-12-06-work-xlsx-delivery.md)

- [真实四页演示文稿、原生图表与演讲者备注交付](2026-12-06-work-pptx-delivery.md)

- [演示文稿概览调整面板后的空白调查](2026-12-06-presentation-overview-resize.md)

- [真实合成音频制作、原生播放与原件交接调查](2026-12-06-work-audio-delivery.md)

- [真实横竖视频制作、原生播放与原件交接调查](2026-12-06-work-video-delivery.md)

- [真实三维命名动画制作与交互交接调查](2026-12-06-work-animated-model.md)

- [交互图表切换工作后的阅读连续性调查](2026-12-06-chart-reading-return.md)

- [原生PNG生成与浏览器下载边界调查](2026-12-06-png-export-boundary.md)

- [图表图片文件名与实际展开交接调查](2026-12-06-chart-image-filenames.md)

- [电子表格可见撤销重做与真实装箱任务](2026-12-06-spreadsheet-error-recovery.md)

- [通用工作中止后的自然续聊与分析交付](2026-12-06-work-stop-resume-analysis.md)

- [工作表栏图标的本地化可访问名称](2026-12-06-sheetbar-accessibility.md)

- [原生表格缩放的键盘与可访问数值](2026-12-06-spreadsheet-zoom-keyboard.md)

- [原生缩放拖动监听生命周期](2026-12-06-slider-pointer-lifecycle.md)

- [两日活动排期真实任务验收](2026-12-06-event-schedule-audit.md)

- [作者标签与真实路径的导出文件名](2026-12-06-authored-label-filenames.md)

- [合成模块依赖影响的真实任务调查](2026-12-06-dependency-impact.md)

- [网络图所选对象的居中阅读](2026-12-06-network-selection-center.md)

- [合成账目 SQL 真实交付与 Notebook 单元阅读](2026-12-07-ledger-notebook-reading.md)

- [Notebook 原生整本滚动的阅读返回](2026-12-07-notebook-body-reading.md)

- [合成库存真实验收与正负柱数值标签指导](2026-12-07-inventory-reconciliation.md)

- [Markdown 复杂文件身份与章节交接](2026-12-07-markdown-file-handoff.md)

- [项目首页 Table 控件修复与 ZIP 重名原件交接](2026-12-07-zip-occurrence-handoff.md)

- [双栏 Diff 阅读返回与成对展开修复](2026-12-07-diff-reading-return.md)

- [2026-12-07 长 Diff 换行与原生对齐修复](2026-12-07-diff-wrapped-alignment.md)

- [2026-12-07 原生代码字体一致性修复](2026-12-07-code-font-consistency.md)

- [2026-12-07 Provider 响应前错误事实保留](2026-12-07-fetch-failure-facts.md)

- [2026-12-07 原生跳行面板语言与输入调查](2026-12-07-native-line-prompt-locale.md)

- [2026-12-07 原生跳行重复入口一致性调查](2026-12-07-native-line-prompt-reentry.md)

- [2026-12-07 终端阅读裁切与无障碍语言](2026-12-07-terminal-accessibility-locale.md)

- [2026-12-07 同名文件阅读身份与草稿保护](2026-12-07-same-name-file-workflow.md)

- [2026-12-07 批量移动后的搜索焦点续接](2026-12-07-file-delivery-transfer.md)

- [历史比较实时更新与重连读取](2026-12-07-live-snapshot-comparisons.md)

- [审阅默认记录与用户选择归属](2026-12-07-review-selection-origin.md)

- [搜索结果的键盘导航与真实来源定位](2026-12-07-search-result-navigation.md)

- [共享翻页键的边界目标与真实键值](2026-12-07-keyboard-page-boundaries.md)

- [同内容异名上传附件的离线交付](2026-12-07-attachment-name-bundle.md)

- [图片媒体声明与可视对话导出一致性](2026-12-07-image-export-media.md)

- [树形档案跨字段多关键词搜索](2026-12-07-tree-multi-term-search.md)

- [关系图按原节点属性查找](2026-12-07-network-node-field-search.md)

- [关系图关系标签阅读](2026-12-07-network-edge-label-reading.md)

- [时间线原始条目与分组身份](2026-12-07-timeline-original-identities.md)

- [终端长日志阅读返回与真实装箱核验](2026-12-07-terminal-reading-return.md)

- [真实收款对账与用量账本阅读调查](2026-12-07-usage-real-ledger.md)

- [媒体作品跨项目返回与真实仓库提示音](2026-12-07-media-reading-return.md)

- [视频作品跨项目返回与真实巡检分镜](2026-12-08-video-reading-return.md)

- [PDF查找意图跨项目返回与真实复核文档](2026-12-08-pdf-find-return.md)

- [单个Task库存流水真实交付与任务体验](2026-12-08-task-stock-delivery.md)

- [真实Work停止后继续与调拨审计](2026-12-08-work-stop-resume.md)

- [运行中追加消息与包裹清单双份交付](2026-12-08-work-live-append.md)

- [排队输入的可见反馈与接纳后消退](2026-12-08-work-queued-feedback.md)

- [关闭冲突决策中的草稿副本](2026-12-08-work-review-navigation.md)

- [跨项目文件归属与编辑器完整路径复制](2026-12-08-work-project-file-admission.md)

- [真实交互提问、选项值和任务续写](2026-12-08-work-question-roundtrip.md)

- [提问回答历史保留原文换行](2026-12-08-question-answer-linebreaks.md)

- [自定义回答保留首尾空白](2026-12-08-question-custom-whitespace.md)

- [当前改版的紧凑来源身份与真实交付](2026-12-08-compact-source-identity.md)

- [允许一次授权的真实交付与历史](2026-12-08-permission-once-delivery.md)

- [批准后历史记录的原操作与执行结果](2026-12-08-permission-history-operations.md)

- [侧边对话上下文、问答与引用闭环](2026-12-08-side-chat-roundtrip.md)

- [Task交接文件、问答与逐次授权](2026-12-08-task-question-delivery.md)

- [最新极简桌面工作台旗舰案例制作与官网文档更新方案](2026-12-08-showcase-cases-and-website-update.md)

- [长程多专家科研工程旗舰案例（v1→v2 终态重开）实跑与官网升级方案](2026-12-08-long-horizon-research-mission-case.md)

- [授权记录计数与断线体验复核](2026-12-08-permission-operation-retry.md)

- [授权记录断线状态说明](2026-12-08-permission-records-disconnected.md)

- [报名文件交付、预览与下载往返](2026-12-08-file-delivery-roundtrip.md)

- [活动安排重命名与修改审阅往返](2026-12-08-review-rename-roundtrip.md)

- [2026-12-08 文件批量替换的可见结果反馈](2026-12-08-replacement-feedback.md)

- [库存核对与多文件交接](2026-12-08-inventory-handoff.md)

- [附件命名下载链接直达交付](2026-12-08-attachment-download-intent.md)

- [同名库存附件输入到比较交付](2026-12-08-stock-upload-comparison.md)

- [同名附件预览编号：Browser Use 复验证据](../../artifacts/2026-12-08-stock-upload-comparison.zip)

- [同名 PDF 上传、跨页读取与原件交付](2026-12-08-same-name-pdf-review.md)

- [同名项目中的任务草稿创建与编辑](2026-12-08-mission-draft-project-review.md)

- [项目记忆笔记与只读操作权限](2026-12-08-memory-note-refresh-review.md)

- [定时能力查询的权限与事实读取](2026-12-08-schedule-query-permission-review.md)

- [自动化触发的创建与开始时间](2026-12-08-automation-fire-time-review.md)

- [定时日历表单的实际创建与编辑](2026-12-08-scheduled-calendar-form-review.md)

- [定时工具摘要的当前语言与真实结果身份](2026-12-08-scheduled-tool-summary-review.md)

- [共享表格的内容列宽与完整阅读](2026-12-09-table-column-reading.md)

- [共享表格的具名阅读焦点](2026-12-10-table-keyboard-reading.md)

- [Task 应收交付与原文件路径显示](2026-12-10-task-receivable-review.md)

- [工具结果压缩：DeepSeek Harness 调查与方案纠正](2026-12-10-tool-result-trimming.md)

- [压力触发的工具历史压缩与原始事实保留](2026-12-10-context-tool-result-compression.md)

- [精确能力引用与空搜索词输入合同](2026-12-10-capability-empty-query.md)

- [能力查找结果的可读摘要与完整披露](2026-12-10-capability-result-reading.md)

- [run_script 原件完整性与真实子进程终态](2026-12-10-run-script-result-integrity.md)

- [run_script 调用契约调查与偏离方案撤回记录](2026-12-11-run-script-call-contract.md)

- [工具历史压缩量的真实披露](2026-12-11-tool-context-pruning-disclosure.md)

- [工具历史压缩后的原始复制保真调查](2026-12-11-tool-original-copy-fidelity.md)

- [历史对话检索接手、查询脱敏与真实验收](2026-12-11-conversation-history-search-memory.md)

- [压缩拒绝的语义、本地化和原始诊断](2026-12-11-compaction-rejection-display.md)

- [原生展开续轮复核与误判更正](2026-12-11-native-disclosure-continuation.md)

- [历史检索响应预算覆盖元数据](2026-12-11-history-metadata-budget.md)

- [停止收尾期间新输入的队列交接](2026-12-11-stop-queue-handoff.md)

- [排队正文多行编辑的原文保留](2026-12-11-queue-multiline-edit.md)

- [消息展开层级偏移与共享几何来源](2026-12-11-disclosure-spacing.md)

- [run_script 同步计算响应性与取消修复](2026-12-11-review-script-bridge.md)

- [审阅入口与摘要展开计数](2026-12-11-review-disclosure-counts.md)

- [工具诊断复制与同会话恢复](2026-12-11-tool-failure-review.md)

- [对话导出的工具诊断交接](2026-12-11-conversation-error-export.md)

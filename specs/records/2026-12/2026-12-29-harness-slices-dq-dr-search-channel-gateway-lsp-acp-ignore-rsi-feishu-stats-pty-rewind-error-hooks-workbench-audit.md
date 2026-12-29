# OpenCorvus Harness 深度实机审计（Scoped Search Whitespace / Channel Address Validation & Local Rejection / Tombstoned Binding 410 / Channel Ingress Preflight / Channel & Gateway OpenAPI Parity / Explicit LSP Declaration Diagnostics / ACP Permission Cancel Settlement / Hierarchical Ignore Parity / RSI Conditional Contract / Feishu Malformed JSON / CLI Stats Project Resolution & Zero-Models Box / PTY UTF-16 Contract / Checkpoint-Authoritative Concurrent Rewind / Bounded Tool-Failure Replay / Nested `run_script` Hook-Rewrite Receipts / Lifecycle Hook Feedback Surface / DOCX Find & Outline Heading Scroll / Model Picker Scroll & Diagnostic Layout / Market Preview Scoped Badges / Squad Update Focus Continuity，Slices DQ–DR + DQ-2）源码优化与实机复验方案

> **审计日期**：2026-12-29
> **基线提交**：`5325017e3`（实机审计只读基线）/ `a35d3e52f`（隔离临时工作树 `D:\myhexin-local\opencorvus-wt-r26-dq-dr`，分支 `wt/r26-dq-dr`）
> **状态**：已完成源码修复、契约测试、SDK/OpenAPI/文档同步、端口 `18827` 全量后端实机复验与双语明暗可见 GUI Chromium 高分辨率视觉复核

---

## 一、Recall（原始需求、验收指标、硬约束、已读资料与全仓搜索结果）

### 1.1 用户原始要求

> 继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 验收指标

1. 隔离临时工作树 `D:\myhexin-local\opencorvus-wt-r26-dq-dr`（分支 `wt/r26-dq-dr`）保持独立开发、测试、OpenAPI（Open Application Programming Interface，开放应用程序接口）/SDK（Software Development Kit，软件开发工具包）/文档同步与前端打包，严禁从工作树推送远端；最终在主工作目录 `D:\myhexin-local\opencorvus` 合入 `main`、拉取合并 `origin/main` 并通过完整 `.husky/pre-push` 推送后，安全清理临时工作树与分支。
2. 三切片并行实机只读审计（Slice `DQ` 端口 `18821`–`18822`、Slice `DQ-2` 端口 `18823`–`18824`、Slice `DR` 端口 `18825`–`18826`）确认的全部 **22 项有效缺陷**（`DQ-01`..`DQ-13`、`DQ2-01`..`DQ2-04`、`DR-01`..`DR-05`）全部以单源根因修复，零后备路径、零兼容垫片、零双源配置。
3. 后端、通道运行时、传输协议与命令行改动具备聚焦正向契约测试（严禁负向断言测试，严禁 UI 自动化测试），并通过受影响单元测试、多包 `typecheck`、`check:module-topology`、`check:database-migrations`、`sdk/js build`、`docs:api`、`api:routes-check`、`docs:check` 与 `overlay check:i18n` / `build:vite`。
4. 启动独立复验端口 `18827`（隔离 `OPENCORVUS_HOME`，挂载预构建原生二进制与新打包前端产物），完成后端 HTTP（Hypertext Transfer Protocol，超文本传输协议）/CLI（Command-Line Interface，命令行界面）/ACP（Agent Client Protocol，智能体客户端协议）/流式运行时实机验证，并通过 Node.js Playwright 启动可见 GUI（Graphical User Interface，图形用户界面）Chromium（`headless: false`，`deviceScaleFactor: 1`）完成全部 5 项界面修复的 `en-US dark` 与 `zh-CN light` 双语明暗视觉复核（`pageerror = 0`，逐张高分辨率人工审查）。
5. 复验结束后确认端口 `18827` 监听数为 0、隔离目录无残留凭据文件、主工作目录未提交无关改动完好保留。

### 1.3 硬约束

- 遵循根目录 `AGENTS.md`：单源事实来源；流式 LLM（Large Language Model，大语言模型）交互；不使用 `git reset`/`git clean`/`git rebase`/`--force`/`--no-verify`；不修改任何无关脏文件；不在工作树直接 push；删除工作树前先安全卸载 `node_modules` 目录联接（junction），严禁递归删除真实 `node_modules` 目标。
- 所有界面改动复用既有国际化键（零新增/改写 `en-US.json`/`zh-CN.json` 冲突），严禁新增或运行任何 UI（User Interface，用户界面）自动化测试。

### 1.4 已读资料与实机审计证据

- 三份完整实机审计报告：
  - Slice `DQ`（`report-dq.md`）：覆盖 126 个 OpenAPI 操作（554 次校验）、34 次 CLI 实机捕获、3 个 ACP 进程，确认 13 项缺陷（2 High、6 Medium、5 Low），`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18821..18822_LISTENERS=0`。
  - Slice `DQ-2`（`report-dq2.md`）：覆盖 526 次流式 SSE（Server-Sent Events，服务端推送事件）请求、75 个会话、132 个工具终态、4 次真实 `taskkill /F` 崩溃注入、34 份 SQLite 快照与 504 条计费核对，确认 4 项缺陷（1 High、2 Medium、1 Low），`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18823..18824_LISTENERS=0`。
  - Slice `DR`（`report-dr.md`）：覆盖 235 张全视口可见 Chromium 截图（`pageerror = 0`），确认 5 项缺陷（2 P1、3 P2），全部 15 张核心缺陷 PNG 已通过 `read_file` 高分辨率人工确认，`REPO_WRITES=0`、`AUTH_FILES=0`、`PORT_18825..18826_LISTENERS=0`。
- 全仓源码搜索与精读：
  - 文件搜索/忽略：`packages/opencorvus/src/file/replace-plan.ts`、`packages/opencorvus/src/file/paths.ts`、`packages/opencorvus/src/file/indexing.ts`、`packages/opencorvus/src/server/routes/file.ts`。
  - 通道入站/外发与网关：`packages/channel-config/src/{index,delivery,channel-contracts}.ts`、`packages/channel-runtime/src/{adapter,delivery}.ts`、`packages/channel-runtime/src/adapters/{telegram,discord,googlechat,feishu}.ts`、`packages/opencorvus/src/channel/{channel.sql,ingress}.ts`、`packages/opencorvus/src/channel/ingress/{schema,bindings,effect-selection,effect-execution,effect-recovery,inspection,settlement,delivery,outbound}.ts`、`packages/opencorvus/src/control/message.ts`、`packages/opencorvus/src/server/{error,error-handler}.ts`、`packages/opencorvus/src/server/routes/{channel,gateway}.ts`。
  - LSP（Language Server Protocol，语言服务器协议）/ACP/RSI（Recursive Self-Improvement，递归自进化）/CLI/PTY（Pseudo-Terminal，伪终端）：`packages/opencorvus/src/lsp/{typescript-service,manager}.ts`、`packages/opencorvus/src/acp/{agent-events,agent-prompt}.ts`、`packages/opencorvus/src/rsi/{contracts/mutations,gateway-daemon}.ts`、`packages/opencorvus/src/server/routes/rsi.ts`、`packages/opencorvus/src/cli/cmd/stats.ts`、`packages/opencorvus/src/pty/index.ts`、`packages/transport-protocol/src/index.ts`。
  - 回退/工具错误/脚本桥接/钩子：`packages/opencorvus/src/snapshot/checkpoint.ts`、`packages/opencorvus/src/session/{rewind,summary,tool-failure-cause,message,context-composition}.ts`、`packages/opencorvus/src/tool/{truncation,dispatcher,run-script-bridge,run-script-execution}.ts`、`packages/opencorvus/src/hooks/{index,dispatch,runtime}.ts`、`packages/opencorvus/src/runtime/subagent-runtime.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`。
  - 桌面端界面：`packages/overlay/src/components/{OfficePreview.controller,OfficePreview,DocxOutline,ComposerModelSelector}.ts(x)`、`packages/overlay/src/utils/docx-outline.ts`、`packages/overlay/src/styles/surfaces/composer.03-references.css`、`packages/overlay/src/components/settings/{ExpertSquadMarketPreview,market-presentation}.ts(x)`、`packages/overlay/src/components/settings/expert-squad/{InstalledDetail,actions,catalog-state}.ts(x)` 及 `@silurus/ooxml` 运行时高亮与选区层实现。

---

## 二、22 项确认缺陷总台账与深度根因分析

### 2.1 Slice `DQ`（后端 / 协议 / 命令行 / 原生能力，13 项）

| 编号 | 级别 | 类别 | 可观察现象 | 直接触发点与控制流根因 | 单源根治设计 |
| --- | --- | --- | --- | --- | --- |
| `DQ-01` | High | 破碎感 | `GET /find?path=%20DQleading.txt` 与 `POST /file/replace-plan` 静默命中去掉前导空格的兄弟文件 `DQleading.txt` | `file/replace-plan.ts:76-84` `resolveScopedSearchPath` 对 `rawPath` 调用 `.trim()` 后再传给 `File.stat(trimmed)` | 仅用 `!rawPath.trim()` 判空，将原始 `rawPath` 透传给 `File.stat(rawPath)` |
| `DQ-02` | High | 破碎感 | Telegram/Discord 非法 `reply_to`（如 `"abc"`）在 `POST /channel/message` 被 200 接纳并入队，适配器 `prepareSend` 在 `begin` 前抛 `TypeError`，导致该会话后续所有合法外发消息跨重启永久队头阻塞 | 入站 `channel/ingress/schema.ts` 只检非空，未校验平台地址格式；`channel-runtime/src/delivery.ts` 在 `begin` 前捕获本地准备错误仅上报不退队 | 1) 在 `@opencorvus-ai/channel-config` 建立单一平台地址校验源（覆盖 Telegram、Discord、Google Chat），由 `ChannelIngress` 入站（400 `ChannelIngressValidationError`）、`mirror` 与各适配器共享；2) 在 `operateDelivery` 新增 `reject_local` 命令，对 `pending` 队头在 `begin` 前发生的确定性本地地址错误写入不可变 `channel_delivery_rejection` 证据并退休该不可发送队头（绝不解除 `ambiguous` 发送中队头的隔离） |
| `DQ-03` | Medium | 矛盾感 | 绑定任务被删除（已写 `task.deleted` 墓碑）后，同一通道线程再发消息被接纳进 `channel_ingress_accepted`，执行时 404 失败，后续重试被永久毒化为 409 `ChannelIngressOutcomeUnknownError` | `channel/ingress/bindings.ts:31-68` `find()` 连接 `EngineTaskTable` 但未调用 `taskDeletedInTransaction`；`outbound.ts` `enqueueTaskNotice` 也未排除已删任务 | 统一通过 `taskDeletedInTransaction` 判定墓碑状态；已删绑定在入站受理前直接返回 410 `ChannelBindingTargetUnavailableError`，不写 `channel_ingress_accepted`、`enqueueTaskNotice` 跳过墓碑任务 |
| `DQ-04` | Medium | 破碎感 | `POST /channel/message` 传入不存在的 `task_id`（404）或不可用 `model`（400）时先写 `channel_ingress_accepted` 并抢占租约，随后执行失败导致同 `request_id` 重试永久返回 409 `ChannelIngressOutcomeUnknownError` | `channel/ingress.ts:116-205` 在确定性预检（目标任务归属/存在性与 `Provider.getModel`）之前即落库受理行 | 保留既有受理行重放优先顺序；对全新请求，在写入 `channel_ingress_accepted` 前执行确定性 `model` 校验与事务内 `taskID` 存在/归属/非墓碑校验，仅预检全部通过后再受理并获取租约 |
| `DQ-05` | Medium | 矛盾感 | `POST /channel/message`、`POST /gateway/channel/:platform/message` 与 `POST /gateway/control/action` 实际返回的命名错误（400/404/409/410/502）缺失于 OpenAPI 声明 | 路由各自手写精简响应映射，未从共享权威错误集合派生 | 在 `server/routes/channel.ts` 抽出统一 `ChannelIngressErrorResponses`（400/404/409/410/502）供 `channel.message` 与 `gateway.channel.message` 共用，扩展 `ChannelIngressConflict` 包含 `TaskChannelBindingProjectConflictError`/`TaskGlobalProjectBindingError` 等，并为 `gateway.control.action` 补齐 410 `TaskCreationAcceptedTargetUnavailableError` |
| `DQ-06` | Medium | 矛盾感 | 显式对 `.d.ts`/`.d.mts` 调用 `POST /lsp/problems` 时静默跳过文件，返回误导性 `totalErrors: 0` | `lsp/typescript-service.ts:506-511` 对显式 `paths` 仍执行 `if (declaration.test(candidate)) continue` | 仅在自动工作区发现（`paths.length === 0`）时跳过声明文件，显式 `paths` 按调用方请求如实诊断 |
| `DQ-07` | Medium | 破碎感 | ACP 客户端对 `session/request_permission` 返回 `outcome: "cancelled"` 后，当前 `session/prompt` 永久挂起直至外部发送 `session/cancel` | `acp/agent-events.ts:223-240` 在 `outcome !== "selected"` 时静默返回并清理去重集合，未驱动轮次中断 | 在 `AcpEvents` 新增 `cancelSessionTurn` 抽象方法由 `AcpPromptAgent` 接入现有 `cancel()`/`interrupt()` 主路径（无本地活跃轮次时退回 `sdk.session.abort`），使权限取消与 `deny` 保持语义分离并令当前轮次干净收敛为 `stopReason: "cancelled"` |
| `DQ-08` | Medium | 矛盾感 | `GET /file` / `File.stat` 对子目录 `.gitignore`/`.ignore` 及任意层级 `.rgignore` 忽略的文件错误返回 `ignored: false`，与 Git/ripgrep/`opencorvus-project-index.exe` 分叉 | `file/paths.ts:734-778` `createIgnoreMatcher` 仅读取工作树根目录的 `.gitignore` 与 `.ignore` | 从工作树根目录沿目标目录层级向下逐层加载 `.gitignore`、`.ignore`、`.rgignore`，使用 `ignore().test(rel)` 按目录层级与否定规则优先级逐层求值 |
| `DQ-09` | Low | 历史债 | `POST /rsi/evolve` 与 `/gateway/rsi/evolve` 在 OpenAPI 中将 `qualification`、`skillName`、`projectID` 暴露为平铺可选字段，服务端以笼统 `invalid_request` 拒收 | `rsi/contracts/mutations.ts:104-114` 未将模式/作用域条件约束编码进共享 Zod + OpenAPI 契约，`server/routes/rsi.ts` 丢弃 Zod 字段级错误文案 | 在 `RsiEvolveRequestSchema` 统一以 `.superRefine` 与 OpenAPI 条件元信息表达 `qualify`/`ablate`/`crystallize`/`project`/`global` 约束，并在 `routes/rsi.ts` 透出具体校验诊断消息 |
| `DQ-10` | Low | 矛盾感 | Feishu 回调 `message.content` 为截断 JSON（如 `{"text":"unfinished`）时被当成普通文本消息受理 | `channel-runtime/src/adapters/feishu.ts:41-51` `parse()` 在 `JSON.parse` 抛错后回退返回原字符串 `text` | 以 `{` 开头的 JSON 对象解析失败时返回 `undefined`，使入口统一按 400 `invalid body` 拒收 |
| `DQ-11` | Low | 破碎感 | `opencorvus stats --project <已注册路径或不存在ID>` 静默输出全 0 统计，且 `--help` 未说明接受哪些项目标识 | `cli/cmd/stats.ts:92-115` 将非空 `--project` 原始字符串直接传入 SQL `project_id = ?` | 只读查询 `Project.list()`（绝不触发幽灵注册），支持精确匹配已注册 `project.id` 或规范化目录路径（worktree/sandboxes）；无匹配时以明确错误非零退出，并同步更新 `--help` 说明 |
| `DQ-12` | Low | 历史债 | `POST /pty/:id/write` 用 Zod `.max()` 声明限制（JSON Schema `maxLength` 语义为 Unicode 码点），而前端与传输协议 `ptyInputPrefix` 按 JS UTF-16 `.length` 切片 | `pty/index.ts:69` 与 `transport-protocol/src/index.ts:26-33` 长度单位契约分叉 | 在 `Pty.Input` 中以共享 `PTY_INPUT_MAX_CODE_UNITS` 按 UTF-16 code units（`value.length <= PTY_INPUT_MAX_CODE_UNITS`）显式校验并在字段描述中注明单位，统一协议契约 |
| `DQ-13` | Low | 破碎感 | `opencorvus stats --models 0` 在存在模型记录时仍打印空边框 `MODEL USAGE` 盒子 | `cli/cmd/stats.ts:189-206` 先判断 `stats.models.length > 0` 再按 `modelLimit` 切片 | 先按 `modelLimit` 计算 `modelsToDisplay`，仅在 `modelsToDisplay.length > 0` 时渲染（与 `rankedToolUsage` 对齐） |

### 2.2 Slice `DQ-2`（流式运行时 / 回退 / 钩子 / 并发，4 项）

| 编号 | 级别 | 类别 | 可观察现象 | 直接触发点与控制流根因 | 单源根治设计 |
| --- | --- | --- | --- | --- | --- |
| `DQ2-01` | High | 破碎感（数据丢失） | 会话 S1 写入文件后在其 `PostToolUse` 钩子窗口内由并发会话 S2 覆写同文件；S1 执行 rewind 时静默擦除 S2 的已完成写入 | `session/rewind.ts:195`（及 `session/summary.ts:196`）调用 `FileCheckpoints.uncovered(checkpoints, patch.files, worktree)`，用步骤结束时的粗粒度 Git 树覆盖并丢弃了 S1 精确的逐工具 `FileCheckpointRecord`，误把 S2 的磁盘字节当成 S1 自己的 `afterHash` | 确立逐工具 `FileCheckpointRecord` 对其覆盖路径的权威优先权：同一批次内先保留全部 `checkpoints`，并从该批次粗粒度 Git `patch.files`（及 `session/summary.ts` 的 Git diff）中排除已由 `checkpoints` 覆盖的路径，仅保留未被工具检查点覆盖的路径交由 Git 快照处理；使 S1 rewind 精确发现磁盘内容已偏离 S1 的 `afterHash` 并以冲突跳过，保全 S2 数据 |
| `DQ2-02` | Medium | 破碎感 | 工具抛出超长错误文本（如 220KB 递归栈溢出）后直接进入模型重放与上下文预算估算，在新会话中触发不必要的额外计费压缩 | `session/tool-failure-cause.ts:28-45` `toolFailureModelText` 未对 `renderToolFailureCause(state.failure)` 设上限 | 在 `toolFailureModelText`（重放与 `context-composition` 及 `compaction-ledger` 的唯一共享入口）对失败原因文本做重复栈帧折叠 + `Truncate.headTailPreview` UTF-8 安全字节封顶（上限 16KB），完整保留错误名、首尾栈帧、文件变更回执与取消输出 |
| `DQ2-03` | Medium | 矛盾感 | `run_script` 内嵌套工具被 `PreToolUse` 钩子重写参数后，若脚本丢弃或改写返回值，父模型丢失有效参数重写回执 | `tool/run-script-execution.ts` 未收集嵌套 `invokeBridgedTool` 产出的 `metadata.hookModifiedInput` 到外层 `run_script` 结果与进度元数据 | 在 `run-script-execution.ts` 按 `rpcIndex` 收集所有嵌套调用的已脱敏 `hookModifiedInput` 回执，随进度元数据持久化（覆盖错误/取消路径）并在外层输出与 `toolFailureModelText` 中展示有界重写回执 |
| `DQ2-04` | Low | 历史债 | 声明式生命周期钩子（尤其是 `SubagentStop` 退出码 2 或 `additionalContext`）已解析并承诺 `"preserving completed outcome as feedback"`，但在派发层被静默丢弃 | `hooks/dispatch.ts:84` 与 `hooks/runtime.ts:14` 丢弃 `feedback` 且未传入 `output.feedback` 收集器 | 统一生命周期反馈回传：`notifySubagentStop` 收集有界脱敏反馈并返回，由 `subagent-runtime.ts` 与 `dispatch-agent-tool.ts` 在不改写已完成子结果的前提下向父侧移交/回执透出；其余 `void` 生命周期钩子保留结构化脱敏反馈日志且绝不对 `PostToolUse` 重复追加 |

### 2.3 Slice `DR`（桌面端可见 Web UI，5 项）

| 编号 | 级别 | 类别 | 可观察现象 | 直接触发点与控制流根因 | 单源根治设计 |
| --- | --- | --- | --- | --- | --- |
| `DR-01` | P1 | 破碎感 | DOCX 预览内查找命中后工具栏显示 `"1 of 1 match"`，但文档视口停在页首，高亮命中停留在视口下方 445px–910px 不可见区域 | `OfficePreview.controller.ts` 在 `findNext()`/`findPrev()` 后仅调用外层 `revealStage()`，而 `@silurus/ooxml` `DocxScrollViewer` 仅调用 `scrollToPage(page)` 未滚动内部文档视口至高亮矩形 | 在 `workbench-layout-contracts.ts` 新增纯几何 `computeScrollContainerRevealTop`，并在 `OfficePreview.controller.ts` 为 DOCX 查找实现单源 `revealDocxMatch`，解析当前页高亮层激活矩形并仅滚动内层 DOCX 滚动容器以显露命中（保持查找框焦点） |
| `DR-02` | P1 | 破碎感 | 组合框模型选择器在目录拉取错误展开详情后，搜索栏顶端裁切且模型列表被压缩至约 20px，`ArrowDown` 聚焦的 `dr/demo-green` 完全不可见 | `ComposerModelSelector.tsx` 将 `flex-shrink: 0` 的错误反馈区块放在 `.model-selector-popover-body` 外侧且外层 `overflow: hidden` | 保持 `.model-selector-search` 顶栏与 `.composer-model-configure-provider` 底栏固定，将账户重试、目录反馈详情与模型分组列表合并入单一可滚中区 `.model-selector-popover-scroll`，并让键盘结果导航以该滚动容器为视口，聚焦项自动完整显露 |
| `DR-03` | P2 | 矛盾感 | DOCX 大纲面板将同一页的全部 3 个标题同时标记 `aria-current="page"`，且点击第 3 个标题 `Targets` 仅跳回第 1 页顶部而非滚动至该标题段落 | `utils/docx-outline.ts`、`DocxOutline.tsx` 与 `OfficePreview.controller.ts` 仅以页码绑定大纲选中态与跳转 | 保留 `DocxHeading` 既有正文段落身份（`index` + `paragraphId`）与页内运行位置；点击标题时定位并滚动至对应 `[data-source-path="[<index>]"]` 段落；滚动时通过单源纯函数按标题视口位置计算唯一当前标题，仅标记该唯一标题为当前项 |
| `DR-04` | P2 | 矛盾感 | 专家团市场预览弹窗在跨作用域安装场景下仅显示泛化 `"Installed"` 徽章与 `"Install"` 按钮，丢失已安装作用域与目标安装作用域 | `ExpertSquadMarketPreview.tsx` 未复用 `market-presentation.ts` 的作用域呈现函数 | 直接接入 `marketInstalledBadgeKey` 与 `marketInstallActionKey`（与 `ExpertSquadMarketPanel.tsx` 共用同一事实源，零新增 i18n 键） |
| `DR-05` | P2 | 历史债 | 专家团详情页通过键盘触发 `Package actions -> Update from built-in` 完成更新后，焦点丢失到 `BODY` | `InstalledDetail.tsx:120` 使用 `<Show when={currentSquad()} keyed>` 导致同安装刷新重建子树拆毁触发按钮，且 `actions.ts` `updateCurrent` 未恢复焦点 | 将详情子树 key 锚定至 `selectedDetailKey()`（同安装刷新原地更新不拆毁按钮），并记录 `refs.packageActionsTrigger`，在 `updateCurrent` 刷新后通过守卫逻辑将丢失至 `BODY` 的焦点稳定恢复至 `Package actions` 触发按钮 |

---

## 三、横向共性审计结论（依据 `AGENTS.md` §一）

1. **通道外发队头阻塞（`DQ-02`）**：审计了全部通道适配器（`telegram`、`discord`、`googlechat`、`feishu`、`slack`、`wecom`、`dingtalk`、`msteams`、`whatsapp`、`line`、`matrix`、`mattermost`、`signal`）。其中 `telegram`、`discord`、`googlechat` 在 `prepareSend`/`prepareImage` 中做本地地址格式硬校验并抛错，将其校验统一收敛进 `@opencorvus-ai/channel-config`，并由 `ChannelIngress` 入站、`mirror`、`Delivery.reconcile` 共享，彻底消除队列级永久阻塞。
2. **通道入站预检与墓碑状态（`DQ-03`/`DQ-04`）**：横向覆盖 `POST /channel/message`、`POST /gateway/channel/:platform/message`、`ChannelIngress.message`、`selectEffect`、`bindings.find` 与 `outbound.enqueueTaskNotice`，统一遵守“确定性预检与墓碑判定先于 `channel_ingress_accepted` 落库；一旦进入执行阶段继续严格保守”的共享不变式。
3. **并发会话与回退/摘要检查点优先权（`DQ2-01`）**：全仓搜索 `FileCheckpoints.uncovered` 仅存在 `session/rewind.ts` 与 `session/summary.ts` 两处调用点；两处同步反转为“逐工具 `FileCheckpointRecord` 优先，粗粒度 Git 树仅覆盖剩余未检查点路径”，从根源杜绝跨会话污染及误归因。
4. **ACP 权限取消语义（`DQ-07`）**：核查 `AcpEvents` 与 `AcpPromptAgent` 全部权限投影及队列重建路径，确认通过既有 `cancel()`/`interrupt()` 主路径收敛，不影响正常 `allow_once`/`allow_task`/`allow_project`/`deny` 与重连重放。

---

## 四、分步实施与验证计划

1. **后端 / 协议 / 命令行 / 运行时修复（`DQ-01`..`DQ-13`、`DQ2-01`..`DQ2-04`）**：在 `D:\myhexin-local\opencorvus-wt-r26-dq-dr` 实施全部 17 项源码修复，新增聚焦正向契约测试 `packages/opencorvus/test/harness-slices-dq-dq2-remediation.test.ts` 与通道运行时单测，运行全部相关测试、类型检查、拓扑与数据库迁移检查。
2. **桌面端 UI 修复与 OpenAPI/SDK/文档同步（`DR-01`..`DR-05`）**：在工作树实施 5 项界面修复及纯 TypeScript 契约测试 `packages/overlay/test/harness-slice-dr-contracts.test.ts`，完成 `sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`overlay check:i18n` 与 `build:vite` 打包至 `dist-vite-18827`。
3. **端口 `18827` 全量实机复验与高分辨率视觉复核**：启动隔离服务端验证全部后端/CLI/ACP/流式场景，并用 Node.js Playwright 启动可见 GUI Chromium 采集 `DR-01`..`DR-05` 全部双语明暗修复截图，逐张高分辨率 `read_file` 人工审查。
4. **回填复验回执、主仓合入推送与工作树清理**：回填本方案第五节，切回主工作目录 `D:\myhexin-local\opencorvus` 保留无关脏文件、合入提交并经完整 `.husky/pre-push` 推送 `origin/main`，最后安全卸载目录联接并移除 `D:\myhexin-local\opencorvus-wt-r26-dq-dr` 与 `wt/r26-dq-dr`。

---

## 五、实机复验回执

### 5.1 自动化契约测试与静态检查

- **后端与通道正向契约测试**（`D:\myhexin-local\opencorvus-wt-r26-dq-dr`）：
  - `packages/opencorvus/test/harness-slices-dq-dq2-remediation.test.ts`：**13/13 PASS（96 expect calls）**（覆盖 `DQ-01`..`DQ-09`、`DQ-11`..`DQ-13`、`DQ2-01`..`DQ2-04`）。
  - `packages/channel-runtime/test/dq-channel-remediation.test.ts` + `discord-adapter.test.ts` + `mainstream-adapters.test.ts` + `wave41-channel-delivery.test.ts` + `harness-round9-astra-remediation.test.ts`：**57/57 PASS**。
  - `packages/overlay/test/harness-slice-dr-contracts.test.ts`：**3/3 PASS（14 expect calls）**（纯 TypeScript 几何/索引/作用域函数正向契约测试，无 DOM 自动化）。
- **类型、拓扑、迁移、OpenAPI/SDK 与文档检查**：
  - `packages/channel-config`、`packages/transport-protocol`、`packages/channel-runtime`、`packages/opencorvus`、`packages/overlay`、`packages/sdk/js` 全量 `typecheck`：**0 错误**。
  - `bun run check:module-topology`：**0 静态环、0 动态环（2160 modules）**。
  - `bun run check:database-migrations`：**OCV2 v42 PASS**。
  - `bun run check:architecture-index`：**21 docs, 100 targets PASS**。
  - `packages/sdk/js build`、`docs:api`（487 ops, 29 groups）、`api:routes-check`（73 files, 14 streams）、`docs:check`、`overlay check:i18n`（2 locales, 6098 keys, 0 diff）、`overlay build:vite`：**全部 PASS**。

### 5.2 端口 `18827` 隔离服务端实机复验（`backend=0`, `9/9 PASS`）

- 启动隔离 `OPENCORVUS_HOME` 与预构建原生二进制（`opencorvus-process-supervisor.exe`、`opencorvus-project-index.exe`）及新构建 `packages/overlay/dist-vite`：
  - `DQ-01`：`GET /find?pattern=MARKER_DQ01&path=%20DQleading.txt` 与 `POST /file/replace-plan` 均精确返回 `[" DQleading.txt"]`（200）。
  - `DQ-02`：`POST /channel/message` Telegram `reply_to:"abc"` 与 `POST /gateway/channel/discord/message` `reply_to:"abc"` 均在受理前返回 `400 ChannelIngressValidationError`；`POST /channel/delivery` `reject_local` 返回 `200 {"status":"conflict","parts":[]}`。
  - `DQ-04`：缺失 `task_id` 连续两次返回 `404, 404 NotFoundError`；缺失 `model` 连续两次返回 `400, 400 ProviderModelNotFoundError`（零 409 毒化）。
  - `DQ-05`：实机 `GET /doc` 声明全部 400/404/409/410/502 命名错误及 `/gateway/control/action` 410 `TaskCreationAcceptedTargetUnavailableError`。
  - `DQ-06`：`POST /lsp/problems` 显式检查 `["broken.d.ts","broken2.d.mts"]` 返回 `200, totalErrors: 2, codes: [1110, 1110]`。
  - `DQ-08`：`POST /file/stat`、`GET /file?path=nested` 与 `GET /find` 对子目录 `.gitignore`、`.ignore`、`.rgignore` 返回完全一致的 `[true, true, true, true, false]` 与 `["nested/shownCase.txt"]`。
  - `DQ-09`：`POST /global/rsi/evolve` 与 `/gateway/rsi/evolve` 分别返回精确 400 字段级诊断（`qualification`、`skillName`、`project`）。
  - `DQ-11 & DQ-13`：`opencorvus stats --project <已注册路径>` 退出码 0；未知选择器返回退出码 1 与清晰 `CliInputError` 文案（无 `Unexpected error` 崩溃横幅）；`--models 0` 退出码 0 且不输出空 `MODEL USAGE` 盒子。
  - `DQ-12`：实机 PowerShell PTY（`POST /pty` -> `POST /pty/:id/input` -> `DELETE /pty/:id`）对 32769 个代理对（65538 UTF-16 code units）返回 `400`，按 `ptyInputPrefix` 切分的两片均返回 `200`。

### 5.3 可见 GUI Chromium 双语明暗高分辨率视觉复核（`ui=0`, `11/11 PASS`, `pageerror=0`）

通过 Node.js Playwright 启动可见 GUI Chromium（`headless: false`, `deviceScaleFactor: 1`），分别在 `en-US dark` 与 `zh-CN light` 下完成全部 5 项界面修复实机复验，并逐张通过 `read_file` 高分辨率（`MediaResolution: "high"`）人工审查全部 10 张截图：

- `DR-01`（`verify-dr01-en-dark.png`、`verify-dr01-zh-light.png`）：DOCX 预览查找 `NEEDLE_DR01_TARGET` 后显示 `1 of 1 match` / `第 1 项，共 1 项`，内层 DOCX 视口滚动至橙色命中高亮可见区域，查找框保持聚焦。
- `DR-02`（`verify-dr02-en-dark-125.png`、`verify-dr02-zh-light-125.png`）：125% 缩放下同时存在 `catalog.read` 诊断详情展开与保留模型 `DR Local`（`Demo Blue`/`Demo Green`）时，顶部搜索栏与底部 `Configure Provider...`/`模型服务商设置...` 固定无裁切，`ArrowDown` 两次聚焦 `dr/demo-green` 自动滚动完整显露于 `.model-selector-popover-scroll` 中（43px 完整行高与清晰焦点环）。
- `DR-03`（`verify-dr03-en-dark.png`、`verify-dr03-zh-light.png`）：DOCX 目录初始仅高亮 `Overview` 唯一当前项；点击 `Targets` 后仅高亮 `Targets`（`aria-current="location"`），正文直接滚动至 `Targets` 标题段落顶部（`offsetFromTop: 24px`）。
- `DR-04`（`verify-dr04-en-dark.png`、`verify-dr04-zh-light.png`）：目标作用域切至 `Current project only` / `仅当前项目` 后，全局已安装专家团预览弹窗准确显示 `Installed · All projects` / `已安装 · 所有项目` 徽章与 `Install for this project` / `安装到当前项目` 按钮。
- `DR-05`（`verify-dr05-en-dark.png`、`verify-dr05-zh-light.png`）：键盘触发 `Package actions -> Update from built-in` / `包操作 -> 从内置更新` 并在同范围原地刷新后（零白屏加载闪烁），完成提示横幅显示且焦点环稳固停留于 `Package actions` / `包操作` 按钮（`isBody: false`）。

### 5.4 实机复验期间补充收口与收尾卫生检查

- 实机复验中发现并根治两处补充细节：
  1. `DQ-11`：`cli/cmd/stats.ts` 未知项目选择器改抛 `CliInputError`，消除外层意外崩溃提示横幅。
  2. `DR-05`：`CatalogView.tsx` 与 `catalog-state.ts` 在同范围原地刷新期间保持已就绪详情挂载（并使用 `untrack(installedDetailRead)` 防止响应式自激循环），彻底消除刷新卸载造成的白屏闪烁与焦点漂移。
- 环境卫生核验：`PORT_18827_LISTENERS=0`、`AUTH_FILES=0`，临时复验目录已全部清理。

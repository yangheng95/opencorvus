# OpenCorvus 命令行界面（CLI）二轮深度缺口挖掘与全面对齐 SOTA 实施方案（Milestone 4 / Waves M4-1～M4-4）

> 日期：2026-12-20
> 前置基线：[2026-12-20-sota-cli-experience-overhaul.md](2026-12-20-sota-cli-experience-overhaul.md)（Milestone 1 `f66903dc1`、Milestone 2 `9c48d445d`、Milestone 3 `9eab6ba76`）
> 关联架构：[03-control.md](../../current/architecture/03-control.md)、[05-config.md](../../current/architecture/05-config.md)、[06-provider.md](../../current/architecture/06-provider.md)、[17-code-work-agent-platform.md](../../current/architecture/17-code-work-agent-platform.md)、[security-permission.md](../../current/architecture/security-permission.md)
> 执行引擎：Astra（本机 `codex-cli 0.177.0`，`codex exec -m gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）
> 协调与验收：主代理负责缺口裁决、四波次编排、逐文件代码复核、正向契约测试与全仓门禁复验、多尺寸真实可见 ConPTY 终端截图目检及精确选择性提交推送。

---

## 一、Recall（用户要求、硬约束与全量 91 文件深度审计结论）

### 1.1 用户原始要求
- 首轮：`当前的opencorvus cli体验完全对标不了sota，请你调查sota的cli完整设计，找到缺口，对齐sota体验。你来协调和验收astra工作`（已完成 M1–M3 交付）。
- 本轮深化：`挖掘缺口并对齐sota`。

### 1.2 硬约束（遵循 `AGENTS.md`）
1. **单一事实来源与零兼容壳**：CLI 严格消费 OpenCorvus 既有 Session Runtime、Permission Authority、Durable Inbox、Worktree、TodoStore、Conversation Projection 与生成 SDK；禁止新增平行状态机、fallback、旧协议兼容层或伪消息。
2. **禁止宿主端流程门**：斜杠命令与快捷键仅响应用户显式操作，不得嗅探自然语言或强迫 LLM 选择工具；全部 LLM 交互保持流式（`stream: true`）。
3. **小范围权威后端缝隙必须同步生成**：若涉及 HTTP 路由/OpenAPI/SDK 扩展（如 `session.rewind` 预览令牌、`session.abort` `expectedInputMessageID`、新工作树会话创建或只读会话模型投影），必须通过 `bun run --cwd packages/sdk/js build` + `bun run docs:api` 同步生成，并通过 `api:routes-check` 与 `docs:check`。
4. **全仓门禁零违例**：`check:module-topology -- --index`（零新增 SCC、零禁用依赖）、`check:dead-code`（本任务文件 0 违例）、`typecheck`、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`；绝不使用 `--no-verify`。
5. **测试与验收红线**：非 UI 契约、状态、协议与渲染纯函数必须编写聚焦正向测试，禁止负向断言测试与 UI 自动化测试；全部终端视觉与多尺寸缩放（`60×20`、`80×24`、`120×40`、`180×50`）必须通过隔离可见 GUI 终端 + 人工 `read_file` 截图目检验收；隔离测试必须同时设置 `OPENCORVUS_TEST_PROCESS_ROOT` 与 `OPENCORVUS_HOME` / `OPENCORVUS_TEST_HOME`。
6. **双语一致性与工作区保护**：全部新增与存量面向用户的正文、标题、控件、提示、错误摘要、空状态、收据与无障碍文案均支持 `en-US` / `zh-CN`；严格保护仓库其他并行任务更改及既有 `.git/index.lock`，每波次通过独立临时 `GIT_INDEX_FILE` 精确暂存并提交推送。

### 1.3 二轮全量代码审计结论（主代理 + Astra 只读扫描全部 91 个 CLI 文件、12,711 行源码）
对照 Claude Code、OpenAI Codex CLI、Gemini CLI 与 OpenCode，在 `HEAD`（`a5b51b1b6`）上核实以下 **8 项 P0 关键缺陷**、**10 大类 P1 核心缺口**与 **P2 视觉/终端/本地化缺口**（以下源码路径相对于 `packages/opencorvus/src/`）：

#### P0 — 关键安全、可靠性与正确性缺陷
1. **P0-01 — 权限卡片未渲染即夺取焦点导致误批**：`cli/interactive/dialogs.ts:179–196` 在事件到达时立即接管键盘焦点，而渲染滞后于 60 ms 定时器（`cli/interactive/app.ts:475`）且首选项为 `allow_once`，用户正在敲 `Enter` 发送引导语时可能直接误批权限。
2. **P0-02 — Shell 与网络权限预览丢失关键命令信息**：`cli/interactive/dialogs.ts:37–81` 误把 `resource.commands[].subcommand` 当字符串（后端 `permission/shell-scope.ts` 为数组），丢弃子命令与参数，且未渲染网络权限 `resource.endpoint`，也未关联当前 `toolCallID` 的脱敏调用预览。
3. **P0-03 — 瞬态 SSE 断流直接退出交互终端并误中止远端轮次**：`cli/execution/events.ts:66` 配置 `sseMaxRetryAttempts: 1`，`cli/interactive/app.ts:515–520` 与 `turn.ts:35–54` 将任意流结束/断连视为致命错误，丢失草稿、退出终端甚至误调 `session.abort`。
4. **P0-04 — `/rewind` 确认未绑定用户审阅的预览边界**：`cli/interactive/slash.ts:284–325` 两次独立请求间若发生新写入，实际回退范围可能与预览不一致；且仅提供单一“恢复并派生”动作，未拆分纯派生与纯恢复文件选项。
5. **P0-05 — 服务商激活确认文案低报持久化范围**：`cli/interactive/onboarding.ts:64–75` 询问“在此项目中启用？”，但 `provider.discovery.activate` 实际写入**用户全局**配置与凭据（远端附着时影响服务端宿主）。
6. **P0-06 — `pr` 命令无条件 `--force` 强制重置本地分支**：`cli/cmd/pr.ts:26–67` 会覆盖既有 `pr/<num>` 本地提交且静默忽略 fork remote/upstream 失败。
7. **P0-07 — `/compact` 忽略 `false` 返回值误报压缩成功**：`cli/interactive/slash.ts:252–260` 丢弃 `session.summarize` 返回的布尔值（`validSummary === true`），失败时仍打印“压缩完成”且无前后 Token 对比。
8. **P0-08 — 取消未绑定预期输入轮次且直连 Shell 中止未汇合**：`cli/execution/actions.ts:81–88` 与 `server/routes/session/lifecycle.ts:377–402` 无 `expectedInputMessageID` 护栏，可能误杀队列后继轮次；`app.ts:304–318` 直连 Shell 取消未等待后端回执。

#### P1 — 高影响 SOTA 体验与工程缺口
1. **键盘与输入编辑（M4-2）**：`Alt+B`/`Alt+F`/`Alt+Backspace`/`Alt+D` 拆成 `Esc` + 字符在生成中会**误触发中止**；缺失 `Ctrl+Left/Right`、`Ctrl+Z`/`Ctrl+_` 撤销/重做、`Ctrl+Y` 粘贴环、`Ctrl+P/N` 历史、`Ctrl+D` 非空前向删除、`Esc Esc` 快速回退、`?` 空行快捷键浮层；软折行上下移动与宽字符列对齐漂移；提交失败丢失草稿；`/editor` 打开空草稿；历史文件无跨进程锁与损坏恢复。
2. **粘贴、图片、引用与补全（M4-2）**：大段多行粘贴未折叠为原子可展开占位芯片（`[Pasted text #1 · 42 lines · 3.8 KB]`）；无非括号粘贴防误提交与未闭合粘贴恢复超时；缺失全平台剪贴板图片粘贴（`Ctrl+V` / `/paste`）；`@` 补全排除了目录与带引号路径且无拖放路径识别；**高亮补全项按 `Enter` 被忽略并直接提交残缺文本**（`app.ts:421–445`）；补全替换可能重复后缀；命令目录打开后不热刷新。
3. **统一投影、实时活动、语义 Markdown 与终端集成（M4-3）**：交互层与轮次层重复投影同一事件流；恢复历史丢失直接 Shell 输出归属、助手/部件错误、重试状态、压缩分界与失败工具后已落盘的文件变更（`Message.observedFileChanges`）；子代理 `delegate_agent` 实时进度与 `todo.updated` 清单被丢弃或压扁；运行中仅显示 `Working` 缺乏耗时/步令牌/重试/计价遥测；`markdown.ts` 仅 16 词正则高亮、丢失表格对齐/嵌套列表/引用续行，而仓库已内置 `micromark`；大草稿会裁掉审批卡片头部、宽字符行尾光标边界有偏、帧渲染未缓存且忽略输出背压；未消费已探测的 `capabilities.progress`（OSC 9;4 进度条）、动态窗口标题与审批/完成提醒、`TERM=dumb` 降级与语义主题。
4. **核心工作流、工作树、无头自动化与全量本地化（M4-4）**：
   - `opencorvus -w/--worktree` 无法直接创建全新工作树会话（被 `cmd/run.ts:102` 拒绝）；缺失 `-r/--resume` 快捷项与丰富会话选择器（相对时间、目录/分支、活动态、预览）；切换会话丢失模型覆盖与变体；取消首启引导残留空会话；无效配置模型阻塞修复且显示模型未反映 Agent 级覆盖。
   - `Shift+Tab` 未轮换完整安全预设（缺 `read-only` 规划态）；缺少高频 SOTA 斜杠命令（`/plan`、`/effort`/`/variant`、`/rename`、`/export`、`/undo`、`/memory`、`/instructions`、`/btw`、`/login`/`/connect`、`/config`、`/doctor`、`/tasks`、`/missions`、`/agents`、`/todos`、`/ledger`、`/copy code`、`/mcp` 操作、`/skills` 详情、`/model default` 重置）及交互收件箱编辑/移除/重排/提升/恢复暂停队列（后端 `server/routes/session/inbox.ts` 已齐备，且需补客户端 `requestID`）。
   - 子代理会话树待办权限/提问被父会话过滤导致父端无声卡住；人工审批等待计入流停滞计时器；无头 `run`/`exec`/`-p` 未解析位置参数中的 `@file` 引用、`-f`/`-i` 贪婪数组吞噬后续提示词、JSONL 终态 `result` 缺少用量/费用/覆盖率/耗时/步数且增量 `value` 呈二次方膨胀、`--show-usage` 把未定价模型显示为 `$0.0000`、缺 `--timeout`/`--output-format`/`--request-id`/`--max-turns`/`--append-system-prompt`；`review` 将自然语言拼入 `$ARGUMENTS` 而未做真实 Git 校验与统计；`status`/`doctor` 单项失败掩盖全盘结果且未比较 CLI 与服务端版本；`config validate --json` 丢失结构化路径；`mcp`/`export`/`uninstall`/`pr` 错误退出码不一致；`github-impl.ts` 残留旧渲染与全局 Git 配置泄漏；多处帮助、诊断、进度、收据文案未完全覆盖 `en-US` / `zh-CN`。

---

## 二、四波次分阶段实施方案（Waves M4-1 ～ M4-4）

### Wave M4-1：安全、正确性与会话/流/收件箱可靠性底座（全量 P0 + P1-06）
- **后端小缝隙（同步 `packages/sdk/js build` + `docs:api`）**：
  1. `session/rewind.ts` & `server/routes/session/messages.ts`：预览返回绑定当前消息边界与检查点的 `previewToken`；应用回退时校验该令牌，失配返回明确冲突错误。
  2. `server/routes/session/lifecycle.ts`：`session.abort` 增加可选 `expectedInputMessageID`，仅当当前活跃轮次匹配该输入 ID 时中止（不传时保持显式全会话中止语义）。
- **交互与执行层**：
  1. **P0-01 + P1-06D/E（`dialogs.ts`、`app.ts`、`i18n.ts`）**：审批/提问卡片在完成首帧真实渲染后才解锁确认键与单键热键（切换卡片重新加锁）；显示 `1/N` 待处理计数、来源子会话/代理、截止倒计时与自动答复提示；修正单选空格误提交、自定义回答 `Esc` 仅退出编辑、失败重试重置选择与窄屏不可选标记前置。
  2. **P0-02（`dialogs.ts`、`app.ts`、`transcript.ts`）**：修复 `resource.commands[].subcommand` 数组解析、支持 `resource.endpoint` 网络目标，并按 `messageID`/`toolCallID` 关联脱敏工具入参预览。
  3. **P0-03（`events.ts`、`app.ts`、`turn.ts`）**：交互会话采用带指数退避（250 ms～4 s）的重连订阅器 + 状态横幅 + 完整快照对账，保留未发送草稿，区分网络瞬断与操作者主动中止。
  4. **P0-04（`slash.ts`）**：`/rewind` 传递 `previewToken` 并提供独立动作选项（恢复文件并派生 / 仅派生对话 / 仅恢复文件 / 取消），遇过期冲突自动刷新预览。
  5. **P0-05 + P1-05D + P1-10C/D（`onboarding.ts`、`app.ts`、`slash.ts`）**：激活确认明确标明目标宿主（本机或附着 URL）与**用户全局** vs **项目默认**范围；先于创建空根会话执行目标级首启引导；配置模型无效时回退可恢复选择；展示并同步 Agent/会话级真实有效模型。
  6. **P0-06 + P1-10H（`cmd/pr.ts`、`cmd/mcp.ts`、`cmd/export.ts`、`cmd/uninstall.ts`）**：`pr` 检出前校验本地分支分叉（仅显式 `--force` 允许重置），透传远端与上游配置错误；统一 `mcp`/`export`/`uninstall`/`pr` 失败非零退出码。
  7. **P0-07（`slash.ts`）**：消费 `session.summarize` 布尔回执，失败显式报错，成功展示压缩前后上下文 Token 与占比变化。
  8. **P0-08 + P1-06A/B/C/F/G/H（`actions.ts`、`turn.ts`、`interactions.ts`、`app.ts`、`slash.ts`）**：按 `expectedInputMessageID` 精确取消、汇合直连 Shell 中止、等待人工决策期间暂停流停滞计时、按 `inputMessageID` 关联活跃状态、退出前汇合进行中的写操作、订阅并展示子代理会话树待处理权限/提问、补齐收件箱客户端 `requestID` 串行队列与实时预览行及 `/queue edit|remove|move|promote|resume|send` 交互操作。
- **验收**：新增聚焦正向测试覆盖全部 8 项 P0、重连对账、子代理权限、收件箱全操作与安全退出码 + 既有全量 CLI & 会话测试 + 全仓门禁，独立提交推送。

### Wave M4-2：SOTA 编辑器、快捷键、大粘贴折叠、剪贴板读图与智能补全
- **键盘协议与解析（`terminal/input.ts`、`terminal/lifecycle.ts`）**：原子解码 `Alt+B/F`、`Ctrl+Left/Right`、`Alt+Left/Right`、`Alt+Backspace`、`Alt+D`（绝不拆出裸 `Esc` 误杀生成）、`Ctrl+Z`/`Ctrl+_` 撤销、`Ctrl+Shift+Z`/`Alt+Shift+Z` 重做、`Ctrl+Y` 粘贴环、`Ctrl+P/N` 历史、`Ctrl+V` 剪贴板图片、`Ctrl+T` 待办折叠、`Ctrl+D` 非空前向删除；非括号多行粘贴脉冲保护与未闭合括号粘贴超时恢复；集中键盘协议能力声明。
- **文档模型与历史/剪贴板（`interactive/composer.ts`、`history.ts`、`editor.ts`、中性 `cli/argv.ts`）**：支持软折行 + 单元格宽度感知的垂直移动与首选列保持、字词导航与删除环、事务级撤销/重做、原子大粘贴折叠芯片（`[Pasted text #1 · N lines · X KB]`，可展开、可整块删除/撤销、提交时精确还原原文）、原子图片附件芯片、失败提交草稿保留、`/editor` 带出草稿；跨进程安全且容错损坏 JSON 的历史存储；跨平台剪贴板图片读取（Windows PowerShell / macOS `pngpaste`&`osascript` / Linux `wl-paste`&`xclip`）复用 `sdk.attachment.create`。
- **补全与快捷交互（`interactive/completion.ts`、`interactive/app.ts`、`execution/attachments.ts`）**：统一引用解析（文件 + 目录 + 引号路径 + `#L10-L40` + 自然标点）；**高亮补全项按 `Enter` 接受、`Tab` 补全不提交**；完整 Token 范围替换消除后缀重复；`@` 支持目录与引号路径自动补全及拖放路径识别；`Esc Esc` 空草稿快速回退、`?` 空行快捷键浮层；目录变更热刷新与加载态反馈。
- **验收**：全面正向单元测试 + 实机 ConPTY 键入/粘贴/补全/剪贴板验证 + 全仓门禁，独立提交推送。

### Wave M4-3：语义 Markdown、统一流式投影、实时活动与终端原生集成
- **统一会话投影与完整恢复（`interactive/transcript.ts`、`execution/events.ts`、`output/tools.ts`）**：消除双路重复投影；恢复历史完整还原持久化直接 Shell 输出、助手/部件错误、重试倒计时、压缩分界、来源引用及失败工具已落盘文件变更（`Message.observedFileChanges`）。
- **实时工程活动面板（`interactive/app.ts`、`output/tools.ts`、`terminal/diff.ts`）**：订阅 `todo.updated` 渲染可折叠清单（`Ctrl+T`）、渲染 `delegate_agent` 子代理实时状态行（子会话/当前工具/工具计数/耗时）、运行态遥测行（轮次耗时/已完成步 Token/活跃工具数/重试状态/计价覆盖率）、可展开工具输出与结构化 Diff 块/文件分页（修正 `+++ `/`--- ` 误判与伪 `+0 -0`）。
- **语义 Markdown 与多语言高亮（`terminal/markdown.ts`）**：基于仓库已声明的 `micromark` 分离解析与单元格渲染，支持表格列对齐与按内容比例分宽、嵌套/有序列表悬挂缩进、引用续行边框、多语言语法着色、OSC 8 可点击链接与已校验本地文件路径、折叠式思考框（切换 `/thinking` 不丢失历史推理）。
- **视口渲染与终端原生能力（`terminal/screen.ts`、`terminal/capabilities.ts`、`cli/ui.ts`）**：单遍行预算分配保证大草稿永不裁切审批卡片、修正宽字符边界光标定位、活跃块随窗口缩放重排、布局缓存与帧合并+背压感知；带框输入区与用户/助手清晰视觉层级；60/80 列窄屏优先级裁剪与 120/180 列宽屏扩展状态栏；语义 `/theme`（`auto`/`dark`/`light`/`high-contrast`）与 `cli/ui.ts` 遵循 `NO_COLOR`；接入 OSC 9;4 进度条、动态窗口标题及退出还原、审批/完成响铃提醒与 `TERM=dumb` 安全模式。
- **验收**：纯函数与渲染契约测试 + 四种终端尺寸（`60×20`、`80×24`、`120×40`、`180×50`）实机可见 ConPTY 截图目检 + 全仓门禁，独立提交推送。

### Wave M4-4：SOTA 完整工作流、全新工作树、无头自动化与双语收官
- **工作树与会话体验（`cmd/run.ts`、`cmd/resume.ts`、`cmd/fork.ts`、`execution/session.ts`、`interactive/app.ts`）**：支持全新 `-w`/`--worktree` 创建独立托管工作树会话（含归属与失败回滚）、`-r`/`--resume` 快捷选项、富会话选择器（相对更新时间、目录/分支、活动态、预览）、跨 `/new`/`/fork`/`/resume` 保留有效终端偏好。
- **完整斜杠命令与模式体验（`interactive/slash.ts`、`interactive/commands.ts`、`interactive/onboarding.ts`）**：`Shift+Tab` 轮换完整安全预设（`read-only`/`auto`/`full-access`）并展示清晰模式徽章；单一类型化命令注册表统一 `/help`、补全、快捷键与本地化；新增 `/plan`、`/effort`/`/variant`、`/rename`、`/export`（Markdown/文本/JSON，含附着会话）、`/undo`、`/memory`、`/instructions`、`/btw`（复用 `session.createSideChat`）、`/login`/`/connect`（含远端授权）、`/config`、`/doctor`、`/tasks`、`/missions`、`/agents`、`/todos`、`/ledger`、`/copy code`、`/mcp` 连接/断开/认证、`/skills` 详情、`/model default` 重置。
- **无头自动化与诊断收口（`cmd/run.ts`、`cmd/review.ts`、`cmd/config.ts`、`cmd/github-impl.ts`、`execution/{run,diagnostics,target}.ts`、`output/{jsonl,progress}.ts`、`cli/run-error.ts`）**：共享位置 `@file` 引用解析（管道输入保持字面原样）、修复 `-f`/`-i` 贪婪数组参数（`nargs: 1` 可重复）、补齐 `--output-format`、`--timeout`、`--request-id`、`--max-turns`、`--append-system-prompt` 与统一 Schema 兼容性校验；升级 JSONL `result` 为 `schemaVersion: 2`（含 `inputMessageID`/`model`/`usage`/`costUSD`/`billingCoveragePct`/`durationMs`/`stepCount`/`finishReason`）并消除增量 `value` 二次膨胀；修复 `--show-usage` 未定价 `$0.0000`；`review` 做真实 Git 引用解析与统计并支持交互/无头双态；`status`/`doctor` 独立探针 + 版本一致性检查 + 修复命令提示；结构化 `config validate --json`；统一监听地址解析；`github-impl.ts` 复用共享渲染与作用域 Git 恢复；补全全部 CLI 表面的 `en-US`/`zh-CN` 双语文案与 4 份双语官网文档。
- **最终验收**：全量 CLI + 会话回归测试 + 四尺寸双语可见 ConPTY 实机交互截图人工复核 + 全仓门禁全通 + 精确提交并推送至 `origin/main`。

---

## 三、分波次实施与验收记录

### Wave M4-1 实施与主代理独立验收（2026-12-20）

- **实施范围（38 个源码/测试/SDK/文档文件 + 本规格及索引共 41 文件）**：
  - 后端权威缝隙与 SDK/API 同步：`src/session/rewind.ts`（生成并校验绑定消息与检查点边界的 `previewToken`）、`src/session/fork-errors.ts`（`RewindPreviewStaleError` 409 冲突）、`src/server/routes/session/messages.ts`、`src/server/routes/session/lifecycle.ts` & `src/server/native-control-peer.ts` & `src/session/prompt/state.ts`（`session.abort` 支持可选 `expectedInputMessageID` 精确轮次围栏与跨进程转发）、`src/server/error{,-handler}.ts`，并完整同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与双语 `reference/api.mdx`。
  - 全部 8 项 P0 与 P1-06 可靠性底座：`src/cli/interactive/dialogs.ts`（首帧真实渲染焦点栅栏 `markRendered`/`armed`、`subcommand` 数组与网络 `endpoint` + 关联脱敏调用预览、多卡 `[1/N]`/子会话/截止倒计时、修复单选空格与自定义编辑 `Esc` 及重试重置）、`src/cli/execution/{events,interactions,turn,actions,inbox,session,target}.ts`（指数退避重连与完整快照对账、人工等待暂停流停滞计时、子代理会话树权限/提问聚合、`Activity` 按 `inputMessageID` 关联、带 `requestID` 的串行收件箱变更）、`src/cli/interactive/{app,slash,onboarding,transcript,i18n}.ts`（`/rewind` 绑定 `previewToken` 与拆分动作、`/compact` 真实布尔回执与前后 Token 对比、完整 `/queue` 编辑/移除/提升/移动/恢复/立即发送与队列预览、首启目标宿主与全局/项目范围诚实披露及先于建空会话执行、Agent/会话有效模型解析、退出汇合全部写操作）、`src/cli/cmd/{pr,mcp,export,uninstall,session}.ts`（`pr` 分支分叉防覆盖守卫与全部失败路径非零退出码）。
- **主代理独立复核与实测数据**：
  - 独立复跑 6 组核心 CLI 与后端会话回归套件（`m4-reliability.test.ts`、`interactive-contracts.test.ts`、`run-transport.test.ts`、`startup.test.ts`、`prompt-cancellation-occurrence.test.ts`、`sota-session-fork.test.ts`）：**80 pass / 0 fail / 387 assertions**（Astra 并行验证全量 19 个 CLI 测试文件 + 6 组后端套共 233 pass / 0 fail，且 `m4-reliability.test.ts` 10/10 通过中文语言环境）。
  - 全仓门禁通过：`api:routes-check`（50 文件 / 14 流）、`docs:check`（465 操作 / 28 组）、`check:package-topology`（10 包）、`check:architecture-index`（21 文档）、`typecheck`、`check:module-topology -- --index`（零环零违例）；`check:dead-code` 对全部本波次文件 0 违例。

### Wave M4-2 实施方案与 Recall（2026-12-20）

- 用户要求在 M4-1 之上完成 P1-01 E1–E7、P1-02A–E、P1-03A–D。交付双语键盘、文档编辑、粘贴与图片、引用与补全、失败恢复和并发历史。只改本波次，保留共享索引及锁文件，不提交或推送。使用从 HEAD 初始化的独立索引检查模块拓扑，协调者负责可见 Windows 伪控制台（ConPTY）复核。
- 已读 AGENTS.md、本方案、首轮方案、控制架构、M4-1 实现和测试、生成客户端、文件搜索、附件上传与提示部件源码。基线为 `878461e4a` 和 `dd4c3f57d`。全仓检索显示参数拆分由配置、编辑器和 MCP（Model Context Protocol，模型上下文协议）共享，编辑器反向依赖命令实现；键盘解析由交互入口消费，Composer 同时服务对话框和主草稿，不能把占位符交给审批或提问。隔离索引核对目标文件与 HEAD 一致。
- 输入流先拆裸 Esc 会中止活动轮次，旧粘贴只等闭合标记。先解析完整组合键，按块保护普通多行文本，按空闲计时恢复括号粘贴，能力探测统一。按字素和显示单元映射物理行与首选列，文档事务同时保存原文块、游标和附件。提交、历史与外部编辑使用原文，删除与恢复保持原子性。
- 旧补全只看光标前缀，Enter 直接提交且目录固定。共享引用范围解析，替换完整区间，区分补全与执行，按服务器事件刷新目录，取消过期查询。核对 find.files 空查询默认只有目录，需同时请求文件；目录保留尾斜杠及本地目录媒体类型。图片与远程文件复用 attachment.create。保留 M4-1 回退预览和审批焦点契约。
- 旧提交先清空、异步失败无恢复点。按输入消息和入队回执识别接受边界，保留后续输入。历史 JSON（JavaScript Object Notation，数据交换格式）沿用字符串数组，锁内重读、隔离损坏文件并原子发布，处理并发写和陈旧锁。范围限项目命令行本地历史与草稿，不改调度、任务、使命、会话持久化、后端接口或数据库。
- 验收使用隔离运行目录，新增正向文档及协议契约，真实服务器验证目录与图片字节。运行两种语言的全部 CLI 测试、typecheck、check:package-topology、check:architecture-index、check:module-topology -- --index、check:dead-code 及文档检查。真实跨平台剪贴板、终端按键协议与可见布局需另记实测范围。
- **主代理独立复核与实测数据（2026-12-20）**：
  - 逐文件复核 `src/cli/argv.ts`、`src/cli/interactive/composer.ts`、`src/cli/terminal/input.ts`、`test/cli/m4-composer.test.ts` 等全部 25 个波次文件。
  - 独立复跑 6 组 CLI 测试套件（`m4-composer.test.ts`、`interactive-contracts.test.ts`、`m4-reliability.test.ts`、`dispatch.test.ts`、`terminal-render.test.ts`、`run-error.test.ts`）：**85 pass / 0 fail / 342 assertions**（Astra 并行验证英/中双语全部 CLI 套件各 183/183 通过）。
  - 全仓门禁通过：`typecheck`（0 错误）、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:module-topology -- --index`（1,440 模块 / 8,140 边 / 0 环）；`check:dead-code` 对全部本波次文件 0 违例。

### Wave M4-3 实施方案与 Recall（2026-12-20）

- 用户要求在 M4-1、M4-2 基线 `ef93c0c51` 上完成 P1-07A–G、P1-08A–F、V1–V10 与终端集成。仅改本波次文件，保留真实索引和锁，不暂存、提交或推送，不改后端、协议、持久化或无关并行工作。协调者负责可见 Windows 伪控制台四尺寸截图目检。
- 已读仓库规范、两轮命令行方案、审计报告第 7、8 节及 P2.1–2.2、生成客户端、运行与交互代码、测试和依赖配置。全仓搜索定位到 `app` 与 `turn` 各建投影，`transcript` 仅靠本机提交记住直接命令，`tools` 仅成功时读差异，`todo.updated` 已有监听但缺重连快照。交互会话独占部件投影，轮次仅关联输入、取消、超时和最终回执，保留无头事件输出。以 `UserInputProvenance.read`、服务端状态、真实完成步和传输协议的文件证据还原历史、错误、推理、重试、子代理与待办。限定为会话客户端展示，不改任务、使命或队列调度。
- 旧正则逐行提交使表格与活跃段落失去原文，嵌套样式互相重置。按需加载已声明的 micromark，解析结构与单元格排版分离，按原文、宽度、调色板缓存，保留已完成内容的原生滚动历史。按区块行数解析补丁，复用对话框预览翻页。终端语义主题和旧输出共用颜色策略，新文案统一双语。
- 旧布局分别计算卡片、草稿前缀和全文，帧写入忽略背压。改为先分配决策卡、页脚和输入框再容纳活动区，同步计算字素位置与换行，合并等待排空的帧，保留真实可见后才可审批的约束。终端生命周期统一管理进度、标题、提醒和清理。风险包括窄屏截断、重复回放、未验证的链接及控制符注入。
- 验收在独立运行目录执行全部中英文命令行套件、聚焦正向协议与纯函数测试、启动耗时、类型检查、包与架构索引检查、独立临时索引模块拓扑、死代码和文档检查。可见终端 60×20、80×24、120×40、180×50 的实际外观与原生宿主支持待协调者实测。
- **主代理独立复核与实测数据（2026-12-20）**：
  - 逐文件复核 `src/cli/terminal/{theme,highlight,markdown,diff,screen,width,lifecycle,capabilities}.ts`、`src/cli/interactive/{status,transcript,app,dialogs,slash,i18n}.ts`、`src/cli/output/tools.ts`、`src/cli/execution/{events,turn}.ts`、`src/cli/ui.ts`、`src/cli/cmd/interactive.ts` 与 `test/cli/m4-render.test.ts` 等全部 24 个波次文件。
  - 独立复跑 6 组核心 CLI 套件（`m4-render.test.ts`、`terminal-render.test.ts`、`interactive-contracts.test.ts`、`m4-composer.test.ts`、`m4-reliability.test.ts`、`startup.test.ts`）：`en-US` 与 `zh-CN` 双语均 **112 pass / 0 fail / 492 assertions**（Astra 并行验证全量 CLI 套件双语各 216/216 通过；冷启动 `--help`/`--version` 实测 53.6–77.6 ms 且零急切加载 `micromark`）。
  - 全仓门禁通过：`typecheck`（0 错误）、`check:package-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:module-topology -- --index`（1,444 模块 / 8,177 边 / 0 环）；`check:dead-code` 对全部本波次文件 0 违例。

> 后续波次验收记录将依次追加于此。

### Wave M4-4 实施方案与 Recall（2026-12-20）

- 用户要求在 `f9a7c2c29` 上完成会话与工作树、命令与完整安全预设、无头执行、审查、诊断、双语文档与验收。本次只交付工作区差异，禁止操作真实索引、暂存、提交、推送或修改并行任务。已读全仓规则、本方案及前三波记录、审计第 4、5、9、10 节与 P2.3、控制与配置架构、客户端、命令实现、测试和构建配置。独立索引检查发现生成客户端和接口文档已有并行差异，保存并区分已有差异。
- 全仓检索确认入口校验阻断全新工作树，选择器取全量，切换只传助手和思考偏好。复用工作树创建与移除、派生隔离、全局游标搜索、会话状态与终端生命周期。将命令别名、参数提示、补全与帮助统一，实时读目标服务，避免跨目录读写、混淆会话或泄露配置。
- 无头入口把管道与位置参数提前合并，格式识别另存选项，输出直接序列化累计增量，完成回执缺用量。共享准备、取消与原子发布，按本轮完成步汇总计价。公开提示和命令目前没有步数与附加指令参数，以现有消息身份与扩展数据传入会话循环，沿用运行时步数上限且不放宽已有约束。不改变数据库结构、调度或任务及使命控制协议。
- 审查模板把整段参数代入命令，现有差异接口只覆盖工作区和默认分支。保留工作区接口，为精确分支合并基点和唯一提交增加只读比较，为真实指令来源读取现有快照。诊断由整组拒绝改成独立探针，统一监听地址、配置脱敏与错误定位。消除 GitHub 独立工具显示和全局身份写入，修正分页、显示宽度和人类可读收据。
- 验收包括客户端和接口文档再生成、隔离双语全部命令行测试、相关后端正向契约、真实目标与 Git 比较、冷启动中位数低于 100 毫秒、类型、包、架构、路由、文档、独立临时索引拓扑及死代码检查。终端可见截图和外部认证按实际证据单列。

#### M4-4 实施与复核

- 全新工作树先绑定目标目录再创建助手，失败时由原目标移除。选择器使用服务端标题搜索与复合游标，终端切换保留模型、推理、主题和输出设置。帮助、补全和分派共用类型化命令表。旁支提问独立订阅与取消，认证复用目标主机的发现、授权和模型投影。
- 无头执行统一位置引用、字面管道、请求标识、步数限制、时限和结果发布。逐行 JSON 的终态版本为 2，增量仅传变化及序号，计价按完成步骤的词元覆盖率统计。精确 Git 比较与指令来源新增只读接口，提示和命令新增两个可选字段。核对生成前后的 OpenAPI（接口描述规范），变更仅在 `vcs.review`、`session.instructions`、`session.prompt`、`session.command`，保留生成文件中已有的并行改动。未改数据库结构。
- 排查命令重试、摘要和诊断。重试命中已完成的输入时可直接核对真实回复，无需等待另一次终态事件。检查手动与自动压缩、任务根、使命检查点、会话控制租约、重试、重启和跨会话投递。HEAD 与工作区对照均发现两条摘要测试写入了完成文本，缺少生产处理器同事务写入的压缩标记。修正测试替身使用 `Session.publishCompactionCheckpoint`，保留生产校验。单项探针失败保留其余结果，本地诊断和导出从项目身份启动，无效模型仍可读取数据库信息与历史。
- 隔离运行命令行 22 个测试文件，英文和中文各 227 项通过、1,154 条断言。后端提示及命令身份 31 项通过、122 条断言。为了遵守本轮 Git 限制，临时预加载器只将一次性测试仓库的初始化改用 `git fast-import` 和 `git read-tree`，共享夹具未改动。客户端构建与双语接口文档生成通过，路由检查覆盖 50 个文件和 14 条流，文档检查覆盖 467 个操作和 28 组。包拓扑覆盖 10 包，架构索引 21 篇。
- 验收边界包括真实服务、受控流式模型、附着客户端、独立临时索引和正向协议测试。未操作用户窗口、外部账号或真实远端仓库。可见终端四尺寸人工截图、系统剪贴板与外部授权仍未实测。
- 补充复验：修正本地诊断提前加载无效模型后，两种语言各复跑 6 个相关套件，均为 67 项通过、540 条断言。类型检查通过。独立索引基于并行更新后的 `12455d383`，1,471 个模块、8,316 条边、0 环、11 项独立导入通过。Knip 6.57.0 在本波次文件中为 0，整仓仍报告范围外的 `orchestrator/agent-coordination-session-lifecycle.ts`、`rsi/index.ts` 和 `packages/script/src/packaged-task.ts`，退出码 1。
- 冷启动按仓库的 Bun.spawnSync 方式交错运行四组各 21 个独立进程。帮助与版本中位数英文为 80.93 / 78.93 毫秒，中文为 76.04 / 79.02 毫秒。并发验收时存在慢样本，单次最高超过 1 秒，首轮 Node 子进程计时英文帮助中位数 106 毫秒。未操作共享 Git 索引，未提交、推送。
- **主代理独立复核与实测数据（2026-12-20）**：
  - 逐文件复核 6 个新增模块（`run-options.ts`、`interactive/commands.ts`、`interactive/inspect.ts`、`execution/export.ts`、`execution/review.ts`、`test/cli/m4-workflows.test.ts`）、8 处后端/模板精确缝隙（`Vcs.review`、`InstructionPrompt.sessionSources`、`session/loop.ts` `maxSteps`/`appendSystemPrompt` 与路由/OpenAPI/SDK 同步）及双语 `cli.mdx` 文档。
  - 独立复跑 7 组核心 CLI 与后端套件（`m4-workflows.test.ts`、`commands-sota.test.ts`、`headless.test.ts`、`dispatch.test.ts`、`run-error.test.ts`、`startup.test.ts`、`session-prompt-idempotency.test.ts`）：`en-US` **63 pass / 0 fail / 566 assertions**，`zh-CN`（5 组 CLI 套件）**41 pass / 0 fail / 442 assertions**。
  - 全仓静态门禁全通：`typecheck`（0 错误）、`check:package-topology`（10 包）、`check:architecture-index`（21 文档）、`api:routes-check`（50 文件 / 14 流）、`docs:check`（467 操作 / 28 组）、`check:control-lease-owners`（20 所有者 / 23 站点）；`check:dead-code` 对全部本波次文件 0 违例。

### 四尺寸双语真实可见 Windows ConPTY 终端视觉验收（2026-12-20）

- 通过独立隔离运行目录（`OPENCORVUS_TEST_PROCESS_ROOT` / `OPENCORVUS_HOME`）+ 受控流式模型 + Node.js `@lydell/node-pty`（真实 Windows ConPTY）+ 可见 Chromium xterm.js（`headless: false`）执行全套 4 尺寸双语交互验收，全部 4 个会话退出码为 `0`、浏览器控制台/页面错误为 `0`，并验证原生终端协议（`OSC 9;4` 进度条设置与退出清除、动态窗口标题设置与 `\x1b[23;0t` 恢复）。
- 人工 `read_file` 逐张目检 7 张实机截图均无截断、错位、叠字或对比度缺陷：
  1. `60×20` 窄屏（`en-US`）：10 行多行草稿存在时，来袭审批卡片（`Permission required`、`Invocation`、`Path`、`Directory`、`Grant scope`、全部 3 个热键选项与提示行）完整可见零裁切，窄屏状态栏完整保留 `● ASK` + 模型 + 队列 + `Online`。
  2. `80×24` 标准屏（`en-US`）：`micromark` 语义 Markdown 精确呈现左/中/右表格对齐、引用续行左边框、嵌套有序/无序列表悬挂缩进、嵌套粗体/斜体/代码/删除线、TS 多语言语法高亮圆角代码块，以及 7 行大粘贴折叠芯片 `[Pasted text #1 · 7 lines · 0.2 KB]`。
  3. `80×24` 快捷键浮层（`en-US`）：空行按 `?` 完整展示全部键盘快捷键浮层。
  4. `120×40` 开发屏（`en-US`）：实时 `To-dos 1/4 · Ctrl+T` 四态着色清单（`✓`/`▸`/`○`/`×`）、`Shift+Tab` 切换至 `● READ-ONLY` 蓝徽章及 `@src/` 目录与文件补全。
  5. `120×40` 变更分页器（`en-US`）：`/diff workspace` 方向键切换至 `[4/4] src/greeting.ts +3 -0 · @@ -0,0 +1,3 @@`，标题/块头/新增行语义着色清晰。
  6. `180×50` 宽屏（`zh-CN`）：宽屏中文状态栏（含模式/助手/模型/上下文/缓存/费用/队列/连接/分支/沙箱/授权/网络）与宽屏快捷键提示、中文表格居中/右对齐、Rust 语法高亮、直连 `!node` 命令输出解包与 `/context` 可视化进度条完整清晰。
  7. `80×24` 动态缩放（`zh-CN`）：由 `180×50` 实时缩放至 `80×24`，边框、状态栏优先级裁剪与中文排版自动收敛零错乱。

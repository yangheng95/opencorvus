# OpenCorvus 命令行界面（CLI）对标 SOTA 体验重构与 Astra 分里程碑实施验收方案

> 日期：2026-12-20
> 关联架构：[03-control.md](../../current/architecture/03-control.md)、[05-config.md](../../current/architecture/05-config.md)、[06-provider.md](../../current/architecture/06-provider.md)、[17-code-work-agent-platform.md](../../current/architecture/17-code-work-agent-platform.md)、[security-permission.md](../../current/architecture/security-permission.md)
> 执行引擎：Astra（本机 `codex-cli 0.177.0`，`codex exec -m gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）
> 协调与验收：主代理负责架构设计、按里程碑驱动 Astra 实施、逐文件代码复核、全仓门禁与正向契约测试复验、真实隔离终端验收与选择性提交推送。

---

## 一、Recall（原始要求、硬约束、全仓核查与 Astra 只读深度审计结论）

### 1.1 用户原始要求
- `当前的opencorvus cli体验完全对标不了sota，请你调查sota的cli完整设计，找到缺口，对齐sota体验。你来协调和验收astra工作`

### 1.2 硬约束（遵循 `AGENTS.md`）
1. **单一事实来源与零兼容壳**：CLI 作为 OpenCorvus 既有 Session Runtime（会话运行时）与生成 Software Development Kit（SDK，软件开发工具包）的轻量终端客户端；禁止复制第二套 Agent Loop、第二套权限引擎、第二套队列或影子状态，禁止 fallback（后备路径）与过渡兼容层。
2. **禁止宿主端流程门与伪消息**：斜杠命令仅处理用户显式输入的控制指令，不得嗅探自然语言或强迫大语言模型（Large Language Model，LLM）选择工具；所有 LLM 请求保持流式（`stream: true`）；严禁伪造用户/助手消息或伪造侧边栏元数据。
3. **跨平台原生二进制兼容与零新原生依赖**：全部终端交互与渲染使用纯 TypeScript + 仓库既有成熟依赖（`yargs`、`zod`、`@clack/prompts`、`fuzzysort`、`diff`、`jsonc-parser`、`micromark`、`Intl.Segmenter`、`node:tty`/`node:readline`），必须同时兼容源码运行、`bun build --compile` 独立二进制（`src/launcher.ts` / `src/overlay-launcher.ts`）、Windows Console Pseudoterminal（ConPTY，Windows 控制台伪终端）、macOS 与 Linux，且通用能力不硬绑定 Bun 专属接口。
4. **全仓门禁零违例**：
   - `bun run check:module-topology -- --index`（零新增强连通分量 Strongly Connected Component，SCC，以及零违例禁用依赖）
   - `bun run check:dead-code`（Knip 零孤立文件、未声明依赖或无用二进制）
   - 若涉及 HTTP 路由/OpenAPI/SDK 缝隙变更，必须通过 `bun run --cwd packages/sdk/js build` + `bun run docs:api` 同步生成，并通过 `bun run api:routes-check` 与 `bun run docs:check`
   - `bun run --cwd packages/opencorvus typecheck`、`bun run check:package-topology`、`bun run check:architecture-index`
5. **保护并发工作区修改**：严禁修改、覆盖或混入无关并行任务改动（包括但不限于 `packages/opencorvus/src/cli/cmd/sandbox.ts`、`packages/opencorvus/test/cli/sandbox.test.ts`、`packages/opencorvus/src/rsi/**`、`packages/opencorvus/src/config/{model-reference-validation,update-global}.ts`、`packages/opencorvus/src/session/{index,message,runtime-context,wake-hub}.ts`、`packages/overlay/**`、`specs/current/architecture/{02-data,05-config,rsi-genome,security-permission}.md`）。每个里程碑验收通过后只精确 `git add` 本任务文件、合并远端并自动推送。
6. **测试与验收红线**：非 User Interface（UI，用户界面）的契约、解析、执行、协议、渲染纯函数与真实后端集成必须编写聚焦正向测试，禁止负向断言测试，禁止任何 UI 自动化测试或截图基线测试；交互式终端外观与键鼠体验通过真实隔离可见终端运行与人工目检验收。所有测试隔离进程必须同时设置有效绝对路径 `OPENCORVUS_TEST_PROCESS_ROOT` 与 `OPENCORVUS_TEST_HOME`（复用 `bootstrapIsolatedTestRuntime` / `currentTestChildEnvironment`），严禁触碰用户生产数据库与凭据。
7. **产品界面语言一致性**：交互式 CLI 面向用户的正文、标题、控件、提示、错误摘要与空状态均需支持当前界面语言（`en-US` / `zh-CN`），保留用户/模型原文、文件路径、品牌与技术标识原貌。

### 1.3 SOTA CLI 完整设计基准（对标 Claude Code / OpenAI Codex CLI / Gemini CLI / OpenCode）
综合 2025–2026 四大主流前沿（State-of-the-Art，SOTA）AI Coding/Agent CLI 官方设计与实测：
1. **极速冷启动与零副作用元命令**：`--help`、`--version`、参数校验、自动补全在 <150ms 内返回，不打开数据库、不建缓存目录、不向 stderr 泄漏 JSON 日志；帮助菜单按用户心智清晰分组。
2. **默认交互式终端体验（`$0 [prompt..]`）**：
   - 无参数直接启动状态化交互终端（保留原生滚动回溯 Scrollback + 底部增量重绘活动区与持久化多行输入框），带参数直接带初始提示词进入交互；传入 `-p/--print` 或非 TTY 管道输入时自动进入干净的非交互/脚本模式。
   - 多行输入（`Ctrl+J` / `Shift+Enter` / `Alt+Enter` / 行尾 `\`）、括号粘贴保护（Bracketed Paste，防止多行代码粘贴误提交）、按字素簇（Grapheme Cluster）与终端显示单元格宽度（CJK/Emoji 对齐）安全编辑、持久化历史与 `Ctrl+R` 反向搜索、`Ctrl+G` 外部 `$VISUAL`/`$EDITOR` 编辑、Tab 下句预测与补全。
   - 内联模糊下拉菜单：`@path` / `@path#L10-L40` 工作区文件引用、`/<cmd>` 本地与服务端斜杠命令目录、`!command` 直接在会话上下文内执行 Shell 命令。
   - 流式增量渲染：Token 级实时输出 Markdown（标题/列表/代码块语法着色/单元格对齐表格）、可选思考链（`--thinking` / `/thinking`）、全覆盖工具活动行（旋转指示器、耗时计时、受控实时 Bash 输出尾、着色 Unified Diff 差异块）。
   - 内联人机协作：非阻塞事件循环中内联弹出权限审批卡片（严格展示服务端授权的 `request.choices`，单键/方向键确认，支持附带拒绝理由）与澄清提问卡片（单选/多选/自定义输入），支持中途 `Esc`/`Ctrl+C` 精准中止当前轮次、运行中直接输入执行中途中舵（Steer，`next_step`）或排队下一轮（`Tab` / Queue，`next_turn`）。
   - 完整斜杠命令体系：`/help`、`/new`、`/clear`、`/model`、`/agent`、`/mode`、`/compact`、`/context`、`/diff`、`/rewind`、`/fork`、`/resume`、`/review`、`/init`、`/mcp`、`/skills`、`/status`、`/cost`、`/copy`、`/editor`、`/steer`、`/queue`、`/permissions`、`/thinking`、`/exit`，加上自动发现 `.opencorvus/commands/*.md`、`.claude/commands/*.md` 与 Model Context Protocol（MCP，模型上下文协议）Prompts。
   - 零摩擦首启引导：无可用模型或凭据时自动复用本地发现（`ProviderDiscovery.scan()`）引导一键接入或登录。
3. **工程级无头自动化与顶层工作流命令**：
   - `run`（别名 `exec`）与根 `-p/--print`：统一本地/远端（`--attach`）目标解析，真实远端附件字节上传，流式默认输出 + 干净 stdout/stderr 分离，支持 `--last`/`-c`、`-s/--session`、`--fork`、`--worktree`（正确切换至返回的 `forked.directory`）、`-i/--image`、`-C/--cd`、`--output-schema`、`-o/--output-last-message`、`-q/--quiet`、`--color <auto|always|never>`、`--no-stream`、`--thinking`、`--show-usage`、可脚本化退出码与非交互权限快速失败（`InteractionRequired`）。
   - 顶层高频工作流命令：`resume [sessionID] [--last] [--all]`、`fork [sessionID] [--last] [--worktree]`、`review [--uncommitted | --base <branch> | --commit <sha>] [prompt]`、`config [show|get|set|unset|path|edit|validate]`、`status`、全面升级的 `doctor`（统一覆盖 CLI/终端/配置/Provider 与模型投影/沙箱执行级别/Git/数据库/附着服务端/桌面能力）。

### 1.4 全仓核查与 Astra 只读深度审计关键根因（证据索引）
主代理与 Astra（`codex exec -m gpt-6.3-astra -s read-only`，遍历全部 43 个 `src/cli/**` 文件与 1,327 个生产模块 / 7,596 条静态依赖边）核实以下 P0/P1 根因：
1. **P0 — `--help` 导入期触发 SQLite 打开/迁移与 JSON 日志泄漏**：
   - `src/index.ts:1–40` 静态全量导入 24 个命令模块，触达 1,162 个模块（全仓 88%）。
   - 导入链 `src/index.ts` → `cmd/run.ts` → `bootstrap.ts` → `server.ts` → `session/agent-runtime-metadata.ts:16–22` 在顶层调用 `RuntimeTemplateRegistry.get(id)`，进而调用 `EffectiveGenome.resolvePrompt()` → `GenomeTreeCache` → `genome-repo.ts:726–734` → `Database.transaction` → `Database.Client()`，在 yargs 解析 `--help` 之前就打开并迁移已存在的 SQLite 数据库，且此时 `Log.init()` 尚未执行，Pino 默认向 `fd 2` 输出原始 JSON 日志。
   - 另 `src/global/index.ts:89–108` 存在顶层 `await initializeOpenCorvusRuntimeDirectories()` 与缓存版本清空副作用；`src/runtime/shims.ts:20–79` 在顶层同步触发 `system-proxy.ts` 子进程探测（2 秒超时）。
2. **P0 — 默认交互入口完全缺失**：`src/index.ts` 未注册 `$0`，且 `src/overlay-server.ts` 已完全独立于 `src/index.ts`（桌面 Tauri、容器、SDK 均显式传 `serve` 或使用 `overlay-server` 产物），因此普通 CLI 可安全独占 `$0 [prompt..]`。
3. **P0 — `run` 权限挂死与会话污染、附着模式多处正确性缺陷**：
   - `cmd/run.ts:379–385` 在创建会话时持久化写入 `question: deny`，污染后续交互续聊；`cmd/run.ts:492,627` 遇到 `permission.asked` 仅打印等待提示后永久挂死，且不处理 `question.asked`、不调用 `sdk.session.abort()`。
   - `cmd/run.ts:346–355,732–739` 在 `--attach` 未传 `--dir` 时返回 `undefined`，导致服务端 `DirectoryRequiredError`；`--attach -f` 发送本地 `file://` URL 给远端而非调用 `sdk.attachment.create` 上传字节；`--fork` 丢弃工作树分支返回的 `forked.directory`。
   - `run-error.ts:4–10` 仅匹配原始参数里的 `"run"`，无法覆盖 `exec` 与根 `-p/--print`。
4. **P0/P1 — 流式渲染与工具覆盖极度匮乏**：
   - `cli/ui.ts:113` `UI.markdown()` 为空壳透传，`UI.input()` 为一次性单行 `readline`，色码硬编码无 `NO_COLOR`/`--color`；
   - `cmd/run.ts:579–604` 仅在 `part.time?.end` 输出文本/思考，忽略实时 `message.part.delta`（后端 `processor.ts:1815–1845` 与 `/event` SSE 已完整下发文本与推理增量）；
   - `cmd/run.ts:427–446` 仅支持 12 个工具且只渲染终态，遗漏 `apply_patch`、`delegate_agent`、`process`、`run_script`、`code_intel`、`memory`、`capability_search`、`question` 等，无旋转指示器/耗时/流式 Bash 尾；
   - `src/shell/output.ts:73–101` 仅发布前缀预览，需在既有单源中补齐受控脱敏 `tail` 以支持实时滚动终端输出。
5. **P1 — 若干小型后端/SDK 契约缺口与历史 CLI 缺陷**：
   - `src/server/routes/session.ts:1978–1997` 手动读取 `clearInbox` 未在 OpenAPI/SDK 声明；`session.inbox.enqueue`（L2706–2716）与 `harness-protocol.ts:81–96` 未透传 `inbox.ts` 已支持的 `variant`；`app.ts` 尚无轻量 `Command.catalog()` 投影（`Command.list()` 会触发远端零参 MCP prompt）；
   - `src/session/composer-prediction.ts:90–106` 限定仅右侧栏对话可用，需泛化支持合法独立助手会话；
   - `src/config/config.ts:1082–1113` 的 `Config.Overlay` 目前不含 `permission_mode` / `security_preset` / `sandbox`（且 `mergeOverlay` 未执行 `resolveSecurityPreset`）；需结合现有 `Config` / `EffectiveConfig` / `PermissionAuthority` 安全架构审慎落盘会话级安全策略覆盖或明确命令行作用域；
   - `cmd/run.ts` 已将 `-s` 绑定 `--session`（有测试与文档契约），故保留 `-s` 为 `--session`，沙箱参数采用 `--sandbox`；
   - `cmd/models.ts:33,57` 与 `cmd/upgrade.ts` 失败未设非零退出码；`cmd/mcp.ts:494` 用 `command.split(" ")` 破坏带空格路径；`cmd/session.ts:602–616` 表格用 UTF-16 `.length`/`.padEnd` 导致中文错位；`cli/error.ts:35` 过时宣称不支持 MCP 认证；`packages/web/src/content/docs/{,zh-cn/}{,reference/}cli.mdx` 存在不存在的 `--share`/`--port` 漂移。
   - **重要约束提醒**：`cli-minimal` 会裁掉 `question`、`delegate_agent`、`code_intel`、`memory`、`skill`、`capability_search`、`run_script`，绝不得为图启动快而暗中切换交互 CLI 默认 profile。

---

## 二、三里程碑分阶段实施方案

### Milestone 1：极速无副作用 CLI 启动与模块化命令架构
- **目标**：`--help`、`--version`、补全、参数校验与命令分发实现 <150ms 级响应，零 SQLite 打开/迁移、零目录与缓存副作用、零日志泄漏；保持 `bun build --compile`（`cli` 与 `overlay-server` 两种 flavor）与 `knip` 完整兼容；清理高影响既有 CLI 小缺陷。
- **范围**：
  - `packages/opencorvus/src/agent/runtime-template-registry.ts`：从现有 `definitions` 导出无副作用的 `metadata(id)`（含 `dispatchAdapterID`、`exactRuntimeContract` 等静态契约字段，不调用 `corePromptSeed()`）。
  - `packages/opencorvus/src/session/agent-runtime-metadata.ts`：改用 `RuntimeTemplateRegistry.metadata(id)`，彻底消除导入期触发 `EffectiveGenome` → SQLite。
  - `packages/opencorvus/src/installation/version.ts`（新增）& `src/installation/index.ts`：抽离零重依赖版本/渠道常量。
  - `packages/opencorvus/src/runtime/shims.ts`：拆分为轻量早启 `installEarlyProcessShims()`（嵌入式环境与工作目录恢复 + AI SDK 静默，无子进程）与按需调用的 `installRuntimeProcessShims()`（含系统代理探测）。
  - `packages/opencorvus/src/cli/{index,registry,startup,exit}.ts`（新增）& `src/index.ts`：
    - 单一命令描述符注册表，所有业务处理器使用字面量动态 `import(...)`（保证 Bun 静态打包与 Knip 可达性）；
    - 按类别分组的清晰 `--help` 排版；
    - 统一提前参数校验与错误输出（`cli/error.ts` 去重依赖并修正 MCP 认证提示；`cli/run-error.ts` 准确识别 `run`/`exec`/根 `-p` 的 JSON 模式）；
    - `startup.ts` 负责激活完整 shims、`--profile`、`Log.init`（且启动日志不记录原始用户 prompt 正文，仅记录命令与标志摘要）与进程错误日志。
  - `packages/opencorvus/src/cli/network.ts`：拆分纯参数声明与运行时配置读取。
  - 将其余非并行占用命令文件（`cmd/{acp,auth,db,doctor,export,generate,github,import,ledger,mcp,mission,models,permission,pr,question,run,serve,session,stats,task,uninstall,upgrade}.ts` 与 `cmd/debug/*.ts`）转为轻量描述符 + 懒加载实现；对并行任务占用的 `cmd/sandbox.ts` 在注册表中作为外部懒加载子命令挂载，**绝不修改 `cmd/sandbox.ts`**。
  - 顺手修复已核实缺陷：`cmd/models.ts` 与 `cmd/upgrade.ts` 错误退出码、`cmd/mcp.ts` 引号安全命令分词、`cmd/session.ts` 终端显示宽度对齐表格、`cmd/generate.ts` 保留全部具名导出。
- **验收标准**：
  - 新增正向测试：`test/cli/startup.test.ts`、`test/cli/dispatch.test.ts`（使用 `bootstrapIsolatedTestRuntime` 隔离环境，覆盖空白库与**预置数据 SQLite 库**两种状态，验证 `--help`/`--version`/`run --help`/无效参数后 DB 未被打开或修改、stderr 无 JSON 日志、stdout 精确完整、实测墙钟耗时）。
  - 既有 CLI 测试全通过：`test/cli/{attach,attached-commands,import,ledger-render,network-options,run-client,run-error,run-file,run-transport}.test.ts`。
  - 门禁全通过：`typecheck`、`check:dead-code`、`check:module-topology -- --index`、`check:package-topology`、`check:architecture-index`。

### Milestone 2：统一执行客户端、自适应流式渲染引擎、无头自动化对齐与顶层 SOTA 命令
- **目标**：构建单一权威 CLI 执行客户端与跨平台终端渲染内核；让 `run`（别名 `exec`）与根 `-p/--print` 对齐 SOTA 自动化体验；补齐 `resume`、`fork`、`review`、`config`、`status` 与全面升级的 `doctor`；修复全部附着/附件/权限/中止/文档漂移缺陷。
- **范围**：
  - **小型后端与 SDK 缝隙（同步 `packages/sdk/js build` + `docs:api`）**：
    - `src/server/routes/session.ts`：为 `session.abort` 声明可选 `{ clearInbox?: boolean }` 请求体 Schema；为 `session.inbox.enqueue` 透传既有 `variant` 字段（同步 `src/runtime/harness-protocol.ts`）；
    - `src/server/routes/app.ts`：为 `command.list` 支持轻量 `catalog=true`（复用 `Command.catalog()`，不展开远端零参 MCP prompt）；
    - `src/shell/output.ts` & `src/tool/live-metadata-sink.ts`：在既有单源中补充有界脱敏 `tail` 与单调字节偏移 `outputBytes`，支持流式 Bash 输出尾预览；
    - `src/session/composer-prediction.ts`：泛化允许合法独立助手会话使用下句预测（不伪造侧栏元数据）；
    - **会话安全策略与作用域**：在 `src/config/config.ts` / `src/config/effective.ts` / `src/permission/authority.ts` 严格依据现有安全边界（不触碰并行已改文件），确认是否通过现有会话覆盖层或显式运行期配置契约安全支持 `--preset` / `--permission-mode` / `--sandbox`（严格遵守托管策略优先与不隐式扩大权限）。
  - **自适应终端与流式输出内核**：
    - `src/cli/terminal/{capabilities,width,markdown,diff}.ts`：`NO_COLOR`/`FORCE_COLOR`/`--color`/真彩/256/16 色、主机中立显示单元格宽度与字素簇、增量流式 Markdown（含代码块高亮与单元格对齐表格、控制字符净化）、彩色 Unified Diff。
    - `src/cli/output/{tools,progress,jsonl,result}.ts`：全工具家族（含 `apply_patch`、`delegate_agent`、`process`、`run_script`、`code_intel`、`memory`、`capability_search`、`question`、`todo`、MCP、Browser/Computer、Work-Artifact 等）的 pending/running/completed/error 渲染、旋转指示器与耗时、流式 Bash 尾、清晰 stdout/stderr 分离、稳定 JSONL 事件流、`-o/--output-last-message` 与 `--output-schema`（直接消费权威 `result.info.structured`，不从 Markdown 猜 JSON）。
  - **共享执行客户端（`src/cli/execution/`）**：
    - `target.ts`（统一本地 in-process 与 `--attach` 远端解析，自动补齐目录）、`attachments.ts`（本地 `file://` 与附着态 `sdk.attachment.create` 真字节上传，支持 `--file`/`-f` 与 `--image`/`-i`）、`session.ts`（统一合法独立会话筛选、`-c/--continue`/`--last`、`-s/--session`、`--fork`、`--worktree` 含 `forked.directory` 重绑定）、`events.ts` + `turn.ts` + `interactions.ts` + `inbox.ts` + `actions.ts`（单目录 `/event` SSE + 快照对账、轮次关联文本与推理实时流、真实 `sdk.session.abort()` 中断、无头态遇未授权权限/提问时快速失败返回明确 `InteractionRequired` 并干净结算己方轮次、绝不持久化 `question: deny`）。
  - **升级与新增顶层命令**：
    - `run`（别名 `exec`）与根 `-p/--print` 全量 SOTA 标志（保留 `-s` 给 `--session`，新增 `--last`、`-i/--image`、`-C/--cd`、`--worktree`、`--output-schema`、`-o/--output-last-message`、`-q/--quiet`、`--color`、`--no-stream`、`--show-usage` 及已核准的安全策略标志）。
    - `cmd/review.ts`（`--uncommitted` / `--base <branch>` / `--commit <sha>` / 自定义指令）。
    - `cmd/config.ts`（`show` / `get` / `set` / `unset` / `path` / `edit` / `validate`，复用既有保留注释的 JSONC 配置服务并自动脱敏密钥）。
    - `cmd/status.ts`（聚合认证/默认模型/项目配置/Git/沙箱/MCP/运行中服务端探测）与升级后的 `cmd/doctor.ts`（全栈健康诊断 + `--json`/`--strict`）。
    - `cmd/resume.ts` 与 `cmd/fork.ts`（支持 `--last`、`--all`、`--worktree` 及 TTY 交互会话选择器）。
    - 同步修正 `packages/web/src/content/docs/{,zh-cn/}{,reference/}cli.mdx` 过期文档漂移。
- **验收标准**：
  - 新增聚焦正向测试：`test/cli/terminal-render.test.ts`、`test/cli/headless.test.ts`、`test/cli/commands-sota.test.ts` + 扩展 `test/cli/run-transport.test.ts` 与真实服务端集成验证（覆盖附件上传、实时文本/推理流、结构化输出、`-o` 落盘、工作树重绑定、无头权限快速失败、主动中止保留队列、并发与多项目隔离）。
  - 全部仓库门禁通过：`packages/sdk/js build`、`docs:api`、`api:routes-check`、`docs:check`、`typecheck`、`check:dead-code`、`check:module-topology -- --index`、`check:package-topology`、`check:architecture-index`。

### Milestone 3：默认 SOTA 交互式终端（`opencorvus` / `opencorvus "prompt"`）
- **目标**：直接运行 `opencorvus`、`opencorvus "prompt"`、`opencorvus resume` 或 `opencorvus fork` 即进入高质感、跨平台、支持原生滚动回溯的交互式 AI 工程终端，复用 Milestone 2 执行客户端与渲染引擎。
- **范围**：
  - 仅在普通 CLI（`src/index.ts` / `cli/registry.ts`）注册 `$0 [prompt..]`，保留显式子命令优先级，并在 `-p/--print` 或非 TTY 管道输入时自动转入无头执行；`src/overlay-server.ts` 原样保留 `DefaultServeCommand`。
  - `src/cli/terminal/{lifecycle,input,screen}.ts`：
    - 原始模式（Raw Mode）生命周期与同步紧急终端恢复（正常退出、信号、未捕获异常、外部编辑器切换均 100% 恢复光标/粘贴模式/终端状态）；
    - 跨 Windows ConPTY / macOS / Linux 按键与括号粘贴解析器（`Enter` 发送/中途中舵、`Ctrl+J`/`Shift+Enter`/`Alt+Enter`/行尾 `\` 换行、`Tab` 补全/下句预测/运行中排队 `next_turn`、`Shift+Tab` 切换模式或 Agent、`Esc` 关弹层或中止生成、`Ctrl+C` 中止轮次/双击退出、`Ctrl+D` 空输入退出、`Ctrl+R` 历史搜索、`Ctrl+L` 清视口、`Ctrl+G` 外部编辑器、`Ctrl+U/K/W/A/E`、分片 Bracketed Paste、CRLF 归一化、宽字符/字素簇光标移动与删除）；
    - 滚动回溯友好的增量视口渲染器（`screen.ts`）：已完成块写入原生 Scrollback，底部活动区采用同步输出（`\x1b[?2026h`...`\x1b[?2026l`）零闪烁重绘，响应终端窗口 Resize。
  - `src/cli/interactive/{app,composer,history,completion,slash,dialogs,editor,onboarding,i18n}.ts`：
    - 欢迎头（版本、目录、Git 分支、当前模型/Agent/策略、快捷提示）与持久化状态底栏（模型/变体、Agent、有效策略、上下文占比进度条/Token/缓存命中率/费用、队列计数、快捷键提示）；
    - 完整斜杠命令目录：`/help`、`/new`、`/clear`、`/model`、`/agent`、`/mode`、`/compact`、`/context`、`/diff`、`/rewind`、`/fork`、`/resume`、`/review`、`/init`、`/mcp`、`/skills`、`/status`、`/cost`、`/copy`、`/editor`、`/steer`、`/queue`、`/permissions`、`/thinking`、`/exit` + 服务端动态 `Command.catalog()`（`.opencorvus/commands/*.md`、`.claude/commands/*.md`、MCP Prompts）+ `@file`（`find.files` + `fuzzysort`）模糊补全 + `!command`（`session.shell`）内联 Shell；
    - 内联非阻塞权限审批卡片（严格按 `request.choices` 展示，支持附带拒绝说明）与澄清提问卡片（多题、单/多选、自定义输入、禁用项、拒绝）；
    - 跨会话输入历史持久化、`Ctrl+R` 增量反查、`$VISUAL`/`$EDITOR` 外部草稿编辑、Tab 下句预测接入；
    - 零摩擦首启引导（复用 `ProviderDiscovery.scan()` 与 `auth` 流程，仅在真实用户交互确认后激活并校验可运行模型投影）；
    - 完整 `en-US` / `zh-CN` 双语终端界面文案。
- **验收标准**：
  - 新增聚焦正向非 UI 测试：`test/cli/interactive-contracts.test.ts`（按键/粘贴/CRLF 解析、CJK/Emoji 字素簇编辑、补全排序、斜杠命令分发、权限/提问/队列/中舵/下句预测/会话费用/编辑器往返/终端状态恢复的真实非 UI 契约测试）。
  - **真实可见终端实测与人工视觉验收**：在隔离环境下通过可见 Windows Terminal / PowerShell 启动真实 `opencorvus` 交互会话（对接可控流式本地 Provider，覆盖中英混排、Emoji、长代码块与表格、多行粘贴、实时工具与彩色 Diff、内联权限审批、内联多选提问、中途中舵与排队、`Esc`/`Ctrl+C` 中止、`/context`、`/diff`、`/resume`、`NO_COLOR`、窗口缩放与干净退出），采集真实终端截图并通过 `read_file` 人工逐张目检确认无错位/残影/乱码/卡死。
  - 全仓门禁全通 + `git status --short` 确认并行改动毫发无损 + 精准提交并合并推送至 `origin/main`。

---

## 三、分里程碑实施与验收记录

### Milestone 1 验收记录（2026-12-20）

- **实施范围（55 个文件）**：
  - 消除导入期 SQLite 触发：`src/agent/runtime-template-registry.ts`（新增无提示词求值的 `metadata(id)`）与 `src/session/agent-runtime-metadata.ts`。
  - 轻量版本与早启分流：`src/installation/version.ts`、`src/installation/index.ts`、`src/runtime/shims.ts`（拆分 `installEarlyProcessShims` 与 `installRuntimeProcessShims`）。
  - 轻量命令注册与分组帮助：`src/index.ts`、`src/cli/{index,registry,command-info,startup,exit,network,error,run-error,logo,ui}.ts`、`src/cli/terminal/width.ts`，并将所有非并行命令描述符转为字面量动态懒加载（`cmd/sandbox.ts` 作为受保护并行文件保持零修改、由注册表懒挂载）。
  - 缺陷修复：`cmd/models.ts` 与 `cmd/upgrade.ts` 补齐失败退出码 `1`、`cmd/mcp.ts` 引入引号安全命令分词（`splitMcpCommand`）、`cmd/session.ts` 表格改用字素簇显示单元格宽度对齐 CJK 标题、`cli/error.ts` 去除重依赖并更新 MCP 认证提示、`cli/logo.ts` 遵循 `no-color.org` 非空 `NO_COLOR` 规范且移除 Bun 专属 `Bun.color` 绑定。
- **主代理独立复核与实测数据**：
  - 11 组 CLI 测试套件（含新增 `test/cli/startup.test.ts` 与 `test/cli/dispatch.test.ts`）：**76 pass / 0 fail / 279 assertions**。
  - 空运行目录与预置 SQLite 运行目录下 `--help` / `--version` / `run --help` / 无效参数校验：数据库字节、修改时间、表结构与目录列表均保持原样，stderr 零 JSON 日志泄漏；实测冷/热启动延迟约 **66–144 ms**（对比重构前 ~3,000 ms + 导入期打开迁移数据库）。
  - 静态与架构门禁：`bun run --cwd packages/opencorvus typecheck` 通过、`bun run check:package-topology` 通过（10 包零环）、`bun run check:architecture-index` 通过（21 文档）、`bun run check:dead-code` 对全部 55 个本轮 CLI 文件 0 报错（唯一剩余项为受保护并行文件 `packages/opencorvus/src/rsi/index.ts`）、`bun run check:module-topology -- --index` 对精确暂存集通过。
  - 并行改动保全：`git status` 确认 `cmd/sandbox.ts`、`runtime/harness-protocol.ts`、`src/rsi/**`、`packages/overlay/**` 等并行改动均未被修改或混入暂存。

### Milestone 2 实施补充（2026-12-20）

#### Recall

- 本轮要求按第二阶段交付后端、终端、共享执行客户端、命令、双语文档与真实隔离验证。协调方负责选择性提交，本轮不操作索引、不提交、不推送。以第一阶段源码和上述验收标准为基线，新增启动目标 100 ms。
- 复核了全局规则、第一阶段入口、配置及安全架构、SDK 生成器、会话路由、命令目录、权限账本、传输故障和附件测试。全仓调用点显示 steer 的驱动层还单独筛掉 variant，须和协议同步。权限账本首条事实不可改写，按调用读取有效配置。项目层已展开预设，须保留托管来源的约束，覆盖仅写根会话已有 metadata，拒绝越权并在再次读取时复核。无数据库结构变更。
- 原 run 在会话粒度消费事件，附件缺失远端字节，等待未区分请求归属。复用已生成客户端、根会话身份、消息父子关系、待处理快照与终态回执。订阅先于提交，取消仅限当前输入，已有请求由原操作者结算。保留故障注入的超时与精确错误合同。检查普通与工作树目录绑定、跨轮次、跨项目、权限与问题、队列保留。任务与 Mission 继续由原入口调度。
- 依次修改后端并再生成，抽离纯渲染、执行与输出模块，挂载懒命令，补测试与文档。按本节原验收命令运行，模块拓扑使用工作区改动在临时目录构造独立快照。冷启动、平台信号、运行时依赖与并行改动的影响以实测记录为准。

#### 独立可执行文件冷启动补充方案

固定版本 Bun 1.4.3 在 Windows 上用实际 CLI 入口与内嵌 worker 编译，普通构建的 11 次元命令均成功且无目录与日志副作用，但耗时 1184–1741 ms。CommonJS 不支持现有入口的顶层 await。按 [Bun 字节码说明](https://bun.com/docs/compiler/bytecode) 试验 ECMAScript Modules（ESM，标准模块）字节码后，根帮助实测 89 ms，耗时仍有波动。构建可能增大可执行文件，需使用同版本编译器与运行时。在原有 build-artifact 服务中统一普通 CLI 的编译选项，build.ts 与 build.local.ts 共同消费。保持 overlay-server 参数原样。验证编译后的帮助、参数校验、真实处理器、运行目录及源代码启动时间。

#### 本轮核验（交协调方复核，未提交）

- 指定 CLI 14 个文件合计 121 项通过，405 次断言。服务端附件、收件箱、权限投影、会话派生和 Bash 进度 5 个文件合计 80 项通过，680 次断言。首次并发执行有 6 个用例或清理钩子超时，单独复测及完整服务端组使用 `--timeout 60000` 通过。Windows 中断测试向隔离子进程内的真实信号处理器投递 SIGINT 事件，核实真实服务器中止、待处理队列保留与旁观者隔离。未验证系统控制台按键投递。
- SDK、接口文档生成、路由检查、文档检查、包依赖、架构索引及类型检查通过。模块检查器使用临时对象库、临时索引及本轮生产文件，1359 个模块、7500 条运行期边、零环、零禁止依赖、11 个入口导入通过。Knip 6.57.0 唯一报告为并行保护文件 `packages/opencorvus/src/rsi/index.ts`。
- 启动测试 6 项通过，空目录与已有数据库环境均保持原状。7 组独立进程实测中位数为空 Bun 进程 93.4 ms、源码帮助 135.3 ms、版本 130.7 ms。带运行依赖的 Windows 字节码构建中，13 次元命令 170–616 ms 范围内波动，标准错误流为空，运行目录保持未创建。另验证 `exec` 结构化失败与 `config path`。本机未稳定达成 100 ms 目标。
- 第三阶段复用 `withTarget`、`selectSession`、`subscribe` 和 `turn`。同一目录的多个观察者共享事件连接，交互模式可通过 `present` 接收权限选择及问题原文，使用生成客户端响应。当前无提示词的续聊和派生返回会话标识。
- **主代理独立复核与视觉微调（2026-12-20）**：
  - 独立复跑 15 组 CLI 与实时 Shell 进度测试套件（含新增 `terminal-render.test.ts`、`headless.test.ts`、`commands-sota.test.ts` 与 `bash-live-progress.test.ts`）：**124 pass / 0 fail / 409 assertions**（空与预置 SQLite 运行目录启动延迟低至 **64–77 ms**）。
  - 独立复跑全部仓库门禁：`api:routes-check`（41 文件 / 12 流）、`docs:check`（459 操作 / 28 组）、`check:package-topology`（10 包）、`check:architecture-index`（21 文档）、`typecheck` 全部通过；`check:dead-code` 对全部本轮文件 0 违例（仅剩余受保护并行文件 `packages/opencorvus/src/rsi/index.ts`）。
  - 实测隔离 `opencorvus --help` 与 `opencorvus status --json` 时发现 `completion` 帮助描述列宽为 26 与其他命令 33 不一致，已在 `src/cli/registry.ts` 统一对齐为 33 列；逐项复核 `config.ts` / `effective.ts` / `authority.ts` 托管策略防越权与 `shell/output.ts` 跨边界密钥脱敏逻辑，并通过精准暂存集上的 `check:module-topology -- --index` 门禁。

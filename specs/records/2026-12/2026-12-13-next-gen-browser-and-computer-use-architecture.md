# 新一代 Browser Use 与 Computer Use 架构调查与设计方案（摆脱 Legacy MCP 自环与 45 工具上下文税，升级为 ExtensionHost 原生能力、ARIA Ref 增量快照与 Window/UIA 后台优先控制）

- **日期**：2026-12-13
- **状态**：Phase 1–3 已落地并完成契约/实机/视觉验收（Phase 4 可写 PTC 协同与隔离虚拟桌面按路线图留作后续迭代）
- **调查基线**：`main` 分支 `ea9c82183`
- **关联架构与历史规格**：
  - [04 — 扩展入口](../../current/architecture/04-extensions.md)
  - [05 — 统一配置](../../current/architecture/05-config.md)
  - [07 — 浮层面板与任务证据](../../current/architecture/07-panel.md)
  - [17 — Code 与 Work Agent 平台](../../current/architecture/17-code-work-agent-platform.md)
  - [Routine and on-demand capability runtime](../../current/architecture/capability-search-runtime.md)
  - [Security and Permission Boundaries](../../current/architecture/security-permission.md)
  - [Default Browser and Computer capabilities](../2026-08/2026-08-14-default-browser-computer-capabilities.md)
  - [Harness 可预测性与一致性四阶段重构方案](2026-12-13-harness-predictability-and-consistency-plan.md)
  - [SOTA Harness 四大核心架构深水区重构方案](2026-12-13-sota-harness-deep-architecture-overhaul.md)

---

## 0. Recall

### 0.1 用户原始要求

用户明确指出当前 OpenCorvus 的 Browser Use（浏览器操控）与 Computer Use（桌面操控）实现均属于 **Legacy（历史遗留方案）**，正式授权对两项能力开展全面调查并设计面向 2026 年业界前沿水平（SOTA，State-of-the-Art）的新一代架构方案。

### 0.2 设计目标与验收指标

1. **零首轮上下文税与精简激活工具面**：
   - 未触发网页/桌面任务时，Browser Use 与 Computer Use 仅以零 Schema（模式定义）名称条目存在于 `deferredRoutineToolNames` 中（约 120 字符 / ~30 Tokens），保持 Byte-0 KV Cache（Key-Value Cache，键值缓存）100% 稳定。
   - 经 `capability_search` 单步激活后：Browser Use 由历史 **45 个工具（21,398 字符 / ~5,350 Tokens/轮）** 收敛至 **4 个正交工具（≤3,800 字符 / ~950 Tokens/轮，下降 >82%）**；Computer Use 保持 **4 个正交工具（≤3,600 字符 / ~900 Tokens/轮）**，同时解锁底层原生 Rust 驱动的全部窗口/无障碍树/后台输入能力。
2. **消除伪 MCP（Model Context Protocol，模型上下文协议）子进程自环与双运行时分裂**：
   - 将 Browser Use 与 Computer Use 升格为挂载在 `ExtensionHost` 上的第一公民原生子系统（`builtin:browser-use`、`builtin:computer-use`），由声明式 `RuntimeProfileFeatures` 门控。
   - Computer Use 彻底消除「Host → MCP Stdio 子进程 → Localhost HTTP 回调 → 同进程 Host → UniFFI」双跳自环，改为进程内直连原生驱动服务。
   - Browser Use 与 Task Browser Preview（任务预览）及 Office 渲染共享同一常驻 Node.js Playwright Sidecar（辅助进程）与单一 `BrowserRuntimeHost`，消除每会话独立拉起 MCP Node 进程及暗黑 HTML 轮询监控页（`monitor.ts`）。
3. **语义定位优先 + 增量观测 + 过期拒绝**：
   - Browser Use 废弃 40 元素启发式 `summarizeDom` 与 291 行像素猜点护栏 `guard.ts`，全面切换为已安装 `playwright-core@1.65.2` 原生 `page.ariaSnapshot({ mode: "ai" })`、`aria-ref=eN` 定位器、增量快照 Diff（变更差量）、`snapshot_id` 过期拒绝、按需截图（默认关闭）及可选 WebMCP（Web Model Context Protocol，网页端模型上下文协议）发现/调用。
   - Computer Use 废弃强制全屏物理点击，全面解锁已安装 `@trycua/cua-driver@0.12.2` 的 49 项原生能力：`capture_scope: "auto"` 窗口优先模式、Windows UIA（UI Automation，用户界面自动化）/ macOS AX（Accessibility，辅助功能接口）/ Linux AT-SPI2 结构化控件树、`element_token` 后台非抢占操作、窗口区域原生分辨率 `zoom`、遮挡分析、悬浮 Agent 光标及显式 `escalate_desktop` 升级路径。
4. **三轴正交安全与防提示注入（Prompt Injection）边界**：
   - 按动作细分 `PermissionAuthority` 效应类别，淘汰将全部 Browser/Computer 调用一刀切标为 `external_effect` 的历史做法。
   - 增加宿主机级 **防自控护栏（Self-Control Prevention）**（禁止 Computer Use 操作 OpenCorvus 自身进程与审批弹窗）、敏感应用默认拒绝名单、浏览器 SSRF（Server-Side Request Forgery，服务端请求伪造）/ Origin 策略与不可信页面/界面数据边界标记。
5. **与现代 Harness 原生融合**：
   - 原生对接 `ExtensionHost`、`SessionEventLog` / `HarnessProtocol`、PTC（Programmatic Tool Calling，编程式工具调用）`run_script`（QuickJS WASM 沙箱）以及 Overlay 内嵌实时画面与接管体验。
   - 落地时同步删除全部 Legacy 路径与旧权限特判，并提供既有项目配置无损自动迁移。

### 0.3 硬约束（摘自 `AGENTS.md` 与当前架构）

- **单源实现、禁止兼容双路**：替换方案落地时同步删除 `src/mcp/browser/*`、`src/mcp/computer/*` 遗留包装及 `browserMcpPermissionKeyOf` / `computerMcpPermissionKeyOf` 特判，不保留 v1/v2 双运行时或静默 fallback（后备路径）。
- **禁止 Host 端工作流状态机**：Host 端仅保留**数据完整性校验**（`snapshot_id` / `element_token` / `observation_digest` 过期校验、坐标越界、Window-PID 归属、Origin/Scheme 校验、防自控拦截）与**不可逆操作授权确认**，不得用强制流程门教 LLM（Large Language Model，大语言模型）先调哪个工具。
- **平台运行时约束**：Windows 上必须由 Node.js 启动 Playwright，禁止在 Bun 内直接驱动 Playwright；`@trycua/cua-driver` 通过进程内 UniFFI 原生绑定直接加载，不要求用户额外安装 Python、Docker 或外部守护进程。
- **模块单向拓扑红线**：`src/runtime/{agent-loop,turn-budget,subagent-runtime,extension-host,tool-pipeline,harness-protocol}.ts` 严禁反向导入业务子系统，通过 `bun run check:module-topology` 机械守卫。
- **数据保留与版本化迁移**：对既有项目中 `config.mcp.browser` / `config.mcp.computer` 及 `primary_assistant_capabilities` 的旧配置项提供幂等、保留用户选择的自动迁移；不破坏 SQLite `permission_ledger` 历史审计行。
- **测试与 UI 验收规范**：核心逻辑编写聚焦的正向契约测试，禁止负向核心断言测试；Overlay UI 改动禁止新增或运行 UI 自动化测试，必须采用真实隔离页面人工可见 GUI 截图复核，并接入完整 `zh-CN` / `en-US` 国际化。

### 0.4 外部权威榜样与实测事实

| 参考对象 | 经核对的核心架构事实 | 本方案吸收点与取舍 |
| --- | --- | --- |
| **DeepSeek Harness (`dsh`)**（`dsh-browser-use` / `dsh-browser-playwright` / `Anionex/dsh-computer-use` / `nanbbb/dsh-computer-use-windows`） | Cordis 插件化能力缝；浏览器采用快照+`ref`+增量 DOM 与已登录/隔离分离；桌面端采用 AX/UIA 优先、新鲜状态锚点与过期状态拒绝、遮挡感知与作用域权限。 | **吸收**：插件化服务缝、过期状态拒绝、遮挡感知、应用作用域与安全边界。<br/>**超越**：避免社区插件跨平台分裂，直接基于单一跨平台 Rust 驱动（`@trycua/cua-driver`）+ 统一 Playwright Sidecar，并支持批量动作组与 PTC 代码模式。 |
| **Playwright 1.65+ / `@playwright/mcp` / `playwright-cli`** | 官方内置 `page.ariaSnapshot({ mode: "ai", boxes, depth })` 与 `aria-ref=eN` 定位器，原生穿透 `<iframe>` 与 Shadow DOM；`playwright-cli` 证明紧凑快照 + 短引用相比臃肿 MCP 工具面可大幅降低 Token 消耗。 | **吸收**：直接复用仓库已安装的 `playwright-core@1.65.2` 官方 AI ARIA 快照引擎与 `aria-ref=`，无需自造 DOM 抓取脚本。 |
| **`vercel-labs/agent-browser`** | 常驻守护进程复用连接 + 极简可交互快照 + 短 `@eN` 引用 + `STALE_REF` 失效校验 + 结构化快照 `diff`。 | **吸收**：常驻共享 Sidecar 复用、`interactive_only` 与 `diff: true` 增量输出、`snapshot_id` 强绑定防旧引用误点。 |
| **`ChromeDevTools/chrome-devtools-mcp`** | 基于 CDP（Chrome DevTools Protocol，Chrome 开发者工具协议）提供网络包、控制台、性能 Trace 与内存诊断。 | **定位边界**：OpenCorvus 自身内置基础控制台/网络/HTTP 诊断，深度内存/Lighthouse 排错保留给用户按需通过标准外部 MCP 挂载 `chrome-devtools-mcp`，避免污染常规浏览工具面。 |
| **`@trycua/cua-driver@0.12.2`**（已实测本地加载） | 本地实测 `listToolsJson()` 返回 **49 个原生 Rust 工具**，完整提供 Windows UIA（单次 COM `IUIAutomationCacheRequest` 批读）/ macOS AX / Linux AT-SPI2 窗口树、`element_token` 后台非抢占点击/设值/输入、`delivery_mode: "background" \| "foreground"`、`capture_scope: "auto"` + `escalate_session`、`zoom` 局部原生缩放、悬浮 Agent 光标与 `health_report`。 | **核心发现**：仓库已经随包分发了新一代跨平台桌面引擎，只是 Legacy 封装层硬编码停留在全屏物理点击！直接解锁即可零新增重型原生依赖。 |
| **`mediar-ai/terminator`** | 基于 OS 无障碍树的声明式定位器（`role:Button && name:Save`），亚百毫秒响应。 | **吸收**：在 `computer_observe` 中支持 `query` 过滤与结构化角色/标签定位，并与 `cua-driver` 的 `element_token` 结合。 |
| **Microsoft `UFO2` / `UFO³`** | HostAgent + AppAgent 混合 UIA/视觉/API 管线，以及 PiP（Picture-in-Picture，画中画虚拟桌面）后台隔离执行。 | **吸收**：在 `ComputerBackend` 抽象层预留可插拔隔离桌面/沙箱后端缝（Phase 4 扩展），默认零配置走非抢占窗口模式。 |
| **`CoAct-1` & `Agent-S3 / S4`** | `CoAct-1` 通过「编程代理（Python/Bash）+ GUI 操作员」协同将 OSWorld 平均步数压低至 ~10 步；`Agent-S4` 在 OSWorld 2.0 证明把重复界面流抽象为代码/工具接口能带来 3.8x–4.7x 收益。 | **吸收**：将只读/受控可写的 Browser/Computer 观测与动作桥接入 OpenCorvus 既有的 PTC `run_script`（QuickJS WASM），并在 Skill 中明确「代码/API 优先、GUI 兜底」层级。 |
| **W3C / Chrome `WebMCP`**（`document.modelContext`） | 网页直接声明带 Schema、`readOnlyHint`、`untrustedContentHint` 的结构化工具；同时揭示工具描述投毒（Tool Poisoning）与间接提示注入威胁模型。 | **吸收**：在 `browser_observe` / `browser_act` 增加可选 WebMCP 探测与受控调用通道，强制将页面描述与返回标记为不可信数据并过 `PermissionAuthority`。 |

### 0.5 已读仓库资料

- 规范与架构：`AGENTS.md`、`package.json`、`packages/opencorvus/package.json`、`specs/README.md`、`specs/records/2026-12/README.md`、`specs/current/architecture/{README,04-extensions,05-config,capability-search-runtime,security-permission}.md`、`specs/records/2026-08/2026-08-14-default-browser-computer-capabilities.md`、`specs/records/2026-12/2026-12-13-harness-predictability-and-consistency-plan.md`。
- Legacy Browser 源码：`packages/opencorvus/src/mcp/browser/{builtin,tools,sessions,guard,monitor,scripts,permission-plan,node-launcher}.ts`、`packages/opencorvus/src/browser/runtime/index.ts`、`packages/opencorvus/src/tool/browser-preview.ts`。
- Legacy Computer 源码：`packages/opencorvus/src/mcp/computer/{builtin,tools,actions,backend,controller,host-runtime,permission-plan}.ts`、`packages/opencorvus/src/server/routes/computer.ts`、`packages/opencorvus/src/gui/screenshot.ts`、`packages/overlay/src/components/ComputerControlSurface.tsx`。
- 现代 Harness 与依赖验证：`packages/opencorvus/src/runtime/extension-host.ts`、`packages/opencorvus/src/tool/{surface-resolver,run-script}.ts`、`packages/opencorvus/src/mcp/{host-session-runtime,materialize}.ts`、`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/conversation/capability.ts`、`packages/opencorvus/src/project/bootstrap.ts`、`packages/opencorvus/src/skill/builtin/{browser-use,computer-use}/SKILL.md`、`packages/opencorvus/script/check/module-topology.ts`；依赖类型定义 `packages/opencorvus/node_modules/@trycua/cua-driver/dist/native/{cua_driver_sdk,cua_driver_contract}.d.ts`、`README.md` 及 `packages/opencorvus/node_modules/playwright-core/types/types.d.ts`。

### 0.6 全仓搜索与实测证据摘要

- **本地实测 `@trycua/cua-driver@0.12.2`（Windows x64，Node v25.7.0）**：`CuaDriver.create()` 返回 `available: true`，`driverVersion: "0.12.2"`、`contractVersion: "0.2.0"`、`embedded: true`；`listToolsJson()` 实测暴露 **49 个原生工具**（含 `list_apps`、`list_windows`、`get_accessibility_tree`、`get_window_state`、`zoom`、`launch_app`、`kill_app`、`bring_to_front`、`click`/`double_click`/`right_click`/`set_value`/`type_text`/`press_key`/`hotkey`/`scroll`/`drag` 全部支持 `element_token` + `delivery_mode: "background"|"foreground"`、`start_session(capture_scope="auto"|"window"|"desktop")`、`escalate_session`、`health_report`、悬浮光标与轨迹录制）。
- **本地核对 `playwright-core@1.65.2`**：`types.d.ts:2101-2187` 已官方导出 `page.ariaSnapshot({ mode: "ai", boxes, depth })` 与 `page.ariaSnapshotJSON({ mode: "ai" })`；`lib/coreBundle.js:5625` 确认内置 `aria-ref` 选择器引擎。
- **Legacy 耦合点分布**：
  - 核心权限/投影耦合：`src/tool/surface-resolver.ts`（`browserMcpPermissionKeyOf` / `computerMcpPermissionKeyOf`）、`src/mcp/materialize.ts`、`src/permission/authority.ts:1294-1295`、`src/permission/invocation.ts:445-446`、`src/mcp/host-session-runtime.ts`。
  - 专家团与拓扑耦合：`src/expert-squad/multica-import.ts`（`opencorvus-browser` 替换与 `default/mcp/browser/tool/*` refs）、`src/execution-capsule/runtime.ts`、`script/check/module-topology.ts:14`、`script/build{,.local,-artifact}.ts`。
  - 既有测试集：共 18 个测试/夹具文件（`test/mcp/{browser,computer}-*.test.ts`、`test/browser-*.test.ts`、`test/capability/advanced-browser-grants.test.ts`、`test/expert-squad/builtin-browser-reading.test.ts`）。
  - UI 与路由耦合：`src/server/routes/computer.ts`、`packages/overlay/src/{components/ComputerControlSurface.tsx,services/computer.ts,i18n/{en-US,zh-CN}.json}`。

---

## 1. Legacy 深度根因与影响面审计

### 1.1 六大结构性根因

| 编号 | 可观察现象 | 直接触发点 | 数据/控制流根因 | 旧路径未根治原因 |
| --- | --- | --- | --- | --- |
| **L-1 伪 MCP 进程自环** | Computer Use 每次截图和动作延迟高且多出 2 次跨进程/Base64 序列化；Browser Use 每会话拉起独立 MCP Node 进程。 | `src/mcp/computer/builtin.ts:81-115` 拉起 `stdio.ts` 子进程，子进程经 `host-client.ts` HTTP POST 回调同进程 `ComputerHostRuntimeAuthority` (`Bun.serve`)；`src/mcp/host-session-runtime.ts` 为每会话建立独立 Browser MCP stdio 进程。 | 历史版本缺少 `ExtensionHost` 与原生按需能力框架，只能把内置能力伪装成外部本地 MCP Server 接入 `MCP` 连接器。 | 后续仅在 `surface-resolver.ts`、`authority.ts`、`materialize.ts` 打了大量保留名特判补丁，未拆除伪 MCP 壳。 |
| **L-2 45 工具上下文税** | Browser 激活后每轮固定增加 21,398 字符（~5,350 Tokens）工具 Schema；即使只读一页也要扛 45 个零散原子工具。 | `src/mcp/browser/tools.ts` 注册 45 个细粒度 MCP 工具（`click`、`double_click`、`hover`、`frame_click`、`frame_type`、`check`、`uncheck`、`get_text`、`get_attribute` 等）；`2026-08-14` 实测双能力合计 6,725 Tokens/轮。 | 按传统 Playwright 方法 1:1 映射为 MCP 工具，没有复合动作批处理，也未接入 2026-12 新建的 `deferredRoutineToolNames` 零 Schema 延迟暴露体系。 | 只能靠限制 `ImportableToolNames` 子集给导入专家团止血，原生 Chat/Work 依然全量暴露。 |
| **L-3 脆性 DOM 采样与像素猜点** | 复杂页面经常点错、找不到 Shadow DOM / `<iframe>` 元素或报 `GUARD_BLOCKED`；每次 `observe` 默认传全屏 PNG 烧多模态 Token。 | `src/mcp/browser/tools.ts:283-325` `summarizeDom` 硬截断 40 个元素并用 `tag.firstClass` 拼脆性 CSS 选择器；`includeScreenshot` 默认 `true`；无稳定 `ref`、无增量 diff、无过期版本检查。 | 早期未采用 Playwright 官方 AI ARIA Snapshot 与 `aria-ref=`，被迫叠了 291 行启发式像素护栏（`guard.ts`）缓解盲点。 | `guard.ts` 只能拦明显偏离的像素点击，无法根治选择器歧义、Shadow DOM 不可见和每步重传全页快照。 |
| **L-4 桌面引擎严重欠利用** | Computer Use 始终强制全屏截图 + 抢占用户物理鼠标按 `(x, y)` 盲点，后台窗口与 UWP/XAML/精细小控件操作极脆弱。 | `src/mcp/computer/backend.ts:94,188` 硬编码 `CaptureScope.Desktop` 与 `DesktopScope.Desktop`，仅调用 `@trycua/cua-driver` 的 5 个像素/键鼠方法，完全未调用其内置的 49 个窗口/UIA/AX/后台/缩放工具。 | Legacy 协议按早期「纯视觉像素点击」范式设计，`ComputerBackend` 接口只定义了 `pngBase64` 与 `(x, y)`，锁死了原生驱动的结构化能力。 | 虽补了 `observation_digest` 防陈旧截图与 `windows-dpi.ts` 物理像素对齐，但物理抢焦点和无控件语义的根因仍在。 |
| **L-5 双重浏览器运行时与割裂监控页** | 仓库同时维护 `src/browser/` + `src/browser-preview/` 与 `src/mcp/browser/` 两套 Node/Playwright 启动路径；Browser Live View 是独立随机端口的硬编码暗色 HTML 轮询页（还外链 Google Fonts）。 | `src/mcp/browser/node-launcher.ts` 与 `src/browser/runtime/node-sidecar.ts` 各自打包与拉起；`src/mcp/browser/monitor.ts:67-72` 内联 HTML 并轮询 `/monitor/screenshot/:id`。 | Browser Preview 与 Browser MCP 在不同时期各自落地，未汇聚到统一常驻 Sidecar 与 Overlay 实时流。 | 每次修复 Chrome 136+ 附着、代理或信号清理都需跨两套路径同步维护。 |
| **L-6 粗粒度权限与缺安全围栏** | 读操作（`observe` / `list_windows` / `diagnostics`）在 `ask` 模式下也被当成 `external_effect` 弹窗；缺少网页提示注入隔离、Browser SSRF 防护与 Computer 防自控（防止点击 OpenCorvus 自身审批框）。 | `src/permission/invocation.ts:445-446` 将 `providerKind === "browser" \| "computer"` 全部归为 `external_effect`；`src/permission/authority.ts:1294-1295` 强制走 MCP 慢路径；无应用黑名单、无自控 PID 校验、无 Web 内容数据围栏。 | 伪装成外部 MCP 后失去了内置工具的按动作细粒度分类权（对比 `memory` / `schedule` / `delegate_agent`），也未引入 2026 年 GUI/WebMCP 威胁模型防护。 | `storage_state_export` 仅在附着 Chrome 时禁止导出，未覆盖 SSRF、不可信文本定界与自控防线。 |

### 1.2 影响面、排除项与明确标记的未知项

- **覆盖影响面**：扩展宿主（`src/runtime/extension-host.ts`）、配置与自动迁移（`src/config/*`、`src/conversation/capability.ts`）、工具解析与延迟索引（`src/tool/surface-resolver.ts`、`src/capability/*`）、权限权威（`src/permission/{invocation,authority}.ts`）、PTC 桥接（`src/tool/run-script*.ts`）、浏览器共享 Sidecar（`src/browser/runtime/*`、`src/browser-preview/*`）、专家团导入与 Capsule（`src/expert-squad/multica-import.ts`、`src/execution-capsule/runtime.ts`）、打包脚本（`script/build*.ts`）、Overlay UI（`packages/overlay/src/**`）、当前架构文档（`specs/current/architecture/**`）及 18 组测试。
- **明确排除项**：
  - 不改动外部第三方 MCP 连接器的协议、OAuth Callback Broker（`mcp-auth.json`）或外部远程 MCP App 生命周期；外部用户仍可自由配置 `chrome-devtools-mcp` 或云端浏览器 MCP。
  - 不引入云端 VM 强制依赖、Docker 强制依赖或 Python 运行时依赖，保持桌面应用开箱即用。
  - 不在当前调查阶段修改任何业务源码或配置。
- **证据不足 / 需在实施阶段真机核验的未知项**：
  1. **Linux Wayland 后台输入一致性**：`@trycua/cua-driver@0.12.2` 在不同 Wayland 合成器（GNOME Mutter / KDE KWin / Hyprland）下 `get_window_state` 与 `delivery_mode: "background"` 的实际支持度未在当前 Windows 主机上实测，需在 Phase 3 Linux 真机验收中确认。
  2. **macOS 签名包 TCC 归属**：新解锁的 `get_window_state`、`zoom` 与 `element_token` 动作在已签名 macOS `.app` 包下经 `ScreenCaptureKit` 与 AX 的权限弹窗行为需在 Phase 3 macOS 真机验收。
  3. **Chrome WebMCP 版本覆盖率**：`document.modelContext` 取决于用户本机 Chrome 版本与 Origin Trial 状态；运行时按探测结果如实声明 `webmcp_available: true | false`，不猜测、不造假。
  4. **外部第三方是否消费 `opencorvus mcp browser` / `opencorvus mcp computer` CLI 子命令**：仓库内检索未发现外部强契约依赖，但需用户确认是否彻底移除这两个 CLI 子命令或仅保留极薄的外部适配器。

---

## 2. 外部 SOTA 与底层引擎选型实证对比

### 2.1 Browser Use 底层引擎决策：Unified Playwright Node Sidecar vs. `cua-driver` 内置 Rust CDP

本次实测发现 `@trycua/cua-driver@0.12.2` 也自带了 9 个 CDP 浏览器工具（`get_browser_state`、`browser_click` 等）。经逐项对比，**OpenCorvus 应选择 Unified Playwright Core (`1.65.2`) 常驻 Node Sidecar 作为唯一 Browser Use 引擎**，而不是切换到 `cua-driver` 的 Rust CDP：

| 维度 | 方案 A：Unified Playwright Core (`1.65.2`) 常驻 Node Sidecar（**推荐**） | 方案 B：`@trycua/cua-driver` Rust CDP 浏览器工具 | 方案 C：引入 `vercel-labs/agent-browser` / `browser-use` 外部依赖 |
| --- | --- | --- | --- |
| **ARIA 快照与 Ref 引擎** | 官方 `page.ariaSnapshot({ mode: "ai", boxes, depth })` + `aria-ref=eN` 定位器，原生穿透 Shadow DOM 与多级 `<iframe>`，自带 actionability 自动等待。 | `semantic_v2` 输出 `p<snap>:<idx>`，缺少自动等待、`selectOption`、`check`/`uncheck`、`storageState` 与网络拦截。 | `agent-browser` 需额外分发 Rust 二进制与守护进程；`browser-use` 依赖 Python 且自带独立 Agent Loop（造成双大脑）。 |
| **与 OpenCorvus 现有栈单源复用** | **零重复运行时**：`src/browser-preview/`（任务视觉验收）和 Office DOCX/XLSX HTML 渲染已经强依赖 Playwright Node Sidecar，统一后全仓只有一个浏览器引擎。 | 导致全仓同时维护 Playwright Node Sidecar（预览/Office）+ Rust CDP（Browser Use）两套浏览器栈，违背单一事实源。 | 新增第二套浏览器守护进程或 Python 运行时，打包体积与进程治理复杂度翻倍。 |
| **隔离模式与附着模式并存** | 原生支持 `isolated`（独立临时 Profile）、`attached_chrome`（`DevToolsActivePort`）与 `cdp_endpoint`（任意远程/Lightpanda/PinchTab 端点）。 | 强绑定已运行浏览器窗口（`pid + window_id`），缺少完整 `isolated` 生命周期与 `storageState`。 | `agent-browser` 支持 CDP，但与 OpenCorvus 权限账本、附件存储和 Overlay 实时流仍需重做桥接。 |
| **WebMCP & 实时流（Live View）** | 直接复用 Playwright `CDPSession` 驱动 `Page.startScreencast` 推帧及 `document.modelContext` 探测/调用。 | 无 Screencast 推流与 WebMCP 桥接。 | 无内置 Overlay 协同流协议。 |
| **结论** | **选为唯一 Browser Use 引擎**，同时吸收 `agent-browser` 的短 `ref` + 增量 diff + 过期拒绝和 DSH 的安全隔离。 | **不作为 Browser Use 引擎**；仅在 Computer Use 发现目标窗口为浏览器时返回 `window_kind: "browser"` 事实元数据，供模型自然选择 `browser_*` 工具。 | **借鉴范式，不引入平行运行时依赖**。 |

### 2.2 Computer Use 底层引擎决策：全面解锁 `@trycua/cua-driver` vs. 替换/自研

| 维度 | 方案 A：进程内直连 `@trycua/cua-driver` 完整窗口/UIA/AX 能力（**推荐**） | 方案 B：引入 `mediar-ai/terminator` 或仿 DSH 分平台自写 Swift/C# Helper |
| --- | --- | --- |
| **跨平台覆盖** | **单库覆盖 Windows（UIA + DXGI + Win32） / macOS（AX + ScreenCaptureKit + TCC） / Linux（AT-SPI2 + X11/Wayland）**，且已随 OpenCorvus 打包与签名。 | DSH 社区插件 macOS/Windows 割裂且缺 Linux；`terminator` 偏向 Windows UIA，macOS/Linux 完整度与屏幕缩放/光标可视化不及 `cua-driver`。 |
| **非抢占后台控制** | 原生支持 `capture_scope: "auto"`、`element_token` 后台 `UIA Invoke / ValuePattern / PostMessage`、`delivery_mode: "background"` 与显式 `background_unavailable` 反馈，以及 XAML/WinUI3 自动走 `ValuePattern`。 | 自写 C#/Swift Helper 需重复踩遍 WinUI3/XAML/Electron/COM 批读超时（`IUIAutomationCacheRequest`）等大量系统坑。 |
| **视觉兜底与体验** | 内置 `zoom` 原生分辨率局部放大（支持 `from_zoom=true` 自动坐标反算）、颜色区分的悬浮 Agent 光标、`health_report` 一键诊断。 | 需全部从零自建。 |
| **需要 OpenCorvus 在驱动之上补齐的缺口** | 1) **批量动作组**（合并多步可预测操作）；2) **窗口 Z-Order 遮挡检测**（基于 `list_windows` 几何相交计算）；3) **增量 AX Diff**（仅输出变更控件）；4) **防自控安全护栏 + 敏感应用黑名单**；5) **可插拔隔离后端缝**（为 Phase 4 虚拟桌面/沙箱 VM 留接口）。 | — |

---

## 3. 目标架构总览（`ExtensionHost` 原生双子系统）

### 3.1 总体分层拓扑

```mermaid
flowchart TD
  subgraph Harness["OpenCorvus 现代 Harness 内核"]
    EH["ExtensionHost 与 RuntimeProfileFeatures"]
    CAP["Deferred Tool Index 与 capability_search"]
    PERM["PermissionAuthority 细粒度动作分类"]
    PTC["PTC run_script QuickJS WASM 桥"]
    EVT["SessionEventLog 与 HarnessProtocol"]
  end

  subgraph BrowserSub["builtin:browser-use 原生扩展"]
    BT["4 工具面: browser_session / browser_observe / browser_act / browser_eval"]
    BS["BrowserUseService: 快照版本 / 增量 Diff / WebMCP / SSRF 校验"]
    BRH["Unified BrowserRuntimeHost: 单一常驻 Node Playwright Worker"]
    BP["Browser Preview 与 Office HTML 渲染复用"]
  end

  subgraph ComputerSub["builtin:computer-use 原生扩展"]
    CT["4 工具面: computer_session / computer_discover / computer_observe / computer_act"]
    CS["ComputerUseService: 窗口遮挡 / AX Diff / 防自控 / 敏感应用过滤 / 接管"]
    CB["ComputerBackend 缝: 进程内 @trycua/cua-driver 或未来隔离桌面后端"]
  end

  subgraph Surfaces["统一交互表面"]
    OV["Overlay 内嵌 Browser Screencast Live View 与 Computer 接管栏"]
    EXT["外部标准 MCP 连接器: 如 chrome-devtools-mcp"]
  end

  EH --> BrowserSub
  EH --> ComputerSub
  CAP --> BT
  CAP --> CT
  BT --> PERM
  CT --> PERM
  PTC --> BS
  PTC --> CS
  BS --> BRH
  BP --> BRH
  BS --> EVT
  CS --> EVT
  CS --> CB
  EVT --> OV
  BRH --> OV
  EH --> EXT
```

### 3.2 核心不变量（Single Source of Truth）

1. **一能力一实现**：全仓只有一个浏览器运行时（`BrowserRuntimeHost` 共享常驻 Node Sidecar）和一个桌面控制服务（`ComputerRuntimeService` 进程内直连 `ComputerBackend`）；彻底移除伪装成外部本地 MCP 的 `src/mcp/browser/*` 与 `src/mcp/computer/*`。
2. **一配置一事实源**：`config.browser` 与 `config.computer` 进入统一 `Config.Info`（[05-config.md](../../current/architecture/05-config.md)），不再占用 `config.mcp` 的保留名；旧项目配置在加载时自动无损迁移。
3. **零静默身份切换**：`attached_chrome`（用户登录态）与 `isolated`（洁净隔离态）是两个不同安全身份，永不自动 fallback；`window`（后台非抢占）与 `desktop`（物理全屏）是两个不同权限域，必须显式升级。
4. **单调缓存前缀**：`browser_*` 与 `computer_*` 工具名默认位于 `deferredRoutineToolNames`（纯名称列表，不带 Schema），经 `capability_search` 激活后按单调追加顺序附于永久工具之后，永不破坏模型 KV Cache。

### 3.3 上下文与延迟收益量化对比

| 指标 | Legacy（当前基线实测） | Next-Gen 目标架构 | 变化 |
| --- | --- | --- | --- |
| 非 GUI 任务首轮工具 Schema 负担 | 26,898 字符（~6,725 Tokens/轮，开启即常驻） | **~120 字符（~30 Tokens，仅名称索引）** | **-99.5%** |
| Browser 激活后工具数 / Schema 大小 | 45 工具 / 21,398 字符（~5,350 Tokens） | **4 工具 / ~3,600 字符（~900 Tokens）** | **-83%** |
| Computer 激活后工具数 / Schema 大小 | 5–8 工具 / ~5,500 字符（~1,375 Tokens） | **4 工具 / ~3,400 字符（~850 Tokens）** | **-38%（能力覆盖 9×）** |
| Browser 单步观测默认负载 | 全屏 PNG 截图 + 40 元素 JSON DOM + 全量诊断 | **纯文本 ARIA 树（`[ref=eN]`）+ 增量 Diff（截图默认关闭）** | **单步 Token 降 70–90%** |
| Computer IPC 跳数与延迟 | Host → Stdio 子进程 → Loopback HTTP → Host → Rust | **Host 进程内直连 Rust UniFFI（0 IPC 跳）** | **消除 2 次 Base64 序列化** |
| Computer 常规操作是否抢占用户键鼠 | 100% 抢占物理全屏桌面 | **默认窗口后台非抢占（仅必要时显式升级）** | **实现人机并行协作** |

---

## 4. 新一代 Browser Use 详细架构设计（`builtin:browser-use`）

### 4.1 统一常驻运行时：`BrowserRuntimeHost`

- **物理边界**：复用并升级 `src/browser/runtime/node-sidecar.ts` 为单一常驻 Node.js Worker（遵循 Windows 必须由 Node 启动 Playwright 的硬约束），受 `ProcessSupervisor` 监管，采用类型化 NDJSON-RPC（stdio 管道）与 Host 进程通信（不再使用 MCP 协议，也不再每会话 fork 一个 Node 进程）。
- **多租户复用**：
  - 按 `ownerKey = "session:" + sessionID` 隔离 `BrowserSession`、`BrowserContext` 与 Tool-Owned `Page` 集合；会话销毁时精准释放该会话拥有的 Page/Context，不影响同宿主下其他并行会话或 Task Preview。
  - **三种显式浏览器模式**（位于 `config.browser.mode`，调用方也可在 `browser_session(action="open")` 显式声明，受策略上限约束）：
    1. `isolated`（自动化/Task/不可信研究默认）：独立洁净临时 Profile，不带用户主账号 Cookie；默认开启 SSRF 防护（拒绝 `file://`、云元数据 IP `169.254.169.254` 及未显式放行的私网/回环地址）。
    2. `attached_chrome`（本地个人已登录工作流显式启用）：沿用现有 Chrome 136+ `DevToolsActivePort` 附着机制，未开启远程调试时返回 `chrome://inspect/#remote-debugging` 明确指引，永不静默降级到 `isolated`；严格只关闭自身创建的 Tab，禁止 `storage_export`。
    3. `cdp_endpoint`（外部受管浏览器）：显式连接用户配置的 CDP WebSocket/HTTP 端点（兼容远程沙箱 Chrome、Lightpanda、PinchTab 等）。
  - **共享收益**：`browser-preview`（只读预览与视觉 QA 截帧）和 Office HTML 渲染统一复用同一 `BrowserRuntimeHost` 的 Chromium 连接与生命周期回收，彻底消除两套 Sidecar。

### 4.2 四工具正交模型面（`src/browser-use/tools.ts`）

| 工具名 | 动作 / 核心参数 | 关键契约与设计要点 |
| --- | --- | --- |
| **`browser_session`** | `action: "open" \| "tabs" \| "select" \| "new_tab" \| "close" \| "status" \| "storage"`<br/>参数：`session_id?`、`mode?`、`url?`、`viewport?`、`tab_id?`、`storage_op?` | `open` 建立或附着会话并返回 `session_id`、`tab_id`、`mode`、精简操作契约与 `live_view_ready: true`；`tabs`/`select`/`new_tab` 仅管理本会话拥有的标签页，不触碰用户自有标签；`storage` 仅在 `isolated` 模式允许导入/导出。 |
| **`browser_observe`** | `session_id`、`tab_id?`、`mode: "snapshot" \| "text" \| "diagnostics" \| "perf" \| "webmcp"`<br/>选项：`diff?: boolean`（默认 `true`，首次自动全量）、`interactive_only?: boolean`、`depth?: number`、`scope_ref?: string`、`frame?: string`、`screenshot?: boolean`（**默认 `false`**）、`boxes?: boolean` | 1) `snapshot` 调用 `page.ariaSnapshot({ mode: "ai", depth, boxes })`，生成带 `[ref=eN]`（原生支持 `<iframe>` 与 Shadow DOM）的紧凑 YAML 树，并签发唯一 `snapshot_id`。<br/>2) `diff: true` 时基于同 Tab 上次快照计算结构化行级增量（新增/移除/文本变更子树），页面跳转或变化率 >60% 时自动切回完整快照并标明 `snapshot_kind: "full" \| "diff"`。<br/>3) `text` 按 `ref` 或选择器精准提取完整正文/属性/表单值（解决大页面摘要截断）。<br/>4) `webmcp` 探测当前页面 `document.modelContext` 已注册工具清单（无支持时诚实返回 `webmcp_available: false`）。<br/>5) 每次返回强制附带不可信网页数据围栏元数据（`provenance: { untrusted_surface: "web", origin }`）。 |
| **`browser_act`** | `session_id`、`tab_id?`、`snapshot_id`、`actions: BrowserAction[]`（有序数组，1..20 步）<br/>`return_snapshot?: "diff" \| "full" \| "none"`（默认 `"diff"`）、`return_screenshot?: boolean`（默认 `false`） | **核心执行原语**：<br/>- `actions` 支持判别联合：`navigate`、`back`、`forward`、`reload`、`click`（优先 `ref: "e12"` 走 Playwright `locator("aria-ref=e12")`，视觉兜底支持 `{x, y}`）、`dblclick`、`hover`、`fill`、`type`、`press`、`select`、`check`、`uncheck`、`scroll`、`drag`、`upload`（校验规范本地路径）、`download`（保存至授权目录并返回路径）、`dialog`（`accept \| dismiss` + `prompt_text`）、`wait`（`ref \| text \| url \| load \| network_idle`）、`webmcp_call`（`tool_name` + `args`）。<br/>- **过期状态拒绝**：含 `ref` 的动作校验 `snapshot_id` 是否仍为该 Tab 最新版本；页面已导航或已有新快照时直接返回 `STALE_SNAPSHOT`，拒绝盲操作。<br/>- **有序前缀回执**：组内顺序执行，任一步失败立即中止并返回 `{ completed_actions, failed_action, snapshot }`，不静默重试有副作用动作。 |
| **`browser_eval`** | `session_id`、`tab_id?`、`expression`、`read_only?: boolean` | 独立工具而非塞入 `browser_act`，使 `PermissionAuthority` 可对任意页面 JS 执行单独设防与审计；禁止将其伪装为交互完成证据。 |

### 4.3 Live View 与人机协同接管（Co-Browsing）

- **彻底删除 `monitor.ts` 独立端口与 Google Fonts 暗黑页面**。
- 在 `BrowserRuntimeHost` 中通过 Playwright `CDPSession` 按需启用 **`Page.startScreencast`**（仅当 Overlay 面板存在活跃订阅者时启动，零空闲轮询，自适应帧率 JPEG/WebP），经现有 OpenCorvus Server 流式路由推送到 Overlay 右侧面板。
- 在 `SessionEventLog` / `HarnessProtocol` 发布 `browser_ownership_changed`（`agent` / `human_takeover`）：用户点击 **接管** 时，Host 挂起新的 `browser_act` 准入并返回 `BROWSER_HUMAN_TAKEOVER`，用户在可见浏览器或内嵌视图中完成 2FA / CAPTCHA / 登录；点击 **交还控制** 后，Host 自动作废旧 `snapshot_id`，强制模型重新 `browser_observe` 后再继续。

---

## 5. 新一代 Computer Use 详细架构设计（`builtin:computer-use`）

### 5.1 进程内直连驱动与可插拔后端缝

- **彻底拆除 `stdio.ts` → `host-client.ts` → `Bun.serve` 自环**：`ComputerRuntimeService` 直接挂载在 `ExtensionHost`（`builtin:computer-use`），直接调用进程内 `ComputerBackend` 实例。
- **默认唯一实现：`NativeCuaComputerBackend`**，全面封装已随包分发的 `@trycua/cua-driver@0.12.2`（保留现有 `windows-dpi.ts` Per-Monitor V2 DPI 初始化契约），通过统一 `callTool` + 强类型 Zod 校验消费其 49 项原生能力。
- **可插拔 `ComputerBackend` 缝（Phase 4 预留）**：接口按会话作用域（`window` / `desktop` / `isolated_desktop`）抽象，使未来 Windows Virtual Desktop / PiP 或容器/VM 隔离桌面可在不改变 4 工具模型契约的前提下无缝接入。

### 5.2 四工具正交模型面（`src/computer-use/tools.ts`）

| 工具名 | 动作 / 核心参数 | 关键契约与设计要点 |
| --- | --- | --- |
| **`computer_session`** | `action: "attach" \| "status" \| "escalate_desktop" \| "destroy" \| "health"`<br/>参数：`session_id?`、`capture_scope?: "auto" \| "window"`（默认 `"auto"`）、`reason?`（升级必填：`ax_tree_pixel_mismatch \| background_delivery_failed \| foreground_ineffective \| no_window_target \| other`）、`detail?`、`agent_cursor?: boolean` | 1) 默认以 `capture_scope: "auto"` 启动，**默认停留在非抢占窗口阶段**，并按会话 ID 启用颜色区分的悬浮 Agent 光标（不移动真实鼠标）。<br/>2) `escalate_desktop` 是单向、显式、可审计的权限升级：仅当窗口/UIA 路径经验证不可行时由模型显式发起，单独跨过 `PermissionAuthority` 审批。<br/>3) `health` 调用 `cua-driver` 的 `health_report`，直接暴露 UIA/AX/AT-SPI、DXGI/ScreenCaptureKit、macOS TCC 状态与修复建议。 |
| **`computer_discover`** | `action: "list_windows" \| "list_apps" \| "desktop_tree"`<br/>参数：`pid?`、`on_screen_only?` | 只读快速发现：返回每个窗口的 `{ window_id, pid, app_name, title, bounds, z_index, is_on_screen, minimized, window_kind, blocked_reason? }`。<br/>- `window_kind`: 标注是否为已知浏览器窗口（仅提供事实元数据，不设强制路由门）。<br/>- `blocked_reason`: 对 OpenCorvus 自身窗口或敏感黑名单应用提前诚实标出 `self_control_protected` / `sensitive_app_denied`，避免模型白费轮次尝试。 |
| **`computer_observe`** | `mode: "window" \| "zoom" \| "desktop"`<br/>窗口模式：`pid`、`window_id`、`include_screenshot?: boolean`（**默认首次 `true`、显式可 `false` 快速重索引**）、`diff?: boolean`（默认 `true`）、`query?`、`max_elements?`、`max_depth?`<br/>缩放模式：`pid`、`window_id`、`x1, y1, x2, y2`<br/>全屏模式（需已 `escalate_desktop`）：`display_id?` | 1) **Window 模式（默认主力）**：调用 `get_window_state`，返回结构化 `elements[]`（含 `element_index`、不透明过期校验句柄 `element_token`、`role`、`label`、`frame`）、可选窗口截图、相对上次同窗口快照的 **AX 增量 Diff**，以及 Host 结合 `list_windows` Z-Order 几何计算出的 **遮挡报告**（`occlusion: { state: "clear" \| "partial" \| "occluded", covering_windows }`）。<br/>2) **Zoom 模式**：调用 `zoom` 获取小图标/文字原生清晰度裁切图，后续动作可直接传 `from_zoom: true` 自动反算窗口坐标。<br/>3) **Desktop 模式**：保留现有 `observation_id` + SHA-256 `observation_digest` 绑定全屏截图。 |
| **`computer_act`** | `session_id`、`snapshot_id`（或 `observation_digest`）、`actions: ComputerAction[]`（有序数组，1..15 步）、`return_observe?: "diff" \| "tree" \| "screenshot" \| "none"` | **三层精度阶梯（由动作目标显式决定）**：<br/>- **Tier 1（无障碍树后台非抢占，默认）**：`click` / `double_click` / `right_click` / `set_value` / `type_text` / `press_key` / `hotkey` / `scroll` 携带 `element_token`（或 `pid + window_id + element_index`），默认 `delivery_mode: "background"`。若目标为 Electron/Chromium/GTK 无法后台送达，驱动返回显式 `background_unavailable`，绝不静默抢焦点。<br/>- **Tier 2（窗口局部像素 / Zoom 坐标 / 显式前台与进程动作）**：支持窗口内 `(x, y)`、`from_zoom: true`、显式 `delivery_mode: "foreground"`、`bring_to_front`、`launch_app`（默认后台隐藏启动 `SW_SHOWNOACTIVATE`）、`close_app`（归类 `destructive`）。<br/>- **Tier 3（物理全屏兜底）**：仅当会话已 `escalate_desktop` 时允许全屏绝对坐标 `(x, y)`，保留既有组前全坐标越界校验与顺序回执语义。 |

### 5.3 安全护栏：防自控、敏感应用隔离与过期拒绝

1. **宿主机防自控硬边界（`COMPUTER_SELF_CONTROL_FORBIDDEN`）**：
   - 在 `ComputerRuntimeService` 执行 `computer_act` 前，校验目标 `pid` 与窗口句柄（以及全屏点击坐标落点处的顶层窗口 `z_index` 命中检测）：**若目标属于 OpenCorvus 自身主进程、Overlay 窗口或系统权限审批对话框，无条件硬拒绝**。根治网页/文档提示注入通过桌面点击自我点击「允许 / Full Access」的越权链路。
2. **默认敏感应用拒绝名单（可在 `config.computer.appDenylist` 扩展）**：
   - 默认拒绝读写与控制常见密码管理器（1Password、Bitwarden、KeePass、macOS Keychain Access）、系统 UAC / 认证弹窗与硬件钱包界面，可通过用户显式配置审慎调整，默认 fail-closed。
3. **双层过期校验**：
   - Tier 1 控件动作同时依赖 `cua-driver` 的不透明 `element_token`（新快照自动失效）与 Host 侧窗口 `bounds` / `z_index` 校验；Tier 2/3 像素动作强校验 `snapshot_id` / `observation_digest` 与遮挡状态变化（目标区域在观测后被新弹出窗口遮挡时返回 `TARGET_OCCLUDED`）。
4. **接管与事件流统一**：
   - 保留 `ComputerControlSurface` 的人机切换能力，但由 `ComputerRuntimeService` 直接向 `SessionEventLog` / `HarnessProtocol` 发布 `computer_ownership_changed`（`agent_window | agent_desktop_escalated | human_takeover`）；人类接管立即中止尚未派发的组内剩余动作并作废当前全部观测句柄，确保无竞态。

---

## 6. 与现代 OpenCorvus Harness 的原生融合设计

### 6.1 `ExtensionHost` 与 `RuntimeProfile` 挂载

- 在 `RuntimeProfileFeatures`（[extension-host.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/runtime/extension-host.ts#L8-L26)）新增两个正交特性开关：
  - `readonly browserUse: boolean`（`studio-full: true`，`cli-minimal: false`，可通过 `composeRuntimeProfile` 自由组合，如 `web-agent-minimal`）
  - `readonly computerUse: boolean`（`studio-full: true`，`cli-minimal: false`）
- 在 `InstanceBootstrap` 中按 `profile.features` 通过 `extensionHost.register(...)` 挂载 `builtin:browser-use` 与 `builtin:computer-use`，各自注册：
  - 生命周期受 `LIFO` 逆序清理保护的 Service（`service:browser-use`、`service:computer-use`）；
  - `ExtensionToolProvider`（向 `ToolRegistry` 暴露 4+4 个原生工具，彻底绕开 `MCP` 进程管线）。

### 6.2 Byte-0 KV Cache 延迟暴露与能力授权

- **Chat / Work 原生对话**：
  - 将 `browser_session`、`browser_observe`、`browser_act`、`browser_eval` 与 `computer_session`、`computer_discover`、`computer_observe`、`computer_act` 纳入 `deferredRoutineToolNames`（静态、字典序、仅名称条目写入 `system[0]`，首轮 Schema 成本为 0）。
  - 用户通过统一设置开关（`primary_assistant_capabilities.<agent>.builtin_capabilities` 或沿用三轴配置中的能力面）按项目启用/禁用 `browser` / `computer`；禁用时连同名称索引一起移除，保持「配置、提示词、可执行面」三者 100% 一致。
  - 模型遇到网页或桌面需求时，通过单次 `capability_search({ queries: ["browser"] })` 或精确 `exact_refs` 一次性激活整组 4 个工具并写入单调追加的 `TurnCapabilityProjectionV3` 激活回执，全程不破坏 KV Cache 前缀。
- **Task / Expert Squad / Multica 导入**：
  - 平台新增标准能力集合引用 `capability:capability_set:platform:browser` 与 `capability:capability_set:platform:computer`（及单工具 `default/tool/browser_*`、`default/tool/computer_*`）。
  - `multica-import.ts` 的 `opencorvus-browser` 替换目标同步更新为 `capability:capability_set:platform:browser`（或精确原生工具 refs），移除对 `default/mcp/browser/tool/*` 的硬编码正则依赖。

### 6.3 三轴正交安全与 `PermissionAuthority` 细粒度分类

彻底删除 `permission/invocation.ts:445-446` 的一刀切与 `permission/authority.ts:1294-1295` 的 MCP 慢路径排除，接入内置工具统一细粒度分类与 `v3` 可复用 `grant_pattern`：

| 工具与动作 | 效应分类（`PermissionEffectClass`） | `v3` 可复用 `grant_pattern` | 说明 |
| --- | --- | --- | --- |
| `browser_observe`（已有页面的 `snapshot` / `text` / `diagnostics` / `perf` / `webmcp`）、`browser_session(tabs \| status)` | `network_read`（同页复读为观察态） | `{ kind: "browser_origin", origin, mode }` | `ask` 下同 Origin 观测不反复骚扰；`attached_chrome` 与 `isolated` 的 `mode` 纳入键，绝不跨身份复用。 |
| `browser_act(navigate)` | `network_read` | `{ kind: "browser_origin", origin, mode }` | 复用与 `webfetch` 一致的 Origin 授权心智模型；先过 SSRF/Scheme 校验。 |
| `browser_act`（交互点击/填表/弹窗/WebMCP 写操作） | `external_effect` | `{ kind: "browser_origin_interact", origin, mode }`（仅限 `allow_task`，绝不 `allow_project`） | 不可逆提交或支付类页面仍需人工确认。 |
| `browser_act(upload \| download)`、`browser_eval`、`browser_session(storage_export)` | `upload`/`storage_export`: `credential_release`；`download`: `local_write`；`browser_eval`: `external_effect` | `upload` / `storage_export` / 写 `browser_eval` 为 `null`（仅 `allow_once`） | `upload` 严格验证规范路径在授权范围；`attached_chrome` 禁止 `storage_export`。 |
| `computer_discover`、`computer_session(status \| health)`、`computer_observe(window \| zoom)` | 局部只读观察（敏感应用先被黑名单拦截） | 无需审批或 `allow_task` 按 `app_name` | 窗口标题与控件文本在账本中脱敏，不存明文敏感字段。 |
| `computer_act`（Tier 1 后台窗口控件输入） | `external_effect` | `{ kind: "computer_app", app_name, scope: "window" }`（仅限 `allow_task`） | 按应用隔离授权，避免授权记事本后波及终端或邮件客户端。 |
| `computer_session(escalate_desktop)`、Tier 2 前台切换、Tier 3 全屏操作 | `external_effect`（escalated） | `null`（每次显式 `allow_once` 或单次会话升级确认） | 明确告知用户即将进入物理前景/全屏控制。 |
| `computer_act(close_app / kill_app)` | `destructive` | `null`（永不可复用） | 符合破坏性操作不可授予持久权限的红线。 |

### 6.4 PTC `run_script` 协同（CoAct-1 代码模式）

- **Phase 1–2（只读协同）**：将 `browser_observe`、`computer_discover`、`computer_observe` 注册进 `PTC_ALLOWED_TOOLS`（`allow_mutations: false` 时可用），允许模型在 QuickJS WASM 沙箱内用脚本完成多页表格汇总、ARIA 节点正则筛选、等待状态收敛与窗口控件比对，显著减少大模型轮次与上下文污染。
- **Phase 4（受控可写协同）**：当 `allow_mutations: true` 时按每个叶桥接调用严格走 `PermissionAuthority.authorizeAndExecute` 与 `executionSurface` 可见性校验，支持把反复执行的翻页/填表动作在单轮脚本内确定性执行，落地 CoAct-1 范式。

### 6.5 配置结构与既有数据无损迁移

- 新增顶层配置块（写入 `Config.Info` 与 `05-config.md`）：
  ```jsonc
  {
    "browser": {
      "enabled": true,
      "mode": "isolated", // "isolated" | "attached_chrome" | "cdp_endpoint"
      "cdp_endpoint": null,
      "allowed_origins": [],
      "blocked_origins": [],
      "allow_private_network": false
    },
    "computer": {
      "enabled": true,
      "default_capture_scope": "auto", // "auto" | "window"
      "agent_cursor": true,
      "app_allowlist": [],
      "app_denylist": ["1password", "bitwarden", "keepass", "keychain access"]
    }
  }
  ```
- **无损自动迁移（Canonical Config Loader 单点执行）**：
  - 读取既有 `.opencorvus/opencorvus.jsonc` 时，若发现遗留 `mcp.browser` / `mcp.computer` 或 `primary_assistant_capabilities.<agent>.mcp_servers` 中的 `browser` / `computer` 条目，幂等映射为 `config.browser.enabled` / `config.computer.enabled` 与对应的内置能力开关，保留用户的启用/禁用意图；不对磁盘做无声二次格式兼容读取，只留唯一规范配置结构。

---

## 7. 分阶段实施路线图、旧路径同步删除清单与验收矩阵

```mermaid
flowchart LR
  P1["Phase 1: 统一 BrowserRuntimeHost + builtin:browser-use + 删 Legacy Browser MCP"] --> P2["Phase 2: 进程内 builtin:computer-use 解锁 Window/AX + 删 Legacy Computer MCP"]
  P2 --> P3["Phase 3: Overlay Screencast Live View + Computer 接管升级 + 三端实机验收"]
  P3 --> P4["Phase 4: PTC 可写 Code-Mode 协同 + 可插拔隔离虚拟桌面后端"]
```

### 7.1 分阶段交付与同步删除清单

| 阶段 | 核心新建 / 改造 | 同期必须彻底删除的 Legacy 路径（零双源） | 正向验证门禁 |
| --- | --- | --- | --- |
| **Phase 1：Browser Use 重生** | - 统一 `src/browser/runtime/host.ts` 常驻 Node Playwright Worker（供 Browser Use + Preview + Office 共享）<br/>- 新建 `src/browser-use/{service,snapshot,actions,webmcp,screencast,tools,extension}.ts`<br/>- 挂载 `ExtensionHost` (`builtin:browser-use`) + `deferredRoutineToolNames` + 细粒度 `PermissionAuthority` + `config.browser` 迁移 + 更新 `browser-use/SKILL.md` 与 `multica-import.ts` | - 删除整个 `src/mcp/browser/*`（45 工具、`summarizeDom`、`guard.ts`、`monitor.ts`、`builtin.ts`、`permission-plan.ts`、`node-launcher.ts`）<br/>- 删除 `surface-resolver.ts`、`materialize.ts`、`host-session-runtime.ts`、`script/build*.ts` 中 Browser MCP 特判与独立 `browser-mcp-node` 包<br/>- 更新 `script/check/module-topology.ts:14` 入口 | - 聚焦正向契约测试：ARIA AI 快照 + `aria-ref=` 跨 `<iframe>`/Shadow DOM 点击、增量 diff、`STALE_SNAPSHOT` 拒绝、有序动作组回执、SSRF/Origin 校验、WebMCP 探测与不可信围栏、Token 预算实测（<1,000 Tokens/轮）<br/>- `bun run typecheck`、`check:module-topology`、`docs:check`、`check:architecture-index` |
| **Phase 2：Computer Use 重生** | - 新建 `src/computer-use/{service,backend-cua,occlusion,ax-diff,safety,tools,extension}.ts`<br/>- 进程内直连 `@trycua/cua-driver` 解锁 49 项窗口/UIA/AX/后台/缩放/光标/健康诊断能力<br/>- 实现防自控护栏、敏感应用黑名单、Z-Order 遮挡报告、AX 增量 Diff、细粒度 `PermissionAuthority` 与 `SessionEventLog` 事件发布<br/>- 更新 `computer-use/SKILL.md` 与 `src/server/routes/computer.ts` | - 删除 `src/mcp/computer/{stdio,host-client,builtin,permission-plan,index,controller,host-runtime,backend,actions,tools,errors}.ts` 全部自环包装（保留并迁入 `windows-dpi.ts`）<br/>- 删除 `surface-resolver.ts`、`authority.ts`、`host-session-runtime.ts` 中 `computerMcpPermissionKeyOf` 与 MCP 慢路径排除特判<br/>- 评估并收口 `src/gui/screenshot.ts`（或明确其仅作为开发验收专用单源） | - 聚焦正向契约测试：`capture_scope: "auto"` 窗口发现与 `get_window_state` 结构化解析、`element_token` 后台动作与 `background_unavailable` 诚实报错、Z-Order 遮挡检测、防自控 PID/窗口硬拒绝、敏感应用拦截、显式 `escalate_desktop` 权限升级、Takeover/Return 竞态中止与 `STALE_OBSERVATION`<br/>- Windows 实机真窗口非抢占交互验收（如后台操作原生记事本/计算器不夺焦点） |
| **Phase 3：Overlay 融合与跨端验收** | - Overlay 内嵌 CDP `Page.startScreencast` 浏览器 Live View 与一键协同接管/交还（中英文 i18n，Corvus Studio 单色主题）<br/>- 升级 `ComputerControlSurface.tsx` 展示作用域（窗口/全屏升级）、活跃目标应用、驱动健康态与事件流驱动接管<br/>- 设置页新增 `Browser` / `Computer` 统一配置面板 | - 清理 Overlay 与 SDK 中指向旧 `liveViewUrl` 独立端口与旧 `mcp.{browser,computer}` 展示的死代码与翻译键 | - 真实开发模式启动可见 GUI 桌面/WebUI，对中英文 Live View、接管切换与设置页逐张人工截图复核（严禁 UI 自动化测试）<br/>- Windows / macOS（签名包 TCC）/ Linux（X11 & Wayland）三端真机实测与兼容矩阵归档 |
| **Phase 4：Code-Mode 与隔离桌面扩展** | - 开放 `run_script(allow_mutations: true)` 对 `browser_act` / `computer_act` 的逐叶权限桥接<br/>- 基于 `ComputerBackend` 缝新增可选隔离桌面后端（Windows 虚拟桌面 / PiP 或容器/VM 沙箱）供长程 `ContinuousGoal` / `Mission` 无打扰执行 | - 无（纯基于既有 `ComputerBackend` 与 `PTC` 扩展缝演进） | - 长程多步实测（表格批量采集 + 跨应用办公流）对比步数、Token 成本与成功率，写入月度评测记录 |

### 7.2 实施前需用户拍板的 3 项关键选择

在进入 Phase 1 编码前，以下 3 项会实质影响外部接口与产品默认体验，建议确认：

1. **CLI 外部 MCP 暴露策略（`opencorvus mcp browser` / `opencorvus mcp computer`）**：
   - **推荐选项 A**：彻底移除这两个遗留 CLI 子命令，外部统一由 OpenCorvus 主进程/ACP/SDK 消费，保持绝对单源。
   - **备选选项 B**：保留 CLI 命令名作为极薄无状态传输适配器，透传到同一个 `BrowserUseService` / `ComputerUseService`（仅在有外部第三方 MCP 客户端明确依赖时选择）。
2. **原生 Chat / Work 的默认浏览器模式（`config.browser.mode`）**：
   - **推荐选项 A**：默认 `isolated`（安全优先、零主账号凭据暴露、开箱即用不依赖用户先去 Chrome 开调试开关），用户在设置中一键切换为 `attached_chrome` 复用登录态。
   - **备选选项 B**：维持当前默认 `attached_chrome`（沿用现有 `04-extensions.md` 契约，未授权时引导打开 `chrome://inspect/#remote-debugging`）。
3. **Computer Use 初始交付范围**：
   - **推荐选项 A**：按路线图先完成 Phase 1（Browser Use 重生）→ Phase 2（Computer Use 解锁 `cua-driver` 窗口/UIA 后台优先 + 防自控）→ Phase 3（Overlay Live View 与三端验证），Phase 4 隔离虚拟桌面作为后续迭代。
   - **备选选项 B**：首轮即同步引入 Phase 4 的 Windows 虚拟桌面 / 沙箱隔离后端。

---

## 8. 实施交付与实证验收记录（2026-12-13）

用户已明确拍板按全部三项推荐选项实施（彻底移除遗留 `opencorvus mcp browser` / `opencorvus mcp computer` CLI 子命令、默认 `config.browser.mode = "isolated"`、分阶段落地 Phase 1–3）。

### 8.1 已完成交付

- **Phase 1（`builtin:browser-use` 原生子系统）**：
  - 新增 `packages/opencorvus/src/browser-use/{protocol,security,worker-entry,runtime-host,service,tools,extension,index}.ts` 与 `src/server/routes/browser.ts`（`GET /browser/sessions`、`POST /browser/:id/{takeover,return}`、`GET /browser/:id/stream` SSE CDP Screencast）；
  - 4 个正交原生工具（`browser_session`、`browser_observe`、`browser_act`、`browser_eval`）挂载于 `ExtensionHost`（受 `RuntimeProfileFeatures.browserUse` 门控）、进入 `deferredRoutineToolNames`、并把只读 `browser_observe` 接入 PTC `run_script`；
  - 同步删除 `packages/opencorvus/src/mcp/browser/*`、`script/check-browser-mcp-{live-view,node-bundle}.ts` 与 `opencorvus mcp browser` CLI 子命令；
  - 6 个内置 Expert Squad 清单（`base`、`advanced`、`dynamic`、`review-debug`、`frontend-innovate`、`frontend-replica`）与 `multica-import.ts` 同步迁移至原生平台工具 refs 并重新生成 `expert-squad-payload.ts`、`sdk/openapi.json` 及 API 参考文档。
- **Phase 2（`builtin:computer-use` 进程内原生子系统）**：
  - 新增 `packages/opencorvus/src/computer-use/{protocol,safety,windows-dpi,backend,service,tools,extension,index}.ts`，进程内直连 `@trycua/cua-driver@0.12.2`，解锁窗口优先 `capture_scope: "auto"`、UIA/AX/AT-SPI2 结构化控件树、`element_token` 后台非抢占动作、局部原生 `zoom`、Z-Order 遮挡报告、增量 AX Diff、防自控拦截（PID + 窗口 + 桌面坐标命中）、敏感应用拒绝名单与 `escalate_desktop`；
  - 同步删除整个 `packages/opencorvus/src/mcp/computer/*` 伪 MCP 自环与 `opencorvus mcp computer` CLI 子命令，重写 `src/server/routes/computer.ts` 并新增 `GET /computer/health`；
  - `Config` 解析层实现遗留 `mcp.browser` / `mcp.computer` 到顶层 `browser` / `computer` 的幂等无损迁移。
- **Phase 3（Overlay UI、统一设置、双语国际化与文档同步）**：
  - 新增 `packages/overlay/src/services/browser.ts`、`components/BrowserLiveViewSurface.tsx`（基于 `HostTransport.openStream` 的内嵌 CDP 实时画面流与一键协同接管/交还）、`components/settings/BrowserComputerPanel.tsx`（项目级 Browser & Computer 统一配置与实时原生驱动健康诊断），升级 `services/computer.ts`、`components/ComputerControlSurface.tsx`、`components/InlineToolPart.tsx` 与 `zh-CN` / `en-US` 全量国际化词条；
  - 同步更新 `specs/current/architecture/{04-extensions,05-config,capability-search-runtime,security-permission}.md`。

### 8.2 已验证证据与已知真机待测项

- **核心测试与静态门禁**：
  - `test/browser-use/browser-use-contract.test.ts`（5/5 通过，含真实 Node.js Playwright 1.65 Worker 端到端 ARIA 快照、批量 `aria-ref` 交互、增量 Diff、`STALE_SNAPSHOT`、Takeover/Return 与 WebMCP 探测）；
  - `test/computer-use/computer-use-contract.test.ts` & `windows-dpi.test.ts`（10/10 通过，含自控拦截、敏感应用、Z-Order 遮挡、细粒度权限、完整窗口优先/升级/接管生命周期、遗留配置无损迁移及 Windows 实机只读 `@trycua/cua-driver` `health_report`/`list_windows`/`list_apps` 冒烟）；
  - `test/capability/advanced-browser-grants.test.ts`、`test/expert-squad/{builtin-browser-reading,advanced-package,frontend-replica-package,squad-sdk-package,discovery-diagnostic}.test.ts`、`test/mcp/{host-session-runtime,provider-kind-identity,result-provenance}.test.ts`、`test/server/conversation-capability-route.test.ts` 全部通过；
  - `packages/opencorvus` `tsc --noEmit`、`packages/overlay` `tsc --noEmit` + Vite/Tauri 生产构建、`bun run check:module-topology`（1,205 模块 / 10 clean imports）、`bun run check:expert-squad-capabilities`（122/122 包）、`bun run check:expert-squad-topology`（135 工作流）、`bun run docs:check`（367 ops / 27 groups）、`bun run check:architecture-index`（20 篇当前架构文档）全部通过；
  - 隔离端口可见桌面浏览器人工截图复核已完成中英文双语检查，修复首轮发现的重置按钮缺失键与拒绝名单单行截断问题并二次复核通过。
- **尚未在本机覆盖的跨平台真机项（明确标记）**：
  - macOS 签名包下 `ScreenCaptureKit` / Accessibility 权限与 Linux Wayland 合成器下 `delivery_mode: "background"` 行为未在当前 Windows 主机实测，需在对应 macOS/Linux 真机发布验收中确认。
  - Phase 4（PTC `allow_mutations: true` 可写桥接与可选隔离虚拟桌面后端）按已批准路线图留待后续迭代。

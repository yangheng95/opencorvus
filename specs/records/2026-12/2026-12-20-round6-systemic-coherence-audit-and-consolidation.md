# OpenCorvus 第六轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 28–33）

- **日期**：2026-12-20
- **基线提交**：`ad9057185`（前五轮 Wave 1–27 共 29 个治理提交已全部通过完整 pre-push 门禁并合入 `origin/main`；审计期间远端另有并发文档/自进化提交推进至 `9c3533fd9`）
- **状态**：已完成（Wave 28–33 全部 6 个波次已完成实施、主代理独立验收并合入 `main`）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路第六轮只读 Astra 深度审计证据（97 项新增实证发现）

本轮聚焦前 27 波尚未深挖的四大零冲突核心领域——Tauri Rust 桌面壳与原生进程监督器、13 平台通道运行时、后端核心工具栈与工作树/定时任务巨石、专家团/技能/服务商/配置巨石，以及公开官网（`packages/web`）与 Overlay 剩余八大 2.1K–3.3K 行界面组件、213 个服务模块与五大样式表（合计逾 20 万行源码），展开四路并行只读深度审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice Q — Tauri Rust 桌面壳（`packages/overlay/src-tauri`）、Overlay↔宿主 IPC（Inter-Process Communication，进程间通信）边界、Rust 原生进程监督器（`native/process-supervisor`）、TS（TypeScript，类型安全脚本语言）监督器与通道运行时（`packages/channel-runtime`、`src/channel`）**：覆盖 89 文件 / 26,035 行，实证 **25 项发现（P1 × 12、P2 × 13）** + **11 项跨边界矛盾**（含 `channel-runtime/src/vision.ts` 与 `stt/providers/google-gemini.ts` 违反流式模型约束）+ 1 条零引用 Rust 命令链（`overlay_pick_files` / `workspace.pickFiles`）+ 7 个死 TS 导出 + 5 份无环拆解蓝图。
2. **Slice R — 后端核心工具栈（`src/tool/` 96 文件）、`browser-use/`、`computer-use/`、`worktree/index.ts`（3,409 行）及 `scheduler/automation-service.ts`（3,217 行）**：覆盖 148 个可执行模块，实证 **21 项发现（P1 × 9、P2 × 12）**（彻底解释第五轮残留的 `webfetch` 描述长度与 `run_script` 断言漂移，并捕获动态依赖环 `global-tools -> run-script -> registry -> global-tools`）+ 3 处死定义 + 7 处无用转发 + 16 处未使用导入 + **3 份经编译器符号图验证的 0 环拆解蓝图**（`worktree/index.ts` 18 模块、`scheduler/automation-service.ts` 22 模块、`tool/panel.ts` 20 模块）。
3. **Slice S — 专家团（`src/expert-squad/`、`expert-squads/`）、技能系统（`src/skill/`）、模型服务商（`src/provider/`）、配置巨石（`config/config.ts` 3,106 行）及剩余路由/产物存储**：经 TypeScript 5.8.2 编译器全量分析 4,104 文件与 1,158 导出符号，实证 **24 项发现（P1 × 11、P2 × 13）** + 4 处重复权威 + 1 个整文件死代码（`config/parse-env-json.ts`）+ 33 处死导出/别名 + 10 处未使用局部绑定 + **4 份经内存编译 0 环 0 诊断验证的拆解蓝图**（`config/config.ts`、`prompt-profile-resolver.ts`、`registry.ts`、`provider/discovery.ts`，合计 51 虚拟文件 / 191 内部边 / 184 直接消费者 0 报错）。
4. **Slice T — 官网与文档站（`packages/web` 247 文件 / 38,840 行）及 Overlay 剩余八大巨型组件、213 个服务、15 个 Store 与五大 CSS（Cascading Style Sheets，层叠样式表）文件（22,256 行）**：实证 **27 项发现（P0 × 1、P1 × 11、P2 × 15）** + 3 个整文件死模块/资源（`platform-facts.ts`、`logo-ornate-{light,dark}.svg`）+ 23 处死导出/转发 + **2 组残余违规 UI（User Interface，用户界面）文案断言** + 12 组死 CSS 选择器 + 21 处重复/冲突 CSS 声明 + `.rsi-dock[data-open="true"]` 减少动态效果失效 + **5 份经内存编译 0 环 0 诊断验证的拆解蓝图**（`FileExplorerPanel`、`FileEditorPane`、`BrowserPreviewPanel`、`ChatComposer`、`EnterpriseArchitectureExplorer`，696 模块 / 4,418 内部边 / 0 环）。

**主代理独立源码复核**：已逐行直读源码核实 10 处最高危实证——[FileExplorerPanel.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/FileExplorerPanel.tsx#L2324-L2385)（删除仅传路径无实体身份与种类校验）、[adapters/http.ts](file:///d:/myhexin-local/opencorvus/packages/channel-runtime/src/adapters/http.ts#L7-L18)（`stop` 强转为 `void` 丢弃 Bun `Promise<void>`）、[vision.ts](file:///d:/myhexin-local/opencorvus/packages/channel-runtime/src/vision.ts#L38-L80)（非流式 `/chat/completions` + `res.json()`）、[provider/removal.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/provider/removal.ts#L48-L49)（删除最后一个允许服务商时将 `enabled_providers` 置 `null` 放宽策略）、[prompt-profile-resolver.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts#L2523-L2525)（调度提示词相邻两行自相矛盾）、[automation-service.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/scheduler/automation-service.ts#L2480-L2515)（过期重试绕过 5 次上限）、[OcEmbeddedWorkbench.astro](file:///d:/myhexin-local/opencorvus/packages/web/src/components/OcEmbeddedWorkbench.astro#L1627-L1649)（对任意输入编造验证通过与不存在 CLI 命令）、[host-transport.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/host-transport.ts#L120-L126)（传入 `signal` 时静默丢弃 15 秒默认超时）、以及 [secure-context.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/secure-context.test.ts#L19-L63) 与 [subagent-presentation.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/subagent-presentation.test.ts#L51-L69) 的违规 UI 文案/标签断言。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区活跃的并行文件：
- 代码并行：`packages/opencorvus/src/bun/index.ts`、`src/engine/{control-lease,describe,task-root-fact-store}.ts`、`src/protocol/delivery*.ts`、`src/session/compaction.ts`、`src/rsi/{eval-bank,evaluation-plan,replay-memory,types}.ts`、`src/cli/interactive/**`、`test/{scheduler-task-root-message-schema,compaction-repeated-retained-budget}.test.ts`、`test/engine/**`；
- 产物与记录并行：`script/video/**`、`specs/artifacts/**`、`specs/records/2026-12/2026-12-{15,19}-*.md`、`packages/opencorvus/script/benchmark/rsi-longitudinal/**`、`.bun-cache/`、`.gitattributes`。

---

## 1. 首席架构裁决（第六轮核心原则）

1. **先立生命周期与身份所有权，再无环拆解巨石**：
   - 每个进程实例仅保留一份权威物理结算事实（原生助手、TS 监督器、Tauri 桌面壳统一）；
   - 每个通道运行时拥有唯一代次控制器与入站持久受理边界，严禁在未落盘受理前返回 HTTP 200 或推进游标，严禁非流式大模型调用；
   - 文件删除/重命名/移动、Composer 停止、Work Ledger 停止、编辑器脏稿与服务商激活均须绑定服务端实体/执行代次身份。
2. **杜绝官网与文档的事实失真**：移除官网首页对任意输入编造“验证通过”与虚构 CLI（Command-Line Interface，命令行界面）命令的逻辑，如实区分本地存储与远程模型服务商边界，修复 `{squads}` 未渲染占位符、6 处 SDK（Software Development Kit，软件开发工具包）文档编译错误及 QQ Bot 计划中状态矛盾。
3. **跨层零环与减法同步落地**：修复 `global-tools -> run-script -> registry -> global-tools` 动态环，按编译器验证蓝图分波次拆解 14 座后端/Rust/官网/Overlay 巨石并删除全部 4 个死文件/资源、1 条 Rust 死命令链、83 处死导出/转发/导入、2 组残余 UI 文案断言与 12 组死 CSS 规则。
4. **验收红线**：Rust 改动须通过 `cargo test` / `cargo check --tests`；后端与通道须通过聚焦正向单测、`typecheck`、全量契约检查与 0 环 `module-topology`；官网与 Overlay 须经 `astro check`/`astro build`、`check:css-tokens`、`check:i18n`、`vite build` 及真实 Node.js Playwright 有头可见 Chromium（`headless: false`）双语视觉核查。

---

## 2. 六波次收敛实施方案（Waves 28–33）

### Wave 28 — Tauri Rust 桌面壳、Rust 原生进程监督器、TS 进程监督器与桌面宿主收敛（Slice Q 上半）

- **解决发现**：`R6Q-P1-01`～`08`、`R6Q-P2-01`～`08`、死 Rust 命令链 `overlay_pick_files` / `workspace.pickFiles`，以及 `native/process-supervisor/src/main.rs`（2,114 行）与 `shell/process-supervisor.ts`（2,452 行）无环拆解。
- **精确改动**：
  1. **Windows 监督器协议与恢复（`R6Q-P1-01`～`04`, `R6Q-P2-07`～`08`）**：使用独立未发布暂存目录并在初始化完成后原子发布 `supervisor-*` 请求目录防止并发恢复误隔离活重启；新增显式 `target_created_before_ready` 结算变体并统一在 `packages/util/src/windows-supervisor-receipts.ts` 消费；为 detached 目标建立 pre-ready 临时原生所有权；将终端结果判别为真实目标退出码与监督器故障（不再与目标退出码 125 混淆）；透传启动截止期限至原生 readiness 观察。
  2. **跨平台进程树物理结算与 Tauri Sidecar（`R6Q-P1-05`～`08`）**：将不可变 Unix 根退出事实与可重试子进程树结算分离，令后续清理成功能够释放任务读租约；统一 Unix/Windows 有界成员重观察与显式不确定性上报；在 Tauri Rust 建立统一 sidecar 生命周期原语（Windows 创建时绑定 Job Object、Unix 全终态路径保留进程组清理），并在桌面终态分类中保留后端真实退出状态与协调关闭期限。
  3. **桌面宿主收敛与死命令链移除（`R6Q-P2-01`～`06` + `overlay_pick_files`）**：补齐启动就绪快照握手；对齐原生菜单 `popup.destroy()` 与 Tauri 能力声明；为浏览器预览销毁增加挂载代次所有权与回调超时回收；修复 `native-surface-occlusion.ts` 恢复失败永久阻塞弹窗与 `desktop-notifications.ts` 无界已读集合；完整删除零消费 `overlay_pick_files` / `workspace.pickFiles` 命令链（Rust、transport-protocol、Overlay）。
  4. **无环模块化拆解**：将 `native/process-supervisor/src/main.rs` 拆分为 `windows/{protocol,handles,identity,arguments,job,token,receipts,spawn,settlement,transfer,tree,supervise,cli,tests}.rs`；将 `shell/process-supervisor.ts` 拆分为 `shell/process-supervisor/*`（0 环）。

### Wave 29 — 通道运行时生命周期、8 适配器关闭修复、持久入站、流式多模态与跨边界契约对齐（Slice Q 下半）

- **解决发现**：`R6Q-P1-09`～`12`、`R6Q-P2-09`～`13`、Slice Q §4 全部跨边界矛盾（含 2 处非流式 LLM 调用）+ §5 死导出 + `channel-runtime/src/core.ts` 与 `channel/ingress.ts` 无环拆分。
- **精确改动**：
  1. **生命周期与 Webhook 物理关闭（`R6Q-P1-09`, `R6Q-P1-10`, `R6Q-P2-09`, `R6Q-P2-10`）**：为 `ChannelRuntime` 每次启动分配代次、取消控制器与受管操作集，使 `stop()` 关闭受理、收敛在途启动并取消/等待全部协议与事件操作；修正 `adapters/http.ts` `Server.stop(): Promise<void>` 并引入共享监听器所有者修复全部 8 个 Webhook 适配器丢弃关闭 Promise；按实时存活适配器与清理状态投影健康度；将通道计划签名收窄为真实生效输入。
  2. **入站零丢消息与按会话并发（`R6Q-P1-11`, `R6Q-P1-12`, `R6Q-P2-11`～`13`）**：在 Webhook 返回 200 或 Matrix 推进 `since` 之前完成持久入站受理；以有界按会话串行替代整适配器单链 `owner.delivery` 恢复独立会话并发；将默认共享会话文件绑定规范项目与服务器身份（带版本化迁移）；按有序 part 标识聚合多段输出并消除附件标题重复正文；将附件过期清理改为有界扫描并清理崩溃残留 `.staging-*`。
  3. **流式 LLM 合规、路由与契约收敛（Slice Q §4 & §5）**：将 `channel-runtime/src/vision.ts` 与 `stt/providers/google-gemini.ts` 迁移至流式响应（`stream: true` / SSE 流式解析）；移除 `channel/ingress.ts` 忽略字段 `allow_session_mutation`/`bind` 并在 `server/routes/channel.ts` 补全 4 个 409 错误声明并重生成 SDK/API 文档；补齐事件目录过滤、可重启回复目标契约、LINE 群组/发送者分离、Slack 镜像显式匹配、统一文本分段与单一 SSE 重连所有者；更新 `.env.example`、清理 7 个死后端导出并拆解 `core.ts` 与 `ingress.ts`。

### Wave 30 — 核心工具、`browser-use/`、`computer-use/`、`worktree/` 与 `scheduler/automation-service.ts` 加固及三大巨石无环拆分（Slice R）

- **解决发现**：`R6R-P1-01`～`09`、`R6R-P2-01`～`12`、26 处死定义/转发/导入，以及 `worktree/index.ts`（3,409 行）、`scheduler/automation-service.ts`（3,217 行）、`tool/panel.ts`（2,153 行）三大巨石 0 环拆分。
- **精确改动**：
  1. **文件变更、工作树与定时任务根治（`R6R-P1-01`～`05`, `R6R-P1-09`, `R6R-P2-08`～`10`）**：`tool/file-mutations.ts` 为全部修改与逆序回滚增加精确实体身份与修订校验（遇外部新版本返回冲突回执不覆盖）；区分新建预生效 `RetainedReclamationConflict` 与既有保留部分回收，收敛 `removePhysical` 50 小时重试上限为有界期限并透传执行取消信号与受监督输出预算至工作树启动，统一 `worktree` porcelain 解析器；在 `reserveAutomationFireAttemptInTransaction` 过期尝试补齐 `MAX_FIRE_ATTEMPTS`（5 次）上限，向调用方透传 `executeDueFire` 失败持久化错误，统一作用域/执行模式校验并分页批量加载自动化历史。
  2. **Panel 交接、浏览器/桌面生命周期与工具契约（`R6R-P1-06`～`08`, `R6R-P2-01`～`07`, `R6R-P2-11`～`12`）**：`tool/panel.ts` 等待 `SessionWake.wakeWithReceipt().activation` 后再返回 `Work started` 并为 Mission 列表加游标分页；`browser-use` 分离连接传输释放与借用浏览器进程所有权，并在超时后对晚到生命周期回执执行对账；`computer-use` 补偿启动中途失败并暴露终止失败；压缩 `tool/webfetch.txt` 至 500 字符预算内且保留完整图像/附件/摘录契约、修正过期的 `run_script` 断言；`run_script` 保留纯文本调用的 `sources`；搜索工具分页独立执行 50 KiB 序列化预算；执行胶囊文件代理提供有界分页文本读取；通用附件落盘透传 `AbortSignal`；以注入式注册表契约消除 `tool/global-tools.ts -> tool/run-script.ts -> tool/registry.ts -> tool/global-tools.ts` 动态循环；清理全部 26 处死符号与未使用导入。
  3. **三大后端巨石 0 环拆解**：按 Slice R 编译器验证蓝图将 `worktree/index.ts` 拆入 `worktree/*`（18 模块）、`scheduler/automation-service.ts` 拆入 `scheduler/automation/*`（22 模块）、`tool/panel.ts` 拆入 `tool/panel/*`（20 模块），确保 `module-topology` 0 环。

### Wave 31 — 模型服务商、配置、专家团、技能系统、产物有界读取与四大巨石无环拆分（Slice S）

- **解决发现**：`R6S-P1-01`～`11`、`R6S-P2-01`～`13`、4 处重复权威、死文件 `config/parse-env-json.ts`、33 处死导出/别名、10 处未使用局部绑定，以及 `config/config.ts`、`prompt-profile-resolver.ts`、`registry.ts`、`provider/discovery.ts` 四大巨石 0 环拆分。
- **精确改动**：
  1. **服务商策略、激活一致性与发现边界（`R6S-P1-01`～`07`, `R6S-P2-01`～`06`）**：`provider/removal.ts` 移除最后允许服务商时保留 `enabled_providers: []` 而非置 `null`；抽取单一活跃模型引用遍历供校验、依赖查询与删除共用；为激活建立持久操作身份与明确部分提交回执，按候选项 `fingerprint` 绑定确认并拒绝过时选择；消除 Codex 缓存导入伪造 `release_date`/上下文上下限/费用/工具能力；将 Auth 代次纳入 `Config.get()` 热缓存新鲜度；`Provider.getLanguage()` 复用同一解析 `state` 传入 `getSDK()`；补齐发现文件探针耗时上限、认证方法失败可见性、拒绝列表防读错覆写、目录键与内嵌模型标识一致校验、修订守卫实时目录刷新与统一超时下限契约。
  2. **配置、专家团、技能与路由/产物（`R6S-P1-08`～`11`, `R6S-P2-07`～`13` + 重复权威与死代码）**：收紧 `Skills`/`watcher` 严格对象校验并移除 `05-config.md` 过期 `autoupdate`；删除 `prompt-profile-resolver.ts` 调度提示词中自相矛盾的“每个声明节点仅执行一次”表述；以持久化安装修订驱动跨进程专家团目录新鲜度；将专家团卸载引用修复改为稳定分页+可恢复卸载意向；为 Git Skill 引入规范仓库标识、来源校验、暂存验证与原子替换发布；统一包 MCP 声明（消除 `registry.ts` 与 `rsi/expert-squad-genome.ts` 重复）、服务商目录路由投影与归档路径归一化；补全 `routes/global.ts` 已提交冲突 409 声明与自动化更新 400 错误格式、统一全局记忆 Token 预算、为 `routes/orchestrator.ts` 与 `task-artifact`/`artifact-catalog` 建立有界并发与真字节窗口读取；删除 `config/parse-env-json.ts` 及全部死导出与未使用局部绑定；重生成 SDK/API 文档。
  3. **四大巨石 0 环拆解**：按 Slice S 51 虚拟文件 0 诊断蓝图无环拆解 `config/config.ts`、`expert-squad/prompt-profile-resolver.ts`、`expert-squad/registry.ts`、`provider/discovery.ts`。

### Wave 32 — 官网真实性、双语一致性、SDK 示例修复、死资源/死 CSS 清理与架构浏览器拆分（Slice T 上半）

- **解决发现**：`R6T-P1-10`～`11`、`R6T-P2-01`～`10`、官网死文件/图片/CSS 清理及 `EnterpriseArchitectureExplorer.astro`（1,944 行）结构拆分。
- **精确改动**：
  1. **消除虚假验证与隐私夸大（`R6T-P1-10`, `R6T-P1-11`）**：移除 `OcEmbeddedWorkbench.astro` 对任意输入编造验证通过与虚构 CLI 命令（`opencorvus verify --incremental`、`opencorvus office-verify`）的逻辑，双语明确标识为预录交互场景演示；在 `landing-copy.ts` 与 `OcLanding.astro` 如实区分本地存储、可选本地推理与远程云服务商出站请求。
  2. **双语事实、SDK 示例与无障碍修复（`R6T-P2-01`～`10`）**：修复首页未替换的 `{squads}` 占位符与中文“122 个全部内置”失真（改为 `122 总计 / 5 内置 / 117 可导入`）；将中英文 QQ Bot 文档修正为计划中状态；修复中英文 `reference/sdk.mdx` 全部 6 处 TypeScript 编译错误与缺失必填 `directory`；修正架构浏览器内部适配器/浏览器预览描述、`agent-loop.mdx`、`overlay/overview.mdx` 与 `astro.config.mjs` `main` 编辑链接；为本地 `downloads/latest.json` 增加版本新鲜度校验或回退处理；修复中文演示未译标题、`OcMissionCase.astro` 硬编码 `INPUT`、停靠栏键盘 Tab 支持与架构浏览器切换后焦点恢复。
  3. **减法与拆分**：删除未消费 `platform-facts.ts`、`logo-ornate-{light,dark}.svg`、`localized` 死函数与 10 组死官网 CSS 选择器；将 `EnterpriseArchitectureExplorer.astro` 拆分为模板、独立样式表与 `types`/`data`/`lookup`/浏览器脚本模块，并通过 `astro check`、`astro build` 与有头 Chromium 双语视觉复核。

### Wave 33 — Overlay P0 文件删除身份校验、按执行轮次停止、传输期限合成、CSS/测试清理与四大核心面板无环拆分（Slice T 下半）

- **解决发现**：**P0 `R6T-P0-01`**、`R6T-P1-01`～`09`、`R6T-P2-11`～`15`（含删除 `secure-context.test.ts` 与 `subagent-presentation.test.ts` 违规 UI 文案断言、死导出、死 CSS、21 处重复/冲突声明及 `.rsi-dock` 减少动态效果修复）+ `FileExplorerPanel.tsx`、`FileEditorPane.tsx`、`BrowserPreviewPanel.tsx`、`ChatComposer.tsx` 四大面板 0 环拆分。
- **精确改动**：
  1. **P0 文件删除/重命名/移动物理实体身份守卫（`R6T-P0-01`）**：在后端 `file/index.ts`、`server/routes/file.ts`、SDK、Overlay `file-workbench.ts` 与 `FileExplorerPanel` 为破坏性文件操作引入服务端下发的实体身份与期望类型（`file` / `directory`），于破坏性边界重验并在类型或实体被替换时返回具名冲突错误，杜绝误删替换目录。
  2. **按执行轮次停止、编辑器归属、预览作用域与共享传输期限（`R6T-P1-01`～`09`）**：Composer 停止透传 `expectedInputMessageID` 并使用稳定错误所有权避免自清导致吞错；`WorkLedger` 冻结前台/后台停止语义并在右侧栏中止端点补齐执行轮次校验；`FileEditorPane` 保留脏稿原始读取权威不跨身份静默改派；`BrowserPreviewPanel` 按 Task 作用域隔离手动网址/历史/探针状态；在 `host-transport.ts:transportRequestSignal()` 合成调用方 `AbortSignal` 与 15 秒默认期限；`FileExplorerPanel` 上传绑定作用域取消与 `beforeSend` 守卫；`ProvidersPanel` 按编辑修订清理输入并赋予连接级清理所有权；`ScheduledAutomationsPanel` 解耦持久手动运行标识与本地等待取消。
  3. **服务/CSS/测试减法与四大面板 0 环拆分（`R6T-P2-11`～`15`）**：统一项目作用域 URL 构造辅助函数；补齐 6 处剩余读取取消信号；删除死导出与转发；移除 `secure-context.test.ts` 与 `subagent-presentation.test.ts` 中违规 UI 文案/标签断言；删除 2 组死 Overlay CSS、收敛 21 处重复/冲突声明并修复 `.rsi-dock[data-open="true"]` 减少动态效果特异性；按 Slice T 696 模块 0 环蓝图拆解 `FileExplorerPanel.tsx`、`FileEditorPane.tsx`、`BrowserPreviewPanel.tsx`、`ChatComposer.tsx`，并完成隔离实页有头 Chromium 双语浅/深色视觉验收。

---

## 3. 实施与验收记录

### Wave 32 验收记录（2026-12-20，提交 `4224aa442`）

- **交付范围（33 文件：修改 20 个 `packages/web/` 文件 + 新增 7 个含 `architecture-explorer/{types,data,lookup,client}.ts`、`enterprise-architecture-explorer.css` 与 2 个非 UI 契约单测 + 删除 3 个零引用文件 `platform-facts.ts`、`logo-ornate-{light,dark}.svg` + 新增本方案与同步 `specs/README.md`、`specs/records/2026-12/README.md`）**：
  - **官网真实性与隐私边界根治（`R6T-P1-10`, `R6T-P1-11`）**：彻底移除 `OcEmbeddedWorkbench.astro` 对任意输入编造验证通过与虚构命令（`opencorvus verify --incremental`、`opencorvus office-verify`）的逻辑，双语明确标识为预录交互场景演示并提供预录追问；在 `landing-copy.ts` 与 `OcLanding.astro` 如实区分本地存储、本机推理（Ollama / LM Studio）与所选云服务商出站请求。
  - **双语事实、SDK 示例、文档与无障碍对齐（`R6T-P2-01`～`10`）**：修复首页未解析的 `{squads}` 占位符与中文“122 个全部内置”失真（改为 `122 总计 / 5 内置 / 117 可导入`）；将中英文 QQ Bot 文档修正为计划中状态；修复双语 `reference/sdk.mdx` 全部 6 处编译错误并补齐必填 `directory`；修正架构浏览器调度工具 vs 内部适配器及浏览器预览分支说明、`agent-loop.mdx`、`overlay/overview.mdx` 与 `astro.config.mjs` `main` 编辑链接；为 `landing-downloads.ts` 增加相对于 `CHANGELOG.md` 的清单新鲜度校验；补全中文演示标题、`OcMissionCase.astro` 本地化标签、停靠栏键盘 Tab 支持及架构浏览器焦点恢复与地标层级修复。
  - **死资源/死 CSS 清理与架构浏览器拆解（`R6T-P2-13`, `R6T-P2-15`, §8.5）**：删除 `platform-facts.ts`、`logo-ornate-{light,dark}.svg`、`squad-compositions.ts:localized` 及 10 组死官网 CSS 选择器；将 `EnterpriseArchitectureExplorer.astro`（1,944 行）拆分为模板、独立样式表与 `architecture-explorer/{types,data,lookup,client}.ts`（5 模块、8 边、0 环、77 条仓库路径全解析）。
- **主代理独立复核与真实视觉验收证据**：
  - `bun run --cwd packages/web check`：**111 文件，0 errors，0 warnings**；`bun run --cwd packages/web build` 退出码 0；`bun run check:architecture-index` 全绿。
  - 非 UI 契约单测（`architecture-explorer`、`landing-downloads`、`document-language`）：**8 pass, 0 fail**（280 断言；Astra 另验证全套 10/10 通过及双语 `reference/sdk.mdx` 全部 18 个 TypeScript 代码块内存编译 **0 diagnostics**）。
  - **Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x）双语实页视觉核查**：逐张经 `read_file` 人工审阅 8 张高清截图（EN 首页/演示/指标隐私/架构浏览器、ZH 演示/指标隐私/QQ Bot 文档、EN SDK 文档），确认 `{squads}` 清零（`enHasRawSquadsToken: false`, `zhHasRawSquadsToken: false`）、预录演示与隐私说明准确、0 `pageErrors`。

### Wave 28 验收记录（2026-12-20，提交 `fa52a2949`）

- **交付范围（76 文件：新增 34 个含 `native/process-supervisor/src/windows/` 15 模块、`shell/process-supervisor/` 14 模块、`util/windows-supervisor-build.ts`、`packages/util/src/posix-process-tree.ts` 与 3 个 Wave 28 正向测试；修改 41 个含 `main.rs`、`process-supervisor.ts`、`src-tauri` 15 文件、`packages/overlay` 桌面宿主服务、`packages/transport-protocol`、`packages/util`、`script/check/module-topology.ts`；修改本方案）**：
  - **Windows 原生监督器协议与恢复（`R6Q-P1-01`～`04`, `R6Q-P2-07`～`08`）**：未发布暂存目录+原子发布消除并发恢复误隔离活重启；新增 `target_created_before_ready` 关联结算变体与 `packages/util/src/windows-supervisor-receipts.ts` 统一消费器；detached 目标 pre-ready 临时原生 Job 所有权；分离目标真实退出码与监督器故障（真实退出码 125 完整保留）；透传 `deadlineAt` 至原生 readiness 并返回关联清理回执。
  - **跨平台进程树物理结算与 Tauri Sidecar（`R6Q-P1-05`～`08`, `R6Q-P2-01`～`06` + `overlay_pick_files` 移除）**：分离不可变根退出事实与可重试子进程树结算防止释放读租约被毒化；统一有界成员重观察；Tauri Rust 侧窗创建时建立 Windows Job Object 与全终态 Unix 进程组清理，并保留后端真实退出码与协调关闭期限；补齐启动就绪快照握手、原生菜单能力对齐、浏览器预览挂载代次与回调超时回收、`native-surface-occlusion` 重试所有权与有界 `desktop-notifications` 水位；完整删除零引用 `overlay_pick_files` / `workspace.pickFiles` 命令链。
  - **Rust & TS 双巨石无环拆分**：将 `native/process-supervisor/src/main.rs`（2,114 行）无环拆分为 `windows/` 15 个分层模块（35 边 0 违规），将 `shell/process-supervisor.ts`（2,452 行）无环拆分为 `shell/process-supervisor/` 14 个模块。
- **主代理沙箱外独立复核与验证证据**：
  - 原生 Rust `packages/opencorvus/native/process-supervisor` `cargo test`（沙箱外实跑）：**10 passed, 0 failed**（含低完整性内核令牌测试 `low_integrity_sandbox_reads_medium_files_and_denies_writes_in_kernel` 通过）。
  - Tauri Rust `packages/overlay/src-tauri` `cargo test --quiet`：**94 passed, 0 failed**。
  - 四包 `typecheck`（`util`、`transport-protocol`、`opencorvus`、`overlay`）：全部 0 诊断；`check:package-topology`（10 包全通）；`check:module-topology`（**1,466 模块、8,271 运行时边、0 环、11 clean imports 全通**）。
  - 沙箱外 TS 回归套件：`transport-protocol` **99/99**（1,356 断言）、`util` `wave28-windows-receipts` **4/4**、`opencorvus` `wave28-process-supervisor-and-receipts` **5/5** + 既有 `process-supervisor-control-plane` & `publication` **18/18**、`overlay` 桌面宿主 4 套件 **22/22**（86 断言）。
  - **诚实说明**：本地为 Windows 宿主环境（WSL 访问受限），Unix 进程树回收逻辑经由共享控制层单测验证，真实 Linux 进程树运行验证留待 Linux CI 环境。

### Wave 29 验收记录（2026-12-20，提交 `12455d383`）

- **交付范围（80 文件：修改 56 个源码/配置/测试文件 + `script/check/control-lease-owners.ts` + 本方案；新增 21 个含 `channel-runtime/src/{adapter-lifecycle,contracts,delivery,event-consumer,event-subscription,inbound,model-stream,prompt-operations,shared-session,task-bindings}.ts`、`adapters/listener-owner.ts`、`channel/ingress/{bindings,effect-execution,effect-recovery,effect-selection,inspection,schema,settlement}.ts` 与 3 个新测试套件；删除 `channel-runtime/src/format.ts`。注：5 份生成文件 `openapi.json`/`sdk.gen.ts`/`types.gen.ts`/`api.mdx` 因并行任务正修改未提交的 `routes/app.ts` `/vcs/review`，本提交按工作区安全红线暂不混入，将于后续波次统一随干净基线重生成合入）**：
  - **生命周期与 8 个 Webhook 适配器物理关闭（`R6Q-P1-09`, `R6Q-P1-10`, `R6Q-P2-09`, `R6Q-P2-10`）**：为每次 `ChannelRuntime` 启动赋予代次、取消控制器与受管操作集合，`stop()` 完整等待并收敛启动、协议请求、事件流与适配器释放；修正 `adapters/http.ts` `stop(): Promise<void>` 并引入共享 `adapters/listener-owner.ts` 覆盖全部 8 个 Webhook 适配器（失败保留所有者供重试）；按实时存活适配器投影健康度并收窄计划签名至真实生效输入。
  - **入站零丢消息、按会话并发与路由一致性（`R6Q-P1-11`, `R6Q-P1-12`, `R6Q-P2-11`～`13`）**：8 个 Webhook 返回 200 及 Matrix 推进 `since` 前完成持久受理校验（失败返回 503 触发提供方按原事件重试）；改为有界按会话串行（单适配器上限 1,000、单会话 64）恢复跨会话独立并发；共享会话升级为带规范项目/服务身份校验的 v2 格式并支持 v1 原位迁移；按有序 `partID` 聚合多段文本并消除附件标题重复；将附件过期清理改为有界批次并回收崩溃残留 `.staging-*`。
  - **流式模型合规与跨边界对齐（Slice Q §4 & §5）**：将 `vision.ts` 与 `stt/providers/google-gemini.ts` 迁移至流式 SSE 解码（`model-stream.ts`，彻底消除非流式模型调用）；移除 `channel/ingress.ts` 忽略字段 `allow_session_mutation`/`bind` 并在 `routes/channel.ts` 声明全部 4 个 409 冲突错误；补齐事件目录过滤、可重启回复目标、LINE 群组/发送者分离、Slack 镜像显式匹配、单一 `message-formatter.ts` 分段（删除重复 `format.ts`）、单一 SSE 重连所有者与 `webhookDefaults` 单源默认值；删除 7 处后端死导出并无环拆解 `core.ts` 与 `channel/ingress.ts`（同步更新 `control-lease-owners.ts` 拆分为 1+1+1 获取点）。
- **主代理独立复核与验证证据**：
  - 全部仓库契约与拓扑门禁通过：`api:routes-check`（50 文件、14 流）、`docs:check`（467 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`（20 所有者、23 获取点全声明）、`check:package-topology`（10 包）、`check:module-topology`（**1,467 模块、8,277 运行时边、0 环、11 clean imports 全通**；通道运行时 51 模块 0 环、后端通道 13 模块 0 环）。
  - 类型检查：`channel-config`、`channel-runtime`、`sdk/js`、`overlay` 全部 0 诊断；`opencorvus` 全部 Wave 29 文件 0 诊断（仅 2 处并行 CLI M4-4 在途编辑诊断与本波无关）。
  - 聚焦测试：`packages/channel-config` **9/9**（35 断言）、`packages/channel-runtime`（`--isolate`）**204/204**（657 断言，含流式 Vision/Gemini SSE、Webhook 物理关闭与重试、并发会话、v1→v2 迁移）、`packages/opencorvus` 通道 3 套件（`wave29-channel-lifecycle-and-ingress`、`channel-ingress-recovery`、`channel-supervisor-start-receipt`）**23/23**（107 断言）。

### Wave 30 验收记录（2026-12-20，提交 `c0ba9b2d3`）

- **交付范围（120 文件：修改 57 个 `packages/opencorvus/` 源码/契约/测试文件 + 本方案；新增 62 个含 `scheduler/automation/` 22 模块、`tool/panel/` 20 模块、`worktree/` 18 模块、`tool/run-script-execution.ts` 与 `test/wave30-tools-worktree-scheduler-browser-cua.test.ts`）**：
  - **持久正确性与执行生命周期根治（`R6R-P1-01`～`09`）**：`tool/file-mutations.ts` 全链路写入与逆序回滚补齐精确实体身份/类型/修订校验并遇外部新版本返回冲突回执；区分新建预生效 `RetainedReclamationConflict` 与既有保留部分回收，收敛 `worktree` `removePhysical` 50 小时重试为 15 秒有界期限并透传执行取消信号与 120s / 1 MiB 受监督启动上限；在 `reserveAutomationFireAttemptInTransaction` 补齐第 5 次过期尝试上限并由 `executeDueFire` 透传失败持久化错误（主代理沙箱外复核 `scheduler-automation-remediation` 捕得并当场根治了 `failure.ts` 双写回执 `failure_count=6` 与未持租约误包装 2 处回归）；`tool/panel` 等待 `SessionWake.wakeWithReceipt().activation`；`browser-use` 分离借用浏览器连接传输释放与浏览器进程所有权并引入超时晚到回执对账；`computer-use` 补偿启动中途失败并暴露终止失败。
  - **工具契约对齐、动态环消除与 26 处死代码清理（`R6R-P2-01`～`12`）**：将 `tool/webfetch.txt` 精简至 441 字符保留完整图像/附件/摘录事实、修正过期 `run_script` 断言使两套第五轮历史失败用例全绿；`run_script` 保留普通文本调用的 `sources`；搜索工具分页独立执行 50 KiB 输出预算；执行胶囊文件代理支持有界分页文本读取；通用附件落盘透传 `AbortSignal`；Mission 列表与自动化历史引入稳定游标分页与批量投影；统一 `worktree` porcelain 解析与自动化作用域/模式校验；通过注入式 `tool/run-script-execution.ts` 消除 `global-tools -> run-script -> registry -> global-tools` 动态循环；清理 26 处死定义/转发/导入。
  - **三大后端巨石 0 环拆解**：无环拆解 `worktree/index.ts`（3,409 行 → 18 模块）、`scheduler/automation-service.ts`（3,217 行 → 22 模块，同步 `control-lease-owners.ts`）与 `tool/panel.ts`（2,153 行 → 20 模块）。
- **主代理沙箱外独立复核与验证证据**：
  - 仓库契约与拓扑全通：`api:routes-check`（50 文件、14 流）、`docs:check`（467 ops、28 groups）、`check:control-lease-owners`（20 所有者、23 获取点）、`check:package-topology`（10 包）、`check:module-topology`（**1,532 模块、8,730 运行时边、0 环、11 clean imports 全通**；Slice R 含动态导入图 207 模块 0 环）。
  - 类型检查：`opencorvus`（全部 Wave 30 文件 0 诊断）、`sdk/js`、`overlay` 全部通过。
  - 沙箱外全量回归套件：**113+ 通过、0 失败**——`wave30-tools-worktree-scheduler-browser-cua` **20/20**（66 断言）、`scheduler-automation-remediation` **17/17**、`search-code-bounded-execution` **51/51**、`harness-round10` **14/14**、`sota-harness-unified-shell-ptc-escalation` **6/6**、`worktree-readiness` 与 `browser-use/attached-context` 全绿。

### Wave 33 验收记录（2026-12-20，提交 `bf0402e04`）

- **交付范围（98 文件：修改 77 个含后端 `file/index.ts`/`routes/file.ts`/`routes/right-sidebar-conversation.ts`/`work-ledger/projection.ts`、重生成 `packages/sdk/**` 与双语 `api.mdx`、Overlay 4 大核心组件/服务/样式/双语与测试 + 本方案；新增 20 个含 `FileExplorerPanel.*` 5 模块、`FileEditorPane.*` 4 模块、`BrowserPreviewPanel.*` 4 模块、`ChatComposer.*` 4 模块、`markdown-render.contract.ts` 与前后端 Wave 33 非 UI 契约单测）**：
  - **P0 文件删除/移动物理实体身份守卫（`R6T-P0-01`）**：服务端下发实体身份与物理类型（`file`/`directory`/`symlink`），`file.delete`/`file.move`（含重命名）于编辑准入后与破坏性后端边界双端重验，遇文件被替换为目录时返回 `409 FileEntryChangedError` 杜绝递归误删（同时确保符号链接移除不破坏目标目录）。
  - **按执行轮次停止、编辑归属、预览隔离与共享传输期限（`R6T-P1-01`～`09`）**：Composer 停止透传 `expectedInputMessageID` 并持稳定错误所有权防止本地清理后吞错；`WorkLedger` 冻结前台/后台停止语义并补齐右侧栏中止执行轮次校验；`FileEditorPane` 保留脏稿原始读取权威不跨身份静默改派；`BrowserPreviewPanel` 按 Task 作用域隔离手动网址/历史/探针；`host-transport.ts:transportRequestSignal()` 通过 `AbortSignal.any` 合成调用方信号与 15 秒默认期限；上传在读取后执行 `beforeSend` 与作用域取消；`ProvidersPanel` 引入修订级输入清理与连接级保存所有权；`ScheduledAutomationsPanel` 解耦持久手动运行标识与本地等待取消。
  - **服务/CSS/违规 UI 测试清理与四大核心面板 0 环拆分（`R6T-P2-11`～`15`）**：统一项目作用域 URL 构造辅助函数并补齐 6 处读取取消信号；清理死导出与转发；彻底删除 `secure-context.test.ts` 与 `subagent-presentation.test.ts` 中 2 组违规 UI 文案/标签断言（保留纯布尔与非 UI 状态投影契约）；删除 `conversation.css` 2 组零消费选择器、收敛 21 处重复/冲突 CSS 声明（0 重复、0 解析错误）并修复 `.rsi-dock[data-open="true"]` 减少动态效果特异性；无环拆解 `FileExplorerPanel.tsx`、`FileEditorPane.tsx`、`BrowserPreviewPanel.tsx`、`ChatComposer.tsx`（全 `packages/overlay/src` 692 模块、4,422 边、0 环、0 未解析导入）。
- **主代理独立复核与真实视觉验收证据**：
  - 静态、契约与构建全通：`api:routes-check`（50 文件、14 流）、`docs:check`（468 ops、28 groups）、`check:sdk-imports`、`check:module-topology`（**1,532 模块、8,733 运行时边、0 环、11 clean imports**）、`check:css-tokens`（14,035 引用、268 无环 token、60 样式表、663 TS/TSX 文件）、`check:i18n`（2 语言、5,298 键对称）、`vite build`、`check:renderer-surface`、三包 `typecheck`（`opencorvus`、`sdk/js`、`overlay` 全部 0 诊断）。
  - 非 UI 契约单测：后端 `wave33-file-entry-identity-and-abort` **4/4**（35 断言），Overlay 4 套件（`wave33-overlay-authority-and-transport`、`secure-context`、`subagent-presentation`、`history-composer-isolation`）**18/18**（58 断言）。
  - **Node.js Playwright 有头可见 Chromium（`headless: false`，1480×920@2x）双语实页视觉复核**：逐张经 `read_file` 审阅 `en-US` 浅色与 `zh-CN` 深色共 **13 张高清实页截图**（`ChatComposer`、`FileExplorerPanel`、`FileEditorPane` 打开 `README.md`、`BrowserPreviewPanel`、`ProvidersPanel`、`ScheduledAutomationsPanel`），排版清晰、双语对称、全流程 **0 console errors、0 page errors、0 HTTP ≥ 400 响应**。

### Wave 31 验收记录（2026-12-20）

- **交付范围（99 文件：修改 45 个含 `provider/`、`config/`、`expert-squad/`、`skill/`、`task-artifact/`、`artifact-catalog/`、`memory/global-user-memory.ts`、`protocol/store.ts`、`session/index.ts`、`routes/{expert-squad,global,orchestrator,provider}.ts`、重生成 `packages/sdk/**` 与双语 `api.mdx`、`specs/current/architecture/05-config.md` 与 6 份回归测试 + 本方案；新增 52 个含 `config/` 16 模块、`expert-squad/prompt-profile-resolver/` 13 模块、`expert-squad/registry/` 9 模块、`provider/discovery/` 10 模块、`expert-squad/package-mcp.ts`、`server/provider-catalog.ts`、`test/fixture/conversation-artifact.ts` 与 `test/wave31-provider-config-squad-skill-artifact.test.ts`；删除死文件 `packages/opencorvus/src/config/parse-env-json.ts`）**：
  - **服务商策略、激活持久化与发现边界根治（`R6S-P1-01`～`07`, `R6S-P2-01`～`06`）**：`provider/removal.ts` 删除最后一个允许服务商时保留 `enabled_providers: []` 而非置 `null` 放宽策略；抽取 `config/model-references.ts` 单一活跃模型引用遍历供校验、依赖查询与删除共用；为发现激活建立持久操作身份（`ProviderDiscoveryActivationReceipt`）与可恢复部分提交回执，按候选项 `fingerprint` 绑定确认并拒绝过期选择；消除 Codex 缓存模型伪造 `release_date`/上下文上下限/费用/工具能力；将 Auth 凭据代次纳入 `Config.get()` 热缓存新鲜度；`Provider.getLanguage()` 与 `getSDK()` 复用同一次解析代次；补齐发现文件探针超时上限、认证方法失败诊断、拒绝列表防读错覆写、目录键与内嵌模型标识一致校验、修订守卫目录刷新与统一 300,000 ms 空闲超时下限契约。
  - **配置、专家团、技能、路由与有界产物读取（`R6S-P1-08`～`11`, `R6S-P2-07`～`13` + 4 处重复权威与全量死代码清理）**：收紧 `skills`/`watcher` 严格对象校验并清理 `05-config.md` 过期 `autoupdate`；移除 `prompt-profile-resolver/prompt.ts` 调度提示词中自相矛盾的表述；以持久化安装修订驱动跨进程专家团目录新鲜度；将专家团卸载引用修复升级为稳定键集分页 + 可恢复卸载意向；为 Git Skill 引入规范仓库标识、来源校验、暂存验证与原子替换发布；统一包 MCP 声明（`expert-squad/package-mcp.ts`）、服务商目录路由投影（`server/provider-catalog.ts`）与归档路径归一化；补全 `routes/global.ts` 已提交冲突 409 声明与自动化更新 400 校验契约、统一全局用户记忆 100–4,000 词元预算、为 `routes/orchestrator.ts` 与 `task-artifact`/`artifact-catalog` 建立有界并发与真字节窗口读取；删除 `config/parse-env-json.ts` 及全部死导出与未使用局部绑定；重生成 SDK 与双语 API 文档。
  - **四大后端巨石 0 环拆解**：无环拆解 `config/config.ts`（→ 16 模块）、`expert-squad/prompt-profile-resolver.ts`（→ 13 模块）、`expert-squad/registry.ts`（→ 9 模块）与 `provider/discovery.ts`（→ 10 模块）。
- **主代理独立复核与验证证据**：
  - 全部 7 项仓库契约与拓扑门禁通过：`api:routes-check`（50 文件、14 流）、`docs:check`（468 ops、28 groups）、`check:sdk-imports`、`check:control-lease-owners`（20 所有者、23 获取点）、`check:architecture-index`（21 篇文档全部活链）、`check:package-topology`（10 包）、`check:module-topology`（**1,581 模块、9,009 运行时边、0 环、11 clean imports 全通**）。
  - 三包 `typecheck`（`opencorvus`、`sdk/js`、`overlay`）：全部 0 诊断。
  - 隔离进程正向与回归测试（`--isolate`）：**8 套件 105 pass、0 fail、528 expect() 断言**——`wave31-provider-config-squad-skill-artifact`（16/16）、`auth-config-read-authority`（7/7）、`post-refactor-two-arm-fixes`（7/7）、`server/conversation-artifact-read`（13/13）、`config-layer-inheritance`（36/36）、`provider-activity-fact-storage`（3/3）、`provider-cache-identity`（11/11）、`provider-cli-auth-occurrence`（12/12）。

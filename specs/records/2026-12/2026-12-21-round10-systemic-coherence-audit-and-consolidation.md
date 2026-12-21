# OpenCorvus 第十轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 52–59）

> 基准提交：`921d85440`（第九轮全部 6 波 `Waves 46–51` 已验证并推送至 `origin/main`；审计期间并行文档巡检提交 `a71d750ef` 推进了分支 `HEAD`，未改动审计代码路径）
> 审计日期：2026-12-21
> 执行策略：主架构师统一裁决 + 四路只读 Astra 并行深审（`Slices AG / AH / AI / AJ`）+ 严格文件域互斥的 8 波次（`Waves 52–59`）实现 + 沙箱外独立编译/单测/拓扑/死代码/Rust Cargo 复验 + Node.js 有头可见浏览器双语多主题视觉验收 + 逐波次隔离索引原子提交与完整 `.husky/pre-push` 推送

---

## 1. Recall（原始要求、硬约束、已读资料、全仓搜索与活跃并行边界）

### 1.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 1.2 硬约束与不可退化不变量

1. **零循环依赖与零死代码不变量（每波强制复验）**：
   - `packages/opencorvus` 全量 1,843 生产模块组合图（静态 + 字面量动态导入）：**静态循环 0、动态循环 0、组合强连通分量（Strongly Connected Component，SCC）循环 0、服务端循环 0、11/11 冷启动入口干净导入**；本轮 Wave 58 须在 `packages/opencorvus/script/check/module-topology.ts` 中把**零组合循环 SCC**升级为硬失败门槛，永久防回归。
   - `packages/overlay` 全量生产模块图：**静态/动态/组合循环 0、Overlay 自有严格未使用绑定 0、Knip 生产未引用文件 0**，且 `check:i18n`、`check:css-tokens`（285 全局令牌无环）、`check:renderer-surface` 全部通过。
   - 全仓 9 个工作区包：`bun run check:dead-code`（Knip 6.57.0）保持 **0 发现**；`bun run check:package-topology` 保持 **0 跨包循环**。
2. **禁止项（严格遵守 [AGENTS.md](file:///d:/myhexin-local/opencorvus/AGENTS.md)）**：
   - 禁止后备路径（fallback）、旧协议兼容层、双读写、影子状态、平行配置、合成/隐藏消息与流程门（gate）。
   - 禁止非流式大语言模型（Large Language Model，LLM）调用（实时基线已核实 `opencorvus` / `channel-runtime` / `plugin` 中 `generateText` / `generateObject` 均为 **0**）。
   - 禁止新增、修改或运行任何用户界面（User Interface，UI）自动化测试（无源码文案断言、无文档对象模型（Document Object Model，DOM）/组件渲染测试、无快照、无 Playwright 自动化测试套件、无像素基线）；所有 UI / 样式表（Cascading Style Sheets，CSS）/ 官网改动必须通过 Node.js 启动可见有头 Chromium（`headless: false`）真实交互截图并经人工视觉复核确认。
   - 禁止新增以“不发生/不存在/不调用”为核心断言的负向测试；所有非 UI 测试必须是聚焦的正向行为或显式错误契约测试。
   - 禁止使用 `git reset`、`git clean`、`git rebase`、`git push --force`、`--no-verify`，禁止删除 `.git/index.lock` 或杀死用户进程；所有提交统一通过独立临时 `GIT_INDEX_FILE` + `read-tree` + 精确路径 `add -f` + `STAGED == EXPECTED` 校验 + `write-tree` + `commit-tree` + `update-ref` 完成。
   - 保持现有数据库版本化迁移与用户设置数据保留迁移完整，不得破坏 OCV2（OpenCorvus Storage v2）v24 及设置向后数据保留语义。
3. **活跃并行任务与受保护文件排除边界（严禁触碰或暂存）**：
   - 在审计与实测 `git diff --stat --diff-filter=M HEAD` 后确认当前工作区存在 **21 个正在由并行任务修改的已跟踪文件**，以及受保护清单/视频/基准目录，**本轮全部波次严禁修改、覆盖或暂存以下任意路径**：
     - 并行调度/协议/压实/构建文件（9 项）：`packages/opencorvus/src/bun/index.ts`、`packages/opencorvus/src/engine/{control-lease,describe,task-root-fact-store}.ts`、`packages/opencorvus/src/protocol/{delivery,delivery-projection}.ts`、`packages/opencorvus/src/session/compaction.ts`、`packages/opencorvus/test/scheduler-task-root-message-schema.test.ts`、`packages/web/src/content/expert-squad-distribution.generated.ts`
     - 并行自进化（Recursive Self-Improvement，RSI）任务文件（12 项）：`packages/opencorvus/src/rsi/{evaluator,evolution-engine,generalization,publication-authority,quality-diversity,reflective-lessons,runtime-curator,skill-crystallizer,trace-projection}.ts`、`packages/opencorvus/src/session/system.ts`、`packages/overlay/src/components/settings/rsi-control.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`
     - 受保护根清单与目录：`package.json`、`Cargo.toml`、`Cargo.lock`、`packages/overlay/src-tauri/tauri.conf.json`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`。
   - 特别裁决：由于 `en-US.json` 与 `zh-CN.json` 处于并行 RSI 任务修改状态，`R10AI-P2-04`（任务状态头与原生菜单文档标题本地化）统一复用 `HEAD` 已有规范国际化键，**不修改两份语言 JSON 文件**，避免跨任务冲突。

### 1.3 四路只读 Astra 审计汇总与主架构师源码复核结果

四份完整只读审计报告均已落盘在对话临时目录并由主架构师通读，且全部 **4 项 P0 缺陷**及核心 P1 缺陷已逐行在仓库实时源码中复核确认：

| 切片 | 审计域 | P0 | P1 | P2 | 合计 | 结构拆分与类型清理蓝图 |
|---|---|---:|---:|---:|---:|---|
| **Slice AG** | 核心执行运行时、锁序/死锁/取消/恢复、进程监督、权限、总线、Wave 49 组合根及剩余 11 个 >1.4K 行后端巨石 | **2** | 8 | 6 | **16** | 11 个编译器验证的 0 静态且 0 组合循环拆分（+26 新模块，119/119 导出保留） |
| **Slice AH** | 模型服务商（Provider）/大语言模型/认证/用量、Copilot、命令行界面（Command-Line Interface，CLI）/智能体客户端协议（Agent Client Protocol，ACP）/GitHub、浏览器网页提取、服务端路由、软件开发工具包（Software Development Kit，SDK）/传输协议/通道 | **0** | 11 | 10 | **21** | 9 个编译器验证的 0 静态且 0 组合循环拆分 + 清除全部 4 处 `@ts-ignore`/`@ts-expect-error` 与 `TS6196` + 显式 `any` 收敛 |
| **Slice AI** | 桌面端渲染层（Overlay）核心架构、显式 `any` 债务、6 个超大 CSS 表面巨石、剩余核心组件与测试卫生 | **1** | 11 | 8 | **20** | 3 个编译器验证 0 循环组件拆分（`App.tsx` / `FileEditorPane.tsx` / `right-dock/views.tsx`，+10 模块）+ 6 个层叠序验证 CSS 拆分（3,225 节点顺序完全一致）+ Top-10 热点 233 个显式 `any` 替换 |
| **Slice AJ** | Rust Tauri 桌面壳、Rust Windows 进程监督器、官网/文档/更新日志单源、脚本/持续集成（Continuous Integration，CI）/架构文档 | **1** | 14 | 10 | **25** | 32/32 Tauri 命令与 4/4 事件完整对齐确认；零组合循环 CI 守卫、OpenAPI `$ref` 文档提取、Nix 打包与 4 份架构文档同步 |
| **总计** | **全仓四维覆盖** | **4** | **44** | **34** | **82** | **23 项 TS/TSX 巨石拆分 + 6 项 CSS 巨石拆分 + 320+ 显式 `any` 与 6 处类型抑制消除** |

#### 四项 P0 缺陷源码逐行复核证据

1. **`R10AG-P0-01`（一次性编排器唤醒自死锁 — 已在源码逐行核实）**：
   - 位置：[agent.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/orchestrator/agent.ts#L701-L749)、[loop.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/loop.ts#L1257-L1268)、[runtime-contract.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/runtime-contract.ts#L610-L735)。
   - 根因：当 `SessionPrompt.loop` 通过同级提示词持有者（peer prompt owner）直接返回 `joined.message`（`loop.ts:1267`）或在首个可执行步骤前因取消返回时，已上膛的 `armed` 唤醒从未被消费；而 `orchestrator/agent.ts:701-703`（以及 `finally` 第 742 行，早于 `await using _release` 的 `dispose()`）无条件等待 `waitForWakeConsumed`，导致唤醒永远等待只有它自身延迟 `dispose()` 才会拒绝的 Promise，形成永久自死锁。
   - 裁决：由 `SessionRuntimeContractStore` 统一持有穷尽式唤醒终态处置（peer 回放、本地回放、已执行唤醒、消费前取消、准入失败均显式结算），编排器不得等待自身延迟释放。
2. **`R10AG-P0-02`（物理取消屏障被辅助进程结算阻塞 — 已在源码逐行核实）**：
   - 位置：[task-leases.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/shell/process-supervisor/task-leases.ts#L38-L85)、[settlement.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/shell/process-supervisor/settlement.ts#L15-L23)、[registry.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/shell/process-supervisor/registry.ts#L155-L168)。
   - 根因：`withTaskCancellationBarrier` 以 `physicalExitOnly = true` 停止强制进程后，仍依赖写锁获取与 `mandatoryTaskIDs()` 清空；但读租约释放（`task-leases.ts:39`）与注册表注销（`registry.ts:155`）均等待 `waitForOwnedPhysicalSettlement`，而该函数在第 22 行 `await Promise.allSettled([handle.settled])` 阻塞于输出/清理等完整辅助结算，与 [server-runtime-readiness.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/server-runtime-readiness.md#L115-L120) 的物理退出屏障契约直接冲突。
   - 裁决：将强制变更所有权释放（读租约与强制任务归属索引）精确绑定到物理退出证明，将完整辅助输出/清理结算保留给检查点与关闭屏障，并同步统一 `R10AJ-P1-05` 跨原生/宿主/任务的单一绝对结算截止时间。
3. **`R10AI-P0-01`（后台回放提前广播未消费高水位游标 — 已在源码逐行核实）**：
   - 位置：[conversation.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/conversation.ts#L690-L748)、[conversation.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/conversation.ts#L840-L845)。
   - 根因：当任务事件分页超过单页 500 条（如第 1 页至 500，总最新序号 504）时，`conversation.ts:692` 与 `742` 在后台续页 `continueConversationReplay` 完成前即写入/返回 `Math.max(lastSequence, replay.latestSequence)`（504）；一旦续页失败或发生同任务重连恢复，流订阅直接从 504 开始，导致 501–504 持久化事件在当前渲染器生命周期内被永久跳过。
   - 裁决：统一会话摄取与流准入契约，仅在对应分页真实提交后推进已消费游标；移除早返高水位分支，使首屏水合与尾合并共享同一有序完整分页提交语义。
4. **`R10AJ-P0-01`（托管后端失去原生进程权威后客户端仍上报在线 — 已在源码逐行核实）**：
   - 位置：[lifecycle.rs](file:///d:/myhexin-local/opencorvus/packages/overlay/src-tauri/src/lifecycle.rs#L199-L242)、[stop.rs](file:///d:/myhexin-local/opencorvus/packages/overlay/src-tauri/src/supervisor/stop.rs#L67-L81)、[observation.rs](file:///d:/myhexin-local/opencorvus/packages/overlay/src-tauri/src/supervisor/observation.rs#L171-L206)、[connection.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/connection.ts#L120-L156)、[connection.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/src/services/connection.ts#L292-L341)。
   - 根因：Rust 将“最近一次启动/重启尝试结果”与“当前仍获准运行中的后端实例收据”混存在同一个 `receipt` 槽位中（替换遭拒时原进程 A 仍存活，但失败收据覆盖了就绪收据）；同时前端 `connection.ts:297` 在 `syncLocalServerUrl()` 返回 `null` 后未阻断探测，继续对旧端口探测 `global/health` 并错误发布 `online`。
   - 裁决：Rust 分离“当前已准入运行实例权威状态”与“单次重启/启动操作结果”；前端在托管模式下仅当获得原生确认的当前权威实例身份后才允许放行托管健康检查并发布 `online`，并同步修复 `R10AJ-P1-01`（同端点保存凭证保留 `autoServer` 归属）与 `R10AJ-P1-02`（文档绑定启动尝试代次）。

---

## 2. 主架构师关键裁决

1. **授权预置通用工具直接暴露（`R10AG-P1-08`）**：依据 [AGENTS.md](file:///d:/myhexin-local/opencorvus/AGENTS.md) 第二节，当前角色已授权的预置通用工具不得再以提示词白名单或延迟发现步骤隐藏。移除 `packages/opencorvus/src/capability/routine-tools.ts:82-92` 按模型适配器隐藏 `edit` 或 `apply_patch` 之一的过滤逻辑，直接暴露两者，并同步更新 [capability-search-runtime.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/capability-search-runtime.md) 保持单一事实来源。
2. **明确不删除无使用方确认的官网大体积旧媒体文件**：Slice AJ 识别出 `packages/web/public/media/opencorvus-mission-v5r-*.mp4`（约 41.4 MiB）、对应封面及 `case-meridian-ic-perf.png`、`captured.json` 为淘汰候选，但未获外部直链/归档确认前不擅自删除，列为显式确认项交付说明。
3. **跨平台验证诚实标注原则**：本机为 Windows 环境，Windows 进程监督器 Rust 测试、Tauri Rust 测试与桌面/官网有头 Chromium 验收全部实测执行；Linux/macOS 原生 POSIX 进程树（`R10AJ-P1-07`）与隔离 Linux Nix 构建（`R10AJ-P1-14`）按架构契约完成代码收口与静态校验，并在交付说明中如实标注未在 Linux/macOS 宿主机实跑。
4. **CSS 巨石拆分与行为改动分离清晰、零层叠退化**：Wave 56 先完成 `card.css` 失效状态选择器修复（`R10AI-P1-10`）、暗/亮双主题危险按钮与次级文字对比度令牌修复（`R10AI-P1-11`，确保 `>= 4.5:1`）、13 处字面量 `z-index`/字重/重复声明收口（`R10AI-P2-07..08`），再按已验证的层叠顺序将 6 个超大表面 CSS 巨石（`settings` / `messages` / `conversation` / `inspector` / `workspace` / `card`）拆分为有序语义子样式表，确保 `index.html` 直接引用顺序与解析节点序列 100% 等价，且 Vite 生产构建与 `check:css-tokens` 全部通过。

---

## 3. 分波次实施计划（Waves 52–59，严格文件域互斥）

| 波次 | 并行分组 | 覆盖发现与拆分 | 独占文件范围 | 独立验收门禁 |
|---|---|---|---|---|
| **Wave 52** | 并行组 1A | `R10AG-P0-01/02`、`R10AG-P1-01..08`、`R10AG-P2-01..06` + `R10AJ-P1-03..08`（Windows/TS 进程监督器协议、转移事务、统一截止时间、流式启动帧、辅助发现单源） | `packages/opencorvus/src/{orchestrator,session,runtime,permission,shell,bus,capability,util,snapshot,mission,task-api,application}/**`、`packages/opencorvus/native/process-supervisor/src/**`、`packages/util/src/process*`、`specs/current/architecture/capability-search-runtime.md` | `cargo check/test` 进程监督器 + 重编 debug `.exe`；`opencorvus` & `util` typecheck；`check:module-topology --working-tree`（0/0/0）；`check:control-lease-owners`；`check:dead-code`；后端核心与监督器专项单测 |
| **Wave 55** | 并行组 1B | `R10AI-P0-01`、`R10AI-P1-01..09`、`R10AI-P2-01..06`（Overlay 回放游标、任务列表生命周期/防饥饿/严解码、遥测后置准入、工具完成去重、工具详情强类型、RSI 单测修复、输入法组合键保护、命令菜单释放、Top-10 `any` 热点 + `card-tree.ts` 强类型化） | `packages/overlay/src/{services,store,utils,components/{CardParts,FilePart,TaskStatusHeader,ui/SearchField}}/**`、`packages/overlay/src/native-menu.{html,tsx}`、`packages/overlay/test/**`（严禁碰 `connection*`、`index.html`、`rsi-control.ts`、`i18n/*.json`） | `overlay` typecheck + 0 严格未使用绑定 + 0 循环图；`check:i18n`；`check:renderer-surface`；Knip Overlay 0 未使用文件；`bun test --conditions=browser` 专项单测（含 `rsi-presentation.test.ts`） |
| **Wave 53** | 并行组 2A | `R10AH-P1-01..11`、`R10AH-P2-01..10` + 9 项 0 组合循环拆分 + 清除 4 处 `@ts-ignore`/`@ts-expect-error` 与 `TS6196` + `R10AJ-P1-12`（`render-api-md.ts` `$ref` 解析）与 SDK/OpenAPI/双语 `api.mdx` 同步 | `packages/opencorvus/src/{provider,llm,acp,cli,browser,server/routes/{orchestrator,expert-squad},project/implicit-project}/**`、`packages/{transport-protocol,sdk/js,channel-config,channel-runtime}/**`、`packages/opencorvus/script/docs/render-api-md.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx` | 多包 typecheck（`transport-protocol`/`sdk/js`/`channel-config`/`channel-runtime`/`opencorvus`/`overlay`）；`api:routes-check`；`docs:check`；`check:package-topology`；`check:ai-runtime`；`check:sdk-imports`；`check:module-topology --working-tree`（0/0/0）；`check:dead-code`（0）；跨包非 UI 单测 |
| **Wave 56** | 并行组 2B | `R10AI-P1-10/11`、`R10AI-P2-07/08` + 3 项编译器验证 0 循环组件拆分（`App.tsx` / `FileEditorPane.tsx` / `right-dock/views.tsx` -> +10 模块）+ 6 项层叠序验证 CSS 巨石拆分（`settings`/`messages`/`conversation`/`inspector`/`workspace`/`card`） | `packages/overlay/src/components/{App*,FileEditorPane*,right-dock/**}`、`packages/overlay/src/styles/**`、`packages/overlay/src/index.html`（仅 CSS `<link>` 区块）、`packages/overlay/script/check-css-token-usage.ts` | `overlay` typecheck + 0 严格未使用绑定 + 0 循环图；`check:css-tokens`；`check:renderer-surface`；`check:i18n`；Knip Overlay 0 未使用文件；Vite 生产构建成功 |
| **Wave 54** | 并行组 3A | Slice AG 剩余 11 项 >1.4K 行后端巨石 0 组合循环拆分（`session/{index,processor,loop,message}.ts`、`project/instance.ts`、`engine/{task-root-ingress-delivery,persist,git,agent-coordination}.ts`、`bus/index.ts`、`orchestrator/agent.ts` -> +26 模块，119/119 导出保留） | 仅上述 11 个模块及其新建同级子模块（与活跃并行边界 0 交集） | `opencorvus` typecheck；`check:module-topology --working-tree`（0/0/0 + 11/11 冷启动）；`check:dead-code`（0）；相关后端核心测试 |
| **Wave 57** | 并行组 3B | `R10AJ-P0-01`、`R10AJ-P1-01/02`、`R10AJ-P2-01..06`（Tauri 托管后端权威实例收据分离、前端强校验托管身份、凭证保存保留托管模式、启动尝试代次绑定、规范 Locale 校验、阻塞操作迁入阻塞工作池、结构化错误与毒锁治理、根退出与子树清理分离） | `packages/overlay/src-tauri/src/**`、`packages/overlay/src/services/{connection,connection-settings}.ts`、`packages/overlay/src/index.html`（仅启动脚本区块）、`packages/transport-protocol/src/native/settings.ts` | `cargo check/test --locked --offline`（含 `--no-default-features`）on `src-tauri`；`overlay` & `transport-protocol` typecheck；`connection`/`connection-settings` 专项非 UI 单测 |
| **Wave 58** | 收口集成 | `R10AJ-P1-09/10/11/13/14`、`R10AJ-P2-07..10`（`module-topology.ts` 升级零组合循环 SCC 硬失败、CI 接入全套拓扑/死代码/路由/租约/Overlay/Windows 监督器检查、`ci-scope.ts` 将 `CHANGELOG.md` 判为 `code`、共享发布平台描述符、官网英文 `mission-task.mdx` 修复/双语元数据与架构文档对齐、`[...slug].md.ts` 规范导出、4 份 `specs/current/architecture/**` 更新、`nix/opencorvus.nix` 对齐） | `packages/opencorvus/script/check/module-topology.ts`、`.github/workflows/test.yml`、`script/**`（不含 `script/video/**`）、`packages/web/src/**`（不含生成分发表）、`specs/current/architecture/**`、`nix/opencorvus.nix` | `bun test script/github-actions-workflow-contract.test.ts`；`check:module-topology --working-tree`（含零组合循环硬校验）；`check:architecture-index`；`docs:check`；`packages/web` Astro 构建；`check:dead-code`（0） |
| **Wave 59** | 终验交付 | 真实开发模式 Overlay 有头可见双语多主题视觉验收（`en-US` 亮/暗 + `zh-CN` 亮/暗，覆盖 V1–V8）+ 官网双语有头可见验收 + 全轮 `ls-tree` 法证审计 + 远端合并与完整 `.husky/pre-push` 推送 | 验收截图落盘于对话产物目录；如发现视觉缺陷则即刻修复并复截 | 所有截图经 `read_file` 人工视觉复核通过（0 控制台/页面/API 错误）；`REVERTED_IN_HEAD=0`；`FORBIDDEN_HITS=0`；完整 `.husky/pre-push` 通过并成功推送 `origin/main` |

---

## 4. 执行状态追踪

- [x] Round 10 四切片只读深度审计（`Slices AG / AH / AI / AJ`）完成并由主架构师逐行复核全部 4 项 P0 缺陷
- [x] Round 10 主治理方案落盘并更新 `specs/README.md` 与 `specs/records/2026-12/README.md`（提交 `1255dcdfd`）
- [x] Wave 55（Slice AI Overlay 核心运行修复、Top-10 热点 330 个显式 `any` 归零与 RSI 单测修复，58 文件）独立复验并通过原子提交（`1255dcdfd`）
- [x] Wave 52（Slice AG 核心运行时 16 项修复 + Slice AJ 进程监督器 6 项修复 + `cancel()`/`retire()` 竞态互锁，76 文件）独立复验并通过原子提交（`2d1cbb508`）
- [x] Wave 56（Slice AI Overlay 3 项零循环组件拆分 + 双主题 WCAG 对比度/卡片状态修复 + 6 项 CSS 巨石 55 文件层叠拆分，95 文件）独立复验并通过原子提交（`f2807ca84`）
- [x] Wave 57（Slice AJ Rust Tauri 桌面壳与托管后端权威修复，29 文件，双特性 `cargo test` 各 107/107 通过）独立复验并通过原子提交（`3f514f495`）
- [x] Wave 53（Slice AH 服务商/Copilot/SDK/传输/通道/CLI/ACP/路由 21 项修复 + 9 项零循环拆分 + 清除全部 4 处类型抑制与 `TS6196` + OpenAPI `$ref` 文档同步，124 文件）独立复验并通过原子提交（`f24a97ea0`）
- [x] Wave 54（Slice AG 剩余 11 项 >1.4K 行后端巨石零组合循环拆分 -> 新增 26 子模块 + `knip.config.js` 动态 Worker 入口登记，40 文件）独立复验并通过原子提交（`edeaf323b`）
- [x] Wave 58（Slice AJ 零组合循环 CI 回归硬门禁、CI/发布契约整合、官网双语与 4 份架构文档同步、Nix 对齐，39 文件）独立复验并通过原子提交（`038763bf7`）
- [x] Wave 59（Overlay `en-US`/`zh-CN` × 亮/暗四组合 + 双语官网共 13 张真实可见有头 Chromium 截图人工视觉复核通过，Overlay 控制台/页面/API 错误全 0；全轮 `ls-tree` 法证审计、远端合并与完整 `.husky/pre-push` 推送）

## 接续核对 0.3.5 三平台服务端检查

### Recall

用户要求「把远端的4个发布提交安全合并回本地main，确认索引和工作区没有再次出现不同步的问题，不要影响正在进行的并行任务。再跟进三个平台的CI结果，有问题彻底修复。」已授权隔离副本内最多三名子代理，当前子任务仅负责服务商、配置、渠道和公共接口，未再委托。主代理负责索引、推送及工作流。检查限真实产品代码与隔离输入，不访问真实凭据、账号和用户进程，不发起收费请求，不运行界面自动化。

已读仓库规则、当前配置、服务商、扩展、运行时就绪与控制面架构，本文件的第 53、54 波及旧翻修记录。检索服务商凭据代次的更新入口、状态投影、前置初始化、配置诊断与验证响应、Agent Client Protocol（ACP，智能体客户端协议）事件重连和权限回读、渠道管理、适配器启停、轮询失败、项目隔离与清理入口。参照历史运行 156651728385、156651729745、156590426857、156590426602，旧运行有取消，必须以本版实测复核。后端按文件使用既有隔离执行器，验证实际写入、只读观察、回执、失败字段、关闭与项目归属。涉及用户数据格式、数据库迁移、模型或界面变化均不在计划范围。

### 证据与方案

- 在本版重现首次直接写入配置和授权测试文件因父目录缺失失败。生产入口已有 Global.bootstrap，测试只初始化部分目录。主代理在共享测试入口统一修正，这里复验缺失目录和直接临时目录的用例，不新增并行初始化路径。
- Auth.updateApiMetadata 的公开合同要求已观察的代次，插件也传代次。旧检查传整个对象导致首次提交即冲突。分别断言同代更新、过期代次冲突和当前替换结果。配置错误序列化保留真实错误的堆栈及普通对象数据，旧检查把普通对象当第二个异常。自动化参数校验按统一摘要与具体 issue 分层返回，检查两层的精确数据。
- ACP 重连先在订阅创建时恢复会话，再于 server.connected 回读权限。旧测试拦截通用事件处理并用固定休眠观察，无法覆盖连接时的权限重建。改用实际会话管理器和权限读取，观察普通事件和订阅关闭结果。事件身份、投递与权限决策不变。
- 渠道运行时以每代真实启用与失败的适配器生成健康回执。Signal 的轮询错误保留状态码，旧检查依赖原文。Matrix 测试请求共用一份不响应中止的挂起结果，断言失败时释放永远等不到请求终态。采用受控本地服务配合实际网络流，核对启用、失败、禁用及项目清理。核对同代独占、项目切换、并行多渠道启动、重试、重启、服务订阅及会话和任务消息路径，区分启动、轮询和消息处理阶段，保留产品错误契约。

- 进一步核对 channel-catalog-read 已有本地 Matrix 服务实例和 ChannelRuntime.open 的异步订阅。提取现有服务供两处真实网络验证共用，Signal 分支只响应隔离实例的协议路径。启停、重启、多项目范围与实际回执分开复验。round9-mcp-pty-status-quicknote 的两条失败均发生在绑定临时目录的第一步，尚未进入回调；先复验统一初始化后的功能，不修改回调协议。

- 合并后首次复验的 20 组服务商连接、配置注册、配置诊断及 ACP 用例通过。刷新崩溃恢复的首个独立进程在生成就绪标记前超时，另两组在 3 至 4 秒完成。原助手进程从启动到业务边界共用 200 次 25 毫秒文件轮询，吞掉所有读文件异常，父进程不能区分模块冷加载、进程提前退出和真正的交换停滞。搜三处调用、唯一 worker、授权和刷新两类生产控制流、持久化代次、恢复及同库 provider-activity 的进程通信。使用同款进程间通信（IPC），分开加载完成和业务边界，并将提前退出作为明确失败。保留每项 30 秒总预算和 5 秒业务等待，验证三条路径的真实持久记录与恢复结果。只传控制信号和测试轮次，不传凭据。

### Mission 进程恢复核实

- 主代理追加检查 native-mission-transport-permission-process-worker.ts 及其唯一调用 native-mission-transport-base.test.ts。已核对服务商架构、任务控制面、权限恢复器、执行闭包、任务消息投递、Session 消息、mission-opened 及同类受控进程。检索 Provider.getModel 定义与全部直接写入、装载入口和跨进程隔离惯例。现有模块命名空间通过 provider-public 暴露只读导出，旧测试子进程试图替换方法。先在原文件的单个审批恢复入口重现，排除其他阻塞后再绑定项目已配置的受控模型，核实同一项目和会话在重启时解析相同的标识。另一个 stage 夹具由同组的进程子任务处理。
- 正常许可与恢复均通过持久消息与权限决定恢复调用，已完成的工具读取记录，进程退出后以原请求代次与恢复唤醒作准。检验相同、变更、移除、结构化输出与运行时权限漂移五种路径，保留恢复完成、旧工具结算和持久失效原因断言。此处仅核实隔离的使命测试进程，不改生产调度、模型配置或权限逻辑。

- 首项真实子进程在准备阶段抛 Session BusyError。message-mutations 的 processorWrites 在创建 SessionProcessor 时快照 generation，原检查使用新的 AbortSignal 创建处理器后才启动真正的提示轮次。该代次没有写入权限。对照 Message 持久化、任务和使命恢复入口、独立的许可与工具恢复进程。先启动并绑定真实轮次，再把同一信号交给处理器和动作，复核推进到下一阶段。其他文件同类问题已通知负责运行时的同组成员。

- 首次修复后 prepare 正常，resume-same 实际在原第 252 行 Provider.getModel 赋值报只读属性错误。openMissionThroughRealWake 已登记当前项目的受控本地模型。直接从 Config.get 的已选引用经 Provider.parseModel 和 Provider.getModel 解析，并持久化同一标识。删除冗余手工模型与只读方法赋值，保留原有流式回复控制、代次约束与完整结果检查。

### 自进化服务及文件接口补充复验

- 主代理追加历史作业 156316157757、156316157979 与 156316158098。确认第九轮 2484fe76f 已将自进化对话迁移的期望目标跟随登记表、提案的本地流式请求改为按实际输入检查，回放权限用例迁至 evaluation-plan 并提供 ProjectReplayContext。检索当前自进化架构、迁移、回放控制、子进程与配置调用。以本地隔离服务复验对话、专家团、网关和回放四组，以及迁移后的持有者用例。仅实际失败时调整，排除外部账号、网络模型和真实项目。
- Windows 上匿名项目提升错误用例在文件移动时得到参数校验错误。文件操作公开契约中，文件移动继承删除请求的源身份与类型，创建和复制不要求这两项。已查路由、公开 schema、文件服务的身份检查、现有 file-error-contracts 以及八轮记录。先复现，然后从同目录实际 /file/stat 响应读取待移动对象身份，验证非法宿主名时的原始错误、原文件内容和项目身份。无生产路径、共享存储或迁移变化。

- 同一份重连检查文件尚有以等待 10 毫秒后布尔值和退订后空数组判定为主的旧检查。核实 Lock.reserveWrite 与 GlobalBus.on、off 和 emit 的同步入队、异步完成及退订约定。以实际的最后读者、排队写者和下一读者顺序，以及换代订阅者收到的精确序号，覆盖相同生命周期。继续使用原始锁和事件总线。

### 隔离验证结果

- Windows 下 /file/stat 返回的身份是字符串。Bun 1.4.3 上最小复现表明，将 expect.any(String) 直接放进 toMatchObject 的对象中会把被检查字段换成匹配器对象。改为分别验证返回对象及身份字符串，移动请求使用真实身份，匿名项目的文件和提升冲突 6 项通过。
- 共享初始化和进程写入错误处理修正后，在隔离仓库以 bun run --cwd packages/opencorvus test 逐文件复验。服务商流错误、连接和授权共 85 项，配置读写、注册、诊断和跨接口校验 54 项，渠道回执、列表与恢复 23 项，公共接口第九、十轮和扩展配置恢复 15 项，使命权限及传输 15 项，项目提升 6 项，自进化服务和回放 22 项，共 20 个文件去重后 220 项通过。其中 evaluation-plan 只选迁入的隔离回放用例，其余 19 个文件完整执行。
- 这些结果覆盖受控的本地协议、实际单进程及跨进程业务路径。外部服务、真实凭据、界面验收和远端各平台发布流水线均不在本组本地验证范围内。主代理统一复核提交与远端结果。

## 后续核实 73bb176a8 的模型与会话路径

### Recall

用户要求不影响并行任务，持续跟进三平台持续集成结果并彻底解决问题。前述授权与本地隔离范围不变。主代理补充 agent/model-resolution、provider-tool-structural-union、server/permission-denial-continuation 三个非界面文件。已复读上一节与当前仓库规则，查作业 156755528965、156755529116、156755529270 在本地 Windows 重现。核对模型选择、会话归属、配置读写、记忆历史、真实许可、会话重放和受控流服务的实现及调用、相应架构、370cd416e 的读取拆分和 bae427f57 的工具声明调整。

### 调查与实施计划

- 旧用例监视经二次导出的 Config.get，第二次读取有时仍为原配置。Session.get 和 getInProject 的观测值均为空，当前读取由 SessionOwnership.getRoot 一次读取整个祖先链。检索 Session、Task、Mission 的根选择，明确目标和上下文选择、项目归属、继承层和更新后读取。改在实际项目读取返回和真实根读取的边界验证一次选取的根、目录、层及提供商型号，在已读项目配置和消费之间写入新配置，验证下一次选择和落库消息。保留指令与终端的实际隔离首尾验证，不修改生产选择优先级。
- 严格历史操作的字符串断言沿用旧全文片段，生成后的模型声明实际为当前工具的精简说明。按项目会话过滤和精确消息的当前完整声明检查各自 action 分支、必填条件、允许的空值及原本的四组实际接口输入与归一化结果。核对当前架构中的 project-memory、工具定义、严格转换及真实验证器，不改工具协议。
- 授权拒绝后已持久化回复的标识和重放一致，但服务端计入三个主请求，期望两个。已查公共执行的既有输入分支、回复检查、Session 唤醒、执行循环和受控服务的请求分类。先在隔离输入下仅记录请求的结构、类别与身份对应关系，区分第三次为主执行还是后台协助，不记录用户数据或凭据。核对请求入站、审批、拒绝和中止、存储状态、重启与再入、跨项目并发、主会话和任务归属。若确认分类有误则修复判别源，若真实重放重复则调查持久输入和执行所有权。保留重放的回复标识与两次请求、下一轮的三次请求及完整许可账本要求。并发用例在本机初次还出现超时，需单独复核。
- 先用三个完整文件复验实际路径，必要时增加聚焦的协议验证。排除真实外部账号、模型与用户数据。业务超时、公开权限、迁移、界面及发布版本均不在本组变更范围。

- 截取受控服务的请求类别与角色序列，重放前和重放后均有一次记忆整理、两次带工具的对话和一次不带工具的交付审核。最后一条系统声明对应 session/habit-guard.ts，使用 memory 助手、主模型、预组装系统声明及工具台账，调用时机在原回复提交前。已核对 project-memory 的交付审核、Session/Task/Mission 顶层与子会话的完成路径、活跃模型和指定审核模型、重放排除、重复重审与放弃语义、受控服务及同类调用。已有模型请求身份标头仅给特定服务商，本地兼容服务商使用预组装的完整系统声明作为同一身份来源，与既有记忆助手采用相同判定。复用原审核常量，受控服务按真实协议流式响应。显式创建隔离工作空间的习惯文档，核对审核收到的习惯、审批失败的工具台账和目标回复。保留指定审核模型的原有重审试验及代理限制，不修改决策、状态、模型或权限。

- 初次并发用例在 60 秒总时限后才出现项目回复查询为空的异步报错。此时已经开始清理，不能据此认定已提交的回复缺失。分析四条公共入口的生命周期，均按许可发布和完成同步，未使用受控助手的回复暂挂功能。原脚本用 5 毫秒定时器不断遍历所有项目与已完成的请求、重复释放响应。改用已有受控服务 autoRelease 的逐请求响应，继续等待响应与真实主会话结束，保留所有输入身份、审批、工具状态、回复和持久化断言。未证明该定时器是最初超时的唯一原因，不以扩大时限处理。

### 后续验证结果

Windows 隔离环境按 bun run --cwd packages/opencorvus test 执行四个完整文件。agent/model-resolution 的 8 项与 provider-tool-structural-union 的 14 项各通过两次，server/permission-denial-continuation 的 4 项通过三次，session/habit-guard 的 7 项通过一次。共 33 个不同用例，保留真实审批、中止、重新交付和多项目结果。多项目用例最近三次在原 60 秒时限内完成，分别约 6.5、9.8 和 7.6 秒。此次生产变更仅导出同一审核常量供受控协议复用，审核规则和流式请求内容保持原样。远端是否通过仍需以对应构建实测为准。

## 后续核实 b7af56b76 的使命恢复交接

### Recall

用户要求跟进三平台持续集成，修复问题并保留并行任务的独立工作。主代理追加 Windows 156813902955 的 mission-process-recovery-driver 单项。复读前述记录和最新仓库规范，在已授权隔离副本 8af808ad5 执行，和待查版本的差异是独立的工作树发布文件锁调整。只用临时数据库和本机受控流，不接入外部模型或真实账号。查阅 03-control、task-control-plane 中物理进程所有权和持续恢复契约、既有 9 月受控服务及 10 月和 12 月恢复记录，检索全部恢复、控制租约、唤醒、会话所有权、物理进程观测、子进程和调用方。无再次委托。

### 调查与实施计划

- 失败段显示加载完成后约 1.30 秒项目初始化结束，未给出准入回执。父进程等待第二次供应商请求 45 秒后中止子进程，整项 53.09 秒失败。另两作业 156813902975、156813903021 完整文件通过，分别 91.83 与 84.30 秒。原单项在本地 Windows 36.06 秒通过，仅凭远端最后日志无法确定停在哪个分支。
- 已横查服务启动、客户端协议启动、任务控制驱动、使命打开和关闭、持久化唤醒及 Session 收件箱、执行拥有者、同一轮接管和重启、持久控制租约、正常完成与显式中止。任务与使命均以确切物理身份判死为接管前提，进程号可重用，存活或未知须保留，生产驱动按心跳重扫。单次使命恢复命令可能返回 live、owned、not_needed、closure_settled 或 woken。原用例只等供应商计数和子进程退出，未核实当时的会话实际输入、未完成助手及物理持有者；工作进程遇到无需唤醒的返回也会等父进程的退出指令，父进程却继续等不会发生的第二次请求。故原错误无法区分提前结算和真实等待。
- 提取当前文件内反复执行的真实流式中断流程。基于原会话输入、持久化持有者和实际物理观测，验证唯一未完成助手与对应进程，完全收集自有进程终止及输出，确认运行时确实判死后再启动一次性接管。任何未进入唤醒的回执应明确报告并终止用例等待。保留对审批后的确切回复及接管轮次、前一持有者、写前记录、超时和上层取消的完整验证。保留 15 秒准入、45 秒等待和每项原总预算，不对未知活性强制接管，不调整产品调度、权限、数据结构或发布行为。分别执行原单项、同一文件和相关持久化路径，终态需由真实数据库和流式响应证明。

- 再查判定终止的三处等待和各处回收。子进程由信号结束时 exitCode 可能为空，不能据此再次结束进程或报告为仍在运行。统一查询退出码和信号，在错误信息中区分这两种终态。补充真实同伴测试，验证原持有者仍存活时一次性恢复返回精确 live 身份，持续驱动随后仍能接管同一使命。

### 使命恢复验证

- 对照相同版本原始单项，Linux 作业 156813902975 用时 21.29 秒，macOS 作业 156813903021 用时 20.61 秒，均通过。Windows 失败日志缺少当次恢复返回状态与持久化快照，无法唯一判定远端当时的分支。
- Windows 隔离执行 bun run --cwd packages/opencorvus test ./test/mission-process-recovery-driver.test.ts ./test/mission-process-recovery.test.ts，10 项跨进程与 5 项持久化用例均通过。统一信号终态后复验原失败项、真实存活同伴和退出诊断，3 项全部通过。原失败项修改后三次用时 34.48 秒、26.93 秒、31.72 秒。核对原持有者的确切代次、转入恢复的真实数据库记录和晚于准入期限的完成时间。仅修改隔离验证与其辅助进程，远端结果仍须由后续工作流确认。

## Windows 156894956725 的服务商协议取消

### Recall

用户要求在隔离副本持续跟进三个平台的持续集成，不影响并行任务。主代理追加 Windows 第三组 wave53-provider-sdk-channel-acp，当前隔离提交 04271d915。复读前述方案及第 53 波记录，核对原始作业通过序列、服务商操作、项目和全局路由、连接检查、模型刷新、Copilot 两种流、客户端协议输入、事件流释放及本机 HTTP（Hypertext Transfer Protocol，超文本传输协议）测试惯例。只验证正常功能、资源归属、关闭与取消，无外部账号或付费请求，不进行异常利用、报告上传、运行时替换或界面自动化。

### 调查与实施计划

- Windows 前四项均已消费完整流，第四项通过后该测试进程以 3 退出。156894956445、156894956953 的同一文件分别运行 1.50 与 1.17 秒通过，原文件在本地 Windows 10 项通过，现有证据无法断定运行时异常的内部原因。
- 第五项给出部分模型列表后立即通知调用方取消。原本地服务在响应仍可能写入时强制断开全部连接，随后调用 close 就返回；未等待服务端收到中止或监听器关闭。生产发现操作共享项目与全局 API（Application Programming Interface，应用程序接口），读取响应正文后再次核对调用方信号，连接验证及刷新在已取消时返回原始原因。使用同组检查已有的本机流式服务，验证真实列表路径、已开启但未完成的响应、对端观察到的取消及服务停止，再复验后续协议。保持中止错误身份、业务时限和另九项行为。
- 客户端协议输入结束时关闭信号触发订阅中止，软件开发工具包会取消读取器、等待取消完成并释放锁；当前检查已在正常路径等待连接及代理关闭。核实异常路径的释放与真实流结算。不修改调度、凭据、服务商接口、持久化、依赖版本和公开契约。

### 服务商协议验证

- 发现请求使用既有回环监听服务和真实部分响应。服务器拉取首段之后才中止，等待调用方收到原始错误、服务端请求断开、响应流取消及监听终止，精确核对 GET /models。保留预先中止的连接检查和刷新，代理关闭移至 finally，使断言失败也回收事件订阅。
- Windows 隔离运行器完整执行 wave53-provider-sdk-channel-acp 两次，每次 10 项通过，同步复验 provider-response-observation 的 11 项和 round10-lock-globalbus-sse-acp 的 4 项，合计去重 25 项。真实模型发现的单项和完整文件中的服务端取消均已确认。仅测试和记录变化，保留原运行时版本和生产实现；远端修复效果须以后续作业为准。

# OpenCorvus 第十五轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 82–86）

- **日期**：2026-12-26
- **基线提交**：`e3c2ee32b`（Round 14 全部推送并经 `.husky/pre-push` 验证后）
- **主导模式**：主协调器逐行核验裁决 + 4 路并行只读 Astra（`gpt-6.3-astra`, `xhigh`）全仓深度审计 + 双并行严格文件互斥实施波次（Waves 82–85）+ 终态收敛、可见浏览器双语视觉验收与自动推送（Wave 86）

---

## Recall（原始要求、硬约束、基线与四路审计摘要）

### 1. 用户原始要求
> "继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化"

### 2. 硬约束与不可退让防线
1. **架构与质量底线**：
   - 全仓非测试源码树保持 **0 显式 `any`**、**0 TypeScript 抑制注释**、**0 静态/动态/合并运行时环（0/0/0 SCC）**、**0 包拓扑环**、**0 Knip 生产告警**、**0 非流式大语言模型（LLM，Large Language Model）调用**。
   - 保持单一事实来源；禁止后备路径（fallback）、旧协议兼容层、影子状态或未清理双源。
   - 不改写已交付数据库迁移（OCV2 v1–v29）；严禁修改受保护清单与目录（`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`）。
   - 严禁绕过 `session/llm.ts` 中的 `Provider.getLanguage`/`Provider.getProvider` 边界或剥离调用方 `model.options`/`headers`。
2. **测试与用户界面（UI，User Interface）验收底线**：
   - 严禁新增、修改或运行任何 UI 自动化测试（含源码文案断言、DOM 模拟、组件快照、Playwright test）；对本轮发现的伪造 `window` 全局对象、模拟编辑器视图与负向断言必须清理或重构为显式依赖注入的纯服务契约测试。
   - UI 验收必须启动真实隔离服务，使用 Node.js 以可见窗口（`headless: false`）驱动 Chromium，在深色/浅色与英文/简体中文下人工逐图审阅截图。
3. **Git 与共享工作区安全**：
   - 每次修改前后核对 `git status --short`，精确分波次提交，严禁 `git reset`、`git clean`、`git rebase`、`git push --force` 或 `--no-verify`。

### 3. 基线核查与四路只读 Astra 审计成果

| 来源 | 范围 | 核心实证产出 |
|---|---|---|
| **实时 CI `51899986011`** | `e3c2ee32b` 全平台持续集成（CI，Continuous Integration） | `verify`、`dependency audit` 全绿；`service tests`（全部 309 份 Overlay + 108 protocol + 250 SDK + 198 channel-runtime）仅 1 处失败：[wave56-css-token-policy.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/wave56-css-token-policy.test.ts) 合成调色板缺少 `--info` / `--warn-dim`。 |
| **Slice BA** | 剩余 Top-8 后端超大模块（`processor.ts` 1,991、`instance.ts` 1,890、`task-root-ingress-delivery.ts` 1,410、`loop.ts` 1,096、`computer-use/service.ts` 1,090、`browser/runtime/index.ts` 1,080、`tool/bash.ts` 1,075、`sandbox/index.ts` 1,067） | 探针实证 **5 项 P1**（BA-01 暖准入在进程空闲结算后仍注册租约、BA-02 重试标记跨待机阻断收件箱准入、BA-03 即时 `step-finish` 用量在晚到传输故障时被错误回滚/漂移、BA-04 超时 Bash 仍移交后台、BA-05 重定向未约束鉴权头与 POST 正文）与 **8 项 P2**（BA-06～13）；**全部 8 个千行以上模块联合编译拆分为 13 个子模块后全部降至 `< 1,000` 行**（155/155 公开导出、220/220 签名、0/0/0 环、0 Knip）。 |
| **Slice BB** | 第 9–20 位后端引擎（997–1,065 行）+ 6 个共享工作区包（`channel-config` / `channel-runtime` / `util` / `plugin` / `sdk/js` / `transport-protocol`） | 探针/代码实证 **7 项 P1**（BB-01 Build 失租后仍可写入 `retained` 观测、BB-02 失败的分离派发永久阻塞优雅停机、BB-03 派发准入写事务前采时、BB-04 压缩检查点缺精确 `session_control` 租约围栏、BB-05 Task/Session 清理终态未重校验全量 Build 清理集合、BB-06 `durable-publication` 锁受损后回调内仍判有效、BB-07 Channel 持久准入随响应延迟漂移）与 **16 项 P2**（BB-08～23）、**6 项跨包重复/契约收敛**、**37 处未使用导入**，以及 **5 份零环零 Knip 后端拆分蓝图（BB-S1～S5）**。 |
| **Slice BC** | Overlay 下一梯队 13 个 `800–877` 行 TS/TSX 模块 + 4 份大型 CSS + 7 份伪 `window` 测试 + 全量 312 份测试复扫 | 确认 **1 项条件 P0**（BC-01 归档删除重试绕过原归档确认契约）、**12 项 P1**（BC-02～13 涵盖会话投影/水位/目录校验、Deferred Part 残留、定时自动化请求 ID 复用与账号存储隔离、SideChat 切换代际、QueueDock 畸形响应丢草稿、McpApp 下载超限与清理缺口、侧栏键盘焦点不可达）、**17 项 P2**（BC-14～30 含 `SubagentConversation` 无界移除集、`usage.css` 与 `chat-bubble.css` 对比度不达标、`settings.12-self-evolution.css` 信号蓝未对齐、多处过早翻译缓存）；**8 份 Overlay TS/TSX 拆分（全部 `< 700` 行）+ 2 份 CSS 级联精确分片（`usage.css` 7 片、`settings.12-self-evolution.css` 6 片）**通过编译器/AST 检验；7 份伪 `window` 测试解耦方案与剩余违规/负向断言清点完成。 |
| **Slice BD** | 全量 1,307 份后端测试 TS 编译健康 + 下一批 Top-25 测试 `any` 热点（147 处）+ Rust 原生 crate（`process-supervisor` / `project-index` / 剩余 `src-tauri`）+ 官网（`MarketplacePage` / `EnterpriseArchitectureExplorer` / Registry）+ 8 个运维/发布脚本 | 盘点出后端测试树全量 TS 诊断并完成 **Top-25 文件 147 `any` → 0 与 73 处诊断 → 0 内存原型验证**；发现 **15 项 P1 / 11 项 P2**（BD-01～09 实测凭据刷新/竞态/敏感解析/早写成功证据/可变源码哈希耦合、BD-10 API 文档漏掉 40 个必填查询参数、BD-12 Windows 句柄继承缺 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`、BD-13 `cmd.exe` 8,191 字符限制、BD-14 Tauri 预览选区回调超时丢结果、BD-15 项目索引失效未取消旧扫描、BD-18 自然退出误判强杀、BD-21～26 官网先暴露未校验直链、缺 `Vary: Accept-Language`、过期重验与架构浏览器 SSR/OCV2 v29 同步）；验证 `MarketplacePage` 与 `render-api-md.ts` 拆分。 |

---

## 分波次收敛实施方案（Waves 82–86）

### 并行波次对一：Wave 82 ∥ Wave 83（严格文件互斥）

#### Wave 82 — 后端核心 P1/P2 根因修复（BA-01～13、BB-01～05、BC-01 后端前置条件、BD-15）与 Top-8 超大模块全部无环拆至 `< 1,000` 行
- **独占写范围**：`packages/opencorvus/src/**`（不含 `channel/`、`browser-preview/`、`storage/attachment-names.ts` 等留给 Wave 84 的跨包收敛点）、`packages/opencorvus/test/**`（仅新增/更新对应回归测试，严禁触碰留给 Wave 84 的 Top-25 `any` 热点文件）。
- **核心交付**：
  1. **BC-01 后端归档删除前置条件**：在 `server/routes/orchestrator-mutations.ts`、`server/routes/mission.ts`、`server/routes/right-sidebar-conversation.ts` 及其领域删除事务支持可选 `expectedArchivedAt`（校验归档发生时间戳，记录已恢复或重新归档时返回明确冲突错误，已删除时幂等恢复回执）。
  2. **BA-01～05 & BA-06～13 全部修复**：`project/instance.ts` 租约注册前同步复检进程/项目准入（BA-01）与退役删除令牌拒绝（BA-06）；`session/loop.ts` 重试资格绑定至精确失败输入回复结算（BA-02）；`session/processor.ts` 统一即时与延迟 `step-finish` 的不可变重试围栏（BA-03）及分阶段准入失败证据保留（BA-09）；`tool/bash.ts` 移交后台前以 `ToolExecutionDeadline` 为准（BA-04）并聚合后台网络清理错误（BA-10）；`sandbox/index.ts` 与 `tool/exa-mcp.ts` 重定向按源边界约束鉴权头与请求体（BA-05）；`engine/task-root-ingress-delivery.ts` 跳过 `operator_abandoned` 阻塞（BA-07）并统一 `exhausted` 唤醒聚合（BA-08）；`computer-use/service.ts` 销毁时发布所有权失效事件（BA-11）；`browser/runtime/index.ts` 统一 Linux Chrome 配置目录解析（BA-12）与 30s 启动预算传播（BA-13）。
  3. **BB-01～05 & BD-15 修复**：`build/agent.ts` + `engine/persist.ts` 写入 `retained` 观测前强制校验 `build_cleanup` 租约（BB-01）；`orchestrator/detached-dispatch.ts` + `server/server.ts` 按代际跟踪分离派发并允许持久化恢复清理失败阻塞（BB-02）；`engine/dispatch-lineage.ts` 写事务内采样租约时钟（BB-03）；`session/compaction.ts` + `processor.ts` 压缩检查点事务校验精确 `session_control` 租约（BB-04）；`task-api/retention.ts` 终态事务调用 `assertBuildObservationCleanupsCompleteInTransaction`（BB-05）；`file/indexing.ts` + `file/project-index.ts` 失效与销毁时取消在途原生扫描（BD-15）。
  4. **Top-8 后端超大模块零环拆分（BA S1–S8，13 个新子模块）**：将 `processor.ts`（1,991→≤970）、`instance.ts`（1,890→≤843）、`task-root-ingress-delivery.ts`（1,410→≤770）、`loop.ts`（1,096→≤627）、`computer-use/service.ts`（1,090→≤938）、`browser/runtime/index.ts`（1,080→≤890）、`tool/bash.ts`（1,075→≤977）、`sandbox/index.ts`（1,067→≤881）全部无环拆至 `< 1,000` 行，保持 155/155 公开导出、0/0/0 运行时环、0 Knip 告警。

#### Wave 83 — Overlay P0/P1/P2 根治（BC-01～30）、CI `wave56` 修复、7 份伪 `window` 测试解耦与 8+2 模块/样式拆分
- **独占写范围**：`packages/overlay/src/**`、`packages/overlay/test/**`、`packages/overlay/script/{check-css-token-usage.ts,css-token-policy.ts}`。
- **核心交付**：
  1. **CI 修复 + BC-28/29/30 对比度与 Direction A**：更新 `wave56-css-token-policy.test.ts` 补齐 `--info` / `--warn-dim` / 错误徽章 8% tint 校验；将 `usage.css` 错误徽章背景调至 8%（浅色 4.84:1 / 深色 5.30:1）并加入 token 检查器；取消 `chat-bubble.css` 对元数据时间戳/用量的 `0.7` 整体透明度压暗；将 `settings.12-self-evolution.css` 运行态对齐 Direction A 信号蓝 `--info`。
  2. **P0 BC-01 & P1 BC-02～13 全部修复**：归档删除与重试携带 `expectedArchivedAt` 并在重试前重新确认归档目标（BC-01）；修复 `conversation.ts` 历史前插不抹除终态产物刷新（BC-02）、分页回放完成后再提交实时水位（BC-03）、初始 Task 水合校验目录一致（BC-04）；修复 `InlineToolPart` 失活资源残留旧值（BC-05）；修复 `scheduled-automations` 未决提交冻结与刷新调度器（BC-06/08）及 `services/automations.ts` 账号/服务端身份隔离（BC-07）；修复 `SideChatPanel` 选定会话代际（BC-09）；修复 `QueueDock` 畸形成功响应保护草稿（BC-10）；修复 `McpAppArtifact` 先构建完整下载清单再确认（BC-11）与幂等清理注册（BC-12）；修复 `sidebar.css` 聚焦项目头 `:focus-within` 键盘可达（BC-13）。
  3. **P2 BC-14～27 & 反应式双语**：修复 `subagent-conversation.ts` 有界移除集与已完成工具回执窗口及 `Promise.resolve().then(refresh)`（BC-14/15/16）、`ConversationArtifactInspector` 切回源码中止旧读（BC-17）、`BrowserPreviewPanel.native-lease` 异步后重读边界与统一缩放守卫（BC-18/19）、`rsi-genome` 退役旧草稿与语义默认标题（BC-20）、`TitlebarMenubar` 帮助焦点归属（BC-21）、`McpAppArtifact` 反应式翻译与可取消刷新（BC-22/23）、`FloatingStatusHud` 跟踪表达式与精确命中率分级（BC-24/25）、`ArchivePanel` 单调游标校验（BC-26）、`scheduled-automations` 可取消读（BC-27）。
  4. **7 份伪 `window` 测试解耦 + 违规/负向断言清理**：在 `services/automations.ts` 与 `services/tauri-transport.ts` / `host-transport-runtime.ts` 提供清晰可注入存储与宿主操作接口，彻底移除 7 份测试中的 `globalThis.window` 伪造；清理 `code-editor-regex-boundaries.test.ts` 模拟 `EditorView`、`file-git-status.test.ts` / `wave44-overlay-coherence.test.ts` 冗余文案键断言及 5 处负向单测。
  5. **8 个 Overlay TS/TSX 零环拆分（全部 `< 700` 行）+ 2 份 CSS 级联精确拆分**：完成 Slice BC Section 7 全部 8 份 TS/TSX 拆分 + 2 处消费者类型对齐（0 未使用导出）+ `usage.css`（7 片）与 `settings.12-self-evolution.css`（6 片）级联精确拆分。

### 并行波次对二：Wave 84 ∥ Wave 85（严格文件互斥）

#### Wave 84 — 6 个共享工作区包收敛（BB-06～09、BB-22 + 6 项跨包消重）、5 份后端引擎拆分（BB-S1～S5 + 37 未使用导入）与 Top-25 后端测试 147 `any` + 73 TS 诊断清零
- **独占写范围**：`packages/{util,channel-config,channel-runtime,plugin,sdk/js,transport-protocol}/**`（不含 `sdk/js/src/gen/**`）、`packages/opencorvus/src/{engine/team-collaboration.ts,engine/team-board-reducer.ts,engine/store.ts,engine/store-views.ts,build/agent.ts,build/contribution-diff.ts,session/event-log.ts,session/external-database-wake.ts,orchestrator/dispatch-agent-tool.ts,orchestrator/dispatch-execution.ts,channel/**,browser-preview/**,protocol/store.ts,project/**,skill/**,storage/attachment-names.ts,server/server.ts,server/routes/global-automations.ts}`、`packages/opencorvus/test/**`（Top-25 `any` 热点 + 6 处 TS2502 + Section 7.4 独立编译错误）、`specs/current/architecture/02-data.md`。
- **核心交付**：
  1. **共享工作区包 P1/P2 修复与 6 项跨包消重**：`util/durable-publication.ts` 锁受损回调即时失效（BB-06）并统一递归 `stable()` 相等性；`channel-runtime/inbound.ts` 基于规范已受理记录消除延迟敏感漂移（BB-07）；`channel-config` + `channel-runtime` + `opencorvus/src/channel` 保留每适配器启动诊断、修复 WeCom `"0"` 健康上报（BB-08）与 Slack/Discord 启动可取消（BB-09）；`plugin/task-artifact.ts` + `browser-preview` 复用 `sameTaskArtifactRef` 并大小写不敏感保留 `manifest.json`；`sdk/js` 统一最终清单校验与收紧 `startup-receipt.ts` 终态判别（BB-22）；`transport-protocol/attachment-resource.ts` 与 `storage/attachment-names.ts` 统一规范文件名语法。
  2. **后端 BB-10～15 / BB-18～21 / BB-23 修复、37 未使用导入清理与 BB-S1～S5 拆分**：无原型路径字典（BB-10）、标准化看板重放校验（BB-11）、有界历史/过滤分页/协议追赶/评分卡读取（BB-13/14/15/18）、Skill 暂存原子发布与释放已完成 Promise（BB-19）、Windows 大小写等价沙箱移除（BB-20）、显式端口 `0` 语义清晰化（BB-21）、`02-data.md` Project 写边界同步（BB-23）；执行 `BB-S1`～`BB-S5`（5 个新子模块，0/0/0 环，0 Knip）。
  3. **Top-25 后端测试 `147 → 0` 显式 `any`、`73 → 0` 现存 TS 诊断 + 负向断言转正向 + 6 处 TS2502 与 9 处独立测试 TS 修复**（使后端测试树显式 `any` 从 383 降至 **236**）。

#### Wave 85 — Rust 原生 `process-supervisor` / `project-index` / `src-tauri` 安全加固与拆分、官网 `MarketplacePage` 与架构浏览器升级、8 个运维/基准/发布脚本根治
- **独占写范围**：`packages/opencorvus/native/{process-supervisor,project-index}/src/**`、`packages/overlay/src-tauri/src/**`、`packages/web/{src,test}/**`、`packages/opencorvus/script/{real-provider-audit.ts,dynamic-expert-squad-e2e.ts,check-mission-task-duplex-e2e.ts,compaction-runtime-crash-check.ts,benchmark/external-agent/verify-automationbench-evidence.ts,benchmark/external-agent/restricted-shell-evidence.ts,docs/render-api-md.ts,docs/api-zh.ts}`、`script/{verify-release-identity.ts,github-actions-workflow-contract.test.ts}`。
- **核心交付**：
  1. **Rust 原生与 Tauri（BD-12～20）**：Windows `process-supervisor` 增加 `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 限制继承句柄（BD-12）、修正 `cmd.exe` 8,191 字符限制（BD-13）、以 `Instant` 单调时钟约束清理期限（BD-20）、将 `windows/tests.rs` 拆分为 `windows/tests/*.rs`；`project-index` 明确忽略文件错误与非 UTF-8 路径契约（BD-16/17）；`src-tauri` 预览选区按确认释放结果防超时丢数据（BD-14）、区分自然退出与强杀观察（BD-18）、以 `ErrorKind::NotFound` 替代 `Path::exists()`（BD-19）；通过 `cargo fmt --check` 与全部 `cargo test`（含 `--no-default-features`）。
  2. **官网（BD-21～26 + `MarketplacePage` 拆分）**：Marketplace 下载改为校验通过后由 Blob 触发按钮下载（BD-21）、过期重验（BD-23）、无 JS 渐进增强状态与拆分 `lib/market-copy.ts` + `lib/market-client.ts`（BD-24）；Registry API 响应增加 `Vary: Accept-Language` 与 `Content-Language`（BD-22）；Architecture Explorer 首屏构建期 SSR 渲染并补齐 OCV2 v29 / Artifact Space / Reasoning Effort 中英文一致内容与本地化数字（BD-25/26）。
  3. **运维/基准/发布脚本（BD-01～11 + `render-api-md.ts` 拆分）**：`dynamic-expert-squad-e2e` 与 `real-provider-audit` 统一 OAuth 过期/刷新防护（覆盖 `URLSearchParams`）、`Promise.allSettled` 凭据复制清理防竞态、`parseProviderFile` + `CredentialRedactor.serialize`、清理完成后再写终态 `ok/status`、校验 `api.id` 投影（BD-01～06）；有界子进程与输出结算（BD-07）；移除 `verify-automationbench-evidence.ts` 对当前可变工作区脚本哈希的耦合并补齐符号链接/正则文件边界（BD-08/09）；修复 `render-api-md.ts` 全部 32 个操作的 43 个必填查询参数并拆分 `api-zh.ts`（BD-10）；移除 `github-actions-workflow-contract.test.ts` 硬编码 Git Bash 路径（BD-11）。

### 终态收敛：Wave 86 — OpenAPI/SDK/双语 API 文档同步、可见 Chromium 双语视觉验收、全仓硬门禁与自动推送
1. 运行 `bun ./script/generate.ts` 更新全部 31 行中英文 API 必填查询参数文档（BD-10）及 `expectedArchivedAt` OpenAPI/SDK 契约，验证 `api:routes-check`、`docs:check` 与 `packages/sdk/js` 全量测试。
2. 在 Windows 以 Node.js 启动真实可见（`headless: false`）Chromium 浏览器：
   - 验收隔离开发服务 `/ui/`（深色英文 + 浅色简体中文）：重点人工审阅归档设置页（ArchivePanel 拆分）、用量页（`usage.css` 7 分片 + 8% 错误徽章对比度）、自进化设置页（`settings.12-self-evolution.css` 6 分片 + 信号蓝运行态）、产物空间、侧栏项目键盘可达与 HUD。
   - 验收构建后官网服务（`/`、`/zh-cn/`、`/marketplace/`、`/zh-cn/marketplace/`、`/architecture/`、`/zh-cn/architecture/`）：重点人工审阅拆解后的 Marketplace 页面与补齐 OCV2 v29 / Artifact Space 的双语架构浏览器。
3. 在最终 `HEAD` 执行全部 12 项硬门禁、全量 AST 普查（非测试 0 `any` / 0 抑制，测试树 `any` 降至 236）及法证 `git ls-tree`（`MISSING_IN_HEAD=0`、`FORBIDDEN=0`）。
4. 更新本方案底部提交与验证台账，`git fetch origin` 并合并远端最新提交，通过完整 `.husky/pre-push` 钩子自动推送至 `origin/main`。

---

## 提交与验收台账（已回填实证）

| 波次 | 提交 SHA | 核心内容 | 独立验证证据 |
|---|---|---|---|
| Plan | `537f38a31` | Round 15 总方案与索引更新 | `bun run check:architecture-index`（21 篇文档，87 链接全绿） |
| Wave 83 | `e96ccd3a5` | Overlay P0/P1/P2（BC-01～30）、CI `wave56` 修复、7 份伪 `window` 解耦与 8+2 拆分（90 文件） | `tsc --noEmit` + `check:i18n`（5,714 键）+ `check:css-tokens`（浅 4.84:1 / 深 5.30:1）+ `build` + 官方 `run-unit-tests.ts` 24 份全绿 + 1,196 文件 `0 any / 0` 抑制 + 8 入口全 `< 700` 行 |
| Wave 82 | `bbad3ae96` | 后端核心 P1/P2（BA-01～13、BB-01～05、BC-01 409 前置条件、BD-15）与 Top-8 超大模块零环拆分（54 文件） | `tsc --noEmit` + Knip 6.57.0 `0` 发现 + `check:control-lease-owners`（21/23）+ 11 组隔离回归测试全绿 + 已提交 `HEAD` 拓扑 `1,984` 模块 `0/0/0` 环 + Top-8 全 `< 1,000` 行 |
| Wave 85 | `e3f0ebd55` | Rust 原生/Tauri 加固与 `windows/tests/` 拆分、官网 Marketplace/架构浏览器 SSR、8 脚本根治与 `api-zh` 拆分（47 文件） | `process-supervisor`（17 项）、`project-index`（2 项）、`src-tauri`（默认 139 + `--no-default-features` 139）`cargo fmt --check` & `cargo test` 全绿；`packages/web` `astro check` 0 错 + `test:web` / `test:registry` 全绿；根脚本与 `wave85-contracts` 73 项全绿；25 份 TS `0 any / 0` 抑制 |
| Wave 84 | `55d399605` | 6 共享包收敛（BB-06～09、BB-21/22 + 6 消重）、BB-S1～S5 拆分、Top-25 后端测试 `147 → 0 any` / `73 → 0` 诊断、3 份 CI 变体夹具修复 + `instance-admission`/`pty/host` 根因修复（114 文件） | 6 共享包 `tsc` + 853 测试全绿；`background-command-receipt` 74/74、`headless` 16/16、`dependabot-runtime-contract` 6/6、`wave82-ownership` 8/8、`wave17-control-plane-recovery` 18/18、`sota-harness-alignment` 全绿；已提交 `HEAD` 拓扑 `1,989` 模块 `0/0/0` 环 |
| Wave 86 | `8cc75ba47`（及本台账提交） | OpenAPI / SDK / 双语 `api.mdx` 同步（43 必填查询字段 + `expectedArchivedAt`）、可见 Chromium（`headless: false`）双语视觉验收、12 项硬门禁、全仓 AST 普查与法证校验 | 全部 12 项硬门禁全绿；3,373 份非测试源码 `0 any / 0` 抑制、314 份 Overlay 测试 `0 any / 0` 抑制、1,312 份后端测试 `383 → 230 any`（`0` 抑制）；实时 HTTP 409 `ArchiveTargetChangedError`、`Vary: Accept-Language` / `Content-Language`、SSR OCV2 v29 / 产物空间 / 推理强度及 15 张深浅双语截图人工审阅通过（0 控制台错误 / 0 失败请求）；法证 `R15_UNIQUE_LIVE=305`、`MISSING_IN_HEAD=0`、`FORBIDDEN=0` |

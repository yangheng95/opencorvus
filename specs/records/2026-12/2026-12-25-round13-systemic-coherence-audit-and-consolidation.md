# OpenCorvus 第十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 72–76）

> **日期**：2026-12-25
> **基线提交**：`bd546deb0`（`origin/main` 同步，工作区 100% 干净）
> **状态**：**已完成并验证通过（Waves 72–76）** — 全部 70 项审计问题（2 P0 + 31 P1 + 37 P2）及追加发现的 `provider-language.ts` 同步上下文冻结竞态均已修复；20+ 项零环/等序单体拆解落地；全仓 3,247 个非测试文件达到 **`0` 显式 `any` / `0` TS 压制指令**；已完成真实可见有头 Chromium（`headless: false`）双语/明暗实机视觉复核、法证 `ls-tree` 核查与全量 `HEAD` 硬门禁。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓基线）

### 1. 用户原始要求
- 连续第 13 轮核心指令：
  > “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 2. 基线快照（`bd546deb0`，2026-12-25）
- **工作区与门禁基线**：
  - `HEAD` = `origin/main` = `bd546deb0`（`0 0` 分歧，工作区 100% 干净，第 12 轮并行 Overlay 任务 `7d45a8f08` 已合入主线，使 `packages/overlay/{src,test}` 自第 11 轮累计变更 449 个文件后全面解锁进入本轮深审）。
  - 后端生产模块：**1,938 模块，11,025 静态边 / 11,493 组合边，0 静态 / 0 动态 / 0 组合循环强连通分量（Strongly Connected Component，SCC），11/11 干净导入**，Knip 6.57.0 生产死代码 **0 发现**，OCV2 数据库目标版本 **v27**。
  - Overlay 门禁：`check:i18n`（5,593 键全对齐）、`check:css-tokens`（288 无环令牌 / 116 样式表 / 16/16 对比度 >= 4.69:1）、`check:renderer-surface` 全部 PASS。
  - 全仓非测试代码显式 `any` 剩余精确普查：全部 10 个运行时/生成软件开发工具包（Software Development Kit，SDK）源码树及根 `script/` 均已为 **0**，全仓非测试代码中**仅余 340 处显式 `any`**（`packages/opencorvus/script/**` 34 个文件共 338 处 + `packages/script/src/packaged-task.ts` 2 处），**0 处 TypeScript 压制指令**。

### 3. 硬约束（遵循 `AGENTS.md`）
1. 严禁修改受保护文件与目录：`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、已交付数据库迁移 v1–v27、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`。
2. 保持 **0 静态 / 0 动态 / 0 组合环 SCC**、**0 包级循环依赖**、**0 Knip 生产死代码发现**、**0 非流式大语言模型（Large Language Model，LLM）调用**、**0 活跃 TypeScript 压制指令**，并在本轮实现**全仓 100% 非测试代码 `0` 显式 `any`**。
3. 严禁后备路径（fallback）、旧协议兼容层、双读写或影子状态；严禁新增、修改或运行用户界面（User Interface，UI）自动化测试，发现现存违规 UI 自动化测试须按规范直接删除（保留纯非 UI 契约逻辑），UI 改动必须通过真实可见有头 Chromium（`headless: false`）双语截图与人工视觉审阅验收。
4. 严禁以可变源码哈希/摘要作为验收门槛，严禁纯负向断言测试；共享主工作目录严格使用 `git add -N` + `git commit --only -- <精确路径>` 原子提交，全部验证通过后合并上游并携带完整 `.husky/pre-push` 钩子自动推送 `origin/main`。

### 4. 四路只读 Astra 审计汇总（合计 70 项已定位问题）
| 切片 | 审计域 | P0 | P1 | P2 | 编译器验证零环拆分蓝图 |
|---|---|---:|---:|---:|---|
| **AS** | Overlay 449 文件变更全量深审与第 12 轮后端↔前端跨端契约对齐 | 0 | 5 | 10 | 7 项 >900 行 TS/TSX 零环拆解 + `workspace.03-editor-layout.css` 4 分片等序拆解 + 3 处违规 UI 测试清理 |
| **AT** | 后端未审入口与协议设施（`server`/`cli`/`mcp`/`bus`/`config`/`channel`/`acp`/`lsp`/`auth`/`plugin`） | 0 | 8 | 10 | `bus/index.ts`、`server/routes/app.ts`、`server/server.ts`、`config/schema.ts`、`mcp/auth.ts`（+5 零环叶模块） |
| **AU** | 后端未审调度、编排与领域子系统（`scheduler`/`mission`/`work-artifact`/`memory`/`worktree`/`continuous-goal`/`tool`） | 0 | 8 | 8 | `engine/describe.ts`、`message-bridge.ts`、`session/loop.ts`、`subagent-runtime.ts`、`context-composition.ts`、`orchestrator/agent.ts`、`agent/runner.ts`（+7 零环叶模块） |
| **AV** | 全仓剩余 340 处非测试 `any` 清零、巨型基准/运维脚本、官网注册表与落地页、测试套件合规审计 | **2** | 10 | 9 | `contract.ts`（3,633 行）与 `run-automationbench.ts`（2,322 行）拆解、`website-registry.ts`（951 行）模块化拆解 |
| **合计** | 全仓 | **2** | **31** | **37** | **20+ 项经编译器验证的零环/等序拆分蓝图** |

---

## 主 Agent 原文核验的关键 P0 与高危 P1 事实

1. **`AV-01`（P0，已原文核验：`packages/opencorvus/script/benchmark/external-agent/contract.ts:624`）**：`sourceAuthSecretLeaves()` 仅匹配 `/token|secret|password|credential|api[_-]?key|access|refresh/i`，漏掉标准 `type: "api"` 凭据字段 `key`，导致纯 API 密钥供应方在外部基准预检失败，且快照/运行日志脱敏遗漏选中 API 密钥。
2. **`AV-02`（P0，已原文核验：`packages/opencorvus/script/mission-task-duplex-snapshot.ts:406` 等 6 个检查器）**：仍读取已退役的任务完成状态字符串及已删除字段 `row.time_completed !== null`（`undefined !== null` 恒为 `true`），导致进行中任务被误判为终态并触发轨迹校验报错。
3. **`AT-01`（P1，已原文核验：`packages/opencorvus/src/config/peers.ts:171–174`）**：配置反转回与 `pending.after` 相同的版本时直接 `return` 却未清除 `queuedPeerTargets`，待当前过渡完成后反而重放已被撤回的中间配置版本。
4. **`AS-P1-01` & `AS-P1-02`（P1，已原文核验：`BrowserExtensionCard.tsx:357–365`、`provider-form.ts:171`）**：`persistBrowserMode()` 在全局写入 `await` 之后再读取当前活跃项目目录，切换项目时会把浏览器模式覆写到错误项目并吞错；`mergeDiscoveredProviderModelLimits()` 仍将 `limit.input` 合并写入 `limit.context`，且编辑器缺少独立 `input` 字段。
5. **`AU-04`（P1，已原文核验：`packages/opencorvus/src/memory/search.ts:116–123`）**：普通 `memory_fts` 检索仅过滤虚拟表自身 `project_id` 且未在项目身份收敛与删除时同步清理/迁移虚拟表行，导致项目合并与删除后检索归属漂移。
6. **`packages/script/src/packaged-task.ts:5,16`（已原文核验）**：全仓除 `packages/opencorvus/script/**` 外唯一残留的 2 处非测试显式 `any`。

---

## 首席架构师裁决与 100% 文件不相交分波次实施计划（Waves 72–76）

### 并行波次对 1：`Wave 72`（Slice AT） ∥ `Wave 73`（Slice AU）

#### Wave 72 — 后端入口与协议设施加固及 5 项零环拆分（Slice AT）
- **独占文件所有权**：`packages/opencorvus/src/{server,bus,config,mcp,acp,lsp,channel,auth,plugin,cli}/**`（排除 `server/routes/task-conversation.ts` 与 `server/routes/interactive-artifact.ts`，留给 Wave 74 跨端同步）及对应聚焦测试。
- **核心修复**：
  - `AT-01`（`config/peers.ts` 反转回 `pending.after` 时清除过期 `queuedPeerTargets`）、`AT-02` & `AT-07`（`mcp/host-session-runtime.ts` + `acp/agent.ts` 会话附件代次原子替换与取消精确收敛）、`AT-03`（`cli/execution/run.ts` 超时先等待有界中断与清理回执再发终态）、`AT-04`（`mcp/auth-refresh.ts` 轮询边界复查 `signal.aborted`）、`AT-05` & `AT-13`（`bus/index.ts` + `bus/outbox-facts.ts` 区分当前退避与历史截止时间防 0ms 退避塌缩，改为有界聚合查询避免全历史拉取）、`AT-06`（`channel/supervisor.ts` 统一尊重运行时 profile 开关）、`AT-08` & `AT-09` & `AT-18`（统一监听器关闭与 mDNS 清理回执、WebSocket 票据处置后拒绝准入、`serve-impl.ts` 释放进程诊断监听器）、`AT-10`（`lsp/client.ts` 单文档同步与查询串行化）、`AT-11`（`config/schema.ts` 封闭嵌套对象严格校验）、`AT-12`（为 `pty.output`/`channel.messageInspect`/`command.list` 等补全 OpenAPI 400 验证错误声明）、`AT-14`（MCP 任务轮询增加总执行截止上限）、`AT-15`（`plugin/oauth-lifecycle.ts` 合并启动与租约获取避免挂载到关闭中监听器）、`AT-16`（`channel/ingress.ts` + `server/routes/channel.ts` 重放负载冲突进入 409 契约联合体）、`AT-17`（统一 `auth logout`/`session rewind --json`/`upgrade` 失败退出码与输出）。
  - **5 项零环拆解**：`config/schema.ts` → `config/environment-schema.ts`、`server/server.ts` → `server/task-create-preflight.ts`、`server/routes/app.ts` → `server/routes/vcs.ts`、`bus/index.ts` → `bus/register-subscription.ts`、`mcp/auth.ts` → `mcp/auth-callback-settlement.ts`。

#### Wave 73 — 调度、Mission、记忆、工作树、产物、工具加固及 7 项 >1.1K 核心单体零环拆分（Slice AU）
- **独占文件所有权**：`packages/opencorvus/src/{scheduler,mission,continuous-goal,workbench,work-artifact,interactive-artifact,task-artifact,memory,worktree,tool}/**`（排除 `tool/bash.ts`）、`project/{identity-convergence,delete}.ts`、`engine/{control-lease,describe}.ts`、`protocol/{session-wake-state,scheduler-message}.ts`、`orchestrator/{agent.ts,protocol/message-bridge.ts}`、`session/{loop.ts,context-composition.ts}`、`runtime/subagent-runtime.ts`、`agent/runner.ts`、`util/replace-exact.ts` 及对应聚焦测试（排除 Wave 75 测试清理目标）。
- **核心修复**：
  - `AU-01`（Mission 关闭负责在精确开启代次下结算已入队未回复的调度唤醒输入，与调度恢复共享单一结算谓词）、`AU-02`（`engine/control-lease.ts` 与调度结算改为事务内新鲜采样时钟校验租约）、`AU-03`（在 `project/delete.ts` 中通过现有修订/墓碑机制退役被删项目的自动化定义，防止同名重建项目静默继承旧定时任务，不改动已交付迁移）、`AU-04`（在项目身份收敛与项目删除事务中同步更新/清理 `memory_fts` 并在 `memory/search.ts` 强制校核 `mc.project_id` 与 `mf.project_id` 一致）、`AU-05`（`tool/file-mutations.ts` 先对隔离暂存候选执行格式化并验证目标未变后再原子发布，防回滚误删外部编辑）、`AU-06`（`tool/edit.ts` 混合换行按原始跨度定位替换，防命中错误块）、`AU-07`（`worktree/gc.ts` 回收前计入被忽略的用户文件，避免误删有价值本地文件）、`AU-08` & `AU-09` & `AU-16`（统一有界读取上限、GLB 二进制 3D 容器 JSON 块与外部资源校验、`tool/read.ts` 有界目录符号链接 stat 并发）、`AU-10`（`scheduler/automation/poll.ts` 单条坏前沿隔离不阻塞全局发现）、`AU-11`（`continuous-goal` 基于规范入口归约区分等待态与可恢复态）、`AU-12`（`scheduler/recurrence.ts` 严禁缺 `FREQ`/重复属性/同时指定 `COUNT` 与 `UNTIL`/闰秒 60 的静默改写）、`AU-13`（有界看板与事件历史投影）、`AU-14`（`tool/glob.ts` 区分扫描截断标志与真实下一页 `hasMore`）、`AU-15`（清理自动化与记忆常规日志中的用户提示词/检索明文）。
  - **7 项 >1.1K 零环拆解**：`engine/describe.ts` → `describe-render.ts`、`message-bridge.ts` → `message-projection.ts`、`session/loop.ts` → `loop-wait.ts`、`subagent-runtime.ts` → `subagent-history.ts`、`context-composition.ts` → `context-analysis.ts`、`orchestrator/agent.ts` → `agent-prompt.ts`、`agent/runner.ts` → `runner-prepare.ts`。

---

### 并行波次对 2：`Wave 74`（Slice AS） ∥ `Wave 75`（Slice AV）

#### Wave 74 — Overlay 跨端契约全面对齐、违规 UI 测试清理与 8 项单体拆解（Slice AS）
- **独占文件所有权**：`packages/overlay/src/**`、`packages/overlay/test/**`、`packages/transport-protocol/src/{index.ts,native/preview.ts}`、`packages/opencorvus/src/server/routes/{task-conversation.ts,interactive-artifact.ts}`、`packages/opencorvus/src/conversation/view.ts`。
- **核心修复**：
  - `AS-P1-01`（浏览器模式切换在发起前冻结权威/目录/代次，移除后置活跃目录读取与吞错）、`AS-P1-02`（`provider-form.ts` + `views.tsx` + `provider-connections.ts` 支持独立 `input` / `context` / `output` 三字段发现、编辑、清除与预算展示）、`AS-P1-03`（Task 会话尾部水合返回权威 `liveCursor`/`liveEpoch` 水位，消除重放过期重连空窗并移除无后端发射源的 `task.replay_expired` 分支）、`AS-P1-04`（复用 `transport-protocol` 共享预览 URL 校验器前置拦截内部主机名，确保初始挂载拒绝时正确结算 `addressSubmitting` 不锁死地址栏）、`AS-P1-05`（`native-control-events.ts` 将显式 `directory` 纳入订阅键与重连请求）。
  - `AS-P2-01..P2-15`：消费扩展 7 态 `portSync` 契约并统一失败/复制反馈；已结算 RSI 详情随 `rsiRevision()` 重验且取消冻结操作 ID；`index.html` 区分 `DATABASE_ARCHIVE_PENDING` 与已保存备份；`desktop-update.ts` 进度绑定下载代次；`extensions.ts` 完整保留 `scanScope: "remote"` 与 `sourceKind: "external"` 技能警告；`work-ledger-unread.ts` 跨窗口单调合并未读水位并纳入服务身份键；MCP 应用共享事件流按会话归属重连；终端补全输入法组合（IME，Input Method Editor）守卫与延迟聚焦归属校验；`i18n.ts` `tc()` 统一以数字 `count` 参数为唯一复数与插值权威，信号不再缓存已翻译字符串；修复过期 native server 测试夹具；补齐无边框编辑器 `focus-visible` 区分；稳定真实浏览器传输模式防瞬态监测失灵误断开。
  - **违规 UI 测试删除**：按 `AGENTS.md` 第四节删除 `packages/overlay/test/top-layer-modal-guard.test.ts`，移除 `artifact-wheel-zoom-guard.test.ts` 与 `markdown-code-fence.test.ts` 中的模拟 DOM/事件/渲染标记用例及 `pdfjs-viewer-bootstrap.test.ts` 伪 DOM 全局夹具。
  - **8 项编译器验证拆解**：7 项 TS/TSX 零环提取（`ProviderEditor.tsx`、`BrowserExtensionFeed.tsx`、`BrowserPreviewPanel.core.ts`、`AutomationEditor.tsx`、`list-projection.ts`、`PaneToolbar.tsx`、`ConfigPanels.tsx`）+ `workspace.03-editor-layout.css` 等序拆分为 4 份样式表（`workspace.03a–03d`）并同步 `index.html`。

#### Wave 75 — 全仓剩余 340 处非测试 `any` 彻底清零、基准/运维 P0 修复、官网注册表与落地页加固及后端测试合规治理（Slice AV）
- **独占文件所有权**：`packages/opencorvus/script/**`（不含 `benchmark/harbor/**`）、`packages/script/src/packaged-task.ts`、`packages/web/{src,script,test}/**`、及后端指定测试清理与 5 处高密 `any` 核心契约测试文件。
- **核心修复**：
  - **P0 (`AV-01` & `AV-02`)**：重构 `sourceAuthSecretLeaves()` 覆盖规范 `type: "api"` 的 `key` 字段并接入共享脱敏器与完整预检；将全部 6 个运维生命周期检查器迁移至现行 `running`/`inactive` 与 `TaskExecutionProjection`/`task.settled`/`task.stop.settled` 契约，彻底移除 `time_completed`。
  - **P1 (`AV-03`–`AV-10`)**：分页采集完整 Task 历史、修复 `mission-e2e.ts` 现行表查询、`read-agent-message-e2e.ts` 真实证据绑定与未定义变量修复、收紧 Mission/Task 绑定校验、支持 100–120 三位批次回执脱敏、原子替换基准租约文件、进程实例观测替代 PID-only 校验、预检按精确会话与请求绑定归因。
  - **340 处非测试显式 `any` → 0 + 巨型脚本拆解**：彻底清零 `packages/opencorvus/script/**`（34 文件 338 处）与 `packages/script/src/packaged-task.ts`（2 处）全部显式 `any`；拆分 `contract.ts`（3,633 行）与 `run-automationbench.ts`（2,322 行）为职责清晰、零循环的领域模块。
  - **官网核心加固 (`AV-11`–`AV-14`, `AV-19`, `AV-20`)**：`website-registry.ts` 单快照视图汇总、分离首次建库与打开、移除失败单例永久缓存、单句柄归档验证流式交付、强化就绪/备份验证并模块化拆解；统一 API 参数边界与双语报错；`OcLanding.astro` 底部 CTA 默认可见、隔离观察器初始化、为首屏章节补齐 `aria-current`、保留播放器切换焦点、修正 ARM 架构识别并复用共享平台标签。
  - **后端测试合规与 119 处核心测试 `any` 清零**：删除 `evidence-lifecycle.test.ts:299-400` 违规视觉区域对比夹具，移除 `external-agent-contract.test.ts` 自证源码哈希/子串断言，强化 8 处纯负向测试为正向契约测试，修复 `AV-T01`–`AV-T05` 失效/重复测试，并清零 5 处核心测试热点共 119 处 `any`。

---

### 收官波次：`Wave 76` — OpenAPI/SDK 同步、全量 `HEAD` 硬门禁、Overlay + Website 双语有头视觉验收、法证核查与推送
1. 运行 `bun ./script/generate.ts` 同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/web/src/content/docs/**/api.mdx`。
2. 运行全仓已提交 `HEAD` 硬门禁：`turbo run typecheck`、`check:module-topology`（**0/0/0 环 + 11/11 干净导入**）、`check:package-topology`、`check:dead-code`（0）、`check:database-migrations`（OCV2 v27）、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:expert-squad-topology`、`check:control-lease-owners`、Overlay `check:i18n` / `check:css-tokens` / `check:renderer-surface`、全仓 AST 普查确认**全部非测试代码 `0` 显式 `any` / `0` 压制指令**。
3. 在**真实可见有头 Chromium（`headless: false`）** 中分别对**项目开发模式 `/ui` Overlay 界面**（EN & ZH-CN、Dark & Light，验证 3 字段模型上限、浏览器扩展与预览、无边框编辑器聚焦、定时任务、终端与 4 分片 CSS 布局）以及**构建后的双语官网**（EN & ZH-CN 落地页首屏与底部 CTA）进行真机交互、截图与 `read_file` 人工视觉复核。
4. 执行第 13 轮法证 `git ls-tree` 核查，更新本方案提交台账，拉取合并 `origin/main` 并携带完整 `.husky/pre-push` 钩子自动推送。

---

## 提交台账（已完成）

| 波次 | 范围 | 提交哈希 | 验证摘要 |
|---|---|---|---|
| Master Plan | 第 13 轮方案与规格索引（3 文件） | `b4eed903b` | `check:architecture-index` PASS |
| Wave 72 | Slice AT：后端入口与协议设施 18 项加固及 5 项零环拆分（68 文件） | `5bd728e1f` | 后端 `typecheck` 0 错，161/161 导出保持，206/206 聚焦测试通过，0/0/0 环，0 `any` |
| Wave 73 | Slice AU：调度/Mission/记忆/工作树/产物/工具 16 项加固及 7 项 >1.1K 零环拆分（79 文件，含 `wave60-publication.test.ts` 同步） | `b8c2972ac` | 后端 `typecheck` 0 错，129/129 导出保持，217+8 聚焦测试通过，0/0/0 环，0 `any`，0 Knip 发现 |
| Wave 74 | Slice AS：Overlay 20 项跨端契约对齐、违规 UI 测试删除（3 删除）与 8 项拆解（85 文件） | `dcb62700c` | Overlay `typecheck`/`check:i18n`（5,618 键）/`check:css-tokens`（288 无环令牌，119 样式表）/`build` 全绿；186+10 纯服务测试、107 协议测试、8 后端契约测试全过，0 环，0 `any` |
| Wave 75 | Slice AV：基准/运维 2 P0 + 10 P1 + 9 P2、全仓剩余 340 非测试 `any` 清零（3,247 文件 `0` `any`）、3 项大型拆解、官网注册表/落地页加固与测试合规 + 119 核心测试 `any` 清零（125 文件） | `f9a6ace71` | Benchmark/`packages/script` `tsc` 0 错，Astro `check`/`build`/`test:web`（6/6）/`test:registry`（15/15）/`runtime:smoke` 全绿，323/323 后端测试通过，`docs:check`（474 ops）通过 |
| Wave 76 | `provider-language.ts` 同步冻结竞态修复、OpenAPI/SDK 重新同步、全量 `HEAD` 硬门禁、Overlay + 官网双语有头视觉验收、法证核查与本台账收敛（5 文件） | _本提交_ | `provider-request-association.test.ts` 连续 3 次 15/15 通过；`packages/sdk/js` 250/250 通过；`api:routes-check`、`docs:check`、全仓 `typecheck`、拓扑 0/0/0 环、Knip 0 发现；有头 Chromium EN/ZH-CN 深浅色 18 张实机截图全通过（0 报错） |

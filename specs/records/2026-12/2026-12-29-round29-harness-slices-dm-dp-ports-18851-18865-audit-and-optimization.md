# OpenCorvus Harness 第二十九轮 Astra 实机深度审计（Slices DM–DP，端口 18851–18865）与源码优化方案

> 日期：2026-12-29 · 基线提交：`eed84e64a`（审计期间共享工作区并发推进至 `0ec2c9fda`）· 隔离端口：`18851–18855`（OpenCorvus 服务端）/ `18861–18865`（本地严格流式模拟模型服务端）· 波次：`Wave 181`（后端/传输协议/JavaScript Software Development Kit，简称 JS SDK）与 `Wave 182`（Overlay Web User Interface，简称 Web UI）

## Recall（实施前必读核对）

### 1. 用户原始要求
- 用户要求持续指挥 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）对 OpenCorvus harness（运行框架）执行隔离实机深度审计，查明破碎感、矛盾感与任何历史债，并基于代码、日志、持久化状态与截图实证直接对源码实施单源根因优化。

### 2. 验收指标与硬约束
1. **严格流式契约**：所有大型语言模型（Large Language Model，LLM）请求必须 `stream === true`（`nonStreamingCount === 0`）。
2. **单一事实来源与零回退**：所有修复直击根因，不引入兼容层、后备路径、双读写或影子状态。
3. **共享工作区洁净隔离**：绝不触碰、暂存或回退 6 个预存脏基线路径（`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`.json`）以及任何并发并行任务未提交改动；本轮 24 项根因文件全部 `[CLEAN]`（零重叠）。
4. **测试与视觉验收纪律**：
   - 后端与 SDK 修复编写聚焦正向契约测试（禁止纯负向断言测试）；不新增、修改或运行任何 UI 自动化测试。
   - Overlay Web UI 改动后执行真实构建并通过实时 OpenCorvus 服务端 `/ui/` 在 **Windows Node.js Playwright 可见有头 Chromium**（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）实机复验，逐张通过 `read_file` 目视确认所有验收截图；禁止单独启动 Vite，禁止使用 Bun 启动 Playwright。
5. **完整门禁提交与推送**：每波次精确路径提交（`git commit --only -- ...`），回填交付台账并校验 `bun run check:architecture-index`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（严禁 `--no-verify`、rebase 或 force push），并在结束时复核所有隔离端口空闲（`OK`）。

### 3. 四路平行 Astra 实机只读审计证据汇总

| 切片 | 端口（服务/模拟） | 覆盖范围与实机证据 | 上轮回归（Wave 179/180） | 确认缺陷 |
|---|---:|---|---|---|
| **DM** | `18851` / `18861` | 650 次 Hypertext Transfer Protocol（HTTP）请求、2,182 帧 Server-Sent Events（SSE）、14 次冷重启、62/62 SQLite 完整性与外键检查通过、281/281 流式 LLM（`nonStreamingCount = 0`） | `DI-02`/`DI-03`/`DI-04`/`DI-06` PASS；`DI-01` 开放文本段冷停止失败（`DM-01`/`DM-02`）；`DI-05` 未注册 Git 目录首用失败（`DM-06`） | **8 `[CLEAN]`**（3 P1 / 5 P2）：`DM-01`–`DM-08` |
| **DN** | `18852` / `18862` | 144 个 OpenAPI 操作 635 次 HTTP、59 次 JS SDK、61 次命令行界面（Command-Line Interface，CLI）、4 次 WebSocket（WS）、724 条实测回执、88/88 流式 LLM（`nonStreamingCount = 0`） | `DJ-03`/`DJ-04`/`DJ-05`/`DJ-08`/`DK-02-BE` PASS；`DJ-01` 在 `Headers`/元组数组头失效（`DN-01`）；`DJ-02` 在 0 字节 `application/json` 及二次解析器失效（`DN-02`） | **4 `[CLEAN]`**（1 P1 / 3 P2）：`DN-01`–`DN-04` |
| **DO** | `18853` / `18863` | 916 对便携式网络图形（Portable Network Graphics，PNG）+ JavaScript Object Notation（JSON）回执、16/16 桌面矩阵 × 304 次设置页访问、1,425 动作、105/105 流式 LLM（`nonStreamingCount = 0`）、0 页面错误 | **5/5 PASS**（`DK-01`–`DK-05` 在全部 16/16 组合全绿，448/448 消歧后缀完整落框，16/16 子任务按下 0px 偏移） | **5 `[CLEAN]`**（1 High / 2 Medium / 2 Low）：`DO-01`–`DO-05` |
| **DP** | `18854` / `18864` | 287 对 PNG+JSON 回执、16/16 桌面矩阵、1,216 动作、50/50 流式 LLM（`nonStreamingCount = 0`）、独立浏览器隔离工进程网络守卫 | `DL-01`/`DL-02`/`DL-05`/`DL-07` PASS；`DL-03` 退出终端多出双 Send 与 More 阻隔直达序（`DP-07`）；`DL-06` 在窄短分屏 `327×220` 首行裁切（`DP-03`）；另发现 `DP-01`/`DP-02`/`DP-04`/`DP-05`/`DP-06` | **7 `[CLEAN]`**（1 High / 4 Medium / 2 Low）：`DP-01`–`DP-07` |

- 主 agent 已逐张通过 `read_file`（`high`）目视复核 `DO`（`export-space.png`、`export-chat.png`、`palette-exact.png`、`palette-single.png`、`twins-JlCI.png`、`twins-sFmo.png`、`document-close.png`）与 `DP`（`live-nav.png`、`replace-confirm.png`、`S-1100-100-en-L.png`、`width-contrast.png`、`W-repeat-D.png`、`W-1100-100-zh-L.png`、`divider-drift.png`、`stale-anchor.png`、`exit-full.png`、`tab-order-2.png`、`tab-order-4.png`）全部缺陷截图，并与源码逐行核验完毕。

### 4. 共享机制横向审计（依据 `AGENTS.md` 第一节）

1. **停止/恢复/终态收敛共性审计（`DM-01` / `DM-02` / `DM-03`）**：
   - `session/assistant-commits.ts:182-199` 在 `completeInterruptedAssistantInTransaction` 中先关闭开放的 `text`/`reasoning` 段，再调用 `upsertMessageRow` 提交已完成中断回复；但 `session/message-row-writers.ts:720-725` 对分片更新无条件执行严格 `assertTaskRootAssistantActivationFenceInTransaction`，未将“仅单调封闭 `time.end` 的已受理活动结算”纳入与 `upsertMessageRow` 一致的 `allowAcceptedActivitySettlement: true` 门控，导致存在待结停止波次时 `task-api/cancellation.ts:634-658` 永久被 `ExecutionCancellationError` 拒收。
   - `task-api/cancellation.ts:634-698` 结算 `task.stop.settled` 前未对被中止的编排器/代理会话确保持久 `terminal/aborted` 生命周期事件（`engine/task-agent-lifecycle.ts:76-121` 已有 `publishTaskAgentCancellationStatusesAfterSettlement` 但无任何生产调用方，且仅覆盖 `isAgentInvocationSession` 未覆盖编排器本身！），导致崩溃窗口落在“已写 `MessageAbortedError` + `idle`、未发 `terminal/aborted`”时，停止波次落地而编排器仍投影 `idle`。
   - `agent/worker-settlement.ts:590-604` -> `session/status-publication.ts:27-56` 通过 `runWithIndependentProjectIdentity({ directory: session.directory })` 发布工作节点终态；若子工作树目录已物理消失，目录完整性检查抛出 `ProjectDirectoryIntegrityError`，被上层 `abandoned-dispatch` / `task-worker-terminal-facts` 误投为 `task.infrastructure.failed` / `terminal/error`。根因应以持久项目主目录或已验项目上下文承载持久协议发布，仅把子目录作为事件订阅地址，绝不因消失的子工作树目录阻断真实取消终态落地。
2. **多工作树会话控制归属横向审计（`DM-04`）**：
   - 全仓搜索 `nativeControlPeer` 与 `sessionAbortPeer`（覆盖 `session/lifecycle.ts`、`right-sidebar-conversation.ts`、`browser.ts`、`computer.ts`）。根因在 `server/native-control-peer.ts:356`：`owner.directory !== Instance.directory` 在同项目下将“主项目发起中止工作树会话”一刀切判定为 `400 NATIVE_CONTROL_UNAVAILABLE`。修复应按已验证会话与项目身份（`owner.project_id === Instance.project.id` 且 `owner.directory` 匹配目标会话目录或经主项目合法归属）校验控制权，同时完整保留 `expectedInputMessageID`、`expectedControlID`、standby 代次隔离与跨进程观测语义。
3. **项目目录准入、注册与缓存失效横向审计（`DM-05` / `DM-06` / `DM-07`）**：
   - `server/http-app.ts:228-243` -> `server/task-create-preflight.ts:36-48` 在校验已注册工作树归属前先执行 `mkdir` + `git init`，导致对已消失的注册工作树调用 `POST /task` 先在磁盘上造出新的嵌套 `.git` 再返回 `409`。必须先检查已注册工作树/沙箱目录归属，发现目标路径缺失且属于已注册沙箱时直接以目录完整性错误拒收，零磁盘副作用。
   - `server/project-route-context.ts:142-223` 遗漏 `POST /session/provision` 与 `POST /panel/message`（含 `/stream`），导致首次对未注册 Git 目录发起创建走入未持久化临时项目，随后在 `worktree/readiness.ts` 或 `session/index.ts` 触发外键约束失败（`500`）。须在校验通过后的显式创建边界启用权威持久注册，保持被动读取、已存在目标读操作与参数校验失败不注册。
   - `project/instance-admission.ts:95-124` 命中热缓存仅调用 `assertDirectoryIntegrity(directory)` 检查目录存在与否，未比对缓存记录的物理目录身份（`dev:ino`）或 Git 公共根（`discoverGitDirectory`）是否已被替换成另一个独立 Git 仓库，直到 `Instance.dispose()` 才暴露 `409`。在热缓存命中时记录并校验发现期物理目录标识与 Git 公共根（不一致时立即清理旧缓存项并回落至冷路径权威发现），可同时解决同名目录替换和热/冷契约分裂。
4. **Mission 删除关闭期围栏横向审计（`DM-08`）**：
   - `server/routes/mission.ts:169-179`（`PATCH /mission/:id/title`）与 `mission/session.ts:747-761`（`POST /mission/draft` 重放）仅检查较晚的 `mission.retention.delete_requested` / 会话删除围栏，漏掉了更早落盘的 `mission.execution.closing`（`source: "mission.delete"`）。在共享事务断言中引入单一“删除进行中”谓词（覆盖 `source === "mission.delete"` 的活跃关闭事件与删除留存/围栏），对重命名与草稿重放返回明确 `409`，且不影响普通 `mission.abort`。
5. **浏览器隔离工进程网络策略代次横向审计（`DP-01`）**：
   - 全仓核查 `packages/opencorvus/src/browser-use/service.ts` 全部 6 处 `this.policy(...)` 调用点：`operatorRequest`（293-317）是唯一一次分配 `_networkGeneration` 后先后发往 `action: "tabs"` 校验与真实写操作（`operator_input`/`set_viewport`/`operator_eval`/`session`）的分支；且分配在 `await takeover` / `await tabs` 之前还存在跨异步交错失序风险。根因修复为提供单一底层派发方法，使每次 `host.request` 在发送瞬间严格单调分配各自新鲜 `_networkGeneration`。
6. **JS SDK 头部合并与 `304 Not Modified` 横向审计（`DN-01` / `DN-04`）**：
   - 审查 `packages/sdk/js/script/build.ts` 生成逻辑：`sdk.gen.ts` 中所有带 JSON 体的操作展开 `{ "Content-Type": "application/json", ...options.headers }` 静默丢失 `Headers` 实例与 `[string, string][]` 元组数组；`client/utils.gen.ts` 的 `mergeHeaders` 仅对 `Headers` 调用 `headersEntries`，对元组数组误用 `Object.entries` 产生 `"0": "x-opencorvus-directory,..."` 垃圾头；`client/client.gen.ts` 仅判断 `response.ok`，把 OpenAPI 明确声明的空体 `304 Not Modified`（`/attachment/*`、`/task/:id/board`）落入错误分支并变成空对象 `{}`。根因在生成器 `build.ts` 统一修复 `mergeHeaders`（支持 `Headers` / 元组数组 / 普通对象）、改写生成操作使用 `mergeHeaders` 合并默认头与用户头，并在 fetch 客户端中将 `response.status === 304` 作为类型化未变更响应处理（`data: undefined`, `notModified: true` / 不走 `error: {}`）。
7. **可选 JSON 请求体验证单一边界（`DN-02`）**：
   - 全仓核查 `packages/opencorvus/src/server/validator.ts` 与全部 7 处 `validateOptionalJsonRequestBody` 调用方：将字节读取、0 字节显式可选缺省（无论是否携带 `Content-Type: application/json`，仅当 schema 允许可选/空默认时生效）、非空体强制 `application/*json` 媒体类型校验、重复键检测与单次 `JSON.parse` 收口为统一核心逻辑。
8. **跨界面同名消歧与单一事实来源（`DN-03` / `DO-02` / `DO-03` / `DO-04`）**：
   - `artifact-space/query.ts:351-378` 计算列表/搜索碰撞映射时加入了 `archiveCond`/`forkCond`，而 `getArtifactSpaceEntry`（522-556）基于全量存活项目集合计算，导致归档兄弟后详情带 `(#short4)` 而默认列表/搜索不带且搜不到。修复为列表、搜索、详情共享同一套预可见性存活碰撞映射。
   - `work-ledger/candidate-query.ts` 与 `work-ledger/projection.ts` + `transport-protocol/src/work-ledger.ts` 尚未产出后端预过滤稳定 `disambiguator`，且仅对原始标题/标识做字面匹配，导致命令面板 `Ctrl+K` 粘贴 `(#oIKQ)` 零命中、搜索缩至单条时丢失 `(#oIKQ)`。修复为在后端 Work Ledger 投影前计算规范 `disambiguator` 并在 SQL/查询层同步支持裸标识与 `(#short4)` 匹配，前端 `CommandPalette` 直接消费该稳定 `disambiguator`。
   - `ArtifactSpaceInspector.tsx` 标题/提示/操作名称与 `ArtifactSpaceCard.tsx` 下载及跳转来源无障碍名补齐 `item.disambiguator`，保证隐藏图库展开检视时同名文档依然唯一可辨。

---

## Wave 181 · 后端、传输协议与 JS SDK 根因修复清单（14 项，全部 `[CLEAN]`）

| 编号 | 级别 | 目标文件 | 根因修复方案 |
|---|---|---|---|
| **DM-01** | P1 | `packages/opencorvus/src/session/assistant-commits.ts`, `session/message-row-writers.ts` | 允许 `completeInterruptedAssistantInTransaction` 封闭未完成 `text`/`reasoning` 段的 `time.end`（内容不变、单调结束时间）复用已受理活动结算围栏（`allowAcceptedActivitySettlement: true`），不再在待结停止波次下抛 `ExecutionCancellationError`。 |
| **DM-02** | P2 | `packages/opencorvus/src/task-api/cancellation.ts`, `engine/task-agent-lifecycle.ts` | 在 `task.stop.settled` 落盘前，针对已被中止的编排器与代理会话精确轮次（`inputMessageID`）确保已持久化 `terminal/aborted` 生命周期回执，避免保留 `idle`；保留已有终态且不越界影响后续输入。 |
| **DM-03** | P2 | `packages/opencorvus/src/agent/worker-settlement.ts`, `session/status-publication.ts` | 当子工作树物理目录已消失时，通过所属项目主目录（`Project.get(session.projectID).worktree`）与持久化会话信息提交工作节点终态，不因失效子目录抛出 `ProjectDirectoryIntegrityError` 伪造为 `terminal/error`。 |
| **DM-04** | P1 | `packages/opencorvus/src/server/native-control-peer.ts`, `server/routes/session/lifecycle.ts` | 校验工作树会话中止归属时按项目身份 + 目标会话目录匹配（允许所属主项目向本项目的链接工作树会话下发中止），保留 `expectedInputMessageID` / `expectedControlID` / standby 边界。 |
| **DM-05** | P2 | `packages/opencorvus/src/server/task-create-preflight.ts`, `server/http-app.ts` | 在 `prepareTaskCreateDirectory` 执行 `mkdir` / `git init` 前先检查已注册沙箱目录归属；若路径缺失但已被登记为注册沙箱，直接抛出 `Project.DirectoryIntegrityError`（`409` / 完整性错），不在磁盘新建嵌套 `.git`。 |
| **DM-06** | P2 | `packages/opencorvus/src/server/project-route-context.ts`, `server/routes/panel.ts` | 将显式创建入口 `POST /session/provision` 与参数合法的 `POST /panel/message`（含 `/stream`）纳入权威持久项目注册边界（或在创建前完成受控注册），消除未注册 Git 目录首用 `500 UnknownError`，并保持被动读与非法请求不注册。 |
| **DM-07** | P1 | `packages/opencorvus/src/project/instance-admission.ts`, `project/project-identity.ts` | 缓存条目记录发现期目录物理标识（`dev:ino`）与 Git 公共根；热缓存命中时验证当前目录身份与 Git 公共根未漂移，一旦磁盘目录被替换为其他 Git 仓库立即失效旧条目并进入权威冷发现返回 `409`。 |
| **DM-08** | P2 | `packages/opencorvus/src/mission/execution-closure-facts.ts`, `server/routes/mission.ts`, `mission/session.ts` | 在事务内统一判定“删除进行中”（活跃 `mission.execution.closing` 且 `source === "mission.delete"`，或已有删除留存/围栏），在 `PATCH /mission/:id/title` 与 `POST /mission/draft` 重放中拒绝并返回类型化 `409`，不影响普通 `mission.abort`。 |
| **DN-01** | P1 | `packages/sdk/js/script/build.ts`（并重新生成洁净 SDK 文件） | 在 `mergeHeaders` 支持 `Headers`、`[string, string][]` 元组数组与普通对象，并将生成操作中的 `{ "Content-Type": "application/json", ...options.headers }` 统一替换为 `mergeHeaders({ "Content-Type": "application/json" }, options?.headers)`，修复显式 `x-opencorvus-directory` 静默丢失。 |
| **DN-02** | P2 | `packages/opencorvus/src/server/validator.ts` | 统一可选与必选 JSON 请求体解析：0 字节体（无论是否带 `Content-Type: application/json`）对可选体路由回落缺省值并校验 schema；所有非空体统一强制 `application/*json` 媒体类型并检查重复键。 |
| **DN-03** | P2 | `packages/opencorvus/src/artifact-space/query.ts` | 列表、搜索与详情共享同一份未施加归档/派生过滤的存活碰撞映射（仅在结果查询与计数阶段应用 `archiveCond`/`forkCond`），消除归档兄弟后详情带 `(#short4)` 而图库/搜索丢失且搜不到的分裂。 |
| **DN-04** | P2 | `packages/sdk/js/script/build.ts`（并重新生成洁净 SDK 客户端） | 在生成 fetch 客户端中显式识别 `response.status === 304`（空体未变更），不再走 `!response.ok` 错误分支返回空对象 `{}`，而返回携带 `response`/`request` 且 `error: undefined` 的成功未变更结果。 |
| **DP-01** | High | `packages/opencorvus/src/browser-use/service.ts` | 在单一底层派发边界为每次 `host.request` 分配独立单调递增 `_networkGeneration`，彻底消除 `operatorRequest` 复用同一代次导致隔离浏览器导航、视口调整、标签切换、关闭与重连全部报 `400 Stale browser network policy generation`。 |
| **DO-02-BE / DO-03-BE** | Med/Low | `packages/transport-protocol/src/work-ledger.ts`, `packages/opencorvus/src/work-ledger/candidate-query.ts`, `projection.ts` | 在后端 Work Ledger 预过滤存活同级集合上计算规范 `disambiguator`（挂载于 `WorkLedgerMissionRow` 与 `WorkLedgerTaskRow`），并在 `topRowCandidates` 搜索同时匹配裸标识与 `(#short4)` / `(#short8)` 装饰标识。 |

---

## Wave 182 · Overlay Web UI 根因修复清单（10 项，零触碰 `en-US.json`/`zh-CN.json`）

| 编号 | 级别 | 目标文件 | 根因修复方案 |
|---|---|---|---|
| **DO-01** | High | `packages/overlay/src/store/conversation-ui.artifacts.ts`, `components/interactive-artifact/SpreadsheetArtifact.tsx`, `univer-spreadsheet-adapter.js` | 将可编辑电子表格草稿改为按 `stateKey` + `authority.revision` 索引的响应式单源版本记录 `{ snapshot, revision, publisherID }`：编辑提交、撤销、重做与失焦即时发布新版本，同键其它已挂载实例观察到外部更新后安全重载同步（隐藏态待可见时挂载最新快照），导出前提交进行中编辑，卸载时绝不以旧版本覆盖较新修订。 |
| **DO-02 & DO-03** | Med/Low | `packages/overlay/src/components/CommandPalette.tsx`, `CommandPalette.commands.ts` | 放宽并对齐前端子项二次匹配以识别 `row.disambiguator` 与 `(#short4)`；渲染标签与无障碍名称优先采用后端预过滤稳定 `disambiguator`，确保单条命中依然保留 `(#oIKQ)` / `(#d1df)`。 |
| **DO-04** | Medium | `packages/overlay/src/components/ArtifactSpaceInspector.tsx`, `ArtifactSpaceCard.tsx`, `styles/surfaces/artifact-space.css` | 在 `ArtifactSpaceInspector` 标题栏外置不收缩 `item.disambiguator`、同步标题 `title` 与项级操作（置顶、下载、引用、跳源）无障碍名称，并为 `ArtifactSpaceCard` 下载/跳源按钮补齐消歧名称。 |
| **DO-05** | Low | `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` | 为 `.msg-artifact[data-artifact-workspace]:popover-open` 增加 `grid-template-columns: minmax(0, 1fr)` 及头部 `min-width: 0`，确保 125% 英文长文档标题不挤出右侧 `Close` 按钮命中区与焦点环。 |
| **DP-02** | Medium | `packages/overlay/src/components/workspace-search-model.tsx` | 区分新查询与选择性替换后的同查询刷新：仅清理本次被实际修改文件的行级排除，保留未改动文件与被用户排除文件的 `dismissedFiles` / `dismissedMatchKeys` 及折叠状态，避免替换单文件后已排除结果死灰复燃进入下一次 Replace all。 |
| **DP-03** | Medium | `packages/overlay/src/styles/surfaces/side-chat.css` | 在 `@container side-chat (max-height: 290px)` 与窄宽（`max-width: 420px`）组合边界下保持状态与动作单行紧凑排版（文本单行截断不折新行、保留可达状态），释放 ~22px 给消息滚动区，使 `327×220` 短窄分屏滚动到底部同时完整呈现最新回复正文、时间戳与 `Quote in main conversation`。 |
| **DP-04** | Medium | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`, `workspace.03a-editor-preview.css` | 为 `.file-editor-table-preview .msg-artifact-table__scroll` 设立包含粘性表头与至少一整行数据的最小高度（并在窄短分屏压缩编辑提示与分页条高度），彻底消除外部冲突横幅下表格只剩 16px 裁切细缝的问题，同时维持单一有界内滚与粘性表头。 |
| **DP-05** | Medium | `packages/overlay/src/components/right-dock/split-interactions.ts`, `views.body.tsx` | 从容器尺寸减去分隔条与次窗格标题头后、与 CSS 网格轨道完全一致的最小轨道计算出单一受限分屏比例区间 `[minRatio, maxRatio]`，统一驱动指针拖拽、键盘 `ArrowUp`/`ArrowDown`/`Home`、存储比例以及 `aria-valuenow` / `aria-valuemin` / `aria-valuemax`，消除越界虚报与反向停滞。 |
| **DP-06** | Low | `packages/overlay/src/components/TextPart.tsx`, `FileEditorPane.preview-navigation.ts`, `FileEditorPane.body.tsx`, `FileEditorPane.tsx` | 将文档内 `#section` 点击结果与大纲跳转结果接入 `FileEditorPane` 同一个 `linkedSectionMiss` 状态所有者：本地 `#missing` 锚点即时展示缺失提示，任何有效同文档/跨文档/大纲跳转成功后立即清除旧提示。 |
| **DP-07** | Low | `packages/overlay/src/components/terminal/PaneToolbar.tsx`, `terminal/views.tsx` | 在终端 `exited` 状态由退出横幅单一承担“将最近终端输出发送到对话”（隐藏工具栏重复按钮），并将 `More` 按钮置于自然键盘顺序中 `Find` 之前，使退出态键盘顺序精准满足 `Find → Send recent terminal output to chat → Restart terminal` 且保留 `More` 完整键盘可达性。 |

---

## 验证计划

1. **Wave 181 自动化契约验证**：
   - 新增聚焦正向契约测试 `packages/opencorvus/test/round29-backend-astra-remediation.test.ts` 与 `packages/sdk/js/test/round29-sdk-headers-304.test.ts`，覆盖 `DM-01`–`DM-08`、`DN-01`–`DN-04`、`DP-01`、`DO-02-BE`/`DO-03-BE`。
   - 复跑 Round 28 回归测试、类型检查（`transport-protocol`、`sdk/js`、`opencorvus`）与 `bun run check:module-topology`。
2. **Wave 182 真实可见 Chromium 实机视觉复验（端口 `18855` / `18865`）**：
   - 执行 `bun run --cwd packages/overlay typecheck && bun run --cwd packages/overlay check:i18n && bun run --cwd packages/overlay build`。
   - 启动真实 OpenCorvus 服务端（`18855`）+ 本地严格流式模拟模型（`18865`，校验 `nonStreamingCount === 0`），通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`, `--force-device-scale-factor=1`），实机复验全部 10 项 UI 修复（覆盖 EN/ZH、Light/Dark、100%/125% 及 `1100×760`/`1440×900` 边界），零 `pageerror`、零意外 `console.error`，并逐张用 `read_file` 目视确认所有验收截图；`finally` 释放全部端口并验证 `18855:OK 18865:OK`。

---

## Delivery Ledger（已交付并全量复验）

- **Wave 181（后端 / 传输协议 / JS SDK 修复与洁净 SDK 产物同步）**：`1668e10d2`（30 个文件）
  - 自动化契约与回归验证：`bun test packages/opencorvus/test/round29-backend-astra-remediation.test.ts packages/sdk/js/test/round29-sdk-headers-304.test.ts packages/opencorvus/test/round28-backend-astra-remediation.test.ts` -> **27/27 PASS**（Round 29 后端 12/12 + JS SDK 4/4 + Round 28 回归 11/11，141 处断言 0 失败）。
  - 类型与拓扑门禁：`packages/transport-protocol`、`packages/sdk/js`、`packages/opencorvus` 全量 `tsc --noEmit` 通过；`bun run check:module-topology` 通过（2,160 个模块、12,844 条静态边、0 静态环、0 服务端环、11 项洁净导入检查通过）。
- **Wave 182（Overlay Web UI 10 项根因修复）**：`f700f67d3`（21 个文件，零触碰 `en-US.json`/`zh-CN.json`）
  - 构建与契约门禁：`packages/overlay` `tsc --noEmit` 通过、`check:i18n` 通过（2 种语言、6,098 个顶层键）、`vite build` 通过、`check:renderer-surface` 通过。
  - Windows Node.js Playwright 可见有头 Chromium 实机视觉复验（隔离端口 `18855` / `18865`，`headless: false`，`--force-device-scale-factor=1`）：
    - 严格流式模型计数：`32/32` 流式（`nonStreamingCount === 0`），`pageErrors = []`，`consoleErrors = []`。
    - 全部 10 项 UI 修复实机数据与高分辨率截图逐张目视确认通过：
      - `DO-01`：Space 编辑 `B1` (`19 -> 55`) 并经 Undo/Redo 后，Space 与源聊天导出 CSV 均为 `"Temperature","55"\r\n"Pressure","31"` 且视觉一致。
      - `DO-02` & `DO-03`：命令面板 `Ctrl+K` 精确搜索 `(#VaDG)` 命中 1 条，裸短标识 `VaDG` 收敛至单条时仍保留稳定后缀 `(#VaDG)`。
      - `DO-04`：展开态 Artifact Space 检视器双同名文档清晰区分 `(#5rR5)` 与 `(#tLNq)`，项级操作无障碍名唯一。
      - `DO-05`：`1100×760` 125% 英文超长文档弹窗 `Close` 按钮完整落框（右缘留白 `200.8px`，`rightEdgeHitIsButton: true`）。
      - `DP-02`：选择性替换 `docs/delta.txt` 后完整保留 `beta.ts:2` 行排除与 `docs/nested.md` 整文件排除，`Replace all` 确认框精准为 `1 match across 1 file`。
      - `DP-03`：`327×220` 短窄分屏中英文双语完整呈现最新回复与引用按钮（`replyUnclipped: true`、`quoteUnclipped: true`）。
      - `DP-04`：触发真实外部冲突横幅（`conflictBannerVisible: true`）下，英文浅色与中文深色 CSV 表格内滚区均维持 `150.3px`（表头 `38.5px` + 数据区 `111.8px` >= 3 整行，`fitsFullRow: true`）。
      - `DP-05`：`1100×760` 125% 水平分隔条精确受限于物理区间 `[46..54]`，到顶即停且首次 `ArrowUp` 立即回退（`54 -> 49`，`y: 396 -> 368`）。
      - `DP-06`：同文档点击无效锚点 `#missing` 即时提示缺失，点击有效锚点 `#details` 跳转并立即清除提示。
      - `DP-07`：退出态终端工具栏不再重复显示发送按钮（`toolbarSendCountWhileExited: 0`），键盘 Tab 序精准为 `More → Find → Send recent terminal output to chat → Restart terminal`。
    - 退出后端口复核：`18855:OK 18865:OK`。
- **Wave 181 门禁分层收口与 OpenAPI / SDK / 双语文档同步**：`982cb3fe1`（6 个文件：将 `PATCH /mission/:id/title` 事务性重命名收口至 `packages/opencorvus/src/mission/retention.ts`，精准同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` 与中英 `api.mdx`，零污染预存脏路由；`docs:check`、`check:control-lease-owners`、`check:package-topology`、`sync-version`、`generate-website-boundary` 与 `module-topology` 全部通过）。
- **规格与索引归档更新**：`3a8717e66`（及本台账增补提交，`bun run check:architecture-index` 全绿通过）。

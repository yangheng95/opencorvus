# OpenCorvus Harness 第九轮 Astra 实机深度审计（Slices AC–AF，端口 18131–18135，36 项独立缺陷 / 31 项零冲突根治）与源码优化方案

- **日期**：2026-12-27
- **状态**：已完成实现、后端/非 UI 契约回归与可见 Chromium 视觉复验（4 路隔离只读 Astra 实机深测确认 37 条记录 / **36 项独立缺陷**，其中 `AE-10` 与 `AF-06` 为双切片独立命中同一根因；本轮零冲突根治 **31 项**，含 **全部 7 项 P1 100% 清零**、**18 项 P2**、**6 项 P3**；其余 5 项因并发脏文件严格隔离登记延后）
- **实机取证基线**：`f286f3622` → `51abb0d57`
- **隔离运行端口**：`18131` / `18136`（Slice AC）、`18132` / `18137`（Slice AD）、`18133` / `18138`（Slice AE）、`18134` / `18139`（Slice AF）、`18135`（修复后可见有头 Chromium 视觉复验）；审计端口已全部验证零监听、零临时目录、零仓内写入
- **交付提交**：Phase A 后端 `7f1154b3c`（32 files）、Phase B 前端 `a51c40af6`（25 files）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路独立只读 Astra 实机深测取证总览

| 切片 | 隔离端口 | 量化实机覆盖与冷重启 | 覆盖子系统 | 确证缺陷 | 并发脏文件隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice AC** | `18131` / `18136` | 588 HTTP / 1,312 SSE / 3 票据 WS / 4 真实 PTY / 200 流式请求 / 145 SQLite / 5 次冷重启（45 会话用量全量对账，0 残留） | 会话执行/队列/插队/驻留/中止恢复、工作树分支与幂等重放、Windows 大小写回退、Task 取消终态收敛、PTY 与 Git VCS | **5**（2 P1 / 2 P2 / 1 P3） | 0 | **`AC-01`..`AC-05`**（5 项：**2 P1** / 2 P2 / 1 P3） |
| **Slice AD** | `18132` / `18137` | 568 HTTP / 50 SDK / 40 CLI / 411 SSE / 100 MCP / 56 SQLite / 4 次冷重启（0 凭据泄露、0 残留；同步复验 Round 8 `Z-01`/`Z-02`/`Z-05`/`AA-B1`/`Z-07` 全绿） | 定时调度与事件订阅、声明式 Hooks 与权限、产物空间与附件、技能/专家团/MCP、渠道入站与附件、全量 CLI/SDK 一致性 | **8**（2 P1 / 5 P2 / 1 P3） | 0 | **`AD-01`..`AD-08`**（8 项：**2 P1** / 5 P2 / 1 P3） |
| **Slice AE** | `18133` / `18138` | Node.js 可见有头 Chromium（`headless: false`），**225 张全视口 PNG**（`en-US` 深色 & `zh-CN` 浅色，`1280×720`/`1440×900`，`90%/100%/110%` 缩放，2,340 HTTP，0 页异常，0 残留） | 核心工作台：JSON 树导出、终端引用、窄停靠栏标签与 Save All、Git Unified 折行、浏览器自源错误、QueueDock/SideChat/RailNotice 焦点、慢格式化超时、工作树徽标与窄编辑器字号 | **13**（1 P1 / 8 P2 / 4 P3） | `AE-05`（`ChatComposer.submission.ts` / `composer-command.ts` 并行脏）、`AE-11`（`i18n/*.json` 并行脏） | **`AE-01`..`AE-04`, `AE-06`..`AE-10`, `AE-12`, `AE-13`**（11 项：**1 P1** / 7 P2 / 3 P3） |
| **Slice AF** | `18134` / `18139` | Node.js 可见有头 Chromium（`headless: false`），**480 张全视口 PNG**（12 视口/缩放/双语组合，228 设置页签与 48 渠道弹窗几何实测，0 页异常，0 残留） | 定时自动化循环与完成语义、Windows 隔离注册表发现、飞书/渠道弹窗粘性底栏焦点遮挡、服务商编辑返回焦点、缩放重置焦点、环境悬空 ARIA、MCP 传输异常本地化、远端空技能索引与 RSI 预算提示 | **11**（2 P1 / 7 P2 / 2 P3；其中 `AF-06` 与 `AE-10` 合并） | `AF-03`/`AF-11`（`i18n/*.json` 并行脏）、`AF-08`（`project-runtime/views.tsx` 并行脏） | **`AF-01`, `AF-02`, `AF-04`, `AF-05`, `AF-06`（并 `AE-10`）, `AF-07`, `AF-09`, `AF-10`**（7 项独立：**2 P1** / 5 P2） |
| **合计（去重）** | `18131`–`18135` | **1,156+ 后端 HTTP / 1,723 SSE / 40 CLI / 50 SDK / 100 MCP / 9 次冷重启 / 705 张审计截图** | 全栈实机深测 | **36 项独立（7 P1 / 21 P2 / 8 P3）** | 5 项清晰登记延后 | **31 项根治（全部 7 P1 / 18 P2 / 6 P3）** |

> 主协调器已通过 `read_file` 人工复核 12 张关键原始缺陷主证截图（`AE`: `61-wrap`、`89-md-narrow`、`105-three`、`121-inner`、`146-wrap-on`、`222-zh-worktree`；`AF`: `041-provider-return-focus`、`042-provider-test`、`338-mcp-zh`、`401-reset-zh`、`470-short-summary-history`、`478-mattermost-tab`）。

### 3. 横向共性根因审计结论（遵循 `AGENTS.md` 第一节）

1. **自动压缩与已完成回复终态收敛共性故障（`AF-01` P1）**：
   - `session/processor-stream-attempt.ts:640-646` 对已完成终态回复（`finish = "stop"`、无待执行工具调用）仍因单次请求令牌超阈值置位 `ctx.needsCompaction = true`，导致 `processor.ts:810` 返回 `"compact"` 并排入 `auto: true` 压缩；随后 `loop-active-turn.ts:290-303` 在执行压缩前先 `flushCallbacks`（使调度器/自动化立即标为 `Succeeded`），紧接着压缩写入摘要 `S1`，下一轮 `Message.filterCompacted` 隐藏原已完成回复 `A1`，`collectLoopState` 误判源用户输入未回复从而再次执行完整工作轮次，陷入 **223 步 / 111 次压缩** 的无限循环。
   - **单一事实来源根治**：① `processor-stream-attempt.ts` 仅在存在后续工具步骤（`finish?.includes("tool")` 或 `pendingBatchToolCalls.size > 0`）时触发响应式后置压缩，终态 `stop` 回复不再触发无意义后置压缩（后续新消息由既有预测性压缩统一覆盖）；② `loop-active-turn.ts` 判定 `lastUser` 是否已存在完成回复时同时检查完整持久 `inputHistory`（避免压缩检查点覆盖 `A1` 后重放已完成的源输入）。
2. **收件箱受理崩溃恢复与已取消 Task 残余未完成助手共性故障（`AC-01` P1 + `AC-02` P1）**：
   - `AC-01`：`session/inbox-admission.ts` 原子落库用户消息（`skipPendingDelivery: true`）并写入 `"admitted"` 事件后即清掉 `owner.inbox_wake_seq`；若进程在首条助手消息落库前崩溃，重启时 `host-recovery.ts` 仅扫描未完成助手与失败提问，重放 `enqueueAndWake` 仅转移未消费 wake，`/inbox/resume` 仅查待处理队列，导致已受理用户输入永久搁浅。根治：在共享 `session/inbox-replay.ts` / `inbox.ts` 新增单一权威查询 `findStrandedAdmittedInboxInput`（关联 `"admitted"` 事件、已死亡/缺席 `SessionPromptOwner`、无已收敛回复且无操作员停止），在启动恢复（`host-recovery.ts`）、幂等重放（`inbox-runner.ts:enqueueAndWake`）与恢复入口（`resumeParked`）统一以原 `messageID` 驱动一次（绝不重复入队用户消息）。
   - `AC-02`：`engine/task-root-ingress-scan.ts:568-583` 在 `projection.state === "terminal_inapplicable"`（已停止）时跳过 `recoverTaskRootActivationOwner`，直接封存吸收态处置并永久遗留死进程激活的未完成助手消息与过期租约。根治：封存任何吸收态处置（含 `terminal_inapplicable`）前，若存在未释放租约或未完成助手消息，必须先执行 `recoverTaskRootActivationOwner` 终结未完成助手并释放死租约；启动阶段同时清理已封存停止态 Task 的死属主未完成助手且不重排执行。
3. **跨边界校验与错误分类分裂（`AD-01` P1、`AD-02` P1、`AD-03`..`AD-08`、`AF-10`、`AC-04`/`AC-05`、`AF-02` P1）**：
   - `AD-01`：渠道入站先写 `ChannelIngressAcceptedTable` 后才做 `ControlMessageInput` 非空校验，导致空白消息报 500 并永久锁死 `request_id` 为 409。改为在事务写入前校验 `hasAuthoredInput`（保留纯附件与 `interaction` 回复语义）并返回规范 400。
   - `AD-02`：抽取单一 RFC 5987 `formatContentDisposition` 供 `server/routes/channel.ts` 与 `server/routes/attachment.ts` 共用，解决中文/`№`/Emoji 附件下载 500。
   - `AD-03` & `AD-08`：在 `scheduler/event-definitions.ts` 与 `scheduler/schedule-operation.ts` 统一使用类型化 400 `EventJobValidationError`（经 `server/error-handler.ts` 映射，替代绕过 Hono `instanceof Error` 的手动 `new z.ZodError`），同时拒绝空白 `name`/`eventType`/`prompt` 与草稿 Mission 订阅（零触碰脏文件 `experimental.ts`）。
   - `AD-04`/`AD-05`/`AD-06`/`AF-10`：统一技能导入 UTF-8 解码错误、Git 源语法校验、空 Git 仓库目录校验、空/不可达远端技能索引至现有类型化 400 边界（不泄漏内部暂存目录）。
   - `AD-07`：`server/routes/channel.ts` 与 `server/routes/gateway.ts` 共享同一渠道入站响应映射（含 `409 ChannelIngressConflict`）。
   - `AC-04`/`AC-05`：`session/fork-session.ts` 与 `server/routes/session/lifecycle.ts` 在重放查重前先校验 `side-chat + worktree`（类型化 400），并对 `requestID` 命中既有分支时校验 `purpose`/`isolation`/`messageID`/`throughMessageID`/`settledOnly` 一致性，变更意图返回类型化 409 `SessionForkReplayConflictError`。
   - `AF-02`：`provider/discovery/probes.ts` 在隔离测试根（`OPENCORVUS_TEST_PROCESS_ROOT` / `OPENCORVUS_TEST_HOME`）下跳过宿主全局 Windows `HKCU\Environment` 注册表扫描。
   - `AC-03`：`snapshot/index.ts` 与 `snapshot/checkpoint.ts` 保留 Windows 纯大小写重命名的原始拼写并在回退锁内执行安全两段大小写重命名与回执记录。

---

## 本轮实施计划

### Phase A：后端、安全、恢复、协议与 OpenAPI/SDK（17 项，6 P1 / 9 P2 / 2 P3）
覆盖：`AF-01`、`AC-01`、`AC-02`、`AC-03`、`AC-04`、`AC-05`、`AD-01`、`AD-02`、`AD-03`、`AD-04`、`AD-05`、`AD-06`、`AD-07`、`AD-08`、`AF-02`、`AF-10`（注：`AD-07`/`AC-04` 同步 OpenAPI、SDK 类型与中英文 API 文档）。

### Phase B：Overlay Web UI（14 项独立修复，1 P1 / 10 P2 / 3 P3，零触碰脏 `i18n/*.json`）
覆盖：`AE-01`（P1，JSON 树下载保留原文档草稿与原文件名）、`AE-02`（终端软折行引用合并）、`AE-03`（右停靠栏批量保存状态移至独立子栏并保底活动标签宽度与键盘隔离）、`AE-04`（Git Unified Wrap 宽度约束）、`AE-06`（浏览器预览 `self-origin` 结构化拒绝且不展示无意义重试）、`AE-07`（QueueDock 移动/插队保留行动作焦点）、`AE-08`（Side Chat 受理发送保持输入框挂载且关闭警告回焦）、`AE-09`（编辑器保存超时对齐服务端 30s 格式化预算）、`AE-10`/`AF-06`（末条侧栏通知回焦真实工作账本控件）、`AE-12`（工作树徽标平滑省略不截半字）、`AE-13`（窄编辑器保留字号调整控件）、`AF-04`（Dialog 正文独立滚动容器彻底消除粘性底栏遮挡 Tab 聚焦末项）、`AF-05`（ProviderEditor 放弃确认点继续编辑回归触发控件且不离屏）、`AF-07`（缩放重置聚焦可见 `Slider.Thumb`）、`AF-09`（MCP 传输错误摘要本地化并将原始异常收入详情折叠区）。

### 并发脏文件延后登记（5 项）
- `AE-05`（P2）：`ChatComposer.submission.ts`、`composer-command.ts` 当前存在并发任务改动。
- `AE-11`（P3）、`AF-03`（P2）、`AF-11`（P3）：依赖当前并行脏文件 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 新增或修改文案。
- `AF-08`（P3）：`packages/overlay/src/components/project-runtime/views.tsx` 当前存在并发任务改动。

---

## 验证结果与交付台账

### 1. Phase A 后端与协议验证（全部通过）
- **正向契约测试**：`bun test --cwd packages/opencorvus test/harness-round9-astra-remediation.test.ts` — **11 pass / 0 fail（47 expect）**，覆盖 `AD-01`、`AD-02`、`AD-03`、`AD-04`、`AD-05`、`AD-06`、`AD-07`、`AD-08`、`AC-01`、`AC-03`（Windows 双向纯大小写重命名回退实测）、`AC-04`、`AC-05`、`AF-01`、`AF-02`、`AF-10`。
- **关联回归与静态门禁**：
  - `packages/opencorvus` `typecheck`（`tsc --noEmit`）：0 错误。
  - `bun run check:module-topology`：2055 modules / 11916 static edges / **0 static cycles / 0 server cycles** / 11 clean imports passed。
  - `bun run check:control-lease-owners`：21 owners / 23 acquire sites passed。
  - `bun run check:package-topology`：10 workspace packages / 0 cycles。
  - `bun run check:dead-code`（knip 全 10 workspace）：通过。
  - `packages/opencorvus/test/session/compaction-single-step.test.ts`：全量通过。

### 2. Phase B Overlay 非 UI 契约测试、构建与可见 Chromium 实机视觉复验（端口 `18135`，全部通过）
- **纯非 UI 逻辑测试**：
  - `bun test --cwd packages/overlay test/harness-round9-ui-contracts.test.ts` — **4 pass / 0 fail（14 expect）**（覆盖 `AE-01` 重复后缀、`AE-02` 终端软折行重拼、`AE-06` 同源/回环等价识别、`AF-09` 双语 MCP 流式传输错误本地化）。
  - `bun test --cwd packages/overlay test/artifact-export-filenames.test.ts` — **11 pass / 0 fail（16 expect）**。
- **构建与静态门禁**：
  - `packages/overlay` `check:i18n`：2 locales / 5913 keys 通过。
  - `packages/overlay` `build`（`vite build` + `check:renderer-surface`）：构建与渲染面检查通过（1 assignment, 1 declared global）。
  - `packages/overlay` `check:css-tokens`：本轮修改文件 `dialog.css`、`workspace.04-dock-foundation.css`、`changes.03-workspace.css`、`header.css`、`workspace.03b-editor-code.css` 均零未解析 token（仅存并行脏文件 `DocumentTools.css` 外部告警，未触碰）。
- **Node.js 可见有头 Chromium（`headless: false`，隔离端口 `18135` / mock `18140`，零残余监听）人工 `read_file` 逐张视觉核验**：
  - `01-af06-rail-notice-after-dismiss-en.png`（`AE-10` / `AF-06`）：关闭末条侧栏提醒后焦点落至真实 `work-ledger-new-chat`（New chat）控件并显示焦点环与提示，不再掉回 `BODY`。
  - `02-af04-feishu-tab-en.png` & `04-af04-mattermost-tab-zh.png`（`AF-04`）：`1280×720` `100%` 下 `Tab` 聚焦至渠道表单末项（Mattermost `Webhook 路径` `/mattermost` 位于 `y=582..616`，底栏位于 `y=628..679`），**重叠 `0 px`**，中心命中点即为 `<input>`。
  - `03-af07-zoom-reset-zh.png`（`AF-07`）：视图 → 缩放重置至 `100%` 后焦点落在可见 `18×18 px` 具名 `.oc-slider-thumb`（`role="slider"`，`aria-label="缩放"`）并保留完整焦点环。
  - `05-af05-provider-keep-editing-zh.png`（`AF-05` + `AF-02`）：① 服务商编辑底端点击取消 → 继续编辑后焦点保留在视口内 `取消` 按钮（`y=359..389`，`inViewport=true`）；② 隔离环境 `OPENCORVUS_TEST_PROCESS_ROOT` 下零宿主注册表服务商泄漏。
  - `06-af09-mcp-error-zh.png`（`AF-09`）：中文 MCP 连接页对 `Streamable HTTP error: Unexpected content type: text/plain` 渲染本地化摘要 `无法连接到远程 MCP 服务。` 并提供 `详细信息` 折叠展开区。
  - `08-ae01-json-tree-download-menu-zh.png`（`AE-01` P1）：JSON 树状预览下载菜单项为 `tree.json`，实测下载文件名 `tree.json`，内容与原 `238 B` 草稿字节级完全一致。
  - `09-ae03-ae13-narrow-dock-dirty-zh.png` & `10-ae03-save-all-status-bar-zh.png`（`AE-03` + `AE-13`）：`320 px` 窄停靠栏双脏文件场景下活动标签保持 `147–152 px` 清晰可读，3 个溢出标签均带 `inert`，点击全部保存后进度状态 `保存中 1 / 2` 独立显示于标签栏下方子栏，底部状态栏 `A-`/`A+` 字号调整控件完整可见可用。
  - `11-ae04-git-unified-wrap-zh.png`（`AE-04`）：宽审阅面板（`566 px`）Git Unified Wrap 模式下 300+ 字符长行在面板内完整折行，水平溢出 `0 px`，`Stage hunk` 完整可见。
  - `12-ae06-browser-self-origin-zh.png`（`AE-06`）：内置浏览器访问自身 OpenCorvus 源 `http://127.0.0.1:18135/ui` 显示 `data-reason="self-origin"` 的嵌入阻止说明卡片并隐藏无效 `Retry` 按钮。
  - 隔离端口复检：`netstat -ano` 对 `18130`–`18140` 确认 **0 条 `LISTENING`**。

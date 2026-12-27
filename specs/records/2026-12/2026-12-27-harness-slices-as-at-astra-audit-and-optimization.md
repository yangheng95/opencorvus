# Harness Slices AS–AT Astra 实机深度审计与源码优化记录（2026-12-27）

## Recall（任务记忆与约束核对）

- **用户原始要求**：继续指挥 Astra（`gpt-6.3-astra`，`model_reasoning_effort="xhigh"`）实机测试 OpenCorvus Harness（编排与运行时测试框架）中的破碎感、矛盾感与任何历史债，并根据调查与知识直接对源码进行优化。
- **验收指标**：
  1. 双轨只读隔离实机审计（Slice AS 后端与控制面 / Slice AT 可见有头 Chrome 浏览器 UI）全部完成且 0 审计源码写入、0 审计进程残留。
  2. 对 Slice AS 确认的 7 项后端/契约问题（`AS-01`–`AS-07`）和 Slice AT 确认的 5 项界面/交互问题（`AT-01`–`AT-05`）共 **12 项缺陷**完成源码根因分析、零冲突根因修复与聚焦正向测试验证。
  3. 严禁新增或运行任何 UI（User Interface，用户界面）自动化测试；所有 `AT-01`–`AT-05` 界面修复必须重新构建 `packages/overlay/dist-vite`，通过 Node.js Playwright 启动可见有头 Chrome（`headless: false`，隔离端口）执行真实交互并人工查看全部验收截图。
  4. 按 `HEAD` 精确同步 `packages/sdk/openapi.json` 及中英文 `api.mdx`，通过 `api:routes-check --treeish HEAD`、`docs:check --treeish HEAD`、`check:module-topology`、`check:architecture-index`、`check:i18n`、`check:css-tokens` 与 `typecheck`。
  5. 创建边界清晰、绝不混入并行任务脏改动的 Git 提交，补全本规格与双索引，合入最新 `origin/main` 后自动推送至远端 `main`。
- **硬约束**：
  - 遵守根目录 `AGENTS.md`：先分析并落盘 `specs/` 再修改源码；修复真实根因，禁止 fallback（后备路径）、影子状态、双读写、负向断言测试与 UI 自动化测试；不得覆盖同工作区并行任务的未提交修改；不得使用 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`；不得触碰生产端口 `7878` 或非本任务占用端口；凭据内容严禁进入日志、规格或提交。
- **已读资料与全仓搜索证据**：
  - 审计报告与截图：
    - Slice AS：`C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\slice-as\report.md`（5/5 支柱、247 次受保护 HTTP 交互、97 次流式 SSE 模型请求、3 次冷重启、SQLite 用量精确一致、0 审计写入、0 残留进程）。
    - Slice AT：`C:\Users\hengu\.gemini\antigravity\brain\224c65e9-f209-41ab-bbbc-6b58e23e3c75\scratch\slice-at\report.md`（5/5 支柱、324 张全视口实机截图、9 个流式发布交互产物、0 `pageerror`、0 审计写入、0 残留进程）；已人工逐一复核缺陷截图 `311`、`314`、`322`、`323`、`315`、`318`、`305`。
  - 源码核实与全仓搜索：
    - `packages/opencorvus/src/task-artifact/recovery.ts`、`packages/opencorvus/src/engine/task-scope.ts`、`packages/opencorvus/src/project/task-runtime-root.ts`，及全仓 `rg "taskPrimaryProjectRoot" packages/opencorvus/src` 横向审计结果。
    - `packages/opencorvus/src/engine/rewind.ts`、`packages/opencorvus/test/task-rewind-fact.test.ts`（确认 0 处调用方传 `partID`，仅内部 `clearRewindCursor` 写入 `cursorTime: 0`）。
    - `packages/opencorvus/src/server/error.ts`、`packages/opencorvus/src/server/routes/orchestrator-reads.ts`、`packages/opencorvus/src/server/error-handler.ts`。
    - `packages/opencorvus/src/server/openapi.ts`、`packages/opencorvus/src/server/http-app.ts`、`packages/opencorvus/script/docs/render-api-md.ts`、`packages/opencorvus/script/check/routes.ts`、`.husky/pre-push`。
    - `packages/opencorvus/src/scheduler/automation/commands.ts`、`packages/opencorvus/test/wave17-control-plane-recovery.test.ts`、`packages/opencorvus/test/wave31-provider-config-squad-skill-artifact.test.ts`。
    - `packages/opencorvus/src/orchestrator/dispatch-agent-schema.ts`、`packages/opencorvus/src/orchestrator/dispatch-agent-tool.ts`、`specs/current/architecture/04-extensions.md`。
    - `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`、`packages/overlay/src/services/artifact-timeline.ts`、`git log -S ensureAxisLabelsVisible -p`。
    - `packages/overlay/src/app/work-ledger-stream.ts`、`packages/overlay/src/services/config-load.ts`、`packages/overlay/src/services/composer-model.ts`、`packages/overlay/src/components/ComposerModelSelector.tsx`、`packages/overlay/src/components/ChatComposer.submission.ts`、`packages/overlay/src/store/app.ts`。
    - `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`。
    - `packages/overlay/src/components/interactive-artifact/ChartArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/inline-vega-view.ts`、`packages/overlay/src/services/artifact-vega-layout.ts`。
    - `packages/overlay/src/components/ConfigDialogHost.tsx`、`packages/overlay/src/components/ui/SearchField.tsx`。

---

## 一、并行工作区隔离台账与缺陷总矩阵

本轮修改开始前已核对 `git status --short`：
- 11 个目标源码文件在工作区均完全干净，仅 `packages/opencorvus/src/scheduler/automation/commands.ts` 存在并行任务在 L287–L297 与 L469–L528 的未提交改动；本任务对 `AS-06` 的修改位于 L436–L449（`CreateAutomationBody`），与并行改动行段完全零重叠，提交时将严格保留并行任务差异并仅提交本任务精确差异块。
- 并行任务修改的 `en-US.json` / `zh-CN.json` 不在本轮修改范围内（`AT-05` 通过补齐键盘提交行为令现有双语文案完全如实生效）。

| 编号 | 来源 | 优先级 | 分类 | 现象与实机复现证据 | 根因与精确源码位置 | 修复策略 | 状态 |
|---|---|---|---|---|---|---|---|
| `AS-01` | Slice AS | P2 | 恢复一致性 | 删除带有已发布 Task Artifact 的 Task 后重开项目或冷重启，Bootstrap 恢复日志持续报错 `operational_failure: Task not found` | `packages/opencorvus/src/task-artifact/recovery.ts:110-175` 的 DB 目录发现未过滤 `taskNotDeleted`，且租约内检查读取 `EngineTaskTable` 未检测 `task.deleted` 墓碑，随后调用 `taskPrimaryProjectRoot` 触发 `NotFoundError` | 在 DB 发现查询加入 `taskNotDeleted`；在发布租约内联查 `taskDeletionCondition(taskID)` 墓碑，对当前项目已墓碑化的 Task 干净跳过（保留归档文件、不报故障），同时保留真实孤儿清理与活任务严格校验 | 已根治 (`689973cef`) |
| `AS-02` | Slice AS | P2 | 契约一致性 | `POST /task/:id/rewind` 传入不存在的 `anchor.partID`（如 `prt_ASMissing`）仍返回 HTTP 200 并整条消息回退 | `packages/opencorvus/src/engine/rewind.ts:28-33,46-58` 声明了未实现的 `partID` 可选字段但 `requireMessageAnchor` 完全忽略；全仓搜索确认 0 处调用方使用 `partID` | 删除死字段 `partID` 并对两个 `anchor` 分支启用 `.strict()`，传入不支持的字段时明确返回 `400` 校验错误 | 已根治 (`689973cef` + `ea53fbb26`) |
| `AS-03` | Slice AS | P2 | 契约一致性 | `POST /task/:id/rewind` 传入 `anchor.cursorTime: 0` 返回 HTTP 200 且静默清除回退游标，恢复整段会话 | `packages/opencorvus/src/engine/rewind.ts:24-26,75-83,149` 使用 `.nonnegative()` 放行 `0`，而 `taskRewindCursor` 将 `<= 0` 视为已清除（清除游标应专属于 `POST /task/:id/rewind/clear`） | 将 `cursorTime` 约束收紧为 `z.number().int().positive()`（`>= 1`），`clearRewindCursor` 内部写入 `cursorTime: 0` 不受影响 | 已根治 (`689973cef` + `ea53fbb26`) |
| `AS-04` | Slice AS | P2 | 契约完整性 | 损坏本地 Expert Squad 包导致 `POST /task` 返回 HTTP 400 `PromptProfilePackageCorruptError`，但 OpenAPI 400 响应模型缺失该错误名 | `packages/opencorvus/src/server/error.ts:237-247`（`TaskCreationBadRequest`）与 `packages/opencorvus/src/server/routes/orchestrator-reads.ts:151-160`（`POST /global/tasks`）漏列 `"PromptProfilePackageCorruptError"` | 补齐两处 `400` 响应错误联合中的 `"PromptProfilePackageCorruptError"` | 已根治 (`689973cef` + `ea53fbb26`) |
| `AS-05` | Slice AS | P2 | OpenAPI 契约 | 启用 `OPENCORVUS_SERVER_PASSWORD` 后全部非 `OPTIONS` 端点（含 `/global/health`）均强制 HTTP Basic Auth 并返回 `401 UnauthorizedError`，但 OpenAPI 文档缺少 `securitySchemes`、`security` 与 `401` 响应 | `packages/opencorvus/src/server/http-app.ts:99-114` 全局鉴权，但 `packages/opencorvus/src/server/openapi.ts` 未注入安全方案、顶层可选安全要求及 `401 UnauthorizedError` 响应 | 在 `server/openapi.ts` 确定性注入 `components.securitySchemes.basicAuth`、顶层 `security: [{}, { basicAuth: [] }]`、`components.schemas.UnauthorizedError` 及各操作的 `401` 响应，并同步 `openapi.json` 与双语 `api.mdx` | 已根治 (`689973cef` + `ea53fbb26`) |
| `AS-06` | Slice AS | P2 | Schema 有效性 | `POST /global/automations` 的 OpenAPI 请求体发出无效注解 `"override": { "oneOf": [...] }`，被 JSON Schema 2020-12 校验器忽略，放行 `scope: "global"` 搭配 `worktree` 或无 `model` 时的 `reasoningEffort` | `packages/opencorvus/src/scheduler/automation/commands.ts:436-449` 使用 `.meta({ override: { oneOf: [...] } })`，Zod v4 将 `override` 原样输出为未知关键字而非标准 `oneOf` | 改为标准 `.meta({ oneOf: [...] })` 并剥离分支内嵌套 `$schema`，在保留全部 `superRefine` 运行时精准错误信息的前提下令 JSON Schema 2020-12 严格拒绝非法组合 | 已根治 (`ca710a63a` + `ea53fbb26`) |
| `AS-07` | Slice AS | P3 | 文档/工具契约 | `dispatch_agent` 的 `turn.use_worktree` 描述及架构文档宣称 `false` 无条件留在仓库根目录，与并发写任务自动升级隔离 worktree 保护矛盾 | `packages/opencorvus/src/orchestrator/dispatch-agent-schema.ts:36-41` 与 `specs/current/architecture/04-extensions.md:66-71` 未说明 `dispatch-agent-tool.ts:73-89,393-422` 的并发写保护升级机制 | 保留并发写保护机制，更新 `useWorktreeSchema.describe(...)` 与 `04-extensions.md` 明确说明 `false` 为偏好，在 Git 仓库存在并发写型 worker 时由宿主自动升级至受管 worktree 隔离 | 已根治 (`689973cef`) |
| `AT-01` | Slice AT | P2 | 界面可靠性 | 时间线反复点击 **Fit all** 后窗口逐次向左漂移至上月/更早月份，所有右侧事件标签（`Discover`–`Release`）逐步被推出右边界裁切；初次打开时 `Release` 亦轻度裁切 | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx:53-128` 在动画 `setWindow` 后的下一帧调用 `ensureAxisLabelsVisible()` 读取未完成的旧/中间窗口，且仅左移 `startMs` 固定 `endMs`，数学上必然推右全部事件并因左侧刻度边界标签循环左移 | 移除破坏右边界与动画基准的 `ensureAxisLabelsVisible()` 局部左移补丁；增强 `collectItemWidths()` 覆盖子内容实际外缘并在首次无动画排布后基于不可变 `items` + 实测宽度单源幂等求解 `computeFittedTimelineWindow` | 已根治并实机复核 (`a4f1cff3b`) |
| `AT-02` | Slice AT | P2 | 状态同步可靠性 | 停留在项目草稿页时通过 `/global/config` 更新 Provider 与默认模型，草稿模型胶囊仍显示 `(unavailable)` 且禁发，必须手动点开选择器才恢复可用 | `packages/overlay/src/app/work-ledger-stream.ts:30-37,61-85` 的 `refreshWorkspaceConfiguration` 仅调 `loadConfigInfo` 未刷新 `loadProviderInfo`，且 `global.disposed` 在项目激活时直接跳过；`ChatComposer.submission.ts:126` 亦未传入 `catalogStatus` | 在 `config-load.ts` 新增带权威/序列校验及刷新态追踪的联合刷新 `refreshWorkspaceConfigurationAndProviders`，由 `work-ledger-stream.ts` 在连接恢复、`project.config.changed` 与全作用域 `global.disposed` 时统一调用；刷新中且当前模型尚未出现在旧目录时由 `composerModelCatalogStatus()` 返回 `"pending"`，并在 `ChatComposer.submission.ts` 与 `ComposerModelSelector.tsx` 统一消费 | 已根治并实机复核 (`a4f1cff3b`) |
| `AT-03` | Slice AT | P3 | 表格布局 | 宽表格横向滚动至最右侧列后输入无匹配筛选词，空结果提示 `"No matching rows."` 留在 `scrollLeft = 0` 屏外，视口内呈现空白条 | `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx:266-274` 渲染整行 `colspan` 左对齐单元格且无横向吸顶定位，`messages.07-tables-charts-diff.css:23` 对所有 `td` 施加 `max-width` | 为空状态单元格设置 `msg-artifact-table__empty-cell`（`max-width: none; padding: 0`）并内置 `position: sticky; left: 0; width: fit-content; max-width: 100%` 的 `role="status"` 提示容器，保持列滚动位置不变且任意横向位置均清晰可见 | 已根治并实机复核 (`a4f1cff3b`) |
| `AT-04` | Slice AT | P3 | 图表可读性 | 窄右侧栏 6 分类柱状图仅有 3 个分类（`London`、`Madrid`、`Tokyo`）显示 X 轴标签，其余 3 根柱子标签透明消失无法辨识 | `packages/overlay/src/services/artifact-vega-layout.ts:111-125` 对 `-35°`/`-45°` 旋转标签仍启用 `labelOverlap: "greedy"`，Vega 按旋转后水平 AABB（Axis-Aligned Bounding Box，轴对齐包围盒）检测碰撞导致实则无视觉重叠的斜向标签被隔行删除 | 按几何法向间距 `slotWidth * sin(|angle|)` 分级选择 `-35°`/`-45°`/`-60°`/`-90°`，在法向间距充足的离散分类轴上关闭误删的 `labelOverlap`（仅当即便 `-90°` 仍拥挤时保留 `"greedy"`），并尊重作者显式声明的 `labelOverlap` | 已根治并实机复核 (`a4f1cff3b`) |
| `AT-05` | Slice AT | P3 | 焦点与键盘指引 | 设置搜索框聚焦且存在匹配项时下方提示 `Enter Open` / `Enter 打开`，但直接按 `Enter` 无任何响应，必须先按 `↓` 再按 `Enter` | `packages/overlay/src/components/ConfigDialogHost.tsx:559-578` 挂载了含 `Enter` 提示的 `SearchField` 却未在输入框处理 `Enter` 激活首个真实匹配项 | 在 `ConfigDialogHost.tsx` 为设置 `SearchField` 增加 `onKeyDown` 处里：当有匹配结果时按纯 `Enter` 直接切换至可见顺序中的首个真实匹配标签页（严格排除仅保留展示的 `Outside search results` 当前页）并将焦点移至该标签页按钮 | 已根治并实机复核 (`a4f1cff3b`) |

---

## 二、`AS-01` 恢复路径横向审计记录

按 `AGENTS.md` 第一节要求，对共享恢复机制 `taskPrimaryProjectRoot` 与 Task 产物恢复路径实施全仓横向审计（`rg -n "taskPrimaryProjectRoot" packages/opencorvus/src`）：
1. **生产入口与活跃工具调用点**（`artifact-catalog/search.ts`、`browser-preview/task-evidence-root.ts`、`frontend-design/*`、`engine/cross-task-artifact-import.ts`、`engine/evidence-locator.ts`、`work-artifact/office-runtime-base.ts`、`orchestrator/*`、`research/agent.ts`、`tool/*`）：均针对调用方显式请求的单个活 `taskID`，对已删除墓碑 Task 抛出 `NotFoundError` 属于预期安全边界。
2. **后台/启动恢复入口**（`task-artifact/recovery.ts`：`recoverTaskArtifactsDuringBootstrap` 与 `removeUnreferencedTaskArtifactRoots`，共享唯一实现 `sweepTaskArtifacts`）：
   - **数据库发现阶段（L110–L128）**：按 `project_id` 关联 `EngineTaskTable`、`EngineArtifactTable`、`EngineArtifactVersionTable`，此前漏掉 `taskNotDeleted`，导致每次重启或重开项目都会把已墓碑化 Task 送入 `taskPrimaryProjectRoot` 并记录 `operational_failure`。
   - **磁盘发现 + 发布租约阶段（L102–L175）**：`DELETE /task/:id` 保留 `EngineTaskTable` 行、写入 `task.deleted` 协议事件并保留磁盘目录，因此 `fs.readdir(tasksRoot)` 必然再次发现该目录。租约内读取 `EngineTaskTable` 后若未检查 `taskDeletionCondition(taskID)`，同样会误入 `taskPrimaryProjectRoot` 触发 `NotFoundError`。
   - **多项目与孤儿边界**：`row === undefined` 仍走既有的所有权验证与未引用孤儿目录清理；`row.project !== input.projectID` 保持跨项目隔离跳过；`row.project === input.projectID && deleted` 干净返回（不删除保留历史产物、不报错）；活任务继续执行完整 SHA-256 与快照完整性校验。

---

## 三、验证计划

1. **后端聚焦正向测试与静态检查**：
   - 新增 `packages/opencorvus/test/harness-slices-as-at-astra-remediation.test.ts`，覆盖 `AS-01`（墓碑 Task 重开恢复 0 报错且保留产物 + 活任务与真孤儿正常处理）、`AS-02`（含 `partID` 明确返回 `400` 校验错误）、`AS-03`（`cursorTime: 0` 明确返回 `400` 校验错误，`rewind/clear` 仍正常清除）、`AS-04`（`POST /task` 与 `POST /global/tasks` 的 400 OpenAPI schema 覆盖 `PromptProfilePackageCorruptError`）、`AS-05`（OpenAPI 发布 `basicAuth` 安全方案、顶层可选 `security` 与 `401 UnauthorizedError`，且与真实受保护 HTTP 401 响应经 `Ajv2020` 吻合）、`AS-06`（OpenAPI 请求体不含 `override` 且 `Ajv2020` 拒绝非法全局 worktree / 无 model 的 reasoningEffort 同时接受 4 类合法组合，并保留精确 `superRefine` 运行时文案）、`AS-07`（schema 描述披露并发写 worktree 保护升级）。
   - 回归既有测试：`task-rewind-fact.test.ts`、`wave17-control-plane-recovery.test.ts`、`wave31-provider-config-squad-skill-artifact.test.ts`、`dispatch-concurrent-worktree-guard.test.ts`。
   - 结构检查：`check:module-topology`、`check:architecture-index`。
2. **前端纯逻辑测试与构建检查（严禁 UI 自动化测试）**：
   - 新增 `packages/overlay/test/slices-as-at-coherence.test.ts`，验证 `computeFittedTimelineWindow` 幂等与右边界保护、`resolveResponsiveCategoryAxisLayout` 窄宽 6 分类无误删标签与超密回退、以及 `resolveComposerModelState` / `config-load` 刷新态契约。
   - 运行 `artifact-timeline.test.ts`、`composer-model-projection.test.ts`、`check:i18n`、`check:css-tokens`、`typecheck` 与 `bun run --cwd packages/overlay build:vite`。
3. **可见有头 Chrome 实机视觉验收（Node.js Playwright，`headless: false`）**：
   - 选取 `netstat` 确认空闲的全新隔离端口（如 `18016`/`18017`），独立 `OPENCORVUS_HOME` 启动源码服务加载重新构建的 `packages/overlay/dist-vite`。
   - 真实复测全部 5 项界面修复（中英文 + 明暗主题 + 窄宽/110% 缩放）：
     - `AT-01`：打开 5 事件 `AT Roadmap`，初始即完整显示无裁切，连续 3 次点击 **Fit all** 与 `Zoom in -> Fit all` 均稳定收敛到同一视图、全部 5 个标签完整可见；
     - `AT-02`：在项目草稿打开状态下直接 `PATCH /global/config` 启用并切换至新模型 `astra/stream-at-2`，**不点击模型选择器**即自动更新胶囊为 `Stream AT Two` 且发送按钮可用并成功发送流式对话；
     - `AT-03`：在 `AT Inventory` 横向滚至最右侧列后筛选无结果（`zzxyxy`），`"No matching rows."` / `"没有匹配的行。"` 直接可见于当前视口内且清空后列滚动位置保留；
     - `AT-04`：在窄右侧栏查看 6 分类 `AT Revenue` 柱状图（英文暗色 110% 与中文亮色窄栏），6 个分类标签（`London`、`Los Angeles`、`Madrid`、`Singapore`、`Tokyo`、`北京`）全部清晰可见无消失；
     - `AT-05`：在设置搜索框输入 `network` / `网络` 后直接按 `Enter`，立即打开 `Network` / `网络` 页且焦点正确落位，`Esc` 可返回搜索框。
   - 人工逐张查看全部验收 PNG 截图，确认 0 `pageerror`、0 异常控制台错误、关闭所有自启进程且端口恢复 0 监听。

---

## 四、实施与验收回填

- **最终状态**：**全部 12/12 项缺陷（`AS-01`–`AS-07` 与 `AT-01`–`AT-05`）零冲突根治、测试通过并完成可见有头 Chrome 实机截图人工视觉复核**。
- **交付提交**：
  - `ca710a63a`（含 `AS-06` 在 `packages/opencorvus/src/scheduler/automation/commands.ts` 的 `CreateAutomationBody` 标准 `oneOf` 精确差异块，并行任务 `isPurePause`/`skipTargetInit` 未提交改动完整保留）
  - `689973cef` `fix(opencorvus): resolve Slices AS-AT tombstoned task artifact recovery, strict rewind contract, OpenAPI auth/error/oneOf schemas, and worktree safeguard docs (AS-01..AS-07)`
  - `a4f1cff3b` `fix(overlay): resolve Slices AS-AT timeline Fit all drift, live config provider catalog reconciliation, sticky table empty state, narrow chart labels, and settings Enter activation (AT-01..AT-05)`
  - `ea53fbb26` `chore(sdk,docs): sync OpenAPI spec and bilingual API reference for Slices AS-AT (AS-02..AS-06)`
- **自动化契约与静态检查结果**：
  - `bun test --cwd packages/opencorvus test/harness-slices-as-at-astra-remediation.test.ts`：**5 pass / 0 fail**（`AS-01`–`AS-07` 全覆盖）
  - `bun test --timeout 30000 --cwd packages/opencorvus test/task-artifact-bootstrap-recovery.test.ts test/wave17-control-plane-recovery.test.ts test/wave31-provider-config-squad-skill-artifact.test.ts -t "bootstrap|global worktree|P2-10"`：**6 pass / 0 fail**
  - `bun test --cwd packages/opencorvus test/task-rewind-fact.test.ts test/dispatch-concurrent-worktree-guard.test.ts`：**7 pass / 0 fail**
  - `bun test --cwd packages/overlay test/slices-as-at-coherence.test.ts test/artifact-timeline.test.ts test/harness-slices-y-z-ui-contracts.test.ts`：**17 pass / 0 fail**
  - `bun run --cwd packages/overlay check:i18n`（2 locales, 5957 top-level keys）、`check:css-tokens`（15111 references, 0 errors）、`typecheck`、`build:vite`：**全部通过**
  - `bun run check:module-topology`（2080 modules, 0 static/dynamic cycles）、`bun run check:architecture-index`（21 docs, 100 links）、`bun run api:routes-check --treeish HEAD`（7 rules, 70 files, 14 streams）、`bun run docs:check --treeish HEAD`（483 ops, 29 groups）：**全部通过**
- **可见有头 Chrome 实机人工视觉验收台账（隔离端口 `18016`/`18017`，0 `pageErrors`，0 `consoleErrors`，退出后 0 残留监听）**：

| 验收项 | 视口 / 主题 / 缩放 | 人工核查截图（`scratch/verify-as-at/shots/`） | 实测视觉与度量结论 |
|---|---|---|---|
| `AT-02` | `1440×900` Light | `01-at02-before-config-patch.png`、`02-at02-auto-reconciled-no-picker.png`、`03-at02-sent-and-published.png` | 外部 `PATCH /global/config` 切换 `astra/stream-at-2` 后，**未点击选择器**胶囊即自动更新为 `Stream AT Two`、发送按钮保持可用，按 Enter 直接流式发布 3 份交互产物 |
| `AT-01` | `1024×760` `110%` 窄右栏 | `04-at01-roadmap-initial.png`、`05-at01-roadmap-fit-1.png`、`06-at01-roadmap-fit-after-zoom.png`、`07-at01-roadmap-fit-3.png` | 初始、首次 **Fit all**、`Zoom in -> Fit all` 与第 3 次 **Fit all** 像素级幂等收敛，`Discover`（`661..727`）至 `Release`（`916..978`，`overflowRight = -16px`）全部完整可见零漂移 |
| `AT-03` | `1024×760` `110%` Dark & `1280×800` 窄右栏 | `08-at03-table-empty-scrolled-right.png`、`11-at03-table-empty-zh.png` | 横向滚动至最右列（`scrollLeft = 376`，`Destination` 可见）后筛选 `zzxyxy`，`No matching rows.` 紧贴视口左缘完整可读（`msgLeft = 629 = viewportLeft`），清空筛选后列位置 `376` 完整保持 |
| `AT-04` | `1024×760` `110%` Dark & `1280×800` 窄右栏（`379px`） | `09-at04-chart-narrow-dark-110.png`、`10-at04-chart-zh-light.png` | 6 分类柱状图 `London`、`Los Angeles`、`Madrid`、`Singapore`、`Tokyo`、`北京` 全部以 `-45°` 清晰呈现（`missingLabels = []`），零透明消失、零重叠 |
| `AT-05` | `1440×900` Light & `1280×800` Dark | `12-at05-settings-enter-zh.png`、`13-at05-settings-enter-en.png` | 设置搜索输入 `network` 或 `网络` 后直接按 `Enter` 立即打开 `Network` 页并聚焦对应导航标签，按 `Escape` 返回搜索输入框 |

# OpenCorvus Harness 第十三轮 Astra 实机深度审计（Slices AW–AZ，端口 18031–18044，20 项确证缺陷 / 18 项零冲突根治）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中定时复现规则顺序与去重、JSONC 重复键静默失效、畸形 MCP 清单连带故障、无头 CLI 交互挂死与参数校验、共享事件总线/桥接/前端消息队列状态倒退、工作区多文件批量替换自触发失效、文档/资源/Git 评审焦点恢复以及窄栏交互产物主题与布局缺陷。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离实机只读审计与全仓源码根因调查，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 调度/队列/事件投递倒退（`AZ-01`）按共享机制横向审计全部生产者（`prompt/parts.ts`、`message-store.ts`、`scheduler/automation/failure.ts`）、持久总线（`bus-durable-runtime.ts`）、消息桥接（`message-bridge.ts`）与前端投影（`message-events.ts`），一并根治。
  3. 严格保护共享工作区并行未提交文件：绝不修改 `session/fork-lineage.ts`、`session/fork-session.ts`、`config/paths.ts`、`interactive-artifact/MapArtifact.tsx`、`i18n/*.json` 等并行脏文件。
  4. 非 UI 改动必须配套聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:<port>/ui/`（不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  5. 分波次精确路径提交，同步 `specs/README.md` 与 `specs/records/2026-12/README.md`，经完整 `.husky/pre-push` 推送至 `origin/main`（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `18031`–`18034` / `18041`–`18044`）**：
  - **Slice AW**（`18031`/`18041`，467 次 HTTP、3,137 条 SSE、294 次流式模型调用、113 次 SQLite、4 次冷重启，双端口 `bind OK`）：**3 项确证缺陷（1 P1 · 2 P2，3 `[CLEAN]`）**。报告：`scratch/r13/slice-aw/Slice-AW-Audit.md`。
  - **Slice AX**（`18032`/`18042`，166 次 CLI、3 路 ACP 连接、144 帧 JSON-RPC、48 次直连 HTTP、341 次流式模型调用、29 次 SQLite，双端口 `bind OK`）：**6 项确证缺陷（0 P1 · 5 P2 · 1 P3，6 `[CLEAN]`）**。报告：`scratch/r13/slice-ax/Slice-AX-Audit.md`。
  - **Slice AY**（`18033`/`18043`，可见 Chromium，297 对 PNG+DOM JSON，8/8 双语×明暗×桌面视口，0 `pageerror`，双端口 `bind OK`）：**6 项确证缺陷（1 P1 · 2 P2 · 3 P3，6 `[CLEAN]`，零 `i18n/*.json` 改动）**；主控已目视复核 3 张代表缺陷截图。报告：`scratch/r13/slice-ay/Slice-AY-Audit.md`。
  - **Slice AZ**（`18034`/`18044`，可见 Chromium，571 对 PNG+DOM JSON，8/8 桌面组合、13 设置页、20 类 Space 预览、12 渠道表单，0 `pageerror`，双端口 `bind OK`）：**5 项确证缺陷（0 P1 · 3 P2 · 2 P3，4 `[CLEAN]` / 1 `[DIRTY]`，零 `i18n/*.json` 改动）**；主控已目视复核 4 张代表缺陷截图。报告：`scratch/r13/slice-az/Slice-AZ-Audit.md`。
- **合计**：**20 项实机确证缺陷（2 P1 · 12 P2 · 6 P3）**；本轮实施 **18 项零冲突源码根因修复（2 P1 · 10 P2 · 6 P3）**，其余 2 项因并行活跃脏文件诚实延后。

---

## 分波次根因分析与实施计划

### Wave 135 — 后端控制面、调度复现、JSONC 配置、MCP 清单、CLI 契约与共享总线保序（9 项：1 P1 · 7 P2 · 1 P3）

1. **`AW-01`（P1）& `AW-02`（P2，定时复现规则逆序漏跑与重复时钟耗尽预算）— `packages/opencorvus/src/scheduler/recurrence.ts`**
   - 根因：`Recurrence.parse` 仅校验 `BYHOUR`/`BYMINUTE`/`BYSECOND` 等数值范围后原样交由 `rrulestr` 展开；`rrule@2.8.1` 按原始输入顺序构造日内时间列表，`rule.after()` 命中首个日期即停止导致逆序（如 `BYSECOND=24,5`、`BYHOUR=18,9`）跳过较早执行，且重复数值（`BYSECOND=5,5,24;COUNT=2`、`BYHOUR=9,9,18;BYSETPOS=2`）重复消耗 `COUNT` 与错位 `BYSETPOS`。
   - 修复：在 `Recurrence.parse` 校验 `RRULE`/`EXRULE` 数值选择器后，于单一权威解析入口对 RFC 5545 集合型数值选择器执行等值去重与规范排序（时钟与正序集合按数值升序归一化），同时覆盖 `RRULE`、`EXRULE`、日/周/月/年及子日路径与 `Recurrence.normalize`。
2. **`AX-01`（P2，JSONC 重复键导致 `config set`/`unset` 返回成功却不生效）— `packages/opencorvus/src/config/parse.ts`**
   - 根因：读取时后出现的键覆盖前者，而 `jsonc-parser` 的 `modify()` 仅修改首个匹配属性，导致 `config set`/`unset` 落盘后被后续重复键遮蔽却返回 exit 0 成功回执。
   - 修复：在干净的 `config/parse.ts` 新增基于 `parseTree` 的 `assertNoDuplicateJsoncKeys`，在 `parseConfigData` 与 `migrateCanonicalConfigText` 统一拦截任何对象层级中的重复解码键并抛出携带双位置行/列号的类型化 `JsonError`，全覆盖 `config get`/`validate`/`set`/`unset`/`load`，不触碰并行脏文件 `config/paths.ts`。
3. **`AX-02`（P2，单个畸形 MCP 工具清单阻塞 CLI 与 ACP 的普通文本对话）— `packages/opencorvus/src/mcp/scoped-connections.ts`、`packages/opencorvus/src/mcp/scoped-tools.ts`**
   - 根因：`inspectScopedCapabilitySnapshot` 跳过建连期工具列表校验并自行调用 `collectMcpToolPages`，当 peer 返回 `inputSchema.type: "array"` 等畸形定义时，异常未被归类为该服务器失败，连接仍停留在 `connected`，随后 `host-session-runtime.ts:prepareCatalogSelection` 抛出 `CatalogPreparationError` 导致无工具依赖的普通文本对话也全部 HTTP 500 / `-32603`。
   - 修复：在 `scoped-connections.ts` 与 `scoped-tools.ts` 中对清单拉取/结构校验失败（排除 `CatalogBindingStaleError` 与取消信号）执行连接退役并发布 `status: "failed"`，使故障 MCP 服务器被隔离，不影响普通对话与同项目健康 MCP 服务器。
4. **`AX-03`（P2，无头 CLI 下 `session delete` 与 `export` 在关闭标准输入时挂死）— `packages/opencorvus/src/cli/cmd/session.ts`、`packages/opencorvus/src/cli/cmd/export.ts`、`packages/opencorvus/src/cli/execution/session.ts`**
   - 根因：`SessionDeleteCommand`（缺选择器或未传 `--yes`）与 `ExportCommand`→`pickSession` 直接进入 `@clack/prompts` 交互组件，未检查终端交互能力（`process.stdin.isTTY`）。
   - 修复：集中校验交互终端可用性；在非 TTY / 关闭标准输入场景立即抛出明确可操作错误（要求提供 `<sessionID>` / `--all` / `--yes`）并快速非零退出，绝不因 `--yes` 隐式猜测删除目标。
5. **`AX-04`（P2，`session rollout` 误拼布尔开关静默回退为全量事件流）— `packages/opencorvus/src/cli/run-error.ts`**
   - 根因：`STRICT_BOOLEAN_FLAGS` 遗漏 `summary`/`timeline`/`benchmark` 等开关，导致 `yargs-parser` 将 `--summary=wrong` 转为 `false` 后静默输出 50KB 全量事件流并返回 exit 0。
   - 修复：将 `summary`、`timeline`、`benchmark`、`all`、`yes`、`follow`、`live`、`idle-exit` 纳入 `STRICT_BOOLEAN_FLAGS`，在参数预校验阶段拦截非法布尔拼写及矛盾组合并输出结构化参数错误。
6. **`AX-05`（P2，`oc run` 重复 `--preset`/`--sandbox`/`--permission-mode`/`--color` 残留空会话或照常执行）— `packages/opencorvus/src/cli/run-options.ts`、`packages/opencorvus/src/cli/cmd/run.ts`**
   - 根因：四个单值枚举参数未接入 `coerceSingleChoice`，数组透传至创建会话后的 `session.config.update` 才报 400（或对 `--color` 直接执行模型轮次）。
   - 修复：在声明处统一接入 `coerceSingleChoice`，在 `selectSession` 创建数据库记录前拒绝重复或非法枚举值。
7. **`AX-06`（P3，`mcp list --dir`、`serve --project-dir`、`acp --cwd` 重复传参泄漏底层类型错误）— `packages/opencorvus/src/cli/cmd/mcp.ts`、`packages/opencorvus/src/cli/cmd/serve.ts`、`packages/opencorvus/src/cli/cmd/acp.ts`**
   - 根因：三处目录选项未复用 `coerceSingleString`，重复参数以数组进入 `.trim()` 或 `path.resolve()`。
   - 修复：三处统一复用 `coerceSingleString` 拒绝重复数组与纯空白值。
8. **`AZ-01`（P2 后端部分，共享持久事件总线与桥接乱序导致已接收输入回退为 `pendingDelivery: true`）— `packages/opencorvus/src/bus/bus-durable-runtime.ts`、`packages/opencorvus/src/orchestrator/protocol/message-bridge.ts`**
   - 横向审计结论：全仓 `pendingDelivery` 严格为单向门闩（仅创建时置 `true`，经回复接收或显式退役清除后永不再置 `true`）；乱序根因为 `bus-durable-runtime.ts` 并发排空同一消息的多次提交与重试，且 `message-bridge.ts:messageEventSuperseded` 仅过滤了运行态工具进度，未过滤已由 SQLite 清除 `pendingDelivery` 的旧用户消息快照。
   - 修复：在 `bus-durable-runtime.ts` 按 `(project_id, message_id)` 串行化同消息排空链（前序失败不阻塞后续），并在 `GlobalBus` 投递与 `message-bridge.ts:messageEventSuperseded` 中对照已提交 `MessageTable` 行权威清除/拦截过期的 `pendingDelivery: true` 快照，确保跨 Chat/Task/Mission/Worker 的直接事件流与桥接流永不倒退。

---

### Wave 136 — Overlay Web UI 零冲突根治（9 项：1 P1 · 3 P2 · 5 P3，零 `i18n/*.json` 改动）

1. **`AY-01`（P1，工作区多文件 `Replace All` 写入第 1 个文件后自触发失效中止）— `packages/overlay/src/components/workspace-search-model.tsx`**
   - 根因：`PATCH /file/content` 在返回 200 前即广播 `file.edited`→`work-ledger.file-changed` 推进项目文件修订，导致 `current()` 与 `preview()` 失效，而 `executeWorkspaceReplacePlan` 的 `ownsPlan` 守卫在每轮循环要求 `preview() === prepared`，写完第 1 个文件即中断。
   - 修复：确认前保持 `ownsPlan` 校验预览一致性；确认后改用绑定操作代次、挂载状态、API 权威、目录与选择纪元的 `ownsExecution` 守卫驱动已冻结计划执行，完整保留逐文件 `expectedRevision` / `expectedEntryIdentity`（外部并发修改仍准确触发 409 保护），结算后统一触发 `runSearch(true)`。
2. **`AY-02`（P2，搜索历史裁剪首尾空格导致回溯扩大匹配/替换范围）— `packages/overlay/src/components/workspace-search-model.tsx`**
   - 根因：写入历史时存 `pattern: trimmedTerm` 而非原始 `pattern`。
   - 修复：仅用 `pattern.trim()` 拒绝全空白查询，历史记录原样保存 `pattern`。
3. **`AY-03`（P2，资源管理器回车打开 JSON 树、SVG 或 Office 预览后焦点落回 `BODY`）— `packages/overlay/src/components/FileEditorPane.document-preview.ts`、`FileEditorPane.body.tsx`、`OfficePreview.tsx`、`TreeArtifact.tsx`**
   - 根因：`previewFocusTarget()` 仅覆盖 Markdown、栅格图与 PDF，未接入 `svgPreviewUrl` 触发器、`TreeArtifact` 键盘树节点与 `OfficePreview` 可聚焦舞台。
   - 修复：扩展 `previewFocusTarget()` 纳入 SVG 触发器、JSON 树活跃节点与 Office 舞台，沿用 `ownsRenderedPreview` 与 `claimPreviewFocus` 防抢焦保护。
4. **`AY-04`（P3，归档项目最后一条对话时焦点落到待移除行并掉回 `BODY`）— `packages/overlay/src/components/work-ledger/row-actions.ts`**
   - 根因：等待 12 帧后兜底选择器 `querySelector('[data-ui="work-ledger-row"] .work-row-main')` 未排除 `archivedKey`，聚焦即将卸载的旧行。
   - 修复：全部候选查询统一排除 `archivedKey`，若仍有未卸载延迟则先落向稳定邻居、项目标题或新建对话按钮。
5. **`AY-05`（P3，Git 评审暂存单文件或 `Stage All`/`Unstage All` 清空分组后焦点掉回 `BODY`）— `packages/overlay/src/components/changes-controller.ts`、`FileChangesView.tsx`、`FileChangesView.rows.tsx`**
   - 根因：暂存/取消暂存导致行跨组重建或批量按钮置灰时未捕获并恢复操作焦点。
   - 修复：在焦点位于触发按钮时记录目标路径与目标分组（或批量目标按钮/分组标题），待 VCS 分组刷新稳定后自动将焦点移交至目标操作钮或分组标题，并遵守主动移焦与切项目取消守卫。
6. **`AY-06`（P3，窄右侧栏下 4 个搜索选项挤占同行导致输入区仅剩 46px）— `packages/overlay/src/components/WorkspaceSearchPanel.tsx`、`packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css`**
   - 根因：4 个开关直接散落在 `flex-wrap` 查询行中且查询框 `min-width` 仅 `140px`。
   - 修复：将 4 个选项归入 `.workspace-search-panel__options` 编组并提高查询框基准宽度，使窄栏下 4 个选项整体换行，保证 280px–424px 全宽段查询输入清晰可读。
7. **`AZ-01`（P2 前端部分，消息投影 `pendingDelivery` 单调防倒退）— `packages/overlay/src/services/tree/message-events.ts`**
   - 修复：当已索引用户消息已确认 `pendingDelivery === false` 时，延迟乱序到达的 `pendingDelivery: true` 快照不得将其倒退回待处理状态，同时保持真正待处理兄弟消息不变。
8. **`AZ-02`（P2，窄栏关系图实时切换明暗主题后拟合字号回退 12px 缩水 40%）— `packages/overlay/src/components/interactive-artifact/NetworkArtifact.tsx`**
   - 根因：`applyTheme()` 硬编码 `"font-size": 12` 覆盖了缩放补偿字号且未同步 `appliedLabelFontSize` 缓存，且 20px 上限在低缩放 12 节点图中仍偏小。
   - 修复：`applyTheme()` 复用单一字号状态 `appliedLabelFontSize`，将低缩放补偿上限扩展至可读范围，并在主题刷新后按当前缩放重算并同步标签字号。
9. **`AZ-04`（P3，暗色模式下时间线次级网格线过亮并穿透事件文字）— `packages/overlay/src/styles/surfaces/messages.10-dashboard-timeline-network.css`**
   - 修复：为 `.vis-time-axis .vis-grid.vis-minor` 绑定 `border-color: var(--border)`，并为 `.vis-item.vis-point .vis-item-content` 增加与画布一致的 `var(--surface)` 衬底与圆角，阻断网格线穿透文字。
10. **`AZ-05`（P3，窄右侧栏 DiffArtifact 默认仅见旧值侧）— `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`**
    - 修复：在 `.msg-artifact-diff__viewport` 启用容器查询，于窄宽度（`<= 520px`）取消 `560px` 最小宽并垂直堆叠左右双编辑器与对应标签，使 298px 窄栏无需横向滚动即可同屏对照 Original 与 Modified。

---

## 延后项与共享工作区保护（2 项）

- **`AW-03`（P2，带显式消息边界的会话 fork 重试忽略 `settledOnly` 变更）**：目标文件 `packages/opencorvus/src/session/fork-lineage.ts` 与 `packages/opencorvus/src/session/fork-session.ts` 当前处于并行会话活跃脏状态，本轮保护不介入。
- **`AZ-03`（P2，窄栏地图 Fit all 南侧图钉被归属条遮挡）**：目标文件 `packages/overlay/src/components/interactive-artifact/MapArtifact.tsx` 当前处于并行会话活跃脏状态，本轮保护不介入。

---

## 验证与交付计划

1. **Wave 135 正向契约测试**：新建 `packages/opencorvus/test/round13-wave135-astra-remediation.test.ts` 覆盖 `AW-01`/`AW-02`、`AX-01`..`AX-06`、`AZ-01` 全部正向契约，并复跑相关 scheduler/config/mcp/cli/bus 测试与 `tsc --noEmit`。
2. **Wave 136 Overlay 门禁与可见 Chromium（`headless: false`）逐项视觉复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`），在独立隔离端口通过 Node.js Playwright 访问 `http://127.0.0.1:18035/ui/` 逐项复验 `AY-01`..`AY-06`、`AZ-01`、`AZ-02`、`AZ-04`、`AZ-05` 并逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 135、Wave 136、Spec + 双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 实际交付与验证账本

### 提交记录（严格精确路径提交，零脏文件混入）

- **Wave 135（后端控制面、调度、JSONC、MCP、CLI 与持久总线）**：`f7c61ee50` — 20 个文件（`+637 / -36`），零并行脏文件触碰。
- **Wave 136（Overlay Web UI）**：`bb7e3bf09` — 16 个文件（`+279 / -85`），零 `i18n/*.json` 触碰。

### Wave 135 后端与 CLI 正向测试与静态门禁

- `bun test --cwd packages/opencorvus test/round13-wave135-astra-remediation.test.ts`：**6 pass / 0 fail / 58 expect()**（零负向断言，覆盖 `AW-01`/`AW-02`、`AX-01`、`AX-02`、`AX-03`、`AX-04`/`AX-05`/`AX-06`、`AZ-01`）。
- 既有契约测试回归：
  - `test/scheduler-recurrence-contract.test.ts`：**14/14 pass**
  - `test/project-config-write-fields.test.ts`：**1/1 pass**
  - `test/bus-durable-outbox.test.ts`：**12/12 pass**
  - `test/mcp/host-session-runtime.test.ts`：**5/5 pass**
  - `test/mcp/scoped-connection-owner-recovery.test.ts`：**6/6 pass**
- `packages/opencorvus` `typecheck`：Wave 135 全量 20 文件 **0 错误**（`WAVE135_TSC_CLEAN`）。
- `bun run check:module-topology`：**通过**（2,089 模块、12,155 静态边、0 静态/动态循环、11 洁净导入通过）。
- **横向审计额外根治**：在 `AZ-01` 正向测试暴露出“持久出箱慢路径（`bus-durable-runtime.ts`）与快速本地投影（`bus/index.ts:localProjection`）跨事务竞态”后，同步将 `bus/index.ts` 的 `localProjection` 接入共享 `(project_id, message_id)` 串行化排空链并从 SQLite 已提交 `MessageTable` 权威投影 `pendingDelivery`，彻底封闭跨路径倒退窗口。

### Wave 136 Overlay 门禁与可见 Chromium 实机目视复验（Node.js Playwright，`headless: false`，`http://127.0.0.1:18035/ui/`，Mock `18045`）

- 静态与构建门禁：`packages/overlay` `typecheck`、`check:i18n`（2 语言 / 5,987 顶层键）、`check:css-tokens`（288 令牌无环图 / 138 样式表 / 928 TS/TSX 全部通过）、`build`（含 `check:renderer-surface`）全部通过。
- 实机可见 Chromium 复验结果（`0 pageErrors`，退出后 `PORTS_FREE=18035:true 18045:true`，全部 12 张截图经 `read_file` 人工目视确认）：
  1. **`AY-01`（P1，工作区多文件 Replace All）**：4 处跨 4 文件（`s1.txt`–`s4.txt`）一键替换后 UI 显示 `"Replaced 4 matches across 4 files."` 与 `0 matches in 0 files`，磁盘 4 文件全部更新为 `AYdone` 且无残留 `AYbulk`（`03-ay01-replace-all-complete.png`）。
  2. **`AY-02`（P2，搜索历史首尾空格）**：搜索 `" leading space "`（1 命中）→ 清空 → `Alt+ArrowUp` 精确回填 `" leading space "` 并保持 1 命中（`02-ay02-search-history-spaces.png`）。
  3. **`AY-03`（P2，Explorer 回车打开 JSON/SVG/Office 焦点）**：`data.json` 焦点精确落至 `LI[role="treeitem"]` 根节点（`04-ay03-json-focus.png`），`flag.svg` 焦点精确落至 `BUTTON[data-ui="image-preview-trigger"]`（`05-ay03-svg-focus.png`），不再落回 `BODY`。
  4. **`AY-04`（P3，归档项目最后一条对话焦点）**：归档唯一对话（`1 -> 0`）后焦点稳定落至 `BUTTON[data-ui="work-ledger-new-chat"]`（`New chat` 提示气泡可见，`12-ay04-archive-last-chat.png`），不再落回 `BODY`。
  5. **`AY-05`（P3，Git 评审单文件与批量暂存焦点）**：实机测试额外捕获并修复两处真实边界问题（`data-file-path` 与 `content-delegation.ts` 全局点击打开文件冲突 → 改名 `data-git-file-path`；Kobalte `ListboxItem` `mousedown` 阻断行内按钮获焦 → 补充 `onMouseDown` 阻断冒泡与显式获焦及 `baselineGroups` 刷新栅栏），复验确认单文件暂存焦点落至 `BUTTON[data-git-scope-toggle="staged"]`、Stage All 落至 `LI#change-row-0`、Unstage All 落至 `BUTTON[data-ui="git-stage-all"]`（`06-ay05-git-single-stage.png`、`07-ay05-git-bulk-focus.png`），全程零 `BODY` 落焦。
  6. **`AY-06`（P3，328px 窄栏搜索输入布局）**：328px 右侧栏下 4 选项整体换至第 2 行（`optionsWrapped: true`），查询输入可编辑宽度从 46px 扩展至 174px（`01-ay06-narrow-search.png`）。
  7. **`AZ-02`（P2，304px 窄栏 12 节点网络图实时切暗色）**：实时 Light→Dark 切换前后标签字号保持一致无回退缩水（`08-az02-network-light.png`、`09-az02-network-dark.png`）。
  8. **`AZ-04`（P3，暗色时间线次级网格线）**：`.vis-grid.vis-minor` 实测 `rgba(255, 255, 255, 0.07)` 严格绑定 `--border`，点事件文字具有 `#19191c`（`--surface`）衬底阻断网格线穿透（`10-az04-timeline-dark.png`）。
  9. **`AZ-05`（P3，286px 窄栏 DiffArtifact 布局）**：`flexDirection: "column"` 垂直堆叠（`aRect.top: 269`、`bRect.top: 351`、`horizontalOverflow: false`），Original（`count = 12`）与 Modified（`count = 27`）同屏清晰可读（`11-az05-diff-narrow.png`）。

### 未实施延后项（诚实标注）

- `AW-03`（`packages/opencorvus/src/session/fork-lineage.ts`、`fork-session.ts`）与 `AZ-03`（`packages/overlay/src/components/interactive-artifact/MapArtifact.tsx`）因并行活跃脏文件保护未改动，待并行会话落盘后再独立跟进。

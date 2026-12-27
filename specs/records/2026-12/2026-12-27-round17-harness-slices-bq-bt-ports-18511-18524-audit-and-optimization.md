# OpenCorvus Harness 第十七轮 Astra 实机深度审计（Slices BQ–BT，端口 18511–18524，10 项零冲突根因修复含 2 P1 与可见 Chromium 实机复验）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中冷重启后未决权限仍在等待时收件箱唤醒抢先生成重复助手回复并排空队列（`BQ-01` P1，横跨 Chat/Side Chat/Continuous Goal/Scheduled Automation 四入口）、空闲待机本地 Prompt 拥有者阻断已拒绝/已批准权限恢复续执行致工具与定时任务滞留直至二次重启（`BQ-02` P1）、Git 快照采集与并发格式化临时文件删除竞态致 `fatal: pathspec '.oc-format-...'` 失败（`BQ-03` P2）、移除纯项目级导入技能时无条件重写全局配置并触发跨项目对账（`BR-01` P2）、浅色主题关闭态开关滑块与轨道对比度仅 1.59∶1（`BS-01` 低）、编辑多步任务草稿空白请求静默拒绝无提示（`BS-04` 低）、中文 `@` 选择器内置技能显示英文描述且缺失中文检索词（`BS-05` 中）、右栏 `+` 添加工具打开 Review/Problems 掉焦 `BODY`（`BT-04` 中）、300px 时间线 `Fit all` 丢失日期刻度仅剩年份（`BT-05` 低）及 300px Mermaid 流程图默认缩放致文字缩至 6.62px（`BT-06` 低）共 **10 项零冲突真实缺陷**。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离只读实机审计（零仓库写入）、全仓源码根因与当前 `HEAD`（`f6764b544`）实时工作区洁净度核验，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 严格保护共享工作区并行未提交文件：当前 `cli/error.ts`、`session/prompt/owner.ts`、`packages/overlay/src/i18n/*.json`、`messages.07-tables-charts-diff.css`、`messages.09-maps-notebooks.css` 与 `univer-spreadsheet-adapter.js` 处于并行活跃修改状态，诚实延后对应 6 项缺陷（`BR-02`、`BS-02`、`BS-03`、`BT-01`、`BT-02`、`BT-03`）且确认 `BR-03` 已被并行修改修复；全部 Overlay 改动 **零 `i18n/*.json` 与零脏 CSS 修改**。
  3. 后端调度/队列/恢复/并发异常必须按共享机制共性根因做横向治理，配套聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:18515/ui/`（独立流式 Mock `18525`，不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  4. 分波次精确路径提交，同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，运行 `check:architecture-index` 与 `check:module-topology`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，10 端口 `18511`–`18515` / `18521`–`18525` 全释放 `bind OK`）**：
  - **Slice BQ**（`18511`/`18521`，856 HTTP、3,782 SSE、225 流式 LLM、498 只读 SQLite、4 次冷重启）：实机复现 **3 项全 `[CLEAN]` 缺陷**（`BQ-01` P1、`BQ-02` P1、`BQ-03` P2），且复验确认 Round 16 Wave 150 修复项（`BM-01`/`BM-02`/`BM-03`）在 4 次冷重启与混合回退中全部保持零回归（`missing_end: 0`，陈旧 `previewToken` 稳定 409）。报告：`scratch/r17/slice-bq/Slice-BQ-Audit.md`。
  - **Slice BR**（`18512`/`18522`，49 CLI、425 HTTP、36 ACP 帧、293 流式 LLM、91 只读 SQLite、76 持久化工具调用）：实机复现 2 项开放缺陷（`BR-01` P2 `[CLEAN]`；`BR-02` P3 因 `cli/error.ts` 并行脏保护延后），并确认 `BR-03` 已在最新源码修复。报告：`scratch/r17/slice-br/Slice-BR-Audit.md`。
  - **Slice BS**（`18513`/`18523`，可见 Chromium，8/8 双语明暗视口组合、每组 19/19 设置页共 152 次巡检、500 张 PNG+DOM、58/58 流式请求、0 `pageerror`）：实机复现 5 项缺陷（实时核验 **3 项 `[CLEAN]` 零 i18n 改动**：`BS-01` 低、`BS-04` 低、`BS-05` 中；2 项 `BS-02`/`BS-03` 因 `i18n/*.json` 并行脏保护延后）；主控已目视复核 3 张代表截图（`EL10-general.png`、`mission-edit-empty.png`、`ZL10-mention-ready.png`）。报告：`scratch/r17/slice-bs/Slice-BS-Audit.md`。
  - **Slice BT**（`18514`/`18524`，可见 Chromium，15 类产物 × 300 视图、448 张 PNG+DOM、39/39 流式请求、0 `pageerror`）：实机复现 6 项缺陷（实时核验 **3 项 `[CLEAN]` 零 i18n 零脏 CSS 改动**：`BT-04` 中、`BT-05` 低、`BT-06` 低；3 项 `BT-01`/`BT-02`/`BT-03` 因并行脏文件延后）；主控已目视复核 4 张代表截图（`find-values.png`、`sm-enD-footer.png`、`zhD-fit.png`、`enL-300-07.png`）。报告：`scratch/r17/slice-bt/Slice-BT-Audit.md`。
- **当前基线核对（`f6764b544`）**：已逐一读取 10 项 `[CLEAN]` 缺陷对应的全部目标源码，确认根因在当前 `HEAD` 均真实存在且所有涉及路径 100% 干净。

---

## 分波次根因分析与实施计划

### Wave 152 — 后端共享恢复/权限续执行/快照竞态/技能局部移除根治（4 项：2 P1 · 2 P2）

1. **`BQ-01`（P1，冷重启恢复后收件箱唤醒在未决权限落定前抢先完成重复回复并排空队列）— `packages/opencorvus/src/permission/authority-continuations.ts`、`packages/opencorvus/src/session/inbox-runner.ts`、`packages/opencorvus/src/session/loop-active-turn.ts`**
   - 根因：`interrupted-assistant-recovery.ts` 正确保留了带未决权限的独立助手消息（跨 Chat、Side Chat、Continuous Goal、Scheduled Automation 四入口），但临时恢复拥有者释放后触发 `SessionInboxRunner.wakeReleased` 进而进入 `SessionLoop`（`loop-active-turn.ts`）。两处均未检查 `permission_ledger` 中该会话是否存在未决且未结算的独立权限等待，导致循环对同一父用户消息直接生成第二条 `stop` 助手回复并顺势排空 `next_step`/`next_turn` 队列。
   - 修复：在 `permission/authority-continuations.ts` 基于既有 `PermissionLedgerTable` + `ToolPartRequestTable` + `ToolPartOutcomeTable` + `MessageTable` 提供单一事实来源查询 `hasUndecidedPermissionWait({ projectID?, sessionID, messageID? })`（零新增跨包依赖、零环）；在 `SessionInboxRunner.wakeReleased` 中若独立非 Mission 会话仍存在未决权限等待则直接返回 `false` 保留持久化 `inbox_wake_seq` 不消费；同时在 `loop-active-turn.ts` 入口校验若尾部未完成助手持有未决权限则直接以 `{ kind: "break", result: { type: "stop", finalized: false } }` 干净退出，待操作员决策或取消后由权限续执行路径恢复主循环并按 `next_step` 先于 `next_turn` 排空队列。
2. **`BQ-02`（P1，已接受的权限拒绝/批准被空闲待机本地 Prompt 拥有者阻断致工具与定时任务滞留直至二次重启）— `packages/opencorvus/src/session/permission-continuation.ts`**
   - 根因：`resumePermissionContinuation` 在获取续执行所有权前仅调用 `SessionPromptState.hasOwnedPromptInAnyDirectory(session.id)` 判断是否已有活跃执行，将无活跃输入（`active_input_message_id === null`）的本地空闲待机拥有者误判为持有原工具等待者的 `"live"` 状态，从而跳过 `recoverDeniedToolPermission` 与 `completeRecoveredToolMessage`，导致工具结果与定时任务运行记录长期悬空直至进程再次重启。
   - 修复：在 `resumePermissionContinuation` 的 `hasOwnedPromptInAnyDirectory` 判定前调用已有的原子原语 `await SessionPromptState.retireIdleStandbyPrompts([session.id])`，安全退让空闲待机本地拥有者（包括普通 Chat 待机及 Side Chat/Continuous Goal/Scheduled Automation 非 Chat 待机，而绝不干扰真正在执行活跃轮次的拥有者），随后正常接管所有权结算被拒/已批工具、闭合助手消息并恢复主循环。
3. **`BQ-03`（P2，Git 快照采集与并发格式化临时文件删除竞态致 `fatal: pathspec '.oc-format-...'` 失败）— `packages/opencorvus/src/tool/file-mutations.ts`、`packages/opencorvus/src/util/git-source-stage.ts`**
   - 根因：`tool/file-mutations.ts` 格式化前在同目录创建 `.oc-format-<uuid>` 临时副本并在 `finally` 删除；与此同时 `util/git-source-stage.ts` 枚举工作区路径后，对已消失（`lstat` 返回 `ENOENT`）的未跟踪路径仍落入 `else ordinary.push(pathname)` 分支，导致 `git add --all --pathspec-from-file=-` 报 `fatal: pathspec '...did not match any files'`，中断重叠中的定时任务唤醒。
   - 修复：（a）在 `tool/file-mutations.ts` 维护当前进程正在格式化中的精确规范路径集合 `activeFormatterTempPaths`（供 `git-source-stage.ts` 精确跳过正在写入/清理的内部临时文件，同时完好保留任何真实用户文件）；（b）在 `util/git-source-stage.ts` 中对 `!entry && !preparedTrackedSet.has(pathname)` 的已消失未跟踪路径直接跳过不再推入 `ordinary`；（c）若未跟踪文件在 `lstat` 与 `git add --all` 之间极短窗口被并发删除导致 `did not match any files`，从完整 `gitSourceSnapshot` 有界重试（最多 3 次）整树采集，绝不发布残缺快照。
4. **`BR-01`（P2，移除纯项目级导入技能仍无条件调用 `patchGlobal` 重写全局配置并触发跨项目对账）— `packages/opencorvus/src/skill/manager-sources.ts`**
   - 根因：`removeSource` 在计算 `matchedInGlobal` 后，即使 `matchedInGlobal === false`（纯项目 `.opencorvus/skill/<name>` 导入），仍无条件执行 `patchGlobal(...)`、`Config.getGlobal()` 复查与 `Config.state.resetAll()`，重写全局配置文件并触发所有已注册项目的配置候选校验与运行时对账。
   - 修复：仅当 `matchedInGlobal` 为 `true` 时才调用 `patchGlobal` 并复查低优先级全局配置归属；纯项目级移除仅执行项目引用清理、物理目录验证删除及项目级 `Config.state.reset()` + `resetInstalledDiscoveryState()`，全局配置保持零写入。

---

### Wave 153 — Overlay Web UI 零冲突零 i18n 根治（6 项：2 中 · 4 低）

1. **`BS-01`（低，浅色主题关闭态开关滑块与轨道对比度仅 1.59∶1）— `packages/overlay/src/styles/tokens/design-language.css`、`packages/overlay/src/styles/primitives/selection-control.css`**
   - 根因：`.oc-switch-control` 关闭态轨道仅混入 16% `--text-strong`，浅色主题下为 `#cdcdcf` 配 `#ffffff` 滑块，滑块/轨道对比度仅 1.59∶1，轨道/行底对比度仅 1.48∶1。
   - 修复：在 `design-language.css` 引入语义开关关闭态令牌 `--oc-switch-track-off-bg` 与 `--oc-switch-track-off-border`（浅色主题提高混入比例至 ≥48% 使白滑块/轨道对比度 ≥3.8∶1、轨道/行底 ≥3.2∶1，暗色主题同步保持高对比度清晰轮廓），在 `selection-control.css` 消费该单一令牌，不影响开启态与聚焦环。
2. **`BS-04`（低，编辑多步任务草稿空白请求静默拒绝无提示）— `packages/overlay/src/services/mission.ts`、`packages/overlay/src/components/MissionDraftEditDialog.tsx`**
   - 根因：`canSaveMissionDraftEdit` 将空白请求与其他阻塞条件折叠为布尔值，`MissionDraftEditDialog` 禁用按钮且在 `Ctrl+Enter` 时静默返回，没有任何行内反馈。
   - 修复：在 `services/mission.ts` 导出结构化校验原因 `missionDraftEditValidationIssue`（复用已有 `mission_board.create.enter_request` 译文键，零 `i18n/*.json` 改动）；在 `MissionDraftEditDialog.tsx` 中当用户尝试在空白/全空格状态下通过按钮或 `Ctrl+Enter` 提交时展示行内错误 `Feedback` 并将焦点保持在 `requestInput`，输入恢复非空后自动清除。
3. **`BS-05`（中，中文 `@` 选择器内置技能显示英文描述且缺失中文检索词）— `packages/overlay/src/components/ChatComposer.catalog.ts`**
   - 根因：`mentionCatalog` 的 `skills` 分支直接传原始 `skill.description`，未像 Settings → 通用工作面板一样复用已有的 `builtinSkillDescription` 与 `builtinSkillSearchTerms`。
   - 修复：在 `ChatComposer.catalog.ts` 的 `skills` 映射中接入 `builtinSkillDescription(skill).text` 作为 `description`、接入 `builtinSkillSearchTerms(skill).join(" ")` 作为 `sourceDescription`，使中文界面展示已审校中文描述且同时支持中英文关键词检索（如 `@已渲染网页` 与 `@rendered`），零 `i18n/*.json` 修改。
4. **`BT-04`（中，右栏 `+` 添加工具打开 Review/Problems 掉焦 `BODY`）— `packages/overlay/src/components/right-dock/controller.ts`、`packages/overlay/src/components/right-dock/views.add.tsx`**
   - 根因：`views.add.tsx` 在启动任意工具时于 `onCloseAutoFocus` 取消菜单默认回焦，且 Kobalte `DropdownMenu.Item` 通过 `setTimeout(() => menuContext.close(true))` 延迟关闭并在卸载 `FocusScope` 时释放焦点陷阱；Review 与 Problems 未自带内部聚焦回调，卸载原菜单项后焦点直接掉落 `BODY`。
   - 修复：在 `right-dock/controller.ts` 集中维护 `addMenuLaunch` 与 `onAddMenuCloseAutoFocus`（替换 `views.add.tsx` 中分散的局部标记），对无自聚焦面板（Review/Problems/Deliveries/Screenshots/Requirements/Goals 及重开同类标签页）在 Kobalte `onCloseAutoFocus` 卸载后经 `queueMicrotask` 执行 `reflowAndRestoreFocus()`，复用 `restoreRightDockFocus` 将焦点稳定移交当前选中 `.right-dock-tab[aria-selected="true"]`；对 Explorer/Search/Terminal/Browser 保持 `{ kind: "delegated" }`，绝不干扰其自有输入框聚焦调度。
5. **`BT-05`（低，300px 时间线 `Fit all` 丢失日期刻度仅剩年份 `2026`/`2026年`）— `packages/overlay/src/services/artifact-timeline.ts`、`packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`**
   - 根因：`TimelineArtifact` 拟合时间窗后完全交由 `vis-timeline` 自动挑选刻度，300px 窄栏下 6 天数据退化为月刻度，主轴仅剩年份而次轴月份标签被裁切在可视区左侧之外。
   - 修复：在 `services/artifact-timeline.ts` 新增纯计算函数 `computeReadableTimelineAxis(spanMs, canvasWidth)`，根据实际可见时间跨度与画布像素宽挑选兼顾可读间距（≥52px/格）的 `{ scale, step }`（例如 6–10 天跨度在 251px 宽下自动选用 `{ scale: "day", step: 2 }`，主轴展示 `2026年12月` / `December 2026`、次轴展示清晰日期刻度）；在 `TimelineArtifact.tsx` 的 `fitAll`、`resize` 与 `rangechanged` 中同步应用，保留手动缩放交互与既有本地化格式。
6. **`BT-06`（低，300px 窄栏 Mermaid 流程图默认拟合缩至 6.62px 不可读）— `packages/overlay/src/components/interactive-artifact/DiagramArtifact.tsx`**
   - 根因：`DiagramArtifact` 默认拟合模式无可读性下限，605px 宽流程图压缩至 250px 内后 16px 标签缩至 6.62px。
   - 修复：在 `DiagramArtifact.tsx`（零 CSS 修改）通过 `ResizeObserver` 跟踪画布有效宽并读取渲染后 SVG 标签字号，定义最低可读字号下限（`11px`）；当拟合缩放会使文字低于 `11px` 时，以可读下限尺寸激活既有的 `data-natural-size="true"` 横向可滚动渲染（将 605px 图表保底在 ~417px、有效字号 ≥11px），同时保留显式 `Original size`（1:1 原尺寸）与 `Fit to view` 切换按钮及宽屏居中拟合体验。

---

## 延后项与已解决项说明（7 项）

- **已确认并行修复（1 项）**：`BR-03`（空闲待机 Peer 持有会话导入报错文案丢失）已在最新 `session/message-mutations.ts` 与 `cli/error.ts` 修复并经 Astra 复验。
- **并行活跃脏文件严格保护延后（6 项）**：
  - `BR-02`（P3，CLI 误将终态会话删除拒绝归类为未预期异常）：涉及并行脏状态 `packages/opencorvus/src/cli/error.ts`。
  - `BS-02`（低，中文自进化引导词“模型与服务商”与设置标签不匹配）、`BS-03`（中，定时任务全空格名称快捷键提交无提示）：涉及并行脏状态 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
  - `BT-01`（中，300px 代码产物查找面板遮挡源码并裁切替换行）：涉及并行脏状态 `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`。
  - `BT-02`（中，300px 电子表格页脚工作表滚动箭头裁切不可点击）：涉及并行脏状态 `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`。
  - `BT-03`（中，电子表格 `All sheets` 切换工作表掉焦 `BODY`）：涉及并行脏状态 `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`。

---

## 验证与交付计划

1. **Wave 152 正向契约测试**：新建 `packages/opencorvus/test/round17-wave152-astra-remediation.test.ts` 覆盖 `BQ-01`、`BQ-02`、`BQ-03`、`BR-01` 全部正向契约，回归相关 permission/snapshot/skill 测试、`packages/opencorvus typecheck` 与 `check:module-topology`。
2. **Wave 153 Overlay 门禁与可见 Chromium（`headless: false`）逐项视觉复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`（核实本波次涉及样式零未解析令牌）、`build`（含渲染器公开面检查），在独立隔离端口 `18515`/`18525` 通过 Node.js Playwright 访问 `http://127.0.0.1:18515/ui/` 逐项实机复验 6 项 UI 修复（覆盖 Light/Dark 与 `en-US`/`zh-CN`）并逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 152、Wave 153、本规格与双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 交付与实机复验账本

### 提交记录

| 波次 | Commit SHA | 范围与内容 |
| --- | --- | --- |
| Wave 152 | `742d3e750` | 后端 4 项零冲突根因修复（`BQ-01` P1、`BQ-02` P1、`BQ-03` P2、`BR-01` P2）及聚焦正向契约测试 `packages/opencorvus/test/round17-wave152-astra-remediation.test.ts`（8 文件，`+590/-88`） |
| Wave 153 | `6089399f2` | Overlay Web UI 6 项零冲突零 `i18n/*.json` 零脏 CSS 根因修复（`BS-01` 低、`BS-04` 低、`BS-05` 中、`BT-04` 中、`BT-05` 低、`BT-06` 低；10 文件，`+257/-40`） |

### 自动化契约、类型、拓扑与构建门禁

- `bun test --cwd packages/opencorvus test/round17-wave152-astra-remediation.test.ts`：**4 pass / 0 fail（21 次 `expect()` 断言）**，覆盖 `BQ-01`、`BQ-02`、`BQ-03`、`BR-01` 全部正向契约。
- `bun run check:module-topology`：**ok（2131 modules，12428 static edges，static cycles 0，server cycles 0，11 clean imports passed）**。
- `bun run --cwd packages/opencorvus typecheck`：**exit 0**。
- `bun run --cwd packages/overlay typecheck`：**exit 0**。
- `bun run --cwd packages/overlay check:i18n`：**ok（2 locales，6031 top-level keys，零 `i18n/*.json` 修改）**。
- `bun run --cwd packages/overlay check:css-tokens`：本波次触及的 `design-language.css` 与 `selection-control.css` **0 未解析令牌**（唯一报错来自无关并行脏文件 `src/styles/surfaces/artifact-space.css:173`）。
- `bun run --cwd packages/overlay build`（`vite build && check:renderer-surface`）：**exit 0**（`renderer public surface check passed (1 assignment, 1 declared global)`）。

### 可见 Chromium（`headless: false`）端到端实机与人工目视复验（端口 `18515`/`18525`，`0 pageerror`，退出后双端口释放 `18515:true 18525:true`）

1. **`BS-01`（`01-bs01-light-switch-contrast.png`）**：浅色主题 `Settings → General` 关闭态开关轨道 `#7D7D7F` 与白色滑块 `#FFFFFF` 对比度由 `1.59∶1` 提升至 **`4.11∶1`**，轨道与行背景对比度由 `1.48∶1` 提升至 **`3.80∶1`**，开启态/关闭态区分清晰。
2. **`BS-05`（`02-bs05-zh-mention-builtin-skill.png`）**：`zh-CN` 聊天输入框键入 `@已渲染网页` 立即命中内置技能 `browser-use`（`matchedBrowserUse: true`，`hasChineseDesc: true`），展示审校中文描述 `通过 OpenCorvus 原生 Browser Use 工具操作已渲染网页...`。
3. **`BS-04`（`03-bs04-mission-draft-edit-validation.png`）**：`zh-CN` 多步任务草稿编辑弹窗清空为空格并按 `Ctrl+Enter` 后展示行内校验错误 `请填写请求与完成要求。`（`[data-ui="mission-draft-edit-validation"]`），焦点留在输入框（`focusStillInTextarea: true`，`aria-invalid="true"`）。
4. **`BT-05`（`04-bt05-timeline-300px-date-axis.png`）**：300px 窄右栏（中心画布 253px）点击 `适应全部` 后主轴清晰展示 `2026年12月`，次轴均匀展示 `9日 / 11日 / 13日 / 15日 / 17日`，零重叠截断。
5. **`BT-06`（`05-bt06-diagram-300px-readable.png`）**：300px 窄右栏（容器宽 283px）渲染 606px 宽 Mermaid 流程图自动启用可读下限（`data-natural-size="true"`，渲染宽 417px，有效标签字号由 `6.62px` 提升至 **`11.01px`**，`scrollableX: true`），并完整保留 `原始大小` 切换按钮。
6. **`BT-04`（`06-bt04-add-review-focus.png`、`07-bt04-add-problems-focus.png`）**：在 300px 窄右栏通过 `+` 菜单键盘打开 `审阅`（`diff`）与 `问题`（`problems`）后，焦点精准落在当前选中标签按钮（`BUTTON.oc-tab.right-dock-tab[role="tab"][aria-selected="true"]`）并呈现清晰聚焦环，不再掉落 `BODY`；随后打开 `搜索` 仍直接聚焦 `INPUT[data-ui="workspace-search-input"]`，零干扰既有自聚焦面板。

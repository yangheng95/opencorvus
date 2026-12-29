# OpenCorvus Harness 第四十二轮 Astra 实机深度审计与源码优化方案（Slices FM–FP，端口 19131–19145）

> 状态：实施中（已落盘方案，按 Wave 206 后端 + Wave 207 桌面界面推进）
> 创建日期：2026-12-29
> 工作目录：`D:\myhexin-local\opencorvus`（主工作目录，`main` 分支）
> 隔离端口分配：Server（后端服务）`19131–19135` / Strict Streaming Mock LLM（严格流式模拟大语言模型）`19141–19145`

---

## 1. Recall（任务回溯与约束核对）

### 1.1 用户原始要求
- 持续指挥 Astra 实机测试 OpenCorvus Harness（编排与运行时测试床）中的破碎感、矛盾感与历史债，并基于实机证据与源码根因分析直接优化源码。

### 1.2 硬约束与工作区边界
1. 严格遵守 `AGENTS.md`：禁止 `--no-verify`、`git reset`、`git clean`、变基、强推或新建分支/工作树；仅修改并提交本轮精确归属文件，完全保留并行会话/用户未暂存与已暂存变更。
2. 零国际化（i18n，Internationalization）词典冲突：本轮不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
3. 零并发脏文件冲突：实时核查全部 22 个候选目标文件均为 `100% [CLEAN]`。
4. 所有 LLM（Large Language Model，大语言模型）交互 100% 严格流式（`nonStreamingCount = 0`）；UI（User Interface，用户界面）验收仅通过 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）交互与人工审图完成，不新增或运行任何 UI 自动化测试。
5. 后端修改必须通过 `bun run check:module-topology -- --working-tree`（零静态循环）、`packages/opencorvus` `tsc --noEmit` 及聚焦正向契约测试；前端修改必须通过 `tsc --noEmit`、`check:i18n`、`build`（含 `check:renderer-surface`）与 `check:css-tokens`。

### 1.3 四路隔离 Astra 只读实机审计证据摘要
四路并行审计全部以退出码 `0` 完成，严格流式零降级（`nonStreamingCount = 0`），无安全拦截，共收敛 **20 项实机确认的 `[CLEAN]` 根因缺陷**：
- **Slice `FM`**（`19131`/`19141` — Task Orchestrator / Subagents / Team Collab / Cancellation）：204 次 HTTP、107 次 SQLite、`90/90` 严格流式、2 次冷重启，产出 `FM-01`..`FM-05`（4 P1 + 1 P2）。
- **Slice `FN`**（`19132`/`19142` — Built-in Tools / Attachments / File & Upload Routes）：151 次 HTTP、48 次 SQLite、`59/59` 严格流式，产出 `FN-01`..`FN-05`（1 P1 + 4 P2）。
- **Slice `FO`**（`19133`/`19143` — Settings Panels Deep UI）：163 张实机 PNG、`pageErrors = 0`、`7/7` 严格流式，产出 `FO-01`..`FO-05`（1 High + 4 Medium）。
- **Slice `FP`**（`19134`/`19144` — Workspace Editors / Problems / Task Detail / Subagent UI）：108 张实机 PNG、`pageErrors = 0`、`16/16` 严格流式，产出 `FP-01`..`FP-05`（1 High + 3 Medium + 1 Low）。

---

## 2. 根因分析与单源修复设计

### 2.1 Wave 206 — 后端与运行时（9 项 `[CLEAN]` 根因修复，`FM-03`/`FM-04`/`FN-02` 大范围重构项按风险拆解或单列跟进）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FP-05` | High / P1 | `lsp/typescript-service.ts` 暴露了仅随 `projectFiles` 递增的 `getProjectVersion`，未覆盖未保存内存缓冲（`buffer`）与打开脚本列表变化，导致代码编辑器未保存草稿始终返回上一次的过期 TypeScript 诊断。移除不完整的 `getProjectVersion`（保留 `projectFiles` 注入 `getScriptFileNames` 以同时满足 `FF-04` 外部新建文件刷新），让 TypeScript 语言服务每次同步均核对真实脚本名与版本号。 | `packages/opencorvus/src/lsp/typescript-service.ts` |
| `FN-01` | P1 | `patch/index.ts` 使用 `.trim()` 剥离补丁头文件名中的尾随不换行空格（`\u00a0`），导致 `apply_patch` 静默改写兄弟文件 `sales.txt` 而未修改目标 `sales.txt\u00a0`。改为仅剥离语法分隔符与行尾 `\r`，完整保留文件名中的所有字符。 | `packages/opencorvus/src/patch/index.ts` |
| `FM-01` | P1 | 并发 `POST /task/:id/cancel` 合并至进行中的取消请求时仅记录首个胜出键，后续重放合并键未绑定该取消事件，导致误停后续新一轮任务。在 `task-api/cancellation.ts` 合并挂起取消时持久化记录所有已确认幂等键与取消事件的绑定并在重放时优先命中。 | `packages/opencorvus/src/task-api/cancellation.ts` |
| `FM-02` | P1 | 已关闭的 Mission 收到第二笔 `POST /mission/:id/abort`（新幂等键）时直接返回已有关闭记录而未绑定第二笔键，导致重开 Mission 后重放第二笔键误关新执行。在 `mission/execution-closure.ts` 与 `execution-closure-facts.ts` 对已关闭态收到新幂等键时原子记录键绑定回执并在重放时优先命中。 | `packages/opencorvus/src/mission/execution-closure.ts`、`packages/opencorvus/src/mission/execution-closure-facts.ts` |
| `FM-05` | P2 | 已归档任务的 `operator-steer` 在 `task-api/messages.ts` 将 `TaskExecutionIneligibleError` 按文本误转为 `400 OperatorSteerTargetError (descriptor_mismatch)`。透传已有强类型准入错误 `TaskExecutionIneligibleError`（映射 `409`）。 | `packages/opencorvus/src/task-api/messages.ts` |
| `FN-03` | P2 | `tool/text-file.ts` 在读取已发布附件时先按 `.dat` 等扩展名拒绝，未优先参考已声明的 `text/csv` 等可解码文本 MIME（Multipurpose Internet Mail Extensions，多用途互联网邮件扩展类型）。当提供声明媒体类型且 `isDecodableText(declaredMime)` 为真时跳过扩展名黑名单，仍保留严格 UTF-8 与字节校验。 | `packages/opencorvus/src/tool/text-file.ts` |
| `FN-04` | P2 | `tool/webfetch.ts` 将 HTML 表格转 Markdown 时逐行独立枚举单元格，忽略 `rowspan`/`colspan` 导致后续行列值错位。改为构建考虑 `rowspan`/`colspan` 占位的二维逻辑网格后再渲染 Markdown 表格。 | `packages/opencorvus/src/tool/webfetch.ts` |
| `FN-05` | P2 | `tool/run-script-web-globals.ts` 的 `TextDecoder` polyfill 忽略 `{ stream: true }` 选项并立即将跨块拆分的 UTF-8 序列替换为 ``。改为每个实例维护待续字节缓冲与 BOM（Byte Order Mark，字节顺序标记）状态，在 `{ stream: true }` 时保留尾随不完整 UTF-8 序列直到下一次调用或最终 flush。 | `packages/opencorvus/src/tool/run-script-web-globals.ts` |
| `FM-03` / `FM-04` / `FN-02` | P1 / P2 | **显式单列跟进**：`FM-03`（`join_mode: "any"` 取消结算与恢复事件类型重构）、`FM-04`（后台子智能体冷重启 handoff 与直接用户 inbox 隔离）与 `FN-02`（Windows Unicode 大小写折叠文件系统实体标识重构）涉及多模块持久化事件契约重构，留作专项跟进避免仓促改写核心恢复状态机。 | `specs/` 记录跟进 |

### 2.2 Wave 207 — 桌面界面（9 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FO-01` | High | `select-control.css` 的组合框列表高度上限未计入 `--kb-popper-content-available-height`，导致 150% 缩放下时区列表顶部溢出视口（`y = -32`）并回车选中不可见项。将 `--kb-popper-content-available-height` 纳入 `max-height: min(...)`。 | `packages/overlay/src/styles/primitives/select-control.css` |
| `FO-02` | Medium | `ScheduledCalendarField.tsx` 弹层内的 Tab 按键未关闭日历弹层，导致焦点移走后日历仍悬浮遮挡表单。在日历弹层失焦或 Tab 越界离开时自动关闭弹层。 | `packages/overlay/src/components/settings/ScheduledCalendarField.tsx` |
| `FO-03` | Medium | `BrowserComputerPanel.controller.ts` 按 Escape 取消端点编辑时以 `preventScroll: true` 聚焦屏外单选钮。先对可见分段项执行 `scrollIntoView({ block: "nearest" })` 再聚焦。 | `packages/overlay/src/components/settings/BrowserComputerPanel.controller.ts` |
| `FO-04` | Medium | `InstalledSkills.tsx` 在远程 URL 输入框外嵌套双层 `TextField.Root`，导致错误态与 `aria-invalid`/`aria-errormessage` 未绑定到输入框且错误文案拼入字段名。移除多余内层 `TextField.Root`，统一由外层根管理校验状态。 | `packages/overlay/src/components/settings/skill-market/InstalledSkills.tsx` |
| `FO-05` | Medium | `usage-charts.tsx` 拖拽加宽侧栏时年度热力图未保持贴右对齐，导致最新活跃日滚出视口。记录缩放前是否贴右并在容器尺寸变化后维持贴右（优先保活聚焦格）。 | `packages/overlay/src/components/settings/usage-charts.tsx` |
| `FP-01` | Medium | `inspector.04-collaboration.css` 未在子智能体回复正文恢复文本选择，`WorkspacePanels.tsx` 也未包裹 `QuotationSelection`。在子智能体回复启用 `user-select: text` 并在 `WorkspacePanels.tsx` 包裹 `QuotationSelection`。 | `packages/overlay/src/styles/surfaces/inspector.04-collaboration.css`、`packages/overlay/src/app/WorkspacePanels.tsx` |
| `FP-02` | Medium | `workspace.02-editor-shell.css` 在紧凑 Markdown Split 视图下允许大纲区塌缩至 `9.78px` 不足一行。为紧凑分屏大纲保留至少一整行缩放高度与内边距。 | `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css` |
| `FP-03` | Medium | `diff.css` 在 `<= 540px` 或 `<= 820px` 视口下将变更导航条从 `sticky` 降为 `static`，点击下一处变更将导航按钮滚出视口。保持变更导航条在滚动容器内 `position: sticky; top: 0;`。 | `packages/overlay/src/styles/surfaces/diff.css` |
| `FP-04` | Low | `QuotationSelection.tsx` 固定减去 `44px` 放置引用浮条，150% 缩放下 53px 高浮条压盖选区顶部 `9px`。改为按实测工具栏尺寸与缩放间距定位（空间不足时翻转到选区下方）。 | `packages/overlay/src/components/QuotationSelection.tsx` |

---

## 3. 验证计划

1. **后端拓扑、类型与正向契约测试**：
   - 新增 `packages/opencorvus/test/round42-backend-astra-remediation.test.ts`，覆盖 `FP-05`、`FN-01`、`FN-03`、`FN-04`、`FN-05` 等正向契约。
   - 运行 `bun run check:module-topology -- --working-tree`、`packages/opencorvus` `tsc --noEmit` 及 `bun test packages/opencorvus/test/round42-backend-astra-remediation.test.ts`。
2. **前端静态门禁**：
   - 运行 `bun run check:architecture-index`。
   - 在 `packages/overlay` 运行 `bun run typecheck && bun run check:i18n && bun run build && bun run check:css-tokens`。
3. **隔离端口 `19135`/`19145` 实机与可见有头 Chromium 视觉复核**：
   - 启动隔离服务端（`19135`）与严格流式模拟 LLM（`19145`，`nonStreamingCount = 0`），通过 Windows Node.js Playwright（`headless: false`, `--force-device-scale-factor=1`）验证后端与桌面界面修复，人工审图并清理所有验证进程。

---

## 4. Delivery Ledger（交付台账）

### 已落地提交

- **Wave 206 后端修复与正向契约测试**（`eda165bc8`）：共修复 7 项后端根因（`FP-05`、`FN-01`、`FM-02`、`FM-05`、`FN-03`、`FN-04`、`FN-05`），新增正向契约测试 `packages/opencorvus/test/round42-backend-astra-remediation.test.ts`（`4/4` 通过），并复跑 `packages/opencorvus/test/round40-backend-astra-remediation.test.ts`（`5/5` 通过，确认 `FF-04` 与 `FP-05` 双契约共存）。
- **Wave 207 前端界面修复**（`3ccffabc1`）：共修复 9 项 Settings 与 Workspace 界面根因（`FO-01`..`FO-05`、`FP-01`..`FP-04`），零改动 `en-US.json`/`zh-CN.json`。

### 延期后续跟踪项（未在本轮修改）

- `FM-01`（`task-api/cancellation.ts`）、`FM-03`、`FM-04`、`FN-02`：保留原状，留待后续轮次单独专项治理。

### 门禁与实机复验结果

- `bun run check:module-topology -- --working-tree`：通过（`2174 modules, 13198 static edges, static cycles 0; server cycles including literal imports 0`）。
- `bun run check:architecture-index`：通过。
- `packages/opencorvus`：`bun run typecheck` 通过（`0` 错误）；`round42-backend-astra-remediation.test.ts` `4 pass / 0 fail`。
- `packages/overlay`：`bun run typecheck`、`bun run check:i18n`（`6110 top-level keys`）、`bun run build`、`bun run check:css-tokens`（`297 global tokens` 无环）全部通过。
- 隔离实机复验（端口 `19135` / `19145`，有头 Chromium + 严格流式 Mock LLM）：`FP-05` 未保存草稿诊断实时生效（`diskErrors: 0, draftErrors: 1, ok: true`），`pageErrors: []`，`nonStreamingCount: 0`，已人工视觉核验 `verify-r42-fo04-skills.png`。

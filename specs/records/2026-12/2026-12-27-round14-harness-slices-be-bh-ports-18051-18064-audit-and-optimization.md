# OpenCorvus Harness 第十四轮 Astra 实机深度审计（Slices BE–BH，端口 18051–18064，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中 `apply_patch` 带缩进锚点错改代码块与无尾换行末行删除字节不一致、覆盖型角色静默丢失 `prompt_append`、无效 `--model` 残留可见空会话、300px 右侧栏标签头 60fps 无限高度抖动、地图产物 Fit Data 裁切北端图钉与暗色本地底图黑底黑针、表格撤销掉焦串改聊天草稿、表格/ZIP 预览入口掉焦 `BODY`、斜杠命令提示与回车行为矛盾及暗色高亮对比度不足等 11 项零冲突真实缺陷。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离实机只读审计（零仓库写入）、全仓源码根因与并发基线核验，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 严格保护共享工作区并行未提交文件：当前 `packages/opencorvus/src/session/fork-lineage.ts` 与 `fork-session.ts` 处于并行活跃修改状态，诚实延后 `BF-02` 绝不越界触碰；所有 Overlay 改动零 `i18n/*.json` 修改。
  3. 非 UI 改动必须配套聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:18055/ui/`（不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  4. 分波次精确路径提交，同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `18051`–`18054` / `18061`–`18064` 全释放 `bind OK`）**：
  - **Slice BE**（`18051`/`18061`，321 次 HTTP、2,680 条 SSE、235 次流式 LLM、97 次工具结果、72 次 SQLite、4 次冷重启）：确认 3 项当前主线仍复现缺陷——**`BE-02`（P1 `[CLEAN]`）**、`BE-03`（P2，原 `[DIRTY]`，当前 `config/schema.ts` 已归净 `[CLEAN]`）、**`BE-04`（P3 `[CLEAN]`）**（`BE-01` 已由并行提交修复）。报告：`scratch/r14/slice-be/Slice-BE-Audit.md`。
  - **Slice BF**（`18052`/`18062`，77 次 CLI、195 帧 ACP JSON-RPC、288 次 HTTP、144 次流式 LLM、108 次 SQLite）：确认 2 项开放缺陷——`BF-02`（P2，`fork-lineage.ts`/`fork-session.ts` 当前并行脏，保护延后）、**`BF-03`（P3 `[CLEAN]`）**（`BF-01` 已由并行提交修复）。报告：`scratch/r14/slice-bf/Slice-BF-Audit.md`。
  - **Slice BG**（`18053`/`18063`，可见 Chromium，8/8 桌面组合，382 对 PNG+DOM JSON，0 `pageerror`）：确认 5 项开放缺陷（全部零 `i18n/*.json` 改动）——**`BG-02`（P2 `[CLEAN]`）**、**`BG-03`（P2 `[CLEAN]`）**、**`BG-04`（P3 `[CLEAN]`）**、**`BG-05`（P3 `[CLEAN]`）**、**`BG-06`（P3，当前 `messages.07-tables-charts-diff.css` 已归净 `[CLEAN]`）**；主控已逐张目视复核 4 张代表缺陷截图。报告：`scratch/r14/slice-bg/Slice-BG-Audit.md`。
  - **Slice BH**（`18054`/`18064`，可见 Chromium，全量 11 类交互产物 + 窄栏 300px 实测 + 13 渠道表单 + Archive/Missions/Space/Evolution，浏览器关闭且双端口 `bind OK` 后遇宿主重启中断最终 Markdown 汇总；主控已提取并目视复核 `dock-recheck-1/2.png`、`dock-map.png`、`en-D-1024-dock-map.png` 及 `final-frames.json` 原始帧几何证据）：确认 2 项高危 `[CLEAN]` 缺陷——**`BH-01`（P1 `[CLEAN]`，300px 右侧栏标签头 40px↔69px 60fps 无限振荡）**、**`BH-02`（P2 `[CLEAN]`，地图产物 Fit Data 裁切北端图钉 + 暗色本地底图黑针溶入黑底，同步根治第十三轮延后的 `AZ-03` 南端归属遮挡）**。
- **并发基线核对（`e575535c6`）**：已逐一核验并行提交 `d7274f0c3`（仅修 `patch/index.ts` 成对行尾）与 `6f96425ba`（仅修 `WorkspaceTablePreview.tsx` 删除行/Apply/Cancel 焦点），确认上述 11 项根因在当前 `HEAD` 全部真实存在且涉及源码文件全部为 `[CLEAN]`。

---

## 分波次根因分析与实施计划

### Wave 137 — 后端工具、配置校验与 CLI 预检（4 项：1 P1 · 1 P2 · 2 P3，3 个干净源码文件 + 1 个正向测试文件）

1. **`BE-02`（P1，带缩进 `apply_patch` 锚点静默错改后续错误代码块）— `packages/opencorvus/src/patch/index.ts`**
   - 根因：`parsePatch` 第 71 行对 `@@` 上下文头执行 `slice(2).trim()` 擦除前导缩进；随后 `computeReplacements` 先在后文匹配无缩进同名行推进游标越过真正目标块，再经 `trim()` 回退匹配错误块并翻倍缩进后报告成功。
   - 修复：解析 `@@` 头部时仅剥离 `@@` 后单个语法分隔空格（完整保留前导缩进）；对锚点与 `old_lines` 候选位置进行联合分层匹配（优先精确锚点 + 精确 `old_lines` 组合，再逐级降级），严禁越过精确目标块落入错误块。
2. **`BE-04`（P3，删除无尾换行符的末行产出不一致尾字节）— `packages/opencorvus/src/patch/index.ts`**
   - 根因：`deriveNewContentsFromContent` 仅对新增行检查 `hadTrailingNewline`，而纯删除末行后直接拼接保留前缀行自带的换行符，导致 `-drop`、` keep / -drop` 与 `-keep / -drop / +keep` 三种等价 hunk 产出不同尾字节。
   - 修复：以结构化 `{ text, ending }` 行序列构建结果，完整保留全部内部行原始分隔符与 UTF-8 BOM；最终在 `!hadTrailingNewline` 时统一将末行逻辑元素的 `ending` 置为空串，使所有等价删除 hunk 产出完全一致的字节，同时正确处理全行删除与显式空末行。
3. **`BE-03`（P2，`coding` 等覆盖型角色静默接受并丢失 `prompt_append`）— `packages/opencorvus/src/config/schema.ts`**
   - 根因：`agent/role-contract.ts` 将 `coding` 定义为 `promptConfigMode: "override"`，`config/prompt-resolution.ts` 仅在 `mode === "append"` 时读取 `prompt_append`；而 `config/schema.ts` 的 `Overlay.superRefine` 与 `Info.superRefine` 仅拦截了 `append` 角色的 `prompt` 及 `none` 角色的字段，遗漏了 `override` 角色配置非空 `prompt_append` 的对称拒绝。
   - 修复：在 `Overlay.superRefine`（保留 `null` 删除语义）与 `Info.superRefine` 对称拦截 `role.promptConfigMode === "override" && agentConfig.prompt_append != null`，指向精确路径 `["agent", agentID, "prompt_append"]` 并提示使用 `prompt`。
4. **`BF-03`（P3，无效 `--model` 在请求被拒绝前留下可见空会话）— `packages/opencorvus/src/cli/execution/run.ts`**
   - 根因：`selectSession` 的 `beforeCreate` 回调校验了引用与附件，但未校验显式指定的 `args.model`（及可选 `args.variant`），导致 `session.create` 先落库可见空会话，随后 `session.prompt` 才在 `provider-catalog.ts` 抛 `ProviderModelNotFoundError`。
   - 修复：在 `selectSession` 的 `beforeCreate` 回调中通过 `candidate.sdk.provider.list()`（同时统一覆盖本地与 `--attach` 模式）校验显式 `args.model`，若 provider/model 不存在则直接抛出标准 `ProviderModelNotFoundError`（含相近推荐列表）阻断空会话落库。

---

### Wave 138 — Overlay Web UI 零冲突根治（7 项：1 P1 · 3 P2 · 3 P3，14 个干净文件，零 `i18n/*.json` 改动）

1. **`BH-01`（P1，300px 窄右侧栏 2+ 标签时头部 40px↔69px 60fps 无限振荡）— `packages/overlay/src/styles/surfaces/workspace.04-dock-foundation.css`、`packages/overlay/src/components/right-dock/controller.ts`**
   - 根因：300px 下内容宽 288px；无溢出徽章时 `actions` 宽 140px（`136+2+140=278<=288` 保持单行 40px，条宽 146px）→ 2 标签溢出显示 `... 1` 使 `actions` 增至 154px（`136+2+154=292>288` 触发 `flex-wrap` 换行至 69px，条宽暴增至 288px）→ 2 标签重新全部放下取消徽章使 `actions` 缩回 140px → 瞬间解换行回 40px 再度溢出，形成每帧振荡死循环。
   - 修复：双层消除正反馈环——（a）在 `@container right-dock-shell (width < 460px)` 下将 `--right-dock-active-width` 调为 `calc(112px * var(--ui-scale))`，使 300px 下单行即可容纳活跃标签 + `... 1` + 全部操作钮；（b）在 `controller.ts:reflow()` 中检测头部换行态并计算单行可用条宽，防止任何宽度（含显示 `Save all` 时）因隐藏计数回落引发换行↔单行振荡。
2. **`BH-02` + 延后项 `AZ-03`（P2，地图 Fit Data 裁切北端图钉、暗色本地底图黑底黑针及南端归属遮挡）— `packages/overlay/src/services/artifact-map.ts`、`packages/overlay/src/components/interactive-artifact/MapArtifact.tsx`**
   - 根因：`artifactMapVectorTheme` 假设地图始终为浅色日间外部底图，暗色下将针色设为黑色 `--text-on-accent`，在暗色本地底图（`#131315`）上几乎不可见；且 `fitMap()` 使用 `12–36px` 对称内边距，无法容纳 41px 向上延伸的图钉高度及底栏归属条。
   - 修复：`artifactMapVectorTheme` 增加 `localBasemap` 参数，暗色本地底图使用高对比 `theme.accent` 针色与 `theme.surface` 描边；`fitMap()` 改用按画布比例钳制的非对称内边距（顶部 `>= 52px` 保障 41px 图钉完整不裁切，底部按是否存在归属条留足 `40px`/`24px`）。
3. **`BG-02`（P2，表格编辑 `Ctrl+Z` 撤销掉焦至 `BODY` 并致二次撤销串改聊天草稿）— `packages/overlay/src/components/WorkspaceTablePreview.tsx`**
   - 根因：草稿历史回退重新解析并投影新行对象卸载原聚焦单元格，而 `WorkspaceTablePreview` 仅在单元格编辑提交/取消路径修复焦点，未在历史驱动重投影时恢复单元格焦点。
   - 修复：记录表格内最近获焦单元格 `(sourceRecord, column, owner)`（焦点移出表格即清空），当 `table()` 在非编辑态重投影且焦点掉回 `BODY`/断连且仍属同一 `TableOwner` 时，恢复聚焦与滚动可见至对应单元格（或回退表格 `[role="region"]`），绝不抢夺其他控件焦点。
4. **`BG-03`（P2，Explorer 打开 CSV/TSV 表格或 ZIP 压缩包后焦点滞留 `BODY`）— `packages/overlay/src/components/FileEditorPane.document-preview.ts`**
   - 根因：`previewFocusTarget()` 未覆盖 `tableFormat()` 与 `zipSource()`。
   - 修复：在 `FileEditorPane.document-preview.ts` 内通过现有 `readerFrame` 扩展 `previewFocusTarget()` 解析 `.file-editor-table-preview [role="region"][tabindex]` 与 `.zip-preview button[aria-expanded], .zip-preview [tabindex="0"], .zip-preview button`，并在等待异步挂载期间以自销毁 `MutationObserver` 触发 `revealPreview.schedule()`（零改动脏文件 `FileEditorPane.body.tsx`）。
5. **`BG-04`（P3，斜杠命令菜单提示“回车执行 / Enter run”而实际回车仅补全命令）— `packages/overlay/src/services/composer-command.ts`、`packages/overlay/src/components/ChatComposer.submission.ts`、`packages/overlay/src/components/ChatComposer.controller.tsx`、`packages/overlay/src/components/ChatComposer.tsx`、`packages/overlay/src/components/ComposerCommandMenu.tsx`**
   - 根因：`ComposerCommandMenu` 恒定渲染 `chat.command.keyboard_hint`，与 `ChatComposer.submission.ts` 的 `exactZeroArg` 执行判定脱节。
   - 修复：在 `services/composer-command.ts` 抽出单一权威函数 `slashOptionRunsOnEnter(option, query)` 供提交处理器与菜单共享，仅当回车直接执行时显示 `chat.command.keyboard_hint`，否则显示已有本地化键 `chat.mention.keyboard_hint`（零 `i18n/*.json` 改动）。
6. **`BG-05`（P3，暗色模式下高亮斜杠命令/引用项描述与参数对比度仅 3.75:1）— `packages/overlay/src/styles/surfaces/composer.02-mentions-toolbar.css`、`packages/overlay/src/styles/surfaces/composer.01-input.css`**
   - 修复：为 `.composer-mention-option:is([data-selected], [data-highlighted], :hover):not([data-disabled])` 下的 `.composer-mention-option-description`、`.composer-mention-option-kind` 与 `.composer-slash-option-args` 继承 `color: currentColor`，暗色高亮对比度提升至 `10.79:1`。
7. **`BG-06`（P3，表格单元格 `:focus-visible` 焦点环对比度仅 1.33:1/1.59:1 不可辨）— `packages/overlay/src/styles/surfaces/messages.07-tables-charts-diff.css`**
   - 修复：将 `.msg-artifact-table td[data-source-record][tabindex]:focus-visible` 改为 `outline: calc(2px * var(--ui-scale)) solid var(--accent); outline-offset: calc(-2px * var(--ui-scale));`，在明暗主题下均提供清晰高对比内嵌焦点环且不改变单元格尺寸。

---

## 延后项与并行工作区保护（1 项）

- **`BF-02`（P2，带显式消息边界的会话 fork 重试忽略 `settledOnly` 变更）**：`packages/opencorvus/src/session/fork-lineage.ts` 与 `fork-session.ts` 当前处于并行会话活跃脏状态，严格保护不介入。

---

## 验证与交付计划

1. **Wave 137 正向契约测试**：新建 `packages/opencorvus/test/round14-wave137-astra-remediation.test.ts` 覆盖 `BE-02`、`BE-04`、`BE-03`、`BF-03` 全部正向契约，并回归相关 patch/config/cli 测试、`typecheck` 与 `check:module-topology`。
2. **Wave 138 Overlay 门禁与可见 Chromium（`headless: false`）逐项视觉复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`），在独立隔离端口 `18055`/`18065` 通过 Node.js Playwright 访问 `http://127.0.0.1:18055/ui/` 逐项复验 `BH-01`（300px 2+ 标签连续 20 帧高度零抖动）、`BH-02`/`AZ-03`（北端图钉完整未裁切 + 暗色本地底图高对比图钉）、`BG-02`（CSV 单元格 `Ctrl+Z` → `Ctrl+Y` → `Ctrl+Z` 全程保持焦点且不串改聊天草稿）、`BG-03`（Explorer 回车打开 CSV 与 ZIP 获焦）、`BG-04`（`/review` 提示 `Enter select` / `回车选择`）、`BG-05`（暗色高亮描述对比度）、`BG-06`（单元格清晰高对比焦点环），逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 137、Wave 138、本规格与双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 交付与实机验证记录（2026-12-27）

| 波次 | 提交 SHA | 覆盖项 | 涉及文件数 | 核心验证证据 |
|---|---|---|---:|---|
| **Wave 137** | `7ea53ae63` | `BE-02` (P1), `BE-03` (P2), `BE-04` (P3), `BF-03` (P3) | 4 | `packages/opencorvus` `tsc --noEmit` 0 错误；`bun test` 5 文件 **19/19 通过**（98 断言，含新增正向契约测试 `test/round14-wave137-astra-remediation.test.ts` 8/8 通过）；`check:module-topology` 2098 模块 0 静态环 / 0 动态环 |
| **Wave 138** | `60c68af02` | `BH-01` (P1), `BH-02` + `AZ-03` (P2), `BG-02` (P2), `BG-03` (P2), `BG-04` (P3), `BG-05` (P3), `BG-06` (P3) | 14（零 `i18n/*.json`） | `packages/overlay` `tsc --noEmit` 0 错误、`check:i18n ok`（2 locales, 5992 keys）、`check:css-tokens` 通过、`vite build` + `check-renderer-public-surface` 通过；可见 Chromium（`headless: false`，Node.js Playwright，`http://127.0.0.1:18055/ui/`，mock `18065`）捕获并逐张人工目视复核 11 张截图，**0 `pageerror`**，退出后双端口释放 `18055:true 18065:true` |

### Wave 138 可见 Chromium 逐项实机复验汇总

- **`BH-01`（`08-bh01-dock-300px-stable.png`）**：1024×768 桌面视口、右侧栏 300px 宽度、3 个打开标签（`data.csv ×` + `... 2`）下连续采样 **24 帧 `requestAnimationFrame`**，`.right-dock-tabs` 高度恒定 `[40]`（`stable: true`），单行零振荡。
- **`BH-02` + `AZ-03`（`09-bh02-map-300px-dark.png`、`10-bh02-map-300px-light.png`）**：在阻断外部瓦片的本地回退底图上发布 3 点 + 走廊线 `map@1` 产物，300px 右侧栏暗/亮双模式下点击 `Fit data`，北端 `North Station` 顶边距 `+18px`（0px 裁切）、南端 `South Depot` 底边距 `+36px`（0px 裁切），暗色本地底图高对比白色图钉与路线清晰可辨。
- **`BG-02`（`06-bg02-after-undo1.png`、`07-bg02-after-undo2.png`）**：先在 `#chatTextarea` 键入并清空 `/review ` 建立原生撤销栈，在 `data.csv` 将单元格 `22` 改为 `99` 并回车提交，随后连续执行 `Ctrl+Z` → `Ctrl+Y` → `Ctrl+Z`：每次重投影后焦点均稳定保持在单元格 `TD (record=1, col=2)`，表格值按 `99 → 22 → 99 → 22` 准确往返，且 `#chatTextarea` 全程保持空串（零草稿串改）。
- **`BG-03`（`03-bg03-zip-focus.png`、`04-bg03-csv-focus.png`）**：通过 `Ctrl+Shift+E` 聚焦文件树回车打开 `archive.zip` 后焦点准确落至 `SUMMARY.oc-disclosure__trigger`（`View ZIP members: archive.zip`）；打开 `data.csv` 后焦点准确落至表格容器 `DIV.msg-artifact-table__scroll[role="region"]`（不再滞留 `BODY`）。
- **`BG-04` + `BG-05`（`01-bg04-bg05-slash-zh-dark.png`、`02-bg04-bg05-slash-en-dark.png`、`11-bg04-compact-enter-run.png`）**：暗色模式下键入 `/review`，中文提示 `↑↓ 选择 · 回车确认 · Esc 关闭`、英文提示 `↑↓ navigate · Enter select · Esc close`，高亮项描述 / `$ARGUMENTS` / 徽章均为 `rgb(244, 244, 245)`，实测对比度 **`14.94:1`**（原 `3.75:1`）；对话内键入无参精确命令 `/compact` 后提示准确切回 `↑↓ navigate · Tab complete · Enter run · Esc close`。
- **`BG-06`（`05-bg06-cell-focus-ring.png`）**：键盘聚焦 `data.csv` 单元格 `22` 时 `:focus-visible` 呈现清晰高对比 `2px solid rgb(244, 244, 245)` 内嵌焦点环（`outline-offset: -2px`）。

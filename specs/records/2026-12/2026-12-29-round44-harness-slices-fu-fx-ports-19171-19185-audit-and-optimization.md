# OpenCorvus Harness 第四十四轮 Astra 实机深度审计与源码优化方案（Slices FU–FX · 端口 19171–19185）

## 1. Recall

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **验收指标与硬约束**：
  - 全程遵循 `AGENTS.md`：四路隔离只读实机审计（服务端端口 `19171–19174`，严格流式模拟大语言模型 LLM 端口 `19181–19184`，复验端口 `19175`/`19185`），严格流式（`nonStreamingCount = 0`），有头 Chromium（`headless: false`，`--force-device-scale-factor=1`）人工审图复核。
  - 严禁修改并行工作区脏文件（含 `en-US.json`/`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 等），严禁新增或运行 UI 自动化测试，严禁使用 `--no-verify`、rebase 或 force push。
- **四路实机审计汇总**：
  - **Slice `FU`**（`19171`/`19181`，RSI/Evolution、Memory/Search/Consolidation、Provider/Model Catalog）：246 次 HTTP、67 次 SQLite、`78/78` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FU-01`..`FU-05`：2 P1 + 3 P2）。
  - **Slice `FV`**（`19172`/`19182`，PTY/Terminal、MCP Connections、Browser/Desktop Runtime、File/Preview Routes）：376 次 HTTP、32 次 SQLite、`32/32` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FV-01`..`FV-05`：5 P2）。
  - **Slice `FW`**（`19173`/`19183`，Evolution/RSI Panel、Artifact Space & Interactive Artifacts / Right Workbench Dock）：100 张高分截图、17 种显示配置、`pageErrors = 0`、`10/10` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FW-01`..`FW-05`：2 High + 3 Medium）。
  - **Slice `FX`**（`19174`/`19184`，Terminal Panel、Git Review、Side Chat、Bottom Status Drawers）：123 张高分截图、`pageErrors = 0`、`10/10` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FX-01`..`FX-05`：5 Medium）。

## 2. 根因分诊与实施方案（16/20 本轮根治，4 项延期跟进）

### 2.1 Wave 210 — 后端根因修复（8 项 `[CLEAN]`）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `FU-02` | P1 | `packages/opencorvus/src/memory/global-user-memory.ts` | 删除最后一条偏好时，若整理器返回 `disposition: "unchanged"`，结算事务会沿用旧 Markdown 导致已删偏好继续注入后续会话；在结算事务强制执行零来源不变量（无存活/延迟/手动基线时提交空 Markdown 与 0 token）。 |
| `FU-03` | P2 | `packages/opencorvus/src/memory/search.ts` | 符号搜索摘要按 UTF-16 偏移直接减 80 切片会劈开代理对产生孤立 `\ude80`；改用 `util/utf8.ts` 的 `sliceUtf16` 边界安全切片。 |
| `FU-04` | P1 | `packages/opencorvus/src/config/model-reference-validation.ts` | Provider 键允许包含 `/` 导致 `zone/east` + `chat` 与 `zone` + `east/chat` 折叠为同一模型引用；在配置校验拒绝包含 `/` 的 Provider 键（保留模型名内斜杠）。 |
| `FU-05` | P2 | `packages/opencorvus/src/provider/models.ts` | 显式声明空白线缆模型 ID（`"id": ""`）通过配置与连通性测试却在对话派发时报 500；在模型声明 schema 要求显式 `id` 非空白（返回 400）。 |
| `FV-01` | P2 | `packages/opencorvus/src/pty/index.ts` | `Pty.Input` 仅校验长度而接受孤立 UTF-16 代理项导致写入子进程时损坏为 `U+FFFD`；改用 `wellFormedUnicodeString()` 在长度校验前拦截非法代理项。 |
| `FV-02` | P2 | `packages/opencorvus/src/mcp/pagination.ts` | MCP 分页以真值判断 `nextCursor`，遇合法空串游标 `""` 提前终止丢失工具；改为仅在 `undefined` 时停止并统一构造游标参数。 |
| `FV-03` | P2 | `packages/opencorvus/src/browser-use/worker-entry.operator.ts` | `keyboard.press` 传入未知键名配修饰键抛错时未释放已按下的 `Shift`；拆分为修饰键按下 + `finally` 逆序释放。 |
| `FV-05` | P2 | `packages/opencorvus/src/file/paths.ts` | 相对路径以 `startsWith("..")` 判定父目录穿越，导致 Windows 下载与 `file/stat` 丢失 `..Draft.CSV` 的规范磁盘大小写；改用 `Filesystem.contains`。 |

- **延期专项跟进（2 项）**：`FU-01`（RSI `completed-reply.ts`/`eval-bank.ts` 验收归属多模块重构）与 `FV-04`（Sharp 0.35.6 缺失 BMP 解码器需新增受限 BMP 解码器）。

### 2.2 Wave 211 — 桌面界面根因修复（8 项 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `FW-01` | High | `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` | 420px 窄停靠栏 150% 缩放打开 Find 时 PDF 工具栏与查找栏占满高度导致 Fit page 塌缩为 1×1（0%）；为 `.pdf-preview__stage` 预留最小可读高度并允许工具栏紧凑滚卷。 |
| `FW-03` | Medium | `packages/overlay/src/styles/surfaces/artifact-space.css` | 矮视口下窄容器换行规则将三个筛选下拉最小宽度清零，打开 Evolution 时折叠为空椭圆；保留矮工具栏单行横向滚动并维持三个下拉的缩放最小宽度。 |
| `FW-04` | Medium | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx` | 时间轴刻度裁切检测仅传入面板边界未与标签自身裁剪框求交，导致左右两端残留半截 `第49周`；先与标签自身包围框求交再执行修剪。 |
| `FW-05` | Medium | `packages/overlay/src/components/settings/rsi-genome/asset-editor-controller.ts`, `AssetEditor.tsx` | 过滤隐藏当前打开的基因组资产后关闭抽屉导致焦点掉落 `BODY`；原行不可见时回焦到同面板的资产搜索框。 |
| `FX-01` | Medium | `packages/overlay/src/styles/surfaces/diff.css` | 差异导航计数从 `2 changes` 变为 `1 / 2` 收缩宽度导致工具栏换行、Next change 按钮移位；为 `.diff-text-comparison__count` 预留稳定最小宽度防止重排。 |
| `FX-03` | Medium | `packages/overlay/src/styles/surfaces/composer.01-input.css` | 固定斜杠菜单 `min-width: min(100%, calc(300px * var(--ui-scale)))` 覆盖 Side Chat 视口钳制宽度导致右侧溢出；为固定斜杠菜单设置 `min-inline-size: 0`。 |
| `FX-04` | Medium | `packages/overlay/src/app/dock.ts` | Review 仍开启时按 Escape 关闭 Side Chat 未调用 `restoreRightDockFocus` 导致焦点掉落 `BODY`；在移除标签前记录焦点来源并在停靠栏存活时恢复焦点至存活标签。 |
| `FX-05` | Medium | `packages/overlay/src/components/ProviderDiscoveryBanner.tsx` | 本地认证与模型抽屉中不同地区服务商按钮无障碍名称完全重复；为行标题与按钮文本分配唯一 ID 并用 `aria-labelledby` 关联，零改动可见文案。 |

- **延期专项跟进（2 项）**：`FW-02`（Word 吸顶查找栏与文档滚动交集计算）与 `FX-02`（矮分屏终端将回底按钮移入面板标题栏）。

## 3. 验证与交付计划

1. 后端正向契约测试：`packages/opencorvus/test/round44-backend-astra-remediation.test.ts` + `bun run check:module-topology -- --working-tree` + `packages/opencorvus` `typecheck`。
2. 前端门禁：`packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens`。
3. 隔离实机复验（端口 `19175` / `19185`，有头 Chromium + 严格流式模拟 LLM）：验证核心后端契约与 UI 视觉截图人工复核。
4. 精确路径提交（Wave 210 后端、Wave 211 Overlay UI、Round 44 方案与精确单行索引），经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

### 已落地提交

- **Wave 210 后端根因修复与正向契约测试**（`7eb40b208`）：修复 8 项 `[CLEAN]` 后端根因（`FU-02`、`FU-03`、`FU-04`、`FU-05`、`FV-01`、`FV-02`、`FV-03`、`FV-05`），新增正向契约测试 `packages/opencorvus/test/round44-backend-astra-remediation.test.ts`（`4/4` 通过）。
- **Wave 211 桌面界面根因修复**（`29cfec60e`）：修复 8 项 `[CLEAN]` 界面根因（`FW-01`、`FW-03`、`FW-04`、`FW-05`、`FX-01`、`FX-03`、`FX-04`、`FX-05`），零改动 `en-US.json`/`zh-CN.json`。

### 延期专项跟进项（未在本轮修改）

- `FU-01`（RSI 验收归属多模块重构）、`FV-04`（Sharp 0.35.6 BMP 解码器）、`FW-02`（Word 吸顶查找栏滚动交集计算）、`FX-02`（矮分屏终端回底按钮移入面板标题栏）：保留原状，留待后续专项轮次治理。

### 门禁与实机复验结果

- `bun run check:module-topology -- --working-tree`：通过（`2174 modules, 13199 static edges, static cycles 0; server cycles including literal imports 0`）。
- `packages/opencorvus`：`typecheck` 通过（`0` 错误）；`round44-backend-astra-remediation.test.ts` `4 pass / 0 fail`。
- `packages/overlay`：`typecheck`、`check:i18n`（`6110 top-level keys`）、`build`、`check:renderer-surface`、`check:css-tokens`（`16027 references, 297 global tokens` 无环）全部通过。
- 隔离实机复验（端口 `19175` / `19185`，有头 Chromium + 严格流式模拟 LLM）：`FU-04` 返回 `400`、`FU-05` 返回 `400`、`FV-01` 返回 `400`，`pageErrors: []`，`nonStreamingCount: 0`，已人工视觉核验 `verify-r44-space-evo.png`（Space 筛选下拉在打开 Evolution 时完整可读）。

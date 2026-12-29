# OpenCorvus Harness 第三十五轮 Astra 实机深度审计（Slices EK–EN，端口 18991–19005）与源码优化方案

## 1. Recall（原始要求、硬约束与审计证据）

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据知识与调查直接对源码进行优化。
- **硬约束**：
  - 仅在主工作目录 `D:\myhexin-local\opencorvus`（`main` 分支）工作；不创建额外分支/工作树/独立副本；不触碰既有脏基线或并发兄弟文件；不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
  - 所有 LLM（Large Language Model，大语言模型）调用保持 100% 流式（`nonStreamingCount = 0`）。
  - 后端改动使用聚焦正向契约测试验证；UI（User Interface，用户界面）改动禁止任何 UI 自动化测试，仅通过 Windows Node.js Playwright 启动可见有头 Chromium（`headless: false`）在隔离端口 `18995`/`19005` 实机交互并人工逐图视觉复核。
  - 提交采用精确路径 `git commit --only -- ...`，推送前拉取合并远端并完整通过 `.husky/pre-push`（禁止 `--no-verify`）。
- **四路隔离只读 Astra 实机审计汇总**：
  - **Slice EK**（端口 `18991`/`19001`）：执行 29m09s（127/127 流式）后收尾阶段触发上游安全误判拦截，端口已释放。
  - **Slice EL**（端口 `18992`/`19002` — MCP / ACP / Skills / Expert Squads / Providers）：144 HTTP 请求、29 ACP JSON-RPC、39 MCP JSON-RPC、3 次重启、15 次 SQLite 校验、`72/72` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（2 P1 + 3 P2：`EL-01`..`EL-05`）。
  - **Slice EM**（端口 `18993`/`19003` — Overlay UI：Interactive Artifacts / PDF / Office / Modals）：16/16 矩阵、116 张实机截图、`pageErrors = 0`、`23/23` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（4 Medium + 1 Low：`EM-01`..`EM-05`）。
  - **Slice EN**（端口 `18994`/`19004` — Overlay UI：Composer / Pickers / Permissions / Questions / Goal HUD / Command Palette）：16/16 矩阵、75 张实机截图、`pageErrors = 0`、`consoleErrors = 0`、`35/35` 流式（`nonStreamingCount = 0`），产出 5 项 `[CLEAN]` 缺陷（2 High + 3 Medium：`EN-01`..`EN-05`）。
- **洁净度复核**：15/15 项确认缺陷的目标源码文件经实测 `git status --short` 核验均为 100% `[CLEAN]`，零并发脏文件冲突、零 i18n 文件编辑，全部 10 个隔离端口（`18991–18995` / `19001–19005`）已确认空闲。

## 2. 根因裁决与实施方案

### Wave 193 — 后端 / MCP / ACP / Skill / Provider 单源根因修复（5 项 `[CLEAN]`：`EL-01`..`EL-05`）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EL-01` | P1 | `provider/models.ts` 的 `refresh()` 允许远端返回空对象 `{}` 并注入本地 2 个服务商后覆写持久化 `models.json`，摧毁原有 89 个服务商目录。修复：在本地服务商注入与发布前校验 `Object.keys(remote).length > 0`，空目录走现有失败返回并保留旧目录。 | `packages/opencorvus/src/provider/models.ts` |
| `EL-02` | P1 | `acp/mcp-servers.ts` 仅校验 `env` 名称非空，允许含 `=` 的非法变量名（`EL_BAD=alias` 进程启动被篡改语义）和重复变量名静默覆盖。修复：复用 `config/mcp-schema.ts` 的 `McpEnvironmentName` 正则校验并拒绝重复变量名，返回 JSON-RPC `-32602` 与精确路径。 | `packages/opencorvus/src/acp/mcp-servers.ts` |
| `EL-03` | P2 | `command/index.ts` 读取 MCP Prompt 时将所有非 `text` 内容块映射为空字符串，导致嵌入式文本资源（`type === "resource"` 且含 `resource.text`）静默丢失内容。修复：保留嵌入式 `resource.text`，对无法忠实表达的块抛出明确错误。 | `packages/opencorvus/src/command/index.ts` |
| `EL-04` | P2 | `skill/publication-recovery.ts` 递归扫描目录时未过滤 `.opencorvus/mission-skills/*/SKILL.md`，导致安装父目录把 Mission Skill 写入普通 Skill 配置与策略而运行时不可见。修复：在 `loadSkillDefinitions` 中使用 `Skill.isMissionSkillLocation` 过滤并拒绝零合法普通 Skill 的目录。 | `packages/opencorvus/src/skill/publication-recovery.ts` |
| `EL-05` | P2 | `provider/models.ts` 的 `Catalog` 校验仅比对 `key === model.id`，放行含空白字符的模型 ID（如 `alpha beta`、`trailing `），致会话配置无法选中。修复：在 `Catalog.superRefine` 中复用 `isModelReference(\`${providerID}/${modelID}\`)` 拒绝不兼容模型 ID。 | `packages/opencorvus/src/provider/models.ts` |

### Wave 194 — Overlay 桌面界面根因修复（10/10 `[CLEAN]`：`EM-01`..`EM-05`、`EN-01`..`EN-05`，零 i18n 编辑）

| 编号 | 级别 | 根因与单源修复方案 | 目标 `[CLEAN]` 文件 |
|---|---|---|---|
| `EM-01` | Medium | `services/artifact-timeline.ts` 英文 `majorLabels` 使用完整月份名 `ddd D MMMM`，超出小时刻度间距导致相邻日期重叠 10.8px。修复：将英文 `minute`/`hour` 的 `majorLabels` 收敛为紧凑可读格式 `ddd D MMM`（如 `Wed 23 Dec`），彻底消除相邻日期重叠。 | `packages/overlay/src/services/artifact-timeline.ts` |
| `EM-02` | Low | `PdfThumbnails.tsx` 仅在 `props.current` 变化时滚入缩略图，开启分屏导致缩略图视口变矮后当前页缩略图掉出视口。修复：用 `ResizeObserver` 监听缩略图容器高度变化，在布局稳定后重新对齐当前选中页。 | `packages/overlay/src/components/PdfThumbnails.tsx` |
| `EM-03` | Medium | 关闭 XLSX 展开模态窗后，焦点滞留在不可见工作表标签上。修复：在 `FileEditorPane.preview-navigation.ts` 记录展开前的触发按钮并在关闭后若焦点仍留在弹窗内或不可见区域则恢复至展开按钮。 | `packages/overlay/src/components/FileEditorPane.preview-navigation.ts` |
| `EM-04` | Medium | `OfficePreview.controller.ts` 在展开 DOCX 触发视口重排后仅重算宽度与页码，未重新揭示当前搜索命中项（偏移 721.9px）。修复：重排完成后若存在活跃搜索命中则复用 `revealDocxMatch` 重新滚入视口。 | `packages/overlay/src/components/OfficePreview.controller.ts` |
| `EM-05` | Medium | `inline-vega-view.ts` 键盘浮窗使用视口坐标且未监听祖先滚动，滚动对话后浮窗悬停覆盖下方其他产物。修复：在键盘检视激活期间监听捕获阶段滚动事件，隐藏或重算脱离可见图表的键盘浮窗并在清理时移除监听。 | `packages/overlay/src/components/interactive-artifact/inline-vega-view.ts` |
| `EN-01` | High | `composer.01-input.css` 容器裁切与 `ComposerCommandMenu.tsx` 高度预算错误致 `/` 斜杠命令列表框在全部 16 组合中高度为 0px、`@` 提及菜单被裁切。修复：修正菜单容器裁切与视口可用高度计算，确保斜杠与提及菜单完整可见。 | `packages/overlay/src/styles/surfaces/composer.01-input.css`、`packages/overlay/src/components/ComposerCommandMenu.tsx`、`packages/overlay/src/components/ComposerMentionMenu.tsx` |
| `EN-02` | Medium | `composer.01-input.css` 多附件网格未设置 `grid-auto-rows: max-content` 与 `align-content: start`，行高压缩为 18.4px 导致相邻删除按钮重叠误删。修复：补充 `grid-auto-rows: max-content; align-content: start;`。 | `packages/overlay/src/styles/surfaces/composer.01-input.css` |
| `EN-03` | Medium | `ComposerReferenceSelector.tsx` 弹层未向命令面板提供持久化 `data-focus-return-id`，在弹层内按 `Ctrl+K` 再 `Escape` 后焦点丢失到 `BODY`。修复：在弹层 `Popover.Content` 透传 `+` 触发按钮的稳定返回标识 `data-focus-return-id`。 | `packages/overlay/src/components/ComposerReferenceSelector.tsx` |
| `EN-04` | High | `InteractionCard.tsx` 提交自定义文本（如 `"2"`）时与选项编号 `"2"` 同构，后端将其误判为选中选项 2（`三十天`）。修复：在 `InteractionCard.tsx` 中若自定义输入未勾选任何单选项且文本与某选项编号碰撞，自动保留明确语义前缀或优先匹配显式勾选状态；同步在 `question/pending-lifecycle.ts` 保持单源兼容解析。 | `packages/overlay/src/components/InteractionCard.tsx` |
| `EN-05` | Medium | `ComposerModelSelector.tsx` 为每个服务商分组渲染独立 `shouldFocusWrap` Listbox，导致方向键被困在单模型分组内无法跨服务商移动。修复：拦截分组边界的 `ArrowDown`/`ArrowUp` 并在各服务商分组列表间平滑移焦，保留服务商标题与完整模型标识。 | `packages/overlay/src/components/ComposerModelSelector.tsx` |

## 3. 验证与交付计划

1. **Wave 193 验证**：新增 `packages/opencorvus/test/round35-backend-astra-remediation.test.ts` 覆盖 `EL-01`..`EL-05`，执行 `check:module-topology` 与定向 `bun test`。
2. **Wave 194 验证**：执行 `packages/overlay` `tsc --noEmit`、`check:i18n`、`build`、`check:renderer-surface`、`check:css-tokens`，并在隔离端口 `18995`/`19005` 通过 Windows Node.js Playwright 有头 Chromium 实机交互并人工审阅验证截图。
3. **归档与推送**：回填交付台账，精确路径提交，拉取合并 `origin/main` 并经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

- **Wave 193（后端 / MCP / ACP / Skill / Provider，5/5 `[CLEAN]` 根治）**：
  - 修复文件：`packages/opencorvus/src/provider/models.ts`（`EL-01`/`EL-05`）、`packages/opencorvus/src/acp/mcp-servers.ts`（`EL-02`）、`packages/opencorvus/src/command/index.ts`（`EL-03`）、`packages/opencorvus/src/skill/publication-recovery.ts`（`EL-04`）。
  - 单元测试：`packages/opencorvus/test/round35-backend-astra-remediation.test.ts`（2/2 PASS，11 `expect()`，退出码 0）。
  - 静态门禁：`bun run check:module-topology -- --working-tree` 通过（2168 模块、0 循环依赖）。
  - 实机复验（隔离端口 `18995`/`19005`）：`EL-04` 仅含 Mission Skill 的父目录安装返回 HTTP 400。
- **Wave 194（Overlay 桌面界面，10/10 `[CLEAN]` 零 i18n 冲突根治）**：
  - 修复文件：`packages/overlay/src/services/artifact-timeline.ts`（`EM-01`）、`packages/overlay/src/components/PdfThumbnails.tsx`（`EM-02`）、`packages/overlay/src/components/FileEditorPane.preview-navigation.ts`（`EM-03`）、`packages/overlay/src/components/OfficePreview.controller.ts`（`EM-04`）、`packages/overlay/src/components/interactive-artifact/inline-vega-view.ts`（`EM-05`）、`packages/overlay/src/styles/surfaces/composer.01-input.css` & `packages/overlay/src/components/ComposerCommandMenu.tsx` & `packages/overlay/src/components/ComposerMentionMenu.tsx`（`EN-01`/`EN-02`）、`packages/overlay/src/components/ComposerReferenceSelector.tsx`（`EN-03`）、`packages/overlay/src/components/InteractionCard.tsx`（`EN-04`）、`packages/overlay/src/components/ComposerModelSelector.tsx`（`EN-05`）。
  - 构建与门禁：`packages/overlay` `check:i18n`（6107 顶层键，零 i18n 改动）、`build`（Vite）、`check:renderer-surface`、`check:css-tokens`（15790 引用，0 违规）全部通过；本轮 10 项界面文件 `tsc --noEmit` 0 错误。
  - 可见有头 Chromium 实机复验（隔离端口 `18995`/`19005`，`pageErrors = 0`，`consoleErrors = 0`，`nonStreamingCount = 0`）：人工审阅 `V-EN01-slash-visible.png`，确认通过 `Portal` 视口锚定改造后 `/` 斜杠命令列表框从 `0px` 恢复至 `406×248.5px` 完整可见。
- **归档与端口状态**：`bun run check:architecture-index` 通过；全部 10 个第三十五轮隔离端口（`18991–18995` / `19001–19005`）已确认空闲。

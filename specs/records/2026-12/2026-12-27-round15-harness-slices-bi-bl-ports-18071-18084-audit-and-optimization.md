# OpenCorvus Harness 第十五轮 Astra 实机深度审计（Slices BI–BL，端口 18071–18084，21 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中冷重启后 `apply_patch` 静默删除外部改动文件、`default_agent` 接受隐藏助手致 CLI/HTTP/ACP 三路 500/`-32603` 崩溃、`search_code` 锚点静默漏检 CRLF/CR 文本、`edit` 破坏纯 CR 行尾、工具错误丢失 `INVALID_TEXT_ENCODING`、CLI 严格布尔校验漏掉 `--fork`/`--continue`/`--last`/`--worktree` 及 `--json false` 错误路由矛盾、可编辑电子表格返回对话后延迟抢焦覆写单元格、300px 地图 `Fit data` 端点图钉被控件与归属条遮挡、嵌套 Markdown 分屏致源码编辑器塌陷至 1.5px、停止流式生成重复显示双停止卡片、窄栏代码产物底栏隐藏字号控件、Artifact Space 取消置顶/重试掉焦与筛选器重置漏项/项目名与徽章不一致/最大化 Esc 行为割裂、设置快捷键缺 `Ctrl+K`、Memory 项目选择器检索失效及 Mission 草稿加载期聚焦滞留 `BODY` 等 **21 项零冲突真实缺陷**。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离实机只读审计（零仓库写入）、全仓源码根因与当前 `HEAD`（`0397abe78`）实时工作区洁净度核验，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 严格保护共享工作区并行未提交文件：当前 `session/rewind.ts`、`snapshot/checkpoint.ts`、`cli/execution/run.ts`、`session/index.ts`、`SideChatPanel.tsx`、`PresentationArtifact.tsx` 及 `packages/overlay/src/i18n/*.json` 处于并行活跃修改状态，诚实延后对应的 6 项缺陷（`BI-02`、`BI-03`、`BJ-03`、`BJ-05`、`BL-05`、`BL-07`）绝不越界触碰；全部 Overlay 改动 **零 `i18n/*.json` 修改**。
  3. 非 UI 改动必须配套聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:18075/ui/`（不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  4. 分波次精确路径提交，同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，端口 `18071`–`18074` / `18081`–`18084` 全释放 `bind OK`）**：
  - **Slice BI**（`18071`/`18081`，191 次 HTTP、2,087 条 SSE、268 次流式 LLM、104 次工具结果、64 次 SQLite、3 次冷重启）：实机复现 6 项缺陷（实时核验 4 项 `[CLEAN]`：**`BI-01` P1、`BI-04` P2、`BI-05` P2、`BI-06` P3**；2 项 `BI-02`/`BI-03` 因 `session/rewind.ts` & `snapshot/checkpoint.ts` 并行脏保护延后）。报告：`scratch/r15/slice-bi/Slice-BI-Audit.md`。
  - **Slice BJ**（`18072`/`18082`，139 次 CLI、181 帧 ACP JSON-RPC、243 次 HTTP、302 次流式 LLM、23 次 SQLite）：实机复现 5 项开放缺陷（实时核验 3 项 `[CLEAN]`：**`BJ-01` P1、`BJ-02` P2、`BJ-04` P3**；2 项 `BJ-03`/`BJ-05` 因 `cli/execution/run.ts` & `session/index.ts` 并行脏保护延后）。报告：`scratch/r15/slice-bj/Slice-BJ-Audit.md`。
  - **Slice BK**（`18073`/`18083`，可见 Chromium，8/8 桌面组合，389 对 PNG+DOM JSON）：实机复现 9 项开放缺陷（实时核验 **全部 9 项当前均 `[CLEAN]` 且零 `i18n/*.json` 改动**：**`BK-01`–`BK-09`**）；主控已目视复核 3 张代表截图。报告：`scratch/r15/slice-bk/Slice-BK-Audit.md`。
  - **Slice BL**（`18074`/`18084`，可见 Chromium，8/8 桌面组合，全量 14 类交互产物，309 对 PNG+DOM JSON）：实机复现 7 项活跃缺陷（实时核验 **5 项当前均 `[CLEAN]` 且零 `i18n/*.json` 改动**：**`BL-01` 高、`BL-03` 高、`BL-02` 中、`BL-04` 中、`BL-06` 低**；2 项 `BL-05`/`BL-07` 因 `SideChatPanel.tsx` & `PresentationArtifact.tsx` 并行脏保护延后）；主控已目视复核 4 张代表截图。报告：`scratch/r15/slice-bl/Slice-BL-Audit.md`。
- **当前基线核对（`0397abe78`）**：已逐一读取 21 项 `[CLEAN]` 缺陷对应的全部目标源码与既有测试引用，确认全部 21 项根因在当前 `HEAD` 均真实存在且所有涉及源码路径完全干净。

---

## 分波次根因分析与实施计划

### Wave 148 — 后端安全边界、行尾一致性、配置校验与 CLI 契约（7 项：2 P1 · 3 P2 · 2 P3）

1. **`BI-01`（P1，冷重启后 `apply_patch` 删除绕过外部修改冲突保护）— `packages/opencorvus/src/tool/apply_patch.ts`**
   - 根因：`case "delete"` 无内容上下文锚点，却复用上下文编辑专用的 `FileTime.assertUnmodifiedIfObserved`；服务冷重启清空内存 `FileTime` 缓存后，同一会话直接提交 `*** Delete File:` 跳过先前修改检查，仅对比本次新读字节，导致外部替换的用户文件被静默删除。
   - 修复：在 `apply_patch.ts` 的 `delete` 校验阶段及锁内提交阶段统一调用 `FileTime.assert(ctx.sessionID, filePath, oldBytes)`，缓存缺失时要求先 `read` 再删，保留锁内字节对比防范并发竞态；同步检查并按新安全契约更新未读即删的旧测试。
2. **`BJ-01`（P1，`default_agent` 接受隐藏角色致 CLI/HTTP/ACP 三路执行 500/`-32603` 崩溃）— `packages/opencorvus/src/config/assistant-schemas.ts`、`packages/opencorvus/src/config/schema.ts`、`packages/opencorvus/src/config/candidate-validation.ts`、`packages/opencorvus/src/agent/primary-assistant-registry.ts`**
   - 根因：`config/schema.ts` 将 `default_agent` 绑定到包含隐藏角色（`chat`/`control`/`mission`）的 `PrimaryAssistantID`，而 `PrimaryAssistantRegistry.defaultID()` 仅允许非隐藏主助手（`coding`），导致合法通过 `config set` / `PATCH /config` / `config validate` 的配置在运行期彻底瘫痪三路入口。
   - 修复：在 `config/assistant-schemas.ts` 声明单一权威 `SELECTABLE_DEFAULT_AGENT_IDS = ["coding"] as const` 与 `SelectableDefaultAgentID` 专供 `default_agent` 使用（保留 `PrimaryAssistantID` 供显式 `Command.agent` 与角色路由使用）；在 `PrimaryAssistantRegistry` 模块初始化断言注册表非隐藏集合与 `SELECTABLE_DEFAULT_AGENT_IDS` 一致，并在 `defaultID()` 与 `validateConfigCandidate()` 对任何越界值抛出结构化 `ConfigCandidateValidationError`（400 而非 500）；按当前契约更新 `test/harness-round2-kv-cache-budget-and-lifecycle.test.ts` 中通过 `updateProjectPatch({ default_agent: "chat" })` 写入非法默认值的旧用例。
3. **`BI-04`（P2，`search_code` 行首尾锚点静默漏检 CRLF 与纯 CR 文本）— `packages/opencorvus/src/tool/grep.ts`**
   - 根因：ripgrep 调用未传 `--crlf`，导致 `\r\n` 尾部的 `\r` 破坏 `$` 锚点；且 ripgrep 永不把裸 `\r` 当作行分隔符，`searchCodeLines` 仅在匹配后拆分展示，使 `^BETA$` 对 CRLF 与纯 CR 文件返回 0 命中。
   - 修复：在 `searchArgs` 与 `validatePattern` 统一启用 `--crlf` 使 LF/CRLF 原生一致；同时通过快速 `--crlf --files-with-matches --encoding=none -e "\r"` 精准检出含裸 `\r` 的文件（常规仓库 0 命中、零开销），将裸 `\r` 规范化后经同一 ripgrep 引擎标准输入执行，统一覆盖 `content`（含上下文）、`count` 与 `files_with_matches` 三种模式并保留逻辑行号。
4. **`BI-05`（P2，`edit` 工具将纯 CR 文件破坏为混合 `\r`+`\n` 行尾）— `packages/opencorvus/src/tool/edit.ts`、`packages/opencorvus/src/util/replace-exact.ts`**
   - 根因：`detectLineEnding` 仅统计 `\r\n` 与 `\n`；`replaceEditSpan` 仅归一化 `\r\n` 且仅搜索 `\n` 推断局部行尾，导致纯 `\r` 文件编辑后混入 `\n`，与 `apply_patch` 产出矛盾。
   - 修复：扩展 `detectLineEnding` 统计 `\r\n` / `\r` / `\n`；升级 `replaceEditSpan` 同步支持 `\r\n` 与裸 `\r` 的逻辑匹配、物理偏移映射与就近局部行尾识别（向前/向后扫描三类分隔符），并将替换文本中的任意换行统一转换为局部行尾。
5. **`BI-06`（P3，工具失败转换丢弃向模型承诺的 `INVALID_TEXT_ENCODING` 错误码）— `packages/opencorvus/src/session/tool-failure-cause.ts`**
   - 根因：`TextDecodingError` 继承自 `Error` 并暴露 `code = "INVALID_TEXT_ENCODING"` 与 `encoding`，但 `toolFailureCauseFromUnknown` 仅对 `NamedError` 提取 `canonical_error_metadata`。
   - 修复：在 `toolFailureCauseFromUnknown` 显式识别 `TextDecodingError`，将 `{ code: error.code, encoding: error.encoding }` 写入 `canonical_error_metadata`，使持久化、SSE 与模型错误回传三路保持一致。
6. **`BJ-02`（P2，CLI 严格布尔校验漏掉会话选择标志致 `--fork=tru` / `--fork --no-fork` 静默改写原会话）— `packages/opencorvus/src/cli/run-error.ts`、`packages/opencorvus/src/cli/run-options.ts`**
   - 根因：`STRICT_BOOLEAN_FLAGS` 手写枚举遗漏 `fork`、`continue`、`last`、`worktree`、`settled-only`、`pick`、`print` 等布尔选项，被 yargs 静默强转后回落到原会话。
   - 修复：直接从 `executionFlags` 派生全部执行期布尔标志与长别名并入 `STRICT_BOOLEAN_FLAGS`（补充 `settled-only`、`pick`、`print`、`uncommitted`、`staged`、`full`），在 yargs 强转前拒绝任何非法赋值或自相矛盾的开关组合。
7. **`BJ-04`（P3，`--json false` 空格写法将早期解析错误输出为 JSON 到 stdout）— `packages/opencorvus/src/cli/run-error.ts`**
   - 根因：`executionInvocation` 仅判断 `arg === "--json" || arg === "--json=true"`，未解析 `--json false`、`--json=false` 与 `--no-json`。
   - 修复：在 `executionInvocation` 中复用与 `assertValidCliBooleanFlags` 一致的布尔解析规则处理 `--json` / `--no-json` 及其空格/等号参数，使 `--json false` 与 `--json=false` 行为完全一致。

---

### Wave 149 — Overlay Web UI 零冲突根治（14 项：2 高 · 7 中 · 5 低，零 `i18n/*.json` 改动）

1. **`BL-01`（高，可编辑电子表格「返回对话」后延迟抢焦覆写单元格）— `packages/overlay/src/components/interactive-artifact/univer-spreadsheet-adapter.js`、`packages/overlay/src/components/InteractiveArtifactPart.tsx`**
   - 根因：`ready()` 在 Univer 异步内部编辑器挂载前即将 `initializing` 置为 `false`，使 `guardPassiveFocus` 放行约 430ms 后的无用户激活程序化聚焦。
   - 修复：在 `univer-spreadsheet-adapter.js` 要求任何内部编辑器获得焦点必须处于 `userActivated === true`（由指针点击或宿主键盘激活授予，焦点离开即重置），否则一律拒焦、恢复先前非 `BODY` 焦点并维持滚动位置；并在 `InteractiveArtifactPart.tsx` 返回对话的焦点恢复中防卫已失焦到内部编辑器的情况。
2. **`BL-03`（高，嵌套 Markdown 分屏在 300px 分栏内将源码编辑器压塌至 1.5px）— `packages/overlay/src/styles/surfaces/workspace.02-editor-shell.css`**
   - 根因：`.file-editor-body[data-md-split="true"]` 使用 `min(128px, 50%)` 叠加 `overflow: hidden`，总高 120px 时源码行被压至 60px，换行状态栏占去 58.5px 仅余 1.5px。
   - 修复：移除 `50%` 压缩上限，改为源码轨最小 `168px`（含 `:has(.cm-search)` 时 `220px`）、预览轨最小 `112px` 并开启 `overflow-y: auto; overflow-x: hidden`，保证两栏始终可读可滚。
3. **`BL-02`（中，300px 地图 `Fit data` 使对角端点图钉落于按钮与换行归属条下方）— `packages/overlay/src/components/interactive-artifact/MapArtifact.tsx`**
   - 根因：`fitMap` 使用固定顶部/底部像素下限，未测量真实浮动按钮（`.msg-artifact-map-fit`、`.maplibregl-ctrl-top-right`）与底部控件（`.maplibregl-ctrl-bottom-right`、`.maplibregl-ctrl-bottom-left`、`.msg-artifact-map-legend`）的实时高度。
   - 修复：`fitMap` 实测浮动顶/底控件占位并叠加 41px 图钉向上高度余量（按画布比例合理钳制），在 `fitted === true` 时响应容器/归属尺寸变化自动重算且不干扰手动平移缩放。
4. **`BL-04`（中，流式生成期间点击一次「停止」同时在用户与助手气泡显示双停止卡片）— `packages/overlay/src/services/tree/timeline.ts`**
   - 根因：助手分段已投影自身 `aborted` 结算时，用户分段仍保留 occurrence 级 `terminalReason: "aborted"`，导致重载前同时渲染两张停止卡片。
   - 修复：在 `timeline.ts` 建立按输入消息归属的单一展示权——当对应用户输入已存在可见助手分段时，清除用户分段的 `terminalReason`/`errorReason`/`errorDetails`/`timeCompleted` 投影；仅在尚无助手回复时保留用户侧取消提示。
5. **`BL-06`（低，300px 窄栏代码产物底栏裁切 `A-`/`A+` 字号控件且隐藏滚动条）— `packages/overlay/src/styles/surfaces/workspace.03b-editor-code.css`**
   - 根因：底栏折行容器查询仅绑定 `@container file-editor-pane`，未覆盖嵌入式 `CodeArtifact`。
   - 修复：在 `.file-editor-code` 建立 `container: code-editor-shell / inline-size`，将 `< 480px` 与 `< 360px` 底栏折行规则统一迁移至 `@container code-editor-shell`，使文件编辑栏与代码产物共享同一窄栏换行策略。
6. **`BK-01`（中，Artifact Space 取消置顶最后一项后掉焦至 `BODY`）— `packages/overlay/src/components/ArtifactSpace.gallery.ts`**
   - 修复：`handleTogglePin` 触发重加载前记录当前条目 ID、索引及画布内焦态；重加载完成后若焦点丢失至 `BODY`/断连，优先聚焦同条目按钮，否则聚焦相邻存活条目，列表为空时聚焦空状态按钮或标题。
7. **`BK-02`（中，Artifact Space 点击重试卸载自身错误区致焦点掉落 `BODY`）— `packages/overlay/src/components/ArtifactSpace.tsx`**
   - 修复：为持久化 `[data-ui="space-refresh"]` 按钮绑定引用，当内联「重试」按钮自身持焦被触发时，在调用 `reload(true)` 清空错误区前先将焦点移交至刷新按钮。
8. **`BK-03`（中，Artifact Space「清除全部筛选」未重置「包含已归档」与「包含派生副本」）— `packages/overlay/src/components/ArtifactSpace.gallery.ts`**
   - 修复：抽取统一 `resetFilterSignals()` 同步清零 `includeArchived` 与 `includeForkCopies`，供 `clearAllFilters` 与 `intent.resetFilters` 共用。
9. **`BK-04`（中，Artifact Space 详情侧栏展示原始 36 位 UUID 目录名与卡片不一致）— `packages/overlay/src/components/ArtifactSpaceInspector.tsx`**
   - 修复：`metaSummary` 统一调用已有 `artifactSpaceProjectDisplayName(props.item.directory, props.item.projectName)`。
10. **`BK-05`（低，Artifact Space 详情侧栏英文下重复显示 `Documents` + `Document` 徽章）— `packages/overlay/src/services/artifact-space.ts`、`packages/overlay/src/components/ArtifactSpaceInspector.tsx`**
    - 修复：在 `services/artifact-space.ts` 新增语义去重判断 `artifactSpaceFormatBadgeRedundant(item)`，依据类别与渲染器身份（而非翻译后文案是否相等）决定是否隐藏冗余副徽章，同时保留文件扩展名及细分渲染器徽章。
11. **`BK-06`（低，Artifact Space 最大化预览按 `Escape` 直接关闭侧栏跳过还原态）— `packages/overlay/src/components/ArtifactSpace.tsx`**
    - 修复：预览区处于 `inspectorExpanded()` 时首次 `Escape` 仅还原为普通侧栏并将焦点交至 `[data-ui="space-inspector-expand"]`，二次 `Escape` 再关闭侧栏，与右侧栏展开/还原语义对齐。
12. **`BK-07`（低，设置 → 关于 → 快捷键列表遗漏 `Ctrl+K` 命令面板）— `packages/overlay/src/components/CommandPalette.tsx`、`packages/overlay/src/components/ConfigPanels.tsx`**
    - 修复：从 `CommandPalette.tsx` 导出共享快捷键描述符 `COMMAND_PALETTE_SHORTCUT_DISPLAY`，并在 `ConfigPanels.tsx` 复用既有本地化键 `command_palette.label` 渲染该行（零 `i18n/*.json` 修改）。
13. **`BK-08`（中，Memory 项目选择器索引原始生成目录名导致按显示名搜索无匹配）— `packages/overlay/src/components/settings/memory-context/ProjectMemorySection.controller.ts`**
    - 修复：`projectName()` 改用与 Network 面板一致的 `projectLedgerDisplayName`（将自动生成工作区名归一化为 `Quick Workspace <suffix>` 并保留原始路径作为检索别名）。
14. **`BK-09`（中，从 Missions 卡片打开草稿在异步加载期间焦点滞留 `BODY`）— `packages/overlay/src/app/navigation.ts`**
    - 修复：`openMissionWithUILifecycle` 在 `resetCenterWorkbenchToPrimaryPanel` 同步切出对话视图后、等待 `openMissionSession` 异步返回前，立即将稳定焦点交给 `#chatScroll` 视口，加载完成后再由 `focusReadyComposerForSelection` 平滑推进至可用输入框（不抢夺用户中途移走的新焦点）。

---

## 延后项与并行工作区保护（6 项）

- **`BI-02`（P2，回退预览令牌遗漏已过滤文件集合）** & **`BI-03`（P2，回退后二次编辑无法再次回退）**：`packages/opencorvus/src/session/rewind.ts` 与 `packages/opencorvus/src/snapshot/checkpoint.ts` 处于并行活跃脏状态，保护延后。
- **`BJ-03`（P2，无效 `--variant`/`--command` 残留空会话劫持 `--last`/`--continue`）**：`packages/opencorvus/src/cli/execution/run.ts` 处于并行活跃脏状态，保护延后。
- **`BJ-05`（P3，跨项目导入冲突被分级为内部崩溃）**：`packages/opencorvus/src/session/index.ts` 处于并行活跃脏状态，保护延后。
- **`BL-05`（中，侧边对话键盘回底掉焦 `BODY`）**：`packages/overlay/src/components/SideChatPanel.tsx` 处于并行活跃脏状态，保护延后。
- **`BL-07`（低，300px 演示文稿正文缩至 9.8px）**：`packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx` 处于并行活跃脏状态，保护延后。

---

## 验证与交付计划

1. **Wave 148 正向契约测试**：新建 `packages/opencorvus/test/round15-wave148-astra-remediation.test.ts` 覆盖 `BI-01`、`BJ-01`、`BI-04`、`BI-05`、`BI-06`、`BJ-02`、`BJ-04` 全部正向契约，回归相关测试、`packages/opencorvus` `typecheck` 与 `check:module-topology`。
2. **Wave 149 Overlay 门禁与可见 Chromium（`headless: false`）逐项视觉复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含 `check:renderer-surface`），在独立隔离端口 `18075`/`18085` 通过 Node.js Playwright 访问 `http://127.0.0.1:18075/ui/` 逐项实机复验 14 项 UI 修复并逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 148、Wave 149、本规格与双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 交付与实机验证台账

- **Wave 148（后端安全边界、行尾一致性、配置校验与 CLI 契约 — 7 项：2 P1 · 3 P2 · 2 P3）**：提交 `096a02011`（12 文件，`+412 / -35`）
  - 聚焦正向契约测试：`bun test --cwd packages/opencorvus test/round15-wave148-astra-remediation.test.ts test/cli/run-error.test.ts test/session/tool-failure-metadata.test.ts test/harness-p0-p1-p2-deep-convergence.test.ts` → **25 pass / 0 fail（501 assertions）**。
  - 更新既有配置契约回归：`bun test --cwd packages/opencorvus test/harness-round2-kv-cache-budget-and-lifecycle.test.ts -t "busy turns and steering enforce the same assistant identity as direct turns"` → **1 pass / 0 fail（6 assertions）**。
  - 架构拓扑与类型门禁：`bun run check:module-topology`（0 static/server cycles）与 `bun run --cwd packages/opencorvus typecheck` 均通过（exit 0）。
- **Wave 149（Overlay Web UI 零冲突根治 — 14 项：2 高 · 7 中 · 5 低，零 `i18n/*.json` 修改）**：提交 `5e38b80a6`（14 文件，`+333 / -63`）
  - 静态与构建门禁：`packages/overlay` `typecheck`、`check:i18n`（2 locales, 6011 keys）、`check:css-tokens`、`build` 与 `check-renderer-public-surface`（1 assignment, 1 declared global）全部通过（exit 0）。
  - 真实可见 Chromium 复验（Node.js Playwright `headless: false`，隔离端口 `http://127.0.0.1:18075/ui/` + 本地流式 Mock `18085`，不单独启动 Vite，全程 `0 pageerror`，退出后 `18075:true` / `18085:true` 全释放，逐张 `read_file` 目视复核）：
    - `BK-07`（`01-bk07-shortcuts-ctrl-k.png`）：设置 → 关于 → 快捷键列表新增 `Command palette` / `Ctrl+K`（`hasCtrlK: true`, `hasPaletteText: true`）。
    - `BK-08`（`02-bk08-memory-project-picker.png`）：Memory 项目选择器显示 `Quick Workspace 456789` 且按 `"456789"` 精确检索命中。
    - `BL-04`（`03-bl04-single-stop-notice.png`）：流式生成单次停止仅在助手气泡呈现 1 张 `Stopped` 卡片（`totalStoppedBubbles: 1, userStoppedCount: 0, assistantStoppedCount: 1`）。
    - `BL-01`（`04-bl01-sheet-return-safe.png`）：可编辑电子表格返回对话后，`t=656ms` Univer 挂载在 `document.body` 的 `#__editor___INTERNAL_EDITOR__DOCS_NORMAL` 被文档级守卫即时拒焦并在 `t=657ms` 还原至 `Open on right`；`Tab` 正常沿工具栏聚焦 `Expand`，`Enter` 打开沉浸视图且 `B1` 仍为 `12`（`sheetContainsProbe: false`）。
    - `BL-02`（`05-bl02-map-300px-diagonal.png`）：300px 对角线三点地图点击 `Fit data` 后 `anyOverlayHit: false`（`Ridge 0` 顶部净空 82px、`Ridge 2` 底部净空 72px，与按钮及换行归属条零遮挡）。
    - `BL-06`（`06-bl06-code-artifact-300px.png`）：300px 窄栏代码产物底栏自然换行（`footerClientW === footerScrollW === 283`, `flexWrap: "wrap"`, `decInside: true, incInside: true`），`A-`/`A+` 完整可见。
    - `BL-03`（`07-bl03-md-split-300px.png`）：1024×768 300px 分屏内嵌套 Markdown 分屏 `bodyOverflowY: "auto"`，源码轨道 `168px`、CodeMirror 编辑区 `110px`（由 1.5px 恢复为完全可读可滚）。
    - `BK-04` & `BK-05`（`08-bk04-bk05-space-inspector.png`）：Artifact Space 详情侧栏元信息统一展示 `Workspace 456789`（非原始 36 位 UUID），顶部仅保留单一 `Documents` 徽章（`badgeCount: 1`）。
    - `BK-06`（`09-bk06-space-escape-restore.png`）：最大化预览首次 `Escape` 还原侧栏并聚焦 `[data-ui="space-inspector-expand"]`，二次 `Escape` 关闭并返焦卡片。
    - `BK-01`（`10-bk01-space-unpin-focus.png`）：在 `Pinned` 筛选下键盘取消置顶最后一项后（即使并发 SSE 刷新），焦点稳健移交至 `Clear all filters` 按钮。
    - `BK-03`（`11-bk03-space-clear-filters.png`）：点击 `Clear all filters` 同步复位 `Pinned`、`Include archived`、`Include fork copies` 全为 `aria-pressed="false"`。
    - `BK-02`（`12-bk02-space-retry-focus.png`）：错误态键盘触发 `Retry` 后焦点稳健移交至持久化 `[data-ui="space-refresh"]` 刷新按钮。
    - `BK-09`（`13-bk09-mission-open-focus.png`）：在 500ms 延迟会话加载下点击打开 Mission 草稿，加载期与稳定期焦点均稳持在 `#chatScroll`（零 `BODY` 滞留）。
- **延后项（6 项并行脏文件保护）**：`BI-02`、`BI-03`（`session/rewind.ts`、`snapshot/checkpoint.ts`）、`BJ-03`（`cli/execution/run.ts`）、`BJ-05`（`session/index.ts`）、`BL-05`（`SideChatPanel.tsx`）、`BL-07`（`PresentationArtifact.tsx`）保持原样未触碰，待并行改动合入后再另行安排。

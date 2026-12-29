# OpenCorvus Harness 第三十九轮隔离工作树 Astra 实机深度审计（Slices EQ–ET，端口 19411–19425）与源码根因优化方案

## 1. Recall

- **用户原始要求**：「继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化」
- **审计隔离边界**：
  - 独立临时工作树：`D:\myhexin-local\opencorvus-wt-r39-19411`（分支 `tmp/r39-19411-eq-et`，审计基线 `ad9c26846`，修复前快进对齐最新 `origin/main` `e44357080`）。
  - 审计端口：`19411–19414`（OpenCorvus 服务端） / `19421–19424`（严格流式 Mock LLM，拒绝任何非 `stream === true` 请求并返回 HTTP 400）；复验端口：`19415` / `19425`。
  - 全部运行态数据、测试项目、截图与报告隔离在 Scratch 目录 `C:\Users\hengu\.gemini\antigravity\brain\21ea7657-2a3f-4c7e-877b-dba97ff9ad9b\scratch\r39\`，四路 Astra 审计均以只读方式运行且退出码均为 `0`、仓库零改动、端口监听清零。
- **四路并行实机审计覆盖与统计**（全部严格流式 `nonStreamingCount = 0`）：
  - **Slice `EQ`（运行态生命周期 / Work Artifacts / 编排 / 恢复 / 快照，端口 `19411`/`19421`）**：718 次 HTTP（385 OpenCorvus + 333 Mock）、2,763 帧 SSE（Server-Sent Events，服务端推送事件）、333/333 严格流式、5 次冷重启（含强杀崩溃恢复）、22 次 SQLite 完整性与外键校验全通过、4 份 CLI（Command-Line Interface，命令行接口）快照导出导入，确认 **3 项缺陷**（`EQ-01`..`EQ-03`）。
  - **Slice `ER`（CLI / HTTP / SDK / ACP / MCP / PTY，端口 `19412`/`19422`）**：87 次 CLI、277 次直连 HTTP（401 次服务端请求）、26 次 JS SDK（Software Development Kit，软件开发工具包）、12 次 ACP（Agent Client Protocol，智能体客户端协议）、34 次 MCP（Model Context Protocol，模型上下文协议，含 stdio / Streamable HTTP / SSE）、1 PTY / 2 WS（WebSocket）、151/151 严格流式，确认 **4 项缺陷**（`ER-01`..`ER-04`，含 1 项 P1）。
  - **Slice `ES`（桌面 Overlay 36 组矩阵 + 19 设置页 + Evolution，端口 `19413`/`19423`）**：EN/ZH × Light/Dark × 100%/125%/150% × `1440×900` / `1280×720` / `1024×768` 共 36/36 矩阵、1,258 张高分辨率 PNG 截图、0 `pageErrors`、134/134 严格流式，确认 **7 项缺陷**（`ES-01`..`ES-07`）。
  - **Slice `ET`（右侧 Dock 工作台 / 编辑器 / Git Review / 终端 / 浏览器预览 / 侧栏对话 / Artifact Space 20 产物，端口 `19414`/`19424`）**：36/36 矩阵、1,404 独立视图、1,903 张高分辨率 PNG 截图、0 `pageErrors`、132/132 严格流式，确认 **11 项缺陷**（`ET-01`..`ET-11`）。
  - **合计**：750/750 严格流式请求（`nonStreamingCount = 0`），**25 项实机确认缺陷**，全部 `ES`/`ET` 关键缺陷截图均已高分辨率人工审图核验。
- **硬约束与并发隔离检查**：
  - 严格遵守仓库 `AGENTS.md`：单源事实、禁止兼容层/后备路径/影子状态/流程门、全部 LLM（Large Language Model，大语言模型）严格流式、仅编写正向契约测试（严禁纯负向断言和任何 UI 自动化测试）、UI（User Interface，用户界面）复验必须启动真实编译产物 `/ui` 与 Windows Node.js Playwright 可见有头 Chromium（`headless: false`）并人工高分辨率审图、绝不触碰主工作区 `D:\myhexin-local\opencorvus` 预存并行改动文件、绝不使用 `--no-verify` 或强制推送。
  - 主工作区并发脏文件警戒清单（基线核对时刻）：`packages/opencorvus/src/cli/registry.ts`、`packages/opencorvus/src/server/error-handler.ts`、`packages/opencorvus/src/server/openapi.ts`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/components/terminal/PaneToolbar.tsx` 等。本轮严格零接触上述所有脏文件。
- **已读核心资料与基线快进核对（`ad9c26846..e44357080`）**：
  - 上游 `30e608ab0` 已将 `ComposerCommandMenu` 与 `ComposerMentionMenu` 移至 `<Portal>`（覆盖 `ES-01` 主缺陷，残余死代码 `menuTopBoundary`/`mentionMenuTopBoundary` 及 `ComposerMentionMenu` 长草稿下移遮盖正文问题纳入 Wave 198 收口）；`30e608ab0`/`4f8ac1c4b` 已将 Markdown 分栏双列断点从 `400px` 提升至 `560px`（覆盖 `ET-07` 主触发点，保留实机可见 Chromium 复验）。
  - 其余 **21 项 `[CLEAN]` 缺陷**在最新 `origin/main`（`e44357080`）上全部 100% 复现且无主工作区脏文件冲突；`ET-08`（需在脏词典 `i18n/{en-US,zh-CN}.json` 新增无属性树提示键）与 `ER-04` 的 `cli/registry.ts` 半部（`--strict-command` 描述位于并行脏文件）显式顺延并留痕。

## 2. 横向根因分析与架构收敛

1. **未注册项目路由预置与提交后发布顺序缺陷（`ER-01`、`ER-02`、`ER-03` 横向共享根因）**：
   - `server/http-app.ts:243-259` 将 `Instance.ensureRegistered()` 推迟到路由处理函数返回之后执行，导致属于 `PROJECT_REGISTRATION_ROUTE_KEYS` 的 `PATCH /file/content`、`POST /skill/install`、`POST /skill/import-file` 在未注册目录首调时先完成磁盘或全局配置写入，随后触发持久总线的 `Bus.publishOwned` 或全局配置同行通知 `config/peers.ts` -> `project-memory-organizer.ts` -> `memory_file` 外键写入并抛出异常，造成“已落盘/已提交全局配置，却返回 HTTP 500 `UnknownError`”。
   - 更深层横向共性：
     1. `file/index.ts:77-89` 的 `notifyEdited` 在构造传入 `Promise.allSettled([...])` 的数组时同步调用 `Bus.publishOwned`，同步抛出异常会直接绕过 `Promise.allSettled`；
     2. `server/routes/file.ts` 对 `POST /file/item/copy`、`PATCH /file/item`、`DELETE /file/item`（现有资源修改，按 `project-route-context.ts` 不应注册新项目）未在落盘前校验项目已持久化注册，导致先改磁盘后 500；
     3. `config/global-write.ts:36-41` 的 `globalProjectDirectories()` 将未持久注册的活跃 `Instance` 纳入全局配置过渡列表，触发未注册项目写入 `memory_file` 的 SQLite 外键失败；
     4. `server/routes/skill.ts` 对调用全局配置写入器的 `POST /install`、`POST /remove`、`POST /policy` 未统一声明和映射 400 `ConfigCandidateValidationError` 与 409 `GlobalConfigCommittedReconcileError`（含 `committed: true`），造成运行时返回体与 OpenAPI/JS SDK 契约分叉。
   - **单源收敛方案**：
     - 文件路由由单一前置门控 `ensureFileMutationProjectReady` 按 `projectRouteAllowsRegistration` 分流：允许注册的路由（`PATCH /file/content`、`POST /file/item`、`POST /file/upload`）校验后先 `Instance.ensureRegistered()` 再写盘；现有资源变更路由（`POST /file/item/copy`、`PATCH /file/item`、`DELETE /file/item`）校验后先通过 `PersistedProjectContext.requireRegistered(Instance.directory)` 确认项目已注册（未注册即 404，绝不改盘）。
     - `file/index.ts` `notifyEdited` 使用 `Promise.resolve().then(() => Bus.publishOwned(...))` 统一承接同步与异步发布失败，保证已提交写盘结果真实返回。
     - `config/global-write.ts` `globalProjectDirectories()` 仅纳入 `Project.findByRegisteredDirectory(directory)` 已持久注册的项目目录；`server/routes/skill.ts` 在 `POST /install`、`POST /import-file` 校验后前置 `Instance.ensureRegistered()`，并通过 `server/error.ts` 单一辅助定义/映射全局配置变更错误（400 `ConfigCandidateValidationError` + 409 `Config.committedMutationReceipt`），同步更新 OpenAPI、JS SDK 与双语 API 文档。
2. **会话快照传输缺失用户置顶状态（`EQ-01`）**：
   - `artifact_space_pin` 独立存储用户置顶态，`export.ts` 与 `Session.importSnapshot` 仅传输 `info/messages/attachments/artifacts`。在 `snapshot-transfer.ts` 扩展可选 `artifactPins` 契约，在 `artifact-space/query.ts` 提供单源 `listSessionArtifactSpacePins` 与事务内 `restoreArtifactSpacePinsInTransaction`，同时覆盖本地与远程 CLI `export` 及原子事务 `importSnapshot`（强校验每个 `entryID` 归属当前导入 `projectID` + `sessionID`）。
3. **工具声明与执行期契约双源分裂（`EQ-02`）**：
   - `tool/team-collab.ts` 使用扁平全可选 `z.object` 仅必填 `action`，执行体再手写第二套必填检查；对齐 `tool/{analytics,memory,mission-state,process,skill-market,todo}.ts` 模式，收敛为单一 `z.discriminatedUnion("action", [...])`（`roster`、`send_message`、`read_messages`、`create_item`、`claim_item`、`update_item`），由同一 schema 驱动模型声明与运行时校验。
4. **浏览器启动失败分类缺失（`EQ-03`）**：
   - `work-artifact/office-html-render.ts` 直接抛出原始 5,780 字符 Playwright/Chrome 启动日志，向调用方重复已满足的 `--user-data-dir` 建议。在 `browser/runtime/index.ts` 提炼单源 `BrowserRuntime.classifyBrowserLaunchFailure`，由 `launchPlaywrightBrowserInNodeProcess` 与 `renderOfficeHtml` 共享复用：区分“已提供独立 profile 仍被 Chrome 拒绝”（返回选中可执行路径 + 独立 profile 已传入 + `OPENCORVUS_BROWSER_EXECUTABLE` 恢复指引），原始 stderr 仅记入本地诊断日志一次。
5. **CLI 帮助文案本地化遗漏（`ER-04`）**：
   - `cli/cmd/acp.ts` 的 `--cwd` 使用硬编码英文 `"working directory"`，改为 `local("working directory", "工作目录")`；`cli/registry.ts` 的 `--strict-command` 暂因主工作区并发脏文件顺延。
6. **输入框浮层与焦点环裁切 + 通用控件焦点对比度（`ES-01`、`ES-02`、`ES-03`、`ES-05`）**：
   - 移除 `ComposerCommandMenu.tsx` / `ComposerMentionMenu.tsx` 遗留死代码，修复 `ComposerMentionMenu` 多行长草稿向下偏移遮挡用户正文的问题（仅在上方空间不足时优先切换至输入框下方或限制在输入框上方安全高度内，绝不覆盖编辑区文字）。
   - 修复 `.chat-input:focus-within` 外部 3px 阴影被 `.chat-composer-stack` 滚动视口裁切四边（`ES-03`）：改为连续内嵌聚焦环（`inset` + 边框增强），在 100%/125%/150% 及首页/会话页均保持完整连续轮廓。
   - 提升 `design-language.css` `--oc-control-focus-ring` 与 `text-field.css` 聚焦边框对比度（`ES-05`），确保深色与浅色模式下聚焦文本域（含持续目标输入框）对比度稳定 `>= 3:1`。
7. **响应式容器与窄高缩放布局（`ES-04`、`ES-06`、`ET-01`、`ET-04`、`ET-06`、`ET-10`）**：
   - `ES-04`（文件变更汇总头）：在窄容器下允许头部动作组安全折行并给予 `identity` 最小可读空间，彻底消除 `"Combined counts unknown"` 与 `(i)` 图标按钮重叠。
   - `ES-06` & `ES-07`（收件箱）：窄宽折叠态让主题独占主行、时间与冲突后缀移至清晰元信息槽位消除 1–2 字符截断；同时将 `mailbox-state.ts` / `mailbox-model.tsx` / `MailboxPanel.tsx` 的硬编码 `"active"` 视图改造为响应式 `view` 信号，复用现有双语键（`mailbox.active`、`space.badge.archived`、`archive.title`、`archive.restore`）接入 Active/Archived 切换与归档/恢复行操作（零 `i18n/*.json` 改动）。
   - `ET-01` & `ET-06`（Artifact Space 列表与紧凑检视器）：按列表容器实际宽度及缩放比例提前将标签徽章与时间折至次行，保证中英文标题永不塌缩至 0px 且零重叠；收紧非展开态检视器头部（全渲染器单行摘要截断 + 紧凑间距与高度自适应），确保 1280×720 @ 150% 与 1100×760 @ 150% 下 7 类渲染器首屏即见实质内容。
   - `ET-04`（浏览器预览地址栏）：在 `inspector.02-browser-preview.css` 扩大 `.browser-preview-chrome` 折行阈值并为地址栏保留缩放可读最小宽度，杜绝 1280×720 @ 150% 隔离浏览器地址塌缩为单字母 `h...`。
   - `ET-05`（HTML 预览主题割裂）：将 `workspace.03a-editor-preview.css` `.file-editor-html-preview` 从 `color-scheme: light` 改为 `color-scheme: inherit`，与行内 `msg-artifact-html__frame` 共享同一宿主配色方案。
   - `ET-10`（Git Review 短屏控件占满首屏）：在短窄审阅容器下收敛筛选控制区并提供折叠控制，保留活动文件行与差异首屏可见。
8. **终端命令回显/提示符边界、工作区搜索历史范围与 CSV 换行保真（`ET-02`、`ET-03`、`ET-09`、`ET-11`）**：
   - `ET-02` & `ET-11`（`terminal-command-capture.ts`、`terminal-shell-integration.ts`）：菜单片段 `pendingMenuEcho` 捕获时从逻辑行第 0 列读取完整重绘行再剥离提示符与命令回显（不再因光标左移把 `Output 177` 误当输出）；键盘提交同样从逻辑行第 0 列读取完整行并按已观测/标准提示符边界剥离（避免缩放重排残留 `> ` 提示符碎片同时保留合法重定向输入）。
   - `ET-03`（`WorkspaceSearchPanel.history.ts`、`workspace-search-model.tsx`、`WorkspaceSearchPanel.results.tsx`）：历史记录完整保存并去重 `include`、`exclude`、`openEditorsOnly`，回放时同步恢复全部范围字段并在存在范围过滤时自动展开文件过滤区。
   - `ET-09`（`utils/delimited-text-edit.ts`）：CSV 与 TSV 追加新行统一优先复用文档既有记录分隔符（`\n` / `\r\n` / `\r`），仅在文档尚无换行符时回退格式默认值。

## 3. 分波次实施与验收计划

- **Wave 197（后端 / 协议 / 运行时 / CLI + OpenAPI/SDK/双语文档同步）**：
  - 修复 `EQ-01`、`EQ-02`、`EQ-03`、`ER-01`、`ER-02`、`ER-03`、`ER-04`（`acp.ts`）。
  - 新增聚焦正向契约测试 `packages/opencorvus/test/round39-worktree-slices-eq-er-remediation.test.ts`（无任何纯负向断言）。
  - 验证：`bun run check:module-topology`、`bun run --cwd packages/opencorvus typecheck`、`bun run api:routes-check`、`bun run docs:check`、聚焦 `bun test --timeout 120000`。
- **Wave 198（桌面 Overlay 源码优化 + 纯逻辑正向契约测试 + 实机可见有头 Chromium 复核）**：
  - 修复 `ES-01`（清理死代码与复验）、`ES-02`、`ES-03`、`ES-04`、`ES-05`、`ES-06`、`ES-07`、`ET-01`、`ET-02`、`ET-03`、`ET-04`、`ET-05`、`ET-06`、`ET-07`（复验）、`ET-09`、`ET-10`、`ET-11`。
  - 新增纯 `.ts` 正向契约测试 `packages/overlay/test/round39-es-et-contracts.test.ts`（零 `.tsx`/DOM/UI 自动化测试）。
  - 验证：`bun run --cwd packages/overlay check:i18n`、`check:css-tokens`、`typecheck`、`bun test`、`bun run build`（含 `check:renderer-surface`），随后启动隔离服务（`19415` / `19425`，严格流式 `nonStreamingCount = 0`）与 Windows Node.js Playwright 可见有头 Chromium（`headless: false`）逐项高分辨率截图并人工审图复核。
- **主工作区集成与清理**：
  - 核对主工作区脏清单无冲突 -> 精确应用补丁并跑通关键检查 -> 原子精确路径提交 -> `git fetch` + `git merge origin/main --no-edit` -> `git push origin main`（走完整 `.husky/pre-push`）-> 确认提交已上远端后删除临时工作树 `D:\myhexin-local\opencorvus-wt-r39-19411` 与临时分支 `tmp/r39-19411-eq-et`。

## 4. Delivery Ledger

- **交付提交（主工作目录 `main`）**：
  - Wave 197 后端/协议/运行时/CLI 修复与正向契约测试：`24bcfbbe0`
  - Wave 198 桌面 Overlay 源码根因优化与纯逻辑测试：`94aadd2db`
  - 纯净 HEAD OpenAPI / JS SDK / 双语 API 文档同步：`54845842d`
- **Wave 197（后端 / 协议 / 运行时 / CLI + OpenAPI / JS SDK / 双语 API 文档）**：
  - 变更范围：`packages/opencorvus/src/{artifact-space/{index,query},browser/runtime/index,cli/{cmd/acp,execution/export},config/global-write,file/index,server/{error,routes/{file,skill}},session/{index,snapshot-transfer},tool/team-collab,work-artifact/office-html-render}.ts`；正向契约测试 `packages/opencorvus/test/round39-worktree-slices-eq-er-remediation.test.ts`；同步生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/types.gen.ts` 与双语 API 文档 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`。
  - 静态与正向契约测试结果：
    - `bun run check:module-topology`：**通过**（2,168 modules，13,085 static edges，0 cycles）。
    - `bun run --cwd packages/opencorvus typecheck`：**通过**（0 errors）。
    - `bun test --cwd packages/opencorvus --timeout 120000 test/round39-worktree-slices-eq-er-remediation.test.ts`：**6 pass / 0 fail / 62 expect() calls**（覆盖 `EQ-01` 本地+远程导出/事务恢复/非法归属拒绝、`EQ-02` `TeamCollabInput` 6 分支 discriminatedUnion、`EQ-03` 共享浏览器启动分类器、`ER-01` 路由注册前置校验与同步 `Bus` 抛出隔离、`ER-02`/`ER-03` 未注册项目首调 `POST /skill/install` 成功与 OpenAPI 400/409 声明、`ER-04` `acp --help` 双语 `--cwd`）。
    - `bun test --cwd packages/opencorvus test/harness-slices-cg-ch-backend-remediation.test.ts`：**6 pass / 0 fail**。
    - `packages/sdk/js build` + `docs:api`（487 ops，29 groups）+ `api:routes-check`（73 files，14 streams）+ `docs:check` + `packages/sdk/js typecheck`：**全部通过**。
- **Wave 198（桌面 Overlay 源码优化 + 纯逻辑正向契约测试 + 实机可见 Chromium 高分辨率复核）**：
  - 变更范围：`packages/overlay/src/components/{ComposerCommandMenu,ComposerMentionMenu,ConversationArtifactSummary,FileChangesView,MailboxPanel,WorkspaceHtmlPreview,WorkspaceSearchPanel.history,mailbox-model,mailbox-state,workspace-search-model}.{ts,tsx}`、`packages/overlay/src/services/terminal-command-capture.ts`、`packages/overlay/src/utils/{delimited-text-edit,html-preview-theme,terminal-shell-integration}.ts`、`packages/overlay/src/styles/{tokens/design-language,primitives/text-field,surfaces/{artifact-space,changes.03-workspace,composer.01-input,conversation.03-artifact-summary,inspector.02-browser-preview,mailbox,workspace.03a-editor-preview}}.css`；纯逻辑测试 `packages/overlay/test/{round39-es-et-contracts,delimited-text-edit}.test.ts`。
  - **实机审图二次追查根因修复**：
    1. 第一轮实机复验发现 `ComposerCommandMenu.tsx` 与 `ComposerMentionMenu.tsx` 在空态/加载态无 `.composer-mention-listbox` 时提前 `return` 导致 `<Portal>` 弹层漂移至 `y = -162.56px`（视口外）；已修正为有 `anchor && panel` 即固定定位。
    2. 第一轮实机审图发现 150% 缩放下 Mailbox 折叠卡片悬停操作栏仍下探遮挡第 2 行主题文字；已为折叠态 `.mailbox-item__topline` 第 1 行补齐 `minmax(var(--mailbox-item-action-size), auto)` 净空。
    3. 第二轮实机审图发现 `ET-05` 仅将 `.file-editor-html-preview` 设为 `color-scheme: inherit` 在宿主操作系统为浅色主题时不足以让 `<meta name="color-scheme" content="light dark">` 的 `srcdoc` 画布切换深色；已从 `utils/html-preview-theme.ts` 提炼单源 `injectAdaptiveHtmlThemeBridge` 并接入 `WorkspaceHtmlPreview.tsx` + `observeAppliedTheme`，与行内 `HtmlPreviewFrame.tsx` 彻底统一单源。
  - 静态、单测与构建结果：
    - `check:i18n`：**通过**（2 locales，6,107 keys，零 `i18n/*.json` 改动）。
    - `check:css-tokens`：**通过**（15,819 references，297 acyclic global tokens，138 CSS + 997 TS/TSX 全部合规）。
    - `packages/overlay typecheck`：**通过**（0 errors）。
    - `bun test --cwd packages/overlay test/round39-es-et-contracts.test.ts test/delimited-text-edit.test.ts test/terminal-shell-integration.test.ts test/workspace-search-filter.test.ts test/workspace-search-service.test.ts`：**51 pass / 0 fail**。
    - `packages/overlay build`（`build:vite` + `check:renderer-surface`）：**通过**。
  - **可见有头 Chromium 实机复验（端口 `19415` / `19425`，Windows Node.js Playwright `headless: false`，编译版 `/ui`）**：
    - 严格流式：**9/9 streaming（`nonStreamingCount = 0`）**，`pageErrors = 0`，验后端口 `19411–19425` 监听全部清零。
    - 全部 14 张高分辨率截图（`C:\Users\hengu\.gemini\antigravity\brain\21ea7657-2a3f-4c7e-877b-dba97ff9ad9b\scratch\r39\verify-shots\01..13,12b.png`）均经人工 `read_file` 高分辨率复核通过：
      - `01-es03-composer-focus-en-150.png`：1024×768 @ 150% 四边连续内嵌聚焦环无裁切。
      - `02-es01-slash-en-150.png`：Slash 菜单完整悬浮于输入框上方（`x=64, y=12.69, w=630, h=497.31`）。
      - `03-es02-mention-long-en-150.png`：9 行长草稿 `@` 弹层位于编辑区上方且 `overlapsDraft = false`。
      - `04-es04-summary-en-150.png`：Evolution 侧栏开启时文件变更汇总头安全折行，`overlaps = false`。
      - `05-es05-goal-focus-zh-dark-150.png`：ZH Dark 150% 持续目标文本域清晰高对比聚焦环。
      - `06-es06-mailbox-zh-dark-150.png` & `07-es07-mailbox-archived-zh-dark-150.png`：窄侧栏主题宽度 `200px` 完整可读、悬停操作栏与主题零重叠，收件箱/已归档双向切换与归档/恢复闭环通过（`archivedRestoreCount = 1`，`activeAfterRestore = 2`）。
      - `08-et01-space-list-en-150-1100.png`：1100×760 @ 150% 列表 3 项标题宽度 `[200, 220, 237]px`（`zeroWidthCount = 0`）且右侧 Code 检视器首屏即见源码。
      - `09-et06-inspector-sheet-150-1280.png`：1280×720 @ 150% 紧凑检视器首屏直接呈现 Spreadsheet 表格内容（`visibleRendererHeight = 230px`）。
      - `10-et10-git-review-150-1280.png`：1280×720 @ 150% 窄屏 Git Review 自动折叠筛选控件为单按钮，首屏即见 `Staged changes (0)` 与 `Changes (3)` 文件列表。
      - `11-et05-html-dark-preview.png`：Dark 模式下 `site.html` 预览画布真实呈现深色背景与亮色正文（`colorScheme = "dark"`）。
      - `12-et04-browser-address-150-1280.png` & `12b-et04-browser-narrow-150-1280.png`：Browser Preview 地址栏宽态 `611px`、窄侧栏（`494px`）折行后 `470px` 完整展示 URL。
      - `13-et03-search-history-scope.png`：Workspace Search 历史卡片准确恢复 `include = "*.md"`、`exclude = "src/**"` 并命中 `brief.md` 3 处。
- **显式顺延项（零接触主工作区并行脏文件）**：
  - `ET-08`：需在主工作区脏文件 `packages/overlay/src/i18n/{en-US,zh-CN}.json` 新增树节点提示文案键，待并发会话落盘后跟进。
  - `ER-04`（`cli/registry.ts` 半部）：`--strict-command` 描述位于主工作区脏文件 `packages/opencorvus/src/cli/registry.ts`，本轮已完成 `cli/cmd/acp.ts` 的 `--cwd` 双语化，剩余 1 行显式顺延。

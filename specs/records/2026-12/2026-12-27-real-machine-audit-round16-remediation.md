# OpenCorvus Harness Round 16 实机深度审计（Slices BI–BL）缺陷分析与源码根因修复记录

> **日期**：2026-12-27  
> **审计环境**：Windows 隔离实机 Harness（端口 `17892`、独立 `OPENCORVUS_HOME` 与一次性 Git 仓库 `repo-bi`、真实 `DeepSeek V4.1 Flash`、Node.js Playwright `1.65.2` + 有头 Chromium `159.0.8154.6`、中文浅色 `1440×900` 与英文深色 `1280×720` 双语复核）  
> **审计产物**：364 张原分辨率截图与 2,156 条结构化事件日志（实机审计阶段对主仓库零改动）  
> **代码修复提交**：`0ee25f56be4ab7ae322595cd74bd80dcdcc38d4b`（19 文件，全量 5/5 根治含复验阶段实机拦截的 P0 首次启动崩溃 `R16-05`）

## Recall

- **用户原始要求**：「继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化」
- **验收指标**：
  1. 对 Round 16（Slices BI–BL）Astra 实机审计确认的全部 4 项 P2 缺陷以及复验阶段拦截到的 1 项 P0 新浏览器配置启动崩溃完成全链路根因分析与横向审计。
  2. 所有 5 项缺陷（`R16-01`..`R16-05`）均以单一事实来源完成零碰撞源码根治，并补齐聚焦正向非 UI（User Interface，用户界面）单元测试。
  3. 通过受影响包的 `typecheck`、聚焦单测、`check:i18n`、`check:module-topology`、`check:package-topology`、`check:dead-code`、`check:architecture-index` 与 `packages/overlay` 生产构建（`build` + `check:renderer-surface`）。
  4. 启动隔离端口 `17893` 真实服务，以 Node.js Playwright 有头可见 Chromium（`headless: false`）执行中英明暗双语实机交互验证并逐张高分辨率人工视觉审片（共 14 份视觉产物，含 2 张真实下载的导出 PNG（Portable Network Graphics，便携式网络图形））。
  5. 遵循共享工作区安全约束：零覆盖无关改动，分别创建范围清晰的代码提交与 spec（规格）文档提交，合并远端上游后自动 push（推送）至 `origin/main`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，禁止 fallback（后备路径）、旧协议兼容层、影子状态、绕行补丁。
  - 禁止新增、修改或运行任何 UI 自动化测试；非 UI 单测仅写聚焦正向契约断言。
  - 禁止 `git reset`、`git clean`、`git rebase`、`git push --force`、`--no-verify`；禁止将凭据/密钥写入日志、spec 或提交；严禁触碰运行中的生产 `OpenCorvus`（`7878`）与真实配置目录。
- **已读源码与证据**：
  - Astra 报告与实机截图：`en-dash-cropped.png`、`en-dash-cropped-export.png`、`en-styles-error.png`、`en-missing-one.png`、`en-retained-net.png` 等。
  - 全部受影响 Overlay（前端界面包）与 Core（核心运行时包）源码及测试（19 个交付文件）。
- **全仓搜索与碰撞核对**：
  - 初始核查时 `packages/opencorvus/src/lsp/manager.ts` 正由并行会话编辑，本轮先完整实现并复验零碰撞 Overlay 项；复验期间并行会话已提交释放 `manager.ts`（`git status --short` 洁净）且 `R16-03` 仍可复现，随即无缝纳入本轮零碰撞根治，实现 5/5 全量收口。

---

## 一、实机审计与复验拦截总览（5/5 全量根治）

| 编号 | 级别 | 切片 / 来源 | 类型 | 确认现象 | 根因交付文件 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `R16-01` | P2 | BI | 破碎感 | 默认宽度右 Dock 中 `Chart` / `Dashboard` 底部水平图例最后一项（`Design`）右侧裁切，且导出的 PNG / SVG（Scalable Vector Graphics，可缩放矢量图形）同步缺失该图例标签 | `packages/overlay/src/services/artifact-vega-layout.ts`、`packages/overlay/src/components/interactive-artifact/inline-vega-view.ts` | **FIXED & VERIFIED** |
| `R16-02` | P2 | BJ | 运行故障 | 省略可选 `xl/styles.xml` 的合法最小 ECMA-376（Office Open XML 国际标准）`.xlsx` 工作簿预览失败（`entry not found: xl/styles.xml`） | `packages/overlay/src/services/xlsx-ooxml-compat.ts`、`packages/overlay/src/components/OfficePreview.controller.ts` | **FIXED & VERIFIED** |
| `R16-03` | P2 | BK / BJ | 运行故障 | 打开多个工作区文件标签时，任一无关文档从磁盘删除即导致整仓 `POST /lsp/problems` 返回 HTTP 400（`Expected a file inside the workspace`），阻断有效 TypeScript 诊断刷新 | `packages/opencorvus/src/lsp/manager.ts` | **FIXED & VERIFIED** |
| `R16-04` | P2 | BL | 破碎感 | 设置页未保存草稿虽能跨设置子页保留，但在无脏编辑器文件时重载页面无 `beforeunload` 确认并静默丢失 | `packages/overlay/src/services/unsaved-exit-guard.ts`、`packages/overlay/src/app/bindings.ts` 及 7 处洁净设置草稿所有者 | **FIXED & VERIFIED** |
| `R16-05` | **P0** | 复验阶段新发现 | 启动崩溃 | 新浏览器配置首次访问 `/ui/` 时，`index.html` 启动探针无版本号调用 `indexedDB.open("opencorvus-settings")` 创建空 v1 数据库（0 个对象库），随后 `openBrowserRecord` 仅凭 `oldVersion === 0` 跳过 `createObjectStore` 抛出 `NotFoundError`，导致应用直接停在 `OpenCorvus could not start` | `packages/overlay/src/services/browser-record-storage.ts` | **FIXED & VERIFIED** |

---

## 二、逐项深度根因与源码实现摘要

### 1. `R16-01`：Vega-Lite 响应式水平图例折行与标签限宽

- **根因**：`artifact-vega-layout.ts` 此前仅在紧凑宽度（`< 460px`）设置 `legend: { orient: "bottom", direction: "horizontal" }`，未约束 `columns` 与 `labelLimit`。Vega 底部水平图例起点对齐绘图区左边缘（因 Y 轴标题与刻度缩进约 `80px–92px`），且 `autosize: fit` 仅将底部图例计入纵向高度而不横向折行；同时 Dashboard 过滤单行后 `scale.domain` 仍保留全量图例分类，导致图例越界裁切并同步进入 `LocalizedVegaView` 导出图片。
- **修复**：在 `artifact-vega-layout.ts` 新增纯函数 `resolveResponsiveLegendLayout`，合并扫描 `scale.domain`、`legend.values`、`input.data` 与 `spec.data.values`（含 `layer[*].encoding`），按扣除 Y 轴留白后的真实可用宽度计算 `columns`、`columnPadding`、`rowPadding` 与分桶 `labelLimit`，同时完整尊重作者显式声明的 `orient: "left" | "right"`、`direction: "vertical"` 与显式 `columns`；在 `inline-vega-view.ts` 接入 `legendLayoutKey` 随容器宽度变化自动重嵌并保留交互状态。

### 2. `R16-02`：无样式合法 ECMA-376 `.xlsx` 内存预览兼容

- **根因**：`@silurus/ooxml@0.91.2` 的 WASM（WebAssembly，网页汇编）`XlsxViewer.load` 强制要求归档内存在 `xl/styles.xml`，拒绝合法省略可选样式表的最小 SpreadsheetML 工作簿。
- **修复**：新增 `packages/overlay/src/services/xlsx-ooxml-compat.ts`（`ensureXlsxStylesheetForPreview`），使用已声明依赖 `@zip.js/zip.js` 严格校验：仅当输入为合法 ZIP、含 `[Content_Types].xml` 与有效工作簿 XML、不含任何 `styles.xml`、且 `workbook.xml.rels` **未声明** `relationships/styles` 时，才在预览内存中补齐最小合法 ECMA-376 默认样式表、Content-Type 与不冲突 `rId` 关系，所有工作表字节无损复制；断链损坏归档与已含样式工作簿一律原样透传，绝不掩盖真实错误，也不修改磁盘或下载字节。

### 3. `R16-03`：`POST /lsp/problems` 对已删除工作区内打开标签优雅降级

- **根因**：`LspManager.workspaceProblems` 使用 `Promise.all(paths.map(file => editorFile(workspaceRoot, file)))`，任何已删除打开标签触发 `realpathSync.native` 抛出 `ENOENT`，导致 `editorFile` 抛出 `EditorPathError`（HTTP 400）并中止全量诊断。
- **修复**：在 `packages/opencorvus/src/lsp/manager.ts` 新增 `resolveWorkspaceProblemFile`（复用于 `editorFile` 与 `workspaceProblems`）：保留全部词法校验（拒绝绝对路径、`..`、`.git`、`\0`）与规范祖先路径包含校验（防符号链接目录逃逸），仅将工作区内已不存在（`ENOENT` / `ENOTDIR`）的文件标记为 `kind: "missing"`；单文件接口（`diagnosticsForEditor` / `hoverForEditor` / `definitionForEditor`）维持严格 `EditorPathError`，而 `workspaceProblems` 将缺失标签归入 `skippedFiles`（`reason: "unavailable"`、`incomplete: true`），并继续完整返回其余存活工作区文件的诊断结果（HTTP 200）。

### 4. `R16-04`：设置页未保存草稿统一接入 `beforeunload` 离开保护

- **根因**：`packages/overlay/src/app/bindings.ts` 的 `beforeunload` 监听仅检查 `hasUnsavedFileChanges()`，忽略全部设置页内存态草稿。
- **修复**：新建单一事实来源响应式注册面 `packages/overlay/src/services/unsaved-exit-guard.ts`（`setUnsavedExitGuardState` / `hasUnsavedPageChanges`），在 `bindings.ts` 接入 `hasUnsavedPageChanges(hasUnsavedFileChanges())`，并横向接入全部 7 处洁净设置草稿所有者：
  1. `network-proxy-draft.ts` + `NetworkPanel.controller.ts`（代理草稿写入、作用域切换、撤销与保存清理）
  2. `BrowserComputerPanel.controller.ts`（`ephemeralBrowserComputerDrafts` 写入、清除与鉴权变更清理）
  3. `channel-public-url-draft.ts` + `ChannelsPanel.controller.tsx`（公共地址缓存与频道编辑表单脏态）
  4. `ServerConnectionSettingsGroup.tsx`（跨页连接草稿与实时表单脏态）
  5. `memory-context/global-preferences-controller.ts`（全局记忆正文编辑脏态与非空快速笔记草稿）
  6. `scheduled-automations/controller.ts`（创建/编辑表单 `formDirty()` 脏态）
  7. `skill-market/mcp-add-draft.ts`（MCP（Model Context Protocol，模型上下文协议）非空新建或相对基线修改的编辑表单脏态）

### 5. `R16-05`（P0）：IndexedDB 空 v1 壳数据库升级恢复

- **根因**：`browser-record-storage.ts` 的 `onupgradeneeded` 仅以 `oldVersion === 0` 判断是否创建 object store。若前置只读探针（如 `index.html` 的无版本号 `indexedDB.open("opencorvus-settings")`）已提前生成 `version = 1` 且无任何对象库的空壳数据库，升级到 `version = 4` 时 `oldVersion === 1` 会直接调用 `request.transaction.objectStore("settings")` 并抛出 `NotFoundError`，阻断整个 Overlay 启动。
- **修复**：改为按真实存储状态 `!request.result.objectStoreNames.contains(store)` 判断是否需要 `createObjectStore(store)`，并在已有对象库读取到 `undefined` 键时安全回落至 `initialValue()` 再执行迁移。

---

## 三、验证与实机验收台账

### 3.1 单元测试、静态门禁与构建结果

- `bun test packages/opencorvus/test/round16-lsp-problems-missing-file.test.ts packages/opencorvus/test/lsp/lsp-routes.test.ts`：**6 pass / 0 fail**（21 assertions）
- `bun --cwd packages/overlay test test/round16-coherence.test.ts`：**10 pass / 0 fail**（46 assertions，覆盖 `R16-01`、`R16-02`、`R16-04`、`R16-05`）
- `bun --cwd packages/overlay typecheck`：**0 errors**
- `bun --cwd packages/overlay build`（含 `check:renderer-surface`）：**通过**（`1 assignment, 1 declared global`）
- `bun --cwd packages/overlay check:i18n`：**通过**（2 locales，6011 top-level keys）
- `bun run check:module-topology`：**通过**（2106 modules，0 static cycles，0 dynamic cycles，11 clean imports passed）
- `bun run check:package-topology`：**通过**（10 workspace packages，0 cycles）
- `bun run check:dead-code`（Knip）：**0 dead code / unused issues**
- `bun run check:architecture-index`：**通过**

### 3.2 隔离端口 `17893` 双语可见 Chromium 实机验收（14 份高分辨率人工审片）

- **运行配置**：Node.js Playwright `1.65.2` + 有头可见 Chromium（`headless: false`），独立 `round16-verify-home` 与端口 `17893`，实机会话 `ses_h8tHGz2iILba2XRl0dJ8`（`repo-bi`）。
- **零异常**：两阶段复验均 **`pageErrors: []`**，收尾后 **`port17893Listeners: 0`**，临时测试文件已全部还原，`repo-bi` 保持 `main` 洁净。
- **逐项实机指标与人工高分辨率审片确认**：
  - **`R16-05`（P0 启动恢复）**：全新 Playwright 上下文首次加载 `/ui/` 零报错直达主界面，彻底消除 `NotFoundError` 启动崩溃。
  - **`R16-01`（默认窄 Dock 图例 + 实际 PNG 导出）**：
    - `zh-CN` 浅色（`1440×900`，`rgb(246, 246, 247)`）：Dashboard（筛选 `Design`）SVG 右边界 `1352.3`，`Engineering`（`1239.1`）/ `Infrastructure`（`1248.2`）/ `Design`（`1214.3`）3 行完整不裁切（`anyClippedRight: false`）；Chart SVG 右边界 `1373.7`，3 项图例右边界 `<= 1232.5`；实机下载 `zh-01-r16-01-dashboard-export.png` 人工审片 3 项完整清晰。
    - `en-US` 深色（`1280×720`，`rgb(12, 12, 13)`）：Dashboard SVG 右边界 `1192.3`，3 项图例右边界 `<= 1088.2`（`anyClippedRight: false`）；Chart SVG 右边界 `1213.7`，3 项图例右边界 `<= 1072.5`；实机下载 `en-01-r16-01-dashboard-export.png` 深色背景 3 项完整清晰。
  - **`R16-02`（无样式 `.xlsx` 预览）**：`data/budget-control.xlsx`（保留的无 `xl/styles.xml` 合法样本）在双语明暗下均 `errorCount: 0`，`Summary` 清晰渲染 `Engineering` / `Infrastructure` / `Design` / `Total`（`247000` / `204500`），切换 `Regions` 渲染 `ap-east 24` / `us-west 18` / `eu-central 11`。
  - **`R16-03`（缺失打开标签不阻断 Problems 刷新）**：保持 `src/calculator.ts`（含临时 `ts(2322)`）与已磁盘删除的 `docs/brief-r16-temp.docx` 标签打开，双语明暗刷新均返回 **HTTP 200**、`errorBannerCount: 0`、显示 `src/calculator.ts` `ts(2322) 13:7`，响应精确上报 `skippedFiles: [{ path: "docs/brief-r16-temp.docx", reason: "unavailable" }]` 与 `incomplete: true`。
  - **`R16-04`（未保存设置草稿离开拦截）**：无脏编辑器文件时输入 Network 代理 `http://example.invalid:4949` 并切换 Browser & Desktop 悬浮光标，双语明暗触发 `page.reload()` 均真实拦截原生 `beforeunload` 对话框（`dialogsOnDirty: [{ type: "beforeunload" }]`），取消后草稿完好保留；按 `Escape` 并复位开关后再次 `page.reload()` 以 `dialogsOnClean: []` 顺畅重载。
- **人工高分辨率审片清单（14 份）**：
  - 中文浅色（`1440×900`）：`zh-01-r16-01-dashboard-dock.png`、`zh-01-r16-01-dashboard-export.png`、`zh-02-r16-01-chart-dock.png`、`zh-03-r16-02-xlsx-summary.png`、`zh-04-r16-02-xlsx-regions.png`、`zh-05-r16-04-settings-guarded.png`、`zh-06-r16-03-problems.png`
  - 英文深色（`1280×720`）：`en-01-r16-01-dashboard-dock.png`、`en-01-r16-01-dashboard-export.png`、`en-02-r16-01-chart-dock.png`、`en-03-r16-02-xlsx-summary.png`、`en-04-r16-02-xlsx-regions.png`、`en-05-r16-04-settings-guarded.png`、`en-06-r16-03-problems.png`

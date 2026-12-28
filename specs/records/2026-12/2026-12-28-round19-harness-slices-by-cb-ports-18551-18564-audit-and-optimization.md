# Round 19 Harness Real-Machine Audit & Optimization — Slices BY–CB (Ports `18551`–`18564`)

## Recall

### 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 验收指标
1. 四路独立、严格只读于仓库本体的 Astra（`codex-cli 0.177.0`，`gpt-6.3-astra`，`xhigh` 推理档位）实机审计全部退出码为 `0`，覆盖后端全链（**Slice BY**、**Slice BZ**）与可见 Chromium（`headless: false`，Node.js Playwright）双语（`en-US` / `zh-CN`）明暗主题多视口及 `300px` 窄侧栏 Web UI（User Interface，用户界面）全链（**Slice CA**、**Slice CB**），审计结束后 10 个保留端口（`18551`–`18555`、`18561`–`18565`）全部释放为 `OK`。
2. 对照实时 `git status --short` 与当前 `HEAD` 源码核实全部缺陷根因与洁净度：所有 `[CLEAN]` 缺陷按根因分波次直接修复（**Wave 156 后端** + **Wave 157 Overlay Web UI**）；所有 `[DIRTY-OVERLAP]` 缺陷如实记录延后，绝不修改、覆盖或暂存并行任务脏文件。
3. **Wave 156（后端）**通过聚焦正向契约测试 `packages/opencorvus/test/round19-wave156-astra-remediation.test.ts`（零负向断言）、关联存量回归测试、`bun run check:module-topology` 与 `packages/opencorvus` 类型检查（`typecheck`）。
4. **Wave 157（Overlay Web UI）**通过 `packages/overlay` 类型检查、`check:i18n`、`check:css-tokens`、生产构建（`vite build && check:renderer-surface`），并在隔离端口 `18555` / `18565` 启动真实服务与可见 Chromium（`headless: false`，Node.js Playwright）直连 `http://127.0.0.1:18555/ui/` 实机复验全部 10 项界面修复，逐张人工查验截图，确认 `0 pageErrors` 与端口释放 `18555:true 18565:true`。
5. 按波次精确路径提交，更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，通过 `bun run check:architecture-index`，拉取并合并 `origin/main`（禁用变基与强制推送），经完整 `.husky/pre-push` 门禁推送至远端主分支。

### 硬约束
- 严格遵守 `AGENTS.md`：禁止改动或暂存并行脏文件（包括 `packages/overlay/src/i18n/en-US.json`、`zh-CN.json`、`packages/opencorvus/src/acp/agent-prompt.ts`、`packages/opencorvus/src/server/error-handler.ts`、`packages/overlay/src/components/DiffView.tsx`、`ArtifactSpace.gallery.ts`、`messages.09-maps-notebooks.css`、`packages/sdk/js/script/build.ts` 等）。
- 禁止新增或运行任何 UI 自动化测试与负向断言测试；UI 验收必须使用可见浏览器（`headless: false`，Node.js Playwright）直连真实 `/ui/` 并人工查看截图。
- 禁止 fallback（后备路径）、旧协议兼容层、双源或掩盖症状的补丁；所有 LLM（Large Language Model，大语言模型）调用严格流式（Server-Sent Events，SSE）。
- 禁用 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）。

### 已读资料与全仓搜索结果
- 四路 Astra 实机审计完整报告与实机截图：
  - `Slice-BY-Audit.md`（206 行 Agent Client Protocol，ACP 帧、358 次 HTTP、1,135 条 SSE、170 次流式模型请求、55 次只读 SQLite 核验、169/169 用量对账；8 项发现）。
  - `Slice-BZ-Audit.md`（910 次 HTTP、421 次流式模型请求、168 项持久化工具结果、9 次冷重启、15 种交互产物渲染器与 Windows 进程树清理演练；2 项缺陷）。
  - `Slice-CA-Audit.md`（8/8 语言×主题×视口矩阵、122 张 PNG 与 DOM 快照、266 次交互、88 次流式模型请求、0 页面错误；8 项缺陷，已人工审阅 `97-key-tab.png`、`52-rewind-preview.png`、`28-stage-settled.png`、`121-zh-mismatch.png`）。
  - `Slice-CB-Audit.md`（8/8 矩阵、238 张 PNG 与 DOM 快照、139 次产物交互、23 次流式模型请求、0 页面错误；7 项缺陷，已人工审阅 `code-clipped.png`、`csv-add-focus.png`、`hover-view-still.png`、`browser-reset-enter.png`、`chart-zoomdark.png`）。
- 全仓调用点搜索：
  - 核查 `AttachmentStore.readVerifiedReference`、`readReference`、`write`、`validateUploadImageBytes`、`sameMimeIdentity`、`parseValidMimeType` 与 `parseReferenceMetadata` 全部调用点，确认 `server/error-handler.ts` 已映射 `AttachmentMediaTypeConflictError` -> `409`、`AttachmentInvalidImageError` -> `422`、`NotFoundError` -> `404`，无需触碰已脏的 `server/error-handler.ts`。
  - 核查 `toolTextChange`、`apply_patch` 与 `Move to:` 全部调用点及存量测试，定位 `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts:562` 仍断言旧摘要 `"M src/modern.ts"`（洁净文件，按新契约同步更新为 `"R src/legacy.ts -> src/modern.ts"`）。
  - 核查 `SessionRewind` 与 `RewindPreviewStaleError` 全部调用点、OpenAPI 生成检查（`render-api-md.ts`）与 `packages/opencorvus/test/round32-sandbox-rewind-hardening.test.ts`、`round16-wave150-astra-remediation.test.ts`。
  - 核查 `packages/overlay` 目标 14 个源码与样式文件及主题色值（Light `--accent: #18181b` / `--surface: #ffffff`；Dark `--accent: #f4f4f5` / `--surface: #19191c`），确认 100% 洁净且已存在双语键 `common.delete`（`"Delete"` / `"删除"`）。

---

## 一、四路审计汇总与洁净度分类（共 25 项发现：18 项 `[CLEAN]` 本轮修复，1 项并发已解决，6 项 `[DIRTY-OVERLAP]` 延后）

| 切片 | 编号 | 级别 | 实时洁净度 | 子系统 | 问题摘要 | 本轮处置 |
|---|---|---|---|---|---|---|
| BY | `BY-01` | P1 | 并发已修 | Session 删除 | 中间态工作树删除事件缺字段；并发编辑提交后经冷重启自愈且复测通过 | 无需改动（已验证收敛） |
| BY | `BY-02` | P2 | `[CLEAN]` | 存储附件校验 | 声明 MIME（Multipurpose Internet Mail Extensions，多用途互联网邮件扩展类型）与已发布元数据冲突时抛裸 `Error` 导致 HTTP 500 | **Wave 156 修复** |
| BY | `BY-03` | P2 | `[CLEAN]` | 存储附件查询 | 引用规范格式但不存在的附件时裸 `ENOENT` 冒泡导致 HTTP 500 | **Wave 156 修复** |
| BY | `BY-04` | P2 | `[CLEAN]` | 内联媒体元数据 | 非法 MIME 语法经 `data:` URL 写入持久收据并在重启后阻断合法上传（409） | **Wave 156 修复** |
| BY | `BY-05` | P2 | `[CLEAN]` | 内联图片校验 | 不可解码 PNG 字节绕过 `validateUploadImageBytes` 被持久化为图片附件 | **Wave 156 修复** |
| BY | `BY-06` | P2 | `[DIRTY-OVERLAP]` | ACP 附件错误 | `acp/agent-prompt.ts` 当前存在并行修改，将 422 映射为 JSON-RPC `-32602` 需触碰该文件 | 如实延后 |
| BY | `BY-07` | P3 | `[CLEAN]` | 媒体类型等价性 | 参数顺序、引号与 `charset` 大小写差异导致等价文本附件报 409 冲突 | **Wave 156 修复** |
| BY | `BY-08` | P2 | `[CLEAN]` | 回退预览令牌 | 同路径人工改写不改变 `previewToken`，旧令牌仍可提交部分回退 | **Wave 156 修复** |
| BZ | `BZ-01` | P2 | `[CLEAN]` | `apply_patch` 无变更写盘 | 纯上下文或等价替换且无移动的补丁仍物理覆盖磁盘文件、记录检查点并广播变更事件 | **Wave 156 修复** |
| BZ | `BZ-02` | P3 | `[CLEAN]` | `apply_patch` 移动报告 | `*** Move to:` 差异头 `+++` 打印旧路径且摘要标为 `M <dest>` 而非重命名 | **Wave 156 修复** |
| CA | `CA-01` | Medium | `[CLEAN]` | 侧聊删除弹窗 | 取消侧聊删除弹窗后键盘焦点跌落至 `BODY` | **Wave 157 修复** |
| CA | `CA-02` | Medium | `[CLEAN]` | Git 工作区暂存焦点 | 窄侧栏暂存后焦点落到视口外被裁切的“取消暂存”按钮，按 Enter 误撤销 | **Wave 157 修复** |
| CA | `CA-03` | Medium | `[CLEAN]` | Git 工作区预览同步 | 暂存当前审阅文件后右侧预览跳回首行文件而键盘焦点停留在已移动文件 | **Wave 157 修复** |
| CA | `CA-04` | Low | `[DIRTY-OVERLAP]` | 产物空间空态焦点 | `ArtifactSpace.gallery.ts` 当前存在并行修改 | 如实延后 |
| CA | `CA-05` | Medium | `[DIRTY-OVERLAP]` | 统一差异横向滚动 | `DiffView.tsx` 当前存在并行修改 | 如实延后 |
| CA | `CA-06` | Medium | `[DIRTY-OVERLAP]` | 并排差异窄栏裁切 | `DiffView.tsx` 当前存在并行修改 | 如实延后 |
| CA | `CA-07` | Medium | `[CLEAN]` | 回退确认删除告知 | 回退会删除检查点后新建的文件，但确认弹窗仅称“将恢复文件”且未标明删除 | **Wave 156+157 修复** |
| CA | `CA-08` | Low | `[DIRTY-OVERLAP]` | 会话变更单复数 | `packages/overlay/src/i18n/en-US.json` 当前存在并行修改 | 如实延后 |
| CB | `CB-01` | High | `[CLEAN]` | 代码产物查找/替换 | `300px` 侧栏打开查找/替换遮盖源码且替换后两个替换按钮沉没在状态栏下不可点击 | **Wave 157 修复** |
| CB | `CB-02` | Medium | `[CLEAN]` | 工作区 CSV 表格工具栏 | 筛选后“复制完整原始表格”标签变长导致非换行按钮组将“+ 添加行”裁出右侧栏 | **Wave 157 修复** |
| CB | `CB-03` | Medium | `[DIRTY-OVERLAP]` | 表格工作簿底部标签栏 | `messages.09-maps-notebooks.css` 与 `univer-spreadsheet-adapter.js` 当前存在并行修改 | 如实延后 |
| CB | `CB-04` | Medium | `[CLEAN]` | 顶部菜单栏视图与悬停提示 | 悬停对话标题弹出提示后按 `Alt+V` 打开视图菜单，背景提示遮挡缩放行 | **Wave 157 修复** |
| CB | `CB-05` | Medium | `[CLEAN]` | 浏览器内嵌预览快捷键 | 内嵌预览按钮宣称 `Ctrl +/-/0` 但快捷键监听仅绑定原生租约，聚焦内嵌面板无效 | **Wave 157 修复** |
| CB | `CB-06` | Low | `[CLEAN]` | 浏览器预览重置缩放焦点 | 键盘激活 `100%` 重置按钮使其禁用后，焦点跌落至 `BODY` | **Wave 157 修复** |
| CB | `CB-07` | Low | `[CLEAN]` | 图表单序列散点对比度 | 无 `color` 编码的单序列散点沿用 Vega 默认半透明蓝（暗色 `2.54:1` / 亮色 `2.75:1`） | **Wave 157 修复** |

---

## 二、实施计划

### Wave 156 — 后端根因优化（8 项 `[CLEAN]` 缺陷 + `CA-07` 后端操作元数据）

1. **`BY-07`（RFC 9110 媒体类型等价归一化）**
   - `packages/opencorvus/src/storage/attachment-names.ts`：重写 `parseValidMimeType` 的参数规范化逻辑——解码引号字符串并校验转义，对 `charset` 参数值统一小写（保留非 `charset` 参数值大小写敏感），对非法空白/控制字符拒绝，按参数名字典序稳定排序，仅在值为空或非 RFC 9110 token 时加引号；`sameMimeIdentity` 基于归一化结果比较，同时保留首发布原始字符串展示。
   - `packages/opencorvus/src/session/snapshot-transfer.ts`：将附件收集、校验与导入中的 `mime` 原始全等比较切换为 `sameMimeIdentity`。
2. **`BY-02` & `BY-03`（存储附件验证的具名客户端错误）**
   - `packages/opencorvus/src/storage/attachment-store.ts`：
     - 在 `readVerifiedReference` 的媒体类型不一致分支抛出 `MediaTypeConflictError`（`server/error-handler.ts` 已映射 `409`）。
     - 在 `readVerifiedReference` 读取元数据遇到 `ENOENT`/`ENOTDIR` 时检查主 blob 是否同样缺失：若双缺失则抛出 `NotFoundError`（`server/error-handler.ts` 已映射 `404`）；若仅缺一侧（发布半成品/存储损坏）则保留原异常继续报存储故障（`500`）。
3. **`BY-04` & `BY-05`（统一用户字节物化校验与历史非法收据修复）**
   - `packages/opencorvus/src/storage/attachment-metadata.ts`：`parseReferenceMetadata` 强制要求 `parseValidMimeType(mime)` 合法，使历史非法 MIME 收据在 `inspectPublishedPair` 中自然进入单侧元数据修复流程（保留已校验 blob 不重写，且绝不覆盖既有合法发布）。
   - `packages/opencorvus/src/storage/attachment-store.ts`：`write()` 强制校验 `parseValidAttachmentMimeType(declaredMime)`；新增统一用户上传入口 `writeUserUpload(...)` 同时执行媒体类型合法性校验与 `validateUploadImageBytes(...)`。
   - `packages/opencorvus/src/server/routes/attachment.ts`、`packages/opencorvus/src/session/prompt/parts-files.ts`、`packages/opencorvus/src/engine/user-upload-parts.ts`：统一通过 `AttachmentStore.writeUserUpload` 物化用户原始字节（含 HTTP 上传、消息 `data:`/`file:` 二进制与 Task/Mission 内联字节），使损坏光栅图片一律返回 `422 AttachmentInvalidImageError` 且不落盘。
   - `packages/opencorvus/src/server/routes/session/execution.ts` 与 `packages/opencorvus/src/engine/upload-schema.ts`：在请求入口同步校验 `part.mime` / `attachment.mime`，非法媒体语法直接返回 HTTP `400`。
4. **`BY-08` & `CA-07` 后端（回退预览令牌绑定单路径磁盘状态与逐文件操作类型）**
   - `packages/opencorvus/src/snapshot/checkpoint.ts`：导出 `observePathState(filePath)` 返回确定性磁盘观察指纹（区分缺失、常规小文件 `{ kind: "file", hash, baseName, mode }`、超大或非常规条目 stat 指纹）。
   - `packages/opencorvus/src/session/rewind.ts`：
     - `planRewind` 对每个受影响路径采集 `observePathState` 并纳入 `previewToken` 哈希（`applyRewindPlan` 在文件锁内通过 `verify()` 复算），确保同路径人工改写立即令旧 `previewToken` 失效并报 `409 RewindPreviewStaleError`，而获取新预览或无令牌直接调用仍完整保留安全部分回退语义。
     - 在 `SessionRewind.ResultSchema` 与 `planRewind` 返回中增加可选单源字段 `affectedFileOperations: Array<{ path: string; operation: "delete" | "restore" | "recreate" }>`，直接由 `firstByKey` 与 `observePathState` 推导。
5. **`BZ-01` & `BZ-02`（`apply_patch` 跳过无变更写盘与真实重命名差异/摘要）**
   - `packages/opencorvus/src/tool/text-change.ts`：`toolTextChange`、`inlinePatch`、`replacementPatch` 支持可选 `newFile?: string`，使移动文件生成真实 `--- <old>` / `+++ <movePath>` 差异头。
   - `packages/opencorvus/src/tool/apply_patch.ts`：
     - 对无 `Move to` 且目标字节与原字节完全一致（`oldBytes.equals(submittedBytes)`）的 `Update File` 分支跳过落盘、格式化、检查点、监听事件与结果清单；若整份补丁零有效变更，则返回明确的 `"No changes to apply."` 且不修改文件 inode/mtime。
     - 对 `move` 分支传入 `change.movePath` 生成双路径差异头，并将摘要行格式更新为 `R <oldRel> -> <newRel>`；同步更新洁净存量测试 `packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts:562`。

### Wave 157 — Overlay Web UI 根因优化（10 项 `[CLEAN]` 缺陷，零触碰脏文件）

1. **`CA-01`（侧聊删除取消恢复触发按钮焦点）**：`SideChatPanel.tsx` 与 `SideChatPanel.session.tsx` 绑定删除按钮引用并在弹窗回调区分“已删除”与“取消/失败”：取消或失败且仍归属当前侧聊时将焦点归还触发删除按钮，删除成功沿用选择器/新建按钮。
2. **`CA-02`（Git 暂存后滚入视口再恢复焦点）**：`changes-controller.ts` 的 `focusUsable` 先将目标行滚入最近滚动容器视口（若被粘性表头遮挡则居中滚动）并验证与滚动视口相交后再聚焦。
3. **`CA-03`（Git 暂存当前审阅文件同步预览与焦点）**：`changes-controller.ts` -> `ChangesPanel.tsx` -> `file-changes-model.tsx` 传递最近一次单文件索引移动意图（`path`、`sourceScope`、`targetScope`、`revision`）；若用户正审阅该原行且刷新期间未手动改选，选择协调效应自动追踪至目标分组的新行，避免预览跳回首行与焦点分裂；操作非选中行时维持原预览不变。
4. **`CA-07`（回退确认显式标示删除文件）**：`packages/overlay/src/services/rewind.ts` 消费后端 `affectedFileOperations`，复用已有双语键 `common.delete`（`"Delete"` / `"删除"`），为每个待删除文件标明 `• <path> (Delete)` / `• <path> (删除)` 并在摘要末尾标出待删除文件数，不改动已脏 `i18n/*.json`。
5. **`CB-01`（代码产物查找/替换窄栏高度与独立滚动）**：`messages.07-tables-charts-diff.css` 与 `workspace.03b-editor-code.css` 移除破坏性的 `.msg-artifact-code .cm-panels:has(.cm-search) { max-height: none; overflow-y: visible }` 覆盖，查找面板打开时为 `.msg-artifact-code:has(.cm-search)` 提供充足阅读高度（`min-height: calc(360px * var(--ui-scale))`），约束 `.cm-panels:has(.cm-search)` 独立滚动并保留至少 `88px` 源码可视区，同时限制窄栏替换播报高度。
6. **`CB-02`（表格工具栏按钮组允许换行）**：`messages.06-artifact-shell.css` 将 `.msg-artifact-table__toolbar-actions` 改为 `display: flex; flex-wrap: wrap; max-width: 100%; min-width: 0;`，使过滤状态下“+ 添加行”完整换行显示且焦点框不被裁切。
7. **`CB-04`（前景菜单打开时即时收起并抑制背景悬停提示）**：`Tooltip.tsx` 与 `TitlebarMenubar.controller.ts` 建立统一前景层抑制协作——当标题栏菜单打开或焦点进入 `[role="menu"]`/`[role="dialog"]`/`[role="alertdialog"]` 时立即关闭位于该前景层之外的背景提示并阻止悬停重新弹出，关闭菜单后自动恢复。
8. **`CB-05`（内嵌浏览器预览面板支持 `Ctrl +/-/0` 缩放快捷键）**：`BrowserPreviewPanel.core.ts` / `BrowserPreviewPanel.tsx` 在内嵌网页预览处于激活且事件源于该面板时，用现有 `zoomIntent(event)` 捕获 `Ctrl/Cmd` + `+`/`-`/`0` 并路由至 `adjustWebZoom` / `resetWebZoom`，令按钮标注的快捷键实机生效。
9. **`CB-06`（重置缩放禁用时迁移焦点至相邻可用按钮）**：`BrowserPreviewPanel.tsx` 的 `browser-preview-zoom-reset` 按钮在本身持有焦点并触发重置变禁用后，微任务迁移焦点至相邻可用的 `browser-preview-zoom-in` / `browser-preview-zoom-out` 按钮。
10. **`CB-07`（图表单序列散点高对比度主题色）**：`inline-vega-view.ts` 的 `artifactVegaConfig` 为未显式着色的单序列 `mark` / `point` / `circle` / `square` 提供主题感知前景色 `theme.accent` 与 `opacity: 0.9`（置于 `defaults` 由 `vega.mergeConfig(defaults, source)` 合并，完整保留作者显式 `color` 编码与配置覆盖），使暗/亮背景对比度均提升至 `>10:1`。

---

## 三、验证与交付记录

### 提交清单
- **Wave 156（后端 8 项 `[CLEAN]` 修复 + `CA-07` 后端逐文件操作元数据）**：`ebf1c03df`（`ebf1c03dff6e9ebdf0168b2029d60de33d750b3f`，16 files changed, +800 / -55）。
- **Wave 157（Overlay Web UI 10 项 `[CLEAN]` 修复，零触碰并行脏文件）**：`d2a35233b`（`d2a35233b6e5f19b4102d2e620e04b9067081f32`，13 files changed, +293 / -35）。

### 后端与构建门禁结果
- **聚焦正向契约与存量回归测试**：`bun test --timeout 60000 packages/opencorvus/test/round19-wave156-astra-remediation.test.ts packages/opencorvus/test/attachment-media-identity.test.ts packages/opencorvus/test/round16-wave150-astra-remediation.test.ts packages/opencorvus/test/round32-sandbox-rewind-hardening.test.ts packages/opencorvus/test/sota-harness-context-parallel-patch.test.ts` -> **36 pass / 0 fail（260 项断言）**。
- **模块拓扑检查**：`bun run check:module-topology` -> `ok`（2,142 modules，12,542 static edges，static cycles `0`，server cycles including literal imports `0`，11 clean imports passed）。
- **后端类型检查**：`bun run --cwd packages/opencorvus typecheck` -> `tsc --noEmit` exit `0`。
- **Overlay 构建与静态门禁**：
  - `bun run --cwd packages/overlay typecheck` -> exit `0`。
  - `bun run --cwd packages/overlay check:i18n` -> `ok (2 locales, 6052 top-level keys)`。
  - `bun run --cwd packages/overlay check:css-tokens` -> 本轮触及的全部样式文件零报错（仅 3 份无关并行文件存在既有未解析 token 报错，本轮未触碰）。
  - `bun run --cwd packages/overlay build` -> `vite build` + `check:renderer-surface` 均通过（exit `0`）。

### 可见 Chromium 实机复验（端口 `18555` / 流式模拟 `18565`，`headless: false`，Node.js Playwright）
- 复验结果：**11/11 项检查全部通过（`allPassed: true`）**，`pageErrors: []`，结束端口核验 **`18555:true 18565:true`**。
- 人工视觉查验的 10 张实机截图（位于会话 scratch `r19-verify/shots/`）：
  1. `01-cb04-view-menu-no-tooltip.png`（`CB-04`）：悬停 `#chatViewTitle` 触发提示后按 `Alt+V` 打开视图菜单，背景提示立即收起（`tooltipCount: 0`），`Zoom... 100%` 完整无遮挡。
  2. `02-ca01-sidechat-cancel-focus.png`（`CA-01`）：侧聊删除弹窗按 `Escape` 与点击 `Cancel` 取消后，焦点均精准回落至 `[data-ui="side-chat-delete"]` 且可见清晰焦点环。
  3. `03-ca07-rewind-delete-en.png`（`CA-07` `en-US`）：回退确认弹窗明确标示 `• result-A.md (Delete)` 与 `(Delete: 1)`。
  4. `04-ca02-ca03-git-stage-sync.png`（`CA-02` & `CA-03`）：`300px` 窄侧栏滚动至底后暂存 `变更测试.md`，列表自动将目标行滚入视口（`btnRect: 528..548` 位于 `listRect: 491..610` 内，避开 `30.55px` 粘性表头）且右侧预览同步跟踪至 `变更测试.md (+2 -1)`。
  5. `05-cb02-csv-table-wrap.png`（`CB-02`）：`sales.csv` 在 `300px` 侧栏输入 `Seattle` 筛选后，`+ Add row` 自动换行至第二行（`btnRight: 882 <= dockRight: 1092`），焦点框与文案零裁切。
  6. `06-cb05-cb06-browser-zoom-focus.png`（`CB-05` & `CB-06`）：内嵌预览面板聚焦下 `Ctrl+Minus`（`110% -> 100%`）与 `Ctrl+Equal`（`100% -> 110%`）生效；按 `Enter` 激活 `110%` 重置为 `100%` 禁用后，焦点平滑迁移至相邻可用的 `[data-ui="browser-preview-zoom-in"]`。
  7. `07-cb01-code-find-replace-300px.png`（`CB-01`）：`300px` 窄侧栏代码产物打开查找/替换并完成一次替换后，源码区保留 `112px` 可读可视高度（高亮第 2 行下一处匹配），且 `Replace` 与 `Replace all` 按钮均完整露出并可真实指针命中。
  8. `08-cb07-chart-light.png`（`CB-07` 亮色）：无 `color` 编码的单序列散点呈现主题高对比深墨色（`rgb(24, 24, 27)` @ `0.9`，实测对比度 **`13.35:1`**）。
  9. `09-cb07-chart-dark.png`（`CB-07` 暗色）：同图表在暗色主题下呈现主题高对比浅亮色（`rgb(244, 244, 245)` @ `0.9`，实测对比度 **`13.05:1`**）。
  10. `10-ca07-rewind-delete-zh.png`（`CA-07` `zh-CN`）：切换简体中文后回退确认弹窗明确显示 `(删除: 1)` 与 `• result-A.md (删除)`。

### 如实延后项（共 6 项 `[DIRTY-OVERLAP]`，1 项并发已修）
- `BY-01`（P1）：中间态工作树删除缺陷已由并行提交解决，并经 Astra 冷重启实机验证自愈。
- `BY-06`（P2）：需修改当前存在并行改动的 `packages/opencorvus/src/acp/agent-prompt.ts`，本轮不触碰脏文件。
- `CA-04`（Low）：需修改当前存在并行改动的 `packages/overlay/src/components/ArtifactSpace.gallery.ts`。
- `CA-05`、`CA-06`（Medium）：需修改当前存在并行改动的 `packages/overlay/src/components/DiffView.tsx`。
- `CA-08`（Low）：需修改当前存在并行改动的 `packages/overlay/src/i18n/en-US.json`。
- `CB-03`（Medium）：需修改当前存在并行改动的 `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css` 与 `univer-spreadsheet-adapter.js`。


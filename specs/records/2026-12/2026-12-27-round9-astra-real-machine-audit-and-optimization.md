# Round 9 Astra 实机深度审计与源码优化方案

- **日期**：2026-12-27
- **审计轮次**：Round 9（4 路独立只读 Astra 切片 `AE` / `AF` / `AG` / `AH` + 7 项 Round 7/8 已解锁遗留项复核）
- **审计基线与共享并发进展**：起始提交 `51abb0d57`，审计期间共享工作区并行推进至 `f18bee6dc`；实施前已按实时 `git status --short` 完成逐文件零碰撞筛选
- **隔离审计端口**：`18311`（Slice AE）、`18312`（Slice AF）、`18313`（Slice AG）、`18314`（Slice AH），全部已核验 `0 LISTENING`；本轮修复后可见 Chromium 实机验收端口：`18315`

---

## Recall（实施前完整上下文、证据与硬约束）

### 1. 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束（`AGENTS.md`）
1. **先调查与落盘方案，再改代码**：全部改动须先完成源码、全仓调用点与共性横向审计，方案写入 `specs/records/2026-12/` 后再实施。
2. **单一事实来源**：禁止 fallback、双读写、过渡层、显式 `any` 或 TypeScript 抑制；共享校验（如渠道端口冲突、AES 密钥校验、公开基址校验、内存检索文本规范化、MCP 标识符投影、SSE 跨块折叠）只维护一份事实来源。
3. **共性横向审计**：
   - 调度/队列/唤醒问题（`AE-01`）：已按 `session/inbox*.ts` 与 `session/prompt/owner*.ts` 完成横向影响面核对；因并行任务正在活跃修改该组文件，本轮严格避让不交叉覆盖，完整记录现场证据待并合后复验。
   - 渠道接收状态修改（`AF-04`）：横向扫描全部 8 个渠道适配器（`dingtalk`、`msteams`、`feishu`、`wecom`、`line`、`whatsapp`、`googlechat`、`mattermost`）的 `admit(...)` 调用点，确认仅 `dingtalk.ts` 与 `msteams.ts` 通过 `ListenerOwner` 的 `prepare` 回调在 `handler(message)` 成功前提前修改回复目标状态；修复统一收归 `ListenerOwner` 与适配器提交时机。
   - 全文检索派生索引投影（`AF-10` / `AF-11`）：横向覆盖全部 4 处派生 FTS5 索引（`memory_fts`、`memory_rollout_fts`、`conversation_user_fts`、`artifact_space_fts`）及 `storage/derived-index.ts` 版本化自动重建契约，确保已有用户数据库零清库自动升级。
   - 用量账本写入与汇总（`AF-01`）：横向覆盖 `UsageLedger.record` 写入入口、`UsageStats` 汇总与 `/global/usage` 全周期返回契约，前置拦截非法负数/非有限/非安全整数，同时防御性保护历史库读取不发生全周期 500。
4. **正向契约测试与可见 Chromium 视觉验收**：
   - 非 UI 改动仅编写聚焦正向契约测试，禁止负向断言测试；
   - 严禁编写、修改或运行任何 UI 自动化测试（DOM/组件/Playwright 断言/快照基线）；
   - UI 改动必须通过独立端口 `18315` 启动真实服务与可见 Chromium（`headless: false`，Node.js Playwright），通过 `read_file` 人工逐张复核全部验证截图，结束后停止隔离进程并确认 `18315` 端口 `LISTENING = 0`。
5. **共享工作区并发安全**：严格跳过并行任务当前持有的 15 个脏文件；严禁 `git reset`、`git clean`、`--no-verify`、rebase 或新建分支/工作树；结束前分 Phase A / B / C 精确提交、拉取合并 `origin/main` 并自动推送。

### 3. 四路 Astra 实机只读审计取证摘要

| 切片 | 审计范围与规模 | 隔离清理 | 确认缺陷与已解锁复核 |
|---|---|---|---|
| **Slice AE**（`18311`） | 573 次 HTTP、51 次 Bun、55 次 SQLite、9 次 Git、1 次冷重启（[ae/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r9-astra/ae/report.md)） | `18311` 0 LISTENING | **10 项**（P1 × 1、P2 × 5、P3 × 4），复现 `Y-13`（`AE-07`）与 `U-18`（`AE-08`） |
| **Slice AF**（`18312`） | 683 次 HTTP、56 次 CLI、201 次 Bun、45 次 SQLite、4 次冷重启（[af/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r9-astra/af/report.md)） | `18312` 0 LISTENING | **12 项新缺陷**（P1 × 1、P2 × 10、P3 × 1）+ 复现 **`V-05`**（P3，独立环境变量入口仍缺端口冲突校验） |
| **Slice AG**（`18313`） | 可见 Chromium 291 张截图 + DOM 测量，覆盖全部 16 类交互产物渲染器与 14 类工作区文件（[ag/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r9-astra/ag/report.md)） | `18313` 0 LISTENING | **9 项**（P2 × 7、P3 × 2，含 `AB-04` 复现为 `AG-01`）+ 1 项 Cytoscape 边标签诊断噪声 |
| **Slice AH**（`18314`） | 可见 Chromium 245 张截图 + DOM 测量，覆盖看板、Git/文件树、侧聊与全部干净设置面（[ah/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r9-astra/ah/report.md)） | `18314` 0 LISTENING | **8 项新缺陷**（P2 × 6、P3 × 2）+ 复现 `AA-05`、`AB-06`、`AB-07` |

> 主 Agent 已通过 `read_file` 人工复核 12 张核心原始证据图：`ag/shots/{en-invalid,en-long-stack,en-pptx-find,en-timeline-fit,en-vega-idle,zh-pdf-details}.png` 与 `ah/shots/{zh-branch-menu,en-appearance4,en-skills-typed,en-market4,en-skills4,en-year-focus}.png`。

---

## 本轮实施范围与分阶段计划（共 33 项零碰撞根治，10 项并行暂缓）

### Phase A：后端 / 协议 / 渠道 / CLI / OpenAPI（17 项零碰撞修复）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AE-02` | P2 | `file/paths.ts`、`file/index.ts`、`file/read.ts` | 在调用 `path.basename` 之前按原始相对路径字面分量校验，拒绝 Windows 盘符前缀（`^[A-Za-z]:`）与含冒号分量，统一返回 `400 FileInvalidPathError` |
| `AE-04` | P2 | `server/routes/session/events.ts` | `harness/stream` 的 HTTP 查询参数 `afterSeq` 复用严格十进制 `HttpEventCursor`，拒绝 `0x2`、`1.0`、`1e0` |
| `AE-05` | P2 | `file/paths.ts`、`file/index.ts` | 校验路径单分量最大长度（255）并在 `mkdir`/`writeFile`/`rename` 捕获 `ENAMETOOLONG` 转换为 `400 FileInvalidPathError` |
| `AE-06` | P2 | `storage/attachment-names.ts` | `parseValidMimeType` 按大小写不敏感集合拒绝重复媒体参数（如双 `charset`），单一事实来源直接阻断矛盾编码发布 |
| `AE-07` (`Y-13`) | P3 | `server/routes/mission.ts` | `/dispatch` 与 `/wake` 的 400 响应统一使用 `badRequestOrNamedErrorResponse` 声明 `MissingModelConfigError` |
| `V-05` | P3 | `channel-config/src/resolve.ts`、`channel-config/src/index.ts`、`config/model-reference-validation.ts`、`channel-runtime/src/registry.ts` | 将 webhook 主机/端口冲突检测抽为 `channel-config` 单一事实来源，项目配置与独立 `registerAdapters` 共用同一判定（保留端口 `0` 动态分配语义） |
| `AF-01` | P1 | `usage/index.ts` | `UsageLedger.record` 入账事务前严格校验非负安全整数 token、有限非负 `costUSD` 与合法 `occurredAt`；`UsageStats` 读取历史坏账时安全归一化避免全周期 500 |
| `AF-02` | P2 | `session/snapshot-transfer.ts`、`cli/execution/export.ts` | 导出按唯一 `artifactID` 去重拉取；`collectSnapshotAttachmentReferences` 保留多展示部件合法性校验并独立检查重复/孤儿产物 |
| `AF-03` | P2 | `mcp/identity.ts`、`config/model-reference-validation.ts` | 从 `mcp/identity.ts` 导出共享 `sanitizeMcpRuntimeIdentifier` 与服务端名碰撞检测，在配置验证阶段即阻断折算后同名的双 MCP 服务（如 `af_one` 与 `af.one`），保护 `/command` 永不因配置合法却投影冲突而 500 |
| `AF-04` | P2 | `channel-runtime/src/adapters/listener-owner.ts`、`adapters/dingtalk.ts`、`adapters/msteams.ts` | `ListenerOwner.admit` 仅在 `handler(message)` 成功接纳后才提交 `onAccepted` 副作用，避免 409 冲突或拒绝消息覆盖有效回复地址；钉钉按过期时间/有效性防过期旧地址覆盖新地址 |
| `AF-05` | P2 | `channel-config/src/resolve.ts`、`channel-config/src/index.ts`、`channel-runtime/src/adapters/callback-crypto.ts`、`adapters/{wecom,dingtalk}.ts` | 在 `channel-config` 统一校验企微/钉钉 `encodingAesKey`（严格 43 位 Base64 且解码为 32 字节），配置与启动注册阶段即报字段级诊断且不泄露密钥原文 |
| `AF-06` | P2 | `channel-runtime/src/adapters/wecom.ts` | 用受限 XML 元素读取器替代脆弱正则 `pick`，正确解码标准/数字 XML 实体并拼接相邻文本与分段 `<![CDATA[...]]>` |
| `AF-07` | P2 | `channel-runtime/src/adapters/feishu.ts`、`adapters/dingtalk.ts` | 解析前严格验证嵌套字段类型为字符串，结构错误返回稳定 JSON `400` 而非未捕获 `TypeError` HTML 500；飞书对空/空白 `root_id` 视为缺省以正确落到 `parent_id` |
| `AF-08` | P2 | `channel/attachment.ts`、`config/model-reference-validation.ts` | 统一公开基址校验拒绝带查询串/片段（`?` / `#`）的基址，并通过 `URL` 路径段规范拼接附件地址 |
| `AF-09` | P2 | `channel-config/src/delivery.ts`、`channel/ingress/delivery.ts` | `polishText` 仅在副本判空，不再剥离首行缩进（保护 Markdown 缩进代码块）与行尾双空格硬换行，并保留语义空行 |
| `AF-10` / `AF-11` | P2 × 2 | `memory/search-text.ts`、`storage/derived-index.ts`、`test/wave19-database-v23-mcp-app.test.ts` | `memoryIndexTextV1` 统一将 `\0` 映射为空格并执行 `NFC` 规范化，同时更新 `memorySourceExcerpt` 按原 UTF-16 簇精准映射回原文偏移；递增 `memory_fts` / `memory_rollout_fts` 派生索引版本号触发自动无损重建 |
| `AF-12` | P3 | `transport-protocol/src/stream-event.ts`、`transport-protocol/src/stream-socket.ts` | 在传输协议层统一跨块折叠 SSE `id:` 与 `retry:` 元数据并传递至下一个数据事件，与 SDK SSE 解析器保持一致 |

### Phase B：Overlay 界面与交互体验（16 项零碰撞修复，零修改脏 `i18n/*.json`）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AG-02` | P2 | `FileEditorPane.header.tsx`、`styles/surfaces/workspace.02-editor-shell.css` | 窄/矮面板中单行截断面包屑路径并保留完整 `title` 与复制入口；为 `.file-editor-body` 留出最小可用高度 |
| `AG-03` | P2 | `OfficePreview.tsx`、`OfficePreview.css` | 为 `.office-preview__stage` 设定最小可见高度并在高度不足时允许 `.office-preview` 垂直滚动，避免窄分屏 + 查找时幻灯片区塌缩至 16px |
| `AG-04` | P3 | `PdfPreview.controller.tsx`、`PdfPreview.view.tsx` | 区分网络读取失败（`file_editor.load_failed_hint`）与 PDF.js 解析/绘制失败（复用现有 `chat.artifacts.render_failed` + `chat.artifacts.render_failed_hint`） |
| `AG-05` | P2 | `InteractiveArtifactPart.tsx`、`services/right-dock-artifact.ts`、`app/bindings.ts`、`app/dock.ts` | 显式点击 `Focus` 时将键盘焦点真正移入右侧栏已展开的产物视图；点击 `Return inline` 后在行内实例挂载完成时将焦点恢复至行内展开按钮 |
| `AG-06` | P2 | `TimelineArtifact.tsx`、`services/artifact-timeline.ts` | 窄栏自适应窗口额外预留时间轴左边界刻度标签宽度，防止上下轴唯一月份（`Jan` / `1月`）在左边缘被裁切 |
| `AG-07` | P2 | `CandlestickArtifact.tsx` | 为 K 线图容器提供 `tabIndex={0}`、`role="region"` 与 `ArrowLeft`/`ArrowRight`/`Home`/`End` 键盘浏览，共用实时 OHLC 读数区 |
| `AG-08` | P3 | `interactive-artifact/vega-embed.css` | 静止态移除 `opacity: var(--ui-opacity-faint)` 淡化，保持两种主题默认图形对比度 `>= 3:1` |
| `AG-09` | P2 | `SpreadsheetArtifact.tsx`、`univer-spreadsheet-adapter.js` | 在只读/未主动交互状态下保持电子表格内部隐藏编辑器对被动焦点惰性，仅在用户真实指针或键盘进入容器时允许内部编辑器获取焦点，防止滚动经过即离屏劫持 Tab/Escape |
| `AG-diag` | 诊断 | `NetworkArtifact.tsx` | Cytoscape 边标签样式仅绑定 `edge[label]`，消除合法无标签边的重复控制台告警 |
| `AH-01` | P2 | `settings/NetworkPanel.tsx`、`settings/network-proxy-draft.ts` | 内存代理草稿键收敛为 `(authority.revision, projectDirectoryKey(directory))`，同项目内切换任务不再静默清空未保存的项目代理草稿 |
| `AH-02` | P2 | `styles/surfaces/changes.01-toolbar-commit.css`、`styles/surfaces/workspace.06-overflow-launcher.css` | `.changes-branch-menu` 约束 `grid-template-columns: minmax(0, 1fr)`、表单及条目 `min-width: 0`、提交按钮 `flex: 0 0 auto`，长分支名仅截断标签不顶出 `Create branch` 按钮 |
| `AH-03` | P2 | `FileExplorerPanel.copy-delete.ts`、`FileExplorerPanel.mutation-results.ts` | 删除前捕获源行及相邻存活路径，取消/Escape 回到原行，删除确认后落至相邻兄弟行、父目录或搜索框，不再落回 `BODY` |
| `AH-04` | P2 | `styles/surfaces/settings.11-appearance-market.css` | 窄设置内容区下将 `.appearance-theme-grid` 切换为单列紧凑卡片，确保 `Light`/`Dark`/`System` 名称完整可见 |
| `AH-05` | P2 | `styles/surfaces/settings.04-extensions-channels.css` | 窄设置区下 `.skill-market-search` 换行堆叠，确保搜索输入框始终具备完整可见输入宽度 |
| `AH-06` | P2 | `styles/surfaces/settings.08.01-squad-detail.css` | 窄设置区下堆叠专家团市场卡片图标与文案并允许链接按钮折行且 `max-width: 100%`，避免卡片内横向裁切 |
| `AH-07` | P3 | `styles/surfaces/settings.04-extensions-channels.css`、`styles/surfaces/settings.01-primitives.css` | `.extension-settings-actions` 允许收缩并约束 `max-width: 100%`，避免窄屏向左溢出被导航栏遮挡 |
| `AH-08` | P3 | `settings/UsagePanel.tsx`、`styles/surfaces/usage.{01-overview,04-activity,07-responsive}.css` | 窄屏下周期切换允许换行且默认激活项可见，图例允许换行不裁切 `Less` |

### 并行任务暂缓项（严格避让，不触碰脏文件）
- `AE-01`（`session/inbox*.ts`、`session/prompt/owner.ts`）、`AE-03`（`session/index.ts`、`routes/session/lifecycle.ts`、`query-schema.ts`）、`AE-08` (`U-18`) / `AE-09` / `AE-10`（`routes/attachment.ts`）、`AG-01` (`AB-04`)（`FileEditorPane.body.tsx`）、`AA-05`（`MissionCreateDialog.tsx`、`mission-create-model.tsx`）、`AB-06` / `AB-07`（`SideChatPanel*.tsx`、`side-chat.css`）。

---

## 验证结果与交付记录

### 1. Phase A 正向契约测试、数据库迁移与拓扑/类型检查
- **正向契约测试（3 个测试文件，`27 pass, 0 fail`）**：
  - `bun test packages/opencorvus/test/harness-round9-ae-af-astra-remediation.test.ts packages/channel-runtime/test/round9-af-channel-remediation.test.ts packages/opencorvus/test/memory/search-text.test.ts` -> **27 pass, 0 fail**（覆盖 `AE-02`/`AE-04`/`AE-05`/`AE-06`/`AE-07`/`V-05`/`AF-01`..`AF-12`，其中 `round9-af-channel-remediation.test.ts` 单独复验 **6 pass, 0 fail, 25 expect() calls**）。
- **数据库迁移与派生 FTS5 自动重建测试（`9 pass, 0 fail, 96 expect() calls`）**：
  - `bun test packages/opencorvus/test/wave19-database-v23-mcp-app.test.ts --timeout 30000` -> **9 pass, 0 fail**（验证 `memory_fts@v4-nfc-nul-safe` 与 `memory_rollout_fts@v2-nfc-nul-safe` 在不清空历史库的前提下无损自动重建）。
- **包/模块拓扑与租约检查**：
  - `bun run check:module-topology` -> PASS（2055 modules, 11922 static edges, 0 static cycles, 0 server cycles）。
  - `bun run check:package-topology` -> PASS（10 workspace packages, 0 cycles, `bun.lock` aligned）。
  - `bun run check:control-lease-owners` -> PASS（21 owners, 23 acquire sites, all declared）。
- **全受影响包类型检查**：
  - `packages/channel-config`（`tsc --noEmit`）、`packages/channel-runtime`（`tsgo --noEmit`）、`packages/transport-protocol`（`tsc --noEmit`）、`packages/opencorvus`（`tsc --noEmit`）全部 **0 错误通过**。

### 2. Phase B 构建门禁与 `18315` 隔离端口可见 Chromium 实机视觉复核
- **Overlay 构建与静态门禁**：
  - `bun run --cwd packages/overlay check:i18n` -> PASS（2 locales, 5913 top-level keys）。
  - `bun run --cwd packages/overlay check:css-tokens` -> PASS（所有语义令牌与对比度达标）。
  - `bun run --cwd packages/overlay typecheck` -> PASS（0 errors）。
  - `bun run --cwd packages/overlay build` -> PASS（`vite build` + `renderer public surface check passed`）。
- **隔离端口 `18315` 可见 Chromium（`headless: false`，Node.js Playwright）全量实机复验**：
  - 全程隔离 `OPENCORVUS_HOME` 与临时工作区，结束后验证 **`CLEANUP_18315_LISTENING=0`**，且 `18311`–`18315` 全部 `0 LISTENING`。
  - 主 Agent 已通过 `read_file` **人工逐张视觉复核全部 19 张实机截图**（位于会话 `scratch/r9-verify/shots/`）：
    - `01-ag09-sheet-visible.png`：只读电子表格（Univer）完整渲染且滚过表格后焦点保持于 `BODY`/安全态（`insideSpreadsheet: false`、`isContentEditable: false`），不再离屏劫持焦点（`AG-09`）。
    - `02-ag08-vega-idle-contrast.png`：Vega 菜单触发按钮静止态 `opacity: "1"`，深色模式下清晰可读（`AG-08`）。
    - `03-ag05-dock-focus.png` & `04-ag05-return-inline.png`：右侧停靠点击 `Focus` 后焦点落入 `#rightDock` 内部控件（`inRightDock: true`）；点击 `Return inline` 后焦点精确恢复至行内 `Open on right` 按钮（`inAnchor: true`）（`AG-05`）。
    - `05-ag06-timeline-280px.png`：280px 窄停靠栏 `Fit all` 后 `2025 Dec` 与 `2026 Jan` 时间轴刻度完整可见、无裁切文字（`AG-06`）。
    - `06-ag07-candlestick-keyboard.png`：K 线图键盘 `ArrowLeft × 3`（`Jan 12` -> `Jan 9`）与 `Home`（-> `Jan 1`）实时更新十字准线与 OHLC 读数（`AG-07`）。
    - `07-ag02-long-md-stack.png`：1280×720 @ 280px 上下分屏长文件名 Markdown 标题单行省略（`leafHeight: 16.5px`），正文编辑区保持可用高度（`bodyHeight: 120px`）（`AG-02`）。
    - `08-ag03-pptx-find-stack.png`：1280×720 @ 280px 上下分屏打开 `Find in document` 后 PPTX 预览舞台保持 `160px` 可见高度且支持滚动（`AG-03`）。
    - `09-ag04-broken-pdf.png` & `17-zh-ag04-broken-pdf-light.png`：损坏 PDF 在 `en-US` 深色显示 `Unable to display this content / Expand Details to inspect the cause.`，在 `zh-CN` 浅色显示 `无法显示此交付内容 / 请展开详情查看具体原因。`，不再误报路径或访问权限（`AG-04`）。
    - `10-ah02-long-branch-menu.png`：超长分支名在菜单内单行省略，`Create branch` 按钮完全留在菜单边界内（`menuScrollWidth: 287 === menuClientWidth: 287`, `insideMenu: true`）（`AH-02`）。
    - `11-ah03-explorer-delete-focus.png`：删除 `demo.log` 取消时焦点回到原行 `demo.log`，确认删除后焦点精确落至存活兄弟 `keep.txt`（`afterConfirmInExplorer: true`），不再落回 `BODY`（`AH-03`）。
    - `12-ah01-network-proxy-draft.png`：同项目内从 `R9 Artifacts & Workbench` 切换至 `R9 Second Task` 后重进网络设置，未保存代理草稿 `http://127.0.0.1:18315/r9-unsaved-proxy` 完整保留（`AH-01`）。
    - `13-ah04-appearance-410.png`：410×720 窄屏外观页单列展示，`Light`（30.6px）/ `Dark`（29.4px）/ `System`（45.9px）标签完整可读（`AH-04`）。
    - `14a-ah07-skills-header-410.png` & `14b-ah05-skills-search-410.png`：410×720 窄屏技能页 `+ Install Skill` 与 `Reload` 约束在内容区内不与左栏重叠（`installBtnInside: true`）；技能市场搜索框堆叠布局保持完整可见输入宽度（`inputWidth: 82px`）（`AH-05` / `AH-07`）。
    - `15-ah06-market-410.png`：410×720 窄屏专家团市场卡片零横向溢出（`cardScrollWidth: 113 === cardClientWidth: 113`），两个链接按钮均完整在卡片内（`AH-06`）。
    - `16-ah08-usage-410.png`、`16b-ah08-usage-period-410.png`、`16c-ah08-usage-legend-410.png`：410×720 窄屏用量页周期切换（`Today`/`This week`/`This month`/`This year`）与刷新按钮换行不裁切，活跃度图例 `Less`/`More` 完整可见（`AH-08`）。
    - 控制台诊断：`cytoscapeEdgeWarnings: 0`（`AG-diag` 彻底消除）。

### 3. 提交记录
- **Phase A（后端 / 协议 / 渠道 / CLI / OpenAPI / 正向契约测试）**：`c8bacb93b`（24 个文件；其中 `packages/opencorvus/src/file/paths.ts` 的 `AE-02`/`AE-05` 改动已先由共享主线 `fdad47833` 完整合入 `HEAD`）。
- **Phase B（Overlay UI 与交互体验修复）**：`5fede5040`（22 个干净 Overlay 文件，零触碰并行脏 `i18n/*.json`）。
- **Phase C（Round 9 规格方案、验证台账与索引更新）**：本提交。

# `v0.3.6`（`bfc3f8d13`）第十一轮安全边界实测、多模态附件、侧边对话与分屏、交互终端、Git 流式提交、引用/搜索/资源管理器增删改及遥测弹层端到端验证方案

## Recall

- **用户原始要求**：「再次进行一次测试」（第 11 轮深度端到端真实 OpenAI 与可见桌面端 GUI 验证）。
- **验证基线**：
  - 当前 `HEAD`：`bfc3f8d13`（已包含第 10 轮修复 `e47807f4d` 与刚刚落地的 `5bd7a4fc8` 多操作系统 SSRF/桌面宿主/沙盒/文件/存储/电脑操作安全边界全面加固）。
  - `5bd7a4fc8` 对应深度安全测试套件已实跑通过：`packages/opencorvus/test/security/multi-os-comprehensive-deep.test.ts`（`8 pass / 0 fail / 326 expect() calls`）与 `packages/overlay/test/browser-open-url-transport.test.ts`（`7 pass / 0 fail / 16 expect() calls`）。
- **验收指标**：
  1. 重新构建 `packages/overlay` 使 `/ui` 运行 `bfc3f8d13` 最新产物，并在完全隔离环境（独立 `OPENCORVUS_HOME`、独立端口 `127.0.0.1:15859`、独立 Git 仓库 `gui-e2e-r11-repo`、真实 `openai/gpt-6.1-sol` 模型）中以 Node.js Playwright 可见桌面窗口（`headless: false`，`1440×900`）覆盖前 10 轮尚未端到端覆盖的 6 大高价值产品主链路。
  2. 全流程实现 **0 Console Error（控制台错误）、0 Page Error（页面未捕获异常）、0 预期外 HTTP（Hypertext Transfer Protocol，超文本传输协议）4xx/5xx 失败响应**（安全边界负向探测显式预期的 `400`/`403` 除外，并单独核验其精确错误契约）。
  3. 逐张人工视觉复核全部关键节点可见桌面截图；发现任何前端、后端、终端、Git、多模态附件、侧边对话或布局缺陷立即深挖根因、修复并重新实测验证。
  4. 验证完成后关闭隔离服务进程，回填实测证据、运行仓库治理检查，仅提交本轮变更并自动推送至 `origin/main`。
- **硬约束**：
  - 遵守 `AGENTS.md`：禁止 UI（User Interface，用户界面）自动化测试框架、禁止无头模式替代可见桌面视觉复核、禁止凭据进入日志/规格/提交、禁止 `--no-verify`/rebase/force push、禁止触碰宿主常驻服务。
  - 隔离真实 Provider 验收同步复制 `auth.json`（剥离 `refresh` 令牌）与 `models.json`，启动前验证 Provider 连通、目标模型已投影、实际请求模型一致。
- **已读资料与全仓搜索结果**：
  - 已审查 `5bd7a4fc8` 规格与提交差异（含 `BrowserComputerPanel.tsx`、`tauri-transport.ts`、`file/read.ts`、`file/indexing.ts`、`server/cors.ts` 等）。
  - 已审查本轮覆盖组件源码：`SideChatPanel.tsx`、`terminal/views.tsx`、`VcsCommitForm.tsx`、`GitDrawers.tsx`、`ConversationSearchDialog.tsx`、`ComposerMentionMenu.tsx`、`MailboxPanel.tsx`、`AppearancePanel.tsx`、`ChatComposer.tsx`。
- **委托记录**：无（未委托子代理）。

## 测试范围与 6 阶段计划

### 阶段 1：`5bd7a4fc8` 运行时 HTTP 安全边界实测 + 多模态附件上传与视觉预览（`ChatComposer` + `AttachmentPreview` + `ImagePreview`）
- 在运行中的隔离服务端实测 `5bd7a4fc8` 实时安全契约：跨站恶意 `Origin` 遭 CORS 拒绝、`GET /file/content` 拒绝空字节与路径穿越（返回规范 `400` 而非 `500`）、`Settings -> Browser & Desktop` 展示最新默认敏感应用黑名单。
- 通过对话输入框真实文件上传控件同时挂载 1 张合法 PNG 图像（含高对比度文字/色块特征）与 1 份 `.md` 文本附件，核验输入框附件芯片与计数提示，发送至真实 `openai/gpt-6.1-sol`，核验模型准确描述图片视觉特征与文档内容，并点击消息内图片/附件核验 `ImagePreview` 与右侧停靠栏预览渲染。

### 阶段 2：`SideChatPanel` 侧边对话分支 + `QuotationChip` 引用回主对话 + `RightDock` 双栏分屏与互换
- 在右侧停靠栏打开 `Side chat`，从主对话派生真实侧边分支对话并向 `openai/gpt-6.1-sol` 发送真实追问，核验侧边对话独立流式回复且不污染主对话。
- 点击侧边回复下的 **Quote in main** 按钮，核验主输入框上方出现 `QuotationChip` 引用卡片并可清除/使用。
- 打开两个右侧停靠栏面板/文件并触发 **Split（分屏）** 与 **Swap panes（互换分栏）**，核验双栏并排渲染与分割条布局无重叠或裁切。

### 阶段 3：真实 `TerminalPanel`（交互式 PTY / `xterm.js`）
- 打开右侧停靠栏 **Terminal** 面板，核验真实 PTY（Pseudo-Terminal，伪终端）会话在隔离 Git 项目目录成功连接并渲染提示符。
- 在终端内真实键入并执行命令（如 `echo R11_PTY_OK` 与 `git status --short`），核验实时输出回显正常、状态指示正确，并测试打开第二个终端标签页及关闭标签页。

### 阶段 4：真实 Git 变更审阅 + 流式 LLM 生成提交说明（`POST /vcs/commit-message/stream`）+ 真实提交 + 历史抽屉（`GitDrawers`）
- 让真实 OpenAI 修改项目 `src/inventory.ts` 并新增单测（产生真实未提交 Git 变更），核验 `bun test` 通过。
- 打开项目运行时 Git 提交表单（`VcsCommitForm` / 变更审阅区），点击 **Generate commit message** 触发真实流式 `openai/gpt-6.1-sol` 生成提交说明，随后执行真实 **Commit** 提交，展开 `GitDrawers` 的 **History** 抽屉核验新提交记录与磁盘 `git log -n 2` 完全一致。

### 阶段 5：`@` 文件引用菜单（`ComposerMentionMenu`）+ `/` 命令菜单（`CommandMenuSurface`）+ `ConversationSearchDialog` + `FileExplorerPanel` 文件增删改
- 在输入框键入 `@inv` 触发 `ComposerMentionMenu`，选中 `src/inventory.ts` 核验提及胶囊高亮并发送真实 OpenAI 问答回合。
- 键入 `/` 触发 `CommandMenuSurface` 命令菜单，视觉复核菜单列表与键盘取消。
- 打开 `ConversationSearchDialog` 搜索本轮关键词并点击命中项定位消息。
- 打开右侧停靠栏 **Explorer**（`FileExplorerPanel`），通过界面创建新文件 `docs/r11-note.md`、重命名为 `docs/r11-renamed.md` 并删除，每一步核验界面树与磁盘同步一致。

### 阶段 6：`FloatingStatusHud` 全部 3 个遥测弹层 + `MailboxPanel` + `ProblemsPanel` + `ProjectDeliveriesPanel` + 界面缩放比例（90% / 100% / 110%）视觉审计
- 依次点击底部 `FloatingStatusHud` 的 Activity、Token Usage 与 Context Meter 三个状态胶囊，逐张视觉复核弹层统计数据、缓存命中率、吞吐率与上下文分项占比条。
- 依次打开并视觉复核 `MailboxPanel`、`ProblemsPanel` 与 `ProjectDeliveriesPanel`（`Deliverables`）。
- 在 `Settings -> Appearance` 切换缩放比例（`90%` / `110%` / 恢复 `100%`）与主题（`Light` / `Dark`），核验整体排版、字体清晰度与零溢出。

## 实测结果与修复记录

### 一、各阶段真实运行与人工视觉复核结果

1. **基线加固提交 `5bd7a4fc8` 回归与实时 HTTP 安全边界实测**：
   - 深度安全单测全过：`packages/opencorvus/test/security/multi-os-comprehensive-deep.test.ts`（`8 pass / 0 fail / 326 expect() calls`）与 `packages/overlay/test/browser-open-url-transport.test.ts`（`7 pass / 0 fail / 16 expect() calls`）。
   - 隔离服务端（`127.0.0.1:15859`，`gui-e2e-r11-repo`，`openai/gpt-6.1-sol` 预检全绿）实测：`Origin: https://evil.example.com` 遭 `403` 拒绝且无 `Access-Control-Allow-Origin`；`GET /file/content` 对空字节路径（`src/inventory.ts\0.png`）与路径穿越（`../../../etc/passwd`）均规范返回 `400 FileInvalidPathError`；`GET /file` 对绝对路径返回 `400`；`/computer/health` 返回 `overall: "ok"`；`Settings -> Browser & Desktop` 展示最新默认敏感应用黑名单与 `Self-control protection: Always enforced`（人工复核 `r11-01-browser-desktop-5bd7a4fc8.png`）。
2. **阶段 1（多模态附件上传 + 视觉预览）**：
   - 通过 `input[data-ui="composer-file-input"]` 同步上传 240×120 红蓝双色 PNG（`split-signal-banner.png`）与 Markdown 附件（`r11-spec-note.md`），输入框渲染双附件芯片与计数（`Files 2/10 · Folders 0/3`，人工复核 `r11-02`）。
   - 发送给真实 `openai/gpt-6.1-sol` 后，模型准确识别图片左红右蓝并准确提取文档口令 `CORVUS-ORBIT-11` 与目标 SKU `WIDGET-A`（`R11_ATTACH_OK`，人工复核 `r11-03`）；点击消息内图片缩略图正常弹出 `ImagePreview` 居中预览模态窗（`240 × 120 px`、`- 100% +` 缩放栏，人工复核 `r11-04`）。
3. **阶段 2（`SideChatPanel` 侧边分支 + `QuotationChip` + `RightDock` 双栏分屏与互换）**：
   - 点击 `[data-ui="open-side-chat"]` 派生 `Side chat 1`（`> Reference history · 3 messages`），向真实 OpenAI 发送追问并流式获得回复（`The target SKU is WIDGET-A. R11_SIDECHAT_OK`，人工复核 `r11-05`）。
   - 点击 **Quote in main conversation** 后主输入框上方正确挂载 `Selected text` 引用卡片（人工复核 `r11-06`）。
   - 打开 `src/inventory.ts` 并触发 `[data-ui="right-dock-split-toggle"]` 与 `[data-ui="right-dock-split-swap"]`，确认代码编辑器与侧边对话分屏并排展示、互换与关闭均无异常（人工复核 `r11-07`）。
4. **阶段 3（真实交互式 `TerminalPanel` PTY / `xterm.js`）**：
   - 通过命令面板打开终端，Windows PowerShell PTY 在隔离仓库根目录实时连接（`data-status="running"`），真实键入执行 `echo R11_PTY_ALIVE_OK` 与 `git status --short` 均实时清晰回显（人工复核 `r11-08`）。
5. **阶段 4（真实 Git 变更审阅 + 流式 LLM 提交说明 + 真实提交 + `GitDrawers` 历史）**：
   - 真实 OpenAI 为 `src/inventory.ts` 新增 `reorderCostCents()` 并补充 `src/inventory.test.ts` 单测（`bun test` `2 pass / 0 fail`）。
   - 打开右侧停靠栏 `Review -> Git` 子标签，展开 `Commit` 抽屉并点击 **AI generate**，真实 `openai/gpt-6.1-sol` 通过 `POST /vcs/commit-message/stream` 流式生成规范提交信息 **`feat: add inventory reorder cost calculation`**（人工复核 `r11-09b`）。
   - 点击 **Commit** 后执行真实 Git 提交（界面反馈 `Committed 44eaf68.`、`Working tree is clean.`），展开 **History** 抽屉完整展示 `44eaf68 feat: add inventory reorder cost calculation (HEAD -> main · Round11 Tester)`，与磁盘 `git log -n 3` 及空 `git status --short` 完全一致（人工复核 `r11-10b`）。
6. **阶段 5（`@` 提及菜单 + `ConversationSearchDialog` + `FileExplorerPanel` 增删改）**：
   - 打开 `Find in conversation` 搜索 `CORVUS-ORBIT-11`，精准命中 2 条消息（含附件摘录 `r11-spec-note.md` 与助手回复）并高亮跳转（人工复核 `r11-13`）。
   - 在 `FileExplorerPanel` 完成完整增删改闭环：创建 `src/r11-note.md`（自动打开编辑器）→ 右键重命名为 `src/r11-renamed.md` → 右键删除并确认（界面展示 `Deleted src/r11-renamed.md` 且磁盘同步清理，人工复核 `r11-14`、`r11-14b`）。
   - `@` 提及菜单测试中发现 **Bug #45**（已根因修复并复测通过，见下文）。
7. **阶段 6（`FloatingStatusHud` 3 遥测弹层 + `MailboxPanel` + `ProblemsPanel` + `ProjectDeliveriesPanel` + 110% 缩放）**：
   - 底部 `FloatingStatusHud` 三个状态胶囊（Activity `244 chars`、Token Usage `330 chars`、Context composition `2% · ~21.6K / 1.1M` 分项占比条与可展开类别）均正常弹出且数据一致（人工复核 `r11-15`）。
   - `MailboxPanel`（`Mailbox 0`，人工复核 `r11-16`）、`ProblemsPanel`（实时 TypeScript LSP 诊断 `ts(2307)` 与 `Send errors to chat` 按钮，人工复核 `r11-18`）、`ProjectDeliveriesPanel`（人工复核 `r11-19`）及 `Settings -> Appearance` `Comfortable`（110%）缩放与恢复（人工复核 `r11-17`）全部表现清晰无溢出。

### 二、发现与修复的缺陷（Bug #45）

1. **Bug #45（P1）：`PromptProfileResolver.searchCatalog` 未启用 `kind: "name"` 与 `{ requireWordEvidence: true }`，导致 `@` 专家团搜索产生大量散字符误命中**
   - **现象**：在聊天输入框输入 `@inv` 时，专家团搜索返回 3 个完全不含 `inv` 的内置专家团（`Advanced`、`Base`、`Research Studio`）；甚至输入无意义词 `@zzzz_no_match` 时仍返回 `Dynamic`、`Advanced`、`Base` 3 条误命中。
   - **根因**：`packages/opencorvus/src/expert-squad/prompt-profile-resolver/catalog.ts` 的 `searchCatalog` 调用 `scoreDiscoveryFields` 时未像对应市场检索 `packages/opencorvus/src/expert-squad/manager/market-catalog.ts`（`payloadMarketScore`）那样为 `id`/`name`/`display_label` 标注 `kind: "name"` 并传入 `{ requireWordEvidence: true }`，导致 `fuzzysort` 对长英文描述按跨词散落字母打分（如 `built-in advanced` 中的 `i`、`n`、`v`）并越过 `0.22` 阈值。
   - **修复**：在 `packages/opencorvus/src/expert-squad/prompt-profile-resolver/catalog.ts` 中将 `searchCatalog` 的 `scoreDiscoveryFields` 字段与选项与 `market-catalog.ts` 对齐（为 `id`/`name`/`display_label` 添加 `kind: "name"` 并启用 `{ requireWordEvidence: true }`）；在 `packages/opencorvus/test/expert-squad/catalog-index.test.ts` 新增正向契约测试验证前缀（`res`）、1 字符拼写容错（`reserch`）、精确名（`advanced`）与无词证噪声词（`inv`、`zzzz_no_match`）均返回精确结果。

### 三、最终验证门禁与复测证据

- **单元测试**：
  - `packages/opencorvus/test/capability/fuzzy.test.ts`：**7 pass / 0 fail**
  - `packages/opencorvus/test/expert-squad/catalog-index.test.ts`：**15 pass / 0 fail**
  - `packages/opencorvus/test/expert-squad/discovery-diagnostic.test.ts`：**6 pass / 0 fail**
  - `packages/opencorvus/test/expert-squad/market-discovery-chain.test.ts`：**14 pass / 0 fail**
  - `packages/opencorvus/test/server/passive-workspace-metadata.test.ts`：**4 pass / 0 fail**
  - `packages/opencorvus/test/server/expert-inventory-read-identity.test.ts`（`--timeout 30000`）：**4 pass / 0 fail**
- **可见桌面端 GUI 修复复测（`headless: false`，全程 0 Console Error / 0 Page Error / 0 HTTP >= 400）**：
  - `@zzzz_no_match` → `0` 条结果（`0` 专家团误命中）；`@inv` → `0` 专家团误命中；`@reserch` 与 `@res` 均精准命中 `Research Studio`（人工复核 `r11-20-bug45-mention-accurate.png`）。
- **静态检查与收尾**：`packages/opencorvus typecheck`、`check:architecture-index` 与 `docs:check` 全部通过；已关闭隔离服务端进程，确认无残留后台任务。

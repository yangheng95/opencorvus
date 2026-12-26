# OpenCorvus Harness 第八轮 Astra 实机深度审计（Slices Y–AB，端口 17911–17917，43 项确证缺陷 / 35 项零冲突根治）与源码优化交付方案

> **日期**：2026-12-27  
> **状态**：已完成代码实施、正向契约测试与可见有头 Chromium 视觉复验并分波次提交（Waves 112–114：`8fcbf22df`、`358d50eab`、`c2ae43b9e`）  
> **审计引擎**：主协调器架构裁决、源码根因核验与逐图人工视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，模型 `gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深度审计  
> **隔离端口**：审计端口 `17911`–`17914`、`17916`、`17921`–`17923`；修复后可见有头 Chromium 复验端口 `17915`（Overlay 桌面工作台）与 `17917`（公共官网 `packages/web`），全部端口已核验零监听残留（`LISTENING = 0`）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 硬约束与共享工作区隔离原则（`AGENTS.md`）
1. **先证据与方案，再改源码**：所有缺陷均由 4 路隔离实机审计（零仓内写入）+ 主协调器源码追踪及 24 张缺陷截图人工核验确证；对执行超时、目录热缓存校验、Mission（任务编排）失败态投影、Git 冲突与工作树状态收敛按共享机制做横向审计。
2. **单一事实来源**：严禁 fallback（后备路径）、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 类型抑制；所有跨层契约保持单一权威来源，不触碰数据库 OCV2 v1–v30 历史迁移。
3. **测试与 GUI（Graphical User Interface，图形用户界面）验收铁律**：
   - 非 UI（User Interface，用户界面）改动仅提供聚焦正向契约测试，禁止负向断言测试；
   - 严禁新增、修改或运行任何 UI 自动化测试（DOM（Document Object Model，文档对象模型）/组件测试、快照、Playwright 断言、像素基线）；
   - UI 改动必须通过 Node.js 启动可见有头 Chromium（`headless: false`）在隔离端口实机交互截图，并由主协调器通过 `read_file` 人工逐张复核。
4. **共享工作区并发隔离**：严格遵守精确文件写围栏，不触碰并行会话持有的脏文件、不覆盖并行规格记录 `2026-12-27-round8-astra-real-machine-audit-and-optimization.md`，所有代码与文档采用 `git commit --only` 精确路径提交，严禁 `git reset`、`git clean`、`git rebase`、`--force` 或 `--no-verify`。

### 3. 四路隔离 Astra 实机审计总览

| 切片 | 隔离端口 | 实机探针与规模 | 覆盖子系统 | 确证缺陷 | 并行脏文件隔离延后 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice Y** | `17911` / `17921` | 468 次 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、449 次流式模型请求、115 次 SQLite（嵌入式关系型数据库）只读查询、8 次数据库 CLI（Command-Line Interface，命令行界面）探针、3 次冷重启（0 残留） | 直接 Shell 执行截止时间、技能安装策略、全局/项目模型服务商移除、全局记忆整理与 Unicode（万国码）持久化、MCP（Model Context Protocol，模型上下文协议）实连与多项目冷恢复 | **7**（2 P1 / 3 P2 / 2 P3） | `Y-02`, `Y-03`, `Y-04`, `Y-05`*, `Y-07`（涉及并行修改的 `skill/manager.ts`、`provider/removal.ts`、`server/routes/global-memory.ts`；其中 `Y-05` 已由并行会话同步收敛） | **`Y-01`（P1）, `Y-06`（P3）**（2 项） |
| **Slice Z** | `17912` / `17922` | 349 次 HTTP 请求、64 次 CLI 调用、26 次 SQLite 查询、97 次浏览器/网页探针、69 次 Git 夹具验证、2 次冷重启（0 残留） | VCS（Version Control System，版本控制系统）写路由与冲突解析、CLI 参数/错误/导出契约、Windows 文件搜索与 Git 暂存路径、浏览器预览状态与证据一致性 | **8**（0 P1 / 6 P2 / 2 P3） | 无 | **`Z-01`–`Z-08` 全部根治**（8 项：6 P2 / 2 P3） |
| **Slice AA** | `17913` / `17923` | Node.js 可见有头 Chromium，**353 张 PNG 截图**（`en-US` 深色 + `zh-CN` 浅色，`1440×900` / `1280×720`）、17 个干净设置页签、37 个专家团、106 次流式请求、2 次断线重连（0 残留） | 删目录后热缓存准入、自定义斜杠命令、Mission/子任务失败态、前端资源版本漂移重试、SideChat（侧边对话）断线自愈、项目切换错误、专家团分页与长名溢出、MCP 编辑、内置技能检索、模型说明与预览错误详情 | **12**（3 P1 / 7 P2 / 2 P3） | `AA-02`（`ChatComposer.submission.ts` 脏）、`AA-09`*（`McpServers.tsx`/`mcp-controller.ts` 脏；并行会话已补单条删除）、`AA-10`（`en-US.json`/`zh-CN.json` 脏） | **`AA-01`（P1）, `AA-03`（P1）, `AA-04`–`AA-08`, `AA-11`, `AA-12`**（9 项：2 P1 / 5 P2 / 2 P3） |
| **Slice AB** | `17914`（Overlay） / `17916`（官网） | Node.js 可见有头 Chromium，**307 张 PNG 截图**（含官网 72 张矩阵截图与 623 条内链 HTTP 200 验证，0 残留） | 差异历史全文阅读器、分支切换中断对账、合并冲突文本解析、工作树删除与锁定计数、分屏表格高度与滚动归零（含遗留 `S-08`/`S-09`）、非法 UTF-8（8 位万国码转换格式）解码提示、资源管理器附件路径、快速打开去重与错误态、公共官网与 Starlight 文档主题/本地化一致性 | **16**（3 P1 / 10 P2 / 3 P3） | 无 | **`AB-01`–`AB-16` 全部根治**（16 项：3 P1 / 10 P2 / 3 P3） |
| **合计** | `17911–17917`, `17921–17923` | 817+ HTTP / 555 流式 / 141 SQLite / 72 CLI / 660 屏可见审计截图 | 全栈 Harness + Overlay + 公共官网实机深测 | **43 项（8 P1 / 26 P2 / 9 P3）** | **8 项**因共享工作区并行脏文件严格隔离延后（含 2 项并行已部分/全量落地） | **本轮零冲突根治 35 项（6 P1 / 21 P2 / 8 P3）** |

> 主协调器已通过 `read_file` 人工复核 24 张原始缺陷截图（Slice AA 11 张 + Slice AB 13 张），并在修复完成后通过 `read_file` 人工复核 17 张端口 `17915`/`17917` 可见有头 Chromium 复验截图。

### 4. 共性横向审计根因结论

1. **直接 Shell 执行截止时间脱节（`Y-01` P1）**：`session/shell-exec.ts` 虽经 `execution-deadline.ts` 创建 5 分钟 `deadline`，却未将 `deadline.signal` 绑定到直接子进程终止与失败执行轮次发布，致使超过 300 秒的命令仍正常完成。修复后将 `deadline.signal` 贯通至子进程中止链，统一输出部分缓冲并发布失败终态。
2. **热缓存项目目录完整性绕过与错误原因吞没（`AA-01` P1 + `AA-06` P2）**：`project/instance-admission.ts` 在实例缓存命中分支未调用 `assertDirectoryIntegrity`，导致磁盘目录已删除的项目仍可继续发起实时模型轮次；前端 `work-ledger-actions.ts` 将服务端 `ProjectDirectoryIntegrityError` 包装在 `new Error(..., { cause })` 中，而 `utils/project-directory-error.ts` 仅检查顶层 `instanceof ApiError`，使切换缺失目录时退化为模糊报错。修复后端缓存命中强制校验并驱逐失效实例，同时在前端实现防环 `cause` 链解包，确保本地化缺失目录提示直达界面。
3. **Mission 与子任务失败态投影缺口（`AA-03` P1）**：`mission/projection.ts` 与 `mission/board.ts` 未把最新回复失败（`latestTurnFailed`）映射至 `"attention"` 泳道，导致前端将失败的 Mission/子任务渲染为“待审查/就绪”。前后端统一消费 `latestTurnFailed` 与 `"attention"` 泳道，并在 `mission-card.tsx` 准确显示失败徽标与进度条。
4. **跨端路径分隔符、冲突状态与非文本判定分裂（`Z-03` P2 + `Z-04` P2 + `AB-03` P1 + `AB-07` P2 + `AB-09` P2）**：
   - `file/indexing.ts` 与 `file/ripgrep.ts` 统一返回 POSIX（Portable Operating System Interface，可移植操作系统接口）正斜杠 `/` 相对路径，消除 Windows `\` 在 Git 暂存与 Quick Open 去重中的双重身份；
   - `project/vcs-porcelain.ts` 抽离共享 `isStaged` 谓词排除 `kind === "u"` 未合并冲突条目；前端 `services/diff.ts` 支持解析 Git 合并冲突组合补丁（`diff --cc` / `@@@`），不再误判为非文本文件；
   - `file/contracts.ts` 与 `file/read.ts` 在 `File.Content` 增加精确 `decodeFailureEncoding`，使损坏 UTF-8 文件在前端呈现统一解码失败提示与原始文件下载按钮。
5. **公共官网与 Starlight 文档主题双源分裂（`AB-11` P2）**：公共页与文档页原本各用独立偏好读取与媒体查询样式，跨页切换丢失明暗选择。收敛为单一 `opencorvus.public-theme` 预渲染解析器（`packages/web/src/lib/public-theme.ts`），覆写 Starlight `ThemeProvider.astro` / `ThemeSelect.astro` 并统一 `custom.css` 的 `:root[data-theme="dark"]` 语义变量。

---

## 分波次源码优化与交付台账

### Wave 112 — 后端、CLI 与传输协议（提交 `8fcbf22df`，27 文件：25 改 + 2 新建测试）

| 缺陷编号 | 级别 | 根因修复与单一事实来源落点 |
| --- | --- | --- |
| **Y-01** | P1 | `session/shell-exec.ts`、`tool/execution-deadline.ts`：将 5 分钟 `deadline.signal` 接入直接 Shell 子进程终止链，超时即发布失败轮次并保留部分输出。 |
| **Y-06** | P3 | `memory/global-user-memory-facts.ts`：通过 `isWellFormed()` 拒绝孤立代理项，持久化后直接返回落库行回执，消除单次成功响应内自相矛盾。 |
| **Z-01** | P2 | `server/routes/vcs.ts`：对 VCS 写入 Schema 启用 `.strict()`，显式拒绝未支持字段（如 `amend`）返回 400 校验错误。 |
| **Z-02** | P2 | `cli/execution/run.ts`：创建会话前先校验 `--model` 语法，非法模型参数直接失败退出，不再遗留空会话污染 `--last`。 |
| **Z-03** | P2 | `file/indexing.ts`、`file/ripgrep.ts`、`test/{file-search-order,server/file-read-identity}.test.ts`：文件索引与检索接口统一输出 POSIX `/` 路径。 |
| **Z-04 / AB-03（后端）** | P2 / P1 | `project/vcs-porcelain.ts`：统一 `isStaged` 判定，将未解决合并冲突（`kind === "u"`）从已暂存计数中排除。 |
| **Z-05** | P2 | `browser-preview/{capture,target,verification-core}.ts`：目标不可达/失败时保留既有 `latestEvidenceIDs` 并保持可达性与证据摘要语义一致。 |
| **Z-06** | P2 | `cli/cmd/session.ts`：`session list --max-count` 严格校验 `1..200` 正整数范围，拒绝 0/负数/非整数。 |
| **Z-07** | P3 | `packages/transport-protocol/src/stream-contracts.ts`、`server/vcs-stream-error.ts`：提交说明流新增 `not_git`、`nothing_to_commit` 结构化错误事件码。 |
| **Z-08** | P3 | `cli/run-error.ts`：将 `export` 纳入 `FORMAT_JSON_COMMANDS`，保留 `--format json` 结构化错误输出。 |
| **AA-01** | P1 | `project/instance-admission.ts`：热缓存命中分支执行 `assertDirectoryIntegrity`，目录消失或非目录时立即驱逐缓存并拒绝执行。 |
| **AA-03（后端）** | P1 | `mission/{board,projection}.ts`：暴露 `latestTurnFailed` 并将最新轮次失败的 Mission/子任务归入 `"attention"` 泳道。 |
| **AA-12（后端）** | P3 | `server/web-embed-probe.ts`：剥离 Bun 运行时调试提示（`verbose: true`），只保留传输诊断信息。 |
| **AB-07（后端）** | P2 | `file/{contracts,read}.ts`、`test/file-text-admission.test.ts`：二进制回退响应区分非法 UTF-8 文本并携带 `decodeFailureEncoding: "UTF-8"`。 |
| **AB-13** | P2 | `project/vcs-diff.ts`：容忍 `--numstat` / `--unified` 期间消失或重命名的未跟踪文件，保留其余有效差异。 |

- **新增正向契约测试**：`packages/opencorvus/test/wave112-astra.test.ts`、`packages/transport-protocol/test/round8-stream-contracts.test.ts`。

### Wave 113 — Overlay 桌面工作台（提交 `358d50eab`，44 文件：42 改 + 2 新建；零修改 `i18n/*.json`，零 UI 自动化测试）

| 缺陷编号 | 级别 | 根因修复与单一事实来源落点 |
| --- | --- | --- |
| **AA-03（前端）** | P1 | `components/mission-card.tsx`、`components/ui/Badge.tsx`、`services/{mission,mission-board}.ts`、`styles/primitives/badge.css`：消费 `latestTurnFailed` 与 `"attention"` 泳道，准确渲染失败徽标与进度条。 |
| **AA-04** | P2 | `utils/bundle-drift.ts`（新建）、`components/ConfigPanels.tsx`、`app/OverlayRoot.tsx`：基于 `parse5` 识别前端静态脚本版本漂移与陈旧分片导入失败，引导用户安全刷新页面。 |
| **AA-05** | P2 | `components/SideChatPanel.session.tsx`：断线或服务重启后执行有界退避自动重试列表刷新，恢复即清除陈旧错误。 |
| **AA-06** | P2 | `utils/project-directory-error.ts`、`components/ProjectLedgerGroup.tsx`：防环解包错误 `cause` 链识别 `ProjectDirectoryIntegrityError`，展示本地化缺失目录提示对话框。 |
| **AA-07** | P2 | `app/expert-catalog.ts`、`services/composer-expert-squad-catalog.ts`、`components/{ChatComposer*,ComposerMentionMenu,ComposerReferenceSelector,MissionCreateDialog}.tsx`：补齐游标分页与“加载更多”，突破 20 条硬上限。 |
| **AA-08** | P2 | `components/MissionCreateDialog.tsx`、`styles/surfaces/mission-board.02-drafts-create.css`：长专家团名省略并附 `title`，标题标签禁止折行，消除约 111 px 横向溢出。 |
| **AA-11** | P3 | `services/{composer-model,llm-catalog}.ts`、`components/MissionCreateDialog.tsx`（配套 `mission-create-model.tsx` 已在基线 `8c9987cae` 收口）：展示当前项目生效模型与推理强度。 |
| **AA-12（前端）** | P3 | `components/BrowserPreviewPanel.stage.tsx`：将原始探测技术详情收纳至可展开明细区域，保持主提示简洁可读。 |
| **AB-01** | P1 | `styles/surfaces/dialog.css`、`components/DiffPreviewPanel.tsx`、`services/diff.ts`：为 `.diff-historical-reader` 赋予有界弹性高度，并以 `?context=100000000` 获取完整上下文重建准确历史行坐标。 |
| **AB-02** | P1 | `services/meta.ts`：分支切换请求中断时主动请求 `GET /vcs` 对账实际分支，已切换成功时平稳收敛不再误报失败。 |
| **AB-03（前端）** | P1 | `services/diff.ts`：解析 Git `diff --cc` / `@@@` 合并冲突块为可读文本差异视图。 |
| **AB-04 / AB-12 / AB-16** | P2 / P3 | `services/worktree.ts`、`components/project-runtime/{runtime-operations.ts,runtime-shell.tsx}`：刷新期间保留已确认删除目标；压缩失败摘要避免冗长堆叠；`managedWorktreeInventory` 将主工作区排除出受管锁定计数。 |
| **AB-05 / AB-06（含 S-08 / S-09）** | P2 | `styles/surfaces/workspace.03a-editor-preview.css`、`components/interactive-artifact/TableArtifact.tsx`：分屏表格主体保证 `min-height: 156px` 可用行区；筛选、排序与翻页时重置 `scrollTop = 0`。 |
| **AB-07（前端）** | P2 | `components/FileEditorPane.{body.tsx,controller.tsx,document-preview.ts,io.tsx,persistence.ts}`、`services/file-workbench.ts`：统一消费 `FileDecodingError` 与 `decodeFailureEncoding`，展示 UTF-8 解码失败提示并提供原始文件下载按钮。 |
| **AB-08** | P2 | `components/FileExplorerPanel.tree-selection.ts`、`services/workspace.ts`：自动展开排除已存附件外部路径，避免污染工作区文件树状态。 |
| **AB-09 / AB-10** | P2 | `components/QuickOpenDialog.tsx`、`utils/quick-open-query.ts`：传入 `projectDirectory` 统一规范 Windows/POSIX 脏路径去重；检索出错时隐藏“无匹配结果”空状态。 |
| **AB-14** | P3 | `components/DiffView.rows.tsx`：按对比侧区分 `替换前` / `替换后` 差异评论标签，消除左右两侧评论语义混淆。 |

- **新增纯逻辑正向契约测试**：`packages/overlay/test/round8-slices-yab-ui-contracts.test.ts`（零 DOM、零组件渲染、零 UI 自动化）。

### Wave 114 — 公共官网与文档站 `packages/web`（提交 `c2ae43b9e`，16 文件：12 改 + 4 新建）

| 缺陷编号 | 级别 | 根因修复与单一事实来源落点 |
| --- | --- | --- |
| **AB-11** | P2 | `lib/public-theme.ts`（新建）、`components/{ThemeProvider,ThemeSelect}.astro`（新建）、`astro.config.mjs`、`components/{Head,Header,OcHeadBoot,OcHeader,OcLayout}.astro`、`styles/custom.css`：统一公共页与 Starlight 文档页消费 `opencorvus.public-theme`、首绘前注入与双语切换控件，确保明暗主题跨页一致持久化。 |
| **AB-15** | P2 | `components/SquadDetailPage.astro`、`components/WorkflowTopology.astro`、`components/squad-detail/{Dialogs.astro,model.ts}`、`lib/numbers.ts`、`styles/custom.css`：补全中文专家团详情页本地化（修订版/安装范围/摘要/能力包自带子集），修正英文单复数语法，并修复深色模式下选中标签页对比度。 |

- **新增正向契约测试**：`packages/web/test/round8-public-contracts.test.ts`。

### 并发脏文件隔离延后清单（8 项，明确界定现状）

| 编号 | 级别 | 暂缓原因与并行工作区现状 |
| --- | --- | --- |
| `Y-02`, `Y-07` | P1 / P3 | `packages/opencorvus/src/skill/manager.ts` 由并行会话修改（未合入补丁暂存于会话外 `scratch/wave112-pending.patch` 供后续核对）。 |
| `Y-03`, `Y-04` | P2 | `packages/opencorvus/src/provider/removal.ts` 由并行会话修改。 |
| `Y-05` | P2 | `packages/opencorvus/src/server/routes/global-memory.ts` 在本轮实施期间已被并行会话直接修复并合入工作区。 |
| `AA-02` | P1 | `packages/overlay/src/components/ChatComposer.submission.ts` 由并行会话修改。 |
| `AA-09` | P2 | `packages/overlay/src/components/settings/mcp/{McpServers.tsx,mcp-controller.ts}` 由并行会话持有（并行已落地单条删除，单条就地编辑待合入后跟进）。 |
| `AA-10` | P2 | `packages/overlay/src/i18n/{en-US,zh-CN}.json` 由并行会话修改，本轮严格零编辑语言文件。 |

---

## 验证与视觉复验实证记录

### 1. 正向契约测试与静态门禁（全部实测通过）
- **核心正向契约测试（80/80 PASS，0 FAIL）**：
  - `packages/opencorvus/test/wave112-astra.test.ts`：**16/16 PASS**
  - `packages/opencorvus/test/server/file-read-identity.test.ts`：**12/12 PASS**
  - `packages/opencorvus/test/file-search-order.test.ts`：**11/11 PASS**（86 断言）
  - `packages/opencorvus/test/file-text-admission.test.ts`：**26/26 PASS**
  - `packages/overlay/test/round8-slices-yab-ui-contracts.test.ts`：**7/7 PASS**
  - `packages/transport-protocol/test/round8-stream-contracts.test.ts`：**4/4 PASS**
  - `packages/web/test/round8-public-contracts.test.ts`：**4/4 PASS**（另 `bun run --cwd packages/web test:web` **8/8 PASS**）
- **静态、构建与拓扑门禁**：
  - `packages/overlay` `typecheck`、`check:i18n`（2 语言 / 5,874 顶层键）、`check:css-tokens`、`build`（Vite + `check:renderer-surface`）：**全部 PASS**
  - `packages/transport-protocol` `typecheck`、`packages/web` `astro check --noSync`（159 文件，0 error / 0 warning）：**全部 PASS**
  - `packages/opencorvus` `typecheck`：**Wave 112 全部文件 0 错误**
  - `check:package-topology`（10 包 / 0 环）、`check:module-topology`（`0/0/0` 环）、`check:database-migrations`（OCV2 v30）、`check:sdk-imports`、`check:ai-runtime`、`check:architecture-index`、`check:control-lease-owners`、`check:dead-code`（Knip 0 死代码）：**全部 PASS**

### 2. 可见有头 Chromium（`headless: false`）人工视觉复验实证
在隔离端口 `17915`（Overlay）与 `17917`（公共官网）使用 Node.js Playwright 启动可见有头 Chromium 实机交互截图，全程零未捕获页面异常，测试结束后核验 `17915`/`17917` `LISTENING = 0`；全部关键截图已由主协调器通过 `read_file` 人工逐张复核：
- **公共官网（端口 `17917`，5 张）**：`web-01-ab11-docs-light-1440.png`、`web-02-ab11-zh-docs-dark-1440.png`、`web-03-ab15-zh-detail-light-1440.png`、`web-04-ab15-zh-capabilities-light-1440.png`、`web-05-ab15-en-capabilities-dark-1440.png` — 实证 `AB-11` 跨站明暗切换持久化与 `AB-15` 中文化详情、英文单复数及深色标签对比度。
- **Overlay 工作台（端口 `17915`，12 张）**：
  - `01-aa06-deleted-project-dialog-zh-light.png`：实证 `AA-01`（返回 400 `ProjectDirectoryIntegrityError`）与 `AA-06`（精准显示 `"服务器上没有此目录。请检查路径或选择其他目录。"`）；
  - `06-ab07-broken-utf8-editor-zh-1280.png`：实证 `AB-07`（显示 `"无法按 UTF-8 解码 broken.txt..."` 与下载原文件按钮）；
  - `p2-03-ab09-dirty-cafe-single-row-zh-1280.png`、`08-ab10-quick-open-error-no-empty-zh-1280.png`：实证 `AB-09` Windows 脏路径唯一去重与 `AB-10` 离线报错隐藏空状态；
  - `p4-01-ab06-table-filter-scroll-top-zh-1280.png`、`p4-02-ab05-table-split-height-zh-1280.png`：实证 `AB-06`（`scrollTop: 1200 → 0`）与 `AB-05`（`1280×720` 双分屏均稳定 `156px` 可用行区）；
  - `02-aa07-aa08-mission-create-zh-1280.png`、`p3-05-aa08-aa11-mission-create-en-dark-1280.png`：实证 `AA-07`、`AA-08`（`573/573` 0px 溢出）与 `AA-11`（展示实际生效模型与推理强度）；
  - `diff-01-ab03-conflict-text-zh-1280.png`、`diff-02-ab01-before-line22-zh-1280.png`：实证 `Z-04`（`staged: 0, conflicts: 1`）、`AB-03`（冲突块文本可读）、`AB-14`（区分 `替换前`/`替换后` 评论标签）与 `AB-01`（历史阅读器 `446px` / 编辑器 `412px`，准确高亮第 22 行 `base line 22`）。

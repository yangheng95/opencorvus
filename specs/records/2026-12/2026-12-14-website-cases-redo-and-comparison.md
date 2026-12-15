# 基于当前代码重做官网案例、质量对比与缺陷修复方案

## Recall

- **用户原始要求**：“基于当前的代码，对网页上的case进行re-do，比较好坏，如果遇到任何bug请进行修复，随时汇报状态”
- **执行基线**：仓库当前 `HEAD` = `988e39553`（包含 2026-12-12 至 2026-12-14 的全部 SOTA Harness 架构收敛、20 轮根因治理、新一代原生 Browser Use / Computer Use 架构、Session Fork、项目记忆与 Overlay 优化）。
- **已盘点官网案例清单与历史基线**：
  1. **Wave 1 — 官网文档快速案例（`/cases/*`，从各自原始 Git 基线提交完全重跑，用于快速烟测核心路径 + 即时质量对比）**：
     - **`revenue-audit`**（`q4-revenue-audit`，`Work · Chat`）：历史基线为 `gpt-6.1-sol`、`131 s`、`20` 条消息、`10` read / `6` bash / `1` `publish_interactive_artifact`，净营收 `$402,350.00`（源 CSV 零改动）。
     - **`mission-code-review`**（`ledger-core`，`Code · Mission` · `builtin/base`）：历史基线为 `gpt-6.1-sol`、`5m 40s`、`completed`、`9 pass / 2,075 expect()`、`base-tester` 独立审阅。
     - **`webapp-browser-preview`**（`pulse-studio`，`Code · Chat` + 真实浏览器视觉自检）：历史基线为 `gpt-6.1-sol`、`716 s`、`56` 条消息、4 文件零依赖应用 + 桌面/移动端浏览器自检修复横向溢出。
  2. **Wave 2–4 — 官网首页三大旗舰案例（`OcCaseGallery.astro` / `case-gallery.ts`，严格复用原版 Brief、输入快照与 `openai/gpt-6.2-sol` 进行公平对比）**：
     - **Flagship 1: `obsidian-bastion`**（`GAME_BRIEF.md`，`Code · Mission`，`builtin/advanced`）：历史 v2 基线为 `208.3 min`（3h 28m）、`20` 会话、`1,357` 轮、`160.9M` input tokens、`87.2%` KV Cache 命中率、`0` 报错 / `0` Abort、`8` 个 Worktree、`46/46` 测试（`1,513` 断言）、`104 KB` 静态产物、可见 Chrome 发现并修复 4 项视觉/交互缺陷。
     - **Flagship 2: `self-paper`**（`PAPER_BRIEF.md` + 只读 `./sources/` 证据快照，3 阶段 `builtin/research-studio` → `builtin/academic-paper-review` → `builtin/research-studio`）：历史基线为总计 `273.7 min`（4h 34m）、`21` 会话；阶段 1（`179.3 min`）在 worker 结算后因同源压缩溢出 `failed`，阶段 2（`41.5 min`）遇瞬时 `ECONNRESET` 恢复，阶段 3（`52.9 min`）一次性修复 13/13 审稿意见，最终交付 6.39 MB 交互 HTML（9,061 条主张）+ 19 页 LaTeX PDF（13,703 词）。
     - **Flagship 3: `meridian-quant`**（`MISSION_BRIEF.md`，`Work · Mission`，多专家团 `research-studio` / `advanced` / `data-analysis` / `office-delivery` / `internal-audit-control-assurance`）：历史 v2 基线为 `391.8 min`（6h 31m）、`42` 会话、`2,411` 轮、`312.06M` input tokens、`94.8%` KV Cache 命中率（稳态 `95.3%`）、`18/18` 压缩 0 报错、`132` 后台进程轮询 0 误杀、`0` Abort、449 KB 在线终端（`1.78e-15` 对齐）、12.34 MB 628,442 活公式 Excel（0 错误）、15 页投委会 PPTX（1,400 点对齐）及 4 角色独立风控审计抓出 `MR-GOV-01`。
  - 注：`tank-battle` 已在官网明示被 `obsidian-bastion` 替代；`long-horizon-research` 为历史离线压缩基准数据研究（作为 `self-paper` 的 Tier C 输入证据），暂不重复执行，如有需要可在后续追加。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：保留工作区既有无关改动，不干扰/不触碰用户正在运行的任何进程或默认 `OPENCORVUS_HOME`；
  - 隔离运行仅设置 `OPENCORVUS_HOME` 到本次对话 `scratch/redo-oc-home`，同时复制 `auth.json` 与含 `gpt-6.2-sol` 的 `models.json`，启动任何案例前通过 3 步 Preflight 验证 Provider 凭据、`openai/gpt-6.2-sol` 投影和真实模型一致；凭据绝不写入日志、spec 或提交，全部完成后立即删除临时凭据并停止临时服务；
  - 遇到任何 OpenCorvus 运行时、调度、唤醒、压缩、缓存、子代理、Worktree、工具或浏览器缺陷时，必须先进行根因与影响面分析（含调度/队列/收敛类的共性横向审计），修复根因并补充聚焦正向单元测试，随后验证并提交；
  - 严禁新增或运行 UI 自动化测试；全部 Web/游戏/终端/论文视觉质量均通过真实渲染与可见浏览器截图（Windows 下 Node.js Playwright `headless: false`）并由 `read_file` 人工视觉复核；
  - 全程分阶段及时向用户汇报进度、对比结果与已修复缺陷。

## 对比评测维度

每个重做案例均从以下维度与官网现存基线对比好坏：
1. **稳定性与收敛性**：终态（是否一次成功、有无 `failed` / `MessageAbortedError` / 卡死 / 压缩溢出 / 误杀 / 浏览器断连）。
2. **效率与成本**：总耗时、会话数、轮次数、输入/输出 token、KV Cache 命中率、压缩次数与错误数。
3. **产物功能与工程质量**：独立复跑单元测试/脚本结果、数值精确度与一致性、静态体积与零外链合规、是否真正发现并修复了隐藏缺陷。
4. **视觉与交互体验**：在可见桌面 Chrome（`1440×900`）中人工审图与交互操作，对照官网现存截图评估信息密度、排版、零重叠/零裁切与真实可玩/可用性。
5. **暴露的 Harness / 平台缺陷**：逐条记录运行中遇到的任何 Bug、根因、影响面、修复提交与复测证据。

## 实施方案

1. **构建最新 Overlay 并启动隔离服务**：
   - 执行 `bun run --cwd packages/overlay build` 确保 Web UI 与最新 `HEAD`（含 `913babecf`）完全同步；
   - 初始化隔离目录 `scratch/redo-oc-home`，同步复制 `auth.json` 与 `models.json`，启动监听 `http://127.0.0.1:14992` 的隔离 OpenCorvus 服务；
   - 通过 `/provider` 验证 `openai` 连接与 `openai/gpt-6.2-sol` 投影，并通过官方接口安装所需内置专家团（`academic-paper-review`、`data-analysis`、`equity-research`、`internal-audit-control-assurance`、`office-delivery`）。
2. **顺序执行 Wave 1（3 个快速文档案例）**：
   - 从各自原始 Git 基线提交克隆干净工作区到 `scratch/cases-redo/`，按原请求提交执行；
   - 采集完整遥测、验证产物与可见 Chrome 截图，产出 Wave 1 好坏对比并即刻修复发现的任何 Bug。
3. **顺序执行 Wave 2–4（3 个官网旗舰案例：`obsidian-bastion` → `self-paper` → `meridian-quant`）**：
   - 每次只推进一个旗舰长程案例，使用定时器周期巡检 SQLite 与服务端日志（绝不轮询空转），及时向用户汇报状态；
   - 若中途暴露 OpenCorvus Bug，先定位根因并修复、验证、提交，再重启服务续跑或重跑，确保最终可公平对比；
   - 每个案例完成后独立执行全套非 UI 测试验证 + 可见桌面 Chrome 截图视觉复核，更新本规格记录的对比表。
4. **汇总交付与清理**：
   - 汇总全部案例的新旧好坏对照结论与缺陷修复清单；
   - 停止临时服务、清理临时 `auth.json`、检查 `git status --short` 并完成规范提交与推送。

## 执行与对比记录（实时更新）

### Wave 1：官网 3 个快速案例（全员收敛，暴露并修复 2 项根因缺陷）

| 案例 | 官网历史基线 | 当前代码重跑（`HEAD 988e39553` + `openai/gpt-6.2-sol`） | 好坏对比结论 |
| --- | --- | --- | --- |
| **`revenue-audit`** (`q4-revenue-audit` · `Work · Chat`) | `gpt-6.1-sol` · `131 s` · 20 msgs · 净营收 `$402,350.00` · 1 个交互图表 | **`66 s`** · 8 轮 · 189.9K tok · KV Cache `76.1%` · 0 错误 · 精确 `$402,350.00` · 4 份源 CSV 零改动 · 发布 `Q4 net revenue by region` 交互图表 + 下载附件 | **全面更好**：速度提升约 **2×**，零错误，精确核算并自动附带可下载 CSV 附件链接 |
| **`mission-code-review`** (`ledger-core` · `Code · Mission` · `builtin/base`) | `gpt-6.1-sol` · `5m 40s` · 9 pass / 2,075 expect · `base-tester` 1 轮通过 | **`8m 31s` (`511 s`)** · 2 会话 / 22 轮 · 3.31M tok · KV Cache `84.2%–90.5%` · **`12/12` 测试全绿** · `base-tester` 连续 2 轮拦截隐藏 Bug 并驱动 3 轮收敛 | **质量大幅更高（耗时略增）**：`base-tester` 主动抓出旧案例未发现的 **JS 安全整数边界分摊少 1 分导致账本失衡** 与 **二轮修复引入的正数小数分摊偏移 1 分回归**，最终 12/12 全绿且工作区保持未暂存 |
| **`webapp-browser-preview`** (`pulse-studio` · `Code · Chat` + 浏览器自检) | `gpt-6.1-sol` · `716 s` · 56 msgs · 4 文件 44.7 KB · 含伪造侧边栏（Acme Engineering） | **`515 s`** · 17 轮 · 608.8K tok · KV Cache `85.8%` · 4 文件 `38.8 KB` · 0 console/page 报错 · 0 外部请求 · 桌面与 390px 移动端均零横向溢出 | **更快且设计更克制真实，但暴露 1 项真实产品 Bug**：去掉了虚假侧边栏与假头像，1440×900 一屏完整容纳 KPI+趋势图+SLO 环+6 端点表+展开 Trace 瀑布图（小瑕疵：KPI 的 p50/p95/错误率同比均显示 `0 vs prior window` 且无导出按钮）；同时触发了 Bug #1（原生 `browser_session` 在 `full-access` 下仍拦截 `127.0.0.1`） |

### 已发现并修复的 OpenCorvus 缺陷

1. **Bug #1（高影响）：原生 `browser_session` / `browser_act` 在 `security_preset: "full-access"` 与任务自有 `browser_preview_target` 下误拦本地回环地址（`BROWSER_SSRF_BLOCKED`）**
   - **现象**：`pulse-studio` 在 `security_preset: "full-access"` 下启动本地预览 `http://127.0.0.1:4179`，调用原生 `browser_session(action="open", url="http://127.0.0.1:4179")` 被拒（`Blocked private or loopback host 127.0.0.1`），被迫绕回 `bash` 调 Chrome；同样会直接阻断 `visual-qa` 代理按系统提示词使用原生 Browser Use 工具检查本任务 `browser_preview` 持久化目标。
   - **根因**：`packages/opencorvus/src/browser-use/service.ts` 中的 `resolveBrowserConfig` 未对接 `config.security_preset === "full-access"`（与 `Sandbox` / `webfetch` / `PermissionAuthority` 单源策略脱节），且 `browser-use/tools.ts` 未向 `assertBrowserUrlAllowed` 传入当前任务持久化 `browser_preview_target` 的回环 Origin 集合。
   - **修复**：
     - `packages/opencorvus/src/browser-use/security.ts`：新增严格 `isLoopbackHost()`（绝不放行 `169.254.169.254` 等非回环私有网段），并在 `assertBrowserUrlAllowed` 支持 `trustedLoopbackOrigins`（仍严格服从 `blocked_origins` 与非空 `allowed_origins`）；
     - `packages/opencorvus/src/browser-use/service.ts`：导出 `resolveBrowserConfig`，当 `security_preset === "full-access"` 且未显式配置 `browser.allow_private_network` 时默认放行私有/回环网络（显式 `false` 仍优先生效）；
     - `packages/opencorvus/src/browser-use/tools.ts`：自动读取当前任务 `findRecentBrowserPreviewTargets(taskID)` 中的回环 Origin 传入 `session()` 与 `act()`。
   - **验证**：`browser-use-contract.test.ts` 新增覆盖 `full-access` 预设、显式覆盖、任务回环 Origin 放行与云元数据 IP 仍被拦截的正向契约单测，43/43 通过。
2. **Bug #2（诊断准确性）：`run_script`（PTC）调用非桥接顶层工具（如 `read_agent_message`）时误报 `denied by the current execution surface`**
   - **现象**：`ledger-core` 中 `base-tester` 尝试在 `run_script` 内调用其自身已授权的 `read_agent_message` 时，收到误导性错误 `Tool 'read_agent_message' is denied by the current execution surface`。
   - **根因**：`packages/opencorvus/src/tool/run-script.ts` 仅检查 `!binding`，未区分「不在执行面 / 被策略拒绝」与「在执行面上但 `ptcAccess === "none"` 或缺少 `allow_mutations: true`」。
   - **修复**：新增 `describeUnboundScriptTool()` 精确区分三类原因，并在 `run-script-result-integrity.test.ts` 补充正向单测（已提交 `f775140cb`）。
3. **Bug #3（严重 / 并发 Worktree 阻断）：托管子工作树（`Worktree.create`）启动 `InstanceBootstrap` 时被 OpenCorvus 自身写入未跟踪控制文件，导致全部并行工人 `merge_back` 被拒**
   - **现象**：`obsidian-bastion` 4 路并行 `implementation-engineer` 在各自托管 Worktree（`.opencorvus/.r/tasks/<tid>/sessions/<sid>/worktree`）完成编码并提交后调用 `merge_back`，全部触发 `status: "blocked"`（`worktree is dirty: ?? .gitattributes, ?? .gitignore, ?? .opencorvus/opencorvus.jsonc`），迫使主控耗费额外轮次手工逐一收口。
   - **根因**：当目标 Git 仓库 `HEAD` 尚未跟踪 OpenCorvus 控制的 `.gitignore` / `.gitattributes` / `.opencorvus/opencorvus.jsonc` 时，在托管子工作树中运行 `Instance.provide(..., InstanceBootstrap)` 会：
     1. 在 `packages/opencorvus/src/project/instance.ts` 对 `ctx.directory`（子工作树）执行 `ensureGitProjectMetadata()`，写入未跟踪 `.gitignore` 与 `.gitattributes`；
     2. 在 `packages/opencorvus/src/project/bootstrap.ts` 执行 `TerminalProfile.ensureProjectDefaultProfile()`，向子工作树写入未跟踪 `.opencorvus/opencorvus.jsonc`。
   - **修复**：复用项目既有原语 `ProjectRuntimePaths.isManagedWorktreePath(Filesystem.resolve(projectWorktree), Filesystem.resolve(directory))`：
     - `instance.ts` 在打开托管子工作树时将 `ensureGitProjectMetadata` 指向主项目根 `ctx.project.worktree` 而非污染子工作树；
     - `bootstrap.ts` 对托管子工作树跳过 `TerminalProfile.ensureProjectDefaultProfile()`；
     - 在 `engine-git-project-metadata.test.ts` 新增端到端正向测试，复现主仓未跟踪元数据时在托管子工作树内执行 `InstanceBootstrap` 后 `Worktree.mergeSafely` 一次合并成功。
4. **Bug #4（高频工具失败）：`artifact_search` 与 `artifact_read` 在 `tool-manifest.ts` 误标为 `ptcAccess: "readonly"`，导致在 `run_script` 内获取的 `al_*` / `ar_*` 引用被下游 `artifact_read` / `artifact_select` 100% 拒绝**
   - **现象**：`obsidian-bastion` 4 路并行工人合计产生 20+ 次 `Artifact read reference is not backed by complete persisted reads` / `Artifact locator reference is not a prior persisted catalog or snapshot fact` 错误。
   - **根因**：`artifact-read-facts.ts:129` 与 `artifact-provenance-facts.ts:250,370` 仅承认当前物理轮次中顶层持久化的 `artifact_search` / `artifact_read` 工具调用记录作为有效溯源凭据；将二者暴露给 `run_script` 会产生永远无法通过校验的伪引用。
   - **修复**：在 `packages/opencorvus/src/tool/tool-manifest.ts` 将 `artifact_search` 与 `artifact_read` 收口为 `ptcAccess: "none"`（与 `artifact_select` / `artifact_snapshot` / `artifact_publish` / `read_agent_message` 一致），并在 `run-script-result-integrity.test.ts` 补充正向测试（已提交 `5dfc9aa83`）。
5. **Bug #5（高影响 / 跨 DPI 与附加浏览器视口失真）：`browser_session` 在 `attached_chrome` / `cdp_endpoint` 下忽略请求的 `viewport` 却伪报目标视口，且 `browser_observe` / `browser_act` 截图使用设备像素比例（Windows 150% DPI / macOS Retina）并伪报 PNG 尺寸，导致 `browser_preview_capture_interaction_state` 尺寸校验失败**
   - **现象**：`obsidian-bastion` 的 `visual-qa`（`ses_hO3DpZcofbEz2Fn1tnOg`）调用 `browser_session(action="open", mode="attached_chrome", viewport={width:1440, height:900})` 后收到伪报的 `viewport: 1440x900`，随后 `browser_observe(..., screenshot: true)` 也伪报 `screenshot: 1440x900`，但实际落盘 PNG 却是 `1878×1917`（实际窗口 CSS 尺寸 `1252×1278` × Windows 1.5× DPI），导致 `browser_preview_capture_interaction_state` 报错 `Browser interaction screenshot is 1878x1917, expected persisted viewport 1440x900`，迫使审验代理改用失真的 `1878×1917` 视口绕过。
   - **根因**：
     1. `packages/opencorvus/src/browser-use/worker-entry.ts` 的 `openTab` 在 `!session.ownsContext`（`attached_chrome` / `cdp_endpoint`）分支既未对新开的受管标签页应用 `page.setViewportSize(...)`，也未测量真实窗口 CSS 视口，而是直接硬填 `params.viewport ?? DEFAULT_VIEWPORT` 并在回执中伪报；
     2. `isolated` 模式的 `browser.newContext` 未显式传 `deviceScaleFactor: 1`，且 `captureViewportScreenshot` 调用 `page.screenshot(...)` 时未传 `scale: "css"`（Playwright 默认 `scale: "device"`，在 HiDPI 下输出物理像素图，既破坏 `browser_preview` 1:1 视口校验，也使截图坐标与 `browser_act` CSS 点击坐标失配）；
     3. `captureViewportScreenshot` 与 `packages/opencorvus/src/browser-use/service.ts` 的 `persistScreenshot` 均未从真实 PNG 字节的 IHDR 头解析宽高，直接回填猜测值。
   - **修复**：
     - `packages/opencorvus/src/browser-use/execution.ts`：新增无依赖 PNG IHDR 尺寸解析函数 `parsePngDimensions()`，并将视口配置统一收敛为 `configureTabViewport()`——`isolated` 继承上下文或按页覆写并严格校验；`attached_chrome`/`cdp_endpoint` 显式传 `viewport` 时仅对该受管标签页应用并校验 `setViewportSize`（不改变用户窗口或其他标签页），未传时则读取真实 CSS 视口，绝不伪造默认值；
     - `packages/opencorvus/src/browser-use/worker-entry.ts`：在 `newContext` 显式传入 `deviceScaleFactor: 1`，在 `captureViewportScreenshot` 传入 `scale: "css"` 并以 `parsePngDimensions(buffer)` 回报真实 PNG 像素尺寸；附加会话记住 `open` 显式指定的 `viewport` 供 `new_tab` 继承；
     - `packages/opencorvus/src/browser-use/service.ts`：`persistScreenshot` 直接从落盘 PNG 字节解析真实像素尺寸；
     - `packages/opencorvus/src/browser-use/tools.ts`：同步更新 `browser_session` 工具说明以匹配统一契约；
     - **验证**：`browser-use-contract.test.ts` 新增 `attached_chrome` 视口配置与 PNG 实际尺寸持久化正向测试，**45/45** 通过，并用真实 Windows 150% DPI Chrome 实测验证 `attached_chrome` 下 `1440×900` 视口与 CSS 截图精确输出 `1440×900` PNG。
6. **Bug #6（中影响 / 高频脚本报错）：`run_script` 的 `code` 参数描述写作 `"return JSON or log"`，误导模型调用未定义的裸函数 `log(...)`**
   - **现象**：`obsidian-bastion` 3 名独立 `implementation-engineer` 工人均在 `run_script` 中调用 `log(...)` 触发 `PTC run_script failed: ReferenceError: 'log' is not defined`。
   - **根因**：`packages/opencorvus/src/tool/run-script-worker.ts:796` 仅暴露 `globalThis.console.log`，但 `packages/opencorvus/src/tool/run-script.ts:107` 的参数说明写成 `"; return JSON or log"`。
   - **修复**：将 `packages/opencorvus/src/tool/run-script.ts:107` 更新为 `"; return a value or use console.log(...)"`，并在 `run-script-result-integrity.test.ts` 补充正向契约测试（**26/26** 通过，已提交 `baf9429ce`）。
7. **Bug #7（严重 / 跨午夜与运行时上下文持久化导致精确消息校验全线致命冲突）：`Session.persistMessageBundleRows` 与 `Session.beginAssistantReplyWithCommit` 向 `role: "user"` 消息追加宿主可见 `runtime_context` / `ephemeral_handles_context` Part（如跨零点 `<current_time_reminder>`），与全部 5 处精确 Part 集合校验器发生冲突**
   - **现象**：`obsidian-bastion` 于 2026-12-15 00:04（跨午夜 4 分钟后）持久化编排器控制消息 `msg_task-root-control_art_hbMtrqOGsu6eSCjTZPAA_art_hbMtrqOGsu6eSCjTZPAA` 时，宿主写入了 `calendar` 运行时上下文 Part（`prt_g0VdnFh4f00G58jLynxI`），1ms 后 `assertExactOrchestratorControlMessage` 抛出 `OrchestratorControlIdentityConflictError: Orchestrator control Message ... does not match exact ingress art_hbMtrqOGsu6eSCjTZPAA`，并触发 `task.infrastructure.failed` 永久锁死任务恢复。
   - **横向审计发现的 5 处共享根因入口**：
     1. `packages/opencorvus/src/orchestrator/agent.ts`：`assertExactOrchestratorControlMessage` 硬编码 `existing.parts.length === 1` 且仅取 `existing.parts[0]`（未按 `control.partID` 查找，且 `prt_g0Vdn*` 字典序排在 `prt_task-root-control_*` 之前）；
     2. `packages/opencorvus/src/orchestrator/tools.ts`：`openDispatchAgentLineage.commitAccepted` 校验 `currentMessageAuthority.control_text_parts` 时未排除宿主写入的 `runtime_context` 文本 Part，跨午夜续跑 worker 会直接失败；
     3. `packages/opencorvus/src/orchestrator/tools.ts`：`resolveContinuationTaskAuthority` 校验 `initial_control_text_parts` 时未排除首轮回复准入或写入阶段附加的宿主 `runtime_context` 文本 Part；
     4. `packages/opencorvus/src/session/message.ts`：projected worker 压缩锚点（compaction anchor）校验 `initial_control_text_parts` 时同样假设仅含控制文本 Part；
     5. `packages/opencorvus/src/engine/global-creation-target.ts`：`assertGlobalChatAcceptedInputFacts` 硬编码 `input.parts.length !== attachments.length + 1`，导致 Global Chat 启动在跨午夜或已附加运行时上下文后幂等重试报错。
   - **修复**：
     - 新增单一事实来源叶子模块 `packages/opencorvus/src/session/runtime-context-part.ts`，导出严格判定函数 `isHostRuntimeContextPart()`（仅承认 `type="text", kind="context", source="system", !ignored, !synthetic` 且 `metadata` 恰好单键为合法 `RuntimeContextMetadataSchema` 或 `EphemeralHandlesContextMetadataSchema` 的宿主追加 Part）；
     - 同步更新上述全部 5 处精确校验器，严格要求每个声明的控制/请求 Part 精确匹配 ID 与内容/摘要，仅允许其余 Part 为合法 `isHostRuntimeContextPart`，同时拒绝任何伪造或非运行时上下文的额外 Part；压缩锚点保留已持久化的合法运行时上下文 Part；
     - **验证**：在 `orchestrator-control-message.test.ts` 新增跨午夜真实 SQLite 复现与复用测试、伪造额外 Part 拒绝测试及 Global Chat 输入事实测试（**8/8** 通过），`accepted-input-part-immutability.test.ts`（1/1）、`server/global-chat-start.test.ts`（4/4）、`task-control-reconciliation.test.ts`、`check:module-topology` 与 `typecheck` 全绿（已提交 `2457f06c6`）。
8. **Bug #8（高影响 / 完整性审阅结算期崩盘）：`register_integrity_required_repair` 工具未在调用时校验 `sourceFindingIDs` 是否属于本轮已注册 finding，直到会话结束后 `normalizeManifestRepair` 才抛错导致整个审阅结果报废**
   - **现象**：`obsidian-bastion` 终审阶段 `system-integrity-reviewer`（`ses_hUpWKFmZmNywkTxGM211`）在 `register_integrity_required_repair` 中将上一轮视觉审阅 finding ID `authored-hazards-and-nexus` 填入 `sourceFindingIDs`；工具返回 `OK`，`update_integrity_judgment` 返回 `RECORDED` 且未报任何缺口；会话结束后 `reviewIntegrity` 调用 `normalizeIntegrityReview` 抛错 `integrity required repair repair-corrected-release-proof must reference current finding authored-hazards-and-nexus by exact id`，触发 `dispatchInfrastructureFailure` 并直接引爆了跨午夜的 Bug #7。
   - **根因**：`packages/opencorvus/src/integrity/team-schema.ts` 未在 schema 描述中区分 `IntegrityFindingSchema.sourceFindingIDs`（历史关联 finding）与 `IntegrityRequiredRepairSchema.sourceFindingIDs`（本轮已注册 finding）；`packages/opencorvus/src/integrity/team-agent.ts` 的 `register_integrity_required_repair` 仅校验了 `checkIDs`，遗漏了 `sourceFindingIDs`；`integrityCheckGraphIssues` 也未检查该约束。
   - **修复**：
     - `packages/opencorvus/src/integrity/team-schema.ts`：为两处 `sourceFindingIDs` 补充精确 `.describe(...)`；
     - `packages/opencorvus/src/integrity/review-validation.ts`：新增单源校验函数 `unknownIntegrityRepairFindingIDIssues()` 并接入 `integrityCheckGraphIssues()`；
     - `packages/opencorvus/src/integrity/team-agent.ts`：`register_integrity_required_repair` 执行时即刻校验 `sourceFindingIDs` 并在引用未注册当前 finding 时返回可修复 `Error:` 提示（不写入脏 repair）；
     - **验证**：在 `test/integrity/review-validation.test.ts` 新增工具级正向与拒绝测试，**12/12** 通过（已提交 `2457f06c6`）。
9. **Bug #9（中/安全边界 · HTTP 500 与锁路径穿越防护）：`POST /task` 在未校验 `promptProfile` 为合法 kebab-case 专家团 ID 前即传入 `ExpertSquadInstallLock.run`，导致传入 `"builtin/research-studio"` 等含斜杠 ID 时在磁盘创建子目录并返回未类型化 HTTP 500**
   - **现象**：以旧格式 `promptProfile: "builtin/research-studio"` 调用 `POST /task` 时，`ExpertSquadInstallLock.run` 未校验 ID 即执行 `mkdir(path.dirname(path.join(config, "expert-squad-install-locks", id)), { recursive: true })`（允许斜杠/路径穿越），随后 `reconcilePendingPackageMutationUnderLease` 抛出未类型化 `Error` 返回 HTTP 500，而非路由契约声明的 HTTP 400 `PromptProfileNotFoundError`。
   - **修复**：
     - `packages/opencorvus/src/expert-squad/install-lock.ts`：在 `target()` / `run()` 入口以 `ExpertSquadIDSchema` 强制校验锁 ID，杜绝任意非法/路径穿越 ID 触碰磁盘；
     - `packages/opencorvus/src/task-api/index.ts`：`resolveTaskCreationResolution` 在申请安装锁前先以 `ExpertSquadIDSchema` 校验 `selectedProfileID`，不合法时立即抛出声明的 `PromptProfileNotFoundError`（HTTP 400）。
     - **验证**：在 `test/expert-squad/package-replacement-recovery.test.ts` 新增非法与路径穿越 ID 拒绝测试，`check:module-topology` 与 `typecheck` 全绿（已提交 `dd6b5689a`）。
10. **Bug #10（提示词与技能面一致性）：`design-taste-frontend/SKILL.md` 无条件指示模型加载 `web-artifacts-builder`，导致未挂载该技能的 `research-studio-writer` 触发技能调用失败**
    - **现象**：`self-paper` 阶段 1 中 `research-studio-writer`（仅挂载 `design-taste-frontend` 与 `analysis-report-quality`）加载 `design-taste-frontend` 后按其正文指令调用 `skill({ name: "web-artifacts-builder" })`，触发 `Skill "web-artifacts-builder" not found or not allowed`。
    - **根因**：`packages/opencorvus/src/skill/builtin/design-taste-frontend/SKILL.md:72` 未限定仅在 `web-artifacts-builder` 位于当前 `<available_skills>` 时加载。
    - **修复**：更新 `design-taste-frontend/SKILL.md` 并通过 `generate-builtin-skill-payload.ts` 同步生成 `packages/opencorvus/src/skill/builtin-payload.ts`（已提交 `fc654efec`）。
11. **Bug #11（高影响 / Windows 超长 Shell 命令启动失败与上下文污染）：Windows 进程监管器在命令超过 `CreateProcessW` 32,767 UTF-16 字符上限时直接报 `win32=206`（`ERROR_FILENAME_EXCED_RANGE`），且 `waitForReadyMarker` 将 34 KB 原始命令全文回显进错误信息**
    - **现象**：`self-paper` 阶段 1 中 `research-studio-writer` 执行 34,319 字符的 `bash` heredoc 写稿命令时失败：`Windows process supervisor exited before publishing readiness for command '<34,319 字符全文>' (exit=125) ... CreateProcessW failed for C:\Program Files\Git\bin\bash.exe (win32=206)`，不仅阻断超长 heredoc 执行，还将约 10K token 的失败原文回灌进模型上下文。
    - **根因**：
      1. `packages/opencorvus/native/process-supervisor/src/main.rs` 的 `launch_shell_request` 始终将 `command` 内联拼接进 `CreateProcessW` / `CreateProcessAsUserW` 命令行（直连 Shell 与 `GatedShell` JSON 计划均受 32,767 UTF-16 上限约束）；
      2. `packages/opencorvus/src/shell/process-supervisor.ts` 的 `waitForReadyMarker`（及 Unix `spawnUnixShell` 标签）直接内插未截断的完整 `command`。
    - **修复**：
      - `packages/opencorvus/native/process-supervisor/src/main.rs`：保持短/常规命令 100% 走原有内联 argv 协议（零行为变化）；仅当直连或 `GatedShell` 命令行超过 `32,767` UTF-16 上限时，在当前请求专属 `requestDir`（随监管器退出/清理/孤儿回收自动递归删除）内落盘临时脚本并自动适配各 Shell 协议——MSYS Git Bash / POSIX 用 `-- shell-command.sh`，WSL 用 `wslpath -u` + `exec`，PowerShell / `pwsh` 写 UTF-8 BOM `shell-command.ps1` 并用 `-NoProfile -ExecutionPolicy Bypass -File`（兼容 `LowIntegrityReadOnly` 低完整性沙箱与 `Restricted` 策略），`cmd.exe` 写 `@echo off` CRLF `shell-command.cmd` 并用 `/d /s /c call`；同时确保脚本落盘失败也发布 `launch-failed.json` 物理结算凭据；
      - `packages/opencorvus/src/shell/process-supervisor.ts`：新增 `summarizeCommandForDiagnostic()`，保持短单行命令原样输出，将超长/多行命令压缩为 ≤200 字符单行预览加 `(${len} chars)` 长度标注；
      - **验证**：Rust 单测 **8/8**、`test/windows-shell-source.test.ts` **29/29**（覆盖 host/Task × direct/gated >35 KB Git Bash heredoc、独立 UTF-8 `stdin` + 非零退出码、PowerShell 常规与 `low_integrity_read_only` 沙箱、cmd.exe 与诊断截断）、`test/windows-wsl-shell-source.test.ts` **20/20**（真实 WSL >35 KB heredoc + `stdin`）、`test/process-supervisor-control-plane.test.ts` **17/17**、`check:module-topology` 与 `typecheck` 全绿通过（已提交 `8f4d2920d`）。
12. **Bug #12（高影响 / Exa 搜索解析器误杀合法结果）：`parseExaWebSearchText` 与 `parseExaCodeSearchSources` 假设 `Title:` / `Author:` 必为单行，导致任何含换行 HTML `<title>` 的真实网页直接抛 `ExaSearchResultFormatError` 并丢弃整批搜索结果**
    - **现象**：`self-paper` 阶段 1 终审中 `research-studio-fact-checker` 调用 `websearch` 检索 SWE-agent 引用时，Exa 返回了包含普林斯顿论文页的合法记录（`Title: SWE-agent: Agent-Computer Interfaces Enable Automated Software Engineering\n      -  Princeton University\nURL: https://...`），`parseExaWebSearchText` 抛出 `ExaSearchResultFormatError`，整批搜索结果全部失败。
    - **根因**：`packages/opencorvus/src/tool/websearch-service.ts:44` 与 `packages/opencorvus/src/tool/codesearch.ts:27` 均采用 `^Title: ([^\n]+)\nURL: `（及 `Author: ([^\n]*)`），未容忍 Exa 原样透传的多行 HTML 标题/作者与空标题；`codesearch.ts` 也未把非法 URL 映射为声明的 `ExaCodeSearchResultFormatError`。
    - **修复**：
      - `packages/opencorvus/src/tool/websearch-service.ts` 与 `packages/opencorvus/src/tool/codesearch.ts`：放宽 `Title:` 与 `Author:` 匹配为多行非贪婪捕获并折叠空白归一化，允许空标题（`websearch` 回退为规范化 URL、`codesearch` 映射为 `undefined`），`codesearch` 补齐非法 URL 到 `ExaCodeSearchResultFormatError` 的契约映射；
      - **验证**：`test/tool/websearch-service.test.ts` 与 `test/tool/codesearch-sources.test.ts` 新增真实普林斯顿多行标题/作者、Markdown 表格 `| --- |` 与空标题正向契约测试，**12/12** 通过，`check:module-topology` 与 `typecheck` 全绿（已提交 `bb0c4db5f`）。

### Wave 2：旗舰案例 1 — `obsidian-bastion`（按用户指令于修复全部 8 项缺陷后提前收停）
- **阶段结论**：停止前已推进至 **52/52 独立 Bun 单测（770 断言）**、可见 Chrome `visual-reviewer` 实测通过 Frostfire 冰/岩浆与 Citadel 核心修复及 3 星 Siege Driller Phase 2 / Overdrive 实玩（8,620 分）、**KV Cache 95.4%**（对比旧官网基线 87.2% 提升 +8.2 pp）、**0 压缩**，并实证跨午夜 Bug #7/#8 修复后任务在线无损续跑。按用户要求停止并进入 Wave 3。

### Wave 3：旗舰案例 2 — `self-paper`（全 3 阶段完整收敛！）
- **隔离环境**：最新 `HEAD`（含 Bug #1–#12 修复）+ 重建 Overlay，隔离 `OPENCORVUS_HOME`（`127.0.0.1:14992`），从冻结基线 `5c5dcfa` 克隆干净工作区，使用完全一致的 `PAPER_BRIEF.md`、`./sources/`（全程 0 改动）与 `openai/gpt-6.2-sol`。
- **完整 3 阶段对比旧版 12 月 8 日官网基线**：

| 阶段 | 旧版 12 月 8 日基线 | 当前代码重跑（`HEAD bb0c4db5f`） | 好坏对比 |
| --- | --- | --- | --- |
| **Stage 1 (`research-studio`)** | **`failed`**（同源压缩溢出）· `179.0 min` · `7` 会话 / `821` 轮 · `134.20M` in（未命中 `35.68M`）· KV `73.4%` · `18` 压缩 · `1` 致命报错 | **`completed`** · **`97.3 min`** · **`5` 会话 / `244` 轮** · **`43.17M` in（未命中 `1.36M`）** · **KV `96.9%`** · **`1/1` 零报错压缩** · `0` 报错 | **从失败转为一次收敛；耗时 -45.6%、轮次 -70.3%、未命中输入 -96.2%（省 26×）、KV +23.5 pp** |
| **Stage 2 (`academic-paper-review`)** | `42.2 min` · `10` 会话 / `354` 轮 · `48.32M` in（未命中 `7.40M`）· KV `84.7%` · `1` 压缩 · `2` 报错 · 检出 `13` 项意见（0/8/5） | **`39.5 min`** · `10` 会话 / **`199` 轮** · **`20.35M` in（未命中 `1.28M`）** · **KV `93.7%`** · **`0` 压缩** · **`0` 报错** · 检出 **`24` 项意见（0/11/13）** | **轮次 -43.8%、未命中输入 -82.7%、KV +9.0 pp、审稿深度近 2×（独立 2,008 项重算 + 篡改夹具验证）** |
| **Stage 3 (`research-studio` Camera-Ready v2)** | `52.8 min` · `4` 会话 / `191` 轮 · `29.01M` in（未命中 `5.95M`）· KV `79.5%` · `2` 压缩 · 修复 `13/13` | **`109.7 min`**（含上游响应变慢与 2 次瞬时流断连/180s 静默全自动自愈）· `5` 会话 / **`135` 轮** · **`24.65M` in（未命中 `0.92M`）** · **KV `96.3%`** · **`0` 压缩** · 修复 **`24/24`** | **轮次 -29.3%、未命中输入 -84.5%、KV +16.8 pp、修复近 2× 数量审稿意见且无任何平台故障** |
| **3 阶段总计** | `274.0 min` · `21` 会话 / `1,366` 轮 · `211.53M` 总输入 / **`49.03M` 未命中输入** · **KV `76.8%`** · `470,882` 输出 · `21` 压缩 · Stage 1 失败 | **`246.5 min`（-10.0%）** · `20` 会话 / **`578` 轮（-57.7%）** · **`88.17M` 总输入（-58.3%）/ `3.56M` 未命中输入（-92.7%，省 13.8×！）** · **KV `96.0%`（+19.2 pp！）** · **`332,439` 输出（-29.4%）** · **`1` 次零报错压缩** · **3/3 阶段全员收敛** | **跨代级全面胜出**：稳定性、成本、缓存、审稿严密性与自愈能力全面碾压旧基线 |

- **Camera-Ready v2 最终产物独立核验与可见 Chrome（`1440×900` + `390×844`）视觉复核**：
  - **独立脚本全绿**：`sources/` 与 `review/` 全程 0 改动；`reproduce_metrics.py` 退出 0、`verify_audit.py` **9/9** 通过（含唯一 SVG ID 与精确主张/6 策略嵌入校验）、`verify_pdf.py` 退出 0（**22 页 PDF**：18 页双栏正文 + 文献 p.19 + 附录 pp.20–22，1.90 MB；实测全部 5 张图 PDF 最小字号 `>= 8.059 pt`）；Markdown **15,936 词**（旧版 13,703 词）；HTML **1.04 MB 零外链**（旧版 6.39 MB）；额外交付 `rebuild-inputs.zip`（834.4 KB 可运行复现包）与 `paper/revision-response.md`（R01–R24 逐条映射）。
  - **可见桌面 Chrome 视觉验收（0 console/page error、0 外部请求、0 重复 SVG ID、桌面与 390px 移动端均 `overflowX = 0`）**：
    - Stage 1 的视觉与排版瑕疵在 v2 中全部修净：表 4 置信区间 `E`/`D` 折行彻底消除、图 3 四框描边裁切 100% 修正、图 5 明确拆分 `openai/gpt-5.6-luna` 100 例与 held-out 样本并禁用误导分母简写、图 4 与 HTML 内置离线 `Enlarge figure` 放大功能、交互式 Claim Ledger 搜索 `C52` 精确过滤至 `1 of 52 claims`；
    - 唯一风格差异：PDF 首页仍沿用经典 LaTeX 学术双栏 Computer Modern 风格（相比官网旧 v2 的 Libertinus 摘要卡片风更偏传统学术论文风格，但可读性与严谨度更高）。
- **本案例暴露并已根治推仓的平台 Bug**：Bug #9（`dd6b5689a`）、Bug #10（`fc654efec`）、Bug #11（`8f4d2920d`）、Bug #12（`bb0c4db5f`）——重启服务后在 Stage 2 & Stage 3 全部 100% 实证生效、零复发。

### Wave 4：旗舰案例 3 — `meridian-quant`（实盘抓取阶段实证外部阻塞自检，精准落入 `attention / blocked` 等待授权）
- **隔离环境**：最新 `HEAD`（含 Bug #1–#12 全部修复），干净单提交种子工作区 `scratch/cases-redo/meridian-quant-clean`（与 `dff82dd` 完全一致的 `MISSION_BRIEF.md`、`package.json`、`.gitattributes`、`.gitignore`），完全一致的 9 个可见专家团与 `openai/gpt-6.2-sol`（`missionID = wake-39c04952efe81871d3eea3ca5542982d`）。
- **实测进展与治理验证**：
  - 子任务 1（`tsk_g00VdsBbys005KaGlwKK: Freeze and Verify Live Market Data`）成功实盘获取并独立复核全部 **14 只 Yahoo Finance ETF（35,168 条日线）**；但当前宿主网络出口到 `fred.stlouisfed.org`（`DGS3MO`/`DGS10`/`T10Y2Y`/`VIXCLS`）TLS 握手后持续 0 字节超时（宿主直测 `curl -4 -m 45` 复现 `HTTP=000 exit=28`）；
  - 系统零造假、零替换数据源：`research-studio-analyst` 与 `research-studio-fact-checker` 独立验证 14 只 ETF 与 5 组网络诊断（`data/network-diagnostics.json`）后拒绝释放不完整冻结包；Task 结算自动唤醒 Mission，Mission 精准记录 `outcome.kind = "blocked"`、`boardLane = "attention"` 与 6 项未决验收标准，明确请求操作者提供可用路由或官方原始 FRED CSV（含 URL 与 UTC 获取时间）后再续跑下游全部阶段；
  - 遥测：5 会话 / 56+ 轮 / **KV Cache 91.8%** / **0 压缩 / 0 消息报错 / 0 平台 Bug**。经用户确认，本轮案例重跑至此收口，不再续跑新案例。

### 收尾与清理记录（2026-12-15）
- **临时服务与凭据清理**：已终止隔离服务（`http://127.0.0.1:14992`，复核监听端口为 0），并彻底删除隔离目录 `scratch/redo-oc-home-wave3/data/auth.json`（全 `scratch/` 递归扫描剩余 `auth.json` 为 0）。
- **12 项缺陷修复交付提交（均已推送至 `origin/main`）**：
  - Bug #1 & #2：`f775140cb`
  - Bug #3 & #4：`5dfc9aa83`
  - Bug #5 & #6：`baf9429ce`
  - Bug #7 & #8：`2457f06c6`
  - Bug #9：`dd6b5689a`
  - Bug #10：`fc654efec`
  - Bug #11：`8f4d2920d`
  - Bug #12：`bb0c4db5f`
- **工作区保护**：全程保留仓库内既有无关脏文件，未执行任何粗暴回退或跨任务改动。



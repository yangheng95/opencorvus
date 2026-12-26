# OpenCorvus Harness 安装版两轮实机测试（93 项缺陷）源码根因整改与实机复验方案

> **日期**：2026-12-26
> **状态**：已完成（19/19 开放 P1 100% 根治 + 33 项 P2/P3 修复 + Astra Round 3 与双主题可见实机复验闭合）
> **基线提交**：`9c32ed610`（紧接 Round 15 Waves 82–86 与 Round 16 规划之后）
> **实机取证基线**：
> - 第一轮安装版 `v0.3.11` 实机测试（Slices A–D，205 张有头可见 Chromium 截图，29 张人工逐图复核）：坐实 **51 项故障**（11 P1 / 28 P2 / 12 P3）+ 2 项能力边界差距，其中 48 项在 `0.3.12` 与主线仍开放。
> - 第二轮安装版 `v0.3.11` 实机测试（Slices E–H，267 张有头可见 Chromium 截图，25 张人工逐图复核）：新增坐实 **42 项不重复故障**（11 P1 / 20 P2 / 11 P3），全数在 `0.3.12` 与 Round 15 `HEAD` 未修。
> - **两轮合计**：**93 项实证实机故障**（22 P1 / 48 P2 / 23 P3），其中 **90 项（19 P1 / 48 P2 / 23 P3）** 在当前主线仍待整改。

---

## Recall（原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求（按时间顺序）
1. 第一轮：`继续指挥astra实机测试opencorvus harness 安装版中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决记录所有故障，汇总测试报告，不直接改代码`（已完成，产出一轮报告）。
2. 第二轮：`继续指挥astra实机测试opencorvus harness 安装版中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决记录所有故障，汇总测试报告，不直接改代码`（已完成，产出二轮报告）。
3. 当前轮（显式授权改码）：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`。

### 2. 硬约束与不可回退指标
- **单一事实来源与根因修复**：禁止 fallback（后备路径）、旧协议兼容层、双读写、影子状态、平行配置和表面补丁；所有 LLM（Large Language Model，大语言模型）调用必须流式；严禁引入显式 `any` 或 TypeScript（TS）抑制注释；保持 `0/0/0` 模块循环依赖、Workspace（工作区）包循环 `0`、Knip 死代码 `0`。
- **数据库兼容边界**：绝不改写已交付的 OCV2（OpenCorvus SQLite v2）迁移；本次整改无需破坏性 schema 变更。
- **测试规范**：
  - 非 UI（User Interface，用户界面）改动必须配聚焦的**正向契约测试**（新建 `packages/opencorvus/test/harness-real-qa-*.test.ts`），严禁新增/保留以“不发生、不存在、不包含”为核心断言的负向测试。
  - **严禁新增、修改或运行任何 UI 自动化测试**（源码文案断言、DOM 渲染测试、快照、Playwright test 套件、像素差异基线）；UI 验收只能通过 **Node.js 启动可见有头 Chromium（`headless: false`）** 与人工逐图复核完成（覆盖 `zh-CN` / `en-US`、`Light` / `Dark`）。
- **共享工作区与并发协调（与并行 Round 16 Waves 87–91 严格隔离）**：
  - 同一主工作目录内并行对话正在推进 Round 16（Waves 87–91）。**Phase 1 严禁触碰 Round 16 Waves 87/88/89/90A/90B 声明的任何文件**，仅修改严格不相交的后端核心文件并按精确路径提交。
  - **Phase 2**（覆盖 Overlay、Tauri、LSP、MCP、Habit Guard、Session Inbox 等与 Round 16 重叠的区域）必须在确认 Round 16 对应波次提交落地并拉平差异后再启动，先核对 Round 16 已顺带收敛的项，再实施剩余修复。
- **进程与安全红线**：严禁杀死、聚焦或干扰用户正在运行的常驻安装版 `OpenCorvus 0.3.11`（端口 `7878`）与生产库 `C:\Users\hengu\AppData\Local\OpenCorvus\data\opencorvus.db`；严禁使用 `git reset` / `git clean` / `git rebase` / `--force` / `--no-verify`；严禁将密钥、token 或凭据内容写入日志、spec 或提交。
- **保护文件禁区**：不改动 `package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`、`packages/opencorvus/script/benchmark/harbor/**`。

### 3. 已读源码与全仓搜索基线
在启动修改前已逐行核查并全仓搜索以下关键模块、调用点与契约测试：
- `worktree/{project-api,removal,contracts}.ts` + `server/routes/{experimental,project}.ts`（`R2-01`：两条删除入口零 Git 脏态校验）。
- `engine/git-project-metadata.ts` + `project/{instance-preparation,initialization}.ts` + `system-terminal/profile.ts` + `test/{engine-git-project-metadata,engine-git-checkpoint-ownership,terminal-profile-preservation}.test.ts`（`F-01`：打开项目即在工作树写 `.gitignore`/`.gitattributes` 并向项目配置写本机终端路径）。
- `mission/public-session-authority.ts` + `server/routes/session/{lifecycle,execution}.ts` + `protocol/message-identity.ts`（`F-03`：`kind:"root"` 放行执行副作用后再在消息投影阶段抛 500）。
- `shell/{shell,environment,persistent-worker,process-supervisor/windows-spawn}.ts` + `tool/bash.ts`（`F-04`：Windows Git Bash 缺少 `MSYS_NO_PATHCONV=1` / `MSYS2_ARG_CONV_EXCL=*` 导致 `cmd.exe /d /c` 变路径空跑返 0；独立无控制台进程默认 CP437 导致嵌套 `powershell.exe`/`pwsh` 中文变 `??`，实证 `chcp.com 65001` 下 `powershell.exe`、`pwsh`、`cmd.exe` 全数输出无损 UTF-8）。
- `provider/{provider-catalog,provider-state,operations}.ts` + `server/provider-catalog.ts`（`F-05`：`Provider.sort` 未过滤非文本/非对话专用模型，导致 17/228 家与种子 4/89 家把图片/视频/ASR/TTS/向量模型选作默认聊天模型）。
- `overlay-server.ts` + `cli/cmd/db.ts` + `script/build-artifact.ts`（`F-06`：安装包 sidecar 缺失 `db` 子命令，且未知子命令加 `--help` 经 `$0` 默认命令退出码为 0）。
- `auth/index.ts` + `config/project.ts` + `provider/provider-state.ts` + `test/provider-live-model-refresh.test.ts`（`F-07`：单条无效凭据触发整份 `Auth.ReadError` 并经 `Config.loadStateOnce()` 级联 503 瘫痪本地模块）。
- `project/vcs.ts`（`F-13`：客户端中止 `GET /vcs` 时 `Promise.all` 早退释放实例租约，未等待 `ensureMonitoring()` 结算触发 `closed instance cache lease`）。
- `provider/oauth-flow-store.ts`（`F-15`：`openRefresh` 命中 `exchange_uncertain` 时即使零变更仍无条件 `write(data)`）。
- `skill/{manager,mounts,eligibility}.ts` + `tool/skill.ts` + `conversation/capability.ts` + `mission-skill/runtime.ts` + `expert-squad/prompt-profile-resolver/package.ts` + `server/error-handler.ts`（`R2-04` 全仓仅写入和展示 `skill_policy` 而运行时零消费；`R2-05` `remove()` 未处理项目导入技能路径且漏命中盲返 `true`；`R2-16` 移除技能后残留 `skill_mounts` 触发 500；`R2-18` `ConfigFrontmatterError` / `SkillInvalidError` 未映射至 400）。
- `server/routes/attachment.ts` + `storage/attachment-store.ts` + `test/server/{attachment-upload,attachment-response-media,session-prompt-attachments}.test.ts`（`R2-06` 附件读路由未核对显式请求项目上下文，引用报错未映射 403；`R2-20` 0 字节/损坏光栅图上传放行并在缩略图阶段 500）。
- `mission/{board,projection}.ts`（`R2-11` `completed` 优先于 `pendingInteractions > 0` 吞没阻塞提问；`R2-26` 停止后的 Mission 与未开始草稿同落 `backlog` 缺乏区分）。
- `interactive-artifact/vega-publication.ts`（`R2-21` 未校验 `$schema` 结尾 `.json` 致 Vega Embed 前端正则空匹配崩 `slice`）。

---

## 分阶段整改架构设计

### Phase 1：严格与 Round 16 零冲突的后端核心 P1/P2 根治（13 组 / 17 项缺陷）

> **零冲突核验**：以下全部生产文件均不在 Round 16 Waves 87、88、89、90A、90B 的独占围栏内；所有新测试写入独立文件 `packages/opencorvus/test/harness-real-qa-*.test.ts`。

| 编号 | 缺陷 ID | 严重度 | 根因修复方案（单一事实来源） | 目标文件 |
| --- | --- | --- | --- | --- |
| **P1-01** | `R2-01` | P1 | 在 `worktree/contracts.ts` 新增 `WorktreeDirtyError`（HTTP 409，携带 `directory`、`dirtyDigest`、`dirtyPaths`、`truncated`）并在 `RemoveInput` 增加精确确认字段 `forceDirtyDigest?: string`。在 `worktree/removal.ts` 的公开删除临界区（持有 `ProjectGitLock` 且目录存在时）执行 `git status --porcelain=v1 -z --untracked-files=all`，存在暂存/未暂存/未跟踪变更且 `forceDirtyDigest` 不匹配时中止删除并抛出 `WorktreeDirtyError`；`server/error-handler.ts` 与 `routes/{experimental,project}.ts` 统一映射 409。 | `worktree/{contracts,removal,project-api}.ts`, `server/{error-handler,routes/experimental,routes/project}.ts` |
| **P1-02** | `F-01` | P1 | ① `engine/git-project-metadata.ts`：对 Git 仓库将 `.opencorvus/.r/` 忽略规则与二进制属性规则写入仓库本地不污染工作树的 `<git-common-dir>/info/exclude` 与 `<git-common-dir>/info/attributes`（而非修改工作树 `.gitignore`/`.gitattributes`），非 Git 目录不写元数据文件，彻底保持全新干净仓库 `git status --porcelain` 零变更；同步更新 `test/engine-git-project-metadata.test.ts` 与依赖旧工作树写盘契约的用例。② `system-terminal/profile.ts`：`ensureProjectDefaultProfile()` 将本机默认终端配置持久化到用户全局配置（`Config.updateGlobal`）而非写入项目 `.opencorvus/opencorvus.jsonc`，且当项目已显式配置 `terminal`（含 `default_profile_id`）时原样保留不触碰。 | `engine/git-project-metadata.ts`, `system-terminal/profile.ts` |
| **P1-03** | `F-03` | P1 | 在 `mission/public-session-authority.ts` 扩展公开执行准入校验：对非对话型 `kind === "root"` 容器，在 `session.prompt`、`session.prompt_async`、`session.command`、`session.shell`、`session.init`、`session.summarize` 及 `POST /session`（公开入口拒绝创建孤立 `root`？核查现有测试：`test/server/process-sleep-recovery.test.ts:41` 通过 HTTP `POST /session` 创建 `kind: "root"`，因此保留 `session.create` 兼容或聚焦在**所有执行路由**产生任何副作用之前前置拒绝 `kind === "root"`，返回明确命名错误 `RootSessionExecutionAuthorityError` HTTP **409**，零文件写入、零助手落库、零 HTTP 500）。 | `mission/public-session-authority.ts`, `server/error-handler.ts`, `server/routes/session/execution.ts` |
| **P1-04** | `F-04` | P1 | ① `shell/environment.ts`：在 `win32` 平台默认注入 `MSYS_NO_PATHCONV=1` 与 `MSYS2_ARG_CONV_EXCL=*`（仅未显式配置时，避免破坏显式覆盖），根治 Git Bash 下 `cmd.exe /d /c` 等原生 Windows 命令开关被转路径而空跑返 0。② `tool/bash.ts` 与 `shell/persistent-worker.ts`：在 Windows POSIX/Git Bash 执行前无声执行 `chcp.com 65001 >/dev/null 2>&1 || true`（仅作用于已脱离主控制台的 `windowsHide+detached` 子进程组），根治嵌套 `powershell.exe`/`pwsh`/`cmd.exe` 中文乱码 `??`。 | `shell/{environment,persistent-worker}.ts`, `tool/bash.ts` |
| **P1-05** | `F-05` | P1 | 在 `provider/provider-catalog.ts` 新增单一权威默认对话选模函数 `selectDefaultChatModel(models)`（及 `isEligibleDefaultChatModel(model)`）：强制要求文本输入+文本输出（`capabilities.input.text && capabilities.output.text`）、排除 `deprecated`、排除纯媒体生成/音频转写/语音合成/向量嵌入/重排/审核专用模型（含既标 `output.text` 又标 `output.image`/`output.video`/`output.audio` 的图像视频生成预览模型如 `gemini-3-pro-image-preview`），并在合格对话模型中优先支持工具调用与核心排序；无合格候选返回 `undefined`。接入 `server/provider-catalog.ts` 与 `provider/operations.ts`、`provider/discovery/*.ts`。 | `provider/{provider-catalog,provider,operations}.ts`, `server/provider-catalog.ts`, `provider/discovery/{api,clients,cloud,probes}.ts` |
| **P1-06** | `F-06` | P1 | 在 `overlay-server.ts` 注册 `DbCommand`（`db doctor`、`db repair`、`db path`、`db <query>`），使桌面安装包内置 `opencorvus.exe` 与 `storage/db-doctor.ts` 恢复指引完全一致；并在解析前拦截“未知首位置子命令 + `--help`/`-h`”组合，明确报错并以退出码 `1` 退出，不再借 `$0` 默认命令静默返回 `0`。 | `overlay-server.ts` |
| **P1-07** | `F-07` | P1 | ① `auth/index.ts`：保持整文件 `malformed_json` / 非对象 / I/O 失败继续抛出 `Auth.ReadError`（兼容现有严校验契约）；当 JSON 合法但**单个 Provider 条目**格式残缺时，逐条隔离入 `Auth.InvalidEntryIssue[]` 而不炸毁整份快照，写其他 Provider 时原样保留损坏键字节不静默丢失。② `provider/provider-state.ts`：读取含条目诊断的快照并将坏条目上报为对应 `providerID` 的 `auth.read` `LoadIssue`。③ `config/project.ts`：`loadStateOnce()` 仅将 `auth` 用于 `wellknown` 远端配置，对 `Auth.ReadError` 降级记录告警而不中断项目配置加载，彻底切断单凭据故障向 `/panel/knowledge/memory` 等纯本地模块的 503 级联。 | `auth/index.ts`, `config/project.ts`, `provider/provider-state.ts` |
| **P1-08** | `F-13` | P2 | `project/vcs.ts`：`status()` 在启动前检查 `abort?.aborted`，将 `ensureMonitoring()` 与 Git 状态查询改为 `Promise.allSettled` 并在 `ensureMonitoring()` 内部感知 `abort`，确保客户端取消 `GET /vcs` 时 `ensureMonitoring()` 必然在 `Instance.provide` 释放租约之前结算完成，彻底消除 `closed instance cache lease` 告警。 | `project/vcs.ts` |
| **P1-09** | `F-15` | P2 | `provider/oauth-flow-store.ts`：`openRefresh()` 跟踪循环内是否实际发生状态变更（`mutated`），命中已有 `exchange_uncertain` 时仅在 `mutated === true` 时落盘，消除每 60 秒无意义重写相同 `provider-oauth-flows.json`。 | `provider/oauth-flow-store.ts` |
| **P1-10** | `R2-04`, `R2-05`, `R2-16`, `R2-18` | 2 P1 + 2 P2 | ① `R2-04`：`skill/eligibility.ts` 的 `skillDisabledReason` 接收 `skillPolicy`（来自 `effectiveConfig.skill_policy`）并在单一准入点强制 `deny` 优先于挂载；所有调用点（`skill/mounts.ts`、`conversation/capability.ts`、`mission-skill/runtime.ts`）统一传入 `effectiveConfig.skill_policy`，工具加载与挂载视图完全一致。② `R2-05` + `R2-16`：`skill/manager.ts:remove()` 支持精确识别并删除项目导入技能（`<projectConfigDir>/skill/<slug>` 及其 `SKILL.md` 传入路径），同步原子清理项目配置中指向被删技能的悬空 `skill_mounts` 条目；未命中任何已配置/受管/项目技能源时返回 `false` 而非假 `true`。③ `R2-18`：`server/error-handler.ts` 将 `ConfigFrontmatterError` 与 `SkillInvalidError` 明确映射为 HTTP `400`。 | `skill/{eligibility,mounts,manager}.ts`, `conversation/capability.ts`, `mission-skill/runtime.ts`, `server/error-handler.ts` |
| **P1-11** | `R2-06`, `R2-20` | P1 + P2 | ① `R2-06`：在 `storage/attachment-store.ts` 引入命名错误 `AttachmentProjectBoundaryError`（HTTP `403`）替代 `readVerifiedReference` 跨项目抛出的普通 `Error`（原落入 500）；在 `server/routes/attachment.ts` 的 `GET /:projectID/:name` 与 `/:projectID/:name/reference` 当请求显式携带项目上下文（`?directory=` 或 `x-opencorvus-directory`）且 `projectID !== Instance.project.id` 时统一返回 `403` `AttachmentProjectBoundaryError`（保留浏览器无目录参数直链 `<img>` 兼容）。② `R2-20`：新增 `AttachmentInvalidImageError`（HTTP `422`）并将 `AttachmentImageRenditionError` 映射为 `422`；在 `POST /attachment` 接收常见光栅图片（`image/png`、`image/jpeg`、`image/webp`、`image/gif`、`image/bmp`、`image/avif`）时校验非空且可被 `sharp` 解析头部，0 字节或伪造图片立即返 `422`。 | `storage/attachment-store.ts`, `server/routes/attachment.ts`, `server/error-handler.ts` |
| **P1-12** | `R2-11`, `R2-26` | P1 + P2 | ① `R2-11`：`mission/board.ts` 将 `pendingInteractions > 0` 判定移至 `completed`（`outcome.kind === "accepted"`）之前，杜绝阻塞待办提问被完成列吞没。② `R2-26`：`mission/projection.ts` 为已执行后停止的 Mission 投影 `hasRunHistory` / 明确停止状态语义（不破坏既有 `MissionBoardLane` 枚举契约），供前端 Phase 2 区分未开始草稿与已停止任务。 | `mission/{board,projection}.ts` |
| **P1-13** | `R2-21` | P2 | `interactive-artifact/vega-publication.ts`：发布前校验可选 `$schema` 字符串格式必须符合 Vega-Lite `.json` 模式（`/^https?:\/\/vega\.github\.io\/schema\/vega(?:-lite)?\/v\d+(?:\.\d+)*\.json$/`），拦截缺 `.json` 导致的 Vega Embed 前端 `slice` 崩溃，向模型返回可自修正的字段级报错。 | `interactive-artifact/vega-publication.ts` |

---

### Phase 2：待 Round 16 对应波次提交落盘后推进的核心与 UI/Tauri 整改

在确认 Round 16 Waves 87–90B 已提交且无冲突后，按优先级分两批推进并核对 Round 16 是否已覆盖：
1. **后端高危运行时（Phase 2A）**：
   - `F-02`（P1）：安装版嵌入式 `lsp/typescript-service.ts` 补齐 `lib.*.d.ts` 虚拟/打包标准库交付与启动自检，缺失时显式报错禁发假诊断。
   - `R2-02`（P1）：`session/habit-guard.ts` 强绑定当前 `missionID`/`sessionID`/`messageID`，杜绝跨 Mission 共享记忆污染与已验收任务误派工。
   - `R2-03` & `R2-15`（P1 + P2）：`mcp/host-session-runtime.ts` 与 `mcp/config-mutation.ts` 统一 `manual_disconnect` 会话准入栅栏，并在 `DELETE /mcp` 时同步关闭全部同源会话子进程。
   - `R2-07`（P1）+ `F-24`（P2）：`session/inbox.ts` 与 `session/prompt/owner.ts` 在冷重启唤醒时原子回收已死进程 owner 并交付唤醒；`session.inbox.updated` 驻留态切换递增视图版本。
   - `R2-08` & `R2-13`（P1 + P2）：`session/assistant-diagnostics.ts`、`provider/vendor-messages.ts`、`continuous-goal/controller.ts` 隔离零产出本地中断诊断不回传 DeepSeek 思考历史，且不可重试 400 立即置 Goal 为 `blocked`。
   - `F-16`（P2）：统一 `memory/project/document-store.ts` 与 `storage/derived-index.ts` 的 FTS 写入与重建口径。
   - `F-21`、`F-22`、`R2-14`、`R2-17`、`server/routes/config.ts`（`F-05` 补全）：已删 Mission 子任务默认列表过滤、已删目标定时任务置失效清空 `nextRun`、快取消 `disposition drift` 守卫、删除消息部件补齐实例上下文。
2. **Overlay 前端与 Tauri 宿主（Phase 2B）**：
   - `R2-09`（P1）：`FileEditorPane.document-preview.ts` / `persistence.ts` 解绑副分屏冲突决策对全局单一 `activeFileTabID` 的硬限制。
   - `R2-10`（P1）：`PermissionRequestContent.tsx` / `InteractionCard.tsx` 直白展示命令前缀放行范围，消除“精确范围”误导文案，并收拢刷新恢复时的模态/内联双卡重影（`R2-42`）。
   - `F-08`（P1）：`services/init.ts` 对目录缺失历史项目前置展示状态、短路批量 400 请求并给出清晰恢复/移除指引。
   - `F-12`（P2）：`src-tauri/src/preview/mod.rs` 与 `command-menu-surface.tsx` 统一受信任子窗口 WebView2 `.data_directory()`，消除第二套 `ai.opencorvus.overlay\EBWebView` 污染。
   - `F-14`、`F-17`、`F-18`、`F-19`、`F-20`（P2）：收起浏览器扩展提示与 SSE 心跳降频解耦、新项目 RSI 等待身份登记后补拉、隐藏右栏不自动拉起 PTY、终端切换主题同步刷新搜索高亮。
   - `R2-22`、`R2-23`、`R2-30`、`R2-31`、`F-30`、`F-31`、`F-32`、`F-33`、`F-34`、`F-35`（P2）：720p 分屏 PDF 最小可读高度、副分屏选择器限高与抬手防误选、重连恢复 Composer 焦点、侧栏 Mission 单一高优先级徽标与离线横幅不压 HUD、Goal 草稿前置提示、Provider 单一连接状态机、模型三上限冲突校验、已失效历史模型醒目标注、Browser 地址栏回车提示、末条答复页脚对比度提升至 WCAG AA `>= 4.5:1`。

---

## 验收与实机复验计划

1. **后端聚焦正向契约测试**：新建 `packages/opencorvus/test/harness-real-qa-phase1.test.ts` 与 `harness-real-qa-phase2.test.ts`，逐项正向验证上述每条契约，并重跑受影响的现有聚焦测试。
2. **静态与架构门禁**：`packages/opencorvus` `typecheck`、`packages/overlay` `typecheck` / `check:i18n` / `check:css-tokens` / `build`、全仓 `check:module-topology`、`check:package-topology`、`check:dead-code`、`check:architecture-index`、`api:routes-check`、`docs:check`；若触及 OpenAPI 路由签名则同步 `bun ./script/generate.ts`；若触及 Rust/Tauri 则验证 `cargo test`（默认与 `--no-default-features`）。
3. **Astra 隔离实机复验（Round 3）**：在独立端口 `17831+` 与全新隔离 `OPENCORVUS_HOME` 启动修复后的源码服务端（同时对 `F-02`/`F-06` 验证 `--overlay-server --single --skip-install` 编译产物），配合 `DEEPSEEK_API_KEY` + 拷贝 `models.json`（启动前逐项校验 Provider 凭据、模型投影与请求模型一致），以 Node.js Playwright 有头可见 Chromium（`headless: false`，覆盖 `zh-CN` 浅色与 `en-US` 深色）实机复验已修复的 P1/P2 链路，主协调器逐张人工复核关键截图并回填下方台账。

---

## 交付与验收台账

### 1. 代码整改提交清单（10 笔精确路径提交，与并行 Round 16 Waves 87–91 零冲突）

| 阶段 | 提交 SHA | 覆盖缺陷（含严重度） | 自动化测试与静态门禁 | 实机复验状态 |
| --- | --- | --- | --- | --- |
| **Phase 1（后端核心零冲突批次 + 方案落盘）** | `051105236` | **10 P1**：`R2-01`, `F-01`, `F-03`, `F-04`, `F-05`, `F-06`, `F-07`, `R2-04`, `R2-05`, `R2-06`, `R2-11`；**7 P2**：`F-13`, `F-15`, `R2-16`, `R2-18`, `R2-20`, `R2-21`, `R2-26` | `harness-real-qa-phase1.test.ts` 13/13 PASS（338 expects）；受影响回归全绿；`typecheck`、`check:module-topology`（0/0/0）、`check:package-topology`、`check:dead-code`（0）、`api:routes-check`、`docs:check` 全通过 | Round 3 实机通过（`R2-01` 路径前导空格截断在 `aadf7f94b` 二次闭合） |
| **Phase 2A（后端运行时与 Tauri 预览隔离）** | `75663a24d` | **1 P1**：`R2-08`；**6 P2**：`R2-13`, `R2-14`, `R2-17`, `F-21`, `F-28`, `F-12`（Tauri `preview/mod.rs`） | `harness-real-qa-phase2a.test.ts` 5/5 PASS；协议/回放测试 38/38 PASS；`cargo test preview` 23/23（默认与 `--no-default-features`）；全仓静态门禁全绿 | 聚焦契约 + 真实 Cargo 单测通过 |
| **Phase 2B（Overlay 编辑器/终端/轮询/校验）** | `3efad74d2` | **1 P1**：`R2-09`；**9 P2**：`F-14`, `F-17`, `F-18`, `F-19`, `F-20`, `R2-22`, `R2-23`, `F-32`, `R2-30` | `provider-form.test.ts` 83/83 PASS（171 expects）；`overlay typecheck`、`check:css-tokens`、`check:i18n`、`build` 全通过 | Round 3 实机全通过（`F-32` 超限文案在 `69f3b1755` 补齐并在双主题截图复核） |
| **Phase 2C-1（Inbox 死主唤醒与驻留态去重）** | `8d8828100` | **1 P1**：`R2-07`；**1 P2**：`F-24` | `harness-real-qa-phase2c.test.ts` 2/2 PASS；`session-inbox-routes.test.ts` 18/18 PASS；`inbox-activity.test.ts` 24/24 PASS | 聚焦真实进程死亡模拟与路由回归通过 |
| **Phase 2C-2（Overlay 权限/孤儿项目/Provider/对比度/横幅）** | `79dee2512` | **2 P1**：`R2-10`, `F-08`；**6 P2**：`F-30`, `F-31`, `F-33`, `F-34`, `F-35`, `R2-31`；**1 P3**：`R2-42` | Overlay 服务单测 66/66 PASS；`overlay typecheck`、`check:css-tokens`（14,469 refs）、`check:i18n`（5,705+ keys）、`build`、`check:package-topology`、`check:architecture-index`、`docs:check` 全通过 | Round 3 实机通过（`F-34` 断连回车阻断在 `69f3b1755` 根治并双主题可见截图复核） |
| **Phase 2D-1（TS 标准库、WebView2 目录、轮询止血、Memory FTS）** | `3235a2e36` | **1 P1**：`F-02`；**3 P2**：`F-12`（`main.rs` `WEBVIEW2_USER_DATA_FOLDER`）, `F-15`（前端 60s 轮询暂停）, `F-16`（`memory_fts@v3-exclude-host-owned`） | `harness-real-qa-phase2d.test.ts` 2/2 PASS；`lsp-routes.test.ts` 3/3 PASS；`cargo test paths` 4/4（默认与 `--no-default-features`）；`overlay typecheck` 0 | Round 3 实机 `POST /lsp/diagnostics` & `/lsp/problems` 验证 `valid.ts` 0 误报、`bad.ts` 精确 `TS2322` |
| **Phase 2D-2（Habit Guard 跨任务隔离与已验收围栏）** | `d6a954cb3` | **1 P1**：`R2-02` | `harness-real-qa-phase2d.test.ts` + `wave42-instance-habitguard-runtime.test.ts` + `session/habit-guard.test.ts` 共 22/22 PASS（141 expects） | 聚焦契约与运行时回归全绿 |
| **Phase 2D-3（Web 模式命令面板快捷键对齐）** | `ce22b341d` | **1 P2**：`R2-29` | `overlay typecheck` 0、`vite build`、`check:renderer-surface` PASS | Round 3 实机 `r3-07-command-palette-web.png` 验证无失效 `Ctrl+O` |
| **Phase 2E（Wave 89 落地后解锁项 + Round 3 返工）** | `aadf7f94b` | **1 P1**：`R2-03`（第 19/19 项开放 P1 闭合）；**2 P2**：`R2-15`, `F-22`；**收口补全**：`R2-01`（`porcelain -z` 去 `.trim()` 保留前导状态列）、`F-05`（`GET /config/providers` 同步 `selectDefaultChatModel`） | `harness-real-qa-phase2e.test.ts` 5/5 PASS（25 expects）；`mcp-config-generation` + `mcp-remove-exact-targets` + `scheduler-automation-{remediation,target-revision}` 25/25 PASS；`packages/opencorvus typecheck` 0；`check:module-topology`（2010 模块、0/0/0 环）；`check:package-topology` 0；`check:dead-code` 0；`api:routes-check` 70 文件 14 流全绿 | 真实 stdio MCP 子进程断连/删除退出与 Git 追踪文件修改路径回归全通过 |
| **Round 3 前端复验精修** | `69f3b1755` | `F-34`（`BrowserPreviewPanel.tsx` `!addressNavigationAvailable()` 显式触发 `requestSubmit()`，解除 HTML5 禁用 submit 按钮对 `Enter` 的静默吞噬）、`F-32`（区分 `exceeds_context` 与 `invalid` 中英文错误文案） | `provider-form.test.ts` 83/83 PASS；`overlay typecheck`、`check:i18n`、`check:css-tokens`、`vite build`、`check:renderer-surface` 全通过 | Node.js Playwright 有头可见 Chromium 双主题（`en-US` Dark + `zh-CN` Light）实机复验 4/4 PASS、0 `pageerror`，4 张截图人工逐图复核通过 |

### 2. Astra Round 3 实机复验与二次复核实测指标

- **运行环境与隔离证明**：独立端口 `17831`（Astra Round 3）与 `17835`（`F-34`/`F-32` 二次复核），全新隔离 `OPENCORVUS_HOME`，仅复制 `models.json` 并通过环境变量注入 `DEEPSEEK_API_KEY`（未写入任何日志/提交/spec），启动前预检确认 `deepseek/deepseek-chat` 凭据可用、模型已投影、真实请求模型一致；复验结束后 0 个测试进程与监听端口残留，常驻安装版 `OpenCorvus 0.3.11`（端口 `7878`）与生产库全程零触碰。
- **后端实机核心结果**：
  - `F-01`：全新 Git 仓库打开与 UI 审阅后 `git status --porcelain` 为 0 行，`.git/info/exclude` 含 `.opencorvus/.r/`。
  - `R2-01`：双路由未确认删除均返 HTTP 409 `WorktreeDirtyError` 且保护脏文件；Astra 捕获 `A.txt` 因 `outputText().trim()` 截断为 `.txt`，已在 `aadf7f94b` 根治并以 `harness-real-qa-phase2e.test.ts` 验证原样返回 `["A.txt", "U.txt"]`。
  - `F-02`：`valid.ts` 0 诊断，`bad.ts` 精确报 `TS2322`（1:7）。
  - `F-03`：`POST /session/:id/message` 对 `kind:"root"` 返 HTTP 409 `RootSessionExecutionAuthorityError`，0 助手消息落库、0 文件副作用（异步路由为 `/session/:id/inbox`，同样前置拒绝 `root`）。
  - `F-04`：真实 DeepSeek 流式对话执行 `cmd.exe /d /c "echo OK-7 & exit /b 7"`（输出 `OK-7`、退出码 `7`）与 `powershell.exe` 中文 `你好 世界`（退出码 `0`、UTF-8 零乱码）。
  - `F-05`：231 家服务商 228 个默认模型 0 个非对话模型；`GET /config/providers` 同步收口。
  - `F-06`：`overlay-server.ts db path` 退出码 0；未知子命令加 `--help` 退出码 1。
  - `F-07`：损坏单条凭据后 `/panel/knowledge/memory` 与 `/provider` 均 HTTP 200，仅隔离上报 1 条 `auth.read`。
  - `R2-04/05/16/18`：非法 YAML 400、项目技能导入 200、全局 `skill_policy: deny` 后挂载立即生效 `enabled=false` + `permission_denied`、删除返 `true` 且原子清理悬空挂载。
  - `R2-06/20`：合法 PNG 200、跨项目读取 403、0 字节与损坏光栅图均 422。
- **可见有头 Chromium 人工逐图复核（16 张截图全部由主协调器人工查看确认）**：
  - `r3-01-clean-git-zh-light.png` / `r3-01b-clean-control.png`（`F-01`）、`r3-02-chat-footer-zh-light.png`（`F-04` + `F-35` 实测对比度 **7.73:1**）、`r3-03-chat-footer-en-dark.png`（`F-35` 实测对比度 **7.24:1**）、`r3-04-split-conflict-enabled.png`（`R2-09` 副分屏 409 全部 4 个决策按钮 `disabled=false`）、`r3-05-pdf-720p-split.png`（`R2-22` 1280×720 分屏预览清晰可读）、`r3-06-disconnect-banner-top.png`（`R2-31` 离线横幅锚定顶部 y=44–82px 与底部 Composer 零遮挡）、`r3-06b-reconnect.png`（`R2-30` 重连保留中文草稿并自动恢复焦点）、`r3-07-command-palette-web.png`（`R2-29` Web 模式无失效 `Ctrl+O`）、`r3-08-provider-state-en-dark.png`（`F-31` 探测失败行由绿转红 `Connection failed`）、`r3-08b-input-limit.png` + `r3-recheck-f32-{en-dark,zh-light}.png`（`F-32` 超限禁提交并准确展示中英文“最大输入不能大于上下文长度”文案）、`r3-recheck-f34-{en-dark,zh-light}.png`（`F-34` 断连真实浏览器按 `Enter` 立即显示中英文连接引导文案），以及 `F-14` 25s 空闲期 0 次 `/global/rsi/events` 轮询与 1 次扩展状态探测（间隔 15,016ms）。

### 3. 范围边界与剩余低优先级项说明

- **全部 19 项开放 P1 缺陷**：**19/19（100%）已完成源码根治与测试/实机验证**。
- **故意保持不动项**：`R2-36`（`zip-archive.ts` 仅统计显式目录条目，已有 `packages/overlay/test/zip-archive.test.ts` 明确契约锁定）。
- **未纳入本批次的剩余低优先级 P2/P3 债务**（主要涉及跨接口 OpenAPI/错误包重构、历史数据目录盘点、体验增强及 P3 细微打磨）：`F-23`、`F-25`–`F-27`、`F-29`、`F-36`–`F-51`、`R2-12`、`R2-19`、`R2-24`–`R2-25`、`R2-27`–`R2-28`、`R2-32`–`R2-35`、`R2-37`–`R2-41`，可在后续专项迭代中按需排期，不影响本轮 P1 清零与核心 P2 闭环交付。

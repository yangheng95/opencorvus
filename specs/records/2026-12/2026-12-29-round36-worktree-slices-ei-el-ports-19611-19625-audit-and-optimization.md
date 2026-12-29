# OpenCorvus Harness 第三十六轮隔离工作树 Astra 实机深度审计（Slices EI–EL，端口 `19611`–`19625`）与源码根因优化方案

## 1. Recall（原始要求、硬约束、实机基线、视觉复核与全仓检索回溯）

- **用户原始要求**：`继续在新worktree指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **工作树隔离与基线**：
  - 经用户明确授权创建锁定隔离工作树 `D:\myhexin-local\opencorvus-wt-r36-19611`（临时分支 `tmp/r36-19611-ei-el`，审计基线 `bce420b58`，实机审计完成后快进同步至 `9fe60ad14`，最终合入主工作目录 `D:\myhexin-local\opencorvus` 时再次与最新 `origin/main` 对账收口）。
  - 专属隔离端口段：`19611`–`19614`（审计服务端）与 `19621`–`19624`（严格流式本地模拟大语言模型 Large Language Model，LLM），复验专用端口 `19615` / `19625`；审计与复验结束后全部端口核验空闲、零残留进程。
- **硬约束（摘自 `AGENTS.md`）**：
  1. 先完成四路实机审计、全部用户界面（User Interface，UI）缺陷高分辨率截图人工审阅、共享机制横向审计与方案落盘（`specs/records/2026-12/**` 及双索引 `specs/README.md`、`specs/records/2026-12/README.md`），校验 `bun run check:architecture-index` 后再修改源码。
  2. 所有 LLM 交互保持严格流式（`nonStreamingCount === 0`）；每项能力仅保留单一当前实现与单一事实来源，禁止后备路径（fallback）、旧协议兼容层、影子状态、host 端流程门与合成消息。
  3. 非 UI 改动配备聚焦正向契约测试，禁止纯负向断言测试；禁止新增、修改或运行任何 UI 自动化测试。
  4. UI 验收必须启动真实编译产物 `/ui/`（`packages/overlay/dist-vite`），使用 Windows Node.js Playwright 有头可见 Chromium（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）逐张打开高分辨率截图人工视觉复核；桌面端聚焦，不主动扩展移动端。
  5. 同一交付分支仅由主工作目录 `D:\myhexin-local\opencorvus` 精确提交并经 `git fetch origin && git merge --no-edit origin/main` 与完整 `.husky/pre-push` 推送，严禁覆盖主工作区预存无关脏改动，严禁 `--no-verify`、`git reset`、`git clean`、变基（rebase）或强制推送（force push）；核实提交进入本地和远端主线后再清理临时工作树与临时分支。
- **四路并行只读 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`）实机审计总览（全部 100% 严格流式，总计 613/613 流式请求、`nonStreamingCount = 0`）**：
  - **Slice EI（`19611`/`19621`，运行时/恢复/回放导入/倒带/Git 锁并发/连续目标/任务/记忆）**：34 组实机探针（`go001`–`go034`）、384 HTTP（Hypertext Transfer Protocol，超文本传输协议）请求、931 SSE（Server-Sent Events，服务端推送事件）帧、5 次冷重启、SQLite `integrity_check=ok` & `foreign_key_check=[]`、**139/139 严格流式**；确认 3 项 P1 根因（`EI-01`–`EI-03`）。
  - **Slice EJ（`19612`/`19622`，命令行界面 Command-Line Interface，CLI / HTTP / OpenAPI / JavaScript 软件开发工具包 Software Development Kit，SDK / 智能体客户端协议 Agent Client Protocol，ACP / 模型上下文协议 Model Context Protocol，MCP / 伪终端 Pseudoterminal，PTY / Skill / Provider / RSI）**：117 CLI、673 HTTP、91 JS SDK（69 方法）、33 ACP、69 MCP、38 PTY、**99/99 严格流式**；确认 6 项根因（`EJ-01`–`EJ-06`）。
  - **Slice EK（`19613`/`19623`，桌面 Web UI 主核心工作流与全部 19 项设置页）**：16/16 桌面矩阵（EN/ZH × Light/Dark × `1440×900`/`1100×760` × 100%/125%，外加 `1024×768`）、304/304 设置页矩阵视图、751 PNG 截图、915 次交互、0 页面错误、**293/293 严格流式**；确认 8 项根因（`EK-01`–`EK-08`），全部关键缺陷截图已人工高分辨率 `read_file` 复核。
  - **Slice EL（`19614`/`19624`，桌面 Web UI 右侧工作台/分屏/文件与多格式查看器/全部 13 类交互产物/Git 审阅/终端/Side Chat/隔离浏览器）**：16/16 桌面矩阵、全 13 类交互产物、337 PNG 截图、536 次交互、0 页面错误、**82/82 严格流式**；确认 9 项根因（`EL-01`–`EL-09`），全部 9 项缺陷截图已人工高分辨率 `read_file` 复核。
- **对账最新主线提交后的收口裁决（共 26 项发现 -> 4 项主线既有已修 + 1 项脏 i18n 显式顺延 + 21 项在隔离工作树全量根治验证，其中 `EL-04` 后端与服务层在合入前已被并行提交 `6a1375e25` 以同等语义合入，本轮补齐冲突文件名红字样式与双端正向回归测试）**：
  - **同期主线已根治（4 项，不再重复实现）**：`EJ-03`（`8389397c2` `server/routes/rsi.ts` 精确按属性缺失判 428）、`EK-04`（`e7687b9cf`/`fb6f470b9` `conversation.01-shell.css` 底部 `padding-block-end` 补足 `--conversation-edge-fade-size`）、`EL-02`（`96d5ee21e` `BrowserDevToolsDrawer.tsx` 为短分屏设置面板滚动与舞台最小高度）、`EL-05`（`24f9af057` `packages/util/src/http-url.ts` 拒绝主机名空白与 `%xx` 编码空白）。
  - **合入时主线并行已收敛部分**：`EL-04` 的 `packages/opencorvus/src/file/{contracts,indexing}.ts` 与 `packages/overlay/src/services/file-git-status.ts` 及徽章/圆点样式已在并行提交 `6a1375e25` 落地；本轮保留主线实现不重复覆写，净增补齐 `packages/overlay/src/styles/primitives/file-row.css` 中冲突文件行名（`.oc-file-row[data-git-status="conflicted"][data-git-status-scope="file"]:not([data-ignored="true"]) .oc-file-row__name`）红字样式以及后端与前端正向契约回归测试。此外，`packages/opencorvus/src/server/routes/skill.ts` 在合入时存在并行任务未提交改动（添加 `ConfigCandidateValidationError.Schema`），本轮严格保留该脏文件不触碰，仅通过干净的 `packages/opencorvus/src/skill/mounts.ts` 前置校验令 `PATCH /skill/mount` 返回既有 OpenAPI 声明的 `SkillSelectionError(not_installed)` 根治 `EJ-01`。
  - **因主工作区预存脏双语词典显式顺延（1 项）**：`EK-08`（Floating Status HUD 在定时任务运行会话中将人工输入数标为无限定“轮/turns”，修改文案需改动主工作区预存脏文件 `packages/overlay/src/i18n/{en-US,zh-CN}.json`）。
  - **本轮主工作目录净增交付（20 项全新根治 + `EL-04` 文件名样式补全与双端回归 + 纯净 HEAD OpenAPI/SDK/双语 API 文档同步）**：Wave 191（后端/运行时/CLI/ACP/Skill/Provider 8 项净增改动 + `EL-04` 后端回归测试 + 纯净 HEAD OpenAPI/JS SDK/双语 API 文档同步）与 Wave 192（Overlay 桌面界面 12 项，零触碰 `en-US.json`/`zh-CN.json`）。

---

## 2. 共享机制横向审计与单源根治设计（21 项）

### 2.1 Wave 191 — 后端、运行时、CLI、ACP、Skill、Provider 与文件状态（9 项 + 契约同步）

1. **`EI-01`（P1 · Bug）Rollout 导入未将导入助手消息标为非本地历史证据且保留 `pendingDelivery`，导致冷重启恢复破坏导入历史**：
   - **根因**：`packages/opencorvus/src/session/rollout-hydration.ts` 在导入助手消息时仅保留既有 `source.copySources`，未按 `session.sql.ts:199` 的既有契约（`localAssistantSql`：`json_type(data, '$.copySources') IS NULL`；`/** Copied history is evidence from its source, including an empty copySources list. */`）为导入助手消息标注 `copySources: []`；同时 `rebindUser` 未像 `fork-history.ts:190` 那样剥离 `pendingDelivery`。结果中段导出（如开放压缩后导出，见 `compaction-open-message.test.ts`）的未结助手消息入库后，会在下次服务重启被 `unfinishedLocalAssistantSql` 与 `interrupted-assistant-recovery.ts:184` 误判为本地崩溃并改写为 `ProcessExecutionInterruptedError`。
   - **单源根治**：在 `prepareRolloutMessages` 为所有导入助手消息标注非本地历史证据 `copySources`（保留重映射后的 `source.copySources`，否则写入空数组 `[]`），并在 `rebindUser` 剥离 `pendingDelivery`（同时保持导入用户消息不写 `copySources`，维持 `conversation_user_fts` 检索不变）。这样既完整保留开放压缩后的合法导入回放，又令启动崩溃恢复与倒带统一将导入助手消息识别为非本地证据、永不破坏导入历史。
2. **`EI-02`（P1 · Bug）跨项目导入会话执行 `POST /session/:id/rewind` 抛出 HTTP 500 `SnapshotIntegrityError`**：
   - **根因**：`SessionEventLog.importJsonl` 保留了原项目的 `patch` 分片（携带原项目快照 Git 树对象 OID）但未标记导入边界；`packages/opencorvus/src/session/rewind.ts` 仅过滤 `copySources === undefined`，误将导入消息视为当前工作区文件所有者，在目标项目快照仓库执行 `git ls-tree <原项目OID>` 触发 `fatal: not a tree object` 500 错误（且同项目导入时更会错误回滚实时工作区文件）。
   - **单源根治**：在 `insertRolloutMessages` 的同一 SQLite 即时写事务内将本批导入消息 ID 集合写入 `SessionTable.metadata.rolloutImportedMessageIDs`（保留全部原始历史证据与 `conversation_user_fts` 检索不变）；`SessionRewind.planRewind` 排除 `copySources !== undefined` 与 `rolloutImportedMessageIDs` 中的导入消息，使其仅作为历史证据、绝不拥有目标工作区文件回滚权，而后续在导入会话中新产生的本地编辑仍可正常倒带。
3. **`EI-03`（P1 · Bug）无关 Git 操作持锁期间同项目全部会话与 Mission 中止超时返回 `409 TaskCancellationIncompleteError`**：
   - **根因**：`packages/opencorvus/src/session/prompt/owner-settlement.ts` 的 `worktreeRelease` 在每次会话提示终止时无条件调用 `ProjectGitLock.withLease`，即便普通主工作区会话从未拥有任何工作树所有权标记。横向对照 `engine/ownership.ts` 的 `Ownership.Worktree.captureTaskRelease` 可见，Task 结算已先检查磁盘标记、空集直接返回不争锁，仅 Session 结算漏掉该前置检查。
   - **单源根治**：在 `worktreeRelease` 中先执行 `Ownership.Worktree.snapshot(authority.primaryWorktreeDir)` 并校验 `requireCompleteRelease`（保持观测异常 fail-closed）；仅当存在归属 `authority.sessionID` 的有效工作树标记时才申请 `ProjectGitLock.withLease` 并在锁内复核删除，零标记会话立即放行，彻底消除无关 Git 锁对中止路径的级联阻塞。
4. **`EJ-01`（P2 · Bug）`PATCH /skill/mount` 针对未安装 Skill 抛出未声明的 `ConfigCandidateValidationError`**：
   - **根因**：`packages/opencorvus/src/skill/mounts.ts` 在 `Config.updateProjectPatch` / `Session.mergeConfigOverlayInProject` 回调中校验目标 Skill，但配置写入管线先行执行 `ConfigCandidateValidation`（`assertSkillMountConfig`），抢占抛出 `ConfigCandidateValidationError`，既违背兄弟接口 `POST /skill/mount/batch` 的 `SkillSelectionError(not_installed)`，也逃逸 `server/routes/skill.ts` 声明的 400 联合类型。
   - **单源根治**：在 `SkillMount.setOverride` 写入前先基于 `EffectiveConfig.catalog(...)` 与 `Config.getProject()` 投影矩阵执行同一 `assertOverrideTarget` 校验（完整保留 `override: null && hadExistingOverride` 的失效挂载自愈能力），同时保留写入锁内的二次复核；合入主工作目录时保留并行任务在 `server/routes/skill.ts` 上的未提交修改。
5. **`EJ-02`（P2 · Bug）ACP `session/load` 与 `session/fork` 重放已完成/失败工具调用丢失结构化 `locations`**：
   - **根因**：`packages/opencorvus/src/acp/agent-events.ts` 仅在 `running` 分支调用 `toLocations(part.tool, part.state.input)`，`completed` 与 `error` 终态分支遗漏 `locations`，导致重载后编辑器丧失结构化跳转路径。
   - **单源根治**：在 `projectTool` 中对非 `pending` 状态统一计算 `locations = toLocations(part.tool, part.state.input)` 并同时附带于 `in_progress`、`completed`、`failed` 通知。
6. **`EJ-04`（P2 · Bug）CLI 任意位置出现 `completion` 词元绕过 `--strict-command` 与全局严格校验**：
   - **根因**：`packages/opencorvus/src/cli/registry.ts` 无条件调用 yargs 内置 `cli.completion(...)`，其在参数分发与 `strict()` 校验前扫描全部位置参数，导致 `ej-nothing completion --strict-command` 或 `completion --log-level invalid` 均以退出码 0 打印补全脚本。
   - **单源根治**：仅在动态补全协议 `completing === true`（`--get-yargs-completions`）时挂载 `cli.completion(...)`；常规运行下将 `completion` 注册为遵循同一严格解析器的零参数子命令（`.strict()`、无多余位置参数），在其已校验的 `handler` 内输出补全脚本。
7. **`EJ-05`（P3 · Fragmentation）服务商连通性测试丢弃共享错误分类（状态码、可重试性、配额耗尽类型）**：
   - **根因**：`packages/opencorvus/src/provider/operations.ts` 在捕获 `APICallError` 时仅脱敏消息并折叠为单一 `code: "request_failed"`，未复用 `provider/error.ts` 的共享分类器。
   - **单源根治**：在 `testProviderConnection` 的错误处理中对 `APICallError` 调用共享 `ProviderError.parseAPICallError` 与 `ProviderError.quotaExhaustedSignal`，向 `ProviderConnectionTestResult` 安全投影可选字段 `statusCode`、`isRetryable` 与 `errorKind`（`"quota_exceeded" | "rate_limited" | "auth_failed" | "context_overflow" | "api_error"`），严格不暴露响应头与响应体。
8. **`EJ-06`（P3 · Contradiction）`DefaultSkillRefSchema` 仅靠 `superRefine` 校验导致 OpenAPI 缺失格式约束**：
   - **根因**：`packages/opencorvus/src/skill/default-skill-ref.ts` 未声明静态正则模式，OpenAPI 仅导出裸 `{"type": "string"}`。
   - **单源根治**：将 `DefaultSkillRefSchema` 收敛为单一 `.regex(DEFAULT_SKILL_REF_PATTERN, { error: ... })`（零前瞻/后顾的 JSON Schema 2020-12 兼容正则 `^default/skill/(?:[^\s/\\](?:[^/\\\r\n]*[^\s/\\])?)$`）并附带规范 `description`/`examples` 元数据，既导出 OpenAPI 格式契约又仅产出单条清晰 Zod 校验错误。
9. **`EL-04-BE`（Medium · Contradiction）`GET /file/status` 丢弃 Git 未合并冲突标记将 `UU` 退化为 `modified`**：
   - **根因**：`packages/opencorvus/src/project/vcs-porcelain.ts` 已正确识别 `row.conflicted`，原 `file/indexing.ts` 与 `file/contracts.ts` 仅保留三态。
   - **收敛与验证**：主线并行提交 `6a1375e25` 已以同等单源设计合入 `"conflicted"` 状态与冲突最高优先级聚合；本轮以新增后端正向契约回归测试覆盖 `UU` 冲突投影验证。
- **纯净 HEAD 契约同步**：在无脏路由文件的隔离工作树基于已提交 `HEAD` 重生成 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/{sdk,types}.gen.ts` 与双语 `packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`，验证 `api:routes-check --treeish HEAD` 与 `docs:check` 全绿。

### 2.2 Wave 192 — Overlay 桌面端界面（12 项，零修改 `en-US.json`/`zh-CN.json`）

10. **`EK-01`（Medium · Bug）归档筛选后丢失同名消歧标识且永久删除确认无法区分请求**：
    - **根治**：在 `components/settings/ArchivePanel.rows.tsx` 规范化并优先采用后端 `WorkLedgerItemRow.disambiguator`（与 `components/work-ledger/row-actions.ts` 共用同一后端预过滤消歧真源，仅在缺失时退回列表碰撞计算）；在 `ArchivePanel.tsx` 永久删除确认正文中保留主线 `d227c4513` 新增的子任务范围披露，同时补充已存请求摘录（`t("mission.conversation.saved_request") · <excerpt>`）。
11. **`EK-02`（Medium · Bug）离线/重连浮条遮挡 Missions 与 Artifact Space 页面标题**：
    - **根治**：在 `styles/surfaces/conn-banner.css` 为 `body:has(.conn-banner) :is(.mission-board-activity, .artifact-space-activity)` 统一施加实测 `calc(var(--ui-conn-banner-clearance) + var(--ui-gap-md))` 顶距并匹配画布背景，确保离线与重连横幅永不压盖标题与头部操作区，且各视图只获单一净空不叠加。
12. **`EK-03`（Medium · Contradiction）Missions 看板在健康确认阶段误报后端不可达**：
    - **根治**：在 `components/MissionBoard.model.ts` 与 `MissionBoard.tsx` 复用 `utils/connection-presentation.ts` 的 `connectionPresentation(appStore.connectionStatus, messageStore.sseStatus)`，导出 `backendOffline`（`status === "offline"`），仅当存在真实读取失败（`missionBoardStore.error`）或真正离线时才呈现看板不可达告警，连接确认阶段（`connecting`）由全局 `ConnectionBanner` 单一表达恢复进度。
13. **`EK-05`（Medium · Contradiction）Quick Open 在 `@符号` 与 `:行号` 模式下仍宣传不可用的 `Alt+Enter 分屏打开`**：
    - **根治**：在 `components/QuickOpenDialog.tsx` 基于 `parsedQuery().mode === "file"` 推导单一 `supportsSplit` 能力，非文件跳转模式自动剔除页脚文案中的 `Alt+Enter` 分屏提示段（兼容中英文既有 `quick_open.hint` 零修改词典），确保展示与行为一致。
14. **`EK-06`（Low · Contradiction）Squad Market 搜索零命中时将顶部随附库存徽章改写为 `0`**：
    - **根治**：在 `components/settings/market-model.tsx` 中即便 `marketSource()` 在途变化仍按相同目录持久化未筛选 `catalogTotalCount`；若筛选响应落定时 `catalogTotalCount() === null` 则发起轻量 `{ limit: 1 }` 未筛选总数读取；且 `marketCountText()` 仅在当前响应本身无 `query` 且无 `productPillar` 筛选时才使用 `result.count` 补位，搜索筛选绝不篡改随附库存总数。
15. **`EK-07`（Low · Fragmentation）Quick Open 中文界面下符号类别显示原始英文 `FUNCTION`**：
    - **根治**：在 `components/QuickOpenDialog.tsx` 接入既有 `localizedSymbolKindLabel(sym.kind, sym.detail)`（`utils/symbol-kind.ts`），与编辑器面包屑及大纲保持单源本地化一致。
16. **`EL-01`（High · Bug）Side Chat（及横向同源 `session-inbox`）在 4xx 拒收后复发已中止消息 ID 陷入永久 HTTP 409**：
    - **根治**：在 `services/composer-draft.ts` 导出共享判定函数 `shouldForgetComposerSubmission(error)`（精确匹配 `ApiError` 4xx 客户端终态拒收，网络抖动与 5xx 仍保留幂等 ID），在 `components/SideChatPanel.session.tsx` 与 `services/session-inbox.ts` 的 `catch` 分支调用 `forgetComposerSubmission`，同时保留草稿正文与引用。
17. **`EL-03`（High · Bug）Git Review 在 15 秒通用超时点截断高负载下本会成功的 `GET /vcs/status`/`log`/`stash`**：
    - **根治**：在 `services/meta.ts` 为 `loadVcsStatus`、`loadVcsLog`、`loadVcsStashes` 统一配置与后端 Git 上限对齐的 `60_000` ms 超时，通过 `shareResourceRead` 按 `(endpoint, authority.revision, directory)` 合并同源在途只读请求，并在 VCS 变更操作后失效在途读取。
18. **`EL-04-UI`（Medium · Contradiction）File Explorer 将未合并冲突文件标为普通 `M`（Modified）**：
    - **根治**：在主线 `6a1375e25` 已有 `"conflicted"` 优先级 4、`U` 徽章、`t("rsi.operation.conflict")` 标签与徽章/父目录圆点危险色基础上，补齐 `styles/primitives/file-row.css` 中冲突文件行名红字样式（`var(--bad)`），令冲突文件与新增/修改/删除文件名着色规则保持一致。
19. **`EL-06`（Medium · Fragmentation）隔离浏览器截图条在切换标签页后不标明来源页面即允许发送至对话**：
    - **根治**：在 `components/BrowserDockLive.tsx` 与 `styles/surfaces/inspector.05.01-browser.live.css` 为截图条渲染清晰的来源页面标题与 URL（`.browser-live-shot__meta`，附带完整 URL `title` 提示，窄分屏下自适应折行至操作组上方保证标题与 URL 完整可读），并在当前活动标签页或 URL 与截图来源不一致时标记 `data-stale-page="true"` 琥珀色警示态。
20. **`EL-07`（Medium · Bug）Side Chat 展开错误 `Details` 后 `Dismiss` 按钮被列折行推出可视区**：
    - **根治**：在 `styles/surfaces/side-chat.css` 对 `.side-chat-panel > .oc-feedback` 明确设置 `flex-wrap: nowrap; align-items: stretch; overflow: hidden;`，令 `.oc-feedback__copy` 独立纵向滚动（`flex: 1 1 auto; min-height: 0; overflow-y: auto;`）并将 `.oc-feedback__actions` 固定在底部（`flex: 0 0 auto;`），保证 `Dismiss` 永不溢出。
21. **`EL-08` & `EL-09`（Medium + Low · Bug/Contradiction）PowerPoint 短分屏缩略图压缩至 4 px 且紧凑查找下概览按钮 `aria-expanded` 失真**：
    - **根治**：在 `components/OfficePreview.css` 将 `.office-preview .slide-overview` 的 `max-height: 24%` 替换为 `min-height: calc(96px * var(--ui-scale))`，确保极矮分屏下缩略条稳定保持 96 px 可用高度；在 `components/OfficePreview.tsx` 引入单一 `overviewVisible = () => overview() && !compactFind()` 驱动渲染、`data-active` 与 `aria-expanded`，且在紧凑查找态显式点击概览按钮时自动关闭查找并展开幻灯片缩略条。

---

## 3. 验证与交付计划

1. **后端/CLI/ACP/Skill/Provider/File 正向契约测试**：新增 `packages/opencorvus/test/round36-worktree-slices-ei-ej-remediation.test.ts`（正向契约断言，覆盖全部 9 项后端根因），并回归 `compaction-open-message.test.ts` 与 `packages/overlay` 纯逻辑单测（`round36-ek-el-contracts.test.ts`、`file-git-status.test.ts`，零 DOM/UI 自动化）。
2. **全量静态门禁与纯净 HEAD OpenAPI/SDK/文档校验**：`packages/opencorvus` / `packages/sdk/js` / `packages/overlay` `tsc --noEmit`、`packages/sdk/js build`、`docs:api`、`api:routes-check --treeish HEAD`、`docs:check`、`check:module-topology`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、`packages/overlay build`（含 `check:renderer-surface`）。
3. **真实可见有头 Chromium 实机视觉复核（端口 `19615`/`19625`）**：Windows Node.js Playwright（`headless: false`、`deviceScaleFactor: 1`、`--force-device-scale-factor=1`）连接工作树实时服务 `/ui/`，逐项复验 `EK-01..03`、`EK-05..07`、`EL-01`、`EL-03..04`、`EL-06..09` 并逐张 `read_file`（`high`）人工审阅修复后截图，验证 `nonStreamingCount === 0` 与端口/进程零残留。
4. **主工作目录汇入、精确提交、远端合并推送与临时工作树清理**：核查主工作目录最新脏文件边界（保留所有预存/并发无关修改），在 `D:\myhexin-local\opencorvus` 完成分波次精确提交、`git fetch origin && git merge --no-edit origin/main`、通过完整 `.husky/pre-push` 推送至 `origin/main`，确认提交进入本地与远端主线后核实并清理临时工作树 `D:\myhexin-local\opencorvus-wt-r36-19611` 与分支 `tmp/r36-19611-ei-el`。

---

## 4. Delivery Ledger（交付与验证台账）

### 4.1 源码与测试变更清单（主工作目录净增提交范围）

- **Wave 191 后端 / CLI / ACP / Skill / Provider（8 处净增源码 + 1 份正向契约测试套件，覆盖 9 项后端验收）**：
  - `packages/opencorvus/src/session/rollout-hydration.ts`（`EI-01`、`EI-02`）
  - `packages/opencorvus/src/session/rewind.ts`（`EI-02`）
  - `packages/opencorvus/src/session/prompt/owner-settlement.ts`（`EI-03`）
  - `packages/opencorvus/src/skill/mounts.ts`（`EJ-01`；并发脏文件 `packages/opencorvus/src/server/routes/skill.ts` 保持未触碰）
  - `packages/opencorvus/src/acp/agent-events.ts`（`EJ-02`）
  - `packages/opencorvus/src/cli/registry.ts`（`EJ-04`）
  - `packages/opencorvus/src/provider/operations.ts`（`EJ-05`）
  - `packages/opencorvus/src/skill/default-skill-ref.ts`（`EJ-06`）
  - `packages/opencorvus/test/round36-worktree-slices-ei-ej-remediation.test.ts`（覆盖 `EI-01..03`、`EJ-01..02`、`EJ-04..06` 及主线 `6a1375e25` 的 `EL-04-BE` 回归）
- **纯净 HEAD OpenAPI / JS SDK / 双语 API 参考同步**：
  - `packages/sdk/openapi.json`
  - `packages/sdk/js/src/gen/sdk.gen.ts`
  - `packages/sdk/js/src/gen/types.gen.ts`
  - `packages/web/src/content/docs/reference/api.mdx`
  - `packages/web/src/content/docs/zh-cn/reference/api.mdx`
- **Wave 192 Overlay 桌面端界面（17 处源码/样式 + 2 份纯逻辑单测，零触碰 `en-US.json`/`zh-CN.json`）**：
  - `packages/overlay/src/components/settings/ArchivePanel.rows.tsx`、`packages/overlay/src/components/settings/ArchivePanel.tsx`（`EK-01`）
  - `packages/overlay/src/styles/surfaces/conn-banner.css`（`EK-02`）
  - `packages/overlay/src/components/MissionBoard.model.ts`、`packages/overlay/src/components/MissionBoard.tsx`（`EK-03`）
  - `packages/overlay/src/components/QuickOpenDialog.tsx`（`EK-05`、`EK-07`）
  - `packages/overlay/src/components/settings/market-model.tsx`（`EK-06`）
  - `packages/overlay/src/services/composer-draft.ts`、`packages/overlay/src/components/SideChatPanel.session.tsx`、`packages/overlay/src/services/session-inbox.ts`（`EL-01`）
  - `packages/overlay/src/services/meta.ts`（`EL-03`）
  - `packages/overlay/src/styles/primitives/file-row.css`（`EL-04-UI` 冲突文件名红字补齐；`file-git-status.ts` 与徽章/圆点样式已由 `6a1375e25` 落地）
  - `packages/overlay/src/components/BrowserDockLive.tsx`、`packages/overlay/src/styles/surfaces/inspector.05.01-browser.live.css`（`EL-06`）
  - `packages/overlay/src/styles/surfaces/side-chat.css`（`EL-07`）
  - `packages/overlay/src/components/OfficePreview.css`、`packages/overlay/src/components/OfficePreview.tsx`（`EL-08`、`EL-09`）
  - `packages/overlay/test/round36-ek-el-contracts.test.ts`、`packages/overlay/test/file-git-status.test.ts`

### 4.2 自动化正向契约测试与静态门禁结果

- `packages/opencorvus/test/round36-worktree-slices-ei-ej-remediation.test.ts`：**9 pass / 0 fail（52 assertions）**
- `packages/opencorvus/test/compaction-open-message.test.ts`：**6 pass / 0 fail**（验证开放压缩回放与 `EI-01` 兼容无回归）
- `packages/opencorvus/test/round20-backend-coherence.test.ts`（`A07` 回放 `conversation_user_fts` 检索）：**PASS**
- `packages/overlay/test/round36-ek-el-contracts.test.ts` + `packages/overlay/test/file-git-status.test.ts`：**8 pass / 0 fail（51 assertions）**（纯 TypeScript 服务与工具单测，零 UI/DOM 自动化测试）
- 类型检查与构建：`packages/opencorvus typecheck`、`packages/sdk/js typecheck`、`packages/overlay typecheck`、`packages/overlay build`（含 `check:renderer-surface`）全绿。
- 仓库门禁：`check:module-topology`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:i18n`、`check:css-tokens` 全绿。

### 4.3 真实可见有头 Chromium 视觉复核记录（端口 `19615`/`19625`，`headless: false`，`deviceScaleFactor: 1`，`pageErrors: []`，`nonStreamingCount: 0`）

全部 13 张修复后高分辨率截图均经 `read_file(MediaResolution="high")` 人工审阅确认通过（存档路径前缀 `C:\Users\hengu\.gemini\antigravity\brain\9a30cbcf-c3a1-4c2e-9d7c-56fc7d0df53d\scratch\r36-verify\shots\`）：

1. `01-ek01-archive-filtered-confirm-en.png`（`EK-01`）：归档搜索 `#db7d` 仅剩 1 行时仍保留后端消歧 `Release matrix (#db7d)`，删除确认弹窗完整呈现 `Saved request · Audit Atlas release checklist beta-992 for canary verification`。
2. `02-ek06-market-zero-zh.png`（`EK-06`）：Squad Market 零命中搜索 `zzzzqqqqvvvv99998888` 后顶部库存徽章稳定维持 `117 个随附专家团`。
3. `03-ek05-ek07-quick-open-symbol-zh.png` & `04-ek05-quick-open-line-zh.png`（`EK-05`、`EK-07`）：`@est` 中文符号列表展示本地化类别 `函数 estimateCost L6`；`@` 与 `:` 模式页脚均不再展示不可用的 `Alt+Enter 分屏打开`（收敛为 `Enter 打开 · :行号 跳转 · @符号 导航`）。
4. `05-el04-explorer-conflict-zh.png`（`EL-04`）：File Explorer 冲突文件 `conflict.txt` 显示醒目红字文件名与粗体红色 `U` 徽章（`aria-label="版本冲突"`）。
5. `06-el08-pptx-short-split.png`（`EL-08`）：`500 px` 矮分屏下 PPTX 幻灯片缩略条保持清晰 `96 px` 高度（画布 `98×54 px`）。
6. `07-el09-pptx-compact-find.png` & `07b-el09-pptx-overview-restored.png`（`EL-08`、`EL-09`）：`286 px` 紧凑查找（`data-compact-find="true"`）下概览按钮正确同步 `aria-expanded="false"` 且未高亮；点击概览按钮自动关闭查找并恢复 `96 px` 缩略条（`aria-expanded="true"`）。
7. `08-el07-side-chat-error-details.png`（`EL-01`、`EL-07`）：Side Chat HTTP 409 展开 `Details` 在 `.oc-feedback__copy` 内纵向滚动、`Dismiss` 稳固停靠于面板内不溢出，且 409 后重发自动轮换新 `messageID`。
8. `09a-el06-same-page-shot.png` & `09-el06-browser-screenshot-origin.png`（`EL-06`）：窄分屏隔离浏览器截图条双行清晰呈现完整标题 `Atlas Release Dashboard A` 与完整 URL `http://127.0.0.1:19625/r36/page-a`；切换至新标签页后立即呈现琥珀色 `data-stale-page="true"` 警示底色与 URL 高亮，操作组零裁切。
9. `10-ek02-ek03-missions-conn-banner.png` & `11-ek02-space-conn-banner.png`（`EK-02`、`EK-03`）：`.conn-banner`（`bottom=82`）与 `Missions`、`Artifact Space` 页面标题（`top=94`）均具 `12 px` 清晰净空；连接确认阶段 `connecting` 下零误报后端不可达错误告警。

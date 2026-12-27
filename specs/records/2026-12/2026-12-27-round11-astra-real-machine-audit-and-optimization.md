# Round 11 Astra 实机深度审计与源码优化方案

- **日期**：2026-12-27
- **审计轮次**：Round 11（4 路独立只读 Astra 切片 `AM` / `AN` / `AO` / `AP` + Round 10 解锁的 `file/index.ts` 复核）
- **审计基线与并发状态**：审计起始基线 `69d0b13ef`；审计结束时共享主线推进至 `5a5e152da`，原并行脏文件（`derived-index.ts`、`ChangesPanel.tsx`、`PermissionsPanel.tsx` 等）均已合入主线，实时 `git status --short` 确认本轮 **43/43 项缺陷全部具备零碰撞源码修复路径**（严格不触碰并行脏 `packages/overlay/src/i18n/*.json`）
- **隔离审计端口**：`18421`（Slice AM）、`18422`（Slice AN）、`18423`（Slice AO）、`18424`（Slice AP），全部已核验 `0 LISTENING`；本轮修复后可见 Chromium 实机视觉复核端口：`18425`

---

## Recall（实施前完整上下文、证据与硬约束）

### 1. 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 2. 硬约束与共性横向审计（`AGENTS.md`）
1. **先读源码、横向审计并落盘方案，再改代码**：全部核心源码均已实读核验，方案落盘于 `specs/records/2026-12/` 后再实施。
2. **单一事实来源**：禁止 fallback、旧协议兼容层、双读写、影子状态、显式 `any` 或 TypeScript 抑制。
3. **关键共性横向审计结论**：
   - **目录准入与中断回收收敛（`AM-01` P1）**：横向审计 `ProjectDirectoryAdmission.acquire` 全部 12 处生产调用点（`project/registration-authority.ts`、`worktree/removal.ts`、`worktree/reset.ts`、`worktree/owners.ts`、`project/deletion-cleanup.ts`、`project/promotion-*.ts`、`project/implicit-*.ts`）及 `project/project-registry.ts`。`projectReclamation`（`directory-admission.ts:234-254`）已明确声明“回收子工作树仅围栏其自身及后代，不冻结父项目或兄弟目录”，但 `ProjectDirectoryAdmission.acquire`（`directory-admission.ts:432-477`）仍使用无方向对称 `overlaps`，导致中断的子工作树 `reclamation` 永久阻断父项目 `registration` 以及精确重试 `DELETE /experimental/worktree` 本身。在 `directory-admission.ts` 抽出唯一准入冲突判定：子目录的 `reclamation` 不阻断严格祖先目录的 `registration`，而祖先的任何准入仍围栏全部后代，父目录的 `reclamation` 仍与所有子准入互斥，精确同目录重试仍走原 `recoverExactOperation` 结算链路。
   - **技能作用域隔离与 Windows 路径身份收敛（`AN-01` / `AN-02`）**：横向审计 `skill/manager.ts`、`skill/publication-recovery.ts`、`skill/replacement-publication.ts`、`skill/skill.ts` 与 `skill/mounts.ts`。项目导入技能附带 `policy` 时，经由 `SkillCatalogConfigurationEffect` 携带目标项目目录并走原子项目配置写入 `updateProjectPatchAtomic`，移除项目导入技能时仅清理该项目对应的 `skill_policy`，不污染全局配置和其他项目；`installedForCatalog` 与 `skill/mounts.ts` 统一读取有效合并配置 `Config.get()`。同时统一使用单一文件系统规范路径键（Windows 大小写无关规范化）去重 `skills.paths`、显式定义判重与移除匹配，杜绝同文件不同大小写拼写触发 `duplicate_explicit_skill` 致全局隐身。
   - **MCP 清单与命令目录故障隔离（`AN-03`）**：横向审计 `command/index.ts`、`mcp/resources-prompts.ts`、`mcp/project-connections.ts` 与 `server/routes/app.ts`。命令列表与目录读取调用 `ensureConfiguredConnections(..., false)`，单台 MCP 服务器连接失败时记录该服务器失败诊断并跳过其远程提示词，其余健康 MCP 与本地/内置命令完整返回；具体执行失效远程命令时仍按原精确绑定报错。
   - **Overlay 跨页草稿守卫、焦点回归与窄屏响应式收敛（`AO-01..10` / `AP-01..16`）**：统一 Quick Open 分屏聚焦到精确目标文件面板（`AO-01`）；统一自定义服务商行网格与按钮宽限防止长模型名致主体竖字塌缩（`AP-01`）；统一 `Settings` 面板未保存草稿在切页与重载前的保护策略（`AP-03`/`AP-04`/`AP-05`）；统一 MCP 删除后回收失效编辑草稿（`AP-06`）；统一窄屏停靠栏、Evolution 面板、弹出层碰撞滑移与底部提示条防遮挡（`AO-02..08`/`AP-02`/`AP-07..09`/`AP-11`/`AP-12`/`AP-16`）。
4. **正向契约测试与可见 Chromium 实机视觉复核**：
   - 非 UI 改动仅编写聚焦正向契约测试，禁止负向断言测试；
   - 严禁新增、修改或运行任何 UI 自动化测试；
   - UI 改动必须通过独立端口 `18425` 启动真实服务与可见 Chromium（`headless: false`，Node.js Playwright），并通过 `read_file` 人工逐张复核全部验证截图，结束后停止隔离进程并确认 `18421–18425` 全部 `0 LISTENING`。
5. **共享工作区并发安全**：严格保留并行任务持有的全部脏文件（含 `packages/overlay/src/i18n/*.json` 等）；不修改他人未提交文件；严禁 `git reset`、`git clean`、`--no-verify`、rebase 或新建分支/工作树；结束前分 Phase A / B / C 精确提交、同步 OpenAPI（如需要）、拉取合并 `origin/main` 并推送。

### 3. 四路 Astra 实机只读审计取证摘要

| 切片 | 审计范围与规模 | 隔离清理 | 确认缺陷 |
|---|---|---|---|
| **Slice AM**（`18421`） | 327 HTTP、40 CLI、123 SQLite、10 次冷重启（[am/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r11-astra/am/report.md)） | `18421` 0 LISTENING | **7 项**（P1 × 1、P2 × 4、P3 × 2），全部已解锁可零碰撞修复 |
| **Slice AN**（`18422`） | 457 HTTP、14 CLI、16 SQLite、2 次冷重启（[an/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r11-astra/an/report.md)） | `18422` 0 LISTENING | **10 项**（P2 × 5、P3 × 5），10/10 `[CLEAN]` |
| **Slice AO**（`18423`） | 可见 Chromium 190 张截图（`en-US` 深色 + `zh-CN` 浅色，1440/1280/1024/410px，[ao/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r11-astra/ao/report.md)） | `18423` 0 LISTENING | **10 项**（P1 × 1、P2 × 7、P3 × 2），10/10 现已零碰撞 |
| **Slice AP**（`18424`） | 可见 Chromium 249 张截图，覆盖 32 组视口×缩放×语言/主题组合（[ap/report.md](file:///C:/Users/hengu/.gemini/antigravity/brain/a7ba3048-ab36-4564-a9fb-302db230ed04/scratch/r11-astra/ap/report.md)） | `18424` 0 LISTENING | **16 项**（P1 × 1、P2 × 9、P3 × 6），16/16 现已零碰撞 |

> 主 Agent 已通过 `read_file` 人工复核 15 张核心原始证据图：`ap/shots/{226-en-provider-normal,120-evo-narrow,067-mcp-after-delete,033-usage-table,095-market-410,098-squad-detail-410,058-mcp-error-410,079-model-limits}.png` 与 `ao/shots/{190-desktop-wrong-file,161-en-queue,117-zh-overlap,141-terminal-occlusion,179-filter-exports,167-en-usage,168-en-skills}.png`。

---

## 本轮实施范围与分阶段计划（全部 43/43 项零碰撞根治）

### Phase A：后端核心执行 / 存储 / 扩展 / 契约（17 项零碰撞修复）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AM-01` | P1 | `project/directory-admission.ts` | 在 `acquire` 中引入有方向冲突判定 `conflictsWithAdmission`：子目录活跃 `reclamation` 不阻断严格祖先目录的 `registration`，使父项目正常开放且精确 `DELETE /experimental/worktree` 重试可达原处理并结算残留回收行；父目录 `reclamation`、同目录或祖先围栏保持强互斥 |
| `AM-02` | P2 | `file/index.ts` | `File.create` 在 `type === "file"` 写入磁盘前调用 `assertLosslessEditableText(file, input.content ?? "")` 并以校验后的 `Uint8Array` 执行独占写入，杜绝孤立代理项静默替换为 U+FFFD 或写入 NUL 字节，与 `PATCH /file/content` 保持完全一致 |
| `AM-03` | P2 | `session/fork-session.ts` | 在 `sideChat` 元数据持久化规范化 `boundaryMode` 与 `forkPointMessageID`，并在 `deterministicID` 幂等命中校验中对 `side-chat` 与 `fork` 一视同仁比对边界意图，分歧返回 409 `SessionForkReplayConflictError` |
| `AM-04` | P2 | `storage/derived-index.ts`、`artifact-space/backfill.ts` | `inspectArtifactSpaceFtsConsistency` 核对权威来源（`interactive_artifact`、有效 `file` part、带附件工具结果与已提交 Task 产物）对应的预期 `artifact_space_entry` 集合，检测到目录行缺失或多余即报 `reconcilable_drift`，并使普通 `db repair` 在检测到 `artifact_space_fts` 漂移时同步执行 `backfillArtifactSpaceSqlite` 重建目录与 FTS |
| `AM-05` / `AM-06` | P2 + P3 | `server/routes/session/messages.ts` | `POST /session/{sessionID}/summarize` 请求体 `providerID`/`modelID` 使用 `z.string().trim().min(1)` 复用 harness 非空约束；400 响应联合引用真实 `Provider.ModelNotFoundError.Schema`、`SessionCompaction.EmptyError.Schema`、`MissingModelConfigError` |
| `AM-07` | P3 | `server/routes/session/lifecycle.ts`、`session/fork-session.ts` | `POST /session/{sessionID}/fork` 请求体使用区分 `purpose` 的结构化校验（`side-chat` 拒绝传入 `title` 并返回标准 400），不再静默丢弃 |
| `AN-01` | P2 | `skill/replacement-publication.ts`、`skill/publication-recovery.ts`、`skill/manager.ts` | 项目导入技能附带 `policy` 时通过 `updateProjectPatchAtomic` 写入该项目配置而非全局配置；`installedForCatalog` 读取有效合并配置 `Config.get().skill_policy`；移除项目导入技能时仅清理该项目对应的 `skill_policy` |
| `AN-02` | P2 | `skill/publication-recovery.ts`、`skill/manager.ts`、`skill/skill.ts` | 抽出单一路径规范化键 `Filesystem.normalizePath` 用于 `dedupe`、显式定义判重（`explicitLocations` 按规范键判定同一物理文件不视为重复冲突）与移除匹配，根治 Windows 路径大小写变体导致全局隐藏 |
| `AN-03` | P2 | `mcp/resources-prompts.ts`、`mcp/project-connections.ts` | `promptsForConfig`（以及 `resourcesForConfig`）传入 `assertSucceeded = false` 给 `ensureConfiguredConnections`，仅跳过连接失败的单个服务器并记录诊断，不再令整套 `/command` 目录返回 HTTP 500 |
| `AN-04` | P2 | `lsp/manager.ts` | 统一 `resolveExecutable` 对绝对/相对路径执行真实可执行文件存在校验（`fs.existsSync` / `statSync`），使缺失的裸命令名与缺失的绝对路径表现一致，杜绝按路径拼写分叉为 200 与 500 |
| `AN-05` / `AN-10` | P2 + P3 | `quicknote/text-processor.ts`、`quicknote/service.ts`、`quicknote/routes.ts` | 为 `QuickNoteContent` 添加 schema 可见非空白正则 `.regex(/\S/)`；在 `quicknote/service.ts` 与 `quicknote/routes.ts` 补齐项目作用域 `GET /api/v1/notes`、`GET /api/v1/notes/:noteID`、`PATCH /api/v1/notes/:noteID`、`DELETE /api/v1/notes/:noteID` 完整生命周期契约 |
| `AN-06` | P3 | `server/routes/mcp.ts` | `POST /mcp` 的 400 响应使用 `badRequestOrNamedErrorResponse(..., "ConfigCandidateValidationError")` |
| `AN-07` / `AN-09` | P3 × 2 | `skill/manager-bundles.ts`、`server/routes/skill.ts` | `readImportSkillRoots` 将 `ConfigMarkdown.FrontmatterError` 转换为 `Skill.InvalidError`（保留路径与行列信息）；`ImportBundleFile` 与 `ImportFileInput` 改为结构化联合类型在 OpenAPI 中直接表达必填内容与非空来源 |
| `AN-08` | P3 | `server/routes/channel.ts` | `POST /channel/attachment` 的 400 响应声明包含 `ChannelAttachment.ConfigError.Schema`（`badRequestOrNamedErrorResponse`） |

### Phase B：Overlay 工作台与设置生态（26 项零碰撞修复，零修改脏 `i18n/*.json`）

| 编号 | 级别 | 涉及干净文件 | 根因修复设计 |
|---|---|---|---|
| `AO-01` | P1 | `components/QuickOpenDialog.tsx` | Quick Open 聚焦移交携带精确的 `{ directory, path }`，在已打开标签注册表中定位对应分屏/主面板的 `tabID` 并聚焦精确编辑器，不再盲目取第一个 `[data-active="true"]` 导致键入错误文件 |
| `AO-02` | P2 | `styles/surfaces/queue-dock.css` | 队列头改用可换行弹性行，为切换标题、Paused 徽章和 Resume all 保留固有宽度，编辑提示与按钮组在窄宽度独立成行，条目操作区随宽折行 |
| `AO-03` / `AO-07` | P2 × 2 | `styles/surfaces/chat-bubble.css`、`components/ConversationTurnControl.tsx` | 聊天消息底栏允许动作组与元数据组换行且保护图标固有点击宽度；`ConversationTurnControl` 的用量弹出层开启 `slide` 横向碰撞调整并设置视口边距 |
| `AO-04` | P2 | `app/layout.ts`、`services/pane.ts` | 当视口宽度不足以同时容纳侧栏最小宽度与可读对话区时（即使右侧停靠栏关闭），侧栏按需浮层/自动折叠，不再将聊天框与斜杠菜单挤压成 51px 窄条 |
| `AO-05` | P2 | `styles/surfaces/conn-banner.css`、`app/OverlayRoot.tsx`（或根容器布局） | 侧栏折叠时的左下角悬浮提示条不再覆盖终端末行输入与聊天底栏（改以文档流安全底部占位或在根容器预留底边距 / 紧凑流式布局），保持终端与底部控件完整可见可点击 |
| `AO-06` | P2 | `styles/surfaces/messages.06-artifact-shell.css`、`styles/primitives/dropdown-menu.css` | 产物下载菜单网格约束为 `minmax(0, 1fr)` 并允许长文件名自然断行，完整展示格式与范围后缀（原表 vs 当前筛选结果） |
| `AO-08` | P2 | `components/ComposerReferenceSelector.tsx`、`styles/surfaces/composer.03-references.css` | 开启共享 Popover 的横向碰撞 `slide` 与视口边距，保证 410px 窄屏完整展示所有技能与专家团条目 |
| `AO-09` | P3 | `components/ChangesPanel.tsx` | 切换分支期间保留触发器可聚焦（`aria-busy`/`aria-disabled` 替代原生 `disabled`）或在请求完成后若焦点落至 `BODY` 且同范围存活则精准回焦分支触发器 |
| `AO-10` | P3 | `components/titlebar/TitlebarMenubar.tsx`、`styles/surfaces/titlebar.css` | 移除硬编码英文缩写 `F E V H` 的强制替换，在窄浏览器视口保留本地化短菜单标签（如中文“文件/编辑/视图/帮助”与英文标签在宽度足够时完整展示） |
| `AP-01` | P1 | `styles/surfaces/settings.09-providers.css`、`components/settings/providers/views.tsx` | 为服务商行 `.provider-row-main` 设定可读最小宽度并在空间不足时将 `.provider-row-actions` 换行至全宽第二行；限制 `Use <model>` 按钮最大宽度并省略过长模型名（保留完整 `title`/`aria-label`），杜绝 1440px 下主体竖字塌缩 |
| `AP-02` | P2 | `styles/surfaces/workspace.05-dock-tabs.css` | Evolution 停靠栏最大宽度不超过 `100%` 可用工作区宽度，移除超过视口的 `380px * var(--ui-scale)` 硬下限，窄屏时自动切换全宽呈现 |
| `AP-03` / `AP-04` / `AP-05` | P2 × 3 | `components/settings/skill-market/skill-controller.ts`、`components/settings/ServerConnectionSettingsGroup.tsx`、`components/settings/expert-squad/catalog-reads.ts`、`components/settings/expert-squad/ConfigurationEditor.tsx`、`components/ConfigDialogHost.tsx` | 将 Skill 安装草稿（路径/类型/策略）按作用域持久化至模块级草稿容器以跨切页保留；为 `ServerConnectionSettingsGroup` 与 `InstalledDetail` 配置编辑器接入统一 Settings 切页未保存确认守卫，并在专家团 `Reload` 前弹出相同确认弹窗 |
| `AP-06` / `AP-12` | P2 + P3 | `components/settings/skill-market/mcp-controller.ts`、`components/settings/skill-market/McpServers.tsx`、`styles/surfaces/conversation.07-runtime-status.css` | 确认单个/批量删除 MCP 服务器后同步清理指向已删除服务的编辑草稿，使主按钮立即恢复 `Add MCP`；窄容器下将环境变量 `Variable`/`Value` 字段纵排堆叠消除标签粘连 |
| `AP-07` | P2 | `styles/surfaces/usage.05-insights.css`、`styles/surfaces/usage.07-responsive.css` | Usage 的 Providers 明细在窄容器下将服务商名称与用量指标分两行展示并允许长标识符折行，彻底消除文字重叠 |
| `AP-08` / `AP-11` | P2 + P3 | `styles/surfaces/settings.08.01-squad-detail.css` | Squad Market 卡片网格改用 `repeat(auto-fill, minmax(min(100%, calc(280px * var(--ui-scale))), 1fr))` 并允许卡片底部标签与操作按钮换行；Installed Squad 详情头在窄容器切为单列消除标题与 `Package actions` 重叠 |
| `AP-09` | P2 | `components/settings/PermissionsPanel.tsx`、`styles/primitives/segmented-control.css` | 权限模式分段控件在窄容器下支持自动折行/纵排，保证 `Full access` 选中态始终完整可见于视口内 |
| `AP-10` / `AP-13` / `AP-16` | P2 + P3 × 2 | `components/settings/providers/provider-connections.ts`、`components/settings/providers/controller.ts`、`components/settings/providers/provider-view-model.tsx`、`components/settings/providers/ProviderEditor.tsx`、`styles/surfaces/settings.09-providers.css` | 识别 `PROVIDER_ALREADY_EXISTS` 冲突并展开 Advanced 且聚焦 Provider ID 输入框与展示可操作提示（复用现有本地化键不改脏 `i18n/*.json`）；为 Test / Save Key / Disconnect 接入统一行内焦点回落策略；允许 `ProviderEditor` 的 Models 标题行折行防止 `Discover models` 裁切 |
| `AP-14` | P3 | `components/MemoryPanel.tsx` | 记忆搜索/列表删除成功后调用现有焦点恢复逻辑，移至相邻存活条目或空态回焦搜索框 |
| `AP-15` | P3 | `components/settings/expert-squad/actions.ts`、`catalog-reads.ts` | 卸载专家团后延迟至刷新后的列表渲染完毕再将焦点落回存活行或筛选器，消除落至 `BODY` |

---

## 验证结果与交付记录

### 1. 交付提交与并行协同归属

| 阶段 | 提交 SHA | 范围与内容 |
|---|---|---|
| **Phase A（后端）** | `c0b1a1260` | 19 个精确路径文件（`+1032/-107`）：`AM-01`（P1，有方向目录准入冲突判定）、`AM-03`（`side-chat` 重放边界持久化与 409 冲突）、`AM-04`（`db doctor` 权威产物缺口检测 + 普通 `db repair` 同步重建目录与 FTS）、`AM-05`/`AM-06`（压缩请求非空模型与 `ProviderModelNotFoundError` 400）、`AM-07`（`side-chat` 拒绝 `title` 返回 400 且保持 SDK 扁平契约）、`AN-01`（项目导入技能策略写入项目配置且卸载清理、不污染全局/兄弟项目）、`AN-02`（Windows 路径大小写无关规范化去重补全）、`AN-03`（单台故障 MCP 不阻断 `/command` 目录）、`AN-04`（缺失绝对路径 LSP 二进制与缺失裸命令一致降级）、`AN-05`/`AN-10`（QuickNote 完整项目作用域 CRUD + 非空白 schema 正则）、`AN-06`/`AN-07`/`AN-08`/`AN-09`（MCP/Skill/Channel 结构化 400 契约）及正向契约测试 `packages/opencorvus/test/harness-round11-am-an-astra-remediation.test.ts` |
| **Phase B（Overlay UI）** | `e678d7498` | 30 个精确路径文件（`+495/-51`，零修改并行脏 `i18n/*.json`、`QuickOpenDialog.tsx`、`McpServers.tsx`）：`AO-02..10` 与 `AP-01..16` 全部 25 项（窄屏侧栏按需折叠与 `Evolution` 停靠栏全宽联动、底部提示条安全留白、队列头与转折操作栏换行防重叠、Turn 用量与 Skills 弹层横向碰撞滑移、产物下载长文件名完整折行、中文化标题栏保留“文件/编辑/视图/帮助”、Git 切分支回焦、自定义服务商长模型名左对齐省略与主体防塌缩、重复 Provider ID 自动展开 `<details>` 并聚焦输入框、Test/Save Key/Disconnect 与 Memory/Squad 卸载回焦、Skill/Network/Squad 配置跨切页草稿保留与 Reload 确认、MCP 删除清理失效编辑草稿与窄屏环境变量堆叠、Usage Providers/Squad Market/Squad Detail/General 授权分段控件 410px@125% 响应式收敛） |
| **OpenAPI / 双语文档同步** | `d6ff37951` | 从已提交 `HEAD` 同步 `packages/sdk/openapi.json`、`packages/opencorvus/script/docs/api-zh.ts` 与 `packages/web/src/content/docs/{reference,zh-cn/reference}/api.mdx`（483 ops / 29 groups） |
| **并行主线协同项** | `b2ca36114` / 并发工作区 | `AM-02`（`file/index.ts` 无损文本校验）与 `AN-02` 的目录清单侧路径匹配已由并行提交 `b2ca36114` 合入主线；`AO-01`（`QuickOpenDialog.tsx` 分屏精确聚焦）由并发任务独立持有并在本轮实机复验中确认 `alpha.ts` 未被误写、焦点落在 `beta.ts` 面板，严格零越界修改 |

### 2. 静态检查、构建与正向契约测试证据

- `bun test --cwd packages/opencorvus test/harness-round11-am-an-astra-remediation.test.ts --timeout 60000`：**7 pass / 0 fail（52 expect() calls）**，完整覆盖 `AM-01`、`AM-03..07`、`AN-01`、`AN-03..10`；
- `bun run check:module-topology`：**通过**（2080 modules / 12111 static edges / 0 static cycles / 0 server cycles）；
- `bun run check:package-topology`：**通过**（10 workspace packages / 0 cycles）；
- `bun run --cwd packages/opencorvus check:control-lease-owners`：**通过**（21 owners / 23 acquire sites）；
- `bun run --cwd packages/overlay check:i18n`：**通过**（2 locales / 5943 top-level keys）；
- `bun run --cwd packages/overlay check:css-tokens`：**通过**（15105 references / 288 acyclic global tokens / 138 stylesheets）；
- `bun run --cwd packages/overlay typecheck` & `bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：**0 错误通过**；
- `bun test --cwd packages/overlay test/provider-form.test.ts`：**81 pass / 0 fail（149 expect() calls）**；
- `bun run api:routes-check --treeish HEAD` & `bun run docs:check --treeish HEAD` & `bun run check:architecture-index`：见推送前最终核验。

### 3. 可见 Chromium 实机视觉复核记录（隔离端口 `18425`，Node.js Playwright `headless: false`）

主 Agent 启动真实 `opencorvus serve` 与最新构建的 `packages/overlay/dist-vite`（完全隔离 `OPENCORVUS_HOME` 与 `XDG_*` 目录，未触碰用户 `7878` 进程），逐张通过 `read_file` 人工视觉复核以下实机截图（位于本会话 `scratch/r11-verify/`）：

- **窄屏工作台与双语响应（410×720）**：`shots/05-ao02-ao03-narrow-chat-410.png`（`AO-02` 队列头 `Paused` 与 `Resume all` 分行无重叠、`AO-03` 转折按钮与 `$0.42` 时间戳无重叠、`AO-04` 侧栏自动折叠使输入框宽 `291.7px`、`AO-05` 底部提示条 88px 留白不遮挡底栏）、`shots/05b-ao07-turn-usage-popover-410.png`（`AO-07` 用量弹层居中 `left=8..right=402` 无裁切）、`shots/03-ao10-zh-titlebar-410.png`（`AO-10` 410px 中文标题栏清晰展示“文件 编辑 视图 帮助”无 `F E V H` 缩写）、`shots-final/04-ao08-skills-popover-410.png`（`AO-08` Skills & Squads 弹层 `left=16..right=402` 无右裁切）、`shots-final/06-ao06-table-download-410.png`（`AO-06` 表格下载菜单长文件名两行折行并完整露出 `.csv` / `.json` 后缀）、`shots/01-ao01-quick-open-split.png`（`AO-01` 分屏 `alpha.ts` 保持干净、`beta.ts` 面板承接焦点）；
- **Providers / Evolution / Usage / Squads / Skills / MCP / Memory / General（1440×900 与 410×720@125%）**：`shots-micro3/08-ap01-provider-custom-1440.png` 与 `shots-micro4/09a-ap01-provider-ellipsis-410-125.png`（`AP-01` P1 长 72 字符模型按钮 `Use custom-enterprise-reaso...` 左对齐省略、主体宽 `240px` 零竖字塌缩）、`shots-tail/09b-ap16-discover-models-410-125.png`（`AP-16` `Discover models` 在 410px@125% 完整换行居中）、`shots-micro3/10-ap10-provider-dup-focus.png`（`AP-10` 重复 ID `astra-local` 自动展开 `<details>`、聚焦 `[data-ui="provider-form-id"]` 并显示本地化冲突提示；`AP-13` Test 后焦点留在按钮而非 `BODY`）、`shots-final/11-ap02-evolution-dock-410-125.png`（`AP-02` 410px@125% 自动折叠窄侧栏，Evolution 停靠栏全宽 `390px` 居中且 Close 按钮完整可点）、`shots-tail/12-ap03-skill-deny-retention.png`（`AP-03` `./skills/ap-denied` 与 `Deny` 跨切页保留）、`shots/13-ap04-network-draft-retention.png`（`AP-04` `Atlas-unsaved-server-name` 跨切页保留且 Save 保持启用）、`shots/14-ap05-squad-config-draft-and-reload.png` 与 `shots/14b-ap15-squad-uninstall-focus.png`（`AP-05` `Frontend Innovate` 配置草稿跨切页保留且 Reload 弹出 `Unsaved input` 确认框；`AP-15` 卸载后回焦 `All` 筛选按钮）、`shots/15-ap06-mcp-after-delete.png` 与 `shots-micro3/15b-ap12-mcp-env-410-125.png`（`AP-06` 删除编辑中的 MCP 连接后按钮恢复 `+ Add MCP`；`AP-12` 环境变量 `Variable`/`Value` 纵排堆叠零碰撞）、`shots/16-ap07-usage-providers-410-125.png`（`AP-07` Usage Providers 名称与用量分层排布零重绘）、`shots/17a-ap08-squad-market-410-125.png` 与 `shots/17b-ap11-squad-detail-410-125.png`（`AP-08` `Install` 按钮 `right=319<=410` 完整可见、`AP-11` Squad 详情头与 `Package actions` 纵排零重叠）、`shots/18-ap09-general-auth-410-125.png`（`AP-09` General 授权模式纵排胶囊完整呈现 `Full access`）、`shots-final/19-ap14-memory-delete-focus.png`（`AP-14` 键盘删除唯一记忆命中后回焦搜索输入框）。
- **视觉实机覆盖边界说明**：25 项自研 Overlay 修复中，24 项已完成可见 Chromium 实机交互与截图人工视觉复核；`AO-09`（`ChangesPanel.tsx` 切分支后通过 `branchTriggerRef` 回焦触发按钮）已通过类型检查、生产构建与源码路径审查，本次隔离实机脚本未点击到自定义 `Git` 分段胶囊执行切分支交互，已如实标注为“构建与源码核验、待后续 Git 切分支实机补拍”。
- **端口清理实证**：全部隔离端口复查 `18421=0`、`18422=0`、`18423=0`、`18424=0`、`18425=0`（`0 LISTENING`）。

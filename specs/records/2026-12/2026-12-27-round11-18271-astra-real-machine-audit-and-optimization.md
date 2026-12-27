# OpenCorvus Harness 第十一轮 Astra 实机深度测试（Slices AK–AN，端口 18271–18275，25/25 项 `[CLEAN]` 实证缺陷全量根治）与源码根因优化方案

> **日期**：2026-12-27  
> **状态**：已完成（25/25 项实证缺陷全部命中 `[CLEAN]` 文件并完成零冲突根治，涵盖 **3 项真实数据丢失/半回滚 P1**、11 项 P2 与 11 项 P3；全部 15 项聚焦正向契约测试（83 断言）、关联回归测试、全仓类型/拓扑/文档/死代码/i18n/CSS 令牌门禁与端口 `18275` 可见有头 Chromium 双语 14 屏人工逐图视觉复核均已通过）  
> **实机取证基线**：`4fa6a2da2` → `b649c9d20`（覆盖权限/沙箱/凭据存储/控制租约/钩子/插件运行器、补丁/核心工具原语/Git 快照/工作树/项目注册表/Shell/语言服务器协议（Language Server Protocol，LSP）/格式化器、模型上下文协议（Model Context Protocol，MCP）/频道配置与运行时/浏览器预览/任务与交互产物/目录/快捷笔记/用量/追踪，以及可见有头 Chromium 全量干净设置面板与无障碍交互）  
> **执行引擎**：主协调器架构裁决、源码核验与人工逐图视觉复核 + 4 路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`）隔离实机深测（独立空闲端口 `18271`–`18274`，完全隔离 `OPENCORVUS_HOME` / `OPENCORVUS_TEST_HOME`，共执行 **388 次 OpenCorvus 超文本传输协议（Hypertext Transfer Protocol，HTTP）请求 + 59 次本地模拟 HTTP 请求 + 604 次浏览器响应、42 条 MCP 协议帧、2 条服务器发送事件（Server-Sent Events，SSE）流、377 项 Bun 模块探针、68 次工具执行、70 次 Git 控制命令、102 次 SQLite 只读校验、17 次冷重启与 207 张可见有头 Chromium 便携式网络图形（Portable Network Graphics，PNG）截图**，零仓内写入、零残留进程与端口、零真实凭据访问）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`

### 2. 四路 Astra 实机深度审计总览与零冲突围栏核验
| 切片 | 端口 | 模式与量化实证 | 覆盖子系统 | 确证缺陷 | 延后项 | 本轮零冲突根治 |
| --- | --- | --- | --- | ---: | --- | --- |
| **Slice AK** | `18271` | 127 HTTP / 133 Bun / 35 SQLite / 8 冷重启（0 残留、0 仓写） | 权限审批/规则/沙箱、凭据存储、控制租约、声明式钩子、插件主机、委派运行器 | **3**（0 P1 / 2 P2 / 1 P3，全 `[CLEAN]`） | 无 | **`AK-01`–`AK-03`**（3 项） |
| **Slice AL** | `18272` | 102 HTTP / 174 Bun / 68 工具 / 70 Git / 19 SQLite / 5 冷重启（0 残留、0 仓写） | `worktree` 移除/GC、`snapshot` 追踪/恢复/回滚/差异、`apply_patch` 与原子文件变更、核心工具 Schema、LSP 客户端/路由、格式化器 | **11**（**3 P1** / 5 P2 / 3 P3，全 `[CLEAN]`） | 无 | **`AL-01`–`AL-11`**（11 项） |
| **Slice AM** | `18273` | 159 HTTP (+59 mock) / 42 MCP / 2 SSE / 70 Bun / 48 SQLite / 4 冷重启（0 残留、0 仓写） | MCP 能力发布与命名冲突、频道入站/投递/去重、AgentTrace 字节预算、预览/交互产物路由 ID 校验、UsageStats 时区窗口 | **5**（0 P1 / 2 P2 / 3 P3，全 `[CLEAN]`） | 无 | **`AM-01`–`AM-05`**（5 项） |
| **Slice AN** | `18274` | Node.js 可见有头 Chromium（`headless: false`），**207 张 PNG 截图**、604 浏览器响应、0 控制台/页面异常（`en-US` 浅色 `1440×900`/`1024×768`、`zh-CN` 深色 `1280×720`/`1024×768`，0 残留、0 仓写） | 专家团市场、自进化设置焦点与输入错误绑定、已安装专家团面板命名、网络代理端口校验提示、Mission Skill 目录操作无障碍命名 | **6**（0 P1 / 2 P2 / 4 P3，全 `[CLEAN]`） | 无 | **`AN-01`–`AN-06`**（6 项） |
| **合计** | — | **388 HTTP (+59 mock + 604 浏览器响应) + 42 MCP + 377 Bun + 102 SQLite + 17 冷重启 + 207 屏可见截图** | 四大核心执行与设置深水区 | **25 项（3 P1 / 11 P2 / 11 P3）** | **0 项（48/48 目标文件 100% `[CLEAN]`）** | **25/25 项全量零冲突根治** |

### 3. 横向共性根因与全仓调用点核查结论（遵循 `AGENTS.md` 第一、二节）
1. **破坏性文件系统操作缺少共享盘点与补偿回滚日志（`AL-01` + `AL-02` + `AL-03` + `AL-05`）**：
   - `worktree/removal.ts` 仅用 `git status --porcelain=v2 --untracked-files=all` 盘点脏文件，未与 `worktree/gc.ts` 共享忽略文件保留契约，导致无确认移除直接 `rm -rf` 删毁本地被忽略文件（`AL-01`）；
   - `snapshot/index.ts` 在目录被还原为文件时直接把路径交给 `git checkout`，无视活目录内未入快照/被忽略后代（`AL-02`），且 `applyRevert` 在无预映像备份日志下先删后检出，Windows 共享锁导致回滚半截留残（`AL-03`）；
   - `tool/apply_patch.ts` 与 `tool/file-mutations.ts` 既未预检文件/祖先路径层级冲突，也未对新建父目录记入回滚日志，导致多文件补丁失败后遗留空目录阻塞重试（`AL-05`）。
2. **校验入口、投影出口与底层状态机双源分裂（`AK-01` + `AK-02` + `AK-03` + `AL-04` + `AL-06` + `AL-07` + `AL-08` + `AL-09` + `AL-10` + `AL-11` + `AM-01` + `AM-02` + `AM-03` + `AM-04` + `AM-05`）**：
   - 插件选择去重（`config/plugins.ts`）未在 Windows 上按解码后规范大小写比较文件名导致同一物理模块执行两遍（`AK-01`）；`DELETE /auth/:id` 接受已存前后空格键却调用写入期 `Auth.observe` 引发 HTTP 500（`AK-02`）；声明式钩子在零有效项早退路径漏将配置诊断投射至调用方 `output`（`AK-03`）；
   - `snapshot` 用新建空索引调用 `stageGitSourceEntries` 致强制跟踪的忽略文件消失（`AL-04`），`Snapshot.diff` 调用 `.trim()` 破坏尾部有效空格（`AL-08`）；
   - LSP 客户端未在边界校验 `publishDiagnostics` 成员（`AL-06`）且路由枚举遗漏 `"unversioned"`（`AL-07`）；核心工具将互斥模式与参数下界推迟至 `execute`（`AL-09`/`AL-10`，注意保持顶层 JSON Schema `type: "object"` 以兼容所有大语言模型（Large Language Model，LLM）提供方！）；格式化失败告警暴露临时文件 `.oc-format-*` 而非逻辑目标文件（`AL-11`）；
   - MCP 在 `commitConnectionCapabilityInventory` 发布边界未做运行时名冲突校验，导致单台冲突服务器污染全局目录并让 `/chat/capability` 与 `/work/capability` 双双 500（`AM-01`）；频道入站校验未拒绝纯空白外部标识（`AM-02`）；`AgentTrace` 替换封套未按终态序列化字节数受控（`AM-03`）；`browser-preview` 与 `interactive-artifact` 路由未复用 `Task.shape.id` / `Identifier.schema("session")`（`AM-04`）；`UsageStats.resolveWindow` 用日历减 1 天而非对 `start - 1ms` 求 `periodStart` 导致跨跳过日历日出现空上期窗口（`AM-05`）。
3. **Overlay 无障碍语义断链、焦点丢失与错配校验提示（`AN-01`–`AN-06`）**：
   - 专家团市场卡片按钮与 Mission Skill 目录按钮缺目标名称关联（`AN-01`/`AN-06`）；自进化设置 `Done` 卸载聚焦按钮未归还焦点至齿轮触发器（`AN-02`）；自进化预算/阈值校验错误渲染在 `TextField.Root` 之外未绑定 `aria-describedby`/`aria-errormessage`（`AN-03`）；已安装专家团首开 `Overview` 面板受 Kobalte 注册顺序影响缺少 `aria-labelledby`（`AN-04`）；网络代理 URL 校验把非法端口与非法协议/内嵌凭据混为同一误导提示（`AN-05`）。

### 4. 硬约束与零冲突验收红线
- **严禁触碰任何外部并行脏文件**（如 `i18n/*.json`、`tool/memory.ts`、`adapters/{dingtalk,matrix}.ts` 等）；全部 48 个目标文件经实时 `git status --porcelain` 核验 100% `[CLEAN]`。
- **架构与质量红线**：不改写 OCV2 v1–v30 迁移；零 `any`、零 TypeScript 抑制；模块环 `0/0/0`、包环 `0`、Knip 生产 `0`；非 UI 改动配聚焦正向契约测试（唯一命名 `packages/opencorvus/test/harness-round11-18271-remediation.test.ts`，零负向测试、零 UI 自动化测试）；Overlay 改动经 `overlay build` 后于隔离空闲端口 **`18275`** 以 **Node.js 可见有头 Chromium（`headless: false`）** 双语明暗实机复测并逐图 `read_file` 人工视觉复核；所有提交严格 `git commit --only` 精确路径，经完整 `.husky/pre-push` 推送 `origin/main`（绝不用 `--no-verify`）。

---

## 四阶段根因修复实施方案

### Phase 1：权限/凭据/插件与钩子治理（Slice AK — 3 项：`AK-01`–`AK-03`）
- `AK-01`（P2）：`packages/opencorvus/src/config/plugins.ts` — `getPluginName` 对 `file://` 模块使用 `fileURLToPath` 解码物理文件名提取词干，并在 Windows（`process.platform === "win32"`）以统一小写规范键去重，确保同一物理模块的不同大小写拼写按后声明覆盖先声明仅保留一条。
- `AK-02`（P2）：`packages/opencorvus/src/auth/index.ts`、`packages/opencorvus/src/provider/auth.ts`、`packages/opencorvus/src/server/routes/auth.ts` — 抽离单一 `Auth.RemovalProviderKeySchema`（非空白且禁用 `__proto__`/`constructor`/`prototype`），供路由 `DELETE /:providerID` 与 `Auth.observeForRemoval(key)` 共享；`ProviderAuth.disconnect` 改用 `Auth.observeForRemoval` 持有精确代次完成撤销与删除，既可移除历史带空格键又绝不误删相邻去空格键。
- `AK-03`（P3）：`packages/opencorvus/src/hooks/index.ts` — 将 `projectHookFeedback` 提至 `hooks.length === 0` 早退分支之前，对观测类事件同时把配置诊断写入 `out.output`/`out.context`/`out.feedback` 与返回 `feedback`，保留阻塞事件的 `DeclarativeHookBlockedError` 契约。

### Phase 2：工作树、快照、补丁、核心工具、LSP 与格式化器（Slice AL — 11 项：`AL-01`–`AL-11`）
- `AL-01`（P1）：`packages/opencorvus/src/worktree/removal.ts` — 在 `inspectDirtyWorktree` 合并 `git --no-optional-locks ls-files --others --ignored --exclude-standard -z` 的全部被忽略叶文件路径及其当前内容哈希，纳入 `occurrenceID` 绑定的 `dirtyDigest` 与 `dirtyPaths`，消除与 `WorktreeGC.gitClean` 的口径分裂（无确认返回 409 `WorktreeDirtyError`，携带精确 `forceDirtyDigest` 方可移除）。
- `AL-02`（P1）：`packages/opencorvus/src/snapshot/index.ts` — 在 `applyRevert` 首次磁盘变更前枚举所有 `change.before` 目标在活工作树中对应为目录时的全部叶后代（含被忽略文件）；若有任一后代不在本次回滚计划覆盖范围内，立即抛 `SnapshotIntegrityError` 终止，零文件变更。
- `AL-03`（P1）：`packages/opencorvus/src/snapshot/index.ts` — 在 `applyRevert` 引入单次事务预映像日志：全部批次资格校验与目录覆盖检查通过后，先把待触碰路径的活盘预映像（缺失/符号链接/文件字节与模式）写入临时回滚目录，再按序执行变更；任一步失败时逆序还原已变更路径（成功还原后清理临时目录并重抛原错；若还原亦遇阻则保留日志目录并在错误消息附明路径与未还原清单）。
- `AL-04`（P2）：`packages/opencorvus/src/util/git-source-stage.ts`、`packages/opencorvus/src/util/git-source-paths.ts`、`packages/opencorvus/src/snapshot/index.ts` — `stageGitSourceEntries` 支持只读 `trackedIndexCwd`（从工作树真实索引只读读取已跟踪路径集合，绝不修改用户索引）；对工作树已跟踪但在临时快照索引中尚未出现的常规文件，以 `--force` 仅对这些已跟踪在盘路径暂存当前字节，普通未跟踪忽略文件仍保持排除。
- `AL-05`（P2）：`packages/opencorvus/src/tool/apply_patch.ts`、`packages/opencorvus/src/tool/file-mutations.ts`、`packages/opencorvus/src/tool/write.ts` — `apply_patch` Phase 1 预检全部保留/新增/移动路径之间的文件-祖先目录冲突；`fileMutations` 新增 `ensureParentDir(file)` 逐级创建缺失父目录并将每个新建目录记入 `undo` 日志，失败回滚按逆序仅清理本事务新建的空目录。
- `AL-06` & `AL-07`（2 P2）：`packages/opencorvus/src/lsp/client.ts`、`packages/opencorvus/src/lsp/manager.ts`、`packages/opencorvus/src/server/routes/lsp.ts` — 在 `lsp/client.ts` 导出单一 `DiagnosticStatusSchema`（含 `"unversioned"`）并供路由复用；在 `publishDiagnostics` 入口用严格 Zod 校验全部诊断条目（位置坐标、字符串 `message`、合法 `severity`/`code`/`source`），畸形报告在缓存与唤醒前即被拒收并记告警。
- `AL-08`（P2）：`packages/opencorvus/src/snapshot/index.ts` — `Snapshot.diff` 直接返回 `gitText(...)` 原始统一差异文本，去掉整段 `.trim()` 以保留末行有效尾空格与换行。
- `AL-09` & `AL-10`（2 P3）：`packages/opencorvus/src/tool/{edit,glob,bash-persistent,bash,grep,apply_patch,webfetch}.ts` — 保持工具顶层 JSON Schema 为 `type: "object"`（兼容所有 LLM 函数调用协议），通过 `.superRefine` 与字段级约束在 Zod Schema 边界即拒绝 `edit`/`glob` 互斥或空模式、拒绝 `bash` 负超时/非正 `timeout`/`leaseTimeout`、拒绝空 `pattern`/`patchText`、拒绝非 `http(s)` URL，使 `parameters.safeParse` 与 `execute` 契约完全统一。
- `AL-11`（P3）：`packages/opencorvus/src/format/index.ts`、`packages/opencorvus/src/tool/{apply_patch,edit,write}.ts` — `Format.file` 接受可选 `displayFile` 参数，面向用户告警统一渲染逻辑目标文件路径，私有临时文件 `.oc-format-*` 仅保留于内部日志。

### Phase 3：MCP、频道、Trace、路由参数与用量窗口（Slice AM — 5 项：`AM-01`–`AM-05`）
- `AM-01`（P2）：`packages/opencorvus/src/mcp/inventory.ts`、`packages/opencorvus/src/mcp/project-connections.ts`、`packages/opencorvus/src/mcp/notifications.ts`、`packages/opencorvus/src/mcp/project-catalog.ts` — 在共享发布边界 `commitConnectionCapabilityInventory` 用 `projectMcpRuntimeNames` 校验单服工具与提示词运行时名唯一性，并在 `publishRuntimeConnection` / `notifications` 刷新时校验与其余活跃连接无跨服运行时名冲突；冲突服务器按 scoped `failed` 状态隔离并关闭，确保健康服务器与 `/chat/capability`、`/work/capability` 始终保持 200 可读。
- `AM-02`（P2）：`packages/opencorvus/src/channel/ingress/schema.ts`、`packages/opencorvus/src/server/routes/channel.ts` — 定义共享非空白外部标识规则 `NonBlankExternalIdentifier`（`.min(1).regex(/\S/)`，保留原字符不裁剪），应用于 `ChannelIngressInput` 的 `channel`/`thread`/`request_id`/`reply_to` 及入站查询，写入前即以 400 拒绝纯空白输入；历史已落盘行仍可只读核查。
- `AM-03`（P3）：`packages/opencorvus/src/trace/index.ts` — 让最终序列化器 `boundedEvent` 拥有完整字节预算：替换封套后实测编码字节数，若超 `max` 则按级裁剪可选摘要字段直至 `byteLength(line) <= max`；若连最小必选封套亦超过配置的 `max`，明确提示最小可行字节预算而非违约写出超限行。
- `AM-04`（P3）：`packages/opencorvus/src/server/routes/browser-preview.ts`、`packages/opencorvus/src/server/routes/interactive-artifact.ts` — 全部 `:taskID` 参数复用 `Task.shape.id`，全部 `:sessionID` 参数复用 `Identifier.schema("session")`，与相邻任务/会话路由一致返回 400 `invalid_format` 而将 404 留给合法不存在资源（同步更新 `packages/sdk/openapi.json`）。
- `AM-05`（P3）：`packages/opencorvus/src/usage/index.ts` — `resolveWindow` 将 `previousStart` 改为 `periodStart(start.minus({ milliseconds: 1 }), input.period)`，与 `current` 共享同一套日历边界法则，跨跳过日历日（如 `Pacific/Apia` `2011-12-30`）准确衔接上一完整周期。

### Phase 4：Overlay 设置面板无障碍、焦点恢复与校验精准化（Slice AN — 6 项：`AN-01`–`AN-06`）
- `AN-01`（P2）：`packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx` — 为每张市场卡片标题与操作文本分配组件作用域唯一 ID，给 `<article>` 绑定 `aria-labelledby={titleID}`，给 `Details`/`Install` 按钮绑定 `aria-labelledby="${actionID} ${titleID}"`，完整保留翻译与忙碌/已安装状态。
- `AN-02`（P2）：`packages/overlay/src/components/settings/rsi-genome/GenomeView.tsx` — 持有齿轮按钮 `settingsToggleRef`，点击 `Done` 关闭偏好子视图后在微任务/帧中显式将焦点归还齿轮按钮（不影响普通作用域切换）。
- `AN-03`（P3）：`packages/overlay/src/components/settings/rsi-genome/Preferences.tsx`、`DeveloperOptions.tsx` — 将预算与触发阈值校验错误移入各自 `TextField.Root` 内的 `<TextField.ErrorMessage role="alert">`，由既有 `TextField` 自动建立 `aria-describedby` 与 `aria-errormessage` 绑定。
- `AN-04`（P3）：`packages/overlay/src/components/settings/expert-squad/InstalledDetail.tsx` — 为 4 个页签标签分配基于 `createUniqueId()` 的稳定 ID，并显式给各 `<TabPanel aria-labelledby={...}>` 绑定对应标签，根治 Kobalte 首挂载注册时序导致 `Overview` 面板无名问题。
- `AN-05`（P3）：`packages/overlay/src/services/config.ts`、`packages/overlay/src/components/settings/NetworkPanel.tsx` — 单一 URL 解析函数区分语法/端口畸形（返回既有键 `channel.field_invalid_url`）与非法协议/内嵌凭据（返回既有键 `network.proxy.url_invalid`），由同一解析结果派生 `isValidNetworkProxyUrl`，零改动翻译文件。
- `AN-06`（P3）：`packages/overlay/src/components/settings/MissionSkillPanel.tsx` — 为项目目录与全局目录两行标题及按钮文本绑定唯一 ID，以 `aria-labelledby` 组合动作文本与作用域标题，保留主机相关动作文案与双语翻译。

---

## 交付与验收台账（Round 11 · 端口 18271–18275）

| 阶段 | 提交 SHA | 覆盖项 | 验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Phase 1 (Slice AK)** | `2e2b64909` | `AK-01`–`AK-03`（3 项） | `harness-round11-18271-remediation.test.ts`（AK 3/3）、`wave62-recovery-and-extensions.test.ts`（8/8）、`opencorvus typecheck` 0 错误 | 已完成 |
| **Phase 2 (Slice AL)** | `ef66a9f08` | `AL-01`–`AL-11`（11 项，含 3 项 P1） | `harness-round11-18271-remediation.test.ts`（AL 7/7 覆盖 11 项，含 Windows 实机 `FILE_SHARE_READ` 共享锁回滚原像恢复、忽略文件工作树保护、目录覆盖阻断、LSP 真实帧协议）、`opencorvus typecheck` 0 错误 | 已完成 |
| **Phase 3 (Slice AM)** | `7d64b13e9` | `AM-01`–`AM-05`（5 项）+ 15 项正向契约测试套件 | `harness-round11-18271-remediation.test.ts` **15/15**（83 断言，0 失败）、`usage-stats.test.ts` 全过、`channel-ingress-fact-storage.test.ts` 全过、`wave11` trace 用例通过 | 已完成 |
| **Phase 4 (Slice AN)** | `909802554` | `AN-01`–`AN-06`（6 项） | `overlay typecheck` 0 错误、`check:i18n`（5,939 keys）、`check:css-tokens`（15,053 refs / 288 tokens）、`overlay build` + `check:renderer-surface` 全绿；端口 `18275` 可见有头 Chromium 双语 14 屏人工逐图视觉复核全过（0 `pageerror` / 0 `consoleError`） | 已完成 |
| **OpenAPI 同步** | `dbd23b9a1` | `packages/sdk/openapi.json`（基于已提交 `HEAD` 快照 +19/-10 行） | `docs:check --treeish HEAD`（479 ops / 29 组全绿）、`module-topology --treeish HEAD`（2,071 模块 0/0/0 环）、`check:dead-code`（Knip 0 告警）、OpenAPI 路由清单 0 漂移 | 已完成 |

### 端口 `18275` 可见有头 Chromium 人工逐图视觉复核台账（Node.js Playwright `headless: false`）
- **实机验证脚本**：`scratch/r11-harness/verify-r11-gui.mjs`（隔离 `OPENCORVUS_HOME` 与临时 Git 夹具仓库，端口 `18271`–`18275` 终态监听数为 **0**，`0 pageErrors`、`0 consoleErrors`）。
- **已由主协调器 `read_file` 人工逐图复核的双语 14 屏证据（`en-US` `1440×900` + `zh-CN` `1280×720`）**：
  1. `en-light-01-an01-market.png` / `zh-dark-01-an01-market.png`：专家团市场卡片 `<article>` 与 `Details`/`Install`（`详情`/`安装`）按钮经 CDP `Accessibility.getPartialAXTree` 实证均包含目标专家团名称（如 `Details Academic Paper Review`、`Install Academic Paper Review`、`详情 Academic Paper Review`、`安装 Academic Paper Review`）。
  2. `en-light-02-an04-installed-overview.png` / `zh-dark-02-an04-installed-overview.png`：已安装专家团 `Advanced` 首次挂载即正确暴露 `role="tabpanel"` 名称 `Overview` / `概览`（显式 `aria-labelledby` 指向页签标题，零切换往返）。
  3. `en-light-03-an05-proxy-port.png` / `zh-dark-03-an05-proxy-port.png`：代理 URL 输入 `http://127.0.0.1:99999` 精准提示 `Enter a valid http:// or https:// URL.` / `请输入有效的 http:// 或 https:// 网址。`；输入 `socks5://127.0.0.1:1080` 则保留协议/内嵌凭据提示。
  4. `en-light-04-an06-mission-dirs.png` / `zh-dark-04-an06-mission-dirs.png`：Mission Skill 目录展开区两处复制路径按钮经 AX Tree 实证分别命名为 `Copy path Project` / `Copy path User global` 与 `复制路径 项目` / `复制路径 用户全局`。
  5. `en-light-05-an03-budget.png` / `zh-dark-05-an03-budget.png` 与 `en-light-06-an03-minruns.png` / `zh-dark-06-an03-minruns.png`：每日费用上限 `-1` 与最少记录 `1` 均呈完整行宽红色报错，且输入框绑定 `aria-invalid="true"`、`aria-describedby`、`aria-errormessage` 及非空 AX 描述文本。
  6. `en-light-07-an02-done-focus.png` / `zh-dark-07-an02-done-focus.png`：在自进化设置中回车触发 `Done` / `完成` 后，键盘焦点环准确落回右上角设置齿轮（`data-ui="rsi-settings-toggle"`，`aria-label="Settings"` / `"设置"`），不再落回 `document.body`。

# OpenCorvus Harness 第三十八轮 Astra 实机深度审计与源码根因优化方案（Slices EW–EZ · 隔离端口 19051–19065）

## 1. Recall（原始要求、验收指标、硬约束与全仓核查）

- **用户原始要求**：
  > `继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **隔离端口与严格流式约束**：
  - 审计端口：`19051`–`19054`（Server，服务端）与 `19061`–`19064`（Strict Streaming Mock LLM，严格流式模拟大语言模型，`nonStreamingCount = 0`）。
  - 实机复验端口：`19055`（Server）与 `19065`（Strict Streaming Mock LLM，`nonStreamingCount = 0`）。
  - 全部 10 个端口起跑前已验证 `ALL_10_PORTS_FREE_19051_19065`，收尾后再次核实全部释放。
- **硬约束（遵循 `AGENTS.md`）**：
  - 单一真源根因修复，禁止后备路径（fallback）、旧协议兼容层、影子状态、绕行补丁与无分析改动。
  - 所有大语言模型（LLM，Large Language Model）交互必须严格流式（`nonStreamingCount = 0`）。
  - 绝不新增、修改或运行用户界面（UI，User Interface）自动化测试；UI 验收仅使用可见有头（headed）Chromium 实机交互 + 截图人工视觉复核。
  - 非 UI 后端修复必须配聚焦正向契约测试，禁止纯负向断言测试。
  - 零跨文件并发污染：不碰 `packages/overlay/src/i18n/en-US.json` / `zh-CN.json`，精确路径提交（`git commit --only -- ...`），并经完整 `.husky/pre-push` 门禁推送，绝不使用 `--no-verify`。
- **四路独立 Astra 实机只读审计实测汇总（全部 4/4 exit 0，零安全过滤中断）**：
  - **Slice `EW`（`19051`/`19061` · CLI / Config / Provider / Export-Import）**：107 HTTP、73 CLI、2 次重启、86 SQLite 核查、`22/22` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EW-01`..`EW-05`，3 P1 + 2 P2）。
  - **Slice `EX`（`19052`/`19062` · File / Search / VCS / LSP / QuickNote）**：283 HTTP、1 次重启、8 次 SQLite 核查、`2/2` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EX-01`..`EX-05`，3 P1 + 2 P2）。
  - **Slice `EY`（`19053`/`19063` · Scheduled Automations / Squad Market / Channel / MCP UI）**：8/8 矩阵、167 张可见截图、`pageErrors = 0`、`1/1` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EY-01`..`EY-05`，1 High + 4 Medium）。
  - **Slice `EZ`（`19054`/`19064` · Home / Sidebar / Archive / Global Search / Dialogs UI）**：8/8 矩阵、112 张可见截图、`pageErrors = 0`、`21/21` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`EZ-01`..`EZ-05`，1 High + 3 Medium + 1 Low）。
- **主 Agent 独立核查与审图结论**：
  - 逐一审阅四份报告与关键缺陷截图（`103-back-project.png`、`146-save-error.png`、`160-discard.png`、`96-filtered.png`、`80-disabled-write.png`），确认全部 20 项均为真实高价值根因缺陷且所涉 21 个目标文件 100% 干净，全部纳入 **Wave 198（后端 10 项）** 与 **Wave 199（桌面界面 10 项，零 `i18n/*.json` 修改）** 直接根治。

---

## 2. Wave 198 — 后端/CLI 根因修复方案（10 项 `[CLEAN]`，6 P1 + 4 P2）

| 编号 | 级别 | 目标文件 | 现象与根因 | 单一真源根因修复 |
|---|---|---|---|---|
| `EW-01` | P1 | `packages/opencorvus/src/provider/removal.ts` | 项目级删除 Provider 时，局部所有权计入 `enabled_providers`，但跨作用域校验 `anotherScopeStillUsesProvider` 遗漏 `enabled_providers`，导致删掉共享凭据并断开其它项目与全局连接。 | 在 `usesProvider` 中将 `(config.enabled_providers ?? []).includes(providerID)` 纳入同一份引用清点，当其它作用域显式启用该服务商时保留共享凭据。 |
| `EW-02` | P1 | `packages/opencorvus/src/session/rollout-hydration.ts` | 将含 `assistant` 消息的 Rollout 导入空 `root` 会话直接写入数据库，导致重启后 `GET /session/{id}/message` 持续 500。 | 在 Rollout 导入写入前读取目标会话 `kind`/`parent_id`，对每条重绑消息调用共享 `validateSessionMessageRole`，不合法则在写入前拒绝。 |
| `EW-03` | P1 | `packages/opencorvus/src/session/index.ts` | 快照导入未按 `config/overlay.ts` 校验 `info.metadata.configOverlay`，放行 `model: 123` 导致后续配置读取与修复 PATCH 持续 500。 | 在快照 Zod `superRefine` 中调用 `SessionConfigOverlay.safeParse`（`config/overlay.ts`）校验 `info.metadata.configOverlay` 并在 `info.metadata.configOverlay` 路径报错。 |
| `EW-04` | P2 | `packages/opencorvus/src/session/index.ts` | 快照消息归属校验（`info.sessionID === snapshot.info.id`）发生在 `ensureRegistered()` 之后，导致被拒导入残留幽灵项目注册。 | 将消息归属一致性校验前移至快照 `superRefine`，使 CLI 预检与写入端共用同一前置校验规则。 |
| `EW-05` | P2 | `packages/opencorvus/src/cli/cmd/skill.ts` | 重复传入 `--format json --format json` 被 yargs 解析为数组，比较 `=== "json"` 失败并静默退出 0 输出纯文本。 | 复用 `cli/cmd/attach-options.ts` 的 `coerceSingleChoice(["text", "json"], "--format")` 拒绝重复参数。 |
| `EX-01` | P1 | `packages/opencorvus/src/project/vcs.ts` | 被目录替换的已跟踪文件在 `POST /vcs/discard`（`includeUntracked: false`）下执行 `git restore --worktree`，将目录内未选中与被忽略子文件全部删空。 | 在丢弃规划与复验中检查物理磁盘类型（`lstatSync`），若已跟踪文件路径当前被目录占据则拒绝还原并保留目录内容。 |
| `EX-02` | P1 | `packages/opencorvus/src/project/vcs.ts` | `POST /vcs/stash` 遇到目录替换文件失败时若 `stash@{0}` 变化即自动 `git stash drop`，永久孤立唯一恢复点。 | 失败时保留 Git 已创建的 `stash@{0}` 引用并在错误详情中返回对象哈希，绝不自动丢弃恢复点。 |
| `EX-03` | P1 | `packages/opencorvus/src/project/vcs.ts` | `POST /vcs/stage` 将被目录替换的已跟踪文件路径传给 `git add`，递归暂存目录内未选中子文件。 | 当暂存路径在磁盘上是目录且索引中为文件条目时，改为仅移除该精确索引条目（`git rm --cached --ignore-unmatch --`）而不递归 `git add` 子项。 |
| `EX-04` | P2 | `packages/opencorvus/src/file/paths.ts` | 非 Git 项目存在 `.ignore` 目录时 `loadRules` 将其当规则文件读取并抛 `EISDIR` 500，污染全部写/列表/stat 响应。 | 在 `loadRules` 中先通过 `lstat`/`stat` 或 `EISDIR` 判定跳过目录，仅保留真实文件读取错误。 |
| `EX-05` | P2 | `packages/opencorvus/src/lsp/typescript-service.ts` | 工作区诊断仅扫描根 `tsconfig.json` 的 `fileNames`，当根配置使用 `files: []` + `references: [{ path: "./app" }]` 时静默遗漏引用子项目错误。 | 递归发现工作区内 `references` 引用的子 `tsconfig.json`，去重配置与文件并共享 200 文件预算，无法解析的引用标记 `incomplete: true`。 |

---

## 3. Wave 199 — 桌面界面根因修复方案（10 项 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标文件 | 现象与根因 | 单一真源根因修复 |
|---|---|---|---|---|
| `EY-01` | High | `packages/overlay/src/components/settings/scheduled-automations/draft.ts` | 定时任务在所选项目与全局作用域间来回切换时，`selectScope` 破坏性覆写 `executionMode: "local"`，静默丢失专用工作树隔离。 | 移除 `selectScope` 对 `executionMode` 的破坏性重置，由既有 `canonicalAutomationDraft` 在非项目提交时统一归一化为 `"local"`。 |
| `EY-02` | Medium | `packages/overlay/src/components/settings/market-model.tsx` | 从 Squad Market 切到已安装专家团再返回后，安装范围重置为全局且搜索/筛选丢失。 | 在设置会话层按项目目录与 API 权威修订号记忆 Squad Market 的 scope、query 与 filter，切换项目或鉴权变更时清理。 |
| `EY-03` | Medium | `packages/overlay/src/components/settings/scheduled-automations/model.ts` | 非 Git 文件夹保存专用工作树返回 412 `WorktreeNotGitError`，但前端展示“无法确认保存结果”通用提示。 | 在 `automationFailure` 具名错误映射中将 `WorktreeNotGitError` 映射至现有 `tool.worktree_not_git`。 |
| `EY-04` | Medium | `packages/overlay/src/components/settings/ChannelsPanel.tsx` | 启用通道后保存提示缺少必填字段，但表单中必填与可选字段无任何视觉与无障碍区分。 | 复用共享 `channelRequiredFields(ChannelId.parse(entry().id))`，在启用时为必填字段渲染 `*` 标记与 `required` 属性。 |
| `EY-05` | Medium | `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`<br>`packages/overlay/src/components/settings/skill-market/mcp-operations.ts` | 打开空白 Add MCP 未输入任何内容按 Esc 收起后再点编辑现有 MCP，误弹“未保存输入”丢弃确认框。 | 在收起与切换编辑守卫中统一使用既有 `isMcpFormDirty`，零改动草稿直接丢弃不弹警告。 |
| `EZ-01` | High | `packages/overlay/src/components/CommandPalette.commands.ts` | Ctrl+K 全局搜索按筛选结果重新编号同名对话（侧栏 3/2 在搜索中变成 2/1），误导用户选错会话。 | 基于完整活跃台账一次性计算 `workLedgerConversationOrdinals(allRows)` 并按会话 ID 查表，保持搜索与侧栏编号一致。 |
| `EZ-02` | Medium | `packages/overlay/src/components/conversation/home-model.ts`<br>`packages/overlay/src/app/navigation.ts`<br>`packages/overlay/src/app/OverlayRoot.tsx` | 首页点击跨模式快捷示例（如 Code → Mission）因导航推进 selectionEpoch，首次点击丢失示例文案需点两次。 | 由 `handleComposerIntentChange` 返回被接受的新 selectionEpoch，首页 starter 校验新 epoch 匹配后一次性写入示例文案。 |
| `EZ-03` | Medium | `packages/overlay/src/components/conversation/views.tsx`<br>`packages/overlay/src/components/conversation/home-model.ts` | 离线时首页快捷示例按钮仍可点击并直接写入已禁用输入框，导致文本无法编辑且重连后消失。 | 将 composer 可用性状态传入 starter 按钮作为 `disabled` 条件并在提交前复检。 |
| `EZ-04` | Medium | `packages/overlay/src/components/settings/ArchivePanel.results.tsx`<br>`packages/overlay/src/components/settings/ArchivePanel.tsx` | 归档列表中焦点在“恢复”或“删除”按钮上按 Escape 直接关闭整个设置页而非返回归档搜索框。 | 为归档行三个操作按钮统一绑定行级键盘处理器，在 Restore/Delete 上按普通 Escape 聚焦回归档搜索框并阻止冒泡关闭设置。 |
| `EZ-05` | Low | `packages/overlay/src/components/ui/ComboboxControl.tsx` | 全局搜索焦点在清除（`×`）按钮上时底部提示“Esc 清除”，按 Esc 却直接关闭搜索弹窗。 | 在清除按钮上复用输入区的普通 Escape 清除逻辑：有查询词时清空并聚焦输入框，空查询时才允许关闭。 |

---

## 4. Delivery Ledger（实施与验收台账）

- **Wave 198（后端/CLI 10 项 `[CLEAN]` 根因修复，6 P1 + 4 P2 + 3 组正向契约单测）**：
  - 改动文件：`packages/opencorvus/src/provider/removal.ts`、`packages/opencorvus/src/session/rollout-hydration.ts`、`packages/opencorvus/src/session/index.ts`、`packages/opencorvus/src/cli/cmd/skill.ts`、`packages/opencorvus/src/project/vcs.ts`、`packages/opencorvus/src/file/paths.ts`、`packages/opencorvus/src/lsp/typescript-service.ts`、`packages/opencorvus/test/round38-backend-astra-remediation.test.ts`。
  - 静态与单测验证：`bun run check:module-topology -- --working-tree` 通过（`2172 modules, 13168 static edges, static cycles 0`）；`bun test packages/opencorvus/test/round38-backend-astra-remediation.test.ts` 通过（`3 pass, 0 fail`）。
- **Wave 199（桌面界面 10 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）**：
  - 改动文件：`packages/overlay/src/components/settings/scheduled-automations/draft.ts`、`packages/overlay/src/components/settings/scheduled-automations/model.ts`、`packages/overlay/src/components/settings/market-model.tsx`、`packages/overlay/src/components/settings/ChannelsPanel.tsx`、`packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts`、`packages/overlay/src/components/settings/skill-market/mcp-operations.ts`、`packages/overlay/src/services/work-ledger.ts`、`packages/overlay/src/components/CommandPalette.commands.ts`、`packages/overlay/src/app/navigation.ts`、`packages/overlay/src/app/OverlayRoot.tsx`、`packages/overlay/src/components/conversation/model.ts`、`packages/overlay/src/components/conversation/home-model.ts`、`packages/overlay/src/components/conversation/views.tsx`、`packages/overlay/src/components/settings/ArchivePanel.results.tsx`、`packages/overlay/src/components/settings/ArchivePanel.tsx`、`packages/overlay/src/components/ui/ComboboxControl.tsx`。
  - 静态门禁验证：`check:architecture-index ok`、`packages/overlay` `tsc --noEmit` 0 错误、`check:i18n ok (2 locales, 6109 top-level keys)`、`vite build + check:renderer-surface` 通过、`check:css-tokens` 通过（`15970 references across 2 documents`）。
- **端口 `19055`/`19065` 真实服务端 + 可见有头 Chromium 实机复验**：
  - `EX-04` 实测 `.ignore` 目录存在时 `GET /file?path=` 返回 HTTP `200`；`EZ-02` 实测首页点击跨模式示例首次即写入 `130` 字符文案；`EY-04` 实测通道表单必填项显示 `*` 标识；严格流式 `nonStreamingCount = 0`，`pageErrors = 0`，2 张实机截图全部人工视觉复核无误。


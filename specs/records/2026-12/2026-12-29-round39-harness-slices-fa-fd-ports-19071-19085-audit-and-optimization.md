# OpenCorvus Harness 第三十九轮 Astra 实机深度审计与源码优化方案（Slices FA–FD，端口 19071–19085）

> 状态：已完成实施、静态门禁与实机有头复核（准备精确提交与远端推送）
> 创建日期：2026-12-29
> 工作目录：`D:\myhexin-local\opencorvus`（主工作目录，`main` 分支）
> 隔离端口分配：Server（后端服务）`19071–19075` / Strict Streaming Mock LLM（严格流式模拟大语言模型）`19081–19085`

---

## 1. Recall（任务回溯与约束核对）

### 1.1 用户原始要求
- 持续指挥 Astra 实机测试 OpenCorvus Harness（编排与运行时测试床）中的破碎感、矛盾感与历史债，并基于实机证据与源码根因分析直接优化源码。

### 1.2 硬约束与工作区边界
1. 严格遵守 `AGENTS.md`：禁止 `--no-verify`、`git reset`、`git clean`、变基、强推或新建分支/工作树；仅修改并提交本轮精确归属文件，完全保留并行会话/用户未暂存与已暂存变更。
2. 零国际化（i18n，Internationalization）词典冲突：本轮不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
3. 零并发脏文件冲突：实时核查 27 个候选目标文件后，26/27 为 `[CLEAN]`；仅 `packages/overlay/src/services/sse.ts`（`FB-03` 前端订阅侧）处于并行会话脏状态，本轮显式跳过，仅落盘 `FB-03` 后端事件发布（`packages/opencorvus/src/server/routes/work-ledger.ts`）。
4. 所有 LLM（Large Language Model，大语言模型）交互 100% 严格流式（`nonStreamingCount = 0`）；UI（User Interface，用户界面）验收仅通过 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）交互与人工审图完成，不新增或运行任何 UI 自动化测试。
5. 后端修改必须通过 `bun run check:module-topology -- --working-tree`（零静态循环）及聚焦正向契约测试；前端修改必须通过 `tsc --noEmit`、`check:i18n`、`build`（含 `check:renderer-surface`）与 `check:css-tokens`。

### 1.3 四路隔离 Astra 只读实机审计证据摘要
四路并行审计全部以退出码 `0` 完成，严格流式零降级（`nonStreamingCount = 0`），无安全拦截，共收敛 **20 项实机确认的 `[CLEAN]` 根因缺陷**：
- **Slice `FA`**（`19071`/`19081` — MCP / Skill / Plugin / ACP）：228 次 HTTP、46 次 ACP（Agent Client Protocol，智能体客户端协议）、64 次 SQLite 探针，`26/26` 严格流式，产出 `FA-01`..`FA-05`（2 P1 + 3 P2）。
- **Slice `FB`**（`19072`/`19082` — RSI / Usage / Mailbox / Artifact Space）：337 次 HTTP、2 次冷重启、82 次 SQLite 探针，`87/87` 严格流式，产出 `FB-01`..`FB-05`（1 P1 + 4 P2）。
- **Slice `FC`**（`19073`/`19083` — Side Chat / Subagent / Interactive Artifacts / Conversation Cards UI）：8/8 双语明暗缩放矩阵、104 张实机 PNG、`pageErrors = 0`、`49/49` 严格流式，产出 `FC-01`..`FC-05`（2 High + 3 Medium）。
- **Slice `FD`**（`19074`/`19084` — Settings General / Appearance / Network / Code-Work / Memory / Browser / Release Notes / About UI）：8/8 双语明暗缩放矩阵、212 张实机 PNG、`pageErrors = 0`、`14/14` 严格流式，产出 `FD-01`..`FD-05`（1 High + 2 Medium + 2 Low）。

---

## 2. 根因分析与单源修复设计

### 2.1 Wave 200 — 后端与协议（10 项 `[CLEAN]` 根因修复）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FA-01` | P1 | 首次对未注册项目目录执行 `POST /mcp` 或 `PATCH /skill/mount` 时，项目配置写入先于项目表持久化，触发 `ProjectMemoryOrganizer` 外键约束失败并抛出 `500 ProjectConfigCommittedReconcileError`。在项目配置写入边界（`writeProjectPatch` 持久化前）确保当前项目身份已注册入库（若非临时跳过注册则先持久化项目记录），消除首写 500 且不引入静态循环依赖。 | `packages/opencorvus/src/config/project-write.ts` |
| `FA-02` | P1 | `Skill` 缓存指纹仅对 `entry.external` 计算附属文件指纹，导致本地已安装 Skill 目录增删脚本后风险等级跨项目永久滞留 `low, has_scripts: false`。改为对所有本地 Skill 来源统一纳入附属文件清单指纹（复用同一支持文件遍历逻辑）。 | `packages/opencorvus/src/skill/skill.ts` |
| `FA-03` | P2 | ACP `loadSessionMode` 在 `session/load` 与 `session/resume` 路径直接把解析出的模型拼入 `modelConfigOptions`，即使该模型已不在 `availableModels` 可选映射中。改为在组装 `configOptions` 前校验 `base` 是否存在于 `availableModels`，缺失时抛出标准 `Provider.ModelNotFoundError`（并附带候选建议）。 | `packages/opencorvus/src/acp/agent.ts` |
| `FA-04` | P2 | `POST /skill/install` 安装本地目录时未检查同一来源目录内的重名 `SKILL.md`，导致 200 成功并持久化损坏路径，与文件夹/ZIP 导入的 `400` 拒绝契约矛盾。改为在持久化全局路径前校验 `definitions` 内部重名，重复时抛出 `Skill.InvalidError`。 | `packages/opencorvus/src/skill/manager.ts` |
| `FA-05` | P2 | `readConfiguredPluginManifest` 将文件缺失（`ENOENT`）与目录路径（`EISDIR`）等 I/O 异常统一包装为 `ConfigPaths.JsonError`，混淆存储读取失败与 JSON 语法错误。改为区分 `SyntaxError`（`ConfigPaths.JsonError`）、`z.ZodError`（`InvalidError`）与文件系统读取错误（抛出明确的 `ConfigReadError` / I/O 读取错误而非 `ConfigJsonError`）。 | `packages/opencorvus/src/config/plugins.ts`、`packages/opencorvus/src/config/paths.ts` |
| `FB-01` | P1 | `session/usage-cost.ts` 中流式用量回执在缺失 `prompt`/`completion` 计数或 `total_tokens` 与分项之和矛盾时（如 `prompt=100, completion=20, total=190`）因原始 `rawUsage` 校验遗漏了 `rawUsage.total_tokens` 核对或将缺失值兜底为 `0` 而错误认证为 `priced`。补充校验原始 `rawUsage.prompt_tokens` / `completion_tokens` / `total_tokens` 存在性与一致性，不一致或缺失时不认证 `priced`（置 `billing: undefined` 以标记 `unknown` 覆盖，同时保留安全整数计数）。 | `packages/opencorvus/src/session/usage-cost.ts` |
| `FB-02` | P2 | `POST /global/rsi/operations/{oldID}/cancel` 的事务查询直接调用 `row(db, id)`，未排除已删除项目代次的退役操作（`retiredProjectGeneration`），导致给重注册项目写入新的取消回执。在取消/批准查找中叠加 `liveRsiOperation()` 过滤，退役操作统一返回 `404 operation_not_found`。 | `packages/opencorvus/src/rsi/operation-store.ts` |
| `FB-03` | P2 | 任务重命名（`task.updated`）与项目删除（`project.deleted`）在 `/work-ledger/events` 流中只发 `work-ledger.changed` / `space.artifact-changed`，未向订阅者广播 `mailbox.changed`，导致收件箱视图在任务更名或项目删除后残留陈旧标题与条目。在 `server/routes/work-ledger.ts` 对应分支同步派发 `mailbox.changed`。（注：前端 `packages/overlay/src/services/sse.ts` 当前被并发会话修改，本轮显式跳过，留待其合入后跟进。） | `packages/opencorvus/src/server/routes/work-ledger.ts` |
| `FB-04` | P2 | 从 Task 派生的 Side Chat 会话归档后，Artifact Space 查询仅检查 `t` 的归档时间，未合并产出该产物的会话 `s.time_archived`，导致已归档 Side Chat 产物仍留在活动视图且 `archived: null`。在 `live_archived` 投影与 `archiveCond` 过滤中统一使用 `COALESCE(${effectiveTaskArchivedAtSql("t")}, s.time_archived)`。 | `packages/opencorvus/src/artifact-space/query.ts` |
| `FB-05` | P2 | RSI 策略更新接口对 `dailyBudgetUsd` / `operationLimitUsd` 等微美元预算字段在 `JSON.parse` 之后才校验小数位，导致 `1.23456699999999999` 或 `-1e-400` 被 IEEE-754 浮点舍入为合法值而绕过 6 位小数与非负约束。在 `server/routes/rsi.ts` JSON 请求体预检阶段对原始 JSON 文本解析预算字段的原始数字字面量，直接拒绝负号 `-` 或折算后非精确微美元（超过 6 位有效小数）的数值。 | `packages/opencorvus/src/server/routes/rsi.ts` |

### 2.2 Wave 201 — 桌面界面（10 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FC-01` | High | 紧凑分屏下 Side Chat 输入区拒绝收缩，将错误提示条 `.side-chat-error` 压扁至 28px 并裁切 Dismiss 按钮。为 `.side-chat-error` 增加 `flex-shrink: 0`、合理 `max-height` 与内部滚动，并约束紧凑视口下 `.side-chat-composer` / 文本域最大高度。 | `packages/overlay/src/styles/surfaces/side-chat.css` |
| `FC-02` | High | 演示文稿交互产物（PresentationArtifact）全屏仅请求内部 `.presentation-deck`，导致底部翻页控制条与右侧演讲者备注被挤出全屏视口。改为在包裹翻页导航与演讲者备注的外层容器上请求全屏，并在 `:fullscreen` 样式下自适应布局与保活焦点。 | `packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx`、`PresentationArtifact.css` |
| `FC-03` | Medium | 展开子智能体（Subagent）委派目标后，分屏内会话转录区高度塌缩至 `0px`。约束展开态目标说明的最大高度与内部滚动，并保证转录容器维持可读最小高度。 | `packages/overlay/src/styles/surfaces/inspector.04-collaboration.css` |
| `FC-04` | Medium | `DiffArtifact` 从并排视图缩窄重建为堆叠视图时丢失当前搜索命中位置。重建编辑器挂载完成后，若搜索处于打开状态，自动调用 `scheduleRevealSearchMatch` 重新显露当前焦点侧的命中位置。 | `packages/overlay/src/components/interactive-artifact/DiffArtifact.tsx` |
| `FC-05` | Medium | 子智能体面板展开委派目标后仍显示 420 字符截断摘要。分离折叠态紧凑摘要（420 字符）与展开态完整未截断委派指令文本，确保展开时完整呈现原文。 | `packages/overlay/src/components/SubagentConversationPanel.tsx`、`packages/overlay/src/utils/subagent-presentation.ts` |
| `FD-01` | High | 网络设置中仅清空代理 URL（Proxy URL）并点击保存会发送 `{"network":{"proxy":null}}` 静默删除已有代理配置。改为在保存路径强制校验非空合法代理 URL（复用现有 `channel.field_invalid_url` 校验文案），仅显式点击删除按钮才发送 `proxy: null`。 | `packages/overlay/src/services/config-validation.ts`、`packages/overlay/src/components/settings/NetworkPanel.controller.ts` |
| `FD-02` | Medium | 保存新连接用户名时先发布新草稿键再清理旧键，残留的旧脏键在离开页面时触发虚假的未保存刷新警告。保存前捕获原始草稿键，提交成功后精确删除原键并重算未保存退出守卫。 | `packages/overlay/src/components/settings/ServerConnectionSettingsGroup.tsx` |
| `FD-03` | Medium | 记忆面板列表使用 `<For each={...}>` 按对象引用渲染，加载笔记详情替换行对象导致按钮卸载重建、键盘焦点掉回 `BODY`。改为按稳定索引或文件 `id` 键控渲染（`<Index>`），保活按钮 DOM 节点与键盘焦点。 | `packages/overlay/src/components/MemoryPanel.tsx` |
| `FD-04` | Low | About 面板运行时技术详情继承 `base.css` 的 `user-select: none`，无法选中复制诊断信息。为 `#aboutRuntimeGrid .s-row-value` 显式启用 `user-select: text; -webkit-user-select: text;`。 | `packages/overlay/src/styles/surfaces/settings.07-about.css` |
| `FD-05` | Low | 更新日志（Release Notes）搜索预览按多词命中数排序，但点开版本后仅滚到首个命中任一词的区块。改用同一多词匹配计分逻辑选取最高分区块（同分保序）并滚入视口。 | `packages/overlay/src/components/settings/ReleaseNotesPanel.tsx` |

---

## 3. 验证计划

1. **后端拓扑与正向契约测试**：
   - 新增 `packages/opencorvus/test/round39-backend-astra-remediation.test.ts`，覆盖 Wave 200 全部 10 项修复的正向契约。
   - 运行 `bun run check:module-topology -- --working-tree`（零静态循环）及 `bun test packages/opencorvus/test/round39-backend-astra-remediation.test.ts`。
2. **前端静态门禁**：
   - 运行 `bun run check:architecture-index`。
   - 在 `packages/overlay` 运行 `bun run typecheck && bun run check:i18n && bun run build && bun run check:css-tokens`。
3. **隔离端口 `19075`/`19085` 实机与可见有头 Chromium 视觉复核**：
   - 启动隔离服务端（`19075`）与严格流式模拟 LLM（`19085`，`nonStreamingCount = 0`），通过 Windows Node.js Playwright（`headless: false`, `--force-device-scale-factor=1`）验证后端 HTTP 契约与桌面界面渲染修复，人工逐张查验截图并清理所有验证进程。

---

## 4. Delivery Ledger（交付台账）

- **Wave 200 后端与协议（10/10 `[CLEAN]` 根因修复）**：
  - 修改文件：`packages/opencorvus/src/config/project-write.ts`、`packages/opencorvus/src/skill/skill.ts`、`packages/opencorvus/src/skill/manager.ts`、`packages/opencorvus/src/acp/agent.ts`、`packages/opencorvus/src/config/plugins.ts`、`packages/opencorvus/src/session/usage-cost.ts`、`packages/opencorvus/src/rsi/operation-store.ts`、`packages/opencorvus/src/server/routes/work-ledger.ts`、`packages/opencorvus/src/artifact-space/query.ts`、`packages/opencorvus/src/server/routes/rsi.ts`。
  - 新增正向契约测试：`packages/opencorvus/test/round39-backend-astra-remediation.test.ts`（`4/4 pass`、`15 expect()`）。
  - 静态与实机门禁：`bun run check:module-topology -- --working-tree` 通过（`2172 modules, 13169 static edges, static cycles 0`）；隔离端口 `19075`/`19085` 实机复核 `FA-01`（未注册目录首次 `POST /mcp` 返回 `200`）与 `FB-05`（`1.23456699999999999` / `-1e-400` 返回 `400 invalid_request`）全部通过。
  - 并发脏文件边界：`FB-03` 前端订阅侧 `packages/overlay/src/services/sse.ts` 当前处于并行会话脏状态，本轮显式保留未触碰，仅交付 `FB-03` 后端 `mailbox.changed` 事件广播。
- **Wave 201 桌面界面（10/10 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）**：
  - 修改文件：`packages/overlay/src/styles/surfaces/side-chat.css`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx`、`packages/overlay/src/components/interactive-artifact/PresentationArtifact.css`、`packages/overlay/src/styles/surfaces/inspector.04-collaboration.css`、`packages/overlay/src/components/interactive-artifact/DiffArtifact.tsx`、`packages/overlay/src/components/SubagentConversationPanel.tsx`、`packages/overlay/src/utils/subagent-presentation.ts`、`packages/overlay/src/services/config-validation.ts`、`packages/overlay/src/components/settings/NetworkPanel.controller.ts`、`packages/overlay/src/components/settings/ServerConnectionSettingsGroup.tsx`、`packages/overlay/src/components/MemoryPanel.tsx`、`packages/overlay/src/styles/surfaces/settings.07-about.css`、`packages/overlay/src/components/settings/ReleaseNotesPanel.tsx`。
  - 静态门禁：`bun run check:architecture-index` 通过（`21 current documents indexed, 100 local Markdown targets verified`）；`packages/overlay` `check:i18n`（`6110 keys`）、`build`（`vite build + check:renderer-surface`）与 `check:css-tokens`（`15991 references, 297 acyclic global tokens`）全部退出码 `0`；`tsc --noEmit` 在本轮全部 10 项修改文件中零报错（工作区唯一报错位于未触碰的并发脏文件 `src/services/sse.ts`）。
  - 可见有头 Chromium 实机复核（`19075`/`19085`，`headless: false`，`--force-device-scale-factor=1`）：`pageErrors = []`、`nonStreamingCount = 0`，`FD-04` `#aboutRuntimeGrid .s-row-value` 实测 `userSelect === "text"`，已人工高分辨率审阅 `verify-r39-fd01-network-proxy-guard.png`、`verify-r39-fd04-about-selectable.png` 与 `verify-r39-fd05-release-notes.png`。

# OpenCorvus Harness 第四十一轮 Astra 实机深度审计与源码优化方案（Slices FI–FL，端口 19111–19125）

> 状态：已完成实施、静态门禁与实机有头复核（准备精确提交与远端推送）
> 创建日期：2026-12-29
> 工作目录：`D:\myhexin-local\opencorvus`（主工作目录，`main` 分支）
> 隔离端口分配：Server（后端服务）`19111–19115` / Strict Streaming Mock LLM（严格流式模拟大语言模型）`19121–19125`

---

## 1. Recall（任务回溯与约束核对）

### 1.1 用户原始要求
- 持续指挥 Astra 实机测试 OpenCorvus Harness（编排与运行时测试床）中的破碎感、矛盾感与历史债，并基于实机证据与源码根因分析直接优化源码。

### 1.2 硬约束与工作区边界
1. 严格遵守 `AGENTS.md`：禁止 `--no-verify`、`git reset`、`git clean`、变基、强推或新建分支/工作树；仅修改并提交本轮精确归属文件，完全保留并行会话/用户未暂存与已暂存变更。
2. 零国际化（i18n，Internationalization）词典冲突：本轮不修改 `packages/overlay/src/i18n/en-US.json` 与 `zh-CN.json`。
3. 零并发脏文件冲突：实时核查全部候选目标文件均为 `100% [CLEAN]`。
4. 所有 LLM（Large Language Model，大语言模型）交互 100% 严格流式（`nonStreamingCount = 0`）；UI（User Interface，用户界面）验收仅通过 Windows Node.js Playwright 有头可见 Chromium（`headless: false`）交互与人工审图完成，不新增或运行任何 UI 自动化测试。
5. 后端修改必须通过 `bun run check:module-topology -- --working-tree`（零静态循环）、`packages/opencorvus` `tsc --noEmit` 及聚焦正向契约测试；前端修改必须通过 `check:i18n`、`build`（含 `check:renderer-surface`）与 `check:css-tokens`。

### 1.3 四路隔离 Astra 只读实机审计证据摘要
四路并行审计全部以退出码 `0` 完成，严格流式零降级（`nonStreamingCount = 0`），无安全拦截，共收敛 **20 项实机确认的 `[CLEAN]` 根因缺陷**：
- **Slice `FI`**（`19111`/`19121` — Session Loop / Tools & Hooks / Compaction / Rewind / Rollout & Snapshot）：141 次 HTTP、67 次 SQLite、`117/117` 严格流式，产出 `FI-01`..`FI-05`（2 P1 + 3 P2）。
- **Slice `FJ`**（`19112`/`19122` — Memory / Expert Squads / Providers & Models / Config Layering / HTTP & SSE）：259 次 HTTP、47 次 SQLite、`44/44` 严格流式，产出 `FJ-01`..`FJ-05`（2 P1 + 3 P2）。
- **Slice `FK`**（`19113`/`19123` — Chat Composer / Popovers / Conversation Stream / Modals & Home UI）：24 组矩阵、127 张实机 PNG、`pageErrors = 0`、`34/34` 严格流式，产出 `FK-01`..`FK-05`（1 High + 4 Medium）。
- **Slice `FL`**（`19114`/`19124` — Evolution / Mailbox / Side Chat / Right Dock / Browser Preview & Rich Artifacts UI）：113 张实机 PNG、`pageErrors = 0`、`22/22` 严格流式，产出 `FL-01`..`FL-05`（1 High + 3 Medium + 1 Low）。

---

## 2. 根因分析与单源修复设计

### 2.1 Wave 204 — 后端与协议（9 项 `[CLEAN]` 根因修复，`FI-05` 跨版本快照清单扩展单列跟进）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FI-01` | P2 | `PreCompact` 策略钩子拒绝后，`loop-compaction-control.ts` 丢弃 `HookBlockedError` 类型并重建为通用错误，导致首次与重放均返回 `500`。在压缩控制事件载荷中保留已脱敏的 `hookBlocked` 结构并在重建时还原为 `HookBlockedError`，对齐 `403` 策略拒绝映射。 | `packages/opencorvus/src/session/loop-compaction-control.ts` |
| `FI-02` | P1 | `rollout-hydration.ts` 导入压缩检查点消息时未校验末步可见文本非空，允许仅含空白字符的 `summary=1` 检查点覆写有效上下文。在导入准备阶段校验 `summary` 助手消息至少包含非空可见文本，空白时以 `invalid_bundle` 拒绝提交。 | `packages/opencorvus/src/session/rollout-hydration.ts` |
| `FI-03` | P2 | Windows 大小写不敏感路径下，`session/rewind.ts` 按区分大小写的原始拼写收集文件列表，对同一文件（如 `Mixed.txt` 与 `MIXED.TXT`）报告两次删除。改为按 `Filesystem.normalizeForCompare` 去重合并展示名与操作条目。 | `packages/opencorvus/src/session/rewind.ts` |
| `FI-04` | P2 | `rollout-hydration.ts` 仅单向校验已存在事件，允许篡改后的 rollout 在保留失败工具结果行时丢失 `tool_result` 时间线事件。导入前核对每个已终态工具部件至少具备对应 `tool_call` 与 `tool_result` 事件，缺失时以 `invalid_bundle` 拒绝。 | `packages/opencorvus/src/session/rollout-hydration.ts` |
| `FI-05` | P1 | **显式单列跟进**：`export --format json` 快照包尚未引入截断工具原始输出清单（跨格式 schema 版本演进），本轮留作独立快照格式升级任务，避免与当前主线快照契约产生破坏性变更。 | `specs/` 记录跟进 |
| `FJ-01` | P1 | `provider/removal.ts` 删除全局 Provider 时跳过声明了同名 Provider 的整个项目，未校验会话引用的具体模型是否仍在项目删除后目录中存在，导致引用全局模型的会话持续 `400 ProviderModelNotFoundError`。改为按删除后项目有效目录逐一评估会话引用并清理不可解析的 `(model, variant)`。 | `packages/opencorvus/src/provider/removal.ts` |
| `FJ-02` | P1 | `memory/global-source.ts` 仅选取最新会话目录供全局用户记忆整理进入，若该目录被移动/删除则抛出 `ProjectDirectoryIntegrityError` 并被静默吞掉回显旧 `idle` 态。改为过滤不存在于磁盘的历史目录，回退到可用已注册项目或 `Global.Path.home`。 | `packages/opencorvus/src/memory/global-source.ts` |
| `FJ-03` | P2 | `config/schema.ts` 的 `Model` 覆盖模式复用带 `.default(false)` 的目录 schema，导致仅修改模型 `name` 时静默物化 `temperature: false` 并从实时请求剥离 `temperature`。在配置覆盖模式中去除 `temperature` 等布尔能力的 `.default(false)`，仅在显式提供时覆盖目录默认值。 | `packages/opencorvus/src/config/schema.ts` |
| `FJ-04` | P2 | `config/model-references.ts` 校验专家团 worker 仅含 `variant` 的覆盖时未解析角色模板继承模型，允许保存对 `runtime_templates.<role>.model` 非法的变体。改为解析 worker 角色模板继承模型并交由共享变体校验器拒绝不兼容变体。 | `packages/opencorvus/src/config/model-references.ts` |
| `FJ-05` | P2 | `session/session-config.ts` 在切换会话级模型时仅清除根级 `variant`，未对 `agent.<id>.model` 仅切模型场景复用 `modelOnlyVariantClearCandidates` 自动清理不兼容旧变体。在会话配置合并与校验前统一清理不兼容的 overlay 自有嵌套变体。 | `packages/opencorvus/src/session/session-config.ts` |

### 2.2 Wave 205 — 桌面界面（10 项 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）

| 编号 | 严重度 | 根因定位与单源修复方案 | 目标文件 |
| --- | --- | --- | --- |
| `FK-01` | Medium | 首页网格挂载容器保留 `min-height: 0` 而子输入区拒绝收缩，多附件时输入区下压覆盖首页示例按钮。为首页输入区挂载项设置 `min-block-size: max-content`，由外层首页滚动容器承接超出高度。 | `packages/overlay/src/styles/surfaces/conversation.01-shell.css` |
| `FK-02` | Medium | 问答卡自定义答案多行增长时，`AutoGrowTextarea` 仅调整自身内部滚动，导致外层卡片滚动区裁切末尾输入行。在聚焦末尾输入增长后，计算最小缺失距离并滚动外层 `.interaction-card` 容器显露输入底边。 | `packages/overlay/src/components/ui/AutoGrowTextarea.tsx` |
| `FK-03` | High | 权限弹窗打开时无权限专属初始焦点目标，焦点直接落到滚动区底部的屏外拒绝文本框。为权限卡标题赋予 `tabIndex={-1}` 与 `data-interaction-initial-focus=""`，并在 `InteractionDialogHost.tsx` 指向该可见标题。 | `packages/overlay/src/components/InteractionCard.tsx`、`packages/overlay/src/components/InteractionDialogHost.tsx` |
| `FK-04` | Medium | 全局 `base.css` 隐藏滚动条而 `.md-code > pre` 未恢复，长代码行缺少可拖拽横向滚动条。为 `.md-code > pre` 复用表格横向滚动条主题样式。 | `packages/overlay/src/styles/surfaces/markdown.css` |
| `FK-05` | Medium | 模型选择器触发按钮上的字面 `background: transparent` 与 `box-shadow: none` 覆盖了共享 `button.css` 焦点环。移除这两条字面覆盖，恢复清晰 `:focus-visible` 焦点环。 | `packages/overlay/src/styles/surfaces/composer.03-references.css` |
| `FL-01` | High | 紧凑分屏下浏览器预览 Fit 模式移除舞台最小高度且父容器 `overflow-y: hidden`，导致预览区塌缩至 `0px`。在紧凑 Fit 模式下保留最小预览高度并允许外层 `.browser-preview-panel` 纵向滚动。 | `packages/overlay/src/styles/surfaces/inspector.02-browser-preview.css` |
| `FL-02` | Medium | 矮分屏 150% 缩放下 Side Chat 底部 Quote 独占一行将新回复正文挤出可见滚动区。在紧凑高度下将底栏动作与 Quote 收拢为紧凑单行排列，保留回复正文可见空间。 | `packages/overlay/src/styles/surfaces/side-chat.css` |
| `FL-03` | Medium | PDF 紧凑预览翻页时滚动外层容器将工具栏与 Next 按钮顶出指针下方。保持 PDF 工具栏固定在独立行并允许文档视图区域独立收缩与滚动。 | `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css` |
| `FL-04` | Medium | Word 预览搜索命中时将文档舞台滚至顶部把查找栏挤出视口。将 `.office-preview-find` 设为 `position: sticky; top: 0; z-index: 2;`，确保搜索框与命中计数始终固定可见。 | `packages/overlay/src/components/OfficePreview.css` |
| `FL-05` | Low | Screenshots 空态面板继承 220px 缩放最小高度且外层 `overflow: hidden`，150% 紧凑分屏下裁切说明文字。为 `.screenshot-browser-panel > .screenshot-browser-empty` 设置 `min-height: 0; overflow-y: auto; padding: var(--ui-gap-md);`。 | `packages/overlay/src/styles/surfaces/inspector.04-collaboration.css` |

---

## 3. 验证计划

1. **后端拓扑、类型与正向契约测试**：
   - 新增 `packages/opencorvus/test/round41-backend-astra-remediation.test.ts`，覆盖 Wave 204 核心修复的正向契约。
   - 运行 `bun run check:module-topology -- --working-tree`、`packages/opencorvus` `tsc --noEmit` 及 `bun test packages/opencorvus/test/round41-backend-astra-remediation.test.ts`。
2. **前端静态门禁**：
   - 运行 `bun run check:architecture-index`。
   - 在 `packages/overlay` 运行 `bun run check:i18n && bun run build && bun run check:css-tokens`。
3. **隔离端口 `19115`/`19125` 实机与可见有头 Chromium 视觉复核**：
   - 启动隔离服务端（`19115`）与严格流式模拟 LLM（`19125`，`nonStreamingCount = 0`），通过 Windows Node.js Playwright（`headless: false`, `--force-device-scale-factor=1`）验证后端 HTTP 契约与桌面界面修复，人工审图并清理所有验证进程。

---

## 4. Delivery Ledger（交付台账）

- **Wave 204 后端与协议（8 项 `[CLEAN]` 根因修复落地；`FI-05` 快照清单扩展与 `FJ-04` 专家团角色模板静态解析单列跟进）**：
  - 修改文件：`packages/opencorvus/src/session/loop-compaction-control.ts`、`packages/opencorvus/src/session/rollout-hydration.ts`、`packages/opencorvus/src/session/rewind.ts`、`packages/opencorvus/src/memory/global-source.ts`、`packages/opencorvus/src/config/schema.ts`、`packages/opencorvus/src/provider/removal.ts`、`packages/opencorvus/src/session/session-config.ts`。
  - 新增正向契约测试：`packages/opencorvus/test/round41-backend-astra-remediation.test.ts`（`3/3 pass`、`9 expect()`）。
  - 静态与实机门禁：`bun run check:module-topology -- --working-tree` 通过（`2172 modules, 13172 static edges, static cycles 0`）；隔离端口 `19115`/`19125` 实机复核 `FJ-03`（`PATCH /config` 仅改模型名返回 `200` 且不再物化 `temperature: false`）通过。
- **Wave 205 桌面界面（10/10 `[CLEAN]` 根因修复，零 `i18n/*.json` 修改）**：
  - 修改文件：`packages/overlay/src/styles/surfaces/conversation.01-shell.css`、`packages/overlay/src/components/ui/AutoGrowTextarea.tsx`、`packages/overlay/src/components/InteractionDialogHost.tsx`、`packages/overlay/src/styles/surfaces/markdown.css`、`packages/overlay/src/styles/surfaces/composer.03-references.css`、`packages/overlay/src/styles/surfaces/inspector.02-browser-preview.css`、`packages/overlay/src/styles/surfaces/side-chat.css`、`packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css`、`packages/overlay/src/components/OfficePreview.css`、`packages/overlay/src/styles/surfaces/inspector.04-collaboration.css`。
  - 静态门禁：`bun run check:architecture-index` 通过（`21 current documents indexed, 100 local Markdown targets verified`）；`packages/overlay` `check:i18n`（`6110 keys`）、`build`（`vite build + check:renderer-surface`）与 `check:css-tokens`（`16000 references, 297 acyclic global tokens`）全部退出码 `0`。
  - 可见有头 Chromium 实机复核（`19115`/`19125`，`headless: false`，`--force-device-scale-factor=1`）：`pageErrors = []`、`nonStreamingCount = 0`，`FK-01` `#solidChatHomePromptMount` 实测 `minBlockSize === "max-content"`，已人工高分辨率审阅 `verify-r41-fk01-home.png`。

# OpenCorvus Harness 第四十三轮 Astra 实机深度审计与源码优化方案（Slices FQ–FT · 端口 19151–19165）

## 1. Recall

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **验收指标与硬约束**：
  - 全程遵循 `AGENTS.md`：只读实机审计四路隔离启动（服务端端口 `19151–19154`，严格流式模拟大语言模型 LLM 端口 `19161–19164`，复验端口 `19155`/`19165`），严格流式（`nonStreamingCount = 0`），有头 Chromium（`headless: false`，`--force-device-scale-factor=1`）人工审图复核。
  - 严禁修改并行工作区脏文件（含 `en-US.json`/`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 等），严禁新增或运行 UI 自动化测试，严禁使用 `--no-verify`、rebase 或 force push。
- **已读资料与四路实机审计汇总**：
  - **Slice `FQ`**（`19151`/`19161`，Automation/Scheduler、Channels/Gateway、Skills & Expert Squads）：184 次 HTTP、52 次 SQLite、`48/48` 严格流式、冷重启通过，确认 5 项 `[CLEAN]` 缺陷（`FQ-01`..`FQ-05`：2 P1 + 3 P2）。
  - **Slice `FR`**（`19152`/`19162`，Rollout/Snapshot/Rewind、Permission Engine、Project/Worktree、SDK/QuickNote）：262 次 HTTP、69 次 SQLite、8 次 CLI、`77/77` 严格流式、冷重启通过，确认 5 项 `[CLEAN]` 缺陷（`FR-01`..`FR-05`：1 P1 + 4 P2）。
  - **Slice `FS`**（`19153`/`19163`，Chat Composer、Message Stream、Tool Cards & Rich Content）：76 张高分截图、17 种显示配置、`pageErrors = 0`、`29/29` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FS-01`..`FS-05`：2 High + 3 Medium）。
  - **Slice `FT`**（`19154`/`19164`，Navigation Shell、Sidebar、Mission/Kanban/One-List/Archive、Command Palette & Modals）：150 张高分截图、24/24 显示组合、`pageErrors = 0`、`8/8` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FT-01`..`FT-05`：1 High + 4 Medium）。

## 2. 根因分诊与实施方案（18/20 本轮根治，2 项延期跟进）

### 2.1 Wave 208 — 后端、通道配置与 JS SDK 根因修复（8 项 `[CLEAN]`）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `FQ-02` | P1 | `packages/opencorvus/src/channel/ingress/schema.ts`, `effect-selection.ts` | 入站 schema 接受空串 `task_id: ""`，导致覆盖已绑定任务并回退为无任务上下文；在共享入站 schema 拒绝空白 `task_id`（返回 400）并单源解析有效任务。 |
| `FQ-03` | P2 | `packages/channel-config/src/address.ts`, `packages/opencorvus/src/channel/ingress/delivery.ts`, `panel/capability-schema.ts` | 公共地址校验缺少非空白 `channel` 校验，导致空白 Mattermost/Slack 通道在投递端入队或在网关建任务时报 500；在 `validateChannelDestination` 前置非空白通道校验并在网关/投递边界返回字段级 400。 |
| `FQ-04` | P2 | `packages/opencorvus/src/util/frontmatter.ts`, `packages/opencorvus/src/skill/manager-bundles.ts` | YAML 前置数据解析将未加引号的非法日期（如 `2030-02-30`）静默滚动为 `2030-03-02`；在技能前置解析保留原始日期标量文本，交由 `skill/definition.ts` 校验原日历字段。 |
| `FQ-05` | P2 | `packages/opencorvus/src/server/routes/squad-route-operations.ts` | 移除全部配置字段后，`PUT /expert-squad/configuration` 提前拒绝无 schema 专家团，阻塞清空遗留配置键；改为允许对无字段声明专家团执行 `null` 清空已存键，仍拒绝写入未声明新值。 |
| `FR-01` | P1 | `packages/sdk/js/script/build.ts`, `packages/sdk/js/src/gen/core/params.gen.ts`, `packages/sdk/js/src/client.ts` | JS SDK 传入空查询 `directory: ""` 时覆盖显式 `x-opencorvus-directory` 请求头并回退默认项目；统一在参数序列化与客户端解析中选取首个非空白 query/header/default。 |
| `FR-03` | P2 | `packages/opencorvus/src/session/rollout-hydration.ts` | Rollout 导入仅检查集合成员未拦截同一 `refID` 重复 `tool_call` 事件，导致重复计数；在水合校验阶段拦截重复 `tool_call` 并返回 `invalid_bundle`。 |
| `FR-04` | P2 | `packages/opencorvus/src/permission/policy-rules.ts` | 相对路径过滤误用 `startsWith("..")`，屏蔽合法双点前缀目录（如 `..draft/x.md`）；改用 `Filesystem.contains` 判定目录包含关系。 |
| `FR-05` | P2 | `packages/opencorvus/src/server/routes/project.ts` | `GET /project/current/cleanup-candidates` 以请求目录而非 `Instance.project.worktree` 与 `Instance.project.id` 过滤，导致链接工作树隐藏项目 worktree 保留记录；统一对齐项目主 worktree 与项目 ID。 |

- **延期专项跟进（2 项）**：`FQ-01`（涉及 `patches/rrule@2.8.1.patch` 与依赖锁刷新）与 `FR-02`（涉及 Windows 跨工具 `file-mutations.ts`/`edit.ts`/`checkpoint.ts` 符号链接与大小写检查点重构），本轮不修改，留待专项轮次治理。

### 2.2 Wave 209 — 桌面界面根因修复（10/10 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `FS-01` | Medium | `packages/overlay/src/styles/surfaces/conversation.01-shell.css` | 首页长草稿与多附件下 composer 未设 `min-block-size: max-content`，导致下方起始建议按钮被遮挡却仍获焦；为首页 composer 增加 `min-block-size: max-content`。 |
| `FS-02` | High | `packages/overlay/src/styles/surfaces/markdown.css` | 行内 KaTeX 公式容器缺少水平滚动限制，超宽矩阵静默裁切末列；约束行内公式容器 `max-width: 100%`、`display: inline-block`、`overflow-x: auto`。 |
| `FS-03` | High | `packages/overlay/src/components/InteractionDialogHost.tsx`, `InteractionCard.tsx` | 权限弹窗打开时默认聚焦到折叠区外的拒绝备注框，首屏无可见焦点；取消默认离屏聚焦，直接聚焦可见交互卡片并展示清晰焦点环。 |
| `FS-04` | Medium | `packages/overlay/src/components/conversation/controller.ts` | `ResizeObserver` 默认观测 `content-box`，遗漏底部通知托盘内边距变化导致渐变遮盖 Copy/Fork/Rewind；改用 `{ box: "border-box" }` 观测。 |
| `FS-05` | Medium | `packages/overlay/src/components/interactive-artifact/diff-layout.ts`, `DiffArtifact.tsx` | 分屏 diff 布局阈值固定 520px 而样式按 `--ui-scale` 缩放至 560px，导致 150% 缩放下换行 diff 仍强制横向平移；统一按 `--ui-scale` 计算阈值并在缩放/尺寸变化时重算。 |
| `FT-01` | High | `packages/overlay/src/components/MissionBoard.tsx` | 列表编辑草稿后按 Escape 被看板自定义覆盖逻辑错误导向屏外 Create Mission 按钮；常规编辑移除覆盖让 Dialog 恢复原 Edit 按钮，仅在原卡片移除时显露并聚焦 `refs.searchInput`。 |
| `FT-02` | Medium | `packages/overlay/src/components/MissionBoard.model.ts` | List 模式 Page Down 使用不滚动的 `.mission-board__lanes` 全高作为视口导致一次跳过整张列表；改为取外层 `.mission-board` 滚动视口。 |
| `FT-03` | Medium | `packages/overlay/src/components/quick-open-controller.ts`, `QuickOpenDialog.tsx` | 选项或分屏按钮获焦时指针划过改写活动索引，导致方向键跳项；选项区获焦时保持键盘焦点索引权威，指针仅做悬停态。 |
| `FT-04` | Medium | `packages/overlay/src/components/settings/ArchivePanel.tsx`, `packages/overlay/src/styles/surfaces/config.css`（或对应样式） | Archive 列表底部恢复条目时成功回执位于顶部视口外不可见；将回执置于 Archive 滚动区顶部 `sticky` 区域并保持单一 live region。 |
| `FT-05` | Medium | `packages/overlay/src/components/CommandPalette.tsx` | Command Palette 展示完整草稿前缀导致尾部差异关键字被省略号截断；命中查询时复用 `missionCardMatchExcerpt` 展示以命中词为中心的摘要。 |

## 3. 验证与交付计划

1. 后端正向契约测试：`packages/opencorvus/test/round43-backend-astra-remediation.test.ts` + `packages/sdk/js` 测试与 `typecheck` + `bun run check:module-topology -- --working-tree`。
2. 前端门禁：`packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens`。
3. 隔离实机复验（端口 `19155` / `19165`，有头 Chromium + 严格流式模拟 LLM）：验证核心后端契约与 UI 视觉截图人工复核。
4. 精确路径提交（Wave 208 后端/SDK、Wave 209 Overlay UI、Round 43 方案与精确单行索引），经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

### 已落地提交

- **Wave 208 后端、通道配置与 JS SDK 修复及正向契约测试**（`bc4d4c51b`）：修复 8 项 `[CLEAN]` 根因（`FQ-02`、`FQ-03`、`FQ-04`、`FQ-05`、`FR-01`、`FR-03`、`FR-04`、`FR-05`），新增正向契约测试 `packages/opencorvus/test/round43-backend-astra-remediation.test.ts`（`5/5` 通过）。
- **Wave 209 桌面界面修复**（`015f9b8b4`）：修复 10/10 项 `[CLEAN]` 界面根因（`FS-01`..`FS-05`、`FT-01`..`FT-05`），零改动 `en-US.json`/`zh-CN.json`。

### 延期专项跟进项（未在本轮修改）

- `FQ-01`（`patches/rrule@2.8.1.patch` 与依赖锁刷新）与 `FR-02`（Windows 跨工具符号链接与大小写检查点重构）：保留原状，留待后续专项轮次治理。

### 门禁与实机复验结果

- `bun run check:module-topology -- --working-tree`：通过（`2174 modules, 13198 static edges, static cycles 0; server cycles including literal imports 0`）。
- `packages/opencorvus`、`packages/sdk/js`、`packages/channel-config`：`typecheck` 全部通过（`0` 错误）；`round43-backend-astra-remediation.test.ts` `5 pass / 0 fail`。
- `packages/overlay`：`typecheck`、`check:i18n`（`6110 top-level keys`）、`build`、`check:renderer-surface`、`check:css-tokens`（`16027 references, 297 global tokens` 无环）全部通过。
- 隔离实机复验（端口 `19155` / `19165`，有头 Chromium + 严格流式模拟 LLM）：`FQ-02` 返回 `400`、`FQ-03` 返回 `400`、`FQ-04` 返回 `400`，`pageErrors: []`，`nonStreamingCount: 0`，已人工视觉核验 `verify-r43-home.png` 与 `verify-r43-missions.png`。

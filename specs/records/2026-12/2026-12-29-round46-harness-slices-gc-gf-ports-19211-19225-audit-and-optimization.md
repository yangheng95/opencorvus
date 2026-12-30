# OpenCorvus Harness 第四十六轮 Astra 实机深度审计与源码优化方案（Slices GC–GF · 端口 19211–19225）

## 1. Recall

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **验收指标与硬约束**：
  - 全程遵循 `AGENTS.md`：四路隔离只读实机审计（服务端端口 `19211–19214`，严格流式模拟大语言模型 LLM 端口 `19221–19224`，复验端口 `19215`/`19225`），严格流式（`nonStreamingCount = 0`），有头 Chromium（`headless: false`，`--force-device-scale-factor=1`）人工审图复核。
  - 严禁修改并行工作区脏文件（含 `en-US.json`/`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 等），严禁新增或运行 UI 自动化测试，严禁使用 `--no-verify`、rebase 或 force push。
- **四路实机审计汇总**：
  - **Slice `GC`**（`19211`/`19221`，Interactive Artifacts、Artifact Space、Attachments & Export）：313 次 HTTP、44 次 SQLite、`54/54` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GC-01`..`GC-05`：5 P2）。
  - **Slice `GD`**（`19212`/`19222`，Config Layering、CLI Contracts、Multi-Project Lifecycle & Startup Recovery）：140 次 HTTP、43 次 CLI、24 次 SQLite、`12/12` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GD-01`..`GD-05`：5 P2）。
  - **Slice `GE`**（`19213`/`19223`，Workspace Editors、File Explorer、Tabs、Preview & Find/Replace）：24 种显示配置、140 张高分截图、`pageErrors = 0`、`7/7` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GE-01`..`GE-05`：2 High + 3 Medium）。
  - **Slice `GF`**（`19214`/`19224`，Cross-Surface End-to-End Flows & State Synchronization）：24 种显示配置、159 张高分截图、`pageErrors = 0`、`44/44` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GF-01`..`GF-05`：1 High + 3 Medium + 1 Low）。

## 2. 根因分诊与实施方案（14/20 本轮根治，6 项延期跟进）

### 2.1 Wave 214 — 后端根因修复（7 项 `[CLEAN]`）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `GC-03` | P2 | `packages/opencorvus/src/artifact-space/session-projection.ts` | 根会话墓碑化后存活 Side Chat 产物更新直接写表未同步 FTS 索引，导致搜索新标题无结果而旧标题命中；同事务同步刷新 FTS 索引。 |
| `GC-05` | P2 | `packages/opencorvus/src/artifact-space/query.ts` | 查询归一化为 NFC 后与未归一化列执行字面匹配，导致含分解重音符号（如 `Cafe\u0301-Freight.txt`）的标题搜不到；字面匹配改为对比已 NFC 归一化的 `search_text` / 统一归一化两端。 |
| `GD-01` | P2 | `packages/opencorvus/src/config/parse.ts` | JSONC 仅剩单个带尾随逗号的键时，删除会生成畸形 `{\n  ,\n}\n` 触发 409 `ConfigJsonError`；删除路径复用精准属性与分隔符移除逻辑。 |
| `GD-02` | P2 | `packages/opencorvus/src/server/routes/session/lifecycle.ts` | `POST /session` 创建时未校验 `metadata.configOverlay.prompt_profile.active`，导致保存不存在的 profile 后阻塞后续编辑；创建前复用 `PromptProfileResolver.assertKnownProfileID` 校验。 |
| `GD-03` | P2 | `packages/opencorvus/src/cli/config-path.ts`, `packages/opencorvus/src/cli/cmd/config.ts` | Windows CLI `config unset local_environment.variables.GD_COLOR` 按大小写敏感精确匹配误判不存在而静默返回成功；对 `local_environment.variables` 键通过 `envVarIdentity` 匹配解析。 |
| `GD-04` | P2 | `packages/opencorvus/src/session/session-relocation.ts` | 匿名项目晋升后 `metadata.__opencorvusCreateIntent.directory` 残留旧匿名目录，导致幂等重试报 409；重定位时同步更新创建意图中的目录。 |
| `GD-05` | P2 | `packages/opencorvus/src/session/session-mutations.ts` | 重复归档并修改标题时 `time_updated` 回退至旧 `time_archived`，导致增量列表漏读；改用 `Math.max(now, existing.time_updated + 1, effectiveTimeArchived ?? 0)` 保持单调递增。 |

- **延期专项跟进（3 项）**：`GC-01`（Windows Git 索引与磁盘大小写 ZIP 成员归一化）、`GC-02`（Sharp 0.35.6 BMP 解码器，同 `FV-04`）与 `GC-04`（会话墓碑化同事务清理派生画廊条目与置顶）。

### 2.2 Wave 215 — 桌面界面根因修复（7 项 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `GE-02` | Medium | `packages/overlay/src/components/WorkspaceTablePreview.tsx` | 滚动 CSV 表格后 Shift+Tab 聚焦删除按钮或取消删除确认返回时被吸顶表头遮挡；在删除按钮获焦与取消返回时调用 `revealCell` 避开吸顶表头。 |
| `GE-03` | Medium | `packages/overlay/src/components/OfficePreview.controller.ts` | Excel 工作簿缩放后保留搜索计数却未重新定位当前命中单元格，导致高亮滚出视口；保留命中工作表与单元格引用，缩放排版稳定后调用 `scrollToCell(ref, { align: "nearest" })`。 |
| `GF-01` | High | `packages/overlay/src/app/artifact-space-actions.ts` | Space 中打开由任务 `orchestrator` 子会话发布的产物来源时误跳转至空 `All agents (0)` 面板；识别主任务/编排器会话留在主对话视图，仅真实成员子智能体跳转 Agents 面板。 |
| `GF-02` | Medium | `packages/overlay/src/components/MissionBoard.model.ts` | Board 视图过滤匹配后从 100% 缩放至 150% 未重新滚动显露被水平裁切的匹配泳道；监听泳道容器尺寸变化并在匹配卡片被裁切时重新触发显露。 |
| `GF-03` | Medium | `packages/overlay/src/components/ArtifactSpace.gallery.ts` | 在检视器中取消置顶已选卡片后，卡片重排滚出画廊视口而画廊仍停在顶部；取消置顶重排后对存活选中卡片调用 `scrollIntoView({ block: "nearest" })` 并保留检视器按钮焦点。 |
| `GF-04` | Medium | `packages/overlay/src/components/MissionBoard.tsx` | 过滤状态下保存草稿使原卡片离开结果后焦点掉落 `BODY`；提供看板级 `returnFocusTarget`：优先按 Mission ID 聚焦仍可见的 Edit 按钮（保持 `FT-01`），仅在卡片已离场时回焦 `refs.searchInput`。 |
| `GF-05` | Low | `packages/overlay/src/app/artifact-space-actions.ts` | 检视器全宽展开时切出再重进 Space，聚焦被隐藏的 `#artifactSpaceTitle` 导致焦点滞留导航栏；展开态改为聚焦可见的 `[data-ui="space-inspector-expand"]` 还原按钮。 |

- **延期专项跟进（3 项）**：`GE-01`（Explorer 分屏可滚动选择与反馈区重构）、`GE-04`（PDF Fit page 外滚揭示跨文件重构）与 `GE-05`（CodeEditor 替换反馈限高与重排显露）。

## 3. 验证与交付计划

1. 后端正向契约测试：`packages/opencorvus/test/round46-backend-astra-remediation.test.ts` + `bun run check:module-topology -- --working-tree` + `packages/opencorvus` `typecheck`。
2. 前端门禁：`packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens`。
3. 隔离实机复验（端口 `19215` / `19225`，有头 Chromium + 严格流式模拟 LLM）：验证核心后端契约与 UI 视觉截图人工复核。
4. 精确路径提交（Wave 214 后端、Wave 215 Overlay UI、Round 46 方案与精确单行索引），经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

### 已落地提交

- **Wave 214 后端根因修复与正向契约测试**（`0f7e4b01f`）：修复 7 项 `[CLEAN]` 后端根因（`GC-03`、`GC-05`、`GD-01`、`GD-02`、`GD-03`、`GD-04`、`GD-05`），新增正向契约测试 `packages/opencorvus/test/round46-backend-astra-remediation.test.ts`（`2/2` 通过）。
- **Wave 215 桌面界面根因修复**（`d3c8fdb7f`）：修复 7 项 `[CLEAN]` 界面根因（`GE-02`、`GE-03`、`GF-01`、`GF-02`、`GF-03`、`GF-04`、`GF-05`），零改动 `en-US.json`/`zh-CN.json`。

### 延期专项跟进项（未在本轮修改）

- `GC-01`（Windows Git 索引与磁盘大小写 ZIP 成员归一化）、`GC-02`（Sharp 0.35.6 BMP 解码器，同 `FV-04`）、`GC-04`（会话墓碑化同事务清理派生画廊条目与置顶）、`GE-01`（Explorer 分屏可滚动选择与反馈区重构）、`GE-04`（PDF Fit page 外滚揭示跨文件重构）、`GE-05`（CodeEditor 替换反馈限高与重排显露）：保留原状，留待后续专项轮次治理。

### 门禁与实机复验结果

- `bun run check:module-topology -- --working-tree`：通过（`2175 modules, 13204 static edges, static cycles 0; server cycles including literal imports 0`）。
- `packages/opencorvus`：`typecheck` 通过（`0` 错误）；`round46-backend-astra-remediation.test.ts` `2 pass / 0 fail`。
- `packages/overlay`：`typecheck`、`check:i18n`（`6110 top-level keys`）、`build`、`check:renderer-surface`、`check:css-tokens`（`16045 references, 300 global tokens` 无环）全部通过。
- 隔离实机复验（端口 `19215` / `19225`，有头 Chromium + 严格流式模拟 LLM）：`GD-02` 未知 `prompt_profile.active` 创建返回 `400`、`GD-05` 重复归档并改标题单调推进 `time_updated`（`1798593917317 > 1798593917303`），`pageErrors: []`，`nonStreamingCount: 0`，已人工视觉核验 `verify-r46-space.png`。

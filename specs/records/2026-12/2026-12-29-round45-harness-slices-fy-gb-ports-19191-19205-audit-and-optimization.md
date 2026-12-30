# OpenCorvus Harness 第四十五轮 Astra 实机深度审计与源码优化方案（Slices FY–GB · 端口 19191–19205）

## 1. Recall

- **用户原始要求**：继续指挥 Astra 实机测试 OpenCorvus Harness 中的破碎感、矛盾感和任何历史债，并根据调查直接对源码进行优化。
- **验收指标与硬约束**：
  - 全程遵循 `AGENTS.md`：四路隔离只读实机审计（服务端端口 `19191–19194`，严格流式模拟大语言模型 LLM 端口 `19201–19204`，复验端口 `19195`/`19205`），严格流式（`nonStreamingCount = 0`），有头 Chromium（`headless: false`，`--force-device-scale-factor=1`）人工审图复核。
  - 严禁修改并行工作区脏文件（含 `en-US.json`/`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 等），严禁新增或运行 UI 自动化测试，严禁使用 `--no-verify`、rebase 或 force push。
- **四路实机审计汇总**：
  - **Slice `FY`**（`19191`/`19201`，SSE 流重放、Session Compaction 与错误契约）：176 次 HTTP、106 次 SQLite、`159/159` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`FY-01`..`FY-05`：2 P1 + 3 P2）。
  - **Slice `FZ`**（`19192`/`19202`，Agents/Profiles、Policy Hooks/Plugins、Work Ledger/Pagination、Continuous Goal）：201 次 HTTP、54 次 SQLite、`68/68` 严格流式、2 次冷重启，确认 5 项 `[CLEAN]` 缺陷（`FZ-01`..`FZ-05`：2 P1 + 3 P2）。
  - **Slice `GA`**（`19193`/`19203`，Settings Panels — Providers/MCP/Channel/Scheduled/Squads/Skills/Release Notes）：100 张高分截图、`pageErrors = 0`、`2/2` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GA-01`..`GA-05`：1 High + 4 Medium）。
  - **Slice `GB`**（`19194`/`19204`，Goal Control Panel、Subagent Inspector、Task Detail、Session Sidebar & Project Dialogs）：121 张高分截图、`pageErrors = 0`、`41/41` 严格流式，确认 5 项 `[CLEAN]` 缺陷（`GB-01`..`GB-05`：4 Medium + 1 Low）。

## 2. 根因分诊与实施方案（15/20 本轮根治，5 项延期跟进）

### 2.1 Wave 212 — 后端根因修复（7 项 `[CLEAN]`）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `FY-03` | P1 | `packages/opencorvus/src/session/compaction-transcript.ts` | 压缩转录器未排除被拒绝的压缩草稿（`summary=0` 助手消息），导致下一次压缩收到污染文本；复用 `compaction-handoff.ts` 的草稿过滤逻辑排除被拒压缩草稿。 |
| `FY-04` | P2 | `packages/opencorvus/src/session/context-diagnostics.ts` | 上下文预算诊断选取 `summary !== true` 末条助手消息，误纳入被拒压缩辅助助手导致 `contextLimitTokens` 突变；改用 `isOrdinaryAssistantInfo`。 |
| `FY-05` | P2 | `packages/opencorvus/src/session/loop-compaction-control.ts` | 压缩控制错误序列化/反序列化遗漏 `ContextOverflowError`，重放时退化为 `UnknownError`；补齐 `ContextOverflowError` 持久化与还原。 |
| `FZ-01` | P1 | `packages/opencorvus/src/session/session-mutations.ts` | 恢复后再次归档接受调用方旧时间戳，使过期删除确认（`expectedArchivedAt`）误删恢复后的新消息；归档转换时由服务端铸造严格递增时间戳（高于原 `time_updated` 与 `time_archived`）。 |
| `FZ-02` | P1 | `packages/opencorvus/src/continuous-goal/controller.ts` | 策略钩子拒绝（`DeclarativeHookBlockedError`, `causeClass === "policy"`）被抛入仅记日志的 `catch`，导致目标跨重启无限重试并在移除钩子后未经恢复自动运行；改为接入 `recordGoalBlock` 持久化阻塞态。 |
| `FZ-04` | P2 | `packages/opencorvus/src/session/tool-failure-cause.ts` | 工具失败归一化直接读取 `DeclarativeHookBlockedError.message` 丢失 `causeClass`（`policy` vs `command`）并暴露原始 stderr；改用 `error.toObject()` 公共投影。 |
| `FZ-05` | P2 | `packages/opencorvus/src/work-ledger/candidate-query.ts` | 序号搜索对查询与标题分别 `.toLowerCase()`，希腊语词尾西格玛导致 `1. ΟΣ` 漏匹配 `ΟΣΚ`；改用共享 `unicodeCaseInsensitiveIncludes`。 |

- **延期专项跟进（3 项）**：`FY-01`、`FY-02`（跨 `loop.ts`/`turn-admission.ts`/`messages.ts` 并发压缩控制权与归属重构）与 `FZ-03`（会话覆盖与项目角色共享模型解析器重构）。

### 2.2 Wave 213 — 桌面界面根因修复（8 项 `[CLEAN]`，零 `i18n/*.json` 修改）

| 编号 | 级别 | 目标洁净文件 | 根因与单源修复方案 |
|---|---|---|---|
| `GA-02` | Medium | `packages/overlay/src/components/settings/skill-market/mcp-add-draft.ts` | Add MCP 脏检查仅检查当前激活类型，切换至 Local 后按 Escape 静默丢弃未保存 Remote Header；脏检查同时纳入非激活类型的已保留草稿。 |
| `GA-04` | Medium | `packages/overlay/src/components/settings/ReleaseNotesPanel.tsx` | 版本说明搜索命中并居中条目后仍聚焦屏外 `h2` 标题；有搜索命中时改为聚焦居中后的命中块（`tabIndex = -1`）。 |
| `GA-05` | Medium | `packages/overlay/src/styles/surfaces/settings.04-extensions-channels.css` | 技能库单条结果外焦点环被父容器裁剪；为已安装技能摘要添加内嵌焦点环（`inset` `box-shadow`）与匹配圆角。 |
| `GB-01` | Medium | `packages/overlay/src/components/ContinuousGoalControl.tsx` | 滚动 Goal 设置到底部后切换至 About goals 沿用旧 `scrollTop` 导致开头说明不可见；进入 About 时重置弹层主体 `scrollTop = 0`。 |
| `GB-02` | Medium | `packages/overlay/src/components/SubagentConversationPanel.tsx` | 窄停靠栏从第 9 个子智能体返回 All agents 时禁止滚动导致焦点落在视口外；聚焦后对目标行调用 `scrollIntoView({ block: "nearest" })`。 |
| `GB-03` | Medium | `packages/overlay/src/services/task.ts` | 重命名当前选中 Task 后未刷新回合产物摘要，Agent delivery 卡片残留旧标题；重命名成功后对当前选中任务调用 `refreshConversationTurnArtifacts()`。 |
| `GB-04` | Medium | `packages/overlay/src/components/work-ledger/controller.ts` | 项目重命名触发列表重排时仅保护工作行控件未保护项目按钮，导致焦点掉落 `BODY`；一并按目录标识保护并恢复项目选择器焦点。 |
| `GB-05` | Low | `packages/overlay/src/styles/primitives/dropdown-menu.css` | One list 底部任务菜单在可用高度充足时仍额外扣除标题栏与大间距，裁切 Rename 并隐藏 Archive；工作行菜单直接使用 `--kb-popper-content-available-height` 并以窗口高度封顶。 |

- **延期专项跟进（2 项）**：`GA-01`（定时任务全局/项目双目录异步切换）与 `GA-03`（Provider 编辑器多字段并发校验重构）。

## 3. 验证与交付计划

1. 后端正向契约测试：`packages/opencorvus/test/round45-backend-astra-remediation.test.ts` + `bun run check:module-topology -- --working-tree` + `packages/opencorvus` `typecheck`。
2. 前端门禁：`packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens`。
3. 隔离实机复验（端口 `19195` / `19205`，有头 Chromium + 严格流式模拟 LLM）：验证核心后端契约与 UI 视觉截图人工复核。
4. 精确路径提交（Wave 212 后端、Wave 213 Overlay UI、Round 45 方案与精确单行索引），经完整 `.husky/pre-push` 推送远端。

## 4. 交付台账

### 已落地提交

- **Wave 212 后端根因修复与正向契约测试**（`9eba9b67d`）：修复 7 项 `[CLEAN]` 后端根因（`FY-03`、`FY-04`、`FY-05`、`FZ-01`、`FZ-02`、`FZ-04`、`FZ-05`），新增正向契约测试 `packages/opencorvus/test/round45-backend-astra-remediation.test.ts`（`3/3` 通过）。
- **Wave 213 桌面界面根因修复**（`bca08b84c`）：修复 8 项 `[CLEAN]` 界面根因（`GA-02`、`GA-04`、`GA-05`、`GB-01`、`GB-02`、`GB-03`、`GB-04`、`GB-05`），零改动 `en-US.json`/`zh-CN.json`。

### 延期专项跟进项（未在本轮修改）

- `FY-01`、`FY-02`（并发压缩控制权与归属跨文件重构）、`FZ-03`（会话覆盖与项目角色共享模型解析器）、`GA-01`（定时任务全局/项目双目录异步切换）、`GA-03`（Provider 编辑器多字段并发校验重构）：保留原状，留待后续专项轮次治理。

### 门禁与实机复验结果

- `bun run check:module-topology -- --working-tree`：通过（`2175 modules, 13201 static edges, static cycles 0; server cycles including literal imports 0`）。
- `packages/opencorvus`：`typecheck` 通过（`0` 错误）；`round45-backend-astra-remediation.test.ts` `3 pass / 0 fail`。
- `packages/overlay`：`typecheck`、`check:i18n`（`6110 top-level keys`）、`build`、`check:renderer-surface`、`check:css-tokens`（`16045 references, 300 global tokens` 无环）全部通过。
- 隔离实机复验（端口 `19195` / `19205`，有头 Chromium + 严格流式模拟 LLM）：`FZ-01` 恢复后重归档严格递增时间戳（`1798591417549 > 1798591417529`）且过期删除确认返回 `409`，`pageErrors: []`，`nonStreamingCount: 0`，已人工视觉核验 `verify-r45-skills.png`。

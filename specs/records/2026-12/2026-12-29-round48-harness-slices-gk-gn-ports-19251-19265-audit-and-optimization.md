# 第四十八轮（Slices GK–GN）全栈实机审计与根因优化方案

- **日期**：2026-12-30（归档日期沿用 `2026-12-29` 月度序列命名）
- **基线提交**：`780618496`（`main`）
- **隔离端口段**：服务端 `19251–19255` / 严格流式模拟大语言模型（LLM，Large Language Model）`19261–19265`（`nonStreamingCount = 0`）
- **范围与交付波次**：
  - **Wave 218（后端核心，9/10 `[CLEAN]`）**：`GK-01..GK-05` + `GL-01..GL-03` + `GL-05`（覆盖 Anthropic 思考预算叠加上限扣除、部分限额覆写跨字段 `output <= context` 校验、会话模型切换仅清理不兼容变体路径、会话角色变体按有效分层模型校验、Provider 连通性测试协议提示防绕过凭据缺失、持续目标 `length`/`content-filter` 终态收敛、持续目标 UTF-16 代理对安全截断、显式夏令时 `RDATE` 展开前免误拒、Channel 确认与入站同 `provider_id` 多根冲突检测）；`GL-04` 因涉及 SQLite 持久化表状态枚举与版本化自动迁移（v44→v45）显式顺延至独立迁移波次。
  - **Wave 219（Overlay 界面，10/10 `[CLEAN]`，零 `i18n/*.json` 改动）**：`GM-01..GM-05` + `GN-01..GN-05`（覆盖输入框最大高度钳制防发送按钮跌出窗口、附件条带垂直吸附滚动与细滚动条、流式更新保活表格/代码块滚动位与焦点、文件读取代码块复制去行号、空 `@` 菜单放行 `Tab`/`Enter`、Mission 草稿取消警告回焦前滚显隐藏复选框、定时任务日历网格尺寸变化后重显选中日期、未启动 Mission 草稿目标面板复用草稿提示而非关闭提示、150% 缩放持续目标下保留步骤统计按钮图标与可达性、子智能体选中卡片高对比度焦点外框）。

---

## 1. Recall（需求、硬约束与已读资料）

### 1.1 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束与验收指标
1. 严格遵守 `AGENTS.md`：只修复真实根因与单一事实来源；所有 LLM 交互保持 100% 流式（`nonStreamingCount = 0`）；严禁新增/运行 UI 自动化测试。
2. 工作区安全：保留所有并行基线脏文件（特别是 `en-US.json`、`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 及并行构建脚本），精确路径提交；`specs/README.md` 与 `specs/records/2026-12/README.md` 仅暂存本轮精确 1 行索引新增；推送前 `git fetch origin main && git merge origin/main --no-edit`，严禁 `--no-verify`。
3. 验收门禁：后端通过 `packages/opencorvus/test/round48-backend-astra-remediation.test.ts`、`check:module-topology -- --working-tree`、`typecheck`；界面通过 `packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens` 及隔离端口 `19255`/`19265` 有头 Chromium 实机目视复核。

### 1.3 四路隔离 Astra 只读实机审计摘要
| 切片 | 端口（服务/Mock） | 实机证据规模 | `[CLEAN]` 发现数 | 报告文件 |
| --- | --- | --- | --- | --- |
| `GK`（Provider/Model/Config） | `19251` / `19261` | 126 HTTP、35 SQLite、61 流式（0 非流式） | 5（3 P1 / 2 P2） | `scratch/r48/slice-gk/GK-audit.md` |
| `GL`（Goals/Automations/SSE） | `19252` / `19262` | 270 HTTP、81 SQLite、52 流式（0 非流式） | 5（2 P1 / 3 P2） | `scratch/r48/slice-gl/GL-audit.md` |
| `GM`（Chat Composer/Thread UI） | `19253` / `19263` | 104 PNG、0 pageErrors、23 流式（0 非流式） | 5（2 High / 3 Medium） | `scratch/r48/slice-gm/GM-audit.md` |
| `GN`（Mission/Goals/Auto UI） | `19254` / `19264` | 115 PNG、0 pageErrors、21 流式（0 非流式） | 5（1 High / 4 Medium） | `scratch/r48/slice-gn/GN-audit.md` |

---

## 2. Wave 218：后端根因修复清单（9/10 `[CLEAN]`）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GK-01` | P1 | Anthropic `@ai-sdk/anthropic` 将 `thinking.budget_tokens` 叠加到 `max_tokens`，导致输出上限 2,048 时实际发出 4,095 | `packages/opencorvus/src/provider/transform-options.ts` | 在 `sdkOutputBudget` 中对 `@ai-sdk/anthropic` / `anthropic-messages` 同样扣除已钳制的手动思考预算，保证序列化总 `max_tokens` 不越界 |
| `GK-02` | P1 | 部分限额覆写 `{"limit":{"output":80000}}` 绕过 `output <= context` 跨字段校验 | `packages/opencorvus/src/config/model-reference-validation.ts` | 校验模型限额时合并已解析目录默认 `context`/`output`（含别名），对合并后的完整限额执行 `output <= context` 校验并返回统一 400 |
| `GK-03` | P1 | 会话切换根模型时用单一布尔值抹除兼容的嵌套角色变体，而独立切换角色模型则直接 400 | `packages/opencorvus/src/session/session-config.ts` | 复用按路径集合校验的逻辑，仅清理明确不兼容的变体路径，保留兼容嵌套角色变体并允许独立角色切换自动清理旧不兼容变体 |
| `GK-04` | P2 | 会话配置校验用继承的项目角色模型校验显式角色变体，而运行时优先会话根模型 | `packages/opencorvus/src/server/routes/session/query.ts`、`packages/opencorvus/src/config/model-references.ts` | 在会话配置校验时按 `EffectiveConfig` 分层优先级（会话根模型覆盖项目角色模型）解析目标模型后再校验显式角色变体 |
| `GK-05` | P2 | `POST /provider/:id/test` 传入 `protocol` 提示会将缺失凭据的目录 Provider 提升为已配置，绕过 `credentials_missing` | `packages/opencorvus/src/provider/operations.ts` | 先基于原始投影判定 Provider 可用性与凭据完整性，仅在凭据合法后再将 `protocol` 提示应用到选定传输层 |
| `GL-01` | P1 | `finish_reason: "length"` 或 `content-filter` 导致活跃持续目标跨恢复与重启永久滞留 | `packages/opencorvus/src/continuous-goal/admission.ts` | 在目标规划器中显式分类已结算 `length`（在预算内继续下一轮）与 `content-filter`（显式转 `blocked`），避免无动作滞留 |
| `GL-02` | P1 | 诊断摘要 500 字符与 `requestID` 120 字符的 `.slice` 劈开 UTF-16 代理对，导致 `blocked` 写入校验失败并反复重试 | `packages/opencorvus/src/continuous-goal/admission.ts`、`packages/opencorvus/src/continuous-goal/controller.ts` | 两处截断统一改用 `packages/opencorvus/src/util/utf8.ts` 的 `sliceUtf16` |
| `GL-03` | P2 | 显式夏令时缺失本地时间 `RDATE` 在进入 `rrule` 展开前被严格 `DTSTART` 校验误拒 | `packages/opencorvus/src/scheduler/recurrence.ts` | 保留日历与时区校验，将严格本地时间往返校验限定于 `DTSTART`，允许显式 `RDATE` 交由已打补丁的 `rrule` 解析器处理 |
| `GL-04` | P2 | 永久本地拒绝的镜像投递因行被删除而在重放时重新入队 | 顺延 | 需新增 SQLite v45 版本化自动迁移以保留终态 `rejected_local` 身份行并排除队头阻塞，显式顺延至独立数据库迁移波次 |
| `GL-05` | P2 | 两个已确认线程声称同一 `provider_id` 时入站静默取第一条 | `packages/opencorvus/src/channel/ingress/delivery.ts`、`packages/opencorvus/src/channel/ingress.ts` | 确认与入站共享按作用域查 `provider_id` 解析器；若命中多个不同根线程，返回明确冲突而不静默路由 |

---

## 3. Wave 219：Overlay 界面根因修复清单（10/10 `[CLEAN]`，零 `i18n/*.json` 改动）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GM-01` | Medium | 150% 缩放下最大化输入框高度将 Send 按钮推至视口外 | `packages/overlay/src/components/composer-resizer.ts`、`ChatComposer.controller.tsx` | 将手动缩放上限及无障碍 `aria-valuemax` 钳制在当前容器实测可用高度内，保留内部滚动 |
| `GM-02` | Medium | 附件条带半行滚动可隐藏全部文件名且无滚动条 | `packages/overlay/src/styles/surfaces/composer.01-input.css` | 为受限附件网格启用 `scroll-snap-type: y proximity`、子项 `scroll-snap-align: start` 并恢复细滚动条可见性 |
| `GM-03` | High | 流式刷新替换表格/代码块 DOM 导致 `scrollLeft` 归零且复制按钮焦点掉回 `BODY` | `packages/overlay/src/components/TextPart.tsx`、`MarkdownDocumentImages.tsx` | 在流式刷新前后按索引捕获并恢复匹配表格/代码滚动容器的 `scrollLeft`/`scrollTop` 及位于当前块内的焦点按钮（若用户未移焦） |
| `GM-04` | High | 文件读取工具卡片点击 Copy code 会复制带 `1: ` 行号的文本破坏代码粘贴 | `packages/overlay/src/components/InlineToolPart.model.ts`、`packages/overlay/src/utils/markdown.ts` | 仅对解码后的文件读取片段在渲染/复制边界剥离回执前缀行号作为 `data-md-copy` 载荷，保留原始展示与文件内真实数字前缀 |
| `GM-05` | Medium | 空 `@` 提及菜单吞掉 `Tab` 与 `Enter` 阻断键盘焦点流 | `packages/overlay/src/components/ChatComposer.submission.ts`、`ChatComposer.tsx` | 仅在存在可用候选项时拦截确认；无候选项时 `Tab` 关闭菜单并放行原生焦点移动，`Enter` 关闭空菜单而不发送 |
| `GN-01` | High | Mission 草稿取消警告点「继续编辑」后焦点恢复到视口外隐藏专家团复选框 | `packages/overlay/src/components/mission-create-model.tsx` | 恢复焦点前对目标最近的可见 `.oc-checkbox` 行或控件调用 `scrollIntoView({ block: "nearest", inline: "nearest" })` |
| `GN-02` | Medium | 定时任务日期选择器首次打开布局收缩后隐藏当前选中的月底日期 | `packages/overlay/src/components/settings/ScheduledCalendarField.tsx` | 打开期间用 `ResizeObserver` 监听日历网格尺寸变化并在布局稳定后重显当前聚焦/选中日期单元格（扣除吸顶星期表头） |
| `GN-03` | Medium | 未启动的 Mission 草稿打开 Goal 设置却提示「已关闭需重开」 | `packages/overlay/src/components/App.tsx`、`ContinuousGoalControl.form.tsx` | 复用 `pendingPromptText` 区分未启动草稿与已关闭 Mission，未派发前维持草稿提示而非关闭告警 |
| `GN-04` | Medium | 150% 缩放且有持续目标时步骤统计按钮被 `display: none` 完全移出键盘序 | `packages/overlay/src/styles/surfaces/floating-status-hud.01-dock.css` | 保留步骤统计按钮本体与图标可达性，窄宽下仅折叠文字标签而非隐藏整个按钮 |
| `GN-05` | Medium | 已选中子智能体卡片键盘焦点外框对比度仅 1.31:1 / 1.49:1 | `packages/overlay/src/styles/surfaces/conversation.08-subagent-progress.css` | 为焦点按钮提供 `calc(2px * var(--ui-scale)) solid var(--accent)` 且 `outline-offset: calc(2px * var(--ui-scale))` 的高对比度焦点环 |

---

## 4. 交付账本

- **Wave 218（后端核心 9 项 + 正向契约测试，`GL-04` 显式顺延）**：`831a5afaf`（10 files changed, +210/-32）
- **Wave 219（Overlay 界面 10 项，零 `i18n/*.json` 改动）**：`ae5ab8a60`（11 files changed, +104/-24）
- **文档与索引归档提交**：本提交（`specs/records/2026-12/2026-12-29-round48-harness-slices-gk-gn-ports-19251-19265-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端：`bun test packages/opencorvus/test/round48-backend-astra-remediation.test.ts packages/opencorvus/test/scheduler-recurrence-contract.test.ts`（17 pass / 0 fail / 57 expect）、`bun run check:module-topology -- --working-tree`（2,175 modules, 0 static cycles）、`bun run --cwd packages/opencorvus typecheck`（exit 0）。
  - 界面：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales, 6,125 top-level keys）、`build`、`check:css-tokens`（16,049 refs, 300 global tokens acyclic）全部通过；隔离端口 `19255`/`19265` 有头 Chromium 复验通过（`pageErrors = 0`, `nonStreamingCount = 0`，150% 缩放下输入框最大高度钳制与空 `@` 菜单 `Tab` 放行均已人工目视复核）；全部 10 个隔离端口（`19251–19255` / `19261–19265`）均已释放。

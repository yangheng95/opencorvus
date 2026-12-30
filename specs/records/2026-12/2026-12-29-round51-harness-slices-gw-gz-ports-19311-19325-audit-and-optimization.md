# OpenCorvus Harness 第五十一轮 Astra 实机深度审计（Slices GW–GZ，端口 19311–19325）与源码优化方案

## 1. Recall（任务回溯与约束）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **基线与工作区安全**：
  - 基线提交：`86ada2ba4`（`main` 分支）
  - 隔离端口：`19311–19315`（OpenCorvus 服务端）与 `19321–19325`（Strict Streaming Mock LLM，强制校验 `nonStreamingCount === 0`），开始前 10 个端口均空闲。
  - 并发脏文件隔离边界（严禁触碰、暂存或还原）：`packages/channel-runtime/src/adapters/matrix.ts`、`packages/opencorvus/src/server/routes/experimental.ts`、`packages/opencorvus/src/server/routes/vcs.ts`、`packages/overlay/src/components/ChatComposer.*`、`packages/overlay/src/components/FileEditorPane.*`、`packages/overlay/src/components/GitDrawers.tsx`、`packages/overlay/src/i18n/en-US.json`、`packages/overlay/src/i18n/zh-CN.json`、`packages/overlay/src/services/diff.ts`、`packages/overlay/src/styles/surfaces/changes.02-review.css`、`packages/overlay/src/styles/surfaces/workspace.03c-comparison.css`。
- **硬约束**：
  - 单一事实来源修复，零 fallback、零双源、零负向测试、零 UI 自动化测试、全链路 100% 流式 LLM 调用、零 `--no-verify`。
  - 全部 20 项实机缺陷（`GW-01`..`GW-05`、`GX-01`..`GX-05`、`GY-01`..`GY-05`、`GZ-01`..`GZ-05`）目标源码均为 `[CLEAN]`，且界面修复零 `i18n/*.json` 改动依赖。

---

## 2. 四路并行只读 Astra 实机审计摘要

| 切片 | 隔离端口 | 实机规模与流式核验 | 确认 `[CLEAN]` 缺陷数 | 审计报告路径 |
| --- | --- | --- | --- | --- |
| **GW（后端）** | `19311` / `19321` | 159 HTTP / 15 SQLite / 33 streaming / `nonStreamingCount = 0` | 5（1 Critical, 3 High, 1 Medium-High） | `scratch/r51/slice-gw/GW-audit.md` |
| **GX（后端）** | `19312` / `19322` | 47 HTTP / 6 CLI / 5 SQLite / 1 streaming / `nonStreamingCount = 0` | 5（4 High, 1 Medium-High） | `scratch/r51/slice-gx/GX-audit.md` |
| **GY（界面）** | `19313` / `19323` | 77 PNG / `pageErrors = 0` / 2 streaming / `nonStreamingCount = 0` | 5（2 High, 2 Medium-High, 1 Medium） | `scratch/r51/slice-gy/GY-audit.md` |
| **GZ（界面）** | `19314` / `19324` | 41 PNG / `pageErrors = 0` / 4 streaming / `nonStreamingCount = 0` | 5（3 High, 2 Medium-High） | `scratch/r51/slice-gz/GZ-audit.md` |

---

## 3. 单一事实来源优化方案

### Wave 224：后端与运行时根因修复（10/10 `[CLEAN]`）

| 编号 | 严重度 | 实机现象 | 目标源码 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GW-01` | High | Mission 归档/恢复复用历史 `Idempotency-Key` 跨周期静默返回 `200 OK` 与相反归档态 | `packages/opencorvus/src/mission/retention.ts`、`packages/opencorvus/src/server/routes/mission.ts` | 移除 `mission.ts` 绕过 `commitMissionArchiveRetention` 的快捷分支；在事务内比对历史 `requestID` 回执与当前 `time_archived` 及 `closureEventID`，目标态不一致时统一抛出 `ArchiveTargetChangedError`（HTTP 409） |
| `GW-02` | High | `Recurrence.assertCalendarDate` 仅校验 `DTSTART` 夏令时（DST）不存在本地时间，放行 `RDATE`/`EXDATE` 静默漂移 +1h | `packages/opencorvus/src/scheduler/recurrence.ts` | 移除 `property === "DTSTART" &&` 条件，对所有带 `TZID` 的 `DTSTART`/`RDATE`/`EXDATE` 统一执行 Luxon 墙钟回环一致性校验并拒绝不存在本地时间（HTTP 400） |
| `GW-03` | High | `POST /mission/wake` 切换 `model` 且省略 `variant` 时跳过变体校验，将非法 `(model, variant)` 持久化进 `configOverlay` | `packages/opencorvus/src/server/routes/mission.ts` | 将 `validateConfigModelReferences` 的 `validateVariant` 开关改为 `Boolean(patch.variant || (patch.model && preview.effective.variant))`，保证持久化覆盖组合始终合法 |
| `GW-04` | Critical | Continuous Goal 两处误调 `sliceUtf16(text, limit)` 漏传起始偏移 `0`，短错详情被截空，长错导致 `requestID > 200` 死循环永不收敛至 `blocked` | `packages/opencorvus/src/continuous-goal/admission.ts`、`packages/opencorvus/src/continuous-goal/controller.ts` | 修正为 `sliceUtf16(text, 0, 500)` 与 `sliceUtf16(reason, 0, 120)` 并确保拼接后的 `requestID` 经 `sliceUtf16(..., 0, 200)` 严守 schema 上限 |
| `GW-05` | Medium-High | Automations `assertPublicInput` 仅检查 `closure` 非空未判 `state === "opened"`，归档恢复后的未启动 Mission 草稿及已关闭 Mission 可创建必落 `mission_closed` 的死任务 | `packages/opencorvus/src/scheduler/automation/commands.ts` | 与 `continuous-goal/projection.ts` 对齐，要求 `closure && closure.state === "opened"` 才允许绑定定时任务，否则拒绝并返回明确 HTTP 400 |
| `GX-01` | High | `POST /file/upload` 未调用 `assertNotProtectedGitPath`，可直接向 `.git/hooks` 及 `.GIT/hooks` 写入任意文件 | `packages/opencorvus/src/file/index.ts` | 在 `File.upload` 中对非空 `targetDir`/`fullTargetDir` 及各上传文件 `name`/`fullPath` 统一调用 `assertNotProtectedGitPath`，命中 `.git` 保护段即以 400 拒绝 |
| `GX-02` | High | `patchJsonc` 对纯 `null` 删除不存在路径的 RFC 7396 补丁无条件物化空父对象 `{}`，导致幽灵 Provider 落盘或合法 `mcp` 删除 400 | `packages/opencorvus/src/config/parse.ts` | 递归进入嵌套对象前若目标路径非对象，仅当 patch 子树含至少一个非 `null`/`undefined` 实值写节点时才物化 `{}`，纯删除子树保持原文档不变 |
| `GX-03` | High | Expert Squad 归档导入 `normalizeEntryPath` 未复用 `classifyEntryBasename(..., true)` 与 `isWellFormedUnicode`，放行尾随点文件并泄露临时路径 | `packages/opencorvus/src/expert-squad/archive.ts` | 在 `normalizeEntryPath` 逐段复用 `classifyEntryBasename(segment, true)` 与 `isWellFormedUnicode`，解包前拒绝 Windows 保留名、尾随点/空格、非法字符与孤立代理项 |
| `GX-04` | High | MCP Prompt 清单校验硬编码 `separator: "_"`，与运行时投影 `separator: ":"` 双源不一致，假阳性碰撞导致合法跨服务器 Prompt 全部静默消失 | `packages/opencorvus/src/mcp/identity.ts`、`inventory.ts`、`project-connections.ts`、`resources-prompts.ts` | 在 `mcp/identity.ts` 定义 `MCP_TOOL_NAME_SEPARATOR = "_"` 与 `MCP_PROMPT_NAME_SEPARATOR = ":"` 单一常量并在 3 处共同引用 |
| `GX-05` | Medium-High | `local_environment.variables` 使用裸 `z.record(z.string(), z.string())`，允许空键、`=` 与 `\0` 字节持久化写入 | `packages/opencorvus/src/config/environment-schema.ts` | 复用环境变量键校验（拒绝空串、`=`、`\0` 及控制字符）与值校验（拒绝 `\0` 字节）保护 `LocalEnvironment.variables` |

### Wave 225：桌面界面根因修复（10/10 `[CLEAN]`，零 `i18n/*.json` 冲突）

| 编号 | 严重度 | 实机现象 | 目标源码 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GY-01` | High | 全局定时任务（`scope: "global"`）模型下拉泄漏项目级自定义服务商模型，保存必报 HTTP 400 | `packages/overlay/src/components/settings/scheduled-automations/draft.ts` | 按 `scope()` 过滤全局可见模型（排除仅存在于当前项目配置的自定义服务商），从项目切回全局时自动清理不可解析模型 |
| `GY-02` | High | 同一自定义服务商在 Discovery 与 Custom 分区展示矛盾的默认一键启用模型（`Use mock-mini` vs `Use mock-gpt-4o`） | `packages/overlay/src/components/settings/providers/views.tsx` | 统一自定义服务商行的默认推荐模型解析，优先复用对应 Discovery 项的 `defaultModelID` 消除双源分歧 |
| `GY-03` | Medium-High | Usage `This month`（31 天）柱状图在 `1440×900`（100%）与 `1152×720`（125%）横向溢出 `32px` 并裁切首尾日期 | `packages/overlay/src/styles/surfaces/usage.04-activity.css` | 月视图适度收窄 `--usage-column-min`（如 `calc(16px * var(--ui-scale))`），保证 31 列在标准桌面下免滚动完整展示 |
| `GY-04` | Medium | 项目级定时任务详情页 `.automation-metadata-grid` 在 4 列下渲染 7 格，右下遗留 `190×108px` 空洞且 `Last run` 底框断裂 | `packages/overlay/src/styles/surfaces/automations.01-list-form.css`、`AutomationDetail.tsx` | 为项目级 7 格布局中的长内容 `Model` 单元格设置宽屏跨 2 列（4+4 满铺）或统一容器网格线，彻底消除空洞与断线 |
| `GY-05` | Medium-High | `Personal Preferences` 编辑器有未保存修改时按 `Escape` 直接折叠回无脏提示只读态，却静默保留草稿与退出守卫 | `packages/overlay/src/components/settings/memory-context/global-preferences-controller.ts` | 脏状态下按 `Escape` 复用现有 `showAppDialog` 与既有未保存确认文案，确认放弃后清空草稿并解除退出守卫、归还焦点 |
| `GZ-01` | High | `.rail-notice-tray` 宽度随缩放反向缩窄，150% 下 `"Real browser"` 挤压为 `"R.."` 并裁切左侧栏与收件箱底端 | `packages/overlay/src/styles/surfaces/conn-banner.css`、`packages/overlay/src/components/ui/RailNoticeCard.tsx` | 托盘宽度改为基于 `max(var(--ui-sidebar-width), var(--ui-rail-min-width))` 计算，并按实际底栏重叠加测 `--rail-notice-tray-clearance` |
| `GZ-02` | High | `.rail-notice-tray` 使用 `--ui-z-toast`（`12000`），高于模态对话框（`10000`）与遮罩层，打开弹窗时穿透遮罩且保持可点击 | `packages/overlay/src/styles/surfaces/conn-banner.css` | 降低 `.rail-notice-tray` 层级至常规浮层之下（使用设计令牌确保低于 `--ui-z-dialog` 且通过 `check:css-tokens`） |
| `GZ-03` | Medium-High | `1280x720` / `150%` 下 `.artifact-space__empty` 强制 `min-height: calc(280px * var(--ui-scale))` 挤压并裁切 `"Include archived"` 主按钮 | `packages/overlay/src/styles/surfaces/artifact-space.css` | 将刚性 `min-height` 改为 `min-height: 100%; box-sizing: border-box;` 并在矮视口收紧内边距，使空态居中且主按钮零裁切 |
| `GZ-04` | High | 100% 缩放右侧 Dock 同时开启 Markdown `Split` + `Outline` + `Find` 时顶部多层控件与 `122px` 大纲挤压编辑区至 `153px`（3.5 行） | `packages/overlay/src/styles/surfaces/workspace.03a-editor-preview.css`、`workspace.02-editor-shell.css` | 在紧凑高度的分栏模式下收紧大纲最大高度与冗余工具栏间距/面包屑，为代码与预览双栏释放可用高度 |
| `GZ-05` | Medium-High | CSV 表格预览无条件显示单页分页栏（`Previous 1 / 1 Next`）及 3 行注脚，在右侧 Dock 挤压数据区至 ~1.5 行 | `packages/overlay/src/components/interactive-artifact/TableArtifact.tsx`、`workspace.03a-editor-preview.css` | 仅在 `table.getPageCount() > 1` 时渲染分页栏，并在紧凑容器高度下将 `.msg-artifact-table__footer-notes` 收敛为单行省略带 `title` 提示 |

---

## 4. 交付账本

- **Wave 224（后端 10/10 `[CLEAN]`）提交**：`9b38cc492`（`packages/opencorvus` 14 个源码文件 + `round51-backend-astra-remediation.test.ts`）
- **Wave 225（Overlay UI 10/10 `[CLEAN]`，零 `i18n/*.json` 冲突）提交**：`350bba47e`（`packages/overlay` 11 个源码文件）
- **文档与索引归档提交**：本提交（`2026-12-29-round51-harness-slices-gw-gz-ports-19311-19325-audit-and-optimization.md` + `specs/README.md` + `specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端门禁：`bun test packages/opencorvus/test/round51-backend-astra-remediation.test.ts`（5 pass / 0 fail / 11 expect）、`bun run check:module-topology -- --working-tree`（0 静态环，2175 模块 / 13237 静态边）、`bun run --cwd packages/opencorvus typecheck` 全部通过。
  - 界面门禁：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales / 6138 top-level keys）、`build`（`build:vite` + `check:renderer-surface`）、`check:css-tokens`（16083 引用 / 300 令牌 / 138 样式表 / 1001 TS/TSX 文件）全部通过。
  - 实机复验：隔离端口 `19315`/`19325` 可见有头 Chromium 运行 `verify-r51.mjs` 返回 `VERIFY_R51_OK`（`nonStreamingCount: 0`、`pageErrors: []`、`usageOverflow: { clientWidth: 720, scrollWidth: 720, overflowPx: 0 }`），人工审图复核 `r51-gy03-usage-month-100.png` 与 `r51-gz03-artifact-space-150.png`（150% 缩放下左侧托盘 `Real browser` / `Local auth & models` 全显且 Artifact Space `Include archived` 居中无裁切），全部 10 个端口（`19311–19315`、`19321–19325`）已完全释放。

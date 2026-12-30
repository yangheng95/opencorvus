# 第四十七轮（Slices GG–GJ）全栈实机审计与根因优化方案

- **日期**：2026-12-30（归档日期沿用 `2026-12-29` 月度序列命名）
- **基线提交**：`14216a93b`（`main`）
- **隔离端口段**：服务端 `19231–19235` / 严格流式模拟大语言模型（LLM，Large Language Model）`19241–19245`（`nonStreamingCount = 0`）
- **范围与交付波次**：
  - **Wave 216（后端核心，10/10 `[CLEAN]`）**：`GG-01..GG-05` + `GH-01..GH-05`（覆盖 Mission 执行与闭包幂等、多任务队列模型隔离、专家团名册止损投影、文件零宽替换 UTF-8 边界保护、空用量对象计费判定、嵌入式 TypeScript 语言服务协议（LSP，Language Server Protocol）热发现/Windows 大小写规范化/UTF-16 读取一致性）
  - **Wave 217（Overlay 界面，10/10 `[CLEAN]`，零 `i18n/*.json` 改动）**：`GI-01..GI-05` + `GJ-01..GJ-05`（覆盖个人偏好键盘保存焦点与错误可见性、项目记忆阅读器 Esc 返回搜索、浏览器 CDP 端点编辑中防卸载、Code/Work 焦点外框防裁切、Mission Skills 搜索框 150% 防截断、电子表格全屏门户 `inert` 点击穿透、单栏电子表格键盘选区视口跟随、时间轴键盘导航高亮与标题联动可见、K 线图紧凑模式焦点防隐藏日期、Diff 查找高亮对比度提升）

---

## 1. Recall（需求、硬约束与已读资料）

### 1.1 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束与验收指标
1. 严格遵守 `AGENTS.md`：只修复真实根因与单一事实来源；不得新增后备路径、过渡兼容层或工作流状态机；所有 LLM 调用保持 100% 流式（`nonStreamingCount = 0`）。
2. 工作区安全：保留所有基线与并行任务已修改文件（特别是 `en-US.json`、`zh-CN.json`、`matrix.ts`、`experimental.ts`、`vcs.ts` 及并行 sibling 文件），精确路径提交；`specs/README.md` 与 `specs/records/2026-12/README.md` 仅暂存本轮精确 1 行索引新增；推送前 `git fetch origin main && git merge origin/main --no-edit`，严禁 `--no-verify`。
3. 测试与界面验收：后端改动必须配套聚焦正向契约测试 `packages/opencorvus/test/round47-backend-astra-remediation.test.ts` 并通过 `check:module-topology -- --working-tree` 与 `typecheck`；界面改动严禁新增或运行 UI 自动化测试，必须通过 `packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens` 并在隔离端口 `19235`/`19245` 上启动有头 Chromium（`headless: false`, `--force-device-scale-factor=1`）人工目视复核截图。

### 1.3 四路隔离 Astra 只读实机审计摘要
| 切片 | 端口（服务/Mock） | 实机证据规模 | `[CLEAN]` 发现数 | 报告文件 |
| --- | --- | --- | --- | --- |
| `GG`（Mission/Squad/Lease） | `19231` / `19241` | 184 HTTP、123 SQLite、194 流式（0 非流式）、2 次冷重启 | 5（3 P1 / 2 P2） | `scratch/r47/slice-gg/GG-audit.md` |
| `GH`（LSP/Tools/Search/Usage） | `19232` / `19242` | 428 HTTP、114 SQLite、121 流式（0 非流式）、2 次冷重启 | 5（1 P1 / 4 P2） | `scratch/r47/slice-gh/GH-audit.md` |
| `GI`（Settings/Memory UI） | `19233` / `19243` | 107 PNG、0 pageErrors、4 流式（0 非流式） | 5（3 Medium / 2 Low） | `scratch/r47/slice-gi/GI-audit.md` |
| `GJ`（Rich Artifacts UI） | `19234` / `19244` | 115 PNG、11 流式（0 非流式） | 5（2 High / 3 Medium） | `scratch/r47/slice-gj/GJ-audit.md` |

全部 20 个发现的目标源码文件经 `git status --short` 核验均 100% 洁净，零重叠。

---

## 2. Wave 216：后端根因修复清单（10/10 `[CLEAN]`）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GG-01` | P1 | 并发加入既有取消波次的幂等键（`stop-two`）未绑定到规范停止事件，后续重放会误停下一次 Task 输入 | `packages/opencorvus/src/task-api/cancellation.ts` | 在并发加入已存在 `pending` 取消波次的同一事务中，将新 `requestID` 绑定为同一 `canonical` 停止事件的别名/重放映射（复用既有幂等键查询表或关联事件），重试时先解析该绑定再决定是否开启新前沿 |
| `GG-02` | P1 | Mission 归档与中止复用同一幂等键（不同 `source`）时，仅按 `key` 抑制重放回执导致重开后重放旧中止误杀新轮次 | `packages/opencorvus/src/mission/execution-closure.ts` | 将重放回执抑制判断从单 `key` 对齐为 `(source, key)` 元组，并为已确认中止记录绑定到原闭合事件的 `mission.closure.replayed` 事实 |
| `GG-03` | P1 | 排队中的早期 Task 输入被后续入队输入的新模型选择覆盖（连带覆盖继承默认模型的子 Worker） | `packages/opencorvus/src/orchestrator/agent.ts` | 在解析当前执行轮次的模型时优先采用该队列输入提交时落盘的 `model` 选择，并沿该轮次作用域向继承默认模型的子 Worker 传递，保留显式成员覆写 |
| `GG-04` | P2 | Task 取消或 Mission 中止后，专家团名册仍将未产生独立结算产物的被覆盖 Worker 显示为 `running` | `packages/opencorvus/src/engine/team-messages.ts` | 名册投影复用 `task-stop-fence.ts` 的 `dispatchCoveredByStop`：保留显式结算，被停止围栏覆盖且无独立结算的成员投影为 `cancelled` 并采用停止时间 |
| `GG-05` | P2 | 重放旧的 Mission 恢复键（`cold-R`）清除之后新创建的归档（`cold-B`） | `packages/opencorvus/src/mission/retention.ts` | 在同一保留事务中把带幂等键的 restore 操作绑定到其作用的具体归档轮次并持久化回执；重试时先查回执，若已执行直接返回当前记录不改动新归档 |
| `GH-01` | P1 | 零宽正则替换（如 `x?`）落在多字节 UTF-8 字符内部时，lossy 解码导致保存后文件被 `U+FFFD` 永久破坏 | `packages/opencorvus/src/file/replace-plan.ts` | 在替换计划器校验起止字节偏移均位于合法 UTF-8 字符边界（非续字节 `0x80..0xBF`），并以 `new TextDecoder("utf-8", { fatal: true })` 严格解码组装字节，越界或拆字拒绝返回 400 |
| `GH-02` | P2 | 兼容接口返回空对象 `"usage":{}` 时被错误认证为 `priced`（0 词元 / `$0`）而非 `unknown` | `packages/opencorvus/src/session/usage-cost.ts` | 在 `getUsage` 中按已解析协议要求兼容会话必须显式提供原始计数字段，保留显式 `0` 计数为 `priced`，缺失或空对象标记为 `unknown` |
| `GH-03` | P2 | 外部新建被导入的 `.ts` 依赖文件后，嵌入式 TypeScript LSP 持续报 TS2307 直至重启 | `packages/opencorvus/src/lsp/typescript-service.ts` | 在工作区宿主中追踪最近失败模块解析位置并在按需诊断/定义前校验候选项是否已出现，一旦存在即递增版本/失效缓存触发重新解析 |
| `GH-04` | P2 | Windows 上用不同路径大小写（`SRC/main.ts` vs `src/main.ts`）请求诊断会伪造 TS1261 大小写冲突 | `packages/opencorvus/src/lsp/manager.ts`、`packages/opencorvus/src/lsp/typescript-service.ts` | 将编辑器请求路径规范化为磁盘真实大小写后再注册到服务与脚本列表，同时保留源码内真实 import 文本以不掩盖真实大小写错误 |
| `GH-05` | P2 | `code_intel` 工具对已保存 UTF-16 LE BOM TypeScript 文件强制按 UTF-8 注入缓冲区，报 TS1490 `File appears to be binary.` | `packages/opencorvus/src/lsp/manager.ts` | 已保存文件统一走 `typescript-service.ts` 的编码感知磁盘读取器，仅真实未保存草稿文本才注入内存缓冲区覆写 |

---

## 3. Wave 217：Overlay 界面根因修复清单（10/10 `[CLEAN]`，零 `i18n/*.json` 改动）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GI-01` | Medium | 个人偏好编辑器按 `Ctrl+Enter` 保存后禁用 textarea 丢失焦点至 `BODY`，失败告警滚出视口不可见 | `packages/overlay/src/components/settings/memory-context/GlobalPreferencesSection.tsx`、`global-preferences-controller.ts` | 禁用前记录焦点归属；提交渲染后若用户未移焦，成功时恢复并滚动展示 Edit 按钮，失败时重聚焦编辑器并滚动展示关联错误提示 |
| `GI-02` | Medium | 项目记忆详情阅读器（`pre.memory-detail-content`）内按 `Escape` 直接退出整个 Settings 而非返回搜索框 | `packages/overlay/src/components/MemoryPanel.tsx` | 在详情阅读器上处理纯 `Escape`，消费事件并聚焦已启用的 `#memorySearch`，保留搜索词、结果与删除确认取消逻辑 |
| `GI-03` | Medium | 浏览器设置切换到 Isolated 后清空未保存的 CDP Endpoint 输入框，输入框立即卸载导致焦点掉回 `BODY` | `packages/overlay/src/components/settings/BrowserComputerPanel.tsx` | 在当前焦点会话内保持该输入框挂载，仅在失焦且仍为空白且非 CDP 模式时隐藏，保留显式 Escape 重置 |
| `GI-04` | Low | Code 与 Work 技能结果列表外层 `.s-surface` 的 `overflow: hidden` 裁切左右键盘焦点外框 | `packages/overlay/src/styles/surfaces/settings.08.02-configuration-access.css` | 为 `.s-surface.conversation-capability-skill-results` 设置 `overflow: visible`，保留内部描述行截断 |
| `GI-05` | Low | 150% 缩放下 Mission Skills 工具栏搜索框占位文本被截断为 `source, o` | `packages/overlay/src/styles/surfaces/settings.02-mission-skills.css` | 将 `.mission-skill-search` 的 `flex-basis` 调整为 `min(100%, calc(304px * var(--ui-scale)))`，使筛选器在占位文本被截断前自然换行 |
| `GJ-01` | High | 全屏展开电子表格右键菜单时，背景隔离先将 portal 根标为 `inert=true` 再移入对话框，导致点击菜单穿透选中底层单元格 | `packages/overlay/src/components/interactive-artifact/SpreadsheetArtifact.tsx`、`ArtifactFrame.tsx` | 打开全屏时记录原本可交互的电子表格 portal 根；移入当前框架后清除该根上新施加的 `inert` 状态，关闭或销毁时释放追踪 |
| `GJ-02` | High | Right Dock 单栏电子表格键盘向下移动选区至第 14 行时超出可视区域且画布未收缩滚动 | `packages/overlay/src/styles/surfaces/messages.09-maps-notebooks.css`、`workspace.03a-editor-preview.css` | 将弹性收缩布局扩展至单栏电子表格标签页，为插槽、主体与工作簿补充 `min-height: 0` 并将剩余高度分配给表格画布，保持行滚动在工作簿内部 |
| `GJ-03` | Medium | Right Dock 时间轴键盘导航仅滚动详情区，导致选中的时间轴标记被滚出可视区域顶部 | `packages/overlay/src/components/interactive-artifact/TimelineArtifact.tsx`、`messages.10-dashboard-timeline-network.css` | 移除紧凑停靠卡中的缩放最小高度；键盘切换布局后在最近滚动容器中同时呈现选中标记与详情标题，空间不足时优先保证标记可见 |
| `GJ-04` | Medium | Space 检查器中 K 线图键盘聚焦后将上方日期读数推离可视区域且底部日期轴被裁切 | `packages/overlay/src/components/interactive-artifact/CandlestickArtifact.tsx`、`messages.07-tables-charts-diff.css`、`artifact-space.css` | 紧凑检查器内先扣除实测读数高度再计算绘图高度并覆盖缩放最小高度，键盘聚焦时联动呈现读数与绘图组合区域 |
| `GJ-05` | Medium | Diff 查找当前命中项半透明叠加导致暗色 `1.32:1` / 亮色 `1.45:1` 低对比度 | `packages/overlay/src/components/ui/code-editor-theme.ts` | 为当前命中项提供不透明 `--accent` 背景与 `--text-on-accent` 前景，并令其内部语法 span 继承前景，保留主/次命中区分 |

---

## 4. 交付账本

- **Wave 216（后端核心 10 项 + 正向契约测试）**：`bdb202dd2`（11 files changed, +559/-46）
- **Wave 217（Overlay 界面 10 项，零 `i18n/*.json` 改动）**：`6e75c9af2`（13 files changed, +200/-21）
- **文档与索引归档提交**：本提交（`specs/records/2026-12/2026-12-29-round47-harness-slices-gg-gj-ports-19231-19245-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端：`bun test packages/opencorvus/test/round47-backend-astra-remediation.test.ts`（5 pass / 0 fail / 12 expect）、`bun run check:module-topology -- --working-tree`（2,175 modules, 0 static cycles）、`bun run --cwd packages/opencorvus typecheck`（exit 0）。
  - 界面：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales, 6,125 top-level keys）、`build`、`check:css-tokens`（16,049 refs, 300 global tokens acyclic）全部通过；隔离端口 `19235`/`19245` 有头 Chromium 复验通过（`pageErrors = 0`, `nonStreamingCount = 0`），并人工目视复核 150% 缩放截图；全部 10 个隔离端口（`19231–19235` / `19241–19245`）均已释放。

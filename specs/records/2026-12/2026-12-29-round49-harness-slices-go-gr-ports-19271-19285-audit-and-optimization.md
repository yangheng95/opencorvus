# 第四十九轮（Slices GO–GR）全栈实机审计与根因优化方案

- **日期**：2026-12-30（归档日期沿用 `2026-12-29` 月度序列命名）
- **基线提交**：`8bf4f9146`（`main`）
- **隔离端口段**：服务端 `19271–19275` / 严格流式模拟大语言模型（LLM，Large Language Model）`19281–19285`（`nonStreamingCount = 0`）
- **范围与交付波次**：
  - **Wave 220（后端核心，9/10 `[CLEAN]`）**：`GO-01`、`GO-03..GO-05` + `GP-01..GP-05`（覆盖 Side Chat 继承用户文本不可变保护、手动压缩 `ContextOverflowError` 统一映射 HTTP 502、外部过期 `orderKey` 漂移映射类型化 HTTP 400、Windows BMP 附件光栅头/像素校验、活跃伪终端（PTY，Pseudo-Terminal）持有可取消 `Instance` 生命周期防跨项目驱逐误杀、手动连接 MCP 校验运行时名称冲突、技能包更新大小写无关目录归属防丢参考文件、技能全局安装拦截已标记 `duplicate_explicit_skill` 冲突名、PTY 帧编码转义 `U+2028`/`U+2029` 行分隔符）；`GO-02`（分叉重放事件序列重排）因涉及 `fork-history.ts` 与 `message-row-writers.ts` 的跨表事件时序重构，显式顺延至独立事件流波次。
  - **Wave 221（Overlay 界面，10/10 `[CLEAN]`，零 `i18n/*.json` 改动）**：`GQ-01..GQ-05` + `GR-01..GR-05`（覆盖电子表格预览隔离层叠上下文防 Find 点击穿透、工作区搜索结果行固定尾列动作防悬停抖动、PDF 预览阅读区弹性收缩保活工具栏、长替换预览换行展示 `<ins>` 片段、左侧悬浮提示仅在水平重叠时预留右栏底距、首页三行 `max-content` 布局与可滚防草稿遮挡建议按钮、命令面板分组标题移出可选项防误点打开首项、归档会话隐藏禁用缩放手柄防遮挡历史、终端矮窗格精简查找栏保留输出行、终端复制成功在持续可见工具栏旁提供礼貌状态提示）。

---

## 1. Recall（需求、硬约束与已读资料）

### 1.1 用户原始要求
> 继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化

### 1.2 硬约束与验收指标
1. 严格遵守 `AGENTS.md`：只修复真实根因与单一事实来源；所有 LLM 交互保持 100% 流式（`nonStreamingCount = 0`）；严禁新增/运行 UI 自动化测试。
2. 工作区安全：保留所有并行基线脏文件，精确路径提交；`specs/README.md` 与 `specs/records/2026-12/README.md` 仅暂存本轮精确 1 行索引新增；推送前 `git fetch origin main && git merge origin/main --no-edit`，严禁 `--no-verify`。
3. 验收门禁：后端通过 `packages/opencorvus/test/round49-backend-astra-remediation.test.ts`、`check:module-topology -- --working-tree`、`typecheck`；界面通过 `packages/overlay` `typecheck`、`check:i18n`、`build`、`check:css-tokens` 及隔离端口 `19275`/`19285` 有头 Chromium 实机目视复核。

### 1.3 四路隔离 Astra 只读实机审计摘要
| 切片 | 端口（服务/Mock） | 实机证据规模 | `[CLEAN]` 发现数 | 报告文件 |
| --- | --- | --- | --- | --- |
| `GO`（Session/Fork/Compaction/Attach） | `19271` / `19281` | 200 HTTP、52 SQLite、43 流式（0 非流式） | 5（1 P1 / 4 P2） | `scratch/r49/slice-go/GO-audit.md` |
| `GP`（MCP/Skills/Hooks/Worktree/PTY） | `19272` / `19282` | 271 HTTP、65 SQLite、3 流式（0 非流式） | 5（1 P1 / 4 P2） | `scratch/r49/slice-gp/GP-audit.md` |
| `GQ`（Workspace/Editor/Preview/Search UI） | `19273` / `19283` | 81 PNG、0 pageErrors、7 流式（0 非流式） | 5（1 High / 3 Medium / 1 Low） | `scratch/r49/slice-gq/GQ-audit.md` |
| `GR`（Home/Sidebar/Command/PTY UI） | `19274` / `19284` | 137 PNG、0 pageErrors、25 流式（0 非流式） | 5（2 High / 2 Medium / 1 Low） | `scratch/r49/slice-gr/GR-audit.md` |

---

## 2. Wave 220：后端根因修复清单（9/10 `[CLEAN]`）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GO-01` | P1 | Side Chat 可通过 `PATCH` 改写继承自父会话的用户文本并送入模型 | `packages/opencorvus/src/session/message-row-writers.ts` | 在部件更新事务中对变更文本同样调用 `assertSideChatInheritedMutable`，拒绝修改继承前缀并返回 `immutable_part` 400 |
| `GO-02` | P2 | 分叉按「先全部 user 后全部 assistant」写入导致 `afterSeq` 事件重放将后续输入排在压缩检查点前 | 顺延 | 需重构分叉事件重绑序列与行写入约束的事务边界，显式顺延至独立事件流波次 |
| `GO-03` | P2 | 手动压缩遇到上游 `ContextOverflowError` 返回 HTTP 500 而非 502 | `packages/opencorvus/src/server/error-handler.ts` | 在中央错误处理器将 `ContextOverflowError` 映射为 HTTP 502 |
| `GO-04` | P2 | 外部传入过期 `orderKey` 触发原始内部异常返回不透明 HTTP 500 | `packages/opencorvus/src/session/message-row-writers.ts`、`packages/opencorvus/src/server/routes/session/messages.ts` | 为 `orderKey` 漂移抛出类型化错误并在消息路由映射为 HTTP 400 |
| `GO-05` | P2 | 合法 Windows `image/bmp` 附件因 Sharp 不支持 BMP 被误拒 422 | `packages/opencorvus/src/storage/attachment-content.ts` | 在共享光栅校验器增加 Windows BMP 文件头/DIB 头/像素缓冲区长度校验，合法 BMP 通过校验并保留原始字节，损坏文件仍返 422 |
| `GP-01` | P1 | 打开多个其他项目触发空闲实例驱逐时直接杀死存活的 PTY 会话 | `packages/opencorvus/src/pty/host.ts` | 为每个活跃 PTY 持有 `Instance` 可取消生命周期引用，退出/移除/启动失败时释放 |
| `GP-02` | P2 | 手动连接已禁用但与启用服务规范化重名的 MCP 服务绕过碰撞检查 | `packages/opencorvus/src/mcp/project-connections.ts` | 在发布手动连接前对有效启用集合运行 `findMcpServerRuntimeNameCollision` 校验，重名时拒绝连接不破坏既有归属 |
| `GP-03` | P2 | 技能包更新 ZIP 中参考文件目录大小写不同（`guide/` vs `Guide/`）被静默丢弃 | `packages/opencorvus/src/skill/manager-bundles.ts` | 统一使用小写规范化目录键做技能根归属与分区，避免跨大小写目录丢弃参考文件 |
| `GP-04` | P2 | 两个本地冲突技能触发 `duplicate_explicit_skill` 被移出可见表后，允许第三个同名技能全局安装 | `packages/opencorvus/src/skill/manager.ts` | 发布全局安装前同时核对受影响项目快照的 `issues` 中 `duplicate_explicit_skill` 名称，拦截新增同名冲突 |
| `GP-05` | P2 | Unicode 行分隔符 `U+2028`/`U+2029` 劈裂 PTY NDJSON 帧导致输入输出损坏 | `packages/opencorvus/src/pty/node-bridge.ts` | 在双端帧序列化器中将字面 `U+2028`/`U+2029` 转义为 `\u2028`/`\u2029` 后再追加换行分隔符 |

---

## 3. Wave 221：Overlay 界面根因修复清单（10/10 `[CLEAN]`，零 `i18n/*.json` 改动）

| 编号 | 级别 | 问题摘要 | 目标文件 | 单一事实来源修复方案 |
| --- | --- | --- | --- | --- |
| `GQ-01` | High | Excel 预览 Find 栏与工作表同层 `z-index: 2` 导致点击关闭按钮穿透选中单元格 | `packages/overlay/src/components/OfficePreview.css` | 为预览舞台设置 `isolation: isolate` 并提升 Find 栏层叠级至 `z-index: 4` |
| `GQ-02` | Medium | 工作区搜索结果悬停切出第二行操作栏导致行高突变、误点 Dismiss | `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` | 改为固定尾列动作槽位，悬停/聚焦仅切换可见性而不改变行高 |
| `GQ-03` | Medium | PDF 分栏预览中 180px 最小阅读高度将顶部工具栏顶出可视区 | `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css`、`packages/overlay/src/components/PdfPreview.reading.tsx` | 移除硬性 `min-height: 180px` 令阅读区弹性收缩，锚点恢复仅滚动内部文档容器 |
| `GQ-04` | Medium | 长匹配行单行截断导致替换预览 `<ins>` 文本完全不可见 | `packages/overlay/src/styles/surfaces/inspector.07-search-terminal.css` | 存在替换预览 `<ins>` 时允许结果行自然换行展示删/增片段 |
| `GQ-05` | Low | 左侧悬浮提示与右栏无水平重叠时仍给右栏底部增加 65px 冗余留白裁切资源管理器末行 | `packages/overlay/src/styles/surfaces/conn-banner.css` | 移除侧栏折叠时无条件向无重叠右栏注入底边距的规则 |
| `GR-01` | High | 首页 150% 缩放多行草稿遮挡下方仍可 Tab 获焦的建议按钮 | `packages/overlay/src/styles/surfaces/conversation.01-shell.css` | 将首页网格调整为 `repeat(3, max-content)` 居中且允许容器纵向滚动，消除层叠遮挡 |
| `GR-02` | Medium | 命令面板分组标题嵌在首个可选项内导致点击标题误打开首项 | `packages/overlay/src/components/CommandPalette.tsx`、`packages/overlay/src/components/ui/ComboboxControl.tsx` | 将分组标题渲染为独立非可选区块元素，排除出选项点击与键盘索引 |
| `GR-03` | Medium | 归档会话仍保留可拖拽缩放的禁用编辑器手柄并遮挡历史消息 | `packages/overlay/src/components/ChatComposer.tsx` | 禁用态不渲染拖拽缩放手柄，避免空占与遮挡历史记录 |
| `GR-04` | High | 矮终端窗格开启 Find 后换行查找栏占满高度隐藏所有匹配输出行 | `packages/overlay/src/styles/surfaces/inspector.06-terminal.css` | 为查找栏限制最大高度并支持内部横向/纵向滚动，确保终端输出至少保留可见行 |
| `GR-05` | Low | 终端复制输出成功状态仅在已关闭的 More 菜单内显示 | `packages/overlay/src/components/terminal/PaneToolbar.tsx` | 在持续可见的 More 按钮旁以 `role="status"` 礼貌展示现有已复制状态标签 |

---

## 4. 交付账本

- **Wave 220（后端核心 9 项 + 正向契约测试，`GO-02` 显式顺延）**：`6799fdeae`（9 files changed, +159/-13）
- **Wave 221（Overlay 界面 10 项，零 `i18n/*.json` 改动）**：`829fec0eb`（10 files changed, +66/-53）
- **文档与索引归档提交**：本提交（`specs/records/2026-12/2026-12-29-round49-harness-slices-go-gr-ports-19271-19285-audit-and-optimization.md`、`specs/README.md`、`specs/records/2026-12/README.md`）
- **验证摘要**：
  - 后端：`bun test packages/opencorvus/test/round49-backend-astra-remediation.test.ts`（3 pass / 0 fail / 5 expect）、`bun run check:module-topology -- --working-tree`（2,175 modules, 0 static cycles）、`bun run --cwd packages/opencorvus typecheck`（exit 0）。
  - 界面：`bun run --cwd packages/overlay typecheck`、`check:i18n`（2 locales, 6,125 top-level keys）、`build`、`check:css-tokens`（16,059 refs, 300 global tokens acyclic）全部通过；隔离端口 `19275`/`19285` 有头 Chromium 复验通过（`pageErrors = 0`, `nonStreamingCount = 0`，150% 缩放首页三行布局无遮挡与命令面板均已人工目视复核）；全部 10 个隔离端口（`19271–19275` / `19281–19285`）均已释放。

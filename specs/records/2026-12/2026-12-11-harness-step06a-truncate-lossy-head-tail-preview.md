# Harness 收敛重构 Step 06a：`Truncate.output` 无 `read` 恢复面时返回确定性头尾预览

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐个推进修复，每次只专注一个问题；用户选择先执行 Wave 2 的 Step 06。
- **工作区并发边界核查**：检查 `git status --short` 确认 `packages/opencorvus/src/session/processor.ts` 与 `packages/opencorvus/test/session-repeated-tool-call-loop.test.ts` 的 Doom-Loop 区域当前存在并行任务的未提交修改（`2026-12-11-harness-kv-cache-polling-compaction-capability-fixes.md`）。遵循 `AGENTS.md` 保留无关并行改动，将 Step 06 拆分为零冲突的 **Step 06a（本步：`Truncate.output` 无 `read` 确定性头尾预览）**，待并行 `processor.ts` 改动合入后再推进 **Step 06b（软硬两级 Doom-Loop 熔断）**。
- **验收指标**：
  1. **有 `read` 恢复面契约不变**：当执行面具备 `read` 且 `CapabilityRules` 未拒绝读取落盘路径时，`Truncate.output` 保持原有行为——将完整原文落盘至 `outputPath`，返回 `{ content, truncated: true, outputPath }` 及精确头/尾预览与 `Use Read with offset/limit` 恢复提示。
  2. **无 `read` 恢复面返回确定性 Head+Tail 有损预览（不再抛错丢 100% 输出）**：当未提供 `surface`、执行面不含 `read` 工具，或 `CapabilityRules` 拒绝 `read` 读取落盘路径时，`Truncate.output` 不再抛错拒绝且不向磁盘写孤儿文件，而是返回 `{ content, truncated: true }`（不含 `outputPath`）：
     - 确定性按 **40% 头部 + 60% 尾部** 分配字节预算与行数预算（`maxLines === 1` 或 `maxBytes === 1` 时优先保留尾部）；
     - 复用完整 UTF-8（8-bit Unicode Transformation Format，8 位万国码转换格式）字符边界切片逻辑，保证单行超长多字节 Unicode（含 Emoji 与中文）不出现半字符/替换符 `\uFFFD`，且头尾行不重叠；
     - 在头尾之间嵌入显式截断说明，准确报告省略的字节数、省略行数、总字节数与总行数，并告知模型当前角色无文件重读权限、应缩小查询范围或过滤条件。
  3. **全部调用点与类型契约同步收敛**：更新 `Truncate.Result` 类型（`outputPath?: string`）及全部 4 处调用方（`tool/tool.ts`、`session/loop.ts`、`expert-squad/prompt-profile-resolver.ts` 3 处）仅在 `outputPath` 存在时写入 `metadata.outputPath`。
  4. **聚焦正向契约测试与文档同步**：更新 [04-extensions.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/04-extensions.md)，并在 [tool-output-long-line.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/tool-output-long-line.test.ts) 补齐无 `read` 表面、无 `surface`、被 `CapabilityRules` 拒绝 `read` 路径以及单行多字节 Unicode 40%/60% 头尾预览的正向契约测试。
- **硬约束（`AGENTS.md`）**：
  - 单一预览切片原语，避免重复拼接截断逻辑；
  - 只写正向契约测试；不混入 `session/loop.ts` 等文件的无关并行改动；
  - 首次使用缩写写出全称与含义。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/tool/truncation.ts`、`packages/opencorvus/src/tool/tool.ts`、`packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts`（L1915–1945、L2055–2165）、`packages/opencorvus/src/session/loop.ts`（L4845–4875）、`packages/opencorvus/test/tool-output-long-line.test.ts`、`packages/opencorvus/test/round35-tool-boundary-http-truncation-deadline.test.ts`、`packages/opencorvus/test/process-authority-runtime.test.ts`、`packages/opencorvus/test/shell-command-result.test.ts`、`specs/current/architecture/04-extensions.md`。
  - 全仓确认 `Truncate.output` 共有 5 个生产调用点（`tool/tool.ts:126`、`session/loop.ts:4856`、`expert-squad/prompt-profile-resolver.ts:1920,2065,2142`）；无任何现存测试断言“无 `read` 表面时必须抛错”。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 在不含 `read` 工具的角色（例如纯对话角色、受限只读 Web 检索角色或特定自定义/专家团角色）中，一旦 `webfetch`、MCP（Model Context Protocol，模型上下文协议）或其它工具输出超过 50 KiB 或 2,000 行，`Truncate.output` 直接抛出错误拒绝返回，导致模型连一行输出都看不到，且无法判断是否可以通过缩小查询范围重试。
2. **直接触发点与根因**：
   - `packages/opencorvus/src/tool/truncation.ts:203-212`（缺少 `read`）和 `L285-290`（`CapabilityRules` 拒绝 `read`）在无法通过磁盘恢复完整结果时直接 `throw new Error(...)`。
3. **旧路径未根治原因**：
   - 原实现以“无恢复文件则不能静默截断”为理由采取一刀切抛错，忽略了显式标注省略字节/行数的有损头尾预览本身就是完全诚实、非静默的退化契约。
4. **影响面与不适用项**：
   - 源码：`packages/opencorvus/src/tool/truncation.ts`、`packages/opencorvus/src/tool/tool.ts`、`packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts`、`packages/opencorvus/src/session/loop.ts`。
   - 架构文档：`specs/current/architecture/04-extensions.md`。
   - 测试：`packages/opencorvus/test/tool-output-long-line.test.ts`（新增正向契约测试，同时适配 `outputPath` 收窄），以及回归 `test/process-authority-runtime.test.ts`、`test/shell-command-result.test.ts`、`test/round35-tool-boundary-http-truncation-deadline.test.ts`。
   - 不适用项：无数据库变更；不改动 `Truncate.cleanup` 引用回收协议；本步不触碰 `session/processor.ts`（留待并行任务落地后在 Step 06b 推进）。

---

## 实施方案

1. **重构 `Truncate.output` 共享切片原语并新增无 `read` 头尾预览（`packages/opencorvus/src/tool/truncation.ts`）**：
   - 将 `Truncate.Result` 收敛为：
     `{ content: string; truncated: false } | { content: string; truncated: true; outputPath?: string }`
   - 抽出 UTF-8 安全的 `sliceUtf8Prefix` / `sliceUtf8Suffix` 与行级收集 helper，既服务原有 `head`/`tail` 落盘预览，也服务新的 `buildLossyHeadTailPreview(text, lines, totalBytes, maxLines, maxBytes)`（40% 头 + 60% 尾，单行超限时切取首尾非重叠 UTF-8 片段，多行时保证尾行索引不与首行重叠）。
   - 当 `!surface || !hasRecoveryTool(surface)` 或 `CapabilityRules.evaluate("read", filepath, surface.permission).action === "deny"` 时，直接返回 `{ content: lossyPreview, truncated: true }`（不写磁盘文件、不抛错）。
2. **同步 5 处生产调用点仅在存在 `outputPath` 时写入元数据**：
   - `packages/opencorvus/src/tool/tool.ts`
   - `packages/opencorvus/src/session/loop.ts`
   - `packages/opencorvus/src/expert-squad/prompt-profile-resolver.ts`（3 处）
3. **同步架构文档与正向契约测试**：
   - 更新 `specs/current/architecture/04-extensions.md`；
   - 在 `packages/opencorvus/test/tool-output-long-line.test.ts` 新增无 `read` 表面、无 `surface`、拒绝 `read` 路径以及单行/多行多字节 Unicode 头尾预览测试，并同步检查 `test/process-authority-runtime.test.ts` 与 `test/shell-command-result.test.ts` 类型收窄。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/tool-output-long-line.test.ts test/round35-tool-boundary-http-truncation-deadline.test.ts test/process-authority-runtime.test.ts test/shell-command-result.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`

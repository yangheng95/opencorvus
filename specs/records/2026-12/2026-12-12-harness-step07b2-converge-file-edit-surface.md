# Harness 收敛重构 Step 07b-2：收敛文件编辑工具面为 `edit` + `write` 单一事实源

## Recall

- **用户原始要求**：按已批准的 [harness_refactoring_plan.md](file:///C:/Users/hengu/.gemini/antigravity/brain/d9df53d5-ea5e-403a-9479-32110f93c141/harness_refactoring_plan.md) 逐项推进单点重构（Wave 2 收尾 Step 07b-2），消除 `edit` / `write` / `apply_patch` 三套重叠文件编辑工具面。
- **可观察现象与根因**：
  1. [tool-pool-data.ts](../../../packages/opencorvus/src/agent/tool-pool-data.ts) 的 `primaryExecutionGlobal`、`delegatedWorkerGlobal`、`TASK_OWNER_REGISTRY_TOOL_IDS`、[frontend-design/static-tools.ts](../../../packages/opencorvus/src/frontend-design/static-tools.ts)、[chat/session.ts](../../../packages/opencorvus/src/chat/session.ts) 与 [builtin/base/expert-squad.jsonc](../../../packages/opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc) 同时向模型暴露 `edit`、`write` 与 `apply_patch` 三套重叠的文件写入/修改工具。
  2. `apply_patch.txt` 每轮额外携带 ~2.6 KB（~650 tokens）专用补丁 DSL（Domain-Specific Language，领域特定语言）语法说明，且非 OpenAI Codex 系模型（DeepSeek、Claude、Gemini 等）频繁在 `edit` / `write` / `apply_patch` 间摇摆或产出格式错误补丁。
  3. `write` 工具同时承担 canonical project attachment（规范项目附件，`attachmentUrl`）的二进制原样落盘（Office/PDF/媒体文件），无法被纯文本 `apply_patch` 替代；而 `edit`（精确字符串替换与 `oldString === ""` 新建）+ `write`（全文创建/覆盖与二进制附件落盘）已覆盖全部跨模型文件编辑能力，重命名/删除直接复用 `bash`（与 Claude Code、DeepSeek Harness `dsh` 一致）。
- **硬约束**：
  - 单一事实来源：下线活动运行时的 `apply_patch` 工具注册与 `src/patch/index.ts` 实现，不留平行的模型名分支切换或隐藏别名。
  - 无损历史兼容：保留 `packages/transport-protocol`、`conversation/transport.ts`、`packages/overlay` 对存量 SQLite 会话历史 `apply_patch` 工具记录的只读回放与渲染；保留 `permission/policy-rules.ts` 与 `capability/rules.ts` 对存量用户配置中 `apply_patch` 规则键的解析兼容。
  - 更新内置 `base` 专家团清单后，执行 `packages/opencorvus/script/generate-expert-squad-revisions.ts` 同步内容版本与摘要。
- **验收指标**：
  - 所有内置角色（`coding`/`chat`/`work`/`mission`）、模板（`build`/`delegated-worker`/`frontend-design`/`frontend-research`）与 `base` 调度器工具池均收敛为 `edit` + `write`，不含 `apply_patch`。
  - 删除 `src/tool/apply_patch.ts`、`src/tool/apply_patch.txt`、`src/patch/index.ts` 及对应纯 `apply_patch` 过期单测；触及的契约测试更新为验证 `["edit", "read", "write"]` 收敛后的工具面。
  - `bun run check:expert-squad-topology`、`bun run check:expert-squad-capabilities`、`bun run check:module-topology`、`bun run check:architecture-index`、`bun run check:dead-code`、`bun run --cwd packages/opencorvus typecheck` 与聚焦测试全部通过。

## 影响面与改动清单

1. **删除旧运行时实现与冗余导入**：
   - 删除 `packages/opencorvus/src/tool/apply_patch.ts`、`packages/opencorvus/src/tool/apply_patch.txt`、`packages/opencorvus/src/patch/index.ts`。
   - 清理 `packages/opencorvus/src/tool/edit.ts` 中未使用的 `import { Patch } from "../patch"`。
   - 从 `packages/opencorvus/src/tool/tool-id-catalog.ts`、`packages/opencorvus/src/tool/global-tools.ts`、`packages/opencorvus/src/permission/invocation.ts` 移除 `apply_patch` 运行时注册与 `patchPaths`。
2. **工具池、提示词、内置专家团与文档收敛**：
   - `packages/opencorvus/src/agent/tool-pool-data.ts`、`packages/opencorvus/src/frontend-design/static-tools.ts`、`packages/opencorvus/src/chat/session.ts`、`packages/opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc`、`packages/opencorvus/src/prompt/core/orchestrator-core.txt`、`packages/opencorvus/script/delivery-verification-scope-real.ts`。
   - 更新 `specs/current/architecture/04-extensions.md`、`packages/web/src/content/docs/{tools,formatters}.mdx` 与 `zh-cn/{tools,formatters}.mdx`。
   - 运行 `generate-expert-squad-revisions.ts` 更新 `base` 专家团 revision 记录。
3. **测试清理与契约更新**：
   - 删除纯测试已退役 `apply_patch`/`Patch` 的 5 个测试文件：`test/apply-patch-delete-counts.test.ts`、`test/apply-patch-move.test.ts`、`test/apply-patch-partial-comparison.test.ts`、`test/apply-patch-source-revision.test.ts`、`test/patch-text-encoding.test.ts`。
   - 更新触及工具面清单与格式化/交付契约的测试：`test/capability/registry-file-authority.test.ts`、`test/execution-authority-tool-surface.test.ts`、`test/task-owner-direct-delivery.test.ts`、`test/expert-squad/catalog-index.test.ts`、`test/expert-squad/dynamic-package.test.ts`、`test/capability/native-mcp-search-execution.test.ts`、`test/capability/native-mission-transport-base.test.ts`、`test/capability/skill-reveal.test.ts`、`test/mcp/host-session-runtime.test.ts`、`test/orchestrator-initial-task-render.test.ts`、`test/prompt/system-and-routine-prompt-contract.test.ts`、`test/file-formatting.test.ts`、`test/harness-parity-defects-remediation.test.ts`、`test/session/on-demand-snapshot.test.ts`。

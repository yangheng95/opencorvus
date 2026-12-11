# Harness 收敛重构 Step 01：净化通用 System Prompt 与消除 `routineToolPrompt` 工具描述双源

## Recall

- **用户原始要求**：按全量 Harness 收敛重构总计划逐步收敛所有重要问题，每次只专注修复一个问题。本轮聚焦 **Step 01**：净化通用产品系统提示词中的仓库内部规则泄露与工具指引矛盾，并去除 `routineToolPrompt` 与 JSON Schema（JSON 模式）重复的逐工具文案表。
- **验收指标**：
  1. `packages/opencorvus/src/session/prompt/system.txt` 成为面向所有外部用户项目普适的系统提示词：移除“未发布项目、无外部用户、禁止向后兼容”和“OpenCorvus 源码双语”等仓库内部假设；统一文件编辑工具指引消除 `apply_patch` 与 `Edit`/`Write` 冲突；移除无条件 `# Memory` 段，使 `MemoryInjection` 与 `MemoryTool` 成为唯一记忆策略来源（仅在 `memory` 工具实际挂载且启用时生效）。
  2. `packages/opencorvus/src/capability/routine-tools.ts` 删除 52 项硬编码 `guidance` 字典与逐工具 bullet 复述，保留 `routineToolRefs` 既有交集逻辑，将 `routineToolPrompt` 收敛为简洁的“直接调用已声明工具定义 + 能力/权限恢复指引”两段契约。
  3. 新增聚焦正向契约测试，全量通过相关单测、`bun run typecheck`、`bun run check:module-topology` 与 `bun run check:architecture-index`。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源，不引入兼容壳、特性开关或双源文案；
  - 仅新增正向契约测试（验证明确输出结构与行为，不以“不包含/不存在”为核心断言）；
  - 保留工作区中并行任务的无关改动，仅提交并推送本 Step 精确改动文件；
  - 首次使用缩写写出全称与含义。
- **已读资料与全仓搜索结论**：
  - 已读：`AGENTS.md`、`packages/opencorvus/src/session/prompt/system.txt`、`packages/opencorvus/src/agent/prompt/coding.txt`、`packages/opencorvus/src/work/harness.ts`、`packages/opencorvus/src/agent/primary-assistant-registry.ts`、`packages/opencorvus/src/config/prompt-catalog.ts`、`packages/opencorvus/src/session/system.ts`、`packages/opencorvus/src/memory/injection.ts`、`packages/opencorvus/src/tool/memory.ts`、`packages/opencorvus/src/capability/routine-tools.ts`、`packages/opencorvus/src/capability/recovery-guidance.ts`、`specs/current/architecture/capability-search-runtime.md`。
  - 全仓调用点确认：
    - `system.txt` 仅由 `session/system.ts`、`agent/primary-assistant-registry.ts`、`work/harness.ts`、`config/prompt-catalog.ts` 导入；
    - `routineToolPrompt` 仅由 `session/loop.ts:2329` 调用，`routineToolRefs` 由 `session/loop.ts`、`test/capability/registry-file-authority.test.ts`、`test/capability/task-routine-tools.test.ts`、`test/fixture/capability-occurrence.ts` 使用；
    - `test/capability/structured-output-base-budget.test.ts:173` 断言 `routineToolPrompt` 包含 `"Use them directly; do not search for or reveal them first."`，本方案保留该核心语义句。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 任意外部用户项目使用 `coding`/`chat`/`work` 主助手时，系统提示词直接告知模型当前项目“尚未发布、没有外部用户、不要写向后兼容或迁移代码”，且声称项目是双语仓库；
   - `system.txt` 同时在 `# Code quality` 要求单文件优先 `apply_patch`，在 `# Tool usage policy` 要求使用 `Edit`/`Write`，并在 `# Memory` 无条件要求随时写 `memory` 工具（即使 `build` 角色默认禁用 `memory` 或用户在配置中关闭记忆）；
   - 每个会话每轮请求都将 25–40 个已通过 JSON Schema 传入模型的工具，在 `routineToolPrompt` 中再用自然语言逐行复述一遍，形成工具描述双源并浪费静态前缀 Token（词元）。
2. **直接触发点与根因**：
   - `packages/opencorvus/src/session/prompt/system.txt` 在早期演进中直接混入了 OpenCorvus 自身仓库的开发纪律，且未与动态记忆注入 `MemoryInjection.systemPromptSection` 划清归属；
   - `packages/opencorvus/src/capability/routine-tools.ts` 维护了一份与各工具 `description` 平行的静态字典 `guidance`，每次构造系统提示词逐项展开。
3. **旧路径未根治原因**：
   - 先前仅把动态项目记忆从 `session-state` 移回静态前缀（`project-memory`），未清理通用 `system.txt` 中遗留的仓库规则和无条件 `# Memory` 区块，也未清理 `routine-tools.ts` 的并行描述映射。
4. **影响面与不适用项**：
   - 修改文件：`packages/opencorvus/src/session/prompt/system.txt`、`packages/opencorvus/src/capability/routine-tools.ts`、新增测试 `packages/opencorvus/test/prompt/system-and-routine-prompt-contract.test.ts`。
   - 公共契约：`routineToolRefs` 签名与返回值完全不变；`routineToolPrompt` 签名不变、输出结构收敛为简洁两段；`PromptCatalog.core_header` 自动继承净化后的 `system.txt`。
   - 不适用项：无数据库 Schema 变更、无 HTTP（Hypertext Transfer Protocol，超文本传输协议）路由或 SDK（Software Development Kit，软件开发工具包）变更、不删除或修改任何实际工具注册（文件编辑工具面收敛留归 Step 07）。
   - 风险评估：低。`capability/recovery-guidance.ts` 的恢复路由文本保持原样，`structured-output-base-budget.test.ts` 与 `recovery-guidance.test.ts` 契约完全保持兼容。

---

## 实施方案

1. **净化 `packages/opencorvus/src/session/prompt/system.txt`**：
   - 将 `# Code quality` 中泄露的 OpenCorvus 仓库规则替换为普适原则：遵守目标仓库自身的兼容性、迁移与错误处理约束，优先显式错误而非掩盖根因的静默降级；匹配目标文件既有语言、编码与风格；
   - 删除 `# Code quality` 中与工具策略重复冲突的 `apply_patch` 单条指令，将 `# Tool usage policy` 中的文件操作指引统一为“使用当前角色可用的文件读取/编辑/写入工具替代 Shell 文件命令，把 `bash` 留给系统命令、构建与测试”；
   - 删除无条件 `# Memory` 段，使 `MemoryInjection.systemPromptSection`（仅在 `memoryToolAvailable === true` 且未禁用时注入 `## Memory Policy`）与 `MemoryTool` 成为唯一记忆策略来源。
2. **去重 `packages/opencorvus/src/capability/routine-tools.ts`**：
   - 删除硬编码的 `guidance` 字典与 `refs.map(...)` 逐工具展开；
   - 保留 `routineToolRefs` 不变；
   - `routineToolPrompt(refs)` 在 `refs.length === 0` 时返回 `""`，否则返回精确的两段紧凑文本（`# Available routine capabilities` 明确指出活跃工具定义已可直接调用且无需先搜索/揭示 + `# Capability and permission recovery` 复用 `capabilityRecoveryGuidance`）。
3. **补充正向契约测试**：
   - 新增 `packages/opencorvus/test/prompt/system-and-routine-prompt-contract.test.ts`，正向验证：
     - `SystemPrompt.provider`、`SystemPrompt.instructions` 与 `PromptCatalog.list` 返回的 `core_header` 体现普适兼容性/文件语言/统一文件工具指引契约；
     - `routineToolPrompt` 在空集合返回空字符串，在多工具集合返回精确 4 行两段契约并按 `request_orchestrator_decision` / `question` / 无审批工具正确路由恢复指引。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus test/prompt/system-and-routine-prompt-contract.test.ts test/prompt-composition-fingerprint.test.ts test/capability/recovery-guidance.test.ts test/capability/task-routine-tools.test.ts test/capability/structured-output-base-budget.test.ts test/kv-cache-prefix-architecture.test.ts`
2. 静态与全仓不变量检查：
   - `bun run typecheck`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`

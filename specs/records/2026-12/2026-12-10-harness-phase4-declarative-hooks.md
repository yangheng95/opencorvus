# Harness Phase 4（B2）：声明式生命周期 Hooks（`PreToolUse` / `PostToolUse` / `PreCompact` / `Stop`）

## Recall

- **用户原始要求**：补全 OpenCorvus Harness 与 Claude Code 等成熟产品在确定性生命周期扩展（Declarative Lifecycle Hooks）上的核心能力代差。
- **问题与差距**：
  - 现状：`packages/opencorvus/src/plugin/index.ts` 仅暴露内部 TypeScript Plugin 钩子，终端用户与项目仓库无法通过声明式 JSON 配置挂载确定性 Shell 护栏（如改文件后自动格式化/类型检查、拦截危险工具调用、压缩前注入规则、结束前校验）。
- **单一事实来源设计**：
  - 新增 `packages/opencorvus/src/hooks/index.ts`（`DeclarativeHooks`），直接接入现有唯一生命周期分发点 `Plugin.trigger`（`packages/opencorvus/src/plugin/index.ts`），不另建平行拦截链路。
  - 配置发现顺序：全局 `<Global.Path.config>/hooks.json` → 项目级 `<projectDir>/.opencorvus/hooks.json`（按 `path + mtimeMs` 缓存，无配置文件时零额外进程开销）。
  - 事件映射：
    - `tool.execute.before` → `PreToolUse`
    - `tool.execute.after` → `PostToolUse`
    - `experimental.session.compacting` → `PreCompact`
    - `experimental.text.complete` → `Stop`
  - 确定性退出码与 JSON 协议：
    - 通过 `stdin` 传入脱敏 JSON 负载（`event`, `project_dir`, `session_id`, `tool`, `call_id`, `args`, `output_preview`）与 `sanitizeShellEnvironment` 净化环境变量；
    - 退出码 `2` 或 stdout JSON `{"decision":"block","reason":"..."}` 抛出类型化 `DeclarativeHookBlockedError` 确定性阻断；
    - `PostToolUse` 退出码 `0` 且 stdout 非空时将有界 `<hook-feedback>` 注入工具返回文本；`PreCompact` 退出码 `0` 且 stdout 非空时注入 `output.context`；
    - 其他非零退出或超时默认优雅降级（`fail_closed: false`），配置 `fail_closed: true` 时强制阻断。
- **验收指标**：
  1. 正向测试覆盖：工具匹配器（精确、管道列表、通配符、正则）、`PreToolUse` 退出码 `2` 阻断与 JSON `decision=block` 阻断、`PostToolUse` stdout 反馈注入、`PreCompact` 上下文注入、`fail_closed` 与超时降级行为、通过 `Plugin.trigger` 真实触发项目级 `.opencorvus/hooks.json`。
  2. `check:module-topology` 与现有 plugin 测试全绿。
- **硬约束**：无数据库 Schema 变更；不向子进程泄露凭据或绕过 `sanitizeShellEnvironment`；不触碰并行任务编辑的文件。

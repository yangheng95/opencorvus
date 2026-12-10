# Harness Round 2：全量自检缺陷加固与成熟产品能力补齐（零功能损失）

## Recall

- **用户原始要求**：再次 review 全部 Harness（智能体运行框架）改动与剩余差距，继续推进优化直到解决所有问题，且不得造成任何既有功能损失。
- **二次自检发现的实际缺陷与剩余能力缺口**：
  1. **OS 沙箱嵌套胶囊冲突（B1 自检修复）+ `opencorvus sandbox check` CLI**：
     - 缺陷：`bash.ts` 在 `OPENCORVUS_SANDBOX_MODE` 开启时未跳过已被 Linux Execution Capsule（`OPENCORVUS_EXECUTION_CAPSULE_DESCRIPTOR`）托管的 Task Shell，嵌套 `bwrap` 进 `runc` 会触发 `EPERM`。
     - 补齐：Task 处于 Execution Capsule 时由胶囊接管内核隔离；新增 `opencorvus sandbox check [--mode] [--network] [--json]` 命令行诊断工具。
  2. **Hooks Windows 超时进程树残留 + `SubagentStop` 补齐（B2 自检修复）**：
     - 缺陷：`hooks/index.ts` 超时仅调用 `child.kill("SIGKILL")`，Windows 下 `cmd.exe` 的子进程树可能孤儿残留；同时缺少 `SubagentStop` 生命周期事件。
     - 补齐：Windows 超时使用 `taskkill /PID <pid> /T /F` 回收整棵子进程树；在 `DeclarativeHookEventSchema` 增补 `SubagentStop` 与 `Notification` 事件支持。
  3. **Provider `promptCacheKey` 漏覆盖与实时 `/context` 诊断（A4）**：
     - 缺陷：`provider/transform.ts:966` 仅对 `providerID === "openai"` 自动设置 `promptCacheKey`，遗漏了自定义 `@ai-sdk/openai`、`@ai-sdk/azure` 以及 GPT-6.x 系列模型；且缺乏按 Session 拆解 Token 构成与实测 KV 缓存命中率的诊断入口。
     - 补齐：`@ai-sdk/openai` 与 `@ai-sdk/azure` 默认注入 `promptCacheKey: input.sessionID`（允许 `setCacheKey === false` 显式关闭）；新增 `SessionContextDiagnostics.inspect(sessionID)` 与 `opencorvus session context <sessionID> [--json]`。
  4. **会话级持久化 Shell 环境快照（B3）**：
     - 补齐：新增 `packages/opencorvus/src/shell/session-env.ts`（`ShellSessionState`）记录每会话的非敏感 `cwd` 与导出环境变量（严格过滤密钥类变量与危险注入变量并约束路径在允许目录内），在 `bash.ts` 提供可选 `persist_env?: boolean`（缺省 `false` 保证 100% 向后兼容无功能损失）。
  5. **Turn 级代码快照时光机 `/rewind`（D1）**：
     - 发现：`Snapshot.revert` / `Snapshot.restore` 已实现但全仓零生产调用方。
     - 补齐：新增 `packages/opencorvus/src/session/rewind.ts`（基于既有持久化 `patch` Part 与 `Snapshot.revert` 提供无损预览 `preview` 与文件回滚 `rewindFiles`，不破坏任何底层 SQLite 审计记录），并暴露 `opencorvus session rewind <sessionID> --to <messageID> [--apply] [--json]`。
  6. **透明工作区 `.opencorvus/MEMORY.md` 注入桥接（D2）**：
     - 补齐：在 `memory/injection.ts` 中兼容读取可选的工作区人类可读 `.opencorvus/MEMORY.md`（上限前 200 行 / 25 KB，脱敏过滤），与既有 SQLite `ProjectMemory` 互补共存，零破坏既有记忆系统。
- **验收指标**：
  - 每项均配独立聚焦正向测试并全绿；
  - 既有 `provider/transform`、`memory`、`snapshot`、`bash`、`plugin`、`cli` 回归全部通过；
  - `turbo run typecheck`、`check:module-topology`、`api:routes-check`、`docs:check`、`secret-scan` 全套钩子通过并推送至 `origin/main`。
- **硬约束**：无数据库 Schema 变更；不触碰并行任务正在编辑的文件；不中断用户正在浏览的 `14964` 预览服务。

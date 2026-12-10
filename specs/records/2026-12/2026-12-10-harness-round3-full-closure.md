# Harness Round 3：5 处半成品能力彻底闭环（零功能损失）

## Recall

- **用户原始要求**：继续推进优化，解决所有二次复查暴露的差距，不得造成任何既有功能损失。
- **本批彻底闭环的 5 处差距**：
  1. **`SubagentStop` 生产接线 + `bash.txt` 提示词与 `Session` 删除状态清理**：
     - 在 `tool/delegate-agent.ts` 与 `orchestrator/dispatch-agent-tool.ts` 子代理/后台 Worker 结算出口真实触发 `DeclarativeHooks.dispatchPluginLifecycle({ name: "subagent.stop", ... })`（传递子会话 ID、目标角色与结果摘要）；
     - 在 `tool/bash.txt` 说明 `persist_env` 用法，并在 `session/index.ts` 删除会话树时同步调用 `ShellSessionState.clear(sessionID)` 防止内存残留。
  2. **OS 沙箱与文件写工具（`write` / `edit` / `apply_patch`）统一边界**：
     - 在 `sandbox/index.ts` 新增 `SandboxWriteDeniedError`（`code = "SANDBOX_WRITE_DENIED"`）与 `assertFileWriteAllowed(policy, targetPath)`；
     - 在 `tool/external-directory.ts` 的共享写校验 `assertBuildWriteDirectory` 中统一接入 `Sandbox.assertFileWriteAllowed`（`bash.ts` 的 `cwd` 检查传 `kind: "cwd"` 避免误拦只读命令，而 `write`/`edit`/`apply_patch` 及静态写目标全部受统一策略约束——即便在原生 Windows 上开启 `read-only` 或 `workspace-write` 也能强制拦截非法写文件与敏感路径 `~/.ssh`/`~/.aws`/`~/.gnupg`）。
  3. **`builtin/advanced/README.md` 完整规格直通指导 + `.opencorvus/MEMORY.md` 双向写回能力**：
     - 在 `expert-squad/builtin/advanced/README.md` 明确“当用户已提供完整架构与验收规格时，可将前期立项合并精简并直接进入实现与独立验证，不必强制走 6 角色串行立项”，并引导 `read_agent_message` 常规巡检优先使用 `mode: "digest"`；
     - 在 `memory/injection.ts` 新增 `appendWorkspaceMemoryEntry`（原子追加去重条目、敏感信息脱敏、自动创建 `.opencorvus/MEMORY.md`）并允许 `memory` 工具通过可选 `workspace_markdown: true` 双向写回人类可读工作区记忆，不改变既有 SQLite 记忆行为。
  4. **代码回滚 + 对话分叉同步闭环（`SessionRewind.rewindAndFork` + CLI `--fork`）**：
     - 在 `session/rewind.ts` 新增 `rewindAndFork`（同时支持 `applyFiles: boolean` 与 `forkConversation: boolean`，联动已有 `Session.fork` 实现代码 + 对话同步回退/分叉，绝不删除底层审计消息），并接入 `opencorvus session rewind <sessionID> --to <messageID> [--apply] [--fork] [--json]`；
     - 注：OpenAPI/HTTP 路由注册（`GET /session/:id/context`、`POST /session/:id/rewind`）因工作区并行任务正持有未提交的 `packages/sdk/openapi.json` 变更，为避免混入无关工作区改动，保留 `ReportSchema` / `ResultSchema` 并在并行 OpenAPI 提交落盘后再独立注册。
- **验收指标**：
  - 新增 `packages/opencorvus/test/harness-round3-closure.test.ts` 正向验证全部 5 处闭环契约；
  - 回归通过 `os-sandbox.test.ts`、`declarative-hooks.test.ts`、`harness-round2-capabilities.test.ts`、`api:routes-check`、`docs:check`、`check:module-topology`、`turbo run typecheck`（8/8）与推送前全套钩子。
- **硬约束**：无数据库 Schema 变更；不触碰并行任务的未提交文件（`loop.ts`、`compaction.ts`、`InlineToolPart.tsx`、`i18n/*` 等）；不打断用户正在浏览的 `14964` 服务。

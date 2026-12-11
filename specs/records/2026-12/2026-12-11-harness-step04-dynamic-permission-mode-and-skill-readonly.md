# Harness 收敛重构 Step 04：解锁会话权限模式动态生效并将只读 `skill`/`mission_skill` 归类为本地观察

## Recall

- **用户原始要求**：按已批准的 Harness 收敛重构总计划逐个修复重要问题，每次只专注一个问题。本轮推进 Wave 1 收尾步骤 **Step 04**：修复两处不符合直觉的权限体验缺陷——存量会话永久冻结首次 `permission_mode` 导致切换设置不生效，以及只读加载本地 `SKILL.md` 的 `skill` / `mission_skill` 被误归类为 `external_effect` 导致 `ask` 模式下反复弹窗审批。
- **验收指标**：
  1. **会话权限模式动态生效**：[permission/authority.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/authority.ts) 中的 `policyForSession` 每次从当前 `Config.get()` 动态解析实时 `permission_mode` 与 `policyRevision`（同时尊重 `permission_policy` 表的不可变 `BEFORE UPDATE` 触发器，仅在会话首次权限调用时写入初始基线行、后续不改写该行）；用户在全局或项目配置中切换 `full_access` ↔ `ask` 后，**同一存量会话的下一笔权限调用立即按新模式生效**，每笔 `requested` 账本行不可变地固化当次调用的实时 `mode` 与 `policy_revision`。
  2. **内置 `skill`/`mission_skill` 归类为只读本地观察**：[permission/invocation.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/permission/invocation.ts) 将内置 `"skill"` 与 `"mission_skill"` 从 `BUILTIN_EFFECTS`（原 `"external_effect"`）移入 `OBSERVATION_ONLY_BUILTINS`；`ask` 模式下搜索/加载本地 `SKILL.md` 及附属参考文件不再弹出审批窗口，同时 `permission_rules.deny`、`CapabilityRules` 与同名外部/非内置 provider（`providerKind !== "builtin"`）的审批边界保持不变。
  3. **同步架构契约与聚焦正向契约测试**：同步更新 [security-permission.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/security-permission.md)，在 [permission-two-mode.test.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/test/permission-two-mode.test.ts) 新增正向契约测试验证存量会话动态切换 `full_access` → `ask` → `full_access`（含全局与项目配置切换及账本快照完整性），以及内置 `skill`/`mission_skill` 在 `ask` 模式免弹窗、显式 `permission_rules.deny` 精准拦截与外部 `mcp` 同名工具保持 `external_effect`。
- **硬约束（`AGENTS.md`）**：
  - 无数据库 Schema 变更（不改 `permission_policy` 与 `permission_ledger` 表结构，不破坏既有行与删除清理合同）；
  - 单一事实来源（`Config.get()` 为实时权限模式单一来源，不引入平行覆盖表或特性开关）；
  - 只写正向契约测试；保留工作区并行任务的无关改动（尤其 `permission/authority.ts` 中 352–368 行的心跳清理并行改动）。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/permission/authority.ts`、`packages/opencorvus/src/permission/policy-rules.ts`、`packages/opencorvus/src/permission/permission.sql.ts`、`packages/opencorvus/src/config/config.ts`、`packages/opencorvus/src/config/effective.ts`、`packages/opencorvus/src/tool/skill.ts`、`specs/current/architecture/security-permission.md`、`packages/opencorvus/test/permission-two-mode.test.ts`、`packages/opencorvus/test/config-layer-inheritance.test.ts`、`packages/opencorvus/test/capability/skill-reveal.test.ts`。
  - 全仓搜索确认：`Config.Overlay` 按设计显式排除安全/权限字段，`Config.get()` 内置源版本校验并在 `updateGlobalPatch` / `updateProjectPatch` 后即时反映最新 `permission_mode`；`requestIdentity` 不依赖 `mode`，因此在同一会话切换模式不会破坏已有未决请求的身份或重放；全仓无测试断言“修改 `permission_mode` 后存量会话继续忽略新模式”。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - 用户在对话运行中途在设置中将 `permission_mode` 从 `full_access` 切换为 `ask`（或反过来从 `ask` 切到 `full_access`），当前正在使用的会话完全无视新模式，继续沿用该会话第一次工具调用时冻结的旧模式，必须丢弃对话重建新会话。
   - 用户在 `ask` 模式下调用内置 `skill` 或 `mission_skill` 读取本地已挂载的 `SKILL.md` 文档，每次都会弹出 `external_effect` 审批确认，与 `read`/`glob`/`search_code`/`memory(read)` 的本地只读免审批直觉严重冲突。
2. **直接触发点与根因**：
   - `packages/opencorvus/src/permission/authority.ts:215-218` 的 `policyForSession` 直接短路返回 `PermissionPolicyTable` 首次写入的行（`if (stored) return { mode: stored.mode, revision: stored.revision }`），从未再读取最新 `Config.get().permission_mode`。
   - `packages/opencorvus/src/permission/invocation.ts:84-85` 将内置 `"skill"` 与 `"mission_skill"` 写在 `BUILTIN_EFFECTS` 中标记为 `"external_effect"`，而非 `OBSERVATION_ONLY_BUILTINS`。
3. **旧路径未根治原因**：
   - 早期设计将 `permission_policy` 设为单次写入冻结快照，原本担忧配置重载静默改变权限，结果导致用户**主动**在设置中切换权限模式也完全失效；同时将 Skill 加载与通用第三方可执行外部效应混为一谈，未区分“读取本地静态指令文档”与“执行带副作用的外部工具”。
4. **影响面与不适用项**：
   - 修改源码：`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/permission/authority.ts`。
   - 架构文档：`specs/current/architecture/security-permission.md`。
   - 测试：`packages/opencorvus/test/permission-two-mode.test.ts`，并回归 `packages/opencorvus/test/config-layer-inheritance.test.ts`、`packages/opencorvus/test/capability/skill-reveal.test.ts`、`packages/opencorvus/test/capability/native-mission-transport-base.test.ts`。
   - 不适用项：无数据库 Schema/迁移变更；不改 `PermissionPolicyTable` 列定义；不简化 `full_access` 账本多事务写入与 700 行恢复重建路径（归 Step 10）。

---

## 实施方案

1. **内置 `skill` / `mission_skill` 归类收敛（`packages/opencorvus/src/permission/invocation.ts`）**：
   - 从 `BUILTIN_EFFECTS` 移除 `"skill"` 与 `"mission_skill"`，加入 `OBSERVATION_ONLY_BUILTINS`；保持 `GLOBAL_TOOL_IDS` 完备性校验通过，保留 `providerKind !== "builtin"`（如 MCP 同名工具或 `providerKind === "skill"`）的 `external_effect` 分类。
2. **实时动态会话权限模式（`packages/opencorvus/src/permission/authority.ts`）**：
   - 更新 `policyForSession(input, resolvedConfig?)`：优先复用 `authorizeAndExecute` 已读取的当前 `Config.Info`（未传入时调用 `await Config.get()`），按实时 `config.permission_mode` 计算 `{ mode, revision }`；
   - 若 `PermissionPolicyTable` 中该 `session_id` 行尚不存在则插入初始不可变基线行；若已存在则不执行 `UPDATE`（遵守 `permission_policy_no_update` 触发器），直接返回实时 `{ mode, revision }`。
   - 保持每笔 `requested` 账本事件不可变记录当次 `mode` 与 `policy_revision`。
3. **同步架构契约与正向契约测试**：
   - 更新 `specs/current/architecture/security-permission.md` 第 1 条、内置只读分类段落与 `permission_policy` 段落；
   - 在 `packages/opencorvus/test/permission-two-mode.test.ts` 新增正向契约测试覆盖：
     1. 同一存量会话内动态切换 `full_access` → `ask` → `full_access`（含全局配置与项目配置变更）即时生效，且历史 `permission_ledger` `requested` 行保留各自当时的不可变 `mode` 与 `policy_revision`、`PermissionPolicyTable` 保持单行最新状态；
     2. 内置 `skill` 与 `mission_skill` 在 `ask` 模式下无权限弹窗（`permissionDescriptor` 返回 `undefined`），配置 `permission_rules.deny` 时按规则抛出 `RejectedError`，而同名 `mcp` 工具仍按 `external_effect` 弹出审批。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/permission-two-mode.test.ts test/config-layer-inheritance.test.ts test/capability/skill-reveal.test.ts test/capability/native-mission-transport-base.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`

# 历史遗留债务清理、防线修复与核心逻辑校准

## Recall

- **用户原始要求**：“你自己做舵手，引领重构的方向。先不加新功能，解决历史遗留问题，例如删减无用代码，校准逻辑等等”。
- **硬约束**：
  - 严格**不新增任何产品功能**，全部改动聚焦于：删除已证实死代码、消除重复手写实现、修复已失灵的仓库健康门禁、校准核心运行逻辑偏差。
  - 遵循 `AGENTS.md`：无数据库破坏性 Schema 变更；单一事实源（禁止平行实现与兼容壳）；只写聚焦正向契约测试（禁止负向断言测试）；保留工作区无关/并行改动，只提交本任务文件并自动拉取合并推送。
- **验收指标**：
  1. 清除 `packages/opencorvus/src` 中经全仓传递可达性分析（涵盖全部生产入口、测试、脚本与其他工作区包）及全文路径/符号检索证实的 **42 个死代码文件（约 4,019 行）** 及关联死符号 `RenderError`。
  2. 移除 `packages/opencorvus/package.json` 中导致 Knip 对 `packages/opencorvus/src` 全部文件失明的无效通配 `"exports": { "./*": "./src/*.ts" }`，在 `knip.config.js` 显式声明全部真实入口，让 `bun run check:dead-code` 永久守卫 `packages/opencorvus/src`。
  3. 消除 `hooks/index.ts` 与 `tool/run-script.ts` 绕过 `ProcessSupervisor` 手写原始 `spawn` + `taskkill` 的重复实现，统一收敛至 `@/util/process`（`Process.runHost` / `Process.spawnHost`），使 `bun run check:dead-code` 退出 0。
  4. 核实并补齐 `packages/opencorvus/script/control-state-redundancy-check.ts` 缺失的 1 张控制面表与 4 个不可变恢复坐标字段，使 `bun run check:control-state-redundancy` 退出 0。
  5. 校准 4 处已证实的核心运行逻辑缺陷，并补充聚焦正向契约测试：
     - `permission/policy-rules.ts`：`matchesPathRule` 相对路径改按 `workspaceRoot` 解析，并结合祖先实路径防止工作区内软链绕过 `Read`/`Edit`/`Write` 规则；
     - `permission/shell-scope.ts` + `permission/policy-rules.ts`：`evaluateBashRules` 检测 AST `file_redirect` 写重定向（`>`、`>>`、`>|`、`&>`、`&>>`），禁止 `allow: ["Bash(git status:*)"]` 静默放行 `git status > .env`；
     - `sandbox/index.ts`：`assertFileWriteAllowed` 对相对路径改按 `policy.cwd ?? policy.workspaceRoot` 规范化，避免受宿主 `process.cwd()` 漂移影响；
     - `provider/transform.ts`：`applyCaching()` 仅对跨轮恒定的 `system[0]` 施加 Anthropic `1h` TTL，对多段系统消息的易变尾部 `system[last]` 改施 `5m` 临时断点（`tailOptions`），消除每轮对易变状态支付 2× 长缓存写入费的问题。
  6. 全仓门禁全部通过：`bun run check:dead-code`、`bun run check:control-state-redundancy`、`bun run check:control-lease-owners`、`bun run check:package-topology`、`bun run check:module-topology`、`bun run check:expert-squad-capabilities`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run typecheck` 及关联正向回归测试集。
- **已读资料与全仓搜索证据**：
  - 已运行 `bun run check:dead-code`（发现 `taskkill` 2 处未登记二进制违规并定位 `package.json` wildcard `exports` 盲区）、`bun run check:control-state-redundancy`（发现 5 处控制面字段漂移）、全仓静态传递可达性图谱分析（1,226 源文件，1,184 可达，42 完全不可达共 4,019 行）与逐文件 `git grep` 路径/符号核验。
  - 已读 `knip.config.js`、`packages/opencorvus/package.json`、`packages/opencorvus/script/control-state-redundancy-check.ts`、`packages/opencorvus/script/check/package-topology.ts`、`packages/opencorvus/script/check/module-topology.ts`、`packages/opencorvus/src/util/process.ts`、`packages/opencorvus/src/util/process-facade.ts`、`packages/opencorvus/src/hooks/index.ts`、`packages/opencorvus/src/tool/run-script.ts`、`packages/opencorvus/src/permission/shell-scope.ts`、`packages/opencorvus/src/permission/policy-rules.ts`、`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/provider/transform.ts`、`packages/opencorvus/src/session/llm.ts` 及全部待删关键样本文件。

## 问题深度与影响面分析

1. **大面积传递死代码与 Knip 失明（42 文件，4,019 行）**：
   - *可观察现象*：`packages/opencorvus/src` 堆积了 42 个彻底不可达的历史文件（含完整 `acceptance/checks/walkthrough/` 目录、`runtime/visual-page.ts` 与 `browser/webpage/render.ts` 旧抓屏管线、`browser-preview/verification-test-harness.ts` 生产目录测试钩子、`llm/{json-repair,prompt-budget,tool-hooks}.ts` 废弃脚手架、`session/actor.ts` + `util/channel.ts` 孤立双死环、`util/timeout.ts` 与 `util/await-with-timeout.ts` 重复实现等），且 `bun run check:dead-code` 未告警。
   - *根因*：`packages/opencorvus/package.json` 保留了历史遗留的 `"exports": { "./*": "./src/*.ts" }`（但该包为 `private: true` 且全仓零消费者导入 `opencorvus/*`），使 Knip 将每个 `src/*.ts` 都当成公开外部入口而跳过未使用文件分析。
   - *影响面*：42 个待删文件、`browser/webpage/errors.ts`（删除仅被 `render.ts` 使用的 `RenderError`）、`browser/webpage/extract.ts`（更新注释）、`packages/opencorvus/package.json`、`knip.config.js`。不涉及任何公共 API、数据库表或运行入口。
2. **手写子进程与 `taskkill` 重复实现（破坏 `check:dead-code` 与进程树所有权）**：
   - *可观察现象*：`bun run check:dead-code` 失败并报 `Unlisted binaries (2): taskkill`；`hooks/index.ts` 与 `tool/run-script.ts` 各自手写 `node:child_process.spawn`、`setTimeout` 与 `taskkill /T /F`。
   - *根因*：未复用项目已有且已解耦循环依赖的 `@/util/process`（底层通过 `util/process-facade.ts` 懒加载 `ProcessSupervisor`，提供 Job-Object / 进程组级整树清理与 `PhysicalOperationScope` 归属）。
   - *影响面*：`packages/opencorvus/src/hooks/index.ts`、`packages/opencorvus/src/tool/run-script.ts`。需保持 `hooks/index.ts` 不静态导入 `shell/shell.ts` 或 `shell/process-supervisor.ts`，防止向 `Plugin` 发现图引入模块循环依赖。
3. **控制面状态冗余门禁漂移（5 项失败）**：
   - *可观察现象*：`bun run check:control-state-redundancy` 失败，报 `BusPublicationOwnerTable` 缺失及 4 列未分类（`channel_ingress_accepted.{project_generation,effect}`、`automation_run.target_project_generation`、`event_job_fire.project_generation`）。
   - *根因*：提交 `1c1343c7c` 为跨 Project 世代恢复新增了上述不可变所有权/效果坐标，但未同步更新 `packages/opencorvus/script/control-state-redundancy-check.ts` 静态清单。
   - *影响面*：仅 `packages/opencorvus/script/control-state-redundancy-check.ts`，零数据库变更。
4. **核心安全与成本逻辑校准（4 处）**：
   - *路径规则与沙箱相对路径偏差*：`policy-rules.ts` 与 `sandbox/index.ts` 对相对路径调用 `path.resolve(targetPath)` 隐式依赖 `process.cwd()`，当服务端/测试目录与 `workspaceRoot` 不同时会错失匹配；且 `policy-rules.ts` 未解析软链目标。
   - *Bash AST 写重定向放行缺口*：`shell-scope.ts` 仅提取 `command` 节点，导致 `git status > .env` 被 `allow: ["Bash(git status:*)"]` 误判为纯 `git status` 自动放行。
   - *Anthropic 易变 `system[1]` 误用 1h TTL*：`provider/transform.ts` 的 `applyCaching()` 对 `system[last]` 一律写 `ttl: "1h"`，在两段系统提示架构下导致每轮变动的 `<session-state>` 触发 2× 长缓存写入费。
   - *影响面*：`permission/shell-scope.ts`、`permission/policy-rules.ts`、`sandbox/index.ts`、`provider/transform.ts`、`test/harness-round4-parity.test.ts`（正向契约断言校准）。

## 风险与边界

- **拓扑与循环依赖**：`permission/policy-rules.ts` 若调用 `resolveCanonicalPathSync`，避免反向引入重模块；可通过提取无依赖路径规范化或直接复用 `sandbox/index.ts`（需通过 `check:module-topology` 验证无任何环与 4 项 clean-import 通过）。
- **Knip 严检回归**：关闭通配 `exports` 后，`knip` 可能会额外报出 `packages/opencorvus` 内此前被隐藏的少量未声明入口（如测试/脚本工具或构建产物入口）或未用依赖；逐项核实真死代码 vs 真实动态入口，绝不盲删真实依赖或入口。
- **不适用项排除**：不新增功能，不改数据库 Schema，不触碰工作区并行/无关改动（`specs/README.md`、`specs/records/2026-12/README.md`、`script/video/`、`specs/artifacts/` 等）。

## 实施结果与验证证据

- **删除死代码**：共清理 **43 个**零生产引用文件（累计删除 **4,024 行**源码），含原 42 个传递不可达文件 + Knip 解除盲区后进一步暴露的废弃历史文件 `packages/opencorvus/src/scheduler/task-wait-fire-identity.ts`（同步移除 `test/compact-task-identifier.test.ts` 中对应的过期断言，清理 `browser/webpage/errors.ts` 死符号 `RenderError` 与 `browser/webpage/extract.ts` 过期注释）。
- **防线与基础组件收敛**：
  - 移除 `packages/opencorvus/package.json` 无效通配 `"exports": { "./*": "./src/*.ts" }` 并在 `knip.config.js` 显式列出全部真实入口，永久开启 `packages/opencorvus/src` 死文件守卫。
  - `hooks/index.ts` 与 `tool/run-script.ts` 统一迁移至 `@/util/process`（`Process.spawnHost` / `ProcessSupervisor` 进程组与 Job-Object 树管理），彻底移除手写 `spawn` + `taskkill`。
  - 修复 `packages/opencorvus/script/control-state-redundancy-check.ts` 5 处控制面字段漂移，并补齐 `bus_publication_owner_no_update` / `bus_publication_owner_no_delete` 不可变触发器校验。
- **核心逻辑校准**：
  - `permission/shell-scope.ts` 新增 `shellCommandAnalysis` 检测 AST `file_redirect` 写重定向；`permission/policy-rules.ts` 校准相对路径按 `workspaceRoot` + 祖先实路径解析，并禁止前缀 `allow` 规则静默放行带写重定向的 Bash 命令。
  - `sandbox/index.ts` 校准 `assertFileWriteAllowed` 相对路径按 `policy.cwd ?? policy.workspaceRoot` 解析。
  - `provider/transform.ts` 校准 `applyCaching()` 仅对跨轮恒定的 `system[0]` 施加 Anthropic `1h` TTL，对易变 `system[last]` 施加 `5m` 临时断点。
- **验证结果（全部退出 0）**：
  - `bun run check:dead-code`（8 个工作区含完整 `packages/opencorvus/src`，0 unused files / 0 unused deps / 0 unlisted binaries）
  - `bun run check:control-state-redundancy`（54 tables; 7 allowed fact classes）
  - `bun run check:control-lease-owners`（18 owners, 25 acquire sites）
  - `bun run check:package-topology`（10 workspace packages, lockfile aligned）
  - `bun run check:expert-squad-capabilities`（122 validated, 0 invalid）
  - `bun run api:routes-check`（36 files clean）、`bun run docs:check`（356 ops, 26 groups）、`bun run check:architecture-index`（20 current docs）
  - `bun run typecheck`（8/8 workspace packages + SDK imports + AI runtime + DB migrations + expert-squad types）
  - 7 组正向回归测试全部通过（57 pass / 0 fail）：`harness-round4-parity`（8/8，73 assertions）、`declarative-hooks`（4/4）、`os-sandbox`（6/6）、`compact-task-identifier`（4/4）、`harness-round2-capabilities`（7/7）、`harness-round3-closure`（5/5）、`permission-two-mode`（23/23）。

# Harness 收敛重构 Step 14：统一可逆扩展容器（`ExtensionHost`）与显式 Runtime Profiles

## Recall

- **用户原始要求**：按已批准的 [harness_refactoring_plan.md](file:///C:/Users/hengu/.gemini/antigravity/brain/d9df53d5-ea5e-403a-9479-32110f93c141/harness_refactoring_plan.md) 执行 Wave 4 收官步骤 Step 14：落地统一的可逆副作用扩展容器 `ExtensionHost`（`register(ctx) => Disposer`，支持卸载/热重载/`Instance` 销毁时按 LIFO 逆序自动清理），将 `Plugin` 与 `DeclarativeHooks` 收敛到同一套生命周期总线，并提供显式 Runtime Profiles（`cli-minimal` / `studio-full`）。
- **可观察现象与根因**：
  1. `plugin/index.ts` 的 `initialization` 状态使用 `createInstanceState(..., undefined)`，注册的 `Bus.subscribeAll` 监听器在 `Instance.dispose()` 时从未卸载；同时 `Plugin.trigger` 硬编码胶水调用 `dispatchRuntimeDeclarativeHook`，`DeclarativeHooks` 的文件缓存也不随实例生命周期回收。
  2. `project/bootstrap.ts`（`InstanceBootstrap`）无条件挂载全部 Studio 级子系统（`FileWatcher`、`Vcs`、`ProjectGC`、`WorktreeGC`、`AutomationService`、`EventService`、`ChannelSupervisor`、`TerminalProfile`、`EngineService` 与 Task/Mission 协议桥接），无法像 `dsh` 那样以极简 `cli-minimal` Profile 低开销启动纯核心运行态。
- **硬约束**：
  - 零数据库变更；默认 Runtime Profile 保持为 `studio-full`，所有现有产品与测试行为完全稳定；显式传入 `--profile cli-minimal` 或 `OPENCORVUS_RUNTIME_PROFILE=cli-minimal` 时跳过非核心 Studio 子系统。
  - `packages/opencorvus/src/runtime/extension-host.ts` 严禁依赖业务域模块（`orchestrator/*`、`engine/*`、`mission/*`、`expert-squad/*`、`scheduler/*`、`protocol/*`、`agent/*`），并纳入 `script/check/module-topology.ts` 的 `cleanImportEntrypoints` 与 `forbiddenDependencyRules`。
- **验收指标**：
  - 新增 `packages/opencorvus/src/runtime/extension-host.ts` 实现 `ExtensionHost`（`register` / `unregister` / `reload` / `dispose` / `triggerHook` / `getService` / `listExtensions` / `listServices` / `listToolProviders`，部分注册失败自动 LIFO 回滚）与 `RUNTIME_PROFILES` / `resolveRuntimeProfile`。
  - `plugin/index.ts` 通过 `ExtensionHost` 统一管理插件与 `declarative-hooks` 的注册、触发与实例销毁回收（清除 `Bus.subscribeAll` 泄漏与缓存）。
  - `project/bootstrap.ts` 按 `resolveRuntimeProfile()` 组合装配子系统，`src/index.ts` 暴露 `--profile` CLI 选项。
  - 新增正向契约测试 `packages/opencorvus/test/runtime/extension-host.test.ts`，并通过 `test/declarative-hooks.test.ts`、`test/harness-round4-parity.test.ts`、`check:module-topology -- --index`、`check:package-topology`、`check:architecture-index`、`check:dead-code`、`typecheck`。

## 影响面与改动清单

1. **新增可逆扩展容器与 Runtime Profile 契约**：
   - `packages/opencorvus/src/runtime/extension-host.ts`
   - `packages/opencorvus/script/check/module-topology.ts`
2. **收敛插件/钩子生命周期与按 Profile 装配**：
   - `packages/opencorvus/src/plugin/index.ts`
   - `packages/opencorvus/src/project/bootstrap.ts`
   - `packages/opencorvus/src/index.ts`
3. **架构文档与正向契约测试**：
   - `specs/current/architecture/04-extensions.md`
   - `specs/current/architecture/05-config.md`
   - `packages/opencorvus/test/runtime/extension-host.test.ts`

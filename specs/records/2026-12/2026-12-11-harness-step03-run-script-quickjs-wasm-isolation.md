# Harness 收敛重构 Step 03：`run_script` 收敛至跨平台低资源 QuickJS WASM 内存沙箱

## Recall

- **用户原始要求与决策**：
  - 按全量 Harness 收敛重构总计划逐个修复重要问题，每次只专注一个问题。
  - 用户明确确认本步架构取舍：**对齐 DeepSeek Harness (`dsh`) 的多 OS（Operating System，操作系统）原生低资源高体验原则**——保留默认 `sandbox.mode = "full-access"`，不对日常 `bash` / `git` / 装包 / 缓存 / 联网施加默认内核断网阻断（OS 沙箱继续作为显式可选加固能力）；而对宣称“隔离只读执行”的 `run_script` 工具，选用 **纯内存 QuickJS WASM（WebAssembly，网页汇编）沙箱**，实现 Windows、macOS、Linux 全平台一致、低资源、零宿主泄漏的诚实隔离。
- **验收指标**：
  1. **单一跨平台内存沙箱（零双轨/零子进程）**：删除 [run-script.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/tool/run-script.ts) 中基于宿主 `process.execPath` 启动子进程、写临时 `.cts` 文件、按 `sandbox.mode` 条件包装 Seatbelt/Bubblewrap、手写 stdout/stderr 协议帧的整套旧实现；统一替换为 `quickjs-emscripten-core` + `@jitl/quickjs-singlefile-cjs-release-sync` 进程内 WASM 虚拟机与 `sucrase` 纯 JS TypeScript 类型擦除。
  2. **严格最小能力面（零宿主逃逸）**：QuickJS VM 内仅注入冻结的 `tools`（仅 `read`、`glob`、`search_code`、`list`、`code_intel` 5 个只读桥接工具，每次调用经 `PermissionAuthority.authorizeAndExecute` 校验，共享 100 次上限）、冻结的 `console`（`log`/`info`/`debug` -> `Stdout:`，`warn`/`error` -> `Stderr:`）以及有界 `setTimeout`/`clearTimeout`；完全不存在 `process`、`require`、`Bun`、`fetch`、`fs`、`child_process` 或模块加载器。
  3. **低资源与可中断保障**：进程内单例复用已编译 QuickJS WASM 模块，每次执行创建独立 `QuickJSRuntime` + `QuickJSContext` 并于 `finally` 确定性释放；设置 64 MiB 内存上限、1 MiB 栈上限与 `setInterruptHandler` CPU 中断钩子，确保同步死循环（`while (true) {}`）、异步超时（`timeout_ms`）与 `ctx.abort` 均能及时终止且不泄漏宿主资源。
  4. **既有契约与架构文档一致**：保留 `Tool.define` 统一 `Truncate.output` 原件落盘预览、`RunScriptWorkerError`（`reason: "worker_result"`, `exitCode: 0`）供 Overlay UI（User Interface，用户界面）本地化展示、以及 100 次并发调用预算与错误诊断合同；同步更新 [04-extensions.md](file:///d:/myhexin-local/opencorvus/specs/current/architecture/04-extensions.md)。
- **硬约束（`AGENTS.md`）**：
  - 单一事实来源与实现，彻底移除旧子进程 worker 路径，不留 fallback 或特性开关；
  - 通用能力不绑定单一宿主（TypeScript 擦除选用纯 JS `sucrase`，QuickJS 选用通用单文件 WASM 变体，兼容开发态、`bun test`、Node.js 与 `bun build --compile` 单文件产物）；
  - 只写正向契约测试；同步保持 `bun.lock` 与 `package.json` 对齐（通过 `check:package-topology`）；保留工作区并行任务的无关改动。
- **已读资料与全仓搜索结论**：
  - 已读：`packages/opencorvus/src/tool/run-script.ts`、`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/sandbox/network-proxy.ts`、`packages/opencorvus/src/tool/bash.ts`、`packages/opencorvus/src/tool/external-directory.ts`、`packages/opencorvus/src/cli/cmd/sandbox.ts`、`packages/opencorvus/script/build.ts`、`packages/opencorvus/script/build-artifact.ts`、`packages/opencorvus/script/check/package-topology.ts`、`packages/opencorvus/package.json`、`packages/overlay/src/utils/tool.ts`、`packages/opencorvus/test/run-script-result-integrity.test.ts`、`packages/opencorvus/test/harness-round4-parity.test.ts`、`packages/opencorvus/test/os-sandbox.test.ts`、`specs/current/architecture/04-extensions.md`、`specs/current/architecture/07-panel.md`。
  - 关键发现：`packages/overlay/src/utils/tool.ts:48-62` 依赖 `RunScriptWorkerError`（`reason: "worker_result"` / `"worker_exit"`）做本地化错误标题展示，因此保留 `RunScriptWorkerError` 具名错误契约（对不可序列化返回值或未结算 Promise 返回 `reason: "worker_result", exitCode: 0`）可无侵入保持 UI 与历史回放兼容。
  - 关键发现：`packages/opencorvus/script/build.ts` 使用 `bun build --compile` 生成单文件可执行产物，采用 `@jitl/quickjs-singlefile-cjs-release-sync`（WASM 内嵌为通用模块）可避免独立 `.wasm` 文件在打包产物中的路径定位风险。

---

## 问题深度与影响面分析

1. **可观察现象**：
   - `run_script` 工具描述宣称在隔离只读沙箱中仅调用 5 个只读工具，但在默认 `sandbox.mode === "full-access"` 下或在原生 Windows（`kernelFilesystemIsolation: false`）上，实际直接启动完整宿主 `process.execPath`（Bun/Node）执行任意代码，脚本可直接调用 `require("node:fs")`、`child_process`、`fetch`、`process.env` 绕过全部只读边界与 `PermissionAuthority`。
   - 每次调用都需创建临时目录、写 `.cts` 文件、派生重型子进程、维护行协议 stdio 管道与退出排空竞争，启动开销高且跨 OS 行为不一致。
2. **直接触发点与根因**：
   - `packages/opencorvus/src/tool/run-script.ts:177-230` 以宿主子进程作为执行器，仅在 `sandboxPolicy.mode !== "full-access"` 且宿主具备 Seatbelt/Bubblewrap 时套用 OS 沙箱，无内核沙箱或默认配置下直接裸跑宿主运行时。
3. **旧路径未根治原因**：
   - 早期 PTC（Programmatic Tool Calling，编程式工具调用）实现复用宿主 `process.execPath` 降低接线成本，后续仅修补了管道排空和进程退出校验，未将执行器替换为真正与宿主隔离的内存沙箱。
4. **影响面与不适用项**：
   - 依赖与锁文件：`packages/opencorvus/package.json`（新增 `quickjs-emscripten-core`、`@jitl/quickjs-singlefile-cjs-release-sync`、`sucrase`）与根目录 `bun.lock`。
   - 源码：`packages/opencorvus/src/tool/run-script.ts`。
   - 架构文档：`specs/current/architecture/04-extensions.md`。
   - 测试：`packages/opencorvus/test/run-script-result-integrity.test.ts`（按新隔离契约更新过期的 `process.stderr.write`/`process.exit` 用例，并新增宿主逃逸阻断、同步死循环中断、内存上限保护、未结算 Promise 检测与并发 `Promise.all` RPC 测试），以及回归验证 `packages/opencorvus/test/harness-round4-parity.test.ts`、`packages/opencorvus/test/os-sandbox.test.ts`。
   - 不适用项：按用户决策不改动默认 `sandbox.mode`（保持 `"full-access"` 不破坏多 OS 日常开发与联网体验）；无数据库 Schema 变更；不改动 Overlay UI（保持 `RunScriptWorkerError` 契约兼容）。

---

## 实施方案

1. **新增低资源纯内存依赖**：
   - 在 `packages/opencorvus/package.json` 新增 `quickjs-emscripten-core`（`0.32.0`）、`@jitl/quickjs-singlefile-cjs-release-sync`（`0.32.0`）与 `sucrase`（`3.35.1`），运行 `bun install` 同步更新 `bun.lock`。
2. **重写 `packages/opencorvus/src/tool/run-script.ts` 为单一 QuickJS WASM 执行器**：
   - 编译阶段：将用户输入包装为 `(async (tools) => {\n${params.code}\n})` 后用 `sucrase.transform(..., { transforms: ["typescript"] })` 擦除 TypeScript 类型注解；语法错误直接转为 `PTC run_script failed: ...`。
   - 执行阶段：单例懒加载 `newQuickJSWASMModuleFromVariant(releaseVariant)`；每次调用新建独立 `QuickJSRuntime`（`setMemoryLimit(64 MiB)`、`setMaxStackSize(1 MiB)`、`setInterruptHandler` 检查 `aborted || timedOut || Date.now() >= deadlineAt`）与 `QuickJSContext`。
   - 宿主桥接：
     - 注入只读冻结 `tools`（`read`/`glob`/`search_code`/`list`/`code_intel`），参数与返回值通过 JSON 字符串跨 VM 边界传递，避免深层对象 handle 泄漏；每次调用累计 `rpcCount`（超 100 次立即拒绝）并经 `PermissionAuthority.authorizeAndExecute` 鉴权。
     - 注入冻结 `console`（`log`/`info`/`debug` -> `logs`；`warn`/`error` -> `stderrLogs`）与有界 `setTimeout`/`clearTimeout`（上限 256 个活动定时器，退出时统一清理并释放回调 handle）。
     - 通过 `__oc_resolve_empty` / `__oc_resolve_json` / `__oc_unserializable` / `__oc_reject` 回调接收异步结算；不可序列化返回值（如函数、循环引用）或事件循环耗尽且无挂起定时器/RPC 的未结算 Promise 抛出 `RunScriptWorkerError({ reason: "worker_result", exitCode: 0, message })`。
     - `finally` 确定性清理定时器、移除 `abort` 监听、释放未结算 deferred、销毁 `vm` 与 `runtime`，再等待挂起宿主工具 promise 结算。
3. **同步架构文档与测试**：
   - 更新 `specs/current/architecture/04-extensions.md` 第 85–99 行以准确反映 QuickJS WASM 单一隔离实现。
   - 更新 `packages/opencorvus/test/run-script-result-integrity.test.ts` 并补齐跨平台沙箱隔离正向契约测试。

---

## 验证计划

1. 聚焦单测：
   - `bun test --cwd packages/opencorvus --timeout 30000 test/run-script-result-integrity.test.ts test/harness-round4-parity.test.ts test/os-sandbox.test.ts`
2. 静态与全仓不变量检查：
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:package-topology`
   - `bun run check:module-topology`
   - `bun run check:architecture-index`

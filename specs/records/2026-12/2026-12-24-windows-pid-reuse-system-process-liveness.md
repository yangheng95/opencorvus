# Windows 跨权限 PID 复用导致过期进程归属锁死（`unknown_live`）根因修复方案

## Recall

- **用户原始要求**：持续开展真实 OpenAI（`openai/gpt-6.1-sol`）与可见桌面端 Chromium 端到端实测，定位并根治发现的真实缺陷，本轮不执行 `git commit` 与 `git push`。
- **可观察现象与实证**：
  - 在第 85 轮实测中，前序隔离后端进程（PID `3548`，`owner_process_instance_id = win32:639336463378587024`）完成 `ses_h7QtdIxyvlhMkPM0VNvA` 对话轮次后被停止，重启后的新后端进程（PID `33200`）在同一持久化数据根上运行。
  - 浏览器界面打开该会话时，`GET /browser/sessions?directory=...&sessionID=ses_h7QtdIxyvlhMkPM0VNvA` 连续在 `18:28:46.339Z`、`18:28:46.518Z` 与 `18:29:43.544Z` 返回 HTTP `400`（`NATIVE_CONTROL_UNAVAILABLE`，耗时 2–3 ms），随后在 `session_prompt_owner` 记录完全未变的情况下于 `18:29:54.829Z` 翻转为 HTTP `200 {"sessions":[]}`。
  - 在同一台 Windows 主机上对全部 385 个运行中进程实测生产函数 `observeRuntimeProcessOccurrence`，其中 **158 个进程（约 41%）** 为 `SYSTEM`、系统服务、Protected Process Light（PPL，受保护轻量进程）或高权限进程：`OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE)` 返回 `NULL`（`ERROR_ACCESS_DENIED`），随后回退 `isProcessAlive(pid)` 捕获 `EPERM` 返回 `true`，最终错误投影为 `unknown_live` 而非 `dead_or_reused`。
  - 同一主机实测 `ntdll!NtQuerySystemInformation(SystemProcessInformation = 5)`：158/158 个被 `OpenProcess` 拒绝的进程全部精确读出内核 `CreateTime`（`zeroCreateTime = 0`、`missingFromNt = 0`）；本进程与子进程计算出的 `win32:<ticks>` 与 `GetProcessTimes` 完全按 100 纳秒 tick 逐位一致；已退出但仍被外部保留 `HANDLE` 的子进程从活跃进程表中消失（返回缺失），满足保留句柄终态契约。
- **验收指标**：
  1. `observeRuntimeProcessOccurrence` 在 Windows 上对已退出但外部仍保留查询句柄的进程稳定返回 `dead_or_reused`。
  2. `observeRuntimeProcessOccurrence` 在 Windows 上对旧 PID 被系统/高权限/PPL 进程（`OpenProcess` 返回 `ERROR_ACCESS_DENIED`）复用的情况稳定返回 `dead_or_reused`，不再误判为 `unknown_live`。
  3. `observeRuntimeProcessOccurrence` 对真实存活且创建身份匹配的本进程/子进程稳定返回 `exact_live`，与既有持久化 `win32:<ticks>` 身份完全一致；底层系统调用异常或架构不受支持时 fail-closed 返回 `unknown_live`（并在 `requireProcessInstanceID` 抛出 `RuntimeProcessIdentityError`）。
  4. 单一实现、无双路径/无 fallback；聚焦正向测试、`packages/opencorvus` 类型检查、`check:architecture-index` 与端口 `15935` 真实重启端到端验证全部通过且零 console/page/HTTP 错误。
- **硬约束**：
  - 遵循 `AGENTS.md`：按共享机制横向审计所有消费方，仅修复单一权威原语 `packages/opencorvus/src/runtime/process-occurrence.ts`，禁止在 `nativeControlPeer` 或 `SessionPromptOwner` 增加兜底绕行或超时释放；禁止负向测试；不执行 `git commit` 与 `git push`。
- **已读资料与全仓搜索**：
  - `packages/opencorvus/src/runtime/process-occurrence.ts`
  - `packages/opencorvus/src/session/prompt/owner.ts`
  - `packages/opencorvus/src/server/native-control-peer.ts`
  - `packages/opencorvus/src/server/routes/browser.ts`
  - `packages/opencorvus/test/runtime/process-occurrence-evidence.test.ts`
  - `packages/opencorvus/test/server/session-prompt-cross-process-owner.test.ts`
  - `specs/records/2026-09/2026-09-18-windows-terminated-process-liveness.md`
  - `specs/current/architecture/02-data.md`、`03-control.md`、`04-extensions.md`、`task-control-plane.md`
  - 全仓搜索证实 `observeRuntimeProcessOccurrence` 为唯一跨进程物理存活权威，服务于 `SessionPromptOwner`、跨进程原生控制代理（`nativeControlPeer`：Browser/Computer/Abort）、Task/Mission 遗弃派发与启动恢复、Project/Workspace/Session 清理及父进程看门狗（`ParentWatchdog`）。

## 根因分析

1. **直接触发点**：旧后端异常退出后在 `session_prompt_owner` 留下 `owner_pid`，Windows 将该 PID 复用于无权限打开句柄的系统/服务/高权限进程期间，任意查询该会话归属的入口都会触发 `observeRuntimeProcessOccurrence`。
2. **数据与控制流根因**：
   - `windowsProcessInstanceID` 仅通过 `kernel32!OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE)` 获取句柄再调用 `GetProcessTimes` / `WaitForSingleObject`。
   - 对非同权限或 PPL 进程，`OpenProcess` 返回 `NULL`，导致 `windowsProcessInstanceID` 返回 `undefined`，控制流落入 `isProcessAlive(pid)`（`process.kill(pid, 0)`），因 `EPERM` 返回 `true`，最终输出 `unknown_live`。
   - 所有共享消费方对 `unknown_live` 必须 fail-closed 保护未知存活对端，因此会话恢复、浏览器控制列表/接管与中断请求均被锁死（`400 NATIVE_CONTROL_UNAVAILABLE` 或拒绝接管），直到该无关系统进程自行退出。
3. **旧路径（2026-09-18 修复）未根治原因**：2026-09-18 修复解决了“同权限已退出进程因外部保留查询句柄而被误判为 `exact_live`”的问题，但仍依赖需要进程访问权限的 `OpenProcess`，无法观测被高权限/系统/PPL 进程复用的 PID 创建时间。

## 方案设计

1. **替换 Windows 进程实例查询为单一内核快照权威（`packages/opencorvus/src/runtime/process-occurrence.ts`）**：
   - 删除基于 `OpenProcess` + `GetProcessTimes` + `WaitForSingleObject` 的旧实现，改用模块级惰性绑定的 `ntdll!NtQuerySystemInformation(SystemProcessInformation = 5)` 读取 64 位 Windows（`x64` / `arm64`）内核活跃进程表快照：
     - 每次查询按 `STATUS_INFO_LENGTH_MISMATCH`（`0xC0000004`）有界扩容（上限 8 次、64 MiB）并严格校验 `NextEntryOffset` 边界。
     - 遍历匹配 `UniqueProcessId`（offset 80），仅当 `NumberOfThreads > 0`（offset 4）且 `CreateTime > 0n`（offset 32）时返回 `{ kind: "live", identity: windowsProcessInstanceIDFromFiletime(createTime) }`。
     - 当快照查询返回 `STATUS_SUCCESS (0)` 且目标 PID 不存在（或线程数为 0）时返回 `{ kind: "absent" }`；`observeRuntimeProcessOccurrence` 直接投影为 `dead_or_reused`，不再退化调用可能返回 `EPERM` 的 `process.kill(pid, 0)`。
     - 当 `NtQuerySystemInformation` 调用失败、超限或处于非 64 位架构时返回 `{ kind: "failed", cause }`：`observeRuntimeProcessOccurrence` 严格 fail-closed 返回 `unknown_live`，`requireProcessInstanceID` 抛出 `RuntimeProcessIdentityError`。
2. **更新当前架构事实文档**：
   - 更新 `specs/current/architecture/02-data.md` 第 960–963 行，将 Windows 物理进程存活判据更新为内核 `SystemProcessInformation` 活跃进程表快照（校验 `NumberOfThreads > 0` 与 `CreateTime` 精确匹配），同时保留“保留句柄的已退出进程必须投影为 `dead_or_reused`”以及“查询失败时 fail-closed 为 `unknown_live`”契约。
3. **聚焦正向测试（`packages/opencorvus/test/runtime/process-occurrence-evidence.test.ts`）**：
   - 保留既有本进程 `exact_live`、非法 PID 抛出 `RuntimeProcessIdentityError` 以及 Windows 保留查询句柄的已退出子进程投影为 `dead_or_reused` 回归测试。
   - 新增 Windows 真实进程正向测试：选取当前宿主上 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE)` 返回 `NULL` 但 `process.kill(pid, 0)` 抛 `EPERM` 的真实系统/高权限进程 PID（例如 PID `4` 或任意受保护运行中进程），验证历史旧创建身份被 `observeRuntimeProcessOccurrence` 精确投影为 `dead_or_reused`。
4. **验证清单**：
   - `bun test test/runtime/process-occurrence-evidence.test.ts test/server/session-prompt-cross-process-owner.test.ts`（在 `packages/opencorvus` 下）
   - `bun run --cwd packages/opencorvus typecheck`
   - `bun run check:architecture-index`
   - 重启端口 `15935` 服务后重跑 `run-r85-verify.mjs`（确认零 console/page/HTTP 错误，含 `GET /browser/sessions` 返回 200）。

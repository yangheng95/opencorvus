# Harness Phase 5（B1）：跨平台本地 OS 级沙箱策略引擎、Fail-Closed 包装与 `doctor` 诊断

## Recall

- **用户原始要求**：补齐 OpenCorvus Harness 与 OpenAI Codex / Claude Code / DeepSeek Harness 在本地操作系统级沙箱（OS-Level Sandbox）上的核心安全能力代差。
- **问题与现状**：
  - 全仓审计发现现有 `packages/opencorvus/src/execution-capsule/` 仅面向 Linux 服务端预置 `systemd-run + runc` 容器描述符，本地开发机（macOS / Linux / Windows）仅有应用层 `full_access | ask` 权限开关，缺少轻量级同世界 OS 级沙箱与三档策略（`read-only` / `workspace-write` / `full-access`）。
- **设计方案**：
  1. 新增 `packages/opencorvus/src/sandbox/index.ts`（`Sandbox` 命名空间，单一事实来源）：
     - 三档策略契约：`read-only`、`workspace-write`、`full-access`（默认 `full-access` 保持向后兼容，支持通过 `OPENCORVUS_SANDBOX_MODE` 与 `OPENCORVUS_SANDBOX_NETWORK` 开启）；
     - 跨平台后端探测：`detectBackend()` 自动探测 macOS Seatbelt（`/usr/bin/sandbox-exec`）、Linux Bubblewrap（`bwrap`）与 Windows 进程树隔离现状（诚实上报 `kernelFilesystemIsolation: false`，绝不虚报）；
     - 精确策略生成：`buildSeatbeltProfile()` 生成 macOS SBPL 规则（默认禁写、仅放行 `workspaceRoot` 与临时目录、显式封锁 `~/.ssh`/`~/.aws`/`~/.gnupg`/`~/.kube`、默认禁网）；`buildBubblewrapArgs()` 生成 Linux `bwrap` 参数数组（`--ro-bind / /`、`--bind <workspaceRoot>`、`--tmpfs` 遮蔽敏感目录、`--unshare-net`、`--die-with-parent`）；
     - Fail-Closed 保障：当调用方请求 `read-only` 或 `workspace-write` 而当前宿主无内核沙箱后端时，明确抛出 `SandboxUnavailableError`（`code = "SANDBOX_UNAVAILABLE"`），绝不静默降级裸跑。
  2. 接入 `packages/opencorvus/src/tool/bash.ts`：在非 `full-access` 模式下通过 `Sandbox.wrapShellCommand` + `Sandbox.toPosixShellCommand` 在 `ProcessSupervisor` 之上以 `exec` 无缝替换执行，保留全部既有 `ProcessSupervisor` 进程组、退出码、流预览与取消契约。
  3. 接入 `packages/opencorvus/src/platform/capability.ts`：在 `opencorvus doctor` 输出中新增 `os_sandbox` 探测项，清晰展示本机沙箱后端与可操作修复建议。
- **验收指标**：
  1. 新增 `packages/opencorvus/test/os-sandbox.test.ts` 正向验证：Seatbelt SBPL 策略生成（`read-only`/`workspace-write`/禁网/敏感路径封锁/引号转义）、Bubblewrap 参数生成、POSIX `exec` 转义安全性、不可用宿主 Fail-Closed 抛出 `SANDBOX_UNAVAILABLE`、环境变量策略解析与 `Capability.collect(true)` 上报 `os_sandbox` 项。
  2. `check:module-topology` 与既有 capability/bash 相关测试通过。
- **硬约束**：无数据库 Schema 变更；保持默认 `full-access` 不破坏既有本地流；不触碰并行任务编辑的文件。

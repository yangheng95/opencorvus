# 多操作系统（OS）权限配置审计与根因修复方案

## Recall

- **用户原始要求**：「检查并修复多os的权限配置的问题」
- **验收指标**：
  1. 系统性覆盖 Windows（`win32`）、macOS（`darwin`）、Linux（`linux`）三个目标操作系统的权限策略、操作系统沙箱（OS Sandbox）配置、声明式 `permission_rules`、工具权限作用域、企业托管配置（Managed Config）、钩子项目信任配置（`trusted_hook_projects`）、默认 Shell 选择及 Tauri 桌面能力配置。
  2. 每个已确认缺陷均定位到数据流与控制流根因，采用单一事实来源修复，不引入 fallback（后备路径）、兼容层或影子状态。
  3. 针对全部修复编写聚焦的正向跨操作系统契约单元测试（无纯负向断言、无用户界面自动化测试），并通过定向 `bun test`、`typecheck`、架构索引与文档检查。
- **硬约束**：
  - 严格遵守 `specs/current/architecture/security-permission.md` 与 `specs/current/architecture/05-config.md` 公开契约。
  - 修改代码前先把分析与方案写入 `specs/records/2026-12/` 并同步更新 `specs/README.md` 和 `specs/records/2026-12/README.md`。
  - 保留工作区中与本任务无关的现有改动（`specs/records/2026-12/README.md` 顶部已有的并行任务条目）。
  - 禁止跳过 Git 钩子（`--no-verify`），完成后自动合入远端最新变更并推送当前分支。
- **已读资料与全仓搜索范围**：
  - 架构与历史规格：`specs/current/architecture/security-permission.md`、`specs/current/architecture/05-config.md`、`specs/records/2026-12/2026-12-18-macos-file-tree-and-shell-approval.md`、`docs/packaging.md`。
  - 权限子系统：`packages/opencorvus/src/permission/{mode,authority,authority-policy,authority-execution,authority-ledger,invocation,policy-rules,shell-scope,powershell-ast,ledger-facts,pending-projection}.ts`。
  - 沙箱子系统：`packages/opencorvus/src/sandbox/{mode,index,network-proxy,bwrap-proxy-bridge}.ts`。
  - 配置与钩子子系统：`packages/opencorvus/src/config/{config,public,schema,core,project,paths,overlay,effective,global,parse,read,file,generation,project-write,global-write,candidate-validation}.ts`、`packages/opencorvus/src/hooks/index.ts`、`packages/opencorvus/src/capability/rules.ts`。
  - 工具、Shell 与路径原语：`packages/opencorvus/src/tool/{bash,external-directory,write,edit,apply_patch,read,webfetch}.ts`、`packages/opencorvus/src/shell/{shell,persistent-shell}.ts`、`packages/opencorvus/src/shell/process-supervisor/{windows-spawn,posix-spawn}.ts`、`packages/opencorvus/src/util/filesystem.ts`、`packages/opencorvus/src/global/index.ts`、`packages/opencorvus/src/execution-capsule/oci-task-container.ts`、`packages/opencorvus/src/computer-use/backend.ts`。
  - 桌面端与用户界面（UI）：`packages/overlay/src-tauri/{tauri.conf.json,tauri.macos.conf.json,capabilities/default.json,capabilities/browser-preview-live.json,gen/schemas/acl-manifests.json,src/notification.rs}`、`packages/overlay/src/{native-menu.tsx,services/command-menu-surface.tsx,services/clipboard-api-key-prompt.ts,services/tauri-transport.ts,components/settings/PermissionsPanel.tsx,components/settings/BrowserComputerPanel.tsx}`。
  - 全仓搜索：`CapabilityRules`、`managedDir`/`managedConfigDir`/`systemManagedConfigDir`、`normalizeExecutableName`、`assertFileWriteAllowed`/`resolveCanonicalPathSync`/`collectSensitiveTargets`、`wrapShellCommand`/`windowsSandboxProfile`/`detectBackend`、`isWorkspaceAutoAdmitted`/`degradedShellOnHost`、`ConfigPaths.discovery`、`@tauri-apps/`。
- **委托记录**：无（未委托子代理）。

## 问题深度分析与影响面

### 缺陷 1：`workspace_auto` 在缺少内核沙箱的 Linux（无 `bwrap`）或 `sandbox.mode: "full-access"` 下静默放行无隔离的变更型 Shell 命令

- **可观察现象**：在未安装 `bubblewrap`（`bwrap`）的 Linux 主机（如容器或精简发行版）或未提供 `sandbox-exec` 的主机上，配置 `permission_mode: "workspace_auto"`（未显式设置 `sandbox.mode` 或 `security_preset`）时，非只读的 `safety_tier: "standard"` Shell 命令（如 `mkdir`、`mv`、修改工作区外文件）无需人工审批即可直接在无文件系统隔离的宿主机上执行；同样在任意操作系统上组合 `permission_mode: "workspace_auto"` 与 `sandbox.mode: "full-access"` 时也会绕过审批。
- **直接触发点**：`packages/opencorvus/src/permission/authority-policy.ts` 的 `isWorkspaceAutoAdmitted`（第 117–125 行）。
- **数据/控制流根因**：
  1. 无本地沙箱后端时，`Sandbox.detectBackend()` 返回 `backend: "none"`，`Sandbox.resolvePolicy()` 默认将 `mode` 回退为 `"full-access"`。
  2. `Sandbox.describeEnforcement()` 在 `policy.mode === "full-access"` 时将 `shellFilesystemEnforcement` 设为 `"unconfined"`，同时将 `degradedShellOnHost` 保持为 `false`。
  3. `isWorkspaceAutoAdmitted` 仅判断 `!enforcement.degradedShellOnHost`，导致 `shellFilesystemEnforcement === "unconfined"` 在 `full-access` 下被误判为“具备内核隔离”，违背 `specs/current/architecture/security-permission.md` 第 9 行明文契约（"`standard` only when OS kernel filesystem isolation is active"）。
- **旧路径未根治原因**：旧代码把 Windows `workspace-write` 降级场景（`degradedShellOnHost: true`）当作“无内核隔离”的唯一标志，遗漏了 `full-access`（包含 Linux 无 `bwrap` 默认回退与显式配置）同样处于 `shellFilesystemEnforcement: "unconfined"` 的事实。
- **影响面与风险**：仅影响 `isWorkspaceAutoAdmitted` 中 `bash` + `safety_tier: "standard"` 分支；macOS `seatbelt`（`kernel-workspace-write`/`kernel-read-only`）、Linux `bubblewrap`（`kernel-workspace-write`/`kernel-read-only`）与 Windows `read-only`（`kernel-read-only` 低完整性级别）均保持自动放行；Windows `workspace-write`、Linux `none` 与显式 `sandbox.mode: "full-access"` 统一暂停等待审批。

### 缺陷 2：OS Sandbox 路径配置跨平台失真（`~`/`~/`/`~\` 未展开、相对路径错锚 `process.cwd()`、Windows 挂载路径与 `\\?\` 漏归一、未创建目标的符号链接祖先漏解析）

- **可观察现象**：
  1. 用户在 `sandbox.denied_sensitive_subpaths` 配置 `~/.secrets` 或 `~\.secrets` 时：macOS Seatbelt 原样输出 `(deny file-read* (subpath "~/.secrets"))`（Seatbelt 不展开 `~`，规则完全失效）；Linux Bubblewrap 调用 `exists("~/.secrets")` 返回 `false` 并静默跳过掩码；Windows `assertFileWriteAllowed` 将其按 `process.cwd()` 解析为 `<cwd>\~\.secrets` 而放行真实主目录写入。
  2. 用户在 `sandbox.extra_writable_paths` 配置 `~/shared`、`~\shared` 或工作区相对路径 `../shared` 时，相对路径按 `process.cwd()`（在 Tauri 桌面端或服务端通常不是当前项目目录）而非 `policy.workspaceRoot` 解析，导致三端行为错乱。
  3. `defaultSensitivePaths()` 默认取 `os.homedir()` 而非 `Global.Path.home`（忽略 `OPENCORVUS_TEST_HOME`），且在 Windows 上传入 POSIX 风格 `homeDir`（如 `/Users/alice`）时混入反斜杠。
  4. `resolveCanonicalPathSync` 在 Windows 上未调用 `Filesystem.windowsPath`（`/c/repo/file` 与 `/mnt/c/repo/file` 被解析成 `<drive>:\c\repo\file`）且未剥离 `fs.realpathSync.native` 可能返回的 `\\?\` 扩展长度前缀。
  5. `collectSensitiveTargets` 直接对叶子路径调用 `fs.realpathSync.native`，当敏感目标尚不存在但位于符号链接祖先下（如 macOS `/var` → `/private/var` 或符号链接主目录）时抛出 `ENOENT`，导致 Seatbelt/Bubblewrap 漏拦截真实物理路径。
  6. `packages/opencorvus/src/tool/bash.ts:478` 在降级宿主机（如 Windows `workspace-write`）校验静态重定向写目标时直接调用 `path.resolve(cwd, rawTarget)`，未展开 `~`/`~/`/`~\` 且未转换 Git Bash/Cygwin/WSL 挂载路径；`shell-scope.ts:573` 在 Windows POSIX 解析中未将 `NUL` / `\\.\NUL` 识别为空设备。
- **根因**：`packages/opencorvus/src/sandbox/index.ts` 中 `assertFileWriteAllowed`、`resolvedProtectedWorkspacePaths`、`collectSensitiveTargets`、`buildSeatbeltProfile`、`buildBubblewrapArgs`、`policyFingerprint` 各自零散调用 `path.resolve` / `resolveCanonicalPathSync`，缺少单一的跨平台沙箱配置路径解析原语。
- **影响面与风险**：统一抽取单一路径解析原语后，需保证在 Windows 上运行针对 macOS/Linux 生成的合成 POSIX 路径（如 `/repo/my-app`、`/Users/alice/.ssh`）单元测试时，识别合成 POSIX 绝对路径（非 Git Bash/WSL/Cygwin 挂载）并保留 POSIX 语义，不破坏 `test/os-sandbox.test.ts` 与 `test/round32-sandbox-rewind-hardening.test.ts`。

### 缺陷 3：声明式 `permission_rules` 跨平台路径与命令绕过缺陷

- **可观察现象**：
  1. `matchesResolvedPathRule`（`packages/opencorvus/src/permission/policy-rules.ts:191-196`）仅处理 `~/`，遗漏 Windows `~\` 与裸 `~`，直接读取 `os.homedir()` 而非 `Global.Path.home`，且未同时比对主目录的规范真实路径（在符号链接主目录或 macOS `/var` → `/private/var` 场景下可能失配）。
  2. `resolveTargetPathCandidates` 未调用 `Filesystem.windowsPath` 与 `Filesystem.normalizeWindowsPath`；在 Windows 上调用工作区内 `read({ filePath: "/c/repo/.env" })` 时，因无权限描述符而直接进入 `authority-execution.ts:377` 的 `deny` 规则检查，原始 `/c/repo/.env` 被解析为 `<drive>:\c\repo\.env`，从而绕过 `Read(.env)` 或 `Read(secrets/**)` 拒绝规则。
  3. `evaluateBashRules` 直接按原始 `inv.executable` 匹配 `Bash(...)` 规则，导致 Windows 下的 `git.exe push --force`、`C:\Program Files\Git\bin\git.exe push` 或 macOS/Linux 下的 `/usr/bin/rm -rf /` 绕过 `permission_rules.deny` / `ask`（例如 `Bash(git push:*)`、`Bash(rm -rf:*)`），且 Windows 上 `git.exe status` 无法命中 `Bash(git status:*)` 允许规则。
  4. `unwrapCommandWrappers`（`packages/opencorvus/src/permission/shell-scope.ts:91-141`）仅字面比较 `current[0] === "env"` 和 `"command"`，遗漏 `/usr/bin/env rm -rf /`、`env.exe rm -rf /` 等路径或后缀变体。
- **根因**：`shell-scope.ts` 中已有的 `normalizeExecutableName` 未复用到 `unwrapCommandWrappers` 与 `policy-rules.ts`；路径候选构建未接入 `Filesystem.windowsPath` / `Global.Path.home`。
- **安全边界**：`deny` / `ask` 规则对所有路径前缀和可执行后缀（`.exe`/`.cmd`/`.bat`/`.ps1`）做规范化以杜绝绕过；`allow` 规则仅在可执行名不含目录分隔符时剥离后缀（如 `git.exe status` → `git status`），绝不将带目录路径的 `/tmp/evil/git status` 剥离成 `git status` 放行。

### 缺陷 4：权限描述符与外部目录检查在 Windows 下与文件工具的路径规范化分裂

- **可观察现象**：`write.ts`、`edit.ts`、`apply_patch.ts`、`read.ts` 与 `pathsInsideWorkspace`（`invocation.ts:48`）均通过 `Filesystem.windowsPath` 将 Git Bash `/c/...` 与 WSL `/mnt/c/...` 转为原生 Windows 路径，而 `canonicalPath`（`packages/opencorvus/src/permission/invocation.ts:193-209`）与 `resolveThroughExistingAncestor`（`packages/opencorvus/src/tool/external-directory.ts:34-48`）未调用 `Filesystem.windowsPath` 且未剥离 `\\?\`。结果同一工作区内文件 `/c/repo/src/a.ts` 在 `permissionDescriptor` 中落到错误盘符，触发误报外部读取、拒绝 `workspace_auto` 放行并生成错误 `grant_pattern`/`fingerprint`。
- **根因**：两处独立实现 `realpath` 祖先回溯时未接入 `Filesystem.windowsPath` 与 `Filesystem.normalizeWindowsPath`。

### 缺陷 5：企业托管配置目录静态冻结、Windows `PROGRAMDATA` 大小写及配置路径大小写比较与 `{file:~\...}` 替换缺陷

- **可观察现象**：
  1. `packages/opencorvus/src/config/schema.ts:83` 在模块加载时求值冻结 `export const managedDir = managedConfigDir()`，`packages/opencorvus/src/config/project.ts:192` 读取该冻结常量而非调用 `managedConfigDir()`，且 `projectSourcesAreCurrent` 未核对托管目录变更。
  2. `systemManagedConfigDir()` 在 Windows 上仅读取 `process.env.ProgramData`，遗漏 Git Bash / MSYS / 跨平台环境中常见的大写 `PROGRAMDATA`，且使用宿主 `path.join` 而非 `path.win32.join`，无法跨平台确定性求值与测试。
  3. `config/paths.ts:57`（`assertCanonicalProject`）及 `config/project.ts:41, 47, 133, 134` 使用大小写敏感字符串比较（`Filesystem.resolve(a) === Filesystem.resolve(b)` 或裸 `===`），违背 `specs/current/architecture/05-config.md` 第 34 行要求（必须使用 `Filesystem.normalizeForCompare`），在 Windows 盘符或目录大小写不同时可能误抛 `NonCanonicalConfigFileError` 或破坏项目/全局覆盖匹配；`project.ts:130` 的 `dir.endsWith(".opencorvus")` 也会误匹配形如 `foo.opencorvus` 的目录名。
  4. `config/paths.ts:177` 的 `{file:...}` 替换仅展开 `~/`，遗漏 Windows `~\`、裸 `~`、`Global.Path.home` 与 `Filesystem.windowsPath`。
- **根因**：托管目录被过早物化为模块常量；配置路径比较未统一到 `Filesystem.normalizeForCompare(Filesystem.resolve(...))`。

### 缺陷 6：`trusted_hook_projects` 与 Hook `cwd` 忽略 `~`/`~\` 主目录前缀

- **可观察现象**：用户在全局配置中写入 `trusted_hook_projects: ["~/work/repo"]` 或 `["~\\work\\repo"]` 时，`DeclarativeHooks.isProjectTrusted`（`packages/opencorvus/src/hooks/index.ts:71-84`）将其按 `process.cwd()` 解析而永远无法匹配真实项目；Hook 条目中的 `cwd: "~/scripts"` / `~\\scripts` / `/c/scripts` 同样未展开或转换。
- **根因**：`canonicalProjectKey` 与 `executeHookCommand` 未先通过 `Global.Path.home` 展开主目录前缀及应用 `Filesystem.windowsPath`。

### 缺陷 7：`Shell.fromEnv` 在 Windows 上未识别无 `.exe` 后缀的 `powershell` / `pwsh` / `cmd`

- **可观察现象**：`packages/opencorvus/src/shell/shell.ts:452-459` 仅检查 `powershell.exe` / `pwsh.exe` / `cmd.exe`，若环境变量 `SHELL=pwsh`、`SHELL=powershell` 或 `SHELL=cmd`（无 `.exe` 后缀）会穿透过滤（同文件第 428 行 `isBlacklistedShell` 已做 `.replace(/\.exe$/i, "")`）。
- **修复**：在 `Shell.fromEnv` 的 `win32` 分支中同样剥离尾部 `.exe` 后比较。

### 明确排除项（经审计确认无多操作系统缺陷）

- **Tauri 桌面能力配置**（`packages/overlay/src-tauri/capabilities/default.json`、`browser-preview-live.json` 与 `gen/schemas/acl-manifests.json`）：逐一核对前端全部 `@tauri-apps/api/*` 与 `@tauri-apps/plugin-*` 调用（`native-menu.tsx`、`command-menu-surface.tsx`、`clipboard-api-key-prompt.ts`、`tauri-transport.ts`），所需权限均已包含在无平台限定的默认 capability 清单中。
- **前端权限设置面板**（`packages/overlay/src/components/settings/PermissionsPanel.tsx`）：完全通过服务端 API 读写，与操作系统无关，无需界面改动。
- **能力可见性规则**（`packages/opencorvus/src/capability/rules.ts`）：仅负责工具可见性投影（非操作员授权/沙箱边界），现有测试 `test/capability/rules.test.ts` 已明确锁定 `os.homedir()` 与分隔符字面保留契约，不作越界修改。
- **Linux OCI 容器执行胶囊**（`packages/opencorvus/src/execution-capsule/oci-task-container.ts`）：明确检查 POSIX UID/GID 并在非 POSIX 平台抛出 `OciTaskContainerUnavailableError`，边界清晰。

## 实施方案

1. **沙箱与 Bash 重定向路径统一**（`packages/opencorvus/src/sandbox/index.ts`、`packages/opencorvus/src/tool/bash.ts`）：
   - `resolveCanonicalPathSync` 在 `win32` 上先经 `Filesystem.windowsPath` 转换挂载与 `\\?\`，再对解析结果应用 `Filesystem.normalizeWindowsPath`。
   - 新增单一原语 `resolveSandboxConfiguredPath(rawPath, { workspaceRoot, homeDir })`：展开 `~`/`~/`/`~\`（默认 `Global.Path.home`）、相对路径锚定到 `workspaceRoot`、保留跨平台单测中的合成 POSIX 绝对路径，并在 `defaultSensitivePaths`、`resolvedProtectedWorkspacePaths`、`collectSensitiveTargets`、`assertFileWriteAllowed`、`buildSeatbeltProfile`、`buildBubblewrapArgs`、`policyFingerprint` 中统一使用；`collectSensitiveTargets` 通过 `resolveCanonicalPathSync` 解析未创建目标的符号链接祖先。
   - `tool/bash.ts` 校验静态重定向目标前先展开 `~`/`~/`/`~\`（按 `Global.Path.home`）并应用 `Filesystem.windowsPath`。
2. **权限策略、规则匹配与作用域规范化**（`packages/opencorvus/src/permission/authority-policy.ts`、`packages/opencorvus/src/permission/shell-scope.ts`、`packages/opencorvus/src/permission/policy-rules.ts`、`packages/opencorvus/src/permission/invocation.ts`、`packages/opencorvus/src/tool/external-directory.ts`）：
   - `isWorkspaceAutoAdmitted` 改为检查 `enforcement.shellFilesystemEnforcement !== "unconfined"`。
   - 导出 `normalizeExecutableName`，用于 `unwrapCommandWrappers`（支持 `/usr/bin/env`、`env.exe`）与 `evaluateBashRules`（`deny`/`ask` 匹配原命令与可执行规范化变体；`allow` 仅对无路径分隔符的裸可执行名做扩展名规范化）；在 `shell-scope.ts` 的 POSIX 重定向提取中于 `win32` 忽略 `NUL` / `\\.\NUL` 空设备。
   - `policy-rules.ts` 的路径规则展开 `~`/`~/`/`~\`（基于 `Global.Path.home`，并同时兼容规范真实主目录），路径目标和规则均经 `Filesystem.windowsPath` + `Filesystem.normalizeWindowsPath` 归一。
   - `invocation.ts` 的 `canonicalPath` 与 `tool/external-directory.ts` 的 `resolveThroughExistingAncestor` 统一接入 `Filesystem.windowsPath` 与 `Filesystem.normalizeWindowsPath`。
3. **配置与 Hook 多操作系统修复**（`packages/opencorvus/src/config/schema.ts`、`packages/opencorvus/src/config/project.ts`、`packages/opencorvus/src/config/paths.ts`、`packages/opencorvus/src/hooks/index.ts`、`packages/opencorvus/src/shell/shell.ts`）：
   - 删除冻结常量 `managedDir`，将 `managedConfigDir` 参数化（支持 `platform`/`env`，兼容 `ProgramData` 与 `PROGRAMDATA` 并使用 `path.win32.join`），在 `project.ts` 动态调用 `managedConfigDir()` 并在 `projectSourcesAreCurrent` 校验其不变性。
   - `project.ts` 与 `paths.ts` 中全部配置路径等价比较统一使用 `Filesystem.normalizeForCompare(Filesystem.resolve(...))`；`isProjectResourceDir` 使用 `path.basename(Filesystem.resolve(dir)) === ".opencorvus"`；`{file:...}` 替换统一使用 `Filesystem.windowsPath(Filesystem.expandHomePrefix(..., Global.Path.home))`。
   - `hooks/index.ts` 的 `canonicalProjectKey` 与 `cwd` 展开 `~`/`~/`/`~\`（按 `Global.Path.home`）并应用 `Filesystem.windowsPath`。
   - `Shell.fromEnv` 在 `win32` 上剥离尾部 `.exe` 后过滤 `powershell`/`pwsh`/`cmd`。
4. **测试与验证**：
   - 新增 `packages/opencorvus/test/security/multi-os-permission-config.test.ts` 覆盖上述全部跨平台正向契约。
   - 运行定向 `bun test`、TypeScript 类型检查（`bun run --cwd packages/opencorvus typecheck`）、架构索引与文档检查（`bun run check:architecture-index`、`bun run docs:check`）。

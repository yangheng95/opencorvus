# macOS Hardened Runtime 引擎授权清单与签名后运行验收根因修复方案

## 1. Recall

### 1.1 用户原始要求

用户贴出了 macOS 上 `OpenCorvus.app`（`0.3.16` 正式版）启动后端 sidecar（伴生进程）失败的真实运行日志，要求定位并解决该启动崩溃：

```text
[1798597881] 78823-1798597876932-1 Health: managed backend exited: exit status: 1
managed backend captured output:
ReferenceError: SharedArrayBuffer is not defined
    at <anonymous> (/$bunfs/root/opencorvus:173834:59)
    at <anonymous> (/$bunfs/root/opencorvus:69:15)
    at <anonymous> (/$bunfs/root/opencorvus:173853:13)
    at <anonymous> (/$bunfs/root/opencorvus:69:15)
    at <anonymous> (/$bunfs/root/opencorvus:174073:18)
    at <anonymous> (/$bunfs/root/opencorvus:69:15)
    at <anonymous> (/$bunfs/root/opencorvus:174316:17)
    at <anonymous> (/$bunfs/root/opencorvus:69:15)
    at <anonymous> (/$bunfs/root/opencorvus:174845:15)
    at <anonymous> (/$bunfs/root/opencorvus:69:15)
sidecar log: /Users/TA260820004002/Library/Application Support/opencorvus/log/sidecar-process_78823_1798597880020_0_0.log
recovery: Stopped
```

> 注：日志顶部另有两条历史记录（`[1793451622]` = `2026-10-31`、`[1797776723]` = `2026-12-20`），最新一次 `[1798597881]`（`2026-12-30T10:31:21+08:00`）是刚发布的 `0.3.16` 正式版在 macOS 上的确定性崩溃回归。

### 1.2 验收指标

1. 仓库存在唯一权威的 macOS 引擎 Hardened Runtime（强化运行时）授权清单 `script/macos-engine-entitlements.plist`，仅授予 Bun 编译产物 `opencorvus` 与内嵌 Node.js 引擎 `browser-runtime-node/node` 必需且兼容 Apple Notarization（公证）的 3 项最小授权：
   - `com.apple.security.cs.allow-jit`
   - `com.apple.security.cs.allow-unsigned-executable-memory`
   - `com.apple.security.cs.disable-library-validation`
   不授予 `com.apple.security.get-task-allow` 或 `com.apple.security.cs.disable-executable-page-protection`；非引擎可执行文件（`OpenCorvus.app` 宿主 `opencorvus-overlay`、`rg`、`opencorvus-project-index`、`officecli`、`spawn-helper`）及所有 `.node`/`.dylib` 共享库保持无放宽授权的纯净 Hardened Runtime。
2. 移除未定义且未落盘的影子环境变量 `OPENCORVUS_MACOS_JIT_ENTITLEMENTS`，所有 macOS 签名入口统一读取 `MACOS_ENGINE_ENTITLEMENTS_PATH`。
3. `script/macos-codesign.ts` 的 `verifyMachO()` 与 `verifyMachOSlice()` 在要求引擎授权时通过 `codesign --display --entitlements - --xml --arch <arch> <file>` 逐架构切片核验所有必需授权键均为 `<true/>`，缺失或为 `<false/>` 时明确抛错。
4. 全部生产打包与验证入口均在 macOS Hardened Runtime 签名**之后**执行真实运行验证：
   - `packages/opencorvus/script/build.ts`：原生宿主构建先执行签名/收口（`overlay-server` 执行完整 `finalizeWorkArtifactPackage`，`cli` 在 macOS 执行 `signWorkArtifactBinaries`），再运行 `script/check-packaged-first-run.ts`，最后生成 `.opencorvus-overlay-payload.stamp`；`packages/overlay/script/build.ts` 与 `packages/overlay/script/build-overlay.ts` 改为只读校验 `verifyWorkArtifactTargetPackageManifest`，不再在 `check-packaged-first-run.ts` 之后重复重签改写已验字节。
   - `script/check-packaged-first-run.ts`：除验证已签名 `opencorvus` 启动、重启持久化、`/file` 路由（POSIX 上实际通过 `koffi.node` `dlopen()` 调用 `realpath`）与本地插件加载外，同步验证同包已签名 `browser-runtime-node/node` 可正常构造 `SharedArrayBuffer`。
   - `script/package-native-binary.ts`：`finalizeNativeBinaryArtifact()` 调整为 `sign -> smoke -> writeManifest -> writeStamp -> verify`；`Browser Runtime Node.js` 冒烟命令验证 `SharedArrayBuffer`；`verifyNativeBinaryArchive()` 对解压后的 `.tar.gz` 产物同样执行 `verifyNativeBinaryRuntimeSmoke()`。
5. 新增聚焦的正向契约单元测试覆盖 plist 解析与校验、引擎/非引擎签名目标划分、`codesign` 参数构造、缺失/假值授权错误契约、`SharedArrayBuffer` 冒烟命令及 `sign -> smoke -> manifest -> stamp -> verify` 顺序，且通过仓内检查（`bun test script/package-native-binary.test.ts`、`script/package-gui-installer-matrix.test.ts`、`bun run check:release-mutation-topology`、`bun run check:architecture-index`、相关 typecheck）。
6. 明确说明本机为 Windows 宿主，无法原生执行 macOS `codesign` / Mach-O 运行，真实 macOS 验收需在 macOS CI（Continuous Integration，持续集成）或发布流（如授权后发布 `0.3.17`）完成。

### 1.3 硬约束（`AGENTS.md`）

- 先将完整根因分析与方案落盘到 `specs/records/2026-12/` 再改代码，并同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`。
- 单一事实来源，禁止 fallback（后备路径）、影子环境变量或过渡兼容层。
- 仅编写正向契约测试（含明确错误映射契约），不编写无意义的负向断言测试或任何 UI 自动化测试。
- 共享主工作目录当前存在其他并行任务的未提交改动；只修改并提交本任务文件，不触碰、不覆盖任何无关工作区文件，不使用 `git reset`/`git clean`/`--no-verify`。
- 提交后自动拉取合并并推送至 `origin/main`；不未经授权自动触发新的 `0.3.17` Release 或外部发布工作流。

### 1.4 已读资料与全仓搜索结果

- 已读取源码与配置：
  - `script/macos-codesign.ts`
  - `packages/opencorvus/script/finalize-work-artifact-package.ts`
  - `packages/opencorvus/script/build.ts`
  - `packages/opencorvus/script/build-artifact.ts`
  - `packages/opencorvus/script/build-targets.ts`
  - `packages/opencorvus/script/runtime-executable-contract.ts`
  - `packages/opencorvus/script/prepare-work-artifact-runtime.ts`
  - `packages/opencorvus/src/work-artifact/runtime/package-manifest.ts`
  - `packages/opencorvus/src/util/filesystem.ts`
  - `packages/overlay/script/build.ts`
  - `packages/overlay/script/build-overlay.ts`
  - `packages/overlay/script/dmg-bundler.ts`
  - `packages/overlay/src-tauri/tauri.conf.json`、`tauri.macos.conf.json`、`build.rs`
  - `script/package-native-binary.ts`、`script/package-native-binary.test.ts`
  - `script/package-linux-binary.ts`、`script/package-gui-installer-matrix.ts`、`script/package-gui-installer-matrix.test.ts`
  - `script/check-packaged-first-run.ts`、`script/package-local.ts`、`script/check-release-mutation-topology.ts`
  - `.github/workflows/build.yml`、`.github/workflows/package-overlay.yml`、`.github/workflows/test.yml`
  - `git show 3b7cfb6be` 及 `0.3.16` GitHub Actions 运行 `52607975185` 的 `overlay (darwin-arm64)`（`162791782485`）与 `cli (darwin-arm64)`（`162791782151`）日志。
- 全仓 `git grep` 确认：
  - `OPENCORVUS_MACOS_JIT_ENTITLEMENTS` 仅出现于 `packages/opencorvus/script/finalize-work-artifact-package.ts:44`，全仓及所有 GitHub Actions workflow 均从未设置，且仓库内不存在任何 entitlements `.plist` 文件。
  - `verifyMachO` 仅有两个调用点：`script/macos-codesign.ts:127` 与 `packages/overlay/script/dmg-bundler.ts:94`。
  - `verifyNativeBinaryArchive` 仅有两个调用点：`script/package-native-binary.ts:473` 与 `script/package-linux-binary.ts:316`。
  - `check-packaged-first-run.ts` 仅有一个调用点：`packages/opencorvus/script/build.ts:395`。
- 权威文档核对：
  - Apple Hardened Runtime 文档确认 JavaScript JIT 需 `com.apple.security.cs.allow-jit`、无 `MAP_JIT` 可执行页/FFI（Foreign Function Interface，外部函数接口）跳板需 `com.apple.security.cs.allow-unsigned-executable-memory`、加载第三方或无 Team ID 的 ad-hoc 签名 `.node`/`.dylib` 需 `com.apple.security.cs.disable-library-validation`。
  - macOS 13–15 `codesign --display --entitlements - --xml --arch <arch> <file>` 为现代非弃用 XML 授权读取命令。

---

## 2. 问题深度与影响面分析

### 2.1 可观察现象

- 用户在 macOS 上启动 `OpenCorvus.app`（`0.3.16`）时，Rust Tauri 宿主 `opencorvus-overlay` 正常启动并解包内嵌后端，但托管的 `opencorvus` 进程启动即以退出码 `1` 崩溃，标准错误输出 `ReferenceError: SharedArrayBuffer is not defined`，堆栈位于 Bun 单文件编译产物 `/$bunfs/root/opencorvus:173834:59`。

### 2.2 直接触发点

- 随 `0.3.16` 首次发布的提交 `3b7cfb6be`（`fix(server,packaging): tighten default CORS/stream origin policy and unify macOS Hardened Runtime signing & min version 13.0 (F-87, F-89)`）将 macOS 签名从原先无 Hardened Runtime 的 `codesign --force --sign - <file>` 切换为对所有 Mach-O 启用 `--options runtime`（Hardened Runtime），同时在 `packages/opencorvus/script/finalize-work-artifact-package.ts:44` 将引擎授权路径写为 `env.OPENCORVUS_MACOS_JIT_ENTITLEMENTS`。

### 2.3 数据与控制流根因（三联缺陷）

1. **缺陷 A（核心根因）：Bun 与 Node.js 引擎启用 Hardened Runtime 却无任何 entitlements**
   - `OPENCORVUS_MACOS_JIT_ENTITLEMENTS` 从未定义、仓库无 plist 文件，导致 `0.3.16` CI（运行 `52607975185`）对 `opencorvus`（Bun 1.4.3 / JavaScriptCore）和 `browser-runtime-node/node`（Node.js / V8）均以 `--options runtime` 零授权签名。
   - 缺少 `com.apple.security.cs.allow-jit` 时，macOS Hardened Runtime 禁止 `MAP_JIT` 可执行页，Bun 的 JavaScriptCore 在无 JIT 模式下禁用 `SharedArrayBuffer`，应用启动期即抛出 `ReferenceError: SharedArrayBuffer is not defined`；Node.js / V8 同样受影响。
   - 缺少 `com.apple.security.cs.allow-unsigned-executable-memory` 时，WebAssembly/V8/JSC 回退路径及 `koffi.node` 动态 FFI 跳板无法分配可执行内存。
   - 缺少 `com.apple.security.cs.disable-library-validation` 时，Hardened Runtime 默认开启 Library Validation；在当前 `tauri.macos.conf.json` 使用 ad-hoc 签名（`"signingIdentity": "-"`，无 Team Identifier）以及未来加载外部/插件原生模块场景下，macOS 拒绝 `dlopen()` 包内全部 8 个 `.node`/`.dylib` 原生模块（`koffi.node`、`watcher.node`、`sharp-darwin-*.node`、`libvips-cpp.*.dylib`、`pty.node`、`cua_driver_node_runtime.node`、`libcua_driver_sdk.dylib`、`uniffi-runtime-napi.darwin-*.node`）。
2. **缺陷 B（签名检验盲区）：`verifyMachO()` 未核验实际嵌入的 entitlements**
   - `script/macos-codesign.ts` 仅检查签名有效性、架构、`minos`、`flags=runtime` 与签名身份，从未调用 `codesign --display --entitlements - --xml --arch <arch>` 验证引擎二进制确已写入必需授权。
3. **缺陷 C（验收时序倒置）：Overlay、CLI 与 PR CI 全链路都在签名前运行可执行验证，签后从未执行引擎**
   - `0.3.16` 运行 `52607975185` 实证日志：
     - `overlay (darwin-arm64)` 先在 `packages/opencorvus/script/build.ts` 内对**未签名** `opencorvus` 运行 `first-run conversation check`（`20:45:01Z–20:45:13Z`），随后才在 `packages/overlay/script/build.ts` 调用 `finalizeWorkArtifactPackage()` 启用 Hardened Runtime 签名（`20:45:20Z–20:45:25Z`），签后零执行。
     - `cli (darwin-arm64)` 同样在 `build.ts` 内签前跑 `first-run`，随后 `script/package-native-binary.ts` 的 `finalizeNativeBinaryArtifact()` 先 `smoke()` 后 `sign()`，且 `verifyNativeBinaryArchive()` 只验证了 `officecli` profile，从未运行签名后的 `opencorvus` 或 `browser-runtime-node/node`。
     - `.github/workflows/test.yml` 的 macOS 作业直接调用 `bun run --cwd packages/opencorvus build --overlay-server --single`，此前完全不签名，因此 PR CI 也未覆盖 Hardened Runtime 下的 `opencorvus` 启动与 `koffi.node` 加载。

### 2.4 旧路径未根治原因

- `3b7cfb6be` 预留了 `OPENCORVUS_MACOS_JIT_ENTITLEMENTS` 占位环境变量，但既未提供仓库内默认 plist，也未在 `verifyMachO()` 强制校验，更未将 `check-packaged-first-run.ts` 与 CLI `smoke()` 移到签名之后，导致所有 macOS 构建绿灯放行了不可启动的零授权二进制。

### 2.5 横向影响面与边界核查

- **生产入口（全量覆盖）**：
  1. `packages/opencorvus/script/build.ts`（同时服务 `test.yml`、`packages/overlay/script/build.ts`、`packages/overlay/script/build-overlay.ts`、`script/package-native-binary.ts`、`script/package-linux-binary.ts`）。
  2. `packages/overlay/script/build.ts` 与 `packages/overlay/script/build-overlay.ts`（桌面端正式与本地打包）。
  3. `script/package-native-binary.ts`（macOS / Linux / Windows CLI 原生压缩包，含 `darwin-x64-baseline`）。
  4. `packages/opencorvus/script/prepare-work-artifact-runtime.ts`（仅 `office-runtime` 闭包，仅含 `officecli`，保持纯净 Hardened Runtime，无需引擎授权）。
  5. `packages/overlay/script/dmg-bundler.ts`（验证 `OpenCorvus.app` 及其主可执行文件 `opencorvus-overlay`，保持纯净 Hardened Runtime，适配 `verifyMachO` 选项对象签名）。
  6. `script/package-linux-binary.ts`（Linux x64 打包，同步传入 `expectedVersion` 给 `verifyNativeBinaryArchive`）。
- **公共契约、数据、文档与风险**：
  - 不涉及数据库 schema（结构）变更、HTTP API 变更或用户数据迁移（显式排除）。
  - 不涉及 UI 布局/文案改动（显式排除）。
  - `check:release-mutation-topology` 需保持通过（不引入任何 release 写操作）。
  - 风险与未知项：当前开发宿主为 Windows，本轮无法在本机直接执行 Apple `codesign` 与 macOS Mach-O 进程；需通过纯单测验证 plist/XML 解析/签名命令/目标规划/执行顺序，并在获授权后通过 macOS CI（如 `build-overlays.yml` 或 `0.3.17` 正式发布流）完成真实 macOS 端到端验收。

---

## 3. 详细修复方案

1. **新增 `script/macos-engine-entitlements.plist`**：
   - 标准 Apple XML plist，声明 `com.apple.security.cs.allow-jit`、`com.apple.security.cs.allow-unsigned-executable-memory`、`com.apple.security.cs.disable-library-validation` 均为 `<true/>`。
2. **改造 `script/macos-codesign.ts`**：
   - 导出 `MACOS_ENGINE_ENTITLEMENTS_PATH` 与 `MACOS_ENGINE_ENTITLEMENTS`。
   - 新增纯函数 `parseMacOSEntitlementsXml(xml)` 与 `verifyMachOEntitlements(xml, requiredKeys)`，严格解析根 `<plist><dict>` 顶层键值对，拒绝空输出、缺失 `<plist>`/`<dict>`、缺失键或 `<false/>`。
   - 扩展 `verifyMachOSlice` 支持可选 `entitlements` + `requiredEntitlements`。
   - 更新 `verifyMachO(shell, file, policy, options?)` 为统一选项对象 `{ mainExecutable?: boolean; requiredEntitlements?: readonly string[] }`，在 `requiredEntitlements?.length` 时对每个架构切片执行 `codesign --display --entitlements - --xml --arch <arch> <file>` 并校验。
   - 更新 `signMacOSBinaries`（类型 `MacOSSignTarget`）在签名前检查 `entitlements` 文件存在，并在签名后将 `requiredEntitlements` 透传给 `verifyMachO`。
3. **改造 `packages/opencorvus/script/finalize-work-artifact-package.ts`**：
   - 删除 `env.OPENCORVUS_MACOS_JIT_ENTITLEMENTS`。
   - 导出纯函数 `macOSSignTargetsForWorkArtifact({ root, os, files })`：仅为 `opencorvus` 与 `browser-runtime-node/node` 分配 `MACOS_ENGINE_ENTITLEMENTS_PATH` 与 `MACOS_ENGINE_ENTITLEMENTS`，其余可执行文件及共享库不附带放宽授权。
4. **统一签后验收时序与检查覆盖**：
   - `packages/opencorvus/script/build.ts`：在原生目标（`item.os === process.platform && item.arch === process.arch && !item.abi`）运行 `check-packaged-first-run.ts` **之前**：
     - `overlay-server` 执行 `finalizeWorkArtifactPackage`（含权限规范化、macOS 签名与授权校验、写入 `final` 清单）；
     - `cli` 在 `darwin` 执行 `signWorkArtifactBinaries`。
     随后执行 `check-packaged-first-run.ts`，最后对 `overlay-server` 写入 `writeOverlayPayloadStamp`。
   - `packages/overlay/script/build.ts` 与 `packages/overlay/script/build-overlay.ts`：移除 `bun run build --overlay-server` 之后的重复 `finalizeWorkArtifactPackage` 与 `writeOverlayPayloadStamp`，改为只读 `verifyWorkArtifactTargetPackageManifest`，保证嵌入 `OpenCorvus.app` 的字节与通过 `check-packaged-first-run.ts` 验证的已签名字节逐位一致。
   - `packages/overlay/script/dmg-bundler.ts`：更新 `verifyMachO` 调用为 `{ mainExecutable: file === main }`。
   - `script/check-packaged-first-run.ts`：新增对同包 `browser-runtime-node/node(.exe)` 的 `SharedArrayBuffer` 实机执行校验并写入 `result.browserRuntimeNode`。
   - `script/package-native-binary.ts`：
     - `finalizeNativeBinaryArtifact()` 调整为 `sign -> smoke -> writeManifest -> writeStamp -> verify`。
     - `nativeBinarySmokeCommands()` 中 `Browser Runtime Node.js` 验证 `new SharedArrayBuffer(16)` 并输出 `process.version`。
     - `verifyNativeBinaryArchive()` 接收 `expectedVersion: string`，在解压目录执行 `verifyNativeBinaryRuntimeSmoke()` 后再执行 `check-work-artifact-profile.ts`。
   - `script/package-linux-binary.ts`：向 `verifyNativeBinaryArchive` 传入 `env.OPENCORVUS_VERSION!`。
5. **更新与补充正向测试（`script/package-native-binary.test.ts`）**：
   - 验证 `MACOS_ENGINE_ENTITLEMENTS_PATH` 落盘文件通过 `verifyMachOEntitlements(..., MACOS_ENGINE_ENTITLEMENTS)`，且 `parseMacOSEntitlementsXml` 支持紧凑与多行 XML、过滤嵌套容器并拒绝缺失/空输出/`<false/>`。
   - 验证 `verifyMachOSlice` 在要求授权时通过有效 XML 并在缺失/假值时抛出明确错误。
   - 验证 `macOSSignTargetsForWorkArtifact` 仅对 `opencorvus` 与 `browser-runtime-node/node` 分配引擎授权，对 `rg`/`officecli`/`.node`/`.dylib` 保持无放宽授权。
   - 验证 `nativeBinarySmokeCommands` 中 `Browser Runtime Node.js` 校验 `SharedArrayBuffer`。
   - 更新 `finalizeNativeBinaryArtifact` 顺序断言为 `["sign", "smoke", "manifest", "stamp", "verify"]`。

---

## 4. 验证记录

### 4.1 已完成的本机（Windows）自动验证

- `bun test script/package-native-binary.test.ts script/package-gui-installer-matrix.test.ts script/overlay-build-selection.test.ts`：**24/24 全部通过**（`package-native-binary.test.ts` 16/16，含 canonical entitlements plist、`parseMacOSEntitlementsXml`/`verifyMachOEntitlements`、`verifyMachOSlice` 授权校验、`macOSSignTargetsForWorkArtifact` 引擎边界划分、`Browser Runtime Node.js` `SharedArrayBuffer` 实机冒烟与 `sign -> smoke -> manifest -> stamp -> verify` 顺序；`package-gui-installer-matrix.test.ts` 6/6；`overlay-build-selection.test.ts` 2/2）。
- `bun run --cwd packages/overlay typecheck`：退出码 `0`（零错误）。
- `bun run --cwd packages/opencorvus typecheck`：退出码 `0`（零错误）。
- 严格脚本类型检查（`tsc --noEmit --strict` 覆盖全部 10 个新增/修改脚本文件）：零错误。
- `bun run check:release-mutation-topology`：通过（`5 canonical authorities`）。
- `bun run check:architecture-index`：通过（`21 current documents indexed, 100 local Markdown targets verified`）。
- `bun run check:package-topology`：通过（`10 workspace packages, no dependency or generation cycle, bun.lock inputs aligned`）。
- `bun run check:module-topology`：通过（`0 cyclic SCC`）。
- `bun run check:dead-code`：本任务触及的全部文件零未使用文件/依赖（唯一既有报告项 `packages/overlay/src/components/ui/SurfaceHeader.tsx` 为工作区其他并行任务未提交文件）。

### 4.2 未在本机覆盖项（待 macOS 运行环境验收）

- 当前开发机为 Windows，无法原生执行 Apple `codesign`、`lipo`、`otool` 或启动 macOS Mach-O 二进制；真实 macOS Hardened Runtime 签名、XML 授权回读、签后 `check-packaged-first-run.ts`（含 `opencorvus` `SharedArrayBuffer`、`koffi.node` `dlopen()` 与 `browser-runtime-node/node`）及 `OpenCorvus.app` 端到端启动验证将在获授权后通过 macOS CI（如 `build-overlays.yml` 或下一正式版 `0.3.17` 发布工作流）完成。


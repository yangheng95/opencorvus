# OpenCorvus Local Packaging Guide

本文档记录在 Windows 本地安装依赖、编译并打包 OpenCorvus native CLI bundle 的环境信息和执行流程。

## 本地环境

- 操作系统：Windows x64
- Shell：PowerShell
- Bun：`1.4.3`（项目固定版本，压缩事件流需要此版本的流式解码行为）
- Rust toolchain：`stable-x86_64-pc-windows-msvc`
- Cargo 路径：`$HOME\.cargo\bin`
- Bun 路径：`$HOME\.bun\bin`
- Node 堆内存：建议设置 `NODE_OPTIONS=--max-old-space-size=8192`

项目根目录 `package.json` 指定的包管理器是：

```text
bun@1.4.3
```

## 一次性环境准备

安装与仓库声明一致的 Bun 版本。

```powershell
Invoke-WebRequest https://bun.sh/install.ps1 -OutFile $env:TEMP\bun-install.ps1
& $env:TEMP\bun-install.ps1 -Version 1.4.3
```

安装 Rust/Cargo：

```powershell
Invoke-WebRequest https://win.rustup.rs/x86_64 -OutFile $env:TEMP\rustup-init.exe
& $env:TEMP\rustup-init.exe -y --no-modify-path
```

当前 PowerShell 会话中补齐工具路径：

```powershell
$env:Path = "$HOME\.cargo\bin;$HOME\.bun\bin;$env:Path"
```

## 依赖安装

在仓库根目录按锁文件安装依赖。确认 `bun --version` 输出 `1.4.3`。

```powershell
bun install --frozen-lockfile
```

## 本地打包流程

设置本次打包环境变量：

```powershell
$env:Path = "$HOME\.cargo\bin;$HOME\.bun\bin;$env:Path"
$env:NODE_OPTIONS = "--max-old-space-size=8192"
$env:OPENCORVUS_VERSION = (Get-Content -Raw -LiteralPath packages/opencorvus/package.json | ConvertFrom-Json).version
$env:OPENCORVUS_CHANNEL = "local"
```

编译 SDK：

```powershell
bun run --cwd packages/sdk/js build
```
编译 Rust process supervisor：

```powershell
cargo build --manifest-path packages/opencorvus/native/process-supervisor/Cargo.toml --release
```

准备 Bun runtime 目录。打包脚本需要普通 Windows x64 runtime 和 baseline runtime：

```powershell
$env:OPENCORVUS_BUN_RUNTIME_DIR = Join-Path (Get-Location) ".local-bun-runtimes"
```

目录结构需要类似：

```text
.local-bun-runtimes/
  bun-windows-x64/
    bun.exe
  bun-windows-x64-baseline/
    bun.exe
```

如果脚本自动下载 baseline runtime 失败，可以从 Bun GitHub release 下载 `bun-windows-x64-baseline.zip`，解压后放入上述 `bun-windows-x64-baseline` 目录。

编译当前 Windows host 的 OpenCorvus binary：

```powershell
bun run --cwd packages/opencorvus script/build.ts --single --baseline --no-clean
```

归档 native binary package：

```powershell
bun run package:native-binary --skip-build
```

也可以使用矩阵入口执行当前 host 可验证行：

```powershell
bun run package:binary-matrix
```

如果已经手动完成 `packages/opencorvus/script/build.ts`，建议使用 `package:native-binary --skip-build`，避免重复触发 runtime 下载和完整编译。

## 产物位置

Windows native CLI bundle 产物位于：

```text
packages/opencorvus/dist/opencorvus-windows-x64.tar.gz
packages/opencorvus/dist/opencorvus-windows-x64-baseline.tar.gz
```

解包目录位于：

```text
packages/opencorvus/dist/opencorvus-windows-x64/
packages/opencorvus/dist/opencorvus-windows-x64-baseline/
```

## 验证命令

检查归档文件：

```powershell
Get-ChildItem -LiteralPath packages\opencorvus\dist -Filter "opencorvus-windows-x64*.tar.gz" |
  Select-Object FullName,Length,LastWriteTime
```

检查 executable 版本：

```powershell
& packages\opencorvus\dist\opencorvus-windows-x64\opencorvus.exe --version
& packages\opencorvus\dist\opencorvus-windows-x64-baseline\opencorvus.exe --version
```

两个程序的版本均应与 `packages/opencorvus/package.json` 中的 `version` 一致。

## 常见问题

### 依赖源缺包

核实所用依赖源能提供锁文件中的精确版本，再执行 `bun install --frozen-lockfile`。

### Vite build 内存不足

现象包括 JavaScript heap out of memory。

处理：

```powershell
$env:NODE_OPTIONS = "--max-old-space-size=8192"
```

### Cargo 不存在

现象：

```text
cargo: command not found
```

处理：安装 Rust 后，把 `$HOME\.cargo\bin` 加入当前会话 `Path`。

### Bun baseline runtime 下载失败

现象包括下载项目固定版本的 `bun-windows-x64-baseline` runtime 失败或连接被拒绝。

处理：手动下载 Bun release 中的 `bun-windows-x64-baseline.zip`，解压到 `OPENCORVUS_BUN_RUNTIME_DIR\bun-windows-x64-baseline`。

### SDK dist 缺失

现象：

```text
Cannot find module '@opencorvus-ai/sdk/expert-squad-authoring'
```

处理：

```powershell
bun run --cwd packages/sdk/js build
```

# Build and Dev Quickstart

本文档是 OpenCorvus 本地编译、CLI 打包、客户端程序包打包、客户端开发启动的简版命令速查。

## 1. 基础环境

Windows 本地建议准备：

- Bun：`1.4.3`
- Rust/Cargo：`stable-x86_64-pc-windows-msvc`
- PowerShell
- 可访问项目依赖源。使用模型时需配置可用的提供商。

当前 PowerShell 会话建议先设置：

```powershell
$env:Path = "$HOME\.cargo\bin;$HOME\.bun\bin;$env:Path"
$env:NODE_OPTIONS = "--max-old-space-size=8192"
$env:OPENCORVUS_VERSION = (Get-Content -Raw -LiteralPath packages/opencorvus/package.json | ConvertFrom-Json).version
$env:OPENCORVUS_CHANNEL = "local"
```

`<version>` 表示核心包声明的版本。离线编译时按 [本地打包指南](LOCAL_PACKAGING.md) 准备同版本的 Bun 编译运行时。

在仓库根目录安装依赖。

```powershell
bun install --frozen-lockfile
```

## 2. 本地编译 CLI

编译 SDK：

```powershell
bun run --cwd packages/sdk/js build
```

编译 OpenCorvus Windows CLI：

```powershell
bun run --cwd packages/opencorvus script/build.ts --single --baseline --no-clean
```

输出目录：

```text
packages/opencorvus/dist/opencorvus-windows-x64/opencorvus.exe
packages/opencorvus/dist/opencorvus-windows-x64-baseline/opencorvus.exe
```

验证：

```powershell
& packages\opencorvus\dist\opencorvus-windows-x64\opencorvus.exe --version
& packages\opencorvus\dist\opencorvus-windows-x64-baseline\opencorvus.exe --version
```

## 3. 打 CLI 程序包

如果已经执行过本地 CLI 编译，可以直接归档：

```powershell
bun run package:native-binary --skip-build
```

输出：

```text
packages/opencorvus/dist/opencorvus-windows-x64.tar.gz
packages/opencorvus/dist/opencorvus-windows-x64-baseline.tar.gz
```

也可以使用矩阵入口打当前系统支持的 CLI 包：

```powershell
bun run package:binary-matrix
```

CLI 包是便携式压缩包，不是桌面安装器。使用时解压整个目录，不要只拷贝单个 `opencorvus.exe`。

## 4. 打客户端程序包

客户端程序包是 Tauri Overlay 桌面客户端。

执行：

```powershell
bun run package:gui-installer-matrix
```

Windows x64 输出：

```text
packages/overlay/dist-artifacts/windows-x64/opencorvus-overlay.exe
packages/overlay/dist-artifacts/windows-x64/OpenCorvus_<version>_x64-setup.exe
packages/overlay/dist-artifacts/windows-x64/OpenCorvus_<version>_x64_en-US.msi
```

推荐分发安装包：

```text
OpenCorvus_<version>_x64-setup.exe
```

## 5. 启动客户端开发模式

安装依赖并按第 2 节构建软件开发工具包（SDK）后，首次启动前先构建前端，再为当前平台生成带版本标记的内嵌后端：

```powershell
bun run --cwd packages/overlay build:vite
bun run --cwd packages/opencorvus build --overlay-server --single
bun run --cwd packages/overlay dev
```

后端代码或打包资源变更后，重新生成内嵌后端并重启开发客户端。若前端资源也有变化，先重新执行 `build:vite`。最后一条命令会自动启动：

- Vite dev server：`http://localhost:5173/`
- Tauri 桌面客户端：`packages/overlay/src-tauri/target/debug/opencorvus-overlay.exe`

如果只想启动前端页面，不启动桌面壳：

```powershell
bun run --cwd packages/overlay dev:vite
```

## 6. 常用产物验证

检查 CLI 压缩包：

```powershell
Get-ChildItem -LiteralPath packages\opencorvus\dist -Filter "opencorvus-windows-x64*.tar.gz" |
  Select-Object FullName,Length,LastWriteTime
```

检查客户端安装包：

```powershell
Get-ChildItem -LiteralPath packages\overlay\dist-artifacts\windows-x64 |
  Select-Object FullName,Length,LastWriteTime
```

检查客户端开发服务：

```powershell
Invoke-WebRequest -Uri http://localhost:5173/ -UseBasicParsing
Get-Process opencorvus-overlay -ErrorAction SilentlyContinue
```

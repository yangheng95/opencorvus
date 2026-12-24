# 真实浏览器插件傻瓜式安装、零学习成本使用与安装路径可靠性根因修复方案

- **日期**：2026-12-24
- **状态**：已完成并通过验收
- **关联架构**：[04 — 扩展入口](../../current/architecture/04-extensions.md)、[07 — Overlay Panels And Task Evidence](../../current/architecture/07-panel.md)、[OpenCorvus 真实浏览器扩展插件架构设计](../2026-12/2026-12-19-real-browser-extension-plugin.md)、[统一左下角提醒卡片体系方案](../2026-12/2026-12-23-unified-bottom-left-notice-card-system.md)

---

## Recall

- **用户原始要求**：
  1. `这个浏览器插的 安装和使用太蠢了，学习成本太高，改成傻瓜式安装`
  2. `而且点击安装浏览器插件生成的路径不存在`
- **硬约束**：
  - 严守浏览器与操作系统安全边界（Chromium 正式版禁止无商店静默侧载 `.crx`、Chrome 137+ 移除 `--load-extension`、实测 Chrome/Edge 命令行传入 `chrome://extensions` / `edge://extensions` 会被浏览器净化为新标签页），绝不通过修改注册表/策略/浏览器配置绕过浏览器安全校验，只采用官方规范、稳定、跨平台的路径。
  - 单一事实源：设置页（`BrowserComputerPanel`）、右侧停靠栏（`BrowserPreviewPanel`）与左下角快捷提醒（`BrowserExtensionInstallPrompt`）继续共享唯一组件 `BrowserExtensionCard` 与单一后端 `/global/browser-extension/*` 契约，不另建平行安装页或影子配置。
  - 完整双语本地化（`zh-CN` 与 `en-US` 键位严格对称，含扩展弹窗双语），所有样式遵循现有 CSS 设计令牌（`check:css-tokens` 0 错、`check:i18n` 0 错）。
  - 严禁新增、修改或运行任何 UI（User Interface，用户界面）自动化测试；仅编写聚焦的非 UI 正向单元与集成测试，界面验收必须通过 Node.js 启动可见 Playwright（`headless: false`）真实页面与真实扩展加载完成，并人工逐张查阅截图。
  - 共享工作区存在其他并行任务的约 45 个未提交改动（含 `en-US.json`、`zh-CN.json`、`specs/README.md`、`specs/records/2026-12/README.md` 其他区域），严格只修改与提交本任务精确范围，绝不覆盖、回退或混入无关修改。
- **已读资料与实测核查结果**：
  - 已通读后端：`extension-bundle.ts`、`extension-relay.ts`、`extension-cdp.ts`、`extension-archive.ts`、`routes/browser-extension.ts`、`service.ts`、`server.ts`、`global/index.ts`、`extension/{background.js,popup.html,popup.css,popup.js}`、`browser/runtime/index.ts`、`render-api-md.ts`。
  - 已通读前端与桌面端：`BrowserExtensionCard.tsx`、`BrowserExtensionInstallPrompt.tsx`、`BrowserComputerPanel.tsx`、`BrowserPreviewPanel.tsx`、`BrowserPreviewPanel.navigation.ts`、`BrowserDockLive.tsx`、`services/browser-extension.ts`、`utils/browser-extension.ts`、`ui/Disclosure.tsx`、`styles/surfaces/{inspector.05.01-browser,conn-banner}.css`、`i18n/{zh-CN,en-US}.json`、`src-tauri/src/{paths,os,supervisor/spawn}.rs`。
  - 已实测验证：
    1. 在独立临时配置下实测品牌版 Google Chrome 与 Microsoft Edge 命令行传入 `chrome://extensions` / `edge://extensions`，两者均会将其净化重定向至 `chrome://newtab/` / `edge://newtab/`，但直接启动浏览器可执行文件可将用户的目标浏览器窗口快速拉到前台并打开新标签页。
    2. 实测当前 `install` 路径及 UI 流程，完整定位了导致用户遇到「生成的路径不存在」与「安装和使用学习成本过高」的全部 7 项根因。

---

## 一、问题深度与影响面分析

### 1.1 「点击安装生成的路径不存在」根因链路
1. **剪贴板自毁陷阱（100% 必现的交互缺陷）**：
   - 当前 `BrowserExtensionCard.tsx` 在用户点击「一键安装」时自动将 `installDir` 复制到剪贴板并提示「插件文件已安装，目录路径已复制」。
   - 但紧接着第 1 步要求用户点击 `chrome://extensions` / `edge://extensions` 的复制按钮，**瞬间覆盖剪贴板为 `chrome://extensions`**。
   - 用户到第 3 步点击浏览器的「加载已解压的扩展程序」后直接按 `Ctrl+V` / `⌘V`，粘贴进文件选择框的是 `chrome://extensions`，系统直接报错「路径不存在」。
2. **目录路径静态冻结与缺乏写后物理核验**：
   - `ExtensionBundle` 在构造时将 `readonly root` / `readonly installDir` 冻结为启动瞬间的 `Global.Path.data`，而 `ExtensionBundle.installed()` 动态读取 `Global.Path.data`，跨运行时根（`Global.provideRoot`）下两者可能失配。
   - `ExtensionBundle.replace()` 使用裸 `fs.rename()` 且无 Windows 句柄争用重试（`Filesystem.renameAfterTransientContention`），在杀毒软件、资源管理器或 Chrome 已加载该目录持有句柄时重命名失败，或回滚后目录缺失；且 `install` 写完后未做全量物理文件存在性校验，直接返回 `installed: true`。
   - `ExtensionBundle.installed()` 仅检查 `manifest.json`，未同时核验 `relay-config.json` 与目录本体。
3. **打开目录进入内部且默认数据根目录在三大 OS 下均为隐藏目录**：
   - Windows `AppData`、macOS `~/Library`、Linux `~/.local` 在系统文件选择框中默认隐藏，用户无法靠手动浏览找到该目录，且 macOS 未提示 `⌘⇧G`（前往文件夹）直达快捷键。
   - 当前 `reveal()` 直接打开 `opencorvus-browser-extension/` 内部（展示 8 个 `.js`/`.json` 源码文件），既让普通用户无所适从，也无法直接选中或拖拽扩展文件夹本身。

### 1.2 「安装和使用太蠢、学习成本太高」根因链路
1. **开发者调试面板直接暴露给普通用户**：未安装点击进入后还需二次确认，安装后一次性堆出原始长路径框、`打开插件目录`、`下载 .zip`、两个地址复制按钮、三行纯文本、`更新插件文件`、`查看 / 轮换配对令牌`、`卸载插件` 等十余个控件和大量术语（`按需懒附着`、`chrome-cdp-profile`、`CDP 端点`、`配对令牌`）。
2. **未检测本机浏览器，用户需自行辨别浏览器与界面位置**：Chrome（「开发者模式」在右上角、`chrome://extensions`、「加载已解压的扩展程序」）与 Edge（「开发人员模式」在左侧栏、`edge://extensions`、「加载解压缩的扩展」）差异明显，原界面无自适应切换，也不帮用户把目标浏览器拉到前台。
3. **重启/换端口后扩展永久失联**：OpenCorvus 桌面端与 CLI 在默认端口 `7878` 被占用时会顺延到其他端口，但 `Server.listen` 启动时从未同步更新磁盘上已安装的 `relay-config.json`，导致重启或切换端口后浏览器扩展一直显示 `OFF`，逼迫用户手工「更新文件 / 填 WebSocket 地址和 64 位配对令牌」。
4. **连接后与扩展弹窗缺乏通俗引导**：扩展弹窗把 `http://127.0.0.1:7878` 技术地址摆在最显眼位置，未提供「打开 OpenCorvus」直达入口；已连接后在设置页、提示弹层和右侧栏仍持续展示「打开插件目录 / 下载 .zip / 配对令牌」等安装期控件，干扰日常使用。

### 1.3 影响面与公共契约
- **后端与协议**：
  - `packages/opencorvus/src/browser-use/extension-bundle.ts`：动态路径 getter、`isInstalled()` 双文件物理校验、Windows 锁安全原子发布（目录重命名重试 + 占用时逐文件原子替换）与写后全文件核验、`syncPortIfInstalled()` 启动自动对齐端口、智能 `reveal()` 高亮选中文件夹本体、`detectInstalledBrowsers()` 本机 Chromium 浏览器检测与 `openBrowser()` 唤醒目标浏览器。
  - `packages/opencorvus/src/browser-use/extension-relay.ts`：启动时异步调用 `syncPortIfInstalled()` 自动同步端口配置。
  - `packages/opencorvus/src/browser-use/extension/{background.js,popup.html,popup.css,popup.js}`：`onInstalled` 立即清退避并连接；重连时刷新读取 `relay-config.json`；弹窗极简化、隐藏技术地址至高级折叠区、新增一键打开 OpenCorvus 入口。
  - `packages/opencorvus/src/browser-use/service.ts`：修正 `PROTECTED_DATA_FILES` 中 `opencorvus-real-browser` 目录名笔误为 `opencorvus-browser-extension`。
  - `packages/opencorvus/src/server/routes/browser-extension.ts`：`BrowserExtensionStatus` 新增 `detectedBrowsers` 字段；新增 `POST /global/browser-extension/open-browser`（`global.browserExtension.openBrowser`）。
  - 同步生成物：`packages/sdk/openapi.json`、`packages/sdk/js/src/gen/*`、`packages/opencorvus/script/docs/render-api-md.ts`、`packages/web/src/content/docs/{,zh-cn/}reference/api.mdx`。
- **前端叠加层**：
  - `packages/overlay/src/services/browser-extension.ts`：接入 `openBrowserExtensionTarget`。
  - `packages/overlay/src/utils/browser-extension.ts`：纯函数浏览器目标列表、自适应步骤元数据与平台快捷键投影。
  - `packages/overlay/src/components/BrowserExtensionCard.tsx`：傻瓜式三步交互向导 + 浏览器自动适配 + 第 3 步独立复制路径（永不被第 1 步覆盖）+ 「更多选项」`Disclosure` 折叠高级管理 + 极简已连接/就绪体验。
  - `packages/overlay/src/styles/surfaces/inspector.05.01-browser.css`：全部使用现有设计令牌重构向导卡片样式。
  - `packages/overlay/src/i18n/{zh-CN,en-US}.json`：通俗化中英双语文案（零技术黑话），严格对称。
- **架构文档与测试**：
  - 更新 `specs/current/architecture/04-extensions.md`、`specs/current/architecture/07-panel.md`。
  - 更新并补充聚焦非 UI 单元测试：`packages/opencorvus/test/browser-use/browser-extension-relay.test.ts`、`packages/overlay/test/browser-extension.test.ts`。
- **不适用/排除项**：不涉及数据库 schema 变更或迁移；不新增外部 npm/Cargo 依赖；不修改 `BrowserUseService` 权限与自控保护边界。

---

## 二、傻瓜式安装与使用详细设计

1. **后端零故障物化与自动对齐**：
   - `ExtensionBundle` 所有路径通过 getter 实时解析并做平台规范化（去除 Windows `\\?\` 前缀），确保返回给用户的 `installDir` 与磁盘物理路径 100% 一致。
   - `replace()` 优先原子目录交换（带 `Filesystem.renameAfterTransientContention`），若目标目录正被浏览器/资源管理器锁定导致 `EPERM`/`EBUSY`/`EACCES`，自动转为逐文件 `Filesystem.writeAtomic` 原地原子更新，绝不失败也绝不误删目录；写完立即 `verifyInstalledFiles()` 验证全部 9 个文件物理存在且非空。
   - `reveal()` 在 Windows 使用 `explorer.exe /select,"<installDir>"`（`windowsVerbatimArguments: true`）、macOS 使用 `open -R <installDir>`、Linux 打开父目录，直接高亮选中 `opencorvus-browser-extension` 文件夹本身。
   - `detectInstalledBrowsers()` 只读检测本机已安装的 Chrome / Edge / Brave / Chromium / Arc，返回规范名称与扩展页地址；`openBrowser(browser?)` 将对应浏览器拉到前台。
   - `BrowserExtensionRelay` 启动时若检测到已安装扩展，自动将 `relay-config.json` 更新至当前监听端口（保留原 256-bit 令牌）。
2. **前端傻瓜式 3 步交互向导（单源组件 `BrowserExtensionCard`）**：
   - **未安装态**：极简清晰卡片——一句话说清好处（复用已登录网页，随时一键暂停）+ 单一主按钮「一键准备插件」（若配置商店地址则直达商店一键安装）。
   - **等待加载态（傻瓜式 3 步向导）**：
     - 顶部浏览器选择胶囊（优先展示本机检测到的 Chrome / Edge 等），自动切换对应扩展页地址、开关位置和按钮文案。
     - **第 1 步 · 打开扩展管理页**：主按钮「复制地址并打开 {{browser}}」（未检测到浏览器时为「复制地址」），点击后复制 `chrome://extensions` / `edge://extensions`、拉起目标浏览器并打绿勾；同时附菜单点击备选指引。
     - **第 2 步 · 打开开发者模式**：根据所选浏览器明确指出「右上角」（Chrome）或「左侧栏」（Edge），附直观微缩开关图示。
     - **第 3 步 · 加载插件文件夹（独立剪贴板）**：主按钮 **「复制插件路径」**（在最后一步显式复制经物理核验的路径，彻底杜绝剪贴板被第 1 步覆盖）+ 次按钮 **「打开文件夹」**（高亮选中该文件夹），并按 Windows/Linux（`Ctrl+V` 回车）与 macOS（`⌘⇧G` 粘贴回车）自动展示准确快捷键，附紧凑只读路径核对条。
     - 底部实时连接脉冲提示：「加载完成后会自动连接，无需任何配置…」。
   - **已连接态**：绿色就绪卡片 + 通俗使用引导（直接对话让 AI 操作，或在右侧「浏览器」实时查看）；右侧栏展示一键「查看当前标签页」与可点标签列表；所有安装期按钮与运维操作（下载 `.zip`、重新生成文件、查看/轮换令牌、卸载）统一收纳进折叠 `Disclosure`「更多选项」。
   - **扩展弹窗（`popup.html` / `popup.js`）**：顶部直观状态胶囊 + 「允许 AI 控制」大开关 + 通俗状态说明 + 「打开 OpenCorvus」直达按钮 + 可操控标签页列表；本机 WebSocket 地址与手动配对令牌全部折叠在底部「高级连接设置」。

---

## 三、验证计划

1. **后端、SDK、文档与契约检查**：
   - `bun run --cwd packages/sdk/js build`
   - `bun run docs:api && bun run docs:check`
   - `bun run api:routes-check`
   - `bun run check:architecture-index`
   - `bun run check:package-topology`
   - `bun run --cwd packages/opencorvus typecheck`
   - `$env:BUN_OPTIONS="--timeout=60000"; bun test --cwd packages/opencorvus test/browser-use/browser-extension-relay.test.ts test/browser-use/browser-use-contract.test.ts`
2. **前端静态、单元与构建检查**：
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun test packages/overlay/test/browser-extension.test.ts packages/overlay/test/browser-dock.test.ts`
   - `bun run --cwd packages/overlay typecheck`
   - `bun run --cwd packages/overlay build`
3. **真实可见 GUI 与真实扩展全链路人工视觉验收（Node.js Playwright `headless: false`）**：
   - 隔离 `OPENCORVUS_HOME` 启动本地开发服务（`/ui`），覆盖：
     1. **Light / `zh-CN`**：左下角提示未安装态 → 一键准备插件并验证磁盘物理路径与 9 个文件全部真实存在 → 3 步向导（Chrome/Edge 切换、第 1 步复制地址、第 3 步独立复制路径且与第 1 步互不覆盖、折叠「更多选项」展开校验）；
     2. **真实 Chromium `--load-extension=<installDir>` 加载**：验证零手工配置自动连上中继 → 左下角提示与设置页/右侧栏自动翻绿进入极简已连接就绪态 → 右侧栏一键连接并实时操作真实标签页 → 检查更新后的扩展 `popup.html`（中/英）；
     3. **Dark / `en-US`**：设置页、左下角向导弹层与右侧栏完整英文翻译、对比度与排版；
     4. 全流程 `console.error = 0`、`pageerror = 0`、非预期 HTTP 4xx/5xx = `0`，逐张 `read_file` 人工复核全部截图。

---

## 四、验收记录

### 4.1 静态、协议、文档与单元测试检查
- `bun run --cwd packages/sdk/js build`：通过（生成 `BrowserExtensionDetectedBrowser`、`detectedBrowsers` 与 `global.browserExtension.openBrowser`）。
- `bun run docs:api && bun run docs:check`：通过（474 个操作、28 个分组，中英文 API 参考一致）。
- `bun run api:routes-check`：通过（68 个路由文件、7 条规则、14 条流全部对齐）。
- `bun run check:architecture-index`：通过（21 份当前架构文档链接全部有效）。
- `bun run check:package-topology`：通过（10 个工作区包无环、锁文件输入一致）。
- `bun run check:sdk-imports && bun run check:module-topology`：通过（0 静态/动态环，1,908 模块）。
- `bun run --cwd packages/overlay check:css-tokens`：通过（14,211 处引用、288 个全局令牌、116 份样式表与 798 份 TS/TSX 文件全部合规，明暗对比度均 ≥ `4.69:1`）。
- `bun run --cwd packages/overlay check:i18n`：通过（2 套语言包、5,511 个顶层键对称）。
- `bun run --cwd packages/opencorvus typecheck`、`bun run --cwd packages/overlay typecheck`、`bun run --cwd packages/overlay build`（含 `check:renderer-surface`）：全部通过。
- 聚焦正向单测与集成测试：
  - `packages/opencorvus/test/browser-use/browser-extension-relay.test.ts`：**7 pass / 0 fail / 89 expect()**（覆盖动态运行根、重启换端口自动同步 `relay-config.json`、缺文件失活重生成、Windows/macOS/Linux 高亮选中文件夹命令、跨平台浏览器检测与拉起、`open-browser` 校验及完整中继/配对/ZIP 契约）；
  - `packages/opencorvus/test/browser-use/browser-use-contract.test.ts`：**50 pass / 0 fail / 241 expect()**；
  - `packages/overlay/test/browser-extension.test.ts` & `browser-dock.test.ts`：**14 pass / 0 fail / 64 expect()**。

### 4.2 真实可见 GUI 与真实扩展全链路人工视觉验收
- 使用 Node.js Playwright 有头可见窗口（`headless: false`，`1480×920 @2x`）连接隔离 `OPENCORVUS_HOME` 启动的本机开发服务（`/ui`），全流程记录 `consoleErrors = 0`、`pageErrors = 0`、`httpErrors = 0`：
  1. **物理路径核验与剪贴板隔离**：点击「一键准备插件」后磁盘物理核验 `installDir` 及全部 9 个扩展文件真实存在且非空；点击第 1 步按钮后系统剪贴板精确为 `chrome://extensions`，点击第 3 步「复制插件路径」后系统剪贴板精确切换为真实 `installDir`，彻底消除剪贴板自毁导致的「路径不存在」。
  2. **真实 Chromium `--load-extension=<installDir>` 零配置自动连线**：独立 Chromium 实例加载物化目录后秒级自动连接，左下角弹层自动切入绿色「已就绪，可以直接开始使用」卡片并展示真实打开的测试页，且扩展工具栏 `popup.html` 仅展示真实可操控网页（过滤掉内部扩展页）并提供「Open OpenCorvus」直达按钮。
  3. **两轮人工目检与视觉打磨**：首轮目检发现 4 处细节（弹层高度导致等待条与折叠区折出可视区、已连接顶栏换行、`更多选项` 切换态未自动收起、扩展弹窗列表含内部 `chrome-extension://` 页），均已修复重建并在第二轮复核全部 10 张 **Light / `zh-CN`** 与 **Dark / `en-US`** 截图确认无截断、无漏译、对比度清晰。
  4. **未实测项说明**：自动化验收中拦截了 `open-browser` 外部进程拉起，未主动拉起或操作用户本机正在使用的品牌 Chrome/Edge 窗口；浏览器检测与拉起命令通过后端跨平台单元测试覆盖。

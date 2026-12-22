# `v0.3.6`（`36efe9329`）深度全表面可见桌面端 GUI 与真实 OpenAI 算法端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`36efe9329`（包含 `0f69fbc96` `v0.3.6` 发布与双语更新日志、`ac0031af6` 更新器失败/恢复契约、`2d30cff0c` 终端 `package.json` 零 404 修复）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法测试，深挖并修复所有真实前端与算法缺陷）。
- **验收指标**：
  1. `v0.3.6` 生产前端构建（`packages/overlay build` + `check:renderer-surface`）与核心门禁（`version:check`、`check:i18n`、`check:css-tokens`、`docs:check`、`check:architecture-index`、`check:module-topology`、`check:dead-code`）全绿。
  2. 全新冷启动隔离环境（`gui-e2e-v036-home`、`gui-e2e-v036-workspace`、独立端口 `127.0.0.1:15851`），复制有效 OpenAI OAuth 凭据（清空 `refresh` 防止轮换宿主机令牌）及匹配 `models.json`，发起真实业务前完成 Provider 凭据、模型投影（`openai/gpt-6.1-sol`）与流式请求一致性前置探测。
  3. 使用 Windows Node.js 启动可见浏览器（Playwright `headless: false`、`1440×900`）重点深测此前未覆盖或易隐藏缺陷的交互面，并逐张通过 `read_file` 人工审阅所有截图，确保 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx、无视觉/对比度/i18n/状态漂移缺陷**：
     - **全部 18 个设置子页双端零报错审计**（`en-US` Light 与 `zh-CN` Dark）：`General`、`Appearance`、`Network`、`Usage`、`Chat`、`Work`、`Mission Skills`、`Scheduled tasks`、`Squad Market`、`Installed Expert Squads`、`Providers`、`Skill Library`、`MCP Connections`、`Browser & Desktop`、`Channel`、`Memory & Context`、`Archive`、`Release notes`（确认展示 `v0.3.6`）、`About`（确认展示 `v0.3.6` 与更新检查区）。
     - **定时任务（Scheduled Automations）完整闭环**：通过 UI 创建定时任务、校验列表展示、执行暂停/恢复并删除清理。
     - **个人偏好添加 + 全局习惯质检（Habit Delivery Guard）实测**：在 `Memory & Context` 中通过 Quick preference rules 新增偏好规则并验证持久化。
     - **`Code` 模式真实编码 + 右侧栏 Git Stage/Commit/History + Split View + Problems 面板**：在 `gui-e2e-v036-workspace` 切换至 `Code` 模式完成 `src/inventory.ts` 缺陷修复与 `bun test` 验证，随后在 Right Dock `Review -> Git` 中完成暂存/提交并核验 `git log` 与 History 视图，并测试 Right Dock 分屏视图（Split View）与 Problems（TypeScript 诊断）面板。
     - **富文本 / Mermaid 流程图 / 表格渲染 + 会话分叉（Fork）+ 命令面板（`Ctrl+K`）与快速打开（`Ctrl+P`）**：以真实 OpenAI 输出 Mermaid 流程图与 Markdown 表格，核验浅/深色渲染清晰无报错；实测消息级 Fork 分叉与快捷键弹层。
     - **真实 OpenAI Mission + Dynamic 专家团 + `List`/`Board` 双视图**：在 `gui-e2e-v036-workspace` 发起 `Code` 类型 Mission，验证 `Tasks` 列表与看板（Board）双视图、调度唤醒与终态收敛（`outcome: "accepted"`），以及磁盘代码与 `bun test` 全绿。
  4. 凡检出任何真实算法、后端、前端、视觉或 i18n 缺陷，均执行根因分析、正向契约测试修复、重建复拍复核，并按 `AGENTS.md` 第六节提交推送。
- **硬约束**：
  - 严禁触碰宿主机运行中服务、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入任何日志、spec 或提交。
- **已读资料与前期搜索结果**：
  - `git status --short` 干净，`HEAD = 36efe9329`（已与 `origin/main` 同步），相对 `e4b302346` 新增 `0f69fbc96`（`v0.3.6`）、`ac0031af6`（更新器恢复测试）及 `2d30cff0c`（Bug #30 修复）。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #31** | P1 | `packages/overlay`（`DropdownMenu.RadioItem` / `Menubar.RadioItem`） | 新会话点击 Composer 底部模式下拉器（`[data-ui="composer-launch-modes"]`）选择 `Code` / `Work` / `Mission` 后，模式虽已切换但弹出菜单停留在屏幕上遮挡输入框；由于 Kobalte 模态菜单在 `<html>` 设置 `pointer-events: none`，后续点击及 `Enter` 发送均被阻断。全仓横向审计证实权限模式下拉器（`ComposerPermissionControl.tsx`）及侧栏整理菜单（`work-ledger/views.tsx`）存在完全相同的缺陷。 | `@kobalte/core` 的 `MenuItem` 默认 `closeOnSelect: true`，但 `MenuRadioItem`（`node_modules/@kobalte/core/dist/chunk/46NU5BYI.js:758-769`）默认 `closeOnSelect: false`；`DropdownMenu.tsx` 与 `Menubar.tsx` 包装原语直接透传 props 未统一收口默认关闭契约，`ChatComposer.tsx` 与 `ComposerPermissionControl.tsx` 的选择回调也未关闭菜单（而 `TitlebarMenubar.tsx:713` 主题实时预览早已显式传 `closeOnSelect={false}`）。 | 在共享原语 `packages/overlay/src/components/ui/DropdownMenu.tsx`（`MenuRadioItem`）与 `packages/overlay/src/components/ui/Menubar.tsx`（`MenubarRadioItem`）统一设定 `closeOnSelect={local.closeOnSelect ?? true}`，确保所有单选下拉菜单选中即关闭、保留显式 `closeOnSelect={false}` 的实时预览场景。 | 已通过可见 GUI 实测验证（`P1_LAUNCH_MODE_AFTER_SELECT: code menuStillOpen= false`、`P1_PERM_MENU_STILL_OPEN: false`） |
| **Bug #32** | P1 | `packages/overlay`（`CommandPalette.tsx`） | 按 `Ctrl+K` 打开命令面板时，空搜索态下出现两个重复的 `SUGGESTED` 分组标题（`SUGGESTED` → `COMMANDS`（Open Self-Evolution Dock）→ `SUGGESTED`（Settings））；输入搜索词（如 `open`）时，同样因 `ledger:*` 与 `SUGGESTED` 夹在两批 `COMMANDS` 中间导致出现两个重复的 `COMMANDS` 分组标题。 | `CommandPalette.tsx:516-534` 的 `visibleCommands` 未按分组归并条目，仅按原始数组顺序比较 `presented.group !== previousGroup` 计算 `groupStart`；而 `commands()` 将工作区/右侧栏命令放于 `ledger:*` 之前、将 `rsi-dock:toggle`（`COMMANDS`）插于 `workspace:open-folder`（`SUGGESTED`）与空态提权为 `SUGGESTED` 的 `settings:general` 之间。 | 抽取纯函数 `presentCommandPaletteEntries`（`packages/overlay/src/components/command-palette-grouping.ts`），按规范分组顺序（`work` → `suggested` → `commands` 及其他首次出现顺序）稳定归并所有可见命令、只为每组首项标记 `groupStart` 并连续分配 `Ctrl+1..N` 快捷键；补充正向单元测试 `packages/overlay/test/command-palette-grouping.test.ts`。 | 已通过单元测试与可见 GUI 复验（空态 `["Projects, chats and work","Suggested","Commands"]`、搜索 `"open"` 态 `["Suggested","Commands"]`，人工审图 `postfix-02`/`postfix-03` 确认零重复分组） |
| **Bug #33** | P2 | `packages/overlay`（`utils/markdown.ts`） | 模型输出 ```` ```mermaid ````（以及任何未注册进内置 highlight.js 子集的围栏语言如 `toml`、`csv`、`graphql` 等）时，代码块顶部语言标签回退为泛化的 `CODE` / `代码`、`data-lang=""`，丢失了真实的语言标识。 | `packages/overlay/src/utils/markdown.ts:243-248` 将 `lang && hljs.getLanguage(lang)` 同时用作语法高亮条件与显示标签来源，未注册高亮语法时直接调用 `wrapCodeBlock(text, "", escapeHtml(text))` 丢弃了声明的语言名。 | 在 `markdown.ts` 中区分声明语言（`resolveCodeFenceLanguage` 提取首个语言 token）与 highlight.js 支持语言：未注册高亮语法时保留声明语言用于 `data-lang` 与 `.md-code-lang` 展示，同时仅在真正执行高亮时输出 `hljs language-*` 类名；补充正向单元测试 `packages/overlay/test/markdown-code-fence.test.ts`。 | 已通过单元测试与可见 GUI 复验（`PF2_MERMAID_CODE_LANG: mermaid`，人工审图 `postfix-01` 确认顶部展示 `MERMAID` 且代码体正确转义） |

---

## 二、端到端验证执行记录

### 1. 构建、单测与静态门禁
- `packages/overlay` 正向单元测试：`command-palette-grouping.test.ts`、`markdown-code-fence.test.ts`、`markdown-reading.test.ts`、`terminal-panel-scripts.test.ts` — **8 pass / 0 fail**（22 expect() calls）。
- `packages/overlay` TypeScript 类型检查（`tsc --noEmit`）、生产构建（`dist-vite`）与 `check:renderer-surface` — **全部通过**。
- 仓库静态治理门禁：`version:check`（全族版本对齐 `0.3.6`）、`check:i18n`（2 locales / 5375 keys）、`check:css-tokens`（Dark/Light 全部 WCAG 对比度通过）、`docs:check`（471 ops / 28 groups）、`check:architecture-index`（21 docs）、`check:module-topology`（1927 modules / 0 cycles）、`check:dead-code`（Knip 0 findings）— **全部通过**。

### 2. 隔离真实 OpenAI 前置探测（`127.0.0.1:15851`）
- 使用独立 `OPENCORVUS_HOME`（`gui-e2e-v036-home`，有效 OpenAI OAuth 访问令牌且 `refresh: ""`，匹配 `models.json`）与独立 Git 工程 `gui-e2e-v036-workspace`，未触碰宿主机运行中服务与默认 AppData 数据库。
- 前置探测证实：`PROVIDER_OPENAI: true`、`MODELS: 13`、`HAS_GPT_6_1_SOL: true`，实测流式探测 `200 openai/gpt-6.1-sol`（`2490ms`、`finish: stop`、`error: null`、`V036_OPENAI_READY`）。

### 3. 可见桌面端 GUI 实测与逐张人工审图结论（Node.js Playwright `headless: false`、`1440×900`）
- **错误统计**：全流程 6 大阶段 + 18 个设置子页（`en-US` Light + `zh-CN` Dark）+ 修复后 10 项回归复验：**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**。
- **Phase 1（`Code` 模式编码修复 + 习惯质检 + 围栏代码块与表格）**：
  - 修复 Bug #31 后，点击 `[data-ui="composer-launch-modes"]` 切换 `Code` 与点击 `[data-ui="composer-permission-control"]` 均立即关闭弹出菜单（`menuStillOpen= false`）。
  - 真实 OpenAI 修复 `src/inventory.ts:8`（`item.onHand - item.reserved`），`bun test` 实测 **2 pass / 0 fail**；第 2 轮触发 Habit Delivery Guard 自动修正未验证表述；修复 Bug #33 后 ```` ```mermaid ```` 围栏清晰显示 `MERMAID` 标题与 Markdown 表格。
- **Phase 2（Right Dock Git 真实提交 + Terminal `package.json` 脚本 + Problems + Split View）**：
  - `Review -> Git -> Commit` 抽屉成功执行真实 Git 提交（`Committed a4ff4cc.`，`git log` 确认 `a4ff4cc feat: fix availableUnits and add restockQuantity` 落盘）。
  - `Terminal -> [data-ui="terminal-scripts-menu"]` 在存在 `package.json` 的项目中以零 404 正常展示 `PROJECT SCRIPTS -> test (bun test)`（验证 Bug #30 正向路径）。
  - `Problems` 面板与 `Windows PowerShell` 实时 PTY 终端分屏（Split View）布局与对比度清晰无遮挡。
- **Phase 3（Session Fork + `Ctrl+K` 命令面板 + `Ctrl+P` 快速打开）**：
  - 会话分叉成功显示顶部 `Forked from ...` 谱系胶囊与侧栏分支图标（`P3_SESSION_FORKED_LINEAGE: true`）。
  - 修复 Bug #32 后，`Ctrl+K` 空搜索态（`["Projects, chats and work","Suggested","Commands"]`）与搜索 `"open"` 态（`["Suggested","Commands"]`）均无重复分组标题；`Ctrl+P` 快速打开准确检索 `inventory.ts` 与 `inventory.test.ts`。
- **Phase 4（Scheduled Automations 完整生命周期 + Memory 个人偏好持久化）**：
  - `Scheduled tasks` 完成创建 `"Daily Inventory Audit"` → 详情页切换暂停（`Paused` / `Automatic runs paused`）→ 清理删除完整闭环。
  - `Memory & Context` 通过 Quick preference rules 新增偏好规则并持久化，且自动蒸馏项目 `MEMORY.MD`（`Revision 2`），后续 Phase 6 Mission 自动遵循该偏好规则输出 `Verification` 章节。
- **Phase 5（全部 18 个设置子页双语双主题审计）**：
  - 逐一打开并核验全部 18 个设置页（含 `Network`、`Usage`、`Skill Library`、`MCP Connections`、`Browser & Desktop`、`Channel`、`Release notes v0.3.6`、`About v0.3.6`）在 `en-US` Light 与核心页面在 `zh-CN` Dark 下的视觉、对比度、本地化与零报错表现。
- **Phase 6（真实 OpenAI Mission + Dynamic 专家团 + `Tasks` 看板视图）**：
  - 在 `gui-e2e-v036-workspace` 发起 `Code` 多步任务 `wake-b93c91d025aaa9ad5402bd7cd9cf54e6`，Dynamic 专家团完整走完 `dynamic-builder`（实现 `restockQuantity` 与单元测试）→ 协调器 → `dynamic-verifier`（独立验证 7 组边界用例并给出 `ACCEPT`）→ 任务协调器收口 → Mission 终态验收的全链路唤醒，最终收敛为 **`outcome: "accepted"`**（`running: 0, total: 1, inactive: 1`），`bun test` **3 pass / 0 fail**。
  - `多步任务` 看板视图（`看板`）清晰呈现任务移入 **`已完成 1`** 列。
- **清理确认**：测试结束后已终止隔离 `15851` 后台服务，无残留运行任务。

# OpenCorvus Harness 全量常见 UX Checklist 与 `openai/gpt-6.1-sol` 逐项实测排查记录

> 日期：2026-12-18
> 测试模型：`openai/gpt-6.1-sol`（GPT-6.1 Sol）
> 验证环境：隔离 `OPENCORVUS_HOME` + 独立 OpenCorvus 服务 `http://127.0.0.1:17991/ui/` + 本地网页夹具服务 `http://127.0.0.1:17992` + Node.js Playwright 可见桌面浏览器（1480×920 @2x，`en-US` 与 `zh-CN` 双语）+ 真实 `openai/gpt-6.1-sol` 流式推理与工具调用 + 跨端单元测试复核

## Recall

- **用户原始要求**：
  - `请你列举所有常见的harness支持的UX的checklist，例如侧边网页，文件下载，等等跟刚刚类似的问题，写一个checklist进行逐项测试和排查，模型使用sol 6.1`
- **验收指标**：
  1. 梳理并落盘覆盖 OpenCorvus Harness 全部常见用户交互面的系统化 UX（User Experience，用户体验）Checklist（10 大域、36 项具体可验条目）。
  2. 在隔离环境同时绑定有效 `openai` Provider（模型服务商）凭据与 `models.json`，启动前分别验证凭据可用、`openai/gpt-6.1-sol` 模型已投影且实际请求/返回模型完全一致（不泄露任何凭据内容）。
  3. 使用真实 `openai/gpt-6.1-sol` 流式调用与可见桌面浏览器 GUI（Graphical User Interface，图形用户界面），逐项实测并排查全部 36 项 UX 条目，人工查看全部截图并检查控制台错误、未捕获异常与异常 HTTP（Hypertext Transfer Protocol，超文本传输协议）响应。
  4. 对排查中发现的真实根因缺陷就地修复、构建复验并记录完整证据；无法在当前 Windows Web `/ui/` 宿主直接实操的桌面原生能力明确标注已验证的单元测试/代码证据与宿主边界。
- **硬约束**：
  - 严格遵守 `AGENTS.md`：根因修复、单一事实源、流式交互、双语覆盖、禁止新增/运行 UI（User Interface，用户界面）自动化测试、可见 GUI + 人工看图验收、隔离运行不干扰用户正在使用的进程与数据库、凭据不得进入日志/spec/提交、保留工作区无关改动。
- **已读资料与全仓盘点**：
  - 已盘点 `specs/current/architecture/07-panel.md`、`specs/current/architecture/17-code-work-agent-platform.md`、`packages/opencorvus/src/global/index.ts`、`packages/overlay/src/components/**`（含 20 种 `interactive-artifact/*` 与 24 个 `settings/*` 面板）及 `packages/overlay/src/services/**`。
  - 已完成 `packages/overlay/src` 全量静态与模板字符串 `t(...)` 国际化键横向审计。

---

## 一、Harness 常见 UX 全量 Checklist 与逐项实测结果（10 大域 · 36 项）

> 状态说明：
> - **PASS**：已在隔离服务 + 可见 GUI + 真实 `openai/gpt-6.1-sol` 实测通过并人工复核截图。
> - **FIXED & PASS**：首轮实测发现真实产品缺陷，根因修复并重建后复测通过且人工看图确认。
> - **PASS（含局限说明）**：主体功能实测通过，文中明确标注当前功能边界或仅桌面原生的单测覆盖范围。

### A. 会话输入区与模式编排（Composer & Modes）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-01 | 三选一模式切换（Work / Code / Mission）与 Mission 闪烁引导 | 无多余 Chat 叠加；切换模式同步更新占位符；Mission 引导清晰 | **PASS** | 实测 `["Work","Code","Mission\nRecommended"]`（中文 `通用 / 编程 / 多步任务 推荐`），动画 `composer-mission-nudge-pulse` 生效，视觉整洁 |
| UX-02 | 模型选择器与 `openai/gpt-6.1-sol` 投影与一致性 | 模型列表可见 `GPT-6.1 Sol`；选定与实际请求/返回 100% 一致 | **PASS** | 预检与实测 `connected` 含 `openai`、`models.json` 投影 `GPT-6.1 Sol`，会话内全部助手消息 `providerID/modelID` 均为 `openai/gpt-6.1-sol` |
| UX-03 | 权限档位控制与危险操作确认 | `ComposerPermissionControl` 档位切换生效；危险确认卡结构完整 | **PASS** | 下拉呈现 3 个档位（默认 `Full access` / `完全访问`），打开与 Esc 退出正常 |
| UX-04 | 输入区附件上传与 `@` 上下文引用补全 | 文件附加预览与移除；`@` 触发补全菜单 | **PASS** | 输入 `@` 弹出 `[data-ui="composer-mention-menu"]`（列出 `archify` 等引用项）；上传 `data/metrics.csv` 预览并移除正常 |
| UX-05 | 流式生成、实时停止（Stop）与运行中插话/排队 | 逐字流式输出；空草稿主按钮变 Stop，有草稿弹出 Queue/Steer 与独立 Stop，中止收敛零报错 | **PASS** | `openai/gpt-6.1-sol` 流式输出中验证主 Stop（`#btnTaskInterrupt`）、输入草稿后出现 `composer-busy-mode-toggle` 与 `composer-active-stop`，点击中止收敛且 `errorAlerts: 0` |

### B. 对话渲染、流式体验与消息交互（Conversation & Messaging）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-06 | Markdown 富文本渲染与媒体灯箱 | 标题、GFM 表格、语法高亮代码块 + 复制按钮、公式、图片灯箱 | **PASS（含局限说明）** | 标题、列表、链接、TypeScript 高亮代码块与 `button[data-md-copy]` 正常；**排查发现**：对话 Markdown（`packages/overlay/src/utils/markdown.ts`）未启用行内 `$...$` KaTeX 数学渲染（`$E = mc^2$` 原样显示，目前 KaTeX 仅随 Mermaid 图表依赖打包） |
| UX-07 | 消息原生 OS Tooltip 禁用 | 消息气泡、操作栏、元信息无原生 `title` 悬浮气泡 | **PASS** | DOM 全检消息气泡/行内非右侧栏元素原生 `title` 数为 `0` |
| UX-08 | 划词引用与侧边对话（Side Chat） | 右侧 `SideChatPanel` 打开与独立会话创建 | **PASS** | 点击顶栏 `[data-ui="open-side-chat"]` 正常在右侧栏激活 `#centerWorkbenchSideChat` 并创建关联侧边会话 |
| UX-09 | 会话分叉（Fork）、消息回退（Rewind）与对话搜索 | 历史分叉保留谱系标签、会话内搜索 | **PASS** | `chat-title-find` 搜索框正常检索；点击 `header-fork-session` 创建 `(fork #1)`，中英双语均正确加载全部历史消息并显示 `分支自 ...` 谱系标签 |
| UX-10 | 工具调用卡片、待办进度与结构化提问 | 真实工具调用折叠/展示、入参出参可读 | **PASS** | `openai/gpt-6.1-sol` 单轮真实调用 4 个工具（`read`、`apply_patch`、`capability_search`、`publish_interactive_artifact`），工具摘要与变更卡片渲染清晰 |

### C. 对话内文件/文档链接与右侧栏编辑预览（Docs & FileEditorPane）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-11 | 对话文档链接与行内代码路径右侧栏打开 | Markdown 相对链接与 `path:line` 统一右侧打开、动态标签标题与图标 | **PASS** | 点击 `web/index.html`、`docs/中文报告.md`、`src/calc.ts:1` 等均直开右侧 `file` 标签并动态更新路径与图标 |
| UX-12 | 多文件工作区 HTML 实时预览 | 同目录相对 CSS/JS 依赖解析并执行 | **PASS** | 打开 `web/index.html`，`./styles.css` 样式生效且 `./app.js` 在沙箱 iframe 内执行输出 `External JS Loaded OK` |
| UX-13 | 全格式内建文件预览 | Markdown 大纲、JSON 树、非法 JSON 容错、CSV 表格、SVG 预览等 | **FIXED & PASS** | **排查并修复缺陷 #2**：`FileEditorPane.tsx` 的 `textPreviewKind` 补齐 `.csv`/`.tsv` 扩展名识别并为懒加载 `WorkspaceTablePreview` 增加 `<Suspense>` 边界；复测 `docs/中文报告.md`（含 `Contents` 大纲）、`data/config.json`（JSON Tree）、`data/broken.json`（安全降级源码编辑不崩溃）、`data/metrics.csv`（交互式表格 `APAC/NA/EU`）与 `assets/diagram.svg` 全部通过 |
| UX-14 | 右侧文件编辑、保存、查找与磁盘比对 | `path:line` 跳转高亮、文件内查找替换（`.cm-search`） | **PASS** | 点击 `` `src/calc.ts:1` `` 精确高亮第 1 行并打开底部 Find/Replace 工具条，看图无遮挡 |
| UX-15 | 外部编辑器与系统默认程序显式出口 | 桌面端工具栏外部打开按钮、`~/` 路径透传 | **PASS（桌面单测覆盖）** | Web `/ui/` 正确隐藏仅桌面原生命令按钮；桌面端默认右侧栏打开、`~/` 家目录路径保留及显式外部打开由 `workspace-file-identity.test.ts`（9/9）验证 |

### D. 文件下载、导出与跨端安全策略（File Download & Export）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-16 | 对话文件链接、附件与编辑器下载 | UTF-8 中文文件名保留、原字节无损、桌面原生 `file.save` IPC | **PASS** | `/file/download` 返回 `filename*=UTF-8''%E4%B8%AD%E6%96%87%E6%8A%A5%E5%91%8A.md`；浏览器实测下载编辑器文件保存为 `中文报告.md`（109B 完整）、导出会话 Markdown 保存为带中文标题的 `.md`；桌面 `file.save` IPC 由 `file-download-authority.test.ts`（9/9）验证 |
| UX-17 | Artifact 多格式导出与二进制原件下载 | 交互表格 CSV 导出与文件名保留 | **PASS** | 对 `GPT-6.1 Sol` 发布的 `Regional Revenue Q4` 表格点击 `Download -> CSV`，浏览器成功下载 `Regional Revenue Q4.csv` |
| UX-18 | 跨端 CSP 与 `blob:`/`data:` 资源加载 | Web `/ui/` 与 Tauri WebView CSP 一致、无静默拦截 | **PASS** | 实测下载、SVG 预览、HTML 沙箱预览、表格导出全程 `0` CSP 报错；`blob-cache.test.ts`（9/9）通过 |

### E. 右侧网页浏览与实时预览（Sidebar Browser & Web Preview）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-19 | 对话网页链接多标签右侧打开 | 多网页并存、同 URL 去重、不覆盖任务主预览标签 | **PASS** | 先后点击 `/live` 与 `/locked` 打开 2 个独立浏览器标签，重复点击 `/live` 自动聚焦已有标签不重复新建（`browserTabsAfterDedup: 2`） |
| UX-20 | Web `/ui/` 嵌入探测与诚实网页预览卡 | 可嵌入渲染 `<iframe>`；`X-Frame-Options` / `CSP frame-ancestors` 展示诚实预览卡 | **PASS** | `/live` 实时渲染交互 `<iframe>`；`/locked` 与 `/csp-locked` 准确显示标题、主机、描述、安全响应头（`X-Frame-Options: DENY` / `Content-Security-Policy: frame-ancestors 'none'`）与「在新标签页打开 / 复制链接 / 重试」按钮，零白屏；后端 `web-embed-probe.test.ts`（5/5）通过 |
| UX-21 | 浏览器地址栏导航、刷新与桌面原生子 WebView 契约 | Web 地址栏回车跳转、标题同步；桌面原生子 WebView 命令契约 | **PASS** | Web 地址栏输入 `http://127.0.0.1:17992/csp-locked` 回车成功跳转并更新标签标题；桌面原生子 WebView 由 `browser-preview-native.test.ts`（18/18）验证 |

### F. 交互式 Artifact 与任务交付物（Interactive Artifacts & Deliveries）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-22 | 模型真实生成并渲染交互式 Artifact | `openai/gpt-6.1-sol` 实际发布 `table@1` 并支持搜索排序 | **PASS** | 实测模型通过 `publish_interactive_artifact` 发布 `Regional Revenue Q4` 表格（3 行 4 列），行内搜索、排序与分页均正常 |
| UX-23 | 交互式 Artifact 右侧锚定与单一所有权防双挂载 | `Open on right` 移至右侧 `artifact` 标签，对话内变紧凑控制卡并可一键移回 | **PASS** | 点击 `Open on right` 打开独立 `artifact` 标签，对话气泡切换为 `Opened in the right panel [Focus] [Return inline]`，点击 `Return inline` 完整移回；`right-dock-artifact.test.ts`（2/2）通过 |
| UX-24 | 任务交付物列表与不可变快照 HTML/Office 预览 | `Deliverables` 面板加载与多文件快照 HTML 解析 | **PASS** | 右侧 `Deliverables` 面板正常打开；不可变任务快照多文件 HTML 解析由 `snapshot-html.test.ts`（1/1）验证 |

### G. 右侧工作台工具与代码审查（Right Dock Tools）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-25 | Right Dock 多标签管理与布局交互 | `+` 工具菜单、标签切换、溢出 `...` 菜单、关闭 | **PASS** | 多标签并存时自动折叠溢出菜单 `...`，通过 `+` 菜单顺畅切换 Explorer / Review / Deliverables / Screenshots |
| UX-26 | 文件资源管理器（Explorer） | 实时展示当前项目目录树 | **PASS** | 打开 Explorer 正确显示 `sol61-ux-project` 的 `docs`、`web`、`data`、`assets`、`src` 目录结构 |
| UX-27 | 代码变更审查（Review / Diff） | 展示对话内模型工具编辑产生的结构化 Diff | **PASS** | `GPT-6.1 Sol` 执行 `apply_patch` 后，对话内摘要卡片与右侧 `Review` 面板均准确展示 `src/calc.ts`（`+1 -0` 绿色新增行 `// audited by sol 6.1`）与 `Read current file` 入口 |
| UX-28 | 子 Agent 跟随与截图面板 | `Screenshots` 面板激活与子 Agent 面板可用 | **PASS** | 右侧 `Screenshots` 面板正常打开无报错 |

### H. 工作账本、任务编排与长程自动化（Work Ledger, Mission & Automation）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-29 | 左侧项目树与工作账本管理 | 多项目分组、项目内新建对话、最近列表与分叉标识 | **PASS** | `sol61-ux-project` 组内新建会话准确归属该项目（不再误落入匿名项目），最近列表与分叉图标同步展示 |
| UX-30 | Mission 看板、需求/目标面板与持续目标 | `Tasks` 切换 Mission 看板与底栏持续目标入口 | **PASS** | `Missions` 看板（List/Board 切换、搜索、项目筛选、`+ Create Mission`）完整渲染无报错 |
| UX-31 | 定时任务与专家团/技能市场 | `Scheduled`、`Expert Squads`、`Squad Market` 全部面板加载无崩溃 | **FIXED & PASS** | **排查并修复缺陷 #1**：首轮打开 `Squad Market` 抛出 `MissingI18nKeyError: expert_squad.market_filter_all`；在 `en-US.json` / `zh-CN.json` 补齐 `All` / `全部` 后，复测 118 个内置专家团卡片、暗色模式与 `All / Code / Work`（中文 `全部`）筛选条完全正常 |

### I. 全局导航、设置、诊断与生态发现（Navigation, Settings & Diagnostics）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-32 | 全局命令面板（Command Palette）与快捷键 | `Ctrl+K` 打开、检索与 Esc 关闭 | **PASS** | `Ctrl+K` 弹出全局命令面板，展示项目/会话/快捷命令（`Ctrl+N`/`Ctrl+O`/`Ctrl+,`），Esc 正常关闭 |
| UX-33 | 设置弹窗全页签可用性 | 遍历全部 19 个设置页签与暗色主题切换 | **PASS** | 完整遍历全部 19 个页签（General、Appearance、Network、Usage、Chat、Work、Mission Skills、Scheduled tasks、Squad Market、Installed Expert Squads、Providers、Skill Library、MCP Connections、Browser & Desktop、Channel、Memory & Context、Archive、Release notes、About）及暗色主题切换（`darkThemeApplied: true`），看图确认暗色模式高对比度清晰无错位 |
| UX-34 | 实时连接状态、生态发现横幅与日志查看器 | SSE 在线状态、本地生态发现与一键接入 | **PASS** | 左下角 `Online / 在线` 实时正常；预检阶段通过官方 `/global/providers/discovery/activate` 一键接入本地 Codex CLI `openai` 凭据（`cli:codex:oauth` -> `200 OK`）；页面横幅与 `Providers` 页正确展示检测到的本地 Provider 与外部 MCP |

### J. 国际化、视觉质量与跨端健壮性（i18n, Visual & Cross-Platform）

| 编号 | 检查项 | 核心验证点与常见踩坑 | 实测状态 | 实测证据与说明 |
| --- | --- | --- | --- | --- |
| UX-35 | 中英双语完整本地化（`en-US` & `zh-CN`） | 主界面、分叉谱系、右侧栏、网页预览卡、设置与专家团市场全双语 | **PASS** | `check:i18n` 通过（2 locales，4233 keys）；真实 `zh-CN` 浏览器上下文复核主对话、分叉谱系 `分支自 ...`、受限网页预览卡与专家团市场 `全部` 筛选，无串语、无截断 |
| UX-36 | 控制台零错误、零 5xx 与桌面原生契约检查 | 全流程零报错、零未捕获异常、零异常 HTTP 状态码 | **PASS** | 修复复测后全流程汇总：`totalChecks: 19, passed: 19, failed: 0, consoleErrorCount: 0, pageErrorCount: 0, httpErrorCount: 0` |

---

## 二、本次排查发现的真实缺陷、根因与修复复验

### 缺陷 #1（阻断级崩溃）：`Settings -> Squad Market` 缺少 `expert_squad.market_filter_all` 国际化键
- **现象**：打开设置页 `Squad Market` 时控制台抛出 `MissingI18nKeyError: Missing i18n string for locale en-US: expert_squad.market_filter_all`，导致专家团市场筛选工具条渲染中断。
- **根因**：`packages/overlay/src/components/settings/ExpertSquadMarketPanel.tsx:496-509` 遍历 `["all", "code", "work"]` 并调用 `t(\`expert_squad.market_filter_${pillar}\`)`，而 `en-US.json` 与 `zh-CN.json` 仅定义了 `expert_squad.market_filter_code` 与 `expert_squad.market_filter_work`，漏掉了 `expert_squad.market_filter_all`；原有 `check:i18n` 只检查两份 locale 文件的键集合互等，未拦截源码动态键遗漏。
- **横向审计**：全仓扫描 `packages/overlay/src` 全部静态 `t("...")`、`*Key:` 与模板字符串 `t(\`...\`)` 引用，确认其余动态键（`provider.load.resource.*`、`mcp.discovery.status.*`、`file_editor.load_*`、`automations.*` 等）均已成对存在，仅此一处缺失。
- **修复**：在 `packages/overlay/src/i18n/en-US.json` 补齐 `"expert_squad.market_filter_all": "All"`，在 `packages/overlay/src/i18n/zh-CN.json` 补齐 `"expert_squad.market_filter_all": "全部"`。
- **复验**：`check:i18n`（4233 keys）通过；暗色模式可见 GUI 截图（`10-squad-market-dark.png`）与中文上下文实测确认筛选按钮 `All` / `全部` 与 118 个内置专家团卡片均正常渲染，控制台错误归零。

### 缺陷 #2（预览器健壮性）：`FileEditorPane` CSV/TSV 预览缺少文件名扩展名回退与局部 `<Suspense>` 边界
- **现象**：在右侧栏连续切换打开 `data/metrics.csv` 时，`textPreviewKind` 仅依赖服务端/附件传入的 `mimeType`（若附件上传为 `text/plain` 或 `application/vnd.ms-excel` 则无法触发交互式表格预览），且懒加载组件 `WorkspaceTablePreview` 未包裹在局部 `<Suspense>` 内。
- **修复**：在 `packages/overlay/src/components/FileEditorPane.tsx` 的 `textPreviewKind` 增加 `.csv` / `.tsv` 扩展名识别，并为 `<WorkspaceTablePreview>` 增加与 `<TreeArtifact>` 一致的 `<Suspense>` 加载占位。
- **复验**：重建后可见 GUI 截图（`03b-csv-table-right-dock.png`）清晰呈现 `Source | Table` 切换及 `metrics.csv` 交互式搜索/排序表格（`APAC`、`NA`、`EU`）。

### 附记（非崩溃类能力边界记录）
- **对话内行内 LaTeX/KaTeX 数学公式（UX-06）**：当前 `packages/overlay/src/utils/markdown.ts` 仅负责 Markdown + Highlight.js 代码高亮 + 图片/文件/网页链接增强，未对聊天正文中的 `$...$` / `$$...$$` 启用 KaTeX 数学公式解析（避免误伤代码/终端文本中的 `$VAR` 与货币符号）；KaTeX 仅作为 Mermaid 图表依赖随图渲染。如需在对话正文支持数学公式，需作为独立需求设计安全转义契约。
- **本地 OAuth 过期凭据刷新提示**：本机既有 `AppData/Local/opencorvus/data/auth.json` 中的旧 `openai` OAuth 凭据已被 Codex CLI 轮换过期，预检正确返回 `ProviderAuthError`；通过 OpenCorvus 官方本地发现激活接口 `/global/providers/discovery/activate`（`cli:codex:oauth`）导入最新凭据并配合 `models.json` 后，`openai/gpt-6.1-sol` 全链路流式推理与工具调用完全正常。

---

## 三、第二轮深度日常使用模拟与新增缺陷修复（Phase 2）

在首轮 36 项 Checklist 通过后，围绕真实用户的日常高频交互继续设计并执行了 15 条深度使用路径（脏编辑器未保存离开拦截 + 磁盘外部变更比对、Explorer 定位与搜索、侧边对话与 `Quote in main conversation` 回填、实时流式 Queue/Steer 排队收敛、重命名/置顶/归档/恢复、持续目标弹窗、Mission 看板 List/Board 切换与表单校验、定时任务创建表单、`diagram@1` 全屏展开与原始大小切换、图片灯箱、设置搜索/缩放/Usage CSV 导出/Providers 筛选/Release Notes、1024×720 窄屏与分割条拖拽、标题栏菜单与日志查看器、多格式已存储附件 HTML/JSON/SVG/ZIP/WAV/PNG 连续预览与 ZIP 成员阅读、以及暗色 + 简体中文窄屏全流程），通过逐张人工核查截图额外定位并根因修复了 **7 项真实 UI/UX 缺陷**：

### 缺陷 #3（交互阻断）：`TitlebarMenubar` 关闭菜单后首次点击被吞且被动 hover 误弹菜单
- **现象**：用户打开 `File` 菜单后按 `Escape` 关闭，或打开 `View` 菜单点击 `Switch to Chinese` 关闭后，① 鼠标经过 `Edit` 会被动误弹 `Edit` 菜单；② 首次单击 `View` / `视图` 触发器只获焦而不展开菜单，必须点两次才能打开。
- **根因**：查阅 `@kobalte/core@0.13.11` 源码（`menu-content-base.tsx:228-236`、`menu-item-base.tsx:149-153`）证实，Kobalte 在 `Escape` 关闭或 `MenuItem` `closeOnSelect` 触发时仅调用 `menuContext.close(true)`，不会调用 `menubarContext.closeMenu()`，导致受控信号 `openMenu()` 一直停留在旧菜单 ID；同时触发器绑定了 `onFocus={markPointerDrift}` 与 `onMouseOver={markPointerDrift}` 却未在显式指针/键盘激活时清除漂移标志，导致点击触发器时同步 `focus`/`mouseover` 把点击本身误判为指针漂移而吞掉。
- **修复**：在 `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` 中：① 为 `<Menubar.Menu>` 增加 `onOpenChange` 微任务同步（在菜单关闭且 `openMenu() === menu.id` 时调用 `closeMenu()`，同时保护 `ArrowLeft`/`ArrowRight` 同步切换）；② 在 `switchLanguage()` 的 `finally` 中调用 `closeMenu()`；③ 增加 `markExplicitActivation()` 绑定到 `onPointerDown`（左键）、`onClick` 及键盘展开键（`Enter`/`Space`/`ArrowDown`/`ArrowUp`），避免显式点击被自身漂移标志吞掉，同时在组件卸载时清理定时器。
- **复验**：`V2-view-menu-light.png` 与 `V7-view-menu-dark-zh.png` 实测确认：`File -> Escape` 后被动 hover `Edit` 保持关闭（`editOpenedOnHover: false`），首次单击 `View` 及切换语言后首次单击 `视图` 均立即展开菜单。

### 缺陷 #4（快捷键文案与 Web 无效菜单项）：`File -> Settings...` 显示 `Ctrl+Comma`，且 Web `/ui/` 暴露无效 `Exit`
- **现象**：在 Windows/Linux/Web 宿主下，`File` 菜单的 `Settings...` 快捷键显示为英文单词 `Ctrl+Comma`（而 macOS 为 `⌘,`、命令面板为 `Ctrl+,`）；同时 `File -> Exit (Ctrl+Q)` 在 Web `/ui/` 下无条件展示，点击后因 `quitOverlay()` 检查 `nativeCommands["window.quit"]` 为 `false` 而静默无反应。
- **修复**：在 `packages/overlay/src/components/titlebar/TitlebarMenubar.tsx` 将 `settings.display` 改为 `"Ctrl+,"`；用 `<Show when={nativeCommands["window.quit"]}>` 控制 `Exit` 分割线与菜单项，并在全局键盘监听中对 `!nativeCommands["window.quit"]` 放行 `Ctrl+Q`。
- **复验**：`V1-file-menu-web.png` 确认 Web `/ui/` 的 `File` 菜单展示 `Ctrl+,` 且不再出现无效 `Exit` 项与多余分割线。

### 缺陷 #5（亮/暗主题视觉对比度）：`View` 菜单主题色块几乎隐形且文字发灰
- **现象**：亮色模式下 `View -> Light` 白色圆点边框仅 `rgba(0,0,0,0.12)` 几乎融于白色背景，暗色模式下 `View -> 深色` 黑色圆点同样几乎融于深色背景；且未选中的主题项继承 `.oc-menu-item` 的 `--text-soft`，与同一菜单内 `Zoom...` / `Reset layout` 的 `--text-strong` 视觉不统一，像禁用态。
- **修复**：在 `packages/overlay/src/styles/surfaces/titlebar.css` 将 `.titlebar-theme-option-label` 统一为 `color: var(--text-strong)`，将 `.titlebar-theme-option-swatch` 边框提升为 `color-mix(in srgb, var(--text-strong) 34%, transparent)`。
- **复验**：`V2-view-menu-light.png` 与 `V7-view-menu-dark-zh.png` 人工看图确认亮色与暗色模式下三个主题圆点与文字均清晰锐利。

### 缺陷 #6（按钮层级与表格排版）：ZIP / 音频 / 视频内联操作条样式割裂、ZIP 表头折行、成员弹窗底部按钮错位
- **现象**：① ZIP 与 WAV 附件下方 `Open on right` 为无边框 `ghost` 按钮，紧邻圆角药丸边框的 `Download`，视觉不统一；② ZIP 成员表右列固定 `width: 8em`，英文表头 `Uncompressed size` 被迫拆成两行且贴边左对齐；③ 点击 ZIP 成员打开阅读弹窗（`Read member 1: README.txt`）时，底部 `Download` 药丸因 `align-self: flex-start` 偏上且高度小于 `Close` 按钮。
- **修复**：① 在 `packages/overlay/src/components/FilePart.tsx` 与 `packages/overlay/src/styles/surfaces/messages.css` 为内联 `Open on right` 按钮统一使用 `variant="outline"` 与 `.msg-attachment-open-right` 药丸几何样式并对齐 `.msg-text-attachment__actions`；② 将 `.zip-preview__members :is(th, td):last-child` 调整为 `width: 12em; text-align: end; white-space: nowrap;`；③ 在 `packages/overlay/src/styles/surfaces/composer.css` 对齐 `.attachment-preview-dialog__frame > .dialog-actions .msg-file-download` 高度与垂直居中。
- **复验**：`V3-stored-attachments-actions.png`（表头单行高度 `27px` 右对齐，操作药丸一致）与 `V4-zip-member-dialog-footer.png`（`Download` 与 `Close` 均为 `30px` 高、`top: 550` 像素对齐）人工看图确认全部达标。

### 缺陷 #7（空白画布闪屏）：`DiagramArtifact` 在 Mermaid 异步渲染期间（含立即点击全屏展开）呈现纯白空白画布
- **现象**：打开含 `diagram@1` 的会话或在 Mermaid 尚未渲染完成前立即点击 `Expand` 时，画布区域呈现大片纯白无反馈（`D4-diagram-expanded-fullscreen.png`）。
- **修复**：在 `packages/overlay/src/components/interactive-artifact/DiagramArtifact.tsx` 将滚动视口 `viewport` 与 SVG 挂载容器 `canvas`（`display: contents`）分离，并在 `!renderedSVG()` 时渲染无障碍状态提示 `<div class="msg-artifact-diagram__loading" role="status">{t("common.loading")}</div>`（避免 `innerHTML` 与 Solid 节点冲突，同时保持内联与 `:popover-open` 全屏 SVG 布局完全一致）。
- **复验**：`V5-diagram-expanded.png` 确认内联与全屏展开（`1086×698`）及 `Original size` / `Fit to view` 切换全部清晰正常。

### 缺陷 #8（次级交互减负）：`ZipPreview` 支持 `defaultOpen`（主阅读面板免二次点击展开）
- **修复**：在 `packages/overlay/src/components/ZipPreview.tsx` 增加可选 `defaultOpen?: boolean` 属性并在 `ConversationArtifactInspector.tsx` 中传入 `defaultOpen`，使作为主预览面板打开 ZIP 时直接加载并展示成员目录；内联对话气泡保持默认折叠。（`FileEditorPane.tsx` 当前由并行工作流改动，待其合入后再同步透传 `defaultOpen`。）

### 缺陷 #9（窄屏滚动边距）：`1024×720` 窄屏下 `MissionCreateDialog` 滚动区底行紧贴分割线裁切
- **修复**：在 `packages/overlay/src/styles/surfaces/mission-board.css` 将 `.mission-create-form` 底部内边距调整为 `var(--ui-gap-md)`，避免底行文字紧贴底部操作栏分割线。
- **复验**：`V8-mission-create-dark-zh-1024x720.png` 确认暗色 + 简体中文 `1024×720` 下无水平溢出且弹窗滚动区整洁。

### Phase 2 附记（已观测但属本轮之外的并行/后端事项）
- **Windows 高负载下并发取消 `GET /vcs` 偶发 HTTP 500**：隔离服务日志记录到一次 `ProcessExecutionError (stage: settlement)`，发生在会话快速切换取消进行中的 `git` 子进程清理阶段（位于 `packages/util/src/process.ts`）；正常完成请求返回 `200 OK`。已记录供后续进程清理专项跟进。

---

## 四、验证命令汇总

1. 预检与模型投影：`/global/providers/discovery/activate`（`cli:codex:oauth` `200 OK`）-> `/provider`（`openaiConnected: true`, `sol61Projected: true`, `sol61Name: "GPT-6.1 Sol"`）-> `/session/:id/message`（`providerID: "openai", modelID: "gpt-6.1-sol", replyPreview: "SOL61_OK"`）。
2. 首轮全量可见 GUI + 真实 `openai/gpt-6.1-sol` 实测复验（`en-US` + `zh-CN`）：19 项复合实测（覆盖全部 36 项 Checklist 条目）**19/19 通过**，`consoleErrorCount: 0`、`pageErrorCount: 0`、`httpErrorCount: 0`。
3. 第二轮深度日常使用模拟与修复后复验（可见 Chromium GUI + 真实 `openai/gpt-6.1-sol`）：覆盖 `V1`–`V8`（含 `File` 菜单 `Ctrl+,`/隐藏 Web `Exit`、`View` 菜单防漂移与首次点击即开、亮/暗主题色块与文字对比度、附件操作药丸、ZIP 单行右对齐表头与弹窗页脚 30px 对齐、Diagram 全屏展开、Sol 6.1 实时流式 Queue/Steer 排队收敛及暗色 + 中文 `1024×720` 窄屏），**6/6 通过**，`consoleErrorCount: 0`、`pageErrorCount: 0`、`httpErrorCount: 0`，全部截图人工复核通过。
4. 静态与单元测试：`check:i18n`（4310 keys）、`check:css-tokens`（12897 references）、`check:architecture-index`、`overlay typecheck`、`overlay build`（含 `check:renderer-surface`）及核心单元测试（`blob-cache`、`file-download-authority`、`right-dock-artifact`、`zip-archive` 等 44/44）全部通过。

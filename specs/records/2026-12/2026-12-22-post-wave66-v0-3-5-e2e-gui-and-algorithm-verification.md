# Post-Wave 66（v0.3.5 / `e4b302346`）全链路算法与可见桌面端 GUI 端到端验证与缺陷修复方案

- **日期**：2026-12-22
- **审计基线**：`e4b302346`（版本 `0.3.5`，涵盖自 `79ec759ae` 以来 80+ 提交：Round 9–11 Waves 48–66、动态环 707→0 收敛、全仓 0 `any`、Overlay 24 个 TS/TSX 拆分与 12 个巨石 CSS 拆分、VCS 破坏性操作前置条件、Scheduler/Cancellation/OAuth/SSE/Rewind/Office/PTY 加固、以及 `0.3.2`–`0.3.5` 发布改动）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用前序要求：基于当前最新代码以真实 OpenAI 凭据执行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法全链路验证，深入排查并修复所有真实前端与算法缺陷，不得替换为其他模型服务商）。
- **验收指标**：
  1. **全仓静态与治理门禁全绿**：`packages/overlay` 生产构建（`dist-vite` + `check:renderer-surface`）、`typecheck`、`check:i18n`、`check:css-tokens`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`check:dead-code`、`api:routes-check`、`docs:check`、`check:architecture-index`、`check:package-topology`、`check:module-topology`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`version:check`。
  2. **全新隔离冷启动与真实 OpenAI 前置校验**：在独立目录 `gui-e2e-v035-home` 与独立端口 `127.0.0.1:15849` 冷启动 OpenCorvus 开发模式服务（不触碰宿主机运行中服务与默认用户数据库），同时绑定有效 OpenAI 凭据（清空 `refresh` 防止轮换宿主机令牌）与匹配模型目录 `models.json`，在任何对话或任务前分别验证 Provider 凭据可用、目标模型 `openai/gpt-6.1-sol` 已投影、实际流式请求模型一致。
  3. **可见桌面端浏览器（Node.js Playwright `headless: false`、`1440×900`）全场景实测与逐张人工审阅截图**，重点验证 Waves 48–66 大规模 CSS 拆分、Overlay 拆分、VCS/PTY/Browser/Scheduler/Rewind/Habit Guard/Mission 改动，确保 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx、无视觉重叠/样式回归/对比度退化/未翻译文案/状态漂移**：
     - 欢迎页（Homepage）双语（`en-US` Light / `zh-CN` Dark）与首条消息真实流式发送（自动创建工作区、无消息丢失）。
     - 真实工作区编码任务（Code/Work 模式）：多轮真实工具调用（读写文件、`apply_patch`、执行 `bun test` 验证修复）、实时 `token/s` 与 KV Cache 命中计量、File changes 摘要卡。
     - 流式中断（Stop）与立即续聊收敛、会话历史切回与多会话渲染。
     - **Session Rewind / Fork（会话回退与分叉）或 Git VCS 变更审阅 + 暂存/提交交互**（重点覆盖 Wave 48/50 改动）。
     - **右侧停靠栏（Right Dock）全量工作台**（重点覆盖 Wave 56/65 CSS 与控制器拆分）：
       - Explorer（目录树、Git 状态标记、新建文件、CodeMirror 编辑并 `Ctrl+S` 落盘）；
       - 全文搜索（Workspace Search，`Ctrl+Shift+F`）；
       - 变更审阅（Review / Session & Git Diff 视图切换、行内 diff）；
       - 内置终端（Terminal PTY：真实 Windows PowerShell 启动并执行命令回显）；
       - 浏览器实时预览（Browser Preview：加载本地 HTTP 页面并点击交互）；
       - 自进化面板（Self-Evolution / RSI Dock）。
     - **真实 OpenAI Mission（多步任务）+ Dynamic 专家团全链路**：通过 `+ Create Mission` 创建 `Code` 类型任务，验证 `Mission Orchestrator -> Child Task -> dynamic-builder -> dynamic-verifier -> Task 结算 -> Mission 自动唤醒 -> 终态收敛（accepted/completed）`，核查无调度/队列/唤醒/终态收敛异常，且磁盘代码与 `bun test` 实测通过。
     - **定时任务（Scheduled Automations）**创建与删除闭环（覆盖 Wave 48 RFC 5545 校验与统一 400/200 契约）。
     - **设置全页与双语深浅色对齐**：外观（浅色/深色主题、中英文切换）、通用、模型服务商、专家团市场、记忆与上下文（验证 Bug #28 零 404 回归与 Habit Delivery Guard）、更新日志（验证展示 `v0.3.5` 中英文正式版更新日志）。
  4. 对检出的任何真实缺陷完成深度根因分析、正向契约测试修复、重新构建与可见 GUI 复拍复核；按 `AGENTS.md` 第六节提交并推送。
- **硬约束**：
  - 严禁触碰宿主机运行中服务、默认用户 AppData 数据库或无关进程；保持隔离 `auth.json` 中 `refresh: ""`。
  - 禁止新增、修改或运行任何 UI 自动化测试；仅使用可见浏览器真实操作 + `read_file` 人工视觉复核。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入任何日志、spec 或提交。
- **已读资料与前期搜索结果**：
  - `git status --short` 为空（共享工作区与索引干净），`HEAD = e4b302346`（与 `origin/main` 同步），`packages/overlay/package.json` 版本为 `0.3.5`。
  - 相对上次验证基线 `79ec759ae` 新增 80+ 代码提交（Waves 48–66、`0.3.2`–`0.3.5` 发布），核心变更为大规模 Overlay TS/TSX 与 CSS 拆分、后端动态循环清零、全仓 0 `any`、VCS/Scheduler/PTY/Office/Preview/Rewind 硬化。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #30** | P1 | 前端 / 右侧停靠栏内置终端（Terminal） | 在不含根目录 `package.json` 的工作区（如新建 Quick Workspace、Python/Rust/文档项目）中打开右侧停靠栏 Terminal 面板，浏览器发出 `404 GET /file/content?directory=...&path=package.json&includeDiff=false` 并输出控制台错误 `Failed to load resource: the server responded with a status of 404 (Not Found)`。 | `packages/overlay/src/components/terminal/panel.ts:57-66` 为展示脚本快捷入口，直接试探性请求 `GET /file/content?path=package.json` 并用空 `.catch()` 吞掉 404，未使用项目现有元数据探测原语 `loadFileEntries`（`POST /file/stat` 在文件缺席时直接返回 HTTP 200 `[]`）。全仓排查 `packages/overlay/src` 全部 3 处 `file/content` 调用点，此为全前端最后一处试探性 404 读取。 | 抽取导出 `loadProjectPackageScripts(directory, authority, signal)`，先复用现有原语 `loadFileEntries(["package.json"], { directory, authority }, signal)`（HTTP 200），仅在命中 `entry.path === "package.json" && entry.type === "file"` 时再读取 `file/content` 并解析脚本；补齐正向契约单元测试并在无 `package.json` 的工作区中实测打开 Terminal 复核 0 HTTP 404 / 0 console errors。 | 已修复并复验通过（0 HTTP 4xx/5xx、0 console errors） |

---

## 二、端到端验证执行记录

### 2.1 全仓静态与治理门禁（基线 `e4b302346` / `v0.3.5`）
- `packages/overlay` 生产构建（`dist-vite` + `check:renderer-surface`）：PASS（修复 Bug #30 后二次构建 PASS）。
- `typecheck`（全部 9 个 workspace 包、`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations` OCV2 v25、`check:expert-squad-types`）：PASS。
- `check:i18n`（2 locales, 5375 keys）、`check:css-tokens`（14,131 references, 116 stylesheets, 787 TS/TSX files, 全套 Dark/Light WCAG 对比度）、`check:dead-code`（Knip 0 findings）、`check:control-state-redundancy`（57 tables）、`check:control-lease-owners`（21 owners, 23 acquire sites）、`check:expert-squad-topology`（122 manifests, 133 workflows）、`check:expert-squad-capabilities`（122/122 validated）、`api:routes-check`（68 files, 14 streams）、`docs:check`（471 ops, 28 groups）、`check:architecture-index`（21 docs）、`check:package-topology`（10 packages）、`check:module-topology`（1,927 modules, 11,237 full runtime edges, 0 static cycles, 0 dynamic cycles / SCC 0, 0 server cycles, 11 clean imports）、`version:check`（`0.3.5`）：全部 PASS。

### 2.2 全新冷启动隔离真实 OpenAI（`openai/gpt-6.1-sol`）可见桌面端 GUI 实测
- 隔离环境：`http://127.0.0.1:15849/ui/`，全新 `gui-e2e-v035-home`（冷启动 OCV2 v25 数据库，有效 OpenAI OAuth 访问凭据且 `refresh: ""` + 匹配 `models.json`）与独立 Git 仓库 `gui-e2e-v035-workspace`（`src/pricing.ts`、`test/pricing.test.ts`、`preview.html`）。
- 前置探测：`openai` 已认证、`gpt-6.1-sol` 已投影（13 models）、流式实测 `PROBE_OPENAI: 200 openai/gpt-6.1-sol ms=3148 finish=stop error=null reply=V035_OPENAI_READY`。
- **Pass A（冷启动全场景探索）**：
  - 欢迎页（`v0.3.5`、`GPT-6.1 Sol`、`Full access`）与首条消息自动建工作区（`Hello, 19 × 7 equals 133.`，150 tokens/s）：PASS。
  - 运行中排队 + 中途 Stop（队列暂停条 `1 queued · Paused · Resume all · Clear`）+ 续聊双双收敛（45 项清单与单句总结，Cache hit 65%，45.4 tokens/s）：PASS。
  - Right Dock 内置终端（PowerShell 回显 `V035_PTY_OK`、OSC 历史计数 `1`）、浏览器预览（`http://127.0.0.1:50743/preview.html` 交互点击 `Trigger Action -> Preview Interactive OK`）、Explorer 新建编辑保存 `v035-note.txt`（`No unsaved changes`）、自进化面板（Evolution Dock）：全部视觉审阅 PASS。
  - 检出 **Bug #30**（无 `package.json` 工作区打开 Terminal 触发 `404 GET /file/content?path=package.json`）；同时意外实测跨工作区边界保护（误向空白临时工作区下发 Mission 时，编排器拒绝捏造文件、通过 `Delegated message -> Coordinate scheduling` 协作保护边界并收敛至 `Attention / Blocked · 2 unmet`）。
- **Pass B（Bug #30 修复后零报错复验 + 实仓 Mission + 双语全设置页）**：
  - 单元测试：`bun run --cwd packages/overlay test:unit test/terminal-panel-scripts.test.ts` 2/2 PASS（验证 `package.json` 缺席时仅执行 `POST file/stat` 返回 `undefined`，存在时读取并解析 `scripts`）。
  - **Bug #30 实机复验**：在无 `package.json` 的空白 `Workspace e55628` 中打开 Terminal，**0 HTTP 404、0 console errors**。
  - **真实 OpenAI Mission + Dynamic 专家团全链路（`gui-e2e-v035-workspace`）**：经 `+ Create Mission` 定向 `gui-e2e-v035-workspace`（`Code` / `Dynamic`），执行添加 `applyTaxCents` 导出与单元测试任务，自主发现并一并修复基线 `applyCouponCents` 符号缺陷，经独立验证器复测通过（`bun test` 3/3 pass, 0 fail），Mission 自动唤醒并终态收敛为 **`outcome: "accepted"`**（顶栏绿标 `Completed`，2 turns 15 steps，856K tokens，Cache hit 91%，77.8 tokens/s）。
  - **实仓 Right Dock**：`Search` 检索 `applyTaxCents` 命中 2 文件 3 处，`Review -> Git` 展示 `main` 分支与 5 项变更无报错。
  - **全量设置与双语深浅色对齐（`en-US` Light & `zh-CN` Dark）**：外观、通用、定时任务、模型服务商、记忆与上下文（验证 Bug #28 保持 0 404 且真实整理项目 `MEMORY.MD`）、中英文 `v0.3.5` 更新日志、对话、多步任务看板（同时展示 `待处理 1` 与 `已完成 1`）、中文深色欢迎页全部逐张审阅 PASS。
  - **Pass B + 实仓补拍全链路统计**：`CONSOLE_ERRORS: []`、`PAGE_ERRORS: []`、`HTTP_ERRORS: []`。

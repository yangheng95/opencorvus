# Post-Wave 47 全链路算法与可见桌面端 GUI 深度端到端验证与缺陷修复方案

- **日期**：2026-12-21
- **审计基线**：`773ad09b9`（涵盖 Round 7–9 Waves 37–47、`Habit Delivery Guard`、Overlay 巨石控制器拆分、Browser/Preview/Artifact 与 RSI/Memory/Plugin 重构）

## Recall

- **用户原始要求**：基于当前最新代码再次执行端到端图形用户界面（Graphical User Interface，简称 GUI）验证，确保算法与前端不存在缺陷。
- **验收指标**：
  1. 全仓静态门禁与治理检查全绿：`packages/overlay` 生产构建（`dist-vite` + `check:renderer-surface`）、`check:i18n`、`check:css-tokens`、`check:database-migrations`、`check:control-state-redundancy`、`check:control-lease-owners`、`api:routes-check`、`docs:check`、`check:architecture-index`、`check:package-topology`、`check:module-topology`、`typecheck`，以及 `packages/overlay` 非 UI 单元测试与 `script/generate.ts` 固定点检查。
  2. 以完全隔离的 `OPENCORVUS_HOME` 与隔离端口启动开发模式 OpenCorvus 服务（`http://127.0.0.1:<port>/ui`），同时复制真实 Provider 凭据 `auth.json` 与模型目录 `models.json`，在发起任何真实对话/任务前分别验证 Provider 凭据可用、目标模型已投影、以及实际请求模型完全一致（不泄露任何凭据内容）。
  3. 使用 Windows 上由 Node.js 启动的 **可见桌面端浏览器**（Playwright `headless: false`、`1440×900`）覆盖完整真实用户旅程，并逐张通过 `read_file` 人工审阅所有截图，确保 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx、无视觉重叠/裁切/截断/未翻译文案/状态漂移**：
     - 欢迎页（Homepage）双语（`en-US` / `zh-CN`）与浅色/深色主题切换、快捷工作区创建与首条消息真实发送（复核 Bug #16 与 Wave 44–45 Composer 重构）。
     - 真实模型对话（Work / Code 模式）：流式文本与实时 `token/s` 计量、真实工具调用（读写工作区文件/执行命令）、流式中断（Stop）与续聊、会话切回与历史渲染。
     - 专家团 / Mission（任务）工作流：在真实模型下发起一个中等范围的任务/专家团工作流或新建任务，核验 Work Ledger 投影、子智能体/任务卡片、执行状态收敛与产物展示。
     - 右侧停靠栏（Right Dock）全量工作台（重点覆盖 Wave 45–47 拆分模块）：
       - 文件资源管理器（File Explorer）：新建、编辑、保存、重命名、删除文件与刷新；
       - 多标签代码编辑器（File Editor）：语法高亮、编辑保存与关闭标签；
       - 工作区搜索（Workspace Search）：全文检索与跳转；
       - Git 变更面板（VCS / Changes）：修改文件 diff 查看与暂存；
       - 内置终端（Terminal / PTY）：新建真实终端标签、执行命令并核验输出；
       - 浏览器实时预览（Browser Preview）：打开本地/示例页面并检查工具栏与 DevTools；
       - 自进化面板（Self-Evolution / RSI）：核验状态加载、时间窗与摘要视图。
     - 设置面板（Settings）：通用设置（语言/主题）、模型服务商（Providers）、技能与专家团（Skills & Expert Squads）、定时任务（Scheduled Automations）、记忆与上下文（Memory & Context，含 Habit Delivery Guard 设置）、更新日志（Release Notes，确认展示 `0.3.1beta`）。
  4. 对发现的所有真实算法、后端、前端、工具链或视觉缺陷完成根因分析、正向契约测试修复与可见 GUI 复拍复核；最终按 `AGENTS.md` 第六节以隔离索引提交并推送。
- **硬约束**：
  - 严禁触碰宿主机运行中的 `127.0.0.1:7878` / `127.0.0.1:15124` 服务、默认用户 AppData 数据库或无关工作区改动。
  - 禁止新增、修改或运行任何 UI 自动化测试；UI 验收仅采用可见浏览器真实操作 + 截图人工视觉复核。
  - 禁止负向断言测试、后备路径（fallback）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得进入任何日志、spec 或提交。
- **已读资料与前期搜索结果**：
  - 基线 `773ad09b9` 相对 `0.3.1beta`（`90e5795c2`）新增 15 个提交（Waves 37–47、`Habit Delivery Guard`、英文 RSI 宣传片/文案等）。
  - 检查近期 CI 运行 `50679728864`（`b0ef63ba8`，Wave 45）发现 `verify` 阶段已存在真实回归 **Bug #25**：Wave 41（`8f9dffc40`）将 `packages/web/src/content/public-market-zh-*.ts` 拆迁为 `packages/web/src/content/market-zh/index.ts`（`a.ts`–`w.ts`），但遗漏更新 `packages/opencorvus/script/generate-expert-squad-localization.ts:49-77`，导致 `script/generate.ts` 抛出 `Expert squad search localization found no translation modules`。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #25** | P0 | 构建/生成链 / 专家团搜索本地化 | CI `verify`（`50679728864`）与本地 `bun ./script/generate.ts` 失败：`Expert squad search localization found no translation modules in .../packages/web/src/content`。 | Wave 41（`8f9dffc40`）将 `packages/web/src/content/public-market-zh-{01-35,36-67,68-99,tenth-batch}.ts` 拆分为 `packages/web/src/content/market-zh/{index,a..w}.ts`（导出唯一聚合源 `publicMarketZhTranslations`），但 `packages/opencorvus/script/generate-expert-squad-localization.ts` 仍按旧正则 `/^public-market-zh-.+\.ts$/u` 扫描 `packages/web/src/content`。 | 将 `generate-expert-squad-localization.ts` 的翻译加载源切换为单一权威入口 `packages/web/src/content/market-zh/index.ts`（读取 `publicMarketZhTranslations` 并校验非空与键格式），消除文件正则漂移；运行 `generate-expert-squad-localization.ts` 固定点验证。 | 已修复并验证通过 |
| **Bug #28** | P1 | 前端与后端 / 记忆与习惯质检 | 在不含 `.opencorvus/MEMORY.md` 的项目中打开 `Settings -> Memory & Context`（中英文浅色/深色均复现），浏览器发出 `404 GET /file/content?path=.opencorvus%2FMEMORY.md&includeDiff=false` 并输出控制台错误 `Failed to load resource: the server responded with a status of 404 (Not Found)`。 | `HabitGuardSection.tsx` 为判断工作区记忆是否存在，绕开后端单一事实来源 `MemoryInjection.readWorkspaceMemoryMarkdown(Instance.directory)`，调用 `project-memory.ts` 的 `hasWorkspaceMemory()` 试探性请求 `/file/content` 并吞掉 404 `FileNotFoundError`，形成双源判断并触发浏览器级 HTTP 404 控制台报错。 | 由服务端 `GET /experimental/project-memory` 与 `POST /experimental/project-memory/organize` 直接通过唯一权威读取函数 `MemoryInjection.readWorkspaceMemoryMarkdown(Instance.directory)` 计算并返回 `hasWorkspaceMemory: boolean`（HTTP 200、不创建任何文件）；同步更新 OpenAPI/SDK/API 文档，删除前端 `hasWorkspaceMemory()` 试探函数，使 `HabitGuardSection` 直接消费 `activeProjectMemoryDocument()?.hasWorkspaceMemory` 并在 `fileWorkbenchRevision()` 变更时通过 `refreshProjectMemory()` 刷新。 | 已修复并复验通过（0 HTTP 4xx/5xx、0 console errors） |
| **Bug #29** | P1 | 前端单测运行器 / Solid 响应式测试条件 | 运行 `bun run --cwd packages/overlay test:unit test/wave44-overlay-coherence.test.ts` 在 `an exact operation outside recent history settles against the active owner` 用例处无限挂起直至 120s 无活动超时。 | `packages/overlay/script/run-unit-tests.ts` 通过 `REACTIVE_SERVICE_TESTS` 白名单决定是否向 `bun test` 传递 `--conditions=browser`（否则 SolidJS 解析为服务端 `server.js`，`createEffect` 成为空操作导致 `watchOperation` 永不触发）。Wave 44 新增使用 `createRoot` + `createEffect` 的 `wave44-overlay-coherence.test.ts`（及使用 `createRoot` 的 `vcs-commit-controller.test.ts`）漏登该名单。 | 将 `wave44-overlay-coherence.test.ts` 与 `vcs-commit-controller.test.ts` 纳入 `REACTIVE_SERVICE_TESTS`，使 `test:unit` 在真实浏览器响应式条件下运行并 400ms 内全绿。 | 已修复并验证通过 |

---

## 二、端到端验证执行记录

### 2.1 静态门禁与构建检查（基线 `773ad09b9`）
- `packages/overlay` 生产构建（`dist-vite` + `check:renderer-surface`）：PASS
- `check:i18n`（2 locales, 5374 keys）、`check:css-tokens`（14,131 references）、`check:database-migrations`（OCV2 v24）、`check:control-state-redundancy`、`check:control-lease-owners`、`api:routes-check`、`docs:check`、`check:architecture-index`、`check:package-topology`、`check:module-topology`（0 cycles）：全部 PASS。

### 2.2 隔离真实 OpenAI（`openai/gpt-6.1-sol`）可见桌面端 GUI 验证（Pass #1 & Pass #2）
- 隔离环境：`http://127.0.0.1:15847/ui/`，独立 `OPENCORVUS_HOME`（复制有效 `auth.json` 且清空 `refresh` 防止轮换宿主机令牌，同步复制匹配 `models.json`），独立 Git 测试项目 `gui-e2e-workspace`。
- Pre-flight 探测：`openai` 已连接、`gpt-6.1-sol` 已投影、真实流式探针 `PROBE_OPENAI: openai/gpt-6.1-sol ms=2972 finish=stop error=null reply=OPENAI_READY`。
- Pass #1（`en-US` Light）：
  - 欢迎页与首条消息真实发送（自动创建 `Workspace cd3842`，58.8 tokens/s，0 丢消息）：PASS。
  - 工作区真实编码修复任务（4 轮工具调用 `read`×2 -> `apply_patch` -> `bash bun test` 2/2 通过，76.1 tokens/s，Cache hit 74%，`File changes · 1 record +1 -2`）：PASS。
  - 流式中断（Stop -> 中性 `Stopped` 卡片，输入框立即解锁）与续聊收敛（Cache hit 79%，48.5 tokens/s）：PASS。
  - Right Dock Explorer + CodeMirror TypeScript 编辑器、Self-Evolution 面板、Missions 面板、Squad Market（117 bundled squads）、Providers、Release Notes（`v0.3.1beta`）：全部视觉审阅 PASS。
  - Settings -> `Memory & Context` 检出 **Bug #28**（HTTP 404 控制台报错）。
- Pass #2（Right Dock 全工作台 + 真实 OpenAI Mission + `zh-CN` Dark）：
  - Right Dock：`Review 1`（`src/calculator.ts` 红绿行内 diff）、`Terminal`（真实 Windows PowerShell PTY）、`Browser`（本地 HTTP `preview.html` 嵌入预览 + 点击 `Ping Preview` -> `Clicked OK`）、`Explorer`（文件树与 Git 状态点）：全部视觉审阅 PASS。
  - 真实 OpenAI Mission + Dynamic 专家团：经 `+ Create Mission` 创建 `Code` 类型任务（为 `src/calculator.ts` 添加 `subtract` 导出与单元测试），实测完整链路 `Mission Orchestrator -> Child Task -> dynamic-builder -> dynamic-verifier -> Task 结算 -> Mission 自动唤醒 -> 终态收敛 outcome="accepted"`，磁盘 `bun test` 3/3 通过，Cache hit 83%，48.9 tokens/s，无调度/唤醒/收敛异常。
  - `zh-CN` + Dark 主题：外观、通用、定时任务、记忆与上下文（可见真实自动提炼的个人偏好与项目 `MEMORY.MD`）、更新日志（中文 `v0.3.1beta`）、对话与右侧工作台、自进化面板、多步任务看板、欢迎页与个性化建议刷新（`POST /global/welcome-suggestions/refresh` HTTP 200，生成 5 条中文个性化建议）：视觉与双语对齐全部 PASS，仅在 `记忆与上下文` 复现 **Bug #28**。

### 2.3 修复后复验与最终门禁（Pass #3）
- **Bug #25**：隔离 `GIT_INDEX_FILE` + 隔离 `OPENCORVUS_HOME` 下执行 `generate-expert-squad-localization.ts`，输出 `122 canonical descriptions`，退出码 0。
- **Bug #28**：重建 OpenAPI/SDK/中英文 API 文档与 `packages/overlay`（`dist-vite` + `check:renderer-surface`），重启隔离服务后在不含 `.opencorvus/MEMORY.md` 的项目下打开 `Settings -> Memory & Context`（`en-US` Light 与 `zh-CN` Dark 双端复拍），`CONSOLE_ERRORS: []`、`PAGE_ERRORS: []`、`HTTP_ERRORS: []`。
- **补验可见 GUI 交互**：
  - 已收敛 Mission 终态详情（顶部绿标 `Completed`，`2 turns 14 steps · 736.8K tokens · Cache hit 91% · 49.5 tokens/s`，展示 Dynamic 交付物与独立验证结论）：PASS。
  - Right Dock 全文搜索（`Ctrl+Shift+F` 搜索 `subtract`，命中 4 文件 9 处匹配）：PASS。
  - Right Dock 内置终端 PTY（输入 `echo E2E_PTY_OK_47`，真实 PowerShell 回显 `E2E_PTY_OK_47` 且命令块历史计数更新为 `1`）：PASS。
  - Right Dock Explorer + 编辑器（`+ New -> New file` 创建 `e2e-note.txt`，输入 `Verified post-Wave47 E2E` 并 `Ctrl+S` 保存，磁盘校验内容一致且显示 `No unsaved changes`）：PASS。
  - 中文深色欢迎页个性化建议（`补齐运算边界`、`核对折扣边界`、`检查导出契约`、`定位测试失败`，刷新图标静默就绪）：PASS。
- **Bug #29**：`bun run --cwd packages/overlay test:unit test/wave44-overlay-coherence.test.ts test/connection-projection-authority.test.ts test/vcs-commit-controller.test.ts` 全部快速通过。
- **全仓类型与治理检查**：`typecheck`（全部 9 个 workspace 包）、`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:expert-squad-types`、`docs:check`、`api:routes-check`、`check:module-topology`、`check:package-topology`、`check:architecture-index`、`check:i18n`、`check:css-tokens` 全部 PASS。

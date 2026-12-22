# `v0.3.6`（`78172c5d2`）第四轮深度交互面、多模块真实 OpenAI 算法与冷重启恢复端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`78172c5d2`（含 Bug #31 `RadioItem` 默认 `closeOnSelect`、Bug #32 命令面板分组归并、Bug #33 非注册围栏语言标签保留）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法测试，深挖并修复所有真实前端与算法缺陷）。
- **本轮聚焦增量覆盖与验收指标**：
  1. **全新隔离冷启动环境**：独立 `OPENCORVUS_HOME`（`gui-e2e-r4-home`，复制有效 OpenAI OAuth 凭据且 `refresh: ""` + 匹配 `models.json`）、独立多模块 TypeScript + Git 工程（`gui-e2e-r4-workspace`，含 `src/pricing.ts`、`src/shipping.ts`、`src/checkout.ts`、`test/checkout.test.ts`）与独立端口 `127.0.0.1:15852`；发起业务前完成 Provider 凭据、模型投影（`openai/gpt-6.1-sol`）与流式响应前置探测。
  2. **此前未覆盖的高价值交互面全量实测**（Node.js Playwright `headless: false`、`1440×900`，逐张 `read_file` 人工审图，**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**）：
     - **侧栏 `Organize` 整理菜单（`work-ledger-organize-trigger`、`One list` / `By project`、`Sort by`）**：实测 Bug #31 修复在侧栏单选菜单的选中即关闭与列表重排。
     - **侧栏 `More` 菜单 + 通知收件箱（Inbox）+ 会话归档与恢复（`Settings -> Archive`）**。
     - **`Self-Evolution`（自进化）专用右侧停靠栏（`Ctrl+Alt+E` / `work-ledger-rsi`）**：实测面板打开、展开/还原、状态徽章与明暗对比度。
     - **内置文件浏览器（`Files`）+ 内置代码编辑器（`FileEditorPane`）编辑/大纲/保存 + 全局全文搜索（`WorkspaceSearchPanel`，`Ctrl+Shift+F`）**：通过 UI 打开 `src/pricing.ts`、打开 Outline、编辑一行注释并保存落盘，再通过全文搜索定位符号并跳转。
     - **Right Dock `Review -> Branch` 分支创建/切换 + `Git -> Stash`**：在 UI 分支菜单创建 `feat/e2e-r4` 分支并切换、验证 `git branch --show-current`，随后暂存/切回 `main`。
     - **Right Dock `Browser` 预览标签 + `Deliveries`（交付物）标签 + `Screenshots` 标签**：实测面板打开与空态/内容态零报错展示。
     - **此前未截屏的 8 个设置子页逐张视觉审计**（`General`、`Chat`、`Work`、`Mission Skills`、`Squad Market`、`Installed Expert Squads`、`Providers`、`Archive`），兼顾 `en-US` Light 与 `zh-CN` Dark。
  3. **真实 OpenAI 多模块双臂任务 + 冷重启持久化恢复**：
     - **单 Agent `Code` 会话**：真实 OpenAI 修复 `src/pricing.ts` 折扣取整缺陷并运行 `bun test` 验证，随后进行**会话内搜索**或**引用追问**。
     - **多步任务（Mission）+ Dynamic 专家团**：在 `gui-e2e-r4-workspace` 下达跨 `src/shipping.ts` 与 `src/checkout.ts` 的新功能与单元测试需求（分级运费 + 结账汇总），验证全链路唤醒收敛为 **`outcome: "accepted"`**、`Deliveries` 面板可见交付记录、`bun test` 全部通过。
     - **服务冷重启持久化恢复验证**：在全部会话与 Mission 终态收敛后，优雅停止并冷重启 `127.0.0.1:15852` 服务，重新加载 `/ui/`，验证工作区、会话、已归档/恢复记录与已完成 Mission 零报错完整恢复。
  4. **发现任何真实前端、视觉、本地化或后端算法缺陷时**：立即追查根因、补齐非 UI 正向单元测试、重建重启复验，按 `AGENTS.md` 第六节提交并推送。
- **硬约束**：
  - 严禁触碰宿主机运行中服务（`7878`/`15124`）、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入日志、spec 或提交。
- **已读资料与基线事实**：
  - `HEAD = 78172c5d2`，与 `origin/main` 完全对齐（`0 0`），工作区与暂存区干净；`packages/overlay/dist-vite` 已包含 Bug #31/#32/#33 修复。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| （无新增缺陷） | - | 全表面可见 GUI、内置编辑器、Git 分支/提交、归档恢复、全部设置页及多模块真实 OpenAI 专家团 + 冷重启恢复 | 本轮覆盖的所有新增交互面与冷重启恢复链路均录得 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**；`r4-05` 瞬时态经排查确认系 `refreshMetaAfterAcceptedMutation` 刷新中（完成后菜单正常关闭且分支切回 `main`）；`r4-10`/`r4-11`/`r4-12` 首次冷加载在复测中均于百毫秒级清晰渲染；`r4-25` 侧栏 `Settings` 底色确认系关闭设置页后的无障碍焦点回退（`Chats` 同步处于激活态）。 | - | - | 全部通过 |

---

## 二、端到端验证执行记录

### 1. 隔离环境与真实 OpenAI 前置探测（`127.0.0.1:15852`）
- 独立 `OPENCORVUS_HOME`（`gui-e2e-r4-home`，有效 OpenAI OAuth 访问令牌且 `refresh: ""` + 匹配 `models.json`）与独立多模块 TypeScript/Git 工程 `gui-e2e-r4-workspace`（`src/pricing.ts`、`src/shipping.ts`、`src/checkout.ts`、`test/checkout.test.ts`，初始提交 `74bb4ea`），全程未触碰宿主机运行中服务与默认 AppData 数据库。
- 前置探测结果：`R4_HEALTHY: local`、`R4_PROVIDER_OPENAI: True`、`MODELS: 13`、`HAS_GPT_6_1_SOL: True`、`POST /provider/openai/test` 返回 `{"ok":true,"status":"connected","code":"connected","providerID":"openai","modelID":"gpt-6.1-sol","output":"OK."}`。

### 2. 可见桌面端 GUI 深度实测与逐张人工审图（Node.js Playwright `headless: false`、`1440×900`）
- **运行时错误统计**：Phase 1–6 全程 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**。
- **Phase 1（`Code` 模式编码修复 + 侧栏 Organize / More / Mailbox）**：
  - `[data-ui="composer-launch-modes"]` 切至 `Code` 即刻关闭菜单（`menuOpen= false`）；真实 OpenAI 修复 `src/pricing.ts` 折扣符号缺陷，`bun test` **2 pass / 0 fail / 7 expect() calls**。
  - 侧栏 Organize 菜单（`work-ledger-organize-trigger`）点击 `One list` 与 `By project` 均即时关闭（`menuStillOpen= false`，复验 Bug #31）；`More` 菜单（`Archive`、`Multica Import`、`Channel`、`About`）与 `Mailbox`（`[data-ui="mailbox-toggle"]`）均清晰无报错。
- **Phase 2（`Self-Evolution` 自进化停靠栏 + 内置文件树/代码编辑器 + 全文搜索）**：
  - `Self-Evolution` 专用右侧停靠栏在浅色英文（`r4-02`）与深色中文（`r4-17`）下均正常打开与关闭，并实时观测到内置编辑器手动改动的“改动来源不明”事件。
  - Right Dock `Explorer` 打开 `src/pricing.ts`，内置 CodeMirror 编辑器（`FileEditorPane`）展开大纲（`INTERFACE LineItem`、`FUNCTION subtotalCents`、`FUNCTION applyPercentDiscount`）、显示面包屑与 `Unsaved changes` 状态，编辑注释并通过 `[data-ui="file-editor-save"]` 成功落盘（`P2B_EDITOR_SAVED_TO_DISK: true`）。
  - `Ctrl+Shift+F` 打开 `WorkspaceSearchPanel` 检索 `applyPercentDiscount`，准确命中 `7 matches in 3 files`（`checkout.ts`、`pricing.ts`、`checkout.test.ts`）并正常展开替换栏。
- **Phase 3（Right Dock Git 分支创建切换 + Stash + Browser + Screenshots）**：
  - `Review -> Git` 分支菜单成功创建并切至 `feat/e2e-r4`（`git branch --show-current === feat/e2e-r4`），再切回 `main`；`Stash` 抽屉、`Browser`（`Embed | Live Chromium`）与 `Screenshots` 面板均零报错展示。
- **Phase 4（会话归档/恢复 + 补齐全部 8 个设置页逐张人工审图）**：
  - 通过侧栏行操作菜单（`work-row-actions-menu-trigger` → `chat-row-archive`）归档 Phase 1 会话，在 `Settings -> Archive` 确认展示归档记录。
  - 逐张人工审阅全部 8 个此前未截屏的设置子页：`General`、`Chat`（`Built-in tools (49)` 与技能授权列表）、`Work`（`Built-in tools (53)`）、`Mission Skills`（`general Built-in`）、`Squad Market`（`117 bundled Expert Squads`）、`Installed Expert Squads`（`Dynamic Effective active`）、`Providers`（`Configured 5 / Catalog 230 / OpenAI Models ready · 13 models`）、`Archive`。
- **Phase 5（真实 OpenAI 跨模块多步任务 + Dynamic 专家团 + `Deliveries`）**：
  - 在 `gui-e2e-r4-workspace` 发起跨 `src/shipping.ts`、`src/checkout.ts` 与 `test/checkout.test.ts` 的 `Code` 多步任务（`wake-73a00cccf44150f7ed64ff57de85ec4d`），Dynamic 专家团完整完成 `dynamic-builder` 实现 → `dynamic-verifier` 独立验证 → 协调器收口 → Mission 终态验收，最终收敛为 **`outcome: "accepted"`**（`running: 0, total: 1`），`bun test` **10 pass / 0 fail / 33 expect() calls**，Right Dock `交付物 (1)` 正确展示交互产物。
- **Phase 6（服务冷重启持久化恢复 + Archive 一键恢复）**：
  - 终止 `15852` 进程并原目录冷重启全新服务进程，重新加载 `/ui/` 验证已完成 Mission 与工程状态零报错完整恢复（`P6_COLD_RESTART_MISSION_VISIBLE: true`）；在 `Settings -> Archive` 点击 `[data-ui="archive-restore"]` 成功恢复归档会话（展示 `Restored` 提示，返回应用后 `Read src/pricing.ts` 回到侧栏 `PROJECTS` 与 `RECENTS`）。
- **清理确认**：已终止隔离 `15852` 服务，无残留后台任务。

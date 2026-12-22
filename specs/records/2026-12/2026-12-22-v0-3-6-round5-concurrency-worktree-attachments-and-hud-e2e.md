# `v0.3.6`（`d3a27d86b`）第五轮并发排队、Worktree 分叉、附件上传、HUD 弹层与多模块真实 OpenAI 端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`d3a27d86b`（与 `78172c5d2` 前端构建一致，工作区与暂存区干净）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法测试，深挖并修复所有真实前端与算法缺陷）。
- **本轮聚焦增量覆盖与验收指标**：
  1. **全新隔离冷启动环境**：独立 `OPENCORVUS_HOME`（`gui-e2e-r5-home`，有效 OpenAI OAuth 凭据 `refresh: ""` + 匹配 `models.json`）、独立 Git 工程（`gui-e2e-r5-workspace`）与独立端口 `127.0.0.1:15853`；发起业务前完成 Provider 凭据、模型投影（`openai/gpt-6.1-sol`）与 `POST /provider/openai/test` 前置探测。
  2. **此前完全未覆盖的高风险交互面与并发链路全量实测**（Node.js Playwright `headless: false`、`1440×900`，逐张 `read_file` 人工审图，**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**）：
     - **标题栏原生 Menubar（`View` 菜单主题实时预览 + `Adjust zoom` 缩放弹层）**：验证 Bug #31 修复后 `Menubar.RadioItem` 显式 `closeOnSelect={false}` 的主题实时预览在切换深浅色时保持菜单打开、且缩放滑块弹层正常读写。
     - **Composer 附件上传（真实 `.csv` 文件）+ `+` 菜单（并行度、无人值守开关、Goal 入口）+ `Skills & Squads` 选择器 + `@` 提及菜单**：在 `Work` 模式下上传真实 `sample-orders.csv` 附件，核验附件条与预览，再以真实 OpenAI 分析附件内容。
     - **流式输出期间并发排队（`QueueDock`）**：在真实 OpenAI 回答流式生成期间按 `Enter` 提交第二条追问，验证 `QueueDock`（`[data-ui="queue-dock"]`）正确呈现待执行队列项，并在首轮收敛后自动无缝触发并完成第二轮回复！
     - **底部悬浮指标栏（`FloatingStatusHud`）全部 3 个统计弹层 + 持续目标（`Goal`）弹层**：逐一打开并截屏审阅 `Activity`（轮次/步骤）、`Tokens & Speed`（吞吐与首字延迟 TTFT）、`Context Window`（上下文分类占比）及 `Goal` 配置弹层。
     - **侧栏会话行高阶动作**：`Pin` 置顶 → 验证 `Pinned` 置顶分组 → `Unpin` 取消置顶；`Rename` 重命名会话并校验标题联动；**Git Worktree 隔离分叉（`chat-row-fork-worktree`）**，验证生成独立工作树目录并零报错打开。
     - **内置代码编辑器（`FileEditorPane`）未保存离开确认弹层 + `Compare` 对比视图 + Right Dock `Git -> Stash` 保存与恢复**：在 `FileEditorPane` 制造未保存改动后点击关闭触发确认弹层（`file-editor-leave-cancel` / `file-editor-discard`），实测 `Compare` 差异模式，并在 `Review -> Git -> Stash` 真实执行 `Save stash` → 确认工作区干净 → `Apply/Pop` 恢复改动！
     - **真实 OpenAI 多模块 Mission（`Code` 模式）+ Dynamic 专家团 + `Deliveries` 交互产物点击预览**：在 `gui-e2e-r5-workspace` 下达跨 `src/currency.ts` 与 `src/invoice.ts` 的格式化与税费汇总功能及测试需求，验证全链路唤醒收敛为 **`outcome: "accepted"`**、`bun test` 全绿，并点击 `Deliveries` 中的产物卡片核验预览渲染。
  3. **发现任何真实前端、视觉、本地化、并发调度或后端算法缺陷时**：立即追查根因、补齐非 UI 正向单元测试、重建重启复验，按 `AGENTS.md` 第六节提交推送。
- **硬约束**：
  - 严禁触碰宿主机运行中服务（`7878`/`15124`）、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入日志、spec 或提交。
- **已读资料与基线事实**：
  - `HEAD = d3a27d86b`，工作区与暂存区干净；`packages/overlay/dist-vite` 已包含 Bug #31/#32/#33 修复。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| **Bug #34** | P1 | `packages/overlay`（`ChatComposer.submission.ts` / `ChatComposer.attachments.ts` / `ChatComposer.contract.tsx`） | 携带附件（如 `r5-sample-orders.csv`）发出首轮消息并被服务端受理后，若用户在草稿异步清理完成前立即输入第二轮追问（或发送纯附件无正文消息），已随首轮发出的附件仍永久残留在底部附件条（`messageStore.chatAttachments`）中，导致后续轮次误携带上一轮附件。 | `ChatComposer.submission.ts:216-242` 的 `onAccepted` 将 `setAttachments([])` 耦合在异步 IndexedDB 回调 `clearComposerDraftRevision(revision).then(...)` 内：1）纯附件消息无草稿记录（`revision === undefined`）时第 225 行直接 `return` 永不清空附件；2）用户在异步回调前开始输入下一轮正文时 `clearComposerDraftRevision` 返回 `false`（且 `composerDraftText(scope.key)` 非空），直接跳过 `setAttachments([])`。此外 `ChatComposer.attachments.ts:44-45` 的 `setAttachments` 会调用 `setComposerDraft` 刷新草稿时间戳，不能直接置于 `clearComposerDraftRevision` 之前。 | 在 `ChatComposer.contract.tsx` 新增纯规划函数 `planAcceptedComposerCleanup`，在 `ChatComposer.attachments.ts` 暴露不改写草稿时间戳的 `clearAcceptedAttachments`（直接调用 `setChatAttachments([])`）；在 `ChatComposer.submission.ts` 的 `onAccepted` 内依据 `planAcceptedComposerCleanup` 同步清空已受理且未被用户改动的附件，与异步文本草稿版本清理彻底解耦；补齐正向单元测试 `packages/overlay/test/composer-accepted-cleanup.test.ts`。 | 已通过 46 项正向单测（含新增 5 项）与重建后可见 GUI 实测验证（`P2_BUG34_ATTACHMENT_CLEARED_ON_ACCEPT: true`、`r5-03`/`r5-04` 人工审图确认首轮受理即清空附件且 `QueueDock` 正常排队自动回复 `250`） |

---

## 二、端到端验证执行记录

### 1. 单测、构建与静态门禁
- 正向单元测试：`composer-accepted-cleanup.test.ts`（新增 5 项）、`chat-message-acceptance.test.ts`、`composer-draft.test.ts` — **46 pass / 0 fail**（133 expect() calls）。
- `packages/overlay` TypeScript 类型检查（`tsc --noEmit`）、生产构建（`dist-vite`）与 `check:renderer-surface`、`check:module-topology`（1927 modules / 0 cycles）、`check:dead-code`（Knip 0 findings）— **全部通过**。

### 2. 隔离环境与真实 OpenAI 前置探测（`127.0.0.1:15853`）
- 独立 `OPENCORVUS_HOME`（`gui-e2e-r5-home`，有效 OpenAI OAuth 访问令牌且 `refresh: ""` + 匹配 `models.json`）与独立 Git 工程 `gui-e2e-r5-workspace`（初始提交 `ae8354f` + `r5-sample-orders.csv` 附件夹具），全程未触碰宿主机运行中服务与默认 AppData 数据库。
- 前置探测：`R5_HEALTHY: local`、`R5_PROVIDER_OPENAI: True`、`MODELS: 13`、`HAS_GPT_6_1_SOL: True`、`POST /provider/openai/test` 返回 `{"ok":true,"status":"connected","modelID":"gpt-6.1-sol","output":"OK"}`。

### 3. 可见桌面端 GUI 深度实测与逐张人工审图（Node.js Playwright `headless: false`、`1440×900`）
- **运行时错误统计**：重建后全套 6 阶段与 Worktree 复核全程 **0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**。
- **Phase 1（标题栏原生 Menubar 主题实时预览 + Zoom 弹层）**：点击 `View -> Dark` 切换深色主题且菜单保持打开（`stayedOpen= true`，证实 Bug #31 修复后显式 `closeOnSelect={false}` 的实时预览语义完好），`Adjust zoom` 滑块弹层正常打开。
- **Phase 2（`Work` 模式真实 `.csv` 附件上传 + `Skills & Squads` 选择器 + `@` 提及菜单 + 流式 `QueueDock` 排队）**：
  - `Skills & Squads` 弹层（`r5-02a`）、`@` 提及菜单（`r5-02b`）与 `+` 菜单（`composer-unattended-control` 等）均零报错展示。
  - 修复 Bug #34 后，首轮携带 `r5-sample-orders.csv` 发出并被服务端受理时，附件条立即清空（`P2_BUG34_ATTACHMENT_CLEARED_ON_ACCEPT: true`）；流式输出期间输入第二轮并按 `Enter` 成功进入 `QueueDock`（`P2_QUEUE_DOCK_VISIBLE: true rows= 1`、`r5-03`），首轮读取 CSV（US `$165.00` + EU `$85.00` = `$250.00`）结束后第二轮自动无缝出队执行并准确回复 **`250`**（`r5-04`）。
- **Phase 3（底部 `FloatingStatusHud` 全部 3 个弹层 + `Goal` 持续目标弹层）**：`Session statistics`（`r5-05`）、`Token usage / Generation speed / First token`（`r5-06`）、`Context composition`（`r5-07`）与 `Create a continuous goal`（`r5-08`）均排版清晰、数据准确、零报错。
- **Phase 4（侧栏会话 Pin / Rename / Unpin + 真实 Git Worktree 隔离分叉）**：
  - 置顶后菜单切为 `Unpin`，重命名为 `R5 Orders CSV Analysis` 后标题栏、侧栏与悬停卡片同步更新（`r5-09`）。
  - 点击 `chat-row-fork-worktree` 成功在 `.opencorvus/.r/project/worktrees/fork-playful-tiger`（分支 `opencorvus/fork-playful-tiger`）创建真实隔离工作树并展示分叉谱系与分支胶囊；复核确认初始化完成后底部模型选择器正常投影为 `GPT-6.1 Sol`（`r5-14`，`errs: []`）。
- **Phase 5（`FileEditorPane` 未保存离开确认弹层 + 真实 `Git -> Stash`）**：
  - 编辑 `src/currency.ts` 后点击关闭成功弹出 `Unsaved changes`（`Keep editing` / `Discard changes` / `Save and continue`，`r5-11`）；保存后通过 `Review -> Git -> Stash` 执行 `Save stash`，成功写入 `stash@{0}: On main: wip: temp currency comment` 并清理工作树。
- **Phase 6（`zh-CN` 深色 + 真实 OpenAI 跨模块账单 Mission + `Deliveries` 交互产物点击预览）**：
  - `gui-e2e-r5-workspace` 发起跨 `src/invoice.ts`、`src/currency.ts` 与 `test/billing.test.ts` 的 `Code` 多步任务（`wake-b2b0999e23c868bd9cf9f8c241425eb6`），Dynamic 专家团完整走完实现 → 独立验证 → 终态收敛为 **`outcome: "accepted"`**，`bun test` **10 pass / 0 fail**。
  - 点击 Right Dock `交付物` 后成功在右侧栏打开交互文档产物 `Invoice summary implementation and test results`（工具栏、表格 `netCents=3500 / taxCents=350 / grossCents=3850 / formattedGross=$38.50` 与验证结论清晰完整，`r5-13`）。
- **清理确认**：已终止隔离 `15853` 后台服务，无残留运行任务。

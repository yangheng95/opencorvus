# `v0.3.6`（`20c9dbd84`）第八轮两级工具展开、多题多选与跳过提问、全局搜替与差异审阅、归档恢复删除及简体中文浅色主题端到端验证方案

- **日期**：2026-12-22
- **审计基线**：`20c9dbd84`（含 Bug #25–#39 修复及最新 `feat(overlay): split multi-tool execution expansion into two levels`）

## Recall

- **用户原始要求**：“再次进行一次测试”（沿用要求：基于当前最新代码使用真实 OpenAI 凭据进行端到端可见桌面端图形用户界面（Graphical User Interface，简称 GUI）与算法深挖测试，排查并根因修复所有前端、后端与算法缺陷）。
- **本轮聚焦全新未覆盖高风险交互面、新合入两级工具展开及全量中文浅色主题验收**（全程隔离 `OPENCORVUS_HOME` `gui-e2e-r8-home` + 隔离 Git 工程 `gui-e2e-r8-workspace` + 独立端口 `127.0.0.1:15856`；Node.js Playwright `headless: false`、`1440×900`；逐张 `read_file` 人工审图；**0 console errors、0 page errors、0 异常 HTTP 4xx/5xx**）：
  1. **Phase 1 — 最新 `20c9dbd84` 两级工具执行展开 + 会话内检索与导出**：
     - 驱动真实 OpenAI（`openai/gpt-6.1-sol`）在单轮内调用多个工具（多文件 `read` + `bash` `bun test`），核验一级折叠（`work-details-toggle`）展开后各子工具（`work-details-tool-toggle`）默认折叠、二级点击仅展开目标工具负载；核验 `ConversationSearchDialog`（`chat-title-find`）搜索定位、`chat-title-export-markdown` 与 `chat-title-copy-debug`。
  2. **Phase 2 — 多题多选提问（`multiple: true`）+ 纯自定义文本回答 + `Skip`（拒答提问）恢复**：
     - 单轮触发 2 道结构化提问（Q1 多选勾选多项并附加自定义说明；Q2 单选仅输入纯文字提交），核验模型准确接收全部答案；第二轮点击 `Skip` 拒绝提问，核验模型优雅收敛无卡死。
  3. **Phase 3 — 全局工作区搜索与替换（`WorkspaceSearchPanel`）+ 文件树仅看变更（`FileExplorerPanel`）+ 差异审阅（`DiffPreviewPanel`）**：
     - 实测 `Ctrl+Shift+F` 搜索并执行 `Replace all`（替换 `LEGACY_TAG` -> `MODERN_TAG`）且 `bun test` 全绿；文件树切换 `Changed only` 过滤；差异面板核验 `Viewed` 标记与 `Ask AI` 注入上下文至输入框。
  4. **Phase 4 — Work Ledger 全生命周期（Pin / Rename / Archive -> `Settings -> Archive` -> Restore 与永久删除）**：
     - 实测固定（Pin）、重命名（Rename）、归档（Archive），并在 `Settings -> Archive` 完成一条恢复（Restore）与另一条临时会话的永久删除（Delete permanently）。
  5. **Phase 5 — 简体中文（`zh-CN`）+ 浅色主题（Light）全界面本地化与刷新持久化审计**：
     - 在 `Settings -> Appearance` 切换浅色主题与简体中文，逐屏人工审阅 `外观`、`模型服务商`、`更新日志`（核验 `v0.3.6` 随包中文日志）、`归档`、`任务看板` 以及对话页两级工具展开的中文译文完整性与浅色对比度；全页刷新验证 `zh-CN` + `light` + 固定重命名会话均完整持久化。
  6. **Phase 6 — 简体中文浅色模式下真实 OpenAI 编码工具调用与回归验证**：
     - 在中文浅色界面下发起真实编码请求更新 `src/formatter.ts` 与 `test/baseline.test.ts` 并运行 `bun test`，验证中文两级工具展开与流式收口无异常。
- **硬约束**：
  - 严禁触碰宿主机运行中服务（`7878`/`15124`）、默认用户 AppData 数据库或无关进程；隔离 `auth.json` 保持 `refresh: ""`。
  - 禁止新增/修改/运行 UI 自动化测试；仅使用可见桌面浏览器真实操作 + `read_file` 人工审阅截图。
  - 禁止负向断言测试、fallback（后备路径）、旧协议兼容层或 `--no-verify`。
  - 凭据内容不得写入日志、spec 或提交。
- **已读资料与基线事实**：
  - `HEAD = 20c9dbd84`，工作区与暂存区干净；已阅读 `CardParts.tsx`、`App.chat-title.tsx`、`ConversationSearchDialog.tsx`、`WorkspaceSearchPanel.tsx`、`ArchivePanel.tsx`、`work-ledger/rows.tsx` 与 `AppearancePanel.tsx`。

---

## 一、本轮发现与跟踪缺陷清单

| 编号 | 级别 | 范围 | 可观察现象 | 根因分析 | 根因修复方案 | 验证状态 |
| --- | --- | --- | --- | --- | --- | --- |
| _无新增缺陷_ | — | 全链路 6 阶段覆盖（含最新 `20c9dbd84` 两级工具展开与全量 `zh-CN` 浅色主题） | 未发现前端、后端或算法缺陷；全程 0 console errors、0 page errors、0 异常 HTTP 4xx/5xx；17 张实机截图均通过人工审阅。 | — | — | **全绿通过** |

---

## 二、端到端验证执行记录

- **隔离测试环境**：
  - 隔离 `OPENCORVUS_HOME`：`C:\Users\hengu\.gemini\antigravity\brain\4fc2427f-3dfd-4611-8042-cd1621d62dad\scratch\gui-e2e-r8-home`（仅复制 `auth.json` 并保持 `refresh: ""`、同步复制 `models.json` 与隔离配置，零触碰宿主机 `7878`/`15124` 与默认数据库）。
  - 隔离 Git 工程：`C:\Users\hengu\.gemini\antigravity\brain\4fc2427f-3dfd-4611-8042-cd1621d62dad\scratch\gui-e2e-r8-workspace`（初始 3 项基准单元测试全绿）。
  - 独立端口：`http://127.0.0.1:15856/ui/`；真实模型：`openai/gpt-6.1-sol`（预检 `healthy=True connected=True hasModel=True modelCount=13 testOk=True`）；Node.js Playwright 可见桌面浏览器（`headless: false`，`1440×900`）；已基于 `20c9dbd84` 重新构建 `packages/overlay`（`dist-vite` 与 `check:renderer-surface` 通过）。
- **分阶段实测结果**：
  - **Phase 1（最新 `20c9dbd84` 两级工具执行展开 + 会话内搜索 + 调试信息复制）**：
    - 驱动真实 OpenAI 在单轮内调用多个工具读取 `src/math.ts`、`src/parser.ts`、`src/formatter.ts` 并执行 `bun test`，返回 `R8_MULTI_TOOL_SUMMARY_OK`；
    - 核验一级折叠（`work-details-toggle`）展开后所有子工具条目（`work-details-tool-toggle`）默认全部折叠（`level2DefaultAllCollapsed: true`），二级点击首条工具后仅展开该条代码负载而兄弟条目保持折叠（`level2SingleExpanded: true`）（`r8-01`、`r8-02`）；
    - `ConversationSearchDialog`（`chat-title-find`）搜索 `R8_MULTI_TOOL_SUMMARY_OK` 高亮命中 2 条消息（`r8-03`），`chat-title-copy-debug` 无报错完成。
  - **Phase 2（多题多选提问 + 纯自定义文本回答 + `Skip` 拒答恢复）**：
    - 单轮弹出 2 道结构化提问（`P2_QUESTION_FIELDSETS: 2`）：Q1（`multiple: true`）同时勾选 `Logging` + `Metrics` 并附加 `"plus OpenTelemetry"`；Q2（单选）不勾选单选按钮仅填写 `"Deno 2"`，`Filled 2 / 2` 提交后模型准确回显 `MULTI_Q_RESULT: Logging, Metrics, plus OpenTelemetry, Deno 2`（`r8-04`）；
    - 第二轮提问点击 `Skip`（`POST /question/:requestID/reject`），模型优雅收敛回复 `SKIP_HANDLED_OK` 无卡死（`r8-05`）。
  - **Phase 3（全局搜替 + 文件树仅看变更 + 差异审阅批注/Ask AI + 界面 Git 提交）**：
    - `Ctrl+Shift+F` 搜索 `LEGACY_TAG`（2 个文件 5 处匹配），输入 `MODERN_TAG` 后 `POST /file/replace-plan` 200 返回并渲染删除线/绿色新增预览（`r8-06`、`r8-06b`）；执行 `全部替换` 后磁盘文件准确更新且 `bun test` 5 pass / 0 fail；
    - `Ctrl+Shift+E` 文件树切换 `仅看变更` 准确过滤出已修改/新增文件（`r8-07`）；
    - `DiffPreviewPanel` 核验 `标为已审`（`已审 1 / 2` 并自动推进至下一文件）、行内批注（`diff-line-comment-trigger` -> `diff-inline-comment-submit`）与 `问 AI`（`diff-preview-ask-ai`）均准确注入至输入框（`r8-08`）；
    - `Git 工作区` 差异加载成功（4.16s）并通过 `changes-commit-toggle` 抽屉完成真实 Git 提交（`已提交 9a8aae3`，`git log -1` 为 `feat: add formatBatch and rename prefix to MODERN_TAG`）（`r8-15`、`r8-16`）。
  - **Phase 4（Work Ledger 全生命周期）**：
    - 完成固定（Pin）、重命名为 `R8 Renamed Verified Chat`、归档；另建临时会话 `R8 Disposable Archive Target` 归档；在 `Settings -> Archive` 核验 2 条归档记录均展示（`r8-09`），将 `R8 Renamed Verified Chat` 成功恢复（`restoredOk: true`）并将临时会话永久删除（`permDeletedOk: true`）。
  - **Phase 5 & Phase 6（全量简体中文 `zh-CN` + 浅色主题本地化审计、刷新持久化与中文编码任务）**：
    - 在 `外观` 切换为浅色主题与简体中文，逐屏审阅 `外观`、`模型服务商`（13 个 OpenAI 模型可用且无密钥泄漏）、`更新日志`（完整展示 `v0.3.6` 中文更新日志与 `2026年12月22日` 本地化日期）、`多步任务`、`会话变更` 与 `Git 工作区`，所有导航、正文、控件、空状态与徽标均完整中文化且浅色对比度清晰（`r8-10`、`r8-11`、`r8-12`、`r8-13`）；
    - 全页刷新验证 `lang === "zh-CN"`、`theme === "light"` 与已恢复重命名会话均完整持久化（`restoredVisibleAfterReload: true`）；
    - 在中文浅色模式下发送中文编码指令，真实 OpenAI 新增 `formatBatch` 与 2 项单元测试，`bun test` 5 pass / 0 fail，返回 `R8_ZH_LIGHT_DONE`，中文两级工具展开（`批量读取 · 2项`、`2 次操作`、`修改文件 · 2 个文件`、`运行命令`）渲染清晰无误（`r8-14`）。
  - **错误与审图统计**：全轮 **0 console errors、0 page errors、0 HTTP 4xx/5xx errors**；全部 **17 张截图（`r8-01`–`r8-16` 含 `r8-06b`）均通过 `read_file` 人工视觉复核通过**。

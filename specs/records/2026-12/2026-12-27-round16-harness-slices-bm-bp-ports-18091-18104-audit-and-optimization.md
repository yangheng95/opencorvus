# OpenCorvus Harness 第十六轮 Astra 实机深度审计（Slices BM–BP，端口 18091–18104，11 项零冲突根因修复与可见 Chromium 实机复验）与源码优化方案

> 日期：2026-12-27  
> 执行模型：主控 Agent + 本地 Astra（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，4 路隔离实机只读审计）  
> 目标：根治 OpenCorvus Harness 中 Rewind 预览令牌漏绑磁盘过滤路径致删除未列文件（`BM-01`/`BI-02`）、重复 Git 树哈希覆盖收据映射致二次 Git Rewind 跳过有效编辑（`BM-02`/`BI-03` Git 路径）、冷重启恢复助手消息后遗留未闭合文本/推理分段时间戳（`BM-03`）、无效 `--variant`/`--command` 在校验前落盘空会话并分配受管 worktree 劫持 `--last`/`--continue`（`BN-01`/`BJ-03`）、Mission 启动/草稿派发 4 帧超时丢焦 `BODY`（`BO-01`）、首次项目注册前 RSI 概览未监听项目注册导致 `Unavailable`（`BO-04`）、隐式工作区在侧边栏/悬浮卡/任务卡展示三套矛盾名称含原始 36 位 UUID（`BO-06`）、Side Chat 键盘回底掉焦 `BODY`（`BP-01`/`BL-05`）、300px 演示文稿正文缩至 9.79px（`BP-02`/`BL-07`）、电子表格撤销/重做栈清空掉焦 `BODY`（`BP-04`）及换行工具栏复制/下载提示遮挡拦截点击（`BP-05`）共 **11 项零冲突真实缺陷**。

## Recall（用户原始要求、硬约束、已读资料与基线）

- **用户原始要求**：`继续指挥astra实机测试opencorvus harness中的破碎感，矛盾感，和任何历史债，并根据你的知识和调查直接对源码进行优化`
- **硬约束（依据 `AGENTS.md`）**：
  1. 先完成 4 路隔离只读实机审计（零仓库写入）、全仓源码根因与当前 `HEAD`（`947e2c911`）实时工作区洁净度核验，并将本方案落盘至 `specs/records/2026-12/`，再修改任何源码。
  2. 严格保护共享工作区并行未提交文件：当前 `worktree/project-api.ts`、`server/routes/project.ts`、`server/routes/experimental.ts`、`ArtifactSpace.gallery.ts`、`ArtifactSpace.tsx`、`artifact-space.css`、`ExpertSquadMarketPanel.tsx`、`market-model.tsx`、`package-archive-input.ts`、`messages.07-tables-charts-diff.css` 及 `packages/overlay/src/i18n/*.json` 处于并行活跃修改状态，诚实延后对应 7 项缺陷（`BN-03`、`BO-02`、`BO-03`、`BO-05`、`BO-07`、`BO-08`、`BP-03`）且已确认 `BN-02`（`BJ-05`）已被并行修改修复；全部 Overlay 改动 **零 `i18n/*.json` 修改**。
  3. 非 UI 改动必须配套聚焦正向契约测试（禁止负向断言）；禁止新增、修改或运行任何 UI 自动化测试；全部 Overlay 改动必须通过 Node.js Playwright 启动可见 Chromium（`headless: false`）访问 `http://127.0.0.1:18095/ui/`（独立 Mock `18105`，不单独启动 Vite）并逐张 `read_file` 人工目视确认。
  4. 分波次精确路径提交，同步更新 `specs/README.md` 与 `specs/records/2026-12/README.md`，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送（禁用 `--no-verify`）。
- **4 路隔离 Astra 实机审计汇总（零仓库写入，10 端口 `18091`–`18095` / `18101`–`18105` 全释放 `bind OK`）**：
  - **Slice BM**（`18091`/`18101`，698 HTTP、2,851 SSE、484 流式 LLM、821 SQLite、3 次冷重启）：实机复现 **3 项全 `[CLEAN]` 缺陷**（`BM-01` P2 / `BI-02`、`BM-02` P2 / `BI-03` Git 路径、`BM-03` P3）。报告：`scratch/r16/slice-bm/Slice-BM-Audit.md`。
  - **Slice BN**（`18092`/`18102`，72 CLI、340 HTTP、85 ACP 帧、143 流式 LLM、66 SQLite）：实机复现 **2 项开放缺陷**（`BN-01` P2 / `BJ-03` `[CLEAN]`；`BN-03` P2 因 `worktree/project-api.ts` 并行脏保护延后），并复验确认 `BN-02`（`BJ-05`）已在并行改动中修复。报告：`scratch/r16/slice-bn/Slice-BN-Audit.md`。
  - **Slice BO**（`18093`/`18103`，可见 Chromium，8/8 桌面组合，282 对 PNG+DOM JSON，0 未捕获异常）：实机复现 8 项缺陷（实时核验 **3 项 `[CLEAN]` 零 i18n 改动**：`BO-01` 中、`BO-04` 低、`BO-06` 低；5 项 `BO-02`/`BO-03`/`BO-05`/`BO-07`/`BO-08` 因并行脏文件或 `i18n/*.json` 脏保护延后）；主控已目视复核 3 张代表截图。报告：`scratch/r16/slice-bo/Slice-BO-Audit.md`。
  - **Slice BP**（`18094`/`18104`，可见 Chromium，8/8 桌面组合，全量 17 变体交互产物，479 对 PNG+DOM JSON，0 未捕获异常）：实机复现 5 项缺陷（实时核验 **4 项 `[CLEAN]` 零 i18n 改动**：`BP-01` 中 / `BL-05`、`BP-02` 低 / `BL-07`、`BP-04` 中、`BP-05` 低；1 项 `BP-03` 因 `messages.07-tables-charts-diff.css` 并行脏保护延后）；主控已目视复核 4 张代表截图。报告：`scratch/r16/slice-bp/Slice-BP-Audit.md`。
- **当前基线核对（`947e2c911`）**：已逐一读取 11 项 `[CLEAN]` 缺陷对应的全部目标源码，确认根因在当前 `HEAD` 均真实存在且所有涉及源码路径 100% 干净。

---

## 分波次根因分析与实施计划

### Wave 150 — 后端 Rewind 令牌与 Git 收据、冷重启分段闭合、CLI 预检（4 项：3 P2 · 1 P3）

1. **`BM-01`（P2，`BI-02`，应用 Rewind 预览删除未列出的文件）— `packages/opencorvus/src/session/rewind.ts`**
   - 根因：`planRewind` 仅在预览时过滤已在目标态的路径（`inspectPending=true`），却未将 `pendingAffectedFiles` 纳入 `previewToken` 摘要；提交时 `rewindAndFork` 与锁内 `verify()` 又以 `inspectPending=false` 跳过过滤，导致预览后回到磁盘且匹配录制后像的文件绕过审批被静默删除。
   - 修复：在 `planRewind` 统一计算规范化 `pendingAffectedFiles` 并将其纳入 `previewToken`；提交前与有序文件锁内 `verify()` 复用同一份计划与过滤逻辑，一旦待回退路径集合增删变化即在创建分支会话和修改磁盘前抛出 `409 RewindPreviewStaleError`。
2. **`BM-02`（P2，`BI-03` Git 路径，二次 Git Rewind 误判早先恢复边致跳过有效编辑）— `packages/opencorvus/src/session/rewind.ts`、`packages/opencorvus/src/snapshot/checkpoint.ts`**
   - 根因：`priorRewindHistory` 以 Git 树哈希 `step.hash` 作为单值 `Map` 键，二次编辑复用相同起始树哈希时覆盖第一次步骤索引，导致早先恢复收据映射到后续步骤而无法在 `candidate.afterStepIndex < index` 条件下被消费，进而破坏文件连续性校验。
   - 修复：在 Git patch 步骤与 `RewindFile` / `RewindRestoredEntry` 中持久化唯一发生键 `partID`（`patchPartID` / `afterPatchPartID`）；`priorRewindHistory` 优先按 `afterPatchPartID` 精确索引，并为历史仅含 `afterPatchHash` 的旧收据保留按序多索引数组回退，彻底根除同树哈希覆盖。
3. **`BM-03`（P3，进程崩溃冷恢复闭合助手消息后遗留未闭合文本/推理分段时间戳）— `packages/opencorvus/src/session/assistant-commits.ts`**
   - 根因：`settleRecoveredAssistant` 在原子事务内结算工具与 Provider 活动并写入 `info.time.completed`，但未像实时处理器 `processor-stream-parts.ts` 一样闭合仍处于开启状态的持久化 `text`/`reasoning` 分段（`time.start !== undefined && time.end === undefined`），导致 Chat、Task、Mission、Continuous Goal 与 Compaction 均残留开放分段。
   - 修复：在 `settleRecoveredAssistant` 同一数据库事务内、更新父助手终态前，查出该助手下所有未闭合的 `text` 与 `reasoning` 分段，以 `end: Math.max(part.time.start, now)` 统一闭合写盘并发布更新，保证正常中断与进程崩溃恢复遵循同一终态契约且幂等。
4. **`BN-01`（P2，`BJ-03`，无效 `--variant`/`--command` 在校验前落盘空会话并分配 worktree 劫持 `--last`/`--continue`）— `packages/opencorvus/src/cli/execution/run.ts`**
   - 根因：`selectSession` 的 `beforeCreate` 回调仅校验了显式 `--model`、引用和附件，未校验 `--command` 与 `--variant`，导致非法值在 `session.create` / `session.provision` 之后才被拒绝，残留 0 消息空会话并分配受管 worktree。
   - 修复：在 `cli/execution/run.ts` 的 `beforeCreate` 预检中统一校验 `--command`（经 `target.sdk.command.list` 验证存在并提取命令声明的模型/角色）与 `--variant`（经 `target.sdk.provider.list` + `target.sdk.config.get` 解析实际生效模型并校验其 `capabilities.reasoning` 与 `variants`），在创建会话或分配 worktree 前即抛出结构化 `NotFoundError`（404）或 `ConfigCandidateValidationError`（400）。

---

### Wave 151 — Overlay Web UI 零冲突根治（7 项：3 中 · 4 低，零 `i18n/*.json` 改动）

1. **`BO-01`（中，Mission 直接启动与草稿派发在 4 帧后放弃聚焦致焦点滞留 `BODY`）— `packages/overlay/src/app/navigation.ts`**
   - 根因：`focusReadyComposerForSelection` 仅重试 4 个动画帧（约 64ms），在弹窗尚未关闭（`inert`）或新会话输入框尚未启用（实测 320ms–1,440ms）时提前终止。
   - 修复：重构 `focusReadyComposerForSelection` 为单一事件驱动交接器（维护可取消的 `MutationObserver` + 文档 `focusin` 用户接管监听 + 选中代际校验），在弹窗关闭移除 `inert` 且 `#solidChatComposer textarea` 启用可见的瞬间执行一次聚焦并释放观察者；用户中途主动移焦或切换会话时立即取消。
2. **`BO-04`（低，首次冷启动项目注册前 RSI 概览触发 400 并滞留 `Unavailable`）— `packages/overlay/src/components/RsiEvolutionBubbleHost.tsx`**
   - 根因：`RsiEvolutionBubbleHost` 未订阅已注册项目身份 `workLedgerProject(dir)?.id`，且仅检查 `error.body?.error?.code`，在目录刚打开尚未注册时过早发起按目录查询并在注册完成后未自动刷新。
   - 修复：在 `RsiEvolutionBubbleHost` 中订阅 `workLedgerProject(dir)?.id`，已注册时传入 `projectID`，同时识别嵌套与顶层 `project_identity_required` 错误码并在重试期间保持加载态；一旦项目完成注册立即自动触发概览刷新恢复正常状态。
3. **`BO-06`（低，同一隐式工作区在侧边栏、悬浮卡与任务/归档表面呈现三套名称）— `packages/overlay/src/components/work-ledger/rows.tsx`、`mission-card.tsx`、`ArchivePanel.rows.tsx`、`CommandPalette.commands.ts`、`SettingsProjectScope.tsx`、`ProjectMemorySection.controller.ts`、`mailbox-state.ts`**
   - 根因：侧边栏等 9 处使用 `work_ledger.implicit_project_row`（`Workspace <suffix>` / `工作区 <suffix>`），任务卡/归档/设置等 6 处使用 `work_ledger.implicit_project`（`Quick Workspace` / `临时工作区`），而悬浮卡 `tooltipFolderName` 未传隐式标签直接暴露 36 位原始 UUID。
   - 修复：全量干净表面统一使用 `projectLedgerDisplayName` + `t("work_ledger.implicit_project_row")`（悬浮卡一并接入自定义名称与规范显示名），消除三套冲突命名与原始 UUID 泄露（零 `i18n/*.json` 修改）。
4. **`BP-01`（中，`BL-05`，Side Chat 键盘回底卸载聚焦按钮致焦点掉落 `BODY`）— `packages/overlay/src/components/SideChatPanel.tsx`**
   - 根因：点击或按 `Enter` 激活回底按钮直接调用 `scrollToLatest()` 将 `tracking` 置为 `true` 卸载自身，未将焦点移交侧栏输入框。
   - 修复：复用主对话同款聚焦归属判断，仅当用户激活回底按钮且焦点位于该按钮时，在调用 `scrollToLatest()` 后将焦点以 `{ preventScroll: true }` 移交至可用 `sessionState.textarea`，不影响后台自动滚动。
5. **`BP-02`（低，`BL-07`，300px 窄栏演示文稿正文缩至 9.79px）— `packages/overlay/src/components/interactive-artifact/PresentationArtifact.tsx`、`PresentationArtifact.css`**
   - 根因：`applyResponsiveDeckSize` 将所有 `< 520px` 宽度写死为 `560px` 逻辑宽且仅在布尔窄态切换时重配，导致 300px 栏内缩放比降至 0.49、20px 正文缩至 9.79px。
   - 修复：按实际 `host.clientWidth` 动态量化计算窄态逻辑宽（`320`–`560px`，保持原始宽高比并按尺寸键重配 Reveal），同步优化极窄态幻灯片内边距（`[data-compact="true"]`），使 300px 栏内正文渲染稳定 ≥13px 且 420px/520px/展开态平滑自适应。
6. **`BP-04`（中，电子表格撤销/重做栈清空时按钮变禁用致焦点掉落 `BODY`）— `packages/overlay/src/components/interactive-artifact/SpreadsheetArtifact.tsx`**
   - 根因：`Undo`/`Redo` 按钮直接绑定 `disabled={history().undos === 0}`，执行最后一步历史命令后按钮被禁用，浏览器将焦点丢弃至 `BODY`。
   - 修复：为 `Undo`、`Redo` 与 `Fit columns` 绑定按钮引用；当持焦的历史按钮完成操作后被禁用且用户未中途移焦时，优先将焦点移交至可用的对侧历史按钮，若双栈均空则移交至 `Fit columns` 或表格宿主区域。
7. **`BP-05`（低，窄栏换行产物工具栏的复制/下载状态绝对定位遮挡并拦截下一行按钮点击）— `packages/overlay/src/styles/surfaces/messages.06-artifact-shell.css`**
   - 根因：`.msg-artifact__action-status` 使用 `position: absolute; top: 100%; right: 0; z-index: var(--ui-z-raised)`，在窄栏工具栏折行时悬空盖在第二行按钮（如 `按内容调整列宽`）上方并截获指针命中。
   - 修复：将 `.msg-artifact__action-status` 改为流式排版（`position: static; pointer-events: none;`），空态收拢为 `0×0` 零占位但保留 `role="status"` 无障碍直播区，有文案时自然参与弹性布局折行且永不遮挡或拦截任何按钮点击。

---

## 延后项与已解决项说明（8 项）

- **已确认并行修复（1 项）**：`BN-02`（`BJ-05` 跨项目导入冲突分类）已被并行提交在 `cli/cmd/import.ts` 修复并经 Astra 实机复测通过。
- **并行活跃脏文件严格保护延后（7 项）**：
  - `BN-03`（P2，并发移除 worktree 列举 500）：`worktree/project-api.ts`、`server/routes/project.ts`、`server/routes/experimental.ts` 处于并行脏状态。
  - `BO-02`（中，Artifact Space 末项取消置顶二次加载卸载按钮）：`ArtifactSpace.gallery.ts`、`ArtifactSpace.tsx` 处于并行脏状态。
  - `BO-03`（中，中文专家团市场空 ZIP 英文报错）、`BO-05`（低，中文自进化引导词与设置页名不匹配）、`BO-08`（低，定时任务缺必填字段无提示）：涉及并行脏状态 `i18n/*.json` 及市场组件/压缩包输入模块。
  - `BO-07`（低，1024px 英文 Artifact Space 搜索提示截断）：`artifact-space.css`、`ArtifactSpace.tsx` 处于并行脏状态。
  - `BP-03`（中，300px 代码产物查找面板遮盖源码与底部替换行）：`messages.07-tables-charts-diff.css` 处于并行脏状态。

---

## 验证与交付计划

1. **Wave 150 正向契约测试**：新建 `packages/opencorvus/test/round16-wave150-astra-remediation.test.ts` 覆盖 `BM-01`、`BM-02`、`BM-03`、`BN-01` 全部正向契约，回归相关 rewind/recovery/cli 测试、`packages/opencorvus` `typecheck` 与 `check:module-topology`。
2. **Wave 151 Overlay 门禁与可见 Chromium（`headless: false`）逐项视觉复验**：执行 `packages/overlay` `typecheck`、`check:i18n`、`check:css-tokens`、`build`（含渲染器公开面检查），在独立隔离端口 `18095`/`18105` 通过 Node.js Playwright 访问 `http://127.0.0.1:18095/ui/` 逐项实机复验 7 项 UI 修复并逐张 `read_file` 人工目视确认（0 `pageerror`，双端口释放）。
3. **分波次精确路径提交与推送**：依次精确提交 Wave 150、Wave 151、本规格与双份 README 索引，拉取合并 `origin/main` 后经完整 `.husky/pre-push` 推送至远端。

---

## 交付与实机验证账本（Delivery & Verification Ledger）

### 已提交代码波次

| 波次 | Commit SHA | 覆盖项 | 涉及文件 |
| --- | --- | --- | --- |
| **Wave 150（后端）** | `787cf8560` | `BM-01`（`BI-02`）、`BM-02`（`BI-03` Git 路径）、`BM-03`、`BN-01`（`BJ-03`） | `packages/opencorvus/src/session/rewind.ts`、`packages/opencorvus/src/snapshot/checkpoint.ts`、`packages/opencorvus/src/session/assistant-commits.ts`、`packages/opencorvus/src/cli/execution/run.ts`、`packages/opencorvus/test/round16-wave150-astra-remediation.test.ts`（5 文件，`+526/-20`） |
| **Wave 151（Overlay Web UI）** | `1130b2ac0` | `BO-01`、`BO-04`、`BO-06`、`BP-01`（`BL-05`）、`BP-02`（`BL-07`）、`BP-04`、`BP-05` | `packages/overlay/src/app/navigation.ts`、`RsiEvolutionBubbleHost.tsx`、`work-ledger/rows.tsx`、`ArchivePanel.rows.tsx`、`SettingsProjectScope.tsx`、`ProjectMemorySection.controller.ts`、`mailbox-state.ts`、`SideChatPanel.tsx`、`PresentationArtifact.tsx`、`PresentationArtifact.css`、`SpreadsheetArtifact.tsx`、`messages.06-artifact-shell.css`（12 文件，`+201/-40`；`mission-card.tsx` 与 `CommandPalette.commands.ts` 同语义更新已由并行提交 `7ac897d97` 汇入主线，全程零 `i18n/*.json` 修改） |

### 后端与构建门禁验证证据

- `bun test --cwd packages/opencorvus test/round16-wave150-astra-remediation.test.ts`：**4 pass / 0 fail（27 assertions）**，正向覆盖 `BM-01`（重现文件使 `previewToken` 变更并在改盘/分支前抛 409 `RewindPreviewStaleError`）、`BM-02`（相同 Git 起始树哈希二次 rewind 完整恢复 `B`）、`BM-03`（原子闭合未结束 `text`/`reasoning` 分段且保留已闭合分段原时间戳）、`BN-01`（未知 `--command` 抛 404 `NotFoundError`、不可用 `--variant` 抛 400 `ConfigCandidateValidationError`，合法组合放行）。
- `bun test --cwd packages/opencorvus test/round32-sandbox-rewind-hardening.test.ts`：**11 pass / 0 fail**（完整回归混合 Git+checkpoint 连续性、重开保留间隔、跨目录 worktree 去重与应用回执边界语义）。
- `bun run --cwd packages/opencorvus typecheck`：**exit 0（零 TypeScript 错误）**。
- `bun run check:module-topology`：**ok（2120 modules，12372 static edges，static cycles 0，server cycles 0，11 clean imports passed）**。
- `packages/overlay` 门禁：`tsc --noEmit`（**exit 0**）、`check:i18n`（**ok，2 locales，6024 top-level keys**）、`check:css-tokens`（本波次改动的 `PresentationArtifact.css` 与 `messages.06-artifact-shell.css` **0 未解析 token**；仅报告并行脏文件 `messages.07-tables-charts-diff.css:374`）、`build`（`vite build` + `check:renderer-surface` **exit 0，1 assignment, 1 declared global**）。

### 可见 Chromium（`headless: false`）实机复验与 8 图人工目视确认

- **实机环境**：Node.js Playwright 启动可见桌面 Chromium（`1440×900`，暗色主题，`en-US`），通过主后端 `http://127.0.0.1:18095/ui/`（未单独启动 Vite，独立流式 Mock 端口 `18105`），驱动脚本 `scratch/r16-verify-driver.cjs`，全程 **`pageErrors: []`**，退出后实测 **`PORTS_FREE=18095:true 18105:true`**。
- **逐项实证结果（全部 8 张截图已由主控 Agent 经 `read_file` 逐张目视审查）**：
  1. `01-bo04-evolution-cold-start.png`（**`BO-04`**）：冷启动首次注册期间 `Evolution` 保持 `Loading…`（`unavailable: false`），项目注册完成后自动刷新收敛为 `Collecting`（`unavailable: false`）。
  2. `02-bo06-sidebar-tooltip-workspace-name.png` & `08-bo06-missions-unified-workspace-name.png`（**`BO-06`**）：隐式日期 UUID 目录 `2026/12/27/7f964e73-a91e-4b32-a2e7-c45bcb7e4ddd` 在侧边栏项目树、行悬浮摘要卡（`tooltipFolder: "Workspace 7e4ddd"`，`tooltipHasRawUuid: false`）、Settings Memory 项目选择器（`"Workspace 7e4ddd"`）及 Missions 看板卡片（`hasWorkspace7e4ddd: true`、`hasQuickWorkspace: false`、`hasRawUuid: false`）完全统一为 `Workspace 7e4ddd`。
  3. `03-bp02-slides-300px-readable.png`（**`BP-02`/`BL-07`**）：300px 右侧栏（`hostWidth: 283`，`data-narrow="true"`，`data-compact="true"`）Slide `2 / 3` 缩放比 `0.6925`，20px 正文实际渲染 **`13.85px`**（较修复前 `9.79px` 提升 41.5%，清晰无裁切）。
  4. `04-bp05-toolbar-status-no-overlap.png`（**`BP-05`**）：300px 窄栏换行电子表格工具栏点击 Copy 后 `Copied` 以流式排版（`position: static; pointer-events: none`）呈现，与 `Fit columns to content` 按钮零重叠（`overlapsFitButton: false`）且命中测试直接落在该按钮（`hitIsFitButton: true`）。
  5. `05-bp04-sheet-undo-redo-focus.png`（**`BP-04`**）：单元格编辑 `77` 后键盘触发 `Undo` 清空撤销栈，焦点自动移交至 `BUTTON "Redo"`；再次回车触发 `Redo` 清空重做栈，焦点自动移交回 `BUTTON "Undo"`（目视可见聚焦环落于 `Undo` 按钮，零掉焦 `BODY`）。
  6. `06-bp01-sidechat-jump-focus.png`（**`BP-01`/`BL-05`**）：Side Chat 滚轮上滚脱离底部后键盘回车激活 `.side-chat-scroll-bottom`，焦点直接移交侧栏输入框（`activeAfterJump.tag === "TEXTAREA"`），紧随键入 `"next"` 完整落入侧栏草稿且目视可见蓝色聚焦环。
  7. `07-bo01-mission-start-composer-focus.png`（**`BO-01`**）：`Create Mission` → `Start now` 后不操作鼠标键盘，待弹窗退出且输入框启用后自动聚焦主会话输入框（`activeAfterMissionStart.id === "chatTextarea"`，`composerDisabled: false`，目视可见蓝色聚焦环）。

# OpenCorvus 第二十一轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 113–117）

> **日期**：2026-12-27  
> **状态**：实施中（已完成四路独立只读 Astra 深度审计、线上 CI 失败根因复现、主协调器逐行实码抽检核验与零冲突围栏切分，进入分波次实施与验收）  
> **审计基线**：不可变提交 `585f9cbf3` → 当前主线 `5961707fd`（Round 20 Waves 108–112 `585f9cbf3` 与并行 Round 7 / Slices Q–R `5961707fd` 均已合入；当前共享工作区仅余 17 项并行未提交变更，本方案全部 5 个波次与该 17 项严格 100% 零重叠）  
> **执行模式**：主协调器独立实码核验、架构裁决与沙箱外真实运行/可见有头 Chromium 视觉验收 + 四路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`-s read-only`，零写入、零委托）覆盖后端/CI 固定点（Slice `BY`）、Overlay/官网/Registry（Slice `BZ`）、全仓剩余死导出第二波 AST 普查与 10 包测试树 0 诊断/0 抑制守卫（Slice `CA`）、以及跨切面渠道/Tauri 原生 Rust/打包脚本/工作流与薄弱核心子系统（Slice `CB`）。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> 继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化

### 2. 基线量化事实、线上 CI 实证与已读资料
- **实时线上 GitHub Actions 阻断根因（`585f9cbf3`）**：
  - `deploy opencorvus.com`（Run `52000562829`）与 `CI / verify`（Run `52000562799`）双双失败，4 项根因已全数实码与内存复现确认（`BY-CI-01..04`）：
    1. [generated-artifacts.ts](file:///d:/myhexin-local/opencorvus/script/generated-artifacts.ts#L12) 将 `packages/sdk/js/src/platform-artifact-tool-ids.ts` 标为 `prettier`，而独立 SDK 构建（`packages/sdk/js/script/build.ts:500-503`）发布未折叠多行原文，导致固定点 4 行差异。
    2. 提交 `26aa99af4` 仅更新 `packages/sdk/openapi.json` 未重生成 `sdk.gen.ts`/`types.gen.ts`；提交 `4f039ab2d` 按脏工作区 `openapi.json` 生成双语 `api.mdx`（327 行/语言漂移）。
    3. `.husky/pre-push` 对工作区而非已提交树执行 `docs:check`，放行了本地脏树通过但已提交树失配的推送。
- **全仓规模与债务基线（`585f9cbf3`）**：
  - 非 DDL（Data Definition Language，数据定义语言）后端文件仅余 **4 个 `> 900` LOC**（`skill/manager.ts` 961、`project/deletion-cleanup.ts` 938、`config/schema.ts` 927、`memory/project-memory-organizer.ts` 926），全部位于干净围栏；Overlay 仅余 **10 个干净 `> 710` LOC** 文件（最高 `ChangesPanel.tsx` 781）。
  - Knip 6.57.0 剩余 1,507 项未使用导出/类型中，经 7,276 文件 AST 交叉核验与 11 个 TypeScript 编译器程序内存仿真（`0` 新增诊断），锁定剩余全部干净可清理死导出 **426 项（222 文件：182 后端 + 39 Overlay + 1 `channel-runtime`）**。
  - 全仓 10 个包 1,827 份测试文件保持 **`0` 显式 `any`**，但仍残留 **19 处真实语义诊断**（后端 9 处、Overlay 9 处、`transport-protocol` 1 处）、**1 处真实测试树 ESLint 抑制**（`round41-metricjson-bundle.test.ts:41`）及 **3 处 Rule IV 违规 UI 文案断言**（`round6-coherence.test.ts:55,212,307`）。
- **主协调器逐行实码抽检复核**：直接核验 `script/generated-artifacts.ts:12`、`packages/channel-runtime/src/delivery.ts:105-160`、`packages/opencorvus/src/channel/ingress/delivery.ts:125-165`、`packages/overlay/src/services/composer-draft.ts:95-175`、`packages/web/src/components/SquadDetailPage.astro:210-235` 及 `packages/opencorvus/test/round41-metricjson-bundle.test.ts:35-55`，6/6 逐字吻合。

### 3. 四路只读 Astra 审计汇总（Slices `BY`–`CB`）
| 切片 | 覆盖域 | P0 | P1 | P2 | 文档/拆分 | 核心发现 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **BY** | 线上 CI 固定点 + 近期后端波次 + Top-8 后端拆解 | 4 | 11 | 5 | 8 份 `< 755` LOC 零环拆解 | 固定点格式化冲突/SDK&文档脱节/pre-push 盲区；子 worktree 凭据误删与 Mission 漏恢复、连续 rewind 唯一索引吞证、恢复内存态崩溃丢标、顺序 `cd` 解析偏差、`apikey` 写守卫漏检；消灭全部 4 个 `> 900` LOC 非 DDL 文件 |
| **BZ** | 近期 Overlay & 官网/Registry + Top-10 Overlay 拆解 | 0 | 9 | 11 | 10 份 `< 636` LOC 零环拆解 | 切换端点抹除无关草稿附件与未完 `@skill("")` 阻塞切连、MCP 失败状态允许覆写、Browser/Computer 保存覆写并发编辑、worktree 权限重试失效、Windows 路径任务失配、官网深色标签 1.10:1 不可见、Registry 分发迁移与重名 zip 校验、TS80005 边界绕过 |
| **CA** | 全仓剩余死导出第二波 AST 普查 + 10 包测试树守卫 | 0 | 20 | 3 | 222 文件 / 426 项死导出（0 新增诊断仿真） | 完整清零剩余干净死导出面；清零全部 19 处真实测试语义诊断、1 处测试 ESLint 抑制与 3 处 Rule IV UI 文案断言 |
| **CB** | 渠道适配器 + Tauri Rust + 打包/工作流 + 薄弱核心子系统 | 0 | 8 | 19 | 4 处结构/数据文档修正 | 渠道预发送 `ambiguous` 死锁/错误 JSON 外泄/Matrix 回放阻塞/Slack ID 缺频道/空转写伪造用户输入；Tauri 附着误杀活跃后端/退役恢复漏网/租约落盘次序/预览选区覆盖样式；打包自毁输入/Docker 不可行命令/CI 盲区；Visual QA 视口未绑定抓图尺寸、ACP 工具 ID 冲突、QuickNote/Workbench Unicode 边界 |

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：禁止 fallback、双读写、旧协议兼容层、host 端流程门；全仓维持 `0` 显式 `any`、`0` 测试树/非生成源码抑制注释、模块循环 `0/0/0`、包循环 `0`、全流式大语言模型（LLM，Large Language Model）调用。
2. **受保护文件与并发隔离**：严禁修改 `package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`packages/opencorvus/src/storage/migrations/*`（v1–v30）及当前 17 项并行未提交文件（含 `i18n/{en-US,zh-CN}.json` 等）。
3. **测试与视觉验收铁律**：
   - 非用户界面（UI，User Interface）改动必须附带聚焦**正向契约测试**；禁止负向测试与无效哈希检查（Rule III）。
   - **严禁新增、修改或运行任何 UI 自动化测试**，并删除触及路径中现存的 3 处 UI 文案断言（Rule IV）；所有 Overlay UI 与官网改动必须重建生产产物，在隔离端口以 **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题桌面截图，并由主协调器使用 `read_file` 人工逐张复核。
4. **Git 共享工作区安全**：绝不使用 `git reset`/`clean`/`rebase`/`push --force`/`--no-verify`；每波次精确路径隔离提交；终局收敛后验证已提交树固定点、拉取合流并推送 `origin/main`。

---

## 零冲突分波次实施方案（Waves 113–117）

| 波次 | 并发组 | 覆盖项与根因修复 | 100% 干净独占文件围栏 |
| --- | --- | --- | --- |
| **Wave 113** | 并行组 1（∥ Wave 114） | **后端核心一致性（`BY-01..16`、`CB-30..35`）、全部 8 项 `< 770` LOC 零环拆解（消灭全部 4 个剩余 `> 900` LOC 非 DDL 文件）与后端测试 0 诊断/0 抑制恢复（`CA-T2`/`CA-T6`）** | `packages/opencorvus/src/{provider/{removal,provider-state},project/{deletion-cleanup,deletion-manifest},engine/host-recovery,mission/{session,process-recovery},session/{interrupted-assistant-recovery,assistant-commits,rewind},snapshot/checkpoint,skill/{manager,manager-bundles},scheduler/automation/commands,tool/{browser-preview,bash-command,read,read-image-region},browser-preview/{live-origins,liveness},permission/shell-scope,config/{core,schema,assistant-schemas},plugin/openai/{codex,codex-loopback},acp/agent-events,quicknote/{routes,text-processor,service},sandbox/network-proxy,workbench/board,visual-qa/{output-tools,evidence},memory/{project-memory-organizer,organizer-document},cli/interactive/{app,submission},agent/{runner,runner-admission}}.ts`、`packages/opencorvus/test/{compaction-native-reference,declarative-hooks,harness-round16-repair-provider-tool-dispatcher-reveal-materialization-parts-extension,harness-round6-astra-remediation,memory/project-memory,wave62-recovery-and-extensions,round41-metricjson-bundle,round21-by-coherence}.test.ts` |
| **Wave 114** | 并行组 1（∥ Wave 113） | **线上 CI 固定点与打包/工作流修复（`BY-CI-01`/`BY-CI-04`/`CB-20..26`）、渠道交付完整性（`CB-01..08`）、Tauri 桌面 Rust 所有权与预览选区（`CB-10..15`）、传输测试 0 诊断（`CA-T4`）与结构/数据文档校准（`CB-40..43`）** | `script/{generated-artifacts,package-local,release-automation,release-automation.test,github-actions-workflow-contract.test}.ts`、`.husky/pre-push`、`.github/workflows/{test,deploy-opencorvus-com}.yml`、`packages/opencorvus/script/{docs/render-api-md,build-clean}.ts`、`packages/overlay/script/build-docker.ts`、`packages/channel-runtime/{src/{delivery,adapter,adapter-lifecycle,inbound,event-consumer,bootstrap,core,stt/pipeline,stt/providers/{deepgram,openai-whisper,local-cli},adapters/{discord,googlechat,msteams,matrix,slack,feishu,wecom,whatsapp}}.ts,test/round21-cb-delivery.test.ts}`、`packages/opencorvus/src/channel/ingress/delivery.ts`、`packages/overlay/src-tauri/src/{lifecycle,settings,payload,payload/leases,supervisor/stop,supervisor/state,preview/guest_runtime,preview/page_info,preview/scope,preview/selection}.rs`、`packages/overlay/src/components/{BrowserPreviewPanel.native-lease,BrowserPreviewPanel.native-state}.ts`、`packages/transport-protocol/test/round20-bv-stream.test.ts`、`CODEBASE_STRUCTURE.md`、`specs/current/architecture/02-data.md` |
| **Wave 115** | 并行组 2（∥ Wave 116） | **Overlay 干净缺陷（`BZ-01..10`，仅用既有 i18n 键不碰脏词表）、Website 与 Registry 修复（`BZ-W1..W8`）、Top-10 干净 `> 710` LOC Overlay 零环拆解（`BZ-S1..S10`）、Overlay 测试树 9 处诊断清零与 3 处 Rule IV UI 文案断言清理（`CA-T3`/`CA-T7`）** | `packages/overlay/src/{services/{composer-draft,connection-settings,composer-mention,permission-mode,task-directory,task,usage,sse,sse.diagnostics},store/{board,board.selection,card-tree-stats,card-tree-node-stats},app/{WorkspacePanels,WorkspacePanels.files,work-ledger-actions,work-ledger-chat-actions},components/{ChangesPanel,ChangesPanel.branch-menu,BrowserPreviewPanel.core,BrowserPreviewPanel.address,ContinuousGoalControl,ContinuousGoalControl.form,FileExplorerPanel,hud-readings,project-runtime/{runtime-operations,worktree-removal},settings/{BrowserComputerPanel,PermissionsPanel,PermissionLedger,UsagePanel,skill-market/{mcp-status,mcp-controller,McpServers}}}}.{ts,tsx}`、`packages/transport-protocol/src/visible-mentions.ts`、`packages/opencorvus/src/mcp/config-mutation.ts`、`packages/opencorvus/script/generate-website-boundary.ts`、`packages/web/src/{lib/{website-registry-contract,website-registry-publication,website-registry-revisions,website-registry-seed-validation,expert-squad-facts,architecture-explorer/{client,render},tabs},components/{SquadDetailPage,OcCaseGallery,OcMissionCase,squad-detail/Dialogs,squad-detail/model}}.*`、`packages/overlay/test/{browser-preview-service,permission-grant-scope,round20-overlay-coherence,round6-coherence,round20-bw-contracts,workspace-admission,round21-bz-contracts}.test.ts`、`packages/web/test/{round19-bt-facts,round21-bz-registry}.test.ts` |
| **Wave 116** | 并行组 2（∥ Wave 115） | **全仓剩余死导出第二波 AST 清理（`CA-1`/`CA-2`/`CA-3` 实时零冲突子集）**：启动前再次对照实时 `git status` 与 Waves 113–115 围栏过滤，清理剩余全部干净后端、Overlay 与 `channel-runtime` 零消费者死导出与内部过导出，保持 `0` 新增 TS 诊断与 `0/0/0` 环 | 启动前按实时 `git status` 精确过滤后的 100% 干净文件清单（~195 文件） |
| **Wave 117** | 终局收敛 | 统一重生成 OpenAPI / SDK / 双语 `api.mdx` / `website-boundary` 并通过 `script/generated-artifacts.ts --check-clean-worktree` 固定点验证（彻底根治 `BY-CI-02`/`BY-CI-03` 让线上 `deploy opencorvus.com` 与 `CI verify` 全绿）、跑全套硬门禁与 10 包测试树 0 诊断/0 抑制证明、重建 Overlay & Web 生产包并执行 **Node.js 可见有头 Chromium（`headless: false`）** 双端人工逐图视觉复核、回填本台账与双索引并经完整 `.husky/pre-push` 推送 `origin/main` | 生成固定点同步、索引更新、本台账回填与推送 |

---

## 交付与验收台账（Waves 113–117）

| 波次 | 提交 SHA | 覆盖项 | 沙箱外真实运行验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Plan** | *(待回填)* | Round 21 四路只读 Astra 审计（BY/BZ/CA/CB）与 Waves 113–117 零冲突方案 | 线上 CI 根因复现 + 6 处实码逐行核验 | 进行中 |
| **Wave 113** | *(待回填)* | `BY-01..16`、`CB-30..35`、`BY-S1..S8`（消灭全部 4 个 `> 900` LOC 非 DDL 文件）、`CA-T2`/`CA-T6` | 待验收 | 待执行 |
| **Wave 114** | *(待回填)* | `BY-CI-01`/`BY-CI-04`、`CB-01..08`、`CB-10..15`、`CB-20..26`、`CB-40..43`、`CA-T4` | 待验收 | 待执行 |
| **Wave 115** | *(待回填)* | `BZ-01..10`、`BZ-W1..W8`、`BZ-S1..S10`（10 项 `< 645` LOC 零环拆解）、`CA-T3`/`CA-T7` | 待验收 | 待执行 |
| **Wave 116** | *(待回填)* | `CA-1`/`CA-2`/`CA-3`（全仓剩余干净死导出第二波 AST 清理） | 待验收 | 待执行 |
| **Wave 117** | *(待回填)* | `BY-CI-02`/`BY-CI-03` 固定点同步 + 全套硬门禁 + 可见有头 Chromium 人工视觉复核 + 推送与线上 CI 复核 | 待验收 | 待执行 |

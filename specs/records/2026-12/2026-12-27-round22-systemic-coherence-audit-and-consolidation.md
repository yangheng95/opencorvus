# OpenCorvus 第二十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 118–122）

> **日期**：2026-12-27  
> **状态**：实施中（已完成四路独立只读 Astra 深度审计、线上 `deploy opencorvus.com` 失败根因复现、主协调器逐行实码抽检核验与零冲突围栏切分，进入分波次实施与验收）  
> **审计基线**：不可变提交 `51abb0d57`（Round 21 Waves 113–117 全数合入推送后，并行 Round 7/8 与 Slices Q–T/Y–AB/AC–AD 累计新增 34+ 笔同行提交；实时围栏过滤严格避开所有并发修改文件）  
> **执行模式**：主协调器独立实码核验、架构裁决与沙箱外真实运行/可见有头 Chromium 视觉验收 + 四路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`-s read-only`，零写入、零委托）覆盖全新检出 CI 自举与近期后端一致性（Slice `CC`）、已解锁 Round 21 项与近期 Overlay/官网一致性及 10 项零环拆解（Slice `CD`）、Wave 116 后第三波死导出普查与全仓 10 包测试树 0 诊断/Rule III&IV 守卫（Slice `CE`）、以及共享契约包/Tauri 原生 Rust 零 `#[allow]` Clippy 蓝图与 21 份现行架构文档漂移（Slice `CF`）。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> 继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化

### 2. 基线量化事实、线上 CI 实证与已读资料
- **实时线上 GitHub Actions 状态（`51abb0d57`）**：
  - `CI / verify` 已恢复通过（`AUDIT: success`、`VERIFY: success`）。
  - `deploy opencorvus.com`（Runs `52017815129` 与 `52022452053`）在全新检出步骤 `bun ./script/generate.ts` 失败，直接报错：`error: Cannot find module '@opencorvus-ai/sdk/expert-squad-manifest-v2' from 'packages/opencorvus/src/expert-squad/version.ts'`。
  - 根因（`CC-CI-01`/`CC-CI-02`/`CC-CI-03`）：[packages/sdk/js/package.json](file:///d:/myhexin-local/opencorvus/packages/sdk/js/package.json) 的 9 个导出缺少与 `packages/util`、`packages/plugin` 一致的 `"bun"` 源码条件（且 `./gen/client` 缺少 `"source"` 与 `"import"`），导致任何无预构建 `packages/sdk/js/dist` 的全新检出执行 `script/generate.ts`、`build-landing-dist.ts`、`package-linux-binary.ts` 或根 `bun test` 时全部在启动阶段失败；经 `packages/plugin/script/publish-package.ts` 内存实证，补齐 9/9 条件导出后工作区全数自举，且发布阶段 `buildPublishPackageJson` / `assertPublishManifest` 生成的编译发布清单保持 100% 字节一致。
- **全仓规模与债务基线（`51abb0d57`）**：
  - 非 DDL（Data Definition Language，数据定义语言）后端已无 `> 900` LOC 干净文件（Top 干净文件集中在 `856–888` LOC）；Overlay 仍有 10 个干净 `> 708` LOC 文件（最高 `runtime-operations.ts` 798、`ChangesPanel.tsx` 790、`BrowserPreviewPanel.core.ts` 750）。
  - Knip 6.57.0 在 Wave 116 清除 362 项后从 1,507 降至 **1,180**；Slice `CE` 进一步锁定 **135 项干净可执行第三波死导出**（73 文件：105 后端 + 29 Overlay + 1 `channel-runtime`，11 个 TypeScript 编译器程序内存仿真 `0` 新增诊断，预期降至 **1,045** 且无二次暴露）。
  - 全仓 10 包 1,855 份测试文件保持 **`0` 显式 `any`** 与 **`0` 测试树抑制注释**，但同行 34 笔新增提交引入/暴露 **53 处测试语义诊断**（47 后端 / 22 文件、5 Overlay / 3 文件、1 传输协议）及 **8 个文件的 Rule IV UI 文案断言违规**（`CE-T7.1..T7.8`）。
  - `packages/overlay/src-tauri` 存在 19 处 `cargo clippy --all-targets -- -D warnings` 告警与 2 处现存 `#[allow]` 属性（`supervisor/health.rs:370`、`paths.rs:132`），Slice `CF` 已给出零 `#[allow]`、Serde/Tauri 线缆 JSON 字节兼容的完整 `Box` 化重构蓝图（`CF-10`）。
- **主协调器逐行实码抽检复核**：逐字核验 `scheduler/event-acceptance.ts:68-118`、`session/status.ts:235-320`、`transport-protocol/src/native/preview.ts:185-220`、`packages/web/src/styles/custom.css:295-335`、`src-tauri/src/lifecycle.rs:620-655` 及 `overlay/src/components/settings/skill-market/mcp-controller.ts:495-520`，6/6 逐行吻合。

### 3. 四路只读 Astra 审计汇总（Slices `CC`–`CF`）
| 切片 | 覆盖域 | P0 | P1 | P2 | 拆解 / 清理规模 | 核心发现 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **CC** | 全新检出 CI 自举 + 近期 34 笔后端 + 下 8 个后端拆解 | 1 | 12 | 13 | 7 项干净 `<= 706` LOC 零运行时环拆解 | `packages/sdk/js/package.json` 9/9 缺 `"bun"` 源码条件阻断官网发布；多页事件准入主键冲突回滚健康任务、准备态停止返 `false` 且释放时挂起等待者、批次工具提升丢清理属主、压缩重放丢错误类型、问题覆盖截断、抓图依赖无关最新目标、Skill URL/闰日校验、`db` CLI 丢 `__proto__` 列、Mission 409 契约遗漏 |
| **CD** | 6 组解锁 Round 21 项 + 近期 Overlay/官网 + 10 项 Overlay 拆解 | 0 | 4 | 18 | 10/10 干净 `<= 632` LOC `0/0/0` 环拆解 | 6/6 解锁项仍全部复现；新增 Provider 切表单静默丢草稿、MCP 不确定回执误确认竞态定义、Extension 关高级仍回填配对码、搜索历史去抖丢草稿/修剪空格/无障碍缺失、Artifact Space 报错误显空态、Mission Board Windows 目录分裂、Vega Escape 抢占、终端复制清错选区、历史 Diff 跨修订错位；官网文档侧栏对比度 **1.13:1/1.34:1**、存储失败丢主题选择、`WorkflowTopology` 误标证据输出 |
| **CE** | Wave 116 后第三波 Knip 普查 + 10 包测试树与 Rule III/IV | 0 | 3 | 3 | 73 文件 / 135 死导出（0 新增诊断）；53 测试诊断；8 文件 Rule IV 清理 | 清零全仓 53 处测试语义诊断与 8 处近期新增 UI 文案断言，收割第三波全部 135 个干净死导出 |
| **CF** | 共享契约包 + Tauri/Native Rust 零 Clippy + 21 份架构文档 | 0 | 6 | 16 | 3 个 Rust crate 零警告零 `#[allow]`；6 份现行文档校准 | 预览标识在 `transport-protocol` 被二次截断为 500 字符、SDK SSE 重试重放写请求并吞错、Mattermost 图片上传在 `ambiguous` 之后、服务基址接受查询串破坏路径、SDK 专家团构建与 Host 准入漂移、中英文 `@mention` 边界失配；Tauri 更新停服后无后端恢复、Windows 通知注册表错判、下载名上标别名、安装 handoff 覆盖、取消来源丢失、Project-index 清理覆盖主诊断；`public-website.md` 仍标 Registry v1 |

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：严禁 fallback、双读写、旧协议兼容层与 host 流程门；全仓保持 `0` 显式 `any`、`0` 测试树与非生成源码抑制注释、`0` 新的 `#[allow]`（并清除 Rust 现存 2 处 `#[allow]`）、运行模块循环 `0/0`、包循环 `0`、全流式大语言模型（LLM，Large Language Model）调用。
2. **受保护文件与并发隔离**：严禁修改 `bun.lock`、`Cargo.toml`、`Cargo.lock`、`packages/opencorvus/src/storage/migrations/*`（v1–v30）及任意实时同行脏文件（如 `i18n/{en-US,zh-CN}.json`、`work-ledger-actions.ts`、`worktree/{project-api,removal}.ts`、`session/index.ts` 等）；[packages/sdk/js/package.json](file:///d:/myhexin-local/opencorvus/packages/sdk/js/package.json) 仅按 `CC-CI-02` 规范化 `exports` 条件映射（不改任何依赖项或版本号，`bun.lock` 保持零变更）。
3. **测试与视觉验收铁律**：非用户界面（UI，User Interface）改动附带聚焦正向契约测试，禁止负向测试与无效哈希检查（Rule III）；**严禁新增、修改或运行任何 UI 自动化测试**，并清理触及路径中全部 8 个文件的 UI 文案断言（Rule IV）；所有 Overlay 与官网改动必须重建生产产物，并在隔离端口通过 **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题桌面截图并由主协调器逐张 `read_file` 人工复核。
4. **Git 共享工作区安全**：所有提交严格使用 `git commit --only` 精确路径隔离，绝不使用 `git reset`/`clean`/`rebase`/`push --force`/`--no-verify`；终局验证干净检出固定点与全量硬门禁后自动推送 `origin/main`。

---

## 零冲突分波次实施方案（Waves 118–122）

| 波次 | 并发组 | 覆盖项与根因修复 | 100% 干净独占文件围栏 |
| --- | --- | --- | --- |
| **Wave 118** | 并行组 1（∥ Wave 119） | **全新检出 CI 自举（`CC-CI-01/02/03`）+ 干净后端 P1/P2 修复（`CC-01/03/04/06/10/11/15/19/20/21`）+ 7 项干净后端零运行时环拆解（`CC-S1..S6` + `project/project.ts` `<= 706` LOC）+ 全量后端测试树 47 处诊断清零与 `CE-T7.1`（`CE-T2`）** | `packages/sdk/js/package.json`、`packages/opencorvus/src/{scheduler/event-acceptance,session/{status,prompt/owner-settlement,processor-tool-batch,compaction,loop-compaction-control,loop-wait,habit-guard,subagent-worktree,subagent-worktree-inspection,context-diagnostics,context-subagents},server/routes/{right-sidebar-conversation,mission},browser-preview/{capture,target,persist.targets},skill/{discovery,definition,skill,eligibility},cli/cmd/db,workbench/{board,board-goals},sandbox/{index,backend},permission/{authority-execution,authority-waiters},visual-qa/{output-tools,output-validation},project/{project,project-sandboxes}}.ts`、22 个后端待修测试 + `round21-by-coherence.test.ts` + `memory/project-memory.test.ts` + NEW `round22-cc-coherence.test.ts` |
| **Wave 119** | 并行组 1（∥ Wave 118） | **共享契约包一致性（`CF-01/02/04/06/08/09`、`CE-T4`）+ 原生 Rust 三 Crate 零警告零 `#[allow]` Clippy 与所有权修复（`CF-10..CF-16`）+ 现行架构与根治理文档校准（`CF-20..24/26`）** | `packages/transport-protocol/{src/{native/preview,visible-mentions}.ts,test/{round8-stream-contracts,round22-cf-contracts}.test.ts}`、`packages/sdk/js/{script/build.ts,src/expert-squad/{files,publication}.ts,test/round22-cf-sdk.test.ts}`、`packages/channel-config/src/resolve.ts`、`packages/channel-runtime/{src/adapters/{mattermost,telegram}.ts,test/round22-cf-channel.test.ts}`、`packages/overlay/src/services/composer-mention.ts`、`packages/overlay/src-tauri/src/{os,os/downloads,contracts,platform/mod,payload/leases,lifecycle,commands,update,preview/selection,supervisor/{health,stop,state},paths,notification,handoff}.rs`、`packages/util/src/process-node.ts`、`packages/opencorvus/src/{shell/process-supervisor/windows-spawn,file/project-index}.ts`、`specs/current/architecture/{public-website,04-extensions,05-config,06-provider}.md`、`CODEBASE_STRUCTURE.md`、`RELEASE.md` |
| **Wave 120** | 并行组 2（∥ Wave 121） | **6 组已解锁 Round 21 + 12 项干净新增 Overlay 与 3 项官网修复（`CD-U1..U6`、`CD-01..03`、`CD-05..13`、`CD-W1..W3`）+ 10 项干净 Overlay `<= 632` LOC `0/0/0` 零环拆解（`CD-S1..S10`）+ Overlay 5 处测试诊断清零与 7 文件 Rule IV 清理（`CE-T3`/`CE-T7.2..T7.8`）** | 启动前按实时 `git status` 复核后的 100% 干净 Overlay/Web/MCP 围栏（绝不碰脏 `i18n/*.json` 与 `work-ledger-actions.ts`） |
| **Wave 121** | 并行组 2（∥ Wave 120） | **全仓第三波死导出 AST 清理（`CE-1`/`CE-2`/`CE-3` 实时零冲突子集，预期 73 文件 / 135 符号 → Knip 1,045，0 新增诊断）** | 启动前按实时 `git status` 与 Wave 120 围栏过滤后的 100% 干净清单 |
| **Wave 122** | 终局收敛 | 全新空 `packages/sdk/js/dist` 实测 `bun ./script/generate.ts` + `generated-artifacts.ts --check-clean-worktree`（实证 `CC-CI-01/02` 根治）、全套 13 项硬门禁、3 个 Rust crate `cargo clippy --all-targets -- -D warnings` 零警告零 `#[allow]` + 全量 `cargo test`、Overlay & Website 生产构建、Node.js 可见有头 Chromium（`headless: false`）双语双主题人工逐图视觉复核、本台账与双索引回填及推送 `origin/main` 并核验线上 CI 转绿 | 生成固定点同步、索引更新、本台账回填与推送 |

---

## 交付与验收台账（Waves 118–122）

| 波次 | 提交 SHA | 覆盖项 | 沙箱外真实运行验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Plan** | *(待回填)* | Round 22 四路只读 Astra 审计（CC/CD/CE/CF）与 Waves 118–122 零冲突方案 | 线上 `52022452053` 复现 + 6 处实码逐行核验 | 进行中 |
| **Wave 118** | *(待回填)* | `CC-CI-01/02/03`、`CC-01/03/04/06/10/11/15/19/20/21`、7 项后端拆解、`CE-T2`/`CE-T7.1` | 待验收 | 待执行 |
| **Wave 119** | *(待回填)* | `CF-01/02/04/06/08/09`、`CF-10..16`（3 crate 零 Clippy 零 `#[allow]`）、`CE-T4`、`CF-20..24/26` | 待验收 | 待执行 |
| **Wave 120** | *(待回填)* | `CD-U1..U6`、`CD-01..03/05..13`、`CD-W1..W3`、`CD-S1..S10`、`CE-T3`/`CE-T7.2..T7.8` | 待验收 | 待执行 |
| **Wave 121** | *(待回填)* | `CE-1`/`CE-2`/`CE-3` 第三波 AST 死导出清理 | 待验收 | 待执行 |
| **Wave 122** | *(待回填)* | 空 `dist` 实测固定点 + 全量硬门禁 + 3 Crate Clippy/Test + 可见 Chromium 人工复核 + 推送 | 待验收 | 待执行 |

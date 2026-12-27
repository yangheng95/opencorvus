# OpenCorvus 第二十二轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 118–122）

> **日期**：2026-12-27  
> **状态**：已完成并合入主线（Waves 118–122 全部沙箱外验证、3 Crate 零 Clippy/零 `#[allow]`、空 `packages/sdk/js/dist` 全新检出自举实证、Overlay & Website 生产构建及 20 张可见有头 Chromium 人工逐图视觉复核均已通过；因同行实时编辑未锁定的 8 组 Overlay 文件与 2 项死导出已如实单列为待后续解锁项）  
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
| **Plan** | `f18bee6dc` | Round 22 四路只读 Astra 审计（CC/CD/CE/CF）与 Waves 118–122 零冲突方案 | 线上 `52022452053` / `52019297188` 三项 CI 失败根因复现 + 6 处实码逐行核验 | 已提交 |
| **Wave 118** | `0a6f00209`, `ec431522d` | `CC-CI-01/02/03`（9/9 SDK 源码自举导出）、`CC-01/03/04/06/10/11/15/19/20/21`（10 项后端根因修复 + Mission 409 契约）、7 项后端零运行时环拆解（`<= 706` LOC，115/115 导出保留）、`CE-T2`（47 处后端测试语义诊断清零）+ `CE-T7.1` | `module-topology` `0/0`、`package-topology` 通过、`sdk/js` & `opencorvus` `tsc --noEmit` 通过、5 文件 `62/62`（261 断言）通过 | 已提交 |
| **Wave 119** | `3639664ee`, `797444413` | `CF-01/02/04/06/08/09`（共享契约包一致性）、`CF-10..16`（3 个原生 Rust Crate 零警告零 `#[allow]` Clippy 与所有权修复）、`CE-T4`、`CF-20..24/26`（6 份现行架构与根治理文档校准） | 4/4 `cargo clippy --locked --offline --all-targets -- -D warnings` 均为 **0 告警 / 0 `#[allow]`**、3 Crate `cargo test` **189/189**（`src-tauri` 161 / `process-supervisor` 23 / `project-index` 5）、34 个共享包测试 **283/283**（11,612 断言）通过 | 已提交 |
| **Wave 120** | `1131c5666` | 6 项干净 Overlay 修复（`CD-U2`、`CD-01`、`CD-03`、`CD-08`、`CD-09`、`CD-11`）、4 项官网修复（`CD-U5`、`CD-W1`、`CD-W2`、`CD-W3`）、6 项 Overlay `0/0/0` 零环拆解（`CD-S1/4/6/7/8/10`，`<= 602` LOC，16/16 导出保留）、7 项 `CE-2` 死导出清除、线上 `CI / service tests` 修复（`browser-live-stream.test.ts`）、`CE-T3`（5 处 Overlay 测试诊断清零）与 `CE-T7.2..T7.8`（7 文件 Rule IV 清理） | `packages/overlay typecheck` `0` 错、`check:css-tokens` 通过、`astro check` `0/0/0`、8 文件 Overlay 测试 `40/40`（170 断言）、2 文件官网测试 `4/4`（9 断言）、`CD-W1` 对比度提升至 **5.92:1 / 9.06:1**（侧栏）与 **5.67:1 / 8.44:1**（快捷键） | 已提交 |
| **Wave 121** | `a1a7b0078` | `CE-1`/`CE-2`/`CE-3` 第三波 AST 死导出清理（69 个干净文件 / 126 项符号；叠加 Wave 120 `file-workbench.ts` 与 `artifact-space.ts` 7 项共收割 **133/135**） | `check:dead-code` 通过、`channel-runtime` / `opencorvus` / `overlay` `tsc --noEmit` 均为 `0` 错、`module-topology` `0/0`、Scoped Knip 精确 `-126` 且零新增 | 已提交 |
| **Wave 122** | *(本提交)* | 修复线上 Windows CI `tar` 驱动器路径故障（`script/public-package-release.ts:125-128`）、去导出 Wave 121 唯一暴露上游符号（`mission/execution-wake-occurrence.ts:162`）、剥离纯运行时 `packages/web/src/lib/workflow-counts.ts` 根治 Astro SSR 误卷后端依赖、同步 6 份 `website-boundary` 声明、空 `packages/sdk/js/dist` 自举实证、全量硬门禁、生产构建、20 张可见有头 Chromium 人工逐图视觉复核与主线推送 | `check:process-package-publication` Windows 实测通过；空 `dist` 自举 `CLEAN_CHECKOUT_BOOTSTRAP_OK` + `EMPTY_DIST_BOUNDARY_CHECK_OK`；12/14 硬门禁直接通过（另 2 项仅命中同行未提交 `diff.css` 与工作区路由）；3 Crate Clippy 0 告警/0 `#[allow]` + 189/189 通过；Overlay `build:vite` 与 Website `astro build`（398 HTML + Registry v3）均通过；可见 Chromium 20 张双语双主题截图零控制台/网络错误且逐张人工复核通过 | 已完成 |

---

## 可见有头 Chromium（`headless: false`）双语双主题视觉验收记录（Wave 122，共 20 张实景截图）

运行方式：在隔离本地端口同时启动真实 `bun ./src/index.ts serve`（注入隔离 OCV2 v30 数据集）与全新构建的 `packages/web/dist/server/opencorvus-web.mjs`（注入隔离 Registry v3 SQLite 数据集），通过 Node.js Playwright 启动可见有头桌面 Chromium（`headless: false`，`1440×900`）采集并由主协调器使用 `read_file` 逐张人工视觉复核；全程 **0 `pageerror`、0 `console.error`、0 `HTTP >= 400`**。

| 批次 | 截图范围 | 实机验证关键项 | 人工逐图复核结论 |
| --- | --- | --- | --- |
| **Overlay 暗色 EN（Part 1 + Part 2）** | `01` Workspace、`02` Providers (`CD-S4`)、`04` Browser & Desktop (`CD-S7`)、`05` Mission Skills (`CD-S10`)、`16` Artifact Space (`CD-08/09`)、`17` Providers 脏草稿替换确认弹窗 (`CD-01`)、`18` Browser & Desktop 插件态 | `ProviderCommand.tsx` 顶栏完整渲染；填写 API URL 后再次点击 `+ Add` 实时弹出 `Unsaved input`（`Keep editing` / `Discard input`）确认框（`cd01DialogVisible: true`）；`Space` 产物库卡片、筛选芯片与 `Include archived` 独立展示；`MissionSkillCatalog.tsx` 清晰呈现 | **全部通过** |
| **Overlay 浅色 ZH（Part 1 + Part 2）** | `07` 工作台、`08` 设置、`09` 浏览器与桌面、`19` 产物空间、`20` 模型服务商 | 全界面简体中文化准确无截断、无叠层，浅色对比度舒适清晰 | **全部通过** |
| **Website 亮/暗 EN + 亮 ZH（Part 1）** | `10` Docs Quickstart (Light/Dark EN)、`11` Squad Detail `research-studio` (Light/Dark EN)、`12` Docs 快速开始 (Light ZH)、`13` 专家团详情 (Light ZH)、`14` 首页存储受阻主题留存 (`CD-W2`)、`15` Enterprise Architecture Workbench (Dark EN) | 实时 Chromium 计算确认 `CD-W1` 侧栏非当前链接 `rgb(100,98,98)` / `rgb(184,178,178)`、`opacity: 1`（5.92:1 / 9.06:1），搜索快捷键 5.67:1 / 8.44:1；`CD-U5` 双语自适应编排文案上线；`CD-W3` 旧“证据输出 / Evidence output”清零并准确标注“参考工作流 3 / Reference workflows 3”；`CD-W2` 注入 `localStorage.setItem` 抛 `SecurityError` 后切换主题并在 `pageshow(persisted:true)` 下稳定留存（`before: light -> afterClick: dark -> afterPageshow: dark`）；架构工作台全宽无右侧栏遮挡 | **全部通过** |

---

## 如实声明的未锁定延后项（因同行并行编辑脏文件，严格遵守共享工作区隔离约束）

以下项目因对应源文件在 Wave 120/121 实施期间处于同行活跃未提交状态，为避免覆盖或制造合并冲突而主动延后，不在本轮宣称完成：

1. **Overlay 脏文件延后项（8 组修复 + 4 项拆解）**：
   - `CD-U1` / `CD-02` / `CD-U6` / `CD-S5`（同行活跃编辑 `mcp-controller.ts`、`mcp-add-draft.ts`、`services/mcp.ts`、`i18n/{en-US,zh-CN}.json`）
   - `CD-U3` / `CD-S3`（同行活跃编辑 `BrowserPreviewPanel.core.ts`）
   - `CD-U4` / `CD-S2`（同行活跃编辑 `ChangesPanel.tsx`）
   - `CD-04`（同行活跃编辑 `services/session-fork.ts`）
   - `CD-05` / `CD-06` / `CD-07`（同行活跃编辑 `workspace-search-model.tsx`、`WorkspaceSearchPanel.history.ts`、`WorkspaceSearchPanel.tsx`）
   - `CD-10` / `CD-S9`（同行活跃编辑 `MissionBoard.tsx`）
   - `CD-12`（同行活跃编辑 `terminal/pane-session.ts`）
   - `CD-13`（同行活跃编辑 `services/diff.ts`）
2. **第三波死导出脏文件延后项（2/135 符号）**：`packages/opencorvus/src/workspace/workspace.ts`（`WorkspaceLifecyclePendingError`）与 `packages/overlay/src/services/meta.ts`（`reconcileInterruptedBranchSwitch`）。
3. **跨围栏同行状态说明**：
   - `packages/opencorvus/test/harness-round9-*.test.ts`（3 份同行测试文件存在 21 处诊断，处于本轮围栏之外）。
   - `packages/overlay/src/{services/meta.ts ↔ utils/git-review.ts}` 与 `{services/interaction-reply.ts ↔ store/permission-draft.ts}` 存在 2 处同行新增类型环（本轮所有新增与拆分模块均维持 `0/0/0`）。
   - 工作区 `packages/overlay/src/styles/surfaces/diff.css:43`（同行未提交改动）与 3 份同行未提交路由文件在全仓门禁中分别触及 `check:css-tokens` 与 `api:routes-check`，均不属本轮改动。

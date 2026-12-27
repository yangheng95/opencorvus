# OpenCorvus 第二十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 128–132）

> **日期**：2026-12-27  
> **状态**：已完成（Waves 128–132 全量交付、17/17 仓库硬门禁 + 3 原生 Rust Crate 零告警/零 `#[allow]`/193 测试 + Overlay/Website 双生产构建 + Node.js 可见有头 Chromium 10 图双语双主题人工逐图复核全部通过；并行同行脏文件延后项如实记录）  
> **审计基线**：不可变提交 `2c2784d17`（Round 23 Waves 123–127 全量同步至 `origin/main` 后；实时执行围栏已同步避开 `1b230a650` 及并发工作区新增全部同行脏文件）  
> **执行模式**：主协调器独立实码抽检、架构裁决与沙箱外真实运行/可见有头 Chromium 视觉验收 + 四路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`-s read-only`，零写入、零委托）覆盖近期 9 份后端提交 + 解锁项 + 8 项非数据定义语言（DDL，Data Definition Language）零环拆解（Slice `CK`）、近期 8 份 Overlay/官网提交 + 解锁项 + 8(+1) 项 Overlay `0/0/0` 零环拆解（Slice `CL`）、全仓 10 包 1,900 份测试树诊断回归清零 + Rule III/IV 守卫 + Knip Wave 5 饱和普查（Slice `CM`）、以及 CI/发布/固定点 + 6 共享包 + 3 原生 Rust Crate 与 21 份现行架构文档漂移（Slice `CN`）。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> 继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化

### 2. 基线量化事实、线上 CI 实证与主协调器抽检
- **实时线上 GitHub Actions 状态（`52054078763` / `52054078782`）**：
  - `Website boundary: 86 declarations, 11 runtime exports, 0 changed`、`openapi.json`、双语 `api.mdx`（479 ops）、`dependency audit` 及三端 `canonical archive`（Ubuntu/macOS/Windows）均在线上全绿通过。
  - 唯一失败原因：`packages/sdk/js/src/*` 18 份已提交生成文件停留在 `2b19676d2`，同时存在 15/15 未按 Prettier 格式化与相对 `HEAD:packages/sdk/openapi.json` 的 301 条路径 / 470 vs 468 Schema 漂移（`CN-CI-01/02`）。因当前共享工作区存在并行同行未提交路由/SDK 修改，本轮严守零覆盖原则：先在 Wave 129 根治 `build.ts` 锁边界（`CN-CI-04`）、`build.yml` Shell 插值（`CN-CI-06`）、官网生成物 `--check`（`CN-CI-05`）与本地打包临时文件竞争（`CN-CI-08`），并在 Wave 132 核查 SDK 工作区状态决定是否可无冲突完成提交态固定点再生。
- **全仓基线（`2c2784d17`）**：
  - 后端非 DDL 干净第一大文件 `packages/opencorvus/src/snapshot/index.ts` 因近期同行提交重新涨至 **1,050 LOC**，其次为 `pty/host.ts`（903）、`session/inbox.ts`（867，实时脏）、`runtime/subagent-runtime.ts`（852）、`cli/cmd/session.ts`（848，实时脏）、`browser/runtime/index.ts`（845）、`project/instance.ts`（845）、`rsi/expert-squad-genome.ts`（844）。
  - Overlay 维持严格 **`0/0/0` 循环依赖**（945 实现模块 / 947 含声明），CSS token 门禁通过（15,053 token 引用）。
  - 近期 15 个同行测试提交重新引入 **24 处测试语义诊断**（16 后端 + 8 Overlay），但全仓非生成代码与测试仍保持 **`0` 显式 `any`** 与 **`0` 抑制注释**；同时检出 2 处 Rule III 弱/失效断言与 19 处 Rule IV 用户界面（UI，User Interface）呈现/布局断言。
  - Knip 6.57.0 经前四波清除后已达安全收敛平台：排除受保护边界、测试直接引用与命名空间成员后，剩余 **14 项**（10 文件）100% 纯净无外部引用导出（Class B 去导出，10 包 `994 → 980` / 9 工作区 `967 → 963`，0 新增诊断、0 二次暴露）。
  - 3 个原生 Rust Crate（71 份源码）保持 **0 `#[allow]`**。
- **主协调器逐行实码抽检**：逐字核验 `tool/file-mutations.ts:275-325`（`CK-02` P0 竞态递归删目录）、`scheduler/automation/failure.ts:140-177`（`CK-04` P1 错算一次性唤醒消息 ID）、`mission/process-recovery-facts.ts:105-168`（`CK-06` P1 `instr` 子串匹配）、`packages/plugin/src/artifact/read-facts.ts:58-105`（`CN-09` P1 漏校验资源字节数）、`SideChatPanel.session.tsx:565-625`（`CL-02` P1 共享 `deleting` 粘滞锁）及 `.github/workflows/build.yml:72-95`（`CN-CI-06` 直接 Bash 插值），6/6 逐行吻合。

### 3. 四路只读 Astra 审计汇总（Slices `CK`–`CN`）
| 切片 | 覆盖域 | P0 | P1 | P2 | 拆解 / 清理规模 | 实时零冲突可执行概况 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **CK** | 近期 9 后端提交 + 解锁 R23 项 + 前 8 非 DDL 后端拆解 | 2 | 9 | 8 | 8 项 `<= 603` LOC `0/0` 零环拆解 | **13 项干净后端修复 + 6/8 干净零环拆解**（含 `snapshot/index.ts` 1,050→565）；`CK-01/03/13/19`、`CK-S3/S5` 因同行实时脏文件明确延后；`CK-14/16` 避开 OpenAPI 协议面漂移仅落内部契约以保 `api:routes-check --treeish HEAD` 全绿 |
| **CL** | 近期 8 Overlay/官网提交 + 解锁 R23 项 + 前 8(+1) Overlay 拆解 | 0 | 9 | 10 | 9 项 `<= 572` LOC `0/0/0` 零环拆解 | **16 项干净 Overlay/官网修复 + 5 项干净 `0/0/0` 零环拆解**（`CL-S1/S3/S5/S7/B9`）；`CL-U1` 控制器/`CL-U5`/`CL-U6` 历史对比/`CL-H1`/`CL-S2/S4/S6/S8` 与新文案类条目明确延后 |
| **CM** | 10 包 1,900 测试树零诊断 + Rule III/IV + Knip Wave 5 | 0 | 0 | 24 诊断 + 21 规则项 | 24→0 测试诊断 + Rule III/IV 清理 + 14 项 Wave 5 去导出（10 文件） | **100% 干净零冲突**（36 文件，0 脏交集） |
| **CN** | CI/发布/固定点 + 6 共享包 + 3 原生 Rust + 21 现行架构文档 | 0 | 10 | 20 | 4 项 CI 加固 + 5 项干净共享包修复 + 5 项 Rust/跨进程根治 + 4 项文档校准 | 全部非通道脏适配器项 **100% 干净可执行**；`CN-01/02/04/05/06` 与 `CN-07`（Feishu/Teams）因同行实时脏 `adapters/*` 明确延后 |

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：严禁 fallback、旧协议兼容层、双读写与流程门；维持 `0` 显式 `any`、`0` 非生成抑制注释、`0` Rust `#[allow]` 与 0 Clippy 告警、`0/0` 后端运行环、`0/0/0` Overlay 环、`0` 包环、全流式大语言模型（LLM，Large Language Model）交互。
2. **受保护文件与并发隔离**：严禁修改 `bun.lock`、`Cargo.toml`、`Cargo.lock`、`packages/opencorvus/src/storage/migrations/*`（v1–v30）及任意实时同行脏文件；不向已提交 `HEAD` 引入未同步的 `openapi.json` 路由/Schema 漂移。
3. **测试与视觉验收铁律**：非 UI 修复附带聚焦正向契约测试，禁止负向测试与无效哈希检查（Rule III）；**严禁新增、修改或运行任何 UI 自动化测试**，静态清理 Rule IV 呈现/布局断言；所有 Overlay 与官网改动必须重建生产产物，并在隔离端口通过 **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题桌面截图并由主协调器逐张 `read_file` 人工复核。
4. **Git 共享工作区安全**：严格使用 `git commit --only` 精确路径提交，绝不使用 `git reset`/`clean`/`rebase`/`push --force`/`--no-verify`；终局通过全量硬门禁与 `.husky/pre-push` 后自动同步推送 `origin/main`。

---

## 零冲突分波次实施方案（Waves 128–132）

| 波次 | 并发组 | 覆盖项与根因修复 | 100% 干净独占文件围栏 |
| --- | --- | --- | --- |
| **Wave 128** | 并行组 1（∥ Wave 129） | **13 项干净后端根因修复（`CK-02` P0 非递归空目录回滚、`CK-04` P1 一次性自动化唤醒 ID 单源、`CK-05` P1 目录级 Mission 恢复、`CK-06` SQL 精确 `json_each` 成员匹配与开闭围栏、`CK-07` P1 命令入队顺序与 settled tail、`CK-08` P1 专家团卸载前校验依赖、`CK-09` P1 MCP 全路径运行时名碰撞 + `assertValidServerCapabilityInventory` 去导出、`CK-10` P1 回滚预览模式/大小写等价、`CK-11/12` P1/P2 持久化回滚日志与所有权校验、`CK-14` P2 全局记忆整理结算收敛（保持 OpenAPI 不漂移）、`CK-15` P2 Windows 插件清单大小写统一、`CK-17` P2 搜索 NUL 归一化一致、`CK-18` P2 邮箱分批结算查询）+ 6 项干净非 DDL 零环拆解（`CK-S1` `snapshot/index.ts` 1,050→<=580、`CK-S2` `pty/host.ts`、`CK-S4` `subagent-runtime.ts`、`CK-S6` `browser/runtime/index.ts`、`CK-S7` `project/instance.ts`、`CK-S8` `expert-squad-genome.ts`，0/0 环）** | 仅触及上述干净后端源码、7 份新拆分子模块与配套正向后端契约测试（与 Wave 129 及全部同行脏文件 100% 无交集） |
| **Wave 129** | 并行组 1（∥ Wave 128） | **CI/发布加固（`CN-CI-04` `sdk/js/script/build.ts` 锁内读输入、`CN-CI-05` 官网生成脚本 `--check` 与幂等写入、`CN-CI-06` `build.yml` `env:` 绑定版本入参、`CN-CI-08` `build-landing-dist.ts` 独占临时文件）+ 5 项干净共享包根因修复（`CN-03` `adapter-lifecycle.ts` 批失败不丢后续消息、`CN-07` `googlechat.ts` 嵌套文本校验、`CN-08` `registry.ts` 构造成功后再占位端口、`CN-09` `plugin/read-facts.ts` 内联文本校验权威字节数、`CN-10` `stream-event.ts` 拒绝非有限 `retry`）+ 5 项原生 Rust/跨进程根治（`CN-R01` `runtime-paths.ts` Windows 根校验、`CN-R02` Tauri Unix `Sidecar::settle` 进程组安全收尾、`CN-R03` `process-node.ts` & `process-supervisor` Windows 逐字参数契约、`CN-R05` `file/indexing.ts` 监听 `.gitignore`/`.ignore`/`.rgignore` 变更失效缓存、`CN-R07` Rust/TS 深链 `archiveBytes` 十进制与 URL 长度一致；严格 0 Clippy / 0 `#[allow]`）+ 4 项架构/发布文档校准（`CN-D01..D04`：`02-data.md`、`03-control.md`、`RELEASE.md`）** | 仅触及 CI/脚本/共享包/Rust/`file/indexing.ts`/`handoff` 契约/3 份文档及对应正向测试（与 Wave 128 及全部同行脏文件 100% 无交集） |
| **Wave 130** | 并行组 2（∥ Wave 131） | **16 项干净 Overlay 与官网根因修复（`CL-U1` 表单空白提示与归一化、`CL-U2` `workspace-search-model.tsx` 保留有效空格、`CL-U3` `services/rewind.ts` 选择轮次守卫与显式目录、`CL-U4` `ChatComposer.submission.ts` & `composer-draft.ts` 附件事务消费与所有权、`CL-U6` `FileChangesView.tsx` 去重、`CL-01` 全局偏好草稿保护、`CL-02` SideChat 轮次化删除锁、`CL-03` 任务耗时当前轮次边界、`CL-04` 渠道结构化字段错误归因、`CL-05/08` 产物空间忙态一致与本地化摘要、`CL-06` 回收过期权威 Provider 观察缓存、`CL-07` 重复 ZIP 目录计数、`CL-09` `artifact-space.css` `--ui-gap-3xs`、`CL-10..14` 官网文档社交无障碍与对比度、Registry `Accept-Language` q 权重、跨标签 `storageArea` 过滤、禁存储语言切换与浏览计数统一空态）+ 5 项干净 Overlay `0/0/0` 零环拆解（`CL-S1/S3/S5/S7/B9`，最大 `<= 565` LOC）** | 仅触及上述干净 Overlay/Website 源码与 5 份新拆分子模块（启动前再按实时 `git status` 复核，与 Wave 131 100% 无交集） |
| **Wave 131** | 并行组 2（∥ Wave 130） | **全仓 10 包测试树 24→0 语义诊断清零（`CM-T01..T24`）+ Rule III 2 处弱/失效断言修复（`CM-R3-01/02`）+ Rule IV 18 处呈现/布局/标记断言静态清理（`CM-R4-01..17/19`，保留功能性数据契约）+ Knip Wave 5 其余 9 文件 13 项 AST 验证去导出（与 Wave 128 的 `mcp/inventory.ts` 合计 14/14 项，0 新增诊断、0 二次暴露）** | 仅触及 9 份独立源文件的去导出与 25 份测试文件（与 Wave 130 100% 无交集） |
| **Wave 132** | 终局收敛 | 全套 14+ 仓库硬门禁 + 3 个原生 Rust Crate `cargo clippy --locked --offline --all-targets -- -D warnings` 0 告警/0 `#[allow]` + 全量 `cargo test` + Overlay/Website 双生产构建 + Node.js 可见有头 Chromium（`headless: false`）双语双主题逐图人工视觉复核 + 本台账与双索引回填 + 自动推送 `origin/main` | 全量门禁、视觉复核、本台账与双索引回填与远端同步 |

---

## 交付与验收台账（Waves 128–132）

| 波次 | 提交 SHA | 覆盖项 | 沙箱外真实运行验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Plan** | `382d0ea2e` | Round 24 四路只读 Astra 审计（CK/CL/CM/CN）与 Waves 128–132 零冲突方案 | 线上 `52054078763` / `52054078782` 根因实证 + 6 处逐行实码抽检 | 已完成 |
| **Wave 128** | `b6a3e86d2` | 44 文件（36 改 + 8 新）：13 项后端根因修复（`CK-02` P0 非递归空目录回滚、`CK-04..12` 8 项 P1、`CK-14/15/17/18` 4 项 P2 + `mcp/inventory.ts` 去导出）+ 6 项非 DDL `0/0` 零环拆解（`snapshot/index.ts` `1,050 → 369` + `revert.ts` 349 + `revert-journal.ts` 284、`pty/host.ts` 378 + `node-bridge.ts` 528、`subagent-runtime.ts` 437 + `managed-subagents.ts` 430、`browser/runtime/index.ts` 545 + `chrome-discovery.ts` 334、`project/instance.ts` 587 + `instance-convergence.ts` 288、`expert-squad-genome.ts` 596 + `expert-squad-resources.ts` 254，100% 导出保留） | `round24-ck-coherence.test.ts` 13/13（31 断言）+ 115 项既有回归测试通过、`module-topology` 2,080 模块 `0/0`、`control-lease-owners` 21/23 通过、围栏内 `typecheck` 0 错 | 已完成 |
| **Wave 129** | `6d3ebb363` | 34 文件（28 改 + 6 新）：4 项 CI/发布加固（`CN-CI-04/05/06/08` + 更新 `github-actions-workflow-contract.test.ts`）+ 5 项共享包修复（`CN-03/07/08/09/10`）+ 5 项 Rust/跨进程根治（`CN-R01/02/03/05/07`）+ 4 项架构/发布文档校准（`CN-D01..04`） | 46/46 跨包与工作流契约测试（411 断言）、`src-tauri` 双特征组 0 Clippy / 164 测试、`process-supervisor` 0 Clippy / 24 测试、0 `#[allow]`、5 包 `typecheck` 0 错、`architecture-index` 21 篇 / 100 链接、`generate-platform-facts --check` 通过 | 已完成 |
| **Wave 130** | `62f4a6b08` | 28 文件（18 Overlay + 10 Website）：11 项干净 Overlay/官网根因修复（`CL-U6` 去重、`CL-02/03/04` 3 项 P1、`CL-05..14` 7 项 P2）+ 3 项严格 `0/0/0` Overlay 零环拆解（`SideChatPanel.session.tsx` `714 → 531` + `SideChatPanel.transcript.tsx` 223、`ChannelsPanel.controller.tsx` `730 → 545` + `ChannelsPanel.reads.tsx` 170、`conversation-session.ts` `706 → 562` + `conversation-session.selection.ts` 141，全部导出 100% 匹配） | Overlay 951 模块 `0/0/0` 环、`overlay typecheck` 0 错、`check:css-tokens` 15,109 引用 PASS、`astro check` 164 文件 `0/0/0`、7/7 新增纯逻辑单测（21 断言）通过 | 已完成 |
| **Wave 131** | `cd6e72045` | 34 文件（31 改 + 3 删，净减 536 行）：24→0 目标测试语义诊断清零（`CM-T01..24`）+ 2 项 Rule III 修复（`CM-R3-01/02`）+ 18 项 Rule IV 界面断言静态清理（含删除 3 份纯布局/几何测试文件、零运行 UI 自动化测试）+ Knip Wave 5 其余 9 文件 13 项去导出（与 Wave 128 合计 14/14 项）+ 隔离 `AK-03` 跨测试污染 | 63/63 非 UI 后端/插件/官网测试（311 断言）通过、`check:dead-code` PASS、`overlay typecheck` 0 错 | 已完成 |
| **Wave 132** | *(本交付提交)* | 17/17 仓库硬门禁 + 3 原生 Rust Crate 严检（0 告警 / 0 `#[allow]` / 193 测试）+ Overlay/Website 双生产构建 + Node.js 可见有头 Chromium 10 图人工逐图视觉复核 + 本台账与双索引回填 + 推送 `origin/main` | 详见下方终局验收明细 | 已完成 |

---

## 终局验收明细（Wave 132）

### 1. 仓库 17/17 硬门禁与原生 Rust 三仓全量验证
- **全仓硬门禁（17/17 全部 `EXIT 0`）**：
  - `module-topology`（HEAD `cd6e72045f99`：2,080 模块 `0/0` 静态/动态运行环，Overlay 951 模块 `0/0/0` 环）
  - `package-topology`（10 包 `0` 环）、`check:dead-code`（Knip 6.57.0 PASS，0 未使用文件/依赖）、`database-migrations`（OCV2 v31 31 步重放）、`control-lease-owners`（21 属主 / 23 站点）、`architecture-index`（21 篇文档 / 100 本地链接）
  - `check:sdk-imports`、`check:ai-runtime`、`check:expert-squad-types`、`check:release-mutation-topology`（5 权威）、`sync-version --check`（0.3.12）、`api:routes-check --treeish HEAD`（70 文件 / 14 流）、`docs:check --treeish HEAD`（479 ops / 29 组）、`check:css-tokens`（15,109 引用）、`generate-platform-facts --check`、`generate-expert-squad-distribution --check`（122 专家团 / 125 文件）、`packages/web astro check`（164 文件 `0 errors / 0 warnings / 0 hints`）。
- **3 个原生 Rust Crate 全绿（4 组 Clippy `0` 告警 / 全仓 `0` `#[allow]` / `193/193` 测试通过）**：
  - `src-tauri`（default 与 `--features tauri/custom-protocol`）：0 Clippy 告警，`164/164` 测试通过；
  - `process-supervisor`：0 Clippy 告警，`24/24` 测试通过；
  - `project-index`：0 Clippy 告警，`5/5` 测试通过；
  - 全仓 Rust 源码 `#[allow(...)]` 扫描命中 **`0`**。
- **双生产构建**：
  - `packages/overlay` `build:vite` 干净通过；
  - `packages/web` `astro build` 干净通过（生成 `398` 份静态 HTML、Pagefind 搜索索引、Sitemap 及服务端入口）。

### 2. Node.js 可见有头 Chromium（`headless: false`，`1440×900`）人工视觉复核（10/10 逐图 `read_file`）
全程在隔离 `OPENCORVUS_HOME` 与随机空闲端口执行，Overlay 实测 **`0` `pageerror`、`0` `console.error`、`0` HTTP ≥ 400**；Website 实测 **`0` `pageerror`**（本地无数据库环境 `/api/views` 500 恰用于实机验收 `CL-14` 不可用态）：

| 序号 | 截图文件 | 语言 / 主题 | 对应改动与人工视觉结论 |
| --- | --- | --- | --- |
| 01 | `01-overlay-active-dark-en.png` | EN / Dark | `CL-B9` `conversation-session.selection.ts` 激活会话完整加载，正文、`$0.0124` 统计栏、输入框与底部通知卡片排版无瑕 |
| 02 | `02-overlay-space-dark-en.png` | EN / Dark | `CL-05`/`CL-08`/`CL-09`（`--ui-gap-3xs`）产物空间暗色英文视图，两张交付卡片（Chart + Presentation）排版清晰 |
| 03 | `03-overlay-channels-dark-en.png` | EN / Dark | `CL-S3` `ChannelsPanel.reads.tsx` + `CL-04` 英文暗色通道设置页，项目头、Public Base URL 与全部可用通道列表渲染完整 |
| 04 | `04-overlay-space-light-zh.png` | ZH / Light | 中文浅色产物空间（`全部交付 2`、`演示文稿 1`、`图表与看板 1`），对比度与本地化完整 |
| 05 | `05-overlay-channels-light-zh.png` | ZH / Light | 中文浅色通道设置空项目引导态（`打开项目后配置通道` + `选择工作区文件夹`）清晰无溢出 |
| 06 | `06-web-docs-light-en.png` | EN / Light | 实机验证 `CL-10`：文档顶栏社交链接已切换为高对比度 `rgb(32, 29, 29)`（5.92:1+）GitHub 与讨论气泡图标，含无障碍名称 `GitHub` / `Join the discussion` |
| 07 | `07-web-docs-dark-zh.png` | ZH / Dark | 实机验证 `CL-10` 中文暗色：高对比度 `rgb(242, 237, 237)`（9.06:1+）图标与中文无障碍名称 `加入讨论` |
| 08 | `08-web-home-light-en.png` | EN / Light | 实机验证 `CL-12`（`sessionStorage` 跨区事件被忽略，`before=light -> afterSession=light`）与官网英文浅色首页 |
| 09 | `09-web-home-dark-zh.png` | ZH / Dark | 官网中文暗色首页与中英切换器排版清晰 |
| 10 | `10-web-footer-unavailable-light-zh.png` | ZH / Light | 实机验证 `CL-14`（页脚呈现统一中文态 `访问统计暂不可用`，无空白总计行）及 `CL-13`（禁用 `localStorage` 下由 `/zh-cn/` 切换 `EN` 后稳定停留在 `/` 无回弹） |

### 3. 并行同行脏文件延后项与外部边界声明（如实记录，零覆盖）
- **后端延后项**：`CK-01`（`scheduler/recurrence.ts`）、`CK-03`（`engine/task-root-ingress-delivery.ts`）、`CK-06` 写侧（`session/inbox.ts`，SQL 精确匹配与开闭围栏已在 `process-recovery-facts.ts` 落地）、`CK-13`（`session/inbox.ts`）、`CK-16`（`server/openapi.ts` 避开工作区未提交路由 OpenAPI 漂移）、`CK-19`（`provider/removal.ts`）、`CK-S3`（`session/inbox.ts`）、`CK-S5`（`cli/cmd/session.ts`）。
- **Overlay 延后项**：`CL-U1`（`McpServers.tsx`/`mcp-add-draft.ts`/`mcp-controller.ts`）、`CL-U2`（`workspace-search-model.tsx`）、`CL-U3`（`services/rewind.ts`）、`CL-U4`（`ChatComposer.submission.ts`）、`CL-U5`/`CL-S8`（`QuickOpenDialog.tsx`）、`CL-U6` 历史对比、`CL-01`/`CL-S5`（`GlobalPreferencesSection.tsx`）、`CL-H1`（`WorkspaceTablePreview.tsx`）、`CL-S2`（`OverlayRoot.tsx`）、`CL-S4`（`mcp-controller.ts`）、`CL-S6`（`catalog-reads.ts`）以及涉及 `i18n/*.json` 新文案的条目。
- **共享包 / CI 延后项**：`CN-CI-01/02/03`（`packages/sdk/js/src/*` 18 份提交态生成文件因并行工作区同行修改未覆写，需在 SDK 与路由工作区收敛后由单一 `script/generate.ts` 统一再生以使线上 `CI / verify` 与 `deploy opencorvus.com` 固定点转绿）、`CN-01/02/04/05/06` 与 `CN-07`（Feishu/Teams，触及同行脏 `channel-runtime/src/adapters/*`）、`CN-R04`（`file/paths.ts`）、`CN-R06`（sidecar 端口预留绑定），以及 `Wave 131` 围栏外同行新增测试的 24 处诊断。

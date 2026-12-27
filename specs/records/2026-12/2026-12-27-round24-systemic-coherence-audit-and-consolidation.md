# OpenCorvus 第二十四轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 128–132）

> **日期**：2026-12-27  
> **状态**：实施中（已完成四路独立只读 Astra 深度审计、线上 `CI / verify` `52054078763` 与 `deploy opencorvus.com` `52054078782` 失败根因实证、主协调器 6 处逐行实码抽检核验与实时 100% 零冲突围栏切分，进入 Waves 128–132 分波次实施与验收）  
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
| **Plan** | *(待回填)* | Round 24 四路只读 Astra 审计（CK/CL/CM/CN）与 Waves 128–132 零冲突方案 | 线上 `52054078763` / `52054078782` 根因实证 + 6 处逐行实码抽检 | 进行中 |
| **Wave 128** | *(待回填)* | 13 项后端修复（含 1 P0 + 8 P1）+ 6/8 干净非 DDL 零环拆解（含 `snapshot/index.ts` 1,050→<=580） | 待验收 | 待执行 |
| **Wave 129** | *(待回填)* | 4 项 CI/发布加固 + 5 项共享包修复 + 5 项 Rust/跨进程根治 + 4 项架构/发布文档校准 | 待验收 | 待执行 |
| **Wave 130** | *(待回填)* | 16 项干净 Overlay/官网修复 + 5 项 Overlay `0/0/0` 零环拆解 | 待验收 | 待执行 |
| **Wave 131** | *(待回填)* | 24→0 测试诊断清零 + Rule III/IV 清理 + Knip Wave 5 13 项去导出 | 待验收 | 待执行 |
| **Wave 132** | *(待回填)* | 全量硬门禁 + 3 Crate Clippy/Test + 双构建 + 可见 Chromium 人工复核 + 台账/双索引 + 推送 | 待验收 | 待执行 |

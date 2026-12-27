# OpenCorvus 第二十三轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 123–127）

> **日期**：2026-12-27  
> **状态**：实施中（已完成四路独立只读 Astra 深度审计、最新线上 CI 固定点漂移根因实证、主协调器 6 处逐行实码抽检核验与 100% 零冲突围栏切分，进入分波次实施与验收）  
> **审计基线**：不可变提交 `a2b32f54f`（Round 22 Waves 118–122 与同行 Round 10 Slices AG–AJ 合入后；实时围栏严格避开所有并发脏文件）  
> **执行模式**：主协调器独立实码核验、架构裁决与沙箱外真实运行/可见有头 Chromium 视觉验收 + 四路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`-s read-only`，零写入、零委托）覆盖近期 Slices AC–AJ 后端一致性与前 8 非 DDL 零环拆解（Slice `CG`）、已解锁 Round 22 Overlay 项复核 + `0/0/0` 类型环清零 + 近期前后端/官网一致性与 9 项零环拆解（Slice `CH`）、全仓 10 包测试树 94→0 诊断清零 + Rule III/IV 守卫 + Knip Wave 4 跌破千项普查（Slice `CI`）、以及 CI/发布/生成固定点 + 共享契约包 + 3 原生 Rust Crate 与 21 份现行架构文档漂移（Slice `CJ`）。

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> 继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化

### 2. 基线量化事实、线上 CI 实证与已读资料
- **实时线上 GitHub Actions 状态（`52038907493` / `52040043213`）**：
  - Wave 118 修复的 9/9 SDK 源码自举与 Wave 122 同步的 `website-boundary` 均已在线上通过（`ARCHIVES: success` 跨 Ubuntu/Windows/macOS 全绿，且 `generate-website-boundary.ts --check` 为 `0 changed`）。
  - 剩余线上失败位于 `Verify generated repository fixed point`：提交 `2b19676d2` 落盘的 15 份 `packages/sdk/js/src/gen/*` 保留了未按根 Prettier 规则格式化的分号样式，且 Round 10 路由变更使 `packages/sdk/openapi.json` 发生漂移；主协调器进一步实码查明 [packages/sdk/js/script/build.ts](file:///d:/myhexin-local/opencorvus/packages/sdk/js/script/build.ts#L545-L561) 在格式化 `transactionSrc` 后又用未格式化的原始字符串覆写了 `stagingRoot/{defaults,route-policy,authoring-files,platform-artifact-tool-ids}.ts`，且 `.husky/pre-push` 缺少提交态 `sync-version --check` 与 `website-boundary` 门禁（`CJ-CI-01/02`）。
- **全仓规模与债务基线（`a2b32f54f`）**：
  - 后端非数据定义语言（DDL，Data Definition Language）源码前 8 干净大文件为 `cli/cmd/mcp.ts`（972）、`interactive-artifact/schema.ts`（901）、`project/vcs.ts`（893）、`session/deletion-cleanup.ts`（868）、`storage/db.ts`（868）、`bus/index.ts`（866）、`tool/capability-runtime-catalog.ts`（863）、`mcp/oauth-callback.ts`（854），Slice `CG` 已验证全部 8 项拆至 `<= 611` LOC 且 `0/0/0` 零环。
  - Overlay 当前存在 2 处同行引入的类型环（`services/meta.ts ↔ utils/git-review.ts`、`services/interaction-reply.ts ↔ store/permission-draft.ts`），Slice `CH` 已验证两项最小单源修复即可将全包恢复至严格 **`0/0/0`**，并验证 9 项 `<= 587` LOC `0/0/0` 零环拆解。
  - 全仓 10 包 1,883 份测试文件保持 **`0` 显式 `any`** 与 **`0` 抑制注释**，剩余 **94 处测试语义诊断**（28 后端 + 6 Overlay + 3 Plugin + 57 SDK）及 1 处 Rule III 失效断言、10 份 Rule IV 界面呈现断言，Slice `CI` 已在内存中证实全部可清零至 **0**。
  - Knip 6.57.0 经 Round 22 Waves 120–122 清除 134 项后从 `1,180` 降至 **`1,071`**；Slice `CI` 进一步锁定 **126 项（+1 条件项 = 127）干净 Wave 4 死导出**（34 文件，11 个 TypeScript 程序 0 新增诊断），可将全仓 Knip 压至 **`944`**（历史首次跌破 1,000）且零二次暴露。
  - 3 个原生 Rust Crate（71 份源码）保持 **0 `#[allow]`** 与 **0 Clippy 告警**；Slice `CJ` 检出跨进程数据库维护锁分裂（`CJ-R01`）与环境路径裁剪漂移（`CJ-R02`）。
- **主协调器逐行实码抽检复核**：逐字核验 `util/replace-exact.ts:1-75`、`pty/host.ts:72-105`、`server/routes/rsi.ts:650-685`、`overlay/src/components/ChatComposer.catalog.ts:205-260`、`overlay/src/utils/git-review.ts:1-30` 及 `src-tauri/src/paths.rs:90-148`，6/6 逐行吻合。

### 3. 四路只读 Astra 审计汇总（Slices `CG`–`CJ`）
| 切片 | 覆盖域 | P0 | P1 | P2/P3 | 拆解 / 清理规模 | 核心发现 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| **CG** | 近期 Slices AC–AJ 后端 + 前 8 非 DDL 后端拆解 | 0 | 8 | 13 | 8/8 干净 `<= 611` LOC `0/0/0` 零环拆解 | Task stop 未证实远端激活结清即封终态、RSI 取消冲突返回 HTTP 202、Windows ConPTY 启动无限等待与脱管清理属主、精确编辑漏判重叠匹配、专家团导出混拼双修订与 ZIP 规范化漂移、多网关 RSI 版本未广播、中止 `AgentRunError` 产物错标、Task 会话未来游标、CLI limit 200 vs 路由 100、ACP NUL 路径/负游标、CDP 空端点/片段与 ActivePort 空行、Excel 不规则数组常量、非规范 Base64 填充 |
| **CH** | 已解锁 Round 22 Overlay + `0/0/0` 环清零 + 近期前端/官网 + 9 项拆解 | 0 | 3 | 8 | 2 处类型环清零（恢复 `0/0/0`）+ 9 项 `<= 587` LOC 零环拆解 | 恢复 Overlay `0/0/0` 环；修复浏览器脏地址覆写、Mission Board Windows 路径规范化、斜杠目录跨项目泄漏、MCP 全局事件流失效订阅、Diff 粘性工具栏 `--ui-z-sticky` 层级、中文内置斜杠搜索、浏览器快捷链接同源等价、官网跨标签非法主题标准化 |
| **CI** | 10 包测试树零诊断 + Rule III/IV 守卫 + Wave 4 Knip 普查 | 0 | 3 | 3 | 94→0 测试语义诊断；1 项 Rule III + 10 文件 Rule IV 清理；126(+1) 项 Wave 4 死导出（Knip `1,071 → 944`） | 首次实现全仓 10 包 1,883 份测试文件 0 语义诊断，并将全仓 Knip 首次压破 1,000 |
| **CJ** | CI/发布/固定点 + 6 共享包 + 3 原生 Rust + 21 份现行架构文档 | 0 | 3 | 13 + 3 文档 | 7 项 CI/发布加固 + 5 项共享契约修复 + 2 项 Rust 根治（保持 0 Clippy / 0 `#[allow]`）+ 3 份文档校准 | 补齐 `.husky/pre-push` 版本与边界门禁、`build.ts` Prettier 写回与 `generated-artifacts.ts` 清单、`sync-version.ts` 全量预检、`generate-public-market/distribution` 真实 `--check` 与原子发布；WhatsApp 两段校验、`listener-owner` 代次复核、`durable-publication` 重放 fsync、`workspace-tree` 复用便携清单、`source-validation` glob 校验；Tauri/后端统一数据库维护锁与路径裁剪 |

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：严禁 fallback、双读写、旧协议兼容层与 host 流程门；全仓维持 `0` 显式 `any`、`0` 非生成抑制注释、`0` Rust `#[allow]` 与 0 Clippy 告警、`0/0` 后端运行环、`0/0/0` Overlay 环、`0` 包环、全流式大语言模型（LLM，Large Language Model）调用。
2. **受保护文件与并发隔离**：严禁修改 `bun.lock`、`Cargo.toml`、`Cargo.lock`、`packages/opencorvus/src/storage/migrations/*`（v1–v30）及任意实时同行脏文件。
3. **测试与视觉验收铁律**：非用户界面（UI，User Interface）改动附带聚焦正向契约测试，禁止负向测试与无效哈希检查（Rule III）；**严禁新增、修改或运行任何 UI 自动化测试**，清理所有触及路径中的 Rule IV 呈现断言；所有 Overlay 与官网改动必须重建生产产物，并在隔离端口通过 **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题桌面截图并由主协调器逐张 `read_file` 人工复核。
4. **Git 共享工作区安全**：所有提交严格使用 `git commit --only` 精确路径隔离，绝不使用 `git reset`/`clean`/`rebase`/`push --force`/`--no-verify`；终局验证全量固定点与硬门禁后自动推送 `origin/main` 并验证线上 CI 转绿。

---

## 零冲突分波次实施方案（Waves 123–127）

| 波次 | 并发组 | 覆盖项与根因修复 | 100% 干净独占文件围栏 |
| --- | --- | --- | --- |
| **Wave 123** | 并行组 1（∥ Wave 124） | **14 项干净后端 P1/P2 修复（`CG-02/03/04/05/06/07/10/11/15/16/17/18/19/20/21`）+ 8/8 后端非 DDL 零环拆解（`CG-S1..S8` `<= 611` LOC，消除全部 `> 850` LOC 干净文件）+ 28 处后端测试语义诊断清零（`CI-T2` + `integrity/team-agent.ts` `materializeExact` 重载 + Rule III `windows_registry_env` 修复）+ `cli/cmd/mcp.ts` 与 `task-api/cancellation.ts` 3 项 Wave 4 去导出** | 45 份 100% 干净后端与测试文件 + 8 份新拆分子模块 + NEW `packages/opencorvus/test/round23-cg-coherence.test.ts`（`W123_DIRTY = []`） |
| **Wave 124** | 并行组 1（∥ Wave 123） | **CI/发布/生成固定点加固（`CJ-CI-01..07` + `sdk/js/script/build.ts` Prettier 写回根治）+ 5 项干净共享契约修复（`CJ-02..06`）+ Plugin 3 处与 SDK 57 处测试诊断清零（`CI-T4`，迁移集成测试至 `packages/opencorvus/test/sdk/`）+ 2 项原生 Rust 安全/生命周期修复与 `contracts.rs:226` 清理（`CJ-R01/R02`、`CI-T5`，严格 0 Clippy / 0 `#[allow]`）+ 3 份文档校准（`CJ-D01..D03`）** | 22 份 CI/共享/Rust/文档文件 + 19 份 SDK 测试文件 + NEW 回归测试（`W124_DIRTY = []`, `SDK_TESTS_DIRTY = []`） |
| **Wave 125** | 并行组 2（∥ Wave 126） | **Overlay `0/0/0` 类型环清零（`CH-CYC-01/02`）+ 干净解锁 Overlay 与官网修复（`CH-U2/U3/U5`、`CH-03/04/08/09/10/11`）+ 干净 Overlay `<= 587` LOC `0/0/0` 零环拆解（`CH-S1A/S2/S3A/S4..S9` 实时零冲突集）+ 6 处 Overlay 测试诊断与 5 处 `StorageEvent` 诊断清零（`CI-T3`）+ 9 文件 Rule IV 呈现断言清理（`CI-T5`）** | 启动前按实时 `git status` 复核后的 100% 干净 Overlay/Web 围栏 |
| **Wave 126** | 并行组 2（∥ Wave 125） | **全仓第四波 AST 死导出清理（`CI-3` 实时零冲突子集，叠加 Wave 123/125 共推进 Knip `1,071 → ~944`，首次跌破 1,000，0 新增诊断、0 二次暴露）** | 启动前按实时 `git status` 与 Wave 125 围栏过滤后的 100% 干净清单 |
| **Wave 127** | 终局收敛 | 全量固定点再生成与验证（`bun ./script/generate.ts` + `script/generated-artifacts.ts --check-clean-worktree` 彻底修复线上 `CI / verify` 与 `deploy opencorvus.com`）、全套 14 项硬门禁、3 个原生 Rust Crate `cargo clippy --all-targets -- -D warnings` 0 告警/0 `#[allow]` + 全量 `cargo test`、Overlay & Website 生产构建、Node.js 可见有头 Chromium（`headless: false`）双语双主题人工逐图视觉复核、本台账与双索引回填、推送 `origin/main` 并核验线上 CI 转绿 | 固定点同步、索引更新、本台账回填与推送 |

---

## 交付与验收台账（Waves 123–127）

| 波次 | 提交 SHA | 覆盖项 | 沙箱外真实运行验证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Plan** | *(待回填)* | Round 23 四路只读 Astra 审计（CG/CH/CI/CJ）与 Waves 123–127 零冲突方案 | 线上 `52040043213` / `52038907493` 复现 + 6 处实码逐行核验 | 进行中 |
| **Wave 123** | *(待回填)* | 15 项后端修复、8/8 非 DDL 零环拆解、28 处后端测试诊断清零 + Rule III 修复 | 待验收 | 待执行 |
| **Wave 124** | *(待回填)* | `CJ-CI-01..07` + `build.ts` 根治、`CJ-02..06`、`CI-T4`（60 测试诊断）、`CJ-R01/R02`、`CJ-D01..03` | 待验收 | 待执行 |
| **Wave 125** | *(待回填)* | `CH-CYC-01/02` 恢复 `0/0/0`、干净 Overlay/Web 修复与零环拆解、`CI-T3` + `CI-T5` | 待验收 | 待执行 |
| **Wave 126** | *(待回填)* | `CI-3` 第四波 AST 死导出清理（Knip 首次跌破 1,000） | 待验收 | 待执行 |
| **Wave 127** | *(待回填)* | 固定点同步 + 全量硬门禁 + 3 Crate Clippy/Test + 可见 Chromium 人工复核 + 推送与 CI 核验 | 待验收 | 待执行 |

# OpenCorvus 第十九轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 102–106）

> **日期**：2026-12-27  
> **状态**：实施中（已完成四路只读 Astra 深度架构审计与主协调器源码核验裁决，进入零冲突分波次实施与验收）  
> **审计基线**：`7d7f81612` → `6854844fe`（Round 18 Waves 97A–101 `ab11d0083` 与 Slices O–P `6854844fe` 已合入主线；当前共享工作区存在并行 Round 6 任务持有 101 项未提交变更，本方案实施围栏与全部 101 项严格零重叠）  
> **执行模式**：主协调器独立源码核验、横向共性审计与架构裁决 + 四路独立只读 **Astra**（OpenAI Codex CLI `0.177.0`，`gpt-6.3-astra`，`model_reasoning_effort = "xhigh"`，`-s read-only --ephemeral`，零写入、零委托）全仓覆盖审计（Slices `BQ`–`BT`）

---

## Recall（用户原始要求、验收指标、硬约束、已读资料与全仓搜索基线）

### 1. 用户原始要求
> 项目的代码经历了ai的无人值守开发，各干各的，没有体系性，新旧代码，新旧逻辑也是各玩各的。我需要你指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化，使得这个项目成为一个完整的高质量项目。

### 2. 基线量化事实与已读资料
- **仓库规模普查（`7d7f81612`）**：
  - `packages/opencorvus`：`2,272` 源码文件（`540,831` LOC）+ `1,359` 测试文件（`414,525` LOC）
  - `packages/overlay`：`1,102` 源码文件（`261,058` LOC）+ `335` 测试文件（`48,298` LOC）
  - 其余包（`channel-runtime`、`channel-config`、`sdk/js`、`transport-protocol`、`plugin`、`util`、`script`、`web`、`expert-squads`、根 `script/`）：全仓活性 TS/TSX 文件保持 `0` 显式 `any`、`0` TypeScript 抑制注释。
- **基线只读门禁实证（全部 PASS）**：
  - `check:sdk-imports`、`check:ai-runtime`（AI SDK v7 / Provider v4）、`check:database-migrations`（OCV2 v30，30 步重放 + 117 项 Drizzle 映射）、`check:package-topology`（10 包 0 循环）、`check:architecture-index`（21 文档 87 链接）、`check:control-lease-owners`（21 属主 23 申请点）、`check:module-topology`（2,027 模块、12,168 边、0/0/0 循环）、`api:routes-check`（70 文件、14 流）、`docs:check`（478 ops、29 组）。
- **已读架构权威与历史记录**：`AGENTS.md`、`CODEBASE_STRUCTURE.md`、`package.json`、`specs/README.md`、`specs/current/architecture/{README,02-data,03-control,04-extensions,05-config,06-provider,17-code-work-agent-platform}.md`、`specs/records/2026-12/2026-12-26-{round17,round18}-systemic-coherence-audit-and-consolidation.md`、`2026-12-26-round5-astra-real-machine-audit-and-optimization.md`、`2026-12-26-harness-slices-o-p-cli-goal-workbench-audit-and-optimization.md`。
- **主协调器逐行实码抽检复核（10/10 逐字确认）**：直接复核 `server/routes/session/lifecycle.ts:445-505`（`BQ-03`）、`server/routes/mission.ts:535-595`（`BQ-02`）、`config/core.ts:120-230`（`BR-02`）、`session/shell-exec.ts:335-380`（`BR-08`）、`tool/exa-mcp.ts:155-190`（`BR-14`）、`overlay/src/components/ZipPreview.tsx:1-100`（`BS-02`）、`overlay/src/services/theme.ts:200-257`（`BS-13`）、`sdk/js/src/client.ts:1-69`（`BT-05`）、`channel-runtime/src/adapters/signal.ts:105-225`（`BT-02`）。

### 3. 四路只读 Astra 深度审计汇总（Slices `BQ`–`BT`，共 80 项确认缺陷 + 17 项拆分提案）
| 切片 | 覆盖域 | P0 | P1 | P2 | P3 | 合计 | 核心系统性病灶 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **BQ** | 核心执行、生命周期、并发与近期波次 | 0 | 5 | 10 | 1 | **16** | 跨层丢失执行身份（`BQ-01`–`05`）、持久事实与公开投影背离（`BQ-07`–`10`）、近期波次只修内部未补调用方（`BQ-03`/`11`–`13`/`15`/`16`） |
| **BR** | 配置、Provider、扩展、安全/沙箱、存储与 CLI | 0 | 14 | 11 | 1 | **26** | 公开脱敏多源各自为政（`BR-01`–`04`）、授权与执行语法分叉（`BR-08`–`14`/`25`）、Skill/配置/RSI 计费/DDL 持久契约漂移（`BR-05`–`07`/`15`–`24`/`26`） |
| **BS** | Overlay 前端、状态库、CSS/i18n 与官网 | 0 | 5 | 10 | 2 | **17** | 局部/分页结果冒充权威（`BS-01`/`04`/`05`）、自触发与状态自毁（`BS-02`/`03`/`07`/`09`）、跨上下文陈旧投影与深色终端不可读对比度（`BS-06`/`08`/`10`–`17`） |
| **BT** | 跨包契约、SDK、渠道、Rust 原生、脚本/CI 与文档 | 0 | 5 | 12 | 4 | **21** | 跨语言/跨包声明与行为背离（`BT-02`/`05`/`07`–`12`）、持久所有权时机错位（`BT-01`/`06`/`13`）、生成/打包/CI 覆盖盲区与 Rule III 遗留（`BT-03`/`04`/`14`–`21`） |
| **合计** | 全仓无死角覆盖 | **0** | **29** | **43** | **8** | **80** | **统一收敛到单一事实来源、精确执行身份透传、统一脱敏/沙箱边界与跨包一致契约** |

### 4. 硬约束（`AGENTS.md`）
1. **单一事实来源、零降级、零影子状态**：禁止 fallback（后备路径）、旧协议兼容层、双读写、平行配置、host 端流程门或关键字路由器；全仓保持 `0` 显式 `any`、`0` TypeScript 抑制注释、模块循环 `0/0/0`、工作区包循环 `0`、Knip 死代码 `0`、全流式 Large Language Model（LLM，大语言模型）调用。
2. **数据库与受保护路径**：严禁改写已交付 OCV2（OpenCorvus SQLite v2）v1–v30 迁移；本轮零 schema 破坏性改动；不修改受保护清单与锁文件（`package.json`、`bun.lock`、`Cargo.toml`、`Cargo.lock`、`script/video/**`、`packages/inspect-benchmark/**`）。
3. **测试与视觉验收**：
   - 非用户界面（UI，User Interface）改动必须配聚焦**正向契约测试**；严禁新增、修改或保留负向测试与无效源码哈希门禁（Rule III）。
   - **严禁新增、修改或运行任何 UI 自动化测试**；Overlay UI 与官网改动必须重建生产产物，并在隔离端口启动源码服务 + **Node.js 可见有头 Chromium（`headless: false`）** 采集双语双主题截图，由主协调器使用 `read_file` 人工逐张视觉复核。
4. **共享工作区零冲突围栏**：严格避让并行 Round 6 任务当前持有的 101 个脏文件；每波次均以精确路径隔离提交，绝不使用 `git reset`/`clean`/`rebase`/`push --force`/`--no-verify`；提交后自动拉取合流并推送至 `origin/main`。

---

## 架构裁决与零冲突分波次方案（Waves 102–106）

### 并发脏文件隔离裁决
本轮先在 **100% 干净文件围栏** 内并行落地 Waves 102–105，一次性根治 **49 项已核验高价值缺陷（含 18 项 P1、26 项 P2、5 项 P3）+ 6 项高内聚零循环职责拆分**。
受并行 Round 6 任务 101 个脏文件阻塞的 31 项（如 `BQ-01`/`04`/`10`/`11`/`13`/`14`、`BR-01`/`09`/`11`/`12`/`16`–`19`/`24`、`BS-01`/`03`–`05`/`14`/`16`/`17`、`BT-01`/`07`–`10`/`14`/`18`）显式隔离登记；若在 Wave 106 收敛前并行任务已提交使目标围栏转净，可在追加清洁波次中继续收敛，否则如实留待下轮零冲突跟进，绝不越界覆盖他人工作。

| 波次 | 并行关系 | 治理范围（100% 干净文件围栏） | 独占文件边界 |
| --- | --- | --- | --- |
| **Wave 102** | 并行（∥ 103 ∥ 104 ∥ 105） | **后端核心执行、生命周期、调度与回退（`BQ`）**：`BQ-02`（Mission 归档删除竞态入事务）、`BQ-03`（`BM-02` 公开 `session.abort` 透传 `expectedInputMessageID` 与真实返回值）、`BQ-05` + `BQ-06`（独立冷恢复冻结未完前沿与代次属主 + 孤立 `question.asked` 恢复）、`BQ-07` + `BQ-08`（Automation 历史修订重放隔离 + 暂停态 `nextRun: null`）、`BQ-09`（Mission 接入跨进程活跃投影）、`BQ-12`（`O-04` 连续多步深度回退保留外部编辑保护）、`BQ-15`（Task/Mission/Control 统一非空输入校验）、`BQ-16`（Mission 转义 `LIKE` 搜索）+ 零循环拆分 `BQ-S3`（`protocol/task-live-replay.ts`）与 `BQ-S5`（`engine/dispatch-admission.ts`） | `packages/opencorvus/src/{server/routes/{session/lifecycle,mission},mission/{execution-closure,execution-closure-transactions,retention,projection,schema,session},engine/{host-recovery,model-task,dispatch-lineage,dispatch-admission},session/{interrupted-assistant-recovery,assistant-commits,lifecycle,inbox,rewind,session-queries},question/publication,scheduler/{automation/commands,automation/views,automation-projection-core},snapshot/{checkpoint,index},control/message-schema,protocol/{store,task-live-replay}}.ts` + `packages/opencorvus/test/round19-bq-lifecycle.test.ts` |
| **Wave 103** | 并行（∥ 102 ∥ 104 ∥ 105） | **后端安全、单源脱敏、沙箱、OAuth、Skill、配置与计费（`BR`）**：`BR-02`（全量 schema 感知配置脱敏覆盖 proxy/terminal/local_environment/mcp/authToken）、`BR-03`（`publicModel` 补齐根 headers/variants/api.url 并统一 `cli/cmd/models.ts`）、`BR-04`（干净半部：`cli/config-display.ts` + `mcp/{identity,connection-factory}.ts` 安全诊断）、`BR-05`（5 个插件 OAuth 回调严格按 state/occurrence 结算）、`BR-06` + `BR-07` + `BR-21`（Skill 物理安装边界、目录读取失败不清空跨项目挂载、统一严格 UTF-8 解析）、`BR-08` + `BR-10` + `BR-25`（抽离共享沙箱 Shell 启动供 `session/shell-exec.ts` 强制执行 + 参数感知 `shell-scope.ts` + 只读 `cd` 与写入分离）、`BR-13`（浏览器下载走 `Sandbox.assertFileWriteAllowed`）、`BR-14`（`exa-mcp.ts` 使用会话级 `EffectiveConfig`）、`BR-15`（DNS 查询接入 `AbortSignal`）、`BR-20`（全局配置写后故障统一 `GlobalConfigCommittedReconcileError` 回执）、`BR-22` + `BR-23` + `BR-26`（RSI/Memory 显式 `UsagePurpose` 告别伪造 `sessionID`、`task-run-evidence-host.ts` 复用有效账单查询、Drizzle 与 OCV2 物理 DDL 声明对齐且零改 v1–v30）+ 零循环拆分 `BR-S3`（`office-runtime-result.ts`）、`BR-S4`（`vcs-porcelain.ts` 消去双解析）、`BR-S5`（`browser/runtime/proxy.ts`） | `packages/opencorvus/src/{config/{core,global-write,update-global},provider/{provider-declarations,error},cli/{cmd/models,config-display},mcp/{identity,connection-factory,discovery-candidate},plugin/{oauth-lifecycle,openai/codex,xai,digitalocean,snowflake-cortex},skill/{manager,manager-replacement,publication-recovery,installed-inventory,skill,external},shell/sandbox-launch,session/{shell-exec,llm},tool/{bash,bash-command,external-directory,exa-mcp,task-run-evidence-host},permission/{shell-scope,powershell-ast,authority-policy},browser-use/{service,worker-entry.action},sandbox/{network-egress,network-proxy},usage/{index,usage.sql},rsi/{evolution-engine,runtime-curator,skill-crystallizer},memory/project-memory-organizer,storage/database.sql,engine/engine.sql,work-artifact/{office-runtime-base,office-runtime-result},project/{vcs,vcs-diff,vcs-porcelain},browser/runtime/{index,proxy}}.ts` + `packages/opencorvus/test/round19-br-security-integrity.test.ts` |
| **Wave 104** | 并行（∥ 102 ∥ 103 ∥ 105） | **跨包 SDK、渠道运行时、Rust 原生、构建脚本、CI 与文档（`BT`）**：`BT-02`（Signal 引用回复透传 `replyTo` 保留原任务与待决交互）、`BT-03`（STT/Vision 类型化脱敏错误，禁止向外部渠道回吐上游报文/CLI stderr）、`BT-04`（统一 `build-process-supervisor.ts` 目标目录归属供 `build.ts` 与 `public-package-release.ts` 共用）、`BT-05`（`createOpenCorvusClient()` 默认接入 `DEFAULT_SERVER_URL`）、`BT-06`（Slack 共享镜像基于持久投递前沿防就绪后丢消息）、`BT-11`（Rust `paths.rs` 与 TS `runtime-paths.ts` 统一运行时根路径裁剪与规范化契约）、`BT-13`（Rust `save_new_file` 改为同目录临时文件 + 原子排他发布）、`BT-15` + `BT-16`（官网专家团市场补全平台能力集展开 + CI `test.yml` 接入 `generate-website-boundary.ts --check` 与更新 `deploy-opencorvus-com.yml` 触发面）、`BT-17`（修正 `skills/opencorvus/references/http-api.md` 目录语义）、`BT-19`（CI 补齐 `plugin/test`、`webhook-defaults.test.ts` 与 Rust `project-index` 测试）、`BT-20`（`check:expert-squad-capabilities` 对缺失/拼错 ID 显式报错）、`BT-21`（修正 `CODEBASE_STRUCTURE.md` 归属与构建阶段说明） | `packages/channel-runtime/{src/{adapters/signal,stt/types,stt/providers/{openai-whisper,deepgram,google-gemini,local-cli},inbound,vision,event-consumer}.ts,test/{core-stt,round19-bt-channel}.test.ts}`、`packages/sdk/js/{src/client.ts,test/{resource-url,project-directory-transport}.test.ts}`、`packages/util/{src/runtime-paths.ts,test/runtime-paths.test.ts}`、`packages/overlay/src-tauri/src/{paths.rs,os/downloads.rs,os/downloads/tests.rs}`、`packages/opencorvus/script/{build-process-supervisor,build,check/expert-squad-capabilities}.ts`、`script/public-package-release.ts`、`packages/web/src/lib/expert-squad-facts.ts`、`.github/workflows/{test,deploy-opencorvus-com}.yml`、`skills/opencorvus/references/http-api.md`、`CODEBASE_STRUCTURE.md` |
| **Wave 105** | 并行（∥ 102 ∥ 103 ∥ 104） | **Overlay 前端响应式一致性、对比度、存储迁移与官网文档（`BS` + `BT-12` + `BR-02` UI）**：`BS-02`（`ZipPreview.tsx` 消除默认展开自触发读循环）、`BS-06` + `BS-10` + `BS-S1`（`mcp-controller.ts` 零循环拆分为 `mcp-status.ts` + `mcp-add-draft.ts`，作用域绑定发现结果并统一 Cancel 清理凭据，复用既有 i18n 键不碰脏词表）、`BS-07`（`MissionBoard` 权威轮换释放忙碌锁）、`BS-08`（折叠阶段卡尊重已清空 TODO 快照）、`BS-09`（`BrowserComputerPanel` 作用域跟踪草稿恢复不误报新编辑）、`BS-11`（启动器草稿迁移保留页内附件边界并识别纯附件草稿）、`BS-12`（跨标签同步记忆模式与安全回滚）、`BS-13`（深色终端 `black`/`brightBlack` 满足 WCAG AA `>= 4.5:1` 并入 `css-token-policy.ts` 校验）、`BT-12`（浏览器设置存储 v4 迁移旧版 `en`/`zh` 语言对齐 Rust）、`BS-15`（官网双语案例与 `07-panel.md` 补齐 Web 嵌入预览路径）、`BR-02` 配套 `NetworkPanel.tsx`（代理凭据仅提交显式修改，不回传 `<redacted>`） | `packages/overlay/src/{components/{ZipPreview.tsx,MissionBoard.tsx,ChatComposer.loaders.tsx,ChatComposer.attachments.ts,settings/BrowserComputerPanel.tsx,settings/NetworkPanel.tsx,settings/skill-market/{mcp-controller.ts,mcp-status.ts,mcp-add-draft.ts,McpServers.tsx}},services/{mission-board,composer-draft,project-composer-preferences,theme,persisted-overlay-settings,overlay-settings-storage}.ts,store/card-tree-stats.ts,utils/card-tree.ts}`、`packages/overlay/script/css-token-policy.ts`、`packages/overlay/test/round19-bs-contracts.test.ts`、`packages/web/src/content/docs/{,zh-cn/}cases/webapp-browser-preview.mdx`、`specs/current/architecture/07-panel.md` |
| **Wave 106** | 终局收敛 | 核验全部四波产出与零脏文件冲突、跑全套真实质量门禁（9 包 `typecheck`、`check:module-topology` `0/0/0`、`check:package-topology`、`check:dead-code`、`check:database-migrations`、`check:control-lease-owners`、`check:architecture-index`、`api:routes-check`、`docs:check`、`check:css-tokens`、Rust `cargo clippy -- -D warnings` & `cargo test`、新增与关联正向契约测试）、构建 `packages/overlay` 与 `packages/web` 生产包、在隔离端口启动源码服务 + **Node.js 可见有头 Chromium（`headless: false`）** 双语双主题人工逐图视觉复核、同步 `specs/README.md` 与 `specs/records/2026-12/README.md`、精确路径分批提交、拉取合流 `origin/main` 并推送 | 生成验证、索引更新、本台账回填与精确提交 |

---

## 交付与验收台账（Waves 102–106）

| 波次 | 提交 SHA | 覆盖项 | 外部实证结果 | 状态 |
| --- | --- | --- | --- | --- |
| **Plan** | *(待回填)* | Round 19 四路只读 Astra 审计裁决（BQ/BR/BS/BT，80 项）与 Waves 102–106 零冲突方案 | 基线 9 项架构门禁全绿 | 进行中 |
| **Wave 102** | *(待回填)* | `BQ-02`, `BQ-03`, `BQ-05`, `BQ-06`, `BQ-07`, `BQ-08`, `BQ-09`, `BQ-12`, `BQ-15`, `BQ-16`, `BQ-S3`, `BQ-S5` | 待验收 | 待执行 |
| **Wave 103** | *(待回填)* | `BR-02`, `BR-03`, `BR-04`(clean), `BR-05`, `BR-06`, `BR-07`, `BR-08`, `BR-10`, `BR-13`, `BR-14`, `BR-15`, `BR-20`, `BR-21`, `BR-22`, `BR-23`, `BR-25`, `BR-26`, `BR-S3`, `BR-S4`, `BR-S5` | 待验收 | 待执行 |
| **Wave 104** | *(待回填)* | `BT-02`, `BT-03`, `BT-04`, `BT-05`, `BT-06`, `BT-11`, `BT-13`, `BT-15`, `BT-16`, `BT-17`, `BT-19`, `BT-20`, `BT-21` | 待验收 | 待执行 |
| **Wave 105** | *(待回填)* | `BS-02`, `BS-06`, `BS-07`, `BS-08`, `BS-09`, `BS-10`, `BS-11`, `BS-12`, `BS-13`, `BS-15`, `BT-12`, `BR-02`(UI), `BS-S1` | 待验收 | 待执行 |
| **Wave 106** | *(待回填)* | 全套静态/拓扑/死代码/Rust/契约测试门禁 + 可见有头 Chromium 双语双主题人工视觉复核 + 索引提交与推送 | 待验收 | 待执行 |

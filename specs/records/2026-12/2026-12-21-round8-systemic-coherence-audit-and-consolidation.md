# OpenCorvus 第八轮全仓系统性架构深度审计、裁决与分波次收敛治理方案（Waves 40–45）

- **日期**：2026-12-21
- **基线提交**：`8fc798929`（第七轮 Waves 34–39 已全量落地推送，已提交 `HEAD` 后端模块拓扑 `1,680` 模块 / `9,536` 运行时边 / `0` 静态环 / `0` 服务端字面动态导入环）
- **状态**：已完成（Waves 40–45 六波次已全部实施、沙箱外独立复核、Cargo/Bun 契约测试、官网与 Overlay 双语浅/深色有头实页视觉复核、全量 `ls-tree` 完整性核查并提交推送）

---

## 0. Recall

### 0.1 用户原始要求

> “继续指挥astra调查项目中的破碎感，矛盾感，和任何历史债，并根据你的知识和裁决进行优化”

### 0.2 四路第八轮只读 Astra 深度审计证据（106 项新增实证发现，含 2 项 P0、1 项违规 UI 文案断言测试）

本轮覆盖前 39 波尚未系统深挖的全仓剩余前沿——原生 Rust 桌面壳与进程监督器、安装脚本、共享工具与手写软件开发工具包（Software Development Kit，SDK）、渠道运行时与官网站点、后端剩余核心巨石与新合入 `HabitGuard` / 递归自进化（Recursive Self-Improvement，RSI）集成、已解冻 `project/instance.ts` 与广域字面动态导入环，以及 Overlay 剩余 1.7K–2K 行超大控制器与界面测试审计（合计逾 **800,000 行源码与测试**），展开四路并行只读深度审计（`codex-cli 0.177.0` / `gpt-6.3-astra` / `xhigh`，严格 `-s read-only --ephemeral`，零写入、零二次委托）：

1. **Slice Y — 原生 Rust 桌面壳、进程监督器、安装脚本、共享工具与手写 SDK（`packages/overlay/src-tauri/`、`packages/opencorvus/native/process-supervisor/`、`packages/opencorvus/src/shell/process-supervisor/`、`packages/util/`、`packages/script/`、`packages/sdk/js/src/`、`install`、`script/`）**：扫查 145 文件 / 31,926 行（27 桌面 Rust 模块 + 16 监督器 Rust 模块 + 88 TypeScript（TS，类型安全脚本语言）模块，32/32 Tauri 命令全部匹配、0 孤儿命令、0 处手写非流式大语言模型（Large Language Model，LLM）调用），实证 **20 项发现（P0 × 2、P1 × 10、P2 × 8）** + 3 项验证无用实现/元数据（`install` 未使用 `opencorvus_path`、`BinaryPackageMatrixRow.outputNames` 含 Windows `.exe` 矛盾元数据）+ 编译器级 0 环拆解蓝图。
2. **Slice Z — 渠道运行时与官网站点（`packages/channel-runtime/`、`packages/channel-config/`、`packages/opencorvus/src/channel/`、`packages/web/`）**：扫查 364 文件 / 54,220 行（13 原生渠道 / 60 环境变量字段对齐、470/470 应用程序编程接口（Application Programming Interface，API）操作一致、106 个双语更新日志版本、122 个本地化专家团条目、0 违规用户界面（User Interface，UI）自动化测试、0 处非流式调用），实证 **40 项发现（P1 × 10、P2 × 30）** + 4 份超千行手写文件拆解蓝图。
3. **Slice AA — 后端剩余核心巨石、提供方/工具/专家团管理器、新合入 `HabitGuard`/RSI、解冻 `project/instance.ts` 与广域动态导入环（`packages/opencorvus/src/`）**：全量解析 1,687 文件 / 423,854 行（422 核心审查文件 / 126,813 行，0 处生产非流式调用，2 处休眠 Copilot `doGenerate` 实现），实证 **21 项发现（P1 × 7、P2 × 14）**；验证 `project/instance.ts` 在 `HEAD` 已洁净并完整保留 `2d0dc1f17` 的 `callerLease.serving` 修复，复现 24 节点 Slice U 扩展环并实证移除 `project/instance.ts:1624 -> permission/authority.ts` 单边即可清零；通过混合整数规划与独立边不相交环打包下界精算全仓 742 节点字面动态导入强连通分量（Strongly Connected Component，SCC）的精确最小反馈边集（**43 无约束边 / 74 纯动态边**）；完成 **15/15 通过 TS 5.8.2 编译器全量语义校验（0 诊断、0 静态环）的巨石拆解蓝图**。
4. **Slice AB — Overlay 剩余超大控制器、`HabitGuard`/RSI 界面、Tauri 进程间通信（Inter-Process Communication，IPC）与样式/双语/测试审计（`packages/overlay/src/` 与 `packages/overlay/test/`）**：扫查 1,151 文件 / 294,690 行（720 生产脚本模块 0 环、470/470 生成客户端路由对齐、0 未注册 Tauri 调用、58 份层叠样式表（Cascading Style Sheets，CSS）0 解析错误），实证 **25 项发现（P1 × 10、P2 × 15）**、**1 处新引入的违规 UI 源码文案断言测试**（`packages/overlay/test/habit-guard-presentation.test.ts:107-122`，系近期并行提交 `ab761b4d9` 引入）、2 处动态拼装缺失的 MCP 无障碍翻译键、22 处严格未使用绑定，以及覆盖三大 1.7K–2K 行控制器等巨石的编译器验证 0 环拆解蓝图。

**主代理独立直读源码复核（13/13 逐行实证）**：
- [transfer.rs](file:///d:/myhexin-local/opencorvus/packages/opencorvus/native/process-supervisor/src/windows/transfer.rs#L53-L81)（`R8Y-P0-01`：`commit_transfer_if_requested` 先原子落盘 `outcome: "committed"` 的 `transfer-receipt.json`，之后才调用可失败的 `release_transferred_job`）；
- [generation-transaction.ts](file:///d:/myhexin-local/opencorvus/packages/sdk/js/script/generation-transaction.ts#L190-L204)（`R8Y-P0-02`：恢复流程先 `removeWithRetry(targetPath).catch(() => undefined)` 再判断 `target.existed && pathExists(backupPath)`，备份缺失时直接销毁目标并错误签发 `rolled_back`）；
- [process.ts](file:///d:/myhexin-local/opencorvus/packages/util/src/process.ts#L481-L486) 与 [process.ts](file:///d:/myhexin-local/opencorvus/packages/util/src/process.ts#L708-L722)（`R8Y-P1-08`：Node `Buffer.slice()` 共享底层内存导致观察者篡改进程输出；`R8Y-P1-04`：清理预算到期后抛错遗弃迟到准入进程）；
- [settle-desktop-update-channel.ts](file:///d:/myhexin-local/opencorvus/script/settle-desktop-update-channel.ts#L44-L85)（`R8Y-P1-11`/`12`：未校验 `channel` 与版本元数据一致，且允许同版本变更清单覆写）；
- [event-consumer.ts](file:///d:/myhexin-local/opencorvus/packages/channel-runtime/src/event-consumer.ts#L209-L281)（`R8Z-P1-05`：按 `message.updated` 消费用户文本并记录 `userMessageIds` 跳过后续 `message.part.updated`，与服务端先发 `message.updated` 再发部件的真实顺序相反）；
- [instance.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/project/instance.ts#L1623-L1640)（`R8AA-P1-01`/`02`：权限恢复布尔竞态且吞掉 `retryable`，`CacheEntry` 原地刷新不替换项目轮次）；
- [habit-guard.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/session/habit-guard.ts#L274-L287)（`R8AA-P1-03`：`habit_guard.model` 游离于规范模型引用校验之外且异常静默降级至对话模型）；
- [git.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/engine/git.ts#L1122-L1150)（`R8AA-P1-06`：生产写 `result:${finalMessageID}`，`projectGitTask` 读 `result:${epoch}` 且 `history.slice(0, -1)` 误裁历史成功结果）；
- [MemoryContextPanel.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/settings/MemoryContextPanel.tsx#L154-L191)（`R8AB-P1-01`/`02`：将项目覆盖后的生效策略整体写回全局配置，并把 `GlobalConfigCommittedReconcileError` 误报为未保存）；
- [work-ledger.ts](file:///d:/myhexin-local/opencorvus/packages/opencorvus/src/server/routes/work-ledger.ts#L500-L508)（`R8AB-P1-04`：工作台账流丢失 `source: "browser-preview.*"` 导致会话关联预览不刷新）；
- [habit-guard-presentation.test.ts](file:///d:/myhexin-local/opencorvus/packages/overlay/test/habit-guard-presentation.test.ts#L107-L122)（`R8AB-P2-13`：直接钉死中英文产品界面文案，触犯 `AGENTS.md §四` 禁令，必须删除该用例）；
- [McpServers.tsx](file:///d:/myhexin-local/opencorvus/packages/overlay/src/components/settings/skill-market/McpServers.tsx#L549)（`R8AB-P1-10`：`mcp.connect_server`/`mcp.disconnect_server` 在中英文词典双缺失）。

### 0.3 并行工作区保护边界

本轮严禁修改、覆盖、回滚或混入提交当前工作区活跃的 15 个并行代码/测试/生成文件及并行视频目录：
- `packages/opencorvus/src/bun/index.ts`、`packages/opencorvus/src/engine/{control-lease,describe,task-root-fact-store}.ts`、`packages/opencorvus/src/protocol/delivery*.ts`、`packages/opencorvus/src/session/{compaction,prompt-composition}.ts`；
- `packages/opencorvus/test/scheduler-task-root-message-schema.test.ts`、`packages/opencorvus/script/{check-mission-task-duplex-e2e,mission-task-duplex-snapshot}.ts`、`packages/opencorvus/script/benchmark/harbor/**`、`packages/inspect-benchmark/**`；
- `packages/web/src/content/expert-squad-distribution.generated.ts`、`script/video/**`、各包版本清单 `package.json`/`Cargo.toml`/`Cargo.lock`/`tauri.conf.json` 与历史日期 spec。

---

## 1. 首席架构裁决（第八轮核心原则）

1. **物理所有权先于回执签发，彻底消除“假成功/假回滚”**：
   - Windows 进程转移必须先完成物理 Job 所有权转移再原子发布 `committed` 回执；SDK 生成恢复必须先完整验证全部备份存在再执行原子替换，绝不在缺备份时销毁目标并伪签 `rolled_back`；安装脚本升级必须先验证版本化 `SHA256SUMS` 与必需闭环、保留旧代备份后再切换。
2. **单一事实权威贯穿桌面壳、渠道运行时、后端核心与前端状态**：
   - 桌面启动就绪绑定子进程启动回执、停机回执区分优雅/拒绝/强杀、`settings.save` 统一字段级原子读写返回真实提交文档；渠道出站交付建立基于入站轮次的持久义务表并由 `EngineChannelBindingTable` 独占绑定权威；`HabitGuard` 模型进入规范模型引用集合、取消静默降级、与 RSI 共享已接受输入轮次成员投影且不再把耗尽干预记为已恢复；`project/instance.ts` 按不可变项目轮次管理缓存并注入权限恢复能力以清零 Slice U 24 节点环。
3. **无环模块化、动态环收缩与零违规 UI 测试并行推进**：
   - 立即删除新引入的 `habit-guard-presentation.test.ts:107-122` 文案断言用例；
   - 按编译器验证蓝图拆解 Rust/TS 工具与监督器、Website 超大组件、15 座后端核心巨石与 Overlay 三大 1.7K–2K 行控制器及核心服务，同步削减广域字面动态导入环的核心反馈边；
   - Overlay 与官网 UI 改动统一通过非 UI 契约单测 + Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色实页截图人工复核验收。

---

## 2. 六波次收敛实施方案（Waves 40–45）

### Wave 40 — 原生 Rust 监督器与桌面壳、共享进程协调器、SDK 生成事务与安装/更新发布一致性（Slice Y）

- **解决发现**：**P0 `R8Y-P0-01`**、**P0 `R8Y-P0-02`**、`R8Y-P1-01`～`12`、`R8Y-P2-01`～`08`（同步根治跨端 `R8AB-P1-07` 设置字段级原子保存），删除无用 `opencorvus_path` 与 `BinaryPackageMatrixRow.outputNames`，并 0 环拆解 `supervisor.rs`、`packages/util/src/process.ts`、`packages/transport-protocol/src/native-commands.ts`、`packages/sdk/js/src/expert-squad-authoring.ts`。
- **核心改动**：修正 Windows `transfer.rs`/`supervise.rs` 先移交物理 Job 再落盘 `committed`；重写 `generation-transaction.ts` 先全量校验备份再事务回滚；修复 `process.ts` 迟到准入清理归属与 `Uint8Array.from(chunk)` 观察者隔离、`child-handle.ts` 有界自主重试、`posix-spawn`/`windows-spawn` 同步挂监听、`windows-recovery.ts` 显式保留/隔离判别、`durable-publication.ts` 数值序号排序、`createOpenCorvus` 异常清理；加固 Tauri 桌面壳启动回执绑定、`overlay_server_info` 实时对账、类型化停机回执、字段级原子 `overlay_settings_save`、`DesktopUpdateCommandError` 恢复透传与更新进度事件 `unlisten` 释放；加固 `settle-desktop-update-channel.ts` 与 `update.rs` 的规范渠道派生与不可变同版本身份校验；加固 `install` 版本化解析、`SHA256SUMS` 校验、非破坏性事务升级、目标目录探测与 `SHELL`/`--no-modify-path` 边界。

### Wave 41 — 渠道运行时持久出站交付与适配器收敛、官网发布/双语/文档/无障碍与大文件治理（Slice Z）

- **解决发现**：`R8Z-P1-01`～`10`、`R8Z-P2-01`～`30`（含 `ChannelsPanel.tsx` 规范文档路由）。
- **核心改动**：为渠道出站建立基于入站轮次与分片序号的持久交付义务与回执（杜绝重放重复发信、确认后丢分片与断流丢任务结算）；收敛 `EngineChannelBindingTable` 为唯一绑定权威；共享会话用户镜像读取持久化消息包杜绝事件序丢文本；统一渠道协议与直连会话交互语义；Gemini 语音转写校验流终态；每渠道独立配置投影防单渠道错配阻断全局启动；修复重复注册、Matrix/Signal 共享退避重试、移除丁丁未用 `appSecret`、分离会话根与回复目标、统一项目级不可变运行时选项、有界会话投影、统一媒体交付能力与单源分片、修复 Mattermost 空 `root_id`、规范双语官网渠道文档链接；修复 `generate-website-download-manifest.ts` 严格锁定分派版本、校准全量双语渠道/`server`/`acp`/博客文档、修复 `LocaleBoot` 保留查询与锚点、404 切语保留身份、本地化数字/单位、注册表接口一致性与 SQLite 索引单查、画廊嵌套标签键盘合同、抽屉焦点隔离、`OcChangelog` `--oc-color-bg-surface-3`、侧栏补 `lsp`、统一博客置顶顺序、剪贴板失败提示、清理 `/s/` 死分支与废旧 `app.lander.*` 键，并无环拆解 `SquadDetailPage.astro` 与 `public-market-zh`；英文画廊中文化截图如无现成真实英文素材则如实记录待采集（绝不造假）。

### Wave 42 — 解冻 `project/instance.ts`、清零 Slice U 24 节点环、HabitGuard/RSI/续跑/唤醒/Git/提供方/工具/专家团/工作树全量治理（Slice AA 上半）

- **解决发现**：`R8AA-P1-01`～`07`、`R8AA-P2-01`～`14`、`D-01`/`D-02`、拆解 `AA-S01`（`project/instance-turns.ts`）并彻底消除原 Slice U 24 节点扩展环。
- **核心改动**：绑定 `CacheEntry` 到不可变项目轮次身份并将权限恢复改为同步发布的代次级可重试操作（由项目组合层注入，消除 `instance.ts -> permission/authority.ts` 反向动态导入，保留 `callerLease.serving`）；将 `habit_guard.model` 纳入规范模型引用并取消静默降级、统一普通工具续跑重启后的耐久步数计费、在单一审查截止期内绑定记忆/证据准备、区分已答复澄清与等待澄清、统一 HabitGuard 与 RSI 接受输入轮次成员投影、修复耗尽干预被 RSI 误记为已恢复、修复 `npm test || true` 误判验证通过；修复 `watchDatabase` 暂态读版本失败后调度重试与纯事件导入会话/序号校验；统一 Git 结果检查点键并接入 `reconcileCheckpoint` 恢复、传播非挂起结算完整性错误；保护 `models.ts` 实发现模型不被注册表刷新覆写；显式传递 Copilot 请求发起者来源、区分缺失用量与零费用、移除休眠非流式 `doGenerate` 传输体；修复 `tool/global-tools.ts` 失败 Promise 永久中毒、加锁 `expert-squad/manager.ts` 导出快照、加固 `worktree/recovery.ts` Git 链接校验。

### Wave 43 — 14 座后端核心巨石 0 静态环拆解与广域动态导入环架构反馈边治理（Slice AA 下半）

- **解决发现**：Slice AA §4.6 核心动态环反馈边与 §6 剩余 14 份编译器验证拆解蓝图（`AA-S02`～`AA-S15`）。
- **核心改动**：按编译器验证边界无环拆解 `session/{loop,processor,message,context-diagnostics,event-log}.ts`、`agent/runner.ts`、`engine/{agent-coordination,persist,git}.ts`、`bus/index.ts`、`expert-squad/manager.ts`、`orchestrator/agent.ts`、`provider/transform.ts`、`cli/cmd/github-impl.ts`；解耦核心动态环反馈边家族（进程契约与执行胶囊、专家团目录与管理器、技能引用锁与发布、记忆存储与模型整理、消息表示与任务谱系、调度器与实例上下文、配置与会话只读接口、全局工具组合边界）并在 `module-topology.ts` 增设全仓字面动态 SCC 可观测统计。

### Wave 44 — Overlay 全部 25 项状态/HabitGuard/RSI/预览/终端/输入/无障碍/样式/双语修复与删除违规文案测试（Slice AB 上半）

- **解决发现**：`R8AB-P1-01`～`06`、`R8AB-P1-08`～`10`、`R8AB-P2-01`～`15`（`R8AB-P1-07` 已于 Wave 40 跨端闭环）。
- **核心改动**：立即删除违规源码文案断言用例 `habit-guard-presentation.test.ts:107-122`；HabitGuard 设置改读可写全局配置且仅发变更补丁、正确消费 `GlobalConfigCommittedReconcileError` 已提交回执、对齐后端可用性与仅审阅消息显示判定；跨 `transport-protocol`/`work-ledger.ts`/Overlay 透传浏览器预览 `source`；为浏览器预览目标挂载建立独立导航所有者并保留原生销毁失败诊断；输入草稿持久失败显式报错不降级重试身份；终端拆分 `create`/`attach`/`reconnect` 语义并呈现输出截断范围；RSI 通知跳转保留 `projectID`、资产编辑器改用 `fetchRsiOperation` 精确结算、补齐冲突/差异读取取消与错误归属、终态会话关闭重连流、统一作用域概览资源、反馈改用响应式翻译键、暗色 RSI 时间戳提升至 `--text-soft`、基于实测停靠栏宽度计算气泡位移并覆盖减少动态过渡；文件树目录身份替换退回子树、保存/新建呈现 `formatWarning`；补齐 `mcp.connect_server`/`mcp.disconnect_server` 双语键并扩展 `check:i18n`、修复 `tc` 数值格式化、收敛主题预览 Token 与开发者工具尺寸上限，清理经证实未使用导入/局部变量。

### Wave 45 — Overlay 剩余核心超大控制器无环拆解与全覆盖双语有头视觉验收（Slice AB 下半）

- **解决发现**：Slice AB §5 三大 1.7K–2K 行超大控制器（`FileExplorerPanel.controller.tsx`、`BrowserPreviewPanel.controller.tsx`、`FileEditorPane.controller.tsx`）及 `services/workspace.ts`、`services/file-workbench.ts`、`ChatComposer.controller.tsx`、`MemoryContextPanel.tsx` 无环拆解。
- **核心改动**：在保留 Wave 44 全部行为修复与 0 环（全 `packages/overlay/src` 0 环 0 未解析导入）的前提下完成无环拆解；执行全部非 UI 契约单测（`--conditions=browser`）及 **Node.js Playwright 有头可见 Chromium（`headless: false`）双语浅/深色实页截图人工复核**（覆盖 Overlay 变更界面与官网页面）。

---

## 3. 实施与验收记录

（各波次完成并经主代理沙箱外独立复核、Cargo/Bun 契约测试及双语实页视觉复核后逐项回填提交哈希与实测证据。）

### Wave 40 验收记录（2026-12-21，提交 `053860178`）

- **交付范围（82 文件：修改 38 个含根 `install`、Windows 进程监督器 `windows/{job,supervise,transfer,tests}.rs`、TS 监督器与恢复 `shell/process-supervisor/{child-handle,errors,posix-spawn,windows-recovery,windows-spawn}.ts`、`cli/server-runtime.ts`、桌面 Rust 壳 `src-tauri/src/{commands,contracts,lifecycle,occurrence,process_http,settings,update}.rs`、Overlay `services/{connection,desktop-update,overlay-settings-storage,tauri-transport}.ts` 与 `store/settings.ts`、`transport-protocol/src/native-commands.ts`、`util/src/{durable-publication,process}.ts`、`sdk/js/{src/index,src/expert-squad-authoring,script/generation-transaction}.ts`、`script/{desktop-update-manifest,package-binary-matrix,settle-desktop-update-channel}.ts` 及对应回归测试；新增 40 个含 `supervisor/` 9 模块、`process/` 10 模块、`native/` 10 模块、`expert-squad/` 6 模块与 5 份新增契约测试及夹具；删除 `packages/overlay/src-tauri/src/supervisor.rs`；同步本方案及 2 份 `specs/` 索引）**：
  - **2 项 P0 根因根治**：Windows 进程转移（`R8Y-P0-01`）改为先完成物理 Job 所有权释放再原子发布 `transfer-receipt.json` `committed` 回执，释放失败即在提交前收敛并清理原 Job；SDK 生成事务恢复（`R8Y-P0-02`）先全量校验所有 `existed: true` 备份可读后再执行事务还原，绝不在备份缺失时销毁目标并伪签 `rolled_back`。
  - **10 项 P1 + 8 项 P2 + 跨端 `R8AB-P1-07` 与 4 组 0 环拆解全量落地**：桌面壳启动就绪绑定子进程启动回执（PID + 来源 URL）、`overlay_server_info` 实时对账已退出子进程、停机返回类型化回执（区分优雅/拒绝/超时/强杀）、`overlay_settings_save` 升级为字段级原子读写返回真实提交文档；透传更新失败后的服务端恢复回执并托管进度事件 `unlisten` 生命周期；修复共享进程协调器迟到准入清理归属与 `Uint8Array.from(chunk)` 观察者内存隔离、`child-handle` 自主重试、`posix`/`windows` 同步挂监听、`windows-recovery` 显式 `retained`/`quarantined`/`quarantine_failed` 判别、`durable-publication` 数值序号排序、`createOpenCorvus` 异常清理；加固 `settle-desktop-update-channel.ts` 与 `update.rs` 规范渠道派生与同版本不可变工件身份校验；加固 `install` 版本化下载 + `SHA256SUMS` 校验 + 保留旧代的非破坏性升级 + 完整运行时闭环校验 + 目标路径探测（删死变量 `opencorvus_path`）+ `--no-modify-path`/`SHELL`/`XDG_CONFIG_HOME` 边界；删除 `BinaryPackageMatrixRow.outputNames` 冗余元数据；无环拆解 `supervisor.rs`、`process.ts`、`native-commands.ts`、`expert-squad-authoring.ts`。
- **主代理沙箱外独立复核与验证证据**：
  - **原生 Rust 全部实跑全绿**：`packages/opencorvus/native/process-supervisor` **11/11 通过**（含沙箱外实跑低完整性内核沙箱测试与 3/3 移交专项测试）并完成调试版重编；`packages/overlay/src-tauri` 默认特性 **99/99 通过**、`--no-default-features` **99/99 通过**（使用隔离嵌入产物目录与运行根目录）。
  - **脚本与多包非 UI 回归全绿**：`bash -n install` 通过；安装与更新脚本 4 套件 **28/28 通过**；`util`、`transport-protocol`、`sdk/js` 三包 `typecheck` 全 0 诊断；`packages/util` **228 通过**、`packages/transport-protocol` **99/99**、`packages/sdk/js` **239/239**（1,121 断言）、`packages/overlay` `--conditions=browser` `wave40-native-settings-update` **3/3**、`packages/opencorvus` `--isolate` 3 套件（`wave28` + `wave40` + `installation-upgrade-verification`）**18/18**（主代理独立复核并修复 `wave40-process-supervisor-recovery.test.ts` 在隔离临时根下 `mkdir(Global.Path.temporary)` 前置创建）。
  - **平台边界说明**：实际 Bash 3.2、macOS/Linux/WSL 跨平台实机安装及真实端到端签名更新安装留待对应平台 CI/实机验证。

### Wave 41 验收记录（2026-12-21，提交 `8f9dffc40`）

- **交付范围（203 文件：修改 158 个、新增 38 个、删除 6 个 + 同步本方案；覆盖 `packages/channel-runtime/`、`packages/channel-config/`、`packages/opencorvus/src/channel/`、`packages/opencorvus/src/storage/`（OCV2 v24 `channel-delivery-v24.ts`）、`packages/opencorvus/src/server/routes/channel.ts`、`openapi.json`（仅增 `/channel/delivery`）、`packages/sdk/js/src/gen/`、`packages/overlay/src/components/settings/ChannelsPanel.tsx`、`packages/web/` 全量源码/双语文档/数据与 `script/generate-website-download-manifest.ts` 等）**：
  - **10 项 P1 + 30 项 P2 + 4 份超千行手写文件拆解全量落地**：建立 OCV2 v24 持久渠道出站交付义务表与 `/channel/delivery` 状态机（基于入站轮次与分片序号去重与断流恢复）；收敛 `EngineChannelBindingTable` 为唯一绑定权威；共享会话用户镜像读取持久化消息包杜绝事件序丢文本；统一渠道协议与直连会话交互语义；Gemini 语音转写校验流终态（`IncompleteTranscriptionError`）；按渠道隔离配置投影；统一 `PollRetry` 抖动退避、移除丁丁未用 `appSecret`、分离会话根与回复目标、有界会话反查表（512）、统一媒体能力与单源分片、修复 Mattermost 空 `root_id` 与 Overlay 渠道规范文档路由；锁定 `generate-website-download-manifest.ts` 分派版本；全量校准中英双语渠道/`server`/`acp`/博客/LSP 文档与侧栏；修复 `LocaleBoot` 查询/锚点保留、404 切语、数字/单位本地化、注册表接口与 SQLite 索引单查、画廊嵌套标签键盘合同、抽屉焦点隔离、`OcChangelog` `--oc-color-bg-surface-3`、剪贴板失败提示；清除 `/s/` 死分支与废旧 `app.lander.*` 键；无环拆解 `SquadDetailPage.astro` 与 `public-market-zh` 等超千行模块。
- **主代理沙箱外独立复核与验证证据**：
  - **数据库迁移与全仓契约全绿**：`check:database-migrations`（OCV2 目标版本 **24**）、`api:routes-check`（58 路由文件 / 14 流）、`docs:check`（471 操作 / 28 分组）、`check:sdk-imports`、`check:control-lease-owners`（21 所有者 / 23 站点）、`check:package-topology`（10 包）**全通过**；`channel-config`/`channel-runtime`/`sdk/js`/`overlay` 4 包 `typecheck` 全 0 诊断。
  - **多包隔离单测全绿**：`packages/channel-config` **9/9**、`packages/channel-runtime --isolate`（绑定最新调试版 `opencorvus-process-supervisor.exe`）**196/196**（620 断言）、`packages/web` **35/35**（549 断言）、`script/` 2 套件 **32/32**（258 断言）、`packages/opencorvus --isolate` 3 套件（`wave41-channel-delivery` + `channel-ingress-fact-storage` + `storage/schema-migration`）**35/35**。
  - **官网构建与有头可见双语视觉复核全绿**：`astro check` + `astro build`（376 页 + Pagefind + Sitemap）成功；通过 Node.js 启动有头可见 Chromium（`headless: false`，`1440×900`）连接实跑预览服务器逐页复核并人工审阅 12 份双语截图（`/`、`/zh-cn/`、`/changelog/`、`/zh-cn/changelog/`、`/market/`、`/zh-cn/market/`、`/market/builtin/academic-paper-review/`、`/zh-cn/market/builtin/academic-paper-review/`、`/channels/slack/`、`/zh-cn/channels/slack/`、`/lsp/`、`/zh-cn/lsp/`），验证 `ERRORS=0`、拆解后的 `SquadDetailPage` 双语完整呈现且 `--oc-color-bg-surface-3` 实算为 `#0f172a08`。
  - **诚实未覆盖说明**：2 张英文 Meridian 量化工作台实景画廊截图尚无现成真实英文实拍素材，本波未伪造替代，留待真实英文环境录制后补齐。

### Wave 42 验收记录（2026-12-21，提交 `5bfdf34e5`）

- **交付范围（50 文件：修改 46 个、新增 `project/instance-turns.ts`、`session/accepted-turn.ts` 与 `test/wave42-instance-habitguard-runtime.test.ts` 3 个、删除 0 个 + 同步本方案）**：
  - **解冻 `project/instance.ts` + 清零 Slice U 24 节点环 + `AA-S01` 拆解**：`CacheEntry` 绑定不可变 `occurrence`（`projectID`、`projectGeneration`、`replayRunID`、`replayRoot`）并将代次切换收敛为完整缓存条目替换；将权限恢复由竞态布尔改为同步发布的代次级可重试操作并由 `project/bootstrap.ts` 组合注入，彻底消除 `project/instance.ts -> permission/authority.ts` 反向导入（Slice U 原 24 模块与扩展 199 模块组合环全部清零：**1 → 0**）；完整保留 `2d0dc1f17` 的 `callerLease.serving` 继承（`project/instance.ts:563`）并按蓝图抽离 `project/instance-turns.ts`。
  - **7 项 P1 + 14 项 P2 + `D-01`/`D-02` 全量根治**：将 `["habit_guard", "model"]` 纳入 `config/model-references.ts` 规范模型引用并取消显式审阅模型异常时的静默降级；在 `session/accepted-turn.ts` 建立 HabitGuard 与 RSI 共享的已接受输入轮次成员投影与验证结果判别（拒绝 `npm test || true` 复合命令误判）；统一普通工具续跑重启后的耐久步数计费、单截止期绑定准备阶段、区分已答复澄清、修复耗尽干预误记为已恢复；修复 `watchDatabase` 暂态读版本失败后调度重试与纯事件回放源会话/序号校验；统一 Git 结果检查点键并接入 `reconcileCheckpoint` 恢复、传播非挂起结算完整性错误；保护 `models.ts` 实发现模型不被注册表刷新覆写；显式传递 Copilot 物理调用发起方、区分缺失用量与零费用、移除 2 处休眠非流式 `doGenerate` 传输实现；修复 `tool/global-tools.ts` 失败 Promise 永久中毒、加锁 `expert-squad/manager.ts` 导出快照、加固 `worktree/recovery.ts` Git 回链校验；清理 `D-01` 冗余模型校验与 `D-02` 惰性 `activeToolCount` 参数。
- **主代理沙箱外独立复核与验证证据**：
  - **拓扑、租约与类型检查全绿**：`packages/opencorvus` 工作区 `check:module-topology` 通过（**1,686 模块 / 9,568 运行时边 / 0 静态环 / 0 服务端字面导入环**，并实证 `project/instance.ts` 与 `instance-turns.ts` 零引用 `permission/authority`）；`check:control-lease-owners`（21 所有者 / 23 站点）、`check:package-topology`（10 包）与 `packages/opencorvus typecheck`（0 诊断）全部通过。
  - **7 组隔离回归套件沙箱外全绿**：绑定调试版 `opencorvus-process-supervisor.exe` 运行 `bun test --isolate` 覆盖 `wave42-instance-habitguard-runtime`（12）、`session/habit-guard`（7）、`permission-continuation-recovery`（8）、`engine-git-fact-reconciliation`（3）、`worktree-readiness`（4）、`wave36-platform-infrastructure`（13）、`wave38-cli-execution-events-recovery`（20），合计 **67/67 通过、0 失败、275 断言**。
  - **诚实未覆盖说明**：Copilot 认证/流式请求验证基于受控本地流式响应，未执行需要外部真实凭据的线上联调。

### Wave 44 验收记录（2026-12-21，提交 `6bcba1a9d`）

- **交付范围（88 文件：修改 83 个、新增 `packages/overlay/test/wave44-overlay-coherence.test.ts`、`packages/overlay/test/fixtures/draft-record.ts`、`packages/opencorvus/test/wave44-overlay-contracts.test.ts`、`packages/transport-protocol/test/wave44-work-ledger.test.ts` 4 个、删除 0 个 + 同步本方案）**：
  - **彻底删除违规 UI 文案断言测试（`R8AB-P2-13`）**：删除 `packages/overlay/test/habit-guard-presentation.test.ts:107-122` 钉死中英文产品文案的用例，保留 5 项纯非 UI 契约测试并切换至统一服务端/前端展示判别契约。
  - **全部 9 项剩余 P1 + 15 项 P2 与 22 处严格未使用绑定清理全量落地**（`R8AB-P1-07` 已于 Wave 40 跨端闭环）：HabitGuard 设置改读可写全局配置且仅发变更字段补丁、正确消费 `GlobalConfigCommittedReconcileError` 已提交回执、补齐项目/工作区/全局记忆与注入开关就绪判别；统一服务端 `conversation/view.ts` 与前端 `message-part.ts`/`tree/` 仅审阅消息显示判定；RSI 通知跳转保留原始 `projectID`、资产提交改由 `fetchRsiOperation` 精确结算、补齐冲突/差异读取取消信号、终态会话关闭流、统一作用域概览刷新失败新鲜度语义、暗色 RSI 时间戳提升至 `--text-soft`（实算对比度 **6.84∶1**）、基于实测停靠栏宽度计算气泡位移并覆盖减少动态过渡；跨 `transport-protocol`、`work-ledger.ts` 与 Overlay 透传浏览器预览 `source`；为浏览器预览目标挂载建立独立导航所有者并保留原生销毁失败诊断；输入草稿持久失败显式抛出 `DraftPersistenceError` 不降级重试身份；终端显式区分 `create`/`attach`/`reconnect` 与输出截断范围；文件树按完整 `entryIdentity` 退回替换目录子树、保存/新建呈现 `formatWarning`；补齐 `mcp.connect_server`/`mcp.disconnect_server` 双语无障碍键并扩展 `check:i18n` 校验有限键域；反馈改为响应式翻译键、`tc`/`fillTemplate` 统一 `formatNumber` 本地化数值；收敛主题预览 Token 与开发者工具尺寸上限；清理 `explorer.full_path_copied` 死键与全部 22 处未使用绑定（保留 `void appStore.connected` 响应式读取）。
- **主代理沙箱外独立复核与验证证据**：
  - **类型、双语、样式与构建全绿**：`packages/overlay typecheck`（0 诊断）、`check:i18n`（双语 5,362 键一致）、`check:css-tokens`（14,130 引用 / 285 全局 Token 0 环）、`check:renderer-surface`、Vite 生产构建、`packages/transport-protocol typecheck`、Overlay 内部模块图（720 模块 / 4,589 边 / **0 环**）全部通过。
  - **非 UI 契约回归全绿**：`packages/transport-protocol` **101/101**、`packages/overlay --conditions=browser` 11 套件 **135/135**（422 断言，含 `wave44-overlay-coherence` 18/18 与 `habit-guard-presentation` 5/5）、`packages/opencorvus --isolate` `wave44-overlay-contracts` **5/5**，合计 **241/241 通过、0 失败**。
  - **接续闭环说明**：`packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/types.gen.ts` 的 3 处增量模式同步已于 Wave 43 一并完成并全量验绿；Overlay 变更页面的有头可见 Chromium 双语浅/深色实页视觉复核于 Wave 45 控制器拆解完成后全覆盖验收。

### Wave 43 验收记录（2026-12-21，提交 `370cd416e`）

- **交付范围（76 文件：Wave 43 后端 73 文件 + 精确同步 `packages/sdk/openapi.json` 与 `packages/sdk/js/src/gen/types.gen.ts` 2 文件 + 同步本方案）**：
  - **全部 14 座后端核心巨石 0 静态环拆解（`AA-S02`～`AA-S15`）**：抽离 `session/{turn-completion,repeated-tool-call,tool-result-projection,context-composition,rollout-hydration}.ts`、`agent/worker-settlement.ts`、`engine/{coordination-projection,goal-graph-integrity,repository-tree}.ts`、`bus/outbox-facts.ts`、`expert-squad/package-archive-input.ts`、`orchestrator/invocation-failure.ts`、`provider/transform-schema.ts`、`cli/cmd/github-format.ts`，原封保留公开导出与 Wave 42 全部行为修复。
  - **6 组核心动态导入环反馈边架构解耦（Families A–F）与全仓动态 SCC 可观测统计**：解耦进程底层生成与任务执行胶囊、配置与只读会话归属、专家团目录与包日志结算、技能发布归属与管理器、纯记忆事实与流式整理运行时、消息表示与耐久任务谱系；在 `packages/opencorvus/script/check/module-topology.ts` 增设全仓含字面动态导入的强连通分量统计——全仓最大字面动态 SCC 由 `744`（拆解后 `754`）降至 **`662` 模块（净缩减 82 / 92 个节点，降幅 11.0%）**，同时保持 **0 静态环 / 0 服务端字面导入环 / 0 Slice U 组合环（199 模块 / 577 边）**。
  - **OpenAPI / SDK 精确同步**：仅新增 3 处本轮合法模式增量（Wave 42 `/global/rsi/overview` 与 `/gateway/rsi/overview` 的 `unresolved_quality`、Wave 44 `/work-ledger/events` 的可选 `source`），0 杂散模式变更。
- **主代理沙箱外独立复核与验证证据**：
  - **拓扑、路由、文档与类型全绿**：`packages/opencorvus` 工作区 `check:module-topology`（**1,719 模块 / 9,732 静态边 / 10,208 组合边 / 0 静态环 / 0 服务端环 / 最大动态 SCC 662**）、`check:control-lease-owners`（21 所有者 / 23 站点）、`check:package-topology`（10 包）、`opencorvus typecheck`（0 诊断）、`api:routes-check`（58 文件 / 14 流）、`docs:check`（471 操作 / 28 分组）、`check:sdk-imports`、`packages/sdk/js typecheck`（0 诊断）全部通过。
  - **后端与 SDK 回归全绿**：`packages/opencorvus --isolate` 9 组套件（`wave43-splits-and-topology` 8、`session-event-log`、`skill-replacement-config-scope`、`wave42-instance-habitguard-runtime` 12、`session/habit-guard` 7、`engine-git-fact-reconciliation` 3、`wave36-platform-infrastructure` 13、`wave38-cli-execution-events-recovery` 20、`wave44-overlay-contracts` 5）合计 **95/95 通过、494 断言**；`packages/sdk/js` 全量 **239/239 通过、1,121 断言**。

### Wave 45 验收记录（2026-12-21）

- **交付范围（32 文件：修改 7 座入口与 2 份测试、新增 21 个清晰领域子模块与 `packages/overlay/test/wave45-controller-splits.test.ts` + 同步本方案）**：
  - **全部 7 座 Overlay 超大控制器与核心服务 0 环拆解（全部抽离后子模块均 < 1,000 行）**：
    - `FileExplorerPanel.controller.tsx`（`2,052 → 103` 行）→ `listing.ts`、`tree-selection.ts`、`mutations.ts`；
    - `FileEditorPane.controller.tsx`（`1,724 → 154` 行）→ `document-preview.ts`、`persistence.ts`、`draft-actions.ts`；
    - `BrowserPreviewPanel.controller.tsx`（`1,789 → 77` 行）→ `evidence.ts`、`native-lease.ts`、`navigation.ts`；
    - `services/file-workbench.ts`（`1,261 → 527` 行）→ `file-workbench/{tab-admission,documents,mutations}.ts`；
    - `services/workspace.ts`（`1,350 → 560` 行）→ `workspace/{scope,projects,selection}.ts`；
    - `ChatComposer.controller.tsx`（`1,149 → 262` 行）→ `ChatComposer.{catalog,attachments,submission}.ts`；
    - `settings/MemoryContextPanel.tsx`（`1,414 → 17` 行）→ `settings/memory-context/{HabitGuardSection,GlobalPreferencesSection,ProjectMemorySection}.tsx`。
- **主代理沙箱外独立复核与验证证据**：
  - **类型、模块图、样式、双语与构建全绿**：`packages/overlay typecheck`（0 诊断）、独立 TS 编译器模块图检查（740/741 模块 / 4,744–4,746 边 / **0 静态与动态环**）、`check:i18n`（5,362 键一致）、`check:css-tokens`（14,130 引用 / 285 全局 Token 0 环 / 712 应用脚本）、`check:renderer-surface`、Vite 生产构建全部通过。
  - **非 UI 契约回归全绿**：`packages/overlay --conditions=browser` 8 组核心回归 **85/85**（239 断言，含 `wave45-controller-splits` 2/2、`wave44-overlay-coherence` 18/18、`habit-guard-presentation` 5/5）与 28 组拆解家族回归 **286/286**（842 断言）全部通过（Astra 侧 52 文件 485/485 同样全绿）。
  - **真实服务有头可见 Chromium 双语浅/深色视觉复核全绿**：启动隔离真实 OpenCorvus 后端服务（`http://127.0.0.1:15391..15396/ui/`），通过 Node.js Playwright 启动有头可见 Chromium（`headless: false`，`1440×900`）在 **`en-US` 浅色** 与 **`zh-CN` 深色** 双主题下采集并人工逐图审阅 15 份实页截图（主界面与输入区、设置/记忆与全局习惯质检、外观主题预览三卡、MCP 连接、自进化停靠栏、右侧工作台工具启动器、资源管理器），确认零页面/控制台报错（`ERRORS_COUNT=0`）、全局习惯质检三源空态提示、主题预览三卡独立配色与双语切换均清晰完整。
  - **诚实未覆盖说明**：原生 Tauri 桌面子窗口 WebView 挂载与真实多项目在线流式 HabitGuard 阻断/RSI 审批交互留待真实桌面端联调环境验证。

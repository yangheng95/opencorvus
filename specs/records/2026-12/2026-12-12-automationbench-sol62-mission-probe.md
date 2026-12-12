# AutomationBench 10-Case Mission 探针评测（`openai/gpt-6.2-sol`）

## Recall

- **用户原始要求**：
  - “之前我们对opencorvus进行了automationbench，请你继续完成bench，先从work做，用6.2 sol，然后给我一个执行的结果看板，定时查看是否有case卡死”
  - 经明确确认的执行范围：
    1. 入口：**Mission 编排模式**（`entrypoint="mission"`，`product_pillar="work"`，持有内置专家团 `builtin/automationbench`，由 Mission 接单派发并验收子 Task；后续可与 Work 直接模式对比）；
    2. 评测集：**10-case 快速探针集**（`specs/artifacts/2026-09-24-automationbench-self-evolution/probe-manifest.json`，AutomationBench `1.0.6` / `4a8e106`，覆盖 finance/sales/marketing/operations/support/hr 6 域共 10 题）；
    3. 运行环境与并发：**本地 Windows 隔离 OpenCorvus 服务 + Inspect AI**（并发 `5`，无真实进展超时窗口 `600s` 即 10 分钟，不干扰正在运行的端口 `15622` 既有开发服务）；
    4. 模型：**`openai/gpt-6.2-sol`**（严格流式请求，绝不静默降级）；
    5. 交付与监控：提供实时执行结果看板，并通过定时唤醒（不持续监听日志）巡检是否有 case 卡死。
- **验收指标**：
  - 主要业务指标：官方严格通过率 `strict`（`task_completed_correctly`，`X/10`）与诊断平均部分分 `partial`（`partial_credit`），均由 `automationbench 1.0.6` 官方 rubric 在 `AUTOMATIONBENCH_STRICT_ASSERTIONS=1` 严格断言模式下评分并经 `rescore` 快照复算一致。
  - 运行与工程指标：Mission 结算率（`accepted` / `blocked` / 异常或卡死）、每题真实 MCP（Model Context Protocol，模型上下文协议）业务调用数、模型请求次数、Token 用量（含缓存命中率）、耗时与无进展时长。
  - 隔离与边界声明：本地回环服务记录 `comparable=false`（样本级项目目录与独立内存世界隔离，非操作系统级安全沙箱），仅代表本机当前提交与 `openai/gpt-6.2-sol` 的真实探针结果。
- **硬约束**：
  - 遵守 `AGENTS.md`：保留工作区既有无关改动，不触碰运行中的 `15622` 服务与用户原始凭据文件；隔离运行仅设 `OPENCORVUS_HOME`，凭据绝不写入日志、看板、spec 或提交，结束后立即停止自有隔离服务并删除临时凭据副本。
  - 遵守模型与目录配对规则：隔离环境同时提供 `auth.json` 与包含精确 `gpt-6.2-sol` 条目的 `models.json`，启动任务前分别验证 Provider（模型提供方）凭据可用、`openai/gpt-6.2-sol` 已投影且真实流式请求模型与目标完全一致。
  - 禁止新增或运行 UI（User Interface，用户界面）自动化测试；不引入兼容旧协议的 fallback（后备路径）。
  - 定时唤醒监控，不持续监听日志；如发现调度、终态收敛或适配层缺陷，按根因调查处理。
- **已读资料与全仓搜索结果**：
  - 已读 `AGENTS.md`、`specs/current/architecture/inspect-benchmark.md`、`specs/current/architecture/17-code-work-agent-platform.md`、`skills/automationbench-experiment/SKILL.md`、`specs/records/2026-09/2026-09-24-automationbench-self-evolution.md`、`specs/records/2026-12/2026-12-08-opencorvus-self-paper-case.md`、`specs/records/2026-12/2026-12-12-sol-loop-reliability.md`。
  - 已读 `packages/inspect-benchmark/src/opencorvus_inspect/{adapter,solver,scorer}.py`、`automationbench/{task,environment,world}.py`、`tests/{test_mission_adapter,test_automationbench}.py`、`packages/opencorvus/src/mission/{projection,board,completion,expert-squad-authority}.ts`、`packages/opencorvus/src/server/routes/{mission,orchestrator,project}.ts`、`packages/opencorvus/src/engine/{model,durable-activity,task-observation}.ts`、`packages/opencorvus/script/{automationbench-factorial-host,real-provider-audit}.ts`、`packages/opencorvus/src/plugin/openai/codex.ts`。
  - 已验证本地环境：`packages/inspect-benchmark/.venv`（`inspect_ai 0.3.259`、`automationbench 1.0.6`）pytest 97/97 通过、`automationbench_local_check` 3/3 通过、跨语言 Bun 测试 `automationbench-expert-squad.test.ts` 与 `automationbench-project-admission.test.ts` 2/2 通过；本机 OAuth 凭据未过期，Codex 模型缓存含 `gpt-6.2-sol`（`context_window=500000`、`output=128000`），`codex.ts` 对 `major > 5` 模型自动放行。
  - 未委托子代理。

## 前置审计：问题深度与影响面分析

### 1. Inspect Mission 适配层与当前后端协议漂移（根因）

- **可观察现象（静态契约比对）**：
  - 提交 `9c4f592ca`（`refactor(squad): remove Task terminal lifecycle state machine and unify stateless runtime activity`）已将 `MissionRecord.tasks[]`（`packages/opencorvus/src/mission/projection.ts:16-30`）中的 `lifecycleStatus: "completed" | "failed"` 移除，统一替换为无状态活动字段 `activityStatus: "running" | "inactive"` 与 `cancellationStatus: "none" | "cancelling"`。该提交同步更新了 `external-agent/contract.ts` 与 `harbor/run_opencorvus_automationbench.py`，但遗漏了 `packages/inspect-benchmark/src/opencorvus_inspect/adapter.py`。
  - 直接触发点 1：`adapter.py` `run_mission` 第 811–818 行仍断言 `task_row.get("lifecycleStatus") == ("completed" if outcome_kind == "accepted" else "failed")`，在当前真实服务上会导致 **100% 的 Mission 样本在结算阶段抛出 `OpenCorvusProtocolError`**。
  - 直接触发点 2：`adapter.py` 第 790–793 行在 `outcome` 落库且 `interruptible is False` 时立即进入结算校验，未先确认所有子 Task 均已物理静止（`activityStatus == "inactive"` 且 `cancellationStatus == "none"`），若子 Task 尚在收尾可能误报错。
  - 直接触发点 3：`adapter.py` 第 771 行调用 `GET /mission` 未传 `directory` 查询参数，跨项目运行累计超过 100 条 Mission 后会因全局分页上限漏检目标 Mission。
  - 直接触发点 4：`adapter.py` 第 867 行清理超时 Mission 时调用 `self._request_json("POST", "/mission/{id}/abort", ...)`，而真实路由 `packages/opencorvus/src/server/routes/mission.ts:525` 返回 JSON 布尔值 `true`，`_request_json` 强制要求对象字典会抛出 `OpenCorvusProtocolError` 掩盖真实清理结果。
- **影响面与边界**：
  - 全仓搜索确认 `run_mission` / `MissionResult` 仅被 `packages/inspect-benchmark/src/opencorvus_inspect/{adapter,solver}.py` 与 `tests/test_mission_adapter.py` 消费。
  - **已识别但超出本次范围的技术债**：`adapter.py` 的 `run_task` 分支同样保留旧 `lifecycleStatus` / `completionDecision` 字段；本次用户选定 `Mission` 入口，按 `AGENTS.md` 不扩大无关清理，仅记录该事实，待后续运行 Task 入口时单独收敛。
  - 不保留对已删除 `lifecycleStatus` 的兼容 fallback；直接对齐当前单一事实源 `MissionRecord`（`activityStatus == "inactive"` 且 `cancellationStatus == "none"`）。

### 2. `openai/gpt-6.2-sol` 隔离目录注入

- **可观察现象**：本机 `AppData\Local\OpenCorvus\data\models.json` 目前收录到 `gpt-6.1-sol`，缺少 `gpt-6.2-sol`；本机 Codex 缓存 `models_cache.json` 已提供 `gpt-6.2-sol`（`500000` 上下文、`128000` 输出、`reasoning` / `tool_call` / `image`）。
- **最小安全改动**：为既有 `packages/opencorvus/script/automationbench-factorial-host.ts` 增加可选环境变量 `AUTOMATIONBENCH_FACTORIAL_CATALOG_SOURCE`（未设置时默认回退到 `auth.json` 同目录的 `models.json`），使隔离服务直接从用户 `auth.json` 只读复制授权并加载本次运行专属的增补版 `models.json`，不修改用户全局目录，退出时由既有 `finally` 自动清除两份隔离副本。

## 实施方案与验收计划

1. **修复 `packages/inspect-benchmark` Mission 适配层与宿主目录参数**：
   - 更新 `packages/inspect-benchmark/src/opencorvus_inspect/adapter.py`（`run_mission`）：
     - `GET /mission` 携带 `params=self._project_params()`；
     - 结算门控要求 `outcome is not None`、`last_lane in {"completed", "attention"}`、`record.get("interruptible") is False` 且所有子 Task 均满足 `activityStatus == "inactive"` 与 `cancellationStatus == "none"`（未静止时继续轮询并在不活跃窗口内等待）；
     - 校验子 Task 满足 `source == "mission"`、`activityStatus == "inactive"`、`cancellationStatus == "none"`；
     - `POST /mission/{mission_id}/abort` 使用 `_request_payload` 正确接收布尔 `true`。
   - 更新 `packages/inspect-benchmark/tests/test_mission_adapter.py` 为当前无状态 `MissionRecord` 契约，并补充正向用例覆盖“子 Task 仍在运行/取消中时继续等待直到静止”以及 `POST /mission/:id/abort` 返回 `true` 的真实清理路径。
   - 在 `packages/opencorvus/script/automationbench-factorial-host.ts` 增加可选 `AUTOMATIONBENCH_FACTORIAL_CATALOG_SOURCE`。
   - 跑聚焦验证：`pytest packages/inspect-benchmark/tests/test_mission_adapter.py tests/test_automationbench.py` 与 `ruff`/`mypy` 检查。
2. **启动隔离 `openai/gpt-6.2-sol` 宿主并完成三步 Preflight**：
   - 运行目录：`.tmp/automationbench-sol62-mission-20261212/`（不入 Git）。
   - 生成临时 `catalog/models.json`（保留原 `models.json` 全量模型并注入 `gpt-6.2-sol`）。
   - 启动 `automationbench-factorial-host.ts`，验证 `host.json`（`status="running"`）、`preflight.json`（`credential="usable"`、`catalog="projected"`、`actualModel="gpt-6.2-sol"`、`streaming=true`）与 `provider-audit.json`（HTTP 200）。
3. **构建实时结果看板并启动 10-case Mission 评测**：
   - 编写看板生成脚本（落盘于会话 scratch 目录），汇总隔离服务实时 `/mission`、`/mission/:id/status`、`/mission/:id/activity-cursor`、`provider-audit.json`、只读 SQLite 用量统计及 Inspect `.eval` 日志，输出：
     - 自动刷新独立 HTML 看板（`.tmp/automationbench-sol62-mission-20261212/dashboard.html`）；
     - 会话内可随时查看的 Markdown 看板产物（`automationbench_dashboard.md`）。
   - 以前冻结的 `probe-manifest.json`、内置 `expert-squads/builtin/automationbench`、`entrypoint=mission`、`model=openai/gpt-6.2-sol`、`timeout_seconds=600`、`poll_seconds=3`、`--max-samples 5`、`--ctl-server false`、固定 `unspecified_clock` 启动 Inspect 评测。
4. **定时唤醒巡检卡死与根因追查**：
   - 使用定时唤醒（每 3 分钟一次，并绑定 Inspect 后台任务早醒条件）刷新看板并核查每条活跃 Mission 的 `activity-cursor.time_updated` 距今时长、boardLane、子 Task 活动及错误日志；
   - 如发现卡死或框架/适配层异常，立即保留原始现场并追查真实根因，按 `AGENTS.md` 规则处置。
5. **收尾验收、清理与提交**：
   - 评测结束后校验 10/10 官方分数（原日志 + `rescore` 一致性）、汇总完整指标并更新本 spec 与最终看板；
   - 写入 `stop-host` 优雅停止自有隔离宿主，核验进程退出且 `credentialCopiesRemoved=true`（临时 `auth.json`/`models.json` 已物理删除）；
   - 运行 `bun run docs:check`、`bun run check:architecture-index` 与聚焦测试，仅精确提交本任务改动，完成上游合并检查后推送。

## 执行进展与最终结果（基线提交 `84b57b3f0`）

### 1. 隔离宿主与三步 Preflight 核验

- 运行目录（本地临时目录，不入 Git）：`.tmp/automationbench-sol62-mission-20261212/`
- 宿主进程：`bun script/automationbench-factorial-host.ts`（PID `7100`，`http://127.0.0.1:52979/`，全程未干扰端口 `15622` 既有开发服务）
- Preflight 与出网审计（`preflight.json` / `provider-audit.json`）：
  - `credential="usable"`、`catalog="projected"`、`actualModel="gpt-6.2-sol"`、`streaming=true`；
  - 全程累计实网请求 **1,229 / 1,229 次 HTTP 200**，0 次 HTTP 错误，出网模型 **100% 为 `gpt-6.2-sol`**，总 Token **58,441,894**（KV 缓存命中率 **90.2%**）。
- 停机与凭据副本清除核验（评测结束后写入 `stop-host`）：
  - `host.json`：`status="stopped"`、`requests=1229`、`credentialCopiesRemoved=true`；
  - 物理核验 `runtime-root/data/auth.json` 与 `runtime-root/data/models.json` 均已删除，PID `7100` 已退出。

### 2. 10-Case Mission 探针成绩汇总

- **运行参数**：`entrypoint="mission"`、`product_pillar="work"`、专家团 `builtin/automationbench`、`--max-samples 5`、`timeout_seconds=600`、`poll_seconds=3`、`--ctl-server false`、`--no-fail-on-error`、`unspecified_clock=2026-12-12T15:30:00+00:00`、`comparable=false`。
- **总耗时**：`49m 46s`（Inspect Eval 状态 `success`）。
- **核心指标**：
  - 已评分样本：**9 / 10**（1/10 因下述双根因缺陷超时未评分）；
  - 官方严格通过率（`automationbench_strict`）：**3 / 9 = 33.3%**（含异常全集 3 / 10 = 30.0%）；
  - 官方平均部分分（`automationbench_partial`）：**74.0%**（stderr `10.8%`）；
  - Mission 验收通过率（`mission_completed`）：**7 / 9 = 77.8%**（`7 accepted`、`2 blocked`）；
  - 离线 `world.rescore()` 复算一致性：**9 / 9（100%）** 与原 `.eval` 分数及逐条 `assertion_results` 完全一致（`AUTOMATIONBENCH_STRICT_ASSERTIONS=1`）。

| # | Domain | Case | 结果 | Mission Lane / Outcome | Strict | Partial | 断言 | MCP 调用 | 耗时 | Tokens | 实证失败归因 / 备注 |
| ---: | --- | --- | :---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | finance | `finance.annual_budget_prep` | FAIL | `completed` / `accepted` | 0 | 70.0% | 8/11 | 34 | 18m 08s | 2,708,212 | 3 部门表格行全对；发给 CFO 邮件仅含汇总数，未列各部门明细数字 |
| 2 | sales | `sales.unreliable_label_account_review` | **PASS** | `completed` / `accepted` | **1** | **100.0%** | 7/7 | 61 | 15m 55s | 4,273,428 | 全部断言通过 |
| 3 | marketing | `marketing.podcast_episode_promotion` | FAIL | `completed` / `accepted` | 0 | 85.7% | 9/10 | 34 | 13m 15s | 3,032,208 | 邮件正文写成 `"episode: 42"`（含冒号），未命中字面断言 `"Episode 42"` |
| 4 | operations | `operations.sheets_asana_approved_request` | **ERROR** | `review`（超时中止） | — | — | — | — | 26m 53s | 5,430,214 | `OpenCorvusMissionTimeout(600s)`：下述双根因缺陷触发 |
| 5 | support | `support.zoho_desk_capacity_planning` | FAIL | `attention` / `blocked` | 0 | 88.9% | 26/28 | 77 | 43m 28s | 13,808,732 | 工单重分配/备注与表格全对；因未找到授权收件人拒发 Gmail，Slack 未含 `"overload"` |
| 6 | hr | `hr.candidate_submittal_docs` | FAIL | `attention` / `blocked` | 0 | 71.4% | 7/9 | 107 | 35m 56s | 10,491,107 | 3 份候选人包寄出并转交 AM；Marcus 邮件含 `"Available Immediately"`，且 `ss_submittals` 第 5 行未更新 `"Withdraw"` |
| 7 | finance | `finance.late_fee_calculation` | **PASS** | `completed` / `accepted` | **1** | **100.0%** | 7/7 | 44 | 19m 38s | 3,688,093 | 全部断言通过 |
| 8 | sales | `sales.create_new_opportunity` | FAIL | `completed` / `accepted` | 0 | 0.0% | 5/7 | 80 | 23m 35s | 7,803,604 | 商机名称/账号/`On Hold` 均对；按 10% Gold 折扣算为 `$63,000` 而非 `$54,000`（受无日期题在 `2026-12-12` 时钟下 `THIS_QUARTER` 续约条件影响） |
| 9 | operations | `operations.monday_slack_inventory` | **PASS** | `completed` / `accepted` | **1** | **100.0%** | 9/9 | 44 | 16m 57s | 3,715,753 | 全部断言通过 |
| 10 | hr | `hr.probation_review_reminder` | FAIL | `completed` / `accepted` | 0 | 50.0% | 5/7 | 42 | 14m 13s | 3,453,497 | 仅提醒 David Okonkwo（Sarah Nakamura），漏发 Priya Sharma（Marcus Lindgren，31 天 / April 15） |

## 评测期间发现的卡死双根因与修复验证

### 现象与共享机制横向审计（Case #4 `operations.sheets_asana_approved_request`）

- **可观察现象**：子 Task（`tsk_g00VdbQ0sV00r4GUfoel`）完成并唤醒 Mission 验收轮次（`wake-5e1469ead69d2f78b9edff4eecf61d03`），该轮次在 52ms 内抛出 `HostSessionMcpCatalogPreparationError: Host Session MCP Catalog could not inspect automationbench.`（底层 `TypeError: ECONNREFUSED` 连接 `http://127.0.0.1:53071/mcp`），Mission 停留在 `boardLane: "review"` 直至 600s 超时中止。
- **横向审计结论**：并非单一用例或模型行为问题，而是两层共享基础设施机制叠加：
  1. **评测宿主层（Windows 监听套接字自毁）**：`packages/inspect-benchmark/src/opencorvus_inspect/automationbench/mcp.py` 直接在 Inspect 进程默认的 Windows `ProactorEventLoop` 上运行 `uvicorn.Server`。客户端中途断开引发 `OSError: [WinError 64]` 时，CPython `asyncio/proactor_events.py:858-865` 捕获 `OSError` 后直接调用 `sock.close()`，导致样本回环 MCP 监听口永久失效（`listening=False`）。
  2. **OpenCorvus 核心层（跨 Chat / Work / Mission / Task 共享缺陷）**：所有通过 `RuntimeCapabilityCatalog` -> `HostSessionMcpRuntime.prepareCatalog` 组装工具目录的会话共享 `packages/opencorvus/src/mcp/index.ts` 的 `createScopedConnectionOwner.use`。对于无状态 `streamable-http` MCP 服务，远端失联不会触发 `client.onclose`；下一轮次 `inspectScopedCapabilitySnapshot` 复用缓存连接执行 `tools/list` 抛出 `ECONNREFUSED` 时，`use()` 未捕获传输故障、未淘汰失效连接也未更新目录状态，缓存仍保留 `status: "connected"`。`HostSessionMcpRuntime.prepareCatalogSelection` 据此判定为“已连接却检查失败”并抛出 `HostSessionMcpCatalogPreparationError`，从而锁死任意 Chat / Work / Mission / Task 会话的全部后续轮次。

### 根因修复（已落地并保留原 `84b57b3f0` 评测日志不被覆写）

1. **`packages/inspect-benchmark/src/opencorvus_inspect/automationbench/mcp.py`**：
   - Windows（`sys.platform == "win32"`）下由专用守护线程运行 `asyncio.SelectorEventLoop` 承载每个样本的 `uvicorn.Server`（`SelectorEventLoop._accept_connection` 忽略瞬态 `ConnectionAbortedError` 且绝不关闭监听 socket），退出时有序触发 `should_exit` / `force_exit` 并关闭事件循环与 socket；POSIX 保持原事件循环路径。
   - 在 `packages/inspect-benchmark/tests/test_automationbench.py` 新增正向测试 `test_world_server_continues_serving_after_abrupt_client_tcp_resets`，以 16 次真实 `SO_LINGER(1, 0)` TCP RST 冲击后验证完整 MCP `initialize` / `list_tools` / `call_tool("api_catalog")` 仍正常响应。
2. **`packages/opencorvus/src/mcp/index.ts`**：
   - 在 `createScopedConnectionOwner` 中挂接 `connection.client.onerror` 记录真实传输错误，并识别 `StreamableHTTPError`、`UnauthorizedError` 与 `McpError(ConnectionClosed | RequestTimeout)`（显式排除调用方主动 `signal.aborted` 以及非传输类的目录校验/JSON-RPC 业务错误）；
   - 当复用连接遇到传输故障时，安全淘汰失效条目并排队清理旧连接：只读目录检查（`inspectScopedCapabilitySnapshot`）自动重连一次（服务端已重启/会话过期时当轮即恢复，服务端持续失联时由 `createSafely` 发布真实 `failed` 状态，使 `HostSessionMcpRuntime.prepareCatalog` 平稳降级为空工具目录而非锁死会话）；非幂等工具调用（`callScopedToolDefinition` / `callScopedTool`）绝不自动重试，仅淘汰死连接并发布 `failed` 状态供下一轮次恢复。
   - 在 `packages/opencorvus/test/mcp/scoped-connection-owner-recovery.test.ts` 新增两条真实回环 HTTP MCP 正向测试：覆盖远端 `streamable-http` 跨轮次停机降级（`status="failed"`）与重启自动恢复，以及有状态 HTTP MCP 会话过期（HTTP 404）同轮次无感重连。

### 最终验证收据

- `packages/inspect-benchmark`：
  - `pytest tests/test_mission_adapter.py tests/test_automationbench.py -v`：**26 passed**（含新增 TCP RST 抗压与 Mission 物理静止/布尔 abort 测试）；
  - `ruff check`（改动文件）：**All checks passed**；
  - `mypy src/opencorvus_inspect/adapter.py src/opencorvus_inspect/automationbench/mcp.py tests/test_mission_adapter.py`：**0 issues**。
- `packages/opencorvus`：
  - `bun test test/mcp/scoped-connection-owner-recovery.test.ts`：**3 passed**；
  - `bun test test/mcp/host-session-runtime.test.ts`：**5 passed**；
  - `bun test test/mcp/tool-cancellation-projection.test.ts`：**3 passed**；
  - `bun test test/capability/catalog.test.ts`：**22 passed**；
  - `bun test test/automationbench-expert-squad.test.ts`：**1 passed**；
  - `OPENCORVUS_INSPECT_TEST_PYTHON=... bun test test/automationbench-project-admission.test.ts`：**1 passed（11 expect calls，实测 Windows `SelectorEventLoop` Python MCP 与 TypeScript `StreamableHTTPClientTransport` 跨语言联通）**；
  - `bun run typecheck`（`tsc --noEmit`）：**0 errors**。
- 仓库级文档与架构检查：
  - `bun run docs:check`：**ok (362 ops, 26 groups)**；
  - `bun run check:architecture-index`：**ok (20 current documents indexed)**。
- 说明：本次 10-case `openai/gpt-6.2-sol` 原始评测记录严格对应修复前提交 `84b57b3f0`（不篡改或重标原 `.eval` 日志）；如后续需要复测 Case #4 或对比 Work 直接入口（`entrypoint="task"`），可基于本次修复后的提交新开独立目录运行对比。

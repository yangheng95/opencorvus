# 02 — 数据面

> 对应代码：`src/engine/engine.sql.ts` · `src/session/session.sql.ts` · `src/trace/` ·
> `src/bus/` · `src/decision-log/` · `src/storage/` · `src/workspace/workspace.sql.ts` ·
> `src/control/control.sql.ts`

## 时间字符串的持久合同

安装生成元数据、交互时间线与演进证据的日期时间由util包的`isoDateTimeSchema`
统一声明。ISO（International Organization for Standardization，国际标准化组织）8601
分钟、秒和分数秒精度均保留输入字符串；安装元数据和时间线允许带冒号时区偏移，
演进证据保持UTC（Coordinated Universal Time，协调世界时）边界。
这些精度由Zod公开schema显式组成，避免依赖默认精度变化收紧已持久化值的读取。
读取不会补秒、改写元数据或升级数据库；OpenAPI与SDK由同一声明生成。

## Tool 完整结果与 Source 提交

历史 v16 压力剪枝表 `tool_context_pruning` 已随 `OCV2` 基线重建物理退场；上下文压力直接进入可见流式摘要，不再维护重写决策表或在读取每个 `ToolPart` 时查询空表。

`persistMessageSources` 在同一 SQLite immediate transaction 内验证真实 Session/Message
归属，按本批来源编号读取候选 Source Parts，并按 `(type, sourceId)` 去重写入整批来源。
`MessageStore.sourcePartsInTransaction` 复用规范 Part 校验，未指定编号时读取该消息全部来源。
工具结算已校验所属消息，来源为空时直接提交其余结果。
来源身份算法只有 Session canonical writer 一份；`source-persistence` 公开 helper 委托它。
`Session.persistCompletedToolResult` 在同一事务提交 Tool outcome、行内产物 display、
去重 Source 与事件 outbox，完整提交后处理器才退休本地调用。事件消费者可读取完整结果。

工具伴随的 Source/interactive-artifact Part 记录 `toolPartID`，应用与 SQLite 同时验证
它引用同 Message 的真实 Tool request 和 completed outcome。只有该复合 writer 可晚到结算
已接受调用的伴随结果，包括已完成助手或 Task activation 已释放的恢复；普通新 Part、
独立 Provider Source 和历史内容仍遵循原不可变/activation 合同。fork 将绑定重映射到新 Tool。

成功 Permission receipt 通过精确 Project/Session/Message/call/Tool 身份与唯一 attempt 的
`execution_succeeded` 配对读取；缺失配对或多成功结果给明确完整性错误。处理器错误收敛与
共享 Session 中断恢复先用原 receipt 物化输出、附件、display 和 Source，经同一复合 writer
提交；恢复不再次执行工具，也不伪造助手成功。Full access continuation 已退休仍可恢复。

进程关闭先向本进程持有的会话请求取消。每个执行器完成清理后、发布该输入的取消结果和允许复用之前，
按取消回执中的会话与输入编号读取仍缺少结果的工具请求。已有成功回执的请求按上述规则恢复，
其余未完成请求写入中断结果。其他输入的工具由各自的执行轮次处理。

工具原始正文保存在行内结果或权限回执中。处理器在结算时将实际追加的系统提醒、日期和技能目录按原顺序写入工具结果元数据的宿主保留键 `session_tool_notice_v1`。原始工具返回值中的同名键及 `session_tool_raw_output_chars_v1` 在归一化时移除。工具请求的 input 是执行与恢复对账的原始参数，允许包含源码中的数据网址字面量。正常写入和导入均对普通分片、请求的其余字段与结算数据执行相同的内嵌数据校验，工具产出的二进制由附件存储物化。工具分片投影和本轮流式返回共用 `visibleToolResult`，只展开一次提示并在已展开元数据中以宿主保留键 `session_tool_raw_output_chars_v1` 记录原始正文字符边界；消费已投影工具分片结构化 JSON 回执或重放原始输出的宿主侧权威模块统一经 `rawToolResultOutput` 读取原始正文，界面、模型上下文与压缩继续读取含提示的完整可见文本。导出重放记录时保留正文和元数据（重绑截断输出路径时保持原始正文边界），导入后仍经同一投影。分支复制已展开的可见分片与原始边界元数据。产物溯源继续读取原始结果。

注册表与 MCP 的直接调用和流式调用均保存工具执行前钩子收到的原始请求。钩子在独立副本上修改参数，权限判定与工具执行使用同一份修改结果。审批恢复从原请求重新经过钩子，并按当前有效输入重新核对原授权身份。

当前触发器纳入版本1基线；后续变更经下述版本化迁移更新，完成校验后才进入业务恢复。

权限恢复的 Message 收尾使用 `Session.completeRecoveredToolMessage`，在单一写事务中
验证现有 Prompt generation，并重读全部 Tool/Provider 请求结果；未结束的 Tool 保持
Message 开放，终态重放保留原 completed 时间。各 Tool 的 park/handoff 共同决定后续
行为，已死亡 Provider 的 aborted 事实与助手错误保持真实。`retireMessageContinuations`
以完成 Message 和规范 Tool outcome 为退休依据；成功 Tool 与 Message 完成之间的
进程退出不会移除启动恢复入口。权限请求首写与身份检查同事务，读取按 request identity
而非 requested 事件条数计数。Mission 的中断归属仍由正式 process-recovery 协议结算。

正常完成、silent 写入、bundle、atomic/import 与不可变完成 payload 的相同重放，均在
唯一 `upsertMessageRow` 内复用该退休 writer。原 Message 和真实 Session 的 Project
共同确定候选，不依赖当前环境 Project。Message、退休事实与原发布 outbox 同事务；
退休写入错误、复合 Part 或 completion callback 错误均回滚本次外层写入，此前已提交
的真实 Tool/result 保持。恢复入口继续处理历史完成消息，不注册后提交扫描或新队列。
原 stale/superseded 错误与退休写错误同时出现时，AggregateError 保留两项原始原因；
逐请求恢复隔离保持，日志的 retired 读取真实账本，诊断读取失败明确为 unknown。

## 事件投递的数据库提交

进程内临时投影可在注册时声明事件范围。直接发布和持久发布使用同一匹配条件，
仅为实际匹配的订阅建立投递请求、租约及回执。持久订阅仍按原身份参与恢复。
未匹配任何目标的阶段仍写入阶段完成回执。既有订阅失效时仍按原规则结算，
业务来源、真实副作用和重试证据按各自的生命周期保留。第 20 版对可重建的成功投影单独规定保留期。

### 第 20 版的实时投影与保留期

事件定义声明投影能否从业务表重建。Session 事务写入的普通助手消息创建、消息更新、片段更新和
会话信息更新，在没有因果来源、精确重放身份、需要保留的根会话移交证据或匹配的持久订阅时，
只在事务提交后将原事件交给本地订阅。用户输入创建仍需持久接收，移动和删除保留原始证据。
调度器用与正常接收相同的当前定义分页、单次完成状态、类型通配和属性匹配来判断需求。
持久发布的空接收仍会冻结原始 Fire 集合。对端恢复、执行闭包、权限和问答继续以其原业务事实为准。

跨进程变化由 `session_peer_change` 在原事务更新。项目、代次、会话、写入进程和变化种类组成
唯一身份，递增序号与最近的不同消息边界支持合并。读者只跟踪新序号并排除本进程，错过不同消息时
从原会话刷新。该表不存正文，也不依赖清理后可能消失的投递行号。物理连接更换使旧读者失效。
项目记忆通知仍使用原 outbox 游标，保留最大行号及全部通知来源。

仅 `bus_retirable_projection` 中的普通消息创建、更新、片段更新和会话更新可在六小时后退休。
第 19 版历史按自动生成的随机编号命名空间识别，第 20 版额外记录保留分类。
必须有原项目代次和三个完整阶段，全部请求已成功且超过保留期。保留含因果来源、失败或重试、
其他持久订阅、已触发 Event 任务或尚在保留期内的租约。非 Bus 租约不属于此清理。
在写锁内重验条件后，`bus_projection_retirement` 命令触发器按完整投递键清理对应授权、租约、
空调度接收、请求、回执和来源。命令本身在同一语句内退休。禁止独立删除受保护事实。
历史查询仍按原格式读取保留的事实，已退休的来源返回原有的未找到错误。
清理不改变用户消息、片段、工具记录、附件或任务产物。

Bus的投递请求注册、control lease取得、成功/失败receipt加lease释放及phase receipt，
通过唯一`bus/delivery-transaction`提交原语在每个事件循环轮次合并最多256份同步数据库写入。
每份写入用当前Database savepoint隔离输入/租约错误；数据库不可用则整批回滚。
调用者只有在真实commit/rollback后才收到Promise结果，普通subscriber回调在事务外。
已存在的publication reservation与Project activity拥有排队和提交的完整生命周期，
outbox及规范receipt/lease仍是唯一持久事实，重试和重启读取原occurrence，不另建投递状态。
该有界队列只减少物理提交并让出事件循环，不改变事件内容、phase顺序或SQLite持久化配置。

同步数据库effect使用`Bus.subscribeInTransaction`，由原delivery的Instance上下文直接
进入`Database.immediateTransaction`，将effect、原success receipt和精确lease释放一起
提交；不进入上述跨Project批量队列。通知通过`Database.effect`在commit后发出。异步返回
映射明确同步合同错误；临时`Bus.publish`映射`BUS_DURABLE_PUBLICATION_REQUIRED`，不能
执行无持久收据的SQL effect。同一durable ID和callback更改普通/事务模式返回原订阅身份
冲突。外部、异步副作用仍使用普通Bus接口及其原occurrence幂等合同。

Bus source的Project ID、原目录、事件正文与Project generation共同确定不可重绑的来源；
普通exact与事务exact共用同一个source writer。取得delivery lease时在同一writer重验
terminal receipt，避免原成功后被排队的另一owner再次进入callback。同步effect、异步
effect前和success提交均验证原generation；共享receipt batch只读数据库authority，
不能借batch调度者的Instance代替原delivery上下文。冷恢复在原Project当前注册目录进入
其生命周期，当前Instance不符不等同于原Project已退休。

未完成旧来源由真实host owner verifier写自己的ignored处置：`owner_unresolved`或
`owner_retired`，即使原source在delivery注册前中断也有实际校验回执；原callback成功、
ignored与phase历史均不改写。`GET /global/publication`及`/global/publication/source`
在Project删除或phase完成后仍可读保留来源的原owner、原始JSON字节、delivery/attempt/phase及
lease/grant事实。正文按4096原字节base64分页，来源与事实每页最多64条，不重序列化正文。

## SQLite 回写与连接生命周期

SQLite的周期回写由成功初始化的物理连接统一拥有：同一个不保活进程的定时器在每个
PASSIVE checkpoint工作线程真实退出后间隔1秒再次执行，代替提交内1000页阈值，连续业务写入不重置计时。
WAL/NORMAL同步级别与业务事务原子性保持；它不承诺每次提交抗掉电，也不保证WAL硬性尺寸上限。
每轮工作线程只打开已有数据库，执行到期的有限清理、回写、退休 statement 并严格关闭连接。
同一线程在回写前每轮最多检查 64 个来源，有空闲页时执行 `PRAGMA incremental_vacuum(128)`。
扫描位置只用于分摊工作，连接重开从头开始。扫描结束且无空闲页时一分钟后复查。
主连接使用 16 MiB 页面缓存目标，关闭文件内存映射。内嵌入口同时用于源码和编译产物。
回写线程使用调度它的物理连接所打开的文件名。即使在另一个异步运行根中恢复入场，回写及其错误归属仍跟随原连接。
工作线程保持进程存活至真实exit。同步关闭/重置、TRUNCATE/VACUUM先取得在途线程的SQLite资源释放回执，
再执行原操作；60秒仍无法确认释放时报明确错误并保留owner，不能删除或重开文件。资源释放不代替线程exit。
周期从排程开始登记到现有RuntimeExecutionSettlement的`database_checkpoint`类别。Server统一关闭新入场，
取消尚未启动的定时器并等待已运行线程实际退出；不以显式process.exit代替结算。rollback恢复周期，
已提交handoff后的新授权Database访问可恢复同一物理连接的周期；当前关闭阶段拒绝该入场。
关闭成功后清理定时器，不可用连接退休周期任务。定时器脱离已关闭的数据库调用上下文，旧回调按实际
SQLite句柄和回写job确认归属；不产生业务消息、额外进程、业务写入或第二套持久化状态。
PASSIVE的busy/部分进度在下次周期继续；非暂态回写错误进入现有DatabaseUnavailableError，
真实SQLite错误码保留，非SQLite错误为`SQLITE_CHECKPOINT_FAILED`，操作为`Database.checkpoint`。

## 数据库基线纪元（`OCV2`）、轻量增量迁移与可重建派生索引

- **干净基线纪元 `OCV2`**：自当前基线起，数据库以 SQLite 原生头部 `PRAGMA application_id = 0x4F435632`（`"OCV2"`）标识纪元，`PRAGMA user_version` 标识纪元内的版本。唯一注册表位于 `src/storage/migrations/index.ts`，版本 1 的 `OCV2_BASELINE_DDL` 保留原始建库结构，历史 v1..v21 迁移快照已全部退役。后续结构演进通过 `SchemaMigration.sql` 轻量增量 SQL（或可选声明式 `ddl` 表重建）追加连续版本；`check:database-migrations` 在内存 SQLite 中从基线版本 1 按序重放全部增量版本，并与直接执行当前 `SCHEMA_DDL` 的对象形状逐项比对，不依赖可变源码摘要。
- **OCV2 第 2 版**为消息增加部分表达式索引 `message_activation_idx`，只索引 `json_extract(data, '$.activationID') IS NOT NULL` 的记录。新库的 `SCHEMA_DDL` 与第 1 版升级共用建索引语句。任务恢复按执行编号跨会话核对全部候选，保留冲突事实、原顺序及项目归属校验。首次升级在现有独占备份事务内扫描消息建索引，原表与行号保持不变。
- **OCV2 第 3 版**对 `session_prompt_owner` 原表增加 `inbox_wake_seq`。该列仅标记当前持有代次获准唤醒时的队列序号，不改变持有代次或进程身份。历史行和普通持有者从 0 开始。由明确唤醒启动的队列执行者在取得持有权时登记本次请求的队列序号，旧代次的序号不继承。旧输入与事件原样保留。第 1 版基线不含该列，新库和升级共用同一增量语句。
- **OCV2 第 4 版**对 `session_prompt_owner` 增加 `inbox_closing`。旧行默认未关闭，既有游标、进程身份和消息保留。关闭时将该代次的旧唤醒序号清零，关闭后的显式请求仍写入原列。按代次删除持有者并同时读出关闭状态和序号，避免先读后删漏掉其他进程已提交的请求。
- **旧纪元归档重建**。仅当 `application_id = 0` 且存在用户对象或 `user_version > 0` 时识别为旧库。文件库在独占保护下先发布可独立读取的 `legacy-backups/<name>.legacy-v<from>.<ts>.<uuid>.sqlite`，重新进入写事务核验版本，再按当前 `SCHEMA_DDL` 原地重建。旧行保留在归档中，新库从空数据开始。重建回执记录 `action: "rebuilt"`、`legacyVersion` 和 `backupPath`。已有 `OCV2` 业务行随版本增量迁移。未知纪元、缺少基线或版本超前时返回明确错误并保留原库。
- **声明式可重建派生索引注册表（`src/storage/derived-index.ts`）** 统一声明 `memory_fts`、`conversation_user_fts`、`memory_rollout_fts` 及关联触发器的归属。`database_derived_index.definition_version` 记录定义版本。协调同时检查物理虚拟表与定义记录，缺表或记录缺失、过期时从权威行回填。与受管名称冲突的普通表属于权威漂移，禁止覆盖。

- **OCV2 第 6 版**增加部分表达式索引 `permission_auto_reply_idx`，仅收录 `permission.replied` 中 `autoReply` 为布尔真的发布。任务交互按项目和请求编号查找来源，再核对会话、决定与操作方。历史授权、发布内容和交互编号均原样保留。新建与升级使用同一条建索引语句。
- **OCV2 第 7 版**为 `session_inbox_item` 追加可空文本列 `variant`，保存用户指定的模型变体。原有记录保留空值，按准入时的默认规则处理。模型标识和变体可以分别省略，队列事件及历史消息保持原样。
- **OCV2 第 8 版**新增跨会话渐进式记忆事实表 `memory_rollout_summary`（按 `session_id` 主键与 `project_id` 级联归属保存单会话蒸馏摘要、租约水位与 `usage_count` 引用计数，附带删除后清理 `memory_rollout_fts` 触发器）、全局用户偏好表 `global_user_memory` 与显式全局偏好笔记表 `global_user_memory_note`。新表在 `ddl.ts` 通过 `incrementalTables` 与版本 1 基线隔离，新建与存量 `OCV2` 数据库升级共用同一增量 DDL。

- **OCV2 第 9 版**增加部分索引 `message_pending_delivery_idx`，仅按会话索引 `pendingDelivery` 标记为真的消息。待机判断和快照计数继续核对用户角色与原件归属，历史副本即使携带标记也不计入。输入完成交付或撤销时由原消息更新自动维护索引。新库和原地升级共用建索引语句，升级在备份后扫描已有消息一次，保留原行号和正文。

- **OCV2 第 10 版**在备份后的升级事务内补齐已接受到期唤醒的任务等待结算。仅当项目、任务、执行轮次、创建输入与接收顺序、等待编号、唤醒编号及到期时间全部匹配，且接收时间已达期限时，才按原接收时间追加缺少的 `due_ingress_accepted`。原始消息、等待、接收和已存在的结算全部保留。新库沿用原有表结构。运行时由接收事务写入结算，重开无需重新派发。

- **OCV2 第 11 版**在备份后的升级事务内替换任务入口结清凭证的写入触发器。已完成的 `wait` 仅在工具结果元数据中的 `opencorvusToolResultControl` 恰为 `{"kind":"immediate_park"}` 时构成等待决策。引用的证据和同轮其他工具共用这一判定。取消的等待仍保留工具回执，后续有效决策或最终回复可正常结清。升级保留全部既有凭证、请求、结果和等待登记，重开时不重新执行。

- **OCV2 第 12 版**在备份后的升级事务内为未删除会话当前处于激活意图的 Chat 和 Mission 目标追加回复顺序边界。以修订编号关联 `session_control`，只记录会话序号关系，目标状态仍由原协议事件投影。旧库缺少同毫秒跨日志先后证据，从首个完成时间大于或等于修订时间的助手回执起保留原有退避语义。新修订直接使用事务中已观察的助手序号。原事件和用户数据保持不变。

- **OCV2 第 13 版**在备份后为任务入口的 `source_id` 和协议事件非空的 `json_extract(payload, '$.inputMessageID')` 建立查询索引。输入冻结和分片写入按原条件识别来源，跨项目及轮次的归属检查保持不变。任务、执行轮次和序号上的唯一索引继续保证入口顺序，移除相同列顺序的普通索引。新库与升级共用定义，保留原事件和入口。

- **OCV2 第 14 版**新增欢迎页个性化快速启动建议缓存表 `welcome_suggestion_cache`（复合主键 `(scope_key, locale)`、`project_id` 外键级联删除、持久化预计算租约与失败退避水位，附带 `welcome_suggestion_project_idx` 项目索引）。新表在 `ddl.ts` 通过 `incrementalTables` 与版本 1 基线隔离，新建与存量 `OCV2` 数据库升级共用同一增量数据定义语言（Data Definition Language，DDL），既有会话、记忆与偏好数据保持原样。

- **OCV2 第 15 版**新增 Gateway 分层基因组自进化与自动技能沉淀所需的 5 张增量表：`rsi_genome_pointer`（全局与项目级 Git Commit 指针、帕累托前沿与日预算状态）、`rsi_genome_generation`（不可变演化代际谱系、Smoke Boot 状态、评测与 Critic 审查记录）、`rsi_friction_event`（零成本摩擦事件与聚类指纹）、`rsi_eval_capsule`（`hot` / `anchor_holdout` / `ood_holdout` 三桶物理隔离评测胶囊）及 `rsi_skill_telemetry`（沉淀技能调用率、胜率与生命周期遥测）。5 张表均通过 `incrementalTables` 与版本 1 基线隔离，新旧 `OCV2` 库升级共用 `RSI_GENOME_DDL`，不改动既有用户数据。

- **OCV2 第 16 版**为 `rsi_genome_generation` 增加非空默认文本列 `version_notes`（面向用户的版本变更说明），并新增第 6 张 RSI 持久化审计日志表 `rsi_audit_log`（附带 `rsi_audit_log_scope_time_idx` 与 `rsi_audit_log_action_time_idx` 索引，记录进化、技能沉淀、剪枝、晋升、手动与熔断回滚、策略/预算调整、资产编辑及定时巡检全量脱敏审计事实）。新增列与新增表分别通过 `incrementalColumns` 与 `incrementalTables` 与第 15 版隔离，新建库与从第 15 版无损升级共用 `RSI_AUDIT_AND_NOTES_DDL`，既有基因组谱系与用户数据完整保留。

- **OCV2 第 17 版**将第 15、16 版交付的物理定义冻结在 `storage/migrations/rsi-history-v15-v16.ts`。升级持有独占锁并保存备份后，在第 16 版之前核对开发库结构。提前写入的版本说明按原始行号、作用域与提交保存，删除提前创建的列，执行正式增量后逐行还原。未知结构返回 `SCHEMA_MIGRATION_REQUIRED` 及备份路径。

- **OCV2 第 18 版**在原事务及独占备份下执行 `rsi-evaluation-v18.ts`。第 17 版已使用独立物理定义。保留操作、激活、余额、用量、原始摩擦及其空轮次。旧胶囊和技能汇总分别原地改名为 `rsi_capsule_v16` 和 `rsi_skill_v16`。有输入和有效判据原文的旧样本以开发草案保留来源，公开历史未知，不能凭旧连续通过数进入留出集。旧汇总无法证明真实工具加载，不能折算为新贡献。
- `rsi_family` 固定任务家族所属桶，`rsi_capsule_revision` 保存修订及资格。一次 `rsi_evaluation_plan` 的 `rsi_plan_member` 固定双侧共同工作区和判据。每个 `rsi_capsule_run` 以计划、家族、侧别、重复序号和尝试序号去重。`rsi_budget_reservation.run_id` 将模型调用关联到实际运行。回放预留的报价同时绑定 `stepRoot`，由当前回放项目内会话的父子关系确定。预留事务按运行和执行根核算冻结步数，重复唤醒不能重新获得额度。判据、上下文和回执以库内序列化内容或确切持久对象身份保存，`rsi_evidence_edge` 关联操作与证据。
- `rsi_signal` 对项目、非空执行轮次、信号类型和指纹建立唯一约束。`rsi_skill_usage_event` 在完成工具结果事务中按会话和工具请求部件去重，关联实际生效作用域、激活、技能包及事件序号。终态事实和观察范围写入观察操作，时间戳仅用于统计。
- `rsi_pointer_v16` 封存旧预算、累计健康、审批与搜索历史。运行时通过新 `rsi_genome_pointer.active_id` 关联 `rsi_activation`，作用域内用 `rev` 防止回滚重入和策略变更覆盖。旧部署与出厂版本创建导入操作，旧审批失效。历史恢复点须有独立证据且对象可读。
- `rsi_operation` 按作用域和幂等键唯一。每次模型调用由 `rsi_budget_reservation` 按准入日记录整数微美元，`rsi_usage_link` 唯一关联 `provider_usage_event`。旧日支出转为期初余额，旧预留转为待确认金额。每个激活与执行轮次的健康结果保存在 `rsi_runtime_health_event`。审计正文仅存在 `rsi_audit_log`，`rsi_event` 提供自增顺序与操作关联。历史审计在迁移时按时间及编号确定初始序号，读取一律按事件序号翻页。
- **OCV2 第 19 版**追加可空的 `project.replay_run_id` 外键。仅当历史回放会话、运行、计划、工作树及独占关系一致时补录。启动、配置更新和普通列表只枚举正式项目。回放结束保留指向运行的证据，物化目录由运行所有者释放。
- **OCV2 第 21 版**只修正历史文件资格。已合格样本的校准运行若有同一回放项目的 `QuestionUnavailableError` 工具失败回执，将该修订转为隔离状态。原提问、产物、操作结论、运行与用量记录保留。未提供该回执的样本保持原状态。
- **OCV2 第 22 版**在 `storage/migrations/rsi-conversation-v22.ts` 中新增 `rsi_conversation_message` 表及按 `(correlation_id, seq)`、`(scope_key, time_updated)` 组织的索引，持久化同一 `correlation_id` 关联下网关进化流水线的真实参与者消息（用户确认/补充说明、自动巡检触发、网关分析 `curator`、方案提案 `proposer`、技能沉淀 `crystallizer`、真实只读检查 `tool_call`、回放评测 `evaluation`、独立审核 `critic` 与网关结果 `outcome`），支持实时流式增量更新与历史审计回溯；新建库与存量 `OCV2` 升级共用同一增量 DDL，原有表与数据原样保留，超过 180 天的终态历史对话记录由 RSI 留存维护按有限批次清理。

- **OCV2 第 23 版**在 `interactive_artifact` 增加可空的 `mcp_tool_call_id`。部分唯一索引 `interactive_artifact_mcp_call_idx` 仅约束调用编号非空的 `(message_id, mcp_tool_call_id)`。模型上下文协议（Model Context Protocol，MCP）应用首次发布时与显示 Part 同事务落库，重入时核对服务器、工具定义、授权和资源身份。工具结算与产物终态同事务提交，已确认终态不可逆。复制和 Rollout 重放保留调用编号，历史空值保持原样。升级在备份后删除已停用的 `memory_embedding` 表，保留 `memory_file`、`memory_chunk` 正文和 `memory_fts` 全文索引。第 1 版历史表和索引定义已独立冻结。
- **OCV2 第 24 版**由 `packages/opencorvus/src/storage/migrations/channel-delivery-v24.ts` 新建 `channel_delivery`，持久化每条渠道消息的分片和服务商回执。第 23 版及更早的已接收结果没有发送回执，迁移保留原记录，不据此补发。
  - 每个索引都以 `(project_id, project_generation)` 开头，隔离同一项目的不同代次。`channel_delivery_identity` 在此范围内以 `(occurrence, result_id, platform, channel, thread, ordinal)` 唯一标识一次执行结果的一个分片。`channel_delivery_pending` 按平台、状态和行号查找待处理项，`channel_delivery_order` 按平台、渠道、线程和行号维护顺序，`channel_delivery_reply` 按平台、渠道和服务商消息标识定位回复。
  - `pending` 尚无发送尝试和回执，`ambiguous` 已记录 `attempt`、尚无回执，`confirmed` 同时持有 `attempt` 与 `receipt`。仅已确认分片可记录可选的 `provider_id`。发送结果不明的分片与尚未尝试的分片必须分开处理。
- **OCV2 第 25 版**由 `packages/opencorvus/src/storage/migrations/incident-index-v25.ts` 新建 `engine_artifact_incident_idx`。仅对基础设施事件按任务、时间、标识和裁剪后的载荷建立 SQLite 表达式索引。建库和自动升级使用同一定义。SQLite 在写入、更新和删除事务内维护索引。看板直接读取这份投影，原始载荷和证据身份保留在产物表。已有数据库首次升级会执行备份和索引构建。
- **OCV2 第 26 版**（`rsi-convergence-scalability-v26.ts`）新增 `rsi_budget_resolution`，按 `(call_id, kind)` 唯一记录不确定费用结算和超支确认。另建范围、排队运行、方案成员修订和操作读取索引。
- **OCV2 第 27 版**（`rsi-receipts-v27.ts`）增加可空外键 `rsi_budget_resolution.priced_usage_id`，仅回填归属、服务商、模型和计价身份唯一匹配的历史系统回执。非空身份由部分唯一索引约束。插入触发器核对预留调用的操作范围、重复结算、既有用量关联和价格证据，更新与删除触发器保证记录只能追加。`rsi_conversation_revision` 按 `correlation_id` 汇总历史消息和非 `observe`、非 `import` 操作，后续由相应插入、更新触发器递增。
- **OCV2 第 28 版**（`artifact-space-v28.ts`）新增跨会话产物空间可重建派生索引表 `artifact_space_entry`（按 `project_id`、`session_id`、`task_id`、`message_id` 级联清理，仅保存展示元信息、封面缩略图 URL 与权威定位符，不复制正文 payload）、独立用户置顶表 `artifact_space_pin` 与声明式受管全文检索虚表 `artifact_space_fts`（注册于 `src/storage/derived-index.ts`，附带 `AFTER DELETE ON artifact_space_entry` 清理触发器）。升级事务与 `opencorvus db repair --rebuild-fts` 共用 `backfillArtifactSpaceSqlite` 确定性回填历史 `interactive_artifact`、`work_artifact_deliver`（合并预览、可编辑 Office 原件与封面缩略图为单一主记录，过滤校验回执与中间分页图）、助手 `FilePart`/工具附件（浏览器与桌面截屏单列 `screenshot` 类别）及 `engine_artifact` 传输信封声明资源；运行期在既有单写者事务内同步，排除回放项目和已逻辑删除的会话。分支副本仍以 `is_fork_copy = 1` 入索引，默认查询只返回 `is_fork_copy = 0` 的条目，显式开启 `includeForkCopies` 后才一并显示。
- **OCV2 第 29 版**（`artifact-space-coherence-v29.ts`）为 `artifact_space_entry` 增加可空的 `subtitle_metrics_json`，保存指标类型和数量，供客户端本地化显示。新增的 `artifact_space_change` 以 SQLite 自增主键 `revision` 为跨进程单调序号，记录项目、目录、可选条目、写入者和 `upserted / removed / pinned` 动作。写事务提交后才通知读者。删除条目时，`artifact_space_entry_retire_pin` 触发器按条目标识自动清除 `artifact_space_pin` 中的置顶记录。跨两版升级时，回填推迟到新列和触发器就绪后执行，保留有效置顶并清理孤立记录，随后重建受管的 `artifact_space_fts`。
- **OCV2 第 30 版**（`skill-baseline-canonical-v30.ts`）将 `session_event` 的 `skill_surface_baseline` 统一为 `baseline_entries`，每项保留名称与描述。历史记录只有名称时，迁移为描述为空字符串的条目。已有条目优先，移除冗余 `baseline_names`。读取时校验代理、工具和引用标识的一致性，保留事件序号与归属。
  - 项目身份收敛由 `project/identity-convergence.ts` 统一处理。条目迁入规范项目并更新工作目录，全文索引和置顶记录同步改用规范项目标识。重复项目的 `artifact_space_change` 行按通知缓存失效处理，既有修订号不重新分配。
- 第三阶段沿用第 18 版。元评测的两个后继代际由同一操作下的 `purpose=meta` 计划及冻结家族区分。行为精英档案根据完整计划、激活和逐调用费用派生。客户端以数据库实例、主体及订阅范围隔离 IndexedDB 收件箱，事务同时保存通知与扫描位置。它不决定部署状态。
- 长期保留激活、审批、回滚、最低审计信封、费用关联、验收结论和引用中的胶囊及判据。终态运行的非必要轨迹字段保留 30 天，已拒绝候选的调试字段保留 90 天，其余诊断详情保留 180 天。清理不删除事件序号。启动时核对临时回放目录与本库终态运行身份，只回收匹配的已结束工作区。

### Append-Only `session_event` 事件日志与事件驱动待机唤醒

同一会话的一批停止回执按输入顺序逐条保留。单条写入、批次写入和历史导入共用事务内的连续序号分配与分批写入。每批提交后通知该会话一次，订阅者从已交付的序号继续读取全部已提交事件。

- 一条已登记的消息由所属会话持有。普通写入、静默保存、消息包和结构化快照须核对会话、消息及片段的归属，已创建的答复保持角色和原接纳输入不变。只有专用任务投递事务可转交消息。已有会话的快照须保持原项目与父会话，分叉或事件记录导入由各自的复制入口重新分配身份。
- 用户消息新增正文、附件和上下文片段时，以事务内的写入顺序为准。规范读者按创建时间和片段标识升序读取。新片段时间至少为所属消息时间和同消息最近片段时间，两片段同毫秒且新标识会排在前面时才顺延一毫秒。预分配标识和时钟回拨均保持图文位置，重放、编辑已存片段沿用原顺序键。
- 同一片段重放先核对身份和顺序，再比较存储内容。对象字段次序不影响等价，数组顺序和字符串原文属于内容。已有助手草稿在原子提交完成状态前写入最后的文本及推理，普通消息包和快照共用该流程。工具结果来源和压缩检查点仍须通过各自的提交入口。快照导入保持静默。
- 会话片段变更按消息身份校验。已落库的工具请求及终态回执不能单独删除或改写。公开片段接口对正文与路径身份不符、不可变的消息、内容、工具请求和工具结果返回 400，沿用 `BadRequestError` 的 `error[].code` 与 `path` 标明原因和字段。缺失对象返回 404。相同的已完成工具回执可以幂等重放。删除获准删除的整条消息时，原有存储级联规则仍生效。
- **不可变纯追加事件流**：`session_event`（`SessionEventTable`，主键 `(session_id, seq)` 严格单调递增）随 `MessageTable`、`ToolPartRequestTable`、`ToolPartOutcomeTable`、`PartTable`（`compaction`）、`PermissionLedgerTable`（决策槽位提交与快路径决定，仅限存活未删除会话）与 `SessionControl` 在同一 SQLite 写事务内原子追加 `user_input`、`assistant_turn`、`tool_call`、`tool_result`、`compaction_checkpoint`、`permission_decision`、`session_control` 事实；触发器 `session_event_no_update`、`session_event_no_delete`（存活会话禁止单行删除，整会话删除仍级联）与 `deleted_session_event_no_insert` 强制保障不可变性。
- **JSONL Rollout 导出/导入、纯函数投影与双向 `HarnessProtocol` 事件流**：`src/session/event-log.ts`（`SessionEventLog`）提供 `exportJsonl` / `parseJsonl` / `importJsonl` 与纯函数投影 `projectSummary`、`projectTimeline`，支持离线调试、重放与审计。导出在同一读事务取得事件、消息和被展示分片引用的交互产物。纯事件列表按目标会话序号追加。完整历史的第一个事件携带同一来源的消息快照，目标必须没有消息和事件，已占用返回 `SessionRolloutImportError.target_not_empty`。快照结构或本地引用损坏返回 `invalid_bundle`，缺失覆盖对象按压缩完整性错误处理。向空会话导入完整历史时，普通分片与工具请求按同一条时间线分配新标识，工具结算沿用请求派生的标识。完整导入和分支在新请求之后、结算之前按原始时间与编号次序复制各条进度。进度与原请求、显式失败信息分别保留，运行中取最近进度，失败叠加终态元数据，成功以真实结果为准。较早记录没有提供的进度无法补造。复制的子进程观测仅用于历史展示，执行租约必须与当前工具分片和调用身份同时对应。消息父子关系、工具结果、检查点边界、失败锚点、复制证据的本地分片与裁剪回执使用目标会话中的引用。导入和分支共用摘要覆盖校验，只有与摘要时一致的分片及诊断才绑定为已覆盖，之后的变化保留给模型。覆盖对象缺失时整次导入回滚。原始证据来源、作者正文、工具返回值和外部调用标识原样保留。完整导出与导入需等待异步文件读写。逐行事件仍是第 1 版，首行的消息包为第 4 版，按原消息归属携带每份展示快照一次。正式截断输出按原件位置携带一份完整正文及完整性校验。导入时原路径仅用来匹配引用，目标任务或会话的存储目录和文件名由本地确定。重绑文件定位和生产预览的读取提示，保留历史正文和作者原文。文件分片、工具附件和产物引用的规范附件按地址携带一份经验证的字节，完整导出需按包含原件的敏感文件保管。导入用目标项目附件存储发布这些字节，按新消息重建工具、分片和产物绑定。第 4 版还按工具结构化快照携带已保存的原件、裁图和写入前后版本，包括可由进度重建的写入。读取、视觉检查、写入和脚本的这些记录按目标项目地址重绑，保留每个位置的文件名、区域与执行顺序。第 2、3 版原本未收集的工具快照仅重绑已有清单携带的字节，不能从一张裁图恢复遗失的整图。带 `origin=attachment` 的文件来源即使是原件的唯一引用也需要打包。导入从已核验原件恢复目标项目内的物理路径与引用身份，保留原始行列、摘录和标题。普通工作区文件来源保留历史定位。外部文件发布在即时写事务之前完成，提交时复核目标所属项目和空状态。在写入文件前完成字节、产物、消息归属、工具绑定和压缩覆盖校验。正常发布与导入共用原件的地址计算、媒体类型和产物内容校验。附件存储保留已完成发布的原件，文件发布后若数据库提交失败，重试可复用原件。归档字节不写入事件表。第 1、2 版消息包在内存中升级，缺少工具原件时仅从同一项目原会话中已核实的同一工具请求恢复。第 1 版依赖旧资源时还需要同项目的可验证原件和所属消息的快照。旧包无法独立重建已丢失的资源。`src/runtime/harness-protocol.ts` 与 `src/session/harness-driver.ts`（`SessionHarnessDriver`）直接以 `session_event` 为唯一持久事件源提供游标可恢复、零轮询的 `HarnessEvent` 异步流（`port.events()`、`opencorvus session events <sessionID>`）、融合已提交事件与瞬态实时增量（`text_delta`、`reasoning_delta`、`tool_progress`、`permission_asked`、`status`、`error`）的统一实时流（`port.stream()`、`opencorvus session events <sessionID> --live`）及 `HarnessOp`（`user_turn`、`steer`、`interrupt`、`compact`、`permission_reply`、`fork`、`subagent`）双向提交端口，不引入任何冗余事件表。普通请求保持历史消息纯追加。存量微压缩事件（`observation_micro_compaction`）按已有回执投影。会话评分保留事件次数，按片段编号和源助手消息编号核对已完成的工具结果，每个片段按有效回执中的裁剪前后字符数之差统计一次。`Session.fork` 在同一 SQLite 写事务内追加 `session_forked` 控制事件并按已复制的压缩检查点分段迁移各窗口内的 `skill_surface_baseline`、`project_memory_baseline`（同目录分支）及重映射 `partID` / `sourceMessageID` 后的 `observation_micro_compaction` 回执；HTTP 会话控制路由（`abort`、`summarize`、`fork`、`side-chat`）与 CLI/SDK 统一经由 `Plugin.openHarnessPort` / `SessionHarnessDriver` 收口至 `SessionInboxRunner`、`SessionCompaction`/`SessionPrompt.loop`、`PermissionAuthority` 与 `Session.fork`。
- **消息原文与附件**：角色及作者均为 user 的用户正文、助手直接生成的普通文本与推理文本按原文保留，包括命令或代码里的数据网址字面量。缺省类型和来源沿用用户正文的既有定义。分片元数据、控制内容、系统上下文、工具结果和正式文件仍遵守原件引用约束。历史检索另按既有规则脱敏，复制不增加用户输入索引项。
- **压缩点后的事件读取**：`SessionEventLog.listAfterLatestKind` 在一条语句中确定本会话最近的指定检查点并取出其后的记录，保持同一数据库快照。尚无检查点时起点为 0，种类与引用过滤仅作用于需要回放的记录，默认按序号升序取到指定上限。同前缀压缩在当前窗口中按控制种类逆序只取最后一份主请求快照。写入在同一即时事务内与最新持久快照比较，连续相同才去重。压缩点重新划定窗口。
- **技能目录首次交付**：准备提示时读取当前压缩点之后本会话、角色和技能工具的首份基线。首次接受助手回复时与输入消费在同一事务记录技能目录。相同基线重试沿用已提交记录，并发准备的不同基线发生冲突时回滚该次接受。后续目录变化仍以可见上下文分片传递。
- **事件流读取边界**：`port.events()` 默认回放，`port.stream()` 默认跟随。`afterSeq` 默认从 0 开始，和 `maxEvents` 一样只接受非负安全整数。每轮按提交序号升序读取 `afterSeq` 之后的事件，多页查询固定该轮起始时的最高序号，后续提交由跟随或下次游标恢复读取。`maxEvents` 按实际交付的持久与实时帧合计，省略时不限总数，零立即结束。端口接到非法游标或上限时抛出指明字段的 `RangeError`。取消立即释放跟随订阅，暂停消费期间取消也在恢复时结束迭代。
- **统一事件驱动唤醒中心（`SessionWakeHub`）**：`src/session/wake-hub.ts`（`SessionWakeHub`）统一承接 `SessionLoop.waitForUserMessage`、`SessionLoop.waitForPeerPromptOwner` 与 `SessionHarnessDriver.events` 的多源事件唤醒（`SessionEventLog.subscribeWake`、`SessionInbox.subscribeWake`、`subscribeControlLeaseRelease`、`Bus`、`SessionRuntimeContractStore.subscribeWake`）、单次 `wakeAt` 截止定时器、边沿 latch 与跨进程数据库变更唤醒（`SessionEventLog.subscribeExternalDatabaseWake`），保证幂等反注册与零竞态清理。

构建入口必须在求值运行模块前绑定唯一仓库专用
`.scratch/package-runtime`，不能继承应用的 `OPENCORVUS_HOME` 作为构建数据目录。
运行时相关生成器在该绑定完成后才加载。构建迁移检查仅使用内存 SQLite；编译产物的
首次运行验收另外拥有自建临时运行目录，不以用户数据库验证初始化或升级。
正常应用启动的版本化迁移合同保持独立。

`Database.Client` 成功完成开库后只输出一条 `database schema ready` 完成记录，
包含实际数据库 `path`、迁移事务回执的 `from`/`to` 与存在时的 `backupPath`、
`legacyVersion`、`rebuiltDerivedIndexes` 和按对象键排序的 `reconciledSchemaObjects`。
`action` 根据同一回执区分 `initialized`（从 0 创建）、`validated`（版本相同的校验）、
`migrated`（`OCV2` 旧版本增量升级）和 `rebuilt`（历史 pre-`OCV2` 库归档重建），
不能把当前版本开库校验记为结构升级。

命令行、服务及子执行进程经 `Database.Client` 在业务访问和恢复前进入同一个迁移器。
生产开库以 `skipRegistryReplay` 跳过历史重放，仍检查注册表连续性、基线、准备步骤和实库结构。
进程内只缓存一份当前建库语句解析出的目标对象和结构。检查器 `check:database-migrations`
在内存中从第 1 版逐步重放至当前版本（第 27 版），逐版检查外键，核对终点权威结构及协调后的完整结构。
另从第 20 版移除全部可协调对象，再走生产升级路径，验证结构收敛和 SQLite 完整性。

`OCV2` 文件升级和旧纪元文件重建共用锁保护。将 `busy_timeout` 临时提高到至少 15 秒，
在原连接请求 `EXCLUSIVE`。对回滚日志模式文件（包括恢复的独立快照），先执行
`PRAGMA main.journal_mode = WAL` 切换到预写日志（Write-Ahead Logging，WAL），
临时恢复 `NORMAL` 读取一次版本以初始化共享索引，再请求 `EXCLUSIVE` 并核验 `wal`。
这一步在全文索引重建之前完成，以便首次开库就能执行被动检查点。
切换未生效返回 `SCHEMA_MIGRATION_REQUIRED`。锁冲突保留 SQLite 的忙或锁定错误码。
在独占物理保护下进入 `BEGIN IMMEDIATE`，排除持旧语义的空闲只读连接。
事务内重读版本；同库并发开库加入已提交的升级或重建，独立数据库各自处理。若未持物理保护的
fresh/current 初判在事务内变为旧版，明确要求维护并回滚，不能无保护升级。
新库直接事务创建当前 schema 和版本。`OCV2` 升级与历史旧库重建持有独占物理锁，
在尚未改写原库时结束首次准入事务，由 SQLite 的 `VACUUM main INTO` 直接把快照写入同目录
`migration-backups` 或 `legacy-backups` 中的私有临时文件，避免在进程内分配整个数据库。
备份包含 WAL 已提交行。只有副本被压实，原库行号保持。重新进入写事务并核验版本后再迁移。
完整快照副本的读写格式
使用 rollback header，可独立只读开库或反序列化，无需伴随 WAL/SHM；原连接的 WAL 模式
和物理锁不变。独占临时文件 fsync 后原子重命名，成功后才开始变更。这个备份只覆盖数据库，
不替代项目文件/附件和配置备份。每次发布迁移备份后，按数据库文件名和相同的
`v<from>-to-v<to>` 标签尽力保留本次及最近一份旧副本。其他升级区间、旧纪元和手动归档各自独立。

每版可用同步函数转换明确的数据语义，再按目标 schema 更新表、索引、视图和触发器。
表重建显式复制共同列和 rowid，新增列使用声明的默认值；字段移除、改名、类型或虚拟表
变化需要显式语义转换，不能猜测丢弃。待升级链完成后（同版本开库也执行以下检查），先核对权威表、列、约束、唯一索引、隐式索引及受管虚拟表归属。
权威结构漂移返回 `SCHEMA_MIGRATION_REQUIRED` 并回滚。校验通过后移除需替换的声明式触发器、视图与显式非唯一索引，
再协调第五代全文检索（Full-Text Search 5，FTS5）索引，随后按依赖顺序安装目标声明，包括随视图删除的关联触发器。
最终逐项检查所有对象。整条待升级链、最终 schema、外键与当前业务完整性
校验处于同一事务，完成后提交版本。失败回滚并保留备份路径；进程中断由 SQLite 恢复
最后已提交状态，再次开库重试。所有保护路径恢复原 `busy_timeout`、`foreign_keys` 和 NORMAL locking mode，
并通过真实 finalized main 访问确认物理解锁后才暴露业务连接；提交后的解锁失败保留已提交
版本与原备份，不伪称回滚。升级不会自动 reset、执行 Task 或合成历史消息。

`opencorvus db doctor [--json]` 只读诊断，不进入迁移器。WAL 库在私有临时目录检查主文件和已提交日志，
复制期间源文件变化时提示重试。报告包含路径、文件大小、纪元、版本、日志模式、备份统计和双语建议，
当前版本另列权威漂移、声明式漂移和过期全文索引。状态为 `missing`、`healthy`、`upgrade_available`、
`reconcilable_drift`、`legacy_rebuild_available`、`version_ahead`、`authoritative_drift`、`integrity_error` 或
`locked_or_unreadable`。`opencorvus db repair [--rebuild-fts] [--json]` 走正式开库路径并返回同一迁移回执，
`--rebuild-fts` 经 `Database.prepareClient` 在开库事务内、最终结构校验前强制重建全部受管索引，结果见 `rebuiltDerivedIndexes`。
诊断与修复使用相同的物理归属规则。仅重建同版本索引不产生升级备份。

桌面端以 `<occurrenceID>.startup.json` 第 1 版回执绑定本次启动。后端通过临时文件原子替换发布
`outcome: "starting"`、阶段、`updatedAtMs` 及适用的 `fromVersion`、`toVersion`、`currentVersion`。
中间进度写入失败不打断迁移。监管器按阶段、当前迁移步或时间戳变化更新本地单调时钟。
默认等待以及 `opening_db`、`preparing_runtime` 各为 30 秒，`backing_up`、`migrating`、
`reconciling_schema`、`verifying` 每次进展后可等待 180 秒，有进度的监听前总等待上限为 600 秒。
`listening` 核对进程与端点后再探测健康状态。启动页仅在解包时按字节展示进度，运行时准备阶段使用动态进度条。

`failed` 回执的 `errorCode`、`databasePath`、`backupPath` 随 `failureKind` 透传到
`ManagedStartupFailure` 和 `StartupProgress`，字段均可选。按错误码区分锁冲突（`databaseLocked`）、
版本超前（`databaseVersionAhead`）、迁移或完整性受阻（`databaseMigrationBlocked`）、
损坏或磁盘读写失败（`databaseCorrupt`），超时为 `startupTimeout`，其余为 `other`。
主窗口启动页显示本地化说明、备份位置和可展开的原始诊断。仅托盘独立重启失败或主窗口缺失时发送原生提示。
`overlay-startup.log` 写入前达到 512 KiB 时尽力轮转为 `overlay-startup.prev.log`。

备份目录入口只打开数据目录内经规范化的子目录。未指定路径时优先打开 `migration-backups`，
缺失时打开数据目录。只有迁移受阻或数据库读写故障可由用户二次确认归档。桌面端串行取得启动和操作锁，
核对启动轮次并确认托管后端已停止，再取得 `recovery-backups/opencorvus.db.maintenance.lock` 跨进程归档锁。
另在移动前取得数据库文件的实际排他访问权，遇到占用报告 `database_ownership_conflict`。归档清单包括现有的
`opencorvus.db`、`opencorvus.db-wal`、`opencorvus.db-shm` 和 `opencorvus.db-journal`。先移附属文件，最后移主文件。
`recovery-backups/pending.json` 逐次记录启动轮次、目标目录、清单与已移动项。中断后再次归档会核对两端文件，
遇到重名、文件身份、修改时间、大小或清单变化时停止。存在未完成回执时，桌面启动报告 `DATABASE_ARCHIVE_PENDING`，需再次确认归档。成功后将回执移入 `opencorvus.db.archived.<unix_ms>/receipt.json`。同毫秒冲突时目录追加序号。
归档成功返回 `archiveDir` 和
`movedFiles` 后再发起新一轮启动。归档操作不删除数据库文件。

> 本文下方沿用的版本 2 至 21 编号指引入 `OCV2` 前的历史变更。当前纪元的第 2 版仅增加执行编号索引，实际升级顺序以 `src/storage/migrations/index.ts` 为准。

版本2用同一权限图校验器验证原请求、决定、源 grant、执行与结果完整性，再追加
`grant_decision_indexed` 审计行，为历史无 slot 的 grant_used 建立唯一决定定位。
索引行保存实际迁移时间，源指向原 grant_used；原授权时间、执行 source、rowid 与结果保留。
任何不唯一或不完整的图返回明确完整性错误，不猜赢家、不改历史批准或产生 Bus/模型消息。

版本3复用版本2的完整不可改写目标DDL，只转换独立调度结果的可见会话身份。
Event由原fire.created_session_id与exact definition Project确定；项目Automation由原
run/revision/Project和不可变deterministicAutomationID确定。只有原assistant根缺少
conversation身份时补canonical Work metadata，其他metadata、Session/Message/Part身份、
权限、标题、目录、时间及调度回执保留；有效既有Chat/Work保持。冲突身份返回维护错误并
回滚，不覆盖；被删除的Session不复活。正常完整性校验沿同一来源合同识别当前缺失/冲突，
不在reader或打开路由增加兼容路径。查询不依赖语义迁移期间被暂时移除的索引。
执行历史仍按各次持久化输入中的真实agent投影，当前Work surface不重写旧coding等参与者；
后续新输入继续由当前Work overlay产生，与历史使用同一执行身份解析器。

版本4追加原Message移交及Part删除的精确来源查询索引，不改写原事件、消息或业务数据。
版本5复用版本4的完整目标DDL，在同步权限记忆投递启用前检查旧human Task Replied的
精确subscriber成功回执、attempt lease和exact phase。尚未attempt的原publication正常恢复；
真实旧success保留既有结算，不据此追溯重建历史记忆效果。已有attempt而缺success，或
exact phase已绕过该subscriber却无success时，无法判断原inbox是否曾被消费，返回
`SCHEMA_MIGRATION_REQUIRED`并保留原库、版本与备份。最近500条覆盖、时钟和rowid不能
替代永久效果证明；不猜补输入、不造成功回执，也不要求清空数据库。

版本6为上述保留的旧歧义提供自动恢复。后续版本可显式声明同步prepare及其较早的
beforeVersion，须满足2≤beforeVersion<本版本；在该旧版本的前驱完成后、原版本执行前，
仍在同一独占锁、原始备份和整条链事务内执行。版本6在原版本5前完成本次真实恢复，
原版本5校验照常执行；从版本5开库则在版本6执行同一个修复函数。任何切点失败整笔回滚，
不改已交付版本1–5、不catch跳过旧校验、不提前写完成版本。

恢复只处理原human Task Replied且缺精确成功回执的publication：校验原ledger决定、
Project/Session/Task/source和原human输入。仍pending的完整canonical Entry逐字保留；
原MEMORY.MD明确覆盖原interaction时保留已消费效果。证据未知则把原输入实际重新登记
到同一个inbox，添加仅说明来源的recovery字段（migration6、原publication、实际恢复时刻、
previousCapture=unknown），不虚构旧上下文，不把该字段作为去重依据。现时真实成功receipt
证明此次验证/登记完成，不表示旧attempt当时成功；原source、attempt、failure、lease和
文档全部保留。幂等仍由原delivery成功receipt和现有inbox身份保证。
合法task.deleted/session.deleted原事实继续退休语义，不复活owner。整Project物理删除
使用同数据库authority绑定的原active/completed清理manifest，按登记根包含原投递目录
核退休；备份迁移时需一并保留这些现有文件。当前Project存在而原owner缺失时，原输入
保存在同一protected inbox，原interaction审计行存在则验证并复用，否则引用原publication。
原pending字节保持，新增Entry明确ownerResolution=unresolved；单一inbox投影也从当前
owner与原source Session的缺失/退休识别旧Entry。此类输入可分页完整审阅，不进入当前
Organizer或容量丢弃，新输入正常消费。归属冲突、缺Project且缺合法退休证据或不合法
ignored终态返回明确完整性合同。恢复不执行原批准工具或模型。
新恢复pending由正常Project打开时的持久OrganizationRequested进入同一个Organizer。

版本7保留所有历史source/receipt/rowid，并为每个原Bus outbox追加唯一不可变owner绑定；
旧generation一律NULL，不以当前同ID的Project、Session或Message猜补历史归属。
新Bus source与绑定同事务提交；缺绑定行属于完整性错误，NULL是合法的历史未知。
Event Fire与Automation Run在原reservation冻结Project generation；旧执行未知归属记录
`owner_unresolved`，原Project消失或代次改变记录`target_deleted`，不重造新代次的执行数据。
Channel accepted新增原generation及实际选择的effect引用，并移除Project cascade，保留
原accepted/outcome历史；旧两列NULL保持可审阅未知。已交付版本1–6原文保持。

非空版本0返回 `SCHEMA_BASELINE_REQUIRED`，不属于本基线的升级范围；高于当前版本返回
`SCHEMA_VERSION_AHEAD`。当前版本出现未声明结构漂移或有损转换返回
`SCHEMA_MIGRATION_REQUIRED`；执行/备份/校验失败返回 `SCHEMA_MIGRATION_FAILED`。
当前已登记版本中出现旧语义返回 `DATA_MIGRATION_REQUIRED`，真实当前数据完整性损坏返回
`DATA_INTEGRITY_ERROR`。错误保留原数据供修复，不以抹库作为基线之后的升级方式。显式
管理员 reset 仍是独立破坏性维护能力。未登记历史库的首次基线处置必须有用户明确授权。

版本8将安装 mutation 的成功事实从 Task 报告生命周期分离。唯一不可变
`expert_squad_mutation_receipt` 保留原完整 Manager envelope、source Task identity 与创建时刻，
无 Task/Artifact 外键；原 Task 报告和消息继续按原删除合同处理。唯一 Artifact writer 在同一
SAVEPOINT 内写原报告字节、长期事实、catalog revision 与真实 Protocol 事件；payload 更新
保持原 receipt 字节身份，label 等元数据可正常更新。跨 Task 导入是报告，不生成本地安装权威。
迁移仅从实际正 receipt 复制原 envelope 字节和时刻；Manager/Evolution 仅读长期事实裁成功。
历史缺 receipt 的 cold journal 保全原 current、before backup、staging 与 journal 全部证据，
公开 `commit_receipt_unavailable`；保全 terminal 仅说明当前保全完成。原包可用时继续可用；
target 原本 absent 时保留该实际状态，可从归档通过新的显式操作恢复版本，不猜历史成功。
原 journal 在保全 terminal 前始终保留恢复入口，terminal 后才退休 current slot；后续显式
mutation 不删除旧 archive。只读 `/expert-squad/mutation-recovery` 有序分页读取保全记录。

保全文件协议@2通过原DurablePublicationStore的追加upgrade/resource-plan事实自动续接旧
pending @1，原intent/已写阶段/complete不改。唯一resource plan在copy/rename前冻结原expected
observation及实际source/destination；重入沿原plan认领已经完成的精确destination。
可得的冻结原观察与当前变化分别保留，原expected树不可得时明确标记，不能用当前树替代。
summary的targetEvidence为observed_at_preservation，originalMutationAfter为unverified，
完整filesystem观察不能由journal包digest或旧commit猜补。历史正receipt且当前revision不同
返回committed_revision_changed并保全当前观察，唯一成功权威仍为原长期表。
所有新安装/导入/update先在同一安装owner内恢复原journal，再执行当前CAS和真实效果；
普通导入也适用，不得通过省略durableReceipt越过原恢复。
已开始的保全先于恢复后重新出现的canonical成功清理，防止删掉未保全的before。
current journal已丢失时，显式及background恢复均从该installation/package原Store的open
occurrence原intent继续；旧orphan不退休另一operation的当前slot。该恢复会枚举相关
installation的包分区及各包历史，成本O(history)，不使用平行current index。

Worktree readiness 的唯一 journal 按 Database authority 与稳定 Project ID 分区；intent 冻结
Project generation、请求的 logical directory、canonical physical occurrence 和实际 startup。
同一次目录解析分别冻结保留真实大小写及未创建 suffix 的 `physicalPath` 与规范化的
`directoryKey`；前者用于 Git、startup、owner marker 和公开目录，后者只作比较/锁身份。
Windows 比较 key 不可用来创建带 Task/Session ID 的目录，业务 ID 与实际目录名必须逐字一致。
`reset` 必须显式提供 `operationID`，同 logical path 与 operationID 只能恢复原请求，即使
路径别名改指或 Project 已重建也不能对替代资源再次执行。新操作使用新 ID；物理 subject 的
同一跨进程 owner 覆盖读取、Git mutation、startup 和 terminal。别名共享同一资源的当前结果。
已持久 `populated` 只补回执并保留现有字节；成功未知返回 `startup_outcome_unknown` 保全结果，
不重跑任意脚本。Build、Workspace、Automation 和 Orchestrator 在使用前核真实 READY。
重启遇到 dead/reused reset admission，按原 immutable facts 收尾后结算 exact fence；live/未知
owner 及其他 admission kind 仍由其原 authority 处理，不能让残留 reset 阻断整个 Project 打开。
Store 先读取并校验 intent，再为匹配资源读取完整 phases/terminal；查找成本随当前 Project
历史 intent 数线性增长，不读取其他 Project 分区。它不是全局历史扫描或第二份 current index。

## 运行时目录根

Continuous goal（持续目标）与既有 Delivery Slice Goal（交付切片）是不同合同。
持续意图、自动输入与精确用量归属复用 Protocol/Message/Provider ledger，见
[Continuous goal execution intent](continuous-goal.md)，不为交付切片增加执行状态。

OpenCorvus 拥有的用户级运行时文件统一位于一个 canonical root。显式配置只接受绝对路径
`OPENCORVUS_HOME`；未配置时，Windows 使用 `%LOCALAPPDATA%/opencorvus`，macOS 使用
`~/Library/Application Support/opencorvus`，其他平台使用
`$XDG_DATA_HOME/opencorvus`（未设置时为 `~/.local/share/opencorvus`）。

`@opencorvus-ai/util/runtime-paths` 是 TypeScript 运行时的唯一路径契约；
`@opencorvus-ai/util/runtime-directories` 是目录初始化、临时子目录创建与递归清理的唯一
生命周期管理面。`Global.Path`、channel runtime 和安装脚本均投影固定子目录：
`bin`、`cache`、`config`、`data`、`log`、
`state`、`tmp`、`overlay/embedded` 与 `overlay/webview`。Tauri（Toolkit for building
desktop applications，桌面应用构建工具包）host 实现同一跨语言布局，并把主 WebView
（Web View，嵌入式网页视图）的 user data directory 显式绑定到 `overlay/webview`。
生产临时目录只能由 canonical root 下的 `tmp` 派生。测试 preload 在 canonical
`<root>/tmp/tests` 下为每个进程创建一个 owner，并在加载产品模块前把
`OPENCORVUS_HOME`、`TEMP`、`TMP` 与 `TMPDIR` 投影到该 owner 的固定子树；所有 fixture、
Git template、子进程和第三方临时写入均在该树内嵌套，结束时由同一生命周期管理面整体清理。
测试 owner 不得位于被测 Git 工作树内部，否则无仓库 fixture 的 Git discovery 会越界命中
真实项目仓库。

项目级 `session-diffs` 保存同一会话的历史比较，公开会话和差异端点统一通过
`SessionSummary` 读取。当前文件为版本 2 容器，每条比较包含文本、二进制或未知的证据分类。
无法识别的版本和无效数据保留原文件并反馈读取错误。

运行时不得扫描、读取或复制历史 XDG（Cross-Desktop Group，跨桌面规范组织）、AppData
或旧 `~/.opencorvus` 分散目录，也不得把历史位置保留为 fallback。旧数据库及其 WAL
（Write-Ahead Log，预写日志）/SHM（Shared Memory，共享内存）文件只能在进程完全退出后
由用户明确授权的 maintenance 操作整体处置；普通启动不会搜索旧目录或重建数据库。
规范路径内的版本化数据库按下述合同自动升级。

SQLite 数据库与 data root 不拥有单后端启动锁；不同监听端口的多个后端可以同时打开同一
数据库。物理执行由各领域的 durable lease 协调。破坏性 Project 删除、identity convergence
和匿名 Project promotion 仅通过 `project_maintenance_fence` 隔离其涉及的 Project occurrence：
fence 与 Project generation、维护 operation 和拥有它的 PID/进程启动指纹绑定，Task/Session
新建及 Task-root lease 的取得/续租在各自写事务内读取该 fence。删除和 identity convergence
的启动恢复只在物理观察证明 owner occurrence 已死亡或 PID 已复用后删除对应 fence；promotion
fence 只能由同一 operation/generation 的 durable publication occurrence 收敛并释放，通用死亡
owner sweep 不得释放它。任何 fence 都不得升级为 database path 或 data root 的排他 owner。

已提交的匿名 Project promotion receipt 同时是历史文件来源的当前物理位置权威：
读取按当前 Project id/generation/worktree 匹配 committed occurrence，并保留完整相对后缀。
Source、Message、Tool 的原观察路径与身份不改写；旧地址的文件存在性不参与位置选择。
未提交/回滚、其他 Project/代或不同目标不能提供位置权威，重复匹配明确报错。

宿主 basename 准入先使用与普通文件创建、复制、移动和上传相同的纯名称分类；
明确的 invalid_name 在本次 beforeMove、promotion intent 和物理移动之前返回原领域错误。
该分类按目标宿主保留现有名称语义，不替代更严格的可移植 project-relative path 合同。
Windows设备别名判定覆盖COM/LPT族的普通数字及官方¹²³字形，并与新作者文件名、
上游包路径、场景输入和Windows归档清单复用同一分类。已有ASCII身份/record字段的
额外模式保持；已持久manifest使用的原始portable路径schema不得在无版本化升级时收紧。

匿名 Project promotion 的唯一 Ready 决策是 durable publication terminal receipt。完整的
Project/Session before-snapshot 和 source digest 先写入 immutable occurrence；随后一个 SQLite
write transaction 重读并核对完整 snapshot、取得 promotion fence，首个 filesystem rename 只能
发生在两者之后。外部 Project/Session writer 由 SQLite trigger 在 persistent `promotion` fence
期间拒绝；精确 relocation/rollback transaction 临时使用 `promotion_commit`，并在 commit 前恢复
`promotion`。Project projection 隐藏 fenced row，只有 terminal 已落盘且 exact fence 已释放后才
发布 Project event 和 caller success。启动必须在 listener bind 前收敛所有 open occurrence 和
仍持有 exact fence 的 settled occurrence；未知路径、pre-relocation digest、generation 或双 source/quarantine
不允许猜测所有权或删除数据。

## Durable publication subject 准入

`DurablePublicationStore.withSubjectLock` 以实际解析的物理 lock root 与 kind/subject 身份
协调 publication。持有有效祖先 lease 的调用先按原 lease 重入；其他同进程调用按该身份的
实际接受顺序，依次尝试原跨进程文件锁。队列只管理本地准入，不提供 owner、不落盘，也
不承诺不同后端之间的全局先进先出。原文件 lease 仍是唯一跨进程 authority。

一次准入必须等原 callback、已接受的子 callback、lease 退休和文件锁 release 全部结算后
才推进下一项。准备或 callback 失败也按原顺序结算，向调用者保留原错误；不同物理 root、
kind 或 subject 独立推进。队列不改变 immutable phase、terminal receipt、恢复决策或数据库格式。

## engine 域

### 业务身份与完整性摘要

`src/id/id.ts` 的默认新签发路径为每个 canonical identity family 生成总长度不超过 24 个字符的
标识；读取或重放历史 caller-supplied 标识仍保持原值。需要稳定重放的业务身份只能在它的存储
迁移或明确 epoch 边界内切换到紧凑派生键。完整 SHA-256 继续保存在其所属 payload、目录或完整性
列中，作为字节相等和防冲突事实；紧凑业务 ID 不是截断后冒充的密码学摘要。前 `OCV2` 纪元数据库
（`application_id = 0`）已在开库阶段整体归档并按当前 `OCV2` 基线重建，不再保留启动期的逐表
expanded-ID 扫描。Project ID 由完整 normalized repository identity material 经
`Identifier.deterministic("project", material)` 生成不超过 24 字符的 `prj_*` 身份。Task wait 由
exact Tool Part 确定性派生一个 native Task-control registration identity；due ingress 与该 wait 的
`due_ingress_accepted` settlement 在同一事务提交，因此 restart 只重放一个 durable ingress。
Automation `cal_*` fire identity 只属于 Session delay、recurring 与 manual Automation occurrence，
不再承担 Task wait 业务身份。其他手工或 caller-supplied 新落盘身份尚未迁入该默认签发面，属于
后续迁移契约。Project Memory 的 pending user-input file/chunk 与 Project `MEMORY.MD` envelope
file/chunk 分别使用 domain-separated 的 compact `memory` / `memchunk` identity；完整 Project、
occurrence、content 和 provenance 仍在关系与 payload 中。Permission request、execution attempt
和 ledger event 分别使用 domain-separated deterministic `per_*` identity 与 ordered `per_*` occurrence
identity，均不超过 24 字符；policy revision、provider digest、scope fingerprint 和
execution-result SHA-256 继续保持完整。Scheduler delivery 的 protocol event/inbox 与目标
Message/Part/Session-control 五个 occurrence identity 由同一 invocation 分别 domain-separate 后
确定性派生，全部不超过 24 字符。event/inbox 在 enqueue transaction 原子发行；目标
Message/Part/Session-control 在后续 materialization transaction 与 inbox settlement 原子提交。
Orchestrator 的 terminal lifecycle/infrastructure wake 使用同一 wake identity 分别 domain-separate
派生 compact Message/Part identity；完整 wake/fact provenance 保留在 Message extra 与 Part
metadata，compact identity 被不同语义占用时返回 typed conflict。Mission terminal caller receipt
使用 Mission Session identity 分别 domain-separate 派生 compact Message/Part；caller、Mission、
terminal reason 与正式 receipt pointer 继续在同一事务持久化，不同语义占用 compact Message/Part
时在通用 Session upsert 前返回 typed conflict。绑定调用方时在同一写事务核对项目、目录、会话、
原始用户消息及已有创建事实。同一绑定重放返回当前记录，冲突保留原绑定。回执在解析模型前和
提交事务中按同一规则验证正式指针、父消息、参与者、时间、正文和来源。并发提交的等价回执
复用同一消息与部件，写入时保留最新草稿。消息、正文和回执的时间统一使用调用方会话
在该事务内分配的下一条消息创建时间，保证同一毫秒连续写入和系统时钟回拨后仍可重放。

Build terminal observation 与 Evolution mutation receipt 使用同一 `Identifier.deterministic` Artifact
生成器，业务 ID 最长 24 字符。Build 使用 Task/dispatch occurrence，Evolution 使用完整授权、目标修订与证据
摘要作为 domain-separated 输入；完整 SHA-256 继续保存在事实和精确 locator 中。Evolution 重放按完整
receipt identity 验证后才执行 Manager reconcile；不同语义占用同一短 ID 返回
`EvolutionMutationReceiptIdentityConflictError`，不增加 alias store 或双读。

反馈修订 candidate 使用 Task 与完整 envelope 派生 compact Artifact ID，完整 package/payload digest
保留；同 ID 的 Task、kind 或 envelope 冲突返回 `FeedbackRevisionIdentityConflictError`。
Goal Workload publication 使用 Task/dispatch 派生 compact Artifact ID，publisher、store 与启动关系
完整性校验复用同一生成器；损坏的 Workload 由 `goalWorkloadCoverage` 启动校验返回
`DATA_INTEGRITY_ERROR`，不增设第二套检查。

所有表定义在 `src/engine/engine.sql.ts`，命名前缀 `engine_`（历史文档里的
`orchestrator_*` 已全部重命名为 `engine_*`）。旧的多张过程表已合并为单一
`engine_artifact`，按 `kind` 区分语义。

### 顶层与持久事实

| 表            | 关键字段 / 状态                                                                                                                        |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `engine_task` | priority ∈ {critical, high, normal, low}；生命周期从时间、错误与取消事实派生；`session_id` 指向 root session；无 runtime selector 字段 |

### 计划与 Delivery Slice

| 表                      | 关键字段 / 状态                                                                                                                                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delivery Slice contract | 用户界面仍称 Goal。稳定 `delivery_slice_id` 连接不可变 `delivery_slice_revision_id`；revision 保存 objective、acceptance specifications、owned paths、priority、kind 与精确 RequirementSet/ContractGraph 引用。无 status、depends_on、retry、workspace 或 execution ownership。 |

### 执行与交付（artifact-centric）

| 表                         | 关键字段 / 状态                                                                                                                                                   |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine_artifact`          | **统一过程表**，`kind` 决定语义；替代旧的多表过程模型。`EngineArtifactKind` 的唯一真源是 `packages/opencorvus/src/engine/engine.sql.ts`，本文档禁止复制完整枚举。 |
| `engine_progress_snapshot` | 历史不可变进度快照表（旧名 `orchestrator_progress_snapshot` 已重命名；当前无生产写入者，仅保留历史只读投影与附件引用扫描） |

### 交互与绑定

| 表                           | 关键字段 / 状态                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `engine_interaction_request` | type ∈ {permission, question}; status ∈ {pending, …}                            |
| `engine_channel_binding`     | 外部 channel（platform/channel/thread） ↔ task 绑定；`ChannelIngress` 查询入口 |

> 实际 `sqliteTable` 注册以 `packages/opencorvus/src/engine/engine.sql.ts` 的 `export const Engine*Table = sqliteTable(...)` 为唯一真源；本文档只描述表职责，不复制完整注册清单或数量。

**唯一写入者**：`engine_artifact` 的唯一直接表写入文件是
`engine/artifact.ts`。所有 workflow selection、dispatch lineage、execution、证据、
preview、review 与 Task completion artifact row 必须通过这个 writer 进入；生产源码中其他文件禁止直接
`insert` / `update` / `delete` `EngineArtifactTable`。`engine_progress_snapshot`
表上的不可变触发器与只读投影（`engine/store.ts`、`storage/attachment-store.ts`、`workbench/board.ts`）保持保留，但原 `engine/progress.ts` 写入入口已退役，当前无生产路径写入该表。
`engine_interaction_request` 的唯一直接表写入文件是
`engine/interaction-request.ts`；permission/question bridge 与 operator protocol
interaction request 和 operator protocol interaction resolution 都只能通过这个
writer 创建或解析 interaction row。`engine_channel_binding` 的唯一直接表写入文件
是 `engine/channel-binding.ts`；task creation 和 task cancellation / removal 只能通过
这个 writer 创建或删除 channel binding row。RequirementSet 与 ContractGraph 作为
`engine_artifact` 的不可变领域产物写入；ContractGraph 只包含
producer/consumer interface `contracts`，没有 `dependency_contracts`，也不产生 Slice
readiness。Delivery Slice revision 只保存这些产物的精确引用，不存在
Task-current Spec/Plan 指针或 latest-wins 选择器。Slice contract 的唯一 writer 追加
初始 revision；operator 修改 Goal 时追加同一 logical identity 的新 revision，禁止覆盖
旧 revision 或写入 execution bookkeeping。`engine_task`
的唯一直接表写入文件是 `engine/task.ts`；task creation、metadata/touch、
budget/title edits、physical delete、queue reorder/claim
和 rewind cursor mutation 都只能通过这个 task writer 变更 task row。

问题和权限请求的 Task 归属来自同一事务的 `interaction.requested` 协议事件。按 Task 检索时先筛归属，再读取来源及结算。项目恢复只分页读取本项目现存任务；单行来源缺失时报告交互编号并继续处理其余行，不推断结算或外部编号。直接读取该行仍返回来源错误。历史 Task 标识的查询不依赖可变任务记录是否保留。

任务活动、观察锚点、启动恢复候选、使命上下文和编排器看到的消息及工具引用共用任务会话树。任务根必须属于任务项目，沿父子关系逐层核对同一项目，每个会话只访问一次。直属编排器消息也按此根与项目读取。未完成助手可作为恢复证据，实时运行状态仍取当前执行与未结工作。

反向查询从当前数据库视图读取会话角色、父会话和所属任务。会话到根的路径必须完整且属于同一项目，任务归属取路径上最近的绑定。会话创建回滚后，以原标识重试应读取新提交的身份。消息桥在同一事件中复用已经核对的祖先路径。

Mission 及其 Task 的持久活动游标共用会话树事实。会话创建、消息、普通分片、工具请求、每份进度和工具结算分别保留原始标识与时间。同一工具请求的全量活动保留，最新活动只选已提交的结算，尚无结算则选最近进度或原请求。合并重叠会话树时以来源和标识去重，子任务仍各自返回游标。读取执行证据时再批量还原可见工具分片。

会话与任务共用的消息桥在分配实时事件序号前核对工具请求所属消息及其结算。请求已有持久结果时，迟到的运行中快照已被该结果取代，不能覆盖实时展示或任务回放中的终态。其他请求仍独立投递，历史进度照常保留。

专家团 Task 不再拥有 `completed` / `failed` / `cancelled` / `execution_epoch` 终态状态机，
也不再写入 `task_completion_decision` 或 `task-completion-closure-v1` 租约。
Task 仅通过实时运行活动态 `activity_status`（`running` / `inactive`）与瞬态波次停止围栏
（`task.stop.requested` → `task.stop.settled`）表达执行状态。
Orchestrator 的自然回复或调度决策结算当前 `task_root_ingress` 后，若当前无未结清
ingress、dispatch、wait、interaction 或 stop 围栏，则在同事务中发出 `task.settled`
协议事件，将 Task 恢复为 `inactive` 空闲态并可直接受理后续多轮对话。
并发扫描命中同一入口时，处置写入方在同一事务内区分新建与经过完整证据校验的重放。
只有新建处置的事务可以为这个入口发布空闲事件、释放工作区归属和通知上级 Mission。
后续独立入口保留各自的结算身份。
历史数据库经版本化迁移 `0020-stateless-squad-task` 升级时，保留全部历史消息与产物，
并为历史终态之前尚未落盘的旧 ingress 补记不可变 `task_root_ingress_disposition`，
使旧任务静默恢复为空闲可读且可直接续聊。

Expert output publication 在同一个 Artifact 写事务中校验 Task 未删除且未处于当前停止波次；停止波次结清后，新的执行波次可继续发布不可变 Artifact。
identity 完全相同的 idempotent replay，拒绝新的不同产物。
idempotent expert output 的业务 ID 由 canonical publication material 经统一 deterministic Identifier
生成且总长不超过 24；完整 payload SHA-256 继续独立存储并进入 exact locator。若短 ID 已被不同
canonical material 占用，writer 返回 typed identity-collision error，不得 alias。包含旧
`art_idempotent_<64hex>` 身份的 pre-release Database 属于不兼容持久化 epoch，bootstrap 在业务读取前
返回 `DATA_MIGRATION_REQUIRED`；不得同时发行旧、新两套确定性身份或猜测重写 immutable provenance。
Mission 创建下游 Task 时只提交一个
discriminated `artifact_sources` 权威集合：completed source 只携带 source Task ID，由 Host 读取当前
`TaskCompletionDecision` 并原子展开其完整 `deliverable_artifact_locators`；模型不再复制任何 completed
source locator。failed/cancelled source 没有 CompletionDecision，继续由当前 typed terminal lifecycle
event 加调用者提供的精确 immutable locator 构成恢复权威。两种分支共用同一个 exact import writer，
不存在旧 `artifact_imports` 输入、latest-wins selector 或 fuzzy recovery。prepare 阶段冻结 source epoch/decision，target Task 与
imported Artifact 的同一事务再次进行 compare-and-swap（CAS，比较并交换）复核；source 已 reopen
或换 epoch 时整个 target commit 失败，准备期 TaskArtifact 由既有创建失败清理路径删除。
同Task验收恢复的`resume_task`可显式追加同一`artifact_sources`平面集合。现有精确source/locator映射复用，
缺失资源经同一snapshot owner准备；在Task-root ingress owner内，source权威复核、新增import目录、
可见Mission修复Message、新epoch、ledger、ingress与resume receipt同事务提交，释放owner后dispatch。
receipt保存原始sources及实际`artifact_imports`映射，same-Tool-call replay先核对请求身份并返回原收据，
不根据后来改变的source重新解释历史交付。读取时对照不可变import目录核验实际映射；损坏import经typed
receipt完整性边界投影为`host_fault/evidence_violation`。未引用的准备资源由既有bootstrap recovery回收。
版本10提升此存储格式的自动迁移栅栏，表布局保持；当前唯一schema允许成对缺省的sources/mappings表示
无补交的历史receipt，逐字保留其payload，不回填或改写。新receipt记录真实数组，旧二进制拒绝新版本数据库。
显式交付按用户/后继Task用途定义，业务结构化Artifact即使resources为空也可作为deliverable；仅验收用途的记录仍属evidence，
同一产物可同时具备两种明确用途。请求实际文件时仍须真实资源；不把全部evidence自动展开为交付，也不以resource数量分类交付意图。
Reviewer artifact 的 producer Session、completed assistant message、Slice revision、
RequirementSet、ContractGraph 和 evidence artifact 引用同样由
`recordIntegrityReview` writer 验证为同一 Task；这是数据完整性约束，不是调度
或 acceptance gate。
其他 `engine_*` 表的写入仍必须停留在已声明的 engine-owned writer/service 内，
禁止跨域模块直接写。

`engine_artifact.payload` 的严格领域 schema 也是持久化契约。让既有行无法被当前
reader 解释的变更必须同时更新对应完整性 trigger，并追加保留原始身份和权威的版本化
数据迁移。迁移成功后只使用当前格式，不增加兼容 reader 或双读写。无法从真实事实重建的
权威必须明确报错并保留原数据；禁止用 optional 字段、默认值或猜测 row patch 伪造。
`dispatch_lineage` 的整个 payload 由
`engine_dispatch_lineage_payload_insert` 约束为精确 JSON（JavaScript Object Notation，
JavaScript 对象表示法）shape：顶层 key、Tool occurrence、projected worker identity、Task work
scope、Delivery Slice revision、delivery owner、adapter input 与创建时间必须完整且无重复 key；
projected target、runtime template、Session kind 与 dispatch adapter 必须属于同一执行身份。整个
lineage row 不可更新；它的 breaking 变更必须同步改变该 trigger，并登记对应版本迁移，保证基线之后的已存 lineage 可由当前 reader 正确解释。

Dispatch recovery 每次最多接收 64 个去重的 exact
`(task_id, child_session_id, dispatch_id)` descriptor。lineage 查询按完整 triple 命中；后续
delivery disposition、settlement ingress 与 terminal lifecycle ingress 只消费实际命中的
descriptor，并通过 bounded `VALUES` request 与 correlated `EXISTS` 返回每个 request 至多一行。
不能把独立 Task ID 集合和 dispatch ID 集合做笛卡尔候选，也不能让重复 ingress fact 放大立即事务内
的读取量。lifecycle membership 还必须匹配 descriptor 的 exact child Session。
`dispatch_agents` member 的恢复还会按同一 Task/epoch/orchestrator Message/Tool part/call
读取 declared member set。没有 lineage 的 index 只能由 exact outer Tool request append-only progress
中的 typed failed checkpoint，或明确带 `occurrence_not_committed` authority 的 completed infrastructure
outcome 终结；一旦 lineage 已存在，该 member 必须有 immutable settlement，且只有带
`occurrence_committed` authority 的 infrastructure settlement 可以在 descriptor 前终结。其余 index
必须由 exact lineage/descriptor/settlement 终结。只有完整 set 才能导出一个
确定性 representative ingress；该 ingress 或其 budget-suppressed disposition 一旦存在，整个 set 都从
recovery frontier 消失，而不是继续按 member 重放 scheduler Turn。

TaskArtifact 的 Engine envelope 与 exact resource identity 进入 SQLite，当前不可变
manifest 和资源字节则由 TaskArtifactStore 发布。发布的唯一文件系统提交点是最终目录中的
canonical `manifest.json`：两个 writer 都先验证 stage、独占创建目标目录、逐个移动并同步
regular resource files，最后原子 no-replace 发布清单；不移动含被开发服务器监听的子目录的
整棵目录。没有清单的准备中目录不进入 snapshot 列表，exact ref 读取仍严格验证清单与资源。
失败只清理本次独占创建的目标；同一 Task 的 catalog writer lock 下，确定性幂等重试可以清理
其精确 producer/content identity 的未提交目录后重建，已有有效清单则校验并复用。
资源完整性错误必须由 exact
Artifact/resource consumer 明确报告；project bootstrap 的 retention scan 只能记录
结构化 corruption evidence，不能把一个缺失或损坏的 snapshot 提升为整个 Project、
VCS、Task events 或 Session events 不可用。严格读取继续验证 manifest、路径、媒体
类型、字节数与 SHA-256，禁止 fallback、伪造字节或自动修复。无法证明安全的回收不
得创建第二条删除路径。

完整 Artifact 读取审计由 Plugin 的同一 `auditArtifactReadLocatorsFromFacts` 供 Session
持久 Tool 回执、Panel 和 Package ToolHost 使用，按实际 `delivery` 解释运输。`inline`
验证文本字节窗口或完整二进制附件；`materialized_file` 验证完整资源范围、媒体类型、
不可变 digest、资源字节数及非空只读缓存路径回执，不要求内联文本或受内联窗口大小限制。
后者证明已验证资源的字节可用性，内容检查仍由真实消费者完成。语义来源必须引用同一
physical Turn（物理轮次）内、当前动作之前持久化的完整读取；随后 inline 读取与合法物化
读取可共同覆盖同一 locator，非法窗口仍使对应 locator 的审计失败。发布不得重建模型引用、
隐藏失败回执或改走另一来源授权路径。

内联文本以同一 fatal UTF-8 窗口解码器读取：合法跨窗口尾部保留完整码点及精确续读偏移，
已检查字节非法或真实文件末尾截断返回带原始 cause 的解码错误，不能缩窗后误报预算不足。
只有当前预算尚未容纳一个完整码点时返回预算错误；其他文本编码仍通过显式物化读取原字节。

Web 的 Conversation Artifact HTTP 读口运输 exact immutable 原字节，不借用模型的
inline 文本表示。资源仍从同一 TaskArtifactStore exact ref 验证读取；文本范围按原字节
预算连续切片，可以跨编码码元，二进制仍返回一份完整附件。Engine JSON 和清单保持
当前 canonical 读取。浏览器收齐原字节后使用共享 BOM/声明 charset/UTF-8 策略生成
显示正文或准确解码错误；原件下载始终消费同一完整 bytes，不重编码显示字符串。

Artifact Catalog 对 TaskArtifact 的可发现性同样由持久权威决定。`catalog` snapshot
投影一个 immutable parent 和它的全部 resource entries；`engine_resource` snapshot
只是 Engine receipt 的物理资源依赖，不单独投影 parent。只有被当前搜索
Engine catalog revision/version scope 内至少一个 exact Engine Artifact envelope 引用的
`engine_resource` identity，才把它的 resource entries 投影为当前 Task 的
`task_artifact_resource`。准备期、失败清理前或其他未引用物理 snapshot 不进入 Catalog。
语义 Catalog 在现有 Task snapshot 读锁内核对引用集合与已提交 snapshot 的完整 identity；
已被 Engine 引用的清单缺失、identity 被替换或整个 snapshot 丢失，必须返回
`task_artifact` provider error、`catalog_complete: false` 与 `incomplete_catalog`，
不能作为尚未提交的目录静默跳过。物理列表的准备期过滤不代表持久引用已完整解析。
该引用集合与 Engine catalog revision upper bound、TaskArtifact publication sequence
共同冻结在 cursor membership 中；后续 Engine receipt 只能由 fresh search 观察，不能改变
既有分页结果。Agent 不得从 wrapper payload 手抄 resource locator，也不存在另一个资源发现路径。

`artifact_search`的计数、`catalog_complete`与`resolution`均只描述请求来源和版本范围内的
同一冻结目录。模型运输保留`resolution.scope.sources/version_scope`，即使省略较大的facets与
applied_filters，也不能丢掉完整性事实的作用范围。`unmatched_filters`和`no_match`不证明排除
来源中没有该事实；诊断不额外查询排除来源。读取失败继续给明确provider error及不完整状态，
不能当空目录。`ArtifactInspectionError`的模型可见消息保留具体expected/received诊断，
不能只给错误数量而省略可修正的差异。

正式 Artifact 类型的发布权威来自绑定包的可选 `artifact_publishers`：精确类型映射到该包
已投影的 Tool CapabilityRef，null 保留 Host-only 类型。通用 Tool 与 Package Host 共用的
canonical publisher 读取 Task 绑定的 immutable package snapshot，并比对真实 runtime
binding 导出的当前 packageToolRef；模型参数不能声明或覆盖调用者身份。错配返回明确
expected/actual publisher 错误，不能换另一个 Tool 绕过 typed codec。未声明类型继续原通用
JSON/身份/来源合同；历史包没有的声明不会从当前安装版本回填，历史产物也不会因此变成 typed。
此关系只约束来源和类型权威，不代替包的 payload/前驱算法或 Agent 的语义审查。

Evolution Lab 的 typed Artifact publisher 在写入前验证直接语义前驱，而不是把先前的
`artifact_select` 当成隐式 publication provenance。`failure-attribution` 必须直接绑定且完整读取
唯一的 `opportunity` Engine Artifact，验证其 Evolution observer producer，并让 payload
`owner_evidence` 引用同一 exact locator；缺失、额外、错误类型、错误 producer 或 payload 不一致
都返回 typed integrity error，不能持久化为可供 Campaign 消费的成功 Artifact。
当 completed source Task 同时把已关联的 opportunity 与 failure-attribution 导入下游 Task 时，
import writer 保留两者的 immutable source locator 与 source provenance，但不伪造新的 direct source。
Campaign publisher 只在两份 import lineage 属于同一 source Task、opportunity 的 source locator 同时匹配
attribution 的唯一 source provenance 与 payload owner evidence 时，把两份当前 Task locator 认定为同一
canonical predecessor pair；Campaign 自身仍只持久化当前 Task locator。错配 pair 返回同一 typed
integrity error，不允许模型引用 source-Task locator、改写 imported payload 或重发 attribution。

重复导入时，当前`import_lineage`仍描述即时来源Task/locator/producer；其`prior_imports`
以近到远顺序保留源envelope已经携带的逐跳事实，使用同一非递归source schema。共享import
writer只复制实际已有事实，不把Mission importer改称原作者，也不通过未授权Task补查历史。
唯一`engineArtifactSourceChain`读取当前Task envelope中的完整已运输链，Lab作者检查与
attribution/opportunity相关性使用最早已知事实。缺失`prior_imports`不证明历史完整；若已知
链末仍是Mission，就不能满足原worker作者合同。旧丢失记录保持原样、不回填；payload与资源
原bytes保持，目标资源snapshot的Mission producer仍只说明本次复制动作。该运输能力本身
不把原payload内的locator改写成当前Task locator。`createEvolutionArtifactReferences`在调用者
当前Task/冻结目录已读集合中，以exact current locator及已运输Engine source chain建立原件
身份索引；`evolutionArtifactProvenance`投影已知最早作者和直接来源。索引没有I/O、没有新账本，
不以值/名称/时间或普通source引用合并身份；同一exact原件若出现矛盾type/schema/payload会
报conflicting_identity，当前集合缺少所需前驱报missing_source。所有物理Artifact及原payload保留。

Comparison发现/比较、Review显式取代、新鲜性检查、history和Lab晋升前驱验证共用该规则。
相同原件的运输副本可通过任意已保存一跳关联；两个独立native Review即使内容相同仍是两份
审查事实。明确supersedes多个同源副本会取代同一原件的全部已读副本，不伪造新的Review；
重复列同一exact locator仍是duplicate_parent。当前新Review仍需自己的直接来源，导入Review
的finding与父声明按原source provenance校验，不让复制动作变成原审查作者。
history纳入可验证Lab导入事实，按所属Task分别建索引，保持当前Task locator/原payload和
冻结历史上界；不同Task不得混成授权域。安装检查仍在原receipt immediate事务，Lab原作者可由
已运输链证明，Core反馈/恢复权限不扩大；缺源不等于没有后发Review，已提交receipt仍先重放。

`run-evidence-bundle` 的模型面输入只有 Evaluator 选择的 Campaign 槽位（`case_id`、`arm`、`repetition`），
publication 以唯一一份 campaign-spec 为 source、以 collector 的唯一 JSON 资源为 resource set。publisher
要求该资源等于对同一 Trial 的新鲜采集，再盖章 Task、终态时间、outcome、活动时长、workspace 与五项
package revision；从该 Trial 的 `provider_usage_event` 盖章已记录 token、cost（null 表示未知）与唯一
服务模型；从所引 Campaign 盖章 environment。账本记录的模型不是恰好一个、或 revision 事实不一致时，
返回写出实际值的 typed integrity error，该槽位没有可发布的运行证据。比较与度量工具的冻结模型检查
因此比较的是实际服务模型；Evaluator 不复述任何宿主事实。

collector JSON当前为schema_version 2，其usage把原ledger event IDs、token/cost/model与
Task lifecycle、Session树放在同一SQLite采集事务及同一canonical资源中。publisher只从已验真
bundle盖章，独立taskRuns.usage入口已删除。后入账会使旧采集与fresh collection不一致，必须
生成新资源，旧资源不改。完成工具可先于本次请求的用量回调，因此终态时间不等于费用封口。
旧v1采集资源保留历史字节；当前发布/metric执行只接受v2，不补字段、重算历史或fallback。

Evolution Opportunity建议预算与Campaign预算的`max_cost`使用同一显式合同：非负数字或null。null表示用户/Mission未声明费用上限，0保留零上限原义；缺字段仍是输入错误，不默认或回填。Campaign输入、持久化与history context共用预算schema，页面明确显示未声明状态。该字段不是实际费用、未知计价或新增花费授权；原usage事实、全矩阵max_runs校验和金额执行策略不变。

Metric请求显式以Run所携带的collector资源作为subject；评分owner仍是Evaluator Task。
Host精确读取canonical bundle，shell按其terminal Git commit/tree在本次调用的受管目录物化
根仓库regular文件，保留Git执行位，执行后随TaskArtifact execution关闭回收。相对cwd限定在
该副本内；绝对/越界配置是configuration_invalid。live_observation、嵌套仓库、symlink/gitlink、
不可移植路径和本仓库缺失对象是input_unavailable，不借用Trial现场或Evaluator目录。
独立Git对象库导入仅传collector字节不保证对象可达；忽略的构建输出不属于冻结commit主体。
每次attempt的schema_version 2记录subject资源、原Trial及commit/tree或live observation身份，
旧attempt字节保留。judge消费同一bundle及采集时选择的Message正文；原消息和provenance不
隐藏，这不保证盲审或证据业务充分性。query/aggregator继续归属Evaluator评分流水。
冻结spec读取经唯一MetricSpec schema解析，数据库更新时间不是评分定义；同定义可复用，
真实定义变化仍按原冻结契约拒绝。

Evaluation receipt JSON是测量结果的运输形式，其不可变身份不单独证明测量来源。
Lab评分Tool完成全部scorer后以原catalog TaskArtifact发布该receipt，使同Task可在Evaluation
发布前公开发现并读取，恢复时可继续发布原测量。历史receipt种类保持原样；不放开通用
engine_resource目录，也不据可见性宣称所有原生评分已进入Comparison。
`metrics.recorded`按当前评分owner Task和确切attempt资源，在原`engine_metric_result`读取
已记录结果，核对原MetricSpec与attempt的Task、iteration、status/value，返回原Trial subject及
measured/unavailable事实及原metric_result_id。未落账的独立JSON或另一Task的结果不能作为当前Task的新测量。
该投影的tool_request通过原manifest producer的Session/Message/call，在同一Task内读取不可变
tool_part_request，含原Part ID、Tool名称与完整input；running或failed outcome不改变原请求或
已落账评分。Core producer无Tool发生时为null；有Tool身份却缺少精确同Task请求则是完整性错误，
不得从当前调用者、后来receipt、同名Tool或时间重建。请求本身不定义同一Tool内部多次SDK评分的批次。
Evolution执行与发布共用原Campaign/Run上下文和同一recorded结果投影；publisher要求receipt的
slot、Trial、subject、完整冻结scorer集合/revision及声明结果与原生事实一致，再发布Evaluation。
unavailable先按其真实状态运输，不把raw_value=null解释为measured或0。已有跨Task Evaluation
导入保持原件，新Task重新评分仍归其自身账本。此约束不证明全部Trial已公开，也不解决从多次
真实metric执行选择观察的完整性；没有重写旧回执或新增测量ledger。

recorded observation同时投影评分attempt原snapshot manifest的完整producer；不从后来发布的
receipt推断评分调用。单份Evaluation的全部scorer必须有相同Task、原Tool producer和iteration。
当前Lab公开评分Tool内只有一次evaluate，故该规则阻止不同Tool调用的真实结果拼接；它不
定义任意SDK在同一Tool内多次evaluate的更细批次。不同snapshot可以属于同一调用，iteration
自身也不能唯一识别调用；不要求外层Tool成功来丢弃已经完整落账的测量。完整回执重新发布
保留原来源。TaskArtifact幂等复核沿原manifest实际snapshot_kind计算身份，catalog与
engine_resource分别可复用和恢复其相同字节，二者的身份保持区分。

`comparison-recommendation` 的模型面 payload 是空对象；Recommendation Owner 选择并完整读取
确切Campaign与Candidate（可附带Run/Evaluation，但它们必须属于该对）；测量与Review都不由它选择子集。
publisher在一次冻结Task catalog分页内，经`evolutionComparisonMembers`发现所有以自身盖章事实
绑定该对的已发布Evaluation（baseline臂candidate为null，candidate臂为该Candidate）及其确切Run，
补齐发布别名并完整读取全部相关Review，再经唯一比较器生成并持久化全部统计、可用性、置信度与
推荐字段，不要求模型重抄派生结果。Owner 完整读回所发布的比较后
再渲染文档与图表；测量槽位和统计公式保持原定义，计算输入与当前晋升身份按下述契约核对。目录不完整或provider错误不能
等同没有Review。这保证该目录快照中绑定该对的已发布测量及其Review集合，不保证未来证据新鲜性或业务判断正确。

Comparison的`calculation_inputs`由唯一比较器盖章exact Campaign/Candidate及实际消费的全部
Run/Evaluation/Review身份（含等值别名与已取代Review）；它与保留的同Turn宽来源图不同。
共享reader校验原直接来源和原件类型，重放、history与晋升使用同一当前Task引用索引。
History新鲜性解析保留同一Task在原Project及Catalog上界内的完整冻结Artifact上下文，包含全部合法导入别名与历史revision，
不能从显示的Campaign/Candidate重建精简引用图；差异仍只对照该冻结边界内最新的Run/Evaluation/Review目录。
实时晋升准入与提交新鲜性校验共用同一当前Task上下文reader，包含当前目录、调用者确切历史版本及原生Comparison直接来源；
不从其他Task补读源库，也不以三个显示定位符代替完整已授权别名闭包。
历史缺字段表示没有记录计算输入，保留原结果并公开COMPARISON_INPUTS_UNAVAILABLE、
promotion_intent=null，不能从宽来源猜值或改写历史。新比较的授权Campaign/Candidate必须匹配
实际计算身份；额外背景来源不扩大权限。Review新鲜性对照实际已消费Review，而非宽来源成员。
已发布且绑定该对的不同测量全部被消费；本契约不能证明执行了却未发布的测量或未公开Trial完整性，
未被任何成员Evaluation引用的Run也不从宽来源猜归属。

`integrity-review.revision`是可选的显式改判声明，包含`supersedes`确切父Review及`reason`；
未声明时是初始/独立审查，不取代任何记录。publisher校验同一Evaluation/slot、生产者和直接来源，
唯一`resolveEvolutionIntegrityReviews`校验完整父集合及无环并投影current/superseded原记录。
普通引用和时间先后不表示取代，不要求新增证据或自由文本finding同名。并列current分支的typed
findings全部进入比较，后续完整Review可显式取代多个分支；原件永久保留。history的review_history
逐项暴露真实状态，单项review投影只在唯一current时存在，不合成合并Review或写第二ledger。

晋升授权与尚未提交的执行（`requireCurrentEvolutionEvidence`）先核对该对的当前成员测量：
绑定该Campaign/Candidate的已发布测量不在Comparison实际输入（同一测量的发布别名除外）时，返回
`EvolutionComparisonMeasurementChangedError`及确切缺失locators；再核对确切Evaluation所关联的
当前完整Review身份，后发独立或显式改判Review未进入时返回`EvolutionComparisonReviewChangedError`。
不按结论好坏决定是否忽略。history在自身冻结目录上用同一差异公开`MEASUREMENT_SNAPSHOT_CHANGED`
与`REVIEW_SNAPSHOT_CHANGED`，保留原推荐，不提供该快照已知过期的promotion_intent。安装前检查仅为预检，最终检查与durable receipt写入
在同一个SQLite immediate事务中串行化：相关新测量或Review先提交则原manager按journal回滚未提交安装；
receipt先提交则后发证据不倒改历史。重试先识别已有receipt，按原journal清理并返回；
同进程确定失败按原journal回滚；cold中断缺长期receipt先按上文保全unknown，新的显式执行
再复核当前版本与新证据。恢复/feedback授权保持原契约。

Run/Evaluation的发布身份与测量身份分开：Evaluation publisher从已核验原生结果盖章
measurement_identity（owner_task_id及每个scorer的metric_result_id），不从回执包装猜评分发生。
唯一`createEvolutionMeasurementKey`供分组与别名闭包使用：Run仍以完整typed payload为事实；
有原生身份的Evaluation保留Trial/slot/scorer revision、值、状态、attempt及原结果ID，只将回执
运输身份排除，并按已证明的Campaign/Candidate原件及完整等值Run事实归一引用。scorer集合顺序
不创造新观察；不同原结果ID即使同分、同Tool或同iteration仍保持不同观察。历史缺少原生身份
表示未记录，只有完整原payload相等才是已证发布别名，不猜发生、不回填、不以值或时间择优。
`groupEvolutionMeasurements`按slot与同一key分组，统计只计一次，原locators全部保留。
不同Trial、结果、usage或terminal事实保持不同观察；仅运输receipt不同不证明另一次评分。
Review可引用同一测量组内任一确切Evaluation别名；原Review的显式取代scope不改变。
同槽多个不同观察由唯一`deriveEvolutionSlotObservations`派生，比较器与history共用：全部观察
都被消费，不按时间或数值择一。多于一个Trial Task、或同一Trial多于一个终态发生，为required
`trial_conflict:<slot>`；槽位有终态观察时，只由终态观察及测量它的Evaluation提供结果、资源与
scorer值，同一Trial的inactive/awaiting观察及其Review仍被消费但不供值。参与观察一致的事实被
采用：measured值多于一个为required `scorer_conflict:<scorer>:<slot>`，typed unavailable不提供值
也不与已测值冲突；终态outcome不一致为required `run_outcome_conflict:<slot>`；token/cost/activity
不一致只使对应资源差值不可用（`run_resource_conflict:<slot>`）。槽内全部成员Evaluation的当前
Review均生效。history只在上述Trial/outcome/scorer不一致时公开MEASUREMENT_OBSERVATION_CONFLICT，
多个一致观察的单项run/evaluation为null而scorer投影为一致值。
Comparison直接引用的Run/Evaluation通过该图可达，不要求baseline Run另抄Candidate来源。
此引用可达性规则本身不证明测量全集；成员发现的范围由上文目录合同界定，不能证明未公开Trial的完整执行历史。

在一次Comparison的实际计算集合内，Run.task_id与Evaluation.trial_task_id必须各自只归属一个
case/arm/repetition槽位；同一Trial的发布别名、晚到费用或继续/恢复不能变成第二个独立槽位。
`evolutionTrialSlotConflicts`是唯一纯身份计算：比较器把它写成required
`trial_slot_collision:<trial_task_id>`并发布inconclusive（已发布测量全部被消费，拒绝发布只会让
Owner无法披露），当前安装证据复核对已消费输入仍抛出携带确切Task/slots/原locators的错误。
history保留原推荐与原测量，公开TRIAL_SLOT_COLLISION并不给当前安装intent；
已提交receipt仍先重放。规则不跨Campaign禁止复用baseline，不选择同slot的不同观察，不按相同
资源字节合并不同Task，也不能证明统计独立或全部Trial已经公开。

同一测量的发布身份闭包由`expandEvolutionMeasurementAliases`唯一计算：在当前Task目录中，
以已选及成员Run/Evaluation的同一测量key补齐全部已证发布别名，再关联每个Evaluation别名上的Review。
publisher一次分页同时读取三类Artifact，固定同一upper/membership，完整read/select后发布比较；
不以Owner只传一个别名为由遗漏另一别名的审查。mutation在原receipt immediate事务中读同一当前
DB快照并使用相同闭包；history用自己的冻结上界。新的别名与Review在安装期间出现时也进入复核，
同证据显式Review更正仍按各自exact Evaluation scope执行，旧回执幂等重放保持。

多观察归约仍按真正测量组要求独立审查：任一组没有current Review或有unavailable审查，
该slot的integrity_review保持required unavailable；同一原测量的运输别名可以共用审查。
`evolutionMeasurementReviewCoverage`供比较与history完整性计数共同消费，不以一个slot内第一份
Review替代其余独立测量的审查，不要求固定finding类别。原审查仍逐件保留。
Run的terminal_event_id由原collector.lifecycle.terminalEventID盖章，非终态为null，旧记录缺失即
未记录。多份终态Run仅凭相同时间不能证明同一次发生；已知不同ID或同ID矛盾时间为发生冲突，
多份观察缺少原生发生身份为required trial_occurrence，不从时间/摘要回填。单份历史原件仍可读。

Metrics 域沿用 `engine_*` 表名承载评分流水，但写入边界归属 metrics store：
Package Tool经native/Capsule共同的异步Host RPC调用能力；`metrics.assertRecordedSnapshot`返回Promise<void>且发布器必须await，让完整性错误作为正常Tool失败返回。原生集合的底层同步读取与receipt immediate事务不因此变异步。

Evolution Comparison的`calculation_inputs.native_measurements`记录当前评分Task已验证的原生结果ID全集，以及相关但尚未被本次Evaluation覆盖的原结果/attempt/Run身份。`metrics.recordedSnapshot`共用原recorded权威验证每个结果，并核对异步资源读取前后原生ID集合不变。相关性来自实际Trial、collector完整字节身份和冻结scorer revision；原持久请求只补入exact Campaign/Run，不将Campaign当排他归属或同Tool/iteration当批次。未发布结果给required unpublished_measurement，原complete receipt可继续发布，部分发生不伪造Evaluation或拼批次。

安装与history共用原生ID集合差异。原receipt immediate事务同步查既有metric表，不异步读manifest、不建第二ledger；rename后新增行使提交回滚，已commit receipt仍先重放。Engine catalog上界与native写入不是同一序列：历史原推荐/输入保持，native差异明确为current_task_live，当前promotion intent不可用；不声称旧catalog cursor冻结了native账本。导入Comparison仅核对目标Task，源Task未运输事实保持未知；历史未记录native快照且当前有原生行也需重新比较，当前空集由原表直接证明。

指标定义与结果分别存入 `engine_metric_spec` 和 `engine_metric_result`。迭代编号随结果保存。唯一直接写入者
是 `metrics/store.ts`。任务、代理、引擎与界面通过该模块写入。

## session 域

> 实际 `sqliteTable` 注册以 `packages/opencorvus/src/session/session.sql.ts` 为唯一真源（含核心会话/消息/分片表、工具请求/进度/终态表、Provider 活动表、控制记录与事件表、提示词所有权与收件箱表、Worker Turn 描述符表与 Todo 表，权限表位于 `permission/permission.sql.ts`）；本文档只概括核心职责，不复制完整表数量。

Session 标题通过同一个事务 primitive 写入并发布真实 Updated 事件；已有事务的业务创建可直接使用它，异步调用继续使用 Session.setTitle。自动命名携带读取时的 expectedTitle，并在写事务内与当前值比较：匹配才提交生成名称，不匹配返回当前真实 Session，保留用户期间选择的名称。显式重命名不携带该条件。首次人类命名由持久化 Message 的 role=user 且 author=user 身份确定，允许其后已有其他输入；控制器/调度器的传输 user 角色不构成人类作者。流式标题生成沿用同一身份与条件写回，消息与模型请求仍保留真实参与者。
共享自动标题投影通过公共引用词法范围识别连续开场引用；存在业务正文时由正文首个非空行命名并沿用80字符上限。正文内引用、仅含引用的请求及非法前缀保持原有文本语义；消息、Goal目标和Task请求不改写，历史或用户自定义标题不批量更新。
会话内委派与分叉在选取业务行之后添加原有类型前缀，前缀计入同一标题上限，截断保留完整字符。恢复已有子会话时沿用已保存的标题。后台运行回执和工具元数据的 `forked` 取自登记的子会话身份。
流式标题助手的用户输入仅取首条人类消息的模型投影，生成任务由标题角色说明。空投影不请求生成。
流式结果的首个非空行与本地自动命名共用 80 个 UTF-16 码元的上限，截断保留完整字符。

`src/session/session.sql.ts`：

| 表                       | 作用                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `session`                | 会话树节点；关键列：`kind`、`parent_id`、`directory`、`permission`、`metadata`；不拥有 Goal lifecycle                                  |
| `message`                | 持久化 user / assistant 消息                                                                                                           |
| `part`                   | 消息分片（tool call / text / reasoning / …）                                                                                           |
| `interactive_artifact`   | 会话交互产物，MCP App 按消息和 `mcp_tool_call_id` 唯一绑定 |
| `session_control_record` | durable compaction / summarize 等控制请求；记录请求事实，不证明当前 Runtime 存活                                                       |
| `session_prompt_owner`   | Session 唯一物理 prompt loop 的 generation 与精确 OS process occurrence；仅在该 occurrence 已死或 PID 已复用后允许原子接管             |
| `worker_turn_descriptor` | Projected worker 的不可变 Turn identity、模型、tool projection、Task、dispatch lineage、精确 package revision 与哈希；restart 恢复真源 |
| `todo`                   | session 内 todo                                                                                                                        |
| `permission`             | 权限请求（project 级全量规则集）                                                                                                       |

**SessionKind** 固定在 creation time。唯一枚举来源是
`session.sql.ts` 的 `SESSION_KINDS`; 文档不复制成员列表。Projected worker 的
运行身份来自持久化 worker descriptor，不来自 SessionKind。

Session/Trace 是持久化历史与身份容器；Turn/Attempt 是一次模型执行；Runtime
中的 stream、取消句柄、MCP（Model Context Protocol，模型上下文协议）连接、
tool instance、callback 与 Promise 仍只属于当前进程。`session_prompt_owner` 不复制
这些资源，只用 generation 加 PID、process-instance identity 与 occurrence identity
证明哪个物理进程可以产生 Provider/Tool effect。它在 standby 期间继续存在，并持续
观察 durable user Message、runtime wake 与 `session_control_record`。普通待机还必须查询同一 Session
尚有 `pendingDelivery` 的输入；执行中入队的消息可能早于该 Turn 的最终 assistant，不能仅凭最终
assistant 的 timeline cursor 跳过它。该检查只唤醒现有循环，由原有原子 acceptance 消费输入；
手动与自动压缩的 session_control 租约使用当前会话的 Prompt generation 作为执行者，
每次尝试仍有独立租约编号。普通接管与 Mission 恢复在确认原物理进程死亡或进程号已复用后，
在同一事务中复核完整所有权，并随旧所有权一起释放同一会话、同一轮次的当前压缩租约。
控制请求与各自的 amended 修订分别按创建时间和编号升序排列。单项、列表与待办按相同规则读取。
每次修订完整替换载荷。新结算的时间严格晚于请求和已有修订，消费结果修订与 consumed 回执在同一事务使用同一时间。
读取时以消费时间为结果修订的上界。失败时在最新请求修订上叠加 failed 回执，终态和更新时间以唯一终态回执为准。
待办仅排除已有 consumed 或 failed 回执的请求。过滤和关联在同一查询中完成，仅判断有无待办时无需读取载荷。
控制请求的同编号重放核对初始语义，返回已经落盘的当前状态。显式指定的终态及失败原因须与原始回执一致。
创建和结算仅在实际写入新事实时追加会话事件，使用同一提交后的会话事件通知唤醒本地等待者。
控制的执行结果由原有终态事件决定。后继可复用已完成的检查点或重新处理待执行控制。
其他仍有效的租约继续遵循精确控制的唤醒或到期边界。进程内事件只用于降低唤醒延迟。
恢复中的 Turn 即使失去原调用方的回调，已经接收的输入仍属于当前轮次。
分区同时依据当前批次和已连接的答复目标，在轮次边界释放排队输入。
接纳批次按原可见时间线合并本次释放的排队输入和最新 assistant 之后的全部 user 输入；
跨 Session 移入的真实参与者输入即使未带排队标记，也与同批控制输入共同接纳。
队列标记只决定可见时机，不能缩小已交给本轮模型的新输入集合。失败重试仍复用原精确批次。
Conversation Agent 的状态集合由 transport-protocol 唯一定义。消息或 Session 身份本身只证明
记录存在；没有精确执行状态时投影为 `unobserved`。准备好的 worker descriptor、输入上的
`pendingDelivery` 标记分别证明待执行/待投递，可投影为 `pending`；精确 lifecycle 继续拥有
对应轮次的运行和终态。父 Task 或 Session 最新状态不能替旧输入补写执行事实。
reply peer 通过 accepted input Message identity 加入，summary peer 先按
本次 exact Session control ID 加入其 consumed/failed 终态；consumed terminal 必须与
该 control durable payload 中的 exact summary Message ID 绑定在同一个 immediate transaction。
新 compaction 直接使用 checkpoint publisher 返回的 Message ID，禁止按 source、时间或排序
重新查找；首次没有可压缩材料且没有已有 summary 时写入 typed failed terminal。已有 summary 且
没有 post-summary material 的幂等 no-op 显式绑定已有 summary；local callback 与 peer 只从
该 receipt 投影，不按 source 或 wall-clock 猜测。只有 OS 证明原 occurrence `dead_or_reused` 后才原子替换并
终态化废弃 assistant。服务重启只销毁 Runtime，不能使 Session、message、descriptor
或 durable coordination request 失效。

本地 Prompt 的同一 `terminating` 状态区分关闭接纳与释放资源两个阶段。终态结果回调
可见前，循环先依据精确结果匹配、其他已接入回调、待处理控制和 runtime wake，决定
继续当前 owner 还是同步关闭接纳；新调用随后等待原有 reusable receipt，再取得下一代
owner。资源释放只加入已经释放中的同一 owner，不能把“已关闭接纳”误作释放已启动。
手动压缩按其实际 summary/control receipt 完成并交付结果，不按最早调用方的 result mode
或最新一条 Message 推断。普通成功、失败、重复结果与取消继续使用相同的拥有者合同；
自动压缩和待机通知本身不是终态。此过程没有增加持久化队列或调度状态副本。

`SessionStatus.executionOccurrence`绑定当前接管的真实输入与精确Prompt拥有者，
并从唯一进程内executionStates派生已发布status。真实idle保留在该现状态中；
尚未有首次发布的输入为undefined，不能把getExecution的展示默认idle当作已结束事实。
物理取消receipt保存该边界的精确未结束输入，不按最后Message或pending callback猜测。

Compaction reads the owning Session's persisted messages once per attempt after checking Project
ownership. The caller supplies the source Message ID. Checkpoint selection, retained user inputs
and the previous MEMORY.MD document use that same history. Reading the previous checkpoint
still verifies its parent. The publication transaction checks coverage against the durable parts.

Compaction history reconstruction preserves the original dispatch authority input across incremental
continuations. During newest-first traversal, a completed assistant-step tail already encountered before
the checkpoint's source input satisfies that boundary immediately; reconstruction continues toward the
checkpoint's original anchor. Repeated compaction for the same source keeps that checkpoint anchor,
not the incremental source Message. Worker descriptor/Task authority checks remain strict. Invalid
historical markers are not rewritten or repaired by a different dispatch or a new Session.
The relocated summary's position in model history is not a durable chronology boundary.
Post-checkpoint material is identified by canonical Message timeline order; moving an old
retained tail after a summary in the Provider projection does not make it newly created material.
When the complete current request is actually over budget, an explicit tail_start_id with
uncovered assistant facts can support one productive full-tail compaction through the existing
repeated-range selector. Recovery of a control created before that checkpoint reuses its summary;
a new control created after the checkpoint can consume the retained tail. Their causal order comes
from the same Session's immutable session_event sequence, not wall-clock timestamps or model order.
Once a checkpoint covers that tail, concurrent or replayed controls reuse the completed receipt.
Retained user inputs within that checkpoint's covered source prefix precede the checkpoint in
model history. Coverage ends before its explicit tail and never extends beyond its source parent.
Uncovered tail inputs and subsequent or queued inputs keep their later positions. This projection
preserves canonical Message/Part identities and never replays a covered request as a new arrival.
Final request preparation belongs to the original Processor activity/attempt. A deferred budget decision
does not complete a model reply or publish synthetic Message/Part content. The existing loop consumes
that decision and owns the exact compaction control or typed budget failure. Accepted Task-root source
identity remains authoritative; ordinary empty occurrences follow their existing removal contract.
Cancellation during preparation settles the actual error before a deferred handoff can be consumed.
Budget failure persists its error, finish, completed time and original source identity; its visible error
projection does not require an additional host-authored assistant TextPart. Existing historical Parts
remain immutable. This boundary adds no persistent state or database schema.
Windows 物理进程存活权威通过内核 `NtQuerySystemInformation(SystemProcessInformation)` 活跃进程表快照读取：
只有目标 PID 仍在活跃进程表中、`NumberOfThreads > 0` 且 creation FILETIME 与持久化 `win32:<ticks>` 完全匹配时
才投影为 `exact_live`。即使外部仍持有已退出进程的 kernel handle，或旧 PID 被系统/高权限/PPL 等 `OpenProcess`
无法打开句柄的进程复用，只要活跃进程表中缺失该 PID、线程数为 0 或创建时间戳不一致，均必须投影为 `dead_or_reused`；
仅当系统调用本身失败或不可观测时才 fail-closed 投影为 `unknown_live`，防止 peer Prompt 或原生控制代理被过期 owner 永久阻塞。

跨进程调度准入不能读取进程内 `SessionStatus` 作为共享 busy 权威。一个 Session 的当前
共享执行事实要求同一数据库快照中 `session_prompt_owner` 的精确进程 occurrence 仍为
`exact_live` 或 `unknown_live`，并且有正在执行的输入或尚未完成的助手步骤。OCV2 第 5 版
在该行增加可空的 `active_input_message_id`，仅在当前执行者选定并验证实际用户输入后写入。
该输入占用本轮准备、工具续步和重试间隙。切换输入时替换为新编号，进入待命或关闭时清空，
释放和死亡接管时随原代次删除。旧代次不能改写新代次。迁移保留原归属与队列，初值为空。
这项占用不消费待投递消息，也不制造助手步骤。尚未完成的助手步骤由 `time.completed` 为空
的真实助手消息证明，仍须单独恢复和收尾。跨端取消使用当前轮次的输入身份。同一代次待命
且没有未完成步骤时可接收新一轮，已证实 `dead_or_reused` 的执行者不阻止接管。

操作者在执行准备或步骤之间停止时，关闭事务先核对本进程、代次、执行输入及取消目标。
对当前输入及同一助手已接收的批次按输入编号写入 `session_control` 事件
`operator_input_stop`，保留代次与类型化来源，只消费该批次自己的待交付标记。
结构化恢复或停止钩子续步已提交而新助手尚未受理时，控制输入与被续接助手的受理批次
共用同一停止请求。按控制引用的助手和原输入确认归属，后续独立排队输入保持待交付。
该事件证明操作者已要求停止，不构成助手答复。跨端等待、唤醒重试和调度恢复按会话与
输入读取该事实。已有真实取消答复时，公开重放返回原答复。停止时尚无最终答复的输入
重放返回身份冲突，后续输入使用自己的新编号。关机、上级任务取消与进程退出保留各自的恢复语义。

Recurring Session Automation 在 claim 已发布的 scheduled Fire 前，必须在同一个 immediate writer transaction
内重验该组合事实与 exact Fire/definition/delivery frontier。busy 时只获取绑定原 due occurrence 的
短 `automation` admission-delay lease，不创建 Fire、attempt、run 或 receipt；lease 到期后
下一 poll 重新读取全部事实。manual API/Tool run 在同一事务看到该事实时返回 typed running
conflict，同样不得先创建 Fire。

空闲 Session 的一个 Turn 可以按顺序接受该 Turn 开始时完整的待投递 user Message
批次。新 assistant Message 持久化完整的 accepted input Message identity 集合，且
`parentID` 等于集合尾项；删除这些输入的 `pendingDelivery` 标记与插入 assistant
Message 必须属于同一个 SQLite transaction，并发生在 streaming status 发布与
Provider 请求之前。准备重试或辅助摘要仍由当前持有者驱动。带有 `pendingDelivery` 的用户消息
不能作为执行事件的已接纳输入。首次发布状态前重新读取尚未接纳的标记，只缓存已完成接纳的身份。进程内 callback 与跨进程公开请求 replay 都按该持久化集合的成员关系
收敛到同一 assistant Message；peer 不得创建第二个本地 prompt loop。Session 尚未接受更新 user Turn 时，失败重试选择与
当前调用方 identity 相交的最新失败批次；一旦 Session 已接受更新 user Turn，旧失败
identity 的公开 replay 返回 typed conflict 并要求新 identity，不能用更新 transcript
重驱旧批次。该最终判定必须发生在真实 Session owner 准入之后：旧 replay 附着到更新
owner 时只拒绝旧 callback；旧 replay 因竞态先成为 owner 时也只拒绝自身 callback，并由
该 owner 继续处理已接受的更新 Turn。后续成功回复保持唯一权威；没有显式集合的历史
assistant Message 只接受其 `parentID`。该事务只消费投递标记，不得重写其余 authored
payload；已冻结的 Task-root causal fact 仍由数据库不可变约束拒绝修改。

**去掉的字段 / 索引**（旧文档还在提，代码已清理）：

- ~~`session.channel_key`~~ — Gateway 单例概念删除
- ~~`session_gateway_singleton_idx`~~ — partial unique index 已删

`gateway` 不再是 SessionKind；当前 gateway 是 control-plane HTTP surface / route（见 [03-control.md](03-control.md)），不通过独立 session kind 或旧 gateway 包承载。

Session 通过 immutable dispatch lineage 关联真实 Task 派发及其可选参考来源和 logical
`workflow_occurrence_id`；lineage 可以列出
一个或多个 `delivery_slice_revision_id` 作为证据主题，但这些引用不表示 Session 归
Goal 所有。Overlay 从真实 live/terminal Session、node evidence、Artifact Catalog、
reviewer artifact 与 Task Completion Decision 分别投影 current revision、独立
activity/evidence/review association 和显式 acceptance。各 facet 互不合成为 Goal
进度或 lifecycle；该 projection 只读，不回写 Slice，不参与调度或 Task 完成判断。

Session message 表按 Session writer 分层写入：`part` 的唯一直接表写入文件是
`session/index.ts`。Build、tool、server route、compaction 和 shell execution 只能通过
`Session.updatePart` / `Session.persistMessage` 等 Session writer API
创建或修正 part row，不能直接写 `PartTable`。普通片段更新须携带所属会话、消息与片段的完整身份，
在事务内同步历史索引，提交后发布同一可见片段的更新事件。

公开 Session shell 以调用方创建的 user Message ID 作为执行 occurrence（执行轮次）身份，
同一身份永不重新执行命令。input user Message、assistant、running `bash` Tool request、当前 backend
process occurrence 与该 Tool 的 `session_shell` execution lease 必须在一个 SQLite writer transaction
内原子持久化。跨 backend 竞争的失败方只能读取这一完整执行图，不得观察到只有 input 的中间状态。
spawn 创建的是等待 start admission 的 gated child；只有 child 的精确 process occurrence 已写入可变
Tool progress fact 后才打开闸门并启动真实命令。该初始 progress writer 必须在同一 transaction 内
assert exact shell lease 且确认确实新增 running progress；outcome 已存在时返回的 no-op 不构成 start
admission。child occurrence 不得回写不可变 request metadata。owner 在命令存活期间续租该 Tool 的
精确 lease；正常、abort 和 caught failure 均等待物理进程收敛，再在一个 writer transaction 内 assert
exact lease、按 Tool terminal → assistant terminal 的顺序写入，并以同一 transaction 释放该 lease。
fence loss 的旧 owner 不得写 success/failure terminal，而是从 durable graph 收敛同一 interruption outcome。

replay 只读取该 occurrence：精确 child 仍存活，或同一 Tool 的精确未过期 lease 仍有效时，返回同一
in-flight assistant；backend PID（Process Identifier，进程标识符）存活本身不证明该 shell 仍被拥有。
child 已死亡/被复用且精确 lease 已释放、过期或丢失时，把同一 open Tool 写成 deterministic typed
`process-execution-interrupted` error 并收敛同一 assistant，绝不生成替代 Message 或重跑命令。
旧版本遗留的 completed assistant 加 open Tool 仍须 terminalize 该 Tool；completed assistant 已是不可变
事实，不得为修饰历史状态而重写。

## 控制 / 工作区

| 表                | 文件                         | 作用                                                                              |
| ----------------- | ---------------------------- | --------------------------------------------------------------------------------- |
| `workspace`       | `workspace/workspace.sql.ts` | 多工作区代理元数据（路径、状态）                                                  |
| `control_account` | `control/control.sql.ts`     | 外部控制账号（email + url）                                                       |
| `project`         | `project/project.sql.ts`     | 项目根；`time_pinned` 是 Work Ledger 项目置顶状态的唯一来源，且不改变项目活动时间 |

Work Ledger 的置顶状态由各耐久领域拥有：Project 使用
`project.time_pinned`，Mission/Chat/Work 使用 `session.time_pinned`，Task
使用 `engine_task.time_pinned`。各领域 writer 只改写本领域的
`time_pinned` 并发布既有更新事件，不改写 `time_updated`；统一 Work Ledger
投影按 `pinned DESC, updated DESC, rowKey DESC` 排序和游标分页，Overlay 不保存
第二份置顶状态。
Task 详情和 Work Ledger 排序共用 Task 领域的持久更新时间，取创建、根会话更新、
已接纳输入及产物更新中的最大值。续页游标直接使用上一页最后一个排序候选的三项键。

活动 Work Ledger 在服务端按精确 Mission 根划分 Task 层级：只有能解析到同一
Project 中精确 Mission Session 的 Task 才进入该 Mission 的子列表；未归档且没有
这条根关系的 Task 是 Mission、Chat/Work 的普通顶层同级项，复用同一 Task 选择和
耐久操作契约。该划分发生在搜索、排序和游标分页之前，Overlay 不过滤或重建层级，
同一 Task 也不跨层重复投影。

Control Agent 的文本、tool call 与 tool result 只写普通 Session message/part；
不存在独立 `control_message` timeline。轻量辅助域仍按领域 writer 分层写入：
`decision_log` 的唯一直接表写入文件是 `decision-log/index.ts`，`quick_note` 的唯一
直接表写入文件是 `quicknote/service.ts`。Project delete 可以编排项目级清理事务，
但必须调用这些领域 writer API，不能直接删除其它领域表。

`project` 表的直接写入归 Project（项目）领域所有。`project/project.ts` 负责项目创建和属性更新，
`project/project-registry.ts` 在登记事务内维护沙箱目录，`project/identity-convergence.ts`
在身份归并事务内更新主记录并删除重复记录，`project/delete.ts` 在删除事务内移除项目记录。
其他领域和垃圾回收流程通过项目领域接口发起变更，不能直接写 `ProjectTable`。

直接写表须遵守上面的领域所有权。复核写入边界时应检查表定义和所有写入调用点。
`bun run check:database-migrations` 在内存数据库中重放迁移并与 `SCHEMA_DDL` 核对。
事务行为由 `packages/opencorvus/test/storage/database-transaction-contract.test.ts` 验证。
这两项检查分别覆盖结构和事务，写入者归属仍需按调用链审查。

## Project Storage Namespace

`project.id` / `project_id` 是后端 storage namespace，不是用户可见项目数。
同一 canonical project worktree / common Git identity 必须收敛到一个后端
namespace；一个目录下的多个用户可见 Mission / task 通过现有 Mission/task 记录
表达，不能通过制造多个 `project_id` 行表达。

Session、Mission 和全局 Task 的可选目录查询复用
`session/directory-filter.ts`。查询在同一数据库读事务中收集当前范围内实际存储的
Session 目录，用 `Filesystem.resolve` 与 `Project.samePath` 的既有词法语义匹配，
再以这些真实值构造 SQL（Structured Query Language，结构化查询语言）条件。
匹配发生在游标分页之前；省略或空目录保留原有全范围语义，合法未匹配目录返回空结果。
Project 内与全局范围仍由各领域查询决定，不以目录归一化改变所有权。该词法契约不合并
符号链接或物理别名，也不提供另一套前端路径规则、规范化列或目录缓存。

`Project.fromDirectory()` 与 exact-worktree convergence 是当前 namespace 入口。
重复 worktree 行只能收敛或显式报错；当历史 JSON/text 中存在
`/attachment/<projectID>/...` 这类嵌入式 namespace identity 时，不能盲改或复制
foreign attachment 来“修复”。Attachment bytes 的物理池在
`.opencorvus/.r/b/a`，但语义 owner 来自记录里的 `project_id` / durable contract。

## 辅助域

`task_plan`（`src/memory/task-plan.ts`）目前为历史只读投影，用于按 Session 读取旧版本已持久化的计划行，不是 Engine 调度或执行终态事实，且当前无生产 Planner 写入入口；列表和上下文树只读取当前 Session，历史计划格式和原始数据保持原样，不根据未知历史猜测恢复或重挂父子关系。

语义记忆的分块替换在同一写事务内先验证父文件 ID 与 Project ID 同时匹配；未知文件或其他
Project 的文件按现有 NotFoundError 领域合同返回，随后才进入原有受保护文件校验及分块/全文
索引替换。生产 writeFile 的创建或按 key 更新继续委托同一 writer，不建立另一写路径。
此写入约束不改数据库格式，也不猜测、删除或重写未知历史不一致数据的归属。

语义记忆显式 key 复用唯一规范化算法，规范结果为空时返回 InvalidMemoryKeyError
（`invalid_memory_key`）；只有省略或 undefined 表示无 key。合法 writeFile key 继续按同一
Project、kind 与规范 key 更新原文件身份及全文内容；真正无 key 继续创建独立文件。Tool 声明
说明同一合同，历史无 key 或重复记录不因新输入校验而被合并、删除或回填。

| 表                                                            | 文件                         | 作用                                            |
| ------------------------------------------------------------- | ---------------------------- | ----------------------------------------------- |
| `decision_log`                                                | `decision-log/schema.ts`     | **全局共享上下文**，append-only，所有 agent R/W |
| `workbench_brief_snapshot`                                    | `workbench/workbench.sql.ts` | 面板简报快照                                    |
| `memory_file` · `memory_chunk`                                | `memory/memory.sql.ts`       | 项目级长期记忆文件与分块正文                    |
| `task_plan`                                                   | `memory/task-plan.sql.ts`    | 任务计划记忆                                    |
| `quick_note`                                                  | `quicknote/quicknote.sql.ts` | quicknote                                       |
| `session_share`                                               | `share/share.sql.ts`         | 分享                                            |
| `protocol_event` · `protocol_inbox` · `protocol_delivery_receipt` | `protocol/protocol.sql.ts` | 协议事件、收件箱和投递回执 |
| `automation` · `automation_definition_tombstone` · `automation_fire` · `automation_fire_frontier` · `automation_fire_attempt` · `automation_fire_attempt_receipt` · `automation_run` · `automation_run_receipt` · `automation_delay_settlement` · `event_job` · `event_job_definition_tombstone` · `event_occurrence` · `event_job_fire` · `event_job_fire_receipt` | `scheduler/*.sql.ts` | 定时、逻辑 Fire、唯一物理交付 frontier、物理尝试、目标执行、Session admission 与事件触发 |

Scheduler 表按事实 owner 分层写入：Automation service 拥有 definition revision、tombstone、Fire、attempt、run 与 receipt；Session assistant-admission transaction 可以追加唯一的 `automation_delay_settlement`，并在同一事务追加该 one-shot delay 的 superseded run receipt 与 definition tombstone。两者共用同一个 transaction-local fact reducer，后者不是第二个 Automation service。 `due_accepted` 绑定一个精确 Fire 与 accepted input batch 的首次 assistant admission；同一 batch 的后续 Tool step 或重启续行复用该不可变接收事实，保留首次 assistant Message ID。后续步不重新竞争 Automation 接收 lease，也不创建第二个 settlement；不同 Fire、batch 或 disposition 仍属于接收冲突。Assistant admission 通过 `(session_id, kind, status, definition_id, revision)` frontier index 只查询调用方给出的 Session 集合中的 latest active delay，并按同一有界 definition page 批量读取 lease、Fire、run/receipt 与 attempt summary；它不扫描其他 Project 或全局 Automation。Active definition revision 在接收时发布一个 revision/due-bound scheduled Fire，并把它写入唯一的 `automation_fire_frontier` 物理交付权威。Claim 与 lease renewal 在同一 writer transaction 把 `available_at` 推进到 lease expiry；retry 推进到 receipt deadline；scheduled terminal settlement 原子发布 successor 并替换 frontier，manual terminal 恢复已发布的 scheduled Fire，pause/tombstone 与 one-shot terminal 删除 frontier。Global poll 只从 `(available_at, definition_id, fire_id)` index 读取一个 64-row due page；retained terminal Fire、future retry、旧 definition 与 live lease history都不参与物理扫描。Exact claim 在 immediate writer 中重验 current revision、frontier、Fire 与 lease；完整 immutable history 只在显式 history API 中归约。Event service 在一个 immediate writer snapshot 内以 active Project 的 `definition_id` cursor 分页读取 current definition，为匹配 Fire 分配 definition-local immutable queue position，因此 definition/tombstone、one-shot terminal 与 Fire acceptance 只有一个串行顺序。terminal receipt 复制该受 DDL 约束的 queue relation并且只能连续推进 FIFO frontier；head 查询先从 partial terminal index seek 最新位置，再从 Fire index seek精确 successor。accept、startup recovery、claim、handoff 与 lease recovery 共用该 reducer，retained terminal history 不进入物理调度集合；lease timer 醒来时重读 definition frontier，所以 terminal commit 后的 owner crash 不会丢失 successor handoff。Event 与 Automation 的完整 immutable history 都只在显式 history API 中归约。Tool、server route 和 engine 层只能通过这些领域入口创建、更新或删除 scheduler definition。Task wait 不使用 Automation 表，而是 `engine_task_wait_registration` 加可选 `engine_task_wait_settlement` 的 epoch-bound Task-control 事实。

Automation target membership 属于 exact physical definition revision。当前投影的 `id` 是稳定 `definition_id`，`revision_id` 才是目标关系与 Fire 冻结的物理修订。展示、后续定义更新、manual/due claim 与 retry/restart execution 通过同一显式 revision target reader 读取关系；projected caller 必须传 `revision_id`，Tool immutable receipt 传其原始物理 `id`。两者不能互相 fallback，也不得由稳定 definition ID 读取首版本项目成员。目标顺序保留对应物理修订的 position；不同修订与历史 Fire 仍各自保留真实目标事实。

公开 Automation 创建使用调用方请求标识派生独立命名空间内的首版物理 ID。首版定义及其项目位置关系绑定规范化输入，同一事务写入首个 Fire 和当前投递权威。写前重查同一首版使并发或重启后的原请求读回同一创建结果，现有后续版本保持各自的定义和目标。已提交的 tombstone 保留原身份并使创建回执返回 410。Tool 创建仍按工具调用身份及其已接收输入确认。

公开 Automation 更新以定义和请求标识派生另一独立命名空间内的物理版本 ID。原观察版与相邻的已接收版共同验证规范化后的完整定义输入。首次写继续以当前物理版本和执行租约为准，同一写事务先检查已接收版本，再追加版本和更新 Fire 权威。原样重放读取已接收版本，保留后续定义及各版目标。使用已绑定标识更换版本或输入返回 409，原定义已删除返回 410。Tool 更新仍按工具调用身份及其已接收输入确认。

公开 Automation 删除以定义和请求标识派生独立命名空间内的删除记录 ID。重放从相邻不可变定义版本校验原观察版，并用同一原名称与定义 ID 回执。复用同一请求身份更换观察版返回 409。第一次删除依据当前版本和执行租约，同一事务记录删除并清除投递前沿。Tool 删除及内部终态继续使用各自的来源和现有删除记录。

Automation physical attempt 在同一 writer transaction 冻结 exact lease ID、lease-grant ordinal 与 admission-time expiry；三者必须精确匹配 acquisition/renewal 时追加的 immutable `engine_control_activation_lease_grant`，attempt 对 lease/grant 的 retained foreign key 防止历史权限成为 orphan。后续 lease release 或 renewal 不改写既有 grant。Live admission 以 `(time_activated DESC, id DESC)` 选择 current lease，并冻结当时 latest grant ordinal；后续 grant renewal 保留原 attempt 的 immutable admission，不按 mutable live expiry 重新解释历史授权。

## Trace — 统一运行追踪（横切）

**代码**：`src/trace/index.ts`

替代旧的：

- `AgentTrace` — per-agent markdown dump
- env-gated `LLMTrace` — session 级 JSONL

**新设计**：

```
每个运行事件（task/agent 边界、llm.step deltas、tool.call/result、lifecycle 事实）
  ↓ AgentTrace.recordLLMRequest / recordHelperLLMCall / trace event writers
  ├─ 追加 JSON 一行到 <Instance.directory>/.opencorvus/trace/<sessionID>.jsonl
  │  以及 _task-<taskID>.jsonl（taskID rollup）和 _index.jsonl（manifest）
  └─ Bus.publish — overlay SSE 消费者实时拿到
```

**自动埋点**：`session/llm.ts`（`LLM.stream` 入口）+ `agent/runner.ts`（`runAgentSession`）+
`orchestrator/agent.ts`（`Orchestrator.processTask` wake）+ `task-api/index.ts`（helper 调用记录）。
Agent 代码不手工调 trace；命名空间是 `AgentTrace`，不是历史文档里的 `Trace.event()`。

## Bus — 全局事件总线（横切）

**代码**：`src/bus/bus-event.ts` · `src/bus/global.ts` · `src/bus/index.ts`

- 类型安全的 event 定义（`BusEvent.define(name, zodSchema)`）
- `Bus.publish()` 全局发布
- SSE 消费者订阅 → overlay 实时刷新
- Trace 双写的第二条路径

Task Conversation 的成员活动是持久化消息和工具事实的有界读时投影。
`MessageStore.latestConversationAgentActivityByExecution` 在同一读快照批量匹配会话、执行输入和回复，
对普通片段与工具请求的身份按时间和标识排序，空白片段按游标继续取。对话只给最近 24 个成员的
最新轮次补读历史活动。其余可见轮次使用当前消息页的真实活动，未提交轮次按会话独立识别。
持久化与实时预览使用同一传输投影。每项编码最多 2,048 字节，每轮按时间保留至多 24 项且
合计至多 8,192 字节。身份和来源路径不可截断，完整内容按消息与片段读取。

对话看板和控制看板使用同一套任务事实。对话仅查询最近 80 条引擎产物的定位元数据，
另按目标、审阅和文件差异投影需要读取特定种类。交付回执属于实际回复，任务以相邻结算时间
之间的创建时间划分资源，Mission 以通知的因果结算事件关联子任务，停止原因单独保留。
展开时通过 `GET /task/{taskID}/turn-artifacts/detail` 按 task 或 mission 范围读取验证后的目录。
同一任务的多次 Mission 通知共享任务范围和文件身份。精确引擎版本按修订号集合读取当前及历史
分区，逐项核对任务、产物、修订、摘要及目录完整性。原始内容仍按定位符通过 artifact-read 分块读取。

事件清单定义在 `engine/model.ts` 的 `Event.*` namespace。Goal 面板更新来自 Slice
revision、Session/dispatch、Artifact、review 与 Task decision 的真实事件；不存在
可写的 Goal 状态事件。

## Decision Log（重申）

- 全局共享 append-only 表。
- 精确动态 worker 通过各自 typed adapter 写入事实与契约；Orchestrator 根据 active package guidance 和当前证据选择后续 projected consumer。
- Adapter ID 与 SessionKind 只描述 ABI 或会话形态，不构成固定 Agent 身份、成员顺序或调度拓扑。
- **传 WHY 不只 WHAT**。
- 架构代理首次构造输入时，从同一次任务决策读取生成近期摘要和完整文档。存在记录时先原子写入任务根目录下的 `.opencorvus/.r/tasks/<task-id>/decision-log.md`，再向模型提供可由 `read` 使用的实际路径。完整文档按阶段分组，保留组内时间与编号顺序及理由。摘要按时间顺序展示最近至多 20 条，单条值至多保留 600 个码元，含路径的决策段总计至多 5500 个 UTF-16（16 位 Unicode 转换格式）码元。续接沿用原会话历史并交付实际增量，决策仍以 `decision_log` 为准。
- 任务删除事实提交后，首次清理及重试均按任务执行根清理决策文件，按所属项目工作树清理请求副本。决策文件清理仅针对该文件，失败回执标明任务身份和残留路径。
- 编排器的 `read_context` 按当前任务读取非 `review` 决策，按创建时间和编号降序排列。每页至多 20 条、5500 个 UTF-16（16 位 Unicode 转换格式）码元。首读传 `{"scope":"decisions"}`。若有下页，结果末尾提供包含 `cursor` 的完整参数，按原记录编号及该行已交付的偏移续读。记录追加不改变此前的续读位置。跨任务、已清理记录或拆开字符的偏移须返回明确错误。原始决策和完整文档保留原顺序。

## Task Input 与 Design Resource 语义

## Workspace 与受管 Git 子项

Workspace 数据库行不是 Git worktree 的创建或删除 receipt（收据）。当前事实源是
`workspace-lifecycle` durable publication occurrence：Database 实例、Project、Workspace 与
`creating` / `deleting` 共同确定 occurrence，immutable intent（不可变意图）在任何 Git mutation
之前冻结 Project generation、primary repository、managed directory、branch 与 branch target。
创建依次记录 Git registration、worktree readiness、Project sandbox ownership 和 Workspace-row
publication；只有四者完整时才提交 occurrence。删除依次记录 physical directory removal、Git
registration prune、exact branch retirement、sandbox settlement 和 Workspace-row retirement；只有
外部子项完整结算后才删除 aggregate row。重启与 API retry 都重放同一个 occurrence，不从目录是否
存在、最新 registry entry 或随机 worktree name 推导结果。

创建或删除在 journal 和任何 Git effect 之前，先在 `workspace_lifecycle_admission` 发布当前 frontier：
exact Project generation、Workspace identity、`creating` / `deleting`、`public` / `project_delete` authority
与 physical process occurrence。每个 frontier 通过 Database、Project 与 Workspace scope 直接定位自己的
durable journal，不枚举全局永久历史。Project deletion fence 和 Project identity convergence 都在自己的
SQLite immediate writer transaction 中检查这张表；Project 关闭阻止 `public` frontier，只接管同一
Project deletion fence 已发布的 delete frontier，Workspace row publication 也在同一事实源中重验 exact
owner。这样 create、public delete 与 Project delete/convergence 只能按数据库 writer 顺序线性化，而不是
依赖进程内锁或 Bus。启动恢复仅在物理 owner 被证明 `dead_or_reused` 后接管无 journal frontier；open
journal 继续同一 reducer。public terminal frontier 结算即删除，Project-delete terminal frontier 保留到
Project row cascade，使 Workspace row 已退休后的 Project retry 仍可直接找到其 frozen child receipt。

Project 删除在第一个 child effect 前冻结全部 Workspace rows 和其余 registered managed worktrees。
Workspace child 复用其 canonical deleting occurrence；没有 Workspace row 的 managed worktree 使用按
Database、Project generation 与 directory occurrence 确定的 Project-child journal。两类 journal 都
复用同一个 directory admission 和 Git writer lease，并在 Project deletion fence 下保留原 sandbox
snapshot，直到 final Project transaction 证明 Workspace set 为空、所有 child receipts terminal，才允许
删除 Project row。已经在 intent capture 前被证明不存在的 registered directory 仍保留在 registry
snapshot 中，但不会制造一个虚假的 physical cleanup target。

Project managed-child journal 把 device、inode 与 birth time 纳入 occurrence ID，并以显式 predecessor
连接同一 Project generation、registration/sandbox path 上的后继物理 occurrence。retry 只选择唯一 chain
head；每个 Project generation 与 frozen child path 使用自己的 publication scope，建立后继后退休已结算
的历史 predecessor，所以 lookup 与 retained history 都不随其他 Project 或永久历史增长。present namespace
必须匹配该 exact occurrence，只有 namespace 已消失时才能重放 head 的 frozen plan。因此 retry 不从已被
删除的 alias/registry 重新计算 child identity，同路径后继也不会被历史 terminal journal 吞掉。普通
garbage-collection（GC，垃圾回收）候选本来没有
Project sandbox owner；其 public removal plan 冻结“无匹配 sandbox 且不释放 sandbox authority”的事实，
仍须证明 exact Git registration、branch target、directory occurrence 和 ownerless marker，不能制造
sandbox ownership。Workspace/public delete 与 Project delete 仍必须持有并结算其 frozen exact sandbox。

`task.attachments` 只保存用户上传的中性输入。每条记录固定为
`intent="task_input"`、`source="user-upload"`；MIME（Multipurpose Internet Mail
Extensions，多用途互联网邮件扩展类型）、文件名和扩展名都不能推导领域语义。
`AttachmentStore` 只负责 canonical bytes 与 metadata sidecar，也不拥有领域语义。
物理 attachment 目录不保存第二份 Database authority，也不创建 `.authority.json`。
Project identity 和数据库内附件引用来自当前 Database；`Project.worktree` 是物理位置的唯一
来源。attachment bytes 位于 `attachments/<database-path-digest>/` 命名空间；同一路径的普通 reopen、
显式 reset 后建立的新库继续使用同一 bytes 命名空间，不同 SQLite 路径即使指向同一 Project 目录也不
共享 sweep 集合。该目录段只用于物理隔离，不是可变 marker、锁或平行 authority 文件。write 继续使用
每个 content-addressed blob/metadata pair 的跨进程锁、临时 staging、哈希、长度与 canonical
reference 校验。成功发布的 metadata sidecar 是 canonical 原件已交付的持久回执，未提交 Composer
尚无数据库引用，不能因此按年龄删除原件。sweep 保留数据库引用和已有 publication metadata 的
blob；仅未引用、缺少 metadata 且超过 grace period 的未发布孤立 blob 可回收，并在原 pair 锁内
重验 metadata 与年龄。metadata 损坏仍保留诊断原件，由正式 reader 报原错误。没有第二个保留
清单、租约或数据库身份 marker；dedup 返回已验证的不可变 pair，不为 GC 续写时间。已发布而
不再被引用的原件不自动按年龄清除；清理需要明确删除授权，不能从“数据库未引用”推导。
有效 publication 回执的媒体身份不接受后来的相同字节请求改写。pair 校验分别返回规范回执
与字节完整性；在同一发布锁内先比较回执媒体，冲突抛出 `AttachmentMediaTypeConflictError`，
公共 HTTP 错误为 409，包含原件 URL、已发布/请求 MIME 与诊断。该判断发生在 staging 或删除前，
即使 blob 缺失或损坏也保留有效回执的媒体；同媒体的字节修复继续使用原发布回执。
不存在有效回执的未完成/损坏发布保留现有 staging 修复合同。此修正不猜测旧版本已改写记录的原始媒体。
显式 `db reset` 必须同时删除 SQLite DB/WAL/SHM 与传入 Project 的 `.opencorvus/.r`；它不靠
项目文件中的数据库身份阻止或修复不完整的 operator reset。Project identity convergence 只使用
canonical Database rows、嵌入引用和现有 durable owner 检查，不读取文件系统 marker 作为平行事实源。

Overlay 手动文件、文件夹、拖放、粘贴和 host attach 的唯一入口先把 raw bytes 写入
project-scoped `POST /attachment`，composer 只保留返回的
`/attachment/<projectID>/<name>` canonical reference。后续 Chat、Mission、Task create
和 Task follow-up 都只传该 reference，不能在 browser store 或 JSON（JavaScript Object
Notation，JavaScript 对象表示法）请求体中保留 data URL / base64 bytes。
该操作的 OpenAPI 同时声明原始二进制请求体；生成 SDK 的 `body` 接受明确的 `Blob` 或 `File`，
以原字节发送，包括零字节文件。默认媒体类型是通用二进制，明确的 `Content-Type` 保留调用者的媒体声明。
SDK 参数绑定保留调用者明确提供的整个请求体，仅清理其自身未使用的空占位体。
二进制格式类型引用 `globalThis.Blob` / `globalThis.File`，与同名领域类型分离。
公开 Session message 在已验证当前 Project 与 Session lineage 后，以该 Session.projectID 绑定内部字节物化 owner；该字段不进入用户请求 schema 或原始输入身份。普通续聊的 canonical attachment、显式 binary 输入及 MCP blob 共用原 AttachmentStore 校验、存储和公开读取，不根据 URL、文件名或全局当前项目猜测归属。
全局 New Chat / Work 的空 Composer 和取消 picker 不创建 Project / Session 数据（显式模型偏好由既有 Overlay settings 保存）；一旦 picker 返回真实文件或
目录、发生拖放或粘贴，实际附件就是首个 durable input，由统一 Composer Project resolver
创建并激活一个匿名 Project，再进入上述严格 project-scoped ingress。后续首次 Session 或
Mission 提交复用该 Project，不能为附件建立 browser-memory 暂存源或第二个 Project identity。

Composer 的文件与文件夹是两个独立的有界输入集合：文件最多 10 个，文件夹最多 3 个。
文件选择、拖放、粘贴与 host attach 共用文件容量；移除后释放对应容量。文件夹选择必须走
host 的原生单目录 picker，得到一个真实路径后由
`POST /attachment/directory-reference` 校验并写入一份
`application/vnd.opencorvus.directory-reference+json` canonical manifest。一个根目录固定只
产生一个引用和一个 UI（User Interface，用户界面）卡片；该入口禁止使用
`webkitdirectory`、`webkitRelativePath` 或任何递归枚举、逐文件上传、自动压缩逻辑。

手动上传生成的 persisted `Message.FilePart` 必须带
`presentation="attachment-index"`。Provider replay 对所有 MIME 只投影稳定的
上传序号、filename、MIME 和 URL（Uniform Resource Locator，统一资源定位符）等索引信息，不读取 bytes。
有完整内容地址的手动文件同时给出 `read/write: attachment:<partID>/file/0` 和
`link: <URL>`。前者沿用历史附件定位符，读取和写入时可区分共享同一内容的各次上传，
后者供链接和按内容访问使用。目录仍使用原有目录地址。
每条用户消息中，手动上传的文件和目录按原顺序从 1 起连续编号，穿插的正文不占序号。
实际投影、压缩转录和压缩保留预算使用同一带序号的索引，工具返回件独立计数。
单次或分段转录都在原用户消息的位置转义并保留这份完整索引，再按转录内容计价。
同名同内容的多次上传各自保留原始读写定位符，文件夹沿用目录地址。
摘要中引用手动上传时以对应用户消息的索引为准。会话复制后，历史工具调用和
先前答复记录的是当时的地址，可能与当前副本中的上传身份不同。
该 presentation 是手动上传来源的显式逐文件契约，不得通过 canonical URL、MIME 或文件名
猜测。没有该标记的 programmatic typed evidence 保留既有 multimodal 行为，避免把 Build、
tool result 或其他显式证据输入误降级为索引。

压缩后重放中间用户消息时，手动上传索引、直接传入的二进制文件原件引用与原文共享单条初始分配和全局总字符预算。
先为最近入选的 12 条输入保留原文和能完整放入的索引前缀。相同正文的宿主项目记忆
更新由最近一条完整保留的提醒及其真实快照代表，原始历史和用户文字不变。
按宿主运行时部件契约识别的提醒独立计价和完整保留，正文裁切不拼接提醒。
多段正文按原部件裁切，保留身份、来源和图文相对顺序。能为每段保留有效摘录时，
短段优先完整保留，长段均分余量，各自按首部 60% 和尾部 40% 裁切。
空间不足时，各段共享一次首尾裁切，首尾仍留在各自的原部件中。
剩余总预算从新到旧补齐完整的附件前缀，包括初始分配放不下第一项的纯附件输入。
不挤占已保留的指令，也不越过同一批中放不下的条目。同名附件分别保留原部件身份。
带正文时预留安全裁切正文的空间，文件名及定位地址始终完整。预算核算与实际重放使用
同一索引文本，原件仍经原项目的附件读取路径获取。

Task 追加用户附件与受理消息使用同一事务。任务清单按项目内完整规范地址合并，
不同地址即使字节相同也各自可寻址，已有地址保留首次登记的显示名。
每次输入各自保留原始顺序及该次显示名。绑定资源须核对项目、规范地址、
完整摘要、字节数、媒体声明与实读原件。展示别名不改变首发名称或文件身份。
设计清单按基础媒体类型分类，为下游保留完整媒体声明和名称。渲染图片沿用自身
的附件名称，来源区域与原文档仍通过清单关联。

`frontend_design` 通过 typed adapter 显式声明本次调用的资源及 intent：

- 已上传文件使用 `attachment_bindings[{ attachment_url, intent }]`，URL 必须属于当前
  task / project，且 DB（Database，数据库）记录必须与 canonical metadata 一致。
- 本地材料使用 `materials[{ path, intent }]`。

供应商资源的获取、解析和文件命名属于专家团 package tool / skill / scoped MCP（Model
Context Protocol，模型上下文协议）；core 不识别供应商 URL 或工具序列。Package 将产物
落成 task/project-scoped 本地文件，再通过通用 `materials` 输入。物化的本地材料写入
`system_artifacts`，不能伪装成用户附件。调用方显式声明的 intent 被原样写入
`design_resource_manifest`；manifest 创建过程不能根据 mode、MIME、来源或文件名覆盖 intent。FrontendDesign Agent、continuation evidence 与
reference-parity Build 都只能读取该 manifest 投影出的设计资源。Reference-parity Build
缺少 manifest 或 manifest 中没有 `visual_reference` 时必须显式失败，不能回退扫描原始
attachments / system artifacts。

可渲染 HTML 不是 text-only 备注。`reference_parity` 调用中，显式声明为
`design_source` / `interaction_reference` 的 HTML 是结构、样式、内容和交互的 source
authority。Frontend Design adapter 在 worker 启动前使用现有 Node/Playwright 静态文件
renderer，把每个 HTML 投影成 task-scoped PNG，并在同一个 manifest 中追加
`origin=rendered_design_source`、`intent=visual_reference` 的 raster row；HTML row 与
raster row 通过 `related_entries` 双向绑定，raster 的 task artifact path 记录在
`artifact_paths`。这不是第二份资源目录：manifest 仍是唯一语义索引，AttachmentStore
仍是 byte store，PNG 只是 HTML authority 的可查看/可比较投影。投影失败必须暴露为
materialization/toolchain error，禁止改走 `greenfield_original`。

Browser Node sidecar 的唯一脚本输入协议是 `argv[2]` 中的 base64 JSON payload 与
`argv[3]` 中的精确 Playwright module path；Frontend Design 静态渲染、runtime visual
render、acceptance walkthrough、Browser webpage extract/render/runtime-state 与 Browser
Preview evidence/region/layout/scroll render 均消费这两个参数，不读取平行环境变量、空值
fallback 或从用户项目解析运行依赖。
截图输出与 source/reference 的语义来自显式字段和 DesignResourceManifest，不通过文件名中的
preview、render、source 等词推断。截图路径必须位于当前 Task 的 visual-html-skeleton
目录且为支持的 raster 扩展名；真实路径、解码结果、renderer provenance 和 fresh-render
SHA256 校验提供字节证据。capture 输出不得与显式 source_reference_artifact 指向同一文件。
`capture_frontend_visual_evidence` 仅对 sidecar transport/toolchain 失败返回稳定 error code、
signature 与 `retry_once_after_concrete_correction` disposition。Frontend Design Agent 仅能在
一次具体修正后重试；相同 signature 再现时保留当前 facts、记录 blocker 并自然结束 Turn，
由既有 partial Artifact / `domain_incomplete` settlement 收敛，不能在用户项目安装 renderer
依赖或继续探查 Host 私有二进制。页面 request/page/runtime validation 失败使用独立
`frontend_visual_evidence_page_validation_failed` 契约，要求修复页面后重试，不得误分类为
基础设施阻塞。

## Build Input Evidence

Build 输入由 Orchestrator 从 Task、Delivery Slice revision、Artifact、Finding、Attachment 和可见
Session message 临时渲染成一条自然消息与一组稳定 attachment refs。这个临时 read
model 没有公共类型、durable identity、active/current 状态或启动 gate，也不会复制成
`build_session_contract`、Pack 或 Manifest。

AttachmentStore 继续拥有 content-addressed bytes；Session message/file part 只保存
真实 provider byte binding。Build prompt 携带稳定引用和自然文本，真实
byte/project 校验发生在 AttachmentStore read/stage、SessionPrompt byte
materialization 和明确的 storage API 边界。服务重启后从原始 durable facts
重建消息，不读取 runtime/live aggregate。

Build 将校验时读到的原字节原子写入工作区的 `references/`，同名同内容复用，
同名异内容按内容地址区分。模型收到可读路径清单及逐项错误，通过工具读取文件。
重试受管 Build 时，在核对会话、项目与目录后从 MessageStore 读取普通附件和
已完成工具结果。若原件失效，只允许从当前项目或该工作区实际边界内的持久化来源
和已暂存文件恢复。候选字节必须匹配原规范地址的完整摘要，由 AttachmentStore
在原地址发布并保留有效首发元数据。恢复不得改写消息或工具结果。
缺少可验证来源时报告对应引用及错误，继续处理其余输入。

`filename` 是 display/provenance metadata，不是 byte identity。硬身份校验只能使用
project URL、`sha`、`mime`、`size` 和实际可读 bytes。
用户消息回放、工具结果和直接模型文件转换在执行项目内加载规范原件。读取前由调用方
提供拥有该输入的项目，地址只描述目标。按存储名读取同样核对完整摘要与元数据。
媒体声明与原件一致后才进行模型格式转换，保留首发参数和正文。专用 `read_attachment`
接受当前执行项目的规范地址或存储名。ACP 工具图片以会话目录所属项目读取，
Mission 和 Work 交接按调用会话的项目读取，保留规范引用、显示名及索引展示选择。
原件失效时报告校验错误。Mission 受理和消息落库须使用同一附件表示。Work 首次和恢复
使用工具片段派生的目标、消息及唤醒控制标识，在写事务中按目标会话与已消费的来源回执
复用持久化消息，避免重试增写文件片段。
规范附件引用保留首次发布名称；同字节、同媒体的后续调用可返回自己的显示名称，
不得覆盖首次来源元数据。结构化工具附件的内联 data URL 首发物化必须将该对象
明确提供的 `filename` 传给唯一 AttachmentStore writer，保留其显示来源。
普通字符串内联数据仍可匿名首发；不从周边文案猜名，也不追认改写已有匿名或
具名 receipt。显式下载动作使用同一附件 GET 的 `download` 查询传递
调用者文件名，强制 attachment 响应并读取同一已验证原字节；规范 source URL
及 `/reference` 不变。动作与图片 variant 不能合用，返回明确 400 输入错误。
公共附件 GET 对允许内联的文本媒体补全缺失的 HTTP `charset`，复用
`util/text-decoding` 的原 BOM/UTF-8 默认；已有声明及其他媒体参数原样保留。
规范发布 `mime`、`/reference` 和完整原字节不改写，命名下载复用同一响应规则。
Read 读取规范附件时沿用其完整首发 `mime`；大小写与参数只在现有
`baseMediaType` 分类时归一，不按物理后缀重新声明。Office、显式原件快照及
图片/PDF 读取共用当前执行项目的唯一 AttachmentStore writer 和已授权文件读取；
图片/PDF 直接返回规范附件，保留原 bytes、显示名称与媒体声明。
二进制读取与视觉工具从各自获准读取的文件字节计算内容身份。若输入已是规范原件，
先核对所读字节的大小和完整摘要。已准备的内容只有本次只读缓冲和附件库从缓冲
计算的摘要，供选区分组、视觉计算和发布共用。调用方不提供预计算摘要。
项目、媒体、显示名及存储扩展名仍在每次发布时确定。内容对象不写入会话或持久存储，
也不跨次读取缓存。已有文件、暂存文件和提交后文件各自独立校验，修复保留首发元数据。
二进制内容按顺序增量计算同一个摘要，每连续处理 256 KiB 后把执行权交还事件循环。
原件读取和等待发布权之前的准备在块间检查调用方的停止信号，保留原始停止原因。
获得发布权后仍在块间让出执行权，文件对的锁持有到校验、提交或失败清理完成。
归档导入用同一份已准备内容校验引用和发布。同步的 `describe` 仅用于描述地址，
运行路径传入已准备内容。文本页按授权读取器交付的块验证。
规范附件的 Read 文本页将原声明 `mime` 交给同一严格 decoder：使用原 BOM、
声明 charset、UTF-8 默认的现有 util 策略。单读和批读均以实际获准读取的完整字节核对原件
长度和内容摘要，分页窗口外的字节也参与核验。文本编辑版本从同一次读取计算，在整次读取成功后登记。
同项目快照复用规范地址，当前会话最近一次无歧义的上传显示名可以使用不同后缀，
下载名和来源标题保留该显示名。普通文件和授权跨项目快照仍由执行项目发布。
全原件字节准入与错误偏移、UTF-16 padding、分页和 UTF-8 修改来源合同保持。
项目文件与绝对来源在解析实际路径后，若指向当前项目和数据库的规范附件，内联正文和下载
均使用 AttachmentStore 单次校验返回的原字节和首发元数据。预览依媒体声明和字符集解码，
下载保留原编码。超过文件内联上限的预览只读元数据并核对大小，下载仍校验完整内容。
来源路径先按已提交的项目提升记录定位。普通文件继续按文件路径识别并流式下载。
规范 URL 解析和命名动作构造/解析由 transport-protocol 唯一拥有；下载动作不是
另一份存储身份，也不参与图片/规范附件预览判定。

后续修复必须作为新的显式 Task dispatch，从持久化消息、Task attachments、Artifact
references 与 Slice/Requirement facts 构造自然输入。Session 不持有 Goal retry
counter 或 retry workspace。已经存在的 provider file part 是真实 Session message
fact，可以复用；不得额外复制成 input manifest。

后续长期文件 owner 是通用 `artifact_file_ref`，不是 attachment-only
`attachment_ref`。在该表实施前，GC 仍可对 `/attachment/...` 嵌入引用做
harvest。

## Text file page boundaries

The ordinary Read tool, both Skill supporting-file readers and stage codebase reads use one text-page
collector for line limits, contiguous byte-bounded pages and complete file totals.
Its long-line prefix stays within the existing 2000 UTF-16 code-unit budget and
ends between complete code points: a boundary inside a valid surrogate pair moves
back one code unit. The 50 KB page budget applies to the actual returned text.
A page stops at the first partial physical line and reports the exact next
one-based `offset` and UTF-16 `column`; partial lines count as truncated even on
the last physical line. A column beyond one returns only that line. Once its
tail is complete, continuation moves to the next physical line at column one.
Invalid columns, including the middle of a valid surrogate pair, are explicit
read errors. Numbered output and preview contain the original text slice; paging
instructions remain outside it. Stage reads retain their default 300-line window;
ordinary Read and Skill text default to 2000. File bytes and physical line numbers
retain their identities. A single-line continuation cites its actual startColumn,
including a final page on physical line one. Columns do not apply to directory
entries or binary attachments/snapshots. This does not promise grapheme-cluster
boundaries or repair malformed source text.

## 相关文档

完成的助手消息在原子整批写入及正式会话导入时，共用同一初始行构造器：先在事务内保留可写入 Parts 的开放行，临时移除 completed、finish、error 以及依附 error 的 failureOccurrence、convergenceFailure、observationFailures；Parts 写入后再统一持久化完整原终态。临时行不作为对外消息发布，最终错误及诊断归属必须满足原 Message schema，已完成消息仍不可变。

- [17-code-work-agent-platform.md](17-code-work-agent-platform.md) — 动态 Agent 投影、runtime template 与 typed adapter 的职责边界
- [03-control.md](03-control.md) — Trace/Bus 如何流向 overlay

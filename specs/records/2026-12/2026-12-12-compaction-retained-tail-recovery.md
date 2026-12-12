# 实际预算压力下剩余尾段的有效压缩与控制恢复

## Recall

继续用户授权的本人独立分批迭代，不用子 agent、额外聊天/分支/工作树。先根因/影响分析、规格，再修复、聚焦正向测试、可见应用内浏览器2的真实交互/原图复核及准确 openai/gpt-6.1-sol 全流式业务验收，范围提交、fresh fetch/普通 merge/完整待推集审查和正常 push。凭据与完整模型目录成对使用已授权，请求不限；秘密不进入 prompt、日志、规格或提交。不操作原生桌面/用户进程，不修改 inbox-runner.ts，保留无关改动和171项原删除，不运行 UI（User Interface，用户界面）自动化。

前一已推送为ad641524d；本轮尚未提交的Unicode修复及原8→12边界合同属于当前任务，41项后端合同已通过，原状态/七个干净原件/全部差异均私存。完整Recall、公开输入/验收指标、原失败HTTP400与Unicode修复真实成功见 [Unicode规格](2026-12-12-compaction-unicode-boundaries.md)，这里不缩小未完成的两仓业务。旧70数据库/3档案/3467消息已真实只读验证；本轮基线16消息和首候选12消息已各自正常退出、凭据退役、一次冻结/验证，当前保护量3495消息，72数据库/3档案。tab99、100及所有旧根永久只读，不重开或克隆运行态。

已读AGENTS、两技能、02-data/06-provider/07-panel、历史压缩/Step05a、历史元数据批次的共享机制调查、CompactionCoverage、当前compaction选择/重复选择、runtime/agent-loop与turn-budget、SessionLoop控制消费、SessionControl与SessionEventLog、普通/Work inbox、恢复/permission/shell/wake入口，以及Mission acceptance checkpoint和公开summarize路由。全仓搜索定义、调用、重试/重启、串并行与项目边界；没有委托。

## 根因和影响分析（产品修改前）

### 实际事实与数据流

首候选准确Sol摘要有效完成，却只覆盖最初检查。北仓大结果作为已完成配对的assistant尾段被保留：真实Tool输出46620字符、truncated=true，原返回165069字节仍完整存在。正常请求的system估算2686 tokens、工具schema212194字符，消息70736字符，完整估算74980>阈值61440（capacity256000、用户测试threshold0.24）。既有preserveRecent默认25%容量并以触发线封顶，未按普通请求固定开销约束尾段；但这不授权缩小工具面或把阈值调高绕过原验收。

runtime/agent-loop在实际decision=compact时，因hasCompletedCompactionForSource=true、hasPostCompactionMaterialForSource=false而停止。后者按规范时间线和coverage正确认定：这个tail在checkpoint创建前已存在，并非“新的后续消息”。直接把tail重排到摘要后当作新增内容，会恢复历史摘要风暴。SessionLoop对任何同输入pending控制同样先复用已有摘要，现有repeatedCompactionInput本来能一次覆盖摘要与整个尾段，却被这两处共同保护拒绝到达。

根因是把“没有checkpoint之后新产生的内容”直接等同于“没有尚可缩减的真实尾段”，并把旧控制恢复与真正新建的压力控制合并成一个判断。旧修复解决了模型历史重排/旧控制重放造成的假进展，却未区分一次有效的剩余尾段压缩；只修选择比例不能证明任意工具开销下首摘要一定够小，当前完整请求的实际压力仍须驱动有效后续操作。

### 共享机制审计与边界

普通Chat/Work inbox、permission/shell continuation、wake和恢复均最终进入同一SessionLoop，再通过唯一TurnLifecycleAdapter调用AgentLoop.executeStep。合法Task root/编排/worker身份在同一processTurn入口验证runtime contract/activation，再进入同一预算kernel；没有按业务角色分支的压缩策略。Mission acceptance创建的是同一SessionCompaction控制（overflow=true），公开手动summarize创建manual_summarize或compaction_request并进入相同loop控制消费者。实际预测压力、步后usage压力和Provider确认overflow两段检查都须覆盖，不能只修当前Work入口。

正常与错误终态：首候选所有Provider活动已done且真实主机错误Message/terminal error已结算，未观察到取消、队列、唤醒或物理拥有者泄漏；这不意味着预算错误局部于该Work。串行同输入、下一真实输入和不同Project以规范Session/parent身份隔离；并行新控制、原控制在checkpoint发布后尚未消费即重启、已消费控制重放必须分别判定。测试将进入真实SQLite（Structured Query Language Lite，嵌入式结构化查询语言数据库）/公共writer/Session事件，而非仅模型自述或数组位置。

现有SessionEventLog在同一事务追加单调(session_id,seq)，control创建以control ID（Identifier，标识符）作ref，checkpoint以真实Part ID作ref。它能无歧义地区分control发生于checkpoint之前还是之后；不新增时间戳猜测、索引缓存、shadow state、轮询、工作流gate（流程门）、回执格式、字段或配置。既有版本21已迁移的历史事件继续权威，不更改schema（结构）、迁移、持久数据格式或旧行。

### 唯一修复方案

1. 在现有turn-budget的纯事实投影中单独识别“当前同输入最新有效checkpoint明确保留、仍有未覆盖assistant事实的tail”。使用tail_start_id与精确covered_parts、原始Part及既有可压缩Part集合，不将其改称post-checkpoint新内容，不将其它输入/Session的数据当作当前事实。新旧两投影复用同一Part类型判定，避免复制名单。
2. AgentLoop只在当前完整请求实际decision=compact及步后实际compact时，将此可缩减尾段视为允许现有压缩的事实；保留thrashing检查，skip/旧usage信号不能凭尾段重排自行触发摘要。第一次有效的重复选择沿现有repeatedCompactionInput完整覆盖latest summary+tail，不再保留同一tail；下一次请求如果仍不可缩减，维持明确预算错误，而非放宽阈值或循环。
3. SessionLoop消费控制时保留同输入旧回执恢复：有真实post-checkpoint新内容则按原路径压缩；只有剩余tail时，比较当前控制创建与该checkpoint的规范事件seq。旧控制/恢复复用原summary；真正发生在checkpoint之后的新控制允许一次现有全范围压缩。精确事件缺失属于明确完整性错误，不改用墙钟、数组顺序或另一个数据源。并行后到控制在新的checkpoint已覆盖tail后复用新回执。
4. 已知范围为turn-budget、agent-loop、SessionLoop与聚焦后端合同，02-data/06-provider相应契约；Unicode修复仍保留。所有拟改现有文件先保存原件和diff，保留inbox-runner及外部修改。没有新消息类型、权限、LLM（Large Language Model，大语言模型）工具选择或Provider协议变化；没有新数据库格式/版本或配置。

### 验收与风险

先用真实持久Message/Tool/summary checkpoint/control/Event数据复现有效尾段被拒绝，再修生产并重跑。正向合同覆盖实际压力核算、同输入两段摘要、控制在checkpoint前/后、同一毫秒下事件顺序、重读/重启恢复所依赖的持久事实、并行控制收敛、后续真实输入与多项目隔离，以及完整原Part继续可读。相关旧合同保持hasPost仅表达规范新内容，不为新能力恢复旧错误定义。

风险是误把重放当作新压力、反复覆盖摘要自身或误消费另一执行轮次。必须以最新checkpoint/真实tail覆盖和原事件seq证明一次真实进展；没有tail的摘要不会靠新增模型文本/状态自行获得再次执行机会。宽泛的Task/Mission生产调用面由共享代码审计和真实持久合同覆盖，本轮准确Sol实际业务先从Work入口完整通过，不冒称已经运行全部角色端到端。

修复后新的空final源沿原准确模型/成对预检重复相同6102码元公开盘点输入，要求两仓1500行/数量/6个样本、三真实附件和一次真实数量更正/续读通过；实际规范checkpoint覆盖剩余大结果并成功继续，完整原件不改写，所有准确物理流/逻辑活动按真实结果报告。原图人工复核、正常停止/原命令join/成对退役/一次冻结、保护链、当前文档和必要类型/模块检查、清晰提交与正常推送完成后才宣称整批业务交付通过。

## 当前状态

完成第二根因的实施前分析和唯一方案，相关生产文件尚未改动。Unicode候选已正常退役，真实业务仍未交付；不把Unicode摘要成功、41项局部合同或代码审计替代最终业务验收。

## 实际实施与局部证据

三个新增拟改生产目标最初diff为空，原件先追加保存。先把原SessionLoop的hasPost判断原样提取成真实生产调用的compact/reuse投影（没有改变行为），再用实际writer/SQLite/Event/kernel合同复现：原99687→a6e3ad/1，六项全部失败。第一项已证明同毫秒事件顺序及旧控制reuse正确，随后新的控制错误返回reuse；数据库重开、并行新控制、三种实际预算kernel路径同样返回停止/零新控制。不能将mock或缺失导出当作复现。

按方案新增独立的未覆盖tail事实投影，原hasPost的规范时间语义保留；两者复用Part集合。预测与步后压力检查允许此明确剩余尾段进入现有重复范围选择；skip/旧usage信号、thrashing限制不放宽。控制消费以SessionEventLog既有seq区分新控制与恢复控制，准确事件缺失抛完整性错误，不用墙钟或shadow state。原6项修复后99085→201f93/0，均通过。

扩展后原82695→8ba009/0：49项/155断言、五个精确后端文件通过，含同毫秒、数据库关闭重开、并行控制覆盖后reuse、两Project隔离、后续真实输入、预测/usage/确认overflow、Unicode与原checkpoint/continuation/分块折叠合同。未运行UI自动化，这些后端契约不是Sol端到端替身。新的空final实例保持原threshold0.24、完整工具面和同一公开输入；只复制代码/静态资产，不复制两个失败源的运行态。真实业务、最终原图、退出/保护链与交付仍未完成。

final已完成18有效摘要并继续实际工具调用，未再触发原预算错误，但后续73个新调用持续重复读取而未交付附件；完整失败与下一根因见[项目记忆权威](2026-12-12-project-memory-progress-authority.md)，不能用此称整业务通过。本人可见Stop后原运行器独占子进程exit0，95物理流中94EOF/1真实aborted、93逻辑92done/1aborted、无retry；源正常退役一次冻结并完整只读验证。所有旧源禁止重开。

补充真实验收仍保持阈值0.24与完整工具面：新源主业务若自行将导出直接保存文件、未产生大Tool stdout，则在同一新实例另建空Work，由网页发送两个真正用户输入。先只读了解现有公开程序和来源大小并等真实回复，再请求直接运行north导出显示标准输出、从完整原件核对1500行/总量/样本并生成独立bulk报告及JSON附件。这样以真实两轮业务产生已完成的大尾段，核对规范checkpoint实际覆盖与继续，而不是注入历史、伪造控制、复用失败状态或修改预算。主三份交付和source保持；该补充本身不是三附件主业务的替代。

final2实际同Session事件seq26创建原控制、29发布保留tail的checkpoint、30消费原控制、32创建新控制、35发布tail为空的checkpoint；大结果原件逐次165069字节与公开源+换行相等，证明新压力能消化旧tail并继续，原控制恢复没有被误当新执行。final3也继续摘要与调用，但bulk重新导出而未交付，不能据原预算拒绝消失称业务完成。首轮通过、后续预算/排序失败及未满足项见[阶段汇总](2026-12-12-compaction-continuation-phase.md)，[复核包](../../artifacts/2026-12-12-compaction-continuity-review.zip)保留实际字节、checkpoint及失败。

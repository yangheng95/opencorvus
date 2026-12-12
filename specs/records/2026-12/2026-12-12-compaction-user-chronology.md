# 已覆盖用户输入的交接顺序与多轮工具恢复

## Recall

用户要求本人持续分批迭代OpenCorvus，先根因/影响分析与规格，再修复、聚焦正向后端测试、可见GUI（Graphical User Interface，图形用户界面）真实Browser Use及原图人工复核、准确openai/gpt-6.1-sol全流式真实任务，提交、fresh fetch/普通merge/完整待推集审查及正常push后继续，直到明确停止。不使用子agent、新聊天、额外分支或工作树，只用应用内浏览器2，不操作原生桌面或用户进程。成对凭据和完整模型目录及不限请求已授权；秘密不入prompt/日志/spec/提交。保留inbox-runner.ts、无关修改和171项删除；不运行UI（User Interface，用户界面）自动化。

前批代码61dacbd553632ea57287908ba044a2b8366b79f6、证据9f1d8f75f248402c6427dea611f1a65a0f090772已正常推送；远端main精确9f1d8f，全部钩子通过。结束及新起点均216条状态、暂存空、与原状态集合完全相同。新私有compaction-user-chronology目录保存起点和干净message.ts原件。前批64项独立后端合同、类型/文档及首轮真实盘点三附件通过，后续数量更正和大工具结果恢复未通过，详见[阶段汇总](2026-12-12-compaction-continuation-phase.md)及[复核包](../../artifacts/2026-12-12-compaction-continuity-review.zip)。不能把前批叫作整组端到端完成。

旧75数据库源/3档案/3780规范消息永久只读，含前批final3的tab104/105；不重绑、重开、迁移、克隆运行态或重新冻结。只复用代码、公开输入与已完成正式Node构建的静态资产。全链前74源原67615→d1d2e2/0及最后源87321→5991b2/0分别完成完整schema/行/文件/目录/Git/跟踪核对。

已读用户AGENTS、既用benchmark-debug-template/computer-use技能、前四规格Recall、02-data/06-provider/project-memory、历史8e69acd814的causality规格与diff、filterCompacted完整投影/retained-users、compaction选择和重复选择、三个生产调用点、kernel状态收集/待交付分区/已完成回复、最新原始用户/摘要/实际preparedInput证据。全仓搜索定义、调用及相关后端合同；没有委托。

## 实施前根因与影响分析

### 实际现象和数据流

前批final3首轮只有一个用户输入，34步自然完成三文件和真实附件，数据/下载字节独立通过。第二轮更正最终61473>61440退出，独立两轮bulk反复从README/程序开始并重新执行同一导出。原件完整保留，Provider流本身成功，不能归因为坏数据、凭据、模型目录或队列重投。

原始字节和canonical创建事实与实际模型请求比较：更正12、bulk27个普通请求，将已存在的第二用户输入放在其后创建的checkpoint之后（preparedInput索引2为checkpoint、3为同一原用户输入），且checkpoint的parentID就是这个输入。交接phase已真实commentary，故不能继续用“阶段丢失”解释全部循环。真实预算日志表明少量读取即再次压缩，使该重放顺序反复出现；密文长度假说多数请求为0，已排除为本现场主要解释，未据此实施。

Message.filterCompacted先将summary放到初始anchor旁，然后在summary之后按原位置保留source用户及中间用户。完整折叠已把第二用户及工具返回写进checkpoint，但原第二用户仍位于summary之后。重复选择又从summary处slice，因而把同一已覆盖请求再次作为summary后的用户输入交给下一次compactor。普通执行和compactor同时收到“已做完导出”的交接记录，然后又收到原样“现在直接运行导出”的用户角色消息。现有verification-discipline明确真正新增用户输入在checkpoint之后优先；问题是投影把历史输入排成了这种形态，不能削弱正确的新输入权威规则或增加隐藏继续消息。

8e69acd814将checkpoint改为summary自身拥有，保护不可变Task ingress，并仅移动summary到anchor旁，source用户保持原位置；它根治了写入accepted用户的事故。后续retained-user机制保证原文/身份与引用，却在已完成折叠后仍把这些已覆盖输入留在summary后。这是视图顺序和覆盖边界缺口，不是要撤回append-only writer或改写历史。

### 覆盖边界与唯一方案

不是所有位于summary后的用户都应移动。tail_start_id指向source用户或更早assistant时，该用户仍在未压缩tail中，应继续位于summary之后；真正新输入及压缩期间新排队输入也必须保留为后续输入。只有规范顺序位于当前checkpoint的source parent或更早、并严格早于明确tail起点的用户属于已覆盖前缀；无tail时当前source范围已全部折叠。使用filter现有chronological/positions及既有parent/tail身份，不能按文案、墙钟、模型自述或重新计算的hash猜测覆盖。

在同一filterCompacted、retained-user选择完成后，将这些已覆盖的真实用户视图按既有规范顺序放到checkpoint之前；未覆盖tail用户、当前source之后的新/待交付用户及assistant suffix保持原边界。对象身份、role/author、原Part及已有有界用户视图不变，初始anchor继续保留。没有新用户消息、body包装、shadow state、配置、工具路由gate（流程门）、数据库结构/迁移或历史回填。缺失tail不能证明覆盖，不据此把用户归为已覆盖；沿现有缺失tail投影合同处理，不增加另一个事实来源。

### 共享机制审计

三个生产消费者均在SessionLoop：普通/Work/Task/Mission的Provider步后读取、durable loop状态/待交付分区、控制消费者交给compactor的历史。它们使用同一MessageStore规范逆序流，不能将模型视图数组当作新持久时间线。当前lastUser按真实role查找；完成回复/standby明确排除summary，source parent身份不因移动视图而改变。pending分区仍按原pendingDelivery/attached-target处理，不能把压缩期间新增的排队用户移入旧覆盖区。重复控制恢复和并发新控制仍按已交付SessionEventLog因果顺序，不能通过重排放宽旧控制重放。

预算的post-checkpoint判断继续使用规范Message时间线/covered_parts，不从新视图顺序推断新事实。repeatedCompactionInput仍以最新有效summary起点选择，已覆盖用户移到其前后就不再被同输入重复消费；未覆盖tail及真正新source继续可达。Task worker anchor的descriptor/Task authority校验、不可变accepted ingress、流式请求及最终结算保持；其它Project/Session不共享局部positions。实际调度writer/唤醒/重试/恢复owner没有变更；本轮须覆盖同毫秒、重开、串行新输入、排队输入、并发Session及多Project，而不是以一个Work通过判定局部问题。

### 风险、未知与验收

风险是错误移动未覆盖source、把真正新/排队输入算入旧前缀、遗失open-assistant新增suffix或改变Task权限。先在实际writer/SQLite（Structured Query Language Lite，嵌入式结构化查询语言数据库）/checkpoint/MessageStore生产filter上复现顺序，再改产品。正向合同覆盖完整折叠、tail在source前/同/后、后续真输入、压缩期间排队输入、retained中间用户、持久重开、open suffix与Project隔离；明确当前模型序列、原角色/Part和重复选择输出。原相关过期“summary紧挨anchor而covered用户随后”的顺序断言按新合同改写，其它正向合同保留，不运行UI自动化。

新空源沿原threshold0.24、完整工具面、同6102码元公开输入和准确模型预检；网页真实Send，首轮三附件、同会话north第7行+4更正、独立两轮完整stdout恢复都需实际完成。必须验证普通请求中已覆盖用户位于checkpoint之前、未覆盖/新输入仍在其后，独立核对原件/产物/全部样本和HTTP下载字节，三个旧附件继续有效；人工原图复核。预算余量是否还需独立修复目前未知，若顺序修复后仍失败按真实请求继续定位，不调高阈值、缩减通用工具面或添加主机流程选择。最后正常退出/原命令join、成对退役、一次冻结/保护链、当前文档/类型及必要检查、精确提交/普通合并/正常推送，再继续。

## 实施和后端验证

仅调整`Message.filterCompacted`内真实用户的模型视图顺序，不改规范消息、Part（消息片段）、writer、输入接纳、Task权限、schema、工具面或阈值。有效9项基线2通过/7顺序失败；同毫秒用例先证明writer把相同时间输入规范化为单调顺序，再复现缺陷。修复后10项新合同38断言通过，相关8文件共71项独立正向后端合同均实际通过：10新顺序、21完整性/本地真实流、8 retained-tail、6 open suffix、4重启恢复、6 Task权限、12会话记忆、4单步流和map-reduce。初次完整回归两处旧顺序失败；修正后暴露同一真实流测试中的再次压缩旧顺序，更新后定向重跑通过（22554→b68490/0）。两份失败原日志保留，不能把原失败整组说成一次全绿。夹具end时间、并发清理和不可变summary错误已先修复，没有据此改产品。

当前后端类型检查退出0；docs:check 362 ops/26 groups通过。正式运行器为`bun packages/opencorvus/script/run-tests.ts`，选择`test/compaction-user-chronology.test.ts`、`test/compaction-integrity.test.ts`、`test/compaction-retained-tail-recovery.test.ts`、`test/compaction-open-message.test.ts`、`test/compaction-recovery-boundary.test.ts`、`test/compaction-task-authority.test.ts`、`test/memory/session-memory.test.ts`及`test/session/compaction-single-step.test.ts`；最后只重跑`--test-name-pattern=publishes the completed contract`。未新增或运行UI自动化。

## 准确模型和真实页面验收

私有candidate启动因观察器SessionPromptState导入误删退出，0请求/0消息；58766→25ca86/1已join，配对清理、源字节一致、一次冻结和只读复核通过。修复脚本后全新candidate2，tab106可见首页原图复核后才预检：credential usable、catalog projected、实际`gpt-6.1-sol`、streaming true。复用的只有代码、公开输入与正式Node构建的静态UI，没有旧运行态；43通用工具、threshold0.24保持。

| 对象 | 实际结果 | 独立证据 |
| --- | --- | --- |
| 6102码元原始任务、两仓盘点 | 32步自然完成三份报告及附件 | 每仓1500行，north3377250/south3387750；全部六样本、原始用户字节、源/完整导出字节、三附件HTTP200/Content-Disposition/下载字节通过 |
| 独立Work两轮：只读准备→直接大结果 | 两轮共28步自然完成MD/JSON两附件 | 直接stdout仅一次165069字节，预览44262码元并标truncated；恢复完整保存结果、全部行数/总数/样本、源字节和两个下载通过 |
| 同会话north第7行原值+4 | 未满足；14个新增规范消息后由本人GUI Stop | 原件和初次三产物字节仍保持；实际总3377250/样本21，目标3377254/25；4次重复读同一报告及每轮predictive压缩，没有修正交付 |

本人通过可见Browser Use发送全部真实输入，点击五份附件看到Download started；实际打开盘点MD、CSV、JSON及bulk MD，查看总数、六样本、Unicode库位及原件证据的原始截图。初次MD下载点击时页面仍重排，未观察到下载反馈；按最新可见状态再点击后确认Download started，不能声称所有首次点击均已成功。截图包括加载中现场及最终已加载复核，加载图不冒充完成图。

真实preparedInput与规范parent/tail逐一核对：更正7次请求中3次明确tail未覆盖用户，用户index3在summary index2后；4次完整折叠，用户index2在summary index3前。bulk18次完整折叠请求也全部是index2/3。所有匹配摘要phase commentary、模型准确且stream true。证明修复同时保留真正未覆盖输入和覆盖边界，不能据此宣称更正任务已完成。

## 未完成与下一批调查

更正后出现独立的续做余量/重复读取问题：规范输入只有两个真实用户，新的工具调用ID及规范消息持续增长，不是队列重投的同一调用；3→4次报告读取后每次都触发predictive压缩。真实runtime.agent-loop日志例：62244、62388、61805 > 61440；摘要仍明确保留+4要求、预期3377254/25、已读报告、尚未写入等事实。不能把模型自述当作根因，不能断言更正已自然报预算错：本次是本人在反复读/压缩证据充分后GUI Stop。有效工作余量、摘要目标和下一轮状态消费的具体根因尚待代码/完整请求审计，下一批先落盘分析再实施，不调高测试阈值、隐藏通用工具、改写原件或加入流程gate。

同项目并发还观察到主会话的Saved comparison包含bulk文件；`SessionSummary.computeDiff`取该会话起止snapshot的整个目录比较，`savedSessionChangeGroups`保留此观察区间身份。它尚不能证明bulk由主会话执行，也没有据此改写工具归属；截图和两会话规范工具记录保留供后续核对。首次附件点击反馈的时序现象也保留为待核对，未基于猜测补UI。

## 收拢和证据

原candidate2命令30164→cddabd/0；80物理请求，79完整EOF、1本人GUI Stop中断；75逻辑活动74done/1aborted、0failed/retry。成对凭据副本已退役，源auth/models逐字节一致。一次冻结原2103→93a2dd/0：102表、322文件、848跟踪文件、80规范消息；实际只读复核74483→2a6c66/0完整schema/行/文件/目录/Git/跟踪一致。tab106/107及两个源永久只读，不重开、重绑、克隆运行态或重新冻结。

此前76数据库源/3档案/3780消息完整链62023→3e4389/0通过；纳入本源后77数据库源/3档案/3860规范消息。新源与旧链分别完整核对，不用可变源码hash代替行为验收。原171删除及无关修改、inbox-runner.ts保留。

[原始截图、公开输入、真实产物、正向检查与未完成证据](../../artifacts/2026-12-12-compaction-user-chronology-review.zip)。当前只交付输入顺序的明确修复，数量修正仍未通过，持续目标未完成；提交和正常上游同步后继续下一批。

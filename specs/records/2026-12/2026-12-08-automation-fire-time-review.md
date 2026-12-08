# 自动化触发的创建与开始时间

## Recall

用户要求本人持续按批迭代直到明确停止；不用子agent、委托、新聊天、分支或worktree（工作树）。先完成根因和影响分析、记录spec（规格），再实现、保持可见GUI（Graphical User Interface，图形用户界面）的真实Browser Use（浏览器操作）与截图人工复核、聚焦正向检查、清晰提交、最新上游普通合并和正常推送。只使用应用内浏览器，不操作桌面或原生文件对话框。禁止UI（User Interface，用户界面）自动测试、DOM（Document Object Model，文档对象模型）/组件/文案/快照/像素断言。现有auth.json与完整models.json成对、准确openai/gpt-6.1-sol、全部流式且请求不限已授权；凭据不进提示词、日志或提交。遵循已读benchmark-debug-template，用户的手动网页验收要求优先于自动化评测建议。

上一批f10d301199c303c5510d559ee8ec4d0349c7d8af修复Schedule三项只读动作误授权，11项正向检查、真实Sol两阶段和14张本人复核原图通过。原push77789→27a7fa/0，98ac2f/0独立核对HEAD/上游/真实远端相等、0/0、index空、原179条状态和五个共享索引完整保留。两阶段原source/observer已正常退出、凭据/目录副本成对退役；完整schema/表行/文件/目录/Git/轨迹保护链2334，旧源永久只读，不重开、不克隆旧DB（Database，数据库）或伪造消息作为新端到端。

本批从当前Git状态与源码重新核对，原用户171项删除、5个共享索引修改与3个未跟踪目录保留。无版本、发布、标签或PR（Pull Request，拉取请求）计划。

## 已读材料与全仓影响搜索

已读上一批规格及原始工具/API（Application Programming Interface，应用程序接口）事实、12月6日真实到期交付记录；task-control-plane公共状态投影与Automation/Event/Mission边界、02-data不可变事实合同；automation-projection单条/当前frontier/分页批量路径、automation-service创建/暂停/claim/attempt/Run/history、automation-fire-frontier、automation.sql和已交付baseline；global路由Fire schema、SDK（Software Development Kit，软件开发工具包）生成器及生成类型；overlay的automations服务使用真实Run而非Fire历史。全仓检索AutomationFireProjection、AutomationFireHistoryView、Fire startedAt和三个last_run投影调用点。未发现另一个公共Fire时间实现；禁止用接口包装再造一份时间状态。当前检索未发现UI自动测试，本批不运行无关现存测试。

## 可观察现象、根因与深度

上一批真实暂停配置的未来Fire，在创建时保存，scheduledDueAt为2031-01-01、state为scheduled、attemptCount=0、runs=[]，但工具/HTTP历史返回startedAt=创建时刻。本人已经在两个真实页面和原图看到这个字段，两个准确Sol答复都只能原样保留并说明不能据此判断已运行。对应投影在上一批提交没有变化，原完整持久化和API事实可只读复核；这不是依据命名或模型自述猜测根因。

直接触发是公共history调用projectAutomationFireInTransaction→唯一reduceAutomationFireState。后者在有Run时取最早Run.started_at，无Run时直接使用Fire.time_created，混合了计划身份创建与执行事实。计划Fire提前创建是正确机制；问题不是提前执行。首次尝试在lease已授权后写AutomationFireAttempt.time_created，Run另存目标执行started_at，失败于目标预留前也有真实attempt。旧代码虽正确将零attempt/零Run归为scheduled、并让lastRun排除scheduled，却仍把创建时间放入startedAt；仅修界面文案或依赖模型解释不能根治公共事实混淆。

Fire时间投影同时被单条历史、当前Automation投影、exact Tool回放和分页批量frontier读取。批量路径只有attempt总量/失败数/最新receipt，缺少最早执行时间；因此只改HTTP路由或单条reducer输入会形成双源。last_run三条路径和同到期时间的排序也必须一起核对。public Run.startedAt仍指各目标实际Run，不改变。现有scheduled/manual_api/manual_tool、session/project/global、local/worktree、delay和Mission目标共用此投影；状态、任务轮次、持久身份、lease/attempt/receipt、重试和恢复继续使用原唯一机制。

截至目前没有队列、唤醒、恢复、并发或终态异常证据；这是同一不可变事实的时间投影错误，不据此宣称执行异常。若后续真实验收出现任何调度异常，立即按共享机制横审全部生产入口、Task/Mission/Session occurrence（执行轮次）、正常/终态、重试/重启、串并行与多项目隔离。不能把单个通过当全部调度正确。

## 实施前方案、公共契约与风险

Fire新增createdAt，唯一来源为不可变Fire.time_created。startedAt改为number|null：取真实attempt.time_created与Run.started_at全部执行证据的最早值，集合为空时null；不使用计划创建时间、到期时间或零值替代执行。保留两类参与者自己的事实，不引入旧协议兼容、影子状态、dual write（双写）或后备时间路径。不同目标Run保留各自startedAt，首次失败/重试仍保持同一Fire首次执行时间。单条和批量只向同一个reducer提供等价的最早attempt时间，批量保持固定SQL（Structured Query Language，结构化查询语言）查询预算。

Fire排序使用计划到期、不可变创建时间、ID，与既有frontier SQL顺序一致；不用nullable开始时间填补排序。所有服务/HTTP/schema/SDK/文档同步单一契约，生成代码经现有SDK生成事务更新。既有DB行和已交付迁移完全不改；这是派生API语义修正，没有持久格式或schema演进，因此无需数据迁移。旧事实中只存在Run时仍直接取该真实执行事实，不伪造attempt或重写历史。外部客户端须接受未开始Fire的null和新增createdAt，相关风险在当前架构和本规格写明。

聚焦正向检查覆盖真实服务创建的未来Fire→createdAt精确、startedAt=null；真实失败于目标预留前的attempt→最早attempt时间；重试/多个目标Run→首次执行时间与各Run时间；单条与批量lastRun/状态/nextRun/失败数一致。使用生产HTTP和Schedule工具读取确认公开返回；局部fixture证明投影契约，真实模型/网页验收单独进行，不把fixture冒充端到端。不修改或运行原claim测试中的无关负向断言，新增独立正向文件。必要时复跑上一批3项Schedule正向调用。

## 新真实任务与验收指标

新建独立runtime/空DB/北南Git项目，沿用overlay未变且已正式Node构建的446资源，逐资源HTTP验证，不另启Vite或虚报新构建。先打开可见/ui并保存原截图，再放行成对凭据与模型目录的流式预检；分别证明凭据可用、模型已投影、实际请求准确Sol。

准备一条2031年未来自动化，目标为独立北区项目，明确准确Sol与只读业务提示。本人在Scheduled详情检查暂停/未来状态、Never与空Run历史；通过网页Run now执行一项真实任务：读取独立项目README内合成业务事项与金额，原样保留零值并返回明确表格和总额，不修改文件、不委托其他任务。Run now是本批明确的功能验收，来源应为manual_api，不伪称自动到期。真实生成的Work是产品原编排器执行，不是Codex子agent。本人查看真实Run成功历史、原Work输入/工具/结果和截图。

在独立主Work通过原生Send要求从真实列表取得ID并读history，比较未来计划Fire的createdAt/startedAt=null及真实手动Fire的实际开始和完成。真实checker核对生产API、实际工具输入输出、不可变DB事实、自然消息、精确模型流、原项目文件与Git基线。模型自述或成功标签不能代替数据验证。不故意制造真实Provider失败、重启或并发来扩大本批范围。任何未知或未达标如实记录。

收尾正常退出原observer/source，实际句柄join为0、完整流/逻辑终态结清、成对副本退休且原权威全文保持；规范消息与全源只冻结一次，安全证据和相关索引落盘，文档/类型/聚焦正向检查与人工复核后范围提交，fresh fetch（新取远端）/普通合并/完整待推集合审查/正常push及实际远端核对，再继续。

## 实施与聚焦正向检查

automation-projection的唯一reducer现从真实attempt和Run时间集合取最早值，空集合明确为null；移除以Fire创建时间替代执行的旧表达式。createdAt只从不可变Fire.time_created投影。单条与分页批量路径传入等价最早attempt值，原批量SQL语句数不变；当前投影排序改用到期/创建/ID，与已有SQL frontier顺序一致。AutomationService公共Fire返回、global严格schema与现有SDK事务生成的openapi.json/types.gen.ts同步。Run自身字段和调度状态/身份/控制流没有替换实现；DB schema仍为15且旧行未改写。task-control-plane增加唯一时间合同，API参考文档通过现生成器重渲染，Git事实确认参考正文没有变化，不虚报文档内容变更或网站发布。

新增automation-fire-times三项正向检查：真实create→HTTP（Hypertext Transfer Protocol，超文本传输协议）→ScheduleTool完整未来Fire的创建和null开始；实际runNow于目标预留前失败并以正式claim进入第二attempt，核对首次真实开始在三条投影和多目标Run完成后稳定；独立Run事实证明开始来源和每个目标原时间。局部Run fixture不充当真实Provider端到端。初始fixture直接终态写回执被现数据库frontier保护拒绝，随后暴露漏填回执ID，以及错误把恢复函数当成创建下一计划的函数；分别修正为先推进frontier、显式回执身份、正式ensure下一计划。原失败log/receipt保留，未降低任何产品完整性校验。最终完整原命令13742→e3c599/0，三项时间合同和上批三项Schedule权限合同全部通过。63338→d260b0/0完成后端typecheck；17766→992c4a/0完成现SDK生成/类型构建，Git仅两处对应schema/type改变。API文档生成09ac73/0通过。

## 新真实模型和可见页面验收

新source为pfAlLJ/runner-44684-72mXha，53333/ui，预检前先打开可见应用内浏览器并保存00原图，才放行成对授权的准确Sol流式预检。73718b/0逐HTTP核验446个沿用的正式Node资源及精确模型投影，不虚报新UI构建。

准备配置atm_hSDS5XIr48Aj4RcD4oyd，2031年锚定并暂停；本人看见Settled“Never”和空Run历史后只点击一次Run now。其manual_api Fire为atm_holR6UTXqgXj9bbPlxWD，真实Run为atr_automation_23f331e8ce8fdc738ee3f3dd02a0196b，实际Work为ses_automation_93751217716ae7eb0dac580413c55760。本人通过原运行条目进入该Work，展开原编排器输入并查看真实Read README.md、三行原名/状态/金额（0/1200/800）及2000元总额；再返回Scheduled详情，原Run已自然succeeded，原按钮恢复可用。Running阶段的结果恢复提示属于已有HTTP不确定回执机制；未重复点击、重新运行或重启原source。模型选择初始短暂加载后准确显示GPT-6.1 Sol，不按中间状态报告模型缺失。

主Work ses_h1wwJqWKzzJGkT42hFVH经原生Send提交只读核对。准确Sol自然list→history，明确返回原计划Fire createdAt=1796739908336、startedAt=null、attemptCount=0/runs=[]，以及真实手动Fire createdAt/startedAt=1796739998080、completedAt=1796740047228、一次成功Run。本人逐张查看05/06/07中的原始数值、两种语义和原运行JSON；模型正确区分Fire与Automation创建，以及手动执行与自动到期。query没有触发或修改配置。两Work为Ask me，未放宽权限、隐藏工具或合成消息。

只读业务checker比较完整自然输入、模型实际工具输入/输出、生产API、不可变Fire/attempt/Run事实、全部业务表格和总额、原README与两个Git基线。初次checker错误把合法相对Read路径按仓库cwd（Current Working Directory，当前工作目录）解析；按生产语义改为相对该Project解析，0b560e/0重跑通过。实际query4条完整消息、业务Run3条，加预检2条，共9条规范完整消息；8个物理准确Sol请求全部200/EOF（End of File，流正常读完）、6个逻辑done，不把物理流与逻辑调用混算。没有重试失败或未结清物理读取。

实际observer45018→ac8c48/0，健康200后source42917→38e7c0/0，配对副本成对退役，原授权auth/models全文保持。333b7c/0分别从正式MessageStore完整读全部9消息并与两个Work API全文比较，然后只冻结一次全部92表、158文件348166字节、3个Git源与4条完整轨迹。独立schema SQL（表/索引/触发器/视图定义）、表行、文件/目录/Git/轨迹全文保护通过，链2334→2343，原源永久只读。上一批原源另在77260→6b6f6e/0全文保护通过，不重开或重冻。

安全[原图、事实和业务checker](../../artifacts/2026-12-08-automation-fire-time-review.zip)17项755396字节，9张本批原图加1张前批原始复现图，共10张均本人查看，全文回读330aa8/0。00为预检前可见页面；01是历史加载中帧，01b才是稳定未运行状态。前批原图明确标为复用证据，不称为本批重跑的基线。包不含凭据、模型目录内容、DB、原Provider请求或私有完整事件流。

真实Provider验收覆盖一次单项目手动执行和独立自然历史查询，不声称自动到期、重启、多目标Provider或并发矩阵通过；局部正向检查另覆盖重试和多个目标事实。未观察队列/唤醒/恢复/终态异常。本批没有UI源码、持久格式、版本或发布变更。最终范围固定为三个后端实现、一个正向测试、两个现生成文件、当前架构、本规格、证据包和三处仅本批链接的共享索引；保留全部原179条用户状态和五个共享索引正文，收敛记录由实际提交/上游普通合并/正常推送与独立远端receipt保存。

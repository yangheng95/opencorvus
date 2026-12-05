# 手动执行中的工作导航

## Recall

用户要求本人持续迭代直到明确停止，不用子agent/委托、不建branch/worktree。现有auth和完整models成对授权，精确openai/gpt-6.1-sol全部流式，请求不限。先读代码/测试/配置/历史和全仓同义路径，完整根因影响分析落spec再实施；真实桌面原生交互/本人目视截图、非UI聚焦正向测试、实际任务/规范来源与产物、范围提交/fresh普通upstream merge/完整pending归属复核/正常push原实际join与独立远端，再下一批。禁止UI（User Interface，用户界面）自动测试（DOM、组件、源码文案、快照、像素），不伪消息/隐藏双路消息、host教模型工具/流程gate、fallback/双源、无效源码摘要验收。凭据不入prompt/log/spec/提交，不动用户进程，不发布Release/tag/PR。

前批d476307e833a914a762ccbcf0c428f762eb07251修复手动长请求等待时面板从未/空历史的假象；只复用原唯一timer及runningAutomationID，无后端改动。8文件90新增2删除，222 ZIP成员2522896raw/1483561zip/0真实凭据值命中。原push69092→73d1cc实际0/完整hooks，fcb464独立HEAD/上游/实际远端一致0/0/index空、178状态、171原用户删除/五共享索引原工作bytes保持。全新双项目两阶段各一次manual_api Fire/两Work、原CSV所有记录/Decimal22.20与24.30/完整report四字段、自然orchestrator输入接受关系、真实Read/publish/source/原件/规范持久与export全部通过；基线19 EOF/18逻辑done/21全消息，候选18 EOF/17逻辑done/20全消息，均0 Provider重试。各92表131文件3Git4trace，原runtime/观察器实际join后正常退役/配对副本退休，仅一次冻结后只读。最新guard13818→916a4c实际0保护618全消息和全部原表行/文件目录/Git/trace。候选p首次命令退出1后自然自修正、误抄observer join chunk在任何freeze前修正为原cc954e/0及原错误回执均保留，不改写成全程无失败。两个本批页932/936关闭，旧离线905 debugger限制在prior-chain，用户Gmail未动。

本批继续computer-use与benchmark-debug-template。新scratch opencorvus-iteration-20261206-manual-work-navigation，开始178状态不变。只复制普通p/q CSV、请求和成熟checker/runner，不复制旧DB/Session/automation/结果。上批候选CN03原图已本人看见两个running Session入口disabled，与当前HEAD该行相同；从已提交evidence.zip取其不可变真实成员并全文核对原图，作为既有观察证据，不启动旧运行、不当UI自动化截图基线。此批只启动一个全新候选真实任务，不虚构第二次旧基线。

## 已读与全仓检索

已读前批Recall/方案、当前07-panel手动运行/原始回执/Run历史与会话导航合同，ScheduledAutomationsPanel runningAutomationID/mutationOwner/load/loadRuns/performRun/openRunSession/onCleanup及唯一automation-open-session控件；ConfigDialogHost scheduledVisible/retainedDraft/scheduledMount/registerScheduledAuthor生命周期；main openAutomationSession/selectConversationWithUILifecycle及Mission分支；api-state configure/captureApiAuthority/current authority和api/automations serverSettledRequest/原requestID存储/确认。已全仓rg定义、调用、同义按钮和权限范围。当前触及的scheduled-automations/automation-run-http-settlement/automation-project-targets测试为纯数据/网络合同，不含UI自动断言，不运行来冒充页面复核。

正式事实：唯一mutationOwner互斥真实save/run/status/delete写；runningAutomationID仅由该owner(action/run)派生。Run历史只接受正式当前API连接和definition下的真实session，openRunSession调用唯一现selector并closeConfigDialog；Work按原persisted experience/directory进入真实Session，Mission仍要求原productPillar。配置页只保留真实编辑草稿，关闭可卸载无草稿面板。cleanup只abort listRequest/runRequest两个只读查询，不取消runAutomationNow正式长请求。API authority仅server/credentials/native rotation改变，directory上下文改变不renew authority；同服务器打开另一Project的原manual响应仍可按原requestID确认。未确认结果始终保留同server origin/path+definition的requestID，不通过“最新历史条目”猜回执。

## 根因、影响与实施前方案

可观察现象为上批真实候选CN03：实际两个Run均running、有独立Session和项目，工作入口与写控件一起disabled；即使进展已显示，操作者也无法从此处进入运行中工作查看自然模型活动。直接触发为当前manual run长请求尚未返回且mutationOwner存在。控制流根因是automation-open-session复用Boolean(busyAction())这一写互斥条件；打开已存在Session是只读导航，没有和编辑/删除/状态/Run now同样的写冲突。旧修复刻意只处理正式读刷新，未扩大到入口导航，这里不是另一个调度/队列/唤醒/终态失败。完整上批Fire/两Run/自然stop/产物/Provider收敛事实已排除该观察属于执行未启动；未执行的Task/Mission/restart/重试矩阵继续未知，不把单例当共享全链路证明。

唯一改动：现automation-open-session的disabled条件改为有busyAction且runningAutomationID不等于当前automation.id时禁用。因此当前manual run等待期间保留原Session selector可用；保存/状态/删除等写期间仍按原规则阻止该入口，写按钮不变。只读导航不新增Run/唤醒、请求ID或选中Session状态；不以host代码教LLM流程，不旁路路由、复制工作或合成running/完成消息。复用同一mutationOwner/派生ID，无新flag/配置/timer/fallback；07-panel补读导航与原长请求确认关系。

影响面为共享面板的历史Session导航（包括当前manual run和同定义已有历史）；执行目标选择、公开API/Schema/持久数据/模型prompt/配置/版本不变。当前Work真实验收，Mission selector保留原productPillar契约，Task/Mission桌面覆盖不预先声称。核心风险是打开Work关闭设置页时原请求仍进行中、目录切换及后续回执处理；必须用真实长任务点击入口，观察实际工作仍运行及自然结果，再返回同定义证明paused/一个manualFire/两Run/同自然输入和stop/两正确独立原件，不能点击Run now补造结果。API连接切换仍由原authority拒绝，不做兼容或影子回执。原组件卸载后的内部状态不进入新页面，若实际观察到回执/导航异常先追查，不预设成功。

实现前保存两目标文件干净diff/原bytes。纯UI不新增/运行UI自动测试；类型/Node生产构建、双语/renderer/architecture/docs与真实桌面正向行为，非UI若被事实要求才补聚焦正向服务测试。本批不清理死代码或无关债务，无新缩写/公共约束/数据迁移需求。先落实此方案，再在候选实页按截图结果迭代。

## 实际任务、环境及验收

仅启动新隔离标准开发/ui runtime/DB、普通p/q两个独立Git项目，成对授权auth/models分别usable/projected/实际精确Sol流式；不单独Vite服务，不用旧库，不修改系统时钟/host TestHooks/模型工具流程。使用前批普通CSV语义，p/q同相对名但全数据不同，Decimal（十进制精确计算）完整报告分别22.20和24.30、分组顺序/金额字符串如expected-reports；模型只读各自真实CSV、实际Python核验所有记录/全部字段、Read实际JSON发布完整原文，不进入别的项目，不联网/安装/Git/config、Task/Mission/独立agent。请求不限，复用现180秒无活动超时而非固定总时长，定时唤醒<=60秒不持续盯日志。

本人原生新建项目/local/仅p与q/Sol、未来一天COUNT1规则，Save→Pause→一次Run now。看到两个实际running行后，在原请求仍等待时直接点击q工作入口，截图实际Work正在执行和自然工具活动（不能用加载中或已成功图冒充）。必要记录正式partial Run/Session/Provider快照，把实际导航与该轮身份绑定。工作自然完成后看完整q原文/下载；返回原定义核对同一manualFire/两个Run/status paused/原未来规则保留，再看p原文/下载。英文/中文控件与错误摘要需完整接当前语言，恢复原中文/System偏好；实际模型原文保留。

沿已有正式checker只读验证精确definition/revision/成员、future sibling与manual Fire provenance、原lease grant/每Run终态、自然orchestrator prompt/wake_reason/接受stop、全部输入字节和四字段Decimal结果、真实Read/publish/source/HTTP/原生原件、生产canonical/原export。UI只能本人真实交互/截图目视，不做DOM/文案/像素自动断言。任一共享调度/恢复/并发/终态异常立即横审全部生产入口、Task/Mission/Session occurrence与正常/终态/重试重启/串并行/项目隔离，禁止以模型原因或一次通过降级。

完成后关闭自有页、另次fresh inventory确认，不动旧905/用户Gmail；原观察器join/health200/全physical+logical收敛、原runtime正常退出且paired副本退休，再只一次冻结完整三Session/所有表行/文件目录/Git/trace。只读保护618历史与本批，不重开旧源；范围提交、普通上游merge/完整pending审查/正常push原actual join与独立远端。当前产品修改及新候选任务尚未执行。


## 实施、真实复核与交付

唯一现有automation-open-session按钮允许当前manual run owner期间的原Session导航，其他写owner条件保持；写控件、模型流程、API、原始请求ID与存储均未改。07-panel补原Selector、关闭配置页和同API authority下原回执合同。实际修改后类型26523→914ff2与Node Vite85794→62e6a2均实际0；双语897a7c、renderer1490e0、architecturecea10c通过。446资源32255781B复制21449→3d569b实际0后才启动，084488正式HTTP逐资源全文核对通过。

全新隔离root GReC0w/runner-11816-EWit9Q，原runtime4563/P11816/57662，预检ses_harvtQkOw5a0QE1fd1Te分别usable/projected/精确Sol流式；原观察器10220/P9288/20b1f5正式200。原工具结果遇上下文压缩后，从本对话原实际call_19e5e45306f44503a1404bd07c3b11e8回执恢复10220；没有重开观察器、猜编号或补造join。仅原生新建940，选择p/prj_hCQUSzM7nSmoJ7MkbmjN与q/prj_hJigOkfIzjPFUJHwFd7h、current checkout/精确Sol；未来DTSTART:20261206T224704Z/COUNT1保存定义atm_hgxrVK4mN9fnKcZwzzKv，Pause形成第二正式revision，再在英文界面仅一次Run now。

本人看见04原Running按钮及写操作仍disabled，两个实际running工作链接蓝色可用；在原请求未返回时点击q，05原图显示同一真实Work仍Running，真实CSV读取和自然命令活动，未把loading图或已完成图充当运行中验收。原生click1796510889356、Work截图观察1796510898248，正式37秒时partial快照bd372e在1796510911900仍两Run running；均位于startedAt1796510874701与completedAt1796510941532之间。绑定q真实ses_automation_a37c87908a182ebde61eec147858277b/原Project/实际URL，无DOM、源码、截图或像素自动断言。此次验证约14.7秒点击、23.5秒Work观察，不能称测得即时渲染延迟。

工作自然完成后本人看完整q原文24.30、返回英文原定义07看见paused/两Succeeded/Run now恢复；恢复中文/System后08同原终态，再从原历史打开p完整报告09看见22.20。所有分组大小写、顺序和金额字段亲眼复核。两份原生Download实际为p「成本汇总 (5).json」、q「成本汇总 (4).json」，各269B；a20386全文相同，不以同名/同长度推断来源。ae6bbb正式checker通过一个manual_api Fire atm_hm0cYk3dcbdEg4bi3Mdd/单attempt/精确lease grant/两Work自然orchestrator输入和接受stop、完整prompt/wake_reason/各自CSV全部行原字节、Decimal全部报告字段、实际Read/publish/HTTP/source/产物所有权。future sibling cal_automation_acc4dbdc482d2ec56b687d674fb1d1f8保持scheduled/0attempt，paused的nextRun为原future时间。aeeb91生产canonical/全消息持久/原export/完整原件与项目隔离通过。

原观察器10220→b6370a实际0（1333事件42工具观察），5d731f正式健康200/全18物理HTTP200 EOF、17逻辑done/0重试，原runtime4563→d7c680实际0且成对副本退休/原源auth和models全文保持。cf24c8记录原实际join；088516只一次生产全消息冻结（p9/q9/预检2，共20），c77e53只一次全92表131文件394492B/3Git/4trace冻结。自有940关闭后独立fresh inventory只剩旧离线905和用户自有页，两者未操作；公开归档只留opaque tab IDs，不披露用户页标题/地址。

如实保留工具边界：首次实施helper假设目标CRLF而实际LF，062265在写产品前assert退出1；随后误启动的两检查虽退出0，明确排除为修改后验收。保留原bytes后修helper，2b1c87真正应用，重新完成上述applied类型/构建。一次私有shell引用打印语法失败后换安全读取，无产品写入。CUA闲置重置后按新inventory恢复；visibility能力不支持且没有创建tab，fresh inventory确认后去掉该可选项正常新开940，不要求用户前台操作。一次报告Expand恰遇自然消息重排未保留展开态，fresh实际idle状态再普通点击成功，没有再Run now。交付工具首次66b2ca误把capture的控制台摘要definitionID当文件字段，实际文件为definition.id；仅已生成三工具文件，未改业务，修正该只读字段并全文确认三文件一致后45150d通过，所有原业务源未重冻/重跑来掩盖失败。

本批实际覆盖paused双项目手动执行中的当前Session导航与原请求自然收敛；未执行Task/Mission、API authority旋转、重启恢复或Provider重试矩阵，不宣称这些通过，也未观察到调度/唤醒/恢复异常。UI纯改动不新增/修改/运行UI自动测试。仅8文件范围；171用户删除和五索引原工作bytes保留，只暂存本批链接，fresh普通upstream merge/完整pending归属复核/正常push原实际join及独立远端后自主继续。没有版本更新、Release/tag/PR或发布。

只读保护完整消息总数：638；当前自有页已关闭：True。

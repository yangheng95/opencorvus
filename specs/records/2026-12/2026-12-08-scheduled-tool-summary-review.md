# 定时工具摘要的当前语言与真实结果身份

## Recall

用户要求持续按批调查UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能与缺陷，先根因/影响分析并落spec（规格），实现后真实交互、截图本人复核、聚焦正向检查、清晰提交、fresh远端普通合并与正常推送，再继续到用户明确停止。本人独立完成，不用子agent、委托、额外分支或工作树。只用可见应用内Browser Use，不操作桌面/系统对话框；禁止UI自动化、DOM（Document Object Model，文档对象模型）/组件/源码文案/快照/像素断言。现有auth.json与完整models.json成对使用、准确openai/gpt-6.1-sol、全部流式、请求不限已授权；内容不进提示词、日志或提交。

上一批a46eca24f4fe9b9969d38f143d93dc18c3705f04已交付定时表单模型搜索；22张原图、两轮真实只读Sol查询及候选失败修订保留，原push97428→111f6e/0，独立e502fd/0证明HEAD/上游/真实远端一致0/0、index空、原179条用户状态和五共享索引正文保持。原源全部正常退役，14条新增规范消息及全部结构/行/文件/目录/Git/trace一次冻结，保护链2357，永久只读，不重启或克隆旧DB作本批。

本批重新检查工作区：产品路径干净，原171项用户删除、五索引修改、三个untracked目录保留。根AGENTS.md及当前07-panel和02-data相关合同适用；沿用已读benchmark-debug-template，本人手动视觉要求优先，不采用技能中的自动视觉分数。当前无活跃旧命令句柄。已重读上批Recall/continuation-state及本批下述代码。所有本批文件结束前范围提交，不更新版本或发布。

## 实施前根因与影响分析

上批最终中文页面的真实AX（Accessibility，无障碍树）显示动作名“管理定时工作”，但具体摘要仍为`3 automation fires`。当前代码证明生产Schedule的list/history/list_event分别返回英文计数title，metadata为空；创建、更新、暂停、恢复、运行、删除及事件创建/取消也有英文title。原模型JSON（JavaScript Object Notation，数据交换格式）与用户命名保持原文是正确契约；问题是产品摘要直接展示英文系统title，未随界面语言变更。

直接触发是中文会话展示已完成Schedule调用。数据流为真实工具结果→不可变Tool Part→conversation transport（会话传输投影）→utils/tool的displayToolDetail→行内控件及共享活动摘要。displayToolLabel只翻译工具动作总名，Schedule没有语义详情处理，因此最终使用safeState.title。旧路径只本地化顶层名，未覆盖动作/结果计数；不能靠翻译后端原文、英文前缀/关键字匹配或隐藏原结果补救。

已全仓搜索Schedule结果格式、格式化函数调用、conversationToolIdentity及全部生产调用点、相同工具摘要处理、当前架构与相关历史记录。读取schedule.ts全部结果分支/参数和recovery共用formatScheduleDefinition/Deletion/EventCreation/EventCancellation；recoverSchedule重放同一格式化结果，不是本地化的第二来源。现有memory/missionstate/schedulermessage摘要依据真实语义事实本地化。MCP（Model Context Protocol，模型上下文协议）通过现有工具身份区分，不能把同名扩展误当预置Schedule。

大结果使用现有4 KiB（4096字节）有界状态，省略完整output并携带精确规范Part定位/完整性标记；历史Message/Part GET（读取请求）、会话历史与Session/Task SSE（Server-Sent Events，服务端推送事件）共用projectConversationTransportPart。现有ConversationToolIdentity为question/patch/MCP保留有限事实。只在界面解析完整JSON会让折叠或尚未读取正文的摘要丢失计数，故需复用该单一派生身份机制，而不是增加目录、缓存、接口或影子持久状态。

拟实施契约：在同一conversationToolIdentity中增加Schedule的11个真实action、可选结果count、原name/id。完整Part从真实input与原output结构派生；count仅取list.automations/history.fires/list_event.jobs数组的真实长度，零是有效结果，不能把未知当零。原名/ID保留原字符并遵守现有有界预算；完整输入/输出仍在原披露中。延迟Part读同一派生身份，不重新猜英文title。MCP身份保持先决区分。仅给此现有函数增加可选output参数，生产投影和Schedule详情传入规范output，其他调用语义保持。界面用现有t/tc及当前locale格式化动作、计数，优先显示真实失败；动作标签不暗示业务运行成功。用户命名、模型答复、原参数/结果/title不改写。

此改动影响transport-protocol公开派生类型、单一会话投影、overlay共享工具摘要、中英语言资源及07-panel合同；不改Schedule声明/权限/生产执行/recovery/路由/队列/调度/终态。既有规范Part的结果形状不变，新身份仅在读取时投影，不写回DB（Database，数据库），因此不引入持久格式演进或迁移。所有历史结果都从其既有规范input/output派生，无旧协议后备层。当前无实际调度/并发/恢复异常，若真实验收发现，立即停止局部假设并按共享机制横向审计全部生产入口及执行轮次。

新正向后端测试只验证传输契约：11动作的准确身份、真实零/单/多计数、原名称/标识、完整及有界历史/两类事件投影相同、源Part保持、MCP来源身份保持；不测试界面文案/DOM或组件。现检索的tool-path为路径算法、tool-update-composition为规范传输/文件事实测试，未发现本次必须删除的UI自动化；不以文件名当结论或运行它们作视觉验收。不改不相关测试、合并工具英文摘要或其他清理。

风险与待实测：有界身份漏掉零值、完整/延迟路径差异、长名称截断边界、MCP同名、错误优先级和语言切换；这些必须由当前生产投影/正向检查与真实页面共同证明。事件取消未找到等原错误正文保持真实，本批动作摘要不伪称成功；不通过永久删除页面来验收。未实测的分支应明确区分局部契约与真实模型端到端覆盖。

## 调查与验收方案

先完整只读保护上批三个冻结源，再启动本批独立空库及北南两个同名receipt项目。基线overlay未改时沿用原83528→3ca99a/0的446份正式Node构建，全文复制和逐HTTP（Hypertext Transfer Protocol，超文本传输协议）资源核对；GUI（Graphical User Interface，图形用户界面）可见原图后放行准确Sol流式预检，分别核对凭据可用、完整目录投影、实际请求模型一致。读取以活动为基础的超时，不因观测等待重启。

通过正常生产API（Application Programming Interface，应用程序接口）准备一条2031年未来配置及约12个真实编辑修订，使history的真实结果跨越4 KiB延迟投影边界。全部是未来排期，不点立即运行或删除，不以它们冒充实际执行；保持原项目资料和Git事实。本人在网页切换中文，用原北区Work真实Send只读请求list/history/list_event，自然读取1项配置、真实修订Fire和0项事件。展开/折叠真实工具操作，截图确认英文系统摘要的现象；保留同一规范Part结果及实际有界事件事实。未知的实际计数由生产响应核对，不能写死制造通过。

基线观察完先补证据并正常退役/一次冻结，再实施上面唯一方案。修订后用正式Node构建、完成原句柄join后复制全部新资源，启动另一空库新源重做同一真实业务输入。本人查看中文动作/计数、零值、原名称/ID、完整披露，以及切换英文后的同一结果和折叠活动摘要。精确只读checker比较自然用户输入、工具input/output、生产列表/历史/事件、规范完整消息、真实有界投影及项目Git；模型自述不是通过证据。

类型/构建/文档检查只是辅助；不新增修改或运行UI测试。真实Provider端到端只覆盖三个只读动作，写入/恢复等用真实格式与投影的聚焦正向契约测试，不宣称真实模型全部写动作、永久删除、到期执行、恢复或并发矩阵。每阶段保留原句柄，正常退出后规范消息和全源一次冻结、成对副本退休与原授权文件保持，再安全证据包、精确索引及正常提交/上游合并/推送。

## 基线真实证据与实施确认

本批复制原资源95252→a82cb2/0，446份32413900字节；复用的构建收据按原字节复制，保留真实83528构建命令，不把旧路径改写成新构建。上批全源保护c59f21/0通过，2357链保持。新源38812/58463/ui先可见截图00后准确Sol流式预检、完整资源4d85e7/0通过；原Work ses_hMCC3VvVeT1E27BXIcGO、北区prj_hvCn2l9q4s5YKXjvhhdd。

准备脚本误把创建的可省略reasoningEffort传null，原abdc4c/1保留。重取同一非法请求收到400 invalid_type、明确path reasoningEffort，真实列表0项（cedbcb/0），确认没有接受写入；原进度文件保留为rejected-progress，去掉该字段后在原源重跑523129/0成功。不是产品缺陷或凭据问题。生产API创建并进行11次名称编辑，真实12修订、history原JSON output 4115字节，事件0；配置和全部Fire均2031未来排期，没有执行或委托。

本人从中文北区Work真实Send。模型自然完成Schedule list/history/list_event，并申请本地交互表展示12行；本人查看原图01，经产品“本次允许”仅授权该展示，未更改权限模式。表格全部fireId/revisionId/createdAt与实际历史逐行一致；截图03/04/06分别人工查看首、中、末行及1/12/0结论。05是内层滚动停住的中间原图，不能当末尾已看，随后改滚外层才得到06。自然发布是本地结果展示，不是另一任务或agent，不把此调用藏掉或强行要求只有三个工具。

原图02亲自确认中文总动作“管理定时工作”，三个详情依次是`1 scheduled automations`、`12 automation fires`、`0 event tasks`，同时英文单数也沿旧不变title失去正确单复数。真实只读checker0413e0/0比较1个配置、12个Fire、0事件、三项Schedule input/output、一次本地表格12行、生产HTTP与规范Part；hydration中的历史确是4096字节预算内的deferred状态，outputBytes对应4115原字节。最终模型停止、完整原消息6条，两项目Git全文基线一致。模型正确区分排期和实际执行，后端事实正确；UI本地化缺失已复现，不修改调度机制。

原observer97135→df258b/0、源38812→e19b59/0正常退出，准确模型物理请求8次，成对副本已退休；完整消息和全源冻结/复核随后进行。实施沿上面契约，Schedule身份从既有规范input/output派生，仅序列化时投影；不是新持久格式，不引入迁移、英文字符串识别或第二结果来源。

## 实现与修订后验收

实施开始于2026-12-08，真实验收和交付收尾跨至2026-12-09，保留开始日文件名。唯一事实来源仍为规范Tool input/output；扩展既有ConversationToolIdentity的11个Schedule动作、原name/id与三个只读集合的真实count，读取投影和界面共用同一派生函数。有界身份接受真实零值，MCP来源优先；生产执行、持久格式、权限、调度恢复和版本均未改变。中英文动作、单复数和本地化数字由既有t/tc负责，失败优先和原输入/结果保持。

后端聚焦正向检查e55f49/0：37项通过、721次断言，覆盖11动作、0/1/12真实集合计数、完整和有界Part、历史消息及两类事件、原Unicode名称/ID、同名MCP来源和原Part整体保持。不是UI测试或真实Provider全动作验收。transport类型31f6fd/0、后端类型6edf3e/0、overlay类型6ff41e/0；正式Node Vite构建原21209→0fb38d/0，446份资源32417344字节，完成原句柄后才复制候选0fb022/0。此后未修改产品代码。初次文档检查274b27/0；最终记录/索引另按当前脚本复核。

修订源21978在可见应用内浏览器64973/ui截图00后进行准确Sol流式预检；完整目录投影、凭据可用和实际请求模型逐项通过c807dd/0。新北区Work ses_hLHC4M7LkQ3svuUcovXz、项目prj_hbebhCp6ZrtT7owKqpGT，生产API首次即准备成功fe8652/0；实际配置atm_h1wo7E1xK3WXUPN2O1ML、当前修订atm_h4EMXQeRm8f4Xy1a0TZS。真实1配置、12条2031年未来Fire、0事件，history原JSON仍4115字节，全部attemptCount和runCount为0。

本人从同一语义用户输入真实Send；模型自然完成三个Schedule只读动作，再申请一次本地交互表展示。正常页面仅“本次允许”，未扩大权限或委托。候选自然表格为6列，不能强迫复刻基线3列：checker按实际fireId、revision、createdAt、state、attemptCount、runCount逐行对照真实生产API和DB事实。最终模型停止，完整主会话6条，加预检共8条规范消息。三个原工具input/output与生产事实一致，模型原文保留；两个项目Git全文基线一致。

真实checker0df646/0同时确认原规范Part全状态、会话hydration和实际有界历史身份：4115字节output、4766字节完整state投影为501字节有界state，身份恰为schedule/history/count12及原automationId，未等到读取正文才补造计数。本人查看原图01的中文三项详情“1 个定时自动化”“12 条触发记录”“0 个事件任务”，原图03切英文后单数/复数准确，原图04/05在同一会话刷新后折叠与展开仍正确，无重复Send或额外模型请求。键盘Return折叠/展开通过；一次指针操作只留下会话焦点，随后重新读取状态、明确聚焦再键盘操作，不据此猜测鼠标产品缺陷。

原observer66958→6940c9/0、源21978→75c2a8/0正常结束。基线/候选各8次准确Sol物理流式请求、各6次逻辑完成，各8条完整规范消息。一次冻结后两源各92张表，基线157文件347974字节、候选157文件347975字节；全结构/行/文件/目录/Git/trace/消息保护1b9dd3/0复核，保护链2357→2373。两份原授权文件全字节保持，凭据与完整目录副本均退休；所有已冻结源永久只读。

## 可复核产物、范围与后续线索

[安全证据包](../../artifacts/2026-12-08-scheduled-tool-summary-review.zip)含31项、1003077字节、13张原始JPEG（基线7、候选6），原始截图已由本人逐张查看；另含真实业务/传输事实、构建收据、错误准备请求的400事实和只读checker。archive-package-check/0对每项归档内容逐字节回读原文件通过。包内不含auth、models、数据库、私有请求或原始SSE。证据截图不是自动基线、像素或DOM断言。

真实Provider范围是list/history/list_event和自然本地表格发布；其余8动作只有聚焦正向传输契约，未宣称模型真实写入/删除、到期执行、Task端点、重启恢复或并发矩阵。当前未发现调度收敛异常，不扩大调度机制改动。

候选原图02观察到6列表中长Fire/修订ID多行折断，scheduled也被挤窄；当前表格数据完整，6列模型选择自然。表格renderer与CSS本批未改，此可读性问题留下一批先审计共享列宽、滚动和成熟组件，再形成根因/影响/spec，不能宣称本批已修复。屏幕自然尺寸由基线1260×893变为候选1898×1253，未使用viewport自动化或扩展移动端。

本批只提交上述协议投影、共享摘要、中英资源、后端正向测试、当前架构、记录及证据索引。原171项用户删除、五共享索引用户正文和三个未跟踪目录保留；共享索引只暂存HEAD加本批链接。最终正常提交、fresh fetch/普通合并、完整待推送集合审查、正常hook/push及真实远端核对收据保存在隔离scratch，持续目标不标记完成。

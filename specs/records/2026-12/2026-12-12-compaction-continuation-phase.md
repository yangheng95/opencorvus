# 摘要交接在主任务历史中的阶段语义

## Recall

本人持续迭代；不使用子agent、新聊天、分支或工作树，只用可见应用内浏览器2。先根因/影响/spec，再实现、聚焦正向后端合同、真实网页/原图复核、准确openai/gpt-6.1-sol全流式验收及范围提交、普通合并/正常推送。成对凭据/完整模型目录和不限请求已授权。保留外部改动、171项删除及inbox-runner.ts；不运行UI（User Interface，用户界面）自动化，不操作用户原生进程。前[Unicode](2026-12-12-compaction-unicode-boundaries.md)、[尾段](2026-12-12-compaction-retained-tail-recovery.md)、[记忆权威](2026-12-12-project-memory-progress-authority.md) Recall及未完成交付继续有效。57项正式隔离后端合同与类型/文档检查已通过，不替代业务。

第四final2源已由本人可见Stop两Work，原57217→404068/0正常退出：83物理请求82EOF/1真实aborted，79逻辑77done/2aborted，无retry，成对退役且源字节相等。一次冻结6b666c/0，102表/299文件/766跟踪/83消息；原14306→da3359/0完整只读验证。tab102、103及此根永久只读，不重开克隆或重新冻结。当前旧保护链含74数据库/3档案/3673消息。

已读AGENTS、两既用技能、06-provider、Message文本metadata/模型历史、CompactionHandoff、生产Processor的text-start/delta/end持久与重放、ProviderTransform SDK（Software Development Kit，软件开发工具包）选项命名空间、安装版OpenAI Responses输入/流式元数据实现与真实wire。Message.ts/transform.ts最初diff空，修改前原件已另存。没有委托。

## 实施前根因与影响

第四源的新记忆authority实际出现在请求，但主Work仅写Markdown后持续读取，补充Work已7次直接导出north，完整保存stdout逐次与公开源+换行精确相等，却重复README/程序/导出、未继续计算附件。原始错误/失败不改写；该结果推翻“单独修记忆措辞即可根治循环”。生命周期与规范callID仍显示新请求、同输入实际进展未交付，不是队列重投。第一份bulk摘要明确保留第二用户轮次大结果，后续新checkpoint tail为空并继续执行，证明原尾段预算拒绝路径已能前进；仍不等于整个任务正确。

最初怀疑“phase全部丢失”不准确，已实际纠正。83份真实preparedInput共34条commentary、43条final_answer、135条未带phase助手项（含工具来源定位）。canonical TextPart metadata有39条真实OpenAI阶段；普通文本经Processor、Message、AI SDK正确重放。问题更具体：每份Continuation checkpoint都带摘要helper自己的`openai.phase=final_answer`及helper itemId；同样Sol模型时，Message.toModelMessages以“同模型”为条件把helper原生元数据原样交给主模型，未区分该助手是compaction而非主任务作者。摘要助手的工作已结束，不代表原业务的最终答案。真实wire42504-81/82同时有final_answer checkpoint及主任务commentary，重复后者应继续执行而反复开始。

[OpenAI部署说明](https://developers.openai.com/api/docs/guides/deployment-checklist)、[Responses输入合同](https://developers.openai.com/api/reference/resources/responses/methods/create)及[推理模型说明](https://developers.openai.com/api/docs/guides/reasoning?api-mode=responses)明确阶段区分过程说明与最终回复，后续请求须保留正确语义。安装SDK在text-start/end保留phase，文本providerOptions.phase决定实际请求；这里不是依赖缺字段，不能升级SDK或丢掉所有普通阶段遮蔽问题。

### 唯一修复与影响面

以既有有效CompactionHandoff身份识别真实交接文本，正文、可见角色和原canonical TextPart metadata完全保留。重放到当前主任务时，通过现有ProviderTransform边界给支持该文本阶段的OpenAI/Azure SDK提供`commentary`阶段；helper item身份/阶段不再当作主任务原生消息身份。普通同模型消息继续保留真实itemId/phase；跨模型普通文本仍按既有合同处理。其余供应商接收普通交接正文，不伪造厂商metadata。不新增隐藏用户继续指令、合成消息、工具选择gate（流程门）、工作流状态机或配置。

Chat/Work/Task/Mission及手动/自动摘要、同输入重复尾段摘要、重启读取、串并行与多Project都走同一有效handoff/模型历史投影。这里只改变模型边界的阶段语义，不改变接受、队列、事件、控制消费、checkpoint持久、工具输出、终态或恢复writer。无schema/数据格式/迁移改变；旧源只读不回填。风险是把普通已完成答复错误改成过程阶段，故必须限定有效compaction身份，正向验证普通final_answer和commentary各自保持，以及跨模型交接。

## 验收

新增后端合同先经实际Message.toModelMessages及安装OpenAI SDK的流式请求序列化复现checkpoint错误final_answer；再验证同/跨模型handoff、普通两阶段原样、原Part metadata保留、其它Provider交接正文。局部流式接口夹具仅证明协议合同，不冒充真实Sol端到端。新空final3沿同阈值0.24、完整工具面与同6102码元任务真实GUI发送，核对实际wire的交接commentary、三附件、两仓与样本、后续更正及完整工具原件。失败则继续追查，不以阶段改动本身断言循环已解决。原图人工复核、正常退出/原命令join/成对退役/一次冻结、全旧源只读检查、必要类型/文档/钩子和清晰提交推送后继续下一批。

## 局部实施证据

正式隔离checker初次7项为3pass/4fail，普通两个阶段和其它Provider文本本来正确，同模型/跨模型/Azure交接不正确。首次本地SDK测试默认store=true走helper item_reference；这不是真实当前stateless合同，立即在夹具显式设置与生产一致store=false重跑，原57d12c/1仍3pass/4fail，实际序列化body明确错误final_answer，不以错误测试参数当作真实接口证据。

随后才改两个先存原件的生产文件：ProviderTransform在既有SDK命名空间表达交接commentary，Message模型历史仅对有效handoff使用该语义，普通真实metadata不变；未改保存/回填旧数据。修复后正式checker直接f35062/0：7项通过，包含安装SDK真正流式序列化请求和已完成流、同/跨模型/Azure、普通两个阶段、其它Provider正文及原metadata完整值。当前新空final3尚待真实GUI业务，不称循环已根治。

## 真实首轮通过，后续未通过

代码和四项规格已独立提交61dacbd553632ea57287908ba044a2b8366b79f6。injection.ts仅提交两提示常量，外部workspace实现逐字节保留。正式阶段回归原38319→51885e/0，与原49项及8项memory合同共64项独立后端合同；类型原67493→7bea03/0，文档98ccff直接exit0。初次错误参数和全部失败日志保留。

final3成对凭据/模型预检与准确流式请求通过，原6102码元用户消息完整。模型34步自然完成首轮，没有催促；实际三次asAttachment、真实最终回复、三个下载入口均已点击。文件工作台实开Markdown及其CSV/JSON关联链接，原图本人复核状态、合计、六样本和Unicode。独立checker037976/0核对每仓1500行、north3377250/south3387750、全部样本、source与完整导出精确字节；三附件HTTP200、Content-Disposition及完整下载字节与文件相等。实际交接请求为commentary，canonical helper元数据保持。

同会话随后真实发送north第7行+4更正；另一个空Work先完成只读准备再提交同一大stdout恢复任务。两项未通过：更正派生数据仍为原值，最终自行以PromptBudgetOverflowError收敛（61473>61440）；bulk持续重新导出，未恢复全结果并生成两附件，由本人可见Stop。真实WARN日志显示无新工具的交接请求估算61473、读取报告后61680，bulk约74720。旧observer绑SessionPromptState而非runtime.agent-loop，已直接读取真实生产日志补足诊断，不伪造旁路回执或改生产日志级别。密文大小假说实际多数请求为0，未据此修改。

原54785→cb2c0b/0正常退出：106准确物理请求105EOF/1可见Stop导致aborted；101逻辑100done/1aborted、0failed/retry，主机预算错误不计Provider失败。成对副本退役且源字节相等；一次冻结原38753→83f964/0，102表/316文件/1237跟踪/107消息，tab104/105永久只读；原87321→5991b2/0完整验证。此前74源/3档案/3673消息原67615→d1d2e2/0核对，加入本源保护链75源/3档案/3780消息。

仍缺更正后的三文件/新附件、完整大结果到bulk两文件/附件及整组端到端通过。下一条具体证据为north12、bulk27个请求把原第二用户输入排在其后创建的checkpoint之后；canonical时间和原输入字节已核对。这个顺序及预算余量仍待共享机制调查，未宣称阶段修复已根治循环。[公开复核包](../../artifacts/2026-12-12-compaction-continuity-review.zip)包含原图、输入、局部checker、首轮真产物和后续失败；不包含凭据、数据库或原始Provider提示。

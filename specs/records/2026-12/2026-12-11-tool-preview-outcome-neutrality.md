# 工具结果预览的执行结果中立性

## Recall

用户持续要求本人按批次体验UI（User Interface，用户界面）、功能和缺陷，先分析根因与影响并落盘specs，再实施、可见GUI（Graphical User Interface，图形用户界面）真实网页交互、原始截图人工复核、聚焦正向检查和获授权的准确GPT-6.1 Sol流式真实任务，清晰提交、普通上游合并及正常推送，直到明确停止。不要子agent、额外聊天、分支或工作树；只用应用内浏览器，不操作桌面/用户进程/文件选择器。已有auth.json及完整models.json成对使用、准确openai/gpt-6.1-sol、不限请求已授权；敏感内容不进入prompt、日志、spec或提交。

上一批bdcec08f38e14b848ceb9dab3648241b120fc313已独立核对进入origin/main，是有效进展；两种脚本错误标题、两次真实业务及八张原始截图已通过。其两个源与先前21源全部正常退出、原句柄join、成对退役、一次冻结，永久只读。旧保护链为2790条规范消息，禁止重开、克隆或重冻任何旧源。仅复用辅助代码和新写公开输入，不复制旧项目或数据库。其后其它已授权UI交付不属于本批，不扩大提交范围。

本批完整起始状态保存私有opencorvus-iteration-20261211-tool-preview-outcome-neutrality/start-status.txt及observed-head.txt。保留全部共享工作区改动和原171个用户删除路径。沿已读benchmark-debug-template技能使用真实checker、真实无活动180秒诊断、原句柄实际join和本人截图复核；不用UI自动化测试、源码文案/DOM（Document Object Model，文档对象模型）断言、截图基线或像素比较。

## 已读资料与全仓搜索

重读DeepSeek调查/当前历史压缩方案、tool-context-pruning及store、Message.toModelProjection、CompactionEvidenceReader与目录、06-provider历史压缩契约、上一批Recall、完整原件只读入口记录和InlineToolPart当前实现。确认历史剪枝保持不可变首次回执、非文本及原始事实；保存原件入口复用同一持久outputPath，不另存副本。检查未达到生产保存阈值的结果后续读取能力时，只能确认普通Read面向文件、read_agent_message面向Task（任务）因果参与者证据、ReadCompactionEvidence面向绑定摘要源；尚未用真实业务证实普遍读取能力缺陷，不据此新增工具或修改已交付历史压缩。

调查中全仓精确查找共享Truncate.output的生产调用：仅tool/tool.ts、session/loop.ts和expert-squad/prompt-profile-resolver.ts。后者包含package-tool、package-mcp和default-mcp投影，普通Session的MCP（Model Context Protocol，模型上下文协议）结果经过loop同一保存预览。读取materialize契约和transport-protocol/mcp-tool-result：协议调用可以正常完成，producer-owned mcp_tool_result.is_error仍为true。现有调用方保留该metadata，再调用共享Truncate.output；后者却不读取业务结果语义。

全仓旧提示的精确引用只有truncation.ts与两个后端正向文件tool-output-long-line.test.ts、capability/projected-output-authority.test.ts；没有找到相关UI自动化测试。后一个文件当前字节边界期望仍为整行省略的空预览，与已交付6c2bb22b的真实Unicode片段行为不一致，需先运行现有checker保留失败，再按现合同更新，不能让旧断言迫使保留旧实现。

## 实施前根因与影响分析

可观察问题是长错误诊断的预览正文会出现“The tool call succeeded but the output was truncated”，即使真实MCP结果isError=true。直接触发点是materialize后的长text超过共享50KB/2000行显示预算。控制流保留了is_error=true和完整保存文件，但Truncate.output无条件拼接“succeeded”；数据根因是纯粹的展示预算处理越权断言执行成功。旧方案关注完整保存和可读预览，没有把协议完成与工具业务成功分开。这不是错误标记丢失，也不是历史剪枝算法或调度异常；真实页面仍需复现后再宣称视觉结论。

影响所有共享预览调用：普通内置工具、自定义package工具、普通MCP、package MCP及default MCP，Chat/Work/Task/Mission及其原件重读、历史压缩/摘要引用都可看到同一预览正文。完整结果、执行receipt、error metadata、模型真实工具返回和原件地址必须保持。修复仅把共享说明改为执行结果中立的“The tool output was truncated”，继续给出准确文件路径和现有Read恢复提示；不新增语义参数/配置，不按关键词推断成功失败，不改执行状态，不修改不可变历史剪枝marker或回执，也不改已保存历史文字。新结果经当前唯一实现产生，旧原始事实不重写。

公共接口、错误类型、数据库schema（结构）/格式、迁移、版本、权限、调度和工具路由不变；不新增LLM（Large Language Model，大语言模型）交互。用户界面控件继续当前语言，真实Tool原文保持原文。风险是既有完整字符串合同需同步当前提示；字节边界旧合同必须同时修正为当前实际片段及真实移除量。非UI正向检查应覆盖明确完整输出/完整原件/对应metadata，而不是“不包含succeeded”等负向断言。

当前没有发现调度、队列、唤醒、恢复、并发或终态收敛异常。若真实任务出现此类异常，立即横审所有生产入口、Task/Mission/Session执行轮次、正常/终态、重试重启、串并行和多项目，不能据模型自述或单例成功降级。

## 真实验收与交付计划

1. 新空基线正式Node.js前端构建，开发服务/ui声明launcher。先本人查看可见IAB（In-App Browser，应用内浏览器）截图，再开放预检，分别验证凭据可用、完整模型目录投影、实际准确gpt-6.1-sol及stream=true。
2. 新写公开只读MCP服务，两个明确输入分别返回完整错误诊断isError=true和正常回执；真实页面只选择这项已配置专业能力，全部角色通用工具仍直接提供。真实Send要求各调用一次、按原保存引用读取指定中间记录、保留实际结果及最终原字段。独立checker核对真实MCP调用、规范Part/metadata、完整保存字节、下游Provider实际输出与最终业务字段；本人查看基线错误提示冲突和原件。正常退出/join/退役/一次冻结后才改产品。
3. 候选新空源重复真实业务，人工查看中立提示与真实错误/正常结果、完整原件和中文空闲重载。历史压力若实际出现，核对原始事实及首次回执；未触发则如实记录，不人为伪造receipt。
4. 聚焦运行现有真实长行检查及投影输出checker，同步正向MCP错误结果覆盖；正式Node候选构建/类型/文档仅辅助，不替代网页与视觉验收。所有检查期间保持可见GUI。
5. 旧23源/2790消息链只读保护；新源实际正常退出、原句柄join、成对副本退役、原授权字节相等后只冻结一次。公开ZIP（压缩产物）只收本人已看原始截图及去授权事实，不公开凭据、模型目录、数据库、完整私有请求或trace。
6. 预期范围为共享truncation.ts、两个相关正向测试、06-provider、本记录、ZIP及三个精确索引，共九文件。实际差异重审后精确提交；fresh fetch、普通上游merge、完整待推集合及正常hooks后push，不发布版本/tag/Release/PR（Pull Request，拉取请求）。

当前只完成调查与实施前方案，产品尚未修改；真实基线、候选与新验收均未完成。

## 基线准备与现有checker结果

正式Node构建原78349实际join 0/9a09a0，旧23源/2790消息保护原78609实际join 0/2c0ba3。现有输出checker原32168实际join 1/0b4f62：长行六项通过，五个真实投影输出合同都在旧空预览期望处失败；实际结果保留已交付的51200字节片段，未发现生产片段退化。保留原失败日志，不为通过测试撤回产品改进。

新空基线46356由原52444句柄持有。首次读取启动状态时仍为starting，initial-ui-url正确拒绝，此后沿同一原进程进入awaiting_visible_ui、requests=0，再生成唯一launcher目标；没有据超时另起进程。tab36真实载入后由Preparing正常进入新空p/q启动页，本人查看visible-ready.png后才开放预检。当前桌面实际视口1319×1253，未改viewport。产品仍未修改。

## 基线专业能力配置纠正

真实预检credential usable、完整catalog projected、实际准确Sol/stream后新建空Work。本人误在Settings→Chat勾选receipt；配置事实明确只增加primary_assistant_capabilities.chat，当前agent是work。真实Send后，capability_search按当前Work契约返回installed_unbound和open_settings/work.capability.mcp，模型尚未调用任何远端receipt，并通过真实Ask user等待。这是验收配置误选，不能误报为凭据或产品权限故障，也不是调度异常。

保留原before-real-send、真实错误和visible-unbound-work-capability.png。通过浏览器Escape只关闭问题浮层，等待问题仍真实存在；随后真实设置取消Chat误选，在Work勾选receipt。新事实为Chat三个原默认skill refs及空mcp refs，Work四个原默认skill refs及receipt；终端/profile等预检原配置保持。追加独立before-work-enabled-answer记录后才回答真实问题；不伪造已授权答案、不重开源、不重放远端操作、不删原错误。候选从一开始选择Work能力，并独立保存正确Send前基线。产品仍未修改。

原问题回答完成后，旧调用明确结束为StaleCatalogOccurrenceError，唯一mismatch是materialization_scope.config_revision。已保存完整setup-failure原消息，读取catalog-binding.assertCurrent、普通/恢复SessionLoop调用和Task root当前合同测试；共同数据完整性校验逐字段比较既有occurrence与当前配置revision，不把配置变化静默带入旧授权环境。现有catalog-binding和orchestrator-root-input-runtime正向合同均明确返回同一typed错误；不是凭标题或模型自述归因。真实新用户Send在同一服务/Work创建新能力轮次，正确加载当前绑定能力；原配置错误与旧终态保留，不重新发起已执行远端动作。继续核对真实执行进展后才能排除运行收敛问题。

## 基线复现、业务通过与实施前确认

真实原生续办后，receipt_review_receipt以rejected/accepted各执行一次，规范Part协议状态均为completed，mcp_tool_result.is_error分别true/false；六次真实Read取得各原件第1/1003/2107行。独立checker baseline-business-recheck实际0/8d7f40，完整原件字节、原始状态、真实后续Provider输出及最终字段均相等。首轮checker正则错误地要求行号必须出现在XML标签后的新行，而真实Read为<content>1: ...；已读取当前render输出纠正为先解析content区域，并对同一原始捕获重跑，无追加模型请求。原失败cc8d91保留。

本人查看visible-rejection-with-success-hint-en.png：同一真实卡同时显示Error、历史23832→5159字符回执和“call succeeded”提示；visible-rejected-original-en.png右侧Read only原件首行明确为REJECTED/DENIED_STALE_VERSION，完整原件与预览身份一致。visible-business-completed-en.png最终两列表准确对应拒绝/接受及各自receiptID、amount字符串、state和尾部outcome，不以模型自述判断真实错误类型。

原52444实际join 0/346c48，18个准确Sol完成流、15个logical done、0 failed/aborted/retry，无Provider传输失败；这是Provider活动事实，不能据此抹去此前实际StaleCatalogOccurrenceError的主消息。成对副本退役且原auth/models字节相等，一次baseline-freeze实际0/8952e1。tab36已关闭，新可见空tab37保持。基线源永久只读，不重开或重冻。目标四文件仍无其它未提交差异，现按已落盘方案实施。

## 实施与候选准备

共享提示改为只陈述输出截断及原件位置；不新增outcome参数或推断。两个相关后端合同同步新原文；旧五个字节边界期望按当前真实51200字节片段及1字节移除量校准，同时在真实package/default MCP投影中补充isError=true的文本返回矩阵，核对当前准确metadata、预览、完整原件与持久Part。正式checker原40600实际join 0/b05297，共13项155断言。未新增、修改或运行UI自动化。

候选正式Node原49826实际join 0/7bc94c；最初生成join回执抄错chunk，已保留superseded原回执并依据真实工具完成结果修正，未重跑构建或替换源。基线冻结后只读保护原21214实际join 0/9faf5c，93表、162文件、418条trace、19条规范消息均保持。

新空候选47464由原9002句柄持有，在tab37真实载入声明launcher、本人查看visible-ready.png后才开放预检；产品业务与候选视觉仍待完成。本次只按四个目标文件工作前字节生成并人工审查精确patch，当前暂未暂存或提交。

## 候选真实业务、双语言复核与最终保护

候选从一开始在真实Settings→Work勾选receipt，独立Send前事实核对为Work四个默认skill refs及唯一receipt MCP，预检原终端/profile、项目HEAD/index保持。真实原生Send完成后，candidate-business实际0/61408d：两次远端调用按rejected/accepted各一次，原始is_error分别true/false、协议Part均completed，两份完整原件各2107行、857100/857510字节与新公开服务源逐字节相同。六个真实规范Read Part各自取得第1/1003/2107行，实际后续Provider收到对应输出；最终拒绝/接受两列的状态、错误码、ID、金额字符串和尾部状态准确对应，当前主Work以stop结束。Send前项目HEAD/index/status及全部已跟踪源文件保持。

本人查看候选实时英文拒绝/接受两卡：共享提示均仅说明输出截断及保存位置，实际错误卡和正常卡各保留其状态。通过真实Appearance切为中文，在空闲状态沿完整Work身份reload，再查看原拒绝卡、23,809→5,159字符回执、中立Tool原文及“查看完整工具结果”；点击准确原件，中文“只读”与REJECTED/DENIED_STALE_VERSION首行均正确。最终两列完整业务表再次截图人工核对，未把原件、模型原文或技术字段翻译成不同事实。没有新增、修改或运行UI自动化。

候选原9002实际join 0/0b0bda，14个准确Sol完成流、12个logical done、0 failed/aborted/retry，无传输失败；成对副本退役，原授权auth/models字节相同。一次候选冻结实际0/fab337，93表、160文件、267条trace、14规范消息；冻结后只读复核0/c511b8。基线最终复核0/b7e938，旧23源最终保护原15535实际join 0/ac4043，2790条旧消息链及schema/行/文件/目录/Git/trace保持。加本批基线19与候选14，共2823条规范消息保护链；全部退役源永久只读，未重开或重冻。

两源共32个准确openai/gpt-6.1-sol完成流、实际请求均stream=true，四次真实MCP操作和十二处原件读取通过。基线错误配置及旧revision终态、初次checker格式错误均保留，不能用Provider logical完成数称本批从未出错。未证实的短结果普遍定位能力不包装成修复，也未引入新工具。已人工查看的九张原始业务截图及去授权核对事实收录[公开ZIP](../../artifacts/2026-12-11-tool-preview-outcome-neutrality-review.zip)，两个启动截图仅保留私有；公开产物没有凭据、模型目录、数据库、完整Provider请求或私有trace。

最终范围为四个产品/正向合同/架构文件、本记录、ZIP及三个精确索引共九文件；新错误矩阵复用原真实MCP checker，没有新建协议/执行实现、配置、数据库迁移或版本发布。文档检查、范围提交、fresh fetch/普通merge、完整待推集合及正常hooks/push与独立远端核对，以随后实际Git回执为准。保留其他工作区改动及原171个用户删除路径。

# 工具原始内容工具栏与窄侧栏阅读

## Recall

用户要求本人持续按批次实际体验UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能完成度和缺陷，先完成根因及影响分析并落盘spec（规格），再修复、真实桌面交互/截图本人复核、聚焦正向非UI检查、清晰提交/最新upstream（上游）普通合并/正常推送/独立证明后进入下一批，直到明确停止。禁止子agent、委托、新聊天/分支/worktree；禁止UI自动化、DOM（Document Object Model，文档对象模型）/组件/源码文案/快照/像素/Playwright测试；不限制精确openai/gpt-6.1-sol流式模型请求，授权现有凭据与完整模型目录成对使用。原业务任务已冻结，本批无模型执行需求，不给旧任务追加输入。

前批b5dbcc9bf5065376088385bcaf73daf090e11fd2已完整交付：MCP（Model Context Protocol，模型上下文协议）规范身份在公开deferred投影保留，真实15调用/4大结果完整Part和原状态相等，中文/英文窄栏具体动作可见，39正向非UI测试355断言、类型/构建/正常hooks/secret0通过；normalpush原18132/830ba0→4c1f49实际0，独立原46839/b7e1a7→52c13a实际0，远端/上游/HEAD一致0/0/index空，16文件、15原始ZIP成员及历史保护全过，用户178原状态和五索引原bytes保持。0.1.58/schema15/Bun1.4.3/Node25.7，本批不改版本、不发布Release/tag/PR。

前批本人最终56270/ui/动态制作成员真实screenshot调用点击Raw Input后，右侧约380px记录内容横向向右偏移：左边标题和输入值起始位置出视野；保留原生截图observed-raw-input-displacement-en.jpg（205969字节）和已提交证据ZIP。此前同一页面未展开输入时navigate/screenshot标题及左缘可见，回可读态后恢复。对应同b5源码的独占构建main-Df3fJgI2，9个实际资源完整字节一致；不是根据文件名或模型自述推测。旧baseline专用标签816因控制绑定失效尚列存留，其服务已正常退出；最终827已关闭，用户Gmail未操作。新验收只开本人专用页/服务，不要求用户再次置前台。

已读当前07-panel工具内容/structured response/阅读位置合同；ToolPayload全部组件、InlineToolPart输入/普通输出/元数据/live入口、CardParts的结构化响应入口；conversation-reading-anchor、RightDock focus/overflow相关引用；messages.css payload/field/overflow reset全部规则、Button公共样式；历史2026-11-02-tool-payload-reading Recall/方案/结果。全仓定义/调用/同语义搜索确认ToolPayload唯一内容与工具栏实现，CSS（Cascading Style Sheets，层叠样式表）唯一owner为messages.css，现有tool-payload inline-size命名容器和40em窄区查询可复用。检索到四个overlay tool/mcp-app契约测试已读其对象/资源/字节断言，属于纯数据/服务合同，无UI渲染、DOM/源码文案或负向断言，未运行，不误删。

初始HEADb5/index空/178原状态、五索引原bytes已存私有scratch。前批全部3380Message/8923Part/6989Protocol/3Task/37Artifact/2766Provider请求及outcome、504memory_chunk/498memory_file、33业务Project文件/34canonical文件/2native下载、6完整业务会话126消息、此前72完整历史/146memory/113downloads/153canonical/44旧业务文件及两个control DB仍须保持。

## 修改前根因与影响分析

现象与触发：共享ToolPayload工具栏在窄成员栏显示“Input · 真实长Provider名”，标签与Raw/Expand/Copy同处单行。点击Raw后按钮变为Readable且输入自动expanded，焦点需在当前按钮可见；实际原图出现横向位移。原始JSON只有一个短sessionId字段，不足以撑大内容；input完整wire名本来就必须保留，不能缩写或改名遮蔽布局问题。

数据/控制流：InlineToolPart直接将toolName插入本地化input_for，ToolPayload通过label呈现原始调用身份，toolbar的span是flex:1但仍有默认automatic minimum size（自动最小宽度），长不间断技术标识贡献其内容最小宽度；兄弟button公共white-space:nowrap，toolbar无flex-wrap。因此一行的固有宽度超出窄栏。浏览器聚焦右侧按钮会使可滚动祖先露出它，具体哪个祖先scrollLeft在原图中未逐层测量，标为未知；已证实的共享过宽布局足以解释左缘移出，不改焦点或滚动来压症状。ToolPayload自身只记录scrollTop/文字anchor，没有scrollLeft改写；RightDock焦点逻辑处理选项卡溢出，未参与该Raw按钮事件。按钮仅更新现有view-local raw/expanded，不发后端请求或更改持久Tool。

旧路径：2026-11-02结构化阅读修复针对字段28%列宽及复数计数，命名容器窄区只让msg-tool-field单列，未覆盖toolbar；全局min-width:0/max-width:100%约束外壳，未降低标签flex item内容最小宽度或启用多行。前批MCP摘要改名也正确保留输入原wire名，所以未解决此独立共用布局缺口。

权威依据：[W3C CSS Flexbox编辑草案自动最小尺寸与多行规则](https://drafts.csswg.org/css-flexbox/#min-size-auto)描述非滚动flex item默认内容最小尺寸，wrap允许多条flex行；[CSS Conditional Rules编辑草案](https://drafts.csswg.org/css-conditional-5/#container-type)描述命名容器按自身区域尺寸查询。草案为工作中规范，实际决定还依据仓库现有命名容器和本次桌面截图。采用当前40em阅读布局，无新全局窗口断点/JavaScript宽度状态/observer/平行渲染器。

影响面：主对话、成员侧栏、侧聊的输入/输出/元数据/live命令和主消息structured response全部经过同一ToolPayload/样式，长技术标签与长本地化按钮均受益；改label换行后窄栏会增高，须本人验收raw/readable、展开/收起/重开、长输出滚动和宽主区。label原值、aria-labelledby、各按钮可访问名称、复制原bytes、JSON类型、原始结果、纵向阅读位置owner与全文/实时高度合同保持。无新增用户文案，继续现中英文语言字典；技术标识原文不翻译。

不适用：不改数据库schema/持久格式/Message/Part/Protocol/Provider请求/工具权限/模型工具名/输入输出、Task/Mission/Session执行轮次与调度、并发/恢复/队列/终态。没有观察到这些共享机制异常，不据单一截图推测。无需迁移/SDK或API（Application Programming Interface，应用程序编程接口）变更，不引入后备路径。UI纯CSS修改不新增自动化测试，不扩大清理无关目录。

## 实施前落盘方案

1. 唯一messages.css的payload toolbar启用flex-wrap；直接label设置min-width:0与overflow-wrap:anywhere，让完整技术身份自然换行；复用现有@container tool-payload(width <40em)，窄区标签flex-basis:100%，使完整标题在前、真实操作按钮另起一行，按钮保持当前顺序和大小。宽主区保留可在一行容纳时的一行排列。不可用overflow:hidden、固定长度截断、重设scrollLeft、移除输入真实调用名来遮蔽。
2. 当前07-panel补共用工具内容的标题与操作响应其容器宽度合同。无组件/locale/状态生产改动；不改现有纵向anchor实现。
3. Node构建独占候选，当前源码标准开发/ui无凭据只读viewer打开同一原Task/制作成员/实际screenshot记录，中英文亲自点击Raw/Readable/展开/收起/复制并截图看标题、按钮、内容左缘；宽主区真实内容复核。若实际视觉不通过，先写返工分析再改；不得以build/type/docs代替。复制只读真实产品反馈和原输入，不发送消息。停止本人服务并join原启动进程实际0，模型请求为0。
4. 复用完整历史保护链逐行/原bytes验证；docs:check/正常hooks辅助，源码纯CSS无伪造正向单元测试。3索引只stage HEAD+本批单行，用户全部178状态/5索引bytes保持。范围清晰commit→fresh fetch普通上游merge→完整pending审查→正常push原实际0→独立remote0/0/index/ZIP原件/全部历史保护后继续下一批。


## 实施与真实验收结果

实现仅messages.css的共享toolbar允许wrap、label的min-width:0/overflow-wrap:anywhere和现有40em容器窄区label占整行，共6行CSS；07-panel补4行当前合同，未改组件、文案、状态、后端、消息或Provider。Node候选原41347/8fce5b→e13616实际0，53.81s，446文件32153564字节，main-qZBc8w64.js2702892字节。真实52438/ui/的9份完整实际资源与此独占候选逐字节相等（bb29f1/0）；这是资源绑定辅助，非视觉自动化或功能替代。

本人在新专用Chrome835打开同一Task→实际dynamic-builder→7操作组→原screenshot调用，实际点击原始内容。首次图仍处于按钮更新前，未把它当Raw通过图；再次读取稳定状态并截图，中文完整wire调用名分两行、按钮位于下一行，左缘和原始短JSON完整可见。点击阅读视图显示原sessionId字段；收起后按钮确认collapsed，实际Return键重开恢复原字段。点击Copy显示已复制，但browser clipboard.readText返回空值，故进一步在原本空白、未发送的专用页面composer按真实Control+V：实际显示原sessionId JSON，截图本人看过，并通过界面清空草稿；没有发送消息或追加模型输入。该结果证明产品真实复制可用，剪贴板适配器空返回不误报为产品失败。

真实设置→外观切英语→返回同一原调用→点击Raw，截图本人看：Readable/Collapse/Copy留在完整标题下方，原JSON左缘可读。关闭成员面板后，在宽主区展开原manage_task最终完成调用、点击Raw：标签和按钮在一行、长输入完整原文自然换行；本人实际滚动读取较后段原evidence_locators/资源引用并截图，不声称所有未知实时分支均已运行。收起长输入，真实设置恢复简体中文，返回确认composer空白，再关闭835；第二次inventory确认专用835消失。旧816仍列存留，与本批样式无关；其服务早已退出0，未操作用户Gmail。

无凭据候选服务原6914/ae7f8b，子PID3784，正常stop文件关闭，原6914→05a53c实际0，request清单为空，新增模型请求0。没有移交凭据/模型目录或重开历史业务任务。本批无需模型执行来验证只读布局；后续实际新业务任务继续受用户不限制准确Sol流式请求授权。

完整历史保护原87984/e692ab→dded01实际0：原业务3380Message/8923Part/6989Protocol/3Task/37Artifact/0ArtifactVersion/2766Provider请求及outcome与504memory_chunk/498memory_file/0embedding逐行相等，33Project文件/34canonical文件/2native下载完整字节、项目Git身份/状态保持；6业务Session完整126消息、两control DB原8表，以及前72完整历史会话/146memory/113downloads/153canonical/44旧业务文件保护通过。初次docs检查918981/0（354ops/26groups），最终补全文档后仍需当前docs和normal hooks。纯UI CSS不新增源码文案断言/DOM/组件/快照或自动化UI测试；未将构建、类型或资源绑定冒充截图验收。

公开ZIP11原成员1288146字节、压缩1054507字节和before/after原生JPG；无凭据/私有完整消息/数据库/Provider payload。交付scope预计11文件：CSS/面板当前架构2、本spec1、三索引只stage HEAD+本批行、证据README/manifest/ZIP/两JPG5。用户178原状态与五索引原bytes须保持；fresh fetch普通上游merge、完整pending审查、normalhook push原实际0和独立远端/0/0/index/原件核验仍以实际回执为准。未改版本或发布。

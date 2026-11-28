# 结构化搜索结果定位

## Recall

- 用户要求本人持续按批次迭代至明确停止；不用子代理、新聊天、分支或工作树。现有凭据与完整模型目录、精确openai/gpt-6.1-sol流式请求不限；每批根因/影响分析先落盘，再真实页面交互/截图人工复核、聚焦正向后台检查、范围提交/最新上游普通合并/正常推送并加入原句柄后继续。禁止UI自动化、合成消息、双源、凭据曝光、发布或tag。
- 前批cc05359e2940bf7615e4f19be1305dc44e340b35已实际推送：原16092加入退出0，实际远端/上游/HEAD一致0/0、暂存空、177旧差异保持。canonical Message.structured已默认呈现、搜索和Markdown导出，10截图本人查看、5后台契约15断言/15导出文件35断言/类型build/正常hook通过；新真实会话ses_-zUNi6VZZzzPpwa1YYGG 3消息stop、6/17.65及nested false/0/null/{}正确。18950769/19036331加入0，7精确Sol200EOF、成对副本/端口/自有页退役、记忆46idle0。精确系统剪贴板回读仍未验证，Task/Mission专属模型场景未另跑，横向中文图表裁切未修。
- 本批prepare已保护4620旧五表行（841/2361/671/671/76）、23原项目文件/76公开产物/6表格/两项目8输入/三原代码/2完成Task23引用59字节CSV；保留版本0.1.56/schema13、依赖及OfficeCLI1.0.158。四个脏索引只在三处加入本批精确链接，十月不动，末尾从HEAD部分暂存；禁止混入177旧差异。私有配置和凭据不归档。
- 已读前批原数据、ConversationSearchDialog.locate、conversation-search的segment选择及conversation-scroll公开请求。当前怀疑：检索内部字段能找到原消息，但locate仅展开消息和委托上下文；ToolPayload嵌套仍默认折叠，匹配值可能不可见。这是待真实复现的呈现问题，不以源码猜测代替截图，更不推断调度或数据丢失。

## 调查计划（尚未修改产品）

1. 以正常开发/ui独立191服务打开前批真实nested会话，默认marker收起，搜索只存在结构化结果的内部键/值，点击命中并本人截图确认匹配内容是否真正可读。预先分别核验授权凭据、完整模型目录及实际精确Sol流，禁止借用用户窗口。
2. 审计全部搜索调用、Card/子会话/侧聊定位、虚拟列表和滚动/阅读恢复合同、ToolPayload单一显示状态与原消息ID，完成根因、旧路径不足、契约/数据/测试/文档/交付风险分析后才实施。保留原消息/工具/模型流，不合成Part，不按工具名猜测结果。
3. 若确认缺口，沿用现有结果JSON投影与阅读状态显露真实匹配，不新增持久化、LLM请求、平行滚动器或双源。UI仅本人真实交互与截图；禁止新增/修改/运行UI自动化或文案/DOM/组件/截图断言。只有非UI契约实际变化才做聚焦正向后台测试。
4. 保护旧数据/文件，真实页面与截图复核、必要类型/build/文档检查、服务排空及原句柄加入、成对副本/端口/自有页退役，清晰提交/上游普通合并/push核实后自主继续。

## 已完成根因与影响分析（实施前）

- 真实191开发/ui56099，本人原生Ctrl+F查询布尔~/，命中原msg_g0VcHtaBG00rpIipDHsz的结构化JSON；baseline-nested-hit.png本人查看1条命中。点击后baseline-located-hidden.png本人确认marker仍是折叠4字段，实际匹配键和值不可读。自有675页已关闭并核对0残留。该结果是原3消息stop会话，不修改业务数据、不新建或调用子agent。
- 控制流根因：createConversationSearch保留sourceId，但structured被当普通无来源text segment，命中丢失“结果阅读器”的目标身份。locate只展开父卡/委托上下文和source excerpt，requestConversationCardScroll只有messageID/sourceIdentity；共享conversationNavigationTarget只能定位消息run或source组。结果ToolPayload有自己的嵌套及raw/expanded状态，因此展开消息不会显露内部键。旧路径修好了可检索性，但没有接通阅读器定位。
- 全仓调用：滚动请求由搜索、AgentRail、阅读恢复和主面板转发发出；Conversation主虚拟列表与SubagentConversationPanel共用conversationNavigationTarget，并保留authority/selection epoch、目标session/实际message、动画帧挂载等待。新增可选payloadIdentity只能扩展现有目标解析，不能另起滚动器或绕过这些所有权检查；source/普通message/readingRestore保持各自原契约。
- 横向发现：子会话projectSubagentConversationCard虽然保留info，且前批已扩展资格，但组装CardNode只投影messageFailures，遗漏structuredResponses；结果专属首条也无boundary。这使子会话阅读器仍缺结果目标。持久事实核对10个真实structured所属Session均parent_id=null，没有可直接验收的现存子会话结果；用户明确不用子agent，不为测试新建或运行它。本批最终只交付已真实复现并截图验证的主对话定位，子会话Card投影保持原实现，该缺口明确未修。共享导航扩展沿用原两调用者，没有据此宣称子会话结果端到端通过。
- 数据与公共合同：全程只读canonical Message.structured，搜索命中仅携带派生目标类型，原消息/Part/模型输入输出/Provider strict契约/完成终态均不变。显示状态继续使用conversation-ui唯一ToolPayload state；结果stateKey从CardParts内字面量收敛为共享真实messageID helper，防止搜索维护第二份键。无数据库/迁移/新依赖/版本或发布影响，也未发现队列/调度/重启异常。
- 风险：只在完整命中结果segment时设置结果标记，避免误把正文或source命中切换为JSON；定位前核对原snapshot仍有canonical结果，按原scope取消/错误反馈。使用原raw JSON、expanded全文显露嵌套键及空值，跳到真实payload内容；不逐字段猜路径或合成可见消息。大JSON仍由已有展开控件承担用户阅读，当前改动不承诺逐字符高亮/跨字段查询的新搜索语义。恢复与其他结果的raw/expanded状态保持原所有者；显式选择可再切回阅读视图。
- 测试边界：检索到subagent-history-file-projection纯文件角色/原身份数据合同，不是DOM、组件渲染、文案或截图测试，保留但本批不运行。无新增/修改UI自动化；改动均属界面定位/投影，真实桌面基线与候选交互/截图验收，类型/build/docs仅作辅助。若触及新后台业务契约再加正向测试，本批尚无此变更。

## 实施设计

1. 原search segment标记结果来源，完整命中时把结果标记及原消息ID带给locate；共享structuredResponseDisplayKey供原CardParts和搜索使用。
2. locate核对原结构化值，写入同一阅读状态raw=true/expanded=true，再通过原滚动请求携带payloadIdentity；共享navigation resolver在原卡内按payload identity和原message identity解析，主/子列表沿用现有挂载/作用域/高亮机制。
3. 不修改尚无真实页面证据的子会话Card投影；不增加新消息、持久事实或专业agent调用。补充当前架构阅读合同，只声明本批实际结果。
4. 基线191保护检查/原句柄21361退出、成对副本和端口退役后，用build后的192正常开发/ui实际点击同一nested命中，人工确认匹配键false及其他nested原值默认可见；复查普通正文/来源定位及阅读切换，记录实际验证范围。全部服务和自有页退役、保护检查、清晰提交/上游普通合并/push后继续。

范围复核：早期候选含9行子会话投影补充，但未取得该区域真实页面证据，不能交付为已验收能力。保存本任务精确差异，撤回仅本任务这9行（原文件备份与HEAD一致），最终构建和主对话截图以缩限后的候选为准；不以测试夹具、伪消息或自动化渲染补足证据。受影响的主搜索控制流不变，子会话缺口保留上述明确记录。

## 最终实现与验收

- 最终生产差异只在6个overlay文件及当前架构：原结果segment保留命中类型，shared display key连接原JSON reader与搜索；locate验证canonical结果并切换现有raw/expanded状态，原滚动请求携带payloadIdentity，原resolver按payload和message双身份落点。没有新增renderer、模型交互、消息/Part、持久状态或后台业务接口；子会话Card源文件与本批原备份逐字节一致。
- 192本人鼠标选择布尔~/命中后直接看到原JSON的false、0、null、空对象；切回阅读视图可用。普通正文“保留退款负号”经Enter定位原msg_g0VcHtYrC00o21u2lYtx；来源N02匹配同一消息的保存摘录，定位后本人打开原摘录看到N02/退款/-4.85及六行原记录。两份紧邻动画的截图是过渡帧，不作最终视觉证据，归档只收final截图。
- 缩限后的最终build原86909实际加入0。193正常开发/ui56561，本人重新Ctrl+F查询布尔~/，1条命中原msg_g0VcHtaBG00rpIipDHsz，Enter后直接呈现expanded原JSON全文；final-located-result.png本人确认上述嵌套值完整可读。最终图与实际最终范围绑定，不借用早期候选图证明已撤回的子会话能力。
- 本批6份PNG本人查看并归档：两份191基线、192结果/正文final/来源final三份、193最终落点一份。675/679/683自有页均关闭并核对0残留。原输入150字节与prepare副本一致，原结果Message行全等、独立Decimal核算仍6/17.65；4620旧行、23原文件、76公开产物/6表格、8业务输入、三代码、2完成Task23引用59字节CSV保护通过。
- 类型原59487加入0，最终build原86909加入0、renderer surface通过；docs354/26、架构20文档通过。本批只有UI呈现/定位改动，未新增、修改或运行UI自动化，也不把后台projection夹具或源码字符串当视觉验收。
- 191原21361、192原72292、193原12026均实际加入退出0；每次2个精确Sol流式预检，共6个200/EOF。它们只验证凭据/完整模型目录/实际模型；本批业务验收读取前批真实完成任务，不冒充新业务模型执行。副本成对清理，56099/62093/56561退役；最终OfficeCLI1.0.158五受管文件真实核验通过，记忆46/idle/0pending/0dropped。
- 工具修正：首次192打开页早于runtime ready，URL错误；读取真实ready回执后在同一自有页导航实际62093，未请求用户前台操作；193在启动回执ready后才开页。复制来的受管文件检查器固定读run188，正确报缺失，已改为显式run参数并重跑run192/run193真实5文件核验通过，没有补旧回执冒充当前运行。
- 未完成项：子会话独立Card投影遗漏structured仍未修；未跑其新模型或桌面场景。大JSON逐字符高亮/跨segment查询不是本次新合同。精确系统剪贴板字节及原生横向中文图表裁切保持前批已知限制。版本0.1.56/schema13及依赖不变，无Release/tag。

证据见[本批产物](../../artifacts/2026-11-29-structured-search-reveal/README.md)。提交/推送完成后的私有delivery-result.json保存原push句柄退出与实际远端核实，不在推送前伪造回执。

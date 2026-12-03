# 时间序列发布的顺序契约与错误反馈调查

## Recall

用户要求持续按批次调查并实际修复、真实桌面截图人工复核、聚焦正向功能测试、范围提交/合并最新上游/普通推送，直到明确停止。由本人独立工作，禁止Codex子agent；现有成对Provider（模型服务提供方）凭据及完整模型目录授权，精确openai/gpt-6.1-sol全部流式且不限制请求。凭据不进入消息、日志、spec或提交；隔离服务必须验证凭据、模型投影及实际请求一致。禁止UI（User Interface，用户界面）自动化测试、额外分支/worktree、rebase/force/no-verify或操作用户进程。当前所有分析和证据均先落盘再实施；没有真实根因不改产品。

前批0a4bb71c572691e05ba2c890e6fc1a7c332c8672已提交并普通push，原62450→fe0c56/0，独立f50adb/0确认实际remote/upstream/local同一HEAD、0/0、索引空、原178状态/五indices原bytes及10交付文件/96 ZIP成员全部保持。原生图表轴/画布和Code静态文件名点击展开意外关闭的共享根因为根不可点击focusable；唯一top-layer open/close各一行tabindex=-1生命周期已根治，Tab真实外出/外部点击/Escape/owned菜单与全CSV/JSON原件验证通过。MCP全屏与窗口blur未做真实本批验收，未冒称。原business7254→4aef64/0、observer57599→ffcd28/0且health200；17精确Sol200/EOF、15逻辑done0retry，两sessions17完整消息，一个Work输入、零Task；一次冻结92表38文件227762字节。候选13323原最终输出0bd6f7明确exitCode0且句柄退役，工具没有独立outer exit_code字段，诚实保留该限制；0模型请求，自有633/657已关。最新原件完整保护入口candlestick-range-recovery/verify-originals.py，22362→951e35/0覆盖本批及全部历史，禁止重跑旧原件/业务程序或重新冻结。

本批初始HEAD0a4bb71c5，178状态和五共享索引原bytes已保存在独立scratch candlestick-time-order；相关9文件修改前原件已保存。继续使用已读computer-use及benchmark-debug-template技能。已读现schema、publish工具和persist全生产读写入口、唯一Candlestick renderer及纯投影服务、当前07-panel、2026-11-27价格与逐条读数历史。既往均明确无序/重复time为未知，本次不把旧通过样本推断成边界通过。

全仓定义/调用审查：InteractiveArtifactCandlestickPoint只要求time为正整数、OHLC（Open/High/Low/Close，开高低收）有限且高低包住开收，volume可选非负；series只要求1–20000条，没有顺序或唯一性约束。唯一renderer原顺序映射setData，原time Map按时间索引、默认“最新”取数组最后一条；volume初建/主题也是原顺序。CSV（Comma-Separated Values，逗号分隔值）导出保留原序列。模型工具投影由canonical schema生成，cross-field校验回到同一canonical；persist发布/读取也共用该schema，不能随意收紧而使既有用户数据读成corrupt。现提示只解释OHLCV，没有时间顺序约束。没有另一排序实现或独立序列事实源。

官方5.2 [ISeriesApi.setData](https://tradingview.github.io/lightweight-charts/docs/5.2/api/interfaces/ISeriesApi#setdata)明确要求较早time在前的有序输入。源码线索显示公共接受合同和native库前置条件可能不一致，默认“最新”也可能受文件行序影响；尚未取得真实图形失败证据，不能先判定数据损坏或实现某种排序/去重。重复时间如何呈现尚属未知，禁止擅自丢行或改写作者数据。

## 实施前任务、调查与影响计划

1. 新独立项目6条合成温度区间，源行序索引4/0/5/2/1/3、时间各唯一，三位小数、一个未提供volume和一个真实0；由自然Work请求本人实现Python标准库CLI（Command Line Interface，命令行界面）和正向子进程测试，默认/中文空格路径，核对真实全部数值。发布原6条收到顺序的candlestick及完整JSON代码；不创建Task或委派、不联网安装、不操作Git。真实工具约束若冲突由模型如实反馈，不插入host流程门、合成消息或改写原件。
2. 成对材料和精确模型streaming预检后，通过自有开发/ui原生提交一次，观察自然终态、实际Tool输入/输出与持久GET、全原消息/请求/文件/Git；页面本人查看图形/最新读数/逐条交叉线/完整下载。先证明公共接受与实际阅读是否冲突，再决定产品修复或有证排除。无UI自动化/DOM/组件/源码文案或像素测试。
3. 若发现乱序/重复time问题，先审查所有发布入口、读取历史、复制、SDK（Software Development Kit，软件开发工具包）与OpenAPI、错误契约、投影/导出/日期/主题与测试、文档、保留数据要求。禁止在未明确旧数据影响时收紧共用读schema、静默去重或把源行修改成另一个事实来源。重复时间的实际代码/持久化/页面证据不足就标未知，不凭库断言扩展结论。
4. 实施前补齐实际现象、触发点、数据流根因、旧路径未根治原因、公共合同与数据/测试/文档/交付风险；非UI契约用聚焦正向checker覆盖明确输出或错误类型路径，UI只由新Node候选同原件真实交互/截图复核。候选不复制凭据/模型目录并检查0模型请求。
5. 原业务自然终态、reader及逻辑活动收敛→observer先退出且source health200→源原句柄退出/成对副本退役→一次冻结全部表/文件/消息/trace/Git。新候选原退出、原件全链保护、文档索引检查、范围提交/fresh fetch普通merge/完整待推集合审查/正常hooks push及独立实际remote核对，然后下一批。任何调度/队列/恢复/并发/终态异常立即审计全部生产入口、Task/Mission/Session轮次、正常/终态、重试重启、串并行及多项目，不以单场景通过排除共享根因。

此时仅为调查与实施前计划，尚未启动新业务Provider或修改产品。排序/唯一性失败及修复方案均待实际证据。

## 已证根因、共享影响面与实施决定

原64747/pid11308/50888正常开发/ui，成对预检精确Sol通过；Work ses_hZ1H7WMbTV7f00cR8Nc0/prj_hJ0IDLLdzR7zWSZ5QWRN由b6b240/0创建，自有669原生只发送两个自然输入。首轮原始6条发布art_g0VcidWN50088NV00fG6成功，完整JSON art_g0VcieCeI00iB03Slw4I成功；后续自然追加独立测量，原6条后追加time1796169600/19.9/19.935/19.88/19.915/volume8，第二图art_g0VcieSy800QqsdgKRhl也成功。工具输入、真实HTTP200及原生下载350B/401B六/七条分别完整逐值与原源一致，1173b6/0还证明JSON全对象与实际5551B输出相同、原CSV文本含签名及换行保持；模型未排序或去重。JSON导出5321B与磁盘仅序列化行尾表达不同，不把其大小差异当失败。

baseline-arrival-order-inline及稳定展开expanded-settled本人查看：只有空坐标，最新标签实际显示00:45/20.315/13，而原最大时间01:15/20.515/15。实际browser errors保留同一生产bundle的Candlestick Value is null栈；早先expanded.jpg为操作后的旧inline帧，未冒充展开证据。baseline-duplicate-time-inline本人查看七条也是空图，最新甚至显示追加的00:00，原Tool仍未反馈冲突。其同time原第2条20.000…20.015/10与第7条19.9…19.915/8是不同独立观测，不可自动覆盖或聚合。

直接根因是source-order数组未经适配进入native setData；安装5.2开发库checkItemsAreOrdered要求严格递增，production入口去掉该断言却仍依赖排序进行时间索引/绘制，实际生产异步绘制抛Value is null。time Map对重复键还会覆盖源行，默认at(-1)把文件顺序误标为最新。旧修复只处理价格精度、量pane、缺失投影、交叉线与展开focus，有序六条/96条都不能暴露这个前提。不是凭据、模型丢数据、发布所有权、CSV导出或调度问题。

共享入口与影响已查：两种publish工具实现均通过canonical后进入唯一publishInteractiveArtifact；其它生产持久发布调用也进入该owner。schema同时服务工具投影、持久读取、复制与SDK，禁止在canonical schema增加会使既有七条历史记录读为corrupt的refine；当前格式/数据库版本不变，不需要迁移。现有历史原件必须继续HTTP200且全字段/顺序可下载。全部前端普通/展开、初建/主题volume、crosshair/latest需使用同一个时间投影，Frame仍以原payload复制/导出。

实施方案（产品尚未改）：在util增加唯一宿主无关的纯时间序列投影。它保留全部原点引用，唯一time时只生成按time升序的派生数组；重复时返回明确duplicate-time结果，包含实际time和第一次/重复的原始一基行号，不去重、不改值或源数组。后端发布owner复用该投影的数据完整性结果，对新重复记录返回NamedError明确诊断与行号；独立观测应保留表格，而非伪造time或自动合并。schema的series说明投影同一当前合同，原持久读取保持完整历史协议。无需新配置、模型host路由、fallback或额外工作流状态。

前端唯一CandlestickArtifact在原Frame内消费同一投影：ready进入现native chart子组件，candles/volume/latest/time索引都用同一时间数组；Frame复制和CSV仍使用作者原payload。duplicate-time历史记录在Frame内显示当前语言的具体冲突和完整原件下载说明，不创建空native chart、不隐藏原件或重写数据。新增中文/英文文案同步接入实际locale日期和数字；主题、双pane、原生视口及生命周期沿现组件。需要局部wrapper/原chart子组件是为在合法数据之后才创建native图，无第二渲染机制或并行数据事实源。

聚焦非UI测试覆盖全部排序输出/源顺序原值、单条、有序、遗漏与0、重复首尾原始行号和明确错误结果；后端真实内存数据库所有权下发布乱序原件并读回原序列、重复输入得到NamedError完整数据。现9项价格/日期/量投影测试保持。禁止UI/DOM/文案/组件自动测试；真实新Node候选克隆一次冻结原DB、0凭据/0模型请求，六条实际完整绘图/最新01:15/每条交叉线及缺失0、七条本地具体冲突/下载、ENdark和恢复中文系统100%，全部截图人工复核。另需小型隔离精确Sol自然发布验收，证明新重复错误真实反馈给模型并如实回答；其成对材料/请求/消息/原件及退役须独立保留，不能冒充只读候选0模型。

原业务已自然stop，21物理精确Sol streaming/HTTP200/EOF，observer55733→06be72/0后源health7d8fad为200，原64747→9ce361/0、配对副本退役。c31748/0一次冻结92表38文件265855B并MessageStore两sessions21完整消息（预检2/Work19），两个自然Work输入、零Task；自有669已关。完整程序和测试已读取，三项正向子进程测试与默认CLI真实0；源码测试从原型到最终曾做字段断言强化，实际原输出完整保留，不重跑原文件。现原件及旧链保护73688→1ea428/0通过。实施风险为旧原件读被拒、复制/下载改变、错误局部性、两pane时间轴分裂、最新取错、主题和当前语言；分别由原HTTP/完整导出/实际局部alert/共同投影/逐条读数/原生主题语言复验解决。

## 实施、聚焦检查及真实候选结果

唯一util投影已由后端发布owner和前端renderer共用。新重复输入以NamedError携带真实time/rows反馈，历史读取schema保持原结构；schema.series描述、OpenAPI和SDK类型注释通过实际generator同步，只有两个生成文件的4行说明变化，wire shape不变。前端ready图使用相同排序点集处理candles、初建/主题volume、time索引与最新读数，原Frame使用原payload导出；历史duplicate在Frame内显示当前语言具体行号/UTC时间及下载说明。没有原件改写、去重、第二chart、额外状态机或迁移。

初轮91fdb3/1：后端两项和现9项价格/日期/量测试通过，新增util参数化数组被test.each按参数展开，两个case收到单点而不是数组。改为显式source字段后0237ae/0为17项/17断言；随后util类型644ea2/1指出test.each推断只读期望与返回可变副本不一致，期望改为完整数组/行号元组副本，95bfdc/0类型及最终7445eb/0 17项17断言通过，未降低行为期望。overlay81603→2ec3fb/0、backend96455→3ce3a5/0、语言ca004c/0两locale3553键、renderer084426/0通过。第一次Node构建623066/1因从仓库root调用相对root=src配置找不到/main.tsx，改为现package工作目录后原43087→e591a5/0，1m1s正常构建；未把失败构建当候选。SDK generator52495→d085f1/0成功，当前Provider schema1c2cc8/0十项16断言通过。routes检查一次脚本名23e7c8/1拼错未执行检查器，改用当前实际脚本路径后重跑；不是产品或接口失败。

本人自有676查看同一历史三份原件。candidate-historical-initial显示七条具体第2/7条冲突，candidate-six-expanded-final显示六条完整时间递增图、双pane和正确最新01:15/20.515/15；六张candidate-point-0000/0015/0030-missing/0045/0100-zero/0115均本人逐张查看，全部OHLC/时间/样本数匹配原值。00:30明确“未提供”，01:00明确0。英文深色完整六条图与原生200px拖动的平移已实际查看，两个pane保持共同时间轴；英文七条inline/expanded提示对应Source rows2/7、Dec2 UTC00:00，原作者标题/消息不翻译。实际下载六条350B、七条401B仍与基线全bytes相同，并逐行保持收到顺序4/0/5/2/1/3及追加观测。中文/系统主题/100%已恢复，candidate-restored-chinese-duplicate-final是稳定末图，自有676已关。早先candidate-six-expanded.jpg实际点到了offscreen虚拟化区域，只得到loading旧帧；expanded-settled.jpg为resize中间帧，均保留但不计稳定展开通过；实际滚动使header可见后原生点击并重新截图才是最终证据。没有UI自动化、DOM/组件/源码文案/快照/像素测试。

另一个隔离真实Sol验收原14877/pid38744/63938使用完整配对材料，独立Work ses_hjdDhQ7uOMiSJbdwAn8Z/prj_hmttQuEn1DEMPuaQLy5W，自有673原生发送一次明确实际工具验收输入。模型真实read→publish六条成功art_g0VcihBZk00Qjq4fAfhS→publish七条error（prt_g0VcihCQG00J301XYvlv），failure.kind=tool-execution/name=InteractiveArtifactCandlestickTimeConflictError，canonical_error_metadata为time1796169600/rows[2,7]，完整诊断保留在真实消息。自然最终stop如实区分成功/拒绝，未伪造时间、改数据、写文件、运行程序、改Git或委派；acceptance-natural-feedback实际页面本人查看成功六条图、正确最新01:15及自然拒绝说明。工具失败明细只展开第一层，截图仍显示“详细信息”入口，没有声称点击过下一层完整诊断；完整错误由真实HTTP消息及持久checker核对。

9e2a59/0独立核对原全部Tool/候选HTTP200原三份payload完整相同、实际六/七条导出原bytes/原行序/所有数值和两项目Git的HEAD及mode/objectID/stage/path身份；原CSV291B保持。638d02/0只在私有副本实际运行3项业务正向子进程测试、默认CLI及中文空格路径，全部0/完整结果对象相同，原程序/输出未重跑。原业务21精确Sol200EOF/18逻辑done0retry，验收7精确Sol200EOF/5逻辑done0retry。验收observer75151→10ecb2/0后源health e77c51为200，原14877→39d8c5/0/配对退役；9cfab0/0一次冻结92表26文件208995B、两sessions7完整messages（预检2/Work5）。候选43663→283754/0实际0模型请求，原历史/验收三自有669/673/676均已关闭。原件新/旧全链保护正在运行，未重开任何完成业务或重新冻结原数据。

本批未验2万条/极端时间或价格范围、屏幕阅读器、其他主题和MCP应用；未声称覆盖额外编排入口。无调度/队列/恢复/并发/终态异常。当前修改均属于时间轴数据完整性、原生投影及真实错误反馈，后续仍需文档索引、完整原件保护、scope提交/最新上游合并/正常push和独立实际远端核对，完成后进入下一批。

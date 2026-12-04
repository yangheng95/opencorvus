# 关系图匹配节点的键盘阅读

## Recall

用户要求本人持续批次迭代至明确停止，不用子agent；现配对凭据/完整模型目录与精确openai/gpt-6.1-sol全部流式不限。完整根因/影响先落spec，再真实修复或功能、桌面交互/截图本人复核、聚焦正向非UI检查、范围提交、fresh fetch普通upstream merge/完整pending审查/正常hook push原实际0与独立实际远端后继续。禁止UI自动化、额外分支/工作树、秘密进入prompt日志提交和Release。

前批47c9eee8e13d33c479005a01d313b7fafc11972d修复Dashboard合法极小数值显示0/-0，52证据成员，原1047215B/ZIP707585B；真实Sol18物理全流式200EOF/16逻辑完成，程序/两正向测试、全部数据/原生导出和中英/普通/展开/typed filters通过。原push11805→148db1实际0，独立6cf2f4 HEAD/upstream/实际远端一致0/0、9文件/index空/171用户删除与五索引原bytes保持178状态。最新完整保护入口dashboard-metric-precision/verify-originals.py，旧所有source不重开/重冻。

沿用此前记录但未实现的节点键盘阅读调查。已读当前唯一NetworkArtifact全选择/query/camera/主题/详情与原生生命周期、artifact-network唯一ID投影/三项纯图模型正向测试、InteractiveArtifactPart reader key、SearchField完整事件顺序/输入法编辑器（Input Method Editor，IME）组合处理和通用键盘结果导航、Terminal同类Enter/ShiftEnter、两语言键、现network toolbar及详情CSS、07-panel数据/相机/选择公开合同。全仓查找匹配导航/selection/matchingIDs确认没有第二套Network搜索导航。SearchField现可传onKeyDown及ariaKeyShortcuts；通用HTMLElement结果导航仅服务实际可focus的列表，图元素是canvas内对象，不伪造DOM列表或给库之外再建状态owner。当前触及/检索路径无UI自动化；三项图数据test不涉及DOM、组件、canvas或浏览器，不当视觉。

## 真实基线与完整根因/影响（产品修改前）

完整复用原真实Sol Work ses_huLOx0J6HlEgZBhkq6i6、prj_hQfLE724YQe2PPAvNrqY、art_g0VcpPryM00JHlkzBwFK；原完整6nodes/7edges/所有原ID/metadata与真实CLI/16流14逻辑已正常退休并冻结，不新增模型请求或改原数据。新0auth0request完整历史副本原44878/P41308/55021，临时页241808310。本人真实展开、搜索输入匹配2/6，native Enter和Shift+Enter都保持查询焦点，画布两匹配输入节点可见，但没有节点详情（baseline-keyboard-query-no-detail）。Tab实际顺序为清query、Fit、Clear selection，然后下一份publication action，图内无节点阅读入口。最后Tab的settled截图显示展开popover自然收起且焦点回普通阅读下一工具，排除“焦点困在遮罩后”猜测，不能将先前帧当作通用modal故障。再实际鼠标点原input节点，baseline-mouse-node-positive-details显示其原ID、演示1/0007/true/0/null，证明数据和既有详情正确。

直接触发是用户通过键盘筛选出节点后需要逐一阅读。根因是搜索只驱动matchingIDs/邻域样式和fit，未连接一个原生节点选择动作；canvas没有可Tab逐节点对象，SearchField也未绑定提交/结果键。当前详情正确地只订阅原生select/unselect，不应靠另造“键盘当前节点”状态补视图。此前NI修身份隔离、EI加边详情、NS清选择、NR保query返回均未提供选点入口，旧正向图数据只证明库可选择，不能证明键盘有入口。影响所有network reader布局/正文和展开中原标签匹配节点，尤其两个同label但不同原ID/metadata；边的任意键盘选择属于另一能力，本批不宣称全图无障碍完成。

定案：在同一Network toolbar加本地化上一个节点/下一个节点Buttons（题名含Shift+Enter/Enter），SearchField绑定相同两个动作并声明ariaKeyShortcuts；只处理非IME且无Alt/Ctrl/Meta的Enter，Shift决定方向，保留SearchField原Escape清query。以当前matchingIDs过滤native nodes，按原生输入/作者顺序取匹配对象，从第一个当前已选匹配节点作anchor，向前/后循环；没有选中匹配时Next选第一、Previous选最后，零匹配不操作并禁用两个按钮。空query本来匹配全部原节点，导航即按原序阅读全图，不另设隐藏模式。明确此anchor规则，不增另一个索引/选择信号、query state或持久化状态。

用户每次显式导航调用native当前选择集合unselect，再目标node.select，继续由原事件投影原ID/节点metadata。它将混合/多选收敛到一个当前匹配节点，是用户显式“阅读下一个”的语义；鼠标/Shift多选和原边详情、清除仍归库所有。统一复用现fitGraph(search)揭示查询邻域，不保另一camera快照，内部node:/edge:ID不显示，原作者payload仍唯一导出来源。官方https://js.cytoscape.org/#selection 、https://js.cytoscape.org/#eles.select 、https://js.cytoscape.org/#eles.unselect 的成熟API及现架构数据owner保持，不改模型流程/工具/host gate。

相关public props/API/schema/持久数据/迁移/路由/权限/配置/依赖/模型提示/版本/Release不变。新增仅界面交互及两语言各两key/当前架构。现toolbar支持flex-wrap且search宽度上限280px，优先复用原布局，不为新按钮硬编码第二套排版。风险是Next在相同标签下反复选同对象、首次逆向/循环边界错误、图ID映射混淆、IME提交被吞、零匹配误选旧节点、焦点丢失或窄普通reader工具条溢出。候选本人真实输入2/6→Enter选input原演示1→再Enter选node:input原演示4→ShiftEnter回前者，Next/Previous按钮和循环、中文原ID输出节点、0匹配/清query与清选择、现边鼠标选择及完整6/7导出、中英/正文/展开均须实际截图；不新增UI测试。保留纯键盘选边、屏幕阅读器、其他系统/最大10000/50000图规模未验收的范围。

基线原44878→fa185f实际0，6cf2f4内独立生产公有catalog资格88providers/2004073B/0auth0request，原用户五窗口/Gmail保持、自有tab关闭。无调度/队列/恢复/终态异常，不归因于模型。后续现三项纯图正向数据检查/类型/Node构建/renderer/i18n/docs只辅助；0auth0request同完整原source候选、实际下载/原件链新exclusive验证、白名单无秘密归档/范围提交/正常上游同步推送后继续。当前产品尚未改，完整分析和影响齐备。

## 实施和实际候选验收

实现同一navigateNode动作供SearchField非IME Enter/ShiftEnter和两Button使用，native matching nodes/原生selected计算anchor并循环，batch内native取消全部选中再选目标，现fitGraph(search)复用；没有active index/第二选择或query状态，现事件仍唯一投影原ID。新增中英各两key及架构公开动作合同，不改CSS/数据/API。现三项纯图模型正向测试3pass7断言实际0（d1d8b4），类型原36392→de9a9e实际0，Node原61010→87cabf实际0，renderer/i18n e63e8a实际0。原真实source的生产checker再次abb53e实际0，全部16完整消息、原6/7所有字段与真实CLI及原下载保持；这些数据检查不冒充视觉。

候选原46264/P25584/55043，0auth0model requests，同一次冻结source完整只读副本，本人临时页241808314。中文普通工具条完整显示所有控制，展开后实际输入输入2/6：首Enter原input/演示1/0007/true/0/null，再Enter原node:input/演示4/0012/false/12/合成南区；焦点始终SearchField，画布原选中边框和全部原属性本人截图复核。ShiftEnter返回首节点，再逆向从首环回末；Tab到Next/Return从末正向环回首，ShiftTab到Previous/Return回末并保留按钮焦点。清选择后首次Previous从末开始，按原当前选择计算而非隐含索引。

清选择后无匹配查询，Previous/Next真实disabled、明确no-match，Enter不生成选择；Escape恢复空query6/6并保持展开/搜索焦点。空query首次ShiftEnter选择最后原Unicode中文:节点/演示6，改query输出后按现原生anchor前进至output/演示3。清query回6/6，再鼠标选原参考边仍显示node:input→review/0.5，显式Next将边选择替换成原input的一节点/0边详情，完整原图仍6/7。这不扩展为任意键盘选边能力。

Appearance英文返回同reader，Previous node/Next node及快捷键题名、计数和原属性产品标签跟随语言，作者中文label/metadata/ID保持。普通工具条英文status在原布局自然两行，控件没有裁切或重叠，未为此另造CSS。英文普通搜索输出/Enter选output，六Tab实际进入有界detail，浏览器原生focus自动揭示完整原metadata（candidate-english-inline-keyboard-details）；六ShiftTab回Search，Escape清query、ShiftTab到Expand、Return展开、Tab到Search、输入输入/Enter在英文展开模式阅读原input（candidate-english-expanded-keyboard-reading），整段无需鼠标选节点。

查询2/6且有选择时原生下载合成依赖图：跨集合身份 (4).json2645B，f7d1a9实际0逐字节等于原canonical完整6nodes/7edges，所有原字段/类型/作者顺序保持。候选原46264→ffa8f0实际0，生产公有catalog资格ba80f5为88providers/2004073B/0auth0requests，原五窗口/Gmail保持、自有页关闭。没有新Sol请求或原source恢复/重冻。未真实启用IME组合、不声称全部modifier组合/多匹配多选anchor、键盘选边、屏幕阅读器、其他系统或最大规模均已实测。动作后前一画布帧保留，主验收截图取稳定状态本人复核。

## 交付收敛

Node实际1分6秒，delivery-docs 935bfc实际0。完整保护原98338→b069b2实际0，两个view实际正常退出/0请求/公有catalog和原用户窗口/完整原生下载保持，并递归最近Dashboard及全部旧原来源的全表行、全部文件/目录字节、完整消息、Git与trace。白名单42成员、原1303282B/ZIP892519B（c3d4bb），逐成员真实字节与ZIP CRC通过、实际授权凭据扫描0命中，本批新增模型请求0。仅本批10文件及三索引本批一行，五用户索引原bytes/171用户删除保持；fresh fetch/普通upstream merge/完整pending审查/正常hook push原实际0及独立实际远端核对后继续，不执行版本发布。

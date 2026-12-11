# 文件读取期间的导航反馈

## Recall

用户要求本人持续分批迭代，先根因/影响/spec（规格），再真实可见GUI（Graphical User Interface，图形用户界面）网页交互、原图人工复核、聚焦正向检查、已授权准确openai/gpt-6.1-sol不限量全流式真实任务、清晰提交及fresh fetch/普通merge/完整待推审查/正常push；不用子agent、新聊天、分支或worktree（工作树）。只使用可见应用内浏览器2，不操作用户原生桌面或窗口。禁止UI（User Interface，用户界面）自动化、源码文案/DOM（Document Object Model，文档对象模型）/组件/快照/像素测试；保持其它修改者内容，特别是inbox-runner.ts。完整auth/models成对使用已获授权，内容不入prompt、日志、spec或提交。

上批dd85a68cd55b7e78f4b1eec34556fd4a7b7f085d已精确提交9路径，但普通合并原6637→85e15e/1被共享工作区拒绝：fetch取得a8c83a8b6，22个重叠路径均含与远端不同的其它未提交内容。只读重叠清单保存在上批私有remote-overlap-review-1.json。禁止stash、reset、覆盖或代为提交他人工作来绕过；保留已提交/未推送事实，继续独立调查并定期重试同步，不声称已完成上批推送。另两笔授权交付经实际追加检查：Protocol契约原34232→9d37d8/0，4通过/23断言；Capability/MCP/SessionLoop契约原40035→08ed3e/0，16通过/49断言。单测只是局部契约，不能冒充其它页面或真实Provider验收。

当前唯一保护manifest为opencorvus-iteration-20261211-project-change-context/delivery-protected-manifest.json：62数据库源/3档案/3268规范消息，全部永久只读，禁止重开/绑定/克隆/迁移/重冻旧运行态、项目或页。仅复用已核验helper代码、公开输入和静态UI资源。新批私有opencorvus-iteration-20261212-file-navigation-feedback保存start-status/index/HEAD，HEAD dd85a68cd、369条状态；受影响生产文件起始无独立差异，写入前另存原件和完整diff。已有其它工作保持。

已读上批Recall/实际截图与checker结果、当前07-panel的文件读取/不可变比较/未保存决策/焦点与busy合同、file-workbench全部admission/公开文件导航入口、FileEditorPane的真实read/resourceReady/isBusy/owner注册及状态区、main的渲染链接委托/openRenderedFileLink与文件面板打开机制、workspace文件调用、DiffPreviewPanel和SourceParts调用。全仓搜索registerFileEditorBeforeNavigate确认唯一生产所有者为FileEditorPane；现有测试适配器只读审查，未运行UI自动化。纯服务状态契约与模拟传输测试不能当网页验收。检索到不存在的error-reporting路径后已用rg文件清单纠正为diagnostics；工具路径错误不当产品故障。

## 可观察现象、根因与影响

上批中文报告仍在读取时，旧Preview中的相对文件链接可点击，但报告保持原样；关闭控件同时不可用。读取就绪后再次点击才打开正确的reports/data CSV，返回和原焦点都正确。首次点击的内部结果未直接记录，具体busy分支仍需新实例证明，不能凭最后画面猜测请求已派发或文件路径错误。

生产控制流已确定：main委托捕获真实文档/位置，调用openFileReference；current文件来源、Review current-file和SourceParts等也进入requestFileEditorTarget。prepareFileEditorTarget在reservation或唯一owner.isBusy时返回busy，在取消/所有权变化时分别返回cancelled/superseded；FileEditorPane的isBusy正是!resourceReady或saving/reloading。requestFileEditorTarget把所有非ready情况压成false，调用方不显示busy反馈。现有保护正确地保留正在读取/保存的资源、草稿及版本；缺陷是有原因的拒绝被静默呈现，并非文件路径解析、保存比较或引擎调度错误。此前标签/相对链接验收只覆盖就绪后导航，没有根治这条反馈路径。

影响范围覆盖共享requestFileEditorTarget的打开当前文件/引用/外部来源、文档返回和关闭请求。prepareFileEditorClose的工作区/连接/文件修改决策继续保留既有调用方契约，本批不重构。文件内容、不可变比较、API（Application Programming Interface，应用程序接口）响应、布尔返回、路径/编码/文档链、版本校验、权限、LLM（Large Language Model，大语言模型）工具和流式消息、数据库/schema（结构）/迁移均不改变。若新实例出现调度/唤醒/并发/恢复/终态异常，立即横审全部生产Chat/Work/Task/Mission occurrence（执行轮次）、正常/终态、重试/重启、串并行和项目隔离；当前读取busy只能作为UI资源admission现象，不把它降格或误报成引擎故障。

## 唯一实施方案（待真实基线复现后执行）

在现有file-workbench唯一入口记录最新一次实际busy拒绝的瞬时UI反馈，绑定当时selectedFileTarget对象、API authority（连接归属）和既有reveal revision（显式显示轮次）。只有这些身份仍属于当前资源时才投影反馈；成功提交目标清除它。它只描述一次真实用户操作结果，不复制文件内容/导航目标状态，不持久化，不加入队列、自动重试、延迟导航或第二所有者；取消和已失效操作保留原行为。

FileEditorPane使用现有Feedback组件呈现：真实isBusy或reservation期间说明文件操作仍在进行，完成后改为已就绪、请重试。消息接入当前中英文语言、role=status/aria-live（无障碍状态播报），不弹确认框，不移动原链接焦点。main仅在当前busy反馈出现时显示既有文件面板，保证从其它面板发起的动作也能看见原因；不递增reveal revision、不排队或重放被拒绝的导航。面板激活沿用既有磁盘新鲜度检查及其读取归属/版本校验，不能把显示行为推断成绝无其它读取。显示/消退属于一次瞬时操作结果，资源和连接退役后不跨项目泄漏。

风险是旧反馈跨资源残留、忙碌状态完成后仍显示旧文案、从隐藏面板发起时看不见提示或意外触发读/写。通过唯一目标/连接/轮次校验、成功commit清除、从实际owner状态派生当前文案、单独的既有面板显示效果处理；真实页面检查这些结果。没有死代码/废弃实现清理需求，不扩大到其它重构或版本发布。

## 真实验收和交付方案

新空开发服务提供/ui，基线复用上批已正式Node构建并实际join的静态candidate-ui，候选改代码后重新官方Node构建与类型检查。保留用户可见IAB页面；只有新页/新运行态可操作。真实公开source-594及两个同名不同目录CSV继续作为业务输入，模型核对初稿9750、修订为10000、真实复读并发布报告/CSV；独立checker以原输入和实际Tool before/after、项目文件、保存比较与HTTP下载验证，不以模型自述或摘要代替。

为稳定观察读取期间的实际操作，仅在私有验收服务前使用本机透明HTTP（Hypertext Transfer Protocol，超文本传输协议）转发，对全部新HTTP请求按同一可控延迟开始转发，内容始终来自真实开发服务器，原请求/响应流、状态与正文不替换。延迟不是mock（模拟）、stub（桩）、路由夹具或产品实现，也不注入页面状态；真实模型请求仍直接通过准确Provider流式路径。先查仓库没有可复用延迟代理，再查[Node HTTP官方接口](https://nodejs.org/api/http.html)选择原生流转发，只记录路径、状态和时点，不记录凭据/请求头/正文。需用实际原文件下载确认代理数据身份，再延迟真实read、原生点击报告链接并截图，读取完成后原生重试/返回。若代理失真，先修工具并重跑，不能以工具失败交付。

不新增/运行UI自动化；界面改变由真实链接/文件按钮/语言切换和原JPEG人工复核验收。覆盖英语/中文读取busy→ready-retry→成功跳转、两个同名文件路径/金额区分、返回文档焦点、重载和消息/parts完整性；其它发起表面以调用审计限定，不能冒称全部真实交互。若发现非UI产品变更须另补聚焦正向契约测试，不能以build/typecheck代替视觉证据。每源正常停止、原exec实际join、成对副本退役且原auth/models字节不变，再冻结一次；旧62源只读保护和新源事实一并核验。

新增记录/产物同步三个索引并运行package.json当前文档检查。只提交本人精确路径，README以HEAD加本人条目暂存，不纳入其它修改者内容。上批和本批在共享工作区允许普通合并时统一fresh fetch/merge、审查完整待推集合、必要验证及正常push，不绕过hook；无法安全判定/保留的重叠须精确记录已提交未推送范围和后续动作，不包装完成。目标继续active（进行中）。

## 新基线中的验收工具故障（产品修改仍未开始）

新原服务54345、透明转发64829、Work ses_hC9Va00RqJrFlNcdt7tQ，页面可见后才放行成对授权/模型前置检查。实际credential usable、catalog projected、gpt-6.1-sol/streaming通过。新公开输入在复制代码工具中经universal newline规范化，为748字节；真实原服务器下载与转发下载逐字节都等于这份新输入（b65f7d/0），不冒称沿用旧源749字节身份。新项目本轮原输入与其它部门文件仍按本轮实际原字节验收。

首次转发器只处理普通HTTP，未实现协议upgrade（连接升级）。原生Send后页面曾停留在提交画面，而原API的规范消息已从5条推进到9条、真实Tool陆续completed；03原服务页面直接看到完整过程及10000终稿，04原转发页稍后仅显示最后一段，不能称为“始终空白”或完整实时投影。当前生产server.ts把/global/transport/stream交给stream-socket.ts执行WebSocket升级；转发日志中该GET只有accepted/forwarded，没有普通response，Node http.request的upgrade不进入response回调。工具缺少所有升级连接的转发是明确根因，不是引擎队列或终态不收敛。影响全部共用实时传输的会话、Task/Mission及侧栏投影；普通文件下载通过不能证明实时协议完整。实际原服务GUI、规范消息/工具推进和生产路由共同排除“此页模型未执行”的解释，不以标题或模型自述归因。

先正常停止转发attempt1并原48269→5d82c2/0实际join，保留其原receipt/日志/截图；真实开发源仍active，未重启或重发业务任务。修私有转发器，为所有upgrade路径透传原始请求头、握手、head字节及双向TCP（Transmission Control Protocol，传输控制协议）流，沿用同一网络延迟，不伪造接口或绕过Origin/连接ticket校验。新attempt2使用新本机端口与新浏览器页，旧转发页已关闭；原开发服务、规范业务消息和授权副本不复制、不重开退役源。需要重新验证握手101、真实页面全部消息/侧栏与文件读取后才能进行原busy验收，不能把工具失败作为产品交付。

attempt2实际两次握手101，完整业务与侧栏已呈现，Review current-file实际打开报告Preview（05原图）；业务独立checker be5e03/0、10条业务消息/8工具通过。两个SourceParts点击初时没有打开面板，尚未直接记录内部原因，不把此未知观察归到路径或busy。本轮文件操作实际复用已升级的传输，因此仅延迟新HTTP请求不足以稳定延迟文件读取。继续对通用升级流的服务器→浏览器方向使用原生Transform按相同旋钮延迟实际数据块，保持原字节和顺序/背压，不解析具体业务请求、不注入响应。切回0后按原序排空，全部实时消费者共用同一网络条件；只有新attempt3的真实读取过程才用于busy复现。此前窗口关闭而原开发源保持active，工具版本和中间截图都保留，不重发已自然完成的业务任务。

## 真实基线定稿与实施边界

attempt2正常退出原11021→7baf70/0。attempt3新54220页实际打开报告；15秒通用延迟同时触发连接健康超时并使该次reload失败，07/08只作为网络条件过强的事实，不能当纯busy验收成功。切回0后09原图确认原reload重新成功、错误清除、连接Online。

收窄为3秒通用延迟后，原生Reload→当前无障碍树确认控件busy→原生点击真实报告链接→原图10，整个过程连接保持Online、报告原内容和链接焦点保留、没有操作原因反馈。切回0并在实际块交付后，11确认控件重新可用而仍无重试说明。12原生重试实际打开reports/data/区域 #594.csv（首区1250，非其它部门77777），13返回报告并恢复原链接焦点。网络trace保存真实3000ms延迟/实际交付时点，不以固定等待或DOM断言冒充行为；截图均由本人查看。

这一短延迟用例把根因收敛到现有reload将reloading置true、唯一owner.isBusy、共享admission的busy→false以及main忽略返回值。没有跨项目/连接切换、未保存决策或LLM新输入，不能归因于路径、队列或模型选择。UI前后原规范导出逐条消息及全部parts完全相同；业务checker重跑dbe8c9/0通过。保留其它SourceParts初次点击未知观察，不擅自修未证明的另一原因。

按上述唯一方案实施瞬时反馈；不修改布尔返回/prepareFileEditorClose/原保护，不增加导航队列、自动重放、Provider调用或存储。main的显示只响应当前资源的真实busy操作结果；直接文件导航成功将反馈清除。候选须在英语和中文重新观察busy→ready-retry→实际文件导航/返回，以及重载与规范数据完整性后才能交付。

## 候选实际结果与范围复核

五个前端实现/语言文件及07-panel按唯一方案完成，类型检查原48418→df007c/0、官方Node Vite构建原50316→5a75de/0；后续只改记录与私有验收工具，没有在该构建后修改产品实现。新原服务51968、Node转发51439、可见IAB91后分别证明credential usable、catalog projected、gpt-6.1-sol/streaming，再原生Send到新Work ses_hUZV9TcsWrjudBlru2S6。候选checker c82c2e/0与页面后重跑99f9db/0通过，业务10条规范消息/8工具、9750→10000、两份实际终稿、原输入/其它部门字节与保存比较均正确。

本人查看候选20张原JPEG：05/06为英语busy→ready-retry，07为正确reports/data CSV（首区1250）且反馈随成功导航清除，08返回报告并恢复原链接焦点；10/11为中文对应状态，12为中文正确CSV，13只是返回中的Loading，14才是中文报告实际恢复与原链接焦点。15验证中文重载后真实原会话/六条修改记录，未重发业务。16从真实已保存的比较打开当前报告；17先Reload、切到审阅页，再原生请求当前文件，实际重新显示文件页及busy说明；18完成后提示重试；19显式同文件重试已清除提示且保留原报告，20确认既有读取完成。两种语言和后台入口的短延迟过程均保持Online。

后台复核发现原方案“不以显示触发第二次读取”的推断过强，已修正原段。FileEditorPane现有active观察者会通过pendingDiskCheck执行磁盘新鲜度检查；该机制保留，对所有者忙碌时的检查继续等待既有保护，真实19/20也观察到激活读取中态/完成。拒绝的导航始终只返回false和瞬时反馈，没有排队、自动重试、第二目标或新持久状态。17背景入口原审阅按钮因面板切换被隐藏，焦点自然回到页面；只将05/06、10/11和返回链的实际链接焦点保留作为已验证结论，不声称所有发起控件都保持焦点。

新共享提交405f20a16的Recall明确为另已批准的Harness Step10权限快慢路径与恢复抽离；末尾仍是验证计划，补跑当前后端三份直接相关契约原40988→c55807/0：39通过/155断言，含快路径、慢路径/项目隔离、实际所有者与规范Message结算。它们是非UI局部契约，不冒充全部真实MCP任务或其它页面。此前62源保护原95147→ab0414/0（3268规范消息、3档案）通过；基线已原60260→73cd08/0和转发attempt3原50677→ec1278/0正常join，成对副本退役、原auth/models字节相等后冻结一次：101表/287文件/534 traces/12规范消息，12准确流式请求全EOF、10逻辑请求全done。候选继续按相同退役/冻结合同收敛，未宣称尚未完成的提交/合并/推送。

## 最终保护与提交材料

候选原19355→02e575/0、转发原64929→250e24/0正常退出并实际join；原auth/models字节相等、成对副本退役后只冻结一次，101表/287文件/503 traces/12规范消息。两源合计24准确Sol流式请求全HTTP200/EOF，20逻辑活动全done，无失败、取消或重试；UI前后10条候选业务消息及全部parts完全一致。原26563→7b1fa6/0完成最终只读保护，当前唯一delivery-protected-manifest.json为64数据库源/3档案/3292规范消息，全部永久只读；不重开、绑定、迁移、克隆或重冻这些源/项目/页。

review.zip实际2,613,090字节、60条目、33张未改动原JPEG，含公开输入、两真实任务最终发布原件、独立checker/网络工具代码、构建/类型/完整性/退役/保护收据。README明确早期转发器、15秒条件、中文13/同文件19的中态与各自最终证据；不包含凭据、完整模型目录、数据库、原全量会话或Provider traces。产品/架构六路径实际44行增加/1行删除；其它五路径为本记录、公开archive及三个索引，共11路径，暂存前按本人源文件原件及已复核实现比对归属。该比对只保护Git提交范围，不充当功能验收。

无非UI产品变更、无UI自动化新增或执行；相关后端补跑仅用于核验共享待推交付。当前版本不变，不创建发布、tag或PR。提交后仍须fresh fetch/普通upstream merge、完整待推集合审查及正常hook/push；共享工作区若仍有重叠未提交重构，保留它并精确记录未推送提交，不用stash/reset/临时分支或覆盖来绕过。SourceParts初次打开未知观察与冷读期间VCS短暂clean文案只保留为后续调查线索，不凭标题归因或在本批无证据修改。

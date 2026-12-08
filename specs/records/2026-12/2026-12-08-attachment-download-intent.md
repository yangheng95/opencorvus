# 附件命名下载链接直达交付

## Recall

用户持续分批迭代直至明确停止；本人独立，不用子agent、委托、新聊天、branch或worktree。原auth.json和完整models.json成对使用、准确openai/gpt-6.1-sol无限请求全部流式已授权。先完整根因/影响与落盘方案，再实现；测试打开并保持用户可见GUI（Graphical User Interface，图形用户界面），真实页面交互、本人原截图；非UI（User Interface，用户界面）有聚焦正向测试，禁止UI自动化/DOM（Document Object Model，文档对象模型）/组件/源码文案/截图像素测试、负向核心断言、合成消息、host流程门、平行事实源、无效源码摘要。不得把凭据内容放prompt、日志、spec（规格）或提交。所有本任务修改范围提交，fresh fetch普通upstream merge、全pending审查、正常hooks push与独立实际remote，再下一批；不发布或改版本。

前轮是progress：e9b9f27a2167fcc07c3bcc7ed1d2e56e67b8b480已正常推送，原commit24844→b0ddeb/0、fresh merge e6e222/0只本批11文件，原push28118→ad69e6/0全部钩子通过；f8005c/0独立HEAD=upstream=actual remote，0/0/index空，179状态/171用户删除、五原索引及三未跟踪目录保持。真实两库存任务39精确Sol200/EOF（End of File，流读取结束）、35逻辑done，三实际原件/完整表与筛选CSV/原生ZIP全bytes和相对目标正确。24c6ab/0只读39完整消息、两原源各92表141文件共667014B/全部目录各2Git4trace，接2214→2253。原source/observer均actual0，一次canonical/whole后永久只读；不重开/恢复/重冻。旧独立Chrome241809529/窗口241809528验收后精确关闭；core close因idle后Debugger unattached，已读troubleshooting，官方management精确URL核对后remove且own窗口0tabs，用户页未动。当前已重新核对main/origin e9b9f27a和179原状态、index空，五索引原bytes已保存。

本批scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261208-attachment-download-intent。继续已读computer-use和benchmark-debug-template技能；上下文恢复先重读本Recall与末尾事实。前批文件修改六行线索已排除：07-panel明确path coverage与saved Session比较属于不同subject，不按同名路径擅自删除。

## 已读代码、搜索、现象与根因

前轮verified17全页文本选择误触最终“原件下载”链接，实际打开附件预览而非直接落盘。原模型自然最终文本现已从冻结18消息原件读回，三链接确实使用完整正确的?download=文件名URL（Uniform Resource Locator，统一资源定位符），不是模型漏交或拼错。Read定义/description和共享interactive-artifact guidance明确返回downloadUrl用于命名原件下载；当前transport attachmentDownloadUrl/parseAttachmentResourceUrl把唯一download查询解析为同一个query-free canonical字节URL+调用方downloadFilename。

已读utils/markdown renderer、main两个body link委托、AttachmentPreviewHost/state、OriginalFileDownload/ArtifactResourceDownload、file-download、MarkdownDocumentImages/MarkdownBlock和TextPart。全仓搜索公开定义、全部调用、同语义与架构/历史；目前所见相关测试仅transport纯解析契约，非UI自动化，未运行。直接流：renderer对canonical和named URL均只发data-api-resource-url/href#；main一律openAttachmentPreview；现preview保留downloadFilename并授权读取metadata，再在底部原件下载控件由用户再次点击。字节、原名、权限读取都正确，但有明确下载意图的链接仍要求预览再点，和普通查看链接无法区分。这是本批交互语义改进，不虚称附件丢失/内容下载失败。

旧12-07附件命名离线交付修复的是File Part→Markdown/ZIP（压缩归档格式）调用方名字投影，当前完整协议和双原名都已存在；11-03 Office响应header处理直接导航，12-08共享ArtifactActions成功回执处理卡片菜单。三者均未提供命名Markdown链接直接交付动作。当前07-panel明确canonical进入preview，其named下载重用此预览是旧路径；本批应明确修订named意图的公共交互合同，而非暗改canonical行为。模型工具/prompt已经给出正确URL，不改模型行为或用host关键词教选择。

## 实施前影响面与方案

只从唯一transport parser读取明确downloadFilename区分下载意图，不根据链接文案、扩展、hash或模型自述猜测。query-free canonical仍用现共享预览；命名链接沿现API（Application Programming Interface，应用程序接口）授权资源缓存→artifactExportBlob→downloadBlob直接交接浏览器。远程权限不能靠裸a导航或把凭据交外部浏览器。

唯一OriginalFileDownload已供FilePart、DiffView等当前原件控件使用，拥有url/name/suppliedAuthority/selection/AbortController及failure归属。新链接直接复用此组件的同一下载实现：可选现有DOM anchor作为触发器，组件只向相邻槽渲染状态/现错误详情；原按钮入口仍同一owner。将原failure与成功回执表达为单一有归属结果，下载正常交接后短暂“下载已开始”，新动作/源/authority/selection/卸载退休旧状态，沿一个2秒timer；现有双语键复用。重复点击去重、原始错误及重试保持。触发器身份/连接性纳入同一Action，挂卸事件不产生全局pending map或第二下载器。

MarkdownBlock已有受管HTML资源槽与Solid Portal。沿这一个处理步骤解析现a[data-api-resource-url]，仅明确named URL转为由OriginalFileDownload拥有的anchor+相邻状态槽；原label及其富文本、title、文件名和消息原文保持。消费该链接的preview属性，避免同一次点击又被main当preview；普通canonical链接仍保持原入口。当前图片/相对文档图片走同一原有槽，保留其原语义和原处理顺序，不重写Markdown文件内容。状态沿原界面语言、可见短文字与role=status/aria-atomic；busy给原anchor，错误复用当前Feedback/原完整diagnostic。保持原生Enter/焦点，生命周期由挂载组件退休。必要的窄范围CSS（Cascading Style Sheets，层叠样式表）只用于相邻短反馈，不加全局toast、第二消息或产品配置。

已查全部OriginalFileDownload消费者及MarkdownBlock生产调用；公共transport/Read/publisher/backend路由/SDK（Software Development Kit，软件开发工具包）/schema/持久化/迁移/原件metadata/消息事实/模型请求和配置都不变。没有调度、队列、唤醒、恢复、并发或终态异常；若出现必须立即按共享机制全部Session/Task/Mission轮次、正常终态/重试重启/串并行多项目横审，不能单例降级。没有无关死代码清理。风险：双click/旧source回写、流式HTML卸挂与焦点、原富文本/图片label、原按钮下载错误/重试回归、同bytes不同名被缓存折叠、状态挤压正文；用原组件owner、原正式parser/缓存和真实原件/双语页面验证，不新增UI自动化。

已查阅[MDN anchor下载合同](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a#download)、[MDN aria-busy](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Attributes/aria-busy)和[W3C状态消息](https://www.w3.org/WAI/WCAG22/Techniques/aria/ARIA22)。仅用于浏览器保存语义与现有ARIA（Accessible Rich Internet Applications，无障碍富互联网应用）状态/不抢焦点的呈现决定，不能替代本机功能/读屏验收。

## 新独立业务与验收

两份项目输入为“甲方 #8 [原件].txt”“乙方 #8 (副本).txt”，全部原bytes相同，UTF-8（Unicode Transformation Format 8-bit，8位Unicode转换格式）/CRLF（Carriage Return and Line Feed，回车换行）文本含0007/0/中文/逗号/引号/#/[]/+/%；保留各文件名。本人新空Work实际Send，要求模型真实Read原件快照，返回四自然链接（查看甲方原件、下载甲方原件、查看乙方原件、下载乙方原件），查看用真实source.url、下载用完整工具downloadUrl，不预制消息/规范资源/模型答案。只读任务不要求生成Artifact，因此真实生产对象是AttachmentStore原件及Read receipts；不能把无交互publisher掩盖成未查真实附件。checker会逐条核对所有实际source metadata/完整原件和实际工具输出，one-time canonical检查用正式AttachmentStore reader及完整MessageStore，不重开前批原数据。

新root/项目/DB（Database，数据库）/成对auth+完整models，各自验证凭据usable/catalog projected/实际精确Sol全部streaming。先读取保护前批原源接2253。基线只复用原Node9075→f8b16c/0的446正式资源32425464B，完整副本和HTTP（Hypertext Transfer Protocol，超文本传输协议）bytes资格检查后开始；不复制旧私有DB/历史，不伪造新build。候选改后新Windows Node正式构建及全资源资格，再以新独立同任务真实模型验收，不能只写记录。

基线本人实际点击命名链接、看预览标题和原内容，再用现底部控件下载两原名，独立检查两实际原生文件和canonical/named正式HTTP全部原bytes。候选本人实际点下载链接直接得到原生文件及当前feedback，普通canonical仍看真实预览、底部原按钮也实际下载；中英文/指针/原生Enter、焦点和同bytes异名都截图人工复核。完整原source metadata、模型自然输出原href、全部消息/工具/权限/输入README/初始化策略/Git保持及Downloads全bytes一并核对。说明直接下载不代表文件系统已保存；实际保存另以独立文件副作用确认。

源码改动UI-only，类型/语言/renderer/正式build、docs和架构检查仅辅助；若出现非UI生产改动，先补正向真实契约与影响分析。不新建/运行任何UI自动化。完毕正常observer原actual0→health200→source原actual0/成对副本退休和原authority保持→一次canonical actual0→whole actual0，之后只读全表/schema/所有文件目录/Git/四trace/消息与所有真实附件/原生下载保护。所有本批spec/artifact与相关索引同步；清晰提交、fresh merge/pending全审/正常push及独立remote后下一批。

当前尚未启动本批真实任务，直接点击基线与新候选截图未知，不提前声称通过。产品未修改；以上完整分析和方案先落盘，获得基线实际证据后再实施。

## 基线实证与最终实施定案

原source71788/PID21148/63126，Work ses_hDqoTttrSr6zi5EGkUhC/prj_h2evI7xB9wGPDqWBmX4H，observer70958。前批2253全只读e1ea2e/0后，原Node446资源32425464B副本daf6ca/0，再成对凭据绑定；资格98632e/0、空Work9a0737/0。新专用可见Chrome窗口241809546/页241809547，01空Work和02自然最终四链接截图本人查看；本人只提交一次真实用户消息，模型自然3 Read（README、两asAttachment原件），没有权限请求、委派或手工合成输出。817c0a/0终态捕获、2b1a21/0真实业务/工具source与完整downloadUrl、canonical和named HTTP全部79B原字节、两个真实名字/同一个canonical URL、全部输入README/策略/Git保持及全server snapshot通过。

03/05本人分别点击“下载甲方原件”“下载乙方原件”，实际打开对应原名预览对话框，原文0007/0/所有标点完整可见。04再点现底部下载、乙方同样底部真实下载；两原生文件实际79B，与seed/实体/canonical原件全文相同。06普通“查看甲方”进入原预览且关闭回原link焦点。证明是下载意图需要额外步骤，非URL/文件名/字节丢失。正文href#只是受管资源桥，不误报为模型错误。

实现进一步收敛：不新抽服务或复制下载controller，只扩现OriginalFileDownload一个可选已挂载HTMLAnchorElement触发器。保留该anchor的作者label/富文本/title，挂载click后直接复用现download()，卸载移除handler；它的身份和isConnected加入现Action匹配。单一原结果持有failed或download-started，沿现错误详情和一个2秒timer；新入口在相邻slot显示短本地化状态，原按钮仍走同一函数/原错误契约。MarkdownBlock现受管资源处理只把明确downloadFilename的a消费preview属性并建立紧邻slot，Portal挂同一个OriginalFileDownload；ordinary canonical/图片/外链沿原路径。没有全局pending map、裸授权导航、第二writer、工作流/模型路由或新i18n文案源。四拟改产品/架构文件当前Git diff空，已保存完整原bytes；以下才开始修改。

## 实施与基线正常退休

按上节定案修改OriginalFileDownload、MarkdownDocumentImages、messages.css和07-panel。唯一可选trigger与原按钮复用download()；原anchor/title/富文本保留，原结果统一failed/started，只有新anchor槽显示短busy/started反馈，原按钮的可见错误/重试语义保持。三个产品路径和架构的原字节已存scratch/product-before，未修改工具/后端/凭据/模型目录或消息。

基线实际原生两下载a9a018/0，分别甲方/乙方79B原名与完整seed/entity/canonical相同。observer70958→6225f0/0、health200、原source71788→ebd78b/0（PID21148），原auth/models全bytes保持/成对副本退休。01317a/0一次canonical以正式MessageStore逐session全消息及AttachmentStore.readVerifiedReference核对实际两个Read receipt/原metadata/原字节；ae4077/0随后一次whole冻结92表126文件319786B/全部目录2Git4trace，7完整消息/7精确Sol200EOF/5逻辑done，0失败/取消/重试。4ae358/0全只读保护接2253→2260；不重开/重冻原源。

类型原21753→07f24d/0、i18n262824/0。Node初次25007→8cf905/0；人工代码复核后只收齐fallback JSX缩进（不改逻辑），为保持最终构建归属另启动原24194、label candidate-node-ui-formatted，尚须join原句柄，不凭文件判完成。renderer7bdd46/0、docs76b23b/0、架构a33d29/0；都是辅助，不代替新GUI。临时Python checker初compile出现\*字符串转义SyntaxWarning，已将regex改raw string后真实业务2b1a21/0通过；一次仓库rg路径误传literal glob报Windows123，下一次直接定位storage/attachment-store.ts并读正式定义，没有将搜索报错当测试通过。

## 新构建与新任务接入

最终Node原24194→cbc30e/0，全部446资源32427651B，复制原35332→63b3ce/0完整bytes相同后才绑定新成对凭据。新source20890/PID35132/57723、新空Work ses_hn5dbm6JerZ3zzbaOO6Q/prj_hMGn6IMaz23oi6q5M9qR，observer99743；HTTP全部资源资格2bcf0f/0，新空Work99ec38/0，原本该URL尚无用户消息。GUI一直保持可见。

长期构建间隔令CUA（Computer Use Automation，计算机交互驱动）kernel idle reset，原547绑定提示Debugger unattached；按官方troubleshooting保留Chrome3绑定、新建同浏览器551访问新实例，不重启或替换原source20890、不重新发已发任务、不让用户重复前台操作。551新空Work01本人复核后唯一真实Send。旧自有547仍是已退休63126旧URL、无未保存输入；完毕按精确URL退休。用户原窗口未重启/关闭/刷新。

候选计划是甲方新直接点击、乙方英文原生Enter、甲方普通canonical预览的现底部再下载：共三原生79B文件（甲2/乙1），均与同一真实seed/entity/canonical原件逐bytes检查。已经在原生动作前捕获Downloads两既有基线文件名，不删除/覆盖；verified checker只对本批新保存结果做明确正向数量和完整bytes核对。当前候选真实模型任务仍运行，尚未得到直接下载验收截图，不宣称已通过。

## 新任务、可见页面与完整交付验证

新实例真实Send一次，自然3 Read完成（README、两个asAttachment原件）、5业务消息+2预检共7；精确Sol全部7 HTTP200/settled/EOF，5逻辑done，0失败/取消/重试。ea77be/0终态捕获，4046eb/0完整业务检查四个自然最终链接逐一等于真实Read工具source.url/downloadUrl；两原名/同canonical字节身份、正式reference与两个命名响应Content-Disposition及全部79B、所有输入README/策略/Git HEAD/index/status保持。两个真实Read receipt和规范附件由正式reader/原完整MessageStore验证，非模型自述。

新03本人实际点下载甲方，停留原回复、当前“下载已开始”在原link右侧，原焦点保留；没有先开预览。普通查看甲方05真实完整原文、0007/0/所有标点与底部原件下载保持。04只是opacity0开窗过渡帧，精确更名保留原bytes；不作预览资格图。英文返回App后第一次Enter的06图仍是语言路由过渡帧（AX当时已是原link pending），07为稳定英文页面且原link保留焦点；08重新在稳定页面原生Enter，实际“Download started”清楚显示在乙方原link旁，焦点仍是该link。保留06原图，不把设置画面包装成下载反馈。09设置恢复中文的稳定对话由本人复核。

7fe1ed/0读取真实Downloads四个新文件：甲方两个自然编号、乙方两个自然编号，分别是直接A、普通预览底部A、两次原生Enter B（一次跨路由补验）；各79B与source/canonical/entity/seed全部完整相同。初始before确实保存两个基线文件名，旧下载均未删改。原计划3保存因稳定截图补验变为4，checker在运行前据实际操作调整为明确2A/2B输出，不以未见回执当保存失败，也没有手工创建Downloads文件或放宽bytes条件。加基线6张、新页面9张共15原JPEG逐张本人看过。

新observer99743→da8958/0、health200、原source20890→699a48/0正常停，原auth/models全bytes保持且成对副本退休。d02f34/0一次canonical后b9e6aa/0一次whole冻结，新7完整消息/92表126文件319787B/全部目录2Git4trace。19631b/0全只读保护两原源schema/全表rows/文件目录/Git/四trace/完整MessageStore/实际Read receipts/全部79B原件与原生保存，合计14完整消息14物理精确流、10逻辑done、两源各92表126文件共639573B，接2253→2267。不得重开或重冻。

本批三个UI产品文件与当前架构，无新接口路由/schema/迁移/配置/模型工具/prompt或额外消息；没有新UI测试。原failure详情/重试保留原组件，未主动制造失败附件；富图像label、其它宿主、移动端、读屏输出未实测，不能夸称全部覆盖。下面完成文档/公开artifact索引、最终辅助检查和范围提交同步；提交、推送与独立实际远端身份在真实发生后留scratch回执，不提前伪造。

最终docs61077a/0、架构5897ea/0。预定11文件范围为三个UI产品文件、当前架构、本规格、三个公共证据文件及三个索引的本批精确追加。五原脏索引已逐bytes验证是初始原内容加本批追加，交付快照保留完整工作bytes；只以HEAD+本批行构造索引staging，不混入171用户删除。正式提交/上游普通同步/pending全审/正常push与独立实际remote的真实回执留本批scratch。

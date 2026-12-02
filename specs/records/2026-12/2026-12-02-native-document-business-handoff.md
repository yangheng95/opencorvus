# 正式Word业务简报的原生表格与分页调查

## Recall

用户要求本人持续迭代OpenCorvus当前版本直到明确停止；禁止Codex子agent/委托、新branch/worktree和UI自动化。本人分批并行调查代码/功能与真实UI（User Interface，用户界面）/UX（User Experience，用户体验），先根因/影响/specs再实施，聚焦正向后台检查、真实桌面交互/截图人工复核，精确openai/gpt-6.1-sol全部流式，现有Provider凭据和完整模型目录成对授权，请求不限。正常commit/fresh fetch普通upstream merge/完整pending审查/normal push实际原进程0和独立远端/用户/历史原件核对后下一批。不得把只写验收记录当产品迭代完成。

起点main/origin/main 06cb1d1c38577b785efe942c4f8872596339c281，0.1.58/schema15/Bun1.4.3/Node25.7/固定OfficeCLI1.0.158。上批修复Work独立审阅加载唯一work-artifacts Skill所需工具与parent-only交付权限的冲突，唯一registry派生最低集合、生成payload/checker/正向投影测试同步；4用例18断言/typecheck/三profile目录资格/原child权限真实loader重放均0。两轮真实Work审阅51+52次尝试、100 HTTP200/EOF、3原失败保留，95逻辑活动全done并有真实重试成功事实；两份报告14738B/13601B和原生下载/三页实际预览、两个child技能及四参考加载、inspect/validate均核对。原strict私有服务把物理失败重试错当逻辑失败，原退出1完整保持；修正后的持久活动/reader/retry/业务checker在原真实冻结事实重跑0，无需第三轮无目标模型重复。16文件/50ZIP成员1844179B/ZIP1305204B+两直接截图；commit38199d/0，fresh fetch7ee2cd/0，普通merge72ce71/0，prepush66227→418b8a/0；normal push45378→63014b/0，全部钩子/密钥扫描0，新treeish模块图1211modules/6254edges/4独立导入0；独立74023→0798fe/0，remote/upstream/HEAD一致0/0/index空。用户178状态/五份索引原bytes及全部历史链保持。新批已再次保存相同178状态、HEAD和五索引bytes；不追加已冻结旧会话/原件。

本批已读：当前04 Office Document（DOCX，Office开放XML文档）公开合同、office-document.md实际Skill参考、office-document.ts严格输入和现有office-document-plan后台测试入口；profile包含有序文字/原生单级列表/可编辑表格、原生显式分页、重复表头/行完整性，作者A4，PDF（Portable Document Format，便携式文档格式）及PNG（Portable Network Graphics，便携式网络图形）为派生审阅预览，不能声称Microsoft Word像素一致。源码默认Office资源入口已在512710修复并实际冷prepare/版本验证。新业务先进入该默认生产路径，不注入Office替身依赖。

## 调查目标与实施前分析边界

当前尚未发现本批产品缺陷，不预先指定补丁。正式业务输入复用前批虚构12订单/4退款/6商品的三CSV（Comma-Separated Values，逗号分隔值）原件，预期金额来自模型调用前独立Decimal/ROUND_HALF_UP计算：销售19962.50、退款2454.99、净额17507.51，四区域7026.30/1250.50/5775.80、7101.72/1052.68/6049.04、1214.48/151.81/1062.67、4620.00/0.00/4620.00。由产品Work生成正式中文三页经营简报DOCX：第一页概览及原生指标表，第二页四区域原生表，第三页异常订单原生表及口径说明，页面顺序明确，无额外封面。真实检查/校验/新鲜各页/正式交付与源文件保存；本人桌面逐页预览、点击原生DOCX/PDF下载、解析源包原生表格/分页属性并逐项核对金额和输入原件bytes。

交互与原生源结构/语义正确性分别验收，不能拿metadata页数、DOM文字、build或模型自述冒充视觉证据。现有测试若触及UI自动化则删除且不运行。没有产品修改前不新增镜像测试；如发现缺陷，先补充可观察现象、触发/数据流根因、旧路径/定义/全部调用点和交付风险，再实施最小根因修复与聚焦正向后台合同测试。出现调度/队列/恢复/并发/终态异常立即按共享机制横向审计。

## 私有运行器修正与真实验收计划

启动新业务前修复上一轮已证实的私有strict drain错误门槛：保留所有物理失败、HTTP状态和source-reader终态，读真实provider_activity_request/outcome的一一done终态，且全部成功response必须HTTP200/EOF；fetch_failed/http_error若已由产品活动成功恢复则记录并继续，不伪称每次物理请求成功。body_absent/binding_failed/不完整reader或逻辑活动未收敛仍为明确失败。使用实际持久化事实和最终业务checker，禁止合成消息、隐藏输入、SDK非流式调用或修改产品重试策略。新脚本从上一轮原始私有driver复制，旧driver和失败原件不修改，修正代码进入本批可审查证据。

隔离运行仍将授权auth与完整models成对复制，分别检查Provider权限、精确模型投影及实际请求；不输出凭据内容。本人从真实开发/ui设置目标，长运行定时观察完整原SSE（Server-Sent Events，服务器发送事件）和业务输出，不持续tail。完成后先观察器stop/join0再服务stop/join实际码、reader结束、成对副本退休/源bytes核对，冻结完整消息/全部表/原始资源。当前尚未启动本批真实请求、未改产品。

后续先完成真实调查和有证据的产品改进，再root/month/artifact索引与当前docs:check、范围清晰提交/上游普通合并/正常推送/独立复核，继续下一批。现阶段不宣称Word交付通过或本批修复完成。

## 真实运行起点

私有新driver已按实施前方案修正：只读取真实Provider activity请求与done终态；完整HTTP200/EOF与原失败分别保留，source-reader异常仍拒绝。旧两轮driver不改。business-runtime原exec14498/5719de，child40524，开发页面60236/ui，预检2真实请求、凭据usable/完整目录projected/精确gpt-6.1-sol。observer原exec20960/316457。隔离root为opencorvus-test-run-71gfxk/runner-40524-jfv6OH/native-document；本人原生Chrome992在project设置明确三页Word目标，主Work ses_hNnVNRXxMc5g5hnVhwkj，business-native-start.jpg已本人查看，页面确认执行中，例行tab已关闭。

当前模型在读取真实三CSV并自然安排产品内数据独立核对（child ses_-zUNMtO10zzIF3WteQAs），这不是Codex委托，本人仍负责完整调查、代码与桌面验收。尚未取得DOCX作者/分页/预览结果，不能宣称Word正确；目前仅有新record/两索引自有行，无产品/测试改动。initial-docs6293db/0。

## 分页差异核对与UI根因定稿（实施前）

实际首候选8884B/3张原生表格（4/6/7行）、两处原生pageBreakBefore、全部总额/区域/异常订单金额和重复表头/cantSplit均正确。真实首validate prt_g0Vcd7Nrs00OTYt0gYKY、deliver prt_g0Vcd8D8q007yaB6cAQV的PDF原件分别独立复制，PyMuPDF逐页解析证明二者实际均3页，三张PNG逐字节相同，第三页完整文字1085字符。原始PNG与独立PyMuPDF重绘第三页均已本人查看，六异常订单和全部说明完整。因此模型在交付后自述“某文本解析第4页”没有工具事实支持，Provider内部文件文本提取细节未知；不能据此改Office作者/导出/解析。原模型后来重复两次作者行为与全部旧版本保持，不把模型自述当成软件分页根因。

另一个真实UI问题有独立证据：原生页码翻至第三页时，business-native-first-page3.jpg把已经绘完的表格边框和前四行文字显示为当前页，后两行及说明尚未绘制，且没有任何加载提示。business-native-preview-attempt.jpg保留首张正式文件卡片和模型差异声明。该截图是中间绘制帧，不能当作原件缺失；问题正是阅读界面把中间绘制进度直接当作可阅读页面公开，容易造成数据丢失误判。

代码根因：唯一PdfPreview.tsx在currentPage（getPage资源）就绪后立即把当前canvas/text-layer显示，pdfPage.render()仍会逐段写入canvas；现有Promise.all(renderTask.promise,textLayer.render,annotations)完成后才设置paintedText/paintedSize和导航就绪，但这个真实完成事实没有驱动可见性/加载状态。getPage完成不同于绘制完成，旧路径仅末尾设置永不重置且无消费者的dataset.ready；未覆盖消费者展示阶段。PDF.js官方[RenderTask合同](https://mozilla.github.io/pdf.js/api/draft/module-pdfjsLib-RenderTask.html)明确promise代表绘制任务完成（同时已核对当前代码实际API），不引入额外延时或截图摘要。

全仓入口审计：FilePart附件、FileEditorPane项目PDF、ZipPreview成员、FilePreviewArtifact正式交付均复用该组件；render生命周期同时覆盖初次加载、翻页、缩放、旋转、内部链接和区域尺寸变化。现有ownsRender/disposed取消所有权与错误Feedback已经完整，问题不涉及Task/Mission/Session调度、队列或终态；无持久数据/公共API/模型权限变更。触及路径的check:pdf-text实际为Node PDF codec/四worker分布合同，不打开应用UI，保留且不拿它替代本次视觉验收；未发现相关UI自动化用例，不新增或运行。两个PDF纯数学工具测试不作为视觉门槛。

实施限定：复用paintedText这一唯一实际绘制完成事实，不另建ready布尔影子状态；未完成时保留页尺寸但隐藏未完成canvas/text/annotation内容，在既有页码控件显示当前语言common.loading，阅读区域aria-busy表达真实忙碌。成功完成后整页自然可见，旧任务不能揭示新页面；不改变导航/缩放位置恢复/文件字节/页数。删除无消费者且会陈旧的dataset.ready，影响已全仓排除。单一CSS pending样式只改展示阶段，当前07公开合同同步。风险是快速翻页/旋转/缩放取消导致加载状态未收敛，须真实桌面往返操作并等待完整页后人工截图、英文/中文提示复核，不能仅类型/构建代替。

真实业务主Work已自然完成，输出DOCX8634B，累计61次尝试（最终请求/终态仍待停机审计）；源码作者经历三个候选，原始首份保留。先冻结全部原会话、候选及动态资源，再通过真实后端的隔离只读历史副本页面使用候选UI进行同一真实PDF交互，0新增模型请求/0权限复制，不把原实时业务当可重新追加的夹具。修复为纯UI，无非UI产品接口改动或新后台镜像测试；仍完成Overlay类型/build/i18n必要检查，真实截图最终决定视觉验收。

## 冻结与候选副本资源故障（修正前分析）

实际业务61次精确Sol流/HTTP200/EOF，60逻辑活动done，无物理失败，服务14498→e61167/0、observer20960→1aa892/0。四会话64完整消息、92表85文件1640057B已冻结一次，原始三候选/首validate与deliver原PDF/PNG保持。两个原生定稿下载8634B DOCX与109240B PDF均逐字节对应实际最终源；PDF菜单第一次快速点击未生成文件，不算成功，重新按当前菜单操作后两文件均实际落入Downloads。三页最终原生预览和物理源另核对。

候选viewer83868→35adee/0，0模型请求，复制DB能读消息但PDF资源404；candidate-native-initial.jpg和精确404诊断保留，不能算候选视觉通过。源码storageDir明确AttachmentStore namespace来自实际Database.Path身份，换DB文件路径后当前规范Blob namespace也变化；现有仅复制DB的私有history-view缺少全量附件投影。原文件仍完整存在，非产品PDF绘制或权限错误。

修正私有viewer：保持原消息/DB行不改、不复制凭据/模型目录，以生产AttachmentStore.resolveAbsolute计算新DB所拥有的目标Blob目录；只复制原规范附件目录全部精确字节（含元数据配对）到该新namespace，并验证目标与原目录不同、同属任务owned project attachment根、此前不存在。该临时副本单独记录owner/源与目标和每文件bytes；只读原namespace，验收后停止viewer并清理经绝对路径验证的owned新namespace，原85文件/消息/92表/Git/Downloads保护链必须再过。无产品fallback、数据双读写或DB行重写。随后新candidate2进程重跑原PDF桌面验收，首失败viewer不覆盖。

## 实施与真实桌面复核结果

唯一PdfPreview已用既有paintedText完成事实驱动可读性：未完成时页容器保留尺寸但隐藏，页码旁显示当前语言common.loading，阅读区aria-busy；当前canvas、text和annotation全部完成才显示。移除无消费者的陈旧dataset.ready。当前07公开合同同步，没有增加UI自动化或源字符串断言。Overlay typecheck原54492→a38d68/0，i18n b8521f/0，Node Vite build原53988→fbf7e4/0；真实桌面使用该candidate-ui构建，不以这些检查替代截图。

candidate2已补齐生产AttachmentStore新namespace的46个精确资源副本，原生Chrome241807020实际打开同一真实定稿PDF。本人已查看candidate-fit-first-frame、page2-first-frame、page3-first-frame、rotate-first-frame、zoom-first-frame：均显示“加载中…”，未把半绘制表格当成完成页面；相应complete截图显示整页自然可读。三页依次查看、页码直接3→1、连续三次旋转恢复、整页42%及放大67%均收敛；英文实操截图candidate-english-loading实际显示Loading…，完成后消失，语言随后恢复简体中文。所有截图原bytes保留，不是截图基线或自动断言。

candidate2原exec返回在上下文切换时丢失session标识，未伪称原wrapper已join。停止前另持有同一实际PID6368的Windows原生进程Handle，collector原61495→a43a64/0捕获实际ExitCode0；viewer自身记录exited/0及0模型请求，完整receipt/log保留。停止后在绝对路径验证同属明确attachment根且不等于原namespace后，先逐字节核对46副本再只清理本批新namespace。保护checker61437→ba67e8/0证明原92表全部行、85文件1640057B、四会话64完整消息、所有原始trace、项目Git/Downloads及全部先前历史链保持。原始业务/observer join仍分别14498→e61167/0、20960→1aa892/0。

## 原生业务检查与明确未完成项

独立check-business.py在实际最终源和下载重跑0（a7073d）：8634B DOCX与109240B PDF及project outputs逐字节一致，三张原生表4/6/7行、两显式分页、各表重复表头/行完整属性，全部总额/四区域/六异常行与调用前独立Decimal预期一致；12订单/4退款身份完整；PDF物理三页，逐页739/639/645文本字符；61精确Sol全部stream/HTTP200/source-reader EOF，60持久活动全部done。该检查只证明源结构、数值、文件和Provider契约，不是UI/视觉测试。

真实截图同时揭示尚未满足的文档视觉要求：表格后的多行说明行距过密并局部重叠，candidate-rotate-complete和candidate-english-complete保留可读证据。原生下载的PDF同样存在这一内容排版问题，当前PDF加载反馈修复不改变它；根因尚未知，不能按“模型文本解析四页”解释或宣称正式简报视觉全部通过。本批交付范围仅PDF绘制状态，随后独立下一批追查DOCX源段落/Office转换/浏览器分页的数据流。原始作者三候选和失败线索保持，不为追求通过修改原件。

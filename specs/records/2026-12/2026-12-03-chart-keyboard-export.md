# 图表键盘导出真实文件验收

## Recall

用户持续迭代直至明确停止；本人工作，不用子agent/委派、新聊天、分支或工作树。精确openai/gpt-6.1-sol全部流式、现有auth和完整models成对授权、请求不设限。先完整根因/影响并落spec，再有证据修复；UI只能真实桌面交互/截图本人复核，禁UI自动化；非UI改动聚焦正向测试。范围提交、fresh fetch普通merge、全部pending归属审查、正常hook push原exec0和独立远端/上游/HEAD/原件/工作区核对，随后下一批，不能只写记录。

起点main/origin/main 75289f05f89d78ccd0b9829a7a4503fc2539772e。上一批Dashboard去固定128扣宽、按实际CSS padding测量，真实行内/展开三柱、筛选26与5/0、100→110→100%中英重绘和原生SVG/PNG本人复核；11文件29ZIP成员1388552B/ZIP938188B+前后JPG，push12059→5e9885/0、独立42309→6c645f/0，远端/上游/HEAD0/0/index空，用户178状态及五索引原bytes保持。安全原件链dashboard-native-width/verify-originals.py，两个viewer70623/79313均原exec0/0模型；SVG14为11022B、PNG6为16640B已实际下载/人工看原PNG和MuPDF原SVG渲染，20既有导出保持。新批开始前进一步保护22份现有visualization文件，不改写用户旧文件。

真实源业务仍为dashboard-empty-category的8Sol物理HTTP200EOF/7逻辑done、主ses_hby8h7CGYtpcX8LeXkhS、Dashboard art_g0Vcez49800w1c9q2sli/Table art_g0Vcez7oa00vXzIS3Qem、12行/167incoming/126resolved、空队列4行/26/6，92表28文件210201B/两sessions9完整消息/项目Git/四trace及四原生CSV/JSON冻结。原runtime49759、observer74268正常按序退出，权限副本退役源bytes保持；不能重开、追加或重写这些生产事实。新批只读DB副本、最新已成功构建UI、无auth/catalog、0模型；不是用新模型回答掩盖原生交互问题。

## 检查一：真实键盘与下载身份

上一批原生菜单视觉有正确中英SVG/PNG标题，但AX初始diff两个link只显示URL，尚未核对稳定完整AX或实际可访问名称，不直接把工具表示当根因。本批原生摘要Enter展开、Tab聚焦第一项、Enter激活；真正落盘的SVG应由XML解析为SVG、PNG应由图片解码器识别，可人工看导出图；不能用菜单打开或生成器HTTP请求代替浏览器下载。完整保留失败文件与截图/输出，不把期望生成的另文件顶替它。

代码线索：唯一生产vegaEmbed调用在inline-vega-view，Chart/Dashboard共用；Embed7.1.0默认exportLink为a、href='#'、target='_blank'、download=原filename，只有mousedown异步调用View.toImageURL后改href，没有click/键盘准备路径。此线索可能让键盘默认下载当前页面或打开错误目标，尚待真实文件证据，不开始产品修改。即使鼠标也可能先click后异步准备，不能只加keydown维持两个并行激活实现。当前受管patches/vega-embed@7.1.0.patch只给summary同一i18n名称，src/embed.ts和build/embed.js双投影；包exports.default唯一build/embed.js，unpkg/jsdelivr min不是本应用入口。

已读现行patch、源码/编译产物、package exports、inline owner/policy、本地vega-embed.css、file-download.ts、11月27/28图导出/本地化历史及07当前合同。全仓检索仅共享owner调用Embed，localized-vega-view只用其vega导出，其他入口不复制导出。已有downloadBlob为异步完成后临时原生anchor下载primitive；应优先原生库所有者/成熟浏览器行为，不另建host图像数据或导出菜单。

权威依据：[MDN click事件](https://developer.mozilla.org/en-US/docs/Web/API/Element/click_event)覆盖鼠标、触摸及有默认键行为元素的键盘等价激活；[Vega Embed7.1.0原源码](https://github.com/vega/vega-embed/blob/v7.1.0/src/embed.ts)与安装内容一致。当前需先补可观察现象、实际触发/数据流、旧路径未根治原因、定义/调用/契约/数据/测试/文档/交付/风险，再落最终实施方案。不得只靠按工具名称/最后状态判断，也不增加LLM路由gate或合成消息。

## 检查二：候选与交付边界

确认问题后通过受管patch替换唯一激活所有者，原生View负责图生成、格式/filename/scaleFactor/当前filter/locale/主题保持，不用宿主重画或延时补偿。UI只真页面鼠标/键盘/截图本人复核及实际文件解码，不新增、修改或运行DOM/组件/源码文案/快照/Playwright/像素测试。新声明/依赖/配置/协议/数据库/版本均不预设。所有原始文件、下载、完整消息和旧DB逐字节/行保护；类型/Node构建/i18n/文档仅辅助。若调度/队列/恢复/终态异常，立即横审全部生产入口、执行轮次、终态/重试/恢复/串并行/多项目，不降级；目前无此证据。

每个只读viewer保持原exec身份并正常退出，白名单证据排除凭据、模型目录、DB、完整私有请求/消息；保留用户原改动、范围提交/同步/正常push与独立确认后继续。未实测的实例明确标记，不能宣称全功能或全系统通过。

## 已确认根因、影响与实施方案

基线viewer PID2316/64982，原生summary Enter→Tab实际焦点首SVG→Enter，无鼠标接触导出项。真实Downloads/visualization (15).svg为11931B，以`<!doctype html>`开头，XML解码syntax error，完整失败原件已另存。焦点截图显示“保存为 SVG”，稳定完整AX仍仅URL；这里只判定按钮语义应由本地化可见内容产生，不把AX序列化当额外独立根因。原始业务数据无变。viewer原启动exec句柄因工具输出压缩不可恢复，明确保留未知；停止前取得Windows Process.Handle并WaitForExit，实际exit0，43a0ff。不能冒充原exec join。

直接触发：原生anchor默认href为当前页面#，Enter产生click而无mousedown；控制流在准备之前执行默认下载，文件名虽为svg而内容是HTML。鼠标同样将异步toImageURL与默认click拆开，存在生成竞态；本批只已实证键盘错误。旧summary标签patch只改善菜单入口，不触及导出激活。历史鼠标成功不能证明键盘路径。Chart和每个Dashboard View均经唯一inline-vega-view→Embed；不存在后端或LLM参与、任务/队列/恢复/并发调度异常。数据库/公共payload/持久格式/模型/凭据/网络配置/发布版本无变更，不需要迁移。

实施选择：原生导出是“异步生成并保存”动作，依[W3C按钮合同](https://www.w3.org/WAI/ARIA/apg/patterns/button/)使用type=button、textContent沿用同一i18n；单一click handler由原生浏览器支持鼠标/Enter/Space。等待当前View.toImageURL成功后仅创建临时下载anchor，使用既有filename/ext/scaleFactor并click/remove；不保留可导航#、mousedown、额外keydown、缓存URL或host平行导出。实际Vega View SVG生成createObjectURL，PNG生成data URL；对生成URL使用现有downloadBlob同类浏览器释放时机，1s revoke只为浏览器下载资源生命周期，不作为交互补偿。保持焦点在原生按钮。源src/embed.ts与应用exports.default指向build/embed.js同步受管patch，保留原summary标签；未使用的unpkg min bundle不声称验收。CSS只扩展现有动作选择器到按钮并重置原生border/background/text-align/cursor，保持原密度/菜单。07公开合同说明同一所有者，依赖版本/注册入口不新增。

风险及验收：真实候选键盘SVG Enter和PNG Space均落盘，用实际XML/PNG解码及本人看图；复用原8流式Sol业务、当前筛选/locale生成，不向冻结对话追加消息。复核指针下载、中英菜单/焦点、空类别26与恢复全量94/47/26，当前图表而非旧URL。无UI自动化测试；类型、Node构建、i18n、文档辅助，原生文件才是功能验收。仅当发现独立图表调用差异再扩展；共用实现不能冒称所有业务都已单独验收。所有22原下载、失败15SVG、历批完整原件保护。

## 候选真实页面与原生文件结果

Bun prepare8fa318/0→src/build同步修改→commit a1a9ec/0；移除本次生成的空.bun-tag补丁hunk，保留既有summary标签，依赖注册与锁文件无改动。frozen install72b4f9/0、已安装compiled语法和diff bb3bcd/0。overlay类型原11131→f97f1b/0；Node构建原32416→02c3c4/0（完整日志保留，Rollup已有注解提示），i18n aac18e/0（3527键），docs原16105→cdebc9/0（354ops/26groups）。不将这些辅助检查替代页面验收。

候选原exec38730/PID24604/60794、Chrome自建241807302（已关闭），复用冻结原业务。原生summary Enter→Tab→SVG Enter，焦点保留首按钮；再Tab→PNG Space。首截图为动画opacity0初帧，另存settled截图后本人复核正确中文保存文字/密度/焦点。原生队列End/Enter选空文本后4/12、incoming26、daily3/2/1/0；再次SVG Enter及鼠标PNG。清除12/12、英文重绘Save as SVG/PNG后SVG Enter，再恢复中文。菜单原生button可见内容正确，但当前CUA完整AX序列化仍仅显示button，未取得额外屏幕阅读器名字证据，不声称该项通过或臆测新根因。

原生实际落盘且完整另存：SVG16为11022B、PNG7为16640B（全量）；SVG17为9159B、PNG8为15314B（空队列）；SVG18为11053B（英文重绘后恢复全量）。全部472×260。真实XML根为SVG且原生mark分别94/47/26→26→94/47/26；真实PNG解码format PNG，非以扩展名判断。a28a69/0留五原件/格式/mark证据；原PNG两张和MuPDF对三个原SVG渲染均本人看图，清晰完整。独立MuPDF字体/网格差异不构成像素相等断言。先前11931B的HTML伪SVG15完整保留，不能替换掉失败证据。候选stop c02cc1后原38730→baa970/0、0模型，已保留正常原exec收敛。

边界：Windows桌面原Dashboard两个单元View，本批直接导出首类别View；共享Chart owner已查代码，未另做Chart、暗色、移动或其他系统原生下载实例。无任何UI自动化测试，也未追加模型请求或原业务消息。私有依赖调查曾因package exports禁止package.json、及一次猜错文件名读取失败，后以真实resolve入口和rg发现render-to-image-url.js修正；不把工具失败当产品问题或已通过验收。

## 原件保护与交付

原件核对原94396→45e70a/0：22既有下载逐bytes保持、HTML失败15原件保持、五新原生文件保持；安全链dashboard-native-width→dashboard-empty-category→CSV代码任务及全部前序冻结DB各表各行、完整生产消息、资源、项目Git、原生下载和trace保持。0新Provider请求。验证不是可变源码哈希门。证据白名单排除凭据/模型目录/DB/完整私有请求与消息，五索引只暂存本批新增行并保留用户原bytes。

本批提交限定受管Embed patch、本地动作CSS、07合同、此spec/三索引与五证据文件。正常提交后fresh fetch/普通merge；复核全部upstream..HEAD归属、必要检查和原件，再正常hook push；必须取得原push实际0并独立核对HEAD/upstream/remote0/0/index空/用户178状态后才进入下一批，不在规格预填未发生结果。

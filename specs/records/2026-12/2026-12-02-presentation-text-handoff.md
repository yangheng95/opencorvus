# 文字演示导出与宽表键盘阅读

## Recall

用户要求本人持续迭代直到明确停止，不用子agent/委派/额外branch/worktree；精确openai/gpt-6.1-sol全部流式，现有凭据与完整模型目录成对授权不限请求。先完整根因/影响、Recall与方案落spec再实施，真实native桌面交互/截图本人复核，聚焦正向非UI检查且禁止UI自动化。只提交当前范围、fresh fetch普通merge、全部待推送归属、normal hook push原exec join0、独立远端/原件/用户字节核对后下一批。

起点main/origin/main 4e43e901bcdc9efb33dae125638590841815637b，用户178状态/五索引原bytes保持。上批14文件normal push89706→d3b4b2/0，独立2739→f952fc/0确认remote/upstream/HEAD一致0/0/index空；61ZIP成员4096478B/ZIP2955839B+两同源截图。display用Reveal原生grid!important、删除重复CSS；共享image与main委托入口尊重已取消click，最终图/文字概览可显示全部页、点击直接选第三页，正常图预览及文件源链接正向通过，旧Jump取消仍expanded。

最新只读原件保护入口是上批verify-originals.py，禁止跑旧verify-delivery束缚当前HEAD。新真实文字业务已自然complete：main ses_hw31FoavYPCzgeGq3yxq/project prj_hCBFGUK6cMhmMBx0eKhx，10精确Sol全流HTTP200/EOF、9逻辑done，92表/36文件262827B/2会话11完整消息及四trace冻结一次。四文字页原生publisher/persisted完整payload对应art_g0VceGWc500KhwFx1sCC；来源Word10149B、六表、四区域5行/六异常ID金额对照通过，19962.50/2454.99/17507.51及44/5/39正确。全部观察器/服务按顺序join0/paired authority退休；旧19Sol四图页及历史链保持。上批一个私有semantic viewer未声明name实际1保留，独立semantic-final实际0重跑原页面；不得改写或重新模型业务掩盖。

本批先只读相同已冻结文字交付，不追加旧消息、不复制凭据。0模型新owned namespace/真实recovered server /ui viewer，退休核对源/目标根与4规范资源全部字节。现无确认的本批产品缺陷，不预选补丁。上传扩展file URL权限仍未验证；只操自己创建Chrome验收页，不动用户窗口/进程。

已读07-panel原生Markdown表格intrinsic width/focusable table、presentation/notes/exports合同；PresentationArtifact实例与CSS、artifact-export.ts presentation Markdown路径、TextPart/StreamingMarkdownPart、MarkdownDocumentImages.MarkdownBlock、utils/markdown.ts table renderer、markdown.css table overflow/focus规则、实际Reveal6.0.1 Keyboard焦点判断。全仓搜索确认原生table tabindex0/本地overflow-x:auto，当前Reveal只排除contenteditable/input/textarea/speaker-notes，不排除焦点中的table。初次read猜错MarkdownBlock/services/markdown路径未命中后按真实definition定位；未运行UI自动化或源码文案检查。

## 检查一：真实文字导出完整性

artifact-export读取真实payload.slides依次拼标题、原markdown和原notes，四页以---分隔。下一步真实点击下载Markdown，读取实际Downloads文件，独立核对四页原始正文/完整notes、顺序与金额/表格内容；仅静态分支不算通过。现未确认导出缺陷，不改出口。

## 检查二：宽表键盘阅读

上批已实际wheel纵向读到底部、横向读数量列。新的可验证线索：表格tabindex0可获焦点，但arrow事件向document冒泡，Reveal忽略的activeElement类型只覆盖编辑输入和notes；可能把table Right用于翻页并preventDefault，导致键盘用户无法原生横向读取。先真实基线展开第2页→Tab聚焦本表→Right，稳定截图和实际页码/列偏移确认；然后阶段焦点、notes与表格对照，区分AX焦点/视觉过渡/真正行为。若成立，再审计共享keyboard/scroll primitive、全部生产入口与旧契约，落完整影响与定案后改代码。禁止以硬编码模型流程/第二键盘状态或UI自动化绕过，保留native default scroll与舞台当前键位owner。未知项明确保留。

## 已完成的根因与影响分析 / 实施前定案

真实Chrome241807213/63600：下载菜单产出6418B原生Markdown；实际Downloads文件四页标题、完整原正文和notes逐项按顺序对应上批真实publisher输入（12项），三处分隔正确。download-result.json保留实际文件身份；本批不改导出。

键盘缺陷已真实复现：展开→Tab舞台→Right到第2页，下一Tab进入第1页opacity0表格；再次定位可见第2页表格有蓝色focus outline，Right稳定变为第3页，而非横向阅读。三截图本人查看。直接触发是当前原生table keydown冒泡到Reveal document Keyboard。数据流：唯一Marked table renderer提供tabindex0→StaticTextPart/MarkdownBlock渲染→原生overflow-x:auto→Reveal keyboardCondition=focused只检查deck焦点，Keyboard仅排除input/textarea/contenteditable/notes，所以拦截table箭头并preventDefault。旧通用表格正向验收在普通消息里通过，未覆盖嵌入式deck键盘owner。

隐藏焦点根因是上一批让Reveal以grid!important绘制已预加载hidden页以修正overview，原生opacity/aria-hidden和pointer隐藏并不移除其后代Tab序列。当前slide仍由Reveal唯一持有；没有host页码或第二状态。对所有页、两个图/文字渲染分支的全部focusable后代均有影响，不局限经营数据。已审计唯一Reveal构造点/全部keyboardCondition调用、Focus受管patch、native updateSlides/SlideContent/Overview生命周期、MarkdownBlock和共享Marked/native table CSS、既有07/2026-10-08原生表格决定。未发现调度/队列/occurrence/重试终态异常；本批为纯UI键盘所有权，不触及这些共享机制。接口/路由/配置/DB/持久消息/Provider/导出契约均排除；无需migration或模型再生成。未检索/运行UI自动化测试。

方案：只在PresentationArtifact现有Reveal配置使用其公开keyboardCondition callback，同一native isFocused判断后，对焦点在原生focusable table中的浏览滚动键（四箭头/Home/End/PageUp/PageDown/Space）让浏览器执行默认滚动；不preventDefault、不模拟scroll、不截获Tab、G/Help/字母翻页。舞台仍由Reveal处理，输入/notes原生guard继续有效。给当前实例的slidechanged/overviewshown/overviewhidden事件和初始化接入一个从native getCurrentSlide/isOverview派生的inert投影：阅读模式仅当前页可交互，overview全部可交互用于点选；若仍聚焦于将隐藏页，先把焦点交回同一舞台。无需新增状态、宿主键盘路由、改全局Markdown或依赖patch。WHATWG inert原生阻止子树focus，Reveal公开keyboardCondition为既有扩展点；权威资料 https://html.spec.whatwg.org/multipage/interaction.html#inert-subtrees 和 https://revealjs.com/keyboard/ 与实际6.0.1源码一并核对。现有显示/原消息/作者格式/原生图预览保持。

风险及验收：native table Right/Left实际露出最后数量列并仍第2页；Tab直接进当前表；Tab离表至舞台/翻页控件、舞台Right下一页，G4 Escape回原页、overview全部四页可点、图页正常preview、notes滚动、展开关闭正向交互；types/Node构建/i18n/docs仅辅助不替代截图。本机Windows Chrome桌面实际验收，其他平台/屏幕阅读器语音不宣称。原baseline启动tool输出在上下文压缩时丢失sessionID，只读ready receipt/PID2944确认服务，不伪造原exec join；退休将显式记录服务自身退出及进程消失，候选使用可追踪原exec，不能把本地工具凭据缺失说成产品问题。原真实10Sol业务不重跑/不追加。

## 实施与真实桌面复核

仅改PresentationArtifact和07合同：既有native keyboardCondition callback保留native isFocused，表格滚动键交默认浏览器；单一native slide/overview事件投影inert，退休页上的焦点回舞台，生命周期off。无依赖、锁、DB、API、schema或版本改动；无需非UI测试，未新增/运行UI自动化。

UI types11386→dc9ae7/0，Node Vite58520→62a52d/0（55.17s），i18n ad3316/0（2语言3526键），docs1f40b8/0（354操作26组）。Node输出存在既有annotation/module-directive/chunk-size提示，构建成功。candidate-ui冻结这一实际产物。

真实文字候选58083/Chrome241807217：展开Tab舞台Right第2页，首个Tab已是当前区域表；连续原生Right依次露出已支付/退款/最后净数量13/9/14/3/39，仍2/4。Left后ShiftTab回舞台Right正常3/4；G4预览Escape恢复3/4保持expanded，O概览四文字页可见，鼠标直接选第1页。Notes本地Down仍第1页且原备注完整（本页备注能放下一屏，不宣称实际纵向位移）。N从第2页焦点表格正常3/4且焦点交回舞台。再次原生下载(1).md仍6418B，与基线文件/四页原正文+完整备注全bytes一致；headerclose成功。截图本人逐张人工复核，第一张Right后待settle与最终数量列单独保存。

图片候选65163/Chrome241807221：同一最终UI读取旧真实19Sol/PPTX原件，overview正常绘图，第一页index下可见前三缩略图，第四在视口外，未谎称此图四张同时可见。点第二页直接2/4 expanded；首Tab直接当前图片trigger，Enter正常原图1280x720预览，关闭返回当前trigger。原生preview转移外层popover焦点会回内联，符合当前流程；本批未改该行为。已关闭全部本人新建页。

三只读服务0模型，baseline PID2944用预先打开的Windows Handle/WaitForExit取得真实进程exit0；原tool sessionID在先前截断后未知，明确不是原exec join。candidate82488→87bd50/0，image8441→2a4f42/0。三namespace4/4/18文件分别与原规范资源全部bytes一致并仅删除本人namespace；canonical source未动。新文字10Sol与旧19Sol原业务/消息/表/来源继续冻结核对，不追加任务或重跑模型。剩余限制：其它桌面平台/屏幕阅读语音、Home/End/Page/Space每键未独立native验收，overview内table焦点箭头未单独验收；已有file-URL上传权限仍未验证。

[本人复核证据](../../artifacts/2026-12-02-presentation-text-handoff/README.md)包含基线/候选原截图、真实Markdown下载和来源内容正向比对、实际工具结果和服务退休区别。

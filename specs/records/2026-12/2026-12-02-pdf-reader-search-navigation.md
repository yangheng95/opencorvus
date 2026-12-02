# PDF查找、键盘导航与阅读位置调查

## Recall

用户要求本人持续迭代OpenCorvus直到明确停止，不使用Codex子agent/委托、新branch/worktree或UI自动化；模型请求不限，现有凭据及完整模型目录成对授权，精确openai/gpt-6.1-sol全部流式。非简单任务先根因/影响/specs，真实桌面交互与本人截图复核，聚焦正向非UI测试，范围清楚提交/最新上游普通merge/正常push原exec实际0/独立远端和原件核对，然后下一批；不得只写验收记录冒充产品迭代。

起点main/origin/main 8cfe0fb6a2692a728aecace3646c89fa391da8f8。上批根治Office HTML（HyperText Markup Language，超文本标记语言）去脚本序列化丢DOCTYPE（document type declaration，文档类型声明）导致quirks忽略段落最小行高，保留标准前导，DOCX（Office开放XML文档）layout@3/PPTX（演示文档）renderer结果pptx-layout@1。相同8634B原件三页全文/字节不变，三张新图本人查看；真实native文档1pass89断言、PPTX生产host检查、后台类型均0。新业务55精确Sol流/HTTP200/EOF、54逻辑done、主目标自然complete，四会话58完整消息/92表75文件1248151B冻结一次；10149B Word/117915B PDF（Portable Document Format，便携文档）/14899B PPTX三原生下载与正式引用及outputs一致，12订单/4退款/6商品全部原字段在六张可编辑表留存，三页与单页本人原生Chrome241807045逐页查看。normal push93257→583fc3/0，独立57449→9dc411/0；remote/upstream/HEAD一致0/0/index空，48ZIP成员1938367B/ZIP1576597B+两直接原图身份核对。用户178状态、五索引及全部历史原件保持。本批重新保存相同HEAD/178/五索引bytes，不追加已完成原会话。

已读唯一PdfPreview.tsx的原生PDF.js（PDF JavaScript，PDF渲染库）FindController、EventBus及LinkService接入、当前find状态/计数、currentPage/zoomIntent及真实paintedText完成事实；上批PDF加载状态5bfc96复用该事实控制可见性，真实中英文/三页/旋转/放大已过。当前搜索定位和阅读位置仍需实际体验，不预先指定补丁，不按控件标题或静态字符串推断缺陷。当前07公开合同为唯一界面事实来源。后续触及自动化测试先确认是否应用UI测试；禁止运行/新建DOM（Document Object Model，文档对象模型）、组件、源码文案、Playwright、snapshot、截图基线或像素断言。

## 初始调查与隔离方案

本批体验任务是在刚完成的三页经营简报中搜索RF-004/重复金额、查看跨页匹配及关闭查找后的键盘翻页，并核对缩放/旋转后的阅读位置、中文/英文标签和焦点。先真实页面发现可重复现象，再全仓查定义/调用/同语义与历史决策，完成触发/数据控制流/旧路径/影响/验证方案再改产品。尚无本批已证实缺陷，不为制造修复添加门槛。

只读历史viewer复制最新冻结DB到新隔离runtime，不复制凭据/模型目录、不启动LLM（Large Language Model，大语言模型）任务。新DB路径对应新规范AttachmentStore namespace，使用唯一resolveAbsolute计算目标，将该任务原规范目录所有资源/metadata精确投影到同一owned项目附件根下独立新namespace；原75文件/92表/58消息只读。记录source/target/owner及每文件bytes，验收后先停止并join原exec0、确认0模型请求，再验证绝对路径在明确附件根内且不同于原namespace，仅清理本批副本。全部历史保护链重新核对，不能覆盖原数据或改DB消息冒充实际运行。浏览器file协议此前被安全策略拒绝，本批不通过HTTP包装该HTML绕过；只使用项目真实开发/ui与已有正式PDF公开资源读取路径。

若未发现产品缺陷继续同批体验/调查，不以只含文档的提交宣称产品改进。若发现调度/恢复/并发/终态异常立即按共享机制横向审计。后续任何UI修改须真实页面操作/截图再复核，不用build或DOM文案替代，最终按授权提交、上游普通合并与正常推送后下一批。

## 真实体验、根因与改进方案（产品修改前）

baseline原exec15001/b77cf3，PID11648，58199/ui，完整新namespace投影34文件；原生Chrome241807051。RF-004跨页搜索正确返回3项，Enter从第1项/第2页跳到第2项/第3页且实际高亮，Escape关闭后焦点回阅读区；整页PageUp连续3→2→1正确，Ctrl+F也能重新打开并聚焦查找。这些均有本人截图，不把正常路径当缺陷。baseline-keyboard-page1.jpg是加载帧，完整画面另存baseline-keyboard-page1-complete.jpg，不伪称前者已绘完。

可重复缺口：RF-004搜索完成/第1项共3项后，查找框中按F3两次均保持第1项/第2页；baseline-find-f3-settled.jpg保存稳定现象。点击同一已有“下一个匹配”立即到第2项/第3页（baseline-find-next-button.jpg）。这是局部键盘操作尚未接入已有查找命令，不是搜索算法、PDF源内容或页面终态问题。baseline viewer已正常停止15001→b0696b/0，0模型请求，先逐字节核对34副本，再验证绝对target同属明确附件根且不同于source，只清理该owned namespace；回执与cleanup保存，旧原始源保持。

全仓定义/调用审计：唯一PdfPreview外层onKeyDown仅Ctrl/Meta+F和Escape，查找input仅Enter/Shift+Enter，前后按钮都用已有find(query,true,previous)进入同一PDF.js EventBus/controller。F3和重复查找Mod+G尚无该组件或其他同语义全局路径；App不处理它们，FileEditorPane父级只有文本CtrlF等，子级preventDefault/stopPropagation即可保持PDF局部所有权。FilePart附件、FileEditorPane项目PDF、ZipPreview成员和FilePreviewArtifact正式交付均复用此组件。solid/hotkey.ts明确只抽象全局document/window监听，局部JSX键处理保留，因此不新增全局绑定/平行配置或公共helper。只改局部键盘事件与控件的当前可访问快捷键声明，无Task/Mission/Session调度、队列、持久schema、Provider或模型协议影响。

权威行为调查：[Chrome官方快捷键](https://support.google.com/chrome/answer/157179?hl=en)将F3列为查找入口，Ctrl+G为重复匹配；[PDF.js官方onKeyDown](https://github.com/mozilla/pdf.js/blob/master/web/app.js)对Ctrl/Meta+G及可选Shift通过现有find事件的again/previous推进，不要求实现第二套匹配算法。没有从其最新source找到F3处理，不伪称PDF.js已有该键，也不引用无关搜索结果。此次是补齐产品常用本地阅读操作的功能改进，旧公开合同没有承诺F3，不夸大为已承诺功能回归。

唯一实施：在现PdfPreview根onKeyDown复用当前find/openFind：无Alt的F3/Shift+F3和Ctrl/Meta+G（可选Shift）进入同一既有前/后匹配；有查询时find again按Shift方向推进，空查询时打开并聚焦现查找框。组合输入/defaultPrevented保持既有guard，消费键只在该阅读组件树中preventDefault/stopPropagation，不夺取全局查找。前后按钮补同一实际快捷键aria声明及复用当前语言名称的title，技术键名保留；不新增翻译事实源、搜索状态或匹配实现。当前07公开合同同步。

风险与验收：输入框、阅读区域及按钮焦点都可能发键，须实操首次F3打开/聚焦、RF-004 F3前进/ShiftF3后退、CtrlG/CtrlShiftG同一方向、原Enter/ShiftEnter和Escape+PageUp/PageDown仍正常；重复匹配跨页/计数/高亮须本人截图确认。英文/中文既有标题与键提示人工检查。纯UI事件改动，不新增/运行UI自动化或镜像后台测试；Overlay类型/i18n/Node构建配合真实native截图。新candidate只读viewer原DB+资源投影、0模型请求，停止/join0/精确namespace清理/全部历史保护链，再scope提交/最新上游普通merge/normal push0和独立复核。此段为实施前方案。

## 实施与真实桌面验收

唯一PdfPreview根键处理已按方案复用find/openFind，前后按钮复用当前翻译名称并声明实际快捷键；07公开合同同步。Overlay类型原exec92183→4311f0/0，i18n检查507961/0（两语言3526键），Node Vite构建31367→0b51a0/0。纯界面改进没有新增或运行UI自动化，也没有用同义后台断言替代真实交互。

候选原exec83257/765870、PID22160、57400/ui，原生Chrome241807055本人操作：阅读区空查询F3打开查找并聚焦；RF-004稳定返回3项，第1项在第2页；F3进入第2项/第3页，Shift+F3返回第1项/第2页。阅读区Ctrl+G和Ctrl+Shift+G得到相同前进/返回；原Enter/ShiftEnter仍按方向推进；Escape关闭查找并回到阅读区，整页PageUp到第1页、PageDown回第2页。实际截图显示匹配蓝色高亮、计数和页码一致，无第二套搜索状态。按钮焦点发键未单独验收；Windows实操没有覆盖macOS Meta物理键，仅确认共用分支和类型。

英文重新展开文档，空F3打开并聚焦Find in PDF；输入同一编号后F3显示2 of 3 matches、第3页及实际高亮，Previous/Next match名称和快捷键Help随当前语言。原文件标题与中文业务内容保留原文。英文/中文画面均本人查看，验收后恢复简体中文并关闭owned tab。candidate-f3-next.jpg、candidate-english-next.jpg是加载帧；对应-complete.jpg才是稳定完成画面。candidate-english-find.jpg拍到输入前一帧，不作为查询已完成证据。

候选停止后join原exec83257→e13423实际0；baseline原15001→b0696b实际0，两viewer均0模型请求。核对候选34资源与原规范目录逐字节一致，验证绝对target/source同属明确附件根且不同，随后只清理owned新namespace；两份cleanup保留。原业务没有追加模型轮次，也没有复制凭据或模型目录。所有原始模型业务、数据库、完整消息、文件和下载沿既有保护链重新核对；最终提交与推送事实另附下节。

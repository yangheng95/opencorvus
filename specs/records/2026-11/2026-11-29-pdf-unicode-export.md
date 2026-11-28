# PDF 原文语义映射

## Recall

- 用户要求本人持续批次迭代至明确停止，不用子agent、额外聊天、分支/工作树或发布；已授权现有凭据与完整模型目录、无限精确openai/gpt-6.1-sol流式请求。先完整根因/影响与方案落盘，再有证据的修复、实际checker/聚焦正向合同、普通开发/ui真实交互/截图本人复核与需要的实际模型业务任务、范围提交/新拉取普通合并/完整待推集合核对/正常push/原句柄真实退出/远端核对后继续。禁止UI自动化、伪消息、宿主教模型选工具流程、裸启动Office、凭据输出和无效源码摘要验收。
- 上批ba423c2eedc0ec628edccc601084ce255bb04e13已正常推送，原91136实际加入exit0，远端/上游/HEAD一致0/0、暂存空、177原差异保持。共用PDF查找接入固定PDF.js控制器和标准CSS高亮，4纯偏移正向合同9断言、类型4204/build98047/49961实际0，docs354/26/架构20、两locale3455keys、25本人桌面截图、交付卡/文件侧栏/真实消息附件三个入口和多实例/源切换通过。侧栏首轮裁切已根治并新构建重验；213/214/215原10581/25140/59952实际0，六真实预检流200/EOF、三个监听/成对目录/772/776/780页退役。应用0.1.56/schema15、OfficeCLI1.0.158/五文件和依赖保持。
- 本批继续已退出215同一隔离数据，重新保护旧五表5073行、23原文件/原Git、80旧公开产物/六表格、九北南输入/三代码、两完成Task23引用/59B CSV，保护快照/私有配置/数据库/备份/凭据和完整模型目录不打印或归档。三脏索引只加本批链接，177原差异和十月保持。
- 实际业务来源为212自然精确Sol生成的三页Word7485B/最终PDF105040B（原产物art_g0VcJCQJ400hbUnkGmB7）及工具read的同源验证PDF；原Word/表格原文逐字精确，物理三页与全部PNG已查看。上批真实输入普通“页”零命中，输入PDF实际U+2EDA“⻚”四命中并准确高亮第3页；不是模型自述或只看最后错误。原件/旧收据不可变，禁止直接改写它们。
- 已读唯一office-html-render.ts和其office-document/presentation全部renderOfficeHtml调用，以及当前typed author/原生view html/validate/PNG/PDF/交付链。现DOCX唯一Paged.js0.4.3+受管Node/Chromium渲染；HTML经DOMParser去OfficeCLI交互脚本、原章节/表格投影、Paged.js，再截图与page.pdf，等待document.fonts.ready。只读检查旧native-probe-2/native.html实际正常“页”7处/部首“⻚”0处，正文默认等线，16条@font-face声明；只有声明数量，尚未证明字体已嵌入或实际使用，不能据此归咎字体。

## 调查与当前影响分析

- 可观察现象：可编辑原Word与可视PDF均显示正常汉字，但PDF抽取/选择/查找呈部首码位，普通汉字查询无法匹配；它影响交付接收者的复制/全文检索以及模型读取来源。直接触发已复现于真实最终PDF与同源验证PDF，第3页四个“页”。当前已知数据链在源Word精确，旧原生HTML原型文字仍精确，最终PDF抽取出现差异；实际业务HTML、分页后文字、字体解析和PDF字体ToUnicode（字形到Unicode映射）仍未知。
- 先只读解析两份实际原件及PDF字体字典/ToUnicode，检查官方Unicode完整CJKRadicals（中日韩部首映射）数据与NFKC（Normalization Form KC，兼容分解后规范组合）的边界。复用成熟pypdf/fontTools等已有依赖，必要时经现受管Process/五文件核验对原Word执行view html/get，不裸启动、安装或更换原生版本。不得先加部首关键词替换或把文件提取差异当成字体根因。
- 横向覆盖同一renderer的DOCX/XLSX/PPTX、全部调用及审阅/收据身份/公开交付/包内资格与工具文档；影响字体/排版时须核对原始字体选择、跨平台资源、PDF原Unicode映射与PNG的视觉一致，不能用换字体或重编码牺牲原文/布局。数据库/调度/模型编排目前不涉及；若发现共享异常立即按仓库规则横审。
- 依据原证据逐层隔离：原OOXML→原生HTML正文/字体源→同一Paged.js后的正文→实际字体/浏览器打印→PDF内容字形与ToUnicode；查阅固定版本的官方实现/标准后再定方案。根因/公共合同、历史未根治原因、版本/数据/测试/文档/交付/风险和排除项补齐前不修改产品。当前未决定改字体、渲染器、字符投影、依赖或工具声明。
- 验收指标为真实新交付可编辑源/原始内容精确，PDF抽取中目标普通汉字逐字对应（不以标准字形等价映射放宽），本人真实页面查普通“页”命中实际四处并正确定位/复制，原三页分页/原生表格和每页图片本人查看；相关共享格式有相应聚焦正向/真实checker，不能只看分数或摘要。旧源/产物/记录保留，最终服务/原句柄/成对目录/页面退役并正常提交推送。若只能修新导出而无法改变旧不可变原件，应在交付明确该边界。

## 原件逐层事实与下一步隔离

- pypdf6.16.1直接读最终105040B原件：三页普通“页”均0、部首第3页4；原Word XML普通“页”4/部首0。PDF元数据实际HeadlessChrome157/Skia PDF m157；等线常规字体/BAAAAA+DengXian的ToUnicode表有2EDA映射且无9875。粗体等线与另一MicrosoftYaHei字体也实际列出，不把字体名本身当根因。提取的字体二进制只在scratch本地分析，不归档/提交系统或提取字体文件。
- 固定OfficeCLI1.0.158/五文件核验，现Process/托管环境对精确7485B原Word副本实际view html及get /body深度1，原命令真实直接退出0；副本字节保持。该实际业务HTML仍为普通“页”4/部首0，排除旧原型与实际业务不同导致的误判。原HTML的@font-face是src:local声明，不是嵌入字体；16条声明不能宣称字体已嵌入。文字差异产生在原生HTML之后，目前仍待分页/实际字体/打印分层。
- 已查[Skia官方字体映射实现](https://skia.googlesource.com/skia/+/main/src/pdf/SkPDFFont.cpp)与[PDF绘制实现](https://skia.googlesource.com/skia/+/main/src/pdf/SkPDFDevice.cpp)，它们提供ToUnicode与真实文本簇映射机制线索；main源码并非已证明等于本机m157构建，不据此直接定根因。[Playwright官方打印合同](https://playwright.dev/docs/api/class-page#page-pdf)的tagged默认false；现作者确未传tagged。是否标准有标签PDF可保留实际字符未知，不能提前当修复。
- 为定位只在scratch复用生产renderer脚本与现受管Node sidecar，原样baseline与仅tagged false/true对照；保存分页后原文/实际字体状态/原PDF与三页PNG。它处理产品生成文档，不是应用UI自动化或mock；最终网页验收仍须本人真实/ui。先用fontTools官方PyPI临时checker安装检查原字体cmap是否共享字形；不修改仓库依赖或系统字体，不新增产品字体路径/兼容映射。若tagged不足，再以事实选择下一步，禁止换字体碰碰运气。

## 根因确认与修复范围定稿

- 原样生产renderer、只加观测的tagged false与tagged true三个对照均真实直接退出0，各三页PNG共九图本人全部查看，页序/表格/内容保持。两观测分页正文普通“页”4/部首0；tagged true确有StructTreeRoot，但pypdf抽取仍是部首4。fontTools4.69.1本地只读证实原PDF等线字体cmap的U+9875/U+2EDA共享同一uni2EDA字形，一/金也有对应别名字形。没有修改字体、系统、原件或renderer。
- 更深一层逐操作符检查：原PDF共46处ActualText（实际替代原文），第3页四处明确为FEFF9875；Skia确已输出正确原始字符，不能把ToUnicode的共用字形映射单独判作导出损坏。已安装pdftotext对同一原件直接抽取普通“页”4/部首0，独立证实原语义完整。pypdf默认抽取与当前PDF.js均忽略该语义；本批原先“修新导出”的假设据新证据排除，验收改为原件保持且实际读取正确，不能为了适应错误读取器重写原PDF或放宽比较。
- [Mozilla当前公开缺陷12237](https://github.com/mozilla/pdf.js/issues/12237)仍open，明确覆盖CJK别名字形与ActualText；[修复提案22315](https://github.com/mozilla/pdf.js/pull/22315)当前open、实际提交1abadf93115a36d6f8cdf15aa3717a020470e2d7于2026-11-11，不宣称已合并或已有升级版本修复。提案在唯一getTextContent内将实际替代原文给首个可见字形，其余字形仅保留布局；覆盖命名property、嵌套外层、Form XObject继承、多行、文本对象结束和PDF字符串编码，不增加API。以提案为可核对实现参考，在固定5.4.394上适配已有内部结构并通过本地正向与原件验证后交付，不能盲抄新版本内部函数。
- 全仓PDF.js生产消费者只有共享PdfPreview的TextLayer与PDFFindController，分别stream/get文本，因此修唯一worker抽取同时修正显示/复制/查找，无额外原文缓存、前端字符替换、查询关键词或第二引擎。ConversationArtifactInspector同样走FilePreviewArtifact；模型read工具直接附原PDF bytes，不经PDF.js抽取，不改其消息或接口。现非UI checker还有legacy/build导入（engine-git-project-metadata与office-native-lifecycle），现代与legacy worker及其min分发须由同一语义补丁生成，避免检查器和实际界面两种原文。
- 沿根package.json现有patchedDependencies与patches单一面维护pdfjs-dist@5.4.394补丁，锁版本/依赖图保持，仅增加该补丁登记/锁身份；不得直接留node_modules修改或引入另一个解析器。原unmin worker经语义更改，现有成熟minifier生成对应min，保留Apache许可/作者来源；源码补丁为唯一实现，打包形式不是平行兼容路径。当前普通/legacy差异、marked content层级/ET恢复/Form异步继承、真实字形位置及空白/非法属性合同要以固定版本代码与正向数据确认。
- 非UI聚焦验收直接用真实PDF解析器，含不可变业务原件与有效小型PDF编码样例，证明原始普通汉字、字符串编码、命名/嵌套/多行/Form语义、stream/get一致和位置/行结束保持，不用DOM/组件/快照或源码字符串断言。当前pypdf默认提取只作旧故障线索，独立pdftotext与PDF字节ActualText/原Word作为语义证据，不以NFKC或部首对照放宽合同。实际普通/ui须在新构建后重开三个生产入口，普通“页”四命中、逐次定位及真实复制，与金额等其他原文/三个页图本人复核，旧数据/产物保持。
- 不改OfficeCLI、Paged.js、字体、PNG/PDF渲染/交付收据/原文件、应用0.1.56/schema15、Provider或调度。变更集中依赖补丁/登记/锁、必要的纯PDF合同与07架构/本记录。已提交的包/锁之外用户差异须保持；本批允许的根package/lock变更需要单独审查为补丁登记，不能再沿上批“所有四文件字节不变”检查误判或保留双源。无UI自动化、发布、升级引擎或模型工具流程门。

## 实施与聚焦检查进度

- 唯一依赖补丁适配固定5.4.394的getTextContent，命名Properties字典、外层ActualText优先、Form共享已发出标志、BT/ET与EMC层级收敛均在同一抽取路径。保留声明的实际字符串与合法空替代，交由既有PDF.js规范化处理；这与上游未合并提案先trim/collapse字符串的细节不同，不把它当成已原样移植。所有原字形宽度/基线由原布局保留。
- bun patch准备实际退出0；两次提交遇Windows EBUSY锁文件替换失败，不能据此宣称字体、磁盘压缩或用户进程是根因。确认登记与锁一致后，正常frozen/offline安装实际退出0，原bun patch --commit命令重新执行也实际退出0（Saved lockfile及正常husky）。实际overlay解析到已登记补丁的规范缓存，普通/legacy未压缩形式均为该实现。未绕过hook、终止用户进程或更换包管理器。
- 两份未压缩worker由同一语义改动，成熟esbuild0.28.1生成对应min形式并保留原Apache完整头；旧sourceMappingURL被移除以避免指向未修改的旧映射。补丁仅四个worker分发文件。版本和依赖图保持；bun.lock另有zip.js声明的稳定排序调整，不是依赖变动。
- 增加非UI check:pdf-text（标准Node.js），每个worker新进程避免PDF.js缓存遮蔽。12种有效PDF案例，get/stream×marked-content开关×normalization开关，附字形宽度12/基线100正向几何合同、命名Properties的MCID身份与真实三页原件四个普通“页”，四种已安装worker最终各107断言，共428。正常执行实际退出0；第一次Windows标准字体路径分隔符不符PDF.js尾斜杠合同，已修为跨平台正斜杠并重跑原检查。原件嵌入字体既有TT警告保留，不能把console clean作为验收。

## 真实页面、业务任务与退役

- 普通开发服务run216继承已正常退出215的同一隔离数据，预先分别核验现凭据可用、完整模型目录投影和实际精确模型。Node前端build原44219实际加入exit0（62秒，正常renderer public surface检查），overlay typecheck原32766实际0，docs354操作/26组、架构20文档、两语言3455词条实际0。固定应用0.1.56/schema15、OfficeCLI1.0.158五文件保持，包/锁结构化比较仅本补丁登记与overlay新checker脚本，全部原依赖版本/解析保持。
- 本人真实Chrome独立页784在63824/ui打开原交付会话；交付卡普通“页”四命中、逐个1/2/3/4定位及实际深浅高亮复核；展开视图原三页逐页查看，封面、四列八行明细、第三页标题/统计/边界与原视觉一致。真实原件字节保持105040B。
- 展开阅读器原生双击选中命中字符并Ctrl+C，实际剪贴板精确为U+9875“页”，未做字符等价化。首次拖选没有形成选区，空结果明确只作中间尝试；改用真实双击后复制成功，不把空记录充当成功。第二处首次截图落后一帧，保留为中间图，随后的稳定截图明确第2项与对应高亮。共15张本人桌面截图与前期九张文档PNG，不做自动视觉断言。
- 文件侧栏380px与真实read结果附件两个入口分别普通“页”四命中并在第3页正确高亮；共用worker修复自然覆盖全部三个生产入口。侧栏控件换行完整，卡片/侧栏/附件各自保留独立状态。未新增产品正文或翻译键，未运行任何UI自动化。
- 本人在真实页面向同一北仓会话提交只读PDF交接复核任务，实际新增1用户/2助手消息、精确Sol，唯一工具请求read输入为既有最终PDF不可变附件，持久化outcome completed与返回PDF附件身份一致。原链接HTTP200/字节精确105040B、原Word HTTP200/字节精确7485B及真实不可变附件身份均核验。助手最终stop，报告3页/每页标题、与原Word XML逐字相同的完整分页句、八条金额/7笔数值/17.65，以及N07空白、两笔零和未验边界；本人实际页面查看报告。此为现PDF只读任务，不宣称新的Office导出或Microsoft Word客户端验证。
- 本批共5次精确Sol真实流式请求（两预检、两业务、一次正常宿主后台记忆整理）全HTTP200且读取器实际EOF。业务任务唯一显式工具为read；宿主按既有策略自动整理使记忆57→58，最终idle/0pending/0dropped，未把后台整理误称为显式记忆写工具或异常调度。未发现调度/恢复异常。
- SQLite完整性ok，保护旧五表5073行、23项目文件/原Git、两完成Task23引用与59B原CSV、80旧公开产物/六表格、九输入和三代码精确。run216原93139实际加入exit0，63824监听退役，auth/models成对目录已清理；784页关闭并新清单0。未接触用户页/进程或旧孤立721页。
- 交付边界：固定5.4.394的明确维护补丁，上游提案仍未合并；现有PDF已可读正确原文，不改字体/渲染/原PDF或旧记录，也不宣称其他浏览器验收。范围提交、新拉取普通合并、待推集合核验与正常推送继续在本轮执行，实际原句柄/远端结果保存在本地delivery-result.json并向用户报告，不能用此记录替代真实Git交付。

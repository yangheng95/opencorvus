# 演示文稿概览调整面板后的空白调查

## Recall

用户要求本人持续按批次调查、先完整根因影响/spec再修复，真实桌面操作截图本人复核，正向非UI检查、需要时精确openai/gpt-6.1-sol全流式真实任务、不限请求，清晰提交/fresh普通上游merge/完整pending审查/正常hooks push原actual及独立remote后继续直到明确停止。不用子agent/委托/额外branch-worktree/新聊天，不运行任何UI自动化/DOM-组件-源码文案-截图断言，不发布、不操作用户现用窗口进程、不以工具自述或分数替代证据。保留原171删除、五用户脏索引和两untracked目录；只改本批文件。全部非简单修改先记录现象、触发、控制流根因、旧路径、定义全调用/公共契约/数据/测试/文档/交付风险，未知明确未知。调度队列异常立即全生产入口/Task-Mission-Session轮次/重试重启多项目横审。

前批1dd93da777b393bf13bef91d81f684c91d5023c7已正常交付：唯一Presentation Markdown plain notes以text围栏保留原LF/空行/TAB/Unicode/标点，复用conversation同一动态围栏；三个产品文件、纯序列化正向测试与07合同。88项137断言、types49657→4af19c/0、两个隔离Node实际构建28808→adaefb及77192→bebef2/0、正式UI全446资源HTTP bytes正确；两新真实Sol四页PPTX/七原生图点/原生正文四notes/实际原件及MD下载通过，候选第一次28个高度错误由模型自行修订，保留23443B首版和canonical failure，未放宽校验。两最终原件23466/22997B，实际MD1196/1076B；同一基线原件重导出保留PPTX/四PNG并在真实File预览四notes，27资格/33原始桌面及8源PNG本人查看。164归档成员4512365raw/3421983zip/0凭据；0客户端PowerPoint编辑/像素保真/移动端承诺。

基线observer15923→76d7e9/runtime26732→7afedd，候选observer59524→753902/runtime71977→8b3337均原actual0，16/22 HTTP200 EOF、14/20逻辑done/零Provider重试、auth+完整models成对退休且原源全文保持。各16/22完整MessageStore、92表456/465文件9015940/9459949B、两Git四trace各一次冻结。原保护30958→25b66f/0递归全部历史870+16+22=908消息及全表行/文件目录/Git/trace/下载保持；原源不可重开/重冻。本批只读保护继续wrap该verify-originals.py。

前批11文件137新增14删除，正常commit dda55d；fresh fetch普通merge6132af/0待推仅1dd；正常push原44742→12759b实际0完整钩子，实际push log明确4563fd571..1dd93da77。期间用户另一任务独立提交并同步55dd243bf56d6f7f31bc72aac107f8fa82f2f52e；d601ea独立确认HEAD/upstream/实际remote均55dd、含1dd、0/0、index空、178原状态/171删除/五索引原bytes保留。不是本人推了未审用户commit。前批自有15/16和17/19/21均关闭/临时viewport reset，其他任务14/18/20未操作；旧原生混入用户授权页的窗口继续不动。

## 已读资料、搜索与观察线索（尚未改产品）

已读前批Recall/实际候选09/10overview、12/13/14左侧Frame变空白及21新页正常初始页截图；当前唯一PresentationArtifact/CSS、ArtifactFrame同一原生popover元素开关、07-panel阅读/Reveal/notes/Workspace合同，12-02 overview-images/text-handoff/jump-cancel及12-04 reading-return、11-28 notes记录；已安装固定Reveal6.0.1 primary源码Overview.activate/layout/update、Reveal.layout/getComputedSlideSize/transformSlides、原生CSS与现受管patch各hunk范围。不能重复12-02已修grid!important的非当前页hidden问题，也不能把首帧过渡或旧浏览器0width当产品根因。

全仓new Reveal仅PresentationArtifact；生产调用仅InteractiveArtifactPart，Office图片页和语义Markdown页共用同一实例，所有Work/普通会话/Task等来源走同一公开artifact。Frame展开是同一section的top-layer popover，不另建播放器；ResizeObserver在原frame schedule一个animation frame后deck.layout。库layout本身在overview active时overview.update，初步“未更新概览变换”猜测已由源码排除，不得据此加补丁。Overview初次按原生computed slide size布置各section，显示/活动/inert/notes/阅读保留沿现唯一owner；目前实际根因未知。前批候选进入第4页overview后，关闭展开、打开右dock并缩窄chat，左Frame曾完全无缩略内容，但右侧真实MD正常。需同源稳定实页复现，不能仅从命名/标题/空白末态定因。

检索命中的reveal-path-host-action.test.ts实际是revealPath文件管理器/剪贴板纯host命令数据映射，和Reveal演示无关，不是UI自动化，不运行也不无关删除；artifact-presentation-position/conversation-ui-retention是纯内存数据契约，当前不需要运行。没有发现与目标绑定DOM/组件/截图或源码UI文案自动测试。本批若再检索到旧UI自动化按AGENTS删除，绝不运行。

## 隔离复现与验收方案

先从当前已提交来源冻结普通构建输入、绑定现有完整安装依赖并由Node正式build到专用baseline-ui；不创建branch/worktree、不动用户dist。输入来源在preparation.json，当前准备时55dd；随后新isolated recovered开发服务/ui复制前批已退出candidate home/project和一次冻结DB，只在独立副本映射project.worktree/session.directory及AttachmentStore的真实DB路径namespace；所有消息、artifact、图片/PPTX/notes身份和内容保持。使用已验证12-04 history-view primitive，不启动任何原服务。auth/models均不复制、不调用模型，0模型audit仅保护这个只读viewer；不把viewer缺模型目录误报为真实Provider故障。若后续确需新真实模型任务，必须另独立成对绑定并先核对credentials/catalog/actual精确streaming。

正式GET校验克隆的完整真实消息/producer-artifact/原PPTX四PNG/回执与原已冻结事实全文；实际浏览器只在新页操作。本人中文桌面先普通四页/notes，再第4页overview→展开/收起→打开/关闭/拖动right dock→notes开关和恢复宽度，逐个目标稳定截图。同步只读诊断只绑定真实title/state当前Frame及其原生host/slide/image：rect、computed display/visibility/opacity/transform、naturalWidth/Height、原生indices/overview公共事实，不做DOM/截图断言或触发业务动作。诊断不能替代截图，超时/0width只作为工具线索；失效自有页可重开复核，不要求用户前台。

横向覆盖同一机制的原生图片/语义页、普通与终态历史交付/多项目身份、正常reading与overview、notes、展开前后/实际容器resize、初始化及卸载恢复；不触及后端执行轮次/调度，目前没有此类异常。只有有代码+持久真实源+同源稳定页面证据排除共享原因后才判断工具或局部现象。明确未知为当前root cause、是否需产品修复、其它宿主和大视距场景。若仅工具0width或无法稳定复现，如实记录，不无依据改源码；继续其它有证据问题。

如复现，完整根因/影响与唯一实施先补此文件，再最小改现唯一owner或成熟公开primitive；不host选择工具gate、不隐藏消息、不另写概览/页号/图像事实、不fallback或并行实现。UI只真实操作截图复核，types/Node/docs辅助；非UI变化才加聚焦正向真实输出测试。源与副本退出均原exec actual join，健康/0 Provider/所有canonical文件全文、原908历史护栏保持。新spec/artifact同步三索引并docs:check，所有本人更改范围提交、fresh普通merge/完整pending审核/正常hooks push原actual及独立remote后继续。

## 实施前完成的根因与影响分析

2026-12-06，55dd普通归档输入经Node正式构建原12830→58c657 actual0，446资源32284720B；恢复服务原8083，PID20848、55915，独立QTP5QN/runner-20848-OHAkAv。GET完整22条真实消息、原artifact全值、PPTX/四PNG/回执六资源和446个UI资源全文均通过（1fb57c/0）。首次checker把另一个项目的preflight session也用Work目录查询，得到正确的404；修正为从冻结DB读取各session原目录再投影对应clone目录，重跑通过。保留5a9d69/1与原日志，不把检查器作用域错误归咎产品，也不改后端隔离。

本人在自有IAB22的真实中文1280×720桌面操作并逐张查看01–08截图：第1页展开正常，翻到第4页并显示真实备注正常，Escape进入概览正常，收回聊天仍显示缩略图；打开右dock后概览舞台空白，只剩竖向滚动条。此时与标题绑定的只读几何诊断记录root实际428.25×240.89，class同时含overview和reveal-scroll；四张源图均已complete且natural1280×720。当前页section实际x95.43..179.24，root x352.38..780.63，内容确实在舞台左边界之外，不是0width截图工具故障、图片缺失或composer遮挡。重新展开到宽面板后概览恢复；Escape退出概览再对真实「打开图片预览：交接事项」按钮Enter，仍停在作品页，实际图片预览未打开（08）。保留06完整只读几何JSON。

直接触发为现唯一Reveal构造未声明scrollActivationWidth，使用6.0.1默认435；`Reveal.layout()`调用`checkResponsiveScrollView()`，在embedded root宽>0且≤435时激活ScrollView，与浏览器桌面宽度无关。因此desktop侧栏/notes/分隔器也会触发库为窄设备提供的另一种阅读模式。此不是缺少overview.update：原layout已调用该方法。Overview的水平translate和scale仍活跃，ScrollView又把每个section移入竖向scroll-page包装、套第二层缩放；原生控制流没有退出已激活overview，形成现场两种布局同时生效。已安装primary `js/config.ts`默认、`js/reveal.js:958`条件、`controllers/overview.js`和`controllers/scrollview.js`与上述实页事实一致。ScrollView退出还把初始化前缓存的slide HTML通过innerHTML恢复，重建Solid拥有的FilePart/Markdown节点，原元素事件绑定与响应性不能从HTML保留；08实际图片动作失效与此一致。后者影响不应只用CSS平移遮盖。

已核对[Reveal官方Scroll View](https://revealjs.com/scroll-view/)的Automatic Activation（2026-12-06读取）：scrollActivationWidth为null或0即可关闭自动切换。当前安装类型只声明number，故采用官方支持的0，源码条件同时要求实际宽>0，因此0是明确关闭自动激活的公开配置。无需修改依赖patch、增加viewport阈值、侦听滚动模式、手动重建事件或copy任何active/overview状态。

影响横审：全仓构造仅PresentationArtifact，InteractiveArtifactPart唯一生产调用覆盖Office原件图片页与作者Markdown语义页，以及Work/Chat/Task等真实消息来源；窄初始化、正常逐页、overview、notes开关、Frame同元素popover开关、dock/分隔器resize都受相同默认影响。数据schema/producer/下载/原件/消息/Provider/队列/执行轮次均不变，不存在调度或终态异常，此处明确排除该类改动。Frame、Reveal、同一阅读保留owner继续拥有页号/备注/interaction；修复后不再因面板宽度改变切换为另一套DOM布局。旧12-02的grid!important修复仅解决hidden优先级，12-04阅读保留仅解决卸载恢复，均没有覆盖自动ScrollView激活，不能再叠CSS或持久化模式字段。

唯一实施：在现构造配置声明scrollActivationWidth:0并解释embedded面板与Solid节点身份的原因；在07-panel现Presentation合同补充同一逐页模式跨容器宽度、原生overview/notes继续工作。无新增能力、持久化或配置面；这个值属于现renderer唯一库集成配置，不新增用户策略。纯UI改动只做真实实页交互/截图本人复核，不新增或运行UI自动化或静态UI源码断言；types/Node正式build/docs辅助而不能替代视觉。候选先使用同一55dd输入+该唯一文件改动，完整GET比对原真实交付物；再检查已变化上游与本地用户更改，必要时最终当前提交输入重建复核。主要风险是原依赖隐式窄屏滚动阅读不再自动提供；当前产品公开契约是固定aspect逐页/overview，可展开阅读，用户未要求移动端，本批不宣称mobile验收。语义页的实际覆盖尚待选择既有真实来源，不把只读数据或代码推理冒充视觉通过。

## 实施、真实页面与辅助检查结果

产品仅PresentationArtifact增加公开配置及两行原因注释，07-panel补充同一模式与节点身份合同。第一次候选构建前，相对复制命令误用了隔离构建目录，Copy-Item失败但后续Node仍完成了未包含修复的构建（原21871→20fdd0/0）。该结果不作为候选验收，完整保留preliminary-unchanged-ui和对应记录；改为绝对源路径并采用Stop错误处理后重新构建：原75089→e69087 actual0，candidate-fixed-node-ui。未在构建中途覆盖输入，也未改用户dist。第一次资格检查器作用域错误和这次构建编排错误都保留，不能用单个exit0掩盖前置失败。

同源候选恢复服务原34826、PID25796、52347，a36558/0完成完整22条消息/原artifact/六原件资源与446正式UI资源全文检查。本人实际自有tab23，七张候选截图逐张查看：展开第4页概览+备注，收回并打开right dock，完全相同428.25×240.89舞台中缩略图与备注可见；只读几何和class保留，未用DOM断言判断通过。实际拖分隔器继续缩窄后概览仍显示；再展开退出概览、Enter图片按钮，真实1280×720图片预览正常打开（04），与基线08失效动作对照。图片对话框打开会按现有top-layer规则收回作品Frame，关闭图片后在inline继续第2页图表阅读（05原文件名纠正为inline，不误称展开）；notes关闭后概览四缩略图可见，实际鼠标选择第3页进入逐项核对，七原始记录完整显示（07）。首次交互误把AX的checkbox语义用于实际button，以及假定图片关闭后Frame仍展开的两个locator错误均读取新状态后纠正，不作产品缺陷，不是UI自动测试。

另采用12-02已退出原18756真实Sol任务的四页Markdown演示（10个原真实模型请求，art_g0VceGWc500KhwFx1sCC，ses_hw31FoavYPCzgeGq3yxq）独立整个root克隆与冻结DB，只映射clone中的project/session目录和真实AttachmentStore命名空间；原源不重开、不新增或改写任何消息/payload、不复制auth/models、不重新请求模型。原87880、PID20320、51778；a96ead/0核对完整11条两项目消息、producer/artifact全身份、四页原payload/时间值。自有tab24本人实际操作：第2页区域表与真实notes，概览→收回→右dock，文字缩略图正常；再展开退出概览，聚焦真实表格用方向键水平阅读，实际scrollLeft160、clientWidth758、scrollWidth1201，保持第2页，继续读到最后净数量列和总计39（04）。之后实际下一页进入第3页，05截到原生fade中间帧，仅保留raw证据，不计稳定视觉验收。语义四张稳定图通过，不冒充全四页新内容重做验收。

期间用户独立完成47e25bee9和c1e1f4a4a06a512f89ddfc35296cada84d67b77a界面提交；未修改或提交其ConfigDialogHost/WorkLedger/settings.css。以c1e1普通归档+仅本批PresentationArtifact重新Node正式构建，原59845→e2b06d actual0。最终服务原95626、PID19300、58789，ef3a12/0再核对全部22消息、原artifact、六资源、446UI资源完整bytes。自有tab25本人三张最终截图：当前新版right dock的窄概览显示，宽窄往返图片按钮打开真实图片；切到另一项目已完成OK对话，再返回原Work，真实第4页/原notes完整恢复。第三张恢复舞台实际568.5宽，因项目切换按现有规则收回right dock，已纠正文件名为remount-reading，不能把该图称为窄初始化通过。初次≤435宽挂载未单独呈现，依据唯一初始化配置源码推断覆盖，不冒充实页证据；主要resize缺陷已在428.25宽与更窄实际复现/修复。未设置viewport override，未刷新、重启或杀死用户应用。

本批共23张原始桌面截图，其中22张稳定截图本人逐张查看：基线8、同源候选7、语义4、当前上游3；只有语义05过渡帧不计资格。所有实际桌面为1280×720，截图与目标标题/当前操作绑定，源码/AX/HTTP只作辅助。没有运行、新增或更新UI自动化，没有新增模型请求；这里是真实既有Sol交付物经当前真实server/UI重放交互，不宣称新增Provider端到端任务。前批38和语义原10请求已在既有源保护908消息集合中，不能重复加计。没有PowerPoint客户端/移动端/所有宽度或作者新内容验收承诺。

所有自有tab22/23/24/25已关闭，其他任务14/18/20未操作。基线原8083→cb6898、候选34826→cd2065、语义87880→efcade、最终95626→2e8cf1均actual0且各0模型请求，auth/catalog都未复制；正常stop文件退出，原对象继续退休。辅助types原61388→ae2b28/0、implementation-docs 6e85a2/0；当前界面变动后的types和结束源保护另见最终检查回执。最初original-protection原21771→3c4ca8/0完整908消息及全部源行/文件/目录/trace/Git/原下载bytes保持；最终clone退出后再验证一次。仅本批一产品配置、07合同、spec/三索引/证据范围提交，不涉及版本更新、tag、Release或发布。

最终当前overlay-types原40815→c551c8 actual0；四viewer退出后final-original-protection原58065→b25c16 actual0，完整908源消息与全行/文件目录/Git/trace/实际原下载保持。final-docs 6c4a46/0。证据106成员2608495原bytes、1792430B ZIP，23原截图/22稳定本人复核、0实际凭据命中；没有可变源码摘要验收，ZIP只核实所收录的实际文件bytes与结构完整性。五用户共享索引以交付时完整工作区bytes另存，仅本批三个append进入index；原171删除、两untracked目录以及用户各阶段独立提交均保留。待完成正常范围提交、fresh上游普通合并、完整pending审查与push原actual、独立remote确认后即进入下一批。

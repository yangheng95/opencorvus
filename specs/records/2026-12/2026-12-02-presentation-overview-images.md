# 演示概览页的真实内容显示

## Recall

用户本人持续迭代直到明确停止，不用子agent、委派、额外branch/worktree。现有Provider凭据与完整模型目录成对授权，精确openai/gpt-6.1-sol全流请求不限；每批完整根因/影响先落spec，再真实修复、正向非UI检查、本人原生桌面截图复核，范围清晰commit、fresh fetch普通merge、待推送归属、正常hook push原exec join0和独立远端核对再下一批。任何UI自动化禁止，截图只作人工阅读。保留原用户178状态和五索引原bytes。

起点main/origin/main 0ab75426a43dabeb48a9082a5b2285e1173cec0d，上批JumpToSlide Escape默认取消已真实复验，11文件normal push94740→90c5eb/0；独立96955→f821ab/0，remote/upstream/HEAD一致0/0/index空，30证据成员1650315B/ZIP1140717B+两同源直接截图。最新只读历史保护入口是上批verify-originals.py，不运行旧verify-delivery约束当前HEAD。上批两个0模型viewer各18规范资源逐字节核对后已退出/清理，所有原19Sol流/18逻辑done、92表52文件/20完整消息/原Word与四页25182B可编辑PPTX/四native notes原件不变，原观察器退出1与有序收尾资格并列保留。本批复用这份自然交付，不追加消息/重造输入或复制凭据，隔离0模型viewer仍走真实recovered server /ui路径。

已读：07-panel当前唯一Reveal/presentation/top-layer合同；PresentationArtifact.tsx/CSS、FilePart.tsx、PreviewableImage与全局base.css；已安装6.0.1 Overview activate/deactivate/layout、Reveal updateSlides/updateSlidesVisibility、SlideContent load/unload以及发行CSS、package exports/managedpatch；前两批演示spec及全仓引用/相同语义搜索。只有PresentationArtifact创建Reveal，原生Office PPTX页图与语义presentation共用组件。所检索的file-reference纯解析和file-workbench-revision状态单元测试不涉及DOM/组件/截图，没有运行；没有命中与本目标绑定的UI自动化。现组件的原生key/help/notes、生命周期和auth缓存共用原owner，不另建实现。

## 可观察线索与调查计划（未改产品）

上批fixed-overview.jpg本人看到当前4/4缩略图完整，前面的缩略图只有空白边框。需要新基线明确冷进入overview→稳定截图→左右选择各页，区分画面过渡、资源lazy loading和页元素实际显示，不能仅凭截图推根因。

代码线索：FilePart/AuthedImage为所有slide创建同一authorized资源读取，不按active页条件渲染；PreviewableImage只原生loading=lazy。Reveal updateSlides给非当前section hidden/aria-hidden属性，SlideContent.load按display config显示视距内页面，原生overview CSS把其opacity/visibility复原；应用全局[hidden]{display:none!important}使普通inline display:block无法显示非当前section，background仍可画边框。原Reveal SlideContent.load明确支持display包含!important时setProperty优先级important，官方[配置说明](https://revealjs.com/config/)声明display控制slide显示模式。现组件CSS本来定义grid布局，实例未显式提供display，默认block还覆盖其grid。候选方案是用唯一Reveal display原生配置grid !important（以实际基线确认后定案），不改全局hidden，不复制overview，不增加host slide/state/DOM补偿，也不更换依赖协议。

实施前须补齐：触发、控制流根因、旧路径未根治、所有公共调用/配置/原件/数据/schema/调度适用性、风险、准确验收范围。真实四页稳定overview、键盘选择/点击非当前页、退出overview返回真实对应页、notes/展开收起和上批Jump cancel；辅助Node build/types/i18n，纯UI不新增自动化。若语义presentation也受display影响，需真实新可见载荷审查；不以静态字符串当功能测试。任何调度/队列异常按全入口和执行轮次横向审计。未知项如非Windows宿主/多deck明确保留限制。

## 根因、影响与实施前定案

62899/Chrome241807183新基线：展开→Tab→O，首帧仍显示旧inline画面，稳定baseline-overview-settled.jpg本人确认第1页完整、其他页空边框；Right后baseline-overview-page2.jpg只有第2页完整且已显示过的第1页又空白。内容随着current转移，排除仅首次懒加载或模型漏产图片；退出概览真实第2页可读。原四PNG和源件已有逐字节完整记录。代码完全对应：updateSlides对非当前页加hidden/aria-hidden；overview只复原opacity/visibility，SlideContent.load给视距内页inline display，应用base.css第80行!important覆盖它，background边框独立显示。直接触发为overview显示多个带hidden的非当前页；根因是renderer未配置自己的原生display优先级以融入全局hidden重置，而不是图片缺失、请求/数据库/模型/生命周期调度。过去两批只改Focus/Jump handler，未触及该display合同，不能治愈。

修复采用已安装6.0.1 SlideContent.load公开display配置（官方配置页声明display、实际库明确解析!important），在唯一实例设display:"grid !important"；将原component CSS里重复display:grid移除，布局事实由原生Reveal loader唯一控制。grid对应现有section grid排版，不是新布局；load/unload/视距与overview继续同一库owner，普通mode非当前页原opacity0/pointer-events/aria-hidden仍负责隐藏与无障碍归属。比仅overview局部CSS更完整覆盖原生load/transition/overview路径，不引入全局隐藏例外、手动removehidden、parallel state或补偿观察器。

影响：Office页图和语义presentation@1的全部同组件stage，普通/overview/notes及展开resize。公共载荷和语言文本/模型工具声明/文件身份/下载契约/持久化无改动，无schema迁移/Provider/Task/Mission/Session occurrence调度路径，不适用队列横审。原件/已冻结消息和用户工作区保护同Recall。全仓唯一实例、CSS排版、basehidden、原生load/unload/overview/current nav与历史决策已读；初查FilePart不存在activity条件分支，图片的原生lazy加载保留。无新增接口/配置面；只使用现有renderer实例原生选项。

风险与验收：grid实际生效可能影响语义页正文而不只页图，故必须覆盖真实语义页和原生页图；普通页只显示当前内容，overview多页可见且键盘/点击进入真实页，备注/关闭/resize/跳页取消均验证。未试其它宿主、多deck或长大分页视距不能宣称通过。纯UI无自动化，types/Node build/i18n是辅助。当前定案完成后才修改两产品文件和07合同。

## 新增真实语义演示验收范围（启动前）

为覆盖同一display配置对语义文字页的真实影响，另开本批专属隔离Work：复制相同10149B Word作为只读输入，请Sol独立生成四页可复制文字、表格与备注的直接演示，不生成图片/PPTX或委派。这是新的真实业务验收，不向历史冻结会话追加消息或改写原交付。沿既有business-runtime成对复制完整auth/models到owned runtime，分别预检凭据、投影openai/gpt-6.1-sol和每个实际streamRequest；RealProviderAudit预算null不限，只有本批Stop/生命周期/真实不活动边界，凭据不输出。收尾先stop/join SSE观察器再stop/join服务；保留所有实际失败/重试，检查自然完整消息、最终goal/工具和所有持久化Provider logical done。新业务原件/92表/消息/trace冻结一次再纳入原件保护。该新增模型工作会有请求，本批0请求只指前述只读旧交付viewer。

## 概览点击联动缺陷：追加根因和影响（实施前）

display候选63666/Chrome241807192的fixed-overview-page2.jpg本人看到四页全部真实内容，证实显示根因已修；实际坐标点击第三页缩略图，页码确变3/4，却同时打开imagePreviewDialog，ImagePreviewHost主动关闭外层workspace。overview-click-opened-image-dialog.jpg保存真实结果，未将点击路径包装成通过。

原生Overview.onSlideClicked在section capture listener先preventDefault、deactivate和slide(3)；事件随后到达共享PreviewableImage.handlePreviewOpen，后者无视defaultPrevented又openImagePreview；Host依据真实open状态关闭workspace。这是两个真实owner处理同一click，非异步队列问题。不能用host局部overview状态或阻止全部click绕开。全仓openImagePreview调用只有组件入口与main的Markdown图片委托入口（共用服务/Host），main同一listener还处理源文件引用；两入口均缺少对已有取消事件的尊重，TextPart片段导航及多处控件已采用defaultPrevented归属规则。Button原样转发事件，不改；listenerOpts仅teardown signal非capture。旧不可见缩略内容曾使此实际点击问题被遮住，显示修复没有导致图片文件变化。

追加定案：PreviewableImage handler和既有main委托listener在做动作前尊重event.defaultPrevented。由原生overview先认领选择，正常单页图片与Markdown图/源引用的未认领click仍由原入口服务；无新状态/路由/重复文件读取。main提前退出覆盖同一委托处理器的image/file两种现有动作，防止同一已认领事件再次执行。公共服务签名、数据/模型/持久化/语言合同均不变。影响是所有共享图片触发和Markdown源链接的事件归属，需真实复验overview click→对应正常第3页且外层展开；随后普通页图click仍显示真实full-image并原生返回，语义页复制/导航、正常Markdown图/文件链接作为需要的聚焦覆盖。代码/完整调用点/旧路径原因审计完成后才改这两文件。

## 实施、真实业务和最终复验

原生Reveal display设置grid !important，并移除重复CSS display；共享PreviewableImage和main Markdown image/file委托入口在动作前尊重已取消click，07合同同步。无需改受管Reveal补丁、接口、依赖或版本。私有main编辑脚本最初匹配过宽触发断言，ImagePreview一行先已写入，main未写；原最终候选46926→c3b021/0和61850→b8d58a/0不计为最终资格。随后用带imageTrigger完整上下文的精确patch完成main；全两入口修改后的类型74795→71cda5/0、Node Vite86839→d4ddff/0（独立final-ui-verified）为最终辅助检查。display初始类型40091→f75c03/0/构建58244→77fbf8/0、i18n d7607d/0均保留。纯UI无自动化测试。

最终图片61584/Chrome241807199：四页真实缩略图完整，点击第三页直接显示真实3/4且外层expanded；普通该页图片click显示1280×720的原图预览并可关闭。重开、G4 Escape仍回3/4展开，上一批修复保留。收起后点击模型原Markdown outputs/经营例会简报.pptx链接，现有File pane打开同一25182B只读原件。截图final-overview-page2、final-click-page3-expanded、final-normal-image-preview、final-jump-cancel-settled、final-source-link-file-pane均本人查看。

真实文字业务63665/Chrome241807189从项目入口设置明确不限预算目标，主ses_hw31FoavYPCzgeGq3yxq/project prj_hCBFGUK6cMhmMBx0eKhx，先分别验证凭据可用、目录投影和实际gpt-6.1-sol流。10次精确Sol全流全部HTTP200/EOF，9持久化逻辑活动done，最终目标自然complete。实际publisher产生art_g0VceGWc500KhwFx1sCC四文字页，正文353/554/636/584字符、四备注303/300/344/523字符，原6张Word表/四区域5行含总计/六异常ID和金额独立逐项对照通过，三金额19962.50/2454.99/17507.51，输入10149B原Word字节保持；持久化完整payload等于真实publish输入投影。不是UI文本或源码断言，是实际模型业务数据与原生源数据对照。

本人查看四文字页，密集作者原文标题/表格保留，实际纵向滚动读到底部口径、横向滚动读数量列；notes实际原文依据可读，overview显示各文字页且Left/Enter能返回3/4。第一次对AX容器滚动被TH覆盖而拒绝，改用已看到的内容区坐标实际滚动成功，不计拒绝为产品失败。不声称密集文字一次适配整个viewport，四页截图含first/pending及settled需按文件名区分。为核对完整最终构建，再以0模型复制同一已冻结语义交付在54453/Chrome241807203打开，final-semantic-overview-settled显示四页真实文字，点击第三页直接expanded3/4。没有重新生成消息/载荷。

business原exec5608→3ea808/0，SSE原2142→d00dba/0/HTTP200/658事件，先stop并join观察器、确认服务仍ready后再stop/join原业务；paired auth/models copies退休且源bytes相等。新业务92表/36文件262827B、2会话11完整生产消息和四trace只冻结一次。旧页图baseline99451→3fdece/0、display candidate20254→8aab7b/0、final64240→7e90d7/0各0模型和18规范资源；语义final99917→d81666/0有4规范资源，退出后都按绝对根/独占namespace/全文件字节核对再只清理本批owned namespace。

首次私有semantic viewer适配引用已删除的局部name变量，在创建资源namespace前ReferenceError/原dea188实际1，原semantic-view-runtime和failure-join保留；修复使用sourceEntry basename，以独立semantic-final phase实际0重跑原页面验收，未重写错误/重跑模型业务遮蔽。该工具链缺陷不归咎产品。全历史原件保护新增本批后沿jump-cancel→既有链继续。

范围限制：桌面Windows；未新测多deck并排/屏幕阅读器语音/其它宿主/大于视距的大型演示。Markdown图片取消入口代码核对，实际共享原图和Markdown文件链接正向操作完成，没有把两者冒充独立Markdown图片场景。扩展上传file URL权限仍未验证。无发布/tag/版本升级。后续字体密度/作者重复标题仅作体验线索，不能删改作者原文来凑通过。

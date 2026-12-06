# 原生表格缩放的键盘与可访问数值

## Recall

用户要求本人持续批次迭代直到明确停止，无子agent/委托/新聊天/分支/工作树。现有凭据和完整模型目录已成对授权，精确openai/gpt-6.1-sol且全流式、请求不限；UI（User Interface，用户界面）原生控件验收可复用已冻结真实模型工作簿，不将副本阅读冒充新模型运行。本批仍用无凭据source reader，不复制凭据或模型目录。先RCA（Root Cause Analysis，根因分析）/影响/spec再改产品；真实桌面交互与本人看图；禁止UI自动化测试、DOM（Document Object Model，文档对象模型）/源码文案/快照/像素断言；不得造消息、host模型gate、fallback或双源。

上批8d43feb2fc41543768a9f8f4603483b0e2ec377e已正常交付，原push25123→f4f509实际0，独立76af8f实际0，本地/上游/真实remote一致、0/0、暂存空、171用户删除和五索引字节保持。八文件修复四工作表栏名称，14原生包内文件同步四分发/两语种/公开类型；正式Node build、安装、10正向数据测试、类型与真实键盘/两向语言/三份 CSV（Comma-Separated Values，逗号分隔值）全部通过。15原图、88成员ZIP3481426原字节/1716435压缩字节/凭据0命中。原1019完整消息及全部源表/文件/目录/Git/trace保持，63/64自有页关闭，七用户页保留。上批两source readers各原0/0请求，不重新打开或冻结旧源。

恢复必须重读本Recall和上批sheetbar-accessibility的完整根因、证据边界；保留.bun/、packages/opencorvus/bun/、.module-topology-BruZob/与全部无关用户改动。每批范围提交、fresh普通上游merge、完整pending审查、正常hooks push、独立remote核对；不发布、tag或PR（Pull Request，拉取请求）。

## 已读材料、触发与流根因

已读唯一univer-spreadsheet-adapter、SpreadsheetArtifact、07-panel、当前ui/design/sheets-ui补丁、392语言/397按钮焦点及上批实际无名称缩放线索。全仓生产Univer入口仍只有适配器，启用原生zoomSlider。安装0.25.1通用ui Slider被Sheets ZoomSlider和Docs ZoomSlider调用；前者min10/max默认400，后者min10/max400，现有步长10、默认resetPoint100、pointer位置在100处分段线性。Docs是共享影响面，当前产品仅Sheets preset，不扩独立Docs或移动验收。原草案把快捷选项首项50误判为最小值；真实Home输出10后，412691从preset实际解析的sheets-ui源码核对SHEET_ZOOM_RANGE=[10,400]并由命令原有Math.max/min限制，已纠正规格，不为满足错误草案修改原生范围。

Slider当前已经useDependency(LocaleService)却不使用返回值；减/加按钮只含SVG（Scalable Vector Graphics，可缩放矢量图形），无动作名称。重置点是无href的a role=button，键盘无法自然到达；实际拇指为原生button却role=handle，无标准slider角色、最小/最大/当前值、名称和onKeyDown，只有onPointerDown。鼠标拖动handleMouseDown与加减handleStep才调用现有onChange，再由Sheets SetZoomRatioCommand写同一原生worksheet。缺口在通用组件自身交互契约，不在模型、数据、命令或宿主路由。

原397只移除按钮获焦时自动回编辑器的策略，不增加拇指键盘处理。当前focusin正确将非editor焦点的FOCUSING_UNIVER_EDITOR设false；Sheets四箭头/Tab快捷键需要whenSheetEditorFocused(AndFxNotFocused)，所以在原生缩放控件处理按键不需新增Host拦截或关闭全局快捷键。392已有LocaleService/useUpdateBinder(currentLocale$)成熟订阅销毁方式；沿用现有ui.zoom-slider.resetTo资源，不另建语言面。

disabled的公开参数现已用于加减禁用和各处理函数返回，但拇指/重置/百分比触发者未接入原生disabled。Sheets在单元格/公式编辑期间以真实editor visible传入disabled。本批应把这一已有公开契约完整传到同一组件控件，不增加额外权限或并行状态。

[W3C Slider Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/slider/)明确方向键增减、Home/End取范围端点，slider具有名称与aria-valuemin/max/now，单位由valuetext表达。PageUp/Down是可选，本批不扩大为新步长策略。按钮继续遵守[Button Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/)。版本事实以安装0.25.1源码/类型为准，不能把最新版API（Application Programming Interface，应用程序接口）推定回当前包。

## 实施前方案与影响边界

实施前实证已完成：新基线原50310/P41000/58386，完整 HTTP（Hypertext Transfer Protocol，超文本传输协议）/source 8299df实际0，12原消息/真实工作簿保持；本人自有65的01/03/04截图实际看过，03已真实聚焦 AX（Accessibility Tree，可访问性树）348原生button(role=handle)后ArrowRight仍100%，04同焦点End仍100%。02坐标点击后焦点仍在Close作品视图，因为原onPointerDown的preventDefault抑制默认聚焦；02只保留为方法边界，不当聚焦拇指键盘失败。随后以实页DOM辨认的唯一button[role=handle]正常press聚焦并产生03/04，不注入事件或调用应用状态。65已关闭、七用户页保留；基线原50310→e083cb实际0/0请求。独立冻结lock原安装49378→7a7560实际0，1695包/61.90秒，不改共享安装。以上证据支持开始本方案候选实现。

先新独立无凭据副本通过正常development recovered server /ui，基线复用8d43正式候选构建及真实装箱源，实际聚焦拇指并按方向键/Home/End，截图确认当前100%与行为；失败证据落盘后才能实施。基线若反驳静态线索，先重新分析。服务限180秒无活动调查，正常stop/original join，不操作用户窗口或在用服务。

拟延展唯一现有@univerjs/ui@0.25.1补丁：将当前LocaleService绑定同一更新订阅，库ui.zoom-slider语言资源新增缩小/放大/缩放比例名称，reset复用现有resetTo加真实resetPoint，百分比菜单具名。原生拇指改标准role=slider、ARIA（Accessible Rich Internet Applications，可访问富互联网应用）数值/名称与单位，键盘四箭头调用现有handleStep(±10)、Home/End调用同一onChange(min/max)，只消费已处理无修饰键；复用现有边界限制。统一现有步长常量供加减与键盘，避免两个事实源。不更改公开props、分段拖动坐标、worksheet命令、快捷选项或缩放范围。

同一rail的role=track亦为非标准角色，实施时恢复普通div；真正可聚焦拇指是唯一slider，重置保留独立具名原生button。此项只移除错误语义，不增宿主状态或替换轨道/鼠标算法。原pointerdown默认聚焦抑制保持，键盘必须通过真实Tab或正常locator.press焦点进入来验收，不能再次把点击后残留在Close的焦点误判为滑块按键。

候选13包内文件7c4f82实际0，原共享安装对应文件逐字节保持。正常Bun patch准备e1ffb8/0、提交946480/0；四运行时均使用当前onChange/handleStep/原拖动映射，locale新增三键并复用resetTo，公开props不变。Bun本次同样收进仅安装器空标记.bun-tag-e47e379ab269a170，按上批已证实的安装工具边界精确排除首块并保留原文，再通过正常冻结lock安装与13文件完整安装结果核对。该删除不属于产品能力或源码摘要验收，lock当前整字节不变。

候选正式Node原68989→3c13c0实际0(1分35秒)、类型原84708→638570实际0，SDK原a38de0与10测试12断言b2ab41实际0。新source reader原36368/P42076启动后第一HTTP检查5b7907内实际1，唯一失败为检查器立即读取state=starting；后续原同进程自然ready/55988，并未重启或修改生产。根因是临时编排器将10秒exec yield误当ready事件，缺少显式就绪等待，而非生产恢复/队列未收敛。新增仅scratch的receipt就绪等待，观察原文件最后活动并在180秒无活动时失败，保留原错误，不改旧结果或生产入口；确认ready后用新label完整重跑原HTTP/source检查，之后才能进入候选页面。

重置点改真正type=button并保留原尺寸/背景/定位，精确清除原生默认border/padding，使用库已有focus-visible ring工具类显示键盘焦点；不新增库CSS（Cascading Style Sheets，层叠样式表）生成系统。拇指/重置/百分比触发者接入已有disabled，禁用时不占键盘操作路径。现有pointerout监听清理线索另记，本批不以键盘修复宣称已解决拖拽生命周期或整个Univer可访问性。

四运行时分发、两语言全部分发和locale公开类型同步；ISliderProps无新增参数或平行配置。独立源正常冻结lock安装、Bun patch与安装器空标记精确排除后正常重装；只复制实际已安装且通过实页的patch回仓库，保留现有全部焦点/语言/弹层改动与用户共享node_modules。独立 SDK（Software Development Kit，软件开发工具包）按现有tsconfig编译当前src生成dist再typecheck，避免重用上批缺SDK错误。正式Node build，不另开Vite服务；纯UI改动不写UI测试，聚焦原生导出/草稿正向测试补充。

实际桌面验收：具名slider的Right/Up增10、Left/Down减10，Home10/End400与端点保持；Enter/Space重置和具名加减；实际菜单200%和拖动仍走原生路径；同界面中英双向更新。检查单元格编辑时已有disabled状态、结束后恢复；C3补6的D3=2/39汇总与C4选区、切表、当前CSV保持。实际取得原两表下载并按原六行独立算数逐值核对，不以模型自述/DOM标签/构建代替截图与交互。Docs共享代码只审计兼容边界，不伪称其页面验收。

## 第一轮候选实页与必要焦点修正

原36368/P42076/55988在确认ready后完整source重跑b3211e实际0。原67首次启动invalid-width0截图与文字保留；实际Retry后100→110可用，随后截图明确报width0、slider按sm断点隐藏。默认浏览器实际渲染表面变为0宽，固定1280×720后原67文档/body/app几何均正确但截图两次 CDP（Chrome DevTools Protocol，Chrome 开发者工具协议）超时，visibility原false且显式true仍未恢复。按文档新建68才恢复正常真实渲染与初始100，未把旧67的失败捏成产品缩放失败或冷启动全面通过。首次错误根因范围仍待后续查代码，当前未改启动逻辑。67已关闭，68结束后viewport.reset与visibility还原false；用户原七页和新出现的66均保留，不操作它们。

68本人真实键盘值顺序100→Right110→Up120→Down110→Left100→Home10→Left10→End400→Right400；Enter重置100、Space减为90、Enter增为100，菜单选200、Space重置100；真实拖动到159后再重置100。所有相关原图本人查看，原candidate-04-home-50.png实际为10，保留原名并明确纠错，不以文件名当事实。原生slider实际aria min10/max400，焦点与可见ring计算均真实。F2在C3进入编辑后，减/重置/slider/增/百分比五控件全部原生disabled；Ctrl+A/6/Return真实完成后全部恢复，C4选区、C3=6/D3=2/D8=39实际可见。

仍有真实视觉缺口：06/08中重置按钮已focusVisible=true，原生outline auto1px/offset0，2×2按钮和2px ring位于同一中心的12px拇指下面，100%时焦点环被遮。不能仅凭DOM focused或计算样式通过视觉验收。根因是新恢复的键盘重置点与原拇指叠合，旧a无键盘焦点使这条路径以前不可达。第二轮仅给既有重置按钮原生outline增加6px offset，把焦点绘制移到拇指外；不改按钮2×2布局/鼠标命中框、z-index或pointer事件，不创造第二重置入口或手工焦点状态。同步四分发、正常重新patch/重装/构建与实页截图确认后才交付。已有键盘/禁用/鼠标通过事实保留；语言双向与最终CSV仍待最终候选。本轮candidate原36368→5e7312实际0/0请求。

第二轮正常patch efa9a6/0、精确排除安装器首块后f6fc5b正常冻结lock重装实际0，e87af9实际0验证13项安装结果与独立v2预期逐字节相符、原共享包/lock保持、四分发语法正确，未覆盖v1预期快照。最终正式Node原98153→d4b559实际0，1分3秒。期间并行用户512fb8d61c3dd316bf2749e83cd589852ac0badf提交phase30，实际diff仅PermissionsPanel/composer.css/settings.css及其独立方案，不改本批Univer适配器/工作簿样式/依赖补丁或07-panel；保留全部用户改动，正常同步时审查完整待推集合。layout-tokens.ts:10–14按实际document.body宽度拒绝非正数，与工具实测0宽吻合；有效桌面页面body/app均1280×720，新68正常启动。当前证据不能把宿主0宽情况下的guard误判成缩放实现根因，不修改该启动合同。

## 最终实页与下载结果

最终source原49733/P492/54504显式ready 5ac41d/0，完整source bf3399实际0，真实12消息/工作簿与全部UI资源原值。本人69页在有效1280×720首次正常启动，无Retry；01完整图与02原生245×72截图局部本人查看，重置100%时原生外轮廓可见且outlineOffset6px、2×2命中框保持，真实Tab到slider、Right100→110。03实际F2编辑全部五缩放控件disabled；Ctrl+A/6/Return恢复全部控件，04完整明细C3=6/D3=2/D8=39、选区C4正确。

通过真实Settings外观页English→中文时110%/C4/39保持；中文滑块Down110→100、Space重置100正常，缩小/放大/恢复至/缩放比例和当前值都用中文，05/06截图本人复核。07中文完整汇总39/197/6；再回明细Up100→110，通过真实设置中文→English，08完整明细原名/编辑/选区/110%保持、缩放名称全部返英。09在普通视图真实Space重置110→100、焦点轮廓可见，仅footer资格，不冒充完整工作表。共25原始截图，其中final02为原生局部截图，另保留基线误聚焦图、默认0视口启动错误及原草案50文件名实际10的纠正边界。

真实下载事件取得最终v2明细/汇总原文件；独立dd5473实际0，原六行全字段含逗号/引号/Unicode完整相等、总需求197/总箱39/原记录6，原下载与捕获整字节保持。最终69关闭、viewport.reset与visibility还原原false，原七用户页与并行66均保留。最终source原49733→5591ff实际0/0请求；基线、候选、最终三原进程均0/0，无凭据复制，无新模型请求，不冒充本批新Provider任务。最终原源完整保护、文档检查和范围提交/上游普通合并/push继续执行，未完成前不宣称已推送。

完整保护原23708→1e66a6实际0，1019完整生产消息和全部源持久表/文件/目录/Git/trace/旧新下载保持，三当前source readers均实际0/0并分别完整12原消息相等，原源不重开/重冻。最终文档0293eb实际0。交付只包含已有ui补丁、07-panel、本规格、三索引及证据README/ZIP八文件；原用户171删除、五索引未完成改动和并行phase30/31保留。用户后续da7502cb0的具体影响另做提交前差异核对，不将其它已授权提交混入本批范围。此前默认0视口/超时、首次starting读取失败、草案min50误判和v1焦点遮挡均保留，不能用最终路径通过覆盖这些边界。

无调度/队列/恢复或终态异常证据，无数据schema演进/迁移、LLM（Large Language Model，大语言模型）工具或发布改动。若出现共享调度异常须立即按仓库规定横向审计。本批新基线/候选、真实键盘、禁用、语言、下载与安装结果尚未知；不预先记通过。完整原1019消息及全部源事实只读保护，spec/三索引/证据同步，正常范围提交推送后继续。


并行phase31的da7502cb0实际diff仅SideChatPanel.tsx、side-chat.css与其独立方案，未改本批Univer/Zoom调用、native样式、07-panel或依赖补丁。最终归档68f9a7实际0：112成员3182930原字节/1454105压缩字节、25实页截图(其中1原生局部)、2实际CSV、凭据实际值扫描0命中；安装包与lock原字节保持。归档不包含私有完整消息/请求/数据库或授权目录。

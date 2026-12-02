# 多组项目排期与时间线定位

## Recall

用户授权本人持续迭代至明确停止，不使用子agent、委派、新分支/工作树。现有凭据和完整模型目录成对授权，精确openai/gpt-6.1-sol全部流式、不限请求。先调查根因和影响、落盘方案，再实施；真实原生页面交互与截图本人复核，禁止UI自动化测试；非UI修复用聚焦正向测试。只提交本批范围、fresh fetch普通merge、全部pending归属核对、正常hook push原exec实际0，再独立远端/用户改动/原件核对，继续下一批。

起点main/origin/main dd3f83f9dffdf8a33dbdd4b213a68f72a0366b5a。上一批真实报价8精确Sol/HTTP200/EOF、7逻辑done，实际三工作表27/28/24单元格、原报价5824.90；原生D2=12后5976.71/16，三CSV267/489/1025B候选与基线相同。修native地址输入/Dropdown名称、Tab/Enter/Space，中英切换保留编辑。11文件34ZIP成员2292196B/ZIP1106744B+两JPG；正常push62585→727609/0，独立16468→2c37d1/0，远端/upstream/HEAD一致0/0/index空，用户178状态与五索引原bytes保持。第一次独立2dcdc9实际1：预推复核覆盖了已归档的production-message-verify.log；保留覆盖后日志和失败原件，从既有Git归档恢复原不可变日志，后续检查改写latest专用日志，产品和原DB/消息未变。不得把第一次失败改记成功。最新安全verify-originals.py在spreadsheet-quote-edit，禁止在下一HEAD运行它的verify-delivery.py。

已读TimelineArtifact.tsx、artifact-timeline.ts、ArtifactFrame、共享发布guidance/schema、07架构6684–6723；全仓rg路径/调用检索确认唯一TimelineArtifact→vis-timeline Timeline和唯一artifactTimelineItems投影。已有12组上限并未声明：schema当前允许足够多组与项，native options maxHeight520/autoResizefalse/stacktrue，rangechanged/ResizeObserver redraw，默认未声明verticalScroll；此为线索，未据此宣称缺陷。导航按开始时间稳定排序，native setSelection/focus，详情目前content+日期。时区由当前Intl与Moment同源，不改作者时间戳。读到artifact-timeline.test.ts是数据投影和真实子进程时区正向契约，没有DOM/组件/源码文案断言；timeline-order fixture服务真实消息排序，均非本批UI自动化，不删除或运行无关检查。

验收输入为明确合成的12小组×3项=36项CSV3121B：每组2026-12-07T09:00:00+08:00至17:00实施range，12月8日10点审阅point、12月9日10点交接point；标题在组间重复以核对组身份，原id/group/时间必须保留。不创建或执行真实任务、不修改输入、不上传外部、不发送消息。真实Sol自然读取/发布timeline，用原生鼠标与键盘验收全部组的可见性、选择、缩放、Fit all、展开和当前时区；优先核对后排组。不是仅fixture：完整生产模型/Tool/checker/持久化及真实页面。

## 调查与实施前方案

先运行隔离开发/recovered服务/ui，完整复制授权auth+models，分别验证凭据、catalog精确模型和实际流式请求，绝不公开内容。本人原生持续目标提交业务，生产流结束后保存真实publisher input/persisted payload，逐项与CSV核对。页面实际点击、Tab/Home/End/方向选择、缩放/适配和滚动，截图本人查看。若无缺陷不预设修复；任何拟改动必须先补充可观察现象/触发/数据控制流根因/旧路径原因/全调用与契约/数据/测试/文档/风险，再实施，不能只加记录冒充产品交付。若出现调度/队列/唤醒/并发/终态问题立即按共享机制全入口/轮次/恢复/串并行/多项目横审。

业务完成先observer stop并join实际0、确认服务仍ready，再服务stop/join实际0，成对凭据退休、源bytes保持；92表等以实际冻结值为准，完整消息和四traces只冻结一次。需要候选则复制原DB到新0模型服务，保留原业务事实。任何UI修改后必须真实候选再次操作截图；非UI改动补聚焦正向测试。types/Nodebuild/i18n/docs与范围检查不替代视觉验收。证据白名单不含credentials/catalog/DB/全私有请求或消息，索引只stage本批行。版本/schema不预设改动，不发布Release。

## 实施前根因与影响定案：同名同时间事件的分组身份

真实55912/Chrome241807235已自然Goal complete：6精确Sol物理请求（含预检2）全部流式；read/publish/update_goal真实tool完成。实际publisher/persisted12groups/36items及原生CSV2784B逐项与输入核对，id/content/group/kind/start/end原字符串一致。原输入3121B含Windows换行形成的空行，因此read显示74行，CSV真实36条；保留输入原字节，不重写历史。Observer17011→5b1b43/0 while service health200，再runtime82204→cb9343/0，成对权威退休且源字节保持；92表/26文件211430B/2sessions7条完整生产消息与四traces一次冻结de2262。

可观察现象：原生Home正确定位01实施，End正确定位12交接，Left正确转到11交接；两张本人截图baseline-last-group-detail.jpg与baseline-previous-group-detail.jpg显示高亮所在行发生变化，但下方status都只有“交接 2026年12月9日 GMT+8 10:00:00”，AX详情也完全相同。用户只看详情或读其状态时无法辨别正在读哪个小组。不是源数据遗漏，12组标签与每条item.group在真实持久payload和CSV中完整；不是native选择失败，截图显示12→11高亮与原生焦点。直接触发是不同组共享同标题和时间（真实排期常见）。

数据/控制流根因：唯一TimelineArtifact从native getSelection派生selectedID，再从真实payload.items派生selected；现有detail仅投影content/start/end，丢掉同一个item的group→groups.label关联。旧路径已处理typed point/range、fit/focus、时间本地化和键盘导航，但没有将分组身份投影到这个详情。全部Timeline入口（对话、展开、项目预览）共享该组件，鼠标与键盘共享syncSelection；全仓检索无另一详情owner或现成selectedGroup实现。已有messages.css详情flex-wrap能够承载作者组名。CSV本身已经保留group id，不修改导出或增加平行事实源。

影响限于有声明分组的选中事件详情和status身份；未分组条目保持原契约。作者group label按原文展示，不翻译、拼造或改写事件content；当前产品标题/按钮/时区仍用原语言体系。无DB/schema/版本/API/Tool/模型/prompt/配置变化，非UI测试不受影响；无调度/队列/恢复/并发异常，相关横向调度审计不适用。背景项不新增选择能力，native时区/序列/viewport继续拥有真实状态。未因滚轮试验无位移就宣称首组不可达：Home已实证首组可达；本批不改wheel/verticalScroll或增加host手势。

方案：直接由selected()?.group在现有payload.groups查出真实group，在原status strong标题内显示“组名 · 原事件标题”。不新增状态、缓存、DOM后处理、合成消息或host路由；正常无group不加占位。只改TimelineArtifact与07架构。候选必须对同一冻结原件End→Left实际显示第12→第11组，Home范围日期正确，鼠标选择共享结果；缩放/Fit all/中英切换保持选择并原文组名不变，当前事件日期跟产品语言变化；再次原生CSV与原件一致。本人截图复核，UI types/Nodebuild/i18n/docs；不创建或运行UI自动化。官方vis-timeline文档 https://visjs.github.io/vis-timeline/docs/timeline/ 及锁定8.5.4源码核对native setSelection/focus已有纵向与时间定位，verticalScroll是另一个原生可选能力，本修复不替代它。

## 追加根因审计：双时间轴的 orientation 错配

第一次候选57156/Chrome241807239对分组身份修复正向通过：End详情第12、Left第11，真实鼠标点09交接显示第09。同一页面继续Home时详情已成第01实施09–17，但截图candidate-first-group-range.jpg和稍后candidate-first-group-settled.jpg都只看到第03–12行，没有首组高亮；再次Home才出现01高亮（candidate-repeat-home.jpg）。因此不是只截动画首帧，也不将正确详情误当正确图定位。第一次候选退出78363→3993d6/0，0模型，无资源投影，完整保留失败与重复成功截图，原业务不重开。

横审全部生产入口：全仓只有TimelineArtifact导入/构造Timeline与调用focus，artifact-timeline只有类型和数据投影；同一组件服务对话/展开/项目预览，point与range同路径，背景不参与选择；原业务6物理/5逻辑done、真实Task列表空、Goal自然完成、observer/service先后实际0，恢复候选0请求。这是浏览器native布局/动画与尺寸重绘，不涉及Task/Mission/Session执行轮次、队列、唤醒、重试、重启或多项目隔离的生产编排；没有以“偶发”降级，原截图稳定失败与源码契约直接审计。

直接配置根因是组件将orientation写成字符串both，目的是双时间轴；官方文档明确字符串会同时用于axis和item，而item公开值仅top/bottom。锁定8.5.4 Core.setOptions确实把both同时赋两者；Core._updateScrollTop在orientation.item!=top时，内容高度变化会按底部锚点修正scrollTop。原native focus动画在时间窗改变/point与range虚拟项重绘期间调用_setScrollTop；rangechanged和ResizeObserver走同一native redraw，底部锚点随后能重新移动组位置。native最终focus校正还要求itemTop变化，不能覆盖同位置目标被底部锚点移开的情形。第二次Home在同一稳定时间窗能成功，符合这条布局控制流；具体每帧私有坐标未注入探针，最后一段因果为源码与真实重现支持的推断，最终候选必须实测排除。

旧typed投影与group label均没改orientation，因此不能根治。最小方案是使用native明确配置对象orientation={axis:both,item:top}：保留双轴，使用与从首组开始阅读/原生focus一致的顶部锚定，消除错误的item=both与底部高度补偿；沿用native focus/动画/边界，不加host重试、timer、第二滚动状态或禁用动画绕行，不改依赖包。公开payload/时间戳/分组顺序/导出/数据/模型/后端契约保持，纯UI无需非UI测试。影响全部共享Timeline的条目堆叠向顶部对齐，须正向复核首次Home/End切换、point→range、Fit/zoom、鼠标与中英；未分组/背景专门场景未实测需明确限制。首次候选不是最终通过版，保留其types30890/0、build72682/0和所有证据，最终构建另存final-ui，不覆盖candidate-ui。

## 最终候选与范围结论

最终62469/Chrome241807243使用同一原件0模型：End→Left详情从第12到第11，截图高亮11且带组名；鼠标选09交接后第一次Home，final-first-home.jpg立即出现第01实施高亮、顶部01小组与09–17详情，解决此前重复Home才显示的现象。放大/缩小改变轴刻度且保持01选择，适应全部恢复7–9日时间范围与双轴。切英语后组名/事件作者原文不变、详情Dec 7 9:00 AM–5:00 PM GMT+8，工具条/轴日期跟界面语言，原选择与视窗保留，再恢复简体中文。原生下载“合成项目排期｜12小组、36项 (1).csv”2784B，和第一次CSV逐字节一致、36条逐项核对全部id/content/group/start/end。final-view原exec23007→e9de84/0，无额外模型、无资源投影，原授权副本早已退休。

types6650→f4b946/0，Node Vite35007→490ae9/0（1m3s/full final-build.log）；初版types30890/0、build72682/0（59.76s），i18ne1ca8d/0（2语言3526键）保留。原件核对包含92表全部行、26文件211430B、2sessions7完整生产消息、原project Git与四trace，继续调用上一批安全保护链。私人checker首次a2c67b实际1因错误丢掉真实publisher顶层presentation={height:720}；按真实root字段+content展平契约修正，再跑原核对，不修改原件或回填预期。最初一次apply_patch架构上下文不匹配、写入前退出，读确切行后分别成功；失败原件均保留，不改记首次成功。

当前范围完成的是分组详情身份与原生聚焦的顶部锚定。Windows Chrome已实测；未实测语音读屏、其它平台、独立未分组/纯背景payload、所有36项逐一键盘经过，不作额外通过声明。另一个真实发现保留为下一批：baseline-expanded-groups.jpg与final-fit-all.jpg/English图都能看到右端“交接”标签部分裁切；本批没有宣称Fit all全部标签可读，该独立边界计算需后续根因分析，不扩大到本批两个已验证修复。应用上传权限仍未验收，不属于本批。最终索引/证据/文档检查后范围提交、fresh fetch普通merge、全部pending归属与原件检查、正常hook push及独立远端/用户178状态/五索引bytes核对，继续下一批，不发布版本。

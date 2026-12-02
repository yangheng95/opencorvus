# 网络图画布尺寸与自动适配意图

## Recall

用户要求本人持续分批迭代到明确停止，不用子agent、委派、新聊天/分支/工作树。精确openai/gpt-6.1-sol全部流式、现有凭据与完整模型目录成对授权且请求不限；先调查根因/影响并落spec，再有证据修复、真实桌面交互和截图本人复核、非UI（User Interface，用户界面）聚焦正向测试，清晰提交、新拉取普通合并、正常push原exec实际0及独立确认后下一批。禁止UI自动化、源码文案/DOM（Document Object Model，文档对象模型）/组件/快照/Playwright/截图像素断言，禁止发布/tag/PR。只操作自有服务与页面，不动用户正在用的进程和窗口。

起点main/origin/main 547deaa4c132cfa01eb43c577199cda4b487aa35。上一批真实12源模块导入调查、20边CoSE（Compound Spring Embedder，复合弹簧嵌入布局）及20节点树，补齐网络搜索计数和零命中中英反馈。原push97663→e3efa7/0、独立28079→6f6cca/0，13文件57证据ZIP成员1772021B/ZIP1083119B，远端/上游/HEAD0/0/index空、用户178状态/五索引原bytes保持。首版翻译占位符错误保留，最终13674构建和2957真实页面复验通过，不重新写作首次全过。

安全链project-network-navigation/verify-originals.py→chart-keyboard-export→全部历批原件。真实业务主ses_hyTBqf4pXE8qYZVBgeDT/预检ses_hXAgVO9oMam5e3ytJjUZ，网络art_g0VcfHzzy0044e9AMs6F/树art_g0VcfI3hc00XWWUKkmMm。20物理精确Sol流全部HTTP（Hypertext Transfer Protocol，超文本传输协议）200/EOF（End of File，流结束）、19逻辑done、0重试，未创建Task；92表/39文件212557B/21完整生产消息/项目Git/四trace/三原生JSON（JavaScript Object Notation，结构化数据格式）冻结。原runtime79564与观察者24110正常按序退出、配对权限副本退役源bytes保持。不得重开/追加/改写；新批只读DB副本、无凭据/目录投影、0模型，复用原真实任务，不用新模型自述盖住相机问题。

已读当前NetworkArtifact/唯一artifactNetworkElements、ArtifactFrame/top-layer、Map/Timeline/Candlestick/inline-vega-view尺寸所有者、07当前合同及11月27日网络/上批真实记录。全仓唯一Cytoscape owner是NetworkArtifact，唯一应用入口InteractiveArtifactPart。现有Map native resize、Timeline redraw、Candlestick显式尺寸/首适配、Vega共享View正测量/手势状态有不同公开库合同，不能用网络问题直接修改所有图。未见共享调度/队列/恢复/终态异常；若发现必须横审全部生产入口/执行轮次/正常终态/重试重启/串并行/多项目，禁止降级偶发。

继续benchmark-debug-template、computer-use技能，仅项目开发服务/ui/和自建Chrome。按批完整Recall恢复与原件核对，保留正常原exec身份，不再丢运行句柄。所有新spec/证据同步索引和声明文档检查，五索引只暂存本批行。

## 检查一：现象与原生职责调查

上批真实business-network-expanded与business-network-fit截图：展开后图仍停留左上且很小，手动适应画布后才居中利用当前空间；收回后的画布也可能保留较大相机尺度。这是明确调查线索，尚需当前547版本新基线展开→Fit→收回→再次展开和手动缩放/拖动画面复现。不能把第一过渡帧当稳定缺陷或使用像素差异断言。CoSE每次初布局可随机，不据此断言源关系或位置相等。

代码证据：Network在初始化布局/清除/显式Fit时调用native fit、搜索时native animated fit；本地ResizeObserver仅graph.resize。安装Cytoscape3.34.0的core/renderer.mjs resize只invalidateSize并emitAndNotify('resize')，不fit；同版renderer/base/load-listeners.mjs已内置ResizeObserver与原生100ms debounce调用cy.resize，宿主另有重复观察。dragpan/scrollzoom/pinchzoom只在真实用户拖动/滚轮/捏合路径产生，程序fit产生普通pan/zoom；不能把所有pan/zoom当用户手势，否则自动fit会关闭自身。

已查[官方resize合同](https://js.cytoscape.org/#cy.resize)、[fit合同](https://js.cytoscape.org/#cy.fit)及[用户/视口事件](https://js.cytoscape.org/#events)。公开resize只负责bounds，fit负责指定collection的pan/zoom；文档对任意DOM尺寸观察的旧说明与安装源码不同，以实际3.34.0内置ResizeObserver证据判断当前职责。不能照搬新文档假设一个未安装能力或加延时补偿。旧e9cb2121d修标签布局/可变节点data，547修搜索反馈，均不负责维持自动适配意图；数据/API/原JSON并未缺节点。

## 检查二：待确认方案与验收边界

只有基线复现后补完最终根因/影响和方案再改产品。方向是保留当前自动适配意图：初始/清除/显式Fit适配全图，搜索适配真实命中与邻居；真实用户缩放/拖动后保留手动相机，不能每次resize强制全图。优先使用Cytoscape原生resize与用户手势事件，移除重复尺寸观察，避免缓存第二套节点/坐标/相机、重新布局或改标签。自动范围/手动意图如果确有需要仅为一个组件瞬时阅读状态，不回写payload/DB、不建立配置面/持久镜像/LLM gate。

候选必须真实展开/收回两轮，原全12节点完整而无需每次点击Fit；搜索1匹配及邻居保持适配，零命中不冒充全图命中；真实滚轮/拖动后尺寸变化保持用户选择，显式Fit重新进入自动适配；当前双语搜索提示和完整JSON原数据保持。仅桌面CoSE实例，其他布局由同一owner审代码但不冒称逐一新原生通过。辅助类型/Node构建/i18n/docs不代替截图；UI-only改动禁自动化测试，若涉及非UI契约另做聚焦正向验证。关闭自有页/服务并原exec0，完整安全链与用户178/索引保留，范围提交/新fetch普通merge/全待推归属/正常push与独立确认后下一批。

## 已确认根因、影响与最终实施方案

新基线原9318/PID25576/61573，Chrome自建241807332已关闭；展开后另一次稳定截图仍显示完整图偏左上且极小，手动Fit后12节点利用当前空间。随后收回并把行内搜索框真实聚焦滚入可见区域，baseline-inline-after-fit清楚显示右侧孤立节点被卡片边界截断、下方多个节点被画布底部截断。不是整个页面尚未滚到目标，也不是过渡帧或源节点丢失。三目标截图均本人复核。原9318→5e2f89/0、0模型，完整receipt保留。

直接触发为同一挂载frame从行内转popover或返回后容器宽高改变；数据/控制根因是仅调用resize保留旧pan/zoom，没有保留“当前视图原本要求自动适配哪个原生集合”的阅读意图。旧初始化、搜索、按钮fit是一次性相机动作，尺寸观察只更新renderer bounds，故按钮当时能修正却下一尺寸又失效。逐次无条件fit会覆盖真实用户滚轮/拖动，不能采用。库已原生观察尺寸而宿主重复观察不提供额外合同；删掉此重复观察只影响本Network owner，其他库尺寸所有者不动。

最终方案：Network一个瞬时fittingScope为all/search/undefined，唯一表达当前自动适配范围或用户手动相机，不存第二份pan/zoom、节点/坐标或持久状态。初始/清除/显式Fit设all；新查询设search且使用原命中及边/邻居集合；空命中集合保持原相机。抽取一个当前searchContext和一个native fit入口，沿已有全图28/搜索72 padding及搜索180ms动画，删除旧分散调用。监听库resize：存在自动范围时用该集合立即native fit；监听真实dragpan/scrollzoom/pinchzoom把意图设手动，普通程序pan/zoom不改意图。显式Fit与新搜索自然重新要求自动范围。移除本地ResizeObserver及dispose分支，库destroy统一释放其原生观察/事件，不新增窗口监听/定时器/延迟/轮询/重新布局/兼容路径。

全定义/入口和原生src已核对；影响仅Network所有布局的相机自动范围、搜索/适配按钮和尺寸变化。最新匹配memo/状态、本地化文本、主题颜色、库独占data、节点位置、source/API/消息/完整导出/DB/schema/版本/凭据/模型工作流保持原事实；无非UI合同改动或新配置，不做非UI测试抽象。07公开合同新增自动与手动视角规则。UI候选必须实际验证自动展开/收回完整、搜索上下文尺寸变化、用户滚轮/拖动后仍保持局部视角、显式Fit恢复全图自动及完整原生JSON；未逐项验证者不得以code/类型/库文档代替。

## 真实候选验收与检查

原候选15243/PID5960/56892，使用当前Node构建UI和原业务只读历史副本，无凭据/模型目录投影、0新模型。本人在自建Chrome241807336实际操作并检查目标截图：初次展开自动全12节点居中；收回到行内无需Fit且完整12节点/标签落在画布内。实际滚轮有小幅缩放变化，不把文件名large或滚动参数当精确大缩放证据；随后原生背景水平拖动约250px，图明显右移，孤立节点进入画布外。直接展开仍保留局部偏移/尺度，未自动重置为全图；没有用像素/数值相机一致性断言。显式Fit后展开全12居中，收回又完整12，验证重新进入自动适配。payments查询1/12及实际邻居/边在行内和展开均自动适配；零匹配保留此前相机、全图淡化且明确显示没有匹配的节点（共12个），清除恢复全12。最终候选空搜索截图重新取得并本人复核，不依赖压缩时被截断的图片输出。

在零匹配状态通过真实下载菜单保存Python项目导入关系｜静态调查 (2).json，5143B，完整nodes/edges和metadata与原真实发布逐项相等，12/20不随搜索缩小。此文件新副本与原生下载bytes保留；此前原件不覆盖。自有标签已关闭，写入自有stop后原15243→656e8b实际exit0、0模型，未杀用户进程。基线9318→5e2f89实际0，候选和基线均保留start/receipt/原exec实际join。

聚焦辅助检查：overlay类型原69447→60cb9c/0，Node构建原6897→6e8873/0，i18n887a19/0（3529键），声明docs:a4c977/0（354操作26组）。纯UI改动未新增、修改或运行UI自动化测试；没有非UI接口/配置/持久化替代合同需要另造测试。真实视觉仅Windows桌面CoSE实例、中文当前界面；未冒称其他布局、触屏捏合、移动端、暗色和读屏逐项通过。公开合同描述同一owner的自动/手动语义，代码审查覆盖原生三种用户手势事件，触屏仅源码覆盖。

交付前运行历批完整原件保护链，核对本批两个视图0退出、原模型业务20物理/19逻辑/21消息/92表/39文件及旧导出原件。提交范围仅当前Network组件、07合同、本文/三索引和独立安全证据，不更改版本或执行发布。

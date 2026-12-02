# 多页经营例会演示文稿真实交付调查

## Recall

用户要求本人持续迭代直到明确停止，禁子agent/委派、新branch/worktree；现有凭据与完整模型目录成对授权，精确openai/gpt-6.1-sol全部流式，模型请求不限。每批先根因/影响分析并落spec再改产品；真实桌面交互、截图本人复核、聚焦正向原生测试；禁任何应用UI自动化。明确范围提交、fresh fetch普通上游merge、完整待推送归属审查、正常push原exec实际0及独立远端/原件/用户状态复核，再下一批。

起点main/origin/main 27e4cdcbc7493260c987a17e2b6e8e231d8140b6，用户178状态/五索引原bytes保持。上批已交付Word原生标题目录layout@4和PDF同页导航根因修复，真实28精确Sol流全部HTTP200/EOF、26逻辑done、2会话29完整消息、92表51文件冻结一次；原runtime79438/observer83413均0，baseline/candidate两个0模型viewer正常join、34/18资源精确核对清理。14文件normal push63173→6e1d60/0，独立26566→a4db34/0，remote/upstream/HEAD相同0/0/index空，66ZIP成员5411752B/ZIP3870645B+两直接截图同源。新安全全历史入口为该批verify-originals.py，不能再跑旧verify-delivery约束新HEAD。

上传因扩展file URL权限未验收，未改变权限或绕行；本批沿已授权项目文件工作流。模型侧浏览器未绑定由本人承担网页点击验收，任务要求明确区分源内容检查和本人桌面观察，避免将模型不能点击变成假通过。原有Gmail/用户窗口不操作。

已读唯一presentation.ts typed原生author，04当前profile/notes/收据/完整PNG合同、work-artifacts/references/office-presentation.md，当前PresentationArtifact.tsx的Reveal页序/焦点条件/讲者备注与本地化路径。实际profile只author新PPTX text/shape/picture/chart，不声明旧PPTX编辑或原生表格，故从同一真实Word整理四页新演示，用原生可编辑元素及必要图表，不要求不存在的PPTX原生table作者能力。备注取最终真实PPTX，不给deliver第二份备注。现前端使用上一批已验证独立candidate-ui原目录，禁止修改旧验收构建。

## 初始调查和验收方案（未改产品）

输入为上一真实业务交付并本人下载的10149B经营简报Word原件，六张原生表、12订单/4退款/6商品、三页。销售/退款/净额19962.50/2454.99/17507.51，区域净额5775.80/6049.04/1062.67/4620，六异常订单及净额非利润/日期币种未知等口径以实际原文为准，不用模型自述替代。四页依次经营概览、四区域、六异常、数量与口径；真实原件检查/校验/全部新PNG审阅后正式交付，并写outputs/经营例会简报.pptx。本人操作实际页面逐页/首尾/键盘/讲者备注和原件下载，截图人工核对并独立解包原生文本/图表数据与notes；不声称Microsoft PowerPoint像素一致。

隔离runtime必须同时复制auth/catalog，分别验证有效凭据、目标模型投影和实际精确Sol流，再真实页面提交。物理失败/自修复/原工具错误如实保留，HTTP200源reader EOF和持久逻辑done/真实retry生命周期分开检查。只预检和单主会话，无委派。原件/全部92表行/文件清单字节/完整消息/trace/Git/原生下载最终一次冻结，并串接全历史保护。

先调查内容可用性、原生校验和桌面交互，不预设缺陷；发现问题先审定义/全部调用/同语义与旧决策，补充现象/触发/控制数据流根因/旧路径未根治/契约数据测试文档交付风险后才实施。无调度或schema变更预期，若出现队列/唤醒/恢复/终态异常必须立即横向审计全部生产入口及执行轮次/正常终态/重试重启/串并行/多项目。不会只写验收记录当产品改进；通过场景只作为事实，继续寻找有证据可修复的问题。

## 原始业务事实与根因/影响分析（产品修改前）

59263/ui原生Chrome241807103在本批明确项目提交目标，主会话ses_hiCxGn3lFfMu9GEDcqG7，精确Sol UI已显示。已产出25182B四页原生PPTX；独立解包得每页14/13/17/10个原生可编辑shape，0个picture、无图表（任务为可选），四原生notesSlide存在。原生结构/排版检查0错误、0提示；四张实际1280×720新PNG本人全部查看，金额/区域/六订单/口径完整可读，第六订单折扣两行正常留在空间内，不当裁切缺陷。模型正式交付并保存同一outputs原件，原Word未改；目标自然complete。原件与Markdown本人从真实菜单下载，待正式URL/notes独立核对和最终冻结。

真实Chrome241807127已查看四页、逐页对应备注、方向键、G→4、跳页后继续Left、ShiftLeft回首页、中文快捷键帮助及Escape关闭。这些正常事实保留。G确认后AX焦点为WebArea但继续键盘有效，不能仅据焦点名猜失败。241807137全新冷页面再次展开，从header关闭按钮仅按Tab，实际焦点进入演示container；按Right仍停1/4，G也没有打开输入。完整截图business-keyboard-tab-right-before.jpg本人查看，随后鼠标点击下一页到2/4、按Left回1/4正常。直接触发是首次纯键盘Tab进入，而不是原件、页图或模型写作问题。

全仓定义/调用/旧决策审计：唯一PresentationArtifact创建Reveal实例，keyboardCondition为focused且host tabIndex=0；同时用于原生PPTX页图与语义presentation@1。实际production ESM发行物来自reveal.js@6.0.1 package exports，Focus控制器只在root pointerdown上focus，在document pointerdown离开时blur；isFocused只读该唯一state。Keyboard在focused条件且isFocused false时直接返回。因此真实DOM已得到键盘焦点，但库的唯一Focus未接入原生focusin，键盘导航被挡住。旧备注/播报/翻页验收先点击舞台或箭头后按键，未覆盖冷页面Tab进入，不是偶发或可用鼠标替代的理由。现有受管补丁仅syncSlideAccessibility，不能借类型转换访问内部控制器或加局部影子焦点状态。

影响是全部embedded演示的纯键盘进入/焦点离开/多演示隔离，非Office源或author协议。现有唯一root patchedDependencies已有reveal.js@6.0.1.patch，并同时维护source/实际ESM/CommonJS及声明；原公开API和既有播报补丁保留。不触及模型工具/消息/schema/Provider/Task或Mission调度，无持久迁移；此处是浏览器原生focus事件漏接，不是调度/队列异常。公开07现焦点归属、语言、notes、cleanup合同同步；原native数据/所有旧史保护保持。

采用[Reveal官方配置的focused键盘合同](https://revealjs.com/config/)及已安装6.0.1真实Focus/Keyboard源码。唯一修复计划是在现受管依赖补丁内将同一Focus控制器接入root focusin和document focusin，复用既有focus/blur与同一state，不更换keyboardCondition、不新建宿主focus标志、模拟pointer事件或重实现键位。现事件处理器私有命名从PointerDown调整为Interaction以覆盖两类真实事件，pointerdown仍原生沿同一路径。bind/unbind、focus/blur分别注册/退役对应监听，原destroy通过removeEventListeners→focus.unbind完整退役。源实现及实际ESM/CommonJS发行物同步，锁文件按仓库Bun patch既有流程重算真实受管包补丁身份；该不可变依赖身份不是可变源码摘要验收。先保留patch/lock原字节和差异，不升级版本、不创建平行配置。

风险/正向验收：一个页面多deck时focusin须把原deck blur、新deck focus；离开到header/composer不得仍翻旧页，G/帮助关闭后的连续键盘仍需可用。以新的隔离候选UI资源目录和0模型viewer呈现同一真实四页交付，原生Tab进入→Right/Left/End/Home、G跳页/取消、帮助及Escape、备注/鼠标翻页/进入退出逐一观察截图；已有完整源文件和最终notes/Markdown下载核对。i18n/types/Node构建及补丁正常安装检查为辅助，不写/运行应用UI自动化或源码字符串测试。仅依赖原生事件和真实页面证明行为。没有新可见控件/新本地化键，优先修复已复现键盘缺陷，范围不扩展为额外工具栏功能。


## 原观察器退役问题（原失败保留）

实际模型任务最终19精确Sol请求全部HTTP200/EOF、18持久逻辑done，原runtime32467→35f81b/0；原观察器94499→393167/1，1188个事件HTTP200实际记录。两个stop文件同时写出，服务先关闭，观察器500ms轮询尚未abort而收到ECONNRESET；原错误在显式stop之后约106ms，原日志/退出1完整保留，禁止改写为0。该observe-events.ts仅私有验收辅助，无生产调用；任务goal已自然complete，Task/Mission未创建，两个Session全部活动已done，故没有生产调度/队列/恢复异常证据。

改正收尾顺序：候选0模型viewer继续使用同一实际SSE观察器，先写observer stop并join该原执行，再关闭viewer并join。重跑实际观察器连接/读帧/有序abort/服务退役验收；不重复模型业务掩盖失败。原92表/52文件842143B/2会话20完整消息和4trace已一次冻结，原observerActualExit明确为1，最终保护要求保留该值并同时保存候选有序收尾再验证证据。原PPTX25182B和Markdown4338B已真实下载；全部最终PNG与本人审阅四PNG逐字节相同，四页最终原生备注完整出现在Markdown。


## 候选实施和桌面复核

沿唯一受管补丁给原Focus source/实际ESM/CommonJS接入同一focusin/pointerdown Interaction，现syncSlideAccessibility及类型公开合同完整保留，PresentationArtifact仍keyboardCondition:focused和唯一实例。Bun patch原prepare fdacb2/0，commit469c6a/0；Bun先准备独立root编辑目录，commit后重新安装到overlay实际store，未升级6.0.1。原patch/lock已保留，锁文件本批没有字节变化（现root补丁映射未换路径）；frozen install de46ed/0确认1720安装无更改。三个实际JS source/distribution Node语法检查0，types74303→e5968e/0、Node Vite19321→74b425/0、i18n29e848/0。没有新增UI自动化、源码字符串或DOM测试。

61064/ui为新独立candidate-ui，0模型只读viewer43280。Chrome241807145冷开同一正式四页PPTX，点击header展开后只按Tab进入舞台；Right立即到2/4并截图fixed-keyboard-tab-right-page2.jpg本人查看。G→4确认后Left到3，Home/End分别1/4，Tab真实离开舞台到写入文件按钮后Left仍是4；ShiftTab返回上一页控件后Left到3，帮助/快捷键及Escape、G取消回原3均实际操作。G取消时原native popover随后回内联画面，已保留截图，不声称始终留在展开模式；重新开启备注/展开后Tab→Right仍可到第4页，备注完整并保持页序。实际鼠标、原目录/语言、备注和页图没有第二实现。多deck同页面转换只做共享Focus代码归属审计，未伪称本批做了两个deck的原生交互；实际屏幕阅读器语音和PowerPoint桌面像素一致未验。

本人从候选菜单再次实际下载经营例会简报 (1).pptx，与正式source和原outputs同一25182B。独立原生检查7ab095/0将Word原四区域各三金额列与PPTX实际整列顺序核对，六异常订单ID及三金额列逐列对应；每页原生可编辑shape数14/13/17/10，四个notesSlide真实body全文等于最终deliver.notes，并完整出现在4338B实际Markdown下载。原PNG与正式最终四图一致；原Word输入10149B保持。纯UI修复没有重新生成模型文件或回写冻结会话。

候选SSE观察器48077在源服务仍ready时按显式stop先join57cb43/0，HTTP200/32真实事件；随后才停viewer，原43280→9752dc/0、0模型。18规范资源副本在验证绝对共同附件根/独立owned namespace及全部同源字节后精确清理。原观察器94499实际1及106ms关闭竞态和修正后的0/0有序收尾并列保留，未重跑模型业务遮蔽失败。最新原件保护从本批92表/52文件/两会话20完整消息/原trace与三实际下载开始，并调用上批27e4完整历史链。

## 交付材料

[原始文件、前后截图及完整证据清单](../../artifacts/2026-12-02-presentation-business-handoff/README.md)。后续文档检查、全历史保护、范围暂存/提交、fresh上游普通合并、完整待推送归属与normal push原exec/独立远端结果按既有交付流程记录。

全历史保护原62546→3f854c/0，本批92表/52文件842143B/2会话20完整消息/三实际原下载及上批完整链保持，原observer1和候选0/0顺序事实均核对。文档检查2aa582/0（354 operations/26 groups）；证据55成员3340484B/ZIP2473442B及两张直接前后截图逐字节同源。

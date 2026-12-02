# 仪表盘原生适配宽度

## Recall

用户要求本人持续迭代直到明确停止，不使用子agent/委派、不创建额外分支或工作树。精确openai/gpt-6.1-sol全部流式，现有auth与完整models成对授权，请求无限制。先完成根因/影响并落spec，再实施；UI只真实桌面交互/截图本人复核，禁UI自动化，非UI变更聚焦正向测试。范围提交、fresh fetch普通merge、完整pending归属检查、正常hook push原exec0、独立远端/上游/HEAD及工作区/原件核对，然后下一批；不能只写记录。

起点main/origin/main 35564c292e4309a24fbea5004ec7f1b449b61e3b。上一批严格空字符串筛选项显示本地化空文本，原value不变；13文件36ZIP成员1482054B/ZIP1029354B+两JPG，push24399→5845b0/0，独立23448→f75c3c/0、远端/上游/HEAD0/0/index空，用户178状态和五索引原bytes保持。源工单业务8精确Sol物理HTTP200EOF/7逻辑done、无重试、无委派，主ses_hby8h7CGYtpcX8LeXkhS，Dashboard art_g0Vcez49800w1c9q2sli、Table art_g0Vcez7oa00vXzIS3Qem，同轮发布真实12行/167incoming/126resolved，空队列4行/26incoming/6resolved。92表28文件210201B/两sessions9完整消息/Git/四trace与四份原生下载冻结；最新安全链dashboard-empty-category/verify-originals.py。禁止重开原业务或下一HEAD重跑旧verify-delivery。

源服务49759→fde0db/0，observer74268→885e89/0且先退出/当时health200；成对权限副本退役、原auth/models bytes保持。源root opencorvus-test-run-26x3VA/runner-27644-btZTEg/dashboard-empty-category-business。上一批候选72336→4cd962/0、0请求。新批时区已跨2026-12-03，私有只读viewer准备目录原02日期的唯一helper已经精确rename到03，不涉及用户目录或产品双源。

## 检查一：根因、影响和实施前方案

可观察现象来自上一批本人实际基线/候选截图：同一半宽Dashboard中，分类轴三根柱只占一小条，右侧有长图例但卡片还留多余空白；时间图也没有用满可用横宽。真实API的两view是普通unit bar，未声明width/height，数据/聚合和色域正确，不能归因于模型算错、空类别或数据丢失。作者空轴/图例标签属于原规格，当前不改写。

全仓检索createInlineVegaView、DashboardView、ChartArtifact、尺寸常量与样式；只有Chart与Dashboard共用该原生生命周期。Dashboard.measure取parent.clientWidth，上限1600，再减固定VEGA_AXIS_AND_ACTIONS_WIDTH128，下限240。共享inline-vega-view对于unit/layer使用autosize fit/contains padding并设measured.width，resize再次给同一View.width。Vega fit已经为轴/图例/标题缩小plot；宿主再预扣128形成重复预留。host真实CSS只有左右--ui-gap-2xl各20px×scale，当前没有依据让128代表其内边距。独立Chart已经按getComputedStyle(host)减真实左右padding，采用同一成熟尺寸契约。所有已声明尺寸/复合视图选择仍由共享owner管理，不需要增加另一个原生View或修改作者规格。

已读Dashboard/Chart/inline-vega-view、messages.css两处、design-language token、生产schema与07原生View布局合同；历史65d0bfc98已含固定128和fit，b72c9e98e/afc3b1bcf沿用布局/配置，11月27相关记录解决高度与复合图尺寸，不根治此固定扣宽。128最初的具体设计理由未知，不能凭常量名称当证据。实际依赖从vega-embed真实解析（56678c/0）：Vega6.3.1/Vega-Lite6.4.3/Embed7.1.0；首次从workspace直接解析transitive Vega失败，已改为正确依赖所有者解析，非产品依赖故障。权威[Vega-Lite尺寸文档](https://vega.github.io/vega-lite/docs/size.html)明确fit包含轴/图例/标题，contains padding指总意图尺寸；本方案不使用文档新增Vega6.4原生container响应能力，保留当前手动View.resize生命周期。

方案：只改Dashboard.measure，用现有Chart相同原生getComputedStyle(host)从实际container宽度扣当前左右CSS padding，上限1600/下限240沿用；删除固定128旧补偿，私有MIN常量名称明确指View总宽。height260、显式作者尺寸、composed规格、SharedView/ResizeObserver、filter/current scalar/状态、导出和主题/语言均保留原owner，更新07公开测量合同。没有新依赖、接口、后端、schema/迁移/SDK、配置/版本变更；纯UI无需仿实现单测，也不新增/运行UI自动化。删除旧128属于本修复必要替换，不扩大无关清理。

风险：作者超长图例本身仍可能占用大部分区域，原生fit不是任意标签排版保证；240下限在极窄列会保留现有横向阅读，不扩展移动验收；1600上限与作者显式尺寸当前语义不变。需要真实普通桌面行内两列和展开视图，实际滤空队列/华东/清除、缩放或面板尺寸变化、中英文、原生SVG/PNG导出可读性本人截图复核。另做原CSV/JSON及全DB/消息/文件链保持核对；不得用源码/DOM/像素断言冒充视觉。先开成功构建的原只读基线、再实现候选；原业务不追加，0模型、无权限目录。

## 检查二：真实页面与交付

专用dev server读取原完成DB副本，原source项目只读、无auth/models、不执行新目标。本人实际展开/关闭/筛选并截图；任何未完成项据实标记。若出现调度/恢复/并发异常，立即按AGENTS横审全部生产入口/轮次/终态/重试/恢复/串并行/多项目，不以单场景降级。目前没有此类异常证据。候选原exec退出0、保护链和types/Node build/i18n/docs完成，范围提交/普通同步/推送并独立确认后下一批。

新基线70623/Chrome241807275/65502本人实际展开Dashboard，拍baseline-expanded.jpg；关闭后实际滚动拍baseline-inline.jpg，行内3根柱只占细条，长图例和右侧多余空间同时可见。原12行/167/126/94/47/26数字与原作者标签保持。基线原exec70623→c83707/0、0模型、无资源投影。问题在同一真实发表内容从宽视图回到行内仍存在，不是原初始动画帧或原业务未结算；随后才开始产品实现。

## 实际候选与验证

候选仅Dashboard按实际CSS padding测宽、删除固定128、MIN私有名改为VIEW，07同步4行。types28970→af8716/0，Node build61986→90ea01/0（58.56s完整日志），i18n7757b2/0、docs54d65a/0；未运行或新增UI自动化。新只读候选79313/Chrome241807279/61134：原Dashboard展开后两图明显使用更多横宽，原生SVG/PNG菜单实际下载；关闭回行内三柱可分辨，日期图横宽同步增大。空queue End/Enter实际4/12、26incoming、每日resolved3/2/1/0；华东交集1/12、5/0；Clear恢复12/12及全量指标。作者原空类目轴/图例不改写，仍以空白记录真实值。

通过真实View→缩放滑块键盘100→110%，关闭后本人拍照检查两图与可读文字，随后同控件110→100%；通过View菜单切英文后图原生重绘正常、作者标签和原数保持，再恢复简中。英文切换首个动画/旧菜单帧单独留candidate-english-first-frame.jpg，稳定candidate-english.jpg用于验收。候选原exec79313→7aa7ae/0、0请求，无资源投影，独立tab关闭。

实际下载visualization(14).svg11022B、visualization(6).png16640B；当前查看器直接打开SVG报不支持（未伪称成功），本地已有PyMuPDF1.28.2将同一下载原件渲染为native-svg-review.png用于人工查看（a938bb/0），无UI渲染/像素断言、无改写SVG或图数据。本人已实际查看原生PNG及SVG渲染，三柱/轴/图例文字可读；两者原图472×260，MuPDF字体/网格表现与浏览器有差异，不能当像素一致证据。20份既有visualization下载在开始前完整byte备份并加入保护，未覆盖或删除任何原文件。原CSV/JSON和全DB/消息/文件/trace由上一批安全链完整核对。

限制：Windows普通桌面两个unit views；未另外实测author explicit width/step/facet/多视图、超长legend、极窄列、独立Chart、暗色主题或其他系统。共享库/作者规格/导出代码未改，不能把类型通过冒充这些视觉实例全通过。导出菜单视觉标题正确，但本次AX结果的两个link只显示URL；真正可访问名称及库投影尚待下一批调查，不在本批私自扩大原生菜单协议。未发现调度/恢复/终态异常。独立原件核对和交付仍需完成。

原件保护95073→31ec17/0：两个viewer原exec0/0请求、8Sol原业务及全部历史92表/消息/文件/trace链保持，两个新原生导出bytes与下载一致，20份既有导出逐字节保护。白名单29成员1388552B/ZIP938188B，11文件范围，前后图为真实行内截图；根/月/产物索引只暂存HEAD加本批一行，用户原bytes保留。最终docs和暂存diff check466d70/0。后续提交、fresh fetch普通merge/pending归属核对、正常hook push原exec0与独立远端/上游/HEAD0/0/index空/用户178状态核对结果留私有delivery-result；尚未推送时不宣称交付。完成后继续原生导出无障碍名称调查。

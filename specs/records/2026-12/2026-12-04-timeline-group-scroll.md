# 受限高度时间线的分组滚动

## Recall

用户要求持续批次迭代至明确停止，本人独立工作，不使用子agent。现有配对凭据和完整模型目录已授权，精确openai/gpt-6.1-sol全部流式、请求不限。先根因/影响落盘，再修改、真实桌面交互与本人截图复核、聚焦正向非UI检查、范围提交、fresh fetch普通upstream合并、完整待推送归属审查、正常hook push并join原exec真实退出，再独立远端和用户改动核对。禁止UI自动化、额外分支/工作树、凭据入文档日志、发布Release。

起点main/origin/main 241880b419a7dde044e03340f47fd88d275d97f2：前批修native隐藏redraw先重测后可见性保护的顺序，Bun受管patch保持两个生产bundle单源；真实同一18项长标签在三次下载/Escape和中英界面分层，Home/End/缩放/跨项目返回通过；三3906B CSV与原canonical导出全bytes相同。10文件/57ZIP成员2818144B原始2037184B ZIP，原保护53429→98835b/0，正常push36890→f3ca4e实际0，4d3d24远端/upstream/HEAD同值0/0/index空/171用户删除/五索引bytes保持、178状态。两个前批遗留和本批两自有Chrome均原生关闭、原PID消失，全部服务正常退出。原证据和失败回执不改写。

真实源仍为timeline-reading-return冻结原自然Work ses_hmNg7lHbRkyJs4xAZFye、art_g0VcoG0Bk00as4vcKRic；6精确Sol流200/EOF、4逻辑done、2sessions6完整消息、92表80文件266448B/2Git/4trace冻结一次，原服务23691→b2ffb5/0、配对权威退休且源bytes保持。不得重开/追加/重冻。当前无需新增模型任务，同一真实产物足以比较UI；新只读副本不带auth/catalog、0调用，不将预期模型不可用报为bug。

已读前批完整Recall与真实截图、12-02分组定位记录、唯一TimelineArtifact/InteractiveArtifactPart调用、artifact-timeline数据投影、实际CSS、07-panel当前合同、纯数据时区测试和生产schema。全仓生产仅一Timeline构造，共用grouped/ungrouped options；schema允许200组/20000项，无五组产品限制。现有测试为纯数据/时区和retired reader存储，检索到的timeline-order fixture服务消息排序，未发现本触及范围UI自动化，不运行无关测试。

## 现象、根因与影响（实施前）

前批候选真实Fit all的expanded与inline稳定截图只显示前五个堆叠长标签组；06在18项真实payload、CSV及End缩到末点后六组截图中均完整，因此排除模型遗漏或持久数据截断。滚轮位于center时改变时间比例；标签栏向上拖动没有使末组出现。不是重叠修复失败，显示的review/handoff仍分层。本批不据单个手势宣称全部途径不可达：锁定native Core._onDrag确实实现center纵向pan，之前没有在该区域验证该手势。问题是高度上限下缺少显式纵向滚动入口，常规滚轮仍缩放，对多组内容的浏览不清楚。

唯一产品options minHeight280/maxHeight520、stacktrue、未声明verticalScroll/zoomKey。Core默认未开纵向滚动，group侧栏没有vis-vertical-scroll；center滚轮触发Range zoom，无法自然按列表方式浏览后排组。Core原生verticalScroll会添加并同步组栏真实scrollbar，维护唯一scrollTop、计算可行范围、同步center transform和标签；Core onMouseWheel与Range _onMouseWheel都处理滚轮，若只开verticalScroll且zoomKey为空，两个处理器仍可能同时改变纵向位置与时间比例。故必须使用同一native zoomKey把两种用户操作分开，而非单开选项制造另一冲突。

官方文档 https://visjs.github.io/vis-timeline/docs/timeline/ 已核对：maxHeight限制高度，verticalScroll提供组列表侧栏滚动，zoomKey为原生缩放修饰键。锁定8.5.4源码进一步确认Core在zoomKey按下时退出滚动，Range在未按修饰键时退出缩放，两者共用当前options；选择Ctrl后普通滚轮只滚动组，Ctrl+滚轮才缩放，现有放大/缩小/适应全部按钮继续原生调用。没有自定义wheel监听、第二scrollTop、DOM后处理或尺寸算法。

旧路径未根治原因：分组详情修复只投影作者group label以区分同名项；orientation修稳定聚焦；Point宽度修Fit边界；retired reader保存只处理跨项目窗口/选择；隐藏redraw修不可见测量。它们均未提供高度上限下的常规滚动交互。原生focus可按键定位某项，但会改变当前时间窗，不能替代保持时间范围的分组浏览。

影响面为全部Timeline共用读者、长内容堆叠/大量组/未分组溢出，inline与expanded同实例，当前中英提示和无障碍描述须同步解释滚动/缩放。真实数据投影、schema/API/工具/模型/prompt、任务调度/队列/执行轮次/恢复/并发/终态、DB/迁移、权限、版本/发布都不改变；无此类异常线索，横向调度审计不适用。不新增配置偏好或缓存，不另建实现。retired store继续只保存已声明的时间窗/选择；不扩展未经需求证明的跨项目纵向像素状态。

## 方案与验收

在唯一native options增加verticalScroll:true、zoomKey:'ctrlKey'，保持现有高度、orientation、stack、managed patch、rangechanged和ResizeObserver。当前同一keyboard_hint中英同步说明滚轮浏览、Ctrl+滚轮缩放及原有首末/左右键；无新字符串key或状态。当前panel公开合同补充同一原生所有权。

使用上批已本人截图的241880构建作为真实baseline证据，不重开旧实例；新候选只复制冻结真实源DB并投影自有目录/附件namespace，正常开发/recovered /ui入口，Node构建，独立官方Chrome专用profile。本人点击适应全部，实际滚轮浏览到06并点击06-review/06-handoff详情，在同一宽日期窗观察，回滚到01；展开/收起、放大/缩小/适配、Home/End、项目返回、中英语言和下载/Escape均本人查看目标截图。Ctrl+滚轮若原生工具未提供可保持修饰键的接口不伪造已测；按钮缩放和普通滚轮真实检查仍必须完成。新原生CSV须全bytes与3906B canonical一致。

本改动纯UI交互，不增加/运行任何UI自动化、源码/DOM/组件/截图断言。运行现有四例纯数据时区正向测试，以及types/Node build/i18n/renderer/docs，前者只证明数据合同、后者只证明交付，不冒称视觉验收。新实例原生关闭自有窗口、正常stop并join原exec、0请求/公开88目录资格、完整原件保护，白名单证据不得含auth/models/DB/全私有消息/原始流/profile/完整AX。索引仅stage本批追加行，原五索引与171删除保持。先前原件冻结一次，不用无效源码摘要门槛。

本方案与影响分析在产品编辑前落盘；尚未实施或验收。

## 实施与真实桌面验收

唯一Timeline options启用verticalScroll并声明ctrlKey缩放；不改现有native测量/堆叠/fit/focus/retired store或受管patch。中英同一提示key更新并连接原aria-describedby，panel合同同步。首次typecheck因推断zoomKey为string失败（89902→a37113实际2）；显式保留ctrlKey字面量类型后原检查重跑68340→8f8484实际0。类型限定不改变运行时配置，没有靠旧协议或另一实现兼容。

Node生产构建19813→831d11实际0、1m14秒，复制真实dist-vite后用开发/recovered /ui入口正常启动60485/P17548/54715。独立官方Chrome PID41640/窗口47254262/专用profile与准确URL已核对。初次Raise报告缓存状态不可用，截图看见用户远程应用局部遮挡（未保存），仅点击自有Chrome标题栏最大化后正常，没有关闭/移动用户窗口。没有重开原服务或编辑原作者payload。

本人实际展开/Fit all，滚轮在center向下320像素：第六组review/handoff完整出现、时间轴仍为原Fit范围，截图candidate-fit-before-scroll与candidate-wheel-sixth-visible作真实前后。分别点击06-review和06-handoff，详情准确为运维06组及原ID，时间为Dec11 10:00/Dec18 15:00 GMT+8；反向滚轮回到01组，日期范围继续保持。放大/缩小按钮改变日期比例，Fit还原，关闭按钮收起正常。

再展开、四次Tab/Home的工具响应报input_required超时；随后观察调用约293秒后kernel已重置、变量丢失。没有据工具失败重发Home或重启实例。重新getState绑定同一47254262/准确54715，实际页面已经选择01准备区间；candidate-home-recovered真实显示12月7日09–17及六组。再End实际选中06交接、一分钟视窗；Fit后下载真实CSV并Escape收起仍分层。

切换到预检项目（另一session/项目确实完成加载）、返回原项目，再设置语言为简体中文；展开后原06选择及Fit时间窗继续保留。普通滚轮又出现06组且选中高亮/本地化详情一致，candidate-zh-sixth-restored；新中文说明、控件和日期随语言，作者原文保持。第二次下载/Escape收起，外层向下看卡片底部，06审阅与交接都可见且分层；卡片center反向滚轮回到01，candidate-zh-inline-sixth/first。没有用DOM文本或几何断言代替这些本人查看的目标截图。

157a10核对两份新原生(6)/(7).csv各3906B，与原canonical真实导出全部bytes相同，18项六组原数据保持。候选复用既有6次精确Sol流自然发布结果，本批新增模型请求0；不会把复用冒称新增模型任务验收。原生工具不提供保持修饰键并滚动的primitive，本批没有实际操作Ctrl+滚轮，不宣称该手势已实测；其互斥由锁定native配置/源码合同支持，普通滚轮和按钮缩放均已真实验证。未测其它平台、移动端、语音读屏、200组压力或独立背景only数据，不扩大通过范围。

自有Chrome原生关闭后PID41640消失、settled清单原五用户窗口保持；60485→bfdc45服务实际退出0/0请求。034d09核对无凭据，公开bootstrap目录88/2004073B完全相同，源权威未复制。原五脏索引与171删除继续保留；完整原件保护、新证据归档、文档检查及Git同步随后收敛。

## 聚焦检查

focused-tests8445c4实际0（现有纯数据/时区四例四断言）；同调用i18n实际0（两语言3559键）；types修正8f8484/0；Node构建831d11/0；renderer65efc5/0。没有新增/运行任何UI自动化。只检查关联纯数据合同，未无目标全量测试；正常push hook还将运行仓库要求的交付检查。无schema/迁移/依赖/版本/发布改动。

完整原件保护72063→9c969f实际0，覆盖前批全链、原消息/数据/文件/导出、当前0请求服务和原用户窗口；文档a5aacb实际0。白名单归档128329共39成员2202310B原始/1559077B ZIP，各成员源bytes和实际ZIP CRC通过、凭据命中0；首次类型失败回执保留。仅本批产品/合同、规格证据、三索引追加行及上批两后续链接进入提交；Git最终交付以实际提交/正常push和独立检查为证。

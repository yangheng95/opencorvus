# 原生跳行重复入口一致性调查

## Recall

用户要求本人持续按批次迭代直到明确停止，不用子agent、新聊天、branch或worktree。现有成对auth.json和完整models.json目录已授权，精确openai/gpt-6.1-sol真实请求不设次数上限，全部流式。先完整根因/影响与规格再修改；用户界面（User Interface，UI）只真实桌面交互和本人原图，不新增或运行UI自动化/文档对象模型（Document Object Model，DOM）/源码文案/组件/快照/几何断言。自有范围提交，fresh fetch/普通upstream merge、完整pending审查、正常push原join与独立真实远端；不发布/tag/Release/PR。

前批d6e500b7c8434a5b83fb85355c177ff088f496f2已完整提交推送：原58668→5d6d58/0，独立96f31e确认HEAD/upstream/真实ls-remote相同、0/0、index空。8文件141新增46删除，27本人图、两真实下载/生产导出/实际Git应用与完整业务结果、Node/types/docs/frozen install及正常push检查通过。只修复原生跳行跨语言丢失/旧文案，旧搜索失效假说已排除。10实际Sol HTTP200 EOF、8logical done；旧1259+新10共1269完整消息和全表行/文件/Git/trace只读保护通过。

旧source84304/P23040/53292→bc376f/0、observer34493→db8fb8/0、空UI29469/P15932/58419→d84967/0全部退出；成对副本退休且原件保持，各仅冻结一次，117/118已关，不重开/初始化/重冻旧源。其他14/18/20/26/29/33/38/66/77/112十页不操作。上批曾误用Alt+g，已按真实Control+Alt+g纠正并完整验收，本批必须先核对真实绑定。

保留171原删除、五脏索引、三个原未跟踪目录和并行release规格工作；并行样式52cc2439101caca25c729c50d13a41a8a6193d2f已在本批开始时成为HEAD，包含button.css/changes.css/markdown.css/messages.css，保留其提交及完整原件，不混入自有差异。本批按52基线归档重建。最初旧构建资格断言失败201f24；新原数据服务61052/P7612/51284已ready，仅有2次授权预检、尚无主Work/Send，实际当前基线UI另建正常空宿主后再体验，不重启该服务。产品尚未修改。scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261207-native-line-prompt-reentry。恢复先读Recall、当前原进程/回执和未完成项，不重复启动或覆盖失败回执。

## 现象线索与实施前调查

当前前批File/Code使用的focusOrOpenLinePrompt只有一个私有定义，先查同EditorView的已有line input并focus；CodeEditor通过高优先级lineNavigationKeymap替代basicSetup直接gotoLine，toolbar亦调用它。直接DiffArtifact的MergeView只有basicSetup+现公共extensions，没有该复用keymap，因此实际Control+Alt+g仍直接运行native gotoLine。现native gotoLine每次showDialog，无类型复用；generic showDialog为当前view的dialogField追加不同panel constructor，公开getDialog(view,className)可按真实panel身份查询。已读唯一EditorView/MergeView、CodeEditor导航和File scope、shared theme、native search/view公开声明与完整实现、前批规格及snapshot-code-locations历史，尚未把源码差异当本批真实缺陷。

待真实确认：在同直接Merge侧打开跳行、保留37:4，回该侧正文再按正确快捷键，是否出现同一侧两个跳行框、第二个回当前行；File/Code作同样操作的复用对照。不能把错误快捷键、面板滚动/首帧或多个不同view各自一个窗口误报为重复。同一view的有效/非法输入、关闭/提交/取消/语言重绘与不同view/Work的隔离均在影响面；这是同步原生UI组件生命周期线索，尚未观察到Task/Mission/Session调度/队列/终态异常，不扩称执行机制故障。发现该类异常仍须按全入口共享机制横审。

若证实，优先将“同一个跳行窗口重复入口聚焦”收敛到当前native gotoLine自己：用现公开getDialog及该类型自己的class身份，复用真实原有panel输入，无第二registry/host状态；移除CodeEditor私有复用helper和冗余高优先级keymap，保留File scope绑定、当前真实命令及有效view检查。generic showDialog仍允许其他类型窗口共存，不能全局禁止多dialog。现待提交值/验证/语言、相对/百分比语法、当前文档定位/组合输入、Find、选择/滚动和模型消息均保持。此为条件方案，必须先取得本批真实图并补齐完整根因/旧路径不足/公共契约/调用点/数据/测试/交付风险后再产品修改。

## 真实体验与验收计划

新正常recovered开发/ui，基线采用完整52cc归档的正式Node构建baseline-ui，独立正常空UI宿主连接51284唯一数据来源，先全HTTP/full bytes身份资格（初次旧构建资格失败及更正见下）。仅复制已冻公开49/53行合成源码和固定业务oracle；新独立home成对移交完整授权目录、分别验证usable Provider、projected目标和实际请求精确Sol streaming。本人真实Send要求读/运行两版并自然发表Code与Diff，不复制旧数据库/消息，不代造工具结果，不让模型调用agent/Mission或安装/访问网络/改Git。

先做直接Merge重复入口真实基线与File/Code对照；确认后唯一实现、正式Node/types、正常候选/ui和本人原图复核。正向人工指标是每个真实view的已有值/验证提示在重复入口保持、下一次提交/取消正确，两侧独立、真实Work切回后新实例按其当前文档建立窗口，File工具栏/选中tab快捷键与Code入口继续正常。纯UI不新增/运行自动化测试；必要非UI变更才有聚焦正向合同。真实原生导出/实际Git应用及程序完整oracle，所有物理/逻辑结清，正常stop原join0、成对副本退休、新源只冻一次、旧1269全事实只读保护、安全证据/docs/范围commit/普通merge/push/独立远端后继续下一批。

当前尚未修改产品代码；先调查上述一个具体边界，证伪则保留排除并继续找真实可修问题。


## 基线更正与准备故障

201f24准备检查实际1：起点HEAD已是并行52cc2439101caca25c729c50d13a41a8a6193d2f，前一正式构建与它有四个真实CSS输入变化，不能把同消费者无变化断言通过。此前记录“四样式为未提交”在本批捕获时已过时，四文件已经由用户并行提交，本批保留该提交。准备失败后错误地继续启动了新数据服务61052/P7612/51284；已确认它只是当前52后端+旧冻结D6前端的数据宿主，只有2次授权真实预检，尚未创建/Send主Work，不将该前端用于当前基线视觉证明。不会为纠正准备器重启或替换既有服务，更不会重开旧冻结来源。

修正为先按完整Git52归档重建baseline-ui，以全新正常空UI宿主实际连接同一新真实数据来源，取得当前52前端完整HTTP资格后才本人Send与体验。随后改产品再独立构建候选，所有数据消息仍只有51284一份来源。后续依赖命令必须检查前置actualExit/原join，不再把失败准备器当成功继续。当前依然没有产品修改，初始源码的重复入口线索仍待真实确认。

## 实施前完整根因与影响分析

当前52cc独立baseline-ui已由原35695→791abf/0正式Node构建，原空宿主93366/P27780/56284正常ready，完整446资源32375386字节HTTP与实际构建输出相同，current-baseline-ui-qualification/0。真实Settings保存51284，Work ses_heaevFZ7pcl0yofH6NXu/prj_h6Tx7C4wECgga8S2m824由本人实际Send；截图01亲见真实用户消息和精确openai/gpt-6.1-sol。未使用数据宿主历史前端冒充当前52视觉。

可观察触发：本人在已自然发表的「数量二次定位变更」展开阅读器，Original同一实际textbox按Control+Alt+g，填37:4（图04）；再回同textbox按相同快捷键，图05亲见左侧两个Go to line面板，新面板1、旧面板37:4，右侧未打开面板。不是不同EditorView独立窗口，也不是错误Alt+g或首帧推断。Code展开相同步骤图02仅一个37:4，File工具栏打开后同文件快捷键图03仅一个41:4，已形成实际对照。模型已实际read两完整源码、bash运行并发表Code与Diff，后续仍以独立完整payload/CLI检查，不采用模型自述作验收。

控制流根因：唯一CodeEditor.tsx31私有focusOrOpenLinePrompt扫描当前view的.cm-dialog line输入，并由Prec.high的lineNavigationKeymap及公开navigation.goToLine使用；直接DiffArtifact MergeView103基本扩展只有basicSetup，原searchKeymap的gotoLine没有该私有host层。native gotoLine304每次无条件showDialog，view11257为每次调用生成新panelCtor，现dialogField开放多个panel是generic合法契约，因而单一类型重复打开也追加窗口、各自拥有独立Promise/待提交值。旧普通入口仅局部遮盖这一跨创建入口的缺口，前批d6只处理当前panel语言重绘状态，没有解决每次命令调用产生新panel，不能靠给Diff复制一份host keymap或全局禁止其他dialog修补。

全仓定义/调用/历史：已搜索gotoLine、focusOrOpenLinePrompt、goToLineBindings、lineNavigationKeymap、new EditorView/MergeView、showDialog/getDialog；已读当前锁定search6.7.1两分发模块、view6.43.14完整dialog创建/状态/关闭/重建与公开getDialog声明2261，当前07-panel规范，12-03源码定位及12-07locale决策。普通CodeEditor覆盖FileEditorPane、CodeArtifact、Notebook实际cell、ResourceTextPreview和版本全文阅读器，独立Merge两侧覆盖Diff；无第三创建入口。现触及路径未找到gotoLine UI测试，不新增/运行UI自动化。

唯一实施：native gotoLine自己使用公开getDialog(view, goToLineDialogClass)取当前view的实际native panel，聚焦已有input[name=line]并返回true；首次showDialog携带同类型class。常量只定义该类型身份，不是registry/影子状态。旧private helper、Prec import、冗余高优先级keymap及其extension同步删除，公开toolbar直接native gotoLine；goToLineBindings继续只供File选中tab的命名scope，保留parent调度其真实File导航、有效view检查和focusin可见性。公开getDialog按当前view状态查询，locale重建仍保有panel身份；两个Merge侧彼此独立，generic其他dialog继续合法。原prompt闭包是唯一待提交line/invalid所有者，复用既有input不改变其值/验证、不重造form/listener/Promise。

公共契约：gotoLine boolean返回、现快捷键、当前行默认、原parser的绝对/相对/百分比/列、输入法编辑器Enter、非法提示、input清错、提交时当前doc/selection解析、关闭与focus、Find及文档readonly/editability不改。没有接口/路由/配置/schema/持久格式/用户数据迁移、Provider/模型调用、权限或消息变化。无Task/Mission/Session occurrence调度/队列/并发/终态异常事实，generic同步UI dialog数组不等于业务队列，不触及该共享机制。新native class的可见范围仅同gotoLine panels，现CSS仍按.cm-dialog投影；风险是class拼错导致不复用、取消后复用旧panel、两view互扰或File scope退化，均用真实交互/截图覆盖。

交付/验收：先保存原patch、CodeEditor与架构全文并审查原差异，再通过成熟Bun patch生成两模块现唯一变换并正常frozen install。按当前HEAD归档候选加自有两输入、正式Node/types、正常新空/ui连接同51284唯一业务来源。本人真实重复快捷键/toolbar、有效与非法值、提交/取消后新建、左右独立、Find共存、语言重绘、Work切回、File选中tab与draft Undo；只UI改动不写自动化测试。完整自然作品payload/真实导出/实际Git应用和三条完整CLI oracle、物理logical结清、所有新原进程正常join0、paired副本退休、旧1269及新全事实保护、docs和清晰commit/普通merge/push后下一批。Notebook/ResourceTextPreview若未重入必须如实限界，不能把共享代码结论包装为新截图矩阵。

## 依赖交付与检查器更正

原Bun patch b8fc89/0，native两模块52e29e/0，仅新增当前view类型身份查询/聚焦和showDialog class；5cedd9正常patch commit0。保存生成原件后仅去三行空.bun-tag元数据，frozen-install原0c53c6/0。最初依赖身份检查误把Windows记录的CRLF与Bun正常安装LF要求整字节相等，实际两个模块逐行语义完全一致，故断言失败；这是无效的换行源码门槛，已显式移除并保存故障事实，不能作为验收/返工门槛。替换为成熟Node语法检查与正常frozen install回执，功能仍只真实页面交互。prepare候选与该误断言在同shell错误继续，原98226已cf0fa4/0完整join，未启动后续构建/服务；后续依赖命令均拆开先查物理exit。

## 类型检查依赖修正

候选原45909→11b5e2退出1，真实checker结果2：归档候选SDK按package types导出寻找dist/index.d.ts，但Git archive不含ignored dist。正式当前SDK原52316→eb729b/0已构建，root dist存在，未造成SDK tracked差异；第二轮原52373→fa4547仍2，因为归档内workspace相对导出仍指向其自己的SDK目录，不能只补根目录输出。已把该同一正式SDK构建的实际dist一次性复制到候选归档SDK位置，继续运行原类型checker的新回执；不修改tsconfig、忽略错误、造声明或加替代SDK实现。候选前端原82881→8a7c81/0已完成，实际/ui完整HTTP资格6d4be6/0，不以构建代替实际UI验收。

## 本人真实页面复核与业务结果

已真实查看5张基线与19张候选原图，共24张，均1280×720桌面默认视口，未改视口/操作用户Chrome。当前候选原34644/P40860/58680，无凭据、0 Provider，实际完整HTTP资格6d4be6/0，连接51284唯一真实数据来源。01/02是inline同侧重复入口与abc值保留，首个offscreen Expand当次未展开，不伪称展开成功；03仅outer scroll定位到Code卡，不是其误名invalid证据。04真正展开Diff亲见单一abc和完整错误；05左右独立abc错误与42:4；06右侧实际42行，07新开默认42；08中文重绘后两侧重复快捷键仍保留abc错误与+3；09纠正左侧41:4实际41，10右侧+3实际45；11取消50%后新开当前41；12原生Find review/Next实际匹配与单一Go44共存。13 Code工具栏+快捷键重复保留41:4，14实际41；15 File真实未保存草稿、工具栏与选中File页按钮上的Control+Alt+g保留50%，16实际25；17 Undo恢复No unsaved changes与Save disabled；18切到原预检Chat再回Work的新Modified窗口保留50%，19最终Idle和真实业务表。取消与提交后均由新的真实native lifetime再建，没有跨view/Work伪共享。英语（美国）与System恢复，自有119/120关闭，其他十页不操作。

本批未分别重入Notebook、ResourceTextPreview和普通版本全文阅读器，影响分析覆盖共享CodeEditor，不能声称这些入口取得新的视觉图。UI无新增或运行自动化、源码文案、DOM、组件、快照、几何或像素断言；Node/typechecker及浏览器console[]仅辅助证据。旧私有复用层由本批同契约native实现替换删除，属于用户已授权根因修复范围，不扩为无关清理。

自然作品Code art_g0Vd5Cflf0038Ld7xgN3、Diff art_g0Vd5CuKh00CdrrKravF，完整tool输入经真实canonicalizer与GET完整payload/实际message part ownership一致，6e6a5e/0。448082/0和最终4eac5b/0真实程序验证before4147B/49行、after4304B/53行，逐字段逐条[-13,0,17]完整原备注306字符/九次重复/末尾空格/received→reviewed保持；无只按标题或模型自述验收。本人实际下载Code4147B和Diff1449B，生产导出完整一致c2039f/0；146f9b/0真实git apply --check与实际apply均0，应用后的完整after源码及实际CLI三完整有序结果一致。源文件未保存草稿，最终实际文件完整原字节保留。

候选正式Node原82881→8a7c81/0；类型依赖问题纠正后原38542→811b1a/0，正常SDK原52316→eb729b/0且无tracked SDK改动；正常frozen install0c53c6/0、两个真实分发模块Node语法14c526/0；docs48dc16/0。patch完整审查只有native gotoLine类型身份/复用与ESM公开getDialog import；其他旧hunk只有后续offset，原Find/regex与d.ts未改。包版本/package/bun.lock无本批diff。产品前像三个完整文件已保存，初始diff为空。

## 真实来源结清与只读保护

原observer65875→7a7e4b/0，停止后真实health200，原source61052/P7612/51284→cf9566/0正常退出；9物理精确Sol全HTTP200 EOF，7logical done，0failed/aborted/retry。paired副本退休且原件auth/models完整字节都保持。原baseline93366→f8eb6f/0、candidate34644→0ff0b7/0均0 Provider，各只冻一次；UI f0bb4c/0两宿主92表实际备份。source生产MessageStore 85e012/0冻结一次pre2/main7共9完整消息，再e839fc/0冻结92完整表/85文件274674B/2Git事实/4原trace。旧来源不重开、不重冻；旧1269+本9共1278完整消息及全表行/文件/Git/trace的只读保护原45134→e47ac1实际0，51层冻结来源链通过；两个真实下载仍保留。没有重开/初始化/重冻旧源。提交与推送待最终docs/证据通过后按fresh fetch、普通upstream merge、完整pending审查与正常push执行，实际Git回执留在scratch，不把尚未执行的动作写成成功。

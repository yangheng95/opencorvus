# 文件自动更新后的阅读位置

## Recall

用户要求本人持续批次迭代直到明确停止，不用子agent/委托，不建branch/worktree；授权现有auth与完整models成对复制，精确openai/gpt-6.1-sol全部流式，模型请求不限。非简单任务先完整根因/影响分析并落spec，再唯一根因修复、真实桌面/本人截图、正向数据合同及必要真实任务，范围提交、fresh普通上游merge和完整pending审查、正常push原进程join/独立远端后自主下一批。禁止UI自动化/DOM/组件/文案/快照/像素断言、伪消息、host工具路由gate/fallback/双源、无效可变摘要门槛、凭据入prompt/log/spec/提交或未授权发布。真实UI只原生键鼠/AX与本人图像复核。继续已读computer-use和benchmark-debug-template。

前批288d439de1249fdc5c969f52582e5b715f34eca4修复当前工作active→inactive时同项目已打开文件的磁盘核查；8文件129新增，279ZIP成员，原push83665→dd2783实际0/完整hooks，cc50b6独立HEAD/上游/实际远端一致0/0/index空/178状态/171原删除/五索引原字节保持。前批基线22精确Sol流/18逻辑done与候选21/17，正常退休/配对副本退休后仅一次冻结；前批verify-originals.py保护528完整消息及所有更早源，不重开、不重冻、不克隆旧库为新端到端。旧自有905原生debugger无法重绑关闭，服务已退役离线，精确限制保持，不碰用户Gmail或重复请用户置顶。

前批候选11把clean文件原生定位201；模型只改201并正常完成后12b原页已经回第1行，13必须再GoTo201才读到新行，实际全文件22000B正确。没有主动切File或reload，变化来自完成后的既有reader与内容同步。前批修复范围明确未声称保留外部整文更新的阅读位置。本批转为两处远离197的真实更新，核对未修改197附近的阅读、选区、复制与最终全部字节；只复制普通seed和当前已构建UI资源到全新隔离源，不复制前批DB/业务事实。

## 全仓搜索、根因深度与影响

已读FileEditorPane的acceptedContent/contentTarget/resourceReady/textContent、applyContent、保存回执、reload与pendingDiskCheck、完整CodeEditor同步/选区/locale/lineRange/reveal、唯一code-editor-line-endings及完整CodeEditorReadingPosition合同，07-panel当前文件核查与Source/Table/CodeArtifact有界200阅读状态。全仓搜索CodeEditor全部调用、initialReadingPosition/onRetireReadingPosition、所有外部value同步与diff实现。FileEditorPane原reload只更换接受内容/唯一草稿/base；textContent仍是同一boolean true，不要求新建编辑器。ResourceTextPreview和CodeArtifact阅读记忆解决销毁后同一文档回读，不能对已更新文件复用旧文档原生scroll快照。

可观察症状/直接触发：clean项目文件在真实Bash更新后由正式reader接受新文本时，从当前远处位置跳到文件开头，实体文件/正式读取内容正确。数据控制流根因：CodeEditor唯一local.value effect将任意外部文字差异包装为from0/to整篇长度的单一replacement。CodeMirror EditorSelection.map默认assoc=-1，对整个被替换区的原位置映射至开始边界；滚动锚点同样失去未修改上下文。这是同步操作过度表达改动，不是网络、模型完成状态、第三方滚动bug或新磁盘触发重复执行。

旧路径未根治原因：新磁盘核查保证接受当前内容，原混合换行effects保证原始分隔符；CodeArtifact/Source阅读记忆保持同一文档remount；所有这些都未改变唯一外部value的整篇replacement。禁止缓存第二份文件/视图、硬编码原scrollTop、再次GoTo某行、延迟补滚动或退回关闭自动读取来遮蔽症状。没有调度/队列/唤醒/恢复/并发终态异常，前批所有逻辑正常done；不扩展无证据后端审计。

公开资料：安装@codemirror/state实际dist/index.js的SelectionRange.map/EditorSelection.map及ChangeSet公开声明；已成功读取官方https://raw.githubusercontent.com/codemirror/state/main/src/change.ts位置映射契约和https://raw.githubusercontent.com/codemirror/merge/main/src/diff.ts实际原始差异算法。官网ref本次不可达，不假装成功。项目已直接依赖@codemirror/merge6.12.2，DiffArtifact已使用其MergeView及现受控patch；采用它当前公开diff返回的fromA/toA/fromB/toB，禁止使用为展示对齐而扩大差异的presentableDiff。

唯一方案（尚未修改产品）：保留CodeEditor现有value effect、原value equality、nextText正规化及codeEditorLineEndingEffects，改为diff(oldDoc.toString(),nextText.toString())的真实变化区间映射为CodeMirror changes（用nextText.slice对应新范围）。让原生编辑状态/选区/滚动/历史通过成熟changes自然映射；所有外部输入都走这一处，无第二同步配置/按host特判/自制diff/新增库/状态层/迁移。真正全篇不同的文档仍由原生变更契约落至合法边界，不承诺已删除位置的原文字。显式citation/reveal仍归现path/range/revision身份且不重新触发；文件切换/authority由现pane准入/清空与重新挂载隔离。换行仅在doc正规化后diff，effects仍接受真实原文件全量边界；不得把CRLF字符偏移当原生LF偏移。

影响所有共享CodeEditor外部接受值：文件disk-check、显式reload、formatter成功回执，以及现CodeArtifact/原始预览同步；用户即时键盘编辑value与state一致原早退保持。无后端接口/公共配置/schema/持久格式/迁移、消息、工具、prompt或i18n新文案。代码文件真实更新/整文替换的自然Undo语义保持，不新增影子历史。风险为多处修改之间的未变选区被扩大diff吞没、Unicode UTF-16边界/多范围与BOM混合换行错误、误抢用户composer焦点、性能；采用库原始diff和原生Text.slice/ChangeSet，不手工恢复位置。已有@merge成熟默认算法约束由库负责，不另建平行策略。当前范围无可删除死代码/过期UI测试；禁止运行UI自动化，本次改动是纯UI行为，不新增原生EditorState测试冒充视觉验收。

## 本批真实验收顺序与停止边界

先用当前未改产品的全新isolated root/配对授权auth+完整models/精确Sol预检/标准开发ui，自有native页。从项目真实特殊字符路径打开普通240行文件，保存196，clean启动只读准备轮，准备自然完成后同Work打开文件GoTo197，原生整行选区与Ctrl+C确认实际原文「LOCAL-197 = 等待合并」。然后真实一次Send要求仅完整160/220两行更新、其它全部原签名/混合分隔符/无末换行保留，生成五字段实际JSON并自然发布两个file-preview@1完整Read原件。两修改点在197前后，可排除仅首尾单跨度补丁的假修复。模型完成后不切pane/reload/GoTo197，先截图原文件是否保持197附近及选区；纯数据checker全文等于独立expected-model-updated/报告/自然user-stop/完整canonical原文下载，只能证明数据，不能代替本人图。

基线明确后再改上述唯一同步点，正常Node构建/类型/双语/renderer/architecture/docs，另启全新候选/完整模型目录预检、相同真实任务复验。候选完成时不重新定位197先截图；用现原生GoTo prompt默认当前行观察selection，再Escape回编辑器Ctrl+C现焦点实际全文读取复核，禁止AX强制editorfocus导致旧工具滚动行为被误报产品。继续原生复制/下载当前及两发布原文、实际报告与规范化生产checker；中英/实际System并恢复。必要再真实本地编辑/Undo只通过原生键盘。若实际根因不成立先修分析，不提交预想补丁。

Task/Mission与其他host仅共享代码影响审查，不声称全部桌面实时覆盖。每个新源自然终态/health200、观察器与runtime原进程实际join、配对副本退休后只一次冻结完整生产消息/全表行/文件目录/Git/trace，后续只读保护528历史和本批；所有本批修改在范围清晰提交后自动fresh普通merge/pending全审与normalpush，独立远端验证后下一批。未达成项不得包装基本完成，不操作用户进程或发布。

## 修改前的本批真实基线

准备原010e59仅复制普通22023B/240行seed及446个当前UI资源32255426B，baseline rootMisGCr/runner-39880-0Hs3rE，原runtime68489/P39880/59106 ready6e5212，预检ses_hRQ1TD8B2t9s7rZsx9wr usable/projected/实际精确Sol流。原观察器79923/P30612/bdf89e实际200，b70161全部446正式HTTP资源全文一致；b02ffb初始文档0。新Work ses_h3ua0BefhweuX1cKcHN4/prj_hZdyTeW5RW3YT6tPdXvn，自有native916。8ae7b4与c82f8d分别真实原件22023与原生人工保存196后22033B全文正确；只读准备后原生重开、GoTo197/Home/ShiftEnd/CtrlC，02本人截图及实际复制「LOCAL-197 = 等待合并」。随后同Work原生第二Send要求只改160/220；03实际运行时仍在197且clean。

模型自然idle后04本人截图同一打开文件已回顶部，05现GoTo prompt默认当前行1，未输入新行号前完整截图证明native selection真实已归1。只改160/220时中间197原文没有变化却丢失阅读，正符合整篇replacement的原生映射根因；没有pane切换、Reload、AX强制editorfocus或自动测试。9b3488真实两自然user/stop/两实际发布/checker0，229983实体与正式HTTP全文21939B精确expected-model-updated；五字段报告与完整source身份正确。因此现在才实施前述唯一CodeEditor同步改动，不修改已运行基线的冻结UI。

预检最前五个物理请求为实际fetch_failed/无HTTP响应，后续现自然成功；其中持久逻辑attemptCount3正常done，原五失败证据保留，不能宣称所有物理请求200。当前没有终态挂起或调度异常证据，最终按全物理边界与全部逻辑outcome联合判定，正常退出和只读事实后再归档。

## 候选本人目视与真实数据确认

候选03在模型自然idle后、未切pane/reload/重新GoTo目标时，同一clean文件仍在181–213行附近并选中197；04仅打开现GoTo prompt看到默认197，没有提交目标。Escape回editor后，将剪贴板设为不同普通起点文字再实际CtrlC，真实复制返回完整「LOCAL-197 = 等待合并」，05本人截图确认保留选区，排除读到上次残留clipboard的假通过。基线04/05恰为顶部与默认1，形成明确实际前后差异。

4c5883真实候选模型数据checker0，两个自然user/stop及两实际Read/publish完整source成立；162f96实体与正式HTTP全文21939B等于独立预期，160/220更新同时保留196/197/199及所有原边界。06第一次截图处于GoTo显示1的绘制过渡，06b无中间UI动作后稳定显示实际160；07完整220、08七行五字段报告均本人亲眼看过；09稳定英文/System、10恢复中文且当前选区仍在197。共11张候选/8张基线本人已看图，不用过渡图代替完成证据。16aa99三个实际原生下载全文核对0。

候选原观察器36734→cd6f62实际0/1002事件24工具事实，eb8716终态/health200；原runtime50053→eb0c50实际0/14精确Sol物理200 EOF、11逻辑done/0重试、paired副本退休和原auth/models字节保持，be1915记录真实join。自有920关闭后fresh inventory仅用户Gmail及历史已离线的自有905，未操作用户页。d03cfc仅一次冻结14完整生产消息，85a297仅一次92全表/87文件312575B/2Git/4trace，578590规范生产身份/完整原文/真实下载复核0；后续只读。

归档工具首轮3b634f实际exit1：继承前批三轮验收白名单的qualify-final.py未同步删除；本批只两自然轮且使用真实check-model-result.py。故障发生在读输入阶段，尚未创建archive，未执行下游stage/commit。21f14a修复当前脚本及其生成器并一次列出全部common实际文件，保留失败回执/原失败脚本私有副本，重跑同一归档与当前文档检查；不以工具故障掩盖交付，也不重开/重冻任何业务源。


## 候选实施与实际交付结果

CodeEditor唯一外部value同步采用既有@codemirror/merge原始diff区间，保留原正规化Text与完整line-ending effects；07-panel补当前映射合同。未增加UI测试或状态缓存。原类型1155→32b8fd实际0，原Node Vite46274→c3107d实际0，446资源32255581B逐全文复制/候选准备44671→43fd24实际0。双语1f6407、renderer866d7e、architecture abbb87、实施文档471c5c均0。

候选roottytpcQ/runner-32232-k1V0if，原runtime50053/P32232/64010，精确Sol预检ses_huUT4suxmPLJ7iYaJP7m分别usable/projected/实际请求一致；观察器36734/P17580/fee89d实际200，d47291逐全文446个正式HTTP资源。独立全新Work ses_hOZbsQgZND8eFPY4QCoi/prj_hmuctigulm7Q3LzliBR7，自有原生920。0f37de原22023B、763bee原生保存196后22033B全文正确。准备轮自然完成后本人GoTo197/Home/ShiftEnd/CtrlC，候选02真实行文一致，再正常同Work发送双处更新请求；不操作任何冻结基线。

最终视觉事实、真实下载、终态与原进程join按本批business-native-review.json、reading-before/after、各qualified-model/native和retirement回执归档；只把本人已亲眼看到的截图列入personallyReviewed，运行中画面仅作中间证据。原生复制实际文字由本人读回复核，不增加UI自动断言。默认GoTo行号只打开观察，不输入197去遮蔽刷新位置。修复仍让原生编辑状态自然管理变化位置，不声称已经删除区域保持原文字。

基线正常退休原68489→36e350实际0/配对副本退休，22f659记录真实join；观察器原79923→231181实际0/746事件27工具事实，9cee6c终态实际0/健康200。20物理请求中15实际200 EOF、5预检fetch_failed保留，12逻辑done且一个attemptCount3正常完成；不把五失败抹除或宣称全200。929650仅一次生产15全消息冻结、b1164f仅一次92表/87文件316057B/2Git/4trace，f62f5f真实生产canonical/export/两自然原件与三个原生下载复核0。

本批继承的native scope名merged-current在这里仅指完成更新的当前文件，其全文等于expected-model-updated；本批没有额外草稿合并动作，禁止因继承标签假称发生合并。所有真实产物与模型原文以完整字节/规范source身份证明，不用标题和模型自述当根因。

最终数据与只读保护：{"wholeMessages": 557, "baselineTables": 92, "candidateTables": 92, "candidateRequests": 14, "candidateDrain": {"allReadersSettled": true, "completedStreams": 14, "retainedTransportFailures": [], "logicalActivities": 11, "logicalDone": 11, "logicalFailed": 0, "logicalAborted": 0, "logicalRetries": []}, "scope": "Both current sources normally retired; frozen once and read-only thereafter; preceding offline owned905 limitation remains in prior-chain"}

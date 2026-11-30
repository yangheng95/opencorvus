# 代码长行的可控阅读方式

## Recall

用户要求本人持续按批次调查、实施、真实桌面页面与截图复核、聚焦正向验证、范围提交、普通上游合并与正常推送，直到明确停止；禁止子 agent、额外分支和工作树。既有成对凭据和完整模型目录、准确 openai/gpt-6.1-sol 的不限量流式请求已授权。不得运行或新增 UI 自动化；本人必须查看真实页面截图。方案先于产品改动，未知不能包装为通过。

上批 2331800535c796713dfe96a7d926b9b6163692b2 已推送，原 93821/9f59e8 实际退出 0；独立 39175/2155c4 确认远端/上游/HEAD 同一、0/0、暂存空、原 177 状态及用户索引字节保持。连续 Patch 审阅净计数 100/7 与真实 Git 原端点一致，最终 30 项 64 正向断言、类型/完整 Node 构建通过，17 本人截图；340/341/342 原服务均 0、6 准确流式预检结清。下一自有服务 343 继承退出的 342，使用正常 launcher，不传播旧专用 WSL 环境。

保护原 23 文件 7601 行、103 作品、28 完整 MessageStore 投影、52 自然记忆行、全部已有验收项目文件/Git、Task 23 行/59 字节 CSV、72 资源、48 下载、三 PDF。禁止向冻结旧会话发送新消息或修改旧项目文件。当前版本 0.1.57/schema15，不发布 Release/tag/PR。

已读共享 CodeEditor、code-editor-theme、DiffView 版本阅读器、FileEditorPane 和 CodeArtifact/ResourceTextPreview/Notebook 的调用点，DiffArtifact 的独立 MergeView；现 CodeEditor 第 204 行和 DiffArtifact 第 63 行无条件加载 EditorView.lineWrapping，没有用户切换入口。共享 footer 只显示语言/搜索反馈；现 CSS cm-scroller 已使用 CodeMirror 本身的滚动结构。已检索当前 settings 与 07-panel，未发现持久换行偏好；全仓同语义和历史决策仍需聚焦核对。当前触及路径尚未检索或运行 UI 自动化。

## 现象与初步根因、影响

上批真实截图 run341-current-disk-assertion-zh.jpg 中，窄桌面文件栏的 Python 深缩进长行被强制折行，首片段靠右，续片段回左，原逻辑行跨多视觉行，行号与表达式的关系难追读。数据本身没有丢失，不能把视觉折行当源文件错误。直接触发是共享编辑器固定 lineWrapping；现有查找/跳行解决定位，没有提供按源逻辑行横向阅读方式。尚须在当前开发 /ui 亲自复现，确认真实可用操作，而非仅凭代码判断缺陷。

影响共享 CodeEditor 的当前文件、原比较完整版本、资源文本、Code 和 Notebook；MergeView 另有自身布局和工具条，必须审查同语义实现，不能为单个文件写 CSS 绕行。文件正文、换行格式、保存/撤销、只读、搜索/定位、焦点与滚动是风险。后端/模型工具/持久格式/调度/Task/Mission 控制流不适用；若运行发现相关异常立即横向审计。原三脏索引仅提交本批链接，保留用户原字节。没有清理无关债务的授权。

## 调查与验收方案（产品修改前）

先启动独立 343，重现实际窄栏和完整版本的深缩进长行，截图本人查看；核对放大/拖宽等现有交互及相应当前合同，完成唯一实现方案后再动产品。候选方向为共享编辑器的临时、可访问、本地化换行开关，用 CodeMirror Compartment 原地切换 lineWrapping，保留原实例、文档、撤销与导航，不另存文件内容或增加设置事实源；默认仍换行。若最终需要持久策略则必须进入已有设置面，不散落存储。独立 MergeView 是否属于同批需以实际证据和公共合同确定并明确范围。

已尝试 CodeMirror 官方文档页面但返回 403；官方 GitHub 原文可读，EditorView.lineWrapping 及 Compartment 动态配置为权威依据（https://raw.githubusercontent.com/codemirror/view/main/src/editorview.ts 、https://raw.githubusercontent.com/codemirror/website/main/site/examples/config/index.md）。实施前核对本地已安装版本，不根据未验证的新 API 改动。

## 基线事实与实施决定（修改前）

343 在 62607/ui 使用最终 DZA 构建，准确 Sol 的凭据、目录投影、模型与流式预检通过。本人从旧会话原 test 记录打开 Review，再用“阅读当前文件”和“跳转到行”到真实第 72 行；run343-forced-wrap-zh.jpg 亲见同一表达式折为多视觉行、深缩进首片段靠右，底栏只有 Python，没有换行切换。原文件保持清洁。查看完整值和查找能访问正文，问题是阅读方式缺失，不宣称内容丢失。自有基线 tab363 已关闭并第二次列表确认，旧会话没有新消息。

本地 @codemirror/view 固定 6.43.14、@codemirror/state 当前安装支持 Compartment；两个现有无条件 lineWrapping 是全部生产入口。相关既有搜索测试完整读过，均是 EditorState/查询数据合同，无 DOM/组件，不运行也不改它们；当前触及检索未找到 UI 自动化。已读旧 MergeView 两层滚动修复与分栏查找合同，不能动其滚动祖先、折叠、搜索或版本数据。

实施一个共享 CodeEditorWrapping 控制 primitive，供 CodeEditor 和 DiffArtifact 使用，避免两份行为：一个临时 UI 选择，默认开启，在现有实例通过一个 Compartment 原地重配 lineWrapping；MergeView 两侧消费同一个选择。仅该扩展与现有选择位置的 scrollIntoView 更新，文档、行边界元数据、撤销和查询状态均留在原 EditorState。切换为不换行后使用原 cm-scroller 横向阅读，不自行计算缩进、改写源文本、增加编辑器实例或持久配置。选择只属于当前挂载阅读视图，无跨应用设置承诺。

CodeEditor 在原语言底栏提供本地化“自动换行”按压按钮，语言/查找反馈保持各自 status 语义，交互控件不放进 live status。DiffArtifact 在现有 Frame headerActions 提供同一按钮，两侧查找栏与 Merge 滚动布局保持。中英文字及提示完整进入现有语言目录，不翻译作者代码/身份。底栏须适合窄桌面、必要时正常换行。07-panel 同步公开阅读合同。不扩展无关清理。

新建自有“长行阅读 验收项目” prj_hCjQoDCHRN6BYjx1nxxd/ses_h1Nd2PIehjcVgPDvj2PL，原 Git41cc1dd12de6dbbce2d8f9c15b09fc70eecfa30c，四条 UTF-8 JSONL 示例为唯一源。原始两文件已精确另存；通过真实 composer 选择准确 openai/gpt-6.1-sol 发送自然用户要求，生成按服务统计的 Python CLI、正向测试与 JSON/CSV，保留原日志。全部原旧项目冻结。预期独立总数4、成功3、错误1、耗时800/均值200；checkout2/1/1/520/260，inventory2/2/0/280/140。模型返回与自测不能代替本人独立 CLI 验证和最终页面交互。

## 首候选实测与补充根因（追加样式前）

真实 Sol 16 自然消息、14 已完成 Tool，5 Bash 全部 0；独立 919a87 原 3 unittest 和额外 3 实际 CLI（原四条、Unicode/逗号服务名、空输入）的完整 JSON 与 CSV 均正确。6 模型文件与原始输入已分别冻结，4 自然记忆行另存私有。343 原 30128/9b09d4 实际 0，18 准确流全部 EOF/配对清理、页与端口退休。首候选类型 96507/70b7b6、完整 Node 4749/68992d 实际 0，61 秒 main-DQgQllxb.js、renderer1/1，3482 双语键和样式合同通过。

344 65132/ui 本人已操作 CodeEditor：鼠标/Enter 切换按压状态，Python 长行横向到 28 行末，真实 JSONL 四行从多视觉行切到四逻辑行并横向读到中文行尾；切换后原文件仍清洁。对自有 summarize.py 追加注释，切换后保存得到原2258+46=2304字节；原编辑器 Ctrl+Z 后再保存精确恢复原2258字节，独立48e54a确认真实磁盘。中英文和只读历史版本原查找/切换均已本人看图，中文恢复。部分紧跟动作的截图为未完成布局/保存帧，结论采用单独后续就绪图，不混称全部通过。

原 JSONL 的 Markdown 相对链接确实导航到 /ui/data/... 并离开会话，另存 run344-jsonl-link-navigation-observed.jpg；资源管理器能正常打开同一1677字节文件。属于已发现的文件链接路由问题，当前根因尚未调查，本批不宣称已修复，完成当前范围交付后独立下一批处理。首次打开旧一般工作会话误用 chat experience 被明确拒绝；读真实会话作者 work 和当前 workspace-location 契约后用正确 work 链接打开，属于验收输入错误而非产品缺陷。

真实旧 sales diff@1 art_g0VcA4KoP0021bOpRlt0，左24/右67行、原长行129字符，两侧默认换行正常。关闭同一开关后 run344-merge-no-wrap-zh.jpg 本人看到左侧撑出视口、右侧被挤走，不能将首候选记录为通过。直接根因为 MergeView 每侧 flex 子项保有自动最小内容宽度；当前 .cm-mergeViewEditor 为保留旧搜索 sticky 正确滚动祖先使用 overflow:clip，该值不提供 hidden 的自动最小宽度收缩语义。旧全部折行时未暴露长行 intrinsic width，不能改回 hidden 使原垂直搜索回退。

补充只在同一 .cm-mergeViewEditor 声明 min-width:0，保留原 flex 分配、overflow:clip、Merge根和每侧原 cm-scroller；不增加滚动容器、同步状态或文本处理。必须重新完整构建并使用新345继承已结清344，复核两侧等宽、各自横向阅读、各侧查找与整体垂直滚动，再对最终 CodeEditor 开关/原内容做实页复验。此前344其它合格事实保留为明确阶段，不能冒充最终构建截图。

已核对本地 Merge 库原样式：父 .cm-mergeViewEditors display:flex，两子项 flex-grow:1/flex-basis:0，库原 overflow:hidden 已由现合法 sticky 修复改为 clip；没有 min-width。并查阅 W3C Flexbox 4.5 自动最小尺寸合同（https://www.w3.org/TR/css-flexbox-1/#min-size-auto）：非滚动 overflow 的自动最小主尺寸取内容最小尺寸，解释实际 nowrap 后膨胀。单一 min-width:0 明确允许原 flex 分配收缩，和目前观察吻合，最终仍须真实页面验证。

## 最终资格与交付范围

最终完整 Node 原88791/7cddc4 实际0，59.76秒 main-BTEL1dOm.js，renderer1/1。345 63069/ui 重新打开同一真实旧长报告，原失败操作现在左右等宽同时可见；本人分别横向滚动两侧、在左查JSON/右查原始，实际高亮与各自原搜索面板同屏可用，恢复换行后两查询保留。原Merge根和clip未替换。随后回新日志项目，最终CodeEditor原文件清洁、开关按原逻辑行显示，截图本人查看。没有用分数/AX文字/编译代替视觉，也没有UI自动化。

共24张本人查看截图，正式选19张覆盖基线、首候选合格行为、首候选真实失败及最终5张；另外5张即时布局/保存过渡帧保留scratch，不计验收。中英与编辑/保存/撤销/只读历史在344已实际合格，最终只增加Merge flex子项最小宽度；345复验共享编辑器和双栏根因，不冒充最终重新完成所有旧步骤。独立48e54a真实保存与恢复源字节证据、919a87实际CLI与原3 unittest、生产29快照均通过。

最终391ac0/508096原23文件7601行103公共作品、Task23行59字节CSV、旧18业务快照/121消息/14作品/72资源等正式HTTP路径通过；2f510b/8f4226验证旧52+新4自然记忆、全部旧项目原文件/Git与新6模型文件精确保持，1eba06生产MessageStore29完整投影精确。主数据、旧记忆容量126/pending2/dropped0、48下载和三PDF保持。新业务会话仅自然16消息/14完成Tool，原日志1677字节保持。

344原29396/88ab3a、345原20915/2f3182均实际0；三运行器共22准确Sol流全部200/EOF（含6预检）、原读者settled、配对目录/端口和自有363/367/371/377页退休，中文恢复。无调度/队列/恢复/终态异常，未更改API/SDK/schema/模型流程/版本。交付只含7产品文件、07合同、当前spec和范围证据；未修JSONL相对链接问题将在本批正常提交/上游同步/推送/独立回读完成后进入下一批，不宣称总体目标已结束。

纯 UI 改动只做类型、语言检查、完整 Node 构建和真实页面/截图，不增加组件/DOM/源码文案测试。若需真实模型新任务则另建隔离项目，由正常用户消息自然触发工具与结果，独立执行实际产物；不得合成业务消息或污染冻结会话。候选用全新服务继承已结清基线，按中英、切换前后实际长行、只读历史与当前文件、编辑/撤销/保存准确正文验证，再完整保护、范围提交、新 fetch 普通 merge、检查待推集合与正常 push，原句柄实际 0 后独立回读交付。

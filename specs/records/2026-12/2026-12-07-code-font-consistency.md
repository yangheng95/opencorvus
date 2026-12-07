# 代码阅读区字体一致性调查

## Recall

用户要求本人持续按批次迭代直到明确停止，不使用子agent、新聊天、branch或worktree。现有成对凭据和完整模型目录已授权，用精确openai/gpt-6.1-sol真实流式任务，请求不设次数上限。先调查完整根因/影响并落spec再改产品；UI只能真实CUA交互、原截图本人复核，不新增/运行UI自动化、源码文案/DOM/组件/几何/快照测试；非UI聚焦正向合同。保留171用户删除、五原脏索引和三个原未跟踪目录。自有改动范围提交，fresh fetch普通upstream merge、完整pending审查、必要验证、正常push原join和独立真实远端后进入下一批，不发布版本/tag/Release/PR。

前批942bb06c410990fbf19ff290a24612c4c2ca84cd已完整推送：修复Merge间隔归零时删除装饰导致offscreen HeightMapGap合并、额外少估一行的真实根因；保留两侧零高度原生间隔，不改原调度、全document遍历或公共CodeEditor估算器。8文件289新增12删除；240成员ZIP22738566原bytes/8464628 ZIP bytes，58原图本人看，2实际patch全生产导出/Git apply/完整源码与业务结果通过，31纯项125断言/SDK/Node/完整types/docs/所有正常push钩子通过。20精确Sol HTTP200 EOF，16 durable logical done；旧1209+新20共1229完整消息及全表行、文件bytes、Git与trace保持。原33816/P41856/61964已正常退出b69d2d/0、observer67651→39c3fc/0、五空UI来源各0请求全正常原join0、成对副本退休且原auth/models全保持；不得重新启动/打开/冻结这些旧来源。

前批原push47341→10d6a1实际0，独立3e5abe确认HEAD/upstream/真实ls-remote同942bb06c，0/0、index空、171删除/五原脏索引/179状态保持；外部delivery-joins.json保存完整实际回执。本批新scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261207-code-font-consistency。恢复时先重读Recall，不复做旧交付或重开旧源。105..110均已关，其他14/18/20/26/29/33/38/66/77九页保持，English/System已实际恢复；只操作新自有隐藏IAB页面，不操作用户前台窗口。

## 现象线索、已读与待查

前批本人已看product12中文Light与product13..16不等长Diff原图，代码字形看起来与English/System画面不同；目前只是视觉线索，尚未证明字体丢失、字体族变化或产品缺陷，不先改CSS或字体包。新调查要在同源码、同locale/主题的受控真实页面读取computed font/FontFace状态和实际样式来源，仅做只读诊断，不把DOM/几何检查当UI验收。

已读overlay-typography当前架构、design-language根字体authority、CodeEditor theme、DiffArtifact唯一Merge构造、messages原生宿主CSS、workspace文件编辑器CSS及主入口fontsource导入。根--font为本地Geist/Noto，--mono为本地JetBrains Mono/Noto；main.tsx加载三个本地fontsource包。唯一全局字体权威不能另造局部字体表或硬编码字体；规范将Artifact内部type system排除于应用chrome检查之外。CodeEditor theme当前主要映射语法/选择/查找等token，没有显式编辑器正文font family；文件编辑器宿主明确对cm-editor/cm-scroller使用--mono与代码字号，而Code/Diff宿主当前主要限定高度/背景，须确认实际native基线及继承，不能仅靠源码差异宣称缺陷。Light CSS当前只见palette/color-scheme，没有已知字体覆盖；直接触发、完整根因和旧路径不足暂未知。

影响面先按生产共享基础组件审计：原始文件/资源文本预览、CodeArtifact、Diff两侧、Notebook code cell以及文件编辑器，区分chrome按钮/查找输入和代码正文/行号；Markdown用户正文保留其真实作者内容。若根因在共享CodeEditor主题或全局token，须覆盖全部当前入口和只读/可编辑状态；若限定某surface，须以实际computed样式和截图排除共享机制。数据库、Provider、LLM编排、消息协议与执行调度当前不适用；任何Task/Mission/Session终态异常另按全入口/轮次/重试/并发与多项目硬约束立即横审，不能降级为模型偶发。

## 本批体验与验证计划

新正常recovered开发/ui来源，使用与942bb06c实际完整构建源码/依赖一致的前批正式product-ui；完整全字节输入资格和446 HTTP资源逐一资格，不单独起Vite、不重开旧服务。只复制公开合成的49/53行真实数量审阅文件，不复制旧DB或消息。新独立home成对复制完整auth/models后分别验证usable Provider凭据、目标模型已投影、实际请求精确Sol流式，再本人真实Send要求读取实际文件/实际运行程序，并自然发布完整Code、Diff与含真实源码的Notebook；所有发表全文对真实文件，程序输出对先验完整oracle，原文件保持。发布失真必须保留原记录并通过可见自然纠正，不代造工具结果或影子消息。

本人同页对照System/Light及English/简中、原始来源文件与三native阅读器的真实布局/字体、Find/换行/选择；正常进入文件编辑器时只操作隔离合成项目，不触碰用户进程。先确认现象并补齐完整根因、定义/调用点、公共契约、数据、测试、文档、风险和不适用项，再选唯一现有authority上的最小修复。若线索未成缺陷，继续体验发现真实可修问题，不能只交验收记录。

UI只真实页面/原图人工复核；正式Node/types与必要纯正向测试仅辅助，不替代视觉。最后真实native导出/全源码与业务结果、原生服务正常stop原join0、成对副本退休、新消息/全事实各仅冻一次、旧1229全事实只读保护、安全证据/索引/docs/范围提交/普通同步推送/独立远端后自主下一批。

## 新来源准备

准备器首轮f10915在check-css-token-usage.ts raw bytes不同处退出；3e3ea0证明确切32744/31982 bytes差为762个CRLF，完整源码LF规范化后相等，行为无差异，不能把换行形式当功能gate。已改为逐文件完整规范化源码文本比较，native实际安装runtime仍完整原bytes比较；没有用源码摘要替代功能。原准备16313→f96b8f实际0：945 tracked构建输入完整规范文本相同、两native实际分发全bytes相同，真实原Node6474→df8aa7/0回执保持；公开49/53行输入只从已冻公开文件复制，未复制旧数据库、消息、凭据或catalog到项目。当前只有本调查/两索引追加，产品未修改。新隔离home的成对Provider预检与446 HTTP逐项资格接下来执行，未宣称新模型任务或视觉验收通过。

## 实测根因与影响分析（实施前）

新源原9930/P5712/52340正常ready，preflight分别usable credential、projected完整catalog和实际精确Sol streaming；0a12b1全446资源32363870 bytes逐一HTTP/full bytes一致。预检三次物理请求：首次fetch_failed/status null、原始底层异常未由现有audit保留（原因未知）；后两次HTTP200 EOF。不能将首失败误报为凭据未配置、模型未投影或已证实的Task调度异常。观察器原47574/P40164正常200 listening，0ca808创建真实Work ses_hmtEfcFGZ8wZR5W1VotF/prj_hiGLZ1DPKjAnrKqIfA3o。

本人111真实Send（font01）、实际来源file按钮打开before文件（font02）并对照已保存摘录（font03）。保存摘录是普通pre文本且真实换行保留，明确不当CodeMirror入口。Code原生全屏font04、Diff System font05、仅将主题换Light且保持English后的Diff font06、Notebook正文font07与真正code cell font08均本人查看。font02/04与Notebook cell实际computed font同根JetBrains Mono/Noto，13px、19.5px；Diff两侧在System和English/Light均为通用monospace，13px、18.2px。撤回“浅色或简中导致字体失效”的初始猜测：真实差异跨主题持续，具体字形由浏览器generic选择，问题是Diff未使用产品既有代码字体authority，不是打包字体丢失或locale切换错误。

直接触发与控制/数据根因：CodeEditor在唯一new EditorView构造统一挂file-editor-code class，并调用overlayCodeEditorExtensions；workspace.css同时在该class的cm-editor/cm-scroller写--mono。Code/Notebook/文件编辑/ResourceTextPreview/普通DiffView都经这个wrapper。DiffArtifact唯一new MergeView直接用同公共extensions，却不挂file-editor-code（不应为字体强挂携带其他布局合同的class）；公共overlayEditorTheme仅有颜色/选择/搜索规则，没有代码字体。原生锁定view6.43.14 base .cm-scroller定义fontFamily monospace/lineHeight1.4，因而Diff回到generic。旧宿主字体规则限定wrapper，旧颜色主题/新native spacer/只查font资产都无法根治这一消费链遗漏。没有证据支持上游字体包升级、另造字体列表或全局改body。

全仓new EditorView只有CodeEditor201、new MergeView只有DiffArtifact109；公共extensions唯一函数268且只有两生产调用（da7463/fe18ca）。历史123147082仅文件unsaved/dialog视觉与nativeDiff周边调整，没有指定Diff必须用另一族字体；设计根font定义最新3d67dd916仍唯一authority。CodeMirror官方styling页网络读取失败，采用实际锁定原包base CSS与当前两入口、真实computed样式作为明确依据，不声称查到更新版本或新增官方要求。

方案在既有overlayEditorTheme的.cm-scroller设置fontFamily var(--mono)，只改变实际正文/行号所属原生滚动层；删除workspace.css该层与cm-editor的两处重复font-family，让全部nativeCodeMirror消费同一现有family token。保留现有字体包、根--mono、字号与行高（Diff18.2/其他19.5原合同）、surface布局/密度、只读/编辑、选择/Find、阅读owner、文本/导出/模型消息不变；不用额外wrapper、泛用CSS覆盖文件、第二字体配置或固定像素。公共API/数据库/迁移/权限/Provider及执行调度明确不适用，纯UI样式不新增或运行UI自动化测试。

风险/验收：字体字宽会改变Diff折行与虚拟高度估算，必须在同准确49/53行插入删除和新增217行多段长行实测、冷热首次Diff、两主题和简中、共同展开、Find/上下翻页/off-on/inline与展开/实际Work返回。原始文件编辑器需真实编辑/Undo正常状态，不保存损坏源；Code/Notebook/ResourceTextPreview/普通文件Diff同一wrapper原生字体应继续正确，实际来源入口逐一覆盖能进入的区域；未知未进入项如实列出。搜索控件原生继承不再由宿主cm-editor的monospace规则影响，需检查其界面字体与真实可输入焦点，避免代码字体扩散到应用chrome。

ff7bd7真实三个发布分别art_g0Vd4cK7m00wWEAZD4zK/code、art_g0Vd4cY6v00sh9WKSznE/diff、art_g0Vd4cihQ00bOOiNgxQc/notebook；738621实际正向checker0：三个全文分别对应两实际源完整bytes，Notebook真实第二code cell源全文相同，两CLI完整三记录逐字段/顺序/状态/306字符备注符合先验oracle，原文件保持。不是用UI正文或模型自述当业务通过。d0b8fd仅从旧已冻公开文件复制新的217行/18976 bytes before/after handover_trace.py，保留当前两文件与三个publication，准备通过真实可见追加Send自然发布长行审阅。当前尚未修改产品；以下实施只能按本方案最小范围进行。

## 实施、正式构建与完整真实验收

3c0434先保存审查两产品文件精确原文/差异空；只在既有公共theme增加.cm-scroller的var(--mono)一行，并删除workspace两处重复family，共1新增2删除。字号、行高与Merge补丁原样保留，当前字体架构同步唯一消费来源。正式候选源e20112由HEAD942bb06c归档加两完整变更源构建，只读借用现有六依赖目录，不改旧冻结源。类型检查原47406→9987ff/0，正式Node原90228→478f0d/0；bd3bb8当前CSS token架构checker0（277根token/60应用样式表/448 TS/TSX，非UI验收）。没有新增、修改或运行UI自动化/源码文案、DOM、组件、截图/像素测试。

本人111在font09真实Send追加长行要求；Sol实际Read/CLI后另发art_g0Vd4eyIH009FjNGkrue，4899d5生产canonicalizer/输入结果/GET/消息归属全一致。522be5最终正向checker0：四publication的完整源码分别对实际四文件全bytes，49/53行两实际CLI完整三记录，217行两CLI完整24 records/total12及各96独立函数调用均正确；之前三发布身份保持。真实前述CLI程序与immutable data checker可以证明业务结果，不能替代UI视觉。

正常recovered候选/UI原48661/P39972/54509，不移交凭据或catalog给UI宿主；2ab19f全446资源32363864 bytes与正式冻结candidate-ui全bytes相同，两实际变更源与构建源全bytes相同、原build/types回执0。本人113真实Settings Connection Saved至52340，首次新页面尝试找旧短Diff时当前消息窗口只有最新长Diff，按实际可见目标打开长Diff；后来真实滚动控件/历史窗口可见全部四publication，未误报原发布丢失。candidate01是首次原生测量尚未稳定的行号/空白重排，candidate02独立稳定原图已正确，不能称首帧无重排。candidate03..06本人复核深处双Find/PageUp、off/on、共同24行展开后上翻，均稳定对齐；未强制清浏览器字体缓存，不能宣称全浏览器冷缓存验收。

真实computed诊断仅作为归属：候选Diff两侧--mono的JetBrains/Noto、13px/18.2px；Code、Notebook、源文件编辑器、普通版本文本查找与ResourceTextPreview均同--mono、13px/19.5px。Find输入仍Geist/Noto/11px。font family统一，没有顺带改变各surface既有行高/字号。candidate07/08真实Code搜索review并Next定位、candidate09真正Notebook代码单元格（不是只看Markdown）、candidate10..12不等长Diff插入删除/off-on/public31展开/尾部均本人看；候选113随后CDP鼠标事件超时且截图报告0宽，candidate13未产生截图，不把它当产品功能通过。

按已读浏览器故障文档仅用自有新页114恢复，没有要求用户前台/操作任何用户窗口。candidate14是源入口调查时的会话摘要而非已打开编辑器，15/16是定位滚动的观察，均不得当文件编辑器验收。实际通过Explorer真实before目录与Enter Open进入handover文件：candidate17原生输入临时# font review，真实Save可用/Unsaved changes；18真实Disk→Draft对照；19版本全文查找font review、native source定位第218行；20真实Control+z恢复原文/No unsaved changes，未保存草稿到磁盘。相同原始四程序文件的完整bytes在后续独立checker再次保持。

再通过真实文件chooser把本批公开合成Code下载副本加入本地Composer草稿，实际Review attachment进入ResourceTextPreview（candidate21），正常看到readonly源码与--mono；真实下载并移除草稿，没有Send、没有合成消息。candidate22真实简中/Light长Diff稳定对齐；23同宽inline/nowrap实际阅读、24切至真实另一OK/空闲任务、25返回同一画面，DOM只读metadata root均2325.333251953125/left0，UI依据为本人原图，不做几何断言。恢复两origin真实English/System，关闭全部自有111/113/114/115；原九页及过程中另出现的非本批112保持。旧111重新绑定超时后用自有115恢复同origin偏好再关闭，不刷新/重启旧冻结来源。

四份实际原生导出Code/Notebook/两Diff加一个真实附件预览下载共5文件。912664生产artifactExports全bytes与四原生下载一致，附件下载对真实公开输入全bytes一致。52662a实际执行Code下载及从真实ipynb提取的完整code source，均得到完整三记录；原生Notebook4.5的完整Markdown/source保持；两个真实patch分别git -c core.autocrlf=false apply --check -p0及apply后源码各等实际after，再实际运行全部业务输出相同。没有自行生成替代下载、只查扩展名或用模型自述当正确性。

自有UI宿主48661→13ea1b/0且0 Provider，observer47574→3f1c48/0；3e60c3随后source health200，17次精确Sol streaming中16 HTTP200 EOF和初次1 fetch_failed/status null全部终结，失败底层原异常未保留，原因明确未知；不是全部17成功。源9930→d55c7c/0正常stop，成对副本退休且原auth/models全bytes保持，13 durable logical done。b2a618仅冻一次MessageStore全部16消息（pre2/main14），e67cdd仅冻一次92表/89文件318425 bytes/2 Git项目/4完整trace；d2d350空UI宿主仅冻一次。旧1229加本批16完整事实只读保护、证据/docs/范围提交与正常上游同步推送继续执行，不重开或重冻任何来源。

原保护5602→82a874实际0：旧1229+本批16共1245完整唯一消息、所有原SQLite全行/完整文件bytes/实际Git状态与trace保持，五实际下载原件与副本全文保持；本批空UI来源全事实保持且0请求。7bbce2当前docs0；1dc883安全证据通过，150成员/4521367原bytes/3616247 ZIP bytes，33本人原图/5实际下载，credentialHits0。归档record为写入时快照，后续Git交付回执留在外部scratch，不伪造归档已含未来提交或push结果。

最终范围9文件仅两产品消费规则、当前字体架构、本记录、三索引本批追加及对应artifact README/ZIP。原产品字体族定义、依赖、版本、锁文件和各行高不改。继续正常commit、新鲜fetch普通upstream merge与完整pending集合复核、必要检查、正常push原join及独立真实远端，保留171原删除、五原脏索引和三个原未跟踪目录；不创建发布、tag或PR。


## 并行主线变更核对与当前基线验证

首次stage原3fb9fc因三共享索引新增0.1.62发布条目而安全退出，index保持空。当前HEAD/upstream均82cd5cfafd48953201b7d88ed7a0f03e6f44ad11，属于已在远端的独立发布准备，不是本批待推提交；其后另有release规格的工作区改动，完整保留且不暂存。全生产src差异检查为空：overlay、util、opencorvus与SDK源码无改变，锁文件只八workspace版本字段变化；26文件主要版本/日志及CI浏览器准备，不涉及本批两个产品源码。原本人33图和四真实publication/五下载继续证明相同消费实现的行为，明确这些原图的构建版本是0.1.61，不伪称截图已运行0.1.62。

concurrent-baseline-reconciliation.json逐项证明原五索引所有原raw bytes保持，仅增加82cd已提交插入并排除本批唯一追加；保留原捕获原件，另存reconciled-user-indices作为后续范围暂存的用户基线，不覆盖工作区。当前未执行commit/push。现在按已合入0.1.62重新建立独立candidate-source-v2并正式SDK/Node构建、完整types；因全部字体消费/导出/业务源与依赖版本未变，不重开、重冻已退休源或重复旧模型任务。若新构建或差异出现行为变化，再启动全新正常隔离服务验证，不能借用已退休数据库。

当前基线重验完成：局部overlay-only快照的SDK首轮6b5ff1/1因缺canonical platform-artifact-tool-ids.ts（尚需完整后端generate-openapi入口），已明确是本地快照范围不足；随后改用仓库正式完整SDK入口，原55202→32173c/0，生成工作区无tracked差异。完整overlay types原74529→7375e8/0；82cd加本批两产品文件的正式Node原47017→dea2dd/0，58.92秒完成。current-baseline-provenance-v2.json核对四包全部生产src树未变，两个实际字体消费输入在原人工候选、新候选与工作区全bytes一致。没有把源码资格当UI行为通过，也没有新增模型请求、重开旧来源或声称新构建做过另一遍视觉验收。原手工验收界限继续适用该完全相同生产实现。

# 长 Diff 换行与翻页对齐调查

## Recall

用户要求本人持续按批次迭代直到明确停止，不用子agent、新聊天、branch或worktree。现有成对凭据和完整模型目录可用于精确openai/gpt-6.1-sol真实流式任务，请求次数不限。先读现代码/测试/当前架构/历史、完成根因影响分析落spec后改产品；UI只本人实际CUA操作与原截图人工复核，不新增/运行UI自动化或几何断言。非UI仅聚焦正向真实合同。凭据不进prompt/log/spec/提交；不合成消息或host流程gate。保留原171删除/五份脏索引/三个未跟踪目录。自有改动范围提交、新鲜fetch普通upstream merge/完整pending审查/正常push原join/独立真实远端后继续，不创建Release/tag/PR。

前批7b9ef63ff4432f6bb7880a466f4042433b16f44b已完整推送：唯一bounded200/captured authority/canonical Diff reader保存两侧native选择/scroll、root读位、换行意图及真实公共展开配对；native ChangeDesc来自mounted Merge真实changes，无另一份文档。真实最终v6页面root1629.5/右42.5/nowrap跨实际另一OK/Idle返回、两侧选择继续、public24行共同展开退休返回、中英深浅和17113字节native patch真实git apply/程序全24 records/total12通过。13文件424新增11删除；477成员ZIP13544193原字节/10079120ZIP字节、77原图本人看、六实际下载、1209条唯一完整消息全事实保护，31纯项125断言/正式SDK Node/完整types/docs/所有正常push hooks通过。

前批原push55194→cad217实际0，独立344826实际HEAD/upstream/真实ls-remote同7b9ef63、0/0、index空、171用户删除/五原脏索引/179状态保持。前批所有业务/观察/七空UI宿主均正常stop原join0、所有自有95..104页已关、实际English/System恢复、其他14/18/20/26/29/33/38/66/77九页未动。三个真实来源39精确Sol HTTP200 EOF、32 durable done（13+7+12）、39新增完整消息只各冻一次；最后source原25573/P24424/49770→da1b35已退休，不得重启/重开/重冻。旧1170+39=1209及全部原表行/文件bytes/Git/trace只允许只读保护。成对副本已退役，原auth/models完整保持。

前批明确未修的原版本缺陷：准确相同217行/18976字节原/改源码，native初始39行折叠，双侧Find深处后稳定错一行；向上PageUp可错两行。未修改HEAD ba基线在同准确来源也复现，排除了reading恢复作为唯一原因。候选一只把即时measure改既有scheduleMeasure，仅部分顶部已展开场景通过；候选二再纳入adjustSpacers自身heightChanged，首次深处通过但稳定PageUp仍失败。两候选已精确撤回，正常安装后两runtime全bytes等于原已交付native package；bun.lock/package.json/版本没变。不得复用它们的局部成功当最终结论。

旧原生日志证明一次spacer dispatch预测docDiff0，而应用后两侧contentHeight相差18.1953125；原侧移除2.4973958333332575/加0.1732886904762836的widget本应仅降2.324107142856974，实际降20.51941964285652，说明屏幕外height map重新估计不仅改变widget。该现象有代码/元数据，但“再调度一次即根治”已被页面否定。旧日志未明确标记每条Merge实例/当前frame标题；新诊断必须绑定实例与可见目标，不能混用此前两publication或不同折叠状态。上游6.1.3明确要求全document spacers，避免scroll popping，不退回清空屏幕外spacer的旧算法。

新scratch C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261207-diff-wrapped-alignment。恢复时先重读本Recall，核对原进程/已join/冻结/具体命令，不重做前批交付、不恢复未通过native补丁。当前仅调查，无本批产品改动或模型任务。

## 已读资料与生产入口

当前07-panel的唯一Diff合同、DiffArtifact完整代码、ArtifactFrame与原生Merge 6.12.2的updateSpacers/listener/scheduler，以及实际view 6.43.14的height map、ViewState与DocView测量/虚拟gap实现均已读。全仓生产代码排除test目录搜索new MergeView唯一命中DiffArtifact.tsx109；ArtifactFrame用同一个section原生popover展开，未复制其孩子。单个Work仍可能有两个不同publication，各自独立Merge；新日志要区分真实实例。

已读12-03-diff-patch-handoff、12-04-diff-search-return和前批12-07-diff-reading-return的根因/失败与交付。当前view.lineBlockAt不触发readMeasured，viewportLineBlocks为当前native缓存；elementAtHeight等另有测量语义。updateSpacers按全部chunks的unchanged起点对齐、以old spacer offset预测新geometry，公共长段额外viewport anchor，最后doc尾高度平衡；compareSpacers按位置/实际高度决定dispatch。view的state decoration变化可重建屏幕外HeightMapGap，原生估算受换行/字宽/文档区域影响。对最终真实偏差究竟来自该重估、缓存/测量次序、widget边界还是多实例记录，根因仍未知，不先指定方案。

已查官方primary来源：https://raw.githubusercontent.com/codemirror/merge/main/src/mergeview.ts 、https://raw.githubusercontent.com/codemirror/view/main/src/docview.ts 、https://raw.githubusercontent.com/codemirror/view/main/src/viewstate.ts 与上游CHANGELOG。技术决定以本仓锁定包和真实运行为准，不因存在新版本即升级，不用scanLimit改变几何（前批准确source的500/2000/默认from/to都相同）。

## 调查与验收计划（实施前）

新隔离正常recovered开发/ui来源，使用已正式构建且与7b9ef63所有变更源码完整匹配的前批candidate-ui-v6；启动后全部HTTP资源逐一全bytes资格。只复制公开合成原四文件，不复制DB/消息/凭据内容到项目，不重开任何冻结旧源。完整auth/models成对复制到新隔离home，分别证明Provider凭据可用、目标模型已投影、实际请求精确Sol流式后，本人真实Send请求读取现有两版、实际运行逐字段核对并自然发布唯一全源码native Diff，不更改源文件。完整schema/tool输入/结果/GET/Message归属和两侧全正文对真实文件核对，模型若复制错则保留原事实，通过真实可见消息纠正。

本人真实页面建立folded39初态、wrap深处双Find、PageUp/PageDown、不同区域和公共展开/初始顶段状态，各稳定原图与可见publication绑定。在scratch复制真实native包作仅诊断版本：既有计算值和状态metadata增加实例ID、frame标题/展开状态、doc长度、viewport、old/new spacers、原有height/gap值及事务/帧次序，避免额外几何读取影响时序；不注入浏览器私有app state、DOM写入或UI断言。用正常/UI新空宿主和当前Connection设置连接仍在线真实来源，不伪造publication或消息。诊断不能当最终交付构建。

得到可证实数据后补齐可观察现象、直接触发、完整控制/数据根因、旧路径不足、定义/调用点/同语义实现、公开合同/数据/测试/文档/交付/风险和不适用项，再做唯一实现的最小修复。避免固定像素、文档关键字、反复timer、次数上限、host workflow gate或第二套布局事实。保持全document原生spacer设计，若需改策略先解释与上游旧缺陷的关系。不以偶发/模型自述/单个场景成功降级。

最终正规Node构建与完整types，真实页面人工复核folded与expanded公共段、深处Find/上下翻页、语言主题切换与Work退休读位/两侧选择、真实native patch下载/全正文/实际git apply和原业务运行。正向native不可变数据与当前31项store合同只补充，不能替代UI验收；几何/DOM/源码/组件UI测试禁止。无数据库格式/协议/LLM prompt或执行调度改动的当前证据；若出现Task/Mission/Session调度/恢复/终态异常则立即全入口/轮次/重试/并发/项目隔离横审，不用UI动画帧问题代替执行调度证据。

结束时关自有页面还原偏好，正常stop原join/health/drain/成对副本退休，新全消息/全表文件/Git/trace各冻一次，旧1209完整原事实保护。安全证据/索引/当前docs/范围提交/上游同步/普通push及独立远端后自主下一批。仍失败时不得宣称本批对齐已修；未经证明的候选不交付。

## 新源预检与真实输入

bd4b1a保存179状态/五原索引/两自有追加，四public文件18976/18976/16963/1506 bytes分别与前批已冻结公开原件完整相同；所有本次变更源码全bytes与已正式v6归档相同、实际native两分发仍原已交付版本。80f8a8当前docs0。新原33816/P41856/61964正常recovery ready，d003ef分别证明usable credential、projected catalog、actual精确gpt-6.1-sol streaming；预算null，凭据内容不输出。直接复制的旧资源checker残留s.parent/candidate-ui-v2导致edbefb失败，已改为实际runtime/preparation声明的真实目录，逐项446路径及完整HTTP bytes与已合格v6清单一致并核对真实原构建join8939→99c90b/0；17a8c8重跑通过，没有接受空目录扫描。非产品故障。

72ce52创建真实Work ses_hQqoohsNfpKj9nISclQh/prj_hRyFX00Z5XLLBBeKk8gW；observer原67651/P35464真实200 listening。本人105正常侧栏选择该Work、输入并Send，alignment01真实输入/02请求提交/03稳定Running与原生Read进度原图均已看。初始02在首个异步状态到达前仍Idle但已出现Stop，随后03正常Running，当前无证据把该瞬间截图降格或升级为已确认执行收敛缺陷。未操作其他九页，无viewport覆盖。

下一步scratch诊断包保留本来所有调度/dispatch，仅为已读取native block值和现状态metadata加唯一实例号、实际frame标题/展开属性、真实docs长度、事务height/viewport/spacer标识及已有帧前后顺序。读取viewportLineBlocks/cache、gap的已有style字符串，不额外读取DOM几何或调用私有layout刷新；不是UI自动化或最终候选实现。当前仍无产品改动。

02b215诊断副本真实source为已安装merge6.12.2，Node语法0、依赖各绝对真实target，私有.mts配置引用只读v6归档，仅替换诊断native副本。正式Node诊断构建原83398→0f53bf/0（1分17秒）；正常空宿主原60975/P34152/57956，f580dd全部446资源32365473 bytes全相同。本人106真实Settings/Network Saved到61964，尚未将错误正文当目标页面复核。所有原生调度/dispatch逻辑保持；该版本不能直接作为交付候选。

真实Task首轮17ccaf完成6条main消息/stop，art_g0Vd4IcyF00UI6jeSJcE通过生产schema/真实tool输入结果/GET/Message归属。03a05f完整业务checker失败；78f8a8定位原侧18976 bytes/15148 chars全部相同，修改侧18929 bytes/15101 chars，在第156行STEP20备注少一个47字符重复片段（真实7段，发布6段）。完整两真实源文件未变、真正程序运行已完成，不能把模型“已核对全文”的正文当source证据，也不能用这个差异判断UI错位。新的全正文检查器使用独立事前固定对象核对CLI24记录及24函数×4输入，每个后续receipt路径与wrapper label区分，避免前批native-handoff同名覆盖局限。

本人105实际输入并Send可见纠正消息（alignment04原图已看），要求保留原发布、重新读取并发布“handover_trace.py：长行阅读对照（订正版）”，不改文件；保存完整首错误publication，后续检查既要证明原记录全保持，也要证明新两全文和实际文件相同。当前正确订正版仍待到达。查publish-interactive-artifact.ts真实两生产入口均只接inline content并调用同canonicalizer/persist，没有文件路径输入；本批未据此改producer协议或增加host代写，文件原文发布能力如需扩展须独立完整方案。现仍仅调查。

## 绑定目标后的稳定触发与估算偏差

a4c011真实第二publication art_g0Vd4KG6C00nm4IE7RYZ/main12消息/stop；5ef7f3完整正向核对0：两个18976 bytes/217行全文相等、每版真实CLI0/完整24 records/total12/96个独立函数调用，四原文件保持；首错误记录全字段保持。没有覆盖旧发布或以payload字数替代全文比较。

本人105/106对该准确新ID操作。alignment05/native01初始39折叠；原/改Find分别review_step_20、STEP-20，Enter/Escape，alignment06/native02初次深处对齐，随后PageUp的alignment07/native03也对齐。记录该成功控制，不把前批失败强套为本次初始必现。接着两页面各真实关闭换行，alignment08不换行控制截图，再各开启换行并独立稳定截图：alignment09原页面错一行，native04/05诊断页也稳定错一行（方向可能因测量次序相反）。十余张新原图全部本人看，无UI自动化、计时等待断言或像素比较。

诊断184条原日志按实际frame标题/immersive=true严格归属，88d434提取准确docs15148/15148的实际实例3，共127目标事件；其他实例1/4为错误正文15148/15101，实例2为准确正文另一生命周期，不混入结论。native05真实root4769，两侧top同-4633/scrollerTop皆0；内容高5285.765625/5303.9609375，说明一行差来自内容布局而非独立滚动。

最后目标spacer事件1796600825444在同native实例3：before内容高5340.175755338067/5303.791889880952，计算的全部后半unchanged起点相等、predictedDocDiff0；after却5285.769866071429/5303.965178571429。原侧旧spacer集合含pos2005的18.02202380952383、2537/3069/8389各0.173288690476左右、doc尾18.188552957114553；新集合为3069/5197/8389各0.173288690476左右及doc尾0。widget净变化不足以解释实际额外减少18.1953125；变化发生在viewport.from12556之前的offscreen旧装饰位置，view.applyChanges会重建该处的HeightMapGap并重新估算换行。源码HeightOracle.heightForGap按整个gap总长度/行数取ceil，分段改变时估计不具有可相加性。组件假设移除/新增spacer只改变widget高度的offset预测因而失效；原listener再明确排除这些spacer事务，最后停在该差异。直接触发/控制与数据链已绑定真实目标。

此前“全部纳入帧调度即可修复”有真实失败，不能再次作为交付方案。下一步仅在scratch重建这个已撤回候选，保留同样实例/事务日志，对完全相同准确正文与换行循环观察其后续帧：判明是仍跳过更新、反复重估/振荡、还是另一个边界。该实验分析范围仅Merge唯一listener、已有scheduler/cancel与spacer/heightMap的关系；无新增业务状态、权限、Provider、DB、协议、host流程/重试次数/固定像素。风险为自身帧链未收敛，只在自有新空/UI宿主运行，真实截图和日志决定继续；不改tracked补丁/产品代码，也不把这一已知不足候选包装为最终修复。最终策略仍需解释全document spacers旧上游合同，不能简单丢弃屏幕外间隔。

待核查的帧入队顺序：native EditorView.update在通知updateListener前requestMeasure；updateSpacers先dispatchA再dispatchB。旧候选把a的spacer update也立即scheduleMeasure，而Merge的callback在调用measure前已把measuring改回-1；于是A原生测量入队→Merge后续对齐入队→B原生测量入队，仍可能在下帧只完成A测量时对齐，并非“同帧后”就天然等到双方。只有实际目标日志证明该顺序及失败关联后，才考虑把一对spacer派发作为一个原生测量周期：保持pending标识直到两侧派发完成，再以真实deco变化为依据统一安排后续对齐；沿用compareSpacers/已有frame cancellation，不新增次数/轮询/高度算法。此项是待验证解释和候选边界，尚未实施或宣称正确；不得退回只改一行scheduler的旧结论。

## 候选反例显示持续估算振荡，扩大到原生 HeightMap 根因

仅scratch的旧候选重放3c1ac2语法0，原59539→856065构建0，新空宿主原38669/P28024/64589，7a7cfa全446资源32365427 bytes过。本人107正常Network Saved同61964、同准确订正版。scheduled01原39折叠，02深处与03上翻暂时对齐，但真实off/on后04/05稳定错两行。无进一步输入，两份500条末端原生日志最后timestamp相隔15秒仍更新；因此不能称“停止在错误状态”，实际是持续rAF振荡。107已关，English/System无改，其他105/106保留，任务来源未动。

67a117按实际frame标题/immersive目标只提取instance3/docs15148/15148的252事件。每帧before/after高度[5394.421875,5358.03125]与反向之间交替，普通native更新heightChanged=false、viewportChanged=false；下一个spacer事务仍把高度反向交换。首侧spacer事务measuring=-1、次侧70017等真实frame句柄，验证了入队在两侧派发之间的机制，但数据还表明相同屏幕外pos2005/2537的约18.1953125高度在两侧反复搬移时，真实height map净变化36.390625，预测仍0；单纯把帧放到双方之后尚不足以证明解决这一非线性重估。撤回“只需协调后继帧”的充分性推测，当前不实施该新候选。

继续读锁定view6.43.14和官方heightmap.ts：HeightMapGap.replace/HeightMapBranch.replace与mergeGaps会在移除block装饰后合并相邻gap，并重算ceil估计。NodeBuilder.blankContent虽标SingleLine，mergeGaps仍可把该单行节点与邻gap合并；HeightMapText.replace已有保留单行高度的现成逻辑，须判清为何本路径没有保留。下一份scratch日志只记录真实ViewState.applyChanges的frame/side/原生范围、既有gap合并输入、原生estimate结果和单行节点标记，仍不改原逻辑或多读DOM几何。目标是直接证明哪次gap拓扑变化产生额外一行，而非继续猜Merge scheduler。

影响面提前搜索：overlay生产new EditorView只有通用CodeEditor构造，new MergeView只有DiffArtifact。CodeArtifact、Notebook及文件/资源预览经通用CodeEditor使用同view包；若最后需改view的共享高度机制，须同时考虑这些只读/可编辑、折叠/展开与换行路径并做相关真实页面复核，不能以单Diff场景通过当通用已正确。当前package未patched view，merge原已交付patch保持；没有任何产品、lock或package改动。官方网络CHANGELOG首条仅6.41.0，不能把该缓存页面当仓库6.43.14后的更新证据，不做盲目升级。

## 根因收敛与稳定间隔拓扑方案（实施前）

HeightMap日志副本f0ebc2语法0，原96328→6acf9e正式Node0，新正常空宿主原41458/P19160/62343，2a5b4e全部446资源32366759 bytes过。本人108正常Connection form Saved至61964（Network同时有proxy Save，按观察到的真实connection按钮精确操作），heightmap01初始39折叠、02上翻控制、03真实off/on后稳定一行偏差，原图均已看。412条高度图/73条真实gap合并/88条Merge日志已保存，均来自原逻辑，仅记录既有值，无新几何读取。

c3a2cf实际目标view5/6、48个高度图事件；关键event98为原侧docChanged=false，仅5个零长度装饰位置变化。pos2005的单行blank flags6（SingleLine|Outdated）与前length529/height181.953125的gap合并，再与后length530/height181.953125的gap合并，得到length1061；oracle在相同wrapping=true/lineHeight18.1953125/lineLength72.2415593879038下估成363.90625。旧两个gap加保留的空行估算是181.953125+18.1953125+181.953125=382.1015625，差恰为一行；该合并又在同view的全部其它source不变时随spacer移除发生，解释最后额外下降18.1953125。两侧oracle相同，排除把字宽不同当唯一根因。42dac2同目标instance3的最后after5285.769866/5303.965178与人工一行错位相符。

根因应修在Merge对原生估算高度的使用方式：现updateSpacers只为需要留白的一侧发widget，需要零高度时删除对应节点；这改变了文字height map的分段，触发本来允许近似且非线性的gap重估，破坏“只增减widget自身高度”的offset前提。开启额外测量会在两种分段之间振荡，不能根治。view估算本来不承诺对任意重新分段可加，不改全体CodeEditor的估算公式、gap算法、版本或增加公共cache；通用CodeEditor/Notebook/文件编辑器的实现因此明确排除本次产品修改。

计划仅改既有merge6.12.2的updateSpacers：对它本来就检查的每个真实unchanged起点，两侧都保留原生Spacer装饰，实际需要的一侧使用计算高度，另一侧为0；doc尾同样两侧各保留一个非负高度Spacer。使用原来的epsilon与compareSpacers，offset仍按真实新旧高度计算；原全document遍历、viewport长公共段同步点、native state字段、原listener/帧与destroy取消均保持。零高度节点保留同一个文字分段边界，避免因留白变0而反复拆合文字gap；没有第二套高度模型、host定时器、固定像素、文档关键字或shadow state。

所有定义/影响：updateSpacers仅由私有Merge.measure调用，ESM/CommonJS双分发需相同；唯一应用生产Merge构造为只读DiffArtifact。既有折叠按钮/选择显式展开补丁、阅读owner/queries/原文/导出/locale/权限/Provider/数据库不改，公共类型和迁移不适用。零高度Spacer无文本/焦点，实际DOM仍由native viewport虚拟化；state节点数量为现chunks/同步点的线性量级。风险是空行/长公共段viewport anchor、doc尾与inline/expanded宽度变化，必须真实复核；不以本217行场景代替所有边界，尤其实际展开39公共行、上下滚动、换行循环、语言主题与Work返回要覆盖。

先在scratch日志候选只替换该唯一算法分支，用原view与原Merge调度做同源对照。通过后才正常Bun patch实际6.12.2、双分发安装全文/语法资格、正式SDK/Node/types及真实无日志候选页面复核；若失败则保留并继续分析，不交付假通过。非UI原生不可变数据/store31正向合同保持，UI几何只实际交互/原截图人工复核，不新增任何UI自动化测试。

## 稳定间隔候选的人工实测与正式实施

scratch初次构建wrapper保存exit0，但上下文恢复时原tool session号不可得，未伪造join；确认构建原94312→5e3f39实际0，独立新正常空宿主原11952/P25168/63338，1ed33b全部446资源全bytes通过。本人109真实Connection Saved至同61964准确订正版；stable01..16原图均本人看。初始39折叠、两侧Find深处、PageUp、off/on、public24共同展开、再次PageUp、内嵌窄卡、展开宽卡、Control+Home原生选择共同展开39段、继续PageDown和off/on均稳定对齐。随后真正切至另一OK/Idle任务再返回，stable15首个尚未完成native测量的画面有瞬态错行；独立stable16稳定后恢复准确行号与两侧对齐，保留两张事实，不宣称首帧无重排。stable08文件名误写inline，实际仍展开；stable09才是真正收回内嵌卡片，未替换原图。Close首次按可见文字找不到，按实际完整无障碍名称完成，属于操作修正。

原日志stable-native-wrap-cycle/after-return-settled按frame、immersive和准确docs归属，最终双方5303.4453125及8468.8203125等真实contentHeight分别相等，原listener仍measuring=-1，没有旧调度候选的持续rAF链。返回期间原生异步测量仍会依次出现双方不同估算值，收敛后既有spacer路径达到一致。该日志是根因诊断，UI通过依据为本人上述原图，不设置几何自动断言。

据此开始正式实施，仅正常Bun patch双分发同一updateSpacers分支，保留原生listener和全document设计，所有诊断metadata/log只留scratch。tracked patch/lock/package先保存并审查原差异；正常patch commit与frozen install后核对实际两runtime全bytes和语法，再正式SDK/Node/types与无日志真实页面交付复核。当前未增加模型请求或生产消息、协议、数据库、权限与配置。

## 正式修复与真实功能交付

e6e337精确保存原tracked三文件差异空及两installed runtime全文，593c0c正常bun patch显式6.12.2；a1b014仅canonical非链接目录修改ESM（ECMAScript Module，ECMAScript模块）/CommonJS同一算法并Node语法0，da6f23正常patch commit。Bun额外收进空.bun-tag，审查后精确删除该三行无关标记，cc18d7正常frozen install0；ccd5e0→a78dc8确认actual overlay安装两runtime全文各等预期，lock与manifest原bytes保持。既有native折叠/选择补丁保留，未改变调度。

product-positive-contracts 4c54b5/0：31项纯不可变数据/当前store正向合同125断言。SDK正式构建原75608→248d66/0；正式Node原6474→df8aa7/0。首次types工具用了错误的overlay本地typescript路径而MODULE_NOT_FOUND/1，保留原失败log；改为package声明的bun run typecheck --incremental false，原84699→aaacd0/0。无UI自动化、源码UI文案/几何断言或renderer-surface检查运行。

正式无日志UI原74038/P28476/62426正常recovered开发/ui，f705d7全部446 HTTP资源和冻结product-ui逐一全bytes一致。本人110真实Connection Saved至同61964，不复制凭据给UI host；product01..19全原图本人看。217行准确订正版初始39折叠、两侧深处Find、PageUp、off/on稳定循环、public24成对展开/再次上翻、Control+Home共同39行及Control+End尾部、中英与Light/System均实际操作；不等长第三publication同时复核插入/删除/尾标记和换行循环、public31共同展开与尾部。自身105/106/107/108/109/110均关闭，其他九页14/18/20/26/29/33/38/66/77保持；实际English/System恢复。

阅读返回证据须按同一布局解释：product11文件名误写tail-return，真正画面是展开宽度重排后的第18段，不能声称保持了关闭前宽窗口的尾部内容锚点。当前既有合同保存的是实际root像素与native snapshot，不是跨宽度转换的源码锚点。追加固定相同inline宽度/nowrap的真实往返：product17读第14..18段，18真实OK/Idle另一任务，19返回同一画面；DOM只读诊断before/after均root2134/left0，双方own scroll0。验收依据为本人原图，不加DOM自动断言。跨宽度的任意内容锚点保持不在本批新增能力中。

为覆盖不等长边界，a23319提前生成两份独立public源码49行4147 bytes/53行4304 bytes及固定三记录oracle，本人109用unequal01真实Send发可见追加要求，不改此前四文件或覆盖原发布。Sol实际Read/CLI核对并自然发布art_g0Vd4Ws6300Z7QP7ewOO“unequal_review.py：不等长边界对照”。2cbe70生产schema/canonicalizer/Tool输入结果/GET/Message归属确认三完整记录；d6d240/0最终checker：订正版217行两全文对实际原文件全bytes、两版实际CLI全部24 records/total12、各96函数调用；第三publication两全文对先验49/53行固定源码全bytes、真实CLI三完整记录[-13,0,17]/note/status；首错误publication完整保留，原四文件全保持。

本人110真实菜单下载两原生patch，473b28/0逐项对生产artifactExports输出全bytes相同。b21c3e/0分别真实git -c core.autocrlf=false apply --check -p0及apply，结果全文各等真实after，再实际运行完整业务输出相等（长例24 records/total12与不等长例三完整记录）。不是只检查导出扩展名、模型自述、字数或摘要；没有手写替代下载。

本批来源所有20次精确gpt-6.1-sol流式请求均HTTP200 EOF，原可用凭据/完整catalog/实际模型预检保持；16 durable logical done。自有四活跃空UI宿主与observer正常stop：60975→7f27ad、41458→3e8772、11952→fe682c、74038→5a79c1均0且各0 Provider；旧失败调度宿主38669→5c67ee此前已正常0。observer67651→39c3fc/0，ec9f26确认随后源health200、全部真实reader EOF再正常stop，原33816→b69d2d/0，成对副本退休且原auth/models全bytes保持。a6d0ab仅冻一次真实生产MessageStore全部20消息（pre2/main18），172709冻92表/91完整文件345031 bytes/2实际Git项目/4完整trace；14b9b5仅冻一次五空UI宿主。旧1209全事实与本批20的只读完整保护检查、文档/范围提交/普通上游同步推送继续完成，不重开或重冻任何来源。

原保护45751→f535e2实际0：旧1209与本批20共1229完整唯一消息、所有原SQLite全行/完整文件bytes/实际Git状态/完整trace保持，五空UI来源均0请求并保持。ee9af6当前docs0。证据packager初次把目录real-applied-handover_trace.py误匹配成方法文件，读取PermissionError；已加真实文件类型判定重跑原packager，未删除失败事实或改业务checker。81a6e0归档通过，240成员/22738566原bytes/8464628 ZIP bytes、58本人所看原图/2真实下载、credentialHits0。归档记录是写入当时事实，后续Git交付回执存外部scratch，提交不含凭据、模型目录、私有Provider原请求或完整私人消息。

范围8文件仅native Merge补丁、当前07-panel合同、本记录、三索引本批追加、对应artifact README及ZIP。无版本号或发布流程；普通commit、fresh fetch/正常upstream merge/完整待推送集合复核、必要检查和正常push原join与真实远端核验继续执行，保留171原用户删除、五原脏索引和三个原未跟踪目录。

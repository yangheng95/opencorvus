# 目录树节点属性的阅读与检索

## Recall

- 用户要求本人持续迭代到明确停止，不用子agent/委派/新聊天/分支/工作树。已授权配对现有凭据和完整模型目录、精确openai/gpt-6.1-sol全流式请求不限。先根因影响/spec，再有证据修改；真实桌面交互截图本人复核、聚焦正向非UI测试、清晰提交和普通上游合并/正常push原0/独立远端核对后继续。
- 上批28042a4c0638945ae79d40bfa6a2eba069ca0d64 push64413→779242/0，独立71452→06cf5f/0，HEAD/upstream/实际远端一致0/0、index空、原178状态及五个用户索引保全。本批保全入口model-announcement-region/verify-originals.py；不得重开任何已冻结原任务/改数据库或trace。当前原178项均无关，本批只精确暂存新增内容。
- 已读2026-11-27-tree-source-review Recall及结论、TreeArtifact、artifact-tree纯数据测试、json-artifact、ConversationArtifactInspector调用、schema TreeNode/树引用约束、artifactExports、07-panel现契约、Disclosure/现样式与两语言面。原生产物和JSON检查器共用TreeArtifact，JSON转换器只产生label/description，无metadata；现六个纯搜索测试是数据逻辑，允许聚焦正向执行，未发现此路径UI自动化。
- 全仓定义/调用搜索表明TreeNode公开metadata为string/number/boolean/null标量，持久schema和全量JSON导出保留；TreeArtifact只展示label/description，createArtifactTreeSearch同样仅搜索这两字段。旧真实树验收把bytes/kib同时放description和metadata，因此未证明仅属性数据可读/可搜。这是线索，尚待真实模型输入、API/schema和基线桌面证据确认，不能凭代码直接宣称实页失败。
- 持续使用benchmark-debug-template、computer-use。不新增/运行任何UI自动化/DOM/截图断言；仅自有隔离服务/Chrome，不动用户进程。首个调查命令路径猜测失败已改按rg --files真实路径，不以工具失败当产品缺陷。此前build/typecheck不替代本批视觉验收。

## 实施前调查、影响与验证方案

1. 新建独立真实Work，配对auth.json和models.json，分别验证可用凭据、目标模型投影及实际请求精确模型。使用已交付bundle的项目开发/ui服务；本人自然发送读取六节点合成设备清单并发布tree@1的任务，不重用已冻结任务。原数据包括仅metadata中的serial/owner、0/false/null/空串和一个长说明；不复制属性进label/description以掩盖展示缺口。现已有成熟生产运行器/事件观察/流排空和冻结脚本，仅私有适配，不另造任务状态机。
2. 实际producer、公开API经生产InteractiveArtifactRecord和artifactExports核对全部六节点/父链/标量；基线真实查看并检索独有序号，再与API事实对照，截图本人阅读。若模型没保留原数据先纠正真实任务，不能人为伪造消息/修改record。直到确认现象/触发点/控制流根因/旧路径遗漏/全影响后才制定实现。
3. 若证实属性不可读/搜，修改范围预计唯一TreeArtifact/纯搜索服务、两语言、原样式/07契约；使用现原生Disclosure/语义列表展示属性，数据和搜索同一已发布metadata，不自造翻译/空值替代/影子状态。查询仍现literal完整子串和祖先保留，不引入另一匹配器。界面控件本地化、作者键值及标量真实内容保持，详细交互需基线后落盘明确。
4. schema/API/导出/DB/迁移/模型工具/凭据/调度并无更改理由。若发现调度/恢复/并发/终态异常立即共享机制横审；目前无此证据。属性展示可能增加高度，需实际六节点/长值/深层/工作台/缩放/语言主题验证，避免把紧凑树变整页表。
5. 非UI搜索语义变更补聚焦正向测试，JSON共享入口核对；实际生产payload/导出和原件为功能证据，Node正式build和类型仅补充。实时观察以无活动180秒而非总时长判失败。原observer先停join0且service health200，再原service停join0/全部流settled/配对副本退役，冻结原事实一次。候选只拷完成DB、0模型/无凭据，并保全原根全部表/文件/完整消息/项目Git和旧链。
6. 本人真实候选核对独有序号/属性键值查询命中祖先、0/false/null/空串阅读、属性收放和层级收放、展开/折回、英文/深色、110%再恢复、全量原生JSON下载进入生产checker。不声明完整ARIA树方向键、移动端或发布；没有真实证据的场景标未知。
7. spec/证据索引同步，当前声明docs检查，范围提交/新fetch普通merge/完整pending归属审查/正常push原句柄退出/独立远端与用户状态核对后下一批。

## 已确认根因、影响与实施决定

- 原88994/PID8816、62336/ui，三项预检成功；真实Work ses_hHintlBBqtG76FdSmrUM自然read/publish，art_g0Vcgg9OM001OwGq6ocf/producer prt_g0Vcgg79X00aWdoDXHzb。生产checker2b112b/0确认六节点/24属性、全部原标量类型、producer/persistent/public API及全量export一致。本人原生Chrome241807440查看树只有名称/原描述，无属性入口；搜索原独有SYN-PUMP-041实际0节点，baseline-tree/baseline-serial截图已查看，native原树保留。不是模型丢字段/未发布/数据校验或查询输入失败。
- 直接触发是合法信息仅存在metadata。控制流从工具schema保留到持久record/API/export均完整，TreeBranch两种叶/分支正文都忽略metadata，纯search硬编码label+description；旧路径把字段同时复制description只证明冗余描述可读，因此遗漏共同根因。属性是作者事实，禁止要求模型每次复制label/description或在host改record补救。
- 全调用审计：唯一TreeArtifact由原生交付物和JSON inspector使用；jsonArtifactTree没有metadata，其现有description和原文导出保持。search六个现有测试为纯节点/父链数据逻辑，新增属性键/标量搜索正向案例，不增加UI断言。schema/API/export已正确，不改公共生产者、迁移/数据版本、权限或模型提示词，不扩网络/图表。未发现调度/终态异常。
- 唯一实施：在同一TreeBranch的叶与分支内容中复用一个局部TreeNodeProperties，使用现原生Disclosure和dl/dt/dd，不把属性按钮嵌进层级summary。默认收起，显示本地化“属性（计数）”，aria-label绑定真实节点名；长键/值自然换行，属性保留作者原键/顺序/完整精度。字符串原样、空字符串明确显示JSON字符串字面量双引号、number/boolean/null显示JSON标量字面量，保留0/false/null，不用真值判断或本地化改事实。
- 属性开合沿现有bounded conversationDisclosureExpanded，键为artifact/node/属性用途，仍唯一现状态owner；新归一化非空查询对当前可见且有属性的节点打开属性，同时现祖先branch展开。挂载同query尊重手动收起，清空保留当前开合，无第二本地信号/搜索前副本。搜索仅扩当前literal子串字段为原属性键和同一标量文本，不改多词/跨字段原契约，也不搜内部ID冒充内容。
- 数据helper和UI复用同一标量表示，当前纯服务不增加宿主依赖。计数使用现Intl按界面语言，仅控件文字翻译，作者键值/文件名不翻译。07-panel同步属性/查询展开合同。真实候选验证叶和父属性、serial/owner/null/false/0、长值/空串、查询中手动折叠后新查、窗口切换/主题/语言、全量下载；未做完整ARIA方向键，不新增特殊键盘状态机。

- 聚焦纯数据801ffd/0八项20断言通过（含原JSON两条真实父链）；i18n3552键通过。首CSS检查81d734/1发现本次新增边框用了不存在的--divider，已按现token面修为--divider-soft；不将其掩作通过，需重跑原CSS检查和最终bundle。首构建/类型原句柄仍各自join后才定结论。

## 本人真实候选验收及证据边界

- 原始业务88994→791541/0、observer85511→6d7ee8/0，observer停后health200才停服务；6次精确Sol HTTP200/全流式/settled EOF、4逻辑done/0重试，配对副本退役且源auth/models完整相等。949f49一次冻结92表26文件209908B；295172一次冻结2session/6完整消息。原Work不重开、不追加。没有Task/Mission或分派。
- 类型17865→7a4907/0；首Node37293→f776db/0后因CSS更正要求重建，最终28204→a4c8b8/0（52.33秒）才冻结candidate-ui。CSS/renderer b1a7e8/0；一次根目录误调CSS脚本c0afd7/1明确只是工具cwd错误，已用package正式脚本重跑，不声称首检查成功。
- 候选40209/PID由receipt保存，50773/ui，公开数据dedfc8/0完整原payload200不变。Chrome241807444本人进入原Work，默认六节点/属性折叠紧凑可读，鼠标展开循环泵属性可读六键；SYN-PUMP-041查询3节点并自动打开真实两祖先与属性，完整0/false/null/首批待检可读，candidate-serial本人看图确认。手动收起泵属性，改false重新展开，5节点含真实产线乙false和两设备；首次typeText追加成SYN-PUMP-041false返回0只是验收输入错误，原生Ctrl+A更正后才作通过，不改产品或掩盖。
- 新查SYN-SENSOR-709：3节点，原note明确显示双引号空串，同时quantity3/enabledfalse/inspectionnull完整。查SYN-VALVE-208，展开工作台长note自然换行，日期原文2026-12-02/owner陈工和12/true可读。窗口内手动收起、折回保持收起，原生Return再展开，均现同一个bounded disclosure状态。切英语深色后Properties/Search hierarchy/3 nodes及无障碍名变化，作者Chinese内容和键值保持。截图candidate-long-expanded、candidate-en-dark本人复核。
- 恢复中文/系统主题，产品滑块100→110真实Value110；初candidate-110仍有原关闭动画中的对话框，保留但不作布局通过；settled及后续实际滚动candidate-110-long-value看到长note完整末尾换行/原日期/布尔，未截断内容。再110→100真实Value100，恢复完成。清除后6节点，真实收起产线甲再查属性键inspection自动显露甲/乙及所有三设备原属性，native完整树保存人工阅读；没有DOM/组件/截图自动断言。
- 在只筛选阀一个设备/两祖先时，从原生下载菜单获得合成设备清单｜节点属性核对.json1699B。af3562/0逐字等于生产artifactExports正文，完整六节点/24属性/原类型等于源，并非可见三节点子集。自有440/444页均关闭，候选40209→e944e5/0、0模型请求/没有凭据复制。
- 原node来源JSON inspector当前转换不含metadata，本批通过现六个原纯数据搜索测试（含原JSON精度与父链）核对其共享语义；未新进入Task JSON文件预览做视觉验收，不把代码共享当实页覆盖。也未验完整ARIA方向键、大规模一万节点性能/深度20、移动端或发布。模型配置暂不可用提示来自无凭据/无目标目录的历史只读候选，不是业务三项预检失败或新产品缺陷。

- 完整原件保护22912→4a01a3/0，92表26文件209908B、2轮对话6完整消息/6物理精确Sol流、4逻辑done和全部原trace/项目Git保持；此前所有已冻结业务/原下载按model-announcement-region链逐层保护。候选PID12160原40209→e944e5/0、0模型。没有新增schema/数据迁移/凭据依赖或发布。

[真实证据目录](../../artifacts/2026-12-03-tree-node-properties/README.md)。

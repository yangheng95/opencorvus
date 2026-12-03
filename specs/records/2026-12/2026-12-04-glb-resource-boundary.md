# 外部几何 GLB 的导入、离线模型与交接

## Recall

用户要求本人持续批次迭代直到明确停止；不用任何Codex子agent/新聊天/分支/工作树。既有Provider凭据与完整模型目录成对使用、精确openai/gpt-6.1-sol、所有请求stream=true、请求次数不限已授权。先真实调查、分析影响/根因并落spec，再改唯一当前实现、聚焦正向非UI测试、真实开发/ui原生桌面交互/截图本人复核、范围提交、fresh fetch普通上游merge/完整pending审查/必要验证/正常hooks push并join实际0和独立远端核对后下一批。不能用UI自动化、模型自述/静态分数替代真实验收；不得制造消息、Host流程路由、fallback、凭据输出、发布/tag/PR。

上一批真实三维制作23精确Sol流/20逻辑done，独立七部件几何/配色/中心/大小、三规范资源与原生下载54312/3951/5278B通过。真实MD操作说明未介绍既有Reset camera、定距相机使底座边角越界。修唯一shared prompt三维交接事实，四入口投影20项45断言、backend类型与文档/架构0；新独立真实Work13Sol流/11逻辑done、九工具/两命令0，自然使用25deg 65deg auto、56行4330B说明正确介绍重置方向与缩放，本人实际展开/旋转/放大/重置/下载三份全bytes相同。真实请求11/13具精确instructions和tool description共享合同，另2辅助请求明确排除。check_model.py两补丁间有Bash，真实reducer回放明确non_normal_step及两原receipt，保持证据约束，没有伪修总量。

原source25219/P28160/49891→2148ae/0、observer68549→b657b1/0后health200；新source31135/P20964/53224→f9b057/0、observer12632→4d9b51/0后health200。两源成对副本退役且原auth/models全bytes保持。生产MessageStore两源23/13完整消息，各一次92表127文件815748B及114文件429867B/全部目录/Git/trace封存。原程序/旧数据库/消息永不重启或重跑。

11文件修复112fdf9e029505b4a3ac6b25ff183d40acfcb3bd已提交c90d8d/0；eb3986 fresh fetch、3963c6普通merge且pending仅本提交；正常push94317→2c7d49 actual0类型/routes/docs/migrations/lease/arch/package/module/secret0。38651d独立HEAD/upstream/actualremote同112、0/0/index空、11范围/78ZIP成员1274017B、171用户删除/五用户索引保留。post85451→858eb5 actual0两源与完整旧链保持，安全入口仅model3d-delivery/verify-originals.py到新目录。凭据和全模型目录不在spec/ZIP/提交。

当前main112，179状态、index空；171删除/五用户索引/两个未跟踪目录和另一授权发布活跃spec保留。另一任务已单独提交并推送8a98cce4d恢复fixture/Temp透传、d75fe5f91浏览器runtime资格；不介入其Mac CI/发布，不声称该Mac成功。上批两专用Chrome页fresh inventory已关闭，旧用户窗口不动。继续已读computer-use与benchmark-debug-template技能。

## 已读资料、全仓搜索与当前分析

已读schema/persist/Model3dArtifact/adapter/Read规范附件/复制和find读取入口、07-panel及2026-12-03-model-assembly-business历史决定。上一批只读资源检查发现persist仅对model/gltf+json调用validateEmbeddedGltf，逐uri检查data；model/gltf-binary当前只校验AttachmentStore规范来源/MIME/digest/大小。native viewer通过真实load/loadfailure投影；历史明确二进制schema不承诺完整GLB语义解码，故不能看到分支差异就断言产品漏洞、增加全格式Host解析门或把原native错误合同藏到服务器。

[Khronos glTF 2.0规范](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html)明确GLB容器仍允许JSON chunk引用外部几何/图像。当前产品公开文档仅对JSON glTF禁止间接资源，二进制策略究竟是有意允许还是未覆盖未知；网络加载本身不能当作未授权泄露事实。没有发现真实网络请求或产品错误，先实际任务验证。全仓glTF/GLB相关spec只有现架构、原装配及上一批，未发现完整二进制拒绝历史合同；相关server协议测试未检索到glTF专名用例，不据此推断错误。未发现/运行UI自动化。

现象线索：单个.glb文件名不能证明离线可用；规范允许外部buffer。直接触发/运行根因尚待自有本地模型和实际浏览器/工具证据。影响范围待验证为所有原生三维发布/查看/下载，以及导入者的资源完整性判断和离线交付说明；暂不变schema/路由/数据/依赖/配置/调度。出现任何调度/并发/终态异常立即横审所有入口、occurrence、重试恢复、串并行、多Project，不降为场景偶发。

## 本批执行方案与验收

先从上一批封存的合成GLB完整读取副本，保留原mesh/材质/几何，将BIN数据另存到本批自有loopback服务，仅GLB JSON buffer.uri指向本批固定资源路径、删除其BIN chunk，以标准合法的外部几何GLB作为合成输入。服务只绑定127.0.0.1，只返回该合成bin，记录实际method/path/origin而不留请求headers/凭据。用当前规范和成熟Khronos验证器在本批独立工具目录验证格式与几何资源身份；不改旧原件，也不预写给模型的离线答案。

真实任务：本人在全新隔离开发/ui页发送一个Work，请读取给定外部几何GLB，识别其实际依赖，完成可离线打开的单文件GLB和部件说明/真实交接、在会话展示可旋转模型。提供的外部资源只属于本批临时合成输入，允许读取；不创建Task/Mission/团队/其他成员，不读仓库/旧项目/标准答案，不要求Git提交。模型自行选择工具和转封装实现，不强制调用顺序、不预置修复代码或伪造工具返回。仍成对复制auth/models、分别验证凭据可用、exact目录投影和实际request model/stream。

本人检查原输入canonical bytes与本地资源服务实际请求，区分模型Bash读取和浏览器发起的真实请求，不能以validator替代页面。交付独立解析GLB header/chunks/asset/buffer及全部uri，对模型生成单文件的实际世界几何/材质与原合成模型比较；在配套资源服务正常退出后，用新专用页面真实加载交付、旋转/缩放/reset和原件下载，人工截图确认全模型可用，并核对下载原件bytes与真实来源。若原输入已被模型正确转为自包含则视为能力通过；不为凑修复改产品。发现真实缺陷时补全触发/控制数据根因/旧实现原因/定义调用/公共合同/数据测试文档交付风险后才定方案实现。

后续按上批顺序自然停observer/health200/原source join、stream和逻辑结算、成对副本清理与原件保持、生产完整消息/92表/全文件目录/Git/trace一次封存；旧链安全输出新目录。聚焦正向非UIchecker和所需合同测试；真实UI截图不能由任何自动化DOM/组件/截图基线代替。spec及相关索引/安全artifact和docs检查同步、范围提交/普通上游同步/正常push/独立核对后继续。本方案没有预定产品补丁，当前尚未进行新模型请求或任何产品改动。

## 首次真实运行发现（实施前）

输入服务21373/P39992/61532仅loopback；Khronos真实8eba9f/14877输出0错误/1警告（NON_RELATIVE_URI）及URI_GLB提示，200取得48216B源几何，6136B外部GLB合法。新source14877/P22560/59028，精确Sol preflight ses_hOi6II5ulGcV9XI8ApWa与paired目录/凭据可用；observer78817。本人新专用Chrome241808018原生发送一次请求，Work ses_hrTfV5ZBCTp4WlRbAN7t/project prj_humeluqD2ByrllhQKuuv，自然检查GLB、创建prepare_handoff.py并Bash0，从给定本地服务真实读取48216B，生成54312B离线GLB和核验JSON，正式发表art_g0VcmAoUA00FUmpfgtmS。6a1fcb actual0独立七mesh几何/颜色/尺寸/位置通过、全部嵌入buffer bytes和原场景JSON完整相同；5d11b9 actual0新GLB Khronos零错误零警告、资源storage=glb。尚未关闭配套服务做新页验收，不把静态验证称端到端成功。

真实文件工具错误：模型为中文说明自主选office.document@1/桌面收纳_离线交接说明.docx，prt_g0VcmAt0x00qCrH16MWm在31秒内结束为tool-execution/Error，原完整failure显示Windows supervisor退出125、CreateProcessW win32=267；不是模型格式错误或OfficeCLI业务返回。现只确定进程没有成功发布ready，工作目录无效的具体机制未知，不能据此直接称MAX_PATH。原临时supervisor目录由正常cleanup退役，保留原自然Tool输入/failure/时间，不重建原目录伪造现场。

已读authorOfficeArtifact→withOfficeWorkspace→ProjectRuntimePaths根→runOfficeCli→Process.runHost/Task→唯一Windows native create_suspended_process。现withOfficeWorkspace确实先mkdir、secure、mkdtemp，再finally清理，不能猜测遗漏mkdir；长项目路径再叠加session/runtime及随机workspace是可验证线索。512710d3历史修的是来源开发运行时准备，不是本次已存在exe的cwd失败。下一步在独立probe目录通过真实Process.runHost分别传普通长路径和Windows namespaced路径，读取真实相对sentinel证明实际cwd；不改变模型原工作区/运行目录，不用短路径别名或绕行process primitive掩盖错误。没有发现调度/队列/恢复终态异常；若后续证据涉及这些机制再按全入口合同横审。

## 路径根因收敛与运行器修正方案（实施前）

测量1ab7b6 actual0：真实Work项目路径172字符，既有project-scoped Work Artifact根241字符，mkdtemp子目录263字符。现withOfficeWorkspace正确创建目录；失败不是不存在、遗漏准备或文件名非法。独立aed3c4 actual0诊断保留两次真实启动错误：同一真实Process.runHost在317字符cwd和321字符Windows扩展前缀cwd均CreateProcessW 267，说明增加前缀本身不能解决。源业务同一primitive在172字符项目cwd已有四次Python/ls成功。系统LongPathsEnabled当前为1，没修改该注册表。

[微软SetCurrentDirectory说明](https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-setcurrentdirectory)明确超过MAX_PATH的cwd会让CreateProcessW失败。当前默认应用home39字符，而本批隔离home110字符；本人的运行器额外层级把原本可运行的项目scoped临时目录推过平台界限。不存在证据要求修改项目runtime归属合同。GetShortPathNameW只读诊断371f83实际给出同一NTFS目录的91字符表示、读取同sentinel成功；[官方文档](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getshortpathnamew)也明确ReFS/部分NTFS不保证短名称，因此不采用短名别名、注册表改动、并行workspace或原生helper旁路当修复。

修正仅新隔离运行器：root直接使用已拥有的isolated.processRoot，runtimeRoot=root/h、bootstrap project=root/p，保留现有ProjectRuntimePaths/Task与conversation作用域以及配套凭据目录规则。新receipt显式记录runtimeRoot，所有该阶段读写/checker/freeze使用该唯一字段，不保留旧/runtime双读路径。与真实生产home更接近的较浅环境将在新的真实Work请求中重跑失败的Word说明交付，通过正式author/inspect/validate/deliver与真实UI预览、下载检验；不更改已经结束的原模型、消息、Tool失败或源运行器。当前不改产品代码/配置/schema/持久数据或版本。

原任务对输入清单中的self_contained=true与实际外部几何不符做了正确判断，该清单是本批fixture从原始模型未改字节复制而来，不能误把它的旧格式声明当成输入GLB事实。该不一致保留为真实输入，不在事后修写；模型转封装后的场景JSON和全部BIN与原七部件模型完全相同，并另存真实核验记录。新Word任务输入采用真实已经生成的离线GLB和实际MD说明，不提供预写Word答案。

配套服务21373→35bec2 actual0正常退役，仅2请求（1格式检查、1模型实际取几何）；之后本人关闭旧页并新开Chrome241808021，真实侧栏进入原Work、模型成功加载、展开、拖动/滚轮缩小及reset恢复全景，逐张截图人工复核。首次展开图是转换帧，采用稳定展开图；没有用缓存页面冒称离线重载。本人实际下载GLB54312B/MD6983B/核验JSON2626B，39339c actual0核对五规范GET/命名下载GET与原件全bytes、三原生下载及两输入保留副本，全部一致。两专用页fresh inventory已关闭。

原observer78817→162890 actual0后69d83a真实health200；原source14877→d0981b actual0，24个精确Sol流全部完成/22逻辑done、0失败/中止/重试。Tool层另有1个DOCX启动错误，不能和Provider逻辑成功混称没有失败；自然最终MD交付与完整错误都保留。成对凭据副本退役且原auth/models bytes保持，源仅待一次正式封存和后续只读保护。下一阶段必须原真实Word验收通过后才收敛本批，不能只写记录回避运行器修复。

## 原验收重跑与实际交付

原源5b7296 actual0一次封存92表/135文件545717B、3个Git项目、24条完整消息及5条原始trace；initial-guard 91171→ff61ca actual0与完整旧链保持。之后未重启、重跑或重新封存该业务。

新office-acceptance源38525/P35472/50777使用isolated.processRoot/h和/p唯一receipt路径，ba35e3 actual0精确模型/stream/凭据可用和完整模型目录投影预检通过。本人在独立Chrome241808026自然提交一次真实Work ses_h3yn3404j1X3qeoWPAQN，输入为实际离线交付的6份原件；未给预写Word答案。新项目路径较原测试缩短，Office根213字符、随机工作目录235字符，保持现有ProjectRuntimePaths归属和进程primitive。

实际author prt_g0VcmG6xb00UWkWrbKKW、inspect prt_g0VcmGRcE00a74ESagLG、validate prt_g0VcmGWBF00pDiPKst7G与deliver prt_g0VcmGf4100WBLlmtnPo均completed，生成正式art_g0VcmGkPq00FxyrzMBpE。可编辑DOCX12040B、PDF259081B、4页实际渲染和正式校验receipt1731B已从生产规范URL取得；结构验证0错误，保留14条severity=2的中英文标点提示，不能称没有任何提示。文件自身声明OfficeCLI/本地浏览器审阅，不声称Microsoft Office像素对齐。

本人在真实应用依次查看四页，整页42%下各页内容完整，七部件参数表、依赖说明、网格计数与离线查看操作可见，无截断、叠压或空白。首次整页截图是加载过渡帧，采用word-page-1-fit-settled.jpg稳定图；第3页上下文截断的首次工具返回不算复核，重新取得word-page-3-fit-reviewed.jpg后实际查看。第4页word-page-4-fit-reviewed.jpg实际核对历史失败与本次交付区分。通过原生下载菜单实际下载DOCX/PDF，专用页close后fresh inventory确认50777页0；未动其他用户页面。

8e1984 actual0独立打开真实DOCX的Open XML，按真实author计划逐块核对全部49个正文段落/列表项/表格、3张可编辑表；再将7个部件的尺寸、中心、色值与源清单、核验记录及上一真实几何检查结果逐件比较，保持1e-7米容差、1616顶点/1572三角形及六输入完整bytes。7项规范资源（DOCX/PDF/4 PNG/正式receipt）与两项原生下载全bytes一致。第一次checker误把自定义receipt MIME当成HTTP Content-Type，实际attachmentHeaders按既有被动资源白名单返回application/octet-stream；核查唯一路由后修正checker合同。另一次将表格漏出全文检查而误报“几何已嵌入”缺失，已将实际表格单元格纳入后重跑原checker通过。这两次是验收工具错误，未伪称产品缺陷或用最终shell命令掩盖失败。

新运行16个精确gpt-6.1-sol物理流全部HTTP200/reader settled/EOF，14个持久化逻辑请求done、0失败/中止/重试；完整16条消息为2预检加14真实Work消息。原observer78673→f0f588 actual0后c7c884 health200，再原source38525→efeb24 actual0；成对凭据副本正常退役，源auth/models全bytes保持。生产MessageStore47db19 actual0一次保存两会话16完整消息，006855 actual0一次封存92表/487文件9510563B、全部目录/3Git项目/4trace。后续只能只读验证。

本批修的是自有隔离运行器的额外深路径，已经重跑原Word交付；没有修改产品源代码、schema、路由、模型调用方式或持久数据。现有三维读取/转封装/离线展示能力通过，未为凑修复改动二进制协议。Windows超深自定义home或项目仍受CreateProcessW当前目录界限影响，本批没有解决一般长路径产品支持，不声称已根治该平台限制。模型说明转述的“未运行通用glTF官方验证器”是原Work自身实际操作范围；本人额外Khronos验证器结果单独保留，不改写模型历史。


## 提交前完整保护复核

final-guard原39832→305832 actual0：两源全部92表、135/487文件545717/9510563B、24/16完整消息、目录/Git/原trace、5份实际下载及原离线资源服务正常退役和完整旧链均保持。当前提交只包含本批spec、三个精确索引增量及安全证据，后续正常提交/fresh fetch/普通merge/pending审查/hooks push和独立remote核对以实际原句柄回执为准，不能预写成功。

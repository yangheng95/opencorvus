# 地图路线与区域的原始属性查看

## Recall

用户要求持续分批迭代直到明确停止，由本人调查、实现和真实验收，不使用子 agent、委托、新分支或工作树。现有 Provider 凭据与完整模型目录已获授权成对用于隔离验收，精确 openai/gpt-6.1-sol、全部流式、请求不限。每批先根因与影响方案，再有证据的修复、聚焦正向非 UI 测试、真实开发 /ui 交互及截图本人复核、范围提交、最新上游普通合并、完整待推集合检查与正常推送。禁止 UI 自动化测试、宿主流程旁路、伪消息或未授权发布。

上一批真实英文 Word 改进 29e43563e7a42d4c321969cf11cbed6dd19e453c 已提交，远端/HEAD/upstream 同一提交，12 文件/99 个 ZIP 成员原字节核对通过，171 项用户删除、五个用户索引及其他任务的修改保持。最初 push 原80641最终工具输出在恢复时丢失，不能伪造其退出码；fresh fetch/普通 merge 5b29ff/0 后 pending 空、0/0，另一次正常 git push 原18420正在等待明确原句柄结果。Word post-push 完整保护原68162→d12b60 actual0，两个冻结业务各92表/484及482文件/15条完整消息、真实下载、上传原件与完整旧链保持。新批不得重开或重新封存旧业务。

已读唯一 MapArtifact、GeoJSON 六几何 schema、当前 07-panel 地图合同、2026-12-03-map-antimeridian 与 map-point-inspection 的 Recall/根因/验收。点的原生 Popup/Enter/Space、主题重建与关闭焦点已经交付；不能重复当作新修复。已有经度区间取景正确保留连线/区域覆盖，本批不改变坐标或相机算法。继续已读 computer-use 与 benchmark-debug-template 技能；仅真实页面和截图作为 UI 验收。

## 调查与影响边界（产品修改前）

全仓定义及调用：唯一 MapArtifact 被各真实产物入口共享；当前 Point/MultiPoint 通过 artifactMapPoints 投影到 Marker+Popup，安全文本显示源 properties 和经纬度。LineString/MultiLineString/Polygon/MultiPolygon 使用同一 GeoJSON source、填充/线图层及静态图例；现图层没有点击属性处理，图例不是按钮。schema 不接受作者 feature.id，properties 保留任意合法 JSON 值。导出从原始 payload 生成，渲染器的颜色属性不属于原件。此前点属性修复明确未覆盖路线/区域，不是既有功能回归的结论。

可观察影响尚待实际任务复现：地图可画出线面，不等于值班人员能在图内核对路线编号、状态、排班与片区容量。数据是否完整、模型是否自然交付可用原生地图、原生点击/键盘是否提供详情，必须分别取证。暂未发现调度、队列、唤醒、恢复、并发或终态异常；若发现立即横向审计共享机制。当前没有产品修改，不预设处理方案已通过。

官方 MapLibre 原生图层 click 与 Popup 提供可复用基础；已检索官方示例/API，当前网页版本不等于实际安装6.4.1。后续若需要按命中要素回到完整原始属性，必须核对本地 generateId/查询结果语义，不能把渲染查询的序列化 properties 当完整业务原件。需分析点与线面点击所有权、重叠图层、主题/语言、关闭及焦点、销毁、普通/展开、原始导出与当前无持久化选择合同。不能另建地图详情实现或让 host 重写作者数据。

## 实施前真实调查计划与指标

新独立运行器沿已验证短层级 processRoot/h 与 /p，复用真实开发服务的冻结页面目录。原始凭据和完整模型目录只复制到本人进程目录；启动业务前分别检查凭据可用、目标目录投影与实际精确模型/stream，不输出凭据。新业务不复制旧库/消息。

本人从真实页面上传 source.geojson：4921 字节、六个 feature、覆盖六种几何；两个区域（一个带孔 Polygon、一个双片 MultiPolygon）、两条路线、一个 Point 和两个共享属性的 MultiPoint 位置。合成社区配送数据包含字符串/数值/布尔/null/数组/对象以及 HTML 字面量字段，明确不是实际服务或导航数据。自然 Work 要求保留完整几何/字段和值、提供图内编号/状态/业务属性查看和完整 GeoJSON 下载、简短中文交接说明；不预写工具顺序、不告知实现答案、不创建 Task/Mission/团队或调用其他成员，不读取仓库/其他项目。

核对真实上传 canonical bytes、实际模型读取/产物/原导出；本人在真实地图内点击线面与图例并用键盘尝试查看，截图记录真实呈现。若确认缺口，在完整根因/影响方案补全后才修改唯一当前实现。纯 UI 变更不新增 UI 自动化；若提取非 UI 数据合同则补聚焦正向测试。候选使用真实相同业务数据，核对原生鼠标与键盘、正确源属性（含复杂值及安全字面量）、点回归、关闭焦点、普通/展开、主题/中英及下载不变，覆盖不足如实列出。

结束本批业务时 observer 正常退出→真实 health→原 source 退出，物理 Provider reader 与持久逻辑终态分别结算，成对副本退役且原件字节保持；生产完整消息/92表/全文件目录/Git/trace 一次封存。安全归档不含凭据/模型目录/私有全量消息或数据库；原件只读保护、精确提交/同步/正常推送与独立验证后继续下一批。

参考：[MapLibre 图层点击示例](https://maplibre.org/maplibre-gl-js/docs/examples/show-polygon-information-on-click/)、[Map API](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/)、[Popup API](https://maplibre.org/maplibre-gl-js/docs/API/classes/Popup/)。

## 上批推送回执与本批准备

上批补充正常 push 原18420→c34ca2 actual0，完整hook通过，结果Everything up-to-date；其前实际远端已经同29e435，不冒称再次上传新提交。原80641最后退出码仍未知，私人回执保留该限制。Word post-push全链保护原68162→d12b60 actual0。当前新spec及两个索引已落盘，docs:check 87a7c6/0（354操作、26组）；本人隔离浏览器2可正常附件选择，不改变Chrome扩展或系统权限。

## 真实复现与完整数据证据

Node 原16178→4699bb actual0 构建本批独立 baseline-ui；原88171/P38156/56557 通过精确模型预检，observer6114真实读取事件。本人用应用内浏览器2/tab3实际上传4921B原文件并发送自然请求，新 Work ses_hlh3EMJswBGysK0qqqtQ、Project prj_hEjfP3Gt4qTnOD7VwdQB、独立目录 ec77367e-1515-4b37-98d0-cdc7539fe158。原生39秒完成，真实read/read asAttachment/publish均completed，正式map@1 art_g0VcmcMEn00QW11dV6No。所有六几何和每个原始字段/值逐值等于上传数据；原规范上传全bytes等于4921B source。

本人另开专用桌面 Chrome241808042。baseline-map-expanded 第一张仍是展开过渡，采用 baseline-map-expanded-settled 的实际展开画面。实际点击西区内部、接驳线及接驳图例，三个截图均保留地图但没有业务属性；AX图例仅静态文字。Tab从作品关闭到canvas再到值班中心，Return实际打开[121.439,31.24]/HQ-01/readings17；Escape回marker并保留作品。既有点路径正常，线面没有对应入口。模型正文“可点击区域、路线或站点查看属性”与真实页面不符，其自述不能当作验收或根因。

本人从地图原生菜单下载“合成社区配送核对地图（演示数据）.geojson”4674B；cabfc7 actual0从生产完整MessageStore和规范URL核对上传全bytes、真实producer/持久payload及实际下载全部GeoJSON值相同。不是丢字段、错误geometry、网络数据或导出格式问题。保存的是属性和几何身份，不能要求原上传的空白/小数文本格式也作为导出合同。MessageStore是完整消息事实来源；最初只读part表得到的是投影，未用它否定已发生的真实工具调用。

两专用页均关闭，fresh inventory56557页面0。observer6114→1f2c7c actual0 后7082fe真实health200，原88171→269e16 actual0。7个物理精确Sol请求全部streaming/HTTP200/reader settled，5个持久逻辑done、0失败/中断/重试；二者是不同统计口径。成对副本退役、原auth/models全bytes保持。9b4336 actual0经生产MessageStore一次封存2会话7完整消息，再一次保存92表/102文件296950B/3Git项目/全目录和4trace。原源从此不再启动或重新封存。

## 根因、横向影响与实施方案（产品修改前）

直接触发是点击原生线/面图层或其静态图例。唯一MapArtifact只给Marker绑定Popup；addLayer之后只有主题、resize和fitBounds，没有线面命中或图例激活。完整业务数据已经真实抵达原生source，故根因在交互消费能力缺失。此前点详情仅有marker语义，无法让WebGL图层获得DOM键盘焦点；既有取景和点几何修复也未承诺该能力。当前工具唯一说明只声明inline GeoJSON，没有另一套线面详情协议可启用。不能通过要求模型复制业务字段到另一张正文表代替图内查看。

全部Work/Task/Mission等产物入口共享同一renderer，影响四类线面几何及普通/展开视图；现点/MultiPoint语义必须回归验证。没有调度或终态异常。schema、持久payload、工具接口、作者几何/属性、相机边界算法与完整导出不变，无数据库迁移/配置/依赖升级。公开架构07-panel同步新的交互合同，中英名称一起更新；不改AGENTS或版本/发布流程。

使用现同一MapLibre原生Popup和安全文本属性构造器，推广当前点详情生命周期，不复制第二套详情组件。点保留真实二元经纬度；线面只显示完整原properties，不把图例的包围盒中心冒称作者坐标。原生source启用generateId，按完整features数组索引回到唯一原始feature，主题setData保持该顺序。官方合同与安装6.4.1 GeoJSONSource已核对；不使用query结果里可能被序列化或添加颜色的properties，也不把内部id写回payload/下载。

单个原生图层点击处理器覆盖fill/line/casing，采用native查询的顶层命中id；marker/popup内的点击交给原生所有者，避免底层区域抢走点详情。已有图例改为原生button，具本地化“查看属性：名称”、可见focus轮廓和原生Enter/Space；图例用现artifactMapBounds和LngLatBounds中心定位，原生easeTo将目标置于当前地图内。重叠和分片仍可通过每个独立图例准确访问，不补几何重写或自制命中算法。

共享Popup open/close管理唯一当前原生实例及派生label函数；关闭按钮和局部Escape返回真实激活marker/button/canvas，Escape继续保留展开作品。语言切换更新当前产品名称，字段和值仍原文；主题点重建从native isOpen恢复原位置，线面Popup沿同一map保留。销毁清理当前Popup、marker及map。复杂对象/数组/null/布尔/HTML字面量沿现JSON textContent展示，并保留滚动；没有HTML注入或第二份持久选择状态。

纯UI改进不新增/运行UI自动化测试；没有新增非UI数据合同，不为了覆盖率抽象工具或镜像实现测试。运行overlay类型/i18n/CSS token/renderer surface与Node真实构建作补充。独立候选历史服务展示同一个已封存真实产物，零新增模型请求、无凭据复制；本人真实点击两区域/两路线、键盘图例、嵌套值与字面量、两个MultiPoint和点、关闭/焦点、普通/展开、中英/主题及原生下载全bytes复核。当前尚未修改产品文件。

## 首候选实际结果及普通地图裁切根因

唯一MapArtifact共享featureDetails/detailPopup实现，原生generateId回源和button图例落地；原38616→1b14d5类型actual0，64c4d0 i18n/CSS actual0（3556键），Node原32749→f56292 actual0。renderer check首次从根目录调用不存在脚本3802e4/1，立即改为现package命令，c41558 actual0连同docs354操作/26组、架构20文档通过；失败未被当作通过。f520a9实际生产parser/exporter核对native4674B全bytes、六几何/源属性保持及7精确Sol流HTTP200/EOF；原29784→6d280e actual0原102文件/7消息/92表和完整旧链保持。

首候选原30829/P21000/52288，Chrome241808046。本人点击原西区同一位置显示ZONE-W/试运行/120/完整window对象和note；同一接驳线显示R-01/运行/schedule对象/stops数组及字面量<b>原始字段字面量</b>。图例Enter打开ZONE-E/80/tags/null；Escape回东区button，Tab两次到分段路线、Space打开R-02/12分钟/30 min/enabled true，原关闭按钮回对应button。点点击与原生键盘继续正确，两个MultiPoint位置分别[121.445,31.201]、[121.493,31.239]共享ST-02/readings9。切深色/英语后原打开多点保持，产品坐标/关闭/图例名称随语言变，源属性保留原文。

但candidate-dark-english-route本人截图证实：普通380px地图中，路线长详情从地图中央向下展开，stops/note被地图底部裁切；不能把首候选算视觉通过。安装6.4.1 Popup._update根据实际height与锚点上下空间选择top/bottom，当弹窗高于上下任一可用空间时仍选top。现dl的40vh/260px上限依赖浏览器视口，不依赖地图局部高度，故展开地图可读不能证明普通地图可读。该共性布局问题同样影响任意长点属性，不应只给R-01特判或修改作者数据。

修订沿当前局部CSS容器方案：给已有明确宽高的map设size查询容器，用其cqw限制弹窗宽度，cqh将属性滚动区限制在半个实际地图高度扣除padding/tip余量内，保留现最大260px；任一锚点至少有半图高度可用，由同一原生Popup继续选择方向。使用成熟容器查询单位，仓库已有cqw用法，已查MDN长度单位说明；不加JS测量缓存、定位旁路或固定普通/展开双份高度配置。详情dl可聚焦并有现token的focus-visible，用户可原生PageDown/方向键滚动完整字段；共享Escape继续返回激活者。当前首候选源码/独立bundle与失败截图全部保留，专用页已关闭，中文/跟随系统主题恢复。下一候选新final-ui及新历史进程重新做原失败动作和点/键盘回归。

参考：[MDN容器查询长度单位](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/length)。

首候选原30829→b6ce1b actual0、0模型；最终CSS token87bc0b/0，类型原94059→72db39 actual0，独立Node构建原72210→268d6c actual0。并行授权发布任务独立提交5250bd2d57a33c779b930216dd0f62fa7e5e84dc，实际HEAD/upstream/remote已一致；其8文件及后续reveal/日志修改保留，不混入本批提交。五个用户索引仍与本批开始快照加两条自身链接全bytes相同。

## 最终真实页面、完整下载与边界

最终原53227/P17124/51406，Chrome241808050。本人先在普通地图以图例Return打开R-01，final-normal-route-top第一帧仍是呈现过渡，采用top-settled；整个弹窗保持在地图内部。原生End使属性区滚动到stops三站及末尾原始HTML字面量，bottom第一帧为滚动中间态，采用bottom-settled本人实际读完末尾。展开后同一Popup显示全部路线字段，原native滚动区恢复完整可用高度；不是丢字段或另开一份详情。

本人在详情内Escape回路线button且作品仍展开；点击实际西区图层显示ZONE-W/120/完整window/note，Escape回canvas。图例Return打开东区，tags数组/contact null清晰；Escape回东区button，Tab两次/Space打开R-02，enabled true与排班完整。关闭按钮真实回分段路线button。点marker Return、MultiPoint第一位置Space/第二位置Return及各自Escape均正常，源经纬度与HQ-01/17、ST-02/9正确，原生焦点进入可滚动dl。

普通视图保持第二MultiPoint详情时，通过实际设置切深色及English，返回后坐标/关闭/图例/地图控件产品名称更新，源字段/中文名称保持；主题重建后仍是同一个原位置。再用英语图例打开R-01，长详情顶部和End到底部均在普通地图内部，final-dark-english-route-top/bottom本人复核。保持该线详情，恢复中文/跟随系统后仍保留末尾字段、原始HTML字面量与正确中文关闭名称；线面Popup没有因点marker重建而丢失。深色与恢复原图都实际呈现，不只依赖AX文字。

本人再从最终卡片原生下载“合成社区配送核对地图（演示数据） (1).geojson”。0876e4实际完整4674B等于原无后缀下载，旧文件保持；755f12 actual0通过真实当前session/interactive-artifact API HTTP200、生产InteractiveArtifactRecord及现artifactExports，完整payload等于实际Sol producer，最终原生下载全bytes相同。该非UI文件/API检查证明真实数据合同，视觉结论仍来自本人截图，不冒充UI自动化。两个历史查看环境均有0凭据记录，88条公开catalog由产品自身生成，不把其误称复制了用户模型目录。

专用页全部关闭，fresh Chrome/应用内inventory本批端口0页，用户原有56130页和Gmail保持。最终原53227→96757c actual0、0新增模型。所有原业务继续冻结；当前全链保护尚在运行，不提前写通过。本批覆盖六几何、当前合成样本全部JSON值类型、普通/展开、键盘滚动/激活/关闭焦点、中英及深色/系统；没有覆盖2万要素性能、空properties详情、图钉与线面重叠的原生样本或其他浏览器，不作这些额外声明。未发现调度、并发或终态异常；本批不发布版本。

## 提交前完整保护

最终保护原58607→6d8544 actual0：原92表/102文件296950B/7完整消息/全部目录/Git/trace、4921B原始上传、两份4674B真实下载及完整旧链保持；两个历史查看均actual0/0模型/0凭据记录/88条产品生成公开catalog。归档与提交仅含本批5个产品/架构文件、spec、三个精确索引及安全证据；尚未预写提交/推送成功。工作期间并行授权任务又提交e4513000285eba1d64f2401d35ba3f0b5d6603b5，待推集合若仍包含它则先复核其实际范围与验证回执。

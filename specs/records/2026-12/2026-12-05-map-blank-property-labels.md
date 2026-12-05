# 地图空备注后的地点名称

## Recall

用户要求本人持续按批迭代到明确停止，不用子agent、额外分支或工作树。现有凭据与完整模型目录成对授权，精确openai/gpt-6.1-sol全部流式且请求不限。先根因/影响/spec，再有证据修复、聚焦正向非UI（User Interface，用户界面）检查、真实Windows页面/原生交互及本人截图复核、范围提交/fresh上游普通合并/全部pending审查/正常push实际退出/独立远端核对，继续下一批。禁止UI自动化/DOM（Document Object Model，文档对象模型）或组件/源码文案/像素断言、伪消息、负向核心测试、平行实现、可变源码摘要门槛，不接手其它任务的版本发布。

起点main/origin/main/实际远端c3930ab5eb04064070171201fe25a747c33423bf。前批修混合分组时间线三独立事件可选不可见：唯一items/groups投影、两个本地化key、原生全局背景/原作者组与数据导出保持，23本人原生图、四完整文件，17精确Sol流200 EOF（End Of File，流正常读取终止）/12逻辑done。十正向数据/时区测试十五断言及类型/Node构建/现检查通过，352完整消息/所有旧源92全表/文件目录/Git/trace只读保护通过。并发已在上游的cf8aa720发布准备仅两个matcher/process依赖补丁及版本元数据、三个索引精确插入，未改前批六个源；保留原暂存保护失败和空index/no commit事实，经逐项核实当前incoming bytes后在cf8上重跑相关检查与原件保护，十三文件227新增17删除提交516866。3328bd fresh普通合并只本批，push原17396→c2a1c1实际0且完整钩子通过；28c464独立三端一致0/0/index空/原178状态与171删除保持，a2a218核对149成员1964261B原业务归档和22成员25852B合流归档与已提交原字节相同。原证据不覆盖，所有旧服务封存。

本批scratch：C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261205-map-blank-property-labels。沿用已读computer-use和benchmark-debug-template，单人原生AX（Accessibility，辅助功能树）、鼠标/键盘与本人截图。19116a先备份原178状态/五共享索引/两拟触及源全文及差异，复制当前0.1.61真正Node构建446资源，新普通GeoJSON（Geographic JavaScript Object Notation，地理JSON）2262B含三Point、一LineString和一Polygon。两个点的第一字符串备注分别为空/纯空白、后面有原站名；第三点仅空/空白字符串及0/false/null；路线和区域也先空备注再真名。新任务不复制旧数据库/消息；恢复先读Recall和末尾实测。

## 修改前根因调查、影响及未知

已读唯一MapArtifact完整featureLabel、所有marker/line图例/同一详情Popup、主题重建/本地化/退休相机/原生输入与销毁，artifact-map bounds/points、当前GeoJSON schema（数据结构）、artifact-export的完整geojson输出、地图CSS/中英文key和07-panel合同，以及12-03点属性、12-04线面属性与取景、12-05阅读恢复记录。此前已经交付点/线面属性、原生Enter/Space、Escape/焦点、世界边界和相机退休，不重复当新修复。全仓查featureLabel/first-string同义取值，当前只有MapArtifact私有featureLabel被点位aria-label、点Popup名称、locale effect和线面图例/详情复用，无第二地图名称实现。artifact-map.test仅六纯几何/源投影案例十五断言，未见本触及范围UI自动化，不用它证明名称视觉。

公开properties是任意合法JSON对象，允许空字符串与纯空白，不能把正常空备注改成非法输入。现featureLabel只找第一个typeof string，空值也立即返回；marker两路径使用nullish缺省，因此空字符串不会选用现本地化“地图点位”，后面即使有name原文也不再查；lineLabel使用逻辑缺省，会退回系列编号而遗漏后面的真名。详情命名沿相同label，属性正文则从原properties完整显示，两者可能不一致。此为代码线索，尚未独立真实页面确认；不能从模型自述或源码文案直接宣称读屏名称缺失。

已读MapLibre官方Marker公开接口 https://maplibre.org/maplibre-gl-js/docs/API/classes/Marker/ ，并核对实际锁定6.4.1源码marker.ts418–419与544后setPopup：native addTo只在无aria-label时赋Marker.Title，setPopup负责原生focus/keypress/role；当前产品在其后写自己的featureLabel，可能把native默认名称覆盖为空。保留addTo→setPopup正确顺序，不增加另一套键盘或tooltip。原生计算后的AX名称、popup可见原属性及实际点击/键盘效果仍须本人验证，不能用属性赋值代码代替视觉。

直接触发候选是正常导入数据的第一个字符串字段为空备注、后面存在真实名称，或全部字符串皆空。数据/控制流候选根因为唯一“第一个字符串”选择器未区分空白与可用展示文字，且多调用点混用||/??，不是真实字段缺失或GeoJSON几何错误。旧修复明确验证有name在前的站点/路线属性，没有空备注先于真名的场景；原完整属性/导出不会自动纠正交互名称。影响所有共享地图入口、Point与MultiPoint、四种线面图例/详情和同实例语言/主题重建后的名称；不改用户属性、字段顺序、源坐标、完整导出、相机/边界或原生选择生命周期。

无新schema/API（Application Programming Interface，应用程序接口）/数据库/配置/权限/模型/prompt/依赖或版本变化需求，无持久格式迁移。没有调度/队列/唤醒/并发/重试或执行终态异常线索，不预设Task/Mission/Session轮次机制修改；发现这类异常即转共享审计。未发现需扩大清理的无关死代码。宿主不能按字段名猜name优先级或伪造作者名称；只分析已有同一顺序选择器的空白语义。

## 真实基线与实施前方案

隔离开发recovered服务/ui，成对复制授权auth与完整models并分别验证凭据usable、模型projected、实际精确Sol流式请求。正式446资源逐全文HTTP200后，本人在自有Chrome从“打开项目p”一次Send，让Sol只读原GeoJSON并真实发布map@1，五完整要素/全部原properties值与字段顺序保留，附原件链接，不运行程序/命令、不修改文件或创建子任务。不允许通过把备注移到后面、添加新name或改原值让验收通过。

先核原件正式Read全文、producer实际输入/自然消息归属与持久payload；原生展开、Tab/Enter/Space和鼠标查看三个点、路线/区域图例与同一Popup，截图本人核对真实名称、原坐标/前导零ID/0false/null/空白等属性。只读AX用于定位与实际焦点，不写自动名称断言。全无可用文字的第三点应按当前本地化通名呈现，不能编造地点身份。若当前native计算名并未受空备注影响，应如实收窄结论，不能先实施。原生完整GeoJSON和原文件本人点击下载并独立逐值/全文核对。

只有确认真实影响并补齐定案后才修。唯一拟实现是现featureLabel在原Object.values顺序寻找第一个非空白字符串，返回其原值而不trim改写；原合法0/false/null/空白仍留在properties。全无展示字符串则沿当前统一本地化Point/Series名称，不新增字段白名单、状态/缓存、备用匹配器或i18n key。架构同步命名合同，预计八文件范围（组件、架构、三索引、spec与artifact README/证据）。纯UI谓词不新增/修改/运行任何UI自动化；现六纯地图数据正向测试和真实生产完整导出辅助验证数据合同，类型/真正Node构建/i18n/renderer/docs/架构不能替代本人视觉。

候选用新普通输入和新真实Sol任务，重复五要素完整生产checker；本人中英文查看站名、无名点通名、两图例和详情，原生键盘/鼠标、关闭回焦点与展开保持、Fit及主题重建/语言保留按真实进入范围记录。原生两完整下载与真实artifactExports全文一致。三个已知站点、路线/区域是明确合成示例，不是真实服务或导航建议；MapLibre仍只使用现单一OpenFreeMap底图配置，不新增模型网络数据。

无活动180秒才超时，不按总时长机械终止。完成后关闭自有页，observer原实际join→health200→runtime正常stop原实际join，全Provider源流和逻辑终态结清、配对副本退役后一次完整消息/92全表/文件目录/Git/trace冻结，递归只读保护此前352条原消息。三索引仅stage HEAD加本批行、白名单凭据扫描与逐成员完整回读、逐步实际0后提交/fresh上游普通merge/pending归属/正常push实际0/独立三端与用户改动核对，继续。未覆盖场景明确标记，不把仅记录或局部数据检查包装成完整交付。

## 实施前真实定案

基线原启动exec69709，P23092/60199，root7cn7xR/runner-23092-e1lo3N；配对preflight ses_hCUsMrFoW6j2D6WODlSX分别usable/projected/exactSol streaming。1d1ec2逐全文验证446正式HTTP200资源。自有Chrome241808827从打开项目p一次Send，真实Work ses_hRCV6sunlZbCRVyqVCLr/prj_hWJ73suogxkEMu8FJuwa；用户msg_bfc752bf-6fbb-4293-85a6-776fb051ffea，33秒自然stop msg_g0VcwGILu00jVVvdnWMj/1796481273651，真实producer prt_g0VcwGGNg0042gjUflJY/art_g0VcwGIK900Ui5zWyBoe。未伪造或补发任务消息。

本人八张原生截图确认：总览路线/区域显示系列1/2，native AX三个marker均为无名称button；首点Enter开详情有真实name“模拟中转站甲”、坐标/0/false/null，Escape返回无名marker。次点Space开详情有纯空白note、name“模拟中转站乙”、SYN-0012和字符串0.00；第三点鼠标开详情空/空白原文和0false/null保持。两图例鼠标能打开完整原属性但native popup分别名“系列1/2”，与正文明确原name不一致。不是交互失效或数据遗漏，问题精确在交互名称/图例标题；未运行全读屏器，不能宣称全读屏验收。首点常规小地图最底字段需要局部滚动，候选展开区域复核；不把AX全文当全部可见。

f3f1ee actual-business正向真实checker0：正式Read资源全文2262B HTTP200、五要素全部坐标/几何/原properties字段顺序和值和自然消息归属一致，原生完整map导出2261B、原件2262B逐值/原文完整。点击模型原件链接先开只读阅读器，另点其真实下载控件；两个动作分别留记录。此排除模型把空备注换序或给第三点补name导致表面通过。根因定为唯一featureLabel把空白字符串当成可用标题，旧点/线面属性修复仅用了name靠前样本未覆盖此正常导入顺序；按上文唯一谓词方案实施，全部调用点自然共用，公共数据/持久化/导出不改。

自有页已关闭，新inventory只原Gmail241803907；observer原40410→8266d3实际0/581events12状态，50e1c6健康200且八条实际精确Sol200 EOF后正常stop，runtime原69709→5a6e5f实际0/配对副本退役。过程中两次只读错文件名查询返回1，已定位07-panel.md与确切备份名，未当产品故障或检查通过。

## 实施与真实候选验收

产品仅MapArtifact唯一私有featureLabel的原谓词增加trim后长度大于0，返回的仍为原字符串。07-panel追加五行同一名称合同；未增加字段优先级/新本地化key/持久状态或改变详情、原生键盘、地理投影、生命周期、导出。6bdd12本人完整diff复核组件一替换/架构五新增，无其它产品改动。

c130bb现六纯地图投影/边界正向测试十五断言0；类型原24088→66f55f实际0，真正Node Vite构建原90984→8aa67d实际0；ff1070国际化、f36197 renderer公开面、9579e3当前架构索引/差异检查0。检查原日志留存，不把它们当视觉。基线冻结75f161八条完整自然消息、c130bb的92全表/81文件269889B/两Git/四trace，414cca通过真实MessageStore/实际canonical转换和findInteractiveArtifact全文、五要素全部原值/字段顺序及当前artifactExports与原生2261B导出全文。初次生产checker业务receipt与run-check元receipt同名导致元receipt覆盖，原完整业务JSON仍在日志；先改业务结果名production-persistence-result.json，runner结果使用独占创建，再414cca重跑真实检查。候选从修正后的checker复制；未以记录替代生产检查。

057d5b在实际Node结束后复制446资源32253349B，copy-join记录原90984/8aa67d实际0。候选P5852/64520/rootSpuBAk/runner-5852-W5anHp，原runtime31171；配对preflight ses_h6T50jYzkWIXBlbkKscE分别usable/projected/exactSol streaming，5055ab正式资源逐全文HTTP200。新项目不含旧消息/数据库，从打开项目p一次native Send，Work ses_hK8Owg5EcAFdLiJs8nJp/prj_hT8OTgOQ8B3qwsmeFgmt；用户msg_8e4a5122-854b-4416-acfd-fcd2e0d68bd6，34秒自然stop msg_g0VcwI6ro002WdgktAFT/1796481705477，真实producer prt_g0VcwI4tV00DUW2HKRyr/art_g0VcwI6qC006Fs83Swo0。

本人十四张候选截图：中文inline两图例为原路线/区域名，AX点位为两个原站名与“地图点位”；展开首点Enter、次点Space完整原属性和经纬度可见，首点最低null也完整可见，Escape回首marker且展开保持。第三点click保持空/空白和0false/null；路线Enter、区域Space打开同一真实原值详情，含数组/嵌套对象。区域close按钮回具名图例。英文Dark中原站名/路线/区域中文原文保留，无名点和popup名Map point、Longitude / latitude、Close map details本地化；Fit data显完整三点/路线/区域。一次点鼠标目标被已有popup遮住未改变，按真实Enter正常打开次点；未盲目重复或归为新根因。项目源文件阅读面板Save禁用，点击原生Download，原件无修改；实际完整地图导出同时下载。最后保持无名点popup打开，经设置恢复System/简体中文，返回时同一详情保持打开并更新中文名/坐标产品标签，原文字段值保持，说明主题marker重建和locale路径仍采用同一选择器。

0f97ff真实候选checker0：正式Read全文2262B HTTP200；五要素全部几何/坐标/原properties顺序和值与自然消息/producer归属一致；原生“模拟站点交接｜完整原属性 (1).geojson”2261B与“模拟站点交接 (1).geojson”2262B完整保留。自有241808831关闭，新inventory仅原Gmail。observer原31738→993265实际0/621events12状态，dafc8b健康200且八精确Sol200 EOF后正常stop；runtime原31171→035e1e实际0/配对副本退休，e8e355八完整消息冻结，622a8e92全表/81文件269889B/两Git/四trace冻结，11ef8c真实生产canonical/持久完整消息/五完整要素与原生导出全文一致。

两阶段合计16精确Sol流、12逻辑done，两条真实用户输入/自然stop，22本人截图与四完整原生下载。辅助纯几何测试覆盖MultiPoint/多线/多面数据合同，本批实际视觉只三Point/LineString/Polygon；未做多几何新视觉、大规模、移动端或全读屏器。inline详情可能需要局部滚动，已在展开区域核对首点完整最低字段及区域嵌套对象，不能宣称任意长属性均一次可见。没有发现共享调度/终态机制异常，无模型/数据/schema/导出契约变更。

## 交付收敛

只读原件保护原93294→980b0e实际0：旧352加本批16，共368条完整真实生产消息复核，全部源92全表数据、所有文件/目录/Git/四trace及原生下载字节保持。本人6bdd12完整diff与各阶段截图二次复核，结果符合当前单一选择器合同。自有运行器全部正常退出，配对授权副本均退休，原用户窗口保留。拟提交八文件：组件、架构、三仅本批追加索引、spec、artifact README和白名单证据ZIP；无版本发布。按当前分支fresh远端普通合并、完整待推送集合归属及正常push原进程实际退出后独立三端/用户改动核对。提交与远端事实由后续实际交付receipt和下一批Recall承接，不预写未发生的成功。

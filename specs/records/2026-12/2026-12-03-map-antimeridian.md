# 跨180°观测站地图的真实交付调查

## Recall

- 用户要求本人持续迭代当前 OpenCorvus：批次调查、先根因和影响分析落盘、真实修复、真实桌面交互及截图人工复核、聚焦正向功能测试、授权精确 openai/gpt-6.1-sol 流式端到端验收、范围提交、最新上游普通合并和正常推送后继续。禁止子 agent、额外聊天/分支/工作树；请求不限，现有配对凭据和完整模型目录已授权，仅复制到隔离运行目录，内容不写入记录。
- 上批 ad0b4b4f343d4434d085a24f32a0f61a82d7efaf 真实文件变更审阅通过，未发现产品缺陷；原 push 与独立检查均明确退出0。当前存在并行版本/依赖/预置专家团工作及原有媒体删除，均不属于本批。保存开始状态、HEAD、暂存和五个索引原字节，精确划定提交；不假定脏工作区静止。
- 已读唯一 MapArtifact、artifactMapPoints及正向纯数据测试、GeoJSON schema、单一 basemap 配置、原GeoJSON导出分派、2026-11-27-map-point-geometry 的 Recall/根因/边界。已全仓搜索唯一创建点与调用；schema接受 Point、MultiPoint、LineString、MultiLineString、Polygon、MultiPolygon。当前递归坐标后 LngLatBounds.extend 直接按经度 min/max，初次 load 才 fitBounds；没有相机配置/持久格式变化。
- 已查 MapLibre 官方 LngLatBounds / Map.fitBounds 文档，并核对实际6.4.1源码：extend使用原经度min/max；adjustAntiMeridian只调整已经 west>east 的边界，不能从已失去环绕信息的min/max自动恢复。该线索尚未算真实缺陷。之前地图验收只覆盖上海单点/多点/连线，明确未覆盖世界环绕。
- 继续 computer-use、benchmark-debug-template 技能，真实自有开发服务 /ui/ 与隔离 Chrome；禁止UI自动化测试、DOM断言和截图差异门槛。仅原生页面/截图证明可见结果，数据/API与纯函数测试证明明确数据契约。当前没有调度/队列/恢复/终态异常证据。

## 本批任务、环境与成功标准

1. 私有运行目录为 opencorvus-iteration-20261203-map-antimeridian；沿用已验证开发服务器/配对凭据/完整目录/精确模型预检/180秒真实无字节活动超时和独立真实事件流观察。原业务数据库和文件只读保全，不重开或追加；新任务使用全新隔离项目。
2. 原生提交五个合成观测站 CSV 的真实任务，真实 Python 生成 GeoJSON，再经当前公开工具发布 map@1。经度178.5、179.2、-179.7、-178.9、179.8，纬度10、11、10.5、9.8、10.2；保留完整原数值和属性，不为取景改数据、不代造消息或产物。
3. 人工查看初始、展开、缩放/平移和中英页面，下载真实 GeoJSON，逐值核对五站。先复现再补齐直接触发、数据流根因、旧路径遗漏、六几何/所有入口/主题/销毁/导出/文档/交付风险分析；未完成分析不改产品。
4. 如证实环绕取景问题，必须保留合法线面几何的完整实际覆盖，不能把所有几何顶点一概压到最小圆弧导致跨世界线面被裁。优先现有公开 primitive；纯数据契约使用聚焦正向输出测试，UI仅真实人工复核。不扩展坐标schema、底图、存储或发布。
5. 新候选bundle与无凭据只读历史服务复测同一真实产物；原始输入/数据/消息/请求/事件流/项目Git完整冻结。正常排空、观察器先退出且health200、服务原句柄join退出0、配对副本退役；范围文档/索引检查和提交、fresh fetch/merge、完整待推提交集合审查、普通push与独立实际远端核对后继续下一批。

当前为实施前调查，未启动新服务，未修改地图实现，真实现象与修复结论待证。

## 已复现现象、根因和实施前影响分析

- 真实会话 ses_hyjD2fGfZmCz8a1vRpge 的脚本885字节实际运行，生成1479字节源GeoJSON；发布 art_g0Vcfmxrb00NQn5EzDlw，producer part prt_g0VcfmwWT00VjBvYpXF7。canonical producer、实际HTTP200产物、生产schema、原生1394字节下载和输入CSV逐值核对一致，五站/全部属性及两项负经度正确。
- baseline-inline、baseline-expanded原图均本人查看：数据位置相邻，却显示全球地图，五标记挤成两团相距一个世界宽度。普通与展开共享同一相机；展开只是保留原zoom并resize，并非另一个数据缺陷。当前min/max为-179.7..179.8（359.5°），正确五点紧凑包络为178.5..181.1（2.6°）。本次未将模型自述、DOM、地名或marker名称当可见通过证据。
- 直接触发为相邻位置分处经度正负180两侧。唯一load路径先递归顶点，再LngLatBounds.extend将经度按平面min/max合并，失去可供排除的空白圆弧；原生fitBounds仅处理给定边界，内部adjustAntiMeridian只适用于已经west>east的边界，不能恢复被合并掉的信息。旧MultiPoint修复只补marker投影/本地化，已明确不覆盖多重世界，不能靠挪动负经度数据根治。
- 全部入口经InteractiveArtifactPart分派到唯一MapArtifact，普通/展开/主题/销毁共用；调用端不决定几何取景。完整审计六类几何、canonical schema、纯点投影、主题GeoJSON克隆、原始导出、单一配置和native相机/marker smartWrap：只有取景边界需替换。API、schema、配置、持久格式、工具声明、模型prompt和生产数据不变，无迁移。不涉及调度/队列/唤醒/恢复/并发终态逻辑。
- RFC7946 3.1.1/3.1.9/5.2 明确区分直线连续覆盖与跨经线包络；cut MultiLineString/MultiPolygon可由两侧组件组成。若把所有顶点都按最短圆弧包围，[-170,170]的长线和宽面会被裁掉。现MapLibre边界primitive支持超过180的east，但没有从全部几何推导正确圆弧的API，新增库亦无必要；只在现artifact-map纯数据服务内提取一个当前边界来源。
- 实施算法：Point每位置是零宽经度区间，MultiPoint各点独立；LineString和Polygon每个连通组件保留原经度最小到最大整段，MultiLineString/MultiPolygon按组件处理。纬度仍覆盖所有原顶点。将各区间按360°周期投影、跨边界的区间拆分、排序合并覆盖，选择最大未覆盖间隙的补集作为取景；整周覆盖返回完整世界；没有任何位置返回undefined，保留现初始相机。跨经线结果east可>180，原生fitBounds直接消费；既有padding36/maxZoom12/duration0保持。只有相机使用周期等价值，作者数据和marker输入完整不变。
- 删除MapArtifact内被替代的递归visitPositions/minmax边界路径；纯函数承接六几何遍历，唯一MapArtifact调用。不是保留旧算法为fallback，也不加数据改写、另一份状态、相机配置、计时器或host路由。原生marker smartWrap自己处理世界副本，继续原生缩放/平移/resize/主题生命周期。
- 聚焦正向测试：普通上海点/多点、五站跨经线、负经度地区、单点、完整世界、跨世界长线/宽面、cut多线/多面、混合点线与空几何明确输出。覆盖公共数据契约，不做UI源码/DOM/渲染断言。风险为连接几何被错误缩短及周期边界/等间隙的不确定性；合并连续区间、稳定优先原常规边界的平局选择与明确输出测试控制风险。
- 模型17次精确Sol请求全部HTTP200流式settled/EOF，原进程27838已join0，观察器30071先join0且health200，配对副本退役/原凭据目录字节保全。模型自主把持续目标置blocked，因为它没有绑定浏览器能力；这是明确工具能力边界，不是队列或终态异常。本人的实际浏览器已完成基线调查，不以该状态猜测另一个产品根因，也不伪造模型已完成UI验收。

## 候选真实复核及明确边界

- 聚焦纯数据测试6项/15个正向断言通过，涵盖六几何的正确边界、普通地区、跨经线五站、宽线/宽面、cut多线/多面、混合点线、单点/平局/整周和等价世界。空集合由当前undefined分支保持初始相机，未新增以不存在为核心的测试。Overlay类型检查退出0；Node构建1分2秒、原52123明确join0，renderer surface检查通过。没有运行任何UI自动化。
- 无凭据/模型目录的只读历史候选52590（实际PID41260）展示同一真实产物，0模型请求。本人查看五站分开的展开原图、原生缩小后五站、拖动后一致平移、中英普通图与返回中文。初次candidate-inline只截到部分滚动区域，保留原件，不计为完整普通图；后续candidate-inline-after-navigation和candidate-inline-returned才完整可见。所有accepted原图都逐张人工查看，纯色海洋是原合成坐标所在海域，未伪造底图或地名。
- 候选原生1394字节完整下载与原下载、生产导出原字节完全相等，实际HTTP200产物全部payload与冻结原值相等，五个Point保持原经度/属性。源文件1479字节与导出格式不同但JSON逐值相同，不用格式化差异冒充身份不一致。
- 中文→英语→中文的控件/canvas名称随产品语言更新，作者站名/标题保持原文。原生缩小及放大已操作。没有本批线面原生视觉样本，不把正向几何测试当成线面视觉验收；未覆盖全主题、极区、无效纬度/超大坐标、性能或屏幕阅读器。
- 19:05:10/20/30 UTC（本地03:05）客户端连续三次health TimeoutError已原样保留。随后无需重启/刷新即自动恢复，出现地图remount，本批不声称断连时相机状态保留。checkConnection唯一5000毫秒health探测、10秒monitor和失败后重连投影已读；服务原PID始终运行，无输出异常，后续真实产物+health两请求总约0.036秒、HTTP200。此次短暂探测超时的历史原因未知；当前证据不等于调度或队列异常，不扩大为地图算法问题。下批独立调查请求/恢复链路，不能宣称连接全路径通过。
- 原始17个精确Sol流全部200/settled/EOF、16逻辑done，完整2会话/18消息/92表/33文件冻结；候选原52590已明确join退出0、0模型，自有两页面均关闭。旧业务链只读保护继续核对，原件未覆盖、消息未合成、原blocked状态未改写。

## 数据检查修订与本批交付范围

- 私有map-production-check首次把已canonical的payload交给tool-envelope转换器导致判别字段错误，失败日志原样保留；改为生产InteractiveArtifactPayload.parse解析已有canonical数据后退出0，实际bounds178.5..181.1、原五点/两次原生下载字节全部符合当前契约。不是产品schema问题，未改写源payload来通过。
- 所有原92表完整行集合、18生产消息、33文件/212401字节、4原始运行trace、项目Git和全部旧交付下载沿只读链保护通过，原80262实际join0。没有用可变源码摘要替代功能正确性。
- 并行工作已由外部提交7d9992903be66db8dc85eaca7ed1c2f8fe794add同步上游，38文件范围无本批地图实现/测试/架构/规格，源工作字节没有因该提交改变；本批以该远端事实为父提交，仅本批提交待推。原205项开始status中属于该外部已提交范围的状态自然消失，不能误报为本批删除；原媒体删除/旧索引内容/两个.bun目录均保留。
- 交付仅地图唯一边界投影、唯一MapArtifact调用替换、聚焦正向数据测试、当前架构八行、本记录和[真实证据](../../artifacts/2026-12-03-map-antimeridian/README.md)。提交/最新上游普通合并/普通push及独立远端核对按实际收据，不提前声称完成。

参考：[MapLibre LngLatBounds](https://maplibre.org/maplibre-gl-js/docs/API/classes/LngLatBounds/) · [原生fitBounds](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#fitbounds) · [RFC7946](https://datatracker.ietf.org/doc/html/rfc7946)。已核对实际安装6.4.1源码，不把当前网站版本等同安装版本。

# 地图恢复全部数据范围

## Recall

用户要求连续分批调查、先根因和影响方案落盘，再真实修复、聚焦正向测试、本人真实桌面交互与截图复核、范围提交、最新上游普通合并、检查完整待推集合并正常推送，然后下一批。本人独立工作，不使用子 agent。现有凭据和完整模型目录成对授权用于精确 openai/gpt-6.1-sol 流式验收，请求不限；本批复用已完成真实任务的完整只读历史副本，零新增模型请求，不重新启动或封存旧源。禁止 UI 自动化、伪消息、宿主流程旁路、新分支/工作树及发布。

上一批 57241af676458323f754e2afc1960751fdbf3d3f 已实际正常推送，独立核对 HEAD/upstream/远端相同、0/0、索引空及171项用户删除和五个用户索引原字节保持。当前起始178行状态已保存；五个索引和本批产品文件原件保存在私人 scratch，修改只含本批内容。继续应用已读 computer-use 与 benchmark-debug-template 技能。恢复后先读本 Recall 和文末未完成项，不能重做旧交付。

已读唯一 MapArtifact、artifact-map 数据算法及六项纯数据正向测试、07-panel 地图合同、2026-12-03-map-antimeridian 和 2026-12-04-map-feature-inspection 的历史决策、原生 Button/CSS/中英目录及当前 package 检查脚本。全仓检索 MapArtifact/调用、artifactMapBounds、fitBounds/showCompass 与同语义地图工具，只有共享 MapArtifact 首次 load 的全量 fitBounds；单要素 openLineDetails 用相同 bounds 求中心后 easeTo。其他 renderer 有自己的原生取景功能，不应抽象出跨图库相机层。

## 可观察现象、根因与影响（实施前）

本人实际 baseline 开发服务原64040/P33764/63706，独立全量历史副本：已冻结真实地图 Work ses_hlh3EMJswBGysK0qqqtQ、art_g0VcmcMEn00QW11dV6No，六 feature 覆盖全部六几何、三站点位置、带孔西区、多片东区、连续及分段路线。未复制凭据/模型目录；仅完整项目、数据库和资源路径映射到副本。源最初7物理精确 Sol 流、5逻辑完成，旧事实只读保护。

Chrome 独立页241808318，真实普通/展开地图全貌、点击原生放大三次并拖动，截图 baseline-expanded-all-data 与 baseline-zoomed-panned 显示离开全貌。原生控件只有放大、缩小、来源说明；四图例能定位各单独 feature 并查看真实属性。点击西区图例只回到 ZONE-W 的中心并打开 capacity120/window 对象等属性，未恢复其他站点和东区的全貌。局部 Escape 正确关闭详情并返回图例，现属性功能正常。这是缺少明确全量取景能力，不把原生缩放/拖动正常行为称为缺陷。

直接触发是用户放大/平移或进入单要素详情后希望重新核对全部原始数据。控制流根因：唯一全量 bounds 和 fitBounds 只在原生 load 回调内可达，NavigationControl 明确只配置缩放且无 compass，resize 只保留原生当前相机；没有用户可调用的全量入口。此前经度修复解决覆盖算法、属性修复解决详情与局部焦点，两者都没有实现全量恢复。数据/几何/下载完整，不能让模型重新生成地图或重写作者数据解决视图操作。

影响所有共享 map@1 入口和普通/展开地图、Point/MultiPoint/四种线面。沿用已有经度覆盖区间算法，保留跨反经线/满世界及全部纬度合同；不改几何、颜色索引、popup、原生相机所有权或 resize。没有调度/队列/唤醒/恢复/并发/终态异常线索；本批不触及这些系统、API、工具声明、prompt、模型、数据库/迁移、依赖、配置或版本发布。全部地图共用同一按钮和 fit 回调，公开架构同步，英文/中文同步。

## 实施方案及验收指标（产品修改前）

在现地图 shell 内、canvas 前放置成熟 Button（outline/neutral/sm），左上角定位，采用现设计 token。放在独立 sibling，保留底部图例子元素顺序和颜色对应。可见本地化“显示全部数据 / Fit data”；原生 Tab、Return、Space 可激活，focus 样式沿现 Button。不新增相机状态、全局工具栏、原生控件仿制或第二套数据。

将现全量 bounds 提升到组件作用域，用唯一 fitMap 回调调用原生 stop/fitBounds（现 padding36/maxZoom12/duration0），首次 load 和显式按钮共用。无 bounds 时按钮 disabled，地图尚未创建时回调安全返回。继续原生 resize 与原生 popup 所有权，不随 resize/语言/主题强制重置相机，也不另存位置。实际截图检查按钮清晰、地图尺寸不变、与右侧缩放/底部图例/属性互不遮挡。

UI 只用本人实际交互和截图，不新增/运行 UI 自动化或源码文案断言。运行现纯 artifact-map 数据正向测试、overlay 类型/i18n/CSS token/renderer 检查、Node 生产构建与当前 docs:check 作补充。候选通过实际开发 /ui 展示完整已冻结真任务：普通/展开、中英、原生 zoom/pan/单要素定位后显式 Fit 恢复三站点及全部区域路线；键盘 Enter/Space、可见焦点、点和线面原始复杂属性及原生 GeoJSON 下载全部值/规范原字节一致。完整旧链保护与原进程退出码、原窗口/页保留独立验证，未覆盖项如实记录。

依据：[MapLibre Map fitBounds/stop 官方 API](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#fitbounds)，网站版本不等于安装6.4.1，现原生调用与候选实际类型/运行进一步验证。未新增 API 或迁移。

## 进度与未完成项

基线页面已关闭，原 Gmail 与原五窗口保留；原64040明确 actual0（modelRequests0），真实调用记录保存。尚未实施产品、构建或候选验收，也未提交推送。本 spec 在产品修改前落盘。

## 实施与真实验收结果

唯一 MapArtifact 把既有全量 bounds 提升并以同一 fitMap 供首次 load/可见 Button 调用；原生 stop 后 fitBounds 保留36/12/0参数，没有相机副本。左上 outline Button 在现 shell 独立 sibling，中英同步；现图例顺序/颜色及380px地图保持。07-panel 更新共享合同。没有产品之外的清理、依赖或版本变更。

六项现纯地图数据正向测试15断言 actual0（a15328），类型原88651→2a67de actual0，Node原83722→3349be actual0（1m32），i18n/CSS/renderer f25efd 均actual0，当前docs b13ec6 actual0。生产schema/exporter真实checker 983c16 actual0：完整4921B源/上传/六几何与全部属性保持，当前export仍等于原生4674B原件；原7精确Sol HTTP200/reader EOF再次逐请求核对。本批只读历史候选不新增Provider请求。

候选原93264/P30480/63150，Chrome241808322，本人实际普通/展开截图复核。普通地图完整显示左上中文按钮，原图例颜色、右上缩放、来源及原尺寸正确。放大两次+拖动后，点击“显示全部数据”恢复三站点、两片东区、带孔西区及全部路线。点东区图例查看ZONE-E/capacity80/tags数组/null后Fit恢复范围且保留原生popup；无第二套选择或属性值。

展开后关闭按钮焦点Tab到Fit，Return正确；三次放大+拖动后从canvas ShiftTab到Fit、Space恢复全貌且焦点保留。原生canvas两次Right平移后ShiftTab/Return也恢复。HQ-01原[121.439,31.24]/readings17正常，Escape回marker；R-01完整schedule对象/stops数组/HTML字面量正确，Escape回图例。英文/深色普通与展开按钮清晰；放大两次，从Zoom in五次ShiftTab到Fit，Return真实恢复三站点及全部几何，按钮焦点可见。原生菜单一次下载“合成社区配送核对地图（演示数据） (2).geojson”，d9a7d4 actual0逐字节/完整GeoJSON值核对4674B原生原件与本批下载一致；源字段与几何未改写。

截图自然保留首次打开时对话滚动位置，完整普通地图以candidate-inline-all-features/fit-restored为准，展开以keyboard-space-restored/english-dark-keyboard-fit-restored为准。没有把AX文本、构建、源码检查或分数当视觉验收。未覆盖读屏声音/其他系统/空几何/慢加载/全部主题组合；跨反经线及满世界为现纯数据正向合同和旧批真实证据，本批没有新增视觉覆盖声明。

专用候选页已关闭并核对settled原窗口/原Gmail保持。原93264→9e1e36 actual0，modelRequests0；基线原64040→fdf412 actual0。公共模型目录为生产bootstrap自动供给的88Provider/2004073B目录，基线88998c已核对，无auth；候选退役后单独同合同核对。既有真任务不重新启动或封存。完整旧链保护、范围提交和上游同步以实际后续回执为准，尚不冒称推送完成。

## 完整保护与交付边界

候选公共目录核对0afc9a actual0：88 Provider/2004073B与生产bootstrap完整相等，auth文件0、modelRequests0。全链原93091→8dc33d actual0，本批两独立历史副本正常退出、原窗口与Gmail保留；所有既有真实来源的完整消息、全部表行/文件/目录/Git与trace、实际下载全原件保持。没有重启或重新封存任何旧来源。

范围仅唯一地图控件/既有取景调用、中英各一键、7行局部样式、公开地图合同、本规格及证据/三个索引的本批追加。五个索引用户原字节前缀和171删除保持，局部暂存只含本批追加；没有将工作区既有删除混入交付。正常commit/fresh fetch/普通merge/完整pending review/正常push及独立远端验证由实际回执证明，不以本规格提前宣称。后续批次先从该交付事实继续。

# 地图站点属性与键盘查看调查

## Recall

- 用户要求本人持续分批迭代，先根因/影响方案落盘，真实修复或功能改进、真实页面/截图人工复核、聚焦正向非UI测试、需要时精确Sol流式真实任务、范围提交/最新上游普通合并/正常push后继续。无子agent/额外聊天/分支/工作树；配对凭据及目录可用且请求不限。当前使用上批实际Sol发布的五站原产物做0模型历史页面验收，不复制凭据或目录，不重开原业务库。
- 地图取景修复81ef8d3b7已交付；健康观测11a65527a0a178639496afa87d70cbfd94f1f845已正常push46275→b6ce3d/0和独立93490→857860/0，三者一致0/0、暂存空。原178项工作状态及外部release规格修改保留；健康历史三次超时根因仍未知，180秒实际采样通过不能作为根治证据，不延长deadline或做假健康。
- 已读当前唯一MapArtifact完整显示/主题/本地化/销毁、artifactMapPoints/Bounds、原GeoJSON导出、共享ArtifactFrame/原生popover公开行为、地图CSS和中英键，以及2026-11-27-map-point-geometry Recall/范围边界和本日map-antimeridian Recall/真实数据。全仓搜Popup/setPopup/setDOMContent，地图没有其他属性查看实现。现marker只绑定位置与aria-label，属性只用于first-string名称和下载；五站真实properties包含name/station_id/readings，数据完整不等于可直接查看。
- 已查MapLibre官方Marker/Popup/setDOMContent文档并核对实际安装6.4.1：setPopup管理交互role/tabindex、原生Enter/Space及marker位置；Popup使用公开DOM内容、locale关闭名称与原生锚点/viewport。Marker.remove同时移除popup。现主题会重建marker，locale通过公开canvas/container更新，需审查新增详情的同一生命周期。未发现调度/队列/执行恢复或终态异常。
- 继续computer-use/benchmark-debug-template技能，真实开发服务/ui与原生AX/鼠标键盘及截图，禁止UI自动化断言/DOM测试/组件测试/截图差异。产品DOM构建属于实现，不构成测试；用户/模型原始字段和值保持身份，不当作产品文案翻译。

## 实施前调查与成功标准

1. 新独立无凭据历史服务展示实际map@1 art_g0Vcfmxrb00NQn5EzDlw；原业务仍冻结在map-antimeridian，不追加消息或造产物。真实点击站点并核键盘入口、截图人工确认是否能查看编号/readings和当前位置，再完成根因/影响分析。
2. 如证实缺口，使用同一Marker绑定原生Popup，安全文本展示原properties和明确经纬度。禁止把作者字段和值当HTML、改源GeoJSON、路由旁路、另一套tooltip/定位状态或隐藏消息。语言/主题、关闭/焦点、原生Enter/Space与expanded Escape行为、MultiPoint共享feature不同位置、销毁和完整导出均需分析。
3. 只有方案根因/影响完成后才改产品。UI部分只做真实交互/截图；如提取非UI数据合同才做聚焦正向测试，不新增UI自动化。独立候选bundle/服务复测同一实际产物，鼠标/键盘查看两个不同站点、明确坐标和字段，原生下载逐值/字节保持；双语主题和normal/expanded视图按实际覆盖记载，未覆盖不虚称。
4. 原进程正常退出、0模型审计、旧数据/消息/文件/所有原下载保全；清晰提交、fresh fetch/普通merge、待推集合审查、正常push原句柄join0及独立实际远端核对后继续。

当前仍为体验调查，尚无原生复现/产品修改或最终功能方案。

## 已复现缺口、根因与实施方案

- 基线原71813/PID39452、54879/ui，真实Chrome241807376。本人从同一实际map@1展开，AX定位和原图坐标分别点击观测站A；baseline-station-click与baseline-pointer-click均人工查看，地图只保留图钉，没有编号/readings详情反馈。原生Tab从作品关闭按钮到地图canvas，再到放大地图，跳过全部五个站点。真实AX只作定位及键盘焦点事实，截图证明可见呈现。
- 直接原因是唯一renderMarkers只setLngLat/addTo/aria-label，从未setPopup；native Marker在没有Popup和拖动时保持非交互role，不提供tabindex或详情键盘行为。源CSV、真实producer/persisted/export完整含name/station_id/readings，故不是数据或工具投影缺失。之前点几何修复及取景修复明确没有扩展属性交互，不能靠增加模型正文表格替代地图内查看能力。
- 横向影响：所有Work/Task/Mission等产物入口共用唯一MapArtifact；Point/MultiPoint都经过同一points投影，后者每位置保留同feature属性。普通/展开为同一实例，popup应挂原map内部，原popover焦点边界保持。线面图层/图例/配色、取景、导出、schema/持久数据/模型请求/工具声明均不变，无迁移。没有执行调度或终态异常。
- 使用现MapLibre Marker.setPopup + Popup.setDOMContent，原生所有者负责锚点、世界副本、viewport定位、点击与Enter/Space。以当前经纬度二元原值和Object.entries(properties)创建dl/dt/dd，仅textContent写入原数据；值按JSON文本展示，作者字段/字符串/数字/null/数组/对象的技术表示保持，不插HTML、不裁剪字段、不补伪内容。新增产品经纬度标签及关闭详情名称接中英；作者name/字段身份不翻译。
- 单一popup本地化helper通过公开getElement更新可见经纬度标签、dialog名称及原关闭按钮；同时用于原生open和locale effect，保证关闭时改语言、再次打开也正确，不写MapLibre私有_locale或重建map。CSS沿现surface/text/border/shadow/ui-scale token呈现可滚动dl与四向原生tip，给可聚焦marker明确focus-visible。
- 宿主仅补原生Popup未提供的局部关闭焦点合同：原生close button的应用onclick返回原marker；Escape在当前popup内preventDefault/stopPropagation后remove并返回原marker，避免浏览器CloseWatcher连带关闭展开作品。不开第二弹层、不复制坐标定位或Enter/Space选择逻辑。原生popup打开时关闭另一native popup，保持单个当前详情；只持有当前原生Marker引用，不持久化另一个选择事实。
- 现theme会移除并重建markers，新增详情必须沿同一生命周期：重建前从native isOpen取得当前位置，重建后在同位置togglePopup恢复；不是另一份选择存储。MapLibre Marker.remove已移除自身Popup，组件销毁继续唯一marker/map清理。语言更新只改可见产品标签，保留原生详情内容和相机。
- 验收：新Node候选bundle、新无凭据历史服务、原产物不变。点击A查看[178.5,10]/name/station_id/readings12；键盘到B或C、Enter/Space查看对应原属性/负经度；Escape关闭详情并回marker且作品仍展开，原生关闭按钮回marker，切另一站显示正确数据。普通/展开、中英、深色/恢复主题按实际操作截图；真实下载仍1394B且完整等于生产导出。纯UI功能，不新增或运行UI测试，也不为未改非UI路径重复单测。类型、CSS token、i18n和真实构建检查只作补充。
- 风险：原生Space默认滚动、主题重建焦点、tooltip越界和嵌套popover Escape仍待实际候选验证；若出现先追根因再修正，不预先复制原生键盘实现。未覆盖复杂属性/空属性/大量点/多点原生样本时明确保留边界，不以当前五站冒称全几何视觉通过。基线原71813已明确join0/0模型，自有页面关闭；尚未修改产品。

参考：[原生Marker.setPopup](https://maplibre.org/maplibre-gl-js/docs/API/classes/Marker/#setpopup) · [Popup.setDOMContent](https://maplibre.org/maplibre-gl-js/docs/API/classes/Popup/#setdomcontent)。已核对实际6.4.1源码，官方当前页面版本不等同本地版本。

- 实施自查补充：schema允许2万feature，若每个marker提前构造完整属性DOM，会在尚未打开详情时按全部属性分配节点。此为可确定的新增资源开销，非已测性能事故。改为原生Popup open时才从同一源feature创建文本节点；公开setDOMContent允许加到map后设置内容，不维护第二属性缓存，原生Popup仍是唯一内容与生命周期所有者。此修订在候选构建/页面验收前完成，未声称大数据性能已通过。

## 首候选真实失败及修订

- 类型原58939→cb1277/0、Node原56498→fcf58b/0（1分11秒）、i18n3531键/CSS token和renderer surface均通过。首候选原84213/PID27760、58336/ui；实际点击A出现[178.5,10]/name/编号A/readings12，截图本人复核；Escape返回A且作品保持展开，Tab真实到B，focus-visible可见。
- 但真实Return与Space在B均无详情，candidate-keyboard-first-failure及AX保留。源码证据：当前调用链setPopup(popup).addTo(map)，前者注册keypress；后者第一步this.remove()，remove明确移除同一keypress，而addTo只恢复click/map click和拖动监听，没有恢复Popup按键监听。鼠标正常与键盘失败来自同一注册顺序，不能以角色button和tabindex存在冒称键盘通过。MapLibre公开示例同顺序不能覆盖实际安装实现事实；当前全仓唯一Popup调用即本批新路径。
- 修订为唯一调用链先addTo(map)，再setPopup(popup)，让原生按键监听在最后挂载之后注册；不补Enter/Space handler，不改依赖或使用另一键盘实现。主题重建亦同此顺序。原生Popup依旧负责位置和Toggle，下一候选重做原失败动作。
- candidate-station-a原图还显示默认close glyph只有极小的固有点击区域，当前自定义CSS只改color，原生按钮padding0导致目标过小。复用既有oc-density-icon-button尺寸、字体/line-height和radius token，详情为关闭按钮预留右侧空间，不改全局按钮或原生关闭事件。此为本人视觉复核后的同批局部修订，首图不计为最终关闭控件视觉通过。
- 首候选自有页面已关闭，原84213明确join0/0模型；保留首候选bundle、实现/CSS和运行脚本原件，后续使用独立final-ui/新进程，不覆盖首候选失败证据。

## 最终真实验收与边界

- 最终类型95082→8750cc/0、Node构建14951→7a574e/0（1分26秒），CSS检查886990/0、renderer surface a281a2/0；此前中英i18n检查6b8cc2/0，两语言3531键。均为补充检查，视觉结论来自下述真实页面。
- 最终原84501/PID37828、56886/ui，Chrome241807386，本人实际展开后Tab至A并Return打开，完整坐标[178.5,10]及readings12；Escape关闭并回A，作品仍展开。Tab至B后Space打开，完整[179.2,11]/17；点击原生关闭按钮回B。C Return显示[-179.7,10.5]/9，随后D Return替换为[-178.9,9.8]/14，同一地图只保留当前详情。收起作品仍显示D，面板在地图内正确锚定。
- 深色切换后D仍保留14和原负经度；打开状态切英语后产品坐标/关闭名称变更，原name/station_id/readings身份不翻译。关闭后改回中文及跟随系统，再Return打开E显示[179.8,10.2]/11和中文名称，证明关闭期间语言更新后的再次打开路径。最后一张恢复截图抓到过渡帧（无popup），原图保留；另取final-restored-station-e-settled实际呈现图并人工复核，不以AX存在代替视觉通过。关闭按钮采用当前密度尺寸，实际focus轮廓和正文均可见。
- 原生下载产生“跨180°观测站｜合成坐标核对 (3).geojson”1394B。真实当前API HTTP200，经正式InteractiveArtifactRecord解析，完整payload逐值等于原Sol producer；原生下载完整字节等于现artifactExports和旧冻结导出，检查73e0e1/0。没有修改原坐标、属性或导出格式。自有Chrome页已关闭，原84501→2fc786实际exit0/0模型。
- 本批没有新增Provider请求，复用已完成真实任务17次精确gpt-6.1-sol流式HTTP200/EOF、16逻辑完成、2会话18消息的实际产物；未为当前UI能力伪造消息或改旧goal blocked状态。隔离历史页面没有复制凭据/模型目录，模型不可用提示是环境真实事实。
- 五个Point、平面属性、普通/展开、中英、深色/系统主题及原生键盘已覆盖。MultiPoint、复杂/null/HTML字面量属性、超长属性滚动与大数据性能没有本批原生样本，明确未达成这些额外覆盖，不冒称全几何/全属性验证。没有发现新的队列/恢复/终态异常。此前健康超时根因仍未知，本批也没有声称修复连接问题。
- 工作期间并行发布任务已独立提交763244299e7f4f14c58894c67e6e9aad5af24271（15文件）；在本批提交前实际HEAD/upstream/远端均已相等，记录6d6a7b。其发布实现与测试不属于本站点改动，本批不修改或重复暂存；原始用户脏工作区与随后外部source-admission修改均继续保留。
- 保护检查首806e2c/1把“没有复制现有模型目录”误写为“目录文件不存在”，没有触及业务原件。实际三个历史服务均由ModelsDev.Data→provisionDefaultCatalog从随包bootstrap主动生成公开models.json（88条Provider），不是复制用户目录或自动网络refresh。检查器修正为实际凭据记录0、公开目录已生成和0模型审计；3ed677原17191→f29319/0，连同既有全链保护重跑通过，保留首失败检查器。原92表/33文件/18完整消息、原项目Git/四份trace及所有旧下载继续核对，没有用源码摘要替代行为正确性。

真实证据：[原始截图与检查回执](../../artifacts/2026-12-03-map-point-inspection/README.md)。

- 交付补充检查：docs:check ba9458/0（354操作、26组），architecture-index 9279f3/0（20当前架构文档）；归档50项原件2169836B、ZIP1398783B，另附基线/最终截图供直接复核。提交与推送以原始进程退出及独立远端核对为准。

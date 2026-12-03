# 可编辑表格公式、状态与真实导出调查

## Recall

用户要求持续本人迭代直到明确停止，禁止Codex子agent；已授权现有成对凭据、完整模型目录及不限量精确openai/gpt-6.1-sol流式调用。每批先根因和影响方案落盘，再修复、真实桌面截图人工复核、聚焦正向非UI检查、范围提交、fresh fetch/普通合并与正常hooks推送。保留178原工作区项及五用户索引，不创建分支/工作树，不发布，不操作用户进程，不把凭据写入任何证据。

起点3e6535486d66c08c025c8b0ddb757312c7c57dce：上一批已经修复CodeArtifact随真实对话虚拟回收丢本地草稿，真实三份税率文件及最终候选滚动/切session/两语言/Copy/Download均通过。独立远端与工作区一致、原26Sol/23logical done、2session26消息，0Task，原business/candidate均真实退出0。上一批post-push原guard32865的tool输出遇上下文截断且该handle已关闭，日志显示passed但不能补造原tool exit；本批新输出目录重新只读验证完整旧链并记录新原handle实际退出。

已读：根AGENTS用户全文、benchmark-debug-template与computer-use技能、07-panel Spreadsheet/Code段落、SpreadsheetArtifact、univer-spreadsheet-adapter、现schema/tool/persist/真实Runtime及已有隔离脚本。搜索实际renderer两入口与现owner待本批进一步全仓核实。首次猜candidate-view.ts及adapter.d.ts不存在、rg猜src/artifact路径不存在；已以实际rg --files定位history-view.ts/interactive-artifact/schema.ts，工具失误不能当产品证据。

## 调查与验收计划（产品未改）

真实直接Work读取合成3行报价CSV，标准库Decimal程序产生全部CSV/报告及三个真实子进程正向测试，发布含明细与汇总两个sheet的editable spreadsheet@1。独立预期原quantity6、subtotal21.55；本人把明细B2从2改3，D2应30、B5应7、D5及汇总应31.55，完整原生下载两CSV应与当前可见值一致。本人普通滚动离开/返回以及切另一真实session/返回后检查当前修改与原发布身份。修改全部在专用隔离服务，UI沿用main对应上一批candidate-ui，真实Provider先分别验证凭据可用/模型目录投影/实际精确流式请求。无总时长门槛，180秒无真实活动才诊断；只读SSE观察、实际readers排空后停止自有服务，一次冻结原DB全部表/文件/消息/trace/Git，后续只读或私有副本消费，不重跑原项目。候选从已完成DB clone，不复制凭据且0模型。

未证实缺陷，禁止仅凭局部mount源码就修。发现后补齐现象、触发、控制/数据流根因、旧路径未治、所有定义/调用/公共契约/数据/测试/文档/交付风险再实施。若出现调度/并发/恢复/终态异常，立即共享机制横审。UI仅原生CUA交互/截图本人复核，禁止UI自动化测试；相关纯服务测试按当前正确状态/明确错误契约验证。无版本、发布、DB迁移预设。

## 已开始真实任务

4a7643/0创建本批scratch/spec并保存178原状态和五索引bytes。旧完整链只读guard原77792→fea98e实际0，重新验证而未补造上一批截断tool返回。原business81255/pid7356/55923，ses_hYVEU1oT53fIYpMdtUR7真实预检credentials usable/catalog projected/actual gpt-6.1-sol streaming。0144e4/0创建唯一Work ses_hxcUniG3G1cxq97jGWhf/prj_h61Qhx4m6ausQwzsWADH；原SSE观察29807。本人CUA独立tab241807899输入exact任务并只点一次发送，business-submitted.jpg为切换瞬间草稿图，不作为已发送证据；后续business-submitted-settled.jpg实际亲见完整用户消息与work读取README，才确认进入真实运行。产品尚未修改。

## 实施前根因、影响与方案定案

本人真实输入B2→3：baseline-edited-detail.jpg显示D2=30.00/B5=7/D5=31.55；baseline-edited-summary.jpg显示跨表31.55。原生下载明细155B及汇总38B，eb0436/0和1eda5b/0按完整CSV行/文本ID/数值独立验证，与真实当前工作簿一致。工作簿关闭展开视图本身仍31.55。随后只有点击已有Reply with OK侧栏、亲见其真实OK回复、点击原报价会话返回；没有新消息、reload、关闭页面或模型修改。baseline-after-session-return.jpg亲见B2=2、D2=20.00、B5=6、D5=21.55，完整原生Copy也逐行恢复原发布。1eda5b/0真实生产GET200 payload与原publish参数整对象一致，原immutable publication art_g0VckJnZf00Mu5VtwZS0没有变化。普通向上3页只到当前短对话顶部，工作簿仍部分可见，没有造成回收，baseline-scrolled-away及其settled图不能证明滚出/复现；本批以实际切session作为直接触发证据。

该现象符合旧“编辑仅保留在当前视图”的已声明限制，不伪称旧公式或导出错误。本批改进点是自然会话导航丢失未下载的临时工作簿；上一批代码已经使用有界UI owner解决相同用户生命周期，但表格仍只在Univer实例。数据流：InteractiveArtifactPart唯一构造SpreadsheetArtifact（CardParts/ProjectDeliveries复用此入口），其onMount仅从immutable payload构造workbookSnapshot→univerAPI.createWorkbook；onCleanup无条件univer.dispose，单元格值/公式/格式/工作表只在该实例，切源/虚拟item退休重新创建时没有当前快照可恢复。导出正确地workbook.save取当前状态，旧fitColumns/locale同实例方案未涉及退休生命周期，因此未根治导航成本。没有持久的draft/API更新路径，Code的文本source不能代替完整Workbook，否则公式、格式与多sheet会损失。

横向已搜全部SpreadsheetArtifact/mountUniverSpreadsheet/代码draft的定义调用、InteractiveArtifactPart真实stateKey、ProjectDeliveries、Frame现Popover（关闭只切视图不重建）、Conversation Virtualizer pin与cleanup、07-panel现Spreadsheet/Code合同、schema公式/literal联合、persist immutable insert及生产GET。Spreadsheet只有这一实际renderer入口；正式Office XLSX和只读snapshot文件不使用该mount，本批排除。现conversation-ui有唯一全局store、MAX_UI_ENTRIES=200和remember primitive；添加该store内独立artifactSpreadsheetDrafts字符串记录及get/set方法，以[API authority revision,canonical readingStateKey]为键，复用同一200条上限，不创建新store/配置/localStorage/服务端状态。工作簿活跃期间仍由现Univer单独编辑；只有renderer退休前通过公开workbook.save生成完整JSON快照交给该临时reader状态，下一mount从此快照创建同一Univer，再次退休替换。不是持续镜像第二个活动工作簿，不合成消息/命令、不改虚拟化保活、不拦导航。界面一份实例仍保留现公式/导出链，缓存只保留最近200份退休的editable工作簿，页面reload或缓存淘汰会释放；下载是明确保存方式。多个同时可编辑的视图之间实时合并不在本批能力内，不声明协作编辑、Undo跨实例或活动sheet/光标保留。

SpreadsheetArtifact增加required stateKey从既有readingStateKey转发；onMount捕获该id/authority和editable，读取缓存后传唯一adapter；cleanup先存该实际mounted workbook的snapshot，再finally dispose，readonly不保存。Adapter仅扩展一个可选snapshot参数和snapshot accessor，原snapshot构造/CSV计算/格式/当前locale/theme保持。快照JSON由本应用公开save产生并由JSON.parse消费；解析错误进入现load_failed，不fallback旧payload。当前语言仍由同一公开locale service维护。两语言说明移除组件寿命承诺，明确下载保存CSV仅值。同步07-panel的生命周期段；同时删除已触及范围内仍宣称Code重建恢复原值的过期段，统一到上一批已交付200文本draft合同，不保留相互冲突定义。

权威资料已核对安装0.25.1 core IWorkbookData完整schema与官方[Univer Sheets API](https://docs.univer.ai/guides/sheets/features/core/sheets-api)：save输出工作簿快照、createWorkbook接受IWorkbookData、整个宿主页卸载仍调用univer.dispose。无需新增依赖或使用已弃用onCommandExecuted；不订阅所有命令或把命令关键字当编辑规则。

纯store正向测试核对完整多sheet快照JSON（literal数值/跨表公式/格式/顺序）跨clear/source切换取回、两个发布与两个authority隔离、无active conversation、最近200边界。只测状态契约，不UI/DOM/快照测试。相关原Code/reading/source测试与types/Node/i18n/renderer/docs/arch检查。候选0模型clone本批完成DB：真实数量3→跨session返回仍3/31.55、再改4→41.55（证明恢复了真实可重算公式）、两sheet原生CSV全行独立验证、同实例语言/fitColumns与中文英文截图。这次不改后端/Provider/调度/工具/持久格式/版本，无迁移或发布。

原请求物理15条中第0为fetch_failed/status null，真实传输原因未知，不能称全15成功；其后14精确Sol200/EOF，12持久logical均done/attempt1，无Task。原service81255→92f6ed actual0、observer29807→9df98c actual0且之后health200，再owned stop；权限对副本退休且原auth/models完整相等。855648/0一次冻结92表/36文件226231B、2session14完整生产消息与4原trace，后续不重跑原件。本批不是调度终态异常，不拿fetch失败猜测共享队列缺陷。产品修改尚未开始。

## 实施和局部验证

现六实现文件和两个语言值/07-panel按上述方案落地；未改Code产品逻辑，仅修正其过期架构段。Adapter在createUniver前解析唯一来源snapshot，解析错误不会新分配Univer；读取原payload只限没有本地snapshot的首次mount，非错误fallback。清理时捕获原reader id/authority，存完整save JSON后finally dispose；不读取已切换后的props决定旧draft归属。

首次聚焦runner acffe7/1：新增4正向6断言、原Code4/7及reading9/21均通过，但后续参数误猜artifact-source-scope.test.ts并不存在，runner正确报未匹配并退出1；没有运行全量或UI测试。实际rg --files后仅重跑真实conversation-artifact-scope.test.ts(2/4)及conversation-artifact-compound-authority.test.ts(15/38)，1dfe4e/0。总计34正向76断言分别有原runner证据，首命令错误仍保留。不为适配旧测试留下旧逻辑。

types原70050→9099d7 actual0；i18n a89822/0、renderer b8083d/0。Node build原17301仍待实际join。086ac5/0从冻结后完整复制pricing.py4564B/test3468B/README/输入到私有消费目录，真实三个正向子进程测试与正式default CLI均0，独立Decimal逐行全部CSV129B一致。没有重跑或修改原业务项目。候选真实UI尚待验收，不能以局部测试/构建替代。

## 候选真实桌面验收与取证纠正

Node原17301→26615b actual0。候选原6900/pid38940/58487从已完成原DB clone，无凭据/模型目录且强制0模型；原tab241807903本人B2改3，实际切原OK会话且亲见OK后返回，candidate-retained-detail-expanded.jpg亲见B2=3/D2=30.00/B5=7/D5=31.55。进一步B2改4，candidate-recalculated-detail.jpg亲见4/40.00/8/41.55，candidate-restored-formula.jpg的真实公式栏仍=B2*C2，candidate-recalculated-summary.jpg跨表41.55。第二次实际切OK/回原，candidate-second-return-latest.jpg保持最新4/8/41.55，证明退休快照可替换，不只恢复第一次值。

实际下载候选明细/汇总(1)155/38B，全行41.55；点击fitColumns后数据与公式仍正确，截图列宽无可确认变化，故不声称本批证明宽度变化。英文/中文真实Settings外观切换、返回和展开，candidate-english-workbook.jpg与candidate-chinese-workbook.jpg分别亲见完整当前语言控件/说明、原始中文sheet标签/数据身份保留、汇总41.55，恢复中文。候选界面出现Model configuration unavailable是本候选刻意没有Provider权限/目录的只读状态，不伪称本UI又运行了Sol。

9eaf29/1独立消费检查确实失败：前一次candidate-retained-detail-copy.txt通过浏览器clipboard.readText得到原21.55，非预期31.55；该记录不作为通过证据。不能以图中31.55掩盖它。重开同一0模型候选专用tab241807907（没有重开原业务），再次真实2→3并切OK往返；即使已看到“已复制”，browser clipboard.readText仍给前页4/41.55（candidate-confirmed-retained-copy.txt）。随后在原生空composer Ctrl+V也呈旧值，已清空且从未发送。该次复合工具路径未证明复制结果，不把两个错误值改写为期望。

继续对照唯一ArtifactActions→copyText→browser navigator.clipboard.writeText与相同workbook.save导出供应器，未发现缓存旧导出路径；按实际数据流不打补丁。241807907再次原生下载明细(2)155B，再在一轮预定原生操作中点击Copy→空composer→Ctrl+V（没有中间browser clipboard读取），本人AX和candidate-native-copy-paste.jpg亲见完整当前3/7/31.55。完整当前AX保存在candidate-native-copy-paste.ax.txt，从其真实textarea提取candidate-native-paste-confirmed.txt，随后清空未发送草稿且关闭专用tab。该正向事实证实真实Copy/Paste与当前导出一致；旧两次跨API读取的具体外部工具同步原因仍未知，不把它猜作产品状态/公式根因。

本地消费脚本第一次修正0f2663/1是内联Python else4词法错误，未运行任何语句；改为落盘可读verify-native-consumption.py后f6181f/0，逐行核对全部5个实际Downloads原件及副本、31.55原生paste、41.55最终copy，真实GET完整原immutable publication仍相等。原错误记录保留并明确限定，不UI自动化测试、不改产品Clipboard实现。

候选原6900→6ab397 actual0/0models/没有未完成Task recovery。原55923页241807899已关闭且inventory为空；候选903和907亦均owned close，后续再核inventory。所有截图本人实际查看；本批未证明当前短对话的虚拟回收、同时多视图合并、跨reload持久化、缓存淘汰UI、readonly单独UI、ProjectDeliveries单独UI、Undo/活动sheet光标或其他平台，均不宣称。已完成自然session往返、两次公式重算、两个sheet、两语言、Copy/Paste和原生下载核心范围。

## 提交前收敛

1cdeb0/0候选一次冻结92表/12文件2066600B；所有原根完整表/文件、Git HEAD/index/status、四trace、实际MessageStore的2session14消息、五native原件全bytes和全部旧链，再由本批verify-originals.py原45473→0b1a02 actual0独立验证。结果retainedFetchFailure:0指物理请求下标0，非失败次数为零；该失败完整保留，14个成功流和12logical done分开计。两个端口55923/58487的专用页面inventory实际为空。此后不重新启动/冻结本批原运行，不覆盖已归档证据。

范围：6个产品实现文件（含两语言）、新纯store正向测试、07-panel、当前spec、三索引及四证据文件，共16文件；保留五索引原用户内容与178原状态。before/after184552/128028B分别对应真实旧版切回2/6/21.55与候选3/7/31.55。9份最终实施副本将与提交内容保持完整字节一致。文档/架构检查和完整差异复核、范围提交、fresh fetch/普通merge、完整待推送集合检查、normal hook push原进程实际结果及独立远端验证仍按实际后续日志，不在此预先声称完成。不创建版本、tag、Release或PR。

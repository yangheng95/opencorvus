# 可编辑工作簿真实交接与导出调查

## Recall

用户要求本人持续按批次调查、先根因影响分析及规格、实际修复、真实桌面页面和截图人工复核、聚焦正向检查、清晰提交、最新上游普通合并和正常推送，再进入下一批；不使用子agent。现有凭据和完整配对模型目录已授权，精确 openai/gpt-6.1-sol 流式请求不限量。不开分支/工作树、不发布、不操作用户在用窗口、不做任何界面自动化测试。保护用户171删除、五索引与发布WIP，暂存只包含本任务增量。

上一批39d878a7623d3fb42974f176b10fa59492120c09已正常推送，c9d01b实际0，bfeb70独立确认本地/上游/实际远端相同、0/0、9文件67归档成员、暂存空、181状态项。修复两个Solid读取者自动反馈，52项127断言、40项实际无头表格状态转换、120行真实模型产物、原生筛选/翻页/排序/跨项目返回及工具长输出阅读截图通过。真实业务源42718→f3c342、三历史视图均实际0、paired copies retired；92表100文件294379B及5完整消息/5物理精确Sol流冻结一次，不重开或追加。最新保护入口为前批 scratch/verify-originals.py；本批 initial-protection 原32370→c84815实际0，包含完整旧链。新输出目录必须绝对且不存在。

已读前批表格反馈Recall、12-04工作簿日期Recall与全部根因/实施/真实验收、07-panel的唯一Univer/本地快照/CSV契约、office-document唯一validate、当前SpreadsheetArtifact/Univer adapter/artifact-export及正向服务测试。全仓检索date1904/dateSystem/1904/原生runtime锁和构建调用。当前产品尚未修改。

## 1904原生日期限制复核

先前发现真实1904源PNG错移1462天；已通过唯一原生get投影dateSystem且validate返回unsupported_preview_date_system，不给错误预览颁发回执。本批查阅官方最新发布仍为v1.0.163（fecece3），官方main HtmlPreview.GetFormattedCellValue仍调用ApplyNumberFormat(numVal, fmtCode)，没有消费工作簿基准。来源：https://github.com/iOfficeAI/OfficeCLI/releases/tag/v1.0.163 和 https://raw.githubusercontent.com/iOfficeAI/OfficeCLI/main/src/officecli/Handlers/Excel/ExcelHandler.HtmlPreview.cs 。本仓固定1.0.158且唯一8平台原生包锁；升级没有正确性证据。本批不改日期序列、不改原件、不加另一渲染器或宿主日期转换，不宣称1904原生预览已修复，也不为此发布未经验证运行时。

## 本批真实任务与验收方案（产品修改前）

转入可编辑交接工作簿真实任务：通过新的隔离开发服务/ui/、配对授权预检和原生Chrome发送 scratch/business-request.md 原文一次，四合成记录含前导零/公式样文字编号、负数、零和真正空白；登记/说明两页、公式汇总。要求页面可编辑工作簿，自然请求不提供工具名或顺序。当前尚未执行，不把模型自述当证据。

本人实际修改备注，含有意义的末尾空格和换行，切换工作表/阅读者后返回，下载当前工作簿CSV；真实下载逐格与实际模型payload和所做编辑核对。未编辑源、修改后导出和本地返回都须真实原生界面/截图人工复核。分析未知：模型会否选择spreadsheet@1、原生编辑/导出及本地保存行为是否正确；没有实证不提前判bug。代码线索：当前live export取rich-text dataStream.trimEnd()；需先查真实Univer文本存储契约及运行值，不能把内部终止符与用户空白混为一谈。

发现问题后先补现象/触发/流根因/旧路径不足/定义调用公共契约/数据测试文档交付风险完整分析，再改唯一实现。非界面转换可增加聚焦正向真实输出测试；不新增DOM/组件/源码文案/自动化截图等测试。当前检索到overlay-artifact-names实为打包名转换测试，非界面断言；artifact-export为纯数据序列化合同。无持久格式演进证据，不改schema或迁移。尚未发现调度异常，若出现按共享机制全面审计而非归咎模型。

停止与保护：无活动180秒调查，流式reader与逻辑终态分开核对；observer正常退出→health→源正常退出→成对副本退役与源授权bytes相等；全消息/92表/文件/Git/trace冻结一次；后续只读保护。归档不含auth/models/DB/私有完整消息/请求SSE。记录actual原句柄退出，不以远端已存在冒充push成功。同步索引/docs:check，范围提交、fresh fetch/普通merge、全待推集合审查、必要验证、正常hook push及独立远端核对。

## 已复现现象、根因、影响和实施方案（产品修改前）

真实源原25330/P41316/55215，预检ses_hLS5Y1fyLZb1HTOgWfxj验证凭据可用、完整模型目录投影、实际gpt-6.1-sol且streaming=true；新Work ses_hmNwixnyREtVOXJ3i0iQ，独立aaf06c19-f763-4e0e-8956-49381caa4521。原生Chrome241808152发送自然请求一次，39秒完成，可编辑双页原生Univer，四条原文编号、负数/零/空金额、公式汇总11/120实际可见。模型准确披露自身未操控页面；本人的桌面验收补上此环节，不把模型自述当通过。通用publish工具直接可见并实际成功；后续能力发现未被host强制。

第一个缺陷已两次原生复现：在展开工作簿E2/E5用F2进入编辑，Alt+Enter确实插入换行，松开Alt后全局文件菜单获焦，工作簿因真实焦点移出而收回inline。第二次严格分离输入前后截图/单次Alt+Return及AX，baseline-alt-enter-before-ready.jpg与after-ready.jpg显示同一E5换行验证，输出聚焦文件、107折叠。初次多键序列受抢焦影响，后续“末行”没有进入预期E2；后来粘贴的真实多行内容位于E3，不伪称E2。截图有一帧旧图情况，归档采用另拍ready图而非标题推断。

控制流根因：TitlebarMenubar唯一document keydown handler在event.defaultPrevented/isComposing直接返回，留下此前Alt keydown设置的altPressedOnly=true。已安装Univer0.25.1 EditorBreakLineShortcut明确绑定ENTER|ALT，ShortcutService._resolveKeyboardEvent执行真实命令后preventDefault（不stopPropagation）。菜单因此漏看本轮已经有Enter；keyup误走裸Alt的focusTrigger(file)。top-layer.closeWorkspaceOnFocusOut按真实relatedTarget外移关闭展开视图，是正确的当前公共合同，不应删除该关闭行为来遮盖菜单抢焦。此前菜单关闭动效和确认键盘handoff修复分别处理菜单卸载/Enter字符默认行为，未覆盖已消费组合键的Alt标记。

共享影响审计：全仓只有TitlebarMenubar维护altPressedOnly；所有Windows/Linux页面的已消费Alt组合（包括嵌入编辑器）共享该标记。全局其他altKey处理和文件快捷键以defaultPrevented/修饰键边界工作，无第二套裸Alt状态。普通前台Dialog和macOS原生菜单独立合同保留。修复在唯一keydown入口先对非Alt按键清理altPressedOnly，再尊重defaultPrevented/isComposing；不新增事件监听层/定时器/编辑器特判/host路由。实际回验Alt+Enter连续输入、裸Alt、Alt+F菜单、Escape返回，及前台普通对话框边界。该部分纯UI交付，只做原生真实页面，不加键盘事件/DOM/组件测试。

第二个缺陷：普通单行原生备注“已复核  ”首次下载(1).csv保留两个空格，不能说全部文本都丢。原生E3实际粘贴并提交“首行\n末行  \n”；随后Ctrl+C从同一实际单元格复制，原生剪贴板text/plain仍精确包含两个末尾空格和末尾换行。实际原生下载(2).csv第二条备注却为“首行\r末行”，丢掉末尾空格和末尾换行（285B），独立Python csv读取证明，非只凭源码猜测。第一次读取脚本stdout默认cp1252报UnicodeEncodeError，原数据未动；用ASCII JSON输出重跑actual0，保留失败事实。

数据流根因：唯一mounted adapter直接对native workbook.save()的cell.p.body.dataStream调用trimEnd，把库文档终止标记和用户所有末尾空白一起删掉。Univer0.25.1官方已导出getOriginCellValue，其富文本经同库getPlainText只去掉一个文档末尾CRLF，保留用户段落CR、空格、tab等；普通v保持原数值/布尔/文字类型。已核对官方Cell Data/Document Body/Rich Text文档与本机固定版本实际源码（外网最新版接口不可直接套用）：https://docs.univer.ai/guides/sheets/model/cell-data 和 https://docs.univer.ai/guides/docs/model/document-body 。实际复制将段落CR转换成LF，CSV核对时明确按此语义规范化，不能用trim掩盖数据。无须自己写字符串终止符解析器或修改编辑/保存数据。

影响全部workbook mounted live CSV和Copy（同一exportFiles供应者）、各工作表/独立阅读者；canonical payload serializer保留原scalar，没有rich-text输入，不是双读写或新备用路径。artifactCSV仍统一文本防公式逃逸/引号，保留负数numeric/0/null的原合同和2,000,000单元格上限、文件名唯一分配。将现live CSV block移到唯一纯数据服务artifact-spreadsheet-export.ts，使用固定库的getOriginCellValue(cell) ?? cell?.f ?? ""，adapter只传实际save快照。新服务仅由懒加载adapter导入，避免在通用artifact-export强制提前加载Univer；没有第二份导出实现。聚焦正向测试从真实Univer core模型保存到该生产服务，明确逐值/公式计算值/空白/多行/富文本优先级/文件名/范围错误输出。mock或构造快照只能局部合同，真实native编辑下载仍是主要验收。

不改LLM配置/声明/Provider/schema/迁移/原模型payload或原文件，无调度/恢复/并发异常；Task/Mission共享渲染消费同一组件，但未实际执行它们，不声称其端到端。没有过时代码/兼容层清理；替换现有live导出块时删除旧块。只改两个实际缺陷、一个纯服务及聚焦正向测试、当前架构和本批证据文档，范围之外不清理。

## 实施、真实运行和检查结果

唯一菜单入口提前清理被消费组合键的裸Alt标记；唯一live CSV块迁入懒加载纯服务，原块删除，使用Univer公共原始值解释。没有新状态机/后备路径/另一个模型调用入口，旧原件/1904资格限制不变。新增五个纯数据正向案例从实际Univer.createUnit的Workbook.getSnapshot进入生产CSV服务，覆盖富文本优先级/末尾空格和段落/tab/不换行空格、scalar类型、公式当前值与明确未计算表达式、空页、页顺序/文件名分配、具体容量错误。

首次ea4d4c检查60通过/5失败：测试函数先dispose真实Univer再返回其仍引用的原快照，dispose清空model所以结果为空。改为在dispose前structuredClone原模型快照（与真实save的数据脱离生命周期一致），产品没有为测试保留旧转换。f19ef7实际0，4文件65案例77断言；类型1719→e4d951实际0；Node构建28620→d37438实际0（1分7秒）；7dd896 docs354操作/26组及renderer公共面检查通过。两次临时Python读取遗漏显式UTF8而受cp1252报错，已在本批新脚本修正、原数据未改；不存在用工具故障掩盖未验收。

原生真实业务已排空：7个精确Sol物理流全部settled/200/EOF，5持久逻辑done、0failed/aborted/retry。observer65792→a45bc6实际0，55afed真实health200后源25330→59c1f7实际0，成对副本退役且授权原件auth/models逐bytes保持。3a0be4生产MessageStore一次封存两Session共7完整消息；同次92表100文件292412B/3Git/4trace冻结一次，不重开/再封存。真实registered art_g0VcntNQr00Rsmed8ILX，canonical publication与实际producer/publication part关联由生产findInteractiveArtifact核对。

初次生产检查59ea58与诊断428bec实际1：校验器把解析器显式presentation:undefined与JSON持久化后不存在的字段作严格对象形状比较；递归逐值差异为空。6154c5独立输出producerUndefinedFields=[presentation]、actualKeys对应现JSON合同。将实际schema投影经过其JSON持久化边界后，完整producer/canonical相等、四记录逐字段、两SUM定义/11/120、两页editable及281B原生未编辑下载全bytes通过；没有修改产品或原消息去满足脚本。

候选72573/P11776/50774复制一次已冻结业务数据，只投影自有副本的项目/Session目录和附件数据库命名空间，复制时无auth/models；原件只读。专用Chrome241808162真实运行候选当前构建。同一E2的Alt+Enter保持输入焦点/展开，随后真实输入第二行、末尾两个空格及第二个Alt+Enter，Return提交；原生(3).csv 288B备注精确首行CR末行两空格CR，与旧原生单元格复制的LF文本只规范化段落换行后相等。实际说明页及按内容调列宽本人查看、说明CSV下载。数量C2从10改12，原生SUM实时由11→13，金额120、负数/0/真正空白/字面=A1+1文本保持。切另一真实项目Reply with OK后返回，编辑的多行备注、数量12/汇总13保留；原生(4).csv 288B逐字段核对。标题稿/原件未改，历史仅阅读不发送模型请求。

菜单回验：裸Alt聚焦文件，Return展开文件菜单；Escape及Alt+F打开既定菜单，截图本人复核；进入真实重命名对话框后Alt+F及Ctrl+G仍保留原输入焦点与未改原标题，Escape取消返回原更多菜单触发器。没有保存重命名或触发其他命令。候选页已关闭，72573→c0584f实际0，0模型请求。零console error仅辅助，未替代上述截图和下载。

## 未宣称通过的相邻观察

1904原生预览仍有已证实上游限制。额外“复制文本”按钮虽显示已复制，浏览器clipboard.readText和隔离输入框实际Ctrl+V均仍取得此前单元格文本；没有证据证明是产品writer还是桌面工具的剪贴板路由问题，不猜根因、不修成兜底或称复制通过。最初015a63/020f34两次临时比较失败；def795证明所谓candidate-copied-register.csv实为16B此前单元格原文，非CSV，保留原测量但排除为成功CSV证据。当前仅把原生下载逐格核对列为通过，复制路径留给下一批单独调查。真实输入框仅粘贴观察后清空，未发送消息。原任务要求编辑/切页/下载，不要求复制；本批两个有实证修复可独立交付。

## 原件保护与交付范围复核

58aa5e实际0独立用全新隔离ModelsDev.get核对候选bootstrap公开目录：88 providers/2004073B、与生产默认目录全对象相等、无auth、0请求，目录原bytes另存私人scratch不归档。40722d实际核对候选console error=0。完整保护原7955→36e183 actual0：当前真实源92表/100文件292412B/7完整消息/7精确Sol流、全部原生下载/3Git/4trace和目录逐值/bytes保持，候选正常退役/零请求/公开目录原bytes保持，完整所有旧批链通过。没有重启、改写或追加冻结原件。

归档41成员，原始1116300B、ZIP 751074B。显式白名单仅实际桌面ready截图、合成原生下载、规范模型工作簿payload、真实检查器/日志及脱敏事实；逐成员与实际来源全bytes相等、ZIP CRC完整、按现授权真实凭据值扫描零匹配。不纳入auth/models/DB/私有完整消息/请求SSE，也不把旧一帧截图或复制测量当成功证据。当前范围四产品/检查文件（菜单、adapter、唯一纯导出服务、五正向案例），当前架构、本规格、证据及三索引。待完成最终文档检查、范围暂存和普通推送；此处不提前声称已提交或推送。

## 后续独立Windows剪贴板复验

[工作簿系统剪贴板复验](2026-12-04-workbook-system-copy.md)使用全新独立Chrome配置和Windows原生应用入口，两次实际Copy→系统Ctrl+V分别获得原始11/120和修改后13/120及多行备注，当前Copy正向路径通过。此前浏览器工具clipboard/代粘贴旧16B保留为历史测量，不能称系统复制失败或产品根因；原归档不重写。

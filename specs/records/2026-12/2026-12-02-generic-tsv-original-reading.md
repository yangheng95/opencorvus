# 通用媒体 TSV 原件阅读与快照调查

## Recall

用户要求本人持续分批迭代至明确停止；不使用子agent、委托、新Codex聊天、分支/工作树。现有成对凭据和完整模型目录、准确openai/gpt-6.1-sol所有流式请求不限次数已授权。先根因/影响分析与spec落盘，再有证据的修复/功能、聚焦正向非UI（User Interface，用户界面）检查、真实开发/ui桌面交互和逐张截图本人复核、真实Sol任务，范围提交/fresh fetch/普通upstream merge/完整pending审查/正常hooks push原exec实际0/独立远端与原件核对，然后下一批。禁止UI自动化、源码文案/DOM（Document Object Model，文档对象模型）/组件/快照/Playwright测试或截图基线/像素差异断言；不以摘要或构建替代实际功能/视觉。

前批750ea78c1cce8885400b600be4fbe90ee40ab5a7已交付JPEG（Joint Photographic Experts Group，联合图像专家组格式）复制能力：唯一ImagePreview复制路径对PNG原Blob直通，非PNG用浏览器ImageBitmap/Canvas准备同固有尺寸PNG传输；finally close，保留revision/source/generation/API（Application Programming Interface，应用程序接口）authority。原件与下载不变，旧png_required唯一替换双语conversion_failed。Node原4019/678296实际0（1m19s）、类型99284/16228e0、i18n/CSS/docs/架构73678/b236970、renderer68d7ba0；416 actual served11931B文档/main-CoDhJwF4.js2701599B/六完整资源及两目录en241657B/zh237154B全bytes等于最终产物。7合格最终/3基线/2过渡截图本人查看，原生JPEG复制PNG446711B及Control+V实际上传原bytes一致，独立仅附图Sol3自然消息/1Read全部五行/10/6695正确；PNG回归完整104410B与原件相同，JPEG下载完整189104B相同。限制包括其他客户端、EXIF方向/动画/色彩未视觉准入，完整Provider图片wire体未保留，408初次clipboard旧3根因仍未知，不能把新能力宣称为根治该事故。

415原13115/cf2e8b实际0（15准确流）、416原59832/81cffd实际0（19准确流），34全部200/EOF/readers settled/排空/成对凭据副本清理。684/688/691/694全部本人页close后两独立inventory无，用户其它页未动；当前无open activity/takeover。正常push原48495/c50808实际0，所有hooks/secret0，configured origin/main且followTags=false，仅推分支；独立原70739/dbb775实际0：remote/upstream/HEAD均750ea、0/0/index空、13文件/67安全ZIP原成员3759212B/ZIP2959143B/两JPG Git全bytes，61完整生产MessageStore快照+原空会话、124记忆、102原生下载、135canonical、本批15公共文件/三项目Git保持。旧任务不再seed/freeze/追加。

用户工作区前批180→189行，独立0.1.58发布新增.github两个workflow、CHANGELOG、work-artifact profile checker、Office生命周期测试、两打包/工作流测试与环境模块、新Office spreadsheet测试共9状态；无移除，全部未入本批提交。三个indices仅HEAD加自己一行，live用户bytes和Oct/Nov保持。可变用户源码不应与旧记录冻死；保留原始状态和并发delta，依赖动作必须先检查前一步真实退出码，不能因末条shell成功掩盖前失败。没有发布/tag/Release/PR。

本批scratch opencorvus-iteration-20261202-generic-tsv-original-reading，初始HEAD750ea/index空/当前完整状态与五索引bytes已保存。版本0.1.58/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158。417只source实际退出416，保留原exec到退役；成对credentials/catalog和实际准确流式模型分别预检，不打印凭据。CUA（Computer Use Automation，桌面交互自动化）Chrome3绑定jpegBrowser仍可复用，闲置reset首调用只getBrowser3随后nameSession；压缩后先重读Recall/cua.rewriteDocumentation。每次用fresh AX（Accessibility，无障碍）索引，截图后完整AX再操作；预览打开/滚动后需观察稳定真实画面，不把过渡截图计资格。原生下载一次后读全bytes；Windows浏览器若用Playwright需Node，本任务仅CUA。Python-X utf8，模型Python再-I；不重启用户进程。

## 已读与待证问题

已有spec 2026-12-01-tsv-delivery-reading.md及当前07-panel明确标准TSV（Tab-Separated Values，制表符分隔值）真实64行阅读/筛选/精确Decimal排序、原文/表格切换与导出已完成；复用既有保护，不重做此能力。FILE_EXT_RE已有tsv，不能再补重复条目。delimited-text-table单点使用显式text/csv或text/tab-separated-values到D3 parser，不按扩展或内容猜格式；本批不改变这个Table投影合同。

共享util/text-mime的application/octet-stream已知文本扩展含csv/jsonl/ndjson但未列tsv。该函数实际消费为ArtifactCatalog文本读取、Session user/tool-result projection、interactive artifact text source准入、FilePart/AttachmentPreview、ArtifactActions/export与ZIP成员通用文本；ZIP另有明确tsv MIME，ACP（Agent Client Protocol，智能体客户端协议）只传effectiveMime未传filename，不凭猜测改其路径。通用媒体TSV缺项只作当前线索，不能先宣称模型完全不能读取TSV。

已读ReadTool实际实现：canonical路径先读取AttachmentStore reference仅用于title，随后mime仍由Filesystem.mimeType物理后缀推断；asAttachment再向AttachmentStore.write传该推断mime。AttachmentStore/02-data公开合同要求首次媒体receipt保持、同bytes不同媒体明确冲突。因此已有generic TSV原件再次asAttachment可能因推断text/tab-separated-values冲突。这是另一个待真实证据确认的数据流边界，禁止只加扩展便宣称根治快照问题。普通canonical Read读取页当前可按实际.tsv后缀走文本，不把原文可读误报为读取丢失。

公共POST /attachment/以query.filename和真实Content-Type/raw bytes进入唯一Store.write，返回真实canonical sha/url/mime/size/filename；GET/reference返回首发真实metadata。通用上传是合法公开路径，可以用其准备本批输入，不注入会话消息或伪造tool result。当前Read/tool result fallback note只说明unsupported typed evidence，不是实际解码；不能据模型恢复或最后一句成功判断原件链完整。

当前已读util text-mime正向测试、tool-result attachment provider projection真实Store/typed输出测试，以及AttachmentPreview真实首发reference/原件读取和TextRead入口。尚未修改产品。一次猜测attachment/read-source.ts路径只读失败；实际rg inventory确认不存在，已按已返回read.ts/attachment-store/session路径调查；后续只读取rg返回路径，不再猜文件。未发现本次检索路径UI自动化测试；所有新测试必须是真实数据/工具/HTTP（Hypertext Transfer Protocol，超文本传输协议）正向契约。

## 调查与验收计划

1. 生成独立合成UTF-8 TSV原件，长编号、精确小数/退款/零量、Unicode、空备注及当前D3合同支持的quoted tab/CRLF。原bytes/CSV标准库独立预期只留scratch；模型项目只README和实际canonical上传原件，不放预期。通过真实POST /attachment/明确application/octet-stream和原.TSV文件名，保存完整真实响应/GET原bytes，不改媒体声明或添加假消息。
2. 本人真实项目入口自然请求Sol读取原件、逐字段/金额核对、asAttachment返回原件及真实file-preview text卡。输入README携带实际上传reference事实；所有通用工具直接给模型，host不gate/教路由。观察自然Read/asAttachment/发布工具输入输出、错误及实际页面，区分标准原文读取、canonical快照媒体身份、通用媒体原件预览能力，不以模型自述归因。若能力缺失如实保留基线，不能改mime/复制重传来迎合checker。
3. baseline后补齐现象、直接触发、数据/控制流根因、旧路径原因、全部定义/调用/公共合同、数据/测试/文档/交付风险与最终方案，再改产品。候选包括单点已知文本扩展，以及Read canonical快照必须保留首发媒体事实；实际影响尚未知，禁止先实施。若触及公共mime分类，应全仓搜同语义和历史决定，不建立第二配置、别名、重写receipt或格式猜测旁路。
4. 保持schema15/持久格式/原媒体/原bytes/来源URL和用户文件。若出现调度/队列/唤醒/恢复/并发/终态异常，立即共享机制横审全部入口/Task/Mission/Session occurrence（执行轮次）、正常终态/重试重启/串并行/多项目；当前无此异常证据，不把媒体错误归为调度或模型偶发。
5. 非UI变更先加聚焦正向测试暴露基线，再修复并原checker验证明确输出/原metadata/原bytes/模型文本或错误合同；不加UI自动化。真实修复后独立新项目/任务，精确模型/原件/JSON/报告/发布/原件快照/下载核对，Node前端构建和actual served仅补充证明；本人真实原文Find/Go-to-line/Copy/Download、双语和恢复中文截图人工查看。不扩展未请求移动端/原生Tauri交付，也不凭generic媒体推导Table视图。
6. 冻结新任务一次并加入61快照/124记忆/102下载/135canonical全保护，旧任务不重freeze；安全allowlist公开合成输入/真实公共输出/事实/截图，私有完整消息/记忆/DB/auth/catalog/canonical留scratch。范围提交、fetch→普通merge→完整pending/必要验证→正常push每步均先检查真实退出码，加入原push实际0并独立远端/原件/user bytes核对后下一批。当前调查未完成，不预宣称修复或交付。
## 基线完成与恢复检查点（尚未修改产品）

原ada3e6公开POST真实创建新prj_hJK9qoLMBhlcgRKNJCKd，原规范source /attachment/prj_hJK9qoLMBhlcgRKNJCKd/e4be9e57fdebab703b62d93ac44ad9684407d7cd052d1205a758dc1064a78b2a.tsv，首发application/octet-stream/明细 #27 [原件]+%20.TSV/322B；UTF8BOM/7CRLF/五记录六字段、qty11/8755分、note嵌入tab/CRLF/引号/Unicode/空串已用独立CSV/Decimal原输入核对。项目仅README2542B和实际隐藏canonical，不放标准答案或公开原件副本。Gitd7de1989283123614332accdb68a496c3b835b3c，input-originals保存任务开始前README/原bytes。

417原11972/pid27480/63442/ui source416，credentials usable/完整catalog projected/实际gpt-6.1-sol streaming分别预检。706本人真实项目入口Paste156/Send161创建ses_hpexboxRCsqzM7xdqlNy。自然11消息/1用户/9工具（5Read/2Bash/1ApplyPatch/1publish），7completed/2明确error：Read默认成功7物理行；Read asAttachment实际AttachmentMediaTypeConflictError，canonical_error_metadata明确publishedMime=application/octet-stream/requestedMime=text/tab-separated-values；原payload未改的file-preview@1/text发布实际tool-input-invalid，Zod明确file preview kind must match attachment MIME。不是凭模型自述或最后错误标题归因。两个Bash均0，独立全五记录/原字符串与CRLF note、11/8755及原bytes/媒体/README保持；JSON963B/MD3905B，报告保留两失败并给真实既有canonical原件链接，未伪造downloadUrl或卡。

706实际展开两红色失败，正常Read全部7行可见；打开快照详细诊断能看见首发generic和工具重推断text/tab-separated-values；点击自然原件链接，真实canonical弹窗只有文件徽标与Download而无文本reader。3张截图本人逐张查看。native Download346一次完整322B与原件相同，BOM与7CRLF保留，下载累计103；706 close后两独立inventory无，用户页未动。baseline df1f64一次冻结11完整消息/两记忆/两canonical/5公共文件，不能再freeze/追加；当前保护应升62快照/126记忆/103下载/137canonical（待新增生产reader实际验证，不把推算计为已通过）。417实际served6ed2eb完整11931B文档/main-CoDhJwF4.js2701599B/六资源/两完整locale等于前批Node产物，非仅文件名。

417已owner stop并join原11972/112fda实际0（13准确流），readers全部settled/排空/成对凭据副本清理passed。下一服务418只source已退出417。当前没有open browser activity/takeover；CUA新绑定tsvBrowser/tsvFs/tsvScratch/tsvProject，706的tsvTab已关闭。当前没有产品修改或测试新增，只有本批spec/三indices/证据README。后续先完成下面剩余审计与最终方案，再改产品。

## 已确定根因与边界

两个独立但同一原件交付链的缺口：其一唯一isDecodableText generic已知文本扩展漏tsv，导致共享text source schema/AttachmentPreview/FilePart等将该真实来源当不可读二进制，标准text/tab-separated-values与普通Read文件后缀识别原本都正常。其二Read canonical resolver真实metadata只用于title，后续重新按物理后缀推断MIME；asAttachment把推断值交给唯一Store，正确的首发媒体锁因这个producer错误而拒绝。Store.write严格比较原mime字符串、首发metadata和完整bytes/锁的合同正确，不能放宽或回写元数据。

全仓消费isDecodableText已查：ArtifactCatalog、Session user/tool-result projection、interactive artifact source schema、overlay FilePart/AttachmentPreview/ArtifactActions/export/ZIP通用文本，以及ACP调用。ACP只传effectiveMime而不传filename，当前不改；ZIP已显式tsv MIME，不新增分支。delimited-text-table继续只按显式CSV/TSV媒体投影，不按filename给generic来源猜Table。正常文本分页仍用既有BOM/UTF8解码，不扩展编码。

Read的目录分支、外部目录授权、executionFiles的Task/host权限选择、asAttachment/Office整件limit与当前项目snapshot写入、普通image/pdf结果、source resolver URL/简写/绝对/相对路径均已读。Store.readReference只读sidecar；readVerifiedReference另有完整byte验证；本修复不绕过现executionFiles字节读取/任务权限或另造验证器。二进制结果当前image/pdf先编码data URL，再由工具结果materializer写回同一Store；该来回对已知canonical的完整MIME参数也不合适。materializer现data URL语法只接受紧凑header且校验base类型，不能为了Read而全面改其参数协议或配置新兜底。

候选最终实现是在Read保留canonical reference并沿用其完整mime；只用现baseMediaType选择Office/image/pdf分支，不改第一声明。把现asAttachment/Office的唯一Store快照步骤与image/pdf二进制准备合并：同一已授权executionFiles读取原bytes，同一AttachmentStore.write在当前execution project发布，asAttachment/Office仍返回source/download/profile，普通image/pdf仍返回成功说明及真实canonical附件。这样不必把已有来源转inline再重新推断MIME，当前工具持久化后本来就只允许canonical URL，公共结果形状不变。普通本地文件仍用Filesystem MIME和basename，项目写入归属/原件别名/首发锁及限额不变；不直接复用外项目URL从而改变当前项目snapshot语义。尚须用聚焦正向测试核对该合并的真实输出，再实施。

当前无调度/队列/唤醒/恢复/并发/终态异常；这是明确媒体数据字段丢失/分类，普通对话自然stop且明确报告未完成能力，不引入host Task gate。schema15、原件格式/URL/metadata shape、Provider/prompt/tool参数/依赖/配置/版本都不改。非法或未声明媒体、其它专业renderer的参数准入、目录快照、外部篡改原件恢复和其它工具data URL参数协议不纳此次真实缺陷交付，也不宣称被修复。

## 最终实施方案与影响审查

最终采用上节单点方案，禁止在实施中另加媒体fallback、扩展猜表格、metadata迁移或data URL兼容层。修改两个产品文件：util/text-mime.ts的唯一TEXT_EXTS加入tsv；Read保留已授权路径对应reference，完整mime用于Store.write/返回，现baseMediaType仅分类。合并Office/asAttachment/image/pdf原bytes读取和当前执行project唯一Store写入，普通image/pdf直接返回canonical附件，保持其binary成功输出/源与loaded；Office/显式快照保持现profile、size/abort/column错误与download合同。当前图片materializer最终已产canonical，此处移除冗余inline往返，不增加第二实现。目录和文本分页、外部路径授权/Task executionFiles、Store首receipt与公共metadata格式不改。

根因旧路径未根治原因是标准TSV能力只覆盖显式媒体，generic已知文本列表独立漏项；既有Read source修复只保留filename而丢失mime，首发身份锁随后正确拒绝。全部isDecodableText消费、Read resolver/forms、Store首writer/返回别名、materializer、Session用户/工具投影和text schema已横审。风险是共享generic TSV现可投影文本，故用真实Store字节/模型输入及schema正向断言覆盖；图片分类参数不再丢失，故用真实PNG参数/大小写与原bytes覆盖；本地文件和Office分支靠现合同与新local快照正向检查，保持当前project归属。没有调度/持久版本或公共参数变更，无迁移适用项。

实施顺序：先在util/text-mime、read-attachment-source、tool-result-attachment-provider-projection三份纯非UI测试添加原件身份/完整bytes/真实输出与schema正向例，运行真实现checker记录基线明确失败，再修复重跑这三份及attachment-media-identity现首receipt正向例。Read案例覆盖canonical URL/两简写/绝对/相对路径、generic TSV/CSV与声明参数、图片参数/大小写、普通本地快照。不同媒体用独立project或不同bytes，避免测试本身制造合法首receipt冲突。测试不操作DOM/组件/浏览器，也不用不存在/不调用核心断言。两个当前架构文档补充唯一媒体来源与generic TSV Source语义。

最后运行backend/util/overlay类型和Node正式前端build、现docs/架构检查。418新project仅相同合成输入/真实upload reference，Sol自然真实业务任务及首发mime快照/text card、页面Source定位/搜索/复制/原件下载与双语本人截图；保留baseline只读，当前原件与新交付独立全bytes核对。三索引仅自身link，所有无关189起始改动与并发新增保留；Git提交前明确文件allowlist与完整pending。实现和测试范围已确定，以下才开始产品/测试修改。

## 实施与真实验收结果

实现仅两个产品文件：共享TEXT_EXTS加入tsv；Read已授权canonical metadata保留完整mime，既有baseMediaType单点分类，Office/asAttachment/image/pdf共用既有executionFiles读取和当前执行project唯一Store writer，图片/PDF直接给canonical附件。删除旧inline重复编码段，没有Store锁放宽/首receipt重写、mime猜测替换、双路径、prompt/gate、配置/依赖/工具参数/版本或schema15变动。两个当前架构契约已补充。现read-office-source与read-file-snapshot真实工具/HTTP/Task正向测试覆盖Office三profile、完整原bytes/limit错误、Task权限、并行两项目隔离及规范下载，均通过；它们不是Office包内容/视觉验收，本批不宣称其native包渲染被新验收。

先加测试后基线：util原1f2440实际1（18pass/2genericTSV失败）；backend原19480/d2dc92实际1，Read14pass/5同媒体丢失失败，projection26pass/1genericTSV正文投影失败，真实worker均收敛、physical/output settlement true。修复后backend原67874/9a1753实际0：Read19/258断言、projection27/106、media identity6/29；额外Office/Task snapshot原43105/7dc8a2实际0：2/32与7/30；util20/20。合计81个正向测试475断言，不新增/运行UI自动化测试。backend类型原79780/7a3209、overlay原74967/d2b0dd、util2e9441全部实际0；Node原70659/d490ec实际0、1m28s。docs/架构/renderer dd60e6实际0。第三方注解/分块警告保留，没有作为失败或迂回添加依赖。

418原45831/pid9984 source417，真实ready55952/ui，credentials usable/catalog projected/实际gpt-6.1-sol streaming分别预检。18b6e5实际0创建独立prj_homL60aenFg2YjniXrfV/79035d03dbb98c326f220ed24606c6d795017ec0，真实公开POST同322B/application/octet-stream/原名，原blob和metadata未替换；项目仅README2542B与隐藏canonical，不给答案。actual served完整11931B文档、main-C3zChXIj.js2701605B、CommandMenuSurface JS97994B/CSS144112B、main CSS610896B、PdfPreview-DEr1rpvA.js587211B/worker1008080B，以及en241657B/zh237154B等于最终Node完整bytes。不是仅比较资源文件名或源码摘要，也不替代视觉。

本人CUA独立页241806710从真实现有项目入口发送相同自然请求，ses_hXvakLPYv3sKXWTIk4X1；通用·对话当前角色本人完成，没有代理/其它会话/团队/调度。自然11消息/1用户/9工具（5Read/2Bash0/1ApplyPatch/1publish）全部completed，最终stop。e45970实际0一次冻结：JSON963B全五记录六字段与独立CSV/Decimal原字段预期精确相同；qty11/8755分；报告3922B各行精确计算与note JSON转义、真实downloadUrl/JSON相对链接完整。真实asAttachment metadata.source精确等于首发reference；download保留原名。真实publish payload为file-preview@1/text/同generic source，服务GET实际持久artifact art_g0VcaHAmc00hZgh1O1Xc完整payload再核对一致。任务只输出两指定文件，Git与README原bytes保持，冻结后不追加/重freeze。

本人逐张查看3基线、7合格最终截图，另2开窗/返回过渡截图明确保留且不计资格；真实卡和规范弹窗全部五行/Unicode/长编号/退款/零量/quoted tab/跨行note/引号可读。Source Find第7行唯一SENTINEL高亮，GoToLine7实际操作；中英文Copy实际读回完整319B解码原文并保留7CRLF。现Decoder移除3B UTF8BOM属于既有展示合同，不能误报原件丢失；native Download314新文件“明细 #27 [原件]+%20 (1).TSV”322B含BOM/7CRLF与原件全bytes一致，累计104。首次同call立即clipboard读取仍是本人23B marker，界面完成后下一实际读取为完整319B；没有据动作返回就宣称完成，也不推断408旧事件已根治。截图没有捕获Copy短暂success文案，不作该宣称。英文产品控件完整本地化，模型原中文标题/内容/文件名保留事实，已恢复zh-CN。一次CDP点击超时后先读实际状态，确认语言已中文再返回；只归桌面操作观察，未据此虚构产品bug。首次close即刻inventory尚未收敛，后两实际inventory均无本人页，未动用户页。

418 owner stop原45831/1480eb实际0，13准确流全部200/EOF/readers settled/排空/成对凭据副本清理，结合417原11972/112fda实际0共26请求，5d27eb实际0独立stream audit。所有本人服务已退役，没有用户进程重启/刷新/关闭。当前保护81988/1764d6实际0：63完整生产MessageStore快照与原空会话、128记忆、104原生下载、139canonical、本批10公共项目文件及两Git原提交保持。旧任务没有重freeze/seed/追加。

边界：Chrome桌面合成UTF8TSV原件交付；generic仍Source-only，当前显式CSV/TSV表格合同不变。不宣称nativeTauri/mobile/其它编码、其它专业renderer参数、目录快照、外部原件篡改恢复或其它工具dataURL参数协议获准入；完整Provider binary wire没有保留。没有调度共享机制异常。安全allowlist58原始成员1977985B/ZIP1545429B及两独立JPG，00e705实际0逐成员全bytes一致；完整私有会话/记忆/DB/auth/catalog/canonical不进spec/artifact/commit。证据对应根因、修复与可观察正确行为，非仅验收记录。下一步只提交范围文件并正常同步上游/push，之后独立核对远端与完整原件，再进入下一批。

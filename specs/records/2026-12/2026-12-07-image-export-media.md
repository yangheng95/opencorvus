# 图片媒体声明与可视对话导出一致性

## Recall

持续按批迭代到用户明确停止，本人独立，不用子agent/新聊天/branch/worktree。现有auth.json及完整models.json成对使用、精确openai/gpt-6.1-sol流式调用不限次数已授权；凭据不进prompt/日志/spec/提交，不重复询问。先代码/历史/真实现象及完整根因影响分析落盘再改；真实开发/ui桌面原生交互、本人原PNG、聚焦正向非UI契约和真实checker、范围提交、fresh fetch普通merge、完整待推集合、正常push。禁止UI自动化、负向核心测试、无效源码摘要门槛、合成消息、第二事实源、模型流程gate或发布。恢复先读本Recall。

前批84be5b7048d5eff87e37e7251efbd57e9e303190已完整推送：commit1bcc8f/0、fresh review49a4c8/0仅本批十文件，原push72089→42be82/0全部钩子正常；81b946/0独立HEAD/upstream/实际ls-remote一致、0/0、index空、171删除和五原脏索引保持。修复自然File Part同内容异名的唯一导出命名投影；46纯文件契约123断言，九本人原PNG、三格式真实原生导出和完整10消息/双130字节原CSV/705字节报告全等。证据ZIP112成员637285字节，完整原对话下载私留不入库。

前批14精确Sol streaming请求尝试，12HTTP200/EOF，两次TypeError/ECONNRESET触发同活动network退避后attempt_count3最终done；10逻辑活动全部done，不能称14次全成功。旧1431+新预检2/业务10共1443完整消息和全表/文件/Git/trace/四原下载只读保护76152→c8de94/0。源55540/P41684、UI52954/P40436、observer均正常退休，凭据原字节保持、隔离副本退休；92表133文件325951字节/两Git四trace仅冻一次，禁止重开/初始化/重冻任何旧源。本批只复制成熟模板与公共输入，不复制私有DB/消息。

当前main/origin/main、基线84be5b70，171用户删除、五原脏spec索引及三个原未跟踪目录保留；只暂存本批索引链接。已授权并行UI交付eece1579的SourceParts ghost/胶囊样式及Phase56记录已审阅且在基线内；本人不冒认其多主题验收。前候选基于e7d8，缺该并行源码差异，因此本批从当前提交重新archive并Node构建，不错误复用旧UI产物。benchmark-debug-template/computer-use技能已读继续适用。

## 已读资料、候选问题与明确排除

已读AttachmentStore.write/readVerifiedReference、AttachmentRoutes实际headers、captureComposerFile/上传、Read原canonical metadata分支、FilePart.mimeOf/kindOf、model-image-input原规范化与派生图片准备、conversation-export/bundle、当前07-panel原MIME优先与导出合同；检索transport/util MIME primitives和既有Dec4 notebook-image-handoff决策。唯一导出messageMarkdown仍以原part.mime.startsWith('image/')决定image，而真实页面FilePart会先拆参数、trim、小写；此为大小写/参数声明下可视投影不一致线索，尚需真实附件证明，不能直接改。

已排除两个初猜：命名下载保持安全图片的原image Content-Type，仅Content-Disposition改变，不会一概把图片改成octet-stream；webfetch本来使用标准MIMEType.essence，已正常归一。当前架构明确原声明选择显示、保留原文件名/MIME/字节，不能仅因扩展名与编码不同就覆写原metadata；本批不引入通用文件嗅探或猜扩展名。标准已实际打开[WHATWG MIME解析](https://mimesniff.spec.whatwg.org/#parsing-a-mime-type)，type/subtype小写是解释层语义，参数和原声明事实不应被改写。该资料只支持声明分类，不是要求本项目新增安全嗅探机制。

## 新真实素材交接任务

从仓库现有256×256蓝色乌鸦透明底PNG复制原字节，已本人实际查看输入图像；不生成、编辑或伪造图片。资产清单要求原filename“品牌封面 #1.asset”和完整声明“Image/PNG; profile=brand-original”，这是供应方保留声明的本地API（Application Programming Interface，应用程序接口）集成任务。异于源PNG扩展的发布文件名避免先读原图产生的另一规范资源覆盖本次首次媒体声明；两个原件身份均按现有原扩展/元数据合同，不写别名或修改原metadata。

新隔离服务通过成对凭据、完整目录、精确目标模型/实际streaming预检；API只建空Work，本人在隐藏IAB原生Send。模型读取真实清单，经已存在POST /attachment接口实际发布完整源字节/原Content-Type，然后read实际canonical URL生成自然File Part与图像模型输入，以标准库核对PNG头/字节/宽高/位深/色彩类型，写读一份真实JSON报告并给出原件链接。最终消息使用实际服务URL；runtime启动时项目README保留无端口初始任务说明原字节，不能为注入URL改写项目输入。业务检查器核对真实HTTP metadata/bytes、完整File Part原mime/filename、实际Bash与报告、原输入/Git、完整server snapshot。

本人通过真实页面查看原图、原件弹窗与适合页面/实际大小/缩放/旋转，原生导出三格式并人工复核截图；独立检查完整原消息JSON、可读Markdown图像类型/真实目的地、ZIP原件与命名映射及全部原字节。若复现，先补齐触发点/数据流/旧路径原因/全部定义调用/公共契约/数据/测试/文档/交付风险，再改唯一现有投影；不改原MIME或生成隐消息、别名/host路由旁路。尚未确定修复，当前产品未改。

## 已发现UI自动化的删除分析（实施前）

检索图片验收路径发现test/image-preview-geometry.test.ts，已完整读取，不能只凭名字判定。它直接对ImagePreview的fit宽/容器尺寸、打开缩放、旋转像素几何和缩放上下界作UI行为自动断言，违反当前用户禁止任何UI自动化的明确约束；不运行。已查其六个production image-preview-scale导出，测试仅消费现有生产函数；无独享fixture、baseline或配置，script/run-unit-tests自动枚举文件，无显式文件注册，当前package/script/architecture检索没有该路径引用。按规则只删除该61行测试，保留生产缩放/旋转实现，不扩展无关清理；以本批真实图片交互/本人原PNG复核对应区域。artifact-document-images.test是纯不可变资源引用/清单路径契约，不是几何或组件渲染测试，不能混同删除。删除后正式源码archive中同一已知UI测试也要排除，不能运行或以其结果代替实屏。

没有调度/队列/唤醒/恢复/并发/终态异常线索；出现则立即按共享机制全入口/全部occurrence/正常终态/重试重启/串并行多项目审计。所有本批修改须正常提交推送后再下一批，旧1443仅只读保护，新源最后正常退休、只冻一次；移动端/读屏/未经实测入口不得预宣称通过。

## 当前进度与进一步证据问题

f44a62/0完成新Recall/公共图像/清单和原状态捕获，原PNG22168字节、256×256、8位、色彩类型6（PNG头独立解析），原蓝色乌鸦已本人看过。77bd38/0证实已知几何测试无用户差异，按上节分析精确删除且未运行；83c953/0正式当前提交archive排除同一已知UI测试，Node原43794→b57c2a/0完成基线。此时未运行新的模型业务任务，尚无真实现象或产品导出修复通过声明。

进一步读processor536确认真实Read工具附件可保存在完成ToolPart.state.attachments，不能假定都是顶级File Part；persistCompletedToolResult及页面实际投影还要追清。须采集真实图像任务的原消息形状、页面可见原件与导出，判断缺口属于声明分类、可读导出未覆盖自然工具附件，还是两者；不能因为标题或缺少顶级File Part把结果误报模型未产生图像。当前只完成规则要求的UI测试删除，导出服务未改。

## 实施前根因与影响分析（真实任务完成后）

business-functional-result.json为exitCode0，真实Work ses_hX1KhnSTPPMelCqOAOdz共12原消息，全部assistant完成。规范附件HTTP metadata完整保持Image/PNG; profile=brand-original、品牌封面 #1.asset、22168字节；GET原字节与256×256/8位/RGBA源PNG全等。实际File Part仅在完成Read的state.attachments，顶级File Part为零；这来自Message.ToolStateCompleted的FilePart.array定义及processor528/persistCompletedToolResult2571真实持久化路径，后者只把interactive artifact及sources另存顶级Part，没有丢失图像。

InlineToolPart114/364/628直接读取完成state.attachments并交给FilePart，故本人已在实际页面看见乌鸦、打开原图Dialog、缩放125%、左右旋转/适合/实际大小，并原生下载原件和基线ZIP。01至09原PNG均已本人实际查看；04只是嵌入图并非弹窗，05才是原图Dialog。基线ZIP194724字节，完整conversation.json与原server snapshot全等，包含原图和1168字节报告，但可读正文没有图片引用。两原件实际因模型最终正文的普通下载链接才入包，不能把它们已入包误当工具附件导出完整，也不能把按行开头过滤漏掉列表链接的初始统计当正文无链接。

直接触发与根因：conversation-export.ts唯一messageMarkdown只处理text和顶级file，两个调用方（可读正文和conversationAttachmentUrls）共同跳过自然ToolPart.state.attachments。原记录虽仍在details/JSON里，可读部分缺图片，工具附件若无另写正文链接便无独立入包来源。第二处是同一file writer以原mime.startsWith('image/')分类，大小写原声明使顶级文件也退为普通链接；当前真实nested附件先被跳过，不能声称基线已单独复现顶级分支，但代码直接证明该分类与FilePart的媒体语义不一致。WHATWG解析及仓库既有图像显示均将type/subtype视为小写语义，参数保留原事实。旧异名修复仅给顶级File Part加download文件名，没有覆盖工具附件/媒体分类；原声明/存储/Provider不是根因。

定义、调用与契约：已全仓检索messageMarkdown、conversationAttachmentUrls、conversationExport、readConversationSnapshot，生产导出入口唯一位于现有export/bundle，shared snapshot还被Session/Task搜索调用。新实现只在原Tool Part位置投影completed.state.attachments，数组顺序不变，复用同一file writer、命名transport helper和同一语法目的地读取；不扫描任意tool metadata/output/raw JSON，也不新增参与者、消息、Part、状态或二套收集器。原File Part字段校验提为同一私有函数，仅对当前completed附件数组补齐type/file/url/mime/filename校验，错误沿用INVALID_CONVERSATION_EXPORT和精确原字段；不要求所有历史工具附加新字段、不触碰其他状态。搜索保留相同parts/original对象，只接受同一真实File Part契约。

数据与公共面：数据库schema、历史字节、原mime/filename/url、模型输入、SDK、HTTP接口、配置、语言文案、鉴权、消息顺序均无需变更或迁移。现有ZIP128资源/256MiB/200文件名字节预算、取消、authority与单一元数据读取/文件分配器继续负责边界；工具附件计入同一预算，是预期完整性行为。旧UI part.attachments兼容分支仅作理解线索，本次不复制也不扩大清理。

实施范围：修改conversation-export.ts、conversation-snapshot.ts和07-panel当前合同；纯文件/数据正向测试覆盖带参数混合大小写声明的顶级与完成工具图片、工具中多文件顺序/命名、原记录完整全等、实际ZIP成员/解码目的地/全部原字节，以及非法completed附件的精确typed字段错误。继续保留61行已知UI几何测试删除，不写任何UI自动断言。正式Node候选archive以84be5b70加本批两服务源码构建，另起零Provider UI host连接同一尚存活真实源；本人原生导出ZIP/JSON/Markdown并看候选原图截图，独立checker核对全部导出。最后才退休所有本批自有服务、一次冻结新源、只读保护旧1443；范围提交、fresh fetch普通merge、完整待推集合审查及正常push。

风险与未知：本批实际业务只代表完成Read原图，其他生产工具遵循同一FilePart数组合同由纯数据契约覆盖，不冒称逐工具实测。新增图片引用可能使离线阅读器尝试展示原.asset图片，其编码与完整PNG MIME/字节由真实检查确认；不同Markdown阅读器兼容性未全测。源模型关于派生227×219输入的说明不替代独立原件检查，原件仍256×256。当前没有队列/调度/恢复异常证据，若后续发现立即横审共享机制。

## 实施与验收事实

唯一fileMarkdown保留现有命名helper及原标签，媒体分类只解释type/subtype；messageMarkdown在原Tool位置消费completed.state.attachments，同一个结果同时用于可读正文和附件收集。shared snapshot复用同一私有File Part字段校验，新增附件错误准确指向原嵌套字段，全部原对象仍保留。未改存储、模型、接口或页面组件。按已完成删除分析移除61行UI几何测试，未运行/新增UI自动化。

- 4b7be2/0：四个聚焦纯数据/文件契约63通过、173断言，覆盖完成工具图片与CSV顺序、参数/大小写声明、真实ZipReader原字节/相对目的地/清单/JSON，以及精确typed字段错误；无全量bun test。
- 原类型进程50404→277635/0；正式候选源准备40462→27f7d8/0，archive84be5b70仅覆盖本批两服务并删除同一禁止UI测试。原Node65837→f9fa18/0，bfc5ba/0完整HTTP资源字节核对通过。初次临时准备因PowerShell内嵌引号导致Python语法错误，保留失败receipt；改用落盘脚本、py_compile并重新执行v2原检查通过，不能计为产品失败或忽略未构建候选。
- docs-pre-delivery与architecture-pre-delivery均13a791/0；最终文档与证据落盘后再检查。
- 真实源13264/64019、独立零Provider候选UI26888/60618。本人在隐藏IAB142原生Send一次；候选143通过Network正常选择同一源、原生打开同一已完成Work，实际原图弹窗仍显示原名/256×256/100%。候选10至12三张原PNG已本人查看，原九张共12张，深色桌面英文界面、中文原任务事实。
- 候选原生ZIP/JSON/Markdown各一个真实Downloads文件，连同基线ZIP和原图下载共五件。32873f/0独立checker读取实际下载：候选ZIP194817字节、五成员；完整12消息及每个Tool记录与原服务snapshot全等，原metadata/原图22168字节/报告1168字节全等。可读工具图片引用一处，正文下载链接仍保留，三个离线目的地都能读回对应原字节；独立Markdown三个原服务命名目的地实际HTTP200且全文字节相等。基线194724字节保留作前后证据，完整会话下载均私留不入公开证据ZIP。
- observer44499→67b477/0，停止后源health200；原source68369→e679e4/0、候选UI39253→006c60/0，按自有停止标志正常退出，UI Provider请求零。新源精确Sol14物理尝试全部HTTP200/EOF，12逻辑活动全部done、无重试/失败/取消；预检2加业务12共14完整持久消息。源成对凭据已退休，原auth/models逐字节保持。
- 3dd881/0新源只冻一次：92表136文件415563字节、两Git四trace、两Session14消息；空UI只冻一次。旧1443全部只读保护，未重开/初始化/重冻旧源，保护结果在交付前核对。

范围与交付：十二文件（两服务、两纯数据测试、一个已知禁止UI测试删除、07-panel、三索引仅本批追加、调查、artifact README/证据ZIP）。保留原171用户删除、五脏索引的原字节与三个未跟踪目录。临时交付检查仅显式排除本批这个已证明无用户差异的删除，不能把用户删除混入scope；普通提交和fresh fetch/merge/完整待推集合/正常push后独立验证实际远端。

未声称覆盖：移动端、读屏、原生Tauri保存Dialog、全部外部Markdown阅读器，以及其他工具各自真实模型任务。模型报告保留其自身“未执行页面验收”原文，本人的实际浏览器验收证据独立记载，不改写模型消息伪造其能力。

只读保护原11449→4f5242/0，旧1443加新14共1457完整消息、全部表行/原文件/Git/trace及五实际下载字节保持；旧源没有重新初始化。19c43f/0公开证据包完整成员读回与ZIP CRC检查通过，凭据实值扫描零命中；包含12本人原屏幕PNG与一个公开源图PNG，完整会话原下载/DB/消息/流/凭据/模型目录均排除。原退出、检查、下载与冻结凭据留在证据包，本批正常Git交付事实由实际提交/远端检查记录支持，不在spec预写未发生的提交ID。

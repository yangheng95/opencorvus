# 同内容异名上传附件的离线交付

## Recall

持续迭代至用户明确停止，本人独立，不用子agent、新聊天、branch或worktree。已有auth.json和完整models.json成对使用、精确openai/gpt-6.1-sol流式请求不限次数已授权，不重复询问。先代码/历史/真实现象及完整根因影响分析落盘再改；真实开发/ui桌面交互、本人原截图、聚焦正向非UI测试、清晰提交、fresh fetch普通merge、完整待推集合审查、正常push。禁止UI自动化、负向核心测试、合成消息、第二事实源、凭据入prompt/日志/spec/提交。恢复先读本Recall。

前批e7d8eca3bfe39ef052550fe4b37345b715907e0a已完整推送：原commit26790→b4f397/0、review921c2d/0仅本批八文件、原push21417→1cf84a/0全部正常钩子通过；2f5559/0独立HEAD=upstream=实际ls-remote、0/0、index空。修复唯一Kobalte补丁的分页边界及原键CSS查找；11基线+15候选原PNG、真实16精确Sol流及14逻辑done、两Session16消息、65字节原下载，所有1431原消息及全表文件Gittrace只读保护通过。92表164文件329786字节、两Git四trace及零凭据UI host均只冻一次；源51898/UI52223/observer均正常退休。禁止重开、初始化或重冻，后续只读链。技能benchmark-debug-template/computer-use已读继续适用。

当前main/origin/main基线e7d8eca3，171用户删除、五原脏spec索引、三个未跟踪目录保持，只有本批链接独立暂存。只复用前批公共输入/已完成正式Node产物与成熟隔离模板，不复制旧私有DB/消息。原Node40309→fa4926/0已构建e1d03基础+本批唯一patch，正式candidate-source中的该patch与当前提交完整字节一致，相关产品树提交差异仅此patch；因此新基线复用该确切已提交UI产物并保留原build身份，不伪造新Node退出码。后续新产品改动须重建候选。

## 调查起点与已读资料

本人已读conversation-export/bundle/snapshot、App唯一export入口、file-download、attachment-upload、ComposerAttachmentPreview、ChatComposer.addAttachment、chat映射、transport attachment-resource原生named download与AttachmentStore.write/readVerifiedReference和上传路由；全仓查其导出/命名调用及当前07-panel合同。已读2026-12-01-conversation-export-handoff与2026-12-07-zip-occurrence-handoff历史，不重复已修复的安全basename、已选兄弟相对链接、named ZIP下载身份。现存conversation-export/bundle测试是纯数据/实际zip.js文件契约，非UI测试；目前未运行或修改。

静态线索：上传store按字节/扩展去重，但write每次返回当前调用filename，canonical metadata保留首次发布身份；Composer按完整reference自然追加两附件，chat把filename与原canonical URL一并送出。导出messageMarkdown对File Part只把filename当标签，destination仍为原canonical URL；conversationAttachmentUrls对URL做Set，bundle再读取首次canonical metadata。因此同字节同扩展但不同名字的两个自然File Part可能只产生一个ZIP成员，并把第二个下载名折叠为首名。相反，现有Markdown named download链接已用download查询保留caller文件名，transport提供唯一attachmentDownloadUrl primitive，不能再造平行协议。以上尚未真实复现，不能宣称bug已证实或开始修复。AttachmentStore.readVerifiedReference本来已核对真实sha/size，排除“只校验摘要语法”的初猜，不增加无依据安全检查。

## 新真实任务与验收方案

新隔离runtime以当前正式UI，通过成对凭据/完整目录/实际精确模型分别预检。API只建空Work，本人隐藏IAB实际文件chooser上传两份不同原名、同UTF-8/CRLF原字节的CSV，然后真实Send。三行含中文客户、逗号/跨行/emoji、负金额和零额，独立oracle为每文件3行/零1/贷1，总10.00，客户华东12.30、北辰-2.30；两个名字必须保留。让真实Sol读取两个附件、以Python标准库/Decimal实际核算并写/读回一份JSON报告，检查真实输入File Parts、报告、工具结果与原文件不变。

本人从标题菜单原生导出ZIP/JSON/Markdown，截图复核真实两附件展示和下载反馈；独立检查完整生产export快照、全部自然消息/工具详情、ZIP清单/成员/每个原文件名及原字节、离线Markdown链接目标。若复现，继续完成公共契约/全部调用/数据/测试/文档/风险和旧路径分析，再决定唯一现有projection修复；优先复用transport命名primitive，保持canonical存储/原JSON/消息事实，不能通过改原metadata、复制持久文件、隐藏消息或host工具路由模拟成功。具体修复尚未确定，产品未改。

本批没有调度/队列/唤醒/恢复/并发/终态异常证据；一旦发现立即共享机制全入口/全部occurrence正常终态/重试重启/串并行多项目审计。UI仅真实交互/原PNG本人复核，静态检查不代视觉；非UI改动须聚焦正向文件契约与真实checker，不能只写验收记录。任务结束前新源正常退役、一次冻结并旧1431只读链保护，所有本任务文件范围提交/普通同步push后再下一批。

## 新基线、根因与实施前影响分析

准备5bcd5b/0从e7d8eca3捕获用户状态；同时发现并行授权UI作者新增messages.css工作差异，已单独保存到user-working-files，只保留、不修改或暂存。本批复用原已提交正式Node产物，不借入该样式。首次source启动cca146/1因漏传脚本必需business参数，在凭据读取/隔离创建前退出；保留原log，修正调用为原72121，现新PID41684、端口55540，模型预检2次通过。a36352/0正式资源全字节资格与空Work创建；observer原55911在线。checker初次py_compile括号c47e6f/1仅临时工具语法错误，修正f854ca/0，未运行产品或弱化验收。

本人独立IAB页140通过实际文件chooser（multiple=true）上传两个130字节UTF-8/CRLF CSV，01/02原PNG确认两个自然附件和native Send。模型实际读取同一canonical原字节两次，以原两个文件名保留身份，Python标准库/Decimal核算、独占写705字节JSON、read回报告；91cad0/0真实checker验证10条完整消息、原user两File Part不同filename/同canonical URL、每个实际HTTP原字节、3/零1/贷1/10.00、客户顺序12.30/-2.30、sameBytes=true、原seed保持、唯一added/text报告比较与完整server export snapshot。真实Bash命令输入本人已审阅，确实read_bytes/DictReader/Decimal/写读回，并非只复述预期。

04/05本人原PNG确认真实标题菜单、最终Idle与Conversation download started；原生ZIP下载132616字节，449039/0读取全部五成员与清单/可读Markdown、比对完整conversation.json与server snapshot完全相等。user仍有“甲方 #1 [原件].csv”和“乙方 #2 (复核).csv”两个原File Part，均指向相同不可变130字节CSV，但ZIP只有甲方CSV和705字节报告两个附件；可读Markdown中两不同标签都指向attachments/甲方…csv。baseline-bundle-facts.json保存真实映射，不用标题或模型自述判根因。原始消息JSON没有丢，内容本来相同，缺陷是第二个真实交付文件名被折叠，不虚称字节损坏。

直接触发与控制流：messageMarkdown把File Part.filename只交给label adapter，destination仍用part.url；conversationAttachmentUrls随后对相同query-free canonical URL做Set，bundle从首次canonical metadata取得甲方原名并把两个可读链接映射到同一成员。信息在投影至Markdown时已经丢失，不能在ZIP writer下游按标签猜名字补救。旧named-download修复只覆盖消息正文已有download查询的动作；Composer/File Part自然filename不经过该转换，因此已有协议/两个自然附件UI/原JSON都正确，旧测试对单File Part只检查标签，对同bytes两名字只用手写named Markdown，没有覆盖本次入口。

完整范围：messageMarkdown私有函数只有conversationAttachmentUrls与conversationExport通过本服务消费，生产唯一App标题菜单→完整snapshot→该投影→server Markdown或bundle，JSON导出刻意保留原snapshot。复用transport唯一attachmentDownloadUrl及其现有filename查询合同，把File Part明确原filename转成命名目标；canonical byte URL和存储metadata保持原值，缺失/空文件名继续表示未命名canonical资源，不能编造别名。目录File Part的逻辑名称仍交已有attachmentDownloadFilename在ZIP成员层表示.directory.json，不在投影提前加一次后缀。已有按exact message destination去重及128项/256MiB、200字节安全分配、大小/真实sha校验、authority/取消/顺序ZIP写入均保留；正文canonical链接与显式命名动作保持现有不同destination语义。不是修改上传去重、模型工具/流程、消息/JSON、SDK/后端API、数据库/schema/迁移、配置或版本，root存储没有第二份事实或别名文件。

预定只改一个非UI纯投影服务、对应conversation-export和bundle现有纯数据/真实ZipReader正向合同及当前07-panel文档，保持UI控件不变。覆盖两自然File Part同bytes异名、canonical metadata首名与caller名区别、JSON完整、两ZIP原字节/清单/离线链接目标、image File Part自身名与正文canonical图的现有不同动作、目录逻辑名与成员扩展、空/未提供filename已有语义，调整本任务触及的旧期望，不留旧错误分配契约。风险为计数/命名投影改变，因此聚焦正向合同及真实checker检查每个明确输出；不新增DOM/源码文案/组件/快照/像素或其他UI自动化。候选必须正式Node构建，通过新零凭据UI host连接仍在线本批原数据，真实native ZIP/Markdown/JSON导出、本人原PNG、独立完整snapshot/成员字节/文件名/可读目标核对，再正常退休、一次冻结、旧1431保护、提交推送。当前产品尚未修改。

## 实施与候选真实交付

沿上述最终方案修改唯一messageMarkdown投影，复用attachmentDownloadUrl；只对有明确非空filename的stored File Part生成命名动作。named-download的既有1024字符合同仍由该primitive负责，未改持久File Part.schema或JSON记录。缺失/空/空白filename保持原canonical目的地；目录成员后缀仅由已有adapter添加。新增同bytes双原名ZIP/离线目标及目录逻辑名正向文件契约，并更新图片自身名与正文canonical图的旧期望。5975ab/1初期测试把marked lexer的原Markdown转义文本当作已显示标签，记录了预期错误；改为核对实际解析目的地和完整原JSON，不更改label产品实现，7edf48/0两文件共46正向测试123断言通过。没有UI测试或mock冒充端到端。

候选源码18063→663ac8/0仍钉住e7d8基线，只复制conversation-export.ts，不借并行工作差异。Node22897→bc4dfd/0、类型14789→352ebb/0，文档050702/0；99217e/0实际HTTP资源全部原字节等于正式Node构建。新零凭据UI host3815/P40436/52954连接原业务55540，未发送模型任务。

本人真实页141查看原10条消息任务和原Idle，再由同一标题菜单原生逐项下载candidate ZIP/JSON/Markdown，四张候选原PNG均查看；加五基线原PNG共九张。ce647c/0真实下载checker核对Downloads四原件与捕获副本全部字节：原ZIP132616，候选ZIP133344，后者六成员（三根文档、甲方130字节、乙方130字节、报告705字节），清单schema1、原canonical sha/url/size/mime及每个caller名/实际成员映射正确。ZIP内和独立JSON都与完整生产snapshot完全相等；ZIP/独立Markdown全部Session/Message原detail JSON完整相等；两个离线链接分别按实际目标读回两份130字节原CSV，独立Markdown保留两个命名下载目的地及原服务base。报告705原字节保持。没有改消息、canonical metadata或添加持久文件别名来模拟通过。完整原生对话ZIP/JSON/Markdown含原消息，只保留本机，不放公开证据包。

页140/141正常关闭；空host3815→98b788/0且零模型请求，observer55911→64bfb5/0，健康81d677/200后原source72121→fb83af/0，auth/models原字节相等、隔离副本正常退休。ed9364/0一次消息冻结预检2+业务10共12；04eb81/0一次全量92表133文件325951字节、两Git四trace；dba58a/0一次空host冻结。不得重开或重冻，后续仅只读。

## Provider请求尝试的真实失败与收敛证据

14次精确Sol streaming请求尝试中，12个HTTP200源reader完整EOF；第4/5索引两次在取得HTTP响应前fetch_failed，实际TypeError/ECONNRESET。不能说14次都成功。0e8b42/0已脱敏读原dev.log：同一act_g0Vd6lMPq0085TR494b3在09:40:50/09:41:03报告socket意外关闭，typed APIError标记retryable，分类network，原退避1088.62/2072.51ms；持久化同一活动attempt_count3最终done。73993b/0逐请求状态与十个全部done逻辑结果、同一两条重试事实相符。不是UI/队列唤醒/终态异常；连接由哪一远端/网络环节关闭未知，不猜为凭据或模型缺失。当前原数据保护checker保留两fetch失败和十二EOF的准确分类，没有把失败过滤为成功，也不要求无效的全物理成功门槛。

## 并行已授权交付与边界

本批期间另一既有授权UI工作提交并推送eece1579e99fb3d8813cbedeea1a876e76644283，caeb1b/0确认上游0/0，a72940/0逐一审阅三文件：SourceParts复制按钮outline→ghost、messages.css紧凑胶囊排版、既有UI重构记录Phase56。原捕获的messages.css现由其合法提交收敛，本任务没有恢复或覆盖它。该改动没有修改导出/附件命名/接口；其记录含独立Node/类型/31非UI契约与多主题、中文真实截图验收，本人未重复其视觉，不冒认这些结果。自己的导出候选资格仍明确基于e7d8隔离产物；正常上游同步以最新当前分支为准。

本批未新增产品文案/界面控件，真实桌面原生发送与导出九张原图；未验收移动端、读屏或Tauri原生保存对话框。纯文件合同的目录/image扩展只作局部契约，不冒充这些入口实际上传。未改SDK、后端API、schema/迁移、模型流程、配置或版本，不创建Release/tag/PR。旧1431加本批12的1443条完整原消息/全表文件Gittrace只读保护及最终范围提交推送待下节记录，未完成前不宣称完整交付。

## 原数据保护与范围收敛

初次原只读链33001→b794f4/1：旧1431全部通过，本批全表/文件/Git/trace也已完成，但沿用旧checker把14次请求尝试数与已改名为12的成功流字段比较而失败（2443f0原日志），不是原件变化。修正比较对象为physicalExactSolAttempts，并继续逐项保留第4/5索引TypeError/ECONNRESET和其余12个HTTP200/EOF，未放宽任何原表/文件/消息比较；新exclusive输出original-protection-v2、原76152→c8de94/0通过，共1443条完整原消息及四原下载保持。没有重冻或重开任何源。临时交付helper括号145189/1在执行前py_compile发现并修正9d8e85/0，原失败日志保留。

最终文档18d0b8/0、架构af58d0/0及8e707f/0 diff检查通过。证据包只包含安全事实、原公共CSV/报告、九原PNG和检查日志/脚本；完整对话下载及私有数据库/消息/SSE/请求体/auth/models均排除，ZIP全部成员原字节/CRC和凭据扫描单独核对。十文件交付为一个生产服务、两个聚焦纯文件测试、07-panel、记录及artifact README/ZIP、三个原索引只暂存本批链接。保留171用户删除、五原脏索引、三个原未跟踪目录及合法并行交付，未混入本任务提交。随后按本批deliver.py依次scope stage/commit、fresh fetch普通upstream merge、完整待推送集审查、正常push及独立HEAD/upstream/实际ls-remote核对；实际提交/推送回执保留本机并由下一批Recall记录，不在本提交中伪造尚未发生的提交身份。

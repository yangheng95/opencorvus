# 同名 PDF 上传、跨页读取与原件交付

## Recall

用户要求本人持续分批迭代，直到明确停止；不用子 agent、委托、新聊天、额外分支或工作树。最新要求仅 Browser Use（浏览器操作），用户已明确选择可见应用内浏览器；不再操作 Windows 窗口或原生文件选择器。现有 auth.json 和完整 models.json 成对、准确 openai/gpt-6.1-sol、全部流式、请求不限已获授权。先调查根因/影响并落 specs，再有证据修改，真实网页交互与原截图本人复核；非界面改动需聚焦正向测试，禁止界面自动测试、文案/DOM/组件/快照/像素断言。范围提交、fresh fetch 普通上游合并、完整待推送范围复核、正常钩子推送、独立实际远端后继续；不升版本或发布。

上一批产品修复 2b625c349 保留同名草稿附件预览位置标签；证据补充 748f1488a6944d0faf0c0e1a093b9bd91a9a2843 已经原 push20978→edd8b6/0 正常推送，真实 ref 为81d61671f..748f1488a。另一路官网提交a75af9d98随后已在实际远端，fresh fetch/普通merge后本地、上游、实际远端同值，0/0/index空、179原状态含171用户删除/五共享索引/三未跟踪目录。原图与真实文件在上一批公开ZIP，真实上传/1次Send/4 Read/1 publisher、9准确200/EOF流、7逻辑done、三原件和两CSV全部通过；7716ee/0、6b59c8/0、2c9b55/0推送后只读保护三旧源，完整消息链2287。旧源全部永久冻结，不重开/恢复/重冻。

本批 scratch 为 C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261208-same-name-pdf-review。继续已有 benchmark-debug-template，采用 PDF 技能：已读其 SKILL.md并告知用户，用现有 bundled Python 的 ReportLab/pypdf、Poppler生成/读回/渲染四页，本人已逐张查看，无裁切、错字或重叠。默认Python缺ReportLab已通过官方load_workspace_dependencies定位现有捆绑解释器，不安装额外依赖。测试输入保存在项目外，不用源码摘要证明功能。

## 已读资料、搜索及问题深度

已读07-panel的同名附件、非文本Dialog、PDF分页/缩放/查找/边界和原下载合同；FilePart的唯一分派、PdfContent/PdfAttachment/AuthedPdf、ComposerAttachmentPreview和AttachmentPreviewHost；PdfPreview当前加载、导航、文本层和查找控件；Read二进制/PDF分支及ProviderTransform.inlineLocalFilePart；12-08-pdf-find-return、12-04-same-name-image-input以及上一批库存上传规格。全仓搜索PDF阅读器调用，入口包括FilePart、FileEditorPane、FilePreviewArtifact、ZipPreview，均复用唯一PdfPreview。后两类明确传原filename，FilePart下载由独立DownloadLink使用真实name，呈现label不能改原件名。

可观察缺口是上一批仅实际覆盖CSV；非文本FilePart新增displayLabel分支尚未实页。历史PDF查找批次由模型生成文档后阅读，没有覆盖两个本地同名PDF逐份上传并进入实际多模态请求。现无已复现产品故障，根因未知，不凭代码命名或模型自述制造问题。直接待验证控制流为浏览器File→正式附件存储/消息FilePart→Read原PDF完整bytes→实际Provider PDF输入→自然交互表/原件链接；呈现为草稿标签→Host→FilePart→唯一PDF阅读器与原下载。旧文本预览修复只区分explicit reference与URL-only，不能代替非文本资格。

本阶段不修改公共接口、配置、持久格式/迁移、提示词、调度或工具策略，不新建双源实现。若出现实证缺陷，实施前补充触发条件、完整控制流根因、旧路径未根治原因、所有定义/调用与同语义实现、公共契约/数据/测试/文档/交付/风险，再改唯一实现。调度/队列/唤醒/恢复/终态异常立即横审全部生产入口和Task/Mission/Session执行轮次、重试重启、串并行多项目，不以单场景通过降级。

## 输入与验收方案

两个项目外输入同名“盘点报告 #9 [复核].pdf”，各两页。期初2515B：第1页0001 Canvas Bag 0、0002 Paper Bookmark 12，第2页0003 Postcard 5；期末2516B：第1页0001 Canvas Bag 7、0002 Paper Bookmark 0，第2页0004 Sticker 3。页标题与页脚明确OPENING/CLOSING、opening/closing及Page x of 2。67d374/0生成并pypdf逐页读回，Poppler四PNG本人查看；其未使用的Symbol/ArialUnicode字体配置提示未影响实际标准Helvetica正文，不将工具日志当页面视觉。独立输入oracle不交给模型。

新独立runtime只放任务README及正常初始化策略，不把PDF复制进项目；沿成熟recovered development /ui，不单起Vite。当前a75仅增加官网/文档，overlay/Read/Provider与上一批正式81d Node构建无源码差异，可复制原446资源并逐资源HTTP全文核对，明确复用原构建/actual0，不虚报新build。启动前重查2287保护，复制原完整auth/models，分别验证Provider可用、准确模型目录投影、声明pdf输入及实际模型/stream。

可见应用内浏览器逐份真实chooser上传，检查两个草稿/预览编号、各自页1/页2内容、页码与Fit page（适合整页）、查找0003跨页命中，关闭恢复焦点；分别原下载一次，至少一份英文控件截图后恢复中文。只一次真实Send，请模型分别Read两PDF并读取全部两页，以SKU字符串比对，输出sku/name/before/after/delta/status六字段表，中文标题、原英文品名；四原序0001/2/3/4，数值0/12/5/0→7/0/0/3，变化7/-12/-5/3，状态变更/变更/移除/新增，总17/10/-7；自然给两查看/两原名下载链接。只当前会话完成，不用额外agent、网络、安装、程序、项目新文件或Git修改。

运行器仅观察实际模型请求中的PDF data URL（数据网址）：解码为bytes与两自有输入全文比较，记录实际JSON位置、匹配身份与长度，不记录原请求、凭据或构造模型消息。真实checker验证两user File Part、原PDF页数/文字/bytes、全部实际Read二进制附件/原件引用、Provider真实PDF输入、唯一自然publisher/owner/全六列四行/总量/四链接、原README/策略/Git保持；实际下载期初两份/期末一份及完整表CSV一份（四行六列）。网页最终canonical预览仍显示真实原名。UI只由实际交互和本人看图判定，无DOM断言。

模型/业务达到idle/stop、全部源reader与逻辑活动结束后，按observer原join0→health200→source原join0正常退休，成对副本删除且原authority全文保持。规范消息/附件/publisher与全数据库/文件目录/Git/trace各只冻一次，此后只读保护接2287。公开原图、两PDF原页、实际下载和脱敏事实；同步索引/当前docs:check，只交付本批范围，正常上游同步推送后下一批。当前产品未改，实际上传/多模态/页面结果仍未知，不宣称本批已通过。

## 实际结果与复核结论

1d9c4d/0复用上一批已实际退出0的Windows Node构建，逐文件全文复制446资源32413507B，没有虚报新构建。新source30907/PID29276/59655、Work ses_hLk94AfTpNKQxJN4pLcz、observer50939/PID14352；9da885/0完整HTTP资源与usable/projected/实际模型流资格，e61f4d/0只建空Work。IAB原页3在kernel重置后按官方API重绑，始终保持visible，再导航新源；没有重开旧后端或输入桌面。两次真实chooser逐份上传原PDF，草稿列表与各自Dialog编号、正文独立对应。

8张原JPEG全部本人查看：01英文期初适合整页，02实际查找0003跳第2页并显示1/1命中和高亮，Escape关闭后焦点回原第一附件；03/04中文期末第1/2页分别为0001/0002和0004，上一/下一页状态及原件下载可用；05唯一真实Send；06自然发布完整六列四行表的展开视图，07自然“查看期初 PDF”保留真实原名、正文为OPENING，08终态完整表/17/10/-7、两查看/两下载及正常输入框。04两页确认后关闭恢复第二附件焦点。PDF原文英文保留真实内容，控件与无障碍名称随中文/英文切换，没有翻译文件身份。

7e060d/0捕获实际idle/stop；5f3aa1/0真实正向checker核对两个user File Part/两个独立canonical源与2515/2516完整bytes、pypdf全部四页原文字与次序、两个binary Read各自实际附件，以及两个asAttachment原件引用、唯一publisher真实owner/API规范表、全六字段四原序/零/前导零/负数与17/10/-7、最终四链接，原README/初始化策略/HEAD/index/status保持。模型实际请求的/input/4/output/1/file_data与/input/7/output/1/file_data解码分别完整等于两输入；只有Read实际完成后才进入模型，不是审计器注入。9准确Sol请求全部200/settled/EOF，7逻辑活动全部done，无重试或失败。

da5535/0只读取四个真实download event返回的精确文件：期初草稿2515B、期末草稿2516B、canonical期初2515B，三份均与原输入及正式附件全文相等，碰撞编号由浏览器正常生成；完整CSV236B，六列四行逐字段正确。模型将净变化说明写成“净变化（期末 − 期初）”，检查器在首次运行前按真实输出允许标签内的运算符，仍要求标签后的首个数值等于独立计算值；不把有意义的公式解释误报为产品错误，没有要求改模型回复以迁就检查器。

observer50939→bc5966/0后health200、source30907→262afc/0正常退出，reader全部结束，原auth/models全文保持且副本成对退休。dc60c9/0一次正式MessageStore/AttachmentStore/真实publisher冻结，03aebb/0一次全源冻结92表124文件324757B/全部目录2Git/6trace/9完整消息，额外将实际PDF wire与浏览器download事件纳入冻结trace；2475bb/0随后全只读保护接2287→2296。旧源永久只读，不恢复或重冻。

本批未复现产品缺陷，因此不修改现有正确实现，不把验收记录称作功能修复；补齐了同名非文本PDF草稿呈现、实际上传与多模态输入的组合证据。没有覆盖加密PDF、其他非文本格式、跨重新加载阅读状态、读屏或对话ZIP，不扩大结论。[本批原图、四页渲染、输入和实际下载](../../artifacts/2026-12-08-same-name-pdf-review.zip)保留原bytes；完整请求、凭据/目录、数据库和原会话只留私有scratch。后续完成当前文档检查、五文件范围提交、普通上游同步和正常推送，再调查其他功能。

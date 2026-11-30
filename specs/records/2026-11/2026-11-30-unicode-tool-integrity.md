# 文本变更工具编码完整性调查

## Recall

用户要求本人持续分批迭代直至明确停止，不使用子agent、额外聊天、分支或工作树。现有成对auth.json及完整models.json、准确openai/gpt-6.1-sol、不限流式请求已授权。先完整根因/影响分析并写spec，再有证据地实现、聚焦正向非UI测试、实际开发/ui桌面交互与截图本人复核、正常范围提交/fresh fetch普通upstream merge/完整待推送集合审查/正常hooks和push原句柄实际0/独立远端与原件回读，随后继续。禁止UI自动化、负向核心断言、无效可变摘要验收、host工具流程gate/合成消息、操作用户现用窗口和泄露凭据。

前批de8f34a40432f053f83da099c368a08e31b5608d已完整交付。BOM UTF-16LE/BE项目和绝对来源页复用util严格解码并只读，跳过Git UTF-8 diff；实际下载复核发现90字节被文本Blob转为106字节，补充方案后已修复只读文件走单一原件流，source scope复用原来源解析，草稿保持旧行为。真实31自然消息/27工具、六Bash为0/1/0/0/0/0、两默认Read编码错误保持可见，四项模型CLI与本人独立12边界/4错误/四原件完整报告通过。23后端测试161断言、22util29断言、类型/SDK-OpenAPI-中英API生成/Node63秒main-CjvkCpqY.js2680860真实服务字节/renderer/354操作26组文档及20架构通过。

15稳定截图本人看完，四过渡图排除；项目和绝对来源LE/BE四次新下载都为原90字节，基线LE原件也保持，旧两份106字节失败下载原样保存。模型项目prj_h4ccv5dXfKlNfABtIU3o/ses_hCUjlSA8zg4YibiUI80K，Git 8bd69263fe5e1c9bd3e7846e372095369db2441c、十文件、103/106/90/90字节四原输入与两份scratch绝对来源原件冻结。新项目同一memory file/chunk两行经自然第二轮更新，首/末私有快照分别保存，当前68保护记忆行/58下载/35完整MessageStore投影，旧66记忆行不变。以后不向这些完成会话追加消息或修改原项目。

355原48553/bcc4df、356原16488/951741、357原92531/e19c16均实际0，37准确Sol流全200/EOF、配对目录清理/全部readers收敛/52615、54277、64123端口退休。434/438/442页关闭第二次清单确认；431旧无绑定条目仍残留，绑定/接管报Debugger unattached，Windows无对应专窗，不声称已关闭，也不为清理去操作用户窗口。当前无活动自有服务或已绑定自有页面。再次实际桌面工作先重读Computer Use接口，使用同一Chrome3创建独立页，不反复要求用户前置窗口。

前批23文件提交834efb，fresh fetch普通merge已最新9cada3，完整pending审查9dc32c仅本批一提交；正常push原74945/d64cfd实际0，所有类型/路由/文档/归属/架构/拓扑/密钥扫描通过。独立原28925/126475实际0：remote/upstream/HEAD均de8f34a、0/0、空暂存、原177状态和三用户脏索引/十月原字节保持；原ZIP91成员2916600字节与scratch及Git逐项精确。完整回执在前批scratch/delivery-result.json。版本0.1.57/schema15，未发布，不重跑旧prepare/freezer或覆盖旧私有证据。

已读前批完整项目File读取/保存/下载与共享util解码，07-panel明确工具Read/Task codebase/Skill supporting-file/frontend-design read_attachment当前UTF-8全字节校验、BinaryTextFileError物理NUL偏移、50KiB显示与UTF-16列合同。已检索四类生产解码调用。前批真实默认Read对有效UTF-16报NUL偏移14/15；本批若考虑模型UTF-16阅读，必须先核对相关文本变更路径的数据完整性，不把只读可显示误当成可安全改写。

本批开始静态发现线索：Tool Edit现有文件先FileTime.assert原字节再Buffer.toString(utf8)；Tool Write文本替换同样非严格解码，附件写入分支保留原字节后也调用FileTime.read发布观察版本。Tool ApplyPatch更新先oldBytes.toString(utf-8)，提交时以自身读到的oldBytes进行stale-source检查，并非强制同Session已Read；独立Patch准备更新也sourceBytes.toString(utf-8)，同步derive入口readFileSync utf-8。FileTime只证明原字节版本相同，不证明它是合法UTF-8。以上是需要实际运行检验的潜在共享完整性问题，尚未据此宣称已发生用户数据损坏。Read的UTF-16扩展方案尚未确定。

已读范围：edit.ts45–119、write.ts40–149、apply_patch.ts65–145/155–213、FileTime前80行及assert结尾检索、text-file前105行；这些文件其余分支/公共定义/文档/测试/独立Patch全部入口仍需完整审计。前批WHATWG Encoding标准（encoding.spec.whatwg.org）BOM与严格TextDecoder资料仍适用，新增技术决定须核对主源。没有委托反馈。当前产品文件未修改。

## 调查与实施前验收方案

先完整审查文本读写与Patch公共定义、全部调用、CLI与Task/Mission/Session执行文件宿主、成功/失败/部分提交/重试与来源版本/格式器/原件附件复制的真实数据流。明确哪些操作属于全文UTF-8重写，哪些声称局部文字替换或原字节复制，不能把不同契约混为一谈；遇到任何队列/唤醒/恢复/并发/终态异常立即按共享机制审计全部生产入口及执行轮次。

在全新专用项目和独立测试目录保存带BOM UTF-16/畸形UTF-8/合法替换字符与UTF-8 BOM/emoji/CRLF样本，冻结原字节与Git基线；不修改任何旧任务文件。通过实际现有工具或Patch生产入口验证局部文字修改是否会引入替换字符/转码，完整保存实际输入、输出、字节和明确错误。若需Read→附件原件→Write复制链，使用真实生产入口和自然会话，不伪造FileTime读版本或合成消息。实验结果再决定先修编码完整性还是扩展Read，以及是否涉及所有文本写入器。

在根因/影响表完成前不改产品。新方案必须明确精确错误类型/代码、严格完整解码单一实现、版本与部分提交收敛、原件/格式器/事件/比较数据影响、公共API-SDK及当前架构更新、正向实际行为测试和兼容风险；不猜编码、不静默转码、不增加流程gate/重复配置/临时fallback。所有改动都以该落盘方案为准。

验收继续使用真实开发/ui和本人桌面操作、截图；有必要时准确GPT-6.1 Sol以现有成对凭据/模型目录完成新项目自然任务。聚焦正向测试进入真实checker，原输入及所有旧项目/35消息投影/68记忆/58下载保持。完成后范围提交、上游同步和正常推送，原句柄实际退出与独立交付核验后进入下一批。

## 根因与影响分析（产品实施前）

实际生产工具观察已完成。原58301/d8980f退出0，独立新Instance/Session/真实文件、直接调用实际ApplyPatchTool.execute，不使用Provider或合成消息，不冒充端到端。向文件追加一行的有效补丁使LE/BE两份14字节原件变成32/31字节，BOM变为两个U+FFFD，并保留原UTF-16零字节；四字节畸形UTF-8变19字节并插入U+FFFD。合法UTF-8 BOM/原生U+FFFD/emoji控制样本正常生成29字节。输入、完整返回和前后原字节在baseline-patch-observation目录及JSON。

第二个真实工具链观察原1303ea退出0：AttachmentStore原件→WriteTool.attachmentUrl复制→EditTool或文本WriteTool，没有伪造FileTime.read。复制的14字节UTF-16由Edit的A→C变18字节、BOM替换；文本Write覆盖为六字节UTF-8，比较before也包含替换字符。完整本地工具观察在baseline-attachment-mutation-observation目录及JSON；这仍是局部实际工具行为证据，不声称模型端到端。

根因：现有文本变更器在读到原字节后使用Buffer.toString/readFile(utf-8)的替换解码，再按UTF-8编码提交。原字节版本检查只能证明来源未变化，不能证明这次文本转换无损。旧修复把严格UTF-8放在Read/Skill文本入口，没有覆盖不依赖Read的ApplyPatch，也没有覆盖原件复制自然产生的观察版本，所以不是某模型偶发或凭据问题。当前GUI只读UTF-16合同正确，不能借扩展Read把这条问题带进更多调用。

完整相关调用审计：Tool Edit现有文件、Tool Write的content分支、Tool ApplyPatch update/move均是文本变更入口；Task与普通会话在executionFiles统一取实际文件宿主，Task native/Capsule由同一plugin filesystem boundary处理，并未另写文本变更器。Core Patch的deriveNewContentsFromChunks、applyHunksToFiles/update和maybeParseApplyPatchVerified/update是原字节进入同一字符串算法的公开入口；全packages/script检索到公开文件helpers的仓内消费者仅apply-patch-move正向测试，外部调用者未知，保留其公开能力而不扩大为死代码清理。字符串deriveNewContentsFromContent本身不读取或猜测原编码。ToolRegistry仍提供全部已授权通用工具，本批不改发现/投影或模型工作流。

明确边界：本批修复“既有文件的文本替换/覆盖”来源字节的严格UTF-8完整性，不扩展Read的UTF-16能力，不改变新建字符串按既有宿主UTF-8编码及实际落盘回读的合同。已读write-attachment第252行测试：孤立JS代理码点写成实际U+FFFD并报告实际字节是现有已交付合同，保持该正向测试，不把本批扩大为输入字符串编码规则变更。附件Write分支仍按原字节复制且可自然记录观察版本；观察版本从不代替文本编码验证。

纯删除不会转码保留文件内容，因此其既有原字节/版本删除能力保持，不新增无关编码阻断。现有删除文本比较对非UTF-8的表示质量不在本批宣称修复范围。提交后的回读/格式器仍报告实际落盘内容；本批不为外部格式器引入新的提交后异常或重写部分完成事件。FileTime锁、stale-source检查、目的地wx、格式化、事件、部分完成comparison和原件复制保持原路径，不改调度/恢复/持久格式/数据库/SDK HTTP契约。

## 实施方案（以下方案完成后才开始产品修改）

1. util/text-decoding增加明确的decodeUtf8Text原字节入口：固定严格UTF-8，保留初始BOM，不按BOM猜测其他编码，失败沿用TextDecodingError/INVALID_TEXT_ENCODING/encoding=utf-8。现有decodeText仍按BOM/声明charset选择，共用一个内部TextDecoder与错误封装实现，既有默认/有界解码完全保持。该公共primitive由多个已证实入口复用，无宿主依赖和重复解码器。
2. Edit读取既有beforeBytes、Write content读取beforeBytes、ApplyPatch update/move读取oldBytes，都先调用该入口再进行文字算法或发布before比较。新文件、附件复制、纯删除及提交后回读不变。失败发生在写入前，FileTime既有finally释放锁，无旁路或重试写入。
3. Core deriveNewContentsFromChunks读取原bytes后严格解码，保留原I/O错误包装和明确编码错误；applyHunksToFiles在其现有全量来源准备阶段对update建立同一来源记录{bytes,content}，在任何文件写入前完成编码验证，提交仍用同一bytes作stale-source检查。删除记录只需bytes。公开verified/update沿用同一derive，不增加另一实现。
4. 精确更新edit/write/apply_patch工具说明中的文本来源UTF-8合同（不限制工具可见性或指导LLM流程），更新07-panel当前架构。没有版本或接口schema演进。

正向验收：util固定UTF-8全文/BOM/emoji/原生U+FFFD/混合行结束、UTF-16及畸形UTF-8明确错误；真实ApplyPatch更新/移动与实际附件复制→Edit/Write链分别在conversation和Task authority验证错误对象与完整原字节；合法UTF-8验证实际完整文本/比较/版本，包含现有孤立代理码点的实际字节回读合同。公开Patch helpers覆盖strict错误与有效文件结果，准备阶段混合有效/无效文件核对完整最终字节。不写未调用/不存在/未发生等核心断言。

已读相关apply-patch-source-revision、apply-patch-move、write-attachment、apply-patch-partial-comparison测试路径的负向断言检索无结果；新测试为纯数据/真实文件工具测试，均非UI。优先聚焦新测试与实际相关既有正向测试，不运行全量bun test。util、core/overlay类型、Node构建及docs检查后，新项目准确Sol自然任务通过真实/ui交互：保留UTF-16原BOM和正文、追加说明、核对原编码及工具实际错误，模型选择的合法完成办法按真实工具/原字节验收；原默认Read错误不伪装消失。界面原文/附件/错误截图本人复核，旧35消息投影/68记忆/58下载和所有旧文件/Git保持。

## 实施与聚焦验证

按方案将所有已确认来源字节入口接到util唯一严格UTF-8实现；公开Patch准备阶段使用同一{bytes,content}来源记录，原字节冲突检查保持。没有新增工具gate、备用实现、数据库或HTTP/SDK变更。工具说明与07-panel同步合同。

基线原71112/1659a3实际1：普通会话和Task原件复制后的编码错误用例及两个公开入口失败，两个有效UTF-8控制通过（2pass4fail）；失败由实际有损修改造成。修复后原73192/2ea524实际0：source-revision十八项155断言；公开入口最初两项13断言。补充verified公共入口明确错误后原49392/218ab4实际0：两项16断言、旧公开移动helper一项6断言。原10696/937f11实际0：四项既有Write附件/Task/完整比较/孤立代理码点/并发Edit正向测试14断言。最终核心聚焦25项191断言，util原c7008f实际0为27项39断言。

核心类型原17882/2ee3a5、overlay类型原46851/79949a实际0。Node构建原98020/072084实际0、78秒，main-D3djdemZ.js为2680898字节，实际51056开发服务返回完整同字节。renderer一处assignment/一处global及文档354操作26组、20架构文档通过（d17a31）。没有UI自动化，没有全量bun test。

## 真实模型任务与桌面复核（12月1日完成）

新专用项目prj_hkN2gdX4nVhD2Qftp3DG，session ses_hSIZuzPnX3IpOiQGdzQo，Git ad882093e9321c246825cde6fded5915237ad00c。八个原始种子文件；data四原件49/52/54/54字节，working为独立授权副本。现有成对凭据与完整模型目录预检通过，实际准确openai/gpt-6.1-sol流式请求。用户消息从真实页面发送，未合成消息或委托。

22条自然消息/1轮用户输入/20次真实工具，五个Bash退出为0/0/1/0/0。首次ApplyPatch对UTF-16LE工作副本实际返回TextDecodingError；错误在页面展开完整诊断并截图本人查看。模型保留错误与原编码，使用标准库CLI生成四份原编码输出、完整字节数组/全文JSON报告，再按原字节复制工作副本。中间CLI测试错误来自起始BOM被测试期望误当成正文，模型修正测试，未以改动程序绕开BOM合同。

本人阅读程序77行及全部真实CLI测试后，原885da5实际0重跑六项测试。独立原3a66e2实际0核对四输入完整原字节、四输出80/83/86/86字节、报告八字段的每项完整值、工作副本86字节；独立20边界输入两轮输出/报告相同，六个编码错误及同源错误均为明确退出2/完整stderr/原样输入。包含空文本/纯BOM/无尾换行/混合行尾/内部BOM/合法U+FFFD/emoji/NUL。

实际开发/ui桌面操作查看完成页、展开工具诊断、打开UTF-16LE/BE附件和JSON报告，六张稳定截图本人查看。两种字节序全文和emoji正确，三份真实桌面下载为86/86/8495字节，与项目输出完整相同；五个真实附件HTTP内容也与输出相同。排除两张过渡帧run358-task-submitted-zh与run358-delivery-utf16be-preview-zh，不当作验收。15交付文件完整冻结；格式器缓存不属于交付文件，首次冻结计数18包含三缓存导致检查失败，修正采集范围并验证先前已复制文件精确相同，未改产品或覆盖已接受证据。

原业务文件/Git、35旧正式MessageStore完整投影、旧68记忆/58下载保持；新项目两记忆行与三下载后为70/61，新增完整消息投影后36份。原38940/9a80c8和新83810/bc2338保护读回实际0，正式MessageStore原d4f658实际0。新任务完成后冻结，不继续向该会话追加工作。

run358原28720/5b0f5e实际0正常退休：24准确Sol请求全200/EOF、所有readers收敛、成对凭据目录清理通过；51056端口退休。自有446页面关闭并二次清单确认。旧431无绑定残留清单条目仍存在、无对应原生窗口，未声称关闭，也未操作用户现用窗口。未发布版本、未扩展默认Read UTF-16或纯删除比较显示合同；泛型工具错误的摘要仍需用户展开详情，本批真实诊断可见。

交付须继续完成范围暂存/提交、fresh fetch普通upstream merge、完整待推送集合审查、正常hooks/push原句柄实际退出和独立远端/索引/用户177状态/原ZIP字节核验；最终回执保存于scratch delivery-result.json。完成后进入下一批。

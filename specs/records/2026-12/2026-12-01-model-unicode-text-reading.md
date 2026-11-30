# 模型读取带标记Unicode文本调查

## Recall

用户要求本人持续分批迭代直到明确停止，不使用子agent、额外聊天、分支或工作树；现有成对auth.json与完整models.json、精确openai/gpt-6.1-sol不限流式请求已授权。每批先完成根因/影响分析和spec，再实现有证据修复或功能改进、聚焦正向非UI测试、真实开发/ui桌面交互与截图本人查看、必要真实模型任务，范围提交/fresh fetch普通merge上游/完整pending审查/正常hooks及push原句柄实际退出/独立远端与原件回读，再继续。禁止UI自动化、负向核心断言、无效可变摘要门槛、合成消息、模型流程gate、泄露凭据和操作用户现用窗口。

最新49e412374c25c102c4aef14c92c89dc74b10acf8完整交付：唯一失败呈现函数按真实tool-execution/TextDecodingError提供两语可读标题/说明，原始message/origin/data仍在Details。七候选截图本人查看，中文/英文开合、恢复中文、后续成功CLI和原交付入口通过；类型、3485键、Node70秒main-DZ-r-DJF.js2681037实际服务同字节、renderer/docs354操作26组/20架构通过。14范围文件，原ZIP23成员1388652字节。fresh fetch/merge3c6890已最新，pending b68348仅一提交，正常push原16583/85aeba实际0、密钥0。独立原61408/08a0be实际0：HEAD/upstream/remote一致0/0、空索引、原用户177状态及十月/十一月字节保持，原ZIP与scratch/Git完整相同；scratch delivery-result.json为回执。

run359原16027/3839c0实际0，两个准确Sol预检全200/EOF、readers收敛、成对目录清理和51569退休，自有450页关闭二次确认。旧431无绑定清单残留、无匹配原生窗口，未声称关闭。当前无自有活动服务或已绑定活动页。版本0.1.57/schema15，不发布。

前两批能力基线：de8f34a已使项目/绝对来源页严格按BOM（Byte Order Mark，字节顺序标记）阅读UTF-16LE/BE并只读、下载原件；8a6564b已使Edit/文本Write/ApplyPatch来源和公共Patch统一严格UTF-8，防止替换解码静默损坏；附件原件复制仍保留字节，观察版本不等于编码许可。默认Read、Task codebase Read、Skill supporting-file、frontend-design read_attachment仍有意遵守UTF-8全文校验和物理NUL二进制合同。上次真实Sol Unicode任务的有效UTF-16默认Read报BinaryTextFileError，LE/BE物理偏移14/15，模型改用Python完成任务。这是当前明确功能边界，不把已声明UTF-8合同伪称为偶发缺陷。

保护基线：36份完整正式MessageStore投影、70记忆行、61原下载、全部旧项目/Git、72规范资源和3参考PDF。最近文本变更任务prj_hkN2gdX4nVhD2Qftp3DG/ses_hSIZuzPnX3IpOiQGdzQo的22自然消息、15文件、四输入49/52/54/54、四输出80/83/86/86、Git ad882093e9321c246825cde6fded5915237ad00c均冻结；不得向任何已完成任务追加或改文件。新模型任务必须新建独立项目，保留真实错误/恢复且不委托。

已读：tool/text-file.ts1–120和160–结束，Read主要输入/来源范围/247–274行数据流检索；frontend-design/read-attachment-tool.ts55–结束的完整验证/前缀字节计数，engine/codebase-tools.ts87–147读路径与真实Task宿主，skill.ts200–240 supporting-file分支。全仓搜索createTextFileDecoder/readTextFilePageContent/readTextFilePage：三个生产消费者族（Read/Task codebase、Skill支持文件流、frontend-design附件）。util/text-decoding和文本工具来源严格UTF-8实现已完整读过。尚需补齐text-file页收集器120–160、各调用前置判断/错误传播、全部文档与正向测试/公开契约，完成影响面后才改产品。

测试已读text-file-page1–155、266–346及read-attachment-source1–105；这些路径和read-tool-cited-range的负向断言搜索未有结果，均未运行。其余测试/Task authority/支持文件边界仍待审计。不新增或运行UI自动化。没有委托。

权威资料：[WHATWG Encoding Standard](https://encoding.spec.whatwg.org/)于本批只读查阅；BOM sniff表定义UTF-8/UTF-16LE/BE前缀，TextDecoder stream保留解码状态并于最终flush严格报告未完成序列；共享UTF-16解码器对奇数尾字节、未配对代理码点返回error。标准未替项目规定文本准入、物理字节偏移或模型工具字节预算；这些必须以当前仓库契约和实际checker明确制定，不能引用标准当作实现已正确的证据。

## 调查目标与实施前边界

拟扩展“带明确BOM的UTF-16只读文本”进入模型现有通用读取入口；无BOM仍仅严格UTF-8，不猜编码，不改变三类文本写入器的严格UTF-8完整性合同。应统一全部共享读取器，不能只让普通Read通过而Task/Skill/附件仍误判或错计字节。

已确认控制流：textFileByteGuard在严格UTF-8解码前扫描所有原始零字节，UTF-16正常ASCII高位零自然触发NUL；此行为对旧UTF-8合同正确。createTextFileDecoder固定UTF-8且与util存在另一个TextDecoder错误封装。页收集器按完整解码文本的UTF-16代码单元列和UTF-8输出字节预算分页，流式支持文件保持完整来源校验；这些显示预算与原文件编码不能混淆。

附件reader只保留200000原始来源字节前缀的完整字符，同时用同一个decoder验证余下所有字节。目前shownBytes是UTF-8正文长度加UTF-8 BOM三字节，扩展UTF-16后若不按实际来源编码核对，会出现错误未显示字节数。decoder的BOM可能跨任意输入分块，UTF-16代码单元/代理对可能跨分块或前缀预算；不能整文件重复解码或通过全量内存替换原流式文件路径。

未知和必须先解决：如何复用一个宿主无关的严格解码事实而不新增两套BOM/codec规则；BOM跨块时的有限前缀保留及最终短输入错误；已知UTF-16中文/emoji与真正U+0000的文本准入、控制采样和物理偏移契约；Read产出的来源编码事实是否需要进入现有metadata/正文与共享协议；现有字符串页调用如何保持已解码字符串的身份，附件截断精确源字节数及全部实际生产宿主。没有这些根因/影响/具体方案就不能实施。

下一步先补齐代码/调用/公共schema/正向测试和文档审计，使用独立文件或真实工具入口记录带BOM样本的当前明确输出/错误，与既有真实错误事实对应；完善完整根因、范围、风险和实施方案。随后再编写聚焦正向用例、记录旧实现失败、实现和验收。任何调度/队列/唤醒/恢复/并发/终态异常立即按全部生产入口、Task/Mission/Session occurrence、串并行/项目隔离横向审计，不以单场景通过降级。

## 完整根因与影响分析（以下分析完成前未改产品）

原08a8c1实际0运行实际共享字节/文件流读取器：相同正文的29字节UTF-8 BOM两入口均读到两行，36字节UTF-16LE/BE分别被BinaryTextFileError拒绝，物理NUL偏移3/2；三文件完整原字节保持。原文件、前后字节和两入口完整输出/错误在baseline-reading目录及JSON。此为真实局部生产读取器证据，不冒充模型端到端；前批已冻结的真实模型默认Read错误提供相同功能边界的运行证据。

数据根因是“原始零字节即U+0000”只适用于UTF-8；明确BOM的UTF-16包含合法编码填充零。旧UTF-8校验修复本来有意不支持其他编码，现在在写入来源完整性已独立修复后可以扩展只读能力。不能只跳过NUL检查，否则真正U+0000、畸形UTF-16和预算外错误会混入文本；也不能把整个流改为全量内存或另建UTF-16读取路径。

补齐审计：完整text-file页收集器及全部414行正向测试、Read前置stat/权限/指令/附件身份/MIME与实际字节receipt路径、Skill支持文件与生产/Mission同实现、Task codebase native宿主及magic签名判断、frontend-design附件完整前后缀验证/计数已读。observed-file-revision完整原生Task fixture、普通会话/Task codebase实际读取与写入来源版本/会话隔离/observer比较正向合同已读；其packageRevisionSHA256占位是既有fixture身份，不新增为校验门槛。read-attachment-source及read-tool-cited-range当前关联测试已读，负向断言搜索无结果。剩余不相关来源身份测试不作为新增能力端到端证据。

公共定义：TextFilePage、Read输入/输出/来源范围、ReadToolResultFacts及HTTP/SDK保持当前形状。本批不新增encoding元数据或正文标签，不给已解码字符串虚构来源字节编码。Read本来只读，工具说明明确可阅读带BOM UTF-16；三类文本变更器继续实际检查来源必须严格UTF-8，所以阅读成功绝不授权有损回写。原字节观察、来源snippet/范围/50KiB输出预算/UTF-16代码单元列保持；UTF-16LE/BE解码正文保留起始U+FEFF，与UTF-8 BOM文件页现行语义一致。附件reader仍省略起始BOM。

util全仓消费者包括项目File、ResourceTextPreview、ACP资源、session/text-mime以及固定UTF-8写入器。提取共用TextDecoder构造/错误包装时保持decodeText的BOM→声明charset→默认UTF-8选择、fatal可选值、ignoreBOM与maxBytes未完成字符行为；session/text-mime现有fatal=false有意保留，不借本批改变Provider附件重放合同。固定decodeUtf8Text仍直接指定UTF-8，绝不进入BOM自动选择。不可变artifact/diff UTF-8流、专家团包SKILL规范、元数据JSON、Bash预览、composer .ts判别等其他UTF-8合同明确排除，不全仓泛化解码。

文档影响：07-panel的共享Read/Skill/附件准入段及read.txt、codebase/Skill/附件工具声明需同改。07-panel composer与artifact/diff段明确维持各自合同。frontend-design reader顶部“read仅限worktree”的历史说明已与现行附件URL读取事实不符，触及该工具时更新为当前用途说明，不扩大清理。无数据库/格式/接口schema/迁移/新配置/角色工具投影、队列或恢复变更；外部使用内部helpers的消费者未知，保留现有函数签名与返回结构。

## 实施方案（已完成分析，实施以此为准）

1. util唯一BOM检测函数返回{encoding,byteLength}或无标记，供decodeText、共享文件decoder及附件原字节计数使用；固定UTF-8来源函数不调用该选择器。提取宿主无关的createTextDecoder，内部唯一native TextDecoder构造及TextDecodingError包装，返回规范encoding和decode(bytes,stream)；decodeText/固定UTF-8保持已有对外行为。未知charset构造错误和解码错误都维持明确错误对象，fatal=false保持原合同。
2. createTextFileDecoder保留现有可调用函数形状。最多缓存前三个原始字节以选择已声明BOM或严格UTF-8，跨块BOM在最终短输入时也解析/严格flush；只拼接至多三字节前缀，后续原chunk直接送同一个decoder和准入器。复用util唯一BOM规则及严格decoder，不用双解码、全量缓冲、替换解码或猜测其他编码。
3. 单一二进制扩展名规则保持。UTF-8原字节NUL物理偏移及first4096原字节控制比例完整保持。仅对已确认UTF-16LE/BE，准入器按字节序组装完整代码单元：U+0000报告该代码单元第一个原始字节的零基偏移，合法ASCII/代理对中的零填充正常通过。控制比例在前4096原字节的完整UTF-16代码单元上计算（包括原始BOM；每代码单元计一个样本），现有大于30%阈值保持。跨块未完成单元仅保留一字节；奇数尾字节/未配对代理码点由同一严格decoder最终报TextDecodingError及准确encoding。字符串页仍使用当前UTF-8表示的准入，不声明其原始字节编码。
4. 不改页收集器、物理行/列、50KiB显示预算与所有来源字节的最终验证。附件原前缀预算200000仍按原始来源字节：正文完整字符在UTF-8计实际UTF-8字节、UTF-16计代码单元数乘二，加共享BOM检测返回的原始BOM长度；内部U+FEFF属于正文，不额外剥离。继续验证未显示后缀与最终flush，再报告精确未显示源字节数。原件复制/下载均保持原字节。
5. 更新上述声明与当前架构，不引导LLM固定工具顺序或增加host gate。实现前先新增聚焦正向用例记录旧路径失败；再改产品并重跑。无UI代码改动但仍完成实际页面阅读/来源/错误与附件下载截图复核。

## 正向验收与风险收敛

util覆盖BOM事实/两字节序/UTF-8与既有声明charset、每字节跨块完整emoji和最终错误，固定UTF-8变更来源仍拒绝UTF-16。实际文件/字节页覆盖LE/BE完整正文/BOM/混合行尾/原生U+FFFD、空/BOM-only、流边界奇偶字节与代理对、长行列连续重建、预算外畸形编码/U+0000及准确物理偏移/控制比例/二进制扩展名。实际Skill生产/Mission、普通Read、Task native/codebase和Read附件都验证完整输出/范围/preview/最终原字节；成功UTF-16 Read后的Edit/文本Write仍返回真实严格UTF-8错误且原件相同。附件覆盖UTF-16单元和代理对跨200000预算的精确正文/未显示源字节数、后缀错误、原始下载。沿用当前合法UTF-8正向用例，不保留过期错误期望。

风险：BOM跨块/最终短输入导致丢字节或漏报；UTF-16填充零与真正NUL混淆；部分代理对被显示；附件未显示字节数按UTF-8误算；Read成功使写入保护被绕过；字符串页与原始字节页面的行/列不同。以上均用完整原字节、明确输出/错误/列游标和生产入口实测，不用不存在/未调用等负向核心断言。没有调度异常，不扩展共享调度审计。

聚焦checker通过后启动开发/ui新独立服务，现有成对凭据/完整模型目录与准确Sol分别预检；新独立自然任务先实际Read四种已知原编码输入，再实现和执行可核对完整正文/原编码的标准库程序及真实CLI正向测试，保留真实错误与恢复。原已完成项目不再追加。本人查看原模型读取、来源页全文/emoji/长行定位、附件原件下载和后续真实产物，截图逐张复核；不新增、修改或运行UI自动化。旧36消息投影/70记忆/61下载和全部原件/Git保持。完成范围提交、上游同步与正常push原句柄实际0/独立交付回读后继续。

实施前新测试基线：原74520/b0f2a5实际1，真实test runner逐文件执行新Unicode字节/文件流用例、普通Read/Task native-codebase及实际附件reader；三个文件全部失败，原9个新用例均失败，保留baseline-tests.log。物理/output settlement明确true，没有挂起或调度异常。随后补充两个UTF-16扩展名/控制比例正向合同及Skill/附件后缀场景，再实施。测试错误捕获变量每轮明确重新初始化，避免前次错误掩盖本次返回；没有负向核心断言。

实现后的第一轮聚焦原24666/4047e8实际0：新字节/流八项82断言、普通会话与原生Task/codebase两项26、附件一项22、生产/Mission Skill两项34，共13项164断言通过。util原0ac285实际0为34项55断言，含既有声明charset/fatal=false与固定UTF-8修改来源合同；core类型原97870/31ae68及overlay原5276/d4dd3e实际0。扩展全关联正向读取测试及Node构建仍在进行，不提前宣称完成。首次文档补丁因原read.txt反斜杠引用不精确被原子校验拒绝，读取原行后修正成功，无半写入产品状态。

## 新真实任务具体范围

新独立“多编码交接合并 验收项目”，四份不同团队CSV原件分别UTF-8/UTF-8 BOM/UTF-16LE/UTF-16BE，八记录件数为2、3、-1、4、5、0、1、-2，总12；四团队各两记录、总量5/3/5/-1。备注包含Café/€/emoji、引号/逗号、合法U+FFFD、内部U+FEFF、多行CRLF，以及UTF-16LE物理第二行中第2000列开始的emoji续读（1990个“长”前缀）。四原件全部字节与完整逻辑CSV文本先冻结，新Git基线单独记录，不改旧项目。

自然用户请求先用通用Read完整读取四输入并跟随真实offset/column读完，再实现标准库merge_handoffs.py与真实CLI正向测试。输出UTF-8 BOM/CRLF合并CSV（保留八记录原备注、来源输入字符串）及UTF-8 JSON审计（四源编码/BOM/原字节长度/完整解码CSV文本、记录数、总量和团队完整列表）。重复运行全部输出字节一致，原四输入精确相同。明确错误：畸形编码、非整数件数、重复ID与输出/审计覆盖原输入的同源冲突都退出2/准确stderr；测试在临时目录进入真实子进程并核对完整输出/全文/状态/错误。禁止负向核心断言、摘要替代原字节验证、依赖安装、Git写入、子agent/团队和其他项目/凭据访问。本人独立checker使用冻结原源计算完整期望，且从页面查看实际Read续页/来源和最终产物、实际原件下载；模型自述不作为通过依据。

## 实施、真实验收与已知问题

全关联读取checker原74545/f7ed2e实际0：Unicode8项82断言、text-file50项212、附件13项158、observed-file-revision15项72、cited-range3项6，共89项530断言。util34项55断言、两package类型、renderer1 assignment/1 global、文档354操作26组和20架构通过。Node构建原20123/007350实际0，72秒，main-CiiHEnMx.js2681276字节与实际开发服务响应完整相同。没有UI自动化、全量bun test或以静态检查替代视觉。

新真实项目prj_hykP6OLVIeCIGjpYmk9P、会话ses_h0V3BSt0OHRErUCP3DPK，Git基线0059149c14e5dd80748a83c219f7c3cbe7a42f4e。25条自然消息、一个用户轮次、23个工具；实际六页Read读完四份原编码CSV，UTF-16LE在offset2,column2000继续读到第2003列emoji尾行，再offset3到EOF。四原件94/80/4064/112字节始终完整保持。四次Bash退出0/1/0/0；第一次新程序的Windows stderr实际CRLF与其明确LF错误合同不符，模型修复标准库stderr newline设置后重跑通过，未弱化断言。此为任务程序错误与修复，无队列、恢复或终态异常。

本人完整阅读实际3813字节程序及10897字节正向CLI测试并独立运行三项通过；另以冻结源计算完整期望进入真实CLI：八记录、总量12、团队5/3/5/-1、全部1990字长备注/emoji/内部BOM/合法替换字符/引号/多行保持，正式CSV6443字节、JSON7574字节；独立副本重复两次全字节一致，四编码空表及四编码合法变体、四畸形编码、非整数、重复ID及输出/审计/硬链接同源冲突九个准确退出2/LF错误响应通过，每次完整原件及既有产物字节保持。11份正式项目文件冻结；Ruff和Python缓存不算交付源文件。Git配置属于宿主项目支持，未声称由模型编写。

本人通过真实原生Chrome操作并逐张查看七个稳定截图：任务实际Read、长行续页与UTF-16LE来源、最终自然交付、合并CSV及手动滚动可见emoji尾行/后续多行记录、完整审计入口、UTF-16BE只读来源。两张关页/平滑滚动中间帧不作为成功证据。四次真实桌面下载为LE4064、BE112、CSV6443和JSON7574字节，均与原件或正式产物完整相同；两个规范附件HTTP完整字节也与正式文件相同。没有向旧已完成任务追加消息或重做产物。

发现后续UI问题：CSV长逻辑行已经查找命中“😀尾行”，但Enter后匹配仍在可见区域外；实际坐标滚轮滚动后才能看到高亮及后续记录。三张初始/Enter/无效辅助滚动帧只记录问题，不能当作定位成功。根因尚未分析，不能归咎于模型或宣称已修复；保留原截图和正式25消息/文件，下一批优先审计共享代码编辑器、搜索定位与折行布局，独立spec分析后再改产品。本批只交付共享只读编码能力，不混入未验证UI补丁。

run360原74632/e29750实际0，27次精确openai/gpt-6.1-sol流式请求全200/EOF，凭据/完整模型目录预检可用且投影一致、全部readers收敛、成对副本清理、50771端口退休。自有454页关闭后第二次清单确认；历史无绑定431残留仍未声称关闭，未操作用户现用窗口。

正式MessageStore原98e6c2实际0，旧36加新25消息共37份完整生产投影精确一致。全保护原64407/0d7b66实际0：旧70加新4共74记忆行、旧61加新4共65下载、全部原项目/数据/Git/72规范资源和3参考PDF保持。私有消息、记忆、数据库及凭据不入证据包。交付仍需范围提交、fresh fetch普通merge上游、完整待推送集合审查、正常hooks/push原句柄实际退出及独立远端回读；这些回执以scratch对应JSON为准，不提前写成完成。

首次提交cf94b617a后fresh fetch/merge原7b0666实际0且上游已最新，完整pending只有本批一提交、22文件。正常push原9065/d20624实际1，pre-push进入全package类型检查时发现util/test/text-decoding.test.ts109的TS2769：detectTextBOM返回编码与长度相互关联的字面量联合，而循环测试构造的{encoding联合,byteLength联合}丢失两者关联，typed toEqual不接受。运行测试与两消费package类型此前通过，但没有单独跑util完整类型，漏掉测试自身类型错误；没有远端更新，不能宣称已推送。

修复前分析：这是新增测试期待值的静态类型表达问题，不是运行解码或BOM选择失败。唯一触发点为该toEqual对象；搜索/读取当前util测试及package类型脚本后，改为保存一次实际检测值、分别对encoding和byteLength作明确正向值断言，完整证明同一实际返回的两事实，不用强转、放宽生产返回类型或绕过hook。生产代码、UI、公共接口、持久数据、模型任务及冻结原件均不变。补跑util完整类型和原34项测试后创建小范围修复提交，再fresh fetch/merge、审查本批两提交完整集合并正常推送；原ZIP保持最初验收不可变，新增修复回执单独保存，不重制已验收原包。

断言修复后util完整类型原59b6eb实际0，原34项测试c33838实际0、58断言。新增三项断言来自三编码各自完整BOM两事实；没有改测试数据或生产语义。初始原ZIP55断言记录保持其真实时间点，补充回执另存artifact的util-typecheck-fix.json。此次暴露的漏检由正常hook发现并修复，最终交付以再次正常push全部检查的实际退出为准。

# DOCX预览多行说明的段落流调查

## Recall

用户要求本人持续分批迭代OpenCorvus直到明确停止，不使用Codex子agent/委托、新分支/worktree或UI自动化；现有Provider凭据与完整模型目录成对授权，精确openai/gpt-6.1-sol所有交互流式且请求不限。先根因/影响/落盘方案，再产品修复和聚焦正向后台测试，真实桌面交互与本人截图复核，范围明确commit/fresh fetch普通merge/完整pending审查/正常push实际join0和独立远端/用户/原件核对，再下一批。

起点main/origin/main 5bfc96cc00213ab4711dd187ed0ab3fe852db34e。上批12文件提交PDF真实绘制完成事实控制整页可见性与中英文加载状态；真实原生Chrome241807020翻页/整页/放大/连续旋转/英文提示并恢复中文，原screenshots保留。normal push36863→69991f/0，独立85867→1eb79c/0，HEAD/upstream/remote一致0/0/index空，40ZIP成员2309998B/ZIP1673437B+两直接截图精确源bytes。用户178状态及五索引/全部历史链保持。本批再次保存相同起点与五索引bytes，旧viewer/model会话均停止，不重新追加原件。

真实Word业务原主ses_hNnVNRXxMc5g5hnVhwkj、4会话64完整消息/92表85文件1640057B、61 exact Sol尝试全部HTTP200/source-reader EOF/60逻辑活动done；8634B DOCX与109240B PDF及原生下载一致；三表4/6/7行、两显式分页、全部金额/区域/六异常及12订单4退款身份正确。**视觉未全部通过**：各表后多行说明在实际预览/PDF中行距过密，第三页局部重叠；上批candidate-rotate-complete和candidate-english-complete保留证据。原模型“解析四页”自述已被原物理三页PDF排除，不是本批根因。

已读当前04-extensions的唯一Office作者/原生段落/表格/Paged.js/layout@2合同，唯一office-document.ts作者默认11pt、正文spaceAfter8pt、Normal样式；原始XML为Normal 259/240 auto继承行距，正文没有自定义压缩行距，首行22pt。真实固定OfficeCLI1.0.158 view html已在只读DOCX副本执行（原58605→db0a06/0），导出89694B，正文p为font-size11pt/line-height1.2409、内span line-height1，table为100%fixed原生表格/边框/4ptpadding。当前唯一office-html-render.ts在删除互动脚本后用Paged.js0.4.3分页并保留inline样式，行结构/cantSplit/header等由源读回投影。尚未完成源HTML、分页后布局和PDF字形几何的根因判定，不能先加任意margin/line-height补丁。

## 本批实施前调查边界

观察路径包含原生DOCX作者/OfficeCLI HTML转换/现分页adapter/派生PDF和UI reader；原文件本身与预览必须分开核验。先在新隔离运行目录对不变源副本进入真实validate/render checker，保留原始HTML/导出/PDF及人工视觉结果，核对是否转换或分页造成压缩。需要对调用、配置、已有同语义实现/历史spec、公共renderer身份和收据影响全仓搜索；若改变renderer布局，按当前身份合同同步唯一revision，旧产物保持，重新校验/审阅/交付当前候选。未知项保留未知；任何纯UI验收只通过真实页面截图，不新增/运行DOM/组件/源码文案/Playwright/snapshot测试。纯文档源结构/非UI契约可以聚焦正向检查，不能冒充视觉。

本批尚无产品修改。计划在根因收敛后补齐方案再实施；验收要求三页说明自然可读、所有三表/金额/输入不变、native DOCX与PDF下载一致，真实生产checker和授权Sol任务完成且全部活动终态可审计。无调度/并发/恢复异常事实；如果发现立即按共享机制横向审计。结束按明确scope提交、上游合并和正常推送，继续后续迭代。

## 私有调查工具核对

首次只读export用了裸进程，未显式prepare受管环境；后续发现历史规范要求跳过更新/居民进程，因此立即改用生产Process.runHost + prepareWorkArtifactRuntimeEnvironment，并先通过实际完整不可变package manifest验证，固定33517480B exe和所有受管资源通过，未发生包变更。首baseline私有driver误读Process.Result.exitCode（实际公共字段是code），native输出成功但自有检查报undefined，原fc651a/1与输出保留；修正私有字段后新baseline2独立目录重跑，不重写失败原件，也不改产品错误契约。file协议浏览器安全策略拒绝原HTML，未改HTTP包装或其他入口绕过；改用当前产品文档渲染和已授权/ui预览，静态导出与PDF文件事实继续核对。

## 根因、共享影响与实施方案（产品修改前）

baseline2真实受管导出/唯一renderOfficeHtml重跑383f40/0，Office package完整验证通过、原生export0、三张794×1123 PNG及实际PDF保留；本人查看第三页PNG，重现正文紧缩。原PDF PyMuPDF实际字体为DengXian与符号fallback MicrosoftYaHei，逐笔说明前两基线343.5→354.0仅10.5pt，混合字形高度14.51pt；并非数量/金额/分页数据缺失。

共享控制流根因已定位：OfficeCLI源以`<!DOCTYPE html>`开头，唯一office-html-render在DOCX/PPTX去互动脚本后仅返回`document.documentElement.outerHTML`。DOCTYPE是Document的独立前导节点，不在html元素outerHTML中，随后page.setContent加载了缺失前导的文档，触发quirks渲染。该路径上的段落p原有1.2409行距，而其文字只在line-height1的内span中；WHATWG [blocks ignore line-height quirk](https://quirks.spec.whatwg.org/#the-blocks-ignore-line-height-quirk)明确此模式不建立父block的最低行高strut，正对应实际基线被内span压至约11pt的现象。[HTML DOCTYPE合同](https://html.spec.whatwg.org/multipage/syntax.html#the-doctype)说明缺失前导会选择不符合标准布局的模式。以上是基于实际source/代码/原生成品和规范的根因推断，最终由相同原件重渲染和真实截图确认，不按模型自述判定。

影响审计：renderOfficeHtml生产调用共Office DOCX/XLSX validate、PPTX validate，以及现profile资格checker；只有经过DOMParser再序列化的DOCX/PPTX丢前导，XLSX原HTML整串保留。共同根因必须同时修复两格式，不只为当前段落加margin/强改line-height。旧headings keepNext、连续标题分组、undisplayed display落实、原生表头/行完整和Paged.js补丁分别解决语义/分页，均未保留Document前导，不能根治渲染模式。字体已在分页前ready，不是字体异步加载。无持久schema/Task/Mission/Session调度、并发或模型工具权限变更。

单一方案：在既有安全去script/按格式保留原body后的同一序列化出口输出标准HTML DOCTYPE加现html元素，使现浏览器按标准模式排版；不重建第二个renderer，不绕过原有安全处理/资源封锁。DOCX renderer身份layout@2→layout@3，PPTX同一版本串增加pptx-layout@1，表明共同布局语义变化；XLSX保持当前路径身份。当前04合同同步；全仓layout@2仅当前合同和一个真实Office native lifecycle正向收据断言，断言同步layout@3。receipt schema仍string和现有source/renders/current runtime检查，旧原件/旧收据不改写，重新交付须按现机制重新校验及审阅所有新图。

验证范围：相同8634B源的managed export/产品renderer新目录重跑，原始baseline失败与baseline2不覆盖；人工查看新三页，聚焦现office.document native lifecycle正向后台合同（真实Office源、inspect/validate/实际PDF与receipt，非应用DOM/组件/UI测试）和backend typecheck。PPTX既有真实profilechecker也进入同一出口核对；不能仅因DOCX通过就忽略共享格式。再通过开发/ui以授权Sol完成Word交接与PPTX摘要真实业务，实际逐页/下载/金额/输入/所有流终态核对。当前纯应用UI无改动、禁止新增/运行任何UI自动化。原件保护链、scope commit/上游普通merge/正常push/独立远端复核仍为本批收尾要求。

## 实施后的相同原件验证

唯一序列化补回标准DOCTYPE，DOCX layout@3/PPTX pptx-layout@1同步，没有改写源XML/段落文本/字体/行距或新增旁路。candidate managed rerender ac1874/0，同一8634B原件始终逐字节一致，PDF仍物理三页、完整文本规范空白后逐字对应baseline2。原说明前3行基线343.5/354.0/365.25变为388.5/402.0/415.5，步长稳定13.5pt，符合原正文1.2409×11pt在浏览器像素量化后的行距；本人查看第三页实际PNG，说明和六异常表均完整、行距自然。保留baseline2及candidate图和源，不以数字或截图差异替代视觉。

聚焦既有真实Office document native lifecycle原49884→b82c43/0：1pass、89正向断言、112317.64ms，覆盖原生author/inspect/validate/正式receipt交付、文本/表格/物理页合同及layout@3。该用例不访问应用UI，不是DOM/组件/快照/像素测试；未新增UI测试。Backend typecheck31656→7fcd7a/0。PPTX真实host-runtime-smoke原23433→df762a/0进入同一现生产出口，canonical validation/fresh delivery revalidation通过，原输出保留。初始docs d1cdad/0。

新业务runtime45033/0b982d仍运行，child19032，63562/ui，凭据usable/完整目录projected/精确Sol流式预检2请求。观察器87203/b0c07f。本人从project实际入口创建持续目标（裸directory无session链接会报无法打开，已按当前页面项目按钮进入，不把无效链接当产品失败），主ses_hPQ3I8XlpfuQDjDFWdmH。原生Chrome241807041提交了Word三页+PPTX单页目标，business-native-start.jpg处于提交淡出帧，只作为提交画面，不伪称已经看到执行完成。只读实际消息表明正在读取三CSV和技能，业务尚未完成。

## 正式业务中间检查与收据边界澄清

真实Word首validate prt_g0VcdP3Yl00Yv934aNIj为10149B/三页/layout@3；本人已查看实际三张PNG：六异常表及多段舍入口径、数量/提醒的行距自然，输入留存的八列表/四区域/退款/商品表完整。这份新业务自选6张可编辑表（3张必需业务表加订单/退款/商品3张原始数据表），符合保留全部字段要求，不强套旧原件3张表数量。

真实PPTX首validate prt_g0VcdPS5S00dGqd66cyL为14899B/单页，本人查看其1280×720真实图，三金额、四区域净额和提醒清晰，无越界/重叠。私有复制脚本末尾误假定PPTX receipt同DOCX有renderer字段，报告KeyError（f800ba/1），此前源/PNG精确复制已完成且不修改。实际PPTX receipt合同只有source/runtime/renders等字段，renderOfficeHtml的version结果被PPTX caller丢弃；这不是缺图或校验失败。当前04措辞已澄清：pptx-layout@1是同一renderer结果版本，不伪称现PPTX发布收据含renderer；其原生收据仍以同一完整render引用和fresh delivery重渲染保护。无需扩展持久化收据schema/旧格式兼容层，旧收据保持。

## 最终真实业务与原件审计

主目标自然complete，55次exact Sol流全部HTTP200/source-reader EOF，54持久活动done，0物理失败/重试；实际原runtime45033→8af70f/0，observer87203→36d50c/0，先停observer再停服务。paired auth/models副本已退役，源字节各true。冻结一次：92表75文件1248151B，四会话58完整消息（预检2、主32、数据核对6、独立审阅18），完整原始trace/所有候选保持；93901→f22695/0证明全部DB行/文件/消息/trace、项目Git、Downloads和所有历史原件保护链通过。没有追加旧model会话或重建失败快照。

本人原生Chrome241807045实际展开Word正式卡片，逐页1→2→3并保存三张当前页截图；三页与首validate原图一致，正文行距自然、原始输入表完整。随后展开PPTX单页，business-native-pptx.jpg完整显示三金额/四区域/经营提醒。三份原生下载均从可见菜单实际点击，10149B DOCX、117915B PDF、14899B PPTX与各正式source/preview及project outputs逐字节一致，旧Downloads原件保留，Chrome按(1)重命名Word/PDF。业务checker e919a0/0独立复核三CSV全部字段的12/4/6行原样留存、六张native表的表头/行完整属性、六异常行和四区域/数量/三总额、两原生分页、物理PDF三页745/542/920字符、PPTX一页原生文字、三个下载、54逻辑done与55完整流、实际goal complete。

页面操作组曾显示“6次操作 · 加载技能 · 1次失败”，未据标题推断技能故障。完整58消息核对，唯一真实error是模型在outputs尚未创建时read目录，正确返回FileNotFoundError；随后真实write保存三文件。各审阅Skill加载及inspect/validate成功，不涉及上批权限投影或调度共享根因，不新增绕行/隐藏工具错误。原始错误投影保留。PPTX同一managed renderer新目录直接重跑f7b57f/0，实际结果版本157.0.8103.38; pptx-layout@1，原PNG也已本人查看。

本批修复范围为唯一Office HTML序列化的标准模式及对应当前renderer身份/公开合同/既有正向收据断言；无应用UI源码或UI测试、无持久schema/模型工具权限变更、无版本更新/Release。所有完成结论绑定真实原件与人工截图，不把构建/DOM文案/截图差异/模型自述作为视觉通过依据。接下来同步证据索引/docs检查、明确scope提交、fresh upstream普通merge、正常push原进程0与独立远端/用户状态复核，再进入下一批。

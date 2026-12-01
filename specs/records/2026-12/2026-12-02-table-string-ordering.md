# 独立记录表的长编号与自然文本排序

## Recall

用户要求本人持续迭代直至明确停止，不用子agent、委托、新聊天、额外branch/worktree；现有成对Provider凭据及完整模型目录、准确openai/gpt-6.1-sol不限量流式请求已授权。先读代码/当前架构/历史并完成根因/影响/方案落盘，聚焦正向非UI（User Interface，用户界面）测试，禁止UI源码文案/DOM（Document Object Model，文档对象模型）/组件渲染/快照/Playwright/像素自动化。本人真实开发/ui桌面交互和截图逐张复核，scope commit、新fetch普通merge/完整pending审查、正常hooks push原exec实际0、独立remote0/0/index空/用户原bytes/原GitZIP成员后下一批。无Release/tag/PR。

前批57d4a4d0e3a70c729ae860cc1c82eff783370e2c已交付glob三声明共用现catalog14.0.6、全部2122实际resolved包记录保持；4正向7断言/正常冻结安装/拓扑/types/docs/架构通过。真实423任务19消息17工具全部完成，3实际glob路径/5条30字段/数量10/5695分/持久卡/完整385B原生CSV、6桌面实图；21准确Sol流全200EOFsettled/drain/成对清理，原9042/8759b9实际0。正常push原59100/364b4c实际0，独立原72322/80b028实际0：remote/upstream/HEAD57d、0/0/index空、12scope/44GitZIP成员977228B/ZIP713009B和两JPG原bytes、67生产完整快照+原空会话/136记忆/109下载/148canonical/9新公共文件和原项目Git。用户178状态及三live脏indices和OctNov原bytes保持，added/removed[]。独立发布任务c58a14afc已在上游，本人不接管发布。

新scratch table-string-ordering已保存初始HEAD/status178/index空、五原indices和四目标完整源，四目标git diff为空。已有服务423正常退出，页730已关两inventory无，当前没有CUAactivity/takeover。下一424只source已退出423并用前批独占final-ui，不能重启旧服务或追加已冻结67会话；发新实际任务用于新表。版本0.1.58/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158。

已读TableArtifact全组件、artifact-table纯数据服务与其完整测试、delimited-text-table与完整纯数据测试、全部TableArtifact/格式/日期/显式源比较器调用，artifact-export唯一CSV序列化与table分支，当前07-panel本地化/自然行模型/状态/原序导出合同，11月27日表格精度/28日日期排序/2日表格阅读历史。现artifact-table.test.ts和delimited-text-table.test.ts仅标量/数组/解析/比较纯数据合同，未发现DOM或组件/源码文案断言，允许聚焦运行，不能称UI验收。检索中的Windows shell通配path未展开错误已改为先rg--files实际路径再精确读取，不当产品错误。

## 可观察现象、直接触发和根因（产品修改前）

Node真实TanStack table-core8.21.3行模型探针aa3749实际0，13条长编号原字符串乱序输入，升序返回…0997、…0996、…0995及…1000、…0999等逆序；同一排序状态过滤至5条却恢复精确原id顺序。native-sort-baseline.json保留全实际和BigInt独立期望；尚未真实页面复现，不将此纯数据探针称桌面验收。

直接链：声明string列在唯一TableBody只设置accessorFn/header/cell/sortDescFirst，未指定sortingFn，因此原生auto读取当前filtered row model。已安装RowSorting.ts实际firstRows=flatRows.slice(10)：<=10条为空样本走basic，>10若样本有数字段字符串走alphanumeric。sortingFns.ts compareAlphanumeric把每个数字段parseInt为JavaScript number，超出安全整数后相邻长id合为同值，稳定排序保留错误源序；过滤改变样本又改变比较函数。模型原字符串、持久化payload、显示和原序下载保持，不是模型损坏数据或数据库精度丢失。旧原件CSV/TSV显式Decimal/Collator比较器和日期显式parsed-instant排序均已修各自合同，未覆盖独立table@1的声明string列，故小五行同宽id此前未暴露；只改源CSV比较器无法根治原生入口。

全定义/调用与影响：createArtifactTablePresentation只供唯一TableBody及纯数据测试；TableArtifact生产入口是InteractiveArtifactPart直接table@1、ConversationArtifactInspector和ResourceTextPreview，后两明确传delimitedCellComparator，优先级保留。ResourceTextPreview跨附件/FilePart/ZIP成员/FilePreview均走同一TableBody。当前date特殊排序、numeric/boolean默认值与mixed标量显示维持；string比较将按已声明类型稳定选择，不再由当前filtered数据猜。locale变化重建现presentation/columns并沿现前分页模型回第一页；bounded阅读状态/API authority/Session-artifact identity/50行分页/排序方向和原序导出继续原owner。无第二行模型、缓存或影子状态。

公开依据：[TanStack Sorting Guide](https://tanstack.com/table/v8/docs/guide/sorting.md)明确默认推断且允许每列sortingFn；[ECMA-402 Collator](https://tc39.es/ecma402/#sec-intl-collator-internal-slots)是成熟本地化字符串比较primitive。现项目原件文本已用Intl.Collator(locale,{numeric:true})。本探针同原生Collator比较9007199254740992与…993为-1（与Number两值皆…992对照），不能仅引用文档就声称浏览器长编号通过；实际页面仍需验证。

数据/公共契约/风险：只调整声明string列的视图排序，文本数字段自然顺序并按当前语言比较；纯数字字符串按数字段自然顺序，带符号/小数仍属于字符串排序，不伪称Decimal数值排序，后者由原件显式比较器负责。标量转文本沿现formatCell，null/undefined显示破折号，TanStack原sortUndefined策略保持。相同collation（如前导零数字段）保持源行序，原值不改。number与boolean、date及显式compareCells优先级保持；持久格式/schema/模型工具/提示词/消息/下载字节/上传/HTTP/版本不改，无迁移。未发现Task/Mission/Session执行轮次、调度/队列/恢复/终态异常，横审触发不适用。主要风险是比较器遗漏接线、locale变化、过滤前后同序、升降序反转与源优先级，须纯数据正向和原生桌面证据共同验证。

## 最终实施与验收方案

1. 先启动424当前版本开发/ui，分别验证真实凭据usable、完整模型目录projected、实际请求准确Sol streaming；完整GET现独占UI产物。新合成项目13个长id及记录1/2/10自然标签，保持乱序原值，要求真实Sol本人读取后发布真实table@1及交接JSON/中文报告。自由自然工具调用，不造消息或host路由。本人桌面点击id升降序、过滤5条/清除、自然标签排序，截图确认真实错误及影响后才实施；若页面不能复现先调查，不强改。
2. 在唯一createArtifactTablePresentation加入一个当前locale的Intl.Collator numeric:true，暴露compareText，比较现formatCell(value,'string')，不把数字段转Number、不自写numeric解析器。唯一TableBody在源compareCells最高优先级之后、date现分支旁，对column.dataType==='string'接current.compareText，删除这一类的auto选择路径，保留其它类型原契约。无需新配置/依赖/CSS/文案/语言映射。四目标原diff已保存，实际产品只两源；当前07-panel同步string显示排序合同。
3. 现纯数据artifact-table.test.ts新增聚焦正向数组输出：超安全整数/带数字的长编号、row1/2/10自然顺序、小/大及过滤子集同序、升降序、等collation稳定原序、当前语言重音排序及混合标量格式；不写不发生/不存在等负向断言，不写或运行UI自动化。相关原日期/格式/搜索和delimited正向测试保留覆盖源优先级，实际原生行模型探针读新同一纯函数返回明确精确输出。类型与当前Node构建、publicsurface/docs/架构必要检查。
4. 424正常闭合/originalexec0/streamaudit后，425用最终本人独占Node构建和同新项目/真实已持久卡只读重验，完整实际GET匹配产物；如模型任务已正常正确发布且仅视图改变，不追加历史或强制无关模型重跑。真实升降序13条、过滤5/清除、自然标签、英语和中文恢复、筛选时原生完整原序下载/复制，并逐张截图人工复核。新模型任务已作为实际正向端到端路径，视图修复复用真实卡不是合成夹具。
5. 一次冻结新的自然终态/源输入全bytes/实际published与持久payload/输出/原Git，旧67完整快照/136记忆/109下载/148canonical、用户178状态/三脏indices/OctNov保持。安全白名单artifact和三indices自身link同步；当前docs/架构/类型/Node实际exit0、6?截图数量按真实取证，不预填通过。预计产品2/纯数据测试1/架构1/spec1/indices3/artifact5共13文件；按实际scope审查。commit→freshfetch普通upstreammerge→完整pending授权/验证→正常hookspush原exec实际0→独立远端0/0/index/原用户bytes/GitZIP完整原成员→下一批。无Release/tag/PR。

## 修改前真实桌面确认

424原exec56692/pid33732，开发60472/ui三项预检/准确streaming通过，883c47实际完整GET基线index11931B/六assets/双catalog与独占构建全bytes一致。新prj_hJP9KorVczdkNWKfc2Yr/Gitf69fad00063ab48056e3844b07f568392e8feefa，真实原生输入ses_hGvq1fIaKML9RWG7sq9q任务发布13条四字符串卡。本人页734已看到原id降序首行9007199254741003后是…1005/…1004；查询对照筛到3行，label升序明确记录1/记录10/记录2。两张合格基线原图逐张看，另第一张id-ascending-broken没有排序箭头、还是原序，作为过渡帧明确排除，不用动作尝试算生效。后续AX及截图确认实际排序箭头和错误正文，排除模型数据/尚未接受点击。页734正常关后两个inventory无。纯数据基线41c0e5实际0：artifact-table11tests22assertions与delimited9tests18assertions都过，现未覆盖本批string比较问题。以下才实施既定两源修复。

## 实施与恢复检查点

两产品源按既定方案接线：presentation唯一当前语言Intl.Collator numeric:true，经现formatCell比较字符串；TableBody仅明确string列选此比较器，显式compareCells仍最高优先，date分支原样保留，number/boolean不扩展。纯数据测试新增3例10断言，b095be实际0：共23tests50assertions；真实TanStack原生row-model71d641实际0，13长id和过滤5条均精确升序。原27492/53233d类型0，841920 renderer安全公开表面0；Node原5772/c2421d实际0，built1m8s，独占final-ui。

424业务5cd006实际0一次冻结8消息6工具全部completed（Read4/publish1/Apply1），原13行52字段、JSON1369B/报告4197B合法JSON块、真实持久卡art_g0VcaoR1l00OXV9UcGEm全部等于原输入，原Git/6公共文件保持；2记忆/1canonical已冻结私有，勿重freeze/追加。原424exec56692/949838已正常退出0，10准确流aeee3a实际0全部200EOFsettled/成对清理；基线页734已关两inventory无。候选425只读同真实卡，待实际页面验证、nativeCSV/copy、68完整消息/138记忆/110预期下载/149canonical最终保护；数量均按实际checker，不提前标记通过。

## 最终真实复验与范围

候选425原78837/pid40056，59089/ui，单独预检全部通过；2ddf0e完整GET最终独占index/六资源/双catalog与Node产物原bytes匹配，09a4d0另外实际GET目标lazy TableArtifact-BRPL3Nv8.js58624B匹配（共七资源）。主main-CQQaZm79.js2701678B；Node446files32151499B。部分复制来的事实最初用“retained unchanged”描述候选，已在归档前改为准确final owned candidate Node output，不把新产物混同旧构建。

本人候选页738逐张查看六最终截图：id13条升序…0993至…1005、降序反向完整正确，精选5条保持同降序，対照三条label升序记录1/记录2/记录10，清除恢复13条，自然label升序经过英语/恢复中文仍保留。两合格基线/一排除过渡保留。查询3/13且排序时实际Copy完成提示后读841B，通过原生下载菜单实际取得长编号交接记录表.csv841B；5e0515/af5650独立逐项验证13×4字符串全等及原发布乱序、Copy与下载完整字节一致。候选真实卡GET与冻结前完整记录全等，原13行原件/JSON/报告合法JSON块和6公共文件全bytes保持；未重freeze/追加模型历史。

23positive50assertions b095be0，pure native13与filtered5精确序71d6410；原types27492/53233d0，Node5772/c2421d0，renderer8419200。文档be06e2实际0（354ops26组）/当前架构1bf2ea0（20篇索引有效）。UI自动化没有新增、修改或运行；纯数据数组测试仅证明比较函数，真实UI结论来自本人原生交互和图。13条无跨50行翻页宣称，既有分页未修改，原件CSV/TSV比较器与日期合同行为通过纯数据相关测试。

68完整生产MessageStore和原空会话6606810；历史与当前138记忆/110下载/149canonical/新6公共文件及原Git a950580保持。候选页738关后两个inventory无，语言恢复zh-CN。原424 exec56692/9498380（10streams）与425 exec78837/19dfb10（2streams）正常drain/reader全部settled/pairedcleanup；aeee3a/55cbf6独立审计12准确Sol全部200EOF，未启动额外主任务冒充模型复验。

预期scope13：两产品源、一个纯数据测试、当前07-panel、spec、三indices各自link和五artifact。用户初始178状态、三indices live原bytes（加自身link）和OctNov完整原bytes保留；原完整消息/记忆/数据库/凭据/目录不入归档。最后必须scopecommit、新fetch普通merge/完整pending审查、normalhookspush原exec实际0、独立remote/upstream/HEAD0/0/index空及GitZIP每原成员完整bytes/用户状态后才算交付；不提前写“已推送”。

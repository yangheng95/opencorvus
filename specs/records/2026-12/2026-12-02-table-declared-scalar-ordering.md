# 声明数值与布尔列的稳定标量排序

## Recall

用户要求本人持续分批迭代直至明确停止，不用子agent/委托/额外聊天、分支或工作树；现有成对Provider凭据和完整模型目录、准确openai/gpt-6.1-sol不限量流式请求已授权。产品前完整根因与影响落盘；纯数据聚焦正向测试，禁止UI（User Interface，用户界面）源码文案/DOM（Document Object Model，文档对象模型）/组件渲染/快照/Playwright/像素自动化；真实开发/ui本人桌面交互/截图逐张复核。scopecommit、新fetch普通upstreammerge/完整pending审查、normalhookspush原exec实际0、独立remote0/0/index空/用户原bytes/GitZIP原完整成员后下一批。不发布Release/tag/PR。

上批6e1402a8147f8310773018058ea5e2eb2978e055已交付string列当前语言Intl.Collator numeric比较，保留完整长编号及自然标签；23纯数据positive/50assertions、实际native13/filtered5核心行模型、types/独占Node构建446files32151499B/renderer公开表面/实际完整served目标TableArtifact58624B/文档/架构通过。真实424任务8消息6工具全成功、13条52字段/原序/JSON（JavaScript Object Notation，JavaScript对象表示法）1369B/报告4197B/持久卡/Copy及原生841BCSV（Comma-Separated Values，逗号分隔值），两个基线/六最终实图逐张看，一无排序箭头过渡帧排除。424原56692/9498380和425原78837/19dfb10正常退出，12准确Sol流全200EOF（End Of File，流结束）settled/drain/成对清理，两个自有页734/738关后两inventory无，语言zh-CN恢复。

正常push原6691/7fedc40远端接受；独立原81049/6547de实际0：remote/upstream/HEAD6e1402、0/0/index空、13scope/44GitZIP原成员1275759B/ZIP857193B及两JPG原bytes，68完整生产MessageStore快照+原空会话/138记忆/110下载/149canonical/新6公共文件与原Git全保持。用户178状态/三live脏indices各原bytes+本批link及OctNov保持，added/removed[]。当前版本0.1.58/schema15/Bun1.4.3/Node25.7/OfficeCLI1.0.158，无桌面操作活动或接管。425服务正常退出；下一426只source425与前批独占final-ui，不重启旧服务，不重freeze/追加旧68会话。

新scratch table-declared-scalar-ordering初始HEAD/status178/index空已存，四目标源完整before且git diff为空，五原indices备份。已全仓读TableArtifact所有声明类型分支与三个生产入口、artifact-table完整纯格式/搜索/字符串/日期比较及全部相关纯数据测试、delimited明确源Decimal比较器、artifact-export唯一原序序列化、当前07-panel与11月日期/精度及上批完整根因。已读生产InteractiveArtifactTable schema：columns明确number/boolean/string/date，但rows允许JsonScalar联合，混合原值是公开合法数据；格式明确仅实际number/boolean才本地化，字符串false/7不得强转。没有DOM或组件测试涉及，纯标量测试允许聚焦执行，不能当UI验收。

## 观察、触发与数据流根因（产品修改前）

上批只修改已有证据的string分支，number/boolean仍沿自动比较，横向审计现已找到共享影响。真实已安装TanStack核心模型probe efbcbf0：13行number列混有原字符串待核对/7/null时自动alphanumeric，实际数值子序列-0.5、-2.5、-12.5错误；过滤为实际10个number后basic恢复-12.5、-2.5、-0.5。boolean列混false字符串/null/待核对时text，真正true/false维持原乱序；按生产相同getColumnCanGlobalFilter明确开启后过滤实际9个boolean走basic，false组才在true前。完整mixed-scalar-observation.json保留原结果与独立实际标量期望。上批scratch首次bool探针漏生产getColumnCanGlobalFilter导致过滤未生效，已复制到本批并按真实生产合同补齐重跑，不把首次未生效当新产品缺陷。

唯一TableBody现sourcecompare最高优先、string明确Intl、date明确parsedinstant；number/boolean未设sortingFn，auto根据filtered.flatRows.slice(10)推断比较函数。尾部合法字符串会选择text/alphanumeric：toString对真实boolean返回空串，两布尔状态相等；对实际number转字符串后parseInt数字段丢失负号/小数语义，真实退款次序反向。减少样本后又走basic。不是持久数据类型变化或模型转义错误，schema仍允许原scalar混用，格式保留各原类型；只修字符串分支尚未覆盖另两声明类型。不能用严格schema gate拒绝现合法混值、改模型prompt强转或清理原数据来回避。

已查所有入口和公开合同：InteractiveArtifactPart直接table@1受影响；Inspector与ResourceTextPreview明确delimited比较器，含附件/FilePart/ZIP成员/FilePreview宿主，必须保留其源排序最高优先。所有数据/过滤/排序/50行分页/阅读状态还是同一TanStack rowmodel与bounded同源identity，不添加第二份排序集合、消息或缓存。当前模型指导与CSV工具描述要求原始全部行序下载，唯一artifactCSV读取原payload，不改CSV字符串保护或转数值；public数据/路由/Provider请求/消息/schema15/版本/迁移不改。无调度/队列/恢复/执行轮次或终态异常，横审触发不适用。

成熟依据仍是[TanStack公开sortingFn合同](https://tanstack.com/table/v8/docs/guide/sorting.md)：公开允许每列显式比较并提示nullable/非标准数据应指定；实际源码与运行已证明本项目依赖的推断分支。选择同一纯服务的明确定义值组与现日期合同一致：实际有限number按已可表示数值比较，实际boolean按false/true比较；其余合法原scalar作为稳定未解析组保留原序，升序在有效组后，降序整体反转组序但组内等值仍源序。字符串7不转number、字符串false不变false，原值仍按现显示/序列化。Date同一解析器保持，未知时刻分组仍原合同；number进入JS前已经丢失精度不能恢复，不声称数字尾零词法可还原。

## 最终方案与验收

1. 426沿正常退出425成对认证+完整目录并分别verify usable/projected/准确Solstreaming，完整实际GET现独占构建。新明确合成13条JSON交接含longid字符串/amount实际number和字符串null/approved实际bool和字符串null/date带offset或null/note；要求真实Sol本人Read并发布五列声明类型正确的真实表及精确JSON/中文报告，保留全部原scalar与原序，无委托/外网/安装/脚本。本人先真实点击数值/布尔升序，两张截图明确实际错误后才能改产品；模型无host强制路由或伪消息。
2. artifact-table现服务加入一个内部可选number键的稳定比较primitive，复用现Date排序的有效/未解析组政策，date只把现Date.getTime键交同primitive，解析器不改。新增compareArtifactTableNumbers只接受实际finite number，compareArtifactTableBooleans只把实际false/true映射有序0/1，非匹配scalar为undefined解析键不改原值。所有比较均返回明确-1/0/1，等值/未解析组由TanStack稳定源序。不是数字字符串解析器或另一排序行模型。
3. 唯一TableBody columns memo内为每个声明类型选择现有四比较器（string现presentation.compareText、date现export、新number/boolean）；显式props.compareCells仍最高优先。删除该组件其余auto推断路径，统一原TanStack sortingFn。number/boolean与现date采用sortUndefined:false，使同未解析组整体稳定；string和显式源比较器沿原native undefined政策，不扩大上批string排序变化。只有四目标（产品两源/纯数据测试/架构），无新依赖/配置/CSS/locale文案/模型prompt。
4. 在现artifact-table纯数据测试新增正向完整数组：有退款/零/正小数和字符串7/待核对/null/undefined的数值组，真实bool/字符串false/数值0/null的布尔组，升降序、等值/未解析稳定源序、完整13与filtered有效子集同序、现date等瞬间/offset/未解析及string长编号/当前语言全部保留。实际core probe选这些真实导出比较器得到明确期望；不写UI源码/DOM/组件等自动化、不以不发生等负向断言为核心。
5. 正常停426原exec0/streamaudit，候选427本人Node独占构建并实际GET index/目标lazy资产/语言目录全原bytes，读取同真实冻结卡做复验不追加/重freeze。真实数值正反序/筛选有效值同序、布尔false/true及原字符串区分、日期offset排序回归、完整下载与原始types/行序、英语/中文恢复；截图逐张本人看。types/renderer公开表面/聚焦tests/docs/架构0。一次冻结新自然终态/实际source+JSON+报告/65个字段/持久payload/原Git，原68完整快照/138记忆/110下载/149canonical及用户178状态/三indices/OctNov保持。
6. 安全白名单5artifact/三indices仅HEAD+自身link入index，预计13清晰scope。scopecommit→freshfetch普通upstreammerge→完整pending授权验证→normalhookspush原exec实际0→独立remote/upstream/HEAD0/0/index空/GitZIP全部原成员/用户原bytes，然后下一批。无Release/tag/PR；未发生的页面/测试/推送不得提前算通过。

## 修改前真实页面确认

426原65200/pid25808，57060/ui，source已正常退出425；三项预检和准确Solstreaming通过，24dcfa完整实际GET现独占构建index/六资源/双catalog原bytes匹配。真实prj_h1iVxfkyUn31JiSluQsT/Git49421a2d4e415b476d06640ce51918f7286b615b，ses_hPR91uEWJjLXAVzaoydd本人输入任务已真实Read2/publish1成功产物art_g0VcauGj6002GkAQVJez。本人页742两张真实截图逐张确认：amount升序箭头下数值为-0.5/-2.5/-12.5，approved升序下实际是/否仍交错；原字符串false及null/待核对完整可见。两图均实际排序已接受，无过渡帧排除；自有页742关后两个inventory无。模型后续输出/自然终态尚待完整独立checker，不把发布成功当整个任务已验收。以下才实施最终两源方案。

## 实施恢复检查点

两产品源已按方案修改：纯服务compareParsedValues只持有稳定解析键排序；number仅实际finite number、boolean仅actualbool映射0/1，date同原解析器getTime进入同一primitive；TableBody每声明类型选唯一比较器，源compareCells仍最高优先，string/源sortUndefined1保持，number/boolean/date为false同组。新增3纯数据positive9断言，7395eb实际0共26tests59assertions；原types41537/f1794c0，renderer8ce4a70；Node原70754/ac9b350 built56.81s，独占final-ui446files32151739B。native真实行模型2f8c5b0：13number/13bool/13date及过滤10number/9bool均精确预期。

426一次freeze19037a0自然终态10消息8工具全completed（Read5/publish1/Apply2），原13行65字段含JSON类型/原序与JSON2348B/报告6303B合法JSON块/真实持久卡art_g0VcauGj6002GkAQVJez全一致，源2文件及共6公共文件/原Git49421a2d4e415b476d06640ce51918f7286b615b空index保持；2记忆/1canonical已冻结，禁止重freeze/追加。原426exec65200/e71f510正常退出，12准确Sol流26c41d0全200EOFsettled/drain/成对清理。

427原exec91973/pid40632当前候选服务，source正常退出426；最终UI实际完整GET index/六资源/双catalog，另lazyTable目标原bytes已验证（共七资源），不得重复运行one-shotcheck-final-served或setup/freeze。尚未最终桌面，scalarBrowser/scalarFs/scalarScratch/scalarProject有绑定但页742已closed，无桌面操作活动或接管。待从scalar-project.json candidateURL新页只读同冻结卡，实际数值正反/筛选/布尔/日期/CSVcopydownload/英语中文恢复及截图本人看，随后验证候选card全记录和原输入/输出/完整MessageStore69快照/140memory/111预期download/150canonical（数量按实际checker），正常stop427原91973实际0/streamaudit；安全artifact/docs/scopecommit/freshfetch普通merge/pending审查/normalpush原join0/独立远端0/0/index和user原bytes后继续。本批尚未提交，禁止以上下文/预算停止留下本任务修改。

## 最终真实复验与交付边界

427候选54334/ui，ba6b39完整实际GET本人最终Node的11931B index/六资源/双catalog，a471e8另GET目标TableArtifact-B8RlRUfq.js58864B（共七资源）全bytes一致，主main-BBwDmfuY.js2701678B。本人页746七最终截图逐张确认：13行数值升序-12.5/-2.5/-0.5/0/正值，原待核对/null/字符串7稳定在解析组后；降序组序反向且内部源序不变，筛选数值记录10/13仍同正确降序；清除后approved真实否4/是5/未解析4，原false字符串仍可辨；date最早id…0994/…0996/…0995/…0993与offset原时刻一致，后为稳定未解析组；英语No/Yes/日期本地化且原文保留，恢复中文仍同布尔排序。无过渡帧排除，两基线+七最终；只验桌面13行，不伪称本批50行翻页或跨平台。页746关后两inventory无，语言恢复zh-CN。

数值过滤10/13且降序时，Copy实际完成提示后读1212B，再经原生菜单实际下载标量业务交接表.csv1212B；a2f65a/88f12e实际0，完整13条65字段的文本序列化及原发布序、下载/Copy完整bytes一致。不能由CSV文本声称JSON类型，独立kind checker对source、JSON、报告JSON块与实际持久payload所有65个原scalar类别逐一验证，候选实际GET完整卡记录与冻结前全等；字符串7/false未转数值/布尔，number0.0与0仅同JSON number语义，不制造词法排版约束。原Git49421a2d4e415b476d06640ce51918f7286b615b和6公共文件全bytes保持，未重freeze/追加已验收消息。

7395eb0正向26tests59assertions、2f8c5b0真实native13number/13bool/13date+10number/9bool过滤、原41537/f1794c类型0、原70754/ac9b35 Node0（56.81s/446files32151739B）、8ce4a7 renderer0；22612e文档0（354ops26组）/12f091当前架构0（20篇有效）。69完整生产MessageStore+原空会话209c350，140记忆/111下载/150canonical/6新公共文件与原Git c6c3d60保持。两原service42665200/e71f510、42791973/6cd1b50正常退出；26c41d/72bfba独立审计14准确Sol全200EOFsettled/drain/成对清理。

最终scope预计13文件：两产品源/纯数据正向测试/07-panel/spec/三indices自身link/五artifact；safe manifest保留每个原成员完整bytes，完整模型消息/记忆/数据库/认证和模型目录不入Git。用户178状态、三live原indices加自身link及OctNov原bytes保持。随后scopecommit、新fetch普通merge/完整pending审查、normalhookspush原exec实际0/独立remote0/0/index/GitZIP全部原成员/用户原bytes后才算交付，不能以本规格写好当作已推送。

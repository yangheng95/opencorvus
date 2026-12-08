# 共享表格的内容列宽与完整阅读

## Recall

用户要求本人持续分批体验UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能和缺陷，先根因/影响分析与spec（规格），再修复、可见GUI（Graphical User Interface，图形用户界面）真实交互、原图本人复核、必要正向测试和准确GPT-6.1 Sol流式真实验收，清晰提交、fresh远端普通合并及正常推送，持续到明确停止。本人独立，不用子agent、委托、额外branch/worktree。只操作可见应用内浏览器，不操作桌面或文件选择器；禁止增改运行任何UI自动化、DOM（Document Object Model，文档对象模型）/组件/文案/快照/像素测试。现有auth与完整models目录成对使用、模型openai/gpt-6.1-sol、请求不限已授权；不泄露内容。

起点b76507b360d2611206708cf384e6965639b109d9已交付定时工具本地化，原push83721→478099/0，独立d07369/0证明HEAD/上游/真实远端一致0/0、index空、179条原用户状态精确保持。原171删除、五共享索引用户正文及三个未跟踪目录保留。本批开始再次核对HEAD和179状态，产品路径干净。原所有源冻结且成对副本退休，链2373；不重开、克隆数据库、改写冻结消息或重冻旧源。

已读当前07-panel的共享Table、原件框架、空白/换行、50行分页、筛选排序/阅读状态/导出契约；TableArtifact全部实现、三个生产调用入口InteractiveArtifactPart/ConversationArtifactInspector/ResourceTextPreview及messages.css唯一布局。历史12-01-tsv-delivery-reading说明pre-wrap/anywhere为恢复真实跨行文本而引入，不能退回nowrap/截断；12-03-attachment-table-reading-intent明确已有此能力。当前四个相关test文件仅为纯数据、序列化或状态合同，未发现组件/DOM测试，不运行它们冒充视觉验收。沿用benchmark-debug-template，用户原图人工验收要求优先于技能示例的视觉分数与无人判断。

## 实施前根因与影响分析

现象有真实原图：上批fixed/02-original-six-column-history-table.jpg，1898×1253桌面显示六列真实历史；约760像素行内表中Fire ID折成四行、revision折成两行，短词scheduled也成为schedu/led。原表格12行六字段与API（Application Programming Interface，应用程序接口）及规范消息逐行一致，不是模型丢字、数据损坏、翻译或调度失败。上批未改表格渲染，此图适用于当前HEAD原布局，不重启已退役源复现。

直接触发是多个长字段/表头同占窄表。真实数据流为不可变发布payload或明确CSV/TSV（Comma/Tab-Separated Values，逗号/制表符分隔值）→唯一TableArtifact/TanStack模型→原字符串formatCell→共享CSS（Cascading Style Sheets，层叠样式表）。表的width:100%限制总宽，td的overflow-wrap:anywhere把每个字符都作为可压缩换行机会，自动布局能将短状态列压至小于完整单词；现有overflow:auto容器因表被压缩而没有得到所需横向内容宽度。max-width:280px只是上限，不会保证列有合理内容宽度。旧修复纠正nowrap/ellipsis造成的原换行和内容截断，未覆盖多列内容与容器宽度之间的收缩；不能删掉pre-wrap来掩盖。

全仓定义/调用与同语义搜索确认：原生交互表、交付Inspector的CSV/TSV、ResourceTextPreview的独立/嵌入表均使用同一组件和样式；展开工作区只解除容器高度上限，未另有列宽策略。Button表头保持现有完整label、sort控件。表格排序、搜索、分页、导出由既有单一模型/原始payload负责，不增加尺寸估算、缓存、列类型猜测、宿主gate或并行配置。

唯一实施方案先修改表的固有宽度为max-content，并保留min-width:100%填满短表；沿用td的280px*ui-scale上限、pre-wrap/anywhere及现有双向滚动容器。这样列先取得内容所需宽度，多列超出时在表内横向滚动，长单元格仍在既有上限内换行。查阅[MDN max-content](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/max-content)与[overflow-wrap](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/overflow-wrap)：前者按最大固有内容宽度布局，后者anywhere影响最小固有尺寸。浏览器实际表格max-width交互仍待真实截图证明；若长值突破上限或撑开页面，先补实测根因再修方案，不能仅凭CSS知识宣称完成。

影响是共享表格布局及07-panel合同，所有三入口受益并需横向查看。协议、数据、解析、格式化、排序/筛选、下载、持久状态、权限、模型prompt、执行/恢复和版本不改；没有数据库格式演进，迁移不适用。当前未发现调度/队列/终态异常；若发现则立即按共享机制全入口/执行轮次/正常终态/重启并发多项目审计。没有本批范围内已证明可删的死实现，不扩展无关清理。

风险是超长文本/表头让表无界扩张、宽度超过框架、短表视觉密度、横向滚动可达性和sticky表头。纯CSS变更不加UI测试；类型/正式Node构建仅辅助，必须截图本人检查列宽、原换行、末列和末行、展开/还原、搜索排序、英文/中文以及同共享原件表。未实测入口明确保留范围，不用某个分支通过外推全部矩阵。

## 真实任务与验收方案

先只读验证上批两冻结源及保护链。使用新的空库/两个独立Git项目，输入仅一份合成静态CSV，12行七字段，长技术ID、原revision、ISO时间字符串、scheduled状态、0/1整数、中文/Unicode、多行/tab备注及超长连续原值；不使用旧源产物作为新答案。自然Work请求准确Sol读取原CSV、发布完整原生表及原件文件卡，不创建Task/Mission/子代理或改原件；由本人可见网页真实Send产生用户消息。模型可自然使用已授权工具，本地发布按正常本次允许，不通过API注入消息或隐式放宽权限。

正式Node构建实际join0后复制所有资源，在生产开发/ui由本人看见截图后才放行准确流式预检；分别验证凭据可用、完整目录模型投影、实际请求模型一致。超时按真实无活动180秒，保持原命令句柄，观察超时不等于终止。独立只读checker用CSV原始字段/整数类型对照实际持久artifact、规范工具输入/结果、GET和项目Git，不断言DOM/文案/像素。原图检查宽表左右、长内容换行、原多行、展开与共享原件Table；筛选/排序/Reset和中英只作真实交互。自然数据与下载内容保持。

候选结束先实际checker和人工截图，正常停observer、健康检查、正常停源、原join0，准确请求流全部结算；一次冻结完整消息、结构/全表行/文件/目录/Git/trace，成对凭据目录副本退休、原件全字节保持。安全原图/事实证据归档、索引及当前架构随实际结果更新，正常提交/合并/完整待推送集/钩子推送/真实远端独立验证后下一批。不更新版本、不创建Release/tag/PR。

## 实际实现、验收与限制

产品改动仅messages.css中表的width:max-content与min-width:100%，保留唯一td宽度上限、pre-wrap/anywhere、原滚动及全部TanStack逻辑；当前架构补充共享内容宽度合同。没有新增或运行UI测试，纯CSS不新增非UI功能测试。

前批全源只读保护原92636→2a425f/0，链2373保持。正式Node构建原92368→fed44c/0，446资源32417366字节；资源复制原34158→d6f962/0逐字节核对后才采用。一次启动误早于复制完成，7f93ea/1在读取构建join收据时因ENOENT终止，尚无runtime收据且未进入凭据复制/服务启动；纠正等待原复制句柄后启动新源9665，不把此操作顺序错误当产品缺陷，也不重启已有源。文档检查62c763/0。

新源57424/ui、Bun进程11620，原图00可见后放行预检；a1480d/0证明凭据usable、完整目录projected、实际gpt-6.1-sol streaming及全部446生产HTTP（Hypertext Transfer Protocol，超文本传输协议）资源。北区真实Work ses_h4VVNxx3YepKqaUS3CYi/prj_hILASDqUkyNxA4dlgEyQ，南区独立空Work由真实创建入口准备，未发送业务消息。

本人在网页发送一次原query。模型自然Read三次（README、CSV正文、原附件），再自然发布一张table@1和一个file-preview@1，均通过正常“本次允许”，保留先询问模式、不建立持久授权或委托。最终自然stop、主会话7条完整消息、5次工具全部completed。表art_g0VdEHLDW00wDb3o4FEK，原件卡art_g0VdEHSPf00rLQwFCHnz。

本人亲自查看13张候选原始截图：02显示行内长ID在既有约280px上限内两行、revision与时间具有自然内容宽度；横向滚动后04/05分别显示末列与首列，短词scheduled完整，原备注第一/第二行和tab空白可读，超长连续值在原上限内多行显示，没有撑开页面。04的文件名虽含complete-columns，但保留的是右滚动位置，不能称七列同时完整可见；04与05合起来覆盖全部列。03在第二个发布权限弹层到达时捕获，只是中间观察，不冒充无遮挡的最终右侧验收。

06/07实际筛选“Café Ω”得到1/12原记录，查看完整两行备注；恢复原始视图后实际点击entryId升/降序，08显示既有文本Collator降序09、08、07…，不是十六进制数值排序，未修改字符串比较契约。随后Reset恢复原序01开头。09切原件卡到共享Table，10展开，11滚到末行末列，实际5至12修订、完整scheduled及0值可读，sticky列头与关闭可用。12同一已完成结果切英文后Table/Source/12 of 12 rows/Reset view等控件及原始中文资料均保持，末行仍正确。两类作品展开/还原、表内左右/上下滚动均实际操作，无DOM断言、viewport覆盖或原生桌面操作。

实际checker f6715f/0独立从2115字节原CSV逐字段生成12×7有类型对象，比较自然Tool发布input、持久GET artifact所有行/列/类型、消息归属、原件附件真实下载全部字节，以及北南项目完整Git基线。本人另点击原件Download菜单完成真实浏览器下载，32e7ba/0将得到的records (1).csv与原2115字节逐字节比较通过；同名文件由浏览器自然改名，不移动、覆盖或删除Downloads内旧文件。checker不是UI测试，也不以截图/模型自述代替数据事实。

原observer32423→1e9805/0正常退出，健康检查后源9665→997087/0正常结束；9次准确Sol物理流均200/EOF、7个逻辑活动done、无重试。成对凭据/目录副本退休，两个原授权文件全字节保持。规范消息bf30d6/0及全源一次冻结ab0b7d/0后，6097c3/0比较92张表、162文件353922字节、全部结构/行/目录/Git/trace/9条完整规范消息保持，链2373→2382。所有冻结源永久只读。

真实视觉覆盖原生表和原件嵌入表的行内/展开、长值/换行、筛选/排序/Reset、两语言与真实原件下载；未独立创建Task去重复ConversationArtifactInspector入口，未扩展移动端、50行分页边界或新调度任务，不能宣称这些矩阵本批全部实测。代码搜索证明第三入口使用同一组件/样式，不把静态事实冒充该入口视觉验收。长备注使所在整行变高是保持完整原内容的现有行为；横向浏览在表内完成，未添加截断或影子尺寸算法。

[安全证据包](../../artifacts/2026-12-09-table-column-reading.zip)共24项、1229754字节，含13张本批原图和1张上批原始基线图，以及合成CSV/请求、checker、构建join、业务/下载/全保护事实；77e89a/0逐成员回读原字节通过。没有凭据、完整模型目录、DB、私有Provider请求或原SSE。索引只增加本批链接，用户原179状态、五索引正文和无关目录在独立最终检查中逐项核对；本批提交只含CSS、架构、本文、证据和三条索引链接。正常提交、fresh普通合并、完整待推送集与正常hook/push的原句柄及真实远端核对保存在隔离scratch，不将持续目标标记完成。

# 记忆标题召回

## Recall

- 用户要求本人持续迭代到明确停止；不用子agent、额外聊天、分支或工作树。现有凭据与完整模型目录、无限精确openai/gpt-6.1-sol流式请求已授权。先根因/影响分析与spec，再修改；真实普通开发/ui、桌面交互、截图本人复核，禁止UI自动化；聚焦正向测试、真实模型任务、范围提交、fresh fetch/普通上游merge、完整待推集合检查、正常push与原句柄/实际远端核对后继续。
- 上批77ed8a0b783cad26c119f7f85fc26d56756bd57e已正常推送，原53927实际加入exit0，远端/上游/HEAD一致0/0、暂存空、177原差异保留。汉字查询与完整原文摘录、实际13→14自动备份/迁移/暖重启、30当前正向合同、同一宽查询首轮真实Sol命中原记录、七张本人已看截图通过；205/206/207均已退役，11流200/EOF。数据格式14、应用0.1.56、OfficeCLI1.0.158及五文件和依赖保持。
- 已读MemorySearch完整实现、唯一ftsInsert/writeChunks/writeFile/updateFile调用关系、八动作memory工具、agent/context-tools与panel知识路由、MemoryPanel摘录显示、MemorySearchResult、project-memory/02-data架构、迁移框架与版本1–14。全仓检索Memory.search/memory_fts/writeChunks/ftsInsert；唯一三个生产搜索入口共用Memory.search，只有ftsInsert写普通语义索引，writeFile在同事务更新标题并重写chunks，直接writeChunks需读取现file标题。未发现调度/恢复/终态异常，本批不改编排或模型流程。
- 现有真实原记录标题“类型状态结算工作簿已核验交付”可见；索引只有content，标题在查询后才附加。当前未证明完整标题真实查询行为，先用原数据库/正式API/实页复现，不新写测试记忆改善输入。4957旧行、23原文件/Git、79公开产物/六表格、九输入/三代码、两完成Task23引用/59B原CSV重新保护。私有记忆快照/数据库备份/配置/成对凭据目录不入spec或提交。

## 调查与验收计划

- 观察现象为看得见的原标题可能不能用于召回。直接触发与数据流已确定：buildFtsQuery只MATCH content派生索引，候选出来以后JOIN memory_file.title；旧汉字边界修复只处理原正文，所以无法根治原索引没有的标题。实际零结果、title词是否出现在正文、当前完整原记录与索引身份仍需真实只读证据。
- 查阅SQLite FTS5官方文档的多列MATCH/highlight/bm25与虚拟表迁移合同，再做当前Bun/SQLite原生探针。若复现，沿唯一memory_fts增加独立title列；title与body共同参与原多词AND，同一字段内原phrase保持，不把title/body拼接出虚假跨边界短语，不建立另一索引/旁路过滤/OR后备。标题是canonical memory_file的派生值，正文仍来自canonical chunk。
- 数据结构变化须追加不可改写版本15，保留备份/事务/锁/当前迁移框架，不修改1–14。迁移只处理已有FTS资格行，保留原rowid/chunk/project与content，title由同项目原file派生；任何缺失/身份不一致须明确错误，不丢行。新writer从现file读取title，同writeFile标题更新/正文重写原事务；直接writeChunks沿相同writer。受保护host文档仍不进入语义搜索。
- file候选仍按文件去重后限额；chunk工具/context保持完整原chunk与原title/身份。file摘录优先实际原生body命中；只有title命中时展示同一原title的完整原生命中与原上下文。两者都用已交付Han转换/原生highlight/原文映射，不截断完整命中、不二次关键词匹配，不用body首段冒充命中摘录。外部结果结构不新增字段；具体SQL、排名与标题专用摘录的真实显示待探针和实页确认。
- 必须验证标题单独/标题+正文/中文短词/英文重音/真实空白、原phrase边界、按键更新与直接writeChunks、项目/kind/source隔离及文件候选。真实14→15/备份/暖重启保留所有原语义数据与索引资格；所有生产入口走同一实现，无新增配置、依赖、工具路由或非流式LLM。
- baseline208先普通服务/实页搜索原标题并截图本人查看，退出原句柄后补全实证及最终方案再实施。candidate209实际升级、同标题UI搜索/展开原文并截图；本人从UI发精确Sol只读真实交接检索任务，依据原记录get/业务数字/原件URL核对；暖启动210保持索引与备份，再完整退役/提交推送。未运行真实模型/视觉前不能宣称验收。

## 范围与已排除项

- 本批不改MemoryPanel源码/界面语言、模型提示流程、排序策略、空语义file原合同、业务文件或产物生成；标题列会自然改变原生相关度，保留现kind/importance/confidence/time排名公式及各过滤。标题在多个chunk重复是同file原metadata的派生，file仍在候选前去重，不建立可独立编辑的第二事实源。
- 当前数据脚本、tool/context/panel调用点、SDK结果结构、架构与文档、迁移注册与checker、正向领域测试均在影响面；实际实现前仍需核实原生列高亮和当前目标DDL的精确一致性。Office默认宽度/横向中文图表、子会话structured、系统剪贴板、未复现卡树语言缓存保持原独立边界，不扩大无关清理。

## 实证根因与实施定稿

- 208原schema14/普通58171/ui，756页北仓实际输入原完整标题。真实列表只显示后续《类型状态结算原件交接说明》，没有原交付本身；截图本人已查看。正式chunk/file查询分别精确只返回后续mem_g0VcIpKOx00WSw7ffvj9，其正文引用原标题；原mem_g0VcIibyx00Z7o5Tp1F4只有一段且正文确实没有完整标题。故现象是**标题找不到原件、却找到引用标题的后记**，不是所有搜索结果为空。原217file/223chunk与14FTS行已只读保护，未改记忆或业务输入。756关闭后清单0。
- 当前Bun SQLite3.53.4原生多列探针通过：完整中文title只在title列高亮；“工作簿 北仓”分别在title/body命中并满足原AND，摘录使用真实body；CAFE intakeledger保留café及双空格；把title结尾“交付”和body开头拼成的“交付原”不能成为同字段短语。依据[SQLite官方FTS5](https://www.sqlite.org/fts5.html)多列MATCH和highlight机制，采用单一memory_fts的第四列title；原content/chunk_id/project_id列序保持，body=0/title=3。
- version15目标DDL沿原14目标追加小型虚拟表替换声明；同一SQL用于迁移重建空结构，再按已捕获的原索引rowid/身份/content和canonical file title填充。迁移在既有自动备份与写事务中运行，源chunk/file项目必须与FTS项目一致且标题可读，否则给明确迁移错误，不通过inner JOIN悄然丢资格行。1–14保持原字节；当前DDL同步第四列，checker核对实际目标一致。派生title同样使用已交付不可改写V1汉字规范，原content直接保留规范值，不重复规范化。
- 唯一writer读取现file.kind/title，一次写同一FTS行content与title；writeFile现事务先更标题再重写所有原chunks，直接writeChunks读取该当前标题。查询一次原生highlight同时取body和title；最终排名裁剪后，body存在完整原生命中时映射body，否则映射实际title命中。这个选择是原生匹配的字段身份，不是查询失败后的第二检索或首段替代。相同原文映射完整性错误合同保持。没有新产品文案、持久元数据、SDK字段、配置或依赖；视觉须确认title-only原题摘录与展开正文均真实可读。

## 最终实现与验收

- 唯一memory_fts加入第四列title，原content列仍为0；ftsInsert在同一行写入当前原file标题的V1派生值。writeFile更新标题/正文和直接writeChunks均经此writer，不增加标题专用缓存、第二索引、同步队列或模型工具旁路。原生多列MATCH仍为原多词AND和字段内phrase，候选前file去重/过滤/业务排序公式保持。file最终入选结果用原生body高亮，title-only时用原生title高亮；两者最终均映射各自原文，返回chunk/文件身份及API结构保持。
- 新增不可改写版本15的SQL结构与语义迁移，1–14保持原字节。目标DDL与当前DDL实际SQLite对象checker一致，target15通过。27项聚焦正向合同/95断言、原2251实际加入exit0：新标题单独/混合/重音/扩展汉字、跨字段词序、按键更新/直接chunk写入、项目/source/kind及文件去重通过；旧Han/归属/过滤/排名与历史13→14合同通过；真实14→15备份/完整原行/原rowid/正文/新title与暖重入通过，缺canonical owner给明确迁移错误。core类型原34509实际加入0；三个新TS文件仅局部格式化。未新增、修改或运行UI自动化；现检索路径未发现需要删除的UI自动化。
- 209普通59816/ui冷启动实际自动备份177274880B版本14后迁移15。新的用户模型任务开始前，217个原memory_file与223个原memory_chunk逐字段保持，14原FTS rowid/chunk/project/content逐字段保持；第四列逐项等于当前canonical title的同一V1规范。实际14备份保留全部原memory与14索引；两库integrity ok。正式chunk/file两单位的完整标题、“工作簿 北仓”和上批正文宽查询均命中最初原记录、原正文逐字一致；标题file摘录精确等于完整原title。
- 本人760页真实设置→记忆与上下文选北仓，提交同一完整标题，实际显示最初原交付及后续交接说明；title-only摘录是原题，展开最初记录显示完整原正文/真实链接/空零与客户端边界，未出现派生空格。首次截图恰在渲染交接帧显示旧列表，已依据新完整AX（Accessibility，辅助功能）状态重新截图并人工查看稳定结果，归档以稳定结果为准，没有把旧帧冒充修复。沿已完成普通UI构建，无前端源码/新构建或独立Vite。
- 本人由同页返回应用、新对话，明确GPT-6.1 Sol并选择北仓后提交只读实际交接需求。ses_hj8X5HFJyX0wtXpuRoxk自然五消息/stop，三个memory工具completed：首个search精确完整标题即返回原交付和后续说明，随后get最初原记录与后续说明。完整get分别精确等于原保护正文，模型逐条列N01–N08、8条/7数值/17.65、组汇总及空白/数字零规则，正确区分两原身份/引用关系和历史验证/本次未打开附件/Microsoft Excel客户端未验边界。独立checker用实际原发布身份与原字节确认Excel5281B/最终PDF144380B HTTP200，不能把独立核对写成模型本次打开附件。模型仅只读语义记忆，原八semantic file/14chunk逐字段保持；host自然捕获用户输入/整理Project MEMORY.MD到55/idle/0pending/0dropped，这是不同参与者的正常行为。
- 七张桌面PNG均本人查看，含基线、稳定候选/展开原文、实际任务提交、三真实操作展开、最终答复边界及原身份/链接/明细。760关闭后新清单0；756同样0。209原57695实际加入exit0后210普通50770暖启动：schema15、14行含新title与正文/身份精确等于升级后快照，同一14→15备份且数量1，完整标题继续HTTP200命中原记录和准确原题摘录。210原20620实际加入0，208原87182亦0；11次精确Sol流全部200/settled EOF，三次凭据/完整模型目录/实际模型分别预检，三个监听/成对副本/自有页均退役。
- 4957旧行、23原文件/Git、79公开产物/六表格、九输入/三代码、两完成Task23引用/59B原CSV保持；应用0.1.56、依赖与OfficeCLI1.0.158/五文件保持。docs:check354操作/26组、architecture20文档通过。标题列会自然影响原生相关度，不额外规定原题必须排第一；真实列表原交付仍排后续说明之后但准确存在，两者身份与原文清楚可读，本批不凭偏好调权。

## 交付边界与继续

- [真实标题基线、迁移/备份/暖启动、实际模型及七张桌面截图](../../artifacts/2026-11-29-memory-title-recall/README.md)仅包含可公开的本任务测试事实；不归档177MB自动备份、完整保护记忆快照、私有配置、凭据或模型目录。原schema14备份留在隔离运行目录供恢复。
- 此批是原生全文标题/正文召回，不宣称语义向量检索、用户Excel客户端或模型本次重新验证Office。原独立Office/卡树/系统剪贴板线索保持，不扩大无关清理。三脏索引仅暂存本批链接，177原差异和十月索引保持；结束前范围提交、fresh fetch/普通上游合并、完整待推集合审查、正常push和原句柄/实际远端核对，实际交付结果记录scratch delivery-result.json，完成后继续下一批。

# 摘要交接预览的 Unicode 边界与当前工具结果合同

## Recall

用户要求本人持续分批体验和调查 UI（User Interface，用户界面）/UX（User Experience，用户体验）、功能与缺陷；先分析根因和影响、落规格，再真实修复、聚焦正向测试、可见 GUI（Graphical User Interface，图形用户界面）上的 Browser Use 交互/原图人工复核、准确 openai/gpt-6.1-sol 全流式真实任务，清晰提交、最新上游普通合并和正常推送后继续。不使用子 agent、新聊天、额外分支或工作树，只使用应用内浏览器 2，不操作原生桌面或用户进程。成对 auth.json/models.json 使用与不限模型请求已获授权，秘密不进入 prompt、日志、规格或提交。inbox-runner.ts、所有无关工作区改动和 171 项原删除保留。

上一批 ad641524d2c95a753e38c83c78de13f8f0227073 已实际正常推送且远端 main 精确相等；23+2 生产库合同、30 准确 Sol 流与 9 张原图通过。新起点同提交，216 条状态、暂存空；本批私有 compaction-unicode-boundaries 目录保存完整状态、HEAD 和五个拟触及干净原件。70 数据库源/3 档案/3467 规范消息永久只读，特别是 tab98 及其根，不重绑、重开、迁移、克隆运行态或重新冻结。只复用代码、公开输入和已完成正式 Node 构建的静态资产。

已读根 AGENTS、benchmark-debug-template 与 computer-use 技能、06-provider/02-data/07-panel 相关事实、DeepSeek 原调查和实际历史压缩交付、a7c10368b 及 Step05a 的 Recall/明确用户批准范围、compaction.ts 全部投影/调用点、retained-users 的现有安全边界、Truncate、真实任务运行器和完整结果 authority、现有摘要/保留消息后端合同。没有委托。MDN [String](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String#utf-16_characters_unicode_code_points_and_grapheme_clusters) 与 [slice](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/slice) 核对了 UTF-16（Unicode Transformation Format 16-bit，16 位 Unicode 转换格式）码元索引与代理对；不把源码猜测当作运行证据。

## 实施前根因与影响分析

### 当前策略与历史决定

a7c10368b 是已授权重构：移除 90% 压力附近回头重写已发送历史工具结果，当前压力直接进入可见流式摘要，保留 KV（Key-Value，键值）缓存的追加前缀。新写入器和配置已删除，版本 16 存量回执只读投影保留。本批不得重新引入 writer、配置、出口限额或恢复旧策略。当前 06-provider 和 02-data 仍把新压力剪枝/新 Session 决策描述成现行能力，形成文档双源；需按实际已授权实现纠正，同时保留历史收据的读取与数据合同。

### 可观察代码线索、触发点与根因

compaction.ts 的 largeTextProjection 用 slice(0,240)/slice(length-160)，长对象键用 96/32，compactTranscriptField 用 70/30 切片。切点若处于一个补充平面字符的高低代理码元之间，投影会产生孤立码元；JSON（JavaScript Object Notation，结构化数据格式）可以把它转义传输，不能因此说字符仍完整。实际工具输出、输入、元数据、失败诊断、调度锚点、分块摘要折叠和缩小 transcript 共用这些路径。

原始 Tool request/outcome 和来源文件保持，但 summarizer 收到的片段可能出现原文没有的损坏字符。旧修复只在 CompactionRetainedUsers 中私有实现 head/tail 安全边界，另一个投影实现继续用直接 slice，未根治共享字符串切片。当前仅有代码线索；应先用实际投影器复现并保存具体输出，再通过新的真实业务和实际 Provider 请求检验生产影响，不预先宣称真实请求已经失败。

### 公共合同、范围与风险

只拟修改摘要字符串预览和与之重复的现有 UTF-16 安全切片基础能力；保持码元预算、70/30、60/40、240/160、96/32、标记、身份、原件及当前摘要决策。边界向保留片段内部收缩，最多舍弃一个完整跨界字符，不能通过补 replacement character、扩大限额或改成码点预算改变既有口径。源自身若含孤立码元不在本批修复范围，不进行隐式规范化；组合字形簇的整体保留也不是本批合同。

已全仓搜索相关定义、同语义切片、CompactionRetainedUsers、createCompactionTranscript、compactToolInputProjection、现有 utf8/文本解码与调用点；共享能力的抽取仅因为两个实际生产消费者已证实重复。预计无 API（Application Programming Interface，应用程序编程接口）路由、SDK（Software Development Kit，软件开发工具包）、配置、schema（结构）、迁移、权限或工具选择变化；不创建合成消息或主机工具选择流程。未发现调度/队列/唤醒/恢复/并发/终态异常；若真实任务出现任何此类异常，立即横审全部 Chat/Work/Task/Mission 入口、执行轮次、正常终态、重试重启、串并行与多项目，不降级为模型问题。

测试风险是只证明纯函数而遗漏真实摘要，或以 schema 可序列化冒充 Unicode 完整性。必须同时保留真实数据投影正向合同与实际模型请求证据。没有 UI 源修改，不新增/运行 UI 自动化；网页只用真实交互和人工查看原始 JPG（Joint Photographic Experts Group，联合图像专家组图像）。现有无关 UI 测试不扫描或运行。相关后端测试若出现以“不存在/不调用”为核心的断言则删除该断言或按明确当前输出改写，不为通过测试保留旧实现。

## 基线、唯一方案与验收指标

1. 在可见浏览器已打开后，使用真实 createCompactionTranscript/compactToolInputProjection 运行公开边界输入，保存精确字段与失败，不改产品。建立新空开发实例：成对凭据与完整模型目录预检、实际模型和 stream=true 逐一核对，180 秒真实无活动才诊断，不因总耗时重启。
2. 从真实网页提交公开仓库盘点任务，调用公开导出程序获得两仓各 1500 行，恢复完整输出、核对指定行与数量并生成真实报告/CSV（Comma-Separated Values，逗号分隔值）。原始长任务背景在已知 UTF-16 边界包含 emoji，使真实 dispatch anchor 摘要引用能检验切点。核对规范行、真实 tool 输入/结果、实际 Provider 摘要请求、产物/HTTP（Hypertext Transfer Protocol，超文本传输协议）字节，不能用模型自述替代。具体数量由公开输入独立计算，不写入模型答案。原生页面展开结果/完整原件/交付文件、截图本人复核。
3. 基线正常 stop、原命令实际 join、授权副本成对退役/源字节相等、只冻结一次并验证后，才实施。将现有 retained-users 的安全码元边界收敛为同一现有 util 里的切片能力，摘要的三类切点与保留用户消息共用它；按原件计算原长度/身份，省略数量使用实际保留边界，ASCII（American Standard Code for Information Interchange，美国信息交换标准代码）行为保持。
4. 新增聚焦后端正向测试，以明确完整 emoji/中文片段和实际投影输出断言头、尾、两个切点、短文本、长键、元数据/错误及原留存输出；先复现失败再修复重跑。重跑直接相关现有正向合同，禁止无目标全量测试。实际新候选源重复业务与摘要，继续一轮真实数量修订和原件续读；原业务数字、明确当前摘要结果和完整原件必须正确，实际摘要请求的对应字段须为完整源字符片段。
5. 修正当前架构的旧策略段落，不改历史规格和迁移；规格/原图/公开事实归档及索引、当前 docs:check、类型和必要检查通过。所有新源正常退役/冻结并扩展只读保护链，精确提交，fresh fetch/普通 merge/审查全部待推集合并正常 push，无版本、Release、tag 或 PR（Pull Request，拉取请求）。

## 当前事实

完成实施前调查与范围限定，产品尚未修改，实际投影复现及真实业务仍待运行。不能把代码线索或文档过期称为已完成的产品修复。

## 基线实际复现

新增聚焦非 UI 正向合同先实际退出 1：8 项中 6 项失败（工具输入/已保存结果/元数据/错误详情/用户 transcript/长键），2 项短文本和现有 retained-users 边界正确。断言对象为实际生产投影器返回的完整源片段，不以 isWellFormed 单独充当通过依据；未修改产品代码。

新空基线由原 57654 持有，tab99/60596 可见；准确 gpt-6.1-sol 的 credential usable、catalog projected、actualModel 和 stream=true 均预检通过。网页真实 Send 的公开原文为 6102 个 UTF-16 码元，规范用户 Part 与提交原文完整相等且源字符完整。模型真实运行两仓导出并保留全部原返回：各 1500 行，north 3377250、south 3387750；独立检查原 source 与导出全字节，模型随后用实际完整文件计算并输出了指定行。

首次真实自动摘要调用（wire 51684-16.json）在 dispatch-anchor-excerpt 中产生头部末尾 0xd83d、尾部开头 0xde80，保留码元为 2800/1200、原省略标记 2102；同一请求实际 gpt-6.1-sol/stream=true 返回 HTTP 400 Bad Request。原报告仍待复核，业务未交付，不把源导出成功称为全任务完成。03 原图已本人复核实际摘要错误卡片。其它共享投影的纯合同同样复现，但不冒称本次真实请求已覆盖全部字段。

基线证据 checker 初次误按第一个换行分割多段锚点，实际退出 1，未写回执或 stop；修正为匹配真正的省略标记后，原 checker 实际退出 0 并记录上述真实规范/请求/导出事实，不改产品或基线数据。生命周期记录明确发布 terminal/error，14 个逻辑活动为 13 done/1 failed、无未结算；没有调度/恢复/队列异常证据，故本次为实际内容投影错误，不据 HTTP 400 推断共享调度故障。

正常 stop 后原 57654→13c197/0，16 个物理请求为 15 个 HTTP200 完整 EOF 与保留的 1 个 HTTP400，0 aborted/retry；授权副本成对退役、源字节相等。一次冻结实际退出 0：102 表/283 文件/211 跟踪/16 规范消息。tab99 与该根现在永久只读，不重开重绑或重新冻结。修复将只在新的候选空源执行。

## 实施与聚焦验证

基线冻结验证原执行直接退出 0（99f9af），旧 70 数据库/3 档案/3467 消息全链验证原 47340→78615c/0。产品随后才修改：现有 utf8 util 提供单一 sliceUtf16，以同样的源边界向保留区内部收缩；compaction 的大文本/长键/70:30 字段和 retained-users 的 60:40 字段共用它。移除后者两套私有 clamp，保留其明确片段输出。原长度、原件身份、预算、比例不变，锚点的省略数随实际收缩边界更新。

原边界合同修复后实际 0，扩展四个明确范围输出后与现有 UTF-8 合同为 16 项/18 断言通过。相关完整回归原 32724→964ff7/0：四个指定后端文件 41 项/138 断言全部通过，覆盖真实 transcript 投影、已有 checkpoint/continuation/用户更正/分块折叠和 UTF-8 解码；其中本地流式 Provider 只证明后端合同，不冒充真实 Sol 端到端。按当前规则删除所触及两个既有后端文件的 3 个空 tools 负向断言并修正一处测试名，保留其当前明确流式、结果、checkpoint 和终态断言；没有运行 UI 自动化。

02-data/06-provider 已按已授权 a7c10368b 纠正：当前压力直接可见摘要，新 writer/配置已删除，历史版本16收据仅只读回放；不改历史记录、表、已交付迁移或旧数据库。新空候选由原 1980 持有，tab100/61241 首页原图已本人复核，准确模型预检和同一真实任务尚在推进，不能提前称端到端通过。

候选实际 wire 45364-11.json 的同一锚点已精确保留原文头 2799/尾1199码元，省略数2104；实际准确 Sol 流式摘要正常 stop 并发布有效 checkpoint，证明原 HTTP400 路径已经通过。随后任务仍未交付：第一份摘要保留较大的北仓导出为 tail，当前完整普通请求估算74980>61440，同输入已压缩保护阻止再次消化该尾段。此为新的共享机制问题，已立即按全部入口/轮次/恢复/并发范围审计，根因、当前契约及唯一修复见 [剩余尾段恢复](2026-12-12-compaction-retained-tail-recovery.md)。不能用本轮 Unicode 修复通过掩盖业务失败或放宽测试阈值。

tab100错误卡片及已展开摘要正文原图已人工复核。正常 stop 后原1980→7c620c/0，11个准确流全部HTTP200/EOF、9个逻辑活动done、0failed/aborted/retry；预算错误是主机生成的真实 error Message，不能计成一次Provider失败。成对副本退役、源字节相等，一次冻结102表/280文件/360跟踪/12消息，冻结原检查269b7f直接退出0。该页及其根现在永久只读，后续使用新的空源，不恢复这一失败运行。

代码已独立提交61dacbd55。后续首轮盘点及三个实际下载的独立数据/字节核对通过，但数量修订与bulk结果恢复未通过；完整事实、未满足项与保护链见[阶段汇总](2026-12-12-compaction-continuation-phase.md)。[复核包](../../artifacts/2026-12-12-compaction-continuity-review.zip)保留最初HTTP400、实际边界修复、全部失败及首轮产物，不以局部通过覆盖失败。

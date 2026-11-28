# 归档工作簿阅读

## Recall

- 用户要求本人持续迭代直至明确停止；不用子agent、额外聊天、分支或工作树。现有凭据与完整模型目录及精确openai/gpt-6.1-sol流式请求不限。每批先调查与分析落盘，再按证据修复、真实桌面交互/截图人工复核、必要的正向功能与真实模型验收、范围提交、普通上游合并和正常推送。不执行Release/tag，不披露凭据，禁止UI自动化。
- 前批452c40c07dba54c1c74f65a0196c3bc587a88478已正常推送，原38295句柄实际加入0；delivery-result.json确认实际远端/HEAD/upstream一致0/0、暂存空、177原差异保持。本批沿用同一隔离数据库与完整凭据/模型目录，启动前分别验证凭据、目标目录投影与实际模型，运行时保留5文件OfficeCLI1.0.158完整性核对。
- 已读前批Recall、current/architecture/07-panel的Archive queries、2026-11-24-archive-cross-tab-refresh、2026-11-25-archive-reads-only-relevant-session-updates、2026-11-25-work-draft-through-archive-restore、2026-11-24-passive-project-archive-download。旧桌面归档大多为草稿，本批选真实已完成12消息/10工具、含5043字节原生分类公式工作簿的自有Work会话ses_hHWyL8rhtczSRGNGYINh。
- 全仓已追踪ArchivePanel→ConfigDialogHost/App→main.openArchivedItem→openWorkLedgerChat；阅读独立于恢复，使用同一项目/连接/选择epoch，归档提示接收焦点。restore-archived-work→conversation-session→archive-state检查规范写回执；SSE session.updated只有archiveUpdated或sessionArchived才刷新。此处没有缺少订阅的证据，不重复修复已交付机制。captureResourceAuthority对相对资源捕获当前API连接而非项目；附件URL本身含明确projectID。跨项目阅读是否仍正确须实页验证，尚不能断言缺陷。
- 保存现有23原文件、两项目8输入、3代码、五表旧行和旧公开产物；仅对该自有测试会话执行可逆归档/恢复，不删除记录，不操作用户窗口。开始和结束git status；只局部暂存三脏索引的本批链接，保留无关177差异。

## 本批调查与验收计划

- 输入：真实完成会话、原工作簿规范附件和两项目身份。输出：从工作记录归档，另一项目的设置归档搜索/打开原会话；原消息、工作簿预览/原下载正确；恢复后仍为同一会话与停止轮次，不产生模型执行。允许随后追加明确真实任务验收实际修复，所有LLM请求流式。
- 先以正常项目开发服务的/ui真实桌面交互取证并人工看截图。后端只读记录规范会话归属、消息、产物、源字节与真实请求；不把DOM/文案检查代替页面验收。不新增/运行UI自动化。无活动超时按现有真实运行审计处理；服务有每轮独立stop文件及正常读流排空，实际原启动句柄加入退出后成对清理凭据目录副本。
- 尚无可确认产品故障，不修改产品。发现问题后补齐可观察现象、触发点、控制/数据根因、旧路径未根治原因、定义/调用/契约/测试/文档/风险分析，再实施。若涉及调度/恢复轮次/并发/终态异常，立即横向审计全部生产入口、Task/Mission/Session、重试重启、串并行和多项目，不能用局部通过排除共享问题。
- 已知未达成项保持：默认原生autofit格式化金额测量、横向中文图表裁切、子会话structured投影、精确系统剪贴板及Microsoft Excel客户端。调查不掩盖这些限制。

## 已确认现象、根因与实施边界

- run197正常开发服务53710/ui已验证原12消息Work归档、标题筛选、键盘/鼠标打开、完整原预览、真实原件下载和恢复；恢复后焦点回同一输入框、会话仍空闲。跨项目打开的确切定位符回原北仓。首次归档打开截到设置焦点，但后续跨项目鼠标与键盘都正常交到归档提示；尚不能稳定复现，不据此修改。没有执行恢复、队列、并发或终态异常证据；本次归档恢复是已停止会话的可逆元数据操作，不是执行轮次恢复。
- 可重现导出故障：本人从恢复后真实菜单导出91205字节Markdown，实际Downloads原文件已保存scratch。可读正文的真实下载链接仍为`/attachment/prj_hZ6Mj0J1wZUIfIIkFSeE/981aebe0bee4762474657a61c7d5fadfda94cd6e200cc3b0f2ebe575fb98672a.xlsx`。Web内Markdown renderer特判存储附件并走当前API连接；下载到磁盘的标准Markdown没有此连接，根相对地址在file阅读器或另一网站解析到错误根，不能定位原服务。JSON消息和归档内容均完整，独立原件5043字节下载存在；不是附件丢失或归档授权故障。
- 唯一导出路径App.ChatViewTitle.exportConversation捕获API authority、selection epoch和Session/目录，只把完整快照与locale/labels给conversationExport；后者只原样拼text Part，不知道来源服务。旧完整快照修复、文件名和structured结果修复分别解决原始数据/身份/结果正文，均未处理脱离页面的资源地址。CLI原JSON、服务端ExportRoutes、Task/Mission交付包和原产物下载不属于本故障，不改变它们。
- 全仓核对conversationExport全部调用只有App和纯格式合同测试；readConversationSnapshot、markdown.ts存储附件链接、attachment-resource.isStoredAttachmentUrl、api-state的revision单一连接准入和transport-protocol的joinServerBaseUrl。后者验证HTTP(S)、拒绝URL用户名/密码/query/fragment并保留服务base path；认证字段独立，不能把凭据追加进链接。原始snapshot/Part/JSON仍是唯一消息事实，不写数据库或第二消息。
- 方案：唯一Markdown导出正文把语法上真实的存储附件link/image/reference destination解析为本次捕获服务base下绝对URL；沿现isStoredAttachmentUrl和joinServerBaseUrl。App在捕获authority时同轮捕获getServerUrl，原ownsExport继续约束完成。用已有直接依赖CodeMirror CommonMark解析树的URL节点源偏移，仅修改确切destination，不全局替换正文、代码示例或HTML，不重写整个Markdown。已用本机实际parser探针核对inline/blockquote-image/reference/inline-code/fenced-code/HTML边界；现marked库解码该destination的CommonMark转义/entity。原记录detail和JSON保留逐值原文，标签、布局、文件名和日期沿现语言；不生成隐藏消息或额外下载项。
- 已查权威CodeMirror reference及维护者lezer/markdown说明，位置树用于原文编辑，引用定义可定位但不负责验证引用存在；本实现只改真实URL节点并保持定义/标签，不推断缺失引用。无新增依赖、公共HTTP/SDK、持久格式/迁移、模型、配置或版本变化。风险是错误编辑代码/相似路径、引用/括号/角括号/转义与Unicode、代理base path或后到连接；聚焦纯格式正向输出与明确错误合同覆盖，禁止DOM/源码UI断言。真实页面再次菜单导出，解析实际下载链接并以真实HTTP读回同一5043字节原件；不宣称离线附件可用，原服务仍须在线且原权限继续适用。

### 实施中的解析依赖核对

首轮纯格式检查21通过/1失败：marked解码反斜线转义，但href中数字HTML实体仍为原文。原CodeMirror URL节点负责位置，并不解码；不能自行实现一份实体表。改为显式声明已在当前锁中存在的成熟entities6.0.1为overlay直接依赖，使用其严格带分号解码，之后才调用同一存储附件判定/服务URL组合。该直接依赖是本批新增，前段“无新增依赖”由此更正；不升级已锁包、不改变版本/schema或服务契约，包声明/lock纳入交付与校验。

参考：[CodeMirror公开接口](https://codemirror.net/docs/ref/)、[Markdown语法树维护者说明](https://code.haverbeke.berlin/lezer/markdown)、[entities维护者与严格解码接口](https://github.com/fb55/entities)。首次生成lock同时重排了无关vite-plugin-solid锁身份；审查差异后精确恢复原锁，仅保留overlay直接声明一行，再以frozen-lockfile安装通过，不把无关更新混入本批。

## 最终实施与真实验收

- App在原authority捕获处记录serverUrl，既有选择/取消/连接归属检查保持；唯一conversationExport正文通过语法URL节点的原偏移修改存储附件destination，CommonMark反斜线与严格实体解码后沿现共享判定与base URL组合。内联链接、图片、引用定义、中文/括号、服务base path与本地端口均有明确正向输出。原示例代码、外链、HTML与混合正文的完整预期输出保持；JSON与原消息detail逐值往返。22纯格式/明确错误合同、55断言通过；没有DOM、组件、源码文案或截图自动化。
- 最终overlay类型原60622、普通Node生产build及renderer检查原16747均实际加入0；真实候选main-CujNegxc.js通过正常开发run198的51463/ui提供，没有单开Vite。文档354操作/26组和architecture-index20通过。构建仍提示现有大chunk；没有把构建或类型当作视觉验收。
- 本人通过真实桌面在已恢复的同一Work输入新核对要求。自然新增4消息，原会话共16消息/stop；新工具准确为read settlement-review.csv与work_artifact_inspect，各completed。实际read为该会话北仓目录中的相对文件；原生inspect仍为同一5043字节源，10公式返回Number/evaluated及23.65/3、-6/2、0/1、0/0、17.65/6。模型真实交接表与两个原下载链接均在页面完整呈现，本人查看最终截图；没有子agent、shell或改写原文件。
- 本人从真实菜单分别下载Markdown114929字节与JSON115659字节。JSON与规范HTTP完整快照相等；Markdown与同一规范快照/实际语言/本次捕获地址生成结果逐字相等，17个JSON记录保持原会话加16消息。三条正文附件链接分别为原Excel、续接Excel与原已发布PDF，均为51463绝对地址；两个不同附件实际GET均200。Excel5043字节逐字等于前批源及本批归档下载；PDF118175字节的URL与原artifact payload/原deliver最终preview一致，实际不可变内容身份核对通过。不能拿validate中间PDF替代最终发布PDF作期望。
- 本地独立checker首轮错误假定本地化标签、使用validate中间预览、要求read输入必须绝对路径和computedValue必须JSON数字；对照实际DTO、原最终发布记录及原生Number/evaluated契约后修正checker并重跑全部实际文件/HTTP核对通过。这些属于验收脚本假设错误，没有据此修改产品、换模型结果或放宽附件/数值检查。
- run197原63954、run198原54134均实际加入0，合计8个精确gpt-6.1-sol流全部200/EOF；各轮凭据、完整模型目录与实际目标分别预检。两轮均正常排空后成对清除auth/models副本，53710/51463监听关闭，两自有页面711/715新清单确认0。OfficeCLI仍1.0.158/5受管文件，记忆49idle0pending0dropped。
- 4751旧五表行、23原文件、78旧公开产物/6表格、两项目8输入/3代码、两完成Task23引用与59字节CSV保护通过，SQLite完整性ok。会话归档时间恢复为空、同一父身份为null；新4消息保留原12条，未重复执行旧交付。应用0.1.56、core依赖与原所有锁包身份保持，唯一依赖调整为overlay直接entities6.0.1。[原图、真实下载与验收证据](../../artifacts/2026-11-29-archived-workbook-reading/README.md)。

## 提交边界与限制

- 范围为App来源地址传递、唯一Markdown格式器、纯格式测试、overlay依赖及单行lock声明、当前架构、本记录/证据和三索引本批链接。只从HEAD构造三脏索引的本批暂存blob，原177状态与十月索引保持。正常提交后fresh fetch、普通merge、审查完整待推集合与正常push；等待原push句柄实际退出，再核对实际远端/上游/HEAD和原状态。提交后具体句柄/身份写scratch delivery-result.json，避免遗留本批未提交改动。
- 导出链接需要原服务和权限继续可用，本批不把附件内嵌为离线包；任意项目文件路径、HTML链接和非存储资源不改写。首次归档打开的焦点观察仍未稳定复现，后续鼠标/键盘交接通过，没有焦点补丁。默认autofit、横向中文图表、子会话structured投影、精确系统剪贴板与Microsoft Excel客户端限制仍保留，持续迭代继续。

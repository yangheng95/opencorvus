# 对话轮次统计的一致性

## Recall

用户要求本人持续分批调查、先完成根因和影响分析并落盘规格，再实施有证据的修复，保持可见 GUI（Graphical User Interface，图形用户界面），以真实网页交互、原图人工复核、聚焦正向检查和准确 openai/gpt-6.1-sol 流式真实任务验收，清晰提交、普通上游合并和正常推送后继续。禁止子 agent、新聊天、分支或工作树；仅使用可见应用内浏览器 2，不操作原生桌面。已有完整 auth.json/models.json 成对使用已获授权，不限请求；内容不得进入 prompt、日志、规格或提交。inbox-runner.ts 及所有无关并行修改保留。

上一批确有进展：46dfe81c6 修复 Unicode 裁剪及 UTF-8（Unicode Transformation Format 8-bit，8 位 Unicode 转换格式）计量，a964708b5 保存复核包；13 项/79 断言、两次三轮真实业务和 23 张原图通过。初次 GitHub 服务器错误与随后同来源并发推送拒绝均有原命令退出回执；fresh fetch、普通 merge、完整待推审查和最终正常确认 29272→92b41a/0 完成，远端为 aa46b07eb。本人两个提交均在其祖先集合内。另一个修改者的 7eb1a5084 保留在本地主线，本批起点 HEAD 7eb1a50844c90136a16fb89d8ab54157e4ca40da，248 条状态，暂存区为空；私有 start-status/start-index/start-head 已保存，不把其它人的新提交混入交付。

唯一保护清单为上一批私有 delivery-protected-manifest.json：67 数据库源/3 档案/3375 规范消息，永久只读。禁止重开、绑定、克隆、迁移或重新冻结旧运行态、项目、页面，尤其 tab93/94；只能复用已核验代码、公开输入和静态资产。旧 171 项用户删除继续保留。当前命令工具使用上批 tools/bun.exe（现有安装同一二进制 1.4.3+c6da4a4d3），不改用户 PATH 或重启用户进程。

已读：当前 AGENTS 约束；FloatingStatusHud 的目标选择、请求取消、弹层效应、displayTurns/displaySteps 与实际控件；format-usage 的全部计数定义及聚合调用；card-tree-stats 的唯一聚合、比较与零值规则；floating-status-telemetry 的字段消费者；tree-writer 的 message owner、projectedConversationMessageFacts、实时更新、分组与完整/metadata-only 历史载入；conversation 的 80 条初始尾部和 160 条历史分页；Session context route、context-diagnostics 的 Session.messages 全量读取；上批原始消息及截图；当前 HUD 与 dsh 对齐规格。

全仓检索确认用户/助手总量诊断只由 session/context-diagnostics.ts 定义，HUD 当前同时使用该报告与卡片用量的 turnCount/stepCount。旧计数涉及 format-usage、floating-status-telemetry、card-tree-stats、FloatingStatusHud；tree-writer 已有唯一消息 owner 和发布 token，无需新增消息缓存或计数器。目标六个源/测试原件及差异已保存，当前均没有并行差异。没有委托。

参考官方 [StatsPills.tsx](https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/master/packages/client/ui-chat/src/client/chat/StatsPills.tsx)：其统计优先使用完整持久日志投影，窗口数据只描述已加载窗口；本仓硬约束禁止保留后备计数实现。保留既有控件布局、信息层级、语言及交互，不复制参考中的后备路径。

## 根因与影响分析

### 可观察事实与直接触发

上批候选 Work 实际规范消息为 3 user/23 assistant（其中 1 个 compaction assistant），页面闭合态截图显示 5 turns/23 steps。相同自然输入只有三个业务轮次。新的可见开发实例仍须实际打开/关闭弹层重现变化，不能把静态推导冒充已完成的视觉验收。

format-usage 每遇到一张有用量的卡片便增加一轮；同一用户输入被压缩摘要和继续响应分为多个展示分段后，卡片数不再等于用户输入数。FloatingStatusHud 的 displayTurns/displaySteps 又在 sessionContext 可用时替换为规范消息统计；目标 effect 读取 openPill，关闭时清空报告，另一个 effect 关闭时取消读取。于是一次弹层操作切换了两种定义。现有局部用量夹具把独立消费卡片当作轮次，没有涵盖真实三轮、压缩摘要和继续响应。

### 完整数据与公共契约

session/context 既有 GET（Hypertext Transfer Protocol，超文本传输协议读取方法）经项目归属校验后调用 SessionContextDiagnostics.inspect；它通过 Session.messages 统计完整目标 Session 的 userMessages/assistantMessages。相反，普通会话 hydrate 调用 latestAcrossSessions(tailLimit+1)，初始尾部仅 80 条；tree-writer 的事实 getter 反映已加载投影，不能用它的窗口基数替代全量统计。它只适合作为现有规范消息身份变化的刷新触发。

本批不修改路由、响应字段、消息身份、Tool、持久化、权限、模型或调度合同。统计对象与现有诊断弹层一致，是明确目标 Session 的规范 user/assistant 消息；compaction assistant 属于真实步骤，其内容与费用继续自然可见，不增加用户轮次。Task 通过 board.task.sessionID 确定目标，普通会话通过 selectedSource.id；其它项目和子 Session 不得冒充当前目标报告。全局用量仍是既有独立范围。

本批未发现消息重执行、调度、队列、唤醒、恢复或终态异常；上批真实控制与持久化均自然收敛，错误数出现在阅读投影。若新运行出现此类异常，立即按共享机制审计全部生产入口、Chat/Work/Task/Mission occurrence（执行轮次）、正常/终态、重试/重启、串并行与项目隔离，不能把它降格为统计问题。

### 删除与风险

floating-status-telemetry.test.ts 自动断言 HUD（Head-Up Display，抬头式状态区域）的显示计数、文本格式、压力条与目标呈现，turn-usage-projection.test.ts 自动断言对话卡片的显示用量投影；按当前 UI（User Interface，用户界面）规则删除，不能运行或改为新的 UI 断言。两者使用内联数据，没有专用外部 fixture 或脚本入口；不删共享代码。检索到的 usage-period-response/usage-export 检查的是传输错误合同与实际 CSV（Comma-Separated Values，逗号分隔值）报告数据，不是界面呈现，保留且不无目标运行。旧规格的 UI 测试计划不再适用。

全量诊断读取会访问规范历史及 Tool 内容，频繁按流式 token 刷新会有成本。刷新键只取当前目标和现有消息 owner 的真实身份集合；同一身份的 token/Part 更新不产生新的计数读取，身份新增、移动、删除及历史载入才刷新。身份集合只用于请求失效判断，绝不提供统计数。复用当前 AbortController、API authority（接口归属）与请求取消 primitive，防止项目切换后写入旧报告。长历史的完整 GUI 滚动吞吐不作为本批宣称；通过真实 HTTP 尾部 2/80 的窗口对照与全量诊断证明数据范围，界面覆盖自然三轮、压缩、重开及项目切换。大规模全量诊断吞吐仍未知，不冒称已通过。

## 唯一实施方案

1. 先用新的隔离开发实例和正式 Node Vite 构建完成三轮公开交互账本，使用准确 Sol 全流式请求；独立 q 项目读自己的 77777 数据，主项目原/修订合计 4825/7325，真实 EOF（End Of File，流结束）、当前 edit/write 与两个真实附件。可见页面截图核对闭合/展开/关闭统计读数与原始 Session context、规范消息事实。旧源不复用运行态。
2. 基线正常 stop、实际 join、成对凭据副本退役并核对源字节后，仅冻结一次；再实施 UI 修复。Session context 报告成为 HUD 唯一计数来源；目标改变时清空旧归属，当前规范消息身份变化时刷新，弹层开关不清空或取消这条持续读取。读取未知时不生成其它口径的数字；其它既有诊断控件仍能触发同一读取。保留按需诊断细节刷新和清理。
3. 同步删除 UsageAggregate 与 FloatingTelemetrySnapshot 中的旧 turnCount/stepCount、聚合和比较逻辑，清除双源；用量、费用、缓存与上下文计量保持原数据流。零值采用真实报告，不把 0 强制改为 1。没有新配置、依赖、端点、计数缓存、持久格式、后台轮询或 LLM（Large Language Model，大语言模型）流程 gate。
4. 重新构建真实候选界面，在另一个全新开发实例重复三轮业务；实际页面及原图验证弹层开关、项目切换、重开当前新会话后的相同精确读数，成本和真实消息记录可核对。聚焦非 UI 的 HTTP 检查使用这次真实消息验证完整报告和尾部窗口范围；不新增、修改或运行 UI 自动化测试，不以 DOM（Document Object Model，文档对象模型）文本、构建或静态检查替代视觉验收。
5. 执行相关类型、界面正式构建、语言/表面和文档检查。原消息/Part/Tool request/outcome 在网页操作前后完整行相等，实际文件和下载逐字节匹配，不做无效源码摘要检查。两份新源正常停止、join、凭据退役、各冻一次并扩展保护清单；公开证据包与规格索引一并更新。每次精确提交，fresh fetch/普通 merge/审查待推集合/正常 push；保留并行修改与 171 项删除，不发布 Release/tag/PR（Pull Request，拉取请求）。

## 执行状态

### 新基线已重现

正式 Node Vite 构建 89189→dde02d/0，1 分 38 秒。可见应用内 tab95 服务于本批新实例 59319；实际 GUI 就绪后才运行凭据、模型目录及准确请求模型预检。三轮北区 Work 与独立南区 Work 均由真实用户输入驱动；READY、三条 ACK、EOF、自然 exit 0、当前 edit、两份真实下载均有原始工具与文件证据。实际 UTF-8 输出 1530 字节、字符游标 1442，三次合计 2500/4825/7325，报告 459 字节与 CSV 91 字节的 HTTP 下载逐字节等于源文件，程序、公开输入与另一部门数据保持相等。

规范数据库 31 条消息；北区 3 user/22 assistant，其中 1 个真实压缩摘要，南区 1 user/3 assistant。Session context 生产 HTTP 报告与 SQL（Structured Query Language，结构化查询语言）规范行一致；tail_limit=2 只返回 2 条且 hasMore=true，tail_limit=80 返回完整 25/4 条。原图 07/08/09 人工复核为闭合 5 turns/22 steps → 展开 3 turns/22 steps → 再闭合 5 turns/22 steps。全部规范 Message/Part/Tool request/outcome 行在这些阅读操作前后完整相等，证明展示分段计数与规范计数切换，排除消息重执行。

原检查器固定期待 4 次 Process input，实际模型先以空字符串、eof=false 探测同一进程仍开放，再提交 3 行和 EOF；原工具回执明确 running/canAcceptInput=true。检查器现分别核对该合法探测与真实业务帧，不把模型额外合法调用当功能失败；原检查已重跑通过。没有更改产品来满足检查器。

正常停止原命令 65134→a5f2bf/0，成对凭据副本已退役，源 auth/models 字节相等；31 个准确 Sol 流式 HTTP200 请求均读到 EOF，26 个逻辑活动全部 done，0 failed/aborted/retry。新基线仅冻结一次，102 表/306 文件/438 原始跟踪/31 消息；tab95 与整个基线运行态现永久只读，不再绑定、重开或迁移。

实施使用 Solid 的现有 on 反应式依赖边界：完整目标键和规范消息身份集合只产生失效信号，保留同目标已读报告直至同一读取刷新；新目标清空归属。弹层开启和 scope 切换仍能刷新同一诊断读取，关闭不取消。身份相同的流式 Part/token 更新不重复读取全量历史。

### 修复与候选验收

生产修改仅涉及 FloatingStatusHud、format-usage、floating-status-telemetry 和 card-tree-stats：诊断报告为唯一轮次/步骤来源；删除卡片 turnCount/stepCount 的声明、累计、组合、比较与零值规则；删除强制至少为 1 的显示转换。规范身份 getter 与发布 token 沿用现有实现，仅形成读取失效键，不新增消息所有者、计数缓存、接口或持久字段。2 份禁止的 UI 自动化测试已删除，未运行；没有新增替代 UI 自动化。

候选正式 Node 构建 94835→4984d6/0（1 分 57 秒），overlay 类型检查 97579→7e8a96/0；check:i18n、check:renderer-surface 及根 docs:check（56741→ade957/0）通过。格式、语言、构建和类型检查不作为视觉验收的替代。

可见 tab96 使用全新实例 50564，未绑定或复制任何旧运行态。准确 Sol 凭据/模型目录/实际请求预检通过；再次由本人提交相同三轮北区业务及一次南区读取。三次 ACK、同进程/runID、EOF、自然 exit 0、当前 edit、实际附件与原件保护全部通过：1530 字节输出/1442 字符游标，合计 7325，报告 459 字节与 CSV 91 字节的 HTTP 下载和源文件完整相等。规范数据库同样 31 条消息，北区 3 user/22 assistant、1 个真实压缩摘要，南区 1 user/3 assistant。生产完整报告和 tail_limit=2/80 两种实际窗口均与 SQL 规范身份一致。

另从现有 Work 创建接口建立真实零消息空 Work，未发送用户或模型消息。将既有用量范围切到 Session 后，原图 03 明确显示 0 turns/0 steps，完整报告与 0 行 SQL、两种空窗口均一致；没有用数字下限伪造一轮。原图 05 是切换项目后模型选择尚未加载的过渡帧，原图 06 已完整加载准确模型，只将后者作为最终南区画面。

共 23 张原始 JPG（Joint Photographic Experts Group，联合图像专家组图像）人工复核：基线 9、候选 14。基线 04 只显示运行中第二轮前言，05 才实际呈现末次 ACK；不混淆截图覆盖。候选 07 的运行中开关维持 2 turns/9 steps；08 的真实压缩步骤维持三个用户轮次；09/10/11 闭合/展开/再闭合均为 3 turns/22 steps，展开显示 Compactions=1；12 当前候选页面重载、13 切换南区 1 turn/3 steps、14 重新打开北区 3 turns/22 steps。全部读取操作前后规范 Message/Part/Tool request/outcome 行完整相等。公开复核包只收录公开输入、原始截图、业务结果、正向 HTTP 检查与脱敏退出回执，不含凭据、私有数据库或请求原文。

候选正常停止 92441→55125f/0，31 个准确 Sol 流式 HTTP200 请求全部 EOF；26 逻辑活动全部 done，0 failed/aborted/retry。两份凭据副本退役、源 auth/models 字节相等。候选仅冻结一次：102 表/306 文件/554 原始跟踪/31 消息；tab96 与运行根现永久只读。旧保护链 41247→c094f6/0 已验证 67 数据库源/3 档案/3375 消息保持全部 schema/行/文件/目录/Git/跟踪事实；加入两份本批只读源后为 69 源/3 档案/3437 消息。

公开复核包：[原始截图、真实业务与 HTTP 完整范围检查](../../artifacts/2026-12-12-conversation-count-consistency-review.zip)，45 条目/23 原始 JPG/1,490,019 字节。候选冻结验证 84212→e72300/0，全部 schema、行、文件、目录、Git 与原始跟踪相等。

本批未发现调度/队列/唤醒/恢复/并发/终态异常；真实控制与持久结果自然一致。本批没有测量 80 条以上 GUI 历史滚动吞吐或大规模完整诊断性能，不对此宣称通过。最终 docs:check 在新增复核包及三个索引链接后再次通过。

交付范围为上述四份生产源、两份 UI 测试删除、此规格、复核包及三个索引的本批链接；共享 artifacts 索引的其它差异保持未暂存。实际提交及远端落点以 Git 祖先关系和原命令退出回执为准；不创建版本、标签、Release、分支或工作树。原 171 项删除及 inbox-runner.ts 保留。

# 6.2 Sol 执行循环与桌面交互实测

## Recall

- 用户要求「我需要的是框架整体稳定，算法loop可靠，UI没有bug，因此请你用6.2sol不限制用量，进行GUI调试，发现并解决遇到的锁有问题，主要是算法缺陷，和用户提供良好的使用体验，安全作为第二准则」。先处理实际执行和体验，无人为用量预算。仅在隔离项目使用真实 openai/gpt-6.2-sol，流式请求。用户界面（User Interface，UI）仅用可见图形界面（Graphical User Interface，GUI）交互和人工审图，不编写或运行界面自动化测试。
- 已读 AGENTS.md、当前 03-control、task-control-plane、06-provider、07-panel、capability-search-runtime、security-permission、17-code-work-agent-platform、continuous-goal，12 月的 harness-step06b、harness-parity-defects-remediation、interactive-process-turns、visual-e2e-audit、harness-v2-e2e-reverification 记录，以及 benchmark-debug-template 和 computer-use 技能。未委托。工作区有并行的交接、状态、界面与索引修改，只暂存本次差异。
- 全仓检索各 SessionPrompt 入口、AgentLoop、重复计数策略绑定、工具定义与最终请求、权限继续、后台进程注册与退出、提示词与文件匹配、问题事件和 Mission 接收、模型目录和开发路由。真实读写、重复调用、会话构建、压缩恢复和工具回执为共享路径。未计划数据库结构、发布、鉴权政策或用户进程变更。

## 现象、根因和实施顺序

1. 隔离进程退出码 0 且已有输出，前六次运行态的相同查询完成，第七次读取被记为错误，整轮失败。旧策略在执行前只看参数，运行态 25/30 次阈值切回 3/6 次时沿用旧计数。以工具声明的可观察状态变化划分连续重复，含输出游标、进程列表和退出，保留真正无进展时的保护。同一执行输入内跨模型步保留计数，独立用户输入重新开始。
2. 精确编辑在两个匹配位置时继续尝试宽松候选，实测读第一行却改第二行且去掉缩进。批量替换把美元符号当模板。将工具与字面量契约统一，保留换行和文件版本检查。删除被替代的七种串联匹配路径，只涉及当前 edit，不扩展其他清理。
3. 步数设 1 的 Chat 实际三次请求都声称工具禁用却带 39 个工具，读取和修改已落盘。末步应在最终请求落实配置的资源边界，关注结构化输出、预算计算、压缩、正常回复与停止。不得增加基于文案的路由。环境将创建日写为今天，清缓存仍旧。按当前日期更新事实，保持稳定前缀。空技能配置与写死的技能要求冲突，由实际挂载信息决定指引。
4. 推荐 Mission 时自动回答在约 10 秒后被格式化为用户已选 Yes。核对真实问答和消费点，保留手动选择，超时准确表示未选择，避免转交意外启动。界面调查以在隔离页面发现的可见故障为准，同时核对队列、执行中和结束后的任务记录。

## 横向范围和验收

- 聊天、工作、Mission、Task 调度器、工作代理、独立会话经 session/loop 的 processTurn 和 AgentLoop.executeStep 进入 processor，部分专用运行时、压缩、权限恢复和重试另有入口。跟踪输入、项目、会话和执行轮次，覆盖正常、结束、终止、重复、串并行及重启。进程表与重复历史是进程内状态，重启不应伪造进行中的进程。跨项目等待和恢复依赖既有持久事实，未取得实际运行证据的组合标记未知。避免修改并行任务正在处理的状态交接。
- 基准输入为隔离项目的延时输出、重复文本、跨轮指令及普通数据处理。预期最终结果与磁盘文件一致，工具回执已终结，界面能正常继续，状态与输入一致。通过独立 OPENCORVUS_HOME 同时提供认证和目录，核对连接、目标模型投影、实际请求，绝不输出凭据。使用开发服务 localhost:15622/ui/ 或同类空闲本地端口。按最后活动判断卡顿，三分钟无进展再调查，不按任务总时间截断。
- 验证顺序为聚焦非界面契约测试、真实流式开发服务与隔离数据读回、可见页面截图人工复看、构建及适用的类型检查、bun run docs:check 和 bun run check:architecture-index。精确提交并合并上游，核对全部待推送提交。

## 首轮实测及补充方案

- 修复后在原会话重跑，旧输入有 idle，更正和独立后续输入分别正常结束。可见统计弹层却写 Agents 13 idle，数据库只有一个 Work 会话，13 是输入执行轮次。FloatingStatusHud 直接数了按轮次排序的历史记录。依据同一来源中按会话获取最新执行的约定，以会话身份统计当前代理，保留不同子会话并行计数、历史工具明细和原有本地化文案。构建现有开发页面后重新截图检查。

- 第四轮组合实测已正确返回三个汇总与 East 272，输入恢复；统计弹层却仍有 2 running。数据库 25 个工具均有终态，独立输入的 lifecycle 有 idle，更正前原输入最后一条仍为 streaming，随后直接换了 inputMessageID。检查 server/routes/session、conversation/view、overlay/store/conversation-agents、FloatingStatusHud，重开时已有非当前活动的过滤，实时界面需原轮次的结束事实。共享循环在同一代次更换执行输入前结清前一个运行或重试轮次，保持会话连续；独立 shell 和已结算的状态发布走各自所有权，不重写历史或伪造界面事件。

- 复测增加并存的下一轮（同时编辑该排队项）。数据库已记录 stop 受理原始和引导两条，随后下一轮独立受理且输出 2.50%，界面输入栏仍然运行。对照新合入的队列提前交接分支，原来只检查最新引导 ID 是否有回调，跳过了批次内原输入的等待者。将提前交接判定统一为完整受理集合，新增同时有引导和排队的回归，验证原始请求在第三步前收到回复、排队项单独结算。

- 第三次真实请求在 process 执行中收到 next_step 更正。界面收到净量与退货量，顶栏空闲，输入框与统计仍为运行。持久消息显示两条 tool-calls 受理原输入，之后两条仅受理新输入，最终 stop 不含原输入。SessionPromptState.flushCallbacks 按受理集合释放，原请求回调滞留；当时另有一个待机 owner，不能用 owner 存在判断执行。追到 tryAdmitNextStepInbox 后清空批次，currentUnacceptedInputBatch 只取最近助手以后的消息。修复为普通工具续步保留尚未答复的原批次并追加真实引导；边界已有完整回复则先结算命中的回调。保持下一轮、已终止、工具控制、摘要、失败重试各自语义。覆盖持续待机下二次请求、同轮多次引导和独立排队。历史记录不回写，不扩展数据库结构。

- 本机默认认证可用，默认 OpenCorvus 模型目录缺少 6.2。隔离副本保留目录，并从本机 Codex 已投影的目标模型配置该精确标识，采用已验证过的 500000 上下文、128000 输出。服务报告已连接，模型标识与请求标识一致，数据库记录到 gpt-6.2-sol 实际流式工具调用。
- 可见页面第一轮后台核算 1000 单、退货 25、净量 975，第二轮追加退货率 2.5%。第一轮排队时顶栏 Running，队列却显示 Paused 和 Resume all，随后无需点击自动执行。消息创建时间在写入前生成，入队发生在上一步结束后 57 毫秒。session/inbox 仅用持久层未完成助手行识别执行，loop 在创建时间与 beginAssistantReplyWithCommit 之间还有能力解析，且完成一步至下一步插入间均可能无该行。复用当前进程的真实 prompt owner 和 session 生命周期判断本地活动，保留对其他进程的精确存活观察。收敛入队、读取、改动、立即发送等入口，同步验证未写助手时的引导、终止驻留、恢复及独立会话。Task 工作代理没有对话 Inbox 准入，仍由其控制面管理。

## 验收及复核

- 实际使用本地可见开发页面，人工查看首屏、运行、引导、队列编辑、两次换轮、暂停和恢复、修改审阅、刷新恢复及统计弹窗。未运行界面自动化测试。单个工作会话共 20 条输入，60 条助手记录的模型均为 gpt-6.2-sol。14 条正常最终回复、45 条工具续步、1 条手动停止的 MessageAbortedError。46 次工具调用全部有终态。另有两次探查未创建文件和一次精确编辑未找到目标，回读原文后成功。11 个排队或引导请求均被认领、准入，另有一次操作为编辑排队内容。
- 复测同时更正与排队，第一轮最终回复的 acceptedInputMessageIDs 覆盖原输入和更正，下一轮独立受理，原输入先发送 idle。可见停止按钮、顶栏和运行数收敛。四个地区净量顺次核对为 East 272、West 303、North 189、South 211，总和 975。停止后仅保留 North 一条，点恢复后单独执行。重新构建并打开同一对话后，统计从按输入计数改成 16 轮、45 步、1 个空闲助手。随后运行中保持 1 个助手，结束后空闲。
- 编辑验证在 labels.txt 两行重复词中只修改第二行，保留两个空格和字面量 `[$&]`，页面代码块与磁盘一致。后台边界用一次真实进程、一个独立只读观察器在第六次查询完成后释放。数据库中七次 process 请求只有一组参数，前六次 running，第七次 exited、退出码 0，界面显示 DONE 975。与改动前相同参数的第七次熔断形成直接对照。
- 聚焦后端验证使用 bun run --cwd packages/opencorvus test 指定文件。session-repeated-tool-call-loop、harness-parity-defects-remediation、file-formatting、runtime/agent-loop、kv-cache-prefix-architecture、prepared-request-budget、question-answer-format、panel-creation-occurrence-recovery、session-loop-tool-authority-integration、capability/native-skill-base、session/session-loop-execution-occurrence、session/session-inbox、session/inbox-activity、session-pending-delivery、conversation-projector-ownership 和 session/message-store-conversation-activity 的最近成功运行共 107 项。新增的引导用例最初在 Windows 释放项目时遇到目录占用，改用会等待所有者结束的 memoryProject 夹具后重跑通过。文档检查、架构索引、前端构建和前端类型检查通过。
- 范围限制为桌面 Work 对话与共享执行组件。Task 和 Mission 的受理、权限恢复及问答由聚焦契约覆盖，未穷举各专家团、每个模型和所有平台。没有更改默认安全策略、版本或历史数据。并行工作区的主题与工具管线改造单独交付。

## 第二轮 Recall 与实施方案

- 用户追加「不要停留在这里，继续迭代，这是一个open-ended的问题，不要停下来」。持续用 6.2 Sol 在可见开发界面实测，优先保障执行循环和用户体验。保留当前工作区，等待并行修改完成再推送。未委托。沿用第一轮边界、工具、语言、验证约束。已重读本记录、03-control 的队列契约、12 月 11 日 session-inbox-message-queue 方案。目标是已接收请求重试时保留真实队列状态，新提交、显式继续仍可唤醒，终态按项目和输入独立结算。
- 本轮单独的开发服务与数据目录使用同一个已验证的模型目录与配置。提供方已连接，模型标识和实际接口映射均为 openai/gpt-6.2-sol，上下文 500000。两个不同项目内同名 report.txt 的标记为 NORTH-9421、SOUTH-3617。通过可见页面先后启动两个命令，各自排队。北侧停止、立即发送、再停止并重发，N3、N4 顺序完成，南侧命令正常退出并交付 S2 3617。数据库中停止的两轮均为 MessageAbortedError，后续两轮均为 stop。实测切换会话会清除当前本地请求投影，尚无跨项目误停证据。
- 已在仓库内检索 enqueueAndWake、SessionInbox.enqueue、scheduleDrain、postCancelWake、resumeParked、sendNow、队列路由、调用方、归属与恢复逻辑、测试和文档。普通会话、侧栏和已打开的 Mission 经 session 路由走相同的收件箱。Task 根输入、调度器预物化唤醒不走此入口，仍需检查其共享的 SessionLoop 轮次和取消结算。检查了消息状态、持久归属、独立项目、claim/admit、回退认领、取消收尾、前端请求与队列投影。并行任务正在修改 loop、status 和部分界面文件，本批独立操作。
- 真实故障为在第五轮停止后，界面 N6 显示 Paused，版本 10，尚有一条待处理，已有 10 条消息。向同一会话重发已完成 N4 的原始请求，响应 accepted 和 deduplicated 都为真、位置 -1，版本立即前进到 11，界面自动开始 N6。存储层只对新项发布和通知，但驱动层仍会对重复请求恢复认领、启动独立执行或设置取消后重放标记。旧路由测试只重试了 wakeup 为假的输入，未覆盖真实主动重试。该风险同样适用于仍排队的重试和重启后的历史重试。
- 先在真实驱动回归中保留原始请求标识，分别重试已完成和仍排队输入，断言稳定的驻留队列及显式恢复后的真实回复。再让重复接收直接交还原回执和当前投影，保留冲突校验及新输入的唤醒语义。同步当前契约，重跑聚焦测试、文档检查并用隔离服务重启和可见页面复核。独立追查取消收尾时车道重定向、执行释放时的唤醒交接，以及队列编辑后的来源原文。尚未取得实证的情况保持待查。首项不改数据库、协议结构、模型策略、Task 调度器或发布配置。

### 编辑原文与项目记忆

- 实测队列版本 13 提交 COPPER-106，14 编辑为含换行的 JADE-582，15 认领，16 准入。消息尾号 vUdMGT 的正文为 JADE-582，界面回答 JADE-582，但同一消息的 project_memory_user_input.literalText 仍是 COPPER-106。项目记忆第 8 版已把旧值写进当前任务。后续会话可以另外检索历史，单看回答不足以判断记忆一致性。
- 复核 project-memory 架构、server/routes/session、inbox 事件投影与准入、Session.persistMessage、ProjectMemory.captureMessageInTransaction 与记忆、服务路由测试。全仓检索 userInputExtra、literalText、用户输入来源键、原文捕获调用。普通、侧栏和 Mission 在入队时记录来源，编辑事件只改正文及预览，导致准入时从 metadata 复制的证据仍是旧正文。其他 Task、命令、直接会话的原文来源各自独立，不能把所有记忆来源一律改成消息渲染文本。
- 在编辑事件投影时仅对既有有效用户来源更新原文，保留 surface 和其余元数据，使用真实编辑正文且保留换行。原始不可变入队行继续负责请求去重，旧编辑事件按相同规则重放，已生成的历史记忆不推断或重写。聚焦路由用例覆盖编辑、移动、立即发送、消息原文和记忆待整理证据。重新启动开发服务后复核保留的暂停条目、重复请求和实际新项目记忆，核对原始项目隔离。未涉及数据库格式、生成器、认证或发布。

- 首版实现通过路由与类型检查，但 docs:check 在 engine/model.ts 构造连接快照时访问尚未初始化的 SessionInbox.View。直接在收件箱导入完整 ProjectMemory 会带入引擎依赖。将现有来源键、校验、构造和编辑收敛到只依赖 zod 的 user-input-provenance 模块，收件箱仅调用来源编辑，记忆服务和其他原文入口共用该实现。移除旧的内联校验和重复解析，重跑原检查和启动验证。

### 第二轮验证结果

- 改前驱动回归稳定复现版本 13 驻留变为 15 且已执行，路由回归重现记忆证据缺少编辑后的第二行。两项修复后，session-inbox-routes、project-memory-input-provenance、session-inbox、inbox-activity、single-agent-and-squad-recovery-stress、session-prompt-idempotency 共 25 项通过。提取来源模块后再跑前四个文件共 10 项通过。后端类型检查、docs:check（362 操作）、check:architecture-index（20 文档）通过。
- 修前的同项目新会话回答 COPPER-106。重启前把北区另一条排队消息从 ALMOND-730 改为 IRIS-824，保留暂停。重启后向已完成和暂停条目分别重发原始请求，返回去重位置 -1 和 0，均维持版本 18、暂停一项、会话 20 条消息。在线页面保持 Paused，主动点击 Resume all 后只认领一次，消息正文和记忆来源保留相同的换行及 IRIS-824。项目记忆第 11 版和另开新会话的相同问题均得到 IRIS-824。
- 来源模块提取后再次重启并核实模型，命令执行时排入 32 毫米并更正为 48 毫米，经立即发送转入下一步。实际事件依次为入队、编辑、提升、认领、准入，消息正文和来源原文含相同换行，最终回复包含命令正常退出的输出及 48 毫米，绑定两条输入，项目记忆第 14 版记录了 48。该时点 23 条助手记录均来自 openai/gpt-6.2-sol。待查界面仍将用户输入中的单换行压成空格，另有取消窗口的投递顺序待验证。

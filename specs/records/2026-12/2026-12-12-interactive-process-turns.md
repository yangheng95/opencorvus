# 交互进程跨轮继续与 Unicode 输出完整性

## Recall

用户要求本人持续分批迭代：先读代码、根因与影响分析、落盘规格，再实现、可见真实网页交互和原图人工复核、聚焦正向检查、获授权的准确 openai/gpt-6.1-sol 全流式真实任务、清晰提交、fresh fetch/普通 merge/正常 push；不使用子 agent、新聊天、分支或工作树。仅使用可见应用内浏览器 2，不操作原生桌面窗口，不运行任何 UI（User Interface，用户界面）自动化测试。既有完整 auth.json/models.json 成对使用已获授权，不限请求；内容不进入 prompt、日志、规格或提交。inbox-runner.ts 保持不动。

上一轮为实际进展：13 个已审查提交正常推送至 b5dd6e9a0，原 54664→7fad57/0，所有 pre-push hook 成功；独立 fetch/ls-remote/祖先核对原 87650→e9ecd0/0，远端精确为该来源，自己的八个关键提交均已在上游。171 项原用户删除保留。本批起始状态与暂存区已保存于私有 opencorvus-iteration-20261212-interactive-process-turns；继续核对时 HEAD 0e94a09d8、227 条工作区状态、暂存区为空。后续并行提交及未提交内容不能混入本批。

当前唯一保护清单为上一批 delivery-protected-manifest.json：65 数据库源/3 档案/3313 规范消息，全部永久只读；禁止重开、绑定、克隆、迁移或重新冻结任何旧运行态/项目/页面。仅复用已核验代码、公开输入/输出和静态资产。上批私有 tools/bun.exe 为现有安装同一二进制，实际 1.4.3+c6da4a4d3；用户目录 bun.exe 缺失，来源未知，后续命令显式使用该工具目录，不改用户或系统 PATH。

已读：Step07b-1 交互输入规格、Step07b-2 edit/write 收敛 Recall 和实际 40 路径差异、对话披露 UI 规格与实际组件差异，当前 03-control/04-extensions 的 Session/进程所有权合同；background-registry 全部 register/list/find/read/input/stop/dispose、ProcessTool schema/生产调用、Bash 的原生 spawn/stdin/回执/输出累积、Session 删除清理入口、已有真实后台命令检查及输出 UTF 原语。全仓生产 Registry 调用仅 BashTool、ProcessTool 和 Session 删除清理，测试等合计 35 个引用。已保存六个相关文件原件与完整工作区差异。

重要现状：registry 与 Bash 有其它修改者的未提交内容，包括 private export 收敛、stopEntry 去重和 wait timer unref；必须原样保留，不借本批接手或改写生命周期修复。当前活动编辑工具已收敛 edit/write；新运行验收不得恢复 apply_patch，也不得拿历史只读 Tool 回放当成当前工具提供证明。

验收指标：真实 Work 跨三个用户轮次操控同一交互进程，原进程接受中文/emoji 输入、真实 EOF（End Of File，流结束）后正常结算，文件与实际输入独立核算；明确字符游标与字节计数、分页及环形保留的正确输出，覆盖真实 Bash→Registry→ProcessTool 路径；当前对话 UI 的折叠/展开、焦点、来源与文件交接通过真实页面/原图复核。先取得基线事实，再据证实施；不把模型自述、工具标题或旧测试计划当作通过。

## 根因与影响分析

### 输出数据与计量

Registry 把 append 的 text.length 加入 totalBytes，并把 buffer.length、bufferStartOffset 投影为 retainedBytes/droppedBytes；read/input/stop 又用这些数值作为游标。静态代码足以证明这些名称中的“字节”实际是 JavaScript 字符串的 UTF-16（Unicode Transformation Format 16-bit，16 位 Unicode 转换格式）代码单元数；中文/emoji 的实际偏差尚需新实例给出数值证据。Bash 的 ShellOutputAccumulator 已按原始流统计字节并流式解码，因此两个真实 Tool 回执可能互相矛盾。已有后台测试主要输出 ASCII（American Standard Code for Information Interchange，美国信息交换标准代码），不能发现此问题。

公开 ProcessTool.cursor 明确是 Character offset，max_chars 也是字符预算；它不是字节游标，不能为了修正统计擅自改成字节协议。另一个独立风险是 readOutput 的 String.slice 和环形前缀裁剪可能正好截开 emoji 的 UTF-16 surrogate pair（代理对），使单次真实 Tool 输出含半个字符。具体边界结果待真实路径基线确认，不把合理推测写成已复现。

影响覆盖 process list/output/input/stop 的 snapshot、回执 nextCursor/截断提示，以及 Bash 首批输出和后续增量的一致性。唯一 Registry 由所有普通 Chat/Work 与 Task/Mission 调用共享，按 Session 身份查询；Session 删除复用现有 dispose。现阶段没有调度、唤醒、队列或终态异常证据。若跨轮或清理出现异常，立即按共因审计全部生产入口、Chat/Work/Task/Mission 执行轮次、正常/终态、重试/重启、串并行和多项目隔离，不能以单例或 ASCII 测试通过排除。

参考 [String.length 的代码单元定义](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/String/length) 和 [Buffer.byteLength 的编码字节定义](https://nodejs.org/api/buffer.html#static-method-bufferbytelengthstring-encoding)。保留成熟 ShellOutputAccumulator 与现有 UTF-8（Unicode Transformation Format 8-bit，8 位 Unicode 转换格式）解码原语；现有 decodeUtf8Prefix 处理字节预算，不能直接替换字符预算的分页而改协议。

### 跨轮交互与界面

Step07b-1 的代码和本机真实工具检查证明 stdin（standard input，标准输入）可写、EOF 可结算，但其规格结尾仍只有验证计划，没有真实模型跨用户轮次的证明。Registry 为进程内唯一事实源，Session 删除才调用 disposeSession；普通回复结束是否保留原交互进程，须以新开发实例中的实际运行身份、Tool 回执及后续输入证明。不能仅因 Map 的存活方式就宣称已达到。

相关 UI 规格列出三份自动化测试。实际读取确认 turn-process-fold 测试折叠展示分组，card-message-run 测试卡片分组身份投影，subagent-session-rows 测试展示行/图标/文案；按 AGENTS.md 第四节，删除这三份而不运行。仅第三份引用的 timeline-order fixture 有四个消费者，尚无证据它只服务这三份，故保留共享 fixture；没有专用浏览器 fixture/baseline/脚本需要保留。删除不改变生产折叠或消息身份逻辑，使用真实页面与规范 Message/Part 前后核对补足当前实际验收，不新增渲染/DOM/源码文案/快照/像素测试。

## 唯一实施方案

先启动新的隔离开发实例 /ui，使用正式 Node 界面构建并保持可见浏览器，完成真实输入和初始工具路径检查。若静态问题获得真实证据，Registry 保留字符游标与既有字符预算，将保留字符串、起始字符游标作为当前输出唯一来源，另记录不可从已丢弃正文重建的累计丢弃字节数；总字节数由丢弃字节与当前保留正文实际编码长度推导。删除误名且可推导的 totalBytes 计数，避免再建立重复总量事实源。分页/丢弃边界保留完整代理对，返回游标仍是原字符位置；显式落在代理对内部的字符游标从该完整字符起读取，并正常前进。

没有新配置面、包依赖、模型路由、宿主工作流 gate（流程门）、队列、重放或 fallback（后备路径）。生命周期、权限、进程 ID 所有权、正常停止、预算常量和其它修改者的 stopEntry 等内容不变。对保留文本计算编码长度存在有界扫描成本，需用实际长输出观察，不声称已验证全量吞吐。

聚焦非 UI 正向检查通过真实 BashTool/ProcessTool/原生子进程验证：中文/emoji 的准确字节与字符游标；max_chars 边界两次拼接的明确完整正文；超出既有环形预算后的精确保留后缀、丢弃字节和最终游标。仅以明确输出、状态和回执为断言，不使用“未发生/不包含”为核心的测试，不把局部检查当成模型端到端。若需要新的共享边界 helper，仅在两个裁剪点的重复已证实后局部提取。

新模型任务使用公开交互账本程序、输入原件和两个独立项目；真实用户先启动空进程，再追加行/修订，最后 EOF、核对并以当前 edit/write 完成交接文件和真实附件。检验原 PID/process_id/run identity、实际 stdin 帧、文件原件和独立金额、完整规范工具输出与下载字节，不使用可变源码摘要或自算摘要作为通过门槛。最终准确模型、streaming、HTTP 终态、逻辑请求与自然消息链分别核对。遇到产品或工具故障先查根因、更新本规格再改，原验收必须重跑。

本修改没有数据库 schema（结构）、持久格式、公共路由或版本升级，不需数据库迁移，也不改写历史规范消息和旧 Process 元数据。它不宣称进程跨应用重启恢复或新的 Mission 业务能力。所有真实新源正常停止、实际 join、成对凭据退役核对后仅冻结一次，扩展保护清单。每批精确提交、普通上游合并、审查全部待推集合和正常 push；保留并行暂存及用户删除，不发布版本/标签/PR（Pull Request，拉取请求）。

## 实际执行

已删除上述三份已确认的 UI 自动化测试，未运行它们。新开发实例使用正式 Node 界面构建，可见 IAB（In-App Browser，应用内浏览器）2/tab93；第一轮真实请求已从 Bash 原始输出确认 READY，账本 runID 8a653246-712f-4d8b-9536-8404d6689aee、Node PID 51652、shell PID 44628、process_id bg_mxjeeyqq_2c34f4。独立 q 项目的真实读取已回报南区独立项目/77777，回到原 Work 后第二轮输入已提交；跨轮完成及 EOF 尚待事实验证。

非 UI 检查首次直接运行绕过了仓库 prepareTestProcessSupervisor，前两项被 Windows 原生监督器冷构建打断，不能当产品结论；第三项已进入真实工具路径复现环形裁剪破坏 emoji。改走现有 script/run-tests.ts 并补齐 read 工具的真实输出恢复上下文后，原 27687→503db3/1 已实际 join：0 pass/3 fail/5 assertions，26.49 秒；物理输出收敛为 true。三项分别实测 UTF-8 正文 21 字节被报为 11、分页返回 255 个 a 后半个 emoji、环形保留正文以半个 emoji 开头。新检查器准备步骤解决冷构建问题，没有改生产代码或延长用例预算。

再次完整审查发现 stop 的末尾 8192 字符 slice 也有同一代理对边界问题，属于本数据裁剪根因的第三调用点；实施需一并使用相同边界判断，在预算内返回完整后缀，并补真实 stop 正向输出检查。保留字符游标、既有预算与并行生命周期修改；不新增生命周期逻辑。

基线真实三轮和独立项目读取已完成：READY→三条 ACK→FINAL 的同一 runID/PID/process_id，三次金额 2500/4825/7325，EOF 后自然退出 0。read/edit/read/附件走当前真实工具，准确审批替换、相对 CSV 链接、459 字节报告与 91 字节 CSV 的实际 HTTP（Hypertext Transfer Protocol，超文本传输协议）下载均一致；另一部门及程序/输入原件逐字节保留。1530 字节账本输出被现状 snapshot 误报 1442，字符游标为 1442。11 张原始 JPG（Joint Photographic Experts Group，联合图像专家组图像格式）已人工查看，包括真实 edit 差异、报告来源、相对 CSV 和返回焦点；网页操作前后 message/part/tool-request/tool-outcome 完整行相等。

原实例 90326→dd3597/0 正常 join，成对凭据副本退役、源 auth/models 字节相等；30 个准确 Sol 流式 HTTP200 reader 全部结束，25 个逻辑活动 done，失败/中止/重试均为 0。基线仅冻结一次（102 表/306 文件/603 trace/30 消息），tab93 与运行根永久只读；保护清单扩为 66 数据库源/3 档案/3343 消息，完整只读复核正在执行。

Registry 已按方案修复 UTF-8 字节统计与三个代理对裁剪点；未改游标协议、生命周期或并行 stopEntry/private export/timer 修改。聚焦正式运行器原 32940→742b32/0：Unicode 四项 4 pass/18 assertions，既有真实后台回执与交互 9 pass/61 assertions，共 13 pass/79 assertions。stop 检查最初漏计公开回执的 Recent output tail 前缀，已按真实 Tool 契约修正；截断正文仍在原失败输出中可见。未把检查器格式错误当作产品缺陷。

候选实例是全新项目/数据库/凭据副本，复用已实际 join 的正式 Node 静态界面构建，没有复用旧运行态。可见 IAB2/tab94、64002 端口；Provider 凭据可用、模型目录投影与实际请求准确 gpt-6.1-sol/streaming 均在第一条业务请求前验证。三轮复验进行中，尚不宣称候选端到端完成。

## 最终验证与交付范围

候选三轮及独立项目读取已全部完成。同一 bg_mxjf2oh0_acb707、runID e25bab6e-2997-4a8d-88ec-db0b83e909e2、Node PID 28192、shell PID 31844 接收三次真实 put 输入和最终 EOF，事件顺序 READY/ACK/ACK/ACK/FINAL，原合计 4825、修订合计 7325。真实正文 1530 字节、snapshot.outputBytes/retainedBytes 均为 1530，字符游标仍为 1442。逐字节核对输入/程序/另一部门文件；公开审批改动与原报告恰为一次文字替换，459 字节报告及 91 字节 CSV 下载与最终文件原件相等。

独立检查器第一次错误地假定每个 process action 都有 process_id，第二次正则漏掉紧接 <content> 的第一行；两次均为检查器格式假设错误。修复后原真实记录通过，没有修改项目数据或重做模型请求。检查器也按公开任务支持 edit/write、重复读取与两份最终附件身份，不以固定模型调用次数作为功能标准。

候选 12 张、基线 11 张原始截图均已人工查看；候选第 07 张是加载中观察，第 08 张明确显示加载后的报告，不把加载画面当通过。实际展开/收起过程、核对真实 edit 差异、打开报告、相对 CSV、返回及焦点、最终交付均通过。浏览器操作前后 32 条规范消息及完整 part/tool-request/tool-outcome 行相等；基线相同核对为 30 条。没有运行或新增 UI 自动化测试。

候选原 93301→af5b04/0 正常 join，32 个准确 Sol 流式 HTTP200 reader 全部结束，27 个逻辑活动 done，失败/中止/重试均为 0。成对凭据副本退役且源字节相等；只冻结一次（102 表/306 文件/624 trace/32 消息），原 27694→212285/0 只读复核通过。tab94/候选运行根永久只读。原 74146→8c59a8/0 已完整复核前 66 数据库源/3 档案/3343 消息；加入候选后最终唯一保护清单 delivery-protected-manifest.json 为 67 源/3 档案/3375 消息。

聚焦验证命令为 packages/opencorvus 下 `bun script/run-tests.ts test/background-output-unicode.test.ts test/background-command-receipt.test.ts`（13 pass/79 assertions）及 `bun run typecheck`（原 32969→58f0e4/0），根目录 `bun run docs:check` 直接完成 8f99fe/0。正式 Node UI 原构建 36147→792d4d/0，候选没有界面代码变化，复用该已核验静态构建。对待推并行提交 bf47ef822 的授权来源、11 路径差异、公开扩展生命周期已审查；额外通过两个真实 Plugin/InstanceBootstrap 装配契约（原 9019→9b5b5a/0，2 pass/9 assertions）和现有真实 ExtensionHost 注册、hook 输出、重载、部分失败清理后恢复、重复服务明确错误、逆序释放及错误 Profile 契约（9007d0/0）。这些检查用于待推集合核对，不声称完成整个 Step14 计划。

实现独立提交 46dfe81c6，仅包含 Unicode 输出修复、聚焦正向检查、三份违规 UI 自动化测试删除及本规格。Registry 的 private export、stopEntry、timer unref 等并行生命周期差异和 Bash 内容保留原样，暂存投影只取本批数据修复；没有修改 inbox-runner.ts 或混入用户既有删除。Git 暂存投影初次 patch 检查因 Windows 换行拒绝，未写入索引；随后从已保存差异精确构造本批投影并复核，未覆盖工作区。

公开复核包：[interactive-process-turns-review.zip](../../artifacts/2026-12-12-interactive-process-turns-review.zip)，49 项/23 张原图/1,571,248 字节，包含公开输入、原始业务 Tool 回执、实际报告/CSV/事件、聚焦日志与正常 join、脱敏汇总；不含凭据、数据库或 Provider 请求载荷。当前正确性证据覆盖真实字符边界与有界保留输出，不宣称完整 grapheme cluster（用户可见字素簇）分页或全量吞吐基准。最终使用 fresh fetch、普通 upstream merge、完整待推集合审查、必要 hook 与正常 push；远端结果以实际 Git 回执为准，不创建 Release/tag/PR。

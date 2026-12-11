# 共享模块迁移、Task 测试与上游同步收敛

## Recall

用户要求本人持续迭代，不使用子 agent；先调查、影响分析和规格，再修复、正向检查、可见应用内浏览器中的真实交互与原图复核、准确 openai/gpt-6.1-sol 全流式真实任务验收，完成清晰提交、上游普通合并及正常推送。用户本轮明确授权：“授权接手审查并收敛”阻塞合并的模块迁移、Task 测试和规格索引。不得改动或暂存 inbox-runner.ts，不得覆盖其余工作，不创建分支、工作树，不 stash、rebase、强推或绕过 hook。

恢复后重读文件导航反馈规格 Recall。当前自己的文件导航反馈提交为 8d966e71d；另外两笔已提交的 Harness 与提示词工作为 ff70e15c2、cb38b4caf。本轮 fetch 后普通 merge 原执行 4713 最终 45b0fe/1，明确列出 21 个未提交路径而拒绝，未进入冲突合并。不能把“修改者已提交”当作这些路径已入库的证据。起始 HEAD cb38b4caf，暂存区为空；全部状态、涉及文件原件及原始 patch 保存在私有 opencorvus-iteration-20261212-upstream-convergence，不包含进本规格或提交。

已读当前 02-data、03-control、task-control-plane 与最新 TaskPlan/ContinuousGoal 规格、模块拓扑检查器、五份旧定义和新定义、30 个仅修改 import 的调用点差异、artifact-provenance-facts 的两个函数及全仓调用搜索、Mission Task duplex snapshot 的事实输入和期望、上游文件增删清单、两个共享索引的全部差异及链接集合。检索不存在的 duplex-snapshot 源码猜测路径已纠正为 rg 文件清单；该工具错误不当作产品缺陷。

验收指标：共享定义仅留一个实现，迁移保留实际契约；Task 测试以当前事实投影验证明确结果；索引保留全部有效链接；三个逻辑范围独立可审查；普通 merge 后审查全部待推提交，运行所涉聚焦正向契约、类型/文档/模块检查及必要真实 GUI/Provider 任务，正常 push 并独立核对远端。未完成检查必须明确记为待验，不能以计划冒充通过。

## 现象、根因与影响

1. 五组定义从 analyst/orchestrator 移到 engine。旧工作文件已删除，新文件尚未跟踪，调用点已改新路径；这些未提交改动与上游交叠，因此 Git 正常保护拒绝合并。定义位于高层功能目录，却由 engine、storage 等基础持久化边界引用；迁移把共享事实定义归于 engine。这里证明的是依赖归属和交付不完整，尚无证据认定为调度故障或运行时死锁。
2. types、relational-integrity、control-message-identity、event 的规范文本与 HEAD 旧实现相同，relational-integrity 仅改同目录类型 import。decision-tool-names 仅把既有 engine/agent-coordination-decision import 移到顶部并改成相对路径；没有新判定、重试或协议。30 个引用路径差异均只包含 import。旧版本功能不应作为兼容层留在旧位置。
3. artifact-provenance-facts 两个函数只去掉 export，保留实现与内部调用。当前及上游全仓搜索都只有该文件内部使用，没有包级公共导出、路由或 SDK（Software Development Kit，软件开发工具包）调用方。该调整收紧内部接口，不删除事实读取能力；若合并后出现新增真实调用方，必须重新审查而非猜测。
4. Mission duplex 测试尚混用 task.completed、execution_epoch、lifecycle_status/time_completed 与新的 task.settled/activity_status 契约。现有工作改动用精确 task_id 和 {taskID, summary} 事实验证 inactive 投影。它是需要与上游 Task 无状态化一起验证的测试调整，不能提前宣称当前旧实现已通过，也不通过保留旧业务终态协议来迁就测试。
5. 索引看似丢失的导出记录实际移动至末尾。按链接多重集合比较，根索引无增删，月索引原增两个存在记录的链接；进一步核对 Git 发现游戏规格尚未跟踪，不能因本机存在就认为提交可复现。本批去掉月索引这条新断链，保留其规格原件及已跟踪的另一条新增链接、其它排序和空行，并补入本规格链接。不把顺序差异误报为数据丢失，不将游戏交付混入本批。暂存首次因 specs 忽略规则退出，已核对留下的均是授权范围后按精确路径 force-add 文档；未绕过任何 hook。

公共 API（Application Programming Interface，应用程序接口）、错误响应、配置、流式 Provider 请求、规范消息、文件内容、数据库 schema（结构）及持久数据格式均不因纯迁移而改变，故本迁移不需要数据迁移。上游本身的数据演进必须遵循其版本化自动迁移，不重写已发布迁移，不操作任何已退役数据库。最新保护清单为文件导航批的 64 数据库源、3 档案、3292 规范消息，全部永久只读。

原 171 项用户删除保留其删除意图；本次明确审查的五个旧定义属于真实重命名交付，不能再把固定的未提交 D 数量当作验收门槛。风险主要是漏迁调用点、合并把新定义与上游同一语义修改分离、过期测试依赖旧终态，以及索引遗漏。分别用全仓引用审查、重命名内容审查和逐冲突语义合并、聚焦正向投影测试、真实链接检查处理。

若验收发现任何调度、唤醒、队列、恢复、并发或终态收敛异常，立即按共享机制横审全部 Chat/Work/Task/Mission 执行轮次、正常/终态、重试/重启、串并行和项目隔离，不以单个任务通过排除共因。当前没有这类运行异常证据。

## 实施与验证顺序

先保存和审查精确差异，收录五个重命名、全部对应 import、规格与两个已审查索引；两个私有 helper export 调整及 Task 测试分别提交。不得带入其它 Harness、系统工具、发布、图标或用户删除改动。提交前核对暂存集合与当前文件，遇到并行暂存变化立即核对，不删除他人锁。

随后 fresh fetch、普通 merge；优先使上游当前契约与新物理路径自然收敛，已被上游删除的调用方不为迁移而复活。冲突逐项基于三方内容解决并保留有效实现。保持用户可见应用内浏览器，聚焦运行真实 GoalWorkload 规范收据/关系完整性、共享决策结果与 Mission 快照投影检查；按需要删除触及的过期负向或 UI（User Interface，用户界面）自动化测试，不运行 UI 自动化。模块检查使用当前脚本；类型、文档和最终 hook 如实记录实际进程退出结果。

合并后新建隔离开发服务 /ui 和新项目，以配对 auth.json/models.json 核对目标模型并进行准确 Sol 流式业务任务、页面交互与截图人工复核。不能重开或绑定旧退役运行态。正常停止并 join 原服务、核对成对凭据、冻结新源一次后扩展保护清单。全部待推提交必须属于已授权且已验证交付，正常推送；不创建 Release、标签或拉取请求。

## 实际结果

已分三范围提交 e63025c99、56f40fc60、96deb4307。第二次 fetch 获得 b4744edc38；普通 merge 进入 9 个可解释冲突。四个源码文本冲突分别是迁移路径与上游相同 import 重叠、store 的新 Task observation/stop-fence 替换旧 status、ingress 的独立 Instance 归属 import，以及 agent 删除 TerminalConversationAuthority 的 import。保留上游当前语义并使用迁移后的唯一路径，不恢复旧状态读取。

另外三个 modify/delete 是上游已删除的 terminal-conversation-authority、task-root-status-input 和 no-action-tool.test，当前本地只改其 import。全仓剩余引用仅在这三个旧文件自身和 agent 冲突内；解析 agent 后随上游删除，不保留兼容实现或过期测试。两个索引冲突中的上游导出/排查链接在本地合并结果其它位置已存在；保留本地新增 TaskPlan 记录，逐项确认链接仍保留，避免重复追加。原冲突文件已精确保存供审查。

合并完成为 cf0771b7b。收尾期间观察到另一项 process 规格链接进入两个工作区索引，已原样留在工作区，使用正常局部暂存只提交本批索引内容。锁阻塞最初被错误归因为其它修改者持锁；随后两次系统查询没有 Git 进程，零字节锁最后写入时间为 2026-12-12 02:24:04+08，02:28:52+08 仍未变化，故精确移至私有备份而不改索引。持锁者历史身份未知，不能宣称已证实并发持锁。原 171 个用户删除路径均未重现，inbox-runner.ts 与 overlay 工作区差异均为空。

官方 Node 构建原 68677→cd9c03/0；后端类型原 74379→eedcfe/0；文档原 40985b/0；提交树模块检查原 46595→b04170/0。新空开发服务已通过原图人工首屏复核，精确 Sol 流式预检凭据 usable、目录 projected、实际 gpt-6.1-sol；公开业务请求已通过可见 Work 页面真实 Send 提交。首次私有透明代理缺少 network-latency-ms.txt 导致 502，开发源本身 HTTP 200；补齐零延迟配置并重载同一自有页面后恢复。此为验收工具初始化遗漏，不改产品、不以失败页当作视觉验收。

聚焦契约原 37305→0d8e7d/1：GoalWorkload 规范收据、真实 GoalGraph 发布及共享决策结果共六项通过；Task 快照在写入协议事件时被 protocol_event_payload_envelope_shape 拒绝，未进入快照读取。根因是本次接手的测试修订在 payload 再次写入 taskID，而当前 ProtocolStore/数据库规定 Task 身份仅在 aggregate tuple 中存储；EngineProtocol 正常生产路径显式删除 payload.taskID，另一 Mission 快照测试也仅保存 summary。上次只调整事件名和期望，遗漏现有协议 envelope 约束，故不是模型行为或生产调度收敛异常。全仓检查同语义定义和 TaskSettled 生产 writer 后，修正本测试输入为单一外层 Task 身份、summary payload，并正向验证返回事件身份/正文及 inactive 快照；不放松约束、不改生产、schema、迁移或旧路径。测试名同步使用 activity 语义，随后重跑这个失败的精确用例。其余检查与真实验收待补，不宣称已推送。

修正后的精确 Task 用例原 18299→bf3f76/0，1 通过、7 断言；连同前次六项已通过目标，共七个正向目标通过，保留首次失败及后续修正证据。模块检查实际捕获树为 7134f60116d7（1193 模块、6307 运行依赖边、5 clean imports），不能误写成启动前的 cf0771b7b：另一已授权 Harness Step07b-1 提交在此期间完成，范围为 process/stdin 及对应测试和规格。其 Recall 明确用户要求，仍需核验其后台命令正向契约，未把其“验证计划”当成通过记录。

本批真实任务沿用公开 source/报告/CSV，并独立核算金额及实际下载字节。复用 checker 时发现上一批要求最终答复精确包含 `TOTAL_CENTS=10000; REVISION=final` 的断言；本次自然任务没有这个答复格式约束，故删除该无关短语要求。保留真实规范 Tool before/after、原件与其它部门文件字节、初末读取、CSV 数值、最终文件、HTTP 发布下载与真实回复链接、保存比较和准确流式模型检查，不把文案吻合作为任务通过条件。

真实业务首次 checker 原 a147d0/1 停在全文复读识别：当前 read.ts 明确只把前 20 行放进 metadata.preview，实际规范 Tool output 则包含全部 43 行（offset=1、lines=totalLines=43、truncated=false），最后一行保留原相对链接。旧 checker 只适用于不足 20 行的上一批报告，错误把预览当作完整 Tool 结果。修复私有 checker：按公开 read 原生编号正文契约逐行核对完整初/末原文、连续行号和完整读取元数据，保留读取发生在实际修改前/后的时间顺序；数值字段独立核算，删除当前任务未要求的特定 revision 单词，不弱化文件、金额、下载、消息和实际模型验证。真实交接新增一条 compaction assistant，但所有 assistant 仍归属于原真实用户 Message，规范历史保留且末条 work 已 stop。

其它授权待推提交 7134f6011 的 process 契约原 59779→d265e4/1：8 项通过，包含真实交互 stdin（标准输入）/EOF（End Of File，流结束）、Conversation/Task 退出 0/7、原 lease/abort 物理结算及双项目并行精确清理；仅 live snapshot 测试把 BACKGROUND_READY 首字节强制放进初次回执而失败。共享 BashTool 明确以 min(timeout, BASH_BACKGROUND_READINESS_MAX_MS=1500) 为有界观察窗，窗口结束即可返回活进程，不承诺已有输出；ProcessTool.output 的 wait_ms 是现有等待后续字节入口。初次回执已有精确 running PID/process_id 和 lease 信息，失败发生在正文期望，尚未执行实际后续读取和清理断言；不能把它当作调度/lease 收敛异常，也不以“偶发”忽略。

已横向检索共享 Bash register、Process output/input 唯一生产入口与 Session/Task 上下文、回执/物理结算路径，未新增第二队列、恢复路径或项目状态。测试修复只通过既有 bashOutputObserver 记录返回时实际首批输出，与回执正文/字节数正向核对，再通过真实 process.output(wait_ms=15000) 等待并核对 READY 及原活进程身份，最后仍精确清理该 PID。现有测试已覆盖串行 Conversation/Task、终态、abort/lease 和并行项目；本问题不涉及生产重试/重启路径，也没有该路径发生异常的运行证据，不冒称已额外验收它。实施前该测试原件/完整 diff 已保存；不改生产 1500ms 策略、不延长所有任务等待、不扩大到其它后台流程。

live snapshot 精确重跑原 95607→009164/0，1 通过/6 断言，真实后续输出和原 PID 清理都成功；原来通过的另外八项保留原执行证据。业务 checker 修正后原 172465/0：19 条业务规范消息、16 个 Tool、21 次准确 gpt-6.1-sol 流式 HTTP 200/EOF（包含预检），总额 9750→10000、六区 [1250,1250,1500,1750,2000,2250]、两个 Tool 原始比较及两个保存比较、两个最终附件下载字节一致。报告 1733 字节、CSV 67 字节。新的公开 JSON 输入实际 749 字节（复制文本时形成 CRLF 行尾，数据不变，与该新项目原件逐字节一致；未修改上一批 748 字节原件），其它部门 CSV 原字节保持。

真实 IAB（In-App Browser，应用内浏览器）2/tab92 保持可见，仅进行网页操作，12 张原始 JPG 已逐张人工查看：完成答复/金额表、来源打开报告、12 行逐项与六区汇总、相对链接进入 reports/data 文件、返回恢复报告原链接焦点、透明代理真实 3000ms 传输延迟下 Reload→链接得到忙碌反馈、零延迟恢复后的就绪重试提示、显式重试进入正确 CSV 且反馈消退。一次 Back 浏览器操作超时后重绑同页检查发现仍是 CSV，按新状态重试后成功；未把超时尝试冒充返回通过，也未重启用户窗口或服务。透明代理只转发原字节与真实升级连接，不模拟产品响应。

页面前后通过真实 export API 比较全部 19 条业务 Message/Part，完全相等。正常请求停止后原开发进程 87506→4ec241/0、透明传输 41441→6e90a1/0 均实际 join。21 个物理流全部完整结束，19 个逻辑 Provider activity 均 done，failed/aborted/retry 均为 0；成对凭据副本已退役，原 auth/models 字节均一致。原冻结命令 5612→7b1a49/0，只冻结该新源一次；后续仅只读核对。保护清单、可审查档案及正常 push 结果待补，当前不宣称已推送。

原保护核对 84139→065a85/0，完整保留 64 源/3 档案/3292 消息；扩展核对原 31662→01a3ef/0，当前唯一清单为 65 源/3 档案/3313 消息。新源 101 表、289 文件、554 trace、21 规范消息（含两条预检），全部冻结且永久只读。公开复核 ZIP 原 11f0ac/0，54 条目、12 张原始 JPG、1405713 字节，实际 CRC 与精确条目集合通过；只含公开输入/输出、脱敏概要与 checker/验证结果，排除凭据、模型目录、数据库、规范全文和原 Provider traces。

另一轮索引失败后不再依据“系统里有 Git 进程”推断这个锁有持有者。按 Microsoft [RmRegisterResources](https://learn.microsoft.com/en-us/windows/win32/api/restartmanager/nf-restartmanager-rmregisterresources) / [RmGetList](https://learn.microsoft.com/en-us/windows/win32/api/restartmanager/nf-restartmanager-rmgetlist) 对精确 index.lock 做资源使用者查询，450a6e/0 返回 0 个使用者、锁 0 字节且已稳定 173 秒；再次核对同一 mtime 后移到第二份私有备份，提交正常完成为 0c694b53e。未终止任何 Git 或用户进程，残留原因未知。随后远端出现 6aa7fc579，第一次 merge 的内部索引保存失败，保留现场；重试普通 merge 原 67010→6e2c85/0 为 c307d7889，仅合并已在本地包含的上游历史，无新增文件语义变化，不使用 stash/rebase/强推。

完整待推集合另出现已授权发布维护提交 5c14cf9bc，涉及可移植 authoring 投影与 QuickJS（独立 JavaScript 虚拟机）结果契约。已读实际 diff 和原发布规格的用户要求及实际验证，追加其精确正向文件检查。首次启动未运行任何测试：Python WinError2 表明 bun 命令不再存在；实际 ~/.bun/bin 仅剩已安装的 bunx.exe，删除原因未知，不误报权限、产品或测试失败。按官方 [单一可执行文件说明](https://bun.com/docs/installation) 与 [1.4.3 发布身份](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.3)，复制现有安装的同一二进制到本批私有 tools/bun.exe；实际 --revision 为 1.4.3+c6da4a4d3，与前述验收版本相同。只给本批检查和 hook 进程设置 PATH，不改用户安装、系统 PATH、版本约束或安全配置，再重跑原检查。

工具链恢复后原 55561→b3c4b7/0，portable-expert-squad-template 与 run-script-result-integrity 两文件共 17 通过/69 断言，包含真实 QuickJS 完整结果、宿主桥读取、内存/超时/取消显式错误与 100 次真实读调用预算。最终新增索引后的文档检查原 9e1f40/0。档案与三个索引局部暂存、只提交本批 5 路径为 5d7f570f1；全部有效链接与其它索引差异保留。

提交后两份测试又出现其它修改者的独立差异：background 的四种已退出回执等待、Mission 的旧 reconciliation 夹具 Task observation 对齐；本批已提交的 live observer 和 payload envelope 区域未变。保留新差异，不代为暂存，不把文件整体仍为 M 误报为本批漏提交。三个索引同样保留后续并行内容。最终正常 push/hook 与远端祖先核对在私有交付 receipt 中记录；此时尚未执行 push，不预写通过结论。

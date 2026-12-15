# Harness 十二项复核与目标指令一致性

## Recall

- 用户要求「先按 P0、P1、P2 落实本轮评审的 12 项，再主动进入后续轮次」「把重框架按照可靠的等价的轻框架实施，积极做减法」。持续复现、修复、复审，每轮聚焦验证并单独提交、同步上游。按 [原评审与回验](2026-12-14-harness-semantic-contracts.md) 首批分组核对当前基线，沿后续路径推进，不重复移植已经提交的实现。
- 起点 main b8c67a217，起初领先四笔，调查期间上游已同步。保留并行的技能、工具说明、架构与其他记录、视频和图片删除等差异。独立工作，未委托。只用隔离项目、真实文件和数据库、本机受控流式请求，不用商业模型凭据，不涉及产品界面、版本、发布或数据迁移。
- 已读 AGENTS.md、03-control、04-extensions、06-provider 相关契约，12 月 14 日行为一致性首批及第 3、23、24、128、129 轮，round7、round15 记录、工具预览与脚本证据、文本分页、Markdown 引用、工具结果物化、受控流式服务、持久化与回放测试。全仓检索 InstructionPrompt、observedFiles、instructionStart、carriesFileInstructions、loaded、continuousGoalSystem 及同语义调用。对照 [Codex 的目录指令层次](https://developers.openai.com/codex/guides/agents-md/)、[模型与工具的循环](https://openai.com/index/unrolling-the-codex-agent-loop/) 和 [DeepSeek Harness 工具管道](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/tools)，以真实工具交付和下一次请求判定，保留本仓库的规则顺序与引用语义。

## 复核次序

- P0（最高优先级）1 分页进展与停滞、2 目录指令与压缩、3 脚本和直接调用共享开关、4 目标状态和角色。初验 session-repeated-tool-call-loop、run-script-result-integrity、harness-convergence-intuitiveness-overhaul 聚焦 8 项 101 断言通过，continuous-goal 预算、取消、暂停恢复、系统段 4 项 34 断言通过。继续核对指令自读和子会话。
- P1（次高优先级）5 搜索精确匹配及跨轮额度、6 易变系统段与工具回执、7 编辑工具选择与修订、8 后台委派与隔离。P2（后续优先级）9 精简档案工具指引、10 角色验证、11 工具元数据与预算、12 主循环业务边界。原记录将末四项合写，按其实施内容拆分回验。再沿每批暴露的问题继续。

## 第一轮方案，目录指令自身与引用

- 用户读取嵌套规则文件的一页、只保存附件或批量同时读取规则与源文件时，模型可能漏掉页外规则和被引用规则。全读规则文件也可能只得到引用名。直接触发点是 read 以文件路径报告所有观察，InstructionPrompt.resolve 对直接读取的全部路径提前标为 visited，renderInstructionFile 在展开引用之前返回。旧修复已经保护最终指令段和脚本外层交付，却未区分观察了路径、看到全文和遍历过引用。实际请求与数据库表现待红测确认。
- 先扩展现有真实流式会话用例，比较下一步请求、持久化 completed 工具结果及 loaded。再用隔离文件验证单读、混合批读、列和行续读、快照、全文、引用环和脚本。仅完整展现的正文可免于重复追加，仍须遍历引用。采用读取阶段的逐文件事实，删除按工具名猜测展示范围的分支。复用现有递归、领取和投影，脚本只传观察路径，不传宿主正文给工作线程。真实追加的来源才记入已有回执。
- 调用链包括普通会话、Task、Mission、子会话的同一工具封装。并行读取与重试继续按当前实例和消息领取，历史沿用完成回执，压缩继续保护指令段。无调度、终态、权限策略、数据库格式或公共工具参数修改。风险包括重复正文、引用递归、脚本积存大页面、把同批任一分页误作全批分页。验收使用 packages/opencorvus 的 bun test --timeout 90000 指定文件与用例、bun run typecheck，根目录 bun run docs:check 和 bun run check:architecture-index，提交前核对差异与上游。
- 实施前发现并行工作已覆盖同一问题。复审其差异后采用统一的受保护指令段语义。完整正文也可能随后按历史回执被裁剪，依赖正文替代受保护指令段会丢失该保证，故撤回上面的全文特例计划。未改动这一路代码。并行修改下独立实测分页批读含引用、模型下一步与数据库一致，首次混跑超过用例内 30 秒上限，单文件原样重跑 21.35 秒、29 断言通过。历史回放、并行引用及三类目标子会话和独立计费另 6 项通过。

## 第一轮实施，目标状态和交接工具

- 复读 continuous-goal 架构、12 月 15 日长程实验记录、ceab8ec7d、目标控制器、工具、会话组装、角色和实际流式请求测试。全仓搜索 hasConversationContinuousGoal、inheritedContinuousGoal、continuousGoalPromptContext、panel_wake_mission、get_continuous_goal 及目标更新说明。前次修复让已有目标的会话只在用户明确要求时转交 Mission。现有布尔值涵盖整个未完成阶段，交接段却同时要求直接执行长程工作，与暂停、阻塞及限制新增轮次的目标段冲突。当前消息单独关掉读取工具时，更新声明仍点名要求调用它。实际流式表现待验证。
- 由已有目标段单独表达执行意图，交接段只负责用户要求和确认。保留无目标时的推荐、进行中的直接执行、已受理工作与历史恢复、子代理责任和所有权限。更新工具按实际目标身份和版本说明参数，目标段已有依据真实能力生成的读取指导。无额外开关、重试、调度变化、状态写入、接口或迁移。聚焦真实落盘暂停目标和禁用单一工具后的 Work 请求、Chat 与 Work 交接、原预算及目标控制，检查请求正文、实际工具声明、历史和执行结果。风险是弱化用户明确要求时的转交和修改授权，回归须继续覆盖。

### 可重复结果

- 在 packages/opencorvus 运行 `bun test --timeout 90000 ./test/prompt/capability-bound-assembly.test.ts -t "delivers slim"`。修复前本地流式请求同时包含暂停、直接执行长程工作的命令和只挂载创建及更新的目标工具集。更新描述首句却要求从 get_continuous_goal 取版本。SQLite 中目标保持 user_paused 对应的暂停版本。修复后同一测试确认目标段明确等待授权，交接仅按用户明确要求并保留确认，更新声明使用当前目标标识与版本。
- 连同 execution-authority-tool-surface、continuous-goal、continuous-goal-independent，过滤 `delivers slim|renders Layer 3|applies config.prompt|assigns mutually|directly calls available|projects the complete|continuousGoalSystem|one exact continuation|real HTTP mutation|execution candidates preserve accepted recovery`，共 14 项 148 断言通过。覆盖三种归属的原生工具、真实路由和版本冲突、最后已受理轮次的恢复、精简与 Work 请求和交接。根文档检查 370 项和 20 篇架构索引通过。目录规则的并行实现已见 e0a0900ea。
- 包内 bun run typecheck 通过。下一轮调查提示与用量关联。主循环为同一请求先读目标生成提示，随后读取目标以捕获用量，没有目标时底层还会再查。需要验证真实调用顺序、重试和缺省目标间的变更，区分语义问题与冗余后决定删减边界。

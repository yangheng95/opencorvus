# Harness 观察结果与指令交付复核

## Recall

- 2026-12-15 用户要求「持续迭代挖掘、复现并修复 OpenCorvus Harness 中不直觉、不一致、冗余或影响正确性、效率与可靠性的问题」「先按 P0、P1、P2 落实本轮评审的 12 项」「把重框架按照可靠的等价的轻框架实施，积极做减法」。每轮以代码、持久化和可重复运行证据为依据，调查、落盘、修复、聚焦回归、复审、范围提交、合并上游检查后推送，继续追查新问题，直至用户停止或有真实外部阻塞。
- 对应[首批评审及历史回验](2026-12-14-harness-semantic-contracts.md)及 35dbae54d、461a12364、74f1b54c4。按当前代码复核，已有提交不重复实现。P0 依次为读取进展、目录指令、脚本开关、目标状态。P1 为精确激活与预算、消息角色和结构、编辑器选择、委派隔离。P2 为精简工具指引、按角色验证、统一工具元数据与预算、主循环减法。其后继续从真实执行、上下文和恢复等路径追查。
- 初始 main 为 b8c67a217。遵守 AGENTS.md，保留其他会话的代码、测试、文档、未跟踪文件与删除，不操作用户进程，无委托。测试用隔离项目、真实文件和数据库、本地受控流式服务。未使用外部模型凭据，不涉及产品界面、发布或持久化结构变更。
- 已读当前架构 03-control、04-extensions 的目录规则与脚本交付契约，06-provider、continuous-goal、capability-search-runtime 相关段，12 月 14 日 semantic-contracts 的首批、第三轮、指令快照与流式验收记录。参考 [Codex 分层项目指令](https://developers.openai.com/codex/guides/agents-md/)、[Codex 执行循环](https://openai.com/index/unrolling-the-codex-agent-loop/)和 [DeepSeek Harness 工具结果交付](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/tool-execution-pipeline.zh.md)。以本项目真实可见的工具结果为验收对象。

## 第一轮 P0 复核与计划

1. packages/opencorvus 中对 session-repeated-tool-call-loop、harness-convergence-intuitiveness-overhaul、run-script-result-integrity、continuous-goal 选取页面更新、指令回放、脚本真实开关与失败重试、暂停与阻塞和预算用例。10 项通过，113 个断言。既有批读仅包含源码，脚本另有规则文件自身读取用例，仍须验证批量直接读规则第一页和源码。
2. 全仓搜 InstructionPrompt.resolve、deliver、loaded、observedFiles、instructionStart、showingFiles、规则自身读取、引用解析及测试。检查 read、tool、run-script、session/instruction、ConfigMarkdown、transport-protocol、会话循环、微压缩、历史回放。直接读取把每个目标路径提前放进 visited，renderInstructionFile 据此跳过整个引用子树。文件路径只能证明发生过一次读取，不能证明规则全文及其引用已交付。上轮只修复了脚本分支。未验证的运行表现为同一规则直接读第一页与脚本读取的结果不一致。
3. 先改现有本地流式回归，要求第二步模型收到源文件、未在第一页的规则及引用，数据库已完成工具部件的 loaded、指令边界与请求一致。扩展历史回放的批读输入。复现后移除按工具猜测完整交付的分支及其参数，统一以真实系统快照、已完成的指令段及同消息成功领取去重。保留按页读原文、根边界、引用防循环、失败重试和多项目隔离。直接读取规则文件本身时请求页可能与首次附加的受保护段部分重合，保留原始页和完整指令两种语义。无模型路由、调度或权限机制调整。
4. 后续运行 bun test --timeout 60000 对应聚焦用例、包内 bun run typecheck、根目录 bun run docs:check 和 bun run check:architecture-index，复审后检查上游与待推送集合。再验证 P1、P2。

### 验收与下一轮输入

- 修改生产代码前，harness-logic-coherence-and-subtraction 和 harness-convergence-intuitiveness-overhaul 两项均失败。真实第二次请求只得到标题、1/3 行的游标和 notes.txt。反向顺序批读也只取得规则第一行，遗漏后 121 行。
- 删除 showingFiles 和 deliver 的工具名参数后，四文件 8 项 69 断言通过。第二次请求收到完整规则和 guide.md 的要求，持久化输出等于工具消息内容，已交付路径为规则和引用两项。脚本失败重试、并发共用引用、冻结配置、检查点刷新、历史回放均通过。后端类型、文档 370 个操作、架构索引 20 份通过。仅本机 Windows 与受控流式服务。并行工作也触及读取，两个索引只提交本记录条目。
- P1 初验覆盖搜索激活、继承及重启、角色与结构、编辑器、并行委派、隔离委派。9 项中 8 项通过，delegate-agent-isolation-and-lifecycle 的 P0-1 未观察到子会话读取提交版标记，需追查工具调用、目录和持久结果，暂不判断是否越界。

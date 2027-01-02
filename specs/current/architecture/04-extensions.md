# 04 — 扩展入口

> 对应代码：`src/expert-squad/` · `src/plugin/` · `src/mcp/` · `src/acp/`

## 四条扩展入口

系统对外提供四个**语义不同**的扩展点，常被混淆，必须区分：

| 入口             | 位置            | 扩展的是                                           | 典型对象                                 |
| ---------------- | --------------- | -------------------------------------------------- | ---------------------------------------- |
| **Expert Squad** | `expert-squad/` | 动态 Agent、Skill、tool、MCP 与 scheduler guidance | manifest v2 package                      |
| **Plugin**       | `plugin/`       | 进程内 hook / provider auth                        | `@opencorvus-ai/plugin` API 下的任意实现 |
| **MCP**          | `mcp/`          | Model Context Protocol client 与 package tool host | 任意实现 MCP 的工具服务                  |
| **ACP**          | `acp/`          | Agent Client Protocol（编辑器集成）                | Zed 等外部编辑器                         |

## 单一内部运行时

MCP配置的credential stage、definition持久化与promotion由现有唯一Config mutation
authority覆盖完整操作；startup staged settlement在同一owner内重读原definition。
锁顺序保持catalog/reference owner在Config generation read/write之前；冷MCP初始化
不能持generation read再等待mutation owner。真实postpersist reconciliation错误携带
原已提交candidate，按精确definition完成stage promotion并保留原错误，不清空已提交效果。
配置已丢失的旧secret无法从definition猜补，保留诊断，等待明确新输入。

Skill replacement以原configured phase和实际受影响配置字段为效果证据。无关用户配置
修订保留，不用整个可变Config revision阻止已发生效果的收尾；用户后来修改受影响字段
也不重放旧配置覆盖它。文件身份与replacement目录仍由原publication事实验证。

Expert Squad 安装 mutation 的成功事实由安装级唯一 receipt 拥有，原 Task Artifact 是正式
报告投影，原 Project 删除后长期成功事实仍可读。版本化迁移保留正 receipt 原字节与时刻；
cold 缺 receipt 保全 current、before/staging 和原 journal，并公开 commit_receipt_unavailable。
当前包与归档分别保留，后续新操作需按真实当前版本执行；读取入口为
`GET /expert-squad/mutation-recovery`，不因新同 ID 包操作覆盖旧记录。

所有目录/压缩包导入、更新与durable安装在同一安装owner内先结算原replacement和Evolution
journal，再比较当前版本并产生新效果。历史正receipt与当前包漂变分别处理：
`committed_revision_changed`证明原commit存在但当前观察不同，保全可得原件和当前字节，
不回滚后来版本。缺receipt继续明确unknown，旧授权重试仍按当前真实CAS合同执行。
保全文件协议@2在原Store内以不可变upgrade/resource-plan阶段自动续接旧pending @1，
原intent/阶段/complete字节保留；计划在文件操作前冻结，重入消费原计划。
冻结观察树不可得时明确标记并另存当前observed资源，不能把当前包冒称原after。
公开摘要的targetEvidence仅指保全时观察，originalMutationAfter保持unverified；
原已完成@1历史不被重新解释为完整历史效果证明。

Chat、Mission 和 projected Task scheduler 直接获得通用的
create_continuous_goal/get_continuous_goal/update_continuous_goal 工具；声明、registry 和
实际 scheduler factory 同源。其 [持续意图合同](continuous-goal.md) 与 Delivery Slice Goal
不同；子执行继承上下文及用量归属，不获得修改父目标的权限。

Task 不再选择 Executor。`engine_task`、Task/Run API、Overlay settings、OpenAPI 和 SDK
均没有 `executor` / `executor_ref` 字段，也没有 `set_executor`、`/executor` 或外部
coding process registry。Codex 与 Claude Code 仍可作为人类显式启动的 coding CLI，
Codex provider auth 与 `.claude` / `.codex` Skill discovery 也仍存在，但它们不是 Task 运行身份。

**调用链**：

```
Orchestrator 从当前投影的委派工具 schema 选择
`capability_projection.agents.<agentID>` 声明的动态 Agent ID → 已解析投影的
`base_role` 同时选择模板 core prompt 及其必需领域输出，不能仅按独立性或名称推断模板。
需要完整 ResearchBrief 的研究角色使用 `deep-research`；普通代码取证与因果调查使用
`delegated-worker` 并保留明确只读职责，避免额外建立另一套研究交付。
`base_role` 由 `RuntimeTemplateRegistry.get(baseRole)` 取得 runtime template →
template 的 `dispatchAdapterID` 由 `DispatchAdapterContractRegistry.get(...)`
取得 core-owned adapter contract → build adapter 进入 `build/agent.ts`
(初次派发条目的 `dispatch.turn.use_worktree` 是所有 Agent 一致的唯一公开偏好：仅当并发
Agent 会双写重叠修改面或争夺同一所有权边界时传 `true`；只读 Agent、修改面
和所有权面已证明互不相交的并行 Agent 均传 `false`，保守避免无必要 worktree；
在 Git 仓库中若同一前沿并发派发多个写型 adapter 或 Task 已存在未终结的写型派发，
宿主会自动将写型 adapter 的 `false` 升级为受管隔离 worktree 以防止重叠写冲突；
Build 将最终落位映射到私有 `worktreeUsage`，
其他 adapter 由统一 dispatcher 在独立 managed worktree 的 Instance 中执行) →
   internal SessionLoop + runAgentSession → runAgentSessionInner → projected tools / Skill mounts /
   package MCP → Task/dispatch runtime evidence
```

Managed worktree 是 dispatch 的物理执行选择，由 Build/runtime 管理并绑定 dispatch
lineage；Delivery Slice 不记录、复用或回收 workspace。

`Tool.define` 将原始参数直接交给工具声明的 Zod schema 校验，字段的默认值、
显式 coercion、preprocess 和 transform 均由同一 schema 拥有。字符串 `true`、
`false` 作为文件名、内容、identifier 或 union 值时保持其原始类型，宿主不按值
预先改写成 boolean；boolean 字段需要真实布尔值，错误类型通过既有参数错误及
Zod cause 返回。执行仍使用 schema 解析后的值，原 Tool request、权限 invocation、
结果物化、取消及生命周期所有者保持不变。

`run_script` 的 JavaScript/TypeScript 正文通过纯 JS TypeScript 擦除（`sucrase`）编译后，
在每次调用独占的 `node:worker_threads` 线程内运行纯内存 QuickJS WebAssembly 沙箱（`quickjs-emscripten-core` +
`@jitl/quickjs-wasmfile-release-sync`）中执行，在 Windows、macOS 与 Linux 上保持
一致的最小能力隔离：沙箱内不暴露文件系统、子进程、环境变量、网络或模块加载器，仅注入
冻结的动态 `tools`、冻结的 `console`、有界 `setTimeout`/`clearTimeout` 以及零 I/O 纯内存标准工具类（`URL`、`URLSearchParams`、`TextEncoder`、`TextDecoder`、`atob`、`btoa`），并受 64 MiB 内存上限、1 MiB 栈上限与 `setInterruptHandler`
CPU 中断保护。两个独立启动器均在编译时嵌入同一份运行时二进制资源。宿主首次调用时
并行准备工具声明和编译该资源，后续请求只共享无状态的 `WebAssembly.Module`。
每次调用新建独立线程、线性内存、虚拟机和工具绑定，初始化计入原有绝对期限。
`run_script` 采用显式双模式契约：
- **默认纯观察模式（`allow_mutations` 省略或为 `false`）**。只读脚本保持 `isWorkspaceReadOnlyBuiltin === true`，免除前置 Git 快照和额外确认。仅桥接当前执行面允许的只读内置工具、双模式工具的只读动作、已激活且显式声明 `annotations.readOnlyHint === true` 的只读 MCP 工具与只读扩展工具。
- 内置工具的脚本访问级别以 `tool-manifest.ts` 的 `ptcAccess` 为准。执行面提供 `run_script` 时，面向模型的内置工具定义标明仅可顶层调用和脚本内需要 `allow_mutations: true` 的例外，并按最终描述计入工具预算。加载技能以及产生顶层来源回执的 `artifact_search`、`artifact_read` 保持直接调用。
- **显式受控变更模式（`allow_mutations: true`）**：对标完整 PTC（Programmatic Tool Calling，程序化工具调用）编排，`isWorkspaceReadOnlyBuiltin` 返回 `false` 并作为序列化本地写工具自动触发按需前置 Git `Snapshot.track()`，在当前 `ToolExecutionSurface` 已授权边界内额外解锁 `apply_patch`、`edit`、`write`、`todo` 写入、`memory` 写入、浏览器交互（`browser_session` 全动作、`browser_act`、`browser_eval`）、桌面交互（`computer_session` 全动作、`computer_act`）、工作产物构建与校验（`work_artifact_author`、`work_artifact_validate`）以及已激活的非只读 MCP 工具与 ExtensionHost 扩展工具（只读调用在脚本内可并发扇出，写操作按调用序 FIFO（First-In, First-Out，先进先出）串行提交，且每次桥接调用均逐一穿过 `executionSurface` 角色能力校验、`PermissionAuthority.authorizeAndExecute`、`Sandbox.assertFileWriteAllowed` 与前后置插件钩子，只读子代理无法借此越权）。
两种模式均提供非枚举的 `tools.call(name, args)` 动态分发、`tools.available()` 简表以及 `tools.schema(name)` / `tools.describe(name)` JSON Schema 运行时参数自省。
日志与返回值中的 `tools` 序列化为同一份可见简表。异步传递和序列化在沙箱内完成。与上述方法、`then` 或 `toJSON` 同名的工具通过 `tools.call(name, args)` 显式调用。
调用者线程保持服务、取消与定时器响应；取消/超时终止计算线程并等待其实际退出，
正常路径先释放虚拟机并交付完整结果，再等待线程退出。已发起的宿主调用也必须结算后才释放工具所有者。
脚本调用内置工具时，先核对执行面，再用调用者模型与原始工具定义按直接调用的规则还原参数。
服务进程在打开数据库和发布监听前，通过 `builtInGlobalTools` 一次加载内置工具定义，供所有项目共用。
装载失败由启动方接收。此处只解析代码，项目扩展、角色能力和工具初始化仍在原项目中处理。
直接工具、技能加载器与脚本的注册表工具共用 `ToolRegistry.initialize`。每次初始化均在工具自身
声明后应用当前项目的 `tool.definition`。同一次脚本内，工作线程得到的说明和参数结构与宿主
调用使用同一份处理后定义。运行时仍按当前权限逐次授权，脚本消费完整结果。
根联合结构的 `operation` 在判定读写属性前还原。插件执行前后都以规范操作校验只读范围。
脚本内受控调用内置 `write`、`edit` 和 `apply_patch`，按调用顺序和各次操作的文件顺序保留已提交的比较。
宿主从工具回执收集文本比较和原附件创建记录，汇总在脚本的 `metadata.files`。同一次调用的进度与最终结果共用一个位置。
原生 `write` 在文件实际提交且格式化回退边界结束后，先发布已提交的比较，再进入后续通知与钩子。
脚本有文件变更时，在所有宿主调用结算后通过最终进度一次汇总，保证脚本自身或外层后置钩子失败时仍可读取。
脚本返回值和日志只作输出，不作为文件比较的依据。
含已提交文件比较的失败回执向模型保留原错误，并在同一结果中列出已记录的变更。
每项沿用原始文件索引、路径、操作和可用的附件前后定位符。清单按进度预览字节预算
保留最近的完整项，附消息标识、总数与较早省略项数。历史变更不能替代对当前版本的核对。
原生文本编辑、写入和补丁共用文本差异预算。前后合计超过 262144 个字符时，先跳过完全相同的首尾整行。
纯增删直接按行计数，末尾换行只结束当前行。对预算内的局部修改计算有界的行差异。
完整文本和局部窗口采用相同的行对齐预算。若去除共同的首尾后两组行没有交集，
可直接计算整个替换段的删除和新增。其他情况限制最短编辑搜索，超过上限的完整版本仍保留可读的两端。
补丁预检仅派生将要提交的内容。提交后对实际版本进行一次结构化比较，复用其行统计和补丁。
若无法确定增删量，两项均为 null。大型比较保留前后总行数、首处变化的行号和有限片段，
与完整文本的前后版本互斥。脚本和直接调用沿用同一记录。
`read` 单项使用 `filePath`，只有单项支持 `asAttachment`。批量使用 `files`，按请求次序逐项指定路径和可选的文本窗口或图像区域。
`skill` 和 `mission_skill` 使用 `name` 加载完整说明，使用 `name` 和 `file` 读取附属文件，只有附属文本支持分页。搜索使用 `query`，空参列举可用技能。
这些互斥参数由各工具的对象联合定义。严格提供方按统一契约投影为 `operation`，执行、脚本调用与请求记录使用展开后的参数。
`read` 单文件和批量读取共用文本区块格式。`<content>` 与 `</content>` 各占一行，
首行和续读的起始行均从行首输出原始行号，脚本读取与直接调用使用相同正文。
系统前缀和工具读取共用项目目录的指令发现规则。启用 `OPENCORVUS_DISABLE_PROJECT_CONFIG` 时，
两者均停止自动查找项目目录中的规则。全局或显式配置的规则仍按原配置加载，直接读取规则文件仍返回所选页面。
`instructions` 按配置项顺序展开完整路径模式，包括目录通配符。相对模式从当前工作目录逐级向上到当前工作树边界，
关闭项目发现后只以显式配置目录为基准。每个目录内按匹配路径排序，重复文件保留首次位置。
本地指令与静态命令模板共用 Markdown 文件引用解析。只有代码段外、未转义的 `@` 引出的非空文件声明参与展开。
转义的 `\@` 按原文保留。两个连续反斜杠互相转义，紧随其后的 `@` 仍可声明文件。
行内、围栏、缩进和引用块中的代码示例按原文保留。未配对的行内反引号仍为普通文本。
声明中的连续点号和完整路径段按原文解析，保留 `.` 和 `..` 目录段。普通文件名后的句末句点不属于路径。
目录指令在最终工具结果完成预览后附加。脚本内层读取只返回页面正文和读取事实。
宿主按调用顺序聚合实际读取路径，在成功的 `run_script` 结果中统一交付目录指令。
失败的脚本允许同一消息重试。直接读取与脚本共用 `loaded` 和 `instructionStart`，
历史微压缩回放只裁剪观察正文，保留完整的指令段。读取目标包含规则文件或它引用的文件时，
分页正文与脚本摘要均不能证明已交付指令。去重依据为会话系统快照、已交付的指令段与同消息已领取的规则。
宿主工具始终在调用者原有异步上下文和项目 authority 内逐次通过当前 `PermissionAuthority`，
线程仅传递参数、原始日志和结果，不取得宿主权限或持久身份。CLI和overlay-server的共同编译入口
显式包含同一计算线程入口；没有进程内备用执行器、线程池或重放路径。
不可序列化返回值或未结算 Promise 以 `RunScriptWorkerError`（`reason: "worker_result"`,
`exitCode: 0`）沿既有工具错误合同持久化；脚本异常、超时与取消保留完整诊断输出。
脚本调用内置工具时在初始化阶段指定脚本为消费者。桥接回执保留工具自身的分页、
截取说明及游标。其余内置回执向脚本提供原始 `output`，例如 Office 检查的结构化
数据可直接解析，避免在中间计算时混入给模型阅读的截断提示。
已激活且明确标注只读的 MCP 工具经脚本调用时，也将完整的物化文本交给脚本。
宿主仍处理权限、钩子和附件。模型直接调用 MCP 工具时按原预算展示预览。
脚本的完整日志和返回值直接交给 `Tool.define` 的统一 `Truncate.output` 保存原件并生成
预览；历史上下文压缩仅改变后续模型投影，不截断此原件，不增加持久格式或第二套
输出策略。历史上已在 producer 丢失的内容不能由保存路径恢复。
工具定义可用 `previewDirection` 选择预览方向。浏览器和桌面工具使用 `both`，在预算内保留开头的回执与末尾的外部数据边界。有读取权限时在预览之后提供原件位置。日志默认保留末尾。
`code_intel` 通过 `previewMaxBytes` 声明 65,536 字节的模型预览预算，首尾同时保留服务、动作、坐标基准和结果末段。脚本在自身传输上限内取得规范化和脱敏后的完整查询结果。
工具定义可用 `previewSamplePath` 声明结构化回执头中的样本数组。窗口读取声明 `elements_sample`，动作回读声明 `observe.elements_sample`。带控件树的回执和预览均以紧凑单行 JSON 头、空行和原始树边界组织，字符串中的换行按 JSON 规则转义。长输出首段容不下回执与控件树起始标记时，在原有行数和字节预算内只保留按原生顺序能容纳的完整样本前缀，`elements_sample_omitted` 记录从样本中省略的条数。此数独立于原生遍历截断和控件总数。脚本和落盘原件保留原样本，预览的原始字节与行数按完整结果计。
统一预览按字节预算保留首/尾方向的原文；当前行超过剩余预算时取完整UTF-8字符
组成的片段，并将已有行间分隔计入预算。预算可容纳字符时，单行大结果仍有原文
预览；当活跃执行面具备 `read` 恢复权限时保存完整原件并返回 `outputPath`，
无 `read` 权限或拒绝读取落盘路径时不抛错丢弃全部输出，改为返回 40% 头 + 60% 尾的
确定性 UTF-8 安全有损预览并显式标注省略的字节数与行数。
`run_script`的公开工具定义从同一执行器常量披露每脚本100次host工具调用总额，
所有并发分支共享该额；较长操作保留已完成结果和继续游标。执行边界与原错误保持。
宿主按调用发起顺序收集成功回执携带的二进制附件与来源。生成原件快照的 read
回执即使只有 Office 文件或显式原件也保留来源。混合批读保留该调用的完整来源顺序，
独立纯文本查询仍由脚本筛选汇总。脚本成功后随同一工具结果交付。脚本收到
title、output 文本和 metadata，原件快照属性可直接读取，Office 检查结果从
output 解析一次。公开说明与工作线程使用同一内置工具集合，实际允许的只读工具
仍取决于当前执行面。附件引用直接来自已经
授权的工具执行，脚本汇总值及日志不参与构造文件部件。原件校验、消息存储和模型
投影与直接调用同一工具共用现有契约。

脚本调用内置 `read` 后可直接取 `textPages[i]`，单项用下标 0，批量按本次实际输入顺序。
文本项是当前读到的一页，按换行符连接各行，保留原文缩进和空行。目录、缺项、原件快照、
非文本项或无法解码的回执对应位置为 `null`。宿主使用共享回执解码器定位执行后钩子完成后的编号正文，只跨线程
传递一次原回执与正文范围。工作线程按需移除每行一组编号，不把页尾或目录指令当正文。
`textPages` 不参与枚举。脚本远程过程调用的单份成功回执受
`MAX_PTC_RPC_RESPONSE_CHARS` 限制，按实际序列化后的字符计入转义、标题、元数据、
范围与省略说明。仅缩短标题或元数据时，仍交付可完整容纳的正文和原范围。
缩短元数据时保留经共享协议校验的 `mcp_tool_result.is_error`，脚本可区分工具明确报告的成功与失败。
内置 `read` 的分页信息在缩短元数据时按原输入位置保留，`nextPages` 与 `truncated` 一并计入元数据预算。
正文降为预览或无法容纳完整范围时不提供该属性，避免把残缺源码当作完整页。

内置 `read` 每次成功都按实际交付窗口返回 `metadata.nextPages`，包括最后一批。
单项使用下标 0，批读按实际输入位置对齐，包含重复路径。
每项可直接与原路径组合续读。仅有 `offset` 时从下一行或目录项开始，有 `column`
时在同一行继续，列按 UTF-16 代码单元计，两者均从 1 起。拼接相邻文本页时仅在换行处
补一个换行符。同批已完成项、缺项和二进制来源的位置为 `null`。
任一项仍有游标时 `metadata.truncated` 为 `true`。文字说明和结构化游标均来自实际交付页，
不以总行数推断读完。

成功的 `run_script` 在工具结果的 `metadata.snapshots` 中保留内置 `read` 的原件与区域，以及 `vision_inspect` 实际检查的原件。
快照的 `tool` 记录实际产生该项的内置工具，便于历史查询区分普通二进制快照与已检查的位图。
未形成原件快照的成功文本与目录读取在 `metadata.readPages` 记录 `index` 与 `filePath`。
压缩时按执行位置合并页面与快照，保留重复访问次数。缺项只占输入位置，失败脚本不推断读取。
`index` 是按调用发起顺序展平的成功调用输入位置，从零开始，包括同批读取的缺项、目录和文本。比较图片时先计参考图，再计候选图。
`attachmentIndex` 只用于有返回媒体的快照，指向整个脚本附件数组中的实际位置，
其他工具产生的附件也占位。单独保存的文件快照和 Office 原件可只含来源。
内置 `vision_inspect` 返回网格或热图时，脚本按调用顺序在 `metadata.visionAttachmentIndexes`
中记录这些派生图在脚本附件数组中的零基位置。检查所用原件仍按输入位置记录。
只有实际生成的媒体占用输出位置，普通读图和诊断图即使字节相同也分别记账。
路径取自执行前钩子生效后的读取参数。内置读取、脚本写入的 `files` 和媒体数组分别计数。

在压缩的精简转录中，过长的读取快照按真实输入位置保留完整记录。已交付媒体只在对应位置的原件地址匹配时引用附件清单，单独保存的快照按输入位置给出原件定位符。裁图保留区域、媒体位置及原图定位符，文本与缺项不占用媒体位置。原件定位符只说明保存过该文件，不表示模型看过内容。
工具附件清单按交付位置保留名称、媒体类型和可回读定位符。带定位符的图片在精简转录中可省去重复的存储地址，选区仍携带原件定位符。预算允许时整组展开存储地址。其他文件保留其原有地址。
若裁图快照的原件定位符与已核实的对应附件 `originalLocator` 完全一致，精简快照通过
`attachmentIndex` 引用该附件的原件定位符。独立保存的原件继续保留 `original`，
需要显式整图选区的通用二进制原件仍提供完整 `read` 参数。批内相同字节按各自出现位置关联。
脚本按附件规范地址或历史位置读取时，若投影后的路径与原件地址或当前输入的原件定位符完全一致，
且对应附件确实提供该定位符，精简行直接使用 `attachmentIndex` 关联的原件。整图使用
`locator`，裁图使用 `originalLocator`。工作区路径和未能核实绑定的路径仍按原值处理。
同一精简读取清单中，若执行路径逐字相同且引用更短，较早的记录用
`filePathFromFileIndex` 指向清单内直接保留该路径的最新 `fileIndex`。
该引用只共享路径文本。每个输入的原件、区域、色值和附件位置仍由各自的记录确定。

跨项目导入后，`read` 回执的原件、选区和命名下载使用目标项目的资源。
模型回放与压缩按同一规则核对已记录的文件身份和生产者格式，再投影原件地址。
批量回执只更新解码器标出的对应二进制段。其他文本或目录仍有下一页时，
本页已完整交付的二进制段照常重绑，分页游标保持原位置。外置全文的预览沿用其独立输出路径。
命名下载保留该次读取的文件名。
归档中的原始工具正文仍作为历史事实保存，引用相同地址的文件内容、指令和会话追加说明保持原文。

当已验证的裁剪或视觉检查表明通用二进制原件可解码为位图时，完整和精简转录均提供直接回读整图的 `read` 参数。它与历史查询共享生产工具及裁区证据。像素框记录实际裁剪结果，`read.imageRegion` 则使用读取入口的千分坐标。仅保存原件不构成已解码证据。

压缩转录在预算充足时保留脚本的完整写入比较。若精简元数据需要截断写入数组或整体摘录，且其中包含已验证的附件写入，则沿用工具失败回放的变更清单，保留最近的完整记录、原始位置、写入前后定位符、消息编号、总数和省略数。文件变更与其余元数据分别使用有界空间。成功、失败和取消都以实际写入为准，历史版本不代表当前工作区内容。
参见[历史原件定位](project-memory.md)。

同一次工具请求按数据库实际保存的标题与元数据合并连续相同的进度。进度只在请求运行时追加，按写入时刻和分片编号排序，跨进程或系统时间回拨后仍按提交顺序投影。标题与进度元数据是诊断，内嵌二进制显示省略说明。导入和复制沿用这一约束，原始输入与正式工具结果各自独立。

注册工具公布执行期限时必须先保存期限，写入失败则本次调用在执行前失败。执行结束后，宿主等待该调用的诊断进度写完，再按工具实际返回或抛出的错误结算。仅预览写入失败时，宿主记录会话、调用、工具和错误类型，成功的工具仍交付原始结果并运行成功钩子。正式结果的物化和持久化仍须成功。

独立会话命令同样等待输出预览写入结束，单独的预览失败只记录诊断。真实退出码和输出随最终结果持久化并用于重放。启动前的子进程归属写入、精确租约、进程与输出清理、正式结果写入仍按[数据架构](02-data.md)处理。

直接会话命令、普通 Bash、持久 Shell 和伪终端共用输出累积器。首个非空分块触发进度，随后有新增输出且距上次采样至少五秒或增加 65,536 字节时更新。实时预览按到达顺序记录，清除内嵌载荷后最多 4,096 字节，原始输出字节数单独累计。直接命令另保留启动前的真实子进程归属，退出前排空进度并提交带实际退出码的最后预览。最终结果保留原有分流和截断约定，合法的内嵌二进制转换成所属项目的原件引用。

普通工具和 MCP 的文本、资源文本与结构化正文共用原件物化逻辑，不按编码长度设门槛。正文中省略基础媒体类型的合法数据网址按 `text/plain` 保存；编码不完整的示例只在该片段显示省略说明。正式附件仍严格检查类型及完整载荷，存储失败向上报告。工具正文物化内嵌载荷时，同时为每份原件绑定一项 `presentation=attachment-index` 的文件分片。工具已经明确交付同一文件时沿用声明的投递方式。消息重放核验原件，不展开索引文件的内容。会话跨项目导入后保留历史正文，若正文中尚无当前地址，模型输入补上当前项目的文件索引。只接收物化时生成的引用，普通文本中的地址和诊断字段不产生新附件。

`run_script` 在绑定工具前向本次调用发布有限执行期限。宿主、工作线程与嵌套调用共用脚本的绝对截止时刻。工作线程保留同步计算中断，宿主负责中止未完成的调用并等待线程退出和调用结算。
每个工具请求的后续进度快照保留该请求公布的执行与清理截止时刻。脚本内部调用可以更早结束自己的等待，日志和内层调用的进度仍归属于外层脚本。

`run_script` 的首条非空标准输出或标准错误会触发真实工具进度。后续日志在执行中合并，最多每五秒提交一次变化的预览。预览取自现有脱敏日志缓冲区，与 Bash 共用 4096 字节的 UTF-8 前缀和截断标识。外部停止先于其他终态时，宿主在结算后将尚未发布的预览与实际写入比较一同提交，并原样传递调用方的停止原因。脚本自身超时和独立执行异常保留各自的诊断。取消或失败时最近已提交的进度只代表当时收到的日志，不能推断剩余调用、最终返回值或副作用。正常完成由最终工具结果提供输出与证据。

## Plugin —— 进程内插件

The public `artifact-read-locator-key` entry owns the existing exact locator
identity function as a runtime-neutral data primitive. Host artifact catalog
imports and re-exports that same implementation; browser consumers import the
thin entry without the catalog's Node.js storage/cryptography dependencies.
Locator schemas and serialization rules remain owned by the public catalog.

**代码**：`src/plugin/index.ts`

- 通过 `@opencorvus-ai/plugin` SDK 加载第三方 Hook / auth plugin
- 内置 Provider Auth Plugin：OpenAI Codex、GitHub Copilot、GitLab、Poe、Cloudflare Workers、
  Cloudflare AI Gateway、Azure、DigitalOcean、Snowflake Cortex、xAI
- 运行时注入 `Plugin.state`，暴露 `Bus` / `Session` / `Config` / `Server` 给 plugin
- installed plugin 是显式信任的进程内可执行扩展，不是 sandbox，并遵循严格失败契约。安装、加载、config 与 service 注册失败会终止项目启动；其他 hook 失败会终止触发它的 LLM、命令、工具或事件操作，不会继续消费未修改或部分修改的结果

One plugin loader owns both the current Instance hooks and an explicit candidate's
ordered specifier selection. `Plugin.list()` reads the current Instance.
`Plugin.list(specifiers)` reads that exact selection, including an empty array.
An existing hook closure is reused only when the selected and actually loaded
specifiers agree. Candidate hook construction uses the same module artifacts,
manifest resources, dependency installation and host process capability.
Only the live Instance mounts the ExtensionHost, binds the directory lifecycle
dispatcher and activates services, configuration hooks and Bus subscriptions.
Permission and session events keep their live owner during candidate validation
and after a rejected write. Loaded module state retains the specifiers used
at load time and uses them to compute its materialization revision.

Plugin activation uses one Instance-scoped initialization Promise. The config
hooks, service declarations and event subscription are shared by explicit file
mutations and full Project bootstrap, so repeated or concurrent entry does not
register a second event consumer. Initialization failure and Instance disposal
follow the existing Instance-state retry and teardown ownership. File entry
does not grant executable model or scheduler authority. Plugin event hooks
retain their original transient projection contract.

Plugin receives one runtime-neutral structured process capability, not a Bun shell object. Its command is always an
explicit executable plus argv; the public contract expresses environment as strings, I/O as asynchronous byte
sources/sinks, signals as strings, a caller-visible occurrence identity, abort/deadline settlement and one terminal
receipt. Plugin initialization and hooks receive a **host-owned** facade: the OpenCorvus host adapts it to
`ProcessSupervisor`, so those children participate in the live host-owner registry and Windows native process-tree
cleanup, but they do not acquire a Task lease or claim Task-cancellation settlement. Explicit Task command callers bind
the same contract through the separate Task-scoped adapter and lease. One occurrence-level control lease derives the
physical admission signal, caller abort and wall-clock deadline from the coordinator's shared `Atomics.waitAsync` clock;
the host adapter forwards that signal and does not create a second timer. The SDK releases this startup-only lease after
accepting the framed readiness receipt, so the admitted server is thereafter owned only by `close()`. Inactivity uses the
same clock. A no-op keepalive exists only while entries are outstanding; parallel process occurrences do not each create
a polling clock.

The native Overlay launcher binds its managed backend to the launcher's exact operating-system process occurrence before
spawn. It passes both the positive Process Identifier (PID) and the platform process-instance fingerprint; managed
`serve` admission requires the complete pair and never reconstructs or falls back to PID-only identity in the child.
The watchdog keeps serving only while that exact occurrence is observable. Exit, PID reuse, or loss of exact
observability converges once through the normal backend shutdown owner.

`@opencorvus-ai/util/process` is a publishable package and owns only the host-neutral contract and execution coordinator;
`@opencorvus-ai/util/process-node` is its explicit Node adapter for the JavaScript SDK and Channel runtime. Windows
`owned_tree` admission launches the repository's native supervisor helper, assigns the target to a Job at creation, and
does not settle until the helper publishes an exact occurrence marker with `active_processes: 0`; cleanup therefore does
not infer identity from a reusable Process Identifier (PID) or depend on the root remaining alive. Node obtains the owner
creation-time identity through an abortable asynchronous helper probe; the supervisor opens the owner and verifies that
same identity before target creation. Bare executables are resolved through an equally abortable asynchronous PATH probe.
Readiness admission observes its abort/deadline rejection before awaiting filesystem markers, while delivering that same
typed failure through the admission race and exact physical cleanup. Filesystem latency cannot turn a caller-owned
control result into an unhandled process error.
POSIX `owned_tree`
uses a dedicated process group and likewise settles only after group disappearance. Core host and Task trees continue to
use `ProcessSupervisor`'s durable occurrence/helper identity fence. A detached Browser or system-terminal launcher states
that ownership explicitly and unrefs only after successful spawn. PTY, Execution Capsule and process-occurrence probes
remain below this facade as platform adapters; they are not an alternate public command capability.

The core plugin ProcessFacade routes explicitly detached host commands through
that same canonical Node adapter. Managed host/Task commands retain the durable
core supervisor; Task commands cannot detach from their execution owner. Server
replacement is the core supervisor's exact prepared detached context plus
explicit transfer contract in [Server runtime readiness](server-runtime-readiness.md),
rather than a generic unref shortcut.

Foreground shell owners explicitly set `terminateChildrenOnRootExit`. Once the root command exits, its supervised
descendants are reclaimed before the exact physical settlement receipt is published, retaining the root exit code.
This prevents foreground cleanup from waiting on a descendant that cleanup itself must stop. Background launchers
and other owned-tree services retain their full-tree lifetime. The single native request codec defaults to owned-tree
when its optional foreground Boolean is absent; a present value must be Boolean. Foreground shell and command writers,
including gated shell admission, emit true and require its explicit acknowledgement in the exact ready marker.
Ordinary/background requests retain their canonical fields and remain eligible for exact-occurrence recovery.

Windows Shell targets resolve through the request's actual executable environment.
An observed Minimal SYStem (MSYS) POSIX shell distribution uses one native literal-argument codec,
paired with MSYS startup `noglob` in that owned child tree. The standard Windows
Subsystem for Linux (WSL) `System32/bash.exe` distribution, identified with its
system directory and adjacent WSL executable/library, uses the same literal codec
for its outer Linux Bash parser. The MSYS startup setting belongs only to MSYS.
Shell program text and independent stdin remain intact; variable and filename expansion belong to the
actual Shell program. Microsoft-runtime targets retain their own argv encoding.
The existing gated Host/Task Shell wrapper receives the native target's explicit
argv plan and forwards it verbatim after its original admission. It does not
rebuild a second Windows Shell command line. Wrapper process identity, native Job,
Task lease, readiness, cancellation and physical settlement retain their contracts.
Gated launches use an explicit `gated_shell` request with a required runtime
description, so an older helper rejects that operation rather than silently
ignoring admission fields. The same durable request reader validates this operation
and retains its exact live owner during current or successor-runtime recovery.

SDK `project-path.ts` owns the canonical project-relative path predicate reused
by Plugin workspace trees, Task Artifact paths, package authoring and metric
working directories. Non-ASCII whitespace belongs to the exact filename and is
preserved. Explicit ASCII edge-space, segment, device-name, NFC and root/path
boundary constraints retain their current contracts; consumers do not trim or
rename an accepted path.

`public-package-release.ts` is the sole util → SDK → Plugin release orchestrator. It builds and stages each package,
removes workspace-only export conditions, resolves `workspace:`/`catalog:` versions, inspects each packed manifest, and
publishes only those exact archives in dependency order. Its Windows helper is built from the locked Cargo graph. Both
check and publish modes run the same preparation and isolated consumer verification before publish can perform an external
write. `check:process-package-publication`
then lets offline npm resolve and install the archives one at a time in that order before the Node runtime import and
deadline check. The SDK reads the atomic startup receipt immediately, then polls the same file every 50 ms.
Reads are serialized. Ticks during a read request a follow-up read so an intervening rename is observed.
Success, failure and cancellation clear the interval and remove the abort listener. The launcher owns the
startup deadline and control lease. Readiness requires the matching occurrence and a positive safe-integer
process ID (PID) equal to the spawned root before the lease is released.

Plugin 提供生命周期回调、auth 和 rewrite 能力，不承担 Task 调度身份。OpenAI Codex 和
GitHub Copilot Provider Auth Plugin 把订阅 OAuth（Open Authorization，开放授权）、模型目录和
流式 Provider 请求投影进 OpenCorvus 的统一 LLM（Large Language Model，大语言模型）链路。
消息级 `chat.params` / `chat.headers` hook 只处理具有真实 User Message 的对话 occurrence，
因此 `message` 保持必填，现有第三方 Plugin 不会收到合成消息或 `undefined`。物理 Provider 约束由
Host-internal `provider.chat.params` / `provider.chat.headers` 单独拥有；它们不属于公开项目 Plugin
hook 面，专用触发器只执行内置 Provider/Auth owner。其输入携带真实 `requestID`、字符串 Agent ID
和可选真实消息，对包括 memory/helper 在内的每次流式 LLM occurrence 都执行。用户消息路径先执行
消息级 rewrite，再由物理 Provider hook 最后收敛实际参数和 header；因此项目 Plugin 不能重新引入
Provider 明确拒绝的字段，也不能覆盖 Provider 必需 header。helper 路径直接进入同一物理层，不建立
Provider 特判或第二套请求实现。

普通 Skill 市场和 git/URL Skill source 安装属于用户全局配置面。skills.sh 是当前唯一 Skill Market
authority；全局与项目限定路由共用 `SkillManager` 的 provider、搜索、详情和精确安装契约。Market 搜索返回
稳定候选 identity、source_type 和实时 installed projection；GitHub详情下载并校验精确候选 bundle；安装必须携带详情 digest，
原子发布单个带 provenance 的 managed Skill，更新全局配置并失效 Skill discovery。运行时 Primary Agent 和
Settings 共用该服务。不存在可配置的 fallback registry，也不通过 Market 路径安装整个 repository；普通
path、URL index 和 git source import 保持为独立高级入口。GitHub Market identity 统一为小写并逐段映射到
`skills-market/skills-sh/<owner>/<repository>/<skill>`，替换或删除前必须由目标 manifest 证明同一 identity；
上游网络、HTTP 或响应校验故障统一发布 `SkillMarketUpstreamError` 与 HTTP 502，不能退化为匿名 500。
搜索候选按source_type区分github仓库与well-known网站来源，仅仓库候选提供真实repository。
网站候选保留原host/slug身份、slug大小写和市场主页，当前只提供目录信息；不能检查精确包时明确显示当前语言说明，
不合成GitHub仓库、丢弃网站候选或让一项合法网站来源阻断整批搜索。网站精确检查/安装及已安装来源移除输入发布
SkillMarketSourceUnavailableError/HTTP400；同一领域Schema供两路由族与SDK，原上游故障仍为502。
CatalogIdentity表达两个当前来源，统一identity解析后由repositoryIdentity收窄物理能力；网站身份不进入下载/目标/写入。
搜索只接受上游提供的原id和安装量并核对source/skillId一致性；真实零安装量保留，缺失或不合法元数据发布原上游错误，不重建身份或补零。
既有持久manifest继续使用原三段Identity验证和原大小写规则，GitHub目标路径、manifest字段和原hash保持，无数据格式迁移。
新bundle路径的每个名称组件复用宿主名称分类的Windows规则，保留原始Unicode身份，
在任何安装写入前拒绝设备别名；身份ASCII限制和原上游错误契约保持。

本地path来源安装只在紧邻输入校验边界把缺失目录、非目录和空目录发布为
`SkillLocalSourceError`（HTTP 400），包含原path、明确reason和message。共享目录校验
跟随目录链接，并把其他IO故障原样传递；内置包、git/URL、发布替换和恢复故障不经此
输入错误转换。公共错误Schema同时供OpenAPI和SDK生成使用，不另建错误DTO。

Settings市场列表的安装量、结果数和详情字节使用当前界面语言的数字格式，保留精确计量和B单位；
风险枚举仅在review标记与安装确认显示处映射为当前语言标签，确认策略复用既有策略标签。
原候选身份、名称、描述、文件路径、仓库和内容hash保持原文；展示不改变风险算法、策略或精确安装授权。
市场搜索的私有成功回执同时保留已提交query和候选items，成功空数组显示结果数0及当前语言建议；
初始、新搜索开始或失败不具有成功回执。输入编辑不改写上次回执query，原失败继续独立诊断展示。
Skill/MCP 设置面板的失败详情直接使用共享错误诊断器，保留 HTTP 方法、状态、路径、请求编号和
原公共响应正文；配置已提交回执沿同一诊断器仅展示 committed/message/failures，配置快照只留在业务回执。

运行时 `skill_market` Tool 提供搜索、检查和精确安装。搜索与检查是 network read；安装是经普通 Tool
permission authority 单独授权的 local write。新安装 Skill 只在后续 turn 可被 mount；当前 turn 已冻结的
Skill Tool surface 不热更新。`/global/skill/install` 与项目安装路由仍调用同一个通用
`SkillManager.install` owner。Skill mount matrix、project-local
file/folder/ZIP import 和 MCP（Model Context Protocol，模型上下文协议）仍要求明确项目目录，不能因
市场全局化而变成第二份全局投影。
Tool的action属于其选择契约，三个分支向共享严格服务仅投影各自query/limit、id或id/expected_hash/policy；
原工具输入和结果保留action，服务输入不接收该选择字段，不以放宽严格校验或改变prompt适配此边界。

## Expert Squad Package —— Agent 能力包

Package Tool RPC（Remote Procedure Call，远程过程调用）的单次调用由
`runPackageToolRpc` 拥有。它与现有 Task/Session occurrence 共用原执行入口，
只在当前调用的异步上下文内传播 `PhysicalOperationScope`，不持久化另一份状态。
Host 调用在接纳时立即进入方法，其异步 Promise 从接纳到结果编码均受追踪；
不将已接纳 dispatch 延至下一微任务，保证同块或分块的后续 terminal 按相同线序封闭与结算。
嵌套 Task/Host 进程仍由原
`ProcessSupervisor` 回收。command、file broker 和 ProcessFacade 的真实输出、
已完成的 Host 文件操作及 HTTP 响应体真实字节向该调用报告活动，不发送计时心跳。
文件 broker 保持原 workspace 映射与符号链接安全检查。

外部取消、真实闲置、worker/协议/管道错误及 terminal 同步关闭 Host 接纳，
撤销嵌套进程与请求；新的文件/进程操作检查同一 signal。返回前必须等待已接纳
Host Promise、响应体读取/取消和物理资源结算。有限且不可中断的原生操作必须 join。
仍有 Host 调用时收到成功 terminal 是明确协议错误，不能发布成功后继续产生效果。
正常 Host 错误仍经原 RPC failure 回传；主失败与回收失败共同保留。
Task/validation introspection 复用同一 owner，metadata authority 不获得 Host 能力。

专家团的通用工具由显式 `capability_refs` 和平台能力集展开产生。`base_role`
定义能力上限，不等于自动获得全部基础工具；只有已声明的 `build-base` 等平台集
才跟随 `PlatformCapabilitySetRegistry` / `AgentToolPool` 的当前成员。例如本轮
待办合并后，这些集合展开为 `todo`，无需在每个专家团复制一份工具表。
直接声明具体工具的 package 必须使用当前精确 identity；工具名、参数、Skill 的
`required_tools` 和提示词示例应一起更新。已授权通用工具直接调用，专业 Skill 和
扩展的加载按 [能力运行时契约](capability-search-runtime.md) 执行。
安装包与既有 Task 冻结 revision 是独立的生命周期事实，仓库文档更新不能重写它们。

**代码**：`src/expert-squad/` · `src/expert-squad/prompt-profile-resolver.ts` ·
`src/agent/runtime-template-registry.ts` · `src/skill/`

Fixed native Host, Helper, and Primary Agent registries share one runtime-neutral materialization-cache authority. An explicit `Config.Info` snapshot is parsed once, canonicalized with a domain-separated SHA-256 source, and reused only after exact canonical-byte equality; SHA-256 is an index rather than identity. Recognized functions in schema-declared runtime option fields retain their exact references but disable cross-call reuse, while every other non-canonical value fails closed. Default materializations remain project-scoped, explicit snapshots are process-global because their complete config is the only build input, and one lifecycle owner returns exact detachment receipts for current-project or all-project reset.

Expert squad 是 OpenCorvus 内部的 scenario / agent capability package，不是外部
Codex skill。运行时内置 package（`EMBEDDED_EXPERT_SQUAD_IDS`）保留未手动选包时的默认动态任务包 `dynamic`、便捷开发包 `base`、完整通用团队 `advanced`、研究交付团队 `research-studio` 与专家团生成包 `squad-sdk`；这五个 embedded package 是无需安装即可使用的完整默认集合。其他 squad 的分发形态是
payload，只进入 Squad Market，不由项目 bootstrap 写入安装目录。分发 payload 由
`packages/opencorvus/script/generate-expert-squad-payload.ts` 在构建前从仓库作者源
`expert-squads/<namespace>/<id>/` 明文包生成，禁止手写平行清单。运行时安装包仍只存在于
项目或用户全局 `.opencorvus/expert-squads/<namespace>/<id>/`，运行时 resolver 不扫描仓库作者源。

构建资源生成器的公共入口统一在继承当前隔离环境的源码条件子进程中运行唯一生成实现，
供 Overlay、普通 backend、本地 backend 和根生成命令共用；首次生成不依赖尚未存在的
SDK 发布目录。逐行日志和原始失败保留。工具运行时闭包将 SDK project-path 导入解析到
真实文件，由现有 bundler 按扩展名处理 TypeScript 或 JavaScript，不再通过固定 JavaScript
loader 的虚拟模块包装真实源码。工具文件沙箱和闭包完整性仍由现有所有者负责。

当前仓库源分区包括 `builtin/<id>`、`mirror/prism`、`tanzeqi/mirror-watch` 和 `wujiang/opentest`。`namespace` 是来源和安装分区，
不是 active identity；manifest `name` 是可选的中文或英文人类可读名称，缺省时 Registry 使用必填 `label` 作为 catalog、Market 与 UI 展示名；`prompt_profile.active` 仍然使用 manifest `id`：

Catalog 同时投影 manifest `name` 与 `label`；`display_label` 只从 manifest label 与 canonical namespace 生成：`builtin`
namespace 直接显示 label，其他 package 显示精确的 `namespace/label`。README 不声明 display
prefix，Overlay 不根据产品名、source kind、安装路径或 built-in 状态再次推导名称。

Composer 选择 expert squad 时把 manifest `id` 写入 Mission 的 immutable held-Squad snapshot；Mission
本身没有 active profile。Mission 是用户可见的 Task 管理者，负责把工作规划并创建为 Mission-owned
child Task；Overlay 不直接创建 expert-squad Task。每个 Mission child Task 必须显式携带一个 held
`promptProfile`，中央 Task API 在创建事务前校验 membership，再由 `PromptProfileResolver` 固定该 Task
的精确 package revision；缺失、未持有或运行期切换都返回 typed authority error。
Mission 只把一个已选 squad 明确拥有的完整交付面写入同一 child Task。若 selector、投影能力和完整 workflow
只覆盖原始请求中一个可独立验收的较早阶段，Mission 先创建该固定 `promptProfile` 阶段 Task，把未覆盖的依赖交付面、
验收边界和所需额外 squad authority 保留在 Mission 台账，并仅在创建后续阶段前请求 operator 授权。Task request
中的 `Original user input` 原文是审计证据，不得反向扩大本阶段明确写明的 in-scope、out-of-scope 与 acceptance。
Task 粒度以可独立验收的交付闭包、可变资源所有权和真实证据依赖为准。同一固定 squad 可以拥有多个 Task；当结果能够
独立验收、重试和交付，且不消费另一并行结果尚未产生的决策、合同、数据、实现、环境或证据时，它们属于同一 ready
frontier。一个结果内部的数据、实现、报告、审计、测试、修复与最终封装仍由 package workflow 在 Task 内闭环。
工作量、验收条目数、目录、交付格式、Agent 角色、Goal 数量和追求并行本身都不决定拆分；同一 squad 也不决定合并。
不同固定 squad、真实外部终态证据/操作者权限边界，或操作者明确要求独立生命周期时，同样形成新的 Mission Task。
`multica_catalog` 只属于显式 Multica 导入 Mission，不用于发现、校验、激活或恢复 Composer 已选择的 expert squad。

Manager 的 folder/ZIP 安装协议要求 caller 显式选择 `project | global` scope，分别解析到当前项目
`.opencorvus/expert-squads/<namespace>/<id>/` 或
`Global.Path.config/expert-squads/<namespace>/<id>/`；HTTP、OpenAPI、SDK 和 Overlay 使用同一字段，
不存在默认值、产品名分支或第二入口。普通 folder/ZIP caller 继续显式选择 scope；Generate Expert Squads
的 SDK authoring 与 Multica import 固定选择 project。Squad Market 的可浏览目录只有公开网站
`https://opencorvus.com/market/` 一个当前展示面；Overlay 设置页只显示 Manager 返回的目录总数、网页浏览与
作者贡献入口，并保留使用同一 folder/ZIP Manager 协议的本地安装面，不复制搜索、筛选、条目或详情目录。
计数是当前连接项目下随附目录的 `total_count`，与独立网站发布目录不是同一事实。设置按项目读取，区分无可读
项目、等待、具名失败和已读数量；原位重试只读同一项目，仍持有原诊断焦点时，成功后交给既有市场链接。
作者入口指向公开 `/publish/` 构建与贡献说明；在第三方 Registry 身份、审核和撤回服务开放前，不得表述为
自助上架或维护第二套上传状态。网站选择精确
package 后通过可见 handoff 返回 Overlay，Overlay 校验 archive/package digest、要求操作者明确选择
`project | global` scope，再使用同一 Manager 安装协议按需安装 repository-hosted payload。Composer 与 Mission
的 editable Expert Squad picker 提供打开这个 Market 入口的动作；Mission 创建入口还会把
operator 输入的 Expert Squad 查询交给同一 Market 模糊检索；排序输入包括 manifest selector、package-owned Skill 与
Agent prompt 的 bounded discovery text，并只返回未安装、当前项目范围可安装的建议。Market 的安装范围按精确
namespace/ID 投影；异来源用户全局包不占用当前项目，同项目同 ID 包或该范围的安装诊断可阻止建议。
撰写器与任务计划直接使用 Market 建议，不按运行逻辑 ID 二次过滤。每条建议提供精确 public Market 页面和显式 project-scope
安装动作。该建议面不是第二个可浏览目录；安装完成后只刷新 picker catalog，不会把打开或安装动作写成 Squad 选择或
激活 profile，也不会自动覆盖现有安装。Native argv、single-instance 与 deep-link producer 只更新一个 latest pending
handoff；renderer listener 在全局启动 readiness barrier 之外异步安装，event 只负责唤醒同一个 reconciliation
consumer。只有 handoff 已完成解析、窗口展示与可见安装面打开后，renderer 才 compare-and-acknowledge 同一 pending
value；失败、重载或更新值竞态不得 destructive read、丢失 receipt 或阻塞 Settings/API/health 初始化。旧版本可能留下
`.opencorvus/.r/project/expert-squad-payload-provisioning.json`，它不再被读取、写入或作为更新/删除权限；
旧版本已经安装的 package 原样保留，后续只通过普通显式安装、更新与卸载生命周期管理。普通 package
replacement 在移动旧 target 前保存 `.package-replacement-<id>.json` 持久 intent；进程在任一 rename
窗口或递归 scratch 清理中终止时，Registry/Manager reconciliation 从精确 before/after digest 与
`absent | exact package | partial scratch` 状态回滚未完成替换，或确认 backup 已开始清理后的完整新
target，并收敛 intent 自有的 scratch 与 journal。每份 intent 使用一个 UUID v4 operation ID，把 staging、backup 与
discard 精确绑定为同一 namespace/ID 的三个不同 canonical scratch 子目录；任意 scratch root、别包路径
或路径 alias 在文件状态读取前失败。回滚从不递归删除安装 target：只有 target 仍是精确 after digest 时
才先原子 rename 到 intent 自有 discard，再原子恢复精确 before backup；partial target 被视为 operator
或未知字节并原样保留、失败关闭。目录暂时缺失不会被误判成 operator removal。Registry 分别维护
project 与 user-global 的严格安装清单，并为精确
项目上下文生成单一有效 catalog；project 的同 ID package 覆盖 global package 并产生 typed warning，
同一 scope 跨 namespace 重复仍在写入前失败。只要 project identity 已存在，即使其 package 损坏也
禁止 fallback 到同 ID global package。安装不修改
`prompt_profile.active`。全局配置候选中的 `prompt_profile.active` 只从 canonical global package
location 校验，项目配置、Task 和 Session 候选则从 global + exact project catalog 校验；两者都由
同一个 Registry 和 Resolver 执行，禁止用缺失 project directory 把合法 global package 误判为未知。

这里的写前保证以物理安装 scope 为边界：project 与 global 安装分别检查各自 scope 内的 namespace
唯一性；同 ID discovery issue 只有归属于本次目标 packagesRoot 时才可拒绝该物理安装，另一 scope
的诊断继续留在有效 catalog 中。两种安装共用 manifest-ID 跨进程锁来串行发布；global 安装不扫描注册项目阻止合法覆盖。不同项目
可以各自拥有同名 project-local package，扫描不会把它们合成一个 catalog，也不会因无关 ID 重复
阻止安装。平台从不扫描用户文件系统；从未注册的目录在首次打开时也使用相同的项目覆盖解析。

当前内置专家团的配置、选择、未绑定 runtime 与 Skill mount target 使用同一精确 ID 碰撞政策：
canonical physical installations 或 discovery issue 已声明该内置 ID 时，当前身份不可用。
显式 global runtime 只检查 global 安装；Project runtime 检查 global 与该 Project。已固定 Task 的精确
package revision 继续使用真实不可变 snapshot；该例外只适用于匹配 revision 的 mount target，
其他 mount ID 仍需通过当前安装资格校验。

Base 的原始请求、真实修订、权限与适用来源定义交付义务。Task 负责者直接执行普通交付；只有独立调查、能力、隔离或并行资源边界确实需要时才委派。来源读取、效果回执和审查结论具有各自对象、版本与时间范围；修复回到实际负责者，复核受影响义务及保留条件。查询空集只覆盖该查询，既有成功效果不能通过重放 create 修复。这些是 Agent 的判断合同，Host 不按业务含义替模型路由，也不将提示存在或固定流程节点数视为业务正确性证明。

真实destination合同为表达请求结果而强制要求的从属object、reference、container或state transition属于实际生产负责者（Task根角色或已委派Developer）的`destination_execution_dependency`，不得升级为Planner source authority。只有合同确实必需、值可由请求和已解析source机械确定且采用最小语义从属变更时才进入授权执行闭包；独立recipient、permission、account、financial commitment、publication、deletion、unrelated-record change、明确约束冲突或未决业务选择仍需独立authority。支持变更的真实receipt和最终effect必须进入Tester验收。

记录处理工作在实际负责者、确实参与的专业成员与Tester之间保持同一逐record obligation matrix：selection predicate、current processed/terminal state、required destination state、authority-triggered terminal action及additional notification/report。只有完整original outcome授权该target state、authority prerequisite闭合且destination contract支持时，communication才不得替代state mutation；evaluative、advisory、read、review、report或notification intent本身不授权mutation。processed marker只关闭request或authority明确由它完成的当前operation，其他明确义务仍保持开放，reclassification/repair需独立authority；terminal source state仍触发权威中精确命名该状态的action/template。该矩阵只存在于真实可见plan/Message，不进入Host gate或持久化workflow state。

- `expert-squad.jsonc` v2 声明 profile identity、package-root `capability_sets`、scheduler/dynamic-Agent `capability_refs`、可省略的 `virtual_workflows` 调度参考 和可选严格 `configuration.fields`，且 `namespace` 必须匹配父目录。每个 projection 只接受 canonical typed leaf ref 或一层 set ref；set 只包含 leaf。Workflow node 天然为 Task 级且每个 Task 只实例化一次；可选 Slice revision refs 只是 typed subject，不改变 node cardinality。Orchestrator 从真实 predecessor evidence、active Session、Task 并发容量与 ownership 自然决策，Host 不计算、持久化、自动准入或自动调度 frontier；
- `base_role` 只限定 runtime template 上界，不隐式授权 Tool。每个 worker 由平台追加唯一的 `worker-transport`，其中直接提供 Task Artifact 工具和 `read_agent_message` 原始参与者证据读取工具；后者与 scheduler 使用同一实现，从真实调用的 projected Task/Session 权限确定作用域，使用同一个 `sources` 合同读取当前 Task 的证据：`dispatch_result` 绑定真实物理终态事件命名的 final 及该 worker 的精确已接受输入轮次，正常结束、协调交接、错误和中止共用同一 Task/Project/Session/dispatch/descriptor 身份验证；协调交接的可读 final 不代表 Task 业务验收或 dispatch outcome 已成功，`dispatch_origin` 绑定既有 dispatch lineage 中根 Session 在派发 Provider step-start 前已完成的 Tool 请求与结果。根证据仅投影原始 Tool 事实，不把活动 assistant 文本冒充 final；请求和结果时间必须严格早于边界，同毫秒和晚到结果保守排除，缺项不能证明操作未发生。统一 `causal_part_reference_index` 与 `causal_part_message_inventory` 按真实 Message/Part 身份投影该输入轮次中同 worker 的可见 text 和 Tool，`part_type` 区分两类；`evidence_reads.field=text` 分块读取前段正文，sources 仍绑定已结算 final，不把早段消息提升为 final。其他 actor 和 reasoning 不进入正文目录，dispatch_origin 仍仅为根 Tool 事实。精确 Part 身份限制详细读取，并保留分页、分块与秘密脱敏；scheduler 不存在隐藏 transport，只有在其 `capability_refs` 精确声明 `capability:capability_set:platform:tool-registry:scheduler-transport` 时才获得只读 Task Artifact transport。平台 base set、scheduler transport set、package set 与 direct leaf 都在同一个 materializer 中展开，不存在 legacy projection、fallback、后置补授权或第二事实来源；
<!-- Recall | Round 11 Wave 61
用户要求在限定文件内落实 Slice AM 的 15 项修复，不写 Git、不改并行任务、不做界面自动化。
已读完整审计、Round 11 总方案、调度架构、平台能力集、编译器与消费者、领域发布测试及生成脚本。
全仓检索显示两个编写根共 122 包，四个生成器分别决定文件或字节，两个生成模板抑制类型检查。
实施顺序为先复用编译图校验贯通七类资产、质量诊断、类型生成与图像解码，再由插件统一引用及资源绑定，
校准工作流参考、角色证据和调度授权，最后统一已跟踪文件及规范字节并刷新载荷和分发元数据。
验收覆盖五种区域、九领域 64 类型、真实发布、三种 Office 资质、严格编译、拓扑、文档及未用代码。
主要风险为错绑资源和不同字节视图。无数据库或宿主调度变更，未观察到队列故障。外部服务及发布不在范围内。
-->
- 专家团必须自包含。可复用的包内方法以 package-local `SKILL.md` 交付，manifest 通过 typed package Skill `capability_refs` 只授予实际使用该方法的角色。调度器使用方法时也须显式授予。`light` 的方法仅供规划和调查成员使用，`research-studio` 的报告方法仅供分析、核查和写作成员使用。`automationbench` 依赖项目显式提供的外部工具和角色指令，没有独立包内方法，不要求空技能或调度器投影。平台 default Skill、README、selector、Agent prompt 或未被投影的同名文件都不能替代这一契约。模型可见资料只存在于一个显式投影 Skill 的目录闭包，工具专用的不可变模板和数据只存在于顶层 `assets/**`，并由 package tool 静态 import 进入内容寻址 bundle。运行时禁止解析 project/global 安装路径、回读源仓库、复制平行 authority、环境变量或路径 fallback。普通 Task 输入与显式外部服务仍由调用契约声明，不伪装为 package asset；
- manifest 的 `configuration.fields` 只声明 `text | boolean | secret` 字段形态，不包含值。值的唯一来源是 `Global.Path.data/expert-squad-configuration.json`，以 installation scope、project ID、namespace 与 manifest ID 组成的精确安装身份索引，并以原子 mode `0600` 写入；HTTP（Hypertext Transfer Protocol，超文本传输协议）和 Overlay 只返回字段声明、非 secret 值与 secret 的 `configured` 布尔状态。Resolver 只把精确 active package 的声明和安装身份带到其 package tool，工具调用时通过 `ToolContext.configuration` 读取；配置不得进入 prompt、隐藏消息、catalog secret、Bash、terminal 或进程环境。未投影 package tool 不存在调用面，因此 inactive package 不获得配置值；
- `selector.md` 是 Orchestrator-visible selector skill 的完整说明来源；
- Mission 的完整 stage graph 只声明可追溯到原请求、当前权威或明确前序产出契约的 semantic input；尚未执行的合法前序 Task 可声明 future Artifact role，依赖边仍在前序 accept 后才 dispatch。Mission 不把 audience、style、content、status、destination 等 outcome semantic 自行扩张为 taxonomy、结构字段、proof channel 或 platform control；
- `getLoadedBuiltInPackages()` 是内置 package 的唯一加载面，只返回 `EMBEDDED_EXPERT_SQUAD_IDS` 声明的五个内嵌包（默认任务动态包 `dynamic`、`base`、`advanced`、`research-studio` 与 `squad-sdk`）；不存在
  flattened built-in profile facade。非通用 squad 即使随应用分发，也只有经操作者显式选择 `project | global`
  scope 安装为明文 package 后，才通过 package discovery / registry / resolver 进入 catalog；
- 默认内置 `base` 的 `execution-verification` 由 Task 根负责者生产，唯一 worker node 是 `base-tester`，生产工具由包的 scheduler capability_refs 显式授予，普通文件/命令执行复用 Registry。`source-planned-execution-verification` 和 `planner-parallel-delivery` 只用于真实需要的专业来源调查或独立并行分工，保留其已声明依赖；不再因为动作不可逆就自动加一个 Planner。Researcher 从原请求和实际分工独立调查并在可见 final 交付发现与来源；只有已规划分区或真实下游合同需要时才读取 implementation plan，只有用户或下游合同要求持久报告时才发布 research report。Tester 从原请求和原始证据独立比较；当前可变状态或新矛盾需要新的有效观察，未变化事实可在原假设成立时复用。通用 shell/browser 工具不构成机械只读沙箱，不能以角色名称声称具备该保证。
- Base与AutomationBench共享不可逆destination contract选择边界：写入前比较候选接口的description、authenticated context、exact path/query/body字段与response/readback，使actor和目标owner绑定一致；authenticated-user接口只有在请求owner就是该principal或contract明确授权其代表目标时成立，ID/ack响应在request/auth context和defined readback能证明owner时合法。若mutation错误引入未公布actor/owner字段或与公开绑定冲突，不用该字段重试写入，而以destination read contract观察到的owner identity-field noun做一次精确只读目录查询；成功wrong-owner mutation不得继续create，可针对existing record做一次有界只读correction/rollback发现，仅在authority与contract均允许时执行，否则保留差异并失败。endpoint目录查询只使用API-native service/resource/action/identity-field nouns，AutomationBench多能力查询取允许的top-20；通用Base仅在loaded client支持时使用其最大有界limit和structured batch，否则采用client原生独立调用。业务值、受众、内容和抽象policy词不进入目录query；
- Mission 通过 `panel_query_task` 获取子 Task 当前的空闲观察，按原请求和阶段验收要求查询并完整读取所需产物，保留每个分块的 `artifact_read_ref`。
  查看参与者正文时，`panel_read_task_message.messages` 每批接受 1 至 8 对唯一的 `sessionID` 和 `messageID`。
  Host 在读取前后核对任务观察，返回实际参与者身份和可见文本，每批最多 30,000 个 UTF-8 字节和 64 个分片。
  起始 `byte_offset` 可省略或为零，正偏移须搭配准确的 `text_part_id`。未读完时原样传回 `next_messages`，直至 `complete=true`。
  核查工作代理的最终消息和相关工具证据时，使用 `dispatch_settlement` 中的 `outcome.final_message_id` 调用 `panel_read_task_dispatch_evidence`。
- Task Orchestrator在初始wake直接使用可见原始request，不把wake Artifact ID交给`read_task_message`；在source-planned专业工作流中，Planner visible final是协调边界，`base/implementation-plan`由真实下游Developer与Tester完整消费；普通直接生产不创建该plan。每个external mutation attempt的rejected/committed-intended/committed-unintended/corrected/rolled-back/residual receipt都保留在实际生产者的原始Tool记录、必要final和Tester独立判断中，后来正确mutation不擦除先前未回滚副作用。`read_agent_message.evidence_reads`公开单次aggregate 30000字符预算并要求复制Host返回的Message/Part身份；每项省略limit时计入8000字符，即使字段实际更短。4至8项读取须显式分配预算（8项各3750可用满30000），超限typed error包含requested_total/default_limit/max_total；
- 内置 `advanced` 的 manifest v2 投影完整的十四 Agent 软件开发团队，包括 package-owned 的 Build `implementation-engineer` 与 Delegated Worker `test-engineer`。每张交付图保留 Requirements → Architect 依赖并按真实 typed capability grant 分配 repository read、web research、executable discovery/mutation、independent readback 与 Artifact review；`researched-planned-delivery` 在外部 web 事实会改变需求时让 `research-investigator` 先于 Requirements，普通 `planned-delivery` 则把动态 client source 交给 implementation/testing owner。RequirementSet 与 Slice acceptance specs 保留 candidate-source closure 和 action-matrix contract；外部状态的直接验收由具备执行/读回能力的 Tester 从 raw authorities 独立重建矩阵后完成。无 shell/client 的 `system-integrity-reviewer` 依赖已结算的 Test evidence，再独立审计 requirement coverage、authority closure、action-matrix mapping、freshness 与 contradiction。Agent 身份、职责、依赖图和协作提示全部由 package 拥有，不进入 host Core prompt、Delivery Slice 控制工具或 runtime template；
- 内置 `research-studio` 投影 Planner、Deep Researcher、Evidence Analyst、Fact Checker 与 Report Writer 五个精确身份，分别以 direct-writing、evidence-synthesis 与 full-research 三种可选协作参考 交付可引用研究报告。其共享 `analysis-report-quality` package Skill 连同固定报告模板和 Draft 2020-12 JavaScript Object Notation (JSON) Schema 完整内化在 package 闭包内，并只投影给 Analyst、Fact Checker 与 Writer；Analyst 先生成可复现计算证据，Fact Checker 独立复算，再由 Writer 从同一结构化模型派生 Markdown 与集成 Hypertext Markup Language (HTML)。浏览器可见报告必须由 Writer 和 Orchestrator 分别读取真实 `browser_preview_capture` 图像完成两次人工视觉复核；它不进入 payload、Market 或项目 provisioning；
- `universal-build` 是平台唯一通用实现/修复身份：明确的有限改动与已规划交付均按 Task workflow node 调度，并可携带精确 Slice revision refs；它由 Resolver 只投影到 scheduler dispatch inventory，不属于 Advanced 或任何外置 package；同一个 `build` runtime template 只提供 typed adapter Application Binary Interface (ABI) 种子，不构成运行身份；
- 动态 Agent identifier (ID，身份标识) 的共同语法及保留身份由 `@opencorvus-ai/util/dynamic-agent-id` 唯一定义，SDK 包准入与运行态复用同一 schema。`user` 专属于人类消息作者，与 `orchestrator`、`shared` 一同禁止声明为动态 worker；SDK 另保留包内 `universal-build` 禁令及现有1..64长度，平台运行身份仍合法。冲突的包、worker identity、runtime override 或 skill mount 在当前准入返回明确校验错误，不自动改名、改写历史消息或增加兼容路径；
- Advanced 的 `planned-delivery`、`researched-planned-delivery`、`evidence-investigation`、`greenfield-interface-delivery`、`greenfield-interface-visual-delivery` 和 `reference-interface-delivery` 是六张不可变 manifest v2 scheduler contract 图；researched 图只用于一个 load-bearing external web evidence gap 必须先于 Requirements 的非界面交付，禁止把 `research-investigator` 当作选中图之外的 optional node；greenfield 图自带完整需求、架构、原创界面设计、工作量复核、真实渲染复核与界面完整性谱系，不需要参考 URL，也不得与非界面 planned 图重叠选择；只有 reference 图要求 `interface-investigator` 与一个 operator 已提供的 source URL。Orchestrator 可见地选择精确图后必须完成全部声明 node/依赖，但这些图不是 host 执行引擎、状态机、active/default workflow 字段或持久化进度；
- 激活任意其他 squad 会完整替换当前 Base、Advanced 或 Research Studio 投影，不继承或组合它们的 Agent、prompt、skill、tool、mount、MCP resource 或 virtual-workflow contract；
- 每个 active squad 都由 `PromptProfileResolver` 获得平台 `universal-build`，且只进入 scheduler 当前投影的委派工具 schema；manifest、virtual workflow、catalog member、public `projected_agent_ids` 和普通 worker surface 都不得声明或显示它。review / acceptance evidence 已证明需要修改 repository 时，Orchestrator 通过 prompt 自然选择负责的精确领域 producer，或在没有更窄责任时选择 `universal-build`；host 不加 route gate。领域 package 可以声明真实实现 Agent，但不得把它包装成平台兜底 Build；
- manifest `version` 严格使用 `YYYY.MM.DD.N`，其中 `N` 是该 Squad 在该日的正整数修订序号；Registry 拒绝任意 SemVer、裸日期、时间戳、伪日期和零/前导零序号；
- `PromptProfileResolver` 负责把 Task 创建时绑定的 active expert squad 精确 revision 投影成 scheduler
  capability、worker capability、active scheduler/worker production skill grants、package tools 和 scoped
  package MCP providers。Selector metadata 只进入 Task 规划和安装管理 catalog，不进入已有 Task 的运行时
  tool 或 skill surface。Mission 的跨 squad 阶段切换必须创建下一个显式 `promptProfile` 的固定 profile
  Task，禁止修改既有阶段 Task。Task 创建事务会冻结 active profile 与精确 package revision；同 ID 的
  后续 wake 从创建绑定 revision 恢复，不读取已安装 package 的较新 bytes，任何换 ID 请求都返回 typed
  conflict，并要求创建新 Task。
  低层 `CreateTaskInput` 要求调用方传入非空 `promptProfile`，明确指定所选专家团。root Session 在 Task row 可见前原子持久化
  创建快照与显式 active ID；进程中断不能留下缺少 profile owner 的可执行 Task。
  Session config writer 从 Task-root ownership 与创建绑定校验 profile 不变性，禁止 caller 可选 guard；
  workflow binding writer 必须在同一事务证明 workflow package revision 等于 Task 创建绑定。
  Selector metadata 不进入普通 `Skill.all()`、production `skill` tool、worker grants 或 runtime hashes；
- Registry identity discovery 只读取每个外部 package 的 manifest 一次，并从同一份 raw manifest
  生成 declaration inventory。Resolver 的 list/search surface 每页最多二十个 bounded index entry，
  只含 identity、显示字段、product pillar、system role 与物理来源；README、selector 正文、workflow、
  Agent、Skill、tool、MCP、绝对路径与 package digest 不进入该 index。一个精确 planning inspection
  只返回所选 Squad 的 bounded selector guidance 与一页 workflow summary；Settings exact detail、
  active runtime、collision proof 才读取一个精确 package tree。Catalog revision 覆盖每个物理
  identity 的完整 manifest declaration revision，package version/workflow/selector 变化会使 cursor 与
  inspection cache 一起失效；project/global scope 顺序 canonical，consumer 禁止原地修改 Registry cache；
  项目搜索、全局撰写器搜索、诊断和精确检查共享不透明目录游标契约。无法解析或不属于当前查询的游标
  返回 400 `ExpertSquadCatalogCursorInvalidError`；同查询的旧修订返回 409
  `ExpertSquadCatalogRevisionConflictError`，客户端从当前第一页重新读取。分页游标不作为执行绑定；
  市场保留独立的 bundled 声明、当前安装投影与查询，复用同一个游标编解码与错误契约。市场路由同时
  保留参数验证和原有包错误结构；
- `active_agent_projection`、scheduler、各 active agent 和 `active_skill_projection` 的 `projection_hash` 才表示有效运行投影。Scheduler hash 覆盖 `virtual_workflows`，worker hash 覆盖其完整 projected resources；声明 hash 与运行 hash 字段不同，禁止用声明摘要冒充运行身份或缓存键；
- 每次被选中的 built-in/project/global package 都按 manifest identity 与完整内容 digest 物化到
  `Global.Path.data/expert-squad-package-revisions` 的持久化 content-addressed revision。Task binding、
  Orchestrator wake、fresh worker 与 existing Session 只解析该精确 revision；existing Session 的
  `WorkerTurnDescriptor.packageRevision` 与新 Turn 不一致时返回明确 stale-identity error，不能把同一
  Session 漂移到新 package bytes；
- Registry 的唯一不可变包发布器使用现有原子 rename-no-replace。竞争错误发生后立即验证精确
  target 的完整内容；合法已发布 revision 收敛到同一 target，仅清理本次 staging。只有 target
  确实缺失且实际错误属于瞬时文件争用时，才按现有文件重命名 attempts/delay 配置有界重试。
  损坏或不可读 target 保持真实错误，不能仅凭目录名接受；最终内容验证与 pinned revision 不变。
  通用重命名重试仍服务 Git index 与 Project 恢复，不能用它延迟接受已完成的包发布；
- `capability_projection.scheduler` 是固定 host Orchestrator 的唯一 package 配置面；它不是 worker identity；
- `capability_projection.agents.<agentID>` 的 key 是唯一动态 worker identity，也是当前委派条目 `dispatch.target` 的精确 literal。`base_role` 只选择 core prompt、model、tool、session、adapter 和 runtime template seed，不能反向推导或替代 `agentID`；
- 每个 worker 的 canonical resource root 是 `agents/<agentID>/`。Prompt 与 typed Skill/Tool/MCP `capability_refs` 必须由同一个 projection 显式声明；未知 kind/source/owner、orphan directory 和未投影资源直接失败；
- manifest 不存在 top-level `agents`、`virtual_agents`、`team` 或 dispatch identity 面，也不存在 `virtual-agents/**` resource root；动态身份只来自 `capability_projection.agents.<agentID>`；
- Expert Squad 的核心契约是包身份、精确 Agent identity、工具/Skill/MCP 能力授权和领域证据契约。`capability_projection.virtual_workflows` 可省略；其 strategy/guidance、node identity/depends_on/when/repeat_until 是模型参考，不是执行状态或 Task 全局绑定。参考允许 DAG（Directed Acyclic Graph，有向无环图）、局部循环、多路选择与 adaptive 组合；仅显式 DAG 在 SDK 中校验无环，所有已声明引用仍必须闭合。工作流的完整当前契约见 [Expert Squad scheduling](expert-squad-scheduling.md)。
- 新 source package 通过唯一 `validateExpertSquadPackageDefinition()` 与 SDK writer 原子物化，再走 Registry validation 和显式 Manager import。平台只校验数据形态、身份与 typed ref/set/resource closure；不限制 Planner 先行、固定人数、强制全链或指定拓扑。Orchestrator 基于真实输入、权限、容量、资源冲突与验收自然选择派发、条件分支、并行和局部继续。
- 未手动选择或显式配置专家团的新 Task 使用内嵌 `dynamic` 默认包，自动产生任务内专家名称、职责、能力来源和交付边界，并映射到真实 capability envelope/独立 Session/dispatch。手动选择保持所选包，既有 Task 保持固定 revision；默认路径不写入或安装新的专家团包。
- 普通执行、Mission、Task scheduler 和 projected worker 的每次流式请求都经 `LLM.composeSystem` 附加唯一 `verification-discipline` prompt fragment，包括自定义和 complete-system prompt；原生 tool-free helper 保留独立提示。该共享契约禁止无有效证明对象的哈希验收，即使输入、附件、包或旧清单要求了它；真实协议和不可变资源完整性保持。重复失败或相互冲突的结论须读取实际 Tool 输入/输出并比较目录、版本、checker 和结果，更新因果修复动作；不新增 Host 重试计数器、调度 gate、影子状态或合成消息。修改验收时明确区分删除无效检查与检查通过，保留真实未完成要求。
- 同一共享验证契约按用户承诺选择检查，区分开发样例、合法输入合同与最终交付入口；可复用能力须覆盖合理合法变化并从独立依据核对真实结果。最终打包/提交入口、运行依赖和输出须由实际消费者执行；完成声明明确已验证范围、未知与矛盾。直接执行、委托、独立复核和最终接受沿用同一原则；公开 `manage_task` 及其完成摘要 schema 引用此契约，工具交易仍只记录模型的接受决定，不充当业务正确性门禁。提示投影测试只证明传递，跨格式真实程序验收另保原 trace 和独立消费结果。
- 用户界面的 Goal 是 versioned Delivery Slice contract，只提供目标、验收、owned paths、priority、kind 和精确需求/契约引用；它没有 execution、status、retry、workspace、`depends_on` 或 readiness ancestry。`workbench/board.ts` 按修订关联派发会话、活动会话、证据和审查结论。这些事实分别投影，审查通过本身不代表该修订已获验收。ContractGraph 只保存 producer/consumer interface contracts，不能推导调度顺序；未发布项目只有这一种严格结构，不声明协议代际。

专家团开发复用现有 `@opencorvus-ai/sdk`，不建立第二套 manifest schema、package loader 或
archive 实现。`squad-sdk` 是与其他 canonical embedded 团同级的 embedded system
package，也是异构算法导入与 SDK 专家团生成的唯一 capability package，显示名称固定为
`Generate Expert Squads`；干净应用 catalog 无需 payload release 即可选择它。普通 Chat、
Base 与 Advanced 不再投影 authoring/import Skill 或写入工具。Task 选择 `squad-sdk` 后可参考
`sdk-authoring` 或 `heterogeneous-import` 协作建议。它的 package-local method Skills 只属于
该 active package，不是全局可选 capability identity。Composer 只把它作为普通 Expert Squad catalog
条目显示并写入 `@squad("squad-sdk")`；manifest 的 `system_role: "expert_squad_generator"` 是 catalog 与
User Interface（UI）统一特殊标识的唯一语义来源，界面使用现有 Icon/Badge primitives，禁止按 label
或目录猜测。禁止恢复独立 authoring Action 或全局 authoring Skill 入口。
`expert_squad_author` tool
向模型暴露由 SDK identity/graph/resource leaf schema 与 Host runtime-template identity 组合出的
compact structured blueprint：README、selector、scheduler 与 Agent prompt 作为内联 text，Host
确定性投影 canonical manifest path 和 package file tree，随后构造唯一 SDK package definition
并交给同一个 SDK writer、Registry validation 与显式 Manager import；该 tool 只是对话
transport，不实现第二套 runtime schema、writer、loader 或安装路径。package-local authoring Skill 携带一个由相同
结构化 tool schema、SDK validator 与 Registry 正向校验的完整 definition contract，
用于呈现 canonical field、runtime template 与 package path，而不复制合法性实现。
Mission launch 把当时授权的精确 ID 集合固定为整个 Mission 的 held-Squad authority。Mission 通过
每次最多五项的 `capability_search` 检索该 frozen set，再用 `panel_expert_squad_inspect` 读取一个
精确 held Squad 的一页 planning guidance；完整 held catalog 从不写入 tool result 或 Session frontier。
Mission Session 的首次数据库提交就是唯一身份提交：`kind="mission"` 的 Session row 与同事务
`session.created` occurrence 已携带 canonical `metadata.mission.id`、channel key、cwd、product pillar
和 immutable held-Squad snapshot。SQLite 对同一 project、directory、Mission ID 只允许一个 row，
并拒绝缺失或事后改写 Mission ID；进程内锁不是唯一性 authority。`missions/<mission-id>/` runtime
directory 只是可重试的 derived state，若文件系统创建在 Session 提交后失败，重启会复用同一完整
Session 再创建目录，不新增或推断 orphan Session。
Core Mission search diagnostics expose the held count, pillar-filtered visible
count, Mission product pillar, catalog revision, and bounded result count. A
zero result therefore distinguishes held authority, pillar/catalog visibility,
and query matching without enumerating the held identifiers or broadening the
immutable snapshot. Non-empty kind, next-owner and owner filters are conjunctive;
omitted or empty filter arrays do not narrow that authorized occurrence view.
Every new completed capability search exposes a `search_window` derived from the
same authorized reducer: `candidate_count` after structural filters,
`matched_count` after query matching, `returned_count` after the five-result bound,
and `complete` for that query/filter combination. A blank browse is only its first
bounded window, not an inventory of all available capabilities. Counts do not
expose identities outside the caller's authorized view or broaden execution.
This interpretation belongs to the shared catalog search reducer, not a caller
retry or permission expansion. Completed search receipts retain their exact
stored result on replay, including results from older search semantics. When the
complete structural candidate set is non-empty and the requested next-owner
kinds remove every candidate, the completed search additionally reports that
incompatible intersection and its compatible next-owner kinds; it does not
select a Squad, broaden the query, or retry on the model's behalf.
For a Mission caller the persisted Mission product pillar is canonical even if
the model supplies a contradictory request filter; diagnostics expose that
requested pillar separately while search remains inside the canonical pillar.
Composer 中一个或多个可见
`@squad("<id>")` 引用只授权这些 ID；没有 Squad 引用时，包括只选择
`@mission("<name>")`，launch path 把当时全部已安装 Squad 的精确 ID 快照持久化。后续新安装不会
扩展该 Mission；Host 中央 Task 创建 authority 同样要求显式 `promptProfile` 属于该快照，错误只返回
count/hash 而不枚举 held IDs。Mission Skill 只约束编排，不增加、生成、安装或
替换 Squad authority。每个阶段只能选择 held set 中一个能以正向 catalog guidance 完整拥有
outcome、deliverables、responsibility 与 acceptance boundary 的 Squad。

Mission 不自动生产 Expert Squad，也不能把普通 Expert Squad authoring capability 当成越权路径。
对话驱动的显式 Squad authoring 仍由获得明确 operator 授权且固定选择 `squad-sdk` 的 Task 使用
`sdk-authoring` workflow 与唯一 tool 完成。Generate Expert Squads 的 authoring surface 只有一个
安装结果：Host 显式把生成物导入当前项目 canonical `.opencorvus/expert-squads/<namespace>/<id>/`
root，使成功 receipt 对应的 manifest ID 随后出现在当前项目 Registry catalog；tool input 不再暴露
project/global 分支。SDK authoring 与 heterogeneous import 都在同一原子 Manager transaction 的 staging tree 内写入
Host-owned `.opencorvus-meta.json`，source folder/ZIP 不得提供该保留文件；元数据记录固定 generator Squad、精确 Task、scheduler Session、生成时间、
生成方法以及适用的 source/mapping digest。该文件是 project execution provenance，不进入 portable
package digest 或 export；Registry 是唯一 reader，存在但损坏时必须报告 discovery error，禁止忽略或
回退为普通安装。该行为只完成项目安装，
不修改 `prompt_profile.active`，也不创建第二套 package writer、catalog 或同步副本。旧的 write-capable
`/multica/import` HTTP 路由已删除，read-only catalog/preview 仍服务 evidence collection，实际写入只允许固定
`squad-sdk` Task 的 `multica_import` tool。其结果只有在后续
Composer 选择或新的“全部已安装” Mission 中才进入 held set。当前 Mission 若没有任何 held Squad 能拥有某个依赖阶段，必须保留该
阶段、验收义务与 blocker，完成所有独立可接受的已授权阶段后请求 operator 重新选择权限。catalog /
Registry 故障、现有 package 损坏、凭据、model、permission、dependency 或 network 缺失属于原
owner 的修复面，也不能被解释成新增 Squad authority。

Registry 的 `package_digest` 对完整 validated package tree 的 canonical relative path、byte length 与
exact bytes 做稳定摘要，覆盖 prompt、Skill、tool、MCP、asset、README、selector 和 manifest。
它与仅覆盖 catalog declaration 的 `declaration_hash` 是不同身份。Manager 在同一 manifest-ID install
所有 package publication 只由 Manager 的 manifest-ID 跨进程锁内 primitive 执行。create-only 重试时，
同 ID、同 exact scope、相同 `package_digest` 返回 `unchanged` 回执而不重写；不同 digest 返回 typed
conflict。任何替换或恢复都必须携带 `expected_current_package_digest`，Manager 在锁内重新读取当前 digest
并执行 Compare-And-Swap（CAS，对比后交换），成功后返回 before/after 完整 revision 回执。通用
`replace` boolean、锁外预检查和无 CAS 写入入口均不存在。

Expert Squad Manager 的 import/install/update 结果返回 canonical installed `version` 与
`packageDigest`。Market 同时返回 bundled `package_digest`、每个 installation 的
`installed_version` 与 `installed_package_digest`；`update_available` 在 version 或 digest 任一变化时为
true，因此同版本的本地 byte drift 也会成为明确更新事实。
Node-only `@opencorvus-ai/sdk/expert-squad-authoring` 只负责把由生成 OpenAPI
类型约束的 manifest 和调用者文件写入一个全新目录；它拒绝不安全路径、重复路径和覆盖。
SDK（Software Development Kit，软件开发工具包）的 `expertSquadAssetPath()` 生成唯一顶层
`assets/` 路径；folder/ZIP import、export、payload release 和 Registry 对同一完整文件闭包做字节保留，
package-tool bundler 只允许从显式 package tool/lib 依赖图静态导入该闭包中的受支持文本/JSON 资源。
`@opencorvus-ai/plugin` 的 `tool({ args })` 在 package bundle 自己的 Zod runtime 内一次性构造完整 object `inputSchema`；Resolver 只投影该 schema，不得在 host Zod runtime 中从跨 bundle 的 field schema 二次拼装。
`client.expertSquad.validateFolder` 通过项目作用域后端调用同一个 `ExpertSquadRegistry` 做只读
语义校验，不安装也不激活；显式安装仍只走 `ExpertSquadPackageManager` 的 import 路径。
SDK 的 `validateExpertSquadPackageDefinition()` 是所有新建专家团共用的 authoring hook：在写盘前校验
workflow identity/引用/依赖/无环拓扑、Goal/Integrity dispatch 语义、canonical package path、
manifest 文件所有权，以及 README/selector/projected prompt entrypoint 的存在性、UTF-8 文本类型、
非空内容和 owner path。`renderExpertSquadPackageFiles()` 与 `writeExpertSquadPackage()` 都经过该入口；
portable template 与 Multica import 只调用这个 writer。SDK 的
`validateExpertSquadManifestDispatchTopology()` 同时由 Registry、collaboration 与 source-capability
校验复用；严格 manifest shape、identity/version、configuration、runtime template 与资源闭包只由
Registry schema 和 package loader 校验，SDK 不手写第二份 schema。所有 workflow
node 都是 Task-level；node 可引用受影响的 Slice revisions，但不得按 Slice 扩增实例。
SDK 的 `validateExpertSquadCollaboration()` 只校验一个或多个 manifest 之间的静态 Mission Task 契约：
定义必须至少包含一个 stage 并声明 `stage_execution: "mission_task"`；每个 stage 引用精确 squad/workflow、只依赖更早 stage、消费可达的
可见 evidence 并拥有唯一输出。整个 fixed-profile Task 拥有 stage，workflow_id 只是可选参考，禁止再指定一个 worker 冒充 stage owner 或 repair owner。Stage workflow 可以先有
Task-level requirements/architecture 与 delivery。它不安装或选择 package，
不创建 Mission Task/Delivery Slice，不 dispatch agent，不保存 step/state，也不自动流转。组合运行时只使用
Mission-owned fixed-profile Tasks、Task-local Slice revisions、可见消息、每个 Task 的 `prompt_profile.active` 和
Resolver 投影；领域 squad 只规划并交付自己的阶段 Task。
SDK 的 `validateExpertSquadSourceCapabilities()` 校验仓库唯一 source-capability contract：每个 source
路径只能被一个 active role、imported Skill closure、native tool replacement 或 pipeline asset 认领；
typed agent owner 必须解析到精确 squad/agent，pipeline owner 必须解析到精确 squad、collaboration 或
声明的平台 surface，native surface 与 collaboration 引用也必须闭合。原始 pipeline step group 还必须
逐组绑定到已校验 collaboration stage、平台 surface 或明确 unavailable capability，不能用一段人工说明
代替归属。SDK 只检查摘要格式；仓库文件系统审计负责核对文件数与 SHA-256（Secure Hash Algorithm
256-bit，安全散列算法 256 位）真实内容。该合同只证明 source inventory 与当前 package owners 的静态
闭包，不安装资源、不访问 source root、不 dispatch workflow，也不把缺失的外部协议标记为可用。
条件交付与恢复路径必须拆成不同的 SDK 校验 collaboration definition，禁止在主交付定义中放 optional stage。Mirror Prism 只有一个 `mirror-prism-ainvest` 主定义并只创建一个固定 `prism` Task；其 lean manifest 描述 19 个候选能力节点，实际调度以用户目标和证据契约为准。任意授权参考页面只是子系统发现入口；Mirror Watch 与 general researcher 必须形成唯一、证据驱动的 `subsystem_closure`，覆盖完成业务能力所必需的全部关联子页面、共享 shell/service/data/state、导航边、deep-link/return/recovery 路径和端到端 journey。单页面只有在证据证明没有必需关联页面或跨路由延续时才构成闭包；页面文件只是内部工作单元，不能单独验收。随后强制 AInvest mapper 把相关 AInvest 产品能力、Nova 语义 token、组件、资产、交互、行情颜色、合规和 light/dark 规则投影成唯一带引用的 `prism/ainvest-product-design-authority` Artifact；Wiki 只投影给 mapper，所有下游 Agent 消费该 Artifact。普通 `mirror-prd-stage-planner` 必须同时选择参考系统合同与 AInvest authority，再发布唯一 `prism/delivery-plan`；该 plan 在 PRD、设计、实现与 review 间保持 closure member equality、共享 owner 和 material journey 联合验收。Planner 不创建 RequirementSet、ContractGraph、Goal、Delivery Slice、phase Task 或 workflow state。Prism 只拥有 AInvest 原创产品设计，Planner 固定 `frontend_design_mode: greenfield_original`；参考页面只作为产品结构、行为、数据、可访问性观察和 adopt/defer/reject 灵感，不能成为 screenshot/region/geometry/style parity authority。clone、replica、port 与高保真复刻由独立 `frontend-replica` Expert Squad 拥有。Prism 的设计、代码和 MirrorTest 视觉复核只比较 AInvest authority、Product Requirements、批准的 Prism AInvest 原创设计与当前产品截图，并必须启动真实组装后的子系统、遍历所有 closure member 和 material journey；孤立 preview、placeholder destination、断裂导航或 state discontinuity 都不是完整交付。`mirror-design-page-designer` 通过自身 manifest 投影显式获得 `default/skill/design-taste-frontend`，作为仅限 Prism 的试点；该授权不从 `frontend-design` base role 推断，也不扩散到其他 Prism Agent、其他 Expert Squad 或 native runtime template。每个 Prism Task 都绑定 Mission provision 的 canonical AInvest child repository；不存在 generic destination 或第二个输出身份。Mission 不复制节点状态，也不按 phase 创建或切换 Task。MirrorTest 分类后的非视觉与视觉产品缺陷分别选择固定 `review-debug/debug-repair` 与 `review-debug/visual-debug-repair` Task，随后创建新的固定 MirrorTest retest Task。测试资产缺陷仍由 MirrorTest 修复，错误上游 artifact 返回统一 delivery Task 或精确 recovery Task。
仓库便携模板由根 `script/generate.ts` 调用同一 SDK writer 生成，因而示例和生产 authoring
接口不会形成平行文件树实现。

### Squad / Skill 更新来源

已安装 Squad 与 Skill 的更新只有两个显式来源：`builtin` 和 `server`。caller 必须在
`POST /expert-squad/update` 或 `POST /skill/update` 的 `source` 字段中选择其一；更新失败直接返回错误，
禁止在两个来源之间 fallback。Squad 更新还必须携带安装时的精确 `project | global`
`installationScope`，Manager 只替换该 scope 中已存在的同 ID package，不改变
`prompt_profile.active`。Skill 的 builtin 更新只重写生成的 builtin cache；server 更新只替换当前
Skill inventory 中同名且 writable 的目录。
显式卸载会把项目配置与未绑定 root Session 引用替换为 Base，但已经拥有 workflow occurrence 的
Task root 保留其 frozen active ID，并继续从持久化 content-addressed package revision 解析原闭包；
卸载不能改写已发生执行的 package owner。

`builtin` 来源分别读取生成的 `packages/opencorvus/generated/expert-squad-payload.ts` 与
`packages/opencorvus/src/skill/builtin-payload.ts`，完整替换目标目录，
因此本地残留文件不会保留。`server` 来源共用 `package-update/client.ts`，唯一配置为
`package_updates.server_url`。客户端按 kind 和 identity 请求相对路径
`v1/expert-squads/<id>` 或 `v1/skills/<name>`，并严格接收
`{ kind, identity, version, sha256, archive_base64 }` JSON（JavaScript Object Notation，
JavaScript 对象表示法）信封；kind、identity、canonical base64 与 SHA-256 摘要任一不符都会在写盘前失败。
Squad 还要求信封 `version` 与归档 `expert-squad.jsonc` 的 version 完全一致。当前没有部署默认服务器，
未配置 `package_updates.server_url` 时 server 更新明确失败，不存在隐含公共地址。

Expert Squad 目录更新使用同目标父目录内的 staging/backup/rename 原子替换路径：新归档先完成解析、
身份与内容校验，随后才移动旧目录；安装后校验失败会恢复 backup。普通 Skill 的 Market 安装、文件导入
和 writable server update 则共用一个以完整 catalog 为 subject 的 durable publication occurrence：在第一次
authority rename 前持久化有序目标集合、每个目录的 before/after digest、由 occurrence ID 确定性派生的
staging/backup 路径、更新类型和 global config revision。全部目标精确达到 after digest 后才发布 catalog
phase，再幂等提交同一 occurrence 记录的 path/policy 语义并发布 configured phase，最后写 committed receipt；
未形成完整 after catalog 的 occurrence 只能按精确 digest 恢复完整 before catalog 并写 rolled-back receipt，
任何 foreign bytes 都保留并阻断恢复。所有 Skill catalog projection 先在跨进程 catalog owner 下收敛 open
occurrence，并以全部 terminal receipt identity 的稳定集合摘要作为进程内 Skill/global-config/inventory cache
revision，因此另一个 backend 不能继续投影 mixed 或 stale catalog。所有 global config writer 使用同一个 `catalog owner → config
file owner` 锁序，并在修改配置前先收敛 open Skill replacement；replacement 的 before/configured revision
会对真实磁盘配置和语义 effect 重新校验。每增加一个终态都必然改变 cache revision，不依赖 caller wall clock
或 UUID 顺序。同进程 catalog 竞争遵循[数据面的 subject 准入合同](02-data.md#durable-publication-subject-准入)，
已排队的读取应先于后来接受的配置写入取得原文件 lease。Overlay 只展示来源明确的更新按钮，调用成功后重新读取
catalog/market 或 canonical Skill mount matrix，不维护本地 shadow 状态。

Expert Squad Market 只从严格 bundled declaration 和已安装 package identity/location 投影
`installation_scope`，不把 boolean installed 与 scope 维护成两个来源。Market、builtin install/update、
payload release、folder/ZIP validate/import 是 package provisioning/repair 控制面：它们仍要求精确项目
directory，但服务端只进入 project identity context，不执行完整 runtime bootstrap。因而旧 manifest 可以继续被
catalog 严格拒绝，同时用户仍可从 Market 按已安装 scope 显式执行 builtin replacement；catalog、activation、
export、uninstall 和普通 runtime routes 执行完整 bootstrap，但 bootstrap 只发现 canonical embedded 团、
已安装 package 与待恢复的 replacement intent，不安装或协调 repository-hosted payload。这里没有无条件
自动覆盖、默认受管更新、旧 schema 兼容或 source fallback；显式安装与替换只走
`ExpertSquadPackageManager` 的严格原子 compare-and-swap 与持久 replacement-intent 恢复实现。

搜索本地化投影复用 `EMBEDDED_EXPERT_SQUAD_IDS`、内置 namespace 与当前 payload 包的完整
namespace/id 身份，在唯一生成器中合并后读取既有 reviewed 翻译。Payload 字节库存排除 embedded
包，不代表搜索库存排除它们；生成器不引入第二份嵌入包名单或改变安装与 capability 授权。

`generate-expert-squad-localization.ts` 是该审校内容的唯一生成入口，同时产生原后端搜索投影和
Overlay 的静态顶层说明资源；两者均从现有官网中文作者模块读取，不写入 package payload。
界面说明按精确 namespace/id 与规范 manifest 的完整原 description 绑定，不能用显示名称、
关键词或源码摘要推断用户包身份。显示层在当前界面语言为中文且原字段完全一致时使用该译文，
其它作者原字段保持真实。品牌、包身份、提示词和原件正文不受显示翻译影响。

Installed Expert Squads 在读取 runtime catalog 前调用 identity-only `POST /expert-squad/repair-bundled`，
直接替换有当前 bundled namespace/id 来源且 manifest 数字 schema version 低于当前版本的安装，然后依据真实
receipt 弹出版本、安装 scope 与备份提醒。它不是普通 bootstrap 的隐式写入，也不是通用自动升级：当前 schema
下的用户修改、第三方来源、未来/未知版本和有歧义的身份不属于自动修复目标。旧安装只按 canonical identity
与原始树 digest 检查，替换前将原文件保存到现有 content-addressed revision store；incoming payload 仍必须
通过完整当前 schema 与运行资源校验。持久 replacement-intent 的恢复按精确树 digest 识别旧备份，不把旧
manifest 的格式拒绝误判为文件清理了一半。没有旧格式执行器、字段转换层或第二套安装来源。

### Built-in Skills —— inventory 与运行投影分离

普通内置 Skill 的可审查准源位于 `packages/opencorvus/src/skill/builtin/**`，构建前由
`packages/opencorvus/script/generate-builtin-skill-payload.ts` 生成唯一的
`packages/opencorvus/src/skill/builtin-payload.ts`。
生成描述符保留每个 `SKILL.md`、supporting file、许可证和 provenance；运行时不联网下载。
Skill frontmatter `name` 是身份准源，包含 `:` 的名字使用完整身份的 SHA-256（Secure Hash
Algorithm 256-bit，256 位安全哈希算法）摘要作为 Windows-safe cache 目录名，摘要不构成别名。
普通 Skill inventory 对来源采用一个明确的 authority 顺序：内置 Skill 拥有最高权威，OpenCorvus 自有
`.opencorvus/{skill,skills}`、显式配置 path/URL 与显式安装来源保持严格 Schema 校验；自动兼容发现只扫描
`.claude/skills`、`.agents/skills`、`.codex/skills` 与 `.dsh` 等外部目录，属于非权威可选输入。外部自动候选无法解析或读取时
记录 `Skill.Warning` 和日志 warning 后忽略；同一作用域内多个自动候选声明同一 `name` 且无法确认同源时全部隔离（`duplicate_external_skill`），禁止按扫描顺序
任选一个；显式来源与自动候选同名时，显式来源成为唯一 catalog entry 并记录 `external_skill_shadowed`
warning。显式来源无法解析或读取时记录 `invalid_explicit_skill` warning 并忽略该文件；显式来源与内置 Skill 同名时由内置 Skill 保持权威并记录 `explicit_skill_shadowed` warning；多个显式来源声明同一 `name` 时隔离全部冲突显式定义并记录 `duplicate_explicit_skill` warning（仅内置随包资源出现重复规范路径时直接以 `SkillInvalidError` 失败）。`Skill.warnings()` 与
`Skill.all()` 读取同一个 instance state，不形成第二份 inventory。项目 bootstrap 只在 Chat
`skill_refs` 非空时枚举 inventory；未引用 Skill 的 Chat、Provider 与其他项目路由不会因为无关的 Skill 目录解析而阻塞，真正访问 Skill catalog 时完整返回有效条目与诊断。
普通 Skill 与专家团 package Skill 的 frontmatter 都只投影 OpenCorvus 已声明的字段；其他字段由
同一 Zod object schema 在解析时 strip，不阻断 Skill inventory 或 expert-squad catalog，也不因此
获得运行语义。`metadata` 只投影字符串值；对象、数组、数字、布尔值和 null 等不支持的 entry 被
同一 schema 丢弃，既不获得运行语义，也不阻断 Skill inventory、mount matrix 或 catalog。其他已
声明字段仍按 schema 校验，类型或值非法时继续返回带来源路径的解析错误。
`platforms` 是 Hermes 可移植扩展，唯一公开值域是 `windows | macos | linux`；Node.js 的
`win32 | darwin | linux` 只在 Skill mount eligibility 边界映射一次，不能写入或导出为 Skill metadata。

当前全局内置 inventory（唯一真源为 `src/skill/builtin-payload.ts`）包含 11 个内置 Skill：`archify`、`browser-use`、`computer-use`、`design-taste-frontend`、`grill-me`、`nuwa`、`open-design`、`research-report`、`vision-toolkit`、`web-artifacts-builder` 与 `work-artifacts`。inventory 本身不代表 Agent 可调用：

项目或 Session 的 `skill_mounts` 以 active Expert Squad ID、精确 Skill owner ID 和
`default/skill/<name>` 为唯一 operator grant 坐标。canonical mount matrix 同时列出 package scheduler、
scheduler-only platform worker 与 package worker；`orchestrator` 是保留的 projected scheduler owner，
不是普通 dynamic worker ID，但可通过同一 operator mount route 获得一个已安装 project Skill。真实
Orchestrator Turn 与 worker Turn 都经 `PromptProfileResolver` 和 `SkillMount.resolve()` 重算同一
projection；matrix row 不是第二份执行授权。每个 owner 仍必须拥有物理 `skill` Tool，Skill eligibility
仍按 platform、required tools 与 permission 独立判定。改变角色名称或 `base_role` 不会继承 mount；例如
Explore 的只读职责允许读取已授权的方法 Skill；其通用 loader 与其他支持 Skill 的模板同样常驻，
包声明必须在 Capability Set 展开后同时满足 loader 和 required_tools 的投影闭合。
设置中的专家团目录与挂载矩阵通过同一能力解析读取可用投影。项目显式禁用包声明的默认 MCP
连接时，读取结果通过 `disabled_default_mcp_servers` 返回准确连接名，并从设置投影移除其工具、提示和资源。
其余成员与技能继续可查看和分配，执行轮次仍要求必需连接已启用并完整解析。
Advanced `source-investigator` 只有在 manifest 显式使用对应 runtime 且 operator 精确挂载后，
才可通过其真实只读命令/Skill surface 调用项目客户端。

- `advanced` manifest 的 scheduler 与精确 `requirement-engineer` worker 各自通过 typed Skill `capability_refs`
  显式获得 `grill-me`；Requirements worker 被鼓励用它逐个澄清当前决策 frontier，但问题仍经可见的
  worker coordination → Orchestrator `ask_user` interaction → 同 lineage continuation 链路返回，最终
  RequirementSet 仍只由 typed Requirements adapter 注册，不存在按 `base_role`、provider 或模型继承；`squad-sdk` scheduler
  独占 package-local authoring/import method Skills 与 `expert_squad_author | multica_catalog |
  multica_preview | multica_import`，每个 worker 的授权只来自该 worker 的精确动态投影；
- Prism manifest 只给 `mirror-design-page-designer` 的 typed Skill `capability_refs` 显式授予
  `design-taste-frontend`；其他 Prism Agent 与其他 Expert Squad 不继承该试点授权，也不存在按
  `base_role` 或 runtime template 自动推断的前端 Skill；
- 原生 Chat 与 Work 各自按[会话能力配置](05-config.md)解析
  `primary_assistant_capabilities.<chat|work>.skills`，独立于专家团的生产投影。
  `auto` 默认纳入符合条件的已安装技能，`explicit` 只纳入符合条件且显式启用的技能。
  两种策略均尊重显式禁用，切换策略保留当前助手的启用和禁用列表。
  能力更新按本次写入的有效配置返回结果，单次设置查询用同一份已安装技能清单校验和展示授权。
  这些授权进入对应执行轮次。Chat Composer 的 `@skill` 菜单则读取
  当前项目完整 installed Skill catalog。用户可见文本中的精确 `@skill("<name>")` 由 Overlay 与
  server 共用同一 directive parser，server 只把点名且已安装的 Skill 增挂到该次 Chat turn 的同一个
  `skill` surface。显式点名不会写回项目配置、session overlay 或其他 shadow state；下一 turn 未再次
  点名时仍只保留默认授权，未默认且未点名的 Skill 继续不可搜索、不可加载；
- `work-artifacts` 是平台唯一结构化工作产物 Skill，只指导同一个 Work Artifact Harness 的
  `work_artifact_inspect | work_artifact_author | work_artifact_validate |
  work_artifact_deliver` typed tools，不拥有第二套 serializer。Skill 最低工具要求从完整工具集扣除
  唯一 parent-only 集合派生。独立审阅与主交付者读取同一 Skill、安全规范和格式参考；
  最终发布权限仍由 delivery owner 独占。profile registry 是格式、操作、Skill
  resource、runtime、限制和 qualification 的唯一公开目录；当前声明 `office.presentation@1`
  的新 PPTX、`office.document@1` 的新 DOCX 有序段落/原生表格文档和 `office.spreadsheet@1` 的新 XLSX
  字面值、结构化聚合、计算表达式及同表单元格引用的原生图表工作表 authoring，不声明 transform。
  普通 read 对当前 profile 目录中三种 Office MIME 的项目文件，在既有路径授权与 executionFiles 下读取，
  单个 filePath 和批量 files 使用相同的文件快照逻辑。files 接受 1–16 个项目内路径字符串或
  带 filePath 的窗口对象，按输入顺序处理文本、目录、图片、PDF 和 Office。metadata.snapshots
  记录每个二进制来源及从零起的输入下标，图片和 PDF 按序作为附件返回。
  普通工作区路径经授权后，若查询文件状态时确认不存在，混合批次原位返回
  `<type>missing</type>` 段。`batchCount` 为请求项数，`missingIndexes` 仅在有缺件时
  按输入顺序列出从零起的缺件下标。缺件不计入行数、来源、修订、快照和附件序号。
  顶层 read 的执行前钩子改变路径序列时，结果元数据 `redirectedReadPaths` 记录本次执行的
  有序定位符，包含缺件和重复项。压缩交接按执行顺序排除缺件并统计已读路径，
  原始请求仍用于重放。仅调整窗口或未改写时无需另存路径。
  其余项全为二进制时仍为二进制批次。全缺沿用首项 FileNotFoundError 并列出全部路径。
  存储原件、会话工具输出、读取过程、执行环境、权限与参数错误仍中止调用。
  批内的存储原件分别经路径授权和文件状态检查后可并发取得发布元数据。
  同一批 Task 的文件代理操作串行执行，等待原件锁时释放代理名额。
  可变工作区路径按输入顺序取状态，正文、选区和来源也按输入顺序处理。
  准备或读取失败会撤回同批其他锁等待，包括工作区副本发布时的等待。
  已开始的操作结算后，按输入顺序报告首个实际错误，内部撤回不覆盖该错误。
  元数据无法解析时，错误标明原件所属项目与存储文件名。
  整批遍历结束并检查取消后才登记读到的文本版本。
  批读中实际返回附件的段落写明从 1 起的读取项与工具附件编号。文本、目录和
  仅存储来源的 Office 文件占读取项位置。工具附件再按实际编码结果对应到模型的图片范围。
  单次工具结果内，各附件完成原件与媒体声明校验后，原始内容和声明类型均相同的图片
  只向模型提交第一份图片数据或长图分片组。每项保留自己的序号、名称和可用原件地址，
  指向同一图片范围。解码失败按每个位置及名称报告。不同工具结果独立编号和传输。
  此规则适用于实时转换与回放，不合并用户上传、原始回执、文件或界面上的附件位置。
  用户上传次序与读取项次序彼此独立。批次标题的首项使用
  同一次读取解析的展示名，附件按当前会话文件身份命名。文本和目录在各自请求窗口内按实际需求
  共享 2000 行和 50 KiB 渲染结果预算，按 UTF-8 计入正文、行号、换行、路径、结构标记、
  缺件及媒体提示和续读说明。按序读取有界候选页，先保证非空窗口首行可推进，再优先为当前占用比例
  较低的页补全行。占用比例取行数与字节数两者的较大值，同等时按请求顺序。目录保留完整名称，
  首行过长的文本可在完整字符后续列。引用与续读位置按最终交付的页计算。
  纯二进制批次的行数为零。外部路径和 asAttachment 继续使用单文件请求。
  位图的单件读取与批量条目均可指定 imageRegion。两种选区都以方向校正后的
  完整原图左上角为原点，每个选区只用一种。x1、y1、x2、y2 是整数千分坐标，
  向外取整至原像素边界。x、y、width、height 分别为从零开始的整数像素位置
  和正整数宽高，选区必须完全落在原图内。两种选区共用同一像素裁剪与发布流程。
  同一批相同内容按实际像素矩形和受限后的输出宽高复用已发布的局部图。zoom 默认 1，
  输出宽高受模型图像尺寸与像素上限约束。实际放大时以左上角对齐，
  每轴按输出位置乘以选区原尺寸再除以实际输出尺寸向下取整，得到选区内的源像素位置。
  透明与不透明原件共用此最近邻映射，保留像素颜色与原有透明度。按原顺序返回独立的
  PNG 局部图，source 保留原件身份，imageRegion 记录原始尺寸、像素选区、输出尺寸
  及 detail 引用。局部图与 asAttachment、文本分页互斥。普通读图仍返回原件。
  当实际原始选区为 1 × 1 时，读取回执和 `imageRegion.pixelRGBA` 同时给出放大前的
  标准红绿蓝（sRGB）和未预乘的透明度，格式为大写 `#RRGGBBAA`。颜色和局部图使用
  同一次解码的像素。完全透明时仍记录实际通道值。历史仅保留当时测得的颜色。
  同一批内对附件逐项校验实际字节。每项仍使用自己的来源、名称、路径与附件位置。
  复用范围限于本次批读。工作区文件逐项独立读取和保存原件，按当次读取内容共享局部图。
  相同内容第二次需要不同视图时，若同一输入还有可复用的不同选区，本次批读可以
  暂存当前及后续这些选区的联合外接矩形。只复用方向校正后的标准红绿蓝样本，
  适用于单像素取色、放大，或无需密度、色彩配置和位深转换的原尺寸裁图。缩小直接处理原件。
  路径仅用于估计范围，每次按实际读取内容和尺寸验证选区，暂存范围之外仍裁剪本次原件。
  按每像素四字节在解码前计入所有活动批次共用的 32 MiB 额度。额度不足时独立裁剪，
  不等待其他批次。暂存只在本批有效，成功、失败和取消均在退出时释放额度。
  明确选取的 imageRegion 以返回画幅为准，向模型送图时保留边缘的白色和透明区域。
  通过读取记录的原件、区域和对应附件确认选区身份，适用于实时工具、脚本和会话重放。
  同一结果中相同类型和内容只占一份传输位置，任一项为选区时共同保留完整画幅。
  普通工具图、选区图和用户单图分别缓存准备结果，选区图仍遵守解码、方向校正、
  尺寸预算和长图分片规则。
  显式请求 imageRegion 或 vision_inspect 时，声明为 `application/octet-stream`
  的输入按实际字节解码，位图可用于测量和局部读取。原件仍保留原有类型、名称和内容。
  矢量文档不能用作位图区域。普通读取按原有声明处理通用二进制文件。
  视觉检查、网格和比较结果的每项 `snapshots[i].read` 可直接用作单件读取参数或
  `files` 条目。工具内即时使用时，已验证的历史附件沿用该次输入的定位符，
  其他输入使用已发布的 `source.url`。检查完成后，模型请求和压缩转录按当前
  检查部件及输入序号生成 `original` 定位符。同一内容的多个名称分别保留，
  分叉和导入后的回读使用当前会话记录。完整检查报告中的网格和热图链接
  指向当前项目中对应的结果附件。通用二进制原件带显式整图区域。
  调用方可指定新的区域查看细节。来源、历史和原始字节仍以
  `source` 为准，整图区域输出遵守现有方向、尺寸与格式约束。
  vision_inspect 的 contentBounds 和 diffRegions 的 pixels 可直接传给 read.imageRegion。
  差异报告的 pixels 使用参考图尺寸。两图尺寸不同时，另给出候选图的
  candidatePixels，按两轴尺寸比例分别向下取整起点、向上取整终点。
  该矩形覆盖同一几何区域，变化数量仍按参考图采样计数。
  normalized1000 供 read.imageRegion 使用，仅在两张图上向外取整后都能
  覆盖相应矩形时才收紧边界。千分精度不足时允许多覆盖邻接像素。
  同类变化点在横纵坐标差均不超过 32 像素时相连，按传递连通关系聚类。32×32 网格
  限定相邻点的搜索范围。对角相邻单元必须有一对实际变化点同时满足两轴距离。
  `diffRegionCount` 记录全部变化簇数量。按变化量递减列出最多 12 个 `diffRegions`，
  并列时按各簇首个实际变化点从上到下、从左到右排列。
  `remainingDiffRegions` 在完整列出时为 null，否则包含
  其余簇的 `count`、`changedPixels` 和联合外接矩形 `bounds`。该范围可通过
  `bounds.normalized1000` 回读，可能包含间隙或已列出的簇，变化量只计未列出的部分。
  `mismatchedPixels` 与 `diffRegions` 只统计 pixelmatch 热图的红色标记。感知阈值、
  抗锯齿排除及白底合成会影响此数。分数可取整到 100，不能据此判定颜色完全相同。
  pixelmatch 6 的抗锯齿判定最远使用上下两行。单次比较内，两幅对齐输入各自连续多行的
  全宽字节都与前段一致时，可以复用重复段内部的热图行。每段保留上下文和相邻计算所需的
  边缘行，只有能减少计算量时才分段。索引只用于查找候选，复用前核实两侧的全部对应字节。
  完整热图和红色计数与整图调用一致。升级比较库时须复核邻域、边界和默认色值。
  同尺寸时 `exactChanges.changedPixels` 在白底合成前比较校正后的红、绿、蓝和透明度
  （RGBA）通道。双方均完全透明时忽略隐藏色。`alphaChangedPixels` 单独计透明度变化。
  未标红的实际变化计入 `unmarkedPixels`，与 `mismatchedPixels` 之和即实际变化总数。
  `unmarkedRegions` 及 `remainingUnmarkedRegions` 沿用相同的聚类、排序和列举上限。
  两类已列出的簇均以 `sample` 给出簇内每个位置均命中且两图颜色对一致的最大面积矩形。
  记录左上角零基坐标、`width`、`height` 和两图 `#RRGGBBAA` 颜色。面积相同时优先取
  左上角行序较早者，起点相同时取较宽者。簇排序仍取首个实际变化点，与取样位置独立。
  测量只描述栅格，不能仅凭局部颜色推断全部渐变端点或抗锯齿前的填色。单点为 1 × 1。采样面积等于
  `changedPixels` 时已完整描述本簇。外接矩形 `pixels` 可能包含间隙和其他变化簇。
  同尺寸时，每类先列出变化簇，再用该类 12 个名额中的余量提供可选的
  `rectangles`。它只用于采样未覆盖全簇的情况，完整覆盖本簇的变化点（包括已采样部分），矩形之间互不重叠。
  每项给出零基像素 `x`、`y`、`width`、`height` 和矩形内各自一致的
  `referenceRGBA`、`candidateRGBA`。分别按行、按列取两图颜色对一致的连续段，
  相邻行或列中范围和颜色对都相同的段才可合并。选矩形更少的完整划分，等长时按行优先。
  矩形按左上角的行、列排序。扣除已由样本提供的面积，按剩余名额选择能额外覆盖
  最多变化点的整簇组合，覆盖量相同时优先保留排名靠前的簇。所有列出的簇都保留位置和采样。
  若还有名额，未给出完整划分的簇可在 `additionalSamples` 中提供其他颜色对的局部采样。
  各簇按两侧完整颜色值区分，排除本簇主样本的颜色对。每对颜色只保留宽、高都至少为
  两个像素的矩形中面积最大的一个。该类所有候选按面积递减填入剩余名额，等面积时
  沿用主样本的行序和宽度规则。若标红与未标红两类均有变化，各自分配完毕后只有
  用不完的名额可供另一类继续按序补充样本。各类最多列出 12 个簇，簇、完整划分的
  矩形和补充样本合计单类报告最多 12 项、双类报告最多 24 项。补充样本只描述
  所在矩形的实际颜色，不代表覆盖整个簇。
  不同尺寸时 `exactChanges` 为 null，缩放后的比较只报告标记位置。
  此时 `nativeSamples` 另给出基于两张未缩放原图的回读范围。两图分别将像素中心
  按各轴比例投向对方，取所在像素，恰落在边界上时取右方或下方。任一方向匹配
  的颜色或透明度不同，就在参考位置记一次，双方完全透明时忽略隐藏色。
  `affectedReferencePixels` 统计这些位置的并集。`regions` 与 `remainingRegions`
  沿用现有聚类、排序、位置与数量上限，`changedPixels` 按参考位置计数。
  分辨率差异本身可导致原图采样值不同，尤其在渐变和斜线附近。这些范围用于回读
  两份原件，不计入感知评分和热图，也不提供经过插值的取色样本。
  图像比较、区域比较与滚动分片共享结构相似度（Structural Similarity Index Measure，SSIM）
  计算。以参考图尺寸为准，尺寸不一致时用线性核缩放候选图。按白底合成后的 BT.709
  亮度计算，保留每个样本的空间位置，窗口边长取库默认值与图像短边的较小者。
  大图按库的默认短边尺度进行一次降采样。只在保留的采样点计算对称边界的方框均值，
  先取整每个样本的亮度，再对均值取整。相似度库直接处理所得矩阵。
  像素差异仍以两幅彩色图计算。结构相似度只衡量亮度结构，等亮度的不同颜色也可能得满分。
  比较函数只接收尺寸与四通道字节数一致的位图，返回完整分辨率的差异图。
  视觉工具直接使用方向校正后的像素，按原始差异数据聚类。区域比较复用内容统计所需的
  解码结果，保留真实尺寸检查。仅在需要保存差异图时编码一次 PNG。计算与发布前检查中止信号。
  比较将对齐的样本复制给本次调用独占的计算线程。两个输入为同一像素视图时，
  只复制、移交一次，并共用亮度矩阵。底层存储相同的不同视图仍独立处理。线程计算彩色差异和
  结构相似度。仅在请求区域且尺寸不同时额外传入一份未缩放候选图副本，
  按行计算双向采样，复用列映射与单行标记。统计工作量随两张图的面积之和增长。
  视觉工具请求区域时，线程将标记位置与精确差异或原图采样范围分别统计聚类，
  再把摘要和差异图的缓冲区交回调用方。inspect 在分析缓存未命中时交给同一线程池
  一份方向校正后的样本副本，线程统计区域、可见性和色板，复用副本空间排序，
  只返回数值报告。最后一位调用方取消比较或检查时，仅终止对应的计算线程，
  等待退出后按原始原因结算。批内复用已完成的线程，队列排空后最多保留一个空闲线程，空闲线程不阻止进程退出。原件、区域内容统计及发布
  仍归调用方所有。两种独立启动器均包含同一计算入口。
  视觉工具的检查、网格与比较、浏览器区域与滚动分片在完整像素解码前按提交顺序领取进程内名额。
  并发上限取主机可用并行度与 4 中的较小值，范围覆盖样本副本、计算、区域统计和派生图编码。
  视觉工具在领取前定位来源和读取原件描述。双图比较和批量 read 共用文件操作的取消范围与
  Task 代理串行规则。比较两端独立定位，任一端失败即撤回另一端的锁等待，已执行的
  文件检查均失败时先报告参考图错误。两端的身份和像素方向始终按请求顺序确定。
  三种操作都在领取名额后读取并验证各自的原件字节，
  再查询缓存。排队期间替换了工作区文件时，以获得名额后实际读取的版本为准。
  检查按项目和原件内容复用完整色板，各调用按请求提取颜色数量。网格按项目、原件内容与等分数复用计算，
  比较按项目、参考图内容、候选图内容和阈值复用计算。输入顺序有意义。
  两类派生图共享进程内缓存，仅保留成功的数字报告、尺寸和编码结果，
  合计最多 64 项，编码图合计不超过 32 MiB。参加已有计算或命中结果的调用方在原件校验后
  立即交还读取名额。新计算接管读取名额直到物理工作结束。每个调用方可单独撤回，
  最后一位退出时取消共享工作并等待清理。解码错误按本次请求中的参考图或候选图名称报告。
  成功后各自按本次实际输入发布原件和派生图，分别构造快照、名称和独立的报告副本。
  浏览器区域和滚动分片仍按各自的采样范围计算。
  检查、网格与比较在独立读取、验证之后，按项目与内容共享活动范围内的只读原件字节。
  仅在尚有调用参与时登记该缓冲，最后一位离开时注销。发布沿用已验证的字节，
  调用方保留各自的路径、媒体声明和文件名。比较两端是同一份原件内容时只解码一次。
  排队取消沿用原始原因。已开始的任务等待物理操作结束再交还名额，失败同样释放。
  该限制不改变业务执行轮次或历史恢复语义，不能用于推算进程的固定内存上限。
  视觉诊断和浏览器区域度量共用颜色统计。透明度通道低于 16 的像素不参与
  颜色统计。visibleRatio 统计通道值至少为 16 的比例，opaqueRatio 只计 255。
  分析窗口最外一圈按像素位置计数，超过一半低于 16 时推断为透明画布，
  内容为全部可见像素，background、contrastVsBackground 和 onBackground
  均为 null。其他窗口按红绿蓝每通道高四位分组，最常见组的实际颜色均值作为背景，
  背景 alpha 取该组可见像素透明度的上中位数。可见像素的颜色或透明度任一通道
  与背景相差超过 24 才计入内容。内容范围与占比来自同一组像素，
  占比分母包含透明像素。uniqueColorBuckets 记录分组数量。background 是估计值，
  组内均色可能未在原图单独出现。palette 按解码后的可见 RGBA 四通道分别计数，
  按频数递减、平频按无符号 RGBA 值递增排列，share 的分母为全部可见像素。
  alpha 为八位通道值。hex 对不透明色使用 #RRGGBB，半透明色使用 #RRGGBBAA。
  relativeLuminance 为原色亮度。对比度按该颜色分别叠加到白、黑及不透明估计背景后计算。
  估计背景半透明时下层颜色未知，contrastVsBackground 和 onBackground 均为 null。
  色板对比度保留计算值，普通及大号文字的阈值判断
  在任何显示舍入前完成。色板颜色不能证明实际文字与其相邻背景的对比度。
  vision_inspect 对原件执行方向校正后，inspect 和 diff 直接读取四通道像素，
  grid 按校正后的宽高在同一解码管线叠加标尺并一次编码为 PNG。头部或像素无法解码均返回带原件名的
  VISION_DECODE_FAILED。原件校验、取消、格式与尺寸限制保留各自的错误。
  各操作通过 snapshots 记录实际读取的原件及执行路径，输入位置从零起算。
  filePath 为 0，diff 的 comparePath 为 1。工作区原件按解码时实际读取的字节
  发布，已有本项目引用通过校验后沿用。后续读取和写入可直接使用 source.url。
  原件引用与网格、热力图等返回媒体分别编号。压缩账本按实际检查路径记录读取。
  grid 派生图与方向校正后的原件等大。gridTicks 按索引 0 至 gridDivisions
  给出含两端的 normalized1000、xPixels 和 yPixels。各边界独立四舍五入，
  精确裁图在相应像素轴上用终点减起点。标尺按轴为线条和标签保留间距，
  图上仅标注能排开的刻度。全部分割点始终在工具报告中可读。
  inspect 在同一进程内按项目和已验证的原件内容共享排队中或执行中的分析。
  调用方各自取消等待，最后一位离开时先移除该次分析再取消计算，重试可独立开始。
  仅缓存成功的数值报告，采用工具图片的条目上限，每份最多保存 16 个实际色值，
  组内计数表只用于本次分析。各调用方独立读取、校验和发布原件，按本次请求返回
  独立的报告副本、名称、路径、原件及颜色数。解码失败按各自文件名报告。
  Office 文件
  按同一 profile.inputBytes 在 stat 和实际读取后检查大小，再经唯一 AttachmentStore 保存精确字节，
  返回 profile/规范 source 引用及既有 binary 读取事实；来源仍绑定真实本地路径。
  该快照不解码、不验证、不修改源文件，不作为 Provider 媒体附件投影；模型可自行用返回的规范引用调用既有 inspect。
  Office 检查和校验接收同一次 read 或 author 返回的 source.url 与 source.filename，分别作为
  source_url 和可选的 source_filename。未指定展示名时保留规范来源名称。指定名称需为与原件扩展名相同的合法单个文件名。
  本次展示名只影响返回的文件引用与派生预览名称。交付按当前会话的已完成校验调用和实际回执确定名称，
  保留同一内容的不同下载名称。展示名不参与字节身份、原生工作目录路径和校验凭据，也不改写首次发布元数据。
  Word 原件 inspect 允许扩展样式、编号的 customXml 数据与属性、对应的关系文件和文档缩略图。
  原件的 word/comments.xml 和对应内部关系也在读取范围内。有批注部件时，原生 query comment
  返回 content.data.comments 中的文本和格式信息。format.anchoredTo 有值时指向原文，
  包括从 1 起算的表、行、单元格和段落。保留未定位的意见，不按相同正文或序号猜测归属。
  这些部件与正文共用包限额、文本和关系检查，缩略图按包内图片检查。
  原件读取与创作、交付校验的用途由调用方指定，创作与交付仍遵循生成格式的部件范围。
  PowerPoint 原件检查同样使用 inspect 用途，允许演示属性、视图属性、编号的打印设置和文档缩略图。
  属性按既有 XML 约束读取，打印参数按包内二进制部件限额读取，缩略图经过图片检查。
  这些原件部件不进入创作、校验或交付的许可范围。
  PPTX inspect在包安全检查后，以当前会话executionAuthority进入同一隔离Office工作区，
  通过唯一原生get根路径/depth2读取presentation、slide及element的path/text/format，
  返回实际原件content及既有包摘要，路径可直接定位原生检查问题，格式保留原生几何和字号。
  inspection.slideCount 为页数。按零起点 i 读取 content.data.results[0].children[i]、
  该页 children 中的原生对象和 notes[i]。同一形状的 text 与其下属段落可能表达相同文字。
  inspect 在同一次原生文字查询中取得备注和表格单元格，按根树中 tr 的原生路径与
  childCount 将 tc 的 path、type、text 放入行的 children，保留空格位置和空单元格。
  重复、缺失或归属不明的单元格按检查失败处理。行内 runs 保留文字边界的空白，
  整段合并后须有正文。该读取沿同一 profile 剩余时间和输出预算与取消信号。
  三格式 inspect 均返回完整的多行 JSON，短记录同行、长结构分层缩进。超长正文仍通过既有 Tool 结果文件和 read 分页恢复。
  PPTX每页可选notes纯文本与presentation@1共用50,000字符上限，XML1.0字符验证、CR/CRLF规范为LF，
  由同一原生batch set slide notes写入，再set notes lang保留作者locale；原件query notes逐页读回后才保存附件。
  原生备注页/母版/其关系及母版主题沿同一受限部件与公共包安全检查；不写自定义XML。
  根 get 树不含备注，inspect 用 query notes,tc，作者和校验用 query notes，
  共用同一页序映射，空备注页为明确空字符串。
  作者、检查与校验共用PPTX累积输出/剩余时间runner；备注读取计入原120秒/80MiB预算。
  最终delivery的notes取自重新校验的同一不可变PPTX，传入既有presentation@1页备注；deliver不接收第二份模型备注。
  独立及图表内嵌XLSX共用一个受限部件清单，包含原生动态数组的xl/metadata编号.xml；
  XLSX 每表原生图表数量受 OFFICE_SPREADSHEET_PLAN_LIMITS.chartsPerSheet 约束。图表类型以 SpreadsheetChart 枚举为准。
  分类和数值系列引用同表 start_row 至 end_row，默认从表头后第一行起。数值来自相应的字面量和公式单元格。
  line按源格行序连接等距文字类别，不声称连续时间轴；时间顺序由真实时间戳含原时区决定源行，原时间戳另保留，host不另排序/改值。
  scatter的category_column为有限字面数值X，value_column为现数值/原生汇总Y，使用两个数值轴和marker点图，原生X间距保留数值差，不推断点间连续变化。
  时间图的UTC/距首事件小时由真实时区输入推导并保留原文/换算说明；host不另计算/排序。
  同一batch在全部单元格/公式和列宽后追加原生add chart，dataRange/categories仅使用同表局部范围，
  原生写出真实带宿主表名的引用，title.lang保留locale；不接受第二份图表数值或任意引用。
  anchor为当前列/行限额内正向格矩形，源列/行/分类字面文本或scatter字面数值X/数字或汇总Y值均在严格计划校验。
  XLSX 创作回读和检查从一次原生工作簿根 get（深度 3）读取所有工作表、行、单元格和图表清单，
  依次核对工作表数量与路径，按原生 row/chart 节点返回 cells 及逐图 get 的完整 charts。
  sheet.cells 是按 address 标识的单元格数组，保留值、类型和公式。文本视图
  sheet.rows 的每行由 row 和 cells 组成，显示文本以 E4 等完整单元格地址为键。
  XLSX inspect 从同一根的 workbook.date1904 投影 content.data.dateSystem 为 1900/1904 字符串，
  省略原生标志按Excel默认1900；原序列、type及numberFormat保持，不在宿主复制日历转换器。
  固定原生HTML渲染尚未正确消费1904基准，故唯一validate在渲染前以同一根事实返回
  WorkArtifactRuntimeError/evidence.code=unsupported_preview_date_system（dateSystem=1904、supportedDateSystem=1900）；
  1904源仍可完整inspect，但不给错误预览发放校验/交付回执。新作者默认1900，DOCX/PPTX不受此限制。
  所有图表共用原生累计预算和取消信号。作者核对实际类型、标题、语言、锚点、源引用和原生数值后才保存附件。scatter 同时核对实际 marker 和 series.x。
  共享部件表仅增加实际drawing编号.xml、其关系和drawings/charts/chart编号.xml，
  全部原XML/解压/关系/可执行边界保持，不引入自定义OOXML或备用绘图库。
  元数据仍沿XML实际展开量/UTF-8/DTD与实体、内部关系及可执行内容边界检查，不增加任意部件或外部关系授权。
  原生 Harness 仍只接受规范附件，沿同一包安全检查和原生内容读取，不增加本地路径或隐藏工具调用入口。
  DOCX/XLSX inspect 沿用三格式同一排版和 read 物理行分页，单个超长字符串可按列续读，
  不以摘要替换单元格/段落，原件字节及JSON字段/类型保持，页内继续遵守通用读取边界。
  新PPTX/DOCX/XLSX作者filename复用同一名称builder和Windows名称组件分类，支持安全Unicode名称，
  保留额外的首点/空白及扩展名限制；不维护独立ASCII白名单，
  在私有workspace写入前返回原schema校验错误；既有产物清单与源文件身份不改写。
  三类作者写入XML的文本、名称、字体/替代文字和图表字符串复用officeXmlText完整XML1.0码点校验，
  非法控制字符、BMP末尾FFFE/FFFF和未配对代理项返回真实字段路径的输入错误，不清洗原文；
  输入校验保留合法辅助平面字符、真实替换字符及制表/换行/回车的原字符串，实际作者仍逐原件读回核对；
  原生写入不保真时返回现有错误，不放宽比较。只有PPT正文/形状允许原生VT软换行协议，
  Word的同段换行仍在其唯一原生适配边界编码；独立文件名和仅回传的slide.title沿各自合同。
  PPTX原生图表计划通过可选`data_label_number_format`直接投影OfficeCLI的`dataLabels.numFmt`，
  例如`0.00`保留金额标签的两位小数；自动标签可能舍入，必须复核实际渲染与源数值。
  原生宽屏的公开尺寸为 33.867 × 19.05 厘米，边界检查使用整数 English Metric Unit（EMU，英制公制统一长度单位）。
  对外三位小数宽度与原生 16:9 宽度之间的 120 EMU 舍入差额在写入右边界时处理，优先保持贴边图片的比例。
  三种 Office 档案共用图表标签和轴文字设置。可选 `data_label_font_size_pt` 和
  `axis_font_size_pt` 在 8–72 磅范围直接投影原生字号，启用标签时可通过
  `data_label_number_format` 指定显示精度。标签格式保持原始系列数值及工作表引用。
  OfficeCLI 的网页输出包含值标签时，三种格式均使用同一原件的原生 chart 查询。对于多段数字格式，
  numfmt 按原生系列各值选择显示段和颜色。工作表及幻灯片使用原生图表路径，Word 使用有标签的图表顺序。
  在分页和截图前，阅读层只替换对应数值的标签文字和指定颜色，保留原有图形、坐标、类别与源文件。
  启用标签的bar/column原生作者通过可选`data_label_position`声明
  outsideEnd/insideEnd/insideBase/center，唯一适配器写入`dataLabels.position`。
  其他图表类型或关闭标签时声明位置返回该字段的明确输入错误；缺省保留原生默认。
  位置选择不改变源数据或补绘第二份图表，也不承诺修复上游类别标签裁切。
  PPTX通过同一OfficeCLI HTML和显式Node浏览器生成完整1280×720页图，
  文本框按原件物理pt排版；固定上游图表SVG仍使用其数值字号转换，不宣称图表物理字号或PowerPoint像素一致。
  演示 text 与含字 shape 共用字号输入定义，并在实际工具声明明确 pt 字号与 cm 外框、
  原生默认内边距、字体行距和显式/自动折行的空间预算。既有作者参考提供有留白的中文示例；
  它们是模型规划上下文，不构成 host 估算器、自动扩框/缩字、检查放宽或第二个布局实现。
  唯一原生检查器与实际新渲染仍确定可交付的排版结果。
  不再维护独立SVG/Pango文字光栅器。三格式最终重渲染的完整、有序PNG必须与实际审阅收据
  逐项绑定相同规范引用及内容身份；变化时返回重新校验/审阅错误，不交付未经新审阅页图。
  DOCX 通过当前唯一 paragraphs 有序条目计划写入 title/heading/paragraph/list/table；title/heading 明确写入原生 keepNext、
  keepLines，使标题与下段同页并保留标题自身行，普通正文允许自然跨页。
  文字条目可选page_break_before布尔值沿唯一作者直接写原生pageBreakBefore；
  明确起页使用现OfficeCLI HTML与Paged.js，不靠换行填充或另一分页实现。
  author按真实段落路径核对已声明布尔值。inspect从同一原生get /body读取正文，
  返回paragraphs的原路径/原文/pageBreakBefore，与原elements/tables及charts共同提供源事实。
  原生query chart按路径顺序提供各图类型、标题、类别、样式与各子系列名称、数值和参考线。
  作者从成品核对计划中的图表数、类型、标题、类别和全部系列及参考线数值，图表占位段落只用于块顺序。
  首条目声明true在当前预览产生前导空页，不能据此伪称三页或客户端保真；
  普通封面后章节在已有内容后设置明确起页，最终页数和正文必须实际重新验证/查看。
  同一条目text里的LF/CRLF/CR规范为同段软换行，在唯一OfficeCLI适配边界编码为其VT协议，
  原生读回解码为LF后仍逐段完整核对；TAB、字面反斜杠与Unicode原文保留，不靠模型拆段重试。
  table 的 columns 为重复表头，rows 为矩形字面字符串单元格，保留作者的金额精度和前导零；
  每行写入原生 cantSplit，单元格通过原生段落写入，首行加粗/淡底。表格可跨页，行保持完整。
  list块声明list_type:numbered|bullet及非空items原文字串，单层独立分组；唯一作者展开为原生段落，
  每组首项listStyle/start1、后续原生续号。编号组各从1起，不暴露任意ID、层级或原生命令。
  原生get /body同一helper保留numbering的numId/level/format/style/start；作者核对同组同ID、各组独立、
  level0、decimal/ordered或bullet/bullet、start1。view elements为带显示序号的真实文本，
  paragraphs为按真实path关联的作者原文；不剥除数字前缀或回退显示文本。表格/页属性按同一展开顺序验证。
  profile registry 统一限定160实际块（列表每项占一块）、每表12列/100数据行、全篇1500格（含表头）、每格2000字符。
  作者核对实际顶层块顺序。原生 get /body 无表时深度1，有表时深度4一次读回正文、各表维度、表头与行标记及单元格段落。
  读取的表格路径和顺序必须与原生文本视图一致。
  inspect 返回同一真实表格内容。复用现有包检查、校验、分页渲染、收据和交付重校验。
  DOCX 校验从同一源的原生表格读回取得 header/cantSplit，渲染前核对表/行数量并投影为
  标准 thead/tbody 和行 break-inside 约束，复用唯一 Paged.js；其受管补丁在原续页祖先重建时保留
  colgroup/thead，再由同一引擎测量分页，不恢复上游互动分页器或在宿主另建分页实现。
  DOCX/PPTX去互动脚本后的唯一HTML序列化保留标准DOCTYPE，确保标准模式及原段落行距语义；
  DOCX沿用实际HTML标题语义和完成分页，通过同一tagged/outline浏览器PDF出口保留标题目录及实际目的页，
  同一 renderer 的 PPTX 结果版本追加 pptx-layout@2，PPTX 收据仍以原 source/runtime/完整 render 引用绑定。
  历史源和发布页图保持，重新交付按当前收据身份要求重新审阅。
  当前组合工具声明修订为 `work-artifact-office@35`（唯一真源为 `src/work-artifact/profile-registry.ts`）。检查和验证在三类档案上共用平铺的
  `profile` 和 `source_url`，模型直接检查与脚本只读检查的参数一致。
  paragraphs 的文字条目可选 page_break_before。
  三类 Office 计划中，cell_styles 的行号从数据首行 1 起算，列号从 1 起算。
  文档及演示文稿的 merges 从表头 1 起算。越界样式注明字段位置、实际输入与可用行列数。
  table可选column_widths_twips逐列等长、每列正整数1–31680缇（1/20排印点，1440缇/英寸），
  限制唯一归profile registry。表格整体100%适应可用页面，原生网格分配列间宽度；省略仍由原生等分。
  唯一add table传colWidths，原生get解析同一列网格为inspect的columnWidthsTwips，
  新建 A4 文档左右页边距各 2.25 厘米，纵向版心宽 9354 缇，横向 14286 缇。
  显式列宽在版心内保留，超宽时等比缩至版心，按累计边界取整，每列至少一缇。
  核对维度及非负安全整数，author 对适配后的网格逐项核对。旧源不改写，新版仍走完整计划另名制作，
  没有第二个计划入口、数据库结构修改或历史消息改写；已有待授权调用沿同一当前实现恢复。
  DOCX profile的唯一作者指导同时考虑当前语言的完整表头字词与值的宽度；翻译后重新分配
  网格或采用简短明确的表头，保留原值/技术标识/精度。作者在可读比例审阅实际表格，
  普通标题词拆为片段时沿现完整新计划修订；Host不另设字体测量门或自动改写网格。
  XLSX 的工作表、列和数据行上限统一由 OFFICE_SPREADSHEET_PLAN_LIMITS 定义。每表有列标题及显式字符串、数字、布尔和空单元格。
  title 和 subtitle 各占一行。sheetHeaderRow 决定表头实际行号。结构化聚合的值列和各条件列始终取来源表同一条数据行，按该表实际表头换算。
  列头与数据格复用唯一字面props构造，对开头原文单引号编码原生literal前缀，保留全部原引号；
  公开输入和读回期望仍是原字符串，显式公式/数字/布尔/空位沿原类型合同，不在读回清洗或放宽比较。
  公式单元格对象的 number_format 优先于列格式，省略时继承列格式。
  唯一格式选择器同时服务原生写入和读回，列/单元格共用同一有界格式枚举，原生公式及计算精度保持。
  限定公式格使用{formula:{function:SUM|COUNT|COUNTA|AVERAGE|MIN|MAX,column:一基列号,start_row:Excel行号,end_row:Excel行号}}，
  可选source_sheet精确匹配本计划声明表名（含大小写），省略时选择当前表；数值列、条件列及闭合行区域统一按来源表校验。
  SUM/COUNT/AVERAGE/MIN/MAX 只引用来源表数据区内的字面数字或 null。COUNTA 允许非空文本、有限数字、布尔或 null，计入 0、false 和空格文本，跳过真实空位。
  原生writer把空字符串写成空单元格，COUNTA来源中的空字符串返回精确范围错误，不混同Excel空文本身份。
  工作簿短行在右侧补齐空单元格，`[]` 保留为空白行，行内缺项显式使用 `null`。超出表头列数返回行错误。
  同表（含显式自身）及跨表均按真实来源范围逐格检查。允许在原始数据右侧或上方汇总，
  汇总值和条件来源仍须为对应类型的字面单元格或空位，引用自身及引用其他公式均返回来源类型错误。
  全部表按计划顺序声明，再先写所有表的字面来源、后写全部聚合公式、最后处理布局，支持计划后方来源；
  原生公式写入时来源已经完整，实际计算、持久缓存与text view保持一致；不在宿主填缓存或跳过读回。
  `expr` 中的函数按允许集声明的工作簿拼写解析。识别到对应的 `_xlfn.` 或 `_xlfn._xlws.`
  函数调用时，写入与读回比对统一使用原生接口的普通函数名。字符串、工作表名及非调用标识保留原文。
  工作簿检查在既有受限进程内逐张表解析物理单元格公式。`inspection.storedFunctionCounts` 按已支持的
  工作簿带前缀函数名汇总实际调用次数，共享或溢出公式只计表达式实际保存处。求值器返回的
  `content.data.sheets[].cells[].formula` 保留普通函数名。两项均来自本次读取的原件。
  只读检查已有 XLSX 时，传统单元格批注按工作簿到工作表、工作表到批注部件的实际关系归属。
  `content.data.sheets[].comments` 按原始批注给出 `address`、`author` 和 `text`，可指向空白单元格。
  批注图元仅允许传统单元格注释所需的静态矢量标记（Vector Markup Language，VML），与其他
  XML 部件共享原有解析上限。创建和交付验证、嵌入工作簿仍按各自已支持的部件检查。
  原生引擎在求值时会删除小写 `_xlfn.` 序列。字符串操作数与筛选文字用原生文本连接保留其值，
  仍逐格比对计算结果及缓存。引用名中有该序列会改变引用目标，作者在相应表达式或显式来源字段
  返回具体错误。未引用的表名、单元格原文与导入检查保留原有数据。
  唯一serializer对显式来源统一加单引号并双写内部单引号。
  只写原生formula，由原生引擎计算；没有依赖图、宿主计算器或复制来源绕过引用。
  可选where:{column:一基列号,equals:1–120字符原文}在同一start/end区域按字面文本等值筛选；
  数值条件使用同一where的{column,compare,value}变体，compare仅>、>=、=、<>、<、<=，value仅有限数字；
  数值条件来源仅字面数字/null，拒绝文本数字、布尔或公式。文本变体仍仅字符串/null，忽略大小写但保留空格、引号与通配字符原意。
  where可选and增加一个同范围的文本或数值条件，两者必须在同一行同时匹配，最多两个条件且and不嵌套。
  唯一serializer把文本编译为N(ref="literal")，数值为N(ISNUMBER(ref))*N(ref比较数值字面量)，
  所以真实空位不匹配任何数值条件，包括=0；不解释equals原文为数值criteria或预先筛选行。
  条件聚合生成单参数SUMPRODUCT，上述谓词乘积乘以(value+0)/N(ISNUMBER(value))/N(NOT(ISBLANK(value)))，
  分别对应SUM/COUNT/COUNTA，保留空位位置。条件单格来源编译为真实单格引用，多格保持完整范围，
  避免固定原生标量函数将一格RangeData误读为0及多参数SUMPRODUCT拒绝标量；无条件仍用原范围。
  COUNT计入数字0、空金额不计；COUNTA可对非空编号统计记录，空金额记录仍可计入记录总数；
  不开放任意SUMPRODUCT、SUMIF条件语言或嵌套表达式，也不在host计算结果或预填缓存。
  AVERAGE无条件时写原生AVERAGE(range)，有一/二条件时由同一serializer将原生条件SUM的SUMPRODUCT
  除以原生条件COUNT的SUMPRODUCT；0与负数参与，空位不入分母。均值须有至少一个匹配数值，
  无定义来源保留现有有限数值读回的完整原生错误，不改为0、放宽检查或在宿主计算匹配/均值。
  MIN/MAX无条件写原生MIN/MAX(range)，条件极值以同一文本/数值谓词乘积及数值掩码过滤完整来源范围后求最值。
  固定FILTER组合跳过空位且保留0/负数、所有字面文本条件及数值阈值；无数值时遵循Excel原生MIN/MAX返回0，
  不代表存在零金额记录，笔数仍由COUNT/COUNTA表达。条件单格的FILTER输入保留范围，N转换仍用单格值。
  只给原生writer无前缀FILTER语义，它自动保存_xlfn._xlws.FILTER、单格数组ref及关联动态元数据；
  host不后处理XML或建立第二种公式身份。条件极值需Excel2021及以上/365的FILTER支持才能客户端重算。
  另有显式 expr 计算单元格，按 validateSafeExcelFormula 校验计算函数和引用，支持工作簿内跨表引用及公式格间引用。原生计算与回读验证结果。
  原以等号开头的字符串仍为文本。跨工作簿、外部引用、宏或原始命令不属于此协议。
  可选 column_number_formats 与列标题等长，每项为 null 或 OfficeNumberFormat 枚举项，支持数值、百分比、货币与日期等格式。
  三节格式保留正数两位小数、红色带负号的负数及零0.00，格式由同一原生作者写入/读回，预览读取同一源；不改变数值或公式精度。
  可选column_widths同样逐列等长，null沿用原生autofit、有限数字1–80为原生Excel字符宽度；
  唯一作者在autofit之后写显式列宽，再以每表一个原生batch执行有界get，完整核对各列path/width/customWidth及批次顺序/成功状态；
  同表回查复用一次文档打开，避免逐列冷启动耗尽原操作期限。默认原生测量可能低估格式化金额，
  不声称已修复该上游算法；模型可根据真实溢出报告重新author指定宽度的完整计划，原校验保持。
  表头、字符串、布尔和空白保持原语义；不能用字符串金额补零代替数值。作者从上述工作簿根读取稀疏单元格，
  核对完整字面值、非空格类型及数值格式，公式格核对formula身份、evaluated、有限computedValue及同一原生view结果；
  可缺省cachedValue存在时核对数值一致，不手填缓存或另建计算器。空字符串/null按原空格合同核对，再写规范附件；
  inspect 返回同一源的 rows 和 cells，公式格附原生formula/computedValue/evaluated及可缺省cachedValue，
  cells 提供 address/value/type/numberFormat。value、computedValue 和 cachedValue 存在时均为字符串，
  包括 type 为 Number 的单元格。数值运算按原生类型区分空白与零，原生值和显示补零分别核验。
  同一 batch 在全部单元格完成后按实际内容 autofit 原生列宽。逐表 PNG 按内容宽度包含工作表名称，
  保持真实列宽与渲染限额，不把省略号或空白画布视为可读性通过。
  XLSX 审阅图片在既有列宽内换行并按内容增长行高，不沿用交互 HTML 的单元格省略号裁切；
  同一审阅样式在逐表图片和 PDF 渲染前应用，仍由原尺寸和字节限额约束。
  XLSX 的每张 PDF 页面由对应工作表真实内容边界加固定页边生成，保留不同工作表的独立宽高；
  打印媒介中body与sheet-slider均使用普通块布局，退出交互flex根，保留原生字体/图表尺度，避免多表打印整体缩小。
  DOCX 使用原生页面尺寸/页边距（当前作者为 A4）。预览尺寸不修改原生源文件。
  所有格式在私有 workspace 单次 batch 完成写入并检查完整原生结果；DOCX/XLSX 在发布源附件前
  还必须从实际文件完整读回段落/单元格，与 typed plan 对应。PDF 源文件生产、existing-file
  editing 与其他格式必须在同一 harness 完成 profile qualification 后扩展 discriminated schema，
  禁止增加平行格式 Skill、库或兼容 tool identity。`validate` 生成由 canonical Attachment Store
  持久化、与 source SHA、profile、runtime lock revision、最终 package SHA 和 fresh render SHA
  绑定的 receipt；`deliver` 只消费该精确 receipt，并在发布前重新执行完整校验和逐页渲染。
  `work_artifact_validate` 保留发布附件的 `write_local` 权限。校验按次使用私有目录，
  附件库协调相同内容的发布。同一轮内的独立校验可并行，仍与项目文件写入和进程操作互斥。
  OfficeCLI 的结构 `validate` 结果要求错误计数为零；`view issues` 使用同一共享诊断合同，
  要求完整计数/数组及固定 runtime 的明确 severity。Error/Warning 阻断，Info 保留原始路径、
  正文和建议交给模型审阅，并继续生成实际渲染；不按消息关键词、文件名或格式放行。
  不完整报告和未知 severity 仍返回有界摘要及完整原生证据的错误。PPTX、DOCX、XLSX 和包资格共用此合同，
  原始 issues 完整出现在既有 Tool 结果，不合成消息或改写收据。
  运行时失败、未完成批次和结构/issues 拒绝通过现有 NamedError 保留原生 evidence；
  有界 message 只作摘要。完整对象经同一 canonical_error_metadata 进入持久化 Tool failure、
  模型错误输出和界面原始详情，不从摘要重建诊断。现有原生解析/输出/操作预算继续适用。
  DOCX/XLSX 复用既有 Browser Runtime 的 Node sidecar，在独立 headless 页面阻断外部资源，
  从固定 OfficeCLI HTML 输出派生逐页/逐表 PNG 与 PDF 预览，禁止直接启动用户 Office 或连接
  用户浏览器。HTML 以私有输入文件传给 sidecar，避免 Windows 命令行容量限制。
  DOCX 先以惰性 HTML 解析移除交互脚本，保留全部原生页面内容与样式，再由唯一嵌入的
  Paged.js 0.4.3 分页；不执行 OfficeCLI 旧手工分页。命名 CSS 页面沿用原生尺寸与页边距，
  无名 @page 从同一原生几何设置物理纸张，显式选择器绑定分节名称；当前新建段落profile
  只资格认证统一物理尺寸，混合尺寸输入返回明确错误，禁止静默套用首张纸。
  标题使用 break-after/inside avoid，正文使用 widows/orphans，长段落由分页库自然拆分。
  相邻标题作为一个语义组应用相同break约束，保留整条标题链与后续正文，正文不进入不可拆盒。
  空导航锚点/隐藏空块标记退出审阅流；已有内联样式缺省 display 落实为浏览器实际计算值，
  使上游分页库正确识别可见段落。脚本及原 MIT 许可作为文本资源随执行文件嵌入，私有文件
  传入同一 Node sidecar，收据现有 renderer.version 绑定实际浏览器、分页库及布局适配版本。
  PNG 与 PDF 使用同一完成的分页 flow；XLSX 保留原逐表路径，单元格及spill-text采用pre-wrap，
  保留原生br换行、重复空格/缩进与TAB，同时按原列宽折行并自适应行高。
  可见caption/审阅行高重排后，XLSX原生图表按HTML已有data-from-row/col绑定实际源格起点，
  保留原生HTML绘图尺寸和原SVG；工作表外框覆盖表格及所有图表，不以旧绝对偏移后备。
  缺少原生锚点或实际格返回明确渲染错误。静态审阅与PDF的原生行列标题保持普通网格位置，
  不沿用交互视口的sticky定位，避免截图滚动改变标题层/合并边框的绘制。XLSX静态审阅同时移除
  HTML交互式工作表导航条，避免其底部sticky层在整表截图时遮住末行；表名仍由真实caption呈现。
  每张表的真实caption
  保留原内容/样式并包含一级标题，同一浏览器PDF导出启用tagged和outline，产生按原工作表顺序
  命名并定位到各表的原生目录；阅读器沿既有PDF目录/目标路径导航。
  在 Windows 排版前，Office 默认字体中的汉字使用具有独立汉字与部首映射的本地微软雅黑，
  避免等线共用字形时 PDF 文本层把站名、金额等正文写成部首字符。原件文字保持原值，
  页图与 PDF 使用相同排版。工作表的打印纸张使用该表实际页图宽高，四边各增加 16 个像素。
  当前收据分别使用 DOCX layout@9 和 XLSX xlsx-layout@11，
  布局改变经原renderer身份比较要求重新审阅，历史源和发布图不改。原始 DOCX/XLSX
  附件为主交付，派生 PDF 使用既有 `file-preview@1`；receipt 同时绑定预览与 renderer 身份。
  交付复验时，PDF.js 用相同的打印意图逐页解码新导出与审阅预览，避免交互显示分帧影响图表边缘绘制。
  页数、逐页渲染结果和原始审阅图均需匹配。阅读器继续使用屏幕显示模式。
  需要保存到项目目录时，现有通用 `write` 接受与文本 `content` 互斥的 `attachmentUrl`，
  原件地址要求完整的 64 位小写十六进制内容标识及扩展名。不完整地址返回字段错误。
  对历史回执，`read` 的单项与批量路径、`write` 的两个原件字段也接收
  `history_context` 返回的精确 `locator`。按当前项目可见分片、角色与位置解析到唯一
  原件地址，沿用同一物理路径权限判定和原件校验。持久回执始终记完整地址。
  参见 [项目记忆中的附件定位](project-memory.md)。格式校验只说明地址形状，实际保存仍须
  通过当前执行 Project 的 verified AttachmentStore 快照取得精确字节，沿用相同路径授权、
  Task 文件绑定和编辑事件。仅指定 `attachmentUrl` 与 `filePath` 的保存仍为独占创建，
  既有或并发创建的目标返回 `FileConflictError`。Office 专项原件副本沿用独占创建。
  `write`、`edit`、`apply_patch` 与项目文本保存共享当前项目原件的只读约束。工具取得写锁后
  按实际路径确认目标，成组补丁在首次修改前核对全部源与移动目标。指向当前数据库规范原件的目标
  返回 `FileInvalidPathError`，包括通过目录别名定位的原件。原件可作为写入来源，同名普通副本可编辑。
  原件换版在同一工具中显式指定 `expectedAttachmentUrl`，表示目标当前完整原件的地址。
  新旧地址共享格式和当前项目原件校验。锁内经当前执行文件能力在目标同目录准备新文件，
  核对目标普通文件与指定的旧原件逐字节一致，再重命名发布。目标缺失或版本变化返回
  `FileWriteConflictError`。替换的 `previousSource` 与 `source` 分别记录核验过的旧版和新版，
  `exists` 为真。检查点保留两版字节。显式原件约束独立于文本的会话已读版本开关。
  通用write的文本分支在现有FileTime文件锁内完成实际before/write/read-back after和事件，
  并返回同一filediff比较合同；等待锁后取消的调用先返回真实AbortError。FileTime读取记录与
  锁键复用Filesystem.normalizeForCompare及normalizePath，Windows大小写别名共享同一身份，
  不修改用户实际文件名。该锁仍按当前Project Instance隔离，不声明约束外部文件写入器。
  FileTime 在项目实例内按最近使用顺序保留至多 256 个会话，每个会话至多 2048 个文件。
  有消息归属的观察随版本保存其消息标识。分叉与消息同时截取源会话目录的文件观察。
  即使请求来自关联工作树，也只在副本与源会话同目录且原实例仍活跃时，提交后按新标识登记。
  完整分叉继承当时的观察，旁聊、只含已完成轮次及带消息边界的分叉
  只继承实际复制消息所对应的版本。若该版本已被覆盖或淘汰，全文写入须先重新读取。
  FileTime只保存各Session实际读取/提交的完整字节revision，不再记录wall-clock读时间或
  采用mtime容差。ReadTool、Task codebase成功读取与本地二进制上下文捕获登记它们实际
  返回/发布的同一个Buffer；范围错误和捕获失败不登记。write/edit通过当前Task/host
  文件能力读取当前Buffer，在原锁内校验已观察revision，再执行写入。已变化内容返回
  既有FileWriteConflictError；重新读取后可继续。原OPENCORVUS_DISABLE_FILETIME_CHECK
  仍为write/edit的Session已观察revision校验开关，不存在旧时间算法。GUI与Tools复用同一无IO
  contentRevision计算和冲突错误定义，GUI既有opaque revision算法与响应格式不变。
  文件编辑工具面提供三类明确职责的互补原语：`apply_patch`（V4A 跨多文件/多块事务级补丁，在落盘前一次性预校验全部目标文件的权限、UTF-8 编码、已读版本与上下文匹配，原生支持 `Add File`、`Update File`、`Move to` 与 `Delete File`）、`edit`（单文件单块或多块 `edits[]` 精确字符串替换与空 `oldString` 新建）与 `write`（全文 UTF-8 创建/覆盖及规范项目附件 `attachmentUrl` 原样二进制保存）。三者统一接入 `FileTime` 并发锁、`FileCheckpoints` 快照、`Format.file`、LSP 诊断与 `PermissionAuthority` `write_local` 权限校验。
  变更批次在首次写入前判定是否启用快照。同一批次的补丁、步骤结束记录和摘要共用采集到的
  Git 起止树，结束后新增的路径不计入该批次。补丁只发布一次。中断于结束采集之前的批次
  在清理时取现场树，已尝试采集终点的批次保留采集结果或错误。显式现场比较与完整恢复按调用时的工作树计算。
  Git 快照使用以零字节分隔的工作树相对路径，保留名称两端空白和改名两端的路径。恢复前
  统一为工作树内的实际相对路径，首次出现的版本生效。查树与检出都把名称作为字面路径处理。
  快照查树和恢复同时按路径参数开销和文件数分批，保留文件顺序，每批的现场比对和检出均沿用同一范围。
  会话快照捕获和现场比较各自使用独立的临时索引。私有 Git 仓库按[源文件枚举约定](git-source-entry-enumeration.md)
  核对排除规则，捕获和检出时保留物理换行、文件标识原文与工作树编码。项目自身的暂存规则保持不变。
  显式内容过滤器若改变文件字节，仍须通过现场字节核对才能撤回。既有快照按原来保存的内容读取。
  会话撤回预览、应用和组合分叉共用项目谱系与目标会话目录校验。即使关联工作树共享项目编号，
  从其他目录请求也返回 `NotFoundError`，以免相对补丁与绝对检查点分落在两棵工作树。父会话可位于其他工作树。
  检查点撤回与工具、子代理落盘均先取项目实例的有序文件锁，再取检查点目录的写锁。
  同一文件按记录顺序核对版本连续性，只有当前状态仍匹配最后写入时才恢复最早的原态。
  只有同一消息同一步骤的 Git 补丁可以覆盖该步骤内同路径的检查点。跨步骤或消息时按持久化顺序
  核对相邻版本的实际字节与存在性，通过后直接恢复最早原件。混合来源仅处理可核验的普通非可执行文件。
  预览保留原始记录计数，混合路径按 Git 相对名称展示一次。版本断开时整条路径进入 `skippedFiles`。
  已恢复的目标保持原状，内容漂移、链接及超出字节核验上限的文件进入 `skippedFiles`。
  文件工具和子代理落地时，超限写入仍以实际写后字节计算 `afterHash`，省略超限副本并报告备份不完整。
  新记录仅在删除文件时省略写后身份，防止用户随后删除超限文件时被误判为可恢复的删除。
  分叉、侧聊和子代理复制的消息保留原始分片和来源。带 `copySources` 的消息即使来源数组为空，
  也只作为历史上下文，不为副本提供文件撤回依据和会话比较端点。副本后续的本地操作独立生效。
  `session.diff` 无消息编号时读取保存的整会话比较。指定用户消息时按助手实际接受的输入查询，
  指定助手消息时仅查询该回复。整会话发布和按消息查询采用相同的快照归属规则。起点和终点必须来自
  同一回复的同一步骤。按执行顺序合并首尾相接的树，断开的区间分开保留，区间之间的工作区修改不计入会话。
  同一路径跨区间可有多条记录。会话摘要的文件数按路径去重，新增和删除行数累计各个已记录区间。
  处理器持久化实际变更补丁后才自动汇总。接纳输入和纯问答保留上次发布的结果。
  保存比较成功后再更新会话摘要并发布比较事件，存储失败保留上次摘要。
  查询不改写整会话历史。目标不存在或属于其他会话时返回 404，缺少成对快照端点时返回空数组。
  一份会话比较的全部区间共享 64 MiB（Mebibyte，二进制兆字节）对象读取上限，包含 Git 批处理的协议开销。
  按两个端点合计字节从小到大选择完整正文，等大时按记录顺序。重复对象只读一次，按实际记录次数计量。
  文件次序仍按区间和原 Git 输出排列。超限记录保留路径、状态和 Git 行数，正文留空并标为 `unknown`，
  消费者按不完整证据展示。二进制标记独立保留。缺失对象和协议错误仍为快照完整性错误。
  构建观测共用路径、状态及对象大小解析，只读取元数据。调用返回前完成进程退出、输出及资源清理。
  命令行和服务的撤回预览、文件恢复与分叉都先核对当前项目和会话祖先链，再读取历史。撤回沿用
  会话与分叉共用的持久顺序，同一创建时刻按数据库中的消息标识排序，仅处理目标消息之后的记录。
  同时请求文件恢复与分叉时，先解析 Git 树、校验检查点原件并在最近已有的普通父目录暂存。
  文件锁内完成原有分叉事务，成功后复核现场，创建所需目录并恢复目标。分叉拒绝保留文件现状。
  未完成的助手消息作为包含式边界返回 409 `IncompleteSessionForkError`，目标不存在返回 404。
  分叉已提交后文件应用失败返回 500 `SessionRewindApplyError`，携带源会话和已创建的分叉标识。
  此时文件可能部分恢复，先核对工作区，重试时只请求文件恢复即可。
  会话撤回按同一消息内步骤结束记录与补丁配对，逐路径核对 Git 起止对象、普通文件模式及写后实物。
  多步写入须逐次衔接，缺少终点或现场字节与保存对象不同均报告跳过。Git 与文件检查点在恢复时
  逐级检查目标的父目录，遇到链接或非目录均跳过。检查点暂存前和落盘前分别核验。
  Git 已覆盖的路径只列一次，使用工作树相对路径。其余检查点沿用绝对路径。实际还原至少一个目标
  才报告 `filesReverted`，只更新这些目标的已读版本。显式整树恢复保持精确还原语义。
  检查点清单读取与发布校验记录结构和会话归属，损坏时保留现场。原件按字节核验，同一内容
  可重新原子发布以修复损坏的备份。混合撤回在同一组文件锁内，先逐文件校验、暂存待恢复原件，
  再执行 Git 与检查点的恢复。检查点提交前再次核对目标版本，临时文件随操作结束释放。
  文件已提交后，检查点无法记录或只覆盖部分变更时，write、edit 和 apply_patch 仍报告真实的
  写入结果并在工具正文提示撤回限制。子代理工作树落地回执用 `checkpoint_warning` 表达同一事实，
  其文件版本与父会话落地消息绑定。原件和清单正常时不增加额外提示。
  文本 `write` 与 `edit`（含新建）在同一执行权属内显式 await
  唯一 Format.file，再实际读回正文并生成 after、diff 及行数。格式化沿用当前配置和
  Process 执行器的 host/Task 身份、失败与超时策略，不再由 file.edited 通知执行。
  在完整文本预算内，两工具成功 output 同时报告提交正文到实际读回正文的标准 unified diff，保留真实缩进、
  换行和目标路径。行对齐超出预算时，格式化补丁用整段替换表达可回放的转换，不用它推算最小增删量。
  超出完整文本预算时报告格式化事实和变化位置。正文相同则沿用原成功摘要。即时模型请求和持久 replay 都消费同一
  真实 tool/result，界面 title 保持简短，metadata 仍是实际 before/after 比较事实。
  差异沿现 Tool 统一截断/完整输出资源路径处理，不建额外消息、配置或模型上下文。
  原始附件 write 只传输 verified 快照字节；编辑事件描述已完成的实际变更。
  Office runtime 边界以有界 `WorkArtifactRuntimeError` 保留真实退出码、标准输出、标准错误和
  原始 cause；JSON 明确失败也进入同一错误合同，不丢弃原生诊断。
  该渲染要求现有 Browser Runtime 可用的 Chrome/Edge 与随包 Node/Playwright，不承诺
  Microsoft Office 像素一致性。所有 profile 复用同 Session 完成的 validate Tool 事实授权，
  不允许构造 receipt 替代真实工具结果；每个发布目标分别进入实际编译包资格检查。
  OfficeCLI 只作为该 profile 的固定 adapter/runtime；统一 runtime lock 声明来源、下载上限、包内
  路径、file kind、执行策略与 smoke argv，target package manifest 在权限归一与平台签名后生成并
  校验 SHA、大小、目标 OS/架构和 mode。类 Unix 的 executable 固定为 `0755`，shared library/data
  固定为 `0644`，工作目录固定为 `0700`、暂存输入固定为 `0600`；magic discovery 只补漏并按 kind
  审计，不把所有 native 文件递归改成可执行；
  Source development prepares that same complete target package with
  `prepare:work-artifacts`, selected by the actual source execution identity.
  Its ignored cache is addressed by the immutable runtime lock revision and
  target platform/architecture/ABI. Preparation validates a private staging
  package before atomic publication; concurrent preparation validates the same
  published target. Default tools read that location and the source lock, while
  compiled executables retain their co-located package and lock. Both execute the
  same manifest-verified dependency, with no PATH discovery or injected tool path.
- Work Ledger 的 Multica 导入入口先启动一个可见的 `advanced` Mission。Mission 通过其受限的
  `panel` 协调面读取完整 Multica Squad catalog；adapter 用精确 manifest ID 对 combined Registry
  投影权威 `installed` 状态，并对每个 Squad 读取官方 members endpoint，把完整成员列表归一化为
  catalog 的唯一 `members` 字段，禁止用上游截断的 `member_preview` 构造 mapping。Mission 使用原生
  `question` 的 `multiple: true` 交互展示全部 Squad；每个 option 以精确 Squad 名称作为人类可读
  `label`、以精确 Squad UUID 作为稳定 `value`，已安装项通过通用 Question option 的
  `disabled: true` 保持可见但不可选择，再为每个选中的未安装项创建一个
  `promptProfile: "squad-sdk"` 的独立 Task，并固定选择 `heterogeneous-import` workflow。Mission 独占选择与并行分发职责；
  每个 Task 只对请求中固定的一个 UUID 执行 catalog 证据校验、mapping、preview、修复和 import，
  不再向用户选择 Squad。项目级 `prompt_profile.active` 不因此改变，导入结果仍保持 inactive；
- `PromptProfileResolver` 是 production `skill` tool surface 的唯一投影者；SkillTool 只能从当前
  turn-resolved surface 精确加载名字，并在首次精确加载时物化 supporting files；加载后的相对
  supporting-file 路径仍由同一个 Skill-family tool 以精确 `name + file` 读取，并经过相对路径与
  realpath 包含校验。通用 project `read` 不获得 `projected-skills` cache bypass；
- Skill supporting-file 与 project Read 的文本分页共用计数和裁剪策略。输出达到50KB时，
  当前连续窗口冻结，仍遍历剩余行取得真实totalLines；nextOffset指向最后返回行的下一行，
  不能跳过超限行后把后续短行拼入同一页。文件流和已加载内容均按CR、LF、CRLF解释换行，
  空文件为0行，末尾换行不增加虚构行；Skill/Mission Skill复用同一结果事实。
- command registry 不把 `Skill.all()` 自动注册成 slash command，因此不存在绕过 active profile
  或 agent grant 的第二条执行路径；
- built-in risk 根据描述符中的真实 script、agent、reference、template 和 asset 文件计算，不能把
  带可执行辅助文件的 Skill 宣告为 low-risk / script-free；
- 外部生态 Skill 兼容扫描（`src/skill/external.ts`）在未禁用 `OPENCORVUS_DISABLE_EXTERNAL_SKILLS` 时，
  以只读投影方式扫描项目级与全局级的 `.agents`（含 `$DSH_AGENTS_HOME`）、`.claude`、`.codex`（含 `$CODEX_HOME`）、
  `.dsh`（含 `$DSH_HOME` 及 DSH 配置中的 `customSkillDirs`）。外部文件经 `parseExternalSkillFile` 做有界宽容归一化
  （推断缺省目录名 `name` 与正文单行摘要 `description`、修复已知标量单行未转义冒号、融合 DSH `whenToUse`、Claude
  `argument-hint`/`allowed-tools` 与 Codex `agents/openai.yaml` 元数据，并将外部基础工具名映射为标准核心工具 ID，
  未映射提示记入 `compatibility`），内置与 `.opencorvus` 显式目录保持严格 Schema 与最高权威；
- 外部技能只在同名时比较来源。先核对含工具依赖、平台和正文的规范定义，正文统一换行格式，保留缩进与行尾空格。定义相同且物理目录相同或完整附属目录树的 SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）一致时，合并副本并记录 `merged_locations` 和 `external_ecosystem`。无法确认同源时，同一作用域按 `duplicate_external_skill` 隔离，跨作用域由项目覆盖全局并记录 `external_skill_shadowed`。外部目录始终只读（`writable: false`）。
- 全局指令（`InstructionPrompt`）在 `~/.claude/CLAUDE.md` 之后按序兼容 `$CODEX_HOME/AGENTS.md` 与 `$DSH_HOME/AGENTS.md`；命令注册表（`Command.definitions`）在最低优先级只读投影 `$CODEX_HOME/prompts/**/*.md`、`~/.claude/commands/**/*.md` 与项目 `.claude/commands/**/*.md`，不污染 `Config.Info.command`；`<available_skills>` 目录快照对单条描述执行单行 240 字符有界截断；
- `POST /skill/mount/batch`（`SkillMount.mountDefaultSkillToSquad`）在保持 `PromptProfileResolver` 默认静态 `projectionHash` 不变的前提下，支持将任意已安装默认/外部 Skill 一次性原子写入当前（或指定）专家团全部 `skill_mountable` 且工具兼容角色的 `skill_mounts` 覆盖。

Personal Codex skills, local checklists, or historical task records may describe
how a developer once edited these packages, but they are not runtime authority
for expert-squad behavior. When they disagree with current code, tests, or
`specs/current/**`, current repository sources win.

普通技能与使命技能按同一次扫描开始时的时间判断 `expires_at`。最早到期的有效候选决定这次扫描结果可复用到何时，包括因同名冲突或优先级暂未选中的候选。到期后的首次目录读取按当前来源重新选择，并用同一份结果生成目录与诊断。已经交付的历史和在途工具请求保留原有身份。
普通技能对能力目录发布的来源版本同时包含持久替换版本和本次实际描述集合的身份。技能到期或项目来源变化可以独立于替换事务改变可发现的技能。

### Mission Skills —— 独立目录与 Mission-only 编排面

Mission Skill 复用普通 Skill 的 `SKILL.md` definition、严格 identity、平台与工具 eligibility、
权限、模糊搜索、精确加载、supporting-file materialization 和结果渲染内核，但拥有独立 catalog：

- 项目来源固定为 `.opencorvus/mission-skills/<package>/SKILL.md`；
- user-global 来源固定为 `Global.Path.config/mission-skills/<package>/SKILL.md`；
- 随应用发布的 author source 位于 `src/mission-skill/builtin/**`，构建生成唯一
  `src/mission-skill/builtin-payload.ts`，精确加载时物化到独立 built-in cache；
- 三类来源按 frontmatter `name` 合并成严格 catalog：内置随包重复规范路径直接以 `Skill.InvalidError` 失败；项目/全局等外部来源出现非法定义或重复 `name` 冲突时，将全部冲突候选隔离并在 `issues` 中记录结构化诊断（如 `duplicate_mission_skill`），不存在 precedence、alias 或 filename fallback；
- 共享 owner classifier 只把上述 project/user-global canonical root 内的文件归给 Mission Skill；
  普通 `Skill.all()` 即使扫描更宽父目录也不会吸收这两棵树，而非 canonical 的同名
  `mission-skills` 路径仍按普通 Skill 处理，不会落入无 owner 区域。

`mission_skill` 是 core registry 中的 deferred Skill-family tool，只由
`agent="mission"` 且 `session.kind="mission"` 的 native Mission turn 解析并绑定。Chat、Coding、
Control、Orchestrator、runtime-template worker、Expert Squad package Skill projection、`/skill/**`
与 Skill Manager 均不接收 Mission Skill catalog、prompt 或 tool surface。这里的不可访问是
capability isolation，不承诺对拥有通用 filesystem/process tool 的 Agent 提供原始文件保密。
每个 native Mission turn 都重新解析严格 catalog；若 Composer 读取后文件被删除、改名或变成
非法 definition，真实 `mission_skill` surface/load 会在执行面可见失败，不沿用旧目录快照。

Composer 的 `@mission("<exact-name>")` 与 `@squad("<manifest-id>")` 都是可见原子实体，
并在 Chat/session/task submission 之前直接调用现有 `POST /mission/wake`。Mission-Skill-only
请求不发送 `promptProfile`，继续继承 Mission 当前有效 Expert Squad；同时存在显式 `@squad`
时才发送该 manifest ID。原始可见文本原样成为 Mission user message，Mission 必须通过可见
`mission_skill` tool call 加载每个精确 Skill，再把 durable workflow commitments 写入既有
Mission state files。Mission Skill 不新增 active field、workflow state machine、自动推进或
Task-local squad switching；跨 squad 合作仍由 Mission 创建固定 `promptProfile` 的依赖阶段 Task。

Composer 的 Expert Squad catalog、bounded page、active inspection、Mission Skill 与 Chat capability
请求并行结算到同一个带 scope/request key 的 snapshot；全局入口同样保留真实 Skill 与 Mission Skill
response issues。唯一 problems 数组按数据源记录 request failure 与 catalog issue，界面错误文案由其
派生。局部 bounded Squad search 只结算自己的 search problem，不清除其他目录的问题。完整加载失败
也必须投影到同一个反馈面；显式重试沿既有当前 scope loader 合并并发请求，不自动重试提交。
当前 Expert Squad catalog/page 的投影耦合及有效实体集合保持既定合同；可用的其他类目仍随该快照
展示。键入 Squad 查询与引用搜索沿现有 bounded server search，不能被描述为全量目录枚举或无网络导航。
活跃 Expert Squad 目录在选定 Project 的身份上下文中读取同一 Skill 目录和项目安装包归属。
这两项读取与项目和会话范围的被动目录请求使用同一身份权限；项目执行的 Git 准备由运行入口负责。

随应用分发的唯一内置 Mission Skill 是 `general`。它只在用户精确选择
`@mission("general")` 后加载，并把用户定义的目标交给既有 native Mission 协议、Mission state 与
固定 profile Task 协调面；它不声明领域 workflow、Expert Squad 偏好、自动选择、隐藏状态、alias 或
fallback。项目与 user-global Mission Skill 继续通过同一严格 catalog 添加更具体的显式编排合同。

## Language Server Protocol

Language Server Protocol（LSP，语言服务器协议）由 `src/lsp/` 管理。代码智能工具按目标文件查询定义、引用、
悬浮信息、符号或诊断。应用通过 `lsp` 配置解析匹配扩展名且可用的本机服务命令，按工作区和服务器标识共享进程。
`write`、`edit` 和 `apply_patch` 在文本写入并格式化后，以落盘内容生成诊断，在差异和格式化反馈之前报告。
编辑后诊断复用活跃服务，或按配置启动已安装的匹配服务。对不超过 65,536 个 UTF-16 码元的 JavaScript
文件（`.js`、`.mjs`、`.cjs`），同时在本地分析同作用域内 `let` 和 `const` 初始化前的直接访问，
不执行文件。相同起始位置优先报告语言服务错误。整体禁用 `lsp` 时一并关闭。诊断缺失或失败不改变写入结果。
`code_intel` 的 `diagnostics` 使用同一分析入口复查磁盘文件。结果中 `localChecks` 列出实际完成的本地检查，
`serverID` 仅在使用了语言服务时提供。仅有本地检查时明确标明范围，不能据此推断脚本运行或类型检查成功。
已有服务启动失败仍由主动查询报告，语法不支持或超过本地检查上限时不会报告本地检查成功。

同一工作区的并发首次调用共享一次进程启动和协议握手。空闲回收使用该工作区配置的期限，客户端完成初始化且
协议请求与诊断等待均已结算后才开始计算空闲时间。进程退出结算当前调用，下次查询可重新按需启动；工作区
实例释放会处置其客户端并回收物理进程。

## MCP —— Model Context Protocol

**代码**：`src/mcp/`

| 文件                                      | 作用                                            |
| ----------------------------------------- | ----------------------------------------------- |
| `index.ts`                                | MCP client 管理（连接、生命周期）               |
| `materialize.ts`                          | 把 MCP 工具实例化进 ToolRegistry / agent 上下文 |
| `auth.ts`                                 | MCP 鉴权                                        |
| `oauth-callback.ts` · `oauth-provider.ts` | OAuth 流                                        |

OpenCorvus 作为 client / host 接入外部或 package-scoped MCP server，并把 active projection
授予的工具暴露给 Agent。Task 调度使用内部 projected-agent runtime。原生 `builtin:browser-use` 的常驻 Playwright Sidecar Page 是浏览、ARIA 快照、截图、诊断和 Overlay 实时画面（CDP Screencast）的唯一页面事实源。

`POST /mcp` 将请求中的连接原名用作项目配置、连接状态和凭据事务的同一个键。新增或更新要求
名称非空且不含首尾空白字符（拒绝空字符串与首尾留白）。相同原名完整替换该连接的定义，包括切换本地与远程类型。命令行注册和服务接口共用配置文件的写入、校验与运行时结算。普通配置补丁仍按字段合并。事务提交前比较实际配置
展开与该次字面补丁的预期结果，返回 `mcp_configuration_projection_changed` 表示无法按原值保存。

Local MCP form arguments preserve the authored argument sequence, including an
explicit empty single- or double-quoted argument. Quoted fragments join within
the same argument; whitespace outside quotes separates arguments. The form
parser does not expand shell variables or execute a shell. The canonical local
`command` array and supervised process retain those exact string values.
Task Browser Preview 的 HTTP 存活探针与 Browser evidence 复用同一个 Node sidecar executor：native Task 由 packaged/dev Browser runtime 解析器选择 Node，Capsule Task 由自身 runtime fact 选择 Node；打包后的 OpenCorvus 可执行文件不承担 JavaScript 解释器角色。executor 等待进程退出及 stdout/stderr 结算后解析结果，统一保留超时和输出诊断。HTTP 不可达返回明确的 `reachable: false`；进程或协议错误继续可见，失败的进程内存活缓存项被释放，后续查询可以重新检查。
MCP execution-result metadata has one strict shared reader/schema in the transport
protocol package. Materialization records the actual `isError === true` boolean;
conversation transport and presentation read that fact without changing the
completed protocol outcome, original content or execution control authority.
Generic MCP result materialization preserves explicit `structuredContent` as a
JSON text segment after the original content-derived text, including any text
copy supplied by the server. Embedded text resources accept every string,
including an empty one. This shared projection feeds the existing output budget,
full-file recovery and canonical result persistence; `isError`, original content
and attachments retain their contracts. Builtin Browser and Computer results
keep their provider-identity interpretation, including screenshot attachments.

MCP embedded blob resources preserve valid zero-byte files within the resource
contract; other binary media retain the strict nonempty decoder. Audio content
uses the same project-owned attachment store and the existing Provider transport
capability check. Resource links contribute an ordered JSON reference containing
only their actual public identity and description fields, including size zero;
this does not fetch the URI or grant resource-read authority. Original MCP content
and existing error metadata remain canonical across these representations.

User-selected MCP resources consume the official SDK `ReadResourceResult.contents`
array in source order. Text accepts every string, including empty content; a blob
uses the same resource-specific decoder as embedded tool-result resources,
including valid zero-byte files. Nonempty base64 retains strict validation, and
other binary ingress retains its own nonempty contract. Authored source identity,
filename, MIME and natural Host reading notices remain visible; no single-object
resource-result compatibility path or remote-URI fetch is added.

Projected default MCP result materialization uses the parsed server identity,
separately from the provider-visible Tool name. A Browser screenshot result
exposes its canonical invocation `sourceToolPartID`, page URL and attachment
provenance for strict same-Session interaction-evidence promotion. Screenshot
and observe producers use one output pixel per CSS pixel, matching the declared
Task Preview viewport; display scaling does not change that evidence contract.
浏览器扩展读取顶层 `browser` 配置。可识别的旧内置配置由[配置加载器](05-config.md)迁移。用户自行配置的同名外部 MCP 服务遵循普通服务的连接与授权契约。

MCP OAuth callback broker 是本地 redirect 的唯一 finish 与 HTTP answer adapter。每个 data root 在
`mcp-oauth-callback-broker.json` 保存 mode-`0600` 的稳定 positive loopback port（1–65535）、随机 generation 与 proof secret；文件只描述
broker identity，不描述 OAuth flow。第一个 backend 绑定该 port，peer 通过随机 challenge 的 HMAC
（Hash-based Message Authentication Code，基于哈希的消息认证码）响应验证它确属同一 data root，并在 owner 退出后
重绑同一 port。peer probe/takeover 在每个 runtime 内 single-flight；identity handoff 会先停止旧 local server，再替换
runtime handle。listener 已 `unref`，因此复用它的 backend 正常存活时 callback 可达，而一次性 CLI 不会因 listener
悬挂。proof timeout、连接失败或 response body 读取失败是 `unreachable`，不是身份否定：若旧 port 仍被占用，peer 明确拒绝破坏性轮换；
探测在接收 headers 和读取 body 后都核对同一个取消信号；已经超时/取消的请求即使返回成功状态或空 body，仍属于 `unreachable`，不能成为轮换身份的证据。
收到未取消的完整 HTTP response 后，非 2xx、JSON/shape 解析失败或 generation/proof/HMAC 认证失败都把 owner 判为 `foreign`、选择新 port/generation 并结算旧 generation 的
pending flow。broker identity 或 generation settlement 的 atomic rename 若返回不确定结果，owner 重读 exact identity/flow facts；
一次 `unreachable` takeover refusal 不 retire 当前 peer monitor；只有 replacement 已成功 bind、publish identity 并结算 generation，
或显式 stop，才替换/退役原 runtime。短暂 stall 恢复后 monitor 继续验证同一 owner，owner 随后退出仍自动接管同一 URI。
proof 请求与响应都使用 `Connection: close`，runtime 退役则等待 `server.stop(true)` 完成；因此接管判断不会复用旧 owner 的
keep-alive 连接，显式 stop 返回时旧 listener 及其存量连接都已退出。
每条 ensure 路径在返回 binding 前重试 generation settlement。不同 data root 不共享 secret，因而不能把另一 root 的
listener 误认成自己的 broker。
port `0` 只允许作为进程内动态 bind 请求，不能发布为 durable identity；schema-valid broker 必须已经携带实际 listener port，
损坏 identity 以 typed parse failure fail closed，不 probe、bind 或结算其 generation。
每个 root 的 broker startup 也在进程内 single-flight，并登记在 stop owner 下；stop 与并发 stop 共享一个 settlement，递增 stop epoch，
等待 startup/peer takeover 后再次 retire 全部 runtime。任何跨越 stop epoch 才完成的 startup 都只返回固定 retired error，不能复活
listener 或 monitor；stop 完成后下一次显式 ensure 才能重新启动 broker。

`mcp-auth.json` 是 flow、PKCE（Proof Key for Code Exchange，授权码交换证明密钥）、dynamic client 与 credential 的唯一
事实源。pending state 同时绑定 authorize-time server URL、OAuth client credential identity、callback generation 与完整 redirect URI；dynamic client registration
使用独立的 client callback binding，不能被后来 state 写入伪装成已为新 URI 注册。callback broker 按 exact state 扫描
store，解析活动键 `:2:<projectID>:<exact mcpName>`，从 SQLite Project owner 映射 worktree，再通过
`runWithInitializedIndependentProject` 进入该 Project；不扫描 active Instance，也没有 process-local Project authority
registration。升级前没有 generation 的 pending state/verifier/client facts 在首个 broker generation 下原子结算，token
与 static credential 保留。token commit 同时快照它实际使用的 dynamic client；broker rotation 可删除仅供未来 authorize
使用的旧 client registration，但 refresh token 仍使用该 token snapshot，直至 token set 本身被 invalidate。
活动键的名称精确往返。项目首次进入 MCP 状态时，在当前配置读准入及凭据锁内原子升级旧键。旧
活动和预写材料均能完整绑定到同一唯一配置时，保留原代际、材料和回调状态。存在多个可能所有者、
缺少可证实绑定或当前键已有数据时，原凭据留在同一文件的历史归档字段，当前连接独立重新授权；
pending 和 finishing 分别以 `revoked` 和 `exchange_uncertain` 结算。历史字段只保存数据，
不会授予任何连接凭据。旧回调可按 exact state 定位需要升级的 Project，进入该项目后只从当前键
恢复活动流程，已结算的回调继续使用同一 state 和 callback generation 的终态。项目删除在同一次
凭据清理中移除该项目的历史材料和当前凭据。
通过界面启动的授权在原有不透明 state 内携带展示语言前缀和同长度随机部分。完整 state 仍精确往返并用于
授权状态和终态核对。展示前缀只选择回调 HTML（HyperText Markup Language，超文本标记语言）及
`Content-Language`，未指定展示语言时使用浏览器语言。
每个 OAuth provider connection admission 都通过 store lock 为 absent 或 upgrade-era material entry 初始化一个 non-empty revision；
初始化不 supersede/clear flow，但此后所有 refresh/client/token writes 都携带该 exact revision。显式 remove 之后，已捕获的 legacy
refresh writer 不能以 `expectedRevision=undefined` 复活 credential。
项目凭据记录中的 `runtimeDefinition` v1 绑定准确的规范化连接定义。旧记录首次入场时在同一锁内补齐绑定，保留仍适用的
凭据、授权和代际。项目连接入场、授权租约和配置结算读取同一绑定。连接定义真正变化时推进代际，重复结算同一目标复用
现有代际。结算在凭据锁内核对当前定义与所属配置过渡，撤销的本地等待按准确 state 清理。
OAuth provider 的 authority 显式分成 `connection` 与 `authorization`。普通 startup/admission 的 connection provider 只读取或
刷新已存在的 credential；没有有效 token 时在第一个 interactive SDK boundary 返回 `UnauthorizedError` 并投影 `needs_auth`，
不能 dynamic-register client、读写 state/PKCE verifier 或 redirect，也不能借用另一个 pending occurrence。只有显式 authorize、
finish 和用户主动运行的 OAuth debug probe 取得 authorization authority。connection refresh 记录本次 SDK attempt 实际读取的
token 与 selected client snapshot；save 以及 SDK 对 `tokens`/`client`/`all` 的 invalidation 都在 store lock 内比较 snapshot。
`clientInformation()` 与 `tokens()` 两次 SDK await 之间会在返回 refresh token 前重读 exact token、selected client 和 durable revision，
并再次验证 canonical Project MCP definition；same-value revision replacement 或配置提交都在任何远端 refresh side effect 前中止旧
attempt。callback 或另一 refresh 已提交新输入时，旧 attempt 不能向旧端点发送 token/client、覆盖或删除 winner。普通 `MCP.add`
不等待 callback broker，也不给 connection provider callback binding；broker maintenance 是 stop-tracked background work，因此有效 token 的
连接和 refresh 不依赖 callback listener 可达。authorization provider 不读取旧 token/token client；首个 broker generation 会在删除旧
client registration 前把 legacy `tokens + clientInfo` 快照为 `tokenClientInfo`，保留 refresh 所需的真实 client owner。

`finishAuthCallback` 在 spend 前先要求当前 canonical MCP definition 与 authorize-time server/client identity 精确一致；不一致时
通过 exact revision + state（finishing 时再含 owner）compare-and-swap 发布 terminal；若新 flow 已先取得 auth key，只读取旧 state
的 `superseded`，绝不撤销新 lease。不匹配的当前 occurrence 发布 `revoked` terminal，不构造 token transport。已进入 exchange 后，唯一 transport 仍从 durable authorize-time server/client
identity 与 redirect binding 构造；configuration 在途变化不能把旧 code、verifier 或 redirect URI 送往 replacement endpoint。
若 provider write/renew/reconnect identity fence 观察到 mismatch，已 spend occurrence 收敛为 `exchange_uncertain`；若 old endpoint
在 fence 再次运行前先返回网络或 exchange error，则收敛为固定 `failed`。每次 provider write 与 post-exchange connection
publication 都重新验证当前 identity。
`finishAuthCallback` 通过 credential store 内 compare-and-clear 的单次 spend 完成唯一 admission，并把 pending state
原子移动到随机 owner、credential revision 与 expiry 共同 fencing 的 `oauthFinishing` occurrence。live owner 在 exchange 和
post-auth connection 期间续租，每个 token write 也在 store lock 内验证 exact owner 与未过期 lease；broker 轮换不能改写
或清除 finishing occurrence 的 authorize-time generation、redirect、client 与 verifier。live finishing 阻止新 credential
lease；owner 消失或停顿越过 expiry 后只发布 `exchange_uncertain` 并清理 flow material，永不重放 authorization code。
成功、provider rejection、missing code、exchange failure、pending-generation rotation 与新 flow supersession 分别发布
exact-state durable callback terminal。terminals 是按 state 保存的 occurrence history，至少保留 24 小时；新 lease 不删除旧
terminal，pending 被替代时先发布 `superseded`。terminal publication 清理 finishing state/verifier/binding，但不复制
authorization code、token、provider error text 或其他 secret；tombstone 只额外保留当次非敏感 callback generation，使完成后、
Project 删除后到达的 HTTP duplicate 可由 `state + generation` 精确投影同一 terminal，而无需保留 spendable state。atomic write 的
不确定结果通过重读 exact state/outcome 收敛。
authorization-code token commit 也保存本次写入的 exact token/client/server/credential target；rename 后报错仅在 revision、live
finishing owner 与完整 target footprint 重读一致时视为成功。terminal publish 与 pending abandon 在 rename 前瞬时失败时，仅在
同一 revision 和 exact pending/finishing owner 仍 live 的边界内受限重试同一幂等 mutation；owner 或 outcome 改变时立即停止，
不会把本地成功/失败与 peer waiter 的 durable outcome 分裂。若 authorization server 已成功返回 token，但所有 token-store
pre-rename 写入均失败，唯一 occurrence 发布固定 `exchange_uncertain`，listener/local/peer 都拒绝重放 authorization code。
若 successful 或 failed exchange 的 terminal publication 在 exact owner 上耗尽全部有界重试，owner 停止续租并等待该 lease
到期，再由同一 `settleExpiredOAuthFinishing` owner 发布/读取 canonical `exchange_uncertain`；listener、local waiter、peer waiter
和 duplicate 不得先投影 process-local publication error。

同一进程的 OAuth owner、finish、terminal claim、interactive waiter 与 auth-key-to-state 索引都把 exact `Global.Path.root` 纳入 key；
相同 Project ID、MCP 名和 state 在两个 data root 中仍是两个独立 occurrence。一个 root 的 start/cancel/remove/finish 只能命中该 root
的内存 owner，并由该 root 的 durable credential store 与 callback generation 决定结果。

interactive `authenticate` 不再次 exchange authorization code。发起进程保留 process-local waiter fast path，同时按
`authKey + state` 观察同一个 durable callback terminal；callback 落到 peer broker 时，peer 完成 exchange/terminal write，
发起进程据此立即得到 connected 或固定 typed failure，而不是等待本地 Map timeout。`finishAuthCallback` 在同一 runtime
仍为精确 `authKey + state` 保持一个 in-flight operation：listener duplicate 与公开 SDK callback route 加入同一 Promise，
已进入 resolution 的 callback 通过 callback-owned receipt 穿过 live-map cleanup。命中 durable `finishing` 但没有本进程
operation 的 callback 不得重放 authorization code；它等待 live lease 的 durable terminal，lease 到期则原子发布并返回
固定 `exchange_uncertain` failure。只有 exact `connected` status 可发布成功；`disabled`、`disconnected`、`connecting`、
`failed`、`needs_auth` 与 `needs_client_registration` 都发布同一个固定 failed terminal，因此 listener 与 peer waiter 不会
对同一 exchange 得出不同结论。provider-controlled error description 与 process-local exchange exception 只作内部 cause；只要
durable terminal 已发布，listener response、local finisher、local waiter 与 peer waiter 都投影同一个固定 terminal message。
terminal poll 的 I/O rejection 被计数并在 waiter 边界转换为固定 durable-read failure，
不会形成 unhandled rejection。
`mcp debug` 复用 canonical streaming SDK authorization probe，不另建一套 provider 流程；它以 reject-pending admission 保留已有交互授权，
并在只读探测结束时按捕获 revision terminalize 自己未完成的 state/PKCE occurrence、撤销该 lease，保留允许复用的 dynamic client facts。
公开 SDK callback 入口遵循相同 join 规则：若 peer 已把 exact state 移入 `oauthFinishing`，本进程忽略 duplicate code 并等待
canonical terminal。若 durable state 的 scoped Project row 已删除，broker 以 exact occurrence CAS 结算：pending 发布 `revoked`，
finishing 发布 `exchange_uncertain`，并直接投影该 terminal；listener、本地 waiter 与 peer waiter 不等待 timeout。credential retirement 保留 terminal-only tombstone 时为每个 key
预生成新的 revision；atomic rename 的 ambiguous catch 只有重读到 exact absent/tombstone footprint 才能视为提交，旧 revision 不能
在 pre-rename failure 后复活 credential。Project 删除在 SQLite commit 前耐久发布唯一 v6 active cleanup manifest；该 manifest 冻结
Project generation、ordinary/anonymous kind、完整 `[worktree,...sandboxes]` logical/physical directory identity 与有序 target。ordinary
Project 的每个 target 仅为该 registered directory 下的 `.opencorvus/.r` runtime root，用户维护的 `.opencorvus` configuration 保留；
只有 anonymous carrying Project 删除其唯一专属 root。重复或物理 alias/overlap 在首次 quarantine 前失败，multi-target rollback 逆序恢复。
每个 target 同时冻结从 bigint stat 取得的十进制字符串 device/inode/birthtimeNs occurrence，并在第一次 namespace mutation 前取得同一 operation 的 durable directory admission；
ordinary 与 anonymous target 都必须在 rename 后、rollback 后和 startup recovery 时重读 exact source/quarantine occurrence。rename 已生效但
directory metadata sync 失败时只按该重读事实收敛，不能把 `ENOENT` 当作独立成功证据。rollback 未完全恢复时，active manifest、全部
directory admission 与 Project maintenance fence 一起保留；startup 先验证完整 worktree/sandboxes snapshot，再恢复并统一释放。
多 target admission 在首次 namespace effect 前是 all-or-released：后续 target 的临时冲突会结算所有已取得 token，并退役尚未使用的
manifest/fence，使同一进程可直接重试。commit 后的递归清理在删除每个 quarantine 前验证其仍为 manifest 冻结的 exact occurrence；
同路径 replacement 保留，active manifest 与 admission 继续作为显式恢复边界。
commit 后同一个 cleanup owner 才在一个 auth-store lock/read/write 中选择并退役该 `projectID` 下全部 MCP auth keys，再清理 quarantine；key enumeration
不在 lock 外形成 TOCTOU window。同 Project 的 token/client/static/staged material 一并清除，
其他 Project 的同名 key 保持完整。退役 publication 对 exact pre-rename failure 有界重试；连续失败返回
`committed_with_residue` 并保留 active manifest，startup recovery 重试同一清理。active residue 关闭相同确定性 Project ID 的再准入，
避免新 generation 与旧 credential 共用 key；completed ledger 只重试旧 quarantine，不再退役 MCP credential，因而不能删除重建
Project 的新 token/client。v5 是唯一当前 manifest 事实；旧格式不会作为 compatibility reader、第二套 target authority 或 recovery
fallback 继续执行。退役为仍活跃的 callback 保留上述 terminal tombstone。
Instance 初始化在公共 `Project.Info` 之外捕获不可复用的 SQLite Project-row generation。所有 project-scoped OAuth lease admission、
static credential stage/promote/rollback、reconcile invalidate/remove 与 stale-credential cleanup 都在 auth-store mutation 内复核 exact
Project ID、worktree 和该 generation；删除前先获 auth lock 的 writer 会被后续 prefix cleanup 包含，删除后或 same-ID 重建后的旧 Instance
writer 则在写入前被拒。Project deletion cleanup 是唯一不走该 ordinary admission fence 的 project-wide credential retirement owner。
`Instance.refresh` 仅在同一项目代次内原地更新元数据。同一项目标识重新登记后，刷新会释放旧实例状态并为新代次创建独立的缓存项。
发起刷新的回调仍持有旧租约。退出该回调后，后续操作通过 `Instance.provide` 取得新租约，才能为新代次写入配置。
刷新前已经启动的写入仍须在存储操作中复核项目归属和代次。
OAuth callback 和 dynamic-client 日志只投影 correlation/presence 等固定字段；connection failure 只投影 endpoint presence，不记录 URL、
userinfo/query、provider query error、client id、token SDK error 或 broker proof material。已向远端披露 stored refresh token 后的
`UnauthorizedError` 属于固定 failed connection，不重新解释为首次 interactive `needs_auth`。
The registration command validates pre-registered clients against the OAuth schema, records the issuer, and writes `oauth: false` for explicit opt-out. Dynamic registration uses an empty OAuth object. Diagnostic connections use the configured transport and credential identity.

MCP OAuth credentials bind their authorization-server `issuer` independently of the MCP resource URL. The single
`mcp.oauth.issuer` configuration is required for pre-registered clients and participates in credential identity.
Tokens, dynamic-client information and token-bound client snapshots retain the SDK-provided issuer. New writes
require it. Legacy unbound credentials retire only under their exact snapshot/revision and require explicit
re-authorization; neither discovery nor a resource URL supplies a guessed binding. Existing callback state,
verifier, finishing occurrence and terminal receipts remain in the same durable owner.
连接模式从一次持久读取同时取得凭据代际和匹配 URL 与配置身份的材料。代际存在且材料为空时可继续匿名协议请求。
代际撤销或已选令牌与客户端材料变化时走本地连接失败，项目配置身份仍在披露前独立核对。远端授权挑战沿用 SDK 授权错误。
手动断开在同一运行时状态中发布 `disabled` 与 `reason: manual_disconnect`，保持自动接入抑制并允许显式重连。
配置禁用投影 `disabled`，运行时来源随连接状态或项目配置代际更新。

只有仍为 `pending` 的 provider rejection 和 missing-code callback 才能在一个 store write 中同时 abandon state/verifier 并
发布 terminal；若 code finish 在其后抢先 spend，先加入 callback receipt 捕获的同 runtime operation；若 peer process 已将 exact
state 移入 finishing，则等待 durable terminal，若 peer 已发布 terminal 则直接投影其真实 outcome。connected 与任一固定 failure
都不能被当前 provider-error/missing-code query 重新解释。interactive caller 观察 callback
rejection 后会 best-effort clear 仍由自己 revision 拥有的 pending state；若该 cleanup 本身失败，返回保留 callback error 为 cause
且同时携带 callback/cleanup errors 的 `AggregateError`。

### Browser Use（原生 `builtin:browser-use` 扩展子系统）

Browser Use 作为 `ExtensionHost` 的一等原生扩展（`src/browser-use/extension.ts`，`id: "builtin:browser-use"`）挂载，受声明式 `RuntimeProfileFeatures.browserUse`（`studio-full: true`、`cli-minimal: false`）与 `config.browser.enabled` 门控，已彻底删除遗留 `src/mcp/browser/*`（45 工具伪 MCP 包装）与 `opencorvus mcp browser` CLI 子命令。

- **4 个正交原生工具**（均注册在 `GLOBAL_TOOL_IDS` / `codingGlobal`，默认在 Revision 0 进入零 Schema `deferredRoutineToolNames`，经 `capability_search` 单步激活）：
  - `browser_session`（`open` / `tabs` / `new_tab` / `attach_tab` / `select` / `storage` / `status` / `close`）。无编号的 `status` 列出本对话的会话编号、模式、控制权 `ownership` 和交还后是否还需观察活动页 `fresh_observation_required`。同时返回 `configured_mode` 和扩展安装、连接、暂停、浏览器名称与可控页数。连接可用时，`available_browser_tabs` 最多列出 50 张符合项目策略的标签，标明原生编号、标题、地址、活动、休眠和物理附着状态。指定 `session_id` 返回同样的控制信息和具体标签，读取期间控制权变化会中断该次查询。标签的 `has_snapshot` 只描述该页的快照。交还后只读后台页不会解除对活动页的观察要求。`close` 指定 `tab_id` 时先验证身份，过期编号返回 `BROWSER_TAB_NOT_FOUND`。只要还有标签就保留会话、所有权和投屏订阅。
    隔离模式下，`open` 的 `viewport` 决定浏览器上下文的默认视口。`new_tab` 继承该值，显式指定的尺寸只作用于本次新标签，并在导航之前生效。两种操作均返回该页的实际视口。连接已有浏览器时保留外部对窗口尺寸的控制。
    仅受管页报告的新子页进入同一会话的标签表，并在列表中提供 `opener_tab_id`。当前选中页的新子页成为选中项，后台页打开子页保留原选择。动作回执保留执行页 `tab_id`，若选择已不同且仍有页面则另报 `active_tab_id`。接管标题、地址和投屏跟随会话的选中页，后台求值只返回目标页结果。关闭会话不枚举或关闭外部上下文的其他页面。
    选中页关闭且剩余多个受管页时，隔离会话按下述原生标签身份确定浏览器选中的页面。关页回执、标签列表、默认读写和投屏共用同一次选择，显式切换、连续关闭或销毁会话使过期结果失效。仅剩一页时直接选中该页。外接模式和原生选择无法唯一确认时，按受管关系选择仍存活的父页，其次为首个剩余页。关闭后台页保留选中项。
    隔离模式和扩展模式在人工接管并观看实时画面时核对浏览器选中项，交还时独立核对一次。隔离模式按上下文内唯一激活标签匹配受管页面，扩展模式按浏览器最近聚焦窗口的活动标签和页面目标编号匹配。无法确认时保留会话选择。`attached_chrome` 和 `cdp_endpoint` 不接管原有标签。多个观看者共享同一投屏，最后一位离开时撤销在途选页。一次接管期间的并发交还共享同一结果，统一撤销旧快照并发布一次交还事件。再次接管或释放会话会中止此前的交还。
  - `browser_observe`（`snapshot` 官方 Playwright `page.ariaSnapshot({ mode: "ai" })` + `aria-ref=eN` + 增量 Diff / `text` / `diagnostics` / `perf` / `webmcp`，默认不回传截图）。全部模式支持 `screenshot: true`，返回同一标签当前视口与观察结果。采集期间发生主框架导航或标签关闭时返回过期错误。后台标签的观察和动作保留各自的来源，接管菜单的标题与地址仅随活动页更新。交还控制后，由对活动页的成功观察解除重新观察提示。
    - `snapshot` 和 `text` 可在指定的 `frame` 中观察。传入 `scope_ref` 或 `selector` 之一时指向该引用或选择器首项。截图保持当前标签的完整视口。语法错误、过期页面、中止与截图失败保留各自的错误语义。
    - 显式选择器的快照与文本回执在 `selector_probe.matches` 记录读取前的匹配总数。正数时 `first_visible` 是首个匹配项的布局可见性，视口外的控件也可为真。预读与随后采集之间页面可能变化。保留首项语义，不重选、不等待。零匹配、隐藏首项、树为空和属性缺失分别表达。普通整页、只选框架或按引用读取沿用原范围。
    - `snapshot_status` 为 `captured` 的快照携带 `snapshot_id`、`snapshot_kind` 与真实树。局部快照覆盖目标子树，只有连续且范围一致的整页快照才做增量比较。当前目标缺失时返回 `target_missing` 并交付请求的视口图，清除该标签旧快照编号和增量基准。动作使用最近成功且仍有效的快照编号。
    - 新快照回执的 `snapshot_scope.root` 表示 `page`、`frame` 或 `subtree`。显式限制深度或筛选交互控件时同时返回 `depth` 或 `interactive_only`，深度先于筛选生效。`full` 表示该范围的完整结果。每次采集替换本标签可查询的引用范围，局部树外的旧引用不再可用。文本读取不替换引用，动作新采集的快照以整页为范围。
    - `text` 默认读取当前正文。`text_status` 为 `read` 时返回原始文字及 `truncated`，空字符串也属于已读取。当前目标或属性缺失分别返回 `target_missing`、`attribute_missing`，此时仍交付请求的当前视口图片。等待未来内容使用动作 `wait`。
  - `browser_act`（单次有序动作批处理 + `snapshot_id` 过期校验 `STALE_SNAPSHOT` + `aria-ref=eN` 优先定位 + 表单/对话框/上传下载/WebMCP 调用）
  - `browser_act` 成功读回时在目标标签锁内记录 `url`、`origin` 与 `has_snapshot`，包含 `return_snapshot: "none"` 及只取截图的请求。页面事实与可选的新树独立。导航使旧引用失效；没有读回时只保留已执行步骤和实际错误，不能把未知来源标为 `about:blank`。
  - `browser_eval`（受控页面 JavaScript 执行；始终归类为 `external_effect`、需智能体控制权、逐次审批且执行前作废当前快照，详见 `security-permission.md`）
- **项目生命周期**。Browser Use 和 Computer Use 由 `createInstanceState` 分别管理。扩展注册、工具、控制路由和会话删除在当前项目内使用同一服务。释放项目或重载扩展只结束对应实例的资源。不同项目仍可能操作同一台物理桌面。
- **无障碍树增量**。浏览器与桌面共用有序行差异。移动保留两端之间的行上下文，变更块包含原树和当前树的位置。大范围变更或超出有界编辑距离时直接返回本次完整内容。浏览器导航、交还控制、过滤视图、边界框、深度、局部或框架切换重新建立可比基线。
- **浏览器工作进程**。每个使用浏览器的项目实例按需启动一个常驻 Node.js 进程（`BrowserRuntimeHost`）。源码模式编译缓存 `worker-entry.ts`，发行包使用 `browser-runtime-node/worker.mjs`。项目内按对话隔离所有权，`disposeConversation` 只关闭该对话对应的上下文与页面。
- **中断和动作回执**。浏览器操作绑定当前执行轮次和浏览器控制周期。接管撤销旧操作，交还清除各标签的快照和差异基线，再次执行 `browser_act` 前须重新观察。任务停止与超时按原请求编号和对话取消，实时画面独立。每个标签通过单份先进先出许可串行处理观察、动作和求值，取消时退出排队。工作进程在取得许可后、每个动作和逐字输入间检查，支持取消的驱动调用传入本次请求的信号，直到实际执行结算才释放许可。已派发的单次底层调用可能完成。批次保留 `completed_actions`，被截断的输入在 `failed_action.details.typed_code_points` 中记录已确认的 Unicode 码点数，回读失败通过 `readback_error` 单列。驱动操作到期返回 `BROWSER_OPERATION_TIMEOUT`，取消保留原请求原因，工作进程错误另行报告。任务级停止仍以任务取消终态为准。
  动作与回读分别按失败时的受管页面身份解释未分类的驱动异常。执行页已关闭、会话还有页面时报 `BROWSER_TAB_NOT_FOUND`，会话已清空时报 `BROWSER_SESSION_NOT_FOUND`，目标仍在时保留 `BROWSER_WORKER_ERROR`。已完成步骤、驱动诊断和部分输入计数保留，批次的剩余动作不会转移到新选中的页面。
- **实时画面**跟随会话活动标签，共享采集和最新一帧。每位订阅者先收到 `ready`，再接收 `frame`。连接写入期间只保留一个最新待发帧。最后一名订阅者离开时释放采集，关闭会话或工作进程退出时结束相关订阅。
- **显式浏览器身份边界**。默认 `config.browser.mode = "isolated"` 使用临时配置且未显式指定 `headless` 或环境变量覆盖时默认以无头模式运行（直接在右侧栏内嵌实时画面中展示，不向桌面弹出独立窗口；设置项或环境变量可显式切回有头），导航策略默认拦截回环、私网和云元数据地址，支持来源名单和 `config.browser.allow_private_network`。同一对话下 `browser_session(action="open")` 若已有相同模式且归属 `agent` 的活跃会话，则复用该会话（按需 `new_tab` / `attach_tab` 或返回当前标签列表），不静默夺取 `human` 接管中的会话。`remote_debugging` 自动发现本机 Chrome / Edge 144+ 默认配置目录下的存活 `DevToolsActivePort`（纯回环 TCP 探活，不触发弹窗）并直连其 WebSocket 端点，无需安装插件即可复用用户已登录浏览器（首次连接由浏览器弹出原生「允许」确认框，关闭会话仅关闭 OpenCorvus 创建的标签页并断开传输）。`attached_chrome` 使用托管 Chrome 配置及其 `DevToolsActivePort`，`cdp_endpoint` 连接明确指定的端点。仅隔离模式支持存储状态导入和导出。任何模式均不自动切换身份。
- **浏览器体系分两层**。运行身份层由上面的五种模式定义。日常登录态可使用免插件的 `remote_debugging`（Chrome / Edge 144+）或已配对的 `extension`，干净环境使用 `isolated`，托管持久配置 `attached_chrome` 使用独立的 `chrome-cdp-profile`，外接服务使用 `cdp_endpoint`。统一控制层中，智能体工具与右侧栏操作员共用项目级 `BrowserUseService`、会话归属、接管与交还；当前对话出现新的智能体浏览器会话时，右侧栏浏览器自动展开并附着实时画面，已选项目且无任务开发预览目标时右侧栏默认采用 Live 实时模式。`browser_preview` 仅管理开发服务器、发布任务预览地址，其已验证回环来源由工具传给 `trustedLoopbackOrigins`。来源名单仍生效。
- **真实浏览器扩展**。操作员从本机 `/global/browser-extension` 管理预配对目录、下载包、本机浏览器检测与连接，在 Chrome、Edge 等 Chromium 浏览器中加载 Manifest V3 扩展。`ExtensionBundle` 动态解析当前 `Global.Path.data` 下的规范路径，支持 Windows 目录锁安全原子更新与写后全量物理文件核验，文件管理器展示操作直接高亮选中扩展目录本体，且服务端启动时若检测到已安装扩展会自动将 `relay-config.json` 对齐至当前监听端口（保留原 256-bit 令牌）。每个本机进程绑定一个通过首帧认证的扩展。每个浏览器会话持独立的一次性票据连接 Chrome DevTools Protocol（CDP，Chrome 开发者工具协议）中继。不同项目、工作树与工作进程可以并发使用。未配对或暂停返回 `BROWSER_ATTACH_FAILED`。
  - `Target.setAutoAttach` 只订阅后续子页。打开时指定 `browser_tab_id` 则仅借用该页，仅指定地址则新建并导航。均省略时按聚焦窗口活动页、其他活动页、最近访问排序，借用一张非休眠页。无可控候选时自建 `about:blank`。内部页面、本机服务 `/ui`、`blocked_origins` 命中项及 `allowed_origins` 以外的来源在枚举和附着时排除。显式选中休眠页可能唤醒该页。
  - `attach_tab` 和操作员 `POST /browser/:browserSessionID/tabs/attach` 用原生编号向当前会话借页并选中。协议由 `OpenCorvus.attachTab`、`OpenCorvus.detachTab` 承载，按目标身份匹配 Playwright 页面。后续操作使用会话内的 `tab_id`。只跟踪当前客户端已持有父页新开的子页，按 `openerTabId` 关联，保留 `opener_tab_id`。
  - 同一扩展连接的物理池按标签串行附着和释放。每个客户端独立记录持有页、创建页、页面和子目标会话。调试事件发往持有者。新客户端在框架树就绪后获得已有执行上下文。每页的投屏只启动一次，帧由中继确认后分发到订阅通道，最后一条通道退出才停止。借用页只解除调试，物理关页限创建者独占的页。断开时按连接释放，暂停、撤销配对与扩展失联结束所有关联连接。
  - 扩展模式按页显式设置尺寸，省略时保留原生窗口。操作员视口请求支持尺寸或 `reset: true`，清除仿真后回读窗口内宽和内高。真实下载使用标签的下载开始、完成事件与 `chrome.downloads` 中本次新产生的唯一对应记录，核实字节数后复制到目标目录，保留浏览器原始文件。无法唯一匹配时报告失败。
- **提示注入防线与 Overlay 协同接管**：页面快照与文本输出均包裹在 `<untrusted_web_data>` 边界标签中；Overlay 通过 `GET /browser/sessions`、`GET /browser/:browserSessionID/stream`（基于 CDP `Page.startScreencast` 的 SSE 实时画面流）与 `POST /browser/:browserSessionID/{takeover,return}` 提供内嵌实时画面与一键协同接管/交还（接管立即锁定 Agent 写动作返回 `BROWSER_HUMAN_TAKEOVER`，交还时作废旧 `snapshot_id` 并写入 `SessionEventLog` `session_control` 事件）。
- **跨进程控制**。多个服务共享运行根时，同一对话可由原进程持续待命。界面为浏览器列表、实时画面、接管和交还携带所属 `sessionID`，桌面状态、接管与交还也绑定该对话。未指定对话范围的浏览器接口只面向当前实例。带范围的请求按 `SessionPromptOwner` 精确物理进程和代次到达持有者，浏览器编号还需匹配对话。已知在另一进程但无法确认或联通时返回 `NATIVE_CONTROL_UNAVAILABLE`，禁止在当前进程重放写请求。
- 每个物理服务进程的监听器共用一条本地进程间通信（Interprocess Communication，IPC）通道，Windows 使用命名管道，其他系统使用 Unix 域套接字。地址绑定运行根和进程实例。仅受理上述控制操作及[交互会话中断](03-control.md)，请求校验一次性挑战、访问域、项目与执行代次，回到持有者的应用路由执行。画面按原始流传递，取消释放上游订阅。最后一个监听器关闭时释放通道。连接、控制权及观察有效性只由原生服务持有，进程退出后不会复活。
- **多页面同步**。挂载的活跃控制卡按服务连接和对话共享 `GET /session/:sessionID/native-control-events`。订阅建立、重新连接及已提交的控制权变化只通知应重新查询的控制类别。会话日志以当前序号和已有跨进程提交唤醒驱动，不将历史控制权或页面缓存当作当前状态。工具打开、操作与关闭以实时完成部件或会话快照中新出现的完成部件为刷新依据。菜单收起时仍能发现真实连接的创建与释放，普通聊天不订阅控制通知。

### Computer Use（进程内原生 `builtin:computer-use` 扩展子系统）

Computer Use 作为 `ExtensionHost` 的一等原生扩展（`src/computer-use/extension.ts`，`id: "builtin:computer-use"`）在 Host 进程内直连随包分发的 `@trycua/cua-driver@0.84.1`（UniFFI 原生绑定），受 `RuntimeProfileFeatures.computerUse` 与 `config.computer.enabled` 门控，已彻底删除遗留 `src/mcp/computer/*`（Stdio 子进程 → Localhost HTTP 回调同进程 Host 自环）与 `opencorvus mcp computer` CLI 子命令。

- **4 个正交原生工具**（默认在 Revision 0 进入零 Schema `deferredRoutineToolNames`，经 `capability_search` 单步激活）：
  - `computer_session`（`attach` 默认 `capture_scope: "auto"` 窗口优先模式 / `status` / `health` / `escalate_desktop` 显式升级全桌面 / `destroy`）
    - `status` 省略 `session_id` 时读取当前对话的 `sessions` 列表，包含零个或一个会话的当前状态。传入编号时读取该会话的状态对象，已失效或不属于当前对话的编号返回 `COMPUTER_SESSION_NOT_FOUND`。
  - `computer_discover`（只读零弹窗列出窗口 `list_windows`、应用 `list_apps`、桌面无障碍概览 `desktop_tree`，并标注自控与敏感应用拦截原因）
  - `computer_observe`（`mode: "window"` 基于 Windows UIA / macOS AX / Linux AT-SPI2 返回结构化控件树、`element_token`、Z-Order 遮挡报告与增量 AX Diff；`mode: "zoom"` 返回原生分辨率局部放大图；`mode: "desktop"` 需先经 `escalate_desktop`）
  - 类型化驱动边界用 `bigint` 表示窗口号。应用、租约键、工具和控制状态的 `WindowId` 使用无符号 64 位规范十进制字符串。未知层级保持 `null`，超出安全整数范围的层级按十进制文本传递并精确比较。
  - 窗口观察默认返回控件树和增量，显式请求 `include_screenshot: true` 才附图。图片原件与实际媒体类型、尺寸由附件存储和图片字节确定。局部放大绑定当前窗口截图 `snapshot_id`，在已验证原图按呈现像素的半开矩形裁切，返回独立快照、父快照、来源区域和呈现尺寸。动作使用该快照内的局部坐标，映射回原图后交给驱动。整桌面观察和回读使用原生分辨率和可用的捕获编号。
  - 浏览器与桌面截图在模型回放中保留单画布。每个桌面会话和每个浏览器标签保留最近一张交互截图，另按时间倒序共享两张历史截图的媒体预算。其余保留原始回执、附件定位与明确的省略原因。脚本汇聚按原调用顺序绑定附件下标。实时投屏事件按订阅轮次投递，标题使用页面事件缓存，逐帧发送无需等待标题。
  - 窗口观察的 `max_elements` 请求遍历节点数预算，查询时至少为平台默认值。`max_depth` 限制深度，`timeout_ms` 仅指定该次原生控件树遍历时间。驱动先遍历再按不区分大小写的子串筛选。窗口可能暴露后台文档，需结合控件祖先与实际页面判断归属。`element_count` 和原生控件索引保留本次遍历范围。窗口观察以 `treeFormat: "both"` 读取树与控件，完整视图保留原生快照编号用于 `since`，无变化时省略重复样本。查询时驱动直接提供筛选后的树及对应的结构化控件，`coverage.elements_scope` 和 `coverage.sample_scope` 均为 `query_tree`。未查询的观察和动作回读从全部遍历控件中取样。两种样本均按原生顺序保留至多 120 项，动作按本次观察全部返回控件校验，稀疏索引在当前窗口快照中解析为原生 `element_token`。整桌面观察只支持桌面目标。局部放大沿用所属驱动会话与该窗口截图的像素坐标。有限、截断或降级的观察与动作回读附 `coverage`，传递原生完整性、截断原因和遍历计数，不作为下次完整树的增量基线。
  - 窗口列表的 `z_index` 越大越靠前，驱动无法提供时保持 `null`。桌面坐标命中和同等匹配的截图候选共用这一顺序，未知层级的候选也可能在前。截图无法唯一选择时报告歧义。观察的遮挡比例按确定在前的窗口交集取并集。缺少目标、无法确定可见面积或重叠窗口次序不明时使用 `state: "unknown"` 和 `covered_ratio: null`。驱动健康、窗口发现和可获取截图是不同能力，尤其在 Linux 上应分别确认。
  - 平台报告、面板截图和桌面服务通过同一个动态导入加载原生驱动。编译产物按可执行程序旁的 `package.json` 解析原生包的 `import` 入口，使用与 `require` 共同的物理解析起点。模块可加载只说明依赖可用。Linux 请求图片时读取驱动的 `screen_capture_capability`，明确失败时用 `COMPUTER_BACKEND_ERROR` 返回原始能力诊断。纯控件观察独立可用。同一时刻并发的 Linux 请求共用正在进行的检查，检查结束后的请求重新获取当前能力，包括显示环境恢复后的结果。面板单次截图在操作完成或失败时均释放持有的驱动。
  - `computer_act`（有序批处理动作组，优先用控件及受支持的后台投递，`set_value` 直接接受进程号、控件和值。支持 `snapshot_id` / `observation_digest` 过期校验 `STALE_OBSERVATION`、物理桌面锁串行化与执行后自动回传增量观测）
  - 同一运行根的各服务进程共用桌面锁，覆盖观察、动作组及回读。缓存只记目标编号和随机版本。动作派发前使桌面及目标窗口的早先观察失效，关闭应用涉及同进程所有窗口，桌面动作涉及全部窗口。版本不符或丢失时先重新观察。该协调范围限于经这些服务派发的输入，不能推断外部应用或人工操作。
  - 已授权的 `computer_act` 在支持的 OpenAI Responses 线路声明为 `openai.computer`。工具面固定当前窗口观察或已显式升级的桌面，允许首批仅截图。九类原生动作共用 `SessionProcessor → executeCollectedToolCalls → PermissionAuthority → ComputerUseService`，批内按顺序执行并在锁内回读。等待可取消，移动使用 `moveCursor`，双击保留次数和修饰键语义，滚动将像素位移按 40 px/行换算为驱动行刻度（1..50，双向滚动先纵后横）。驱动仅支持起止点拖动且滚动不支持按住修饰键，连续多点路径、零位移或带修饰键滚动返回含原始动作的 `COMPUTER_UNSUPPORTED_ACTION`。桌面批内单次捕获编号 `capture_id` 仅由首个桌面坐标点击消费，并在批内中间 `screenshot` 时刷新。
  - 每项待确认内容随实际目标、快照、动作及投递方式绑定到本次权限请求，用户可以一次确认所列全部检查或拒绝。自动模式、已有授权和自动回复均不能确认。拒绝、接管、部分失败和回读失败保留真实终态及已执行前缀，未知结果不重发。
- **宿主机安全防线与 DPI 契约**：
  - **防自控保护（Self-Control Prevention）**：硬性禁止 Computer Use 观察或操控 OpenCorvus 自身进程 PID、窗口及审批弹窗（含全桌面坐标命中检测），违反即返回 `COMPUTER_SELF_CONTROL_FORBIDDEN`。
  - **敏感应用拒绝名单**：默认拦截密码管理器、系统认证/UAC 等敏感应用（`config.computer.app_denylist` / `app_allowlist`），返回 `COMPUTER_SENSITIVE_APP_DENIED`。
  - **Windows DPI 契约**：`src/computer-use/windows-dpi.ts` 在创建原生驱动前通过 Koffi 建立并验证 Per-Monitor V2 DPI 进程默认值。
  - 应用启动使用 `launch_app`。公开的 `app` 映射到驱动的 `name`，Windows 绝对路径使用 `path`，应用用户模型标识（Application User Model ID，AUMID）使用 `aumid`。独立参数数组按顺序传入 `additional_arguments`。普通点击使用驱动的类型化 `click`，保留作用范围、按钮和次数。Windows 带修饰键点击必须显式请求前台，否则返回 `COMPUTER_BACKGROUND_UNAVAILABLE`。带修饰键的点击/双击与显式 `delivery_mode: "foreground"` 的键盘输入（`type_text`、`press_key`、`hotkey`）经 `callTool` 以规范 64 位整数 `window_id` 精确传递 `modifier` 与 `delivery_mode`，避免丢弃修饰键、静默切前台或死锁。动作回执保留驱动 `effect` 和原始证据，派发成功不能代替实际选择结果。单键使用 `press_key`，组合键使用 `hotkey`。
  - **桌面会话生命周期**。同一项目内每个对话只拥有一个有效桌面会话。默认窗口优先，显式窗口限定保持该范围。桌面升级在权限审核后核对同一原生会话及控制权，再原子更新服务作用域。并发连接按对话串行，后续连接复用已发布的会话。按编号查询、默认查询和控制请求读取同一记录。销毁先撤销原会话，等待该会话已派发的动作和观察结算再结束驱动会话。对话释放中止排队请求并回收迟到的连接，项目释放在全部相关操作结算后关闭驱动。不同对话独立连接，物理桌面操作仍共用进程锁。
  - **人类接管与健康诊断**。Overlay 与 HTTP 路由 `GET /computer/health`、`POST /computer/{status,takeover,return}` 直连 `ComputerUseService`。控制卡绑定对话和桌面会话编号。会话已结束或已被替换时，原卡显示已结束，不能控制后续会话。接管和交还写入 `SessionEventLog`。
  - **取消与恢复**。观察和动作在排队前绑定当前桌面控制权与工具执行轮次，跨项目共用进程内物理桌面锁。接管或销毁撤销该轮等待者及未派发动作，交还不恢复旧请求。已派发动作保留真实回执，中途停止时 `failed_action` 指出首个未派发步骤并标明 `COMPUTER_RUN_REVOKED`。失效轮次的迟到回读不能发布新观察。交还后须重新观察目标窗口，旧引用返回 `STALE_OBSERVATION`。启动应用不依赖已有窗口。
  - **窗口观察的有效性**。遮挡比例按目标范围内前景窗口的矩形并集计算。最小化或不可见窗口仍可返回有效控件或截图。两者都不可用时，观察返回 `COMPUTER_TARGET_OCCLUDED`，先前的观察失效。已执行动作的回读错误通过 `observe_error` 单独报告，`completed_actions` 仍表示实际完成的步骤。
  - **动作和观察绑定**。窗口与整桌面共享一个当前观察。物理桌面锁内核对入队时观察、显式快照或桌面摘要和整批目标，窗口动作沿用该观察中的进程及窗口号。显式目标或控件不符、混用窗口与桌面时返回 `STALE_OBSERVATION`。纯启动应用独立于窗口。输入派发时消费观察，成功的窗口回读在 `observe` 中给出进程号、窗口号、新快照和控件样本。历史窗口树仅用于差量。

### 通用项目 MCP 连接契约

项目 MCP 连接的接入和发现只接纳项目配置中显式声明的外部 MCP 服务器（不再保留内置 `browser` / `computer` 伪 MCP 保留名）。公开连接及授权操作在 `/mcp/connect`、`/mcp/disconnect`、`/mcp/auth`、`/mcp/auth/authenticate`、`/mcp/auth/callback` 的 JSON 请求体接受规范非空、无首尾空白的 `name`（与配置写入共用同一名称契约，拒绝空字符串与首尾留白）。手动完成授权另携带 `code` 和 `state`，浏览器本地 redirect 仍由 `/mcp/oauth/callback` broker 按 state 管理。
连接、断开、授权启动及当前项目提示和资源读取先等待本项目已观察配置的运行态结算。具名操作以同一精确连接配置和代际执行，遇到操作中的配置更换返回 `MCPConnectionConfigurationChangedError`。
Conversation capability catalog 由唯一 `mcp-config` owner 一次发布外部 configured server 与当前精确投影的 MCP tool 完整集合，重复 owner 继续失败关闭。`tool` 与 `mcp_tool` 是不同 canonical kind；跨类型搜索使用 `next_owner_kinds:["call_tool"]`，禁止 generic source merge、kind alias 或隐藏扩展。

浏览器和桌面工具抛出的协议错误以命名错误进入共用工具失败链路。原始说明保留在 `message`，`data.canonical_error_metadata.code` 保存协议错误码。工作进程、宿主、持久化与模型重放使用同一条失败事实，原生调试上下文不进入错误元数据。已返回的动作批次按其 `completed_actions` 和 `failed_action` 分辨各步结果。

### 跨生态外部 MCP 静态发现与受控导入

`McpDiscovery`（`src/mcp/discovery.ts`）提供宿主中立、纯静态有界（单文件 `<= 256 KiB`、零子进程调用、零动态代码求值）的外部生态 MCP 发现与受控导入通道，覆盖 Claude Code（`~/.claude.json`、`~/.claude/settings.json`、`<project>/.mcp.json`）、OpenAI Codex（纯 TypeScript TOML 解析器读取 `$CODEX_HOME/config.toml` 与 `<project>/.codex/config.toml`）、DeepSeek Harness（安全自定义 YAML 标量提取器读取 `$DSH_HOME/profiles/*/cordis.patch.yml` 与 `<project>/.dsh/cordis.patch.yml`，将 `!!js process.env.VAR` 只读提取为环境变量引用）及 Cursor（`~/.cursor/mcp.json`、`<project>/.cursor/mcp.json`）。

扫描报告（`GET /mcp/discovery`、`GET /global/mcp/discovery`、`opencorvus mcp scan`）严格剥离远端 URL 查询凭据与命令行敏感参数，仅返回脱敏 `summary`、`envVarNames` 与 `missingEnvVars`；对已被原生内置工具或内置旗舰 Skill 覆盖的外部插件（如 `dsh-vision-toolkit` → `vision_inspect`、Playwright/Browser MCP → `browser`、Computer Use MCP → `computer`、`archify`/`open-design`/`nuwa`）直接标记 `status: "native_equivalent"`；忽略与已导入指纹持久化于 `Global.Path.data/external-asset-discovery-state.json`。用户显式确认导入（`POST /mcp/discovery/import`、`POST /global/mcp/discovery/import`）后，统一通过既有 `updateGlobalConfigPatchAtomic`、`Config.updateProjectPatchAtomic` 与 `MCP.configure`（项目级静态远端密钥自动拆入 `McpAuth` 凭据仓，缺省未就绪环境变量项默认 `enabled: false`）写入唯一权威配置 `opencorvus.jsonc`，不建立第二套运行时 MCP 配置源。

### Browser / Computer 按需操作指南

`skill/builtin/browser-use/SKILL.md` 与 `skill/builtin/computer-use/SKILL.md` 是操作指南唯一源，沿现有 generated builtin payload 分发。Skill 元数据供能力发现使用，正文通过实际的 Skill 加载或 `browser_session(open)` / `computer_session(attach)` 结果自然进入上下文，不新增强制加载 gate。

Multica Squad 导入复用同一 MCP client 与 package projection，不创建第二套运行时。mapping 为每个 source Agent 显式声明 `base_role`；普通 routing Squad 使用 `{}` workflow 和 Task direct dispatch，只有 source evidence 证明固定多阶段契约时才声明 workflow，禁止按 node 名称、label、member 顺序或 leader 身份推断 typed adapter。adapter 接受不含 credential、header、OAuth（Open Authorization，开放授权）、command 或 environment 的公开 remote HTTP/SSE（Server-Sent Events，服务器发送事件）配置，并在 preview 阶段真实连接、遍历分页、精确读取 tools/prompts/resources。能力清单进入 source digest，import 会重新发现并拒绝漂移；生成声明归属于精确 Agent 的 `agents/<agent>/mcp/*.jsonc`，由 package MCP server/leaf `capability_refs` 和 `PromptProfileResolver` 单源投影。

结构完整、无 secret / remote 字段的 local process 声明只能先成为 typed repair candidate，仍然保持 blocker。当 Agent 根据完整 source evidence 确认它是 browser automation capability 时，必须在同一 Task 内直接修复 mapping，不弹出“修复后导入 / 取消导入”Question；host 禁止用 command / server 名关键字推断语义。修复后的 mapping 通过精确 source Agent 与 server identity 声明唯一的 `opencorvus-browser` replacement，重新 preview 并把 4 个原生平台工具 refs（`capability:tool:platform:tool-registry:browser_{act,eval,observe,session}`）同时绑定到 source / mapping digest；生成 package 只给相应 Agent 投影原生 Browser Use 工具，不写入或执行原 command / args。redacted、带 credential/environment、畸形或语义未知的 local process，以及不可达、重复/空能力或分页异常的 remote MCP 仍然是 blocker，除非 mapping 用精确 source Agent/server 元组和非空 evidence reason 显式声明该单一 MCP 不进入 target projection；该 omission 进入 source/mapping digest、preview、README 和最终报告。redacted 配置没有可验证 server identity，不能使用 omission。禁止 generic ignore、静默丢弃、host 自动推断替换、导入 Multica PAT（Personal Access Token，个人访问令牌）或把 MCP credential 写入 package。Human member 与 archived source entity 只作为 roster/runtime provenance 记录，不成为 OpenCorvus worker，也不单独阻止 package materialization。

Multica 生成 package 时复用 `@opencorvus-ai/sdk/expert-squad-authoring` 的唯一 writer，不手写第二套
manifest/目录 materializer。导入 source `updated_at` 的日期表示该 source revision 日期，首次生成的
OpenCorvus package version 为 `YYYY.MM.DD.1`；source digest 仍是 preview/import freshness authority。
mapping 不创建、映射或引用 `universal-build`，该能力由 runtime scheduler projection 独立提供。Task
Artifact 的 `artifact_search` / `artifact_read` / `artifact_select` 只在 scheduler manifest 声明精确
`capability:capability_set:platform:tool-registry:scheduler-transport` typed ref 或相应 direct Tool refs 时投影给
scheduler；scheduler base set 不包含 transport，runtime 不在 resolved projection 后追加隐藏 scheduler Tool。
所有 worker 的 Artifact transport 仍由 platform worker transport 唯一追加，manifest 不复制或覆盖该 set；
Artifact transport 可用不等于当前任务必须先枚举目录：明确授权的新鲜项目文件或网页可经已有只读工具直接检查。
用户固定的不可变 Artifact 和 package 要求的已发布 Artifact 仍必须经原有精确读取与选择契约，不能替换为 live path。
Artifact discovery 优先使用已知精确筛选并完整遍历该查询的分页；只有明确证据缺口仍未解决时才扩大为完整目录枚举。
consumer 必须先完整精确读取，再明确选择 typed output 的语义来源。需要独立选择回执的消费者使用 `artifact_select`；通用发布直接在本次请求中选择已完整读取的来源。完整但未选择的读取只进入
`observed_artifact_locators`，成功选择的来源进入 `source_artifact_locators`，且 source 必须是 observed 的子集；
独立选择的 `purpose` 说明特定消费者输出如何使用该来源。`artifact_snapshot` 成功即已保存捕获字节，
`artifact_read` 交付精确内容供核对；`artifact_select` 记录语义来源回执，不承担字节保全或文件版本比较。
仅仅读取或保留文件不是选择理由，真正支持输出的来源仍须按上述消费者合同明确选择。
零选择与缺省可选字段均合法。固定阶段依赖的包发布器通过 `predecessor_artifact_locators`
接收精确 Engine Artifact 前驱；初始阶段使用空数组。此参数只验证阶段依赖，不重复提交输出的
完整语义来源。原始文件资源等附加证据仍沿真实完整读取/选择，由 Plugin ToolHost 的同 Turn
事实与发布器选择的前驱合并为 envelope 的 `source_artifact_locators`。包工具的输入 schema
必须与实际可执行的前驱类型一致，不把宽泛资源 locator 声明为固定 Engine 前驱。
即时 `artifact_publish` 显式提交本次发布专属的
`source_read_refs`；该字段是本次输出的显式语义选择，省去单独的选择 Tool 往返。Host 只从同一 Session、同一物理 Turn 中更早、完整覆盖字节范围的持久化读取恢复完整 canonical
`source_artifact_locators`，因此一个 Turn 的多次发布不会互相污染。模型 transport 不重复提交 locator 结构。
`artifact_search` 的 opaque pagination cursor 由当前 runtime 使用进程随机 HMAC-SHA-256 authority 签发；cursor
携带的 frozen revision、membership、provider state、total 与 position 在验证前均不可信。runtime restart 会使旧 cursor
明确失效，caller 必须从第一页重新开始；不保留 unkeyed checksum decoder 或跨 runtime fallback。
`artifact_snapshot` 仅投影给声明 scheduler transport set 或该 direct Tool ref 的 scheduler，并继续通过 platform worker
transport 投影给所有 worker；`artifact_publish` 只投影给 worker。Multica mapping、prompt 和 Skill 不遮蔽或复制这些
平台工具及 Artifact body；scheduler manifest 的 typed refs 是 scheduler capability 的唯一来源。
`artifact_snapshot` 返回内容寻址的 `resource_set`，并为 snapshot 与每个 resource
返回 Host-minted `artifact_locator_ref`。其模型输入由冻结 runtime contract 投影：scheduler 与没有精确 Build `merge_back` 私有 stage surface 的普通
worker 只获得当前主项目 `files`；只有该 managed Build surface 获得必填 `source_commit`，且 Host 再次校验它等于最近完成 merge 的
`primary_head`。schema 收窄不替代执行权限校验。
后续 Session 的 `artifact_search` 从同一个已验证 snapshot record 确定性投影一个 parent snapshot entry 和逐资源
分页的 `task_artifact_resource` entries。consumer 把 search/snapshot 返回的 `artifact_locator_ref` 交给 `artifact_read`，再把完整读取返回的
`artifact_read_ref` 用于通用发布的 `source_read_refs` 或需要独立回执的 `artifact_select`；Host 从同 Turn 持久化 Tool facts 恢复 canonical locator，不按 path、label 或当前 catalog 猜测，
模型也不手工重构 path、bytes 或 SHA-256。publisher 仍只接收
紧凑 `resource_set`；完整 refs 由 `TaskArtifactHost.resources` 在可信 Host 边界内验证并按 UTF-8 字节路径顺序展开，不把整组 refs 作为发布
输入重复传输。面向模型的
`artifact_publish` 应用二进制接口（Application Binary Interface，ABI）只接受对象键唯一的严格 JSON 文本
`payload_json`，并要求无文件时显式传 `resource_set: null`，避免 provider schema 暴露递归动态 record 或
随资源数量增长的结构化输出；
Host 只解析一次并把结构化 `payload` 交给与 Plugin ToolHost `engineArtifacts.publish` 相同的
`publishExpertArtifact` authority，两条入口只有 transport 不同。跨 Task 导入在 `import_lineage.source_provenance`
保留源 Artifact 的原始 observed/source provenance；导入 envelope 自身的 observed/source 仍是目标 Task 本地事实。

普通 locator/read 引用的未解析错误必须明确当前 physical Turn 的事实范围；
同 Session 历史中存在引用不代表本次输入可使用。后续用户或编排 wake 输入需本 Turn 的引用。

Mission 完成时，`complete_mission` 逐项提交当前全部子 Task 的 `evidence_read_refs`。
Host 仅解析同一 Mission Session 中早于本次完成调用的指定读取记录，允许使用较早 Turn 的记录。
每个分块都要匹配所属 Task 当前已结清的 `TaskObservationAnchor`，所提交的分块须覆盖对应产物的全部字节。
`mission/completion.ts` 定义的验收回执为每个子 Task 保存 `evidence_locators` 和 `task_observation`。
观察锚点变化后，先前的读取不能用于新的验收。

专家团演进由 `src/rsi/evolution-engine.ts` 的 `RsiEvolutionEngine` 处理提案与独立评审。
演进范围和发布契约见 [递归自我改进（Recursive Self-Improvement，RSI）与 Gateway Genome](rsi-genome.md)。

workflow dependency 只表达 evidence
topology。生成包 README 记录 source 与
mapping digest；导入的 Agent instruction、完整 Skill directory 和 MCP 声明是不可变快照，不是后台同步源。

Expert Squad catalog refresh token 是 Overlay 唯一的目录失效信号。Overlay 自己执行的 install / import /
update / uninstall 在写成功后直接推进它；Task 内执行的 Multica 等 package 写入不经过这些 UI service，因此由
全局 task-list SSE（Server-Sent Events，服务器推送事件）的 `task.settled` /
`task.stop.settled` 结算通知推进同一个 token。这样 Task 快速完成、未被选中或当前页面没有经历 busy→idle
采样时，安装结果仍会立即进入所有 catalog consumer，不存在第二份 installed shadow state。

## ACP —— Agent Client Protocol

**代码**：`src/acp/`

- 外部编辑器（Zed 等）通过 ACP 协议调用 OpenCorvus
- 编辑器扮演 client，OpenCorvus 扮演 agent
- 与 `ChannelIngress` / `ControlMessage` 并列为入站入口之一（见 [03-control.md](03-control.md)）

当前使用官方 `@agentclientprotocol/sdk` 1.4。会话列表和恢复采用稳定的
`listSessions` / `resumeSession`；分叉仍采用 SDK 的 `unstable_forkSession`。
用户图像、嵌入文本/二进制资源及实时/历史工具图像的来源 URI 指向其真实规范原件。
相对原件引用通过同一个 SDK 传输的 `resourceUrl` 解析，保留实际服务前缀且不携带用户密码；
已有 data URL 保留自包含来源，真实 HTTP/file 链接保持原 URI 与显示名。
显示文件名不代表磁盘路径，不用进程工作目录为上传快照虚构 file URI。
回放仍内嵌完整原件，文件名由持久 FilePart、回执和下载响应保持；原生客户端对内容地址的标签显示各自决定。
`listSessions` 使用全局会话读取的持久分页，按更新时间和会话标识降序列出根会话，包含已归档记录。
提供工作目录时精确筛选同一目录；省略时读取当前服务内的全局历史。客户端使用返回的 `nextCursor` 继续读取。
ACP 的主助手可运行集合来自完整的单一 Primary 注册表，普通会话的可选目录投影可见角色、当前身份及真实用户历史中已使用的主助手。
切换模式或保存新轮次不使此前已提供的历史角色消失；加载、恢复和派生复用其同一历史快照，不建立另一份身份/授权缓存。
目录隐藏不等于不可恢复；已有合法隐藏主助手历史按精确角色加载，不改写为项目默认。
已知 Session 的目录读取绑定其真实身份。网页 Chat/Work 元数据及角色合同绑定的固定 Session kind
只声明其对应模式，空历史亦如此；模式切换只能选择本会话公开声明的条目，参数错误包含会话、请求模式及可选标识。
普通派生先读取实际目标的身份和历史；它保留历史角色，按目标是否拥有固定身份决定可选目录，
不假定复制源网页的元数据。公共 Task、Mission 和 Control 入口权限继续由其当前领域/执行身份合同校验。
身份读取失败使用实际 HTTP 命名错误生成带 `sessionID` 与 `error` 的 ACP 请求错误，不默认替换角色或继续提示。
代理客户端协议（Agent Client Protocol，ACP）只在操作者明确选择后保存模型覆盖值。新建、恢复、切换角色和发送消息时，按当前角色与会话配置解析模型和变体。权限展示按挂接根会话的对话树读取，回复使用原始权限请求标识。

模型及 variant 由会话返回的 `configOptions` 中唯一 `model` select 选项声明，
通过 `setSessionConfigOption` 更新并返回完整当前选项；值须属于实际投影的模型目录。
`setSessionConfigOption` 在确认前通过唯一会话配置权威（`PATCH /session/{sessionID}/config`）原子提交显式模型与可空 variant，并清理同会话下被遮蔽的 per-agent 模型/变体覆盖。
加载、恢复和派生均以目标会话身份读取唯一模型解析器（派生自动继承源会话的持久 `configOverlay`），不保留平行模型影子状态。
新会话沿用项目配置；连接内对基线模型的显式空 variant 选择同步清理会话覆盖。MCP（Model Context Protocol，模型上下文协议）
入站配置支持 stdio、`type: "http"` 对应的 Streamable HTTP 和 `type: "sse"` 对应的事件流端点。
SDK 新增的 MCP-over-ACP 类型返回
`RequestError.invalidParams`。

普通提示和注册命令共用 `acp/prompt-response.ts`，以本次请求的 input Message ID
校验公共接口返回的规范 assistant reply，而非读取最新 Session 状态。
正常回复、输出上限、内容拒绝和取消分别投影为 `end_turn`、`max_tokens`、
`refusal`、`cancelled`；其他模型错误和请求错误返回带原诊断及准确身份的
JSON-RPC（JavaScript Object Notation 远程过程调用）`RequestError`。
usage 使用规范 `tokens.total`，不重算总量。未知命令返回 invalidParams；
内置 compact 必须以 summarize 的实际 boolean 结果确认完成。
项目命令目录投影远端提示声明的参数，参数化提示在执行时向同一实际连接发送用户输入。缺失必填值和远端参数拒绝
通过公开 `CommandArgumentsError` 结算，ACP 将该错误投影为 `invalidParams`。无参数的远端命令可在目录中返回实际模板。
会话新建、加载、派生和恢复的命令通知使用同一份目录声明。ACP 以 `input.hint` 表达远端具名输入或静态模板的自由文本输入，
让编辑器在用户填写参数时保留命令。该投影只读取命令元数据。
ACP 的注册命令从原始文本块取得参数。命令名后的分隔空白由编辑器协议层切除，参数正文内部的空白和引号保留给公共执行器。
资源和图片沿普通提示的转换进入同一会话输入。公共 `session.command` 的可选
`parts` 复用普通提示的文本和文件形状，由会话项目负责附件物化与持久化。
本地命令的原始配置模板声明占位符与文件引用。参数以字面值单次展开，只有模板声明的路径进入文件物化。
内置 init 的工作树路径同样是字面值。位置参数从 `$1` 开始，最大位置接收余下参数。`$0.00` 保留原文。
`$ARGUMENTS` 插入完整参数原文，紧随英文字母、数字或下划线的更长名称如 `$ARGUMENTS_TOTAL` 保留原文。
文件路径中的参数缺失或展开为全空白时，`CommandArgumentsError` 以 `missing_required` 列出所需标记。普通正文仍可留空。
本地模板和注册提示共用参数分词。完整参数两端的配对引号用于分组，保留组内空白和空参数。普通词里的撇号与数值后的英寸符号按原文交付。
`run --command` 按参数逐项编码，分别传入的参数不能跨边界组成图片占位符。双引号分组内的两个连续双引号表示一个字面双引号，反斜杠保留原值。普通 `run` 只连接正文，位置参数和标准输入均有内容时以换行分隔。
MCP 返回正文直接作为提示内容，客户端附加文件使用同一显式 `parts` 路径。注册命令的内联 shell 标记作为提示文字保存。
用户直接执行 shell 使用既有显式入口，模型执行 shell 使用受当前权限约束的真实工具。
流式消息和工具通知沿现有订阅传输，不为错误结果伪造消息。
ACP 的实时助手文字与思考分段以实际持久 `Message.id` 发送 `messageId`。
加载和派生的每个可见内容块使用所属会话记录的真实消息身份，包含文字、思考及附件。
同一消息的分段共享该身份，相邻用户消息由各自身份区分。
ACP 文件输入从文件 URI 的最后一个路径段解码显示名，Zed 的查询路径先转换为文件 URI。
读取 URI 继续携带其查询参数，客户端明确提供的资源链接名称按原文保存。
本地资源链接同时保留客户端声明的 MIME，交由现有文件输入路径物化；省略该字段时使用原文本上下文读取。
嵌入资源按明确字符串内容接收，包括空文本和零字节二进制；缺省或 null 媒体类型使用通用二进制 `application/octet-stream`，明确类型保持原值。
二进制复用资源专用解码器及公共原始上传，规范引用交给同一公共提示或命令验证并保存。
加载和派生在真实会话目录所属项目中验证并直接读取规范原件字节，按媒体投影内容并保留空文本和原消息身份。
文本分类复用共享 MIME 分类器，仅按媒体声明，不以文件后缀覆盖明确二进制。加载和派生的历史回放使用通用文本解码器，按 Unicode 字节序标记、完整 MIME 的 charset、UTF-8 默认的顺序严格解码；可解码原件提供准确 text。恢复仅恢复模式和权限，之后加载仍遵循同一文本合同。未知编码或损坏文本以 ACP 原生 blob 资源携带完整原字节及原 mimeType，不猜编码或生成替换正文。原件存储、文件身份和公共提示入口保持原合同。
图像模态先于文本可读性判定，使用共同媒体基础类型分类，不受大小写和参数影响。用户及工具图像的实时通知和持久回放携带原件字节与完整 MIME；参数不会使规范 Base64 图像数据 URL 失效。明确本地 SVG 图像链接按客户端声明走原字节物化，模型输入再由唯一图像准备管线生成实际支持的媒体；原件和协议图像不因此被改写。
通用二进制的模型能力边界及其他内联媒体的严格非空数据网址合同保持原约束。

文件：`agent.ts` · `prompt-response.ts` · `session.ts` · `types.ts`（README 存于目录内）。

## Public Market runtime

公共网站的 Expert Squad Market 已不再由构建期 TypeScript 清单或本地文件系统 simulation 提供运行时数据。生产 Market、详情、Registry API 与健康检查以单一 active SQLite publication 为事实源，ZIP 使用 release 外的不可变内容寻址 blob；签名目录仍只承担桌面批量安装的信任合同。完整服务、签名、部署、回滚和灾备边界见 [public-website.md](public-website.md)。

## 常见误区

1. **"Codex Provider plugin 会把 Codex 变成 Task runtime 吗？"** — 不会。Provider plugin 只负责
   ChatGPT 订阅认证与当前进程内的流式模型调用。
2. **"MCP 能不能替代 plugin？"** — 理论上可以，实际上 plugin 更紧耦合（in-process 调用，类型共享），MCP 是远程协议（有序列化开销 + 权限/鉴权流）。
3. **"Task 怎么选择运行身份？"** — active expert-squad 的
   `capability_projection.agents.<projection_id>` 是动态 Agent 身份；`base_role` 只选择 runtime template seed。

## 相关文档

- [task-control-plane.md](task-control-plane.md) — Orchestrator 如何通过 tools 调度动态 Agent
- [03-control.md](03-control.md) — ACP 作为入站入口与 channel/control 的关系
- [06-provider.md](06-provider.md) — LLM Provider（另一条独立扩展轴）


### Task 根角色的通用工具实现

根角色已授予的普通文件、命令和浏览器 Tools 使用与其他参与者相同的 Registry 实现、权限执行、Tool Part 持久化及取消路径。`schedulerRuntimeToolIDs` 只返回根专属 built-in 与 default-host 包装器；package/MCP leaves 保持其原有精确 Catalog owner 与调用路径。Task 初次启动和权限恢复共同使用这套分类，旧修复专用 shell/读取包装器已删除。可投影上界不会自动授权，包仍以唯一 capability_refs 声明权限。

Task 根负责者生产的验收缺口在现有 Mission acceptance ledger 中使用 `responsibility.kind=task_owner`，其身份由 ledger 的 Task 与精确 reviewed terminal occurrence 绑定，不虚构 worker lineage。根负责者修复后，由真实声明的审查者消费该义务并写入现有 checkpoint；已选 workflow/package binding、epoch、证据角色和责任不可变校验继续适用。根级缺口保守使当前 workflow 的保证失效；更细的专业成员问题继续引用其真实 node 或 direct dispatch。

## 可逆扩展容器（`ExtensionHost`）、可组合 `RuntimeProfile` 与统一钩子生命周期

`src/runtime/extension-host.ts` 提供业务无关的单一可逆扩展容器 `ExtensionHost`（经 `check:module-topology` 机械禁止导入任何编排/引擎/任务/专家团模块并列入 `cleanImportEntrypoints`）：

- **Cordis 风格可组合 `RuntimeProfile` 与能力位（`requiredFeatures`）装配**：内置冻结 `"cli-minimal"` 与 `"studio-full"` 两套基础画像，同时暴露 `composeRuntimeProfile`、`registerRuntimeProfile`、`unregisterRuntimeProfile`、`listRuntimeProfiles` 与 `ExtensionHost.create({ profile, featureOverrides })`，支持按 19 个正交布尔能力位派生并注册自定义运行画像（内置画像锁定不可覆写）。`ExtensionDescriptor` 同时支持 `profiles` 名单过滤与 `requiredFeatures` 能力位过滤，`src/project/initialization.ts` 按 `profile.features[featureKey]` 装配 `studio:*` 子系统，注册时声明 `requiredFeatures: [featureKey]`。
- **可逆注册与 LIFO（Last-In, First-Out，后进先出）回收**：所有内置 Auth Plugin、项目 JS Plugin、`Plugin.services()`、`builtin:tool-registry`、`builtin:shell-runtime`、`builtin:vision-toolkit`（提供与 `read.imageRegion` 正交的栅格图像像素尺寸/非背景包围盒/主色板及 WCAG（Web Content Accessibility Guidelines，网页内容无障碍指南）对比度提取、双标尺坐标网格叠加与 SSIM（Structural Similarity Index Measure，结构相似性指数）+ 像素差异聚类热力图工具 `vision_inspect`，随 `coreTools` 能力位挂载）、`builtin:harness-protocol`、`builtin:mcp-connector`、`builtin:skill-source`（均注册真实服务句柄而非空占位桩，内置技能源包含 `browser-use`、`computer-use`、`design-taste-frontend`、`web-artifacts-builder`、`work-artifacts`、`research-report`、`grill-me`、`archify`、`open-design`、`nuwa` 与 `vision-toolkit`）、`builtin:event-log`、`builtin:declarative-hooks`、`builtin:plugin-bus-bridge` 以及由能力位驱动的 `studio:*` 子系统（`studio:file-watcher`、`studio:vcs`、`studio:project-gc`、`studio:worktree-gc`、`studio:schedulers`、`studio:continuous-goals`、`studio:memory-organizer`、`studio:terminal-profile`、`studio:channel-supervisor`）统一通过 `ExtensionDescriptor.register(ctx)`（含 `ctx.registerService`）挂入当前 `Instance` 的 `ExtensionHost`。任一扩展注册中途抛错时自动按 LIFO 逆序回滚其已登记的全部副作用；调用 `unregister`、`reload` 或 `Instance.dispose()` 时，按注册逆序自动释放所有 hook、service、tool provider、Bus 监听与声明式钩子调度器绑定，杜绝跨实例泄漏。
- **统一生命周期总线与活跃档案/服务消费**：`Plugin.trigger`、`Plugin.dispatchLifecycleHook` 与 `src/hooks/runtime.ts`（`registerExtensionHostHookDispatcher` / `dispatchLifecycleHook`）将全部运行期生命周期事件（`session.created`、`session.idle`、`session.compacted`、`tool.execute.before/after`、`permission.asked/replied`、`subagent.start/stop`）收敛至当前实例 `ExtensionHost.triggerHook`，不再存在绕过 `ExtensionHost` 直调声明式钩子的旁路；`Plugin.activeRuntimeProfile()` 直接返回当前 `ProjectInstance` 已挂载 `ExtensionHost.profile`（供 `SessionLoop`、`ToolSurfaceResolver` 与 `global-tools` 消费），`Plugin.openHarnessPort(sessionID)` 经由 `ExtensionHost.getService("builtin:harness-protocol")` 解析会话协议端口并在禁用 `agentLoop` 的档案中显式拒绝。

- **声明式钩子的配置来源**。启用 `OPENCORVUS_DISABLE_PROJECT_CONFIG` 时，工具执行前的匹配和生命周期事件都只发现全局钩子。即使项目已受信任，也会跳过项目内联配置和 `.opencorvus/hooks.json`。全局钩子仍在本次操作的项目目录执行。显式管理读取仍可查看项目保存的定义。
- **钩子更新**。每次发现时读取并校验当前 `hooks.json`。保存时即使保留修改时间且字节数相同，下一次匹配和执行也使用新定义。
- **钩子预览**。`UserPromptSubmit` 从 `chat.message` 的实际文本部件按顺序取值，部件间保留换行。提示词、工具输出、失败原因和停止正文的预览最多保留 4000 个 UTF-16 码元，边界落在代理对中间时退到完整字符。预览限额只作用于钩子输入。
- **输入撤回**。`chat.message` 同步回调通过 `abortSignal` 观察本次输入的撤回。`UserPromptSubmit` 的同步命令和网络请求随输入取消，调用者收到原始撤回原因。已接纳的异步钩子由自己的执行预留管理。
- **钩子响应**。网络响应取前 16384 字节并停止读取。本地命令的标准输出和标准错误分别保留前 16384 个 UTF-16 码元，达到上限后继续排空管道至退出。两种传输的截断前缀都只包含完整字符。
- **内联钩子**。同一配置读取范围内，全局配置提供全局声明和可信目录，当前项目的运行配置保留本项目原始声明层。工具匹配与生命周期执行复用已核验的项目代次。配置来源变化后重新解析，项目管理读取继续独立处理明确指定的项目。
- **跨目录事件**。已注册宿主按目标目录接收事件。调用方位于其他项目或没有项目上下文时，进入目标的活跃实例再执行插件和声明式钩子。钩子配置、信任校验和默认命令目录使用宿主的项目目录。事件不会重新启动已退出的项目。
- **终端回收**。单独卸载或重载 `builtin:shell-runtime` 时，按注册时的项目目录查找活跃的后台进程和持久终端。完整项目退出由项目状态统一回收，扩展清理只读取仍在使用的注册表。

## 默认工具面收敛与 `EditTool` / `ApplyPatchTool` 契约

- **对话常驻能力**由 `agent/role-contract.ts` 声明，`capability/routine-tools.ts` 与当前角色授权、档案和当轮开关求交。编辑工具选择、持续目标、脚本绑定、跨轮继承与预算遵循 [能力运行契约](capability-search-runtime.md)。
- **规划工具收敛**：重复的 `planner` 工具已下线，规划任务统一使用 `todo`；`TaskPlanTable`、只读 `TaskPlan.list/toMarkdown` 与 `TaskPlan.Event.Updated` 保留以兼容历史数据库记录与只读 OpenAPI/SDK 投影。
- **`EditTool` 有界统一 diff 回显**：`src/tool/edit.ts` 保持精确字面匹配编辑契约，并在返回给模型的 `output` 中附加有界统一 diff 片段（上限 40 行 / 4,000 字符），避免模型盲猜编辑结果。
- **编辑后自动激活驻留 LSP（Language Server Protocol，语言服务器协议）、`code_intel` 1-Based 归一化与跨文件错误诊断（`src/lsp/client.ts`、`src/lsp/manager.ts`、`src/tool/code-intel.ts`）**：`edit`、`write` 与 `apply_patch` 调用 `LspManager.postEditDiagnostics` 时，只要未显式关闭 `config.lsp` 且当前环境存在对应语言服务器可执行文件，即自动按需拉起或复用实例级驻留 `LspClient`（无需前置手动调用 `code_intel`），并在返回当前编辑文件 `<lsp-diagnostics>` 的同时，从语言服务器已推送的 `diagnosticsByUri` 缓存提取工作区内其他关联文件的 Error（`severity === 1`）诊断（有界封装为 `<cross_file_diagnostics>`）；`code_intel` 工具在接收 1-based 行列号入参的同时，统一将返回的 LSP 0-based 区间与 `file://` URI 归一化为工作区相对路径与 1-based 行列坐标，并通过 `Truncate.output` 将超长结果落盘至会话自有 `tool-output` 恢复目录。
- **会话本地子代理 `delegate_agent(isolation: "worktree")` 物理隔离与实时进度流（`src/tool/delegate-agent.ts`、`src/runtime/subagent-runtime.ts`）**：`delegate_agent` 在 `action: "spawn"` 时支持 `isolation: "shared" | "worktree"`（与 `read_only: true` 互斥）。启用 `"worktree"` 时在托管临时目录创建基于 `HEAD` 分离的 Git Worktree（工作树），通过 `SubagentRuntime` 的 `withExecutionContext` 将子会话绑定至隔离工作树运行，同时订阅子会话 `SessionEventLog` 向父工具 `metadata` 推送实时工具调用进度；结算时若工作树无改动或被 `cancel` 则先释放子 `Instance` 句柄再自动 `git worktree remove --force` 零残留回收，若产生改动则在结构化结果 `worktree` 字段中返回 `worktree_path`、`changed_files` 与有界 `diff_preview`。
- **Rollout（轨迹回放）量化 Harness 基准评分卡（`src/session/event-log.ts`、`src/cli/cmd/session.ts`）**：`SessionEventLog.evaluateHarnessScorecard` 与 CLI `opencorvus session rollout <sessionID> --benchmark [--json]` 直接从持久化事件流确定性计算首轮提示词开销、整体及续轮 KV Cache（Key-Value Cache，键值缓存）命中率、工具错误率、PTC（Programmatic Tool Calling，程序化工具调用）调用次数与水位线观察微压缩节省字符数，并给出 `sota_healthy` / `needs_attention` / `insufficient_data` 诊断结论。
  - 续轮命中率只统计首个完成步骤之后的提示词。续轮提示词总量为零时，`followUpCacheHitRatePct` 返回 `null`，文本显示 `follow_up=n/a`，不参与低命中率告警。有提示词用量且读取缓存为零时，命中率为 0%。

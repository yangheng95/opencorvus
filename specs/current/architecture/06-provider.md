# 06 — LLM Provider 适配层

> 对应代码：`src/provider/` · `src/session/llm.ts` · `src/config/config.ts`
>
> `provider/provider.ts` 是命名空间入口。`provider-state.ts` 合并配置、发现结果和模型目录。
> `provider-catalog.ts` 负责模型查询与选择，`provider-language.ts` 解析服务地址并构造客户端。
> `transform.ts` 负责转换请求与响应。
>
> `discovery.ts` 发现可用的本地凭据、命令行环境与供应商配置。
> `vendor.ts` 提供加载器，
> `vendor-headers.ts` 注入请求头，`vendor-messages.ts` 处理消息适配。

MCP OAuth uses the extension credential owner, not Provider account OAuth. Its persisted tokens and client information retain their authorization-server issuer; pre-registered clients declare `mcp.oauth.issuer`. Legacy unbound MCP credentials require explicit re-authorization. See [04-extensions.md](04-extensions.md) for the single revision/snapshot-bound lifecycle.

## 核心挑战

Canonical model declarations are one recursively immutable parsed `ModelsDev.Data`
generation; catalog refresh and model replacement atomically publish the canonical
file and reset that generation. Readers retain their original generation across a
later publication. Runtime Provider projections have separate mutable data
ownership. `fromModelsDevProvider` eagerly creates a fresh environment list, model
headers, nested declarative options and interleaved-capability object for every
projection. Project plugins may customize that projection; the canonical ModelsDev
declaration, another Project and the global projection retain their own values.
The internal builder projects Provider metadata immediately and materializes that
Provider's owned `models` field on its first read from the retained immutable
generation. Assigning the field replaces its current value; JSON and structured
cloning still expose complete models. Frozen Provider records remain readable and
sealed writable records accept an authored model collection. No getter performs
I/O or consults a later catalog generation. Environment credential selection reads
projected model URLs only when DashScope classification can change the selected
key; the existing declared-key priority and ambiguous multi-key behavior remain.
The existing per-Project configuration/cache lifecycle remains authoritative;
projection isolation does not introduce another catalog or shared mutable template.

The Project builder derives plugin hooks from the same complete Config snapshot
as its Provider options and model references. Explicit candidate additions,
replacements and empty selections therefore use their own declared plugin input.
The shared Plugin loader may retain existing hook identity for the exact loaded
selection; it does not silently substitute the saved Project selection. Global
builders keep their existing project-independent built-in hooks. Candidate
projection does not activate plugin services or publish runtime plugin state.

`validationCatalog` constructs an operation-owned candidate through the same
builder, global options and catalog projection as runtime reads. It retains one
catalog for all reference lookups and leaves the runtime cache unchanged;
rejected candidates therefore cannot retain a stale failure for the next attempt.
`getModelFromCatalog` is the shared model-resolution implementation for this
snapshot and the existing asynchronous model readers. Config validation treats
the structured `plugin.catalog` stage as a candidate error; ordinary Provider
catalogs continue to report that issue beside readable healthy models.

不同 LLM 提供商在 4 个维度上各不相同：

| 维度         | 差异                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------- |
| **API 协议** | OpenAI Chat/Responses · Anthropic Messages · Google GenerateContent · Bedrock InvokeModel     |
| **认证方式** | API Key (env) · OAuth · AWS IAM Role · GCP Service Account · 嵌入式密钥                       |
| **参数格式** | reasoning → `thinking` / `reasoningEffort` / `thinkingConfig` / `reasoningConfig`（四种写法） |
| **模型能力** | tool_call · vision · audio · reasoning · streaming · caching — 每个模型组合不同               |

## 主流方案对比

| 方案                           | 示例                   | 优缺点                                                               |
| ------------------------------ | ---------------------- | -------------------------------------------------------------------- |
| **A. 统一 SDK 适配**（本项目） | Vercel AI SDK          | ✓ 类型安全 · 灵活 · 官方维护 · 可定制 · ✗ provider-specific 逻辑分散 |
| **B. 代理网关**                | LiteLLM / OpenRouter   | ✓ 零代码 · 100+ provider · ✗ 额外跳转 · 参数丢失 · 第三方依赖        |
| **C. 抽象基类**                | LangChain / LlamaIndex | ✓ 清晰分层 · OOP · ✗ 抽象泄漏 · TypeScript 生态弱                    |

**本项目采用方案 A 深度定制**，围绕 OpenCorvus runtime 维护 provider 装载、认证与消息适配。`provider/bundled.ts` 注册 23 个内置 Provider 映射项，包含包的子路径入口。

## 六层适配架构

调用顺序 **Agent → Provider API**：

```
┌─ Layer 1 · Model Registry ──────────────────────────────────┐
│  canonical models.json + config.provider 覆盖              │
│  → 统一 Provider.Model 对象                                │
└─────────────────────────────────────────────────────────────┘
                           ↓
┌─ Layer 2 · SDK Router ─────────────────────────────────────┐
│  BUNDLED_PROVIDERS (23 entries) + 动态 npm install         │
│  + canonical SHA-256 索引与 exact-source equality 缓存      │
└─────────────────────────────────────────────────────────────┘
                           ↓
┌─ Layer 3 · Auth ───────────────────────────────────────────┐
│  env API Key · OAuth Plugin · AWS IAM · GCP SA             │
│  · DashScope 动态密钥 · 配置覆盖                            │
└─────────────────────────────────────────────────────────────┘
                           ↓
┌─ Layer 4 · Custom Loader ──────────────────────────────────┐
│  OpenAI / Azure responses API · Bedrock 区域路由 ·         │
│  Vertex GCP Auth · Anthropic beta header · OpenCorvus 内置 │
│  free-tier 过滤 · DashScope 动态密钥                        │
└─────────────────────────────────────────────────────────────┘
                           ↓
┌─ Layer 5 · Parameter Transform ────────────────────────────┐
│  reasoning: thinking/reasoningEffort/thinkingConfig        │
│  caching: cacheControl/promptCacheKey/cachePoint           │
│  message 修复: Mistral tool ID · Anthropic 空内容过滤       │
│              · 缓存标记注入 · 不支持模态降级                │
└─────────────────────────────────────────────────────────────┘
                           ↓
┌─ Layer 6 · Error + Streaming ──────────────────────────────┐
│  Overflow 检测 (19 regex) · HTTP 错误提取                   │
│  流不活跃超时 (300s) · 可重试判定                           │
└─────────────────────────────────────────────────────────────┘
```

## Provider.Model — 统一模型抽象

模型与供应商的显式协议、认证约束、目录声明和端点能力由 `protocol-resolver.ts` 解析为唯一 `LanguageProtocol`。认证冲突或不支持的组合直接报错。全局与项目路径共享解析，`ResolvedProtocolCapabilities` 决定工具、媒体、推理和用量投影。OpenAI Chat、OpenAI Responses 与 Open Responses 分开判断，传输失败不会切换协议。

原生桌面工具限官方 OpenAI Responses、对应适配器及具备工具调用、图像输入和[原生电脑操作能力](https://developers.openai.com/api/docs/guides/tools-computer-use/)的已核实模型。SDK 的 `openai.tools.computer()` 仅提供声明和校验。应用能力 `computer_act` 与声明 `openai.computer` 分离，服务端执行的其他工具保持其事件语义。执行与授权见[桌面扩展](04-extensions.md)。

不可变请求保存协议绑定、`call_id`、`openai.itemId`、目标与原始输入。实际批准检查来自精确权限账本，完成回执保存确认项和原件引用。无状态 `store: false` 回放保持调用项标识，按需从 `AttachmentStore` 验证图片，投影 `computer_call_output` 的 `computer_screenshot` 与 `detail: original`。每张图估算 1,600 媒体词元。超预算历史、协议切换和错误在原轮次保留请求与真实回执，不能把失败编码成截图。

### OpenAI continuation item identity

OpenAI Responses 的普通重放项只对既有六种类型（message、reasoning、function_call、
local_shell_call、custom_tool_call、web_search_call）归一化可选上游 ID；Azure 的
store=true 保留行为不变。compaction 的原始 ID 与 encrypted_content、item_reference
的必需 ID，以及其他协议项的身份字段必须原样传递，不能被“删除所有 input.id”的
通用处理破坏。发送前按输入项类型检查标识。仅在实际移除标识时重新序列化，
其他请求原样传递 SDK 已编码的正文，避免每步重新生成历史中的图片编码。
模型配置和流式 SDK 仍通过同一个 Provider fetch 边界。

原生压缩的专用输出尚未进入产品 Session checkpoint 契约。实验 checker 可以通过
LLM.stream 请求 compaction_trigger，将真实返回的 native context 写入隔离产物并重读后
续行；该产物是对照实验记录，不是另一份产品 MEMORY.MD。正式产品集成仍需定义消息
持久化、可见性、复制、模型绑定与恢复边界，不能以 SDK 已支持或单次实验通过代替。

### 全 Provider KV Cache 易变系统投影与同前缀热缓存压缩

- **跨 Provider 尾部投影（`src/provider/transform.ts`）**：对于仍须以派生 system 块投影的终态单步（`max-steps`）及 Task Orchestrator 实时任务视图（`runtime:orchestrator-*`），支持尾部 `role: "system"` 的 Provider（OpenAI、Azure、直连 `api.anthropic.com`）由 `relocateVolatileSystemToTail` 将 `system[1..]` 移至对话尾部；其余 Provider 保持系统段在对话之前，保持用户正文和工具结果的角色、类型及内容。此处优先保障来源，即使系统段变化会缩短可复用前缀。
- **持久化只追加运行时上下文（`src/session/runtime-context.ts`、`src/session/index.ts`、`src/session/system.ts`、`src/session/loop.ts`、`src/session/processor.ts`）**：
  - 对话级运行时上下文变化（跨午夜/跨时区 `calendar`、会话中途技能目录变化 `skills_catalog`、轮次中插真实用户输入 `continued_user_input`；历史 `skills_delta` 仅保留反序列化兼容读取）不再作为只发给模型的隐藏易变 system 块折叠，而是按变化一次持久化为真实、可见、只追加的 `TextPart { kind: "context", source: "system", metadata: { runtime_context: { version: 1, kind, snapshot } } }`（复用与 `local_file_context` 一致的协议原语与前端折叠披露渲染，UI、模型输入、Rollout 与压缩读取同一事实来源）。
  - 回复接受时校验准备好的系统上下文文本、会话归属、父消息和分片身份。不同上下文生产者可以沿用各自的元数据协议。声明 `runtime_context` 的分片必须符合该协议，只有这类分片参与日历、技能和记忆的快照比较。
  - 静态 `system[0]` 的 `environment:calendar` 使用首次接受回复时按当时本地时区渲染的 `session.time.created`。接受事务将这份完整文本写入一次 `calendar_baseline` 会话控制事件。后续进程、压缩窗口、分支与重放沿用相同文本。尚无该事件的会话在首次新接受时确定基线。日历、技能和记忆以活跃窗口内用户消息的非空系统上下文正文为准。日期和技能也可由助手已完成工具结果携带，原始工具元数据中的 `runtime_context`、`runtime_context_updates` 两个键由宿主保留。恢复顺序与 MessageStore 一致，先按消息创建时间、消息标识排序，消息内以分片或工具请求的创建时间、标识排序。日期或时区改变时，在新输入或工具结算中追加可见的 `<current_time_reminder>`。
  - 准备请求时，主循环为待接受的用户输入构造日历、技能目录和项目记忆分片。预算预览与接受回复共用同一组分片标识和正文。接受事务先写入末条输入的分片，再插入助手消息、消费待处理输入并写入首份基线。任一步失败时整批回滚，提交后再发布分片与消息事件。未排队输入和工具完成时的上下文随各自的原始事实提交。带 `pendingDelivery` 的输入在实际交付时决定是否需要补记日历。工具结算只比较已交付的日历，准备请求时以当前轮可见的消息序列为准。
  - 每次压缩后重新确定技能基线。分支按照源会话中保留的检查点划分窗口，每个窗口分别选取各角色与技能工具的首份有效基线和同目录的首份有效项目记忆基线。再次分支回到早期窗口时，仍使用该窗口的记录。首次接受助手回复时，`<available_skills>` 与有序的 `baseline_entries` 在输入消费事务中写入 `SessionEventLog`，控制种类为 `skill_surface_baseline`。准备请求时按会话、角色和技能工具读取这一窗口的首份基线，即使目录为空、进程重启或其他进程已接管，也沿用相同的系统段。重复提交同一基线沿用已有记录，冲突的首次提交回滚该次回复接受。后续增加、移除、禁用、重新启用技能或修改描述时，将当前目录与活跃历史最近可见的 `skills_catalog`（或基线）比对。发生变化时，在新用户轮次尾部或同轮工具完成时持久化一份完整的 `<available_skills_update>`，保留原有系统段。
  - 同一技能在当前仍获授权且成功结果仍完整可见时，后续输入可复用其中有效的说明和参考段落。缺失、压缩后不可见或发生变化的材料按需加载。当前输入显式点名时仍须按精确名称调用。该指导不把历史结果作为授权，不缓存工具输出或拦截真实调用，也不改写已冻结的系统段。
  - 启用记忆且工具可用时，后续可变用户输入随[项目记忆](project-memory.md)的实际变化追加一次 `project_memory` 分片。比较起点随首次接受回复的事务保存，变更提示与最近观测标识共用可见分片，跨轮不改写系统前缀。
  - 轮次中插（`deliveryLane: "next_step"`）真实用户消息保留用户原始正文 `TextPart` 逐字不变，并在同一事务原子附加 `continued_user_input` 上下文分片。
- **动态 Reveal 零 `system[0]` 漂移**：`SessionLoop` 对 Layer 3 `capabilitySurface`、`routineSystem` 与 `projectMemoryContext` 均只消费 Phase A 不可变 Revision-0 `permanentRefs` 与（仅在含 `capability_search` 时存在的）`deferredToolNames`，确保 `capability_search` 动态激活任何延迟工具均不改写 `system[0]`，同时精简档案不向模型暴露任何不可达工具的使用指导。
- **同前缀压缩**由 `src/session/compaction.ts` 和 `src/session/system.ts` 实现。主执行进入流式模型步并通过预算校验后，`SystemPrompt.recordActivePrefix` 将插件和该步调整后的 `providerID`、`modelID`、`system0` 和工具定义写入会话事件。定义只携带可序列化的请求字段。仅准备、延期、开始前取消的请求和共享记账会话的辅助角色保留原主执行快照。压缩只读取最新压缩点之后最后一份 `active_prefix_snapshot`。同一窗口内在写事务中去重连续相同的快照，`SystemPrompt.clearSession` 不改变持久记录。当压缩模型与续聊模型一致且原前缀、锚点、待摘要历史与尾部压缩指令都在输入预算内时，请求复用相同的 `system[0]` 和工具表，设置 `toolChoice: "none"`。跨模型或超预算请求使用精简转录本或有界并行分块摘要。文件变更台账覆盖 `edit`、`write` 与 `apply_patch`。

- 压缩从最近的完整边界向前估算可原样保留的连续尾部，遇到首个超预算单元即停止。用户锚点之后的首条消息留在摘要范围内，向前扫描到此即保留已选的近期原文。同一次压缩中，续聊和摘要使用同一模型目录条目时，已选历史的来源计价与摘要请求共用一次模型投影。同前缀请求单独投影用户锚点，候选的系统段、工具和消息整体计价后交给流式处理器。不同模型按各自的媒体与工具能力投影。

- `LLM.prepareSystem` 在计价前完成系统装配与 `experimental.chat.system.transform`。普通请求的每次尝试独立准备。标有 `systemPrecomposed` 的系统段已经完成变换。同前缀压缩复用已发送并保存的首段，转录压缩把本次准备的系统段用于分块、合并与最终摘要。压缩上下文钩子和每次物理请求的参数与请求头仍分别执行。
- 同一次压缩中，`experimental.session.compacting` 追加的证据按原序合并一次。重算最终提示预算时复用合并后的正文，空间足够时保留全文，超出时与其他摘录共用首尾截取和省略计数。

- 同目录共享的独立普通对话分叉按源事件序号关联前缀变更与已完成的主回复。只随实际复制的回复在对应检查点窗口内保存已发出的前缀，连续相同的记录只写一次。分支截断、再次复制与诊断均读取本会话的记录，源会话后续更新不会改动既有分支。继承的范围仍归原会话，不作为新会话的项目记忆索引。旁聊、委派与隔离目录不移交原系统段；未保留可核实前缀时，诊断沿用已记录用量估算。
- 只继承过的前缀不假设已命中缓存。在原有模型、权限与预算校验内，若独立转录正文可单次容纳且估算更小，使用转录路径。实际系统段加入后仍容得下时复用已准备的正文。分支首次自行发送即取得本地前缀归属。转录中元数据与同一工具的命令、可见输出、完整文本文件版本或逐文件差异拼接严格相同且引用更短时，使用字段位置引用。保留原始持久化结果、独立字段、裁剪与外置结果的证据边界。
- 结构化报告的完整正文与同一工具的 `metadata.state` 序列化结果逐字相等时，元数据和正文作为一组计价。只有当前转录完整保留该元数据时，正文才可使用更短的字段引用。精简了元数据的转录同时携带独立的正文摘录。`indent` 记录原序列化的缩进，`omit` 仅在还原正文需要去掉工具包装追加的 `truncated: false` 时列出该字段。原始工具返回与持久化内容保持不变。
- 当视觉检查报告超过元数据预算，且已按报告和原件记录核实各输入位置，先保留原件序号、可执行的 `read`、文件名和测量结果。可省去显示路径和输入中相同的执行路径，执行路径有变时单独保留。仍超过预算时适用有界原件清单和字段摘录。会话复制和导入后仍以当前记录绑定原件。
- 转录正文与双引号属性分别编码。正文直接保留双引号，双引号属性仍转义引号。工具中的完整文本比较仅在实际内容与写入正文或编辑前后输入逐字相同时才引用对应字段，格式化差异、局部编辑和大文件摘录保留原有证据。单次与分段请求按实际编码内容计价。
- 前缀快照仅记录曾经发出的定义。复用前先以当前会话权限、压缩角色权限和本次用户消息的工具开关核对全部声明。只有原表完整可见，才把同一份工具表和首段一起计价与发送。权限收窄时使用独立转录预算与摘要指令，继续遵守工具调用限制。

### Final route budget authority

每次真实流式请求只有一个 final resolved route/model record。它同时绑定 Provider ID、请求模型
ID、API 模型 ID、endpoint、catalog revision，以及该请求实际使用的 `context` / `input` /
`output` limits。Session 的预测预算不得继续读取 transform 之前的另一个 model projection。

- `context` 是 prompt 与 generated output 的组合窗口；
- `input` 是可选的独立 prompt 上限；
- `output` 是 Provider 声明的 generated-output 上限；
- `effective_output` 是当前 request transform 对 output 的进一步收窄。

context-derived prompt budget 为 `context - reserved_output`，其中默认输出预留受有界上限约束 `min(effective_output, 32000, floor(context * 0.25))`（若配置 `compaction.reserved` 则取二者较大值），防止 64k/128k 推理模型因高额输出上限被过量扣除可用上下文。同时存在独立 `input` 时使用 `min(input, context-derived)`，不能再从 `input` 重复扣除 output reservation。只有 `input` 时直接使用 `input`；只有 `context` 时使用 `context-derived`。仅当模型目录既未声明有效 `context` 也未声明有效 `input` 时，运行窗口回退至 `256000 tokens`；模型已知真实窗口（如 400k～1M）默认完整可用，仅在用户显式配置 `compaction.max_context_tokens` 时与之取交集作为硬上限（`hasExplicitCap: true`）。
Provider 的未知物理容量保持未知；配置窗口提供已知的运行预算，不冒充 Provider 上限。
估算器在同一单位中计算 system blocks、可见 messages、Tool schemas、附件/媒体
估算与 output reservation。禁止动态学习第二阈值或自动换模型。
当未显式配置 `compaction.max_context_tokens`（`hasExplicitCap: false`）时，本地字符估算用于主动压缩与诊断日志，不在调用 Provider 前于本地直接抛出不可恢复的 `ToolSchemaBudgetError`、`PromptBudgetOverflowError` 或预检 `ContextOverflowError`；是否真正超限由真实 Provider 分词器与反应式溢出链路作最终权威裁决。仅当操作员显式配置 `compaction.max_context_tokens` 时，本地预算检查才强制执行该显式成本上限。
媒体预算按消息中的实际交付位置计算。用户和助手的原生图片、文件、推理文件，
以及工具结果 `content` 列表中的原生图片和文件部件（含引用）按媒体类别计量。
除图片、PDF、音频和视频外的原生文件记入 `file`，沿用文档的逐件预算。
传输编码不作为正文计量。文件名、媒体类型、普通文本、工具参数和结构化结果
仍按其实际内容估算。即使字符串以 `data:image/` 开头，或同一对象既用作参数又作为
原生附件交付，也只在实际媒体位置扣除传输编码、计入媒体权重。普通序列化数据和消息
共用一次遍历的转义与文字计量规则。文档预算是本地估计，实际用量以服务商回执为准。

预测压缩日志的 `topPayloadParts` 按各内容部件的估算词元总数 `tokensEst` 降序列出，
同值保持原顺序。`mediaTokensEst` 是其中的媒体份额，`chars` 按相同的传输编码省略规则计算。
部件单独计量，消息外层结构和分隔符只计入整组请求。请求决策始终使用整组估算。

例如，在现有 `opencorvus.jsonc` 配置中允许最多 512k 的 prompt context：

```json
{
  "compaction": {
    "max_context_tokens": 512000
  }
}
```

默认自动触发线为运行预算的 90%。预测和回执都从达到阈值的首个完整词元开始触发，256k 窗口对应 230400 个词元。
参数钩子完成后，`LLM.prepare` 按本次实际输出上限和配置生成 `contextBudget`。最终预测、逐步用量判断和反应式失败诊断使用该对象。流式回执不再重读配置或用目录默认输出替换已发送的参数。
预测、实际 usage 触发、普通/摘要流式请求的最终容量校验共享 `ContextBudget`；较小的模型容量或
output reservation 可以进一步收窄窗口。`auto=false` 只关闭自动压缩，最终请求仍受配置窗口限制。
新字段必须是正整数，并由同一配置 schema 生成 API（Application Programming Interface，应用程序接口）
与 SDK（Software Development Kit，软件开发工具包）契约；没有另一个模型目录或 UI 状态来源。

Provider 原始流错误只在 `Message.fromError(raw, { providerID })` 规范化一次。Tool cleanup 只消费
canonical Message error 的严格投影；它不得重新解析 Provider object。predictive 与 reactive
compaction 都由 SessionLoop 通过同一个 `ContextBudget` 驱动；Provider 在声明上限以下拒绝时，
canonical reactive overflow 仍负责可见压缩和同 Session continuation，但不能反推真实未知上限。
Assistant、受影响 Tool 与 `session.error` 共用一个
`session_id + assistant_message_id + error_name` occurrence。Tool terminal 写入即使在提交后的事件发布处
抛错，也必须从数据库读回后再报告真实未收敛 Part；写入/发布错误、物理未收敛 ID 与读回失败是
不同字段。Snapshot patch 等次生 observation 只能附着于该 occurrence，不能替换主 Provider 错误。
所有合法持久化 Session kind 走同一自动压缩路径，不存在按 kind 禁用的 policy gate。
压缩请求的实际用量按原样记账。摘要读取的是即将被替换的历史，其完成用量不用于
触发再次压缩。已正常结束并通过正文和缩减校验的摘要发布检查点，真实请求错误仍由
同一助手错误回执结算。后续普通请求按重建后的消息和自身用量重新评估容量。

`session/request-budget.ts` 是普通请求、压缩请求与最终流式请求的共同估算器；system、实际 Tool
schema、messages 与独立媒体估算采用同一口径。`session/llm.ts` 在 system/parameter hooks 后和每个
Provider step 发送前复核最终输入容量，使用该请求实际的 output cap。媒体数字是预算估算，
不冒充供应商的精确图像计费或从错误中学习第二容量阈值。`compaction.reserved` 是组合窗口的
最低 output reservation，不能低于实际请求 output；独立 input cap 不重复扣减 reservation。

普通执行的预测压力判断使用 `LLM.prepare` 返回的同一次最终准备结果：完整代理/Provider
system、语言与 system/parameter hooks、实际授权 Tool schema、消息及最终 output reservation。
`LLM.stream` 是同一实现的 prepare→start 简写；start 捕获本次结果，只有 start 才记录真实
Provider 请求并调用流式 SDK（Software Development Kit，软件开发工具包），每步最终容量复核继续生效。
持续目标的用量归属由每次 start 在启动流时捕获。准备、预算判断和复用的活动不持有用量回调。
物理重试重新捕获启动时的目标，已启动请求在结算时沿用捕获的归属。
普通步骤保留有标签的系统输入、消息投影和本步工具清单。每次物理尝试在准备时按当时的
目标状态组装系统段，再应用插件并核算该次请求。诊断直接使用同一份有标签的输入。
压缩请求仍复用其预算计算所依据的预组装结果。
不得用调用方尚未组合完整的 system 或 catalog 默认 output cap 作第二套预测预算。
仅按最终准备结果判断一次，放行之后再接纳助手消息、用户上下文与投递批次。活动的真实开始事件在首次发送之前绑定到已接纳的助手消息，重试共用该活动，完成时写入配对结果。准备时决定压缩的请求没有实际发送，直接保留原始输入。
预测压缩只在该步首次准入前判定。首次放行后的物理重试沿用已接纳的助手消息，按本次实际参数复算开销和硬容量，保留服务端溢出、重试和终态契约。
首条用户消息必须原样保留。仅有首条用户消息，或当前来源已有有效摘要且没有新材料和可压缩尾部时，达到自动压缩阈值也直接发送容量内的请求。超出明确配置的可用容量返回预算错误。人工摘要仍要求真实材料或可复用摘要。
Processor 在原 activity/attempt 内准备并移交纯预算判断；需要摘要或明确预算失败时返回 deferred，
由原循环消费既有压缩控制或 typed error，不制造模型回复、空流或 Provider 失败。准备期间的真实
取消优先沿原错误终态收敛。固定 system/schema 已超过触发线时，明确返回不可恢复的预算错误；
不以摘要次数、经验余量比例或工具调用次数替代实际请求的可恢复性。

续聊收到容量拒绝或用量超过阈值时，在助手完成前按该请求的最终预算和实际未覆盖材料判定。
同来源已有有效检查点且仍有新材料或保留尾段时，沿原控制继续压缩。无法再压缩时，
保留提供方原始容量错误。若仅有实际用量超限，则记录
`PromptBudgetOverflowError`。错误、失败归属和完成时间写在原助手上，沿同一错误事件交付。

只有正常 `stop`、有最终可见正文且替换后估算 token 少于被替换历史的摘要才可发布 checkpoint。
替换成本按续聊模型投影的保留用户和最终摘要正文计价。原样重放的来源若在被替换段内，
复用该段已经投影的来源一并计价。位于锚点或保留尾部的来源在比较两侧都已排除。
达到输出上限、异常终止或不缩小的结果保留为 typed failed assistant/control，上一有效 Session
memory 与原始历史继续权威。所有摘要识别、持久化与 memory 重建共享这一完成判定。
默认近期保留预算为配置窗口与模型容量相交后可用 prompt 的 25%（默认窗口对应 64000 tokens）；
明确配置的近期保留量也以触发线为上限。保留边界可以是
用户消息或已完成、Tool/result 完整配对的 assistant step，选择与重建共用同一判定。
大 Tool 输出在送入 summarizer 前使用现有精确结果引用与有界 preview，reader 可分页读取原文；
不是额外的不可见历史替换。历史附件保留可寻址 locator，摘要里的截图/焦点不授予当前桌面状态。

有效摘要交接在消费会话中属于尚在继续的助手记录，不能继承摘要helper完成自身工作的原生
最终答复阶段或item身份。OpenAI/Azure Responses文本投影以`phase=commentary`表达交接；
普通同模型助手消息继续保留实际`commentary`/`final_answer`及身份。正文、可见消息和原始
Part metadata不改写，其他协议沿其普通文本交接合同，不增加隐藏继续指令或新的持久状态。
模型历史中的已覆盖用户输入须位于交接之前，保留原role/author、身份和原文；明确tail中的
未覆盖输入及source parent之后的新/排队输入仍在交接之后。普通执行与重复摘要共用这个投影，
不能将同一已折叠要求重新呈现成新的用户命令。覆盖取自既有parent/tail和规范顺序，不用墙钟猜测。

当前普通自动压力和Provider确认overflow在90%预算线进入既有可见流式摘要与retry围栏；
常规执行步严格保持历史消息纯追加（Append-Only）字节不变以最大化 Provider KV Cache 前缀命中率，不在运行中途对早期历史工具输出发起 68% 回溯式改写；`src/session/observation-micro-compaction.ts` 仅对存量数据库已落盘的历史 `session_control`（`control_kind: "observation_micro_compaction"`）事实执行幂等只读投影（`projectLatchedReceipts`）。
历史投影只读取本会话最近一次压缩检查点之后的裁剪回执。版本 2 回执自带裁剪参数，重放时的标记写明省略字符数、原始字符数以及如何重新获取内容。
若有效摘要保留的明确尾段仍使当前完整请求超预算，允许现有重复范围选择一次覆盖该摘要与
尚未覆盖的整个尾段。旧控制恢复仍绑定原summary，
新压力控制须在该checkpoint之后以规范Session事件seq产生；覆盖完成后不因同一旧尾段重放摘要。
所有合法Session kind、续聊与恢复共享该决策；旧逐轮无锁存的 `compaction.prune` / `compaction.tool_result` 配置项保持下线。生产结果的有界预览与完整原件沿现有工具产出路径确定。
版本16已有不可变receipt仍按首次接受的策略只读重放，一个结果的文本块共用其Unicode码点预算，
非文本、调用身份、顺序和错误类型保持。回执计数属于当时路由的实际文本量；模型切换沿该策略
处理新路由表示，不将媒体能力变化误报为原件损坏。页面对这些存量事实显示原工具卡的真实
压缩状态、首次计数与原件，数字本地化；它不是token、字节或费用估值，也不表示当前新写入了
压缩决定。摘要目录对存量回执使用同一只读投影，精确reader继续提供完整原始证据。
摘要输入的有界文本、长对象键、调度锚点和分块折叠沿用UTF-16码元预算及既有头尾比例，
切点须保留完整代理对；与保留用户消息共用同一安全切片基础能力。完整原文、原长度和原件身份
不改写，省略数反映实际保留的边界；不将预算改成码点或扩展为组合字形簇保证。
生产预览保存的完整结果由同一完成Tool Part的`metadata.truncated=true`和`metadata.outputPath`
定位；工具卡以该持久路径提供完整结果的只读打开动作，复用所选会话项目身份、API authority和
现有文件工作台导航/保留稿决定。该入口不依赖历史是否已剪枝，不从显示正文猜路径、不另存
原件，也不改变模型输入；项目迁移后的物理位置沿现有source-content解析，读取失败沿现有
错误和重试合同披露。普通预览展开仍只展开规范Tool Part的文本。
生产预览的保存提示只说明输出截断与完整原件位置，不断言工具或业务执行成功。跨项目导入通过归档的原件还原目标会话的读取路径，重放与读取原件使用同一位置。
MCP协议调用完成与`mcp_tool_result.is_error`分别保留各自事实；普通、package及default
投影使用同一预览实现，历史剪枝与原件读取不会把错误结果改写成成功。
实时工具输出与规范重放均将已解析的该字段作为暂态ToolResultOutput协议数据传至最终Provider
编码，不发送其它私有metadata。纯文本使用其受支持的providerOptions；富内容只在首个真实
媒体块的providerOptions承载同一字段，使其随保留媒体经过正文剪枝。最终转换在同一个真实
Tool/result中编码`MCP isError=true/false`，
保留完整正文投影与富附件，并消费暂态数据；重复转换产生同一结果。纯文本MCP错误使用既有
error-text，含图片/文件的错误保留typed content及显式协议事实。正文剪枝不能删掉协议状态，
包括头尾均为0的策略；回执继续计量payload文本，协议封装开销进入同一完整RequestBudget。

所有 agent 消费同一 Zod 类型：

```ts
{
  id: string                 // "qwen3.5-plus"
  providerID: string         // "alibaba-cn"
  api: { id, url?, npm }     // API model ID · declared base URL (if any) · SDK package
  capabilities: {
    temperature, reasoning, toolcall, attachment,
    input:  { text, audio, image, video, pdf },
    output: { text, audio, image, video, pdf },
    interleaved: boolean | { field: "reasoning_content" | "reasoning_details" },
  }
  cost: { input, output, cache, available? } // $/M token + 请求时价格是否已知
  limit: { context, output }        // token 限制
  variants: Record                  // reasoning effort (low/medium/high)
  options: Record                   // provider 透传
  headers: Record                   // 自定义 HTTP 头
}
```

`Model.api.url` 只表达模型或提供方声明的自定义地址。省略时保留真实模型和 SDK 标识；
SDK 根据其自身配置解析端点。项目和全局目录使用同一可选字段契约。

### 推理强度与模型变体

`ProviderModel.variants` 是可选变体与协议参数的唯一目录。顶层 `config.variant` 设置项目或全局默认值，根会话通过 `configOverlay.variant` 覆盖，合并补丁中的 `null` 清除覆盖。单次显式选择优先，其次依次为会话角色、会话顶层、基线角色、基线顶层。投射代理按专属运行配置、角色模板、顶层配置取值。继承值须受目标模型支持，否则使用模型默认值。显式配置不兼容时返回 HTTP 400，单独换模会原子清除不兼容的已保存选择。

直接提示、普通会话与 Mission 收件箱、命令和唤醒在准备用户消息时通过 `preflightUserMessageModel` 解析目标模型。显式变体统一由 `resolveModelVariant` 校验，要求模型具备推理能力且变体为目录自有项。新收件箱请求在入队前预检，领取时再次校验。已有请求标识的重放先按持久请求核对相等性和冲突，避免用后来变化的模型目录改写历史。配置候选中的顶层模型及 `agent.*`、`runtime_templates.*`、`expert_squads.*.agents.*.runtime` 内显式配对的模型和变体也使用同一规则，错误标明配置路径。

推理能力由模型声明与实际协议共同决定。自定义模型优先采用显式 `reasoning`，缺省时继承已知模型能力，全新模型默认为关闭。关闭时变体目录为空。开启时按协议生成变体，再合并自定义参数并移除禁用项。可选预算和扩展钩子执行后的最终请求共用 `reasoningBudgetCeiling`，`sdkOutputBudget` 按协议分配总输出上限。

- Anthropic Messages 的固定预算写入 `thinking.budgetTokens`，至少给正文留一个令牌。Bedrock Converse 上的 Anthropic 模型使用 `reasoningConfig.budgetTokens`，传给软件开发工具包的正文上限先扣除思考预算，避免适配器重复相加。两者的固定思考预算不足 1,024 时取消该设置。自适应模型分别使用 `effort` 和 `maxReasoningEffort`。
- Gemini 2.5 的 `thinkingConfig.thinkingBudget` 在 `high` 和 `max` 两档分别最多为 16,000 和 24,576，保持请求总输出上限。Gemini 和 Bedrock 都为正文预留 1,024 与总上限一半向上取整中的较小值。
- OpenAI 与 Azure 优先使用相应端点的能力目录。仅当软件开发工具包缺少推理能力记录、模型已声明推理能力且标识不含 `-chat` 时补齐 `low / medium / high`，GPT-5.x Codex 另支持 `xhigh`。Responses 的 `reasoningEffort = none` 清除继承的 `reasoningSummary`。
- 兼容聊天协议中，智谱（Zai）的 `none / high` 映射到 `thinking.type`，开启时保留 `clear_thinking: false`，关闭时清除该选项。Qwen3 和百炼 DashScope 通过 `enable_thinking` 开关映射这两档，排除 `kimi-k2-thinking`。

## 调用链路

```
会话模型步 → LLM.prepare / LLM.stream (session/llm.ts)
  ├→ Provider.getLanguage(model)             解析服务、认证与模型
  ├→ ProviderTransform.instructionOptions   投影指令与模型选项
  ├→ ProviderTransform.providerOptions      封装实际请求的服务商选项
  └→ streamText (llm/api.ts)                共享流式请求与用量记录
       └→ ProviderLLM.wrapModel(language, model)
            ├→ ProviderTransform.message    消息、工具结果与媒体投影
            └→ wrapStream                   校验工具选择并规范本地工具归属
```

会话层负责插件、追踪、权限、输出上限、超时和错误归类。提交主题、指标评判和连通性检查也通过
`ProviderLLM.wrapModel` 和 `llm/api.ts` 发起流式请求。调用方直接在请求上提供模型选项。
每次流式调用都必须传入所属活动或连通性检查的取消信号。封装层只传递信号，迭代中止时保留原始原因。
每个流的取消监听仅关联当前读取或关闭操作。普通退出等待上游清理，取消也能中止已开始的关闭等待。
停止等待不代表传输已释放，实际连接容量仍按传输层的清理结果结算。
请求重试和流中断重试统一由调用方的活动策略决定。共享封装将库的 `maxRetries` 固定为零并省略
`streamRetries`，避免在活动之外重新发起请求，保留工具参数的增量交付。
通用消息投影只复制发生修改的消息和部件，按目标模型执行文件校验和服务商规范化。

生产调用通过 `ProviderTransform.instructionOptions` 投影受信行为指令：普通请求使用 AI SDK 的
`instructions`，OpenAI OAuth（开放授权）使用既有 Provider 顶层指令合同。`messages` 承载原用户、
助手和工具对话数据。主会话、VCS 提交主题和 Metric Judge 都复用规范 Provider 默认值、模型配置及
SDK 命名空间映射，辅助调用不得使用空选项遗漏 `store` 等服务商约束。VCS 保留当前 Git 差异及近期
主题，Judge 保留冻结 criteria、rubric 与不可变证据。Provider 线协议中的 system 角色由标准化边界
生成，不能与调用方把指令混入对话数组等同。验收应实际经过该 SDK 边界并观察明确
流式输出，替换整个 `streamText` 返回值只能验证局部消费行为。

注册表中按参数决定工作区访问模式的工具，在执行前钩子运行前取得当前调用的队列位置。准备完成后按实际用于授权的参数决定读写模式，较晚完成准备不会丢失原有顺序。相邻的普通读可以并行，写入独占工作区，准备失败时只释放本次登记。启用快照时，同一步的所有潜在写入共用一次写前采集，包括钩子将原读取改为写入的情况。持久化请求和重复判定仍使用模型原始输入。

原生 OpenAI / Azure OpenAI 与 Anthropic、Google Gemini、OpenAI-Compatible 统一采用两阶段原生并行 function-call 架构：Phase 1（`projectWireToolsForStream`）在流式传输期间剥离本地 `.execute` 回调以保证流内零副作用与安全重试，Phase 2（`ToolTurnExecutionCoordinator`）在流正常结束后并发执行普通工具（包括只读观察和私有目录的 Office 校验），按 FIFO 顺序独占执行项目文件写入与进程副作用工具；参数转换层保留模型/调用方显式配置的 `parallelToolCalls`，不再强制下发 `parallelToolCalls: false` 或单步单直接调用提示词。当多步循环到达 `maxSteps` 汇总步时，一律保持 Byte-0 `tools` 数组原样不变以保护整段会话 KV Cache 前缀：无 `StructuredOutput` 编码器时下发 `toolChoice: "none"`，存在 `StructuredOutput` 编码器时下发 `toolChoice: { type: "tool", toolName: "StructuredOutput" }`。Provider-bound schema 继续作为 best-effort function definition，并由 canonical Zod schema 在执行前完成最终校验与默认值 materialization。`capability_search` 实际激活 Provider 工具（`tool` / `mcp_tool`，不含仅技能揭示）时，在既有 `SessionEventLog` `tool_result` 载荷中记录 `capability_reveal_tools`；`SessionEventLog.evaluateHarnessScorecard` 与 `prompt-composition.ts` 的 `analyzePromptCompositionSeries` 共同量化“揭示后下一步”与“稳态后续步”的 KV Cache 命中率及前缀重算损失，为按 Provider 评估服务端 `defer_loading`（Anthropic / OpenAI Responses）提供实测依据。

事件字段 `capability_reveal_tools` 取搜索所有者在同一提交事务中校验的工具定义增量。复用常驻定义、重复选择已激活项或多个引用指向同一执行者时，只计实际新增的提供方定义。搜索次数、活动引用和新增定义各自独立。旧事件使用写入时的记录，历史统计可能包含重复引用。

`session rollout --benchmark` 按同一会话中相邻的已完成助手步骤计算后续输入用量。总命中率和全后续命中率涵盖全部有计量的请求。两步都有输入计量、父输入、角色、提供方和模型，且角色、提供方、模型一致时才比较。父输入改变单列为 `crossInputTurns`，因为上一轮资源关闭或继续持有都会影响工具声明。父输入相同时，仅按实际 `message_id` 关联的工具揭示划分 `postRevealFollowUpTurns` 和 `steadyFollowUpTurns`，后者只说明未记录关联的工具新增，无法证明物理前缀完全相同。其余步骤归入 `otherFollowUpTurns`。各组以总输入词元加权。揭示后可能重复计算的估算上限为相邻两步输入量的较小值减去本步缓存读取，最低为零。判断实际请求的变化仍需核对请求组成与提供方回执。

当本次实际请求明确指定 `toolChoice: "none"`，`ProviderLLM.wrapModel` 在解析工具参数前拒绝工具输入、调用、结果、审批或单独的 `tool-calls` 结束帧。当前助手保留已输出的正文，并以不可重试的 `APIError`（`tool_choice_violation`）结束本次输入。后续请求独立判断。结构化响应编码器仍按本次声明的工具执行。
对象联合的提供方物化沿同一个数据入口处理：递归读取anyOf/oneOf的对象叶候选，本地引用始终对原声明根解析，路径内递归联合不会无限展开。原约束已接受的值保持原样；其余候选只消除可选非空属性的null占位，以及封闭对象中已知兄弟分支属性的null占位，保留开放对象额外数据与所有实际非空字段。候选必须通过原根完整联合约束；仅接受能保留所有其他有效候选字段和值的结果，相同结果等价。无有效候选或删除结果互不包含时交回原输入，由原规范校验器返回错误，不按常量或分支顺序猜选。真实可空字面值保持为null。发布电子表格的字面值/公式单元格使用此明确联合声明，不依靠提供方不可见的跨字段自定义校验。
可选属性对null的完整约束由schema-nullability的同一判定提供给投影和执行物化。布尔schema直接按定义处理；明确非空类型且无引用或nullable扩展时直接判定排除null；其余由现有Ajv按原根JSON Pointer编译子约束并验证null，覆盖const、enum、无约束和组合条件。完整联合候选复用同一个原根编译上下文验证值；在同一输入位置循环引用的联合明确报schema错误，推进到子输入值的正常递归保持有效。原根按声明的draft-07/2019-09/2020-12选择对应验证器，本地引用保持原作用域。不可变 Standard Schema 声明以对象身份弱引用同一规范包装，投影与执行共享该原根及其编译上下文。动态工厂在每次准备工具时求值。每个规范声明的绑定只按 Gemini 转换与 OpenAI 严格模式两项实际规则复用。同一远端模型可对应不同本地别名，声明转换与绑定必须采用同一模式判定。已准备工具按本次向模型声明的参数和验证器执行，下一次绑定重新解析动态声明。每份输入独立物化和校验，判定不强制类型、不写默认值或修改数据，完整规范工具校验继续拥有最终错误合同。
对于仅含一个 `allOf` 子约束和说明性注解的包装，执行物化沿该子约束继续解析。这样，带说明的复用定义与直接引用在批量派发的初始和继续输入中有相同的可选字段语义。引用仍针对原声明根解析。多个合取条件或额外的校验约束保留完整语义。

条件 `StructuredOutput` 响应编码器在 `format.type === "json_schema"` 时为必选提交工具（普通探索步不锁定 `toolChoice` 以允许先收集证据；末步或缺失结构化输出的恢复步保持 Byte-0 `tools` 表不变并下发 `toolChoice: { type: "tool", toolName: "StructuredOutput" }`，同时 `ProviderTransform.optionsForToolRequest` 对存在思考模式冲突的 DashScope Kimi、DeepSeek 推理模型与 Zhipu/ZAI 自动关闭思考模式以避免 HTTP 400）。成功捕获规范值后，由现有最终 assistant 写入钩子保存 `structured` 字段；若 Provider 步以 `tool-calls` 结束且无规范错误，同一 assistant 最终分类为 `stop`。若模型在未产生有效 `structured` 的情况下提前结束回合，编排器按 `format.retryCount`（默认 `2`）将本步与真实可见的 `author: "orchestrator"`、`kind: "control"` 续步控制消息原子提交，沿前一助手的受理集合继续答复原始输入。普通缺交步骤只保留物理结束原因，等待最终助手交付。强制提交时库报告的工具选择违例仅在原因为 `stop` 且双方指定同一结构化工具时按缺交处理，继续接收本步用量；若重试耗尽（或 `retryCount: 0`）仍未提交符合 schema 的结构化载荷，最终 assistant 以规范 `StructuredOutputPayloadError`（`finish: "error"`）结束，绝不静默返回空 `structured`。真实 step-finish 仍保留 Provider 原原因。完整工具结果收敛、`acceptedInputMessageIDs` 与原 TypeScript/SQL 回复判定、Task 决策、权限恢复和错误优先级保持同一合同，不把普通工具步当最终回复或合成隐藏消息。

严格工具声明、Gemini 参数声明和根联合约束去重共用实际schema位置遍历，使用json-schema-traverse与同一primitive的2019/2020标准子schema入口；const、enum、default、examples中的JSON数据与schema映射名称不作为schema解释。可选属性null语义先在未修改原根计算，严格声明只修改独立副本。无显式type的有限const/enum域补其确定JSON类型集合，保留原值和其他全部约束，不猜无约束类型。去重只忽略实际schema注释，字面数据中的description/title等业务键仍决定值身份；相同约束的不同schema说明继续沿原选择合同。此投影不承诺Provider接受任意JSON Schema子集。

Gemini 通过 `parametersJsonSchema` 交付原始枚举值。数字、布尔值和空值保持其 JSON 类型，键的排列顺序不影响约束。可空对象保留属性和必填键。数组元素已有的有限值约束沿用同一类型推断，未限定的元素可接收不同类型的值。
Zod 开放 record 的 provider projection 必须保留可接受非空 JSON map 的语义。当前 SDK 7 保留
`additionalProperties` 的真实值 schema；未知值采用空 schema `{}`，不再修补旧 SDK 的 `false` 投影。该策略只串行化
单个 Provider step 内的 Tool calls，不得串行化不同 Session、Task、Agent、Project 或 scheduler
delivery，也不得通过兼容输入、Host 重试或 prompt 顺序指令另建协议。`@ai-sdk/openai-compatible`
不暴露 parallel-call request option，不能伪装为已约束；其他 Provider 保留其显式配置的并行策略。
该适配器的请求选项与工具签名使用同一个键。取服务名第一个点之前的部分，去掉首尾空白，
将连字符或下划线紧接的英文小写字母转成大写并去掉对应分隔符。消息和工具部件在发送时
映射原始服务元数据，保留存储的签名值和服务身份。对于 `@ai-sdk/openai-compatible`，
仅对已验证支持 `role: "tool"` 多段图片内容的官方 DeepSeek 端点（`providerID === "deepseek"`
且解析后的服务主机为 `api.deepseek.com`）由 `supportsOpenAICompatibleMultiPartToolImages`
单一事实源同时放行 `toolResultAttachmentTransport` 的 `image-data` 投影并在 `getSDK` 注入
`supportsMultiPartToolContent: true`；纯文本模型（`capabilities.input.image === false`）、
泛用 OpenAI 兼容端点以及将 `deepseek` 重定向至自定义代理的路由仍保持显式 `unsupported` 契约，
避免向未验证网关发送数组型工具结果。

## Provider 物理容量

每个真实语言模型 SDK fetch 在进入网络传输前取得一个跨进程物理容量槽。槽的资源键只包含
Provider ID、credential generation 的非明文 SHA-256 身份和 `language-model` resource class；
表中不保存 key、URL、请求、Session、Task、重试或业务状态。全局
`execution_capacity.provider` 是唯一配置来源，Project 配置不能覆盖它。

容量槽是当前物理租约，不是第二套 scheduler。请求等待槽时尚未进入网络；响应 body 的正常 EOF、
读取错误、consumer cancel、调用方 abort、activity timeout 和无 body 响应都收敛到同一次 fenced
release。abort 可立即终止下游读取，但只有上游 reader 的 cancel 已完成或拒绝后才释放容量；无法证明
物理清理完成时继续持有并续租该槽。进程崩溃由有限 lease expiry 接管，同一 SQLite data root 上的并行 backend 因而共享同一
上限。Provider 的业务重试、幂等、usage 和 Message 终态仍由原有 occurrence owner 管理；退避期间
不持有物理槽，下一次真实 fetch 重新 admission。
非成功 HTTP 状态的响应正文沿用同一物理读取器和空闲期限。读取中止或超时保留取消来源，
清理完成后才归还槽位。完整错误正文仍按原状态、重试响应头和脱敏规则交给调用方。

真实 Provider checker 的响应观测绑定实际 `Response` 对象，且只使用上述现有 body reader。
`provider-response-observation.ts` 的瞬时 WeakMap 交接同一对象的诊断 owner；读取时仅记录实际
chunk 数、byte 数及首尾非空读取时间，物理清理完成后记录 `eof/error/cancelled/aborted`。
同一 reader 的实际 error 结算还记录固定的 `read/on_chunk/enqueue` 操作位置、标准错误类型和
允许的原生错误码。安全提取只读取自身数据属性，不读取任意 getter、错误文案、堆栈、嵌套 cause、
响应正文或 header。未知类型或码保持未知；这些标量不改变原异常、结算胜者、清理或重试策略。
时间表示应用 source reader 收到字节，不表示网络到达，也不能替代持久化语义进度。观测不 tee、
缓冲或解析响应体，不新增 reader、重试、超时或容量策略。无 body、HTTP 错误、fetch 失败和
未绑定响应保留各自明确状态；重构或替换 `Response` 后不猜测关联，未观测不等于零字节 EOF。
audit 的现有发布回调通过唯一保护边界执行，失败记录关联请求的 `callback_failed`，保留原响应、
原错误和预算错误；每 chunk 只更新内存标量。`LLM.stream` 从实际输入构造既有
`StreamRequestIdentity`，与真实 SessionID 一起显式传给请求拥有的 language/SDK/fetch 闭包。
Provider 在首次异步边界前冻结复制该上下文；携带上下文的实例不读写共享 model/SDK 缓存。
同一实例的延迟 step 与物理重试保留原因果 caller，多个实例互不改变身份。context-free 调用
保持原缓存合同，缺少身份的直接 helper 仍为 unknown。现有 exact Response 的安全 onBind
交付该上下文，audit 仅在未命中已知 credential redactor 时记录 observed 身份；否则为 redacted。
替换 Response 不推测关联。此身份不计 SDK 事件、不定义物理 attempt、不证明语义进度或恢复正确性，
也不改变 byte/semantic timeout、重试、容量和执行轮次。

## Token 与计费统计单一链路

所有 bundled 与动态安装的语言模型 Provider 都必须通过 `llm/api.ts` 的共享流式
`streamText` wrapper。该 wrapper 的 `onStepEnd` 是每次真实上游 step 的唯一用量
落账点；Session、Provider 连通性、提交信息生成、Metric Judge 和验收翻译不得各自维护
统计旁路。统计层不得新增 Provider 分支或本地 Tokenizer 估算。当前归一化读取 AI SDK 7 的
`inputTokenDetails.{noCacheTokens,cacheReadTokens,cacheWriteTokens}` 与
`outputTokenDetails.{textTokens,reasoningTokens}`，以 SDK 的输入/输出总量为权威。

当前运行时图为 AI SDK 7、Provider 4 和 provider-utils 5；官方 Provider 与公共 override
一起升级，由 `check-ai-runtime.ts` 检查实际安装图。共享入口消费 `stream`，使用
`instructions`、`onEnd` / `onStepEnd`、`telemetry` 和 `repairToolCall` 当前契约。
ProviderLLM 中间件使用 V4。Copilot 依据模型声明使用标准适配器，Venice 使用 SDK 原生接纳的 V3 模型。

Venice 的当前 bundled 2.0.2 适配器通过根 `patchedDependencies` 的单一可读补丁交付，
ESM（ECMAScript Modules，模块导入）与 CJS（CommonJS，模块导入）入口保持相同合同。
聊天流默认发送 `stream_options.include_usage:true`，显式 constructor false 保留，
per-call `streamOptions.includeUsage` 优先于 constructor，并映射到协议 snake 字段。
适配器把 prompt 作为输入总量，cache-read/cache-creation 从 no-cache 输入中扣除；
reasoning 从 completion 文本中拆出，并由响应 schema 保留。SDK 只相加一次输入/输出总量。
修复位于唯一适配器，不在 Session、Provider factory 或统计层按厂商改数；历史账本缺少
原始详细 usage，继续保留已记录事实，不推测重算。

`outputTokens` 是包含 reasoning 的输出总量。持久化的 `tokens.output` 只保存 text
output，`tokens.reasoning` 单独保存 reasoning，因此成本与总量都只能各计一次。
输入总量同理以 Provider total 为权威；当特定 Provider family 不返回 total 时才由
no-cache、cache-read、cache-write 三个归一化分量组成。非法、非有限或负计数统一
归零，禁止让一个 Provider 的异常 usage 污染全局账本。

模型价格仍来自请求时的 canonical model metadata 或显式 Provider config。
`cost.available` 是必填布尔值，区分真实零价格与缺少价格；catalog、config 和动态
Plugin projection 都必须在模型进入 registry 时归一化它。超过 200K 的费率选择包含
no-cache、cache-read 和 cache-write 全部输入分量，config merge 必须保留 catalog 的
long-context rate。每次调用把 `priced` / `unpriced` 和请求时计算的 USD cost 写入
`provider_usage_event`。统计不得按当前 catalog 重算历史成本。

`provider_usage_event` 是当前本地请求账本的唯一事实源，保存 event time、Provider、model、
purpose、Token 分量、total、成本和价格覆盖。共享 stream wrapper 对每个完成的 upstream step
写一行，所以 multi-step Session 与非 Session helper 都按真实 API 调用计数。注册迁移
`2026-08-11-provider-usage-ledger` 创建该表，并把历史 assistant `step-finish` Part 精确回填；
旧 Part 没有覆盖字段时写成 `unknown`。Session 继续保留 Part/assistant aggregate 只服务于
对话投影，统计不再双读它们。

命令行 `stats` 的范围是现存会话，项目筛选使用会话所属项目。按请求账本的事件时间汇总
实际调用、模型、缓存读写、推理、价格覆盖与历史费用，均值和中位数使用记录的总量，
窗口内更新的零请求会话计入分母。缓存命中率按总读取量除以未缓存输入、缓存读取与写入之和计算。
消息和工具请求分别按自己的创建时间计数，排除有 `copySources` 的副本，包括空来源数组。
分叉、旁聊仍可回看原文；无会话归属的调用和已删除会话的账本记录由全局用量统计。

任务运行证据通过 `TaskRunEvidenceHost.collect` 采集。`tool/task-run-evidence-host.ts` 在同一事务中读取
Task 的会话树和对应的 `provider_usage_event`，将事件标识、词元总量和去重后的 `provider/model` 列表
写入证据包的 `usage`。只有事件非空且全部为 `priced` 时才汇总美元成本，其余情况为 `null`。
采集结果只反映该次读取时已入账的用量，后续入账的请求会改变再次采集的结果。

`GET /global/usage` 是 Overlay 的唯一自然周期聚合 API：按严格 IANA 时区计算
day/week/month/year 半开区间和上一周期，补齐真实 DST（Daylight Saving Time，夏令时）
hourly/daily buckets，并返回总量、比较、Provider/model 分组和计费覆盖。所有自然周期边界
统一取该当地起点的最早合法实际时刻；不存在的午夜取当天实际起点，相邻周期重新归一化。
小时桶从自然起点按真实经过的一小时推进，日桶按相邻自然日起点推进，末桶截到周期终点。
记录按实际 event time 归入同一组半开桶区间，分桶的 Token、成本与调用次数保持完整汇总。
自然周从周一开始；year heatmap 使用真实 weekday offset。

同一路由还返回独立的 official-source inventory：

- `OPENAI_ADMIN_KEY` 只调用 OpenAI Organization Usage + Costs；
- `ANTHROPIC_ADMIN_KEY` 只调用 Anthropic Messages Usage Report + Cost Report；
- `OPENROUTER_MANAGEMENT_KEY` 分别调用 OpenRouter Credits 与 Keys List；Keys 以官方每页 100 条、
  `offset` 递增的契约分页并显式设置 `include_disabled=true`，保留默认工作区中每个活动或已禁用
  Key 的 lifetime/daily/weekly/monthly usage、BYOK usage、limit、remaining 和 reset，不把不同重置
  周期的额度相加；未配置 `workspace_id` 的接口事实不得声明为跨工作区完整账户账本；
- AWS Bedrock、Azure OpenAI、Google Vertex AI 声明其 CloudWatch/Azure Monitor/Cloud Monitoring
  与官方账单控制面所需的 account/project/subscription scope，在这些身份尚未配置时保持
  `requires_configuration`，不得复用普通 inference key 或猜测 URL；
- 一个官方子接口失败时保留另一个已验证子接口的事实并返回 `partial`，分页缺 cursor、未知币种、
  非法 schema 或超过有界页数都显式失败；
- Provider 日桶对非 UTC 自然周期返回明确的 `utc_day_envelope`。只有官方窗口与本地窗口完全一致
  才返回 reconciliation；组织用量可能含其他客户端且与本地调用重叠，规则永远是
  `compare_never_sum`。本地 request-time cost 是估算，官方 Costs/Cost Report 是财务权威。

API 始终返回完整 inventory 以保留配置与诊断事实；Overlay 不渲染状态为 `unconfigured` 的
admin-key source，只有管理凭据存在后才显示其 connected/partial/error 事实。云控制面不是普通
API key，仍显示 `requires_configuration` 以说明账户、项目或订阅级统计边界。

## Runtime identity -> Model 映射

固定身份、worker 模板和精确动态 worker 分层配置：

```jsonc
// opencorvus.jsonc
{
  "agent": {
    "orchestrator": { "model": "anthropic/claude-sonnet-4-..." }, // 协调者，最强
    "coding": { "model": "openai/gpt-5" }, // Primary Assistant
  },
  "runtime_templates": {
    "requirements": { "model": "anthropic/claude-sonnet-4-..." },
    "build": { "model": "anthropic/claude-sonnet-4-..." },
  },
  "expert_squads": {
    "review-team": {
      "agents": {
        "security-reviewer": {
          "runtime": { "model": "openai/gpt-5" },
        },
      },
    },
  },
  "model": "anthropic/claude-sonnet-4-...", // 全局默认
}
```

**格式**：`{providerID}/{modelID}` → 运行时通过 `Provider.getModel()` 解析为 `Provider.Model`。

精确 worker 覆盖 runtime template，runtime template 覆盖全局默认。`base_role` 只选择模板，不是 agent identity。
所有 Task worker 都使用这条统一流式 Provider 链路；人类显式启动的 coding CLI 不构成 Task worker。
Project `MEMORY.MD` Organizer 是固定身份中的显式例外：配置 schema 不提供 `agent.memory.model`。它只读取待整理 FIFO 队首证据所属 Task/Session 的有效顶层 `model`，请求入口不携带或覆盖模型所有权。

## 核心文件

| 文件                                                | 职责                                                                               |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `llm/api.ts`                                        | 所有生产 `streamText` 的共享 wrapper、per-step 用量唯一落账点                       |
| `provider/llm.ts`                                   | `wrapModel` / `baseHeaders` 与 request-time model metadata                         |
| `provider/provider.ts`                              | Model Registry + SDK Router + 状态管理                                             |
| `provider/transform.ts`                             | Parameter Transform + Message 标准化                                               |
| `provider/vendor.ts`                                | Custom Loaders — per-provider 特殊逻辑                                             |
| `provider/vendor-headers.ts`                        | per-provider HTTP header 注入（拆自 vendor.ts）                                    |
| `provider/vendor-messages.ts`                       | per-provider 消息修复（拆自 vendor.ts）                                            |
| `provider/discovery.ts` | 本地供应商发现、候选配置及导入 |
| `provider/auth.ts`                                  | Auth 管理 — API Key / OAuth / IAM                                                  |
| `provider/error.ts`                                 | Error Normalization + Overflow 检测                                                |
| `provider/bundled.ts`                               | `BUNDLED_PROVIDERS` 的 23 个内置映射项                                             |
| `session/usage-cost.ts`                             | `getUsage` 归一化模型用量、计算成本和计费覆盖状态，由 `session/index.ts` 公开为 `Session.getUsage` |
| `usage/usage.sql.ts`                                | `provider_usage_event` 本地请求账本 schema                                          |
| `usage/index.ts`                                    | 严格 IANA 自然周期、本地账本聚合与唯一 HTTP response contract                       |
| `usage/official.ts`                                 | 官方组织用量/成本/额度 source inventory、分页、部分成功与对账                       |
| `provider/models.ts`                                | canonical model catalog 的读取、校验与显式刷新                                     |
| `provider/dashscope.ts`                             | 特殊 provider 实现（动态密钥）                                                     |
| `session/llm.ts`                                    | Session LLM — 复用 ProviderLLM helpers + plugin/trace/permission                   |
| `config/config.ts`                                  | Agent model 配置 + Provider 配置                                                   |

## 刷新语义

- 启动和普通模型解析只读取 `OPENCORVUS_MODELS_PATH` 指向的 JSON；未配置时读取 durable data 目录下的 canonical `models.json`，该文件不属于版本化 cache 清理范围。默认 durable catalog 从旧版（曾主动移除 OpenCorvus declaration）升级时，由 catalog owner 在同一文件锁内一次性原子补入 bundled OpenCorvus declaration；显式 `OPENCORVUS_MODELS_PATH` 是用户完整 authority，缺少 required local provider 时仍严格失败，不自动迁移。
- fresh install 缺少默认 canonical 文件时，runtime 从编译进 executable 的唯一 bootstrap asset 离线校验并原子创建该文件；这是安装 provisioning，不是 lookup fallback。已有默认文件永不被 bootstrap 覆盖，普通启动不隐式访问 models.dev 或 Hexin `/v1/models`。
- 显式 override、已有默认 catalog 的 JSON 无效、schema 无效或缺少必需本地 provider 时立即报错；不存在 snapshot read、空 catalog 或其他来源的回退链。
- Provider 目录与已配置 Provider 的实时模型身份是两个独立显式刷新入口：`Provider.refreshCatalog()` 只由设置面板 `/provider/refresh` 和 CLI `models --refresh` 刷新 registry declaration；`Provider.refreshModels()` 只由 `/provider/models/refresh` 刷新 live model identities。两者都写入同一个 canonical catalog，但不得彼此调用。任一 writer 提交后由同一个 canonical invalidation owner 清除 global、全部 project Provider projection 与全部 native-agent registry projection；发起刷新的 project scope 不得限制共享 catalog revision 的可见范围。
- `ModelsDev.refresh()` 合并远端 registry 与必需本地 provider（OpenCorvus / Kilo），校验后原子替换同一个 catalog 文件。
- 当当前配置可解析出 OpenCorvus API key 时，`Provider.refreshModels()` 使用 `config.provider.opencorvus.api`（未覆盖时为 canonical OpenCorvus declaration 的 top-level `api`）作为唯一 discovery endpoint；`/models` 是 identity authority，`/model/info` 提供完整严格 metadata。已知 identity 缺少新 metadata 时可保留同一 canonical declaration 中已有 metadata；新 identity 缺少完整 metadata 必须失败，禁止伪造 capability、release date 或 token limits。全部 response 校验完成后一次原子写回统一 `models.json`，再由 route owner reset provider/agent 缓存。畸形 response、空 identity 集或冲突 duplicate 严格失败且不改写旧 catalog。
- ProviderState 保留同一份已解析且通过 enabled/disabled、loader 与失败排除的 Provider 事实，零模型或模型全部过滤不会删除发现所需的配置与凭据。普通 list/catalog/getProvider、模型选择、suggestions 和语言模型准入从该事实派生仅包含真实可用模型的集合；显式 generic/live discovery 读取同一事实，不新增影子状态或伪模型。
- `Provider.Info.apiKeyConfigured` 是可选 boolean，表示已经观察到非空 API Key 配置存在，独立于模型可推理、SDK 最终选中认证与联网有效性。唯一 builder 使用原 config、已读 API Auth 与原环境解析的正向事实；OAuth dummy/access 或 SDK 自管来源不能当作 API Key。已确认存在为 true，完整观察且没有为 false，读取或来源不明确时字段缺席。后期 loader 失败保留此前已解析环境的正向存在事实及原 issue，但不恢复失败 Provider 的推理资格。Config 观察是否成功与 config 快照共同进入现有缓存身份，失败空配置不能复用成功空配置。两个目录路由传递自己的观察结果；Overlay 行内/编辑与状态共用这个字段，当前 catalog 请求失败时旧目录可保留，但凭据事实为未知，不再用 raw key、config 或保存成功影子状态猜测。
- generic saved-key discovery 使用当前 scope 的唯一 top-level `config.provider[id].api ?? canonical declaration.api`，以及原有真实 model.api.url 集合作为地址归属。配置覆盖的旧 catalog top-level 地址不同时获得许可；明确 config.api 时不额外读取独立 catalog，保留 catalog issue 与完整配置可用的部分成功边界。显式 key 与 saved API Auth 的原输入合同、未知地址 HTTP400、损坏 Auth 的 typed503 保持。
- live model refresh 使用该 top-level Provider endpoint、与 SDK 同源的字符串 `options.apiKey` 优先于 provider.key 的选择（包括显式空字符串），以及 `network.proxy.llmProvider` transport 配置；不得从 per-model inference endpoint 反推 discovery endpoint，也不得另建 refresh-only credential 或 transport authority。
- 打开 Providers 配置页时只按当前 project/global scope 读取稳定的 Provider catalog、Auth method 和 config owner；不得隐式执行网络刷新。Provider 目录刷新和实时模型刷新只由两个显式按钮分别触发，各自完成后重读 Provider owner，各自拥有独立错误面。
- 显式目录刷新在当前视图的一次交互内等待写回执及随后的原范围读取结算；期间按钮保持键盘焦点并拒绝重复触发。写入成功仍立即发布原全局变更事件；面板仅在仍拥有同一范围时更新，读取结算后展示服务的刷新时间，读取问题由现有重读入口处理。
- 设置页的目录与搜索总数仅在当前目录可用时显示。目录读取失败但仍保留上次条目时说明其来源；认证方法或配置独立读取失败不隐藏已接受目录的搜索结果。
- 初次读取且没有旧目录或恢复区时显示加载提示。已有错误或正在主动重试时，读进度和原诊断留在同一恢复区；在位重试保留焦点，成功后沿现有搜索焦点交接。
- 设置页的自定义和目录列表按服务商标识保留行实例，并从当前投影更新内容。项目目录、连接权限版本或工作台选择轮次改变时重新建立列表实例。
- 没有活动项目目录的桌面首次启动使用 `/global/providers`、`/global/providers/refresh`、`/global/providers/models/refresh`、`/global/providers/discover-models` 和 `/global/providers/:providerID/test`；这些路由把 `Config.getGlobal()` 显式传入与项目路由共用的 Provider 实现。`/auth/:providerID` 仍是唯一 API credential 写入面，项目目录不是新增 Provider、保存 API key、发现模型、测试连接或使用内置 Provider OAuth 的前置条件。`Plugin.listGlobalProviderHooks()` 是唯一 project-independent built-in hook catalog，同时投影 auth method、OAuth loader 和 Provider model projection；installed project plugins 仍只由真实 Project `Instance` 的 `Plugin.list()` 拥有。

OpenAI Codex OAuth 的目录投影由同一个内置插件拥有。模型家族版本按整数 major 与可选整数 minor 比较，支持 `gpt-6-luna` 这类整数主版本，也正确排序多位 minor；不得用浮点数比较版本或为新型号逐一添加例外。现有接纳边界和历史例外保持，目录身份、能力与限制仍来自原声明。全局、项目和 helper 使用同一投影；目录可见性不等于远端账户已获准调用，实际请求结果单独记录。

### Provider 连接测试回执

项目 `/provider/:providerID/test` 与全局 `/global/providers/:providerID/test` 共用 `testProviderConnection` 和唯一 `ProviderConnectionTestResult`。`modelID` 可省略，默认选择从当前配置的有效模型目录按原排序派生；空声明不阻止测试。当前配置不可用与零有效模型分别返回 HTTP400 `provider_unavailable`、`no_models`，不从这两个条件推断凭据缺失。原 validator BadRequest400 与 AuthReadError503 保持其明确合同；识别出的嵌套 AuthReadError 使用原 cause，而不是 SDK 初始化包装。

流式请求保持原模型解析、认证、错误脱敏与30秒取消边界。回执包含实际 providerID/modelID、status/code/message 及单个流收到的 `output` 文本；错误前的部分文本也保留。`connected` 只证明本次选中模型的实际请求，不代表整个服务商或其他模型永久有效。测试不创建 Session/Task/Mission，不新增持久测试状态或第二模型/凭据事实来源。

### Provider 声明与可运行模型

`config.provider[id].models` 是可选配置覆盖，明确空对象也是合法声明。保存声明、名称、地址或环境变量不以 textarea 至少有一个 ID 为前提；模型可稍后添加或发现。Provider state 仍从 canonical catalog、配置和 Auth 派生，模型执行保持现有 loader、过滤与模型引用校验。零声明数量不能用作可运行模型数量。

服务商设置中的模型数量以已接受的目录条目为准。已加载目录缺少某个已声明的服务商时，行显示未知数量和范围说明；目录包含明确的空模型集合时显示零。

空到空的编辑保留 models 缺席或明确 `{}`，保存时重读当前配置并只应用用户字段意图。清空旧表单中的 ID 只删除原覆盖，保留保存前已新增的模型与其元数据；项目覆盖删除可以恢复全局同 ID，配置覆盖删除可以恢复 catalog 同 ID。此操作不表达屏蔽继承模型。清空仍被引用的唯一自定义模型继续返回 ProviderModelNotFoundError；Auth 存在事实保持独立。

### Provider Auth occurrence authority

`ProviderAuth` 是 plugin 认证 method 执行的唯一 owner；`ProviderCredentialExchange` 是所有远端 Provider
credential exchange 与 credential commit 的唯一 owner。HTTP project/global route、Overlay 和
`opencorvus auth login` 都只通过它的 `execute`、`authorize`、`callback` 和 `cancel` 进入；`execute` 只接受 API
credential method，OAuth 只能通过 `authorize` 开始。CLI 只负责 method/prompt
呈现和输入收集，不得直接调用 plugin `authorize` / OAuth callback closure，也不得解释 callback result 后自行
写 `Auth`。CLI 在当前 Project `Instance` 中使用 project scope，因而保留 installed project plugin catalog；它
不能改用只包含 built-in hooks 的 global scope。

每次 OAuth authorize 先从 method-level `credentialProvider` 得到静态 credential target，为其建立/读取持久化
Auth generation，并由 `ProviderOAuthFlowStore` 在任何 loopback server、browser open 或 device-code request 之前持久化
exact flow occurrence。pending executor 自身持有 Provider-wide renewable owner；同 source 或 target 的另一授权/refresh
在其存活期间得到 typed 409，不能替换 executor 或让其资源失去结算路径。plugin executor 创建成功后才以 `flowID`
绑定；callback 必须携带该 exact `flowID` 和 owner，不存在按 provider/scope 查找 current flow 的后备路径。
同一进程再次 authorize 遇到 durable conflict 时，仅在 provider/credential target、scope、method、inputs digest、
Auth generation 和有效 owner 全部一致时返回同一个 executor/flowID。pending code/auto 可以继续；已经开始的 auto
callback 由 executor 持有单一 completion Promise，重入观察同一次 exchange。code exchange、外部进程 owner 和
终态不能重放。`cancel` 携带 exact flowID/method/scope，只能通过 failPending 原子结算 pending；exchange 先赢得
claim 时仍返回 typed 409。已终态取消可幂等回收 executor。CLI/Overlay 取消 code prompt 时必须调用 cancel；
Overlay 打开外部页面失败时也须回收 pending，不能静默遗留续租。
Overlay 每个交互式认证动作捕获一次 ApiAuthority，贯穿 method 选择、prompt、execute、authorize、callback 与 cancel；
打开下一 dialog 或消费 dialog 回答前复核原 token，不能在 await 后借用新连接发送旧输入。
上述 Overlay cancel 义务只在原 ApiAuthority 仍有效时通过原 flowID/method/scope 执行。原连接退休后，
客户端返回本地 ApiAuthorityChangedError，不通过新连接或旧凭据快照重放 cancel，也不能宣称原服务已经物理取消。
失联 pending 继续由既有 durable owner、Project disposal 与下述五分钟绝对期限结算；此客户端修复没有实际验证其终态或期限。
原请求 accepted、committed_with_residue、transport failure 等真实结果仍保留原 private outcome；退休只停止旧界面反馈，
不能把已接受事实改称失败或自动重试到新连接。exchange/credential_ready 保持其原有独立终态协议。
`pending` authorization 的有效 lease 为进程 lease 与 `timeCreated + PENDING_AUTHORIZATION_TIMEOUT_MS` 的较早者；
总期限为五分钟，续租只能维持存活证明，不能延长该期限。所有 admission、claim、renewal 和 recovery 使用同一
`ownerLeaseExpiresAt` 定义。后台 renewal observer 或后续 admission/callback 将到期 occurrence 结算为 `failed`，
同 scope 新授权先回收已到期 executor；迟到的 preparation result 必须重新验证 owner 并在失效时释放。
此期限只约束 pending 阶段；已 claim 的 exchange/credential_ready 和 runtime refresh 保持各自的可续租事务契约。
method/scope mismatch、settled、generation replacement 和 executor 丢失均使用 typed refusal。
Project `Instance` 释放时，Provider auth state 先停止 owner renewal，再把仍属该 exact owner 的 pending occurrence 结算为
`failed` 并释放 plugin executor；loopback listener 等 process-local 资源由 OAuth result 的 `dispose` 生命周期统一回收。
同一 executor 的并发清理共享一条 disposal Promise，失败后才允许后续重试；清理旧 settled executor 在新 durable
occurrence 和新 plugin side effect 之前完成。pending owner 过期后的结算与资源回收会在瞬态文件锁或 disposer 故障后重试。
新授权前的清理只处理终态 executor；`pending`、`exchanging` 和 `credential_ready` 仍由当前 owner 持有。
新请求必须先由同一 durable admission 返回 live-owner conflict，不能在被拒绝前释放旧 callback 的 listener 或其他资源。
code method 缺少 code 时返回 typed refusal 且不 claim/settle flow，因此调用者可携带 code 完成同一 occurrence。

内置 OpenAI、GitHub Copilot 和 xAI device callback 由 `ManagedOAuthDeviceAuthorization` 持有五分钟上限；有效的
provider expiry 可缩短期限。poll、token exchange 的 fetch/body read 和等待共享同一 AbortSignal，期限到达或
executor disposal 会中止操作，callback rejection 进入现有 exchange failure 结算。成功 callback 释放 timer。
Overlay authorize/callback 请求仍使用现有有限请求超时；观察端超时不等于服务端 flow 已结算。
浏览器 callback lease 的同一期限覆盖回调数据到达后的网络操作，直到 consumer 在 finally 中调用 `complete()`。
timeout、supersession 和 disposal 以原错误中止同一 AbortSignal。OpenAI、xAI、Snowflake 的浏览器 token exchange
使用 claimed owner 的 signal；GitLab 保持在 ProviderAuth claim 后交换 token，使用 callback lease 的 signal。
DigitalOcean 路由发现同时受 lease signal 与原有十秒请求期限约束。callback 返回 credential 前检查 signal。
上述三个内置 device 方法的初始授权码请求使用同一五分钟策略的 AbortSignal.timeout，覆盖 fetch 和响应体读取；
准备失败进入现有 pending failure 结算。该请求期限与返回 executor 后的 callback 期限分别计时，durable pending 总期限仍然适用。
插件网络取消契约仍不覆盖任意 preparation 的主动取消、其他 preparation、runtime refresh 或任意外部插件。

callback 在调用 token endpoint 前核对 authorize 时绑定的 `expectedCredentialGeneration`。远端调用前 occurrence 从
`pending` 进入 `exchanging`，返回 credential 后先写 `credential_ready`、credential digest 和预铸的 output generation，
再以 compare-and-swap 提交 `auth.json`，只有该 generation 的 credential commit 成功后才能进入 `consumed`。
普通 API/CLI writer、remove 后的 tombstone 以及值相同但 generation 不同的 ABA 都会赢过陈旧 exchange。
owner 过期时，已落盘 credential 的 generation 与 digest 同时相符才收敛为 `consumed`；否则进入
`exchange_uncertain`。Project、global 和 runtime refresh 共用 Provider ID fence，因为 `auth.json` 是 data-root-global。
credential alias 是 OAuth method 的静态声明，因此 source 与 target 在任何 plugin side effect 前共同参与 admission。
Flow store 是 admission/phase/terminal fact；PKCE callback closure 仍是 process-local live capability，restart 后不可伪造恢复。
pending/exchange renewal 遇到 thrown file-lock 或 I/O observation 时继续重试，只有 store 返回 exact owner 已不存在才视为
owner loss。journal 的 `error` 只写阶段化固定诊断，不持久化 plugin、token endpoint 或任意 exception message；这些文本可能
含 `refresh_token`、`access_token`、client secret 或响应 body，不能依赖通用日志 redactor 后落盘。

运行期 OAuth refresh 通过 `PluginInput.credentials.refresh` 进入同一 exchange owner；OpenAI account usage 也复用该
primitive。plugin 不获得完整 SDK client，只获得受管 credential 能力和 Provider header 装饰所需的窄只读 Session facts，
不能通过公开 transport 或反射在 token endpoint 返回后自行写 credential。
并发 refresh 等待 live owner 并返回其已提交 credential；过期且无法由 digest 证明已提交的 refresh 拒绝自动 replay，
refresh closure 的网络/协议异常同样视为远端结果不确定；该 fence 在其 expected Auth generation 仍是当前代时不按
24 小时 terminal retention 淘汰，只有显式 credential generation 前进后才能回收。非网络 API credential metadata 只允许
`PluginInput.credentials.updateApiMetadata` 对 observed API key 做 compare-and-update，不能发布 OAuth token 或恢复陈旧 key。

`authorize` 是 total OAuth-only contract：未知 Provider、未知 method index 和 API method 误入分别返回具名的
`ProviderAuthProviderNotFound`、`ProviderAuthMethodNotFound` 和
`ProviderAuthMethodAuthorizationTypeMismatch`，成功则总是返回非空 `ProviderAuthAuthorization`，不存在 undefined
成功响应。普通 `ProviderAuth*` 具名拒绝在 HTTP 边界映射为 400；live exchange owner 冲突明确映射为 409，
而不是泄漏为通用 500。authorize 在创建 occurrence 前读取 generation，因此 malformed、schema-invalid 或不可读取的
saved Auth authority 与 callback 一样投影 typed `AuthReadError` 503；Project/global OpenAPI 都必须声明该响应。

## Provider 故障隔离

- Provider/config 管理与修复路由只需要 project identity，不得先运行完整 `InstanceBootstrap`。失效模型或其他 runtime bootstrap 输入不能阻塞读取 catalog/Auth/config、保存 key、刷新模型或修复 config；Task/runtime 路由仍严格执行完整 bootstrap。
- Provider state 是同一个 canonical catalog/config/Auth 的部分成功投影，并携带结构化 issues。catalog 读取、插件 catalog、单个 Provider model projection、Auth store、plugin auth loader 和 custom loader 各自拥有错误边界；单个 Provider 阶段失败只移除该 connected projection，不得清空其他 Provider 或吞掉错误。
- Auth 持久化读取以 typed `Auth.ReadError` 区分合法缺失与 `io`、`malformed_json`、`invalid_credential`。只有缺失的 `auth.json` 表示空 authority；已经存在但不可观察或损坏的 authority 必须让 project-effective Config fail closed，不能把 declared well-known organization layer静默替换为合法本地配置。直接 Config/Auth consumers收到严格的安全 503，不公开凭据路径、credential key、原始 API URL、parser input 或 token。Provider catalog 的现有结构化 `issues` 是唯一允许的部分成功投影：它只报告一次共享 `auth.read` 根因，插件阶段因同一 typed cause 失败时不得重复放大。Global Config 本身不枚举 Auth，仍可独立读取；需要 saved Auth 的 global Provider 操作遵守同一 typed failure。
- 显式刷新 durable writer 的成功与后续 cache invalidation 分开报告。cache invalidation 的问题必须作为 issue 返回，不能把已经成功的 catalog/model 写入改写成不相关的顶层 HTTP 400。
- Auth 写入/删除的 durable commit 与后续 Provider/Agent cache invalidation 分开报告；cache issue 不能把已成功保存或删除的 key 改写成失败。
- Overlay 的 catalog、Auth method 和 global config 请求独立 settle、独立校验、独立提交；失败 owner 保留旧值并显示 resource-tagged 错误，成功 sibling 必须立即可用。禁止 `Promise.all` 让单个请求拒绝阻止全部 Provider 数据落库。

`models.dev` 的模型级 `experimental` 是可选对象，不是布尔开关。当前唯一合法结构是
`{ modes: Record<string, { cost?: { input, output, cache_read?, cache_write?, reasoning?, input_audio?, output_audio? }, provider: { body, headers? } }> }`。
基础、长上下文和实验模式成本复用同一组数值字段，保留音频与推理价格；实验模式仍严格拒绝未知字段及错误类型。
普通读取与显式刷新复用同一个严格 Zod schema；历史布尔结构、未知字段或不完整 mode 都直接失败，刷新失败时不得改写现有 catalog。

## 设置页数据所有权

Provider 设置页直接展示无需凭据的“刷新模型目录”，通过原 catalog writer 更新全部 Provider 和模型声明。
更多菜单中的 OpenCorvus 专用实时刷新复用 canonical `apiKeyConfigured`：明确未配置时展开原 Provider 密钥配置区，
未知时等待目录可读，已配置时进入原 live writer。该专用入口不是所有 Provider 的通用模型刷新。

目录请求使用 Installation 的唯一 HTTP product/version User-Agent，channel/client 放入独立 comment；
保持真实产品身份和同一远端 URL，不以更换身份或备用目录绕过网络错误。

- `config` 与 `channel` 属于基础配置 owner，并在同一 owner 内原子提交。
- `provider` 与 `provider/auth` 是 Provider 设置面的两个独立只读资源；每个成功响应独立提交，失败资源保留旧值并进入同一 Provider diagnostics 列表。
- Provider 表单配置明确提交（200或typed committed receipt）后，不论是否填写 Key，都通过原 loadProviderInfo 观察当前目录。普通保存和行内 Key 保存共享原串行后续结算：Auth成功才清理配置凭据覆盖，任一后续拒绝不阻断独立目录观察。设置面板的读回复用当前读取进度，保留目录时明示其来源。凭据状态仍只来自目录 owner，不能从表单或提交事实补成true/false。
- 全局服务商设置的配置错误来自当前配置 reader 的诊断，目录和认证资源问题由同一服务商读取反馈呈现。原位重试重新结算这些资源问题；独立的写入或后续异常仍保留原始阶段和操作反馈。
- 无活动目录时，Provider 设置读取全局 config/catalog/auth methods 并写入全局 config/Auth；内置 Provider subscription/API auth 通过 `/global/providers/**` 的显式控制面执行，不创建或读取 Project `Instance`。Overlay 不再提供 Agent Models 设置面；Composer 是当前新建草稿或当前 Task / Chat / Work / Mission 根 Session 模型的唯一前端投影。切换持久化会话时，它通过根 Session Config 重新加载该会话自己的有效模型。显式选择写回当前根 Session（如果存在）。Overlay settings 的 `lastSelectedModel` 和 `lastSelectedVariant` 分别保存新草稿的模型和推理变体偏好。应用重开与空白新对话均读取这两项，浏览已有会话不改写偏好。空白草稿首次提交前不创建 Project 或 Session，也不改写全局模型配置。Chat、Work、Task 创建或跟进请求按当前投影传递可选模型，只有显式选择且与目标模型兼容的变体才随请求发送。后端保留 top-level 与 `agent.<id>.model` 配置和解析能力，供非 Overlay 调用方使用。
- 准备输入时，固定角色、投影工作者、唤醒和任务根各自从同一次读取取得模型、变体和角色配置。显式模型只适用于本次输入。固定角色继续按会话角色、会话顶层、项目角色、项目顶层的顺序选择。准备期间写入的新配置从下一次准备生效。
- 斜杠命令用选定助手时读取的配置校验模板执行所需的模型，命令声明优先于这次请求的模型。会话终端沿用选择身份时读取的配置，为同一条用户输入与助手回执记录同一模型。
- Projected scheduler 的每个新物理 Turn 从当前 Task 根 Session overlay 解析模型。已打开的 Task-root Assistant 后续 Provider step 使用该 Assistant 持久记录的精确模型；首次用于该物理 Turn 的顶层和固定角色模型选择字段保持到该 Turn 结束，目录继续校验实际应用的其他当前配置和工具定义。之后的模型选择对新物理 Turn 生效。Orchestrator 子 Session 的历史 User Turn 不能覆盖根 Session。公开 Task 跟进若显式提交模型，接受回执记录该输入，并同根配置及 ingress 原子接受；重放保持原接收事实。Projected worker 仍使用不可变 worker Turn runtime model，普通 Session 仍使用最新可见 User Turn 的显式模型。
- `config/prompt` 属于 Prompt owner，独立校验和提交。
- Settings 可并发刷新三个 owner，但任一 owner 失败只能阻止该 owner 的提交；错误仍必须显式上抛并进入通知面，不能清空或阻断其他已成功 owner。模型选择面只消费 Provider owner 的 canonical catalog。

## 新增 Provider 三条路径

### 上游 OpenCode Provider/API 同步边界

- `provider/bundled.ts` 是 bundled SDK（Software Development Kit，软件开发工具包）唯一注册表，
  覆盖 Bedrock/Mantle、Anthropic、Azure、Google Generative AI、Google Vertex、Vertex Anthropic、
  OpenAI、OpenAI-compatible、OpenRouter、xAI、Mistral、Groq、DeepInfra、Cerebras、Cohere、
  Vercel AI Gateway、Together、Perplexity、Vercel、Alibaba、GitLab、GitHub Copilot 和 Venice。
- `plugin/openai/codex.ts`、`plugin/github-copilot/**`、`plugin/digitalocean.ts`、
  `plugin/snowflake-cortex.ts`、`plugin/xai.ts`、`plugin/cloudflare.ts` 和 `plugin/azure.ts` 来源固定为
  上游 OpenCode `46db28b` 对齐基线。Copilot 按端点声明选择 Chat、Responses 或 Messages，读取 `cache_read_price`。Google AI Plan 独立走 Interactions 与用户配额端点。包名、客户端调用形态和产品 header
  只做 OpenCorvus 适配。上游的静默模型目录、持久化、浏览器启动和 transport fallback 不保留。
- Auth 的 `metadata` / `enterpriseUrl`、声明式 prompt `when`、Provider model projection 通过
  `@opencorvus-ai/plugin` 契约、`auth.json` 和 `Provider.buildState()` 单路流转；CLI、Server、Overlay
  不另存订阅状态。
- Google Vertex 明确投影 `GOOGLE_VERTEX_PROJECT` / `GOOGLE_VERTEX_LOCATION`，ADC 使用
  `cloud-platform` scope；Vertex Anthropic 的 `eu` / `us` 使用 regional endpoint。
- Hexin 仍由本地 canonical catalog、显式 refresh、profile、budget、sticky header 与 request
  transform 拥有；上游同步不得扫描、覆盖或替换这些 owner。

### Path 1 — OpenAI 兼容（零代码）

```jsonc
// config.provider 配置 api URL + env API Key
{ "provider": { "my-oai-compat": { "api": "https://...", "env": ["MY_KEY"] } } }
```

自动使用 `@ai-sdk/openai-compatible`。

### Path 2 — 有 Vercel AI SDK 包（一行代码）

在 `bundled.ts` 加映射：

```ts
"@ai-sdk/new-provider": createNewProvider
```

自动参数适配。

### Path 3 — 特殊行为（vendor.ts）

```ts
CUSTOM_LOADERS["new-provider"] = {
  getModel,
  options, // 区域路由 / 认证流 / API 切换
}
```

**所有路径**：models.dev 或 `config.provider` 定义模型元数据 + capabilities + cost。

## 与 Agent 架构的集成原则

Composer prediction is an opt-in, tool-free, single-response helper. Its
source is a settled Chat or Work reply and the current thread's bounded,
redacted evidence. The helper streams through the normal provider and records
usage under `prediction`. Its request has its own cancellation and deadline.
It cannot publish a Session execution error, replace the active conversation
prefix, charge a continuous goal or execute a tool. Only a complete validated
response may supply the optional draft preview.

1. **所有生产调用使用 `llm/api.ts` 的 `streamText`** — 不直接 import AI SDK 原始实现，统计和 tool-call repair 都由共享 wrapper 拥有
2. **session/llm.ts 复用 `ProviderLLM.wrapModel()` + `baseHeaders()`** — session 特有逻辑留在 session 层
3. **每个 Agent 通过 config 独立选模型** — Orchestrator 可用 Claude，Eval 可用 GPT
4. **新增 provider 只改 `provider/`** — agent 代码零变更

Session processor 通过统一流式调用的 `prepareStep` 在每个 Provider 请求前提交步骤快照与 `step-start`。SDK 只有在该异步准备成功后才能调用 Provider 和执行其工具；步骤消费者只观察 `start-step`，不重复创建事实。所有 Mission、Task Orchestrator 和 Worker 共用此顺序。步骤准备失败或取消会中止请求，重试清理由原 attempt 的持久化记录负责。不能用吞掉回调异常的 telemetry hook 代替该数据完整性边界。

会话将工具声明交给 SDK 7，实际调用由 SessionProcessor 管理。`model-call-end` 只表示本次模型调用的结束事件。除前导只读工具的提前执行外，工具须等模型流正常结束后再执行。验证写入后断流时，先正常完成产生工具调用的流，在下一次携带真实工具回执的请求中验证持久写入并中断。HTTP 成功响应正文的物理读取错误由 SDK 包装在 `APICallError.cause` 中，统一 LLMActivity 分类器在保留明确 HTTP/Host/取消优先级后沿该 typed cause 分类，并终止循环 cause。只有原有可重试类别能进入同一 attempt cleanup；未知/语义错误仍按明确终态结算，已开始工具执行的 attempt 继续由原保护拒绝重放。

The shared stream wrapper corrects unavailable tool names using the tools supplied
with that call. A trimmed exact match wins. A case-insensitive match must be unique.
Ambiguous names retain the original lookup error. Input validation errors always
belong to the tool that received the call.

Tool failure classification follows the actual streamed validation fact: within
one processor attempt, `tool-call.invalid === true` identifies the exact call
whose subsequent `tool-error` is `tool-input-invalid`. The SDK stringifies that
error at the latter boundary. When the rejected input has structured validation
issues, the processor records those issues as the diagnostic. The full submitted
arguments remain in the tool input. Other errors retain their original message.
The `dynamic` flag alone identifies runtime Tool
typing and also accompanies valid MCP executions that throw; those failures
are `tool-execution`. This call-scoped observation expires with its attempt and
does not alter execution, retry, settlement or historical persisted failures.

An interrupted Bash or run_script call replays its original cancellation as
one error result with the same call identity. When that Tool Part has recorded
output, the result includes the bounded, redacted preview marked as partial.
The model receives the last committed observation, which cannot prove that the
operation completed. Ordinary failures keep their error text. The observation
budget estimates the same error text used by provider replay.

实际 SDK Tool execute 入口在 consumer 事件之前建立精确 call 的暂停所有权，并保持同步值、PromiseLike 和直接 AsyncIterable 的原返回契约。只有真实执行器已武装的固定 deadline/有界物理 cleanup 对象，经 SessionLoop 内部 typed observer 与同一 Tool progress 写者提交后，才可有限延长该 call 的暂停观察；无治理 Promise/普通 metadata/保留期不能关闭 guard。实际执行结束与晚到结果交接重新适用有限观察，外部取消仍以原 signal/cause 传播。普通 Catalog、Scoped 定义和直接 Scoped MCP 调用将 caller signal 传入同一既有 MCP 请求/Task恢复函数；取消查询不被宣称为远端 Task 已停止。进程 CLI 退出也不被宣称为 Docker daemon 中的外部工作已停止。

拒绝重放的 `ProcessorUnsafeRetryError` 保留真实 `Error.cause` 链中的名称、消息与自身字符串 code，并在循环引用处留下明确标记。落入现有 Message 错误文案前使用共享 Provider 脱敏规则，避免 SDK 外层通用文案遮掉连接重置等物理原因。该诊断文本不改变重试资格、attempt 边界或已执行 Tool 的持久事实；没有新增错误协议或独立故障状态。

Provider 流式正文 TextPart 的 `time.start` 是该 Part 实际接受 `text-start` 时记录的时间；前缀持久化、正常 `text-end` 与中止闭合都保留这个值，只在实际完成时追加 `time.end`。正常结束时点仍位于前缀队列等待和 `experimental.text.complete` 插件完成之后。重试成功 Part 使用自身尝试的开始事实，不继承失败尝试的时间。持久 Part 和 `PartUpdated` 事件使用同一组数值，没有估算、界面计时来源、历史回填或第二组时钟。用户/控制正文的可选时间定义保持原契约。

Model input modality is classified by the common util media type implementation:
type/subtype are case-insensitive and representation parameters do not change the
image/audio/video/PDF modality. Message projection, ProviderTransform, image preparation,
the agent runner and ACP use that implementation. Original attachment MIME and bytes
remain authoritative; prepared model file parts use the MIME returned by the same
preparation that produced their bytes. User and tool attachments select declared images
before considering text readability, so SVG stays readable XML while model image inputs
use the existing image codec, crop and pixel-budget pipeline. A declared local SVG image
link follows byte materialization. Existing model capabilities and verified provider
adapter sets still determine actual transport support; audio/video support is not expanded.

Model image preparation applies the same EXIF (Exchangeable image file format)
orientation as attachment previews, including mirror transforms. Panel order,
dimensions and pixel limits refer to the upright image. Margin trimming applies
only to pure white margins on fully opaque images and preserves thin rules and
colored edge bands. A single non-opaque sample preserves the full canvas before
resizing or splitting it into panels. Selected image regions keep their entire
frame regardless of opacity. Originals retain their exact bytes and metadata.
When trimming a typed user image or a directly supplied file, the adjacent
note identifies the upright original dimensions and the zero-based, half-open
source rectangle represented by the final encoded image. The mapping uses
the actual dimensions after resizing, as it does for tool results.

For a stored binary user file, the adjacent note or decode diagnostic identifies
the original file occurrence with its `attachment:<partID>/file/0` read/write
locator. The locator comes from the current Part, outside the pixel cache.
Reading a stored ZIP attachment lists its central directory as numbered data.
The same locator with a one-based `zipMember` selects a readable text member
for a single or batch read. Text cursors apply to the selected entry. The
original attachment remains the verified source and revision owner. Its
source symbol identifies the entry number and path, without assigning a
member's line numbers to the archive itself. The tool and desktop preview
share the bounded, cancellable reader and preserve member order. Reading
does not extract files to the workspace.
The agent runner preserves the original inputs. Each request selects the
transport using the current model. Images and PDF documents can carry bytes.
When bytes cannot be sent, an in-place reference explains the limitation and
keeps even a file-only user turn addressable. Compaction file records preserve
the locator alongside the content URL. Repeated transfers of identical bytes
retain distinct occurrences. Manual uploads keep their index numbering and
presentation.

For upright, unprofiled 8-bit sRGB inputs in a supported format within the
single-image pixel budget, preparation can establish the full bounds from
a complete decode. An opaque non-white pixel on each outer edge rules out a
pure-white margin. Such images can reuse their original bytes before any
required resizing or panel extraction. Only the image codec performs crops.
Temporary decoded pixels stay outside the prepared-image cache.

When an upright image in a supported format needs neither margin removal
nor conversion and its size requires a new view, the final resize or panel
operations decode the original directly. A full-size intermediate encoding
is unnecessary. An input sent unchanged still requires a full decode.
Failure to decode any panel makes the whole image unavailable to that
request. Only a complete set of views can enter the preparation cache.

Color JPEGs that start with full chroma resolution (4:4:4 or 4:4:4:4)
keep full color sampling when encoded for the model. The original decoded
metadata determines sampling for crops, rotations, resizes and every panel.
JPEG compression remains lossy. Grayscale and subsampled sources retain
their existing encoding policy.

WebP transformations preserve the encoding mode of the decoded frame.
After cropping, orientation correction, resizing or panel extraction, a
lossless WebP frame is encoded losslessly to preserve the transformed
colors. Lossy WebP inputs retain the existing lossy encoding policy.
The image bitstream identifies the mode even in an extended container
with metadata, transparency or an animation frame header.

Model-bound images use the decoded pixel format even when a filename or declared
media type differs. An undecodable image contributes a file-specific diagnostic
to that input or tool result. Its peers keep their original order. Replaying a
damaged image must leave the rest of the conversation usable. Attachment store
verification, data URL validation and model input limits keep their own errors.

Each projection registers the selected image occurrences before reading
canonical bytes and metadata together. In history replay, typed user images
and completed tool results share verified reads per project, canonical address
and declared media type across both roles. Direct provider file conversion
shares reads across messages within one call and processes each message as
its own group. Only repeated canonical images enter the projection's verified
original cache, capped at 64 entries and 32 MiB. Each new projection verifies
the originals again. Identical prepared buffers share a Base64 string within
that projection. Live tool calls share reads only within their own result.

History replay groups independent typed user files and completed results in
transcript order, up to three attachments at a time. A larger result keeps
its own batch. Each group settles before the next starts. A verification
failure cancels sibling waits and the earliest substantive failure in input
order owns the error. Assembly preserves interleaved text, file positions,
labels, source notes and protocol metadata regardless of completion order.
Manually indexed files retain their index presentation.

Within one tool result or direct input message, a separate limit bounds
new originals from byte allocation through preparation of their final
payloads. Its width is the larger of the three-item replay window and
the per-batch decoder limit. Inline inputs enter before Base64 decoding.
A canonical reader first waits for the file lock without taking a slot.
If the slot is busy, it drops the lock, waits for a slot and reacquires
the lock before reading any metadata or bytes. Only verification holds
the file lock. Shared reads use one slot. Encoded results and the bounded
cache of repeated originals have independent lifetimes. Tool images are
grouped by verified media type and content, with full-frame diagnostics
taking precedence across distinct addresses. First occurrence determines
the transport position even when a later image finishes earlier.

New model image preparations acquire a batch permit and then a process permit
before opening the decoder. The process limit is the smaller of available
parallelism and ten. A batch can hold up to half that limit, rounded up.
The request's batch signal identifies the batch. The physical owner's signal
governs cancellation, including in both first-in, first-out queues. A long
image holds its permits through its last panel. Cache hits and readers joining
the same preparation use no additional permits. Verification of originals,
final message encoding, and unrelated visual comparison workers retain their
own lifetimes.

History replay, title preparation, and direct provider file inputs pass
the owning request's cancellation signal to attachment reads, including
lock waits. Compaction observes both the turn and its control lease while
pricing the retained tail and projecting the source. Each reader of shared image work
can withdraw independently with its original stop reason. Other readers keep their
own waits. The last withdrawal retires the active entry immediately, signals the
physical owner, and waits for the current native operation to settle. Image preparation
checks cancellation between decode, margin and opacity checks, conversion, resizing
and individual panels. Inline images use their caller's signal directly. An immediate
retry starts a separate computation. Only successful current results enter the cache.
An unrecoverable attachment failure also withdraws pending lock waits in
the same projection, live result or direct file batch. Nested readers
share the batch signal. After they settle, the earliest actual failure in
input order takes precedence over withdrawals caused by the batch itself.
Per-image decode diagnostics remain local to the affected image.

After verifying the original, typed user files, direct provider files and
tool attachments share a process-local cache of prepared images. Its key
includes the project-scoped content address, media type, preparation mode
(single image, ordinary tool image or full frame) and effective size limits.
Filenames and decode diagnostics are bound to each caller after
shared preparation. At most 64 entries can be
resident, sharing a 32 MiB budget for prepared image bytes. Oldest unused
results are evicted first when the budget is exceeded. While retaining
a newly prepared result, a projection skips resident results whose
project-scoped originals it still has to verify. Queued reads count until
verification finishes. If the remaining entries cannot free enough room
for both limits, the new result is delivered without evicting any of them.
This preference is local to the inserting projection and changes neither
cache identity nor verification. Concurrent callers
share preparation while a key is resident. A failed preparation or a single
result larger than the entire budget is discarded from the cache.
Original files, model capabilities, ordering and inline inputs retain their
own validation and transport semantics.

An explicit read region, a coordinate grid and a difference heatmap retain
their entire canvas, including white space. Direct inspection results and
their recorded positions in script output use this same full-frame mode.
If an ordinary read and a diagnostic share one image in the same result,
the full frame supplies the shared image. An independent ordinary read
retains its usual margin handling. Frame preservation still allows the
required resizing and overlapping panels.

For tool results with typed image support, a prepared image with aspect ratio
at least 4:1 that would shrink by a factor of two or more is delivered in
overlapping panels along its long axis. At most four panels are generated.
Each respects the same per-image pixel and dimension limits. The result
reports the reading direction and overlap. All panels of one file stay
adjacent in the original attachment order, count toward the media budget
individually and share one cache entry subject to the combined byte limit.
Single-image interfaces and stored originals retain their existing shape.
Each prepared tool image reports the upright source width and height before
white-margin trimming. Crops and panels map zero-based, half-open horizontal
and vertical source intervals to actual encoded dimensions in reading order.
For a region returned by a tool the source here is the returned bitmap.
For results with multiple attachments or one prepared or canonical image, the projection pairs each supported
image's original one-based tool attachment position with the corresponding
one-based image range, or marks it unavailable. File and text blocks do not
advance the image counter. Canonical source references distinguish same-name
files and let later tools reuse a single original. The mapping is derived for each result after preparation, outside the
reusable pixel cache.

For a persisted tool image, replay and the compaction attachment list also
identify the exact occurrence by its history read/write locator. A returned
crop pairs its region locator with the original's locator. They use the
current tool Part and the recorded input position, even when earlier text
inputs delivered no media or multiple crops share one transmitted image.
Unmatched outputs use their recorded result position. Inline images and
live results without a committed Part retain their existing references.

For each image region returned by `run_script`, the image label includes
the same measured selection as a direct read, even when the script returns
only a count. The receipt identifies the upright original dimensions, pixel
origin and extent, returned size and, for a sampled point, exact red, green,
blue and alpha (RGBA) values. The binding uses the recorded attachment slot
and source, with the canonical original for live output and the original's
history locator for replay. Occurrences keep separate receipts when they
share transmitted pixels. Direct reads retain their own receipt.

If the model cannot accept images or the adapter cannot send typed tool
images, each verified image is marked as reference only. Its attachment
position, filename, available locators and measured script selection stay
with the existing file evidence and transport reason. This representation
requires no pixel preparation and assigns no transmitted image number.
The verified content digest appears once, in the canonical image address
when that address contains it, or as a separate field for inline images.

Binary batch headers, inspection reports and script snapshot paths in
compaction bind historical attachment inputs to each recorded original.
A canonical resource path can change projects only when its complete stored
filename matches the recorded source. The execution ledger counts reads by
the executed path and shows the latest reusable address. A single whole
image delivered as media uses its result position. A saved original without
media uses its input position. Workspace paths, original call arguments,
script text and stored receipts retain their execution-time values.

When continuing from a copied compaction checkpoint, complete attachment
locators in its continuation text use the unique local Part identified by
the preceding copied history. Uploads bind to user file Parts and tool
references bind to assistant Tool Parts. The role and position stay fixed. The stored
summary, user messages, and original tool records retain their original text.
Projection uses the current session snapshot without reading an ancestor.
Subsequent compaction reads its memory excerpt from that same projection.
Explicit session memory reads still return the literal stored summary.
Full archive import records the local Part IDs of complete attachment references
in checkpoint text metadata (`opencorvusRolloutAttachmentsV1`). Reimport
composes those bindings with the new allocation. Imported messages retain
their execution identity. Continuation uses the same occurrence checks as a fork.
Attachment resolution still requires a visible occurrence in the active project.

Tool-result text attachments pass the verified complete MIME declaration to the
common util text decoder used by attachment preview and ACP replay. A Unicode BOM
selects encoding first, then the declared charset, then the UTF-8 default. Inline
data URLs retain their complete MIME parameters for identity validation. Both inline
and persisted attachments retain their integrity checks and 200000-byte decode budget.
A budget cut emits only complete characters in that encoding followed by the existing
truncation notice; complete input preserves BOM content and normal malformed-input
replacement behavior. An unsupported charset raises TextDecodingError with its actual
label. The independent webfetch/Bash UTF-8 prefix policies remain unchanged.
The complete stored attachment and its identity remain authoritative for replay.

## 相关文档

- [17-code-work-agent-platform.md](17-code-work-agent-platform.md) — 哪些 agent 消费 Provider
- [04-extensions.md](04-extensions.md) — Provider 与 Expert Squad/Plugin/MCP/ACP 的独立关系

An admitted `active_prefix_snapshot` may include a version 1
`project_memory_range` derived from the exact, uniquely located injected
text in `system0`. It holds the window key, start and length in 16-bit Unicode
Transformation Format (UTF-16) code units. Zero length represents a known
empty section. An older snapshot
retains its original compaction semantics. The next eligible admission
automatically adds the index even for identical prefix text. A missing,
ambiguous, replaced or out-of-bounds section requires fresh assembly.
Only the indexed text can be reused under the
[Project memory contract](project-memory.md). Compaction may reuse a prefix
with a nonempty indexed memory section only when the current memory window
matches the recorded key. Otherwise it prices and sends the independent
transcript. Tool definitions, permissions and the other system blocks are
assembled from the current request.

The Codex Responses transport uses the frozen `ProviderRequestContext` bound to the individual fetch options object. Session headers identify the conversation. The first successful `x-codex-turn-state` value is local to the account, API model, Session, executing agent and triggering input occurrence. A retry or tool continuation may reuse it within that turn. A client error invalidates only the state it actually sent. Late responses cannot write to a replacement entry. Requests without a known account and matching caller context run independently. The bounded map lives in the credential loader and starts empty after restart. Prompt caching has its own prefix and accounting rules.

Physical stream error provenance: session.error retains optional streamRequest containing the actual requestID, agentID, providerID, catalog modelID and apiModelID for LLM.stream errors. Session channel/agent routing remains derived from the persisted Session and is separate from the physical caller. Non-stream processor, command and preparation errors retain their existing failure-occurrence or Session authority and do not invent a stream request. Worker and Orchestrator collectors match the Session and, when physical provenance exists, the executing agent identity. Auxiliary errors remain persisted/replayable and cannot become another agent's stream-failure evidence merely because both use the same Session. This diagnostic contract does not itself provide a visible helper transcript or UI attribution acceptance.

Task Board processIncidents preserve the same optional streamRequest identity from each persisted session_stream error. The Board and Session event contracts reuse the single StreamRequestIdentity schema; a Board read does not replace physical caller identity with Session routing or synthesize it for older/non-stream incidents. Debug UI formatting is a separate consumer of this contract.

The processor's existing fullStream consumer observes each actual yielded event before its caller hook, then the original handler and abort fence. Bounded scalar counters separate received event types, handler acceptance, heartbeat eligibility and actual semantic run.bump calls; delta lengths are UTF-16 code units, not bytes or semantic progress. The existing Task AgentTrace writer records an immediate abort snapshot with its current waiting phase and a separate consumer-settled snapshot. Neither snapshot proves physical Response settlement. Trace observation failures are isolated from execution, and unhandled events log only a fixed normalized type category.

The text-only helper collector returns final text only after the consumed attempt finishes with a last `finish-step` reason of `stop`. A missing or incomplete step fails the result after the stream settles. This applies to automatic titles, Project memory decisions, Git commit subjects and compaction segments including merges. Already streamed deltas retain their original delivery and retry policy. Compaction errors carry the owning assistant identity. The main conversation processor handles its own tool steps.

Agent execution and recovered child results share the same final-message classification. A filtered or unrecognized finish with partial text settles the original input and remains visible in history. It cannot supply a successful handoff. Explicit provider errors take precedence over the finish reason. The Agent Client Protocol projects a refusal for filtering and a token limit for truncation when there is no separate failure.

The real logical activity ID and zero-based attempt are explicitly carried through the existing immutable Provider request context. SessionProcessor also supplies its actual assistant Message ID; the processor consumption Trace contract requires that ID. Title and Memory Organizer forward their existing collectLLMText run identity inside each attempt without inventing an assistant Message. Exact Response-reader observation and logical attempt consumption share their actual caller reference without claiming independent SDK counts for every physical request. Direct helpers without a formal request/activity identity retain the explicit unknown boundary; the VCS helper is outside this projection change. Non-Task consumption has no invented Task trace. Reader ownership, semantic policy, retry cleanup, physical joins and deadlines remain with their existing owners; transport bytes and diagnostic counters never renew semantic liveness.

At the same abort/consumer-settled Trace boundaries, current-attempt pending Tool drafts may contribute a bounded aggregate JSON structure observation. It reads only that attempt's tracked pending raw strings, parses each original string with native JSON.parse and discards values immediately; Trace retains fixed state/type counts and UTF-16 lengths. A complete object is not a schema-valid or executable Tool call. Syntax errors do not establish incompleteness or string position. Total parsed source UTF-16 code units are bounded by half the existing single configured Trace event-byte budget; over-budget drafts remain unobserved_size_limit and execution is unchanged. Disabled/non-Task Trace does not perform this work. Actual outgoing Tool declarations separately project fixed schema shape from the already parsed request body; absent strict/nullability facts remain unknown, with no schema or argument bodies retained.

Activity retries, message errors and transport diagnostics use `transportErrorFacts` for transient socket codes. A recognized own data property identifies a transport failure independently of localized error text. Explicit cancellation, host faults, typed provider packets, HTTP failures and certificate verification retain their existing classification priority.

Typed Provider stream error events use the shared transport decoder for nested and flat error payloads. Current SDK StreamProviderError instances are recognized through their SDK marker and projected once in ProviderError from explicit type/code/message metadata, retaining original data only as structurally redacted diagnostic evidence. They reach the same Message conversion before generic Error handling. Message stores a readable APIError message plus structurally redacted responseBody; a stream event does not invent an HTTP status. The declared server_is_overloaded protocol code has transient retryability; that flag alone never authorizes replay. The activity owner grants provider_overload only with an explicit current-attempt replayUnsafe=false observation, using its existing bounded retry, backoff, deadline, cancellation and unique-terminal mechanism. Start/start-step/error frames are startup or control; every other consumed frame, including source/file/raw/unknown frames, marks the attempt replay-unsafe before external hooks. Actual SDK Tool execution marks the same fact before it starts, independently of delayed consumer events. This attempt-local monotonic fact does not emit a heartbeat, modify semantic liveness, or persist another state source. It resets with the actual next attempt; unknown safety, consumed output, other semantic errors and NonReplayable zero budgets retain their terminal contracts. Existing Tool-execution refusal, Task causal-Part retention and restart interruption settlement remain authoritative. Context overflow retains its dedicated classification. Conversation consumers project one message's summary and optional diagnostic body together; historic raw structured errors use the same decoder without rewriting persisted messages.
SDK TypeValidationError wrappers pass their original value to that same decoder
when its SDK marker is valid. Typed Provider error packets remain readable even
when their event metadata fails SDK validation. Other value validation retains
the ordinary Unknown error contract. SDK validation noise does not replace the
Provider message or its structurally redacted diagnostic packet; stored historic
Unknown strings remain original evidence.

Within the existing OpenAI-family Tool schema projection, a reference-free schema
can express an object-tree `const` as an equivalent closed property tree. The
constant node may contain its object type and ordinary schema annotations, but
no other constraints. Every object key remains required, additional properties
are false, and scalar leaves retain their exact type and constant, including real
nulls; empty objects are closed. Arrays and composite enums retain their original
declarations. Reference or scope keywords at actual schema positions keep all
original literal locations, since references can target data below `const`.
Business keys inside literal data do not become schema instructions. Optional
null placeholders still use the existing original-root materialization, and
canonical Tool/StructuredOutput validation remains authoritative. This changes
only the Provider expression of that proven subset, with no alternate Tool ABI,
execution path, persistent format or claim of arbitrary Provider schema support.

`ProviderDiscovery` (`src/provider/discovery.ts`) owns local credential, CLI and
loopback runtime discovery for project (`/provider/discovery/**`), global
(`/global/providers/discovery/**`) and `opencorvus auth scan` consumers. Probes
never spawn interactive login shells or contact non-loopback endpoints; shell
profiles, `.env` files and Windows `HKCU\Environment` are read statically with
bounded timeouts. Discovery reports expose only non-secret source metadata,
model counts/IDs and irreversible domain-separated SHA-256 fingerprints — never
raw or partially masked secrets. Each allowed Provider resolves to one canonical
item ordered `ready` > `activatable` > `auth_required` > `installed_inactive`,
where `ready` requires runnable models in the active scope's `Provider.catalog`.
External CLI credentials, unloaded environment keys and loopback runtimes
(Ollama, LM Studio, filtering out embedding-only models) commit only on explicit
operator activation into `auth.json` and/or global `opencorvus.jsonc` without
dirtying project Git worktrees; dismissed fingerprints persist under cross-process
lock in `provider-discovery-state.json`.


Single-source Thinking-Mode Chain-of-Thought (CoT) and tool-call signature continuity (`src/session/processor.ts`, `src/session/message.ts`, `src/provider/vendor-messages.ts`): `SessionProcessor.process` executes exactly one provider step per invocation (Phase 1 pure streaming, Phase 2 `ToolPipeline` batch execution), while `AgentLoop` owns multi-step continuation exclusively over persisted SQLite messages projected by `Message.toModelMessages` (no duplicate inline multi-step loop or shadow wire serializer). `Message.toModelProjection` / `convertToModelMessages` projects persisted `reasoning` parts (including `providerMetadata` such as Anthropic cryptographic `signature`), `text` parts, and `tool-call` / `tool-result` `providerMetadata` (such as Google Gemini `thoughtSignature`) in deterministic canonical order, guaranteeing both Thinking-Mode protocol validity (DeepSeek `reasoning_content` on every tool-calling assistant turn, Anthropic `thinking` + `signature` before `tool_use`, Gemini `thoughtSignature`) and 100% byte-for-byte KV-cache prefix identity across steps and restarts. Every `SessionProcessor` step binds its `stepKey` to the freshly allocated `step-start` Part ID so retained-assistant multi-step runs (such as Task-root assistants) never collide cross-step tool calls into same-step burst counts. `interleavedReasoning` in `vendor-messages.ts` extracts `reasoning_content` / `reasoning_details` for models declaring `interleaved` (including `interleaved: true` on `@ai-sdk/openai-compatible`) whenever reasoning parts, existing reasoning metadata, or tool calls are present, without injecting empty reasoning fields onto plain text-only assistant messages. When `SessionCompaction` uses a separate prefix, it calls `LLM.prepareSystem` once. That function calls `assembleRequestSystemPrompt` from `src/session/prompt-assembler.ts` and applies the plugin system-prompt transformation. Compaction budgets the resulting prompt and passes it to `SessionProcessor.process` with `systemPrecomposed: true`, so the streamed request uses the same prompt.

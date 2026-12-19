# Platform Bug #13 超长对话水合与交互性能

## Recall

- 用户要求根治 93 小时任务在打开、切换、滚动和服务端推送后卡顿，解决 Task 与 Mission 会话水合超时。用户提供的尾页 80 条实测分别为 13.83 和 13.88 兆字节，5,252 条消息、609 轮、1,561 条产物、311 个快照。活动占 7.605 兆字节，任务看板产物占 4.13 兆字节，两条 Mission 回执各重复约 7 兆字节。线上各类活动占比、同步阻塞中各函数的耗时未知，避免对运行中的实验施压。
- 约束为保护两个实验端口和实验目录、保护已有工作区差异、不执行提交推送和回退、不再委托、不操作用户进程。以隔离项目做正向后端测试和真实可见桌面截图复核，禁止界面自动化测试。无委托反馈。
- 已读根规则、工作区脚本、数据架构 02、控制架构 03、面板 07 和 07-panel-reactivity 的消息、活动、历史窗口、连接快照及交付契约，12 月 11 日任务加载卡死、12 月 12 日对话计数记录。全仓检索 turnArtifacts、turn-artifacts、declaredOutputs、compileBoard、executionProjection、latestConversationAgentActivityByExecution、agentView、activity 共享投影及历史决策。
- 已追踪两个路由、会话视图、消息和工具存储、执行身份、工作看板、产物版本与目录、事件存储、模型定义、生成脚本以及前端服务、看板、卡片树、成员状态、会话主列表、成员刻度、交付面板、变更摘要和检查器。命令行、专家团演进脚本、任务控制检查和需求验收也消费相关契约。聚焦用例覆盖消息活动、轮次归属、执行投影、声明输出、看板和连接快照。

## 根因与影响面

1. 尾页仅限制消息。任务看板先读全部产物，再逐字段截断、序列化反序列化和计算版本。单字段上限无法约束键数、历史数量与构建观察引用。客户端看板刷新还对代理对象逐字段序列化。控制脚本确实读取派发和决策载荷，不能直接删除控制看板的业务信息。文件变更需要构建观察的差异元数据及原始文件序号。
2. taskExecutionProjectionForTask 按描述符读输入，并对每个轮次调用持久身份读取，重复读取会话、输入与描述符。活动查询已按 64 个作用域分批，但同一会话会重复扫描回复并和作用域交叉匹配，随后还原所有选中工具。共享活动上限 24 条仅按轮次生效，递归截断仍能携带多层大对象。执行投影含历史事件，成员视图再次给每轮携带活动。进度卡按物理会话只展示最新轮。
3. Mission 按通知读取投递、结算和任务，再对每条结算完整解析、复制同一个目录和资源声明，已有 Promise 复用只省去重复读目录。任务结算循环反复扫描目录，逐条精确读取引擎产物。两类清单路由在翻页和终态刷新还会重读所有消息与工具。快照资源清单也具有独立来源，不能用引擎产物数推断是否有文件。
4. 主消息列表已有 virtua 虚拟化。成员刻度为每轮构建提示组件，逐行扫描同级身份、悬停查找索引，水合循环重复遍历成员。交付面板和徽标遍历全部资源。文件详情已有版本定位与字节分块读取。问题属于读取和渲染链路，未观察到调度、恢复或终态错误，不变更调度语义、持久格式、数据库结构、模型请求、版本和发布。

## 实施与契约

- 共享看板事实构造，按用途选择列。对话首屏与刷新仅传最近的产物定位元数据、文件变更所需观察摘要、有限轮次和完整停止边界。运营看板继续服务控制和历史诊断。执行身份按集合读取并复用原有校验。成员窗口覆盖当前消息、最新轮次和仍在执行的成员，保留真实父链，历史随页可达。限制持久活动读取范围及共享预览预算，原始消息保持不变。事件重放在查询时过滤窗口外数据并保持序列游标。
- 初始与刷新清单只传真实消息、任务、状态与交付范围。批量解析通知因果关系，保留停止原因和最后可见回复归属。详情按任务一次读取验证目录，按任务结算区间或 Mission 子任务范围分配，文件仍走 artifact-read。前端按展开或打开交付面板加载，项目与选择隔离，展示加载、错误、重试和空态。处理翻页、实时刷新、重复结算和命令行调用。避免依赖隐含旧字段和双写。
- 复用主列表虚拟化能力限制成员行挂载，消除逐轮查找与全量字符串比较。同步接口生成物、双语参考和当前架构。

## 验收

- 数百轮、千条大对象的隔离真实路由，验证尾页、执行当前状态及历史、响应体积显著小于原始载荷、身份和按需精确读取。目标为此数据集轻量看板低于 1 兆字节、单条活动预览有界、两条重复回执清单低于 4 千字节。记录实际数据，不能据此外推线上延时。
- 跑聚焦后端正向用例、生成软件开发工具包与接口文档，执行 `bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bunx turbo run typecheck`。隔离开发服务可见页面人工查看、交互后再截图。结束核查工作区，报告未验项与精确文件清单给主 agent。

### 补充调查

复用成员会话的查询计数用例实测一轮 9 次、两轮 11 次。调用栈指向 genome-repo.ts 的 getPointerSync。ProjectedWorkerIdentitySchema 只验证适配器和接口版本，却经 RuntimeTemplateRegistry.get 构造完整提示词并触发全局和项目读取。全仓核验 corePromptSeed 消费点后，将稳定身份字段提取为同一注册表的纯读取，完整运行模板仍按原上下文构造，避免改变项目钉住的提示词语义。

### 真实页面复核与补充范围

隔离服务 17463 打开第 609 轮，展开交付记录并进入 Track A report 后，检查器错误详情为 ReferenceError，构建文件 main-DvVZmuvj.js 第 621 行 31228 列。查阅对应构建片段和完整 ArtifactContentRenderer，可见 officeSource 的同步计算先调用 filename()，其常量在后面才初始化。所有带 bytes 的内容均受影响，将文件名访问器移到首次使用前。首屏还可见只有结构化记录时重复显示空文件说明，交付记录和文件展开会一次挂载所有行。统一按页展示三处长列表，保留精确定位及下载。真实事件回放样本另暴露了 task.infrastructure.failed 以产物身份作 causation_id，核对 engine/persist、mailbox、agent-coordination 和协议字段后按非空因果标识声明。

## 第二轮交互延迟与按需读取

### Recall

用户要求接续已提交的 0dcc22f76，深查分页、懒加载、虚拟化、渲染帧率、切换和高频服务端推送（Server-Sent Events，SSE），在 1440×900 可见桌面浏览器以超过 600 轮、1,500 产物、长 Markdown 和工具输出复核。记录切换、翻页、跳转、交付报告、流式滚动点击、长任务和帧间隔的前后实测。当前工作区有其他开发任务，特别是语言资源和自进化文件。禁止动双臂实验和用户窗口、运行界面自动化测试、提交推送或再委托。仅使用独立临时运行根和浏览器，结束关闭。未委托。

复读数据与面板响应式架构、首轮记录、工作区状态、构建及生成脚本。全仓检索 ConversationHistoryQuery、TaskConversationSessionPage、conversation/session、loadConversationSessionHistory、subagentConversationPath、loadConversationSearchSnapshot、createConversationSearch、buildSubagentConversationItems、replaceCardTreeOrder、publishedCardTreeVersion、PartDelta、Virtualizer 和 IntersectionObserver。阅读主会话、消息卡与分组、子会话、执行刻度、阅读锚点、滚动控制器、文件变更、交付列表、检查器、搜索、Markdown 解析与图片、消息事件写入、看板调度和服务端读路径，核对现有历史、归属、重连、回滚与投影测试。导出和完整控制查询有独立消费者，必须保持其业务含义。

### 影响面与方案

- 旧主列表已经虚拟化，但每侧额外固定 1,280 像素，在内容版本和活动变化时排序全部卡片。滚动事件逐次扫描阅读锚点，翻页在网络请求前采样、提交后才固定旧节点，用户在请求期间继续滚动会使锚点过期。改用结构依赖和标识索引，限制预挂载，合并几何读取并在实际提交时保持可见项。真实焦点和主动定位仍拥有挂载权。
- 成员刻度能虚拟化，定位缺失目标却下载该成员全部消息。任务成员面板也读全量，独立会话请求 2,000 条，随后投影成一个大卡。搜索打开即拉整份导出或完整 transcript，再逐次对全部消息折叠大小写。统一时间与标识游标，历史搜索和成员按页读取，保留真实作者、可见来源、重连序列、主动定位、截断与跨项目边界。检查执行窗口、成员网格及任务侧栏。变更文件明细已有虚拟化，另检查摘要展开、交付目录与正文的实际读边界。
- 卡片折叠已用 Show，Markdown 已有独立工作线程和完成缓存。当前缓冲项仍会启动渲染和资源加载。将开销大的正文绑定到视口，保留测量高度和导航锚点。流式树与活动使用独立定时器，按帧合并最新完整值，保留终态前冲刷、取消、事件归属和任务选择隔离。看板已有防抖，依据实际请求判断重复来源。
- 不改调度、队列、凭据、数据库或模型协议。性能基线与回归以独立开发运行时和相同输入为准，使用可见页面交互、被动测量与人工查看截图，不写页面断言。检查后端聚焦正向契约、界面构建、全仓类型、文档和架构索引，必要时再生成接口。实际耗时和未覆盖处在复核后填入。

### 第二轮实测发现与契约补充

- 浏览器主线程采样指向 tree-writer 的 cardIsRenderedReachable。一次读取所有成员会为每个成员再深搜全部根卡和子卡。原先两条 50 毫秒定时器又各自触发响应式更新，滚动控制器的 contentChanged 同步读取布局。改为结构变化才重建可达集合，消息归属按成员消息标识索引，树和活动共享帧调度，保留终态前写入顺序。删除只给旧刻度全量读取服务的 loadConversationSessionHistory、loadConversationHistoryUntilCard 及递归归属检查，定位和恢复使用真实消息到卡片的映射。
- 中间版本点击未加载刻度出现连续翻页。旧层级延迟提交时，新卡还不能从根到达，按发生轮次附着目标会丢失。调整到层级提交后合并，并在已抵达目标输入时停止。首次隔离样本的通知缺少邮箱摘要，且使用了不存在的专家团版本。用已安装的动态专家团版本和完整通知重建隔离样本，基线与复测都从该库复制。
- 原来每页单独读取所有结算回执，再重绑已展示卡片。历史页现在带本页 turnArtifacts。任务按实际消息、Mission 按本页相关通知的完整回复归属解析，保留跨页最后一条可见回复语义。合并前读取当前卡片回执，提交后按消息重新绑定。实时结算沿用归属校验的刷新。详情加 message_ids 限定本次展开的任务结算，项目交付按 32 条回执分组、同一子任务复用目录，终端完整目录读仍使用同一路径。文件正文继续按定位符分块读取。
- 滚动、搜索和成员请求每页 48 条。明确跳转到主列表远处目标时采用服务端默认 160 条一页。历史省略游标读最新页，指定时仍校验时间、顺序键和标识，单会话搜索用 scope=session。搜索结果与数量以当前页为单位，翻页保留查询，只保存向前返回需要的游标。成员的旧页只读持久记录，首页保留实时序列、重连与撤销语义。搜索按页对原文折叠大小写，下载保留完整导出。成员网格每项至多 8 人，成员列表、交付清单、检查器资源和任务抽屉每页 32 行，变更文件超过 32 行启用虚拟化，缓冲降到 3 行。
- 主列表两侧保留一个估计卡高。重型正文、附件和工具详情按可见区域挂载，长 Markdown 保留分块位置，代码进入视口后交给同一个工作线程高亮。文档大纲继续持有完整标题。锚点按原始块序号定位，避免把未挂载的代码、段落误计入已挂载的顺序。屏幕外资源只保留占位，仍有焦点或选区的内容除外。

### 再次采样和验收环境

主线程再次采样时，变更文件来源的 treeInputs 既出现在摘要中，也出现在同一个标签徽标的多处读取中。文本变化发布 visibleVersion 时，每处都复制所有卡片、会话消息和工具事实。改为在消息事实变化时共享计算工具及补丁来源，每个会话的排序和位置索引在一次归并中只计算一次。状态栏不再为显示增量重新复制和排序消息标识。纯前插时由 virtua 迁移高度，避免把原来末尾长报告的尺寸应用到另一行。手动翻页的成员列表在打开时揭示所选项，成员实时合并后游标随保留窗口前移。

本机通过 Bun 开发命令入口启动隔离服务，浏览器访问 `http://localhost:17643/ui/`。用 Node.js 启动有界面的 Chromium 159.0.8154.6，1440×900。独立项目 609 轮、1,220 条原始消息、1,561 条约 12 千字节日志、1 份结构化报告，最后一轮额外输入长 40,283 字符的 Markdown、150 个代码块及 288,000 字节工具输出。服务内调用 Session.updatePartDelta 逐次发布 2,100 次真实完整值更新，发送间隔请求 14 毫秒，受 Windows 定时器和运行负载影响，以下按开始结束实时时间计。没有访问双臂实验、调用真实模型或运行界面自动化测试。

可见窗口按截图逐项操作。被动 PerformanceObserver 收集 longtask 及 click 的 Event Timing。点击和滚轮近似延迟从浏览器事件时间戳到下一次 requestAnimationFrame 后的零延时任务，以毫秒表示，包含事件排队，不能视作显示器硬件呈现时间。浏览器 click 事件时长另列。每项取首次输入后 2 秒，主线程长任务阈值 50 毫秒，帧间隔超过 25 毫秒时按 60 赫兹计入估算掉帧数，非合成器硬件统计。每个动作各一次，记录具体样本，不能外推分位数。并行变更使新版侧栏多出 Evolution 区域，按实际标题选择同一任务。中间复核观察到开发服务在启动时固定静态文件，最终复测在构建完成后启动服务并核对实际入口。

### 跨页定位的追加修正

任务切换实际由 services/task.ts 传 tail_limit=8，和独立水合测试的 80 不同。执行刻度覆盖最近 80 轮，点击居前的刻度可能超出已读范围。中间构建用同样的 48 条滚动窗口连续请求 3 页才找到目标。调整为明确跳转复用服务端默认 160 条有界页，普通上滚保持每页 48 条。中间构建还观察到顶部第 463 轮在初次校正后随高度回报上移约 38 像素。继续使用虚拟列表的测量缓存，固定同一真实消息，复用滚动控制器的输入修订号，在既有帧预算内连续三帧稳定即释放。任何新输入、选择切换或主动导航立即停止校正。

### 最终可见窗口实测

前项为首轮修复基线，后项为本轮构建。服务实际入口与最终构建均为 `main-B4Ez_AE2.js`。样本选择 Reading notes 后点击 Track A，向上滚到顶部，点击执行轨靠前刻度，继续向上翻页，回到第 609 轮展开交付，点击 Track A report，流式写入期间关闭检查器、滚至底部。基线流式发送持续 71.442 秒，最终 81.262 秒，分别约 29.4 与 25.8 次每秒。两组机器并行负载和有效发送速率不同。表中首帧是输入到下一次绘制附近的近似值，另列浏览器事件时长。掉帧和长任务均为同一个 2 秒采样窗口，帧间隔仅计超过 25 毫秒的间隔。

| 动作 | 近似首帧毫秒 | 点击事件毫秒 | 长任务数 | 最长任务毫秒 | 估算掉帧 | 最大帧间隔毫秒 |
|---|---|---|---|---|---|---|
| 切换任务 | 58 → 65 | 64 → 104 | 3 → 4 | 106 → 112 | 41 → 22 | 150 → 150 |
| 首次上滚翻页 | 295 → 207 | — | 12 → 5 | 183 → 103 | 58 → 29 | 317 → 150 |
| 点击成员刻度 | 103 → 18 | 72 → 48 | 3 → 5 | 107 → 189 | 17 → 43 | 117 → 267 |
| 再次上滚翻页 | 58 → 147 | — | 5 → 3 | 404 → 159 | 44 → 20 | 467 → 200 |
| 打开报告 | 245 → 132 | 304 → 208 | 2 → 1 | 202 → 109 | 19 → 9 | 234 → 117 |
| 流式时关闭检查器 | 116 → 64 | 136 → 88 | 5 → 0 | 82 → 0 | 41 → 2 | 117 → 50 |
| 流式时滚至底部 | 185 → 85 | — | 14 → 2 | 105 → 53 | 77 → 7 | 133 → 50 |

- 浏览器资源计时显示基线切换时主请求从输入后 363 毫秒开始，耗时 396 毫秒。最终分别为 928 和 634 毫秒，随后仍有后台事件回放。首屏已显示报告末尾时输入区还在加载，回放完成后可输入。第一次翻页请求耗时 96 → 1,488 毫秒，第二次 136 → 289 毫秒。首帧不能代表整次读取完成。不能据此宣称切换和所有翻页都提速。
- 刻度处在不同的已加载范围。基线首次翻页已加载 160 条，跳转没有再请求。本轮首次翻页只加载 48 条，点击后用一次默认历史页在 290 毫秒内返回，见到第 532 轮附近，未再整段下载成员会话。点击首帧更早，后续批量合并仍有长任务。大规模读取的网络方差、远距离跳转和深页合并仍值得继续测量。
- 人工查看完整截图，末尾有第 148 至 150 节和代码，报告树中 payload.result 显示 Track A observations。搜索第一页 48 条，第二页保留 Review round 580 查询，选中后定位到原文。流式期间向上读历史时可见第 455 至 458 轮，前插早期和稳定后第 455 轮位置一致。极限滚轮大跳初帧曾短暂看到 Rendering 占位和局部留白，随后正常显示第 479 轮，无持续白屏。浏览器记录的页面异常和控制台错误均为 0。没有进行像素差异断言，不能以这些截图保证每个中间帧都无空白。
- 局限包括搜索按当前页统计，任务详情按回执选取，单个 Mission 子任务的验证目录仍作为一个整体读取，变更文件按已有来源读取分组元数据再虚拟化，未引入文件目录级服务端游标。实测数据是大量日志和一份报告，没有另建 1,500 份真实可下载交付或 1,500 个实际变更文件的样本。没有复测在线 93 小时实验。实际使用的全部临时服务已通过其自身关闭路由退出，可见浏览器已关闭。

### 截图和计时记录

 - [base-inspector.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/base-inspector.jpg)
 - [base-switch.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/base-switch.jpg)
 - [base-page.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/base-page.jpg)
 - [base-stream.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/base-stream.jpg)
 - [checked-switch.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-switch.jpg)
 - [checked-history.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-history.jpg)
 - [checked-rail.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-rail.jpg)
 - [checked-page.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-page.jpg)
 - [checked-inspector.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-inspector.jpg)
 - [checked-stream.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-stream.jpg)
 - [checked-search.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-search.jpg)
 - [checked-anchor-early.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-anchor-early.jpg)
 - [checked-anchor-settled.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-anchor-settled.jpg)
 - [metrics.json](../../artifacts/2026-12-19-ultra-long-conversation-ui/metrics.json)
 - [checked-prepend-start.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-prepend-start.jpg)
 - [checked-prepend-end.jpg](../../artifacts/2026-12-19-ultra-long-conversation-ui/checked-prepend-end.jpg)

### 第二轮检查与交付范围

根目录执行 `bun run --cwd packages/sdk/js build`、`bun run docs:api`、`bun run api:routes-check`、`bun run docs:check`、`bun run check:architecture-index`、`bun run --cwd packages/overlay build:vite`、`bunx turbo run typecheck` 均通过。最终箭头所指版本界面构建耗时 4 分 42 秒，包含依赖注解、模块指令和包大小警告。类型检查 8/8，路由 6 项规则覆盖 38 个文件，文档检查使用并行工作区的 434 个操作与 27 组，架构索引覆盖 21 份文档。

在 `packages/opencorvus` 执行以下命令。第一次运行前五个文件通过 23 项。追加回执分页和两个实时读取文件后，7 文件运行中 25 项通过，609 轮用例在并行构建时超过了自身 120 秒限时。单独按原限时复跑同一文件 2 项通过，609 轮用例 82.063 秒，含建库和造数，首请求 11,352 毫秒、496,843 字节。这是 26 个不同用例分次通过，无单轮 26 项全绿记录。

```sh
bun test --timeout 120000 ./test/server/ultra-long-conversation.test.ts ./test/task-rewind-fact.test.ts ./test/mission-message-origin-projection.test.ts ./test/server/session-conversation-history.test.ts ./test/orchestrator/conversation-turn-declared-outputs.test.ts
bun test --timeout 240000 ./test/server/ultra-long-conversation.test.ts ./test/task-rewind-fact.test.ts ./test/mission-message-origin-projection.test.ts ./test/server/session-conversation-history.test.ts ./test/orchestrator/conversation-turn-declared-outputs.test.ts ./test/inspect-task-live-observation.test.ts ./test/orchestrator-mission-root-message-read.test.ts
bun test --timeout 120000 ./test/server/ultra-long-conversation.test.ts
```

在 `packages/overlay` 执行传输、历史游标、消息身份和文件证据归并用例，36 项通过，97 条断言。没有运行界面自动化测试。

```sh
bun test ./test/conversation-snapshot-read.test.ts ./test/conversation-history-path.test.ts ./test/conversation-transcript.test.ts ./test/tool-update-composition.test.ts
```

以下为本轮代码和文档范围，另含上列截图及计时文件。`WorkLedger.tsx` 仅含任务子行展开、聚焦与分页，三个接口生成文件仅含会话历史、任务成员页、回执与详情查询。同期增加的浏览器接口、双语参考页的浏览器操作和 SidebarEvolution 属于并行工作，复核请按差异块区分。未执行提交或推送。

```text
packages/opencorvus/src/conversation/history-window.ts
packages/opencorvus/src/conversation/turn-artifacts.ts
packages/opencorvus/src/engine/model.ts
packages/opencorvus/src/protocol/store.ts
packages/opencorvus/src/server/routes/orchestrator.ts
packages/opencorvus/src/server/routes/session.ts
packages/opencorvus/test/server/ultra-long-conversation.test.ts
packages/overlay/src/components/CardParts.tsx
packages/overlay/src/components/Conversation.tsx
packages/overlay/src/components/ConversationAgentRail.tsx
packages/overlay/src/components/ConversationArtifactInspector.tsx
packages/overlay/src/components/ConversationArtifactSummary.tsx
packages/overlay/src/components/ConversationPages.tsx
packages/overlay/src/components/ConversationSearchDialog.tsx
packages/overlay/src/components/ConversationTurnArtifactSummary.tsx
packages/overlay/src/components/DeliveryRows.tsx
packages/overlay/src/components/FileChangesView.tsx
packages/overlay/src/components/FloatingStatusHud.tsx
packages/overlay/src/components/InlineToolPart.tsx
packages/overlay/src/components/MarkdownDocumentImages.tsx
packages/overlay/src/components/ProjectDeliveries.tsx
packages/overlay/src/components/SubagentConversationPanel.tsx
packages/overlay/src/components/TextPart.tsx
packages/overlay/src/components/ViewportContent.tsx
packages/overlay/src/components/WorkLedger.tsx
packages/overlay/src/components/text-part-model.ts
packages/overlay/src/services/conversation-artifact.ts
packages/overlay/src/services/conversation-deltas.ts
packages/overlay/src/services/conversation-history-path.ts
packages/overlay/src/services/conversation-search.ts
packages/overlay/src/services/conversation-snapshot.ts
packages/overlay/src/services/conversation.ts
packages/overlay/src/services/markdown-render.ts
packages/overlay/src/services/markdown-render.worker.ts
packages/overlay/src/services/subagent-conversation.ts
packages/overlay/src/services/tree-writer.ts
packages/overlay/src/store/conversation-agents.ts
packages/overlay/src/utils/conversation-reading-anchor.ts
packages/overlay/src/utils/dom-utils.ts
packages/overlay/src/utils/file-change-summary.ts
packages/overlay/src/utils/subagent-presentation.ts
packages/overlay/test/conversation-snapshot-read.test.ts
packages/sdk/js/src/gen/sdk.gen.ts
packages/sdk/js/src/gen/types.gen.ts
packages/sdk/openapi.json
specs/current/architecture/07-panel-reactivity.md
specs/records/2026-12/2026-12-19-ultra-long-conversation-ui-hydration-perf.md
```

# 05 — Unified Config

> 对应代码：`src/config/schema.ts` · `src/config/config.ts` · `src/engine/config.ts` ·
> `packages/overlay/src/store/` · `src/panel/capability.ts`
> `src/panel/capability.ts` 声明面板能力，`action-ids.ts` 定义操作标识。
> `task-query.ts` 与 `artifact-query.ts` 分别负责查询任务与产物。参见 [03-control.md](03-control.md)。

## 统一设计 — 三层分离

每个关注点**有且仅有一个真值源**，不重复、不跨层同步。

### Layer 1: Config.Info — 项目配置（唯一权威源）

`src/config/schema.ts` 定义 `Info` 校验规则及其输出类型。`src/config/public.ts` 重新导出 `Info`，
`src/config/config.ts` 通过 `Config` 命名空间公开 `Config.Info`。

- **存储**：`opencorvus.jsonc`，按声明的来源优先级合并。
- **验证**：`src/config/schema.ts` 导出的 Zod `Info`
- **接口**：`GET /config` · `PATCH /config`（JSON Merge Patch RFC 7396）· SSE `project.config.changed`

`GET /config` 使用同一份有效配置计算正文与执行组默认值。`PATCH /config` 成功时返回本次提交的有效配置。
项目与会话的 `PATCH /skill/mount` 在各自写入范围内用本次候选校验目标、生成挂载矩阵，提交成功后返回该矩阵。
后续写入只影响后续读取与运行时协调。项目原子读改写仍向需要物理文件声明的调用方交付本次提交的稀疏源层。

Project 配置调和发布唯一 `Config.Event.ProjectChanged`：`project.config.changed` 的
`properties` 是有效 `Config.Info`，外层保留实际 directory，进入同一公开 BusEvent union。
工作记录实时流只把这个事件的类型与项目目录作为配置读取提示。当前项目的面板通过
现有目录范围重新读取配置和频道目录，配置正文继续由原读取接口提供。
当工作记录流重新连通，持有已接受配置的当前范围使用同一读者核对断开期间的变化。
Session/Task 的 `config.changed` 则始终携带精确 `sessionID`，只刷新该 Session 的配置投影；
它不承载项目配置，也不靠缺字段猜测来源。两者均不改写持久历史或已有 Session 模型。

有效值按低到高合并：remote well-known、global、`OPENCORVUS_CONFIG` 自定义文件、project、独立
`OPENCORVUS_CONFIG_DIR` 资源配置、inline、managed。每个文件来源保留原稀疏声明和新鲜 revision
校验；global 配置文件只在 custom 之前合并一次。global 目录仍参与 command/plugin 等资源扫描和
原依赖安装，但资源扫描不会重新把 global 文件的值提升到 custom 之上；显式资源目录规范化后
等于 global 目录时同样只承担该资源职责。比较使用现有 `Filesystem.normalizeForCompare`，遵循
Windows 的大小写等价与 POSIX 的大小写语义；不另建目录身份或配置来源。project、独立资源、
inline 和 managed 的覆盖语义保持。

内联配置 `OPENCORVUS_CONFIG_CONTENT` 以项目目录为相对引用基准。运行中新增、替换或移除内联配置，
以及只更新其引用的文件或环境变量，都会在下次读取时重新解析生效层。内联配置与文件共用来源复核，
仅文件来源可以执行落盘迁移。

每次加载统一读取项目发现开关 `OPENCORVUS_DISABLE_PROJECT_CONFIG` 和显式目录
`OPENCORVUS_CONFIG_DIR`。运行配置、技能扫描目录和插件依赖使用同一项目代次。
首次发布及后续复用都核对这两项来源选择，以及凭据文件身份和各服务商的凭据代次。另一后端更改组织凭据后，下一次读取会重新解析远端组织配置。禁用项目发现后，显式目录与管理读取仍按各自归属生效。
技能扫描从同一次配置读取取得路径、地址及目录选择，按工作树边界查找当时存在的资源目录。
扫描期间切换显式目录时，下一次读取整体切换。即使配置加载后才创建
`.opencorvus/skill`，首次扫描也能发现原件。目录投影读取沿用配置自身的来源复核，
技能目录按实际发布版本、有效路径、地址和发现开关复核。角色能力与安装清单读取同一份目录，
安装来源随该目录或全局来源变更而更新。一次清单读取从同一份全局配置取得可管理的来源与策略，
项目里的技能路径不授予全局移除权限。远端快照的安装身份由验证过的发布记录决定，
包内附带的其他安装记录只作为内容保存。本地技能可提供明确的来源记录，
本地条目不能从全局网址的数量推断归属。安装、移除和写后复核使用同一个发布目录地址，
已有同义地址按作者原文保留，移除覆盖同一来源的全部写法。读取目录不会清空其他项目或全局的配置。

项目与全局写入保留配置的作者文本，通过读取使用的 JSONC 解析和引用展开生成实际候选。权限迁移、候选校验、
写入回执和运行态结算采用同一候选。对必须保留字面值的写入，持久事务在提交前校验对应字段的完整投影。
普通项目配置读取可以先返回已提交事实。需要实际运行态的入口在释放配置读取所有权后等待本项目现有的结算，
再取得可用于操作的当前配置。等待使用同一队列和错误事实。

**字段分组**（来源：`src/config/schema.ts` 的 `Info`）：

```
顶层：      $schema · logLevel · server · share · snapshot · watcher
           disabled_providers · enabled_providers · permission_mode
           provider · model · small_model · default_agent · agent · mcp ·
           browser · computer · formatter · auto_format_on_write · compaction · lsp · terminal
           channel · command · skills · plugin · prompt · instructions ·
           username · locale · prompt_profile · runtime_templates · expert_squads

assistant: activity{} · max_executor_groups
           activity 只拥有流式模型、真实 Tool progress 与 Provider execution 的无活动阈值；
           max_executor_groups 是 task 未显式覆盖时的并行 agent 上限；
           未配置时唯一 EngineConfig 默认值为 5。

experimental: auto_question · memory{} · mcp_timeout · openTelemetry
```

> 文档此前未列出的顶级 key：`$schema` / `logLevel` / `server` / `share` / `snapshot` / `watcher`（含 `watcher.ignore`） / `disabled_providers` / `enabled_providers` / `permission_mode` / `small_model` / `default_agent` / `lsp` / `terminal` —— 全部以 `config/schema.ts` 现状为准。

`skills` 和 `watcher` 拒绝未声明的键。服务商请求的空闲超时选项 `provider.*.options.timeout` 以毫秒计，默认值和最小正整数值均为 300000。服务商专用上限仍然生效，`false` 会禁用空闲超时。全局用户记忆预算为 100 至 4000 个估算词元，默认 1500。

历史配置中的 `small_model` 字段保留原值。模型选择、保存时的目录校验和移除服务商时的依赖报告共用 `config/model-references.ts` 的活跃引用清单，覆盖顶层模型、智能体、运行时模板、专家团成员运行时和命令。显式允许列表删至空时保留 `enabled_providers: []`。
>
> **Locale contract**：顶级 `locale: "en-US" | "zh-CN"` 是 operator-selected system language，用于 assistant replies 和 Prompt 语言策略。**这是行为类设置**（影响 LLM 回复语言 + SDK 透传），属 Layer 1，**不**属 Overlay UI 偏好的 `locale`（后者由当前 host 的 Overlay Settings 文档持久化，仅控制前端 UI 文案）。
>
> **Browser & Computer runtime contract**。原生 Browser Use 与 Computer Use 由顶层 `browser`（`BrowserUseConfigSchema`）与 `computer`（`ComputerUseConfigSchema`）配置。`browser.mode` 默认 `"isolated"`（干净配置，默认拦截回环和私网），支持显式切换 `"extension"`、`"remote_debugging"`、`"attached_chrome"` 或 `"cdp_endpoint"`，禁止跨模式静默降级。扩展安装接口默认将全局模式设为 `extension`，卸载时默认仅将该模式恢复为 `isolated`。可通过 `enableMode: false` 或 `resetMode: false` 保持原配置。操作员直接打开会话仍默认隔离。`OPENCORVUS_BROWSER_EXTENSION_STORE_URL` 提供可选的安全商店链接，未配置时状态返回空值。
>
> `computer.default_capture_scope` 默认 `"auto"`（窗口优先非抢占模式），OpenCorvus 随应用分发固定版本的 `@trycua/cua-driver` 并在 Host 进程内直连原生驱动，不依赖外部 VM、daemon、Python 或 `PATH` 可执行文件。配置加载器在合并每一源层前，将 `mcp.browser` / `mcp.computer` 的旧内置启动命令和无外部服务归属的禁用简写迁移为顶层 `browser.enabled` / `computer.enabled`，同层显式原生开关优先。其他同名本地或远程服务保留在 `mcp`，项目层的禁用简写作用于继承到的同名外部服务。只读快照仅投影迁移结果。显式保存时，在原文件写入锁内先将已识别的旧字段移至原生配置，再应用本次补丁并原子写入。清除开关即可恢复上层值。
>
> **已删除 schema 字段**：以下旧 schema 字段已删除，不再存在：
>
> - `assistant.spec{}` / `assistant.goal{}` / `assistant.planner{}` / `assistant.evaluator{}` /
>   the deleted acceptance-review assistant config field / `assistant.adaptive{}` — planner / acceptance review 整体下线，
>   spec/goal/adaptive 字段已删除。
> - `assistant.debug{}` — host-side prompt injection and stream-marker abort toggles are not config surfaces.
> - `assistant.requirements{}` / `assistant.architect{}` / `assistant.frontend_design{}` /
>   `assistant.intent_analysis{}` / `assistant.build{}` — 未被 runner 消费的 role `max_steps`
>   配置已删除；agent 行为来自 active projection、runtime template 与 adapter contract。
> - `assistant.acceptance_visual{}` — 只连接到不可达 score/LKG 回滚链，已随该链删除；
>   当前视觉验证使用显式 task-scoped evidence/threshold contracts。
> - `experimental.unattended` / `experimental.auto_permission` —— 仅剩 `experimental.auto_question`。

**关键原则**：此层决定「系统做什么」，跨设备/session/客户端一致。
行为类设置（如 `experimental.auto_question`）属于此层，**不属于 UI 偏好**。
`experimental.auto_question=true` 只授权未回答问题在固定期限后形成
`expired(origin=deadline)` 事实；它不代表操作员拒绝，也不能投影为
`rejected(origin=operator)` 或强制性失败。
期限在 Question Request 创建时写为绝对 `timeExpires`，并随
EngineInteraction 持久化；进程恢复复用同一 Request 创建时间与期限，不能重新计时。
编写栏更多操作中的「问题自动过期」仅展示和修改当前项目的 `experimental.auto_question`。
开启后新问题采用服务端期限（默认 5 分钟），关闭后新问题等待操作员回复。
已创建问题的期限不随开关切换而变化。
问题建立期间的基础设施失败形成 `abandoned(origin=infrastructure)` 物理清理事实，
不属于回答、操作员拒绝或期限失效中的任何一种业务结果。

### Project command environment

`Config.Info.local_environment` is the project-owned source for command environment
variables and setup source. Bash Tool and explicit Session shell commands consume
the same `LocalEnvironment.projectShellCommand` projection and final
`sanitizeShellEnvironment` merge. Explicit plugin and project values retain their
existing order above the host environment; execution guard values remain last.
Each layer reaches that merge separately, so JavaScript object insertion order
cannot promote an older case alias over a later project or execution-guard value.
Explicit Session shell commands pass the projected setup and command as native
program text. Bash and Zsh apply their startup lines before that program in the
same process, preserving multiline input and shell-defined aliases.

The project environment editor generates its merge patch from the opened draft
baseline and the edited values. Removing or renaming a variable explicitly
removes the original key. Untouched fields, including variables added by another
writer after the editor opened, are outside the submitted patch.
On a project environment conflict, the operator can explicitly merge the
latest settings into the open draft. Saved values win for conflicting fields,
including any fields that changed again during review. Independent edits and
deletions remain pending. The accepted read becomes the comparison baseline.
Merging issues no write. A subsequent explicit save compares against that
baseline, so later concurrent writes remain protected.
Environment-name identity follows the native platform: case-insensitive on
Windows and case-sensitive on POSIX. A later explicit spelling owns that name's
single child-environment entry; input objects and host process variables stay intact.

These product text pipes are consumed as UTF-8, so their shared projection defaults
`PYTHONIOENCODING` to `utf-8` and `WSL_UTF8` to `1` only when the respective value
was not supplied. Existing host, plugin, project or execution-guard encoding choices
remain explicit overrides. These configure Python standard streams and the Windows
WSL proxy's diagnostic encoding, rather than file-encoding modes, and do not change commands,
the interactive system terminal, or raw-byte Process interfaces. Both production
command entry points independently decode stdout and stderr across byte boundaries;
Session shell flushes those decoders after its original process/output settlement
and before its original persisted progress and terminal Tool result settle.
Both entry points share one shell output accumulator. Their nonempty terminal
Tool bodies serialize the same capture as separate stdout and stderr strings;
each stream retains its original text and line endings. Live progress and browser
startup observers retain the existing combined chunk projection and raw byte
coordinate. This does not imply a global ordering between the two pipes.
Background Bash snapshots use that same process handle's observed settlement:
commands that finish during the readiness window retain their actual exit and
historical PID with a settled receipt; only live snapshots publish a future lease
and stop instructions. Cancellation and an expired lease join the original
physical disposal before a terminal snapshot returns. This result text does not
create process ownership or drive Task, Mission or restart lifecycle state.

### Composer 下一句预测

`composer_predictions.enabled` 是可选布尔配置，省略时关闭。通用设置使用已选目录的项目配置，未选择目录时设置全局默认。请求时以服务端有效配置为准。预测使用刚刚完成回复的同一服务商和模型，当前配置切换后旧回复不再生成建议。开关不进入独立客户端偏好表。

### Layer 2: Overlay Preferences — 客户端 UI 偏好

Overlay 的配置投影按当前实际目录选择读取范围：项目读取 `/config?directory=…` 与项目 channel，
无项目工作区读取既有 `/global/config`，并清空项目 channel 投影。启动、New Chat、关闭/丢失项目及
重连通过同一配置 reader 刷新；Config 与 Provider reader 均绑定 API authority、目录和选择/目录轮次。
无项目的 Provider 读取把配置交给同一 reader，配置和诊断按该 reader 的当前读取独立发布，目录结算只发布目录与认证。
恢复后的延迟能力加载在当前归属内发起，子读取与最终投影沿该归属结算，不能把恢复前的项目错误发布到首页。
明确关闭项目与活动目录不可用的即时恢复在同一响应式提交中推进轮次、清除旧工作项和目录、发布全局范围。
离开项目后的全局配置刷新独立于导航完成；读取不能延迟新会话提交意图的发布。
项目、全局和 Session 配置 PATCH 使用既有 server-owned request settlement：传输默认读取期限不能
提前宣称一个仍在 canonical commit/runtime settlement 中的写入失败；当前 owner 才接收其最终投影。
当前项目或全局范围接受配置写入后，已在途的旧配置读取退役。较早的配置内容或诊断不能覆盖已保存投影，
仍归属当前项目的频道读取独立结算。随后发起的新配置读取可继续发布。全局写入只在目录为空的归属内发布到客户端。
如果写入期间已接受另一份完整配置或确认另一笔写入，原保存回执仍按其原合同返回。当前投影保留已接受值，
由同一范围的规范配置读取独立核对。项目频道继续由自身读取结算，原写入回执无需等待这次核对。
普通配置 GET 和代理诊断仍保留各自读取期限。此边界不改变配置写事务、权限策略或任务执行轮次。

项目本地环境写入仅用实际回执区分拒绝、已保存但运行态应用失败和未确认结果。未确认时保留草稿，
操作者可以通过现有项目配置 reader 核对当前已保存值；只比较该次提交涉及的字段及明确删除，
不用核对结果推断原请求身份，不重发写入。匹配时将读取接受的配置作为新基线；不同或读取失败保留草稿。

- **单一协议**：`OverlayPersistedSettings` 是唯一持久化文档结构。必填字段、可选字段、枚举、数值范围与非空约束由 `@opencorvus-ai/transport-protocol` 定义；部分文档和未知字段都是无效输入。
- **Browser host**：在本浏览器来源的 IndexedDB（Indexed Database，索引数据库）中保存单一完整文档。
- **Browser host 初始连接**：缺少持久文档时，`DEFAULT_SERVER` 以同源发布模块的 `/ui/assets/` 目录确定服务 origin 和部署前缀。网页路径可含任意层级，部署前缀也可含 `ui`。独立宿主使用共享环回默认，有完整持久文档时采用已保存的地址。
- **Tauri host**：在应用配置目录的 `overlay.jsonc` 中存放同一文档，写入使用同目录临时文件原子替换。
- **加载边界**：Browser 直接使用 TypeScript 严格 parser；Tauri 先用 Rust 的同构严格 schema 拒绝未知或无效字段，返回 Overlay 后再经过 TypeScript parser。文档不存在时，由 TypeScript `DEFAULT_SETTINGS` 唯一提供默认值。
- **地址读取与使用**：完整偏好文档的结构读取和 server base 的运行资格分开。历史文档中的非空非法地址仍原样可读并完成 settings hydration，供 Network 修正；不会悄悄覆盖为默认服务器。保存与 API/资源目标构造共享唯一运行态 URL parser，先解析 base 再拼接相对路径，保留其 authority、HTTP(S) 路径前缀、IPv6 与编码路径。query、fragment（含空分隔符）和嵌入 user-info 都被明确拒绝；认证仍由独立 username/password 字段拥有。离线但合法的地址允许保存，不以健康探测作为准入条件。ServerBaseUrlError 的五个原因是 malformed、unsupported_protocol、query、fragment、user_info；不携带原始 URL 或包含它的 cause。原生 String IPC 使用同名原因与安全消息。保存值及历史 projectComposerIntents 的 server 身份不被运行态 URL 序列化重写。
- **保存事务**：客户端偏好写入复用每页的 `saveSettings` 串行队列。当前动作到队列头时提供文档快照及实际修改字段。浏览器宿主在单个读写事务中将这些字段合入最新持久文档，再返回完整的确认值。不同标签修改不同字段可各自保留。连接地址和认证同组保存，工作区恢复字段与当前持久连接的地址及凭据核对。原生宿主通过原本机文件写入确认完整快照。确认后更新 `confirmedPersistedSettings` 并执行现有同步 `onConfirmed`，再释放下一次写入。当前页面只有动作所有者激活当前意图。视图关闭不能取消已持久事实的发布。持久化失败保留既有 `onFailure` 契约。确认回调失败返回带 `persisted=true` 和原始 cause 的 `SettingsActivationError`，后续合法写入仍按原队列继续。
- **边界**：不同步到 server Config，也不是 LLM prompt 或 agent capability 的配置源。它只拥有当前客户端的连接、呈现、工作区恢复和桌面集成。
- **界面语言**：Appearance、命令面板、标题栏及 native-menu 使用同一个 `applyLocalePreference`。原异步语言资源 tail 与 generation 保留，成功由唯一 `saveSettings` 完整文档确认；host 保存失败使用该队列回执提供的当前 confirmed locale 恢复呈现与偏好，原错误可见并释放原 tail。连接与 Project 选择不会成为客户端语言保存的前提，也不触发项目行为 locale 写入。
- **连接准入与文件预留**：Connection Save 在同一队列头完成 prepare；它可提供文档 overrides、原资源/请求归属复核、同步 confirmed commit 和必释放的 reservation。手动保存时用 `joinServerBaseUrl` 比较实际请求基地址。相同请求目标沿用已应用的地址拼写，保留工作区与其偏好键。保存回执和 Network 表单使用实际确认的地址。同一目标的凭据更新保留工作区，并推进请求归属。手动保存不同目标属于明确工作区离开意图，复用现 workspace admission/selectEpoch 与 file navigation owner；旧文件的 Save/Discard/Cancel 决定在写入偏好前取得，批准的文件与草稿 revision 在写入期间保持预留。确认后同步关闭该文件、推进既有工作区/目录轮次、清空 saved directory 与 work-item 指针、退役旧投影，再通过唯一 API configure 发布新连接；失败只释放准备，保留原编辑器和真实已成功文件写入。原生管理器确认同 owned-root 进程轮换也保留工作区，复用 API authority 更新并显式标 connecting 等待既有 monitor 重新绑定。离开策略以有效请求地址为依据，无需推断数据库身份。
- **请求归属**：现 API-state 的 URL/认证 owner 只增加一个 reactive revision，URL/凭据实际变化或明确确认的 native same-URL rotation 推进一次；directory 保留其原 epoch。每个逻辑读取、写入、批次和复合请求捕获一次 ApiAuthority 并贯穿所有 await。ApiAuthorityChangedError 是本地退休结果，保留原响应、真实 transport failure 或原 stream-close fact；不制造 HTTP status/request ID，不重放旧 mutation 到新连接。新健康探测的 synchronous onHealthy 回执提供该探测的精确 token，初始化不借用 await 后另一动作的 token。原请求正常与 finally/retry 路径只能修改它仍拥有的投影。
- **连接健康与 Core 版本**：现有健康探测只有收到当前 ApiAuthority 的显式布尔 `healthy: true` 才发布 online；`healthy: false` 仍报告原数据库不可用详情，缺少或类型错误的状态走同一探测失败通道。当前健康响应的原版本与 online 同批更新，离线或 API authority 变化后清除。版本属于服务进程的观测，与项目配置、目录及 Overlay 构建版本独立。
- **拒绝与修正**：结构或地址保存校验都进入既有 saved/failed outcome，使用同一 confirmed snapshot 调用 onFailure 并释放队列；不能跳过调用者的 provisional-state reconciliation。已有非法活动地址在使用时返回明确本地错误，修正后沿原保存事务恢复。username 必须为 string，但显式空字符串可加载、确认和保存，不被冷加载替换为默认用户名；空 password 仍按原契约生成未认证请求。

**字段**：

- 连接：`serverUrl` · `autoServer` · `password`
- 身份：`username`
- 开发入口：`projectEditor` · `initGit`。桌面设置 v3 已退役 `preferredProjectEditor`，读取时移除该字段并保留实际启动器选择 `projectEditor`。

`initGit` 默认关闭，只控制手动打开非 Git 目录时是否询问初始化；用户确认后才执行。
客户端启动始终只读取目录现状，不自动初始化仓库。该选项在 General 的 Git 区域可见。
- 工作区恢复：`directory` · `workspaceTaskID` · `workspaceDirectory`
- 模型偏好由原生端和 Overlay 共用连接范围内的 `lastSelectedModel`、`lastSelectedVariant`，分别保存最近一次显式选择的 `provider/model` 和推理变体。两个字段均可选，写入时去除首尾空白，清空时省略该字段。新草稿读取偏好，浏览已有会话按该会话的有效配置投影，不改写偏好。
- 输入框偏好：`projectComposerIntents` 保存每个服务地址和规范项目目录的最后一次显式 Code/Work 与 Chat/Mission 选择。保存快照复制反应式列表中的普通数据字段。保存项目输入模式时提供确切项目条目，浏览器宿主在当前事务合入该条目，回执包含其它已提交项目偏好。本页保留自己尚未结算的项目选择。历史会话浏览不写入此偏好。权限模式仍只由 Layer 1 的项目 `permission_mode` 保存。
- 外观：`theme` · `zoom` · `locale` · `sidebarCollapsed`
- 布局：`sidebarWidth` · `rightDockWidth` · `workLedgerOrganization` · `workLedgerSort`
  `workLedgerSort`的现有`manual`代码表示固定创建时间顺序，界面显示“创建时间”；项目和顶层工作按创建时间升序、置顶优先，多步任务内保持原顺序。字段和枚举值不变，不增加别名或迁移路径。
- 桌面集成：`desktopNotifications`

`directory` · `workspaceTaskID` · `workspaceDirectory` 是持久化文档中的可选工作区恢复指针，出现时必须为非空字符串。
跨项目切换目录且保留当前 Task 选择时（`preserveSelection`），目录切换只持久化 `directory`，内存和持久层均保留 `workspaceTaskID` 与 `workspaceDirectory`。由仍拥有当前选择的任务水合流程在完成后更新这对指针，或在按任务标识精确读取确认任务已不存在后清除。目录列表暂时为空或加载失败时继续保留指针。

没有显式网址时，保存的 `workspaceTaskID` 通过既有全局按身份 reader 恢复，不依赖任务列表首屏、状态或归档可见性；空任务指针保留当前项目首页。列表中的活动任务不会替代用户保存的导航意图。若全局精确读取成功返回且确证该已保存任务已不存在（如数据库重建或任务/项目已在其他端删除），客户端在归属有效时退休过期的 `workspaceTaskID` / `workspaceDirectory` 持久指针并留在当前项目首页，不以工作区链接错误阻断冷启动；真正的读取或水合失败仍沿既有可见错误合同结算且保留原保存指针。同项目切换至项目首页、Chat/Work 会话或 Mission、删除/归档已保存任务、以及删除关联项目（按规范化路径键匹配）均同步清理过期任务指针。字段与持久格式保持不变。

### Layer 3: Session State — 运行态

- **存储**：Solid store（页面关闭即消失）
- 任务、连接和数据投影在重连时从 server API 恢复；Overlay Settings 则只从 Layer 2 的 host 持久化文档加载。

**仅运行时字段**（不进入 `OverlayPersistedSettings`）：

- `savedDirectory`
- `workspaceEpoch` · `directoryEpoch`

权限模式由 `packages/overlay/src/services/permission-mode.ts` 统一投影。`currentPermissionMode()` 读取权限所属项目的 `permission_mode`，`permissionModeIssue()` 提供相应配置的加载问题。

## Deleted Runtime Surfaces

| 项                                                                              | 代码路径                         | 状态                                           |
| ------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------- |
| `PanelSettings` namespace                                                       | ~~`panel/settings.ts`~~          | 已删除                                         |
| `panel/api.ts`                                                                  | ~~`panel/api.ts`~~               | 已删除（路由由 `server/routes/panel.ts` 承担） |
| `syncUnattendedConfig()`                                                        | `overlay/src/services/config.ts` | 已移除双向同步                                 |
| localStorage keys `oc_unattended` · `oc_auto_permission` · `oc_auto_question`   | overlay                          | 改读 server config                             |
| Overlay `updateConfig()` 全量替换                                               | overlay                          | 改为 partial diff                              |
| 死字段 `spec{}` · `max_replans` · `same_plan_retry_limit` · `stage_max_retries` | config schema                    | 已废弃                                         |

## 当前数据流

`network.proxy.username/password` 保存原始非空字符串，包括外围空格和字面百分号。
Network 保存/测试草稿和 Config schema 不裁剪认证字段；仅代理地址保留外围空白正规化。
唯一 `authenticatedProxyUrl` 把原始身份分别编码一次后交给 URL userinfo，Bun fetch、
Node Undici 与 BrowserRuntime 按同一 URL 合同解码。配置文件不存储预编码的身份。
先前已裁剪并保存的字符无法恢复，需由用户重新输入。
Network保存将清空的认证字段显式投影为merge patch的null，移除当前配置文件的旧值；
独立连通测试仍使用省略空字段的完整草稿。删除项目覆盖保留既有全局继承语义，
不等于关闭上层配置的认证。代理URL为空仍走原整项删除合同。

```
opencorvus.jsonc ──→ 声明层 + 累积校验/合并 ──→ Config.get() ──→ 带 source revision 的缓存
                      │
                      ├─→ EngineConfig.get()     合并 DEFAULTS，返回完整 typed config
                      ├─→ GET  /config                  → Overlay appStore.config (reactive)
                      ├─→ PATCH /config {partial diff}  → mergeDeep → 原子替换 canonical file
                      └─→ 本 backend "project.config.changed" → 公开 Project 配置信号
```

**关键变化**：

1. Overlay 不再 `GET→clone→mutate→PATCH` 全量，只发变化字段
2. Config 变更后 SSE 推送，所有 Overlay 自动 `setAppStore("config", newConfig)`
3. `src/config/project.ts` 首次加载时只在内存中合并配置。项目配置文件由显式操作创建，合并后的全局值不会自动写成项目覆盖项。

## JSONC 语法错误诊断

`ConfigJsonError` 保留现有 `{path, message?}` 与具名 HTTP 500 合同。两个配置 parser 共享
`ConfigPaths.jsonErrorMessage`，按 parser 顺序仅输出错误码及 1 基行、列；列按 UTF-16 offset，
行边界识别 CRLF、CR 和 LF。读取仍先展开 env/file 引用，位置对应实际解析的展开文本；writer
仍解析并保存字面引用，位置对应候选原文本。诊断不提升配置全文、出错原行或指针行，
同一安全 message 供具名序列化、实际日志、CLI 和 Provider `config.read` 局部失败使用。
I/O 错误、schema 验证与成功读取配置保持各自原契约。

## 空对象与 overlay 删除标记

JSON Merge Patch（JavaScript Object Notation Merge Patch，JSON 合并补丁）的对象补丁先将缺席、scalar 或 array 目标初始化为对象，再递归应用成员；现有对象保留未触及的成员。明确 `{}` 因此可以建立空对象或替换非对象，但不表示清空已有对象。JSONC 文本 writer 与内存 merge primitive 使用同一 RFC 7396 合同，原注释、数组整体替换和候选校验继续保留。

显式会话的有效配置在单次解析中沿同一项目的持久父级关系定位根会话一次。项目配置取根会话所属项目，覆盖取同一根记录。Task 和会话同时指定时，覆盖必须属于该 Task 的根。执行目录仍取会话的 directory，能力与项目配置目录取所属项目的工作目录。解析结果不跨步骤缓存。

创建子会话、校验项目归属和继承配置按父子连接计数。根会话为零跳，最多允许 64 跳。每次读取在同一条查询中取得仍有效的父级链，遇到已删除、缺失或跨项目的父级时报告该会话不可用。准备新会话时计入即将建立的连接。

Session overlay 的 nested null 是删除当前覆盖的标记。预览配置变更时先将该标记应用到当前 overlay，再向 base 投影；缺席覆盖的删除仍形成合法空对象，删除已有覆盖恢复 base。持久 configOverlay 使用归一化后的 nextOverlay，原无 null 完整性校验保持。直接 mergeOverlay 对传入 base 的删除仍遵循同一 merge patch 语义。

会话首次创建或完整替换元数据中的配置覆盖时，对空覆盖应用同一合并补丁。局部更新则对原覆盖应用补丁。两者均在发布前去除删除标记，保留显式空对象。配置服务、执行、普通分支与侧聊从同一解析器读取持久覆盖。若对象成员仍含删除标记，报告其字段路径，保留原始记录供排查。

任务消息显式切换模型时，按准备提交的根会话覆盖确定需要清除的角色模型，保留温度等其余设置。模型校验使用同一次合并的有效配置。提交时复核原覆盖，消息、附件、唤醒和配置同步生效。已执行中的轮次继续使用该轮所选模型。

使命派发和唤醒显式选定模型时，清除该会话中使命角色原来的模型选择，保留角色参数和其他角色。后续普通输入继承新选择。请求身份保留调用方原始补丁，重放时沿用原消息，避免当前的角色设置改变已接受的输入。

会话有效配置在根 Session 所属 Project 的身份上下文读取项目配置，再合并该会话的覆盖层。读取配置通过同一项目归属解析，执行入口负责取得完整 Project 运行上下文。
会话配置的读取和显式覆盖接口在该身份上下文对同一项目基础配置进行模型和能力校验，再返回有效配置与来源树。覆盖写入在根会话的持久化事务提交，执行入口负责完整运行准备。同一项目和根会话的配置补丁按序准备、校验并提交。每笔成功写入返回该笔校验的有效配置及其提交时的来源树。后续写入影响新的读取，不能改变已提交请求的回执。
技能挂载校验复用当前已经持有的同目录项目身份读取默认技能目录。所需目录不同时，校验通过目标目录的身份读取其技能目录。

## 跨进程 reader generation 与 runtime projection

Project 和 global JSONC 文件是唯一配置事实；不存在 revision sidecar、影子配置、第二事件协议或
路由专用 refresh。每个缓存 generation 记录它实际解析的全部 canonical 文件 UTF-8 文本的
SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）；缺失文件使用独立的缺失态 digest。
原文引用环境变量或文件时，代次还在内存中记录实际解析的展开文本摘要。发布和复用前先核对原文，
原文一致时再按原来源重做替换并核对展开结果。引用变化后，下次读取重新加载配置。
文件内容只展开一次，保存时保留原文中的引用，诊断不输出展开结果或摘要。
parser 必须消费生成该 digest 的同一份 snapshot；完成层级合并后重新读取完整 source revision 集合，
只有集合未变化时该 generation 才可发布，否则从头读取，禁止把两个物理 generation 拼成一个配置。
显式 writer 在 canonical-file owner 内一次性写入最终 `$schema` 与配置正文，读取路径不得再把已提交的
业务配置拆成第二个 schema generation。

普通 schema-less 文件读取保留完整 authored 文本；`$schema` 由 Project/global 和 MCP 显式
writer 在同一次 canonical 提交中补齐。对存量 `primary_assistant_capabilities` 旧数组键的
自动迁移保留既有选择，持久化必须取得同一个 canonical-file owner，
在锁内重读当前物理文本后修改对应字段，保留其他声明、注释及 env/file 字面引用。
每个 writer 入锁后先迁移自身目标，再运行任何域 callback；迁移准备只解析和替换该文件，
不进入 Config/cache/catalog owner 或另一文件锁。活跃 exact-file owner 内的 reader
复用已完成的迁移准备，不能因此重入 mutation；退出 scope 后的继承 context 必须重新
排队。reader 仍解析其原 snapshot，由原 source revision 检查决定重读，不能把锁内新文本
冒充旧 revision 的内容。只读 candidate、managed 与非文件层只投影转换，不持久化。

`execution_capacity` 是 global JSONC 独有的物理资源策略，分别限定 Scheduler Message、Automation、
Event 和 Provider 的活跃 effect 数。Project source 在 commit 前按 canonical typed config error 拒绝该
字段，不能覆盖或影子化全局策略；这些数值不拥有 occurrence、FIFO、重试、租约或业务终态。

`Config.get()`、`Config.getGlobal()` 与本进程 Project/global writer 共享一个 generation
边界。`Config.global()` 与 `Config.getGlobal()` 发布前按 `Config.Info` 补齐默认值；canonical
global 文件缺失、空白或空对象时发布相同的完整默认配置。每个canonical文件层均只拥有其
显式声明的字段：以当前累计低层值与本层声明值进入唯一`Config.Info`校验/正规化，再按原声明
形状投影`Config.Source`参与原层级合并，不把schema补出的默认当作较高层覆盖。嵌套关系按
真实继承值校验；扩展数组仍在实际层合并处追加去重，源数组正规化保留本层原归属。
`Config.getProject()`及atomic writer的currentWritable返回真实声明源，global callback的effective
仍为完整Info；写候选与冷读遵循同一投影。null删除项目字段恢复全局继承，删除global字段
恢复schema默认；不会修改已持久化的Task选择或Session权限策略。上述接口共享同一个 generation
read/write owner；writer 从 candidate、canonical replace、cache reset、runtime projection 到事件确认均在
同一 write generation 内。写 generation 中自然产生的嵌套读取会被登记并在释放前排空；继承 context 但在
generation 结束后才运行的读取必须重新取得 owner；嵌套 mutation 以
`ConfigGenerationReentrantMutationError` 拒绝，不能逃逸或自锁。`Config.get()` 域内 reader 的进程内顺序是 generation →
Project state lifecycle → source-cache owner。writer 先进入 Skill durable catalog current owner，
取得 Skill catalog reference mutation 与 Conversation capability reference mutation，再在继承的
SkillManager durable owner 内进入 Config generation write，之后取得 canonical-file owner；
commit hook 内取得 state-lifecycle owner 完成 reset。catalog/reference owner 必须先于 generation write，
因为 capability preflight 在 Skill/Conversation reference read 内可以读取 Config；反向取得 owner 会形成环。
外层 reference read 是不同的 owner 域，不能把上述 Config.get reader 顺序当作全部操作的统一锁序。
canonical-file owner 与 reader 的 source-cache owner 也不是同一把锁。

Conversation capability 和 Skill catalog 的 reference mutation/read owner 覆盖 callback Promise 的成功或失败结算，
之后才释放当前 lease；继承同一 owner 与 read-to-write 拒绝规则保持原合同。Skill 外层 durable catalog current
owner 仍负责实际跨进程 publication/recovery，不能用内层 reference lease 替代该事实层。
原 DurablePublicationStore subject lease 的 callback scope 覆盖已接受的嵌套 callback，父 callback 释放前
排空它们；子 callback 保留自己的返回值和错误。只读 isCurrent 引用即时读取原 heldSubjects 与
activeSubjectLeases，已退出子 scope 可继承仍活跃的同 lease 祖先，全部退休后的晚到调用重新排队。
SkillManager 直接使用该引用，不维护另一份 owner 寿命、锁或状态表。
进程内 generation read/write fence 排除对应 Config 读写并发，state-lifecycle owner 又不跨进程，
因此不存在一条伪造的统一读写锁序契约。

进程内 convergence monitor 只轮询已经成功加载且仍活跃的项目。读取成功后先在当前实例登记观察资格，
再启动监听。显式重置只使配置缓存失效，观察资格随实例释放。扫描期间新打开或重开的项目由后续扫描
继续观察，早先的实例快照没有清退权限。monitor 的 interval 使用
`unref()`，它可以在已有 backend 生命周期中推进收敛，但不能成为短命 CLI/worker 的进程 owner。只加载过
global config、尚无 Project state 的 backend 也会比较 global revision，并在 peer commit 后发布原有
`global.disposed`。首次订阅和本进程提交建立观察基准。后续前台读取只刷新缓存，监视器与上次
观察的来源代次比较。即使订阅者在前一事件交付过程中读到下一次变更，后者仍会触发通知。
global writer 可以为已注册 Project 使用 identity lease 做 runtime settlement，但只对
此前已加载且仍活跃的 Project rewarm Config state，不能让 inactive Project 泄漏新的 cache owner。
工作记录流转发 `global.disposed` 的事件身份，未选项目的面板沿唯一 `/global/config` 读取当前配置。
已选项目继续通过各自的项目配置变更读回有效配置。

Global candidate validation captures the previously loaded Project owners before
its inspection reads. Each registered/active directory retains one existing
Project identity lease through both configuration snapshots and complete
model/profile/capability validation. Independent Projects
use the shared settled-work queue with the host's available parallelism; every
admitted operation settles before a candidate error can release the write
generation. Results and original errors retain directory enumeration order.
The candidate worker batch holds one original cross-process directory queue
owner. Discovery registration joins that owner only for the active batch and
same runtime data root. Its declared physical directory/worktree/sandbox keys
serialize aliases and ancestor overlaps in acceptance order while independent
namespaces proceed together. Every registration still acquires, revalidates and
settles its original SQLite generations. Accepted callbacks drain on success or
error before queue release; late contexts use ordinary admission. Exclusive
directory mutations do not join the registration batch, and same-queue exclusive
reentry returns `ProjectRegistrationBatchMutationError` instead of waiting on
its own owner. There is no second cross-process queue or persisted batch fact.
The shared Instance factory publishes a new discovery only after joining this
same registration authority, and settles discovery before returning the queue.
An independent pending cache entry therefore cannot wait behind a candidate
batch whose worker is joining that entry. Exact inherited durable registration
and ready cache identities retain their original ownership paths.
Only after the entire candidate succeeds may canonical persistence and the
existing runtime transitions proceed. The paired before/after snapshots consume
the retained identity context's admitted sandbox boundary (`Instance.worktree`),
and each load their own stable source generation through the same snapshot reader.
This boundary is the selected linked worktree or ordinary directory, rather than
the Project's primary worktree. Public standalone snapshots independently discover
their boundary through the same read-only Project Git discovery used by registration;
they do not register a Project or write its marker. A directory without its own
`.git` is an independent boundary; an existing damaged repository or unavailable
Git command returns the original typed Project discovery error. No Project is
omitted and no cross-write source cache or alternate identity authority is introduced.

Skill assignment validation consumes the candidate Project's effective Config.
The same Skill catalog loader accepts explicit Config data for current runtime,
global summaries and a candidate snapshot; the candidate uses the original
publication/reference owners and does not publish into runtime state. Its source
paths, URLs, implicit directories, builtins and duplicate-source rules therefore
match actual discovery. Assignment validation receives its catalog reader explicitly:
candidate reads use that snapshot, while runtime settings use current installed facts.
There is no separate removed-global-Skill inference or inventory/risk projection
performed solely to guess which names a candidate removed. A Project-owned or
implicit source remains valid, adding a source and assignment can commit together,
and removing the sole source returns the existing assignment error before persistence.

Provider model validation likewise supplies the candidate's complete plugin
selection to the shared plugin loader. Adding or replacing a plugin and selecting
its projected model can commit together. An explicit empty selection projects the
standard catalog rather than current installed customizations. Candidate hooks
retain the real Project inputs and existing process/resource ownership, while
runtime services remain owned by ordinary Plugin activation. A candidate error
preserves the current canonical configuration. Project-independent global
Provider validation continues to use its declared built-in hook scope.

Each candidate validation owns one Provider projection from the same builder;
it does not publish into the runtime Provider cache. All model references resolve
from that retained catalog, with the existing model errors and suggestions.
An installed hook-catalog load failure is a `ConfigCandidateValidationError`
before canonical persistence, including a Project candidate with no explicit
model reference. Runtime catalog reads keep their structured partial-success
issues. A repaired file at the same uncommitted selection is observed on retry.
The shared candidate error class/schema lives in `config/candidate-error.ts` and
retains its existing validation-module export and HTTP 400 mapping.

MCP's shared state accessor enters the same Config generation read callback
before creating or joining its initialization promise. Initialization reads both
project-owned and effective configuration and settles staged credentials before
publishing runtime status. A concurrent reader queued behind a Config writer
therefore cannot publish an initializer that the writer then waits for during
reconciliation. Writer-owned initialization reuses the existing generation token;
the callback keeps its original pending-read drain and failure semantics. Pure
state inspection keeps the original Instance state source and does not initialize
MCP. This adds neither a second state cache nor a new configuration owner.

MCP runtime reconciliation prepares that same Instance state before a peer projection
claims its Project runtime settlement turn. Its prepared application retains the exact
before/after transition and checks the Project occurrence and original cache initializer
identity; it performs no second catalog/state admission while holding the runtime turn.
Connection cleanup retries use that same prepared state. A writer may therefore retain
its existing catalog/generation/canonical-file owners and join an earlier peer projection
without creating a catalog/runtime wait cycle. Within that admission, credential
stages, stale identities and OAuth leases are reconciled against the current canonical
effective configuration. The catalog owner serializes this with live configure's
stage/commit/promotion; an older queued transition cannot retire a newer credential.
Runtime application only projects connections and status, and rechecks the exact
pending head before projection and event settlement, preserving ordered retries and
queued targets.

Independently scheduled peer projections and the convergence monitor enter outside
the scheduling caller's Config generation/file, durable subject and Skill/Conversation
reference contexts. They retain the data root and reacquire their original Instance
admission and catalog owner. A pre-persist read inside configure therefore queues a
new peer actor behind that live configure instead of lending it authority to settle
an uncommitted credential stage. Ordinary accepted child callbacks keep their original
owner and generation semantics.

OAuth connection revision admission and authorization lease admission use the same
catalog/generation callback before entering the credential fact lock. Their canonical
identity checks remain inside that fact lock, reusing the admitted generation; a
concurrent Config writer cannot hold its generation write while the credential owner
waits to read it. Remote connection and authorization requests run after this short
admission has released its owners.

Ordinary and inherited Instance capability preflights acquire their existing
Skill catalog/reference and Conversation reference owners before reserving the
Project lifecycle turn. A preflight waiting behind a Config writer therefore
keeps the current Project identity available to that writer. The same preflight
body, exact-entry checks, lease cleanup and successful initialization fact remain
authoritative. This boundary does not extend reference reads into the initializer
body or change refresh/teardown serving-drain semantics.

Config-consuming Instance preparation and refresh bodies acquire the same durable
catalog owner before their entry turn. Their original tracked lease covers admission,
execution and accepted child callbacks; lifecycle execution context opens only when
the body actually enters, so catalog recovery is not a recursive initializer.
Metadata-only first activation with no initializer retains its original independent
path. If a queued activation now needs a Git-shape refresh, it enters the same teardown.
Teardown drains old serving work before retaining new catalog authority, then rechecks
serving under its entry turn. An already-current catalog owner may finish the original
identity/active serving read while all teardown parks are still draining and no turn
is entered. Once cleanup starts, the park seals those reads. All Project deletion,
exact-entry, health, process and global shutdown admission checks remain authoritative;
ordinary provide keeps its teardown barrier.

The canonical global commit retains the enumerated Project identities through
candidate validation, persistence, cache resets and runtime reconciliation.
The Instance scope reserves existing entries before workers begin and retains
newly discovered entries before awaiting their identity. It uses the existing
non-serving leases, so idle convergence cannot retire an identity between those
stages. Callback serving leases, explicit refresh, canonical validation and the
normal bounded-cache policy after settlement keep their original authority.
Success and failure both release the retained resources; background and peer
work enter outside this scope. This retention carries no configuration values
or new persistent facts.

The existing DEBUG phase diagnostics also observe the two configuration PATCH
routes under their original HTTP request IDs, including Project inventory,
paired snapshots, candidate validation, persistence, resets and reconciliation.
Phase metadata carries identities, counts and timing rather than configuration
field values; observation retains each operation's original value and error.
The same observer distinguishes shared Project-directory admission, held work
and release, with identity and physical-registry subphases. Queue wait sums
across concurrent Projects are not elapsed request time. Project discovery
reads the Git top-level and absolute common directory concurrently through the
existing supervised Git adapter; the initial discovery and the admitted
revalidation still use the same identity implementation and durable ownership
boundaries.

peer backend 替换 Project/global 文件后，owner 加载稳定 generation，并统一结算 MCP（Model Context
Protocol，模型上下文协议）、Provider、native Agent 与 Channel projection；全部 projection 成功后才通过
该 backend 的 `project.config.changed` 发布规范 Project 配置信号。本地 writer 的 direct transition 也登记在同一个在途
状态机中，因此事件回调里的并发读取不会重复发布同一 target。projection 或事件失败保留 exact
before/after transition 供重试；较新的 canonical generation 只更新 queued latest target，前一 transition
成功后才构造 `previous.after → latest`。本地 direct settlement 完成后仅 rewarm 活跃 state；若 canonical
source 已由另一生产 writer 推进，则显式结算 `direct.after → current`，不以 reset 丢失最新 generation。

Direct writer 在自己的 runtime turn 内 drain 旧 pending 时，准备阶段的 canonical 读取可能已将该 writer
的目标排入同一链。若最后成功投影的完整配置等于 direct.after，该目标已经结算，直接 join 该结果；
若不同或没有成功 pending，仍应用 direct transition。成功 advance 时同样收敛等于当前 after 的 queued
目标，失败事件保留原 pending 重试。判断只使用本轮成功结果和原队列，不保留跨轮去重状态；真正的
A→B→A 以及失败后再次确认事件继续按序发生。

未取得active上下文的投影候选，必须先取得该Project的runtime owner并复核exact pending，才能退休inactive peer状态。
原writer失败后保留的transition继续由原writerRetry事实驱动；同一peer monitor也调度identity-only writer的重试，
每次通过原pending settlement集合和runtime owner去重。连续投影失败保留同一目标，成功后按原advance规则结算。

Provider 与 native Agent 的默认读取先取得当前 `Config.get()` snapshot，再以 canonical config digest
选择各 Project 的内容寻址缓存；缓存 holder 仍由 Project Instance state 生命周期拥有。显式 config
snapshot 继续走原有 canonical cache。由此正确性不依赖 writer 进程能否向 peer 进程广播 reset，
同时 Project 释放会清理它拥有的默认 derived cache。

### 已提交回执的业务与诊断边界

Global/Project Config 的已提交协调错误通过唯一 committedMutationReceipt 返回完整配置快照及协调原因。
Overlay 用一个纯 typed receipt 解码器供三个 Config writer 消费与 Provider 保存判断复用；原 ApiError.body
及当前 owner 的配置快照保留原值，错误仍携带原请求身份。诊断视图只投影 name、committed、message、failures，
不把整份 config 或可携带快照的附加 stack 放入详情、console 或 AppLog。普通错误保留自己的原合同；
HTTP 409 状态本身不是已提交证明。此边界不承诺识别任意上游 free text 中的秘密。

## Plugin 依赖树 generation owner

项目、用户全局和显式 config directory 中的本地 Plugin 文件需要同目录
`node_modules`。`Config.get()` 仍异步投影配置；发现本地 Plugin 后，它总是为该目录调度
`installDependencies`，而 `Plugin` 在 import 前通过 `Config.waitForDependencies()` 等待这些安装结果。
单目录失败原样抛出，多目录失败聚合为 `AggregateError`。

每个依赖目录只有一个 generation owner：规范化绝对路径进入无固定安装时长上限的进程内写锁，
随后通过可重试的跨进程目录锁串行化完整 readiness read 与 install。owner 内的私有 reader 是
manifest、物理 tree 和 durable receipt 的唯一 readiness 判定；公开 `needsInstall` 也必须先加入同一
owner，不存在 lock 外 check-then-act gate。

`PackageInstallReceipt` 是每个精确目录 tree 与目标 selector 的唯一 durable completeness authority。
安装必须先打开 target occurrence，再写 target manifest 或调用 Bun 改写物理 tree；只有完整解析目标
package manifest 及所有声明依赖后才提交 receipt。begin 失败不会改变 canonical generation；begin 成功后
发生写入失败、Bun 失败或进程终止时，target occurrence 保持 rolled-back 或 unsettled，且 target selector
不倒退到可能拥有历史 committed receipt 的旧 revision。下一 owner 因此必须重装 partial tree，不能把旧
receipt 与新 bytes 拼成 Ready。

共享 registry package 不在 `cache/node_modules` 原地更新。每个 package 由其规范名摘要取得独立的
跨进程 publication owner；Bun 只写同文件系统 staging generation，完整解析 resolved manifest 与依赖闭包后，
整棵 generation 原子 rename 到由 package identity、resolved version 与唯一 generation identity 共同派生的
不可变 revision 路径。
final tree 再验证且 completeness receipt committed 后才把 module directory 返回给 Plugin/Provider reader。
dependency resolution 区分“候选目录不存在”与“首个候选存在但 manifest 损坏或 identity 错误”：只有前者
继续查找祖先 `node_modules`。`npm:` alias 仍按 dependency key 定位目录，但按其 target package identity
校验 manifest；递归队列保留每条声明的 key 与 spec。
新版本和同版本恢复都发布到相邻 generation，不改写、删除或覆盖任何已经返回的 revision；没有 receipt
或闭包重新验证失败的 generation 只会被旁路，不能成为 reader 结果。跨进程锁只负责避免重复工作，失锁的
owner 也只能发布自己的唯一 generation，不能破坏另一 owner 已返回的 bytes。旧 flat cache 不参与读取或 fallback。
staging intent 在创建目录或运行 Bun 前持久化，并记录精确 staging path 与操作系统进程 occurrence。
该 path 必须是 `staging/<generation UUID>` 的直接 child，且 UUID 与 final revision generation identity 完全相同；
恢复按规范化后的精确 generation path 分组，不能用祖先、后代或另一 final generation 的 intent 扩大删除范围。
恢复只回收已经终态或精确进程 occurrence 被证明死亡的 preparation；失锁但仍存活的 owner 不会被误删。

## 并发策略

不使用 ETag 或乐观锁。写入者在共享 canonical-file owner 内读取、合并并原子替换；读取者以 canonical
bytes 派生 revision 并只发布稳定 generation。两者共同覆盖同机多 backend 的真实并发，不以“单用户”
假设降低一致性要求。

## 显式 Runtime Profiles（`cli-minimal` / `studio-full`）

`src/runtime/extension-host.ts` 的 `RUNTIME_PROFILES`、`composeRuntimeProfile`、`registerRuntimeProfile` 与 `resolveRuntimeProfile` 定义声明式可继承运行时装配档案（可通过 CLI `--profile <id>` 或环境变量 `OPENCORVUS_RUNTIME_PROFILE` 指定任意内置或自定义注册档案，未知档案名直接抛出 `UnknownRuntimeProfileError`）。运行档案控制扩展服务的装配。会话、消息、部件、执行轮次、事件日志和持久投递义务始终由核心写入并保留。`eventLog` 只控制日志服务的注册，`taskControlPlane` 关闭时尚未装载的业务订阅阶段留待完整档案恢复。

每个 `RuntimeProfile` 除 `features` 外还声明可继承的 `toolSurface`（`mode: "role-default" | "core-minimal" | "allowlist"` 及可选 `allowlist` / `includeTools` / `excludeTools`，且永不越出角色 `HarnessGrantSet` 授权边界）；`capability/routine-tools.ts` 完全数据驱动解析 `profile.toolSurface`，消除对具体档案名称的特判，从 `cli-minimal` 派生的档案默认继承精简工具集。常规编码角色获得完整授权时，模型首轮可用 `bash`、`process`、`read`、`glob`、`list`、`search_code`、`write` 和按模型选定的 `edit` 或 `apply_patch`，共 8 项。文件读取和可并行的只读调用提示按本次实际提供的工具生成。

`src/runtime/extension-host.ts` 的 `RuntimeProfileFeatures` 声明 19 个布尔能力字段。`src/project/initialization.ts` 按 `profile.features[featureKey]` 装配各个 `studio:*` 扩展，并在注册时声明 `requiredFeatures: [featureKey]`。

- **`studio-full`（默认，`toolSurface: { mode: "role-default" }`）** 启用 FileWatcher、VCS、ProjectGC/WorktreeGC、Automation/Event 调度器、ContinuousGoals、ProjectMemoryOrganizer、TerminalProfile、ChannelSupervisor 和 Task/Mission 控制面。
- **`cli-minimal`（`toolSurface: { mode: "core-minimal" }`）** 默认关闭 `taskControlPlane`。`terminalProfile` 和 `channelSupervisor` 等独立能力仍按各自开关装配。`Plugin.loadState` 与 `ToolRegistry` 同时严格兑现 `profile.features` 的 `authPlugins`、`jsPlugins`、`declarativeHooks`、`coreTools`、`mcp`、`skills`、`eventLog` 门禁，按启用特性将 `builtin:tool-registry`、`builtin:shell-runtime`（拥有 `BackgroundProcessRegistry` 与 `PersistentShellRegistry` 的 LIFO 清理生命周期）、`builtin:harness-protocol`、`builtin:mcp-connector`、`builtin:skill-source`（真实服务句柄）、`builtin:event-log`、`builtin:auth-plugins`、`builtin:declarative-hooks` 及动态 `ExtensionToolProvider` 注册到 `ExtensionHost`，避免 Studio 级模块冷启动加载与后台守护。

### 会话能力配置（`primary_assistant_capabilities`）与三轴策略正交解耦

Capability（能力）、Permission（审批）与 Sandbox（沙箱）三轴严格正交：

- **Capability 轴（`primary_assistant_capabilities.{chat,work}.{skills,mcp_servers}`）**：每个原生主助手的 Skill 与 MCP 域各自独立配置 `{ policy?: "auto" | "explicit", enabled?: string[], disabled?: string[] }`（默认 `policy: "auto"`，完全独立于 `permission_mode`）。单项 `PATCH /{chat,work}/capability` 仅修补目标域，支持三态 `{ kind: "skill" | "mcp_server", ref, state: "enabled" | "disabled" | "inherit" }` 与域策略 `{ kind: "policy", domain: "skills" | "mcp_servers", policy: "auto" | "explicit" }`；`settings()`、`resolveSkillSurface()` 与 `harnessGrants()` 共享同一解析函数；历史 `{ skill_refs, mcp_server_refs }` 旧结构在 canonical-file owner 内幂等无损迁移为 `{ skills: { policy: "explicit", enabled }, mcp_servers: { policy: "explicit", enabled } }` 并保留 JSONC 注释。
- 原生主助手的 MCP 授权引用使用连接原名，设置接口和配置文件均拒绝首尾空白。迁移历史内置引用时，仍有同名外部连接的引用指向该连接。缺少外部连接的原内置 browser 和 computer 引用退出 MCP 列表，工具本身遵循原生配置和角色权限，旧显式禁用项转换为对应助手的原生工具拒绝规则，保留已声明的具体工具规则。Work 可通过 `agent.work.permission` 配置权限，提示词固定。
- 仅对已经保存的源文件解释旧助手引用。项目补丁和助手能力设置中的 MCP 名称必须属于提交后的有效连接列表。删除连接时可在同一补丁清除关联引用。全局 MCP 修改若会使已注册项目的同名引用或禁用项在原生工具与外部服务间转移，候选校验报告具体项目和名称，项目文件与全局配置保留各自的原值。显式保存项目配置可将旧原生选择写成当前字段。关闭运行时项目配置时，管理读取仍能获取磁盘声明以供核对凭据归属。
- `agent.*.permission` 的工具名、通配符和路径规则按次序匹配，以最后一项匹配为准。配置读取、变更识别和原生助手缓存均保留这一顺序。
- **Permission 轴与统一安全预设（`security_preset`）**：顶层可选组合预设 `security_preset`（`"read-only" | "auto" | "full-access"`，参考 Codex CLI 语义）为 `permission_mode`、操作系统沙箱和原生浏览器私网访问提供默认值，能力授权保持独立：
  - `"read-only"`：`permission_mode: "ask"`、`sandbox.mode: "read-only"`（显式 fail-closed）、`sandbox.allow_network: false`；
  - `"auto"`：`permission_mode: "workspace_auto"`、`sandbox.mode: "workspace-write"`（`modeSource: "default"`，macOS/Linux 内核隔离，Windows 文件工具隔离 + 零出站代理 + 诚实降级披露并在 `workspace_auto` 下保留 Shell 写命令审批）、`sandbox.allow_network: false`；
  - `"full-access"`：`permission_mode: "full_access"`、`sandbox.mode: "full-access"`、`sandbox.allow_network: true`。
- 原生浏览器各配置层只记录显式字段。合并后，`browser.allow_private_network` 显式值优先，未声明时仅 `full-access` 预设允许私网。单独设置浏览器模式、来源列表或其他字段保留该默认策略。
- `opencorvus sandbox check --workspace <目录>` 读取目标工作区的有效配置。命令行模式与网络开关覆盖对应环境变量，`--preset` 选择用于推导缺省值的预设。诊断与执行都通过 `Sandbox.resolvePolicy` 计算策略和来源。
- **Sandbox 轴（`sandbox.mode`、`sandbox.require_kernel_isolation` 与 `sandbox.allow_network`）**：同层或更高优先级配置层中显式声明的 `permission_mode`、`sandbox.mode`、`sandbox.require_kernel_isolation` 或 `sandbox.allow_network` 始终按字段覆盖 `security_preset`，磁盘配置文件保持稀疏不回写展开默认值。`Sandbox.resolvePolicy` 不读取 `permission_mode`：未设置 `security_preset` 且未显式设置 `sandbox.mode` 或 `OPENCORVUS_SANDBOX_MODE` 时，具备本地后端的主机默认启用 `workspace-write`。未检测到后端（例如 Linux 未安装 `bwrap`）时默认使用无隔离的 `full-access`，诊断明确告警。两种默认模式均标为 `modeSource: "default"`。显式要求 `workspace-write`、`read-only` 或使用 `auto`、`read-only` 预设时，缺少所需后端的命令以 `SANDBOX_UNAVAILABLE` 失败。原生 Windows 下无论默认还是显式声明 `sandbox.mode: "workspace-write"` 均一致运行于受限令牌 + 文件/重定向写守卫 + 本地零出站代理（仅当显式开启 `sandbox.require_kernel_isolation: true` 或 `OPENCORVUS_SANDBOX_REQUIRE_KERNEL=true` 时才要求内核级工作区写隔离并 fail-closed 抛出 `SANDBOX_UNAVAILABLE`）；未显式设置 `OPENCORVUS_SANDBOX_NETWORK` 或 `sandbox.allow_network` 且未配置 `allowed_domains` 时，`allowNetwork` 仅按 `security_preset` 预设或 `sandbox.mode === "full-access"` 推导（默认 `workspace-write` 下恒定 `allowNetwork: false`）；配置非空 `allowed_domains` 且未显式指定网络开关时取 `allowNetwork: false` 以经由白名单代理出网。详见 [security-permission.md](security-permission.md)。

## 相关文档

- [07-panel.md](07-panel.md) — Panel 配置 UI 如何映射到 Config.Info
- [02-data.md](02-data.md) — Config.changed Bus 事件与 SSE 通道

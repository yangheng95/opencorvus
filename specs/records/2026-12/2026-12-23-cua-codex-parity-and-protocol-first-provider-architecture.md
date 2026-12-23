# OpenCorvus CUA 对齐 Codex 短板与全协议 LLM Provider（含 OpenCode `46db28b` 对齐）架构升级方案

- 日期：2026-12-23
- 状态：已完成（Wave 1 / Wave 2 / Wave 3 全部实施并通过主 Agent 独立门禁、可见 GUI 视觉复核与真实运行冒烟）
- 关联架构：[04 — 扩展入口](../../current/architecture/04-extensions.md)、[06 — LLM Provider 适配层](../../current/architecture/06-provider.md)、[07 — Overlay Panels](../../current/architecture/07-panel.md)
- 审计来源：两路 Astra（`codex exec -m gpt-6.3-astra -s read-only`）只读源码与 SDK 序列化实验审计（OpenCorvus HEAD `2f8b7f942` + 上游 `anomalyco/opencode @ 46db28b` + npm 最新包契约实测）

---

## 一、Recall（原始要求、硬约束、审计证据与验收标准）

### 1.1 用户原始要求
1. 「我们用的 cua 跟 codex 的 cua 差距有多大？」
2. 「对齐短板，让 astra 分析并实施。同时确保 llm provider 的接入方案是最新的，能够兼顾所有的 api」
3. 「包括集成自 opencode 的 provider 方案也要调查和改进」

### 1.2 硬约束（严守 `AGENTS.md`）
- **单一事实来源与零兼容壳**：严禁 fallback（如 Responses 失败自动降级 Chat、原生 `computer` 失败自动降级普通工具）、影子状态、双读写或平行配置文件；替换旧路径（如旧 V3 `provider/github-copilot/**` 私有 SDK、重复刷新 Promise、重复 Snowflake 流改写、`useCompletionUrls`）时在同一交付中清除旧路径。
- **不以 Host 状态机教 LLM 选工具**：禁止依据 URL/窗口/模型关键词做宿主侧工具路由旁路；Host 只保留数据完整性校验与不可逆/安全操作确认。
- **全部 LLM 交互必须流式**：禁止引入非流式请求（明确排除上游 Copilot 的 `stream: false` 标题请求）；禁止合成或隐藏消息。
- **模块拓扑零循环**：严格遵守单向依赖，所有波次必须通过 `check:module-topology`（静态、动态、Server 循环均为 `0`）、`check:package-topology`、`check:ai-runtime`、`check:sdk-imports`、`docs:check` 与 `check:architecture-index`。
- **测试与验收红线**：非 UI 改动必须配聚焦正向契约测试（严禁负向测试）；严禁新增/修改/运行任何 UI 自动化测试，Overlay 改动必须通过隔离开发服务 `http://localhost:<port>/ui` 与 Node.js 可见 Playwright（`headless: false`）交互并人工审阅全部截图；严禁暴露任何凭据或密钥。
- **工作区保护**：严格保留并行任务的 9 个未提交文件不触碰、不暂存、不回退：
  - `packages/opencorvus/src/server/overlay-ui.ts`
  - `packages/opencorvus/test/server/static-resource-snapshot.test.ts`
  - `packages/overlay/src/app/dock.ts`
  - `packages/overlay/src/components/ChangesPanel.tsx`
  - `packages/overlay/src/components/GitDrawers.tsx`
  - `packages/overlay/src/components/workspace-search-model.tsx`
  - `packages/overlay/src/services/file-workbench.ts`
  - `packages/overlay/src/styles/surfaces/editor-review.css`
  - `packages/overlay/test/file-workbench-multi-tab.test.ts`

### 1.3 两路 Astra 只读深度审计核心证据汇总
1. **LLM Provider 与 OpenCode `46db28b` 对照（P0/P1）**：
   - **P0-01 协议选择与 `providerID` / `npm` 耦合**：`model-schema.ts:14-21`、`vendor.ts:81-139`、`provider-language.ts:295-305` 与 `provider-state.ts:548-560`（全局构建设 `includeCustomLoaders: false`）导致同一 Provider 下无法按模型独立选择 Chat / Responses / Messages / Interactions，且全局/项目作用域加载不一致。
   - **P0-02 工具结果图片传输误判**：本地 SDK 序列化实验证实 OpenAI Chat 会字符串化工具图片（本地误判为支持），而 xAI Responses 与 Azure Responses 原生支持 `function_call_output` `input_image`（本地误判为 `unsupported`）。
   - **P0-03 GitHub Copilot 过期与路由错配**：`plugin/github-copilot/models.ts` 请求 `2026-08-01` API 仍按旧字段 `cache_price`（已更名 `cache_read_price`）严格解码可能丢模型；非 Messages 模型统一落入自制 V3 `provider/github-copilot/**` 默认走 Chat 忽略 `/responses`；`provider-fetch.ts:76-78` 的供应商级 `baseURL` 可覆盖 `/v1`；`tool/metric-judge-runner.ts:112-116` 缺少 `origin`。
   - **P0-04 Google AI Ultra 未接正确协议与配额端点**：当前 `plugin/google-ai-plan.ts` 挂在 `google` 上仅换 Bearer 头；上游 `46db28b` 已拆出 `google-ai-plan` + `@ai-sdk/google` 原生 `.interactions()` + `/v1beta/interactions:createPerUserQuota` + `3_600_000ms` 超时。
   - **P0-05 认证刷新双层并发与错误归类失真**：`codex.ts`、`google-ai-plan.ts`、`litellm.ts`、`xai.ts` 各自维护刷新 Promise，且 `ProviderCredentialExchange.refresh` 将明确的 `invalid_grant` 误归类为 `exchange_uncertain`，缺少 5 分钟提前刷新窗口。
   - **P0-06 凭据删除与吊销未收敛**：`routes/auth.ts` 与 CLI 走 `revoke`，而 `routes/provider.ts` / `global-provider-routes.ts` / `removal.ts` 直接 `Auth.remove()`；缺少按 `generation` 条件删除保护；`digitalocean.ts` 将 OAuth 结果误存为 API Key。
   - **P0-07 模型发现、连通测试与静态扫描耦合**：`operations.ts` 连通测试只查无 `error` 事件、未要求 `finishReason === "stop"` 与非空文本且错误未脱敏；`ProviderDiscovery.scan` 经 `Provider.catalog` 触发 Copilot 远端 `/models` 拉取。
   - **P1 传输、转换与插件演进**：分阶段超时（默认 `headerTimeout: 300s`、Gemini/DeepSeek `600s`、`chunkTimeout: 900s` 并与 `llm/activity.ts` 对齐）；请求体编码策略 `encoding: "none" | "gzip" | "zstd"`；统一大小写无关 headers 与嵌套 body overlay；Anthropic Beta 头能力化与 Claude 4.x 自适应思考；GPT-5.4/GPT-6、Grok 3/4、Gemini 2.5/3、Alibaba/Moonshot/MiniMax/DeepSeek 能力化转换；`codex.ts` 去除 `originator: "opencode"` 与末端 URL 字符串重写，复用 `Session.cacheAffinityKey()`；Cloudflare AI Gateway / Snowflake Cortex / GitLab `workflowChat` / Vertex 地域与认证去重；Anthropic 外部凭据保留 `x-api-key` vs Bearer `authToken`。
2. **CUA 对齐 Codex 短板（P0/P1）**：
   - **P0-08 桌面窗口标识精度与旧字符串桥**：`computer-use/backend.ts` 仍主要调用 `callTool()` 与 `Number(window_id)`；实测 npm `@trycua/cua-driver@0.84.1` 已全面提供类型化 `click` / `drag` / `scroll` / `moveCursor` / `getWindowState` / `getDesktopState(maxImageDimension)` / `listWindows` / `listApps`（`windowId: bigint`），并移除了驱动内 `escalateSession()`（由 `ComputerUseService` + `PermissionAuthority` 唯一持有窗口/桌面作用域授权）。
   - **P0-09 Zoom 与窗口观测缺失坐标血缘**：`WindowObservation` 缺原生尺寸/模型呈现尺寸/裁切区域/捕获身份，`zoom` 未生成新 `snapshotId`、`x2 > x1 && y2 > y1` 未校验，且通用 `model-image-input.ts` 裁边/缩放/分片可导致坐标错位。
   - **P0-10 原生 OpenAI `computer` 工具接入阻塞项**：本地流式实验证实 `@ai-sdk/openai` 原生支持 `openai.tools.computer()`（`computer_call` 批量 `actions[]` + `pendingSafetyChecks`），但回放必须输出 `type: "json"` 符合 `computer_screenshot` Schema 的载荷才序列化为 `computer_call_output`，且 `RequestBudget` 当前把原生 Base64 JSON 错算为 `32,819` 文本 token 而非 `1,600` 媒体 token；原生动作必须经现有 `executeCollectedToolCalls → PermissionAuthority → ComputerUseService` 主链执行，严禁自动 `execute` 或让 `full_access` 静默确认 `pendingSafetyChecks`。
   - **P1 感知负载与延迟**：Windows 修饰键点击必须显式要求 `foreground`（禁止静默切前台）；`STALE_OBSERVATION` 补充结构化恢复事实；桌面观察默认轻量化与跨轮历史截图预算；浏览器投屏 `worker-entry.cast.ts` 去除每帧串行读标题、`execution.ts` 并行化独立读取。
3. **npm 目标版本核实**：
   - `ai@7.1.18`、`@ai-sdk/provider@4.0.43`、`@ai-sdk/provider-utils@5.0.98`、`@ai-sdk/openai@4.0.143`、`@ai-sdk/openai-compatible@3.0.111`、`@ai-sdk/anthropic@4.0.127`、`@ai-sdk/google@4.0.148` 等全系对齐 v7/v4/v5，兼容 `check:ai-runtime` 与 `@openrouter/ai-sdk-provider@3.1.0`。
   - `@trycua/cua-driver@0.84.1` 保持 `@ubjs/core@0.31.0-3` / `@ubjs/node@0.31.0-3` 及六平台 `optionalDependencies`。

---

## 二、分波次实施蓝图

### Wave 1：全协议 LLM Provider 架构 + OpenCode `46db28b` 对齐 + AI SDK v7 升级
1. **Wave 1A — 依赖升级与核心协议层（Backend）**：
   - 升级 `package.json`（catalog & overrides）、`packages/opencorvus/package.json`、`bun.lock` 至最新 `ai@7.1.18` 与全系 `@ai-sdk/*`，验证 `check:ai-runtime`、`check:sdk-imports`、`check:package-topology`。
   - 新增纯模块 `packages/opencorvus/src/provider/protocol.ts` 与 `packages/opencorvus/src/provider/protocol-resolver.ts`，定义唯一 `LanguageProtocol`、能力矩阵与单向解析优先级。
   - 更新 `config/schema.ts`、`config/candidate-validation.ts`、`provider/{models,model-schema,provider-declarations,provider-state,bundled,vendor,provider-language,provider-fetch,provider-catalog,operations}.ts`、`provider/{transform-media,transform-messages,transform-options,transform-variants,strict-tool-schema,schema,vendor-messages,vendor-headers,error}.ts`、`llm/activity.ts`、`session/{llm,message}.ts`、`tool/metric-judge-runner.ts`、`project/vcs-commit-message.ts`。
   - 收敛 OpenCode `46db28b` 关键修复：
     - GitHub Copilot（`cache_read_price`、三协议端点、`X-Interaction-Type/Id`、移除旧 V3 `provider/github-copilot/**` 并迁移相关测试）；
     - Google AI Ultra（独立 `google-ai-plan` / `.interactions()` / `/v1beta/interactions:createPerUserQuota` / `3_600_000ms` 超时）；
     - OpenAI/Codex/ChatGPT（品牌对齐、协议按认证方法直绑、复用 `Session.cacheAffinityKey()`）；
     - `ProviderCredentialExchange.refresh` 三态结果与 5 分钟提前刷新、四入口统一 generation 条件断开/吊销、DigitalOcean OAuth 类型修复、Anthropic `x-api-key` vs Bearer 保留、静态扫描剥离隐式远端目录拉取、Cloudflare/Snowflake/GitLab/Vertex 去重；
     - `operations.ts` 复用统一协议投影与 `collectLLMText()` 严格终态。
2. **Wave 1B — 公共契约同步与 Overlay 自定义端点协议 UI**：
   - 运行精确生成器同步 `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/**`、`docs/reference/api.mdx`、`docs/zh-cn/reference/api.mdx`。
   - 更新 `packages/overlay/src/services/{provider-form,llm}.ts`、`packages/overlay/src/components/settings/providers/{fields,model,provider-view-model,views,provider-connections}.ts(x)` 与 `en-US.json` / `zh-CN.json`（严格不碰 9 个并行文件），支持默认协议与模型级协议覆盖、保留已有配置发现与指定模型测试。
   - 隔离开发服务下通过 Node.js 可见 Playwright（`headless: false`）实操并人工审阅截图验收。

### Wave 2：CUA 驱动升级（`@trycua/cua-driver@0.84.1`）+ 坐标几何血缘 + Zoom/截图预算 + Browser Use 低延迟
1. 升级 `@trycua/cua-driver` 至 `0.84.1`，重构 `packages/opencorvus/src/computer-use/backend.ts` 迁移至类型化原生窗口与动作接口（`listWindows`、`listApps`、`getWindowState`、`getDesktopState`、`click`、`drag`、`scroll`、`moveCursor`），在 `ComputerUseService` 内原子维护窗口优先与桌面升级授权状态。
2. 统一 `WindowId` 为十进制字符串（驱动层 `bigint`），同步 `computer-use/{protocol,service,desktop-coordination,window-order,safety,tools,extension}.ts`、`server/routes/computer.ts`、SDK 与 `packages/overlay/src/services/computer.ts`。
3. 新增纯模块 `packages/opencorvus/src/computer-use/geometry.ts`，建立 `ComputerObservation` 统一几何血缘，修复 `zoom` 生成绑定 `snapshotId`、校验 `x2 > x1 && y2 > y1` 并支持精确坐标反算；更新 `session/{attachment-index,model-image-input,model-image-projection,tool-result-projection,message,request-budget}.ts`，为交互截图保持单画布坐标一致性并落地跨轮历史截图传输预算。
4. 显式校验 Windows 修饰键前台投递模式（禁止静默切前台）、完善 `STALE_OBSERVATION` 结构化恢复事实与轻量化默认观察；优化 `browser-use/{execution,worker-entry.observe,worker-entry.cast,runtime-host}.ts` 去除串行读标题等延迟瓶颈。

#### Wave 2 实施补记与 Recall（2026-12-23）

本轮按用户委托仅实施第二波。已读仓库规则、上文 Recall、04 扩展架构、Astra 审计第三、四、六、八、九节和 Phase 2、已安装驱动声明与真实工具目录。全仓检索 windowId、window_id、from_zoom、escalateSession、ComputerBackend、toolImageBindings、projectToolResult、readBrowserObservation 和桌面工具调用链。面板截图也经旧字符串取窗，浏览器扩展的 Chromium 窗口编号独立。服务的活动目标只在内存，历史回执和控制事件按原文保留，租约只存键和随机版本，未改数据库或历史数据结构。现有入口经权限账本执行，脚本汇聚附件时会丢失观察身份，权限续行与中断恢复不重建桌面会话。并行九文件、依赖、生成器、提交和推送由委托边界排除，无再委托。

- 0.84.1 的会话只报告生命周期。用同一会话核验有效性，授权只在持有控制权的服务条目原子改变。用类型化目标和回执，删除旧会话和同动作字符串路径。驱动 ClickInput 没有修饰键字段，不允许丢弃修饰键或静默改变前后台。保留公开作用域权限检查。
- 窗口号统一校验无符号 64 位规范十进制字符串，层级精确比较并支持未知。窗口树保留原始索引，默认省图。旧 zoom 缺裁切原点且不发快照，改在物理锁内按绑定原图确定裁切区域，按实际呈现尺寸反算，变更前校验目标、控制权和版本。统一直接观察与读回，失败保留前缀和未知结果，不重放。
- 交互附件按身份在同一模型投影保持单画布，按会话和标签保留最新截图，较旧截图按固定媒体预算从近到远保留，超限显式给出可回读引用。浏览器在截图后并行读取标题和内容，保留导航代次与末态检查，投屏标题脱离逐帧发送。
- 验收覆盖真实安装包、编译探针、几何、租约、接管与恢复、附件回放和浏览器读取。运行 opencorvus 与 overlay 类型检查、模块零循环、包拓扑、SDK 导入及两组测试和受影响的会话测试，数据库重置按文件隔离。可见窗口、真实输入与时延分位数未实测前均记未知，生成与提交交主任务。

### Wave 3：OpenAI Responses 原生 `computer` 工具全链路闭环
1. 新增纯协议模块 `packages/opencorvus/src/provider/computer-tool.ts`，声明 `openai.tools.computer()`，解析批量动作与 `pendingSafetyChecks`，构造原生 `computer_call_output`（`type: "json"`, `computer_screenshot`）投影。
2. 贯穿 `provider/{protocol,llm,provider-fetch}.ts`、`tool/{provider-tool,surface-registry,surface-resolver,tool-manifest}.ts`、`runtime/tool-pipeline.ts`、`session/{llm,processor,tool-part-facts,message,tool-result-projection,request-budget}.ts`、`permission/{invocation,authority-policy}.ts` 与 `computer-use/{protocol,service}.ts`：
   - 保持单一 `executeCollectedToolCalls → PermissionAuthority → ComputerUseService` 执行主链；
   - `pendingSafetyChecks` 经真实权限账本逐项审批，绝不自动放行；
   - 补齐全部原生动作映射（含 `move`、`drag` 完整轨迹、`scroll` dx/dy、`wait`、`screenshot`）；
   - `RequestBudget` 按原生截图契约计入 1 张图片预算（1,600 tokens）；
   - 按持久化调用协议身份在下一轮准确回放 `computer_call_output`（含 `store: false` 无状态重放）。
3. 更新内置技能 `computer-use/SKILL.md`、`browser-use/SKILL.md` 及生成产物 `builtin-payload.ts`，并同步更新 `specs/current/architecture/{04-extensions,06-provider}.md`。

---

#### Wave 3 实施补记与 Recall（2026-12-23）

用户要求仅完成第三波，在现有流式会话内接入 OpenAI Responses 的九种 computer 动作、逐项显式授权、无状态回放、媒体预算和内置指南。已读 AGENTS、主方案、04/06 架构、Astra 审计 P0-05 至 P0-07、4.1/4.2、Phase 3 和第九节、当前两波工作区代码和测试、安装包声明和序列化源码、[官方指南](https://developers.openai.com/api/docs/guides/tools-computer-use/)。全仓检索 nativeComputer、computer_call、pendingSafetyChecks、prepareProviderTool、projectWireToolsForStream、权限回复、工具请求事实与恢复入口。未委托。九个并行文件、依赖和锁文件保持原状，不安装、不提交、不推送。主任务负责公开接口生成、真实可见窗口及真实服务验收。

- SDK 4.0.143 仅在声明和历史配对时编码原生结果。现有注册覆盖提供商标识，工具流按函数判断，普通投影和预算会把原生结果当成普通工具或长文本。能力解析收窄到已确认支持的 Responses 模型，声明与本地执行绑定分离，原始输入、上游项和调用身份、目标快照用现有不可变请求元数据，批准结果及附件引用用原有结果元数据。无需改表、迁移旧事实或增加存储。历史按明确绑定投影，保留真实错误与超预算引用，禁止伪造截图或换工具重试。
- 通用授权的快速放行、授权复用和自动回复均不能确认检查。沿当前项目、会话、工具请求及动作作用域绑定，检查只允许用户本次批准或拒绝，执行前复核账本与控制权。权限续行、未知结果和重启复用原有事实，绝不自动重放未知动作。目标选择遵守窗口优先及显式桌面升级。共用物理锁、几何和读回，保留已执行前缀。0.84.1 不能保持按键、连续多点拖动或精确像素滚动时返回类型化能力错误。
- 验收采用六组正向契约与前两波相关回归，数据库重置文件分进程，运行 opencorvus typecheck、check:module-topology（全部零循环）、check:ai-runtime、check:sdk-imports、check:package-topology、check:architecture-index、check:database-migrations 和文档检查。真实模型可用性与桌面效果在外部验收前仍未知。

## 三、验收与交付矩阵
- **静态与架构门禁**：`check:sdk-imports`、`check:ai-runtime`、`check:database-migrations`、`check:package-topology`、`check:module-topology`、`docs:check`、`check:architecture-index`、`check:i18n`、`check:css-tokens`、全受影响包 `typecheck` 与 `overlay build`。
- **聚焦正向单测与流式协议测试**：覆盖协议解析、SDK 真实流式线格式、工具图片与推理往返、Copilot 三端点与新计费、Google AI Ultra 配额端点、刷新/吊销/并发 generation、分阶段超时与编码、窗口 `bigint`/字符串身份、Zoom 几何反算、历史截图预算、OpenAI 原生 `computer_call` 批量动作与 `computer_call_output` 回放、权限安全检查审批与媒体预算。
- **真实运行与可见 GUI 验收**：隔离环境下通过真实本机 Windows 桌面与真实 Provider（已授权的 DeepSeek API Key）验证多协议与 CUA 闭环，并对 Overlay 自定义端点设置界面完成可见窗口人工截图复核。

## 四、验收记录
- Wave 3（2026-12-23）：六组原生契约 17 项通过。含第一、二波相关回归及补充检查在内，28 个测试文件独立进程共 345 项通过、1 项失败。补充的 `permission-fast-path.test.ts` 在 Windows 监督器调用 `CreateRestrictedToken(DISABLE_MAX_PRIVILEGE)` 时两次返回 `win32=87`，目标进程创建前终止，需在支持该操作的 Windows 运行器复验。七项指定检查与 `docs:check` 通过，1,904 个模块的静态、动态、联合和服务端循环均为零。已重建内置技能载荷。
- 流式 SDK 验证了本地原生桌面和服务端搜索同流共存。处理器经真实权限账本与附件存储，覆盖拒绝、回读失败和接管后交还，桌面输入使用隔离替身。可取消等待醒来后须检查信号才计入完成前缀。首次截图在快照生成前也绑定控制权轮次。复用前缀保留原生声明身份，重启用已持久化回执恢复。真实模型、真实输入和可见界面复核由主任务完成。
- Wave 2（2026-12-23）：桌面与面板选择 65 项、浏览器 64 项、图像与回放 112 项、失败元数据 3 项、协议与脚本及生命周期补充 5 项，合计 249 项通过。两个包类型检查、包拓扑、SDK 导入、架构索引、AI 运行时通过。模块拓扑 1903 个模块，静态、动态、联合、服务端循环均为零。
- 原生只读探针验证了两个独立会话、枚举、健康与 Windows 编译包加载。沙箱可见窗口数为零，未实测真实点击、截图定位和投屏延迟。0.84.1 类型化 ClickInput 无修饰键字段，Windows 后台请求明确要求前台，前台带修饰键时明确报能力错误。公共契约生成、内置技能同步和真实可见验收交主任务跟进。
- **主 Agent 终态独立验收（2026-12-23）**：
  - **公共契约与架构门禁全绿**：完成 `packages/sdk/js/script/build.ts`、`docs:api`、`docs:check`（471 ops, 28 groups）、`api:routes-check`（7 规则, 68 文件, 14 streams）、`check:ai-runtime`（ai v7, provider v4, provider-utils v5, OpenRouter v3）、`check:sdk-imports`、`check:database-migrations`（OCV2 target v25）、`check:package-topology`（10 workspace 包, 0 循环, `bun.lock` 一致）、`check:architecture-index`（21 篇文档）、`check:module-topology`（1,904 模块, 10,833 静态边, 静态/动态/服务端循环全为 0, 11 clean imports）、`packages/{plugin,opencorvus,sdk/js,overlay}` 全量 `typecheck`、`packages/overlay` `check:i18n`（2 locales, 5,439 top-level keys）、`check:css-tokens`（13,881 refs, 287 tokens）、`vite build` 与 `check:renderer-surface`。
  - **聚焦正向单测全绿**：在宿主机独立进程复验 Wave 1A（含 `protocol-resolution` 29/29、`protocol-wire` 18/18、`tool-result-attachment-provider-projection` 59/59、`provider-connection-test` 24/24）、Wave 1B（`packages/overlay/test/provider-form.test.ts` 79/79）、Wave 2（`computer-use/*` + `gui/screenshot-cua` + `interaction-image-budget` + `tool-failure-metadata` + `browser-use/*` 全通过）与 Wave 3（`openai-computer-wire` 3/3、`openai-computer-replay` 4/4、`native-action-mapping` 3/3、`computer-safety-checks` 1/1、`computer-tool-facts` 4/4、`computer-media-budget` 2/2、`runtime/tool-pipeline` 20/20，且宿主机复验 `permission-fast-path.test.ts` 9/9 通过，确认先前的 `win32=87` 仅为 Codex 沙箱嵌套受限令牌所致）。
  - **可见窗口 GUI 人工视觉验收（Node.js Playwright `headless: false` on `http://127.0.0.1:15973/ui`）**：人工逐张审阅 `zh-CN` 浅色与 `en-US` 深色共 8 张截图（`Google AI Ultra / google-ai-plan` 条目、自定义服务商表单、6 种规范 `LanguageProtocol` 下拉列表、高级传输设置区、逐模型协议覆盖保存与回读、已保存自定义服务商卡片与深色编辑页），0 控制台/页面报错、英文界面无中文泄漏；视觉审阅中发现 `.provider-transport-grid` 3 列排版导致第 4 项“多部分工具结果”孤立换行，已调整为 2×2 对称网格并重新构建复拍确认。
  - **真实 Windows CUA（`@trycua/cua-driver@0.84.1`）+ 真实 DeepSeek Flash（`deepseek-flash`）端到端冒烟**：在隔离 `OPENCORVUS_HOME` 与隔离合成 WinForms 窗口（`OpenCorvus-Wave2-3-CUA-Harness`）下实测 `cua-driver 0.84.1` 加载与健康检查通过（`ax_capability` / `screen_capture_capability` 均 pass）、类型化 `listWindows` 返回十进制字符串 `windowId`（与 `bigint` 往返一致）、`getWindowState` 采集 24,856 字节真实窗口截图与 6 个 UIA 控件、`geometry.ts` Zoom 裁切与坐标反算精确、类型化 `click` 真实命中合成按钮（按钮文本实测由 `READY_TO_CLICK` 变为 `CLICKED_BY_CUA_0841` 且标记文件落盘）；同时绑定用户级 `DEEPSEEK_API_KEY` 与真实 `models.json` 目录完成前置核对（凭据可用、`deepseek-flash` 已投影、请求模型一致），实测流式 `testProviderConnection("deepseek", "deepseek-flash")` 返回 `HTTP 200 / connected / "OK"`。
  - **深入端到端测试与彻底缺陷修复轮（2026-12-23）**：
    - **暴露并根治的 8 项真实缺陷与回归**：
      1. **Windows CUA 前台键盘与修饰键点击死锁**（`computer-use/backend.ts`）：实测 `@trycua/cua-driver@0.84.1` 原生 `callTool` 支持 `click`（含 `count: 1|2`、`modifier`、`delivery_mode`、`capture_id`）及前台 `type_text` / `press_key` / `hotkey`，此前 `backend.ts` 拒绝前台键盘与前台修饰键点击导致 Windows 应用在 `background_unavailable` 后无法重试。现将带修饰键点击/双击（保留 Windows 后台拒绝 `COMPUTER_BACKGROUND_UNAVAILABLE`）及显式 `delivery_mode: "foreground"` 的键盘动作经 `callTool` 以规范 64 位整数 `window_id` 精确派发，并同步更新 `computer-use/tools.ts`、`SKILL.md`、`builtin-payload.ts` 与 `04-extensions.md`。
      2. **OpenAI Responses 原生 `computer` 滚动完全不可用**（`computer-use/protocol.ts`）：将 `nativeComputerAction` 升级为 `nativeComputerActions`，把 `scroll` 像素位移按标准 40 px/行换算为驱动行刻度（1..50，双向滚动先纵后横），同时继续对多点拖放、零位移滚动和带修饰键滚动返回明确 `COMPUTER_UNSUPPORTED_ACTION`。
      3. **滚动刻度 Schema 越界**（`computer-use/protocol.ts`）：将 `ComputerActionSchema` 的 `scroll.amount` 上限由 `100` 收紧至 `50`，与 `@trycua/cua-driver@0.84.1` 实时工具 Schema 对齐。
      4. **桌面多点击批内复用单次 `capture_id`**（`computer-use/service.ts`）：在批处理循环中追踪 `remainingCaptureId`，仅首个桌面坐标点击消费 `capture_id`，批内中间 `screenshot` 时自动刷新，消除二次点击的 `stale_capture` 风险。
      5. **历史自定义服务商遗留 `npm` 升级陷阱**（`protocol-resolver.ts`、`provider-state.ts`、`operations.ts`、`packages/overlay/src/services/provider-form.ts`）：新增单一真相校验 `protocolSupportedBySdk`，使跨层级显式 `protocol` 覆盖不再继承不兼容的遗留 `npm`（同时保持兼容 SDK 如 `@ai-sdk/azure`、同层 `{ protocol, npm }` 冲突及内置服务商 `builtins` 严格报错），并在 Overlay 表单切换协议时自动清理不兼容的旧 `npm`。
      6. **AI SDK v7 工具结果弃用警告**（`session/tool-result-projection.ts`、`provider/transform-media.ts`）：工具结果图片与文档附件全面迁移至 AI SDK v7 规范 `{ type: "file", mediaType, data: { type: "data", data }, filename? }`，经全部 8 个适配器线格式核验一致且实测 DeepSeek Flash 运行时弃用告警归零（`0`）。
      7. **OpenAI 兼容网关调用 Claude 遗漏工具 ID 规范化与 prefill 清理**（`provider/vendor-messages.ts`）：在 24 文件跨模块回归扫描中发现 Wave 1 收窄 `claude-tool-ids` 匹配条件导致经 `openai-chat` 网关调用 Claude 时跳过清理；已修复为 `m.api.protocol === "anthropic-messages" || m.api.id.toLowerCase().includes("claude")`。
      8. **`protocolCapabilities` 空安全与 7 个跨模块过期测试夹具**（`protocol-resolver.ts` 及 `harness-round{2,4,11,16}`、`sota-wave2`、`wave43`、`authorized-capability-execution`）：对缺失 `capabilities` 的最小模型对象安全读取并补齐测试夹具的规范 `api.protocol` 字段。
    - **全量复验结果**：
      - **静态与构建门禁全绿**：`check:ai-runtime`、`check:sdk-imports`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:module-topology`（1,904 模块，静态/动态/服务端循环全为 0）、`docs:check`、`api:routes-check`、`packages/{opencorvus,plugin,sdk/js,overlay}` 全量 `typecheck`、`overlay check:i18n`、`check:css-tokens`、`vite build`、`check:renderer-surface` 全部通过。
      - **82 个独立进程回归测试文件 + Overlay 80/80 单测全绿**：含全部新增正向契约测试（`driver-payload` 8/8、`observation-contract` 6/6、`native-action-mapping` 3/3、`protocol-resolution` 30/30、`protocol-wire` 18/18、`provider-connection-test` 24/24、`tool-result-attachment-provider-projection` 59/59、`harness-round2-kv-cache-budget-and-lifecycle` 20/20、`harness-round4-parity` 10/10、`harness-round11` 6/6、`harness-round16` 9/9、`sota-wave2` 6/6、`wave43-splits-and-topology` 8/8、`authorized-capability-execution` 14/14 及 `packages/overlay/test/provider-form.test.ts` 80/80）。
      - **真实环境 E2E 全绿**：
        - 真实 Windows 11 桌面 `ComputerUseService`（合成 WinForms 多控件应用）：`attach` → `discover` → `observe(window+screenshot)`（756×617）→ `zoom`（454×278，独立 `zsnap_*`）→ Zoom 像素反算点击命中（`clicks=1`）→ `STALE_OBSERVATION` 恢复回执 → `set_value`（`SET_VALUE_0841`）→ 前台批处理（`click` + `hotkey Ctrl+A` + `type_text` + `press_key backspace` + `scroll` 滚动至 `topIndex=24`，5/5 成功）→ 后台 `Ctrl+Click` 明确拒斥 `COMPUTER_BACKGROUND_UNAVAILABLE` → 前台 `Ctrl+Click` 经 `ComputerUseService.act` 实测命中（`ctrlClicks=1`）→ `escalate_desktop` + `observe(desktop)`（3840×2160）+ 桌面双点击批处理 3/3 成功（无 `stale_capture`）。
        - 真实 Chromium `BrowserUseService`：`open`（2,174 ms）→ 连续 5 次 `observe(snapshot+1280×800 screenshot)` 延迟 `[99, 95, 132, 92, 93] ms`（截图 55 ms）→ ARIA ref `fill + click`（57 ms）完成 DOM 与标题变更（`DONE:WAVE3_BROWSER_OK`）。
        - 6 规范协议 + 遗留 `npm` 升级 + `gzip`/`zstd` + 真实 DeepSeek Flash 多模态：10/10 协议矩阵与遗留 `npm` 切换发现/连通测试通过；真实 `deepseek-flash` 通过规范 AI SDK v7 `file` 分片读取真实 `cua-driver@0.84.1` 窗口 PNG 并准确识别 `READY_TO_CLICK`（`finishReason: "stop"`，`aiSdkDeprecationWarnings: 0`）。
        - 可见窗口 GUI 实操验收（Node.js Playwright `headless: false`，隔离端口 `15973`）：预置仅含旧 `npm: "@ai-sdk/anthropic"` 的自定义服务商，可见界面编辑并切换默认协议为 `OpenAI 兼容 Chat`，点击更新后界面卡片立即刷新为 `协议: OpenAI 兼容 Chat`，落盘配置确认 `protocol: "openai-chat"` 且旧 `npm` 已清除，人工审阅 3 张全流程截图，0 控制台/页面报错。
  - **第二轮全面横向审计、跨模块扫雷与彻底修复（2026-12-23）**：
    - **77 个跨模块隔离测试文件全扫 + 逐插件/流式/几何深审，暴露并根治 7 项新缺陷**：
      1. **非规范 `sessionID` 触发同步 Zod 抛错导致内存/辅助 LLM 请求崩溃**（`session/llm.ts`）：Wave 1 将 `Session.get(input.sessionID)` 移出 `try/catch` 后，因 `Session.get` 使用 `fn(Identifier.schema("session"), ...)` 在进入异步函数前同步抛 `ZodError`，导致 `.catch(() => undefined)` 失效、`memory-attribution` 等非 `ses_*` 辅助请求直接崩溃。现以 `Identifier.isCanonical("session", ...)` 前置守卫当前与父会话读取，零异常吞咽。
      2. **GitHub Copilot 启用 `gzip`/`zstd` 请求压缩时漏判视觉请求头**（`plugin/github-copilot/copilot.ts`）：`provider-language.ts` 先执行 `prepareProviderRequest` 将 JSON 请求体压缩为 `Uint8Array` 并写入 `Content-Encoding`，随后进入 Copilot 自定义 `fetch`；原代码仅在 `typeof init?.body === "string"` 时解析 JSON，导致压缩态丢失 `Copilot-Vision-Request: true`。现按 `Content-Encoding` 解码 `gzip`/`zstd` 字节体后再判定视觉载荷。
      3. **Window 无坐标 `scroll` 契约割裂**（`computer-use/geometry.ts`、`computer-use/backend.ts`）：`ComputerActionSchema` 将 `scroll` 的 `x`/`y` 声明为可选，驱动 `callTool("scroll", ...)` 原生支持窗口无坐标滚动，但 `geometry.ts` 强制要求像素坐标且 `backend.ts` 仅走要求 `x/y` 必填的类型化 `driver.scroll`。现允许 `scope: "window"` 无 `x`/`y` 滚动直接透传树观察（无需截图）并经 `callTool("scroll", ...)` 精确派发，同时对单缺坐标与桌面无坐标滚动维持 `COMPUTER_INPUT_OUT_OF_BOUNDS` 严格拒斥。
      4. **7 个 OAuth 插件缺少空凭据空安全守卫**（`plugin/{google-ai-plan,github-copilot/copilot,snowflake-cortex,litellm,openai/codex,xai,digitalocean}.ts`）：当 `getAuth()` 返回 `undefined`（如请求中途断开或直接加载）时直接解引用 `.type` 抛 `TypeError`，且 `google-ai-plan.ts` 响应体取消缺少 `.catch`。现统一补齐空守卫，返回 `{}` 或抛出明确的业务错误。
      5. **OpenAI 原生 `computer_call` 双向滚动展开越界**（`computer-use/protocol.ts`）：单个双向 `scroll` 展开为 2 个驱动动作，10–15 动作原生批次展开后可能超过 `ComputerActParamsSchema` 原 `.max(15)` 上限；现提升至 `.max(30)`。
      6. **请求体流阶段残留已释放的头超时信号**（`provider/provider-language.ts`）：`headerActivity.dispose()` 后仍将已释放的 `headerActivity.signal` 传入 `fetchActivity` 与体流包装；现分离 `baseSignal`，在头阶段结束并校验中止后恢复 `opts.signal = baseSignal`。
      7. **过期跨模块序列化断言更新**（`test/provider-projection-isolation.test.ts`）：按当前规范为 `@ai-sdk/cerebras` 的序列化 `api` 断言补齐 `protocol: "openai-chat"`。
    - **第二轮全量复验结果**：
      - **77 个跨模块隔离测试全清零 + 新增正向契约测试全绿**：`provider-error-request-attribution` 3/3、`provider-projection-isolation` 13/13、`protocol-wire` 23/23（110 断言，含 `gzip`/`zstd` Copilot 视觉头、7 插件空凭据契约与体流取消）、`geometry` 3/3、`driver-payload` 8/8、`native-action-mapping` 4/4，以及 15 项受影响回归全数通过。
      - **真实 Windows 11 桌面 CUA 实测复验**：在隔离 WinForms 应用的纯树观察（`include_screenshot: false`）下执行无坐标 Window `scroll(up, 4)`，实测物理生效（`ListBox` `topIndex` 由 `24` 滚回 `12`），其余 Zoom 点击、前台键盘、`Ctrl+Click` 与桌面多点击批次全通过。
      - **8 项静态与拓扑门禁全绿**：`check:ai-runtime`、`check:sdk-imports`、`check:database-migrations`、`check:package-topology`、`check:architecture-index`、`check:module-topology`（1,904 模块，静态/动态/服务端循环全为 0，11 clean imports）、`docs:check`（471 ops, 28 groups）与 `api:routes-check`（7 rules, 68 files, 14 streams）全通过；`packages/opencorvus` `typecheck` 确认本轮全部改动文件零报错。
  - **已知剩余外部边界**：真实 OpenAI Responses 原生 `computer` 云端线路尚未在本机执行实网调用（本地已通过真实 `@ai-sdk/openai@4.0.143` 流式线格式、回放、滚动与安全审批正向契约测试）；`@trycua/cua-driver@0.84.1` 暂不支持连续多点拖放轨迹与滚动修饰键，运行时继续按契约返回明确 `COMPUTER_UNSUPPORTED_ACTION`。

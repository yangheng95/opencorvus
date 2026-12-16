# OpenCorvus 兼容 DeepSeek Harness 插件的可行性调查

## Recall

- 用户原话为“当前的插件系统很久没有维护了，我相兼容dsh的插件系统，调查看可行性”。按本仓库已有对标记录，dsh 指 DeepSeek Harness（下称 DSH）。目标是让 OpenCorvus 用户复用现成的 DSH 插件。本次只调查，不替换插件运行时。
- 验收看三件事。原包能否加载并得到真实工具结果，哪些服务和生命周期可以复用，哪些能力会改变宿主权限、任务或数据归属。区分源码推断、隔离实验和完整产品验收。
- 硬约束包括单一配置和执行来源、当前项目实例隔离、工具授权和取消、插件显式信任、候选配置检查与正式激活分离。调查不读取用户 DSH 配置和凭据，不在用户项目内安装插件，不改产品、持久格式、用户界面、模型请求或发布版本。未委托其他代理。
- 基线为 OpenCorvus `3433d4d88` 与 [DSH 0.3.0-rc.3 预发布版](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)。已读 [扩展架构](../../current/architecture/04-extensions.md)、[配置架构](../../current/architecture/05-config.md)、[可逆扩展容器决策](2026-12-12-harness-step14-extension-host-and-runtime-profiles.md)、项目插件加载器、公开插件类型、工具注册表和扩展容器测试。上游对照 [架构](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/architecture.zh.md)、[发布规则](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/user/develop/basic/publish.md)、[工具契约](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/core/tools/src/contracts.ts)。
- 全仓检索 `dsh`、`@deepseek-ai/dsh`、`cordis`、`ExtensionHost`、`registerToolProvider` 与 `Plugin.extensionTools`。已有对标和架构记录，生产插件入口集中在 `src/config/config.ts`、`src/plugin/index.ts`、`src/runtime/extension-host.ts` 与 `src/tool/registry.ts`（本记录的 `src/` 相对 `packages/opencorvus/`）。未找到已接入的 DSH 运行时。

## 调查方案

1. 从配置到插件导出、工具投影、权限和卸载逐段核对。用最近提交和调用点核实维护情况，区分公开插件接口和宿主内部能力。
2. 对照固定版本的组合包、工具、服务、事件和客户端实例，在独立临时目录检验官方示例。分别记录直接加载和最小接入实验的真实结果及未验证项。
3. 按用户能复用的插件类型给出建议、代价、停止条件和下一步验收。只提交本记录及索引，执行 `bun run docs:check` 和变更范围检查。

## 结论与适用范围

**建议有条件立项，先支持只注册独立工具的可信 DSH 插件。** 官方工具示例已经在隔离实验中保留原始代码，经临时接入后由 OpenCorvus 工具注册表执行并返回正确结果。当前产品直接加载该示例失败。要承诺“安装任意 DSH 组合包就能用”，还要实现其依赖的配置树、服务、客户端和运行时语义，工作量会接近嵌入另一套应用。

提交历史显示底层仍在维护。12 月 12 日已有可逆扩展设计，12 月 13 日的 `0a189781a` 修改了公开插件接口，12 月 16 日的 `7c519b9c9` 分离了候选配置与在用实例，`80c1dfac1` 修正了目标项目的钩子分发。更具体的缺口是外部插件拿不到内部的动态工具注册能力，公开插件工厂也不理解 DSH 的组合包。公开生态的活跃程度和用户最想复用的插件清单仍未知。

### 现有路径与根因

| 环节 | OpenCorvus 生产路径 | 兼容要补的部分 |
| --- | --- | --- |
| 发现与选择 | `src/config/config.ts:880` 扫描本地插件，按名称合并显式配置。`src/plugin/index.ts:647` 识别本机清单或模块。 | DSH 从 `package.json` 的 `dsh.bundle.patch` 进入有序配置层。一个组合包可能有多行、替换其他行，甚至入口完全没有导出。检查版本范围及共享依赖后才能确定可挂载范围。 |
| 部署 | `src/plugin/index.ts:339` 用 Bun 将依赖打进单文件，发布到独立缓存目录。 | 包目录、相对资源、共享模块实例都可能改变。仅加插件后缀或识别导出无法保留这些语义。 |
| 启动 | [公开接口](../../../packages/plugin/src/index.ts) 的 `PluginInput → Promise<Hooks>`。加载器逐个调用去重后的导出。公开 `service` 声明交给 `/plugin/:id/*` 请求路由。 | Cordis 识别 `name`、`inject`、`apply` 等导出，依赖就绪后才执行。服务是上下文对象，具有作用域和卸载语义。字符串、依赖列表不能被当作工厂，路由不能代替服务注入。 |
| 注册与执行 | [容器](../../../packages/opencorvus/src/runtime/extension-host.ts) 提供 `registerToolProvider`、`onDispose` 等内部能力。现有浏览器扩展已经使用该入口。[工具注册表](../../../packages/opencorvus/src/tool/registry.ts) 合并、检查重名并初始化 `Tool.Info`。 | DSH 的工具带输入结构、标准结果值、输出校验和 `output.render`。有些还依赖当前智能体、宿主、超时、提示和多模态内容。公开 `tool()` 辅助函数不等于插件获得了注册权限。 |
| 模型可见性 | [工具投影](../../../packages/opencorvus/src/tool/surface-resolver.ts) 根据当轮授权、角色和开关取得可见工具，再经 `PermissionAuthority.authorizeAndExecute` 执行。 | 注册成功只能证明工具在目录中。须从真实声明进入授权和模型请求，避免额外调用通道。 |
| 生命周期 | `Plugin.list(specifiers)` 可独立验证待保存的选择，只有正式项目实例挂载 `ExtensionHost`，负责清理。 | 依赖变化、项目切换和卸载时需撤销插件自身的注册。DSH 的持久会话事件、活跃智能体事件、工具拦截分别有不同语义，不能将名称相似的事件一律转发。 |

### 实验证据

在 Windows 上使用 Bun 1.4.3，在独立临时目录安装 `@deepseek-ai/cordis@4.2.1`、`@deepseek-ai/dsh-tools@0.3.0-rc.3` 和 `@deepseek-ai/dsh-experimental-badge-skill-bundle@0.3.0-rc.3`，禁用安装脚本。使用仓库的测试预加载环境与临时项目。未启动用户的 DSH 应用、接触模型账号或执行社区插件。

| 实验 | 实际观察 | 说明 |
| --- | --- | --- |
| 将[官方 greet 教程](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/user/develop/basic/tool.md)原始模块交给 `Plugin.list` 的本地文件选择 | `Cannot find module '../package.json'` | 追到 `@deepseek-ai/dsh-llm/lib/index.js:878`，其 `createRequire(import.meta.url)` 相对读取包版本。相同的动态读取仍在 Bun 构建结果中，基准目录已变成插件缓存。此次失败发生在调用工厂之前。 |
| 将官方徽章组合包的主入口交给相同加载器 | `Plugin module does not export a plugin factory` | [入口为空](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/experimental/badge-skill-bundle/src/index.ts)。按清单读取[补丁](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/experimental/badge-skill-bundle/cordis.patch.yml)，在真实 Cordis 上挂载 DSH 的 `SkillRegistry` 和[提供者](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/packages/experimental/skill-badge/src/index.ts)，取得 `dsh-badge` 正文 1299 个字符。只验证了 DSH 侧发现和读取。 |
| 保持示例和包目录不变，手动挂到隔离项目的 `Plugin.extensionHost()` | `ToolRegistry.all → initialize → execute({name: "Ada"})` 得到 `Hello, Ada!`，标准值和展示文本一致。重载后卸载记录为挂载、释放、挂载、释放。 | 实验用真实 Cordis 上下文注入仅实现 `tools.register` 的临时服务，用 `Tool.define` 转换参数、校验结果并调用原渲染函数。没有运行完整 DSH 工具流水线。实验代码未进入产品。 |

本次没有完成组合包自动安装、真实模型选用、权限交互、程序化工具调用、跨项目并发、打包后的桌面应用或界面验收。临时服务仅验证了当前样例的字符串输入输出，不能代表任意结构的无损转换。

既有 `test/runtime/extension-host.test.ts` 选取逆序释放、失败回滚、运行配置选择、事件复用和实例释放五项。初次运行的两个实例用例在 Rust 工具链同步和编译 Windows 进程监管程序时超时。使用本机已安装的 Rust 1.98.1 按仓库锁文件预编译该程序，再用 `OPENCORVUS_PROCESS_SUPERVISOR` 绑定同一程序重跑，五项通过，共 30 个断言。文档检查使用 `bun run docs:check`、`bun run check:architecture-index`。

### 对现成插件的影响

2026-12-16 按工具、协作、移动端和终端用途抽查六个公开包。下表链接指向精确版本的包清单。只核对声明，声明的依赖可能可选，不能据此推算整个市场的成功率。

| 样本 | 实际声明 | 首版判断 |
| --- | --- | --- |
| [ModLens 3.28.1](https://registry.npmjs.org/@liustack%2fmodlens/3.28.1)、[DSH Pocket 0.0.7](https://registry.npmjs.org/@awbuilds%2fdsh-pocket/0.0.7) | 均有组合补丁和网页客户端 | 工具接入无法交付原客户端体验。 |
| [Vision Toolkit 0.1.55](https://registry.npmjs.org/@anionex%2fdsh-vision-toolkit/0.1.55) | 工具、技能、附件、凭据、设置和网页插槽 | 需分别验证服务和资源归属。 |
| [Agent Teams 0.1.34](https://registry.npmjs.org/@nanmicoder%2fdsh-agent-teams/0.1.34) | 智能体、子智能体、提示、会话和网页客户端 | 干预调度和会话状态，超出工具接入。 |
| [dsh-cc-tui 0.4.2](https://registry.npmjs.org/dsh-cc-tui/0.4.2)、[dsh-tui 0.21.3](https://registry.npmjs.org/@deepseek-harness-tui%2fdsh-tui/0.21.3) | 终端、智能体、命令、会话等 | 完整运行需终端应用环境。 |

四个包有 `dsh.client.platform = web`。本仓库的 `overlayExport` 在生产代码中只查到类型和清单校验，未找到消费它的客户端挂载机制。即使工具执行成功，界面、命令、快捷键或状态栏也可能是包的主要功能。不能静默跳过这些部分然后显示安装成功。

## 建议的实现边界

1. **先做可解释的识别。** 由现有插件配置显式选择来源和固定版本。读取组合补丁、版本约束、条目和必须的服务，首批只接受可静态解释的新增条目。替换核心项、动态配置表达式、客户端和无法满足的依赖要指出具体原因。静态分析只能说明声明，执行代码前仍需明确信任。避免读取或改写用户的 DSH 个人配置。安装与检查分开，包内代码和安装脚本都有宿主执行权限。
2. **复用容器，限定工具契约。** 在现有加载器确定来源，保留包级解析、相对资源和一致的共享依赖。仅在正式项目实例挂载受其管理的 Cordis 上下文，由单一工具提供者将注册投影为 `Tool.Info`。首版接受经验证的参数和纯文本结果，保留原校验与渲染。不要把任意工具视作只读，不把单独的工具注册表当作授权来源。按调用传递取消和真实身份，卸载由 `ExtensionHost` 收回。候选检查不激活第二份服务。
3. **按目标插件补齐能力。** 纯技能资源可评估导入已有技能管理器。带 `ctx.skills` 的动态提供者需要单独验证资源、优先级与可见性。已独立提供 Model Context Protocol（模型上下文协议）服务的产品可以使用现有客户端，这只复用其工具。观察类事件须逐一证明载荷和时序一致。完整 DSH 会话、智能体、模型、权限替换和网页插槽不纳入这一步。

### 取舍和下一次验收

- **投入较小**的是只识别组合包并报告缺失能力，用户尚不能运行工具。**投入中等**的是上述独立工具接入，需要解决部署、共享依赖、语义转换、授权及生命周期。**投入最大**的是运行任意配置树。仅 DSH 原生 `ToolsService` 就依赖 `systemPrompt`，再依赖 `sessionProjections` 和 `sessionData`。嵌入全套运行时会引入第二套会话和执行控制，外置运行又要额外承担程序分发、进程回收及调用权限映射。官方 [DSH 包](https://registry.npmjs.org/@deepseek-ai%2fdsh/0.3.0-rc.3) 对 Node.js 版本有独立约束，Bun 中运行示例不能证明完整应用受支持。
- **继续条件**是找到有实际需求、只依赖已支持服务的真实发行包。下一步用至少一个未改源码的此类包，从安装、启用、角色授权、真实流式模型请求、返回值和错误、取消到禁用与重启复验。用两个项目验证同名工具独立，验证重载、注册失败回收、候选配置拒绝后原实例继续工作，以及打包版本的资源定位。对无法满足服务的包给出具体诊断。
- **停止条件**是优先目标均依赖客户端或智能体控制。这时应按实际用途单独评估原生移植或完整 DSH 应用互操作，不能用简单工具实验推算覆盖率或工期。

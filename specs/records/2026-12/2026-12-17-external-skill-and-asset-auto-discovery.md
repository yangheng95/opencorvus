# 全生态外部 Skill、指令、命令与 MCP 资产自动扫描及受控集成方案

> 日期：2026-12-17
> 范围：`packages/opencorvus`（`skill/{skill,manager,external,mounts}.ts`、`session/{instruction,system}.ts`、`config/config.ts`、`mcp/discovery.ts`、`server/routes/{mcp,global,skill}.ts`、`cli/cmd/mcp.ts`）、`packages/sdk`、`packages/overlay`（`services/{external-mcp-discovery,provider-discovery,extensions}.ts`、`components/{ProviderDiscoveryBanner.tsx,settings/SkillMarketPanel.tsx}`、`i18n/{en-US,zh-CN}.json`）与架构文档

## Recall

- **用户原始要求**：
  1. 「我想让opencorvus无缝扫描和集成codex，claude，dsh等等的skill和资产，需要考虑哪些问题， 现在做的怎么样，如何设计方案才能更完善？」
  2. 「你来给我专业分析与建议，我的理解不如你深入」
  3. 「好的」（确认采纳按工程投入产出比（ROI，Return on Investment）拍板的双轨分层方案：外部 Skill、指令与斜杠命令零拷贝实时直连 + 三级同源去重与方言宽容适配 + 跨生态 MCP（Model Context Protocol，模型上下文协议）静态发现、原生能力平替过滤与一键确认原子导入 + 专家团一键挂载与设置页诊断收口；明确排除高风险的外部 Hooks 自动混跑与 DSH（DeepSeek Harness，DeepSeek 开源智能体运行框架）Cordis 运行时嵌入）。
- **验收指标**：
  1. **外部 Skill 全生态扫描与三级同源去重**：自动覆盖项目级与全局级的 `.agents`（含 `$DSH_AGENTS_HOME`）、`.claude`、`.codex`（含 `$CODEX_HOME`）、`.dsh`（含 `$DSH_HOME` 及 DSH 配置中的 `customSkillDirs`）；物理同路径（`realpath` 一致）与同作用域规范化内容 SHA-256（Secure Hash Algorithm 256-bit，256 位安全散列算法）一致的跨工具同名 Skill 自动合并为单一条目并保留 `merged_locations` 与 `external_ecosystem` 标识；项目级外部 Skill 优先于全局级外部 Skill，不再因全局与项目同名或软链接双装触发误杀隔离（Quarantine）。
  2. **外部 Skill 方言宽容适配（严内宽外）**：保持内置与市场发布包严格校验不变；外部目录扫描支持无 YAML（YAML Ain't Markup Language，人类可读的数据序列化语言）头部或缺失 `name`/`description` 时的目录名与正文首段推断，支持单行标量未转义冒号容错重试，吸收 DSH `whenToUse`、Claude `argument-hint`/`allowed-tools` 与 Codex `agents/openai.yaml` 元数据进入检索索引，并将外部工具名（`Bash`、`Read`、`Edit`、`Grep` 等）自动映射为 OpenCorvus 标准工具 ID（Identifier，标识符），未知外部工具记入 `compatibility` 而非整包丢弃。
  3. **指令、外部斜杠命令与首轮上下文预算护栏**：全局指令补齐 `$CODEX_HOME/AGENTS.md` 与 `$DSH_HOME/AGENTS.md`；命令目录在低优先级只读兼容 `.claude/commands/**/*.md` 与 `$CODEX_HOME/prompts/**/*.md`（OpenCorvus 原生与 `.opencorvus/commands` 权威优先）；系统提示 `<available_skills>` 单条描述严格实施有界单行摘要截断（240 字符），保持会话首轮冻结基线以守护 KV Cache（Key-Value Cache，键值缓存）前缀命中率。
  4. **跨生态 MCP 静态发现、原生平替过滤与受控原子导入**：纯静态有界（单文件 `<= 256 KiB`、零外部 CLI（Command-Line Interface，命令行界面）子进程、零动态代码求值）扫描 Claude（`~/.claude.json`、`~/.claude/settings.json`、`<project>/.mcp.json`）、Codex（`$CODEX_HOME/config.toml`、`<project>/.codex/config.toml`）、DSH（`$DSH_HOME/profiles/*/cordis.patch.yml`、`<project>/.dsh/cordis.patch.yml`）与 Cursor（`~/.cursor/mcp.json`、`<project>/.cursor/mcp.json`）；HTTP（Hypertext Transfer Protocol，超文本传输协议）响应零明文密钥泄漏；自动识别已被原生内置 `vision_inspect`、`browser`、`computer` 及四大内置旗舰 Skill 覆盖的外部包并标记 `native_equivalent`；用户确认导入后原子写入全局或项目 `opencorvus.jsonc`。
  5. **专家团一键挂载、设置页诊断与会话引导闭环**：遵守架构文档对 `coding` 无目录与 `Expert Squad` 确定性 `projectionHash` 的既有公开契约，在 `SkillMount` 与设置页「技能」列表提供外部/默认 Skill 向当前活跃专家团的一键挂载能力；在 [SkillMarketPanel.tsx](../../../packages/overlay/src/components/settings/SkillMarketPanel.tsx) 展示外部生态来源徽标、同源合并路径、解析告警与「外部生态 MCP 自动发现」分组；在会话区复用现有单实例 `ProviderDiscoveryBanner` 容器协同提示可一键接入的外部 MCP 服务；CLI 支持 `opencorvus mcp scan [--json]`（别名 `discover`）。
  6. **测试、门禁与可见界面视觉验收**：聚焦正向单元测试与集成测试、`typecheck`、`api:routes-check`、`docs:check`、`check:module-topology`、`check:package-topology`、`check:expert-squad-topology`、`check:expert-squad-capabilities`、`check:architecture-index`、`overlay check:i18n`、`overlay check:css-tokens`、`overlay build` 全部通过，并使用 Node.js Playwright 有界面模式（`headless: false`）完成中英双语、明暗主题交互与截图人工视觉复核。
- **硬约束**：
  - 严守单一事实源：外部 Skill/指令/命令仅做只读投影、绝不写入外部工具目录；外部 MCP 仅在用户显式确认后写入 OpenCorvus 唯一权威配置 `opencorvus.jsonc`，不建立运行时第二套 MCP 配置源。
  - 严守架构契约：遵守 [capability-search-runtime.md](../../current/architecture/capability-search-runtime.md) 中“无目录所有者的原生角色（`coding`）暴露空许可域”及 `PromptProfileResolver` 专家团 `productionSkills` 仅由包清单与显式 `skill_mounts` 决定的确定性哈希契约。
  - 严禁宿主绑定与动态代码执行：TOML（Tom's Obvious, Minimal Language，极简配置文件格式）解析采用宿主中立纯 TypeScript 有界解析器（不绑定 `Bun.TOML`）；DSH YAML `!!js` 标签采用只读标量提取（严禁 `eval` / `Function`）。
  - 保护并行工作区既有修改（如 `packages/opencorvus/src/bun/index.ts`、`src/skill/builtin/**` 等未提交改动完好保留，提交仅纳入本任务精确范围）。
  - 未委托任何子代理。
- **已读资料与全仓搜索结果**：
  - 架构与历史记录：`specs/current/architecture/{04-extensions,05-config,06-provider,07-panel,capability-search-runtime}.md`、`specs/records/2026-12/{2026-12-16-local-auth-apikey-model-auto-discovery,2026-12-16-dsh-plugin-feasibility,2026-12-16-dsh-tool-plugins,2026-12-16-builtin-flagship-community-capabilities}.md`。
  - 后端源码：`packages/opencorvus/src/skill/{skill,manager,mounts,eligibility,required-tools,name,discovery}.ts`、`src/tool/{skill,surface-resolver}.ts`、`src/session/{instruction,system,conversation-turn-adapter}.ts`、`src/conversation/capability.ts`、`src/capability/rules.ts`、`src/config/{config,paths,markdown,mcp-schema,update-global}.ts`、`src/util/frontmatter.ts`、`src/provider/discovery.ts`、`src/mcp/index.ts`、`src/command/index.ts`、`src/hooks/index.ts`、`src/flag/flag.ts`、`src/server/routes/{skill,mcp,provider,global}.ts`、`src/cli/cmd/{mcp,auth}.ts`。
  - 前端源码与门禁：`packages/overlay/src/components/{ProviderDiscoveryBanner.tsx,settings/SkillMarketPanel.tsx,settings/ProvidersPanel.tsx,settings/layout.tsx}`、`packages/opencorvus/script/check/{module-topology,routes,expert-squad-capabilities}.ts`。
  - 全仓检索 `EXTERNAL_DIRS`、`ProviderDiscovery`、`duplicate_external_skill`、`invalid_external_skill`、`CONVERSATION_AGENT_IDS`、`skill_mounts`、`productionSkills`，核实全部调用点与现存测试断言。

---

## 一、问题深度与影响面分析

### 1.1 现状现象与根因

1. **外部 Skill 扫描覆盖不全且极易因方言差异或双装被误杀**：
   - **直接触发点**：`src/skill/skill.ts` 中 `EXTERNAL_DIRS = [".claude", ".agents", ".codex"]` 漏掉 `.dsh` 及 `$CODEX_HOME`、`$DSH_HOME`、`$DSH_AGENTS_HOME`；`addExternalSkill` 对全局与项目共用同一个 `externalLocations` 表且仅按路径字符串判重；`parseDefinition` 与 `SkillRequiredTools` 强制要求 OpenCorvus 原生必填字段和精确小写工具 ID。
   - **数据与控制流根因**：
     - 当用户通过 `npx skills add` 或软链接同时在 `~/.claude/skills/foo` 与 `~/.agents/skills/foo` 安装同一 Skill，或同时拥有全局 `~/.claude/skills/foo` 与项目 `.claude/skills/foo` 时，`addExternalSkill` 将二者均判定为歧义冲突塞入 `quarantinedExternalLocations` 并彻底删除，导致合法资产全部失效；
     - 外部生态（Claude Code 无 YAML 头或 `allowed-tools: Bash, Read`、DSH `whenToUse` 与单行未加引号冒号、Codex `agents/openai.yaml`）未经过外部兼容归一化层直接送入内部严格 Schema，导致静默降级为后台日志警告；
     - `SkillManager` 的 `installationSource` 与 `trustFor` 仅用固定路径子串 `/.claude/`、`/.agents/`、`/.codex/` 分类，导致自定义环境变量路径（如 `$CODEX_HOME`、`$DSH_HOME`）或 `.dsh` 目录落入 `unknown`。
2. **外部配套 MCP 服务与斜杠命令未打通，且缺少原生平替识别**：
   - **根因**：`Config` 仅读取 `.opencorvus/` 下的 `opencorvus.jsonc` 与 `{command,commands}/**/*.md`，缺少对 Claude JSON（JavaScript Object Notation，JavaScript 对象表示法）、Codex TOML、DSH Cordis YAML 补丁与 Cursor `mcp.json` 的静态只读发现与一键受控转换器，用户迁移后依赖 MCP 的外部 Skill 无法执行；同时缺少对 `dsh-vision-toolkit` 等已原生内建能力的等价识别。
3. **设置页诊断可见性与专家团挂载便捷性不足**：
   - **根因**：`Skill.Info` 未携带 `external_ecosystem` 与 `merged_locations` 元数据，前端列表仅显示“已加载”，用户无法分辨 Skill 来自哪个外部工具，也无法一键将外部发现的 Skill 批量挂载至当前活跃专家团的可挂载角色。

### 1.2 影响面与边界排除

| 维度 | 触及模块 / 文件 | 变更内容与契约兼容性 |
| --- | --- | --- |
| 外部 Skill 宽容解析与去重 | `src/skill/external.ts`（新增）、`src/skill/skill.ts`、`src/skill/manager.ts` | 新增外部根目录解析、安全 YAML 恢复、缺省字段推断、工具名映射与三级同源去重；`Skill.Info` 增加可选 `external_ecosystem` 与 `merged_locations` 字段（向后兼容全部既有消费者）。 |
| 指令、命令与系统提示预算 | `src/session/instruction.ts`、`src/session/system.ts`、`src/config/config.ts` | 全局指令增加 `$CODEX_HOME/AGENTS.md` 与 `$DSH_HOME/AGENTS.md`；命令加载在低优先级合入外部 `.claude/commands` 与 `$CODEX_HOME/prompts`；`<available_skills>` 单行描述限制 240 字符。 |
| 专家团批量挂载辅助 | `src/skill/mounts.ts`、`src/server/routes/skill.ts` | 新增 `SkillMount.mountDefaultSkillToSquad`（一次性将该默认/外部 Skill 写入指定专家团所有 `skill_mountable` 且工具兼容角色的 `skill_mounts` 覆盖），保持 `PromptProfileResolver` 无覆盖时的确定性 `projectionHash` 零变化。 |
| 跨生态 MCP 静态发现与导入 | `src/mcp/discovery.ts`（新增）、`src/server/routes/{mcp,global}.ts`、`src/cli/cmd/mcp.ts` | 宿主中立静态扫描 Claude/Codex/DSH/Cursor MCP 定义、原生能力平替识别、脱敏指纹忽略持久化与一键原子导入全局/项目 `opencorvus.jsonc`。 |
| SDK 与公开 API 文档 | `packages/sdk/openapi.json`、`packages/sdk/js/src/gen/**`、`docs/` | 重新生成 OpenAPI、JavaScript SDK（Software Development Kit，软件开发工具包）与双语 API（Application Programming Interface，应用程序编程接口）文档。 |
| 前端工作台 UI（User Interface，用户界面） | `packages/overlay/src/services/external-mcp-discovery.ts`（新增）、`ProviderDiscoveryBanner.tsx`、`SkillMarketPanel.tsx`、`i18n/{en-US,zh-CN}.json` | 会话横幅单容器协同引导可导入外部 MCP；技能面板显示生态徽标、合并路径与“挂载至当前专家团”；MCP 面板新增“外部生态 MCP 自动发现”与一键导入。 |
| 数据库 Schema / 原生 `coding` 角色 | **明确排除（不适用）** | 无 SQLite 表结构变更（忽略指纹持久化于 `Global.Path.data/external-asset-discovery-state.json`）；不修改 `coding` 原生空目录契约或专家团默认静态清单。 |

---

## 二、详细架构与模块设计

### 2.1 Track A：外部 Skill 宽容直连、三级去重与指令/命令协同

1. **外部生态根目录解析（`packages/opencorvus/src/skill/external.ts`）**：
   - 定义 `ExternalSkillEcosystem = z.enum(["agents", "claude", "codex", "dsh"])`（确定性同级优先级：`agents` > `claude` > `codex` > `dsh`）。
   - **全局根目录**：
     - `agents`：`$DSH_AGENTS_HOME`（非空展开 `~/`）或 `~/.agents`；
     - `claude`：`~/.claude`；
     - `codex`：`$CODEX_HOME` 或 `~/.codex`；
     - `dsh`：`$DSH_HOME` 或 `~/.dsh`，并静态有界读取 `$DSH_HOME/config.{yaml,yml}` 及 `$DSH_HOME/profiles/*/cordis.patch.yml` 中 `@deepseek-ai/dsh-skill-filesystem` 声明的 `customSkillDirs`。
   - **项目根目录**：沿项目 `directory` 向 `worktree` 边界逐级查找 `.agents`、`.claude`、`.codex`、`.dsh`（靠近当前子目录的层级优先于上层祖先目录，项目作用域整体优先于全局作用域）。

2. **外部 `SKILL.md` 宽容解析器 `parseExternalSkillFile()`**：
   - **有界文件读取**：单 `SKILL.md` `<= 256 KiB`，同目录可选读取 `agents/openai.yaml`（`<= 64 KiB`）。
   - **安全 Frontmatter 解析与单行冒号修复**：
     - 无 `---` YAML 头时直接将全文视为正文，`data = {}`；
     - 标准 `ConfigMarkdown.parseText` 报 YAML 语法错误时，仅针对首块 `--- ... ---` 中已知单行键值（`name`、`description`、`whenToUse`、`when_to_use`、`argument-hint`、`argument_hint`、`license`、`compatibility`）未加引号且值内含 `: ` 的行安全包裹双引号后重试一次，彻底兼容 DSH 社区未转义冒号写法；仍失败则抛出带精确路径与原因的 `Skill.InvalidError`。
   - **字段补全与跨生态语义融合**：
     - `name`：缺失或空白时回退为 `SKILL.md` 所在父目录名；
     - `description`：缺失或空白时依次尝试 Codex `agents/openai.yaml` 的 `interface.short_description`、Markdown 正文首个非标题非代码块自然段、首个标题文本（规整空白并限长 300 字符）；
     - `aliases`：合并原 `aliases` 与 `agents/openai.yaml` 的 `interface.display_name`（去重）；
     - `metadata`：保留字符串键值，并将非空的 `whenToUse` / `when_to_use`、`argument-hint` 写入 `metadata.when_to_use` / `metadata.argument_hint`（同步纳入 `SkillTool` 搜索权重字段）；
     - `required_tools` 与 `allowed-tools` 归一化：支持字符串数组或逗号/空格分隔字符串（剥离 `Bash(git:*)` 括号修饰提取基础工具名），按确定性映射表转换：
       - `Bash` / `Shell` → `bash`
       - `Read` / `ReadFile` / `View` → `read`
       - `Edit` / `MultiEdit` / `StrReplace` / `NotebookEdit` → `edit`
       - `Write` / `WriteFile` / `CreateFile` → `write`
       - `ApplyPatch` → `apply_patch`
       - `Grep` / `Ripgrep` / `SearchCode` → `search_code`
       - `Glob` / `FindFiles` → `glob`
       - `LS` / `ListDir` → `list`
       - `WebFetch` / `Fetch` → `webfetch`
       - `WebSearch` → `websearch`
       - `TodoWrite` / `TodoRead` → `todo`
       - `Task` / `Agent` / `Subagent` → `delegate_agent`
       - `AskUserQuestion` → `question`
       - 已是合法 OpenCorvus 核心工具 ID 的直接保留；无法映射的外部专有工具名（如 `mcp__*`）汇总写入 `compatibility` 说明，不触发整包拒绝。

3. **三级同源去重算法（消除 Quarantine 双杀）**：
   - 分别收集 `project` 作用域与 `global` 作用域的外部候选，每个候选计算：
     - `realLocation`：`await Filesystem.realpath(match).catch(() => path.resolve(match))`（按 `Filesystem.normalizeForCompare` 比较）；
     - `contentDigest`：基于规范化 `name`、`description`、修剪行尾空白后的 `content` 以及同目录下直接附属文件相对路径名列表计算的领域隔离 SHA-256。
   - **同作用域内合并**：
     - 若新候选与已收纳同作用域候选 `realLocation` 相同 **或** `contentDigest` 相同：视为同源镜像，保留优先级更高的代表项，将另一路径追加至 `merged_locations`（去重排序），**不产生警告、不触发隔离**；
     - 若同作用域内两候选 `realLocation` 与 `contentDigest` 均不同：确认为真实异构同名冲突，移入该作用域 `quarantined` 并产生 `duplicate_external_skill` 警告。
   - **跨作用域合并（`project` vs `global`）**：
     - 先注册有效 `project` 外部候选（未被内置或显式 `.opencorvus` 覆盖者）；
     - 再扫描 `global` 外部候选：若 `project` 已存在同名外部 Skill，当 `realLocation` 或 `contentDigest` 一致时直接并入其 `merged_locations`；内容不同时以 `project` 版本为权威，对 `global` 版本记录 `external_skill_shadowed` 提示，绝不将 `project` 版本连坐删除。

4. **指令、外部命令与 `<available_skills>` 预算护栏**：
   - `src/session/instruction.ts`：`firstGlobalInstructionFile()` 在 `~/.claude/CLAUDE.md` 之后（受 `!Flag.OPENCORVUS_DISABLE_CLAUDE_CODE_PROMPT && !Flag.OPENCORVUS_DISABLE_EXTERNAL_SKILLS` 控制）依次探测 `$CODEX_HOME/AGENTS.md`（默认 `~/.codex/AGENTS.md`）与 `$DSH_HOME/AGENTS.md`（默认 `~/.dsh/AGENTS.md`）。
   - `src/config/config.ts`：新增低优先级只读外部命令扫描（当 `!Flag.OPENCORVUS_DISABLE_EXTERNAL_SKILLS` 时扫描全局 `~/.claude/commands/**/*.md`、`$CODEX_HOME/prompts/**/*.md` 及项目 `.claude/commands/**/*.md`），先放入底层，再由 OpenCorvus 全局/项目 `.opencorvus/{command,commands}` 与显式 `config.command` 覆盖；外部命令文件若 Frontmatter 非法仅记录 `log.warn` 跳过，绝不阻断项目配置加载。
   - `src/session/system.ts`：`renderSkillSection` 对每条 `- <name>: <description>` 的描述移除换行并截断至最多 `240` 个 UTF-16 安全字符（超出补 `…`），确保大量外部 Skill 同时生效时首轮系统提示体积可控。

5. **专家团一键挂载辅助（`SkillMount.mountDefaultSkillToSquad`）**：
   - 在 `src/skill/mounts.ts` 新增 `MountSkillBatchInput` 与 `SkillMount.mountDefaultSkill({ scope: "project", expertSquadID?, defaultSkillRef, override: boolean | null })`（路由 `POST /skill/mount/batch`）：
     - 自动读取目标（或当前活跃）专家团矩阵，找出所有 `skill_mountable === true`、`skill_tool_available === true` 且满足该 Skill `required_tools` 的角色，在单次 `Config.updateProjectPatch` 原子事务中写入 `skill_mounts[expertSquadID][agentID][defaultSkillRef]` 并返回最新 `SkillMount.Matrix`。

---

### 2.2 Track B：跨生态 MCP 静态发现、平替识别与受控导入（`packages/opencorvus/src/mcp/discovery.ts`）

1. **核心 Zod 数据契约（导出 OpenAPI `ref`）**：
   - `McpDiscoveryEcosystem`：`"claude" | "codex" | "dsh" | "cursor"`
   - `McpDiscoveryStatus`：`"importable" | "name_conflict" | "already_configured" | "native_equivalent" | "unsupported"`
   - `McpDiscoveryNativeEquivalent`：`{ kind: "tool" | "skill", id: string, title: string }`
   - `McpDiscoveryItem`：
     - `id: string`、`fingerprint: string`、`name: string`、`suggestedTargetName: string`
     - `ecosystem: McpDiscoveryEcosystem`、`sourceScope: "global" | "project"`、`sourceLabel: string`、`sourcePath: string`
     - `transport: "stdio" | "streamable-http" | "sse" | "unknown"`
     - `summary: string`（脱敏后的命令可执行文件名/包名或仅含协议+主机+路径、剥离查询串与凭据的远端端点）
     - `envVarNames: string[]`（仅变量名，零密钥值）
     - `status: McpDiscoveryStatus`、`reason?: string`、`nativeEquivalent?: McpDiscoveryNativeEquivalent`
     - `recommendedTargetScope: "global" | "project"`、`dismissed: boolean`
   - `McpDiscoveryReport`：`{ scannedAt: number, scope: "project" | "global", items: McpDiscoveryItem[], issues: Array<{ sourcePath: string, message: string }> }`
   - `McpDiscoveryImportInput`：`{ items: Array<{ targetID: string, targetName?: string }>, targetScope?: "global" | "project" }`
   - `McpDiscoveryImportResult`：`{ imported: Array<{ targetID: string, name: string, targetScope: "global" | "project" }>, skipped: Array<{ targetID: string, reason: string }> }`

2. **四类生态静态解析器与安全转换规则**：
   - **Claude Code**：只读解析 `~/.claude.json`（顶层 `mcpServers` 及匹配当前项目的 `projects[projectKey].mcpServers`）、`~/.claude/settings.json`（`mcpServers`）与 `<project>/.mcp.json`（`mcpServers` 或顶层服务映射）。
   - **OpenAI Codex**：实现宿主中立纯 TypeScript 有界 TOML 解析器解析 `$CODEX_HOME/config.toml` 与 `<project>/.codex/config.toml` 中的 `[mcp_servers.<name>]` 及子表 `[mcp_servers.<name>.env]`、`http_headers`、`env_http_headers`、`bearer_token_env_var`（将 `bearer_token_env_var = "X"` 转为 `headers: { Authorization: "Bearer {env:X}" }`，将 `env_http_headers = { H = "Y" }` 转为 `headers: { H: "{env:Y}" }`）。
   - **DeepSeek Harness（`dsh`）**：使用 `js-yaml` 自定义只读 Schema（注册 `!js` / `tag:yaml.org,2002:js` / `tag:yaml.org,2002:js/undefined` 等标量提取 Tag，**零代码执行**）解析 `$DSH_HOME/profiles/*/cordis.patch.yml` 与 `<project>/.dsh/cordis.patch.yml`：
     - 提取 `name === "@deepseek-ai/dsh-mcp-client"` 条目的 `config.{serverName,transport,command,args,url,headers,cwd}` 与 `env`（将 `process.env.VAR` 安全转写为 `{env:VAR}`）；
     - 扫描其他插件条目对照**原生能力平替字典**（`@anionex/dsh-vision-toolkit` / `dsh-vision-toolkit` → `vision_inspect`；`archify` → 内置 `archify` Skill；`open-design` → 内置 `open-design` Skill；`nuwa` → 内置 `nuwa` Skill；Playwright / Browser / Chrome DevTools MCP → 原生 `browser`；Computer Use / CUA MCP → 原生 `computer`），匹配项直接生成 `status: "native_equivalent"` 条目供界面透明展示。
   - **Cursor**：只读解析 `~/.cursor/mcp.json` 与 `<project>/.cursor/mcp.json`（将 `${env:VAR}` 转写为 `{env:VAR}`，`${workspaceFolder}` 展开为当前项目目录）。
   - **与当前已配置 MCP 比对**：
     - 若 `Config.Info.mcp` 中已存在同逻辑签名（命令参数或归一化远端地址相同）的服务，标记 `already_configured`；
     - 若名称已被不同配置占用，标记 `name_conflict` 并自动生成 `<ecosystem>-<name>` 作为 `suggestedTargetName`；
     - 若远端显式声明旧式 `type: "sse"`，转为 OpenCorvus 原生支持的 `type: "remote", transport: "sse"`（OpenCorvus `McpRemote` 原生支持 `transport: "streamable-http" | "sse"`！）。

3. **安全落盘与忽略状态持久化**：
   - 忽略指纹与已导入状态存储于 `Global.Path.data/external-asset-discovery-state.json`（使用 `withSharedJsonFactLock` 跨进程保护，512 条 LRU（Least Recently Used，最近最少使用）上限）。
   - **防明文密钥入库**：
     - 导入至 `global` 作用域（推荐默认）：通过 `updateGlobalConfigPatchAtomic` 写入用户主目录全局 `opencorvus.jsonc`，环境变量占位符统一转写为 `{env:VAR}`；
     - 导入至 `project` 作用域：若源配置包含字面量静态远端认证头（如硬编码 `Authorization: Bearer sk-...`），自动拆分为无密钥的 `McpRemote` 配置 + `MCP.configure` 安全凭据仓落盘，若 stdio `environment` 含有疑似字面量密钥但当前进程/环境已存在同名变量则优先转为 `{env:KEY}`，从根源防止明文密钥污染项目 Git 仓库。

4. **HTTP 路由与 CLI**：
   - 项目级（`src/server/routes/mcp.ts`）：`GET /mcp/discovery`、`POST /mcp/discovery/import`、`POST /mcp/discovery/dismiss`；
   - 全局级（`src/server/routes/global.ts`）：`GET /global/mcp/discovery`、`POST /global/mcp/discovery/import`、`POST /global/mcp/discovery/dismiss`；
   - CLI（`src/cli/cmd/mcp.ts`）：新增 `opencorvus mcp scan [--json] [--import-all] [--scope global|project]`（别名 `discover`）。

---

### 2.3 前端工作台集成（`packages/overlay`）

1. **响应式服务层（`src/services/external-mcp-discovery.ts`）**：
   - 绑定 `ApiAuthority` 与当前项目目录自动拉取 `McpDiscoveryReport`；提供 `scanExternalMcp`、`importDiscoveredMcp`、`dismissDiscoveredMcp`，导入成功后触发资源刷新与即时反馈。
2. **会话区聚合引导横幅（`src/components/ProviderDiscoveryBanner.tsx`）**：
   - 不新建第二个横幅组件，直接在既有 `ProviderDiscoveryBanner` 同一卡片列表内聚合未忽略的 `importable` 外部 MCP 摘要（如“检测到来自 Claude / Codex / DSH 的 `N` 个外部 MCP 工具服务”），右侧提供「一键导入」或「查看详情」（直达「设置 → MCP」）及统一忽略持久化。
3. **「技能与 MCP」设置面板升级（`src/components/settings/SkillMarketPanel.tsx`）**：
   - **技能页**：
     - 标题行右侧徽标精确区分 `内置`、`Claude`、`Codex`、`DSH`、`Agents`、`市场`、`Git`、`本地`；
     - 展开详情展示合并的同源路径清单（`merged_locations`）、兼容性工具提示（`compatibility`），并在已选项目下提供「挂载到当前专家团」快捷按钮；
   - **MCP 页**：
     - 顶部动作区新增「扫描外部配置」按钮；
     - 已配置状态上方展示「外部生态 MCP 自动发现」分组，列出 `importable`、`name_conflict`（一键以建议前缀名导入）、`native_equivalent`（展示“已由原生 `vision_inspect` / `browser` / `computer` 覆盖”标签）与解析诊断，遵循 Corvus Satin 极简扁平单色设计令牌。

---

## 三、验证计划

1. **聚焦正向单元测试与集成测试**（`packages/opencorvus/test/skill/external-skill-discovery.test.ts` 与 `packages/opencorvus/test/mcp/mcp-discovery.test.ts`）：
   - 验证 `.claude`、`.codex`（含 `$CODEX_HOME`）、`.dsh`（含 `$DSH_HOME` 与 `customSkillDirs`）、`.agents`（含 `$DSH_AGENTS_HOME`）四类目录的外部 Skill 发现与 `external_ecosystem` 准确归类；
   - 验证无 Frontmatter、缺省 `name`/`description`、DSH 未加引号冒号与 `whenToUse`、Codex `agents/openai.yaml`、外部工具名（`Bash`/`Read`/`Grep` 等）映射及未知外部工具写入 `compatibility` 的正向解析结果；
   - 验证软链接同源（`realpath` 一致）、多目录相同内容（SHA-256 一致）自动合并至 `merged_locations`，项目级覆盖全局级，以及同级异构冲突产生 `duplicate_external_skill` 警告；
   - 验证 `SkillMount.mountDefaultSkill` 将外部发现的 Skill 一键挂载至当前活跃专家团兼容角色并在 `SkillTool` 搜索与加载中立即可见；
   - 验证 Claude JSON、Codex TOML、DSH `cordis.patch.yml`（含 `!!js process.env.X` 零执行安全转写與 `dsh-vision-toolkit` 原生平替识别）、Cursor `mcp.json` 的静态扫描、响应体密钥脱敏、重名冲突前缀建议、跨进程忽略指纹持久化与一键导入全局/项目配置端到端契约。
2. **全套静态与架构门禁**：
   - `bun run typecheck`
   - `bun run api:routes-check`
   - `bun run docs:check`
   - `bun run check:module-topology`
   - `bun run check:package-topology`
   - `bun run check:expert-squad-topology`
   - `bun run check:expert-squad-capabilities`
   - `bun run check:architecture-index`
   - `bun run --cwd packages/overlay check:i18n`
   - `bun run --cwd packages/overlay check:css-tokens`
   - `bun run --cwd packages/overlay build`
3. **可见浏览器 GUI（Graphical User Interface，图形用户界面）交互与人工视觉验收**：
   - 在隔离 `OPENCORVUS_HOME` 及模拟外部生态目录（含 `.claude`、`.codex`、`.dsh`、`.agents` 技能与 MCP 配置）下启动开发服务，使用 Node.js Playwright 有界面模式（`headless: false`）打开 `http://localhost:<port>/ui`：
     - 核查会话区聚合发现横幅的一键导入外部 MCP 与忽略交互；
     - 核查「设置 → 技能」中的 `Claude` / `Codex` / `DSH` / `Agents` 徽标、同源合并路径展示及一键挂载至当前专家团；
     - 核查「设置 → MCP」中的「外部生态 MCP 自动发现」分组（可导入项、重名加前缀导入、原生能力平替标签）与导入后状态联动；
     - 实拍中英文（`zh-CN` / `en-US`）与明暗（Light / Dark）主题截图并通过 `read_file` 人工逐张复核。


---

## 四、实施落地与验证结果

1. **后端双轨能力与 SDK 契约同步**：
   - 落地 `packages/opencorvus/src/util/{external-homes,safe-cordis-yaml,simple-toml}.ts`、`src/skill/external.ts` 与 `src/mcp/discovery.ts`；
   - 更新 `src/skill/{skill,manager,mounts}.ts`（`external_ecosystem`、`merged_locations`、三级同源去重、外部目录严格 `writable: false` 只读投影、`SkillMount.mountDefaultSkillToSquad`）、`src/tool/skill.ts`（索引 `metadata.when_to_use` 与 `metadata.argument_hint`）、`src/session/{instruction,runtime-context}.ts`（兼容 `$CODEX_HOME/AGENTS.md` 与 `$DSH_HOME/AGENTS.md`，`<available_skills>` 单行 240 字符有界摘要）、`src/command/index.ts`（低优先级只读兼容 `$CODEX_HOME/prompts` 与 `.claude/commands`）；
   - 新增对称 HTTP 路由 `GET/POST /mcp/discovery*`、`GET/POST /global/mcp/discovery*`、`POST /skill/mount/batch` 及 CLI 命令 `opencorvus mcp scan [--json] [--import-all] [--scope global|project]`（别名 `discover`），同步生成 OpenAPI、`@opencorvus-ai/sdk` 与中英双语 API 参考文档，并更新架构事实源 [04-extensions.md](../../current/architecture/04-extensions.md)。
2. **Overlay 工作台体验**：
   - 新增 `packages/overlay/src/services/external-mcp-discovery.ts`，在 [ProviderDiscoveryBanner.tsx](../../../packages/overlay/src/components/ProviderDiscoveryBanner.tsx) 同一单实例容器内协同展示未忽略的外部 MCP 摘要及「一键导入 / 查看详情 / 忽略」动作；
   - 升级 [SkillMarketPanel.tsx](../../../packages/overlay/src/components/settings/SkillMarketPanel.tsx)，在技能库列表展示 `Claude` / `Codex` / `DSH` / `Agents` / `内置` 徽标、同源合并路径、工具兼容性提示与「挂载到当前专家团」按钮，在 MCP 面板提供「扫描外部配置」与「外部生态 MCP 自动发现」（支持一键导入、同名冲突前缀导入及原生能力平替标签展示），补齐 `zh-CN` / `en-US` 全部国际化词条。
3. **测试、静态门禁与可见 GUI 视觉验收证据**：
   - 聚焦正向测试：`bun test packages/opencorvus/test/skill/external-skill-discovery.test.ts`（3/3 通过，32 项正向断言）、`bun test packages/opencorvus/test/mcp/mcp-discovery.test.ts`（2/2 通过，25 项正向断言）、`bun test packages/opencorvus/test/skill-source-trust-identity.test.ts`（通过）、`bun test packages/opencorvus/test/capability/native-skill-base.test.ts`（3/3 通过）；
   - 静态与拓扑门禁：`api:routes-check`、`docs:check`、`check:package-topology`、`check:module-topology`、`check:expert-squad-topology`、`check:expert-squad-capabilities`（123/123 通过）、`check:architecture-index`（20 篇当前文档全部有效）、`overlay check:i18n`（4,220 词条中英对齐）、`overlay check:css-tokens`、`overlay build` 与本任务全部触及包 `typecheck` 零诊断；
   - 可见界面视觉复核：在隔离运行环境下通过 Node.js Playwright 有界面模式（`headless: false`）实测并人工逐张复核 `zh-CN` 浅色（会话横幅聚合提示、MCP 自动发现 5 项分类、技能库生态徽标与专家团一键挂载回执）及 `en-US` 深色（Skill Library 英文深色展开态、MCP Connections 一键以 `claude-shared_db` 别名导入后的实时状态收敛）。

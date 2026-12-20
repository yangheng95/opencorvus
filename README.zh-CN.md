<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme-head-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme-head-light.svg" />
    <img src="assets/readme-head-light.svg" alt="OpenCorvus — 长程多专家团工程与研究 Harness" width="360" />
  </picture>
</p>

<h3 align="center">数小时复杂工程与研究，多专家团端到端核验交付。</h3>

<p align="center">
  面向长程复杂工作的开源多智能体 Harness：只需下发一份完整规格，OpenCorvus 即可统筹多支专业专家团自主完成一手数据取证、架构实现、独立对抗审计、自我修复与多形态成品交付。
</p>

<p align="center">
  <a href="https://github.com/yangheng95/opencorvus/releases"><img alt="最新版本" src="https://img.shields.io/github/v/release/yangheng95/opencorvus?include_prereleases&sort=semver&style=flat-square&label=release&color=111113" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/test.yml"><img alt="持续集成" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/test.yml?branch=main&style=flat-square&label=ci" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/codeql.yml?branch=main&style=flat-square&label=codeql" /></a>
  <a href="./LICENSE"><img alt="许可证：MIT" src="https://img.shields.io/github/license/yangheng95/opencorvus?style=flat-square&color=2554e8" /></a>
  <a href="https://bun.sh"><img alt="运行时：Bun 1.4.3" src="https://img.shields.io/badge/runtime-Bun%201.4.3-111113?style=flat-square&logo=bun&logoColor=white" /></a>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://opencorvus.com/zh-cn/">官方网站</a> ·
  <a href="https://opencorvus.com/zh-cn/download/">下载桌面端</a> ·
  <a href="https://opencorvus.com/zh-cn/start/quickstart/">快速开始</a> ·
  <a href="https://opencorvus.com/zh-cn/market/">122 支签名专家团</a> ·
  <a href="https://opencorvus.com/demos/meridian-quant/">在线量化回测终端</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/">交互式系统介绍</a> ·
  <a href="https://opencorvus.com/games/obsidian-bastion/">在线试玩《黑曜防线》</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/workbench-v0.2-dark-zh.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/workbench-v0.2-light-zh.png" />
    <img src="assets/workbench-v0.2-light-zh.png" alt="OpenCorvus v0.2 极简浅色与黑曜石深色桌面工作台" width="960" />
  </picture>
</p>

| `6h 31m` | `94.8%` | `122` | `87` |
| --- | --- | --- | --- |
| **单次不中断多专家团实跑**<br/>42 会话 · 2,411 轮推理 · 18 次无损压缩 · 0 异常中止 | **KV 提示词缓存命中率**<br/>3.12 亿输入 token 实测（稳态命中率达 `95.3%`） | **官方签名专家团**<br/>覆盖量化、全栈工程、学术审稿、安全审计与产品交付 | **原生接入模型服务商**<br/>MIT 开源自托管，打通桌面端、命令行与 13 类聊天渠道 |

---

## 为什么选择 OpenCorvus？

交互式编程副驾驶擅长分钟级局部改码，底层 Agent 开发框架则需要你从零搭建队列、压缩与审计状态机。**OpenCorvus** 开箱提供面向数小时复杂任务的完整运行底座、极简桌面工作台与独立对抗审计闭环。

| 对比维度 | 交互式编程助手 (Copilot / CLI) | 多智能体开发框架 (SDK / Graph) | **OpenCorvus 长程多专家团 Harness** |
| --- | --- | --- | --- |
| **时间跨度** | 单轮至数分钟，长上下文易漂移失焦 | 需自行构建持久化队列、上下文压缩与唤醒机制 | **3–6.5+ 小时连续自主推进**，稳态 `94.8%+` KV Cache 命中率 |
| **质量与核验** | 依赖同一执行者自评，由人工盯盘查错 | 需从零编写全部角色提示词与审计打回链路 | **独立对抗审计专家团**现场抓出缺陷并自动唤醒上游自修 |
| **崩溃与状态恢复** | 进程断开即丢失多步工作流上下文 | 持久化与并发隔离由业务代码自行承担 | **SQLite 持久化事件账本**断网/重启原地续跑，终态任务随时重开 |
| **交付形态** | 局部代码补丁与终端输出 | 仅提供代码库 API（无工作台与成品画布） | **可运行网页应用、活公式 Excel、出版级 PDF/PPTX 与可溯源主张账本** |

---

## 真实长程交付实录

以下三则旗舰案例均由单份书面委托书（`MISSION_BRIEF.md` / `GAME_BRIEF.md` / `PAPER_BRIEF.md`）驱动生成，全部提供在线交互成品与完整遥测档案供直接核验：

### 1. Meridian Systematic — 跨资产机构量化投研到上线平台一键落地
- **专家团编排：** 4 支专家团协同（`Research Studio` → `Advanced` → `Office Delivery` → `Internal Audit`）· **GPT-6.2 Sol**
- **实跑遥测：** 连续运行 **`6 小时 31 分`**（`42` 会话、`2,411` 轮推理、`3.12 亿` 输入 token）· **全量 KV Cache 命中率 `94.8%`**（稳态 `95.3%`）· `18/18` 次压缩零报错 · `0` 异常中止
- **独立对抗审计拦截：** 4 角色 `Internal Audit` 现场抓出组合净化交叉验证（CPCV）跨折状态泄漏（`MR-GOV-01`），自动唤醒上游提交 `d7bc7be` 完成分区隔离修复、重跑 `16` 项 pytest 全绿，并向投委会出具诚实否决结论（`DO NOT ALLOCATE`）
- **在线核验：** [打开零 CDN 在线量化回测终端](https://opencorvus.com/demos/meridian-quant/) · [下载 15 页投委会 PPTX](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx) · [下载 628K 活公式 Excel](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx) · [阅读工程实录](https://opencorvus.com/zh-cn/blog/meridian-quant/) · [完整技术档案](https://opencorvus.com/zh-cn/cases/meridian-quant/)

![Meridian Systematic 量化研究终端浅色中文界面：左侧实时调整四因子权重与交易成本，右侧毫秒级重算滚动样本外净值与水下回撤图](packages/web/public/media/showcase/case-meridian-overview-light-zh.png)

### 2. 《黑曜防线：弹道堡垒》— 单次不中断运行从零交付的可玩塔防游戏
- **专家团编排：** `Advanced` 单次不中断 Mission · **GPT-6.2 Sol**
- **实跑遥测：** 连续运行 **`3 小时 28 分`**（`20` 会话、`1,357` 轮推理）· **`87.2%` KV 缓存命中率** · `8` 个隔离 Git Worktree · `0` 手工补丁 · `0` 异常中止
- **同轮测试与视觉自修：** 独立编写并通过 `46/46` 项确定性单测（`1,513` 次断言），覆盖重力抛物线弹道、拆桥流场改道、多跳电网拓扑与 3 名多阶段 Boss；随后在同一次运行内启动可见 Chrome 完成 22 张截图视觉审查并自主修复 4 项交互细节
- **在线核验：** [立即在线试玩《黑曜防线》（`104 KB`）](https://opencorvus.com/games/obsidian-bastion/) · [阅读一次运行实录](https://opencorvus.com/zh-cn/blog/obsidian-bastion/) · [完整技术档案](https://opencorvus.com/zh-cn/cases/obsidian-bastion/)

![《黑曜防线：弹道堡垒》v2 断桥河湾实机战斗：炸毁上方熔岩桥触发实时流场改道，高地迫击炮发射重力抛物线拦截纵队](packages/web/public/media/showcase/case-obsidian-bastion-combat.png)

### 3. OpenCorvus 交互式自述系统论文（全链路撰写 → 同行审稿 → 定稿封版）
- **专家团编排：** 双专家团闭环（`Research Studio` ↔ 8 角色 `Academic Paper Review`）· **GPT-6.2 Sol**
- **实跑遥测：** 3 阶段累计 **`4 小时 34 分`**（`21` 会话），锚定主仓 `HEAD`（`ae772b1d5af8`：11 包、74 万行源码、28,800 组离线压缩实证）
- **独立审稿与单次定稿：** 8 位审稿角色输出 `11` 份审计文件（`0` Critical / `8` Major / `5` Minor）；Stage 3 单次 **`52 分 55 秒`**运行一次性修复全部 `13/13` 条审稿意见，同步交付 **`6.39 MB` 零依赖 Distill 风格交互式网页论文**（内置 `9,061` 条可溯源主张检索）与 **19 页 TeX Live 2025 双栏 PDF**（`0` 未定义引用）
- **在线核验：** [在线交互阅读网页论文](https://opencorvus.com/papers/self-authored-paper/) · [检索 9,061 条主张账本](https://opencorvus.com/papers/self-authored-paper/#ledger) · [打开 19 页 LaTeX PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [工程故事博客](https://opencorvus.com/zh-cn/blog/self-authored-paper/)

![OpenCorvus 交付的 6.39 MB 零外部依赖 Distill 风格交互式网页论文首页与 9,061 条可点击主张溯源芯片](packages/web/public/media/showcase/case-self-paper-html-hero-v2.png)

> 每则案例均如实记录特定模型、输入与工作区快照下的真实运行事实，而非对未知需求的普适承诺；点击各档案页可核查完整工具调用统计、代码差异与诚实边界。

---

## 核心架构能力

- **可组合签名专家团：** 内置与市场提供 `122` 支签名专家团即装即用，也支持 Dynamic 基于真实能力边界自动组建任务专家，灵活组合有向无环图（DAG）、局部打磨循环与条件分支（[SDK 与调度契约](specs/current/architecture/expert-squad-scheduling.md)）。
- **宿主独立取证与对抗复核：** 类型化产物附带完整出处，宿主层观测独立于智能体自述；事实核查、代码/数据完整性与可见浏览器视觉审查均作为具名阶段独立执行。
- **高缓存命中长程连续性：** 前缀稳定的上下文构建维持 `94%+` KV 缓存命中率；分段流式上下文压缩完整保留用户原始消息身份与关键约束，支撑数百轮推理不丢目标。
- **原生桌面工作台与安全沙箱：** 基于 Tauri + SolidJS 的极简桌面工作台内置 HTML、电子表格、PDF、演示文稿与架构图实时预览画布，配备双通道持久化会话队列、QuickJS WebAssembly 脚本沙箱及操作系统级 `workspace-write` / 域名访问策略。

---

## 快速开始

### 方式一：下载桌面端（Windows / macOS / Linux）

1. 前往 [**OpenCorvus 下载页**](https://opencorvus.com/zh-cn/download/) 获取对应平台安装包。
2. 接入任意受支持的 `87` 家模型服务商（本地密钥或自建推理端点）。
3. 选择项目目录（可自选专家团或启用自动匹配），提交清晰的目标与验收标准即可启动。

### 方式二：从源码构建与运行

需安装 [Bun 1.4.3](https://bun.sh)：

```bash
git clone https://github.com/yangheng95/opencorvus.git
cd opencorvus
bun install
bun run --cwd packages/opencorvus build
bun packages/opencorvus/src/index.ts doctor

# 启动本地服务并在浏览器打开工作台 http://127.0.0.1:7878/ui/
bun packages/opencorvus/src/index.ts serve
```

[完整安装指南](https://opencorvus.com/zh-cn/start/install/) · [快速开始文档](https://opencorvus.com/zh-cn/start/quickstart/) · [专家团市场](https://opencorvus.com/zh-cn/market/)

> 运行需要在线本地服务及可访问的模型服务商；重要权限审批与外部发布决定始终由你掌控。

---

## 深入阅读

- **架构与机制：** [长程 Harness 核心机制](https://opencorvus.com/zh-cn/blog/long-horizon/) · [多专家团如何接力协作](https://opencorvus.com/zh-cn/blog/squad-composition/) · [经你确认的专家团演进修订](https://opencorvus.com/zh-cn/blog/squad-evolution/)
- **基准与系统介绍：** [AutomationBench 评测](https://opencorvus.com/zh-cn/blog/automationbench/) · [OpenCorvus 系统介绍](https://opencorvus.com/zh-cn/blog/research/)
- **部署与实践：** [私有化部署与聊天渠道集成](https://opencorvus.com/zh-cn/blog/deployment-and-integrations/) · [选型建议与能力边界](https://opencorvus.com/zh-cn/blog/choosing-and-boundaries/)
- **社区与支持：** [官方文档](https://opencorvus.com/zh-cn/start/quickstart/) · [贡献指南](./CONTRIBUTING.md) · [问题反馈](https://github.com/yangheng95/opencorvus/issues)

## 开源致谢

OpenCorvus 从 [OpenCode](https://github.com/anomalyco/opencode) 代码库演进而来，
当前模型 Provider、GitHub Copilot 和 Provider 插件中仍保留了明确标注、持续同步的
OpenCode 工作。感谢 OpenCode 的维护者和贡献者奠定了这部分基础。

主要运行时和分发依赖包括：

- **运行时与 Agent 核心：** [Bun](https://github.com/oven-sh/bun)、
  [Vercel AI SDK](https://github.com/vercel/ai)、
  [Hono](https://github.com/honojs/hono) 和
  [Drizzle ORM](https://github.com/drizzle-team/drizzle-orm)。
- **开放互操作：** 官方
  [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)、
  [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) 和
  [Agent Client Protocol TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk)。
- **桌面应用：** [Tauri](https://github.com/tauri-apps/tauri)、
  [SolidJS](https://github.com/solidjs/solid) 和
  [Kobalte](https://github.com/kobaltedev/kobalte)。
- **执行与证据：** [Playwright](https://github.com/microsoft/playwright)、
  [CUA](https://github.com/trycua/cua) 和
  [OfficeCLI](https://github.com/iOfficeAI/OfficeCLI)。
- **随包交付的命令行运行时：** [Node.js](https://github.com/nodejs/node) 和
  [ripgrep](https://github.com/BurntSushi/ripgrep)。
- **交互式工作台：** [CodeMirror](https://github.com/codemirror/dev)、
  [xterm.js](https://github.com/xtermjs/xterm.js)、
  [Mermaid](https://github.com/mermaid-js/mermaid)、
  [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js)、
  [PDF.js](https://github.com/mozilla/pdf.js)、
  [Reveal.js](https://github.com/hakimel/reveal.js),
  [Vega-Lite](https://github.com/vega/vega-lite)、
  [Cytoscape.js](https://github.com/cytoscape/cytoscape.js) 和
  [Univer](https://github.com/dream-num/univer)。
- **内置能力来源：** 随产品提供的设计与访谈 Skill 分别改编自
  [Taste Skill](https://github.com/Leonxlnx/taste-skill) 和
  [Matt Pocock Skills](https://github.com/mattpocock/skills)。对应本地 Skill 仍保留来源与
  许可证文件。
- **文档：** [Astro](https://github.com/withastro/astro) 和
  [Starlight](https://github.com/withastro/starlight)。

完整依赖与声明见仓库清单和 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。各上游
项目仍遵循自己的许可证和商标规则。

## 许可证

[MIT](./LICENSE)

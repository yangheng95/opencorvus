<p align="center">
  <img src="assets/readme-head.png" alt="OpenCorvus" width="440" />
</p>

<h3 align="center">面向长程任务的开源 Agent Harness</h3>

<p align="center">
  <strong>一次运行，解决所有问题：交付一份完整规格，专家团自主完成调研、实现、独立复核、自我修复与成品交付。</strong>
</p>

<p align="center">
  <a href="https://github.com/yangheng95/opencorvus/releases"><img alt="最新版本" src="https://img.shields.io/github/v/release/yangheng95/opencorvus?include_prereleases&sort=semver&style=for-the-badge&label=release&color=2946d3" /></a>
  <a href="./LICENSE"><img alt="许可证" src="https://img.shields.io/github/license/yangheng95/opencorvus?style=for-the-badge&color=2946d3" /></a>
  <img alt="项目状态：Beta" src="https://img.shields.io/badge/status-beta-e04b22?style=for-the-badge" />
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/typecheck.yml"><img alt="类型检查" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/typecheck.yml?branch=main&style=for-the-badge&label=typecheck" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/codeql.yml?branch=main&style=for-the-badge&label=codeql" /></a>
</p>

<p align="center">
  <a href="https://opencorvus.com/zh-cn/"><img alt="文档" src="https://img.shields.io/badge/docs-opencorvus.com-111310?style=for-the-badge&logo=readthedocs&logoColor=white" /></a>
  <a href="https://bun.sh"><img alt="运行时：Bun" src="https://img.shields.io/badge/runtime-Bun%201.3-111310?style=for-the-badge&logo=bun&logoColor=white" /></a>
  <img alt="87 个模型供应商" src="https://img.shields.io/badge/model%20providers-87-2946d3?style=for-the-badge" />
  <a href="https://opencorvus.com/zh-cn/market/"><img alt="浏览专家团目录" src="https://img.shields.io/badge/expert%20squads-explore-2946d3?style=for-the-badge" /></a>
  <img alt="13 个聊天渠道" src="https://img.shields.io/badge/chat%20channels-13-2946d3?style=for-the-badge" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://opencorvus.com/zh-cn/">官方网站</a> ·
  <a href="https://opencorvus.com/demos/meridian-quant/">在线量化回测终端</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/">自述系统论文（HTML）</a> ·
  <a href="https://opencorvus.com/games/obsidian-bastion/">在线试玩《黑曜防线》</a> ·
  <a href="https://opencorvus.com/zh-cn/blog/meridian-quant/">量化一键落地故事</a> ·
  <a href="https://opencorvus.com/zh-cn/blog/self-authored-paper/">论文幕后故事</a> ·
  <a href="https://opencorvus.com/zh-cn/blog/obsidian-bastion/">游戏与框架进化故事</a> ·
  <a href="https://opencorvus.com/zh-cn/start/quickstart/">快速开始</a> ·
  <a href="https://opencorvus.com/zh-cn/download/">下载</a>
</p>

---

OpenCorvus 是面向长程复杂任务的开源 Agent Harness：把模型、工具、上下文与专家团协作放在同一套运行层中。

- **接力推进**：调研、实现与独立复核按职责衔接。
- **保留进度**：任务状态与上下文支持持续工作和中断后的恢复。
- **结果可核对**：工具调用、交互图表、交付卡片与代码差异全部留在工作记录中。

<p align="center">
  <img src="packages/web/public/media/showcase/case-long-horizon-mission-dark-zh.png" alt="OpenCorvus 最新极简暗色工作台展示 5 小时多专家 Research Studio 长程 Mission 与 150 项交付物" width="960" />
</p>

## 任务案例

[查看最新桌面工作台实拍、任务输入、模型与协作关系图](https://opencorvus.com/zh-cn/#gallery)：

| 案例 | 模式与模型 | 可核验结果与证据 |
| --- | --- | --- |
| **Meridian Systematic：跨资产机构量化投研到上线平台一键落地** | 多专家团（`Research Studio` + `Advanced` + `Office Delivery` + `Internal Audit`）· **GPT-6.2 Sol** | **6 小时 31 分、42 会话、2,411 轮、3.12 亿输入 token**：**全量 KV Cache 命中率 `94.8%`**（稳态 `95.3%`）、**`18/18` Compaction 零报错**、**`132` 次后台 `process` 零误杀**、**`36/54` 一步能力自动激活**、**`0` 异常中止**。单份委托书端到端打通 5 个机构买方部门：14 ETF + 4 FRED 真实市场数据冻结（`2,513` 交易日）、防过拟合 Python 引擎（16 项 pytest / 17 子测试）、**`449 KB` 零 CDN 在线量化回测终端**（`1.78e-15` Python–TS 对齐、中位 `4.94 ms`）、**`12.34 MB` 7 工作表活公式 Excel（`628,442` 公式）**、**15 页可编辑投委会 PPTX**（1,400 点 `1e-12` 对齐，封面诚实给出 `DO NOT ALLOCATE`）及 **27 KB 四路独立风控对抗审计**（现场抓出 CPCV 跨折状态泄漏 `MR-GOV-01` 并触发上游分区隔离修复 `d7bc7be`）。[打开在线量化终端](https://opencorvus.com/demos/meridian-quant/) · [下载 15 页 PPTX](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx) · [下载 628K 活公式 Excel](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx) · [94.8% KV Cache 与审计实录](https://opencorvus.com/zh-cn/blog/meridian-quant/) · [完整技术档案](https://opencorvus.com/zh-cn/cases/meridian-quant/) |
| **《黑曜防线：弹道堡垒》一次运行从零交付的可玩游戏** | `Advanced` 单次不中断 Mission · **GPT-6.2 Sol** | **单次不中断运行 3 小时 28 分**（`20` 个会话、`1,357` 轮推理、**`0` 报错**、**`0` 次 `MessageAbortedError`**、**`87.2%` KV 缓存**、`8` 个隔离 Git Worktree）：仅凭一份 `GAME_BRIEF.md`，零手工打补丁直接交付 **`104 KB`** 零外部依赖在线可玩游戏（`19` 文件、`3,331` 行代码）、**`46/46` 独立确定性单测（`1,513` 次断言）**，并在同一次运行内完成可见 Chrome 22 截图视觉核查与 4 项细节自主修复。[立即在线试玩（104 KB）](https://opencorvus.com/games/obsidian-bastion/) · [一次运行实录](https://opencorvus.com/zh-cn/blog/obsidian-bastion/) · [完整技术档案](https://opencorvus.com/zh-cn/cases/obsidian-bastion/) |
| **OpenCorvus 交互式自述系统论文（全链路撰写→审稿→定稿）** | 双专家团（`Research Studio` + 8 角色 `Academic Paper Review`）· **GPT-6.2 Sol** | 一份 `PAPER_BRIEF.md` 驱动全链路学术出版闭环（锚定主仓 `ae772b1d5af8`）：**`6.39 MB` 零依赖 Distill 风格交互式网页论文**（点击正文 `C01..CN` 芯片即时检索离线 **`9,061` 条主张账本**）、同步编译 **19 页 TeX Live 2025 双栏 PDF**（13,703 词、0 未定义引用）、5 张矢量图、8 角色独立同行审稿（**11 份审计文件**，`0` Critical / `8` Major / `5` Minor），并在 Stage 3 单次 **52 分 55 秒**运行中一次性修复全部 **13/13 意见**（**42 项交付物**）。[在线交互阅读论文](https://opencorvus.com/papers/self-authored-paper/) · [检索 9,061 条主张](https://opencorvus.com/papers/self-authored-paper/#ledger) · [打开 19 页 PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [工程故事博客](https://opencorvus.com/zh-cn/blog/self-authored-paper/) |

![Meridian Systematic 量化研究终端浅色中文界面：左侧实时调整四因子权重与交易成本，右侧毫秒级重算滚动样本外净值与水下回撤图](packages/web/public/media/showcase/case-meridian-overview-light-zh.png)

![《黑曜防线：弹道堡垒》v2 断桥河湾实机战斗：炸毁上方熔岩桥触发实时流场改道，高地迫击炮发射重力抛物线拦截纵队](packages/web/public/media/showcase/case-obsidian-bastion-combat.png)

![OpenCorvus 交付的 6.39 MB 零外部依赖 Distill 风格交互式网页论文首页与 9,061 条可点击主张溯源芯片](packages/web/public/media/showcase/case-self-paper-html-hero-v2.png)

> 每则案例均记录特定模型、输入与工作区下的真实运行事实，而非对未知需求的普适承诺；点击各证据页可查看完整工具统计、差异与诚实边界。

## 快速开始

[下载桌面端](https://opencorvus.com/zh-cn/download/) → 配置可访问的模型 → 选择项目（专家团可选）→ 提交目标和验收要求。

未手动选择专家团时，先搜索并核对已安装候选；有非常匹配的专家团就直接使用，否则由 Dynamic 自动组合专家，明确名称、职责和真实能力来源。手动选择时保持该团身份与能力。调度可组合有向无环图、局部循环和条件分支，预设工作流仅作参考。[SDK 与调度契约](specs/current/architecture/expert-squad-scheduling.md)。

也可以从源码开始：

```bash
git clone https://github.com/yangheng95/opencorvus.git
cd opencorvus
bun install
bun run --cwd packages/opencorvus build
bun packages/opencorvus/src/index.ts doctor
```

[完整安装指南](https://opencorvus.com/zh-cn/start/install/) · [专家团目录](https://opencorvus.com/zh-cn/market/)

运行需要在线的本地服务及可访问的模型供应商；结果取决于任务、模型与可用证据。重要权限和发布决定仍由你掌握。

## 深入阅读

详细内容已按主题整理到[博客](https://opencorvus.com/zh-cn/blog/)：

- [案例：多专家团如何协作](https://opencorvus.com/zh-cn/blog/squad-composition/)
- [机制：长程 Harness](https://opencorvus.com/zh-cn/blog/long-horizon/) · [专家团修订](https://opencorvus.com/zh-cn/blog/squad-evolution/)
- [研究：AutomationBench](https://opencorvus.com/zh-cn/blog/automationbench/) · [论文](https://opencorvus.com/zh-cn/blog/research/)
- [实践：部署与集成](https://opencorvus.com/zh-cn/blog/deployment-and-integrations/) · [选型与边界](https://opencorvus.com/zh-cn/blog/choosing-and-boundaries/)

[文档](https://opencorvus.com/zh-cn/start/quickstart/) · [贡献指南](./CONTRIBUTING.md) · [问题反馈](https://github.com/yangheng95/opencorvus/issues)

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
  [Reveal.js](https://github.com/hakimel/reveal.js)、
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

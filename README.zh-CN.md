<p align="center">
  <img src="assets/readme-head.png" alt="OpenCorvus" width="440" />
</p>

<h3 align="center">面向长程任务的开源 Agent Harness</h3>

<p align="center">
  <strong>让专家团接力推进长程复杂任务，保留工作进度，交出可核对的结果。</strong>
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
  <a href="https://opencorvus.com/papers/self-authored-paper/">自述系统论文（HTML）</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf">论文 PDF（19 页）</a> ·
  <a href="https://opencorvus.com/zh-cn/blog/self-authored-paper/">论文幕后博客</a> ·
  <a href="https://opencorvus.com/zh-cn/start/quickstart/">快速开始</a> ·
  <a href="https://opencorvus.com/zh-cn/download/">下载</a> ·
  <a href="https://opencorvus.com/zh-cn/market/">专家团</a>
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
| **OpenCorvus 自述学术系统论文（撰写 → 独立审稿 → v2 定稿）** | 双专家团（`Research Studio` + 8 角色 `Academic Paper Review`）· **GPT-6.2 Sol** | 累计 **4 小时 34 分**、跨 21 个 Agent 会话、锚定主仓提交 `ae772b1d5af8`：**TeX Live 2025 真实编译 19 页出版级双栏 PDF**（Libertinus + Inconsolata 排版、13,703 词、0 未定义引用）、**6.39 MB Distill 风格独立交互式 HTML 论文**、5 张出版级矢量图；经 8 角色独立同行审稿产出 **11 份审计文件**（`0` Critical / `8` Major / `5` Minor），并在 Camera-Ready v2 逐条修复全部 **13/13 意见**（附作者回复信、**42 项交付物**）。[在线阅读交互式论文](https://opencorvus.com/papers/self-authored-paper/) · [打开 19 页 PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [工程故事博客](https://opencorvus.com/zh-cn/blog/self-authored-paper/) · [三阶段实证档案](https://opencorvus.com/zh-cn/cases/self-authored-paper/) |
| **5 小时多专家上下文压缩实证研究（v1 → v2 终态重开）** | `Research Studio` 长程 Mission · **GPT-6.1 Sol** | 连续运行 **5 小时 08 分**（`planner`、`analyst`、`fact-checker`、`writer`、`orchestrator` · 29 次专家接力 · 140 项引擎产物 · 150 项交付物）：完成 **28,800 组五种子评测**、独立 Fact-Checker 零数值误差核验（CI 最大偏差 `9.09e-13`）、真实打回修复、`v1 → v2` 终态重开（82 份 v1 文件零篡改）并交付 **962.6 KB** 独立交互式 HTML 研究报告与 12 张自研 SVG 图表。[查看完整 5 小时证据](https://opencorvus.com/zh-cn/cases/long-horizon-research/) |
| **Pulse Studio 网页应用与浏览器自检** | `Code · Chat` · **GPT-6.1 Sol** | 从零生成 4 份零外部依赖文件（`index.html`、`styles.css`、`app.js`、`server.mjs`），自主通过内置浏览器完成 12 组筛选与双端实测并修复移动端溢出，右侧审阅面板保留全部差异。[查看交付与实拍](https://opencorvus.com/zh-cn/cases/webapp-browser-preview/) |
| **多区域 Q4 营收对账与交互看板** | `Work · Chat` · **GPT-6.1 Sol** | 按书面口径交叉审计 4 份区域账单 CSV（13 条原始记录），独立验证 `$402,350.00` 净营收零误差并发布交互式图表产物，原始数据全程只读。[查看对账与证据](https://opencorvus.com/zh-cn/cases/revenue-audit/) |
| **复式账本缺陷修复与独立审阅** | `Code · Mission`（`base` 专家团）· **GPT-6.1 Sol** | 修复负数分摊与幂等冲正两处缺陷（`+68 / −6` 行），回归测试扩充至 `9/9` 通过（`2,075` 次断言），独立验证角色覆盖 `14,014` 组边界用例。[查看差异与审阅](https://opencorvus.com/zh-cn/cases/mission-code-review/) |
| **CUDA 训练、实时网页与论文** | 长程组合 Mission · **GPT-5.6 Sol** | 多专家团接力完成 CUDA 实验、架构与实验图表、ACL 格式论文及公开可核查仓库。[查看公开产物](https://github.com/yangheng95/deberta-v3-absa-public-evidence/tree/ee54b400efac03ed665d86c45653dc4239b4c285) |
| **坦克大战网页游戏** | 多轮回流 Mission · **DeepSeek V4 Flash** | 19 项验收要求、35 关来源数据与两轮修正（计分修复与数据替换）。[查看案例证据](https://opencorvus.com/zh-cn/cases/tank-battle/) |

![OpenCorvus 在 GPT-6.2 Sol 上自述撰写、8 角色独立同行审稿并重构排版的 19 页双栏 LaTeX PDF 跨页展示](packages/web/public/media/showcase/case-self-paper-pdf-spread-v2.png)

![OpenCorvus Research Studio 生成并经独立核验的 150 轮失效模式 95% 置信区间三面板森林图](packages/web/public/media/showcase/case-long-horizon-report-failures.png)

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

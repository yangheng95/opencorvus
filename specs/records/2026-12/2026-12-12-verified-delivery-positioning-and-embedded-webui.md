# 基于市场对标的官网“可验收成品交付工作台”定位重构与网页内嵌交互式 Web UI 方案

## Recall

- **用户原始要求与校准**：
  1. “好了，接下来继续推敲营销页，当前时期，用户想要知道的是如何解决传统harness难以解决的无人值守交付质量的问题。你所强调的几个小时，什么case都不能一眼打动用户，要从真实的痛点切入问题，再给案例，再把webUI嵌入到网页上让用户感受。也就是不要自说自话，要从用户的角度出发想他们需要什么”
  2. “也不是无人值守这一个点，也不是就得这么宣传，你帮我调查市场，帮我想想”
  3. 在完成四大市场阵营（编程 CLI/IDE Agent、开源本地个人助理、云端通用成品 Agent、多 Agent SDK）调研与三条定位路线对比后，用户确认：**“方向1稍微靠谱点”**（即以 **“告别给 AI 半成品返工 · 自带独立挑刺验收的本地全成品交付工作台”** 为主轴，克制务实，不吹嘘空洞指标）。
- **核心交付目标与验收指标**：
  1. **定位去自嗨、讲用户听得懂的真实价值（方向 1 深化）**：
     - 彻底移除首屏炫耀“6 小时 31 分 / 3.12 亿 Token”的自说自话叙事。
     - 正面击中当前 AI 工具用户最普遍的日常痛点：**普通 AI 给你半成品草稿让你花两小时返工（单 Agent 既写代码又自己判卷、弱化测试凑通过、长对话忘约束、图表漂亮却写死假数据）**。
     - 清晰亮出 OpenCorvus 的三大差异化支柱：
       1) **干活与验收物理分家**（独立子 Agent 跑真测试、看真截图、查真出处，缺陷原路打回重修）；
       2) **全链路完整成品交付**（不止改代码 Diff，还能同源交付可运行应用、带原生实时公式的 Excel `.xlsx`、汇报 `.pptx`、出版级 `PDF` 与可溯源报告）；
       3) **100% 开源本地优先 + 18+ 模型按角色自由混搭**（MIT 协议、OS 沙箱与隔离 Git Worktree 保护私有代码与数据，强推理模型管架构与审计、高性价比/本地模型跑并发执行，拒绝云端黑盒扣积分与单一厂商锁死）。
  2. **“Show, Don't Tell”——首屏正下方（第 2 屏 `#webui`）直接嵌入可交互的 `v0.2` OpenCorvus Web UI**：
     - 1:1 还原 `v0.2.0-beta` 极简黑白单色工作台（亮暗双主题联动、无角色头部对话流、去外框内联 `icon + subagent` 芯片、零重排工作区环境浮层、右侧三标签停靠栏、底部输入胶囊）。
     - 左侧边栏内置 **4 类高代入感真实场景会话**（覆盖开发者、独立产品构建者、数据/金融分析、深度调研写作）：
       - `后端日常研发`：支付回调幂等重构（14/14 单测已绿，独立 `code-reviewer` 揪出 64 并发双扣款竞态 `PAY-RACE-02` 打回重修）；
       - `产品从 0 到 1`：一份规格直出 104 KB 可玩游戏（`qa-visual-reviewer` 结合 46 项单测与 Chrome 真实截图揪出 4 处交互缺陷并自动闭环，右侧可直接点开在线试玩）；
       - `数据与 Office 汇报`：跨资产量化分析与投委会材料（`adversarial-risk-auditor` 拦截 `MR-GOV-01` 样本窗口泄漏，确保网页看板、98 公式 Excel 与 PPTX 数字逐位一致）；
       - `深度调研与写作`：系统技术白皮书（`fact-check-auditor` 拦截行号漂移与越界结论，封版 19 页 PDF 与 9,061 条可点击溯源网页）。
     - 支持切换会话、展开工具步骤、点击任意轮次独立子 Agent 芯片查看右侧拦截报告、切换 `独立质检 / 返工 Diff / 已验真产物`、打开右上角 `🎛️` 工作区环境浮层、以及在底部一键或自由输入体验 **中途插话加约束（Mid-Run Steer）**。
  3. **第 3 屏痛点机制拆解（`#horizon`）+ 第 4 屏在线成品验货台（`#gallery`）+ 第 5 屏四大阵营清晰选型对比（`#why-opencorvus`）与快速上手（`#start`）**：
     - 在 `OcCaseGallery.astro` 每个案例顶部增加醒目的 **「中途挑刺拦截与自愈实录」** 三栏条带（`单 Agent 易漏隐患` → `独立子 Agent 实测拦截` → `可在线自验成品`），让案例服务于“交付质量可信”而非“时长炫技”。
  4. **严格合规验证**：
     - 完整支持 `zh-CN` 与 `en` 双语、Light 与 Dark 双主题；保留 `[data-oc-download]` 下载契约及 `landingCopy` 共享字段（`benchmark`、`compose`）。
     - 禁止任何 UI（User Interface，用户界面）自动化测试；使用 Node.js 启动可见 Chromium（`headless: false`）在桌面视口逐屏真实交互、截图并人工审阅。
- **已读资料与市场/全仓核查**：
  - 2025–2026 市场调研覆盖 `Claude Code`、`OpenAI Codex`、`Cursor Background Agents`、`Cline`、`OpenClaw`、`Goose`、`Manus`、`Devin`、`OpenHands`。
  - 已核查仓库文件：`specs/current/architecture/public-website.md`、`packages/web/src/components/{OcLanding,OcHeader,OcCaseGallery}.astro`、`packages/web/src/content/{landing-copy,case-gallery}.ts`、`packages/web/src/styles/tokens.css`、`expert-squads/builtin/*`（115+ 内置专家团）、`packages/web/package.json`、`packages/web/test/*`。

---

## 一、市场定位与信息架构设计

### 1. 核心价值主张（克制、具体、零浮夸）
- **一句话定位**：
  - `zh-CN`：**告别给 AI 半成品返工，在本地拿到经得起独立验收的完整交付。**
  - `en`：**Stop cleaning up half-finished AI output. Get locally verified, ready-to-use deliverables.**
- **为什么用户会立刻产生信任**：
  1. 不吹“完全取代人类”或“跑了多少小时”，而是直指用户每天都在经历的痛点——**生成只要十分钟，收拾烂摊子两小时**。
  2. 给出可感知的工程解法——**写的人无权自己判卷**，独立审计子 Agent 用真测试、真截图、真数据交叉核验把关，并且在第 2 屏直接把真实工作台摆出来让用户自己点。

### 2. 首页五段式漏斗（Show First, Explain Second, Prove Third）
1. **`#download` 首屏（Hero）**：
   - 左侧：价值主张标题 + 直指“单 Agent 自判卷/忘约束/假数据”的精炼副标题 + 原生客户端下载按钮 `[data-oc-download]` + **「在网页直接体验工作台 ↓」**（锚定 `#webui`）+ 4 项差异化事实胶囊（`执行与验收分家`、`代码 + Office 全成品`、`100% 开源本地沙箱`、`18+ 模型按角色混搭`）。
   - 右侧：**「一次交付里的独立挑刺闭环」** 三态可视化拆解卡（① 初稿完成但藏着隐患 → ② 独立子 Agent 实测拦截打回 → ③ 自动修复并复验封版）+ 一键 CLI（Command-Line Interface，命令行界面）安装切换框。
2. **`#webui` 网页内嵌可交互 `v0.2` 工作台（`OcEmbeddedWorkbench.astro`）**：
   - 紧接首屏正下方，零安装提供 4 个跨场景实跑会话切换、子 Agent 拦截详情检视、返工 Diff、在线成品直达链接、右上角工作区隔离浮层与底部中途插话引导（Steer）。
3. **`#horizon` 三大真实痛点与根治机制**：
   - 痛点 1：**自己批改自己作业，遇难就糊弄交卷** → 执行者与独立验收子 Agent 上下文隔离 + 失败原路打回。
   - 痛点 2：**只会改代码片段，或只给满是硬编码的“漂亮样板间”** → 本地真实工具链直出代码、可交互网页、原生动态公式 Excel、PPTX 与出版级 PDF，多端数据同源校验。
   - 痛点 3：**长跑遗忘初始要求、云端黑盒烧钱且锁死单一模型** → 验收契约固定于 `system[0]` 前缀 + 隔离 Git Worktree + SQLite 断点续跑 + 18+ 模型按角色混搭。
4. **`#gallery` 在线成品验货台（`OcCaseGallery.astro`）**：
   - 突出“自己点开成品验货”，每张案例卡前置展示 **「单 Agent 易漏隐患 → 独立验收中途拦截 → 零补丁在线成品」**。
5. **`#why-opencorvus` 四类工具选型对比 & `#start` 三步快速上手**：
   - 客观对比 `IDE 编程助手 (Cursor / Claude Code)`、`云端通用 Agent (Manus / Devin)`、`开源个人助理 / DIY 框架 (OpenClaw / LangGraph)` 与 `OpenCorvus`。

---

## 二、文件改动清单与兼容性保障

- `packages/web/src/content/embedded-webui.ts`（新增）：4 大场景完整中英双语内嵌工作台数据。
- `packages/web/src/components/OcEmbeddedWorkbench.astro`（新增）：1:1 `v0.2` 极简黑白单色可交互工作台组件，严格同步亮暗双主题 CSS（Cascading Style Sheets，层叠样式表）令牌。
- `packages/web/src/content/landing-copy.ts`（修改）：更新首屏、痛点诊断、四列选型对比与快速开始文案；保留 `benchmark` 与 `compose` 契约供博客和评测页复用。
- `packages/web/src/components/OcLanding.astro`（修改）：调整为 `Hero → 内嵌交互式 Web UI (#webui) → 真实痛点与机制 (#horizon) → 在线成品验货台 (#gallery) → 选型对比 (#why-opencorvus) → 快速上手 (#start)`，保留全部 `[data-oc-download*]` 属性与平台识别逻辑。
- `packages/web/src/content/case-gallery.ts` & `packages/web/src/components/OcCaseGallery.astro`（修改）：更新案例展台导语并新增 `qualityCatch` 三栏质量拦截实录。
- `packages/web/src/components/OcHeader.astro`（修改）：导航栏提供 `在线体验 Web UI (#webui)`、`为什么需要独立验收 (#horizon)`、`成品验货 (#gallery)`、`文档`、`专家团市场`、`博客`。
- `specs/current/architecture/public-website.md`、`specs/README.md`、`specs/records/2026-12/README.md`（修改）：同步最新官网信息架构与索引。

---

## 三、验证与验收步骤

1. 运行 `bun run check:architecture-index`、`bun run docs:check`、`bun run script/secret-scan.ts`。
2. 运行 `bun run --cwd packages/web check`、`bun run --cwd packages/web test:web`、`bun test packages/web/test/document-language.test.ts packages/web/test/first-result-download.test.ts`。
3. 运行 `bun run --cwd packages/web build` 与 `bun run --cwd packages/web runtime:smoke` 验证生产打包与服务端运行健康检查。
4. 使用 Node.js 启动可见 Chromium（`headless: false`，`1440×900`）访问本地服务 `/zh-cn/` 与 `/`，在 Light / Dark 双主题下逐屏截图，并真实点击内嵌 Web UI 的会话切换、子 Agent 芯片、Diff/产物标签页、`🎛️` 环境浮层与中途 Steer 输入，逐张读取截图人工复核视觉质感与排版。
5. 创建干净提交，合并 `origin/main` 后推送，并核验 `deploy-opencorvus-com.yml` 线上自动部署闭环。

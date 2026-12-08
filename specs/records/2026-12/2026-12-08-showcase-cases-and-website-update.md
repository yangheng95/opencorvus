# 最新极简桌面工作台旗舰案例制作与官网文档更新方案

## Recall

- **用户原始要求**：按照最新的用户界面（User Interface，UI），制作最新的案例作为宣传物料，更新网站和文档；在此之前先思考什么样的案例才是好案例。
- **用户已确认方案（2026-12-08）**：
  - **案例阵容**：在最新极简桌面工作台（Phase 58，Obsidian Carbon 暗色主视觉与暖白浅色主题，构建产物 `packages/overlay/dist-vite`）上真实运行并制作三大旗舰案例：
    1. **Work · 多源营收对账与交互式可视化报告**（`q4-revenue-audit`）：多区域 CSV（Comma-Separated Values，逗号分隔值）数据 + 业务核对口径 + 独立脚本校验 + 交互式可视化看板/报告产物（Interactive Artifact）+ 极简无框线 Markdown 表格与来源胶囊。
    2. **Code · Mission 多专家协作修复与独立审阅**（`ledger-core`）：多模块 TypeScript 财务账本缺陷排查，经由 Mission（长程编排任务）调度多专家（如 `builder` 与独立 `reviewer`），完成真实测试验证、Agent 交付进度卡片与右侧栏 `Review` 差异审阅 / `Agents` 子代理视图。
    3. **Code · 端到端 Web 应用构建与内置浏览器实时预览**（`pulse-studio`）：从真实需求构建独立可交互的服务延迟与服务等级目标（Service Level Objective，SLO）监控网页应用，启动本地服务并在右侧栏内置 `Browser` 实时预览面板同屏呈现。
  - **更新范围（全链路同步）**：
    1. 官网首页与案例画廊（`packages/web/src/components/OcLanding.astro`、`OcCaseGallery.astro`、`packages/web/src/content/case-gallery.ts`、`packages/web/src/lib/case-gallery-graph.ts`），同时保留原有 `deberta` 与 `tank` 历史案例与契约不破坏既有测试。
    2. 新增中英文双语案例详情文档（`packages/web/src/content/docs/cases/*.mdx` 与 `packages/web/src/content/docs/zh-cn/cases/*.mdx`）。
    3. 根目录双语自述文件（`README.md`、`README.zh-CN.md`），嵌入最新桌面工作台主视觉截图并更新案例入口。
    4. 桌面工作台与快速开始文档（`packages/web/src/content/docs/overlay/overview.mdx`、`zh-cn/overlay/overview.mdx`、`start/quickstart.mdx`、`zh-cn/start/quickstart.mdx`），同步修复 `overlay/overview.mdx` 中已过时的“右下角半透明悬浮窗”描述，替换为当前完整桌面工作台说明并嵌入暗色与浅色对比截图。
  - **主题与语言策略**：
    - Obsidian Carbon 暗色主题作为所有案例与主视觉首选；
    - 真正中英文双语实拍（英文页面用英文界面实拍、中文页面用简体中文界面实拍）；
    - 额外提供 1 张暖白浅色主题工作台实拍用于 Overlay 桌面端文档对比。
- **硬约束**：
  - 所有案例必须使用真实隔离 Provider（模型提供商）实跑完成（同时绑定 `auth.json` 与 `models.json`，启动前完成三步预检），绝不伪造对话记录或拼贴界面，绝不泄露或提交任何凭据，拍摄完成后立即删除临时 `auth.json`。
  - 官网、文档与自述文件保持诚实证据口径：标明真实模型（`openai/gpt-6.1-sol`）、真实输入、真实输出与诚实边界，不夸大成对未知查询的普适承诺。
  - 禁止新增或运行 UI 自动化测试；全部宣传截图与更新后的官网页面均通过真实渲染与人工视觉复核（`read_file` 查看高分辨率截图）。
  - 保留工作区中属于其他任务的未提交改动，提交时仅精确提交本任务文件（`git commit --only`），并经完整钩子推送至远端。
- **已读资料与现状搜索**：
  - `packages/web/src/components/OcLanding.astro`、`OcCaseGallery.astro`、`packages/web/src/content/case-gallery.ts`、`packages/web/src/lib/case-gallery-graph.ts`、`packages/web/src/content/landing-copy.ts`。
  - `packages/web/astro.config.mjs`、`packages/web/test/document-language.test.ts`、`platform-facts.test.ts`、`squad-compositions.test.ts`、`website-registry.test.ts`、`website-runtime-smoke.ts`。
  - `packages/web/src/content/docs/overlay/overview.mdx`、`zh-cn/overlay/overview.mdx`、`start/quickstart.mdx`、`zh-cn/start/quickstart.mdx`、`cases/tank-battle.mdx`、`zh-cn/cases/tank-battle.mdx`。
  - `README.md`、`README.zh-CN.md`、`packages/web/public/media/`（确认此前全站与 README 均无任何最新桌面工作台实景截图）。

## 一、好案例的五条评选标准

1. **三秒看懂真实价值，拒绝玩具场景**：聚焦高频高价值真实任务（财务对账报告、跨模块缺陷修复与审阅、可交互网页应用交付），不展示无意义占位问候或单步算术。
2. **一图展露产品差异化，而非普通聊天框**：必须同时呈现极简对话正文、可展开溯源工具/文件来源胶囊、交互式产物或右侧栏工作台（Artifact / Review Diff / Agents / Live Browser Preview）。
3. **证据闭环可独立核验**：每则案例都经真实脚本计算、真实测试通过或真实浏览器运行，结论与文件产物、退出码、差异记录一一对应。
4. **界面克制、信息层次高级**：隔离环境中仅保留本次策划的 3 个干净业务项目目录，杜绝临时乱码项目名与未配置模型的黄色告警横幅；排版留白与对比度与最新 Phase 58 极简设计一致。
5. **双语一致与诚实边界**：中英文界面分别实拍，页面与文档完整记录模型标识、原始请求、可核查结果及明确限制。

## 二、三大旗舰案例执行蓝图

| 案例 ID | 隔离项目目录 | 运行模式与模型 | 核心展示亮点 | 宣传物料文件（`packages/web/public/media/showcase/`） |
| --- | --- | --- | --- | --- |
| `webapp-preview` | `pulse-studio` | `Code · Chat` · `openai/gpt-6.1-sol` | 端到端构建服务延迟与 SLO 监控 Web 应用 + 右侧栏内置 `Browser` 实时预览同屏呈现 | `case-webapp-browser-dark-en.png`、`case-webapp-browser-dark-zh.png`、`workbench-light-en.png` |
| `revenue-audit` | `q4-revenue-audit` | `Work · Chat` · `openai/gpt-6.1-sol` | 四区域 Q4 营收 CSV 对账 + `node reconcile.mjs` 校验 + 极简无框线汇总表 + 交互式可视化看板产物（`Artifact`） | `case-revenue-audit-dark-en.png`、`case-revenue-audit-dark-zh.png` |
| `mission-review` | `ledger-core` | `Code · Mission` · `openai/gpt-6.1-sol` | 多文件 TypeScript 财务账本缺陷修复 + 真实 `bun test` 通过 + 多专家交付卡片 + 右侧栏 `Review` Git 差异审阅 | `case-mission-review-dark-en.png`、`case-mission-review-dark-zh.png` |

## 三、网站、文档与 README 改动范围

1. **官网首页与案例画廊**：
   - 升级 `packages/web/src/content/case-gallery.ts`、`packages/web/src/lib/case-gallery-graph.ts` 与 `packages/web/src/components/OcCaseGallery.astro`：将三大最新桌面工作台实拍案例置于画廊前三位（默认选中展示完整工作台高分辨率实景图与可点击放大查看），后接既有 `deberta` 与 `tank` 长程编排案例，保持 5 案例完整可切换且不破坏任何已有契约。
   - 在 `packages/web/src/components/OcLanding.astro` 的 Hero 下方或 Case Gallery 顶部以桌面应用窗口质感展示最新界面实景。
2. **新增双语案例证据页**：
   - `packages/web/src/content/docs/cases/webapp-browser-preview.mdx` 与 `zh-cn/cases/webapp-browser-preview.mdx`
   - `packages/web/src/content/docs/cases/revenue-audit.mdx` 与 `zh-cn/cases/revenue-audit.mdx`
   - `packages/web/src/content/docs/cases/mission-code-review.mdx` 与 `zh-cn/cases/mission-code-review.mdx`
3. **更新既有桌面端与快速开始文档**：
   - `packages/web/src/content/docs/overlay/overview.mdx` 与 `zh-cn/overlay/overview.mdx`：移除过时的“右下角半透明悬浮窗”描述，准确介绍极简桌面工作台（左侧工作账本、中央流式对话与交互产物、右侧文件/Git 审阅/子代理/内置浏览器预览栏）并嵌入暗色与浅色两套实拍图。
   - `packages/web/src/content/docs/start/quickstart.mdx` 与 `zh-cn/start/quickstart.mdx`：补充最新桌面工作台实景预览，帮助首次使用者对照定位项目栏、模型选择与交付核查区。
4. **更新双语根目录 README**：
   - `README.md` 与 `README.zh-CN.md`：在顶部增加最新桌面工作台主视觉截图（英文版用英文实拍、中文版用中文实拍），并在任务案例区补充三大最新旗舰案例入口与简述。

## 四、验证与交付清单

- 隔离运行实测预检：`SERVING_BUNDLE`、`openaiConnected: true`、`solProjected: true`、`defaultOpenai: "gpt-6.1-sol"`。
- 全部 7 张高分辨率实拍截图经 `read_file` 人工视觉复核通过（零黄色告警横幅、零错位裁切、零乱码项目名），拍摄完毕后立即停服并验证临时 `auth.json` 已删除。
- 网站验证：`bun run --cwd packages/web test:web`、`bun run --cwd packages/web check`、`bun run --cwd packages/web build`、`bun run check:architecture-index`、`bun run docs:check`。
- 真实官网实屏视觉复核：启动本地 `packages/web` 预览服务，通过 Node.js Playwright 拍摄首页（中英文）、案例画廊各 Tab、Overlay 文档页（中英文）与新案例页，使用 `read_file` 逐张核验图片加载与版式正常且 `PAGE_ERRORS: 0`。

## 五、实测记录与结论

- **隔离服务与三步预检（`127.0.0.1:14952`）**：
  - `SERVING_BUNDLE: main-DEH0CCWs.js`（最新 Phase 58 极简设计构建产物）。
  - Provider 预检通过：`openaiConnected: true`、`solProjected: true`、`defaultOpenai: "gpt-6.1-sol"`。
- **三大旗舰案例真实运行证据**：
  1. **`pulse-studio`（`Code · Chat` · `ses_-zUMoZRJezz48dRCLWqB`）**：耗时 `716 s`（56 条消息），零外部 CDN 依赖生成 `index.html`（9.1 KB）、`styles.css`（18.6 KB）、`app.js`（15.4 KB）、`server.mjs`（1.6 KB）；执行 `11` 次命令并自主调用内置浏览器工具完成 `4` 次导航、`3` 次截图、`6` 次点击、`11` 次 DOM 校验与 `2` 次视口切换，捕获并修复移动端横向溢出。
  2. **`q4-revenue-audit`（`Work · Chat` · `ses_-zUMoZRyDzzHrFmZ6IhH`）**：耗时 `131 s`（20 条消息，`10` 次文件读取、`6` 次命令执行、`1` 次 `publish_interactive_artifact`），生成 `reports/q4-summary.csv` 并独立交叉验证全部 13 条原始记录，净营收 `$402,350.00`（零误差），发布交互图表产物 `Q4 Executive Review — Reconciled Regional Net Revenue`，原始 CSV 保持只读未改。
  3. **`ledger-core`（`Code · Mission` · `tsk_g00VdBQsqi00UKG1L06y` · `base` 专家团）**：耗时 `5m 40s` 达 `completed`，修改 `3 files (+68 / -6)`（`src/rounding.ts`、`src/ledger.ts`、`test/ledger.test.ts`），`bun test` 收敛至 `9 pass, 0 fail, 2,075 expect()`，`base-tester` 独立审阅额外覆盖 `14,014` 组金额分摊与 `21` 组冲正场景并如实标注既有局限。
- **高分宣传物料与安全清理**：
  - 9 张 `2x Retina`（`2880×1800`）中英文、暗色与暖白浅色主题 PNG 全部经 `read_file` 人工视觉复核通过（零 `pageerror`、零告警横幅、零乱码项目名），发布至 `packages/web/public/media/showcase/`。
  - 所有临时服务均已停止，临时隔离凭据 `scratch/showcase-2026-12/runtime/data/auth.json` 已立即删除（`AUTH_DELETED: true`）。
- **官网编译、测试与真实页面视觉复核**：
  - `bun run --cwd packages/web test:web`（`3 pass, 0 fail`）、`bun run --cwd packages/web check`（0 errors）、`bun run --cwd packages/web build`（生成 343 个静态页面含全部 6 篇新增中英文案例页）、`bun run check:architecture-index` 与 `bun run docs:check` 全部通过。
  - 本地静态预览服务（`127.0.0.1:14988`）经 Node.js Playwright 实拍 `/`、`/#gallery`（多标签与双视图切换）、`/zh-cn/#gallery`、`/overlay/overview/` 与 `/zh-cn/cases/webapp-browser-preview/` 并人工 `read_file` 逐张复核：全部可见图片 `broken: []`、`WEB_VERIFY_PAGE_ERRORS: 0`，版式与双语内容一致。

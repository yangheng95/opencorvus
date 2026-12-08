# OpenCorvus 自述系统论文旗舰案例（GPT-6.2 Sol 双专家团：撰写 + 独立同行审稿 + Camera-Ready 修订）

## Recall

- **用户原始要求**：
  1. “再加一个case，让opencorvus自己给自己写论文，你要提出足够清晰和详细的要求”
  2. “用6.2 sol”
- **目标与验收指标**：
  - 在隔离运行环境中严格使用 `openai/gpt-6.2-sol`（已通过 3 步 Preflight 与真实流式调用确认：`openaiConnected: true`、`gpt62SolProjected: true`、`contextLimit: 500000`、`catalogOutputLimit: 128000`）。
  - 执行真实双专家团闭环长程任务：
    - **阶段 1（Authoring · `builtin/research-studio`）**：基于真实代码仓库静态盘点、20 份 `specs/current/architecture/**` 架构规格、冻结 AutomationBench 评测数据、以及经独立核验的 5 小时上下文压缩研究（28,800 组结果）与生产案例实录，撰写一篇高信息密度、零灌水、零虚构引文的系统论文，完整交付：
      1. 可复现量化统计脚本与结果账本（`paper/reproduce_metrics.py`、`paper/repo-metrics.json`、`paper/claim-ledger.json`）；
      2. 5 张基于真实数据的自研矢量 SVG 出版级图表（系统分层架构图、代码库与能力面量化剖析图、多专家执行与产物谱系协议图、28,800 组长程上下文压缩实证图、跨基准评测与有效性边界矩阵图）；
      3. 真实 TeX Live 2025（`pdflatex` / `xelatex`）编译通过的双栏学术论文 PDF（`paper/opencorvus-systems-paper.pdf`，正文 ≥ 12 页密集双栏学术正文，不含参考文献与附录）及完整 `.tex` / `.bib` / `.md` 源文件；
      4. 零外部依赖的独立交互式 HTML 论文阅读版（`artifacts/research/opencorvus-self-paper/report.html`），通过 `research-studio-fact-checker` 零误差复核与真实浏览器视觉审查。
    - **阶段 2（Independent Peer Review · `builtin/academic-paper-review`）**：在隔离环境中安装内置专家团 `builtin/academic-paper-review`（8 角色：Charter Planner、Literature Landscape、Novelty & Contribution、Logic & Argument、Methods/Facts、Citation/Hallucination Auditor、Presentation Quality、Integration Editor），同样使用 `openai/gpt-6.2-sol` 对阶段 1 稿件执行独立同行评审并输出完整审查台账（`review/review-register.md` 与 7 份分项审计产物）。
    - **阶段 3（Camera-Ready Revision · `builtin/research-studio` 终态重开 `v1 → v2`）**：将独立审稿台账注入已完成的阶段 1 Research Studio Mission（终态重开），逐条解决全部 `critical` 与 `major` 审稿意见，产出点对点作者回复信（`paper/revision-response.md`），重新复核数据、重绘图表并重新编译最终 Camera-Ready PDF 与 HTML 论文。
  - 采集 2x Retina 双语工作台截图、LaTeX PDF 渲染页截图、自研 SVG 架构与实证图表截图，经 `read_file` 逐张人工视觉核验后，立即关闭临时服务并删除临时 `auth.json`。
  - 将案例正式上线至官网 Case Gallery（`packages/web/src/content/case-gallery.ts`、`case-gallery-graph.ts`、`OcCaseGallery.astro`）、双语案例详情文档（`packages/web/src/content/docs/cases/self-authored-paper.mdx` 与 `zh-cn/cases/self-authored-paper.mdx`）、`astro.config.mjs`、根目录 `README.md` 与 `README.zh-CN.md`，并向用户提供带完整截图的 UserFacing 预览产物。
- **硬约束**：
  - 严格执行 `AGENTS.md`：只使用 `openai/gpt-6.2-sol`，绝不静默降级；隔离运行只设 `OPENCORVUS_HOME`，不混设 `XDG_*`；凭据绝不入日志、spec 或提交，验收完立即删除临时 `auth.json`。
  - 严禁虚构任何指标、实验数据或参考文献；所有架构断言必须精确绑定源码路径/符号或 `specs/current/architecture/**`，所有实证数字必须绑定已验收 CSV/JSON，所有外部文献引用必须标注可核验标识符或显式界定检索边界。
  - 严禁新增或运行 UI 自动化测试；官网与交付页面全部采用真实渲染 + 截图 + 人工视觉审查（Windows 下 Playwright 经 Node.js 启动 `channel: "chrome"`）。
  - 保留工作区既有无关改动（`script/video/...`、`specs/artifacts/...` 等），仅精确提交本任务文件并完成全勾子 push。
- **已读资料与全仓搜索结果**：
  - `packages/web/src/content/squad-compositions.ts`（`SELF_PAPER_COMPOSITION_ID = "opencorvus-self-paper"`）
  - `expert-squads/builtin/academic-paper-review/README.md` 与 `expert-squad.jsonc`
  - `packages/opencorvus/src/plugin/openai/codex.ts`（确认 `gpt-6.2-sol` 满足 `major > 5` OAuth 模型投影条件）
  - `packages/opencorvus/src/server/routes/expert-squad.ts`（确认 `POST /expert-squad/install-payload` 可安装内置专家团）
  - `packages/web/src/content/platform-facts.generated.ts`、`landing-benchmark.ts`、`case-gallery.ts`
  - 本地环境已确认安装 TeX Live 2025（`pdflatex`、`xelatex`、`lualatex`）与 Python 3.14。

## 执行计划与架构记录

### 1. 隔离工作区构建（只读一手证据源 + 严格任务契约）

目录：`scratch/self-paper-mission/opencorvus-self-paper/`
- `PAPER_BRIEF.md`：面向 `builtin/research-studio` 的完整论文需求书，显式规定 9 大正文章节、零灌水/零编造红线、5 张矢量 SVG 出版图规范、TeX Live 2025 双栏 PDF + 独立 HTML 双形态输出、以及 `claim-ledger.json` 逐主张溯源格式。
- `sources/repo-inventory.json`：由确定性脚本直接从主仓 `HEAD` 采集的仓库统计（包结构、TypeScript 源码与测试文件数/行数、71 个内置工具分类、87 个 Provider / 2,579 个模型、13 个就绪渠道 / 14 个规划渠道、SQLite 迁移数量、内置与市场专家团目录统计、近期版本演进记录）。
- `sources/architecture/*.md`：全部 20 份 `specs/current/architecture/` 架构规范。
- `sources/core-code/`：关键契约源码摘录（引擎模型、Mission Schema、专家团注册表、工具目录、平台事实、AutomationBench 冻结数据、渠道注册表、SQLite 存储入口）。
- `sources/empirical/`：经独立 Fact-Checker 零误差验收的 5 小时上下文压缩研究（28,800 组结果）汇总 CSV/JSON 及已上线案例详情记录。

### 2. 三阶段真实执行（全链路 `openai/gpt-6.2-sol`）

1. **阶段 1（`builtin/research-studio`）**：启动隔离服务（端口 `14962`），确认 3 步 Preflight 与 `builtin/academic-paper-review` 安装成功，提交 `POST /task`（`promptProfile: "research-studio"`, `model: "openai/gpt-6.2-sol"`）完成 v1 论文撰写、脚本核算、5 图绘制、LaTeX PDF 编译、HTML 论文生成、独立 Fact-Check 与浏览器视觉审查。
2. **阶段 2（`builtin/academic-paper-review`）**：向同一工作区提交独立审稿任务（`promptProfile: "academic-paper-review"`, `model: "openai/gpt-6.2-sol"`），完成 7 维度独立同行审稿与综合审稿台账。
3. **阶段 3（`builtin/research-studio` 终态重开 `v1 → v2`）**：将阶段 2 审稿意见回注阶段 1 Mission，完成点对点修订、作者回复信、重新编译 Camera-Ready PDF 与 HTML、以及复验封版。

### 3. 实测记录（已完成并核验）

- **执行基准提交 SHA**：`ae772b1d5af8a14ebefbda0d4e42d9146f24747b`（`v0.1.63`，4,527 提交、11 包、740,310 行源码、310,055 行测试、9 SQLite 迁移、21 份架构规格、3 核心内置 + 119 打包目录专家团 / 677 专业角色）。
- **模型实网 Preflight 与执行**：全链路严格使用 `openai/gpt-6.2-sol`（`openaiConnected: true`、`gpt62SolProjected: true`、`contextLimit: 500000`）。
- **三阶段任务执行明细（总计 4 小时 34 分 / 273.7 分钟，21 个 Agent 会话）**：
  1. **阶段 1（`builtin/research-studio`）**：`tsk_g00VdDGPWx00bCvKjdAL`，耗时 `179.3 min`，产出 18 页 v1 双栏 PDF、12,701 词 Markdown、5 张自研矢量图与 5.82 MB 独立 HTML；期间触发 `research-studio-fact-checker` 拒绝放行第 68 版并驱动修复闭环；在两路 worker 均结算（`terminal/completed`）后，编排器于同源压缩后读取两份大回执触发单轮上下文溢出（`failed`），如实披露于案例文档。
  2. **阶段 2（`builtin/academic-paper-review`，8 角色）**：`tsk_g00VdDzt2f006L1UMTWJ`，耗时 `41.5 min`（Epoch 1 `29.4m` 遇瞬时 TCP `ECONNRESET` 后经恢复指令无缝续跑 Epoch 2 `11.7m`），终态 **`completed`**；产出 11 份审计文件及综合审稿台账 `review/review-register.md`，发现 **0 CRITICAL / 8 MAJOR（`R01–R08`）/ 5 MINOR（`R09–R13`）**。
  3. **阶段 3（`builtin/research-studio` Camera-Ready v2）**：`tsk_g00VdEAlEj00TaEbCJOl`，耗时 `52.9 min`（`52m 55s`），终态 **`completed`**；逐条修复全部 **13/13** 审稿意见，交付点对点作者回复信 `paper/revision-response.md`、`paper/artifact-manifest.json`、TeX Live 2025 编译 **21 页双栏 PDF（17 页密集正文、13,703 词、0 未定义引用、0 缺图、369.3 KB）** 与 **5.88 MB 零外部依赖独立 HTML 论文**，通过独立 `research-studio-fact-checker` 与新鲜浏览器视觉验收（42 项交付物）。
- **安全清理确认**：采集完 6 张 2x Retina 截图并经 `read_file` 人工视觉复核后，立即终止隔离服务（`task-7999`）并删除临时 `auth.json`（`AUTH_DELETED: True`）。
- **官网与文档发布**：7 张截图已落盘至 `packages/web/public/media/showcase/case-self-paper-*.png`；已接入 `OcCaseGallery.astro`（6 列对称 2/3/2 网格首张旗舰卡）、`case-gallery.ts`、`case-gallery-graph.ts`、中英双语案例页 `cases/self-authored-paper.mdx`、`astro.config.mjs`、根目录 `README.md` 与 `README.zh-CN.md`。
- **出版级排版与视觉重构（响应用户“论文丑”反馈）**：在 100% 保持全部核验正文、表格、数值与 `R01–R13` 审稿修正不变的前提下，全面重绘全部 5 张出版级矢量 SVG/PDF 图表（图 1 双平面卡片式架构图、图 2 子系统横条 + 3×3 能力 KPI 卡片、图 3 编号式泳道协议图、图 4 Nature 级收敛曲线 + 色彩编码 150 轮失效热力矩阵、图 5 AutomationBench 隔离对比与实录徽章表），将 LaTeX PDF 升级为 Libertinus Serif/Sans + Inconsolata 出版排版系统（双色刊头、左侧强调摘要卡 + 4 指标概览条、轻量化 `[C01·C02]` 标号、着色 `booktabs` 表与框线嵌图，TeX Live 2025 零未定义引用编译 19 页），并将独立 HTML 升级为 Distill / Anthropic Research 浅色出版风格（6.39 MB）。
- **Anthropic 风格中英双语叙事博客宣发**：扩展 `packages/web/src/content.config.ts`、`OcBlogIndex.astro`（博客首页暖羊皮纸 Featured Story 焦点卡）与 `OcBlogArticle.astro`（长文社论排版、1020px 宽幅插图突破栏、暖色引述块与底部实证档案跳转卡），绘制中英双语 4 幕叙事时间轴矢量图 `self-paper-story-arc.svg` / `self-paper-story-arc-zh.svg`，正式发布 `/blog/self-authored-paper/` 与 `/zh-cn/blog/self-authored-paper/` 并在双语案例页顶部建立双向互链；经 Astro 检查、站点构建、Node.js Playwright Chrome 2x Retina 实拍截图与人工视觉复核确认零报错、零断图。

# 移除早期 2026-09 概念验证论文并将自述系统论文定位为系统介绍方案

## Recall

- **用户原始要求**：“先删掉前面的一篇，后面的当作介绍，我们后续需要一篇新的学术性的论文投稿，也就是这两篇谁都不选”
- **验收指标**：
  1. 彻底移除早期 2026-09 概念验证（PoC，Proof of Concept） / ICLR（International Conference on Learning Representations，国际学习表征会议）2027 工作稿及其网站静态 PDF（Portable Document Format，便携式文档格式）：删除 `packages/web/public/papers/opencorvus-poc.pdf`、`specs/artifacts/opencorvus-paper/manuscript/` 及仅服务于该草稿的 `specs/artifacts/opencorvus-paper/templates/`。
  2. 保留 `packages/web/public/papers/self-authored-paper/` 及其双语博客/案例入口，将官网研究入口（`OcResearchPaper.astro`、`packages/web/src/content/blog/{root,zh-cn}/research.md`、`OcFooter.astro`）及仓库 `README.md` / `README.zh-CN.md`、`packages/web/README.md`、`specs/current/architecture/public-website.md` 统一调整为“系统介绍（Systems Overview）”定位，同时保持 `/blog/research/` 与 `/zh-cn/blog/research/` 路由连续可用且中英文完全本地化。
  3. 同步更新依赖 `opencorvus-poc.pdf` 作为真实 PDF 测试夹具的两份非 UI（User Interface，用户界面）单元测试（`packages/opencorvus/test/file-attachment-editability.test.ts` 与 `packages/opencorvus/test/server/file-read-identity.test.ts`），指向现存 `packages/web/public/papers/self-authored-paper/opencorvus-systems-paper.pdf` 并实测通过。
  4. 同步更新 `specs/artifacts/opencorvus-paper/README.md`、`specs/README.md`、`specs/records/2026-09/README.md` 与 `specs/records/2026-12/README.md`，消除悬空链接；通过 `bun run docs:check`、`bun run check:architecture-index`、`bun run --cwd packages/web check` 与 `bun run --cwd packages/web test:web`。
  5. 通过本地独立 Astro 开发服务与 Windows Node.js Playwright 可见浏览器窗口（非无头模式），实际访问 `/blog/research/` 与 `/zh-cn/blog/research/`（浅色/深色主题及页脚入口），人工通过 `read_file` 审查截图确认早期 PoC 卡片已移除、系统介绍主卡布局与链接完整、无控制台错误或断图。
- **硬约束**：
  - 保留工作区既有无关改动（含 `specs/records/2026-12/README.md` 已有的未暂存行及其他目录未提交文件），提交时仅精确纳入本任务变更。
  - 保留 `specs/artifacts/opencorvus-paper/{cases,evidence,experiments,figures,integration}/` 历史基准/证据存档与历史月度记录，避免破坏 `2026-08-26`、`2026-09-12` 等独立实验记录。
  - 严禁新增、修改或运行 UI 自动化测试。
- **已读资料与全仓搜索结果**：
  - 全仓检索 `opencorvus-poc`、`opencorvus-paper`、`OcResearchPaper`、`Evolving Expert Organizations` 确认全部调用点：
    - 静态资产与稿源：`packages/web/public/papers/opencorvus-poc.pdf`、`specs/artifacts/opencorvus-paper/manuscript/**`（20 文件）、`specs/artifacts/opencorvus-paper/templates/**`（4 文件）。
    - 网站与文档：`packages/web/src/components/OcResearchPaper.astro`、`packages/web/src/components/OcFooter.astro`、`packages/web/src/content/blog/{root,zh-cn}/research.md`、`packages/web/README.md`、`README.md`、`README.zh-CN.md`、`specs/current/architecture/public-website.md`。
    - 测试依赖：`packages/opencorvus/test/file-attachment-editability.test.ts:53`、`packages/opencorvus/test/server/file-read-identity.test.ts:141`。
    - 索引文件：`specs/artifacts/opencorvus-paper/README.md`、`specs/README.md`、`specs/records/2026-09/README.md`。
  - 确认 `packages/web/test/` 中无断言 `opencorvus-poc.pdf` 或 `/blog/research/` 标题的测试。

## 影响分析

- **现象与触发点**：仓库同时保留了两篇定位不一致的论文稿（2026-09 早期 EEO PoC / ICLR 2027 工作稿与 2026-12 自述系统论文），既造成对外信息双源，也不符合后续另起新学术投稿论文的目标。
- **数据/控制流与公共契约影响**：
  - 静态路径 `/papers/opencorvus-poc.pdf` 下线；`/blog/research/`、`/zh-cn/blog/research/`、`/papers/self-authored-paper/` 与 `/papers/self-authored-paper/opencorvus-systems-paper.pdf` 保持不变。
  - 无后端 HTTP API、数据库 Schema、SDK（Software Development Kit，软件开发工具包）契约或运行时状态机变更。
  - 两份文件读取单元测试因借用 `opencorvus-poc.pdf` 作为 PDF 样本字节而受直接影响，改指现存 `opencorvus-systems-paper.pdf` 即可保持完整正向覆盖。
- **风险**：删除 `specs/artifacts/opencorvus-paper/manuscript/` 与 `templates/` 后若遗漏索引清理会留下死链；修改网站组件时若未做可见浏览器截图验收无法确认排版无残缺。通过全仓链接复核、`check:architecture-index`、Astro check 与可见浏览器双语截图复核闭环消除风险。

## 实施方案

1. 删除 `packages/web/public/papers/opencorvus-poc.pdf`、`specs/artifacts/opencorvus-paper/manuscript/` 与 `specs/artifacts/opencorvus-paper/templates/`。
2. 更新 `packages/web/src/components/OcResearchPaper.astro`、`packages/web/src/content/blog/{root,zh-cn}/research.md`、`packages/web/src/components/OcFooter.astro`、`packages/web/README.md`、`README.md`、`README.zh-CN.md` 与 `specs/current/architecture/public-website.md`，移除早期 PoC 卡片与死链，将 2026-12 自述系统论文清晰定位于“系统介绍（Systems Overview）”。
3. 更新 `packages/opencorvus/test/file-attachment-editability.test.ts` 与 `packages/opencorvus/test/server/file-read-identity.test.ts` 的 PDF 测试样本路径并运行这两份测试。
4. 同步更新 `specs/artifacts/opencorvus-paper/README.md`、`specs/README.md`、`specs/records/2026-09/README.md` 与 `specs/records/2026-12/README.md`。
5. 运行 `bun run docs:check`、`bun run check:architecture-index`、`bun run --cwd packages/web check`、`bun run --cwd packages/web test:web`，启动隔离 Astro 开发服务，以 Node.js Playwright 可见浏览器访问中英文 `/blog/research/` 及页脚入口，人工查看截图确认视觉与交互达标。

## 验证记录

- **零残留与索引/文档检查**：
  - 全仓检索 `opencorvus-poc.pdf`、`opencorvus-paper/manuscript`、`opencorvus-paper/templates` 确认 `packages/`、`README.md`、`README.zh-CN.md`、`specs/current/`、`specs/README.md`、`specs/records/2026-09/README.md` 均无活体引用（仅 `specs/artifacts/opencorvus-paper/README.md` 保留下线说明）。
  - `bun run docs:check` 通过（`367 ops, 27 groups`）。
  - `bun run check:architecture-index` 通过（`20 current documents indexed, every link live`）。
- **聚焦非 UI 单元测试**：
  - `bun test packages/opencorvus/test/file-attachment-editability.test.ts`：7/7 通过（含 `研究报告（终版）.pdf` 读取与精确字节回显）。
  - `bun test packages/opencorvus/test/server/file-read-identity.test.ts`：10/10 通过（101 个断言，含 `source.PDF` 双作用域精确字节回显）。
  - `bun run --cwd packages/web test:compositions`：`squad-compositions.test.ts` 通过（`platform-facts.test.ts` 因工作区既有未提交的 `browser-use` 工具数差异 `81 vs 72` 报错，与本任务无关且未混入改动）。
- **网站静态类型检查与可见浏览器视觉验收**：
  - `bun run --cwd packages/web astro -- check`（隔离 `OPENCORVUS_HOME`）：109 文件，**0 errors、0 warnings**。
  - 独立 Astro 开发服务（`http://127.0.0.1:46471/`）+ Windows Node.js Playwright 可见 Chrome 窗口（`headless: false`，1440×960 @ 2x）：
    - HTTP 实测：`/papers/opencorvus-poc.pdf` 返回 `404`；`/papers/self-authored-paper/index.html` 返回 `200`；`/papers/self-authored-paper/opencorvus-systems-paper.pdf` 返回 `200`（`application/pdf`）。
    - 页面核对与人工截图审查（英文/中文 × 浅色/深色共 4 张全页截图）：`#research` 区域仅保留 1 张系统介绍主卡（早期 PoC 卡片已移除），页脚入口分别为 `Systems overview`（`/blog/research/`）与 `系统介绍`（`/zh-cn/blog/research/`），零断图、零控制台错误、零页面异常。验收结束后已终止临时开发服务并清理临时目录。

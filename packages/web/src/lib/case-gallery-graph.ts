import { executionGraph } from "./execution-graph"
import type { GalleryCaseID } from "../content/case-gallery"
import type { PublicLocale } from "../content/public-market"

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;")

type NodeSpec = { id: string; x: number; y: number; label: string; highlight?: boolean }
type EdgeSpec = readonly [from: string, to: string, d: string]

function renderLinearGraph(input: {
  id: string
  title: string
  desc: string
  zh: boolean
  nodes: readonly NodeSpec[]
  paths: readonly EdgeSpec[]
  height?: number
}): string {
  const h = input.height ?? 290
  const arrowId = `${input.id}-arrow`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1290 ${h}" role="img" aria-labelledby="${input.id}-title ${input.id}-desc">
    <title id="${input.id}-title">${escape(input.title)}</title>
    <desc id="${input.id}-desc">${escape(input.desc)}</desc>
    <defs><marker id="${arrowId}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1 9 5 1 9" fill="none" stroke="#8193ba" stroke-width="1.5"/></marker></defs>
    <rect width="1290" height="${h}" rx="24" fill="#f7f9fd"/>
    <g fill="none" stroke="#8193ba" stroke-width="2">${input.paths.map(([from, to, d]) => `<path data-from="${from}" data-to="${to}" d="${d}" marker-end="url(#${arrowId})"/>`).join("")}</g>
    <g font-family="Arial, Microsoft YaHei, sans-serif">${input.nodes
      .map(
        (node) =>
          `<g data-node="${node.id}" transform="translate(${node.x} ${node.y})"><rect width="206" height="78" rx="16" fill="${node.highlight ? "#365bed" : "#fff"}" stroke="#dbe0e9"/><text x="103" y="46" text-anchor="middle" font-size="${input.zh ? 19 : 16}" font-weight="600" fill="${node.highlight ? "#fff" : "#273247"}">${escape(node.label)}</text></g>`,
      )
      .join("")}</g>
  </svg>`
}

export function caseGalleryGraph(id: GalleryCaseID, locale: PublicLocale): string {
  if (id === "tank") return executionGraph(locale, "gallery-tank")
  const zh = locale === "zh-cn"

  if (id === "self-paper") {
    return renderLinearGraph({
      id: "self-paper-graph",
      zh,
      height: 360,
      title: zh ? "OpenCorvus 自述论文三阶段双专家团协作图" : "OpenCorvus self-authored paper 3-stage dual-squad coordination graph",
      desc: zh
        ? "阶段 1 由 Research Studio 基于真实源码与 28,800 组实验数据撰写 18 页初稿、5 图与独立 HTML，并经 Fact-Checker 拦截修订；阶段 2 切换 8 角色 Academic Paper Review 独立完成文献、新颖性、逻辑、方法/事实、引文与呈现审计并汇总 13 项修订意见；阶段 3 由 Research Studio 逐条解决全部 R01-R13、撰写作者回复信并重编 19 页出版级双栏 PDF 与 6.39 MB Distill HTML 绿色封版。"
        : "Stage 1 Research Studio drafts the 18-page v1 systems paper, 5 figures, and HTML report from pinned primary sources with fact-checker repair; Stage 2 switches to the 8-role Academic Paper Review squad to audit literature, novelty, logic, methods/facts, citations, and presentation into 13 prioritized findings; Stage 3 Research Studio resolves all 13/13 findings (R01-R13), authors the revision response, and seals the 19-page editorial TeX Live PDF and 6.39 MB Distill HTML after verification.",
      nodes: [
        { id: "inv", x: 26, y: 52, label: zh ? "主仓盘点 + 21 规范" : "Repo census + 21 specs" },
        { id: "analyst", x: 280, y: 52, label: zh ? "脚本核算 + 主张账本" : "Metrics + claim ledger", highlight: true },
        { id: "v1draft", x: 534, y: 52, label: zh ? "v1 论文 + 5 图 + HTML" : "v1 PDF + 5 figs + HTML" },
        { id: "fc1", x: 788, y: 52, label: zh ? "Fact-Check 拦截返工" : "Fact-check repair loop" },
        { id: "review7", x: 1044, y: 52, label: zh ? "7 专家并行独立审稿" : "7 parallel reviewers", highlight: true },
        { id: "reg", x: 26, y: 224, label: zh ? "整合台账 (0C/8M/5m)" : "Register (0C/8M/5m)" },
        { id: "revise", x: 280, y: 224, label: zh ? "v2 逐条落实 R01–R13" : "Resolve R01–R13 (v2)", highlight: true },
        { id: "compile", x: 534, y: 224, label: zh ? "TeX 21页 + 5.88MB" : "21p PDF + 5.88MB HTML" },
        { id: "fc2", x: 788, y: 224, label: zh ? "复核 + 浏览器视觉验收" : "Re-audit + visual gate" },
        { id: "seal", x: 1044, y: 224, label: zh ? "Camera-Ready 封版" : "Camera-Ready Sealed", highlight: true },
      ],
      paths: [
        ["inv", "analyst", "M232 91 H280"],
        ["analyst", "v1draft", "M486 91 H534"],
        ["v1draft", "fc1", "M740 91 H788"],
        ["fc1", "review7", "M994 91 H1044"],
        ["review7", "reg", "M1147 130 V168 H129 V224"],
        ["reg", "revise", "M232 263 H280"],
        ["revise", "compile", "M486 263 H534"],
        ["compile", "fc2", "M740 263 H788"],
        ["fc2", "seal", "M994 263 H1044"],
      ],
    })
  }

  if (id === "compaction") {
    return renderLinearGraph({
      id: "compaction-graph",
      zh,
      height: 360,
      title: zh ? "5 小时多专家科研与 v1→v2 终态重开协作图" : "5-hour multi-expert research and v1-to-v2 terminal reopen graph",
      desc: zh
        ? "Planner 制定章程后交由 Analyst 完成 25,200 组 v1 实验，Fact-Checker 独立复核并由 Writer 产出报告与视觉验收，期间触发一轮真实打回修复收敛至 v1 终态；随后向终态 Mission 追加 v2 需求并完整保留 82 份 v1 文件，增补 3,600 组混合策略与 150 轮失效剖析，经 Fact-Checker 零误差复核及二次复图封版。"
        : "Planner authors the charter, Analyst runs 25,200 v1 outcomes, Fact-Checker independently verifies numbers, Writer publishes the HTML report with real browser visual checks, and an orchestrator-triggered repair closes v1; reopening the terminal Mission preserves all 82 v1 files, adds 3,600 hybrid outcomes and a 150-turn failure taxonomy, passes zero-error fact-checking, and seals v2 after fresh visual review.",
      nodes: [
        { id: "planner", x: 26, y: 52, label: zh ? "Planner 章程 ×2" : "Planner charter ×2" },
        { id: "analyst1", x: 280, y: 52, label: zh ? "Analyst 25,200 实验" : "Analyst 25.2K runs", highlight: true },
        { id: "fc1", x: 534, y: 52, label: zh ? "Fact-Checker 复核 ×3" : "Fact-Checker ×3" },
        { id: "writer1", x: 788, y: 52, label: zh ? "Writer HTML + 视觉修" : "Writer HTML & fixes" },
        { id: "v1seal", x: 1044, y: 52, label: zh ? "v1 终态封版 (75产物)" : "v1 Completed (75)" },
        { id: "reopen", x: 26, y: 224, label: zh ? "v2 终态重开 (留v1)" : "v2 Terminal Reopen", highlight: true },
        { id: "analyst2", x: 280, y: 224, label: zh ? "Hybrid +3,600 评测" : "Hybrid +3,600 runs" },
        { id: "fc2", x: 534, y: 224, label: zh ? "零误差核验 (9e-13)" : "0-error check (9e-13)" },
        { id: "writer2", x: 788, y: 224, label: zh ? "12 SVG + 962KB 报告" : "12 SVGs + 962KB HTML" },
        { id: "v2seal", x: 1044, y: 224, label: zh ? "v2 复图封版 (140产物)" : "v2 Completed (140)", highlight: true },
      ],
      paths: [
        ["planner", "analyst1", "M232 91 H280"],
        ["analyst1", "fc1", "M486 91 H534"],
        ["fc1", "writer1", "M740 91 H788"],
        ["writer1", "v1seal", "M994 91 H1044"],
        ["v1seal", "reopen", "M1147 130 V168 H129 V224"],
        ["reopen", "analyst2", "M232 263 H280"],
        ["analyst2", "fc2", "M486 263 H534"],
        ["fc2", "writer2", "M740 263 H788"],
        ["writer2", "v2seal", "M994 263 H1044"],
      ],
    })
  }

  if (id === "pulse") {
    return renderLinearGraph({
      id: "pulse-graph",
      zh,
      height: 280,
      title: zh ? "Pulse Studio 构建与浏览器实测流程" : "Pulse Studio build and live browser verification flow",
      desc: zh
        ? "读取需求规范后编写四个零依赖应用文件，先过语法检查，再由内置浏览器实测桌面与移动端交互并修复溢出，最后形成可审阅的变更记录。"
        : "Reads the specification, generates four zero-dependency files, runs syntax checks, verifies desktop and mobile interactions in the built-in browser, repairs a mobile overflow, and leaves reviewable file diffs.",
      nodes: [
        { id: "spec", x: 26, y: 101, label: zh ? "读取 README 规范" : "Read README spec" },
        { id: "build", x: 284, y: 101, label: zh ? "构建四份应用源码" : "Build 4 app files", highlight: true },
        { id: "syntax", x: 542, y: 38, label: zh ? "Node 语法与端口校验" : "Syntax & PORT checks" },
        { id: "browser", x: 542, y: 164, label: zh ? "内置浏览器双端实测" : "Live browser checks" },
        { id: "fix", x: 800, y: 164, label: zh ? "修复移动端溢出" : "Fix mobile overflow" },
        { id: "review", x: 1054, y: 101, label: zh ? "Review 差异与交付" : "Review diff & deliver" },
      ],
      paths: [
        ["spec", "build", "M232 140 H284"],
        ["build", "syntax", "M490 140 C516 140 516 77 542 77"],
        ["build", "browser", "M490 140 C516 140 516 203 542 203"],
        ["browser", "fix", "M748 203 H800"],
        ["syntax", "review", "M748 77 H1008 C1030 77 1030 140 1054 140"],
        ["fix", "review", "M1006 203 C1030 203 1030 140 1054 140"],
      ],
    })
  }

  if (id === "revenue") {
    return renderLinearGraph({
      id: "revenue-graph",
      zh,
      height: 280,
      title: zh ? "Q4 多区域营收对账与图表交付流程" : "Q4 multi-region revenue audit and chart delivery flow",
      desc: zh
        ? "并行读取核对口径、脚本与四份区域 CSV，运行脚本生成汇总 CSV，独立逐条交叉校验全部 13 条原始记录，再输出交互式图表产物与汇总表。"
        : "Reads reconciliation rules, script, and four regional CSVs, runs the script to write the summary CSV, cross-checks all 13 raw rows independently, and publishes an interactive chart artifact plus summary table.",
      nodes: [
        { id: "inputs", x: 26, y: 101, label: zh ? "口径 + 四区域 CSV" : "Rules + 4 region CSVs" },
        { id: "run", x: 284, y: 101, label: zh ? "运行 reconcile.mjs" : "Run reconcile.mjs", highlight: true },
        { id: "verify", x: 542, y: 101, label: zh ? "独立交叉核对 13 条" : "Cross-check 13 rows" },
        { id: "chart", x: 800, y: 38, label: zh ? "发布交互图表产物" : "Interactive chart" },
        { id: "table", x: 800, y: 164, label: zh ? "输出汇总表与 CSV" : "Summary table & CSV" },
        { id: "audit", x: 1054, y: 101, label: zh ? "原件只读可溯源" : "Source-bound audit" },
      ],
      paths: [
        ["inputs", "run", "M232 140 H284"],
        ["run", "verify", "M490 140 H542"],
        ["verify", "chart", "M748 140 C774 140 774 77 800 77"],
        ["verify", "table", "M748 140 C774 140 774 203 800 203"],
        ["chart", "audit", "M1006 77 C1030 77 1030 140 1054 140"],
        ["table", "audit", "M1006 203 C1030 203 1030 140 1054 140"],
      ],
    })
  }

  if (id === "ledger") {
    return renderLinearGraph({
      id: "ledger-graph",
      zh,
      height: 280,
      title: zh ? "复式账本 Mission 多专家协作与独立审阅流程" : "Ledger Mission multi-agent repair and independent review flow",
      desc: zh
        ? "编排器先复现基线失败测试并定位两处核心缺陷，修复源码并扩充边界回归测试，随后交由独立验证角色执行 14,014 组边界检查并交付可审阅工作树。"
        : "The orchestrator reproduces baseline test failures, repairs both modules, expands regression coverage, hands off to an independent base-tester for 14,014 edge checks, and delivers an unstaged diff for review.",
      nodes: [
        { id: "repro", x: 26, y: 101, label: zh ? "复现 bun test 失败" : "Reproduce test fails" },
        { id: "fix", x: 284, y: 101, label: zh ? "修复分摊与冲正逻辑" : "Fix rounding & ledger", highlight: true },
        { id: "tests", x: 542, y: 101, label: zh ? "扩充至 9 项回归测试" : "Expand to 9 tests" },
        { id: "reviewer", x: 800, y: 101, label: zh ? "base-tester 独立审阅" : "Independent review" },
        { id: "deliver", x: 1054, y: 101, label: zh ? "交付卡片与 Git 差异" : "Delivery & Git diff" },
      ],
      paths: [
        ["repro", "fix", "M232 140 H284"],
        ["fix", "tests", "M490 140 H542"],
        ["tests", "reviewer", "M748 140 H800"],
        ["reviewer", "deliver", "M1006 140 H1054"],
      ],
    })
  }

  const nodes = [
    { id: "sources", x: 30, y: 182, label: zh ? "资料与数据" : "Sources & data" },
    { id: "train", x: 274, y: 182, label: zh ? "CUDA 训练" : "CUDA training" },
    { id: "site", x: 532, y: 55, label: zh ? "监控与推理网页" : "Monitor & inference" },
    { id: "figures", x: 532, y: 298, label: zh ? "架构与实验图表" : "Architecture & figures" },
    { id: "paper", x: 785, y: 298, label: zh ? "ACL 格式论文" : "ACL-style paper" },
    { id: "review", x: 1038, y: 182, label: zh ? "独立审校" : "Independent review" },
    { id: "repo", x: 1038, y: 412, label: zh ? "仓库与交付" : "Repository & delivery" },
  ]
  const paths = [
    ["sources", "train", "M230 222 H274"],
    ["train", "site", "M474 222 C506 222 500 95 532 95"],
    ["train", "figures", "M474 222 C506 222 500 338 532 338"],
    ["figures", "paper", "M732 338 H785"],
    ["site", "review", "M732 95 H1118 Q1138 95 1138 115 V182"],
    ["paper", "review", "M985 338 C1018 338 1005 222 1038 222"],
    ["review", "repo", "M1138 262 V412"],
  ]
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1290 535" role="img" aria-labelledby="research-graph-title research-graph-desc">
    <title id="research-graph-title">${zh ? "研究工程的工作关系图" : "Research engineering relationship graph"}</title>
    <desc id="research-graph-desc">${zh ? "资料与数据进入 CUDA 训练，分支到网页和图表，图表支撑论文，网页与论文汇入审校后交付仓库。依据任务要求整理，非运行时间线。" : "Sources feed training, which branches into a live site and figures; figures support the paper, and the work joins at review before repository delivery. A requirements-based illustration, not a runtime timeline."}</desc>
    <defs><marker id="research-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1 9 5 1 9" fill="none" stroke="#8193ba" stroke-width="1.5"/></marker></defs>
    <rect width="1290" height="535" rx="24" fill="#f7f9fd"/>
    <g fill="none" stroke="#8193ba" stroke-width="2">${paths.map(([from, to, d]) => `<path data-from="${from}" data-to="${to}" d="${d}" marker-end="url(#research-arrow)"/>`).join("")}</g>
    <g font-family="Arial, Microsoft YaHei, sans-serif">${nodes.map((node) => `<g data-node="${node.id}" transform="translate(${node.x} ${node.y})"><rect width="200" height="80" rx="16" fill="${node.id === "train" ? "#365bed" : "#fff"}" stroke="#dbe0e9"/><text x="100" y="47" text-anchor="middle" font-size="${zh ? 21 : 17}" font-weight="600" fill="${node.id === "train" ? "#fff" : "#273247"}">${escape(node.label)}</text></g>`).join("")}</g>
  </svg>`
}

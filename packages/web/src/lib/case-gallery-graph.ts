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
  const zh = locale === "zh-cn"

  if (id === "self-paper") {
    return renderLinearGraph({
      id: "self-paper-graph",
      zh,
      height: 360,
      title: zh
        ? "OpenCorvus 自述论文三阶段双专家团协作图"
        : "OpenCorvus self-authored paper 3-stage dual-squad coordination graph",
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
        { id: "compile", x: 534, y: 224, label: zh ? "TeX 19页 + 6.39MB" : "19p PDF + 6.39MB HTML" },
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

  return renderLinearGraph({
    id: "obsidian-bastion-graph",
    zh,
    height: 360,
    title: zh
      ? "《黑曜防线：弹道堡垒》多专家游戏构建与框架压测协作图"
      : "Obsidian Bastion multi-expert game engineering & harness hardening graph",
    desc: zh
      ? "基于详细游戏规格由 Advanced 专家团完成架构切片与接口契约，随后并行推进电网拓扑、物理弹道/地形破坏、6 战役 + 3 Boss 仿真引擎、Canvas2D 渲染与双语地图编辑器，通过 39/39 确定性单测（2,053 次断言）与真实浏览器 1440x900 视觉微调，并同步反向驱动 OpenCorvus Harness 完成 6 轮底层稳定性与缓存升级。"
      : "Driven by a detailed game specification, the Advanced squad registers architecture slices and interface contracts, builds the multi-hop power grid, ballistic/destructible-terrain simulation, 6 campaigns + 3 bosses, Canvas2D renderer, and bilingual Map Editor, passes 39/39 deterministic tests (2,053 assertions) plus 1440x900 real-browser visual polish, and feeds production telemetry directly into 6 commits of OpenCorvus Harness upgrades.",
    nodes: [
      { id: "brief", x: 26, y: 52, label: zh ? "游戏规格 + 10 项需求" : "Game Brief + 10 REQs" },
      { id: "arch", x: 280, y: 52, label: zh ? "架构切片 + UI 契约" : "Arch slices + UI spec", highlight: true },
      { id: "sim", x: 534, y: 52, label: zh ? "电网/弹道/地形引擎" : "Grid/ballistic engine" },
      { id: "levels", x: 788, y: 52, label: zh ? "6 战役 + 3 Boss + 编辑器" : "6 maps + 3 Boss + Edit", highlight: true },
      { id: "render", x: 1044, y: 52, label: zh ? "Canvas2D + Web Audio" : "Canvas2D + Web Audio" },
      { id: "tests", x: 26, y: 224, label: zh ? "39/39 单测 (2,053断言)" : "39/39 tests (2,053)", highlight: true },
      { id: "audit", x: 280, y: 224, label: zh ? "SQLite 压测暴露根因" : "SQLite harness audit" },
      { id: "harness", x: 534, y: 224, label: zh ? "6 轮 Harness 根因修复" : "6 Harness fix commits", highlight: true },
      { id: "visual", x: 788, y: 224, label: zh ? "1440×900 视觉微调" : "1440×900 visual polish" },
      { id: "ship", x: 1044, y: 224, label: zh ? "116 KB 零依赖上线" : "116 KB live playable", highlight: true },
    ],
    paths: [
      ["brief", "arch", "M232 91 H280"],
      ["arch", "sim", "M486 91 H534"],
      ["sim", "levels", "M740 91 H788"],
      ["levels", "render", "M994 91 H1044"],
      ["render", "tests", "M1147 130 V168 H129 V224"],
      ["tests", "audit", "M232 263 H280"],
      ["audit", "harness", "M486 263 H534"],
      ["harness", "visual", "M740 263 H788"],
      ["visual", "ship", "M994 263 H1044"],
    ],
  })
}

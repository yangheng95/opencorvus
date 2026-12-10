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
        ? "OpenCorvus 交互式自述论文全链路双专家团协作图"
        : "OpenCorvus interactive self-authored paper end-to-end dual-squad graph",
      desc: zh
        ? "一份 PAPER_BRIEF 驱动全链路闭环：阶段 1 由 Research Studio 基于真实源码与 28,800 组数据生成 9,061 条主张账本、5 张矢量图、TeX PDF 与交互式网页，并经 Fact-Checker 拦截修订；阶段 2 切换 8 角色 Academic Paper Review 并行审计并汇总 13 项修订意见；阶段 3 单次 52 分 55 秒运行一次性修复全部 R01-R13、输出作者回复信并封版 6.39 MB 交互式 HTML 论文与 19 页双栏 PDF。"
        : "One PAPER_BRIEF drives the full research-to-publication loop: Stage 1 Research Studio compiles primary-source metrics, a 9,061-claim ledger, 5 vector figures, TeX PDF, and interactive web paper with fact-check repair; Stage 2 runs 8-role Academic Paper Review into 13 findings; Stage 3 resolves all 13/13 findings (R01-R13) in one 52m 55s pass and seals the 6.39 MB interactive HTML reader and 19-page PDF.",
      nodes: [
        { id: "inv", x: 26, y: 52, label: zh ? "一份规格 + 主仓盘点" : "One Brief + Repo Census" },
        { id: "analyst", x: 280, y: 52, label: zh ? "脚本核算 + 9,061主张" : "Metrics + 9,061 Claims", highlight: true },
        { id: "v1draft", x: 534, y: 52, label: zh ? "初稿 + 5 图 + 交互页" : "Draft + 5 Figs + HTML" },
        { id: "fc1", x: 788, y: 52, label: zh ? "Fact-Check 拦截返工" : "Fact-Check Repair Loop" },
        { id: "review7", x: 1044, y: 52, label: zh ? "8 角色并行独立审稿" : "8-Role Independent Audit", highlight: true },
        { id: "reg", x: 26, y: 224, label: zh ? "审稿台账 (0C/8M/5m)" : "Register (0C/8M/5m)" },
        { id: "revise", x: 280, y: 224, label: zh ? "单次 53m 解决 13/13" : "1 Pass: 13/13 Fixed", highlight: true },
        { id: "compile", x: 534, y: 224, label: zh ? "6.39MB 交互 + 19p PDF" : "6.39MB HTML + 19p PDF" },
        { id: "fc2", x: 788, y: 224, label: zh ? "复核 + 浏览器视觉验收" : "Re-Audit + Visual Gate" },
        { id: "seal", x: 1044, y: 224, label: zh ? "交互论文在线封版" : "Interactive Paper Live", highlight: true },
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
      ? "《黑曜防线：弹道堡垒》单次运行全闭环交付协作图"
      : "Obsidian Bastion single-run end-to-end delivery graph",
    desc: zh
      ? "单次不中断 Mission（tsk_g00VdPB5IZ00nRDtX1od，3 小时 28 分 / 20 会话 / 1,357 轮 / 0 报错 / 87.2% KV 缓存）：从一份 GAME_BRIEF.md 自动产出 31 条验收契约与架构切片，在 8 个隔离 Git Worktree 中并行构建 60 Hz 确定性仿真内核、6 大战役与 3 Boss、熔炉测绘 Canvas2D 渲染器、Web Audio 合成器与 OB1 地图编辑器，通过独立测试工程师编写的 46/46 单测（1,513 断言），经可见 Chrome 22 张截图复查自主发现并修复 4 项细节问题，直接零手工打补丁输出 104 KB 在线可玩成品。"
      : "Single uninterrupted Mission (tsk_g00VdPB5IZ00nRDtX1od, 3h 28m, 20 sessions, 1,357 turns, 0 errors, 87.2% KV cache): from one GAME_BRIEF.md through 31 numbered requirements and architecture contracts, 8 isolated Git worktrees building the 60 Hz deterministic core, 6 campaigns, 3 bosses, Furnace Survey renderer, procedural audio, and OB1 Map Editor, 46/46 independent tests (1,513 assertions), visible-Chrome inspection (22 captures), autonomous 4-issue self-repair, and direct 104 KB static release.",
    nodes: [
      { id: "brief", x: 26, y: 52, label: zh ? "一份规格 + 31 项契约" : "1 Brief + 31 REQs" },
      { id: "arch", x: 280, y: 52, label: zh ? "架构切片 + 8 隔离树" : "Arch + 8 Worktrees", highlight: true },
      { id: "sim", x: 534, y: 52, label: zh ? "60Hz 内核/电网/弹道" : "60Hz Core/Grid/Arc" },
      { id: "levels", x: 788, y: 52, label: zh ? "6 战区 + 3 Boss + OB1" : "6 Maps + 3 Boss + OB1", highlight: true },
      { id: "render", x: 1044, y: 52, label: zh ? "熔炉测绘 + Web Audio" : "Furnace Art + Audio" },
      { id: "tests", x: 26, y: 224, label: zh ? "46/46 独立单测 (1,513)" : "46/46 Tests (1,513)", highlight: true },
      { id: "chrome", x: 280, y: 224, label: zh ? "Chrome 22 截图核查" : "Chrome 22 Captures" },
      { id: "repair", x: 534, y: 224, label: zh ? "同轮自主修复 4 缺陷" : "In-Run 4-Fix Repair", highlight: true },
      { id: "zero", x: 788, y: 224, label: zh ? "1,357 轮 0 错 / 87.2%" : "1,357 Turns · 0 Err" },
      { id: "ship", x: 1044, y: 224, label: zh ? "104 KB 零补丁上线" : "104 KB Live Release", highlight: true },
    ],
    paths: [
      ["brief", "arch", "M232 91 H280"],
      ["arch", "sim", "M486 91 H534"],
      ["sim", "levels", "M740 91 H788"],
      ["levels", "render", "M994 91 H1044"],
      ["render", "tests", "M1147 130 V168 H129 V224"],
      ["tests", "chrome", "M232 263 H280"],
      ["chrome", "repair", "M486 263 H534"],
      ["repair", "zero", "M740 263 H788"],
      ["zero", "ship", "M994 263 H1044"],
    ],
  })
}

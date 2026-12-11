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

  if (id === "meridian-quant") {
    return renderLinearGraph({
      id: "meridian-quant-graph",
      zh,
      height: 360,
      title: zh
        ? "Meridian Systematic 多专家团一键项目落地与对抗审计协作图"
        : "Meridian Systematic multi-squad one-click landing and adversarial audit graph",
      desc: zh
        ? "单份 MISSION_BRIEF.md 驱动 6 小时 31 分跨专家团闭环（42 会话 / 2,411 轮 / 3.12 亿 token / 94.8% KV Cache / 18/18 Compaction 0 错 / 132 process 0 误杀）：阶段 1 由 Research Studio 冻结 14 ETF + 4 FRED 真实市场数据并做离线字节复现；阶段 2 自主改派 Advanced 构建规范 Python 量化引擎与防前视测试；阶段 3 三路并行产出 449 KB 零 CDN 交互回测终端（1.78e-15 对齐）、628,442 活公式 Excel 与 15 页投委会 PPTX；阶段 4 四路独立风控审计抓出 CPCV 状态泄漏（MR-GOV-01），触发上游三方定点整改并通过全套独立复验。"
        : "One MISSION_BRIEF.md driving a 6h 31m multi-squad loop (42 sessions, 2,411 turns, 312.06M tokens, 94.8% KV cache, 18/18 compactions, 132 process calls with 0 false kills): Stage 1 Research Studio freezes 14 ETFs + 4 FRED series with byte-identical offline replay; Stage 2 autonomously reroutes to Advanced for the canonical Python engine & anti-lookahead checks; Stage 3 delivers the 449 KB zero-CDN interactive terminal (1.78e-15 parity), 628,442-formula Excel, and 15-slide IC PPTX in parallel; Stage 4 four-role independent adversarial audit catches CPCV split-state leakage (MR-GOV-01), triggers upstream remediation, and publishes verified deliverables.",
      nodes: [
        { id: "freeze", x: 26, y: 52, label: zh ? "14 ETF + 4 FRED 冻结" : "14 ETF + 4 FRED Freeze" },
        { id: "route", x: 280, y: 52, label: zh ? "自主跨团改派工程团" : "Autonomous Reroute", highlight: true },
        { id: "py", x: 534, y: 52, label: zh ? "Python 引擎 + 防前视" : "Python + Anti-Lookahead" },
        { id: "term", x: 788, y: 52, label: zh ? "零CDN终端 (1.78e-15)" : "Live Terminal (1.78e-15)", highlight: true },
        { id: "office", x: 1044, y: 52, label: zh ? "628K公式表 + 15页PPT" : "628K XLSX + 15p PPTX" },
        { id: "audit4", x: 26, y: 224, label: zh ? "4 角色独立风控审计" : "4-Role Adversarial Audit", highlight: true },
        { id: "catch", x: 280, y: 224, label: zh ? "抓出 CPCV 跨折泄漏" : "Caught MR-GOV-01 Leak" },
        { id: "fix", x: 534, y: 224, label: zh ? "上游三方并行定点整改" : "3-Team Upstream Fix", highlight: true },
        { id: "recheck", x: 788, y: 224, label: zh ? "94.8% KV · 16测全绿" : "94.8% KV · Re-Verified" },
        { id: "live", x: 1044, y: 224, label: zh ? "五件套平台上线交付" : "Live Platform & Files", highlight: true },
      ],
      paths: [
        ["freeze", "route", "M232 91 H280"],
        ["route", "py", "M486 91 H534"],
        ["py", "term", "M740 91 H788"],
        ["term", "office", "M994 91 H1044"],
        ["office", "audit4", "M1147 130 V168 H129 V224"],
        ["audit4", "catch", "M232 263 H280"],
        ["catch", "fix", "M486 263 H534"],
        ["fix", "recheck", "M740 263 H788"],
        ["recheck", "live", "M994 263 H1044"],
      ],
    })
  }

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

import { getLocale } from "./i18n"

interface ReviewedSkillDescription {
  readonly source: string
  readonly "zh-CN": string
}

const BUILTIN_SKILL_DESCRIPTIONS: Readonly<Record<string, ReviewedSkillDescription>> = {
  archify: {
    source:
      "Turn repository codebases, system designs, Git/PR diffs, or Mermaid drafts into self-contained, interactive standalone HTML architecture and flow explorers with pan/zoom SVG canvases, upstream/downstream dependency tracing, animated flow particles, real file:line evidence drawers, dark/light themes, and crisp SVG/PNG exports.",
    "zh-CN":
      "将代码仓库、系统设计、Git/PR 差异或 Mermaid 草稿转化为自包含的交互式独立 HTML 架构与流程浏览器，支持平移缩放 SVG 画布、上下游依赖追踪、动态流向粒子、真实文件行号证据抽屉、明暗主题切换以及高清 SVG/PNG 导出。",
  },
  "browser-use": {
    source:
      "Operate rendered web pages through OpenCorvus native Browser Use tools (ARIA snapshot refs, incremental diffs, batched actions, WebMCP, and isolated or attached Chrome sessions).",
    "zh-CN":
      "通过 OpenCorvus 原生 Browser Use 工具操作已渲染网页，支持 ARIA 快照引用、增量差异、批量动作、WebMCP 以及隔离或附着式 Chrome 会话。",
  },
  "computer-use": {
    source:
      "Operate native desktop applications through OpenCorvus native Computer Use tools (window-first accessibility tree, background element_token actions, local zoom, and opt-in desktop escalation).",
    "zh-CN":
      "通过 OpenCorvus 原生 Computer Use 工具操作桌面应用，支持窗口优先无障碍树、后台 element_token 操作、局部放大及按需升级至全桌面控制。",
  },
  "design-taste-frontend": {
    source:
      "Apply context-aware visual design intelligence to webpages, dashboards, landing pages, and frontend product redesigns. Commit to a coherent domain aesthetic, consult curated design-system and layout references on demand, eliminate generic AI-template patterns, and verify through real rendered-page inspection.",
    "zh-CN":
      "为网页、数据看板、落地页与前端产品重构提供结合语境的视觉设计能力：确立一致的领域美学、按需参考精选设计系统与布局范式、消除千篇一律的 AI 模板感，并通过真实渲染页面检视验收。",
  },
  "grill-me": {
    source:
      "Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases.",
    "zh-CN":
      "围绕方案、决策或构想对用户进行深度追问与压力测试，适合在用户希望推敲思路或主动要求拷问方案时启用。",
  },
  nuwa: {
    source:
      'First-principles cognitive framework distiller and multi-lens decision council ("Nuwa"). Distill real domain pioneers, thinkers, or architects from verified primary sources into executable mental models, decision heuristics, and anti-pattern filters, or convene contrasting cognitive lenses to diagnose hard engineering, product, and strategy dilemmas.',
    "zh-CN":
      "第一性原理认知框架提炼器与多视角决策议会（“女娲”）：基于可验证一手资料提炼领域先驱、思想家或架构师的可执行心智模型、决策启发与反模式过滤器，或组织多视角会诊复杂工程、产品与战略难题。",
  },
  "open-design": {
    source:
      "Multi-direction UI/UX artboard canvas and visual deliverable studio. Explore 3 distinct design directions side-by-side on an interactive infinite canvas with CSS redline/token inspection, extract and lock brand specs from screenshots or codebases, and craft exportable multi-card visual carousels, posters, and SVG infographics.",
    "zh-CN":
      "多方向 UI/UX 画板与视觉交付工作室：在交互式无限画布上并排探索 3 种设计方向并查看 CSS 标注与设计令牌，从截图或代码库提取并锁定品牌规范，产出可导出的多卡轮播、海报与 SVG 信息图。",
  },
  "research-report": {
    source:
      "Produce a multi-source research report — comparison matrix, capability survey, market analysis, recommendation document — backed by `websearch` (and `webfetch` only after `websearch` returns a concrete URL). Activate when the deliverable is a markdown report rather than running software, and the work is fundamentally synthesising prose from external sources rather than writing code. Signals — the brief asks for 报告 / 调研 / 对比 / 分析 / 综述 / 功能矩阵 / 评估 / 建议 / report / comparison / matrix / analysis / survey / recommendation; or compares named third-party products / platforms / vendors; or asks for a structured insight + recommendation document. Do NOT activate for code tasks, even when the code happens to consume third-party APIs.",
    "zh-CN":
      "结合网络检索生成多来源调研报告（对比矩阵、能力评估、市场分析与建议文档），适用于需要综合外部资料撰写 Markdown 洞察与选型报告的场景，不用于编写软件代码任务。",
  },
  "vision-toolkit": {
    source:
      "Quantitative visual diagnostics, coordinate ruler grounding, palette & WCAG contrast extraction, long-screenshot region reading, and SSIM/pixel-diff verification using `vision_inspect` and `read` (`imageRegion`).",
    "zh-CN":
      "基于 `vision_inspect` 与 `read`（`imageRegion`）提供定量视觉诊断、坐标标尺定位、配色与 WCAG 对比度提取、长截图分区阅读及 SSIM/像素差异校验。",
  },
  "web-artifacts-builder": {
    source:
      "Build rich, interactive, production-grade standalone HTML webpages and multi-component web applications (dashboards, interactive reports, landing pages, calculators, visualizations, SaaS prototypes). Combines cohesive CSS token systems, crisp inline SVG iconography and data visualization, complete interactive state, accessibility, and real-browser visual self-QA.",
    "zh-CN":
      "构建生产级交互式独立 HTML 网页与多组件 Web 应用（看板、交互报告、落地页、计算器、可视化与 SaaS 原型），整合统一 CSS 令牌体系、清晰内联 SVG 图标与图表、完整交互状态、无障碍支持与真机视觉自检。",
  },
  "work-artifacts": {
    source:
      "Produce publication-grade editable DOCX documents (themes, portrait/landscape, TOC, footnotes, H1-H3, executive callouts, KPI strips, headers/footers, styled tables, inline runs, pictures, native charts with reference/trend lines), XLSX financial/business workbooks (live formulas, 18 number formats, multi-section headers, dropdown validations, sparklines, iconsets/databars, stacked/analytics charts), and PPTX decks (deck theme/footer, merged tables, connectors, high-contrast charts with reference/trend lines) through the OpenCorvus Work Artifact Harness.",
    "zh-CN":
      "通过 OpenCorvus 办公产物引擎生成出版级可编辑 DOCX 文档、带实时公式与数据可视化的 XLSX 财务/业务工作簿，以及支持主题排版、合并表格与高对比度图表的 PPTX 演示文稿。",
  },
}

function isUntranslatedEnglishText(text: string): boolean {
  return /[A-Za-z]{3,}/.test(text) && !/[\u4e00-\u9fff]/.test(text)
}

export function builtinSkillDescription(skill: {
  name: string
  description?: string
}): { text: string | undefined; lang?: "en" } {
  const original = skill.description
  if (!original) return { text: original }
  if (getLocale() !== "zh-CN") return { text: original }
  const reviewed = BUILTIN_SKILL_DESCRIPTIONS[skill.name]
  if (reviewed && reviewed.source === original) {
    return { text: reviewed["zh-CN"] }
  }
  return isUntranslatedEnglishText(original) ? { text: original, lang: "en" } : { text: original }
}

export function builtinSkillSearchTerms(skill: {
  name: string
  description?: string
}): (string | undefined)[] {
  const original = skill.description
  if (!original) return []
  const reviewed = BUILTIN_SKILL_DESCRIPTIONS[skill.name]
  return reviewed && reviewed.source === original ? [original, reviewed["zh-CN"]] : [original]
}

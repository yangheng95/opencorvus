import type { SiteLocale } from "./landing-copy"

export interface EmbeddedToolStep {
  tool: string
  target: string
  detail: string
}

export interface EmbeddedAuditCall {
  id: string
  agent: string
  verdict: "rejected" | "passed"
  chipSummary: string
  roundLabel: string
  traditionalTrap: string
  findingCode: string
  findingLocation: string
  findingSummary: string
  evidenceOutput: string
  resolutionNote: string
}

export interface EmbeddedDiffLine {
  kind: "ctx" | "del" | "add" | "hunk"
  text: string
}

export interface EmbeddedDeliverable {
  name: string
  meta: string
  badge: string
  href?: string
}

export interface EmbeddedSteerPreset {
  id: string
  chipLabel: string
  prompt: string
  toolSummary: string
  assistantReply: string
  recheckAgent: string
  recheckChip: string
  recheckFindingSummary: string
  recheckEvidence: string
}

export interface EmbeddedScenario {
  id: string
  categoryPill: string
  project: string
  sidebarTitle: string
  sidebarCatch: string
  sessionTitle: string
  statusBadge: string
  branch: string
  worktreeName: string
  worktreeState: string
  worktreeDetail: string
  modelMix: string
  pinnedItems: string[]
  userPrompt: string
  phase1ToolsSummary: string
  phase1Tools: EmbeddedToolStep[]
  phase1Text: string
  auditReject: EmbeddedAuditCall
  phase2ToolsSummary: string
  phase2Tools: EmbeddedToolStep[]
  phase2Text: string
  auditPass: EmbeddedAuditCall
  diffFile: string
  diffStats: string
  diffLines: EmbeddedDiffLine[]
  deliverables: EmbeddedDeliverable[]
  steerPresets: EmbeddedSteerPreset[]
}

export interface EmbeddedWorkbenchCopy {
  eyebrow: string
  title: string
  lead: string
  guidePills: string[]
  chrome: {
    workbenchName: string
    scenariosHeading: string
    contractHeading: string
    envButtonLabel: string
    dockButtonLabel: string
    envWorkspaceHeading: string
    envWorktreeLabel: string
    envModelsHeading: string
    envSandboxLabel: string
    tabAudit: string
    tabDiff: string
    tabDeliverables: string
    auditTrapHeading: string
    auditVerdictHeading: string
    auditLogHeading: string
    auditStatusHeading: string
    verdictRejected: string
    verdictPassed: string
    steerBarLabel: string
    steerResetLabel: string
    steerInjectedBadge: string
    composerPlaceholder: string
    composerSendLabel: string
    modePill: string
    sandboxPill: string
    contractPill: string
  }
  scenarios: EmbeddedScenario[]
}

export function getEmbeddedWorkbenchCopy(locale: SiteLocale): EmbeddedWorkbenchCopy {
  const zh = locale === "zh-cn"

  if (zh) {
    return {
      eyebrow: "网页内嵌真实 v0.2 工作台 · 无需安装直接交互",
      title: "亲手点一下：看独立验收子 Agent 如何把“半成品”拦在交付之前",
      lead:
        "下方就是 OpenCorvus v0.2 本地工作台的真实界面。切换左侧 4 类常见任务，点击对话流里的独立子 Agent 查看它抓到了什么隐患、怎样打回改好，或在底部插一句话体验中途补需求。",
      guidePills: [
        "1. 左侧切换「写代码 / 做应用 / 数据+Excel / 深度报告」",
        "2. 点击对话中的子 Agent 芯片，在右侧查看挑刺证据与返工 Diff",
        "3. 点右上角环境按钮看隔离 Worktree，或在底部发一句中途约束",
      ],
      chrome: {
        workbenchName: "OpenCorvus · v0.2",
        scenariosHeading: "真实交付场景",
        contractHeading: "本任务硬性验收底线",
        envButtonLabel: "查看工作区与隔离 Worktree",
        dockButtonLabel: "展开或收起右侧验收面板",
        envWorkspaceHeading: "WORKSPACE",
        envWorktreeLabel: "隔离 Git Worktree",
        envModelsHeading: "MODEL MIX & SANDBOX",
        envSandboxLabel: "OS 级工作区写沙箱已启用",
        tabAudit: "独立挑刺记录",
        tabDiff: "打回返工 Diff",
        tabDeliverables: "最终交付物",
        auditTrapHeading: "普通单循环 AI 在这里为什么会翻车？",
        auditVerdictHeading: "独立子 Agent 核验结论",
        auditLogHeading: "实跑复现与检查输出",
        auditStatusHeading: "流转处置",
        verdictRejected: "拦截打回 · 要求重修",
        verdictPassed: "独立复验通过",
        steerBarLabel: "试试在运行中途插话补一条要求（无需打断重来）：",
        steerResetLabel: "清除追加演示",
        steerInjectedBadge: "已在步骤安全边界平滑接入",
        composerPlaceholder: "输入你想中途追加的约束，按回车或点击右侧发送…",
        composerSendLabel: "发送中途引导",
        modePill: "Code · Mission",
        sandboxPill: "本地沙箱保护",
        contractPill: "验收底线已锁定",
      },
      scenarios: [
        {
          id: "backend-refactor",
          categoryPill: "日常后端研发",
          project: "billing-api",
          sidebarTitle: "支付回调幂等重构与并发压测",
          sidebarCatch: "单测全绿后揪出并发双扣隐患",
          sessionTitle: "重构 Stripe / Adyen 回调幂等处理，通过高并发重复投递验证",
          statusBadge: "独立复验已通过 · 拦截并修复 1 处并发竞态",
          branch: "feat/webhook-idempotency",
          worktreeName: "wt-billing-02 · 仅授权修改 src/webhook/**",
          worktreeState: "隔离工作树干净 · 4 个文件已通过复审",
          worktreeDetail: "随时可一键合入主分支，零未跟踪残留",
          modelMix: "执行: DeepSeek V3.2 · 独立审计: Claude Opus 4.6",
          pinnedItems: [
            "64 并发重复回调 0 双重入账",
            "保持 /v1/webhooks 响应格式零破坏",
            "独立 code-reviewer 压测签收才算完工",
          ],
          userPrompt:
            "把 Stripe 和 Adyen 支付回调改成严格幂等，补上并发重试保护，别只跑几个单线程单测糊弄我，真跑过并发压测再交活。",
          phase1ToolsSummary: "Read 6 个文件 · Edit 3 个文件 · Bash bun test (14/14 单测全绿)",
          phase1Tools: [
            { tool: "Read", target: "src/webhook/handler.ts, src/db/schema.ts", detail: "定位现有入账事务与幂等键查询位置" },
            { tool: "Edit", target: "src/webhook/idempotency.ts (+62 -19)", detail: "编写幂等表查询与状态写入逻辑" },
            { tool: "Bash", target: "bun test tests/webhook.unit.test.ts", detail: "14 passed, 0 failed (182ms)" },
          ],
          phase1Text:
            "已完成 Stripe 与 Adyen 回调的数据库幂等封装，14 项常规单元测试全部通过。移交独立 code-reviewer 做并发与边界验收。",
          auditReject: {
            id: "audit-pay-1",
            agent: "code-reviewer",
            verdict: "rejected",
            chipSummary: "拦截 PAY-RACE-02：先查后写竞态导致 64 并发下出现 4 次重复入账",
            roundLabel: "第 1 轮独立验收 · 拒绝签收",
            traditionalTrap:
              "14/14 常规单测已经全绿！普通“自己给自己判卷”的 AI 此时会直接报喜交差，把高并发双扣款事故留到线上爆发。",
            findingCode: "PAY-RACE-02 · 非原子判重竞态",
            findingLocation: "src/webhook/idempotency.ts:44-59",
            findingSummary:
              "代码先 SELECT 判断是否存在再 INSERT。同毫秒到达的网关重试会同时读到空记录并重复入账；且下游超时后 processing 状态永久卡死。",
            evidenceOutput:
              "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --key=evt_991\n[FAIL] Expected 1 ledger row for evt_991, got 4 duplicate postings!\n[ACTION] Bounce back to builder with repro script.",
            resolutionNote: "已驳回完工状态，携带复现脚本自动打回上游重写原子抢锁逻辑。",
          },
          phase2ToolsSummary: "Edit idempotency.ts · Bash 64 并发 × 1,000 轮重放压测 (78/78 全绿)",
          phase2Tools: [
            {
              tool: "Edit",
              target: "src/webhook/idempotency.ts (+38 -24)",
              detail: "改为单条 SQL 唯一约束 UPSERT 原子抢锁 + 30s 故障租约自动回收",
            },
            {
              tool: "Bash",
              target: "bun test tests/webhook.unit.test.ts tests/webhook.concurrency.test.ts",
              detail: "78 passed (1,000 轮 64 并发重放 0 重复入账)",
            },
          ],
          phase2Text:
            "已按审计复现脚本将“先查后写”改为数据库唯一索引驱动的单语句原子 UPSERT 租约机，并固化 64 并发回归测试。",
          auditPass: {
            id: "audit-pay-2",
            agent: "code-reviewer",
            verdict: "passed",
            chipSummary: "独立复验通过 · 1,000 轮并发压测零双扣，公开接口契约未变",
            roundLabel: "第 2 轮独立复审 · 准予交付",
            traditionalTrap:
              "独立子 Agent 在干净上下文中重跑了刚才失败的压测脚本与 OpenAPI 响应对比，确认是真修复而非删改断言。",
            findingCode: "PAY-RACE-02 → 已根治并固化压测",
            findingLocation: "src/webhook/idempotency.ts:41-68",
            findingSummary:
              "唯一约束在单条语句内完成并发仲裁，下游报错租约到期可安全重试，/v1/webhooks 响应结构 0 破坏。",
            evidenceOutput:
              "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --rounds=1000\n[PASS] 1,000/1,000 bursts produced exact single ledger entry.\n[PASS] OpenAPI response diff: 0 breaking changes.",
            resolutionNote: "全部验收底线达成，隔离 Worktree 可直接合入主干。",
          },
          diffFile: "src/webhook/idempotency.ts",
          diffStats: "+38 -24 · 消除先查后写竞态",
          diffLines: [
            { kind: "hunk", text: "@@ -41,12 +41,18 @@ export async function claimWebhookExecution(db: Db, key: string) {" },
            { kind: "del", text: "-  const existing = await db.query.keys.findFirst({ where: eq(keys.id, key) })" },
            { kind: "del", text: "-  if (existing?.status === 'succeeded') return { replay: existing.body }" },
            { kind: "del", text: "-  await db.insert(keys).values({ id: key, status: 'processing' })" },
            { kind: "add", text: "+  const [claimed] = await db.insert(keys)" },
            { kind: "add", text: "+    .values({ id: key, status: 'processing', leaseUntil: addSec(now(), 30) })" },
            { kind: "add", text: "+    .onConflictDoUpdate({" },
            { kind: "add", text: "+      target: keys.id," },
            { kind: "add", text: "+      set: { status: 'processing', leaseUntil: addSec(now(), 30) }," },
            { kind: "add", text: "+      setWhere: sql`${keys.status} = 'failed' OR ${keys.leaseUntil} < now()`," },
            { kind: "add", text: "+    })" },
            { kind: "add", text: "+    .returning()" },
            { kind: "ctx", text: "   if (!claimed) return loadIdempotentReplay(db, key)" },
          ],
          deliverables: [
            { name: "src/webhook/idempotency.ts", meta: "原子幂等抢锁与过期租约回收实现", badge: "已复验源码" },
            { name: "tests/webhook.concurrency.test.ts", meta: "64 并发 × 1,000 轮重放回归测试", badge: "78/78 通过" },
            { name: "artifacts/openapi-compat.json", meta: "/v1/webhooks 响应结构零破坏校验证明", badge: "契约完整" },
          ],
          steerPresets: [
            {
              id: "steer-v1-sig",
              chipLabel: "+ 插话补要求：兼容旧客户端 X-Signature-V1 签名并打迁移计数",
              prompt: "补充一条：老客户端发来的 X-Signature-V1 先别直接报错，走兼容验签并记一条迁移指标。",
              toolSummary: "Edit src/webhook/signature.ts · Bash bun test (82/82 passed)",
              assistantReply:
                "已在当前工具步结束后平滑接入新要求：补齐 X-Signature-V1 验签分支与 webhook.legacy_v1_total 指标，未影响刚才完成的幂等锁。",
              recheckAgent: "code-reviewer",
              recheckChip: "追加要求复验通过 · 82/82 测试全绿（旧签名与并发套件同过）",
              recheckFindingSummary: "独立核验确认 V1 兼容分支仍强制校验 HMAC 与时间窗，未引入伪造绕过。",
              recheckEvidence: "$ bun test tests/webhook.signature-v1.test.ts\n[PASS] 4 V1 HMAC + replay-window checks green.",
            },
          ],
        },
        {
          id: "product-zero-to-one",
          categoryPill: "应用从 0 到 1",
          project: "obsidian-bastion",
          sidebarTitle: "从一份需求文档到 104 KB 可玩战术游戏",
          sidebarCatch: "Chrome 实机截图揪出 4 处交互与拆桥漏洞",
          sessionTitle: "零外部依赖构建可破坏地形塔防游戏，完成 46 项单测与真实浏览器视觉验收",
          statusBadge: "独立复验已通过 · 46/46 单测 + Chrome 逐帧走查修复",
          branch: "release/obsidian-bastion-v2",
          worktreeName: "wt-bastion-ui · 8 个模块隔离工作树合流",
          worktreeState: "104 KB 零依赖静态包构建完成 · 60fps 实测就绪",
          worktreeDetail: "index.html + main.js + styles.css · 0 控制台报错",
          modelMix: "架构/视觉验收: GPT-6.2 Sol · 并行模块开发: 内置 Advanced 专家团",
          pinnedItems: [
            "零第三方运行时依赖，纯静态打包即可 60fps 运行",
            "炸桥触发实时流场改道，且必须保护最后一条安全通路",
            "必须打开可见 Chrome 逐屏截图检查真实界面后才可封版",
          ],
          userPrompt:
            "按这份 GAME_BRIEF.md 从零做出完整可玩的《黑曜防线》：要有抛物线物理弹道、拆桥流场改道、跨峡谷电网拉线、6 张战役地图和地图编辑器，自己用真浏览器点开调顺了再交给我。",
          phase1ToolsSummary: "并行构建物理/电网/关卡引擎 · 46/46 逻辑单测通过 · 首次打包",
          phase1Tools: [
            { tool: "Edit", target: "src/sim/{ballistics,flowfield,power-grid}.ts", detail: "实现重力提前量弹道、流场寻路与多跳电容网络" },
            { tool: "Bash", target: "bun test tests/deterministic-sim.test.ts", detail: "46 passed, 1,513 assertions (0 failed)" },
          ],
          phase1Text:
            "核心战术模拟、6 大战役关卡、地图编辑器与 Web Audio 程序化音效已编译通过，46 项无头单测全绿。启动独立浏览器视觉走查。",
          auditReject: {
            id: "audit-game-1",
            agent: "qa-visual-reviewer",
            verdict: "rejected",
            chipSummary: "实机截图走查拦截 4 处瑕疵：高地射程圈遮挡电网连线 + 断桥提示闪烁",
            roundLabel: "Chrome 可见界面验收 · 打回打磨 4 项体验问题",
            traditionalTrap:
              "代码编译 0 报错、单测也全过了——普通编程 Agent 根本不看真实渲染画面，交出来的界面往往文字重叠、交互生硬，还得你手动改半天样式。",
            findingCode: "UX-CHROME-04 · 真实画面层级与反馈瑕疵",
            findingLocation: "src/render/hud-overlay.ts & src/ui/toast.ts",
            findingSummary:
              "实机游玩 22 张截图比对发现：① 选中高地炮塔时 +20% 射程预览圈盖住了金色供电中继线；② 拆桥改道提示条在小屏双语切换时换行抖动；③ 地图编辑器缺少路径堵死高亮坐标。",
            evidenceOutput:
              "$ node scripts/chrome-visual-walkthrough.mjs --screens=22\n[FINDING 1..4] Range ring alpha clash; toast reflow on EN/ZH toggle; editor blocked-tile highlight missing.\n[VERDICT] Bounce to frontend builder for visual polish.",
            resolutionNote: "已将标注截图与坐标回传前端子任务，在同一次运行内完成视觉修复与重打包。",
          },
          phase2ToolsSummary: "修复 4 项界面图层与编辑器反馈 · Chrome 二次走查全过 · 产出 104 KB 成品",
          phase2Tools: [
            { tool: "Edit", target: "src/render/hud-overlay.ts, src/editor/validator.ts", detail: "优化供电链路绘制层级、固定提示栏高度并高亮阻塞地块" },
            { tool: "Bash", target: "bun run build && node scripts/chrome-visual-walkthrough.mjs", detail: "dist bundle 104 KB · 22/22 界面截图复核通过" },
          ],
          phase2Text:
            "已修复全部 4 项视觉与交互细节并通过 Chrome 二次实机复验，最终零依赖静态包仅 104 KB，点击右侧产物即可直接试玩。",
          auditPass: {
            id: "audit-game-2",
            agent: "qa-visual-reviewer",
            verdict: "passed",
            chipSummary: "二次实机验收通过 · 22 张中英双语画面零遮挡、零控制台错误",
            roundLabel: "Chrome 视觉复验 · 准予上线",
            traditionalTrap:
              "既有 1,513 次确定性模拟断言兜底逻辑，又有真实浏览器画面复核兜底观感——不用一行手工补丁就能直接上线试玩。",
            findingCode: "4/4 VISUAL & UX FINDINGS CLOSED",
            findingLocation: "games/obsidian-bastion/ (104 KB static bundle)",
            findingSummary:
              "标题屏 60Hz 实时演算、断桥改道战斗、Phase 3 Boss 电网超载与地图编辑器 OB1 分享码导入导出全部实测顺畅。",
            evidenceOutput:
              "$ node scripts/chrome-visual-walkthrough.mjs --verify\n[PASS] 0 console/page errors across 6 campaigns + Map Editor (EN & ZH).\n[PASS] Bundle size: 104.0 KB (0 external CDN dependencies).",
            resolutionNote: "成品已就绪，访客可直接在浏览器打开在线试玩验证。",
          },
          diffFile: "src/render/hud-overlay.ts",
          diffStats: "+26 -11 · 射程预览与供电拓扑分层渲染",
          diffLines: [
            { kind: "hunk", text: "@@ -72,8 +72,11 @@ export function renderTacticalOverlay(ctx: CanvasRenderingContext2D, state: Game" },
            { kind: "del", text: "-  drawPowerRelayLinks(ctx, state.grid)" },
            { kind: "del", text: "-  if (state.selectedTower) drawOpaqueRangeDisc(ctx, state.selectedTower)" },
            { kind: "add", text: "+  if (state.selectedTower) drawDashedElevationRangeRing(ctx, state.selectedTower, { fillAlpha: 0.08 })" },
            { kind: "add", text: "+  drawPowerRelayLinks(ctx, state.grid, { highlightConnectedTo: state.selectedTower?.id })" },
            { kind: "add", text: "+  if (state.editorBlockedTile) drawBlockedRoutePulse(ctx, state.editorBlockedTile)" },
          ],
          deliverables: [
            {
              name: "在线试玩《黑曜防线：弹道堡垒》(104 KB)",
              meta: "新标签页直接打开实机畅玩 6 大战区与地图编辑器",
              badge: "立即试玩 ↗",
              href: "/games/obsidian-bastion/",
            },
            {
              name: "tests/deterministic-sim.test.ts",
              meta: "46 项确定性单测（1,513 次物理与电网断言）",
              badge: "46/46 全绿",
              href: "/zh-cn/cases/obsidian-bastion/",
            },
          ],
          steerPresets: [
            {
              id: "steer-bilingual",
              chipLabel: "+ 插话补要求：战局中途切换中英文不能重置当前波次",
              prompt: "注意一下：玩家在战斗中途点右上角切换中英文时，只能热更新界面文案，绝对不能重置当前波次和炮塔冷却。",
              toolSummary: "Edit src/i18n/live-locale.ts · Chrome 热切换验证通过",
              assistantReply:
                "已将语言状态与战斗模拟帧完全解耦，战斗中切换 EN / 中文 零帧丢失、零状态重置。",
              recheckAgent: "qa-visual-reviewer",
              recheckChip: "追加要求复验通过 · 波次进行中连切 6 次语言战局状态 100% 保持",
              recheckFindingSummary: "实机在第 6 关 Boss 战中途切换语言验证：HP、电网电容与弹道轨迹连续无跳变。",
              recheckEvidence: "$ bun test tests/locale-hot-swap.test.ts\n[PASS] Simulation tick hash identical across live locale toggles.",
            },
          ],
        },
        {
          id: "data-office-pack",
          categoryPill: "数据与 Office",
          project: "meridian-quant",
          sidebarTitle: "量化回测 + 628K 活公式 Excel + 投委会 PPTX",
          sidebarCatch: "拦截统计跨折泄漏，拒绝“编造漂亮图表”",
          sessionTitle: "14 只跨资产 ETF 实证分析，同步交付交互网页、628K 活公式 Excel 与 15 页汇报 PPTX",
          statusBadge: "独立复验已通过 · 网页、Excel 与 15 页 PPTX 数据逐位对齐",
          branch: "mission/meridian-ic-pack",
          worktreeName: "wt-quant-office · 数据团 + 审计团 + Office 团协同",
          worktreeState: "网页看板 / XLSX 公式模型 / PPTX 演示稿同源锁定",
          worktreeDetail: "7 张工作表 628,442 条公式 0 报错 · 零外部 CDN",
          modelMix: "建模/Office: GPT-6.2 Sol · 对抗风险审计: adversarial-risk-auditor",
          pinnedItems: [
            "交叉验证严禁训练集/测试集滚动窗口信息泄漏",
            "Excel 必须使用原生可重算公式，禁止粘贴死数字",
            "网页、Excel、PPTX 与备忘录每项指标必须 100% 同源对齐",
          ],
          userPrompt:
            "拉取 14 只跨资产 ETF 真实历史数据，公平对比波动率目标策略和 60/40 基准，过完独立风险审计后，给我一套能直接上投委会的交互看板、带公式 Excel 和 PPTX。",
          phase1ToolsSummary: "清洗 14-ETF 日线 · Python 20 折交叉验证初稿",
          phase1Tools: [
            { tool: "Bash", target: "python pipeline/fetch_and_align.py", detail: "对齐 2016–2026 总回报日线序列" },
            { tool: "Bash", target: "python pipeline/run_cpcv_draft.py", detail: "生成初版净值曲线、夏普与过拟合概率统计" },
          ],
          phase1Text:
            "已完成 14 只 ETF 数据建模与初版 20 折交叉验证（CPCV），在渲染 PPTX 与 Excel 前先提交独立 adversarial-risk-auditor 审查统计口径。",
          auditReject: {
            id: "audit-quant-1",
            agent: "adversarial-risk-auditor",
            verdict: "rejected",
            chipSummary: "一票否决初稿 MR-GOV-01：切分边界存在 20 日窗口重叠泄漏 + 基准漏计调仓费",
            roundLabel: "独立风险审计 · 冻结下游 PPT 渲染并退回重算",
            traditionalTrap:
              "云端通用 Agent 最爱“顺着你的心意画漂亮 PPT”——只要脚本能跑出数字就立刻排版，根本不会主动挑出自己回测里的前视泄漏和口径不公。",
            findingCode: "MR-GOV-01 · 统计边界污染与不对称成本",
            findingLocation: "pipeline/cpcv_eval.py:88-103",
            findingSummary:
              "审计发现 CPCV 训练/测试切分点未设置隔离带（Embargo），63 日动量窗口跨界共享样本；且 60/40 基准未扣除同等 5–50 bps 再平衡费用。",
            evidenceOutput:
              "$ python audit/verify_partition_isolation.py\n[FAIL] Train/test lookback overlap detected on 20d realized-vol window.\n[FAIL] Benchmark 60/40 missing matched transaction cost sweep.",
            resolutionNote: "已阻断带病数据流入汇报材料，强制上游补齐隔离带与对称成本网格重算。",
          },
          phase2ToolsSummary: "补齐 63 日隔离带重算 · 同源生成交互网页 + 628K 活公式 XLSX + 15 页 PPTX",
          phase2Tools: [
            { tool: "Edit", target: "pipeline/cpcv_eval.py (+44 -16)", detail: "严格剔除边界重叠并跑完 0/5/10/25/50 bps 双边对称成本扫描" },
            { tool: "Bash", target: "python pipeline/export_office_and_web.py", detail: "直出零依赖网页、628,442 条公式 Excel 与 15 页机构级 PPTX" },
          ],
          phase2Text:
            "重算后如实披露核心发现：策略虽显著压降危机回撤，但即便在 0 bps 零交易费下仍跑输同口径 60/40 达 5.34 个百分点——不掩盖短板，全套网页与 Office 材料已同步更新。",
          auditPass: {
            id: "audit-quant-2",
            agent: "adversarial-risk-auditor",
            verdict: "passed",
            chipSummary: "多端一致性核验通过 · 628,442 条 Excel 公式 0 报错，1,400 点逐位对齐",
            roundLabel: "独立终审 · 准予上会交付",
            traditionalTrap:
              "打开下载的 Excel 改一个参数就能联动重算，15 页 PPTX 图表与网页交互滑块背后的数字分毫不差。",
            findingCode: "MR-GOV-01 → 已修正并锁定多端同源",
            findingLocation: "Meridian-Quant-Attribution-Model.xlsx & IC-Deck.pptx",
            findingSummary:
              "分区零泄漏复核通过（PBO 15%），Excel 全部 628,442 条原生公式可动态重算，无任何硬编码死表。",
            evidenceOutput:
              "$ python audit/cross_artifact_parity.py\n[PASS] 0 partition overlap across all 20 CPCV folds.\n[PASS] 1,400/1,400 points match across HTML, 628K-formula XLSX, and 15-slide PPTX.",
            resolutionNote: "已附带 27 KB 独立审计报告封版交付，右侧可直接打开在线终端或下载 Excel 验货。",
          },
          diffFile: "pipeline/cpcv_eval.py",
          diffStats: "+44 -16 · 分区隔离与对称成本重估",
          diffLines: [
            { kind: "hunk", text: "@@ -86,9 +86,15 @@ def evaluate_cpcv_fold(prices, train_idx, test_idx, embargo_days=63):" },
            { kind: "del", text: "-    signals = compute_weights(prices)" },
            { kind: "del", text: "-    return score_fold(signals.iloc[train_idx], signals.iloc[test_idx])" },
            { kind: "add", text: "+    clean_train = purge_boundary_overlap(train_idx, test_idx, embargo_days)" },
            { kind: "add", text: "+    train_w = compute_weights(prices.iloc[clean_train])" },
            { kind: "add", text: "+    test_w = compute_isolated_oos_weights(prices, test_idx, embargo_days)" },
            { kind: "add", text: "+    matched_60_40 = reprice_benchmark_grid(prices, test_idx, bps=[0, 5, 10, 25, 50])" },
            { kind: "add", text: "+    return score_fold(train_w, test_w, benchmark=matched_60_40)" },
          ],
          deliverables: [
            {
              name: "在线打开 Meridian 投研交互终端",
              meta: "亲自拖动 0–50 bps 成本滑块与危机压力矩阵",
              badge: "在线验货 ↗",
              href: "/demos/meridian-quant/",
            },
            {
              name: "下载 Meridian-Quant-Attribution-Model.xlsx",
              meta: "7 张工作表 · 内含 628,442 条原生可重算动态公式",
              badge: "下载 XLSX ↗",
              href: "/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx",
            },
            {
              name: "下载 Meridian-Quant-IC-Deck.pptx",
              meta: "15 页投委会汇报演示文稿（诚实给出 DO NOT ALLOCATE）",
              badge: "下载 PPTX ↗",
              href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
            },
          ],
          steerPresets: [
            {
              id: "steer-2022",
              chipLabel: "+ 插话补要求：在压力测试里单独拉出 2022 股债双杀窗口",
              prompt: "在危机对比表里把 2022 年激进加息股债双杀那一段单独拆出来，同步更新到网页和 PPT 第 5 页。",
              toolSummary: "Python 重算危机矩阵 · 同步刷新网页与 PPTX 第 5 页",
              assistantReply:
                "已补充 2022 通胀熊市专项归因列，网页热力表、Excel 第 6 表与 PPTX 第 5 页已同步刷新并通过同源核对。",
              recheckAgent: "adversarial-risk-auditor",
              recheckChip: "追加要求复审通过 · 2022 窗口回撤与融资利差四端完全一致",
              recheckFindingSummary: "已核验 2022-01-03 至 2022-10-31 区间净值，三份文件小数点后两位完全对齐。",
              recheckEvidence: "$ python audit/cross_artifact_parity.py --regime=2022\n[PASS] HTML + XLSX + PPTX Slide 5 parity verified.",
            },
          ],
        },
        {
          id: "deep-research-report",
          categoryPill: "深度调研与报告",
          project: "systems-paper",
          sidebarTitle: "19 页出版级报告与 9,061 条出处核查",
          sidebarCatch: "拦截行号漂移与夸大表述，逐句绑真实出处",
          sessionTitle: "基于本地真实代码与实验数据撰写双栏 PDF + 可点击溯源的交互式技术报告",
          statusBadge: "独立复验已通过 · 9,061 条主张 100% 绑定精确坐标",
          branch: "paper/camera-ready-v2",
          worktreeName: "wt-paper-v2 · 写作组 ↔ 独立事实核查与审稿团",
          worktreeState: "TeX Live 2025 编译 0 未定义引用 · 主张账本已锁",
          worktreeDetail: "19 页双栏 PDF + 6.39 MB 零依赖交互式网页版",
          modelMix: "撰写/绘图: Research Studio · 挑刺审稿: 8 角色独立审稿团",
          pinnedItems: [
            "正文每个定量数字必须绑定精确文件行号或原始实验表",
            "独立审稿团列出的全部问题必须逐条闭环，不允许跳项",
            "网页版任意主张芯片点开即可看到核验命令与适用边界",
          ],
          userPrompt:
            "基于主仓真实代码和 28,800 组实验结果写一份完整架构论文，同时生成双栏 PDF 和能点开查每句话出处的网页版；过完独立事实核查再给我，决不允许编造半个引用或数字。",
          phase1ToolsSummary: "全仓事实盘点 · 生成初稿与 5 张矢量图 · TeX Live 初编",
          phase1Tools: [
            { tool: "Bash", target: "bun scripts/extract-repo-census.ts", detail: "扫描 11 个子包源码坐标与实验汇总表" },
            { tool: "Bash", target: "latexmk -pdf manuscript/opencorvus-paper.tex", detail: "编译初版 PDF 与初版主张账本" },
          ],
          phase1Text:
            "已完成论文初稿、5 张矢量实证图与主张索引，移交 fact-check-auditor 与 8 角色独立审稿团逐句挑刺核查。",
          auditReject: {
            id: "audit-paper-1",
            agent: "fact-check-auditor",
            verdict: "rejected",
            chipSummary: "拦截 CLM-104 等 13 项问题：3 处源码行号漂移 + 结论措辞超出样本边界",
            roundLabel: "独立事实核查 & 审稿 · 退回修订 (8 MAJOR / 5 MINOR)",
            traditionalTrap:
              "让大模型写长篇方案或报告，越往后越容易“自信满满地凑近似数字、编参考出处”。没人逐句反查原始文件，发出去被同行一问就露怯。",
            findingCode: "CLM-104 + 审稿单 13 项待修",
            findingLocation: "manuscript/sec4-compaction.tex:118",
            findingSummary:
              "核查拦截：① 3 条代码引用指向旧提交行号；② Figure 4 图注未写明 N=28,800 离线样本边界；③ 两句对比结论缺少适用前提限定。",
            evidenceOutput:
              "$ bun scripts/verify-claim-anchors.ts --strict\n[FAIL] 3 claim line-anchors drifted from pinned commit.\n[REVIEW] 8 MAJOR, 5 MINOR logged in review-register.md -> Revision required.",
            resolutionNote: "已阻断发布，生成逐条审稿清单打回写作组校准锚点并收紧表述边界。",
          },
          phase2ToolsSummary: "闭环修订 13/13 项意见 · 重绘矢量 Fig 4 · 封装 19 页 PDF 与交互网页",
          phase2Tools: [
            { tool: "Edit", target: "manuscript/*.tex, figures/fig4.svg", detail: "校准全部源码行号锚点、补齐统计边界并升级双面板矢量图" },
            { tool: "Bash", target: "bun scripts/build-camera-ready.ts --verify-all", detail: "9,061/9,061 主张核验通过 · PDF 19 页 0 引用告警" },
          ],
          phase2Text:
            "已逐条解决全部 13 项审稿与核查意见，同步产出 19 页 TeX Live 出版级双栏 PDF 与内嵌 9,061 条可检索溯源账本的独立网页。",
          auditPass: {
            id: "audit-paper-2",
            agent: "fact-check-auditor",
            verdict: "passed",
            chipSummary: "终审通过 · 13/13 意见清零，9,061 条主张出处锚点 100% 可达",
            roundLabel: "Camera-Ready 独立终审 · 封版交付",
            traditionalTrap:
              "任何人打开网页版点击正文里的 C01..CN 标记，都能直接看到原始文件路径、精确行号与诚实局限说明。",
            findingCode: "9,061 / 9,061 CLAIMS VERIFIED",
            findingLocation: "opencorvus-systems-paper.pdf & interactive reader",
            findingSummary: "自动化锚点脚本与审稿主席复核确认：零悬空引用、零越界断言，网页与 PDF 图表同源。",
            evidenceOutput:
              "$ bun scripts/verify-claim-anchors.ts --strict\n[PASS] 9,061 / 9,061 claims bound to verified primary coordinates.\n[PASS] 13 / 13 review findings verified RESOLVED.",
            resolutionNote: "双格式定稿完成，右侧可直接打开在线交互式论文或 19 页 PDF 亲自抽查。",
          },
          diffFile: "manuscript/sec4-compaction.tex",
          diffStats: "+52 -29 · 校准源码坐标并收紧实证结论边界",
          diffLines: [
            { kind: "hunk", text: "@@ -115,7 +115,10 @@ \\subsection{Retention Fidelity Under Budget Pressure}" },
            { kind: "del", text: "-Single-step compaction eliminates context loss in all long sessions (\\claim{C104})." },
            { kind: "add", text: "+Across the $N=28{,}800$ offline budget-pressure trials pinned to \\texttt{ae772b1d}," },
            { kind: "add", text: "+deterministic tail preservation with single-step streaming summary recorded zero" },
            { kind: "add", text: "+schema/control-state failures within the tested 150-turn horizon (\\claim{C104})." },
          ],
          deliverables: [
            {
              name: "在线阅读交互式论文（点开任意芯片查出处）",
              meta: "6.39 MB 零依赖网页 · 内置 9,061 条主张实时检索",
              badge: "在线阅读 ↗",
              href: "/papers/self-authored-paper/",
            },
            {
              name: "打开 19 页 TeX Live 双栏出版级 PDF",
              meta: "Libertinus 排版 + 5 张高清矢量实证图",
              badge: "打开 PDF ↗",
              href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
            },
          ],
          steerPresets: [
            {
              id: "steer-limits",
              chipLabel: "+ 插话补要求：在开篇醒目列出实验局限与适用边界",
              prompt: "别写得像报喜不报忧的公关稿——在首屏摘要下面直接加一块‘诚实局限与适用边界’。",
              toolSummary: "Edit reader/masthead.ts · 重编网页并通过事实一致性核查",
              assistantReply: "已在网页版首屏与第 7 节同步加入显式局限披露框，客观说明离线测试与生产环境的边界。",
              recheckAgent: "fact-check-auditor",
              recheckChip: "追加要求复验通过 · 首屏局限说明与正文第 7 节完全一致",
              recheckFindingSummary: "核验确认新增局限框未引入任何未经证实的推论，全部引用锚点保持有效。",
              recheckEvidence: "$ bun scripts/verify-claim-anchors.ts --section=masthead\n[PASS] Scope & limitations disclosure verified.",
            },
          ],
        },
      ],
    }
  }

  return {
    eyebrow: "Embedded Real v0.2 Workbench · Zero Install, Click Around Live",
    title: "Click through it yourself: watch an independent verifier stop half-baked output before it ships",
    lead:
      "Below is the actual OpenCorvus v0.2 local workbench embedded right in the browser. Switch across 4 everyday & high-stakes jobs on the left, click any inline verifier subagent chip in the conversation to inspect the defect it caught and the auto-repair diff, or inject a mid-run constraint at the bottom.",
    guidePills: [
      "1. Switch across Backend Code, Full App, Data + Live Excel, and Deep Report on the left",
      "2. Click any inline subagent chip in the stream to inspect its catch & repair diff on the right",
      "3. Open the top-right Workspace Popover or steer mid-run in the composer below",
    ],
    chrome: {
      workbenchName: "OpenCorvus · v0.2",
      scenariosHeading: "Real Delivery Jobs",
      contractHeading: "Pinned Acceptance Rules",
      envButtonLabel: "Inspect workspace & isolated Git worktree",
      dockButtonLabel: "Toggle right verification dock",
      envWorkspaceHeading: "WORKSPACE",
      envWorktreeLabel: "Isolated Git Worktree",
      envModelsHeading: "MODEL MIX & SANDBOX",
      envSandboxLabel: "OS workspace-write sandbox active",
      tabAudit: "Audit Catch",
      tabDiff: "Repair Diff",
      tabDeliverables: "Outputs",
      auditTrapHeading: "Why a typical single-loop AI fails here",
      auditVerdictHeading: "Independent Verifier Verdict",
      auditLogHeading: "Executed Repro & Check Output",
      auditStatusHeading: "Loop Disposition",
      verdictRejected: "Intercepted · Bounced for Repair",
      verdictPassed: "Independently Re-Verified",
      steerBarLabel: "Try steering mid-run without restarting the job:",
      steerResetLabel: "Clear steered turn",
      steerInjectedBadge: "Steered cleanly at step boundary",
      composerPlaceholder: "Type an extra mid-run constraint and press Enter or Send…",
      composerSendLabel: "Send mid-run steer",
      modePill: "Code · Mission",
      sandboxPill: "Local OS sandbox",
      contractPill: "Contract pinned",
    },
    scenarios: [
      {
        id: "backend-refactor",
        categoryPill: "Everyday Backend Dev",
        project: "billing-api",
        sidebarTitle: "Webhook Idempotency & Burst Audit",
        sidebarCatch: "Caught double-charge race after unit tests passed",
        sessionTitle: "Refactor Stripe / Adyen webhook idempotency and verify under concurrent retry bursts",
        statusBadge: "Independently verified · 1 concurrency race caught & auto-repaired",
        branch: "feat/webhook-idempotency",
        worktreeName: "wt-billing-02 · Scoped to src/webhook/**",
        worktreeState: "Clean isolated worktree · 4 verified files ready to merge",
        worktreeDetail: "Zero untracked clutter in your main working tree",
        modelMix: "Builder: DeepSeek V3.2 · Independent Auditor: Claude Opus 4.6",
        pinnedItems: [
          "0 duplicate ledger postings under 64-worker concurrent replay",
          "Zero breaking changes to public /v1/webhooks response schema",
          "Independent code-reviewer stress sign-off required to finish",
        ],
        userPrompt:
          "Refactor our Stripe and Adyen payment webhooks for strict idempotency, handle concurrent retry bursts safely, and don't hand it back until real concurrency tests—not just happy-path unit tests—pass.",
        phase1ToolsSummary: "Read 6 files · Edit 3 files · Bash bun test (14/14 unit tests green)",
        phase1Tools: [
          { tool: "Read", target: "src/webhook/handler.ts, src/db/schema.ts", detail: "Traced ledger writes and idempotency key lookup" },
          { tool: "Edit", target: "src/webhook/idempotency.ts (+62 -19)", detail: "Added database idempotency check and transaction wrapper" },
          { tool: "Bash", target: "bun test tests/webhook.unit.test.ts", detail: "14 passed, 0 failed (182ms)" },
        ],
        phase1Text:
          "Wrapped Stripe and Adyen webhook handlers with database idempotency checks. All 14 unit tests pass. Handing off to independent code-reviewer for concurrency and contract verification.",
        auditReject: {
          id: "audit-pay-1",
          agent: "code-reviewer",
          verdict: "rejected",
          chipSummary: "Intercepted PAY-RACE-02: read-then-write race caused 4 duplicate postings under 64-worker burst",
          roundLabel: "Independent Review #1 · Rejected",
          traditionalTrap:
            "14/14 unit tests are already green! A self-grading single-agent CLI stops right here, declares 'All done!', and ships a double-charge race bug to production.",
          findingCode: "PAY-RACE-02 · Non-Atomic Read-Then-Write",
          findingLocation: "src/webhook/idempotency.ts:44-59",
          findingSummary:
            "Code runs SELECT before INSERT. Simultaneous retries under READ COMMITTED both read empty and double-post to the ledger; downstream timeouts also strand keys in 'processing' forever.",
          evidenceOutput:
            "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --key=evt_991\n[FAIL] Expected 1 ledger row for evt_991, got 4 duplicate postings!\n[ACTION] Bounce back to builder with repro script.",
          resolutionNote: "Blocked completion and routed repro harness back to builder for automatic atomic rewrite.",
        },
        phase2ToolsSummary: "Edit idempotency.ts · Bash 64-worker × 1,000-burst suite (78/78 green)",
        phase2Tools: [
          {
            tool: "Edit",
            target: "src/webhook/idempotency.ts (+38 -24)",
            detail: "Switched to single-statement INSERT ... ON CONFLICT DO UPDATE with 30s expiring fault lease",
          },
          {
            tool: "Bash",
            target: "bun test tests/webhook.unit.test.ts tests/webhook.concurrency.test.ts",
            detail: "78 passed (1,000 rounds × 64 concurrent workers, 0 duplicate charges)",
          },
        ],
        phase2Text:
          "Replaced the read-then-write check with an atomic unique-constraint UPSERT lease state machine and added a permanent 64-worker burst regression test.",
        auditPass: {
          id: "audit-pay-2",
          agent: "code-reviewer",
          verdict: "passed",
          chipSummary: "Re-verification passed · 1,000 burst rounds clean, public API contract unchanged",
          roundLabel: "Independent Re-Review #2 · Approved",
          traditionalTrap:
            "Running in a separate context, the verifier re-executed its own repro script and OpenAPI schema diff—confirming a real fix rather than weakened test assertions.",
          findingCode: "PAY-RACE-02 → FIXED & REGRESSION-LOCKED",
          findingLocation: "src/webhook/idempotency.ts:41-68",
          findingSummary:
            "Unique-index conflict is arbitrated atomically in one SQL statement, failed leases expire cleanly, and /v1/webhooks payloads show 0 breaking changes.",
          evidenceOutput:
            "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --rounds=1000\n[PASS] 1,000/1,000 bursts produced exact single ledger entry.\n[PASS] OpenAPI response diff: 0 breaking changes.",
          resolutionNote: "All pinned rules satisfied. Isolated worktree ready for one-click merge.",
        },
        diffFile: "src/webhook/idempotency.ts",
        diffStats: "+38 -24 · Atomic idempotency lease fix",
        diffLines: [
          { kind: "hunk", text: "@@ -41,12 +41,18 @@ export async function claimWebhookExecution(db: Db, key: string) {" },
          { kind: "del", text: "-  const existing = await db.query.keys.findFirst({ where: eq(keys.id, key) })" },
          { kind: "del", text: "-  if (existing?.status === 'succeeded') return { replay: existing.body }" },
          { kind: "del", text: "-  await db.insert(keys).values({ id: key, status: 'processing' })" },
          { kind: "add", text: "+  const [claimed] = await db.insert(keys)" },
          { kind: "add", text: "+    .values({ id: key, status: 'processing', leaseUntil: addSec(now(), 30) })" },
          { kind: "add", text: "+    .onConflictDoUpdate({" },
          { kind: "add", text: "+      target: keys.id," },
          { kind: "add", text: "+      set: { status: 'processing', leaseUntil: addSec(now(), 30) }," },
          { kind: "add", text: "+      setWhere: sql`${keys.status} = 'failed' OR ${keys.leaseUntil} < now()`," },
          { kind: "add", text: "+    })" },
          { kind: "add", text: "+    .returning()" },
          { kind: "ctx", text: "   if (!claimed) return loadIdempotentReplay(db, key)" },
        ],
        deliverables: [
          { name: "src/webhook/idempotency.ts", meta: "Atomic UPSERT claim + expiring fault lease", badge: "Verified code" },
          { name: "tests/webhook.concurrency.test.ts", meta: "64-worker × 1,000-burst replay suite", badge: "78/78 green" },
          { name: "artifacts/openapi-compat.json", meta: "/v1/webhooks response contract parity proof", badge: "Schema intact" },
        ],
        steerPresets: [
          {
            id: "steer-v1-sig",
            chipLabel: "+ Steer mid-run: keep legacy X-Signature-V1 working with deprecation metric",
            prompt: "Add one constraint: don't reject legacy X-Signature-V1 callers yet—verify them and emit a deprecation counter.",
            toolSummary: "Edit src/webhook/signature.ts · Bash bun test (82/82 passed)",
            assistantReply:
              "Applied cleanly at the next step boundary: added X-Signature-V1 HMAC verification plus webhook.legacy_v1_total counter without disturbing the atomic lease.",
            recheckAgent: "code-reviewer",
            recheckChip: "Steered change verified · 82/82 tests green (legacy HMAC + burst suite)",
            recheckFindingSummary: "Verified V1 path enforces strict HMAC + replay window with zero bypass risk.",
            recheckEvidence: "$ bun test tests/webhook.signature-v1.test.ts\n[PASS] 4 V1 HMAC + replay-window checks green.",
          },
        ],
      },
      {
        id: "product-zero-to-one",
        categoryPill: "Full App From Zero",
        project: "obsidian-bastion",
        sidebarTitle: "Spec Doc → 104 KB Playable Tactical Game",
        sidebarCatch: "Visible-Chrome review caught 4 UI & route flaws",
        sessionTitle: "Build a zero-dependency destructible-terrain tactical game with 46 tests & live Chrome inspection",
        statusBadge: "Independently verified · 46/46 tests + 22 Chrome screenshots reviewed",
        branch: "release/obsidian-bastion-v2",
        worktreeName: "wt-bastion-ui · 8 isolated module worktrees merged",
        worktreeState: "104 KB zero-dependency static bundle ready · 60fps verified",
        worktreeDetail: "index.html + main.js + styles.css · 0 console errors",
        modelMix: "Lead & Visual QA: GPT-6.2 Sol · Parallel Builders: Built-in Advanced Squad",
        pinnedItems: [
          "Zero external runtime dependencies; playable at 60fps from static files",
          "Bridge demolition reroutes ground flow fields while guarding last safe span",
          "Visible Chrome screenshot walkthrough required before sealing release",
        ],
        userPrompt:
          "Build OBSIDIAN BASTION end-to-end from GAME_BRIEF.md—gravity-arc ballistics, bridge demolition rerouting, cross-chasm power relays, 6 campaigns, and a live Map Editor. Actually play-test the real UI in Chrome before handing it over.",
        phase1ToolsSummary: "Build physics/grid/campaign engine · 46/46 headless tests pass · Initial bundle",
        phase1Tools: [
          { tool: "Edit", target: "src/sim/{ballistics,flowfield,power-grid}.ts", detail: "Implemented lead-target mortars, flow fields, and multi-hop power grid" },
          { tool: "Bash", target: "bun test tests/deterministic-sim.test.ts", detail: "46 passed, 1,513 assertions (0 failed)" },
        ],
        phase1Text:
          "Simulation engine, 6 authored campaigns, Map Editor, and procedural Web Audio compiled cleanly with 46/46 headless tests passing. Launching independent Chrome visual walkthrough.",
        auditReject: {
          id: "audit-game-1",
          agent: "qa-visual-reviewer",
          verdict: "rejected",
          chipSummary: "Chrome visual walkthrough caught 4 UX issues: range disc obscuring power links + toast jitter",
          roundLabel: "Visible-Chrome QA · Bounced 4 Visual/UX Defects",
          traditionalTrap:
            "TypeScript compiled and unit tests passed—so typical coding agents stop there, leaving you with overlapping HUD layers and clunky UI states you have to debug manually.",
          findingCode: "UX-CHROME-04 · Live Rendering & Feedback Polish",
          findingLocation: "src/render/hud-overlay.ts & src/ui/toast.ts",
          findingSummary:
            "22-screenshot Chrome inspection flagged: (1) high-ground +20% range fill obscured golden power-relay lines; (2) bridge-collapse notice reflowed on EN/ZH toggle; (3) Map Editor lacked blocked-chokepoint tile pulse.",
          evidenceOutput:
            "$ node scripts/chrome-visual-walkthrough.mjs --screens=22\n[FINDING 1..4] Range ring alpha clash; toast reflow on EN/ZH toggle; editor blocked-tile highlight missing.\n[VERDICT] Bounce to frontend builder for visual polish.",
          resolutionNote: "Returned annotated screenshots to frontend builder for in-run polish and rebuild.",
        },
        phase2ToolsSummary: "Fix 4 overlay & editor UX issues · Re-verify 22 Chrome screens · Pack 104 KB release",
        phase2Tools: [
          { tool: "Edit", target: "src/render/hud-overlay.ts, src/editor/validator.ts", detail: "Layered dashed range ring beneath active power links and added chokepoint pulse" },
          { tool: "Bash", target: "bun run build && node scripts/chrome-visual-walkthrough.mjs", detail: "104.0 KB bundle · 22/22 screenshots verified clean" },
        ],
        phase2Text:
          "Fixed all 4 visual and editor feedback issues and passed the second visible-Chrome walkthrough. Click the deliverable on the right to play the 104 KB release live right now.",
        auditPass: {
          id: "audit-game-2",
          agent: "qa-visual-reviewer",
          verdict: "passed",
          chipSummary: "Second Chrome walkthrough passed · 22 bilingual screens crisp, 0 console errors",
          roundLabel: "Visible-Chrome Re-Check · Shipped",
          traditionalTrap:
            "1,513 deterministic assertions verify the simulation math while real Chrome screenshot review verifies what players actually see—zero manual patching required.",
          findingCode: "4/4 VISUAL & UX FINDINGS CLOSED",
          findingLocation: "games/obsidian-bastion/ (104 KB static bundle)",
          findingSummary:
            "60Hz live-battle title screen, bridge-collapse rerouting, Phase 3 boss grid overdrive, and OB1 Map Editor share codes all verified live.",
          evidenceOutput:
            "$ node scripts/chrome-visual-walkthrough.mjs --verify\n[PASS] 0 console/page errors across 6 campaigns + Map Editor (EN & ZH).\n[PASS] Bundle size: 104.0 KB (0 external CDN dependencies).",
          resolutionNote: "Playable right in your browser—open it from the Verified Outputs tab.",
        },
        diffFile: "src/render/hud-overlay.ts",
        diffStats: "+26 -11 · Layered range ring & power topology clarity",
        diffLines: [
          { kind: "hunk", text: "@@ -72,8 +72,11 @@ export function renderTacticalOverlay(ctx: CanvasRenderingContext2D, state: Game" },
          { kind: "del", text: "-  drawPowerRelayLinks(ctx, state.grid)" },
          { kind: "del", text: "-  if (state.selectedTower) drawOpaqueRangeDisc(ctx, state.selectedTower)" },
          { kind: "add", text: "+  if (state.selectedTower) drawDashedElevationRangeRing(ctx, state.selectedTower, { fillAlpha: 0.08 })" },
          { kind: "add", text: "+  drawPowerRelayLinks(ctx, state.grid, { highlightConnectedTo: state.selectedTower?.id })" },
          { kind: "add", text: "+  if (state.editorBlockedTile) drawBlockedRoutePulse(ctx, state.editorBlockedTile)" },
        ],
        deliverables: [
          {
            name: "Play Obsidian Bastion Live (104 KB)",
            meta: "Open in a new tab—play 6 campaigns & live Map Editor immediately",
            badge: "Play live ↗",
            href: "/games/obsidian-bastion/",
          },
          {
            name: "tests/deterministic-sim.test.ts",
            meta: "46 deterministic tests (1,513 ballistics & power-grid assertions)",
            badge: "46/46 green",
            href: "/cases/obsidian-bastion/",
          },
        ],
        steerPresets: [
          {
            id: "steer-bilingual",
            chipLabel: "+ Steer mid-run: hot-swap EN/ZH mid-battle without resetting wave",
            prompt: "Make sure toggling EN/ZH during combat hot-swaps HUD labels in place without resetting the active wave or turret cooldowns.",
            toolSummary: "Edit src/i18n/live-locale.ts · Verified mid-combat hot swap",
            assistantReply:
              "Decoupled UI locale reactivity from simulation state—toggling EN / 中文 mid-wave preserves tick continuity with zero frame drop.",
            recheckAgent: "qa-visual-reviewer",
            recheckChip: "Steered change verified · 6 mid-boss locale toggles with 0 state reset",
            recheckFindingSummary: "Verified during Level 6 Boss Phase 3: HP, grid capacitor, and shell trajectories stay bit-identical.",
            recheckEvidence: "$ bun test tests/locale-hot-swap.test.ts\n[PASS] Simulation tick hash identical across live locale toggles.",
          },
        ],
      },
      {
        id: "data-office-pack",
        categoryPill: "Data & Live Office",
        project: "meridian-quant",
        sidebarTitle: "Quant Backtest + 628K-Formula Excel + PPTX",
        sidebarCatch: "Blocked leaked backtest before slides were rendered",
        sessionTitle: "14-ETF empirical study delivering synchronized web terminal, 628K-formula XLSX, and 15-slide IC PPTX",
        statusBadge: "Independently verified · Web, 628K-formula Excel & PPTX reconciled",
        branch: "mission/meridian-ic-pack",
        worktreeName: "wt-quant-office · Data + Audit + Office squads",
        worktreeState: "Web dashboard, 7-sheet XLSX, and 15-slide PPTX locked to one source",
        worktreeDetail: "628,442 live recalculating Excel formulas · 0 formula errors",
        modelMix: "Modeling & Office: GPT-6.2 Sol · Adversarial Audit: adversarial-risk-auditor",
        pinnedItems: [
          "Zero lookback window leakage across CPCV train/test splits",
          "Excel workbook must use live native formulas—never pasted dead numbers",
          "Bit-exact metric parity across web terminal, XLSX, PPTX, and memo",
        ],
        userPrompt:
          "Pull real daily history for 14 cross-asset ETFs, benchmark a vol-targeted strategy fairly against 60/40, run it past an adversarial risk auditor, and ship an IC-ready interactive dashboard, formula Excel model, and PPTX deck.",
        phase1ToolsSummary: "Ingest 14-ETF series · Python 20-split CPCV draft",
        phase1Tools: [
          { tool: "Bash", target: "python pipeline/fetch_and_align.py", detail: "Aligned 2016–2026 total-return daily series" },
          { tool: "Bash", target: "python pipeline/run_cpcv_draft.py", detail: "Computed initial equity curves, Sharpe, and PBO draft" },
        ],
        phase1Text:
          "Completed 14-ETF modeling and initial 20-split CPCV evaluation. Submitting pipeline to adversarial-risk-auditor before generating executive Excel/PPTX deliverables.",
        auditReject: {
          id: "audit-quant-1",
          agent: "adversarial-risk-auditor",
          verdict: "rejected",
          chipSummary: "Vetoed draft MR-GOV-01: 20-day vol window leaked across CPCV split + missing 60/40 fee drag",
          roundLabel: "Adversarial Risk Audit · Blocked Slide Generation",
          traditionalTrap:
            "Cloud 'one-prompt slide' agents optimize for flattering charts—once a script outputs numbers, they render glossy decks without checking for lookahead leakage or hardcoded spreadsheet cells.",
          findingCode: "MR-GOV-01 · Partition Leakage & Unmatched Cost Grid",
          findingLocation: "pipeline/cpcv_eval.py:88-103",
          findingSummary:
            "Audit caught missing embargo purging across 63d momentum / 20d vol warmup rows at train/test boundaries, plus 60/40 lacked matched 5–50 bps rebalance drag.",
          evidenceOutput:
            "$ python audit/verify_partition_isolation.py\n[FAIL] Train/test lookback overlap detected on 20d realized-vol window.\n[FAIL] Benchmark 60/40 missing matched transaction cost sweep.",
          resolutionNote: "Halted Office export and bounced pipeline back for 63-day embargo isolation and matched cost sweep.",
        },
        phase2ToolsSummary: "Enforce 63d embargo · Rerun 0–50 bps grid · Export Web + 628K-formula XLSX + 15-slide PPTX",
        phase2Tools: [
          { tool: "Edit", target: "pipeline/cpcv_eval.py (+44 -16)", detail: "Purged boundary overlap and ran matched 0/5/10/25/50 bps sweep" },
          { tool: "Bash", target: "python pipeline/export_office_and_web.py", detail: "Generated zero-CDN web app, 7-sheet 628K-formula XLSX, and 15-slide PPTX" },
        ],
        phase2Text:
          "Clean rerun reports the honest truth: while the strategy cuts max drawdown, it still trails equally repriced 60/40 by 5.34 pp even at 0 bps—reported transparently across the web terminal, Excel model, and Slide 6.",
        auditPass: {
          id: "audit-quant-2",
          agent: "adversarial-risk-auditor",
          verdict: "passed",
          chipSummary: "Cross-artifact parity passed · 628,442 live Excel formulas 0 errors, 1,400 points reconciled",
          roundLabel: "Independent Final Audit · IC Pack Cleared",
          traditionalTrap:
            "Download the XLSX and edit an input—628,442 real Excel formulas recalculate cleanly, matching the live web cost slider and 15-slide PPTX charts.",
          findingCode: "MR-GOV-01 → RESOLVED & PARITY-LOCKED",
          findingLocation: "Meridian-Quant-Attribution-Model.xlsx & IC-Deck.pptx",
          findingSummary:
            "Zero partition overlap confirmed (PBO 15%), 628,442 native Excel formulas verified error-free, and 1,400 data points reconciled across Web, XLSX, and PPTX.",
          evidenceOutput:
            "$ python audit/cross_artifact_parity.py\n[PASS] 0 partition overlap across all 20 CPCV folds.\n[PASS] 1,400/1,400 data points match across HTML, 628K-formula XLSX, and 15-slide PPTX.",
          resolutionNote: "27 KB audit report signed. Open the live terminal or download the Excel/PPTX files on the right.",
        },
        diffFile: "pipeline/cpcv_eval.py",
        diffStats: "+44 -16 · Embargo purging & matched cost sweep",
        diffLines: [
          { kind: "hunk", text: "@@ -86,9 +86,15 @@ def evaluate_cpcv_fold(prices, train_idx, test_idx, embargo_days=63):" },
          { kind: "del", text: "-    signals = compute_weights(prices)" },
          { kind: "del", text: "-    return score_fold(signals.iloc[train_idx], signals.iloc[test_idx])" },
          { kind: "add", text: "+    clean_train = purge_boundary_overlap(train_idx, test_idx, embargo_days)" },
          { kind: "add", text: "+    train_w = compute_weights(prices.iloc[clean_train])" },
          { kind: "add", text: "+    test_w = compute_isolated_oos_weights(prices, test_idx, embargo_days)" },
          { kind: "add", text: "+    matched_60_40 = reprice_benchmark_grid(prices, test_idx, bps=[0, 5, 10, 25, 50])" },
          { kind: "add", text: "+    return score_fold(train_w, test_w, benchmark=matched_60_40)" },
        ],
        deliverables: [
          {
            name: "Open Meridian Interactive Terminal",
            meta: "Drag the 0–50 bps cost slider & inspect crisis matrices live",
            badge: "Open live ↗",
            href: "/demos/meridian-quant/",
          },
          {
            name: "Download Meridian-Quant-Attribution-Model.xlsx",
            meta: "7 institutional tabs · 628,442 live native Excel formulas",
            badge: "Get XLSX ↗",
            href: "/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx",
          },
          {
            name: "Download Meridian-Quant-IC-Deck.pptx",
            meta: "15-slide Investment Committee deck ('DO NOT ALLOCATE' verdict)",
            badge: "Get PPTX ↗",
            href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          },
        ],
        steerPresets: [
          {
            id: "steer-2022",
            chipLabel: "+ Steer mid-run: break out 2022 stock-bond selloff regime separately",
            prompt: "Add a dedicated column for the 2022 inflation rate-shock selloff across the web stress table and PPTX Slide 5.",
            toolSummary: "Python stress matrix update · Synced Web, XLSX & PPTX Slide 5",
            assistantReply:
              "Added the 2022 Inflation Bear regime column and regenerated the web heatmap, Excel Sheet 6, and PPTX Slide 5 from the same source table.",
            recheckAgent: "adversarial-risk-auditor",
            recheckChip: "Steered change verified · 2022 drawdown & carry match across all 3 files",
            recheckFindingSummary: "Reconciled 2022-01-03..2022-10-31 slice across HTML, XLSX Sheet 6, and Slide 5.",
            recheckEvidence: "$ python audit/cross_artifact_parity.py --regime=2022\n[PASS] HTML + XLSX + PPTX Slide 5 parity verified.",
          },
        ],
      },
      {
        id: "deep-research-report",
        categoryPill: "Deep Report & PDF",
        project: "systems-paper",
        sidebarTitle: "19-Page PDF & 9,061 Source-Pinned Claims",
        sidebarCatch: "Caught drifted line anchors & over-broad claims",
        sessionTitle: "Author, fact-check, and compile a 19-page LaTeX PDF + clickable-claim web paper from repo facts",
        statusBadge: "Independently verified · 9,061 claims pinned to primary coordinates",
        branch: "paper/camera-ready-v2",
        worktreeName: "wt-paper-v2 · Research Studio ↔ 8-Role Review Squad",
        worktreeState: "TeX Live 2025 0 undefined citations · Claim ledger sealed",
        worktreeDetail: "19p two-column PDF + 6.39 MB standalone web reader",
        modelMix: "Authoring: Research Studio · Adversarial Audit: 8-Role Review Squad",
        pinnedItems: [
          "Every quantitative figure must bind to exact file:line or frozen dataset",
          "100% of independent peer-review findings must resolve before release",
          "Clicking any claim chip in the web edition reveals its verification command",
        ],
        userPrompt:
          "Write a complete technical paper from our repository and 28,800-trial study, compile both a two-column PDF and an interactive web edition where every claim is traceable, and block publication if a single unverified number slips in.",
        phase1ToolsSummary: "Scan 11 repo packages · Build manuscript v1 & 5 vector figures",
        phase1Tools: [
          { tool: "Bash", target: "bun scripts/extract-repo-census.ts", detail: "Indexed package LOC, specs, and 28,800 trial outcomes" },
          { tool: "Bash", target: "latexmk -pdf manuscript/opencorvus-paper.tex", detail: "Compiled initial PDF and draft claim ledger" },
        ],
        phase1Text:
          "Generated manuscript v1, five vector figures, and the claim index. Handing off to fact-check-auditor and the 8-role independent peer-review squad.",
        auditReject: {
          id: "audit-paper-1",
          agent: "fact-check-auditor",
          verdict: "rejected",
          chipSummary: "Intercepted CLM-104 + 12 review items: 3 drifted file:line anchors & missing sample bound",
          roundLabel: "Fact-Check & Peer Review · Revise (8 MAJOR / 5 MINOR)",
          traditionalTrap:
            "Long-form AI writing routinely drifts into rounded numbers and plausible-sounding references. Without an adversarial checker verifying every file:line anchor, trust evaporates on first reading.",
          findingCode: "CLM-104 + 13 Review Register Items",
          findingLocation: "manuscript/sec4-compaction.tex:118",
          findingSummary:
            "Audit caught: (1) 3 source anchors pointing to pre-refactor line numbers; (2) Figure 4 caption omitting the N=28,800 offline trial bound; (3) 2 claims phrased beyond measured scope.",
          evidenceOutput:
            "$ bun scripts/verify-claim-anchors.ts --strict\n[FAIL] 3 claim line-anchors drifted from pinned commit.\n[REVIEW] 8 MAJOR, 5 MINOR logged in review-register.md -> Revision required.",
          resolutionNote: "Blocked publication and returned structured review register for point-by-point revision.",
        },
        phase2ToolsSummary: "Resolve 13/13 findings · Rebuild vector Fig 4 · Seal 19p PDF & web edition",
        phase2Tools: [
          { tool: "Edit", target: "manuscript/*.tex, figures/fig4.svg", detail: "Re-pinned line anchors, bounded scope claims, rebuilt vector Figure 4" },
          { tool: "Bash", target: "bun scripts/build-camera-ready.ts --verify-all", detail: "9,061/9,061 claims verified · 19p PDF 0 citation warnings" },
        ],
        phase2Text:
          "Closed all 13/13 audit and peer-review findings, compiling the synchronized 19-page TeX Live PDF and 6.39 MB interactive web paper with 9,061 searchable source-pinned claims.",
        auditPass: {
          id: "audit-paper-2",
          agent: "fact-check-auditor",
          verdict: "passed",
          chipSummary: "Final audit passed · 13/13 findings closed, 9,061 claims 100% coordinate-verified",
          roundLabel: "Camera-Ready Final Audit · Sealed",
          traditionalTrap:
            "Open the web edition and click any C01..CN chip in the prose to inspect the exact file path, line numbers, check command, and scope limit.",
          findingCode: "9,061 / 9,061 CLAIMS VERIFIED",
          findingLocation: "opencorvus-systems-paper.pdf & interactive reader",
          findingSummary: "Automated anchor verifier and review chair confirmed zero dangling references and identical vector figures across HTML and PDF.",
          evidenceOutput:
            "$ bun scripts/verify-claim-anchors.ts --strict\n[PASS] 9,061 / 9,061 claims bound to verified primary coordinates.\n[PASS] 13 / 13 review findings verified RESOLVED.",
          resolutionNote: "Both editions sealed—open the live web paper or 19-page PDF on the right to spot-check any claim.",
        },
        diffFile: "manuscript/sec4-compaction.tex",
        diffStats: "+52 -29 · Anchor calibration & explicit scope bounds",
        diffLines: [
          { kind: "hunk", text: "@@ -115,7 +115,10 @@ \\subsection{Retention Fidelity Under Budget Pressure}" },
          { kind: "del", text: "-Single-step compaction eliminates context loss in all long sessions (\\claim{C104})." },
          { kind: "add", text: "+Across the $N=28{,}800$ offline budget-pressure trials pinned to \\texttt{ae772b1d}," },
          { kind: "add", text: "+deterministic tail preservation with single-step streaming summary recorded zero" },
          { kind: "add", text: "+schema/control-state failures within the tested 150-turn horizon (\\claim{C104})." },
        ],
        deliverables: [
          {
            name: "Read Interactive Paper Live (Click Any Claim)",
            meta: "6.39 MB standalone web reader · Instant search across 9,061 claims",
            badge: "Read live ↗",
            href: "/papers/self-authored-paper/",
          },
          {
            name: "Open 19-Page TeX Live Two-Column PDF",
            meta: "Libertinus typography + 5 bespoke vector figures",
            badge: "Open PDF ↗",
            href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          },
        ],
        steerPresets: [
          {
            id: "steer-limits",
            chipLabel: "+ Steer mid-run: surface honest limitations callout in masthead",
            prompt: "Don't let it read like promotional fluff—place an explicit 'Honest Limitations & Scope' box right under the abstract.",
            toolSummary: "Edit reader/masthead.ts · Rebuild HTML & verify claim parity",
            assistantReply: "Added an explicit limitations callout to the masthead synchronized with Section 7.",
            recheckAgent: "fact-check-auditor",
            recheckChip: "Steered change verified · Masthead scope disclosure matches Section 7",
            recheckFindingSummary: "Confirmed limitations box states offline simulation boundaries without adding unverified claims.",
            recheckEvidence: "$ bun scripts/verify-claim-anchors.ts --section=masthead\n[PASS] Scope & limitations disclosure verified.",
          },
        ],
      },
    ],
  }
}

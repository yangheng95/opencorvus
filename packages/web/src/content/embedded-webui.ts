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
      eyebrow: "网页内嵌真实 v0.2 工作台 · 零安装直接体验",
      title: "亲手试一下：从 35 秒本地日常快活，到数小时复杂闭环交付",
      lead:
        "下方就是 OpenCorvus v0.2 本地工作台的真实界面。在左侧自由切换「短程编码 / 短程敏感表格办公 / 长程研发攻坚 / 长程跨界交付」，点开右上角查看本地沙箱与离线模型状态，或在底部随时追问与补充要求。",
      guidePills: [
        "1. 左侧切换「⚡ 短程日常即办」与「🏁 长程闭环项目」",
        "2. 点击对话中的子 Agent 芯片，在右侧查看安全审计、变更 Diff 与产出文件",
        "3. 点右上角环境按钮看本地沙箱与离线模型，或在底部输入补充指令",
      ],
      chrome: {
        workbenchName: "OpenCorvus · v0.2",
        scenariosHeading: "长短程工作与编码场景",
        contractHeading: "本地安全与验收边界",
        envButtonLabel: "查看本地沙箱、离线模型与 Worktree",
        dockButtonLabel: "展开或收起右侧检视面板",
        envWorkspaceHeading: "LOCAL WORKSPACE",
        envWorktreeLabel: "目录与工作树边界",
        envModelsHeading: "LOCAL PRIVACY & MODEL",
        envSandboxLabel: "OS 级写沙箱已锁定 · 敏感文件零第三方云上传",
        tabAudit: "安全与核验",
        tabDiff: "变更 Diff",
        tabDeliverables: "产出文件",
        auditTrapHeading: "为什么本地安全底座至关重要？",
        auditVerdictHeading: "本地核验详情",
        auditLogHeading: "实跑检查输出",
        auditStatusHeading: "当前状态",
        verdictRejected: "拦截隐患 · 自动打回",
        verdictPassed: "本地核验通过",
        steerBarLabel: "试试继续追问或中途补充一条要求（无需重开任务）：",
        steerResetLabel: "清除追加演示",
        steerInjectedBadge: "已在本地会话平滑接续",
        composerPlaceholder: "输入下一条日常指令或中途补充要求，按回车发送…",
        composerSendLabel: "发送指令",
        modePill: "Chat ↔ Mission",
        sandboxPill: "数据不出本机",
        contractPill: "OS 级写沙箱",
      },
      scenarios: [
        {
          id: "short-local-coding",
          categoryPill: "⚡ 短程编码 · 35s",
          project: "corp-sso-core",
          sidebarTitle: "私有仓库 Token 刷新 Bug 秒级修复",
          sidebarCatch: "直连内网/本地模型，源码零外传秒过单测",
          sessionTitle: "Chat 模式 · 定位并修复企业私有 SSO 并发刷新 401 报错",
          statusBadge: "35 秒即办完成 · 源码零外传 · 18/18 单测通过",
          branch: "fix/token-refresh-skew",
          worktreeName: "本机当前工作区 · 仅允许写入 src/auth/**",
          worktreeState: "仅修改 1 个本地文件 (+9 -3) · 随时可查看或撤回",
          worktreeDetail: "连接本地/内网模型 · 0 字节发往公网第三方",
          modelMix: "本地/内网直连: Ollama Qwen3-Coder-32B (离线安全模式)",
          pinnedItems: [
            "私有核心鉴权源码 100% 留在本机，零公网传输",
            "OS 写沙箱禁止触碰 .env 与生产密钥文件",
            "修改后自动运行关联单测确认零回归",
          ],
          userPrompt:
            "帮我看看本地 src/auth/refresh.ts 为什么跨整点偶尔报 401 TokenExpired？直接修好跑一下 auth 单测，这是内网核心仓，别动其他目录。",
          phase1ToolsSummary: "Read src/auth/refresh.ts (120ms) · 定位时钟偏移边界漏判",
          phase1Tools: [
            { tool: "Read", target: "src/auth/refresh.ts:38-76", detail: "本机直接读取，发现 exp 比较单位混用秒与毫秒且缺 5s 时钟容差" },
          ],
          phase1Text:
            "定位到了：isAccessTokenValid 把 JWT 的秒级 exp 乘 1000 后未预留网关时钟偏移（Clock Skew），容器间相差 300ms 时就会提前触发 401。",
          auditReject: {
            id: "audit-short-code-1",
            agent: "sandbox-guard",
            verdict: "passed",
            chipSummary: "本地隐私与沙箱核验：离线模型直连，.env 凭据受保护，0 公网流量",
            roundLabel: "本地数据安全边界实时守护",
            traditionalTrap:
              "使用纯云端托管 Agent 查一个 30 秒的小 Bug，也得把整个私有鉴权仓库打包同步到外部服务器，触发企业安全合规红线。",
            findingCode: "LOCAL-ONLY · 零公网数据出境",
            findingLocation: "OS Sandbox Policy · corp-sso-core",
            findingSummary:
              "本次会话全程在本地回环（127.0.0.1:11434）完成推理；OS 写沙箱已拦截对工作区外及敏感凭据文件的访问权限。",
            evidenceOutput:
              "[SANDBOX] Egress policy: loopback/intranet only (0 external bytes)\n[SANDBOX] Write scope locked to D:/work/corp-sso-core/src/auth/**",
            resolutionNote: "隐私边界核验通过，允许在本地应用最小补丁并执行单测。",
          },
          phase2ToolsSummary: "Edit src/auth/refresh.ts (+9 -3) · Bash bun test auth (18/18 通过 · 142ms)",
          phase2Tools: [
            { tool: "Edit", target: "src/auth/refresh.ts (+9 -3)", detail: "统一秒级时间戳并加入可配置 5s LEWAY_SECONDS 容差" },
            { tool: "Bash", target: "bun test tests/auth-refresh.test.ts", detail: "18 passed, 0 failed (142ms)" },
          ],
          phase2Text:
            "已修复时间戳单位与 5 秒时钟偏移容差，并补了一条跨边界回归用例，18 项本地鉴权单测全部秒过，右侧可直接审阅 12 行变更 Diff。",
          auditPass: {
            id: "audit-short-code-2",
            agent: "quick-test-check",
            verdict: "passed",
            chipSummary: "35 秒闭环 · 18/18 本地单测全绿，最小化变更 +9 -3 行",
            roundLabel: "短程编码即办回执",
            traditionalTrap:
              "短任务无需启动笨重的项目向导：打开 Chat 即问即改，同时享受完整的本地沙箱保护与单测实跑验证。",
            findingCode: "18 / 18 UNIT TESTS PASSED (142ms)",
            findingLocation: "src/auth/refresh.ts & tests/auth-refresh.test.ts",
            findingSummary: "仅改动目标函数 12 行，无多余样板代码注入，git diff 干净清晰。",
            evidenceOutput:
              "$ bun test tests/auth-refresh.test.ts\n✓ handles +/-5s gateway clock skew without spurious 401 [4.1ms]\n18 pass, 0 fail [142ms]",
            resolutionNote: "短程修复已完成，可随时继续追问或直接提交本地 Git。",
          },
          diffFile: "src/auth/refresh.ts",
          diffStats: "+9 -3 · 统一秒级时间戳与时钟容差",
          diffLines: [
            { kind: "hunk", text: "@@ -44,6 +44,12 @@ const CLOCK_SKEW_SECONDS = 5" },
            { kind: "del", text: "-export function isTokenFresh(expSeconds: number, nowMs = Date.now()) {" },
            { kind: "del", text: "-  return expSeconds * 1000 > nowMs" },
            { kind: "del", text: "-}" },
            { kind: "add", text: "+export function isTokenFresh(expSeconds: number, nowMs = Date.now()) {" },
            { kind: "add", text: "+  const nowSeconds = Math.floor(nowMs / 1000)" },
            { kind: "add", text: "+  return expSeconds - CLOCK_SKEW_SECONDS > nowSeconds" },
            { kind: "add", text: "+}" },
          ],
          deliverables: [
            { name: "src/auth/refresh.ts", meta: "本地最小化修复补丁（+9 -3 行，0 云端上传）", badge: "已修改" },
            { name: "tests/auth-refresh.test.ts", meta: "新增跨整点时钟容差单测（18/18 通过）", badge: "142ms 全绿" },
          ],
          steerPresets: [
            {
              id: "steer-short-code",
              chipLabel: "+ 顺手追问：把 5 秒容差提取到环境变量并保留默认值",
              prompt: "顺手把 CLOCK_SKEW_SECONDS 改成可从 AUTH_CLOCK_SKEW_SEC 读取，默认还是 5 秒。",
              toolSummary: "Edit src/auth/refresh.ts · Bash bun test (19/19 passed · 138ms)",
              assistantReply: "已支持读取 AUTH_CLOCK_SKEW_SEC 并对非法负值回退默认 5 秒，19 项单测全部通过。",
              recheckAgent: "quick-test-check",
              recheckChip: "追问即改完成 · 19/19 单测全绿（含环境变量边界校验）",
              recheckFindingSummary: "环境变量解析含 Number.isFinite 校验，未触碰本地 .env 原文件。",
              recheckEvidence: "$ bun test tests/auth-refresh.test.ts\n19 pass, 0 fail [138ms]",
            },
          ],
        },
        {
          id: "short-local-office",
          categoryPill: "⚡ 短程办公 · 90s",
          project: "finance-q4-local",
          sidebarTitle: "本地敏感经营表直出活公式 Excel + PPTX",
          sidebarCatch: "财务明细不出本机，90 秒生成可重算报表",
          sessionTitle: "Chat 模式 · 本地汇总 3 份内部销售与回款 CSV，生成动态公式 Excel 与周会 PPTX",
          statusBadge: "90 秒本地出表 · 财务原始表零上传 · 48 条公式 0 报错",
          branch: "local-folder/q4-weekly",
          worktreeName: "本机文件夹 D:/Finance/Q4-Weekly (无需 Git 也能用)",
          worktreeState: "已在本机生成 .xlsx 与 .pptx · 原 CSV 只读未改动",
          worktreeDetail: "原始客户名与毛利明细全程留在本机磁盘",
          modelMix: "企业自有密钥 / 本地模型混合 · 原始表格本机脚本聚合",
          pinnedItems: [
            "客户明细与回款原表严禁上传外部网盘或第三方 SaaS",
            "Excel 汇总页必须使用 SUMIFS / XLOOKUP 活公式，禁填死数字",
            "PPTX 经营摘要页数字必须与 Excel 汇总表 100% 一致",
          ],
          userPrompt:
            "把当前目录里华东、华南、华北三个区的 Q4_回款明细.csv 合并算一下毛利率和逾期账龄，给我一份带活公式能自己改税率的 Excel，再出 5 页管理层周报 PPT。",
          phase1ToolsSummary: "本机只读扫描 3 份 CSV (12,480 行) · 校验字段与币种口径",
          phase1Tools: [
            { tool: "Read", target: "华东/华南/华北 Q4_回款明细.csv (表头与抽样统计)", detail: "本机解析 12,480 条记录，自动识别 14 条退货冲红行" },
          ],
          phase1Text:
            "已在本机完成三区 12,480 条回款记录口径对齐（单独剥离 14 条退货冲红避免虚增营收），正在生成带动态税率单元格的原生 Excel 与 5 页管理层 PPTX。",
          auditReject: {
            id: "audit-short-office-1",
            agent: "office-formula-check",
            verdict: "passed",
            chipSummary: "公式与隐私自检：原始客户表未出本机，48 个原生 Excel 公式重算零错误",
            roundLabel: "本地 Office 质量与隐私双检",
            traditionalTrap:
              "网页聊天框传大表格不仅有泄密风险，导出的往往还是没有公式的死表格，老板现场让改个税率假设就得全部重算。",
            findingCode: "48 LIVE FORMULAS · 0 #REF! / #VALUE!",
            findingLocation: "Q4_三区经营回款汇总.xlsx & Q4_管理层周报.pptx",
            findingSummary:
              "税率与坏账计提比例设为独立蓝色输入格（B2:B3），毛利、净回款与账龄占比全部由原生 SUMIFS 公式实时驱动联动。",
            evidenceOutput:
              "[PRIVACY] 12,480 customer rows processed locally on disk\n[XLSX] 4 sheets built, 48 formulas evaluated: 0 errors, cross-sheet totals reconciled.",
            resolutionNote: "活公式工作簿与 5 页原生图表 PPTX 已直接写入你的本地目录。",
          },
          phase2ToolsSummary: "生成 Q4_三区经营回款汇总.xlsx (4 表活公式) + Q4_管理层周报.pptx (5 页)",
          phase2Tools: [
            { tool: "Write", target: "Q4_三区经营回款汇总.xlsx", detail: "含明细底表、三区透视、账龄预警与税率敏感度活公式页" },
            { tool: "Write", target: "Q4_管理层周报.pptx", detail: "5 页宽屏原生矢量柱状/瀑布图，数字同源绑定 Excel" },
          ],
          phase2Text:
            "已在当前文件夹生成 Q4_三区经营回款汇总.xlsx 与 Q4_管理层周报.pptx：修改 Excel 顶部税率参数即可全表自动重算。",
          auditPass: {
            id: "audit-short-office-2",
            agent: "cross-doc-check",
            verdict: "passed",
            chipSummary: "表稿一致性核验通过 · Excel 总净回款与 PPTX 第 2/4 页图表逐分对齐",
            roundLabel: "90 秒日常办公交付就绪",
            traditionalTrap:
              "不用写一行代码，非研发岗也能在本地安全处理敏感业务数据，直接拿到可编辑、可重算的正式 Office 文件。",
            findingCode: "XLSX ↔ PPTX 100% 数值同源",
            findingLocation: "D:/Finance/Q4-Weekly/",
            findingSummary: "三区净回款合计、逾期 60 天以上占比（6.42%）在 Excel 与 PPTX 图表间零偏差。",
            evidenceOutput:
              "$ opencorvus office-verify Q4_三区经营回款汇总.xlsx Q4_管理层周报.pptx\n[PASS] 0 formula errors; 24/24 KPI figures match identically.",
            resolutionNote: "文件已保存在本地目录，可直接双击打开汇报。",
          },
          diffFile: "Q4_三区经营回款汇总.xlsx (公式结构预览)",
          diffStats: "4 张工作表 · 48 条原生动态公式",
          diffLines: [
            { kind: "hunk", text: "@@ Sheet1 [管理层总览] 动态输入与联动公式 @@" },
            { kind: "ctx", text: "  B2 (可改参数: 预估综合税率) = 0.06" },
            { kind: "add", text: "+ D5 (华东净回款) = SUMIFS(明细!G:G, 明细!B:B, \"华东\", 明细!I:I, \"<>冲红\") * (1 - $B$2)" },
            { kind: "add", text: "+ E5 (逾期>60天占比) = SUMIFS(明细!G:G, 明细!B:B, \"华东\", 明细!K:K, \">60\") / D5" },
            { kind: "add", text: "+ D8 (三区总计) = SUM(D5:D7)  // 与周报 PPTX 第 2 页瀑布图同源锁定" },
          ],
          deliverables: [
            { name: "Q4_三区经营回款汇总.xlsx", meta: "本地生成 · 4 张工作表 + 可调参动态公式", badge: "活公式 XLSX" },
            { name: "Q4_管理层周报.pptx", meta: "本地生成 · 5 页原生可编辑图表幻灯片", badge: "可编辑 PPTX" },
          ],
          steerPresets: [
            {
              id: "steer-short-office",
              chipLabel: "+ 顺手追问：把逾期超 90 天的重点客户单独加一页预警清单",
              prompt: "在 Excel 里再加个‘90天以上重点跟进’工作表，PPT 最后也补一页对应行动清单。",
              toolSummary: "更新本地 XLSX (+1 工作表) 与 PPTX 第 6 页 · 口径复核通过",
              assistantReply: "已从本地底表筛出 7 笔超 90 天款项写入第 5 张工作表，并在 PPTX 末尾同步生成负责人跟进表。",
              recheckAgent: "cross-doc-check",
              recheckChip: "增量改表核验通过 · 7 笔超期总金额与主表账龄分桶完全闭合",
              recheckFindingSummary: "新增 Sheet5 与主表 >90 天分桶差额为 0.00 元，全过程未外传任何客户名称。",
              recheckEvidence: "[PASS] Sheet5 aging bucket sum == Summary!F8 (diff: 0.00).",
            },
          ],
        },
        {
          id: "long-backend-mission",
          categoryPill: "🏁 长程研发 · 38m",
          project: "billing-api",
          sidebarTitle: "支付幂等重构 + 独立子 Agent 并发压测挑刺",
          sidebarCatch: "隔离 Worktree 长跑，单测全绿后揪出双扣竞态",
          sessionTitle: "Mission 模式 · 重构 Stripe / Adyen 回调幂等层并通过高并发独立验收",
          statusBadge: "长程闭环已验真 · 隔离 Worktree · 自动拦截并修复 1 处竞态",
          branch: "feat/webhook-idempotency",
          worktreeName: "wt-billing-02 · 独立 Git Worktree 隔离（不干扰你当前分支）",
          worktreeState: "隔离工作树干净 · 4 个文件已通过独立复审",
          worktreeDetail: "你在主分支继续干活，Mission 在后台独立工作树推进",
          modelMix: "执行: DeepSeek V3.2 · 独立挑刺审计: Claude Opus 4.6",
          pinnedItems: [
            "64 并发重复回调 0 双重入账",
            "保持 /v1/webhooks 公开响应结构零破坏",
            "必须经独立 code-reviewer 压测签收才算完工",
          ],
          userPrompt:
            "把 Stripe 和 Adyen 支付回调重构为严格幂等并补齐并发重试保护——我切去忙别的模块，你在独立 Worktree 里跑完真并发压测和独立审查再通知我合入。",
          phase1ToolsSummary: "隔离 Worktree 重构 3 个文件 · 14/14 常规单测变绿",
          phase1Tools: [
            { tool: "Read", target: "src/webhook/handler.ts, src/db/schema.ts", detail: "梳理现有账单事务与幂等表结构" },
            { tool: "Edit", target: "src/webhook/idempotency.ts (+62 -19)", detail: "完成初版数据库判重与事务包装" },
            { tool: "Bash", target: "bun test tests/webhook.unit.test.ts", detail: "14 passed, 0 failed" },
          ],
          phase1Text:
            "初版幂等封装已完成，14 项常规单测全部通过。按 Mission 验收契约自动移交独立 code-reviewer 进行高并发对抗核验。",
          auditReject: {
            id: "audit-pay-1",
            agent: "code-reviewer",
            verdict: "rejected",
            chipSummary: "拦截 PAY-RACE-02：先查后写竞态导致 64 并发下出现 4 次重复入账",
            roundLabel: "第 1 轮独立验收 · 拒绝签收并自动打回",
            traditionalTrap:
              "14/14 单测已经变绿！单循环工具到这就会提前报喜交差，而 OpenCorvus 的独立验收子 Agent 用 64 并发脚本现场抓出了双扣漏洞。",
            findingCode: "PAY-RACE-02 · 非原子先查后写竞态",
            findingLocation: "src/webhook/idempotency.ts:44-59",
            findingSummary:
              "SELECT 判重后再 INSERT 在并发重试下会同时读空并重复记账；且下游超时后锁状态无法自动释放。",
            evidenceOutput:
              "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --key=evt_991\n[FAIL] Expected 1 ledger row, got 4 duplicate postings!\n[ACTION] Bounce back to builder with repro script.",
            resolutionNote: "无需人工介入，已携带复现脚本自动唤醒执行流重写原子抢锁逻辑。",
          },
          phase2ToolsSummary: "重写单语句原子 UPSERT 租约锁 · 1,000 轮 64 并发压测 0 双扣 (78/78 全绿)",
          phase2Tools: [
            { tool: "Edit", target: "src/webhook/idempotency.ts (+38 -24)", detail: "改为唯一索引 INSERT ... ON CONFLICT DO UPDATE + 30s 过期租约" },
            { tool: "Bash", target: "bun test tests/webhook.unit.test.ts tests/webhook.concurrency.test.ts", detail: "78 passed (1,000 轮并发重放 0 重复)" },
          ],
          phase2Text:
            "已根治先查后写竞态并固化 64 并发回归测试，二次独立复审已通过，隔离 Worktree 随时可一键合入你的主分支。",
          auditPass: {
            id: "audit-pay-2",
            agent: "code-reviewer",
            verdict: "passed",
            chipSummary: "二次独立复验通过 · 1,000 轮并发压测零双扣，接口契约零破坏",
            roundLabel: "第 2 轮独立复审 · 准予合入",
            traditionalTrap:
              "你在主工作区继续写你的代码，后台 Mission 自己完成了「开发 → 压测抓虫 → 返工修复 → 复验封版」全过程。",
            findingCode: "PAY-RACE-02 → 已根治并锁定回归",
            findingLocation: "src/webhook/idempotency.ts:41-68",
            findingSummary: "单语句唯一约束原子仲裁与异常租约过期回收全部验证通过。",
            evidenceOutput:
              "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --rounds=1000\n[PASS] 1,000/1,000 bursts converged to single ledger entry.",
            resolutionNote: "隔离 Worktree 已就绪，零污染主分支。",
          },
          diffFile: "src/webhook/idempotency.ts",
          diffStats: "+38 -24 · 原子幂等租约状态机",
          diffLines: [
            { kind: "hunk", text: "@@ -41,10 +41,16 @@ export async function claimWebhookExecution(db: Db, key: string) {" },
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
          ],
          deliverables: [
            { name: "src/webhook/idempotency.ts", meta: "隔离 Worktree 已验真源码补丁", badge: "可一键合入" },
            { name: "tests/webhook.concurrency.test.ts", meta: "64 并发 × 1,000 轮重放回归测试", badge: "78/78 通过" },
          ],
          steerPresets: [
            {
              id: "steer-v1-sig",
              chipLabel: "+ 中途插话 (Steer)：兼容老客户端 X-Signature-V1 签名并打迁移计数",
              prompt: "补充一点：老客户端发来的 X-Signature-V1 先别直接拒单，走兼容验签并打一条迁移指标。",
              toolSummary: "安全步骤边界接入 · Edit signature.ts · 82/82 测试通过",
              assistantReply: "已在不打断进度的前提下补齐 X-Signature-V1 兼容分支与迁移计数，并通过独立复审。",
              recheckAgent: "code-reviewer",
              recheckChip: "中途插话复验通过 · 82/82 测试全绿",
              recheckFindingSummary: "V1 签名仍强制校验 HMAC 与重放时间窗，幂等锁无回归。",
              recheckEvidence: "$ bun test tests/webhook.signature-v1.test.ts\n[PASS] 4 V1 HMAC checks green.",
            },
          ],
        },
        {
          id: "long-fullstack-cases",
          categoryPill: "🏁 长程全栈与投研",
          project: "flagship-missions",
          sidebarTitle: "数小时跨专家团：在线应用 + 628K 公式 Excel + 论文",
          sidebarCatch: "点击右侧直接在线试玩或下载真实成品验货",
          sessionTitle: "Mission 多专家团协同 · 本地打通数据建模、独立审计、Web 应用与出版级文档",
          statusBadge: "多专家团实跑闭环 · 网页 / 628K 活公式 Excel / PPTX / PDF 同源直出",
          branch: "mission/verified-deliverables",
          worktreeName: "多专家团独立工作树协同 · SQLite 事件流断点可续跑",
          worktreeState: "94.8% 提示词缓存命中率 · 断网或重启原地恢复",
          worktreeDetail: "涵盖量化终端、104 KB 可玩战术游戏与 9,061 条溯源论文",
          modelMix: "支持按专家角色自由分配推理模型、编码模型与本地模型",
          pinnedItems: [
            "跨数小时长跑不遗忘初始红线（静态前缀锁定）",
            "独立风控/视觉/事实核查专家团不过关绝不封版",
            "代码、交互网页、活公式 Excel、PPTX 与 PDF 100% 同源",
          ],
          userPrompt:
            "交付一份完整项目委托书，在本地一口气打通一手数据验证、核心引擎研发、独立对抗审计、网页终端构建以及全套可编辑 Excel / PPTX / PDF 报告。",
          phase1ToolsSummary: "多专家团并行研发 · 引擎构建 + 确定性单测 + 初稿汇总",
          phase1Tools: [
            { tool: "Bash", target: "Research & Engineering Squads", detail: "在各自隔离 Worktree 内完成数据冻结、引擎编码与单测验证" },
          ],
          phase1Text:
            "无论是构建 104 KB 零依赖游戏、14 只跨资产 ETF 量化系统，还是撰写 19 页双栏论文，各研发专家团完成后均强制移交独立审计专家团挑刺。",
          auditReject: {
            id: "audit-flagship-1",
            agent: "adversarial-auditor",
            verdict: "rejected",
            chipSummary: "真实长程拦截记录：抓出 MR-GOV-01 跨折样本泄漏、4 处界面遮挡与 13 项引用漂移",
            roundLabel: "多维度独立审计 · 拒绝带病交付",
            traditionalTrap:
              "长任务最怕“跑了几个小时交出一堆漂亮垃圾”。独立审计专家团在实跑中真实拦下了统计泄漏、UI 遮挡和行号漂移，全部在同一次运行内自动返工修好。",
            findingCode: "MR-GOV-01 / UX-CHROME-04 / CLM-104",
            findingLocation: "跨量化、前端视觉与学术审稿三大实测案例",
            findingSummary:
              "量化案例拦截 CPCV 跨折状态泄漏并诚实给出 DO NOT ALLOCATE；游戏案例通过 22 张 Chrome 截图修好 4 处 HUD 细节；论文案例闭环全部 13 项同行审稿意见。",
            evidenceOutput:
              "[QUANT AUDIT] Caught MR-GOV-01 split leakage -> Upstream commit d7bc7be verified\n[VISUAL QA] 22 Chrome screenshots reviewed -> 4 HUD fixes verified\n[FACT CHECK] 9,061/9,061 claims pinned to primary coordinates",
            resolutionNote: "点击右侧「产出文件」标签页，即可直接在线打开这三套成品亲自体验！",
          },
          phase2ToolsSummary: "自动返工闭环 · 同源直出在线终端、104 KB 游戏、628K 活公式 Excel 与 19 页 PDF",
          phase2Tools: [
            { tool: "Write", target: "Web Apps + 628K-Formula XLSX + 15p PPTX + 19p PDF", detail: "零手工补丁直出全部可交互、可下载核验成品" },
          ],
          phase2Text:
            "全部隐患闭环清零后封版交付。现在点击右侧面板中的「产出文件」，就能直接在线试玩游戏、拖动量化回测滑块、下载 62.8 万条活公式 Excel 或点查论文出处。",
          auditPass: {
            id: "audit-flagship-2",
            agent: "delivery-verifier",
            verdict: "passed",
            chipSummary: "三套公开旗舰成品全部在线可点开、可下载、可逐项核对",
            roundLabel: "长程交付能力上限实证",
            traditionalTrap:
              "平时当轻快安全的本地编码与办公助手用；关键时刻交办大项目，它能稳稳扛住数小时多角色闭环。",
            findingCode: "ZERO MANUAL PATCHING · LIVE VERIFIABLE",
            findingLocation: "opencorvus.com 在线实证库",
            findingSummary: "所有在线演示与 Office / PDF 下载件均来自真实本地运行产物。",
            evidenceOutput:
              "[LIVE] /demos/meridian-quant/ (Zero-CDN terminal + 628,442-formula XLSX)\n[LIVE] /games/obsidian-bastion/ (104 KB 60fps tactical game)\n[LIVE] /papers/self-authored-paper/ (9,061-claim interactive reader + 19p PDF)",
            resolutionNote: "立即切换到右侧「产出文件」点击体验。",
          },
          diffFile: "pipeline/cpcv_eval.py (长程自动返工示例)",
          diffStats: "+44 -16 · 独立审计触发的分区隔离修复",
          diffLines: [
            { kind: "hunk", text: "@@ -86,7 +86,12 @@ def evaluate_cpcv_fold(prices, train_idx, test_idx, embargo_days=63):" },
            { kind: "del", text: "-    signals = compute_weights(prices)" },
            { kind: "del", text: "-    return score_fold(signals.iloc[train_idx], signals.iloc[test_idx])" },
            { kind: "add", text: "+    clean_train = purge_boundary_overlap(train_idx, test_idx, embargo_days)" },
            { kind: "add", text: "+    train_w = compute_weights(prices.iloc[clean_train])" },
            { kind: "add", text: "+    test_w = compute_isolated_oos_weights(prices, test_idx, embargo_days)" },
            { kind: "add", text: "+    return score_fold(train_w, test_w, matched_cost_bps=[0, 5, 10, 25, 50])" },
          ],
          deliverables: [
            {
              name: "在线体验 Meridian 量化终端 + 628K 公式 Excel",
              meta: "零 CDN 浏览器实时回测（约 5ms 重算）与投委会材料",
              badge: "打开终端 ↗",
              href: "/demos/meridian-quant/",
            },
            {
              name: "在线试玩《黑曜防线：弹道堡垒》(104 KB)",
              meta: "60fps 炸桥改道物理塔防 + 实时地图编辑器",
              badge: "立即试玩 ↗",
              href: "/games/obsidian-bastion/",
            },
            {
              name: "在线阅读 9,061 条出处可点击的系统论文",
              meta: "6.39 MB 交互网页版 + 19 页双栏出版级 PDF",
              badge: "在线阅读 ↗",
              href: "/papers/self-authored-paper/",
            },
          ],
          steerPresets: [
            {
              id: "steer-flagship",
              chipLabel: "+ 中途插话 (Steer)：导出数据前强制校验多端指标小数位一致",
              prompt: "在封版前加一道硬校验：网页、Excel 和 PPT 里的全部核心指标必须对齐到 1e-12 精度。",
              toolSummary: "运行跨格式精度对账脚本 · 1,400 个数值点对齐通过",
              assistantReply: "已在封版阶段执行跨产物逐点对账，网页终端、活公式 Excel 与 15 页 PPTX 共 1,400 个数值点完全对齐。",
              recheckAgent: "delivery-verifier",
              recheckChip: "跨格式对账通过 · 1,400 点最大误差 <= 1e-12",
              recheckFindingSummary: "Python、TypeScript 前端、Excel COM 重算与 PPTX 表格数据全部同源闭合。",
              recheckEvidence: "[PASS] Reconciled 1,400/1,400 metrics across Web, XLSX, and PPTX (tol <= 1e-12).",
            },
          ],
        },
      ],
    }
  }

  return {
    eyebrow: "Embedded Real v0.2 Workbench · Zero Install, Try It Live",
    title: "Experience both speeds: 35-second local errands and multi-hour verified projects",
    lead:
      "Below is the actual OpenCorvus v0.2 local workbench. Switch on the left between instant daily Chat tasks (private repo bugfixes & confidential local spreadsheets) and deep multi-hour Missions, inspect the local OS sandbox in the top-right popover, or send a follow-up instruction below.",
    guidePills: [
      "1. Switch between ⚡ Quick Daily Tasks and 🏁 Long-Horizon Missions on the left",
      "2. Click any inline subagent chip to inspect privacy checks, diffs, and outputs on the right",
      "3. Open the top-right Workspace Popover to inspect local sandbox & offline model routing",
    ],
    chrome: {
      workbenchName: "OpenCorvus · v0.2",
      scenariosHeading: "Short & Long Local Jobs",
      contractHeading: "Local Privacy & Scope Rules",
      envButtonLabel: "Inspect local sandbox, offline models & worktree",
      dockButtonLabel: "Toggle right inspector dock",
      envWorkspaceHeading: "LOCAL WORKSPACE",
      envWorktreeLabel: "Directory & Worktree Scope",
      envModelsHeading: "LOCAL PRIVACY & MODEL",
      envSandboxLabel: "OS write sandbox active · Zero forced third-party cloud upload",
      tabAudit: "Security & QA",
      tabDiff: "File Diff",
      tabDeliverables: "Outputs",
      auditTrapHeading: "Why local-first execution matters here",
      auditVerdictHeading: "Verification Detail",
      auditLogHeading: "Executed Check Output",
      auditStatusHeading: "Current Disposition",
      verdictRejected: "Caught · Bounced for Repair",
      verdictPassed: "Verified Locally",
      steerBarLabel: "Try a quick follow-up or mid-run constraint without restarting:",
      steerResetLabel: "Clear follow-up",
      steerInjectedBadge: "Applied seamlessly in local session",
      composerPlaceholder: "Type a follow-up task or mid-run constraint and press Enter…",
      composerSendLabel: "Send instruction",
      modePill: "Chat ↔ Mission",
      sandboxPill: "100% Local Data",
      contractPill: "OS Write Sandbox",
    },
    scenarios: [
      {
        id: "short-local-coding",
        categoryPill: "⚡ Quick Code · 35s",
        project: "corp-sso-core",
        sidebarTitle: "35-Second Fix in Private Auth Repo",
        sidebarCatch: "Local/intranet model, zero cloud upload, 18/18 tests green",
        sessionTitle: "Chat Mode · Pinpoint and fix sporadic 401 TokenExpired on private SSO repo",
        statusBadge: "Done in 35s · 0 bytes uploaded to cloud · 18/18 tests green",
        branch: "fix/token-refresh-skew",
        worktreeName: "Local working tree · Write-scoped to src/auth/**",
        worktreeState: "1 local file modified (+9 -3) · Instant review or undo",
        worktreeDetail: "Connected to local/intranet model · Zero external egress",
        modelMix: "Local / Intranet: Ollama Qwen3-Coder-32B (100% Offline Mode)",
        pinnedItems: [
          "Proprietary auth code stays 100% on-device with zero external egress",
          "OS sandbox blocks writes outside src/auth/** and protects .env secrets",
          "Run local auth unit tests automatically before reporting completion",
        ],
        userPrompt:
          "Check why local src/auth/refresh.ts occasionally throws 401 TokenExpired right around the top of the hour—fix it and run the auth unit tests. Private core repo, keep everything strictly local.",
        phase1ToolsSummary: "Read src/auth/refresh.ts (120ms) · Spotted unit mismatch & missing clock skew",
        phase1Tools: [
          { tool: "Read", target: "src/auth/refresh.ts:38-76", detail: "Read directly from disk; found seconds/ms comparison without gateway clock-skew buffer" },
        ],
        phase1Text:
          "Found it: isTokenFresh multiplies JWT exp by 1000 with zero clock-skew leeway, so a 300ms drift between gateway containers triggers premature 401s.",
        auditReject: {
          id: "audit-short-code-1",
          agent: "sandbox-guard",
          verdict: "passed",
          chipSummary: "Local privacy verified: offline loopback inference, .env protected, 0 external bytes",
          roundLabel: "On-Device Data Security Guard",
          traditionalTrap:
            "Cloud-hosted coding agents make you sync an entire proprietary repository to an external VM just to fix a 30-second bug—tripping enterprise security policies.",
          findingCode: "LOCAL-ONLY · 0 EXTERNAL EGRESS",
          findingLocation: "OS Sandbox Policy · corp-sso-core",
          findingSummary:
            "Inference ran strictly over local loopback (127.0.0.1:11434); OS write sandbox blocked access to .env credentials and parent directories.",
          evidenceOutput:
            "[SANDBOX] Egress policy: loopback/intranet only (0 external bytes)\n[SANDBOX] Write scope locked to /work/corp-sso-core/src/auth/**",
          resolutionNote: "Privacy boundary verified; applying minimal 12-line patch and running local tests.",
        },
        phase2ToolsSummary: "Edit src/auth/refresh.ts (+9 -3) · Bash bun test auth (18/18 passed · 142ms)",
        phase2Tools: [
          { tool: "Edit", target: "src/auth/refresh.ts (+9 -3)", detail: "Normalized epoch seconds and added 5s CLOCK_SKEW_SECONDS leeway" },
          { tool: "Bash", target: "bun test tests/auth-refresh.test.ts", detail: "18 passed, 0 failed (142ms)" },
        ],
        phase2Text:
          "Normalized timestamp comparison with a 5-second clock-skew buffer and added a boundary regression test. All 18 local auth tests pass in 142ms.",
        auditPass: {
          id: "audit-short-code-2",
          agent: "quick-test-check",
          verdict: "passed",
          chipSummary: "Finished in 35s · 18/18 local unit tests green, clean +9 -3 diff",
          roundLabel: "Quick Coding Turn Receipt",
          traditionalTrap:
            "No heavy project wizard needed for everyday fixes—just ask in Chat, get an instant patch, and keep full local sandbox safety.",
          findingCode: "18 / 18 UNIT TESTS PASSED (142ms)",
          findingLocation: "src/auth/refresh.ts & tests/auth-refresh.test.ts",
          findingSummary: "Minimal surgical edit with zero boilerplate bloat; ready to commit locally.",
          evidenceOutput:
            "$ bun test tests/auth-refresh.test.ts\n✓ handles +/-5s gateway clock skew without spurious 401 [4.1ms]\n18 pass, 0 fail [142ms]",
          resolutionNote: "Ready in your local working tree—ask a quick follow-up anytime.",
        },
        diffFile: "src/auth/refresh.ts",
        diffStats: "+9 -3 · Epoch seconds & 5s clock-skew buffer",
        diffLines: [
          { kind: "hunk", text: "@@ -44,6 +44,12 @@ const CLOCK_SKEW_SECONDS = 5" },
          { kind: "del", text: "-export function isTokenFresh(expSeconds: number, nowMs = Date.now()) {" },
          { kind: "del", text: "-  return expSeconds * 1000 > nowMs" },
          { kind: "del", text: "-}" },
          { kind: "add", text: "+export function isTokenFresh(expSeconds: number, nowMs = Date.now()) {" },
          { kind: "add", text: "+  const nowSeconds = Math.floor(nowMs / 1000)" },
          { kind: "add", text: "+  return expSeconds - CLOCK_SKEW_SECONDS > nowSeconds" },
          { kind: "add", text: "+}" },
        ],
        deliverables: [
          { name: "src/auth/refresh.ts", meta: "Minimal local patch (+9 -3 lines, 0 cloud upload)", badge: "Patched" },
          { name: "tests/auth-refresh.test.ts", meta: "Boundary clock-skew unit test (18/18 green)", badge: "142ms pass" },
        ],
        steerPresets: [
          {
            id: "steer-short-code",
            chipLabel: "+ Quick follow-up: read skew seconds from env var with 5s default",
            prompt: "Also let AUTH_CLOCK_SKEW_SEC override the 5s default if set.",
            toolSummary: "Edit src/auth/refresh.ts · Bash bun test (19/19 passed · 138ms)",
            assistantReply: "Added AUTH_CLOCK_SKEW_SEC parsing with safe fallback to 5s on invalid input; 19/19 tests pass.",
            recheckAgent: "quick-test-check",
            recheckChip: "Follow-up verified · 19/19 local tests green",
            recheckFindingSummary: "Validated finite non-negative env parsing without touching local .env files.",
            recheckEvidence: "$ bun test tests/auth-refresh.test.ts\n19 pass, 0 fail [138ms]",
          },
        ],
      },
      {
        id: "short-local-office",
        categoryPill: "⚡ Quick Work · 90s",
        project: "finance-q4-local",
        sidebarTitle: "Confidential CSVs → Live-Formula Excel & PPTX",
        sidebarCatch: "Customer & margin data stays on disk; ready in 90s",
        sessionTitle: "Chat Mode · Consolidate 3 local regional revenue CSVs into live-formula XLSX & weekly PPTX",
        statusBadge: "Done in 90s · Raw customer CSVs never uploaded · 48 formulas 0 errors",
        branch: "local-folder/q4-weekly",
        worktreeName: "Local folder ~/Finance/Q4-Weekly (works without Git too)",
        worktreeState: "Generated .xlsx & .pptx locally · Source CSVs untouched",
        worktreeDetail: "12,480 confidential customer rows processed strictly on disk",
        modelMix: "Private Enterprise Gateway / Local Model · On-device aggregation",
        pinnedItems: [
          "Raw customer names and margin CSVs never leave local disk",
          "Excel summary must use native SUMIFS formulas—no dead pasted numbers",
          "Weekly PPTX charts must match Excel summary totals 100%",
        ],
        userPrompt:
          "Merge the East, South, and North Q4_Collections.csv files in this folder, compute net margins and >60d overdue aging, build an Excel sheet with a live tax-rate input cell, and export a 5-slide exec update PPTX.",
        phase1ToolsSummary: "Read 3 local CSV schemas (12,480 rows on disk) · Separated 14 credit-memo rows",
        phase1Tools: [
          { tool: "Read", target: "East/South/North Q4_Collections.csv", detail: "Aggregated 12,480 rows locally on disk; isolated 14 refund credit memos" },
        ],
        phase1Text:
          "Consolidated all 12,480 collection rows locally on disk (separating 14 refund memos so revenue isn't overstated). Generating the live-formula Excel workbook and 5-slide executive PPTX now.",
        auditReject: {
          id: "audit-short-office-1",
          agent: "office-formula-check",
          verdict: "passed",
          chipSummary: "Privacy & formula check: 0 customer rows uploaded, 48 native Excel formulas error-free",
          roundLabel: "On-Device Office & Privacy Check",
          traditionalTrap:
            "Uploading internal revenue CSVs to a web chatbot leaks customer records—and usually hands back a dead table whose totals break the moment someone edits an assumption.",
          findingCode: "48 LIVE FORMULAS · 0 #REF! / #VALUE!",
          findingLocation: "Q4_Regional_Summary.xlsx & Q4_Exec_Update.pptx",
          findingSummary:
            "Tax and bad-debt assumptions sit in editable input cells (B2:B3), driving every regional margin and aging ratio via live SUMIFS formulas.",
          evidenceOutput:
            "[PRIVACY] 12,480 customer rows processed locally on disk\n[XLSX] 4 tabs built, 48 native formulas evaluated: 0 errors.",
          resolutionNote: "Both Office files written directly to your local folder.",
        },
        phase2ToolsSummary: "Write Q4_Regional_Summary.xlsx (4 formula tabs) + Q4_Exec_Update.pptx (5 slides)",
        phase2Tools: [
          { tool: "Write", target: "Q4_Regional_Summary.xlsx", detail: "Raw ledger, regional pivot, aging watch, and live tax-sensitivity sheet" },
          { tool: "Write", target: "Q4_Exec_Update.pptx", detail: "5 editable widescreen slides with native vector waterfall & bar charts" },
        ],
        phase2Text:
          "Saved Q4_Regional_Summary.xlsx and Q4_Exec_Update.pptx in your folder—change cell B2 in Excel anytime to recalculate every region live.",
        auditPass: {
          id: "audit-short-office-2",
          agent: "cross-doc-check",
          verdict: "passed",
          chipSummary: "Cross-file check passed · Excel net collections match PPTX Slides 2 & 4 to the cent",
          roundLabel: "90-Second Daily Work Delivery",
          traditionalTrap:
            "Non-engineers get local-first privacy too—turning messy local spreadsheets into board-ready, formula-driven Office files in under two minutes.",
          findingCode: "XLSX ↔ PPTX 100% RECONCILED",
          findingLocation: "~/Finance/Q4-Weekly/",
          findingSummary: "Regional net totals and >60d overdue share (6.42%) match identically across XLSX and PPTX.",
          evidenceOutput:
            "$ opencorvus office-verify Q4_Regional_Summary.xlsx Q4_Exec_Update.pptx\n[PASS] 0 formula errors; 24/24 KPI figures match identically.",
          resolutionNote: "Ready on your local drive to open in Excel and PowerPoint.",
        },
        diffFile: "Q4_Regional_Summary.xlsx (Formula Preview)",
        diffStats: "4 sheets · 48 live recalculating formulas",
        diffLines: [
          { kind: "hunk", text: "@@ Sheet1 [Executive Summary] Live Assumption & Formula Cells @@" },
          { kind: "ctx", text: "  B2 (Editable Effective Tax Rate) = 0.06" },
          { kind: "add", text: "+ D5 (East Net Cash) = SUMIFS(Ledger!G:G, Ledger!B:B, \"East\", Ledger!I:I, \"<>Credit\") * (1 - $B$2)" },
          { kind: "add", text: "+ E5 (>60d Overdue %) = SUMIFS(Ledger!G:G, Ledger!B:B, \"East\", Ledger!K:K, \">60\") / D5" },
          { kind: "add", text: "+ D8 (Total Net Cash) = SUM(D5:D7)  // Reconciled with PPTX Slide 2 waterfall" },
        ],
        deliverables: [
          { name: "Q4_Regional_Summary.xlsx", meta: "Saved locally · 4 tabs with live SUMIFS & sensitivity cells", badge: "Live XLSX" },
          { name: "Q4_Exec_Update.pptx", meta: "Saved locally · 5 editable slides with vector charts", badge: "Editable PPTX" },
        ],
        steerPresets: [
          {
            id: "steer-short-office",
            chipLabel: "+ Quick follow-up: add a dedicated >90-day overdue action tab & slide",
            prompt: "Add a 5th Excel tab listing accounts >90 days overdue and append an owner action table on Slide 6.",
            toolSummary: "Updated local XLSX (+1 tab) & PPTX Slide 6 · Totals reconciled",
            assistantReply: "Isolated 7 accounts >90 days overdue into Sheet 5 and added an action owner slide at the end of the deck.",
            recheckAgent: "cross-doc-check",
            recheckChip: "Follow-up verified · 7 overdue accounts sum exactly to Summary!F8",
            recheckFindingSummary: "Sheet 5 total matches the >90d aging bucket with 0.00 variance; zero customer names left your machine.",
            recheckEvidence: "[PASS] Sheet5 aging sum == Summary!F8 (diff: 0.00).",
          },
        ],
      },
      {
        id: "long-backend-mission",
        categoryPill: "🏁 Long Code · 38m",
        project: "billing-api",
        sidebarTitle: "Background Worktree Refactor & Burst Audit",
        sidebarCatch: "Isolated worktree + independent reviewer caught race bug",
        sessionTitle: "Mission Mode · Refactor Stripe / Adyen webhook idempotency in an isolated Git worktree",
        statusBadge: "Verified Mission · Isolated worktree · 1 race bug caught & auto-fixed",
        branch: "feat/webhook-idempotency",
        worktreeName: "wt-billing-02 · Isolated Git worktree (leaves your main branch untouched)",
        worktreeState: "Clean isolated worktree · 4 verified files ready to merge",
        worktreeDetail: "Keep coding on your branch while Mission works in parallel",
        modelMix: "Builder: DeepSeek V3.2 · Independent Reviewer: Claude Opus 4.6",
        pinnedItems: [
          "0 duplicate ledger postings under 64-worker concurrent replay",
          "Zero breaking changes to public /v1/webhooks response schema",
          "Independent code-reviewer stress sign-off required before merge",
        ],
        userPrompt:
          "Refactor our Stripe and Adyen payment webhooks for strict idempotency and burst-retry safety in an isolated worktree while I keep working on checkout—don't mark it done until concurrency stress tests and review pass.",
        phase1ToolsSummary: "Refactor 3 files in isolated worktree · 14/14 unit tests green",
        phase1Tools: [
          { tool: "Read", target: "src/webhook/handler.ts, src/db/schema.ts", detail: "Mapped ledger transactions and idempotency schema" },
          { tool: "Edit", target: "src/webhook/idempotency.ts (+62 -19)", detail: "Implemented initial database idempotency lookup" },
          { tool: "Bash", target: "bun test tests/webhook.unit.test.ts", detail: "14 passed, 0 failed" },
        ],
        phase1Text:
          "Initial idempotency wrapper is complete and 14/14 unit tests pass. Handing off automatically to independent code-reviewer per Mission rules.",
        auditReject: {
          id: "audit-pay-1",
          agent: "code-reviewer",
          verdict: "rejected",
          chipSummary: "Intercepted PAY-RACE-02: read-then-write race caused 4 duplicate charges under 64-worker burst",
          roundLabel: "Independent Review #1 · Bounced for Auto-Repair",
          traditionalTrap:
            "14/14 unit tests were green! A single-loop assistant stops right there, whereas OpenCorvus's independent reviewer ran a 64-worker burst test and caught a double-charge race.",
          findingCode: "PAY-RACE-02 · Non-Atomic Read-Then-Write",
          findingLocation: "src/webhook/idempotency.ts:44-59",
          findingSummary:
            "SELECT before INSERT allows simultaneous retries to read null and double-post; failed downstream calls also strand keys in processing.",
          evidenceOutput:
            "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --key=evt_991\n[FAIL] Expected 1 ledger row, got 4 duplicate postings!\n[ACTION] Bounce back to builder with repro script.",
          resolutionNote: "Automatically woke builder with repro harness—zero human babysitting required.",
        },
        phase2ToolsSummary: "Rewrite atomic UPSERT lease · 1,000 × 64-worker bursts clean (78/78 green)",
        phase2Tools: [
          { tool: "Edit", target: "src/webhook/idempotency.ts (+38 -24)", detail: "Single-statement INSERT ... ON CONFLICT DO UPDATE with 30s lease" },
          { tool: "Bash", target: "bun test tests/webhook.unit.test.ts tests/webhook.concurrency.test.ts", detail: "78 passed (1,000 concurrent replay bursts, 0 dupes)" },
        ],
        phase2Text:
          "Eliminated the race using a single-statement unique-constraint UPSERT lease and locked in a 64-worker regression test. Ready to merge into your branch.",
        auditPass: {
          id: "audit-pay-2",
          agent: "code-reviewer",
          verdict: "passed",
          chipSummary: "Re-verification passed · 1,000 burst rounds clean, API schema intact",
          roundLabel: "Independent Re-Review #2 · Approved to Merge",
          traditionalTrap:
            "You stayed focused on your feature branch while the background Mission built, caught its own concurrency bug, fixed it, and proved parity.",
          findingCode: "PAY-RACE-02 → FIXED & REGRESSION-LOCKED",
          findingLocation: "src/webhook/idempotency.ts:41-68",
          findingSummary: "Atomic conflict arbitration and expiring fault leases verified clean.",
          evidenceOutput:
            "$ bun run scripts/repro-concurrent-webhooks.ts --workers=64 --rounds=1000\n[PASS] 1,000/1,000 bursts converged to single ledger entry.",
          resolutionNote: "Isolated worktree clean and ready for one-click merge.",
        },
        diffFile: "src/webhook/idempotency.ts",
        diffStats: "+38 -24 · Atomic idempotency lease fix",
        diffLines: [
          { kind: "hunk", text: "@@ -41,10 +41,16 @@ export async function claimWebhookExecution(db: Db, key: string) {" },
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
        ],
        deliverables: [
          { name: "src/webhook/idempotency.ts", meta: "Verified patch inside isolated Git worktree", badge: "Ready to merge" },
          { name: "tests/webhook.concurrency.test.ts", meta: "64-worker × 1,000-burst replay suite", badge: "78/78 green" },
        ],
        steerPresets: [
          {
            id: "steer-v1-sig",
            chipLabel: "+ Steer mid-run: keep legacy X-Signature-V1 working with metric",
            prompt: "Add one rule mid-run: keep legacy X-Signature-V1 callers working and emit a deprecation counter.",
            toolSummary: "Absorbed at safe step boundary · Edit signature.ts · 82/82 tests green",
            assistantReply: "Added X-Signature-V1 HMAC verification and deprecation counter without interrupting progress.",
            recheckAgent: "code-reviewer",
            recheckChip: "Mid-run steer verified · 82/82 tests green",
            recheckFindingSummary: "V1 path enforces HMAC + replay window; atomic lease unaffected.",
            recheckEvidence: "$ bun test tests/webhook.signature-v1.test.ts\n[PASS] 4 V1 HMAC checks green.",
          },
        ],
      },
      {
        id: "long-fullstack-cases",
        categoryPill: "🏁 Multi-Hour Squads",
        project: "flagship-missions",
        sidebarTitle: "Apps, 628K-Formula Excel & 19p PDFs",
        sidebarCatch: "Open the real shipped deliverables on the right",
        sessionTitle: "Multi-Squad Missions · Local data modeling, adversarial audit, web apps & Office packs",
        statusBadge: "Multi-squad closure · Web app, 628K-formula XLSX, PPTX & PDF in sync",
        branch: "mission/verified-deliverables",
        worktreeName: "Coordinated squad worktrees · Durable local SQLite event ledger",
        worktreeState: "94.8% prompt-cache hit rate · Resumes cleanly across restarts",
        worktreeDetail: "Live quant terminal, 104 KB playable game & 9,061-claim paper",
        modelMix: "Route reasoning, coding & local models per squad role",
        pinnedItems: [
          "Static prompt prefix prevents constraint drift across hours",
          "Independent risk, visual Chrome, and fact-check squads gate release",
          "Bit-exact parity across web apps, live-formula Excel, PPTX, and PDF",
        ],
        userPrompt:
          "Hand over one full project brief locally—coordinate data verification, core engine build, independent adversarial audit, interactive web app, and synchronized Excel / PPTX / PDF deliverables.",
        phase1ToolsSummary: "Parallel domain squads · Core engine + deterministic tests + draft pack",
        phase1Tools: [
          { tool: "Bash", target: "Research & Engineering Squads", detail: "Built engines, datasets, and drafts inside isolated worktrees" },
        ],
        phase1Text:
          "Whether shipping a 104 KB tactical game, a 14-ETF quant system, or a 19-page LaTeX paper, every Mission hands its draft to independent auditors before sealing.",
        auditReject: {
          id: "audit-flagship-1",
          agent: "adversarial-auditor",
          verdict: "rejected",
          chipSummary: "Real mid-run catches: MR-GOV-01 split leakage, 4 Chrome HUD flaws & 13 anchor drifts",
          roundLabel: "Multi-Domain Independent Audits · Caught & Repaired In-Run",
          traditionalTrap:
            "Multi-hour runs only matter if you can trust the output. Independent squads caught partition leakage, visual overlaps, and line-anchor drift—fixing every one automatically.",
          findingCode: "MR-GOV-01 / UX-CHROME-04 / CLM-104",
          findingLocation: "Across Quant, Playable Game, and Systems Paper flagship runs",
          findingSummary:
            "Quant audit caught CPCV split leakage and issued an honest DO NOT ALLOCATE; Chrome QA fixed 4 HUD details across 22 screenshots; Paper review closed 13/13 findings.",
          evidenceOutput:
            "[QUANT AUDIT] Caught MR-GOV-01 split leakage -> Upstream commit d7bc7be verified\n[VISUAL QA] 22 Chrome screenshots reviewed -> 4 HUD fixes verified\n[FACT CHECK] 9,061/9,061 claims pinned to primary coordinates",
          resolutionNote: "Switch to the Outputs tab on the right to launch all three deliverables live!",
        },
        phase2ToolsSummary: "In-run remediation · Shipped live terminal, 104 KB game, 628K-formula XLSX & 19p PDF",
        phase2Tools: [
          { tool: "Write", target: "Live Web Apps + 628K-Formula XLSX + 15p PPTX + 19p PDF", detail: "Shipped with zero manual post-patching" },
        ],
        phase2Text:
          "All findings resolved and sealed. Open the Outputs tab on the right to play the game, drag the quant backtest sliders, download the 628K-formula Excel workbook, or inspect the paper.",
        auditPass: {
          id: "audit-flagship-2",
          agent: "delivery-verifier",
          verdict: "passed",
          chipSummary: "All 3 public flagship deliverables live and downloadable for inspection",
          roundLabel: "Proof of Upper-Bound Local Capability",
          traditionalTrap:
            "Use OpenCorvus every day for fast, private coding and spreadsheets—and know the exact same workbench scales up to multi-hour missions whenever you need it.",
          findingCode: "ZERO MANUAL PATCHING · LIVE VERIFIABLE",
          findingLocation: "opencorvus.com live showcase",
          findingSummary: "Every linked demo and downloadable workbook/PDF comes straight from local Mission output.",
          evidenceOutput:
            "[LIVE] /demos/meridian-quant/ (Zero-CDN terminal + 628,442-formula XLSX)\n[LIVE] /games/obsidian-bastion/ (104 KB 60fps tactical game)\n[LIVE] /papers/self-authored-paper/ (9,061-claim interactive reader + 19p PDF)",
          resolutionNote: "Click Outputs at the top of this dock to try them live.",
        },
        diffFile: "pipeline/cpcv_eval.py (Auto-repaired in Mission)",
        diffStats: "+44 -16 · Partition isolation enforced by audit",
        diffLines: [
          { kind: "hunk", text: "@@ -86,7 +86,12 @@ def evaluate_cpcv_fold(prices, train_idx, test_idx, embargo_days=63):" },
          { kind: "del", text: "-    signals = compute_weights(prices)" },
          { kind: "del", text: "-    return score_fold(signals.iloc[train_idx], signals.iloc[test_idx])" },
          { kind: "add", text: "+    clean_train = purge_boundary_overlap(train_idx, test_idx, embargo_days)" },
          { kind: "add", text: "+    train_w = compute_weights(prices.iloc[clean_train])" },
          { kind: "add", text: "+    test_w = compute_isolated_oos_weights(prices, test_idx, embargo_days)" },
          { kind: "add", text: "+    return score_fold(train_w, test_w, matched_cost_bps=[0, 5, 10, 25, 50])" },
        ],
        deliverables: [
          {
            name: "Launch Meridian Quant Terminal + 628K-Formula XLSX",
            meta: "Zero-CDN live backtester (~5ms replay) & IC Office pack",
            badge: "Open live ↗",
            href: "/demos/meridian-quant/",
          },
          {
            name: "Play Obsidian Bastion Live (104 KB)",
            meta: "60fps destructible-terrain tactical game + live Map Editor",
            badge: "Play game ↗",
            href: "/games/obsidian-bastion/",
          },
          {
            name: "Read 9,061-Claim Source-Pinned Paper",
            meta: "6.39 MB interactive reader + 19-page TeX Live PDF",
            badge: "Read paper ↗",
            href: "/papers/self-authored-paper/",
          },
        ],
        steerPresets: [
          {
            id: "steer-flagship",
            chipLabel: "+ Steer mid-run: enforce 1e-12 numeric parity across Web, Excel & PPTX",
            prompt: "Gate final packaging on 1e-12 numeric reconciliation across the web app, Excel workbook, and PPTX tables.",
            toolSummary: "Ran cross-artifact parity verifier · 1,400 data points matched",
            assistantReply: "Verified 1,400/1,400 headline figures match within 1e-12 across the browser terminal, XLSX, and 15-slide PPTX.",
            recheckAgent: "delivery-verifier",
            recheckChip: "Cross-format parity verified · 1,400 points <= 1e-12",
            recheckFindingSummary: "Python engine, TypeScript replay, Excel COM formulas, and PPTX tables reconciled.",
            recheckEvidence: "[PASS] Reconciled 1,400/1,400 metrics across Web, XLSX, and PPTX (tol <= 1e-12).",
          },
        ],
      },
    ],
  }
}

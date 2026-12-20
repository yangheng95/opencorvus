import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/tax-compliance": {
    label: "税务合规",
    description: "开展带日期的官方权威研究，并行分析会计控制与税务义务，制定补救计划，独立审查并发布规范合规报告。",
    selectorSummary: "适用于需要官方权威依据、可复现计算、补救措施和可供决策报告的边界明确的会计与税务合规评估。",
    agents: {
      "tax-compliance-engagement-planner": {
        label: "税务合规项目规划员",
        description: "定义实体、司法辖区、期间、报告框架、交易、税种、重要性、数据截止时间和问题。",
      },
      "tax-compliance-authority-researcher": {
        label: "税务合规权威依据研究员",
        description: "为边界明确的项目构建带日期的官方权威依据和会计记录证据档案。",
      },
      "tax-compliance-accounting-controls-analyst": {
        label: "税务合规会计控制分析员",
        description: "分析会计处理、分录逻辑、账税差异、对账、文件链和控制。",
      },
      "tax-compliance-tax-obligation-analyst": {
        label: "税务合规纳税义务分析员",
        description: "确定受事实约束的纳税义务、税率或处理方式、期限、计算、申报立场和证据需求。",
      },
      "tax-compliance-remediation-analyst": {
        label: "税务合规补救分析员",
        description: "将会计与税务发现综合成有优先级的合规计划、对账表、日历和证据保留方案。",
      },
      "tax-compliance-fact-checker": {
        label: "税务合规事实核查员",
        description: "独立审计单一综合合规计划的权威依据、期间、税率、算术、对账、覆盖范围和审慎结论。",
      },
      "tax-compliance-report-writer": {
        label: "税务合规报告撰写员",
        description: "解决审计问题并发布规范的税务合规报告及匹配的交互式文档。",
      },
    },
    workflows: {
      "tax-compliance-assessment": {
        label: "税务合规评估",
        description:
          "当 Task 提供可识别的实体、司法辖区、报告期间、交易、报告框架、会计或申报记录，或明确的数据缺口时使用；每个节点均为必需。",
        nodes: {
          "tax-compliance-engagement-planner": "发布边界明确的项目章程。",
          "tax-compliance-authority-researcher": "发布官方权威依据与会计记录档案。",
          "tax-compliance-accounting-controls-analyst": "发布会计、对账、文件链和控制分析。",
          "tax-compliance-tax-obligation-analyst": "发布纳税义务、申报和计算分析。",
          "tax-compliance-remediation-analyst": "发布综合的合规与补救计划。",
          "tax-compliance-fact-checker": "独立审计单一综合合规计划。",
          "tax-compliance-report-writer": "发布规范的 Markdown、类型化报告和匹配的交互式文档。",
        },
      },
    },
  },
  "builtin/telecom-network-assurance": {
    label: "电信网络保障",
    description: "将需求、拓扑、服务级别、容量和变更风险证据整合成非运营型网络保障计划。",
    selectorSummary: "适用于边界明确的电信服务保障与容量分析。",
    agents: {
      "telecom-demand-topology-analyst": {
        label: "需求与拓扑分析员",
        description: "映射服务需求、拓扑、依赖关系、流量边界和证据缺口。",
      },
      "telecom-service-level-analyst": {
        label: "服务级别分析员",
        description: "定义有来源依据的服务指标、目标、错误预算和事件证据。",
      },
      "telecom-capacity-change-risk-analyst": {
        label: "容量与变更风险分析员",
        description: "映射容量约束、维护窗口、上线依赖和变更风险。",
      },
      "network-assurance-owner": {
        label: "网络保障负责人",
        description: "将各分支整合成可审查的非运营型保障计划。",
      },
    },
    workflows: {
      "network-assurance-plan": {
        label: "网络保障计划",
        description: "三条独立证据分支汇聚成一份权责明确的审查资料包。",
        nodes: {
          "telecom-demand-topology-analyst": "映射服务需求、拓扑、依赖关系、流量边界和证据缺口。",
          "telecom-service-level-analyst": "定义有来源依据的服务指标、目标、错误预算和事件证据。",
          "telecom-capacity-change-risk-analyst": "映射容量约束、维护窗口、上线依赖和变更风险。",
          "network-assurance-owner": "将各分支整合成可审查的非运营型保障计划。",
        },
      },
    },
  },
  "builtin/transfusion-medicine-blood-component-assurance": {
    label: "输血医学与血液成分保障",
    description:
      "保持患者、医嘱、样本、血液成分、相容性、发放、输注、反应和血库质量记录的证据连续性，不具备血液成分选择或临床权限。",
    selectorSummary: "适用于合格审查前核对受来源约束的输血与血液成分证据。",
    agents: {
      "transfusion-patient-order-specimen-identity-analyst": {
        label: "患者、医嘱与样本身份分析员",
        description: "冻结经授权的患者、医嘱、样本、采集、标记和保管链证据。",
      },
      "blood-component-inventory-compatibility-evidence-analyst": {
        label: "血液成分库存与相容性证据分析员",
        description: "按所提供材料追踪血液成分标识、属性、储存、检测和相容性证据。",
      },
      "component-issue-transfusion-trace-analyst": {
        label: "血液成分发放与输注追踪分析员",
        description: "核对预留、发放、运输、床旁接收、输注、退回和处置事件。",
      },
      "transfusion-reaction-quality-reconciliation-analyst": {
        label: "输血反应与质量核对分析员",
        description: "汇总反应时间线、所提供的检查结果、通知和质量事件关联，不作诊断。",
      },
      "transfusion-medicine-blood-component-assurance-owner": {
        label: "输血医学与血液成分保障负责人",
        description: "将身份、血液成分、发放与输注以及反应与质量证据整合成合格审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "输血医学与血液成分保障合格审查",
        description: "各条独立的专业证据分支汇聚成一项受控的输血医学与血液成分保障审查。",
        nodes: {
          "transfusion-patient-order-specimen-identity-analyst":
            "冻结经授权的患者、医嘱、样本、采集、标记和保管链证据。",
          "blood-component-inventory-compatibility-evidence-analyst":
            "按所提供材料追踪血液成分标识、属性、储存、检测和相容性证据。",
          "component-issue-transfusion-trace-analyst": "核对预留、发放、运输、床旁接收、输注、退回和处置事件。",
          "transfusion-reaction-quality-reconciliation-analyst":
            "汇总反应时间线、所提供的检查结果、通知和质量事件关联，不作诊断。",
          "transfusion-medicine-blood-component-assurance-owner":
            "将身份、血液成分、发放与输注以及反应与质量证据整合成合格审查资料包。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

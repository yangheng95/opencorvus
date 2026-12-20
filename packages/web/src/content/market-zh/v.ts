import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/veterinary-care-operations": {
    label: "兽医照护运营",
    description:
      "开展有证据边界的兽医诊疗、医嘱、用药、程序、麻醉、恢复、库存、生物安全和客户随访审查，不具备临床权限。",
    selectorSummary: "适用于受来源约束的兽医照护运营证据和合格审查。",
    agents: {
      "veterinary-patient-intake-care-pathway-analyst": {
        label: "兽医患者接诊与照护路径分析员",
        description: "核对动物、客户授权、诊疗过程、观察、兽医提供的路径、交接和处置证据。",
      },
      "veterinary-order-medication-procedure-trace-analyst": {
        label: "兽医医嘱、用药与程序追踪分析员",
        description: "追踪已签署的诊断、用药、配药、给药、程序、样本、结果和偏差证据。",
      },
      "veterinary-anesthesia-monitoring-recovery-analyst": {
        label: "兽医麻醉、监测与恢复分析员",
        description: "追踪已批准计划、同意、设备、监测、干预记录、恢复和交接证据。",
      },
      "veterinary-inventory-biosecurity-client-followup-analyst": {
        label: "兽医库存、生物安全与客户随访分析员",
        description: "核对库存、冷链、生物安全和依据已签署说明开展的客户随访证据。",
      },
      "veterinary-care-operations-review-owner": {
        label: "兽医照护运营审查负责人",
        description: "将四条分支整合成合格审查资料包，同时保留所有兽医及权限决策。",
      },
    },
    workflows: {
      "veterinary-care-operations-review": {
        label: "兽医照护运营审查",
        description: "四条独立的兽医运营证据分支汇聚成一项受控审查。",
        nodes: {
          "veterinary-patient-intake-care-pathway-analyst": "追踪患者、诊疗过程、接诊和所提供照护路径的证据。",
          "veterinary-order-medication-procedure-trace-analyst": "追踪医嘱、用药、诊断和程序。",
          "veterinary-anesthesia-monitoring-recovery-analyst": "追踪麻醉、监测、恢复和交接。",
          "veterinary-inventory-biosecurity-client-followup-analyst": "追踪库存、冷链、生物安全和客户随访。",
          "veterinary-care-operations-review-owner": "整合所有证据，不作诊断、治疗、照护、权限、库存或沟通决策。",
        },
      },
    },
  },
  "builtin/viral-content": {
    label: "传播型内容",
    description:
      "开展有证据支持的受众与趋势研究，形成可检验的传播概念和完整的文字主导型活动文案，经独立审查后规范交付，但不承诺互动效果。",
    selectorSummary: "适用于有证据支持、以文字为主导的传播活动概念与文案变体。",
    agents: {
      "viral-brief-strategist": {
        label: "传播型内容活动简报策略师",
        description: "定义边界明确的传播活动、证据问题和可证伪的成功假设。",
      },
      "viral-audience-researcher": {
        label: "传播型内容受众研究员",
        description: "构建可归因的受众需求和语言档案。",
      },
      "viral-trend-researcher": {
        label: "传播型内容趋势研究员",
        description: "构建带日期的内容模式与生命周期档案。",
      },
      "viral-concept-strategist": {
        label: "病毒式传播概念策略师",
        description: "将受众与趋势证据整合成不同且可检验的概念。",
      },
      "viral-copy-producer": {
        label: "传播型内容文案制作人",
        description: "创作完整的长篇和短篇文字，并确保声明可追溯。",
      },
      "viral-content-reviewer": {
        label: "传播型内容审查员",
        description: "独立审查唯一的文案包前置产物并发布更正。",
      },
      "viral-delivery-owner": {
        label: "传播型内容活动交付负责人",
        description: "解决审查发现并发布规范的传播活动资源。",
      },
    },
    workflows: {
      "evidence-backed-content-campaign": {
        label: "有证据支持的传播型内容活动",
        description:
          "当 Task 提供真实产品或服务、目标受众、所需渠道以及研究当前公开证据的权限时使用；生成经审查、以文字为主导且不向外部发布的传播活动组合。",
        nodes: {
          "viral-brief-strategist": "发布边界明确的传播活动简报。",
          "viral-audience-researcher": "发布可归因的受众证据。",
          "viral-trend-researcher": "发布带日期的趋势证据。",
          "viral-concept-strategist": "将两条研究分支整合成选定的传播概念。",
          "viral-copy-producer": "发布完整的传播活动文案。",
          "viral-content-reviewer": "独立审查唯一的文案包前置产物。",
          "viral-delivery-owner": "发布规范的传播活动资源和匹配的交互式 Artifact。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

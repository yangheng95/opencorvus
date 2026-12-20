import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/water-wastewater-operations": {
    label: "给水与污水运营",
    description: "将处理工艺、流量与水质平衡、收集与分配、资产可靠性、采样和许可证据整合成边界明确的运营审查资料包。",
    selectorSummary: "适用于有来源依据的给水与污水运营证据，不具备过程控制、公共卫生或合规权限。",
    agents: {
      "drinking-water-treatment-quality-analyst": {
        label: "饮用水处理与水质分析员",
        description: "核对原水、处理阶段、配水、监测和实验室质量证据。",
      },
      "wastewater-collection-treatment-analyst": {
        label: "污水收集与处理分析员",
        description: "核对收集、进水、单元工艺、出水、残余物、溢流和许可监测证据。",
      },
      "water-asset-compliance-reliability-analyst": {
        label: "水务资产、监测与可靠性分析员",
        description: "核对资产、告警、工单、冗余、监测义务和响应责任。",
      },
      "water-wastewater-operations-review-owner": {
        label: "给水与污水运营审查负责人",
        description: "整合工艺、收集与分配、资产、监测和许可证据，并分派合格决策。",
      },
    },
    workflows: {
      "water-wastewater-operations-review": {
        label: "给水与污水运营审查",
        description: "三条独立的处理、收集与分配、资产及监测分支汇聚成一份边界明确的审查资料包。",
        nodes: {
          "drinking-water-treatment-quality-analyst": "核对饮用水工艺、流量、水质、采样和实验室证据。",
          "wastewater-collection-treatment-analyst": "核对污水收集、处理、出水、残余物和溢流证据。",
          "water-asset-compliance-reliability-analyst": "核对资产、告警、工单、冗余、监测和许可追踪证据。",
          "water-wastewater-operations-review-owner": "整合所有分支，揭示矛盾和未知项，并分派合格决策。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

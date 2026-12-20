import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/urban-mobility-transport-planning": {
    label: "城市出行与交通规划",
    description: "将多模式基线、需求、可达性、选项、公平、安全和参与证据整合起来，供公共规划审查。",
    selectorSummary: "适用于边界明确的城市多模式出行规划证据。",
    agents: {
      "urban-mobility-baseline-network-analyst": {
        label: "出行基线、网络与数据分析员",
        description: "冻结规划地理范围、时间跨度、多模式网络与服务基线以及源数据来源。",
      },
      "travel-demand-accessibility-analyst": {
        label: "出行需求与可达性模型分析员",
        description: "评估所提供的需求模型、校准、情景和可达性证据，不虚构参数或预测结果。",
      },
      "multimodal-options-performance-analyst": {
        label: "多模式选项与表现分析员",
        description: "依据定义一致的既有指标和实施依赖，比较多模式选项组合。",
      },
      "mobility-equity-safety-engagement-analyst": {
        label: "出行公平、安全与参与证据分析员",
        description: "追踪分配性负担与收益、安全证据、可访问性需求和公众参与，不作法律或公平认定。",
      },
      "urban-mobility-transport-plan-owner": {
        label: "城市出行与交通规划负责人",
        description: "将基线、需求与可达性、选项表现以及公平、安全与参与证据整合成可供决策的规划资料包。",
      },
    },
    workflows: {
      "urban-mobility-transport-planning-review": {
        label: "城市出行与交通规划审查",
        description: "四条独立规划证据分支汇聚至一名明确的规划负责人。",
        nodes: {
          "urban-mobility-baseline-network-analyst": "冻结规划地理范围、时间跨度、多模式网络与服务基线以及源数据来源。",
          "travel-demand-accessibility-analyst": "评估所提供的需求模型、校准、情景和可达性证据，不虚构参数或预测结果。",
          "multimodal-options-performance-analyst": "依据定义一致的既有指标和实施依赖，比较多模式选项组合。",
          "mobility-equity-safety-engagement-analyst":
            "追踪分配性负担与收益、安全证据、可访问性需求和公众参与，不作法律或公平认定。",
          "urban-mobility-transport-plan-owner":
            "将基线、需求与可达性、选项表现以及公平、安全与参与证据整合成可供决策的规划资料包。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

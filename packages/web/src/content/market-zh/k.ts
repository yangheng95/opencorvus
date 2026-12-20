import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/knowledge-base-operations": {
    label: "知识库运营",
    description: "将并行的来源映射、变更编辑和生命周期治理工作整合为可追溯的知识发布记录。",
    selectorSummary: "用于凭借精确的来源、目标位置、生命周期和发布证据，添加、更新、弃用或替换受治理的知识。",
    agents: {
      "knowledge-source-curator": {
        label: "知识来源整理员",
        description: "将权威来源主张映射至精确的知识目标位置，并记录冲突和时效性证据。",
      },
      "knowledge-change-editor": {
        label: "知识变更编辑员",
        description: "使用稳定键、重大差异和依赖影响准备规范的新增或修订内容。",
      },
      "knowledge-lifecycle-governor": {
        label: "知识生命周期治理员",
        description: "定义责任、审查、批准、弃用、替换、保留和纠正控制。",
      },
      "knowledge-publication-integrator": {
        label: "知识发布整合员",
        description: "将来源、变更和生命周期证据整合为规范的待发布记录。",
      },
    },
    workflows: {
      "grounded-knowledge-release": {
        label: "基于来源的知识发布",
        description: "独立开展来源映射、变更编辑和生命周期治理，再整合为可追溯的发布记录。",
        nodes: {
          "knowledge-source-curator": "发布来源、主张和目标位置映射。",
          "knowledge-change-editor": "发布规范的知识更新提案和重大差异。",
          "knowledge-lifecycle-governor": "发布责任、审查、弃用、替换和发布控制。",
          "knowledge-publication-integrator": "将来源、变更和生命周期证据整合为最终发布记录。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

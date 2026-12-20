import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/nonprofit-grant-operations": {
    label: "非营利组织资助运营",
    description: "将资助方契合度、项目证据、预算、合规和交付准备度整合为可追溯的资助运营资料包。",
    selectorSummary: "用于边界明确的非营利组织资助规划与交付证据工作。",
    agents: {
      "grant-funder-fit-analyst": {
        label: "资助方契合度分析师",
        description: "梳理征集要求、资格证据、评审标准和战略契合度。",
      },
      "grant-program-evidence-analyst": {
        label: "资助项目证据分析师",
        description: "梳理需求、受益人、变革理论、成果、证据和交付可行性。",
      },
      "grant-budget-compliance-analyst": {
        label: "预算与合规分析师",
        description: "梳理成本依据、限制、配套资金假设、报告义务和控制缺口。",
      },
      "grant-delivery-pack-owner": {
        label: "资助交付资料包负责人",
        description: "将各分支整合为可审查的申请书与交付计划。",
      },
    },
    workflows: {
      "grant-delivery-pack": {
        label: "资助交付资料包",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "grant-funder-fit-analyst": "梳理征集要求、资格证据、评审标准和战略契合度。",
          "grant-program-evidence-analyst": "梳理需求、受益人、变革理论、成果、证据和交付可行性。",
          "grant-budget-compliance-analyst": "梳理成本依据、限制、配套资金假设、报告义务和控制缺口。",
          "grant-delivery-pack-owner": "将各分支整合为可审查的申请书与交付计划。",
        },
      },
    },
  },
  "builtin/nuclear-facility-operations-safety": {
    label: "核设施运营安全",
    description: "将配置、设计基准、设施状态、纵深防御、屏障、事件和运行经验证据整合为边界明确的核安全审查资料包。",
    selectorSummary: "用于基于来源的核设施配置与运营安全证据工作，不具备控制、可运行性、可报告性或许可权限。",
    agents: {
      "nuclear-configuration-design-basis-analyst": {
        label: "核设施配置与设计基准分析师",
        description: "核对设计要求、实体配置、设施文件、临时变更和工作记录。",
      },
      "nuclear-defence-in-depth-barrier-analyst": {
        label: "核设施纵深防御与屏障分析师",
        description: "梳理所提供的安全功能、SSC、屏障、控制、依赖、可用性证据和未知项。",
      },
      "nuclear-event-operating-experience-analyst": {
        label: "核事件与运行经验分析师",
        description: "重建事件时间线、受挑战的安全功能、通知、运行经验和行动证据。",
      },
      "nuclear-operations-safety-review-owner": {
        label: "核设施运营安全审查负责人",
        description: "整合三个独立证据分支，并将每项核安全决定交由持证和合格机构处理。",
      },
    },
    workflows: {
      "nuclear-facility-operations-safety-review": {
        label: "核设施运营安全审查",
        description: "三个独立的配置、屏障和事件分支汇聚为边界明确的合格人员审查资料包。",
        nodes: {
          "nuclear-configuration-design-basis-analyst": "核对设计要求、实体配置、受控文件、变更和工作证据。",
          "nuclear-defence-in-depth-barrier-analyst": "梳理所提供的安全功能、SSC、防御层级、屏障、控制、依赖和证据。",
          "nuclear-event-operating-experience-analyst": "重建事件、受挑战的功能、通知、纠正措施和运行经验。",
          "nuclear-operations-safety-review-owner": "整合所有分支，保留矛盾和未知项，并转交持证机构决定。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

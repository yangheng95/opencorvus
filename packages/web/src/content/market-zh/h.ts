import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/hazardous-waste-compliance-operations": {
    label: "危险废物合规运营",
    description:
      "开展受来源约束的废物流判定、产生者与暂存证据审查以及联单到最终处置的核对，但不具备法律、操作、运输或处置权限。",
    selectorSummary: "用于证据受控的危险废物合规运营。",
    agents: {
      "hazardous-waste-stream-determination-analyst": {
        label: "危险废物流判定分析师",
        description: "追踪产生流程、物质身份、采样、分析、流程知识和受来源约束的判定证据。",
      },
      "generator-accumulation-compliance-analyst": {
        label: "产生者与暂存合规分析师",
        description: "核对场址与月份产生量、类别证据、暂存单元身份、检查、培训和应急记录。",
      },
      "hazardous-waste-manifest-disposition-analyst": {
        label: "危险废物联单与处置分析师",
        description: "核对联单行、相关方、签名、修订、差异、异常证据、接收和最终处置记录。",
      },
      "hazardous-waste-compliance-operations-review-owner": {
        label: "危险废物合规运营审查负责人",
        description: "整合判定、产生者与暂存以及联单与处置证据，同时保留合格人员和监管机构的权限。",
      },
    },
    workflows: {
      "hazardous-waste-compliance-operations-review": {
        label: "危险废物合规运营审查",
        description: "三个独立危险废物证据分支汇聚为一次受控审查。",
        nodes: {
          "hazardous-waste-stream-determination-analyst": "追踪流程、物质、采样、分析和判定证据。",
          "generator-accumulation-compliance-analyst": "核对场址或月份数量、类别依据和暂存控制。",
          "hazardous-waste-manifest-disposition-analyst": "核对联单与处置链证据。",
          "hazardous-waste-compliance-operations-review-owner":
            "在不具备法律、签字、操作、运输、处理或处置权限的前提下整合所有分支。",
        },
      },
    },
  },
  "builtin/healthcare-operations": {
    label: "医疗服务运营",
    description: "将去标识化的服务流程、容量、可及性、安全与隐私分析整合为责任明确的运营改进资料包。",
    selectorSummary: "用于边界明确的医疗服务运营改进分析。",
    agents: {
      "healthcare-service-flow-analyst": {
        label: "服务流程分析师",
        description: "梳理去标识化的服务流程、交接、队列和瓶颈。",
      },
      "healthcare-capacity-access-analyst": {
        label: "容量与可及性分析师",
        description: "检验需求、容量、可及性和公平性假设。",
      },
      "healthcare-safety-privacy-analyst": {
        label: "安全与隐私分析师",
        description: "梳理运营安全与隐私证据及缺口。",
      },
      "healthcare-operations-improvement-owner": {
        label: "运营改进负责人",
        description: "将证据整合为责任明确的改进登记册。",
      },
    },
    workflows: {
      "healthcare-operations-improvement-pack": {
        label: "医疗服务运营改进资料包",
        description: "三个独立运营分支汇聚为一份责任明确的登记册。",
        nodes: {
          "healthcare-service-flow-analyst": "梳理服务流程证据。",
          "healthcare-capacity-access-analyst": "梳理容量与可及性证据。",
          "healthcare-safety-privacy-analyst": "梳理安全与隐私证据。",
          "healthcare-operations-improvement-owner": "整合已完成的分支报告。",
        },
      },
    },
  },
  "builtin/hospitality-service-operations": {
    label: "酒店与接待服务运营",
    description: "将宾客旅程、收益与容量、人员、安全和服务补救证据整合为边界明确的酒店与接待运营计划。",
    selectorSummary: "用于有证据支持的酒店与接待服务运营规划。",
    agents: {
      "hospitality-guest-journey-analyst": {
        label: "宾客旅程分析师",
        description: "梳理从预订到离店的旅程、服务触点、投诉和补救证据。",
      },
      "hospitality-revenue-capacity-analyst": {
        label: "收益与容量分析师",
        description: "梳理需求、入住率、房价、库存、渠道和容量证据。",
      },
      "hospitality-workforce-safety-analyst": {
        label: "人员与安全分析师",
        description: "梳理人员配置、客房清洁、餐饮服务、维护、无障碍和安全约束。",
      },
      "hospitality-plan-owner": {
        label: "酒店与接待计划负责人",
        description: "将各分支整合为可回退的宾客服务运营计划。",
      },
    },
    workflows: {
      "hospitality-operations-plan": {
        label: "酒店与接待运营计划",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "hospitality-guest-journey-analyst": "梳理从预订到离店的旅程、服务触点、投诉和补救证据。",
          "hospitality-revenue-capacity-analyst": "梳理需求、入住率、房价、库存、渠道和容量证据。",
          "hospitality-workforce-safety-analyst": "梳理人员配置、客房清洁、餐饮服务、维护、无障碍和安全约束。",
          "hospitality-plan-owner": "将各分支整合为可回退的宾客服务运营计划。",
        },
      },
    },
  },
  "builtin/hr-operations": {
    label: "人力资源与组织运营",
    description:
      "将汇总的人员与人才流程证据转化为并行的人员分析和流程分析、经独立审计的运营计划，以及规范的人力资源交付物。",
    selectorSummary: "用于需要证据整理、并行组织分析、独立审查与运营计划的汇总人员和人才流程规划。",
    agents: {
      "human-resources-operations-planner": {
        label: "人力资源运营规划师",
        description: "定义组织问题、汇总数据边界、司法辖区、流程范围和停止条件。",
      },
      "human-resources-evidence-curator": {
        label: "人力资源证据整理员",
        description: "构建汇总的人员、政策、流程、基准和权限资料集。",
      },
      "workforce-analyst": {
        label: "人员分析师",
        description: "分析汇总的容量、结构、流动、管理跨度、招聘流程和人员风险。",
      },
      "people-process-analyst": {
        label: "人才流程分析师",
        description: "分析招聘、入职、绩效赋能、学习、政策和运营节奏。",
      },
      "organization-operations-synthesizer": {
        label: "组织运营综合分析师",
        description: "将人员与流程发现核对并整合为有序的汇总运营计划草稿。",
      },
      "human-resources-fact-checker": {
        label: "人力资源事实核查员",
        description: "独立审计运营计划草稿中的证据、隐私、权限、计算和法律边界。",
      },
      "human-resources-operating-plan-writer": {
        label: "人力资源运营计划撰写员",
        description: "解决审计问题并发布规范的人力资源与组织运营计划。",
      },
    },
    workflows: {
      "people-operations-plan": {
        label: "经审计的人才运营计划",
        description:
          "当 Task 提供带有司法辖区和时间边界的汇总人员与人才流程证据时使用：定义章程、整理资料集、并行分析人员和流程、综合并审计运营计划，然后发布。",
        nodes: {
          "human-resources-operations-planner": "发布 hr-operations/operating-charter。",
          "human-resources-evidence-curator": "发布 hr-operations/evidence-dossier。",
          "workforce-analyst": "发布 hr-operations/workforce-analysis。",
          "people-process-analyst": "发布 hr-operations/process-analysis。",
          "organization-operations-synthesizer": "发布 hr-operations/operating-plan-draft。",
          "human-resources-fact-checker": "发布 hr-operations/audit。",
          "human-resources-operating-plan-writer": "发布 hr-operations/operating-plan。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

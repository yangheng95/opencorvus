import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/oceanographic-observation-data-assurance": {
    label: "海洋观测数据保障",
    description:
      "核对海洋观测平台、仪器、部署、剖面与时间序列、校准、质量标志、坐标、变量、格式、元数据和跨平台验证证据，不发布数据、预报或航行结论。",
    selectorSummary: "适用于海洋观测数据质量、格式与验证证据的受控审查。",
    agents: {
      "ocean-observing-platform-instrument-metadata-analyst": {
        label: "海洋观测平台、仪器与元数据分析员",
        description: "冻结任务、平台、站点、航次、部署、仪器、校准、参数和采样身份。",
      },
      "oceanographic-profile-timeseries-quality-control-analyst": {
        label: "海洋剖面与时间序列质量控制分析员",
        description: "核对原始、调整和派生层、剖面方向、采样、缺测及项目批准的质量测试。",
      },
      "ocean-data-coordinate-format-provenance-analyst": {
        label: "海洋数据坐标、格式与溯源分析员",
        description: "核对时间、经纬度、压力深度、变量、单位、维度、坐标和数据格式元数据。",
      },
      "oceanographic-cross-platform-validation-analyst": {
        label: "海洋观测跨平台验证分析员",
        description: "核对时空垂向配对、插值、分母、不确定性和代表性误差，不指定真值。",
      },
      "oceanographic-observation-data-assurance-review-owner": {
        label: "海洋观测数据保障审查负责人",
        description: "整合四条观测数据证据分支并路由至海洋学、计量和数据管理负责人。",
      },
    },
    workflows: {
      "oceanographic-observation-data-assurance-review": {
        label: "海洋观测数据保障审查",
        description: "四条独立的海洋观测数据证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "ocean-observing-platform-instrument-metadata-analyst": "冻结任务、平台、部署、仪器、校准、参数和采样身份。",
          "oceanographic-profile-timeseries-quality-control-analyst":
            "核对原始、调整和派生数据、剖面、时间序列和质量标志。",
          "ocean-data-coordinate-format-provenance-analyst":
            "核对时间、空间、压力深度、变量、维度、坐标、格式与元数据。",
          "oceanographic-cross-platform-validation-analyst": "核对跨平台配对、插值、分母、不确定性和代表性误差。",
          "oceanographic-observation-data-assurance-review-owner":
            "整合全部证据，同时保留标志覆盖、数据发布、预报和安全权限。",
        },
      },
    },
  },
  "builtin/office-delivery": {
    label: "Office 交付",
    description: "通过并行的内容与格式规划、显式组装和渲染质量审查，开发有来源支持的 Office 交付物。",
    selectorSummary: "用于需要可追溯内容和视觉验收的可编辑文档、电子表格、演示文稿、PDF 或配套 Office 资料包。",
    agents: {
      "office-source-analyst": {
        label: "Office 来源分析师",
        description: "构建注明日期的来源、主张、计算、引用、术语和缺失输入模型。",
      },
      "office-delivery-planner": {
        label: "Office 交付规划师",
        description: "发布来源边界、文档结构、格式系统、worker 分区和验收分配。",
      },
      "office-delivery-builder": {
        label: "Office 交付构建员",
        description: "将内容模型与格式计划整合为可编辑交付物及其规范导出文件。",
      },
    },
    workflows: {
      "planned-office-delivery": {
        label: "经验证的 Office 交付",
        description: "并行分析来源和设计格式，在可编辑构建中整合二者，再审查渲染结果。",
        nodes: {
          "office-delivery-planner": "发布来源边界、格式系统、worker 分区和验收分配。",
          "office-source-analyst": "独立验证计划中的来源、数据与计算。",
          "office-delivery-builder": "依据计划构建、渲染并人工检查可编辑交付物和规范导出。",
        },
      },
    },
  },
  "builtin/omnichannel-distribution": {
    label: "全渠道分发",
    description: "开展当前渠道研究、考虑权利的适配、衡量规划、准备度审查，并形成规范的已准备但未发布交付包。",
    selectorSummary: "用于准备并验证渠道专用交付包，但不向外部发布。",
    agents: {
      "distribution-brief-planner": {
        label: "分发简报规划师",
        description: "定义已接受的营销活动来源、目标和约束。",
      },
      "channel-spec-researcher": {
        label: "渠道规范研究员",
        description: "构建注明日期的第一方渠道规范资料集。",
      },
      "rights-compliance-analyst": {
        label: "权利与合规分析师",
        description: "归类主张、披露、权利和审批义务。",
      },
      "channel-adaptation-producer": {
        label: "渠道适配制作员",
        description: "产出完整的渠道专用内容包。",
      },
      "distribution-measurement-planner": {
        label: "分发衡量规划师",
        description: "定义渠道衡量与归因契约。",
      },
      "distribution-plan-synthesizer": {
        label: "分发计划综合分析师",
        description: "将适配与衡量工作整合为一份待执行的分发计划。",
      },
      "distribution-readiness-reviewer": {
        label: "分发准备度审查员",
        description: "独立审查唯一的整合计划前序项。",
      },
      "omnichannel-delivery-owner": {
        label: "全渠道交付负责人",
        description: "发布规范的已准备但未发布交付包。",
      },
    },
    workflows: {
      "omnichannel-delivery-pack": {
        label: "全渠道交付包",
        description:
          "当 Task 提供一项已接受的源营销活动、目标、受众和至少两个指定渠道时使用；准备并验证渠道交付包，但不向外部发布。",
        nodes: {
          "distribution-brief-planner": "发布边界明确的分发简报。",
          "channel-spec-researcher": "发布当前渠道规范。",
          "rights-compliance-analyst": "发布权利与合规分析。",
          "channel-adaptation-producer": "发布渠道专用内容适配。",
          "distribution-measurement-planner": "发布渠道衡量与归因计划。",
          "distribution-plan-synthesizer": "将两个制作分支整合为一份分发计划。",
          "distribution-readiness-reviewer": "独立审查唯一的整合计划前序项。",
          "omnichannel-delivery-owner": "发布规范的已准备但未发布交付包。",
        },
      },
    },
  },
  "builtin/one-person-company-operating-system": {
    label: "一人公司运营系统",
    description:
      "面向业主自营公司的商业级运营证据系统，整合产品与需求、收入与义务、交付容量和自动化治理，但不执行外部操作。",
    selectorSummary: "针对整家业主自营公司运行一次以证据为基础的运营审查。",
    agents: {
      "opc-strategy-offer-demand-analyst": {
        label: "OPC 战略、产品与需求分析师",
        description: "核对公司阶段、客户与渠道证据、产品版本、需求信号、实验和机会成本。",
      },
      "opc-revenue-finance-obligation-analyst": {
        label: "OPC 收入、财务与义务分析师",
        description: "核对受来源约束的收入、付款、退款、应收款、成本、现金和义务证据，但不具备会计或税务权限。",
      },
      "opc-delivery-customer-capacity-analyst": {
        label: "OPC 交付、客户与容量分析师",
        description: "跨业务模式核对履约、客户状态、支持负载、可用容量、承诺和恢复证据。",
      },
      "opc-automation-governance-resilience-analyst": {
        label: "OPC 自动化、治理与韧性分析师",
        description: "审计数据源、批准类别、secret 引用、workflow 幂等性、外部影响、可观测性和连续性证据。",
      },
      "one-person-company-operating-system-review-owner": {
        label: "OPC 运营审查负责人",
        description: "将四个独立运营分支整合为一份受证据约束的决策资料包，同时保留业主和专业审批权。",
      },
    },
    workflows: {
      "one-person-company-operating-review": {
        label: "一人公司运营审查",
        description: "四个独立运营证据分支并发运行，并一次性汇聚为公司级决策资料包。",
        nodes: {
          "opc-strategy-offer-demand-analyst": "产出产品、渠道、需求和实验组合。",
          "opc-revenue-finance-obligation-analyst": "产出已核对的收入、现金、成本和义务证据台账。",
          "opc-delivery-customer-capacity-analyst": "产出交付、客户状态、支持和容量证据。",
          "opc-automation-governance-resilience-analyst": "产出 workflow、批准、secret 引用、可观测性和韧性证据。",
          "one-person-company-operating-system-review-owner": "将四个分支整合为一份按优先级排序、边界明确的运营审查。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

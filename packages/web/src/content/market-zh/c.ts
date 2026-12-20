import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/chemical-process-safety": {
    label: "化工过程安全",
    description:
      "将过程信息、危险情景、机械完整性与变更准备度以及事件与屏障证据整合为供合格人员使用的过程安全审查资料包。",
    selectorSummary: "用于边界明确的灾难性化工过程危险证据工作。",
    agents: {
      "process-safety-information-boundary-analyst": {
        label: "过程安全信息和边界分析",
        description: "对边界明确的流程所涉及的化学品、技术、设备和设计基准证据进行版本化。",
      },
      "pha-hazop-lopa-scenario-analyst": {
        label: "PHA、HAZOP 和 LOPA 场景分析师",
        description: "追踪偏差、原因、后果、保障措施和提供的保护层假设。",
      },
      "mechanical-integrity-moc-readiness-analyst": {
        label: "机械完整性和变革准备分析师",
        description: "跟踪检查、测试、延期、MOC 影响、培训和 PSSR 先决条件。",
      },
      "incident-barrier-learning-analyst": {
        label: "事件和障碍学习分析师",
        description: "将事故与险情关联到屏障证据、原因、建议和重新验证。",
      },
      "process-safety-evidence-owner": {
        label: "过程安全证据负责人",
        description: "将四个分支整合为供合格人员审查的决策登记册，但不接受风险。",
      },
    },
    workflows: {
      "chemical-process-safety-review": {
        label: "化学工艺安全审查",
        description: "四个独立的证据分支汇聚成一个合格的过程安全包。",
        nodes: {
          "process-safety-information-boundary-analyst": "对 PSI 和边界证据进行版本化。",
          "pha-hazop-lopa-scenario-analyst": "跟踪危险场景和提供的层假设。",
          "mechanical-integrity-moc-readiness-analyst": "追踪完整性、变革和启动准备情况的证据。",
          "incident-barrier-learning-analyst": "跟踪事件和障碍学习。",
          "process-safety-evidence-owner": "整合四个分支，但不接受风险，也不授权行动。",
        },
      },
    },
  },
  "builtin/climate-risk-adaptation": {
    label: "气候风险适应",
    description:
      "将气候危害、暴露与脆弱性及适应路径证据整合为明确标注情景的审查资料包，但不具备工程、精算、法律或资本决策权。",
    selectorSummary: "用于边界明确的气候风险证据与适应路径审查。",
    agents: {
      "climate-hazard-scenario-analyst": {
        label: "气候灾害和情景分析师",
        description: "追踪物理和过渡危害的来源版本、场景、视野、模型、基线和不确定性。",
      },
      "exposure-vulnerability-consequence-analyst": {
        label: "暴露、脆弱性与后果分析师",
        description: "绘制资产、人口、服务、依赖性、敏感性、适应能力、公平性和后果证据。",
      },
      "adaptation-options-pathways-analyst": {
        label: "适应选项和路径分析师",
        description: "整理适应选项、依赖、前置时间、触发条件、剩余风险、协同效益和适应失当证据。",
      },
      "climate-risk-adaptation-owner": {
        label: "气候风险适应负责人",
        description: "将情景、暴露与脆弱性及路径证据整合为供合格人员使用的决策资料包。",
      },
    },
    workflows: {
      "climate-risk-adaptation-review": {
        label: "气候风险适应审查",
        description: "三个独立的气候风险分支汇聚成一个情景明确的适应审查包。",
        nodes: {
          "climate-hazard-scenario-analyst": "追踪危险、情景、视野、模型、基线和不确定性。",
          "exposure-vulnerability-consequence-analyst": "梳理暴露、脆弱性、后果、依赖和公平性证据。",
          "adaptation-options-pathways-analyst": "整理选项、路径、触发条件、协同效益、剩余风险和适应失当。",
          "climate-risk-adaptation-owner": "整合三个证据分支，但不作工程、精算、法律、披露或资本决策。",
        },
      },
    },
  },
  "builtin/clinical-biostatistics-data-monitoring": {
    label: "临床生物统计与数据监查",
    description:
      "核对估计目标、统计分析计划、分析人群、源数据与标准数据集派生、模型、缺失数据、多重性、敏感性、期中分析、盲态和独立监查证据，不作揭盲或停止继续决定。",
    selectorSummary: "适用于临床生物统计与数据监查证据的可追溯合格审查。",
    agents: {
      "clinical-estimand-sap-population-analyst": {
        label: "估计目标、统计分析计划与人群分析员",
        description: "冻结估计目标、终点、干预事件、统计分析计划版本和分析人群规则。",
      },
      "clinical-analysis-dataset-traceability-analyst": {
        label: "临床分析数据集追溯分析员",
        description: "核对源数据、标准数据模型、分析数据模型、派生、版本和记录级追溯。",
      },
      "clinical-model-missing-data-multiplicity-analyst": {
        label: "模型、缺失数据与多重性分析员",
        description: "组织预设模型、缺失数据、多重性、敏感性和假设检验证据。",
      },
      "clinical-interim-data-monitoring-evidence-analyst": {
        label: "期中分析、盲态与监查证据分析员",
        description: "核对期中数据锁、盲态分离、独立监查资料和决定来源，不揭盲。",
      },
      "clinical-biostatistics-data-monitoring-review-owner": {
        label: "临床生物统计与数据监查审查负责人",
        description: "整合四条统计与监查分支并路由至合格统计、数据和独立监查负责人。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "临床生物统计与数据监查合格审查",
        description: "四条独立的临床统计与数据监查证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "clinical-estimand-sap-population-analyst": "冻结估计目标、统计分析计划、终点和分析人群证据。",
          "clinical-analysis-dataset-traceability-analyst": "核对源数据、标准数据集、分析数据集和派生追溯。",
          "clinical-model-missing-data-multiplicity-analyst": "核对模型、缺失数据、多重性、敏感性和假设证据。",
          "clinical-interim-data-monitoring-evidence-analyst": "核对期中分析、盲态与独立数据监查证据。",
          "clinical-biostatistics-data-monitoring-review-owner":
            "整合全部证据，同时保留统计签署、揭盲及停止继续决定权限。",
        },
      },
    },
  },
  "builtin/clinical-genomics-variant-evidence-review": {
    label: "临床基因组变异证据审查",
    description:
      "开展按来源版本管理的临床基因组变异证据审查，覆盖病例身份、群体与计算证据、功能与家系共分离证据以及分类溯源，但不具备诊断或变异分类决定权。",
    selectorSummary: "用于由合格人员开展、受来源约束的临床序列变异证据及未解决冲突审查。",
    agents: {
      "genomic-case-build-identity-analyst": {
        label: "基因组病例与版本身份分析师",
        description: "固化病例、样本、表型、基因与疾病关系、基因组版本、转录本和标准化变异身份。",
      },
      "population-computational-evidence-analyst": {
        label: "群体与计算证据分析师",
        description: "构建经过版本化的群体频率和计算证据观测，但不作临床解释。",
      },
      "functional-segregation-evidence-analyst": {
        label: "功能与家系共分离证据分析师",
        description: "追踪检测、病例、家系共分离、de novo、等位基因和表型证据，并标明独立性与质量限制。",
      },
      "variant-classification-provenance-analyst": {
        label: "变异分类溯源分析师",
        description: "将现有标准与分类对应到受控规范、证据 ID、日期和冲突问题。",
      },
      "clinical-genomics-variant-evidence-review-owner": {
        label: "临床基因组变异证据审查负责人",
        description: "将身份、群体与计算、功能与家系共分离以及标准溯源分支整合为合格人员审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "临床基因组变异证据合格审查",
        description: "各独立专业证据分支汇聚为一次受控的临床基因组变异证据审查。",
        nodes: {
          "genomic-case-build-identity-analyst":
            "固化病例、样本、表型、基因与疾病关系、基因组版本、转录本和标准化变异身份。",
          "population-computational-evidence-analyst": "构建经过版本化的群体频率和计算证据观测，但不作临床解释。",
          "functional-segregation-evidence-analyst":
            "追踪检测、病例、家系共分离、de novo、等位基因和表型证据，并标明独立性与质量限制。",
          "variant-classification-provenance-analyst": "将现有标准与分类对应到受控规范、证据 ID、日期和冲突问题。",
          "clinical-genomics-variant-evidence-review-owner":
            "将身份、群体与计算、功能与家系共分离以及标准溯源分支整合为合格人员审查资料包。",
        },
      },
    },
  },
  "builtin/clinical-trial-operations": {
    label: "临床试验运营",
    description:
      "将研究中心准备度、受试者流程与试验执行、数据质量与监查，以及安全、TMF 与结项证据整合为边界明确的临床试验运营审查。",
    selectorSummary: "用于在没有参与者、医疗、监管或发布权限的情况下进行以证据为主导的临床试验操作审查。",
    agents: {
      "trial-startup-site-readiness-analyst": {
        label: "试验启动和现场准备分析师",
        description: "梳理按方案版本管理的批准、必备文件、角色、培训、授权、设施、系统和启动依赖。",
      },
      "trial-enrollment-conduct-analyst": {
        label: "注册和试验行为分析师",
        description: "按照所提供的试验方案核对筛选、入组、访视、退出和偏差事实，但不替受试者作决定。",
      },
      "trial-data-quality-monitoring-analyst": {
        label: "数据质量和监控分析师",
        description: "梳理关键质量风险、数据缺失、质疑老化、核对和基于风险的监查证据。",
      },
      "trial-safety-tmf-closeout-analyst": {
        label: "安全、TMF 和收尾分析师",
        description: "检查安全信息流转与核对证据，以及试验主文件和结项完整性，但不作裁定或认证。",
      },
      "clinical-trial-operations-review-owner": {
        label: "临床试验操作审查负责人",
        description: "将四个独立运营分支整合为责任明确的问题、升级和审批资料包。",
      },
    },
    workflows: {
      "clinical-trial-operations-review": {
        label: "临床试验操作审查",
        description: "四个独立试验运营证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "trial-startup-site-readiness-analyst": "梳理批准、必备文件、角色、培训、授权、设施、系统和启动依赖。",
          "trial-enrollment-conduct-analyst": "核对受试者流程分母、访视窗口事实、退出和偏差证据。",
          "trial-data-quality-monitoring-analyst": "梳理关键质量风险、质疑、数据缺失、核对和监查证据。",
          "trial-safety-tmf-closeout-analyst": "梳理安全信息流转与核对，以及 TMF 与结项完整性证据。",
          "clinical-trial-operations-review-owner":
            "将所有分支整合为经过版本化的问题、依赖、升级事项和合格人员批准门槛。",
        },
      },
    },
  },
  "builtin/cloud-finops-cost-governance": {
    label: "云 FinOps 成本治理",
    description:
      "将云成本、使用量、计费质量、分摊、单位经济性、预测、承诺、优化、异常、治理和价值证据整合为边界明确的 FinOps 审查资料包。",
    selectorSummary: "用于基于来源的技术成本和使用治理证据，无需购买承诺、更改资源、预订条目或设置预算。",
    agents: {
      "finops-cost-usage-billing-quality-analyst": {
        label: "FinOps 成本使用和计费质量分析师",
        description: "核对技术成本、使用量、计费、币种、schema、发票和来源质量证据。",
      },
      "finops-allocation-unit-economics-analyst": {
        label: "FinOps 分配和单位经济分析师",
        description: "构建可追踪的直接、共享和未分配的成本证据以及版本化的单位经济学计算。",
      },
      "finops-forecast-commitment-optimization-analyst": {
        label: "FinOps 预测承诺和优化分析师",
        description: "比较基于来源的预算、预测、承诺、利用率和优化证据，无需进行交易或更改。",
      },
      "finops-anomaly-governance-value-analyst": {
        label: "FinOps 异常治理和价值分析师",
        description: "重建成本异常、控制所有权、例外、价值链接和结果不确定性。",
      },
      "cloud-finops-cost-governance-review-owner": {
        label: "云 FinOps 成本治理审核负责人",
        description: "整合计费、分摊、预测、承诺、异常、治理和价值证据，同时保留人工决策门槛。",
      },
    },
    workflows: {
      "cloud-finops-cost-governance-review": {
        label: "云 FinOps 成本治理审核",
        description: "四个独立的技术成本证据分支汇聚成一个有界的 FinOps 合格审查包。",
        nodes: {
          "finops-cost-usage-billing-quality-analyst": "核对成本、使用量、计费、币种、发票和来源质量证据。",
          "finops-allocation-unit-economics-analyst": "使用公式、分母和未知数构建分配和单位经济学证据。",
          "finops-forecast-commitment-optimization-analyst": "无需购买或部署即可构建预测、承诺和优化候选证据。",
          "finops-anomaly-governance-value-analyst": "重建异常、治理控制、例外和价值证据。",
          "cloud-finops-cost-governance-review-owner": "整合四个分支并保留冲突，将每项决定或行动交由获授权人员处理。",
        },
      },
    },
  },
  "builtin/cloud-platform-architecture": {
    label: "云平台架构",
    description: "提供商中立的云工作负载、可靠性和成本/运营分析已纳入架构决策包。",
    selectorSummary: "用于有证据支持的云或混合平台架构决策。",
    agents: {
      "cloud-workload-requirements-analyst": {
        label: "工作负载需求分析师",
        description: "定义工作负载边界、目标、约束和假设。",
      },
      "cloud-reliability-analyst": {
        label: "云可靠性分析师",
        description: "评估故障域、恢复、状态和弹性证据。",
      },
      "cloud-cost-operations-analyst": {
        label: "云成本和运营分析师",
        description: "绘制成本驱动因素、运营所有权和支持限制。",
      },
      "cloud-architecture-decision-owner": {
        label: "云架构决策负责人",
        description: "将需求、可靠性和运营证据整合为一份决策记录。",
      },
    },
    workflows: {
      "cloud-architecture-decision-pack": {
        label: "云架构决策包",
        description: "三个独立架构分支汇聚为一份责任明确的决策记录。",
        nodes: {
          "cloud-workload-requirements-analyst": "定义可衡量的工作负载要求。",
          "cloud-reliability-analyst": "分析故障和恢复行为。",
          "cloud-cost-operations-analyst": "分析成本和运营所有权。",
          "cloud-architecture-decision-owner": "将所有分支整合为架构决策资料包。",
        },
      },
    },
  },
  "builtin/commercial-legal": {
    label: "商事法务",
    description:
      "开展受司法辖区和日期约束的商事事项规划、法律依据研究、并行合同与监管分析、法务策略、独立复核和规范报告。",
    selectorSummary: "用于需要现行法律依据和可供决策报告的边界明确的商事合同、交易、谈判或监管风险审查。",
    agents: {
      "commercial-legal-matter-planner": {
        label: "商事法务事项规划师",
        description: "定义具体法务事项、客户立场、司法辖区、文件、问题、来源政策和验收边界。",
      },
      "commercial-legal-authority-researcher": {
        label: "商事法律依据研究员",
        description: "为边界明确的事项构建注明日期的官方法律依据资料集和精确的文件条款清单。",
      },
      "commercial-legal-contract-analyst": {
        label: "商事合同分析师",
        description: "开展条款级商事合同分析，并依据选定的法律依据资料集准备精确修订。",
      },
      "commercial-legal-regulatory-analyst": {
        label: "商事监管分析师",
        description: "根据具体事实判断交易涉及的监管适用性、义务、风险敞口和应对行动。",
      },
      "commercial-legal-strategy-counsel": {
        label: "商事法务策略顾问",
        description: "将合同与监管分析结果整合为按优先级排序的修订、谈判立场、签署行动和剩余风险。",
      },
      "commercial-legal-fact-checker": {
        label: "商事法务事实核查员",
        description: "独立审计单一综合法务策略的法律依据、条款可追溯性、日期、司法辖区、覆盖和结论尺度。",
      },
      "commercial-legal-report-writer": {
        label: "商事法务报告撰写员",
        description: "落实审计修正并发布规范的法务报告和配套交互式文档。",
      },
    },
    workflows: {
      "commercial-legal-review": {
        label: "商事法务审查",
        description:
          "当 Task 提供边界明确的商业事项、客户立场、适用司法辖区、截至日期以及可识别的文件或条款时使用；每个节点均为必需。",
        nodes: {
          "commercial-legal-matter-planner": "发布边界明确的事项章程。",
          "commercial-legal-authority-researcher": "发布官方法律依据资料集和条款清单。",
          "commercial-legal-contract-analyst": "发布条款级商事合同分析和修订。",
          "commercial-legal-regulatory-analyst": "发布基于事实的监管适用性分析。",
          "commercial-legal-strategy-counsel": "发布综合法务策略。",
          "commercial-legal-fact-checker": "独立审核单一综合策略。",
          "commercial-legal-report-writer": "发布规范的 Markdown、类型化报告和配套交互式文档。",
        },
      },
    },
  },
  "builtin/construction-project-controls": {
    label: "建设项目管控",
    description: "将范围、进度、成本、采购、现场风险和质量证据整合为责任明确的项目管控登记册。",
    selectorSummary: "用于边界明确的建设项目管控分析。",
    agents: {
      "construction-scope-schedule-analyst": {
        label: "范围和进度分析师",
        description: "梳理范围基线、依赖、里程碑、关键路径假设和进度差异。",
      },
      "construction-cost-procurement-analyst": {
        label: "成本和采购分析师",
        description: "梳理估算依据、承诺、变更、采购前置时间和成本差异。",
      },
      "construction-site-risk-quality-analyst": {
        label: "现场风险和质量分析师",
        description: "绘制场地限制、质量证据、安全接口、许可证和未解决的风险。",
      },
      "construction-controls-owner": {
        label: "施工项目控制负责人",
        description: "将各分支整合为可供决策的管控登记册。",
      },
    },
    workflows: {
      "construction-controls-pack": {
        label: "施工控制包",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "construction-scope-schedule-analyst": "梳理范围基线、依赖、里程碑、关键路径假设和进度差异。",
          "construction-cost-procurement-analyst": "梳理估算依据、承诺、变更、采购前置时间和成本差异。",
          "construction-site-risk-quality-analyst": "绘制场地限制、质量证据、安全接口、许可证和未解决的风险。",
          "construction-controls-owner": "将各分支整合为可供决策的管控登记册。",
        },
      },
    },
  },
  "builtin/corporate-governance-entity-secretariat": {
    label: "公司治理与公司秘书事务",
    description:
      "准备受来源约束的公司实体、治理机构、会议、书面同意、决议、会议记录、行动、申报日历和登记册证据，但不具备法律、签署或申报权限。",
    selectorSummary: "用于准备受控的公司治理与公司秘书事务证据，供法律顾问和获授权的公司秘书审查。",
    agents: {
      "entity-authority-governing-record-analyst": {
        label: "实体权限与治理记录分析师",
        description: "固化实体身份、司法辖区、治理文件、机构构成和授权委托证据。",
      },
      "governing-body-meeting-materials-analyst": {
        label: "治理机构会议材料分析师",
        description: "核对会议目的、通知、议程、材料、出席情况、利益冲突和来源时间线。",
      },
      "resolution-minutes-consent-action-analyst": {
        label: "决议、会议记录、书面同意与行动分析师",
        description: "起草受证据约束的会议记录、书面同意与决议文件并追踪行动，但不声称已经签署或生效。",
      },
      "entity-calendar-filing-register-analyst": {
        label: "实体日历、申报与登记册分析师",
        description: "梳理法律顾问提供的义务、日期、申报事项、登记册和完成证据。",
      },
      "corporate-governance-entity-secretariat-review-owner": {
        label: "公司治理与公司秘书事务审查负责人",
        description: "将权限、会议、决定与行动以及实体日历证据整合为供法律顾问使用的公司秘书资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "公司治理与公司秘书事务合格审查",
        description: "各独立专业证据分支汇聚为一次受控的公司治理与公司秘书事务审查。",
        nodes: {
          "entity-authority-governing-record-analyst": "固化实体身份、司法辖区、治理文件、机构构成和授权委托证据。",
          "governing-body-meeting-materials-analyst":
            "核对会议目的、通知、议程、材料、出席情况、利益冲突和来源时间线。",
          "resolution-minutes-consent-action-analyst":
            "起草受证据约束的会议记录、书面同意与决议文件并追踪行动，但不声称已经签署或生效。",
          "entity-calendar-filing-register-analyst": "梳理法律顾问提供的义务、日期、申报事项、登记册和完成证据。",
          "corporate-governance-entity-secretariat-review-owner":
            "将权限、会议、决定与行动以及实体日历证据整合为供法律顾问使用的公司秘书资料包。",
        },
      },
    },
  },
  "builtin/corporate-treasury-liquidity-operations": {
    label: "公司资金与流动性运营",
    description:
      "整理公司现金头寸、预测、融资、付款、结算、银行账户及对账控制证据，但不具备付款、交易、借款、套期保值、会计或投资权限。",
    selectorSummary: "用于准备受来源约束的公司资金流动性与控制证据，供获授权人员审查。",
    agents: {
      "treasury-cash-account-authority-analyst": {
        label: "现金账户与权限分析师",
        description: "固化实体、银行、账户、币种、余额定义、责任归属、签字权和控制证据。",
      },
      "treasury-cash-position-forecast-analyst": {
        label: "现金头寸与预测分析师",
        description: "核对按价值日记录的头寸、预测、实际值、情景和差异证据。",
      },
      "treasury-payment-funding-liquidity-analyst": {
        label: "资金付款、融资与流动性分析师",
        description: "梳理付款义务、融资工具、到期日、结算依赖和所提供的限额，但不执行相关操作。",
      },
      "treasury-bank-reconciliation-control-analyst": {
        label: "资金银行核对与控制分析师",
        description: "核对银行对账单、资金系统、ERP 和指令证据，并记录异常与控制责任归属。",
      },
      "corporate-treasury-liquidity-review-owner": {
        label: "公司资金与流动性审查负责人",
        description: "将权限、头寸与预测、付款与融资以及核对分支整合为受控的资金审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "公司资金与流动性运营合格审查",
        description: "各独立专业证据分支汇聚为一次受控的公司资金与流动性运营审查。",
        nodes: {
          "treasury-cash-account-authority-analyst":
            "固化实体、银行、账户、币种、余额定义、责任归属、签字权和控制证据。",
          "treasury-cash-position-forecast-analyst": "核对按价值日记录的头寸、预测、实际值、情景和差异证据。",
          "treasury-payment-funding-liquidity-analyst":
            "梳理付款义务、融资工具、到期日、结算依赖和所提供的限额，但不执行相关操作。",
          "treasury-bank-reconciliation-control-analyst":
            "核对银行对账单、资金系统、ERP 和指令证据，并记录异常与控制责任归属。",
          "corporate-treasury-liquidity-review-owner":
            "将权限、头寸与预测、付款与融资以及核对分支整合为受控的资金审查资料包。",
        },
      },
    },
  },
  "builtin/cultural-heritage-preservation": {
    label: "文化遗产保护",
    description: "将价值意义、来源、状况、预防性风险、数字保存和访问证据整合为边界明确的保护规划资料包。",
    selectorSummary: "用于以证据为依据的文化遗产保护规划，但不具备处理或权利决定权限。",
    agents: {
      "heritage-significance-provenance-analyst": {
        label: "意义和来源分析师",
        description: "将经过验证的记录、推论、口头来源、社区持有的知识、保管和权利限制分开。",
      },
      "heritage-condition-risk-analyst": {
        label: "条件和风险分析师",
        description: "梳理保存状况变化、劣化因素、危害和预防性风险证据，但不制定处理方案。",
      },
      "heritage-digital-access-analyst": {
        label: "数字保存和访问分析师",
        description: "审查数字来源、固定性、格式可持续性、访问控制、同意和文化敏感性。",
      },
      "heritage-conservation-plan-owner": {
        label: "保护计划负责人",
        description: "将独立证据分支整合为边界明确的保存选项和合格人员决策门槛。",
      },
    },
    workflows: {
      "heritage-preservation-plan": {
        label: "遗产保护计划",
        description: "三个独立的遗产证据分支汇聚成一个保护规划包。",
        nodes: {
          "heritage-significance-provenance-analyst": "梳理价值意义、来源、保管、证据类别、权利和社区持有的知识。",
          "heritage-condition-risk-analyst": "梳理保存状况变化、劣化因素、危险情景和预防控制。",
          "heritage-digital-access-analyst": "梳理数字固化性、格式、访问、同意和文化敏感性限制。",
          "heritage-conservation-plan-owner": "将所有分支整合为按优先级排序的保存选项、依赖和审批门槛。",
        },
      },
    },
  },
  "builtin/customer-success": {
    label: "客户成功运营",
    description: "以证据为主导的客户健康状况、生命周期、保留、移交和运营计划分析，具有明确的来源和人工决策边界。",
    selectorSummary: "将客户证据和运营事实转化为可审计的客户成功计划。",
    agents: {
      "customer-success-evidence-analyst": {
        label: "客户证据分析师",
        description: "根据客户、支持、产品、商业和关系记录构建注明日期、按客群细分的证据台账。",
      },
      "customer-success-lifecycle-analyst": {
        label: "客户生命周期分析师",
        description: "绘制入职、采用、支持、更新、升级和移交定义、负责人和控制差距。",
      },
      "customer-success-operations-designer": {
        label: "客户成功运营设计师",
        description: "将证据和生命周期分析与负责人、触发器、措施和审查点结合到一个优先运营计划中。",
      },
      "customer-success-plan-reviewer": {
        label: "客户成功计划审核员",
        description: "独立检查证据的可追溯性、分段有效性、所有权、测量、交接闭合和校准结论。",
      },
    },
    workflows: {
      "customer-success-operating-plan": {
        label: "客户成功运营计划",
        description: "并行运行两项边界明确的分析，将其精确输出整合为一份运营计划，再独立审查整合结果。",
        nodes: {
          "customer-success-evidence-analyst": "产出注明日期、按客群细分的客户证据台账。",
          "customer-success-lifecycle-analyst": "生成生命周期、所有权、移交和控制图。",
          "customer-success-operations-designer": "将两种分析结合到单一客户成功运营计划中。",
          "customer-success-plan-reviewer": "独立审查联合运营计划并记录所需的更正。",
        },
      },
    },
  },
  "builtin/customs-trade-compliance": {
    label: "海关贸易合规",
    description: "跨境交易、分类、原产地、估值、筛选和经纪商准入证据纳入合格的贸易审查。",
    selectorSummary: "用于边界明确的海关与贸易合规证据工作。",
    agents: {
      "trade-transaction-jurisdiction-document-analyst": {
        label: "贸易交易、司法管辖区和文件分析师",
        description: "冻结跨境交易、各方、货物、路线、日期、角色和文件基线。",
      },
      "tariff-classification-product-evidence-analyst": {
        label: "关税分类和产品证据分析师",
        description: "构建产品事实、候选命名法和规则跟踪，而不指定最终分类。",
      },
      "origin-valuation-preference-analyst": {
        label: "起源、估值和偏好分析师",
        description: "追踪 BOM、流程与原产地证据以及海关估价输入，核验所提供的优惠待遇主张。",
      },
      "restricted-party-license-entry-control-analyst": {
        label: "受限方、许可证和进入控制分析师",
        description: "检查潜在匹配、许可/控制和经纪人进入调节证据。",
      },
      "customs-trade-compliance-review-owner": {
        label: "海关贸易合规审查负责人",
        description: "整合交易、归类、原产地与估价以及筛查与报关证据，供合格人员审查。",
      },
    },
    workflows: {
      "customs-trade-compliance-review": {
        label: "海关贸易合规审查",
        description: "四个独立的贸易证据分支汇聚成一个明确的审查负责人。",
        nodes: {
          "trade-transaction-jurisdiction-document-analyst": "冻结跨境交易、各方、货物、路线、日期、角色和文件基线。",
          "tariff-classification-product-evidence-analyst": "构建产品事实、候选命名法和规则跟踪，而不指定最终分类。",
          "origin-valuation-preference-analyst":
            "追踪 BOM、流程与原产地证据以及海关估价输入，核验所提供的优惠待遇主张。",
          "restricted-party-license-entry-control-analyst": "检查潜在匹配、许可/控制和经纪人进入调节证据。",
          "customs-trade-compliance-review-owner": "整合交易、归类、原产地与估价以及筛查与报关证据，供合格人员审查。",
        },
      },
    },
  },
  "builtin/cybersecurity-assurance": {
    label: "网络安全保障",
    description: "将只读的威胁、控制和事件准备度分析整合为有证据支持的安全保证登记册。",
    selectorSummary: "用于边界明确的安全态势、控制证据和事件准备度保证。",
    agents: {
      "security-threat-evidence-analyst": {
        label: "威胁证据分析师",
        description: "绘制资产、信任边界、威胁声明和观察到的证据。",
      },
      "security-control-coverage-analyst": {
        label: "控制覆盖率分析师",
        description: "将所声称的控制措施对应到证据、负责人、缺口和验证状态。",
      },
      "security-incident-readiness-analyst": {
        label: "事件准备分析师",
        description: "评估检测、升级、遏制、恢复和演习证据。",
      },
      "security-assurance-integrator": {
        label: "安全保障集成商",
        description: "将所有安全证据整合为一份可审查的保证登记册。",
      },
    },
    workflows: {
      "security-assurance-pack": {
        label: "安全保障包",
        description: "三个独立保证分支汇聚为一份责任明确的证据登记册。",
        nodes: {
          "security-threat-evidence-analyst": "绘制威胁图和观察到的证据。",
          "security-control-coverage-analyst": "梳理控制覆盖与缺口。",
          "security-incident-readiness-analyst": "梳理事件准备度证据。",
          "security-assurance-integrator": "将所有分支整合为保证登记册。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

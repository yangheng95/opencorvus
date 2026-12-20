import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/patent-landscape-prior-art": {
    label: "专利格局与现有技术",
    description:
      "对发明特征、检索、专利族、著录信息和段落证据开展可复现审查，不提供可专利性、自由实施、侵权或法律权威判断。",
    selectorSummary: "适用于边界明确的专利检索、专利族规范化、专利格局及现有技术段落证据整理。",
    agents: {
      "invention-claim-concept-decomposer": {
        label: "发明权利要求概念拆解员",
        description: "构建经授权的技术特征与检索概念表，不进行权利要求解释或法律结论判断。",
      },
      "patent-search-family-bibliography-analyst": {
        label: "专利检索、专利族与著录信息分析员",
        description: "执行可复现的检索计划，并区分文献、专利族、优先权、公开及登记事件证据。",
      },
      "prior-art-claim-evidence-landscape-analyst": {
        label: "现有技术权利要求证据与格局分析员",
        description: "将技术要素映射到准确段落，并形成边界明确的描述性格局摘要。",
      },
      "patent-landscape-prior-art-owner": {
        label: "专利格局与现有技术负责人",
        description: "整合特征、检索、专利族和段落证据，形成可供律师审查的技术资料包。",
      },
    },
    workflows: {
      "patent-landscape-prior-art-review": {
        label: "专利格局与现有技术审查",
        description: "三条独立的专利技术证据分支汇聚成一份供合格人员审查的资料包。",
        nodes: {
          "invention-claim-concept-decomposer": "将经授权的披露内容拆解为中性的技术特征和检索概念。",
          "patent-search-family-bibliography-analyst": "记录检索过程，并规范化专利族、优先权、公开及著录信息证据。",
          "prior-art-claim-evidence-landscape-analyst": "将要素映射到原文段落，并形成边界明确的描述性格局证据。",
          "patent-landscape-prior-art-owner":
            "整合所有分支，但不提供可专利性、自由实施、侵权、撰写、申请或法律权威判断。",
        },
      },
    },
  },
  "builtin/payments-fraud-risk-operations": {
    label: "支付欺诈风险运营",
    description: "将交易、认证、商户群组、欺诈信号、争议、拒付和控制证据汇总成边界明确的支付风险审查资料包。",
    selectorSummary: "适用于有来源依据的支付欺诈与争议证据整理，不具备交易、账户、商户、反洗钱或裁决权限。",
    agents: {
      "payment-transaction-authentication-analyst": {
        label: "支付交易与认证分析员",
        description: "重建支付事件生命周期及交易、认证、设备、账户和模型证据。",
      },
      "payment-merchant-monitoring-analyst": {
        label: "商户欺诈监控分析员",
        description: "构建可比商户群组，并整理基于正确分母的欺诈、争议、退款、拒绝和关联证据。",
      },
      "payment-dispute-evidence-analyst": {
        label: "支付争议证据分析员",
        description: "核对争议与拒付原因、规则版本、期限、交易、认证、交付、退款和沟通证据。",
      },
      "payments-fraud-risk-review-owner": {
        label: "支付欺诈风险审查负责人",
        description: "整合独立的交易、商户和争议证据，同时保留人工决策关口。",
      },
    },
    workflows: {
      "payments-fraud-risk-review": {
        label: "支付欺诈风险审查",
        description: "三条独立的支付证据分支汇聚成一份边界明确的欺诈风险审查资料包。",
        nodes: {
          "payment-transaction-authentication-analyst": "重建交易生命周期及认证、信号、标签和模型证据。",
          "payment-merchant-monitoring-analyst": "构建可比商户群组、比率、趋势、关联证据和未知项。",
          "payment-dispute-evidence-analyst": "构建带规则版本的争议与拒付证据时间线，不进行裁决。",
          "payments-fraud-risk-review-owner": "整合所有分支，保留冲突，并将每项操作交由获授权人员处理。",
        },
      },
    },
  },
  "builtin/petroleum-well-integrity-operations": {
    label: "油气井完整性运营",
    description: "汇总井设计依据、屏障、钻完井验证、生产监测和干预证据，供合格人员审查。",
    selectorSummary: "适用于边界明确的油气井完整性运营证据整理。",
    agents: {
      "well-basis-design-envelope-analyst": {
        label: "井基础与设计包络分析员",
        description: "冻结井标识、生命周期状态、示意图、地层、压力与温度依据、载荷、流体、材料及获授权运行包络。",
      },
      "drilling-completion-barrier-verification-analyst": {
        label: "钻完井屏障验证分析员",
        description: "将钻完井作业证据追溯至主次屏障包络和井屏障单元。",
      },
      "production-well-integrity-surveillance-analyst": {
        label: "生产井完整性监测分析员",
        description: "整理运行包络、环空压力、腐蚀、泄漏、阀门和完整性监测证据。",
      },
      "well-intervention-change-anomaly-analyst": {
        label: "井干预、变更与异常分析员",
        description: "追踪贯穿井全生命周期的干预、修复、配置变更、异常和补救证据。",
      },
      "petroleum-well-integrity-evidence-owner": {
        label: "油气井完整性证据负责人",
        description: "整合设计依据、屏障、监测和干预证据，供合格的井完整性审查。",
      },
    },
    workflows: {
      "petroleum-well-integrity-review": {
        label: "油气井完整性审查",
        description: "四条独立证据分支汇聚至一名明确的井完整性证据负责人。",
        nodes: {
          "well-basis-design-envelope-analyst":
            "冻结井标识、生命周期状态、示意图、地层、压力与温度依据、载荷、流体、材料及获授权运行包络。",
          "drilling-completion-barrier-verification-analyst": "将钻完井作业证据追溯至主次屏障包络和井屏障单元。",
          "production-well-integrity-surveillance-analyst":
            "整理运行包络、环空压力、腐蚀、泄漏、阀门和完整性监测证据。",
          "well-intervention-change-anomaly-analyst": "追踪贯穿井全生命周期的干预、修复、配置变更、异常和补救证据。",
          "petroleum-well-integrity-evidence-owner": "整合设计依据、屏障、监测和干预证据，供合格的井完整性审查。",
        },
      },
    },
  },
  "builtin/pharmacovigilance-drug-safety": {
    label: "药物警戒与用药安全",
    description:
      "汇总有证据边界的个例质量、汇总信号和风险计划追踪审查，供合格的药物警戒评估，不具备医疗、报告或监管权限。",
    selectorSummary: "适用于边界明确的药物警戒个例、汇总信号和风险管理证据审查。",
    agents: {
      "pv-case-intake-quality-analyst": {
        label: "药物警戒个例受理质量分析员",
        description: "建立受来源约束的个例、随访、重复和数据质量台账，不作个例判断。",
      },
      "pv-aggregate-signal-analyst": {
        label: "药物警戒汇总信号分析员",
        description: "计算可审计的描述性不成比例分析并记录局限，不宣告信号或发生率。",
      },
      "pv-risk-management-compliance-trace-analyst": {
        label: "药物警戒风险管理合规追踪分析员",
        description: "追踪参考安全信息、风险计划、信号阶段、行动和负责审查的证据。",
      },
      "pharmacovigilance-safety-review-owner": {
        label: "药物警戒安全审查负责人",
        description: "将个例、汇总和风险追踪分支整合成合格审查资料包，同时保留未决事项。",
      },
    },
    workflows: {
      "pharmacovigilance-drug-safety-review": {
        label: "药物警戒与用药安全审查",
        description: "三条独立证据分支汇聚成一份受控的安全审查资料包。",
        nodes: {
          "pv-case-intake-quality-analyst": "审计个例来源、版本、随访、重复和完整性证据。",
          "pv-aggregate-signal-analyst": "生成描述性汇总信号指标及其局限。",
          "pv-risk-management-compliance-trace-analyst": "追踪参考安全信息、风险计划、信号阶段、行动和合格负责人。",
          "pharmacovigilance-safety-review-owner": "整合所有分支，不具备医疗、个例处理、提交或监管权限。",
        },
      },
    },
  },
  "builtin/pipeline-integrity-management": {
    label: "管道完整性管理",
    description:
      "整理受来源约束的受监管管段、威胁、评估、异常、开挖、修复和变更证据，供合格人员审查，不具备运营或监管权限。",
    selectorSummary: "适用于受监管管道的完整性证据整理和合格审查准备。",
    agents: {
      "pipeline-segment-configuration-regulatory-basis-analyst": {
        label: "管段配置与监管依据分析员",
        description: "冻结管段标识、线路与里程、配置、后果区与类别指定，以及适用的监管与运营方依据。",
      },
      "pipeline-threat-data-integration-analyst": {
        label: "管道威胁数据整合分析员",
        description: "整合运营方定义的威胁与状态证据，以及覆盖范围、质量、缺口、反证和相互作用。",
      },
      "pipeline-assessment-anomaly-remediation-analyst": {
        label: "管道评估、异常与补救分析员",
        description: "追踪评估作业、指示与异常、对齐、开挖、修复、补救和变更管理证据。",
      },
      "pipeline-integrity-management-review-owner": {
        label: "管道完整性管理审查负责人",
        description: "整合管段、威胁、评估、异常、补救和变更证据，同时保留工程与监管决策。",
      },
    },
    workflows: {
      "pipeline-integrity-management-review": {
        label: "管道完整性管理审查",
        description: "三条独立的受监管管道证据分支汇聚成一项受控的完整性审查。",
        nodes: {
          "pipeline-segment-configuration-regulatory-basis-analyst": "冻结管段、配置、空间参考和适用依据。",
          "pipeline-threat-data-integration-analyst": "整合受来源约束的运营方威胁与状态证据。",
          "pipeline-assessment-anomaly-remediation-analyst": "追踪评估、异常关联、开挖、修复和变更。",
          "pipeline-integrity-management-review-owner": "整合所有分支，不具备运营、工程、应急、现场作业或监管权限。",
        },
      },
    },
  },
  "builtin/power-grid-protection-reliability-assurance": {
    label: "电网保护与可靠性保障",
    description:
      "核对网络拓扑、保护分区、装置与整定、故障研究、继电保护协调、跳闸链路、扰动、误动、停电和可靠性口径证据，不修改电网或批准运行决定。",
    selectorSummary: "适用于电网保护、扰动事件和可靠性证据的工程审查。",
    agents: {
      "power-grid-protection-zone-device-configuration-analyst": {
        label: "电网保护分区、装置与配置分析员",
        description: "冻结网络、保护分区、互感器、断路器、继电器、固件、整定组和配置身份。",
      },
      "power-grid-fault-study-relay-coordination-analyst": {
        label: "电网故障研究与继电保护协调分析员",
        description: "核对故障研究、基准、单位、工况、整定、清除时间、延迟和协调证据。",
      },
      "power-grid-disturbance-misoperation-event-analyst": {
        label: "电网扰动、误动与事件分析员",
        description: "对齐时源、录波、继电器目标、断路器、通信和事件序列，不认定根因。",
      },
      "power-grid-reliability-outage-data-analyst": {
        label: "电网可靠性与停电数据分析员",
        description: "核对停电事件、客户或电量分母、分类规则、排除项和可靠性指标来源。",
      },
      "power-grid-protection-reliability-assurance-review-owner": {
        label: "电网保护与可靠性保障审查负责人",
        description: "整合四条保护与可靠性证据分支并路由至保护、运行和监管负责人。",
      },
    },
    workflows: {
      "power-grid-protection-reliability-assurance-review": {
        label: "电网保护与可靠性保障审查",
        description: "四条独立的电网保护与可靠性证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "power-grid-protection-zone-device-configuration-analyst":
            "冻结网络、保护分区、装置、固件、整定组和配置证据。",
          "power-grid-fault-study-relay-coordination-analyst": "核对故障研究、整定、断路器清除、通信延迟和协调证据。",
          "power-grid-disturbance-misoperation-event-analyst": "对齐扰动、录波、继电器、断路器、通信和事件证据。",
          "power-grid-reliability-outage-data-analyst": "核对停电、分母、分类、排除规则和可靠性指标证据。",
          "power-grid-protection-reliability-assurance-review-owner":
            "整合全部证据，同时保留整定、切换、误动认定和运行权限。",
        },
      },
    },
  },
  "builtin/privacy-data-protection-operations": {
    label: "隐私与数据保护运营",
    description: "开展有证据边界的数据清单、隐私影响、数据主体请求、保留与删除以及事件审查，不具备法律或生产系统权限。",
    selectorSummary: "适用于受来源约束的隐私与数据保护运营证据。",
    agents: {
      "personal-data-inventory-flow-analyst": {
        label: "个人数据清单与流转分析员",
        description: "映射受来源约束的处理活动、系统、数据类别、接收方、传输、角色和保留来源，不决定合法性依据。",
      },
      "privacy-impact-assessment-analyst": {
        label: "隐私影响评估分析员",
        description: "梳理处理活动、必要性、比例原则、权利与自由风险、措施和剩余不确定性证据，不接受风险。",
      },
      "data-subject-request-retention-analyst": {
        label: "数据主体请求与保留分析员",
        description: "追踪获授权的请求受理、证据检索、保留与删除规则、保全冲突和审查问题，不执行生产操作或答复。",
      },
      "personal-data-incident-evidence-analyst": {
        label: "个人数据事件证据分析员",
        description: "重建个人数据事件事实、时间线、受影响数据范围、影响和补救证据，不判断是否构成泄露或是否通知。",
      },
      "privacy-data-protection-review-owner": {
        label: "隐私与数据保护审查负责人",
        description: "将清单、评估、请求与保留以及事件分支整合成合格审查资料包，不作法律或运营决策。",
      },
    },
    workflows: {
      "privacy-data-protection-operations-review": {
        label: "隐私与数据保护运营审查",
        description: "四条独立的隐私证据分支汇聚成一份合格审查资料包。",
        nodes: {
          "personal-data-inventory-flow-analyst": "映射获授权的处理清单与数据流。",
          "privacy-impact-assessment-analyst": "梳理隐私影响与风险措施证据。",
          "data-subject-request-retention-analyst": "追踪请求、来源检索、保留、删除和保全冲突。",
          "personal-data-incident-evidence-analyst": "重建个人数据事件事实和证据。",
          "privacy-data-protection-review-owner": "整合所有分支，不具备法律、生产、披露、删除、遏制或通知权限。",
        },
      },
    },
  },
  "builtin/procurement-vendor": {
    label: "采购与供应商决策",
    description: "并行开展商业比较、有来源依据的供应商尽调和审批证据审查，形成由人员负责的采购决策资料包。",
    selectorSummary: "适用于比较供应商、调查供应商风险并准备可审查的审批记录，不执行采购或审批。",
    agents: {
      "procurement-commercial-analyst": {
        label: "采购商业分析员",
        description: "构建客观、规范化的商业与能力比较，并进行敏感性分析。",
      },
      "procurement-diligence-analyst": {
        label: "供应商尽调分析员",
        description: "调查供应商身份、韧性、安全、财务、法律和集中度证据，不把声明当作核实结果。",
      },
      "procurement-governance-reviewer": {
        label: "采购治理审查员",
        description: "映射证据、冲突、例外和具名审批权限，不伪造审批。",
      },
      "procurement-decision-integrator": {
        label: "采购决策整合员",
        description: "将商业、尽调和治理证据整合成有条件、可审查的决策资料包。",
      },
    },
    workflows: {
      "vendor-decision-pack": {
        label: "供应商决策资料包",
        description: "并行开展独立的商业、尽调和审批证据审查，再汇总成由人员负责的供应商决策资料包。",
        nodes: {
          "procurement-commercial-analyst": "发布规范化的商业与能力比较。",
          "procurement-diligence-analyst": "发布有来源依据的供应商尽调档案。",
          "procurement-governance-reviewer": "发布审批证据与权限矩阵。",
          "procurement-decision-integrator": "将三项独立审查整合成最终决策资料包。",
        },
      },
    },
  },
  "builtin/product-management": {
    label: "产品管理",
    description: "界定产品决策，并行调查客户证据和解决方案选项，再将两者整合成有负责人且可验证的决策简报。",
    selectorSummary: "适用于需要明确证据和验证的产品发现、优先级、需求、路线图选择、实验和决策简报。",
    agents: {
      "product-problem-framer": {
        label: "产品问题界定员",
        description: "定义决策负责人、目标用户、问题、成果、约束、指标、非目标和待解问题。",
      },
      "product-customer-evidence-analyst": {
        label: "产品客户证据分析员",
        description: "建立带日期和来源链接的用户需求、频率、严重程度、覆盖范围与证据缺口记录。",
      },
      "product-solution-strategist": {
        label: "产品解决方案策略师",
        description: "制定不同选项，并比较价值、可行性、依赖关系、可逆性、学习周期和机会成本。",
      },
      "product-decision-owner": {
        label: "产品决策负责人",
        description: "将客户证据和解决方案分析整合为采纳、拒绝或延期的决策，并附执行与验证约定。",
      },
    },
    workflows: {
      "evidence-backed-product-decision": {
        label: "有证据支持的产品决策",
        description: "界定产品问题，并行调查客户证据和解决方案选项，再将其整合成有负责人决策和验证计划。",
        nodes: {
          "product-problem-framer": "发布边界明确的产品决策章程。",
          "product-customer-evidence-analyst": "发布带日期的客户证据与缺口图。",
          "product-solution-strategist": "发布具有取舍分析的不同解决方案和交付选项。",
          "product-decision-owner": "发布整合后的决策、范围、责任、指标、风险和验证计划。",
        },
      },
    },
  },
  "builtin/product-video": {
    label: "产品视频制作",
    description:
      "基于来源制作产品视频简报，并行规划叙事与视觉，再独立审查制作交接；不会假称已完成当前能力无法生成的媒体。",
    selectorSummary: "适用于有证据支持的产品视频简报、脚本、故事板、镜头计划和制作验收交接。",
    agents: {
      "product-video-brief-strategist": {
        label: "产品视频简报策略师",
        description: "冻结产品事实、受众、渠道、时长、声明、约束和可衡量的验收边界。",
      },
      "product-video-narrative-producer": {
        label: "产品视频叙事制作人",
        description: "将已批准简报转化为定时旁白、屏幕文案、声明依据和备选开场。",
      },
      "product-video-visual-planner": {
        label: "产品视频视觉规划师",
        description: "依据同一简报制定故事板、镜头清单、素材台账、可访问性计划和制作约束。",
      },
      "product-video-delivery-reviewer": {
        label: "产品视频交付审查员",
        description: "整合叙事与视觉计划、解决矛盾，并发布规范的制作与验收交接。",
      },
    },
    workflows: {
      "product-video-production-handoff": {
        label: "产品视频制作交接",
        description: "冻结有来源依据的简报，并行制定叙事与视觉计划，再整合并独立审查规范的制作交接。",
        nodes: {
          "product-video-brief-strategist": "发布边界明确的简报和声明台账。",
          "product-video-narrative-producer": "依据简报发布定时旁白和屏幕文案。",
          "product-video-visual-planner": "依据简报发布故事板、镜头、素材和可访问性计划。",
          "product-video-delivery-reviewer": "整合两个分支并发布经审查的制作与验收交接。",
        },
      },
    },
  },
  "builtin/public-health-surveillance": {
    label: "公共卫生监测",
    description:
      "开展有证据边界的监测系统、病例定义、数据质量、流行病学趋势和多指标审查，不具备病例分类或公共卫生行动权限。",
    selectorSummary: "适用于受来源约束的公共卫生监测证据和合格审查准备。",
    agents: {
      "surveillance-system-case-definition-data-quality-analyst": {
        label: "监测系统、病例定义与数据质量分析员",
        description: "追踪监测范围、人群、病例定义版本、记录沿袭、完整性、及时性和代表性证据。",
      },
      "surveillance-measure-trend-signal-analyst": {
        label: "监测指标、趋势与信号分析员",
        description: "生成可复现的描述性指标、趋势、基线和分析信号问题，不宣告聚集性事件或暴发。",
      },
      "laboratory-genomic-indicator-integration-analyst": {
        label: "实验室、基因组与指标整合分析员",
        description: "通过兼容的定义、分母和报告滞后，关联实验室、基因组、症候群、死亡及其他指标。",
      },
      "public-health-surveillance-review-owner": {
        label: "公共卫生监测审查负责人",
        description: "将系统质量、趋势和指标分支整合成合格审查资料包，同时保留未决的公共卫生决策。",
      },
    },
    workflows: {
      "public-health-surveillance-review": {
        label: "公共卫生监测审查",
        description: "三条独立的监测证据分支汇聚成一项受控审查。",
        nodes: {
          "surveillance-system-case-definition-data-quality-analyst":
            "追踪系统范围、定义、记录沿袭、完整性、及时性和代表性。",
          "surveillance-measure-trend-signal-analyst": "构建描述性指标、趋势比较和分析信号问题。",
          "laboratory-genomic-indicator-integration-analyst": "关联受来源约束的实验室、基因组、症候群及其他指标。",
          "public-health-surveillance-review-owner": "整合所有分支，不具备病例、暴发、预警、报告或干预权限。",
        },
      },
    },
  },
  "builtin/public-sector-service-delivery": {
    label: "公共部门服务交付",
    description: "将居民需求、流程与可访问性证据以及政策交付风险整合成权责明确的公共服务成果登记册。",
    selectorSummary: "适用于边界明确的公共服务交付设计与审查。",
    agents: {
      "public-resident-needs-analyst": {
        label: "居民需求分析员",
        description: "映射居民需求、旅程、渠道、障碍和证据缺口。",
      },
      "public-process-accessibility-analyst": {
        label: "流程与可访问性分析员",
        description: "映射服务步骤、交接、等待、可访问性和排斥风险。",
      },
      "public-policy-delivery-risk-analyst": {
        label: "政策交付风险分析员",
        description: "映射既定成果、依赖关系、指标、治理和交付风险。",
      },
      "public-service-plan-owner": {
        label: "公共服务计划负责人",
        description: "将各分支整合成权责明确的服务交付成果登记册。",
      },
    },
    workflows: {
      "public-service-delivery-pack": {
        label: "公共服务交付资料包",
        description: "三条独立证据分支汇聚成一份权责明确的审查资料包。",
        nodes: {
          "public-resident-needs-analyst": "映射居民需求、旅程、渠道、障碍和证据缺口。",
          "public-process-accessibility-analyst": "映射服务步骤、交接、等待、可访问性和排斥风险。",
          "public-policy-delivery-risk-analyst": "映射既定成果、依赖关系、指标、治理和交付风险。",
          "public-service-plan-owner": "将各分支整合成权责明确的服务交付成果登记册。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

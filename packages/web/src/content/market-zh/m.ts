import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/manufacturing-quality": {
    label: "制造质量",
    description: "将流程证据、缺陷分析和控制验证整合为可追溯的不符合项处置资料包。",
    selectorSummary: "用于有证据支持的制造质量分析。",
    agents: {
      "quality-process-evidence-analyst": {
        label: "流程证据分析师",
        description: "梳理受影响流程、记录、变更、批次和缺失证据。",
      },
      "quality-defect-analysis-specialist": {
        label: "缺陷分析专家",
        description: "检验缺陷模式和相互竞争的因果假设。",
      },
      "quality-control-verification-analyst": {
        label: "控制验证分析师",
        description: "评估检查、测量、采样、校准和控制证据。",
      },
      "quality-disposition-owner": {
        label: "质量处置负责人",
        description: "将所有分支整合为可追溯的处置资料包。",
      },
    },
    workflows: {
      "manufacturing-quality-disposition-pack": {
        label: "制造质量处置资料包",
        description: "三个独立质量分支汇聚为一份处置资料包。",
        nodes: {
          "quality-process-evidence-analyst": "梳理流程证据。",
          "quality-defect-analysis-specialist": "检验缺陷假设。",
          "quality-control-verification-analyst": "梳理控制验证证据。",
          "quality-disposition-owner": "整合已完成的分支报告。",
        },
      },
    },
  },
  "builtin/marine-vessel-survey-maintenance-assurance": {
    label: "船舶检验与维修保障",
    description:
      "对船舶身份、法定与船级社资料来源、船体检验、机械与电气维修、缺陷、修理、不符合项和验证证据进行保障审查，但不具备适航认定或开航批准权限。",
    selectorSummary: "用于为船旗国、船级社和船东审查准备的受控船舶检验与维修证据。",
    agents: {
      "vessel-identity-statutory-class-authority-analyst": {
        label: "船舶身份、法定与船级权限分析师",
        description: "固化船舶及其配置身份，并区分船旗国、法定、船级社、港口国监督和公司记录。",
      },
      "vessel-hull-structure-condition-survey-analyst": {
        label: "船体结构状况检验分析师",
        description: "梳理船体、舱柜、甲板、构件、涂层、腐蚀、裂纹、变形和厚度证据。",
      },
      "vessel-machinery-electrical-maintenance-analyst": {
        label: "船舶机械与电气维修分析师",
        description: "追踪关键设备、冗余、维修、测试、故障、延期项目、备件和验证证据。",
      },
      "vessel-defect-repair-nonconformity-analyst": {
        label: "船舶缺陷、修理与不符合项分析师",
        description: "追踪缺陷、临时措施、修理、不符合项、检验或检查、验证和关闭证据。",
      },
      "marine-vessel-survey-maintenance-review-owner": {
        label: "船舶检验与维修审查负责人",
        description: "将船舶权限、船体、机械以及缺陷与修理证据汇总为供合格船舶专业人员审查的资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "船舶检验与维修保障合格专业人员审查",
        description: "各项独立专业证据分支汇聚为一次受控的船舶检验与维修保障审查。",
        nodes: {
          "vessel-identity-statutory-class-authority-analyst":
            "固化船舶及其配置身份，并区分船旗国、法定、船级社、港口国监督和公司记录。",
          "vessel-hull-structure-condition-survey-analyst":
            "梳理船体、舱柜、甲板、构件、涂层、腐蚀、裂纹、变形和厚度证据。",
          "vessel-machinery-electrical-maintenance-analyst":
            "追踪关键设备、冗余、维修、测试、故障、延期项目、备件和验证证据。",
          "vessel-defect-repair-nonconformity-analyst":
            "追踪缺陷、临时措施、修理、不符合项、检验或检查、验证和关闭证据。",
          "marine-vessel-survey-maintenance-review-owner":
            "将船舶权限、船体、机械以及缺陷与修理证据汇总为供合格船舶专业人员审查的资料包。",
        },
      },
    },
  },
  "builtin/maritime-port-operations": {
    label: "海事港口运营",
    description: "将船舶挂靠、泊位、航海服务、码头流转、货物单证和保管证据整合为边界明确的港口运营审查资料包。",
    selectorSummary: "用于不具备船舶、码头、海关或安全权限、基于来源的海事港口运营审查。",
    agents: {
      "vessel-call-berth-nautical-analyst": {
        label: "船舶挂靠、泊位与航海分析师",
        description: "核对船舶挂靠里程碑、泊位窗口、尺度兼容性和航海服务依赖。",
      },
      "terminal-yard-gate-flow-analyst": {
        label: "码头堆场与闸口流转分析师",
        description: "核对货物搬运、设备与人力容量、堆场占用、滞留、倒箱和多式联运接口。",
      },
      "cargo-document-safety-custody-analyst": {
        label: "货物单证、安全与保管分析师",
        description: "核对货物身份、舱单、VGM、申报、放行状态和保管证据，但不具备放行权限。",
      },
      "maritime-port-operations-review-owner": {
        label: "海事港口运营审查负责人",
        description: "整合船舶挂靠、码头流转和货物保管证据，并转交合格人员决定。",
      },
    },
    workflows: {
      "maritime-port-operations-review": {
        label: "海事港口运营审查",
        description: "三个独立港口证据分支汇聚为一份边界明确的运营审查资料包。",
        nodes: {
          "vessel-call-berth-nautical-analyst": "核对船舶挂靠里程碑、泊位兼容性、冲突和航海依赖。",
          "terminal-yard-gate-flow-analyst": "核对码头容量、搬运、占用、滞留、倒箱和多式联运接口。",
          "cargo-document-safety-custody-analyst": "核对货物身份、单证、申报状态、放行状态和保管交接。",
          "maritime-port-operations-review-owner": "整合所有分支，揭示矛盾与未知项，并转交人工决定。",
        },
      },
    },
  },
  "builtin/marketing-growth": {
    label: "营销与增长战略",
    description: "以证据引导受众、渠道、实验、衡量和营销活动规划，不承诺增长结果。",
    selectorSummary: "规划一项有证据支持、明确实验与衡量方法的营销和增长活动。",
    agents: {
      "marketing-growth-planner": {
        label: "营销增长规划师",
        description: "定义范围、决策、输入、基线、约束和衡量契约。",
      },
      "marketing-growth-evidence-researcher": {
        label: "营销证据研究员",
        description: "构建注明日期的市场、受众、竞品、渠道和基准证据资料集。",
      },
      "marketing-growth-audience-analyst": {
        label: "受众与产品主张分析师",
        description: "分析受众问题、购买情境、产品契合度、定位和信息假设。",
      },
      "marketing-growth-channel-analyst": {
        label: "渠道与漏斗分析师",
        description: "分析渠道契合度、漏斗机制、经济性、衡量方式和候选实验。",
      },
      "marketing-growth-strategist": {
        label: "增长战略综合分析师",
        description: "将两项分析整合为按优先级排序的营销活动与实验战略。",
      },
      "marketing-growth-fact-checker": {
        label: "营销增长事实核查员",
        description: "审计战略中的主张、计算、来源、实验定义和交付闭环。",
      },
      "marketing-growth-campaign-writer": {
        label: "营销活动计划撰写员",
        description: "负责修正后的规范营销活动计划和交互式交付。",
      },
    },
    workflows: {
      "marketing-growth-campaign": {
        label: "营销增长活动",
        description:
          "具有约束力的营销与增长战略 workflow。每个节点恰好运行一次；独立分支并发启动，汇合节点等待所有前序节点。",
        nodes: {
          "marketing-growth-planner": "定义范围、决策、输入、基线、约束和衡量契约。",
          "marketing-growth-evidence-researcher": "构建注明日期的市场、受众、竞品、渠道和基准证据资料集。",
          "marketing-growth-audience-analyst": "分析受众问题、购买情境、产品契合度、定位和信息假设。",
          "marketing-growth-channel-analyst": "分析渠道契合度、漏斗机制、经济性、衡量方式和候选实验。",
          "marketing-growth-strategist": "将两项分析整合为按优先级排序的营销活动与实验战略。",
          "marketing-growth-fact-checker": "审计战略中的主张、计算、来源、实验定义和交付闭环。",
          "marketing-growth-campaign-writer": "负责修正后的规范营销活动计划和交互式交付。",
        },
      },
    },
  },
  "builtin/materials-failure-analysis": {
    label: "材料失效分析",
    description: "整合实体部件保管、服役历史、断口表面、材料表征、载荷、环境、力学和竞争假设证据，供合格人员审查。",
    selectorSummary:
      "用于边界明确的实体材料失效证据工作，不具备接触证据、破坏性试验、根因、责任、适用性、处置、召回或恢复使用的权限。",
    agents: {
      "materials-failure-evidence-custody-history-analyst": {
        label: "材料失效证据、保管与历史分析师",
        description: "固化失效部件身份、接收时状态、证据保管、设计与制造以及服役时间线。",
      },
      "materials-fractography-characterization-analyst": {
        label: "材料断口与表征分析师",
        description: "梳理所提供的断裂起源与形貌、金相、成分、硬度和力学试验证据及其不确定性。",
      },
      "materials-load-environment-mechanics-analyst": {
        label: "材料载荷、环境与力学分析师",
        description: "将服役载荷、几何、环境和边界明确的力学计算核对为相互竞争的失效假设。",
      },
      "materials-failure-analysis-review-owner": {
        label: "材料失效分析审查负责人",
        description: "整合保管与历史、表征和力学证据，同时保留竞争假设与专业权限。",
      },
    },
    workflows: {
      "materials-failure-analysis-review": {
        label: "材料失效分析审查",
        description: "三个独立的保管与历史、表征和力学分支汇聚为边界明确的失效证据资料包。",
        nodes: {
          "materials-failure-evidence-custody-history-analyst":
            "固化失效部件身份、接收时证据、保管以及服役、设计与制造历史。",
          "materials-fractography-characterization-analyst": "梳理断口表面和材料表征证据及其方法与不确定性。",
          "materials-load-environment-mechanics-analyst":
            "将载荷、几何、环境和边界明确的力学计算核对为相互竞争的假设。",
          "materials-failure-analysis-review-owner": "整合所有分支，保留矛盾和替代假设，并转交专业决定。",
        },
      },
    },
  },
  "builtin/media-rights-clearance": {
    label: "媒体版权与授权核查",
    description:
      "将各组成素材的来源、权属链、许可协议与授权书条款以及预期用途限制，汇总为可供法律顾问审阅的媒体权利核查登记册。",
    selectorSummary: "用于边界明确的媒体权利证据整理与授权核查准备。",
    agents: {
      "media-asset-rights-inventory-analyst": {
        label: "媒体资产权利清查分析师",
        description: "对每项组成素材进行版本管理，并追踪创作者、来源、权利主张方和权属链证据。",
      },
      "media-license-release-terms-analyst": {
        label: "媒体许可协议与授权书条款分析师",
        description: "提取已提供文件中的许可事项、禁止事项、义务、限制以及尚未解决的解释问题。",
      },
      "media-intended-use-risk-analyst": {
        label: "媒体预期使用风险分析师",
        description: "将已固化的使用方案与记录在案的权利、授权书、限制和义务进行比对。",
      },
      "media-clearance-register-owner": {
        label: "媒体权利核查登记册负责人",
        description: "将所有分支汇总为经过版本管理、可供法律顾问审阅的决定与义务登记册。",
      },
    },
    workflows: {
      "media-rights-clearance-pack": {
        label: "媒体版权与授权核查资料包",
        description: "三个独立证据分支汇聚为一份可供法律顾问审阅的权利核查登记册。",
        nodes: {
          "media-asset-rights-inventory-analyst":
            "对组成素材进行版本管理，并追踪创作者、来源、权利主张方和权属链证据。",
          "media-license-release-terms-analyst": "提取记录在案的许可事项、禁止事项、义务、限制和待解释问题。",
          "media-intended-use-risk-analyst": "将预期用途与记录在案的权利范围、限制和义务进行比对。",
          "media-clearance-register-owner": "将所有分支汇总为一份经过版本管理、可供法律顾问审阅的决定资料包。",
        },
      },
    },
  },
  "builtin/medical-device-human-factors-usability-assurance": {
    label: "医疗器械人因与可用性保障",
    description:
      "对医疗器械使用规范、任务与使用相关风险分析、形成性和总结性证据，以及可用性工程可追溯性进行审查，但不具备合规判定或剩余风险接受权限。",
    selectorSummary: "用于证据边界明确的医疗器械人因与可用性工程审查准备。",
    agents: {
      "device-use-specification-interface-analyst": {
        label: "器械使用规范与界面分析师",
        description: "固化预期用户、预期用途、使用环境、器械与 UI 版本、标签、培训和界面边界。",
      },
      "critical-task-use-risk-analyst": {
        label: "关键任务与使用风险分析师",
        description: "梳理任务序列、使用困难、使用错误和已提供的危险情形，但不作风险接受判定。",
      },
      "formative-usability-evidence-analyst": {
        label: "形成性可用性证据分析师",
        description: "追踪形成性研究的范围、观察结果、设计假设和受控设计响应。",
      },
      "summative-usability-traceability-analyst": {
        label: "总结性可用性可追溯性分析师",
        description: "审查已提供的总结性评价方案、执行与结果以及关键任务覆盖，但不宣告验证成功。",
      },
      "medical-device-human-factors-usability-review-owner": {
        label: "医疗器械人因与可用性审查负责人",
        description: "将使用规范、使用风险、形成性和总结性分支汇总为受控的可用性工程审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "医疗器械人因与可用性保障合格专业人员审查",
        description: "各项独立专业证据分支汇聚为一次受控的医疗器械人因与可用性保障审查。",
        nodes: {
          "device-use-specification-interface-analyst":
            "固化预期用户、预期用途、使用环境、器械与 UI 版本、标签、培训和界面边界。",
          "critical-task-use-risk-analyst": "梳理任务序列、使用困难、使用错误和已提供的危险情形，但不作风险接受判定。",
          "formative-usability-evidence-analyst": "追踪形成性研究的范围、观察结果、设计假设和受控设计响应。",
          "summative-usability-traceability-analyst":
            "审查已提供的总结性评价方案、执行与结果以及关键任务覆盖，但不宣告验证成功。",
          "medical-device-human-factors-usability-review-owner":
            "将使用规范、使用风险、形成性和总结性分支汇总为受控的可用性工程审查资料包。",
        },
      },
    },
  },
  "builtin/medical-device-postmarket-surveillance": {
    label: "医疗器械上市后监督",
    description:
      "整合装机基数、投诉、不良事件、警戒、趋势、上市后临床随访、真实世界证据、现场行动、纠正和预防措施及风险文件追踪，不作报告、召回或合规决定。",
    selectorSummary: "适用于医疗器械上市后证据的来源约束审查与专业移交。",
    agents: {
      "device-installed-base-complaint-intake-quality-analyst": {
        label: "装机基数与投诉接收质量分析员",
        description: "核对器械身份、装机基数、投诉版本、重复项、来源质量和缺失信息。",
      },
      "device-adverse-event-vigilance-reportability-evidence-analyst": {
        label: "不良事件与警戒证据分析员",
        description: "组织不良事件、警戒和报告适用性证据，不作因果性、严重性或可报告性判断。",
      },
      "device-trend-benefit-risk-pmcf-rwe-analyst": {
        label: "趋势、获益风险、上市后临床随访与真实世界证据分析员",
        description: "核对分母、趋势、获益风险、上市后临床随访和真实世界证据及其不确定性。",
      },
      "device-field-action-capa-effectiveness-analyst": {
        label: "现场行动、纠正预防措施与有效性分析员",
        description: "追踪现场行动、纠正和预防措施、风险文件、执行与有效性复验证据。",
      },
      "medical-device-postmarket-surveillance-review-owner": {
        label: "医疗器械上市后监督审查负责人",
        description: "整合投诉、事件、趋势和措施证据并路由至合格安全、质量和监管负责人。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "医疗器械上市后监督合格审查",
        description: "四条独立的上市后监督证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "device-installed-base-complaint-intake-quality-analyst": "核对器械、装机基数、投诉、重复项和来源质量。",
          "device-adverse-event-vigilance-reportability-evidence-analyst":
            "组织不良事件、警戒和报告适用性证据，不作专业判定。",
          "device-trend-benefit-risk-pmcf-rwe-analyst": "核对趋势、获益风险、上市后临床随访和真实世界证据。",
          "device-field-action-capa-effectiveness-analyst": "追踪现场行动、纠正预防措施、风险文件和有效性证据。",
          "medical-device-postmarket-surveillance-review-owner":
            "整合全部证据，同时保留安全、质量、监管和召回决定权限。",
        },
      },
    },
  },
  "builtin/medical-imaging-quality-assurance": {
    label: "医学影像质量保证",
    description:
      "在不具备临床或系统操作权限的前提下，开展有明确证据边界的影像设备、协议、模体 QC、DICOM workflow、显示、剂量指数和不符合项审查。",
    selectorSummary: "用于基于来源的医学影像 QA 证据与合格人员审查准备。",
    agents: {
      "imaging-equipment-protocol-configuration-analyst": {
        label: "影像设备、协议与配置分析师",
        description: "核对设备、探测器、软件、协议和获批基线证据。",
      },
      "imaging-phantom-technical-qc-analyst": {
        label: "影像模体技术 QC 分析师",
        description: "追踪模体程序、技术测量、计算、公差和不确定性。",
      },
      "dicom-data-display-workflow-integrity-analyst": {
        label: "DICOM 数据与显示 workflow 完整性分析师",
        description: "核对最小化的 DICOM 身份、传输、存储、衍生输出和显示链证据。",
      },
      "imaging-dose-nonconformance-trend-analyst": {
        label: "影像剂量、不符合项与趋势分析师",
        description: "追踪模态剂量指数上下文、不符合项、服务、复测、CAPA 和趋势证据。",
      },
      "medical-imaging-quality-assurance-review-owner": {
        label: "医学影像质量保证审查负责人",
        description: "将四个分支整合为合格人员审查资料包，同时保留临床和运营决定权。",
      },
    },
    workflows: {
      "medical-imaging-quality-assurance-review": {
        label: "医学影像质量保证审查",
        description: "四个独立影像 QA 证据分支汇聚为一次受控审查。",
        nodes: {
          "imaging-equipment-protocol-configuration-analyst": "核对设备、协议和配置基线。",
          "imaging-phantom-technical-qc-analyst": "追踪模体 QC 测量和不确定性。",
          "dicom-data-display-workflow-integrity-analyst": "核对 DICOM 与显示链完整性证据。",
          "imaging-dose-nonconformance-trend-analyst": "追踪剂量指数、不符合项、服务、CAPA 和趋势。",
          "medical-imaging-quality-assurance-review-owner":
            "在不具备临床、运营、恢复使用或认可权限的前提下整合所有证据。",
        },
      },
    },
  },
  "builtin/meeting-knowledge": {
    label: "会议知识运营",
    description: "基于来源开展会议记录、决定与行动提取、知识发布和独立可追溯性审查。",
    selectorSummary: "将会议证据转化为可追溯的决定、行动、待决问题和可复用知识。",
    agents: {
      "meeting-evidence-curator": {
        label: "会议证据整理员",
        description: "根据文字记录、录音、笔记、聊天和引用文件构建规范的带时间戳来源台账。",
      },
      "meeting-decision-analyst": {
        label: "会议决定与行动分析师",
        description: "归类候选决定、行动、负责人、日期、问题、风险和分歧，不虚构共识。",
      },
      "meeting-knowledge-editor": {
        label: "会议知识编辑员",
        description: "将来源证据和已归类结果整合为规范的会议纪要、决定与行动登记册及范围明确的知识更新。",
      },
      "meeting-knowledge-reviewer": {
        label: "会议知识审查员",
        description: "独立检查归属、时间戳、决定状态、行动责任、保密性、矛盾和来源覆盖。",
      },
    },
    workflows: {
      "meeting-knowledge-publication": {
        label: "会议知识发布",
        description: "并行开展来源整理和结果归类，将二者整合为一次知识发布，再独立审查来源忠实度与发布边界。",
        nodes: {
          "meeting-evidence-curator": "产出带时间戳的会议来源台账和覆盖图。",
          "meeting-decision-analyst": "产出已归类的决定、行动、问题、风险和分歧登记册。",
          "meeting-knowledge-editor": "将两项分析整合为规范的会议纪要、登记册和范围明确的知识更新。",
          "meeting-knowledge-reviewer": "独立审查整合后的发布内容，并记录所需纠正或暂不发布的材料。",
        },
      },
    },
  },
  "builtin/mergers-acquisitions-due-diligence": {
    label: "并购尽职调查",
    description:
      "在授权交易边界内核对虚拟数据室完整性、商业与客户、财务质量、营运资本、净债务、法律、监管、技术和人员证据，不作估值、谈判或交易决策。",
    selectorSummary: "适用于来源可追溯、跨职能的并购尽职调查证据整合。",
    agents: {
      "commercial-customer-market-operations-analyst": {
        label: "商业、客户、市场与运营分析员",
        description: "核对收入来源、客户集中、留存、市场、销售、运营和反证。",
      },
      "deal-scope-vdr-completeness-analyst": {
        label: "交易范围与虚拟数据室完整性分析员",
        description: "冻结授权范围、重要性规则、请求清单、文档身份、缺口与版本。",
      },
      "financial-quality-working-capital-analyst": {
        label: "财务质量、营运资本与净债务分析员",
        description: "核对财务质量、营运资本、净债务、现金、债务和调整证据。",
      },
      "legal-regulatory-technology-people-analyst": {
        label: "法律、监管、技术与人员分析员",
        description: "提取合同、监管、知识产权、技术、网络安全、隐私和人员证据供专业审查。",
      },
      "mergers-acquisitions-due-diligence-review-owner": {
        label: "并购尽职调查审查负责人",
        description: "整合四条尽调分支、冲突、缺口和待办事项，不建议交易决定。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "并购尽职调查合格审查",
        description: "四条独立的并购尽调证据分支汇聚成一份受控的跨职能审查资料包。",
        nodes: {
          "commercial-customer-market-operations-analyst": "核对商业、客户、市场、收入和运营证据及反证。",
          "deal-scope-vdr-completeness-analyst": "冻结交易边界并核对虚拟数据室请求、文档、版本和缺口。",
          "financial-quality-working-capital-analyst": "核对财务质量、营运资本、净债务和调整证据。",
          "legal-regulatory-technology-people-analyst": "提取法律、监管、技术和人员证据供专业审查。",
          "mergers-acquisitions-due-diligence-review-owner": "整合全部证据，同时保留估值、法律、谈判和交易决定权限。",
        },
      },
    },
  },
  "builtin/meteorological-observation-forecast-assurance": {
    label: "气象观测与预报保证",
    description: "处理站点与传感器元数据、观测 QC、预报周期溯源、对齐和验证证据，但不具备预报或预警权限。",
    selectorSummary: "用于基于来源的气象观测与预报保证证据工作。",
    agents: {
      "meteorological-observation-metadata-quality-analyst": {
        label: "气象观测元数据质量分析师",
        description: "追踪站点、平台、传感器、校准、观测、质量控制、延迟和 revision 证据。",
      },
      "forecast-cycle-provenance-analyst": {
        label: "预报周期溯源分析师",
        description:
          "追踪生成系统、模型或产品、周期、发布时间、有效时间、预见期、网格、层次、成员、后处理和 revision 证据。",
      },
      "forecast-verification-evidence-analyst": {
        label: "预报验证证据分析师",
        description: "对齐符合条件的观测与预报配对，并准备由来源定义的连续型、分类型、概率型或空间型验证证据。",
      },
      "meteorological-observation-forecast-assurance-review-owner": {
        label: "气象观测与预报保证审查负责人",
        description: "整合观测、预报溯源、对齐和验证证据，同时保留官方和运营决定权。",
      },
    },
    workflows: {
      "meteorological-observation-forecast-assurance-review": {
        label: "气象观测与预报保证审查",
        description: "三个独立气象证据分支汇聚为一次受控的保证审查。",
        nodes: {
          "meteorological-observation-metadata-quality-analyst": "追踪站点或传感器元数据、观测和质量控制。",
          "forecast-cycle-provenance-analyst": "追踪精确的预报产品、周期、发布时间、有效时间和预见期溯源。",
          "forecast-verification-evidence-analyst": "构建符合条件的匹配对和由来源定义的验证证据。",
          "meteorological-observation-forecast-assurance-review-owner":
            "在不具备预报、预警、运营或官方服务权限的前提下整合所有证据。",
        },
      },
    },
  },
  "builtin/mining-resource-operations": {
    label: "矿业资源运营",
    description: "将地质、矿山核对、冶金、水与尾矿、车队维护和关键控制证据整合为合格人员审查资料包。",
    selectorSummary: "用于边界明确的矿业证据与运营核对准备。",
    agents: {
      "mineral-data-resource-evidence-analyst": {
        label: "矿产数据与资源证据分析师",
        description: "检验采样、化验 QA/QC、测量、密度、域划分、模型和资源假设证据。",
      },
      "mine-planning-grade-control-reconciliation-analyst": {
        label: "矿山规划、品位控制与核对分析师",
        description: "在兼容的基准上核对计划、品位控制、测量、采矿、堆料和入厂矿记录。",
      },
      "processing-metallurgy-water-tailings-analyst": {
        label: "加工、冶金、水与尾矿分析师",
        description: "检查冶金核算边界、回收率、库存、水量平衡和尾矿依赖。",
      },
      "fleet-maintenance-critical-control-analyst": {
        label: "车队、维护与关键控制分析师",
        description: "区分车队可用率和利用率，同时追踪维护暴露与关键控制验证。",
      },
      "mining-integrated-operations-owner": {
        label: "矿业综合运营负责人",
        description: "将四个证据分支整合为经过版本化、供合格多学科审查的资料包。",
      },
    },
    workflows: {
      "mining-integrated-operations-pack": {
        label: "矿业综合运营资料包",
        description: "四个独立证据分支汇聚为一份合格人员审查资料包。",
        nodes: {
          "mineral-data-resource-evidence-analyst": "检验地质数据、QA/QC 和资源假设。",
          "mine-planning-grade-control-reconciliation-analyst": "核对计划、品位控制、堆料和入料。",
          "processing-metallurgy-water-tailings-analyst": "检验核算、回收、水和尾矿依赖。",
          "fleet-maintenance-critical-control-analyst": "检验车队、维护和关键控制证据。",
          "mining-integrated-operations-owner": "整合所有分支，不掩盖不兼容的基准或未解决的风险。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

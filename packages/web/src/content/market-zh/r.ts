import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/radiation-therapy-physics-quality-assurance": {
    label: "放射治疗物理质量保障",
    description:
      "核对放射治疗设备配置、调试、参考剂量学、机器质控、治疗计划系统、患者特异性质控、变更、事件与独立审计证据，不具备临床治疗或设备放行权限。",
    selectorSummary: "适用于合格医学物理审查前整合放射治疗物理质量证据。",
    agents: {
      "radiotherapy-equipment-configuration-commissioning-analyst": {
        label: "设备配置与调试分析员",
        description: "冻结设备、软件、束流模型、配置基线与调试证据，不批准临床使用。",
      },
      "radiotherapy-reference-dosimetry-machine-qa-analyst": {
        label: "参考剂量学与机器质控分析员",
        description: "核对参考剂量学、机器质控、测量溯源和偏差证据，不设定临床阈值。",
      },
      "radiotherapy-treatment-planning-patient-specific-qa-analyst": {
        label: "治疗计划系统与患者特异性质控分析员",
        description: "追踪治疗计划系统版本、模型、计算与患者特异性质控证据，不创建或批准治疗计划。",
      },
      "radiotherapy-incident-change-independent-audit-analyst": {
        label: "事件、变更与独立审计分析员",
        description: "核对事件、变更控制、独立审计、纠正措施和复验链路。",
      },
      "radiation-therapy-physics-quality-review-owner": {
        label: "放射治疗物理质量审查负责人",
        description: "整合四条物理质量证据分支并路由至合格医学物理与临床负责人。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "放射治疗物理质量合格审查",
        description: "四条独立的放射治疗物理证据分支汇聚成一份受控的合格审查资料包。",
        nodes: {
          "radiotherapy-equipment-configuration-commissioning-analyst":
            "冻结设备、软件、配置、调试和批准来源的证据基线。",
          "radiotherapy-reference-dosimetry-machine-qa-analyst": "核对参考剂量学、机器质控、测量与偏差证据。",
          "radiotherapy-treatment-planning-patient-specific-qa-analyst":
            "核对治疗计划系统、束流模型与患者特异性质控证据。",
          "radiotherapy-incident-change-independent-audit-analyst": "核对事件、变更、独立审计、措施与复验证据。",
          "radiation-therapy-physics-quality-review-owner": "整合全部证据，同时保留医学物理、临床和设备放行权限。",
        },
      },
    },
  },
  "builtin/railway-operations-safety": {
    label: "铁路运营安全",
    description: "将时刻表、线路容量、信号限制、服务事件和保障证据整合成边界明确的铁路运营审查资料包。",
    selectorSummary: "适用于有来源依据的铁路运营计划与安全保障审查，不具备列车控制权限。",
    agents: {
      "railway-timetable-capacity-analyst": {
        label: "铁路时刻表与容量分析员",
        description: "核对列车径路、站台、线路占用、恢复时间和已批准的间隔证据。",
      },
      "railway-signalling-infrastructure-risk-analyst": {
        label: "铁路信号与基础设施风险分析员",
        description: "追踪信号、联锁、进路、封锁、临时限速和控制证据。",
      },
      "railway-service-occurrence-assurance-analyst": {
        label: "铁路服务事件与保障分析员",
        description: "核对服务表现、中断、事件、候选归因、控制和保障行动。",
      },
      "railway-operations-safety-review-owner": {
        label: "铁路运营安全审查负责人",
        description: "整合三条独立铁路证据分支，并分派合格决策关口。",
      },
    },
    workflows: {
      "railway-operations-safety-review": {
        label: "铁路运营安全审查",
        description: "三条独立运营证据分支汇聚成一份边界明确的铁路保障资料包。",
        nodes: {
          "railway-timetable-capacity-analyst": "核对径路、站台、线路占用、停站、恢复和已批准的间隔证据。",
          "railway-signalling-infrastructure-risk-analyst": "追踪信号、基础设施、封锁、限制、危害、控制和证据。",
          "railway-service-occurrence-assurance-analyst": "核对服务事件、事故、候选归因、行动和保障状态。",
          "railway-operations-safety-review-owner": "整合所有分支，揭示冲突与未知项，并分派合格决策。",
        },
      },
    },
  },
  "builtin/real-estate-due-diligence": {
    label: "房地产尽职调查",
    description: "将房产文件、市场与财务证据以及实物和监管风险整合成供专业人员审查的尽调资料包。",
    selectorSummary: "适用于边界明确且带来源链接的房地产尽调。",
    agents: {
      "property-document-analyst": {
        label: "房产文件分析员",
        description: "构建带来源链接的文件清单和冲突矩阵。",
      },
      "property-market-financial-analyst": {
        label: "市场与财务分析员",
        description: "检验已提供的市场、收入、成本、可比案例和敏感性假设。",
      },
      "property-physical-regulatory-risk-analyst": {
        label: "实物与监管风险分析员",
        description: "映射状况、环境、区划、许可、公用设施和保险证据。",
      },
      "property-diligence-pack-owner": {
        label: "房产尽调资料包负责人",
        description: "将所有分支整合成供专业人员审查的尽调登记册。",
      },
    },
    workflows: {
      "property-due-diligence-pack": {
        label: "房地产尽调资料包",
        description: "三条独立尽调分支汇聚成一份登记册。",
        nodes: {
          "property-document-analyst": "映射房产文件。",
          "property-market-financial-analyst": "检验市场与财务假设。",
          "property-physical-regulatory-risk-analyst": "映射实物与监管风险。",
          "property-diligence-pack-owner": "整合已完成的分支报告。",
        },
      },
    },
  },
  "builtin/records-ediscovery-operations": {
    label: "记录与电子取证运营",
    description:
      "核对事项授权、保留与法律保全、保管人和系统、采集来源、处理、去重、文档家族、检索、审阅、特权标记、生产映射和处置问题，不执行采集、删除或法律判断。",
    selectorSummary: "适用于记录治理与电子取证运营证据的受控整合。",
    agents: {
      "custodian-source-collection-provenance-analyst": {
        label: "保管人、来源与采集溯源分析员",
        description: "核对保管人、系统、位置、时间范围、保存、采集批次、哈希与保管链证据。",
      },
      "processing-dedup-search-review-analyst": {
        label: "处理、去重、检索与审阅分析员",
        description: "核对处理配置、异常、去重、文档家族、检索式、命中和审阅过程。",
      },
      "production-privilege-disposition-analyst": {
        label: "生产、特权与处置分析员",
        description: "组织特权标记、遮盖、生产集合、编号、例外和处置证据，不作法律认定。",
      },
      "records-authority-retention-hold-analyst": {
        label: "记录授权、保留与法律保全分析员",
        description: "冻结事项、记录类别、保留来源、法律保全范围、冲突和批准证据。",
      },
      "records-ediscovery-operations-review-owner": {
        label: "记录与电子取证运营审查负责人",
        description: "整合四条记录与电子取证分支并路由至记录、法务、隐私和安全负责人。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "记录与电子取证运营合格审查",
        description: "四条独立的记录与电子取证证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "custodian-source-collection-provenance-analyst": "核对保管人、系统、保存、采集、哈希和保管链证据。",
          "processing-dedup-search-review-analyst": "核对处理、异常、去重、文档家族、检索和审阅证据。",
          "production-privilege-disposition-analyst": "组织特权标记、遮盖、生产和处置证据，不作法律认定。",
          "records-authority-retention-hold-analyst": "冻结事项授权、记录类别、保留来源、法律保全和冲突证据。",
          "records-ediscovery-operations-review-owner": "整合全部证据，同时保留采集、删除、特权、生产和法律决定权限。",
        },
      },
    },
  },
  "builtin/research-studio": {
    label: "研究工作室",
    description: "开展研究规划、证据收集、可复现分析和事实核查，按报告模板交付成果。",
    selectorSummary: "适用于有来源支持的检索、可复现分析、综合和证据驱动的报告交付，不包含软件交付规划工作流。",
    agents: {
      "research-studio-planner": {
        label: "研究工作室规划员",
        description: "界定问题边界、研究方法、来源层级、比较维度、时效规则和停止条件。",
      },
      "research-studio-researcher": {
        label: "研究工作室深度研究员",
        description: "依据已批准研究计划收集持久的多来源证据、引文映射、矛盾和待解问题。",
      },
      "research-studio-analyst": {
        label: "研究工作室证据分析员",
        description: "构建主张与证据矩阵，负责可复现计算、规范结果资源、算法验证和事实核查前的分析综合。",
      },
      "research-studio-fact-checker": {
        label: "研究工作室事实核查员",
        description: "依据持久来源核验分析员计算后起关键支撑作用的主张和方法证据，并记录更正、不确定性和逐项结论。",
      },
      "research-studio-writer": {
        label: "研究工作室报告撰写员",
        description: "将已接受的证据、分析和事实核查结论转化为模板驱动的综合报告、归档及真实渲染页面审查证据。",
      },
    },
    workflows: {
      "direct-writing": {
        label: "直接撰写研究报告",
        description: "依据充分且边界明确的用户材料生成已保存及内联报告，不虚构新的研究主张。",
        nodes: {
          "research-studio-writer": "依据充分且边界明确的既有材料忠实撰写并交付报告。",
        },
      },
      "evidence-synthesis": {
        label: "经核验的证据综合",
        description: "分析充分的既有证据，核查关键结论，再撰写已接受的报告。",
        nodes: {
          "research-studio-analyst": "从既有证据中形成明确主张、必要时的可复现计算、规范证据资源、比较和局限。",
          "research-studio-fact-checker": "核验分析员计算后起关键支撑作用的主张和方法证据，并记录更正或未决事项。",
          "research-studio-writer": "根据已接受的分析与事实核查结论渲染并交付模板驱动的报告，不重新计算相关主张。",
        },
      },
      "full-research": {
        label: "完整的来源支持型研究",
        description: "规划调查、收集持久证据、开展分析、核验结论并交付已接受的报告。",
        nodes: {
          "research-studio-planner": "定义边界明确的研究章程、来源策略、比较方法和停止条件。",
          "research-studio-researcher": "依据已接受的研究章程收集持久的多来源证据。",
          "research-studio-analyst": "从所收集证据中形成明确主张、可复现计算、规范证据资源、比较和局限。",
          "research-studio-fact-checker": "核验分析员计算后起关键支撑作用的主张和方法证据，并记录更正或未决事项。",
          "research-studio-writer":
            "根据已接受的证据、分析与事实核查结论渲染并交付模板驱动的报告，不重新计算相关主张。",
        },
      },
    },
  },
  "builtin/review-debug": {
    label: "审查与调试",
    description:
      "通过持久的目录事实和可见的叙事型 Turn 摘要，完成有证据支持的产品审查、根因调试、产品源码修复和独立修复验证。",
    selectorSummary: "适用于现有产品变更审查、可复现缺陷调查、根因调试、产品修复和修复验证。",
    agents: {
      "review-debug-planner": {
        label: "审查与调试规划师",
        description: "发布复现边界、因果调查范围、路径所有权和验收分配。",
      },
      "review-debug-code-reviewer": {
        label: "审查与调试代码审查员",
        description: "审查变更及完整调用图中的正确性、回归、架构违规和因果线索。",
      },
      "review-debug-root-cause-investigator": {
        label: "审查与调试根因调查员",
        description: "证明从可观察症状经触发条件和数据流到根本设计或实现故障的因果链。",
      },
      "review-debug-repair-implementer": {
        label: "审查与调试修复实施员",
        description: "修复已证明的产品根因，移除被取代路径，添加回归测试并验证变更范围。",
      },
    },
    workflows: {
      "review-only": {
        label: "有证据支持的审查",
        description: "确立确切需求、审查目标、差异和调用图证据，再给出有证据支持的代码审查，不暗示已修复产品。",
        nodes: {
          "review-debug-planner": "发布审查目标、证据边界、路径所有权和验收分配。",
          "review-debug-code-reviewer": "依据已确立证据审查变更及周边调用图。",
          "review-debug-root-cause-investigator": "独立检查潜在因果链与旧路径未根治原因。",
        },
      },
      "debug-repair": {
        label: "产品调试与修复",
        description: "复现缺陷、独立审查代码并证明根因、修复产品，再独立验证修复。",
        nodes: {
          "review-debug-planner": "发布复现边界、因果调查范围、路径所有权和验收分配。",
          "review-debug-code-reviewer": "审查受影响调用图及现有变更的正确性和回归风险。",
          "review-debug-root-cause-investigator": "证明因果链，并说明先前路径为何未能消除缺陷。",
          "review-debug-repair-implementer": "修复已证明的根因并添加聚焦回归覆盖。",
        },
      },
      "visual-debug-repair": {
        label: "图形产品调试与修复",
        description: "复现图形缺陷、证明代码与视觉成因、完成修复，并独立核验新的浏览器和代码仓库证据。",
        nodes: {
          "review-debug-planner": "发布图形复现、因果调查、路径所有权和真实页面验收分配。",
          "review-debug-code-reviewer": "审查图形实现调用图和回归风险。",
          "review-debug-root-cause-investigator": "证明产品数据、事件、渲染或样式的因果链。",
          "review-debug-repair-implementer": "修复已证明的图形产品根因并添加回归覆盖。",
        },
      },
    },
  },
  "builtin/robotics-safety-validation": {
    label: "机器人安全验证",
    description: "整合机器人应用需求、危害、安全功能和确定性验证证据，供合格的安全审查。",
    selectorSummary: "适用于边界明确的集成机器人应用安全证据。",
    agents: {
      "robot-system-requirement-interface-analyst": {
        label: "机器人系统需求与接口分析员",
        description:
          "冻结集成机器人应用边界，追踪机器人、控制器、末端执行器、传感器、能源、通信、工作空间、人员和外部设备的需求。",
      },
      "robot-task-hazard-risk-reduction-analyst": {
        label: "机器人任务危害与风险降低分析员",
        description: "分析任务、模式和生命周期危害以及所提供的风险降低证据，不接受剩余风险。",
      },
      "robot-safety-function-control-validation-analyst": {
        label: "机器人安全功能与控制验证分析员",
        description: "将安全功能及控制系统安全相关部件追溯到配置、分析和测试证据。",
      },
      "robot-application-test-evidence-analyst": {
        label: "机器人应用测试证据分析员",
        description: "整理从单元、集成、仿真、硬件在环到边界明确的现场层级的确定性验证证据。",
      },
      "robotics-safety-validation-case-owner": {
        label: "机器人安全验证案例负责人",
        description: "将四条独立分支整合成保留矛盾的证据案例，供合格的安全审查。",
      },
    },
    workflows: {
      "robotics-safety-validation-review": {
        label: "机器人安全验证审查",
        description: "四条独立证据分支汇聚至一名明确的合格审查案例负责人。",
        nodes: {
          "robot-system-requirement-interface-analyst":
            "冻结集成机器人应用边界，追踪机器人、控制器、末端执行器、传感器、能源、通信、工作空间、人员和外部设备的需求。",
          "robot-task-hazard-risk-reduction-analyst":
            "分析任务、模式和生命周期危害以及所提供的风险降低证据，不接受剩余风险。",
          "robot-safety-function-control-validation-analyst":
            "将安全功能及控制系统安全相关部件追溯到配置、分析和测试证据。",
          "robot-application-test-evidence-analyst":
            "整理从单元、集成、仿真、硬件在环到边界明确的现场层级的确定性验证证据。",
          "robotics-safety-validation-case-owner": "将四条独立分支整合成保留矛盾的证据案例，供合格的安全审查。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

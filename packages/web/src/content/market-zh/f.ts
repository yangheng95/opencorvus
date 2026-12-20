import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/finance-operations": {
    label: "财务运营",
    description:
      "基于来源证据开展财务运营核对、控制审查、结账规划和独立复核，并明确不提供咨询意见且须由人工批准的边界。",
    selectorSummary: "核对财务运营证据，并产出经人工复核的结账或控制计划。",
    agents: {
      "finance-operations-record-analyst": {
        label: "财务记录分析师",
        description: "将所提供的分类账、报表、明细表、定义、期间和差异核对为可追溯的证据表。",
      },
      "finance-operations-controls-analyst": {
        label: "财务控制分析师",
        description: "梳理流程责任、审批、职责分离、证据留存、异常处理和控制缺口。",
      },
      "finance-operations-close-planner": {
        label: "财务结账与运营规划师",
        description: "将已核对的记录和控制分析整合为一份有序的结账或整改计划，供责任人批准。",
      },
      "finance-operations-reviewer": {
        label: "财务运营复核员",
        description: "独立检查核对结果、控制措施、来源沿袭、未解决异常和人工批准要求。",
      },
    },
    workflows: {
      "finance-operations-close-plan": {
        label: "财务运营结账计划",
        description: "并行开展记录核对和控制分析，将二者整合为一份责任明确的计划，再于人工批准前进行独立复核。",
        nodes: {
          "finance-operations-record-analyst": "产出受来源约束的核对与差异表。",
          "finance-operations-controls-analyst": "产出责任、审批、证据和控制缺口图谱。",
          "finance-operations-close-planner": "将两项分析整合为一份结账或整改计划。",
          "finance-operations-reviewer": "独立复核整合后的计划，并记录未解决异常和所需人工批准。",
        },
      },
    },
  },
  "builtin/fire-protection-engineering-assurance": {
    label: "消防工程保障",
    description:
      "核对设施用途与危险、采用依据、被动防火、探测报警、灭火与供水、排烟与疏散接口、模型、检查和停用证据，不作设计、符合性或应急决定。",
    selectorSummary: "适用于消防工程系统与生命安全证据的合格审查。",
    agents: {
      "fire-protection-basis-occupancy-hazard-analyst": {
        label: "消防依据、用途与危险分析员",
        description: "冻结设施、区域、用途、危险、主管机关、采用依据和设计竣工版本。",
      },
      "passive-fire-compartmentation-egress-evidence-analyst": {
        label: "被动防火、分区与疏散证据分析员",
        description: "核对防火分区、烟区、构件、贯穿件、门、封堵和疏散路径证据。",
      },
      "active-fire-detection-suppression-water-supply-analyst": {
        label: "主动消防、探测、灭火与供水分析员",
        description: "核对探测报警、通知、灭火、消防供水、排烟、应急电源和联动测试。",
      },
      "fire-modeling-inspection-impairment-evidence-analyst": {
        label: "消防建模、检查与停用证据分析员",
        description: "核对所提供模型、检查、测试、缺陷、停用、恢复和工程复核证据。",
      },
      "fire-protection-engineering-assurance-review-owner": {
        label: "消防工程保障审查负责人",
        description: "整合四条消防证据分支并路由至注册工程师、设施负责人和主管机关。",
      },
    },
    workflows: {
      "fire-protection-engineering-assurance-review": {
        label: "消防工程保障审查",
        description: "四条独立的消防工程证据分支汇聚成一份受控的合格审查资料包。",
        nodes: {
          "fire-protection-basis-occupancy-hazard-analyst": "冻结设施、用途、危险、主管机关、采用依据和版本证据。",
          "passive-fire-compartmentation-egress-evidence-analyst": "核对被动防火、分区、贯穿件、门和疏散证据。",
          "active-fire-detection-suppression-water-supply-analyst":
            "核对探测、报警、灭火、供水、排烟、电源和联动证据。",
          "fire-modeling-inspection-impairment-evidence-analyst": "核对模型、检查、测试、缺陷、停用和恢复证据。",
          "fire-protection-engineering-assurance-review-owner": "整合全部证据，同时保留设计、符合性、验收和应急权限。",
        },
      },
    },
  },
  "builtin/food-safety-quality": {
    label: "食品安全质量",
    description:
      "在不具备安全、放行、召回或监管决定权的前提下，整合有明确证据边界的食品危害、控制监测、可追溯性和召回准备度审查。",
    selectorSummary: "用于基于来源的食品安全体系与可追溯性证据准备。",
    agents: {
      "food-process-hazard-haccp-analyst": {
        label: "食品流程危害与 HACCP 分析师",
        description: "构建产品、流程和危害控制证据，但不判定重大危害、关键控制点或关键限值。",
      },
      "food-control-monitoring-verification-analyst": {
        label: "食品控制监测与验证分析师",
        description: "追踪监测、校准、偏差、纠正措施、核查和验证证据，但不决定产品处置。",
      },
      "food-traceability-recall-readiness-analyst": {
        label: "食品可追溯性与召回准备度分析师",
        description: "重建批次谱系、数量核对、分销范围和模拟召回准备度，但不发起召回。",
      },
      "food-safety-quality-review-owner": {
        label: "食品安全质量审查负责人",
        description: "将危害、控制和可追溯性分支整合为合格人员审查资料包，但不作食品安全或处置决定。",
      },
    },
    workflows: {
      "food-safety-quality-review": {
        label: "食品安全质量审查",
        description: "三个独立的食品安全证据分支汇聚为合格人员审查资料包。",
        nodes: {
          "food-process-hazard-haccp-analyst": "构建流程、危害和控制点证据。",
          "food-control-monitoring-verification-analyst": "追踪监测、校准、偏差、纠正措施、核查和验证证据。",
          "food-traceability-recall-readiness-analyst": "重建批次谱系、数量核对和模拟召回准备度。",
          "food-safety-quality-review-owner": "在不具备安全、处置、召回或监管决定权的前提下整合所有分支。",
        },
      },
    },
  },
  "builtin/forensic-accounting-investigations": {
    label: "法务会计调查",
    description: "在不作欺诈或法律判定的前提下，整合经授权的交易证据、异常、资金流和佐证。",
    selectorSummary: "用于边界明确的法务会计调查证据工作。",
    agents: {
      "investigation-scope-evidence-custody-analyst": {
        label: "调查范围、授权与证据保管分析师",
        description: "固化业务授权、指控事项、期间、系统、访问限制、保全义务和证据保管要求。",
      },
      "transaction-anomaly-population-analyst": {
        label: "交易总体与异常分析师",
        description: "核对经授权的交易总体，并将可复现的异常作为线索而非证明进行评估。",
      },
      "funds-flow-entity-relationship-analyst": {
        label: "资金流与实体关系分析师",
        description: "根据授权记录重建有来源依据的资金用途、交易对手、受益人和实体关系。",
      },
      "control-interview-corroboration-analyst": {
        label: "控制、访谈与佐证分析师",
        description: "将控制设计与运行情况同交易证据、访谈记录、佐证和矛盾信息进行比对。",
      },
      "forensic-accounting-investigation-evidence-owner": {
        label: "法务会计调查证据负责人",
        description: "将保管、总体、资金流和佐证分支整合为可审查的调查资料包。",
      },
    },
    workflows: {
      "forensic-accounting-investigation-review": {
        label: "法务会计调查审查",
        description: "四个独立证据分支汇聚至明确的调查证据负责人。",
        nodes: {
          "investigation-scope-evidence-custody-analyst":
            "固化业务授权、指控事项、期间、系统、访问限制、保全义务和证据保管要求。",
          "transaction-anomaly-population-analyst": "核对经授权的交易总体，并将可复现的异常作为线索而非证明进行评估。",
          "funds-flow-entity-relationship-analyst":
            "根据授权记录重建有来源依据的资金用途、交易对手、受益人和实体关系。",
          "control-interview-corroboration-analyst":
            "将控制设计与运行情况同交易证据、访谈记录、佐证和矛盾信息进行比对。",
          "forensic-accounting-investigation-evidence-owner":
            "将保管、总体、资金流和佐证分支整合为可审查的调查资料包。",
        },
      },
    },
  },
  "builtin/forestry-wildfire-resource-management": {
    label: "林业野火资源管理",
    description: "整合森林清查、可燃物与野火风险、处置情景和火后资源证据，供合格人员审查。",
    selectorSummary: "用于边界明确的林业与野火资源管理证据工作。",
    agents: {
      "forest-inventory-condition-trend-analyst": {
        label: "森林清查、状况与趋势分析师",
        description: "核对森林规划单元、样地或林分、树种、结构、健康状况和变化证据。",
      },
      "wildfire-hazard-exposure-fuels-analyst": {
        label: "野火危险、暴露与可燃物分析师",
        description: "将所提供的植被、可燃物、地形、天气或气候及暴露数据集追溯至边界明确的危险证据。",
      },
      "forest-treatment-scenario-tradeoff-analyst": {
        label: "森林处置情景与权衡分析师",
        description: "从生态、社会、运营和成本目标比较所提供的森林或可燃物处置情景。",
      },
      "wildfire-monitoring-burn-severity-recovery-analyst": {
        label: "野火监测、烧毁严重度与恢复分析师",
        description: "整理非战术性火情观测、边界或烧毁严重度产品和火后资源监测资料。",
      },
      "forestry-wildfire-resource-management-review-owner": {
        label: "林业野火资源管理审查负责人",
        description: "整合清查、危险与暴露、处置和火后证据，供合格的资源管理决策使用。",
      },
    },
    workflows: {
      "forestry-wildfire-resource-management-review": {
        label: "林业野火资源管理审查",
        description: "四个独立资源证据分支汇聚至明确的审查负责人。",
        nodes: {
          "forest-inventory-condition-trend-analyst": "核对森林规划单元、样地或林分、树种、结构、健康状况和变化证据。",
          "wildfire-hazard-exposure-fuels-analyst":
            "将所提供的植被、可燃物、地形、天气或气候及暴露数据集追溯至边界明确的危险证据。",
          "forest-treatment-scenario-tradeoff-analyst":
            "从生态、社会、运营和成本目标比较所提供的森林或可燃物处置情景。",
          "wildfire-monitoring-burn-severity-recovery-analyst":
            "整理非战术性火情观测、边界或烧毁严重度产品和火后资源监测资料。",
          "forestry-wildfire-resource-management-review-owner":
            "整合清查、危险与暴露、处置和火后证据，供合格的资源管理决策使用。",
        },
      },
    },
  },
  "builtin/frontend-innovate": {
    label: "前端创新",
    description:
      "通过持久的目录事实和可见的叙事式 Turn 摘要，开展有证据支持的产品重设计、视觉方向制定、实现与渲染证明。",
    selectorSummary: "用于需要渲染设计证明、由证据支持的前端重设计与产品创新。",
    agents: {
      "frontend-innovate-explorer": {
        label: "前端创新探索员",
        description: "定位当前产品界面、可复用资产和实现约束。",
      },
      "frontend-innovate-intent-analyst": {
        label: "前端创新意图分析师",
        description: "归类产品意图、设计追求、证据需求和约束。",
      },
      "frontend-innovate-planner": {
        label: "前端创新规划师",
        description: "发布资源边界、用户任务、方向契约、路径所有权和真实页面验收分配。",
      },
      "frontend-innovate-experience-designer": {
        label: "前端创新体验设计师",
        description: "产出有证据支持的设计方向和可渲染、可编辑源文件的设计草稿。",
      },
      "frontend-innovate-source-researcher": {
        label: "前端创新来源研究员",
        description: "调查源页面、交互状态、信息架构和视觉证据。",
      },
      "frontend-innovate-implementer": {
        label: "前端创新实现工程师",
        description: "实现选定的渲染设计方向，不另造平行结构。",
      },
      "frontend-innovate-deep-researcher": {
        label: "前端创新研究员",
        description: "收集竞品、行业和设计参考证据。",
      },
      "frontend-innovate-fact-checker": {
        label: "前端创新事实核查员",
        description: "依据证据核验参考资料和产品主张。",
      },
      "frontend-innovate-workload-analyst": {
        label: "前端创新工作量分析师",
        description: "估算设计、实现、证据和验证工作量。",
      },
    },
    workflows: {
      delivery: {
        label: "前端创新交付",
        description: "从调查到交付和独立审查、由证据引导的前端创新协作。",
        nodes: {
          "frontend-innovate-explorer": "定位当前产品界面、可复用资产和实现约束。",
          "frontend-innovate-intent-analyst": "归类产品意图、设计追求、证据需求和约束。",
          "frontend-innovate-planner": "发布资源边界、方向契约、路径所有权和真实页面验收分配。",
          "frontend-innovate-experience-designer": "产出有证据支持的设计方向和可渲染、可编辑源文件的设计草稿。",
          "frontend-innovate-source-researcher": "调查源页面、交互状态、信息架构和视觉证据。",
          "frontend-innovate-implementer": "实现选定的渲染设计方向，不另造平行结构。",
          "frontend-innovate-deep-researcher": "收集竞品、行业和设计参考证据。",
          "frontend-innovate-fact-checker": "依据证据核验参考资料和产品主张。",
          "frontend-innovate-workload-analyst": "估算设计、实现、证据和验证工作量。",
        },
      },
    },
  },
  "builtin/frontend-replica": {
    label: "前端复刻",
    description:
      "基于源 URL 和参考截图完成复刻，提供桌面端界面清单、渲染证明、持久的目录事实和可见的叙事式 Turn 摘要。",
    selectorSummary: "用于需要证据支持一致性的源 URL 或参考截图桌面端复刻工作。",
    agents: {
      "frontend-replica-explorer": {
        label: "前端复刻探索员",
        description: "定位目标实现界面、资产、基础组件和集成约束。",
      },
      "frontend-replica-intent-analyst": {
        label: "前端复刻意图分析师",
        description: "归类来源、目标、桌面端范围、证据缺口和一致性义务。",
      },
      "frontend-replica-planner": {
        label: "前端复刻规划师",
        description: "发布精确来源、目标表面、交互、路径所有权和渲染验收分配。",
      },
      "frontend-replica-interface-modeler": {
        label: "前端复刻界面建模师",
        description: "生成唯一的 Task 级受来源约束界面模型与实现契约。",
      },
      "frontend-replica-source-researcher": {
        label: "前端复刻来源研究员",
        description: "采集源页面结构、状态、内容、交互和截图证据。",
      },
      "frontend-replica-workload-analyst": {
        label: "前端复刻工作量分析师",
        description: "估算来源证据、界面实现、交互和视觉验证工作量。",
      },
      "frontend-replica-implementer": {
        label: "前端复刻实现工程师",
        description: "在目标项目中实现同一个受来源约束的界面。",
      },
    },
    workflows: {
      "interface-modeling": {
        label: "显式界面建模",
        description: "聚焦界面建模的协作，与源复刻交付使用同一位唯一的源项目生成负责人。",
        nodes: {
          "frontend-replica-intent-analyst": "归类来源、目标、桌面端范围、证据缺口和一致性义务。",
          "frontend-replica-source-researcher": "采集源页面结构、状态、内容、交互和截图证据。",
          "frontend-replica-planner": "发布精确来源、目标表面、交互、路径所有权和渲染验收分配。",
          "frontend-replica-interface-modeler": "生成唯一的受来源约束项目模型与实现契约，供 Delivery Slice 对象使用。",
        },
      },
      "source-replica": {
        label: "来源复刻交付",
        description:
          "桌面端来源复刻协作；各节点在每个 Task 中仅运行一次，从来源证据推进到 Delivery Slice revision 对象及独立渲染审查。",
        nodes: {
          "frontend-replica-explorer": "定位目标实现界面、资产、基础组件和集成约束。",
          "frontend-replica-intent-analyst": "归类来源、目标、桌面端范围、证据缺口和一致性义务。",
          "frontend-replica-source-researcher": "采集源页面结构、状态、内容、交互和截图证据。",
          "frontend-replica-planner": "发布精确来源、目标表面、交互、路径所有权和渲染验收分配。",
          "frontend-replica-interface-modeler": "生成唯一的受来源约束项目模型与实现契约，供 Delivery Slice 对象使用。",
          "frontend-replica-workload-analyst": "估算来源证据、界面实现、交互和视觉验证工作量。",
          "frontend-replica-implementer": "在目标项目中实现同一个受来源约束的界面。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

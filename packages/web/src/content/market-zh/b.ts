import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/base": {
    label: "Base",
    description:
      "由任务负责人完成实际交付，再独立验证结果；仅在需要时安排规划或并行研究。",
    selectorSummary: "适用于一个执行责任方完成、独立 Tester 验收的一项完整 Task；真实独立研究可选用并行研究图。",
    agents: {
      "base-researcher": {
        label: "Base 研究员",
        description: "开展以只读为主的代码库调查和相关外部研究，并发布规范的 Base 研究报告。",
      },
      "base-planner": {
        label: "Base 规划师",
        description: "开展有界的独立来源权限调查，或在需要并行研究时规划共享输入与责任，分配独立研究、执行和验证工作。",
      },
      "base-developer": {
        label: "Base 开发工程师",
        description: "完成发现、规划、产品或外部状态交付、自检及适用的真实页面证据。",
      },
      "base-tester": {
        label: "Base 测试工程师",
        description: "在实现结算后，依据原始请求和权威数据独立检查实际结果，记录具体差距与证据。",
      },
    },
    workflows: {
      "execution-verification": {
        label: "执行与独立验证",
        description: "任务负责人直接完成发现、规划与交付，独立测试方依据原始要求验证实际结果。",
        nodes: {
          "base-tester": "独立重读动态来源，并按每项标准验证已结算结果。",
        },
      },
      "source-planned-execution-verification": {
        label: "来源规划、执行与独立验证",
        description:
          "通过有界的来源调查明确执行权限和适用约束，执行前提已满足的不可逆操作，再独立核对来源分类与最终结果。",
        nodes: {
          "base-planner": "区分执行权限条件、适用约束与开发方负责的结果语义，在操作前查清可追溯的来源要求。",
          "base-developer": "依据原始要求核对各项操作的来源分类，完成前提已满足的授权操作，并交付完整的执行回执。",
          "base-tester": "独立核对来源分类与定位信息，将适用规则和预期结果对应到原始执行回执及目标记录的读取结果。",
        },
      },
      "planner-parallel-delivery": {
        label: "规划师、并行 Worker 与验证",
        description:
          "一个 Planner 先固定任务分区，研究与实现 worker 随后在同一 frontier 并行工作，再由测试 worker 验证已结算的结果。",
        nodes: {
          "base-planner": "发布完整 Task 分区、共享输入、路径所有权与验收分配。",
          "base-researcher": "执行计划中的只读证据调查分区。",
          "base-developer": "执行计划中的产品与生成输出分区。",
          "base-tester": "在实现结算后执行计划中的测试与 checker 分区。",
        },
      },
    },
  },
  "builtin/battery-safety-reliability": {
    label: "电池安全与可靠性",
    description: "整合电芯、模块、电池包、运行包络、滥用试验、热失控、蔓延、屏障、故障和可靠性证据，供合格人员审查。",
    selectorSummary:
      "用于边界明确的电池安全与可靠性证据工作，不具备带电试验、BMS、受损电池处置、应急、运输、认证或放行权限。",
    agents: {
      "battery-configuration-operating-envelope-analyst": {
        label: "电池配置和工作范围分析",
        description: "核对电芯、模块和电池包谱系、BMS 与保护版本、预期用途和受控运行包络证据。",
      },
      "battery-abuse-thermal-runaway-evidence-analyst": {
        label: "电池滥用和热失控证据分析师",
        description: "重建授权的历史滥用测试条件、仪器、热事件、传播和屏障观察。",
      },
      "battery-reliability-failure-data-analyst": {
        label: "电池可靠性和故障-数据分析师",
        description: "在开展边界明确的可靠性计算与不确定性审查前，定义可比总体、暴露量、故障和删失数据。",
      },
      "battery-safety-reliability-review-owner": {
        label: "电池安全可靠性审查负责人",
        description: "整合配置、滥用与热事件及可靠性分支，同时保留具体应用领域的专业决定权。",
      },
    },
    workflows: {
      "battery-safety-reliability-review": {
        label: "电池安全可靠性审查",
        description: "三个独立的配置、滥用/热和故障可靠性分支汇聚成一个有界审查包。",
        nodes: {
          "battery-configuration-operating-envelope-analyst": "核对电池谱系、保护配置、应用和受控运行包络证据。",
          "battery-abuse-thermal-runaway-evidence-analyst": "重建已经授权的历史测试条件、测量、热事件和传播证据。",
          "battery-reliability-failure-data-analyst": "构建可比总体、暴露量、故障与删失数据及边界明确的可靠性证据。",
          "battery-safety-reliability-review-owner":
            "整合所有分支并保留不确定性，将安全、试验、运输、认证和放行决定交由有权人员处理。",
        },
      },
    },
  },
  "builtin/biopharmaceutical-manufacturing-quality": {
    label: "生物制药生产质量",
    description:
      "将 GMP 批次、材料与设备谱系、偏差、CAPA、工艺验证、持续验证和数据完整性证据整合为边界明确的质量审查资料包。",
    selectorSummary: "用于基于来源的生物制药 GMP 制造质量证据，无批次、偏差、CAPA、验证、发布或合规授权。",
    agents: {
      "biopharma-batch-record-genealogy-analyst": {
        label: "生物制药批次记录和谱系分析师",
        description: "核对主批记录与已执行批记录、物料、批次、设备、人员条目、收率、状态和审计轨迹。",
      },
      "biopharma-deviation-capa-analyst": {
        label: "生物制药偏差和 CAPA 分析师",
        description: "构建偏差年表、影响范围、有证据支持的原因假设、CAPA 行动和有效性证据。",
      },
      "biopharma-process-validation-analyst": {
        label: "生物制药工艺验证分析师",
        description: "跟踪生命周期验证、CQA/CPP/控制策略、资格、抽样、统计和持续验证证据。",
      },
      "biopharma-manufacturing-quality-review-owner": {
        label: "生物制药制造质量审查负责人",
        description: "整合批次、偏差与 CAPA 及验证证据，同时保留质量部门和批次放行权限。",
      },
    },
    workflows: {
      "biopharma-manufacturing-quality-review": {
        label: "生物制药生产质量审查",
        description: "三个独立批次、偏差/CAPA 和验证分支汇聚到一个有界 GMP 审查包中。",
        nodes: {
          "biopharma-batch-record-genealogy-analyst": "核对批次执行、物料与设备谱系、收率、状态、签名和审计轨迹。",
          "biopharma-deviation-capa-analyst": "建立偏差、调查、影响、CAPA、实施和有效性证据。",
          "biopharma-process-validation-analyst": "跟踪工艺设计、鉴定、控制策略、抽样、统计和持续验证。",
          "biopharma-manufacturing-quality-review-owner":
            "整合所有分支并保留矛盾，将质量部门和放行决定交由有权人员处理。",
        },
      },
    },
  },
  "builtin/bridge-structural-integrity-assurance": {
    label: "桥梁结构完整性保证",
    description:
      "对桥梁资产配置、构件检查、缺陷、荷载评级、冲刷、疲劳、维护行动和独立 QC/QA 证据提供保证，但不具备发布限载要求、封闭桥梁或工程放行权限。",
    selectorSummary: "用于准备受控的桥梁检查与结构完整性证据，供合格的业主方审查。",
    agents: {
      "bridge-asset-configuration-authority-analyst": {
        label: "桥梁资产配置与权限分析师",
        description: "固化桥梁、跨径和构件身份、记录、改造、检查计划及专业权限。",
      },
      "bridge-inspection-condition-defect-analyst": {
        label: "桥梁检查、状况与缺陷分析师",
        description: "将材料与构件观测对应到可复现的位置、尺寸、证据和限制条件。",
      },
      "bridge-load-rating-scour-fatigue-analyst": {
        label: "桥梁荷载评级、冲刷与疲劳分析师",
        description: "追踪所提供的分析模型、荷载、冲刷、疲劳与断裂及控制性证据，但不作工程决定。",
      },
      "bridge-maintenance-action-qcqa-analyst": {
        label: "桥梁维护行动与 QC/QA 分析师",
        description: "追踪发现项、业主行动、所提供的限制措施、维修证据、验证和独立 QC/QA。",
      },
      "bridge-structural-integrity-review-owner": {
        label: "桥梁结构完整性审查负责人",
        description: "将资产、检查、分析以及行动与 QC/QA 证据整合为供合格桥梁业主审查的资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "桥梁结构完整性保证合格审查",
        description: "各独立专业证据分支汇聚为一次受控的桥梁结构完整性保证审查。",
        nodes: {
          "bridge-asset-configuration-authority-analyst": "固化桥梁、跨径和构件身份、记录、改造、检查计划及专业权限。",
          "bridge-inspection-condition-defect-analyst": "将材料与构件观测对应到可复现的位置、尺寸、证据和限制条件。",
          "bridge-load-rating-scour-fatigue-analyst":
            "追踪所提供的分析模型、荷载、冲刷、疲劳与断裂及控制性证据，但不作工程决定。",
          "bridge-maintenance-action-qcqa-analyst":
            "追踪发现项、业主行动、所提供的限制措施、维修证据、验证和独立 QC/QA。",
          "bridge-structural-integrity-review-owner":
            "将资产、检查、分析以及行动与 QC/QA 证据整合为供合格桥梁业主审查的资料包。",
        },
      },
    },
  },
  "builtin/browser-research-acceptance": {
    label: "浏览器研究与验收",
    description: "规划边界明确的浏览器研究，采集真实页面证据，并行审计交互行为，再将两个分支整合为明确的验收结论。",
    selectorSummary: "当结果取决于当前渲染页面、可观察的浏览器交互和有证据支持的验收时使用。",
    agents: {
      "browser-research-planner": {
        label: "浏览器研究规划器",
        description: "定义可观察的目标、页面边界、证据矩阵、交互场景和停止条件。",
      },
      "browser-evidence-observer": {
        label: "浏览器证据观察者",
        description: "依据研究矩阵检查真实页面，并记录注明日期的主张、可见状态、来源定位信息和截图。",
      },
      "browser-acceptance-reviewer": {
        label: "浏览器验收审核员",
        description: "将研究和交互证据结合到标准级别的通过、失败、阻止或未经验证的决策中。",
      },
    },
    workflows: {
      "browser-evidence-acceptance": {
        label: "浏览器证据接受",
        description: "一次性完成规划，并行检查内容与交互，再将两个证据分支整合为验收结论。",
        nodes: {
          "browser-research-planner": "发布可观察的目标、证据矩阵、场景和停止条件。",
          "browser-evidence-observer": "发布真实页面内容和视觉证据档案。",
          "browser-acceptance-reviewer": "独立执行计划中的验收场景并发布标准级报告。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

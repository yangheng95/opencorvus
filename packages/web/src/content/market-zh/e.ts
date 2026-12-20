import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/ecommerce-merchandising": {
    label: "电商商品运营",
    description: "将商品目录、需求与定价以及体验与运营证据整合为可回退的商品运营测试计划。",
    selectorSummary: "用于有证据支持的电商商品运营实验。",
    agents: {
      "merchandising-catalog-evidence-analyst": {
        label: "目录证据分析师",
        description: "梳理商品目录质量、分类体系、属性、可售性和来源。",
      },
      "merchandising-demand-pricing-analyst": {
        label: "需求和定价分析师",
        description: "测试需求、价格、促销、利润和季节性假设。",
      },
      "merchandising-experience-operations-analyst": {
        label: "体验与运营分析师",
        description: "梳理用户旅程、履约、退货、库存、无障碍性和客户保障措施。",
      },
      "merchandising-plan-owner": {
        label: "商品运营计划负责人",
        description: "将所有分支整合为设有防护且可回退的测试计划。",
      },
    },
    workflows: {
      "merchandising-test-plan": {
        label: "商品运营测试计划",
        description: "三个独立商品运营分支汇聚为一份设有防护的实验计划。",
        nodes: {
          "merchandising-catalog-evidence-analyst": "梳理商品目录证据。",
          "merchandising-demand-pricing-analyst": "测试需求和定价假设。",
          "merchandising-experience-operations-analyst": "梳理体验与运营约束。",
          "merchandising-plan-owner": "整合已完成的分支报告。",
        },
      },
    },
  },
  "builtin/education-program-design": {
    label: "教育项目设计",
    description: "将学习者证据、课程结构、评估和无障碍分析整合为可衡量的学习项目蓝图。",
    selectorSummary: "用于有证据支持的课程和学习计划设计。",
    agents: {
      "education-learner-evidence-analyst": {
        label: "学习者证据分析师",
        description: "绘制学习者背景、需求、限制和证据质量。",
      },
      "education-curriculum-architect": {
        label: "课程架构师",
        description: "设计可衡量的结果、先决条件、顺序和实践。",
      },
      "education-assessment-accessibility-analyst": {
        label: "评估和无障碍分析师",
        description: "协调评估、反馈、合理便利措施和无障碍要求。",
      },
      "education-program-integrator": {
        label: "学习计划集成商",
        description: "将所有分支整合为可审查的学习项目蓝图。",
      },
    },
    workflows: {
      "learning-program-blueprint": {
        label: "学习计划蓝图",
        description: "三个独立的教育设计分支汇聚成一张蓝图。",
        nodes: {
          "education-learner-evidence-analyst": "绘制学习者证据。",
          "education-curriculum-architect": "设计课程结构。",
          "education-assessment-accessibility-analyst": "设计评估与无障碍方案。",
          "education-program-integrator": "整合已完成的分支报告。",
        },
      },
    },
  },
  "builtin/emergency-management-continuity": {
    label: "应急管理与业务连续性",
    description: "将全灾种、关键职能、资源、通信和演练证据整合为非运营性的连续性准备资料包。",
    selectorSummary: "用于边界明确的应急与连续性准备规划。",
    agents: {
      "hazard-scenario-assumption-analyst": {
        label: "危险情景和假设分析师",
        description: "构建注明日期的全灾种规划情景和级联影响假设，但不作预测。",
      },
      "essential-functions-continuity-analyst": {
        label: "关键职能连续性分析师",
        description: "绘制基本职能、恢复目标、依赖性、继任、授权和连续性战略。",
      },
      "incident-resource-communications-analyst": {
        label: "事件资源和通信分析师",
        description: "绘制批准的事件接口、类型资源、互助、后勤和无障碍通信。",
      },
      "exercise-improvement-analyst": {
        label: "锻炼和改善分析师",
        description: "追踪演习目标、观察结果、评估证据和纠正措施。",
      },
      "emergency-continuity-readiness-owner": {
        label: "应急连续性准备负责人",
        description: "将四个分支整合为经过版本化的准备度与改进决策资料包。",
      },
    },
    workflows: {
      "emergency-continuity-readiness-pack": {
        label: "应急连续性准备资料包",
        description: "四个独立的规划部门汇聚成一个负责的非运营准备包。",
        nodes: {
          "hazard-scenario-assumption-analyst": "构建所有灾害情景和连锁影响假设。",
          "essential-functions-continuity-analyst": "梳理关键职能、目标、依赖和策略。",
          "incident-resource-communications-analyst": "梳理获批的事件、资源和通信接口。",
          "exercise-improvement-analyst": "梳理演练证据和改进行动。",
          "emergency-continuity-readiness-owner": "将所有分支整合为准备度决策资料包。",
        },
      },
    },
  },
  "builtin/energy-utilities-planning": {
    label: "能源与公用事业规划",
    description: "将需求、供给、可靠性、成本和排放证据整合为边界明确的公用事业情景登记册。",
    selectorSummary: "用于有证据支持的能源和公用事业规划场景。",
    agents: {
      "utility-demand-supply-analyst": {
        label: "需求与供应分析师",
        description: "构建有来源依据的需求、发电、储能和输入假设。",
      },
      "utility-reliability-constraints-analyst": {
        label: "可靠性约束分析师",
        description: "绘制资产、网络、弹性、维护和安全约束。",
      },
      "utility-cost-emissions-analyst": {
        label: "成本和排放分析师",
        description: "比较各情景中有来源依据的成本、排放和政策假设。",
      },
      "utility-plan-owner": {
        label: "公用事业计划负责人",
        description: "将各分支整合为设有人工决策门槛的情景登记册。",
      },
    },
    workflows: {
      "utility-scenario-plan": {
        label: "公用事业情景计划",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "utility-demand-supply-analyst": "构建有来源依据的需求、发电、储能和输入假设。",
          "utility-reliability-constraints-analyst": "绘制资产、网络、弹性、维护和安全约束。",
          "utility-cost-emissions-analyst": "比较各情景中有来源依据的成本、排放和政策假设。",
          "utility-plan-owner": "将各分支整合为设有人工决策门槛的情景登记册。",
        },
      },
    },
  },
  "builtin/enterprise-backup-recovery-assurance": {
    label: "企业备份恢复保障",
    description: "工作负载范围、备份副本、完整性和独立恢复证据相结合，以提供合格的恢复保证。",
    selectorSummary: "用于边界明确的备份可恢复性证据工作，不执行实际备份或恢复操作。",
    agents: {
      "workload-recovery-scope-analyst": {
        label: "工作负载和恢复范围分析师",
        description: "固化工作负载、数据、依赖以及由人工负责的恢复目标证据。",
      },
      "backup-copy-retention-immutability-analyst": {
        label: "备份副本、保留和不变性分析师",
        description: "核对备份作业、副本、保留策略和所提供的不可变性证据。",
      },
      "backup-catalog-hash-integrity-analyst": {
        label: "备份目录和哈希完整性分析师",
        description: "检验所提供的目录、manifest、checksum 和完整性证据。",
      },
      "isolated-restore-recovery-validation-analyst": {
        label: "隔离恢复和恢复验证分析师",
        description: "审查授权的隔离恢复测试和恢复验证证据。",
      },
      "enterprise-backup-recovery-assurance-owner": {
        label: "企业备份恢复保证负责人",
        description: "连接范围、副本、完整性和隔离恢复证据而不执行恢复。",
      },
    },
    workflows: {
      "enterprise-backup-recovery-assurance-review": {
        label: "企业备份恢复保证审查",
        description: "四个独立的专业证据部门汇聚为企业备份恢复保证负责人。",
        nodes: {
          "workload-recovery-scope-analyst": "固化工作负载、数据、依赖以及由人工负责的恢复目标证据。",
          "backup-copy-retention-immutability-analyst": "核对备份作业、副本、保留策略和所提供的不可变性证据。",
          "backup-catalog-hash-integrity-analyst": "检验所提供的目录、manifest、checksum 和完整性证据。",
          "isolated-restore-recovery-validation-analyst": "审查授权的隔离恢复测试和恢复验证证据。",
          "enterprise-backup-recovery-assurance-owner": "连接范围、副本、完整性和隔离恢复证据而不执行恢复。",
        },
      },
    },
  },
  "builtin/equity-research": {
    label: "股票研究",
    description: "以注明日期的一手来源证据资料集为起点，经基本面、估值、平衡投资论点和数值审计，形成面向投资者的报告。",
    selectorSummary: "用于需要可审计报告的上市公司、行业、可比公司、估值、催化因素、风险和投资论点研究。",
    agents: {
      "equity-research-planner": {
        label: "股票研究规划师",
        description: "定义注明日期的研究章程、投资者问题、可比公司边界、来源政策和停止条件。",
      },
      "equity-source-analyst": {
        label: "股票研究来源分析师",
        description: "构建注明日期的一手来源资料集，以及标准化的运营、财务、市场和可比公司证据表。",
      },
      "equity-fundamentals-analyst": {
        label: "股票基本面分析师",
        description: "根据选定的证据解释增长、利润率、现金转换、资本密集度、资产负债表质量和同行定位。",
      },
      "equity-valuation-analyst": {
        label: "股票估值分析师",
        description: "产生具有敏感性和明确假设的透明可比公司和内在估值范围。",
      },
      "equity-thesis-analyst": {
        label: "股票投资论点分析师",
        description: "将基本面与估值整合为平衡的投资论点、催化因素、风险及乐观、基准和悲观情景。",
      },
      "equity-fact-checker": {
        label: "股票研究事实核查员",
        description: "独立审计数值可追溯性、日期、估值计算、来源质量和投资论点的证据支撑。",
      },
      "equity-report-writer": {
        label: "股票研究报告撰写员",
        description: "将经过审计的证据转化为规范的 Markdown 和可见的投资者就绪报告，且不改变底层分析。",
      },
    },
    workflows: {
      "equity-research-report": {
        label: "可审计的股票研究报告",
        description:
          "规划一项注明日期的公开市场股票研究，整理来源，并行分析基本面与估值，形成并审计投资论点，再发布报告。",
        nodes: {
          "equity-research-planner": "发布边界明确的股票研究章程。",
          "equity-source-analyst": "发布一手来源资料集和标准化证据表。",
          "equity-fundamentals-analyst": "发布运营、财务质量和同行分析。",
          "equity-valuation-analyst": "发布估值范围、假设和敏感性。",
          "equity-thesis-analyst": "发布核对整合后的投资论点和情景。",
          "equity-fact-checker": "发布独立的事实和数字审计。",
          "equity-report-writer": "发布规范的 Markdown 和可见的最终报告。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

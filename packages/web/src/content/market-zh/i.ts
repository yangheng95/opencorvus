import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/identity-access-governance": {
    label: "身份与访问治理",
    description: "整合身份生命周期、账户与权限、访问控制和认证审查证据，供合格人员开展治理审查。",
    selectorSummary: "用于不执行配置或访问决定、边界明确的身份治理证据工作。",
    agents: {
      "authoritative-identity-lifecycle-analyst": {
        label: "权威身份生命周期分析师",
        description: "核对权威身份总体和入职、调动、离职事件。",
      },
      "account-entitlement-correlation-analyst": {
        label: "账户与权限关联分析师",
        description: "关联身份、账户、组、角色和有效权限。",
      },
      "access-request-role-sod-control-analyst": {
        label: "访问申请、角色与职责分离控制分析师",
        description: "检验访问申请、角色和职责分离证据。",
      },
      "access-certification-orphan-review-analyst": {
        label: "访问认证与孤立账户审查分析师",
        description: "审查认证总体、休眠账户和孤立账户证据。",
      },
      "identity-access-governance-review-owner": {
        label: "身份与访问治理审查负责人",
        description: "整合生命周期、权限、控制和认证证据，但不作访问决定。",
      },
    },
    workflows: {
      "identity-access-governance-review": {
        label: "身份与访问治理审查",
        description: "四个独立专业证据分支汇聚至身份与访问治理审查负责人。",
        nodes: {
          "authoritative-identity-lifecycle-analyst": "核对权威身份总体和入职、调动、离职事件。",
          "account-entitlement-correlation-analyst": "关联身份、账户、组、角色和有效权限。",
          "access-request-role-sod-control-analyst": "检验访问申请、角色和职责分离证据。",
          "access-certification-orphan-review-analyst": "审查认证总体、休眠账户和孤立账户证据。",
          "identity-access-governance-review-owner": "整合生命周期、权限、控制和认证证据，但不作访问决定。",
        },
      },
    },
  },
  "builtin/industrial-hygiene-exposure-assessment": {
    label: "工业卫生暴露评估",
    description: "整合作业人员、危害因素、相似暴露组、采样、分析质量、暴露限值和控制证据，供合格的工业卫生审查。",
    selectorSummary: "用于不具备现场、医疗、个人防护装备选择、合规或报告权限的边界明确的工作场所暴露评估证据工作。",
    agents: {
      "industrial-hygiene-scope-exposure-group-analyst": {
        label: "工业卫生范围与暴露组分析师",
        description: "构建作业人员、Task、危害因素、途径、班次和相似暴露组证据主线。",
      },
      "industrial-hygiene-sampling-analytical-qa-analyst": {
        label: "工业卫生采样与分析质量保证分析师",
        description: "核对样品身份、方法、校准、空白样、实验室结果、单位、删失处理和不确定性。",
      },
      "industrial-hygiene-exposure-control-evidence-analyst": {
        label: "工业卫生暴露与控制证据分析师",
        description: "计算可兼容的暴露度量，并梳理工程、作业实践、行政和呼吸防护计划证据。",
      },
      "industrial-hygiene-exposure-assessment-review-owner": {
        label: "工业卫生暴露评估审查负责人",
        description: "整合三个独立证据分支，并将所有暴露、控制、医疗和合规决定交由合格人员处理。",
      },
    },
    workflows: {
      "industrial-hygiene-exposure-assessment-review": {
        label: "工业卫生暴露评估审查",
        description: "三个独立的范围、测量和暴露控制分支汇聚为边界明确的合格人员审查资料包。",
        nodes: {
          "industrial-hygiene-scope-exposure-group-analyst":
            "构建危害因素、Task、作业人员、途径、班次和相似暴露组证据主线。",
          "industrial-hygiene-sampling-analytical-qa-analyst":
            "核对采样设计、保管、校准、实验室 QA、单位、检出限和不确定性。",
          "industrial-hygiene-exposure-control-evidence-analyst":
            "仅计算可兼容的暴露度量，并梳理所提供的控制和呼吸防护计划证据。",
          "industrial-hygiene-exposure-assessment-review-owner": "整合三个分支，保留矛盾和未知项，并转交专业决定。",
        },
      },
    },
  },
  "builtin/insurance-claims-operations": {
    label: "保险理赔运营",
    description: "将理赔证据、保单可追溯性和控制分析整合为可审查的理赔证据资料包，但不具备裁定权限。",
    selectorSummary: "用于边界明确的保险理赔证据与流程分析。",
    agents: {
      "claims-evidence-analyst": {
        label: "理赔证据分析师",
        description: "梳理理赔时间线、文件、相关方、损失证据和缺失事实。",
      },
      "claims-policy-traceability-analyst": {
        label: "保单可追溯性分析师",
        description: "梳理所提供的保单条款、批单、除外责任和未解决的解释问题。",
      },
      "claims-control-risk-analyst": {
        label: "理赔控制与风险分析师",
        description: "审查交接、欺诈指标、准备金治理、隐私和流程控制。",
      },
      "claims-evidence-pack-owner": {
        label: "理赔证据资料包负责人",
        description: "将三个分支整合为证据与审查登记册。",
      },
    },
    workflows: {
      "claims-evidence-pack": {
        label: "理赔证据资料包",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "claims-evidence-analyst": "梳理理赔时间线、文件、相关方、损失证据和缺失事实。",
          "claims-policy-traceability-analyst": "梳理所提供的保单条款、批单、除外责任和未解决的解释问题。",
          "claims-control-risk-analyst": "审查交接、欺诈指标、准备金治理、隐私和流程控制。",
          "claims-evidence-pack-owner": "将三个分支整合为证据与审查登记册。",
        },
      },
    },
  },
  "builtin/internal-audit-control-assurance": {
    label: "内部审计与控制保障",
    description:
      "将审计章程、审计宇宙、风险排序、控制目标、设计、穿行测试、总体与样本、运行有效性、例外、发现、根因和整改证据整合成受控审查资料包。",
    selectorSummary: "适用于内部审计控制设计与运行有效性证据的独立审查。",
    agents: {
      "audit-universe-risk-prioritization-analyst": {
        label: "审计宇宙与风险排序分析员",
        description: "核对审计授权、独立性、审计宇宙、风险因素、覆盖范围与排序来源。",
      },
      "control-design-walkthrough-analyst": {
        label: "控制设计与穿行测试分析员",
        description: "追踪风险、控制目标、控制设计、责任人、频率、系统和穿行测试证据。",
      },
      "control-operating-effectiveness-testing-analyst": {
        label: "控制运行有效性测试分析员",
        description: "核对总体、样本、测试程序、原始证据、例外和外推限制。",
      },
      "finding-root-cause-remediation-analyst": {
        label: "发现、根因与整改分析员",
        description: "组织例外、影响、根因、整改、责任人、到期日和有效性复验证据。",
      },
      "internal-audit-control-assurance-review-owner": {
        label: "内部审计与控制保障审查负责人",
        description: "整合四条审计证据分支并保留审计意见、评级和风险接受权限。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "内部审计与控制保障合格审查",
        description: "四条独立的内部审计证据分支汇聚成一份受控的审计审查资料包。",
        nodes: {
          "audit-universe-risk-prioritization-analyst": "核对授权、独立性、审计宇宙、风险和覆盖排序证据。",
          "control-design-walkthrough-analyst": "核对控制目标、设计、责任、频率、系统和穿行测试证据。",
          "control-operating-effectiveness-testing-analyst": "核对总体、样本、测试、例外和外推限制。",
          "finding-root-cause-remediation-analyst": "核对发现、根因、整改、责任和有效性复验证据。",
          "internal-audit-control-assurance-review-owner":
            "整合全部证据，同时保留审计意见、评级、风险接受和整改关闭权限。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/laboratory-quality-assurance": {
    label: "实验室质量保证",
    description: "整合方法性能、计量和样品质量证据供合格实验室保证审查，但不具备结果放行、临床解释或认可权限。",
    selectorSummary: "用于边界明确的实验室方法、计量、样品、QC、能力验证和 CAPA 证据审查。",
    agents: {
      "laboratory-method-validation-analyst": {
        label: "实验室方法验证分析师",
        description: "整理预期用途、被测量、基质、范围、性能和验证证据，但不批准方法。",
      },
      "laboratory-metrology-equipment-analyst": {
        label: "实验室计量与设备分析师",
        description: "追踪设备状态、校准、参考标准、计量溯源和不确定性证据。",
      },
      "laboratory-sample-qc-proficiency-analyst": {
        label: "实验室样品 QC 与能力验证分析师",
        description: "审计保管、质量控制、能力验证、不符合项和 CAPA 证据。",
      },
      "laboratory-quality-review-owner": {
        label: "实验室质量审查负责人",
        description: "将三个实验室证据分支整合为受控的合格人员审查资料包。",
      },
    },
    workflows: {
      "laboratory-quality-assurance-review": {
        label: "实验室质量保证审查",
        description: "三个独立实验室保证分支汇聚为一份合格人员审查资料包。",
        nodes: {
          "laboratory-method-validation-analyst": "评估预期用途和方法性能证据。",
          "laboratory-metrology-equipment-analyst": "追踪设备、校准、标准、不确定性和计量证据。",
          "laboratory-sample-qc-proficiency-analyst": "审计保管、QC、PT、不符合项和 CAPA 证据。",
          "laboratory-quality-review-owner": "在不具备方法批准、结果放行、认可或运营权限的前提下整合所有分支。",
        },
      },
    },
  },
  "builtin/life-sciences-regulatory": {
    label: "生命科学监管准备",
    description: "将产品、证据、路径、市场、质量和风险输入整合为监管准备度登记册草稿，供合格人员审查。",
    selectorSummary: "用于边界明确的生命科学监管准备度分析。",
    agents: {
      "regulatory-product-evidence-analyst": {
        label: "产品与证据分析师",
        description: "梳理预期用途、产品主张、证据、版本和未解决的临床或技术缺口。",
      },
      "regulatory-pathway-market-analyst": {
        label: "路径与市场分析师",
        description: "梳理候选司法辖区、路径、分类、要求和权限问题。",
      },
      "regulatory-quality-risk-analyst": {
        label: "质量与风险分析师",
        description: "梳理质量体系、风险文件、可追溯性、上市后和控制证据。",
      },
      "regulatory-readiness-owner": {
        label: "监管准备负责人",
        description: "将各分支整合为带有合格人员决策门槛的准备度登记册草稿。",
      },
    },
    workflows: {
      "regulatory-readiness-pack": {
        label: "监管准备资料包",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "regulatory-product-evidence-analyst": "梳理预期用途、产品主张、证据、版本和未解决的临床或技术缺口。",
          "regulatory-pathway-market-analyst": "梳理候选司法辖区、路径、分类、要求和权限问题。",
          "regulatory-quality-risk-analyst": "梳理质量体系、风险文件、可追溯性、上市后和控制证据。",
          "regulatory-readiness-owner": "将各分支整合为带有合格人员决策门槛的准备度登记册草稿。",
        },
      },
    },
  },
  "builtin/light": {
    label: "Light 轻量咨询",
    description: "通过可变数量的并行规划员与调查员会话，提供只读咨询、调查、比较、规划和澄清问题支持。",
    selectorSummary: "适用于不执行实现或外部操作的只读咨询、证据调查、方案比较、规划和澄清提问。",
    agents: {
      "light-investigator": {
        label: "Light 调查员",
        description: "完成一个边界明确的只读证据调查，并报告事实、推断、未知项和来源。",
      },
      "light-planner": {
        label: "Light 规划员",
        description: "在不实施或修改状态的前提下，产出咨询方案、选项分析、决策框架或最小澄清问题集。",
      },
    },
    workflows: {},
  },
  "builtin/localization-adaptation": {
    label: "本地化与适配",
    description: "将并行的术语、区域适配和语言质量工作整合为受源文件控制的区域版本发布资料包。",
    selectorSummary: "用于面向指定语言与区域组合、受术语控制且具备明确语言质量证据的适配工作。",
    agents: {
      "localization-terminology-steward": {
        label: "本地化术语管理员",
        description: "构建上下文术语登记册、受保护 token 清单和源文歧义记录。",
      },
      "localization-locale-adapter": {
        label: "区域适配专家",
        description: "针对指定区域、受众、渠道和格式约束适配稳定的源内容。",
      },
      "localization-linguistic-qa": {
        label: "语言质量审查员",
        description: "独立检查准确性、流畅度、术语、区域惯例、token 和审查覆盖。",
      },
      "localization-release-integrator": {
        label: "本地化发布整合员",
        description: "将术语、适配和语言质量证据整合为区域版本发布资料包。",
      },
    },
    workflows: {
      "locale-release-pack": {
        label: "区域版本发布资料包",
        description: "独立开展术语、区域适配和语言质量工作，再将其整合为一份发布资料包。",
        nodes: {
          "localization-terminology-steward": "发布上下文术语与受保护 token 登记册。",
          "localization-locale-adapter": "发布区域适配内容和适配日志。",
          "localization-linguistic-qa": "发布独立语言质量审查或预检矩阵。",
          "localization-release-integrator": "将术语、适配和质量证据整合为最终区域版本发布资料包。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/academic-paper-review": {
    label: "学术论文审查",
    description:
      "对手稿进行证据可追溯的审查，覆盖文献、新颖性、逻辑、方法、事实、引文、幻觉风险与呈现方式，并汇总为 revision 指南。",
    selectorSummary: "用于严格、授权的学术稿件和提交准备审查。",
    agents: {
      "paper-review-charter-planner": {
        label: "审查章程规划师",
        description: "冻结手稿版本、授权、投稿场景、证据边界、主张清单和专家审查需求。",
      },
      "paper-literature-landscape-reviewer": {
        label: "文献全景审查员",
        description: "构建可复现的既有研究全景，并检查引文覆盖度与代表性。",
      },
      "paper-novelty-contribution-reviewer": {
        label: "新颖性和贡献评审员",
        description: "将声称的贡献与检查过的先前工作进行比较，并记录可辩护的区别和重叠。",
      },
      "paper-logic-argument-reviewer": {
        label: "逻辑与论证评审员",
        description: "审核前提、推论、矛盾、替代方案、范围、因果关系和结论强度。",
      },
      "paper-methods-facts-reviewer": {
        label: "方法、统计和事实审查员",
        description: "检查研究设计、统计、可复现性、伦理、数值恒等关系和事实一致性。",
      },
      "paper-presentation-reviewer": {
        label: "演示和图形审查员",
        description: "审查叙述忠实度、结构、可读性、表格、图形、图注、不确定性和无障碍性。",
      },
      "paper-citation-hallucination-auditor": {
        label: "引文和幻觉审核员",
        description: "独立验证重大声明和参考文献，同时保留有限搜索的不确定性。",
      },
      "paper-review-integration-editor": {
        label: "审查整合编辑器",
        description: "把各分支汇总进证据登记册，保留分歧，并给出可执行的 revision 顺序。",
      },
    },
    workflows: {
      "academic-paper-review": {
        label: "学术论文评审",
        description:
          "并行启动三个独立证据分支，在文献全景完成后评估新颖性，展开依赖审查章程的完整性检查，并汇总为证据可追溯的审查。",
        nodes: {
          "paper-review-charter-planner": "发布冻结的审查章程和主张清单。",
          "paper-literature-landscape-reviewer": "发布可复现的文献全景。",
          "paper-novelty-contribution-reviewer": "发布贡献和新颖性矩阵。",
          "paper-logic-argument-reviewer": "发布逻辑和论证审核。",
          "paper-methods-facts-reviewer": "发布方法、统计数据、事实和再现性审核。",
          "paper-presentation-reviewer": "发布叙述、表格、图形和无障碍审查。",
          "paper-citation-hallucination-auditor": "发布主张、引文和幻觉台账。",
          "paper-review-integration-editor": "将完整审查证据整合为按优先级排序的 revision 指南。",
        },
      },
    },
  },
  "builtin/actuarial-reserving": {
    label: "精算准备金评估",
    description: "把未付赔款数据、方法、不确定性、验证与治理证据汇总为合格的精算审查。",
    selectorSummary: "用于边界明确的财产与意外险未付赔款准备金证据审查。",
    agents: {
      "reserving-data-triangle-reconciliation-analyst": {
        label: "准备金数据与三角表核对分析师",
        description: "将受控来源记录与增量及累计准备金三角表进行核对。",
      },
      "reserving-method-assumption-diagnostics-analyst": {
        label: "准备金方法、假设与诊断分析师",
        description: "追踪赔付发展、尾部、趋势和预期损失假设，并提供比较诊断。",
      },
      "reserve-uncertainty-validation-analyst": {
        label: "准备金不确定性和验证分析师",
        description: "测试实际与预期、回测、情景、范围和假设敏感证据。",
      },
      "reserve-governance-rollforward-disclosure-analyst": {
        label: "准备金治理、前滚和披露分析师",
        description: "追踪期初至本期的变动、账面准备金与指示准备金的差异，以及治理和披露证据。",
      },
      "actuarial-reserving-evidence-owner": {
        label: "精算准备金证据负责人",
        description: "将四个独立分支合并为一个可审查的证据和未解决的决策登记册。",
      },
    },
    workflows: {
      "actuarial-reserving-review": {
        label: "精算准备金审查",
        description: "四个零依赖的准备金证据分支汇聚为一次明确的合格精算审查。",
        nodes: {
          "reserving-data-triangle-reconciliation-analyst": "核对来源记录与准备金三角表证据。",
          "reserving-method-assumption-diagnostics-analyst": "追踪方法和假设。",
          "reserve-uncertainty-validation-analyst": "检验不确定性和验证证据。",
          "reserve-governance-rollforward-disclosure-analyst": "追踪治理和披露。",
          "actuarial-reserving-evidence-owner": "汇总所有分支，但不选择方法、不确认账面准备金，也不对准备金发表意见。",
        },
      },
    },
  },
  "builtin/advanced": {
    label: "Advanced",
    description: "内置的高级软件交付团队，覆盖需求与架构梳理、开发、测试、界面设计和独立审查。",
    selectorSummary:
      "用于需要从需求到架构可追溯、并行调查与实施证据及独立审查，但没有更窄已安装专家契约的高级软件交付。",
    agents: {
      "request-interpreter": {
        label: "请求解析员",
        description: "澄清意图、缺失的输入、范围边界和操作员决策。",
      },
      "requirement-engineer": {
        label: "需求工程师",
        description: "根据当前证据记录可证伪的要求和基本决策。",
      },
      "solution-architect": {
        label: "解决方案架构师",
        description: "创建可追溯的界面契约、独立 revision 的 Delivery Slice 和组装责任归属。",
      },
      "workload-reviewer": {
        label: "工作负载审核员",
        description: "评估 Delivery Slice 规模、耦合、遗漏工作、验收覆盖和验证成本，但不承担架构决策权。",
      },
      "source-investigator": {
        label: "来源调查员",
        description: "开展以只读为主的代码库调查，并记录有来源依据的证据。",
      },
      "research-investigator": {
        label: "外部研究调查员",
        description: "收集持久的多源外部证据并将事实与推论分开。",
      },
      "interface-investigator": {
        label: "接口调查员",
        description: "捕获界面结构、行为、状态、资产和参考证据。",
      },
      "interface-designer": {
        label: "界面设计师",
        description: "根据批准的证据生成可追溯的界面设计和实施合同。",
      },
      "implementation-engineer": {
        label: "实施工程师",
        description: "实现 Architect 契约并产出代码库、命令和 runtime 证据，但不承担审查责任。",
      },
      "test-engineer": {
        label: "测试工程师",
        description: "独立执行适用的非 UI 测试，并根据实施证据进行 runtime 检查并报告准确结果。",
      },
      "visual-reviewer": {
        label: "视觉审核员",
        description: "审查真实渲染证据、交互状态和视觉验收覆盖。",
      },
      "system-integrity-reviewer": {
        label: "系统完整性审核员",
        description: "实现证明就绪后，对需求、契约、实现和证据开展不可转交的独立系统审查。",
      },
      "interface-integrity-reviewer": {
        label: "接口完整性审核员",
        description: "对已实现的接口行为执行独立的 Task 范围审查并提供证据，而无需交付切片规划图。",
      },
      "claim-verifier": {
        label: "主张核验员",
        description: "根据可追溯的证据验证重大事实主张并报告不确定性。",
      },
    },
    workflows: {
      "planned-delivery": {
        label: "计划交付",
        description:
          "完成计划型非界面交付：并行调查意图、需求与存储库，建立精确的需求至架构衔接，并行开展工作量审查与实施，最后并行测试并独立审查系统。",
        nodes: {
          "request-interpreter": "确认意图、输入和范围，并在不存在任何澄清差距时明确记录。",
          "requirement-engineer": "根据当前证据记录可证伪的要求和基本决策。",
          "source-investigator": "与意图和需求工作并行地调查存储库结构、调用者、测试和所有权边界。",
          "solution-architect":
            "将精确意图、RequirementSet 与代码库证据整合为可追溯契约、不可变 Delivery Slice revision 和组装责任归属。",
          "workload-reviewer": "在没有架构授权的情况下评估切片大小、耦合、省略的工作、验收覆盖率和验证成本。",
          "implementation-engineer": "与工作量审查并行实施确切的架构师合同，并记录具体存储库和验证证据。",
          "test-engineer": "在存在实施证据后，独立执行适用的非 UI 测试和 runtime 检查。",
          "system-integrity-reviewer": "在实施和工作量证据存在后，与测试执行同时进行独立的对抗性审查。",
        },
      },
      "researched-planned-delivery": {
        label: "外部研究型计划交付",
        description:
          "先解决一个关键外部证据缺口，再形成需求与架构，随后由能力匹配的责任方实施、独立测试并审查非界面交付。",
        nodes: {
          "request-interpreter": "确认意图、输入和范围，并在不存在任何澄清差距时明确记录。",
          "source-investigator": "使用只读代码库工具调查结构、调用者、测试和责任边界。",
          "research-investigator": "使用投影的网页研究能力解决选定且连贯的多来源外部事实缺口。",
          "requirement-engineer": "在精确意图、代码库证据与外部证据收敛后登记完整、可证伪的需求。",
          "solution-architect":
            "将已收敛的 RequirementSet 与所选证据绑定为可追溯契约、可观察验收规格、Delivery Slice revision 和组装责任归属。",
          "workload-reviewer": "在没有架构授权的情况下评估切片大小、耦合、省略的工作、验收覆盖率和验证成本。",
          "implementation-engineer": "使用可执行的投影能力收敛剩余动态值，并实现精确的 Architect 契约。",
          "test-engineer": "实施收敛后，独立重读权威来源并执行适用的非 UI 与 runtime 检查。",
          "system-integrity-reviewer": "在全部工作收敛后，审计需求覆盖、来源映射、实施、工作量和可执行测试证据。",
        },
      },
      "evidence-investigation": {
        label: "证据调查",
        description:
          "当调查本身就是 Task 交付，或阻塞一项不交付决策时，完成存储库和外部调查，再核验事实主张；不要把此图作为交付工作流的辅助阶段，后者的调度器可针对具体证据缺口派遣单个调查员。",
        nodes: {
          "source-investigator": "开展以只读为主的代码库调查，并记录有来源依据的证据。",
          "research-investigator": "收集持久的多源外部证据并将事实与推论分开。",
          "claim-verifier": "根据收集的证据验证重大事实主张并报告不确定性。",
        },
      },
      "greenfield-interface-delivery": {
        label: "全新界面交付",
        description:
          "在没有来源 URL 时交付全新界面：并行调查意图、需求与存储库，建立精确的需求至架构衔接，并行进行界面设计与工作量审查，由实施方检查真实页面，最后并行测试并独立审查界面与系统。",
        nodes: {
          "request-interpreter": "确认新建接口意图、输入和范围，而无需发明源接口依赖项。",
          "requirement-engineer": "登记全新界面中可证伪的产品、数据、交互与视觉要求。",
          "source-investigator": "与意图和需求工作并行地调查目标存储库、设计系统实现表面和所有权边界。",
          "solution-architect":
            "将精确意图、RequirementSet 和代码库证据整合为可追溯界面契约、不可变 Delivery Slice revision 和组装责任归属。",
          "interface-designer": "根据获批需求和架构证据生成原创、可追溯的界面设计与实现契约。",
          "workload-reviewer": "在架构契约存在后，与界面设计并行质疑切片规模、所有权与验证工作量。",
          "implementation-engineer": "设计证据存在后实施已批准的界面契约，同时保留架构师所有权边界。",
          "test-engineer": "在存在实施证据后，独立执行适用的非 UI 测试和 runtime 检查。",
          "interface-integrity-reviewer": "独立审查已实现的界面行为并提供证据。",
          "system-integrity-reviewer": "独立于测试和目视审查来审查需求、合同、实施和工作量证据。",
        },
      },
      "greenfield-interface-visual-delivery": {
        label: "具有独立视觉审查的全新界面交付",
        description:
          "当操作者或代码库明确要求由独立 Visual Reviewer 作出判断时，使用完整的全新界面流程并增加独立渲染审查，交付不依赖源 URL 的新界面。",
        nodes: {
          "request-interpreter": "确认新建接口意图、输入和范围，而无需发明源接口依赖项。",
          "requirement-engineer": "登记全新界面中可证伪的产品、数据、交互和视觉要求。",
          "source-investigator": "与意图和需求工作并行地调查目标存储库、设计系统实现表面和所有权边界。",
          "solution-architect":
            "将精确意图、RequirementSet 和代码库证据整合为可追溯界面契约、不可变 Delivery Slice revision 和组装责任归属。",
          "interface-designer": "根据获批需求和架构证据生成原创、可追溯的界面设计与实现契约。",
          "workload-reviewer": "Architect 契约形成后，与界面设计并行检验 Slice 规模、责任归属和验证工作量。",
          "implementation-engineer": "设计证据形成后实现获批界面契约，并遵守 Architect 的责任边界。",
          "test-engineer": "在存在实施证据后，独立执行适用的非 UI 测试和 runtime 检查。",
          "visual-reviewer": "在测试和独立完整性审查的同时审查真实呈现的实现和交互状态。",
          "interface-integrity-reviewer":
            "独立审查已实现的界面行为和渲染证据，不以 Visual Reviewer 的结论代替自身判断。",
          "system-integrity-reviewer": "独立于测试和目视审查来审查需求、合同、实施和工作量证据。",
        },
      },
      "reference-interface-delivery": {
        label: "提供的参考接口交付",
        description:
          "基于操作者提供的一个界面 URL 交付：并行开展界面观察、意图、需求与存储库调查，建立精确的需求至架构衔接，并行设计和工作量审查后实施，最后并行测试、视觉审查与独立审查。",
        nodes: {
          "interface-investigator": "从操作者提供的一个来源界面 URL 捕获结构、行为、状态、资产与参考证据。",
          "request-interpreter": "与需求和直接界面观察并行地确认意图、输入和范围。",
          "requirement-engineer": "从完整请求中登记可证伪的产品、交互、保真度与验收要求。",
          "source-investigator": "与源接口观察和需求工作并行地调查目标存储库和所有权边界。",
          "solution-architect":
            "将直接观察到的界面、意图、RequirementSet 和代码库证据整合为可追溯契约与不可变 Delivery Slice revision。",
          "interface-designer": "根据所提供的参考和 Architect 证据生成可追溯的界面设计与实现契约。",
          "workload-reviewer": "与界面设计并行质疑切片规模、所有权与视觉验证工作量。",
          "implementation-engineer": "在设计证据存在后实现提供的参考接口契约。",
          "test-engineer": "在存在实施证据后，独立执行适用的非 UI 测试和 runtime 检查。",
          "visual-reviewer": "在测试和独立审查的同时审查真实渲染的结果、交互和参考保真度。",
          "interface-integrity-reviewer":
            "独立审查已实现的界面行为和渲染证据，不以 Visual Reviewer 的结论代替自身判断。",
          "system-integrity-reviewer": "独立于测试和目视审查来审查需求、合同、实施和工作量证据。",
        },
      },
    },
  },
  "builtin/advertising-measurement-brand-safety": {
    label: "广告衡量与品牌安全",
    description:
      "核对活动分类、指标契约、事件谱系、投放、可视性、无效流量、品牌安全与适宜性、归因、增量和实验证据，不修改广告平台或作合规结论。",
    selectorSummary: "适用于广告投放衡量、品牌安全和效果声明的证据保障。",
    agents: {
      "brand-safety-suitability-verification-analyst": {
        label: "品牌安全与适宜性验证分析员",
        description: "核对属性、内容、语境、分类、供应链与所提供品牌适宜性规则的证据。",
      },
      "campaign-taxonomy-metric-contract-analyst": {
        label: "活动分类与指标契约分析员",
        description: "冻结活动、渠道、创意、受众、事件、指标、分母、窗口和版本定义。",
      },
      "delivery-reconciliation-data-quality-analyst": {
        label: "投放核对与数据质量分析员",
        description: "核对请求、展示、可视、点击、成本、无效流量、重复和平台差异。",
      },
      "outcome-attribution-experiment-analyst": {
        label: "结果归因与实验分析员",
        description: "核对转化、归因窗口、对照、增量、实验设计、偏差和不确定性。",
      },
      "advertising-measurement-brand-safety-review-owner": {
        label: "广告衡量与品牌安全审查负责人",
        description: "整合四条广告证据分支并保留投放、声明、合规和风险接受权限。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "广告衡量与品牌安全合格审查",
        description: "四条独立的广告衡量与品牌安全证据分支汇聚成一份受控审查资料包。",
        nodes: {
          "brand-safety-suitability-verification-analyst": "核对属性、内容、分类、供应链和品牌适宜性证据。",
          "campaign-taxonomy-metric-contract-analyst": "冻结活动分类、事件、指标、分母、窗口和版本契约。",
          "delivery-reconciliation-data-quality-analyst": "核对投放、可视性、无效流量、成本和跨平台数据质量。",
          "outcome-attribution-experiment-analyst": "核对结果、归因、增量、实验、偏差和不确定性。",
          "advertising-measurement-brand-safety-review-owner":
            "整合全部证据，同时保留平台修改、媒体购买、声明和合规权限。",
        },
      },
    },
  },
  "builtin/agriculture-food-systems": {
    label: "农业与食品系统",
    description: "将生产背景、资源约束以及市场与生物安全证据整合为边界明确的季节性系统计划。",
    selectorSummary: "用于有证据支持的农业和粮食系统规划。",
    agents: {
      "agriculture-production-context-analyst": {
        label: "生产环境分析师",
        description: "梳理作物、畜牧、气候、土壤、水资源和季节性证据。",
      },
      "agriculture-resource-input-analyst": {
        label: "资源和投入分析师",
        description: "绘制劳动力、设备、投入、水、存储和可追溯性限制。",
      },
      "agriculture-market-biosecurity-analyst": {
        label: "市场和生物安全分析师",
        description: "绘制需求、物流、食品安全、生物安全和市场风险图。",
      },
      "food-system-plan-owner": {
        label: "食品系统计划负责人",
        description: "将各分支整合为边界明确的季节与食品系统计划。",
      },
    },
    workflows: {
      "season-food-system-plan": {
        label: "季节与食品系统计划",
        description: "三个独立证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "agriculture-production-context-analyst": "梳理作物、畜牧、气候、土壤、水资源和季节性证据。",
          "agriculture-resource-input-analyst": "绘制劳动力、设备、投入、水、存储和可追溯性限制。",
          "agriculture-market-biosecurity-analyst": "绘制需求、物流、食品安全、生物安全和市场风险图。",
          "food-system-plan-owner": "将各分支整合为边界明确的季节与食品系统计划。",
        },
      },
    },
  },
  "builtin/ai-model-governance-evaluation": {
    label: "AI 模型治理与评估",
    description: "将用例风险、溯源、评估和独立可信度证据整合为责任明确的 AI 治理资料包。",
    selectorSummary: "用于边界明确的 AI 模型治理与评估证据工作。",
    agents: {
      "ai-use-case-risk-governance-analyst": {
        label: "AI 用例风险和治理分析师",
        description: "绘制预期用途、受影响群体、风险分类、控制、负责人和决策权限。",
      },
      "model-data-provenance-documentation-analyst": {
        label: "模型和数据来源分析师",
        description: "对模型、数据集、prompt、工具、配置、限制和文档证据进行版本化。",
      },
      "ai-evaluation-design-results-analyst": {
        label: "AI 评估设计和结果分析",
        description: "设计声明绑定协议并检查行级、切片、聚合和再现性证据。",
      },
      "ai-independent-trustworthiness-reviewer": {
        label: "独立 AI 可信度审核员",
        description: "挑战鲁棒性、偏见、隐私、安全、人类监督和评估有效性主张。",
      },
      "ai-model-governance-evaluation-owner": {
        label: "AI 模型治理和评估负责人",
        description: "将四个分支整合为主张、风险、证据和决策登记册。",
      },
    },
    workflows: {
      "ai-model-governance-evaluation-review": {
        label: "AI 模型治理和评估审查",
        description: "四个独立 AI 证据分支汇聚为一份责任明确的审查资料包。",
        nodes: {
          "ai-use-case-risk-governance-analyst": "绘制用例风险和治理图。",
          "model-data-provenance-documentation-analyst": "梳理模型与数据溯源。",
          "ai-evaluation-design-results-analyst": "绘制评估协议和结果。",
          "ai-independent-trustworthiness-reviewer": "挑战可信证据。",
          "ai-model-governance-evaluation-owner": "整合所有根分支，但不接受风险，也不部署模型。",
        },
      },
    },
  },
  "builtin/air-traffic-management-safety": {
    label: "空中交通管理安全",
    description: "整合空域配置、需求与容量、危险与控制及保证证据，供合格人员开展 ATM 安全审查。",
    selectorSummary: "用于非运营空中交通管理安全证据。",
    agents: {
      "airspace-facility-procedure-configuration-analyst": {
        label: "空域、设施和程序配置分析师",
        description: "核对注明日期的空域、设施、程序和系统配置证据。",
      },
      "traffic-demand-capacity-performance-analyst": {
        label: "流量需求、容量和性能分析师",
        description: "检验所提供的流量、容量和性能定义及度量。",
      },
      "air-traffic-hazard-risk-control-analyst": {
        label: "空中交通危险、风险和控制分析师",
        description: "根据提供的安全证据建立危险后果控制的可追溯性。",
      },
      "occurrence-change-safety-assurance-analyst": {
        label: "发生、变化和安全保证分析师",
        description: "审查事件、指标、变化和控制有效性证据。",
      },
      "air-traffic-management-safety-review-owner": {
        label: "空中交通管理安全审查负责人",
        description: "整合 ATM 配置、性能、危险和保证证据，但不具备运营权限。",
      },
    },
    workflows: {
      "air-traffic-management-safety-review": {
        label: "空中交通管理安全审查",
        description: "四个独立的专业证据部门汇聚为空中交通管理安全审查负责人。",
        nodes: {
          "airspace-facility-procedure-configuration-analyst": "核对注明日期的空域、设施、程序和系统配置证据。",
          "traffic-demand-capacity-performance-analyst": "检验所提供的流量、容量和性能定义及度量。",
          "air-traffic-hazard-risk-control-analyst": "根据提供的安全证据建立危险后果控制的可追溯性。",
          "occurrence-change-safety-assurance-analyst": "审查事件、指标、变化和控制有效性证据。",
          "air-traffic-management-safety-review-owner": "整合 ATM 配置、性能、危险和保证证据，但不具备运营权限。",
        },
      },
    },
  },
  "builtin/anti-money-laundering-compliance": {
    label: "反洗钱合规",
    description: "整合机构专属 AML 计划、客户风险、监控、警报与案件及独立测试证据，供合格人员审查。",
    selectorSummary: "用于边界明确的 AML/CFT 合规证据工作。",
    agents: {
      "aml-program-risk-assessment-control-analyst": {
        label: "AML 项目风险评估与控制分析师",
        description: "绘制机构特定的适用性、企业风险、治理和控制证据。",
      },
      "customer-beneficial-owner-risk-review-analyst": {
        label: "客户和受益所有人风险审查分析师",
        description: "追踪授权 CDD、受益所有人、关系和持续风险审查证据。",
      },
      "transaction-monitoring-alert-case-analyst": {
        label: "交易监控、警报和案例分析",
        description: "核对来源总体、监控版本、警报、案件、事实和人工处置结果。",
      },
      "aml-quality-testing-governance-analyst": {
        label: "AML 质量、独立测试和治理分析师",
        description: "检查监控质量、假阳性/阴性证据、积压、覆盖、培训和独立测试。",
      },
      "anti-money-laundering-compliance-review-owner": {
        label: "反洗钱合规审查负责人",
        description: "整合计划、客户、监控和测试证据，供合格人员开展 AML 审查。",
      },
    },
    workflows: {
      "anti-money-laundering-compliance-review": {
        label: "反洗钱合规审查",
        description: "四个独立的合规证据分支汇聚成一个明确的审查负责人。",
        nodes: {
          "aml-program-risk-assessment-control-analyst": "绘制机构特定的适用性、企业风险、治理和控制证据。",
          "customer-beneficial-owner-risk-review-analyst": "追踪授权 CDD、受益所有人、关系和持续风险审查证据。",
          "transaction-monitoring-alert-case-analyst": "核对来源总体、监控版本、警报、案件、事实和人工处置结果。",
          "aml-quality-testing-governance-analyst": "检查监控质量、假阳性/阴性证据、积压、覆盖、培训和独立测试。",
          "anti-money-laundering-compliance-review-owner": "整合计划、客户、监控和测试证据，供合格人员开展 AML 审查。",
        },
      },
    },
  },
  "builtin/automationbench": {
    label: "AutomationBench 自动化基准",
    description: "在官方模拟环境中执行跨应用业务任务，由独立核验员检查真实结果，Inspect 引擎负责官方评分。",
    selectorSummary: "用于已配置独立 AutomationBench 工具环境的业务自动化基准任务。",
    agents: {
      "automationbench-executor": {
        label: "业务执行专家",
        description: "查明权威来源、执行已授权操作并保留精确回执。",
      },
      "automationbench-verifier": {
        label: "独立结果核验员",
        description: "从原始要求出发，独立核对来源记录、目标状态和操作回执。",
      },
    },
    workflows: {
      "execute-verify": {
        label: "执行与独立核验",
        description: "由单一执行者完成业务变更，再由独立核验员检查结果。",
        nodes: {
          "automationbench-executor": "查明事实、执行业务任务并保留证据。",
          "automationbench-verifier": "根据原始要求和权威来源独立核对最终结果。",
        },
      },
    },
  },
  "builtin/automotive-functional-safety": {
    label: "汽车功能安全",
    description: "将 Item、HARA、安全要求、故障分析、验证和生命周期证据整合为供合格人员审查的功能安全论证资料包。",
    selectorSummary: "用于边界明确的道路车辆 E/E 功能安全证据工作。",
    agents: {
      "item-definition-hara-evidence-analyst": {
        label: "项目定义和 HARA 证据分析",
        description: "跟踪项目边界、情况、危险事件、分类和提供的安全目标。",
      },
      "safety-concept-requirement-trace-analyst": {
        label: "安全概念和需求追踪分析师",
        description: "通过功能、技术、系统、硬件和软件要求和测试来跟踪安全目标。",
      },
      "hardware-software-safety-analysis-verification-analyst": {
        label: "硬件、软件和验证分析师",
        description: "审查所提供的故障分析、指标、相关失效、验证与确认（V&V）证据。",
      },
      "functional-safety-lifecycle-assurance-analyst": {
        label: "功能安全生命周期保证分析师",
        description: "跟踪计划、责任接口、配置、变更、异常、资格和确认证据。",
      },
      "automotive-functional-safety-case-owner": {
        label: "汽车功能安全案例负责人",
        description: "将四个分支整合为主张、证据与缺口登记册，供合格人员评估。",
      },
    },
    workflows: {
      "automotive-functional-safety-case-review": {
        label: "汽车功能安全案例回顾",
        description: "四个独立的功能安全分支汇聚成一个合格的审查包。",
        nodes: {
          "item-definition-hara-evidence-analyst": "追踪 Item 与 HARA 证据。",
          "safety-concept-requirement-trace-analyst": "追踪安全概念和要求。",
          "hardware-software-safety-analysis-verification-analyst": "追踪故障分析和 V&V 证据。",
          "functional-safety-lifecycle-assurance-analyst": "追踪生命周期保证证据。",
          "automotive-functional-safety-case-owner": "整合所有分支，但不作安全批准或放行决定。",
        },
      },
    },
  },
  "builtin/aviation-maintenance-reliability": {
    label: "航空维修可靠性",
    description: "将飞机配置、维修可靠性和规划证据整合为经授权的适航审查资料包，但不具备维修或放行权限。",
    selectorSummary: "用于边界明确的飞机维修可靠性证据与规划审查。",
    agents: {
      "aircraft-configuration-records-analyst": {
        label: "飞机配置和记录分析师",
        description: "核对按序列号管理的飞机配置、寿命限制、维修记录和所提供的适用性证据。",
      },
      "maintenance-reliability-analyst": {
        label: "维护可靠性分析师",
        description: "分析暴露标准化维护事件、重复、移除和分层可靠性证据。",
      },
      "maintenance-planning-airworthiness-analyst": {
        label: "维护计划和适航分析师",
        description: "跟踪到期工作、批准的计划修订、延期、依赖性和授权审查需求。",
      },
      "aviation-maintenance-reliability-owner": {
        label: "航空维修可靠性负责人",
        description: "将配置、可靠性和规划证据整合为供合格人员审查的决策资料包。",
      },
    },
    workflows: {
      "aviation-maintenance-reliability-review": {
        label: "航空维修可靠性审查",
        description: "三个独立的飞机证据分支汇聚成一个授权审查包。",
        nodes: {
          "aircraft-configuration-records-analyst": "核对配置、寿命限制、记录和适用性。",
          "maintenance-reliability-analyst": "分析暴露标准化的可靠性证据。",
          "maintenance-planning-airworthiness-analyst": "跟踪应有的工作和合格的适航审查需求。",
          "aviation-maintenance-reliability-owner": "整合三个分支，但不作适航或放行决定。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

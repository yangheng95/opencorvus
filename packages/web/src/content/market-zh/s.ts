import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/sales-strategy": {
    label: "销售策略与客户研究",
    description: "构建可归因的客户档案、并行的机会与定位分析、经审计的销售策略和实用销售手册。",
    selectorSummary: "适用于需要客户研究、机会优先级、定位和经审计销售手册的边界明确的产品、市场或客户集合。",
    agents: {
      "sales-strategy-planner": {
        label: "销售策略规划员",
        description: "定义销售问题、证据边界、细分市场、决策标准和停止条件。",
      },
      "sales-customer-researcher": {
        label: "销售客户研究员",
        description: "构建可归因的客户、采购者、市场和竞争者证据档案。",
      },
      "sales-opportunity-analyst": {
        label: "销售机会分析员",
        description: "依据契合度、需求、时机、价值、触达能力和交付约束确定细分市场与机会优先级。",
      },
      "sales-positioning-analyst": {
        label: "销售定位分析员",
        description: "制定有证据支持的定位、采购者信息、证明、异议回应和竞争差异化。",
      },
      "sales-strategy-synthesizer": {
        label: "销售策略综合员",
        description: "将机会与定位证据协调成一套有先后顺序的销售策略。",
      },
      "sales-strategy-fact-checker": {
        label: "销售策略事实核查员",
        description: "独立审计策略简报中的来源归属、算术、无依据主张和伦理边界。",
      },
      "sales-playbook-writer": {
        label: "销售手册撰写员",
        description: "解决审计问题并发布规范的销售策略手册。",
      },
    },
    workflows: {
      "sales-strategy-playbook": {
        label: "有证据支持的销售策略手册",
        description:
          "当 Task 已明确产品或服务以及目标市场或客户集合时使用：定义研究章程、构建客户档案，并行分析机会与定位，综合和审计策略，再发布手册。",
        nodes: {
          "sales-strategy-planner": "发布 sales-strategy/research-charter。",
          "sales-customer-researcher": "发布 sales-strategy/customer-dossier。",
          "sales-opportunity-analyst": "发布 sales-strategy/opportunity-analysis。",
          "sales-positioning-analyst": "发布 sales-strategy/positioning-analysis。",
          "sales-strategy-synthesizer": "发布 sales-strategy/strategy-brief。",
          "sales-strategy-fact-checker": "发布 sales-strategy/audit。",
          "sales-playbook-writer": "发布 sales-strategy/playbook。",
        },
      },
    },
  },
  "builtin/satellite-mission-operations": {
    label: "卫星任务运行",
    description:
      "整合有证据边界的航天器遥测、卫星任务计划、地面联络和遥控指令就绪性审查，不具备实时飞行或地面系统权限。",
    selectorSummary: "适用于受来源约束的卫星任务运行证据和合格审查准备。",
    agents: {
      "spacecraft-telemetry-health-state-analyst": {
        label: "航天器遥测健康状态分析员",
        description: "重建受来源约束的遥测、模式、限值集和事件证据，不发布警报或运营诊断。",
      },
      "mission-planning-ground-contact-resource-analyst": {
        label: "任务规划、地面联络与资源分析员",
        description: "检查受来源约束的联络窗口、数据生成、下行容量和资源冲突，不预订过站。",
      },
      "telecommand-procedure-anomaly-readiness-analyst": {
        label: "遥控指令程序与异常就绪性分析员",
        description: "追踪遥控指令程序、授权、演练、抑制、验证和异常证据，不创建或发送指令。",
      },
      "satellite-mission-operations-review-owner": {
        label: "卫星任务运行审查负责人",
        description: "将遥测、计划与联络以及程序与异常分支整合成合格审查资料包，同时保留未决运营决策。",
      },
    },
    workflows: {
      "satellite-mission-operations-review": {
        label: "卫星任务运行审查",
        description: "三条独立的任务运行证据分支汇聚成一项受控审查。",
        nodes: {
          "spacecraft-telemetry-health-state-analyst": "重建遥测、健康、模式和事件证据。",
          "mission-planning-ground-contact-resource-analyst": "检查联络、任务计划、缓冲区和资源证据。",
          "telecommand-procedure-anomaly-readiness-analyst": "追踪程序、授权、验证和异常就绪性证据。",
          "satellite-mission-operations-review-owner": "整合所有分支，不具备飞行、地面或安全权限。",
        },
      },
    },
  },
  "builtin/scientific-research-design": {
    label: "科学研究设计",
    description: "将证据格局、竞争假设以及严谨性或伦理分析整合成可复现的研究决策登记册。",
    selectorSummary: "适用于具备证据意识的科学构思和研究设计决策。",
    agents: {
      "research-evidence-landscape-analyst": {
        label: "研究证据格局分析员",
        description: "映射边界明确的文献，以及支持和反对候选方向的证据。",
      },
      "research-hypothesis-alternatives-analyst": {
        label: "假设备选方案分析员",
        description: "生成可检验的备选假设、预测和否证性观察。",
      },
      "research-rigor-ethics-analyst": {
        label: "研究严谨性与伦理分析员",
        description: "映射偏倚、可行性、安全、隐私、伦理和监管关口。",
      },
      "research-decision-integrator": {
        label: "研究决策整合员",
        description: "将证据、备选假设和关口整合成可复现的研究登记册。",
      },
    },
    workflows: {
      "research-design-decision-register": {
        label: "研究设计决策登记册",
        description: "独立的证据、假设和严谨性分支汇聚成一份决策登记册。",
        nodes: {
          "research-evidence-landscape-analyst": "映射当前证据和检索边界。",
          "research-hypothesis-alternatives-analyst": "生成可检验的竞争性解释。",
          "research-rigor-ethics-analyst": "映射严谨性、安全和审查关口。",
          "research-decision-integrator": "将所有分支整合进研究登记册。",
        },
      },
    },
  },
  "builtin/securities-post-trade-operations": {
    label: "证券交易后运营",
    description: "整合交易捕获、清算、托管、结算和差异证据，供合格的交易后审查。",
    selectorSummary: "适用于边界明确的证券交易后证据，不执行交易或转移资产。",
    agents: {
      "trade-capture-allocation-confirmation-analyst": {
        label: "交易捕获、分配与确认分析员",
        description: "核对交易捕获、分配、确认和肯定证据。",
      },
      "clearing-netting-obligation-analyst": {
        label: "清算、轧差与义务分析员",
        description: "追踪清算资格、匹配、轧差和由此产生的义务。",
      },
      "custody-dvp-settlement-analyst": {
        label: "托管、券款对付与结算分析员",
        description: "追踪托管指令、证券与现金腿和结算证据。",
      },
      "settlement-fail-break-control-analyst": {
        label: "结算失败与差异控制分析员",
        description: "审查结算失败、证券与现金差异、账龄、例外和控制证据。",
      },
      "securities-post-trade-operations-review-owner": {
        label: "证券交易后运营审查负责人",
        description: "整合生命周期证据，不下达指令、执行结算或转移证券与现金。",
      },
    },
    workflows: {
      "securities-post-trade-operations-review": {
        label: "证券交易后运营审查",
        description: "四条独立专业证据分支汇聚至证券交易后运营审查负责人。",
        nodes: {
          "trade-capture-allocation-confirmation-analyst": "核对交易捕获、分配、确认和肯定证据。",
          "clearing-netting-obligation-analyst": "追踪清算资格、匹配、轧差和由此产生的义务。",
          "custody-dvp-settlement-analyst": "追踪托管指令、证券与现金腿和结算证据。",
          "settlement-fail-break-control-analyst": "审查结算失败、证券与现金差异、账龄、例外和控制证据。",
          "securities-post-trade-operations-review-owner": "整合生命周期证据，不下达指令、执行结算或转移证券与现金。",
        },
      },
    },
  },
  "builtin/semiconductor-yield-engineering": {
    label: "半导体良率工程",
    description: "将批次、晶圆与裸片谱系、空间良率和 SPC 证据整合成受控的异常审查资料包，不具备工艺或处置权限。",
    selectorSummary: "适用于边界明确的半导体良率、SPC 和异常证据审查。",
    agents: {
      "yield-genealogy-data-quality-analyst": {
        label: "良率谱系与数据质量分析员",
        description: "核对产品、批次、晶圆、裸片、工艺和测试谱系以及合格分母。",
      },
      "wafer-spatial-bin-parametric-analyst": {
        label: "晶圆空间、Bin 与参数分析员",
        description: "分析良率分母、Bin 核对、晶圆特征和参数证据。",
      },
      "process-spc-excursion-analyst": {
        label: "工艺 SPC 与异常分析员",
        description: "评估合格控制基线、能力证据、设备相关性和异常假设。",
      },
      "semiconductor-yield-excursion-owner": {
        label: "半导体良率异常负责人",
        description: "将谱系、空间良率和 SPC 证据整合成合格的处置审查资料包。",
      },
    },
    workflows: {
      "semiconductor-yield-excursion-review": {
        label: "半导体良率异常审查",
        description: "三条独立良率工程分支汇聚成一份证据与合格审查资料包。",
        nodes: {
          "yield-genealogy-data-quality-analyst": "核对谱系、revision、复测状态和良率分母。",
          "wafer-spatial-bin-parametric-analyst": "分析 Bin、晶圆空间和参数证据。",
          "process-spc-excursion-analyst": "评估 SPC 基线、能力、设备比较和假设。",
          "semiconductor-yield-excursion-owner": "整合三个分支，不作暂停、放行、报废、返工或工艺变更决定。",
        },
      },
    },
  },
  "builtin/seo-geo": {
    label: "SEO 与生成式引擎优化",
    description: "开展证据驱动的搜索与生成式发现研究、技术与内容分析以及有优先级的优化规划。",
    selectorSummary: "使用带日期的证据诊断和改善搜索引擎与生成式引擎的可发现性。",
    agents: {
      "seo-geo-planner": {
        label: "SEO 与 GEO 规划员",
        description: "定义发现范围、目标、问题、证据和验收指标。",
      },
      "seo-geo-source-researcher": {
        label: "发现来源研究员",
        description: "根据第一方页面、搜索指南、观察结果和权威来源构建当前档案。",
      },
      "seo-geo-search-analyst": {
        label: "搜索优化分析员",
        description: "通过可复现观察分析技术和内容的搜索可发现性。",
      },
      "seo-geo-generative-analyst": {
        label: "生成式发现分析员",
        description: "分析实体清晰度、答案可提取性、来源佐证和当前生成式发现证据。",
      },
      "seo-geo-strategist": {
        label: "可发现性策略综合员",
        description: "将搜索与生成式证据整合成一套有优先级的实施和衡量策略。",
      },
      "seo-geo-fact-checker": {
        label: "SEO 与 GEO 事实核查员",
        description: "审计证据、观察、建议机制、日期、范围和无依据的排名主张。",
      },
      "seo-geo-plan-writer": {
        label: "SEO 与 GEO 优化计划撰写员",
        description: "负责经修正的规范优化计划和交互式交付。",
      },
    },
    workflows: {
      "search-generative-discovery-plan": {
        label: "搜索与生成式发现计划",
        description:
          "具有约束力的 SEO 与生成式引擎优化工作流。每个节点恰好运行一次；独立分支并发启动，汇合节点等待全部前置节点。",
        nodes: {
          "seo-geo-planner": "定义发现范围、目标、问题、证据和验收指标。",
          "seo-geo-source-researcher": "根据第一方页面、搜索指南、观察结果和权威来源构建当前档案。",
          "seo-geo-search-analyst": "通过可复现观察分析技术和内容的搜索可发现性。",
          "seo-geo-generative-analyst": "分析实体清晰度、答案可提取性、来源佐证和当前生成式发现证据。",
          "seo-geo-strategist": "将搜索与生成式证据整合成一套有优先级的实施和衡量策略。",
          "seo-geo-fact-checker": "审计证据、观察、建议机制、日期、范围和无依据的排名主张。",
          "seo-geo-plan-writer": "负责经修正的规范优化计划和交互式交付。",
        },
      },
    },
  },
  "builtin/service-reliability-incident-operations": {
    label: "服务可靠性与事件运营",
    description:
      "将服务级别、可观测性、告警质量、事件协同、交接、事件后学习和行动证据整合成边界明确的可靠性审查资料包。",
    selectorSummary: "适用于有来源依据的服务可靠性与事件证据，不执行生产缓解、严重级别宣告、呼叫或对外沟通。",
    agents: {
      "reliability-sli-slo-error-budget-analyst": {
        label: "可靠性 SLI、SLO 与错误预算分析员",
        description: "核对服务边界、服务级别指标与目标定义、测量、窗口、排除项和错误预算证据。",
      },
      "reliability-observability-alert-quality-analyst": {
        label: "可靠性可观测性与告警质量分析员",
        description: "映射遥测、埋点、查询、告警状态、路由证据、盲区和信号质量。",
      },
      "reliability-incident-coordination-handoff-analyst": {
        label: "可靠性事件协同与交接分析员",
        description: "构建有证据来源的事件时间线、影响记录、角色台账、决策日志和交接上下文，不具备指挥权限。",
      },
      "reliability-postincident-learning-action-analyst": {
        label: "可靠性事件后学习与行动分析员",
        description: "区分观察、促成因素、假设、反证、经验和有负责人的行动证据。",
      },
      "service-reliability-incident-review-owner": {
        label: "服务可靠性事件审查负责人",
        description: "整合 SLO、可观测性、事件、交接、学习和行动证据，同时保留人工运营权限。",
      },
    },
    workflows: {
      "service-reliability-incident-review": {
        label: "服务可靠性事件审查",
        description: "四条独立的可靠性与事件证据分支汇聚成一份边界明确的合格审查资料包。",
        nodes: {
          "reliability-sli-slo-error-budget-analyst": "核对服务边界、SLI/SLO 定义、窗口、排除项和错误预算证据。",
          "reliability-observability-alert-quality-analyst": "映射遥测、查询、告警、路由、盲区和信号质量。",
          "reliability-incident-coordination-handoff-analyst":
            "构建事件时间线、影响、角色、决策和交接证据，不具备运营指挥权。",
          "reliability-postincident-learning-action-analyst": "构建无责的促成因素、反证、学习和行动记录。",
          "service-reliability-incident-review-owner":
            "整合所有四条分支，保留冲突和未知项，并将每项生产决策交由获授权响应人员处理。",
        },
      },
    },
  },
  "builtin/sports-performance-analysis": {
    label: "运动表现分析",
    description: "将训练暴露与负荷、表现测试与可靠性，以及可用性与身心状态证据整合成结合个人情境的表现审查。",
    selectorSummary: "适用于边界明确的运动员表现证据分析，不具备医疗或教练权限。",
    agents: {
      "training-exposure-load-analyst": {
        label: "训练暴露与负荷分析员",
        description: "核对训练和比赛暴露以及带版本的内部与外部负荷指标。",
      },
      "performance-testing-analyst": {
        label: "表现测试与可靠性分析员",
        description: "检查方案可比性、测量误差、可靠性和有依据的个体变化。",
      },
      "availability-wellbeing-analyst": {
        label: "可用性与身心状态分析员",
        description: "映射可用性、自报身心状态、症状、旅行和恢复情境，不作诊断。",
      },
      "sports-performance-review-owner": {
        label: "运动表现审查负责人",
        description: "将暴露、测试和身心状态证据整合成边界明确的假设和合格决策关口。",
      },
    },
    workflows: {
      "sports-performance-review": {
        label: "运动表现审查",
        description: "三条独立运动员表现证据分支汇聚成一份审查资料包。",
        nodes: {
          "training-exposure-load-analyst": "结合数据质量证据核对暴露以及内部与外部负荷。",
          "performance-testing-analyst": "检查测试方案的可比性、可靠性、误差和个体变化。",
          "availability-wellbeing-analyst": "映射可用性以及自报的身心状态、症状、旅行和恢复情境。",
          "sports-performance-review-owner": "将所有分支整合成情境化的表现证据和审查关口。",
        },
      },
    },
  },
  "builtin/squad-sdk": {
    label: "生成 Expert Squad",
    description: "依据证据导入异构算法，生成项目自有、可追溯的专家团，并完成独立契约审查。",
    selectorSummary: "适用于导入外部异构 Agent 算法，或通过规范 SDK 设计、验证并安装新的 OpenCorvus Expert Squad。",
    agents: {
      "squad-sdk-source-analyst": {
        label: "生成 Expert Squad 来源分析员",
        description: "提取源算法、领域边界、参与者、证据流、资源、可移植性约束和验收契约。",
      },
      "squad-sdk-planner": {
        label: "生成 Expert Squad 规划师",
        description: "发布包边界、优先扁平的 Planner/并行 worker 拓扑、资源闭包和验收分配。",
      },
      "squad-sdk-import-analyst": {
        label: "生成 Expert Squad 导入分析员",
        description: "检查外部 Squad 的成员、指令、Skill 闭包、MCP 能力、映射证据和可移植性阻塞项。",
      },
      "squad-sdk-contract-reviewer": {
        label: "生成 Expert Squad 契约审查员",
        description: "依据来源证据和包不变量，独立验证完整的创作蓝图或导入映射。",
      },
    },
    workflows: {
      "sdk-authoring": {
        label: "生成 Expert Squad 创作",
        description: "提取领域算法，设计一份规范的包蓝图，独立验证，再通过 SDK 创作工具将其具体化。",
        nodes: {
          "squad-sdk-planner": "发布规范包蓝图、并行 worker 分区与验收分配。",
          "source-analysis": "发布源算法和包边界证据。",
          "contract-review": "发布对准确蓝图的独立正向验证。",
        },
      },
      "heterogeneous-import": {
        label: "异构 Squad 导入",
        description: "检查外部 Squad 和预览证据，修复映射，独立验证准确 digest，再执行一次导入。",
        nodes: {
          "squad-sdk-planner": "发布导入边界、映射责任和验收分配。",
          "import-analysis": "发布所选外部 Squad 的来源、可移植性和映射分析。",
          "contract-review": "发布对无阻塞预览和准确映射的独立正向验证。",
        },
      },
    },
  },
  "builtin/student-financial-aid-administration": {
    label: "学生资助管理",
    description:
      "整理带来源版本的学生资助申请、核验、学业、就读成本、资助组合、授予、发放、对账和例外证据，不作资格裁定，也不具备资金划转权限。",
    selectorSummary: "适用于为获授权院校审查准备受控的学生资助管理证据。",
    agents: {
      "aid-applicant-isir-verification-analyst": {
        label: "学生资助申请人 ISIR 核验分析员",
        description: "冻结申请人 token、资助年度、FAFSA/ISIR 交易以及所提供的核验与信息冲突证据。",
      },
      "aid-academic-cost-packaging-analyst": {
        label: "学生资助学业、就读成本与资助组合分析员",
        description: "追踪所提供的项目、校历、注册、就读成本、资助需求输入、政策和资助组合计算。",
      },
      "aid-award-disbursement-reconciliation-analyst": {
        label: "学生资助授予、发放与对账分析员",
        description: "核对所提供的资助授予、发起、发放、学生账户和项目资金记录，不划转资金。",
      },
      "aid-sap-return-overaward-exception-analyst": {
        label: "学生资助 SAP、退还、超额资助与例外分析员",
        description: "为 SAP、退学与资金退还、超额资助和信息冲突问题建立受来源约束的时间线。",
      },
      "student-financial-aid-administration-review-owner": {
        label: "学生资助管理审查负责人",
        description: "将申请、学业与资助组合、发放和例外证据整合成获授权的学生资助管理审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "学生资助管理合格审查",
        description: "各条独立的专业证据分支汇聚成一项受控的学生资助管理审查。",
        nodes: {
          "aid-applicant-isir-verification-analyst":
            "冻结申请人 token、资助年度、FAFSA/ISIR 交易以及所提供的核验与信息冲突证据。",
          "aid-academic-cost-packaging-analyst":
            "追踪所提供的项目、校历、注册、就读成本、资助需求输入、政策和资助组合计算。",
          "aid-award-disbursement-reconciliation-analyst":
            "核对所提供的资助授予、发起、发放、学生账户和项目资金记录，不划转资金。",
          "aid-sap-return-overaward-exception-analyst":
            "为 SAP、退学与资金退还、超额资助和信息冲突问题建立受来源约束的时间线。",
          "student-financial-aid-administration-review-owner":
            "将申请、学业与资助组合、发放和例外证据整合成获授权的学生资助管理审查资料包。",
        },
      },
    },
  },
  "builtin/supply-chain-logistics": {
    label: "供应链物流",
    description: "将需求、库存、运输和中断证据整合成权责明确的物流控制塔计划。",
    selectorSummary: "适用于有证据支持的物流情景规划。",
    agents: {
      "logistics-demand-inventory-analyst": {
        label: "需求与库存分析员",
        description: "检验需求、预测、库存、服务和交付周期假设。",
      },
      "logistics-transport-constraints-analyst": {
        label: "运输约束分析员",
        description: "映射线路、运输方式、容量、交接、成本假设和海关依赖。",
      },
      "logistics-disruption-risk-analyst": {
        label: "中断风险分析员",
        description: "构建有证据支持的中断情景、触发条件和应急方案。",
      },
      "logistics-plan-owner": {
        label: "物流计划负责人",
        description: "将所有分支整合成权责明确的控制塔计划。",
      },
    },
    workflows: {
      "logistics-control-tower-plan": {
        label: "物流控制塔计划",
        description: "三条独立物流分支汇聚成一份计划。",
        nodes: {
          "logistics-demand-inventory-analyst": "映射需求与库存证据。",
          "logistics-transport-constraints-analyst": "映射运输约束。",
          "logistics-disruption-risk-analyst": "映射中断情景。",
          "logistics-plan-owner": "整合已完成的分支报告。",
        },
      },
    },
  },
} satisfies PublicSquadZhTranslationMap

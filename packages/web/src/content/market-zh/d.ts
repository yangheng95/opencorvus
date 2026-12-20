import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"

export default {
  "builtin/dam-safety-surveillance-assurance": {
    label: "大坝安全监测保证",
    description:
      "对大坝设施配置、检查、仪器监测、性能、潜在失效模式和控制证据提供保证，但不具备运营、工程放行或应急处置权限。",
    selectorSummary: "用于准备受来源约束的大坝检查与监测证据，供合格的大坝安全人员审查。",
    agents: {
      "dam-configuration-authority-consequence-analyst": {
        label: "大坝配置、权限与后果分析师",
        description: "固化大坝身份、结构、设计与改造权限、荷载背景和所提供的后果分类。",
      },
      "dam-inspection-condition-defect-analyst": {
        label: "大坝检查、状况与缺陷分析师",
        description: "将目视、测量和无损检测观测对应到精确位置、尺寸、比较结果和限制条件。",
      },
      "dam-instrumentation-performance-surveillance-analyst": {
        label: "大坝仪器、性能与监测分析师",
        description: "核对仪器健康状态、读数、换算、环境与荷载协变量以及获授权的行为基线。",
      },
      "dam-potential-failure-mode-control-analyst": {
        label: "大坝潜在失效模式与控制分析师",
        description: "追踪所提供的潜在失效模式、证据、检测控制、行动和验证，但不接受风险。",
      },
      "dam-safety-surveillance-review-owner": {
        label: "大坝安全监测审查负责人",
        description: "将配置、检查、仪器监测以及失效模式与控制证据整合为合格的大坝安全审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "大坝安全监测保证合格审查",
        description: "各独立专业证据分支汇聚为一次受控的大坝安全监测保证审查。",
        nodes: {
          "dam-configuration-authority-consequence-analyst":
            "固化大坝身份、结构、设计与改造权限、荷载背景和所提供的后果分类。",
          "dam-inspection-condition-defect-analyst":
            "将目视、测量和无损检测观测对应到精确位置、尺寸、比较结果和限制条件。",
          "dam-instrumentation-performance-surveillance-analyst":
            "核对仪器健康状态、读数、换算、环境与荷载协变量以及获授权的行为基线。",
          "dam-potential-failure-mode-control-analyst":
            "追踪所提供的潜在失效模式、证据、检测控制、行动和验证，但不接受风险。",
          "dam-safety-surveillance-review-owner":
            "将配置、检查、仪器监测以及失效模式与控制证据整合为合格的大坝安全审查资料包。",
        },
      },
    },
  },
  "builtin/data-analysis": {
    label: "数据分析与商业洞察",
    description: "将边界明确的运营数据转化为可复现的绩效与细分分析、经审计的商业洞察和可执行的运营报告。",
    selectorSummary: "用于需要指标核对、并行绩效与细分分析以及经审计决策报告的边界明确的运营数据集。",
    agents: {
      "data-analysis-planner": {
        label: "数据分析规划师",
        description: "定义业务问题、指标、数据集边界、比较计划和停止条件。",
      },
      "data-analysis-data-steward": {
        label: "数据分析 数据管家",
        description: "构建包含溯源、粒度、质量发现和指标核对的标准化数据资料集。",
      },
      "data-analysis-performance-analyst": {
        label: "数据分析绩效分析师",
        description: "根据已接受的档案分析趋势、差异、效率和运营绩效。",
      },
      "data-analysis-segment-analyst": {
        label: "数据分析细分分析师",
        description: "从已接受的档案中分析群组、区域、渠道、产品或客户群。",
      },
      "data-analysis-insight-synthesizer": {
        label: "数据分析洞察合成器",
        description: "将两个分析分支核对并整合为按优先级排序的洞察和运营行动序列。",
      },
      "data-analysis-fact-checker": {
        label: "数据分析事实核查员",
        description: "根据其计算、来源、定义和限制独立检查综合摘要。",
      },
      "data-analysis-report-writer": {
        label: "数据分析报告编写者",
        description: "解决审计问题并发布规范的运营洞察报告。",
      },
    },
    workflows: {
      "operating-insight-report": {
        label: "经审计的运营洞察报告",
        description:
          "当 Task 提供边界明确的运营数据和指标定义时使用：定义分析、整理数据资料集、并行分析绩效和细分、综合并审计洞察，再发布报告。",
        nodes: {
          "data-analysis-planner": "发布数据分析/分析宪章。",
          "data-analysis-data-steward": "发布数据分析/数据档案。",
          "data-analysis-performance-analyst": "发布数据分析/性能分析。",
          "data-analysis-segment-analyst": "发布数据分析/细分分析。",
          "data-analysis-insight-synthesizer": "发布数据分析/见解简报。",
          "data-analysis-fact-checker": "发布数据分析/审计。",
          "data-analysis-report-writer": "发布数据分析/报告。",
        },
      },
    },
  },
  "builtin/data-engineering-reliability": {
    label: "数据工程可靠性",
    description: "将契约、重放安全性和可观测性分析整合为有证据支持的数据产品发布资料包。",
    selectorSummary: "用于可靠的数据产品和管道发布规划。",
    agents: {
      "data-contract-analyst": {
        label: "数据合约分析师",
        description: "定义源、输出、沿袭和兼容性契约。",
      },
      "data-pipeline-resilience-analyst": {
        label: "管道弹性分析师",
        description: "分析幂等性、重放、回填、排序和回滚。",
      },
      "data-observability-analyst": {
        label: "数据可观测性分析师",
        description: "定义质量证据、服务指标、警报和所有权。",
      },
      "data-release-integrator": {
        label: "数据发布集成商",
        description: "将契约、韧性和可观测性整合为一份发布资料包。",
      },
    },
    workflows: {
      "data-product-release-pack": {
        label: "数据产品发布包",
        description: "三个独立的可靠性分支汇聚成一个受控发布包。",
        nodes: {
          "data-contract-analyst": "定义合约和消费者。",
          "data-pipeline-resilience-analyst": "分析重放和失败行为。",
          "data-observability-analyst": "定义可观察性和质量证据。",
          "data-release-integrator": "将所有分支整合为发布资料包。",
        },
      },
    },
  },
  "builtin/deep-research": {
    label: "深度研究",
    description: "从多视角来源发现、证据整理和有依据的大纲，到带引文的草稿、独立引文审查与精炼的长篇报告。",
    selectorSummary: "用于需要多种视角、深度来源发掘、引文、综合分析和高质量报告的广泛或有争议的研究问题。",
    agents: {
      "deep-research-planner": {
        label: "深度研究规划师",
        description: "定义研究问题、受众、视角图、来源政策、可交付成果和停止条件。",
      },
      "deep-research-knowledge-curator": {
        label: "深度研究知识整理员",
        description: "发现不同的观点，提出特定观点的问题，并建立引用的证据档案。",
      },
      "deep-research-outline-editor": {
        label: "深度研究大纲编辑",
        description: "将选定的证据转换为具有章节级证据分配的连贯、非冗余的层次结构。",
      },
      "deep-research-draft-writer": {
        label: "深度研究草稿撰写员",
        description: "撰写完整、有来源依据的草稿，使文内引文对应到整理后的来源索引。",
      },
      "deep-research-citation-reviewer": {
        label: "深度研究引文审查员",
        description: "独立审计引文是否支持主张、来源质量、覆盖、位置、综合质量和不确定性。",
      },
      "deep-research-report-writer": {
        label: "深度研究报告撰写者",
        description: "落实独立审查意见，并发布规范的 Markdown 与可见的最终研究报告。",
      },
    },
    workflows: {
      "multi-perspective-report": {
        label: "多视角深度研究报告",
        description:
          "界定问题，整理以多视角为主线的证据，构建有依据的大纲，撰写带引文的草稿，审查引文，并发布一份高质量报告。",
        nodes: {
          "deep-research-planner": "发布边界明确的研究章程和视角计划。",
          "deep-research-knowledge-curator": "发布多视角证据档案。",
          "deep-research-outline-editor": "发布有证据的文章大纲。",
          "deep-research-draft-writer": "发布完整的带引文草稿。",
          "deep-research-citation-reviewer": "发布独立的引文与综合审查结果。",
          "deep-research-report-writer": "发布规范的 Markdown 和可见的最终报告。",
        },
      },
    },
  },
  "builtin/digital-accessibility-assurance": {
    label: "数字无障碍保证",
    description:
      "对数字无障碍清单、WCAG 成功准则映射、语义、键盘、辅助技术、视觉、媒体、认知、人工检查和整改证据提供保证，但不具备符合性认定或法律决定权。",
    selectorSummary: "用于准备可复现的数字无障碍证据和整改验证，供合格人员审查。",
    agents: {
      "accessibility-scope-inventory-analyst": {
        label: "无障碍范围与清单分析师",
        description: "固化用户旅程、状态、build、locale、技术、标准与政策来源以及测试矩阵。",
      },
      "accessibility-semantics-keyboard-assistive-analyst": {
        label: "无障碍语义、键盘与辅助技术分析师",
        description: "产出语义、键盘、焦点、表单、状态和辅助技术证据。",
      },
      "accessibility-visual-media-cognitive-analyst": {
        label: "无障碍视觉、媒体与认知分析师",
        description: "测量对比度、重排、视觉呈现、动态效果、时间限制、媒体替代和认知一致性证据。",
      },
      "accessibility-manual-user-remediation-verification-analyst": {
        label: "人工检查、用户研究与整改验证分析师",
        description: "追踪人工检查规程、经授权采集的残障用户证据、整改版本、复测、回归和例外。",
      },
      "digital-accessibility-assurance-review-owner": {
        label: "数字无障碍保证审查负责人",
        description: "将范围、语义与键盘、视觉与媒体以及人工检查与整改证据整合为合格的无障碍审查资料包。",
      },
    },
    workflows: {
      "qualified-review": {
        label: "数字无障碍保证合格审查",
        description: "各独立专业证据分支汇聚为一次受控的数字无障碍保证审查。",
        nodes: {
          "accessibility-scope-inventory-analyst":
            "固化用户旅程、状态、build、locale、技术、标准与政策来源以及测试矩阵。",
          "accessibility-semantics-keyboard-assistive-analyst": "产出语义、键盘、焦点、表单、状态和辅助技术证据。",
          "accessibility-visual-media-cognitive-analyst":
            "测量对比度、重排、视觉呈现、动态效果、时间限制、媒体替代和认知一致性证据。",
          "accessibility-manual-user-remediation-verification-analyst":
            "追踪人工检查规程、经授权采集的残障用户证据、整改版本、复测、回归和例外。",
          "digital-accessibility-assurance-review-owner":
            "将范围、语义与键盘、视觉与媒体以及人工检查与整改证据整合为合格的无障碍审查资料包。",
        },
      },
    },
  },
  "builtin/digital-forensics-incident-investigation": {
    label: "数字取证事件调查",
    description: "整合经授权的数字证据保全、端点与云 Artifact、时间线和假设证据，供合格人员开展 DFIR 审查。",
    selectorSummary: "用于边界明确的数字取证事件证据工作，不执行实时采集、遏制或归因。",
    agents: {
      "digital-evidence-authority-preservation-analyst": {
        label: "数字证据授权与保全分析师",
        description: "固化调查授权、事项范围、法定保全、系统、保管责任人、许可方法和证据保管要求。",
      },
      "endpoint-memory-disk-artifact-analyst": {
        label: "端点、内存和磁盘 Artifact 分析师",
        description: "检查所提供的端点、内存镜像和磁盘镜像 Artifact 观察结果，并保留工具与解析器溯源。",
      },
      "network-cloud-identity-artifact-analyst": {
        label: "网络、云和身份 Artifact 分析师",
        description: "将所提供的网络、云审计和跨帐户、设备、会话和服务的身份 Artifact 关联起来。",
      },
      "incident-timeline-hypothesis-corroboration-analyst": {
        label: "事件时间线、假设和佐证分析师",
        description: "构建标准化且保留来源信息的事件时间线，并检验相互竞争的事件假设。",
      },
      "digital-forensics-incident-evidence-owner": {
        label: "数字取证事件证据负责人",
        description: "将授权范围、端点、分布式 Artifact 和时间线假设整合为保留矛盾的审查资料包。",
      },
    },
    workflows: {
      "digital-forensics-incident-review": {
        label: "数字取证事件调查审查",
        description: "四个独立证据起点汇聚至一名职责明确的合格审查负责人。",
        nodes: {
          "digital-evidence-authority-preservation-analyst":
            "固化调查授权、事项范围、法定保全、系统、保管责任人、许可方法和证据保管要求。",
          "endpoint-memory-disk-artifact-analyst":
            "检查所提供的端点、内存镜像和磁盘镜像 Artifact 观察结果，并保留工具与解析器溯源。",
          "network-cloud-identity-artifact-analyst":
            "将所提供的网络、云审计和跨帐户、设备、会话和服务的身份 Artifact 关联起来。",
          "incident-timeline-hypothesis-corroboration-analyst":
            "构建标准化且保留来源信息的事件时间线，并检验相互竞争的事件假设。",
          "digital-forensics-incident-evidence-owner":
            "将授权范围、端点、分布式 Artifact 和时间线假设整合为保留矛盾的审查资料包。",
        },
      },
    },
  },
  "builtin/dynamic": {
    label: "Dynamic 动态团队",
    description:
      "根据当前任务组建临时专家团队，明确成员职责与能力范围，并依据执行证据推进工作。",
    selectorSummary: "用于需要按本轮请求快速生成成员分工和工作流描述的调查、规划、实现、审查与综合任务。",
    agents: {
      "dynamic-generalist": {
        label: "Dynamic 通用成员",
        description: "在独立会话中以只读方式开展规划、调查、代码分析、视觉检查或综合研判。",
      },
      "dynamic-builder": {
        label: "Dynamic 交付成员",
        description: "按构建环境的工作树和产物约定，承担实现、仓库修改或具体交付工作。",
      },
      "dynamic-verifier": {
        label: "Dynamic 独立验证成员",
        description: "独立执行验证、测试、基准测试、计算、浏览器检查或视觉验收，不具备仓库文件编辑工具。",
      },
    },
    workflows: {},
  },
} satisfies PublicSquadZhTranslationMap

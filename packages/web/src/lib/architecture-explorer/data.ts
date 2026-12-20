import type { ArchCopy, ArchDomain, ArchLocale, ArchView, EngineArtifactKind, LocalizedText } from "./types"

export const highlightedArtifactKinds = [
  "dispatch_lineage",
  "build_host_observation",
  "host_verification_observation",
  "visual_feedback_verification",
  "visual_review",
  "integrity_review",
  "task_root_ingress_disposition",
  "agent_coordination_request",
  "agent_coordination_response",
  "agent_coordination_action",
] as const satisfies readonly EngineArtifactKind[]

const schedulerTools: LocalizedText = {
  en: "The scheduler calls dispatch_agent for one projected agent, dispatch_agents for a group and manage_task for Task lifecycle actions.",
  zh: "调度器通过 dispatch_agent 分派单个投影智能体，通过 dispatch_agents 批量分派，通过 manage_task 管理任务生命周期。",
}

const dispatchAdapters: LocalizedText = {
  en: "The runtime resolves dispatch targets through internal adapters such as frontend_research, frontend_design, analyze_intent, requirements, architect, workload_analysis, build, visual_qa, integrity and fact_check. These identifiers are private to the runtime.",
  zh: "运行时通过 frontend_research、frontend_design、analyze_intent、requirements、architect、workload_analysis、build、visual_qa、integrity、fact_check 等内部适配器解析分派目标。这些标识仅在运行时内部使用。",
}

const browserPreviewModes: LocalizedText = {
  en: "Browser Preview can show a live browser session, a native desktop preview, an embedded web page or persisted Task evidence. The web host checks whether the page allows embedding and shows a link card when it cannot be embedded.",
  zh: "浏览器预览可展示实时浏览器会话、桌面原生预览、网页内嵌页面或已持久化的任务证据。网页端先检查页面是否允许嵌入，无法嵌入时展示链接卡片。",
}

export const architectureCopy: Record<ArchLocale, ArchCopy> = {
  en: {
    searchPlaceholder: "Try: integrity_review, cardTreeStore, BuildAgent, agent_coordination",
    selectedComponent: "Selected component",
    selectedDomain: "Selected domain",
    responsibilities: "Responsibilities",
    boundaries: "Boundaries",
    sourcePaths: "Source paths",
    durableRecords: "Durable records",
    relatedContracts: "Related contracts",
    selectionPath: "Selection path",
    noSearch: "No current architecture item matches this search.",
    statLabels: ["current runtime domains", "clickable components", "EngineArtifactKind total", "highlighted artifact kinds"],
  },
  zh: {
    searchPlaceholder: "例如：integrity_review、cardTreeStore、BuildAgent、agent_coordination",
    selectedComponent: "选中组件",
    selectedDomain: "选中领域",
    responsibilities: "职责",
    boundaries: "边界",
    sourcePaths: "源码路径",
    durableRecords: "持久记录",
    relatedContracts: "相关契约",
    selectionPath: "选中路径",
    noSearch: "没有当前架构项匹配这个检索。",
    statLabels: ["当前运行领域", "可点击组件", "引擎产物类型总数", "重点展示的产物类型"],
  },
}

export const architectureViews: ArchView[] = [
  {
    id: "runtime",
    title: { en: "Runtime chain", zh: "运行链路" },
    summary: {
      en: "From external input to task lifecycle, specialist work, evidence, and UI projection.",
      zh: "从外部输入到任务生命周期、专家执行、证据沉淀和界面投影。",
    },
    sequence: [
      "ingress-control",
      "engine-spine",
      "orchestrator-host",
      "provider-extension",
      "agent-team",
      "worktree-execution",
      "verification",
      "overlay-projection",
    ],
    contracts: [
      ["ingress-control", "engine-spine", { en: "Validated channel/control input becomes task/session work through EngineService.", zh: "渠道和控制层校验输入后，任务引擎创建相应的任务或会话。" }],
      ["engine-spine", "orchestrator-host", { en: "Snapshots, artifacts, decision log, and tools form the orchestrator's observable state.", zh: "编排器根据快照、产物、决策日志和可用工具判断下一步。" }],
      ["provider-extension", "orchestrator-host", { en: "Model endpoints and tool grants determine which capabilities are available to the scheduler.", zh: "模型端点与工具授权共同决定调度器可用的能力。" }],
      ["orchestrator-host", "agent-team", schedulerTools],
      ["agent-team", "worktree-execution", { en: "Build receives the Task request, contracts, attachments, and exact Delivery Slice revision subjects.", zh: "构建智能体接收任务请求、契约、附件和指定的交付切片版本。" }],
      ["worktree-execution", "verification", { en: "Changed files, preview targets, screenshots, and verdicts become durable evidence.", zh: "变更文件、预览目标、截图和评审结论会保存为执行证据。" }],
      ["verification", "overlay-projection", { en: "Event stream and persisted board data project into operator-facing cards.", zh: "工作台根据事件流和已保存的看板数据更新卡片。" }],
    ],
  },
  {
    id: "data",
    title: { en: "Data spine", zh: "数据与证据" },
    summary: {
      en: "The current durable model centers on engine_artifact rows, not retired run/evaluation tables.",
      zh: "通过引擎产物表（engine_artifact）追溯分派、执行观察与交付决定。",
    },
    sequence: ["engine-spine", "a2a-coordination", "worktree-execution", "verification", "overlay-projection", "docs-ops"],
    contracts: [
      ["engine-spine", "worktree-execution", { en: "dispatch_lineage identifies an immutable execution while build_host_observation records Host-owned Git, diff, and workspace facts.", zh: "dispatch_lineage 记录分派来源，build_host_observation 保存宿主观察到的 Git、差异和工作区信息。" }],
      ["engine-spine", "verification", { en: "Host observations and integrity_review are artifact rows bound to the Task, dispatch lineage, and exact Delivery Slice revision subjects.", zh: "宿主观察与完整性评审都关联到具体任务、分派记录和交付切片版本。" }],
      ["engine-spine", "a2a-coordination", { en: "agent_coordination_request/response/action are durable rows, not side-channel chat.", zh: "系统分别保存智能体的协作请求、回应和后续动作。" }],
      ["overlay-projection", "engine-spine", { en: "Overlay reads backend task/board/event surfaces and does not create a second truth source.", zh: "桌面端读取后端返回的任务、看板和事件数据。" }],
      ["docs-ops", "engine-spine", { en: "Docs must describe artifact-backed current tables and reject retired vocabulary.", zh: "文档描述当前的产物存储结构及其对应的实现。" }],
    ],
  },
  {
    id: "agents",
    title: { en: "Agent ownership", zh: "智能体职责" },
    summary: {
      en: "Specialist agents publish bounded artifacts; the orchestrator alone chooses lifecycle actions.",
      zh: "专家智能体按职责发布产物，编排器决定任务何时继续或结束。",
    },
    sequence: ["orchestrator-host", "agent-team", "a2a-coordination", "worktree-execution", "verification"],
    contracts: [
      ["orchestrator-host", "agent-team", dispatchAdapters],
      ["agent-team", "a2a-coordination", { en: "A worker asks for coordination through artifacts that the orchestrator must answer visibly.", zh: "执行智能体提交协作请求，编排器通过可见消息回应。" }],
      ["agent-team", "verification", { en: "visual_qa reviews visible product evidence; integrity owns final session-bound acceptance.", zh: "视觉评审检查可见效果，完整性评审基于本次会话的证据验收。" }],
      ["agent-team", "worktree-execution", { en: "Build owns implementation sessions and merge_back, not requirement mining.", zh: "构建智能体负责实现会话和合并回写。" }],
    ],
  },
  {
    id: "overlay",
    title: { en: "Overlay projection", zh: "工作台投影" },
    summary: {
      en: "Message events update the conversation tree and agent projections. Task lifecycle events refresh the Board.",
      zh: "消息事件更新对话树与智能体视图，任务生命周期事件触发看板刷新。",
    },
    sequence: ["engine-spine", "verification", "overlay-projection", "operator-surfaces"],
    contracts: [
      ["engine-spine", "overlay-projection", { en: "SSE events are routed through event-policy and tree-writer before they touch cardTreeStore.", zh: "事件先经路由策略和卡片树写入器处理，再写入 cardTreeStore。" }],
      ["verification", "overlay-projection", browserPreviewModes],
      ["overlay-projection", "operator-surfaces", { en: "The workbench shows conversations, Task progress, browser previews and captured screenshots.", zh: "工作台展示对话、任务进度、浏览器预览与已采集的截图。" }],
    ],
  },
  {
    id: "a2a",
    title: { en: "A2A coordination", zh: "智能体间协作" },
    summary: {
      en: "Agent-to-agent requests are persisted, answered, and optionally redispatched by orchestrator tools.",
      zh: "编排工具保存并回应智能体的协作请求，在需要时重新分派工作。",
    },
    sequence: ["agent-team", "a2a-coordination", "orchestrator-host", "engine-spine"],
    contracts: [
      ["agent-team", "a2a-coordination", { en: "Workers create coordination requests with evidence refs and expected owner.", zh: "执行智能体提交协作请求时注明负责人和证据引用。" }],
      ["a2a-coordination", "orchestrator-host", { en: "respond_agent_coordination claims the request and records response/action artifacts.", zh: "respond_agent_coordination 认领请求并记录回应和后续动作。" }],
      ["orchestrator-host", "agent-team", { en: "Redispatch is tied to the response action artifact and scheduler workflow binding.", zh: "重新分派时关联原回应、后续动作及调度工作流。" }],
      ["a2a-coordination", "engine-spine", { en: "All A2A traffic remains queryable in engine_artifact.", zh: "可在 engine_artifact 中查询智能体间的协作记录。" }],
    ],
  },
]

export const architectureDomains: ArchDomain[] = [
  {
    id: "ingress-control",
    index: "01",
    color: "#263238",
    layer: { en: "Control", zh: "控制" },
    title: { en: "Ingress and control plane", zh: "入口与控制平面" },
    summary: {
      en: "Normalizes channel, panel, gateway, and CLI input before the task engine sees it.",
      zh: "统一处理来自渠道、面板、网关和命令行的输入，再交给任务引擎。",
    },
    responsibilities: [
      { en: "Parse external requests into ControlMessageInput and streamable results.", zh: "把外部请求解析为 ControlMessageInput 与可流式返回结果。" },
      { en: "Bind channel replies to pending task interactions rather than inventing local state.", zh: "将渠道回复关联到等待回应的任务交互。" },
      { en: "Expose gateway/panel/orchestrator routes as the API boundary.", zh: "通过网关、面板和编排路由提供接口。" },
    ],
    boundaries: [
      { en: "Does not decide task lifecycle; it delegates to EngineService.", zh: "将任务的执行和结算交给任务引擎。" },
      { en: "Does not own overlay projection or agent session execution.", zh: "由工作台处理界面投影，由智能体执行会话。" },
    ],
    records: ["control_account", { en: "session message/tool parts", zh: "会话消息与工具片段" }, { en: "task interaction reply/reject", zh: "任务交互的回复或拒绝" }],
    sources: [
      "packages/opencorvus/src/channel/ingress.ts",
      "packages/opencorvus/src/control/message.ts",
      "packages/opencorvus/src/server/routes/gateway.ts",
      "packages/opencorvus/src/server/routes/panel.ts",
      "packages/opencorvus/src/server/routes/orchestrator.ts",
    ],
    components: [
      {
        id: "channel-ingress",
        title: { en: "ChannelIngress", zh: "渠道入口" },
        responsibility: { en: "Receive Slack and other channel messages and pass them to the control layer.", zh: "接收 Slack 等渠道的消息并转交控制层。" },
        sources: ["packages/opencorvus/src/channel/ingress.ts", "packages/channel-runtime/src/adapters/slack.ts"],
      },
      {
        id: "control-message",
        title: { en: "ControlMessage", zh: "控制消息" },
        responsibility: { en: "Session-aware control dispatcher with streaming support.", zh: "根据会话上下文分发控制消息并流式返回结果。" },
        sources: ["packages/opencorvus/src/control/message.ts", "packages/opencorvus/src/control/message-schema.ts"],
      },
      {
        id: "route-boundary",
        title: { en: "Gateway / panel / orchestrator routes", zh: "网关、面板与编排路由" },
        responsibility: { en: "HTTP boundary for tasks, sessions, board, progress, and interactions.", zh: "提供任务、会话、看板、进度和交互接口。" },
        sources: ["packages/opencorvus/src/server/routes/gateway.ts", "packages/opencorvus/src/server/routes/orchestrator.ts"],
      },
    ],
  },
  {
    id: "engine-spine",
    index: "02",
    color: "#2f6f73",
    layer: { en: "Engine", zh: "引擎" },
    title: { en: "Task engine and artifact spine", zh: "任务引擎与产物存储" },
    summary: {
      en: "The durable source for Tasks, immutable Delivery Slice revisions, dispatch lineage, artifacts, trace, coordination records, and Board progress facts.",
      zh: "保存任务、交付切片版本、分派来源、产物、执行轨迹、协作记录和看板进度。",
    },
    responsibilities: [
      { en: "Persist task lifecycle and latest observable state.", zh: "保存任务事件和最新的可观察状态。" },
      { en: "Store dispatch_lineage, build_host_observation, host_verification_observation, integrity_review, task_root_ingress_disposition, and A2A artifacts.", zh: "持久化分派、构建、宿主验证、完整性评审、输入处理结果与协作证据。" },
            { en: "Reconstruct board/progress/brief projections from durable records.", zh: "从已保存的记录重建看板、进度和任务摘要。" },
    ],
    boundaries: [
      { en: "No retired Goal attempt, Goal result, Goal workspace, or engine_evaluation record should be described as current.", zh: "目标进度由交付切片版本和执行证据推导。" },
      { en: "Does not render operator UI; overlay projects from its events and snapshots.", zh: "工作台根据引擎事件与快照渲染界面。" },
    ],
    records: [
      "engine_artifact kind=dispatch_lineage",
      "engine_artifact kind=build_host_observation",
      "engine_artifact kind=host_verification_observation",
      "engine_artifact kind=integrity_review",
      "engine_artifact kind=agent_coordination_*",
    ],
    sources: [
      "packages/opencorvus/src/task-api/index.ts",
      "packages/opencorvus/src/engine/engine.sql.ts",
      "packages/opencorvus/src/engine/persist.ts",
      "packages/opencorvus/src/engine/store.ts",
      "packages/opencorvus/src/engine/describe.ts",
    ],
    components: [
      {
        id: "engine-service",
        title: { en: "EngineService", zh: "任务引擎服务" },
        responsibility: { en: "Task API namespace used by routes, tools, and channels.", zh: "为路由、工具和渠道提供统一的任务接口。" },
        sources: ["packages/opencorvus/src/task-api/index.ts"],
      },
      {
        id: "artifact-table",
        title: { en: "EngineArtifactTable", zh: "引擎产物表" },
        responsibility: { en: "Append-only durable evidence and process stream.", zh: "通过追加记录保存执行过程与证据。" },
        sources: ["packages/opencorvus/src/engine/engine.sql.ts", "packages/opencorvus/src/engine/persist.ts"],
      },
      {
        id: "engine-store",
        title: { en: "Engine store/describe", zh: "引擎存储与查询" },
        responsibility: { en: "Queries reconstruct current state from artifact-backed records.", zh: "从产物及相关记录重建当前状态。" },
        sources: ["packages/opencorvus/src/engine/store.ts", "packages/opencorvus/src/engine/describe.ts"],
      },
      {
        id: "event-log",
        title: { en: "Trace and decision log", zh: "执行轨迹与决策日志" },
        responsibility: { en: "Observable audit trail for task decisions and replay.", zh: "提供可追溯、可重放的任务决策记录。" },
        sources: ["packages/opencorvus/src/engine/event-log.ts", "packages/opencorvus/src/engine/writer.ts"],
      },
    ],
  },
  {
    id: "orchestrator-host",
    index: "03",
    color: "#9b6b1d",
    layer: { en: "Decision", zh: "决策" },
    title: { en: "Orchestrator host", zh: "编排器宿主" },
    summary: {
      en: "The orchestrator selects the next action from the Task context and available tools.",
      zh: "编排器根据当前任务和可用工具选择下一步操作。",
    },
    responsibilities: [
      schedulerTools,
      { en: "Dispatch stage agents with scoped inputs and materialized evidence.", zh: "根据限定的输入和已有证据向各阶段的智能体分派工作。" },
      { en: "Judge task completion from the latest post-build integrity_review alongside other visible facts.", zh: "结合构建后的完整性评审和其他可见证据判断是否完成任务。" },
    ],
    boundaries: [
      { en: "Does not hide synthetic messages or private alternate conversations.", zh: "所有参与者的消息都保留在可见的会话中。" },
      dispatchAdapters,
    ],
    records: [{ en: "decision-log entries", zh: "决策日志" }, { en: "stage artifacts", zh: "阶段产物" }, { en: "integrity_review ref for Orchestrator judgment", zh: "编排器引用的完整性评审" }],
    sources: [
      "packages/opencorvus/src/orchestrator/agent.ts",
      "packages/opencorvus/src/orchestrator/tools.ts",
      "packages/opencorvus/src/orchestrator/loop.ts",
      "packages/opencorvus/src/orchestrator/task-event.ts",
      "packages/opencorvus/src/prompt/core/orchestrator-core.txt",
    ],
    components: [
      {
        id: "orchestrator-agent",
        title: { en: "Orchestrator agent", zh: "编排智能体" },
        responsibility: { en: "Master task agent that reasons over snapshots and explicit tools.", zh: "根据任务快照和可用工具作出决策的主智能体。" },
        sources: ["packages/opencorvus/src/orchestrator/agent.ts", "packages/opencorvus/src/prompt/core/orchestrator-core.txt"],
      },
      {
        id: "scheduler-tools",
        title: { en: "Public scheduler tools", zh: "公开调度工具" },
        responsibility: schedulerTools,
        sources: ["packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "dispatch-adapters",
        title: { en: "Internal dispatch adapters", zh: "内部分派适配器" },
        responsibility: dispatchAdapters,
        sources: ["packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "orchestrator-loop",
        title: { en: "Loop and task events", zh: "执行循环与任务事件" },
        responsibility: { en: "Wakes, resumes, and emits task-observable progress.", zh: "唤醒或恢复执行，并发布任务进度事件。" },
        sources: ["packages/opencorvus/src/orchestrator/loop.ts", "packages/opencorvus/src/orchestrator/task-event.ts"],
      },
    ],
  },
  {
    id: "agent-team",
    index: "04",
    color: "#b06c22",
    layer: { en: "Agents", zh: "智能体" },
    title: { en: "Specialist agent team", zh: "专家智能体团队" },
    summary: {
      en: "Role-scoped agents publish requirements, architecture, build, visual, and integrity evidence.",
      zh: "各角色分别提交需求、架构、构建、视觉评审和完整性评审证据。",
    },
    responsibilities: [
      { en: "Map tasks to role contracts and tool pools.", zh: "将任务映射到角色契约和工具集合。" },
      { en: "Produce bounded artifacts instead of owning the global task state.", zh: "每个角色仅发布其职责范围内的产物。" },
      { en: "Separate visual QA from final integrity acceptance.", zh: "将视觉复核和最终完整性验收分开记录。" },
    ],
    boundaries: [
      { en: "Build implements; requirements and architect do not edit files.", zh: "构建智能体负责修改文件，需求和架构角色提供输入。" },
      { en: "visual_qa is product review, not final task completion.", zh: "视觉评审只核验产品呈现，最终结论由编排器根据证据决定。" },
    ],
    records: [{ en: "requirements rows", zh: "需求记录" }, { en: "architect contract graph", zh: "架构契约图" }, { en: "goal workload brief", zh: "目标工作量摘要" }, "visual_review", "integrity_review"],
    sources: [
      "packages/opencorvus/src/agent/role-contract.ts",
      "packages/opencorvus/src/agent/tool-pool-contract.ts",
      "packages/opencorvus/src/requirements/agent.ts",
      "packages/opencorvus/src/architect/agent.ts",
      "packages/opencorvus/src/visual-qa/output-tools.ts",
      "packages/opencorvus/src/integrity/review-artifact.ts",
    ],
    components: [
      {
        id: "frontend-research-agent",
        title: { en: "frontend_research", zh: "前端调研" },
        responsibility: { en: "Publishes source-page investigation packets when rendered webpage evidence is needed.", zh: "需要渲染网页时，提交来源页面的调研证据。" },
        sources: ["packages/opencorvus/src/research/agent.ts", "packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "frontend-design-agent",
        title: { en: "frontend_design", zh: "前端设计" },
        responsibility: { en: "Produces frontend implementation templates and visual material manifests for downstream agents.", zh: "为后续智能体提供前端实现模板和视觉资源清单。" },
        sources: ["packages/opencorvus/src/frontend-design", "packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "intent-agent",
        title: { en: "analyze_intent", zh: "意图分析" },
        responsibility: { en: "Classifies task shape and escalation needs before heavy workflow stages.", zh: "在进入复杂工作流前，识别任务类型和需要升级处理的问题。" },
        sources: ["packages/opencorvus/src/intent-analysis/agent.ts", "packages/opencorvus/src/agent/role-contract.ts"],
      },
      {
        id: "requirements-agent",
        title: { en: "requirements", zh: "需求分析" },
        responsibility: { en: "Extracts user requirements and foundational decisions; does not produce goals.", zh: "提取用户需求与基础决策，供架构设计使用。" },
        sources: ["packages/opencorvus/src/requirements/agent.ts", "packages/opencorvus/src/agent/role-contract.ts"],
      },
      {
        id: "architect-agent",
        title: { en: "architect", zh: "架构设计" },
        responsibility: { en: "Owns goal decomposition, interface contracts, and graph integrity.", zh: "分解目标，定义接口契约，并检查依赖图的完整性。" },
        sources: ["packages/opencorvus/src/architect/agent.ts", "packages/opencorvus/src/architect/contract-graph.ts"],
      },
      {
        id: "workload-agent",
        title: { en: "workload_analysis", zh: "工作量分析" },
        responsibility: { en: "Reviews architect goals for under-specification and execution inventory before build.", zh: "在构建前检查目标定义中的缺漏，并列出执行事项。" },
        sources: ["packages/opencorvus/src/goal-workload-analyst/agent.ts", "packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "build-workflow-agent",
        title: { en: "build", zh: "实现与构建" },
        responsibility: { en: "Runs implementation sessions against scoped goals and publishes build evidence.", zh: "围绕指定目标开展实现，并提交构建证据。" },
        sources: ["packages/opencorvus/src/build/agent.ts", "packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "visual-qa-agent",
        title: { en: "visual_qa", zh: "视觉质量评审" },
        responsibility: { en: "Reviews visible product evidence after build work.", zh: "在构建后检查实际可见的产品效果。" },
        sources: ["packages/opencorvus/src/visual-qa/acceptance-semantics.ts", "packages/opencorvus/src/visual-qa/output-tools.ts"],
      },
      {
        id: "integrity-agent",
        title: { en: "integrity", zh: "完整性评审" },
        responsibility: { en: "Final session-bound acceptance reviewer.", zh: "依据本次会话里的执行证据开展最终完整性评审。" },
        sources: ["packages/opencorvus/src/integrity", "packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "fact-check-agent",
        title: { en: "fact_check", zh: "事实核查" },
        responsibility: { en: "Verifies factual claims in visible worker messages and domain artifacts.", zh: "核对执行智能体的可见消息和领域产物中的事实。" },
        sources: ["packages/opencorvus/src/fact-check/index.ts", "packages/opencorvus/src/agent/role-contract.ts"],
      },
    ],
  },
  {
    id: "a2a-coordination",
    index: "05",
    color: "#8f5d99",
    layer: { en: "A2A", zh: "协作" },
    title: { en: "Artifact-backed A2A coordination", zh: "基于产物的智能体协作" },
    summary: {
      en: "Worker requests, orchestrator responses, and redispatch actions are all durable artifacts.",
      zh: "持久保存执行智能体的请求、编排器的回应和重新分派动作。",
    },
    responsibilities: [
      { en: "Persist coordination requests with owner, evidence refs, and status.", zh: "记录协作请求的负责人、证据引用与当前状态。" },
      { en: "Bind answers to respond_agent_coordination tool execution.", zh: "将回应关联到实际执行的 respond_agent_coordination 调用。" },
      { en: "Record response/action artifacts for replay and audit.", zh: "保存回应和动作，供重放和审计使用。" },
    ],
    boundaries: [
      { en: "Not free-form peer chat between agents.", zh: "每条协作记录都有明确的请求和责任人。" },
      { en: "Redispatch must be tied to scheduler workflow binding and response/action artifacts.", zh: "重新分派必须关联调度工作流和回应记录。" },
    ],
    records: ["agent_coordination_request", "agent_coordination_response", "agent_coordination_action"],
    sources: [
      "packages/opencorvus/src/engine/agent-coordination.ts",
      "packages/opencorvus/src/orchestrator/tools.ts",
      "packages/opencorvus/src/engine/describe.ts",
      "packages/opencorvus/src/agent/tool-pool-contract.ts",
    ],
    components: [
      {
        id: "coordination-runtime",
        title: { en: "Agent coordination runtime", zh: "智能体协作运行时" },
        responsibility: { en: "Creates, claims, answers, cancels, and redispatches requests.", zh: "创建、认领、回应、取消或重新分派协作请求。" },
        sources: ["packages/opencorvus/src/engine/agent-coordination.ts"],
      },
      {
        id: "respond-tool",
        title: { en: "respond_agent_coordination", zh: "回应协作请求" },
        responsibility: { en: "Orchestrator tool that answers pending requests and records visible action.", zh: "编排器使用该工具回应待处理请求并记录可见动作。" },
        sources: ["packages/opencorvus/src/orchestrator/tools.ts"],
      },
      {
        id: "coordination-snapshot",
        title: { en: "Coordination snapshot", zh: "协作快照" },
        responsibility: { en: "Describes pending requests inside task snapshots.", zh: "在任务快照中列出待处理请求。" },
        sources: ["packages/opencorvus/src/engine/describe.ts"],
      },
    ],
  },
  {
    id: "worktree-execution",
    index: "06",
    color: "#596bb3",
    layer: { en: "Execution", zh: "执行" },
    title: { en: "Task and Session worktree execution", zh: "任务与会话的工作树执行" },
    summary: {
      en: "BuildAgent owns isolated implementation sessions and managed worktrees; Host tools own git, command, and merge observations.",
      zh: "构建智能体使用隔离会话和托管工作树，宿主工具记录版本控制、命令和合并结果。",
    },
    responsibilities: [
      { en: "Record immutable dispatch lineage and real Session terminal facts for implementation executions.", zh: "记录不可变的分派来源和真实会话的结束事件。" },
      { en: "Run projected workers through the internal SessionLoop with scoped contracts and task artifacts.", zh: "会话循环根据限定的契约和任务产物运行执行智能体。" },
      { en: "Record Host-observed changed files, diffs, command exits, and merge results.", zh: "记录宿主观察到的文件变动、差异、命令退出状态和合并结果。" },
    ],
    boundaries: [
      { en: "Does not decide final task completion.", zh: "最终交付决定由编排器作出。" },
      { en: "Does not edit the user main worktree outside the owned execution contract.", zh: "不在执行契约外编辑用户主工作区。" },
    ],
    records: ["dispatch_lineage", { en: "session messages", zh: "会话消息" }, "build_host_observation", { en: "command/test tool calls", zh: "命令与测试调用" }],
    sources: [
      "packages/opencorvus/src/build/agent.ts",
      "packages/opencorvus/src/build/types.ts",
      "packages/opencorvus/src/worktree/index.ts",
      "packages/opencorvus/src/session/loop.ts",
      "packages/opencorvus/src/engine/persist.ts",
    ],
    components: [
      {
        id: "build-agent",
        title: { en: "BuildAgent.run", zh: "构建智能体执行入口" },
        responsibility: { en: "Task-level implementation owner with exact Delivery Slice revisions as evidence subjects.", zh: "负责整个任务的实现，执行证据指向具体的交付切片版本。" },
        sources: ["packages/opencorvus/src/build/agent.ts", "packages/opencorvus/src/build/types.ts"],
      },
      {
        id: "managed-worktree",
        title: { en: "Managed worktree", zh: "托管工作树" },
        responsibility: { en: "Canonical workspace identity owned jointly by the Task and physical Session.", zh: "用任务和执行会话共同确定工作区身份。" },
        sources: ["packages/opencorvus/src/worktree/index.ts", "packages/opencorvus/src/engine/persist.ts"],
      },
      {
        id: "internal-agent-runtime",
        title: { en: "Internal agent runtime", zh: "内部智能体运行时" },
        responsibility: { en: "Single SessionLoop runtime used by BuildAgent for projected dynamic agents.", zh: "构建智能体通过统一会话循环运行动态智能体。" },
        sources: ["packages/opencorvus/src/session/loop.ts", "packages/opencorvus/src/agent/runtime-template-registry.ts"],
      },
    ],
  },
  {
    id: "verification",
    index: "07",
    color: "#a94f68",
    layer: { en: "Evidence", zh: "证据" },
    title: { en: "Verification and visual evidence", zh: "验证与视觉证据" },
    summary: {
      en: "Task-scoped preview targets, screenshots, visual QA, and integrity attempts make acceptance observable.",
      zh: "通过任务预览、截图、视觉复核和完整性评审追溯验收过程。",
    },
    responsibilities: [
      { en: "Save backend preview targets and Playwright evidence per task.", zh: "按任务保存后端预览目标及浏览器截图证据。" },
      { en: "Separate product visual review from final integrity acceptance.", zh: "分别记录产品视觉复核与最终完整性验收。" },
      { en: "Review the post-build integrity_review evidence before assessing delivery.", zh: "作出交付决定前读取本次构建后的完整性评审。" },
    ],
    boundaries: [
      { en: "No headless-only visual acceptance for frontend work.", zh: "前端工作需在可见的浏览器窗口中进行视觉复核。" },
      { en: "No local iframe or query override as evidence source.", zh: "验收证据以已保存的后端记录为准。" },
    ],
    records: ["host_verification_observation", "integrity_review", { en: "browser preview target", zh: "浏览器预览目标" }, { en: "screenshot evidence", zh: "截图证据" }],
    sources: [
      "packages/opencorvus/src/browser/webpage/extract.ts",
      "packages/opencorvus/src/tool/browser-preview.ts",
      "packages/opencorvus/src/visual-qa/acceptance-semantics.ts",
      "packages/opencorvus/src/orchestrator/tools.ts",
      "packages/overlay/src/services/browser-preview.ts",
    ],
    components: [
      {
        id: "browser-preview-tool",
        title: { en: "BrowserPreviewTool", zh: "浏览器预览工具" },
        responsibility: { en: "Backend-owned preview target and capture tool.", zh: "管理后端预览目标并采集证据。" },
        sources: ["packages/opencorvus/src/tool/browser-preview.ts", "packages/opencorvus/src/browser/webpage/extract.ts"],
      },
      {
        id: "visual-evidence",
        title: { en: "host_verification_observation", zh: "宿主验证记录" },
        responsibility: { en: "Artifact kind for screenshot/runtime evidence.", zh: "保存截图和运行时验证证据的引擎产物。" },
        sources: ["packages/opencorvus/src/engine/engine.sql.ts", "packages/opencorvus/src/engine/store.ts"],
      },
      {
        id: "integrity-attempt",
        title: { en: "integrity_review", zh: "完整性评审记录" },
        responsibility: { en: "Final acceptance evidence from the post-build review.", zh: "记录构建后的最终验收证据。" },
        sources: ["packages/opencorvus/src/orchestrator/tools.ts", "packages/opencorvus/src/engine/persist.ts"],
      },
    ],
  },
  {
    id: "overlay-projection",
    index: "08",
    color: "#5d7f38",
    layer: { en: "Overlay", zh: "桌面端" },
    title: { en: "Overlay projection model", zh: "工作台状态投影" },
    summary: {
      en: "The tree writer updates cardTreeStore for conversations. The Board and Browser Preview also use their own Task data.",
      zh: "对话由卡片树写入器更新 cardTreeStore，看板和浏览器预览也会读取各自的任务数据。",
    },
    responsibilities: [
      { en: "Route message events to the tree writer and agent projections.", zh: "将消息事件送到卡片树写入器与智能体视图。" },
      { en: "Render conversation cards from cardTreeStore.", zh: "根据 cardTreeStore 的状态呈现对话卡片。" },
      { en: "Render Conversation, Board, BrowserPreview, Screenshot, and settings surfaces.", zh: "呈现对话、看板、浏览器预览、截图与设置。" },
    ],
    boundaries: [
      { en: "UI components do not mutate cardTreeStore directly.", zh: "界面组件只能通过卡片树写入器更新状态。" },
      browserPreviewModes,
    ],
    records: [{ en: "SSE event", zh: "服务端推送事件" }, "CardNode", "cardTreeStore.cards", "cardTreeStore.order", "screenshotItems"],
    sources: [
      "packages/overlay/src/services/events.ts",
      "packages/overlay/src/services/tree-writer.ts",
      "packages/overlay/src/store/card-tree.ts",
      "packages/overlay/src/components/Conversation.tsx",
      "packages/overlay/src/components/Board.tsx",
      "packages/overlay/src/components/BrowserPreviewPanel.tsx",
      "packages/overlay/src/components/ScreenshotBrowserPanel.tsx",
    ],
    components: [
      {
        id: "event-policy",
        title: { en: "Event policy", zh: "事件处理策略" },
        responsibility: { en: "SSE routing and task event policy before projection.", zh: "确定事件在写入卡片树前的路由和处理方式。" },
        sources: ["packages/overlay/src/services/events.ts", "packages/overlay/src/services/event-policy.ts"],
      },
      {
        id: "tree-writer",
        title: { en: "tree-writer", zh: "卡片树写入器" },
        responsibility: { en: "Single mutation path into cardTreeStore.", zh: "统一管理 cardTreeStore 的更新。" },
        sources: ["packages/overlay/src/services/tree-writer.ts"],
      },
      {
        id: "card-tree-store",
        title: { en: "cardTreeStore", zh: "卡片树状态" },
        responsibility: { en: "Solid reactive source for rendered task cards.", zh: "为任务卡片提供可订阅的状态。" },
        sources: ["packages/overlay/src/store/card-tree.ts"],
      },
      {
        id: "operator-views",
        title: { en: "Operator views", zh: "工作台视图" },
        responsibility: { en: "Conversation, Board, Browser Preview, and Screenshot surfaces.", zh: "展示对话、看板、浏览器预览和截图。" },
        sources: ["packages/overlay/src/components/Conversation.tsx", "packages/overlay/src/components/Board.tsx", "packages/overlay/src/components/BrowserPreviewPanel.tsx", "packages/overlay/src/components/ScreenshotBrowserPanel.tsx"],
      },
    ],
  },
  {
    id: "provider-extension",
    index: "09",
    color: "#6a6f28",
    layer: { en: "Extension", zh: "扩展" },
    title: { en: "Provider, MCP, plugin, and channel extensions", zh: "模型提供商、MCP、插件与渠道扩展" },
    summary: {
      en: "Integration layer for model providers, MCP tools, plugins, skills, and external channels.",
      zh: "接入模型提供商、外部工具、插件、技能和聊天渠道。",
    },
    responsibilities: [
      { en: "Discover and transform provider/model capabilities.", zh: "发现模型并转换提供商的能力声明。" },
      { en: "Expose MCP and plugin capabilities through explicit tool surfaces.", zh: "按工具契约提供模型上下文协议和插件能力。" },
      { en: "Keep channel runtimes behind ChannelIngress contracts.", zh: "通过 ChannelIngress 接入渠道运行时。" },
    ],
    boundaries: [
      { en: "Extensions do not bypass orchestrator lifecycle ownership.", zh: "扩展遵守编排器的任务管理边界。" },
      { en: "Tool availability is explicit per role and session.", zh: "角色和会话共同决定工具的可用范围。" },
    ],
    records: [{ en: "provider model catalog", zh: "提供商模型目录" }, { en: "MCP auth/config", zh: "MCP 认证与配置" }, { en: "plugin manifests", zh: "插件清单" }, { en: "channel bindings", zh: "渠道绑定" }],
    sources: [
      "packages/opencorvus/src/provider/transform.ts",
      "packages/opencorvus/src/provider/models.ts",
      "packages/opencorvus/src/mcp/index.ts",
      "packages/opencorvus/src/mcp/auth.ts",
      "packages/opencorvus/src/plugin/index.ts",
      "packages/opencorvus/src/skill/manager.ts",
      "packages/channel-runtime",
    ],
    components: [
      {
        id: "provider-layer",
        title: { en: "Provider layer", zh: "模型提供商" },
        responsibility: { en: "Normalizes external model/provider metadata.", zh: "统一外部模型与提供商的元数据格式。" },
        sources: ["packages/opencorvus/src/provider/transform.ts", "packages/opencorvus/src/provider/models.ts"],
      },
      {
        id: "mcp-layer",
        title: { en: "MCP layer", zh: "模型上下文协议（MCP）" },
        responsibility: { en: "Tool/resource integration with explicit auth and route boundaries.", zh: "在明确的认证与路由范围内接入工具和资源。" },
        sources: ["packages/opencorvus/src/mcp/index.ts", "packages/opencorvus/src/mcp/auth.ts"],
      },
      {
        id: "plugin-layer",
        title: { en: "Plugin layer", zh: "插件" },
        responsibility: { en: "Loads local plugin bundles and exposes extension points through server routes.", zh: "加载本地插件包，并通过服务路由提供扩展点。" },
        sources: ["packages/opencorvus/src/plugin/index.ts", "packages/opencorvus/src/server/routes/plugin.ts"],
      },
      {
        id: "skill-layer",
        title: { en: "Skill layer", zh: "技能" },
        responsibility: { en: "Discovers, mounts, and exposes skill instructions/tools to eligible agents.", zh: "发现并挂载技能，向获授权的智能体提供说明和工具。" },
        sources: ["packages/opencorvus/src/skill/manager.ts", "packages/opencorvus/src/skill/mounts.ts", "packages/opencorvus/src/tool/skill.ts"],
      },
      {
        id: "channel-runtime",
        title: { en: "Channel runtime", zh: "渠道运行时" },
        responsibility: { en: "External chat channel adapters behind ingress contracts.", zh: "入口契约后的外部聊天频道适配器。" },
        sources: ["packages/channel-runtime", "packages/opencorvus/src/channel"],
      },
    ],
  },
  {
    id: "docs-ops",
    index: "10",
    color: "#7b5b3c",
    layer: { en: "Governance", zh: "治理" },
    title: { en: "Docs, specs, and operational checks", zh: "文档、方案与运行检查" },
    summary: {
      en: "The architecture is governed by checked-in specs, generated API docs, benchmark scripts, and visual evidence rules.",
      zh: "通过架构规范、自动生成的接口文档、基准脚本和视觉证据要求维护一致性。",
    },
    responsibilities: [
      { en: "Keep current docs aligned with source and the consolidated spec index.", zh: "同步维护文档、源码和架构索引。" },
      { en: "Generate API reference instead of manually editing generated docs.", zh: "从路由定义生成接口参考。" },
      { en: "Use screenshot-based validation for frontend-visible deliverables.", zh: "对前端可见交付使用截图验收。" },
    ],
    boundaries: [
      { en: "Docs are not an alternate runtime truth source.", zh: "运行行为以源码和实际记录为准。" },
      { en: "Benchmarks do not replace final artifact review.", zh: "基准测试后仍需复核最终交付物。" },
    ],
    records: ["specs/current/architecture/**", "specs/records/YYYY-MM/**", { en: "packages/web docs", zh: "官网文档" }, { en: "OpenAPI generated reference", zh: "OpenAPI 接口参考" }, { en: "benchmark evidence", zh: "基准测试证据" }],
    sources: [
      "specs/current/architecture/17-code-work-agent-platform.md",
      "specs/current/architecture/07-panel.md",
      "specs/current/architecture/02-data.md",
      "packages/web/src/content/docs/concepts/architecture.mdx",
      "packages/web/src/content/docs/reference/api.mdx",
      "packages/opencorvus/script/check/architecture-index.ts",
    ],
    components: [
      {
        id: "spec-ledger",
        title: { en: "New architecture specs", zh: "当前架构规范" },
        responsibility: { en: "Checked-in decision records for current architecture constraints.", zh: "当前架构约束的已落盘决策记录。" },
        sources: ["specs/current/architecture/17-code-work-agent-platform.md", "specs/current/architecture/README.md"],
      },
      {
        id: "web-docs",
        title: { en: "Starlight docs", zh: "Starlight 文档" },
        responsibility: { en: "Published docs surface for concepts, guides, and generated references.", zh: "概念、指南和生成参考文档的发布面。" },
        sources: ["packages/web/src/content/docs", "packages/web/astro.config.mjs"],
      },
      {
        id: "document-health",
        title: { en: "Document health checks", zh: "文档一致性检查" },
        responsibility: { en: "Check the architecture index and compare routes with the published interface.", zh: "核对架构索引、服务路由与公开接口的一致性。" },
        sources: ["packages/opencorvus/script/check/architecture-index.ts", "packages/opencorvus/script/check/routes.ts"],
      },
    ],
  },
  {
    id: "operator-surfaces",
    index: "UI",
    color: "#47708f",
    layer: { en: "Surface", zh: "界面" },
    title: { en: "Operator-facing surfaces", zh: "操作者界面" },
    summary: {
      en: "The human-facing workbench that displays projected cards, task progress, previews, files, and settings.",
      zh: "面向人的工作台，展示投影卡片、任务进度、预览、文件和设置。",
    },
    responsibilities: [
      { en: "Render task cards and session replies from projected state.", zh: "根据共享状态渲染任务卡片和会话回复。" },
      { en: "Expose task list, worktree, file explorer, dialogs, and settings surfaces.", zh: "提供任务列表、工作树、文件浏览器、对话框和设置。" },
      { en: "Keep user interactions routed back through services and backend APIs.", zh: "通过服务和后端接口处理用户操作。" },
    ],
    boundaries: [
      { en: "Does not create independent task truth separate from EngineService.", zh: "任务事实由后端统一维护。" },
      { en: "Does not own card projection mutation logic.", zh: "卡片状态由专用写入器更新。" },
    ],
    records: [{ en: "Solid components", zh: "Solid 组件" }, { en: "overlay services", zh: "桌面工作台服务" }, { en: "settings store", zh: "设置状态" }, { en: "task store", zh: "任务状态" }],
    sources: [
      "packages/overlay/src/components/App.tsx",
      "packages/overlay/src/components/WorkLedger.tsx",
      "packages/overlay/src/components/TaskStatusHeader.tsx",
      "packages/overlay/src/services/task.ts",
      "packages/overlay/src/services/api.ts",
    ],
    components: [
      {
        id: "overlay-app",
        title: { en: "Overlay App shell", zh: "桌面工作台外壳" },
        responsibility: { en: "Desktop operator shell and workbench composition.", zh: "组合桌面端外壳与工作台各区域。" },
        sources: ["packages/overlay/src/components/App.tsx", "packages/overlay/src/main.tsx"],
      },
      {
        id: "task-services",
        title: { en: "Task services", zh: "任务服务" },
        responsibility: { en: "API-backed task selection, hydration, and action layer.", zh: "通过接口选择任务、加载数据并执行操作。" },
        sources: ["packages/overlay/src/services/task.ts", "packages/overlay/src/services/api.ts"],
      },
    ],
  },
]

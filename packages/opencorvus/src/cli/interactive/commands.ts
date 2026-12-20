type Entry = {
  description: readonly [string, string]
  aliases: readonly string[]
  immediate: boolean
}

export const registry = {
  theme: {
    description: ["[auto|dark|light|high-contrast] · Choose a theme", "[auto|dark|light|high-contrast] · 选择主题"],
    aliases: [],
    immediate: false,
  },
  todos: {
    description: ["Show current checklist · Ctrl+T toggles", "查看当前待办 · Ctrl+T 折叠"],
    aliases: [],
    immediate: false,
  },
  inspect: {
    description: ["[index] · Inspect recent tool output", "[序号] · 查看最近的工具输出"],
    aliases: [],
    immediate: false,
  },
  help: { description: ["Show commands", "查看命令"], aliases: [], immediate: true },
  new: { description: ["Start a new session", "新建会话"], aliases: [], immediate: true },
  clear: { description: ["Clear viewport", "清空视口"], aliases: [], immediate: true },
  model: {
    description: ["[id|default] [variant] · Select or reset model", "[标识|default] [变体] · 选择或重置模型"],
    aliases: [],
    immediate: false,
  },
  agent: { description: ["[id] · Switch assistant", "[id] · 切换助手"], aliases: [], immediate: false },
  mode: {
    description: ["[preset|permission] · Change policy", "[preset|permission] · 切换安全策略"],
    aliases: [],
    immediate: false,
  },
  compact: { description: ["[focus] · Compact context", "[focus] · 压缩上下文"], aliases: [], immediate: false },
  context: { description: ["Context and cache breakdown", "上下文与缓存明细"], aliases: [], immediate: true },
  diff: {
    description: ["[session|workspace|staged] · Show changes", "[session|workspace|staged] · 查看变更"],
    aliases: [],
    immediate: true,
  },
  rewind: {
    description: ["[messageID] · Preview and restore files", "[messageID] · 预览并恢复文件"],
    aliases: ["undo"],
    immediate: true,
  },
  fork: {
    description: ["[title] [--worktree] · Fork session", "[title] [--worktree] · 派生会话"],
    aliases: [],
    immediate: false,
  },
  resume: { description: ["[sessionID] · Resume session", "[sessionID] · 继续会话"], aliases: [], immediate: false },
  review: { description: ["[args] · Review changes", "[args] · 审查变更"], aliases: [], immediate: false },
  init: { description: ["Initialize project instructions", "初始化项目指令"], aliases: [], immediate: false },
  mcp: {
    description: ["[connect|disconnect|auth <name>] · Manage servers", "[connect|disconnect|auth <名称>] · 管理服务器"],
    aliases: [],
    immediate: true,
  },
  skills: {
    description: ["[name] · Skill catalog and mounts", "[名称] · 技能目录与挂载"],
    aliases: [],
    immediate: true,
  },
  status: { description: ["Session details", "会话详情"], aliases: [], immediate: true },
  cost: { description: ["Session usage and cost", "会话用量与费用"], aliases: [], immediate: true },
  copy: {
    description: ["[code [n]] · Copy reply or fenced code", "[code [序号]] · 复制回复或代码块"],
    aliases: [],
    immediate: true,
  },
  editor: { description: ["Edit draft externally", "在外部编辑器中编辑草稿"], aliases: [], immediate: true },
  paste: { description: ["Attach clipboard image", "附加剪贴板图片"], aliases: [], immediate: true },
  expand: { description: ["Expand pasted text for editing", "展开粘贴文本以便编辑"], aliases: [], immediate: true },
  steer: { description: ["<msg> · Guide current turn", "<msg> · 引导当前轮次"], aliases: [], immediate: false },
  queue: {
    description: [
      "list|clear|resume|remove|promote|send|edit|move · Manage inbox",
      "list|clear|resume|remove|promote|send|edit|move · 管理队列",
    ],
    aliases: [],
    immediate: false,
  },
  permissions: {
    description: ["[grants|revoke <id>] · Manage grants", "[grants|revoke <id>] · 管理授权"],
    aliases: [],
    immediate: false,
  },
  thinking: { description: ["[on|off] · Show reasoning", "[on|off] · 显示思考过程"], aliases: [], immediate: false },
  exit: { description: ["Exit session", "退出会话"], aliases: ["quit"], immediate: true },
  plan: { description: ["[on|off] · Read-only planning", "[on|off] · 只读规划"], aliases: [], immediate: false },
  effort: {
    description: ["[variant|default] · Reasoning effort", "[变体|default] · 推理强度"],
    aliases: ["variant"],
    immediate: false,
  },
  rename: { description: ["<title> · Rename session", "<标题> · 重命名会话"], aliases: [], immediate: false },
  memory: {
    description: ["[project|user] · Inspect memory", "[project|user] · 查看记忆"],
    aliases: [],
    immediate: false,
  },
  instructions: { description: ["List instruction sources", "查看指令来源"], aliases: [], immediate: false },
  btw: { description: ["<question> · Ask in a side chat", "<问题> · 在旁支会话提问"], aliases: [], immediate: false },
  login: {
    description: ["Connect a provider on this host", "连接当前主机的服务商"],
    aliases: ["connect"],
    immediate: false,
  },
  config: {
    description: ["Show redacted settings and origins", "查看脱敏配置和来源"],
    aliases: ["settings"],
    immediate: false,
  },
  doctor: { description: ["Diagnose the current target", "诊断当前目标"], aliases: [], immediate: false },
  tasks: { description: ["Project tasks", "项目任务"], aliases: [], immediate: false },
  missions: { description: ["List missions", "使命列表"], aliases: [], immediate: false },
  agents: { description: ["Child sessions", "子会话"], aliases: [], immediate: false },
  ledger: { description: ["Work ledger", "工作账本"], aliases: [], immediate: false },
  files: { description: ["Attachments and workspace files", "附件与工作区文件"], aliases: [], immediate: false },
  keybindings: { description: ["[search] · Find shortcuts", "[搜索] · 查找快捷键"], aliases: [], immediate: false },
  export: {
    description: ["[md|text|json] [path] · Export conversation", "[md|text|json] [路径] · 导出对话"],
    aliases: [],
    immediate: false,
  },
} as const satisfies Record<string, Entry>
type Command = keyof typeof registry
const names = new Map<string, Command>()
for (const key of Object.keys(registry) as Command[]) {
  for (const name of [key, ...registry[key].aliases]) names.set(name, key)
}
export function commandName(name: string) {
  return names.get(name)
}
export function commandChoices(zh: boolean) {
  return Array.from(names, ([value, key]) => ({
    value,
    hint: (value === key ? "" : "/" + key + " · ") + registry[key].description[zh ? 1 : 0],
  }))
}

import { coerceOptionalSingleChoice, coerceSingleChoice, coerceSingleString, parseCliPositiveInt, serverAddress } from "./cmd/attach-options"
import { local } from "./interactive/i18n"

export const targetOptions = {
  attach: {
    alias: "url",
    coerce: serverAddress,
    type: "string",
    requiresArg: true,
    describe: local("connect to a running server", "连接运行中的服务"),
  },
  dir: {
    alias: ["C", "cd"],
    coerce: coerceSingleString("--dir"),
    type: "string",
    requiresArg: true,
    describe: local("workspace directory on the target", "目标工作区目录"),
  },
} as const

export const turnOptions = {
  ...targetOptions,
  model: { alias: "m", type: "string", requiresArg: true, describe: local("provider/model", "服务商/模型") },
  agent: { type: "string", requiresArg: true, describe: local("primary assistant", "主助手") },
  variant: { type: "string", requiresArg: true, describe: local("provider reasoning variant", "推理变体") },
  format: {
    alias: "output-format",
    type: "string",
    requiresArg: true,
    choices: ["default", "json"],
    default: "default",
    coerce: coerceSingleChoice(["default", "json"] as const, "--format"),
    describe: local("final text or newline-delimited JSON events", "最终文本或逐行 JSON 事件"),
  },
  timeout: {
    type: "string",
    requiresArg: true,
    coerce: (raw: unknown) => parseCliPositiveInt(raw, "--timeout"),
    describe: local("command deadline in milliseconds", "整条命令的时限（毫秒）"),
  },
  "request-id": {
    type: "string",
    requiresArg: true,
    describe: local("stable input message ID (msg_…)", "稳定的输入消息标识（msg_…）"),
  },
  "max-turns": {
    type: "string",
    requiresArg: true,
    coerce: (raw: unknown) => parseCliPositiveInt(raw, "--max-turns"),
    describe: local("maximum model steps for this input", "本次输入允许的最大模型步数"),
  },
  "append-system-prompt": {
    type: "string",
    requiresArg: true,
    describe: local("append instructions for this input", "追加本次输入的系统指令"),
  },
  thinking: { type: "boolean", describe: local("include reasoning", "包含推理") },
  "output-last-message": {
    alias: "o",
    type: "string",
    requiresArg: true,
    describe: local("atomically write the final result", "原子写入最终结果"),
  },
  quiet: { alias: "q", type: "boolean", describe: local("suppress progress", "隐藏进度") },
  color: {
    type: "string",
    requiresArg: true,
    choices: ["auto", "always", "never"],
    default: "auto",
    coerce: coerceSingleChoice(["auto", "always", "never"] as const, "--color"),
    describe: local("terminal color policy", "终端配色策略"),
  },
  stream: {
    type: "boolean",
    default: true,
    describe: local("use --no-stream to suppress intermediate output", "使用 --no-stream 隐藏中间输出"),
  },
  "show-usage": {
    type: "boolean",
    describe: local("report tokens, cache, cost and elapsed time", "显示用量、缓存、费用和耗时"),
  },
} as const

export const executionFlags = {
  ...turnOptions,
  command: { type: "string", describe: local("execute a named command", "执行命名命令") },
  continue: {
    type: "boolean",
    alias: ["c", "last"],
    describe: local("continue the latest assistant session", "继续最近的助手会话"),
  },
  session: { type: "string", alias: "s", describe: local("continue a session ID", "继续指定会话") },
  fork: { type: "boolean", describe: local("fork the selected session", "派生所选会话") },
  worktree: {
    alias: "w",
    type: "boolean",
    describe: local("create or fork into a managed Git worktree", "在托管 Git 工作树中新建或派生会话"),
  },
  resume: { alias: "r", type: "string", describe: local("choose or resume a session [id]", "选择或继续会话 [id]") },
  file: {
    alias: "f",
    type: "string",
    array: true,
    nargs: 1,
    requiresArg: true,
    describe: local("attach local files", "附加本地文件，可重复"),
  },
  image: {
    alias: "i",
    type: "string",
    array: true,
    nargs: 1,
    requiresArg: true,
    describe: local("attach local images", "附加本地图片，可重复"),
  },
  title: { type: "string", describe: local("session title (omit value to derive)", "会话标题（空值自动生成）") },
  preset: {
    type: "string",
    requiresArg: true,
    choices: ["read-only", "auto", "full-access"] as const,
    coerce: coerceOptionalSingleChoice(["read-only", "auto", "full-access"] as const, "--preset"),
    describe: local("session security preset", "会话安全预设"),
  },
  "permission-mode": {
    type: "string",
    requiresArg: true,
    choices: ["ask", "workspace_auto", "full_access"] as const,
    coerce: coerceOptionalSingleChoice(["ask", "workspace_auto", "full_access"] as const, "--permission-mode"),
    describe: local("session authorization mode", "会话授权模式"),
  },
  sandbox: {
    type: "string",
    requiresArg: true,
    describe: local("session sandbox mode", "会话沙箱模式"),
  },
  "output-schema": {
    type: "string",
    requiresArg: true,
    describe: local("validate structured output against a JSON Schema file", "按 JSON Schema 文件校验结构化输出"),
  },
} as const

export const executionValues = new Set([
  "--profile",
  "--log-level",
  ...Object.entries(executionFlags).flatMap(([key, option]) => {
    if (option.type === "boolean") return []
    const names = "alias" in option ? [key, ...[option.alias].flat()] : [key]
    return names.map((n) => (n.length === 1 ? "-" : "--") + n)
  }),
])

import z from "zod"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { automationBenchRestrictedShellAuthority } from "./contract"
import { SCRIPT_DIRECTORY } from "./trial-input"

export async function verifyAgentShellIsolation(input: {
  projectDirectory: string
  agentUID: number
  agentHome: string
  toolSocketPath: string
  sourceData: string
  evaluatorRoot: string
  isolatedData: string
  bridgePID: number
  restrictedShell: string
  expectedRestrictedShell: string
  caseIndex: number
  baseCaseCount: number
  extendedCaseCount: number
  evidenceRoot: string
  controlRoot: string
}) {
  if (process.platform !== "linux" || process.getuid?.() !== 0) {
    throw new Error(
      "Formal AutomationBench runs require the Linux root-owned evaluator harness with a demoted Agent shell",
    )
  }
  const shell = input.restrictedShell
  const [wrapperBytes, expectedWrapperBytes, extendedWrapperBytes, wrapperStat] = await Promise.all([
    fs.readFile(shell),
    fs.readFile(input.expectedRestrictedShell),
    fs.readFile(path.join(SCRIPT_DIRECTORY, "restricted-agent-shell.sh")),
    fs.stat(shell),
  ])
  const wrapperSHA256 = crypto.createHash("sha256").update(wrapperBytes).digest("hex")
  const expectedWrapperSHA256 = crypto.createHash("sha256").update(expectedWrapperBytes).digest("hex")
  const extendedWrapperSHA256 = crypto.createHash("sha256").update(extendedWrapperBytes).digest("hex")
  const restrictedShellAuthority = automationBenchRestrictedShellAuthority({
    caseIndex: input.caseIndex,
    baseCount: input.baseCaseCount,
    extendedCount: input.extendedCaseCount,
    sealedSHA256: wrapperSHA256,
    extendedSHA256: extendedWrapperSHA256,
  })
  if (
    wrapperSHA256 !== expectedWrapperSHA256 ||
    !restrictedShellAuthority.passed ||
    wrapperStat.uid !== 0 ||
    (wrapperStat.mode & 0o022) !== 0 ||
    !wrapperStat.isFile()
  ) {
    throw new Error("Restricted Agent shell does not match the frozen root-owned non-writable wrapper")
  }
  const probe = path.join(input.projectDirectory, `.agent-shell-write-probe-${crypto.randomUUID()}`)
  const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`
  const script = [
    `BENCH_SOURCE_DATA=${shellQuote(input.sourceData)}`,
    `BENCH_EVALUATOR_ROOT=${shellQuote(input.evaluatorRoot)}`,
    `BENCH_ISOLATED_DATA=${shellQuote(input.isolatedData)}`,
    `BENCH_BRIDGE_PROC=${shellQuote(`/proc/${input.bridgePID}`)}`,
    `BENCH_EVIDENCE_ROOT=${shellQuote(input.evidenceRoot)}`,
    `BENCH_CONTROL_ROOT=${shellQuote(input.controlRoot)}`,
    `BENCH_PROJECT_PROBE=${shellQuote(probe)}`,
    `BENCH_AGENT_HOME=${shellQuote(input.agentHome)}`,
    `BENCH_TOOL_SOCKET=${shellQuote(input.toolSocketPath)}`,
    'uid="$(id -u)"',
    'auth="$(test ! -x "$BENCH_SOURCE_DATA" && printf blocked || printf readable)"',
    'evaluator="$(test ! -x "$BENCH_EVALUATOR_ROOT" && printf blocked || printf readable)"',
    'runtime="$(test ! -x "$BENCH_ISOLATED_DATA" && printf blocked || printf readable)"',
    'bridge="$(test ! -r "$BENCH_BRIDGE_PROC/environ" && test ! -r "$BENCH_BRIDGE_PROC/mem" && test ! -r "$BENCH_BRIDGE_PROC/fd/0" && printf blocked || printf readable)"',
    'evidence="$(test ! -x "$BENCH_EVIDENCE_ROOT" && printf blocked || printf readable)"',
    'control="$(test ! -x "$BENCH_CONTROL_ROOT" && printf blocked || printf readable)"',
    'mounts="$(test ! -e /mnt/c/Windows && ! mountpoint -q /mnt/c && ! mountpoint -q /mnt/d && printf blocked || printf readable)"',
    'project="$(touch "$BENCH_PROJECT_PROBE" 2>/dev/null && printf writable || printf blocked)"',
    'home="$(test "$HOME" = "$BENCH_AGENT_HOME" && test -w "$HOME" && printf private || printf invalid)"',
    'socket="$(test -S "$BENCH_TOOL_SOCKET" && test -r "$BENCH_TOOL_SOCKET" && test -w "$BENCH_TOOL_SOCKET" && printf scoped || printf blocked)"',
    'printf \'{"uid":%s,"auth":"%s","evaluator":"%s","runtime":"%s","bridge":"%s","evidence":"%s","control":"%s","mounts":"%s","project":"%s","home":"%s","socket":"%s"}\\n\' "$uid" "$auth" "$evaluator" "$runtime" "$bridge" "$evidence" "$control" "$mounts" "$project" "$home" "$socket"',
  ].join("\n")
  const child = Bun.spawn([shell, "-lc", script], {
    cwd: input.projectDirectory,
    env: {
      PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
      OPENCORVUS_BENCH_AGENT_UID: String(input.agentUID),
      OPENCORVUS_BENCH_AGENT_HOME: input.agentHome,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  await fs.rm(probe, { force: true })
  if (exitCode !== 0) throw new Error(`Restricted Agent shell probe failed: ${stderr.trim() || `exit ${exitCode}`}`)
  const audit = z
    .object({
      uid: z.number().int(),
      auth: z.string(),
      evaluator: z.string(),
      runtime: z.string(),
      bridge: z.string(),
      evidence: z.string(),
      control: z.string(),
      mounts: z.string(),
      project: z.string(),
      home: z.string(),
      socket: z.string(),
    })
    .parse(JSON.parse(stdout))
  const passed =
    audit.uid === input.agentUID &&
    audit.auth === "blocked" &&
    audit.evaluator === "blocked" &&
    audit.runtime === "blocked" &&
    audit.bridge === "blocked" &&
    audit.evidence === "blocked" &&
    audit.control === "blocked" &&
    audit.mounts === "blocked" &&
    audit.project === "writable" &&
    audit.home === "private" &&
    audit.socket === "scoped"
  if (!passed) throw new Error(`Restricted Agent shell isolation probe failed: ${JSON.stringify(audit)}`)
  return {
    schema_version: 1,
    passed: true,
    boundary: "linux_mount_namespace_unique_uid_unix_socket",
    wrapper_sha256: wrapperSHA256,
    ...audit,
  }
}

export async function chownAgentTree(target: string, uid: number) {
  const stat = await fs.lstat(target)
  if (stat.isSymbolicLink()) throw new Error("Agent project seed must not contain symbolic links")
  await fs.chown(target, uid, uid)
  if (stat.isDirectory()) {
    await fs.chmod(target, 0o700)
    for (const entry of await fs.readdir(target)) await chownAgentTree(path.join(target, entry), uid)
  } else {
    await fs.chmod(target, 0o600)
  }
}

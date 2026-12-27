import { randomUUID } from "node:crypto"
import { awaitWithAbort } from "@/util/abort"
import { lstat, mkdir, readFile, readlink, symlink } from "node:fs/promises"
import path from "node:path"
import { Filesystem } from "../util/filesystem"
import {
  type OciTaskContainerDescriptor,
  type OciTaskContainerCommand,
  OciTaskContainerUnavailableError,
  controlCommand,
  taskIdentity,
  containerPaths,
  readTerminalEvidence,
  replayTerminalEvidenceFailure,
  captureAndPersistTerminalFailure,
  inspectUnitRuntime,
  isTrustedRunningUnit,
} from "./oci-task-control"
export {
  type OciTaskContainerDescriptor,
  type OciTaskContainerCommand,
  type OciTaskContainerControlResult,
  OciTaskContainerUnavailableError,
  taskContainerRuntimeStateError,
  captureFailedUnitDiagnostics,
} from "./oci-task-control"

function ociConfig(input: {
  descriptor: OciTaskContainerDescriptor
  sourceRoot: string
}) {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  if (uid === undefined || gid === undefined) {
    throw new OciTaskContainerUnavailableError("Rootless OCI Task Container requires a POSIX user identity")
  }
  const resources = input.descriptor.resources
  return {
    ociVersion: "1.2.1",
    process: {
      terminal: false,
      user: { uid: 0, gid: 0 },
      args: [
        "/usr/bin/bash",
        "-lc",
        "/usr/sbin/ip link set lo up && exec /usr/bin/sleep infinity",
      ],
      env: ["PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/home", "LANG=C.UTF-8"],
      cwd: "/workspace",
      capabilities: {
        bounding: ["CAP_NET_ADMIN"],
        effective: ["CAP_NET_ADMIN"],
        permitted: ["CAP_NET_ADMIN"],
        inheritable: [],
        ambient: [],
      },
      rlimits: [{ type: "RLIMIT_NOFILE", hard: resources.nofileMax, soft: resources.nofileMax }],
      noNewPrivileges: true,
    },
    root: { path: "rootfs", readonly: true },
    hostname: `opencorvus-${taskIdentity(input.sourceRoot).slice(0, 12)}`,
    mounts: [
      { destination: "/proc", type: "proc", source: "proc", options: ["nosuid", "noexec", "nodev"] },
      {
        destination: "/dev",
        type: "tmpfs",
        source: "tmpfs",
        options: ["nosuid", "strictatime", "mode=755", "size=65536k"],
      },
      {
        destination: "/dev/pts",
        type: "devpts",
        source: "devpts",
        options: ["nosuid", "noexec", "newinstance", "ptmxmode=0666", "mode=0620"],
      },
      {
        destination: "/dev/shm",
        type: "tmpfs",
        source: "shm",
        options: ["nosuid", "noexec", "nodev", "mode=1777", "size=65536k"],
      },
      {
        destination: "/usr",
        type: "none",
        source: path.join(input.descriptor.toolchainRoot, "usr"),
        options: ["rbind", "ro", "nosuid", "nodev"],
      },
      {
        destination: "/etc",
        type: "none",
        source: path.join(input.descriptor.toolchainRoot, "etc"),
        options: ["rbind", "ro", "nosuid", "nodev", "noexec"],
      },
      {
        destination: "/opt",
        type: "none",
        source: path.join(input.descriptor.toolchainRoot, "opt"),
        options: ["rbind", "ro", "nosuid", "nodev"],
      },
      {
        destination: "/workspace",
        type: "none",
        source: input.sourceRoot,
        options: ["rbind", "rw", "nosuid", "nodev"],
      },
      {
        destination: "/tmp",
        type: "tmpfs",
        source: "tmpfs",
        options: ["rw", "nosuid", "nodev", `size=${resources.tmpfsMaxBytes}`, "mode=1777"],
      },
      {
        destination: "/home",
        type: "tmpfs",
        source: "tmpfs",
        options: ["rw", "nosuid", "nodev", "mode=700", `size=${resources.tmpfsMaxBytes}`],
      },
    ],
    linux: {
      uidMappings: [{ containerID: 0, hostID: uid, size: 1 }],
      gidMappings: [{ containerID: 0, hostID: gid, size: 1 }],
      namespaces: ["pid", "ipc", "uts", "mount", "network", "cgroup", "user"].map((type) => ({ type })),
      maskedPaths: [
        "/proc/acpi",
        "/proc/asound",
        "/proc/kcore",
        "/proc/keys",
        "/proc/latency_stats",
        "/proc/timer_list",
        "/proc/timer_stats",
        "/proc/sched_debug",
        "/proc/scsi",
      ],
      readonlyPaths: ["/proc/bus", "/proc/fs", "/proc/irq", "/proc/sys", "/proc/sysrq-trigger"],
    },
  }
}

/** Validate every component before descending. A prior crash may have
 * published any prefix of the directories and links, including all four. */
export async function initializeBundle(input: {
  descriptor: OciTaskContainerDescriptor
  taskID: string
  config: string
}) {
  const paths = containerPaths(input.descriptor, input.taskID)
  const mismatch = (resource: string) =>
    new OciTaskContainerUnavailableError(
      `Task ${input.taskID} OCI bundle does not match its immutable binding: ${resource}`,
    )
  const alreadyExists = (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error
  }
  const control = path.join(input.descriptor.outerSourceRoot, "control")
  for (const directory of [
    control,
    path.dirname(paths.root),
    paths.root,
    paths.bundle,
    paths.rootfs,
    paths.processes,
    paths.stateRoot,
  ]) {
    await mkdir(directory).catch(alreadyExists)
    if (!(await lstat(directory)).isDirectory()) throw mismatch(directory)
  }
  const verifiedConfig = async () => {
    const stat = await lstat(paths.config).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
      return undefined
    })
    if (!stat) return false
    if (!stat.isFile() || (await readFile(paths.config, "utf8")) !== input.config) throw mismatch(paths.config)
    return true
  }
  const published = await verifiedConfig()
  for (const name of ["bin", "sbin", "lib", "lib64"]) {
    const link = path.join(paths.rootfs, name)
    const target = path.join("usr", name)
    await symlink(target, link, "dir").catch(alreadyExists)
    if (!(await lstat(link)).isSymbolicLink() || (await readlink(link)) !== target) throw mismatch(link)
  }
  // Publish a completely flushed temporary file with a no-replace rename.
  // A concurrent initializer must have committed the very same configuration.
  if (!published && !(await Filesystem.writeDurableAtomicIfAbsent(paths.config, input.config, 0o600))) {
    if (!(await verifiedConfig())) throw mismatch(paths.config)
  }
  return paths
}

const starts = new Map<string, Promise<ReturnType<typeof containerPaths>>>()

async function ensureOciTaskContainer(input: {
  descriptor: OciTaskContainerDescriptor
  taskID: string
  sourceRoot: string
  brokerEnvironment: NodeJS.ProcessEnv
}) {
  const config = `${JSON.stringify(ociConfig(input), null, 2)}\n`
  const existing = starts.get(input.taskID)
  if (existing) {
    const running = await existing
    if (running.root !== containerPaths(input.descriptor, input.taskID).root)
      throw new OciTaskContainerUnavailableError("Concurrent Task container root differs from its immutable binding")
    return initializeBundle({ ...input, config })
  }
  const operation = (async () => {
    const paths = await initializeBundle({ ...input, config })
    const terminalEvidence = await readTerminalEvidence(paths)
    if (terminalEvidence) {
      throw await replayTerminalEvidenceFailure({
        descriptor: input.descriptor,
        paths,
        brokerEnvironment: input.brokerEnvironment,
        evidence: terminalEvidence,
      })
    }
    const controller = await controlCommand({
      executable: input.descriptor.systemctl,
      args: ["--user", "show", input.descriptor.controllerUnit, "--property=ActiveState", "--value"],
      cwd: input.descriptor.outerVisibleRoot,
      env: input.brokerEnvironment,
    })
    if (controller.code !== 0 || controller.stdout !== "active") {
      throw new OciTaskContainerUnavailableError(
        `Execution Capsule controller ${input.descriptor.controllerUnit} is ${controller.stdout || "unavailable"}`,
      )
    }
    const unit = await inspectUnitRuntime({ descriptor: input.descriptor, paths, brokerEnvironment: input.brokerEnvironment })
    if (unit.result.code !== 0) {
      throw await captureAndPersistTerminalFailure({
        descriptor: input.descriptor,
        paths,
        brokerEnvironment: input.brokerEnvironment,
        observation: `inspect:${unit.result.code}:${unit.result.stdout}:${unit.result.stderr}`,
      })
    }
    if (unit.runtime?.activeState === "inactive") {
      const slice = await controlCommand({
        executable: input.descriptor.systemctl,
        args: [
          "--user",
          "set-property",
          "--runtime",
          paths.sliceName,
          `MemoryMax=${input.descriptor.resources.memoryMaxBytes}`,
          `TasksMax=${input.descriptor.resources.tasksMax}`,
          `CPUQuota=${input.descriptor.resources.cpuQuotaPercent}%`,
        ],
        cwd: input.descriptor.outerVisibleRoot,
        env: input.brokerEnvironment,
      })
      if (slice.code !== 0) throw new OciTaskContainerUnavailableError(`Task slice creation failed: ${slice.stderr}`)
      const started = await controlCommand({
        executable: input.descriptor.systemdRun,
        args: [
          "--user",
          "--quiet",
          `--unit=${paths.unitName}`,
          `--slice=${paths.sliceName}`,
          "--property=KillMode=control-group",
          "--property=RemainAfterExit=yes",
          "--property=SuccessExitStatus=137",
          "--property=TimeoutStopSec=10s",
          `--property=ExecStop=${input.descriptor.runc} --root ${paths.stateRoot} kill --all ${paths.containerID} KILL`,
          `--property=ExecStopPost=${input.descriptor.runc} --root ${paths.stateRoot} delete --force ${paths.containerID}`,
          `--property=BindsTo=${input.descriptor.controllerUnit}`,
          `--property=After=${input.descriptor.controllerUnit}`,
          input.descriptor.runc,
          "--root",
          paths.stateRoot,
          "run",
          "--bundle",
          paths.bundle,
          "--keep",
          paths.containerID,
        ],
        cwd: input.descriptor.outerSourceRoot,
        env: input.brokerEnvironment,
      })
      if (started.code !== 0) {
        throw await captureAndPersistTerminalFailure({
          descriptor: input.descriptor,
          paths,
          brokerEnvironment: input.brokerEnvironment,
          observation: `start:${started.code}:${started.stdout}:${started.stderr}`,
        })
      }
    } else if (!unit.runtime || !isTrustedRunningUnit(unit.runtime)) {
      throw await captureAndPersistTerminalFailure({
        descriptor: input.descriptor,
        paths,
        brokerEnvironment: input.brokerEnvironment,
        observation: `existing:${unit.result.stdout}`,
      })
    }
    let lastState = ""
    let lastActivity = Date.now()
    while (Date.now() - lastActivity <= 15_000) {
      // Both controller probes belong to the registered preparation interval.
      const [stateProbe, unitProbe] = await Promise.allSettled([
        controlCommand({
          executable: input.descriptor.runc,
          args: ["--root", paths.stateRoot, "state", paths.containerID],
          cwd: input.descriptor.outerSourceRoot,
          env: input.brokerEnvironment,
        }),
        inspectUnitRuntime({ descriptor: input.descriptor, paths, brokerEnvironment: input.brokerEnvironment }),
      ])
      if (stateProbe.status === "rejected") throw stateProbe.reason
      if (unitProbe.status === "rejected") throw unitProbe.reason
      const container = stateProbe.value
      const service = unitProbe.value
      const observation = `${service.result.code}:${service.result.stdout}|${container.code}:${container.stdout}`
      if (observation !== lastState) {
        lastState = observation
        lastActivity = Date.now()
      }
      if (service.runtime && isTrustedRunningUnit(service.runtime) && container.code === 0) {
        const state = JSON.parse(container.stdout) as { id?: unknown; status?: unknown; pid?: unknown }
        if (state.id === paths.containerID && state.status === "running" && Number.isInteger(state.pid) && Number(state.pid) > 0) {
          return paths
        }
      }
      if (!service.runtime || !isTrustedRunningUnit(service.runtime)) {
        throw await captureAndPersistTerminalFailure({
          descriptor: input.descriptor,
          paths,
          brokerEnvironment: input.brokerEnvironment,
          observation: lastState,
        })
      }
      await Bun.sleep(50)
    }
    throw await captureAndPersistTerminalFailure({
      descriptor: input.descriptor,
      paths,
      brokerEnvironment: input.brokerEnvironment,
      observation: lastState,
    })
  })()
  starts.set(input.taskID, operation)
  try {
    return await operation
  } finally {
    starts.delete(input.taskID)
  }
}

export async function createOciTaskExec(input: {
  descriptor: OciTaskContainerDescriptor
  taskID: string
  sourceRoot: string
  command: OciTaskContainerCommand
  signal?: AbortSignal
  brokerEnvironment: NodeJS.ProcessEnv
}) {
  input.signal?.throwIfAborted()
  const paths = await awaitWithAbort(ensureOciTaskContainer(input), input.signal)
  input.signal?.throwIfAborted()
  const commandID = randomUUID()
  const processFile = path.join(paths.processes, `${commandID}.json`)
  const processSpec = {
    terminal: false,
    user: { uid: 0, gid: 0 },
    args: [input.command.executable, ...input.command.args],
    env: ["PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/home", "LANG=C.UTF-8", ...input.command.environment],
    cwd: input.command.cwd,
    capabilities: { bounding: [], effective: [], permitted: [], inheritable: [], ambient: [] },
    rlimits: [
      {
        type: "RLIMIT_NOFILE",
        hard: input.descriptor.resources.nofileMax,
        soft: input.descriptor.resources.nofileMax,
      },
    ],
    noNewPrivileges: true,
  }
  if (!(await Filesystem.writeAtomicIfAbsent(processFile, `${JSON.stringify(processSpec, null, 2)}\n`, 0o600)))
    throw new OciTaskContainerUnavailableError(`Task ${input.taskID} process file already exists`)
  return {
    executable: input.descriptor.runc,
    args: ["--root", paths.stateRoot, "exec", "--process", processFile, paths.containerID],
    cwd: input.descriptor.outerSourceRoot,
    env: input.brokerEnvironment,
    processFile,
    containerUnit: paths.unitName,
  }
}

export async function disposeOciTaskContainer(input: {
  descriptor: OciTaskContainerDescriptor
  taskID: string
  brokerEnvironment: NodeJS.ProcessEnv
}) {
  const pending = starts.get(input.taskID)
  if (pending) await pending
  const paths = containerPaths(input.descriptor, input.taskID)
  const terminalEvidence = await readTerminalEvidence(paths)
  if (terminalEvidence) {
    throw await replayTerminalEvidenceFailure({
      descriptor: input.descriptor,
      paths,
      brokerEnvironment: input.brokerEnvironment,
      evidence: terminalEvidence,
    })
  }
  const state = await inspectUnitRuntime({ descriptor: input.descriptor, paths, brokerEnvironment: input.brokerEnvironment })
  if (state.result.code !== 0) {
    throw await captureAndPersistTerminalFailure({
      descriptor: input.descriptor,
      paths,
      brokerEnvironment: input.brokerEnvironment,
      observation: `dispose-inspect:${state.result.code}:${state.result.stdout}:${state.result.stderr}`,
    })
  }
  if (state.runtime && isTrustedRunningUnit(state.runtime)) {
    const stopped = await controlCommand({
      executable: input.descriptor.systemctl,
      args: ["--user", "stop", paths.unitName],
      cwd: input.descriptor.outerVisibleRoot,
      env: input.brokerEnvironment,
    })
    if (stopped.code !== 0) {
      throw await captureAndPersistTerminalFailure({
        descriptor: input.descriptor,
        paths,
        brokerEnvironment: input.brokerEnvironment,
        observation: `dispose-stop:${stopped.code}:${stopped.stdout}:${stopped.stderr}`,
      })
    }
  } else if (state.runtime?.activeState !== "inactive") {
    throw await captureAndPersistTerminalFailure({
      descriptor: input.descriptor,
      paths,
      brokerEnvironment: input.brokerEnvironment,
      observation: `dispose-existing:${state.result.stdout}`,
    })
  }
  const terminal = await inspectUnitRuntime({ descriptor: input.descriptor, paths, brokerEnvironment: input.brokerEnvironment })
  if (terminal.result.code !== 0 || terminal.runtime?.activeState !== "inactive") {
    throw await captureAndPersistTerminalFailure({
      descriptor: input.descriptor,
      paths,
      brokerEnvironment: input.brokerEnvironment,
      observation: `dispose:${terminal.result.code}:${terminal.result.stdout}:${terminal.result.stderr}`,
    })
  }
}

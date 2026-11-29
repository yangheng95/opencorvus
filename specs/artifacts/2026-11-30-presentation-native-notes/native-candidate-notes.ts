import fs from 'node:fs/promises'
import path from 'node:path'
import { bootstrapIsolatedTestRuntime, applyIsolatedTestUserEnvironment } from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import { prepareTestProcessSupervisor } from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor = prepareTestProcessSupervisor()
const isolated = await bootstrapIsolatedTestRuntime('runner')
applyIsolatedTestUserEnvironment(isolated)
if (supervisor) process.env.OPENCORVUS_PROCESS_SUPERVISOR = supervisor
const { Process } = await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const { prepareWorkArtifactRuntimeEnvironment, defaultWorkArtifactPresentationDependencies } = await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const scratch = import.meta.dir
const cwd = path.join(scratch, 'native-candidate-readonly')
await fs.mkdir(cwd, { recursive: true })
const source = path.join(cwd, 'candidate.pptx')
const original = await fs.readFile(path.join(scratch, 'run307-final-source.pptx'))
await fs.writeFile(source, original)
const executable = await defaultWorkArtifactPresentationDependencies.officeCliPath()
const env = await prepareWorkArtifactRuntimeEnvironment(cwd)
const receipts = []
const commands: Array<[string, string[]]> = [['native-candidate-query', ['query', source, 'notes', '--json']]]
for (let slide = 1; slide <= 4; slide++) commands.push(['native-candidate-notes-'+slide, ['get', source, '/slide['+slide+']/notes', '--json']])
for (const [name, args] of commands) {
  const result = await Process.runHost([executable, ...args], { cwd, env, owner: 'presentation-native-notes-acceptance', inactivityTimeoutMs: 60000, maxOutputBytes: 1024*1024, nothrow: true })
  await fs.writeFile(path.join(scratch, name+'.json'), result.stdout)
  await fs.writeFile(path.join(scratch, name+'.stderr.txt'), result.stderr)
  receipts.push({ name, exitCode: result.code, outputBytes: Buffer.byteLength(result.stdout) })
  if (result.code !== 0) throw Error(name+' failed '+result.code)
}
if (!(await fs.readFile(source)).equals(original)) throw Error('Read-only source identity changed')
await fs.writeFile(path.join(scratch, 'native-candidate-receipts.json'), JSON.stringify(receipts, null, 2)+'\n')
console.log(JSON.stringify(receipts))

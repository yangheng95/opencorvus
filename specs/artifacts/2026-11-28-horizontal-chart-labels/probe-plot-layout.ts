import fs from 'node:fs/promises'
import path from 'node:path'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment} from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import {prepareTestProcessSupervisor} from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const scratch=import.meta.dir
applyIsolatedTestUserEnvironment(await bootstrapIsolatedTestRuntime('horizontal-chart-native-layout'))
const supervisor=prepareTestProcessSupervisor();if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const {prepareWorkArtifactRuntimeEnvironment,parseWorkArtifactRuntimeJson}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const {WorkArtifactTargetPackageManifestSchema,verifyWorkArtifactTargetPackageManifest,WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/runtime/package-manifest.ts')
const {parseWorkArtifactRuntimeLock,WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/runtime/runtime-lock.ts')
const runtime=JSON.parse(await fs.readFile(path.join(scratch,'run180-runtime.json'),'utf8'))
const executable=runtime.officeEnvironment.executable,root=path.dirname(path.dirname(executable))
const manifest=WorkArtifactTargetPackageManifestSchema.parse(JSON.parse(await fs.readFile(path.join(root,WORK_ARTIFACT_TARGET_PACKAGE_MANIFEST),'utf8')))
const lock=parseWorkArtifactRuntimeLock(JSON.parse(await fs.readFile(path.join(root,WORK_ARTIFACT_RUNTIME_LOCK_PACKAGE_PATH),'utf8')))
await verifyWorkArtifactTargetPackageManifest({root,target:manifest.target,lock})
const cwd=path.join(scratch,'native-layout-probe');await fs.mkdir(cwd,{recursive:true})
const output=path.join(cwd,'probe.pptx');await fs.copyFile(path.join(scratch,'validation-2','北仓分类净额横向图.pptx'),output)
const calls:unknown[]=[]
async function run(args:string[]){const result=await Process.runHost([executable,...args],{cwd,env:await prepareWorkArtifactRuntimeEnvironment(cwd),timeoutMs:45000,inactivityTimeoutMs:45000,maxOutputBytes:4*1024*1024});if(result.code!==0)throw new Error(JSON.stringify({args,code:result.code,stderr:result.stderr.toString()}));return result}
async function json(args:string[]){const value=parseWorkArtifactRuntimeJson((await run(args)).stdout,'native layout investigation');calls.push({args,result:value});return value}
await fs.writeFile(path.join(cwd,'before.html'),(await run(['view',output,'html'])).stdout)
await json(['set',output,'/slide[1]/chart[1]','--prop','plotArea.x=0.2','--prop','plotArea.y=0.05','--prop','plotArea.w=0.75','--prop','plotArea.h=0.85','--json'])
await json(['get',output,'/slide[1]/chart[1]','--json'])
await json(['validate',output,'--json'])
await fs.writeFile(path.join(cwd,'after.html'),(await run(['view',output,'html'])).stdout)
await verifyWorkArtifactTargetPackageManifest({root,target:manifest.target,lock})
await fs.writeFile(path.join(scratch,'native-layout-probe.json'),JSON.stringify({runtime:'1.0.158',managedFiles:manifest.files.length,calls},null,2)+'\n')
console.log(JSON.stringify({status:'native commands completed',output,calls:calls.length}))

import fs from 'node:fs/promises'
import path from 'node:path'
import { bootstrapIsolatedTestRuntime, applyIsolatedTestUserEnvironment } from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import { prepareTestProcessSupervisor } from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor()
const isolated=await bootstrapIsolatedTestRuntime('runner')
applyIsolatedTestUserEnvironment(isolated)
if(supervisor) process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const { Process }=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const { prepareWorkArtifactRuntimeEnvironment, defaultWorkArtifactPresentationDependencies }=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const { renderOfficeHtml }=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const scratch=import.meta.dir
const cwd=path.join(scratch,'native-final-source-review')
await fs.mkdir(cwd,{recursive:true})
const source=path.join(cwd,'candidate.xlsx')
await fs.copyFile(path.join(scratch,'run309-candidate-source.xlsx'),source)
const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath()
const env=await prepareWorkArtifactRuntimeEnvironment(cwd)
const receipts:Array<Record<string,unknown>>=[]
async function run(name:string,args:string[]){
 const result=await Process.runHost([executable,...args],{cwd,env,owner:'spreadsheet-native-chart-investigation',inactivityTimeoutMs:60000,maxOutputBytes:2*1024*1024,nothrow:true})
 await fs.writeFile(path.join(scratch,name+(name.endsWith('html')?'.html':'.json')),result.stdout)
 await fs.writeFile(path.join(scratch,name+'.stderr.txt'),result.stderr)
 receipts.push({name,exitCode:result.code,stdoutBytes:result.stdout.byteLength,stderrBytes:result.stderr.byteLength})
 await fs.writeFile(path.join(scratch,'run310-native-receipts.json'),JSON.stringify(receipts,null,2)+'\n')
 if(result.code!==0) throw Error(name+' exit '+result.code)
 return result
}
await run('run310-native-detail',['get',source,'/明细','--depth','1','--json'])
await run('run310-native-summary',['get',source,'/类型汇总','--depth','1','--json'])
await run('run310-native-chart',['get',source,'/类型汇总/chart[1]','--json'])
await run('run310-native-validation',['validate',source,'--json'])
if(!(await fs.readFile(source)).equals(await fs.readFile(path.join(scratch,'run309-candidate-source.xlsx'))))throw Error('Original workbook changed')
await fs.writeFile(path.join(scratch,'run310-native-receipts.json'),JSON.stringify(receipts,null,2)+'\n')
console.log(JSON.stringify(receipts))

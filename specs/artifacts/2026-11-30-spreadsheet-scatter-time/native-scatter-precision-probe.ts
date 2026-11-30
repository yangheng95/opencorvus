import fs from 'node:fs/promises'
import path from 'node:path'
import { bootstrapIsolatedTestRuntime, applyIsolatedTestUserEnvironment } from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import { prepareTestProcessSupervisor } from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const {prepareWorkArtifactRuntimeEnvironment,defaultWorkArtifactPresentationDependencies,inspectOfficePackage}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const {renderOfficeHtml}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const scratch=import.meta.dir;const cwd=path.join(scratch,'native-scatter-precision-probe');await fs.mkdir(cwd,{recursive:true});const source=path.join(cwd,'native-scatter-precision.xlsx');const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath();const env=await prepareWorkArtifactRuntimeEnvironment(cwd)
const receipts:Array<Record<string,unknown>>=[]
async function run(name:string,args:string[]){
 const result=await Process.runHost([executable,...args],{cwd,env,owner:'spreadsheet-native-scatter-precision-investigation',inactivityTimeoutMs:60000,maxOutputBytes:4*1024*1024,nothrow:true})
 await fs.writeFile(path.join(scratch,name+(name.endsWith('html')?'.html':'.json')),result.stdout);await fs.writeFile(path.join(scratch,name+'.stderr.txt'),result.stderr)
 receipts.push({name,exitCode:result.code,stdoutBytes:result.stdout.byteLength,stderrBytes:result.stderr.byteLength});await fs.writeFile(path.join(scratch,'native-scatter-precision-receipts.json'),JSON.stringify(receipts,null,2)+'\n');if(result.code!==0)throw Error(name+' exit '+result.code);return result
}
await run('native-scatter-precision-create',['create',source,'--type','xlsx','--locale','zh-CN','--json'])
const rows=[['距首事件小时','金额','事件编号','UTC发生时间'],[1e-7,-2.5,'R02','2026-11-28T11:00:00Z'],[0.5,8,'R04','2026-11-28T11:30:00Z'],[7,0,'R03','2026-11-28T18:00:00Z'],[17.5,12.5,'R01','2026-11-29T04:30:00Z']]
const commands:any[]=[{command:'set',path:'/Sheet1',props:{name:'事件顺序'}}]
rows.forEach((row,r)=>row.forEach((value,c)=>commands.push({command:'set',path:'/事件顺序/'+String.fromCharCode(65+c)+(r+1),props:{value:String(value),type:typeof value==='number'?'number':'string','font.size':'11pt',...(r===0?{bold:'true',fill:'E8EEF8'}:{}),...(typeof value==='number'?{numberFormat:'0.00;[Red]-0.00;0.00'}:{})}})))
commands.push({command:'set',path:'/事件顺序/A7',props:{value:'净额',type:'string'}},{command:'set',path:'/事件顺序/B7',props:{formula:'SUM(B2:B5)',numberFormat:'0.00'}},{command:'set',path:'/事件顺序',props:{autofit:'true'}},{command:'set',path:'/事件顺序/col[1]',props:{width:'18'}},{command:'set',path:'/事件顺序/col[2]',props:{width:'28'}},{command:'set',path:'/事件顺序/col[3]',props:{width:'18'}},{command:'add',parent:'/事件顺序',type:'chart',props:{type:'scatter',scatterStyle:'marker',title:'距首事件小时与金额（数值双轴）','title.lang':'zh-CN',dataRange:'B1:B5',categories:'A2:A5',anchor:'A9:L26'}})
const batch=path.join(cwd,'batch.json');await fs.writeFile(batch,JSON.stringify(commands));await run('native-scatter-precision-batch',['batch',source,'--input',batch,'--stop-on-error','--json'])
await run('native-scatter-precision-get',['get',source,'/事件顺序','--depth','2','--json']);await run('native-scatter-precision-chart',['get',source,'/事件顺序/chart[1]','--json']);await run('native-scatter-precision-total',['get',source,'/事件顺序/B7','--json']);await run('native-scatter-precision-validate',['validate',source,'--json']);const html=await run('native-scatter-precision-html',['view',source,'html'])
const bytes=await fs.readFile(source);const inspection=await inspectOfficePackage(bytes,'xlsx');await fs.writeFile(path.join(scratch,'native-scatter-precision-package.json'),JSON.stringify({status:'passed',bytes:bytes.length,inspection},null,2)+'\n')
const rendered=await renderOfficeHtml({html:html.stdout.toString(),directory:cwd,format:'xlsx',executionAuthority:{kind:'host',cwd},abort:new AbortController().signal,timeoutMs:120000,maxBytes:80*1024*1024,maxUnits:1});await fs.writeFile(path.join(scratch,'native-scatter-precision-render.json'),JSON.stringify(rendered,null,2)+'\n');console.log(JSON.stringify({nativeCommands:receipts.length,sourceBytes:bytes.length,rendered}))

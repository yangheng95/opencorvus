import fs from 'node:fs/promises'
import path from 'node:path'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import {prepareTestProcessSupervisor}from'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const {prepareWorkArtifactRuntimeEnvironment,defaultWorkArtifactPresentationDependencies,inspectOfficePackage}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const {renderOfficeHtml}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const scratch=import.meta.dir;const cwd=path.join(scratch,'native-list-probe');await fs.mkdir(cwd,{recursive:true});const source=path.join(cwd,'native-list.docx');const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath();const env=await prepareWorkArtifactRuntimeEnvironment(cwd)
const receipts:Array<Record<string,unknown>>=[]
async function run(name:string,args:string[]){const result=await Process.runHost([executable,...args],{cwd,env,owner:'document-native-list-investigation',inactivityTimeoutMs:60000,maxOutputBytes:4*1024*1024,nothrow:true});await fs.writeFile(path.join(scratch,name+(name.endsWith('html')?'.html':'.json')),result.stdout);await fs.writeFile(path.join(scratch,name+'.stderr.txt'),result.stderr);receipts.push({name,exitCode:result.code,stdoutBytes:result.stdout.byteLength,stderrBytes:result.stderr.byteLength});await fs.writeFile(path.join(scratch,'native-list-receipts.json'),JSON.stringify(receipts,null,2)+'\n');if(result.code!==0)throw Error(name+' exit '+result.code);return result}
await run('native-list-create',['create',source,'--type','docx','--locale','zh-CN','--json'])
const commands:any[]=[]
function paragraph(text:string,extra:Record<string,string>={}){commands.push({command:'add',parent:'/body',type:'p',props:{text,size:'11pt',spaceAfter:'6pt',...extra}})}
paragraph('南仓接手核对步骤（原生列表调查）',{bold:'true',size:'20pt'})
paragraph('第一组：事件核对',{bold:'true',size:'14pt'})
for(const text of ['核对四条原始带时区时间戳，保留+14:00、-05:00和-12:00偏移。','按实际UTC顺序核对R02、R04、R03、R01。','逐项核对-2.50、8.00、0.00、12.50，金额与编号一一对应。','保留原始文件顺序；此项包含软换行\v第二行保留说明\t及制表符。'])paragraph(text,{listStyle:'numbered'})
paragraph('第二组：交接事项（独立起号）',{bold:'true',size:'14pt'})
paragraph('由李青核对样品领取登记，完成记录留空。',{listStyle:'numbered',start:'1'})
paragraph('逐项核对原始单据编号，不宣称业务核对已通过。',{listStyle:'numbered'})
paragraph('资料与信息边界',{bold:'true',size:'14pt'})
paragraph('四笔净额18.00；不混入另一份records.csv。',{listStyle:'bullet'})
paragraph('不推断币种、成本、利润或无记录期间的变化。',{listStyle:'bullet'})
const batch=path.join(cwd,'batch.json');await fs.writeFile(batch,JSON.stringify(commands));await run('native-list-batch',['batch',source,'--input',batch,'--stop-on-error','--json'])
await run('native-list-get',['get',source,'/','--depth','3','--json']);await run('native-list-paragraphs',['query',source,'paragraph[numid]','--json']);await run('native-list-numbering',['get',source,'/numbering','--depth','3','--json']);await run('native-list-validate',['validate',source,'--json']);const html=await run('native-list-html',['view',source,'html'])
const bytes=await fs.readFile(source);const inspection=await inspectOfficePackage(bytes,'docx');await fs.writeFile(path.join(scratch,'native-list-package.json'),JSON.stringify({status:'passed',bytes:bytes.length,inspection},null,2)+'\n')
const rendered=await renderOfficeHtml({html:html.stdout.toString(),directory:cwd,format:'docx',documentTables:[],executionAuthority:{kind:'host',cwd},abort:new AbortController().signal,timeoutMs:120000,maxBytes:80*1024*1024,maxUnits:4});await fs.writeFile(path.join(scratch,'native-list-render.json'),JSON.stringify(rendered,null,2)+'\n');console.log(JSON.stringify({nativeCommands:receipts.length,sourceBytes:bytes.length,rendered}))

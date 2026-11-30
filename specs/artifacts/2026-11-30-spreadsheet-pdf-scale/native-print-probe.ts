import fs from 'node:fs/promises'
import path from 'node:path'
import { bootstrapIsolatedTestRuntime, applyIsolatedTestUserEnvironment } from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import { prepareTestProcessSupervisor } from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const {prepareWorkArtifactRuntimeEnvironment,defaultWorkArtifactPresentationDependencies}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const {renderOfficeHtml}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const scratch=import.meta.dir;const cwd=path.join(scratch,'native-print-probe');await fs.mkdir(cwd,{recursive:true})
const delivery=JSON.parse(await fs.readFile(path.join(scratch,'run321-delivery-private.json'),'utf8'))
const source=path.join(cwd,'source.xlsx');const original=await fs.readFile(path.join(scratch,'protected-canonical-resources',delivery.source.url.split('/').at(-1)))
await fs.writeFile(source,original,{flag:'wx'})
const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath();const env=await prepareWorkArtifactRuntimeEnvironment(cwd)
const viewed=await Process.runHost([executable,'view',source,'html'],{cwd,env,owner:'spreadsheet-pdf-scale-investigation',inactivityTimeoutMs:60000,maxOutputBytes:8*1024*1024})
if(viewed.code!==0)throw Error('Native HTML extraction failed')
const html=viewed.stdout.toString();await fs.writeFile(path.join(scratch,'native-multi-sheet.html'),html,{flag:'wx'})
const variants=[
 {name:'baseline',css:''},
 {name:'block-body',css:'@media print { html, body { display:block !important; width:auto !important; max-width:none !important; } }'},
 {name:'contained-sheets',css:'@media print { html, body { display:block !important; } .sheet-content { contain:inline-size !important; } }'},
]
const results=[]
for(const variant of variants){
 const directory=path.join(cwd,variant.name);await fs.mkdir(directory,{recursive:true})
 const input=variant.css?html.replace('</head>','<style>'+variant.css+'</style></head>'):html
 const rendered=await renderOfficeHtml({html:input,directory,format:'xlsx',executionAuthority:{kind:'host',cwd:directory},abort:new AbortController().signal,timeoutMs:120000,maxBytes:80*1024*1024,maxUnits:8})
 results.push({name:variant.name,css:variant.css,sourceBytes:original.length,rendered});await fs.writeFile(path.join(scratch,'native-print-variants.json'),JSON.stringify(results,null,2)+'\n')
 console.log(JSON.stringify({name:variant.name,sourceBytes:original.length,rendered}))
}
if(!(await fs.readFile(source)).equals(original))throw Error('Source identity changed')

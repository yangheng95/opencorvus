import fs from 'node:fs/promises'
import path from 'node:path'
import { bootstrapIsolatedTestRuntime, applyIsolatedTestUserEnvironment } from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import { prepareTestProcessSupervisor } from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {renderOfficeHtml}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const scratch=import.meta.dir;const results=[]
for(const [name,inputName]of [['single','native-line-html.html'],['multiple','native-multi-sheet.html']]){
 const directory=path.join(scratch,'postfix-print',name!);await fs.mkdir(directory,{recursive:true})
 const rendered=await renderOfficeHtml({html:await fs.readFile(path.join(scratch,inputName!),'utf8'),directory,format:'xlsx',executionAuthority:{kind:'host',cwd:directory},abort:new AbortController().signal,timeoutMs:120000,maxBytes:80*1024*1024,maxUnits:8})
 results.push({name,rendered});await fs.writeFile(path.join(scratch,'postfix-print-render.json'),JSON.stringify(results,null,2)+'\n');console.log(JSON.stringify({name,rendered}))
}

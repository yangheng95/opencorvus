import fs from'node:fs/promises'
import path from'node:path'
import{bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import{prepareTestProcessSupervisor}from'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const{renderOfficeHtml}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/office-html-render.ts')
const directory=path.join(import.meta.dir,'native-list-review');await fs.mkdir(directory)
const html=await fs.readFile(path.join(import.meta.dir,'native-list-html.html'),'utf8')
const rendered=await renderOfficeHtml({html,directory,format:'docx',documentTables:[],executionAuthority:{kind:'host',cwd:directory},abort:new AbortController().signal,timeoutMs:120000,maxBytes:80*1024*1024,maxUnits:4})
await fs.writeFile(path.join(import.meta.dir,'native-list-render.json'),JSON.stringify(rendered,null,2)+'\n');console.log(JSON.stringify({status:'rendered_actual_source_html',documentTables:[],rendered}))

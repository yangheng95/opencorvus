import fs from 'node:fs/promises'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment} from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import {prepareTestProcessSupervisor} from 'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated);if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const {Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const {prepareWorkArtifactRuntimeEnvironment,defaultWorkArtifactPresentationDependencies}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const scratch=import.meta.dir;const cwd=scratch+'/native-inspection';await fs.mkdir(cwd,{recursive:true});const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath();const env=await prepareWorkArtifactRuntimeEnvironment(cwd);const source=scratch+'/run294-source.docx';const original=await fs.readFile(source);const receipts=[]
for(const [name,args]of [['native-table-help',['help','docx','table','--json']],['native-table-get',['get',source,'/body/tbl[1]','--depth','1','--json']],['native-section-get',['get',source,'/section[1]','--json']]]as const){
 const result=await Process.runHost([executable,...args],{cwd,env,owner:'handoff-office-readonly-inspection',inactivityTimeoutMs:60000,maxOutputBytes:1024*1024,nothrow:true});await fs.writeFile(scratch+'/'+name+'.json',result.stdout);await fs.writeFile(scratch+'/'+name+'.stderr.txt',result.stderr);receipts.push({name,exit:result.code,bytes:result.stdout.length});if(result.code!==0)throw Error(name+' failed '+result.code)
}
if(!(await fs.readFile(source)).equals(original))throw Error('Read-only source bytes changed')
await fs.writeFile(scratch+'/native-inspection-receipts.json',JSON.stringify({status:'passed',receipts,sourceBytes:original.length,sourceUnchanged:true},null,2)+'\n');process.stdout.write(JSON.stringify(receipts)+'\n')

import fs from'node:fs/promises'
import path from'node:path'
import{bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
import{prepareTestProcessSupervisor}from'D:/myhexin-local/opencorvus/packages/opencorvus/script/prepare-test-process-supervisor.ts'
const supervisor=prepareTestProcessSupervisor();const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
if(supervisor)process.env.OPENCORVUS_PROCESS_SUPERVISOR=supervisor
const{Process}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/util/process.ts')
const{prepareWorkArtifactRuntimeEnvironment,defaultWorkArtifactPresentationDependencies}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/work-artifact/presentation.ts')
const executable=await defaultWorkArtifactPresentationDependencies.officeCliPath();const facts=[]
for(const[name,file]of[['native-list','native-list-probe/native-list.docx'],['native-list-insert','native-list-insert/native-list-insert.docx']]){
 const source=path.join(import.meta.dir,file);const cwd=path.dirname(source);const env=await prepareWorkArtifactRuntimeEnvironment(cwd)
 for(const[part,args]of[['text',['view',source,'text','--json']],['body',['get',source,'/body','--depth','1','--json']]]as const){
  const result=await Process.runHost([executable,...args],{cwd,env,owner:'document-native-list-readback-investigation',inactivityTimeoutMs:60000,maxOutputBytes:4*1024*1024,nothrow:true});if(result.code!==0)throw Error(name+part+' exit '+result.code)
  await fs.writeFile(path.join(import.meta.dir,name+'-'+part+'.json'),result.stdout);facts.push({name,part,exit:result.code,stdoutBytes:result.stdout.byteLength})
 }
}
await fs.writeFile(path.join(import.meta.dir,'native-list-readback-receipts.json'),JSON.stringify(facts,null,2)+'\n');console.log(JSON.stringify(facts))

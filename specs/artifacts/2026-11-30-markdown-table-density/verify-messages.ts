import fs from 'node:fs/promises'
import {isDeepStrictEqual}from 'node:util'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
const scratch=import.meta.dir;const r=JSON.parse(await fs.readFile(scratch+'/run305-runtime.json','utf8'))
process.env.OPENCORVUS_HOME=r.root+'/runtime';process.env.OPENCORVUS_TEST_HOME=r.root+'/runtime';process.env.OPENCORVUS_TEST_PROCESS_ROOT=r.root
const {Database}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/storage/db.ts')
try{
 const {MessageStore}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/session/message-store.ts')
 const results=[]
 for(const name of ['previous-office-messages-private.json','previous-north-messages-private.json','previous-presentation-messages-private.json']){
  const old=JSON.parse(await fs.readFile(scratch+'/'+name,'utf8'));const actual=await MessageStore.byIDs({sessionID:old[0].info.sessionID,messageIDs:old.map((m:any)=>m.info.id)})
  if(!isDeepStrictEqual(actual,old))throw Error('Production MessageStore differs: '+name)
  results.push({file:name,messages:actual.length,identity:'exact complete production projection'})
 }
 await fs.writeFile(scratch+'/post-push-message-reader.json',JSON.stringify({status:'passed',reader:'MessageStore.byIDs',results},null,2)+'\n');console.log(JSON.stringify(results))
}finally{Database.close()}

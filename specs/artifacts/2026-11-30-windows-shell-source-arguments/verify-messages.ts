import fs from 'node:fs/promises'
import {isDeepStrictEqual}from 'node:util'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from 'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
const scratch='C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-code-review-workflow';const batch=import.meta.dir;const r=JSON.parse(await fs.readFile(scratch+'/run338-runtime.json','utf8'))
process.env.OPENCORVUS_HOME=r.root+'/runtime';process.env.OPENCORVUS_TEST_HOME=r.root+'/runtime';process.env.OPENCORVUS_TEST_PROCESS_ROOT=r.root
const {Database}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/storage/db.ts')
try{
 const {MessageStore}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/session/message-store.ts')
 const results=[]
 for(const name of ['previous-office-messages-private.json','previous-north-messages-private.json','previous-presentation-messages-private.json','run310-frozen-messages-private.json','run311-frozen-messages-private.json','run313-frozen-messages-private.json','run317-frozen-messages-private.json','original-south-conversation-private.json','run318-frozen-messages-private.json','run319-frozen-messages-private.json','run320-frozen-messages-private.json','run321-frozen-messages-private.json','run322-frozen-messages-private.json','run323-frozen-messages-private.json','run324-frozen-messages-private.json','run325-frozen-messages-private.json','run326-frozen-messages-private.json','run327-frozen-messages-private.json','run330-code-final-messages-private.json']){
  const old=JSON.parse(await fs.readFile(scratch+'/'+name,'utf8'));const actual=await MessageStore.byIDs({sessionID:old[0].info.sessionID,messageIDs:old.map((m:any)=>m.info.id)})
  if(!isDeepStrictEqual(actual,old))throw Error('Production MessageStore differs: '+name)
  results.push({file:name,messages:actual.length,identity:'exact complete production projection'})
 }
 for(const [base,name] of [['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-patch-move-safety','run332-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-patch-move-safety','run333-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-patch-source-revision','run334-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-partial-patch-review','run335-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-draft-conflict-copy','run336-read-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-draft-conflict-copy','run336-final-messages-private.json'],['C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-draft-conflict-copy','run337-final-messages-private.json'],[batch,'run338-shell-messages-private.json']]) { const old=JSON.parse(await fs.readFile(base+'/'+name,'utf8'));const actual=await MessageStore.byIDs({sessionID:old[0].info.sessionID,messageIDs:old.map((m:any)=>m.info.id)});if(!isDeepStrictEqual(actual,old))throw Error('New production MessageStore differs: '+name);results.push({file:name,messages:actual.length,identity:'exact complete production projection'}); }
 await fs.writeFile(batch+'/post-push-message-reader.json',JSON.stringify({status:'passed',reader:'MessageStore.byIDs',results},null,2)+'\n');console.log(JSON.stringify(results))
}finally{Database.close()}

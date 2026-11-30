import {afterAll,test,expect} from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import {ApplyPatchTool} from "D:/myhexin-local/opencorvus/packages/opencorvus/src/tool/apply_patch"
import {Tool} from "D:/myhexin-local/opencorvus/packages/opencorvus/src/tool/tool"
import {Instance} from "D:/myhexin-local/opencorvus/packages/opencorvus/src/project/instance"
import {Bus} from "D:/myhexin-local/opencorvus/packages/opencorvus/src/bus"
import {File} from "D:/myhexin-local/opencorvus/packages/opencorvus/src/file"
import {memoryProject,resetMemoryDatabase} from "D:/myhexin-local/opencorvus/packages/opencorvus/test/fixture/memory"
afterAll(resetMemoryDatabase)
test("record production patch source changes between validation and commit",async()=>{
 const facts=[]
 for(const mode of ["update","move","delete"]){
  await using p=await memoryProject();await fs.mkdir(path.join(p.path,".opencorvus"),{recursive:true});await fs.writeFile(path.join(p.path,".opencorvus/opencorvus.jsonc"),'{"formatter":false}')
  const source=path.join(p.path,"shared.txt"),trigger=path.join(p.path,"trigger.txt"),before="状态：待复核\n交接正文\n",external=before+"外部同事新补充：单据已收到\n"
  await fs.writeFile(source,before);await fs.writeFile(trigger,"开始\n")
  await Instance.provide({directory:p.path,fn:async()=>{
   const observations=[];const unsubscribe=Bus.subscribe(File.Event.Edited,async event=>{if(event.properties.file===trigger){await fs.writeFile(source,external);observations.push({event:"real file.edited observer",sourceBytes:await fs.readFile(source,"utf8")})}})
   try{
    const section=mode==="delete"?"*** Delete File: shared.txt":`*** Update File: shared.txt\n${mode==="move"?"*** Move to: moved.txt\n":""}@@\n-状态：待复核\n+状态：已复核`
    const outcome=await(await ApplyPatchTool.init()).execute({patchText:`*** Begin Patch\n*** Update File: trigger.txt\n@@\n-开始\n+完成\n${section}\n*** End Patch`},{sessionID:"ses_source_repro",messageID:"msg_source_repro",agent:"coding",abort:new AbortController().signal,messages:[],metadata(){},executionAuthority:{kind:"conversation",sessionID:"ses_source_repro",projectID:Instance.project.id,directory:p.path},executionSurface:Tool.executionSurface(["apply_patch"],[])}).then(result=>({status:"completed",files:result.metadata.files,output:result.output}),error=>({status:"error",name:error.name,message:error.message,data:error.data,code:error.code}))
    const current=Object.fromEntries(await Promise.all(["shared.txt","moved.txt","trigger.txt"].map(async name=>[name,await fs.readFile(path.join(p.path,name),"utf8").catch(error=>({error:error.code}))])))
    facts.push({mode,before,external,observations,outcome,current})
   }finally{unsubscribe()}
  }})
 }
 await fs.writeFile("C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-patch-source-revision/baseline-source-outcomes.json",JSON.stringify(facts,null,2)+"\n")
 console.log(JSON.stringify(facts.map(({mode,observations,outcome,current})=>({mode,observations,status:outcome.status,current}))))
 expect(facts.length).toBe(3)
})

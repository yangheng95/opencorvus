import { afterAll, test, expect } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ApplyPatchTool } from "D:/myhexin-local/opencorvus/packages/opencorvus/src/tool/apply_patch"
import { Tool } from "D:/myhexin-local/opencorvus/packages/opencorvus/src/tool/tool"
import { Instance } from "D:/myhexin-local/opencorvus/packages/opencorvus/src/project/instance"
import { memoryProject, resetMemoryDatabase } from "D:/myhexin-local/opencorvus/packages/opencorvus/test/fixture/memory"
afterAll(resetMemoryDatabase)
test("record actual patch move filesystem outcomes", async () => {
 const observations=[]
 for(const target of ["Readme.md","occupied.md","renamed.md"]) {
  await using project=await memoryProject()
  await fs.mkdir(path.join(project.path,".opencorvus"),{recursive:true})
  await fs.writeFile(path.join(project.path,".opencorvus/opencorvus.jsonc"),'{"formatter":false}')
  await fs.writeFile(path.join(project.path,"README.md"),"# 移动验收\n待校验\n原始正文\n")
  await fs.writeFile(path.join(project.path,"occupied.md"),"# 独立目标\n保留正文\n")
  await Instance.provide({directory:project.path,fn:async()=>{
   const tool=await ApplyPatchTool.init()
   const outcome=await tool.execute({patchText:`*** Begin Patch\n*** Update File: README.md\n*** Move to: ${target}\n@@\n-待校验\n+已校验\n*** End Patch`},{sessionID:"ses_move_repro",messageID:"msg_move_repro",agent:"coding",messages:[],abort:new AbortController().signal,metadata(){},executionAuthority:{kind:"conversation",sessionID:"ses_move_repro",projectID:Instance.project.id,directory:project.path},executionSurface:Tool.executionSurface(["apply_patch"],[])}).then(value=>({type:"success",files:value.metadata.files,output:value.output}),error=>({type:"error",message:error.message,code:error.code}))
   const entries=await fs.readdir(project.path)
   const contents=Object.fromEntries(await Promise.all(["README.md","Readme.md","occupied.md","renamed.md"].map(async name=>[name,await fs.readFile(path.join(project.path,name),"utf8").catch(error=>({error:error.code}))])))
   observations.push({target,outcome,entries,contents})
  }})
 }
 await fs.writeFile("C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-patch-move-safety/baseline-native-outcomes.json",JSON.stringify(observations,null,2)+"\n")
 console.log(JSON.stringify(observations))
 expect(observations.length).toBe(3)
})

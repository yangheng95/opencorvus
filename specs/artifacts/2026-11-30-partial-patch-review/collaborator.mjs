import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath}from 'node:url'
const scratch=path.dirname(fileURLToPath(import.meta.url))
const project=JSON.parse(await fs.readFile(path.join(scratch,'partial-project.json'),'utf8'))
const deadline=Date.now()+180000
while(!await fs.access(path.join(scratch,'stage-ready.json')).then(()=>true,()=>false)){
 if(Date.now()>deadline)throw Error('No actual formatter activity within 180 seconds')
 await new Promise(resolve=>setTimeout(resolve,50))
}
const stage=JSON.parse(await fs.readFile(path.join(scratch,'stage-ready.json'),'utf8'))
if(stage.content!==(await fs.readFile(path.join(scratch,'project-before/阶段.txt'),'utf8')).replace('阶段：准备','阶段：完成'))throw Error('The real first-section body differs from the agreed task')
const source=path.join(project.directory,'交接.txt')
const before=await fs.readFile(source)
const original=await fs.readFile(path.join(scratch,'project-before/交接.txt'))
if(!before.equals(original))throw Error('Collaborator source already changed before its owned edit')
await fs.appendFile(source,project.note,'utf8')
const after=await fs.readFile(source)
await fs.writeFile(path.join(scratch,'collaborator-source-before.txt'),before)
await fs.writeFile(path.join(scratch,'collaborator-source-after.txt'),after)
await fs.writeFile(path.join(scratch,'collaborator-done.json'),JSON.stringify({pid:process.pid,source,stage,beforeBytes:before.length,afterBytes:after.length,content:after.toString('utf8'),at:Date.now()},null,2)+'\n')
console.log(JSON.stringify({status:'committed',pid:process.pid,beforeBytes:before.length,afterBytes:after.length}))

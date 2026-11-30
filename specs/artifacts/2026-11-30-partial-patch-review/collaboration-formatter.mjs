import fs from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath}from 'node:url'
const scratch=path.dirname(fileURLToPath(import.meta.url))
const file=process.argv[2]
if(path.basename(file)!=='阶段.txt')process.exit(0)
if(await fs.access(path.join(scratch,'collaborator-done.json')).then(()=>true,()=>false))process.exit(0)
await fs.writeFile(path.join(scratch,'stage-ready.json'),JSON.stringify({file,content:await fs.readFile(file,'utf8'),formatterPID:process.pid,at:Date.now()},null,2)+'\n')
const deadline=Date.now()+12000
while(!await fs.access(path.join(scratch,'collaborator-done.json')).then(()=>true,()=>false)){
 if(Date.now()>deadline)throw Error('The independent collaborator did not acknowledge the real stage write')
 await new Promise(resolve=>setTimeout(resolve,25))
}

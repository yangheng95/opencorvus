import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {marked} from 'file:///D:/myhexin-local/opencorvus/packages/overlay/node_modules/marked/lib/marked.esm.js'
import {decodeHTMLStrict} from 'file:///D:/myhexin-local/opencorvus/packages/overlay/node_modules/entities/dist/esm/index.js'
const s=path.dirname(fileURLToPath(import.meta.url))
const label=process.argv[2]
const read=async n=>JSON.parse(await fs.readFile(path.join(s,n),'utf8'))
const runtime=await read(label+'-runtime.json'), task=await read('live-task.json')
const snapshot=await read('bundle-snapshot.json')
const response=await fetch(runtime.url+'export/session/'+task.sessionID+'?'+new URLSearchParams({directory:task.directory}))
assert.equal(response.status,200)
const canonical=await response.json()
assert.deepEqual(snapshot,canonical)
await fs.writeFile(s+'/canonical-export.json',JSON.stringify(canonical,null,2)+'\n')
const selected=[], expectedReferences=[]
const admit=url=>{if(/^\/attachment\/[^/?#\\]+\/[^/?#\\]+$/.test(url)){expectedReferences.push(url);if(!selected.includes(url))selected.push(url)}}
const walk=(text,receive)=>marked.walkTokens(marked.lexer(text),receive)
for(const message of snapshot.messages)for(const part of message.parts){
 if(part.type==='text')walk(part.text,t=>{if(t.type==='link'||t.type==='image')admit(decodeHTMLStrict(t.href))})
 if(part.type==='file')admit(part.url)
}
const markdown=await fs.readFile(s+'/bundle-conversation.md','utf8')
const links=[], records=[]
walk(markdown,t=>{
 if(t.type==='link'||t.type==='image')links.push({type:t.type,href:decodeHTMLStrict(t.href),label:t.text})
 if(t.type==='code'&&t.lang==='json')records.push(JSON.parse(t.text))
})
assert.deepEqual(records,[snapshot.session,...snapshot.messages])
assert.deepEqual(await read('conversation-actual.json'),canonical)
const ordinary=await fs.readFile(s+'/conversation-actual.md','utf8'), ordinaryLinks=[], ordinaryRecords=[]
walk(ordinary,t=>{
 if(t.type==='link'||t.type==='image')ordinaryLinks.push(decodeHTMLStrict(t.href))
 if(t.type==='code'&&t.lang==='json')ordinaryRecords.push(JSON.parse(t.text))
})
assert.deepEqual(ordinaryRecords,records)
assert.deepEqual(ordinaryLinks,expectedReferences.map(url=>new URL(url,runtime.url).href))
const deliver=snapshot.messages.flatMap(m=>m.parts).find(p=>p.type==='tool'&&p.tool==='work_artifact_deliver')
const delivery=JSON.parse(deliver.state.output)
const author=snapshot.messages.flatMap(m=>m.parts).find(p=>p.type==='tool'&&p.tool==='work_artifact_author')
const source=JSON.parse(author.state.output).source
const oldIds=new Set((await read('original-project-rows.json')).message.map(m=>m.id))
const continuation=snapshot.messages.filter(m=>!oldIds.has(m.info.id))
assert.equal(continuation[0].info.role,'user')
assert.equal(continuation.at(-1).info.finish,'stop')
const tools=continuation.flatMap(m=>m.parts).filter(p=>p.type==='tool')
assert.deepEqual(tools.map(p=>[p.tool,p.state.status]),[['read','completed'],['read','completed'],['work_artifact_inspect','completed'],['read','completed'],['read','completed']])
const inspection=JSON.parse(tools.find(p=>p.tool==='work_artifact_inspect').state.output)
assert.deepEqual(inspection.source,source)
const formulas=inspection.content.data.sheets[0].cells.filter(c=>c.formula)
assert.deepEqual(formulas.map(c=>[c.address,c.computedValue,c.type,c.evaluated]),[['E8','23.65'],['F8','3'],['E9','-6'],['F9','2'],['E10','0'],['F10','1'],['E11','0'],['F11','0'],['E12','17.65'],['F12','6']].map(row=>[...row,'Number',true]))
const final=snapshot.messages.at(-1).parts.filter(p=>p.type==='text').map(p=>p.text).join('\n')
const inlineText=tokens=>tokens.map(token=>token.tokens?inlineText(token.tokens):token.text??'').join('')
const tables=marked.lexer(final).filter(t=>t.type==='table').map(t=>t.rows.map(r=>r.map(c=>inlineText(c.tokens))))
const sourceRows=(await fs.readFile(path.join(task.directory,'settlement-review.csv'),'utf8')).trim().split(/\r?\n/).slice(1).map(line=>line.split(','))
assert.deepEqual(tables[0].map(row=>[row[0],row[1],Number(row[2])]),sourceRows.map(row=>[row[0],row[1],Number(row[2])]))
const toCents=text=>{const match=/^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);assert.ok(match);return (match[1]?-1:1)*(Number(match[2])*100+Number((match[3]??'').padEnd(2,'0')))}
const expected=['普通订单','退款','免费样品','未出现'].map(category=>{const rows=sourceRows.filter(row=>row[1]===category);return [category,rows.reduce((sum,r)=>sum+toCents(r[2]),0),rows.length]})
expected.push(['总计',sourceRows.reduce((sum,r)=>sum+toCents(r[2]),0),sourceRows.length])
assert.deepEqual(tables[1].map(row=>[row[0],toCents(row[1]),Number(row[2])]),expected)
const result={status:'passed',label,sessionID:task.sessionID,messages:snapshot.messages.length,canonicalHTTP:response.status,exactSnapshot:true,rawRecords:records.length,selected,expectedReferences,links,ordinaryMarkdownBytes:Buffer.byteLength(ordinary),ordinaryJSONBytes:(await fs.stat(s+'/conversation-actual.json')).size,ordinaryReferences:ordinaryLinks.length,source,finalPublishedPreview:delivery.preview,finalPublishedRenders:delivery.renders,continuationMessages:continuation.length,tools:tools.map(p=>({tool:p.tool,status:p.state.status})),nativeFormulaCells:formulas.length,detailRows:tables[0].length,summaryRows:tables[1].length,netCents:1765,finish:'stop'}
await fs.writeFile(s+'/bundle-graph.json',JSON.stringify(result,null,2)+'\n')
console.log(JSON.stringify({...result,links:result.links.length,selected:result.selected.length,source:undefined,finalPublishedPreview:undefined,finalPublishedRenders:undefined}))

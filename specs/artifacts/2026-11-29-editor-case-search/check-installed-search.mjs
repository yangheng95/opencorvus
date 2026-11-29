import fs from 'node:fs/promises'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL,fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const repo='D:/myhexin-local/opencorvus'
const scratch=path.dirname(fileURLToPath(import.meta.url))
const require=createRequire(repo+'/packages/overlay/package.json')
const cjsSearch=require('@codemirror/search'),cjsState=require('@codemirror/state')
const esmSearch=await import(pathToFileURL(require.resolve('@codemirror/search').replace(/index\.cjs$/,'index.js')))
const esmState=await import(pathToFileURL(require.resolve('@codemirror/state').replace(/index\.cjs$/,'index.js')))
const {unicodeSimpleCaseFold}=await import(pathToFileURL(repo+'/packages/util/dist/unicode-search.js'))
const lines=(await fs.readFile(repo+'/specs/artifacts/2026-11-29-archive-recovery/CaseFolding-17.0.0.txt','utf8')).split(/\r?\n/)
const results=[]
for(const [kind,{search,SearchQuery},{EditorState}] of [['ESM',esmSearch,esmState],['CJS',cjsSearch,cjsState]]){
 let pairs=0,queries=0
 for(const line of lines){
  const body=line.split('#')[0].trim();if(!body)continue
  const [code,status,target]=body.split(';').map(x=>x.trim());if(status!=='C'&&status!=='S')continue
  const left=String.fromCodePoint(parseInt(code,16)),right=String.fromCodePoint(parseInt(target,16))
  for(const [term,original] of [[left,right],[right,left]]){
   const state=EditorState.create({doc:`İ🙂|${original}|`,extensions:search({caseFold:unicodeSimpleCaseFold})})
   const matches=[...new SearchQuery({search:term}).getCursor(state,4,4+original.length)].map(({from,to,precise})=>({from,to,precise,text:state.sliceDoc(from,to)}))
   assert.deepEqual(matches,[{from:4,to:4+original.length,precise:true,text:original}]);queries++
  }
  pairs++
 }
 assert.equal(pairs,1512);results.push({kind,pairs,queries})
}
const packageInfo=JSON.parse(await fs.readFile(path.resolve(path.dirname(require.resolve('@codemirror/search')),'../package.json'),'utf8'))
const fact={status:'passed',node:process.version,packageVersion:packageInfo.version,source:'actual installed ESM/CJS public SearchQuery and EditorState; actual published shared util module',results}
await fs.writeFile(scratch+'/installed-node-facts.json',JSON.stringify(fact,null,2)+'\n')
console.log(JSON.stringify(fact))

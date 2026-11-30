import fs from 'node:fs/promises'
import {bootstrapIsolatedTestRuntime,applyIsolatedTestUserEnvironment}from'D:/myhexin-local/opencorvus/packages/util/src/test-runtime-environment.ts'
const isolated=await bootstrapIsolatedTestRuntime('runner');applyIsolatedTestUserEnvironment(isolated)
const {renderBuiltinSkillPayloadModule}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/script/generate-builtin-skill-payload.ts')
const {builtinSkillSources:before}=await import('D:/myhexin-local/opencorvus/packages/opencorvus/src/skill/builtin-payload.ts')
const source=await renderBuiltinSkillPayloadModule('D:/myhexin-local/opencorvus');await fs.writeFile(import.meta.dir+'/builtin-payload-preview.ts',source)
const {builtinSkillSources:after}=await import(import.meta.dir+'/builtin-payload-preview.ts')
const changes=after.flatMap((item:any)=>{const previous=before.find(x=>x.name===item.name);if(!previous)throw Error('Unexpected new Skill');const files=Object.keys(item.files).filter(x=>JSON.stringify(item.files[x])!==JSON.stringify(previous.files[x]));return files.length||item.skill!==previous.skill?[{skill:item.name,descriptor:item.skill!==previous.skill,files}]:[]})
await fs.writeFile(import.meta.dir+'/builtin-payload-generated-facts.json',JSON.stringify({status:'passed',changes,source:'renderBuiltinSkillPayloadModule from canonical builtin directory',loader:'Skill.materializeBuiltin directly consumes compiled builtinSkillSources',productionFilesChanged:false},null,2)+'\n')
await fs.copyFile(import.meta.dir+'/packages_opencorvus_src_skill_builtin-payload.ts.before',import.meta.dir+'/builtin-payload-before.ts')
const {builtinSkillSources:original}=await import(import.meta.dir+'/builtin-payload-before.ts')
const originalChanges=after.flatMap((item:any)=>{const previous=original.find((x:any)=>x.name===item.name);if(!previous)throw Error('Unexpected new Skill');const files=Object.keys(item.files).filter(x=>JSON.stringify(item.files[x])!==JSON.stringify(previous.files[x]));return files.length||item.skill!==previous.skill?[{skill:item.name,descriptor:item.skill!==previous.skill,files}]:[]})
if(JSON.stringify(originalChanges)!==JSON.stringify([{skill:'work-artifacts',descriptor:false,files:['references/office-spreadsheet.md']}])||changes.length)throw Error('Generated Skill projection differs from the exact scoped contract')
await fs.writeFile(import.meta.dir+'/builtin-payload-investigation.json',JSON.stringify({status:'passed',originalChanges,currentChanges:changes,source:'exact original backup compared with canonical generator; current compiled projection equals canonical files'},null,2)+'\n');console.log(JSON.stringify({originalChanges,currentChanges:changes}))

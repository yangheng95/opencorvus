from pathlib import Path
import json,sqlite3,subprocess
s=Path(__file__).parent;last=s.parent/'opencorvus-iteration-20261130-patch-source-revision';previous=s.parent/'opencorvus-iteration-20261130-patch-move-safety';o=s.parent/'opencorvus-iteration-20261130-code-review-workflow';r=Path('D:/myhexin-local/opencorvus')
def read(base,name):return json.loads((base/name).read_text(encoding='utf-8'))
runtime=read(o,'run335-runtime.json');c=sqlite3.connect((Path(runtime['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for base,name in [(o,'original-project-rows.json'),(o,'original-task-rows.json'),(o,'original-south-rows-private.json'),(o,'run327-current-memory-rows-private.json'),(o,'run330-code-memory-private.json'),(previous,'rename-memory-private.json'),(last,'source-memory-private.json')]:
 for table,rows in read(base,name).items():
  for row in rows:
   key='id'if'id'in row else'task_id';assert dict(c.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(row[key],)).fetchone())==row
assert c.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
memory={table:[]for table in ['memory_file','memory_chunk']}
for base,name in [(o,'run327-current-memory-rows-private.json'),(o,'run330-code-memory-private.json'),(previous,'rename-memory-private.json'),(last,'source-memory-private.json')]:
 for table,rows in read(base,name).items():memory[table]+=rows
for table,rows in memory.items():
 projects=sorted({row['project_id']for row in rows});actual=[dict(x)for x in c.execute('SELECT * FROM '+table+' WHERE project_id IN ('+','.join('?'for _ in projects)+')',projects)]
 assert sorted(actual,key=lambda x:x['id'])==sorted(rows,key=lambda x:x['id'])
primary=Path(runtime['project']);protected=read(o,'protected-project-files.json');names={x for x in subprocess.check_output(['git','ls-files','--cached','--others','--exclude-standard','-z'],cwd=primary).decode().split('\0')if x};assert names=={x['name']for x in protected}
for f in protected:assert (primary/f['name']).read_bytes()==(o/'original-project-files'/f['name']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=primary,text=True).strip()=='f7bf091156c9b137c4eb3d5b822721294e9a8f24'
code=read(o,'code-project.json')
for f in read(o,'run330-code-frozen-facts.json')['files']:assert (Path(code['directory'])/f['path']).read_bytes()==(o/'code-project-after'/f['path']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=code['directory'],text=True).strip()==code['baselineCommit']
new=read(previous,'rename-project.json')
for f in read(previous,'recorded-move-facts.json')['files']:assert (Path(new['directory'])/f['path']).read_bytes()==(previous/'run333-project-after'/f['path']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=new['directory'],text=True).strip()==new['baselineCommit']
source=read(last,'source-project.json')
for f in read(last,'source-task-facts.json')['files']:assert (Path(source['directory'])/f['path']).read_bytes()==(last/'source-project-after'/f['path']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=source['directory'],text=True).strip()==source['baselineCommit']
assert subprocess.check_output(['git','diff','--cached','--name-only'],cwd=source['directory'])==b''
outputs=read(o,'retained-output-files.json')
for f in outputs['files']:assert (Path(outputs['directory'])/f['path']).read_bytes()==(o/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in read(o,'accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(o/'protected-native-downloads'/f['filename']).read_bytes()
for f in read(o,'protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(o/'protected-reference-pdfs'/f['filename']).read_bytes()
owned=read(o,'reading-input.json');assert Path(owned['path']).stat().st_ino==owned['fileIdentity']
business={read(o,'business-'+side+'.json')['projectID']:Path(read(o,'business-'+side+'.json')['directory'])for side in ['north','south']}
for f in read(o,'accepted-canonical-resources.json'):
 ref=f['reference'];root=list((business[ref['url'].split('/')[2]]/'.opencorvus/.r/project/attachments').glob('*'));assert len(root)==1
 assert (root[0]/ref['url'].rsplit('/',1)[1]).read_bytes()==(o/'protected-canonical-resources'/f['saved']).read_bytes()
for side in ['north','south']:
 for f in (o/'business-inputs'/side).iterdir():assert (Path(read(o,'business-'+side+'.json')['directory'])/f.name).read_bytes()==f.read_bytes()
north=Path(read(o,'business-north.json')['directory'])
for f in (o/'preserved-code').iterdir():assert f.read_bytes()==(north/'reconciliation_tool'/f.name).read_bytes()
for name in ['package.json','bun.lock','packages/opencorvus/package.json','packages/overlay/package.json']:assert (r/name).read_bytes()==(o/(name.replace('/','_')+'.before')).read_bytes()

partial=read(s,'partial-project.json')
for f in read(s,'partial-task-facts.json')['files']:assert (Path(partial['directory'])/f['path']).read_bytes()==(s/'partial-project-after'/f['path']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=partial['directory'],text=True).strip()==partial['baselineCommit']
assert subprocess.check_output(['git','diff','--cached','--name-only'],cwd=partial['directory'])==b''
newmemory=read(s,'partial-memory-private.json')
for table,rows in newmemory.items():
 actual=[dict(x)for x in c.execute('SELECT * FROM '+table+' WHERE project_id=?',(read(s,'run335-page.json')['projectID'],))]
 assert sorted(actual,key=lambda x:x['id'])==sorted(rows,key=lambda x:x['id'])
facts={'status':'passed','primaryFiles':23,'protectedRows':7601,'oldMemoryRows':42,'newMemoryRows':2,'codeFiles':7,'renameFiles':5,'sourceFiles':6,'partialFiles':6,'canonicalResources':72,'nativeDownloads':46,'referencePDFs':3,'git':'original primary and all four task project commits preserved'}
(s/'protected-facts.json').write_text(json.dumps(facts,indent=2)+'\n',encoding='utf-8');print(json.dumps(facts))

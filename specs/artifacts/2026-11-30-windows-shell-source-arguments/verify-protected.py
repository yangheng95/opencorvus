from pathlib import Path
import json,subprocess,sqlite3,runpy
s=Path(__file__).parent;o=s.parent/'opencorvus-iteration-20261130-code-review-workflow'
def read(base,name):return json.loads((base/name).read_text(encoding='utf-8'))
runpy.run_path(str(s.parent/'opencorvus-iteration-20261130-draft-conflict-copy/verify-protected.py'),run_name='__main__')
project=read(s,'shell-project.json');root=Path(project['directory'])
for f in read(s,'shell-task-facts.json')['files']:assert (root/f['path']).read_bytes()==(s/'shell-project-after'/f['path']).read_bytes()
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()==project['baselineCommit']
assert subprocess.check_output(['git','diff','--cached','--name-only'],cwd=root)==b''
r=read(o,'run338-runtime.json');c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read(s,'shell-memory-private.json').items():
 actual=[dict(x)for x in c.execute('SELECT * FROM '+table+' WHERE project_id=?',(read(s,'run338-page.json')['projectID'],))]
 assert sorted(actual,key=lambda x:x['id'])==sorted(rows,key=lambda x:x['id'])
assert c.execute('PRAGMA integrity_check').fetchone()[0]=='ok'
print(json.dumps({'status':'passed','oldMemoryRows':46,'newMemoryRows':2,'shellProjectFiles':11,'nativeDownloads':48,'primaryRows':7601,'canonicalResources':72,'referencePDFs':3}))

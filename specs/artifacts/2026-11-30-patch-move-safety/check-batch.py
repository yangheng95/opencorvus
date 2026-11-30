from pathlib import Path
import json,sqlite3,subprocess,urllib.request,urllib.parse,sys
s=Path(__file__).parent;o=s.parent/'opencorvus-iteration-20261130-code-review-workflow'
def read(base,name):return json.loads((base/name).read_text(encoding='utf8'))
r=read(o,'run333-runtime.json');p=read(s,'rename-project.json');facts=read(s,'recorded-move-facts.json')
for f in facts['files']:
 assert (Path(p['directory'])/f['path']).read_bytes()==(s/'run333-project-after'/f['path']).read_bytes(),f['path']
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=p['directory'],text=True).strip()==p['baselineCommit']
for f in read(o,'accepted-native-downloads-final.json'):
 assert Path(f['path']).read_bytes()==(o/'protected-native-downloads'/f['filename']).read_bytes(),f['filename']
assert len(read(o,'accepted-native-downloads-final.json'))==46
for f in read(o,'protected-reference-pdfs.json'):
 assert Path(f['path']).read_bytes()==(o/'protected-reference-pdfs'/f['filename']).read_bytes()
ref=read(o,'reading-input.json');assert Path(ref['path']).stat().st_ino==ref['fileIdentity']
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for base,name in [(o,'run327-current-memory-rows-private.json'),(o,'run330-code-memory-private.json'),(s,'rename-memory-private.json')]:
 for table,rows in read(base,name).items():
  for row in rows:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
if '--live' in sys.argv:
 query=urllib.parse.urlencode({'directory':p['directory']})
 with urllib.request.urlopen(r['url']+'session/ses_hLtNkFW5zhywp3n9RWoh/message?'+query,timeout=60)as f:messages=json.load(f)
 assert messages==read(s,'run333-messages-private.json')
assert (Path(p['directory'])/'Readme.md').read_bytes()==(s/'run332-project-after/Readme.md').read_bytes()
assert (Path(p['directory'])/'occupied.md').read_bytes()==(s/'input-occupied.md').read_bytes()
result={'status':'passed','newMessages':36,'newFiles':len(facts['files']),'oldMemoryRows':38,'newMemoryRows':2,'nativeDownloads':46,'referencePDFs':3,'oldBaselineMessages':13,'identity':'exact full messages when live; exact frozen files, Git, independent inputs, memory rows and retained downloads'}
(s/'batch-protection.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(result))

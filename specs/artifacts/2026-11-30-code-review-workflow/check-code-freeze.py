from pathlib import Path
import json,sqlite3,subprocess,sys,urllib.request,urllib.parse
s=Path(__file__).parent
label=sys.argv[1]
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
r=read(label+'-runtime.json');project=read('code-project.json');frozen=read('run330-code-frozen-facts.json')
for item in frozen['files']:
    assert (Path(project['directory'])/item['path']).read_bytes()==(s/'code-project-after'/item['path']).read_bytes(),item['path']
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=project['directory'],text=True).strip()==project['baselineCommit']
url=r['url']+'session/'+project['sessionID']+'/message?'+urllib.parse.urlencode({'directory':project['directory']})
actual=json.load(urllib.request.urlopen(url,timeout=60));assert actual==read('run330-code-final-messages-private.json')
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for name in ['run327-current-memory-rows-private.json','run330-code-memory-private.json']:
    for table,rows in read(name).items():
        for row in rows:assert dict(c.execute('select * from '+table+' where id=?',(row['id'],)).fetchone())==row
assert (Path(project['directory'])/'data/南仓 接收明细.csv').read_bytes()==(s/'code-project-before/data/南仓 接收明细.csv').read_bytes()
facts={'status':'passed','label':label,'projectID':project['projectID'],'sessionID':project['sessionID'],'codeMessages':len(actual),'protectedCodeFiles':len(frozen['files']),'oldMemoryRows':36,'codeMemoryRows':frozen['memoryRows'],'sourceBytes':140,'resultCsvBytes':56,'git':project['baselineCommit'],'identity':'complete real messages, original/produced source bytes and exact old/new project memory rows'}
(s/(label+'-code-frozen-facts.json')).write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(facts,ensure_ascii=False))

from pathlib import Path
import json,sqlite3,urllib.request,urllib.parse,sys
s=Path(__file__).parent;label=sys.argv[1];r=json.loads((s/(label+'-runtime.json')).read_text());old=json.loads((s/'original-project-rows.json').read_text(encoding='utf8'))
def get(route,directory):
 with urllib.request.urlopen(r['url']+route.lstrip('/')+'?'+urllib.parse.urlencode({'directory':directory}),timeout=30) as response:return json.load(response)
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);sessions={row['id']:row['session_id'] for row in old['message']};artifacts=[]
for row in old['interactive_artifact']:
 session=sessions[row['message_id']];directory=c.execute('SELECT directory FROM session WHERE id=?',(session,)).fetchone()[0];art=get('session/'+session+'/interactive-artifact/'+row['id'],directory);assert art['payload']==json.loads(row['payload']);artifacts.append({'id':row['id'],'renderer':art['payload']['renderer'],'publicPayload':'exact original'})
inputs=[]
for side in ['north','south']:
 business=json.loads((s/('business-'+side+'.json')).read_text())
 for file in (s/'business-inputs'/side).iterdir():
  assert file.read_bytes()==(Path(business['directory'])/file.name).read_bytes();inputs.append({'side':side,'file':file.name,'bytes':file.stat().st_size})
business=json.loads((s/'business-north.json').read_text(encoding='utf8'));memory=get('experimental/project-memory',business['directory']);result={'status':'passed','label':label,'oldPublicArtifacts':len(artifacts),'oldSpreadsheets':sum(a['renderer']=='spreadsheet@1' for a in artifacts),'protectedOriginalInputs':inputs,'memory':{key:memory.get(key) for key in ['revision','status','pendingCount','droppedPendingCount']},'artifacts':artifacts}
(s/('public-facts-'+label+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['artifacts','protectedOriginalInputs']},ensure_ascii=False))

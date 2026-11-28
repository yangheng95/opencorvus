from pathlib import Path
from decimal import Decimal
import csv, hashlib, json, re, sqlite3, urllib.request, urllib.parse
s=Path(__file__).parent;p=s.parent/'opencorvus-iteration-20261129-multi-condition-settlement'
r=json.loads((s/'run204-runtime.json').read_text(encoding='utf8'));task=json.loads((s/'live-task.json').read_text(encoding='utf8'))
def get(route,directory=None):
 url=r['url'].rstrip('/')+route
 if directory:url+='?'+urllib.parse.urlencode({'directory':directory})
 with urllib.request.urlopen(url,timeout=30) as response:
  assert response.status==200
  return response.read()
m=json.loads(get('/session/'+task['sessionID']+'/message',task['directory']))
assert len(m)==6 and m[-1]['info']['finish']=='stop'
assert next(x['text'] for x in m[0]['parts'] if x['type']=='text')==task['prompt']
for message in m:
 if message['info']['role']=='assistant':
  assert message['info']['providerID']=='openai' and message['info']['modelID']=='gpt-6.1-sol'
  assert message['info']['path']['cwd']==task['directory']
parts=[x for message in m for x in message['parts'] if x['type']=='tool']
assert len(parts)==4 and {x['tool'] for x in parts}=={'memory'}
assert all(x['state']['status']=='completed' for x in parts)
states=[x['state'] for x in parts];assert [x['input']['action'] for x in states]==['search','search','get','write']
outputs=[json.loads(x['output']) for x in states]
original_id='mem_g0VcIibyx00Z7o5Tp1F4'
assert outputs[0]=={'results':[],'query':states[0]['input']['query']}
assert outputs[1]['results'][0]['fileId']==original_id and states[2]['input']['fileId']==original_id
prior=json.loads((p/'actual-candidate-messages.json').read_text(encoding='utf8'))
original_write=next(x['state'] for msg in prior for x in msg['parts'] if x.get('tool')=='memory')
assert outputs[2]['text']==original_write['input']['content'] and outputs[2]['title']==original_write['input']['title']
new_input=states[3]['input'];new_file=outputs[3]
assert new_input['title']==new_file['title']=='类型状态结算原件交接说明'
assert new_input['key']==new_file['key']=='settlement-status-original-handoff'
assert new_input['kind']==new_file['kind']=='episode'
rows=list(csv.DictReader((s/'business-inputs/north/settlement-status.csv').read_text(encoding='utf8').splitlines()))
values=[Decimal(x['金额']) for x in rows if x['金额']]
assert len(rows)==8 and len(values)==7 and sum(values)==Decimal('17.65')
for row in rows:
 line='|'+ '|'.join([row['记录编号'],row['类型'],row['状态'],row['金额'] or '空白'])+'|'
 assert line in new_input['content'],row['记录编号']
delivery=json.loads((p/'actual-delivery-output.json').read_text(encoding='utf8'))
answer='\n'.join(x.get('text','') for x in m[-1]['parts'] if x['type']=='text')
resources=[]
for ref,filename in [(delivery['source'],'北仓类型状态结算.xlsx'),(delivery['preview'],'final-preview.pdf')]:
 assert ref['url'] in outputs[2]['text'] and ref['url'] in new_input['content'] and ref['url'] in answer
 raw=get(ref['url']);assert len(raw)==ref['size'] and hashlib.sha256(raw).hexdigest()==ref['sha']
 assert raw==(p/'business-review'/filename).read_bytes()
 canonical=json.loads(get(ref['url']+'/reference'));assert canonical=={key:ref[key] for key in ['sha','url','mime','size','filename']}
 suffix='.xlsx' if ref is delivery['source'] else '.pdf'
 matches=[f for f in Path('C:/Users/hengu/Downloads').glob('北仓类型状态结算*'+suffix) if f.stat().st_mtime*1000>=r['startedAt'] and f.read_bytes()==raw]
 assert matches,filename
 resources.append({'url':ref['url'],'bytes':len(raw),'httpStatus':200,'identity':'exact original published bytes','desktopDownload':str(max(matches,key=lambda f:f.stat().st_mtime))})
db=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
saved=dict(db.execute('SELECT * FROM memory_file WHERE id=?',(new_file['fileId'],)).fetchone())
assert saved['title']==new_input['title'] and saved['key']==new_input['key'] and saved['project_id']=='prj_hZ6Mj0J1wZUIfIIkFSeE'
saved_public=json.loads(get('/panel/knowledge/memory/'+new_file['fileId'],task['directory']))
assert saved_public['file']['id']==new_file['fileId'] and saved_public['content']==new_input['content']
(s/'handoff-saved-input.json').write_text(json.dumps(new_input,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
(s/'handoff-original-memory.json').write_text(json.dumps(outputs[2],ensure_ascii=False,indent=2)+'\n',encoding='utf8')
result={'status':'passed','sessionID':task['sessionID'],'messages':len(m),'completedTools':len(parts),'actions':[x['input']['action'] for x in states],'finish':'stop','originalMemory':original_id,'savedMemory':new_file,'sourceRows':len(rows),'numericAmounts':len(values),'netAmount':str(sum(values)),'resources':resources,'savedContent':'exact original tool input persisted in project memory','limits':'historical evidence and Microsoft Excel client boundary manually reviewed; first broad search returned zero, narrower real query found original'}
(s/'handoff-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(result,ensure_ascii=False))

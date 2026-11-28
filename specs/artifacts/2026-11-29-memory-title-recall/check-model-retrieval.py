from pathlib import Path
from decimal import Decimal
import csv,hashlib,json,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent;p=s.parent/'opencorvus-iteration-20261129-multi-condition-settlement'
r=json.loads((s/'run209-runtime.json').read_text(encoding='utf8'));task=json.loads((s/'live-task.json').read_text(encoding='utf8'))
def get(route,directory=None):
 url=r['url'].rstrip('/')+route
 if directory:url+='?'+urllib.parse.urlencode({'directory':directory})
 with urllib.request.urlopen(url,timeout=30) as response:assert response.status==200;return response.read()
m=json.loads(get('/session/'+task['sessionID']+'/message',task['directory']))
assert len(m)==5 and m[-1]['info']['finish']=='stop'
assert next(x['text'] for x in m[0]['parts'] if x['type']=='text')==task['prompt']
for msg in m:
 if msg['info']['role']=='assistant':assert msg['info']['providerID']=='openai' and msg['info']['modelID']=='gpt-6.1-sol' and msg['info']['path']['cwd']==task['directory']
parts=[part for msg in m for part in msg['parts'] if part['type']=='tool']
assert len(parts)==3 and all(x['tool']=='memory' and x['state']['status']=='completed' for x in parts)
states=[x['state'] for x in parts];assert [x['input']['action'] for x in states]==['search','get','get']
assert states[0]['input']['query']=='类型状态结算工作簿已核验交付'
out=[json.loads(x['output']) for x in states]
original_id='mem_g0VcIibyx00Z7o5Tp1F4';handoff_id='mem_g0VcIpKOx00WSw7ffvj9'
assert {x['fileId'] for x in out[0]['results']}=={original_id,handoff_id}
assert states[1]['input']['fileId']==out[1]['fileId']==original_id and out[1]['key']=='settlement-status-workbook-delivered'
assert states[2]['input']['fileId']==out[2]['fileId']==handoff_id and out[2]['key']=='settlement-status-original-handoff'
original=next(row['content'] for row in json.loads((s/'original-memory-rows.json').read_text(encoding='utf8'))['memory_chunk'] if row['file_id']==original_id)
assert out[1]['text']==original
prior=s.parent/'opencorvus-iteration-20261129-memory-tool-localization'
assert out[2]['text']==json.loads((prior/'handoff-saved-input.json').read_text(encoding='utf8'))['content']
answer='\n'.join(part['text'] for part in m[-1]['parts'] if part['type']=='text')
rows=list(csv.DictReader((s/'business-inputs/north/settlement-status.csv').read_text(encoding='utf8').splitlines()));values=[Decimal(x['金额']) for x in rows if x['金额']]
assert len(rows)==8 and len(values)==7 and sum(values)==Decimal('17.65')
for row in rows:
 assert row['记录编号'] in answer and row['类型'] in answer and row['状态'] in answer
 assert (row['金额'] or '空白') in answer
assert '17.65' in answer and original_id in answer and handoff_id in answer
delivery=json.loads((p/'actual-delivery-output.json').read_text(encoding='utf8'));resources=[]
for ref,filename in [(delivery['source'],'北仓类型状态结算.xlsx'),(delivery['preview'],'final-preview.pdf')]:
 assert ref['url'] in answer and ref['url'] in out[1]['text']
 raw=get(ref['url']);assert len(raw)==ref['size'] and hashlib.sha256(raw).hexdigest()==ref['sha'] and raw==(p/'business-review'/filename).read_bytes()
 resources.append({'url':ref['url'],'bytes':len(raw),'httpStatus':200,'identity':'exact unchanged published original'})
db=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
old=json.loads((s/'original-memory-rows.json').read_text(encoding='utf8'));files={row['id']:row for row in old['memory_file']};semantic={identity for identity,row in files.items() if row['kind'] in ['profile','lesson','fact','note','episode']};counts={}
for table in ['memory_file','memory_chunk']:
 protected=[row for row in old[table] if (row['id'] if table=='memory_file' else row['file_id']) in semantic]
 for row in protected:assert dict(db.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
 counts[table]=len(protected)
assert {row[0] for row in db.execute("SELECT id FROM memory_file WHERE kind IN ('profile','lesson','fact','note','episode')")}==semantic
result={'status':'passed','sessionID':task['sessionID'],'messages':5,'completedTools':3,'actions':['search','get','get'],'finish':'stop','firstExactQuery':states[0]['input']['query'],'originalMemory':original_id,'handoffMemory':handoff_id,'sourceRows':8,'numericAmounts':7,'netAmount':'17.65','resources':resources,'semanticMemoryRowsPreserved':counts,'originalFullText':'both full reads exact original data','boundary':'historical native/preview checks separated from Microsoft Excel client unverified;manually reviewed actual answer','hostContext':'normal user-input capture and automatic Project MEMORY.MD organization are distinct from this agents read-only semantic-memory tools'}
(s/'model-retrieval-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(result,ensure_ascii=False))

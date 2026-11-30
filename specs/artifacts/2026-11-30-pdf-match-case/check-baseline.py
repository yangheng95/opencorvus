from pathlib import Path
import json,urllib.request,urllib.parse,sqlite3
s=Path(__file__).parent
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run311-runtime.json');n=read('business-north.json');q=urllib.parse.urlencode({'directory':n['directory']});sid=urllib.parse.parse_qs(urllib.parse.urlparse(read('run311-tab.json')['url']).query)['sessionID'][0]
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as f:return f.read()
m=json.loads(get('session/'+sid+'/message?'+q));assert len(m)==4 and m[-1]['info']['time']['completed'];tools=[p for x in m for p in x['parts'] if p['type']=='tool'];assert [p['tool']for p in tools]==['glob','read'] and all(p['state']['status']=='completed'for p in tools)
assert next(p['text']for p in m[0]['parts']if p['type']=='text')==(s/'request-baseline.txt').read_text(encoding='utf8').rstrip('\n')
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text')
for text in ['INPUT_ERROR','input_error','Input_Error','Error code','Log field','Draft label','CLI output','JSON property','Review label']:assert text in answer
save('run311-messages-private.json',m);save('run311-frozen-messages-private.json',m)
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json')]:assert json.loads(get('session/'+oldsid+'/message?'+q))==read(name)
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json')]:
 old=read(name);actual=json.loads(get('session/'+oldsid+'/interactive-artifact/'+aid+'?'+q));assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
d=read('run310-delivery.json');art=json.loads(get('session/ses_hoVZrcZIjU9iyNiCmqRn/interactive-artifact/'+d['artifactID']+'?'+q));assert art['payload']['source']['url']==d['preview']['url'];save('run310-artifact-private.json',art)
for f in read('accepted-canonical-resources.json'):assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
input=read('reading-input.json');assert Path(input['path']).read_bytes()==(s/input['filename']).read_bytes() and Path(input['path']).stat().st_ino==input['fileIdentity']
mem=json.loads(get('experimental/project-memory?'+q));save('run311-memory-private.json',mem)
audit=json.loads(Path(r['auditPath']).read_text())
for x in audit:assert x['model']=='gpt-6.1-sol' and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled' and x['response_reader']['terminal']['kind']=='eof'
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;b=read('run310-current-memory-rows-private.json');a={table:[dict(x)for x in c.execute('SELECT * FROM '+table+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))]for table in b}
save('run311-current-memory-rows-private.json',a);same=0
for table,rows in b.items():
 for row in rows:
  actual=next(x for x in a[table]if x['id']==row['id'])
  if row['id']not in ['mem_hZHzrD4GgaH44pwbhxK8','mck_hcb3PJs66SrLyAgzCiwS']:assert actual==row;same+=1
assert same==28
before=json.loads(next(x for x in b['memory_chunk']if x['id']=='mck_hcb3PJs66SrLyAgzCiwS')['content']);after=json.loads(next(x for x in a['memory_chunk']if x['id']=='mck_hcb3PJs66SrLyAgzCiwS')['content'])
assert mem['droppedPendingCount']==0 and after.get('organizerLease')is None
if mem['status']=='idle':
 assert mem['revision']==124 and mem['pendingCount']==0 and sum(map(len,a.values()))==30 and after['recentCoveredOccurrenceIDs']==before['recentCoveredOccurrenceIDs']+[m[0]['info']['id']]
else:raise AssertionError('Inspect actual terminal memory contract before retiring baseline')
facts={'status':'passed','sessionID':sid,'messages':4,'completedTools':2,'oldFullMessages':[53,113,46,34],'oldArtifacts':4,'oldCanonicalResources':25,'oldNativeDownloads':22,'inputBytes':input['bytes'],'inputIdentity':'exact owned file ID and original bytes','memoryRows':sum(map(len,a.values())),'unchangedOtherMemoryRows':same,'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':'original128 plus this natural input, now129','streams':len(audit),'visual':'Native sidebar INPUT_ERROR query shows six results and all three original case variants highlighted; no case selection'};save('run311-baseline-facts.json',facts);print(json.dumps(facts,ensure_ascii=False))

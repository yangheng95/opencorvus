from pathlib import Path
import json,sqlite3,subprocess,urllib.request,urllib.parse,hashlib
s=Path(__file__).parent;o=s.parent/'opencorvus-iteration-20261130-code-review-workflow'
def read(base,name):return json.loads((base/name).read_text(encoding='utf-8'))
r=read(o,'run335-runtime.json');p=read(s,'partial-project.json');page=read(s,'run335-page.json');root=Path(p['directory']);query=urllib.parse.urlencode({'directory':str(root)})
def get(route):
 with urllib.request.urlopen(r['url']+route+('?' if '?' not in route else '&')+query,timeout=60) as response:return json.load(response)
m=get('session/'+page['sessionID']+'/message');assert m==read(s,'run335-messages-private.json') and 'completed'in m[-1]['info']['time']
tools=[x for msg in m for x in msg['parts']if x['type']=='tool'];patches=[x for x in tools if x['tool']=='apply_patch'];assert [x['state']['status']for x in patches]==['error','completed']
failed,completed=patches;assert failed['state']['failure']['name']=='FileWriteConflictError'
assert failed['state']['failure']['data']['canonical_error_metadata']['path']==str(root/'交接.txt')
assert len(failed['state']['metadata']['files'])==len(completed['state']['metadata']['files'])==1
stage=failed['state']['metadata']['files'][0];handoff=completed['state']['metadata']['files'][0]
original=(s/'project-before/阶段.txt').read_bytes();final=original.replace('阶段：准备'.encode(),'阶段：完成'.encode(),1)
assert stage['filePath']==str(root/'阶段.txt') and stage['before'].encode()==original and stage['after'].encode()==final
assert (root/'阶段.txt').read_bytes()==final and stage['additions']==stage['deletions']==1
actor=read(s,'collaborator-done.json');assert actor['stage']['content'].encode()==final
source_before=(s/'project-before/交接.txt').read_bytes();collaborated=source_before+p['note'].encode();actual=(root/'交接.txt').read_bytes()
assert (s/'collaborator-source-before.txt').read_bytes()==source_before and (s/'collaborator-source-after.txt').read_bytes()==collaborated
assert actual==collaborated.replace('待复核'.encode(),'已复核'.encode(),1)
assert handoff['filePath']==str(root/'交接.txt') and handoff['before'].encode()==collaborated and handoff['after'].encode()==actual and handoff['additions']==handoff['deletions']==1
assert subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip()==p['baselineCommit']
assert subprocess.check_output(['git','diff','--cached','--name-only'],cwd=root)==b''
files=[]
for name in p['inputFiles']:
 data=(root/name).read_bytes()
 if name not in ['阶段.txt','交接.txt']:assert data==(s/'project-before'/name).read_bytes(),name
 dest=s/'partial-project-after'/name;dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data);files.append({'path':name,'bytes':len(data)})
hydrated=get('session/'+page['sessionID']+'/conversation');(s/'run335-hydration-private.json').write_text(json.dumps(hydrated,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
assert hydrated['board']['status']=='idle'
bounded=next(x for msg in hydrated['transcript'] for x in msg['parts']if x['id']==failed['id'])
assert bounded['state']['status']=='error';encoded=json.dumps(bounded['state'],ensure_ascii=False,separators=(',',':')).encode();assert len(encoded)<=4096
marker=bounded['state']['metadata']['opencorvus_conversation_tool_state'];assert marker['kind']=='deferred' and marker['outputBytes']==0
canonical=get('session/'+page['sessionID']+'/message/'+failed['messageID']+'/part/'+failed['id']);assert canonical['state']==failed['state']
state=json.dumps(canonical['state'],ensure_ascii=False,separators=(',',':')).encode();assert len(state)==marker['stateBytes'] and hashlib.sha256(state).hexdigest()==marker['stateSha256']
assert bounded['state']['metadata']['opencorvus_tool_file_changes']==[{'fileIndex':0,'filePath':stage['filePath'],'status':'modified','additions':1,'deletions':1}]
(s/'run335-error-part.json').write_text(json.dumps(canonical,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');(s/'run335-bounded-error-part.json').write_text(json.dumps(bounded,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
progress=[dict(x)for x in c.execute('SELECT * FROM tool_part_progress WHERE request_part_id=? ORDER BY time_created,id',(failed['id'],))]
latest=json.loads(progress[-1]['metadata']);assert latest['files']==failed['state']['metadata']['files']
outcomes=[dict(x)for x in c.execute('SELECT * FROM tool_part_outcome WHERE request_part_id=?',(failed['id'],))];assert len(outcomes)==1 and json.loads(outcomes[0]['data'])['outcome']=='failed'
(s/'run335-error-progress-facts.json').write_text(json.dumps({'progress':progress,'outcomes':outcomes},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
memory={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id=?',(page['projectID'],))]for t in ['memory_file','memory_chunk']};assert {k:len(v)for k,v in memory.items()}=={'memory_file':1,'memory_chunk':1}
(s/'partial-memory-private.json').write_text(json.dumps(memory,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
facts={'status':'passed','sessionID':page['sessionID'],'projectID':page['projectID'],'messages':len(m),'completedTools':sum(x['state']['status']=='completed'for x in tools),'failedTools':sum(x['state']['status']=='error'for x in tools),'patches':[{'id':x['id'],'status':x['state']['status'],'files':len(x['state']['metadata']['files'])}for x in patches],'stageComparison':{'beforeBytes':len(original),'afterBytes':len(final),'additions':1,'deletions':1,'canonicalStateBytes':len(state),'boundedStateBytes':len(encoded),'fileIndex':0},'handoffComparison':{'beforeBytes':len(collaborated),'afterBytes':len(actual),'additions':1,'deletions':1},'files':files,'configuration':'all original raw bytes exact; initialized terminal profiles committed before enrollment','collaborator':{'pid':actor['pid'],'formatterPID':actor['stage']['formatterPID'],'beforeBytes':actor['beforeBytes'],'afterBytes':actor['afterBytes']},'progressFacts':len(progress),'failedOutcomes':1,'git':p['baselineCommit'],'memoryRows':{k:len(v)for k,v in memory.items()}}
(s/'partial-task-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps({k:v for k,v in facts.items()if k!='files'},ensure_ascii=False))

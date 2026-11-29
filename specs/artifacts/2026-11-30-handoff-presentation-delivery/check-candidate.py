from pathlib import Path
import json,urllib.request,urllib.parse,sqlite3
s=Path(__file__).parent;r=json.loads((s/'run302-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());sid='ses_hfVjKsYYPzBiP1RBfqf8';q=urllib.parse.urlencode({'directory':n['directory']})
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as response:return response.read()
m=json.loads(get('session/'+sid+'/message?'+q));before=json.loads((s/'run301-baseline-messages-private.json').read_text());assert m[:19]==before and len(m)==23 and m[-1]['info']['time']['completed'];new=m[19:];tools=[p for row in new for p in row['parts']if p['type']=='tool'];assert [(p['tool'],p['state']['status'])for p in tools]==[('work_artifact_inspect','completed'),('read','completed')]
state=tools[0]['state'];outputPath=Path(state['metadata']['outputPath']);assert state['metadata']['truncated']is True;raw=outputPath.read_bytes();(s/'run302-complete-native-inspection.json').write_bytes(raw);inspection=json.loads(raw);independent=json.loads((s/'native-final-pptx-tree.json').read_text());assert inspection['content']==independent
source=json.loads((s/'run301-final-delivery-private.json').read_text())['source'];assert inspection['source']==source
expected=json.loads((s/'expected-third-slide-frames.json').read_text());elements=inspection['content']['data']['results'][0]['children'][2]['children'];actual=[]
for frame in expected:
 e=next(e for e in elements if e['path']==frame['path']);actual.append({'path':e['path'],'text':e['text'],'format':{k:e['format'][k]for k in frame['format']}})
assert actual==expected
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');rows=[line for line in answer.splitlines()if line.startswith('|')and '/slide[3]/shape' in line];assert len(rows)==4
for line,frame in zip(rows,expected):
 fields=[x.strip().strip('`')for x in line.strip('|').split('|')];fmt=frame['format'];assert fields[1]==frame['path'];assert fields[2]==fmt['size'].replace('pt',' pt');assert fields[3:7]==[fmt[k].removesuffix('cm')for k in ['x','y','width','height']];assert fields[7]==frame['text'].split('。')[0]+'。'
(s/'run302-final-answer.md').write_text(answer+'\n',encoding='utf8');(s/'run302-final-messages-private.json').write_text(json.dumps(m,ensure_ascii=False)+'\n')
a=json.loads(Path(r['auditPath']).read_text());evidence=[]
for i,request in enumerate(a):
 for probe in request.get('input_evidence',{}).get('probes',[]):
  if probe['id'].startswith('native-pptx-')and probe['matches']:evidence.append({'requestIndex':i,'id':probe['id'],'model':request['model'],'streaming':request['streaming'],'matches':[{'pointer':match['json_pointer'],'role':match.get('message_role')}for match in probe['matches']]})
for key in ['native-pptx-inspect-description',*[f'native-pptx-third-frame-{i}'for i in range(1,5)]]:assert any(x['id']==key for x in evidence),key
(s/'run302-actual-provider-evidence.json').write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+'\n')
resources=json.loads((s/'accepted-canonical-resources.json').read_text())
for entry in resources:assert get(entry['reference']['url'])==(s/'protected-canonical-resources'/entry['saved']).read_bytes()
for f in json.loads((s/'accepted-native-downloads.json').read_text()):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
art0=json.loads((s/'run301-artifact-private.json').read_text());art=json.loads(get('session/'+sid+'/interactive-artifact/'+art0['id']+'?'+q));assert art['payload']==art0['payload']and art['downloads']==art0['downloads']
for oldsid,filename in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json')]:assert json.loads(get('session/'+oldsid+'/message?'+q))==json.loads((s/filename).read_text())
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;oldMemory=json.loads((s/'run301-current-memory-rows-private.json').read_text());docID='mck_hcb3PJs66SrLyAgzCiwS';oldDoc=json.loads(next(x for x in oldMemory['memory_chunk']if x['id']==docID)['content']);doc=json.loads(c.execute('SELECT content FROM memory_chunk WHERE id=?',(docID,)).fetchone()[0]);assert doc['revision']==120 and doc['status']=='idle'and doc['recentCoveredOccurrenceIDs']==oldDoc['recentCoveredOccurrenceIDs']+[new[0]['info']['id']];assert doc.get('organizerLease')is None
unchanged=0;changed=[]
for table,entries in oldMemory.items():
 for old in entries:
  row=dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(old['id'],)).fetchone())
  if row==old:unchanged+=1
  else:assert row['project_id']==n['projectID'];changed.append({'table':table,'id':old['id'],'fields':[k for k in old if row[k]!=old[k]]})
assert unchanged==28 and len(changed)==2
currentMemory={table:[dict(x)for x in c.execute('SELECT * FROM '+table+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))]for table in oldMemory};assert sum(map(len,currentMemory.values()))==30;(s/'final-memory-rows-private.json').write_text(json.dumps(currentMemory,ensure_ascii=False)+'\n')
mem=json.loads(get('experimental/project-memory?'+q));assert mem['revision']==120 and mem['status']=='idle'and mem['pendingCount']==0 and mem['droppedPendingCount']==0
f={'status':'passed','sessionID':sid,'baselineMessages':19,'finalMessages':23,'oldBaselineIdentity':'all19 raw objects exact','newTools':[p['tool']for p in tools],'completeInspectionBytes':len(raw),'completeInspectionLines':len(raw.splitlines()),'fullNativeContent':'exact independent native getter object','actualFrames':actual,'source':source,'modelAnswer':'all four paths, font sizes, x/y/width/height and first sentences exactly match native source','sourcePageSize':independent['data']['results'][0]['format']['slideWidth']+' x '+independent['data']['results'][0]['format']['slideHeight'],'providerEvidenceMatches':len(evidence),'canonicalResources':13,'nativeDownloads':18,'oldOfficeMessages':53,'oldNorthMessages':113,'artifactPayload':'exact baseline payload and downloads','memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'memoryTransition':{'coveredNaturalUserInput':new[0]['info']['id'],'oldRowsExact':28,'expectedNorthDocumentChanges':changed,'finalRows':30},'screenshots':['run302-native-inspection-answer.jpg','run302-native-inspection-answer-right.jpg','run302-slide3-preserved-expanded.jpg'],'visualLimit':'wide model response table requires horizontal scrolling; all columns reached by actual native gesture; density noted for next batch'};(s/'candidate-acceptance.json').write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n');print(json.dumps({k:v for k,v in f.items()if k not in ['actualFrames','screenshots','memoryTransition']},ensure_ascii=False))

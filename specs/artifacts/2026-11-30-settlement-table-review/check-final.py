from pathlib import Path
import json,csv,io,decimal,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run317-runtime.json');n=read('business-north.json');q=urllib.parse.urlencode({'directory':n['directory']});sid='ses_hn4KweBTVwqDIHFwXiwO'
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as f:return f.read()
m=json.loads(get('session/'+sid+'/message?'+q));b=read('run315-frozen-messages-private.json');assert len(m)==10 and m[:6]==b and m[:8]==read('run316-messages-private.json') and m[-1]['info']['time']['completed'];assert next(p['text']for p in m[8]['parts']if p['type']=='text')==(s/'request-escaping.txt').read_text(encoding='utf8').rstrip('\n');save('run317-frozen-messages-private.json',m)
for row in m:
 if row['info']['role']=='assistant':assert (row['info']['providerID'],row['info']['modelID'])==('openai','gpt-6.1-sol')
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');(s/'candidate-visible-answer.txt').write_text(answer+'\n',encoding='utf8')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json'),('ses_hAdmxzt6NmsH3P88uCE2','run313-frozen-messages-private.json')]:assert json.loads(get('session/'+oldsid+'/message?'+q))==read(name)
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 old=read(name);actual=json.loads(get('session/'+oldsid+'/interactive-artifact/'+aid+'?'+q));assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
for aid in ['art_g0VcPj5ID0073qrOF1Df','art_g0VcPj7QF00jezDsWudR']:assert json.loads(get('session/ses_hAdmxzt6NmsH3P88uCE2/interactive-artifact/'+aid+'?'+q))==read(aid+'-private.json')
art=json.loads(get('session/'+sid+'/interactive-artifact/art_g0VcPqnrS00OQoUaasE0?'+q));assert art==read('run315-artifact-private.json');payload=art['payload'];source=list(csv.DictReader((Path(n['directory'])/'settlement-review.csv').open(encoding='utf-8-sig',newline='')));assert len(source)==len(payload['rows'])==6
for index,(row,original)in enumerate(zip(payload['rows'],source),1):assert row=={'source_order':index,'id':original['记录编号'],'type':original['类型'],'amount_text':original['金额'],'amount_sort':float(original['金额'])}
assert [x['记录编号']for x in sorted(source,key=lambda x:decimal.Decimal(x['金额']))]==['N02','N05','N03','N06','N04','N01']
download=read('run315-download-facts.json');old=read('accepted-native-downloads.json');assert len(old)==24
for f in old+download['files']:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
export=next(f for f in download['files']if not f['filename'].startswith('settlement-review'));actual=list(csv.reader(io.StringIO(Path(export['path']).read_text(encoding='utf8'))));assert actual[0]==[x['label']for x in payload['columns']]
expected=[[str(row[column['id']])for column in payload['columns']]for row in payload['rows']];expected[1][3]="'-4.85";expected[4][3]="'-1.15";assert actual[1:]==expected;save('accepted-native-downloads-final.json',old+download['files'])
resources=read('accepted-canonical-resources.json')
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
tool=next(p['state']for row in b for p in row['parts']if p['type']=='tool'and p['tool']=='read'and p['state']['input'].get('asAttachment'));ref=tool['metadata']['source'];raw=get(ref['url']);assert raw==(Path(n['directory'])/'settlement-review.csv').read_bytes();saved=Path(urllib.parse.urlparse(ref['url']).path).name;(s/'protected-canonical-resources'/saved).write_bytes(raw)
if not any(f['reference']['url']==ref['url']for f in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json',resources)
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert (Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in (s/'preserved-code').iterdir():assert p.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/p.name).read_bytes()
mem=json.loads(get('experimental/project-memory?'+q));save('run317-memory-private.json',mem);assert mem['status']in ['idle','capacity_reached'] and mem['droppedPendingCount']==0
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;before=read('run314-current-memory-rows-private.json');after={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))]for t in before};same=0
for t,rows in before.items():
 for row in rows:
  current=next(x for x in after[t]if x['id']==row['id'])
  if row['id']not in ['mem_hZHzrD4GgaH44pwbhxK8','mck_hcb3PJs66SrLyAgzCiwS']:assert current==row;same+=1
assert same==28 and sum(map(len,after.values()))==30+2*mem['pendingCount']
chunk=lambda x:json.loads(next(row for row in x['memory_chunk']if row['id']=='mck_hcb3PJs66SrLyAgzCiwS')['content'])
new_ids=[m[0]['info']['id'],m[6]['info']['id'],m[8]['info']['id']];covered=chunk(after)['recentCoveredOccurrenceIDs'];old_ids=chunk(before)['recentCoveredOccurrenceIDs'];absorbed=len(covered)-len(old_ids);assert 0<=absorbed<=3 and covered==old_ids+new_ids[:absorbed]
pending=[json.loads(x['content']) for x in c.execute("SELECT mc.content FROM memory_file mf JOIN memory_chunk mc ON mc.file_id=mf.id WHERE mf.project_id=? AND mf.kind='user_message' ORDER BY mf.time_created,mf.id",(n['projectID'],))];assert [x['occurrenceID']for x in pending]==new_ids[absorbed:] and len(pending)==mem['pendingCount'];save('run317-current-memory-rows-private.json',after)
if mem['status']=='capacity_reached':assert mem['pendingCount']>0 and chunk(after)['markdown']==chunk(read('run315-current-memory-rows-private.json'))['markdown']

audit=json.loads(Path(r['auditPath']).read_text());projections=[]
for index,x in enumerate(audit):
 assert x['model']=='gpt-6.1-sol'and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled'and x['response_reader']['terminal']['kind']=='eof'
 probe=next(p for p in x['input_evidence']['probes']if p['id']=='shared-table-download-guidance');pointers=[p['json_pointer']for p in probe['matches']]
 if '/instructions'in pointers:assert any(p.endswith('/description')for p in pointers);projections.append({'requestIndex':index,'model':x['model'],'streaming':True,'locations':pointers})
assert len(projections)>=2;save('candidate-request-projection.json',projections)
facts={'status':'passed','messages':10,'baselinePrefixExact':6,'intermediatePrefixExact':8,'baselineTools':4,'candidateTools':sum(p['type']=='tool'for row in m[6:]for p in row['parts']),'rows':6,'columns':5,'originalCSVColumns':3,'amountText':[x['金额']for x in source],'ascendingIDs':['N02','N05','N03','N06','N04','N01'],'downloadBytes':[150,335],'downloadRows':6,'downloadOrder':[x['记录编号']for x in source],'nativeDownloads':len(old+download['files']),'canonicalResources':len(resources),'oldFullMessages':[53,113,46,34,4,22],'oldOfficeArtifacts':4,'oldGenericTextArtifacts':2,'retainedOutputs':13,'referencePDFs':3,'memoryRows':sum(map(len,after.values())),'unchangedOtherMemoryRows':28,'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':len(chunk(after)['recentCoveredOccurrenceIDs']),'candidateStreams':len(audit),'pendingOccurrenceIDs':[x['occurrenceID']for x in pending],'csvStringEscaping':{"-4.85":"'-4.85","-1.15":"'-1.15"},'actualRequestSharedContract':projections,'visibleAnswerReview':'personally reviewed full native page: full6/5 generated published-order CSV vs full6/3 unchanged original vs visible1/5; correction remains natural new assistant message, baseline6 unchanged'};save('run317-final-facts.json',facts);print(json.dumps(facts,ensure_ascii=False))

from pathlib import Path
import json,csv,io,decimal,sqlite3,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run322-runtime.json');n=read('business-north.json');b=read('business-south.json');sid='ses_h948RauktNftkTwzBRQx'
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=60)as f:return f.read()
def messages(session,business):return json.loads(get('session/'+session+'/message?'+urllib.parse.urlencode({'directory':business['directory']})))
def artifact(session,aid,business):return json.loads(get('session/'+session+'/interactive-artifact/'+aid+'?'+urllib.parse.urlencode({'directory':business['directory']})))
m=messages(sid,b);assert m[:52]==read('run321-frozen-messages-private.json') and m[-1]['info']['time']['completed']
assert next(p['text']for p in m[52]['parts']if p['type']=='text')==(s/'request-candidate.txt').read_text(encoding='utf8')
for row in m[52:]:
 if row['info']['role']=='assistant':assert(row['info']['providerID'],row['info']['modelID'])==('openai','gpt-6.1-sol')
tools=[p for row in m[52:]for p in row['parts']if p['type']=='tool'];assert all(p['state']['status']=='completed'for p in tools)
save('run322-frozen-messages-private.json',m)
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');(s/'candidate-visible-answer.txt').write_text(answer+'\n',encoding='utf8')
delivery=read('run322-delivery-private.json');art=artifact(sid,delivery['artifactID'],b);save('run322-artifact-private.json',art)
assert artifact(sid,read('run321-delivery-private.json')['artifactID'],b)==read('run321-artifact-private.json')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json'),('ses_hAdmxzt6NmsH3P88uCE2','run313-frozen-messages-private.json'),('ses_hn4KweBTVwqDIHFwXiwO','run317-frozen-messages-private.json')]:assert messages(oldsid,n)==read(name)
assert messages(b['sessionID'],b)==read('original-south-conversation-private.json')
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 old=read(name);actual=artifact(oldsid,aid,n);assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
for aid in ['art_g0VcPj5ID0073qrOF1Df','art_g0VcPj7QF00jezDsWudR']:assert artifact('ses_hAdmxzt6NmsH3P88uCE2',aid,n)==read(aid+'-private.json')
assert artifact('ses_hn4KweBTVwqDIHFwXiwO','art_g0VcPqnrS00OQoUaasE0',n)==read('run315-artifact-private.json')
for label in ['run318','run319','run320']:
 old=read(label+'-delivery-private.json');assert artifact(sid,old['artifactID'],b)==read(label+'-artifact-private.json')
import pymupdf,collections,struct
old=read('run321-delivery-private.json');assert delivery['source']==old['source']
assert delivery['final_validation_receipt_payload']['renderer']['version'].endswith('xlsx-layout@3')
source=get(delivery['source']['url']);assert source==(s/'protected-canonical-resources'/old['source']['url'].rsplit('/',1)[1]).read_bytes()and len(source)==10002
resources=read('accepted-canonical-resources.json');assert len(resources)==49
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for ref in [delivery['source'],delivery['preview'],*delivery['renders']]:
 raw=get(ref['url']);assert len(raw)==ref['size'];saved=ref['url'].rsplit('/',1)[1];(s/'protected-canonical-resources'/saved).write_bytes(raw)
 if not any(f['reference']['url']==ref['url']for f in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json',resources)
previous=pymupdf.open(s/'protected-canonical-resources'/old['preview']['url'].rsplit('/',1)[1]);current=pymupdf.open(s/'protected-canonical-resources'/delivery['preview']['url'].rsplit('/',1)[1]);assert len(previous)==len(current)==len(delivery['renders'])==4
pages=[]
for i,(a,p)in enumerate(zip(previous,current)):
 assert ''.join(a.get_text().split())==''.join(p.get_text().split())
 png=(s/'protected-canonical-resources'/delivery['renders'][i]['url'].rsplit('/',1)[1]).read_bytes();width,height=struct.unpack('>II',png[16:24]);assert abs(p.rect.width-(width+32)*0.75)<1 and abs(p.rect.height-(height+32)*0.75)<1
 spans=[x for block in p.get_text('dict')['blocks']if'lines'in block for line in block['lines']for x in line['spans']];fonts=collections.Counter(round(x['size'],4)for x in spans);assert any(abs(x-11)<0.02 for x in fonts);pages.append({'page':i+1,'fontSizesPt':dict(fonts),'physicalPoints':list(p.rect),'canonicalPixels':[width,height],'completeNormalizedText':'exact previous published content'})
save('run322-pdf-facts.json',{'status':'passed','sourceBytes':10002,'sameSourceAs321':True,'renderer':'xlsx-layout@3','pages':pages})
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert(Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/p.name).read_bytes()
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,entries in read('original-south-rows-private.json').items():
 for row in entries:assert dict(c.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
mem=json.loads(get('experimental/project-memory?'+urllib.parse.urlencode({'directory':b['directory']})));assert mem['status']=='idle'and mem['pendingCount']==mem['droppedPendingCount']==0;save('run322-memory-private.json',mem)
before=read('run321-current-memory-rows-private.json');after={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],b['projectID']))]for t in before};same=0
for table,entries in before.items():
 for row in entries:
  if row['id']not in ['mem_hQdJVR5mEJP1b2C4WNwh','mck_h6Ot7WrVmrs0RBedFuPc']:assert next(x for x in after[table]if x['id']==row['id'])==row;same+=1
assert same==32 and sum(map(len,after.values()))==34
chunk=lambda x:json.loads(next(v for v in x['memory_chunk']if v['id']=='mck_h6Ot7WrVmrs0RBedFuPc')['content']);assert chunk(after)['recentCoveredOccurrenceIDs']==chunk(before)['recentCoveredOccurrenceIDs']+[m[52]['info']['id']];save('run322-current-memory-rows-private.json',after)
audit=json.loads(Path(r['auditPath']).read_text());assert all(x['model']=='gpt-6.1-sol'and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled'and x['response_reader']['terminal']['kind']=='eof'for x in audit)
facts={'status':'passed_same_source_new_pdf','artifactID':delivery['artifactID'],'messages':len(m),'baselinePrefixExact':52,'completedTools':len(tools),'source':delivery['source'],'preview':delivery['preview'],'renders':delivery['renders'],'sameSourceBytes':10002,'pdfPages':4,'fontSizePt':10.995,'completePDFContent':'all four pages match previous source-derived text','renderer':'xlsx-layout@3','toolSchemaRevision':'work-artifact-office@18 unchanged','canonicalResources':len(resources),'oldFullMessages':[53,113,46,34,4,22,10],'oldSouthMessages':4,'oldSouthRows':123,'oldSouthWorkbooks':4,'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':len(chunk(after)['recentCoveredOccurrenceIDs']),'memoryRows':34,'unchangedOtherMemoryRows':same,'streams':len(audit)};save('run322-candidate-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['source','preview','renders']},ensure_ascii=False))

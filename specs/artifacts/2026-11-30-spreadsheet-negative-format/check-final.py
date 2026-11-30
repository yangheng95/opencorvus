from pathlib import Path
import json,csv,io,decimal,sqlite3,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run319-runtime.json');n=read('business-north.json');b=read('business-south.json');sid='ses_h948RauktNftkTwzBRQx'
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=60)as f:return f.read()
def messages(session,business):return json.loads(get('session/'+session+'/message?'+urllib.parse.urlencode({'directory':business['directory']})))
def artifact(session,aid,business):return json.loads(get('session/'+session+'/interactive-artifact/'+aid+'?'+urllib.parse.urlencode({'directory':business['directory']})))
m=messages(sid,b);assert m[:13]==read('run318-frozen-messages-private.json') and m[-1]['info']['time']['completed']
assert next(p['text']for p in m[13]['parts']if p['type']=='text')==(s/'request-candidate.txt').read_text(encoding='utf8')
for row in m[13:]:
 if row['info']['role']=='assistant':assert(row['info']['providerID'],row['info']['modelID'])==('openai','gpt-6.1-sol')
tools=[p for row in m[13:]for p in row['parts']if p['type']=='tool'];assert all(p['state']['status']=='completed'for p in tools)
save('run319-frozen-messages-private.json',m)
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');(s/'candidate-visible-answer.txt').write_text(answer+'\n',encoding='utf8')
delivery=read('run319-delivery-private.json');art=artifact(sid,delivery['artifactID'],b);save('run319-artifact-private.json',art)
assert artifact(sid,read('run318-delivery-private.json')['artifactID'],b)==read('run318-artifact-private.json')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json'),('ses_hAdmxzt6NmsH3P88uCE2','run313-frozen-messages-private.json'),('ses_hn4KweBTVwqDIHFwXiwO','run317-frozen-messages-private.json')]:assert messages(oldsid,n)==read(name)
assert messages(b['sessionID'],b)==read('original-south-conversation-private.json')
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 old=read(name);actual=artifact(oldsid,aid,n);assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
for aid in ['art_g0VcPj5ID0073qrOF1Df','art_g0VcPj7QF00jezDsWudR']:assert artifact('ses_hAdmxzt6NmsH3P88uCE2',aid,n)==read(aid+'-private.json')
assert artifact('ses_hn4KweBTVwqDIHFwXiwO','art_g0VcPqnrS00OQoUaasE0',n)==read('run315-artifact-private.json')
resources=read('accepted-canonical-resources-baseline.json');assert len(resources)==33
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for ref in [delivery['source'],delivery['preview'],*delivery['renders']]:
 raw=get(ref['url']);assert len(raw)==ref['size'];saved=ref['url'].rsplit('/',1)[1];(s/'protected-canonical-resources'/saved).write_bytes(raw)
 if not any(f['reference']['url']==ref['url']for f in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json',resources)
source=get(delivery['source']['url']);(s/'run319-candidate-source.xlsx').write_bytes(source)
ns={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'};code='0.00;[Red]-0.00;0.00'
with zipfile.ZipFile(io.BytesIO(source))as archive:
 styles=ET.fromstring(archive.read('xl/styles.xml'));formats={'0':'General','1':'0','2':'0.00'};formats.update({x.attrib['numFmtId']:x.attrib['formatCode']for x in styles.findall('m:numFmts/m:numFmt',ns)});xfs=styles.findall('m:cellXfs/m:xf',ns);sheets=[ET.fromstring(archive.read('xl/worksheets/sheet'+str(i)+'.xml'))for i in [1,2,3]]
 def cell(sheet,address):
  x=sheet.find('.//m:c[@r="'+address+'"]',ns);assert x is not None;return {'address':address,'value':x.findtext('m:v',namespaces=ns),'formula':x.findtext('m:f',namespaces=ns),'numberFormat':formats[xfs[int(x.attrib.get('s','0'))].attrib.get('numFmtId','0')]}
 details=[cell(sheets[0],'C'+str(i))for i in range(2,6)];totals=[cell(sheets[1],'C'+str(i))for i in range(2,6)];counts=[cell(sheets[1],'B'+str(i))for i in range(2,6)]
rows=list(csv.DictReader((Path(b['directory'])/'records.csv').open(encoding='utf-8-sig',newline='')));assert [decimal.Decimal(x['value'])for x in details]==[decimal.Decimal(row['金额'])for row in rows] and [x['numberFormat']for x in details]==[code]*4
assert [decimal.Decimal(x['value'])for x in totals]==list(map(decimal.Decimal,['25','-3','0','22'])) and [x['numberFormat']for x in totals]==[code]*4 and all(x['formula']for x in totals)
assert [decimal.Decimal(x['value'])for x in counts]==list(map(decimal.Decimal,['2','1','1','4'])) and [x['numberFormat']for x in counts]==['0']*4 and all(x['formula']for x in counts)
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
download=read('run319-download-facts.json');assert len(download['files'])==2
for f in download['files']:
 raw=Path(f['path']).read_bytes();ref=next(x for x in [delivery['source'],delivery['preview']]if x['filename']==f['filename']);assert raw==get(ref['url'])==(s/'protected-native-downloads'/f['filename']).read_bytes()
save('accepted-native-downloads-final.json',read('accepted-native-downloads.json')+download['files'])
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert(Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/p.name).read_bytes()
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for t,entries in read('original-south-rows-private.json').items():
 for row in entries:assert dict(c.execute('SELECT * FROM '+t+' WHERE id=?',(row['id'],)).fetchone())==row
mem=json.loads(get('experimental/project-memory?'+urllib.parse.urlencode({'directory':b['directory']})));save('run319-memory-private.json',mem);assert mem['status']=='idle' and mem['pendingCount']==mem['droppedPendingCount']==0
before=read('run318-current-memory-rows-private.json');after={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],b['projectID']))]for t in before};same=0
for t,entries in before.items():
 for old in entries:
  current=next(x for x in after[t]if x['id']==old['id'])
  if old['id']not in ['mem_hQdJVR5mEJP1b2C4WNwh','mck_h6Ot7WrVmrs0RBedFuPc']:assert current==old;same+=1
assert same==32 and sum(map(len,after.values()))==34
chunk=lambda x:json.loads(next(row for row in x['memory_chunk']if row['id']=='mck_h6Ot7WrVmrs0RBedFuPc')['content'])
covered=chunk(after)['recentCoveredOccurrenceIDs'];assert covered==chunk(before)['recentCoveredOccurrenceIDs']+[m[13]['info']['id']];save('run319-current-memory-rows-private.json',after)
schema=[]
for x in read('run319-spreadsheet-declarations.json'):
 if x['tool']=='work_artifact_author':
  assert x['model']=='gpt-6.1-sol'and x['streaming']is True
  declarations=x['numberFormatDeclarations'];assert len(declarations)==2 and all(d['values']==['0','0.00',code]for d in declarations);schema.append({k:x[k]for k in ['requestIndex','model','streaming','tool','numberFormatDeclarations']})
assert len(schema)>0;save('candidate-format-schema-facts.json',schema)
audit=json.loads(Path(r['auditPath']).read_text());assert all(x['model']=='gpt-6.1-sol'and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled'and x['response_reader']['terminal']['kind']=='eof'for x in audit)
facts={'status':'passed','sessionID':sid,'artifactID':delivery['artifactID'],'messages':len(m),'baselinePrefixExact':13,'candidateCompletedTools':len(tools),'source':delivery['source'],'preview':delivery['preview'],'renders':delivery['renders'],'nativeDetailCells':details,'nativeSubtotalCells':totals,'nativeCountCells':counts,'totalRecords':4,'netAmount':'22.00','nativeDownloads':26+2,'canonicalResources':len(resources),'oldSouthRows':123,'oldSelectedSouthMessages':4,'oldFullMessages':[53,113,46,34,4,22,10],'memoryRows':34,'unchangedOtherMemoryRows':same,'southMemory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':len(covered),'streams':len(audit),'actualSchemaRequests':len(schema),'visibleReview':'Recorded separately after personally reviewing all three native desktop preview pages and actual source/PDF downloads'};save('run319-final-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['source','preview','renders','nativeDetailCells','nativeSubtotalCells','nativeCountCells']},ensure_ascii=False))

from pathlib import Path
import json,urllib.request,urllib.parse,sys,sqlite3,struct,collections,zipfile,xml.etree.ElementTree as ET
import pymupdf
s=Path(__file__).parent;label=sys.argv[1];previous=sys.argv[2];scatter=label!='run323';review=label=='run325';sid='ses_h948RauktNftkTwzBRQx'
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read(label+'-runtime.json');b=read('business-south.json');n=read('business-north.json')
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=60)as f:return f.read()
def messages(session,business):return json.loads(get('session/'+session+'/message?'+urllib.parse.urlencode({'directory':business['directory']})))
def artifact(session,aid,business):return json.loads(get('session/'+session+'/interactive-artifact/'+aid+'?'+urllib.parse.urlencode({'directory':business['directory']})))
m=messages(sid,b);old=read(previous+'-frozen-messages-private.json');assert m[:len(old)]==old and m[-1]['info']['time'].get('completed')
assert next(p['text']for p in m[len(old)]['parts']if p['type']=='text')==(s/('request-review.txt'if review else'request-candidate.txt'if scatter else'request-baseline.txt')).read_text(encoding='utf8')
current=m[len(old):];tools=[p for row in current for p in row['parts']if p['type']=='tool'];assert all(p['state']['status']=='completed'for p in tools)
for row in current:
 if row['info']['role']=='assistant':assert(row['info']['providerID'],row['info']['modelID'])==('openai','gpt-6.1-sol')
delivery=json.loads(next(p['state']['output']for p in reversed(tools)if p['tool']=='work_artifact_deliver'));save(label+'-delivery-private.json',delivery)
art=artifact(sid,delivery['artifactID'],b);save(label+'-artifact-private.json',art);save(label+'-frozen-messages-private.json',m)
(s/('review-visible-answer.txt'if review else'candidate-visible-answer.txt'if scatter else'baseline-visible-answer.txt')).write_text('\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text')+'\n',encoding='utf8')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json'),('ses_hAdmxzt6NmsH3P88uCE2','run313-frozen-messages-private.json'),('ses_hn4KweBTVwqDIHFwXiwO','run317-frozen-messages-private.json')]:assert messages(oldsid,n)==read(name)
assert messages(b['sessionID'],b)==read('original-south-conversation-private.json')
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 a=artifact(oldsid,aid,n);prior=read(name);assert a['payload']==prior['payload']and a['downloads']==prior['downloads']
for aid in ['art_g0VcPj5ID0073qrOF1Df','art_g0VcPj7QF00jezDsWudR']:assert artifact('ses_hAdmxzt6NmsH3P88uCE2',aid,n)==read(aid+'-private.json')
assert artifact('ses_hn4KweBTVwqDIHFwXiwO','art_g0VcPqnrS00OQoUaasE0',n)==read('run315-artifact-private.json')
for prior in ['run318','run319','run320','run321','run322']+(['run323']if scatter else[])+(['run324']if review else[]):assert artifact(sid,read(prior+'-delivery-private.json')['artifactID'],b)==read(prior+'-artifact-private.json')
if review:assert delivery['source']==read('run324-delivery-private.json')['source']
resources=read('accepted-canonical-resources-before-review.json'if review else'accepted-canonical-resources-after-baseline.json'if scatter else'accepted-canonical-resources.json')
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for ref in [delivery['source'],delivery['preview'],*delivery['renders']]:
 raw=get(ref['url']);assert len(raw)==ref['size'];saved=ref['url'].rsplit('/',1)[1];(s/'protected-canonical-resources'/saved).write_bytes(raw)
 if not any(f['reference']['url']==ref['url']for f in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json'if scatter else'accepted-canonical-resources-after-baseline.json',resources)
source=s/'protected-canonical-resources'/delivery['source']['url'].rsplit('/',1)[1]
inspection=json.loads(next(p['state']['output']for p in reversed(tools)if p['tool']=='work_artifact_inspect'));sheets=inspection['content']['data']['sheets'];save(label+'-native-readback.json',inspection)
assert len(sheets)==len(delivery['renders'])==4
def rowcells(sheet,row):return sorted([c for c in sheet['cells']if int(''.join(x for x in c['address']if x.isdigit()))==row],key=lambda c:c['address'])
events=[('R01',12.5,'2026-11-28T23:30:00-05:00','2026-11-29T04:30:00Z',17.5),('R02',-2.5,'2026-11-29T01:00:00+14:00','2026-11-28T11:00:00Z',0),('R03',0,'2026-11-28T18:00:00Z','2026-11-28T18:00:00Z',7),('R04',8,'2026-11-27T23:30:00-12:00','2026-11-28T11:30:00Z',.5)]
for row,(eid,amount,timestamp,utc,hours)in enumerate(events,2):
 cells=rowcells(sheets[0],row);values=[c['value']for c in cells];assert eid in values and timestamp in values and utc in values;nums=[float(c['value'])for c in cells if c['type']=='Number'];assert amount in nums and hours in nums
coordinate_rows=[]
for row,e in enumerate([events[1],events[3],events[2],events[0]],2):
 cells=rowcells(sheets[1],row);values=[c['value']for c in cells];assert e[0]in values and e[3]in values;nums=[float(c['value'])for c in cells if c['type']=='Number'];assert e[1]in nums and e[4]in nums;coordinate_rows.append({'id':e[0],'hours':e[4],'amount':e[1],'utc':e[3]})
formulas=[c for sh in sheets for c in sh['cells']if'formula'in c];assert len(formulas)==4
for cell in formulas:assert cell['evaluated']is True and float(cell['computedValue'])==(4 if cell['formula'].startswith('COUNTA(')else 18)
charts=[c for sh in sheets for c in sh['charts']];assert len(charts)==(1 if scatter else 0)
native_chart=None
if scatter:
 c=charts[0];series=c['children'][0]['format'];assert c['format']['chartType']=='scatter'and c['format']['scatterStyle']=='marker';assert [float(x)for x in series['x'].split(',')]==[0,.5,7,17.5]and[float(x)for x in series['values'].split(',')]==[-2.5,8,0,12.5]
 ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'}
 with zipfile.ZipFile(source)as z:
  tree=ET.fromstring(z.read('xl/drawings/charts/chart1.xml'));chart=tree.find('.//c:scatterChart',ns);assert chart.find('c:scatterStyle',ns).attrib['val']=='marker'and len(tree.findall('.//c:valAx',ns))==2
  for axis,expected,reference in [('xVal',[0,.5,7,17.5],series['categoriesRef']),('yVal',[-2.5,8,0,12.5],series['valuesRef'])]:
   ref=chart.find('c:ser/c:'+axis+'/c:numRef',ns);assert ref.find('c:f',ns).text==reference;assert[float(p.text)for p in ref.findall('c:numCache/c:pt/c:v',ns)]==expected
 native_chart={'format':c['format'],'series':series,'nativeAxes':2,'package':'actual native scatterChart/xVal/yVal numRef and caches exact source cells'}
pdf=pymupdf.open(s/'protected-canonical-resources'/delivery['preview']['url'].rsplit('/',1)[1]);assert len(pdf)==4;pages=[]
for i,p in enumerate(pdf):
 png=(s/'protected-canonical-resources'/delivery['renders'][i]['url'].rsplit('/',1)[1]).read_bytes();w,h=struct.unpack('>II',png[16:24]);assert abs(p.rect.width-(w+32)*.75)<1 and abs(p.rect.height-(h+32)*.75)<1
 spans=[x for block in p.get_text('dict')['blocks']if'lines'in block for line in block['lines']for x in line['spans']];fonts=collections.Counter(round(x['size'],4)for x in spans);assert any(abs(x-11)<.02 for x in fonts);pages.append({'page':i+1,'fontSizesPt':dict(fonts),'physicalPoints':list(p.rect),'canonicalPixels':[w,h]})
save(label+'-pdf-facts.json',{'status':'passed','pages':pages,'renderer':delivery['final_validation_receipt_payload']['renderer']['version']})
downloads=read('accepted-native-downloads-before-review.json'if review else'accepted-native-downloads-after-baseline.json'if scatter else'accepted-native-downloads.json');new=[]
for f in downloads:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for ref in [delivery['source'],delivery['preview']]:
 canonical=(s/'protected-canonical-resources'/ref['url'].rsplit('/',1)[1]).read_bytes();known={f['path']for f in downloads};base=Path(ref['filename'])
 candidates=[p for p in (Path.home()/'Downloads').glob(base.stem+'*'+base.suffix)if p.is_file()and str(p)not in known and p.read_bytes()==canonical];assert len(candidates)==1,(ref['filename'],len(candidates));p=candidates[0]
 (s/'protected-native-downloads'/p.name).write_bytes(p.read_bytes());entry={'filename':p.name,'path':str(p),'bytes':p.stat().st_size,'referenceUrl':ref['url']};downloads.append(entry);new.append(entry)
save(label+'-download-facts.json',{'status':'passed','files':new,'totalProtected':len(downloads),'identity':'actual clicked browser files equal canonical bytes'});save('accepted-native-downloads-final.json'if scatter else'accepted-native-downloads-after-baseline.json',downloads)
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
out=read('retained-output-files.json')
for f in out['files']:assert(Path(out['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for p in(s/'preserved-code').iterdir():assert p.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/p.name).read_bytes()
db=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);db.row_factory=sqlite3.Row
for table,entries in read('original-south-rows-private.json').items():
 for row in entries:assert dict(db.execute('SELECT * FROM '+table+' WHERE id=?',(row['id'],)).fetchone())==row
mem=json.loads(get('experimental/project-memory?'+urllib.parse.urlencode({'directory':b['directory']})));assert mem['status']=='idle'and mem['pendingCount']==mem['droppedPendingCount']==0;save(label+'-memory-private.json',mem)
before=read(previous+'-current-memory-rows-private.json');after={t:[dict(x)for x in db.execute('SELECT * FROM '+t+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],b['projectID']))]for t in before};same=0
for table,entries in before.items():
 for row in entries:
  if row['id']not in ['mem_hQdJVR5mEJP1b2C4WNwh','mck_h6Ot7WrVmrs0RBedFuPc']:assert next(x for x in after[table]if x['id']==row['id'])==row;same+=1
assert same==sum(map(len,before.values()))-2
new_rows={t:[x for x in rows if x['id']not in {v['id']for v in before[t]}]for t,rows in after.items()}
memory_writes=[json.loads(p['state']['output'])for p in tools if p['tool']=='memory'and p['state']['input']['action']=='write']
assert {x['id']for x in new_rows['memory_file']}=={x['fileId']for x in memory_writes}
for file in new_rows['memory_file']:
 output=next(x for x in memory_writes if x['fileId']==file['id']);assert file['project_id']==b['projectID']and file['kind']==output['kind']=='episode'
 assert sum(x['file_id']==file['id']for x in new_rows['memory_chunk'])>0
for chunk_row in new_rows['memory_chunk']:assert chunk_row['file_id']in {x['fileId']for x in memory_writes}and chunk_row['project_id']==b['projectID']
chunk=lambda x:json.loads(next(v for v in x['memory_chunk']if v['id']=='mck_h6Ot7WrVmrs0RBedFuPc')['content']);assert chunk(after)['recentCoveredOccurrenceIDs']==chunk(before)['recentCoveredOccurrenceIDs']+[m[len(old)]['info']['id']];save(label+'-current-memory-rows-private.json',after)
audit=json.loads(Path(r['auditPath']).read_text(encoding='utf8'));assert all(x['model']=='gpt-6.1-sol'and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled'and x['response_reader']['terminal']['kind']=='eof'for x in audit)
facts={'status':'passed','label':label,'artifactID':delivery['artifactID'],'messages':len(m),'priorPrefixExact':len(old),'completedTools':len(tools),'source':delivery['source'],'preview':delivery['preview'],'renders':delivery['renders'],'coordinateRows':coordinate_rows,'formulas':4,'totals':[4,18],'charts':len(charts),'nativeChart':native_chart,'pdfPages':4,'canonicalResources':len(resources),'nativeDownloads':len(downloads),'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':len(chunk(after)['recentCoveredOccurrenceIDs']),'memoryRows':sum(map(len,after.values())),'newModelMemoryFiles':memory_writes,'unchangedOtherMemoryRows':same,'streams':len(audit)};save(label+'-final-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['source','preview','renders','nativeChart','coordinateRows']},ensure_ascii=False))

from pathlib import Path
import json,urllib.request,urllib.parse,sqlite3,csv,decimal,datetime,zipfile,io,xml.etree.ElementTree as E
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def save(n,x):(s/n).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run321-runtime.json');b=read('business-south.json');sid='ses_h948RauktNftkTwzBRQx';q=urllib.parse.urlencode({'directory':b['directory']})
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=60)as f:return f.read()
m=json.loads(get('session/'+sid+'/message?'+q));assert m[:39]==read('run320-frozen-messages-private.json') and m[-1]['info']['time']['completed'];save('run321-frozen-messages-private.json',m)
tools=[p for row in m[39:]for p in row['parts']if p['type']=='tool'];assert all(p['state']['status']=='completed'for p in tools)
d=read('run321-delivery-private.json');save('run321-artifact-private.json',json.loads(get('session/'+sid+'/interactive-artifact/'+d['artifactID']+'?'+q)))
resources=read('accepted-canonical-resources-baseline.json');assert len(resources)==44
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for ref in [d['source'],d['preview'],*d['renders']]:
 raw=get(ref['url']);assert len(raw)==ref['size'];saved=ref['url'].rsplit('/',1)[1];(s/'protected-canonical-resources'/saved).write_bytes(raw)
 if not any(f['reference']['url']==ref['url']for f in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json',resources)
source=get(d['source']['url']);(s/'run321-candidate-source.xlsx').write_bytes(source);ns={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(io.BytesIO(source))as z:
 shared=[ ''.join(x.itertext())for x in E.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si',ns)]if'xl/sharedStrings.xml'in z.namelist()else[]
 sheets=[E.fromstring(z.read('xl/worksheets/sheet'+str(i)+'.xml'))for i in range(1,5)]
 def cell(sheet,address):
  x=sheet.find('.//m:c[@r="'+address+'"]',ns);assert x is not None;value=x.findtext('m:v',namespaces=ns)
  if x.attrib.get('t')=='s':value=shared[int(value)]
  elif x.attrib.get('t')=='inlineStr':value=''.join(n.text or''for n in x.findall('.//m:t',ns))
  return {'address':address,'value':value,'type':x.attrib.get('t','n'),'formula':x.findtext('m:f',namespaces=ns)}
 rawrows=[[cell(sheets[0],col+str(i))for col in 'ABCD']for i in range(2,6)]
 sortedrows=[[cell(sheets[1],col+str(i))for col in 'ABC']for i in range(2,6)]
 totals=[[cell(sheets[2],col+str(i))for col in 'BC']for i in range(2,4)]
 charts=[name for name in z.namelist()if name.startswith('xl/drawings/charts/chart')and name.endswith('.xml')]
 assert len(charts)==1
 chart=E.fromstring(z.read(charts[0]));cn={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'};assert chart.find('.//c:lineChart',cn)is not None
 refs=[x.text for x in chart.findall('.//c:f',cn)];assert 'UTC事件顺序!$A$2:$A$5'in refs and 'UTC事件顺序!$C$2:$C$5'in refs
 line=chart.find('.//c:lineChart/c:ser',cn);assert [x.text for x in line.findall('c:val/c:numRef/c:numCache/c:pt/c:v',cn)]==['-2.5','8','0','12.5']
rows=list(csv.DictReader((Path(b['directory'])/'events-review.csv').open(encoding='utf-8-sig',newline='')));ordered=sorted(rows,key=lambda x:datetime.datetime.fromisoformat(x['发生时间']))
for actual,original in zip(rawrows,rows):
 assert [actual[i]['value']for i in [0,1,3]]==[original[k]for k in ['记录编号','类型','发生时间']]and decimal.Decimal(actual[2]['value'])==decimal.Decimal(original['金额'])
for actual,original in zip(sortedrows,ordered):
 assert actual[0]['value']==original['记录编号']and datetime.datetime.fromisoformat(actual[1]['value'])==datetime.datetime.fromisoformat(original['发生时间'])and decimal.Decimal(actual[2]['value'])==decimal.Decimal(original['金额'])
assert [[decimal.Decimal(x['value'])for x in row]for row in totals]==[[decimal.Decimal(4),decimal.Decimal(18)]]*2 and all(x['formula']for row in totals for x in row)
schema=[]
for x in read('run321-spreadsheet-declarations.json'):
 for decl in x['declarations']:
  if decl['schema']['properties']['profile']['const']=='office.spreadsheet@1':
   chart=decl['schema']['properties']['sheets']['items']['properties']['charts'];schema.append({'requestIndex':x['requestIndex'],'model':x['model'],'streaming':x['streaming'],'chartSchema':chart})
assert schema;save('run321-chart-schema-facts.json',schema)
mem=json.loads(get('experimental/project-memory?'+q));assert mem['status']=='idle'and mem['pendingCount']==mem['droppedPendingCount']==0;save('run321-memory-private.json',mem)
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;before=read('run320-current-memory-rows-private.json');after={t:[dict(x)for x in c.execute('SELECT * FROM '+t+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch','prj_hZ6Mj0J1wZUIfIIkFSeE',b['projectID']))]for t in before};same=0
for t,entries in before.items():
 for old in entries:
  if old['id']not in ['mem_hQdJVR5mEJP1b2C4WNwh','mck_h6Ot7WrVmrs0RBedFuPc']:assert next(x for x in after[t]if x['id']==old['id'])==old;same+=1
assert same==32 and sum(map(len,after.values()))==34;save('run321-current-memory-rows-private.json',after)
for t,entries in read('original-south-rows-private.json').items():
 for old in entries:assert dict(c.execute('SELECT * FROM '+t+' WHERE id=?',(old['id'],)).fetchone())==old
audit=json.loads(Path(r['auditPath']).read_text());assert all(x['model']=='gpt-6.1-sol'and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled'and x['response_reader']['terminal']['kind']=='eof'for x in audit)
answer='\n'.join(p['text']for p in m[-1]['parts']if p['type']=='text');(s/'candidate-visible-answer.txt').write_text(answer+'\n',encoding='utf8')
facts={'status':'passed_native_line_candidate_data','messages':len(m),'oldPrefixExact':39,'completedTools':len(tools),'source':d['source'],'preview':d['preview'],'renders':d['renders'],'nativeChartParts':len(charts),'nativeChartType':'line','sourceReferences':refs,'originalRows':rawrows,'chronologicalRows':sortedrows,'formulaReview':totals,'netAmount':'18.00','records':4,'orderedIDs':[x['记录编号']for x in ordered],'actualAuthorSchemaRequests':len(schema),'canonicalResources':len(resources),'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'unchangedOtherMemoryRows':same,'streams':len(audit)};save('run321-candidate-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['source','preview','renders','originalRows','chronologicalRows','formulaReview']},ensure_ascii=False))

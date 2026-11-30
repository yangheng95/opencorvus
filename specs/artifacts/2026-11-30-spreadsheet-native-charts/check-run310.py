from pathlib import Path
import json,sqlite3,urllib.request,urllib.parse,csv,decimal,shutil
s=Path(__file__).parent
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run310-runtime.json');n=read('business-north.json');q=urllib.parse.urlencode({'directory':n['directory']});sid='ses_hoVZrcZIjU9iyNiCmqRn'
def get(route):
    with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30) as f:return f.read()
m=json.loads(get('session/'+sid+'/message?'+q));assert len(m)==34 and m[:23]==read('run309-frozen-messages-private.json') and m[-1]['info']['time']['completed']
assert next(p for p in m[23]['parts'] if p['type']=='text')['text']==(s/'request-final-review.txt').read_text()
tools=[p for row in m[23:] for p in row['parts'] if p['type']=='tool'];assert len(tools)==9 and all(p['state']['status']=='completed' for p in tools)
save('run310-messages-private.json',m);save('run310-frozen-messages-private.json',m)
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json')]:assert json.loads(get('session/'+oldsid+'/message?'+q))==read(name)
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),(sid,'art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json')]:
    old=read(name);actual=json.loads(get('session/'+oldsid+'/interactive-artifact/'+aid+'?'+q));assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
d=read('run310-delivery.json');v=read('run310-validation.json');i=read('run310-inspection.json')
source=(s/'run310-final-source.xlsx').read_bytes();assert len(source)==7785 and source==(s/'run309-candidate-source.xlsx').read_bytes()==(s/'native-final-source-review/candidate.xlsx').read_bytes()
assert d['source']==v['source']==i['source'] and 'xlsx-layout@2' in d['final_validation_receipt_payload']['renderer']['version']
assert v['validation']['data']['count']==v['issues']['data']['count']==0
assert [(a['page'],a['sha']) for a in d['renders']]==[(a['page'],a['sha']) for a in v['renders']]
resources=read('accepted-canonical-resources.json');downloads=read('accepted-native-downloads.json')
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in downloads:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for delivery_name in ['run309-delivery.json','run310-delivery.json']:
    delivery=read(delivery_name)
    for ref in [delivery['source'],delivery['preview'],*delivery['renders']]:
        raw=get(ref['url']);assert len(raw)==ref['size'];saved=Path(urllib.parse.urlparse(ref['url']).path).name
        if not any(f['reference']['url']==ref['url'] for f in resources):
            (s/'protected-canonical-resources'/saved).write_bytes(raw);resources.append({'reference':ref,'saved':saved})
        else:assert (s/'protected-canonical-resources'/saved).read_bytes()==raw
for ref,name in [(d['source'],'run310-final-source.xlsx'),(d['preview'],'run310-final-preview.pdf'),(d['renders'][0],'run310-final-sheet-1.png'),(d['renders'][1],'run310-final-sheet-2.png')]:assert get(ref['url'])==(s/name).read_bytes()
new_downloads=[]
for ref,original in [(d['source'],'run310-final-source.xlsx'),(d['preview'],'run310-final-preview.pdf')]:
    path=Path('C:/Users/hengu/Downloads')/ref['filename'];raw=path.read_bytes();assert raw==(s/original).read_bytes()==get(ref['url'])
    f={'path':str(path),'filename':path.name,'bytes':len(raw)};new_downloads.append(f)
    if not any(x['path']==f['path'] for x in downloads):downloads.append(f)
    (s/'protected-native-downloads'/path.name).write_bytes(raw)
save('run310-new-native-downloads.json',new_downloads);save('accepted-native-downloads-final.json',downloads);save('accepted-canonical-resources-final.json',resources)
sheets=i['content']['data']['sheets'];assert [x['name'] for x in sheets]==['明细','类型汇总']
detail={x['address']:x for x in sheets[0]['cells']};summary={x['address']:x for x in sheets[1]['cells']}
csv_rows=list(csv.DictReader((Path(n['directory'])/'settlement-review.csv').open(encoding='utf-8-sig',newline='')))
assert len(csv_rows)==6
for row,record in enumerate(csv_rows,2):
    assert detail['A'+str(row)]['value']==record['记录编号'] and detail['B'+str(row)]['value']==record['类型']
    assert decimal.Decimal(detail['C'+str(row)]['value'])==decimal.Decimal(record['金额']) and detail['C'+str(row)]['type']=='Number' and detail['C'+str(row)]['numberFormat']=='0.00'
expected=[('普通订单',3,'23.65'),('退款',2,'-6'),('免费样品',1,'0'),('合计',6,'17.65')]
formula_facts=[]
for row,(label,count,value) in enumerate(expected,2):
    assert summary['A'+str(row)]['value']==label
    for col,want,fmt in [('B',str(count),'0'),('C',value,'0.00')]:
        cell=summary[col+str(row)];assert cell['type']=='Number' and cell['numberFormat']==fmt and cell['evaluated'] is True
        assert all(decimal.Decimal(cell[k])==decimal.Decimal(want) for k in ['value','computedValue','cachedValue'])
        assert '明细' in cell['formula'];formula_facts.append(cell)
chart=sheets[1]['charts'][0];native=read('run310-native-chart.json')['data']['results'][0];assert chart==native
assert chart['format']['anchor']=='A8:H24' and chart['format']['chartType']=='column' and chart['format']['title.lang']=='zh-CN'
assert chart['format']['categories']=='普通订单,退款,免费样品' and chart['format']['categoriesRef']=='类型汇总!$A$2:$A$4'
series=chart['children'][0]['format'];assert series['values']=='23.65,-6,0' and series['valuesRef']=='类型汇总!$C$2:$C$4' and series['name']=='带符号净额'
for name,sheet in [('run310-native-detail.json',sheets[0]),('run310-native-summary.json',sheets[1])]:
    root=read(name)['data']['results'][0];cells=[c for row in root['children'] if row['type']=='row' for c in row['children']]
    assert len(cells)==len(sheet['cells'])
    for c,observed in zip(cells,sheet['cells']):
        assert c['path'].rsplit('/',1)[1]==observed['address'] and c.get('text','')==observed['value']
        if 'formula' in observed:assert c['format']['formula']==observed['formula']
assert read('run310-native-validation.json')['data']['count']==0 and len(read('run310-native-receipts.json'))==4 and all(x['exitCode']==0 for x in read('run310-native-receipts.json'))
mem=json.loads(get('experimental/project-memory?'+q));assert (mem['revision'],mem['tokenCount'],mem['status'],mem['pendingCount'],mem['droppedPendingCount'])==(123,9882,'idle',0,0);save('run310-memory-private.json',mem)
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
b=read('run309-current-memory-rows-private.json');a={table:[dict(row) for row in c.execute('SELECT * FROM '+table+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))] for table in b};same=0
for table,rows in b.items():
    for row in rows:
        actual=next(v for v in a[table] if v['id']==row['id'])
        if row['id'] not in ['mem_hZHzrD4GgaH44pwbhxK8','mck_hcb3PJs66SrLyAgzCiwS']:assert row==actual;same+=1
assert same==28 and sum(map(len,a.values()))==30
before=json.loads(next(v for v in b['memory_chunk'] if v['id']=='mck_hcb3PJs66SrLyAgzCiwS')['content']);after=json.loads(next(v for v in a['memory_chunk'] if v['id']=='mck_hcb3PJs66SrLyAgzCiwS')['content'])
assert after['recentCoveredOccurrenceIDs']==before['recentCoveredOccurrenceIDs']+[m[23]['info']['id']] and after['revision']==123 and after.get('organizerLease') is None
save('run310-current-memory-rows-private.json',a)
audit=json.loads(Path(r['auditPath']).read_text());assert len(audit)==13
for row in audit:assert row['model']=='gpt-6.1-sol' and row['streaming'] is True and row['status']==200 and row['response_reader']['state']=='settled' and row['response_reader']['terminal']['kind']=='eof'
validation_call=next(p['callID'] for p in tools if p['tool']=='work_artifact_validate');image_receipts=[]
for request in read('run310-actual-tool-outputs.json'):
    for output in request['outputs']:
        if output['callID']==validation_call:
            content=output['output'];assert isinstance(content,list)
            count=sum(x.get('type')=='input_image' for x in content);assert count==2;image_receipts.append({'requestIndex':request['requestIndex'],'model':request['model'],'streaming':request['streaming'],'actualValidationInputImages':count})
assert image_receipts
save('run310-model-render-input-facts.json',{'status':'passed','receipts':image_receipts})
facts={'status':'passed_actual_delivery_native_downloads_and_protection','messages':34,'oldPrefix':23,'completedTools':9,'authorCallsThisFinalTask':0,'artifactID':d['artifactID'],'source':d['source'],'preview':d['preview'],'renders':d['renders'],'sourceIdentity':'exact first authored7785 bytes; A8:H24 unchanged; native CLI review copy and downloaded source exact','nativeReadOperations':4,'nativeFormulaCells':formula_facts,'nativeChart':chart,'oldMessages':[53,113,46],'oldArtifactsProtected':3,'oldNativeDownloads':20,'newNativeDownloads':new_downloads,'acceptedNativeDownloads':len(downloads),'acceptedCanonicalResources':len(resources),'memoryRows':30,'unchangedOtherMemoryRows':28,'memory':{k:mem[k] for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'coverage':'exact prior127 plus this natural input; now128; no lease','streams':13,'modelImageReceipts':image_receipts}
save('run310-final-facts.json',facts);print(json.dumps({k:v for k,v in facts.items() if k not in ['nativeFormulaCells','nativeChart','renders','preview']},ensure_ascii=False))

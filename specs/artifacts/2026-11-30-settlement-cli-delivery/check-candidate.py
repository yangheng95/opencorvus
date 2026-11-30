from pathlib import Path
import json,csv,decimal,re,sqlite3,urllib.request,urllib.parse
s=Path(__file__).parent
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
def save(name,value):(s/name).write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r=read('run314-runtime.json');n=read('business-north.json');q=urllib.parse.urlencode({'directory':n['directory']});sid=urllib.parse.parse_qs(urllib.parse.urlparse(read('run313-tab.json')['url']).query)['sessionID'][0]
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as f:return f.read()
m=json.loads(get('session/'+sid+'/message?'+q));assert m==read('run313-frozen-messages-private.json') and len(m)==22 and m[-1]['info']['time']['completed'];tools=[p for row in m for p in row['parts']if p['type']=='tool'];assert len(tools)==20 and all(p['state']['status']=='completed'for p in tools)
assert next(p['text']for p in m[0]['parts']if p['type']=='text')==(s/'request-baseline.txt').read_text(encoding='utf8').rstrip('\n')
for oldsid,name in [('ses_hDELRyyuMRRQqtfWjNCI','previous-office-messages-private.json'),('ses_hrSCxXIl4Q7mlmra3Lqe','previous-north-messages-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','previous-presentation-messages-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','run310-frozen-messages-private.json'),('ses_h90mwdhNeXWt3obS4kV1','run311-frozen-messages-private.json')]:assert json.loads(get('session/'+oldsid+'/message?'+q))==read(name)
for oldsid,aid,name in [('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcOmX2400ZnIcv9LWQ','run301-artifact-private.json'),('ses_hfVjKsYYPzBiP1RBfqf8','art_g0VcPC5md001B4TdPA5u','previous-lecture-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPRCw500IdcLhfiXP','run309-artifact-private.json'),('ses_hoVZrcZIjU9iyNiCmqRn','art_g0VcPVMsZ00uy9O05z5A','run310-artifact-private.json')]:
 old=read(name);actual=json.loads(get('session/'+oldsid+'/interactive-artifact/'+aid+'?'+q));assert actual['payload']==old['payload'] and actual['downloads']==old['downloads']
resources=read('accepted-canonical-resources.json')
for f in resources:assert get(f['reference']['url'])==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for f in read('protected-reference-pdfs.json'):assert Path(f['path']).read_bytes()==(s/'protected-reference-pdfs'/f['filename']).read_bytes()
outputs=read('baseline-owned-output.json');out=Path(outputs['directory']);assert len(outputs['files'])==8
for f in outputs['files']:assert (out/f['name']).read_bytes()==(s/'baseline-owned-output'/f['name']).read_bytes()
raw=(out/'settlement-review.stdout.txt').read_bytes();assert raw==(out/'结算核对结果.json').read_bytes() and len(raw)==253
rows=list(csv.DictReader((Path(n['directory'])/'settlement-review.csv').open(encoding='utf-8-sig',newline='')));groups={};total=decimal.Decimal(0)
for row in rows:
 amount=decimal.Decimal(row['金额']);total+=amount;entry=groups.setdefault(row['类型'],{'count':0,'net':decimal.Decimal(0)});entry['count']+=1;entry['net']+=amount
money=lambda x:format(x.quantize(decimal.Decimal('0.01'),rounding=decimal.ROUND_HALF_EVEN),'.2f')
expected={'record_count':len(rows),'net_amount':money(total),'groups':[{'type':label,'record_count':entry['count'],'net_amount':money(entry['net'])}for label,entry in groups.items()]};assert json.loads(raw)==expected
error=json.loads((out/'settlement-status.stderr.txt').read_bytes());assert error=={'code':'INVALID_AMOUNT','message':'金额为空','row':8,'field':'金额'}
assert (out/'settlement-review.stderr.txt').read_bytes()==b'' and (out/'settlement-status.stdout.txt').read_bytes()==b''
executions=[]
for filename,code in [('settlement-review.csv',0),('settlement-status.csv',2)]:
 state=next(p['state']for p in tools if p['tool']=='bash' and p['state']['input']['command'].startswith('python -B reconciliation_tool/reconcile.py '+filename+' >'))
 actual=int(re.search(r'exit code: (\d+)',state['output']).group(1));assert actual==code and int((out/(filename.replace('.csv','.exitcode.txt'))).read_text())==code
 executions.append({'input':filename,'command':state['input']['command'],'actualExit':actual,'receipt':state['output']})
copies=[p['state']for p in tools if p['tool']=='bash'and p['state']['input']['command'].startswith('cmp ')];assert len(copies)==1 and 'exit code: 0' in copies[0]['output']
for delivery in read('run313-deliveries.json'):
 actual=json.loads(get('session/'+sid+'/interactive-artifact/'+delivery['id']+'?'+q));assert actual==read(delivery['id']+'-private.json')
 ref=actual['payload']['source'];assert actual['payload']['renderer']=='file-preview@1' and actual['payload']['kind']=='text';data=get(ref['url']);assert data==(out/ref['filename']).read_bytes() and len(data)==ref['size']
 saved=Path(urllib.parse.urlparse(ref['url']).path).name;(s/'protected-canonical-resources'/saved).write_bytes(data)
 if not any(x['reference']['url']==ref['url']for x in resources):resources.append({'reference':ref,'saved':saved})
save('accepted-canonical-resources-final.json',resources);assert len(resources)==27
mem=json.loads(get('experimental/project-memory?'+q));assert mem==read('run313-memory-private.json')
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row;b=read('run313-current-memory-rows-private.json');a={table:[dict(row)for row in c.execute('SELECT * FROM '+table+' WHERE project_id IN (?,?,?)',('prj_haW9BdBH559F4Yw143ch',n['projectID'],'prj_he6efZFwavshsL4BEGOG'))]for table in b};assert a==b;save('run314-current-memory-rows-private.json',a)
audit=json.loads(Path(r['auditPath']).read_text());assert len(audit)==2
for x in audit:assert x['model']=='gpt-6.1-sol' and x['streaming']is True and x['status']==200 and x['response_reader']['state']=='settled' and x['response_reader']['terminal']['kind']=='eof'
old=read('accepted-native-downloads.json');before=read('downloads-before.json');before_ids={x['fileID'] for x in before};new=[]
for filename in ['结算核对结果.json','复核说明.md']:
 candidates=[p for p in Path(r'C:/Users/hengu/Downloads').glob(Path(filename).stem+'*'+Path(filename).suffix) if p.is_file() and p.stat().st_ino not in before_ids]
 assert len(candidates)==1,(filename,[str(p)for p in candidates]);p=candidates[0];original=(s/'baseline-owned-output'/filename).read_bytes();assert p.read_bytes()==original
 (s/'protected-native-downloads'/p.name).write_bytes(original);new.append({'path':str(p),'filename':p.name,'size':p.stat().st_size,'fileID':p.stat().st_ino,'source':filename})
assert len(old)==22;save('run314-new-native-downloads.json',new);save('accepted-native-downloads-final.json',old+new)
for f in read('accepted-native-downloads-final.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
facts={'status':'passed','messages':22,'completedTools':20,'actualExecutions':executions,'result':expected,'error':error,'ownedOutputFiles':8,'oldFullMessages':[53,113,46,34,4],'oldOfficeArtifacts':4,'genericTextArtifacts':2,'canonicalResources':27,'nativeDownloads':24,'newDownloads':new,'referencePDFs':3,'memoryRowsExact':30,'memory':{k:mem[k]for k in ['revision','tokenCount','status','pendingCount','droppedPendingCount']},'streams':len(audit),'businessRequestsRepeated':0,'visualReview':'personally reviewed native desktop natural short JSON, full report start/end via jump37, bounded editor, search value, expanded both and inline restoration; actual menu downloads checked against raw originals'};save('run314-final-facts.json',facts);print(json.dumps({k:v for k,v in facts.items()if k not in ['actualExecutions','newDownloads']},ensure_ascii=False))

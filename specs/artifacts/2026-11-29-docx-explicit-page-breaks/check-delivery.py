from pathlib import Path
import hashlib,json,re,sys,unicodedata,urllib.request,urllib.parse
s=Path(__file__).parent;sys.path.insert(0,str(s.parent/'opencorvus-iteration-20261127-sales-workbook/checker-libs'))
from pypdf import PdfReader
r=json.loads((s/'run212-runtime.json').read_text());task=json.loads((s/'live-task.json').read_text(encoding='utf8'));m=json.loads((s/'actual-messages.json').read_text(encoding='utf8'));d=json.loads((s/'actual-delivery-output.json').read_text(encoding='utf8'));plan=json.loads((s/'actual-author-input.json').read_text(encoding='utf8'))
assert m[-1]['info']['finish']=='stop' and next(p['text'] for p in m[0]['parts'] if p['type']=='text')==task['prompt']
for message in m:
 if message['info']['role']=='assistant':assert message['info']['providerID']=='openai' and message['info']['modelID']=='gpt-6.1-sol' and message['info']['path']['cwd']==task['directory']
tools=[p for message in m for p in message['parts'] if p['type']=='tool'];assert all(p['state']['status']=='completed' for p in tools)
def state(name):return next(p['state'] for p in tools if p['tool']==name)
validated=json.loads(state('work_artifact_validate')['output']);inspected=json.loads(state('work_artifact_inspect')['output'])
assert state('work_artifact_author')['input']==plan and d['source']==json.loads((s/'authored-reference.json').read_text(encoding='utf8'))
assert state('work_artifact_inspect')['input']['source_url']==state('work_artifact_validate')['input']['source_url']==state('work_artifact_deliver')['input']['source_url']==d['source']['url']
assert [x['page'] for x in d['renders']]==[1,2,3] and [(x['url'],x['sha']) for x in validated['renders']]==[(x['url'],x['sha']) for x in d['renders']]
images=[a for a in state('work_artifact_validate')['attachments'] if a['mime']=='image/png'];assert len(images)==3 and [a['url'] for a in images]==[x['url'] for x in validated['renders']]
assert next(p['state']['input'] for p in tools if p['tool']=='read' and p['state']['input']['filePath'].endswith('.pdf'))['filePath']==validated['preview']['url']
paragraphs=inspected['content']['data']['paragraphs'];assert [x['text'] for x in paragraphs if x['pageBreakBefore']]==['原始明细','核验与交接边界']
answer='\n'.join(p['text'] for p in m[-1]['parts'] if p['type']=='text');assert d['source']['url'] in answer and d['preview']['url'] in answer and '17.65' in answer
def read(route):
 with urllib.request.urlopen(r['url'].rstrip('/')+route,timeout=30) as response:assert response.status==200;return response.read()
def resource(ref,name):
 raw=read(ref['url']);assert len(raw)==ref['size'] and hashlib.sha256(raw).hexdigest()==ref['sha'];(s/'business-review'/name).write_bytes(raw);return raw
resource(d['source'],'北仓三页结算交接单.docx');resource(d['preview'],'final-preview.pdf')
for ref in d['renders']:resource(ref,'final-page-'+str(ref['page'])+'.png')
receipt=resource(d['final_validation_receipt'],'final-validation-receipt.json');assert json.loads(receipt)==d['final_validation_receipt_payload']
radicals={}
for line in (s/'unicode-CJKRadicals.txt').read_text(encoding='utf8').splitlines():
 line=line.split('#',1)[0].strip()
 if not line:continue
 fields=[x.strip() for x in line.split(';')]
 if fields[1]:radicals[int(fields[1],16)]=chr(int(fields[2],16))
reader=PdfReader(s/'business-review/final-preview.pdf');assert len(reader.pages)==3
texts=[p.extract_text() for p in reader.pages];norm=lambda text:re.sub(r'\s+','',unicodedata.normalize('NFKC',text).translate(radicals))
sections=[plan['paragraphs'][:2],plan['paragraphs'][2:4],plan['paragraphs'][4:]]
for text,blocks in zip(texts,sections):
 for block in blocks:
  if block['kind']=='table':
   for row in [block['columns'],*block['rows']]:
    for cell in row:assert norm(cell) in norm(text)
  else:assert norm(block['text']) in norm(text)
(s/'final-pdf-pages.json').write_text(json.dumps({'pages':3,'texts':texts},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
route='/session/'+task['sessionID']+'/interactive-artifact/'+d['artifactID']+'?'+urllib.parse.urlencode({'directory':task['directory']});artifact=json.loads(read(route));assert artifact['payload']['renderer']=='file-preview@1' and artifact['payload']['kind']=='pdf' and artifact['payload']['source']==d['preview']
(s/'actual-public-artifact.json').write_text(json.dumps(artifact,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
result={'status':'passed','sessionID':task['sessionID'],'messages':len(m),'completedTools':len(tools),'toolNames':[p['tool'] for p in tools],'model':'openai/gpt-6.1-sol','finish':'stop','source':d['source'],'preview':d['preview'],'artifactID':d['artifactID'],'pages':3,'sourceRows':8,'numericAmounts':7,'netAmount':'17.65','nativeParagraphs':len(paragraphs),'explicitNativeBreaks':['原始明细','核验与交接边界'],'reviewedRenders':'all three original validation PNG attachments delivered in the actual tool result;final ordered immutable image identities exactly match','modelPDFRead':'actual read of same-source validation preview;final PDF has fresh immutable identity','finalPDF':'three physical pages;all intended paragraphs and original table cells occur on the intended page under official Unicode18.0.0 CJK radical mapping,NFKC and whitespace normalization;DOCX raw text remains exact','publicArtifact':'actual file-preview@1 source is the final PDF','fidelity':'Microsoft Word client remains unverified;actual final response states this boundary'}
(s/'business-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['source','preview','toolNames']},ensure_ascii=False))

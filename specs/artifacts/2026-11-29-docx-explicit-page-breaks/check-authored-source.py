from pathlib import Path
import csv,hashlib,io,json,urllib.request,zipfile,xml.etree.ElementTree as E
from decimal import Decimal
s=Path(__file__).parent;r=json.loads((s/'run212-runtime.json').read_text());messages=json.loads((s/'actual-messages.json').read_text(encoding='utf8'))
parts=[p for m in messages for p in m['parts'] if p['type']=='tool' and p['tool']=='work_artifact_author' and p['state']['status']=='completed'];assert len(parts)==1
state=parts[0]['state'];plan=state['input'];source=json.loads(state['output'])['source'];assert plan['profile']=='office.document@1' and source['filename']==plan['filename']=='北仓三页结算交接单.docx'
with urllib.request.urlopen(r['url'].rstrip('/')+source['url'],timeout=30) as response:assert response.status==200;raw=response.read()
assert len(raw)==source['size'] and hashlib.sha256(raw).hexdigest()==source['sha']
out=s/'business-review';out.mkdir(exist_ok=True);(out/source['filename']).write_bytes(raw)
(s/'actual-author-input.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'authored-reference.json').write_text(json.dumps(source,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
n={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'};w='{'+n['w']+'}'
def text(p):
 return ''.join((x.text or '') if x.tag==w+'t' else '\n' if x.tag==w+'br' else '\t' if x.tag==w+'tab' else '' for x in p.iter())
with zipfile.ZipFile(io.BytesIO(raw)) as z:root=E.fromstring(z.read('word/document.xml'))
actual=[];pagination=[]
for block in root.find('w:body',n):
 if block.tag==w+'p':
  flag=block.find('w:pPr/w:pageBreakBefore',n);value=flag is not None and flag.get(w+'val','true').lower() in ['true','1','on']
  actual.append({'kind':'text','text':text(block)});pagination.append({'block':len(actual),'text':text(block),'pageBreakBefore':value})
 elif block.tag==w+'tbl':
  rows=[['\n'.join(text(p) for p in c.findall('w:p',n)) for c in row.findall('w:tc',n)] for row in block.findall('w:tr',n)]
  actual.append({'kind':'table','columns':rows[0],'rows':rows[1:]})
expected=[{'kind':'table','columns':p['columns'],'rows':p['rows']} if p['kind']=='table' else {'kind':'text','text':p['text'].replace('\r\n','\n').replace('\r','\n')} for p in plan['paragraphs']]
assert actual==expected
assert [(x['text'],x['pageBreakBefore']) for x in pagination if x['pageBreakBefore']]==[('原始明细',True),('核验与交接边界',True)]
rows=list(csv.DictReader((s/'business-inputs/north/settlement-status.csv').read_text(encoding='utf8').splitlines()));table=next(p for p in actual if p['kind']=='table')
assert table['columns']==list(rows[0]) and table['rows']==[[row[k] for k in table['columns']] for row in rows]
values=[Decimal(row['金额']) for row in rows if row['金额']];assert len(rows)==8 and len(values)==7 and sum(values)==Decimal('17.65')
result={'status':'passed','source':source,'originalRows':8,'numericAmounts':7,'netAmount':'17.65','nativeOrderedBlocks':len(actual),'nativeTable':'all original rows/columns/cells exact;blank and zero retained','nativePageBreaks':pagination,'originalWordXML':'all ordered original authored text and table cells exact','scope':'real immutable authored source;final preview/delivery still verified separately'}
(s/'authored-source-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['nativePageBreaks','source']},ensure_ascii=False))

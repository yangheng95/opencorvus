from pathlib import Path
from decimal import Decimal
import csv,io,json,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent;r=json.loads((s/'run179-runtime.json').read_text());task=json.loads((s/'candidate-task.json').read_text(encoding='utf8'));query='?'+urllib.parse.urlencode({'directory':task['directory']})
def get(route,binary=False):
 with urllib.request.urlopen(r['url']+route.lstrip('/')+query,timeout=30) as response:return response.read() if binary else json.load(response)
m=get('session/'+task['sessionID']+'/message');assert m[-1]['info']['finish']=='stop';tools=[p for x in m for p in x['parts'] if p['type']=='tool'];deliveries=[p for p in tools if p['tool']=='work_artifact_deliver' and p['state']['status']=='completed'];assert len(deliveries)==1
out=json.loads(deliveries[0]['state']['output']);assert out['source']['filename']=='北仓结算交接单.docx' and len(out['renders'])==1
art=get('session/'+task['sessionID']+'/interactive-artifact/'+out['artifactID']);(s/'candidate-artifact.json').write_text(json.dumps(art,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
for ref in [out['source'],out['preview'],*out['renders']]:
 raw=get(ref['url'],True);assert len(raw)==ref['size'];(s/ref['filename']).write_bytes(raw)
download=Path('C:/Users/hengu/Downloads/北仓结算交接单.docx');assert download.read_bytes()==(s/out['source']['filename']).read_bytes();(s/'candidate-browser-downloaded.docx').write_bytes(download.read_bytes())
(s/'candidate-browser-download.json').write_text(json.dumps({'status':'passed','method':'actual native desktop menu click, downloaded artifact read from its exact path','path':str(download),'bytes':download.stat().st_size,'equalsCanonicalSource':True,'toolingIncident':'download event listener timed out and detached original tab; new owned tab543 completed native click; chrome downloads URL rejected, no bypass'},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
rows=list(csv.DictReader(io.StringIO((s/'business-inputs/north/settlement-review.csv').read_text(encoding='utf8'))));groups={}
for row in rows:
 e=groups.setdefault(row['类型'],{'count':0,'amount':Decimal(0)});e['count']+=1;e['amount']+=Decimal(row['金额'])
ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
with zipfile.ZipFile(s/out['source']['filename']) as z:doc=ET.fromstring(z.read('word/document.xml'))
tables=doc.findall('./w:body/w:tbl',ns);assert len(tables)==2
native=[]
for table in tables:
 tr=table.findall('w:tr',ns);assert tr[0].find('w:trPr/w:tblHeader',ns) is not None
 values=[]
 for row in tr:
  assert row.find('w:trPr/w:cantSplit',ns) is not None
  values.append([''.join(cell.itertext()) for cell in row.findall('w:tc',ns)])
 native.append(values)
expectedDetail=[['订单编号','类型','金额']]+[[row['记录编号'],row['类型'],f"{Decimal(row['金额']):.2f}"] for row in rows]
expectedSummary=[['类型','记录数','带符号净额']]+[[name,str(v['count']),f"{v['amount']:.2f}"] for name,v in groups.items()]+[['总计',str(len(rows)),f"{sum((Decimal(row['金额']) for row in rows),Decimal(0)):.2f}"]]
assert native==[expectedDetail,expectedSummary],native
inspection=json.loads(next(p for p in tools if p['tool']=='work_artifact_inspect')['state']['output'])
assert [t['rows'][0]['cells'] for t in inspection['content']['data']['tables']]==[expectedDetail[0],expectedSummary[0]]
declarations=json.loads((s/'run179-document-declarations.json').read_text());assert len(declarations)>0
for request in declarations:
 assert request['model']=='gpt-6.1-sol' and request['streaming'] is True and len(request['declarations'])==1
 schema=request['declarations'][0]['schema'];items=schema['properties']['paragraphs']['items']['oneOf'];assert len(items)==2 and items[1]['properties']['kind']['const']=='table'
reference=next(p for p in tools if p['tool']=='skill' and p['state']['input'].get('file')=='references/office-document.md')
(s/'actual-office-reference.txt').write_text(reference['state']['output'],encoding='utf8')
result={'status':'passed','sessionID':task['sessionID'],'artifactID':out['artifactID'],'finish':'stop','messageCount':len(m),'source':out['source'],'renders':out['renders'],'preview':out['preview'],'rowCount':len(rows),'net':'17.65','groups':{k:{'count':v['count'],'amount':f"{v['amount']:.2f}"} for k,v in groups.items()},'nativeTables':native,'schemaRequests':len(declarations),'authorAttempts':sum(p['tool']=='work_artifact_author' for p in tools),'scope':'Actual native DOCX cells/header/keepTogether, public artifact and source bytes; separate native desktop visual review.'}
(s/'candidate-delivery-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['nativeTables','renders','preview']},ensure_ascii=False))

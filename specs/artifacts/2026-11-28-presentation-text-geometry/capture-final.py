from pathlib import Path
from decimal import Decimal
import csv,io,json,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent;r=json.loads((s/'run176-runtime.json').read_text());task=json.loads((s/'final-task.json').read_text(encoding='utf8'));query='?'+urllib.parse.urlencode({'directory':task['directory']})
def get(route,binary=False):
 with urllib.request.urlopen(r['url']+route.lstrip('/')+query,timeout=30) as response:return response.read() if binary else json.load(response)
m=get('session/'+task['sessionID']+'/message');assert m[-1]['info']['finish']=='stop';tools=[p for x in m for p in x['parts'] if p['type']=='tool'];deliveries=[p for p in tools if p['tool']=='work_artifact_deliver' and p['state']['status']=='completed'];assert len(deliveries)==1
out=json.loads(deliveries[0]['state']['output']);assert out['source']['filename']=='北仓结算复核单.pptx' and len(out['renders'])==1
art=get('session/'+task['sessionID']+'/interactive-artifact/'+out['artifactID']);assert art['payload']['renderer']=='presentation@1' and len(art['payload']['slides'])==1
(s/'final-artifact.json').write_text(json.dumps(art,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
for ref in [out['source'],*out['renders']]:
 raw=get(ref['url'],True);assert len(raw)==ref['size'];(s/('final-'+ref['filename'] if ref['filename'].endswith('.png') else ref['filename'])).write_bytes(raw)
rows=list(csv.DictReader(io.StringIO((s/'business-inputs/north/settlement-review.csv').read_text(encoding='utf8'))));groups={}
for row in rows:
 e=groups.setdefault(row['类型'],{'count':0,'amount':Decimal(0)});e['count']+=1;e['amount']+=Decimal(row['金额'])
with zipfile.ZipFile(s/out['source']['filename']) as z:
 slides=[n for n in z.namelist() if n.startswith('ppt/slides/slide') and n.endswith('.xml')];assert len(slides)==1
 texts=[n.text or '' for n in ET.fromstring(z.read(slides[0])).findall('.//{http://schemas.openxmlformats.org/drawingml/2006/main}t')]
joined='\n'.join(texts).replace('\u2212','-')
for row in rows:
 for key,value in row.items():assert value.replace('\u2212','-') in joined,(key,row)
assert sum((Decimal(row['金额']) for row in rows),Decimal(0))==Decimal('17.65')
for amount in ['23.65','-6.00','0.00','17.65']:assert amount in joined,amount
result={'status':'passed','sessionID':task['sessionID'],'artifactID':out['artifactID'],'finish':'stop','messageCount':len(m),'source':out['source'],'renders':out['renders'],'rowCount':len(rows),'net':'17.65','groups':{k:{'count':v['count'],'amount':str(v['amount'])} for k,v in groups.items()},'nativeTexts':texts,'scope':'Real final business/source/public payload; native UI personally reviewed separately.'}
(s/'final-delivery-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['nativeTexts','renders']},ensure_ascii=False))

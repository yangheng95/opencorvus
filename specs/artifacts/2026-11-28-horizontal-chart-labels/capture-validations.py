from pathlib import Path
import json,urllib.request,urllib.parse,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent;r=json.loads((s/'run180-runtime.json').read_text());t=json.loads((s/'live-task.json').read_text(encoding='utf8'));q='?'+urllib.parse.urlencode({'directory':t['directory']})
def get(route,binary=False):
 with urllib.request.urlopen(r['url']+route.lstrip('/')+q,timeout=30) as response:return response.read() if binary else json.load(response)
m=get('session/'+t['sessionID']+'/message');(s/'live-messages.json').write_text(json.dumps(m,ensure_ascii=False,indent=2)+'\n',encoding='utf8');parts=[p for x in m for p in x['parts'] if p['type']=='tool'];facts=[]
for i,p in enumerate([p for p in parts if p['tool']=='work_artifact_validate' and p['state']['status']=='completed'],1):
 out=json.loads(p['state']['output']);d=s/f'validation-{i}';d.mkdir(exist_ok=True)
 (d/'validation.json').write_text(json.dumps(out,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
 for ref in [out['source'],*out['renders']]:
  raw=get(ref['url'],True);assert len(raw)==ref['size'];(d/ref['filename']).write_bytes(raw)
 with zipfile.ZipFile(d/out['source']['filename']) as z:
  chartNames=[n for n in z.namelist() if n.endswith('.xml') and '/charts/chart' in n]
  charts=[]
  for n in chartNames:
   raw=z.read(n);(d/Path(n).name).write_bytes(raw);root=ET.fromstring(raw);ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'}
   charts.append({'part':n,'categories':[x.text for x in root.findall('.//c:cat//c:v',ns)],'values':[x.text for x in root.findall('.//c:val//c:v',ns)],'direction':[x.get('val') for x in root.findall('.//c:barDir',ns)]})
 source=out['source']['url'];author=next(a for a in parts if a['tool']=='work_artifact_author' and a['state']['status']=='completed' and json.loads(a['state']['output'])['source']['url']==source)
 (d/'actual-author-input.json').write_text(json.dumps(author['state']['input'],ensure_ascii=False,indent=2)+'\n',encoding='utf8')
 facts.append({'validation':i,'source':out['source'],'issues':out['issues'],'charts':charts,'renders':out['renders']})
(s/'validation-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'validations':len(facts),'charts':[x['charts'] for x in facts]},ensure_ascii=False))

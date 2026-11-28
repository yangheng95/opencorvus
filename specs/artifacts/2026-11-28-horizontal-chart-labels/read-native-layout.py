from pathlib import Path
from html.parser import HTMLParser
import json,xml.etree.ElementTree as ET,zipfile
s=Path(__file__).parent
class P(HTMLParser):
 def __init__(self):super().__init__();self.text=None;self.items=[];self.svg=[]
 def handle_starttag(self,tag,attrs):
  if tag=='svg':self.svg.append(dict(attrs))
  if tag=='text':self.text={'attributes':dict(attrs),'text':''}
 def handle_data(self,data):
  if self.text is not None:self.text['text']+=data
 def handle_endtag(self,tag):
  if tag=='text' and self.text is not None:self.items.append(self.text);self.text=None
facts={}
for phase in ['before','after']:
 p=P();p.feed((s/'native-layout-probe'/f'{phase}.html').read_text(encoding='utf8'))
 facts[phase]={'svg':p.svg,'categories':[x for x in p.items if x['text'] in ['普通订单','退款','免费样品']]}
assert len(facts['before']['categories'])==len(facts['after']['categories'])==3
assert facts['before']['categories'][0]['attributes']['x']==facts['after']['categories'][0]['attributes']['x']
with zipfile.ZipFile(s/'native-layout-probe/probe.pptx') as z:
 n=next(n for n in z.namelist() if n.endswith('charts/chart1.xml'));root=ET.fromstring(z.read(n));ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'}
 facts['nativeManualLayout']={n.tag.split('}')[-1]:n.get('val') for n in root.findall('.//c:plotArea/c:layout/c:manualLayout/*',ns)}
assert facts['nativeManualLayout']['x']=='0.2'
facts['conclusion']='Native manual layout x is written to the true chart, yet horizontal category label x remains identical. Renderer internally replaces marginLeft with 5.'
(s/'native-layout-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(facts,ensure_ascii=False))

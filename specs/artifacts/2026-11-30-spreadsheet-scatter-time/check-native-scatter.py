from pathlib import Path
import json,zipfile,xml.etree.ElementTree as ET
s=Path(__file__).parent;cases=[]
ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'}
for name,style,size in [('native-scatter','lineMarker',7051),('native-scatter-marker','marker',7073)]:
 source=s/(name+'-probe')/(name+'.xlsx');assert source.stat().st_size==size
 with zipfile.ZipFile(source)as z:
  chart=ET.fromstring(z.read('xl/drawings/charts/chart1.xml'));native=chart.find('.//c:scatterChart',ns);assert native is not None
  assert native.find('c:scatterStyle',ns).attrib['val']==style
  assert len(chart.findall('.//c:valAx',ns))==2
  series=native.find('c:ser',ns);x=series.find('c:xVal/c:numRef',ns);y=series.find('c:yVal/c:numRef',ns)
  assert x.find('c:f',ns).text=='事件顺序!$A$2:$A$5';assert y.find('c:f',ns).text=='事件顺序!$B$2:$B$5'
  xv=[float(p.text)for p in x.findall('c:numCache/c:pt/c:v',ns)];yv=[float(p.text)for p in y.findall('c:numCache/c:pt/c:v',ns)]
  assert xv==[0,.5,7,17.5]and yv==[-2.5,8,0,12.5]
 data=json.loads((s/(name+'-chart.json')).read_text(encoding='utf8'))['data']['results'][0]
 assert data['format']['categories']=='0,0.5,7,17.5'and data['format']['scatterStyle']==style
 assert data['children'][0]['format']['x']=='0,0.5,7,17.5'
 cases.append({'sourceBytes':size,'nativeStyle':style,'xValues':xv,'yValues':yv,'axes':'two native value axes','xReference':'事件顺序!$A$2:$A$5','yReference':'事件顺序!$B$2:$B$5','nativeReadback':'exact type/style/series/values/refs','render':json.loads((s/(name+'-render.json')).read_text(encoding='utf8')),'visual':'personally viewed full1071x565 actualPNG; marker case four unequally spaced points and source table complete'})
facts={'status':'passed','commandsPerCase':7,'originalHandles':{'numeric':{'exec':46164,'join':'0dfbbe','exit':0},'marker':{'exec':80041,'join':'b10c2e','exit':0}},'cases':cases}
(s/'native-scatter-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','cases':2,'nativeSourceBytes':[7051,7073],'coordinates':[[0,.5,7,17.5],[-2.5,8,0,12.5]],'markerAxes':2}))

from pathlib import Path
import json,zipfile,xml.etree.ElementTree as E,collections
s=Path(__file__).parent;ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'};w='{'+ns['w']+'}';facts=[]
for label,name,expected in [('original','native-list-probe/native-list.docx',{'1':4,'2':2,'3':2}),('inserted','native-list-insert/native-list-insert.docx',{'1':5,'2':2,'3':2,'4':2})]:
 p=s/name
 with zipfile.ZipFile(p)as z:
  doc=E.fromstring(z.read('word/document.xml'));num=E.fromstring(z.read('word/numbering.xml'))
  abstract={n.attrib[w+'abstractNumId']:n for n in num.findall('w:abstractNum',ns)}
  definitions={}
  for n in num.findall('w:num',ns):
   i=n.attrib[w+'numId'];a=n.find('w:abstractNumId',ns).attrib[w+'val'];l=abstract[a].find('w:lvl',ns);definitions[i]={'format':l.find('w:numFmt',ns).attrib[w+'val'],'start':int(l.find('w:start',ns).attrib[w+'val'])}
  items=[]
  for p0 in doc.findall('w:body/w:p',ns):
   prop=p0.find('w:pPr/w:numPr',ns)
   if prop is not None:
    i=prop.find('w:numId',ns).attrib[w+'val'];level=prop.find('w:ilvl',ns).attrib[w+'val'];assert level=='0';assert definitions[i]['start']==1
    items.append({'numId':i,'level':level,'text':''.join(t.text or ''for t in p0.findall('.//w:t',ns))})
  counts=dict(collections.Counter(x['numId']for x in items));assert counts==expected
  for i in counts:assert definitions[i]['format']==('decimal'if i in ['1','2']else'bullet')
  facts.append({'label':label,'bytes':p.stat().st_size,'groups':counts,'definitions':definitions,'items':items})
assert (s/'native-list-probe/native-list.docx').stat().st_size==6400
(s/'native-list-source-facts.json').write_text(json.dumps({'status':'passed','sources':facts},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps({'status':'passed','sources':[{k:v for k,v in f.items()if k!='items'}for f in facts]}))

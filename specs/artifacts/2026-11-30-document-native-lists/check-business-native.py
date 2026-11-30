from pathlib import Path
import json,zipfile,xml.etree.ElementTree as E,collections,re
s=Path(__file__).parent;label='run327'
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
m=read(label+'-messages-private.json');tools=[p for x in m[108:]for p in x['parts']if p['type']=='tool'];delivery=json.loads(next(p['state']['output']for p in reversed(tools)if p['tool']=='work_artifact_deliver'));author=next(p for p in reversed(tools)if p['tool']=='work_artifact_author'and json.loads(p['state']['output'])['source']['url']==delivery['source']['url']);plan=author['state']['input'];inspection=json.loads(next(p['state']['output']for p in reversed(tools)if p['tool']=='work_artifact_inspect'));body=inspection['content']['data'];ns={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'};w='{'+ns['w']+'}';source=s/'protected-canonical-resources'/delivery['source']['url'].rsplit('/',1)[1]
normalize=lambda text:text.replace('\r\n','\n').replace('\r','\n').replace('\v','\n')
expected=[]
for index,block in enumerate(plan['paragraphs']):
 if block['kind']=='table':expected.append({'type':'table'});continue
 if block['kind']=='list':
  for item in block['items']:expected.append({'type':'paragraph','text':normalize(item),'group':index,'listType':block['list_type']})
 else:expected.append({'type':'paragraph','text':normalize(block['text'])})
assert len(expected)==len(body['elements'])<=60
raw_by_path={p['path']:p for p in body['paragraphs']};groups={};facts=[]
for block,element in zip(expected,body['elements']):
 assert element['type']==block['type']
 if block['type']=='table':continue
 actual=raw_by_path[element['path']];assert actual['text']==block['text']
 if 'group'in block:
  number=actual['numbering'];expected_format,style=('decimal','ordered')if block['listType']=='numbered'else('bullet','bullet');assert (number['level'],number['format'],number['style'],number['start'])==('0',expected_format,style,1)
  group=groups.setdefault(block['group'],{'id':number['numId'],'type':block['listType'],'texts':[]});assert group['id']==number['numId'];group['texts'].append(block['text'])
assert len({x['id']for x in groups.values()})==len(groups)
assert sum(x['type']=='numbered'for x in groups.values())==2
with zipfile.ZipFile(source)as archive:
 doc=E.fromstring(archive.read('word/document.xml'));numbering=E.fromstring(archive.read('word/numbering.xml'));abstract={a.attrib[w+'abstractNumId']:a for a in numbering.findall('w:abstractNum',ns)};definitions={}
 for num in numbering.findall('w:num',ns):
  key=num.attrib[w+'numId'];level=abstract[num.find('w:abstractNumId',ns).attrib[w+'val']].find('w:lvl',ns);definitions[key]={'start':int(level.find('w:start',ns).attrib[w+'val']),'format':level.find('w:numFmt',ns).attrib[w+'val']}
 def literal(p):
  values=[]
  for el in p.iter():
   if el.tag==w+'t':values.append(el.text or'')
   elif el.tag==w+'br':values.append('\n')
   elif el.tag==w+'tab':values.append('\t')
  return ''.join(values)
 actual_groups={}
 for p in doc.findall('w:body/w:p',ns):
  props=p.find('w:pPr/w:numPr',ns)
  if props is not None:
   key=props.find('w:numId',ns).attrib[w+'val'];assert props.find('w:ilvl',ns).attrib[w+'val']=='0';actual_groups.setdefault(key,[]).append(literal(p))
 assert actual_groups=={g['id']:g['texts']for g in groups.values()}
 for group in groups.values():assert definitions[group['id']]=={'start':1,'format':'decimal'if group['type']=='numbered'else'bullet'}
 paragraphs=[p for p in body['paragraphs']if p.get('numbering')]
 for group in groups.values():
  actual=[e['text']for e in body['elements']if e['type']=='paragraph'and raw_by_path[e['path']].get('numbering',{}).get('numId')==group['id']]
  prefixes=[str(i)+'. 'for i in range(1,len(actual)+1)]if group['type']=='numbered'else['• ']*len(actual)
  assert[normalize(x)for x in actual]==[p+t for p,t in zip(prefixes,group['texts'])]
facts={'status':'passed','sourceBytes':source.stat().st_size,'actualBlocks':len(expected),'groups':list(groups.values()),'definitions':definitions,'sourceXml':'actual native numPr and numbering definitions equal complete typed groups and source text','readback':'actual original paragraphs and generated display labels exact'};(s/'run327-native-list-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print({'status':'passed','sourceBytes':source.stat().st_size,'actualBlocks':len(expected),'groups':[(g['type'],g['id'],len(g['texts']))for g in groups.values()]})

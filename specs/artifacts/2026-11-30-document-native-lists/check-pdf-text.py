from pathlib import Path
import json,pymupdf,re,unicodedata
s=Path(__file__).parent;facts=[]
normalize=lambda v:re.sub(r'\s','',unicodedata.normalize('NFKC',v))
for label in ['run326','run327']:
 d=json.loads((s/(label+'-delivery-private.json')).read_text(encoding='utf8'));i=json.loads((s/(label+'-native-readback.json')).read_text(encoding='utf8'))['content']['data'];tables=iter(i['tables']);paragraphs={p['path']:p for p in i['paragraphs']};expected=[]
 for el in i['elements']:
  if el['type']=='paragraph':
   raw=paragraphs[el['path']];expected.append(raw['text']if raw.get('numbering',{}).get('style')=='bullet'else el['text'])
  else:expected.extend(cell for row in next(tables)['rows']for cell in row['cells'])
 doc=pymupdf.open(s/'protected-canonical-resources'/d['preview']['url'].rsplit('/',1)[1]);actual=''.join(p.get_text()for p in doc);wanted=''.join(expected);a=normalize(actual);b=normalize(wanted)
 if a!=b:
  k=next((n for n,(x,y)in enumerate(zip(a,b))if x!=y),min(len(a),len(b)));print({'label':label,'actualLength':len(a),'expectedLength':len(b),'firstDifference':k,'actual':a[max(0,k-30):k+80],'expected':b[max(0,k-30):k+80]});raise AssertionError('native PDF text differs')
 facts.append({'label':label,'pages':len(doc),'completeNormalizedCharacters':len(a),'identity':'all source paragraph display text and every table cell in exact native order'})
(s/'complete-pdf-text-facts.json').write_text(json.dumps({'status':'passed','documents':facts},ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(facts)

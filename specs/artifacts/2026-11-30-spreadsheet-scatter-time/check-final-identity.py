from pathlib import Path
import json,pymupdf
s=Path(__file__).parent
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
a=read('run324-delivery-private.json');b=read('run325-delivery-private.json');assert a['source']==b['source']and a['renders']==b['renders']
assert read('run324-native-readback.json')['content']==read('run325-native-readback.json')['content']
before=pymupdf.open(s/'protected-canonical-resources'/a['preview']['url'].rsplit('/',1)[1]);after=pymupdf.open(s/'protected-canonical-resources'/b['preview']['url'].rsplit('/',1)[1]);assert len(before)==len(after)==4
for x,y in zip(before,after):assert x.rect==y.rect and ''.join(x.get_text().split())==''.join(y.get_text().split())
facts={'status':'passed','sourceBytes':b['source']['size'],'previewBytes':b['preview']['size'],'sourceIdentity':'same immutable source reference and exact original bytes','actualNativeReadback':'complete content exactly matches324','canonicalPNGIdentity':'all4 exact same references/bytes','actualPDF':'all4 complete normalized text and exact physical rectangles match324; newly produced PDF immutable identity retained','schema':'work-artifact-office@19','renderer':'xlsx-layout@3'}
(s/'run325-same-source-preview-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(facts,ensure_ascii=False))

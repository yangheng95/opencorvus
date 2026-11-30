from pathlib import Path
import json
s=Path(__file__).parent;d=json.loads((s/'run327-delivery-private.json').read_text(encoding='utf8'));downloads=json.loads((s/'accepted-native-downloads.json').read_text(encoding='utf8'));new=[]
for f in downloads:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for ref in [d['source'],d['preview']]:
 raw=(s/'protected-canonical-resources'/ref['url'].rsplit('/',1)[1]).read_bytes();base=Path(ref['filename']);known={f['path']for f in downloads};candidates=[p for p in (Path.home()/'Downloads').glob(base.stem+'*'+base.suffix)if p.is_file()and str(p)not in known and p.read_bytes()==raw];assert len(candidates)==1,(ref['filename'],len(candidates));p=candidates[0];(s/'protected-native-downloads'/p.name).write_bytes(p.read_bytes());entry={'filename':p.name,'path':str(p),'bytes':len(raw),'referenceUrl':ref['url']};downloads.append(entry);new.append(entry)
(s/'accepted-native-downloads-final.json').write_text(json.dumps(downloads,ensure_ascii=False,indent=2)+'\n',encoding='utf8');facts={'status':'passed','files':new,'totalProtected':len(downloads),'identity':'actual clicked browser files byte-identical with immutable original source and original PDF'};(s/'run329-download-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(facts)

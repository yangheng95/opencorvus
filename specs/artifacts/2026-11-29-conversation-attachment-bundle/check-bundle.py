from pathlib import Path,PurePosixPath
import json,zipfile,urllib.request,urllib.parse,hashlib,sys
s=Path(__file__).parent
label=sys.argv[1];offline='--offline' in sys.argv
r=json.loads((s/(label+'-runtime.json')).read_text(encoding='utf8'))
graph=json.loads((s/'bundle-graph.json').read_text(encoding='utf8'))
z=zipfile.ZipFile(s/'conversation-actual.zip')
assert z.testzip() is None
names=z.namelist();assert len(names)==len(set(n.casefold() for n in names))
for name in names:
 p=PurePosixPath(name);assert not p.is_absolute() and '..' not in p.parts and '\\' not in name
manifest=json.loads(z.read('attachments.json'));files=manifest['files']
assert manifest['schemaVersion']==1 and manifest['sessionID']==graph['sessionID']
assert [f['url'] for f in files]==graph['selected']
assert names==['conversation.md','conversation.json','attachments.json']+[f['path'] for f in files]
snapshot=json.loads(z.read('conversation.json'))
assert snapshot==json.loads((s/'canonical-export.json').read_text(encoding='utf8'))
assert z.read('conversation.md')==(s/'bundle-conversation.md').read_bytes()
assert len(graph['links'])==len(graph['expectedReferences'])
for link,url in zip(graph['links'],graph['expectedReferences'],strict=True):
 member=urllib.parse.unquote(link['href']);assert member==next(f['path'] for f in files if f['url']==url),link
references=[]
for f in files:
 data=z.read(f['path']);assert len(data)==f['size']
 assert hashlib.sha256(data).hexdigest()==f['sha']
 if not offline:
  with urllib.request.urlopen(r['url'].rstrip('/')+f['url']+'/reference',timeout=30) as response:reference=json.load(response)
  assert reference=={k:v for k,v in f.items() if k!='path'}
  with urllib.request.urlopen(r['url'].rstrip('/')+f['url'],timeout=30) as response:assert response.status==200 and response.read()==data
  (s/('resource-'+str(files.index(f)+1)+Path(f['path']).suffix)).write_bytes(data)
 references.append({'filename':f['filename'],'bytes':len(data),'path':f['path'],'publishedContentIdentity':'verified','exactHTTPOriginal':not offline})
source=next(f for f in files if f['url']==graph['source']['url'])
old=Path(r'C:\Users\hengu\AppData\Local\Temp\opencorvus-iteration-20261129-conditional-spreadsheet-totals\business-review')/source['filename']
assert z.read(source['path'])==old.read_bytes()
preview=next(f for f in files if f['url']==graph['finalPublishedPreview']['url']);assert preview['size']==118175
image=next(f for f in files if f['mime']=='image/png');assert any(render['url']==image['url'] for render in graph['finalPublishedRenders'])
upload=next(f for f in files if f['mime']=='text/csv');assert z.read(upload['path'])==(s/'e2e-inputs'/'北仓 #1 [复核]+.csv').read_bytes()
result={'status':'passed','label':label,'mode':'offline after service retirement' if offline else 'live exact HTTP originals','zipBytes':(s/'conversation-actual.zip').stat().st_size,'members':len(names),'crc':'valid','sessionID':graph['sessionID'],'messages':len(snapshot['messages']),'relativeReferences':len(graph['links']),'uniqueAttachments':len(files),'originalRecords':graph['rawRecords'],'originalWorkbookBytes':source['size'],'finalPublishedPDFBytes':preview['size'],'files':references,'fileChooser':'unverified: browser extension restriction'}
(s/('bundle-offline-facts.json' if offline else 'bundle-facts.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(result,ensure_ascii=False))

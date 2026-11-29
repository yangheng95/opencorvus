from pathlib import Path
import json,urllib.request,urllib.parse,shutil,re
s=Path(r'C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-markdown-stored-image-display');r=json.loads((s/'run291-runtime.json').read_text());base=json.loads((s/'baseline-task-facts.json').read_text());ref=base['source'];n=json.loads((s/'business-north.json').read_text());query=urllib.parse.urlencode({'directory':n['directory']})
with urllib.request.urlopen(r['url']+'session/ses_hrSCxXIl4Q7mlmra3Lqe/message?'+query)as q:current=json.load(q)
assert current==json.loads((s/'run290-messages-private.json').read_text())and len(current)==99
with urllib.request.urlopen(r['url']+'session/ses_hrSCxXIl4Q7mlmra3Lqe/interactive-artifact/art_g0VcNvWY600C7ZrLt1RZ?'+query)as q:artifact=json.load(q)
assert artifact['payload']['source']==ref
for suffix,old in [('',s/'run290-original.svg'),('?variant=image-display',s/'run290-safe-display.webp')]:
 with urllib.request.urlopen(r['url'].rstrip('/')+ref['url']+suffix)as q:assert q.read()==old.read_bytes()and q.status==200
p=Path('C:/Users/hengu/Downloads/北仓核对流程 (2).svg');assert p.read_bytes()==(s/'run290-original.svg').read_bytes();shutil.copyfile(p,s/'run291-native-downloaded.svg');shutil.copyfile(p,s/'protected-native-downloads'/p.name)
retained=json.loads((s/'retained-native-downloads.json').read_text());entry={'path':str(p),'filename':p.name,'bytes':p.stat().st_size};retained.append(entry)
for f in retained:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
(s/'retained-native-downloads.json').write_text(json.dumps(retained,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
outputs=json.loads((s/'retained-output-files.json').read_text())
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
f={'status':'passed','messages':99,'baselineMessages':'exact complete objects','newCandidateBusinessRequests':0,'source':ref,'artifactID':artifact['id'],'originalBytes':8800,'safeDisplayBytes':213656,'nativeDownload':entry,'nativeOriginalBytes':'exact','oldProjectDeliverables':4,'oldNativeDownloads':7,'screenshots':'six native screenshots personally reviewed; restored body image, readable upper/lower image viewer and return focus; original SVG preserved'};(s/'candidate-acceptance.json').write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
with urllib.request.urlopen(r['uiURL'])as q:html=q.read().decode()
asset=re.search(r'<script[^>]+src="([^"]+)"',html)[1];url=urllib.parse.urljoin(r['uiURL'],asset)
with urllib.request.urlopen(url)as q:served=q.read()
build=Path('D:/myhexin-local/opencorvus/packages/overlay/dist-vite')/asset.removeprefix('./');assert served==build.read_bytes();servedFacts={'status':'passed','asset':asset,'bytes':len(served),'servedBuild':'exact Node.js build bytes','url':url};(s/'served-ui-facts.json').write_text(json.dumps(servedFacts,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','messages':99,'originalBytes':8800,'safeDisplayBytes':213656,'nativeDownload':p.name,'protectedProjectFiles':4,'protectedNativeDownloads':8,'servedUiBytes':len(served)},ensure_ascii=False))

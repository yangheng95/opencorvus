from pathlib import Path
import json,urllib.request,urllib.parse,shutil
s=Path(r'C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-markdown-stored-image-display');r=json.loads((s/'run290-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());ref=json.loads((s/'previous-baseline-task-facts.json').read_text())['publishedArtifact']['content']['source']
with urllib.request.urlopen(r['url']+'session/ses_hrSCxXIl4Q7mlmra3Lqe/message?'+urllib.parse.urlencode({'directory':n['directory']}))as q:m=json.load(q)
old=json.loads((s/'previous-run288-messages-private.json').read_text());assert m[:97]==old and len(m)==99 and m[-1]['info']['finish']=='stop';assert m[-2]['info']['role']=='user'
parts=m[-1]['parts'];answer='\n'.join(p['text']for p in parts if p['type']=='text');assert ']('+ref['url']+')'in answer
assert [p['type']for p in parts].count('tool')==0
(s/'run290-messages-private.json').write_text(json.dumps(m,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run290-final-answer.md').write_text(answer+'\n',encoding='utf8')
http={}
for key,suffix in [('reference','/reference'),('original',''),('display','?variant=image-display')]:
 with urllib.request.urlopen(r['url'].rstrip('/')+ref['url']+suffix)as q:data=q.read();h={k.lower():v for k,v in q.headers.items()};http[key]={'status':q.status,'headers':h,'bytes':len(data)}
 if key=='reference':assert json.loads(data)==ref
 elif key=='original':assert data==(s/'previous-run288-original.svg').read_bytes();(s/'run290-original.svg').write_bytes(data)
 else:assert data==(s/'previous-run289-safe-display.webp').read_bytes();(s/'run290-safe-display.webp').write_bytes(data)
d=Path(r'C:/Users/hengu/Downloads/22ba9c9a-ffb8-4d60-9317-0271c1eae5f1');assert d.read_bytes()==(s/'run290-original.svg').read_bytes();shutil.copyfile(d,s/'run290-native-random-name.svg')
retained=json.loads((s/'protected-native-downloads.json').read_text());entry={'path':str(d),'filename':d.name,'bytes':d.stat().st_size};retained.append(entry);shutil.copyfile(d,s/'protected-native-downloads'/d.name);(s/'retained-native-downloads.json').write_text(json.dumps(retained,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
f={'status':'reproduced','initialMessages':97,'messages':99,'oldMessages':'exact full objects','finish':'stop','newTools':0,'source':ref,'finalAnswer':answer,'http':http,'nativeDownload':entry,'nativeDownloadBytes':'exact SVG original','observed':'inline broken image; expanded image loads; original download has random filename'};(s/'baseline-task-facts.json').write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:f[k]for k in ['status','messages','newTools','observed','nativeDownloadBytes']},ensure_ascii=False))

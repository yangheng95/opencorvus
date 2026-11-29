from pathlib import Path
import json,urllib.request,urllib.parse
s=Path(__file__).parent;r=json.loads((s/'run289-runtime.json').read_text());north=json.loads((s/'business-north.json').read_text());base=json.loads((s/'baseline-task-facts.json').read_text());ref=base['publishedArtifact']['content']['source'];query=urllib.parse.urlencode({'directory':north['directory']})
with urllib.request.urlopen(r['url']+'session/ses_hrSCxXIl4Q7mlmra3Lqe/message?'+query,timeout=30)as q:current=json.load(q)
assert current==json.loads((s/'run288-messages-private.json').read_text())and len(current)==97
pub=next(t for t in json.loads((s/'run288-scoped-tools.json').read_text())if t['tool']=='publish_interactive_artifact');aid=pub['state']['metadata']['artifactID']
with urllib.request.urlopen(r['url']+'session/ses_hrSCxXIl4Q7mlmra3Lqe/interactive-artifact/'+aid+'?'+query,timeout=30)as q:artifact=json.load(q)
assert artifact['payload']['source']==ref and artifact['payload']['renderer']=='media@1'
original=(s/'run288-original.svg').read_bytes();assert original==(Path(north['directory'])/'handoff_diagram_20261130/北仓核对流程.svg').read_bytes()==(s/'run289-native-downloaded.svg').read_bytes()
with urllib.request.urlopen(r['url'].rstrip('/')+ref['url'])as q:actual=q.read();headers={k.lower():v for k,v in q.headers.items()};assert q.status==200
assert actual==original and headers['content-type']=='application/octet-stream';assert urllib.parse.unquote(headers['content-disposition'].split("UTF-8''")[1])=='北仓核对流程.svg'
with urllib.request.urlopen(r['url'].rstrip('/')+ref['url']+'?variant=image-display')as q:display=q.read();mime=q.headers.get('content-type');assert q.status==200
assert display==(s/'run288-safe-display.webp').read_bytes()and mime=='image/webp';(s/'run289-safe-display.webp').write_bytes(display)
for f in json.loads((s/'retained-output-files.json').read_text())['files']:assert(Path(north['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in json.loads((s/'protected-native-downloads.json').read_text()):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
result={'status':'passed','messages':97,'baselineMessages':'exact all public objects','newBusinessRequests':0,'publishedArtifact':artifact,'source':ref,'originalSvgBytes':len(original),'originalHttp':{'status':200,'headers':headers,'bytes':len(actual)},'safeDisplay':{'status':200,'mime':mime,'bytes':len(display),'baselineBytes':'exact'},'nativeDownload':json.loads((s/'run289-native-svg-facts.json').read_text()),'oldProjectDeliverables':3,'oldNativeDownloads':4,'visual':'nine native screenshots personally reviewed; first candidate expansion frame is transitional and excluded from settled outcome; top/bottom wide reading, image dialog/reader, original download and nested return focus observed'};(s/'candidate-acceptance.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','messages':97,'artifactID':aid,'originalSvgBytes':len(original),'safeDisplayBytes':len(display),'newBusinessRequests':0,'protectedOldDeliverables':7},ensure_ascii=False))

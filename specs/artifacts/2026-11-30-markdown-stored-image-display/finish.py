from pathlib import Path
import json,socket,zipfile,shutil
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-markdown-stored-image-display'
def read(n):return json.loads((s/n).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run290',51672,'25b720'),('run291',46216,'7d3c60')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');st=read('stream-facts-'+label+'.json');joined=read(label+'-original-exec-joined.json')
 assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==joined['exit_code']==0 and joined['session']==handle and joined['chunk_id']==chunk and read(label+'-tab-closed.json')['closed']is True
 assert all(not(Path(r['root'])/'runtime/data'/n).exists()for n in ['auth.json','models.json']);port=urlparse(r['url']).port
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoin':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':st['requests']})
assert read('public-facts-run291.json')['memory']=={'revision':112,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for n in ['candidate-acceptance.json','facts-run291.json','reference-facts-run291.json','served-ui-facts.json']:assert read(n)['status']=='passed'
for n in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/n).read_bytes()==(s/(n.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json')
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
native=read('retained-native-downloads.json')
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
checks={'status':'passed','backend':{'tests':8,'assertions':69,'originalExec':81323,'actualJoin':'2bae85','actualExit':0},'overlayTypes':{'originalExec':54641,'actualJoin':'887aa9','actualExit':0},'nodeBuild':read('node-build-receipt.json'),'surfaceChecks':'88440b: renderer 1/1; 3467 keys; 9479 refs /269 tokens /60 styles /434 sources','docs':'7f96d5: 354 operations /26 groups /20 architecture documents','visual':'six native screenshots personally reviewed; baseline broken inline image and random original filename; candidate restored inline image, readable upper/lower viewer and return focus; no image snapshot assertions','automation':'no UI automated tests created, modified or run','limitations':'desktop development Web UI only; no packaged Tauri or new viewport; direct HTML Markdown consumers outside MarkdownBlock remain a later investigation'}
(s/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
retirement={'status':'passed','runs':runs,'modelStreams':sum(r['streams']for r in runs),'initialMessages':97,'naturalMessages':99,'candidateMessages':'exact all 99 objects','newCandidateBusinessRequests':0,'protectedOldRows':7222,'protectedPrimaryFiles':23,'oldArtifacts':96,'completedTasks':2,'protectedTaskRows':23,'oldCsvBytes':59,'projectDeliverables':4,'nativeDownloads':len(native),'screenshots':6,'memory':read('public-facts-run291.json')['memory'],'fourPackageInputsAndOctoberIndex':'exact original bytes','initialStatusRows':178,'historicalUnrelatedRows':177,'schemaVersion':15}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','verification-receipts.json','node-build-receipt.json','baseline-task-facts.json','candidate-acceptance.json','runtime-retirement.json','served-ui-facts.json','retained-output-files.json','retained-native-downloads.json','run290-original.svg','run290-native-random-name.svg','run291-native-downloaded.svg','run290-safe-display.webp','run290-user-request.txt','run290-final-answer.md','collect-baseline.py','check-candidate.py','finish.py']
for label in ['run290','run291']:names += [label+'-original-exec-joined.json',label+'-tab-closed.json','facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for stem in ['run290-final-inline','run290-inline-image-reader','run291-inline-initial','run291-inline-image-reader','run291-image-reader-bottom','run291-preview-return-focus']:names += [stem+'.jpg',stem+'.ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith(('.jpg','.webp','.svg')):shutil.copyfile(s/name,target/name)
  else:
   content=raw.decode('utf-8-sig').replace('\r\n','\n');content='\n'.join(line.rstrip()for line in content.splitlines())
   (target/name).write_text(content.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member equals its original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'screenshots':6,'actualServiceExits':[0,0],'modelStreams':6,'projectDeliverables':4,'nativeDownloads':len(native)}))

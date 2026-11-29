from pathlib import Path
import json,socket,zipfile,shutil
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-handoff-reading-guide'
def read(n):return json.loads((s/n).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run292',16549,'3ceeba'),('run293',89032,'f8d454')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');st=read('stream-facts-'+label+'.json');joined=read(label+'-original-exec-joined.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==joined['exit_code']==0 and joined['session']==handle and joined['chunk_id']==chunk and read(label+'-tab-closed.json')['closed']is True
 assert all(not(Path(r['root'])/'runtime/data'/n).exists()for n in ['auth.json','models.json']);port=urlparse(r['url']).port
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoin':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':st['requests']})
assert read('public-facts-run293.json')['memory']=={'revision':114,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for n in ['candidate-acceptance.json','facts-run293.json','reference-facts-run293.json']:assert read(n)['status']=='passed'
for n in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/n).read_bytes()==(s/(n.replace('/','_')+'.before')).read_bytes()
outputs=read('retained-output-files.json');native=read('retained-native-downloads.json')
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
checks={'status':'passed','promptProjection':{'tests':7,'assertions':17,'actualExit':0,'toolChunk':'56d3a3'},'backendTypes':{'originalExec':8531,'actualJoin':'9076b3','actualExit':0},'documentation':'a7feaf: 354 operations /26 groups /20 architecture documents','actualProviderGuidance':'four requests declaring the publisher contain the exact shared guidance in instructions and tool description; two tool-free supporting requests separately audited for exact model and complete streaming','realResources':{'projectSources':2,'canonicalAttachmentResources':5,'originalBytes':'exact expected originals'},'visual':'ten saved native screenshots personally reviewed; project-file relative image/source success and baseline inline path failure; candidate expanded page, actual guide project identity, README attachment and project source','uiAutomation':'none created, modified or run','uiBuild':'UI source unchanged; reuses preceding batch Node.js development UI build; no new UI build claimed','limits':'desktop Web UI only; existing immutable baseline messages/artifact kept; one natural candidate page edition and final response validated, not a proof of every future model response'}
(s/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
retirement={'status':'passed','runs':runs,'modelStreams':sum(r['streams']for r in runs),'initialMessages':99,'baselineMessages':109,'candidateMessages':113,'oldCandidateMessages':'exact all 109 objects','protectedOldRows':7228,'protectedPrimaryFiles':23,'oldArtifacts':96,'newArtifacts':2,'newArtifactIDs':['art_g0VcO7uC000BocDEWHs9','art_g0VcOAFZM00HYymWLfBo'],'completedTasks':2,'protectedTaskRows':23,'oldCsvBytes':59,'projectDeliverables':5,'nativeDownloads':10,'screenshots':10,'memory':read('public-facts-run293.json')['memory'],'fourPackageInputsAndOctoberIndex':'exact original bytes','initialStatusRows':178,'historicalUnrelatedRows':177,'schemaVersion':15}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','prepare-facts.json','baseline-task-facts.json','candidate-acceptance.json','runtime-retirement.json','retained-output-files.json','retained-native-downloads.json','run292-北仓接手阅读指南.md','run293-native-guide.md','run292-relative-image-native.svg','run292-document-payload.json','run293-document-payload.json','run292-user-request.txt','run293-user-request.txt','run292-final-answer.md','run293-final-answer.md','run292-scoped-tools.json','run293-scoped-tools.json','run292-path-error-details.ax.txt','check-candidate.py','finish.py']
for label in ['run292','run293']:names += [label+'-original-exec-joined.json',label+'-tab-closed.json','facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for stem in ['run292-guide-artifact-inline','run292-guide-artifact-expanded','run292-guide-file-preview','run292-relative-image-reader','run292-guide-readme-source','run292-artifact-relative-path-error','run293-guide-expanded-top','run293-readme-snapshot','run293-guide-project-source','run293-project-readme-source']:names += [stem+'.jpg',stem+'.ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith(('.jpg','.webp','.svg')):shutil.copyfile(s/name,target/name)
  else:
   content=raw.decode('utf-8-sig').replace('\r\n','\n');content='\n'.join(line.rstrip()for line in content.splitlines());(target/name).write_text(content.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for f in manifest:assert archive.read(f['name'])==(s/f['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(f['bytes']for f in manifest),'identity':'every member compared to original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n');print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(f['bytes']for f in manifest),'screenshots':10,'serviceExits':[0,0],'modelStreams':18,'projectDeliverables':5,'nativeDownloads':10}))

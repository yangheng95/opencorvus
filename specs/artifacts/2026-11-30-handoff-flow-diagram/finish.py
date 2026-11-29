from pathlib import Path
import json,subprocess,shutil,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-handoff-flow-diagram'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run288',87276,'85fc04'),('run289',72767,'fa67d4')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');st=read('stream-facts-'+label+'.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==0 and st['status']=='passed'and read(label+'-tab-closed.json')['closed']is True;assert all(not(Path(r['root'])/'runtime/data'/n).exists()for n in ['auth.json','models.json']);port=urlparse(r['url']).port
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoinChunk':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'streams':st['requests']})
assert read('public-facts-run289.json')['memory']=={'revision':111,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for n in ['candidate-acceptance.json','facts-run289.json','reference-facts-run289.json','served-ui-facts.json']:assert read(n)['status']=='passed'
for n in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/n).read_bytes()==(s/(n.replace('/','_')+'.before')).read_bytes()
retained=read('retained-output-files.json');north=Path(retained['directory']);svg=north/'handoff_diagram_20261130/北仓核对流程.svg';assert svg.read_bytes()==(s/'run288-original.svg').read_bytes()==(s/'run289-native-downloaded.svg').read_bytes();shutil.copyfile(svg,s/'retained-output-files'/svg.name);entry={'path':svg.relative_to(north).as_posix(),'bytes':svg.stat().st_size}
if entry not in retained['files']:retained['files'].append(entry)
for f in retained['files']:assert(north/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
(s/'retained-output-files.json').write_text(json.dumps(retained,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
native=read('protected-native-downloads.json')
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
for name in ['北仓核对流程.svg','北仓核对流程 (1).svg']:
 p=Path('C:/Users/hengu/Downloads')/name;assert p.read_bytes()==svg.read_bytes();shutil.copyfile(p,s/'protected-native-downloads'/name);f={'path':str(p),'filename':name,'bytes':p.stat().st_size}
 if f not in native:native.append(f)
(s/'retained-native-downloads.json').write_text(json.dumps(native,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
checks={'status':'passed','tests':{'mediaDisplay':{'tests':2,'assertions':30},'originalDownloads':{'tests':6,'assertions':39},'totals':{'tests':8,'assertions':69},'originalExec':32371,'actualJoin':'10fa14','actualExit':0},'overlayTypes':{'originalExec':4383,'actualJoin':'111fd0','actualExit':0},'nodeUiBuild':{'originalExec':37846,'actualJoin':'e5da08','actualExit':0,'seconds':73},'rendererSurface':'1 assignment /1 global','i18n':'2 locales /3467 keys','styles':'9479 references /269 tokens /60 stylesheets /434 application source files','documentation':'354 operations /26 groups /20 architecture documents','visual':'nine saved native screenshots personally reviewed; one first expansion frame transitional; stable width-based top/bottom reading, image dialog/reader and nested focus return passed','automation':'no UI automated tests added, modified or run','business':'real accurate streaming Sol task; no rerun of the north reconciliation program or its tests'}
(s/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
retirement={'status':'passed','runs':runs,'modelStreams':sum(r['streams']for r in runs),'protectedRows':7133,'protectedFiles':23,'oldArtifacts':95,'newArtifacts':1,'newArtifactID':'art_g0VcNvWY600C7ZrLt1RZ','completedTasks':2,'protectedTaskRows':23,'oldTaskCsvBytes':59,'naturalMessages':97,'initialMessages':82,'candidateBaselineMessages':97,'newCandidateBusinessRequests':0,'retainedProjectDeliverables':retained['files'],'retainedNativeDownloadCount':len(native),'screenshots':9,'transitionalScreenshots':1,'memory':read('public-facts-run289.json')['memory'],'fourPackageInputsAndOctoberIndex':'exact original bytes','schemaVersion':15,'concurrentReleaseCommit':'b8bc58469c9039527094555b923bb683a2ca4fe4; already upstream; version and two unrelated fixture changes were committed by the other work, excluded from this batch','initialWorktreeStatusRows':194,'historicalUnrelatedStatusRows':177}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','baseline-task-facts.json','candidate-acceptance.json','runtime-retirement.json','served-ui-facts.json','retained-output-files.json','retained-native-downloads.json','owned-diagram-directory.json','run288-original.svg','run288-native-downloaded.svg','run289-native-downloaded.svg','run288-safe-display.webp','run289-safe-display.webp','run288-native-svg-facts.json','run289-native-svg-facts.json','run288-svg-download-before.json','run289-svg-download-before.json','run288-user-request.txt','run288-scoped-tools.json','run288-tab-closed.json','run289-tab-closed.json','media-regression.log','overlay-build.log','overlay-types.log','check-candidate.py','collect-baseline.py','finish.py']
for label in ['run288','run289']:names+=['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for base in ['run288-diagram-delivery','run288-expanded-diagram','run288-svg-shown-as-source','run289-expanded-diagram-top','run289-expanded-diagram-top-settled','run289-expanded-diagram-bottom','run289-svg-image-dialog','run289-svg-image-reader','run289-preview-return-focus']:names+=[base+'.jpg',base+'-ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith(('.jpg','.webp','.svg')):shutil.copyfile(s/name,target/name)
  else:
   text=raw.decode('utf-8-sig').replace('\r\n','\n')
   if name.endswith('.log')or name.endswith('-ax.txt'):text='\n'.join(line.rstrip()for line in text.splitlines())
   (target/name).write_text(text.rstrip('\n')+'\n',encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes']for e in manifest),'identity':'every member compared with its original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes']for e in manifest),'screenshots':9,'transitionalFrames':1,'actualServiceExits':[0,0],'modelStreams':19,'retainedProjectDeliverables':4,'retainedNativeDownloads':len(native)},ensure_ascii=False))

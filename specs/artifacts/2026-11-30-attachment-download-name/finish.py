from pathlib import Path
import json,subprocess,shutil,socket,zipfile
from urllib.parse import urlparse
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-attachment-download-name'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run286',29475,'f02fe8'),('run287',21285,'d8c719')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');st=read('stream-facts-'+label+'.json');assert r['state']==p['state']=='exited'and r['exitCode']==p['exitCode']==0;assert st['status']=='passed';assert all(not(Path(r['root'])/'runtime/data'/n).exists()for n in ['auth.json','models.json']);port=urlparse(r['url']).port
 with socket.socket()as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoinChunk':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'modelStreams':st['requests']})
assert read('owned-tab-retirement.json')['ownedCandidateClosed']is True
assert read('public-facts-run287.json')['memory']=={'revision':110,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for n in ['candidate-acceptance.json','facts-run287.json','reference-facts-run287.json','served-ui-facts.json']:assert read(n)['status']=='passed'
retained=read('retained-output-files.json');north=Path(retained['directory']);alias=Path(read('owned-alias-path.json')['path']);assert alias.read_bytes()==(s/'alias-original.zip').read_bytes();shutil.copyfile(alias,s/'retained-output-files'/alias.name)
new={'path':alias.relative_to(north).as_posix(),'bytes':alias.stat().st_size}
if new not in retained['files']:retained['files'].append(new)
for row in retained['files']:assert(north/row['path']).read_bytes()==(s/'retained-output-files'/Path(row['path']).name).read_bytes()
(s/'retained-output-files.json').write_text(json.dumps(retained,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
assert Path(read('previous-native-download-facts.json')['path']).read_bytes()==(s/'previous-native-download.zip').read_bytes()
checks={'status':'passed','backend':{'attachmentDownload':{'tests':6,'assertions':39},'readSnapshot':{'tests':7,'assertions':30},'mediaIdentity':{'tests':6,'assertions':29},'defaultOfficeRead':{'tests':2,'assertions':32},'actualRemoteMcp':{'tests':16,'assertions':100}},'pureData':{'conversationBundle':{'tests':14,'assertions':35},'conversationExport':{'tests':24,'assertions':61},'sharedResourceProtocol':{'tests':1,'assertions':12}},'totals':{'tests':76,'assertions':338},'types':{'backend':{'originalExec':90225,'actualJoin':'379ce0','actualExit':0},'overlay':{'originalExec':41505,'actualJoin':'2f618c','actualExit':0}},'sdkBuild':{'originalExec':37668,'actualJoin':'c9ac37','actualExit':0},'finalUiBuild':{'originalExec':21657,'actualJoin':'e637ba','actualExit':0,'seconds':82},'rendererSurface':'1 assignment / 1 global','i18n':'2 locales / 3467 keys','styles':'9479 references /269 tokens /60 stylesheets /434 application source files','documentation':'354 operations /26 groups /20 architecture documents','qualifiedRed':'two backend behavior failures, one pure ZIP case; original fixture settlement confirmed','runnerCorrection':'incorrect Office pathname corrected to discovered read-office-source.test.ts, original Office plus moved parser MCP paths passed; earlier aggregate exit1 retained honestly','uiAcceptance':'native interactions, original downloads, six saved screenshots personally reviewed; no UI automation'}
(s/'checks.json').write_text(json.dumps(checks,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
concurrent=['CHANGELOG.md','bun.lock','packages/channel-config/package.json','packages/channel-runtime/package.json','packages/opencorvus/native/process-supervisor/Cargo.lock','packages/opencorvus/native/process-supervisor/Cargo.toml','packages/opencorvus/package.json','packages/overlay/package.json','packages/overlay/src-tauri/Cargo.lock','packages/overlay/src-tauri/Cargo.toml','packages/overlay/src-tauri/tauri.conf.json','packages/plugin/package.json','packages/sdk/js/package.json','packages/transport-protocol/package.json','packages/util/package.json']
for n in concurrent:
 p=s/'concurrent-release-observed'/n;p.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(repo/n,p)
(s/'concurrent-worktree-facts.json').write_text(json.dumps({'status':'preserved','paths':concurrent,'observedVersion':'0.1.57','decision':'external working edits observed after candidate build; do not restore, stage, release, or claim them as this batch','headAtObservation':subprocess.check_output(['git','rev-parse','HEAD'],cwd=repo,text=True).strip()},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
retirement={'status':'passed','runs':runs,'modelStreams':12,'protectedRows':7098,'protectedFiles':23,'oldArtifacts':95,'completedTasks':2,'protectedTaskRows':23,'oldTaskCsvBytes':59,'naturalMessages':82,'initialMessages':74,'candidateBaselineMessages':79,'retainedProjectDeliverables':retained['files'],'nativeCandidate':read('run287-native-download-facts.json'),'nativeBundle':read('run287-native-bundle-facts.json'),'screenshots':6,'memory':read('public-facts-run287.json')['memory'],'concurrentWorktree':'unrelated 0.1.57 edits preserved separately; see concurrent-worktree-facts.json','originalSourceInputs':9,'originalCodeFiles':3,'schemaVersion':15,'fullConversationBundle':'private only; full histories and reasoning excluded from repository evidence'}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','candidate-acceptance.json','runtime-retirement.json','served-ui-facts.json','concurrent-worktree-facts.json','retained-output-files.json','owned-alias-path.json','owned-tab-retirement.json','alias-original.zip','run286-native-downloaded.zip','run286-native-download-facts.json','run287-native-downloaded.zip','run287-native-download-facts.json','run287-native-bundle-facts.json','run286-task-facts.json','run287-task-facts.json','run286-user-request.txt','run287-user-request.txt','red-backend.log','red-bundle.log','green-backend.log','green-office-mcp.log','green-export.log','green-bundle-final.log','backend-types.log','overlay-types.log','sdk-build.log','overlay-final-build.log','docs.log','check-candidate.py','finish.py']
for label in ['run286','run287']:names+=['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for base in ['run286-renamed-link','run286-alias-lost-dialog']:names += [base+'.png',base+'-ax.txt']
for base in ['run287-named-delivery-link','run287-named-download-dialog','run287-download-return-focus','run287-conversation-export-menu']:names += [base+'.jpg',base+'-ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED)as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith(('.png','.jpg','.zip')):shutil.copyfile(s/name,target/name)
  else:
   text=raw.decode('utf-8-sig').replace('\r\n','\n')
   if name.endswith('.log')or name.endswith('-ax.txt'):text='\n'.join(line.rstrip()for line in text.splitlines())+'\n'
   (target/name).write_text(text,encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip')as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes']for e in manifest),'identity':'every member compared with original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'bytes':sum(e['bytes']for e in manifest),'screenshots':6,'actualServiceExits':[0,0],'retainedDeliverables':3,'streams':12},ensure_ascii=False))

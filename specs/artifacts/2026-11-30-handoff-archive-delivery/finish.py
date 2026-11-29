from pathlib import Path
from urllib.parse import urlparse
import json,socket,shutil,zipfile
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-handoff-archive-delivery'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run284',24246,'94bc0f'),('run285',64563,'12801a')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');streams=read('stream-facts-'+label+'.json');assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==0 and streams['status']=='passed' and r['credentialCleanup']=='passed' and r['providerDrain']['failures']==[]
 assert all(not(Path(r['root'])/'runtime/data'/name).exists() for name in ['auth.json','models.json']) and read(label+'-tab-closed.json')['closed'] is True
 port=urlparse(r['url']).port
 with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoinChunk':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'modelStreams':streams['requests']})
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
public=read('public-facts-run285.json');assert public['memory']=={'revision':108,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for name in ['checks.json','served-ui-facts.json','business-facts.json','facts-run285.json','reference-facts-run285.json']:assert read(name)['status']=='passed'
north=Path(read('business-north.json')['directory']);out=north/'handoff_delivery_20261130';files=read('business-facts.json')['deliveredFiles'];backup=s/'retained-output-files';backup.mkdir(exist_ok=True)
with zipfile.ZipFile(s/'baseline-generated.zip') as archive:
 for f in files:
  p=north/f['path'];expected=(s/'baseline-generated.zip').read_bytes() if p.suffix=='.zip' else archive.read('交接说明.md');assert p.read_bytes()==expected and len(expected)==f['bytes'];shutil.copyfile(p,backup/p.name)
assert {p.relative_to(out).as_posix() for p in out.rglob('*') if p.is_file()}=={'北仓交接包.zip','交接说明.md'}
(s/'retained-output-files.json').write_text(json.dumps({'directory':str(north),'files':files,'decision':'keep actual deliverables and their Source targets; snapshot in private scratch for future protection'},ensure_ascii=False,indent=2)+'\n',encoding='utf8')
native=read('native-download-facts.json');assert Path(native['path']).read_bytes()==(s/'baseline-generated.zip').read_bytes()==(s/'native-downloaded.zip').read_bytes()
retirement={'status':'passed','runs':runs,'modelStreams':sum(r['modelStreams'] for r in runs),'protectedRows':7016,'protectedFiles':23,'oldArtifacts':95,'completedTasks':2,'protectedTaskRows':23,'oldTaskCsvBytes':59,'naturalMessages':74,'initialMessages':58,'candidateBaselineMessages':71,'newInputs':0,'oldInputs':9,'codeFiles':3,'retainedDeliverables':files,'nativeDownload':native,'screenshots':5,'memory':public['memory'],'dependencies':'four package/lock files and October index exact original bytes','schemaVersion':15,'appVersion':'0.1.56','limits':read('business-facts.json')['limits']}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','business-facts.json','runtime-retirement.json','served-ui-facts.json','baseline-task-summary.json','baseline-archive-facts.json','baseline-delivery-note.txt','baseline-generated.zip','native-downloaded.zip','native-download-facts.json','downloads-before.json','retained-output-files.json','run284-result.txt','run285-result.txt','run284-user-request.txt','run285-user-request.txt','tests-red.log','tests-valid-red.log','tests-green.log','typecheck.log','check-business.py','finish.py']
for label in ['run284','run285']:names += ['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json',label+'-tab-closed.json']
for base in ['run284-delivery-blocked','run284-binary-read-error','run285-canonical-snapshot','run285-download-dialog','run285-download-return-focus']:names += [base+'.png',base+'-ax.txt']
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED) as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith(('.png','.zip')):shutil.copyfile(s/name,target/name)
  else:
   text=raw.decode('utf-8-sig').replace('\r\n','\n')
   if name.endswith('.log') or name.endswith('-ax.txt'):text='\n'.join(line.rstrip() for line in text.splitlines())+'\n'
   (target/name).write_text(text,encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip') as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes'] for e in manifest),'identity':'each member compared with its original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes'] for e in manifest),'screenshots':5,'actualServiceExits':[0,0],'retainedDeliverables':2,'nativeDownloadBytes':8423},ensure_ascii=False))

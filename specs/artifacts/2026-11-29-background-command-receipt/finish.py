from pathlib import Path
from urllib.parse import urlparse
import json,socket,subprocess,zipfile,shutil
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');slug='2026-11-29-background-command-receipt';target=repo/'specs/artifacts'/slug
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk,expected in [('run279',3690,'3bf34c',1),('run281',22133,read('candidate-join.json')['chunk'],0)]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');a=read('stream-facts-'+label+'.json')
 assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==expected and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled']
 assert all(not(Path(r['root'])/'runtime/data'/name).exists() for name in ['auth.json','models.json']) and read(label+'-tab-closed.json')['closed'] is True
 with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',urlparse(r['url']).port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoinChunk':chunk,'actualExit':expected,'port':urlparse(r['url']).port,'portRetired':True,'pairedCredentialsRemoved':True,'requests':a['requests'],'readerStates':[q['reader'] for q in a['streams']]})
public=read('public-facts-run281.json');assert public['memory']['status']=='idle' and public['memory']['pendingCount']==public['memory']['droppedPendingCount']==0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert (repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
for name in ['facts-run281.json','reference-facts-run281.json','business-facts.json','served-ui-facts.json']:assert read(name)['status']=='passed'
retirement={'status':'candidate_passed_baseline_transport_failure_recorded','runs':runs,'baselineFailure':'run279 index 3 fetch_failed before HTTP response; actual service exit 1 and failed launch run280 exit 1 retained','baselineStreams':5,'candidateStreams':read('stream-facts-run281.json')['requests'],'protectedRows':6993,'protectedFiles':23,'oldArtifacts':95,'completedTasks':2,'protectedTaskRows':23,'oldTaskCsvBytes':59,'naturalMessages':58,'originalMessages':52,'candidateBaselineMessages':55,'newInputs':0,'oldInputs':9,'codeFiles':3,'screenshots':5,'memory':public['memory'],'dependencies':'four package/lock files and October index exact original bytes','schemaVersion':15,'appVersion':'0.1.56','limits':read('business-facts.json')['limits']}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['business-facts.json','checks.json','runtime-retirement.json','served-ui-facts.json','run279-command-facts.json','run279-process-observation.json','run279-result.txt','run281-result.txt','run279-user-request.txt','run281-user-request.txt','run281-copied-output.txt','run279-tab-closed.json','run281-tab-closed.json','run280-process.json','tests-red.log','tests-valid-red.log','tests-green.log','typecheck.log','check-business.py','check-runtime.py','finish.py']
for label in ['run279','run281']:names += ['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json']
for base in ['run279-conflicting-receipt','run279-model-judgment','run281-settled-receipt','run281-terminal-and-answer','run281-background-raw-input']:names += [base+'.png',base+'-ax.txt']
assert len(names)==len(set(names))
manifest=[]
with zipfile.ZipFile(target/'raw-evidence.zip','w',zipfile.ZIP_DEFLATED) as archive:
 for name in names:
  raw=(s/name).read_bytes();archive.writestr(name,raw);manifest.append({'name':name,'bytes':len(raw)})
  if name.endswith('.png'):shutil.copyfile(s/name,target/name)
  else:
   text=raw.decode('utf-8-sig').replace('\r\n','\n')
   if name.endswith('.log') or name.endswith('-ax.txt'):text='\n'.join(line.rstrip() for line in text.splitlines())+'\n'
   (target/name).write_text(text,encoding='utf8',newline='\n')
with zipfile.ZipFile(target/'raw-evidence.zip') as archive:
 for e in manifest:assert archive.read(e['name'])==(s/e['name']).read_bytes()
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes'] for e in manifest),'identity':'every member compared with its original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes'] for e in manifest),'screenshots':5,'candidateExit':0,'baselineExit':1},ensure_ascii=False))

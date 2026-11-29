from pathlib import Path
from urllib.parse import urlparse
import json,socket,shutil,zipfile
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus');target=repo/'specs/artifacts/2026-11-30-markdown-compound-escapes'
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run282',75790,'2591d1'),('run283',4928,'ece863')]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');streams=read('stream-facts-'+label+'.json');assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==0 and streams['status']=='passed' and r['credentialCleanup']=='passed' and r['providerDrain']['failures']==[]
 assert all(not(Path(r['root'])/'runtime/data'/name).exists() for name in ['auth.json','models.json']) and read(label+'-tab-closed.json')['closed'] is True
 port=urlparse(r['url']).port
 with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExec':handle,'actualJoinChunk':chunk,'actualExit':0,'port':port,'portRetired':True,'pairedCredentialsRemoved':True,'modelPreflightStreams':streams['requests']})
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
public=read('public-facts-run283.json');assert public['memory']=={'revision':106,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for name in ['checks.json','served-ui-facts.json','review-facts-run283.json','facts-run283.json','reference-facts-run283.json']:assert read(name)['status']=='passed'
m=read('baseline-messages.json');answers=[(a,p) for a in m if a['info']['role']=='assistant' for p in a['parts'] if p['type']=='text' and '`\\r\\n`' in p['text']];assert len(answers)==1;a,p=answers[0]
(s/'reviewed-answer.txt').write_text(p['text']+'\n',encoding='utf8');(s/'reviewed-answer-facts.json').write_text(json.dumps({'session':'ses_hrSCxXIl4Q7mlmra3Lqe','message':a['info']['id'],'part':p['id'],'characters':len(p['text']),'source':'exact one existing natural assistant text Part, not collected history'},indent=2)+'\n')
retirement={'status':'passed','runs':runs,'preflightStreams':sum(r['modelPreflightStreams'] for r in runs),'businessRequests':0,'protectedRows':7016,'protectedFiles':23,'oldArtifacts':95,'completedTasks':2,'protectedTaskRows':23,'oldTaskCsvBytes':59,'naturalMessages':58,'newInputs':0,'oldInputs':9,'codeFiles':3,'screenshots':7,'memory':public['memory'],'dependencies':'four package/lock files and October index exact original bytes','schemaVersion':15,'appVersion':'0.1.56','limits':read('checks.json')['limits']}
(s/'runtime-retirement.json').write_text(json.dumps(retirement,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
names=['checks.json','served-ui-facts.json','runtime-retirement.json','review-facts-run283.json','reviewed-answer.txt','reviewed-answer-facts.json','build.log','typecheck.log','check-review.py','finish.py']
for label in ['run282','run283']:names += ['facts-'+label+'.json','public-facts-'+label+'.json','reference-facts-'+label+'.json','stream-facts-'+label+'.json',label+'-tab-closed.json']
for base in ['run282-original','run282-original-visible','run282-click-missing','run283-literal-code','run283-literal-visible','run283-code-click','run283-real-file-range']:names += [base+'.png',base+'-ax.txt']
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
(target/'raw-evidence-manifest.json').write_text(json.dumps({'members':manifest,'bytes':sum(e['bytes'] for e in manifest),'identity':'each member compared with its original scratch bytes'},ensure_ascii=False,indent=2)+'\n',encoding='utf8',newline='\n')
print(json.dumps({'status':'archived','members':len(manifest),'originalBytes':sum(e['bytes'] for e in manifest),'screenshots':7,'actualServiceExits':[0,0]},ensure_ascii=False))

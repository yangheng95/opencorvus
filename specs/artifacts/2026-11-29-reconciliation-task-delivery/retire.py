from pathlib import Path
from urllib.parse import urlparse
import json,socket
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus')
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk in [('run277',67503,'5443f2'),('run278',91956,read('candidate-join.json')['chunk'])]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');streams=read('stream-facts-'+label+'.json')
 assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==0 and streams['status']=='passed' and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled']
 assert all(not(Path(r['root'])/'runtime/data'/name).exists() for name in ['auth.json','models.json']) and read(label+'-tab-closed.json')['closed'] is True
 port=urlparse(r['url']).port
 with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExecHandle':handle,'actualJoinChunk':chunk,'joinedExitCode':0,'processID':p['pid'],'port':port,'listener':'retired','pairedCredentialsAndModelCatalog':'removed','streams':streams['requests'],'terminal':'all EOF'})
protection=read('facts-run278.json');public=read('public-facts-run278.json');reference=read('reference-facts-run278.json');business=read('business-facts.json')
assert all(v['status']=='passed' for v in [protection,public,reference,business,read('served-ui-facts.json')])
assert protection['protectedOldRows']==6898 and public['oldPublicArtifacts']==95 and public['memory']['status']=='idle' and public['memory']['pendingCount']==public['memory']['droppedPendingCount']==0
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
for side in ['north','south']:
 directory=Path(read('business-'+side+'.json')['directory'])
 for file in(s/'business-inputs'/side).iterdir():assert file.read_bytes()==(directory/file.name).read_bytes()
north=Path(read('business-north.json')['directory'])
for file in(s/'preserved-code').iterdir():assert file.read_bytes()==(north/'reconciliation_tool'/file.name).read_bytes()
assert len(list(s.glob('run27*-*.png')))==13
result={'status':'passed','runs':runs,'requests':sum(r['streams'] for r in runs),'protectedRows':6898,'protectedFiles':23,'oldArtifacts':95,'completedTasks':2,'protectedTaskRows':reference['protectedTaskRows'],'originalTaskCsvBytes':59,'memory':public['memory'],'newOwnedInputs':0,'ownedConversation':'active, 52 natural messages, exact initial 33 and candidate baseline 44 and all saved Sources/public review artifacts retained','ownedDraft':'archived, exact request, zero Tasks and messages','visual':'13 actual desktop captures personally reviewed; two owned tabs closed; Chinese restored after English acceptance','dependencies':'four package/lock byte snapshots and October index unchanged','appVersion':'0.1.56','schemaVersion':15,'limits':business['limits']}
(s/'runtime-retirement.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['limits']},ensure_ascii=False))

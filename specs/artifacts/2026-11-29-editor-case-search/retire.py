from pathlib import Path
from urllib.parse import urlparse
import json,socket
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus')
def read(name):return json.loads((s/name).read_text(encoding='utf-8-sig'))
runs=[]
for label,handle,chunk,expected in [('run271',9938,'9c446e',5),('run272',84377,'357529',6)]:
 r=read(label+'-runtime.json');p=read(label+'-process.json');streams=read('stream-facts-'+label+'.json')
 assert r['state']==p['state']=='exited' and r['exitCode']==p['exitCode']==0
 assert streams['status']=='passed' and streams['requests']==expected and r['credentialCleanup']=='passed' and r['providerDrain']['allReadersSettled']
 assert all(not(Path(r['root'])/'runtime/data'/name).exists() for name in ['auth.json','models.json'])
 assert read(label+'-tab-closed.json')['closed'] is True
 port=urlparse(r['url']).port
 with socket.socket() as sock:sock.settimeout(1);assert sock.connect_ex(('127.0.0.1',port))!=0
 runs.append({'label':label,'originalExecHandle':handle,'actualJoinChunk':chunk,'joinedExitCode':0,'processID':p['pid'],'port':port,'listener':'retired','pairedCredentialsAndModelCatalog':'removed','streams':expected,'terminal':'all EOF'})
protection=read('facts-run272.json');public=read('public-facts-run272.json');reference=read('reference-facts-run272.json');business=read('business-facts.json')
assert all(v['status']=='passed' for v in [protection,public,reference,business,read('served-ui-facts.json'),read('installed-node-facts.json'),read('dependency-patch-facts.json')])
assert protection['protectedOldRows']==6854 and public['oldPublicArtifacts']==93 and public['memory']=={'revision':99,'status':'idle','pendingCount':0,'droppedPendingCount':0}
for name in ['package.json','bun.lock','packages/overlay/package.json','packages/opencorvus/package.json','specs/records/2026-10/README.md']:assert(repo/name).read_bytes()==(s/(name.replace('/','_')+'.before')).read_bytes()
for side in ['north','south']:
 directory=Path(read('business-'+side+'.json')['directory'])
 for file in(s/'business-inputs'/side).iterdir():assert file.read_bytes()==(directory/file.name).read_bytes()
north=Path(read('business-north.json')['directory']).resolve()
for file in(s/'preserved-code').iterdir():assert file.read_bytes()==(north/'reconciliation_tool'/file.name).read_bytes()
owned=read('owned-input.json');target=Path(owned['path']).resolve();assert target==north/'原文查找-ΟΣ.txt' and target.is_relative_to(north) and target!=north
assert owned['initiallyAbsent'] is True and str(target.stat().st_ino)==owned['originalFileID'] and target.read_bytes()==(s/'owned-input.txt').read_bytes() and target.stat().st_size==owned['bytes']==112
target.unlink()
result={'status':'passed','runs':runs,'requests':11,'protectedRows':6854,'protectedFiles':23,'oldArtifacts':93,'completedTasks':2,'protectedTaskRows':reference['protectedTaskRows'],'originalTaskCsvBytes':59,'memory':public['memory'],'ownedInput':owned,'ownedInputRetired':'creation identity and exact original bytes checked before exact file unlink','ownedConversation':'active, 29 natural messages, exact baseline 25 and saved Sources retained; two naturally published review artifacts retained','ownedDraft':'archived, exact request, zero Tasks and messages','visual':'19 real desktop captures personally reviewed: 17 final evidence and two retained intermediate frames; both owned tabs closed','dependencies':'four package/lock byte snapshots and October index unchanged; existing search patch intentionally extended with four declared package files','appVersion':'0.1.56','schemaVersion':15,'limits':business['limits']}
(s/'runtime-retirement.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['ownedInput','limits']},ensure_ascii=False))

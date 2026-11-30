from pathlib import Path
import json,sqlite3,sys,urllib.request,urllib.parse
s=Path(__file__).parent;label=sys.argv[1]
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
def get(route):
 with urllib.request.urlopen(read(label+'-runtime.json')['url']+route,timeout=60)as f:return f.read()
b={side:read('business-'+side+'.json')for side in ['north','south']};sid='ses_h948RauktNftkTwzBRQx'
def business(session):return b['south']if session in [sid,b['south']['sessionID']]else b['north']
def messages(session):return json.loads(get('session/'+session+'/message?'+urllib.parse.urlencode({'directory':business(session)['directory']})))
count=0
for file in [s/name for name in ['previous-office-messages-private.json','previous-north-messages-private.json','previous-presentation-messages-private.json','original-south-conversation-private.json']]+list(s.glob('run*-frozen-messages-private.json')):
 old=read(file.name)
 if not isinstance(old,list)or not old or not isinstance(old[0],dict)or'info'not in old[0]:continue
 actual=messages(old[0]['info']['sessionID']);assert actual[:len(old)]==old,file.name;count+=1
assert messages(sid)==read('run327-frozen-messages-private.json')
artifacts={}
for file in s.glob('*artifact-private.json'):
 a=read(file.name)
 if isinstance(a,dict)and all(k in a for k in ['id','sessionID','payload','downloads']):artifacts[a['id']]=a
for aid,old in artifacts.items():
 a=json.loads(get('session/'+old['sessionID']+'/interactive-artifact/'+aid+'?'+urllib.parse.urlencode({'directory':business(old['sessionID'])['directory']})))
 assert all(a[k]==old[k]for k in ['id','sessionID','messageID','payload','downloads']),aid
 if aid=='art_g0VcQgo1c00HL68Gdxyx':assert a==old
for f in read('accepted-canonical-resources.json'):assert get(f['reference']['url'].lstrip('/'))==(s/'protected-canonical-resources'/f['saved']).read_bytes()
for f in read('accepted-native-downloads.json'):assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
r=read(label+'-runtime.json');c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True);c.row_factory=sqlite3.Row
for table,rows in read('run327-current-memory-rows-private.json').items():
 actual=[dict(x)for x in c.execute('select * from '+table+' where project_id in (?,?,?)',('prj_haW9BdBH559F4Yw143ch',b['north']['projectID'],b['south']['projectID']))];assert sorted(actual,key=lambda x:x['id'])==sorted(rows,key=lambda x:x['id'])
facts={'status':'passed','label':label,'completeMessageSnapshots':count,'currentBusinessMessages':121,'recentArtifacts':len(artifacts),'canonicalResources':72,'nativeDownloads':45,'memoryRows':36,'memoryIdentity':'exact all previous36 rows; no business message added','target':'all previous business messages/artifacts/36 rows; separate code task frozen independently'};(s/(label+'-ui-frozen-facts.json')).write_text(json.dumps(facts,indent=2)+'\n',encoding='utf8');print(facts)

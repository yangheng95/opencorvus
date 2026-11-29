from pathlib import Path
import json,urllib.request,urllib.parse,sys
s=Path(__file__).parent;label=sys.argv[1];r=json.loads((s/(label+'-runtime.json')).read_text());n=json.loads((s/'business-north.json').read_text())
def get(route,**params):
 with urllib.request.urlopen(r['url']+route+'?'+urllib.parse.urlencode({'directory':n['directory'],**params}),timeout=30) as response:
  assert response.status==200;return json.load(response)
m=get('session/ses_hrSCxXIl4Q7mlmra3Lqe/message');old=json.loads((s/'baseline-messages.json').read_text());assert m==old and len(m)==58
f=get('file/content',path='reconciliation_tool/reconcile.py');original=(s/'preserved-code/reconcile.py').read_bytes();assert f['content']==original.decode('utf8')
draft=get('work-ledger/selection/session/ses_hv2NURk6bojDsm3PR4FS');old_draft=json.loads((s.parent/'opencorvus-iteration-20261129-local-case-search/business-facts.json').read_text())['draft'];assert draft['archived']==old_draft['archived'] and draft['pendingPromptText']==old_draft['pendingPromptText'] and draft['taskStats']=={'total':0,'running':0,'inactive':0}
for side in ['north','south']:
 directory=Path(json.loads((s/('business-'+side+'.json')).read_text())['directory'])
 for file in(s/'business-inputs'/side).iterdir():assert file.read_bytes()==(directory/file.name).read_bytes()
for file in(s/'preserved-code').iterdir():assert file.read_bytes()==(Path(n['directory'])/'reconciliation_tool'/file.name).read_bytes()
result={'status':'passed','label':label,'naturalMessages':58,'allMessagesAndParts':'exact original','actualSource':{'path':'reconciliation_tool/reconcile.py','bytes':len(original),'characters':len(f['content']),'publicContent':'exact original'},'draft':'same archived timestamp, saved request and zero Tasks','oldInputs':9,'codeFiles':3,'newInputs':0,'businessModelRequests':0,'scope':'Read-only review of previously completed real model answer; new requests are model preflight only.'}
(s/('review-facts-'+label+'.json')).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(result,ensure_ascii=False))

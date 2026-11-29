from pathlib import Path
import json,re,urllib.request,urllib.parse,zipfile
s=Path(__file__).parent;r=json.loads((s/'run285-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());sid='ses_hrSCxXIl4Q7mlmra3Lqe';root=Path(n['directory'])
def get(route,**params):
 with urllib.request.urlopen(r['url']+route+'?'+urllib.parse.urlencode({'directory':n['directory'],**params}),timeout=30) as response:
  assert response.status==200;return json.load(response)
m=get('session/'+sid+'/message');old=json.loads((s/'baseline-messages.json').read_text());candidate=json.loads((s/'candidate-baseline-messages.json').read_text());assert len(m)==74 and len(old)==58 and len(candidate)==71 and m[:58]==old and m[:71]==candidate and m[-1]['info']['finish']=='stop'
tools=[p for a in m[71:] for p in a['parts'] if p['type']=='tool'];assert len(tools)==1 and tools[0]['tool']=='read';tool=tools[0];state=tool['state'];assert state['status']=='completed' and state['input']=={'asAttachment':True,'filePath':'handoff_delivery_20261130/北仓交接包.zip'}
ref=state['metadata']['source'];assert ref['mime']=='application/zip' and ref['filename']=='北仓交接包.zip' and ref['size']==8423
assert state['output']=='File snapshot saved; contents have not been decoded.\n'+json.dumps({'source':ref},ensure_ascii=False,indent=2)
answer='\n'.join(p['text'] for p in m[-1]['parts'] if p['type']=='text');links=re.findall(r'\[[^\]]+\]\(([^\)]+)\)',answer);assert links==[ref['url']]
declarations=json.loads((s/'run285-read-declarations.json').read_text());declared=[d for d in declarations if 'asAttachment' in d['parameters'].get('properties',{})];assert declared and all(d['model']=='gpt-6.1-sol' and d['streaming'] is True for d in declared)
raw=(s/'baseline-generated.zip').read_bytes();native=json.loads((s/'native-download-facts.json').read_text());assert native['initiallyAbsent'] and native['exactGeneratedArchive'] and Path(native['path']).read_bytes()==raw and (s/'native-downloaded.zip').read_bytes()==raw
with urllib.request.urlopen(r['url'].rstrip('/')+ref['url'],timeout=30) as response:
 assert response.status==200 and response.read()==raw
 headers={'contentType':response.headers.get('Content-Type'),'disposition':response.headers.get('Content-Disposition'),'length':response.headers.get('Content-Length')};assert headers['contentType']=='application/octet-stream' and headers['length']=='8423' and headers['disposition']=="attachment; filename*=UTF-8''"+urllib.parse.quote(ref['filename'])
reference=get(ref['url'].lstrip('/')+'/reference');assert reference==ref
expected=['reconciliation_tool/README.md','reconciliation_tool/reconcile.py','reconciliation_tool/test_reconcile.py','settlement-review.csv','settlement-status.csv','交接说明.md']
with zipfile.ZipFile(s/'native-downloaded.zip') as archive:
 assert archive.namelist()==expected
 for name in expected[:-1]:assert archive.read(name)==(root/name).read_bytes()
 report=archive.read('交接说明.md');assert report==(root/'handoff_delivery_20261130/交接说明.md').read_bytes()
assert (root/'handoff_delivery_20261130/北仓交接包.zip').read_bytes()==raw
draft=get('work-ledger/selection/session/ses_hv2NURk6bojDsm3PR4FS');before=json.loads((s.parent/'opencorvus-iteration-20261129-local-case-search/business-facts.json').read_text())['draft'];assert draft['archived']==before['archived'] and draft['pendingPromptText']==before['pendingPromptText'] and draft['taskStats']=={'total':0,'running':0,'inactive':0}
for side in ['north','south']:
 directory=Path(json.loads((s/('business-'+side+'.json')).read_text())['directory'])
 for f in(s/'business-inputs'/side).iterdir():assert f.read_bytes()==(directory/f.name).read_bytes()
for f in(s/'preserved-code').iterdir():assert f.read_bytes()==(root/'reconciliation_tool'/f.name).read_bytes()
(s/'run285-messages.json').write_text(json.dumps(m,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run285-result.txt').write_text(answer+'\n',encoding='utf8')
facts={'status':'passed','naturalMessages':74,'originalMessagesExactlyRetained':58,'candidateBaselineExactlyRetained':71,'currentTool':{'callID':tool['callID'],'input':state['input'],'metadata':state['metadata'],'output':state['output']},'actualReadDeclaration':{'requests':len(declared),'asAttachment':declared[0]['parameters']['properties']['asAttachment'],'exactModel':'gpt-6.1-sol','streaming':True},'returnedDownloadLink':ref['url'],'publicReference':'exact canonical tool reference','nativeDownload':native,'httpDownload':headers,'members':expected,'memberBytes':'five source members and note equal actual originals; complete downloaded archive equals generated archive','deliveredFiles':[{'path':'handoff_delivery_20261130/北仓交接包.zip','bytes':8423},{'path':'handoff_delivery_20261130/交接说明.md','bytes':len(report)}],'candidateMutations':'one read snapshot; archive/note/source files byte-identical','draft':'exact archived timestamp, saved request and zero Tasks','oldInputs':9,'codeFiles':3,'newSourceInputs':0,'screenshots':'two baseline failures and three candidate snapshots/dialog/download-return views personally reviewed','limits':['The requested ZIP download is exercised through actual desktop controls and a new Windows Downloads file; other file formats receive backend byte/reference contract coverage, not separate UI tasks.','Native Task filesystem authority is tested; execution capsules and Mission scheduling are unchanged and not independently launched.','No overlay code changed and no UI automated tests were added, changed or run.','Whole-file snapshots use the existing read/upload byte boundary; very large generic files were not acceptance-tested.']}
(s/'business-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in facts.items() if k in ['status','naturalMessages','originalMessagesExactlyRetained','candidateBaselineExactlyRetained','nativeDownload','deliveredFiles']},ensure_ascii=False))

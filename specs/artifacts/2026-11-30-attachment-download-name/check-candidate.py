from pathlib import Path
import json,zipfile,urllib.request,urllib.parse
s=Path(__file__).parent;r=json.loads((s/'run287-runtime.json').read_text());task=json.loads((s/'run287-task-facts.json').read_text());assert len(task['tools'])==1;state=task['tools'][0]['state'];assert state['input']['asAttachment']is True;ref=state['metadata']['source'];action=state['metadata']['downloadUrl'];assert action in task['lastAnswer'];assert ref['filename']=='北仓交接包（复核版）.zip'
expected=(s/'previous-native-download.zip').read_bytes();assert(s/'run287-native-downloaded.zip').read_bytes()==expected
with urllib.request.urlopen(r['url'].rstrip('/')+action)as response:actual=response.read();headers={k.lower():v for k,v in response.headers.items()};assert response.status==200
assert actual==expected and urllib.parse.unquote(headers['content-disposition'].split("UTF-8''")[1])==ref['filename']
with urllib.request.urlopen(r['url'].rstrip('/')+ref['url']+'/reference')as response:canonical=json.load(response)
assert canonical=={**ref,'filename':'北仓交接包.zip'}
with zipfile.ZipFile(s/'run287-native-conversation-bundle.zip')as archive:
 manifest=json.loads(archive.read('attachments.json'));original=json.loads(archive.read('conversation.json'));md=archive.read('conversation.md').decode();assert len(original['messages'])==82
 files=[f for f in manifest['files']if f['url']==ref['url']];assert[f['filename']for f in files]==['北仓交接包.zip','北仓交接包（复核版）.zip']
 for f in files:assert archive.read(f['path'])==expected;assert '/'.join(urllib.parse.quote(p,safe="~()*!.'")for p in f['path'].split('/'))in md
 current=json.loads((s/'run287-messages-private.json').read_text());assert original['messages']==current
 bundle={'nativeBytes':(s/'run287-native-conversation-bundle.zip').stat().st_size,'members':len(archive.namelist()),'allMessages':len(original['messages']),'selectedFiles':files,'selectedOriginalBytes':True,'messageRecords':'exact public snapshot','relativeMarkdownDestinations':'exact ZIP members','fullArchiveRetainedPrivately':True}
 declarations=json.loads((s/'run287-read-declarations.json').read_text());assert all(d['model']=='gpt-6.1-sol'and d['streaming']is True for d in declarations);assert 'downloadUrl'in declarations[-1]['description']or 'downloadUrl'in json.dumps(declarations[-1]['parameters'])
result={'status':'passed','messages':82,'original79Messages':'exact all records','tools':[{'tool':task['tools'][0]['tool'],'input':state['input'],'source':ref,'downloadUrl':action}],'canonicalReference':canonical,'namedHttp':{'status':200,'bytes':len(actual),'headers':headers},'nativeFileName':ref['filename'],'nativeBytes':len(expected),'bundle':bundle,'actualReadDeclaration':'accurate Sol streaming, named URL instruction present'};(s/'candidate-acceptance.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','nativeFilename':ref['filename'],'bytes':len(actual),'bundle':bundle},ensure_ascii=False))

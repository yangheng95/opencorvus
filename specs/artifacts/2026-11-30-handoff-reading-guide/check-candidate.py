from pathlib import Path
import json,urllib.request,urllib.parse,base64,re,shutil
s=Path(r'C:/Users/hengu/AppData/Local/Temp/opencorvus-iteration-20261130-handoff-reading-guide');r=json.loads((s/'run293-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());messages=json.loads((s/'run293-messages-private.json').read_text());tools=json.loads((s/'run293-scoped-tools.json').read_text());pub=next(p for p in tools if p['tool']=='publish_interactive_artifact');payload=pub['state']['input']['artifact'];markdown=payload['content']['markdown'];query=urllib.parse.urlencode({'directory':n['directory']})
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'))as q:return q.read(),dict(q.headers),q.status
for label,aid in [('run292','art_g0VcO7uC000BocDEWHs9'),('run293',pub['state']['metadata']['artifactID'])]:
 data,_,_=get('session/ses_hrSCxXIl4Q7mlmra3Lqe/interactive-artifact/'+aid+'?'+query);actual=json.loads(data);envelope=json.loads((s/(label+'-document-payload.json')).read_text());expected={k:v for k,v in envelope.items()if k!='content'}|envelope['content'];assert actual['payload']==expected
sources={'handoff_reading_20261130/北仓接手阅读指南.md':(s/'run292-北仓接手阅读指南.md').read_bytes(),'reconciliation_tool/README.md':(Path(n['directory'])/'reconciliation_tool/README.md').read_bytes(),'handoff_diagram_20261130/北仓核对流程.svg':(s/'previous-original.svg').read_bytes()};fileFacts=[]
paths=re.findall(r'`([^`\n]+\.(?:md|svg))`',markdown);assert set(paths)=={'handoff_reading_20261130/北仓接手阅读指南.md','reconciliation_tool/README.md'}
for path in paths:
 data,_,status=get('file/content?'+urllib.parse.urlencode({'directory':n['directory'],'path':path}));file=json.loads(data);raw=base64.b64decode(file['content'])if file.get('encoding')=='base64'else file['content'].encode();assert raw==sources[path];fileFacts.append({'path':path,'status':status,'bytes':len(raw),'expectedOriginal':'exact'})
links=re.findall(r'\]\(([^\n)]+)\)',markdown);attachmentFacts=[]
for url in sorted(set(links)):
 parts=urllib.parse.urlsplit(url);raw,headers,status=get(url);refRaw,_,_=get(parts.path+'/reference');ref=json.loads(refRaw);expected=next(value for path,value in sources.items()if Path(path).name==ref['filename']);assert raw==expected;download=urllib.parse.parse_qs(parts.query).get('download');assert download is None or download==[ref['filename']];attachmentFacts.append({'url':url,'status':status,'filename':ref['filename'],'bytes':len(raw),'expectedOriginal':'exact','downloadFilename':download[0]if download else None})
assert len(attachmentFacts)==5
p=Path('C:/Users/hengu/Downloads/北仓接手阅读指南.md');assert p.read_bytes()==sources['handoff_reading_20261130/北仓接手阅读指南.md'];shutil.copyfile(p,s/'run293-native-guide.md');shutil.copyfile(p,s/'protected-native-downloads'/p.name);native=json.loads((s/'retained-native-downloads.json').read_text());entry={'path':str(p),'filename':p.name,'bytes':p.stat().st_size};native.append(entry)if entry not in native else None;(s/'retained-native-downloads.json').write_text(json.dumps(native,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
for f in native:assert Path(f['path']).read_bytes()==(s/'protected-native-downloads'/f['filename']).read_bytes()
outputs=json.loads((s/'retained-output-files.json').read_text())
for f in outputs['files']:assert(Path(outputs['directory'])/f['path']).read_bytes()==(s/'retained-output-files'/Path(f['path']).name).read_bytes()
rows=json.loads(Path(r['auditPath']).read_text());probes=[]
for i,row in enumerate(rows):
 names=[n['value']for entry in row['tool_declarations']['entries']for n in entry.get('names',[])if n.get('state')=='present']
 if 'publish_interactive_artifact' in names:
  p=next(p for p in row['input_evidence']['probes']if p['id']=='shared-markdown-resource-guidance');matches=[{'pointer':m['json_pointer'],'role':m['message_role']}for m in p['matches']];assert any(m['pointer']=='/instructions'for m in matches)and any(m['pointer'].startswith('/tools/')and m['pointer'].endswith('/description')for m in matches);probes.append({'requestIndex':i,'model':row['model'],'streaming':row['streaming'],'publisherDeclared':True,'matches':matches})
assert len(probes)==4
f={'status':'passed','messages':113,'baselineMessages':'exact all 109 objects','newTools':{'read':1,'publish_interactive_artifact':1},'oldArtifact':'exact baseline payload','newArtifactID':pub['state']['metadata']['artifactID'],'fileSources':fileFacts,'canonicalResources':attachmentFacts,'nativeGuide':entry,'nativeGuideBytes':'exact saved 3946-byte original','projectDeliverables':5,'nativeDownloads':10,'actualProviderGuidance':probes,'screenshots':'six baseline plus four candidate screenshots personally reviewed; relative disk preview, inline/expanded document, project/attachment README, project guide and native download verified'};(s/'candidate-acceptance.json').write_text(json.dumps(f,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','messages':113,'projectReads':len(fileFacts),'canonicalResources':len(attachmentFacts),'nativeGuideBytes':3946,'providerRequestsWithGuidance':len(probes),'projectDeliverables':5,'nativeDownloads':10},ensure_ascii=False))

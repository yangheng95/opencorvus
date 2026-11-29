from pathlib import Path
import json,copy,urllib.request,urllib.parse,collections,shutil
s=Path(__file__).parent;r=json.loads((s/'run295-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());sid='ses_hDELRyyuMRRQqtfWjNCI';query=urllib.parse.urlencode({'directory':n['directory']})
def get(route):
 with urllib.request.urlopen(r['url']+route.lstrip('/'),timeout=30)as response:return response.read(),dict(response.headers),response.status
m=json.loads((s/'run295-messages-private.json').read_text());old=json.loads((s/'run294-messages-private.json').read_text());assert m[:len(old)]==old
assert m[-1]['info'].get('finish')=='stop'
t=json.loads((s/'run295-scoped-tools.json').read_text());assert all(p['state']['status']=='completed'for p in t)
a=next(p['state']['input']for p in t if p['tool']=='work_artifact_author');b=json.loads((s/'run294-original-author-plan.json').read_text());ac=copy.deepcopy(a);bc=copy.deepcopy(b);ac.pop('filename');bc.pop('filename');widths=[p.pop('column_widths_twips')for p in ac['paragraphs']if p['kind']=='table'];assert ac==bc and widths==[[1800,4904,1600]]
inspections=[json.loads(p['state']['output'])for p in t if p['tool']=='work_artifact_inspect'];assert [[tb['columnWidthsTwips']for tb in i['content']['data']['tables']]for i in inspections]==[[[2768,2768,2768]],[[1800,4904,1600]]]
d=next(json.loads(p['state']['output'])for p in t if p['tool']=='work_artifact_deliver');assert len(d['renders'])==1;aid=d['artifactID'];art=json.loads(get('session/'+sid+'/interactive-artifact/'+aid+'?'+query)[0]);assert art['payload']['renderer']=='file-preview@1'
resources=[]
for label,ref in [('source',d['source']),('preview',d['preview']),('render-page-1',d['renders'][0])]:
 raw,headers,status=get(ref['url']);assert len(raw)==ref['size'];suffix={'source':'.docx','preview':'.pdf','render-page-1':'.png'}[label];(s/('run295-'+label+suffix)).write_bytes(raw);resources.append({'kind':label,'reference':ref,'httpStatus':status,'headers':headers,'bytes':len(raw)})
for ref in [json.loads((s/'run294-delivery-output.json').read_text())['source'],json.loads((s/'run294-delivery-output.json').read_text())['preview']]:
 raw,_,_=get(ref['url']);filename='run294-source.docx'if ref['filename'].endswith('.docx')else'run294-preview.pdf';assert raw==(s/filename).read_bytes()
for label,aid in [('first','art_g0VcOEVv500CrFmn6YbV'),('review','art_g0VcOGWk500iChJi4DFT')]:
 actual=json.loads(get('session/'+sid+'/interactive-artifact/'+aid+'?'+query)[0])
 baseline_tools=json.loads((s/'run294-scoped-tools.json').read_text())
 if label=='review':
  envelope=next(p['state']['input']['artifact']for p in baseline_tools if p['tool']=='publish_interactive_artifact');expected={k:v for k,v in envelope.items()if k!='content'}|envelope['content']
 else:
  title=next(p['state']['input']['title']for p in baseline_tools if p['tool']=='work_artifact_deliver');expected={'schemaVersion':'1','title':title,'renderer':'file-preview@1','kind':'pdf','source':json.loads((s/'run294-delivery-output.json').read_text())['preview']}
 assert actual['payload']==expected
 (s/('run295-preserved-'+label+'-artifact.json')).write_text(json.dumps(actual,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
(s/'run295-office-tools.json').write_text(json.dumps([p for p in t if p['tool'].startswith('work_artifact_')],ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run294-office-tools.json').write_text(json.dumps([p for p in json.loads((s/'run294-scoped-tools.json').read_text())if p['tool'].startswith('work_artifact_')],ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run295-delivery-output.json').write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run295-delivery-resource-facts.json').write_text(json.dumps(resources,ensure_ascii=False,indent=2)+'\n',encoding='utf8');(s/'run295-final-answer.md').write_text('\n\n'.join(p['text']for p in m[-1]['parts']if p.get('type')=='text')+'\n',encoding='utf8');(s/'run295-author-plan.json').write_text(json.dumps(a,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
facts={'status':'passed','sessionID':sid,'messages':len(m),'old22Messages':'exact complete message objects','tools':dict(collections.Counter(p['tool']for p in t)),'allTools':'completed','originalPlan':'all original blocks and literal cells exact except new filename and explicit grid','oldWidthsTwips':[2768,2768,2768],'newWidthsTwips':[1800,4904,1600],'pages':1,'newArtifactID':d['artifactID'],'sourceBytes':d['source']['size'],'previewBytes':d['preview']['size'],'oldCanonicalSourceAndPDF':'exact original bytes'}
(s/'candidate-content-acceptance.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(facts,ensure_ascii=False))

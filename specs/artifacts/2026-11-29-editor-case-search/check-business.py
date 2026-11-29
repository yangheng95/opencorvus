from pathlib import Path
import collections,json,urllib.parse,urllib.request
s=Path(__file__).parent;r=json.loads((s/'run272-runtime.json').read_text());n=json.loads((s/'business-north.json').read_text());sid='ses_hrSCxXIl4Q7mlmra3Lqe'
def get(route,**params):
 with urllib.request.urlopen(r['url']+route+'?'+urllib.parse.urlencode({'directory':n['directory'],**params}),timeout=30) as response:
  assert response.status==200;return json.load(response)
m=get('session/'+sid+'/message');old=json.loads((s/'run271-messages.json').read_text());assert len(m)==29 and len(old)==25 and m[:25]==old and m[-1]['info']['finish']=='stop'
tools=[p for row in m for p in row['parts'] if p['type']=='tool'];assert dict(collections.Counter(p['tool'] for p in tools))=={'read':7,'publish_interactive_artifact':2} and all(p['state']['status']=='completed' for p in tools)
owned=json.loads((s/'owned-input.json').read_text());original=(s/'owned-input.txt').read_text(encoding='utf8');assert Path(owned['path']).read_bytes()==(s/'owned-input.txt').read_bytes()
file=get('file/content',path=owned['filename']);assert file['type']=='text' and file['content']==original
baseline_answer='\n'.join(p['text'] for p in old[-1]['parts'] if p['type']=='text');assert baseline_answer.splitlines()[0]==original.splitlines()[0] and 'N07' in baseline_answer and '第8行真实原始金额' in baseline_answer
artifacts=[]
for p in tools:
 if p['tool']!='publish_interactive_artifact':continue
 metadata=p['state']['metadata'];artifact=get('session/'+sid+'/interactive-artifact/'+metadata['artifactID']);payload=artifact['payload'];renderer=payload['renderer'];assert renderer==metadata['renderer']
 if renderer=='code@1':
  assert payload['editable'] is False and payload['filename']==owned['filename'] and payload['source']==original.removesuffix('\n')
  fact={'id':metadata['artifactID'],'renderer':renderer,'source':'all four original lines exact; artifact omits source file terminal LF','editable':False}
 else:
  assert renderer=='diff@1' and payload['original']==original.removesuffix('\n')
  expected=original.removesuffix('\n').replace('待补数据：第8行真实原始金额','待补数据：先取得第8行真实原始金额，再继续核对')
  assert payload['modified']==expected
  fact={'id':metadata['artifactID'],'renderer':renderer,'original':'all four original lines exact; artifact omits source file terminal LF','modified':'only third line changed to the requested review proposal'}
 artifacts.append(fact);(s/(metadata['artifactID']+'-public.json')).write_text(json.dumps(artifact,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
assert len(artifacts)==2
draft=get('work-ledger/selection/session/ses_hv2NURk6bojDsm3PR4FS');previous=json.loads((s.parent/'opencorvus-iteration-20261129-local-case-search/business-facts.json').read_text(encoding='utf8'))['draft']
assert draft['archived']==previous['archived'] and draft['pendingPromptText']==previous['pendingPromptText'] and draft['taskStats']=={'total':0,'running':0,'inactive':0}
answer='\n'.join(p['text'] for p in m[-1]['parts'] if p['type']=='text');assert 'N07' in answer and '第8行真实原始金额' in answer
result={'status':'passed','conversation':{'id':sid,'naturalMessages':29,'priorMessagesExactlyRetained':25,'tools':{'read':7,'publish_interactive_artifact':2},'finish':'stop','lastAnswer':answer},'originalFile':{'bytes':112,'diskAndPublicRead':'exact original including terminal LF'},'artifacts':artifacts,'draft':'original archive time, saved request and zero Tasks unchanged','visualReview':'19 real desktop captures personally reviewed; 17 final evidence and two explicitly retained intermediate frames, file modes and original position, temporary unsaved replacement and undo, real read-only code and both Diff panes','limits':['The editor retains native NFKD before pinned simple case folding; this includes compatibility equivalences beyond plain literal substring search.','Regular expressions retain native JavaScript matching rules rather than using the literal-search fold.','ResourceTextPreview and Notebook share the same code path but were not separately exercised on the desktop this batch.','Model-created code and diff preserve all four source lines but omit the terminal LF; these review artifacts are not claimed as byte-identical file copies.']}
(s/'business-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','messages':29,'retained':25,'reads':7,'publishedArtifacts':artifacts,'originalFileBytes':112},ensure_ascii=False))

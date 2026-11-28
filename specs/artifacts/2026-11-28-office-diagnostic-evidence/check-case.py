from pathlib import Path
from decimal import Decimal
import json,re,sqlite3,urllib.request
s=Path(__file__).parent
def read(name):return json.loads((s/name).read_text(encoding='utf8'))
r=read('run177-runtime.json');task=read('live-task.json');messages=read('live-messages.json')
parts=[p for m in messages for p in m['parts']]
tool=next(p for p in parts if p['type']=='tool' and p['tool']=='work_artifact_validate')
failure=tool['state']['failure'];report=failure['data']['canonical_error_metadata']['evidence']['report']
baseline=read('baseline-native-issues.json')['results'][0]['report']['data']
assert failure['name']=='WorkArtifactRuntimeError' and report==baseline and report['count']==31
assert messages[-1]['info']['finish']=='stop'
c=sqlite3.connect((Path(r['root'])/'runtime/data/opencorvus.db').as_uri()+'?mode=ro',uri=True)
stored=json.loads(c.execute('SELECT data FROM tool_part_outcome WHERE request_part_id=?',(tool['id'],)).fetchone()[0])
assert stored['outcome']=='failed' and stored['failure']==failure
outbound=[]
for request in read('run177-actual-tool-outputs.json'):
    for output in request['outputs']:
        if output['callID']!=tool['callID']:continue
        assert request['model']=='gpt-6.1-sol' and request['streaming'] is True
        rendered=json.loads(output['output'])['error']
        data=json.loads(rendered.split('; data=',1)[1])
        assert data['canonical_error_metadata']['evidence']['report']==baseline
        outbound.append({'requestIndex':request['requestIndex'],'callID':output['callID'],'fullReport':'exact native report','characters':len(rendered)})
assert len(outbound)==2
answer='\n'.join(p['text'] for p in messages[-1]['parts'] if p['type']=='text')
actual_rows=[ [v.strip().strip('`') for v in line.strip().strip('|').split('|')] for line in answer.splitlines() if re.match(r'^\| O\d+ \|',line)]
expected=[]
for issue in baseline['issues']:
    geometry=re.fullmatch(r'text overflow: (\d+) lines at ([\d.]+)pt need (\d+)pt, usable (\d+)pt\. suggest.height=([\d.]+)cm',issue['message'])
    assert geometry,issue
    expected.append([issue['id'],issue['path'],*geometry.groups()])
assert len(actual_rows)==len(expected)==31
for actual,wanted in zip(actual_rows,expected):
    assert len(actual)==7 and actual[:2]==wanted[:2]
    assert [Decimal(v) for v in actual[2:]]==[Decimal(v) for v in wanted[2:]],(actual,wanted)
with urllib.request.urlopen(r['url'].rstrip('/')+tool['state']['input']['source_url'],timeout=30) as response:source=response.read()
assert source==(s/'baseline-1.pptx').read_bytes() and len(source)==11480
(s/'final-answer.md').write_text(answer+'\n',encoding='utf8')
(s/'current-failure.json').write_text(json.dumps(tool,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
result={'status':'passed','sessionID':task['sessionID'],'messages':len(messages),'finish':'stop','nativeIssues':31,'completePersistedReport':'exact native report','actualModelToolOutputs':outbound,'answerRows':31,'matchedFieldsPerRow':['issueID','nativeShapePath','lineCount','fontPt','needPt','usablePt','suggestHeightCm'],'sourceBytes':len(source),'source':'exact unchanged original','tools':[{'name':p['tool'],'status':p['state']['status']} for p in parts if p['type']=='tool'],'lastIssue':baseline['issues'][-1],'oldTruncatedMessageCharacters':len(read('original-failure-part.json')['state']['failure']['message']),'currentSummaryCharacters':len(failure['message'])}
(s/'case-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(result,ensure_ascii=False))

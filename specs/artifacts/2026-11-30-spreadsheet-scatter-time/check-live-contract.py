from pathlib import Path
import json,re
s=Path(__file__).parent;repo=Path('D:/myhexin-local/opencorvus')
def read(n):return json.loads((s/n).read_text(encoding='utf8'))
m=read('run325-messages-private.json');resource=next(p for x in m[86:]for p in x['parts']if p['type']=='tool'and p['tool']=='skill'and p['state']['input'].get('file')=='references/office-spreadsheet.md')
source=(repo/'packages/opencorvus/src/skill/builtin/work-artifacts/references/office-spreadsheet.md').read_text(encoding='utf8')
numbered=re.findall(r'^\d+: (.*)$',resource['state']['output'],re.M);actual='\n'.join(numbered)+'\n';assert actual==source
declarations=read('run325-spreadsheet-declarations.json');observed=[]
for request in declarations:
 for declaration in request['declarations']:
  schema=declaration['schema']
  if schema['properties']['profile'].get('const')!='office.spreadsheet@1':continue
  def visit(node):
   if isinstance(node,dict):
    if'chart_type'in node.get('properties',{}):observed.append({'request':request['requestIndex'],'chartTypes':node['properties']['chart_type']['enum']})
    for v in node.values():visit(v)
   elif isinstance(node,list):
    for v in node:visit(v)
  visit(schema)
assert observed and all(x['chartTypes']==['column','line','scatter']for x in observed)
tool_outputs=read('run325-actual-tool-outputs.json');sent=[]
for request in tool_outputs:
 for output in request['outputs']:
  if output['callID']==resource['callID']:
   raw=output['output'];sent.append({'request':request['requestIndex'],'kind':type(raw).__name__,'canonicalTextIncluded':resource['state']['output']in(raw if isinstance(raw,str)else json.dumps(raw,ensure_ascii=False))})
assert sent and all(x['canonicalTextIncluded']for x in sent)
facts={'status':'passed','model':'openai/gpt-6.1-sol','streaming':True,'resource':'references/office-spreadsheet.md','actualSkillLines':len(numbered),'actualSkillOutput':'exact canonical source after removing actual tool line-number presentation','actualProviderInput':'same actual completed Skill call result included in subsequent streaming requests','schemaRevision':'work-artifact-office@19','declarations':observed,'skillResultRequests':sent,'projectionGenerator':read('builtin-payload-investigation.json')}
(s/'run325-live-contract-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','actualSkillLines':len(numbered),'actualSchemaRequests':len(observed),'actualSkillResultRequests':len(sent)}))

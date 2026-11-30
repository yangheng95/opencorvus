from pathlib import Path
import json,re
s=Path(__file__).parent;repo=Path(r'D:/myhexin-local/opencorvus');m=json.loads((s/'run327-messages-private.json').read_text(encoding='utf8'))
parts=[p for x in m[108:]for p in x['parts']if p['type']=='tool'];resource=next(p for p in parts if p['tool']=='skill'and p['state']['input'].get('file')=='references/office-document.md')
source=(repo/'packages/opencorvus/src/skill/builtin/work-artifacts/references/office-document.md').read_text(encoding='utf8');numbered=re.findall(r'^\d+: (.*)$',resource['state']['output'],re.M);assert '\n'.join(numbered)+'\n'==source
observed=[]
for req in json.loads((s/'run327-spreadsheet-declarations.json').read_text(encoding='utf8')):
 for decl in req['declarations']:
  schema=decl['schema']
  if schema['properties']['profile'].get('const')!='office.document@1':continue
  def visit(x):
   if isinstance(x,dict):
    p=x.get('properties',{})
    if p.get('kind',{}).get('const')=='list':observed.append({'request':req['requestIndex'],'listTypes':p['list_type']['enum'],'items':p['items'],'required':x['required']})
    for y in x.values():visit(y)
   elif isinstance(x,list):
    for y in x:visit(y)
  visit(schema)
assert observed and all(x['listTypes']==['numbered','bullet']for x in observed)
sent=[]
for req in json.loads((s/'run327-actual-tool-outputs.json').read_text(encoding='utf8')):
 for output in req['outputs']:
  if output['callID']==resource['callID']:
   raw=output['output'];assert resource['state']['output']in(raw if isinstance(raw,str)else json.dumps(raw,ensure_ascii=False));sent.append(req['requestIndex'])
assert sent
facts={'status':'passed','schemaRevision':'work-artifact-office@20','model':'openai/gpt-6.1-sol','streaming':True,'resource':'references/office-document.md','actualSkillLines':len(numbered),'declarations':observed,'exactSkillResultRequests':sent,'generated':json.loads((s/'generated-skill-facts.json').read_text())};(s/'run327-live-contract-facts.json').write_text(json.dumps(facts,indent=2)+'\n',encoding='utf8');print({'status':'passed','skillLines':len(numbered),'schemaRequests':len(observed),'actualSkillResultRequests':len(sent)})

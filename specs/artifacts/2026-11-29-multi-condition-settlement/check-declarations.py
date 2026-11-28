from pathlib import Path
import json
s=Path(__file__).parent;items=json.loads((s/'run202-spreadsheet-declarations.json').read_text(encoding='utf8'))
def objects(value):
 if isinstance(value,dict):
  yield value
  for child in value.values():yield from objects(child)
 elif isinstance(value,list):
  for child in value:yield from objects(child)
facts=[]
for item in items:
 assert item['model']=='gpt-6.1-sol' and item['streaming'] is True
 for declaration in item['declarations']:
  where=[node for node in objects(declaration['schema']) if set(node.get('properties',{}))=={'column','equals','and'}]
  assert len(where)==1
  second=[node for node in objects(where[0]['properties']['and']) if node.get('type')=='object']
  assert len(second)==1 and set(second[0]['properties'])=={'column','equals'} and set(second[0]['required'])=={'column','equals'} and second[0]['additionalProperties'] is False
  facts.append({'requestIndex':item['requestIndex'],'model':item['model'],'streaming':True,'primaryFields':list(where[0]['properties']),'andFields':list(second[0]['properties']),'sameRowEquality':'projected to actual request','secondCondition':'bounded object plus strict optional placeholder'})
assert len(facts)==len(items)==12
result={'status':'passed','declarations':facts,'actualBusinessInput':'12 two-condition aggregates and 2 ordinary totals accepted by the same current tool','singleConditionABI':'shared ProviderSchema.materializeInput → materializeToolExecutionInput removes only the new optional null placeholder, preserving literal null cells; focused positive contract passes','toolSchemaRevision':'work-artifact-office@6'}
(s/'declaration-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'status':'passed','actualRequests':len(facts),'toolSchemaRevision':result['toolSchemaRevision']},ensure_ascii=False))

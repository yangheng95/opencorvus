from pathlib import Path
from decimal import Decimal
import csv,hashlib,json,shutil,sys,urllib.request,urllib.parse
sys.path.insert(0,str(Path(__file__).parent.parent/'opencorvus-iteration-20261127-sales-workbook/checker-libs'))
import openpyxl
s=Path(__file__).parent;r=json.loads((s/'run202-runtime.json').read_text(encoding='utf8'));task=json.loads((s/'live-task.json').read_text(encoding='utf8'))
def get(route,directory=None):
 url=r['url'].rstrip('/')+route
 if directory:url+='?'+urllib.parse.urlencode({'directory':directory})
 with urllib.request.urlopen(url,timeout=30) as response:assert response.status==200;return response.read()
messages=json.loads(get('/session/'+task['sessionID']+'/message',task['directory']))
assert messages[0]['parts'][0]['text']==(s/'task-prompt.txt').read_text(encoding='utf8')
assert messages[-1]['info']['finish']=='stop'
for message in messages:
 if message['info']['role']=='assistant':assert message['info']['providerID']=='openai' and message['info']['modelID']=='gpt-6.1-sol' and message['info']['path']['cwd']==task['directory']
tools=[p for m in messages for p in m['parts'] if p['type']=='tool']
assert all(p['state']['status']=='completed' for p in tools)
assert {p['tool'] for p in tools}=={'skill','read','work_artifact_author','work_artifact_inspect','work_artifact_validate','work_artifact_deliver','memory'}
episode=next(p['state'] for p in tools if p['tool']=='memory')
assert episode['input']['kind']=='episode' and episode['input']['key']=='settlement-status-workbook-delivered'
authors=[p for p in tools if p['tool']=='work_artifact_author'];assert len(authors)==1
author=authors[0]['state'];plan=author['input'];source=json.loads(author['output'])['source']
delivery=json.loads(next(p['state']['output'] for p in reversed(tools) if p['tool']=='work_artifact_deliver'))
assert delivery['source']==source
inspected=json.loads(next(p['state']['output'] for p in tools if p['tool']=='work_artifact_inspect'))
assert inspected['source']==source and len(plan['sheets'])==1 and len(inspected['content']['data']['sheets'])==1
sheet=plan['sheets'][0];assert sheet['name']=='类型状态' and sheet['columns']==['记录编号','类型','状态','金额','汇总类型','汇总状态','汇总金额','数值笔数']
rows=list(csv.reader((s/'settlement-status.csv').read_text(encoding='utf8').splitlines()))[1:]
assert len(rows)==8 and [row[:4] for row in sheet['rows'][:8]]==[[*row[:3],float(row[3]) if row[3] else None] for row in rows]
cells={cell['address']:cell for cell in inspected['content']['data']['sheets'][0]['cells']}
combinations=[('普通订单','已结算'),('普通订单','待结算'),('退款','已处理'),('退款','待处理'),('免费样品','已结算'),('未出现','已结算')]
formulas=[]
for index,(kind,status) in enumerate(combinations,10):
 values=[Decimal(row[3]) for row in rows if row[1]==kind and row[2]==status and row[3]!='']
 assert sheet['rows'][index-2][4:6]==[kind,status]
 for col,value,operation,conversion,fmt in [('G',sum(values,Decimal(0)),'SUM','N(D2:D9)','0.00'),('H',Decimal(len(values)),'COUNT','--ISNUMBER(D2:D9)','0')]:
  planned=sheet['rows'][index-2][ord(col)-65]['formula']
  assert planned=={'function':operation,'column':4,'start_row':2,'end_row':9,'where':{'column':2,'equals':kind,'and':{'column':3,'equals':status}}}
  cell=cells[f'{col}{index}'];expected=f'SUMPRODUCT(--(B2:B9="{kind}"),--(C2:C9="{status}"),{conversion})'
  assert cell['formula']==expected and cell['type']=='Number' and cell['evaluated'] is True and cell['numberFormat']==fmt
  assert Decimal(cell['computedValue'])==value
  formulas.append({'address':f'{col}{index}','formula':expected,'computedValue':str(value),'numberFormat':fmt})
values=[Decimal(row[3]) for row in rows if row[3]!='']
for col,value,formula,fmt in [('G',sum(values),'SUM(D2:D9)','0.00'),('H',Decimal(len(values)),'COUNT(D2:D9)','0')]:
 cell=cells[f'{col}16'];assert cell['formula']==formula and Decimal(cell['computedValue'])==value and cell['evaluated'] is True and cell['numberFormat']==fmt
 formulas.append({'address':f'{col}16','formula':formula,'computedValue':str(value),'numberFormat':fmt})
actual_formulas=[cell for cell in cells.values() if 'formula' in cell];assert len(actual_formulas)==14
review=s/'business-review';review.mkdir(exist_ok=True)
resources=[]
for ref,name in [(source,source['filename']),(delivery['preview'],'final-preview.pdf'),*[(ref,f"final-page-{ref['page']}.png") for ref in delivery['renders']]]:
 data=get(ref['url']);assert len(data)==ref['size'] and hashlib.sha256(data).hexdigest()==ref['sha']
 assert json.loads(get(ref['url']+'/reference'))=={key:ref[key] for key in ['sha','url','mime','size','filename']}
 (review/name).write_bytes(data);resources.append({'url':ref['url'],'name':name,'bytes':len(data),'httpStatus':200,'immutablePublishedIdentity':'verified'})
workbook=openpyxl.load_workbook(review/source['filename'],data_only=False);assert workbook.sheetnames==['类型状态'];ws=workbook['类型状态']
for i,row in enumerate(rows,2):
 assert [ws.cell(i,j).value for j in range(1,5)]==[*row[:3],float(row[3]) if row[3] else None]
 assert ws.cell(i,4).number_format==('0.00' if row[3] else 'General')
for item in formulas:assert ws[item['address']].value=='='+item['formula'] and ws[item['address']].number_format==item['numberFormat']
assert [ws.column_dimensions[col].width for col in 'ABCDEFGH']==sheet['column_widths']
baseline_task=json.loads((s/'baseline-task.json').read_text(encoding='utf8'));baseline=json.loads(get('/session/'+baseline_task['sessionID']+'/message',task['directory']));assert baseline==json.loads((s/'baseline-messages.json').read_text(encoding='utf8'))
assert (Path(task['directory'])/'settlement-status.csv').read_bytes()==(s/'settlement-status.csv').read_bytes()
(s/'actual-candidate-messages.json').write_text(json.dumps(messages,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
(s/'actual-author-input.json').write_text(json.dumps(plan,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
(s/'actual-delivery-output.json').write_text(json.dumps(delivery,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
shutil.copyfile(review/source['filename'],review/'recalculation.xlsx')
result={'status':'passed','sessionID':task['sessionID'],'messages':len(messages),'finish':'stop','tools':[{'tool':p['tool'],'status':p['state']['status']} for p in tools],'source':source,'sourceRows':8,'numericAmounts':7,'netAmount':str(sum(values)),'formulaCells':formulas,'nativeFormulaCells':len(formulas),'columnWidths':sheet['column_widths'],'resources':resources,'sourceInput':'exact original 271 bytes','baselineConversation':'exact original six messages','independentWorkbook':'openpyxl original source values, types, formulas, number formats and widths verified','fileChooser':'not used: input is an owned project file'}
(s/'business-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k not in ['formulaCells','source','resources']},ensure_ascii=False))

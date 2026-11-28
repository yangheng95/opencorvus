from pathlib import Path
from decimal import Decimal
import csv,json
s=Path(__file__).parent;rows=list(csv.DictReader((s/'settlement-status.csv').read_text(encoding='utf8').splitlines()))
data=json.loads((s/'two-condition-read.txt').read_text(encoding='utf8'))
cells={c['path'].rsplit('/',1)[1]:c for row in data['data']['results'][0]['children'] for c in row['children']}
groups=[('普通订单','已结算'),('普通订单','待结算'),('退款','已处理'),('退款','待处理'),('免费样品','已结算'),('未出现','已结算')]
expectations=[]
for i,(kind,status) in enumerate(groups,11):
 values=[Decimal(r['金额']) for r in rows if r['类型']==kind and r['状态']==status and r['金额']!='']
 for col,value,conversion in [('G',sum(values,Decimal(0)),'N(D2:D9)'),('H',Decimal(len(values)),'--ISNUMBER(D2:D9)')]:
  formula=f'SUMPRODUCT(--(B2:B9="{kind}"),--(C2:C9="{status}"),{conversion})'
  cell=cells[f'{col}{i}'];fmt=cell['format'];assert fmt['formula']==formula and fmt['evaluated'] is True and fmt['type']=='Number'
  assert Decimal(fmt['computedValue'])==value and fmt['numberformat']==('0.00' if col=='G' else '0')
  expectations.append({'address':f'{col}{i}','formula':formula,'computedValue':str(value),'type':fmt['type'],'evaluated':fmt['evaluated']})
all_values=[Decimal(r['金额']) for r in rows if r['金额']!='']
for col,value,formula in [('G',sum(all_values),'SUM(D2:D9)'),('H',Decimal(len(all_values)),'COUNT(D2:D9)')]:
 fmt=cells[f'{col}17']['format'];assert Decimal(fmt['computedValue'])==value and fmt['formula']==formula and fmt['evaluated'] is True
batch=json.loads((s/'two-condition-batch.txt').read_text(encoding='utf8'));assert batch['success'] and len(batch['data']['results'])==70 and all(item['success'] for item in batch['data']['results'])
receipt=json.loads((s/'two-condition-read-receipt.json').read_text(encoding='utf8'));assert receipt['exitCode']==0 and receipt['sourceBytesRetained']
result={'status':'passed','runtime':'OfficeCLI1.0.158','managedFiles':5,'nativeBatchCommands':70,'sourceRows':8,'numericAmounts':len(all_values),'netAmount':str(sum(all_values)),'conditionalFormulaCells':expectations,'nativeFormulaCells':14,'sourceBytesRetained':True,'oracle':'Python Decimal independently reads actual source CSV; no host-calculated value enters workbook'}
(s/'native-probe-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({k:v for k,v in result.items() if k!='conditionalFormulaCells'},ensure_ascii=False))

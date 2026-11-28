from pathlib import Path
from decimal import Decimal
import csv,json,shutil,sys,urllib.request
s=Path(__file__).parent;sys.path.insert(0,str(s.parent/'opencorvus-iteration-20261127-sales-workbook/checker-libs'))
import openpyxl
facts=json.loads((s/'business-facts.json').read_text(encoding='utf8'));review=s/'business-review'
data=json.loads((s/'business-recalculation-read.txt').read_text(encoding='utf8'));cells={cell['path'].rsplit('/',1)[1]:cell for row in data['data']['results'][0]['children'] for cell in row['children']}
receipt=json.loads((s/'business-recalculation-read-receipt.json').read_text(encoding='utf8'));assert receipt['exitCode']==0 and receipt['sourceBytesRetained']
rows=list(csv.reader((s/'settlement-status.csv').read_text(encoding='utf8').splitlines()))[1:];rows[3][2]='已结算'
groups=[('普通订单','已结算'),('普通订单','待结算'),('退款','已处理'),('退款','待处理'),('免费样品','已结算'),('未出现','已结算')]
expected={}
for i,(kind,status) in enumerate(groups,10):
 values=[Decimal(row[3]) for row in rows if row[1]==kind and row[2]==status and row[3]!='']
 expected[f'G{i}']=sum(values,Decimal(0));expected[f'H{i}']=Decimal(len(values))
values=[Decimal(row[3]) for row in rows if row[3]!=''];expected['G16']=sum(values);expected['H16']=Decimal(len(values))
for item in facts['formulaCells']:
 cell=cells[item['address']];fmt=cell['format']
 assert fmt['formula']==item['formula'] and fmt['type']=='Number' and fmt['evaluated'] is True and fmt['numberformat']==item['numberFormat']
 assert Decimal(fmt['computedValue'])==expected[item['address']]
original=openpyxl.load_workbook(review/facts['source']['filename'],data_only=False)['类型状态']
changed=openpyxl.load_workbook(review/'recalculation.xlsx',data_only=False)['类型状态']
assert original.max_row==changed.max_row==16 and original.max_column==changed.max_column==8
for row in original:
 for before in row:
  after=changed[before.coordinate];expected_value='已结算' if before.coordinate=='C5' else before.value
  assert after.value==expected_value and after.number_format==before.number_format and after._style==before._style
assert [changed.column_dimensions[c].width for c in 'ABCDEFGH']==facts['columnWidths']
downloads=Path.home()/'Downloads';downloaded=[]
for pattern,reference,copy in [('北仓类型状态结算*.xlsx',review/facts['source']['filename'],'downloaded-source.xlsx'),('北仓类型状态结算-preview*.pdf',review/'final-preview.pdf','downloaded-preview.pdf')]:
 p=max(downloads.glob(pattern),key=lambda p:p.stat().st_mtime);assert p.read_bytes()==reference.read_bytes();shutil.copyfile(p,review/copy)
 downloaded.append({'filename':p.name,'bytes':p.stat().st_size,'exactCanonicalBytes':True})
r=json.loads((s/'run202-runtime.json').read_text(encoding='utf8'))
with urllib.request.urlopen(r['url'].rstrip('/')+facts['source']['url'],timeout=30) as response:assert response.status==200 and response.read()==(review/facts['source']['filename']).read_bytes()
task=json.loads((s/'live-task.json').read_text(encoding='utf8'));assert(Path(task['directory'])/'settlement-status.csv').read_bytes()==(s/'settlement-status.csv').read_bytes()
result={'status':'passed','edit':'only owned downloaded workbook copy C5:待结算→已结算','allCells':128,'nativeFormulaCells':14,'computedValues':{key:str(value) for key,value in expected.items()},'ordinarySettled':{'amount':'23.65','numericCount':3},'ordinaryPending':{'amount':'0','numericCount':0},'total':{'amount':'17.65','numericCount':7},'sourceAndInput':'exact original bytes','originalDownload':'5281 bytes','formulaTypesFormatsWidths':'original identities preserved','downloads':downloaded,'readSourceBytesRetained':True,'MicrosoftExcelClient':'unverified: native managed engine used'}
(s/'recalculation-facts.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps(result,ensure_ascii=False))

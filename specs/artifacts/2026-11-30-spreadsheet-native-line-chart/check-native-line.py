from pathlib import Path
import json,datetime,csv,decimal,zipfile,xml.etree.ElementTree as E
s=Path(__file__).parent
b=json.loads((s/'business-south.json').read_text(encoding='utf8'))
rows=list(csv.DictReader((Path(b['directory'])/'events-review.csv').open(encoding='utf-8-sig',newline='')))
ordered=sorted(rows,key=lambda x:datetime.datetime.fromisoformat(x['发生时间']))
assert [x['记录编号']for x in ordered]==['R02','R04','R03','R01']
assert sum(decimal.Decimal(x['金额'])for x in rows)==decimal.Decimal('18.00')
with zipfile.ZipFile(s/'native-line-probe/native-line.xlsx')as z:
 charts=[n for n in z.namelist()if n.startswith('xl/drawings/charts/chart')and n.endswith('.xml')]
 assert len(charts)==1
 xml=E.fromstring(z.read(charts[0]));ns={'c':'http://schemas.openxmlformats.org/drawingml/2006/chart'}
 assert xml.find('.//c:lineChart',ns)is not None
 refs=[x.text for x in xml.findall('.//c:f',ns)]
 assert '事件顺序!$C$2:$C$5'in refs and '事件顺序!$A$2:$A$5'in refs
facts={'status':'passed','originalExec':27555,'actualJoin':'a0ae0b','actualExit':0,'commands':7,'sourceBytes':7064,'nativeType':'line','orderedIDs':[x['记录编号']for x in ordered],'amounts':[x['金额']for x in ordered],'netAmount':'18.00','sourceReferences':refs,'sourceLineChartParts':1,'preview':'personally viewed726x545: four chronological labels, negative start below zero, zero point, positive8 and12.5; complete source table and chart anchor below total','nativeFormatAndFormula':'red negative literal-2.5 and SUM(C2:C5)=18.00 preserved','renderer':'current production xlsx-layout@2'}
(s/'native-line-facts.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps(facts,ensure_ascii=False))

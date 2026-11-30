# 多工作表PDF字体缩小证据

对应[调查、根因与完整验收](../../records/2026-11/2026-11-30-spreadsheet-pdf-scale.md)。同一10002字节原生工作簿在旧打印根下11pt缩为7.485957pt，唯一打印body块布局修复后四页均10.995pt，全部文字和各页物理尺寸保持。

- `baseline-published-facts.json`、`print-variant-facts.json`、`body-only-facts.json`及`postfix-print-facts.json`记录实际源/基线/最小变体/当前生产字体和纸张；`print-content-preservation.json`记录完整文字与矩形保持。
- `native-lifecycle-tests.txt`及`focused-validation.json`记录八表两图、952正向断言及真实文件字体检查；没有UI自动化。
- `run322-final-facts.json`、`run322-pdf-facts.json`和`run322-download-facts.json`记录实际Sol任务、同一原件、新四页PDF及两真实浏览器下载。`native-downloads/`为准确原下载二进制，保留浏览器正常(1)后缀。
- `visual-review.json`列出9张本人实际查看的桌面图和2张实际PDF栅格；`run322-notes-fit-page.jpg`在85%真实整页控件展示十行完整说明。上下文压缩中间截图未归档。
- `runtime-retirement.json`、`stream-facts-run322.json`与原句柄记录证明自有服务/页面退休、13准确模型流EOF及原运行实际退出0。
- `raw-evidence.zip`含50成员、原字节总计3223207；`raw-evidence-manifest.json`列出身份/长度。逐成员直接比较私有scratch原字节，展示文本副本仅归一换行。归档不含凭据、模型目录、私有数据库、完整历史消息/压缩上下文或原生交互HTML。

字体/几何度量是实际PDF文件输出检查；视觉结论来自本人真实页面交互与看图。原值/静态UTC排序/分类轴和固定数据范围保持，不宣称Excel客户端逐像素对齐或移动端交付。

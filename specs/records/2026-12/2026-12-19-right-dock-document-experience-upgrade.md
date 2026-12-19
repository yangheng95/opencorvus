# 右侧停靠栏文档操作体验调查与升级方案

2026-12-19 · Astra · 右侧停靠栏（Right Dock） · 调查与规格，待实施。证据基于工作区基线 `48dece7ad` 及当时已安装的依赖，行号指改动前的文件。

## Recall

用户原话为「关于文档的操作体验完整吗」「让astra调查做文档再实施」。

**还不完整。** 用户可以打开、查找、定位和下载多种文档，可以保存项目文本。但在预览里选中一段话后，聊天入口只认源码选区。表格能排序却无法把一次编辑送回草稿。磁盘比较能看见行内差异，却无法挑选其中一处修改。最先要补的是这些操作之间的数据传递。

### 边界与验收口径

- 本轮只新建本记录，增补 `specs/README.md` 和 `specs/records/2026-12/README.md`。保留已有条目和工作区变化。只做调查及文档检查，不改应用或测试，不提交、推送、重置或清理工作区。后文文件、命令和验收均为实施计划，未做界面验收。
- 按 `AGENTS.md` 与用户补充要求执行。每种内容只有一个写入方，每项功能只有一种实现。禁用后备路径、兼容层、平行草稿和隐形消息。人工智能（Artificial Intelligence，AI）批注进入可见输入框，用户确认发送。无新增模型调用、数据库迁移、任务调度、发布或后端路由需求。本次由 Astra 独立调查。
- 仅新增聚焦、正向、非用户界面（User Interface，UI）契约测试。禁止界面自动化、源码文案断言、组件渲染测试、快照和像素比对。层叠样式表（Cascading Style Sheets，CSS）只用现有设计令牌。所有新正文、反馈、快捷键提示、无障碍名称与数字在 `en-US` 和 `zh-CN` 对称，文件和引文保留原文。
- 每期独立构建，在隔离开发服务的 `/ui` 上以可见 Chromium 桌面窗口 `1480 × 920 @2x` 逐项交互，覆盖 Light/`en-US`、Dark/`zh-CN`。保存区域截图，人工复核、修正、再截图。记录真实输出与未通过项，静态检查不能替代实机证据。

### 阅读范围与全仓检索

下文 `C/`、`S/`、`U/`、`A/` 分别代表 `packages/overlay/src/components/`、`packages/overlay/src/services/`、`packages/overlay/src/utils/`、`C/interactive-artifact/`。未写前缀的 `styles/`、`i18n/`、`store/` 均相对 `packages/overlay/src/`。`B/` 为 `packages/opencorvus/src/`，`T/` 为 `packages/overlay/test/`。表中唯一路径的文件名沿用这里的目录。清单包含针对调用点与约束的节选核读。

| 范围 | 已核读文件 |
| --- | --- |
| 规范、现行契约、历史 | `AGENTS.md`、两级索引、`specs/current/architecture/07-panel-reactivity.md:417–425,1068–1091,1198–1210,1300–1319,1479–1486`、`07-panel.md:1096–1155,2840–2886,5027–5122,5313–5333`。追溯 `specs/records/` 下 `2026-10-31-markdown-local-images`、`2026-11-23-markdown-source-preview-reading-position`、`2026-11-27-report-diff-review`、`2026-11-28-pdf-fit-page`、`2026-12-19-right-dock-sota-phase6`、`2026-12-19-right-dock-deep-capabilities-astra` 同名日期记录 |
| 文件与写作 | `C/{FileEditorPane,FileExplorerPanel,ChatComposer,TextPart,MarkdownOutline,MarkdownDocumentImages,WorkspaceHtmlPreview,WorkspaceTablePreview,DiffView,ImagePreview}.tsx`、`C/ui/CodeEditor.tsx`、`C/ui/{code-editor-line-endings,clipboard-copy}.ts`、`C/text-part-model.ts`、`packages/overlay/src/{main.tsx,store/app.ts,store/conversation-ui.ts,i18n/en-US.json,i18n/zh-CN.json}`、`packages/overlay/src/styles/surfaces/{workspace,messages}.css` |
| 阅读器与产物 | `C/{PdfPreview,OfficePreview,SpreadsheetCellBar,SlideOverview,DocumentFind,FilePart,ZipPreview,ConversationArtifactInspector}.tsx`、`A/{TableArtifact,DocumentArtifact,SpreadsheetArtifact,PresentationArtifact,ArtifactFrame,ArtifactActions,FilePreviewArtifact,DiffArtifact}.tsx` |
| 服务与纯逻辑 | `S/{right-dock-chat-bridge,file-workbench,project-directory,api,clipboard,tauri-transport,host-transport,file-download,artifact-export,artifact-document-reference,artifact-document-images,delimited-text-table,markdown-render,markdown-render.worker,project-html}.ts`、`U/{markdown,markdown-section,file-reference,server-path,office-file,external-url,native,pdf-destination,pdf-match-range,inline-diff,text-comparison,text-line-endings}.ts`、`packages/util/src/{markdown-preview,interactive-artifact-limits,line-comparison}.ts` |
| 后端与检查器 | `B/server/routes/{app,file,attachment}.ts`、`B/server/{project-route-context,overlay-ui}.ts`、`B/file/index.ts`、`B/cli/{network,cmd/serve}.ts`、根及 `packages/{overlay,opencorvus}` 的 `package.json`、`bunfig.toml`、`test-preload.ts`、`packages/overlay/script/run-unit-tests.ts`、`packages/opencorvus/script/{check/architecture-index,docs/render-api-md}.ts`、`packages/overlay/script/check-renderer-public-surface.ts` |
| 契约样本 | `T/{right-dock-chat-bridge,clipboard-single-writer,file-workbench-mutation,markdown-section,pdf-destination,pdf-match-range,external-url-gate,delimited-text-table,artifact-table-csv,artifact-export,inline-diff,text-comparison,text-line-endings}.test.ts`、`packages/opencorvus/test/server/file-write-identity.test.ts` 的上传用例。仅查阅，未运行产品测试 |

全仓从 `FileRoutes`、`file/upload`、`uploadDroppedFiles`、`getSelectionContext`、`fromDocument`、`formatDocumentContextForChat`、`sendContextToChat`、`TextDiffView`、`diffWordsWithSpace`、`ClipboardItem`、`print` 及各阅读器引用反查定义、调用者、同义实现和记录。结果有三处直接影响边界。

1. `S/` 下没有独立的 `app.ts` 或 `file-explorer` 上传服务。前端 `store/app.ts` 管状态，`C/FileExplorerPanel.tsx:2404–2441` 收集结果，`S/file-workbench.ts:1088–1125` 写入。`ChatComposer.tsx:1511–1519` 处理的是会话附件。
2. `OfficePreview` 还在 `ConversationArtifactInspector.tsx:566`，`PdfPreview` 还在 `FilePart.tsx:44–49`、`ZipPreview.tsx:197`、`FilePreviewArtifact.tsx:60–62`。新增选区入口由有明确文档和会话归属的宿主提供。通用阅读器不自行推断项目、聊天目的地或写权限。
3. 现有聊天桥可格式化文件、终端、差异等上下文，查到的 Office 取选区调用在 `SpreadsheetCellBar.tsx:25`。未找到统一文档格式化器。`DiffArtifact.tsx:109–125` 的 CodeMirror MergeView、Git 分块暂存和编辑器磁盘比较是三个不同消费者，各自操作对象必须保持分离。

### 已安装应用程序接口（Application Programming Interface，API）实证

以 Overlay 实际解析的 `packages/overlay/node_modules/` 为准。根 `node_modules/@silurus/ooxml` 未直接铺设，包链接指向 `node_modules/.bun/@silurus+ooxml@0.91.2/node_modules/@silurus/ooxml`。核对包的 `package.json:46–54` 与 `dist/types/{docx,pptx,xlsx,node}.d.ts`。下表使用 Office Open XML（Office 开放式可扩展标记语言，OOXML）的 Word 文档（DOCX）、演示文稿（PPTX）和工作簿（XLSX）子入口。表列签名均为现有公开声明，页、幻灯片、工作表索引从零开始，界面显示加一。

| 实际对象和证据 | 可用签名及限制 |
| --- | --- |
| `DocxScrollViewer`，`docx.d.ts:2981–3010,3066–3072,3114–3131` | `constructor(container: HTMLElement, opts?: DocxScrollViewerOptions)`，`load(source: string \| ArrayBuffer): Promise<void>`，`getSelectionContext(options?: DocxSelectionContextOptions): DocxSelectionContext \| null`，`waitUntilLayoutComplete(): Promise<void>`，`scrollToPage(index: number, opts?: { behavior?: 'auto' \| 'smooth' }): void`，`findText(query: string, opts?: FindMatchesOptions): Promise<FindMatch<DocxMatchLocation>[]>`。`topVisiblePage`、`pageCount` 是数值属性。没有 `getOutline()` 或 `getHeadings()` |
| `DocxDocument`，`docx.d.ts:1732–1736,1880–1884,1902–1917,2007–2009,2346–2347,2531–2555,2730–2744,2793–2849,3066` | `static load(source: string \| ArrayBuffer, opts?: LoadOptions): Promise<DocxDocument>`，`get document(): DocxDocumentModel`，`collectPageRuns(pageIndex: number, opts?: CollectPageRunsOptions): Promise<DocxTextRunInfo[]>`，`getBookmarkPage(bookmarkName: string): number \| undefined`。`DocxScrollViewer.fromDocument(container: HTMLElement, document: DocxDocument, opts?: Omit<DocxScrollViewerOptions, keyof LoadOptions>): Omit<DocxScrollViewer, 'load'>`。正文 `body` 的 `type='paragraph'` 项有可选 `outlineLevel`、`paragraphId`、`bookmarks` 和 `runs` |
| `PptxPresentation`，`pptx.d.ts:2225–2249,2438–2492` | `static load(source: string \| ArrayBuffer, opts?: LoadOptions): Promise<PptxPresentation>`，`getNotes(slideIndex: number): string \| null`，`collectSlideRuns(slideIndex: number, width?: number): Promise<PptxTextRunInfo[]>`，`renderSlide(canvas: HTMLCanvasElement \| OffscreenCanvas, slideIndex: number, opts?: RenderSlideOptions): Promise<void>`。文本片段有 `text`、可选 `shapeId`。没有 `getSlideTitle()`，备注与首段都不能当作标题 |
| `PptxViewer`，`pptx.d.ts:2495–2514,2560–2583,2607–2620` | `static fromPresentation(canvas: HTMLCanvasElement, presentation: PptxPresentation, opts?: Omit<PptxViewerOptions, keyof LoadOptions>): Omit<PptxViewer, 'load'>`，`goToSlide(index: number): Promise<void>`，`getSelectionContext(options?: PptxSelectionContextOptions): PptxSelectionContext \| null`，`getNotes(slideIndex: number): string \| null`。`slideIndex`、`slideCount` 是数值属性 |
| `XlsxViewer extends XlsxViewerEngine`，`xlsx.d.ts:2719–2772,2800,2826–2836,2986–3021,3050–3061` | `constructor(container: HTMLElement, opts?: XlsxViewerOptions)`，`get sheetNames(): string[]`，`get sheetIndex(): number`，`goToSheet(index: number): Promise<void>`，`get selectionState(): XlsxSelectionState \| null`，`getSelectionContext(options?: XlsxSelectionContextOptions): XlsxSelectionContext \| null`，`copySelection(): Promise<XlsxCopyResult>`。表名是属性或 `onReady?: (sheetNames: string[]) => void`，没有 `getSheetNames()`。`kind='range'` 给出 `sheetName`、`sheetIndex`、`selection.areas`、`selection.activeCell`、`cells`、`truncated`。格有 `address.{row,col}`、`displayText`、`valueType`、`value`、可选 `formula`，读取上限用 `maxCells/maxTextCharacters` |

- `docx.d.ts:1592–1605,2650–2674,2711`、`pptx.d.ts:2271–2290,2356` 中，文本、元素、评论须按 `kind` 区分。`kind='text'` 才有 `text`、`runs`、`truncated`、`truncationReasons`，另有 `pageIndexes/paragraphIds` 或 `slideIndexes/shapeIds`。可限 `maxTextCharacters/maxRunLocators`。例如 `DocxScrollViewerOptions` 有 `onSelectionContextChange?: (context: DocxSelectionContext | null) => void`，PPTX、XLSX 同名回调各使用对应格式的上下文类型。DOCX 另有 `enableHyperlinks?: boolean` 与 `onHyperlinkClick?: (target: HyperlinkTarget) => void`，目标为 `{kind:'external',url:string} | {kind:'internal',ref:string,slideIndex?:number}`。
- **声明之外的限制**。`dist/document-QintGe_f.js:1` 的 `document` 读取器在模型留在 `worker` 时会抛错。`dist/docx-jsWqWCsu.js:1` 在缺少链接回调时有库内打开行为。实施选定 `mode:'main'` 并提供回调。直接在 Node.js 调用浏览器入口仍需 `Worker`，本轮改用该包正式的 `node.d.ts:3746–3779` 中 `materializeDocxDocument` 与 `openDocxDocument` 做纯数据核验。用 `@zip.js/zip.js` 在内存生成三段 Word 文档，显式层级 0、正文、层级 1，首尾同名。读得层级 `[0, undefined, 1]`，仅首段有 `paragraphId`。同一输入经 `renderPage(0,{onTextRun})` 得到 `story='body'`、路径 `[0]、[1]、[2]`。这是缺标识的具体样本，复杂分页、样式继承与浏览器回调仍须实测，生产不引入 Node.js 解析路径。

**便携式文档格式（Portable Document Format，PDF）。** `pdfjs-dist@5.4.394` 的 `types/src/display/api.d.ts:415–434,903–927,1384–1461,1570–1578` 声明 `getPage(pageNumber: number): Promise<PDFPageProxy>`（第一页传 1）、`getViewport({scale,rotation,offsetX,offsetY,dontFlip}?: GetViewportParameters): PageViewport`、`render` 的参数对象类型是 `RenderParameters`，返回 `RenderTask`。参数含必填 `canvas: HTMLCanvasElement | null`、`viewport: PageViewport` 及可选 `canvasContext`。正文和缩略图都能按独立比例调用 `page.render({canvas, viewport})`。任务有 `promise: Promise<void>`、`cancel(extraDelay?: number): void`，页有 `cleanup(resetStats?: boolean): boolean`，加载任务有 `destroy(): Promise<void>`（`api.d.ts:866–872`）。

`page.streamTextContent(...)` 返回 `ReadableStream`，`getTextContent(params?: getTextContentParameters): Promise<TextContent>`。`text_layer.d.ts:3–20,55–83` 的 `new TextLayer({textContentSource,container,viewport})` 接受流或 `TextContent`，有 `render(): Promise<any>`、`cancel(): undefined`、`textDivs: HTMLElement[]` 和 `textContentItemsStr: string[]`。选区由浏览器[读取实际选区](https://developer.mozilla.org/en-US/docs/Web/API/Window/getSelection)，文本层没有选区读取方法。`types/web/pdf_viewer.d.ts:463–470` 和 `pdf_thumbnail_viewer.d.ts:77–98` 描述另一个完整查看器及缩略图对象。现用 `PDFPageProxy` 不会自动虚拟化，不能把整套查看器再挂到现有页面旁。

**编辑、差异、表格和剪贴板。** `packages/overlay/package.json:34–43,57–60,70–81,93–103` 与实际安装版本核对如下。三期均无需新增依赖。

- CodeMirror 的 `@codemirror/state@6.7.1/dist/index.d.ts:1129–1141,1242` 提供 `replaceSelection`、`changeByRange`、`readOnly`。`@codemirror/view@6.43.14/dist/index.d.ts:798,836–838,874,917–933,1129,1202` 提供 `scrollDOM`、`dispatch(...specs: TransactionSpec[]): void`、`requestMeasure`、`lineBlockAtHeight`、`lineBlockAt`、`scrollIntoView`、`domEventHandlers`。`C/ui/CodeEditor.tsx:105–121,213–231,358–366,520–537` 目前只暴露查找、替换和定位，主选区文本截至 16,000 个代码单元。外部值通过 `@codemirror/merge` 算出变更并带行尾效果回写。
- `packages/util/src/markdown-preview.ts:1–9` 启用 GitHub 风格 Markdown（GitHub Flavored Markdown，GFM）和中日韩扩展。`marked@17.0.6/lib/marked.d.ts:16–19,106–110,184` 有 `Checkbox.checked`、`ListItem.task/checked`，`marked.esm.js:62` 默认复选框禁用。`micromark@4.0.2/index.d.ts:76–78` 提供源位置事件所需的 `parse/preprocess/postprocess`。`parse5@7.3.0/dist/index.d.ts:20–21,55–70` 提供树解析和序列化，清洗规则须由应用明确实现。
- `diff@8.0.3/libesm/diff/` 的 `word.d.ts:29–33`、`character.d.ts:13–17`、`array.d.ts:13–17` 有 `diffWordsWithSpace`、`diffChars`、`diffArrays<T>`，带计算预算的重载可能返回 `undefined`。实测「计划今天上线。」与「计划明天上线。」已能标出「今/明」，英文 `write a report → write the report` 可标出 `a/the`。需要改进的是复杂文本分段和审阅操作。
- 逗号分隔值（Comma-Separated Values，CSV）和制表符分隔值（Tab-Separated Values，TSV）已有 `d3-dsv@3.0.1`、`@types/d3-dsv/index.d.ts:393,445,454` 的 `parseRows`、`formatRows`、`formatRow`。内存实测 `parseRows` 会把未闭合引号后的内容当字段，`formatRows` 将记录分隔变成换行并去掉原终止符，`a\n\n` 和 `a\n""` 都会产生 `a\n`。整表直接格式化有丢失空记录的风险。
- 超文本标记语言（HyperText Markup Language，HTML）富文本复制没有专用封装。`S/clipboard.ts:14–19` 用宿主 `clipboard.writeText`，`S/tauri-transport.ts:525–529,600` 负责宿主分派。`C/ImagePreview.tsx:531` 已用 `ClipboardItem` 写图片。`S/file-download.ts:14–48` 的 `downloadBlob(blob: Blob, filename: string): Promise<boolean>` 区分下载交接和原生取消。

### 文件写入的确切路径

`B/server/routes/app.ts:334–335` 挂载文件与附件路由，`B/server/project-route-context.ts:18` 将上传绑定到项目。`S/project-directory.ts:41–47` 将明确的 `directory` 加入查询，`S/api.ts:262–274` 在请求前后核验连接归属。请求体使用 JavaScript 对象表示法（JavaScript Object Notation，JSON）。

| 操作 | 现有边界与证据 |
| --- | --- |
| 读 | `B/server/routes/file.ts:179–282` 的 `GET /file/content`、`GET /file/source-content`、`GET /file/download`（`scope=project 或 source`）。`B/file/index.ts:44,890–942` 对超过 16 兆二进制字节（mebibytes，MiB）的内联读取只给二进制元数据。可写项目文本才有版本与资源标识。`FileEditorPane.tsx:108–138` 分别处理附件和原文件 |
| 图片落盘 | `S/file-workbench.ts:36–46,70–73,1088–1125` 的 `uploadDroppedFiles(targetDir: string, files: File[], scope: FileOperationScope): Promise<FileUploadResult[]>` 调用 `POST /file/upload?directory=…`，请求 `{targetDir,files:[{name,contentBase64,mimeType?}]}`，回执 `[{name,path,bytes}]`。`B/server/routes/file.ts:432–466`、`B/file/index.ts:117–135,641–663,1618–1741` 校验已有目录、路径、单段名、标准 Base64 编码和冲突，按目录加锁、暂存核对字节、独占发布、失败清理并报告残留、发布编辑事件。路径相对项目根。同名返回 409。此接口足够 |
| 保存、创建、删除 | `B/server/routes/file.ts:284–346,399–431` 的 `PATCH /file/content` 接收 `{path,content,expectedRevision}`，只写现有文本，`B/file/index.ts:1088–1115` 核验物理目标。`POST /file/item` 建文件或目录，`DELETE /file/item?path=…` 可递归删除且只有路径条件。上传没有文件版本回执，不能以此删除接口自动补偿已发布图片 |
| 会话附件 | `B/server/routes/attachment.ts:140–173` 的 `POST /attachment` 接收原始字节，返回附件引用。它不提供文档目录中的相对文件。`S/file-workbench.ts:885–895` 将附件地址存入目标路径，引用及导出须使用允许展示的文件身份 |

## 全格式文档现状与能力缺口矩阵（基于代码与依赖实证）

| 格式 | 已有的用户操作与证据 | 触发缺口的实际数据流 |
| --- | --- | --- |
| Markdown | `FileEditorPane.tsx:414–417,452–485,1909–1954,2130–2147` 有源码、分栏、预览、大纲和相对图片。`TextPart.tsx:81–113,187–190`、`MarkdownOutline.tsx:6–26`、`MarkdownDocumentImages.tsx:53–65,98–136,172–202` 已处理标题、定位、按需取图 | `FileEditorPane.tsx:710–718,745–765,1449–1463,2099–2119` 仅在切换时记位置，查找会切回源码，预览选文没有进入桥。`CodeEditor.tsx:105–121` 没有写作命令。`markdown-render.worker.ts:26–39` 过滤空白并按原词元缓存，缺少源行坐标。默认任务框禁用，缺少双向同步、图片写入、字数和阅读时间 |
| PDF | `PdfPreview.tsx:112–152,217–244,336–417,470–520,584–623,670–722` 有目录、跳页、适宽/整页、旋转、密码、查找、文字层和链接层。`pdf-destination.ts:65–134` 处理目标几何，`pdf-match-range.ts:8–21` 将查找偏移映射到文本片段 | `PdfPreview.tsx:63–90,628–653,1013–1028` 只持有一套画布、文本层和批注层，无法连续读、预览缩略图或回传带页码选文。`FileEditorPane.tsx:545–554,621–622,2091–2096` 只接收附件地址或内联 PDF，大于内联上限的项目 PDF 走原件下载 |
| DOCX | `OfficePreview.tsx:95–124,149–150,166–190,228–233,261–291` 有连续阅读、文字选择、页码、查找和位置恢复 | `OfficePreview.tsx:110–120,149–166` 统一关链接，查看器自己加载后未保留公开文档模型。没有可定位大纲，选区页集合没有送出 |
| XLSX | `OfficePreview.tsx:151–173,193–194,361` 支持换表、恢复和选中格。`SpreadsheetCellBar.tsx:14–36,53–68` 显示地址、公式或值，可复制 | `SpreadsheetCellBar.tsx:21–31` 多格仅返回范围提示，单格只取 `maxCells:1`，缺表名、范围和公式与值并列回流。二进制阅读器无工作簿写回能力 |
| PPTX | `OfficePreview.tsx:101,133–147,178–181,295–306,365–372` 有文字选择、翻页、备注。`SlideOverview.tsx:18–50` 复用文稿模型虚拟化绘制缩略图 | `OfficePreview.tsx:144–146,228–237` 只接换页，未接文本上下文。页号能精确给出，标题不能从备注猜测 |
| CSV/TSV | `WorkspaceTablePreview.tsx:9–35`、`delimited-text-table.ts:23–45,49–79` 处理精确小数、表头、缺列。`TableArtifact.tsx:41–52,81–121,221–233` 有筛选、排序和每页 50 行 | `FileEditorPane.tsx:2151–2158` 只传草稿值，显示键含草稿修订。`TableArtifact.tsx:117–121,231–232` 数据改变复位页码，格只渲染。把显示表存回会写入合成表头、补齐的空格并丢掉原顺序。`artifact-export.ts:105–126` 还会给类公式文本加前缀 |
| HTML | `FileEditorPane.tsx:575,1983–1999,2121–2128`、`WorkspaceHtmlPreview.tsx:133–177,237–250,317–318` 区分项目页面和附件，支持隔离预览、资源解析。`project-html.ts:44–55,394–411` 有项目页面物化 | 两种框架允许脚本和表单，不能直接拿预览页面作可信富文本或跨框架读取选区。`FileEditorPane.tsx:973–999` 下载的是草稿或原件。三期保留 HTML 源码引用，主动页面内部划词与网页编辑另行评估 |
| 交互式产物（Interactive Artifacts） | `DocumentArtifact.tsx:49–66` 有正文和目录。`SpreadsheetArtifact.tsx:38–74,82–103` 按可编辑标志保留 Univer 快照、撤销和导出。`PresentationArtifact.tsx:139–203,274–301` 用 Reveal.js 放映。`ArtifactFrame.tsx:41–54,143–159` 和 `ArtifactActions.tsx:101–121,203–206` 统一复制、下载 | `artifact-export.ts:142–181,285–326` 的文档生成 Markdown，演示生成 Markdown 及图片，工作簿按表导出。文档缺安全富文本、单文件 HTML 和打印。原生工作簿、演示产物各有数据所有者，不能把文档工具直接当作其保存命令 |
| 跨格式审阅 | `FileEditorPane.tsx:783–862,2331–2365` 有磁盘/草稿、基线/磁盘、基线/草稿三对比较和整份基线采纳。`DiffView.tsx:257–270,765–789,837–889` 已支持行内标记、并排、折行、Git 分块暂存 | `inline-diff.ts:29–76,114–157` 按顺序配对，每行最多 1,500 个代码单元、每侧最多 40 行，公共字符占比不足 15% 会跳过。`DiffView.tsx:675–708` 的字符比较只用于工具节选。比较没有渲染后的 Markdown 双栏或单块草稿决策。`FileEditorPane.tsx:1284–1314` 干净草稿可随磁盘刷新，比较不能凭空恢复早期版本或判断作者 |

## 分阶段架构与实施蓝图

三期可分别交付。每期以现有入口为起点，共用同一个文件所有者、阅读器、渲染服务和动作反馈。阶段二直接读取现有正文，阶段三直接读取现有比较快照，均不要求先启用上一期的交互。每期更新其触及的 `specs/current/architecture/07-panel.md` 公开行为，涉及生命周期时同步 `07-panel-reactivity.md`。本轮不改现行契约。

### 各期共用的归属和验收步骤

**写入规则。** `FileEditorPane.tsx:575–581,1114–1175,1205–1224,1414–1435` 持有 `draft`、`draftRevision`、`savedBaseline`、保存、撤销到基线及离开决策。将可写条件收敛在现有 `writable`，显式排除 `attachment` 和 `sourceAbsolutePath`，要求已接受的未编码文本及有效版本。操作前再核对活动标签、真实项目目录、资源标识、连接 `ApiAuthority`、加载代次和编辑器占用状态。既有全保存仍调用原标签的保存函数。异步结果必须属于发起时的同一目标和修订，切换后中止可取消的工作并丢弃过期结果。不可取消的已发生写入按回执处理。

**共同命令。** 每期先运行当期列出的聚焦命令，再在仓库根逐项执行以下检查。`package.json`、`packages/overlay/package.json:9–23` 与 `B/server/overlay-ui.ts:78–86` 确认开发服务读取构建产物。

```powershell
bun run --cwd packages/overlay typecheck
bun run --cwd packages/overlay check:i18n
bun run --cwd packages/overlay check:css-tokens
bun run --cwd packages/overlay build
bun run check:architecture-index
bun run --cwd packages/opencorvus dev serve --hostname 127.0.0.1 --port 47619
```

使用空闲端口和独立验收项目。若示例端口被占，在两处同步更换，不操作已有服务。在另一终端运行 `Set-Location packages/opencorvus` 和 `node --interactive`。仅用 Node.js 的交互控制台打开独立可见窗口和手动取图，禁止编写或运行界面测试。

```js
const { chromium } = require("playwright")
const browser = await chromium.launch({ headless: false })
const page = await browser.newPage({ viewport: { width: 1480, height: 920 }, deviceScaleFactor: 2 })
await page.goto("http://localhost:47619/ui")
```

每期在真实设置里分别切换 Light/`en-US`、Dark/`zh-CN`，逐条手动操作。每个关键状态在交互控制台执行 `await page.screenshot({path: "phase1-light-markdown.png"})`，按阶段、主题、区域和轮次改名，保存在当期授权的验收目录。人工查看正文、选中位置、焦点、窄栏、展开态和错误提示，改后同位置复拍。系统打印框另用桌面截图。每期保留操作、实际文件或回执及截图对应关系，说明未验证的宿主能力。

### 第一期 · 全格式 AI 划词批注回流与 Markdown 写作

**交付目标。** 用户在当下阅读的位置引用原文，能在输入框检查并补充批注。在 Markdown 源码和分栏中完成写作、插图、查找及任务勾选，一次操作只产生一次草稿修改。

**改动范围。** 修改 `C/{FileEditorPane,TextPart,MarkdownDocumentImages,PdfPreview,OfficePreview,SpreadsheetCellBar,ConversationArtifactInspector}.tsx`、`C/ui/CodeEditor.tsx`、`C/text-part-model.ts`、`A/{DocumentArtifact,FilePreviewArtifact}.tsx`、`S/{right-dock-chat-bridge,file-workbench,markdown-render,markdown-render.worker}.ts`、`U/markdown.ts`、`packages/overlay/src/main.tsx`、`styles/surfaces/{workspace,markdown,messages}.css`、`C/OfficePreview.css` 及两份 `i18n/{en-US,zh-CN}.json`。复用 `C/{DocumentFind,MarkdownOutline}.tsx`。新建 `C/{DocumentSelectionActions,MarkdownWritingToolbar}.tsx` 和纯模块 `U/{document-selection,markdown-edits,markdown-source-map,markdown-reading,markdown-image-target}.ts`。复用现有图片上传和读取，后端零改动。

#### 1. 引用和批注

`U/document-selection.ts` 定义带 `kind` 的只读选区值。公共字段包含展示身份、原文、定位、截断信息。私有归属含连接、项目、标签或产物键、内容修订、阅读器代次、当前会话选择轮次与输入框键，保留在宿主，禁止进入引文。

| 来源 | 取值及校验 |
| --- | --- |
| Markdown 预览与 `document@1` | 在本阅读根内监听 `selectionchange`，从所属窗口的 `getSelection()` 取非折叠范围，核对两端和最近的 `data-markdown-owner`。排除操作按钮、搜索框和嵌套阅读器。带最近标题和能证明的源行范围。无精确行号时只报章节和原文 |
| PDF | 仅读取本代已绘文本层的文字节点，按真实页容器把范围裁到各页，给出一基页码和逐页文本。跨页缺失中间层时提示重选。查找高亮和画布坐标不充当选文，扫描页明确提示没有可选文字 |
| DOCX、PPTX | 开启已有 `enableTextSelection`，通过 `onSelectionContextChange` 更新，激活前在失焦前截取 `getSelectionContext({maxTextCharacters:8000,maxRunLocators:256})`。只接受 `kind='text'`，按 `pageIndexes` 或 `slideIndexes` 给出真实页或幻灯片集合、正文和截断提示。多页引文只能声称其覆盖页集合，避免把整段硬分给某页 |
| XLSX | 同一选区上下文供格栏与引用消费。取 `getSelectionContext({maxCells:100,maxTextCharacters:8000})`，校验 `kind='range'` 和当前表索引。从 `selection.areas` 生成单格、矩形、多区域、整行/列或全表的真实标记。用 `cells[].address` 关联公式、值、显示文本。保留 0、假值、空值，缺失的格不补值。超界列如 AA 按现有一基地址换算，截断明确注明 |
| 源码、表格和 HTML | 源码继续使用 `formatFileContextForChat`。CSV/TSV 阅读态可引用实际选中单元格文字及源记录号，按 `TableArtifact` 的原始行索引取数，此项在第三期接入。HTML 只开放源码引用。只读附件可引用可见内容，使用文件名，屏蔽存储地址与绝对路径 |

`DocumentSelectionActions` 提供键盘可达的「引用 / 批注给 AI」（Quote / Comment to AI）。记录当前有效选区，在按钮取得焦点或打开批注框前固定一次快照。新选区、取消、翻页、换表、换文件、会话切换、内容重绘或卸载使旧快照失效。菜单内焦点移动保留已确认的快照。关闭时恢复原阅读位置和焦点。`Ctrl+Shift+L`、工具栏和选区按钮共用分派，分栏只认最后操作的区域。无选文时保留显式「引用文件」动作，过期引用报告失效。

新增 `S/right-dock-chat-bridge.ts` 中的 `formatDocumentContextForChat` 纯函数，输出「文件或产物名 · 定位」、安全围栏内的原文和围栏外的用户批注。复用 `:8,95–142,339–346` 的 8,000 单元预算、动态反引号围栏及追加规则，按字素边界截正文，标签本地化，转义文件名与表名分隔符。只把需要的可见数据传给 `sendContextToChat`。`main.tsx:2208–2220` 绑定当前 `panelComposerDraftKey()`，动作和微任务聚焦前再次核对键、归属和只读状态。发送目标不可用时保留批注并显示错误，成功只追加一次，输入框已有草稿和附件保留。

#### 2. 写作、预览及定位

- **写作。** 扩展现有 `CodeEditorNavigation` 的受控编辑和阅读定位方法，不暴露全局编辑器实例。`markdown-edits` 从实际选区生成标题 1–6、加粗、斜体、行内/围栏代码、链接、无序/有序/任务列表、表格、引用、插图的变更与新选区。空选区选中占位符，多行按整行处理，处理嵌套前缀、反引号和换行。链接限定安全网页、文内锚点和经校验的项目相对引用。每次用 `changeByRange` 和一次 `dispatch` 完成，保留撤销与输入法组合状态。`codeEditorValue → onValueChange → updateDraft` 是唯一写回路径。预览点编辑命令时显式切到分栏。
- **位置来自本次渲染。** 在现有 Markdown 工作线程随 `owner/revision` 产出块与源码区间、任务标记位置。保留过滤空白前的行位置和统一换行到编辑器坐标的映射。缓存内容与本次出现的偏移分开，重复段落各有位置，完成结果缓存一起计费。由 Marked 词元决定是否为任务。仅用 micromark 的 `listItemPrefix` 事件提供原文偏移，按块、嵌套顺序、任务状态和原标记逐项核对，不另建渲染器。实测带引用的嵌套任务和同名任务位于原文第 1、2、4 行，Marked 子项已移除引用前缀并归一化换行，不能靠全文查找。无法唯一对齐时保留只读并说明原因。
- **勾选。** 仅可写文档的已验证任务框可交互。点击或空格先验证修订及原标记，替换 `- [ ]` 与 `- [x]` 中间的一个字符，识别原 `[X]`，保留缩进、列表符、引文和混合行尾。由草稿重绘确认，失败恢复原显示。代码块、会话消息和只读产物沿用禁用态。
- **分栏联动。** Split 视图提供双向同步开关。`markdown-reading` 以当前块源行、相邻块间比例在 CodeMirror 行块和预览锚点之间插值。用户滚动一侧取得驱动权，逐帧合并。程序定位带代次和期望偏移，抵达后消费回声，另一侧真实输入立即接管。图片解码、字体和宽度改变后重测，锚点保持。显式章节跳转、查找和返回定位优先。关闭、隐藏或卸载释放监听、观察器及待执行帧。
- **查找与统计。** `DocumentFind.tsx:14–44` 复用 `handleDocumentFindKey` 和 `DocumentMatchButtons`。预览焦点下 `Ctrl+F` 搜本阅读根的可见文本节点，排除工具栏、隐藏内容及其他阅读器，支持跨行内标签、计数、前后跳转和 Escape 归焦。沿用 PDF 的范围高亮方式，每个阅读器独立回收。源码查找替换保留 CodeMirror 语义，标签快捷键遵守 `main.tsx:865–892`。统计取同一草稿的可读正文，`Intl.Segmenter` 统计词与非空白字素，建议以每分钟 200 个词估读，向上取整、空文档为 0。标明估算口径，按当前语言格式化。

#### 3. 粘贴图片的事务边界

1. 插图选择器与 CodeMirror `paste` 共享一条处理路径，仅接管明确的图片文件。先校验当前项目可写 Markdown、活动编辑器、非占用、无未决切换，记录文档、修订、选区及连接。纯文本仍交编辑器。粘贴板中的网页标记、远端地址和文件原名不作落盘路径。
2. 建议首期接收 `image/png`、`image/jpeg`、`image/webp`，核对声明、实际字节和可解码尺寸，限制像素与总字节，保证单图处于现有 16 MiB 内联读取范围。按实际格式生成 `image-<随机标识>.<扩展名>`。`U/server-path.ts:81–104,120–137` 的 `parentProjectPath` 取文档现有父目录，根用空串。拒绝绝对、盘符、网络共享、控制字符、点段及解码后越界路径。新文件名只能是单段。
3. `uploadDroppedFiles(parent, files, {directory,authority})` 一批上传，复用工作台刷新。给现有调用增加可选取消信号并在编码后、发出前复核归属。校验回执数量、唯一名称、字节数、项目相对路径及父目录。将安全文件名按段编码，调用 `markdownResourceReference`（`S/artifact-export.ts:97–103`）加图片前缀，一次插入原选区。用现有 `previewImages` 回读，例如 `notes/plan.md` 的图片存于 `notes/image-….png`，正文只写同级文件名。
4. **失败与回滚。** 上传前或服务端失败时保留原文和选区，展示冲突、权限、残留或状态未确认。服务端批内失败由 `File.upload` 清理。上传成功后若修订变更、焦点归属丢失或插入失败，取消本次草稿变更，在原项目操作反馈中列出已发布文件及「在资源管理器中查看」。仅由用户核对后走现有删除确认。请求中止不能证明磁盘回滚，未知结果先刷新原目录核实。撤销、Revert 和保存冲突都不自动删除图片。

**聚焦正向测试与验收。** 新增下列新模块的同名测试，扩展聊天桥测试。分别核验跨页定位、空值和截断、长围栏、批注追加一次、嵌套任务精确位置、格式命令撤销后原文、反向锚点插值和回声消费、零字统计、同级插图、错误回执和过期修订的明确错误类型。

```powershell
bun test ./packages/overlay/test/right-dock-chat-bridge.test.ts ./packages/overlay/test/document-selection.test.ts ./packages/overlay/test/markdown-edits.test.ts ./packages/overlay/test/markdown-source-map.test.ts ./packages/overlay/test/markdown-reading.test.ts ./packages/overlay/test/markdown-image-target.test.ts ./packages/overlay/test/markdown-section.test.ts
```

执行共用命令和双主题可见窗口验收。① 五种阅读器分别选文、引用、加批注，检查原输入和定位，包含跨页、幻灯片、工作表多格公式、同名文件切会话。② 逐个格式按钮和撤销，核对嵌套任务、分栏双向拖滚与关闭同步、图片加载重排、预览查找和中英统计。③ 从系统剪贴板粘贴真实图片，检查目录、实际图片、链接、保存重开和失败提示，覆盖上传中编辑、只读附件及绝对来源。

### 第二期 · 文档输出、PDF 连续阅读与 DOCX 导航

**交付目标。** 一份 Markdown 正文可复制到富文本应用、离线阅读和打印。PDF 可在单页与连续模式间保持阅读位置。DOCX 可按真实标题跳页并受控打开外链。

**改动范围。** 修改 `C/{FileEditorPane,PdfPreview,OfficePreview}.tsx`、`A/{DocumentArtifact,ArtifactFrame,ArtifactActions}.tsx`、`S/{clipboard,artifact-export,markdown-render,markdown-render.worker}.ts`、`packages/overlay/src/store/conversation-ui.ts`、`C/OfficePreview.css`、`styles/surfaces/{workspace,messages,markdown}.css`、两份语言文件。新建 `C/{DocumentOutputActions,PdfPage,PdfThumbnails,DocxOutline}.tsx`、`S/document-output.ts` 和纯模块 `U/{document-output-tree,pdf-page-window,docx-outline}.ts`。保留 `pdf-destination`、`pdf-match-range`、`external-url` 和 `native` 的现行职责。

#### 1. 一份安全正文，三种明确动作

- **数据来源。** 工作台锁定本次 Markdown 草稿，`document@1` 锁定 `payload.markdown` 和对应资源清单。由原渲染服务取得完整的、同语言同修订的完成结果，沿用 `StaticTextPart` 的语法与全文处理。禁止从带按钮的当前页面复制 `innerHTML`，禁止使用有长度截取的 `U/markdown.ts:466–490` 快速预览。`ArtifactFrame` 在原动作区传入文档能力，`ArtifactActions` 延续原操作所有者，文件侧沿用下载控制器。保留原件和 Markdown 下载顺序。
- **清洗。** `U/markdown.ts:265–289,343–357` 会转义原始 HTML，也会生成应用专用链接和按钮。`document-output-tree` 用 parse5 解析后重建仅含标题、段落、列表、引用、代码、表格、强调、已核验链接与图片的语义树。只输出逐项允许的属性，任务框转为文本标记，去除脚本、表单、事件、嵌套框架、任意样式、应用地址与操作按钮，防止跨站脚本（Cross-Site Scripting，XSS）。统一资源定位符（Uniform Resource Locator，URL）只保留经 `externalUrl` 通过的无凭据网页链接和能重建的文内锚点。纯文本从同一棵树生成，保留标题层次、换行和表格分隔。
- **图片。** 项目资源沿用 `resolveDocumentFilePath` 和当前项目读取器，限制在获准目录。产物走 `S/artifact-document-images.ts:8–41` 的清单与资源身份。附件和绝对来源只读，禁止借其相对链接扩大本机读取权限。仅内嵌完成类型、大小和解码校验的栅格图片，不主动抓取远端资源。缺图、超限或来源不明时明确指出受影响资源，可由用户明确选择仅带替代文字的输出。禁止静默漏图、输出私有地址或将失败报成成功。
- **复制为富文本。** `S/clipboard.ts` 增加一次富文本写入，沿用原纯文本入口的独立语义。在用户手势中通过[剪贴板写入接口](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/write)提交一个 `ClipboardItem`，其中 `text/html` 与 `text/plain` 各为同一结果的 Blob，可用同一准备任务派生的两个 `Promise<Blob>`保持用户激活。仅在写入完成后确认。非安全环境、宿主不支持、权限拒绝和准备失败各有本地化反馈，失败保留重试，绝不另发纯文本冒充富文本。
- **独立 HTML。** 生成带语言、字符集、转义标题、正文、受控内联排版和内容安全策略（Content Security Policy，CSP）的完整文件。仅允许本次生成的样式及内嵌安全图片，禁止脚本、表单、外部资源和基址改写。经 `artifactExportFilenames` 与 `downloadBlob` 保存，取消不记成功。离线打开核实排版和图片。
- **打印 / 另存为 PDF。** 将同一安全文档放入一次性、可排版的专用 `iframe`，使用[框架沙箱](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe) `allow-same-origin allow-modals`，禁止脚本、表单与顶层导航。只注入正文打印样式，避免标题孤行、宽表裁切和代码溢出。加载、字体和图片就绪且归属仍有效时调用框架的 [`print()`](https://developer.mozilla.org/en-US/docs/Web/API/Window/print)。打印和保存由系统对话框确认，应用只报告已请求打印。`afterprint`、失败和卸载均回收框架及临时资源。
- **过期保护。** 一次动作绑定输入、资源清单、语言、连接、选择轮次、文件或产物修订及 `AbortController`。切换立即中止仍可取消的读取，清理监听与对象地址，忽略旧反馈。已交给系统的复制、下载、打印不声称可撤销。

#### 2. PDF 的单一阅读器与有界绘制

1. `PdfPreview` 保留唯一加载任务、文档代理、密码处理、目录、查找控制器与导航序号。将 `:626–754` 的画布、文字层、链接层提取为 `PdfPage`。单页与连续只是同一页组件的不同挂载窗口。默认沿用当前单页及适宽/适页意图。`ArtifactPdfView`（`store/conversation-ui.ts:54,297–303`）按原键保存模式、缩略栏开关、当前页、页内归一化锚点及已有缩放、旋转和查找状态。
2. 连续模式复用 `SlideOverview.tsx:18–50` 已引入的 virtua 列表机制，按页码建立轻量记录，未测页用估算高度占位，实际视口回填后维持阅读锚点。以阅读滚动盒为 [`IntersectionObserver`](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API) 根，只给可见页及前后各一页分配正文层。缩略栏独立按需挂载，按小尺寸 `getViewport` 绘制专用画布，关闭即释放。滚动选择可见面积最大的页，点击缩略图先定位占位项，挂载后再按原目标精调。程序跳转期间只认最新导航序号。
3. **建议起始预算，待实测校准。** 共用绘制池最多 2 个正文任务和 1 个缩略任务，正文优先。正文单画布上限 800 万像素，全部在用及取消中的画布合计上限 2,400 万像素，缩略图长边不超过 320 物理像素。分配前按剩余预算计算输出比例，显示视口保持不变。超预算等待释放。逐页记录加载代次、旋转、缩放、指令序号、用途与画布实例。页离窗取消 `RenderTask` 和 `TextLayer`，待任务结算再清空画布、链接、范围与高亮，最后使用者释放后才调用页 `cleanup()`。过期 `getPage` 回包禁止挂载，替换源销毁旧加载任务。
4. 目录、内部链接、查找、手动页码与缩略图复用同一跳页入口。`pdfDestinationView` 计算目标，`pdfMatchRange` 按页映射查找范围，合并当前挂载页高亮。文字层和链接层同显示尺度，设备倍率只影响画布。保留原外链校验。若第一期已接入，选择端点离窗、缺页或层重建时作废选区，不能让选区无限固定页面。
5. **性能边界。** 用至少 300 页、内联上限以内的真实项目 PDF 和可访问的大型附件分别记录画布峰值、快速跳页后的回落、查找耗时与内存趋势。画布预算不覆盖原始字节、字体和全文索引。`B/server/routes/file.ts:229–245` 流式返回 200，未声明字节区间响应。`FileEditorPane.tsx:126–137` 取完整字节，`PdfPreview.tsx:209–215` 使用对象地址。即使 `api.d.ts:41–53` 声明区间传输选项，也不能假定当前链路可分段加载。超过 16 MiB 的项目文件继续明确提供原件下载，单独验收这一限制。

#### 3. DOCX 大纲与链接

- **只解析一次。** 将 `OfficePreview.tsx:149–166` 的 DOCX 加载分支替换为 `DocxDocument.load(buffer,{mode:'main'})`，使用原 `source.read(signal)` 的同一 `ArrayBuffer`。再用 `DocxScrollViewer.fromDocument(mount, model, options)` 借用模型，将查看器联合类型对应项改成 `Omit<DocxScrollViewer,'load'>`。保留当前缩放、定位、选区和部分失败反馈。查看器先销毁，随后销毁模型。已失效的加载若稍后完成，立即释放。
- **大纲定位。** 遍历 `model.document.body` 顶层段落，按原序取有效 `outlineLevel` 0–8，层级显示加一，标题取该段文字运行片段，保留重名。布局完成后按需、分批调用 `model.collectPageRuns(pageIndex)`，限定正文故事和实例，用能唯一对应的 `paragraphId` 或已验证正文 `source.path` 建立段落到首次出现页的映射。两项同时存在须一致。标题跨页取首页，点击走当前 `scrollToPage`。样式未解析、定位歧义、无可见片段均展示明确状态，禁止按同名文本或字体猜页。布局改变重建映射，关闭面板或换文档停止后续批次。无需再次解压 `word/document.xml`。
- **安全链接。** 只有 DOCX 分支覆盖 `enableHyperlinks:true` 并始终提供 `onHyperlinkClick`。外部目标在用户点击且当前实例有效时通过 `U/external-url.ts:19–36`，只接受无凭据的 `http:`、`https:`，再 `await nativeOpen(url.href)`。`U/native.ts:128–134` 会把其他输入当本地路径，故绝不能把未校验值传入。拒绝、异常或结果为 `false` 时明确反馈。内部目标仅用可验证书签 `getBookmarkPage` 定位，不能解析则说明，绝不交给外部打开器。XLSX、PPTX 保持原策略。

**聚焦正向测试与验收。** 用纯数据验证安全树与纯文本对齐、危险链接对应拒绝错误、离线资源对应关系、页面窗口及预算释放、旋转后锚点、重名和缺段落标识的页映射、过期布局错误。复用下列现有契约。

```powershell
bun test ./packages/overlay/test/document-output-tree.test.ts ./packages/overlay/test/pdf-page-window.test.ts ./packages/overlay/test/docx-outline.test.ts ./packages/overlay/test/pdf-destination.test.ts ./packages/overlay/test/pdf-match-range.test.ts ./packages/overlay/test/external-url-gate.test.ts ./packages/overlay/test/artifact-export.test.ts ./packages/overlay/test/clipboard-single-writer.test.ts
```

执行共用命令和双主题可见窗口验收。① 将同一草稿和产物分别粘入富文本与纯文本应用，拒绝剪贴板权限再重试，离线打开 HTML，检查系统打印预览及另存结果只有正文。② 多页混合尺寸、旋转、加密、纯扫描 PDF 覆盖单页/连续切换、快速拖滚、缩略栏开合、查找、内链及换源，记录上述预算与下载边界。③ Word 同名标题、跨页标题、无大纲、内部书签、合法网页和拒绝协议各取证，复查搜索、返回焦点及表格、演示阅读位置。

### 第三期 · CSV/TSV 表格轻编辑与逐块修订审阅

**交付目标。** 筛选、翻页和排序后编辑的仍是原记录。审阅者能准确看到中英文段落的改动，按块接受或拒绝，检查最终草稿后再显式保存。

**改动范围。** 修改 `C/{WorkspaceTablePreview,FileEditorPane,DiffView}.tsx`、`A/TableArtifact.tsx`、`S/delimited-text-table.ts`、`U/{text-comparison,inline-diff}.ts`、`packages/overlay/src/styles/surfaces/{workspace,messages,diff}.css` 和 `i18n/{en-US,zh-CN}.json`。新增 `C/MarkdownComparison.tsx` 和纯模块 `U/{delimited-text-edit,document-review}.ts`。若已启用第一期，表格阅读态划词沿用 `S/right-dock-chat-bridge.ts` 与 `C/DocumentSelectionActions.tsx`。继续使用 `C/ui/CodeEditor.tsx` 的外部值同步与 `U/text-line-endings.ts` 行尾记录，保持现有产物导出和 Git 写入职责。

#### 1. 表格只提交一次逻辑操作

1. **可写能力来自文件。** `FileEditorPane` 向 `WorkspaceTablePreview` 传可选编辑回调和草稿修订，后者向嵌入式 `TableArtifact` 传当前操作。只允许本项目可写文本。共享产物、交付文件、附件、`sourceAbsolutePath` 和超限视图继续阅读。`packages/util/src/interactive-artifact-limits.ts:3` 限 80 列、10,000 条数据记录，新增行也先核验。
2. **坐标随源记录。** 在 `delimited-text-table` 同一次 `dsvFormat(delimiter).parseRows` 解析中派生原记录、表头、实际列宽和显示投影。记录 0 是表头，列按 `column-N` 定位，视图行通过 TanStack 原始 `row.index` 对应记录 `index+1`。禁止用屏幕行号或表头文字定位。筛选/排序/分页只影响显示。表格显示键改用文件加载身份，草稿修订只做操作校验。编辑引起的模型刷新保持筛选、排序并夹紧当前页，用户改变查询仍回第一页。
3. **动作与保存。** 双击或 Enter 编辑，输入缓冲只属于当前格。输入法组合完成后 Enter/Tab 确认，允许显式换行，Escape 取消。增加行默认追加到源末尾，删除按源记录确认并指明内容。编辑时 `Ctrl+S` 或点击保存先提交当前格，失败留在原格并展示原因。切源码、换标签、关闭、重新读取及全保存共用相同提交或取消决策，禁止未确认文字悄然丢失。提交时核验 `{文件,加载代次,草稿修订,源记录,列,原值}`。若过期返回明确冲突并保留待核对输入。
4. **序列化。** `delimited-text-edit` 只负责引号边界校验、原区间和变更拼接，字段值以现有 D3 解析为准。按[征求意见稿（Request for Comments，RFC）4180 第 2 节](https://www.rfc-editor.org/rfc/rfc4180#section-2)处理 CSV，TSV 使用制表符。含分隔符、双引号或换行的值用双引号包围，内部双引号写成两份。调用 `formatRow` 生成改动记录，单列空记录显式写成 `""`。新增的 CSV 记录使用回车加换行（Carriage Return + Line Feed，CRLF），其余记录保留原始分隔、字节序标记（Byte Order Mark，BOM）、末尾终止状态和字段内换行。保留重复/空表头、长数字、前导零、短行与原始空格。只在编辑缺列位置时补足必要空字段，展示用的合成列名不写回。未闭合引号等歧义返回带记录位置的格式错误，允许在源码中修复。
5. **单一写回。** 解析候选内容核对目标记录和其余值，`onEdit → updateDraft(next) → CodeEditor`，每次编辑一条可撤销变更。公式样文本当字面值处理，明确提示外部表格软件可能解释公式，源文件保存不使用会改变值的 `artifactCSV`。`Save / Ctrl+S`、`Revert`、`Compare with Disk` 沿用原路径。当前格提交和外部变更竞争时丢弃失效定位，不能把旧值写进另一行。

#### 2. 一份差异数据驱动文字高亮和审阅

- **生成可应用的块。** 让 `U/text-comparison.ts:41–55` 的 `comparisonParts` 成为原始差异的唯一输入。一次顺序遍历同步记录两侧原始字符串的半开区间、插入和删除的空锚点、真实行尾及对应文本。`inline-diff` 派生行、折叠和双栏，`document-review` 只用同一批原区间生成草稿替换。一律以精确比较进行块操作。忽略空白视图、纯换行比较、对齐超预算时说明可用的阅读范围及原因。保留 `packages/util/src/line-comparison.ts:1–32` 的计算边界，禁止用可见行拼接原文。
- **中英文。** 升级 `computeInlineHighlightPair` 本身，保留现有行级预算与相似度判断。文档按 `Intl.Segmenter` 分词并保留空白、标点，在成对变更词段内以字素簇作 `diffArrays` 细分，避免拆开组合音标、表情和汉字。英文单词替换与中文单字改动均可读。长段先剥离共同前后缀再对中间段限额计算，超限明确展示整段差异和原因。两侧片段按序重组须与各自原文完全相同。`DiffCodeSegments` 继续通过文本节点高亮。
- **Markdown 渲染对照。** 在 Markdown 比较框提供「源码 / 渲染并排」切换。左右用当前比较对的真实版本和 `StaticTextPart`，独立渲染归属和标题序列，保留版本标签、同步定位到对应段落和当前块指示。两侧用同一 Markdown 服务的源块位置，直接依赖现有工作线程契约，若第一期尚未交付则在 `S/{markdown-render,markdown-render.worker}.ts` 和 `C/{text-part-model.ts,TextPart.tsx}`、`U/markdown-source-map.ts` 中实施上述同一坐标契约。禁止按渲染文本反查替换位置。任务框只读，禁用主动内容和外部图片加载。项目图片仅在能证明对应版本及权限时展示，否则显示替代文字及原因。切换版本、刷新或关闭即废弃旧渲染和位置。
- **操作主体。** 只有 `FileEditorPane` 的可写比较传审阅回调。`TextDiffView` 负责展示，保留现有行批注。`gitPatch` 的暂存/取消暂存、通用历史回执、`DiffArtifact` 和只读资源始终使用原操作。AI 已改磁盘的场景只审阅真实磁盘版本与留存草稿间的差异，缺少作者证据时用「磁盘」和「草稿」描述，不宣称有 AI 修订历史。

| 当前比较的左 → 右 | 逐块语义与结果 |
| --- | --- |
| 磁盘 → 草稿 | 主审阅视图。`Accept / Adopt Disk` 为同一个「采纳磁盘此块」动作，以左侧对应原文替换草稿右侧区间。`Reject / Keep Mine` 为「保留我的此块」，只确认当前草稿片段。显示待决定数，避免同义按钮并列 |
| 基线 → 草稿 | `Accept` 确认右侧当前修改。`Reject` 将此块恢复为基线原文，其他块保持草稿。磁盘读取失败仍可看本地比较，不能据此替换磁盘版本 |
| 基线 → 磁盘 | 只读解释外部改动，提供「转到磁盘与草稿审阅」。先重新取得精确的磁盘/草稿区间，再在主视图操作，禁止将基线偏移套到已有本地修改的草稿 |

**版本及冲突。** 块决策只存于本次比较，绑定文件、连接、资源标识、基线版本、磁盘版本、比较模式、草稿修订、原区间及原文。点击时验证双方文本、可写性、`comparisonOutdated()`、读取代次与占用状态。采纳通过一次 `updateDraft` 只改目标区间，重算比较。仅本次已知替换可以按长度差迁移未相交且原文仍吻合的决定，合并、分裂、歧义块重新待审。外部编辑、撤销、换模式或刷新立即淘汰不匹配决定。保留我的决定只更新审阅进度。关闭保留已经形成的草稿，不自动写盘。

逐块采纳不改 `savedBaseline`。当外部磁盘版本变更时，审阅完成后由用户显式使用既有「保留草稿并采用此磁盘基线」，核验当前资源、版本和读取结果后沿用 `adoptComparedDiskBase`。即使草稿文本恰好等于旧基线，也须支持用户明确保留该文本对新磁盘版本的决定，调整 `FileEditorPane.tsx:812–823` 的 `dirty()` 条件时仅接纳已完整审阅且当前的同资源快照。保存仍带 `expectedRevision`，再次变化按原冲突流程重读。自动刷新已替换干净基线时，若没有留存的两份真实文本，明确提示现有可比版本，禁止重造历史。

**聚焦正向测试与验收。** 下列用例检查完整序列化结果、逻辑行坐标、筛选后源记录编辑、增删首尾行、空末行、多行引号、BOM、重复表头、混合行尾、前导零、错误位置、公式字面值。差异样本检查中英文、组合字素、纯插入/删除、相同段落重复出现、跨块位移、未决计数、过期冲突，以及显式采用基线后的下一次条件保存版本。

```powershell
bun test ./packages/overlay/test/delimited-text-table.test.ts ./packages/overlay/test/delimited-text-edit.test.ts ./packages/overlay/test/document-review.test.ts ./packages/overlay/test/inline-diff.test.ts ./packages/overlay/test/text-comparison.test.ts ./packages/overlay/test/text-line-endings.test.ts ./packages/overlay/test/artifact-table-csv.test.ts
```

执行共用命令和双主题可见窗口验收。① 在真实 CSV、TSV 的第二页排序筛选后双击、增删、撤销，切源码查原记录，保存重开逐项核对，验证只读与超限提示。② 同一 Markdown 文件准备三份真实版本，核对三对比较、并排标题/表格/长段落、单字高亮、逐块保留、采纳和拒绝。在显式保存前查磁盘原件，保存后核对最终文本。③ 审阅时从隔离项目外部改盘，验证旧块提示失效、重读、基线采纳、再次冲突和 Revert。复查 Git 暂存与原产物下载。

## 本轮检查与未决证据

本轮 `bun run check:architecture-index` 通过，21 份当前架构文档均已索引，受检链接有效。`bun run docs:check` 通过，覆盖 459 项操作、28 组。`packages/opencorvus/script/check/architecture-index.ts:70–118` 只核对当前架构及指向架构的链接。另核实两个索引分别只有一条新增记录链接，均指向本文件，原 6,169 行和 827 行逐行按原序保留。

实施后仍需验证浏览器复杂 Word 分页路径、真实大文档资源峰值、宿主富文本与打印权限，以及多项目切换中的草稿和磁盘一致性。三期均须记录实际现象后再判定完成。

### 第一期实施与非界面验收（2026-12-19）

本期按上文 Recall 和第一期方案实施。原先文件操作只取源码主选区，表格栏只读一格，Markdown 工作线程缓存的渲染内容没有当前出现位置。此次在 `packages/overlay/` 内补齐以下链路。

- Markdown 文件和文档产物、PDF 文字层、Word、演示及工作表共用选区操作。引用和批注经 `formatDocumentContextForChat` 追加到当前可写输入框，保留已有草稿，等待用户发送。快照绑定阅读器、内容、连接和会话选择轮次。工作表按实际区域和单元格地址保留公式、值及显示文本。行号仅在端点可证明时给出。PDF 仍为单页绘制，跨页数据格式与缺页错误已做纯测试，连续阅读留在第二期。
- `markdown-render.worker.ts` 在同次分词中计算可读正文统计、块源行与任务标记偏移。任务与原文无法核对时保持只读。写作、插图和勾选沿用 CodeMirror 事务和原草稿写回。分栏按源行与预览块同步，预览查找使用本阅读根的文本范围。选区操作栏脱离排版流，避免改变 PDF 的测量视口。样式放在 `DocumentTools.css`，两份语言目录各增补 44 个键。
- 图片复用 `uploadDroppedFiles` 和 `POST /file/upload`，校验格式、字节、解码尺寸、父目录、回执和草稿归属。本期取每张最多 16 MiB、3200 万像素。已发布且无法插入时提供项目相对路径和资源管理器入口，结果未确认时提示核查。撤销不删除图片。未修改后端或发布流程，保留共享文件中的并行改动。

| 本期执行项 | 非界面结果 |
| --- | --- |
| `bun test --cwd packages/overlay test/right-dock-chat-bridge.test.ts test/document-selection.test.ts test/markdown-edits.test.ts test/markdown-source-map.test.ts test/markdown-reading.test.ts test/markdown-image-target.test.ts test/markdown-section.test.ts` | 36 项通过，0 项失败，138 个断言 |
| `bun run --cwd packages/overlay check:css-tokens` | 通过，287 个全局令牌的依赖图无环 |
| `bun run --cwd packages/overlay check:i18n` | 通过，2 种语言，5,125 个顶层键 |
| `bun run --cwd packages/overlay typecheck` | 通过，`tsc --noEmit` 无诊断 |
| `bun run --cwd packages/overlay build` | 通过，生产构建转换 8,014 个模块，耗时 3 分 43 秒，渲染器公开面检查通过。构建仍有依赖注释、模块指令及大分块等警告 |
| `bun run check:architecture-index` | 通过，21 份当前架构文档已索引，受检链接有效 |

以上六项退出码均为 0。未新增、修改或运行界面自动化测试。

#### 第一期协调方有头浏览器复核与根因修复（2026-12-20）

在可见桌面 Chromium（`headless: false`，`1480 × 920 @2x`）中针对隔离后端与真实项目目录（`notes/roadmap.md`、`docs/brief.pdf`、`docs/budget.xlsx`、`docs/spec.docx`）逐项执行 Light/`en-US` 与 Dark/`zh-CN` 端到端交互与截图人工视觉检查，共发现并就地根治 5 项真实运行时/界面缺陷：

1. **Markdown Web Worker 启动崩溃**：`markdown-source-map.ts` 间接经 `micromark` 引入浏览器版 `decode-named-character-reference`（模块顶层执行 `document.createElement`），导致内联 Blob Worker 在浏览器中抛出 `ReferenceError: document is not defined`。已改为零外部依赖的纯行前缀与嵌套围栏代码块扫描器，并在 `markdown-source-map.test.ts` 补齐嵌套围栏用例（37 项测试、141 个断言全部通过）。
2. **Windows 图片上传回执路径不匹配**：后端 `POST /file/upload` 在 Windows 上返回反斜杠相对路径（`notes\image-*.png`），导致 `imageReferences` 误判 `invalid-receipt`。已在 `markdown-image-target.ts` 中按目标目录前缀归一化斜杠校验并补充 Windows 回执单测。
3. **异步图片上传后的焦点判定过严**：点击工具栏插图按钮或关闭原生文件选择器期间 `document.activeElement` 退回 `document.body`，导致 `insertImages` 误报 `stale-revision`。已修复 `FileEditorPane.tsx` 焦点归属校验，同时保留同文档/同草稿修订守卫。
4. **PDF 文字层元素端点选区被过滤**：三击、跨行拖拽或 `Ctrl+A` 时浏览器选区起止节点可落于 `<span>`/容器元素而非纯 `Text` 节点。已在 `PdfPreview.tsx` 兼容 `textDivs` 相交判定。
5. **无 `mimeType` 的二进制 Office 文件预览崩溃**：`FileEditorPane.tsx` 中 `binaryMediaKind()` 直接对可选 `mimeType` 调用 `baseMediaType(undefined)`，打开工作区 `.xlsx`/`.docx`/`.pptx` 时抛出 `TypeError`。已增加空值与异常安全守卫；同时根据 `doc1-03` 实拍截图发现的顶部悬浮栏遮挡 PDF/Office 工具栏问题，将四个挂载点（`FileEditorPane`、`ConversationArtifactInspector`、`FilePreviewArtifact`、`DocumentArtifact`）的 `<DocumentSelectionActions />` 统一下移至阅读区域底部锚点（`DocumentTools.css` `bottom: var(--ui-gap-sm)`），保持零视口高度抖动且完全不遮挡工具栏。

复测与最终视觉验收结果（全部 0 `pageerror`、0 HTTP 错误）：

- `bun test`（7 个聚焦测试文件）：37 通过、0 失败、141 断言；`check:css-tokens`、`check:i18n`（5,236 键对称）、`typecheck`、`vite build` + `check:renderer-surface`、`check:architecture-index` 全部退出码 0。
- Light/`en-US` 与 Dark/`zh-CN` 六张实拍截图已逐张人工核验：Markdown 分栏编辑、写作工具栏、嵌套 GFM 任务勾选写回、真实 PNG 经 `POST /file/upload` 上传落盘并实时预览、分栏双向同步、阅读统计、预览 `Ctrl+F` 高亮与批注引用入框、PDF 文字层带页码引用入框、XLSX `Q4Budget` 公式栏与单元格引用入框、DOCX 正常渲染均已验证通过。第一期验收闭环。

### 第二期实施与非界面验收（2026-12-20）

- 工作区 Markdown 草稿和 `document@1` 共用富文本复制、独立 HTML 下载和沙箱打印。原渲染工作线程按修订和语言交付全文与图片引用，主线程用 parse5 重建语义正文。项目图片限定项目读取权限，产物图片沿用快照清单。仅内嵌通过类型、大小和解码核验的 PNG、JPEG、WebP。失败时列出资源，由用户选择重试或全部改用替代文字。打印只确认已请求系统对话框。
- PDF 保留单个文档和查找控制器，默认单页，连续模式按可见页及前后各一页挂载。正文与缩略图共享每个阅读器的任务和画布预算，取消结算后释放。统一跳页、页内锚点、跨页选文和查找高亮。DOCX 查看器借用一次解析的主线程模型，按正文段落身份分批定位大纲，书签只在文内解析，网页链接先校验再打开。
- 指定 10 个契约测试文件共 134 项通过、0 项失败、248 个断言，含真实 Markdown 工作线程分批输出。样式令牌检查通过（287 个全局令牌），双语检查通过（5,259 个顶层键），类型检查无诊断。生产构建转换 8,025 个模块，用时 4 分 13 秒，渲染器公开面检查和架构索引检查通过。以上六项退出码均为 0。构建仍有依赖注释、模块指令、分块提示及大包警告。
- 本次仅做非界面验收。未运行界面自动化。

#### 第二期协调方有头浏览器视觉验收（2026-12-20）

在可见桌面 Chromium（`headless: false`，`1480 × 920 @2x`，0 `pageerror`、0 HTTP 错误）中针对真实 Markdown（含内嵌 PNG 与缺失图片场景）、10 页多页 PDF（`handbook.pdf`）与双页带 `outlineLvl` 重名标题/书签/外链 DOCX（`architecture.docx`）完成 Light/`en-US` 与 Dark/`zh-CN` 六张实拍截图与真实交互核验：

- **统一安全文档输出**：真实调用浏览器剪贴板写入并回读 `navigator.clipboard.read()`，验证同时包含清洗后的 `text/html`（含内嵌 `data:image/png;base64,...`、完整表格、无按钮/脚本）与 `text/plain`（保留标题与 `[x]` 复选标记）；导出独立 HTML（`report.html`，1,755 字节）实测含 CSP 头与内嵌 PNG 且零 `<script>`；打印动作实测经 `sandbox="allow-same-origin allow-modals"` `about:srcdoc` 隔离 `iframe` 触发 `print()`，并在 `afterprint` 后残留帧数归零；缺失图片文档明确弹出受影响资源说明并提供「仅使用替代文字」确认导出。
- **PDF 连续阅读与缩略图**：10 页 PDF 切至连续滚动与展开缩略栏，实测 6 张缩略图画布物理长边均 ≤ 320px，点击第 5 页缩略图平滑跳至第 5 页并更新页码。
- **DOCX 单次解析大纲**：`architecture.docx` 4 项标题（含两处同名 `Review Notes`）准确映射到第 1/2 页，点击第 2 页标题平滑跳转至第 2 页。
- Light/`en-US` 与 Dark/`zh-CN` 六张实拍截图已逐张人工视觉核验通过。第二期验收闭环。

### 第三期实施与非界面验收（2026-12-20）

沿用本记录 Recall 和第三期方案。复查表格与比较的全部调用点后，改动限定在工作区文件入口。表格显示投影丢失短行宽度，原显示键随草稿变化，且全保存只枚举有改动的标签。因此从同一次解析保留源记录，按加载身份保留视图，将活动格纳入离开与保存决策。原差异行已去掉行尾，无法安全写回。改用双侧原文区间驱动展示与审阅，仅显式采用同资源磁盘快照时更新基线。产物下载、Git 暂存、后端和工作线程契约保持原状。

- CSV/TSV 编辑按原记录验证、拼接并复读核对，选文引用带源记录及列号。混合行尾组合检查发现删行后孤立回车与下一空行可能合并，已显式编码该空记录。复核 3,448 次增删改通过。CodeMirror 纯状态验证连续三次编辑逐次撤销、重做，正文及行尾一致。
- 中英文行内高亮按词和字素细分。三对版本共用原文差异，逐块决定限本次快照。Markdown 并排按源块定位，文本版本无法证明图片版本及权限，显示替代文字与原因。采用磁盘基线前复读核验，下一次保存仍提交 `expectedRevision`。
- 上述七个指定测试文件共 73 项通过、0 项失败、184 个断言。选区与聊天桥另有 18 项通过、56 个断言。样式检查通过，287 个全局令牌依赖无环。双语检查通过，两个目录各 5,291 个顶层键。类型检查无诊断。生产构建转换 8,028 个模块，用时 3 分 38 秒，渲染器公开面检查通过，仍有依赖注释、模块指令及分块警告。架构索引检查通过，21 份当前文档链接有效。上述命令退出码均为 0。
- 本轮仅做非界面验收，未运行界面自动化。

#### 第三期协调方有头浏览器复核与根因修复（2026-12-20）

在可见桌面 Chromium（`headless: false`，`1480 × 920 @2x`，0 `pageerror`、0 HTTP 错误）中针对含 UTF-8 BOM、CRLF、前导零（`0001`）、公式字面值（`=SUM(100,20)`）及 60 行分页的真实 CSV（`data/sales.csv`）与三版本中英文混合 Markdown（`notes/proposal.md`）完成 Light/`en-US` 与 Dark/`zh-CN` 六张实拍截图与端到端交互核验，并就地修复 1 项实测界面缺陷：

1. **大行数表格工具栏被压缩遮挡**：当 CSV 行数较多时，`.file-editor-table-preview .msg-artifact-table__scroll`（`flex: 1 1 auto`）将未设置 `flex-shrink: 0` 的 `.msg-artifact-table__toolbar` 压缩至 `38px`，导致「添加行」与公式提示溢出到粘性表头下方无法点击。已在 `packages/overlay/src/styles/surfaces/workspace.css` 与 `messages.css` 为表格工具栏与分页栏设置 `flex: 0 0 auto` / `flex-shrink: 0`，并将滚动容器改为 `flex: 1 1 0` 与 `overflow: hidden` 外框，复测 `check:css-tokens` 与 `vite build` 通过。

最终验收结果：

- 独立复跑 9 个测试文件共 91 项通过、0 失败、240 断言；`check:css-tokens`、`check:i18n`（5,291 键对称）、`vite build` + `check:renderer-surface`、`check:architecture-index` 全部退出码 0。
- **CSV 表格直编与 RFC 4180 保真**：在过滤 `"Carol"` 状态下双击编辑第 3 条源记录第 4 列（`210 -> 999`），编辑后筛选保持生效且原记录就地更新；新增行并点击保存后直读磁盘字节，确认 UTF-8 BOM、CRLF、前导零 `0001`、公式字面值 `=SUM(100,20)` 及源记录 3 的修改完整保真。
- **中英文字词/字素高亮、Markdown 渲染并排与逐块审阅**：`Disk → Draft` 模式下准确标出 16 处中英文行内高亮（`mark.diff-inline-mark`）；「渲染并排」左右两侧同步渲染并用红/绿框标出当前块；执行「保留我的此块」与「采纳磁盘此块」后待决定计数 `4 → 3 → 2` 准确收敛，且显式保存前磁盘原件保持零改动。
- Light/`en-US` 与 Dark/`zh-CN` 六张实拍截图已逐张人工视觉核验通过。三期文档体验升级全部验收闭环。

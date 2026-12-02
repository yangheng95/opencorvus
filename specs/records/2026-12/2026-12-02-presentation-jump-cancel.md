# 演示跳页取消与展开工作区的 Escape 归属

## Recall

用户要求本人持续迭代直到明确停止，不用子agent/委派/new branch/worktree；现有凭据和完整目录成对授权、精确openai/gpt-6.1-sol流式请求不限。每批先完整根因/影响分析并落spec再改产品，真实桌面操作/截图本人复核和聚焦正向非UI检查；禁任何应用UI自动化。范围清晰提交、fresh fetch普通merge、全部待推送归属审查、正常push原exec实际0及独立远端/原件/工作区核对，再下一批。

起点main/origin/main 851bdaafd413f76800ad7c1d57b6acba6dcb6bf4，用户178状态/五索引原bytes保持。上批只在既有reveal.js@6.0.1受管补丁给唯一Focus接入原生focusin，保留pointerdown/同一focus-blur state及完整解绑；Tab冷进入已实测Right/G/首尾/退出返回，原文件/备注/语言正常。11文件normal push35107→2ac29d/0，独立35033→d18a4a/0，remote/upstream/HEAD一致0/0/index空，55ZIP成员3340484B/ZIP2473442B+两直接截图同源。新完整历史保护安全入口是上批verify-originals.py，不得跑旧verify-delivery约束后续HEAD。

上批真实业务19精确Sol全流HTTP200/EOF、18逻辑done，原主会话ses_hiCxGn3lFfMu9GEDcqG7，原件25182B可编辑四页PPTX，14/13/17/10原生shape及四native notes，源Word10149B/金额/六异常与notes及实际下载均核对，92表52文件842143B/2会话20完整消息和trace只冻结一次。本批只读这份自然交付，不追加旧消息、不重造载荷；纯UI归属调查不需新模型/凭据，0模型viewer复制DB原行并新owned namespace精确投影18规范资源，结束验证绝对根和字节后仅清理该namespace。

原模型runtime32467/0；原观察器94499实际1 ECONNRESET保留，源业务完整完成后同时stop使服务在观察器500ms abort前关闭。已改正收尾先stop/join observer再stop/join服务，候选SSE48077 HTTP200/32事件原join0且服务仍ready，再viewer43280/0，原失败与重资格并列保留；本批沿有序收尾，不改写已冻结事实。上传file URL扩展权限仍未通过，没有改变或绕过；其他用户/Gmail/应用窗口不操作。

已读当前ArtifactFrame的native popover/toggle cleanup、唯一top-layer工具、PresentationArtifact的Reveal/语言/焦点合同，实际6.0.1 JumpToSlide.onKeyDown Escape仅cancel+stopImmediatePropagation，没有preventDefault；生产导入是dist/reveal.mjs，既有patch也保留CommonJS/source。07的通用top-layer及演示唯一实例合同、官方[HTML Popover/close request合同](https://html.spec.whatwg.org/multipage/popover.html)作为调查参考。缺少preventDefault是否正是浏览器关闭原因仍须结合原生运行复现，不以一行代码猜根因。

## 初始现象与调查方案（未改产品）

上批真实候选在G输入后Escape，实际回原第3页，但接下来的完成截图呈内联卡片，expanded workspace已收起；首次点击备注只聚焦inline card，fresh截图后重试正常。该原截图/AX线索保留，不能把过渡画面当全部行为失败。另一次快捷键帮助Escape返回演示时expanded仍开。新批先用851bda已验证冻结UI目录作为baseline，明确打开expanded、用Tab进入/G输入、截图取消前状态，Escape后不做其他点击，查看settled展开状态/页码及页面截图；再以普通Escape和帮助Escape作对照，区分内层取消与浏览器外层正常关闭。

先审计所有native JumpToSlide keydown/cancel/confirm/blur、Focus归属、ArtifactFrame/top-layer原popover模式与所有相关callsite和旧决定。若证据证明内层处理遗漏浏览器默认动作取消，应只在原handler处理Escape时阻止默认，并保持原恢复页/stopImmediate/host默认Escape与pointer light-dismiss；现受管source/ESM/CommonJS同步，版本不升，不做宿主capture全局拦截或平行关闭状态。完整影响、旧路径未根治、数据/公开合同/风险/实际验收补齐后才改代码。

实际验收仍用原四页/notes及原下载，不改Office原件或模型协议。0模型viewer、真实native Chrome交互/截图人工复核内层取消/确认、再按Escape关闭外层、帮助、Tab导航/备注/下载，Node构建/types/i18n和Bun冻结安装为辅助；不创建/运行DOM、组件、源码文案、快照或像素测试。无schema/Provider/Task/Mission调度改动预期；若发现真实队列/恢复/终态异常立即按全生产入口/执行轮次横向审计。未获证据前不宣称根因或完成。

## 根因、影响与实施前定案

真实基线50768/Chrome241807165使用851bda冻结构建：展开→Tab→Right实际2/4，G输入4后Escape，不点击别处，AX147变collapsed，随后稳定截图baseline-cancel-settled.jpg呈正常内联2/4；原页恢复成功，展开状态丢失。首帧baseline-cancel.jpg短暂裁切只是resize过渡，不能当作独立布局缺陷。对照展开→Tab→?→Escape，baseline-help-escape.jpg仍完整展开2/4。紧接着普通Escape仍保持expanded：代码确认为Reveal自己的overview切换，不把“普通Escape关闭外层”设为验收要求；header关闭/外部点击仍是外层的现有关闭路径。

唯一数据流是PresentationArtifact（语义presentation@1及Office原生PPTX预览共同使用）创建一个Reveal实例→G的原生JumpToSlide input keydown→cancel恢复indicesOnShow并hide→stopImmediatePropagation阻止document Keyboard再处理。它没有取消keydown默认动作；原生auto popover的close watcher随后收到同一次Escape关闭请求。ArtifactFrame.toggle只忠实同步实际popover状态，top-layer.focusout仅在relatedTarget确在外部时关闭，本次移除input没有该外部目标。直接触发点是内层Escape；根因是该原生handler遗漏preventDefault，而非Focus状态、render内容、延迟/队列或宿主状态同步。普通Keyboard.onDocumentKeyDown第394–399行会preventDefault，解释帮助/overview对照。WHATWG [Close requests and close watchers](https://html.spec.whatwg.org/multipage/interaction.html#close-requests-and-close-watchers)明确Escape keydown若取消则停止close request处理，stopPropagation不能替代取消默认动作。

全仓检索定义/调用：仅PresentationArtifact import/create Reveal，package.json/bun.lock指向同一reveal.js@6.0.1受管patch，overlay实际ESM导入，source/CJS发行物保留一致；JumpToSlide的show/hide/jump/cancel/confirm/onBlur/onKeyDown和destroy全读；Keyboard的默认取消/overview、Focus既有focusin和pointerdown及解绑全核对。ArtifactFrame与McpAppArtifact共用top-layer，ImagePreview/main按已有显式外层动作关闭；这些通用调用不改。旧补丁只补原生文本可访问同步和键盘焦点进入，未触及JumpToSlide默认动作，因此旧路径无法根治本问题。

定案：只在原JumpToSlide的Escape分支先调用event.preventDefault，再保持cancel及stopImmediatePropagation；现受管source/ESM/CJS同步。没有第二状态、全局Escape路由或模拟输入。影响覆盖所有同组件演示的跳页取消；Enter确认、200ms预览、原页恢复、blur隐藏、help/overview和外层正常关闭保留现有owner。无公共API/语言文本/配置/持久化schema/原件/Provider协议改动；数据迁移、模型请求、Task/Mission/Session occurrence调度不适用。本批0模型只读19请求已完成业务，保留原消息和文件。风险是发行物同步遗漏或误拦其他键，故Bun prepare/commit、冻结安装、Node语法/types/构建/i18n和真实内层取消/确认、帮助/overview/notes/header关闭/外点/原件下载检查。纯UI依规则不新增运行UI自动化；截图人工看稳定画面。只验Windows桌面，其它宿主实测未知。

## 实施与真实验收

原JumpToSlide Escape先preventDefault再cancel和stopImmediatePropagation，source/生产ESM/CommonJS同一补丁同步，既有Focus/文本可访问实现保留；07合同补四行。第一次私有发行物编辑脚本按错误minifier形态查找，源码已修改而ESM查找断言失败，原e8794c中间patch仅安装源码；保留该事实并按实际ESM格式更正，694e25 prepare/535590 edit/132454 commit后发行物完整同步才构建。Bun生成的两条新增.bun-tag安装标记从补丁移除，原既有条目和Focus实现不变。最终冻结安装0f7afa实际0；bun.lock字节保持。没有UI自动化。

类型检查原67337→eaeaf0/0，Node Vite原12179→aa597a/0（65s），i18n cb1073/0，source/ESM/CJS Node语法811cf0/0。包体积注释/分包提示是现有构建警告，不能替代视觉结果。

真实候选55220/Chrome241807175：展开→Tab→Right到2/4；G原生输入4，fixed-preview-page4.jpg本人看到真实第4页预览；Escape后fixed-cancel-expanded-page2.jpg本人看到完整展开第2页，输入关闭/页恢复，继续Right实际第3页，G4 Enter实际第4页。?中文帮助实际可见，Escape关闭帮助并保留workspace；再Escape进入原生overview，随后Escape返回第4页，备注显示原件真实内容，header关闭与重开后外点均正常收起。真实原件下载经营例会简报 (2).pptx为25182B，与已冻结正式交付逐字节相等。AX根focus不等于功能失败：cancel后没有点击就能Right/G继续。没有新增模型请求或复制任何凭据。

概览截图fixed-overview.jpg里当前第4页可见，其他缩略图空白；已保存为下一批调查线索，不能宣称全部概览内容通过。当前变更仅内层取消/默认动作归属，本批没有偷偷修其他布局。Windows桌面以外、屏幕阅读器语音、多deck并排没有新增实测，上传扩展权限限制仍未验证。

baseline原exec45663→7d0768/0，candidate原exec12315→942692/0，均0请求；退出后核对各18规范资源的源/目标绝对根、独占目标和全部字节，只清理本批owned namespace。上批19真实Sol流/18逻辑done及92表52文件/20完整消息的原件保护沿verify-originals.py继续；原观察器exit1和有序收尾资格不重写。

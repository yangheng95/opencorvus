# 时间线时点文字的原生适配边界

## Recall

用户要求本人持续迭代至明确停止，不使用子agent/委派/额外分支或工作树。已授权现有auth与完整models成对使用、精确openai/gpt-6.1-sol全部流式不限请求。每批先根因影响和方案落spec，再真实UI交互、截图本人复核；禁止UI自动化，非UI改动用聚焦正向测试；只提交本批范围，fresh fetch普通merge、全pending归属、正常hook push原exec0、独立远端/用户原bytes/历史原件核对，继续下一批。

本批起点main/origin/main bdcc05da4baa979bae937ce723be50d43947cc2d。上一批真实Sol6物理（含预检2）全HTTP200/EOF、5逻辑done，12组36项（12区间24时点），原生CSV两份各2784B与CSV输入逐项一致。修group身份详情与orientation={axis:both,item:top}；初候选第一次Home失败稳定截图和repeat成功都保留，最终首次Home首组高亮/详情一致，中英与鼠标/键盘/zoom通过。35ZIP成员2108433B/ZIP1258464B+两JPG，11文件，push85272→8d1e2f/0、独立84539→053676/0，远端/upstream/HEAD一致0/0、index空、用户178状态与五索引原bytes保持。初私人checker实际1 a2c67b因flatten漏真实顶层presentation={height:720}，按原契约修正再过，失败不改记成功。

最新安全保护链timeline-group-navigation/verify-originals.py，包含92表/26文件211430B、2sessions7完整消息/原Git/四trace原件，observer17011/0先join while health200，原runtime82204/0、凭据/models成对退休源bytes保持；初候选78363/0与最终23007/0均0模型。禁止追加或重开已完成原业务/重复冻结。新批复用该真实业务和原6流式请求，不为已有确定复现重新花模型；新baseline/candidate服务仅复制原DB、没有auth/catalog/请求和资源投影。不得宣称新模型验收。

已读当前TimelineArtifact、artifactTimelineItems、ArtifactFrame、styles/messages.css时间线段、native vis-timeline8.5.4公开根export及07架构fit契约。前批final-fit-all.jpg和final-english-selection.jpg本人已看到：恢复完整7–9日后，右端10:00“交接”时点的文字被轴边界裁切，原始baseline-expanded-groups.jpg同样存在，不是上一批top alignment新回归。前批已明确保留为本批问题，不能以轴包含时点便声称文字完整。完整新baseline仍要真实确认后才修改。

## 根因、影响与实施前方案

可观察现象为Fit all后最右时点圆点可见，但标题不能读全；直接触发是最末事件为point而标签在时间锚点后占据非零宽度。真实payload标题“交接”、point/start/group未缺失，CSV与DB/publisher均已核对；CSS没有本批额外宽度限制，native timeline内容边界正常裁切。全仓唯一TimelineArtifact→new Timeline→native fit（初始化无viewport与用户Fit all共用），不改原始点为box、时间戳或文字。

锁定源码数据流：Timeline.getItemRange先按getDataRange求时间域，原生redraw queue测量item，再用item.getWidthLeft/getWidthRight及固定原生边距计算时间域；PointItem._getDomComponentsSizes同时量dot/content/point，_updateDomComponentsSizes已把完整point.offsetWidth存入this.width，repositionXY以真实pointX锚定绘制。当前PointItem.getWidthRight却只返回props.dot.width，丢掉同一native测量的标题宽度；getWidthLeft返回dot.width用于点前侧。BoxItem已用其完整width处理两侧，range按自身contract，不能套用box替换point。全锁定bundle方法调用搜索显示getItemRange消费这些getter，没有产品平行fit算法。根export import=peer/esm/vis-timeline-graph2d.mjs、require=peer/umd/vis-timeline-graph2d.cjs；组件仅使用根import，服务仅type import。已查native全部公开exports与实际生产入口，不凭根node_modules猜位置。现无vis-timeline受管patch。

旧native fit接线只改为库的getItemRange路径，未修PointItem自己宽度契约，因此保留了这个共享根因；本批不加host额外padding、重复fit、延迟重试或影子测量。拟在Bun受管patch中让PointItem.getWidthRight直接返回其同一原生完整this.width，点前侧/其它形状/现有边距/原生fit公式保持。当前生产根import/require两个权威bundle同步；可选standalone/esnext/browser-min入口未被本应用使用，不扩大成整包重复生成或改写。package.json与bun.lock只由bun patch commit登记该精确版本patch，版本仍0.1.58，不升级依赖。先bun patch隔离包，禁止写共享hardlink/cache；保留原包和lock字节作范围审查，清理仅本次生成cache marker，frozen install验证。

影响为全部当前Timeline无authored viewport的初始适配与Fit all，对最末point标题恢复真实边界；typed points/ranges/background、选择/分组/时间/导出、双轴顶部锚定均保持。不新增DOM（Document Object Model，文档对象模型）后处理、CSS补偿、UI状态、数据迁移、接口、Tool、LLM（Large Language Model，大语言模型）prompt或配置面；compiled getter是UI尺寸实现，禁止创建源码/geometry/DOM自动化测试。没有生产调度/队列/唤醒/终态异常，Task/Mission/Session轮次审计不适用；这是唯一UI fit数据流，全部生产入口已覆盖。RTL（Right-to-left，从右到左）原生fit对两getter做侧向交换，但当前中英LTR（Left-to-right，从左到右）为验收范围，RTL不作实测通过声明。

验收先baseline真实展开/Fit all截图，候选对同一冻结业务真实展开/Fit all本人看完整“交接”标题与时间范围，中文和英文切换、缩放后重新适配、Home/End首末高亮与组身份，原生下载CSV与原件逐项同一。Node构建、types、i18n、frozen install、文档及范围检查只作代码/交付证据，不替代截图。未分组/长标签/其它平台未实测需明确。技能computer-use与benchmark-debug-template沿用；官方资料已核对Bun patch https://bun.com/docs/pm/cli/patch 和native fit文档 https://visjs.github.io/vis-timeline/docs/timeline/ ，native getter根因以锁定源码和实际截图为准。最终白名单证据、索引仅本批行、范围提交/普通merge/push/独立核对后继续。

## 实施与真实页面结果

新基线59150/Chrome241807247展开并重复点击原生适应全部，baseline-fit-all.jpg与baseline-repeat-fit.jpg都保留右端标题裁切，排除仅初次布局未稳定。原exec7418→de59ee/0。随后bun patch vis-timeline8.5.4准备隔离副本bf3140/0，仅改两个公开根bundle的PointItem.getWidthRight返回this.width；Node ESM/CJS语法和patch commit 0f43e2/0，生成patch只有两个7行hunk，无cache marker。package.json/bun.lock只登记该patch，版本和解析版本不变；frozen install33a4ba/0，包结构正向检查9718f4/0（10workspace/lock输入一致）。没有host padding、额外fit、定时器、fallback或第二尺寸事实源。

候选51836/Chrome241807251使用同一真实业务原件0模型。本人看到candidate-expanded-fit.jpg右端各可见行完整“交接”且仍保留7–9日双轴；放大再适应全部的candidate-refit-after-zoom.jpg同样完整。End实际选中12组交接，Home首次显示01组实施高亮/09–17详情（candidate-home-selection.jpg）。中→英保留01选择，英语工具条/轴日期/详情跟随语言、作者组名与标题原文保持，candidate-english-fit-settled.jpg确认右端标题完整；再恢复简体中文。candidate-fit-all.jpg为展开前的首帧，candidate-english-fit.jpg及candidate-end-selection.jpg包含原生动画中的重排中间态；全部保留但不用它们替代稳定视觉通过证据，不据中间帧错误报告持久数据变化。

新原生菜单导出“合成项目排期｜12小组、36项 (2).csv”2784B，完整36项按原始CSV id/content/group/start/end逐项核对，与前批原生导出逐字节相同。候选原exec59484→9577ef/0，baseline/candidate均无auth/catalog、0请求、无资源投影；原6个真实Sol流与完整业务原件仅继续核对，不追加新模型任务或重复冻结。types45374→853995/0，Node Vite18330→d0ee01/0（54.92s/full candidate-build.log），i18n681c24/0（2语言3526键）；后续文档最终检查与提交/推送依实际结果核验。

只对Windows Chrome当前中英、此12组36项point/range业务与当前公开根import/require交付。未实测RTL、其它平台、超长文字、纯背景/无组单独payload，不作额外通过声明；可选standalone/esnext/minified入口不是当前应用交付入口，也未改动。没有新增/运行UI自动化测试；纯UI getter不编写geometry/source文案断言，依赖配置由实际frozen installer与包结构checker正向核对。上传权限仍未完成，与本批无关。保护链继续核对原92表/26文件/2sessions7完整消息/Git/四trace及所有更早原件，用户178原状态及五索引字节保持；范围提交、fresh fetch普通merge、全部待推送审查、正常hook push与独立核对后继续下一批。

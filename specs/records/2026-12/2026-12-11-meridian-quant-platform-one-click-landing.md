# 真实金融投研到上线平台一键项目落地：`Meridian Systematic` 多专家团旗舰案例

## Recall

- **用户原始要求**：
  1. “继续改造过时的case，用最新的harness”；
  2. “重做的时候打开webui”；
  3. “我怎么感觉这个case既没有创造力，也没有意义，还非常low？case要切中痛点，现在生成代码和网页早就不是痛点了，要能做一键项目落地”；
  4. 明确选定方向：**真实金融投研到上线平台一键落地（公开市场真实数据 → 防未来函数多因子回测与风控审计 → 官网可交互调参回测台 + 投委会 PPTX + 公式版 Excel 归因模型）**；
  5. “你要先调查，瞄准市场，不要敷衍，不要poc，要尽可能成熟的案例，跑24个小时都没问题”。
- **市场调查核心结论（2025–2026 量化投研与 AI 金融痛点）**：
  - 现有市场工具各自割裂：**Microsoft RD-Agent(Q)** 聚焦因子挖掘脚本、**QuantConnect** 聚焦云端策略编码回测、**OpenBB** 聚焦开源数据终端——没有任何单一工具能从零打通机构买方真正落地的 5 个割裂部门：**真实数据取证与口径对齐 → 防过拟合量化回测（DSR/CPCV/Walk-Forward/真实滑点成本）→ 独立风控与前视偏差对抗审计 → 面向客户/投研团队的可交互在线回测终端 → 投委会正式路演 PPTX 与活公式 Excel 归因模型**。
  - 真实买方投委会（Investment Committee，IC）的硬核拒稿红线（Bailey & López de Prado 机构标准）：拒绝只给名义夏普比率的“曲线拟合回测”，必须报告 **Deflated Sharpe Ratio（DSR，收缩夏普比率）**、**Probability of Backtest Overfitting（PBO，回测过拟合概率）**、**Combinatorial Purged Cross-Validation（CPCV，组合清洗交叉验证）**、**Walk-Forward 样本外（OOS）滚动验证**、**参数高原稳定性矩阵**、**分级双边交易成本与换手衰减**、**2018/2020/2022/2023–2026 历史危机压力归因**，以及零误差的**未来数据扰动防前视单元测试**。
- **环境前置核查结果**：
  - **公开市场真实数据源已实测畅通（100% 真实数据，零虚构）**：
    - Yahoo Finance `v8/finance/chart` 10 年日频复权 OHLCV（`2016–2026`，`>2,500` 交易日/标的）：**14/14 只机构高流动性跨资产 ETF 全通**（`SPY`、`QQQ`、`IWM`、`EFA`、`EEM`、`TLT`、`IEF`、`SHY`、`TIP`、`LQD`、`HYG`、`GLD`、`DBC`、`VNQ`）；
    - 美联储官方 FRED（Federal Reserve Economic Data）日频宏观与无风险利率序列：**4/4 全通**（`DGS3MO` 3 月期美债利率至 `2026-12-09`、`DGS10`、`T10Y2Y` 期限利差、`VIXCLS` 恐慌指数）。
  - **本地最新 Harness 运行态与工具链已就绪**：
    - `http://127.0.0.1:14988` 运行最新 `HEAD` + 最新编译的 Corvus Satin UI Round 13 + 非阻塞 `/vcs` 修复；
    - `openai/gpt-6.2-sol` 凭据与模型目录均已核验投影；
    - Python 环境具备 `pandas`、`numpy`、`scipy`、`matplotlib`、`openpyxl 3.1.5`、`python-pptx 1.0.2`，另有 `TeX Live 2025` 与 `pdftoppm`；
    - 已通过官方接口安装 4 支领域专家团并验证全员可用：**`data-analysis`**、**`advanced`**、**`office-delivery`**、**`internal-audit-control-assurance`**、**`research-studio`**（全部支持 `work` 支柱，可在单次 Mission 内原生跨团协作）。

## 实施方案

1. **构建生产级规范仓库 `meridian-quant`**（`scratch/meridian-quant-landing/meridian-quant`）：
   - 落盘完整机构级委托书 `MISSION_BRIEF.md`，明确 5 大端到端交付模块、真实公开数据源、防过拟合统计契约、前后端引擎数值一致性契约（`< 1e-5`）、活公式 Excel 校验契约、投委会 PPTX 视觉规范与独立风控合规审计红线。
2. **启动单次多专家团 Mission 并实时打开 Web UI**：
   - 使用 `productPillar: "work"`、`model: "openai/gpt-6.2-sol"`、`expertSquadIDs: ["data-analysis", "advanced", "office-delivery", "internal-audit-control-assurance", "research-studio"]` 在 `http://127.0.0.1:14988` 启动单次不中断项目落地 Mission；
   - 立即在内置浏览器中打开并切换到该运行中 Mission 视图，让用户实时观察多专家团在 Corvus Satin 工作台中的全链路推进。
3. **长程定时巡检与独立验收**：
   - 采用定时唤醒（每 10–15 分钟）巡检 SQLite 遥测（轮次、报错、KV 缓存命中率、工作树隔离、产物清单），直至完整收敛；
   - 独立复跑全部 Python 与 TypeScript 测试（含前视偏差扰动测试 `max_abs_diff == 0.0`、跨引擎数值对齐测试、Excel 公式零错误检查），人工检查 PPTX/PDF 幻灯片视觉与可见 Chrome 交互终端截图。
4. **官网正式上线与旧案例改造**：
   - 将零外部 CDN 依赖的交互式量化投研终端挂上 `packages/web/public/demos/meridian-quant/`，同步提供真实产出的投委会 `.pptx`、活公式 `.xlsx` 与独立风控审计报告下载；
   - 升级官网首页旗舰画廊、双语案例档案、工程故事博客与 README，同时清理过时死链案例，完成可见桌面 Chrome 全页面视觉验收后提交推送至 `origin/main`。

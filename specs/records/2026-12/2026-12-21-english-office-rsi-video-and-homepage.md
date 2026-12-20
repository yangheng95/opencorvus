# 英文版 Office 场景自进化产品宣传片与英文官网主页更新方案

## Recall

- **用户原始要求**：
  - 「先上传中文版本，英文版视频后面再做」
  - 「让astra做一个英语版本的，更新网站」
  - 「这次要求是office相关的进化案例，多动脑筋」
- **已验证上游事实**：
  - 中文版 v9 产品宣传片已上线 YouTube（`https://youtu.be/O0Al8Qz6kKs`），且官网首页改版（`c9e020ac7`）已由 GitHub Actions `deploy opencorvus.com` #50650116245 自动构建并部署成功上线 `https://opencorvus.com/`。
  - 当前英文官网 `/`（`packages/web/src/content/landing-copy.ts` 中 `landingCopy.root.hero.video`）暂用中文视频 `O0Al8Qz6kKs` 与中文封面 `/media/showcase/home-rsi-video-poster.png`，并在底栏显示 `Chinese edition · English video coming soon`。
  - 检查 `packages/overlay/src/i18n/en-US.json` 发现 13 处残留旧术语（如 `Self-Evolution & Genome`、`Factory Bootstrap`、`Online Skill Crystallizer`、`Global Genome`、`Project Genome`），需先校准为常规英文产品术语并重建 `packages/overlay/dist-vite`，确保英文实拍界面零怪异术语。
- **硬约束与验收指标**：
  - 委托 Astra（`codex exec -m gpt-6.3-astra`）独立完成英文版 **Office 场景**（周度高管董事会材料：活公式 Excel + 品牌化 PowerPoint 演示文稿 + CFO 高管摘要 Word 备忘录）60fps 全界面实拍宣传片制作，全片 100% 地道英文、零中文混漏、零截断、完整官方乌鸦 Logo、130 BPM 科技动感配乐。
  - 主 Agent 独立核验成片流信息（`ffprobe`）、响度（`ebur128`）、16 帧 4×4 抽帧总览、2×2 Logo 核验图与英文封面图；验收通过后上传至 YouTube 并公开。
  - 更新 `packages/web`：接入英文 YouTube Video ID、英文 Office 封面 `/media/showcase/home-rsi-video-poster-en.png`、精确英文视频时长与 Office 章节跳转时间点，移除 `localeNote` 占位提示；同步更新架构文档与 spec 索引。
  - 通过 `bun run --cwd packages/overlay check:i18n`、`bun run --cwd packages/web check`、`test:web`、`build`、`runtime:smoke`、`check:architecture-index`、`docs:check`，并使用真实可见 Chromium（Node.js Playwright `headless: false`）复核英文 `/` 与中文 `/zh-cn/` 首屏视觉与播放态，最后提交并推送至 `origin/main`。

## 一、英文 Office 自进化故事设计（The Friday Board Pack）

为覆盖更广泛的全球知识工作者（财务、运营、咨询、产品、管理者与开发者），并与英文官网首屏紧下方第 1 个案例（Meridian 活公式 Excel + 15 页 PPTX）形成天然产品叙事衔接，英文版聚焦最普遍、最具共鸣的 **Office 周度董事会汇报包（Board Pack）** 自进化闭环：

1. **第 1 幕 · 痛点实拍（`en-US` 真实全屏 Web UI）**：
   - `Mon · Weekly Board Deck`：让 AI 根据 `Q4_Revenue_Raw.xlsx` 生成董事会材料，结果触发典型办公翻车——把 Excel 活公式拍平为硬编码数字、泄露内部草稿表、忽略公司品牌 PPT 模板；用户只能手动叮嘱规则。
   - `Wed · Ops Pack` → `Thu · 9th Board Deck` → `Fri · 17th Deck Fix`：反复第 17 次依然犯同样错误。
   - 金句卡：`You corrected it 17 times. Monday morning, it still forgets everything.`
2. **第 2 幕 · 转折与四大透明机制**：
   - 品牌转折卡：`OpenCorvus [Self-Evolution]` — `An AI workbench that actually learns. The longer you work, the sharper it gets.`
   - 四大核心机制 2×2 可视化说明卡：`01 Long Horizon`（跨多天观察达标才提醒）、`02 Daily Evolution`（技能沉淀 / 流程优化 / 退化清理）、`03 One-Click Safety`（一键确认 + 透明 Diff + 一键回退 + 内置工具默认受保护）、`04 Level Up`（多步骤常规协作一键长出专属专家团）。
3. **第 3 幕 · 傻瓜式一键沉淀 Office 技能 + 下周一零重教验收**：
   - 真实右下角气泡主动提醒沉淀 `board-pack-standards` → 鼠标单击一次 **Confirm**。
   - 右侧自进化停靠栏（Self-Evolution Dock）展示 `board-pack-standards` 已启用、推荐理由与一键回退入口。
   - 下周一 `Mon · Next Week's Board Pack`：用户只发一句 `Prep this week's board pack.`，系统自动保留 428 条 Excel 活公式、套用公司品牌模板导出 12 页 PPTX、生成对齐数字的 `CFO_Summary_W51.docx`，一次过关。
4. **第 4 幕 · 进阶高潮：一键长出 3 人 Office 专家团 + 真实并行协作现场**：
   - 右下角气泡一键确认生成专属 **`Board Packet Squad`**（`board-packet-squad`）：
     - `excel-modeler`（Excel & Financial Modeler）
     - `deck-designer`（Executive Slide Designer）
     - `cfo-auditor`（Executive Fact & Memo Auditor）
   - 真实 `dispatch_agents` 并行运行 3 位 Office 专家，依次点击 3 张专家卡片在右侧抽屉查看独立建模报告、14 页品牌幻灯片排版核验与 14/14 指标交叉审计报告（本幕高光帧作为英文官网首屏封面）。
   - 右侧停靠栏点击 **View changes** 展示专家团统一 Diff 审计与内置系统工具受保护状态。
5. **第 5 幕 · 情感收尾与完整品牌 Outro**：
   - `From remembering one rule, to growing an entire team. Finally, Monday starts ahead.`
   - 完整官方乌鸦 Logo + `OpenCorvus` + `opencorvus.com · github.com/yangheng95/opencorvus`。

## 二、验证清单

- [x] `packages/overlay/src/i18n/en-US.json` 13 处术语校准完成，`bun run --cwd packages/overlay check:i18n` 与 `build:vite` 通过
- [x] Astra 生成 `opencorvus-rsi-v10-en-office-1080p60.mp4`（92.00s、1920×1080 @ 60fps、-13.8 LUFS / -2.2 dBTP）、`opencorvus-rsi-v10-en-office-poster.png`、`v10_encoded_verify_sheet.png`、`v10_logo_audit_sheet.png`
- [x] 主 Agent 独立核验 `ffprobe`、响度、16 帧与 2×2 Logo 抽帧（100% 英文零中文混漏、零截断、完整 Logo）
- [x] 英文版宣传片上传至 YouTube 并公开可见：`https://youtu.be/i-rB-R5MM2w`（Video ID: `i-rB-R5MM2w`）
- [x] 更新 `packages/web` 英文首页配置与封面图（`/media/showcase/home-rsi-video-poster-en.png`），移除过渡 `localeNote`，通过 `check`、`test:web`、`build`、`runtime:smoke`、`check:architecture-index`、`docs:check`
- [x] 可见 Chromium 实机复核 `/`（英文亮/暗主题与章节 `1:05` 点击挂载 `youtube-nocookie.com/embed/i-rB-R5MM2w?autoplay=1&rel=0&modestbranding=1&playsinline=1&start=65`）与 `/zh-cn/`（中文原视频 `O0Al8Qz6kKs` 无回归），准备提交并推送至 `origin/main`

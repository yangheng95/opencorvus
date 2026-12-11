---
name: work-artifacts
description: Produce publication-grade editable DOCX documents (themes, portrait/landscape, TOC, footnotes, H1-H3, executive callouts, KPI strips, headers/footers, styled tables, inline runs, pictures, native charts with reference/trend lines), XLSX financial/business workbooks (live formulas, 18 number formats, multi-section headers, dropdown validations, sparklines, iconsets/databars, stacked/analytics charts), and PPTX decks (deck theme/footer, merged tables, connectors, high-contrast charts with reference/trend lines) through the OpenCorvus Work Artifact Harness.
aliases:
  - structured artifact production
  - presentation authoring
  - PowerPoint PPTX
  - Word DOCX
  - Excel XLSX
  - financial model
  - executive report
  - 工作产物生成
  - 演示文稿制作
  - 文档制作
  - 电子表格
  - 财务模型
auto_detect:
  task_signals:
    request_text_any:
      - docx
      - xlsx
      - pptx
      - word
      - excel
      - powerpoint
      - 演示文稿
      - 幻灯片
      - 文档
      - 电子表格
      - 财务模型
      - 汇报PPT
required_tools:
  - work_artifact_inspect
  - work_artifact_author
  - work_artifact_validate
metadata:
  opencorvus.profile-set: work-artifacts@1
---

# Work Artifacts

Produce publication-grade editable Office deliverables (`.docx`, `.xlsx`, `.pptx`) through the single OpenCorvus Work Artifact Harness, and visually verify every fresh derived render before delivery. Never substitute an outline, plain Markdown dump, or screenshot collection for the requested editable Office file.

## Workflow

Independent reviewers load this same Skill and its references, inspect the candidate and fresh renders, and return findings to the delivery owner. Final publication belongs to the authorized parent Work conversation or Expert Squad delivery owner; loading this Skill does not grant publication authority.

1. Read `references/common-lifecycle.md` and `references/design-craft.md` (essential aesthetic & financial-modeling craft rules!).
2. Read the matching profile reference before authoring:
   - `references/office-document.md` (`office.document@1` — Word `.docx`)
   - `references/office-spreadsheet.md` (`office.spreadsheet@1` — Excel `.xlsx`)
   - `references/office-presentation.md` (`office.presentation@1` — PowerPoint `.pptx`)
3. Call `work_artifact_author` with an exact qualified `profile` and a complete, well-designed typed plan.
4. Inspect the returned canonical attachment with `work_artifact_inspect`.
5. Validate that exact attachment with `work_artifact_validate`.
6. Visually inspect EVERY fresh rendered PNG (and derived PDF for DOCX/XLSX). Repair the typed authoring plan and repeat the full lifecycle whenever layout, typography, hierarchy, contrast, alignment, or visual craft is weak.
7. Read `references/review.md` and resolve confirmed review findings.
8. Give `work_artifact_deliver` the exact final validation receipt. Delivery revalidates and rerenders the candidate; only the current authorized Work conversation or Expert Squad delivery owner publishes it.

When the user requests a project file path, save the exact delivered source with the ordinary `write` tool using `attachmentUrl` and `filePath`. This preserves the binary bytes without replacing the canonical source.

To inspect an existing project PPTX, DOCX or XLSX, use ordinary `read` on its path to capture the original bytes as a canonical source snapshot, then inspect the returned exact `profile` and `source.url` with `work_artifact_inspect`.

Read `references/security.md` before using user-supplied images or handling external links, macros, embedded objects, media, templates, or existing files.

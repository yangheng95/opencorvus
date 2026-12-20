import { DOCUMENT_THEME_PALETTES } from "../office-themes"
import z from "zod"
import { AuthorOfficeDocumentInput, documentNativeBlocks, sideMarginCm } from "./document-plan"
import { projectID, stagePicture } from "../office-runtime-base"
import { isCjkLocale } from "./primitives"
import { documentText } from "./native-readback"
import { stripHex } from "./spreadsheet-plan"
import { officeChartLabelProps } from "../office-chart"
import { niceMajorUnit, formatChartReferenceLine } from "./chart-verification"

export async function appendDocumentCommands(
  plan: z.output<typeof AuthorOfficeDocumentInput>,
  commands: Array<Record<string, unknown>>,
  directory: string,
  currentProjectID: ReturnType<typeof projectID>,
  inputBytes: number,
  signal?: AbortSignal,
) {
  const theme = DOCUMENT_THEME_PALETTES[plan.theme ?? "executive"]
  const cjkLocale = isCjkLocale(plan.locale)
  const blocks = documentNativeBlocks(plan)
  const neededStyles = new Set<string>(["BodyModern"])
  for (const block of blocks) {
    if (block.kind === "picture" || block.kind === "chart") {
      neededStyles.add("Figure")
      continue
    }
    if (block.kind !== "paragraph") continue
    if (block.semantic === "title") neededStyles.add("Title")
    else if (block.semantic === "subtitle") neededStyles.add("Subtitle")
    else if (block.semantic === "heading1") neededStyles.add("Heading1")
    else if (block.semantic === "heading2") neededStyles.add("Heading2")
    else if (block.semantic === "heading3") neededStyles.add("Heading3")
    else if (block.semantic === "callout") neededStyles.add("Callout")
    else if (block.semantic === "quote") neededStyles.add("Quote")
    else if (block.semantic === "caption") neededStyles.add("Caption")
    else if (block.semantic === "divider") neededStyles.add("Divider")
  }
  const rootSectionProps: Record<string, string> = {
    marginLeft: `${sideMarginCm}cm`,
    marginRight: `${sideMarginCm}cm`,
    ...(plan.first_page_different ? { titlePage: "true" } : {}),
    ...(plan.orientation === "landscape" ? { orientation: "landscape" } : {}),
  }
  commands.push({ command: "set", path: "/", props: rootSectionProps })
  for (const style of neededStyles) {
    commands.push({
      command: "add",
      parent: "/styles",
      type: "style",
      props: { id: style, type: "paragraph", basedOn: "Normal" },
    })
  }
  if (plan.header) {
    commands.push({
      command: "add",
      parent: "/",
      type: "header",
      props: {
        text: documentText(plan.header.text).replaceAll("\n", " "),
        align: plan.header.align ?? "right",
        size: "9pt",
        color: theme.mutedColor,
      },
    })
  }
  if (plan.footer) {
    const rawFooterText = plan.footer.text ? documentText(plan.footer.text).replaceAll("\n", " ").trimEnd() : undefined
    const footerText = rawFooterText && plan.footer.page_numbers ? `${rawFooterText} · ` : rawFooterText
    commands.push({
      command: "add",
      parent: "/",
      type: "footer",
      props: {
        ...(footerText ? { text: footerText } : {}),
        align: plan.footer.align ?? "center",
        size: "9pt",
        color: theme.mutedColor,
        ...(plan.footer.page_numbers ? { field: "page" } : {}),
      },
    })
  }
  let tableIndex = 0
  let bodyParagraphIndex = 0
  let pictureIndex = 0
  let pictureInputBytes = 0
  for (const block of blocks) {
    if (block.kind === "table") {
      const tablePath = `/body/tbl[${++tableIndex}]`
      const rows = [block.columns, ...block.rows]
      if (block.variant === "kpi") {
        commands.push({
          command: "add",
          parent: "/body",
          type: "table",
          props: {
            rows: String(rows.length),
            cols: String(block.columns.length),
            width: "100%",
            layout: "fixed",
            padding: "110",
            "border.top": `single;12;${theme.accentRuleColor}`,
            "border.bottom": `single;6;${theme.tableBorderColor}`,
            "border.horizontal": "none",
            "border.vertical": `single;12;FFFFFF`,
            "border.left": "none",
            "border.right": "none",
          },
        })
        rows.forEach((row, rowIndex) => {
          const rowPath = `${tablePath}/tr[${rowIndex + 1}]`
          commands.push({ command: "set", path: rowPath, props: { cantSplit: "true" } })
          const isLabelRow = rowIndex === 0
          const isValueRow = rowIndex === 1
          row.forEach((text, columnIndex) => {
            const cellPath = `${rowPath}/tc[${columnIndex + 1}]`
            const tone = block.kpi_tones?.[columnIndex]
            const noteColor =
              tone === "positive"
                ? theme.positiveColor
                : tone === "negative"
                  ? theme.negativeColor
                  : tone === "accent"
                    ? theme.accentRuleColor
                    : theme.mutedColor
            const noteBold =
              !isLabelRow && !isValueRow && (tone === "positive" || tone === "negative" || tone === "accent")
            commands.push({ command: "set", path: cellPath, props: { shd: theme.kpiCardBg } })
            commands.push({
              command: "set",
              path: `${cellPath}/p[1]`,
              props: {
                text: documentText(text).replaceAll("\n", "\v"),
                size: isValueRow ? "17pt" : isLabelRow ? "9pt" : "9.5pt",
                bold: String(isValueRow || noteBold),
                color: isLabelRow ? theme.kpiLabelColor : isValueRow ? theme.kpiValueColor : noteColor,
                align: "center",
                firstLineIndent: "0pt",
                spaceBefore: isLabelRow ? "6pt" : isValueRow ? "2pt" : "1pt",
                spaceAfter: isLabelRow ? "2pt" : isValueRow ? "2pt" : "6pt",
              },
            })
          })
        })
        continue
      }
      const useZebra = block.zebra ?? true
      commands.push({
        command: "add",
        parent: "/body",
        type: "table",
        props: {
          rows: String(rows.length),
          cols: String(block.columns.length),
          width: "100%",
          layout: "fixed",
          padding: "100",
          "border.top": `single;8;${theme.tableHeaderBorderColor}`,
          "border.bottom": `single;8;${theme.tableHeaderBorderColor}`,
          "border.horizontal": `single;4;${theme.tableBorderColor}`,
          "border.left": "none",
          "border.right": "none",
          "border.vertical": "none",
          ...(block.column_widths_twips ? { colWidths: block.column_widths_twips.join(",") } : {}),
        },
      })
      const cellStyleMap = new Map((block.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]))
      rows.forEach((row, rowIndex) => {
        const rowPath = `${tablePath}/tr[${rowIndex + 1}]`
        const isHeader = rowIndex === 0
        const isSummary = block.summary_row === true && rowIndex === rows.length - 1
        const isZebra = !isHeader && !isSummary && useZebra && rowIndex % 2 === 0
        commands.push({
          command: "set",
          path: rowPath,
          props: { cantSplit: "true", ...(isHeader ? { header: "true" } : {}) },
        })
        row.forEach((text, columnIndex) => {
          const cellPath = `${rowPath}/tc[${columnIndex + 1}]`
          const align = block.column_alignments?.[columnIndex]
          const customStyle = !isHeader ? cellStyleMap.get(`${rowIndex}:${columnIndex + 1}`) : undefined
          commands.push({
            command: "set",
            path: `${cellPath}/p[1]`,
            props: {
              text: documentText(text).replaceAll("\n", "\v"),
              size: "10.5pt",
              bold: String(customStyle?.bold ?? (isHeader || isSummary)),
              color: customStyle?.color
                ? stripHex(customStyle.color)
                : isHeader
                  ? theme.tableHeaderColor
                  : theme.bodyColor,
              ...(align ? { align } : {}),
              firstLineIndent: "0pt",
              spaceAfter: "0pt",
            },
          })
          const cellProps: Record<string, string> = { valign: "center" }
          if (isHeader) {
            cellProps.shd = theme.tableHeaderBg
          } else if (isSummary) {
            cellProps.shd = customStyle?.fill ? stripHex(customStyle.fill) : theme.tableSummaryBg
            cellProps["border.top"] = `single;6;${theme.tableHeaderBorderColor}`
          } else if (customStyle?.fill) {
            cellProps.shd = stripHex(customStyle.fill)
          } else if (isZebra) {
            cellProps.shd = theme.tableZebraBg
          }
          commands.push({ command: "set", path: cellPath, props: cellProps })
        })
        const rowMerges = (block.merges ?? [])
          .filter((merge) => merge.row === rowIndex + 1)
          .toSorted((a, b) => b.col - a.col)
        for (const merge of rowMerges) {
          commands.push({
            command: "set",
            path: `${rowPath}/tc[${merge.col}]`,
            props: { colspan: String(merge.col_span) },
          })
        }
      })
      continue
    }
    bodyParagraphIndex++
    if (block.kind === "page_break") {
      commands.push({
        command: "add",
        parent: "/body",
        type: "pagebreak",
        props: {},
      })
      continue
    }
    if (block.kind === "toc") {
      bodyParagraphIndex++
      commands.push({
        command: "add",
        parent: "/body",
        type: "toc",
        props: {
          title: block.title,
          levels: block.levels,
          hyperlinks: String(block.hyperlinks),
          pageNumbers: String(block.page_numbers),
        },
      })
      continue
    }
    if (block.kind === "chart") {
      const chartColors = (
        block.colors ? block.colors.map(stripHex) : theme.chartColors.slice(0, Math.max(1, block.series.length))
      ).join(",")
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: "",
          style: "Figure",
          align: "center",
          firstLineIndent: "0pt",
          spaceBefore: "8pt",
          spaceAfter: "4pt",
          ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
        },
      })
      commands.push({
        command: "add",
        parent: `/body/p[${bodyParagraphIndex}]`,
        type: "chart",
        props: {
          chartType: block.chart_type,
          title: block.title,
          categories: block.categories.join(","),
          data: block.series.map((series) => `${series.name}:${series.values.join(",")}`).join(";"),
          colors: chartColors,
          width: `${block.width_cm ?? (plan.orientation === "landscape" ? 21 : 14.5)}cm`,
          height: `${block.height_cm ?? 7.8}cm`,
          legend: block.legend ?? (block.series.length > 1 ? "bottom" : "none"),
          ...officeChartLabelProps(block),
          ...(block.axis_title ? { axistitle: block.axis_title } : {}),
          ...(block.category_title ? { catTitle: block.category_title } : {}),
          ...(block.axis_min !== undefined ? { axismin: String(block.axis_min) } : {}),
          ...(block.axis_max !== undefined ? { axismax: String(block.axis_max) } : {}),
          ...(() => {
            const unit = niceMajorUnit(block.axis_min, block.axis_max, block.major_unit)
            return unit ? { majorunit: unit } : {}
          })(),
          ...(block.disp_units ? { dispunits: block.disp_units } : {}),
          ...(block.axis_num_fmt ? { axisnumfmt: block.axis_num_fmt } : {}),
          ...(block.reference_line ? { referenceline: formatChartReferenceLine(block.reference_line) } : {}),
          ...(block.trendline ? { trendline: block.trendline } : {}),
          ...(block.smooth ? { smooth: "true" } : {}),
          ...(block.markers ? { marker: "circle:5" } : {}),
          gridlines: "E2E8F0:0.5",
          roundedcorners: "true",
        },
      })
      continue
    }
    if (block.kind === "picture") {
      const staged = await stagePicture({
        signal,
        projectID: currentProjectID,
        sourceUrl: block.source_url,
        directory,
        index: ++pictureIndex,
        maxBytes: inputBytes - pictureInputBytes,
      })
      pictureInputBytes += staged.bytes
      if (pictureInputBytes > inputBytes) {
        throw new Error(`document picture inputs exceed ${inputBytes} bytes`)
      }
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: "",
          style: "Figure",
          align: "center",
          firstLineIndent: "0pt",
          spaceBefore: "8pt",
          spaceAfter: "4pt",
          ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
        },
      })
      commands.push({
        command: "add",
        parent: `/body/p[${bodyParagraphIndex}]`,
        type: "picture",
        props: {
          src: staged.destination,
          alt: block.alt,
          width: `${block.width_cm ?? 14}cm`,
          ...(block.height_cm !== undefined ? { height: `${block.height_cm}cm` } : {}),
        },
      })
      continue
    }
    if (block.semantic === "divider") {
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: "",
          style: "Divider",
          firstLineIndent: "0pt",
          spaceBefore: "6pt",
          spaceAfter: "10pt",
          "pbdr.bottom": `single;6;${theme.dividerColor}`,
        },
      })
      continue
    }
    if (block.semantic === "callout") {
      const tone = block.callout_tone ?? "accent"
      const bg =
        tone === "info"
          ? theme.calloutInfoBg
          : tone === "warn"
            ? theme.calloutWarnBg
            : tone === "success"
              ? theme.calloutSuccessBg
              : theme.calloutBg
      const borderColor =
        tone === "info"
          ? theme.calloutInfoBorder
          : tone === "warn"
            ? theme.calloutWarnBorder
            : tone === "success"
              ? theme.calloutSuccessBorder
              : theme.calloutBorder
      if (block.callout_title && block.callout_body !== undefined) {
        commands.push({
          command: "add",
          parent: "/body",
          type: "p",
          props: {
            text: documentText(block.callout_title).replaceAll("\n", "\v"),
            style: "Callout",
            size: "10.5pt",
            bold: "true",
            color: borderColor,
            fill: bg,
            "pbdr.left": `single;24;${borderColor};12`,
            "pbdr.top": `single;6;${bg};8`,
            "pbdr.bottom": `single;6;${bg};8`,
            "pbdr.right": `single;6;${bg};12`,
            indent: "8pt",
            rightIndent: "8pt",
            firstLineIndent: "0pt",
            spaceBefore: "10pt",
            spaceAfter: "14pt",
            lineSpacing: "1.42",
            ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
          },
        })
        commands.push({
          command: "add",
          parent: `/body/p[${bodyParagraphIndex}]`,
          type: "run",
          props: {
            text: `\v${documentText(block.callout_body).replaceAll("\n", "\v")}`,
            size: "10.5pt",
            bold: "false",
            color: theme.bodyColor,
          },
        })
      } else {
        commands.push({
          command: "add",
          parent: "/body",
          type: "p",
          props: {
            text: documentText(block.text).replaceAll("\n", "\v"),
            style: "Callout",
            size: "10.5pt",
            color: theme.bodyColor,
            fill: bg,
            "pbdr.left": `single;24;${borderColor};12`,
            "pbdr.top": `single;6;${bg};8`,
            "pbdr.bottom": `single;6;${bg};8`,
            "pbdr.right": `single;6;${bg};12`,
            indent: "8pt",
            rightIndent: "8pt",
            firstLineIndent: "0pt",
            spaceBefore: "10pt",
            spaceAfter: "14pt",
            lineSpacing: "1.42",
            ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
          },
        })
      }
      if (block.footnote) {
        commands.push({
          command: "add",
          parent: `/body/p[${bodyParagraphIndex}]`,
          type: "footnote",
          props: { text: documentText(block.footnote) },
        })
      }
      continue
    }
    if (block.semantic === "quote") {
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: documentText(block.text).replaceAll("\n", "\v"),
          style: "Quote",
          size: "10.5pt",
          italic: String(!cjkLocale),
          color: theme.mutedColor,
          fill: theme.quoteBg,
          "pbdr.left": `single;18;${theme.quoteBorder};10`,
          "pbdr.top": `single;6;${theme.quoteBg};6`,
          "pbdr.bottom": `single;6;${theme.quoteBg};6`,
          "pbdr.right": `single;6;${theme.quoteBg};10`,
          indent: "10pt",
          rightIndent: "10pt",
          firstLineIndent: "0pt",
          spaceBefore: "8pt",
          spaceAfter: "12pt",
          lineSpacing: "1.38",
          ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
        },
      })
      continue
    }
    if (block.semantic === "subtitle") {
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: documentText(block.text).replaceAll("\n", "\v"),
          style: "Subtitle",
          size: "11.5pt",
          color: theme.mutedColor,
          firstLineIndent: "0pt",
          spaceBefore: "0pt",
          spaceAfter: "14pt",
          "pbdr.bottom": `single;6;${theme.dividerColor}`,
          keepNext: "true",
          keepLines: "true",
          ...(block.align ? { align: block.align } : {}),
          ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
        },
      })
      continue
    }
    if (block.semantic === "caption") {
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: documentText(block.text).replaceAll("\n", "\v"),
          style: "Caption",
          size: "9.5pt",
          italic: String(!cjkLocale),
          color: theme.mutedColor,
          firstLineIndent: "0pt",
          spaceBefore: "2pt",
          spaceAfter: "10pt",
          ...(block.align ? { align: block.align } : {}),
        },
      })
      continue
    }
    if (block.runs && block.runs.length > 0) {
      const [firstRun, ...restRuns] = block.runs
      commands.push({
        command: "add",
        parent: "/body",
        type: "p",
        props: {
          text: documentText(firstRun!.text).replaceAll("\n", "\v"),
          style: "BodyModern",
          size: firstRun!.code ? "10pt" : "11pt",
          bold: String(firstRun!.bold ?? false),
          italic: String(firstRun!.italic ?? false),
          color: firstRun!.color ? stripHex(firstRun!.color) : theme.bodyColor,
          ...(firstRun!.code ? { font: "Consolas", shd: "F1F5F9" } : {}),
          spaceAfter: "8pt",
          lineSpacing: "1.32",
          firstLineIndent: `${block.first_line_indent_pt ?? 0}pt`,
          ...(block.align ? { align: block.align } : {}),
          ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
        },
      })
      for (const run of restRuns) {
        commands.push({
          command: "add",
          parent: `/body/p[${bodyParagraphIndex}]`,
          type: "run",
          props: {
            text: documentText(run.text).replaceAll("\n", "\v"),
            size: run.code ? "10pt" : "11pt",
            bold: String(run.bold ?? false),
            italic: String(run.italic ?? false),
            color: run.color ? stripHex(run.color) : theme.bodyColor,
            ...(run.code ? { font: "Consolas", shading: "F1F5F9" } : {}),
          },
        })
      }
      if (block.footnote) {
        commands.push({
          command: "add",
          parent: `/body/p[${bodyParagraphIndex}]`,
          type: "footnote",
          props: { text: documentText(block.footnote) },
        })
      }
      continue
    }
    const isHeadingLike =
      block.semantic === "title" ||
      block.semantic === "heading1" ||
      block.semantic === "heading2" ||
      block.semantic === "heading3"
    const style =
      block.semantic === "title"
        ? "Title"
        : block.semantic === "heading1"
          ? "Heading1"
          : block.semantic === "heading2"
            ? "Heading2"
            : block.semantic === "heading3"
              ? "Heading3"
              : block.list
                ? "Normal"
                : "BodyModern"
    const size =
      block.semantic === "title"
        ? "22pt"
        : block.semantic === "heading1"
          ? "15.5pt"
          : block.semantic === "heading2"
            ? "13pt"
            : block.semantic === "heading3"
              ? "11.5pt"
              : "11pt"
    const color =
      block.semantic === "title"
        ? theme.titleColor
        : block.semantic === "heading1"
          ? theme.heading1Color
          : block.semantic === "heading2"
            ? theme.heading2Color
            : block.semantic === "heading3"
              ? theme.heading3Color
              : theme.bodyColor
    const props: Record<string, string> = {
      text: documentText(block.text).replaceAll("\n", "\v"),
      style,
      size,
      color,
      spaceBefore:
        block.semantic === "heading1"
          ? "14pt"
          : block.semantic === "heading2"
            ? "10pt"
            : block.semantic === "heading3"
              ? "8pt"
              : "0pt",
      spaceAfter:
        block.semantic === "title"
          ? "8pt"
          : block.semantic === "heading1"
            ? "8pt"
            : block.semantic === "heading2" || block.semantic === "heading3"
              ? "6pt"
              : block.list
                ? "4pt"
                : "8pt",
      lineSpacing: isHeadingLike ? "1.2" : "1.32",
      ...(block.semantic === "heading1" && theme.id !== "minimal"
        ? { "pbdr.bottom": `single;6;${theme.accentRuleColor}` }
        : {}),
      ...(block.list
        ? {
            listStyle: block.list.type,
            ...(block.list.first ? { start: "1" } : {}),
          }
        : { firstLineIndent: `${block.first_line_indent_pt ?? 0}pt` }),
      bold: String(isHeadingLike),
      ...(block.align ? { align: block.align } : {}),
      ...(block.page_break_before === undefined ? {} : { pageBreakBefore: String(block.page_break_before) }),
      ...(isHeadingLike ? { keepNext: "true", keepLines: "true" } : {}),
    }
    commands.push({ command: "add", parent: "/body", type: "p", props })
    if (block.footnote) {
      commands.push({
        command: "add",
        parent: `/body/p[${bodyParagraphIndex}]`,
        type: "footnote",
        props: { text: documentText(block.footnote) },
      })
    }
  }
}

import {
  AuthorWorkArtifactInput,
  NATIVE_SLIDE_WIDTH_CM,
  DEFAULT_PRESENTATION_CHART_COLORS,
} from "./presentation.schema"
import { presentationNotesText } from "./presentation.inspect"
import { stagePicture } from "./office-runtime-base"
import { OFFICE_PROFILE_LIMITS } from "@/work-artifact/profile-registry"
import { officeChartLabelProps } from "./office-chart"

type OfficeCliCommand =
  | {
      command: "add"
      parent: string
      type: "slide" | "shape" | "picture" | "chart" | "table" | "connector" | "paragraph" | "run"
      props: Record<string, string>
    }
  | {
      command: "set"
      path: string
      props: Record<string, string>
    }

function cm(value: number): string {
  return `${value}cm`
}

function stripColor(value: string): string {
  return value.startsWith("#") ? value.slice(1) : value
}

function roundRectAdjValue(widthCm: number, heightCm: number, explicit?: number): string {
  if (explicit !== undefined) return `adj:val ${explicit}`
  const minEdge = Math.max(0.5, Math.min(widthCm, heightCm))
  const computed = Math.max(1500, Math.min(10_000, Math.round((0.32 / minEdge) * 100_000)))
  return `adj:val ${computed}`
}

async function authorCommands(
  input: AuthorWorkArtifactInput,
  directory: string,
  currentProjectID: string,
  signal?: AbortSignal,
): Promise<OfficeCliCommand[]> {
  const commands: OfficeCliCommand[] = []
  if (input.theme) {
    const themeProps: Record<string, string> = {
      ...(input.theme.heading_font ? { headingFont: input.theme.heading_font } : {}),
      ...(input.theme.body_font ? { bodyFont: input.theme.body_font } : {}),
      ...(input.theme.heading_font_ea ? { "headingFont.ea": input.theme.heading_font_ea } : {}),
      ...(input.theme.body_font_ea ? { "bodyFont.ea": input.theme.body_font_ea } : {}),
    }
    if (Object.keys(themeProps).length > 0) {
      commands.push({ command: "set", path: "/theme", props: themeProps })
    }
  }
  let pictureIndex = 0
  let pictureInputBytes = 0
  for (const [slideIndex, slide] of input.slides.entries()) {
    commands.push({
      command: "add",
      parent: "/",
      type: "slide",
      props: {
        layout: "Blank",
        background: slide.background_gradient ?? stripColor(slide.background),
      },
    })
    const parent = `/slide[${slideIndex + 1}]`
    if (slide.notes !== undefined) {
      commands.push(
        { command: "set", path: parent, props: { notes: presentationNotesText(slide.notes) } },
        { command: "set", path: `${parent}/notes`, props: { lang: input.locale } },
      )
    }
    let tableIndex = 0
    let shapeIndex = 0
    for (const element of slide.elements) {
      // The public width rounds the 16:9 canvas up by 120 EMU. Anchor
      // right-aligned elements at the native edge without stretching images.
      const width = Math.min(element.width, NATIVE_SLIDE_WIDTH_CM)
      const base = {
        x: cm(Math.min(element.x, NATIVE_SLIDE_WIDTH_CM - width)),
        y: cm(element.y),
        width: cm(width),
        height: cm(element.height),
      }
      if (element.kind === "table") {
        const tableNum = ++tableIndex
        const allRows = [element.columns, ...element.rows]
        const headerFill = stripColor(element.header_fill ?? "#1B3A5C")
        const headerColor = stripColor(element.header_color ?? "#FFFFFF")
        const bodyFill = stripColor(element.body_fill ?? "#FFFFFF")
        const bodyColor = stripColor(element.body_color ?? "#1F2937")
        const zebraFill = stripColor(element.zebra_fill ?? "#F8FAFC")
        const borderColor = stripColor(element.border_color ?? "#E2E8F0")
        const fontSize = element.font_size ?? 13
        const banded = element.banded_rows ?? true
        const cellPadding = cm(element.padding_cm ?? 0.22)
        const cellStyleMap = new Map((element.cell_styles ?? []).map((style) => [`${style.row}:${style.col}`, style]))
        commands.push({
          command: "add",
          parent,
          type: "table",
          props: {
            ...base,
            rows: String(allRows.length),
            cols: String(element.columns.length),
            headerFill,
            bodyFill,
            bandedRows: String(banded),
            ...(element.col_widths_cm ? { colWidths: element.col_widths_cm.map(cm).join(",") } : {}),
            "border.top": `1pt solid ${headerFill}`,
            "border.bottom": `1pt solid ${headerFill}`,
            "border.horizontal": `0.5pt solid ${borderColor}`,
            "border.left": "none",
            "border.right": "none",
            "border.vertical": "none",
          },
        })
        const tablePath = `${parent}/table[${tableNum}]`
        allRows.forEach((row, rowIndex) => {
          const isHeader = rowIndex === 0
          const isSummary = element.summary_row === true && rowIndex === allRows.length - 1
          const defaultCellFill = isHeader
            ? headerFill
            : isSummary
              ? zebraFill
              : banded && rowIndex % 2 === 0
                ? zebraFill
                : bodyFill
          row.forEach((cellText, colIndex) => {
            const custom = !isHeader ? cellStyleMap.get(`${rowIndex}:${colIndex + 1}`) : undefined
            commands.push({
              command: "set",
              path: `${tablePath}/tr[${rowIndex + 1}]/tc[${colIndex + 1}]`,
              props: {
                text: cellText,
                size: `${fontSize}pt`,
                bold: String(custom?.bold ?? (isHeader || isSummary)),
                color: custom?.color ? stripColor(custom.color) : isHeader ? headerColor : bodyColor,
                fill: custom?.fill ? stripColor(custom.fill) : defaultCellFill,
                align: element.column_alignments?.[colIndex] ?? "left",
                valign: "middle",
                padding: cellPadding,
                ...(element.font ? { font: element.font } : {}),
                ...(isSummary ? { "border.top": `1pt solid ${headerFill}` } : {}),
              },
            })
          })
        })
        for (const merge of element.merges ?? []) {
          commands.push({
            command: "set",
            path: `${tablePath}/tr[${merge.row}]/tc[${merge.col}]`,
            props: {
              ...(merge.col_span ? { colspan: String(merge.col_span) } : {}),
              ...(merge.row_span ? { rowspan: String(merge.row_span) } : {}),
            },
          })
        }
        continue
      }
      if (element.kind === "picture") {
        const staged = await stagePicture({
          signal,
          projectID: currentProjectID,
          sourceUrl: element.source_url,
          directory,
          index: ++pictureIndex,
          maxBytes: OFFICE_PROFILE_LIMITS.inputBytes - pictureInputBytes,
        })
        pictureInputBytes += staged.bytes
        if (pictureInputBytes > OFFICE_PROFILE_LIMITS.inputBytes) {
          throw new Error(`presentation picture inputs exceed ${OFFICE_PROFILE_LIMITS.inputBytes} bytes`)
        }
        commands.push({
          command: "add",
          parent,
          type: "picture",
          props: {
            ...base,
            src: staged.destination,
            alt: element.alt,
            ...(element.crop ? { crop: element.crop } : {}),
            ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
          },
        })
        continue
      }
      if (element.kind === "connector") {
        commands.push({
          command: "add",
          parent,
          type: "connector",
          props: {
            ...base,
            shape: element.shape,
            color: element.color,
            lineWidth: `${element.line_width_pt}pt`,
            ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
            ...(element.head_end ? { headEnd: element.head_end } : {}),
            ...(element.tail_end ? { tailEnd: element.tail_end } : {}),
            ...(element.text ? { text: element.text } : {}),
          },
        })
        continue
      }
      if (element.kind === "chart") {
        const resolvedColors = (
          element.colors ??
          Array.from(
            { length: element.series.length },
            (_, idx) => DEFAULT_PRESENTATION_CHART_COLORS[idx % DEFAULT_PRESENTATION_CHART_COLORS.length]!,
          )
        ).map(stripColor)
        const refLineProp = element.reference_line
          ? (() => {
              const color = stripColor(element.reference_line.color ?? "#DC2626")
              const dash = element.reference_line.dash ?? "dash"
              return element.reference_line.label
                ? `${element.reference_line.value}:${color}:${element.reference_line.label}:${dash}`
                : `${element.reference_line.value}:${color}::${dash}`
            })()
          : undefined
        const majorUnitProp = (() => {
          if (element.major_unit !== undefined) return String(element.major_unit)
          if (element.axis_min === undefined || element.axis_max === undefined) return undefined
          const span = element.axis_max - element.axis_min
          if (!Number.isFinite(span) || span <= 0) return undefined
          const rough = span / 5
          const mag = Math.pow(10, Math.floor(Math.log10(rough)))
          const norm = rough / mag
          const step = norm <= 1.2 ? 1 : norm <= 2.8 ? 2 : norm <= 6.5 ? 5 : 10
          const unit = Number((step * mag).toPrecision(12))
          return unit > 0 ? String(unit) : undefined
        })()
        commands.push({
          command: "add",
          parent,
          type: "chart",
          props: {
            ...base,
            chartType: element.chart_type,
            title: element.title,
            categories: element.categories.join(","),
            data: element.series.map((series) => `${series.name}:${series.values.join(",")}`).join(";"),
            colors: resolvedColors.join(","),
            legend: element.legend,
            ...officeChartLabelProps(element),
            gridlines: "E2E8F0:0.5",
            roundedCorners: "true",
            ...(element.disp_units ? { dispunits: element.disp_units } : {}),
            ...(element.axis_num_fmt ? { axisnumfmt: element.axis_num_fmt } : {}),
            ...(element.axis_title ? { axistitle: element.axis_title } : {}),
            ...(element.category_title ? { catTitle: element.category_title } : {}),
            ...(element.axis_min !== undefined ? { axismin: String(element.axis_min) } : {}),
            ...(element.axis_max !== undefined ? { axismax: String(element.axis_max) } : {}),
            ...(majorUnitProp ? { majorunit: majorUnitProp } : {}),
            ...(refLineProp ? { referenceline: refLineProp } : {}),
            ...(element.trendline ? { trendline: element.trendline } : {}),
            ...(element.smooth ? { smooth: "true" } : {}),
            ...(element.markers ? { marker: "circle:5" } : {}),
          },
        })
        continue
      }
      const currentShapeNum = ++shapeIndex
      const shapePath = `${parent}/shape[${currentShapeNum}]`
      const lineValue =
        element.line === "none"
          ? "none"
          : element.line_width_pt !== undefined
            ? `${stripColor(element.line)}:${element.line_width_pt}`
            : stripColor(element.line)
      const roundRectAdj =
        element.geometry === "roundRect"
          ? roundRectAdjValue(element.width, element.height, element.corner_radius)
          : undefined
      if (element.paragraphs && element.paragraphs.length > 0) {
        const [firstPara, ...restParas] = element.paragraphs
        const firstRuns = firstPara!.runs
        const seedText = firstRuns ? firstRuns[0]!.text : firstPara!.text!
        const seedFont = (firstRuns ? firstRuns[0]!.font : undefined) ?? firstPara!.font ?? element.font
        const seedSize = (firstRuns ? firstRuns[0]!.font_size : undefined) ?? firstPara!.font_size ?? element.font_size
        const seedColor = (firstRuns ? firstRuns[0]!.color : undefined) ?? firstPara!.color ?? element.color
        const seedBold = (firstRuns ? firstRuns[0]!.bold : undefined) ?? firstPara!.bold ?? element.bold
        const seedItalic = (firstRuns ? firstRuns[0]!.italic : undefined) ?? firstPara!.italic ?? element.italic
        const firstList = firstPara!.list_style
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            ...base,
            geometry: element.geometry,
            ...(roundRectAdj ? { adj: roundRectAdj } : {}),
            ...(element.gradient
              ? { gradient: element.gradient }
              : { fill: element.fill === "none" ? "none" : stripColor(element.fill) }),
            line: lineValue,
            ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
            ...(element.kind === "shape" ? { opacity: String(element.opacity) } : {}),
            text: seedText,
            size: String(seedSize),
            color: stripColor(seedColor),
            bold: String(seedBold),
            ...(seedItalic !== undefined ? { italic: String(seedItalic) } : {}),
            align: firstPara!.align ?? element.align,
            valign: element.valign,
            ...(seedFont ? { font: seedFont } : {}),
            ...(firstList && firstList !== "none" ? { list: firstList === "numbered" ? "numbered" : "bullet" } : {}),
            ...(firstPara!.line_spacing !== undefined
              ? { lineSpacing: `${firstPara!.line_spacing}x` }
              : element.line_spacing !== undefined
                ? { lineSpacing: `${element.line_spacing}x` }
                : {}),
            ...(element.margin_cm !== undefined ? { margin: cm(element.margin_cm) } : {}),
            ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
            ...(element.shadow ? { shadow: "CBD5E1" } : {}),
          },
        })
        if (firstPara!.space_before_pt !== undefined || firstPara!.space_after_pt !== undefined) {
          commands.push({
            command: "set",
            path: `${shapePath}/p[1]`,
            props: {
              ...(firstPara!.space_before_pt !== undefined ? { spaceBefore: `${firstPara!.space_before_pt}pt` } : {}),
              ...(firstPara!.space_after_pt !== undefined ? { spaceAfter: `${firstPara!.space_after_pt}pt` } : {}),
            },
          })
        }
        if (firstRuns && firstRuns.length > 1) {
          for (const run of firstRuns.slice(1)) {
            commands.push({
              command: "add",
              parent: `${shapePath}/p[1]`,
              type: "run",
              props: {
                text: run.text,
                size: `${run.font_size ?? firstPara!.font_size ?? element.font_size}pt`,
                color: stripColor(run.color ?? firstPara!.color ?? element.color),
                bold: String(run.bold ?? firstPara!.bold ?? element.bold),
                ...(run.italic !== undefined ? { italic: String(run.italic) } : {}),
                ...((run.font ?? firstPara!.font ?? element.font)
                  ? { font: (run.font ?? firstPara!.font ?? element.font)! }
                  : {}),
              },
            })
          }
        }
        restParas.forEach((para, idx) => {
          const paraNum = idx + 2
          const paraRuns = para.runs
          const pText = paraRuns ? paraRuns[0]!.text : para.text!
          const pFont = (paraRuns ? paraRuns[0]!.font : undefined) ?? para.font ?? element.font
          const pSize = (paraRuns ? paraRuns[0]!.font_size : undefined) ?? para.font_size ?? element.font_size
          const pColor = (paraRuns ? paraRuns[0]!.color : undefined) ?? para.color ?? element.color
          const pBold = (paraRuns ? paraRuns[0]!.bold : undefined) ?? para.bold ?? element.bold
          const pItalic = (paraRuns ? paraRuns[0]!.italic : undefined) ?? para.italic ?? element.italic
          const pList = para.list_style
          const pLineSpacing = para.line_spacing ?? element.line_spacing
          commands.push({
            command: "add",
            parent: shapePath,
            type: "paragraph",
            props: {
              text: pText,
              size: `${pSize}pt`,
              color: stripColor(pColor),
              bold: String(pBold),
              ...(pItalic !== undefined ? { italic: String(pItalic) } : {}),
              align: para.align ?? element.align,
              ...(pFont ? { font: pFont } : {}),
              ...(pList && pList !== "none" ? { list: pList === "numbered" ? "numbered" : "bullet" } : {}),
              ...(pLineSpacing !== undefined ? { lineSpacing: `${pLineSpacing}x` } : {}),
              ...(para.space_before_pt !== undefined ? { spaceBefore: `${para.space_before_pt}pt` } : {}),
              ...(para.space_after_pt !== undefined ? { spaceAfter: `${para.space_after_pt}pt` } : {}),
            },
          })
          if (paraRuns && paraRuns.length > 1) {
            for (const run of paraRuns.slice(1)) {
              commands.push({
                command: "add",
                parent: `${shapePath}/p[${paraNum}]`,
                type: "run",
                props: {
                  text: run.text,
                  size: `${run.font_size ?? para.font_size ?? element.font_size}pt`,
                  color: stripColor(run.color ?? para.color ?? element.color),
                  bold: String(run.bold ?? para.bold ?? element.bold),
                  ...(run.italic !== undefined ? { italic: String(run.italic) } : {}),
                  ...((run.font ?? para.font ?? element.font)
                    ? { font: (run.font ?? para.font ?? element.font)! }
                    : {}),
                },
              })
            }
          }
        })
        continue
      }
      commands.push({
        command: "add",
        parent,
        type: "shape",
        props: {
          ...base,
          geometry: element.geometry,
          ...(roundRectAdj ? { adj: roundRectAdj } : {}),
          ...(element.gradient
            ? { gradient: element.gradient }
            : { fill: element.fill === "none" ? "none" : stripColor(element.fill) }),
          line: lineValue,
          ...(element.line_dash && element.line_dash !== "solid" ? { lineDash: element.line_dash } : {}),
          ...(element.kind === "shape" ? { opacity: String(element.opacity) } : {}),
          ...(element.text ? { text: element.text } : {}),
          size: String(element.font_size),
          color: stripColor(element.color),
          bold: String(element.bold),
          ...(element.italic !== undefined ? { italic: String(element.italic) } : {}),
          align: element.align,
          valign: element.valign,
          ...(element.font ? { font: element.font } : {}),
          ...(element.list_style ? { list: element.list_style === "numbered" ? "numbered" : "bullet" } : {}),
          ...(element.line_spacing !== undefined ? { lineSpacing: `${element.line_spacing}x` } : {}),
          ...(element.margin_cm !== undefined ? { margin: cm(element.margin_cm) } : {}),
          ...(element.rotation !== undefined ? { rotation: String(element.rotation) } : {}),
          ...(element.shadow ? { shadow: "CBD5E1" } : {}),
        },
      })
    }
    if (input.footer && !(input.footer.skip_first_slide && slideIndex === 0)) {
      const footerColor = stripColor(input.footer.color ?? "#64748B")
      const footerFont = input.theme?.body_font_ea ?? input.theme?.body_font ?? "Arial"
      commands.push({
        command: "add",
        parent,
        type: "shape",
        props: {
          x: "1.5cm",
          y: "17.95cm",
          width: "30.867cm",
          height: "0.03cm",
          geometry: "rect",
          fill: "E2E8F0",
          line: "none",
        },
      })
      if (input.footer.text) {
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            x: "1.5cm",
            y: "18.12cm",
            width: "24cm",
            height: "0.7cm",
            geometry: "rect",
            fill: "none",
            line: "none",
            text: input.footer.text,
            font: footerFont,
            size: "9.5",
            color: footerColor,
            align: "left",
            valign: "middle",
          },
        })
      }
      if (input.footer.page_numbers) {
        commands.push({
          command: "add",
          parent,
          type: "shape",
          props: {
            x: "27.5cm",
            y: "18.12cm",
            width: "4.867cm",
            height: "0.7cm",
            geometry: "rect",
            fill: "none",
            line: "none",
            text: `${slideIndex + 1} / ${input.slides.length}`,
            font: footerFont,
            size: "9.5",
            color: footerColor,
            align: "right",
            valign: "middle",
          },
        })
      }
    }
  }
  return commands
}

export { authorCommands }

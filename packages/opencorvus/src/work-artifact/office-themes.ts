/**
 * Curated visual design themes for Office DOCX and XLSX work artifacts.
 * All colors are 6-digit uppercase hex (no leading #) matching OfficeCLI's native OOXML properties.
 */

export const OFFICE_DOCUMENT_THEMES = ["executive", "editorial", "slate", "emerald", "warm", "minimal"] as const
export type OfficeDocumentThemeID = (typeof OFFICE_DOCUMENT_THEMES)[number]

export type OfficeDocumentTheme = Readonly<{
  id: OfficeDocumentThemeID
  titleColor: string
  heading1Color: string
  heading2Color: string
  heading3Color: string
  bodyColor: string
  mutedColor: string
  accentRuleColor: string
  dividerColor: string
  calloutBg: string
  calloutBorder: string
  calloutInfoBg: string
  calloutInfoBorder: string
  calloutWarnBg: string
  calloutWarnBorder: string
  calloutSuccessBg: string
  calloutSuccessBorder: string
  quoteBg: string
  quoteBorder: string
  tableHeaderBg: string
  tableHeaderColor: string
  tableZebraBg: string
  tableSummaryBg: string
  tableBorderColor: string
  tableHeaderBorderColor: string
  kpiCardBg: string
  kpiValueColor: string
  kpiLabelColor: string
  positiveColor: string
  negativeColor: string
  chartColors: readonly string[]
}>

export const DOCUMENT_THEME_PALETTES: Readonly<Record<OfficeDocumentThemeID, OfficeDocumentTheme>> = Object.freeze({
  executive: Object.freeze({
    id: "executive",
    titleColor: "0F2744",
    heading1Color: "1B3A5C",
    heading2Color: "2563EB",
    heading3Color: "1E293B",
    bodyColor: "1F2937",
    mutedColor: "64748B",
    accentRuleColor: "2563EB",
    dividerColor: "CBD5E1",
    calloutBg: "F0F5FF",
    calloutBorder: "2563EB",
    calloutInfoBg: "F1F5F9",
    calloutInfoBorder: "475569",
    calloutWarnBg: "FFFBEB",
    calloutWarnBorder: "D97706",
    calloutSuccessBg: "F0FDF4",
    calloutSuccessBorder: "15803D",
    quoteBg: "F8FAFC",
    quoteBorder: "94A3B8",
    tableHeaderBg: "1B3A5C",
    tableHeaderColor: "FFFFFF",
    tableZebraBg: "F8FAFC",
    tableSummaryBg: "EBF1F8",
    tableBorderColor: "E2E8F0",
    tableHeaderBorderColor: "1B3A5C",
    kpiCardBg: "F4F7FB",
    kpiValueColor: "0F2744",
    kpiLabelColor: "475569",
    positiveColor: "15803D",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["1B3A5C", "2563EB", "0EA5E9", "10B981", "F59E0B", "64748B"]),
  }),
  editorial: Object.freeze({
    id: "editorial",
    titleColor: "1C1917",
    heading1Color: "292524",
    heading2Color: "9A3412",
    heading3Color: "44403C",
    bodyColor: "292524",
    mutedColor: "78716C",
    accentRuleColor: "9A3412",
    dividerColor: "D6D3D1",
    calloutBg: "FDF6F0",
    calloutBorder: "9A3412",
    calloutInfoBg: "F5F5F4",
    calloutInfoBorder: "57534E",
    calloutWarnBg: "FFFBEB",
    calloutWarnBorder: "B45309",
    calloutSuccessBg: "F0FDF4",
    calloutSuccessBorder: "15803D",
    quoteBg: "FAF8F5",
    quoteBorder: "B45309",
    tableHeaderBg: "292524",
    tableHeaderColor: "FFFFFF",
    tableZebraBg: "FAF8F5",
    tableSummaryBg: "F0ECE6",
    tableBorderColor: "E7E5E4",
    tableHeaderBorderColor: "292524",
    kpiCardBg: "FAF6F1",
    kpiValueColor: "9A3412",
    kpiLabelColor: "57534E",
    positiveColor: "15803D",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["9A3412", "D97706", "57534E", "0F766E", "2563EB", "78716C"]),
  }),
  slate: Object.freeze({
    id: "slate",
    titleColor: "0F172A",
    heading1Color: "1E293B",
    heading2Color: "334155",
    heading3Color: "475569",
    bodyColor: "1E293B",
    mutedColor: "64748B",
    accentRuleColor: "475569",
    dividerColor: "CBD5E1",
    calloutBg: "F1F5F9",
    calloutBorder: "334155",
    calloutInfoBg: "F8FAFC",
    calloutInfoBorder: "64748B",
    calloutWarnBg: "FFFBEB",
    calloutWarnBorder: "D97706",
    calloutSuccessBg: "F0FDF4",
    calloutSuccessBorder: "15803D",
    quoteBg: "F8FAFC",
    quoteBorder: "64748B",
    tableHeaderBg: "334155",
    tableHeaderColor: "FFFFFF",
    tableZebraBg: "F8FAFC",
    tableSummaryBg: "E2E8F0",
    tableBorderColor: "E2E8F0",
    tableHeaderBorderColor: "334155",
    kpiCardBg: "F1F5F9",
    kpiValueColor: "0F172A",
    kpiLabelColor: "475569",
    positiveColor: "15803D",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["334155", "3B82F6", "06B6D4", "8B5CF6", "F59E0B", "94A3B8"]),
  }),
  emerald: Object.freeze({
    id: "emerald",
    titleColor: "064E3B",
    heading1Color: "065F46",
    heading2Color: "047857",
    heading3Color: "1F2937",
    bodyColor: "1F2937",
    mutedColor: "6B7280",
    accentRuleColor: "059669",
    dividerColor: "D1FAE5",
    calloutBg: "ECFDF5",
    calloutBorder: "059669",
    calloutInfoBg: "F3F4F6",
    calloutInfoBorder: "4B5563",
    calloutWarnBg: "FFFBEB",
    calloutWarnBorder: "D97706",
    calloutSuccessBg: "ECFDF5",
    calloutSuccessBorder: "047857",
    quoteBg: "F4FBF8",
    quoteBorder: "10B981",
    tableHeaderBg: "065F46",
    tableHeaderColor: "FFFFFF",
    tableZebraBg: "F4FBF8",
    tableSummaryBg: "E2F5EC",
    tableBorderColor: "D1E7DD",
    tableHeaderBorderColor: "065F46",
    kpiCardBg: "ECFDF5",
    kpiValueColor: "065F46",
    kpiLabelColor: "374151",
    positiveColor: "047857",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["065F46", "10B981", "0EA5E9", "F59E0B", "6366F1", "64748B"]),
  }),
  warm: Object.freeze({
    id: "warm",
    titleColor: "431407",
    heading1Color: "7C2D12",
    heading2Color: "B45309",
    heading3Color: "44403C",
    bodyColor: "292524",
    mutedColor: "78716C",
    accentRuleColor: "D97706",
    dividerColor: "E7E5E4",
    calloutBg: "FFF7ED",
    calloutBorder: "C2410C",
    calloutInfoBg: "FAF8F5",
    calloutInfoBorder: "78716C",
    calloutWarnBg: "FEF3C7",
    calloutWarnBorder: "B45309",
    calloutSuccessBg: "F0FDF4",
    calloutSuccessBorder: "15803D",
    quoteBg: "FFFBF5",
    quoteBorder: "D97706",
    tableHeaderBg: "7C2D12",
    tableHeaderColor: "FFFFFF",
    tableZebraBg: "FFFBF7",
    tableSummaryBg: "FDEBD8",
    tableBorderColor: "EEDAC5",
    tableHeaderBorderColor: "7C2D12",
    kpiCardBg: "FFF7ED",
    kpiValueColor: "7C2D12",
    kpiLabelColor: "57534E",
    positiveColor: "15803D",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["9A3412", "D97706", "0F766E", "2563EB", "7C3AED", "78716C"]),
  }),
  minimal: Object.freeze({
    id: "minimal",
    titleColor: "111827",
    heading1Color: "111827",
    heading2Color: "374151",
    heading3Color: "374151",
    bodyColor: "1F2937",
    mutedColor: "6B7280",
    accentRuleColor: "CBD5E1",
    dividerColor: "E5E7EB",
    calloutBg: "F9FAFB",
    calloutBorder: "6B7280",
    calloutInfoBg: "F9FAFB",
    calloutInfoBorder: "6B7280",
    calloutWarnBg: "FFFBEB",
    calloutWarnBorder: "D97706",
    calloutSuccessBg: "F0FDF4",
    calloutSuccessBorder: "15803D",
    quoteBg: "F9FAFB",
    quoteBorder: "9CA3AF",
    tableHeaderBg: "E8EEF8",
    tableHeaderColor: "111827",
    tableZebraBg: "F9FAFB",
    tableSummaryBg: "F3F4F6",
    tableBorderColor: "D1D5DB",
    tableHeaderBorderColor: "9CA3AF",
    kpiCardBg: "F9FAFB",
    kpiValueColor: "111827",
    kpiLabelColor: "4B5563",
    positiveColor: "15803D",
    negativeColor: "B91C1C",
    chartColors: Object.freeze(["374151", "6B7280", "2563EB", "059669", "D97706", "9CA3AF"]),
  }),
})

export const OFFICE_SPREADSHEET_THEMES = ["executive", "financial", "slate", "emerald", "warm"] as const
export type OfficeSpreadsheetThemeID = (typeof OFFICE_SPREADSHEET_THEMES)[number]

export type OfficeSpreadsheetTheme = Readonly<{
  id: OfficeSpreadsheetThemeID
  headerBg: string
  headerColor: string
  zebraBg: string
  summaryBg: string
  summaryColor: string
  borderColor: string
  tabColor: string
  inputColor: string
  formulaColor: string
  crossSheetColor: string
  databarColor: string
  chartColors: readonly string[]
}>

/**
 * Keep Excel data bars translucent/pastel so dark or blue Wall Street text
 * rendered on top of the bar always maintains crisp contrast.
 */
export function safeDataBarColor(hexColor: string): string {
  const clean = hexColor.replace(/^#/, "").toUpperCase()
  if (!/^[0-9A-F]{6}$/.test(clean)) return "BFDBFE"
  const r = Number.parseInt(clean.slice(0, 2), 16)
  const g = Number.parseInt(clean.slice(2, 4), 16)
  const b = Number.parseInt(clean.slice(4, 6), 16)
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255
  if (luminance >= 0.68) return clean
  const blend = (channel: number) => Math.min(255, Math.round(channel + (255 - channel) * 0.68))
  return [blend(r), blend(g), blend(b)].map((v) => v.toString(16).padStart(2, "0").toUpperCase()).join("")
}

export const SPREADSHEET_THEME_PALETTES: Readonly<Record<OfficeSpreadsheetThemeID, OfficeSpreadsheetTheme>> = Object.freeze({
  executive: Object.freeze({
    id: "executive",
    headerBg: "1B3A5C",
    headerColor: "FFFFFF",
    zebraBg: "F8FAFC",
    summaryBg: "EBF1F8",
    summaryColor: "0F2744",
    borderColor: "CBD5E1",
    tabColor: "1B3A5C",
    inputColor: "1D4ED8",
    formulaColor: "0F172A",
    crossSheetColor: "15803D",
    databarColor: "BFDBFE",
    chartColors: Object.freeze(["1B3A5C", "2563EB", "0EA5E9", "10B981", "F59E0B", "64748B"]),
  }),
  financial: Object.freeze({
    id: "financial",
    headerBg: "0F2744",
    headerColor: "FFFFFF",
    zebraBg: "F7F9FC",
    summaryBg: "E6EEF8",
    summaryColor: "0F172A",
    borderColor: "CBD5E1",
    tabColor: "0F2744",
    inputColor: "1D4ED8",
    formulaColor: "0F172A",
    crossSheetColor: "15803D",
    databarColor: "BFDBFE",
    chartColors: Object.freeze(["0F2744", "1D4ED8", "0D9488", "D97706", "DC2626", "64748B"]),
  }),
  slate: Object.freeze({
    id: "slate",
    headerBg: "334155",
    headerColor: "FFFFFF",
    zebraBg: "F8FAFC",
    summaryBg: "E2E8F0",
    summaryColor: "0F172A",
    borderColor: "CBD5E1",
    tabColor: "334155",
    inputColor: "2563EB",
    formulaColor: "0F172A",
    crossSheetColor: "15803D",
    databarColor: "CBD5E1",
    chartColors: Object.freeze(["334155", "3B82F6", "06B6D4", "8B5CF6", "F59E0B", "94A3B8"]),
  }),
  emerald: Object.freeze({
    id: "emerald",
    headerBg: "065F46",
    headerColor: "FFFFFF",
    zebraBg: "F4FBF8",
    summaryBg: "E2F5EC",
    summaryColor: "064E3B",
    borderColor: "C6E6D7",
    tabColor: "065F46",
    inputColor: "1D4ED8",
    formulaColor: "0F172A",
    crossSheetColor: "047857",
    databarColor: "A7F3D0",
    chartColors: Object.freeze(["065F46", "10B981", "0EA5E9", "F59E0B", "6366F1", "64748B"]),
  }),
  warm: Object.freeze({
    id: "warm",
    headerBg: "7C2D12",
    headerColor: "FFFFFF",
    zebraBg: "FFFBF7",
    summaryBg: "FDEBD8",
    summaryColor: "431407",
    borderColor: "EEDAC5",
    tabColor: "7C2D12",
    inputColor: "1D4ED8",
    formulaColor: "1C1917",
    crossSheetColor: "15803D",
    databarColor: "FED7AA",
    chartColors: Object.freeze(["9A3412", "D97706", "0F766E", "2563EB", "7C3AED", "78716C"]),
  }),
})

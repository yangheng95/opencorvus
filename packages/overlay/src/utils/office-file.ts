const formats = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
} as const

export type OfficeFormat = (typeof formats)[keyof typeof formats]

export function officeFormat(name: string, mime?: string): OfficeFormat | undefined {
  const type = mime?.split(";", 1)[0]?.trim().toLowerCase()
  if (type && Object.hasOwn(formats, type)) return formats[type as keyof typeof formats]
  const ext = /\.(docx|xlsx|pptx)(?:$|[?#])/i.exec(name)?.[1]?.toLowerCase()
  if (ext === "docx" || ext === "xlsx" || ext === "pptx") return ext
}

export function isPreviewDocument(name: string, mime?: string) {
  return mime === "application/pdf" || /\.pdf(?:$|[?#])/i.test(name) || !!officeFormat(name, mime)
}

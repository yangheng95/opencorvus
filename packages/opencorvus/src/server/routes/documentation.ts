import pkg from "../../../package.json"

export const AppDocumentation = {
  info: {
    title: "opencorvus",
    version: pkg.version,
    description: "opencorvus api",
  },
  openapi: "3.1.1",
} as const

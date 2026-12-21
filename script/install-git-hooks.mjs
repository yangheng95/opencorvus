import { copyFileSync, existsSync } from "node:fs"
import husky from "husky"

const message = husky()
if (message) {
  if (process.env.HUSKY !== "0" && existsSync(".git")) throw new Error(message)
  console.log(message)
} else {
  // Husky 9 dispatches by the wrapper's basename, but omits reference-transaction.
  copyFileSync(".husky/_/pre-push", ".husky/_/reference-transaction")
}

/** Locator order and JSON representation are part of the exact-read contract. */
export function serializeLocator(locator: object): string {
  return JSON.stringify(locator)
}

import { Flag } from "../../flag/flag"

export function serverClientOptions(baseUrl: string) {
  return {
    baseUrl,
    username: Flag.OPENCORVUS_SERVER_USERNAME,
    password: Flag.OPENCORVUS_SERVER_PASSWORD,
  }
}

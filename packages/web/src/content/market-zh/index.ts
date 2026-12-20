import type { PublicSquadZhTranslationMap } from "../public-market-zh-types"
import groupA from "./a"
import groupB from "./b"
import groupC from "./c"
import groupD from "./d"
import groupE from "./e"
import groupF from "./f"
import groupG from "./g"
import groupH from "./h"
import groupI from "./i"
import groupK from "./k"
import groupL from "./l"
import groupM from "./m"
import groupN from "./n"
import groupO from "./o"
import groupP from "./p"
import groupR from "./r"
import groupS from "./s"
import groupT from "./t"
import groupU from "./u"
import groupV from "./v"
import groupW from "./w"

export const publicMarketZhTranslations: PublicSquadZhTranslationMap = {}
for (const group of [
  groupA,
  groupB,
  groupC,
  groupD,
  groupE,
  groupF,
  groupG,
  groupH,
  groupI,
  groupK,
  groupL,
  groupM,
  groupN,
  groupO,
  groupP,
  groupR,
  groupS,
  groupT,
  groupU,
  groupV,
  groupW,
]) {
  for (const [identity, translation] of Object.entries(group)) {
    if (Object.hasOwn(publicMarketZhTranslations, identity)) throw new Error("Duplicate Squad translation: " + identity)
    publicMarketZhTranslations[identity] = translation
  }
}

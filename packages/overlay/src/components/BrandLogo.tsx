import brandLogoDarkUrl from "../opencorvus-logo-dark.svg?inline"
import brandLogoLightUrl from "../opencorvus-logo-light.svg?inline"

/** Theme-adaptive inline brand logo pair (bundled as data URIs so offline views never render broken images). */
export function BrandLogo() {
  return (
    <>
      <img class="brand-logo brand-logo--light" src={brandLogoLightUrl} alt="" />
      <img class="brand-logo brand-logo--dark" src={brandLogoDarkUrl} alt="" />
    </>
  )
}

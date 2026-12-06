import brandLogoDarkUrl from "../../opencorvus-logo-dark.svg"
import brandLogoLightUrl from "../../opencorvus-logo-light.svg"
import { t } from "../../utils/i18n"
import { appStore } from "../../store/app"

export function TitlebarBrand() {
  return (
    <a
      class="titlebar-brand-identity"
      href={`https://opencorvus.com/${appStore.locale === "zh-CN" ? "zh-cn/" : ""}`}
      aria-label={t("titlebar.homepage")}
      title={t("titlebar.homepage")}
    >
      <span class="brand-logo-wrap" aria-hidden="true">
        <img class="brand-logo brand-logo--light" src={brandLogoLightUrl} alt="" />
        <img class="brand-logo brand-logo--dark" src={brandLogoDarkUrl} alt="" />
      </span>
      <span class="titlebar-brand-identity__copy" aria-hidden="true">
        <span class="titlebar-brand-identity__wordmark">OpenCorvus</span>
      </span>
    </a>
  )
}

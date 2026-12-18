import type { IconName } from "../components/ui/Icon"
import type { ConversationExperience } from "../store/conversation-session"
import { t } from "../utils/i18n"

export function conversationExperienceIcon(experience: ConversationExperience): IconName {
  return experience === "work" ? "work" : "terminal"
}

export function conversationExperienceLabel(experience: ConversationExperience): string {
  return experience === "work" ? t("chat.composer_mode_work") : t("chat.composer_mode_code")
}

export function conversationExperienceDescription(experience: ConversationExperience): string {
  return experience === "work" ? t("chat.composer_mode_work_description") : t("chat.composer_mode_code_description")
}

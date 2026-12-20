import { createConversationController } from "./conversation/controller"
import type { ConversationProps } from "./conversation/model"
import { ConversationView } from "./conversation/views"

export function Conversation(props: ConversationProps) {
  const controller = createConversationController(props)
  return <ConversationView {...props} controller={controller} />
}

export function resolveChannelEditReturnTarget(input: {
  trigger: HTMLButtonElement
  channelID: string
  listRoot?: ParentNode | null
  fallback?: HTMLElement | null
}): HTMLElement | null {
  if (input.trigger.isConnected) return input.trigger
  if (input.listRoot) {
    const buttons = input.listRoot.querySelectorAll<HTMLButtonElement>('button[data-ui="channel-edit-button"]')
    for (const button of buttons) {
      if (button.isConnected && button.dataset.channelId === input.channelID) return button
    }
  }
  return input.fallback?.isConnected ? input.fallback : null
}

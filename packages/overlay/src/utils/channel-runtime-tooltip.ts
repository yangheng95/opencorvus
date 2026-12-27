import type { ChannelListResponse } from "@opencorvus-ai/sdk"

export type ChannelRuntimeReason =
  | "planned"
  | "config_error"
  | "disabled_by_profile"
  | "not_configured"
  | "disabled"
  | "unavailable_install"
  | "starting"
  | "running"
  | "stopped"
  | "error"

type ChannelTooltipInput = Pick<ChannelListResponse[number], "name" | "runtime_status" | "runtime_detail"> & {
  runtime_reason?: ChannelRuntimeReason
}

export function channelRuntimeBadgeTooltip(
  item: ChannelTooltipInput,
  translate: (key: string, params?: Record<string, string | number>) => string,
): string {
  const reason = item.runtime_reason
  if (!reason) {
    if (item.runtime_status === "error" && item.runtime_detail) {
      return translate("channel.runtime_reason.error_with_detail", { detail: item.runtime_detail })
    }
    return translate(`channel.runtime.${item.runtime_status}`)
  }
  if (reason === "running") {
    return translate("channel.runtime_reason.running", { name: item.name })
  }
  if ((reason === "config_error" || reason === "error") && item.runtime_detail.trim()) {
    return translate(`channel.runtime_reason.${reason}_with_detail`, { detail: item.runtime_detail.trim() })
  }
  return translate(`channel.runtime_reason.${reason}`)
}

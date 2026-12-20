import { type ButtonProps, Button } from "./ui/Button"
import { type IconName, Icon } from "./ui/Icon"
import { splitProps } from "solid-js"

export function PdfAction(
  props: Omit<ButtonProps, "variant" | "size" | "tone" | "children"> & { icon: IconName; label: string },
) {
  const [local, action] = splitProps(props, ["icon", "label", "title"])
  return (
    <Button type="button" variant="ghost" size="icon" tone="neutral" {...action} aria-label={local.label}>
      <Icon name={local.icon} />
    </Button>
  )
}

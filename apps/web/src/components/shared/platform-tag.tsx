import type { Platform } from "@/lib/types";
import { platformLabels } from "@/lib/labels";
import { cn } from "@/lib/utils";

/* 平台标签：中性、克制；支持小号用于表格。 */
export function PlatformTag({
  platform,
  className,
}: {
  platform: Platform;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded bg-[#f1f3f7] px-1.5 py-0.5 text-xs text-[#44506a]",
        className,
      )}
    >
      {platformLabels[platform]}
    </span>
  );
}

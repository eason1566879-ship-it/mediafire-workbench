import { cn } from "@/lib/utils";

/* 无真实图片时的固定首字占位，不使用随机网图；颜色统一克制。 */
export function Avatar({
  name,
  size = 28,
  className,
}: {
  name: string;
  size?: number;
  className?: string;
}) {
  const initial = (name ?? "?").trim().slice(0, 1) || "?";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full bg-[#e9eef8] font-medium text-[#3a5bb0]",
        className,
      )}
      style={{ width: size, height: size, fontSize: size * 0.46 }}
      aria-hidden
    >
      {initial}
    </span>
  );
}

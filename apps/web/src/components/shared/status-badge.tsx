import type {
  CommunicationStatus,
  ConfirmationStatus,
  FeedbackStatus,
  ProjectStatus,
  QuoteStatus,
} from "@/lib/types";
import {
  communicationStatusLabels,
  confirmationStatusLabels,
  feedbackStatusLabels,
  projectStatusLabels,
  quoteStatusLabels,
} from "@/lib/labels";
import { cn } from "@/lib/utils";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

const toneStyles: Record<Tone, string> = {
  neutral: "bg-[#eef0f4] text-[#5c6678] ring-[#e3e7ee]",
  info: "bg-[#eaf0ff] text-[#315cff] ring-[#c9d6ff]",
  success: "bg-[#e6f7f0] text-[#15915f] ring-[#b5e6d3]",
  warning: "bg-[#fdf0e0] text-[#c76e12] ring-[#f6d4ac]",
  danger: "bg-[#fdecec] text-[#cf3a40] ring-[#f6c5c7]",
};

interface StatusBadgeProps {
  tone: Tone;
  label: string;
  dot?: boolean;
  className?: string;
}

export function StatusBadge({
  tone,
  label,
  dot = true,
  className,
}: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset",
        toneStyles[tone],
        className,
      )}
    >
      {dot && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
      {label}
    </span>
  );
}

const communicationTone: Record<CommunicationStatus, Tone> = {
  to_contact: "neutral",
  awaiting_reply: "warning",
  in_progress: "info",
  paused: "neutral",
  closed: "neutral",
};

export function CommunicationBadge({ status }: { status: CommunicationStatus }) {
  return (
    <StatusBadge
      tone={communicationTone[status]}
      label={communicationStatusLabels[status]}
    />
  );
}

const quoteTone: Record<QuoteStatus, Tone> = {
  draft: "neutral",
  valid: "success",
  expired: "warning",
  withdrawn: "neutral",
};

export function QuoteStatusBadge({ status }: { status: QuoteStatus }) {
  return (
    <StatusBadge tone={quoteTone[status]} label={quoteStatusLabels[status]} />
  );
}

const feedbackTone: Record<FeedbackStatus, Tone> = {
  pending: "neutral",
  approved: "success",
  rejected: "danger",
  adjustment: "warning",
};

export function FeedbackBadge({ status }: { status: FeedbackStatus }) {
  return (
    <StatusBadge
      tone={feedbackTone[status]}
      label={feedbackStatusLabels[status]}
    />
  );
}

const confirmationTone: Record<ConfirmationStatus, Tone> = {
  unconfirmed: "neutral",
  confirmed: "success",
  revoked: "danger",
};

export function ConfirmationBadge({ status }: { status: ConfirmationStatus }) {
  return (
    <StatusBadge
      tone={confirmationTone[status]}
      label={confirmationStatusLabels[status]}
    />
  );
}

const projectTone: Record<ProjectStatus, Tone> = {
  active: "info",
  closed: "success",
  archived: "neutral",
};

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <StatusBadge
      tone={projectTone[status]}
      label={projectStatusLabels[status]}
    />
  );
}

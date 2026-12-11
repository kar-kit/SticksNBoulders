import type { ReactNode, SVGProps } from "react";
import { cn } from "@/lib/cn";

/** Icons for the mock Me screens. Same drawing rules as mock-icons.tsx: 20x20, 1.5 stroke, currentColor. */
type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export const UserIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="10" cy="7" r="3.5" />
    <path d="M3.5 17c0-3.3 2.9-5 6.5-5s6.5 1.7 6.5 5" />
  </Icon>
);

/** Two figures: sex. */
export const PeopleIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="7" cy="7.5" r="2.8" />
    <path d="M2 16c0-2.8 2.2-4.2 5-4.2s5 1.4 5 4.2M13 4.9a2.8 2.8 0 0 1 0 5.2M14.5 12c1.9.4 3.5 1.6 3.5 4" />
  </Icon>
);

/** A ruler: units. */
export const RulerIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2" y="6.5" width="16" height="7" rx="1.5" />
    <path d="M5.5 6.5v3M8.5 6.5v2M11.5 6.5v3M14.5 6.5v2" />
  </Icon>
);

export const CameraIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 6.5h2.5L7 4.5h6l1.5 2H17a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1z" />
    <circle cx="10" cy="10.8" r="2.8" />
  </Icon>
);

export const DumbbellIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 6.5v7M16 6.5v7M2 8.5v3M18 8.5v3M4 10h12" />
  </Icon>
);

/** A whistle: the coach. */
export const WhistleIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="7.5" cy="12.5" r="4" />
    <path d="M10.5 9.7 17.5 8V6.5h-9.5L6 9M7.5 11v1.8" />
  </Icon>
);

export const KeyIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="6.5" cy="13.5" r="3.5" />
    <path d="M9 11 17 3M14 6l2.5 2.5M11.5 8.5 13 10" />
  </Icon>
);

export const SlidersIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 5.5h14M3 10h14M3 14.5h14" />
    <circle cx="7" cy="5.5" r="1.8" fill="var(--surface-2)" />
    <circle cx="13" cy="10" r="1.8" fill="var(--surface-2)" />
    <circle cx="8.5" cy="14.5" r="1.8" fill="var(--surface-2)" />
  </Icon>
);

export const BellIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.5 14.5c1-.8 1.5-2 1.5-3.5V8a4 4 0 0 1 8 0v3c0 1.5.5 2.7 1.5 3.5zM8.2 17a2 2 0 0 0 3.6 0" />
  </Icon>
);

export const ShieldIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 2.5 16 4.7v4.8c0 3.7-2.4 6.3-6 8-3.6-1.7-6-4.3-6-8V4.7z" />
    <path d="m7.3 9.8 2 2 3.5-3.8" />
  </Icon>
);

export const LinkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.8-2.8a3 3 0 0 0-4.2-4.2l-.9.9M11.5 8.5a3 3 0 0 0-4.2 0l-2.8 2.8a3 3 0 0 0 4.2 4.2l.9-.9" />
  </Icon>
);

/** Calendar with a slash through it: a day off. */
export const CalendarOffIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="3.5" width="15" height="14" rx="2" />
    <path d="M2.5 8h15M6.5 2v3M13.5 2v3M5 16 15 9.5" />
  </Icon>
);

export const ExitIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h3M12.5 6.5 16 10l-3.5 3.5M16 10H8" />
  </Icon>
);

/** A lightning bolt: suggested loads. */
export const BoltIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z" />
  </Icon>
);

export const UsersIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="7" cy="7.5" r="2.8" />
    <path d="M2 16c0-2.8 2.2-4.2 5-4.2s5 1.4 5 4.2M13 4.9a2.8 2.8 0 0 1 0 5.2M14.5 12c1.9.4 3.5 1.6 3.5 4" />
  </Icon>
);

export const FeedbackIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 3.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9.5L6 17v-3.5H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" />
  </Icon>
);

export const ListIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="3.5" width="14" height="13" rx="1.5" />
    <path d="M6.5 7.5h7M6.5 10.5h7M6.5 13.5h4" />
  </Icon>
);

export const ClockIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M10 5.5V10l3 2" />
  </Icon>
);

export const MailIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="4.5" width="15" height="11" rx="1.5" />
    <path d="m3 6 7 5 7-5" />
  </Icon>
);

export const PlayIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="4" width="15" height="12" rx="2" />
    <path d="m8.5 7.5 4 2.5-4 2.5z" />
  </Icon>
);

export const CheckCircleIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="m6.8 10.2 2.2 2.2 4.2-4.6" />
  </Icon>
);

export const CalendarSummaryIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="3.5" width="15" height="14" rx="2" />
    <path d="M2.5 8h15M6.5 2v3M13.5 2v3M6.5 11.5h2M11.5 11.5h2M6.5 14h2" />
  </Icon>
);

export const HeartIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 16.5S3 12.4 3 7.9A3.4 3.4 0 0 1 10 6.3a3.4 3.4 0 0 1 7 1.6c0 4.5-7 8.6-7 8.6z" />
  </Icon>
);

export const DocIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 2.5h6.5L15 6v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" />
    <path d="M11.5 2.5V6H15M7 9.5h5M7 12.5h5" />
  </Icon>
);

export const DownloadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 3v9.5M6.2 9l3.8 3.8L13.8 9M3.5 16.5h13" />
  </Icon>
);

export const HelpIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="10" cy="10" r="7.5" />
    <path d="M7.8 8a2.3 2.3 0 0 1 4.4.8c0 1.5-2.2 1.8-2.2 3.2M10 14.2v.1" />
  </Icon>
);

export const BookIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 4.5a1 1 0 0 1 1-1H9a1 1 0 0 1 1 1v12a1 1 0 0 0-1-1H3.5zM16.5 4.5a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v12a1 1 0 0 1 1-1h5.5z" />
  </Icon>
);

export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 5.5h13M8 5.5V3.5h4v2M5.5 5.5l.7 11h7.6l.7-11M8.5 9v4.5M11.5 9v4.5" />
  </Icon>
);

export const CopyIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="7" y="7" width="10" height="10" rx="1.5" />
    <path d="M13 7V4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13H7" />
  </Icon>
);

export const TokenIcon = KeyIcon;

export const ArrowLeftIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M16 10H4M9 4.5 3.5 10 9 15.5" />
  </Icon>
);

export const ImageIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="3.5" width="15" height="13" rx="2" />
    <circle cx="7" cy="8" r="1.5" />
    <path d="m3 15 4.5-4.5L11 14l2-2 4 4" />
  </Icon>
);

export const SparkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3M5 5l2 2M13 13l2 2M15 5l-2 2M7 13l-2 2" />
  </Icon>
);

/** The small rounded tile a row's icon sits in. `danger` turns the glyph red. */
export function IconTile({
  children,
  danger = false,
  className,
}: {
  children: ReactNode;
  danger?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 flex-none items-center justify-center rounded-row bg-surface-2",
        danger ? "text-danger-line" : "text-muted",
        className,
      )}
    >
      {children}
    </span>
  );
}

import type { SVGProps } from "react";

/** Mock-only icons, same drawing rules as components/ui/icons.tsx: 20x20, 1.5 stroke, currentColor. */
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

export const HomeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 9.2 10 3l7 6.2V16a1 1 0 0 1-1 1h-3.5v-5h-5v5H4a1 1 0 0 1-1-1z" />
  </Icon>
);

/** Clipboard with a tick: the coach's side. */
export const ClipboardIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4" y="3.5" width="12" height="14" rx="1.5" />
    <path d="M7.5 3.5V2.5h5v1M7 10.5l2 2 4-4.5" />
  </Icon>
);

/** A programme: a list of days. */
export const ProgramIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="3.5" width="14" height="13" rx="1.5" />
    <path d="M6.5 7.5h7M6.5 10.5h7M6.5 13.5h4" />
  </Icon>
);

/** A speech bubble: the coach's words. */
export const FeedbackIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 3.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9.5L6 17v-3.5H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" />
    <path d="M6.5 7h7M6.5 10h4" />
  </Icon>
);

/** A bathroom scale. */
export const ScaleIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3" y="3" width="14" height="14" rx="2.5" />
    <path d="M6.5 8a4.5 4.5 0 0 1 7 0M10 8.2l1.6-1.4" />
  </Icon>
);

export const ChevronRightIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m7.5 4.5 5 5.5-5 5.5" />
  </Icon>
);

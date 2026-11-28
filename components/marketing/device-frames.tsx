import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";

/**
 * Device bodies for real screenshots of the app. The screen is an image, so the
 * frame only draws the hardware: bezel, notch, hinge. Sizes are the capture
 * sizes (1440x900 laptop, 390x844 phone) so the aspect ratio never drifts.
 *
 * Every screenshot is the real component tree filled with invented people
 * (scripts/marketing-shots), never a real athlete's data.
 */

const SHADOW = "shadow-[0_40px_80px_-24px_rgba(0,0,0,0.7)]";

interface ShotProps {
  src: string;
  alt: string;
  /** Above the fold on first paint: skip lazy loading. */
  priority?: boolean;
  className?: string;
  /**
   * Overlays drawn over the capture. They share its coordinate space, so they
   * stay pinned to the right control however the frame is sized.
   */
  children?: ReactNode;
  /**
   * Laptop only. On a phone-width screen the whole capture is too small to
   * read, so it is scaled up about this "x% y%" point; from `sm` up it is whole.
   */
  focus?: string;
}

export function LaptopFrame({ src, alt, priority = false, className = "", children, focus }: ShotProps) {
  return (
    <div className={`w-full ${className}`}>
      <div className={`rounded-t-[14px] border-[9px] border-b-0 border-black bg-black ${SHADOW}`}>
        <div className="relative aspect-[16/10] overflow-hidden rounded-[4px] bg-background">
          <div
            className={`absolute inset-0 ${focus ? "origin-[var(--lv-o)] scale-[1.55] sm:scale-100" : ""}`}
            style={focus ? ({ "--lv-o": focus } as CSSProperties) : undefined}
          >
            <Image
              src={src}
              alt={alt}
              fill
              sizes="(min-width: 1152px) 1088px, 100vw"
              priority={priority}
              className="object-cover object-top"
            />
            {children}
          </div>
        </div>
      </div>
      {/* The deck: wider than the lid, with the thumb notch. */}
      <div className="relative mx-[-2.5%] h-3 rounded-b-[10px] bg-surface-2 shadow-[0_1px_0_0_var(--border)_inset]">
        <div className="absolute left-1/2 top-0 h-1 w-[14%] -translate-x-1/2 rounded-b-[4px] bg-border" />
      </div>
    </div>
  );
}

export function PhoneFrame({ src, alt, priority = false, className = "", children }: ShotProps) {
  return (
    <div
      className={`relative mx-auto w-full max-w-[17rem] rounded-[42px] border-[9px] border-black bg-black ${SHADOW} ${className}`}
    >
      {/* The capture has no status bar, so the screen is a little taller than
          the app: the Dynamic Island gets its own strip above the image. */}
      <div className="relative aspect-[390/900] overflow-hidden rounded-[33px] bg-background">
        <div className="absolute inset-x-0 bottom-0 top-[6.222%]">
          <Image src={src} alt={alt} fill sizes="272px" priority={priority} className="object-cover object-top" />
          {children}
        </div>
        {/* Dynamic Island */}
        <div className="absolute left-1/2 top-2.5 h-6 w-24 -translate-x-1/2 rounded-full bg-black" aria-hidden />
      </div>
    </div>
  );
}

import Link from "next/link";
import type { UnitPreference } from "@/lib/units";
import { unitName } from "@/lib/units";
import { AnimatedLine } from "./chart-parts";
import { CHART, yFor, type BodyweightFrame } from "./chart-math";
import { shortDate } from "./dates";
import { ChevronRightIcon } from "./home-icons";

/**
 * Slide 2 of the Home stats carousel: bodyweight as a 7-day rolling average
 * (the line) over the raw weigh-ins (small faint dots). A 1 kg day-to-day swing
 * is water, not trend, so the change is quoted on the average too.
 */
export function BodyweightSlide({ frame, unit, animate }: { frame: BodyweightFrame; unit: UnitPreference; animate: boolean }) {
  const { width, height, pad } = CHART;
  const { change } = frame;
  const sign = change === null ? "" : change > 0 ? "+" : change < 0 ? "−" : "";
  const word = unitName(unit);

  return (
    <section aria-label="Bodyweight" className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-body font-semibold">
          <Link href="/bodyweight" className="athlete:tap -my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
            Bodyweight
            <ChevronRightIcon width={16} height={16} className="text-muted-2" />
          </Link>
        </h2>
        <span className="text-caption text-muted-2">7-day average</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Bodyweight, 7-day average, from ${shortDate(frame.t0)} to ${shortDate(frame.t1)}. Latest weigh-in ${frame.nowValue} ${word}. ${
          change === null ? "" : `The average ${change === 0 ? "did not change" : `${change > 0 ? "rose" : "fell"} ${Math.abs(change)} ${word}`}.`
        }`}
        className="h-auto w-full"
      >
        {frame.axis.ticks.map((v) => {
          const y = yFor(frame.axis, v);
          return (
            <g key={v}>
              <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} />
              <text x={pad.left - 6} y={y + 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
                {v}
              </text>
            </g>
          );
        })}
        {frame.raw.map((p, i) => (
          <circle key={i} cx={p.x} cy={p.y} r={2.5} fill="var(--accent-fill)" opacity={0.35} />
        ))}
        <AnimatedLine colour="var(--accent-fill)" animate={animate} points={frame.average} dots="last" />
        <text x={pad.left} y={height - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t0)}
        </text>
        <text x={width - pad.right} y={height - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t1)}
        </text>
      </svg>

      <ul className="m-0 flex list-none items-center justify-between gap-2 p-0 text-ui">
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="h-[3px] w-4 flex-none rounded-full bg-accent-fill" />
          <span className="text-muted">Now</span>
          <span className="font-semibold tabular-nums">
            {frame.nowValue} {unit}
          </span>
        </li>
        {change === null ? null : (
          <li className="text-muted">
            <span className="font-semibold tabular-nums text-foreground">
              {sign}
              {Math.abs(change)} {unit}
            </span>{" "}
            since {shortDate(frame.sinceOn)}
          </li>
        )}
      </ul>
    </section>
  );
}

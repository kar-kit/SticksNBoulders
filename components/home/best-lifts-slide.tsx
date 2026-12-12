import Link from "next/link";
import type { UnitPreference } from "@/lib/units";
import { unitName } from "@/lib/units";
import { shortDate } from "./dates";
import { AnimatedLine } from "./chart-parts";
import { CHART, yFor, type BestLiftsFrame } from "./chart-math";
import { ChevronRightIcon } from "./home-icons";

/**
 * Slide 1 of the Home stats carousel: best lifts as one compact graph. Three
 * lines (Squat, Bench, Deadlift), a dot on every data point, the latest dot
 * larger, and a legend with the lift name and current best so colour is never
 * the only signal. Inline SVG, no library.
 *
 * Colours: the app accent for Squat, then two hues from the Okabe-Ito
 * colourblind-safe set (sky blue, reddish purple), which also differ in
 * lightness from the accent tan.
 */
const LINE_COLOUR = {
  squat: "var(--accent-fill)",
  "bench press": "#56b4e9",
  deadlift: "#cc79a7",
} as const;

export function BestLiftsSlide({ frame, unit, animate }: { frame: BestLiftsFrame; unit: UnitPreference; animate: boolean }) {
  const { width, height, pad } = CHART;
  const summary = frame.lines
    .map((l) => (l.current === null ? `${l.label} none yet` : `${l.label} ${l.current} ${unitName(unit)}`))
    .join(", ");

  return (
    <section aria-label="Best lifts" className="flex flex-col gap-1">
      <h2 className="m-0 text-body font-semibold">
        <Link href="/me/stats" className="athlete:tap -my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
          Best lifts
          <ChevronRightIcon width={16} height={16} className="text-muted-2" />
        </Link>
      </h2>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Best squat, bench and deadlift over time. ${summary}.`}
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
        {frame.lines.map((line) => (
          <AnimatedLine key={line.lift} colour={LINE_COLOUR[line.lift]} animate={animate} points={line.path} />
        ))}
        <text x={pad.left} y={height - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t0)}
        </text>
        <text x={width - pad.right} y={height - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t1)}
        </text>
      </svg>

      <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0">
        {frame.lines.map((line) => (
          <li key={line.lift} className="flex items-center gap-1.5 text-ui">
            <span aria-hidden className="h-[3px] w-4 flex-none rounded-full" style={{ backgroundColor: LINE_COLOUR[line.lift] }} />
            <span className="text-muted">{line.label}</span>
            <span className="font-semibold tabular-nums">{line.current === null ? "–" : `${line.current} ${unit}`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

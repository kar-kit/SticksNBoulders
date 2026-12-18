import Link from "next/link";
import type { UnitPreference } from "@/lib/units";
import { unitName } from "@/lib/units";
import { shortDate } from "./dates";
import { AnimatedLine, Markers } from "./chart-parts";
import { CHART, yFor, type BestLiftsFrame } from "./chart-math";
import { ChevronRightIcon } from "./home-icons";

/**
 * Slide 1 of the Home stats carousel: best lifts as one compact graph. Three
 * lines (Squat, Bench, Deadlift), each the athlete's weekly e1RM with a dot on
 * every week and the latest dot larger. A tested max is a diamond over its
 * line. The legend gives the lift name, the highest e1RM and the proven max as
 * words, so colour and shape are never the only signal. Inline SVG, no
 * library.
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

/** Past this many weeks a dot on every point is a smear; the line carries it and the latest week gets the dot. */
const DOTS_UP_TO = 12;

const PROVEN_LABEL = { tested: "Tested", reported: "Reported" } as const;

export function BestLiftsSlide({ frame, unit, animate }: { frame: BestLiftsFrame; unit: UnitPreference; animate: boolean }) {
  const { width, height, pad } = CHART;
  const summary = frame.lines
    .map((l) => {
      const figures = [
        l.e1rm === null ? null : `e1RM ${l.e1rm} ${unitName(unit)}`,
        l.proven === null ? null : `${PROVEN_LABEL[l.proven.kind].toLowerCase()} ${l.proven.value} ${unitName(unit)}`,
      ].filter(Boolean);
      return `${l.label} ${figures.length === 0 ? "none yet" : figures.join(", ")}`;
    })
    .join("; ");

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
          <AnimatedLine
            key={line.lift}
            colour={LINE_COLOUR[line.lift]}
            animate={animate}
            points={line.path}
            dots={line.path.length > DOTS_UP_TO ? "last" : "all"}
          />
        ))}
        {frame.lines.map((line) => (
          <Markers key={line.lift} colour={LINE_COLOUR[line.lift]} animate={animate} points={line.markerPath} />
        ))}
        <text x={pad.left} y={height - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t0)}
        </text>
        <text x={width - pad.right} y={height - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(frame.t1)}
        </text>
      </svg>

      {/* Room for the three lines a lift can have (name, e1RM, proven) so the card is the same height whatever is known. */}
      <ul className="m-0 grid min-h-[63px] list-none grid-cols-3 gap-2 p-0">
        {frame.lines.map((line) => (
          <li key={line.lift} className="flex flex-col text-ui">
            <span className="flex items-center gap-1.5">
              <span aria-hidden className="h-[3px] w-4 flex-none rounded-full" style={{ backgroundColor: LINE_COLOUR[line.lift] }} />
              <span className="text-muted">{line.label}</span>
            </span>
            {line.e1rm === null && line.proven === null ? (
              <span className="font-semibold tabular-nums">–</span>
            ) : null}
            {line.e1rm === null ? null : <span className="font-semibold tabular-nums">{`e1RM ${line.e1rm} ${unit}`}</span>}
            {line.proven === null ? null : (
              <span className={line.e1rm === null ? "font-semibold tabular-nums" : "text-muted tabular-nums"}>
                {`${PROVEN_LABEL[line.proven.kind]} ${line.proven.value} ${unit}`}
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

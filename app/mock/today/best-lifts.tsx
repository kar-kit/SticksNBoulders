import Link from "next/link";
import { ChevronRightIcon } from "@/components/mock/shell/mock-icons";
import { BEST_HISTORY, LIFTS, kgLabel, shortDate, type LiftKey } from "@/lib/mock/data";
import { AnimatedLine } from "./chart-parts";

/**
 * Slide 1 of the Home stats carousel: best lifts as one compact graph. Three
 * lines (Squat, Bench, Deadlift), a dot on every data point, the latest dot
 * larger, and a legend with the lift name and current best so colour is never
 * the only signal. Inline SVG, no library.
 *
 * Colours: the app accent for Squat, then two mock-only hues from the
 * Okabe-Ito colourblind-safe set (sky blue, reddish purple), which also differ
 * in lightness from the accent tan.
 */
const LINE_COLOUR: Record<LiftKey, string> = {
  squat: "var(--accent-fill)",
  bench: "#56b4e9",
  deadlift: "#cc79a7",
};

const W = 358;
const H = 138;
const PAD = { top: 8, right: 12, bottom: 20, left: 34 };
const IW = W - PAD.left - PAD.right;
const IH = H - PAD.top - PAD.bottom; // 110px plot

const ALL = LIFTS.flatMap(({ key }) => BEST_HISTORY[key]);
const T0 = Math.min(...ALL.map((p) => Date.parse(p.date)));
const T1 = Math.max(...ALL.map((p) => Date.parse(p.date)));
const LO = Math.floor((Math.min(...ALL.map((p) => p.kg)) - 10) / 50) * 50;
const HI = Math.ceil((Math.max(...ALL.map((p) => p.kg)) + 10) / 50) * 50;

const x = (date: string) => PAD.left + ((Date.parse(date) - T0) / (T1 - T0)) * IW;
const y = (kg: number) => PAD.top + (1 - (kg - LO) / (HI - LO)) * IH;

const TICKS: number[] = [];
for (let v = LO; v <= HI; v += 50) TICKS.push(v);

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function BestLifts({ animate }: { animate: boolean }) {
  return (
    <section aria-label="Best lifts" className="flex flex-col gap-1">
      <h2 className="m-0 text-body font-semibold">
        <Link href="/mock/stats" className="-my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
          Best lifts
          <ChevronRightIcon width={16} height={16} className="text-muted-2" />
        </Link>
      </h2>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Best squat, bench and deadlift over time. ${LIFTS.map(({ key, label }) => {
          const h = BEST_HISTORY[key];
          return `${label} ${h[h.length - 1].kg} kilograms`;
        }).join(", ")}.`}
        className="h-auto w-full"
      >
        {TICKS.map((v) => (
          <g key={v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth={1} />
            <text x={PAD.left - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
              {v}
            </text>
          </g>
        ))}
        {LIFTS.map(({ key }) => (
          <AnimatedLine
            key={key}
            colour={LINE_COLOUR[key]}
            animate={animate}
            points={BEST_HISTORY[key].map((p) => ({ x: x(p.date), y: y(p.kg) }))}
          />
        ))}
        <text x={PAD.left} y={H - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(iso(T0))}
        </text>
        <text x={W - PAD.right} y={H - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(iso(T1))}
        </text>
      </svg>

      <ul className="m-0 grid list-none grid-cols-3 gap-2 p-0">
        {LIFTS.map(({ key, label }) => {
          const h = BEST_HISTORY[key];
          return (
            <li key={key} className="flex items-center gap-1.5 text-ui">
              <span aria-hidden className="h-[3px] w-4 flex-none rounded-full" style={{ backgroundColor: LINE_COLOUR[key] }} />
              <span className="text-muted">{label}</span>
              <span className="font-semibold tabular-nums">{kgLabel(h[h.length - 1].kg)}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

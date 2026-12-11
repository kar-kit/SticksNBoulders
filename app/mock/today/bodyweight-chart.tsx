import { BODYWEIGHT, shortDate } from "@/lib/mock/data";
import { AnimatedLine, CountUp } from "./chart-parts";

/** Slide 2 of the Home stats carousel: bodyweight, one line with a dot per weigh-in. */
const W = 358;
const H = 138;
const PAD = { top: 8, right: 12, bottom: 20, left: 34 };
const IW = W - PAD.left - PAD.right;
const IH = H - PAD.top - PAD.bottom; // 110px plot

// BODYWEIGHT is newest first; the graph reads oldest to newest.
const SERIES = [...BODYWEIGHT].reverse();
const T0 = Date.parse(SERIES[0].date);
const T1 = Date.parse(SERIES[SERIES.length - 1].date);
const KGS = SERIES.map((p) => p.kg);
const LO = Math.floor(Math.min(...KGS) - 0.5);
const HI = Math.ceil(Math.max(...KGS) + 0.5);

const x = (date: string) => PAD.left + ((Date.parse(date) - T0) / (T1 - T0)) * IW;
const y = (kg: number) => PAD.top + (1 - (kg - LO) / (HI - LO)) * IH;

const TICKS: number[] = [];
for (let v = LO; v <= HI; v += 1) TICKS.push(v);

export function BodyweightChart() {
  const first = SERIES[0];
  const last = SERIES[SERIES.length - 1];
  const change = Math.round((last.kg - first.kg) * 10) / 10;
  const sign = change > 0 ? "+" : change < 0 ? "−" : "";

  return (
    <section aria-label="Bodyweight" className="flex flex-col gap-1">
      <h2 className="m-0 text-body font-semibold">Bodyweight</h2>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Bodyweight from ${shortDate(first.date)} to ${shortDate(last.date)}. Now ${last.kg} kilograms, ${change === 0 ? "no change" : `${change > 0 ? "up" : "down"} ${Math.abs(change)} kilograms`}.`}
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
        <AnimatedLine colour="var(--accent-fill)" points={SERIES.map((p) => ({ x: x(p.date), y: y(p.kg) }))} />
        <text x={PAD.left} y={H - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(first.date)}
        </text>
        <text x={W - PAD.right} y={H - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(last.date)}
        </text>
      </svg>

      <ul className="m-0 flex list-none items-center justify-between gap-2 p-0 text-ui">
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="h-[3px] w-4 flex-none rounded-full bg-accent-fill" />
          <span className="text-muted">Now</span>
          <span className="font-semibold">
            <CountUp to={last.kg} decimals={1} /> kg
          </span>
        </li>
        <li className="text-muted">
          <span className="font-semibold text-foreground tabular-nums">
            {sign}
            {Math.abs(change)} kg
          </span>{" "}
          since {shortDate(first.date)}
        </li>
      </ul>
    </section>
  );
}

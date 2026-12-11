import Link from "next/link";
import { ChevronRightIcon } from "@/components/mock/shell/mock-icons";
import { BODYWEIGHT, shortDate } from "@/lib/mock/data";
import { AnimatedLine } from "./chart-parts";

/**
 * Slide 2 of the Home stats carousel: bodyweight as a 7-day rolling average
 * (the line) over the raw weigh-ins (small faint dots). A 1 kg day-to-day swing
 * is water, not trend, so the change is quoted on the average too.
 */
const W = 358;
const H = 138;
const PAD = { top: 8, right: 12, bottom: 20, left: 34 };
const IW = W - PAD.left - PAD.right;
const IH = H - PAD.top - PAD.bottom; // 110px plot

const DAY = 86_400_000;
const RAW = [...BODYWEIGHT].reverse().map((p) => ({ ...p, t: Date.parse(p.date) }));

/** Mean of every reading in the 7 days up to and including `t`. */
const average = (t: number) => {
  const window = RAW.filter((p) => p.t <= t && p.t > t - 7 * DAY);
  return window.reduce((sum, p) => sum + p.kg, 0) / window.length;
};

// The graph shows the last 14 days; the first 7 readings' averages need the days before them.
const T1 = RAW[RAW.length - 1].t;
const T0 = T1 - 13 * DAY;
const SHOWN = RAW.filter((p) => p.t >= T0);
const AVG = SHOWN.map((p) => ({ date: p.date, t: p.t, kg: average(p.t) }));

const ALL = [...SHOWN.map((p) => p.kg), ...AVG.map((p) => p.kg)];
const LO = Math.floor(Math.min(...ALL) - 0.5);
const HI = Math.ceil(Math.max(...ALL) + 0.5);

const x = (t: number) => PAD.left + ((t - T0) / (T1 - T0)) * IW;
const y = (kg: number) => PAD.top + (1 - (kg - LO) / (HI - LO)) * IH;

const TICKS: number[] = [];
for (let v = LO; v <= HI; v += 1) TICKS.push(v);

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

export function BodyweightChart({ animate }: { animate: boolean }) {
  const nowKg = SHOWN[SHOWN.length - 1].kg;
  const change = Math.round((AVG[AVG.length - 1].kg - AVG[0].kg) * 10) / 10;
  const sign = change > 0 ? "+" : change < 0 ? "−" : "";

  return (
    <section aria-label="Bodyweight" className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-body font-semibold">
          <Link href="/mock/bodyweight" className="-my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
            Bodyweight
            <ChevronRightIcon width={16} height={16} className="text-muted-2" />
          </Link>
        </h2>
        <span className="text-caption text-muted-2">7-day average</span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Bodyweight, 7-day average, from ${shortDate(iso(T0))} to ${shortDate(iso(T1))}. Latest weigh-in ${nowKg} kilograms. The average ${change === 0 ? "did not change" : `${change > 0 ? "rose" : "fell"} ${Math.abs(change)} kilograms`}.`}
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
        {SHOWN.map((p) => (
          <circle key={p.date} cx={x(p.t)} cy={y(p.kg)} r={2.5} fill="var(--accent-fill)" opacity={0.35} />
        ))}
        <AnimatedLine
          colour="var(--accent-fill)"
          animate={animate}
          points={AVG.map((p) => ({ x: x(p.t), y: y(p.kg) }))}
          dots="last"
        />
        <text x={PAD.left} y={H - 4} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(iso(T0))}
        </text>
        <text x={W - PAD.right} y={H - 4} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(iso(T1))}
        </text>
      </svg>

      <ul className="m-0 flex list-none items-center justify-between gap-2 p-0 text-ui">
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="h-[3px] w-4 flex-none rounded-full bg-accent-fill" />
          <span className="text-muted">Now</span>
          <span className="font-semibold tabular-nums">{nowKg} kg</span>
        </li>
        <li className="text-muted">
          <span className="font-semibold tabular-nums text-foreground">
            {sign}
            {Math.abs(change)} kg
          </span>{" "}
          since {shortDate(iso(T0))}
        </li>
      </ul>
    </section>
  );
}

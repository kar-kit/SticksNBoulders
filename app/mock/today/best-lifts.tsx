import { BEST_HISTORY, LIFTS, kgLabel, shortDate, type LiftKey } from "@/lib/mock/data";

/**
 * Best lifts as one compact graph: three lines (Squat, Bench, Deadlift), a dot
 * on every data point, the latest dot larger, and a legend that carries the
 * lift name and current best so colour is never the only signal. Inline SVG,
 * no library, in the same spirit as components/charts/e1rm-chart.tsx.
 *
 * Colours: the app accent for Squat, then two mock-only hues picked from the
 * Okabe-Ito colourblind-safe set (sky blue, reddish purple). The accent tan,
 * sky blue and reddish purple also differ in lightness, so they hold up for
 * red-green and blue-yellow colour blindness.
 */
const LINE_COLOUR: Record<LiftKey, string> = {
  squat: "var(--accent-fill)",
  bench: "#56b4e9",
  deadlift: "#cc79a7",
};

const W = 358;
const H = 176;
const PAD = { top: 12, right: 12, bottom: 24, left: 34 };
const IW = W - PAD.left - PAD.right;
const IH = H - PAD.top - PAD.bottom;

const ALL = LIFTS.flatMap(({ key }) => BEST_HISTORY[key]);
const T0 = Math.min(...ALL.map((p) => Date.parse(p.date)));
const T1 = Math.max(...ALL.map((p) => Date.parse(p.date)));
const LO = Math.floor((Math.min(...ALL.map((p) => p.kg)) - 10) / 50) * 50;
const HI = Math.ceil((Math.max(...ALL.map((p) => p.kg)) + 10) / 50) * 50;

const x = (date: string) => PAD.left + ((Date.parse(date) - T0) / (T1 - T0)) * IW;
const y = (kg: number) => PAD.top + (1 - (kg - LO) / (HI - LO)) * IH;

const TICKS: number[] = [];
for (let v = LO; v <= HI; v += 50) TICKS.push(v);

export function BestLifts() {
  return (
    <section aria-label="Best lifts" className="flex flex-col gap-2 rounded-card border border-border bg-surface p-3">
      <h2 className="m-0 text-title font-semibold">Best lifts</h2>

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

        {LIFTS.map(({ key }) => {
          const h = BEST_HISTORY[key];
          const colour = LINE_COLOUR[key];
          const path = h.map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)} ${y(p.kg).toFixed(1)}`).join(" ");
          const last = h[h.length - 1];
          return (
            <g key={key}>
              <path d={path} fill="none" stroke={colour} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              {h.slice(0, -1).map((p) => (
                <circle key={p.date} cx={x(p.date)} cy={y(p.kg)} r={3.5} fill={colour} />
              ))}
              <circle cx={x(last.date)} cy={y(last.kg)} r={5.5} fill={colour} stroke="var(--surface)" strokeWidth={2} />
            </g>
          );
        })}

        <text x={PAD.left} y={H - 6} textAnchor="start" fontSize={11} fill="var(--muted-2)">
          {shortDate(new Date(T0).toISOString().slice(0, 10))}
        </text>
        <text x={W - PAD.right} y={H - 6} textAnchor="end" fontSize={11} fill="var(--muted-2)">
          {shortDate(new Date(T1).toISOString().slice(0, 10))}
        </text>
      </svg>

      <ul className="m-0 grid list-none grid-cols-3 gap-2 border-t border-border p-0 pt-2">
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

import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";
import { LaptopFrame, PhoneFrame } from "./device-frames";

/**
 * The real screenshots, brought to life. Each capture keeps its own pixels;
 * on top of it sits a layer of overlays (a cursor, a tap, a ring, a toast, a
 * bar path) positioned in the capture's own coordinate space, so the story
 * stays pinned to the right control at any size.
 *
 * Coordinates are written in capture pixels as seen at the reference size
 * (laptop 1100x687.5, phone 924x2000) and converted to percentages. Text sizes
 * use `cqw`, container units on the overlay layer, so a chip scales with its
 * screen.
 *
 * Rules the file keeps:
 * - Overlays are decoration. Every layer is aria-hidden; the screenshot's alt
 *   text still tells the story.
 * - Nothing moves unless the visitor allows motion (the layer is `display:none`
 *   otherwise) and nothing moves until `Live` marks the block as in view.
 * - What the overlays show is something the app does today. The e1RM, sets
 *   and numbers are the screenshot's own sample data.
 * - Keyframes are generated from second-based stops (`kf`) so a story is
 *   written as a script, not as percentages that drift when a beat moves.
 */

type Stop = [seconds: number, declarations: string];

/** A keyframe block from second-based stops, starting `offset` seconds into a `total`-second loop. */
function kf(name: string, total: number, offset: number, stops: Stop[]): string {
  const pct = (t: number) => +(((offset + t) / total) * 100).toFixed(3);
  const frames: string[] = [];
  if (offset > 0) frames.push(`0%{${stops[0][1]}}`);
  for (const [t, d] of stops) frames.push(`${pct(t)}%{${d}}`);
  frames.push(`100%{${stops[stops.length - 1][1]}}`);
  return `@keyframes ${name}{${frames.join("")}}`;
}

const on = '.lv[data-in="true"]';
/** One animation rule, applied only while the block is in view. */
const an = (cls: string, name: string, seconds: number, timing = "ease-in-out", extra = "") =>
  `${on} .${cls}{animation:${name} ${seconds}s ${timing} infinite${extra ? ` ${extra}` : ""}}`;

const lap = (x: number, y: number, w: number, h: number): CSSProperties => ({
  left: `${x / 11}%`,
  top: `${y / 6.875}%`,
  width: `${w / 11}%`,
  height: `${h / 6.875}%`,
});
const ph = (x: number, y: number, w: number, h: number): CSSProperties => ({
  left: `${x / 9.24}%`,
  top: `${y / 20}%`,
  width: `${w / 9.24}%`,
  height: `${h / 20}%`,
});

/* ---------------------------------------------------------------- styles */

const SHAPES = `
.lv-layer{display:none;container-type:size;position:absolute;inset:0;pointer-events:none;overflow:hidden}
.lv-o{position:absolute;opacity:0}
.lv-c{position:absolute}
.lv-slide{position:absolute;inset:0;translate:100% 0}
.lv-cur{position:absolute;opacity:0;width:2.6cqw;translate:-16% -8%;filter:drop-shadow(0 2px 3px rgba(0,0,0,.55))}
.lv-rip{position:absolute;opacity:0;width:3.4cqw;aspect-ratio:1;border:2px solid #e8b84a;border-radius:50%;translate:-50% -50%}
.lv-hl{background:rgba(188,140,94,.13);box-shadow:inset .3cqw 0 0 #bc8c5e}
.lv-ring{border:2px solid #bc8c5e;border-radius:.6cqw;box-shadow:0 0 0 .5cqw rgba(188,140,94,.22)}
.lv-glow{background:rgba(232,184,74,.26);border-radius:.4cqw;box-shadow:0 0 1.6cqw rgba(232,184,74,.4)}
.lv-ping{width:1.2cqw;aspect-ratio:1;border:1.5px solid #bc8c5e;border-radius:50%;translate:-50% -50%}
.lv-chip{display:flex;align-items:center;gap:.6em;white-space:nowrap;font-size:clamp(7px,1.3cqw,15px);line-height:1.2;padding:.55em .85em;border-radius:.7em;background:#302e37;border:1px solid #4a4752;color:#f2f1ef;box-shadow:0 .8em 1.6em -.4em rgba(0,0,0,.65)}
.lv-chip b{font-weight:600}
.lv-chip i{flex:none;width:1.5em;aspect-ratio:1;border-radius:50%;background:#6fa787;color:#1d1c22;font-style:normal;font-size:.8em;font-weight:700;display:grid;place-items:center}
.lv-chip i.a{background:#bc8c5e}
.lv-tag{font-family:var(--font-mono),monospace;font-size:clamp(7px,1.05cqw,12px);letter-spacing:.12em;text-transform:uppercase;color:#bc8c5e}
.lv-finger{position:absolute;opacity:0;width:13cqw;aspect-ratio:1;border-radius:50%;background:rgba(255,255,255,.26);border:2px solid rgba(255,255,255,.62);translate:-50% -50%}
.lv-win{overflow:hidden}
.lv-strip{display:block}
.lv-strip>span{display:block;white-space:nowrap}
.lv-dot{position:absolute;opacity:0;width:3.7cqw;aspect-ratio:1;border-radius:50%;border:3px solid #e8b84a;background:rgba(232,184,74,.16);translate:-50% -50%}
.lv-pr{display:grid;place-items:center;border-radius:99px;background:#bc8c5e;color:#1d1c22;font-family:var(--font-mono),monospace;font-weight:700;font-size:3cqw;letter-spacing:.04em;white-space:nowrap}
.lv-row{background:#26252c;border-radius:2.3cqw}
.lv-row>*{position:absolute;top:50%;translate:0 -50%;line-height:1}
`;

/** The loop that is not a story: idle motion. */
const IDLE = `
@keyframes lv-ping{0%{opacity:.85;scale:.3}65%,100%{opacity:0;scale:2.8}}
${an("lv-ping", "lv-ping", 2.4, "ease-out")}
@keyframes lv-float{0%,100%{translate:0 0}50%{translate:0 -7px}}
${on} .lv-float{animation:lv-float 7s ease-in-out infinite}
@keyframes lv-rip12{0%{opacity:.85;scale:.2}6%{opacity:0;scale:1.8}100%{opacity:0;scale:1.8}}
`;

const REVEAL = `
.lv-reveal{transition:opacity 800ms cubic-bezier(.2,0,0,1),transform 900ms cubic-bezier(.2,0,0,1);transition-delay:var(--d,0ms)}
.lv-reveal[data-js]:not([data-seen]){opacity:0;transform:translateY(42px) scale(.98)}
.lv-layer{display:block}
`;

/* ---------------------------------------------------------------- roster */

const ROSTER_T = 12;
function rosterCss(): string {
  const hl = (top: number, op = 1) => `opacity:${op};top:${top}%`;
  const rows: Stop[] = [
    [0, hl(57.9, 0)], [0.6, hl(57.9)], [2.2, hl(57.9)], [3.0, hl(69.1)], [4.6, hl(69.1)], [5.4, hl(74.6)],
    [6.8, hl(74.6)], [7.6, hl(85.8)], [10.4, hl(85.8)], [11.2, hl(85.8, 0)], [12, hl(57.9, 0)],
  ];
  const cur: Stop[] = rows.map(([t, d]) => [t, d.replace(/top:([\d.]+)%/, (_, v) => `top:${(+v + 2.8).toFixed(1)}%`)]);
  const toast = (a: number, b: number): Stop[] => [
    [0, "opacity:0;translate:0 -35%"], [a, "opacity:0;translate:0 -35%"], [a + 0.4, "opacity:1;translate:0 0"],
    [b, "opacity:1;translate:0 0"], [b + 0.4, "opacity:0;translate:0 -12%"], [ROSTER_T, "opacity:0;translate:0 -35%"],
  ];
  return [
    kf("rs-hl", ROSTER_T, 0, rows),
    kf("rs-cur", ROSTER_T, 0, cur),
    kf("rs-t1", ROSTER_T, 0, toast(2.6, 6.0)),
    kf("rs-t2", ROSTER_T, 0, toast(8.4, 11.2)),
    an("rs-hl", "rs-hl", ROSTER_T),
    an("rs-cur", "rs-cur", ROSTER_T),
    an("rs-t1", "rs-t1", ROSTER_T, "cubic-bezier(.34,1.4,.64,1)"),
    an("rs-t2", "rs-t2", ROSTER_T, "cubic-bezier(.34,1.4,.64,1)"),
    an("rs-rip", "lv-rip12", ROSTER_T, "linear"),
  ].join("\n");
}

function RosterLayer() {
  const ripples: [number, number][] = [[1.6, 60.7], [3.6, 71.9], [6.0, 77.4], [8.2, 88.6]];
  return (
    <Layer>
      <div className="lv-o lv-hl rs-hl" style={lap(195, 0, 875, 38)} />
      <Cursor cls="rs-cur" style={{ left: "62%" }} />
      {ripples.map(([delay, top]) => (
        <span key={delay} className="lv-rip rs-rip" style={{ left: "62%", top: `${top}%`, animationDelay: `${delay}s` }} />
      ))}
      {[177, 217, 258, 298].map((y, i) => (
        <span key={y} className="lv-o lv-ping" style={{ ...at(208, y, 11, 6.875), animationDelay: `${i * 0.6}s` }} />
      ))}
      <span className="lv-o lv-ping" style={{ ...at(317, 25, 11, 6.875), animationDelay: "0.3s" }} />
      <div className="lv-o lv-chip rs-t1" style={{ left: "46%", top: "17%" }}>
        <i>✓</i>
        <span>
          <b>Tomas K.</b> logged Deadlift, 5 sets
        </span>
      </div>
      <div className="lv-o lv-chip rs-t2" style={{ left: "46%", top: "17%" }}>
        <i className="a">▶</i>
        <span>
          <b>Aiden R.</b> sent a squat clip
        </span>
      </div>
    </Layer>
  );
}

/* --------------------------------------------------------------- program */

const PROGRAM_T = 12;
function programCss(): string {
  const cur = (x: number, y: number, op = 1) => `opacity:${op};left:${x}%;top:${y}%`;
  const move: Stop[] = [
    [0, cur(93, 22, 0)], [0.8, cur(93, 22)], [2.0, cur(77.5, 55)], [5.2, cur(77.5, 55)], [6.4, cur(77.5, 68.4)],
    [10.2, cur(77.5, 68.4)], [11.2, cur(93, 30, 0)], [12, cur(93, 22, 0)],
  ];
  const show = (a: number, b: number, fade = 0.35): Stop[] => [
    [0, "opacity:0"], [a, "opacity:0"], [a + fade, "opacity:1"], [b, "opacity:1"], [b + fade, "opacity:0"], [PROGRAM_T, "opacity:0"],
  ];
  const chip = (a: number, b: number): Stop[] => [
    [0, "opacity:0;translate:0 40%"], [a, "opacity:0;translate:0 40%"], [a + 0.4, "opacity:1;translate:0 0"],
    [b, "opacity:1;translate:0 0"], [b + 0.4, "opacity:0;translate:0 -10%"], [PROGRAM_T, "opacity:0;translate:0 40%"],
  ];
  const pulse: Stop[] = [
    [0, "opacity:0"], [7.0, "opacity:0"], [7.4, "opacity:1"], [8.2, "opacity:.45"], [9.0, "opacity:1"], [10.2, "opacity:1"], [10.7, "opacity:0"], [12, "opacity:0"],
  ];
  return [
    kf("pg-cur", PROGRAM_T, 0, move),
    kf("pg-ra", PROGRAM_T, 0, show(2.1, 5.4)),
    kf("pg-rb", PROGRAM_T, 0, show(6.6, 10.2)),
    kf("pg-ca", PROGRAM_T, 0, chip(2.5, 5.4)),
    kf("pg-cb", PROGRAM_T, 0, chip(7.2, 10.2)),
    kf("pg-glow", PROGRAM_T, 0, pulse),
    an("pg-cur", "pg-cur", PROGRAM_T),
    an("pg-ra", "pg-ra", PROGRAM_T),
    an("pg-rb", "pg-rb", PROGRAM_T),
    an("pg-ca", "pg-ca", PROGRAM_T, "cubic-bezier(.34,1.4,.64,1)"),
    an("pg-cb", "pg-cb", PROGRAM_T, "cubic-bezier(.34,1.4,.64,1)"),
    an("pg-glow", "pg-glow", PROGRAM_T),
    an("pg-rip", "lv-rip12", PROGRAM_T, "linear"),
  ].join("\n");
}

function ProgramLayer() {
  return (
    <Layer>
      <div className="lv-o lv-ring pg-ra" style={lap(769, 357, 158, 34)} />
      <div className="lv-o lv-ring pg-rb" style={lap(769, 449, 158, 34)} />
      <div className="lv-o lv-glow pg-glow" style={lap(771, 519, 150, 24)} />
      <Cursor cls="pg-cur" style={{ left: "93%", top: "22%" }} />
      <span className="lv-rip pg-rip" style={{ ...at(848, 380, 11, 6.875), animationDelay: "2.1s" }} />
      <span className="lv-rip pg-rip" style={{ ...at(848, 472, 11, 6.875), animationDelay: "6.6s" }} />
      <div className="lv-o lv-chip pg-ca" style={{ left: "52%", top: "44.5%" }}>
        <i className="a">@</i>
        <span>
          <b>RPE 8</b> athlete picks the load
        </span>
      </div>
      <div className="lv-o lv-chip pg-cb" style={{ left: "52%", top: "79.5%" }}>
        <i>=</i>
        <span>
          70% of 190 kg is <b>132.5 kg</b>
        </span>
      </div>
      {[398, 448, 497, 547, 597].map((y, i) => (
        <span key={y} className="lv-o lv-ping" style={{ ...at(323, y, 11, 6.875), animationDelay: `${i * 0.5}s` }} />
      ))}
    </Layer>
  );
}

/* ---------------------------------------------------------------- review */

const REVIEW_T = 10;
function reviewCss(): string {
  const dot = (x: number, y: number, op = 1) => `opacity:${op};left:${x}%;top:${y}%`;
  const move: Stop[] = [
    [0, dot(51.3, 21.4, 0)], [0.8, dot(51.3, 21.4)], [1.0, dot(51.3, 21.4)], [1.5, dot(46.3, 44.4)], [2.0, dot(42.5, 66)],
    [2.5, dot(48.1, 45.9)], [3.0, dot(52.8, 21.8)], [5.8, dot(52.8, 21.8)], [6.3, dot(52.8, 21.8, 0)], [10, dot(51.3, 21.4, 0)],
  ];
  const trace: Stop[] = [
    [0, "stroke-dashoffset:1;opacity:1"], [1.0, "stroke-dashoffset:1"], [3.0, "stroke-dashoffset:0"],
    [5.8, "stroke-dashoffset:0;opacity:1"], [6.3, "stroke-dashoffset:0;opacity:0"], [10, "stroke-dashoffset:1;opacity:0"],
  ];
  const fill: Stop[] = [[0, "width:0%"], [1.0, "width:0%"], [3.0, "width:100%"], [10, "width:100%"]];
  const strip = (i: number) => `translate:0 ${(-i * 100) / 3}%;animation-timing-function:step-end`;
  const time: Stop[] = [[0, strip(0)], [1.5, strip(1)], [2.5, strip(2)], [10, strip(2)]];
  const toast: Stop[] = [
    [0, "opacity:0;translate:0 40%"], [5.0, "opacity:0;translate:0 40%"], [5.4, "opacity:1;translate:0 0"],
    [8.6, "opacity:1;translate:0 0"], [9.0, "opacity:0;translate:0 -10%"], [10, "opacity:0;translate:0 40%"],
  ];
  const tag: Stop[] = [[0, "opacity:0"], [0.6, "opacity:1"], [6.0, "opacity:1"], [6.5, "opacity:0"], [10, "opacity:0"]];
  return [
    kf("rw-dot", REVIEW_T, 0, move),
    kf("rw-trace", REVIEW_T, 0, trace),
    kf("rw-fill", REVIEW_T, 0, fill),
    kf("rw-time", REVIEW_T, 0, time),
    kf("rw-toast", REVIEW_T, 0, toast),
    kf("rw-tag", REVIEW_T, 0, tag),
    an("rw-dot", "rw-dot", REVIEW_T, "linear"),
    an("rw-trace", "rw-trace", REVIEW_T, "linear"),
    an("rw-fill", "rw-fill", REVIEW_T, "linear"),
    an("rw-time", "rw-time", REVIEW_T, "linear"),
    an("rw-toast", "rw-toast", REVIEW_T, "cubic-bezier(.34,1.4,.64,1)"),
    an("rw-tag", "rw-tag", REVIEW_T),
  ].join("\n");
}

const BAR_PATH = "M198 110 C188 190 168 270 164 340 C172 285 200 195 204 112";

function ReviewLayer() {
  return (
    <Layer>
      <div className="lv-c" style={lap(362, 80, 386, 515)}>
        <svg viewBox="0 0 386 515" className="size-full" aria-hidden>
          <line x1="190" y1="56" x2="190" y2="470" stroke="rgba(255,255,255,.14)" strokeWidth="1" strokeDasharray="4 7" />
          <path
            className="rw-trace"
            d={BAR_PATH}
            pathLength={1}
            fill="none"
            stroke="#bc8c5e"
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray="1"
            strokeDashoffset="1"
            opacity="0"
          />
        </svg>
        <span className="lv-dot rw-dot" style={{ left: "51.3%", top: "21.4%" }} />
        <span className="lv-o lv-tag rw-tag" style={{ left: "4%", top: "3.5%" }}>
          Bar path
        </span>
      </div>
      {/* Progress and clock, drawn over the capture's frozen 0:00. */}
      <div className="lv-c bg-black" style={{ ...lap(377, 566, 356, 14), borderRadius: 3 }}>
        <div className="absolute inset-x-0 top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-[#4a4752]">
          <div className="rw-fill h-full w-0 rounded-full bg-[#bc8c5e]" />
        </div>
      </div>
      <div className="lv-c lv-win bg-black" style={lap(404, 541, 78, 19)}>
        <div className="lv-strip rw-time" style={{ fontSize: "1.3cqw", height: "300%" }}>
          {["0:00 / 0:02", "0:01 / 0:02", "0:02 / 0:02"].map((t) => (
            <span key={t} className="flex items-center text-foreground" style={{ height: "33.333%" }}>
              {t}
            </span>
          ))}
        </div>
      </div>
      <div className="lv-o lv-chip rw-toast" style={{ left: "35.5%", top: "63%" }}>
        <i>✓</i>
        <span>
          Reply sent: <b>Brace harder in the hole.</b>
        </span>
      </div>
    </Layer>
  );
}

/* ------------------------------------------------------------------- log */

/**
 * The athlete logger, one story: tap the check on the suggested set, the row
 * locks in, a Rep PR badge lands, and the rest timer starts again.
 * `offset` is when the log screen appears inside the loop.
 */
const CLOCK = ["2:01", "2:00", "1:59", "3:00", "2:59", "2:58", "2:57", "2:56"];
function logCss(p: string, total: number, offset: number, end: number): string {
  const fingerAt = (x: number, y: number, op = 1, s = 1) => `opacity:${op};left:${x}%;top:${y}%;scale:${s}`;
  const finger: Stop[] = [
    [0, fingerAt(98, 62, 0)], [1.4, fingerAt(98, 62, 0)], [2.0, fingerAt(92, 55)], [2.9, fingerAt(86.5, 46)],
    [3.0, fingerAt(86.5, 46, 1, 0.8)], [3.25, fingerAt(86.5, 46)], [4.0, fingerAt(90, 52, 0)], [end, fingerAt(98, 62, 0)],
  ];
  const ripple: Stop[] = [[0, "opacity:0;scale:.25"], [2.95, "opacity:.9;scale:.25"], [3.6, "opacity:0;scale:1.7"], [end, "opacity:0;scale:1.7"]];
  const done: Stop[] = [[0, "opacity:0"], [2.99, "opacity:0"], [3.05, "opacity:1"], [end - 0.6, "opacity:1"], [end, "opacity:0"]];
  const flash: Stop[] = [[0, "opacity:0"], [3.0, "opacity:0"], [3.1, "opacity:1"], [3.9, "opacity:0"], [end, "opacity:0"]];
  const pr: Stop[] = [
    [0, "opacity:0;scale:.4"], [3.35, "opacity:0;scale:.4"], [3.6, "opacity:1;scale:1.14"], [3.85, "opacity:1;scale:1"],
    [end - 0.6, "opacity:1;scale:1"], [end, "opacity:0;scale:1"],
  ];
  const ticks = [0, 1, 2, 3.05, 4.05, 5.05, 6.05, 7.05];
  const clock: Stop[] = [
    ...ticks.map((t, i): Stop => [t, `translate:0 ${(-i * 100) / CLOCK.length}%;animation-timing-function:step-end`]),
    [end, `translate:0 ${(-(CLOCK.length - 1) * 100) / CLOCK.length}%`],
  ];
  return [
    kf(`${p}-finger`, total, offset, finger),
    kf(`${p}-rip`, total, offset, ripple),
    kf(`${p}-done`, total, offset, done),
    kf(`${p}-flash`, total, offset, flash),
    kf(`${p}-pr`, total, offset, pr),
    kf(`${p}-clock`, total, offset, clock),
    an(`${p}-finger`, `${p}-finger`, total),
    an(`${p}-rip`, `${p}-rip`, total, "ease-out"),
    an(`${p}-done`, `${p}-done`, total),
    an(`${p}-flash`, `${p}-flash`, total),
    an(`${p}-pr`, `${p}-pr`, total, "cubic-bezier(.34,1.56,.64,1)"),
    an(`${p}-clock`, `${p}-clock`, total, "linear"),
  ].join("\n");
}

function LogLayer({ p }: { p: string }) {
  return (
    <Layer>
      {/* Rest timer, counting again once the set is logged. */}
      <div className="lv-c lv-win bg-surface" style={ph(133, 1708, 112, 56)}>
        <div className={`lv-strip ${p}-clock`} style={{ height: `${CLOCK.length * 100}%` }}>
          {CLOCK.map((c) => (
            <span
              key={c}
              className="flex items-center font-mono font-bold text-foreground"
              style={{ fontSize: "4.5cqw", height: `${100 / CLOCK.length}%`, lineHeight: 1 }}
            >
              {c}
            </span>
          ))}
        </div>
      </div>
      {/* The set, locked in. */}
      <div className={`lv-o lv-row ${p}-done`} style={ph(38, 838, 848, 145)}>
        <span className="font-mono text-muted-2" style={{ left: "6.2%", fontSize: "3.3cqw" }}>4</span>
        <span className="font-semibold text-foreground" style={{ left: "15.2%", fontSize: "6.1cqw" }}>175</span>
        <span className="font-semibold text-foreground" style={{ left: "50.5%", fontSize: "6.1cqw" }}>4</span>
        <span className="font-semibold text-foreground" style={{ left: "67.5%", fontSize: "6.1cqw" }}>8</span>
        <span className="text-success" style={{ left: "92.5%", fontSize: "4.6cqw" }}>✓</span>
      </div>
      <div
        className={`lv-o lv-ring ${p}-flash`}
        style={{ ...ph(38, 838, 848, 145), borderRadius: "2.3cqw" }}
      />
      <div className={`lv-o lv-pr ${p}-pr`} style={ph(745, 812, 122, 40)}>
        Rep PR
      </div>
      <span className={`lv-rip ${p}-rip`} style={{ ...at(799, 909, 9.24, 20), width: "12cqw" }} />
      <span className={`lv-finger ${p}-finger`} style={{ left: "98%", top: "62%" }} />
    </Layer>
  );
}

/* ----------------------------------------------------------- phone demo */

/**
 * Today, then the logger: tap Start, the day's session opens, a set is logged.
 * One 16 s loop; the log story begins as the second screen lands.
 */
const DEMO_T = 16;
const DEMO_LOG_AT = 7.0;
const DEMO_LOG_LEN = 8.2;
function demoCss(): string {
  const f = (x: number, y: number, op = 1, s = 1) => `opacity:${op};left:${x}%;top:${y}%;scale:${s}`;
  const tap: Stop[] = [
    [0, f(92, 96, 0)], [2.8, f(92, 96, 0)], [3.6, f(70, 88)], [4.8, f(56, 79)], [5.0, f(56, 79, 1, 0.82)], [5.25, f(56, 79)],
    [6.0, f(60, 82, 0)], [DEMO_T, f(92, 96, 0)],
  ];
  const press: Stop[] = [[0, "opacity:0"], [4.98, "opacity:0"], [5.05, "opacity:1"], [5.45, "opacity:0"], [DEMO_T, "opacity:0"]];
  const glow: Stop[] = [
    [0, "box-shadow:0 0 0 0 rgba(188,140,94,.55)"], [1.8, "box-shadow:0 0 0 3cqw rgba(188,140,94,0)"],
    [1.81, "box-shadow:0 0 0 0 rgba(188,140,94,.55)"], [3.6, "box-shadow:0 0 0 3cqw rgba(188,140,94,0)"],
    [3.61, "box-shadow:0 0 0 0 rgba(188,140,94,.55)"], [5.0, "box-shadow:0 0 0 0 rgba(188,140,94,0)"], [DEMO_T, "box-shadow:0 0 0 0 rgba(188,140,94,0)"],
  ];
  const rip: Stop[] = [[0, "opacity:0;scale:.25"], [5.0, "opacity:.9;scale:.25"], [5.7, "opacity:0;scale:1.7"], [DEMO_T, "opacity:0;scale:1.7"]];
  // A push: the logger slides over Today and slides back off, opaque throughout so the two never ghost.
  const screen: Stop[] = [
    [0, "translate:100% 0"], [DEMO_LOG_AT - 0.55, "translate:100% 0"], [DEMO_LOG_AT, "translate:0 0"],
    [DEMO_LOG_AT + DEMO_LOG_LEN, "translate:0 0"], [DEMO_T - 0.25, "translate:100% 0"], [DEMO_T, "translate:100% 0"],
  ];
  return [
    kf("pdt-finger", DEMO_T, 0, tap),
    kf("pdt-press", DEMO_T, 0, press),
    kf("pdt-glow", DEMO_T, 0, glow),
    kf("pdt-rip", DEMO_T, 0, rip),
    kf("pd-screen", DEMO_T, 0, screen),
    an("pdt-finger", "pdt-finger", DEMO_T),
    an("pdt-press", "pdt-press", DEMO_T),
    an("pdt-glow", "pdt-glow", DEMO_T, "ease-out"),
    an("pdt-rip", "pdt-rip", DEMO_T, "ease-out"),
    an("pd-screen", "pd-screen", DEMO_T, "cubic-bezier(.2,0,0,1)"),
    logCss("pdl", DEMO_T, DEMO_LOG_AT, DEMO_LOG_LEN),
  ].join("\n");
}

function TodayLayer() {
  const start = ph(38, 1495, 848, 133);
  return (
    <Layer>
      <div className="lv-c pdt-glow rounded-[2cqw]" style={start} />
      <div className="lv-o pdt-press rounded-[2cqw] bg-black/25" style={start} />
      <span className="lv-rip pdt-rip" style={{ ...at(520, 1561, 9.24, 20), width: "12cqw" }} />
      <span className="lv-finger pdt-finger" style={{ left: "92%", top: "96%" }} />
    </Layer>
  );
}

/* ------------------------------------------------------------ components */

function Layer({ children }: { children: ReactNode }) {
  return (
    <div className="lv-layer" aria-hidden>
      {children}
    </div>
  );
}

function Cursor({ cls, style }: { cls: string; style?: CSSProperties }) {
  return (
    <svg className={`lv-cur ${cls}`} style={style} viewBox="0 0 24 24" aria-hidden>
      <path d="M4 2l15 9-6.5 1.6L9 19z" fill="#fff" stroke="#1d1c22" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/** A point centred on a capture pixel, for rings and pings. */
const at = (x: number, y: number, refW: number, refH: number): CSSProperties => ({
  left: `${x / refW}%`,
  top: `${y / refH}%`,
});

/** One <style>, rendered once per page. All motion is inside the reduced-motion gate. */
export function LiveStyles() {
  const css = `${SHAPES}
@media (prefers-reduced-motion: no-preference){
${REVEAL}
${IDLE}
${rosterCss()}
${programCss()}
${reviewCss()}
${logCss("lg", 9, 0, 8.6)}
${demoCss()}
}`;
  return <style dangerouslySetInnerHTML={{ __html: css }} />;
}

interface ShotProps {
  className?: string;
  priority?: boolean;
  /** Transform origin for the phone-width zoom, as "x% y%". */
  focus?: string;
}

export function RosterShot({ className, priority, focus = "60% 45%" }: ShotProps) {
  return (
    <LaptopFrame
      src="/marketing/coach-roster.webp"
      alt="The coach roster: every athlete with sessions this week, videos waiting, bodyweight trend and block."
      className={className}
      priority={priority}
      focus={focus}
    >
      <RosterLayer />
    </LaptopFrame>
  );
}

export function ProgramShot({ className, focus = "70% 62%" }: ShotProps) {
  return (
    <LaptopFrame
      src="/marketing/coach-program.webp"
      alt="The program editor: a week of squat work with percent, RPE and fixed loads side by side."
      className={className}
      focus={focus}
    >
      <ProgramLayer />
    </LaptopFrame>
  );
}

export function ReviewShot({ className, focus = "50% 50%" }: ShotProps) {
  return (
    <LaptopFrame
      src="/marketing/coach-review.webp"
      alt="The review queue: a waiting clip beside the set it came from, with load, RPE, the athlete's note and recent history."
      className={className}
      focus={focus}
    >
      <ReviewLayer />
    </LaptopFrame>
  );
}

/** The athlete logger on its own: log a set, earn a Rep PR, rest again. */
export function LogShot({ className, priority }: ShotProps) {
  return (
    <PhoneFrame
      src="/marketing/athlete-log.webp"
      alt="The athlete logger mid-session: sets ticked off, a suggested load for the next set and a rest timer."
      className={className}
      priority={priority}
    >
      <LogLayer p="lg" />
    </PhoneFrame>
  );
}

/** Today, tap Start, the logger: the athlete's whole session in one phone. */
export function PhoneDemo({ className }: ShotProps) {
  return (
    <PhoneFrame
      src="/marketing/athlete-today.webp"
      alt="The athlete's Today screen: the day's prescribed work and a Start today's session button."
      className={className}
    >
      <TodayLayer />
      <div className="lv-slide pd-screen" aria-hidden>
        <Image
          src="/marketing/athlete-log.webp"
          alt=""
          fill
          sizes="272px"
          className="object-cover object-top"
        />
        <LogLayer p="pdl" />
      </div>
    </PhoneFrame>
  );
}

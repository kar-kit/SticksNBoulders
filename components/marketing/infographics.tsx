import Image from "next/image";
import type { CSSProperties, ReactNode } from "react";
import { COACH, FOUNDER } from "@/lib/marketing/config";
import { Live } from "./live";

/**
 * Small animated diagrams for the About page, so a concept is shown instead of
 * written out. Same rules as live-shots.tsx: no motion library, everything
 * that moves sits behind `prefers-reduced-motion: no-preference`, and the
 * server markup is the finished still (strikes drawn, ticks in, lanes
 * labelled), so with motion off or script blocked nothing is hidden.
 *
 * `Live` writes data-js / data-seen / data-in on the wrapper. Until a block has been in view once,
 * the animated parts are held at their first frame; when it scrolls in, each
 * part plays on its own `--t` delay in milliseconds.
 *
 * Every claim in a diagram is a claim the copy it replaced already made:
 * what Ruairi said slowed him down, what is built, what is not.
 */

const CSS = `
@media (prefers-reduced-motion: no-preference){
.ig[data-js]:not([data-seen]) .ig-i{opacity:0}
.ig[data-js]:not([data-seen]) .ig-pop{opacity:0;transform:scale(.6)}
.ig[data-js]:not([data-seen]) .ig-draw{transform:scaleX(0)}
.ig[data-js]:not([data-seen]) .ig-tick{stroke-dashoffset:24}
.ig[data-js]:not([data-seen]) .ig-type{width:0}
.ig[data-js]:not([data-seen]) .ig-dot{opacity:0}
.ig[data-in="true"] .ig-i{animation:ig-up .6s cubic-bezier(.2,0,0,1) both;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-pop{animation:ig-pop .5s cubic-bezier(.34,1.56,.64,1) both;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-draw{animation:ig-draw .55s cubic-bezier(.2,0,0,1) both;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-tick{animation:ig-tick .45s ease-out both;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-type{animation:ig-type 1s steps(8,end) both;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-caret{animation:ig-caret 1s step-end infinite}
.ig[data-in="true"] .ig-flow{animation:ig-flow 6s linear infinite;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-flowr{animation:ig-flowr 6s linear infinite;animation-delay:calc(var(--t,0)*1ms)}
.ig[data-in="true"] .ig-pulse{animation:ig-pulse 2.4s ease-in-out infinite;animation-delay:calc(var(--t,0)*1ms)}
@keyframes ig-up{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
@keyframes ig-pop{from{opacity:0;transform:scale(.6)}to{opacity:1;transform:none}}
@keyframes ig-draw{from{transform:scaleX(0)}to{transform:scaleX(1)}}
@keyframes ig-tick{from{stroke-dashoffset:24}to{stroke-dashoffset:0}}
@keyframes ig-type{from{width:0}to{width:8ch}}
@keyframes ig-caret{0%,100%{opacity:1}50%{opacity:0}}
@keyframes ig-flow{0%{left:0;opacity:0}8%{opacity:1}42%{left:100%;opacity:1}50%,100%{left:100%;opacity:0}}
@keyframes ig-flowr{0%{left:100%;opacity:0}8%{opacity:1}42%{left:0;opacity:1}50%,100%{left:0;opacity:0}}
@keyframes ig-pulse{0%,100%{opacity:1}50%{opacity:.45}}
}
.ig-dot{opacity:0}
.ig-draw{transform-origin:left}
.ig-tick{stroke-dasharray:24;stroke-dashoffset:0}
.ig-type{display:inline-block;overflow:hidden;white-space:nowrap;vertical-align:bottom;width:8ch}
`;

export function InfographicStyles() {
  return <style dangerouslySetInnerHTML={{ __html: CSS }} />;
}

const t = (ms: number) => ({ "--t": ms }) as CSSProperties;

function Tick({ className = "", at = 0 }: { className?: string; at?: number }) {
  return (
    <svg viewBox="0 0 20 20" className={`size-4 fill-none stroke-current ${className}`} strokeWidth="2.4" aria-hidden>
      <path className="ig-tick" style={t(at)} d="M4 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* 1. What slowed the coach down, and where each one stands            */
/* ------------------------------------------------------------------ */

const BRIEF: { said: string; answer: string; built: boolean }[] = [
  { said: "Slow to load", answer: "Logs with no signal", built: true },
  { said: "Could not type an exercise name", answer: "Type it, it finds the lift", built: true },
  { said: "A login to manage per athlete", answer: "Invite code, one account", built: true },
  { said: "No totals and openers before a meet", answer: "Not built yet", built: false },
];

export function BriefList() {
  return (
    <Live className="ig">
      <div className="rounded-card border border-border bg-surface p-5 sm:p-6">
        <p className="m-0 flex items-center gap-3 font-mono text-meta uppercase tracking-[0.12em] text-muted">
          <Image
            src="/marketing/photos/coach.webp"
            alt=""
            width={32}
            height={32}
            className="size-8 rounded-full border border-border object-cover"
          />
          What {COACH.name.split(" ")[0]} said gets in the way
        </p>
        <ul className="m-0 mt-5 flex list-none flex-col gap-3 p-0">
          {BRIEF.map((row, i) => {
            const base = 300 + i * 1000;
            return (
              <li
                key={row.said}
                className="ig-i grid items-center gap-2 rounded-row border border-border bg-background/60 px-4 py-3 sm:grid-cols-[1fr_auto_1fr] sm:gap-4"
                style={t(base)}
              >
                <span className="relative w-fit text-body text-muted">
                  {row.said}
                  <span className="ig-draw absolute inset-x-0 top-1/2 h-0.5 bg-danger-line" style={t(base + 450)} aria-hidden />
                </span>
                <svg viewBox="0 0 20 20" className="hidden size-4 fill-none stroke-muted-2 sm:block" strokeWidth="2" aria-hidden>
                  <path d="M3 10h13M11 5l5 5-5 5" />
                </svg>
                <span
                  className={`ig-pop inline-flex w-fit items-center gap-2 rounded-chip px-3 py-1.5 text-ui font-semibold ${
                    row.built
                      ? "bg-success/15 text-success"
                      : "border border-dashed border-muted-2 text-muted"
                  }`}
                  style={t(base + 800)}
                >
                  {row.built ? <Tick at={base + 900} /> : <span className="size-2 rounded-full border border-current" aria-hidden />}
                  {row.answer}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </Live>
  );
}

/* ------------------------------------------------------------------ */
/* 2. Who does what: the coach decides, the software holds, no AI      */
/* ------------------------------------------------------------------ */

const LANES: { label: string; toAthlete: boolean; at: number }[] = [
  { label: "Program", toAthlete: true, at: 0 },
  { label: "Clip and set", toAthlete: false, at: 2000 },
  { label: "Reply", toAthlete: true, at: 4000 },
];

function Node({ name, role, src, mark }: { name: string; role: string; src?: string; mark?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 text-center">
      {src ? (
        <Image src={src} alt="" width={56} height={56} className="size-14 rounded-full border-2 border-border object-cover" />
      ) : (
        <span className="grid size-14 place-items-center rounded-full border-2 border-accent-line bg-surface-2">
          <Image src="/mark-transparent.png" alt="" width={32} height={32} className="size-8 object-contain" />
        </span>
      )}
      <span className="text-ui font-semibold">{name}</span>
      <span className={`font-mono text-meta uppercase tracking-[0.1em] ${mark ? "text-accent-fill" : "text-muted"}`}>{role}</span>
    </div>
  );
}

export function RoleDiagram() {
  return (
    <Live className="ig">
      <div className="rounded-card border border-border bg-surface p-5 sm:p-6">
        <div className="grid grid-cols-3 items-start">
          <Node name={COACH.name.split(" ")[0]} role="Decides" src="/marketing/photos/coach.webp" />
          <Node name="Sticks N Boulders" role="Holds it all" mark />
          <Node name={FOUNDER.name.split(" ")[0]} role="Lifts" src="/marketing/photos/joey-avatar.webp" />
        </div>

        {/* A sequence diagram: three lifelines and the three things that cross them. */}
        <div className="relative mt-4 h-[11.5rem]" aria-label="The coach sends a program, the athlete sends back a clip and the set, the coach replies. The software holds all three.">
          {[16.667, 50, 83.333].map((x) => (
            <span key={x} className="absolute inset-y-0 w-px border-l border-dashed border-border" style={{ left: `${x}%` }} aria-hidden />
          ))}
          {LANES.map((lane, i) => (
            <div key={lane.label} className="absolute inset-x-[16.667%] ig-i" style={{ top: `${18 + i * 34}%`, ...t(500 + i * 700) }}>
              <span className="absolute inset-x-0 bottom-1.5 text-center font-mono text-meta uppercase tracking-[0.08em] text-muted">
                <span className="bg-surface px-2">{lane.label}</span>
              </span>
              <span className="relative block h-px bg-accent-line">
                <svg
                  viewBox="0 0 12 12"
                  className={`absolute top-1/2 size-3 -translate-y-1/2 fill-accent-line ${lane.toAthlete ? "-right-0.5" : "-left-0.5 rotate-180"}`}
                  aria-hidden
                >
                  <path d="M1 1l10 5-10 5z" />
                </svg>
                <span
                  className={`${lane.toAthlete ? "ig-flow" : "ig-flowr"} ig-dot absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-pr`}
                  style={t(lane.at)}
                  aria-hidden
                />
              </span>
            </div>
          ))}
        </div>

        <div
          className="ig-i mt-4 flex flex-wrap items-center gap-3 rounded-row border border-dashed border-border px-4 py-3 text-ui text-muted"
          style={t(2800)}
        >
          <span className="relative w-fit">
            An AI that writes the program
            <span className="ig-draw absolute inset-x-0 top-1/2 h-0.5 bg-danger-line" style={t(3300)} aria-hidden />
          </span>
          <span className="font-mono text-meta uppercase tracking-[0.1em] text-danger-line">Not in the loop</span>
        </div>
      </div>
    </Live>
  );
}

/* ------------------------------------------------------------------ */
/* 3. Four principles, each with a scene                               */
/* ------------------------------------------------------------------ */

function Scene({ children }: { children: ReactNode }) {
  return (
    <div className="relative grid h-28 place-items-center overflow-hidden rounded-row border border-border bg-background/70">{children}</div>
  );
}

export function PrincipleCards() {
  const wifi = "M3 9a13 13 0 0 1 18 0M6 12.5a8.5 8.5 0 0 1 12 0M9 16a4 4 0 0 1 6 0";
  return (
    <Live className="ig">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        {/* The coach decides: a number typed by the coach, confirmed. */}
        <div className="ig-i flex flex-col gap-4" style={t(0)}>
          <Scene>
            <div className="flex items-center gap-3 font-mono text-ui">
              <span className="text-muted">Load</span>
              <span className="rounded-chip border border-accent-line bg-surface px-3 py-1.5 text-foreground">
                <span className="ig-type">132.5 kg</span>
                <span className="ig-caret ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-accent-fill" aria-hidden />
              </span>
              <span className="ig-pop grid size-6 place-items-center rounded-full bg-accent-fill text-on-accent" style={t(1100)}>
                <Tick className="size-3.5" at={1200} />
              </span>
            </div>
          </Scene>
          <div>
            <h3 className="m-0 text-title font-semibold">The coach decides.</h3>
            <p className="m-0 mt-1 text-ui text-muted">It never writes a program or overrules a number.</p>
          </div>
        </div>

        {/* Athletes never pay: £0 and three athletes joining. */}
        <div className="ig-i flex flex-col gap-4" style={t(150)}>
          <Scene>
            <div className="flex items-center gap-4">
              <span className="font-mono text-[34px] font-semibold leading-none text-foreground">£0</span>
              <span className="flex -space-x-2" aria-hidden>
                {[0, 1, 2].map((n) => (
                  <span
                    key={n}
                    className="ig-pop size-8 rounded-full border-2 border-surface-2 bg-gradient-to-br from-accent-fill to-accent-pressed"
                    style={t(500 + n * 220)}
                  />
                ))}
              </span>
            </div>
          </Scene>
          <div>
            <h3 className="m-0 text-title font-semibold">Athletes never pay.</h3>
            <p className="m-0 mt-1 text-ui text-muted">One price per coach. No paywall mid-session.</p>
          </div>
        </div>

        {/* Slow is the first complaint: no signal, the set is logged anyway. */}
        <div className="ig-i flex flex-col gap-4" style={t(300)}>
          <Scene>
            <div className="flex flex-col items-center gap-2">
              <svg viewBox="0 0 24 20" className="h-6 fill-none stroke-muted" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d={wifi} />
                <path className="ig-tick stroke-danger-line" style={t(500)} d="M3 18L21 3" />
              </svg>
              <span
                className="ig-pop flex items-center gap-2 rounded-chip bg-success/15 px-3 py-1 font-mono text-meta uppercase tracking-[0.06em] text-success"
                style={t(1100)}
              >
                <Tick className="size-3" at={1200} />
                Set 3 logged
              </span>
            </div>
          </Scene>
          <div>
            <h3 className="m-0 text-title font-semibold">Slow is the first complaint.</h3>
            <p className="m-0 mt-1 text-ui text-muted">Logging works offline. Typing beats menus.</p>
          </div>
        </div>

        {/* No lock-in: the history leaves as a CSV. */}
        <div className="ig-i flex flex-col gap-4" style={t(450)}>
          <Scene>
            <div className="flex items-center gap-3">
              <span className="flex w-14 flex-col gap-1.5 rounded-chip border border-border bg-surface p-2" aria-hidden>
                {[0, 1, 2].map((n) => (
                  <span key={n} className="h-1.5 rounded-full bg-muted-2/60" />
                ))}
              </span>
              <svg viewBox="0 0 28 12" className="w-7 fill-none stroke-accent-fill" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path className="ig-draw" style={t(600)} d="M2 6h22M19 2l5 4-5 4" />
              </svg>
              <span className="ig-pop rounded-chip bg-accent-fill px-3 py-1.5 font-mono text-ui font-semibold text-on-accent" style={t(1000)}>
                .csv
              </span>
            </div>
          </Scene>
          <div>
            <h3 className="m-0 text-title font-semibold">No lock-in.</h3>
            <p className="m-0 mt-1 text-ui text-muted">Every set and session exports to CSV, whenever you want.</p>
          </div>
        </div>
      </div>
    </Live>
  );
}

/* ------------------------------------------------------------------ */
/* 4. What is built and what is not                                    */
/* ------------------------------------------------------------------ */

const BUILT = [
  "Program editor: percent, RPE, fixed load, capped percent, free text",
  "Offline athlete logger, rest timer, suggested next set",
  "Video on the set, one review queue, replies and push",
  "Bodyweight, estimated maxes, DOTS",
  "Invite codes",
  "CSV export of every set and session",
];

const NOT_YET = ["Billing", "Spreadsheet import", "Every athlete's totals and openers before a meet", "Group accounts for coaches"];

export function StatusBoard() {
  return (
    <Live className="ig">
      <div className="grid gap-5 md:grid-cols-[1.25fr_1fr]">
        <div className="rounded-card border border-border bg-surface p-5 sm:p-6">
          <p className="m-0 flex items-center gap-2 font-mono text-meta uppercase tracking-[0.12em] text-success">
            <span className="ig-pulse size-1.5 rounded-full bg-success" aria-hidden />
            Built and in use
          </p>
          <ul className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
            {BUILT.map((item, i) => (
              <li key={item} className="ig-i flex items-start gap-3 text-ui text-muted" style={t(200 + i * 260)}>
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full bg-success/15 text-success">
                  <Tick className="size-3" at={350 + i * 260} />
                </span>
                {item}
              </li>
            ))}
          </ul>
        </div>
        <div className="rounded-card border border-dashed border-border p-5 sm:p-6">
          <p className="m-0 font-mono text-meta uppercase tracking-[0.12em] text-muted">Not built yet</p>
          <ul className="m-0 mt-4 flex list-none flex-col gap-2.5 p-0">
            {NOT_YET.map((item, i) => (
              <li key={item} className="ig-i flex items-start gap-3 text-ui text-muted" style={t(1800 + i * 260)}>
                <span className="mt-0.5 grid size-5 shrink-0 place-items-center" aria-hidden>
                  <span className="size-3 rounded-full border border-dashed border-muted-2" />
                </span>
                {item}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Live>
  );
}

"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { COACH, FOUNDER } from "@/lib/marketing/config";

/**
 * The hero's proof: three real clips from one squat session and what the coach
 * wrote under each, played heaviest first and working back down the ramp.
 *
 * Everything on this card is a row from the live app, not copy: the load, reps
 * and RPE are the logged set, the sentence under the clip is the coach's
 * comment word for word (typos included, because a quote is not ours to
 * tidy), and the italic line is the athlete's own set note. Session: 16 Nov
 * 2026, week 2 of the block. Audio is stripped from the files so nothing said
 * in a gym is published.
 *
 * Behaviour: plays muted, one rep at a time, and moves to the next clip when
 * one ends. It stops when scrolled out of view, stays still for visitors who
 * ask for reduced motion (they get the poster and a play button), and always
 * has a pause control. Without script it is the first poster and its comment.
 */

type Clip = {
  kg: number;
  rpe: string;
  video: string;
  poster: string;
  /** The coach's comment, verbatim. */
  comment: string;
  /** The athlete's own set note, verbatim, when there was one. */
  note?: string;
};

const CLIPS: Clip[] = [
  {
    kg: 140,
    rpe: "8.5",
    video: "/marketing/clips/squat-140.mp4",
    poster: "/marketing/clips/squat-140.webp",
    comment: "Moved slow but very good for week 2 try not to tip forward too",
  },
  {
    kg: 130,
    rpe: "7",
    video: "/marketing/clips/squat-130.mp4",
    poster: "/marketing/clips/squat-130.webp",
    comment: "more elbow drive at the bottom but good patience at the start of 3rd rep",
  },
  {
    kg: 120,
    rpe: "6.5",
    video: "/marketing/clips/squat-120.mp4",
    poster: "/marketing/clips/squat-120.webp",
    comment: "depth looked great and just proved youre brace is strong",
    note: "Accidently forgot to latch belt so did this beltless",
  },
];

const REDUCED = "(prefers-reduced-motion: reduce)";

/** Where there is no matchMedia (a test DOM) nothing has asked for less motion. */
const prefersReduced = () => typeof window.matchMedia === "function" && window.matchMedia(REDUCED).matches;

function subscribeReduced(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line";

export function ClipRamp() {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [inView, setInView] = useState(false);
  /** The visitor pressed play themselves, which overrides reduced motion. */
  const [asked, setAsked] = useState(false);
  /** The visitor paused it themselves; scrolling back must not restart it. */
  const [held, setHeld] = useState(false);
  const reduced = useSyncExternalStore(subscribeReduced, prefersReduced, () => false);

  const root = useRef<HTMLDivElement>(null);
  const videos = useRef<(HTMLVideoElement | null)[]>([]);
  const bar = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting), { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const wantPlay = inView && !held && (!reduced || asked);

  // The shown clip plays from its start whenever it changes; the others stop.
  useEffect(() => {
    videos.current.forEach((v, n) => {
      if (!v || n === index) return;
      if (!v.paused) v.pause();
      if (v.currentTime) v.currentTime = 0;
    });
  }, [index]);

  // `playing` is set from the video's own play and pause events below, so the
  // button always shows what the element is doing, including a refused play().
  useEffect(() => {
    const v = videos.current[index];
    if (!v) return;
    if (wantPlay) v.play().catch(() => {});
    else if (!v.paused) v.pause();
  }, [index, wantPlay]);

  const toggle = useCallback(() => {
    const v = videos.current[index];
    if (!v) return;
    if (v.paused) {
      setHeld(false);
      setAsked(true);
      v.play().catch(() => {});
    } else {
      setHeld(true);
      v.pause();
    }
  }, [index]);

  const pick = (n: number) => {
    setIndex(n);
    setPlaying(false);
    setHeld(false);
    setAsked(true);
  };

  const clip = CLIPS[index];

  return (
    <div
      ref={root}
      className="overflow-hidden rounded-card border border-border bg-surface shadow-[0_40px_90px_-30px_rgba(0,0,0,0.75)]"
    >
      <div className="relative aspect-[5/6] bg-black">
        {CLIPS.map((c, n) => (
          <video
            key={c.kg}
            ref={(el) => {
              videos.current[n] = el;
            }}
            src={c.video}
            poster={c.poster}
            muted
            playsInline
            preload={n === index || n === (index + 1) % CLIPS.length ? "auto" : "none"}
            tabIndex={-1}
            aria-label={`Squat, 3 reps of ${c.kg} kilograms`}
            onPlay={() => n === index && setPlaying(true)}
            onPause={() => n === index && setPlaying(false)}
            onEnded={() => setIndex((i) => (i + 1) % CLIPS.length)}
            onTimeUpdate={(e) => {
              if (n === index && bar.current && e.currentTarget.duration) {
                bar.current.style.width = `${(e.currentTarget.currentTime / e.currentTarget.duration) * 100}%`;
              }
            }}
            className={`absolute inset-0 size-full object-cover object-[50%_58%] transition-opacity duration-300 ${n === index ? "opacity-100" : "pointer-events-none opacity-0"}`}
          />
        ))}

        <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/60 to-transparent" aria-hidden />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/60 to-transparent" aria-hidden />

        <div className="absolute left-3 top-3 flex items-center gap-2 rounded-chip bg-background/80 px-3 py-2 font-mono text-meta uppercase tracking-[0.08em] backdrop-blur">
          <span className="text-foreground">Squat</span>
          <span className="text-muted">·</span>
          <span className="text-foreground">3 × {clip.kg} kg</span>
          <span className="text-muted">·</span>
          <span className="text-pr">RPE {clip.rpe}</span>
        </div>

        <button
          type="button"
          onClick={toggle}
          aria-label={playing ? "Pause the clips" : "Play the clips"}
          className={`absolute bottom-3 right-3 grid size-10 place-items-center rounded-full bg-background/80 text-foreground backdrop-blur hover:bg-background ${FOCUS}`}
        >
          {playing ? (
            <svg viewBox="0 0 24 24" className="size-4 fill-current" aria-hidden>
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="ml-0.5 size-4 fill-current" aria-hidden>
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>

        <span className="absolute inset-x-0 bottom-0 h-1 bg-white/15" aria-hidden>
          <span ref={bar} className="block h-full w-0 bg-accent-fill" />
        </span>
      </div>

      <div className="border-t border-border p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <Image
            src="/marketing/photos/coach.webp"
            alt=""
            width={44}
            height={44}
            className="size-11 shrink-0 rounded-full border border-border object-cover"
          />
          <div className="min-w-0">
            <p className="m-0 flex flex-wrap items-baseline gap-x-2 text-ui">
              <span className="font-semibold">{COACH.name}</span>
              <span className="font-mono text-meta uppercase tracking-[0.1em] text-accent-fill">Coach</span>
              <span className="font-mono text-meta uppercase tracking-[0.1em] text-muted-2">Week 2 · 16 Nov</span>
            </p>
            <p key={clip.kg} className="m-0 mt-1 text-body leading-snug text-foreground">
              “{clip.comment}”
            </p>
            {clip.note ? (
              <p className="m-0 mt-2 text-caption italic text-muted">
                {FOUNDER.name.split(" ")[0]}’s note: {clip.note}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 border-t border-border" role="group" aria-label="Choose a set">
        {CLIPS.map((c, n) => (
          <button
            key={c.kg}
            type="button"
            onClick={() => pick(n)}
            aria-pressed={n === index}
            aria-label={`Show the ${c.kg} kilogram set`}
            className={`relative px-3 py-3 text-left transition-colors ${FOCUS} ${n === index ? "bg-surface-2" : "hover:bg-surface-2/60"} ${n > 0 ? "border-l border-border" : ""}`}
          >
            <span className="block font-mono text-value-sm font-semibold leading-none">{c.kg} kg</span>
            <span className="mt-1 block font-mono text-meta uppercase tracking-[0.08em] text-muted">RPE {c.rpe}</span>
            {n === index ? <span className="absolute inset-x-0 top-0 h-0.5 bg-accent-fill" aria-hidden /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

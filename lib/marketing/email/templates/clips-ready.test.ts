import { describe, expect, it } from "vitest";
import { HOSTILE, TEST_CTX, urlsIn, visibleText } from "../kit/testing";
import { MAX_CLIPS, clipsReadyTemplate, type ClipsReadyData } from "./clips-ready";

const sample = (id: string) => clipsReadyTemplate.samples.find((s) => s.id === id)!.data as ClipsReadyData;
const render = (data: ClipsReadyData) => clipsReadyTemplate.render(data, TEST_CTX);
const tags = (html: string) => (html.match(/<\/?[a-z][a-z0-9]*/gi) ?? []).join(" ");
const ONE = sample("one-clip");
const FOUR = sample("four-clips");
const OVERFLOW = sample("overflow");
const entry = (i: number) => ({ setId: `set-${i}`, exercise: `Lift ${i}`, setLabel: `Set ${i}, ${100 + i} kg x 1` });
const REVIEW = "https://www.sticksnboulders.co.uk/coach/review";
const coachLinks = (html: string) => urlsIn(html).filter((u) => u.includes("/coach/"));

describe("clips ready to review", () => {
  it("states its facts in the text part, with the date and 'their session' and no session name", () => {
    const one = render(ONE);
    expect(one.subject).toBe("Sam has clips to review");
    expect(one.text).toContain("Sam sent a clip from their session");
    expect(one.text).toContain("Session finished 10 Dec 2026.");
    expect(one.text).toContain("Back squat\nSet 3, 180 kg x 1");
    const four = render(FOUR);
    expect(four.text).toContain("Alex sent 4 clips from their session");
    expect(four.text).toContain("Bench press: Set 4, 112.5 kg x 3");
    expect(four.text).toContain("Cable row: Set 3, 60 kg x 12");
    expect(four.text).not.toContain("more");
  });

  it("collapses the rest to 'and N more' when there are more clips than entries, and lists at most five", () => {
    expect(MAX_CLIPS).toBe(5);
    const mail = render(OVERFLOW);
    expect(mail.text).toContain("Morgan sent 12 clips from their session");
    expect(mail.text).toContain("Back squat: Set 4, 170 kg x 2");
    expect(mail.text).toContain("Pause squat: Set 1, 120 kg x 3");
    expect(mail.text).not.toContain("Pause squat: Set 2");
    expect(mail.text).not.toContain("Leg press");
    expect(mail.text).toContain("and 7 more");
    expect(mail.html).toContain("and 7 more");
  });

  it("shows at most five entries even when handed more, and counts the rest", () => {
    const mail = render({ ...OVERFLOW, clipCount: 11, clips: Array.from({ length: 11 }, (_, i) => entry(i + 1)) });
    expect(mail.text).toContain("Lift 5:");
    expect(mail.text).not.toContain("Lift 6");
    expect(mail.text).toContain("and 6 more");
    // A count below the entries is a caller slip: the entries win, and nothing is hidden or invented.
    const short = render({ ...FOUR, clipCount: 2 });
    expect(short.text).toContain("sent 4 clips");
    expect(short.text).not.toContain("more");
  });

  // Design D2: a single clip links to that clip, several link to the queue.
  it("links one clip to its own clip route, the same address for every coach: the athlete page with the clip open", () => {
    const { html, text } = render(ONE);
    const links = coachLinks(html);
    expect(links.length).toBeGreaterThanOrEqual(2); // the poster card and the button
    for (const u of links) expect(u).toBe("https://www.sticksnboulders.co.uk/coach/athletes/fixture-athlete-1?clip=fixture-set-101");
    expect(text.replace(/\s+/g, " ")).toContain("Review clip: https://www.sticksnboulders.co.uk/coach/athletes/fixture-athlete-1?clip=fixture-set-101");
    expect(html).not.toContain(REVIEW);
  });

  it("links several clips to the review queue, with no athlete or set id in the address", () => {
    for (const d of [FOUR, OVERFLOW]) {
      const { html, text } = render(d);
      for (const u of coachLinks(html)) expect(u).toBe(REVIEW);
      expect(html.match(/<a href="https:\/\/www\.sticksnboulders\.co\.uk\/coach\/review"/g)?.length).toBeGreaterThanOrEqual(2);
      expect(text.replace(/\s+/g, " ")).toContain(`Review clips: ${REVIEW}`);
    }
  });

  it("falls back to the review queue for one clip whose ids are not ids, rather than build a link from odd text", () => {
    for (const d of [{ ...ONE, athleteId: `${HOSTILE}/../x` }, { ...ONE, clips: [{ ...ONE.clips[0], setId: `${HOSTILE}` }] }]) {
      for (const u of coachLinks(render(d).html)) expect(u).toBe(REVIEW);
    }
  });

  const CAPTION = "Example from the app, with invented data.";
  const appImgs = (html: string) => (html.match(/<img\b[^>]*>/gi) ?? []).filter((t) => t.includes("/email/app/"));

  it("uses one large picture and one button per email, whatever the count: the poster card for one clip, the animation for several", () => {
    const one = render(ONE).html;
    expect(one.match(/app-clip-poster\.png/g)).toHaveLength(2); // `background` attribute and the style's url()
    expect(appImgs(one)).toHaveLength(0);
    expect(one).not.toContain(CAPTION);
    for (const d of [FOUR, OVERFLOW]) {
      const { html } = render(d);
      expect(html).not.toContain("app-clip-poster.png");
      const imgs = appImgs(html);
      expect(imgs).toHaveLength(1);
      expect(imgs[0]).toContain('src="https://www.sticksnboulders.co.uk/email/app/app-clips-ready.gif"');
      expect(imgs[0]).toContain('alt="The Review inbox: the coach types a short comment on a waiting clip, sends it and the next clip comes up."');
      expect(imgs[0]).toContain('width="600" height="410"');
      expect(imgs[0]).not.toContain("srcset");
      expect(visibleText(html)).toContain(CAPTION);
      expect(html.match(/Review clips?\b/g)?.length).toBeGreaterThanOrEqual(1);
    }
  });

  it("lists every shown clip when several are sent, so the first is not lost with the card", () => {
    expect(render(FOUR).text).toContain("Bench press: Set 2, 100 kg x 5");
    expect(render(OVERFLOW).text).toContain("Back squat: Set 1, 140 kg x 5");
    expect(render(ONE).text).toContain("Back squat\nSet 3, 180 kg x 1");
  });

  it("makes the animation a link to the review queue, like the button, with no token", () => {
    const html = render(FOUR).html;
    const links = urlsIn(html).filter((u) => u === REVIEW);
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const u of urlsIn(html)) expect(u).not.toMatch(/[?#]/);
  });

  it("is whole without any picture: the plain text is unchanged and the page carries no app picture", () => {
    for (const d of [ONE, FOUR, OVERFLOW]) {
      const full = render(d);
      const bare = clipsReadyTemplate.render(d, { ...TEST_CTX, appImages: false });
      expect(appImgs(bare.html)).toHaveLength(0);
      expect(bare.html).not.toContain("/email/app/app-"); // not the poster either
      expect(bare.text).toBe(full.text);
      expect(full.text).not.toContain(CAPTION);
    }
    // One clip keeps its card without the poster: the plain tile and the play badge.
    expect(clipsReadyTemplate.render(ONE, { ...TEST_CTX, appImages: false }).html).toContain("&#9658;");
  });

  it("uses the generic poster from the shared asset directory, the same address for everyone", () => {
    const urls = urlsIn(render(ONE).html).filter((u) => u.includes("poster"));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toBe("https://www.sticksnboulders.co.uk/email/app/app-clip-poster.png");
  });

  it("keeps hostile names inert and the structure the same as for harmless ones", () => {
    const hostile = render({
      ...FOUR,
      athleteName: HOSTILE,
      clips: FOUR.clips.map((c) => ({ ...c, exercise: HOSTILE, setLabel: HOSTILE })),
    });
    expect(tags(hostile.html)).toBe(tags(render(FOUR).html));
    expect(hostile.html).not.toMatch(/<script|<img src=x|onerror=alert\(2\)>/i);
    expect(hostile.subject).not.toMatch(/[\r\n<>]/);
    expect(hostile.subject).not.toContain("Bcc");
  });

  it("puts only fixed words and a first name in the subject and preheader", () => {
    for (const s of clipsReadyTemplate.samples) {
      const d = s.data as ClipsReadyData;
      for (const line of [render(d).subject, clipsReadyTemplate.preheader(d)]) {
        expect(line, s.id).not.toMatch(/\d/);
        for (const c of d.clips) expect(line, s.id).not.toContain(c.exercise);
      }
    }
    expect(clipsReadyTemplate.preheader(FOUR)).toBe("Alex has clips from a recent session waiting in your review queue.");
  });

  it("refuses an empty batch: nothing should be sent for it", () => {
    expect(() => render({ ...FOUR, clipCount: 0, clips: [] })).toThrow(/at least one clip/);
    expect(() => render({ ...FOUR, clips: [] })).toThrow(/at least one clip/);
  });

  it("falls back for an empty name", () => {
    const mail = render({ ...FOUR, athleteName: "" });
    expect(mail.subject).toBe("An athlete has clips to review");
    expect(mail.text).toContain("An athlete sent 4 clips from their session");
  });

  // Mackey 3: sessions.name is athlete-typed and ungated, so it never reaches the email.
  it("has no session name and no free text: not in the input type, the page, the text, the subject or the preheader", () => {
    // @ts-expect-error the input type carries names, ids and numbers only
    const withNotes: ClipsReadyData = { ...FOUR, notes: "Felt rough, knee twinge", sessionName: "Rehab, knee flare up" };
    const mail = render(withNotes);
    for (const where of [mail.html, mail.text, mail.subject, clipsReadyTemplate.preheader(withNotes)]) expect(where).not.toMatch(/knee|rehab/i);
    expect(Object.keys(FOUR).sort()).toEqual(["athleteId", "athleteName", "clipCount", "clips", "finishedAt"]);
    expect(Object.keys(FOUR.clips[0]).sort()).toEqual(["exercise", "setId", "setLabel"]);
  });

  it("carries no pixel or script, and the only query in any address is the one-clip link's clip id", () => {
    for (const s of clipsReadyTemplate.samples) {
      const { html } = render(s.data as ClipsReadyData);
      expect(html).not.toMatch(/<script|width="1"|height="1"|\btrack/i);
      for (const url of urlsIn(html)) {
        expect(url).not.toContain("#");
        if (url.includes("?")) expect(url).toMatch(/^https:\/\/www\.sticksnboulders\.co\.uk\/coach\/athletes\/[A-Za-z0-9._-]+\?clip=[A-Za-z0-9._-]+$/);
      }
    }
  });
});

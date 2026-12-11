import {
  button,
  clipCard,
  commentBubble,
  defineBlockEmail,
  divider,
  headline,
  paragraph,
  prBadges,
  signoff,
  statTiles,
  steps,
  summaryCard,
  weekChart,
} from "../kit";

/**
 * Every block of the kit on one page, with invented data, so a template author
 * can see what exists and a reviewer can see all of it in light and dark at
 * desktop and phone width. It is never sent: nothing refers to it but the
 * registry, and it has no real recipient. Delete a block from it only when the
 * kit drops the block.
 */
export interface GalleryData {
  name: string;
  clipTitle: string;
  comment: string;
  week: Array<{ label: string; value: number; display?: string }>;
}

const WEEK = [
  { label: "Mon", value: 5400, display: "5.4t" },
  { label: "Tue", value: 0, display: "0" },
  { label: "Wed", value: 7200, display: "7.2t" },
  { label: "Thu", value: 0, display: "0" },
  { label: "Fri", value: 8650, display: "8.7t" },
  { label: "Sat", value: 3100, display: "3.1t" },
  { label: "Sun", value: 0, display: "0" },
];

export const kitGalleryTemplate = defineBlockEmail<GalleryData>({
  id: "kit-gallery",
  title: "Kit gallery",
  audience: "owner",
  sentTo: "Nobody. A design reference for template authors.",
  note: "Every kit block in one email, with invented data. Never sent.",
  samples: [
    {
      id: "default",
      label: "Default",
      data: { name: "Sam", clipTitle: "Back squat, 3 reps at 180 kg", comment: "Depth looks good. Brace a touch earlier on the way down and keep the bar over mid-foot.", week: WEEK },
    },
    {
      id: "long-text",
      label: "Long text",
      data: {
        name: "Alexandria-Josephine",
        clipTitle: "Competition-pause bench press, 2 reps at 112.5 kg, third attempt of the day",
        comment: "This is a deliberately long comment so the bubble has to clip it. ".repeat(12),
        week: WEEK.map((d) => ({ ...d, value: d.value * 3 })),
      },
    },
  ],
  subject: () => "Kit gallery: every block",
  preheader: (d) => `${d.name}, this is every block of the email kit in one place.`,
  reason: () => "You are seeing this because it is a design reference. It is never sent.",
  blocks: (d, ctx) => [
    headline(`Hi ${d.name}, this week in one email`),
    paragraph("A paragraph in the normal tone. It wraps, it keeps its line height, and it reads the same in light and dark."),
    paragraph("A paragraph in the muted tone, for the second thought.", "muted"),
    statTiles([
      { label: "Sessions", value: "4", note: "of 4 planned" },
      { label: "Volume", value: "24.4t" },
      { label: "PRs", value: "2" },
    ]),
    statTiles([
      { label: "Squat", value: "180 kg" },
      { label: "Bench", value: "112.5 kg" },
      { label: "Deadlift", value: "215 kg" },
      { label: "Total", value: "507.5 kg" },
    ]),
    prBadges([
      { lift: "Squat", result: "180 kg x 3", note: "Estimated max 195 kg" },
      { lift: "Bench press", result: "112.5 kg x 2" },
    ]),
    weekChart({ title: "Volume this week", days: d.week.map((w, i) => ({ ...w, highlight: i === 4 })) }),
    clipCard({ title: d.clipTitle, meta: "Squat, 9 Dec 2026", href: `${ctx.appUrl}/coach/review`, poster: { asset: "fixtures/poster.jpg" } }),
    clipCard({ title: "A clip with no poster", href: `${ctx.appUrl}/coach/review` }),
    commentBubble({ author: "Coach Rae", when: "9 Dec, 18:42", text: d.comment }),
    summaryCard([
      { label: "Code label", value: "Gym crew" },
      { label: "Joined", value: "9 Dec 2026" },
    ]),
    steps([
      { title: "Open the app", body: "Sign in with the address you joined with." },
      { title: "Log your first session", body: "Today shows what your coach has planned." },
    ]),
    divider(),
    button({ label: "Open Sticks N Boulders", href: `${ctx.appUrl}/today` }),
    signoff("Joey", "Sticks N Boulders"),
  ],
});

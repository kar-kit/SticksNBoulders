import { renderEmail } from "./layout";
import { defineEmail, type AnyEmailTemplate, type Audience, type Block, type EmailContext, type Sample, type Scheme } from "./types";

/**
 * The usual way to write a template: say who it is for, what its subject and
 * preheader are, and which blocks it is made of. The layout, the plain-text
 * part, the light and dark schemes and the footer come with it.
 *
 *   export const athleteWelcome = defineBlockEmail<{ firstName: string }>({
 *     id: "athlete-welcome", title: "Welcome", audience: "athlete", sentTo: "...", note: "...",
 *     samples: [{ id: "default", label: "Default", data: { firstName: "Sam" } }],
 *     subject: () => "Welcome to Sticks N Boulders",
 *     preheader: (d) => `${d.firstName}, here is what happens next.`,
 *     blocks: (d, ctx) => [headline(...), paragraph(...), button({...})],
 *   });
 *
 * A template that needs a layout the kit does not have writes its own `render`
 * and uses defineEmail directly (templates/auto-reply.ts does).
 */
export interface BlockEmailSpec<D> {
  id: string;
  title: string;
  audience: Audience;
  sentTo: string;
  note: string;
  /** Defaults to both: the design adapts to the reader's setting. ["dark"] is dark only. */
  schemes?: readonly Scheme[];
  samples: readonly [Sample<D>, ...Sample<D>[]];
  subject(data: D): string;
  preheader(data: D): string;
  /** Why this person is getting it, one sentence, for the footer. */
  reason?(data: D): string;
  /** Leave the manage line out even once the kit switch is on. It never renders while MANAGE_NOTIFICATIONS_LIVE is false (kit/layout.ts). */
  manage?: boolean;
  blocks(data: D, ctx: EmailContext): Block[];
}

export function defineBlockEmail<D>(spec: BlockEmailSpec<D>): AnyEmailTemplate {
  const schemes = spec.schemes ?? (["light", "dark"] as const);
  return defineEmail<D>({
    id: spec.id,
    title: spec.title,
    audience: spec.audience,
    sentTo: spec.sentTo,
    note: spec.note,
    schemes,
    samples: spec.samples,
    preheader: spec.preheader,
    render: (data, ctx) =>
      renderEmail({
        subject: spec.subject(data),
        preheader: spec.preheader(data),
        scheme: schemes.includes("light") ? "adaptive" : "dark",
        ctx,
        blocks: spec.blocks(data, ctx),
        reason: spec.reason?.(data),
        manage: spec.manage,
      }),
  });
}

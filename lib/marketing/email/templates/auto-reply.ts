import { renderAutoReply } from "../auto-reply";
import { AUTO_REPLY } from "../copy";
import { defineEmail } from "../kit";

export const SAMPLE_REPLY_TO = "hello@example.com";

/**
 * The early-access confirmation. It predates the kit and keeps its own layout
 * (dark only, animated hero, its own fade-up), so this file only registers it.
 */
export const autoReplyTemplate = defineEmail<{ replyTo: string }>({
  id: "auto-reply",
  title: "Auto-reply",
  audience: "prospect",
  sentTo: "The person who asked for access",
  schemes: ["dark"],
  note: "Like the product. The hero animates, and its first frame is already the finished picture. Replay restarts the animation.",
  preheader: () => AUTO_REPLY.preheader,
  samples: [{ id: "default", label: "Default", data: { replyTo: SAMPLE_REPLY_TO } }],
  render: (data, ctx) => renderAutoReply({ assetDir: ctx.assetDir, replyTo: data.replyTo }),
});

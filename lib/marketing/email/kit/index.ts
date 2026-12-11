/**
 * The email kit's public face. A template file imports from here and nothing
 * deeper, so the kit can move its internals without touching templates.
 * docs/email-kit.md is the guide.
 */
export { defineBlockEmail, type BlockEmailSpec } from "./define";
export { defineEmail, AUDIENCES, type AnyEmailTemplate, type Audience, type Block, type EmailContext, type EmailTemplate, type RenderedEmail, type Sample, type Scheme } from "./types";
export { renderEmail, controllerLine, MANAGE_NOTIFICATIONS_LIVE, MANAGE_PATH, type LayoutOptions, type LayoutScheme } from "./layout";
export { APP_IMAGE_CAPTION, appImage } from "./app-images";
export { BRAND_DIR, BRAND_MARK, BRAND_NAME } from "./brand";
export { MOTION_BANDS, MOTION_DIR, motionBand } from "./motion";
export {
  appScreenshot,
  button,
  clip,
  clipCard,
  commentBubble,
  commentBubbles,
  divider,
  headline,
  image,
  linkParagraph,
  motion,
  paragraph,
  prBadges,
  signoff,
  spacer,
  statTiles,
  steps,
  strongParagraph,
  summaryCard,
  weekChart,
  type ImageRef,
  type PrBadge,
  type StatTile,
  type Step,
  type SummaryRow,
  type Tone,
  type WeekDay,
} from "./blocks";
export { firstName, safeUrl, subjectLine, ukDate, ukTime } from "./format";
export { UNSUBSCRIBE_TARGET, carriesUnsubscribe, listUnsubscribeHeaders, type UnsubscribeHeaders } from "./headers";

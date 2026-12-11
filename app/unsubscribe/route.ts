/**
 * The public address of the unsubscribe link (`/unsubscribe?t=TOKEN`). The
 * handler lives in app/api/unsubscribe/route.ts, because the repo keeps the
 * admin Appwrite client out of every route outside app/api
 * (appwrite/documents/guard.test.ts). This file only gives it the short
 * address that goes in an email.
 */
export { GET, POST } from "../api/unsubscribe/route";

export const runtime = "nodejs";

/**
 * The address a request came from, for the sign-up routes' rate limits.
 *
 * The first entry of X-Forwarded-For (what Vercel's edge sets), else
 * X-Real-IP, else one shared bucket named "unknown". Not authentication: a
 * client that can set these headers on a host without a trusted proxy can
 * pick its own bucket, which is why the claim is also bounded by the size of
 * the code's keyspace and not only by this.
 */
export function callerKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

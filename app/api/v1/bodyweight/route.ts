import { BODYWEIGHT_PARAMS, listBodyweight } from "@/lib/api/v1/bodyweight";
import { readEndpoint } from "@/lib/api/v1/serve";

/** GET /api/v1/bodyweight?from=&to=&limit=&cursor=: weigh-ins, newest first, with the latest and the 7-day trend. docs/read-api.md */

export const runtime = "nodejs";

const endpoint = readEndpoint(listBodyweight, BODYWEIGHT_PARAMS);
export const GET = endpoint.GET;
export const POST = endpoint.POST;
export const PUT = endpoint.PUT;
export const PATCH = endpoint.PATCH;
export const DELETE = endpoint.DELETE;

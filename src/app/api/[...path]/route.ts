// Dev server only (excluded from the static export): the same handler the API Lambda runs.
import { handleApi } from "@/api/handle";

export const dynamic = "force-dynamic";

export const GET = (req: Request) => handleApi(req);
export const POST = GET;

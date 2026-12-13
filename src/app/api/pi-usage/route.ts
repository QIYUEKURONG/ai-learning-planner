import { getPiUsageReport } from "@/lib/pi-usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(getPiUsageReport());
}

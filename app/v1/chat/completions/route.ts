import { errorResponse, handleChatCompletion } from "@/lib/gateway";

export async function POST(req: Request) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse(400, "Body must be JSON", "invalid_request_error");
  }
  try {
    return await handleChatCompletion(body, req.headers);
  } catch (e: any) {
    console.error("gateway error", e);
    return errorResponse(500, "Gateway error: " + e.message, "internal_error");
  }
}

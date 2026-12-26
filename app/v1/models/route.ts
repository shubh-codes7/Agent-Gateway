import { MODELS, providerEnabled } from "@/lib/providers";

export async function GET() {
  const data = MODELS.filter((m) => providerEnabled(m.provider)).map((m) => ({
    id: m.id,
    object: "model",
    owned_by: m.provider,
  }));
  data.push(
    ...["auto", "auto:cheapest", "auto:fastest", "auto:quality"].map((id) => ({ id, object: "model", owned_by: "tomato" })),
  );
  return Response.json({ object: "list", data });
}

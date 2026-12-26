// Provider + model catalog. Every real provider here speaks the OpenAI chat format,
// so one fetch() call works for all of them. "mock" is a fake provider for load tests / offline dev.

export type Provider = {
  name: string;
  baseUrl: string;
  apiKey: string | undefined;
};

export type ModelInfo = {
  id: string; // model name sent to the provider
  provider: string;
  inPerM: number; // ₹ per 1M input tokens
  outPerM: number; // ₹ per 1M output tokens
  quality: number; // higher = better (used by the "quality" policy)
};

const env = process.env;

export const PROVIDERS: Provider[] = [
  { name: "groq", baseUrl: "https://api.groq.com/openai/v1", apiKey: env.GROQ_API_KEY },
  { name: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: env.GEMINI_API_KEY },
  { name: "mock", baseUrl: "mock://", apiKey: "mock" },
];

// Prices are approximate list prices converted to INR. Edit to match your providers.
export const MODELS: ModelInfo[] = [
  { id: env.GROQ_FAST_MODEL || "llama-3.1-8b-instant", provider: "groq", inPerM: 4.5, outPerM: 7, quality: 1 },
  { id: env.GROQ_LARGE_MODEL || "llama-3.3-70b-versatile", provider: "groq", inPerM: 50, outPerM: 67, quality: 2 },
  { id: env.GEMINI_MODEL || "gemini-2.5-flash", provider: "gemini", inPerM: 26, outPerM: 213, quality: 3 },
  { id: "mock-1", provider: "mock", inPerM: 1, outPerM: 1, quality: 0 }, // tiny fake price so budgets work in tests
];

export function mockEnabled() {
  return env.ENABLE_MOCK_PROVIDER === "1" || (!env.GROQ_API_KEY && !env.GEMINI_API_KEY);
}

export function providerEnabled(name: string) {
  if (name === "mock") return mockEnabled();
  return !!PROVIDERS.find((p) => p.name === name)?.apiKey;
}

export function enabledProviders(): string[] {
  return PROVIDERS.filter((p) => providerEnabled(p.name)).map((p) => p.name);
}

export function getProvider(name: string) {
  return PROVIDERS.find((p) => p.name === name)!;
}

export function costInr(model: ModelInfo, promptTokens: number, completionTokens: number) {
  return (promptTokens * model.inPerM + completionTokens * model.outPerM) / 1_000_000;
}

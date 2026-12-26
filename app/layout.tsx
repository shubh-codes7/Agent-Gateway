import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Tomato AI Platform",
  description: "OpenAI-compatible LLM gateway with routing, fallbacks, caching, guardrails, budgets, prompts, evals and tracing",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <nav>
          <a href="/">🍅 Tomato AI</a>
          <a href="/dashboard">Dashboard</a>
          <a href="/admin">Teams &amp; keys</a>
          <a href="/prompts">Prompts &amp; evals</a>
          <a href="/agent">Refund agent</a>
        </nav>
        <main>{children}</main>
      </body>
    </html>
  );
}

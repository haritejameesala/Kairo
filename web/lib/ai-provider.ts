import type { AISettings } from "./local-db";

export type AIMessage = { role: "system" | "user" | "assistant"; content: string };
export type ProviderId = AISettings["provider"];

export type ProviderRequest = {
  provider: ProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
  messages: AIMessage[];
  documentContext?: {
    passages: string[];
    explicitConsent: boolean;
  };
};

const DEFAULT_ENDPOINTS: Partial<Record<ProviderId, string>> = {
  openai: "https://api.openai.com/v1",
  groq: "https://api.groq.com/openai/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  openrouter: "https://openrouter.ai/api/v1",
};

export function endpointFor(provider: ProviderId, baseUrl?: string): URL {
  const value = baseUrl?.trim() || DEFAULT_ENDPOINTS[provider] || "";
  if (!value) throw new Error("Enter the provider's API base URL.");
  let endpoint: URL;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error("The API base URL is invalid.");
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("The API URL cannot contain credentials, a query, or a fragment.");
  }
  if (provider === "ollama") {
    if (!new Set(["localhost", "127.0.0.1", "::1", "[::1]"]).has(endpoint.hostname)) {
      throw new Error("Ollama must use a loopback address such as http://localhost:11434/v1.");
    }
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
      throw new Error("Ollama must use HTTP or HTTPS.");
    }
  } else if (endpoint.protocol !== "https:") {
    throw new Error("Provider API URLs must use HTTPS.");
  }
  return endpoint;
}

function messageFromOpenAIResponse(data: unknown): string {
  const record = data as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = record?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
      .join("");
  }
  throw new Error("The provider returned no text response.");
}

async function postJson(
  url: URL,
  headers: Record<string, string>,
  body: unknown,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      mode: "cors",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  } catch (reason) {
    if (reason instanceof Error && (reason.name === "TimeoutError" || reason.name === "AbortError")) {
      throw new Error("The provider request timed out after 30 seconds.");
    }
    throw new Error("The browser could not reach this provider. Check the network and provider CORS settings; KAIRO does not proxy your key.");
  }
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Provider error (${response.status}).`);
  }
  return data;
}

/** Calls a student-selected provider directly from the browser; never contacts KAIRO. */
export async function completeWithProvider(input: ProviderRequest): Promise<string> {
  if (!input.model.trim()) throw new Error("Enter a model name.");
  if (input.provider !== "ollama" && !input.apiKey.trim()) {
    throw new Error("Enter your provider API key. It stays in memory in this browser tab.");
  }
  const endpoint = endpointFor(input.provider, input.baseUrl);
  const messages = [...input.messages];
  if (input.documentContext?.passages.length) {
    if (!input.documentContext.explicitConsent) {
      throw new Error("Confirm that you want to send selected document passages to this provider.");
    }
    messages.push({
      role: "user",
      content: `Relevant local document passages:\n${input.documentContext.passages.join("\n\n")}`,
    });
  }

  if (input.provider === "gemini") {
    const system = messages.filter((message) => message.role === "system").map((m) => m.content).join("\n");
    const contents = messages
      .filter((message) => message.role !== "system")
      .map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: [{ text: message.content }] }));
    const data = await postJson(
      new URL(`${endpoint.toString().replace(/\/$/, "")}/models/${encodeURIComponent(input.model)}:generateContent`),
      { "x-goog-api-key": input.apiKey },
      { ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents },
    );
    const record = data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = record?.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("");
    if (!text) throw new Error("The provider returned no text response.");
    return text;
  }

  const headers: Record<string, string> = {};
  if (input.provider === "anthropic") {
    headers["x-api-key"] = input.apiKey;
    headers["anthropic-version"] = "2023-06-01";
    headers["anthropic-dangerous-direct-browser-access"] = "true";
  } else if (input.provider !== "ollama") {
    headers.Authorization = `Bearer ${input.apiKey}`;
  }

  const body: Record<string, unknown> = { model: input.model, messages, max_tokens: 1200 };
  if (input.provider === "anthropic") {
    body.messages = messages.filter((message) => message.role !== "system");
    const system = messages.filter((message) => message.role === "system").map((m) => m.content).join("\n");
    if (system) body.system = system;
  }
  const basePath = endpoint.toString().replace(/\/$/, "");
  const path = input.provider === "anthropic" ? "/messages" : "/chat/completions";
  const data = await postJson(new URL(`${basePath}${path}`), headers, body);
  if (input.provider === "anthropic") {
    const record = data as { content?: Array<{ type?: string; text?: string }> };
    const text = record?.content?.filter((part) => part.type === "text").map((part) => part.text || "").join("");
    if (text) return text;
    throw new Error("The provider returned no text response.");
  }
  return messageFromOpenAIResponse(data);
}

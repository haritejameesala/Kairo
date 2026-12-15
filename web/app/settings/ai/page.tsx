"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useAiSession, type AiPreferences, type ProviderId } from "@/lib/ai-session";

const providers: Array<{ id: ProviderId; name: string; baseUrl?: string }> = [
  { id: "openai", name: "OpenAI" },
  { id: "groq", name: "Groq" },
  { id: "anthropic", name: "Anthropic" },
  { id: "gemini", name: "Google Gemini" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "ollama", name: "Ollama (local)", baseUrl: "http://localhost:11434/v1" },
  { id: "openai-compatible", name: "OpenAI compatible" },
];

export default function AISettingsPage() {
  const { apiKey, preferences, setApiKey, savePreferences, testProvider } = useAiSession();
  const [provider, setProvider] = useState<ProviderId>("openai");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!preferences) return;
    setProvider(preferences.provider);
    setModel(preferences.model);
    setBaseUrl(preferences.baseUrl || "");
  }, [preferences]);

  function selectProvider(value: ProviderId) {
    if (value !== provider) setApiKey("");
    setProvider(value);
    const savedBase = preferences?.provider === value ? preferences.baseUrl : undefined;
    setBaseUrl(savedBase || providers.find((item) => item.id === value)?.baseUrl || "");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    const metadata: AiPreferences = { provider, model: model.trim(), ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}) };
    try {
      await savePreferences(metadata);
      setNotice("Provider settings saved on this device. Your API key was not saved.");
    } catch {
      setError("Could not save provider settings in this browser.");
    }
  }

  async function test() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const metadata: AiPreferences = {
        provider,
        model: model.trim(),
        ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      };
      const answer = await testProvider(metadata);
      setNotice(`Provider responded: ${answer.slice(0, 160)}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Provider request failed.");
    } finally {
      setBusy(false);
    }
  }

  const local = provider === "ollama";
  const custom = provider === "openai-compatible";

  return (
    <main className="ai-settings">
      <header><Link href="/">← Back to workspace</Link><small>ON-DEVICE PROVIDER SETUP</small><h1>Connect your AI provider</h1><p>Requests go directly from this browser to the provider you choose. KAIRO does not receive or store your key.</p></header>
      <form onSubmit={save}>
        <label>PROVIDER
          <select value={provider} onChange={(event) => selectProvider(event.target.value as ProviderId)}>
            {providers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>MODEL<input value={model} onChange={(event) => setModel(event.target.value)} placeholder={local ? "e.g. llama3.2" : "Enter a model name"} required /></label>
        {!local && provider !== "gemini" && <label>API KEY<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Held in memory until this page is closed" required /></label>}
        {(local || custom) && <label>{local ? "LOCAL OLLAMA URL" : "PROVIDER API BASE URL"}<input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={local ? "http://localhost:11434/v1" : "https://provider.example/v1"} required /></label>}
        {provider === "gemini" && <label>API KEY<input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Held in memory until this page is closed" required /></label>}
        <div className="ai-actions"><button type="submit">Save settings</button><button type="button" disabled={busy || (!preferences && !model.trim())} onClick={() => void test()}>{busy ? "Testing…" : "Test direct connection"}</button><button type="button" className="clear" onClick={() => setApiKey("")}>Clear key from memory</button></div>
      </form>
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <section className="privacy">
        <h2>Privacy and connection notes</h2>
        <ul>
          <li>Only provider, model, and optional endpoint metadata are saved in this browser’s IndexedDB. The key remains in application memory and disappears when the tab is closed or refreshed.</li>
          <li>Provider billing, retention, and privacy terms are controlled by your selected provider and account.</li>
          <li>Browser requests require provider CORS support. If blocked, KAIRO will report the connection issue and will not proxy your key.</li>
          {local && <li>Ollama must be running on this device and allow requests from this site. Configure Ollama’s origin permissions if the browser blocks CORS or local-network access.</li>}
          {custom && <li>Use a trusted HTTPS endpoint. The browser sends your key directly to that endpoint.</li>}
        </ul>
      </section>
      <style jsx>{`
        .ai-settings{max-width:760px;margin:0 auto;padding:42px 24px 72px;color:#202823;font-family:Arial,sans-serif}
        header>a{color:#477b58;text-decoration:none;font-size:13px}header>small{display:block;margin-top:38px;color:#789080;font-size:10px;letter-spacing:1.4px;font-weight:700}
        h1{font-size:32px;letter-spacing:-1px;margin:10px 0}header p,.privacy li{color:#77827a;font-size:13px;line-height:1.65}
        form,.privacy{display:grid;gap:17px;margin-top:28px;padding:22px;background:#fff;border:1px solid #e5ebe5;border-radius:14px}
        label{display:grid;gap:7px;color:#69756d;font-size:10px;letter-spacing:1px;font-weight:700}
        input,select{width:100%;padding:12px;border:1px solid #dfe6df;border-radius:8px;font:14px Arial,sans-serif;color:#202823}
        .ai-actions{display:flex;flex-wrap:wrap;gap:9px}.ai-actions button{padding:11px 14px;border:0;border-radius:8px;background:#245a3d;color:#fff;font-weight:700;cursor:pointer}.ai-actions button:disabled{opacity:.5;cursor:wait}.ai-actions .clear{background:transparent;color:#477b58;border:1px solid #dfe6df}
        .privacy{background:#f9fbf8}.privacy h2{font-size:17px;margin:0}.privacy ul{padding-left:20px;margin:0}.privacy li+li{margin-top:8px}
        .notice,.error{font-size:13px;padding:12px 14px;border-radius:8px;background:#eaf6ed;color:#245a3d}.error{background:#fff0ee;color:#9b302a}
      `}</style>
    </main>
  );
}

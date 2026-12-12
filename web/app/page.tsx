"use client";
import { useEffect, useState } from "react";

type Provider = { provider: string; model: string; api_base?: string | null };
const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const options = [
  { id: "groq", label: "Groq", model: "openai/gpt-oss-20b", placeholder: "gsk_..." },
  { id: "openai", label: "OpenAI", model: "gpt-4o-mini", placeholder: "sk-..." },
  { id: "anthropic", label: "Anthropic", model: "claude-3-5-haiku-latest", placeholder: "sk-ant-..." },
  { id: "gemini", label: "Gemini", model: "gemini-2.0-flash", placeholder: "AIza..." },
  { id: "ollama", label: "Ollama", model: "llama3.2:3b", placeholder: "ollama (local)" },
  { id: "openai_compatible", label: "OpenAI-compatible", model: "provider/model", placeholder: "API key" },
];

export default function Home() {
  const [workspace, setWorkspace] = useState("my-workspace");
  const [provider, setProvider] = useState("groq");
  const [model, setModel] = useState("openai/gpt-oss-20b");
  const [apiKey, setApiKey] = useState("");
  const [apiBase, setApiBase] = useState("");
  const [connections, setConnections] = useState<Provider[]>([]);
  const [message, setMessage] = useState("");
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  async function refresh() {
    const res = await fetch(`${API}/v1/workspaces/${encodeURIComponent(workspace)}/providers`, { headers: { "X-Workspace-ID": workspace } });
    if (res.ok) setConnections(await res.json());
  }
  useEffect(() => { void refresh(); }, [workspace]);

  async function connect(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setNotice("");
    try {
      const res = await fetch(`${API}/v1/workspaces/${encodeURIComponent(workspace)}/providers`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Workspace-ID": workspace },
        body: JSON.stringify({ provider, api_key: apiKey || "ollama", model, api_base: apiBase || null })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Connection failed");
      setApiKey(""); setNotice(`${provider} connected. The key is not displayed again.`); await refresh();
    } catch (err) { setNotice(err instanceof Error ? err.message : "Connection failed"); }
    finally { setBusy(false); }
  }

  async function run(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setAnswer(""); setNotice("");
    try {
      const res = await fetch(`${API}/v1/agents/run`, { method: "POST", headers: { "Content-Type": "application/json", "X-Workspace-ID": workspace }, body: JSON.stringify({ message, provider }) });
      const data = await res.json(); if (!res.ok) throw new Error(data.detail || "Run failed");
      setAnswer(data.response); setNotice(`Completed via ${data.provider} / ${data.model} · ${data.selected_agent} · ${data.run_id}`);
    } catch (err) { setNotice(err instanceof Error ? err.message : "Agent run failed"); }
    finally { setBusy(false); }
  }

  async function disconnect(id: string) {
    const res = await fetch(`${API}/v1/workspaces/${encodeURIComponent(workspace)}/providers/${id}`, { method: "DELETE", headers: { "X-Workspace-ID": workspace } });
    if (res.ok) await refresh(); else setNotice("Could not disconnect provider");
  }

  return <main className="shell">
    <header className="top"><div className="brand"><span className="mark">K</span><div><strong>Kairo</strong><small>OPEN-SOURCE AGENT RUNTIME</small></div></div><span className="pill">BYOK · SELF-HOSTABLE</span></header>
    <section className="hero"><p className="eyebrow">YOUR MODELS. YOUR AGENTS. YOUR INFRASTRUCTURE.</p><h1>Build agents that<br/><em>work together.</em></h1><p className="sub">Connect your own model providers, orchestrate specialist agents, and keep control of your inference costs.</p></section>
    <section className="workspace panel"><div><label>WORKSPACE</label><input value={workspace} onChange={e => setWorkspace(e.target.value)} placeholder="workspace-id"/></div><span className="hint">Provider connections are scoped to this workspace.</span></section>
    <div className="columns">
      <section className="panel"><div className="sectionHead"><div><p className="eyebrow">01 / MODEL ACCESS</p><h2>Connect a provider</h2></div><span className="count">{connections.length} CONNECTED</span></div>
        <form onSubmit={connect} className="form"><label>PROVIDER<select value={provider} onChange={e => { const p = options.find(x => x.id === e.target.value)!; setProvider(p.id); setModel(p.model); setApiKey(""); }} >{options.map(x => <option value={x.id} key={x.id}>{x.label}</option>)}</select></label>
          <label>MODEL ID<input value={model} onChange={e => setModel(e.target.value)} required/></label>
          <label>API KEY<input type="password" value={apiKey} onChange={e => setApiKey(e.target.value)} placeholder={options.find(x => x.id === provider)?.placeholder} autoComplete="off" required={provider !== "ollama"}/></label>
          <label>API BASE URL <span className="optional">OPTIONAL</span><input value={apiBase} onChange={e => setApiBase(e.target.value)} placeholder={provider === "ollama" ? "http://localhost:11434" : "Provider default"}/></label>
          <button disabled={busy}>{busy ? "Working…" : "Validate & connect"}</button>
        </form>
        <div className="connections"><h3>Connected providers</h3>{connections.length === 0 ? <p className="empty">No providers connected yet.</p> : connections.map(c => <div className="connection" key={c.provider}><div><strong>{c.provider}</strong><small>{c.model}</small></div><button className="quiet" onClick={() => disconnect(c.provider)}>Disconnect</button></div>)}</div>
      </section>
      <section className="panel"><div className="sectionHead"><div><p className="eyebrow">02 / ORCHESTRATION</p><h2>Run an agent</h2></div><span className="live">● READY</span></div>
        <form onSubmit={run} className="form"><label>MODEL PROVIDER<select value={provider} onChange={e => setProvider(e.target.value)}>{connections.map(c => <option key={c.provider} value={c.provider}>{c.provider} · {c.model}</option>)}</select></label><label>YOUR TASK<textarea value={message} onChange={e => setMessage(e.target.value)} placeholder="Ask the agent to research, plan, explain or calculate…" rows={9} required/></label><button disabled={busy || !connections.some(c => c.provider === provider) || !message.trim()}>{busy ? "Running workflow…" : "Run agent →"}</button></form>
        {answer && <div className="answer"><h3>Agent response</h3><p>{answer}</p></div>}
      </section>
    </div>
    {notice && <div className="notice">{notice}</div>}
    <footer><span>KAIRO · EARLY DEVELOPER PREVIEW</span><span>Never use this preview for public multi-user deployment without authentication and workspace authorization.</span></footer>
  </main>;
}

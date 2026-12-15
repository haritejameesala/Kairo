"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

type Toolkit = {
  toolkit_slug: string;
  name: string;
  description: string;
  logo?: string | null;
  connection?: Record<string, unknown> | null;
  is_connected: boolean;
};

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function accessToken() {
  return typeof window === "undefined" ? "" : sessionStorage.getItem("kairo_access_token") || "";
}

export default function ConnectionsPage() {
  const [toolkits, setToolkits] = useState<Toolkit[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const api = useCallback(async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(API + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + accessToken(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = typeof data.detail === "string" ? data.detail : "Request failed";
      throw new Error(detail);
    }
    return data;
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await api("/v1/integrations/composio/toolkits");
      setToolkits(result.toolkits || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load integrations.");
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!accessToken()) {
      window.location.replace("/login");
      return;
    }
    void load();
    const params = new URLSearchParams(window.location.search);
    if (params.get("composio") === "connected") {
      setNotice("Returned from authorization. Refreshing connection status…");
      window.history.replaceState({}, "", "/connections");
    }
  }, [load]);

  async function connect(toolkit: Toolkit) {
    setBusy(toolkit.toolkit_slug);
    setError("");
    setNotice("");
    try {
      const result = await api("/v1/integrations/composio/connect", "POST", {
        toolkit_slug: toolkit.toolkit_slug,
      });
      if (!result.redirect_url) {
        throw new Error("Composio did not return an authorization URL.");
      }
      window.location.assign(result.redirect_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to start authorization.");
      setBusy("");
    }
  }

  const visible = useMemo(
    () =>
      toolkits.filter((toolkit) =>
        (toolkit.name + " " + toolkit.toolkit_slug + " " + toolkit.description)
          .toLowerCase()
          .includes(search.toLowerCase()),
      ),
    [toolkits, search],
  );

  return (
    <main className="integrations">
      <header className="topbar">
        <Link className="brand" href="/">kairo<span>.</span></Link>
        <Link className="back" href="/">← Back to workspace</Link>
      </header>

      <section className="intro">
        <small>YOUR CONNECTED WORKSPACE</small>
        <h1>Integrations</h1>
        <p>Connect the apps where your course materials and study notes live. Each connection belongs to your KAIRO account.</p>
      </section>

      {error && <p className="notice error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <section className="toolbar">
        <h2>Available apps</h2>
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search integrations…" />
      </section>

      {loading ? (
        <p className="empty">Loading integrations…</p>
      ) : (
        <div className="grid">
          {visible.map((toolkit) => (
            <article className="integration" key={toolkit.toolkit_slug}>
              <div className="app-icon">
                {toolkit.logo ? <Image src={toolkit.logo} alt="" width={25} height={25} unoptimized /> : toolkit.name.slice(0, 1).toUpperCase()}
              </div>
              <h3>{toolkit.name}</h3>
              <p>{toolkit.description || toolkit.toolkit_slug}</p>
              {toolkit.is_connected ? (
                <span className="connected">Connected</span>
              ) : (
                <button disabled={!!busy} onClick={() => void connect(toolkit)}>
                  {busy === toolkit.toolkit_slug ? "Opening…" : "Connect"}
                </button>
              )}
            </article>
          ))}
          {visible.length === 0 && <p className="empty">No matching integrations.</p>}
        </div>
      )}

      <p className="footnote">Powered by Composio. KAIRO stores a session reference for your account; OAuth credentials remain managed by Composio.</p>

      <style jsx>{`
        .integrations{max-width:1080px;margin:0 auto;padding:34px 26px 70px;color:#202823;font-family:Arial,sans-serif}
        .topbar{display:flex;align-items:center;justify-content:space-between;padding-bottom:22px;border-bottom:1px solid #e7ece7}
        .brand{font-size:24px;font-weight:800;text-decoration:none;color:#202823;letter-spacing:-1px}.brand span{color:#51a56e}
        .back{font-size:13px;color:#68766d;text-decoration:none}
        .intro{padding:42px 0 28px}.intro small{font-size:10px;letter-spacing:1.5px;color:#71907b;font-weight:700}.intro h1{font-size:36px;letter-spacing:-1.4px;margin:10px 0}.intro p{max-width:650px;color:#7d8980;font-size:14px;line-height:1.65}
        .toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:20px 0}.toolbar h2{font-size:18px}.toolbar input{border:1px solid #dfe6df;border-radius:9px;padding:11px 13px;min-width:240px}
        .grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.integration{border:1px solid #e4eae4;border-radius:14px;background:#fff;padding:18px;min-height:210px;display:flex;flex-direction:column;align-items:flex-start}
        .app-icon{width:38px;height:38px;display:grid;place-items:center;border-radius:11px;background:#e6f5e9;color:#245a3d;font-weight:800}.app-icon img{width:25px;height:25px;object-fit:contain}
        .integration h3{font-size:14px;margin:14px 0 6px}.integration p{font-size:11px;line-height:1.5;color:#849087;flex:1}
        .integration button{border:0;border-radius:8px;background:#245a3d;color:white;padding:10px 15px;font-size:11px;font-weight:700}.integration button:disabled{opacity:.55}
        .connected{font-size:11px;color:#287449;font-weight:700;padding:9px 0}
        .notice{background:#eaf5ec;color:#285c3b;border-radius:9px;padding:12px 14px;font-size:12px}.notice.error{background:#fff0ee;color:#a33f37}
        .empty,.footnote{font-size:12px;color:#89948c;line-height:1.6}.footnote{margin-top:34px}
        @media(max-width:760px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}.toolbar{align-items:flex-start;flex-direction:column}}
        @media(max-width:520px){.integrations{padding:23px 16px}.grid{grid-template-columns:1fr}.toolbar input{width:100%;min-width:0}}
      `}</style>
    </main>
  );
}

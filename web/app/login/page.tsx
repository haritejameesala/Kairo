"use client";

import Script from "next/script";
import Link from "next/link";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { useAiSession } from "@/lib/ai-session";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (options: { client_id: string; callback: (response: { credential: string }) => void }) => void;
          renderButton: (element: HTMLElement, options: Record<string, string>) => void;
        };
      };
    };
  }
}

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "";

type Mode = "password" | "code" | "register" | "reset";

export default function LoginPage() {
  const { setApiKey } = useAiSession();
  const [mode, setMode] = useState<Mode>("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function request(path: string, body: unknown) {
    const response = await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Something went wrong. Please try again.");
    return data;
  }

  const finish = useCallback((session: { access_token: string; user: { name: string; email: string } }) => {
    setApiKey("");
    sessionStorage.setItem("kairo_access_token", session.access_token);
    sessionStorage.setItem("kairo_user", JSON.stringify(session.user));
    window.location.href = "/";
  }, [setApiKey]);

  async function sendCode() {
    setBusy(true); setError(""); setMessage("");
    try {
      await request(mode === "reset" ? "/v1/auth/email/reset-code" : "/v1/auth/email/send-code", { email });
      setCodeSent(true);
      setMessage("Verification code sent. Check your inbox.");
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to send code."); }
    finally { setBusy(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      if (mode === "password") {
        finish(await request("/v1/auth/email/password", { email, password }));
      } else {
        if (!codeSent) {
          await sendCode();
          return;
        }
        if (mode === "reset") {
          await request("/v1/auth/email/reset-password", { email, code, new_password: password });
          setMode("password");
          setPassword("");
          setCode("");
          setCodeSent(false);
          setMessage("Password updated. Sign in with your new password.");
          return;
        }
        const payload: Record<string, string> = { email, code };
        if (mode === "register") {
          payload.name = name;
          if (password) payload.password = password;
        }
        finish(await request("/v1/auth/email/verify", payload));
      }
    } catch (e) { setError(e instanceof Error ? e.message : "Authentication failed."); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    const mount = document.getElementById("google-signin");
    if (!mount || !window.google || !GOOGLE_CLIENT_ID) return;
    mount.innerHTML = "";
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: async ({ credential }) => {
        setBusy(true); setError("");
        try { finish(await request("/v1/auth/google", { credential })); }
        catch (e) { setError(e instanceof Error ? e.message : "Google sign-in failed."); }
        finally { setBusy(false); }
      },
    });
    window.google.accounts.id.renderButton(mount, { theme: "outline", size: "large", shape: "rectangular", text: "continue_with", width: "320" });
  }, [finish]);

  function choose(next: Mode) {
    setMode(next); setCodeSent(false); setCode(""); setError(""); setMessage("");
  }

  return (
    <main className="auth-page">
      <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onLoad={() => {
        const mount = document.getElementById("google-signin");
        if (!mount || !window.google || !GOOGLE_CLIENT_ID) return;
        window.google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: async ({ credential }) => {
          setBusy(true); setError("");
          try { finish(await request("/v1/auth/google", { credential })); }
          catch (e) { setError(e instanceof Error ? e.message : "Google sign-in failed."); }
          finally { setBusy(false); }
        }});
        window.google.accounts.id.renderButton(mount, { theme: "outline", size: "large", shape: "rectangular", text: "continue_with", width: "320" });
      }} />
      <section className="auth-card">
        <Link className="auth-brand" href="/"><span className="auth-mark">k</span><span>kairo<span>.</span></span></Link>
        <div className="auth-heading">
          <small>YOUR EXAM, UNDERSTOOD.</small>
          <h1>{mode === "register" ? "Create your account" : "Welcome back."}</h1>
          <p>One workspace for your courses, materials and exam preparation.</p>
        </div>
        <div className="google-area">
          <div id="google-signin" />
          {!GOOGLE_CLIENT_ID && <p className="setup-hint">Google sign-in will appear after the Google OAuth client ID is configured.</p>}
        </div>
        <div className="auth-divider"><span>OR CONTINUE WITH EMAIL</span></div>
        <div className="auth-tabs">
          <button className={mode === "password" ? "selected" : ""} onClick={() => choose("password")}>Password</button>
          <button className={mode === "code" ? "selected" : ""} onClick={() => choose("code")}>Email code</button>
          <button className={mode === "register" ? "selected" : ""} onClick={() => choose("register")}>Sign up</button>
        </div>
        <form className="auth-form" onSubmit={submit}>
          {mode === "register" && <label>YOUR NAME<input value={name} onChange={e => setName(e.target.value)} placeholder="Full name" autoComplete="name" required /></label>}
          <label>EMAIL ADDRESS<input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" required /></label>
          {mode === "password" && <label>PASSWORD<input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Your password" autoComplete="current-password" required /></label>}
          {(mode === "register" || mode === "reset") && <label>{mode === "reset" ? "NEW PASSWORD" : "PASSWORD"} <span className="optional">{mode === "register" ? "(optional for passwordless sign-in)" : ""}</span><input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="At least 10 characters" autoComplete="new-password" minLength={10} required={mode === "reset"} /></label>}
          {mode !== "password" && codeSent && <label>6-DIGIT VERIFICATION CODE<input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" pattern="[0-9]{6}" placeholder="000000" required /></label>}
          {error && <p className="auth-error">{error}</p>}
          {message && <p className="auth-message">{message}</p>}
          {mode !== "password" && codeSent ? <button className="auth-submit" disabled={busy || code.length !== 6}>{busy ? "Please wait…" : "Verify email and continue"}</button> :
            <button className="auth-submit" disabled={busy || (mode === "password" && !password)}>{busy ? "Please wait…" : mode === "password" ? "Sign in" : "Send verification code"}</button>}
          {mode !== "password" && codeSent && <button type="button" className="resend" disabled={busy} onClick={sendCode}>Resend code</button>}
          {mode === "password" && <button type="button" className="resend" onClick={() => choose("reset")}>Forgot password?</button>}
          {mode === "reset" && <button type="button" className="resend" onClick={() => choose("password")}>Back to sign in</button>}
        </form>
        <p className="auth-foot">By continuing, you agree to use KAIRO responsibly. Any valid email domain is supported.</p>
      </section>
      <p className="auth-bottom">KAIRO · AI EXAM INTELLIGENCE</p>
      <style jsx global>{`
        .auth-page{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:40px 18px;background:#f5f7f4;color:#202823;font-family:Arial,sans-serif;position:relative}
        .auth-card{width:100%;max-width:460px;background:#fff;border:1px solid #e5ebe5;border-radius:22px;padding:34px 38px;box-shadow:0 18px 60px #1b39200d}
        .auth-brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:#202823;font-size:24px;font-weight:800;letter-spacing:-1px}
        .auth-brand>span:last-child>span{color:#51a56e}.auth-mark{width:38px;height:38px;display:grid;place-items:center;background:#d9f5df;color:#245a3d;border-radius:12px;font-size:26px}
        .auth-heading{margin:34px 0 22px}.auth-heading small{font-size:10px;letter-spacing:1.5px;color:#789080;font-weight:700}.auth-heading h1{font-size:29px;letter-spacing:-1.2px;margin:9px 0}.auth-heading p{font-size:13px;line-height:1.6;color:#7e8981;margin:0}
        .google-area{min-height:42px;display:flex;justify-content:center;align-items:center}.setup-hint{font-size:11px;color:#8a948c;text-align:center}
        .auth-divider{display:flex;align-items:center;gap:12px;color:#929b94;font-size:9px;letter-spacing:1px;margin:23px 0}.auth-divider:before,.auth-divider:after{content:"";height:1px;background:#e8ece8;flex:1}
        .auth-tabs{display:grid;grid-template-columns:repeat(3,1fr);padding:4px;background:#f4f6f3;border-radius:10px;gap:3px}.auth-tabs button{border:0;background:transparent;border-radius:7px;padding:10px 3px;color:#78847b;font-size:12px}.auth-tabs button.selected{background:#fff;color:#245a3d;font-weight:700;box-shadow:0 1px 4px #0000000c}
        .auth-form{display:grid;gap:15px;margin-top:20px}.auth-form label{display:grid;gap:7px;font-size:9px;letter-spacing:1px;color:#69756d;font-weight:700}.auth-form input{width:100%;border:1px solid #dfe6df;border-radius:9px;padding:13px 12px;font-size:13px;outline:none;letter-spacing:0}.auth-form input:focus{border-color:#69a77b;box-shadow:0 0 0 3px #e8f5eb}.auth-form input::placeholder{color:#a5ada7}
        .optional{letter-spacing:0;text-transform:none;font-weight:400}.auth-submit{border:0;border-radius:9px;padding:14px;background:#245a3d;color:#fff;font-weight:700;font-size:13px;margin-top:3px}.auth-submit:disabled{opacity:.55;cursor:not-allowed}.resend{border:0;background:transparent;color:#245a3d;font-size:12px;padding:4px}
        .auth-error,.auth-message{font-size:12px;margin:0;line-height:1.4}.auth-error{color:#b33b36}.auth-message{color:#267144}.auth-foot{text-align:center;font-size:10px;line-height:1.6;color:#929b94;margin:22px 0 0}.auth-bottom{position:absolute;bottom:17px;font-size:9px;letter-spacing:1.5px;color:#9ba49d}
        @media(max-width:520px){.auth-card{padding:28px 22px}.auth-heading h1{font-size:25px}}
      `}</style>
    </main>
  );
}

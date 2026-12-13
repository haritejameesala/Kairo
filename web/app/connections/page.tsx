"use client";
import { useEffect, useState } from "react";

type Toolkit = {toolkit_slug:string;connection_required:boolean;connection_mode:string;auth_type:string;supported_auth_schemes:string[];required_credentials:string[];display_name?:string};
type Connection = {id:number;toolkit_slug:string;connected_account_id:string;status:string;auth_type:string};

const API=process.env.NEXT_PUBLIC_API_URL||"http://localhost:8000";
function token(){return typeof window!=="undefined"?sessionStorage.getItem("kairo_access_token")||"":"";}

export default function ConnectionsPage(){
 const [toolkits,setToolkits]=useState<Toolkit[]>([]);
 const [connections,setConnections]=useState<Connection[]>([]);
 const [loading,setLoading]=useState(true),[busy,setBusy]=useState(""),[search,setSearch]=useState(""),[error,setError]=useState(""),[message,setMessage]=useState("");
 useEffect(()=>{if(!token()){window.location.replace("/login");return;} void load();},[]);
 async function api(path:string,method="GET",body?:unknown){
  const r=await fetch(API+path,{method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token()},body:body?JSON.stringify(body):undefined});
  const data=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(data.detail||"Request failed");
  return data;
 }
 async function load(){
  setLoading(true);setError("");
  try{const [t,c]=await Promise.all([api("/v1/integrations/composio/toolkits"),api("/v1/integrations/composio/connections")]);setToolkits(t);setConnections(c.connections||[]);}
  catch(e){setError(e instanceof Error?e.message:"Could not load integrations.");}
  finally{setLoading(false);}
 }
 async function connect(t:Toolkit){
  setBusy(t.toolkit_slug);setError("");setMessage("");
  try{
   if(t.auth_type==="oauth2"){
    const r=await api("/v1/integrations/composio/oauth","POST",{toolkit_slug:t.toolkit_slug});
    if(r.redirect_url){window.location.assign(r.redirect_url);return;}
    setMessage("Existing connection found. Refreshing status.");await load();
   }else{
    let credentials:Record<string,string>|undefined;
    if(t.auth_type!=="native_no_auth"){
     const value=window.prompt("Enter the required API credential for "+(t.display_name||t.toolkit_slug));
     if(!value)return;
     credentials={api_key:value};
    }
    await api("/v1/integrations/composio/connect","POST",{toolkit_slug:t.toolkit_slug,credentials});
    setMessage("Connection request completed.");await load();
   }
  }catch(e){setError(e instanceof Error?e.message:"Could not connect toolkit.");}
  finally{setBusy("");}
 }
 async function disconnect(c:Connection){
  if(!window.confirm("Remove the KAIRO connection for "+c.toolkit_slug+"?"))return;
  setBusy(c.toolkit_slug);setError("");
  try{await api("/v1/integrations/composio/connections/"+c.id,"DELETE");await load();}
  catch(e){setError(e instanceof Error?e.message:"Could not remove connection.");}
  finally{setBusy("");}
 }
 const connected=new Set(connections.map(c=>c.toolkit_slug));
 const visible=toolkits.filter(t=>(t.display_name||t.toolkit_slug).toLowerCase().includes(search.toLowerCase())||t.toolkit_slug.includes(search.toLowerCase()));
 return <main className="integrations">
  <header className="integrations-head"><a href="/" className="brand">kairo<span>.</span></a><a href="/" className="back">← Back to workspace</a></header>
  <section className="integrations-intro"><small>YOUR CONNECTED WORKSPACE</small><h1>Integrations</h1><p>Connect the apps and tools you use. KAIRO keeps each connection isolated to your student account.</p></section>
  <section className="integration-stats"><div><b>{toolkits.length}</b><span>AVAILABLE TOOLKITS</span></div><div><b>{connections.length}</b><span>YOUR CONNECTIONS</span></div><div><b>{connections.filter(c=>c.status.toUpperCase()==="ACTIVE").length}</b><span>ACTIVE CONNECTIONS</span></div></section>
  {error&&<p className="notice error">{error}</p>}{message&&<p className="notice">{message}</p>}
  <div className="integration-toolbar"><h2>Discover integrations</h2><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search available apps…"/></div>
  {loading?<p className="empty">Loading toolkit catalogue…</p>:<div className="integration-grid">{visible.map(t=><article className="integration-card" key={t.toolkit_slug}><div className="integration-icon">{(t.display_name||t.toolkit_slug).slice(0,1).toUpperCase()}</div><div className="integration-name"><b>{t.display_name||t.toolkit_slug}</b><small>{t.toolkit_slug} · {t.auth_type.replaceAll("_"," ")}</small></div><p>{t.auth_type==="oauth2"?"Connect securely using OAuth.":t.auth_type==="native_no_auth"?"Available without a third-party credential.":"Requires a credential for this toolkit."}</p>{connected.has(t.toolkit_slug)?<span className="connected">Connected</span>:<button disabled={!!busy} onClick={()=>void connect(t)}>{busy===t.toolkit_slug?"Connecting…":"Connect"}</button>}</article>)}</div>}
  <section className="current-connections"><h2>Your connections</h2>{connections.length===0?<p className="empty">No connected apps yet. Connect Google Drive to import your course materials.</p>:connections.map(c=><div className="connection-row" key={c.id}><div><b>{c.toolkit_slug}</b><small>{c.auth_type} · {c.connected_account_id}</small></div><span>{c.status}</span><button disabled={!!busy} onClick={()=>void disconnect(c)}>Disconnect</button></div>)}</section>
  <p className="fine-print">Connections are managed through Composio. KAIRO never sends the Composio server API key to your browser.</p>
  <style jsx>{`
   .integrations{max-width:1060px;margin:0 auto;padding:36px 28px 70px;color:#202823;font-family:Arial,sans-serif}.integrations-head{display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e6ebe6;padding-bottom:22px}.brand{font-size:23px;font-weight:800;text-decoration:none;color:#202823}.brand span{color:#51a56e}.back{font-size:13px;color:#647368;text-decoration:none}.integrations-intro{padding:42px 0 25px}.integrations-intro small{font-size:10px;letter-spacing:1.5px;color:#71907b;font-weight:bold}.integrations-intro h1{font-size:36px;letter-spacing:-1.5px;margin:10px 0}.integrations-intro p{color:#7d8980;max-width:600px;line-height:1.6;font-size:14px}.integration-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin:14px 0 42px}.integration-stats div{background:#fff;border:1px solid #e6ebe6;border-radius:13px;padding:18px}.integration-stats b{display:block;font-size:25px}.integration-stats span{font-size:9px;letter-spacing:1px;color:#829087}.integration-toolbar{display:flex;justify-content:space-between;align-items:center;gap:15px;margin-bottom:16px}.integration-toolbar h2,.current-connections h2{font-size:18px}.integration-toolbar input{border:1px solid #e0e7e0;border-radius:9px;padding:11px 13px;min-width:230px}.integration-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:13px}.integration-card{background:white;border:1px solid #e5eae5;border-radius:14px;padding:17px;min-height:184px;position:relative}.integration-icon{width:36px;height:36px;border-radius:10px;background:#e6f5e9;color:#245a3d;display:grid;place-items:center;font-weight:800}.integration-name{margin-top:13px}.integration-name b{display:block;font-size:14px}.integration-name small,.connection-row small{display:block;color:#89948c;font-size:10px;margin-top:5px}.integration-card p{font-size:11px;color:#7c8880;min-height:30px;line-height:1.5}.integration-card button,.connection-row button{border:0;border-radius:7px;background:#245a3d;color:#fff;padding:9px 14px;font-size:11px;font-weight:bold}.integration-card button:disabled{opacity:.55}.connected{font-size:11px;color:#287449;font-weight:bold}.current-connections{margin-top:48px}.connection-row{display:flex;align-items:center;gap:20px;padding:15px;border:1px solid #e5eae5;background:white;border-radius:10px;margin:9px 0}.connection-row div{flex:1}.connection-row>span{font-size:11px;color:#287449}.connection-row button{background:#f4e9e8;color:#a34d46}.empty,.fine-print{font-size:12px;color:#8a958d;line-height:1.6}.notice{background:#eaf5ec;border-radius:9px;padding:12px 14px;font-size:12px;color:#285c3b}.notice.error{background:#fff0ee;color:#a33f37}.fine-print{margin-top:35px}@media(max-width:760px){.integration-grid{grid-template-columns:repeat(2,1fr)}.integration-toolbar{align-items:flex-start;flex-direction:column}.integration-stats span{font-size:8px}}@media(max-width:500px){.integration-grid{grid-template-columns:1fr}.integrations{padding:23px 16px}.integration-stats{gap:7px}.integration-stats div{padding:12px}.integration-stats b{font-size:20px}}
  `}</style>
 </main>;
}

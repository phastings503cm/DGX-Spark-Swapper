"use strict";

/* Theme (same list as Spark Swapper's; kept in this browser only) */
const THEMES = [
  { id: "evergreen", name: "Evergreen" },
  { id: "evergreen-light", name: "Evergreen light" },
  { id: "evergreen-dark", name: "Evergreen dark" },
  { id: "phosphor", name: "Phosphor" },
  { id: "neon", name: "Neon" },
  { id: "mono", name: "Mono" },
  { id: "ice", name: "Ice" },
];
function stored(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch (_) { /* this visit only */ } }
function applyTheme(id) { document.documentElement.dataset.theme = (THEMES.find((t) => t.id === id) || THEMES[0]).id; }
applyTheme(stored("swapper.theme"));

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

async function api(path, body) {
  const opts = body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Duo": "1" },
    body: JSON.stringify(body),
  };
  const r = await fetch(path, { credentials: "same-origin", ...opts });
  let data = {};
  try { data = await r.json(); } catch (_) { /* empty */ }
  if (!r.ok) {
    const e = new Error(data.error || `Request failed (${r.status})`);
    e.status = r.status;
    e.data = data;
    throw e;
  }
  return data;
}

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._h);
  toast._h = setTimeout(() => t.classList.remove("show"), 2600);
}

async function copyText(value) {
  try { await navigator.clipboard.writeText(value); toast("Copied"); }
  catch (_) { toast("Couldn't copy — select the text instead"); }
}

const fmtCtx = (n) => {
  if (!n) return "?";
  if (n < 1e6) return `${Math.round(n / 1000)}K`;
  const mib = n / 1048576;
  return Math.abs(mib - Math.round(mib)) < 0.06 ? `${Math.round(mib)}M` : `${+(n / 1e6).toFixed(2)}M`;
};
const fmtDur = (s) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), r = s % 60;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return m ? `${m}m ${String(r).padStart(2, "0")}s` : `${r}s`;
};
const fmtWhen = (t) => {
  if (!t) return "never";
  const d = new Date(t * 1000), ago = (Date.now() - d) / 1000;
  if (ago < 90) return "just now";
  if (ago < 3600) return `${Math.round(ago / 60)} min ago`;
  if (ago < 86400) return `${Math.round(ago / 3600)} h ago`;
  return d.toLocaleDateString([], { year: "numeric", month: "short", day: "numeric" });
};

let me = null;
let session = {};
let status = null;
let pollTimer = null;
let activeTab = "models";
let lastLogLen = -1;
let lastInstallLogLen = -1;
let connectInfo = null;

/* ───────────── gate ───────────── */
let setupMode = false;

async function boot() {
  $("boot-note").hidden = true;
  let s;
  try { s = await api("/api/session"); } catch (e) { showGateError(e.message); return; }
  session = s;
  if (s.user) { me = { username: s.user, role: s.role }; return showDash(); }
  setupMode = s.setup_needed;
  $("gate").hidden = false;
  $("dash").hidden = true;
  $("gate-title").textContent = setupMode ? "Welcome to Spark Duo" : "Spark Duo";
  $("gate-sub").textContent = setupMode
    ? "Create the admin login for this pair of Sparks. This happens once — this account can add other users later."
    : "Sign in to switch models on your two DGX Sparks.";
  $("gate-pass2-wrap").hidden = !setupMode;
  $("gate-pass").autocomplete = setupMode ? "new-password" : "current-password";
  $("gate-btn").textContent = setupMode ? "Create admin login" : "Sign in";
  $("gate-ver").textContent = s.version ? `Version ${s.version}` : "";
  $("gate-ver").hidden = !s.version;
  $("gate-user").focus();
}

function showGateError(msg) { $("gate").hidden = false; $("gate-err").textContent = msg; }

$("gate-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  $("gate-err").textContent = "";
  const username = $("gate-user").value.trim();
  const password = $("gate-pass").value;
  if (setupMode && password !== $("gate-pass2").value) {
    $("gate-err").textContent = "The two passwords don't match.";
    return;
  }
  $("gate-btn").disabled = true;
  try {
    const r = await api(setupMode ? "/api/setup" : "/api/login", { username, password });
    me = { username, role: r.role || (setupMode ? "admin" : "user") };
    $("gate-pass").value = $("gate-pass2").value = "";
    showDash();
  } catch (e) {
    $("gate-err").textContent = e.message;
    if (e.status === 409) setTimeout(boot, 800);
  } finally {
    $("gate-btn").disabled = false;
  }
});

function showDash() {
  $("gate").hidden = true;
  $("dash").hidden = false;
  const admin = me.role === "admin";
  $("who").textContent = `${me.username}${admin ? " · admin" : ""}`;
  $("tab-users").hidden = !admin;
  $("ver").textContent = ["Spark Duo", session.version ? `Version ${session.version}` : "", session.hostname].filter(Boolean).join(" · ");
  switchTab("models");
}

/* ───────────── tabs ───────────── */
const TABS = ["models", "connect", "users"];
function switchTab(name) {
  activeTab = name;
  for (const t of document.querySelectorAll(".tab")) {
    const on = t.dataset.tab === name;
    t.classList.toggle("on", on);
    if (on) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  }
  for (const tab of TABS) $(`pane-${tab}`).hidden = name !== tab;
  history.replaceState(null, "", `#${name}`);
  if (name === "models") poll(); else stopPoll();
  if (name === "connect") loadConnect();
  if (name === "users" && me && me.role === "admin") loadUsers();
}
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));

$("btn-logout").addEventListener("click", async () => {
  try { await api("/api/logout", {}); } catch (_) { /* ignore */ }
  me = null; status = null;
  $("dash").hidden = true;
  boot();
});

/* ───────────── models tab ───────────── */
function stopPoll() { clearTimeout(pollTimer); pollTimer = null; }

async function poll() {
  if (activeTab !== "models") { stopPoll(); return; }
  clearTimeout(pollTimer);
  try {
    status = await api("/api/status");
    render();
  } catch (e) {
    if (e.status === 401) return boot();
    $("now-title").textContent = "Can't reach the pair";
    $("now-sub").textContent = e.message;
    $("now-dot").className = "pulse bad";
  }
  const busy = status && (status.busy || status.loading || status.install_busy);
  pollTimer = setTimeout(poll, busy ? 1500 : 5000);
}

function nodeCard(n, role) {
  const cls = `node${n.ok ? "" : " down"}`;
  const box = el("div", cls);
  const head = el("div", "node-head");
  head.append(el("span", `pulse ${n.ok ? (n.containers && n.containers.length ? "ok" : "") : "bad"}`),
    el("span", "", n.host), el("span", "node-role", role));
  box.append(head);
  box.append(el("div", "node-meta", `${n.addr || n.link_ip}${n.link_ip ? ` · link ${n.link_ip}` : ""}`));
  if (!n.ok) {
    box.append(el("div", "node-meta", "not reachable over ssh"));
  } else {
    const mem = n.mem_available_gib != null ? `${Math.round(n.mem_available_gib)} GiB free` : "memory ?";
    const run = n.containers && n.containers.length ? `running ${n.containers.join(", ")}` : "no pair container";
    box.append(el("div", "node-meta", `${mem} · ${run}`));
    const oc = el("div", "node-meta");
    oc.append("OpenClaw → ");
    oc.append(el("span", n.openclaw_primary ? "" : "muted", n.openclaw_primary || "not set"));
    box.append(oc);
  }
  return box;
}

function render() {
  const s = status;
  if (!s) return;
  const models = Object.values(s.models).sort((a, b) => a.order - b.order);
  const job = s.job;
  const running = job && job.state === "running";
  const installing = s.install_job && s.install_job.state === "running" ? s.install_job : null;

  const dot = $("now-dot");
  if (running) {
    dot.className = "pulse busy";
    $("now-eyebrow").textContent = "Switching";
    $("now-title").textContent = `Moving the pair to ${(s.models[job.target] || {}).title || job.target}`;
    $("now-sub").textContent = "Stopping both Sparks, waiting for memory, loading both ranks. You can close this page.";
  } else if (s.active) {
    const m = s.models[s.active];
    dot.className = "pulse ok";
    $("now-eyebrow").textContent = "Now serving on both Sparks";
    $("now-title").textContent = m.title;
    const parts = [`${fmtCtx(m.context)} context`, m.served_id, m.vision ? "reads images" : null];
    if (m.perf && m.perf.decode) parts.push(`${m.perf.decode} tok/s (recipe)`);
    $("now-sub").textContent = parts.filter(Boolean).join(" · ");
  } else if (s.loading) {
    dot.className = "pulse busy";
    $("now-eyebrow").textContent = "Starting up";
    $("now-title").textContent = (s.models[s.loading] || {}).title || s.loading;
    $("now-sub").textContent = "Loading weights on both Sparks…";
  } else {
    dot.className = "pulse";
    $("now-eyebrow").textContent = "Idle";
    $("now-title").textContent = "No model is running on the pair";
    $("now-sub").textContent = models.some((m) => m.installed) ? "Pick one below to start it." : "Install a model below to get started.";
  }
  $("btn-stop").hidden = !(!running && (s.active || s.loading));

  const pair = $("pair");
  pair.replaceChildren(nodeCard(s.nodes.head, "head"), nodeCard(s.nodes.worker, "worker"));

  const cards = $("cards");
  cards.replaceChildren();
  for (const m of models) cards.append(modelCard(m, s, running, installing));
  renderJob($("progress"), job, {
    title: $("progress-title"), time: $("progress-time"), steps: $("steps"), note: $("progress-note"),
    log: $("log"), logWrap: $("log-wrap"),
  });
  const cancel = $("progress-cancel");
  cancel.hidden = !running;
  cancel.disabled = !!(job && job.cancel_requested);
  cancel.textContent = job && job.cancel_requested ? "Cancelling…" : "Cancel";
  renderJob($("minstall"), s.install_job || null, {
    title: $("minstall-title"), time: $("minstall-time"), steps: $("minstall-steps"), note: $("minstall-note"),
    log: $("minstall-log"), logWrap: $("minstall-log-wrap"),
  });
}

function modelCard(m, s, running, installing) {
  const card = el("article", `card${m.healthy ? " active" : m.running ? " loading" : ""}${m.experimental ? " experimental" : ""}`);
  const head = el("div", "head");
  head.append(el("h3", "", m.title));
  if (m.healthy) head.append(el("span", "tag", "serving"));
  else if (m.running) head.append(el("span", "tag", "starting"));
  else if (!m.installed) head.append(el("span", "tag old", "not installed"));
  else if (m.experimental) head.append(el("span", "tag", "experimental"));
  card.append(head);
  card.append(el("div", "engine", m.engine));
  if (m.tagline) card.append(el("p", "why", m.tagline));

  const facts = el("div", "facts");
  facts.append(el("span", "chip speed", `${fmtCtx(m.context)} context`));
  if (m.vision) facts.append(el("span", "chip", "vision"));
  if (m.perf) {
    if (m.perf.decode) facts.append(el("span", "chip", `${m.perf.decode} tok/s`));
    if (m.perf.concurrency) facts.append(el("span", "chip", `×${m.perf.concurrency} at once`));
    if (m.perf.prefill) facts.append(el("span", "chip", `prefill ${Math.round(m.perf.prefill)} tok/s`));
  }
  if (m.measured && m.measured.at) facts.append(el("span", "chip measured", `verified ${fmtWhen(m.measured.at)}`));
  card.append(facts);

  if (m.notes && m.notes.length) {
    const ul = el("ul", "notes");
    for (const n of m.notes) ul.append(el("li", "", n));
    card.append(ul);
  }
  if (!m.installed && m.install_detail) card.append(el("p", "why", `Needs: ${m.install_detail}`));

  const row = el("div", "btn-row");
  if (m.healthy) {
    const b = el("button", "btn ghost small", "Serving now");
    b.disabled = true;
    row.append(b);
  } else {
    const b = el("button", "btn primary", running || installing ? "Switch to this" : "Switch to this");
    b.disabled = !m.installed || running || installing;
    if (!m.installed) b.title = "Install this model first";
    b.addEventListener("click", () => startSwap(m));
    row.append(b);
  }
  row.append(el("span", "spacer"));
  const ib = el("button", "btn ghost small", m.installed ? "Re-install / prepare" : "Install");
  ib.disabled = !!(running || installing);
  if (!me || me.role !== "admin") { ib.hidden = true; }
  ib.addEventListener("click", () => startInstall(m));
  row.append(ib);
  if (m.repo) {
    const a = el("a", "btn ghost small", "Recipe");
    a.href = `https://github.com/${m.repo}`;
    a.target = "_blank"; a.rel = "noopener";
    row.append(a);
  }
  card.append(row);
  return card;
}

async function startSwap(m) {
  try {
    const r = await api("/api/swap", { target: m.key });
    toast(`Switching the pair to ${m.title}…`);
    if (status) { status.job = r.job; }
    lastLogLen = -1;
    render();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 800);
  } catch (e) {
    if (e.data && e.data.not_installed) toast("Not installed yet — press Install first");
    else toast(e.message);
  }
}

async function startInstall(m) {
  try {
    const r = await api("/api/install", { key: m.key });
    toast(`Installing ${m.title} on the pair…`);
    if (status) { status.install_job = r.job; }
    lastInstallLogLen = -1;
    render();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 800);
  } catch (e) { toast(e.message); }
}

function renderJob(panel, job, refs) {
  if (!job) { panel.hidden = true; return; }
  panel.hidden = false;
  const running = job.state === "running";
  const installing = String(job.target || "").startsWith("install:");
  refs.title.textContent = installing
    ? (job.state === "done" ? "Installed" : job.state === "failed" ? "Install failed" : "Installing")
    : (job.state === "done" ? "Switched" : job.state === "failed" ? "That didn't work" : "Switching");
  const end = job.finished || Date.now() / 1000;
  refs.time.textContent = `${fmtDur(end - job.started)}${running ? " and counting…" : ""}`;
  refs.steps.replaceChildren();
  for (const st of job.steps) {
    const li = el("li", st.state);
    li.append(el("span", "ic"));
    const box = el("div");
    box.append(el("div", "", st.label));
    if (st.detail) box.append(el("div", "d", st.detail));
    li.append(box);
    if (st.finished && st.started) li.append(el("span", "t", fmtDur(st.finished - st.started)));
    refs.steps.append(li);
  }
  if (job.note) { refs.note.hidden = false; refs.note.textContent = job.note; refs.note.className = job.state === "failed" ? "note bad" : "note"; }
  else refs.note.hidden = true;
  if (!job.log || !job.log.length) return;
  const lines = job.log.map((l) => l.m).join("\n");
  if (refs.log.textContent !== lines) refs.log.textContent = lines;
  refs.log.scrollTop = refs.log.scrollHeight;
}

$("btn-stop").addEventListener("click", async () => {
  if (!confirm("Stop the model on both Sparks? The pair stays idle until you switch to a model.")) return;
  try {
    const r = await api("/api/stop", {});
    toast(`Stopped ${r.stopped}`);
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, 800);
  } catch (e) { toast(e.message); }
});

$("progress-cancel").addEventListener("click", async () => {
  try { await api("/api/swap/cancel", {}); toast("Cancelling…"); }
  catch (e) { toast(e.message); }
});

/* ───────────── connect tab ───────────── */
async function loadConnect() {
  try { connectInfo = await api("/api/connect"); } catch (e) { return; }
  const c = connectInfo;
  const rows = $("api-rows");
  rows.replaceChildren();
  const add = (label, value) => {
    const dt = el("dt", "", label);
    const dd = el("dd");
    const code = el("code", "", value);
    const btn = el("button", "link", "Copy");
    btn.addEventListener("click", () => copyText(value));
    dd.append(code, " ", btn);
    return [dt, dd];
  };
  const dl = el("dl", "kv");
  dl.append(...add("Base URL (LAN)", c.base_url), ...add("Base URL (link)", c.base_url_link),
    ...add("Model ID", c.model || "(nothing serving)"), ...add("Context", c.context ? fmtCtx(c.context) : "—"),
    ...add("Chat completions", c.chat_url));
  rows.append(dl);

  const oc = $("oc-rows");
  oc.replaceChildren();
  const odl = el("dl", "kv");
  const ocAdd = (label, value) => {
    const dd = el("dd"); dd.append(el("code", "", value));
    return [el("dt", "", label), dd];
  };
  odl.append(...ocAdd("Head OpenClaw primary", c.openclaw_head.primary || "(not set)"),
    ...ocAdd("Head config", c.openclaw_head.config),
    ...ocAdd("Worker OpenClaw primary", c.openclaw_worker.primary || "(not set)"),
    ...ocAdd("Worker config", c.openclaw_worker.config),
    ...ocAdd("Head provider base URL", c.openclaw_head.base_url),
    ...ocAdd("Worker provider base URL", c.openclaw_worker.base_url));
  oc.append(odl);
}

$("btn-test").addEventListener("click", async () => {
  const p = $("test-result");
  p.hidden = false; p.className = "note slim"; p.textContent = "Testing…";
  try {
    const r = await api("/api/connect/test");
    if (r.ok) { p.className = "note slim"; p.textContent = `Answered: ${(r.served || []).join(", ")}`; }
    else { p.className = "note slim bad"; p.textContent = r.error || "No answer"; }
  } catch (e) { p.className = "note slim bad"; p.textContent = e.message; }
});

/* ───────────── users tab ───────────── */
async function loadUsers() {
  const tbody = $("users-body");
  let d;
  try { d = await api("/api/users"); } catch (e) { toast(e.message); return; }
  tbody.replaceChildren();
  for (const u of d.users) {
    const tr = el("tr");
    tr.append(el("td", "", u.username), el("td", "", u.role + (u.username === me.username ? " (you)" : "")),
      el("td", "", fmtWhen(u.created)), el("td", "", fmtWhen(u.last_login)));
    const td = el("td");
    const reset = el("button", "btn ghost small", "Reset password");
    reset.addEventListener("click", () => openReset(u.username));
    td.append(reset);
    if (u.username !== me.username) {
      const rm = el("button", "btn ghost small danger", "Remove");
      rm.addEventListener("click", async () => {
        if (!confirm(`Remove ${u.username}?`)) return;
        try { await api("/api/users/remove", { username: u.username }); loadUsers(); toast("Removed"); }
        catch (e) { toast(e.message); }
      });
      td.append(" ", rm);
    }
    tr.append(td);
    tbody.append(tr);
  }
}

let resetFor = null;
function openReset(username) {
  resetFor = username;
  $("reset-pw-who").textContent = `New password for ${username}. This signs out their existing sessions.`;
  $("rp-pass").value = "";
  $("rp-err").textContent = "";
  $("reset-pw").showModal();
}
$("reset-pw-form").addEventListener("submit", async (ev) => {
  if (ev.submitter && ev.submitter.value !== "ok") return;
  ev.preventDefault();
  $("rp-err").textContent = "";
  try {
    await api("/api/users/reset", { username: resetFor, password: $("rp-pass").value });
    $("reset-pw").close(); toast("Password reset");
  } catch (e) { $("rp-err").textContent = e.message; }
});

$("btn-add-user").addEventListener("click", () => {
  $("au-name").value = ""; $("au-pass").value = ""; $("au-role").value = "user"; $("au-err").textContent = "";
  $("add-user").showModal();
});
$("add-user-form").addEventListener("submit", async (ev) => {
  if (ev.submitter && ev.submitter.value !== "ok") return;
  ev.preventDefault();
  $("au-err").textContent = "";
  try {
    await api("/api/users/add", { username: $("au-name").value.trim(), password: $("au-pass").value, role: $("au-role").value });
    $("add-user").close(); loadUsers(); toast("User added");
  } catch (e) { $("au-err").textContent = e.message; }
});

/* ───────────── change own password ───────────── */
$("btn-pw").addEventListener("click", () => {
  $("pw-cur").value = ""; $("pw-new").value = ""; $("pw-err").textContent = "";
  $("pw").showModal();
});
$("pw-form").addEventListener("submit", async (ev) => {
  if (ev.submitter && ev.submitter.value !== "ok") return;
  ev.preventDefault();
  $("pw-err").textContent = "";
  try {
    await api("/api/password", { current: $("pw-cur").value, new: $("pw-new").value });
    $("pw").close(); toast("Password changed");
  } catch (e) { $("pw-err").textContent = e.message; }
});

/* ───────────── theme picker ───────────── */
$("theme-foot").replaceChildren(...THEMES.map((t) => Object.assign(el("option", "", t.name), { value: t.id })));
$("theme-foot").value = document.documentElement.dataset.theme;
$("theme-foot").addEventListener("change", (ev) => {
  applyTheme(ev.target.value);
  remember("swapper.theme", ev.target.value);
});

boot();

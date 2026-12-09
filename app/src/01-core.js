"use strict";
/* ===== App identity: edit these first (MyAppShell v26.11.001 convention) ===== */
const APP = { name: "MyGSMail", slug: "mygsmail", version: "26.01.08", released: "2026-12-05",
  notes: [
    "26.01.08: Faster — reuses mail-server connections, checks every folder in one request and skips unchanged ones, flag/star/read changes apply instantly and sync in the background, the Drafts list no longer downloads attachments. New Send / Receive button (F5) with a progress window: one row per account and the Outbox, Cancel, optional thorough check.",
    "26.01.07: Global search bar (Ctrl+K) across mail, contacts, groups, calendar, tasks and notes. Messages that fail to send are kept in Drafts & Outbox with the error and can be resent (one or all).",
    "26.01.07: Contact groups — create, edit (name, color, description, members), delete; filter Contacts by group; write to a whole group; groups in To/Cc/Bcc autocomplete; add a contact to groups from its card.",
    "26.01.07: Add-to-Contacts icons next to the sender and every To/Cc address in the reader; the contact card opens pre-filled (name split into first/last, e-mail, where it came from). People already in Contacts show 👤 to open their card.",
    "26.01.07: Progress gear — a spinning ⚙ with the action name (and message count) appears while mail is being processed: delete, move, archive, junk, spam scan/clean, unsubscribe, sync, send, import, filters.",
    "26.01.07: Unsubscribe now deletes the e-mail and all similar e-mail by default — same sender, plus the whole sender domain when safe — and adds a rule for future mail.",
    "26.01.07: Clean spam (scored scan of one or all folders, review, move to Junk, optional sender block).",
    "26.01.07: Subscriptions — detect List-Unsubscribe senders; unsubscribe by one-click (RFC 8058) or e-mail; optional automatic mode; Keep list; optional purge of existing and future mail.",
    "26.01.07: Folder pane — collapse/expand sections, accounts and subfolders; sort Default / A–Z / Z–A / Most unread / Manual; drag folders and accounts to re-arrange; Move up/down (Alt+↑/↓).",
    "26.01.01: Initial release: mail (IMAP/SMTP), calendar (local + CalDAV), tasks, contacts and notes in one local-first app.",
    "Thunderbird-style 3-pane mail with unified folders, quick filter, search operators, tags, message filters, junk rules, threads and archive.",
    "Evolution-style calendar (day/week/month/agenda, repeats, reminders), tasks with priority and % complete, and memos.",
    "Import from Thunderbird and Evolution: local mail, address books, calendars, tasks, memos and account settings.",
    "English and Spanish interface; Auto/Light/Dark themes; dashboard with movable boxes."],
  credits: [] };

const $ = id => document.getElementById(id), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const debounce = (fn, ms) => { let h; return (...a) => { clearTimeout(h); h = setTimeout(() => fn(...a), ms); }; };

/* ===== Storage (UI prefs only — data lives in the local server): namespaced, never throws ===== */
const store = {
  k: k => `${APP.slug}.${k}`,
  get(k, d) { try { const v = localStorage.getItem(this.k(k)); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem(this.k(k)) : localStorage.setItem(this.k(k), JSON.stringify(v)); $("sbSaved").textContent = new Date().toLocaleTimeString(); } catch (e) {} },
  wipe() { try { Object.keys(localStorage).filter(k => k.startsWith(APP.slug + ".")).forEach(k => localStorage.removeItem(k)); } catch (e) {} }
};

function toast(msg, ms = 2600) { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), ms); }

/* ===== Session token + API ===== */
let TOKEN = "";
(() => {
  const m = location.hash.match(/t=([\w-]+)/);
  try { if (m) { sessionStorage.setItem("mygsmail.t", m[1]); history.replaceState(null, "", location.pathname); } TOKEN = sessionStorage.getItem("mygsmail.t") || ""; } catch (e) { TOKEN = m ? m[1] : ""; }
})();
/* ===== Busy gear: shown while mail is being processed (delete, move, clean, unsubscribe, send, sync…) ===== */
const BUSY_OPS = { "delete": "busyDelete", "move": "busyMove", "archive": "busyArchive", "junk": "busyJunk", "flags": "busyUpdate",
  "spam/scan": "busySpamScan", "spam/clean": "busySpamClean", "unsubscribe": "busyUnsub", "subscriptions": "busySubs", "folder/empty": "busyEmpty",
  "folder/markread": "busyUpdate", "folder/create": "busyFolder", "folder/rename": "busyFolder", "folder/delete": "busyFolder", "filters/run": "busyFilters",
  "import/run": "busyImport", "import/upload": "busyImport", "import/scan": "busyScanPc", "send": "busySend", "outbox/send": "busySend", "draft/resend": "busySend",
  "calendar/sync": "busyCal", "calendar/save": "busyCal", "restore": "busyImport", "backup": "busyBackup", "account/test": "busyTest" };
const BUSY = new Map(); let BUSY_SEQ = 0, BUSY_T = null;
function busyStart(label) { const id = ++BUSY_SEQ; BUSY.set(id, { label, at: Date.now() }); clearTimeout(BUSY_T); BUSY_T = setTimeout(busyRender, 200); return id; }
function busyEnd(id) { BUSY.delete(id); busyRender(); }
function busyRender() {
  const el = $("busy"); if (!el) return;
  const items = [...BUSY.values()];
  if (!items.length) { el.hidden = true; document.body.classList.remove("is-busy"); return; }
  const last = items[items.length - 1];
  if (Date.now() - last.at < 180 && items.length === 1) { clearTimeout(BUSY_T); BUSY_T = setTimeout(busyRender, 200); return; }
  $("busyTxt").textContent = last.label + (items.length > 1 ? ` (+${items.length - 1})` : "");
  el.hidden = false; document.body.classList.add("is-busy");
}
function busyLabel(path, body) {
  const key = path.split("?")[0], k = BUSY_OPS[key]; if (!k) return null;
  if (key === "sync" ) return null;
  const n = body && Array.isArray(body.ids) ? body.ids.length : body && Array.isArray(body.keys) ? body.keys.length : 0;
  return t(k) + (n > 1 ? ` (${n})` : "");
}
async function api(path, body) {
  const opt = { headers: { "X-MyGSMail-Token": TOKEN } };
  if (body !== undefined) { opt.method = "POST"; opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
  const bl = busyLabel(path, body), bid = bl ? busyStart(bl) : 0;
  try { return await apiRaw(path, opt); } finally { if (bid) busyEnd(bid); }
}
async function apiRaw(path, opt) {
  let r;
  try { r = await fetch("/api/" + path, opt); } catch (e) { setErr(t("serverDown")); throw new Error(t("serverDown")); }
  const j = await r.json().catch(() => ({ error: "HTTP " + r.status }));
  if (!r.ok) { if (r.status === 401) showTokenHelp(); throw new Error(j.error || ("HTTP " + r.status)); }
  setErr("");
  return j;
}
const dl = (path) => `/api/${path}${path.includes("?") ? "&" : "?"}t=${encodeURIComponent(TOKEN)}`;
function setErr(m) { const e = $("sbErr"); e.hidden = !m; e.textContent = m; }
function showTokenHelp() {
  $("sbStatus").textContent = t("locked");
  if (showTokenHelp.done) return; showTokenHelp.done = true;
  edOpen(t("locked"), `<p>${esc(t("lockedHelp"))}</p><pre class="mono" style="white-space:pre-wrap">mygsmail</pre>`, [{ label: t("close"), close: true }], "sm");
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message, 4500); console.error(e); } };

function download(name, text, type) { const u = URL.createObjectURL(new Blob([text], { type })); const a = Object.assign(document.createElement("a"), { href: u, download: name }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
function openUrl(u) { const a = Object.assign(document.createElement("a"), { href: u, download: "" }); document.body.appendChild(a); a.click(); a.remove(); }
const fileB64 = f => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(f); });

/* ===== Dates ===== */
const pad = n => String(n).padStart(2, "0");
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isoDT = d => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseLocal = s => { if (!s) return null; const [d, tm] = s.split("T"); const [y, m, dd] = d.split("-").map(Number); const [h, mi] = (tm || "0:0").split(":").map(Number); return new Date(y, m - 1, dd, h || 0, mi || 0); };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function fmtTime(d) { return d.toLocaleTimeString(LOC(), { hour: "numeric", minute: "2-digit", hour12: !SV.time24 }); }
function fmtMsgDate(ts) {
  const d = new Date(ts * 1000), n = new Date();
  if (sameDay(d, n)) return fmtTime(d);
  if (n - d < 6 * 864e5) return d.toLocaleDateString(LOC(), { weekday: "short" }) + " " + fmtTime(d);
  return d.toLocaleDateString(LOC(), { year: d.getFullYear() === n.getFullYear() ? undefined : "numeric", month: "short", day: "numeric" });
}
const fmtFull = ts => new Date(ts * 1000).toLocaleString(LOC(), { dateStyle: "full", timeStyle: "short", hour12: !SV.time24 });
const fmtSize = b => b < 1024 ? b + " B" : b < 1048576 ? (b / 1024).toFixed(1) + " KB" : (b / 1048576).toFixed(1) + " MB";
const LOC = () => S.lang === "es" ? "es-US" : "en-US";
const initials = s => (String(s || "?").replace(/[<"].*$/, "").trim().split(/\s+/).map(w => w[0]).slice(0, 2).join("") || "?").toUpperCase();
const hue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 55% 45%)`; };

/* ===== Identity fill ===== */
document.title = `${APP.name} v${APP.version}`;
$$("[data-appname]").forEach(e => e.textContent = APP.name);
$$("[data-ver]").forEach(e => e.textContent = APP.version);
$$("[data-year]").forEach(e => e.textContent = new Date().getFullYear());
$$("[data-released]").forEach(e => e.textContent = APP.released);

/* ===== Theme: auto / light / dark ===== */
function applyTheme(m) {
  if (m === "light" || m === "dark") document.documentElement.setAttribute("data-theme", m); else document.documentElement.removeAttribute("data-theme");
  $$("[data-theme-set]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.themeSet === m)));
  store.set("theme", m);
  if (typeof reloadReader === "function") reloadReader();
}
const isDark = () => { const a = document.documentElement.getAttribute("data-theme"); return a ? a === "dark" : matchMedia("(prefers-color-scheme: dark)").matches; };
$$("[data-theme-set]").forEach(b => b.addEventListener("click", () => applyTheme(b.dataset.themeSet)));

/* ===== Generic popup menu ===== */
function popMenu(anchor, items) {
  closeMenu();
  const m = document.createElement("div"); m.className = "menu"; m.id = "popmenu"; m.setAttribute("role", "menu");
  m.innerHTML = items.map((it, i) => it === "-" ? "<hr>" : it.header ? `<div class="mh">${esc(it.header)}</div>` : `<button role="menuitem" data-i="${i}">${it.icon ? `<span>${it.icon}</span>` : ""}${esc(it.label)}</button>`).join("");
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y, top: anchor.y };
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(6, Math.min(r.left, innerWidth - w - 6)) + "px";
  m.style.top = (r.bottom + h + 6 > innerHeight ? Math.max(6, r.top - h - 4) : r.bottom + 4) + "px";
  m.addEventListener("click", e => { const b = e.target.closest("button[data-i]"); if (!b) return; const it = items[+b.dataset.i]; closeMenu(); it.run && it.run(); });
  setTimeout(() => document.addEventListener("click", closeMenu, { once: true }), 0);
  m.querySelector("button")?.focus();
}
function closeMenu() { $("popmenu")?.remove(); }

/* ===== Generic editor modal ===== */
function edOpen(title, html, buttons, size) {
  $("edTitle").textContent = title; $("edBody").innerHTML = html;
  $("edDialog").className = "dialog" + (size ? " " + size : "");
  const f = $("edFoot"); f.innerHTML = "";
  (buttons || []).forEach(b => {
    if (b === "sp") { f.appendChild(Object.assign(document.createElement("span"), { className: "sp" })); return; }
    const el = Object.assign(document.createElement("button"), { className: "btn " + (b.cls || ""), textContent: b.label });
    el.onclick = async () => { if (b.close) { $("edModal").hidden = true; return; } el.disabled = true; try { const ok = await b.run(); if (ok !== false) $("edModal").hidden = true; } catch (e) { toast(e.message, 4500); } finally { el.disabled = false; } };
    f.appendChild(el);
  });
  $("edModal").hidden = false;
  setTimeout(() => $("edBody").querySelector("input,select,textarea")?.focus(), 30);
}
const val = id => { const e = $(id); return e ? (e.type === "checkbox" ? e.checked : e.value) : undefined; };
function askText(title, label, def = "") {
  return new Promise(res => {
    edOpen(title, `<label class="f">${esc(label)}<input id="askIn" value="${esc(def)}"></label>`, [{ label: t("cancel"), run: () => res(null) }, { label: "OK", cls: "primary", run: () => res($("askIn").value.trim()) }], "sm");
    $("askIn").addEventListener("keydown", e => { if (e.key === "Enter") { $("edModal").hidden = true; res($("askIn").value.trim()); } });
  });
}
function confirmBox(msg) { return Promise.resolve(confirm(msg)); }

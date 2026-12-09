/* ===== Dashboard boxes: collapse, drag-swap, move, maximize, resize, persisted (MyAppShell) ===== */
const BOXES = [ // id, title key, resizable
  { id: "accounts", title: "overview", rs: 0 }, { id: "unread", title: "unreadMail", rs: 1 }, { id: "agenda", title: "agendaBox", rs: 1 },
  { id: "tasks", title: "tasksDue", rs: 1 }, { id: "notes", title: "recentNotes", rs: 1 }, { id: "quick", title: "quick", rs: 0 }];
const IDS = BOXES.map(b => b.id);
function getLay() { const d = { cols: 2, order: IDS.slice() }; const v = store.get("layout", d); return (v && Array.isArray(v.order) && v.order.length === IDS.length && IDS.every(k => v.order.includes(k))) ? { cols: [1,2,3].includes(+v.cols) ? +v.cols : 2, order: v.order } : d; }
function setLay(ch) { store.set("layout", { ...getLay(), ...ch }); renderBoxes(); }
function renderBoxes() {
  const L = getLay(), st = store.get("boxes", {}), ws = $("ws");
  ws.style.setProperty("--cols", L.cols);
  $$("[data-cols]").forEach(b => b.setAttribute("aria-pressed", String(+b.dataset.cols === L.cols)));
  ws.innerHTML = L.order.map(id => { const b = BOXES.find(x => x.id === id), s = st[id] || {}, title = t(b.title);
    return `<section class="box${s.col ? " col" : ""}" data-b="${id}" data-rs="${b.rs}" aria-label="${esc(title)}"${s.w ? ` style="width:${s.w}px;height:${s.h}px"` : ""}>
      <div class="bh" tabindex="0" role="button" aria-expanded="${!s.col}" title="Click to collapse or expand">
        <span class="grip" draggable="true" title="Drag onto another box to swap" aria-hidden="true">⠿</span><h2>${esc(title)}</h2><span class="sp"></span>
        <button class="bb-btn" data-mv="-1" aria-label="Move ${esc(title)} earlier" title="Move earlier">◀</button>
        <button class="bb-btn" data-mv="1" aria-label="Move ${esc(title)} later" title="Move later">▶</button>
        <button class="bb-btn" data-max aria-label="Maximize ${esc(title)}" title="Maximize (Esc restores)">⛶</button>
        <span class="chev" aria-hidden="true"></span></div>
      <div class="bb" id="box-${id}"><div class="hint">…</div></div></section>`; }).join("");
  applySettings(); wireBoxes(); fillDash();
}
function patchBox(id, ch) { const st = store.get("boxes", {}); st[id] = { ...(st[id] || {}), ...ch }; store.set("boxes", st); }
function moveBox(id, to) { const o = getLay().order.slice(), a = o.indexOf(id), b = typeof to === "number" ? a + to : o.indexOf(to); if (b < 0 || b >= o.length || a === b) return; [o[a], o[b]] = [o[b], o[a]]; setLay({ order: o }); }
const ro = "ResizeObserver" in window ? new ResizeObserver(es => es.forEach(e => { const p = e.target; if (p.classList.contains("max") || p.classList.contains("col") || !p.classList.contains("resizable") || !p.style.width && !p._touched) return; patchBox(p.dataset.b, { w: Math.round(p.offsetWidth), h: Math.round(p.offsetHeight) }); })) : null;
function wireBoxes() {
  $$(".box[data-b]").forEach(p => { const id = p.dataset.b, h = p.querySelector(".bh");
    const toggle = () => { if (p.classList.contains("max")) return; const c = !p.classList.contains("col"); p.classList.toggle("col", c); h.setAttribute("aria-expanded", String(!c)); patchBox(id, { col: c }); };
    h.addEventListener("click", e => { if (!e.target.closest("button,.grip")) toggle(); });
    h.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && e.target === h) { e.preventDefault(); toggle(); } });
    $$("[data-mv]", h).forEach(b => b.onclick = e => { e.stopPropagation(); moveBox(id, +b.dataset.mv); });
    h.querySelector("[data-max]").onclick = e => { e.stopPropagation(); const on = !p.classList.contains("max"); $$(".box.max").forEach(x => x.classList.remove("max")); if (on) { p.classList.remove("col"); p.classList.add("max"); } document.body.classList.toggle("has-max", on); };
    const g = h.querySelector(".grip");
    g.addEventListener("dragstart", e => { e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; try { e.dataTransfer.setDragImage(p, 24, 20); } catch (x) {} p.classList.add("dragging"); });
    g.addEventListener("dragend", () => $$(".box").forEach(x => x.classList.remove("dragging", "over")));
    p.addEventListener("dragover", e => { if (!e.dataTransfer.types.includes("text/plain")) return; e.preventDefault(); p.classList.add("over"); });
    p.addEventListener("dragleave", e => { if (!p.contains(e.relatedTarget)) p.classList.remove("over"); });
    p.addEventListener("drop", e => { e.preventDefault(); p.classList.remove("over"); const src = e.dataTransfer.getData("text/plain"); if (src && src !== id && IDS.includes(src)) moveBox(src, id); });
    p.addEventListener("pointerdown", e => { const r = p.getBoundingClientRect(); if (e.clientX > r.right - 18 && e.clientY > r.bottom - 18) p._touched = true; });
    if (ro) ro.observe(p);
  });
}
$$("[data-cols]").forEach(b => b.addEventListener("click", () => setLay({ cols: +b.dataset.cols })));
$("layReset").addEventListener("click", () => { store.set("layout", null); store.set("boxes", null); document.body.classList.remove("has-max"); renderBoxes(); toast(t("layoutReset")); });

/* Dashboard content */
const fillDash = guard(async () => {
  const D = await api("dashboard"); const box = id => $("box-" + id); if (!box("accounts")) return;
  const imap = D.accounts.filter(a => a.kind === "imap");
  box("accounts").innerHTML = imap.length ? `<div class="tw"><table><tbody>${D.accounts.map(a => `<tr data-goacc="${a.id}" style="cursor:pointer"><td><span class="dot" style="background:${esc(a.color)}"></span> <b>${esc(a.name)}</b>${a.last_error ? `<div class="hint" style="color:var(--bad)">⚠ ${esc(a.last_error)}</div>` : ""}</td>
      <td class="n">${a.unread ? `<span class="pill">${a.unread}</span>` : ""}</td><td class="n hint">${a.kind === "imap" ? (a.last_sync ? esc(fmtMsgDate(a.last_sync)) : esc(t("never"))) : a.total}</td></tr>`).join("")}</tbody></table></div>
      <div class="row hint" style="margin-top:8px">★ ${D.starred} · 👤 ${D.contacts}${D.outbox ? ` · 📮 ${D.outbox} ${esc(t("outboxN"))}` : ""}</div>`
    : `<p class="hint">${esc(t("noAccounts"))}</p><div class="row"><button class="btn primary" data-open="setModal" data-settab="accounts">${esc(t("addAccount"))}</button><button class="btn" data-open="setModal" data-settab="import">${esc(t("importS"))}</button></div>`;
  box("unread").innerHTML = D.recent.length ? `<ul class="ml">${D.recent.map(m => `<li class="mi unread" data-goto="${m.id}" style="grid-template-columns:0 0 minmax(0,1fr) auto"><span></span><span></span><span class="fr">${esc(m.from_name || m.from_addr)}</span><span class="dt">${esc(fmtMsgDate(m.date))}</span><span class="sb">${esc(m.subject || t("noSubject"))}</span><span class="sn">${esc(m.snippet)}</span></li>`).join("")}</ul>` : `<p class="hint">${esc(t("noUnread"))}</p>`;
  const now = new Date(), wk = addDays(now, 7);
  const occ = D.events.flatMap(e => occurrences(e, new Date(now.getFullYear(), now.getMonth(), now.getDate()), wk)).sort((a, b) => a._s - b._s).slice(0, 12);
  box("agenda").innerHTML = occ.length ? `<div class="agenda">${occ.map(e => `<div class="ag" data-goev="${e.id}" style="grid-template-columns:128px minmax(0,1fr)"><span class="mono hint">${esc(e._s.toLocaleDateString(LOC(), { weekday: "short", day: "numeric" }))}${e.allday ? "" : " " + esc(fmtTime(e._s))}</span><span><span class="dot" style="background:${esc(e.color)}"></span> ${esc(e.title)}</span></div>`).join("")}</div>` : `<p class="hint">${esc(t("noEvents"))}</p>`;
  const td = todayISO();
  box("tasks").innerHTML = (D.overdue ? `<div class="errbox" style="margin-bottom:8px">${D.overdue} ${esc(t("overdue"))}</div>` : "") + (D.tasks.length ? D.tasks.map(x => `<div class="trow" data-gotask="${x.id}"><input type="checkbox" data-dtdone="${x.id}"><span>${esc(x.title)}</span><span class="hint ${x.due && x.due.slice(0, 10) < td ? "overdue" : ""}">${x.due ? esc(fmtDue(x.due)) : ""}</span></div>`).join("") : `<p class="hint">${esc(t("noTasks"))}</p>`);
  box("notes").innerHTML = D.notes.length ? `<div style="display:grid;gap:8px">${D.notes.map(n => `<div class="note" data-gonote="${n.id}" style="min-height:0;border-top-color:${esc(n.color || "var(--line)")}"><b>${n.pinned ? "📌 " : ""}${esc(n.title || t("noteT"))}</b><p>${esc(n.body)}</p></div>`).join("")}</div>` : `<p class="hint">${esc(t("noNotes"))}</p>`;
  box("quick").innerHTML = `<div class="row"><button class="btn primary" data-act="compose">✉ ${esc(t("write"))}</button><button class="btn" data-qa="event">📅 ${esc(t("newEvent"))}</button><button class="btn" data-qa="task">☑ ${esc(t("newTask"))}</button>
    <button class="btn" data-qa="note">🗒 ${esc(t("newNote"))}</button><button class="btn" data-act="sync">⟳ ${esc(t("getMessages"))}</button>${D.outbox ? `<button class="btn" data-qa="outbox">📮 ${esc(t("sendOutbox"))} (${D.outbox})</button>` : ""}</div>`;
});
function renderDash() { if ($("box-accounts")) fillDash(); else renderBoxes(); }
$("ws").addEventListener("click", guard(async e => {
  const g = e.target.closest("[data-goto]"); if (g) { setView("mail"); openMessage(+g.dataset.goto); return; }
  const ga = e.target.closest("[data-goacc]"); if (ga) { const inbox = STATE.folders.find(f => f.account_id === +ga.dataset.goacc && f.role === "inbox"); setView("mail"); if (inbox) selectFolder(String(inbox.id)); return; }
  const ev = e.target.closest("[data-goev]"); if (ev) { const r = await api(`events?from=0000&to=9999`); const o = r.find(x => x.id === +ev.dataset.goev); if (o) editEvent(o); return; }
  const dt = e.target.closest("[data-dtdone]"); if (dt) { const x = (await api("tasks")).find(y => y.id === +dt.dataset.dtdone); await api("task/save", { ...x, status: "completed", percent: 100 }); fillDash(); return; }
  const tk = e.target.closest("[data-gotask]"); if (tk) { const x = (await api("tasks")).find(y => y.id === +tk.dataset.gotask); if (x) editTask(x); return; }
  const nt = e.target.closest("[data-gonote]"); if (nt) { const x = (await api("notes")).find(y => y.id === +nt.dataset.gonote); if (x) editNote(x); return; }
  const qa = e.target.closest("[data-qa]"); if (!qa) return;
  if (qa.dataset.qa === "event") $("calNew").click(); else if (qa.dataset.qa === "task") editTask({}); else if (qa.dataset.qa === "note") editNote({});
  else if (qa.dataset.qa === "outbox") { const r = await api("outbox/send", {}); toast(r.left ? `${r.left} ${t("outboxN")}` : t("sent")); fillDash(); }
}));
VIEW_RENDER.dash = renderDash;

/* ===== Keyboard: Esc ===== */
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if ($("popmenu")) { closeMenu(); return; }
  const m = $$(".modal").find(x => !x.hidden); if (m) { if (m.id === "cmpModal") $("cmpClose").click(); else m.hidden = true; return; }
  const mx = document.querySelector(".box.max"); if (mx) { mx.classList.remove("max"); document.body.classList.remove("has-max"); return; }
  closeSide();
});

/* ===== Start ===== */
(async () => {
  applyTheme(store.get("theme", "auto"));
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", reloadReader);
  loadFields(); applySettings();
  if (!TOKEN) { showTokenHelp(); return; }
  try { await loadState(); loadFields(); } catch (e) { $("sbStatus").textContent = e.message; return; }
  renderBoxes(); setView(store.get("view", "dash"));
  if (STATE.sync.running) pollSync();
  setInterval(pollSync, 15000);                // pick up background syncs
  setInterval(checkReminders, 30000); checkReminders();
  window.addEventListener("beforeunload", e => { if (CMP && CMP.dirty && !$("cmpModal").hidden) { e.preventDefault(); e.returnValue = ""; } });
})();

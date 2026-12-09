/* ===== Global search bar: mail, contacts, groups, calendar, tasks, notes ===== */
let GS = { items: [], i: -1, seq: 0 };
const gsHi = (s, q) => { const e = esc(s || ""); if (!q) return e; const k = esc(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); return e.replace(new RegExp(k, "ig"), m => `<mark>${m}</mark>`); };
function gsClose() { $("gResults").hidden = true; $("gSearch").setAttribute("aria-expanded", "false"); GS.i = -1; }
const gsRun = debounce(async () => {
  const q = $("gSearch").value.trim(), seq = ++GS.seq;
  if (q.length < 2) { gsClose(); return; }
  let r; try { r = await api(`search?q=${encodeURIComponent(q)}`); } catch (e) { return; }
  if (seq !== GS.seq) return;  // a newer search started
  const items = [], H = [];
  const sec = (key, label, list, render, more) => { if (!list || !list.length) return; H.push(`<div class="gh">${esc(label)}${more ? `<span class="sp"></span>${more}` : ""}</div>`); list.forEach(x => { items.push({ key, x }); H.push(render(x, items.length - 1)); }); };
  const row = (i, ico, title, sub, right) => `<div class="gi" data-gi="${i}" role="option"><span>${ico}</span><span class="t">${title}</span><span class="d">${right || ""}</span><span class="s">${sub || ""}</span></div>`;
  sec("mail", `${t("mail")} (${r.mail_total})`, r.mail, (m, i) => row(i, m.seen ? "✉" : "●", gsHi(m.subject || t("noSubject"), q), `${gsHi(m.from_name || m.from_addr, q)} · ${esc(m.folder_name)} — ${gsHi((m.snippet || "").slice(0, 90), q)}`, esc(fmtMsgDate(m.date))));
  if (r.mail_total > (r.mail || []).length) { items.push({ key: "allmail" }); H.push(row(items.length - 1, "→", `<b>${esc(t("allMailResults").replace("%n", r.mail_total))}</b>`, "", "")); }
  sec("contact", t("contacts"), r.contacts, (c, i) => row(i, "👤", gsHi(c.name, q), gsHi([c.email, c.org].filter(Boolean).join(" · "), q)));
  sec("group", t("groupsT"), r.groups, (g, i) => row(i, `<span class="dot" style="background:${esc(g.color)}"></span>`, gsHi(g.name, q), esc(t("groupT"))));
  sec("event", t("calendar"), r.events, (e, i) => row(i, "📅", gsHi(e.title, q), gsHi(e.location || "", q), esc(e.allday ? e.start : e.start.replace("T", " "))));
  sec("task", t("tasks"), r.tasks, (k, i) => row(i, k.status === "completed" ? "☑" : "☐", gsHi(k.title, q), gsHi((k.notes || "").slice(0, 90), q), esc(k.due ? k.due.slice(0, 10) : "")));
  sec("note", t("notes"), r.notes, (n, i) => row(i, "🗒", gsHi(n.title || t("noteT"), q), gsHi((n.body || "").slice(0, 90), q)));
  GS.items = items; GS.i = items.length ? 0 : -1;
  $("gResults").innerHTML = H.length ? H.join("") : `<div class="empty">${esc(t("noResults"))}</div>`;
  $("gResults").hidden = false; $("gSearch").setAttribute("aria-expanded", "true"); gsMark();
}, 220);
function gsMark() { $$("#gResults .gi").forEach(el => el.classList.toggle("on", +el.dataset.gi === GS.i)); $(`gResults`).querySelector(".gi.on")?.scrollIntoView({ block: "nearest" }); }
const gsOpen = guard(async i => {
  const it = GS.items[i]; if (!it) return; const q = $("gSearch").value.trim(); gsClose();
  if (it.key === "mail") { setView("mail"); await openMessage(it.x.id); }
  else if (it.key === "allmail") { CURF = ""; SEL.clear(); $("mlSearch").value = q; QUERY = q; setView("mail"); }
  else if (it.key === "contact") { setView("contacts"); CBOOK = ""; CCUR = { id: it.x.id }; renderContacts(); }
  else if (it.key === "group") { setView("contacts"); CBOOK = "g" + it.x.id; store.set("cbook", CBOOK); renderContacts(); }
  else if (it.key === "event") { setView("cal"); CDATE = parseLocal(it.x.start); renderCal(); editEvent(it.x); }
  else if (it.key === "task") { setView("tasks"); editTask(it.x); }
  else if (it.key === "note") { setView("notes"); editNote(it.x); }
});
$("gSearch").addEventListener("input", gsRun);
$("gSearch").addEventListener("focus", () => { if ($("gSearch").value.trim().length >= 2) gsRun(); });
$("gSearch").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (!GS.items.length) return; GS.i = (GS.i + (e.key === "ArrowDown" ? 1 : -1) + GS.items.length) % GS.items.length; gsMark(); }
  else if (e.key === "Enter") { e.preventDefault(); if (GS.i >= 0) gsOpen(GS.i); }
  else if (e.key === "Escape") { e.stopPropagation(); if (!$("gResults").hidden) gsClose(); else $("gSearch").blur(); }
});
$("gResults").addEventListener("mousedown", e => { const el = e.target.closest("[data-gi]"); if (el) { e.preventDefault(); gsOpen(+el.dataset.gi); } });
$("gSearch").addEventListener("blur", () => setTimeout(gsClose, 150));
document.addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("gSearch").focus(); $("gSearch").select(); } });

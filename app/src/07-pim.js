/* ===== Tasks (Evolution-style) ===== */
let TASKS = [], TNAV = store.get("tnav", "all");
const PRIO = () => [[0, t("none")], [1, t("low")], [2, t("normal")], [3, t("high")]];
const STATUS = () => [["needs-action", t("needsAction")], ["in-process", t("inProcess")], ["completed", t("completed")], ["cancelled", t("cancelled")]];
const todayISO = () => isoDate(new Date());
function taskFilter(x) {
  const d = (x.due || "").slice(0, 10), td = todayISO(), wk = isoDate(addDays(new Date(), 7)), open = !["completed", "cancelled"].includes(x.status);
  if (TNAV === "today") return open && d === td;
  if (TNAV === "upcoming") return open && d >= td && d <= wk;
  if (TNAV === "overdue") return open && d && d < td;
  if (TNAV === "nodue") return open && !d;
  if (TNAV === "completed") return x.status === "completed";
  if (TNAV.startsWith("list:")) return x.list_id === +TNAV.slice(5);
  return true;
}
const renderTasks = guard(async () => {
  if (!STATE) await loadState();
  TASKS = await api("tasks");
  const td = todayISO(), open = TASKS.filter(x => !["completed", "cancelled"].includes(x.status));
  const cnt = { all: open.length, today: open.filter(x => (x.due || "").slice(0, 10) === td).length, upcoming: open.filter(x => { const d = (x.due || "").slice(0, 10); return d >= td && d <= isoDate(addDays(new Date(), 7)); }).length,
    overdue: open.filter(x => x.due && x.due.slice(0, 10) < td).length, nodue: open.filter(x => !x.due).length, completed: TASKS.filter(x => x.status === "completed").length };
  const nv = (k, icon, label, n) => `<div class="fi${TNAV === k ? " on" : ""}" data-tn="${k}"><span>${icon}</span><span class="nm">${esc(label)}</span>${n ? `<span class="u">${n}</span>` : ""}</div>`;
  $("taskNav").innerHTML = nv("all", "☰", t("allTasks"), cnt.all) + nv("today", "◉", t("todayT"), cnt.today) + nv("upcoming", "→", t("upcoming"), cnt.upcoming) + nv("overdue", "!", t("overdue"), cnt.overdue) +
    nv("nodue", "∅", t("noDue"), cnt.nodue) + nv("completed", "✓", t("completed"), cnt.completed) + `<div class="sec">${esc(t("list"))}</div>` +
    STATE.tasklists.map(l => nv("list:" + l.id, `<span class="dot" style="background:${esc(l.color)}"></span>`, l.name, open.filter(x => x.list_id === l.id).length)).join("");
  $("navTasks").hidden = !cnt.overdue; $("navTasks").textContent = cnt.overdue;
  const q = $("taskSearch").value.toLowerCase(), showDone = $("taskShowDone").checked || TNAV === "completed";
  const list = TASKS.filter(taskFilter).filter(x => showDone || !["completed", "cancelled"].includes(x.status)).filter(x => !q || (x.title + " " + x.notes + " " + x.category).toLowerCase().includes(q));
  $("taskList").innerHTML = list.length ? list.map(x => {
    const done = x.status === "completed", od = x.due && x.due.slice(0, 10) < td && !done;
    return `<div class="trow${done ? " done" : ""}" data-task="${x.id}"><input type="checkbox" data-tdone ${done ? "checked" : ""} aria-label="Done">
      <div style="min-width:0"><div class="tt"><span class="dot" style="background:${esc(x.color)}"></span> ${esc(x.title)}</div>
      <div class="meta">${x.due ? `<span class="${od ? "overdue" : ""}">📅 ${esc(fmtDue(x.due))}</span>` : ""}${x.priority ? `<span class="prio${x.priority}">${"!".repeat(x.priority)} ${esc(PRIO()[x.priority][1])}</span>` : ""}
        ${x.category ? `<span class="chip">${esc(x.category)}</span>` : ""}${x.status === "in-process" ? `<span>${esc(t("inProcess"))}</span>` : ""}${x.message_id ? "<span>✉</span>" : ""}${x.notes ? "<span>📝</span>" : ""}</div></div>
      <div class="row" style="flex-wrap:nowrap"><span class="bar" title="${x.percent}%"><i style="width:${x.percent}%"></i></span><span class="mono hint">${x.percent}%</span></div></div>`;
  }).join("") : `<div class="empty">${esc(t("noTasks"))}</div>`;
});
const fmtDue = s => s.length > 10 ? parseLocal(s).toLocaleString(LOC(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: !SV.time24 }) : parseLocal(s).toLocaleDateString(LOC(), { weekday: "short", month: "short", day: "numeric" });
$("taskNav").addEventListener("click", e => { const el = e.target.closest("[data-tn]"); if (el) { TNAV = el.dataset.tn; store.set("tnav", TNAV); renderTasks(); } });
$("taskList").addEventListener("click", guard(async e => {
  const row = e.target.closest("[data-task]"); if (!row) return; const x = TASKS.find(y => y.id === +row.dataset.task);
  if (e.target.closest("[data-tdone]")) { await api("task/save", { ...x, status: e.target.checked ? "completed" : "needs-action", percent: e.target.checked ? 100 : 0 }); renderTasks(); return; }
  editTask(x);
}));
$("taskSearch").addEventListener("input", debounce(renderTasks, 200)); $("taskShowDone").addEventListener("change", renderTasks);
$("taskQuick").addEventListener("keydown", guard(async e => {
  if (e.key !== "Enter" || !e.target.value.trim()) return;
  let s = e.target.value, pr = 0, due = "", cat = "";
  s = s.replace(/\s!([1-3])\b/, (_, p) => { pr = +p; return ""; }).replace(/\s@(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)/, (_, d) => { due = d; return ""; }).replace(/\s#(\S+)/, (_, c) => { cat = c; return ""; });
  if (TNAV === "today" && !due) due = todayISO();
  await api("task/save", { title: s.trim(), priority: pr, due, category: cat, list_id: TNAV.startsWith("list:") ? +TNAV.slice(5) : STATE.tasklists[0].id, status: "needs-action" });
  e.target.value = ""; renderTasks();
}));
$("taskNew").addEventListener("click", () => editTask({}));
$("tasksExport").addEventListener("click", () => openUrl(dl("tasks_ics")));
$("btnNewList").addEventListener("click", guard(async () => { const n = await askText(t("list"), t("name")); if (n) { await api("tasklist/save", { name: n, color: hue(n) }); await loadState(); renderTasks(); } }));
function editTask(x0) {
  const x = { list_id: STATE.tasklists[0].id, title: "", notes: "", due: "", priority: 0, status: "needs-action", percent: 0, category: "", reminder: "", ...x0 };
  edOpen(x.id ? t("taskT") : t("newTask"), `<div class="fgrid">
    <label class="f wide">${esc(t("title"))}<input id="tk-title" value="${esc(x.title)}"></label>
    <label class="f">${esc(t("list"))}<select id="tk-list">${STATE.tasklists.map(l => `<option value="${l.id}" ${l.id === x.list_id ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
    <label class="f">${esc(t("due"))}<input type="date" id="tk-due" value="${esc((x.due || "").slice(0, 10))}"></label>
    <label class="f">${esc(t("reminder"))}<input type="datetime-local" id="tk-rem" value="${esc(x.reminder || "")}"></label>
    <label class="f">${esc(t("priority"))}<select id="tk-prio">${PRIO().map(([v, l]) => `<option value="${v}" ${+x.priority === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
    <label class="f">${esc(t("statusT"))}<select id="tk-status">${STATUS().map(([v, l]) => `<option value="${v}" ${x.status === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
    <label class="f">${esc(t("percent"))} <span class="mono" id="tk-pv">${x.percent}%</span><input type="range" id="tk-pct" min="0" max="100" step="5" value="${x.percent}"></label>
    <label class="f">${esc(t("category"))}<input id="tk-cat" value="${esc(x.category)}"></label>
    <label class="f wide">${esc(t("notesF"))}<textarea id="tk-notes" rows="6" style="font-family:var(--font-body);font-size:.85rem">${esc(x.notes)}</textarea></label>
    ${x.message_id ? `<div class="wide"><button class="btn mini" id="tk-msg">✉ ${esc(t("openMail"))}</button></div>` : ""}</div>`,
  [...(x.id ? [{ label: t("delete"), cls: "danger", run: async () => { if (!confirm(t("delQ"))) return false; await api("task/delete", { ids: [x.id] }); renderTasks(); } }, "sp"] : []),
    { label: t("cancel"), close: true },
    { label: t("save"), cls: "primary", run: async () => {
      const st = val("tk-status");
      await api("task/save", { id: x.id, list_id: +val("tk-list"), title: val("tk-title"), notes: val("tk-notes"), due: val("tk-due"), reminder: val("tk-rem"), priority: +val("tk-prio"), status: st,
        percent: st === "completed" ? 100 : +val("tk-pct"), category: val("tk-cat"), message_id: x.message_id || null });
      toast(t("edited")); if (CURVIEW === "tasks") renderTasks(); if (CURVIEW === "dash") renderDash(); if (CURVIEW === "cal") renderCal(); } }]);
  $("tk-pct").oninput = () => $("tk-pv").textContent = $("tk-pct").value + "%";
  const mb = $("tk-msg"); if (mb) mb.onclick = () => { $("edModal").hidden = true; setView("mail"); openMessage(x.message_id); };
}
VIEW_RENDER.tasks = renderTasks;

/* ===== Contacts (address books) ===== */
let CONTACTS = [], CBOOK = store.get("cbook", ""), CCUR = null, GROUPS = [];
const isGroupSel = () => CBOOK.startsWith("g");
const renderContacts = guard(async () => {
  if (!STATE) await loadState();
  $("bookList").innerHTML = `<div class="fi${!CBOOK ? " on" : ""}" data-book=""><span>👥</span><span class="nm">${esc(t("all"))}</span><span class="u">${STATE.books.reduce((a, b) => a + b.n, 0)}</span></div>` +
    STATE.books.map(b => `<div class="fi${CBOOK === String(b.id) ? " on" : ""}" data-book="${b.id}"><span>${b.kind === "collected" ? "📥" : "📒"}</span><span class="nm">${esc(b.name)}</span><span class="u">${b.n}</span>${b.kind === "local" && b.id !== STATE.books[0].id ? `<button class="more" data-bookdel="${b.id}">✕</button>` : ""}</div>`).join("");
  GROUPS = await api("groups");
  if (isGroupSel() && !GROUPS.some(g => "g" + g.id === CBOOK)) CBOOK = "";
  $("groupList").innerHTML = GROUPS.length ? GROUPS.map(g => `<div class="fi${CBOOK === "g" + g.id ? " on" : ""}" data-group="${g.id}" title="${esc(g.description || "")}"><span class="dot" style="background:${esc(g.color)}"></span><span class="nm">${esc(g.name)}</span><span class="u">${g.n}</span><button class="more" data-gmenu="${g.id}" aria-label="${esc(t("groupMenu"))}">⋯</button></div>`).join("")
    : `<div class="hint" style="padding:6px 10px">${esc(t("noGroups"))}</div>`;
  const sel = isGroupSel() ? `group=${CBOOK.slice(1)}` : `book=${CBOOK}`;
  CONTACTS = await api(`contacts?${sel}&q=${encodeURIComponent($("cSearch").value)}`);
  const g = isGroupSel() ? GROUPS.find(x => "g" + x.id === CBOOK) : null;
  $("cGroupBar").hidden = !g;
  if (g) $("cGroupBar").innerHTML = `<span class="dot" style="background:${esc(g.color)}"></span><b>${esc(g.name)}</b><span class="hint">${g.n} ${esc(t("membersN"))}${g.description ? " · " + esc(g.description) : ""}</span><span class="sp"></span>
    <button class="btn mini primary" data-gwrite="${g.id}">✉ ${esc(t("writeGroup"))}</button><button class="btn mini" data-gedit="${g.id}">${esc(t("edit"))}</button><button class="btn mini danger" data-gdel="${g.id}">${esc(t("delete"))}</button>`;
  $("cList").innerHTML = CONTACTS.length ? CONTACTS.map(c => `<div class="crow${CCUR && CCUR.id === c.id ? " on" : ""}" data-c="${c.id}"><span class="avatar" style="background:${hue(c.email || c.name)}">${esc(initials(c.name || c.email))}</span><div style="min-width:0"><b>${c.favorite ? "★ " : ""}${esc(c.name)}</b><div class="hint" style="overflow:hidden;text-overflow:ellipsis">${esc(c.email)}${c.org ? " · " + esc(c.org) : ""}</div></div></div>`).join("") : `<div class="empty">${esc(t("noResults"))}</div>`;
  if (CCUR) { const c = CONTACTS.find(x => x.id === CCUR.id); c ? showContact(c) : ($("cCard").innerHTML = `<div class="empty">${esc(t("noContact"))}</div>`, CCUR = null); }
});
function showContact(c) {
  CCUR = c; const em = [c.email, ...(c.emails || "").split(",")].filter(Boolean);
  $("cCard").innerHTML = `<div class="ph"><span class="sp"></span><button class="btn mini" id="ccEdit">${esc(t("edit"))}</button><button class="btn mini danger" id="ccDel">${esc(t("delete"))}</button></div>
    <div class="pb" style="padding:16px;display:grid;gap:12px;align-content:start"><div class="row"><span class="avatar lg" style="background:${hue(c.email || c.name)}">${esc(initials(c.name || c.email))}</span><div><h2 style="font-size:1.3rem">${esc(c.name)}</h2><div class="hint">${esc([c.title, c.org].filter(Boolean).join(" · "))}</div></div></div>
    <dl class="kv">${em.map(e => `<dt>${esc(t("email"))}</dt><dd><a href="#" data-mailto="${esc(e)}">${esc(e)}</a></dd>`).join("")}${(c.phone || "").split(",").filter(Boolean).map(p => `<dt>${esc(t("phone"))}</dt><dd>${esc(p)}</dd>`).join("")}
    ${c.address ? `<dt>${esc(t("address"))}</dt><dd>${esc(c.address)}</dd>` : ""}${c.birthday ? `<dt>${esc(t("birthday"))}</dt><dd>${esc(c.birthday)}</dd>` : ""}</dl>
    ${c.notes ? `<div class="hint" style="white-space:pre-wrap">${esc(c.notes)}</div>` : ""}
    <div><div class="label">${esc(t("groupsT"))}</div><div class="row" style="margin-top:4px">${(c.groups || []).map(gid => GROUPS.find(g => g.id === gid)).filter(Boolean).map(g => `<span class="chip"><span class="dot" style="background:${esc(g.color)}"></span>${esc(g.name)}</span>`).join("") || `<span class="hint">—</span>`}
      <button class="btn mini" id="ccGroups">${esc(t("manageGroups"))}</button></div></div>
    <div class="row"><button class="btn primary" id="ccWrite">${esc(t("write"))}</button><button class="btn" id="ccMsgs">${esc(t("mail"))} ↗</button></div></div>`;
  $("ccEdit").onclick = () => editContact(c);
  $("ccGroups").onclick = e => { e.stopPropagation(); contactGroupsMenu(e.currentTarget, c); };
  $("ccDel").onclick = guard(async () => { if (!confirm(t("delQ"))) return; await api("contact/delete", { ids: [c.id] }); CCUR = null; await loadState(); renderContacts(); });
  $("ccWrite").onclick = () => openCompose({ to: `${c.name} <${c.email}>` });
  $("ccMsgs").onclick = () => { setView("mail"); $("mlSearch").value = `from:${c.email}`; QUERY = `from:${c.email}`; selectFolder("unified:inbox"); };
  $$("[data-mailto]").forEach(a => a.onclick = e => { e.preventDefault(); openCompose({ to: `${c.name} <${a.dataset.mailto}>` }); });
  $$(".crow").forEach(r => r.classList.toggle("on", +r.dataset.c === c.id));
}
$("cList").addEventListener("click", e => { const r = e.target.closest("[data-c]"); if (r) showContact(CONTACTS.find(x => x.id === +r.dataset.c)); });
$("bookList").addEventListener("click", guard(async e => {
  const d = e.target.closest("[data-bookdel]"); if (d) { e.stopPropagation(); if (confirm(t("delQ"))) { await api("book/delete", { id: +d.dataset.bookdel }); CBOOK = ""; await loadState(); renderContacts(); } return; }
  const b = e.target.closest("[data-book]"); if (b) { CBOOK = b.dataset.book; store.set("cbook", CBOOK); renderContacts(); }
}));
$("cSearch").addEventListener("input", debounce(renderContacts, 200));
$("cNew").addEventListener("click", () => editContact({ book_id: CBOOK && !isGroupSel() ? +CBOOK : STATE.books[0].id, _group: isGroupSel() ? +CBOOK.slice(1) : null }));
$("btnNewBook").addEventListener("click", guard(async () => { const n = await askText(t("book"), t("name")); if (n) { await api("book/save", { name: n }); await loadState(); renderContacts(); } }));
$("vcfFile").addEventListener("change", guard(async e => { for (const f of e.target.files) { const r = await api("import/upload", { name: f.name, data: await fileB64(f) }); toast(r.report); } e.target.value = ""; await loadState(); renderContacts(); }));
$("vcfExport").addEventListener("click", () => openUrl(dl(`vcf${CBOOK && !isGroupSel() ? "?book=" + CBOOK : ""}`)));
function editContact(c0) {
  const c = { book_id: STATE.books[0].id, name: "", first: "", last: "", email: "", emails: "", phone: "", org: "", title: "", address: "", birthday: "", notes: "", favorite: 0, ...c0 };
  const F = (id, k, label, type = "text", wide) => `<label class="f${wide ? " wide" : ""}">${esc(t(label))}<input id="ct-${id}" type="${type}" value="${esc(c[k] || "")}"></label>`;
  edOpen(c.id ? t("contactT") : t("newContact"), `<div class="fgrid">${F("first", "first", "firstName")}${F("last", "last", "lastName")}${F("name", "name", "displayName")}
    ${F("email", "email", "email", "email")}${F("emails", "emails", "otherEmails", "text", true)}${F("phone", "phone", "phone")}${F("org", "org", "org")}${F("title", "title", "jobTitle")}
    ${F("birthday", "birthday", "birthday", "date")}${F("address", "address", "address", "text", true)}
    <label class="f">${esc(t("book"))}<select id="ct-book">${STATE.books.map(b => `<option value="${b.id}" ${b.id === c.book_id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>
    <label class="f row" style="align-self:end"><input type="checkbox" id="ct-fav" ${c.favorite ? "checked" : ""}> ${esc(t("favorite"))}</label>
    <label class="f wide">${esc(t("notesF"))}<textarea id="ct-notes" rows="3" style="font-family:var(--font-body)">${esc(c.notes)}</textarea></label></div>`,
  [{ label: t("cancel"), close: true }, { label: t("save"), cls: "primary", run: async () => {
    const r = await api("contact/save", { id: c.id, book_id: +val("ct-book"), first: val("ct-first"), last: val("ct-last"), name: val("ct-name").trim() || `${val("ct-first")} ${val("ct-last")}`.trim(),
      email: val("ct-email"), emails: val("ct-emails"), phone: val("ct-phone"), org: val("ct-org"), title: val("ct-title"), address: val("ct-address"), birthday: val("ct-birthday"), notes: val("ct-notes"), favorite: val("ct-fav") ? 1 : 0 });
    if (c._group) await api("group/members", { group_id: c._group, contact_ids: [r.id], add: true });
    toast(t("edited")); await loadState(); if (CURVIEW === "contacts") { CCUR = { id: r.id }; renderContacts(); } if (CURVIEW === "mail" && CURMSG) openMessage(CURMSG.id, true); } }]);
}
/* ===== Contact groups (create, edit, delete; write to group) ===== */
$("groupList").addEventListener("click", e => {
  const m = e.target.closest("[data-gmenu]"); if (m) { e.stopPropagation(); groupMenu(m, GROUPS.find(g => g.id === +m.dataset.gmenu)); return; }
  const g = e.target.closest("[data-group]"); if (g) { CBOOK = "g" + g.dataset.group; store.set("cbook", CBOOK); renderContacts(); }
});
$("groupList").addEventListener("contextmenu", e => { const g = e.target.closest("[data-group]"); if (g) { e.preventDefault(); groupMenu({ getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, bottom: e.clientY }) }, GROUPS.find(x => x.id === +g.dataset.group)); } });
$("cGroupBar").addEventListener("click", e => {
  const w = e.target.closest("[data-gwrite]"); if (w) return writeToGroup(GROUPS.find(g => g.id === +w.dataset.gwrite));
  const ed = e.target.closest("[data-gedit]"); if (ed) return editGroup(GROUPS.find(g => g.id === +ed.dataset.gedit));
  const dg = e.target.closest("[data-gdel]"); if (dg) deleteGroup(GROUPS.find(g => g.id === +dg.dataset.gdel));
});
$("btnNewGroup").addEventListener("click", () => editGroup(null));
function groupMenu(anchor, g) {
  popMenu(anchor, [{ label: t("writeGroup"), icon: "✉", run: () => writeToGroup(g) }, { label: t("edit"), icon: "✎", run: () => editGroup(g) },
    { label: t("deleteGroup"), icon: "🗑", run: () => deleteGroup(g) }]);
}
const deleteGroup = guard(async g => {
  if (!confirm(t("deleteGroupQ").replace("%s", g.name))) return false;
  await api("group/delete", { id: g.id }); if (CBOOK === "g" + g.id) { CBOOK = ""; store.set("cbook", ""); } toast(t("deleted")); renderContacts();
});
const writeToGroup = guard(async g => {
  const mem = (await api(`contacts?group=${g.id}`)).filter(x => x.email);
  if (!mem.length) { toast(t("groupEmpty")); return; }
  const fmt = x => (x.name && x.name !== x.email ? `${x.name.includes(",") ? `"${x.name}"` : x.name} <${x.email}>` : x.email);
  openCompose({ to: mem.map(fmt).join(", "), title: `${t("write")} — ${g.name}` });
});
function contactGroupsMenu(anchor, c) {
  const items = GROUPS.map(g => { const on = (c.groups || []).includes(g.id);
    return { label: (on ? "✓ " : "   ") + g.name, icon: `<span class="dot" style="background:${esc(g.color)}"></span>`, run: guard(async () => {
      await api("group/members", { group_id: g.id, contact_ids: [c.id], add: !on }); renderContacts(); }) }; });
  popMenu(anchor, [...items, ...(items.length ? ["-"] : []), { label: t("newGroup") + "…", icon: "＋", run: () => editGroup(null, [c.id]) }]);
}
async function editGroup(g0, preselect) {
  const all = (await api("contacts")).filter(x => x.email || x.name);
  const g = g0 || { name: "", description: "", color: "#2d58cc", members: preselect || [] };
  const mem = new Set(g.members || []);
  const row = x => `<label class="crow" style="padding:4px 8px" data-gm-row data-q="${esc((x.name + " " + x.email + " " + x.org).toLowerCase())}"><input type="checkbox" data-gm="${x.id}" ${mem.has(x.id) ? "checked" : ""}>
    <span class="avatar" style="width:26px;height:26px;font-size:.7rem;background:${hue(x.email || x.name)}">${esc(initials(x.name || x.email))}</span><span style="min-width:0"><b>${esc(x.name)}</b> <span class="hint">${esc(x.email)}</span></span></label>`;
  edOpen(g0 ? t("editGroup") : t("newGroup"), `<div class="fgrid"><label class="f">${esc(t("name"))}<input id="gr-name" value="${esc(g.name)}" maxlength="80"></label>
      <label class="f">${esc(t("color"))}<input id="gr-color" type="color" value="${esc(g.color)}"></label>
      <label class="f wide">${esc(t("description"))}<input id="gr-desc" value="${esc(g.description || "")}"></label></div>
    <div class="row"><b>${esc(t("membersT"))}</b><span class="pill" id="gr-n">${mem.size}</span><span class="sp"></span><input id="gr-q" type="search" placeholder="${esc(t("searchContacts"))}" style="max-width:240px">
      <button class="btn mini" id="gr-all">${esc(t("selectShown"))}</button><button class="btn mini" id="gr-none">${esc(t("clearShown"))}</button></div>
    <div id="gr-list" style="max-height:44vh;overflow:auto;border:1px solid var(--line);border-radius:8px">${all.length ? all.map(row).join("") : `<div class="empty">${esc(t("noResults"))}</div>`}</div>`,
  [...(g0 ? [{ label: t("deleteGroup"), cls: "danger", run: async () => deleteGroup(g0) }, "sp"] : []), { label: t("cancel"), close: true },
    { label: t("save"), cls: "primary", run: async () => {
      const members = $$("[data-gm]").filter(x => x.checked).map(x => +x.dataset.gm);
      const r = await api("group/save", { id: g0 ? g0.id : undefined, name: val("gr-name"), color: val("gr-color"), description: val("gr-desc"), members });
      toast(t("edited")); if (CURVIEW === "contacts") { CBOOK = "g" + r.id; store.set("cbook", CBOOK); renderContacts(); } } }], "lg");
  const count = () => $("gr-n").textContent = $$("[data-gm]").filter(x => x.checked).length;
  $("gr-list").onchange = count;
  $("gr-q").oninput = () => { const q = $("gr-q").value.toLowerCase().trim(); $$("[data-gm-row]").forEach(r => r.hidden = !!q && !r.dataset.q.includes(q)); };
  const setShown = on => { $$("[data-gm-row]").filter(r => !r.hidden).forEach(r => r.querySelector("input").checked = on); count(); };
  $("gr-all").onclick = () => setShown(true); $("gr-none").onclick = () => setShown(false);
}
VIEW_RENDER.contacts = renderContacts;

/* ===== Notes (Evolution Memos) ===== */
let NOTES = [];
const NOTE_COLORS = ["", "#e8710a", "#188038", "#1a73e8", "#9334e6", "#d93025", "#a86d12"];
const renderNotes = guard(async () => {
  NOTES = await api(`notes?q=${encodeURIComponent($("nSearch").value)}`);
  $("nGrid").innerHTML = NOTES.length ? NOTES.map(n => `<article class="note" data-n="${n.id}" style="border-top-color:${esc(n.color || "var(--line)")}"><div class="row"><h3 style="flex:1">${n.pinned ? "📌 " : ""}${esc(n.title || t("noteT"))}</h3></div>
    <p>${esc(n.body)}</p><div class="row">${(n.tags || "").split(",").filter(Boolean).map(x => `<span class="chip">${esc(x.trim())}</span>`).join("")}<span class="sp"></span><span class="hint mono">${esc(fmtMsgDate(n.updated))}</span></div></article>`).join("") : `<div class="empty">${esc(t("noNotes"))}</div>`;
});
$("nGrid").addEventListener("click", e => { const a = e.target.closest("[data-n]"); if (a) editNote(NOTES.find(x => x.id === +a.dataset.n)); });
$("nSearch").addEventListener("input", debounce(renderNotes, 200));
$("nNew").addEventListener("click", () => editNote({}));
function editNote(n0) {
  const n = { title: "", body: "", tags: "", color: "", pinned: 0, ...n0 };
  edOpen(n.id ? t("noteT") : t("newNote"), `<div class="fgrid"><label class="f wide">${esc(t("title"))}<input id="nt-title" value="${esc(n.title)}"></label>
    <label class="f wide"><textarea id="nt-body" rows="12" style="font-family:var(--font-body);font-size:.9rem">${esc(n.body)}</textarea></label>
    <label class="f">${esc(t("tagsF2"))}<input id="nt-tags" value="${esc(n.tags)}"></label>
    <label class="f">${esc(t("color"))}<select id="nt-color">${NOTE_COLORS.map(c => `<option value="${c}" ${c === n.color ? "selected" : ""} style="color:${c || "inherit"}">${c ? "■ " + c : t("none")}</option>`).join("")}</select></label>
    <label class="f row" style="align-self:end"><input type="checkbox" id="nt-pin" ${n.pinned ? "checked" : ""}> ${esc(t("pinned"))}</label></div>`,
  [...(n.id ? [{ label: t("delete"), cls: "danger", run: async () => { if (!confirm(t("delQ"))) return false; await api("note/delete", { id: n.id }); renderNotes(); if (CURVIEW === "dash") renderDash(); } }, "sp"] : []),
    { label: t("cancel"), close: true }, { label: t("save"), cls: "primary", run: async () => {
      await api("note/save", { id: n.id, title: val("nt-title"), body: val("nt-body"), tags: val("nt-tags"), color: val("nt-color"), pinned: val("nt-pin") ? 1 : 0 });
      toast(t("edited")); if (CURVIEW === "notes") renderNotes(); if (CURVIEW === "dash") renderDash(); } }], "lg");
}
VIEW_RENDER.notes = renderNotes;

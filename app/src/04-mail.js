/* ===== Global state from server ===== */
let STATE = null;
const ACC = id => STATE.accounts.find(a => a.id === id) || {};
const FOLDER = id => STATE.folders.find(f => f.id === id) || {};
const TAGS = () => STATE ? STATE.tags : [];
const tagColor = k => (TAGS().find(x => x.key === k) || {}).color || "#888";
const tagLabel = k => (TAGS().find(x => x.key === k) || {}).label || k.replace(/^\$/, "");
async function loadState() {
  STATE = await api("state");
  SV = { ...SV, ...STATE.settings };
  const unread = STATE.folders.filter(f => f.role === "inbox").reduce((a, f) => a + f.unread, 0);
  $("navUnread").hidden = !unread; $("navUnread").textContent = unread;
  document.title = (unread ? `(${unread}) ` : "") + `${APP.name} v${APP.version}`;
  const last = Math.max(0, ...STATE.accounts.filter(a => a.kind === "imap").map(a => a.last_sync || 0));
  $("sbSync").textContent = last ? fmtMsgDate(last) : t("never");
  if (!STATE.sync.running) $("sbStatus").textContent = t("ready");
  return STATE;
}

/* ===== Folder tree ===== */
let CURF = store.get("folder", "unified:inbox"), QF = "", SORT = "date", QUERY = "", OFFSET = 0, ITEMS = [], SEL = new Set(), CURMSG = null, LASTCLICK = null;
const ROLE_ICON = { inbox: "📥", sent: "📤", drafts: "📝", trash: "🗑", junk: "⚠", archive: "🗄", outbox: "📮", other: "📁", all: "📚" };
const ROLE_ORDER = { inbox: 0, drafts: 1, sent: 2, archive: 3, junk: 4, trash: 5, outbox: 6, other: 7, all: 8 };
/* Folder pane: tree, collapse/expand, sort modes, drag to re-arrange */
let FSORT = store.get("fsort", "default"), FCOL = store.get("fcol", {}), DRAGF = null, DRAGA = null;
const FSORTS = () => [["default", t("fsDefault")], ["az", t("fsAZ")], ["za", t("fsZA")], ["unread", t("fsUnread")], ["manual", t("fsManual")]];
function folderCmp(x, y) {
  const name = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  if (FSORT === "az") return name(x, y);
  if (FSORT === "za") return name(y, x);
  if (FSORT === "unread") return (y.unread - x.unread) || (ROLE_ORDER[x.role] - ROLE_ORDER[y.role]) || name(x, y);
  if (FSORT === "manual") return ((x.ord || 0) - (y.ord || 0)) || (ROLE_ORDER[x.role] - ROLE_ORDER[y.role]) || name(x, y);
  return (ROLE_ORDER[x.role] - ROLE_ORDER[y.role]) || name(x, y);
}
function folderTree(accId) {
  const fs = STATE.folders.filter(f => f.account_id === accId), byPath = new Map(fs.map(f => [f.path, { f, kids: [] }])), roots = [];
  for (const n of byPath.values()) {
    const d = n.f.delim || "/", i = n.f.path.lastIndexOf(d), parent = i > 0 ? byPath.get(n.f.path.slice(0, i)) : null;
    (parent ? parent.kids : roots).push(n);
  }
  const srt = list => { list.sort((a, b) => folderCmp(a.f, b.f)); list.forEach(n => srt(n.kids)); return list; };
  return srt(roots);
}
const flatTree = nodes => nodes.flatMap(n => [n.f, ...flatTree(n.kids)]);
function setCol(k, v) { if (v) FCOL[k] = 1; else delete FCOL[k]; store.set("fcol", FCOL); renderFolders(); }
function renderFolders() {
  if (!STATE) return;
  const unifiedUnread = STATE.folders.filter(f => f.role === "inbox").reduce((a, f) => a + f.unread, 0);
  const totalUnread = STATE.folders.filter(f => !["trash", "junk", "sent", "drafts"].includes(f.role)).reduce((a, f) => a + f.unread, 0);
  const fi = (id, icon, name, u, extra = "", fid = "", tog = "") => `<div class="fi${CURF === id ? " on" : ""}" data-f="${esc(id)}"${fid ? ` data-fid="${fid}" draggable="true"` : ""} ${extra} tabindex="0">${tog}<span>${icon}</span><span class="nm">${esc(name)}</span>${u ? `<span class="u">${u}</span>` : ""}${fid ? `<button class="more" data-fmenu="${fid}" aria-label="Folder menu">⋯</button>` : ""}</div>`;
  const sec = (key, label, extra = "", attrs = "") => `<div class="sec" data-sec="${esc(key)}" role="button" tabindex="0" aria-expanded="${!FCOL[key]}" ${attrs}><span class="tog">${FCOL[key] ? "▸" : "▾"}</span>${extra}<span class="nm">${esc(label)}</span></div>`;
  let h = sec("sec:unified", t("unified"), "", `title="${esc(t("unifiedHelp"))}"`);
  if (!FCOL["sec:unified"]) h += fi("unified:inbox", "📥", t("allInboxes"), unifiedUnread) + fi("unread", "●", t("unreadF"), totalUnread) + fi("starred", "★", t("starredF"), 0) + fi("drafts", "📝", t("draftsF"), (STATE.drafts + STATE.outbox.length) || "");
  if (TAGS().length) { h += sec("sec:tags", t("tagsF")); if (!FCOL["sec:tags"]) h += TAGS().map(tg => fi("tag:" + tg.key, `<span class="dot" style="background:${esc(tg.color)}"></span>`, tg.label, 0)).join(""); }
  const walk = (nodes, depth) => nodes.map(n => {
    const f = n.f, k = "f:" + f.id, has = n.kids.length, col = !!FCOL[k];
    const kidsUnread = col ? flatTree(n.kids).reduce((a, x) => a + x.unread, 0) : 0;
    const tog = has ? `<button class="ftog" data-ftog="${f.id}" aria-label="${col ? "Expand" : "Collapse"}" aria-expanded="${!col}">${col ? "▸" : "▾"}</button>` : `<span class="ftog"></span>`;
    return fi(String(f.id), ROLE_ICON[f.role] || "📁", f.name, (f.unread + kidsUnread) || "", `style="padding-left:${4 + depth * 14}px"`, f.id, tog) + (has && !col ? walk(n.kids, depth + 1) : "");
  }).join("");
  for (const a of STATE.accounts) {
    if (!STATE.folders.some(f => f.account_id === a.id) && a.kind !== "imap") continue;
    const k = "acc:" + a.id, unread = FCOL[k] ? STATE.folders.filter(f => f.account_id === a.id).reduce((x, f) => x + f.unread, 0) : 0;
    h += sec(k, a.name + (!a.enabled ? " (off)" : ""), `<span class="dot" style="background:${esc(a.color)}"></span>`, `data-accsec="${a.id}" draggable="true"`)
      .replace("</div>", `${a.last_error ? `<span title="${esc(a.last_error)}" style="color:var(--bad)">⚠</span>` : ""}${unread ? `<span class="u">${unread}</span>` : ""}</div>`);
    if (!FCOL[k]) h += walk(folderTree(a.id), 0);
  }
  if (!STATE.accounts.some(a => a.kind === "imap")) h += `<div class="hint" style="padding:10px">${esc(t("noAccounts"))}</div>`;
  $("ftree").innerHTML = h;
}
$("ftree").addEventListener("click", e => {
  const mb = e.target.closest("[data-fmenu]"); if (mb) { e.stopPropagation(); folderMenu(mb, +mb.dataset.fmenu); return; }
  const tg = e.target.closest("[data-ftog]"); if (tg) { e.stopPropagation(); const k = "f:" + tg.dataset.ftog; setCol(k, !FCOL[k]); return; }
  const sc = e.target.closest("[data-sec]"); if (sc) { setCol(sc.dataset.sec, !FCOL[sc.dataset.sec]); return; }
  const el = e.target.closest("[data-f]"); if (!el) return;
  selectFolder(el.dataset.f);
});
$("ftree").addEventListener("keydown", e => {
  const sc = e.target.closest("[data-sec]"); if (sc && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setCol(sc.dataset.sec, !FCOL[sc.dataset.sec]); return; }
  const fid = e.target.dataset && e.target.dataset.fid;
  if (fid && (e.key === "ArrowLeft" || e.key === "ArrowRight") && e.target.querySelector("[data-ftog]")) { setCol("f:" + fid, e.key === "ArrowLeft"); $("ftree").querySelector(`[data-fid="${fid}"]`)?.focus(); return; }
  if (fid && e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); moveFolder(+fid, e.key === "ArrowUp" ? -1 : 1); return; }
  if (e.key === "Enter" && e.target.dataset.f) selectFolder(e.target.dataset.f);
});
$("ftree").addEventListener("contextmenu", e => { const el = e.target.closest("[data-fid]"); if (el) { e.preventDefault(); folderMenu({ getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, bottom: e.clientY }) }, +el.dataset.fid); } });
/* drag: messages onto folders (move/copy), folders onto folders (re-arrange), account headers onto account headers */
$("ftree").addEventListener("dragstart", e => {
  const ac = e.target.closest("[data-accsec]"); if (ac) { DRAGA = +ac.dataset.accsec; e.dataTransfer.setData("application/x-mygsmail-acc", String(DRAGA)); e.dataTransfer.effectAllowed = "move"; return; }
  const el = e.target.closest("[data-fid]"); if (el) { DRAGF = +el.dataset.fid; e.dataTransfer.setData("application/x-mygsmail-folder", String(DRAGF)); e.dataTransfer.effectAllowed = "move"; }
});
$("ftree").addEventListener("dragend", () => { DRAGF = DRAGA = null; $$("#ftree .drop").forEach(x => x.classList.remove("drop")); });
$("ftree").addEventListener("dragover", e => {
  const ty = e.dataTransfer.types;
  if (ty.includes("application/x-mygsmail-acc")) { const ac = e.target.closest("[data-accsec]"); if (ac && +ac.dataset.accsec !== DRAGA) { e.preventDefault(); ac.classList.add("drop"); } return; }
  const el = e.target.closest("[data-fid]"); if (!el) return;
  if (ty.includes("application/x-mygsmail") || (ty.includes("application/x-mygsmail-folder") && DRAGF && DRAGF !== +el.dataset.fid && FOLDER(DRAGF).account_id === FOLDER(+el.dataset.fid).account_id)) { e.preventDefault(); el.classList.add("drop"); }
});
$("ftree").addEventListener("dragleave", e => { const el = e.target.closest("[data-fid],[data-accsec]"); el && !el.contains(e.relatedTarget) && el.classList.remove("drop"); });
$("ftree").addEventListener("drop", guard(async e => {
  const ty = e.dataTransfer.types;
  if (ty.includes("application/x-mygsmail-acc")) {
    const ac = e.target.closest("[data-accsec]"); if (!ac) return; e.preventDefault();
    const ids = STATE.accounts.map(a => a.id).filter(i => i !== DRAGA), at = ids.indexOf(+ac.dataset.accsec); ids.splice(at, 0, DRAGA);
    await api("accounts/order", { ids }); await loadState(); renderFolders(); return;
  }
  const el = e.target.closest("[data-fid]"); if (!el) return; e.preventDefault(); el.classList.remove("drop");
  if (ty.includes("application/x-mygsmail-folder")) { await placeFolder(DRAGF, +el.dataset.fid); return; }
  const ids = JSON.parse(e.dataTransfer.getData("application/x-mygsmail") || "[]"); if (!ids.length) return;
  const r = await api("move", { ids, folder: +el.dataset.fid, copy: e.ctrlKey }); toast(`${t("moved")}: ${r.n}`); await afterChange();
}));
async function saveFolderOrder(accId, list) {
  await api("folders/order", { ids: list.map(f => f.id) });
  if (FSORT !== "manual") { FSORT = "manual"; store.set("fsort", FSORT); toast(t("fsNowManual")); }
  await loadState(); renderFolders();
}
async function placeFolder(src, target) {  // put src right before target (display order of its account)
  const a = FOLDER(src).account_id, list = flatTree(folderTree(a)).filter(f => f.id !== src);
  list.splice(list.findIndex(f => f.id === target), 0, FOLDER(src));
  await saveFolderOrder(a, list);
}
const moveFolder = guard(async (fid, dir) => {  // swap with previous/next sibling
  const f = FOLDER(fid), a = f.account_id, d = f.delim || "/", parent = f.path.includes(d) ? f.path.slice(0, f.path.lastIndexOf(d)) : null;
  const list = flatTree(folderTree(a)), sib = list.filter(x => (x.path.includes(d) ? x.path.slice(0, x.path.lastIndexOf(d)) : null) === parent && STATE.folders.some(y => y.id === x.id));
  const i = sib.findIndex(x => x.id === fid), j = i + dir; if (j < 0 || j >= sib.length) return;
  const sub = x => list.filter(y => y.id === x.id || y.path.startsWith(x.path + d));  // folder + its subtree
  const A = sub(sib[Math.min(i, j)]), B = sub(sib[Math.max(i, j)]), start = list.indexOf(A[0]);
  list.splice(start, A.length + B.length, ...B, ...A);
  await saveFolderOrder(a, list);
});
function folderPaneMenu(anchor) {
  popMenu(anchor, [{ header: t("fsSort") }, ...FSORTS().map(([k, l]) => ({ label: (FSORT === k ? "✓ " : "   ") + l, run: () => { FSORT = k; store.set("fsort", k); renderFolders(); } })), "-",
    { label: t("expandAll"), icon: "▾", run: () => { FCOL = {}; store.set("fcol", FCOL); renderFolders(); } },
    { label: t("collapseAll"), icon: "▸", run: () => { FCOL = {}; STATE.folders.forEach(f => { FCOL["f:" + f.id] = 1; }); STATE.accounts.forEach(a => { FCOL["acc:" + a.id] = 1; }); FCOL["sec:tags"] = 1; store.set("fcol", FCOL); renderFolders(); } },
    { label: t("collapseSub"), icon: "▹", run: () => { STATE.folders.forEach(f => { FCOL["f:" + f.id] = 1; }); store.set("fcol", FCOL); renderFolders(); } },
    "-", { label: t("cleanSpamAll"), icon: "🧹", run: () => openSpamCleaner(null) }, { label: t("subsT"), icon: "📰", run: openSubscriptions },
    { label: t("newFolder"), icon: "＋", run: () => $("btnNewFolder").click() }]);
}
function selectFolder(id) {
  CURF = id; store.set("folder", id); OFFSET = 0; SEL.clear(); $("mail").dataset.pane = "list";
  renderFolders(); loadList();
}
function folderTitle() {
  if (CURF === "unified:inbox") return t("allInboxes"); if (CURF === "unread") return t("unreadF"); if (CURF === "starred") return t("starredF");
  if (CURF === "drafts") return t("draftsF"); if (CURF.startsWith("tag:")) return tagLabel(CURF.slice(4));
  if (CURF === "") return `${t("searchResults")} — ${t("all")}`;
  const f = FOLDER(+CURF); return f.name ? `${f.name} — ${ACC(f.account_id).name || ""}` : "";
}
function folderMenu(anchor, fid) {
  const f = FOLDER(fid), a = ACC(f.account_id);
  const items = [
    { label: t("syncFolder"), icon: "⟳", run: guard(async () => { if (a.kind === "imap") { await api("sync", { account: a.id, folder: fid }); pollSync(); } }) },
    { label: t("markAllRead"), icon: "✓", run: guard(async () => { await api("folder/markread", { id: fid }); await afterChange(); }) },
    { label: t("newSubfolder"), icon: "＋", run: guard(async () => { const n = await askText(t("newSubfolder"), t("folderName")); if (n) { await api("folder/create", { account: a.id, parent: fid, name: n }); await afterChange(); } }) }];
  if (["other", "archive"].includes(f.role)) items.push({ label: t("rename"), icon: "✎", run: guard(async () => { const n = await askText(t("rename"), t("folderName"), f.name); if (n) { await api("folder/rename", { id: fid, name: n }); await afterChange(); } }) });
  if (f.role === "other") items.push({ label: t("delete"), icon: "🗑", run: guard(async () => { if (confirm(`${t("delete")} “${f.name}”? ${t("confirmDelete")}`)) { await api("folder/delete", { id: fid }); if (CURF === String(fid)) CURF = "unified:inbox"; await afterChange(); } }) });
  items.push("-", { label: t("moveUp"), icon: "↑", run: () => moveFolder(fid, -1) }, { label: t("moveDown"), icon: "↓", run: () => moveFolder(fid, 1) });
  if (!["junk", "trash", "sent", "drafts", "outbox"].includes(f.role)) items.push({ label: t("cleanSpamHere"), icon: "🧹", run: () => openSpamCleaner(fid) });
  if (["trash", "junk"].includes(f.role)) items.push({ label: t("emptyFolder") + " " + f.name, icon: "⌫", run: guard(async () => { if (confirm(t("confirmDelete"))) { await api("folder/empty", { id: fid }); await afterChange(); } }) });
  popMenu(anchor, items);
}
$("btnNewFolder").addEventListener("click", guard(async () => {
  const f = /^\d+$/.test(CURF) ? FOLDER(+CURF) : null;
  const acc = f ? ACC(f.account_id) : (STATE.accounts.find(a => a.kind === "imap") || STATE.accounts.find(a => a.kind === "local"));
  const n = await askText(`${t("newFolder")} — ${acc.name}`, t("folderName")); if (!n) return;
  await api("folder/create", { account: acc.id, name: n }); await afterChange();
}));

/* ===== Message list ===== */
async function loadList(append) {
  if (!append) { OFFSET = 0; ITEMS = []; }
  $("mlTitle").textContent = folderTitle();
  $("bulk").hidden = CURF === "drafts"; $("draftBar").hidden = true;
  if (CURF === "drafts") return renderDrafts();
  const r = await api(`messages?folder=${encodeURIComponent(CURF)}&quick=${QF}&sort=${SORT}&q=${encodeURIComponent(QUERY)}&offset=${OFFSET}&limit=${SV.page_size || 100}`);
  ITEMS = append ? ITEMS.concat(r.items) : r.items; OFFSET = ITEMS.length;
  $("mlCount").textContent = r.total; $("mlMore").hidden = ITEMS.length >= r.total;
  renderList();
}
function renderList() {
  const ul = $("ml");
  if (!ITEMS.length) { ul.innerHTML = `<li class="empty">${esc(t("noResults"))}</li>`; updBulk(); return; }
  const showAcc = CURF === "unified:inbox" || CURF === "unread" || CURF === "starred" || CURF.startsWith("tag:");
  const isSent = /^\d+$/.test(CURF) && ["sent", "drafts", "outbox"].includes(FOLDER(+CURF).role);
  ul.innerHTML = ITEMS.map(m => {
    const who = isSent ? (m.to.map(x => x.name || x.email).join(", ") || "—") : (m.from_name || m.from_addr || "—");
    const tags = m.tags.map(k => `<span class="dot" title="${esc(tagLabel(k))}" style="background:${esc(tagColor(k))}"></span>`).join("");
    return `<li class="mi${m.seen ? "" : " unread"}${SEL.has(m.id) ? " sel" : ""}${CURMSG && CURMSG.id === m.id ? " cur" : ""}" data-id="${m.id}" draggable="true">
      <input type="checkbox" data-ck ${SEL.has(m.id) ? "checked" : ""} aria-label="Select">
      <button class="star${m.flagged ? " on" : ""}" data-star aria-label="Star">${m.flagged ? "★" : "☆"}</button>
      <span class="fr">${showAcc ? `<span class="dot" style="background:${esc(ACC(m.account_id).color)}"></span> ` : ""}${esc(who)}</span>
      <span class="dt">${m.has_att ? "📎 " : ""}${m.answered ? "↩ " : ""}${esc(fmtMsgDate(m.date))}</span>
      <span class="sb">${tags} ${esc(m.subject || t("noSubject"))}${m.thread_n > 1 ? ` <span class="pill">${m.thread_n}</span>` : ""}</span>
      <span class="sn">${esc(m.snippet || "")}</span></li>`;
  }).join("");
  updBulk();
}
async function renderDrafts() {
  const ds = await api("drafts");
  const failed = ds.filter(d => d.error && !d.outbox_id).length, outFailed = ds.filter(d => d.error && d.outbox_id).length;
  $("mlCount").textContent = ds.length; $("mlMore").hidden = true;
  $("draftBar").hidden = !(failed || outFailed);
  $("draftBar").innerHTML = `<span style="color:var(--bad)">⚠ ${failed + outFailed} ${esc(t("failedN"))}</span><span class="sp"></span>${failed ? `<button class="btn mini primary" id="resendAll">${esc(t("resendAll"))}</button>` : ""}${outFailed ? `<button class="btn mini" id="outboxAll">${esc(t("sendOutbox"))}</button>` : ""}`;
  const ra = $("resendAll"); if (ra) ra.onclick = guard(async () => { const r = await api("draft/resend", { all: true }); resendReport(r); await afterChange(); });
  const oa = $("outboxAll"); if (oa) oa.onclick = guard(async () => { const r = await api("outbox/send", {}); toast(r.left ? `${r.left} ${t("outboxN")}` : t("sent")); await afterChange(); });
  $("ml").innerHTML = ds.length ? ds.map((d, i) => `<li class="mi${d.error ? " failed" : ""}" data-draft="${i}" title="${esc(d.error || "")}"><span></span><span>${d.error ? "⚠" : d.outbox_id ? "📮" : "📝"}</span><span class="fr">${esc(d.to || "—")}</span>
    <span class="dt">${esc(fmtMsgDate(d.failed_at || d.updated))}</span><span class="sb">${d.error ? `<span class="chip" style="color:var(--bad);border-color:var(--bad)">${esc(d.outbox_id ? t("outboxFailed") : t("notSentShort"))}</span> ` : ""}${esc(d.subject || t("noSubject"))}</span>
    <span class="sn">${d.error ? `<span style="color:var(--bad)">${esc(d.error)}</span>` : esc((d.text || "").slice(0, 120))}</span></li>`).join("")
    : `<li class="empty">${esc(t("noResults"))}</li>`;
  $("ml").onclick = e => { const li = e.target.closest("[data-draft]"); if (!li) return; const d = ds[+li.dataset.draft]; draftMenu(li, d); };
}
function resendReport(r) {
  const v = Object.values(r), ok = v.filter(x => x.sent).length, bad = v.filter(x => !x.sent);
  if (ok) toast(`${t("sent")}: ${ok}`); if (bad.length) toast(`${t("notSent")} ${bad[0].error}`, 7000);
}
function draftMenu(li, d) {
  const items = [];
  if (d.outbox_id) items.push({ label: t("sendThisNow"), icon: "📤", run: guard(async () => { const r = await api("outbox/send", { id: d.outbox_id }); r.error ? toast(`${t("notSent")} ${r.error}`, 7000) : toast(t("sent")); await afterChange(); }) });
  else items.push({ label: d.error ? t("resend") : t("sendThisNow"), icon: "📤", run: guard(async () => { const r = await api("draft/resend", { id: d.id }); resendReport(r); await afterChange(); }) });
  items.push({ label: t("edit"), icon: "✎", run: guard(async () => {  // the list omits attachment data; load this one in full
    const full = await api(d.outbox_id ? `drafts?outbox_id=${d.outbox_id}` : `drafts?id=${d.id}`); openCompose({ draft: full[0] || d }); }) });
  if (d.outbox_id) items.push({ label: t("delete"), icon: "🗑", run: guard(async () => { await api("outbox/delete", { id: d.outbox_id }); await afterChange(); }) });
  else items.push({ label: t("delete"), icon: "🗑", run: guard(async () => { if (!confirm(t("delQ"))) return; await api("draft/delete", { id: d.id }); await afterChange(); }) });
  popMenu(li, items);
}
$("ml").addEventListener("click", e => {
  if (CURF === "drafts") return;
  const li = e.target.closest("[data-id]"); if (!li) return; const id = +li.dataset.id;
  if (e.target.closest("[data-star]")) { const m = ITEMS.find(x => x.id === id); setFlag([id], { flagged: !m.flagged }); return; }
  if (e.target.closest("[data-ck]")) { e.target.checked ? SEL.add(id) : SEL.delete(id); LASTCLICK = id; li.classList.toggle("sel", e.target.checked); updBulk(); return; }
  if (e.shiftKey && LASTCLICK) { const a = ITEMS.findIndex(x => x.id === LASTCLICK), b = ITEMS.findIndex(x => x.id === id); ITEMS.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => SEL.add(x.id)); renderList(); return; }
  if (e.ctrlKey || e.metaKey) { SEL.has(id) ? SEL.delete(id) : SEL.add(id); LASTCLICK = id; renderList(); return; }
  SEL.clear(); LASTCLICK = id; openMessage(id);
});
$("ml").addEventListener("dragstart", e => {
  const li = e.target.closest("[data-id]"); if (!li) return; const id = +li.dataset.id;
  const ids = SEL.has(id) ? [...SEL] : [id];
  e.dataTransfer.setData("application/x-mygsmail", JSON.stringify(ids)); e.dataTransfer.effectAllowed = "copyMove";
});
function updBulk() {
  const n = SEL.size; $("selN").textContent = n; $("bulk").hidden = CURF === "drafts" || (!n && ITEMS.length === 0);
  $$("#bulk [data-bulk]").forEach(b => b.disabled = !n);
  $("selAll").checked = n > 0 && n === ITEMS.length;
}
$("selAll").addEventListener("change", e => { SEL = new Set(e.target.checked ? ITEMS.map(x => x.id) : []); renderList(); });
$("mlMore").addEventListener("click", guard(() => loadList(true)));
$("mlSort").addEventListener("change", e => { SORT = e.target.value; loadList(); });
$("mlSearch").addEventListener("input", debounce(e => { QUERY = e.target.value.trim(); loadList(); }, 300));
$$("#qf button").forEach(b => b.addEventListener("click", () => { QF = b.dataset.q; $$("#qf button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); loadList(); }));
$$("[data-pane-go]").forEach(b => b.addEventListener("click", () => $("mail").dataset.pane = b.dataset.paneGo));

/* ===== Actions ===== */
async function afterChange() { await loadState(); renderFolders(); if (CURVIEW === "mail") await loadList(); }
const setFlag = guard(async (ids, f) => {
  await api("flags", { ids, ...f });
  ITEMS.forEach(m => { if (ids.includes(m.id)) { if ("seen" in f) m.seen = f.seen ? 1 : 0; if ("flagged" in f) m.flagged = f.flagged ? 1 : 0; } });
  if (CURMSG && ids.includes(CURMSG.id)) { if ("seen" in f) CURMSG.seen = f.seen ? 1 : 0; if ("flagged" in f) CURMSG.flagged = f.flagged ? 1 : 0; renderReaderHead(); }
  renderList(); loadState().then(renderFolders);
});
function nextAfter(ids) { const idx = ITEMS.findIndex(x => ids.includes(x.id)); const rest = ITEMS.filter(x => !ids.includes(x.id)); return rest[Math.min(idx, rest.length - 1)]; }
const doAction = guard(async (kind, ids, arg) => {
  if (!ids.length) return;
  const nxt = CURMSG && ids.includes(CURMSG.id) ? nextAfter(ids) : null;
  if (kind === "delete") {
    const permanent = ids.every(id => { const m = ITEMS.find(x => x.id === id) || CURMSG; return m && ["trash"].includes(FOLDER(m.folder_id).role); });
    if (permanent && SV.confirm_delete && !confirm(t("confirmDelete"))) return;
    $("sbStatus").textContent = "…"; const r = await api("delete", { ids }); toast(`${t("deleted")}: ${r.n}`);
  } else if (kind === "archive") { const r = await api("archive", { ids }); toast(`${t("archive")}: ${r.n}`); }
  else if (kind === "junk") { await api("junk", { ids, junk: arg !== false }); toast(arg === false ? t("notJunk") : t("junk")); }
  else if (kind === "move") { const r = await api("move", { ids, folder: arg }); toast(`${t("moved")}: ${r.n}`); }
  SEL.clear();
  if (CURMSG && ids.includes(CURMSG.id)) { CURMSG = null; $("reader").innerHTML = `<div class="empty">${esc(t("noMessage"))}</div>`; }
  await afterChange();
  if (nxt && ITEMS.find(x => x.id === nxt.id)) openMessage(nxt.id);
});
function tagMenu(anchor, ids) {
  const cur = new Set(ids.flatMap(id => (ITEMS.find(x => x.id === id) || CURMSG || { tags: [] }).tags || []));
  popMenu(anchor, TAGS().map(tg => {
    const on = cur.has(tg.key);
    return { label: (on ? "✓ " : "   ") + tg.label, icon: `<span class="dot" style="background:${esc(tg.color)}"></span>`, run: guard(async () => {
      await api("flags", on ? { ids, remove_tags: [tg.key] } : { ids, add_tags: [tg.key] }); await afterChange(); if (CURMSG && ids.includes(CURMSG.id)) openMessage(CURMSG.id, true); }) };
  }));
}
function moveMenu(anchor, ids) {
  const items = [];
  for (const a of STATE.accounts) {
    const fs = STATE.folders.filter(f => f.account_id === a.id && !f.noselect); if (!fs.length) continue;
    items.push({ header: a.name }); fs.sort((x, y) => (ROLE_ORDER[x.role] - ROLE_ORDER[y.role]) || x.path.localeCompare(y.path))
      .forEach(f => items.push({ label: f.path, icon: ROLE_ICON[f.role], run: () => doAction("move", ids, f.id) }));
  }
  popMenu(anchor, items);
}
$("bulk").addEventListener("click", e => {
  const b = e.target.closest("[data-bulk]"); if (!b) return; const ids = [...SEL]; const k = b.dataset.bulk;
  if (k === "read") setFlag(ids, { seen: true }); else if (k === "unread") setFlag(ids, { seen: false });
  else if (k === "star") setFlag(ids, { flagged: !ids.every(id => (ITEMS.find(x => x.id === id) || {}).flagged) });
  else if (k === "tag") tagMenu(b, ids); else if (k === "move") moveMenu(b, ids); else doAction(k, ids);
});

/* ===== Reader ===== */
let READ_TIMER = null, REMOTE_ON = false;
async function openMessage(id, keepRemote) {
  clearTimeout(READ_TIMER);
  $("reader").innerHTML = `<div class="empty">…</div>`; $("mail").dataset.pane = "reader";
  const m = await api(`message?id=${id}`).catch(e => { toast(e.message); return null; }); if (!m) return;
  CURMSG = m; if (!keepRemote) REMOTE_ON = SV.remote_content === "always" || m.trust_remote;
  if (SV.remote_content === "never") REMOTE_ON = false;
  renderReader(); renderList();
  if (!m.seen && SV.mark_read_delay >= 0) READ_TIMER = setTimeout(() => { if (CURMSG && CURMSG.id === id) setFlag([id], { seen: true }); }, SV.mark_read_delay * 1000);
}
/* Person with a small contact icon: ＋ adds to Contacts (pre-filled), 👤 opens the existing card */
function personHTML(x, showAddr) {
  const m = CURMSG, em = (x.email || "").toLowerCase(), k = m.known && m.known[em];
  const label = showAddr ? `<b>${esc(x.name || x.email)}</b>${x.name ? ` &lt;${esc(x.email)}&gt;` : ""}` : `<span title="${esc(x.email)}">${esc(x.name || x.email)}</span>`;
  if (!em || (m.mine || []).includes(em)) return label;
  const btn = k && !k.collected
    ? `<button class="cbtn on" data-showc="${k.id}" title="${esc(t("inContacts"))}" aria-label="${esc(t("inContacts"))}: ${esc(x.email)}">👤</button>`
    : `<button class="cbtn" data-addc="${esc(em)}" data-nm="${esc(x.name || "")}" title="${esc(t("addContact"))}" aria-label="${esc(t("addContact"))}: ${esc(x.email)}">＋</button>`;
  return `<span class="person">${label}${btn}</span>`;
}
const addrHTML = arr => arr.map(x => personHTML(x)).join(", ");
/* Pre-fill a contact card from what the message tells us (name, e-mail, where it came from) */
function contactFromMessage(email, name) {
  const m = CURMSG;
  let nm = (name || "").replace(/^["']|["']$/g, "").trim();
  if (!nm || nm.toLowerCase() === email) {  // no display name: "john.smith@" -> "John Smith" (editable guess)
    const lp = email.split("@")[0];
    nm = /^[a-z]+[._-][a-z]+$/i.test(lp) ? lp.split(/[._-]/).map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ") : "";
  }
  let first = "", last = "";
  if (nm.includes(",")) { [last, first] = nm.split(",", 2).map(x => x.trim()); nm = `${first} ${last}`.trim(); }
  else if (nm) { const p = nm.split(/\s+/); first = p.shift(); last = p.join(" "); }
  editContact({ name: nm || email, first, last, email, book_id: STATE.books[0].id,
    notes: `${t("addedFrom")}: “${m.subject || t("noSubject")}” · ${new Date(m.date * 1000).toLocaleDateString(LOC())}` });
}
function renderReaderHead() {
  const m = CURMSG; if (!m) return; const h = $("rhead"); if (!h) return;
  h.innerHTML = `<div class="row"><button class="btn mini back-btn" data-pane-go="list">◀</button><h2 style="flex:1;min-width:0">${esc(m.subject || t("noSubject"))}</h2>
      <button class="star${m.flagged ? " on" : ""}" id="rStar" aria-label="Star" style="font-size:1.2rem">${m.flagged ? "★" : "☆"}</button></div>
    <div class="row" style="gap:10px;flex-wrap:nowrap"><span class="avatar" style="background:${hue(m.from_addr)}">${esc(initials(m.from_name || m.from_addr))}</span>
      <div class="addr" style="min-width:0">${personHTML({ name: m.from_name, email: m.from_addr }, true)}<br>
        ${esc(t("to"))}: ${addrHTML(m.to)}${m.cc.length ? `<br>Cc: ${addrHTML(m.cc)}` : ""}<br>${esc(fmtFull(m.date))} · ${esc(m.folder_name)} · ${esc(ACC(m.account_id).name || "")}</div></div>
    <div class="row">${m.tags.map(k => `<span class="chip"><span class="dot" style="background:${esc(tagColor(k))}"></span>${esc(tagLabel(k))}</span>`).join("")}</div>
    <div class="row noprint">
      <button class="btn mini primary" id="rReply">${esc(t("reply"))}</button><button class="btn mini" id="rReplyAll">${esc(t("replyAll"))}</button><button class="btn mini" id="rFwd">${esc(t("forward"))}</button>
      <button class="btn mini" id="rArch">${esc(t("archive"))}</button><button class="btn mini" id="rJunk">${esc(m.folder_role === "junk" ? t("notJunk") : t("junk"))}</button>
      <button class="btn mini danger" id="rDel">${esc(t("delete"))}</button><button class="btn mini" id="rTag">${esc(t("tag"))}</button><button class="btn mini" id="rMore">${esc(t("more"))}</button></div>`;
  $$("[data-pane-go]", h).forEach(b => b.onclick = () => $("mail").dataset.pane = b.dataset.paneGo);
  $("rStar").onclick = () => setFlag([m.id], { flagged: !m.flagged });
  $("rReply").onclick = () => replyTo("reply"); $("rReplyAll").onclick = () => replyTo("all"); $("rFwd").onclick = () => replyTo("fwd");
  $("rArch").onclick = () => doAction("archive", [m.id]); $("rDel").onclick = () => doAction("delete", [m.id]);
  $("rJunk").onclick = () => doAction("junk", [m.id], m.folder_role !== "junk");
  $("rTag").onclick = e => tagMenu(e.currentTarget, [m.id]);
  $("rMore").onclick = e => popMenu(e.currentTarget, [
    { label: m.seen ? t("markAsUnread") : t("markAsRead"), icon: "●", run: () => { clearTimeout(READ_TIMER); setFlag([m.id], { seen: !m.seen }); } },
    { label: t("move"), icon: "→", run: () => moveMenu(e.target, [m.id]) },
    { label: t("toTask"), icon: "☑", run: () => editTask({ title: m.subject, notes: `${t("from")}: ${m.from_name} <${m.from_addr}>\n${fmtFull(m.date)}\n\n${(m.text || "").slice(0, 2000)}`, message_id: m.id }) },
    { label: t("toEvent"), icon: "📅", run: () => editEvent({ title: m.subject, description: (m.text || "").slice(0, 2000) }) },
    "-", { label: t("viewSource"), icon: "⇩", run: () => openUrl(dl(`raw?id=${m.id}`)) }, { label: t("printMsg"), icon: "⎙", run: printView }]);
  h.onclick = e => {
    const a = e.target.closest("[data-addc]"); if (a) { e.stopPropagation(); contactFromMessage(a.dataset.addc, a.dataset.nm); return; }
    const sc = e.target.closest("[data-showc]"); if (sc) { e.stopPropagation(); setView("contacts"); CBOOK = ""; CCUR = { id: +sc.dataset.showc }; renderContacts(); }
  };
}
function renderReader() {
  const m = CURMSG;
  const remoteBar = m.has_remote && !REMOTE_ON && SV.remote_content !== "never" ? `<div class="warnbox row noprint" style="margin:8px 14px 0">🛡 ${esc(t("remoteBlocked"))}<span class="sp"></span><button class="btn mini" id="rRemote">${esc(t("loadRemote"))}</button><button class="btn mini" id="rTrust">${esc(t("alwaysSender"))}</button></div>` : "";
  const sub = m.subscription;
  const thread = m.thread_items.length > 1 ? `<div class="thread noprint"><div class="label">${esc(t("conversation"))} (${m.thread_items.length})</div>${m.thread_items.map(x => `<div data-tm="${x.id}" class="${x.id === m.id ? "on" : ""}"><span class="mono" style="color:var(--muted)">${esc(fmtMsgDate(x.date))}</span><span>${esc(x.from_name || x.from_addr)}</span><span class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.snippet || "")}</span></div>`).join("")}</div>` : "";
  const atts = m.attachments.filter(a => !a.inline);
  $("reader").innerHTML = `<div class="rh" id="rhead"></div>${thread}${remoteBar}
    ${sub ? `<div class="row hint noprint" style="padding:6px 14px;border-bottom:1px solid var(--line)">📰 ${esc(t("subDetected"))} · ${esc(t("m_" + sub.method))}${sub.status ? ` · <b>${esc(t("st_" + sub.status))}</b>` : ""}<span class="sp"></span>
      ${sub.status === "done" ? "" : `<button class="btn mini" id="rUnsub">${esc(t("unsubscribe"))}</button>`}</div>` : ""}
    <div class="pb"><iframe id="msgFrame" sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" title="Message body"></iframe>
    ${atts.length ? `<div class="atts">${atts.map(a => `<a class="att" href="${esc(dl(`att?id=${m.id}&i=${a.i}`))}" download="${esc(a.name)}">📎 ${esc(a.name)} <span class="muted">${fmtSize(a.size)}</span></a>`).join("")}</div>` : ""}</div>`;
  renderReaderHead();
  $$("[data-tm]").forEach(x => x.onclick = () => openMessage(+x.dataset.tm));
  const ru = $("rUnsub"); if (ru) ru.onclick = () => unsubscribeFlow([m.subscription.key], m.from_name || m.from_addr, m.id);
  const rr = $("rRemote"); if (rr) rr.onclick = () => { REMOTE_ON = true; renderReader(); };
  const rt = $("rTrust"); if (rt) rt.onclick = guard(async () => { await api("trust", { addr: m.from_addr }); REMOTE_ON = true; renderReader(); });
  loadFrame();
}
function loadFrame() {
  const f = $("msgFrame"); if (!f || !CURMSG) return;
  f.onload = () => { try { const d = f.contentDocument; f.style.height = Math.max(200, d.documentElement.scrollHeight + 20) + "px"; } catch (e) { f.style.height = "70vh"; } };
  f.src = dl(`body?id=${CURMSG.id}&remote=${REMOTE_ON ? 1 : 0}&theme=${isDark() ? "dark" : "light"}`);
}
function reloadReader() { if (CURMSG && $("msgFrame")) loadFrame(); }

/* ===== Keyboard (Thunderbird-style) ===== */
document.addEventListener("keydown", e => {
  if (e.key === "F1") { e.preventDefault(); setView("help"); return; }
  if (e.key === "F5") { e.preventDefault(); syncNow(); return; }
  const typing = e.target.closest("input,textarea,select,[contenteditable=true]");
  if (typing || e.ctrlKey || e.metaKey || e.altKey || $$(".modal").some(x => !x.hidden)) return;
  if (CURVIEW !== "mail") { if (e.key === "n" || e.key === "N") { e.preventDefault(); openCompose({}); } return; }
  const k = e.key, ids = SEL.size ? [...SEL] : CURMSG ? [CURMSG.id] : [];
  const step = d => { const i = ITEMS.findIndex(x => CURMSG && x.id === CURMSG.id); const n = ITEMS[Math.max(0, Math.min(ITEMS.length - 1, i + d))]; if (n) { openMessage(n.id); $(`ml`).querySelector(`[data-id="${n.id}"]`)?.scrollIntoView({ block: "nearest" }); } };
  const map = { n: () => openCompose({}), r: () => CURMSG && replyTo("reply"), R: () => CURMSG && replyTo("all"), l: () => CURMSG && replyTo("fwd"),
    a: () => doAction("archive", ids), j: () => doAction("junk", ids), J: () => doAction("junk", ids, false), Delete: () => doAction("delete", ids), "#": () => doAction("delete", ids),
    s: () => ids.length && setFlag(ids, { flagged: !(CURMSG && CURMSG.flagged) }), m: () => ids.length && setFlag(ids, { seen: !(CURMSG && CURMSG.seen) }),
    f: () => step(1), ArrowDown: () => step(1), b: () => step(-1), ArrowUp: () => step(-1), "/": () => $("mlSearch").focus() };
  if (map[k]) { e.preventDefault(); map[k](); }
});

/* ===== Sync ===== */
let POLL = null, LAST_FINISHED = 0, SYNC_BUSY = 0, SR_OPEN = false;
/* Send / Receive: retrieve new mail for every account and send the Outbox, with a progress window */
const syncNow = guard(async full => {
  const fullRun = full === true || $("srFull").checked;
  openSR();
  const r = await api("sync", { full: fullRun });
  if (!r.started) toast(t("srAlready"));
  pollSync(); api("calendar/sync", {}).catch(() => {});
});
function openSR() { SR_OPEN = true; $("srPanel").hidden = false; $("srAuto").checked = store.get("srAuto", true); }
function closeSR() { SR_OPEN = false; $("srPanel").hidden = true; }
$("srClose").addEventListener("click", closeSR);
$("srHide").addEventListener("click", closeSR);
$("srAgain").addEventListener("click", () => syncNow());
$("srCancel").addEventListener("click", guard(async () => { await api("sync/cancel", {}); $("srCancel").disabled = true; }));
$("srAuto").addEventListener("change", e => store.set("srAuto", e.target.checked));
$("busy").addEventListener("click", () => { if (SYNC_BUSY) { openSR(); pollSync(); } });
const SR_ICON = { queued: "⏳", connecting: "🔌", syncing: "⟳", done: "✔", warning: "⚠", error: "✖", cancelled: "⏹" };
function renderSR(s) {
  const accs = Object.values(s.accounts || {}), ob = s.outbox || {};
  const secs = s.running ? (Date.now() / 1000 - s.started) : ((s.finished || 0) - (s.started || 0));
  const tot = accs.reduce((a, x) => a + (x.total || 0), 0) + (ob.total || 0), done = accs.reduce((a, x) => a + (x.done || 0), 0) + (ob.sent || 0) + (ob.failed || 0);
  const pct = tot ? Math.round(done * 100 / tot) : (s.running ? 5 : 100);
  $("srBar").style.width = pct + "%"; $("srBar").classList.toggle("run", !!s.running);
  const newN = accs.reduce((a, x) => a + (x.new || 0), 0);
  $("srTitle").textContent = s.running ? t("srRunning") : t("srDone");
  $("srSum").textContent = s.running ? `${done}/${tot || "…"} · ${secs.toFixed(1)} s` :
    `${t("srFinished")} ${Math.max(0, secs).toFixed(1)} s · ${newN} ${t("newMail")} · ${ob.sent || 0} ${t("srSent")}${ob.failed ? ` · ${ob.failed} ${t("srNotSent")}` : ""}`;
  const row = (icon, color, name, line, sub, p, err, cls) => `<div class="sr-row ${cls || ""}"><span class="sr-ic">${icon}</span>
    <div class="sr-main"><div class="row" style="gap:6px;flex-wrap:nowrap"><span class="dot" style="background:${esc(color || "var(--muted)")}"></span><b class="sr-nm">${esc(name)}</b><span class="sp"></span><span class="hint mono">${esc(sub || "")}</span></div>
      <div class="sr-mini"><i style="width:${p}%"></i></div><div class="hint sr-ln">${esc(line || "")}</div>${err ? `<div class="sr-err">${esc(err)}</div>` : ""}</div></div>`;
  let h = accs.map(a => {
    const p = a.total ? Math.round((a.done || 0) * 100 / a.total) : (["done", "warning", "error", "cancelled"].includes(a.status) ? 100 : 3);
    const line = a.status === "syncing" ? `${t("srChecking")} ${a.folder || ""}` : a.status === "connecting" ? t("srConnecting") : a.status === "queued" ? t("srQueued")
      : a.status === "error" ? t("srFailed") : a.status === "cancelled" ? t("srCancelled") : `${t("srUpToDate")}${a.skipped ? ` · ${a.skipped} ${t("srUnchanged")}` : ""}`;
    const sub = a.total ? `${a.done || 0}/${a.total} ${t("folders").toLowerCase()}${a.new ? ` · +${a.new}` : ""}` : (a.new ? `+${a.new}` : "");
    return row(SR_ICON[a.status] || "•", a.color, a.name, line, sub, p, a.error, a.status === "syncing" || a.status === "connecting" ? "spin" : a.status);
  }).join("");
  const obLine = ob.status === "sending" ? `${t("srSending")} ${ob.current ? "“" + ob.current + "”" : ""}` : ob.status === "waiting" ? t("srQueued")
    : ob.total ? `${ob.sent || 0} ${t("srSent")}${ob.failed ? ` · ${ob.failed} ${t("srNotSent")}` : ""}` : t("srOutboxEmpty");
  h += row(ob.status === "sending" ? "⟳" : ob.failed ? "⚠" : ob.total ? "✔" : "📮", "var(--accent)", t("srOutbox"), obLine, ob.total ? `${(ob.sent || 0) + (ob.failed || 0)}/${ob.total}` : "",
    ob.total ? Math.round(((ob.sent || 0) + (ob.failed || 0)) * 100 / ob.total) : 100, (ob.errors || []).join("\n"), ob.status === "sending" ? "spin" : (ob.failed ? "warning" : "done"));
  $("srRows").innerHTML = h || `<div class="hint">${esc(t("noAccounts"))}</div>`;
  $("srCancel").hidden = !s.running; $("srCancel").disabled = !!s.cancel; $("srAgain").hidden = !!s.running;
  $("btnSR").classList.toggle("running", !!s.running);
}
function pollSync() {
  clearTimeout(POLL);
  const tick = async () => {
    let s; try { s = await api("sync"); } catch (e) { return; }
    if (SR_OPEN) renderSR(s);
    if (s.running) {
      const accs = Object.values(s.accounts || {}), cur = accs.find(a => a.status === "syncing") || accs.find(a => a.status === "connecting");
      const lbl = `${t("syncing")} ${cur ? cur.name + (cur.folder ? " / " + cur.folder : "") : (s.outbox && s.outbox.status === "sending" ? t("srOutbox") : "")}…`;
      $("sbStatus").textContent = lbl; $("btnSR").classList.add("running");
      if (SYNC_BUSY) BUSY.get(SYNC_BUSY).label = lbl; else SYNC_BUSY = busyStart(lbl);
      busyRender(); POLL = setTimeout(tick, SR_OPEN ? 400 : 1000); return;
    }
    if (SYNC_BUSY) { busyEnd(SYNC_BUSY); SYNC_BUSY = 0; }
    $("btnSR").classList.remove("running");
    $("sbStatus").textContent = t("ready");
    if (s.errors && s.errors.length) setErr(s.errors[0]);
    if (s.finished && s.finished !== LAST_FINISHED) {
      LAST_FINISHED = s.finished;
      if (s.new > 0) { toast(`${s.new} ${t("newMail")}`); notify(APP.name, `${s.new} ${t("newMail")}`); }
      await afterChange(); if (CURVIEW === "dash") renderDash();
      const bad = Object.values(s.accounts || {}).some(a => ["error", "warning"].includes(a.status)) || (s.outbox && s.outbox.failed);
      if (SR_OPEN && $("srAuto").checked && !bad) setTimeout(() => { if (SR_OPEN) closeSR(); }, 1800);
    }
  };
  tick();
}
function notify(title, body) {
  if (!SV.notify || !("Notification" in window) || Notification.permission !== "granted") return;
  try { new Notification(title, { body, icon: "/icon.svg" }); } catch (e) {}
}
VIEW_RENDER.mail = guard(async () => { if (!STATE) await loadState(); renderFolders(); await loadList(); });

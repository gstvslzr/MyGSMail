/* ===== Compose (Thunderbird-style write window) ===== */
let CMP = null; // {draft_id, reply_of, forward_of, in_reply_to, references, atts:[], dirty}
const sendAccounts = () => STATE.accounts.filter(a => a.kind === "imap");
const sigBody = s => esc(String(s || "").replace(/^--\s*\n/, "")).replace(/\n/g, "<br>");
function sigHTML(acc) { return acc && acc.signature ? `<p><br></p><div class="sig">-- <br>${sigBody(acc.signature)}</div>` : ""; }
function cleanQuoteHTML(h) {
  const doc = new DOMParser().parseFromString(`<div>${h}</div>`, "text/html");
  doc.querySelectorAll("style,script,link,meta,title,head,iframe,object,embed,form,input,button,svg").forEach(x => x.remove());
  doc.querySelectorAll("img").forEach(x => { if (!/^data:/i.test(x.getAttribute("src") || "")) x.remove(); });
  doc.querySelectorAll("*").forEach(el => { [...el.attributes].forEach(a => { if (!(el.tagName === "A" && a.name === "href") && !(el.tagName === "IMG" && a.name === "src")) el.removeAttribute(a.name); }); });
  return doc.body.firstChild.innerHTML;
}
const textToHTML = s => esc(s).replace(/\n/g, "<br>");
function openCompose(o) {
  if (!STATE) return;
  const accs = sendAccounts();
  if (!accs.length) { toast(t("composeFromLocal"), 4000); $("setModal").hidden = false; setTab("accounts"); return; }
  const d = o.draft || {};
  CMP = { draft_id: d.id || null, outbox_id: d.outbox_id || null, reply_of: o.reply_of || d.reply_of || null, forward_of: o.forward_of || d.forward_of || null,
    in_reply_to: o.in_reply_to || d.in_reply_to || "", references: o.references || d.references || "", atts: d.attachments || [], dirty: false };
  $("c-from").innerHTML = accs.map(a => `<option value="${a.id}">${esc(a.display_name ? `${a.display_name} <${a.email}>` : a.email)} — ${esc(a.name)}</option>`).join("");
  const accId = o.account || d.account || (accs.find(a => a.enabled) || accs[0]).id;
  $("c-from").value = accId;
  $("c-to").value = o.to || d.to || ""; $("c-cc").value = o.cc || d.cc || ""; $("c-bcc").value = d.bcc || ""; $("c-subject").value = o.subject || d.subject || "";
  $$(".ccrow").forEach(x => x.hidden = !($("c-cc").value || $("c-bcc").value));
  $("c-body").innerHTML = d.html != null ? d.html : (sigHTML(ACC(+accId)) + (o.quote || ""));
  $("c-err").hidden = !d.error; $("c-err").innerHTML = d.error ? `<b>${esc(t("notSent"))}</b> ${esc(d.error)}` : ""; $("cmpSaved").textContent = ""; renderAtts();
  $("cmpTitle").textContent = o.title || t("write");
  $("cmpModal").hidden = false;
  setTimeout(() => {
    if (!$("c-to").value) return $("c-to").focus();
    const ed = $("c-body"); ed.focus();
    if (!ed.firstChild || ed.firstChild.nodeName !== "P") ed.insertAdjacentHTML("afterbegin", "<p><br></p>");
    const r = document.createRange(); r.setStart(ed.firstChild, 0); r.collapse(true); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
  }, 30);
}
function replyTo(kind) {
  const m = CURMSG; if (!m) return;
  const mine = new Set(STATE.accounts.map(a => (a.email || "").toLowerCase()));
  const fmt = x => x.name ? `${x.name.includes(",") ? `"${x.name}"` : x.name} <${x.email}>` : x.email;
  const subj = (m.subject || "").replace(/^\s*((re|fwd?|rv|res)\s*:\s*)+/i, "");
  const when = new Date(m.date * 1000).toLocaleString(LOC(), { dateStyle: "medium", timeStyle: "short", hour12: !SV.time24 });
  const orig = m.html ? cleanQuoteHTML(m.html) : textToHTML(m.text || "");
  const acc = ACC(m.account_id).kind === "imap" ? m.account_id : undefined;
  if (kind === "fwd") {
    const hdr = `<p>-------- ${esc(t("fwdHeader"))} --------<br>${esc(t("subject"))}: ${esc(m.subject)}<br>${esc(t("from"))}: ${esc(fmt({ name: m.from_name, email: m.from_addr }))}<br>${esc(t("to"))}: ${esc(m.to.map(fmt).join(", "))}<br>${esc(when)}</p>`;
    openCompose({ account: acc, subject: "Fwd: " + subj, quote: `<p><br></p>${hdr}${orig}`, forward_of: m.id, title: t("forward") });
    return;
  }
  const replyAddr = (m.reply_to && m.reply_to.length ? m.reply_to : [{ name: m.from_name, email: m.from_addr }]);
  let to = replyAddr.filter(x => !mine.has(x.email.toLowerCase()) || kind !== "all");
  let cc = [];
  if (kind === "all") {
    const seen = new Set(to.map(x => x.email.toLowerCase()));
    cc = m.to.concat(m.cc).filter(x => { const k = x.email.toLowerCase(); if (mine.has(k) || seen.has(k)) return false; seen.add(k); return true; });
    if (!to.length && m.to.length) { to = m.to.filter(x => !mine.has(x.email.toLowerCase())); }
  }
  if (!to.length) to = replyAddr;
  const quote = SV.reply_quote ? `<p><br></p><p>${esc(when)}, ${esc(m.from_name || m.from_addr)} ${esc(t("wrote"))}:</p><blockquote>${orig}</blockquote>` : "";
  openCompose({ account: acc, to: to.map(fmt).join(", "), cc: cc.map(fmt).join(", "), subject: "Re: " + subj, quote, reply_of: m.id,
    in_reply_to: m.msgid, references: m.refs, title: kind === "all" ? t("replyAll") : t("reply") });
}
function renderAtts() {
  $("c-atts").innerHTML = CMP.atts.map((a, i) => `<span class="chip">📎 ${esc(a.name)} <span class="muted">${fmtSize(a.size || (a.data ? Math.floor(a.data.length * 3 / 4) - (a.data.endsWith("==") ? 2 : a.data.endsWith("=") ? 1 : 0) : 0))}</span><button class="bb-btn" data-rmatt="${i}" aria-label="Remove">✕</button></span>`).join("") +
    (CMP.forward_of && CURMSG && CURMSG.id === CMP.forward_of && CURMSG.attachments.some(a => !a.inline) ? `<span class="chip">↪ ${CURMSG.attachments.filter(a => !a.inline).length} ${esc(t("attachments"))}</span>` : "");
}
$("c-atts").addEventListener("click", e => { const b = e.target.closest("[data-rmatt]"); if (b) { CMP.atts.splice(+b.dataset.rmatt, 1); CMP.dirty = true; renderAtts(); } });
$("c-files").addEventListener("change", async e => {
  for (const f of e.target.files) { if (f.size > 25 * 1048576) { toast(`${f.name}: > 25 MB`); continue; } CMP.atts.push({ name: f.name, type: f.type, size: f.size, data: await fileB64(f) }); }
  CMP.dirty = true; renderAtts(); e.target.value = "";
});
$("c-body").addEventListener("dragover", e => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); });
$("c-body").addEventListener("drop", async e => { if (!e.dataTransfer.files.length) return; e.preventDefault(); for (const f of e.dataTransfer.files) CMP.atts.push({ name: f.name, type: f.type, size: f.size, data: await fileB64(f) }); renderAtts(); });
$("c-ccbtn").addEventListener("click", () => $$(".ccrow").forEach(x => x.hidden = false));
$("cmpTb").addEventListener("mousedown", e => { if (e.target.closest("button")) e.preventDefault(); });
$("cmpTb").addEventListener("click", e => {
  const b = e.target.closest("[data-cmd]"); if (!b) return; $("c-body").focus();
  if (b.dataset.cmd === "createLink") { const u = prompt("URL", "https://"); if (u && /^(https?:|mailto:)/i.test(u)) document.execCommand("createLink", false, u); return; }
  if (b.dataset.cmd === "sig") { document.execCommand("insertHTML", false, sigHTML(ACC(+$("c-from").value))); return; }
  document.execCommand(b.dataset.cmd, false, b.dataset.arg ? `<${b.dataset.arg}>` : null);
});
["c-to", "c-cc", "c-bcc", "c-subject"].forEach(id => $(id).addEventListener("input", () => CMP && (CMP.dirty = true)));
$("c-body").addEventListener("input", () => CMP && (CMP.dirty = true));
$("c-from").addEventListener("change", () => {
  const sig = $("c-body").querySelector(".sig"), acc = ACC(+$("c-from").value);
  if (sig) { if (acc.signature) sig.innerHTML = `-- <br>${sigBody(acc.signature)}`; else sig.remove(); }
});
function cmpPayload() {
  return { account: +$("c-from").value, to: $("c-to").value.trim(), cc: $("c-cc").value.trim(), bcc: $("c-bcc").value.trim(), subject: $("c-subject").value,
    html: $("c-body").innerHTML, text: $("c-body").innerText, attachments: CMP.atts, reply_of: CMP.reply_of, forward_of: CMP.forward_of,
    in_reply_to: CMP.in_reply_to, references: CMP.references, draft_id: CMP.draft_id };
}
const cmpSend = guard(async later => {
  const p = cmpPayload();
  if (!(p.to || p.cc || p.bcc)) { $("c-err").hidden = false; $("c-err").textContent = t("needRecipient"); return; }
  if (!p.subject.trim() && !confirm(t("noSubject") + " — " + t("send") + "?")) return;
  $("c-send").disabled = $("c-later").disabled = true; $("c-err").hidden = true;
  try {
    if (CMP.outbox_id) await api("outbox/delete", { id: CMP.outbox_id });
    const r = await api("send", { ...p, later: !!later });
    if (r.sent === false) {  // not sent: the server kept it in Drafts with the error
      CMP.draft_id = r.draft_id; CMP.dirty = false;
      $("c-err").hidden = false;
      $("c-err").innerHTML = `<b>${esc(t("notSent"))}</b> ${esc(r.error)}<br>${esc(t("keptInDrafts"))}`;
      $("cmpSaved").textContent = t("savedFailed");
      toast(t("notSentToast"), 6000); notify(APP.name, `${t("notSent")} ${p.subject || ""}`); loadState().then(() => CURVIEW === "mail" && renderFolders());
      return;
    }
    toast(r.queued ? t("queued") : t("sent"));
    CMP = null; $("cmpModal").hidden = true; await afterChange();
  } catch (e) {  // could not reach MyGSMail at all: keep a local copy in Drafts if possible
    $("c-err").hidden = false; $("c-err").textContent = e.message;
    try { await cmpDraft(true); $("c-err").textContent += " — " + t("keptInDrafts"); } catch (x) {}
  }
  finally { $("c-send").disabled = $("c-later").disabled = false; }
});
const cmpDraft = guard(async quiet => {
  const p = cmpPayload(); delete p.draft_id;
  const r = await api("draft/save", { ...p, id: CMP.draft_id }); CMP.draft_id = r.id; CMP.dirty = false;
  $("cmpSaved").textContent = `${t("draftSaved")} ${new Date().toLocaleTimeString(LOC(), { hour: "numeric", minute: "2-digit" })}`;
  if (!quiet) toast(t("draftSaved")); loadState().then(() => CURVIEW === "mail" && renderFolders());
});
$("c-send").addEventListener("click", () => cmpSend(false));
$("c-later").addEventListener("click", () => cmpSend(true));
$("c-draft").addEventListener("click", () => cmpDraft(false));
$("c-discard").addEventListener("click", guard(async () => { if (!confirm(t("discardQ"))) return; if (CMP.draft_id) await api("draft/delete", { id: CMP.draft_id }); CMP = null; $("cmpModal").hidden = true; afterChange(); }));
$("cmpClose").addEventListener("click", async () => { if (CMP && CMP.dirty) await cmpDraft(true); $("cmpModal").hidden = true; });
setInterval(() => { if (CMP && CMP.dirty && !$("cmpModal").hidden) cmpDraft(true); }, 60000);
$("cmpModal").addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); cmpSend(false); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); cmpDraft(false); }
});

/* Recipient autocomplete (contacts + people who wrote to you) */
let SUG = null;
function closeSug() { SUG && SUG.el.remove(); SUG = null; }
["c-to", "c-cc", "c-bcc"].forEach(id => {
  const inp = $(id);
  inp.addEventListener("input", debounce(async () => {
    const tok = inp.value.split(",").pop().trim(); if (tok.length < 2) return closeSug();
    const res = await api(`suggest?q=${encodeURIComponent(tok)}`).catch(() => []); closeSug(); if (!res.length) return;
    const el = document.createElement("div"); el.className = "suggest";
    el.innerHTML = res.map((r, i) => r.group ? `<div data-i="${i}" class="${i ? "" : "on"}">👥 <b>${esc(r.name)}</b> <span class="muted">${esc(t("groupT"))} · ${r.members.length} ${esc(t("membersN"))}</span></div>`
      : `<div data-i="${i}" class="${i ? "" : "on"}"><b>${esc(r.name || r.email)}</b> <span class="muted">${esc(r.email)}</span></div>`).join("");
    $("cmpFields").appendChild(el); el.style.left = inp.offsetLeft + "px"; el.style.top = (inp.offsetTop + inp.offsetHeight + 2) + "px";
    SUG = { el, res, inp, i: 0 };
    el.addEventListener("mousedown", e => { const d = e.target.closest("[data-i]"); if (d) { e.preventDefault(); pickSug(+d.dataset.i); } });
  }, 180));
  inp.addEventListener("keydown", e => {
    if (!SUG || SUG.inp !== inp) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); SUG.i = (SUG.i + (e.key === "ArrowDown" ? 1 : -1) + SUG.res.length) % SUG.res.length; $$("[data-i]", SUG.el).forEach((d, i) => d.classList.toggle("on", i === SUG.i)); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickSug(SUG.i); }
    else if (e.key === "Escape") { e.stopPropagation(); closeSug(); }
  });
  inp.addEventListener("blur", () => setTimeout(closeSug, 150));
});
function pickSug(i) {
  const r = SUG.res[i], inp = SUG.inp, parts = inp.value.split(","); parts.pop();
  const one = x => x.name && x.name !== x.email ? (x.name.includes(",") ? `"${x.name}"` : x.name) + ` <${x.email}>` : x.email;
  const name = r.group ? r.members.map(one).join(", ") : one(r);
  inp.value = (parts.length ? parts.join(",").trim() + ", " : "") + name + ", "; closeSug(); inp.focus(); CMP.dirty = true;
}

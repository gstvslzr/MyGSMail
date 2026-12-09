/* ===== Spam cleaner ===== */
let SPAMRES = null, SPAMFOLDER = null;
function openSpamCleaner(fid) { SPAMFOLDER = fid; spamScan(); }
const spamScan = guard(async thrIn => {
  const where = SPAMFOLDER ? `${ACC(FOLDER(SPAMFOLDER).account_id).name} › ${FOLDER(SPAMFOLDER).path}` : t("all");
  edOpen(`${t("spamT")} — ${where}`, `<p class="hint">${esc(t("spamScanning"))}</p>`, [{ label: t("close"), close: true }], "lg");
  SPAMRES = await api("spam/scan", { folder: SPAMFOLDER, threshold: thrIn });
  const items = SPAMRES.items;
  edOpen(`${t("spamT")} — ${where}`, `<p class="hint">${esc(t("spamHint"))}</p>
    <div class="row"><label class="row hint" style="flex:none">${esc(t("threshold"))} <input type="number" id="spThr" value="${SPAMRES.threshold}" min="2" max="30" style="width:70px"></label><button class="btn mini" id="spRescan">${esc(t("rescan"))}</button>
      <span class="hint">${SPAMRES.folders} ${esc(t("folders").toLowerCase())} · ${items.length} ✕</span></div>
    ${items.length ? `<div class="tw"><table><thead><tr><th><input type="checkbox" id="spAll" checked></th><th class="n">${esc(t("score"))}</th><th>${esc(t("from"))} / ${esc(t("subject"))}</th><th>${esc(t("reasons"))}</th></tr></thead><tbody>
      ${items.map((m, i) => `<tr><td><input type="checkbox" data-sp="${i}" checked></td><td class="n"><b>${m.score}</b></td><td><b>${esc(m.from_name || m.from_addr)}</b> <span class="hint">${esc(m.from_addr)}</span><br>${esc(m.subject || t("noSubject"))}<div class="hint">${esc(fmtMsgDate(m.date))} · ${esc(FOLDER(m.folder_id).path || "")}</div></td>
      <td class="hint" style="font-size:.75rem">${m.reasons.map(esc).join("<br>")}</td></tr>`).join("")}</tbody></table></div>
      <label class="row hint"><input type="checkbox" id="spBlock" checked> ${esc(t("spamBlock"))}</label>` : `<div class="okbox">${esc(t("spamNone"))}</div>`}`,
  [{ label: t("close"), close: true }, ...(items.length ? [{ label: t("spamMove"), cls: "primary", run: async () => {
    const ids = $$("[data-sp]").filter(x => x.checked).map(x => items[+x.dataset.sp].id); if (!ids.length) return false;
    const r = await api("spam/clean", { ids, block: $("spBlock").checked }); toast(`${t("junk")}: ${r.n}`); await afterChange(); } }] : [])], "lg");
  $("spRescan").onclick = () => spamScan(+$("spThr").value);
  const all = $("spAll"); if (all) all.onchange = () => $$("[data-sp]").forEach(x => x.checked = all.checked);
});
$("btnSpam").addEventListener("click", () => openSpamCleaner(/^\d+$/.test(CURF) && !["junk", "trash", "sent", "drafts", "outbox"].includes(FOLDER(+CURF).role) ? +CURF : null));

/* ===== Subscriptions / unsubscribe ===== */
const openSubscriptions = guard(async () => {
  edOpen(t("subsT"), `<p class="hint">${esc(t("spamScanning"))}</p>`, [{ label: t("close"), close: true }], "lg");
  const subs = await api("subscriptions");
  const mname = m => t("m_" + m);
  edOpen(t("subsT"), `<p class="hint">${esc(t("subsHint"))}</p>
    <div class="row"><label class="f" style="flex:1 1 280px">${esc(t("sAutoUnsub"))}<select id="suAuto"><option value="off" ${SV.auto_unsub !== "auto" ? "selected" : ""}>${esc(t("auOff"))}</option><option value="auto" ${SV.auto_unsub === "auto" ? "selected" : ""}>${esc(t("auAuto"))}</option></select></label></div>
    <div class="warnbox" id="suWarn" ${SV.auto_unsub === "auto" ? "" : "hidden"}>${esc(t("autoOnWarn"))}</div>
    ${subs.length ? `<div class="tw"><table><thead><tr><th><input type="checkbox" id="suAll"></th><th>${esc(t("sender"))}</th><th class="n">${esc(t("messages"))}</th><th>${esc(t("lastSeen"))}</th><th>${esc(t("method"))}</th><th>${esc(t("statusT"))}</th><th></th></tr></thead><tbody>
      ${subs.map((x, i) => `<tr><td>${x.status === "done" ? "" : `<input type="checkbox" data-su="${i}">`}</td><td><b>${esc(x.name || x.from_addr)}</b><div class="hint">${esc(x.list_id || x.from_addr)}</div></td><td class="n">${x.in_mailbox}</td>
        <td class="hint">${esc(fmtMsgDate(x.last_seen))}</td><td>${esc(mname(x.method_avail))}<div class="hint">${esc(scopeText(x))}</div></td><td>${x.status ? `<span class="chip" title="${esc(x.detail || "")}">${esc(t("st_" + x.status))}</span>` : ""}</td>
        <td style="white-space:nowrap">${x.status === "done" ? "" : `<button class="btn mini" data-sugo="${i}">${esc(x.method_avail === "link" ? t("openPage") : t("unsubscribe"))}</button> <button class="btn mini" data-sukeep="${i}">${esc(x.status === "keep" ? t("unkeep") : t("keep"))}</button>`}</td></tr>`).join("")}</tbody></table></div>
      <label class="row hint"><input type="checkbox" id="suPurge" ${SV.unsub_purge !== 0 ? "checked" : ""}> ${esc(t("subsPurge"))}</label><p class="hint" style="margin:0">${esc(t("purgeRules"))}</p>` : `<div class="empty">${esc(t("noSubs"))}</div>`}`,
  [{ label: t("close"), close: true }, ...(subs.length ? [{ label: t("unsubSel"), cls: "primary", run: async () => {
    const keys = $$("[data-su]").filter(x => x.checked).map(x => subs[+x.dataset.su].key); if (!keys.length) return false;
    await runUnsub(keys, $("suPurge").checked); openSubscriptions(); return false; } }] : [])], "lg");
  $("suAuto").onchange = guard(async () => { SV = { ...SV, ...(await api("settings", { auto_unsub: $("suAuto").value })) }; $("suWarn").hidden = SV.auto_unsub !== "auto"; loadFields(); });
  const all = $("suAll"); if (all) all.onchange = () => $$("[data-su]").forEach(x => x.checked = all.checked);
  $("edBody").onclick = guard(async e => {
    const g = e.target.closest("[data-sugo]"); if (g) { const x = subs[+g.dataset.sugo]; await runUnsub([x.key], $("suPurge").checked); openSubscriptions(); return; }
    const k = e.target.closest("[data-sukeep]"); if (k) { const x = subs[+k.dataset.sukeep]; await api("subscription/keep", { key: x.key, keep: x.status !== "keep" }); openSubscriptions(); }
  });
});
async function runUnsub(keys, purge, msgId) {
  const res = await api("unsubscribe", msgId ? { message: msgId, purge } : { keys, purge });
  let done = 0, failed = [];
  for (const r of Object.values(res)) {
    if (r.status === "done") done++;
    else if (r.status === "manual" && r.url && /^https?:/i.test(r.url)) { window.open(r.url, "_blank", "noopener,noreferrer"); toast(t("unsubManual"), 5000); }
    else if (r.status === "failed") failed.push(r.detail);
  }
  const moved = Object.values(res).reduce((a, r) => a + (r.moved_to_trash || 0), 0);
  if (done) toast(`${t("unsubDone")}: ${done}${purge ? ` · ${t("movedTrash")}: ${moved}` : ""}`, 5000);
  if (failed.length) toast(`${t("st_failed")}: ${failed[0]}`, 6000);
  await afterChange();
  return res;
}
const scopeText = x => x.scope === "domain" ? `${t("delScope")}: *@${x.domain}` : `${t("delScope")}: ${x.from_addr || ""}${x.why ? " — " + x.why : ""}`;
function unsubscribeFlow(keys, name, msgId) {
  const sub = CURMSG && CURMSG.subscription ? { ...CURMSG.subscription, from_addr: CURMSG.from_addr } : null;
  edOpen(t("unsubscribe"), `<p><b>${esc(name)}</b></p><p class="hint">${esc(t("subsHint"))}</p><label class="row hint"><input type="checkbox" id="ufPurge" ${SV.unsub_purge !== 0 ? "checked" : ""}> ${esc(t("subsPurge"))}</label>
    ${sub ? `<p class="hint" style="margin:0"><b>${esc(scopeText(sub))}</b></p>` : ""}<p class="hint" style="margin:0">${esc(t("purgeRules"))}</p>`,
    [{ label: t("cancel"), close: true }, { label: t("unsubscribe"), cls: "primary", run: async () => { await runUnsub(keys, $("ufPurge").checked, msgId); if (CURMSG) openMessage(CURMSG.id, true); } }], "sm");
}
$("btnSubs").addEventListener("click", openSubscriptions);
$("btnFolderMenu").addEventListener("click", e => { e.stopPropagation(); folderPaneMenu(e.currentTarget); });

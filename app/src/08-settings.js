/* ===== Settings › Accounts ===== */
const PRESETS = {
  custom: { label: "Custom / other", },
  gmail: { label: "Gmail / Google Workspace", imap_host: "imap.gmail.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.gmail.com", smtp_port: 465, smtp_security: "ssl", save_sent: 0,
    note: "Google requires OAuth for password sign-in. A 16-character app password still works for personal accounts with 2-Step Verification (myaccount.google.com › Security › App passwords). Workspace admins may block it." },
  yahoo: { label: "Yahoo Mail", imap_host: "imap.mail.yahoo.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.mail.yahoo.com", smtp_port: 465, smtp_security: "ssl", note: "Use an app password (Yahoo Account security › Generate app password)." },
  icloud: { label: "iCloud Mail", imap_host: "imap.mail.me.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.mail.me.com", smtp_port: 587, smtp_security: "starttls", note: "Use an app-specific password from appleid.apple.com. Username is the iCloud address." },
  fastmail: { label: "Fastmail", imap_host: "imap.fastmail.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.fastmail.com", smtp_port: 465, smtp_security: "ssl", note: "Use an app password (Settings › Privacy & Security › App passwords)." },
  proton: { label: "Proton Mail Bridge (local)", imap_host: "127.0.0.1", imap_port: 1143, imap_security: "starttls", smtp_host: "127.0.0.1", smtp_port: 1025, smtp_security: "starttls", note: "Requires Proton Mail Bridge running on this computer; use the Bridge password it shows. Bridge uses a self-signed certificate; MyGSMail accepts self-signed certificates only for servers on this computer (127.0.0.1 / localhost)." },
  zoho: { label: "Zoho Mail", imap_host: "imap.zoho.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.zoho.com", smtp_port: 465, smtp_security: "ssl" },
  outlook: { label: "Outlook.com / Microsoft 365 (not supported)", imap_host: "outlook.office365.com", imap_port: 993, imap_security: "ssl", smtp_host: "smtp.office365.com", smtp_port: 587, smtp_security: "starttls",
    note: "Microsoft ended password (Basic) sign-in for Outlook.com IMAP/SMTP on Sept 16, 2024; Microsoft 365 tenants generally require OAuth too. This version has no OAuth2, so these accounts will fail to sign in." } };
const ACC_FIELDS = ["name", "display_name", "email", "imap_host", "imap_port", "imap_security", "imap_user", "smtp_host", "smtp_port", "smtp_security", "smtp_user", "sync_limit", "save_sent", "enabled", "signature", "color"];
let ACCEDIT = null;
SETTAB_RENDER.accounts = () => {
  $("secretInfo").textContent = STATE.secret_backend === "keyring" ? t("keyring") : t("fileSecrets");
  const accs = STATE.accounts.filter(a => a.kind === "imap");
  $("accList").innerHTML = accs.length ? `<div class="tw"><table><thead><tr><th></th><th>${esc(t("accName"))}</th><th>${esc(t("email"))}</th><th>IMAP</th><th>${esc(t("lastSync"))}</th><th></th></tr></thead><tbody>${accs.map(a => `<tr>
    <td><span class="dot" style="background:${esc(a.color)}"></span></td><td><b>${esc(a.name)}</b>${a.enabled ? "" : " <span class='chip'>off</span>"}${a.has_password ? "" : " <span class='chip' style='color:var(--bad)'>no password</span>"}</td><td>${esc(a.email)}</td>
    <td class="mono">${esc(a.imap_host)}:${a.imap_port}</td><td>${a.last_sync ? esc(fmtMsgDate(a.last_sync)) : "—"}${a.last_error ? `<div class="hint" style="color:var(--bad)">${esc(a.last_error)}</div>` : ""}</td>
    <td><button class="btn mini" data-accedit="${a.id}">${esc(t("edit"))}</button> <button class="btn mini" data-accsync="${a.id}">⟳</button></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">${esc(t("noAccounts"))}</div>`;
};
$("accList").addEventListener("click", guard(async e => {
  const ed = e.target.closest("[data-accedit]"); if (ed) return editAccount(STATE.accounts.find(a => a.id === +ed.dataset.accedit));
  const sy = e.target.closest("[data-accsync]"); if (sy) { await api("sync", { account: +sy.dataset.accsync }); pollSync(); toast(t("syncing")); }
}));
$("accAdd").addEventListener("click", () => editAccount(null));
$("a-preset").innerHTML = Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${esc(p.label)}</option>`).join("");
$("a-preset").addEventListener("change", () => {
  const p = PRESETS[$("a-preset").value];
  for (const k of ["imap_host", "imap_port", "imap_security", "smtp_host", "smtp_port", "smtp_security", "save_sent"]) if (p[k] !== undefined) $("a-" + k).value = p[k];
  $("a-note").hidden = !p.note; $("a-note").textContent = p.note || "";
});
$("a-email").addEventListener("change", () => {
  const em = $("a-email").value.trim(); if (!$("a-imap_user").value) $("a-imap_user").value = em; if (!$("a-smtp_user").value) $("a-smtp_user").value = em; if (!$("a-name").value) $("a-name").value = em;
  const dom = em.split("@")[1] || "", map = { "gmail.com": "gmail", "googlemail.com": "gmail", "yahoo.com": "yahoo", "icloud.com": "icloud", "me.com": "icloud", "fastmail.com": "fastmail", "proton.me": "proton", "protonmail.com": "proton", "outlook.com": "outlook", "hotmail.com": "outlook", "live.com": "outlook", "zoho.com": "zoho" };
  if (!ACCEDIT && map[dom] && !$("a-imap_host").value) { $("a-preset").value = map[dom]; $("a-preset").dispatchEvent(new Event("change")); }
});
function editAccount(a) {
  ACCEDIT = a;
  const d = a || { name: "", display_name: "", email: "", imap_host: "", imap_port: 993, imap_security: "ssl", imap_user: "", smtp_host: "", smtp_port: 465, smtp_security: "ssl", smtp_user: "", sync_limit: 500, save_sent: 1, enabled: 1, signature: "", color: "#2d58cc" };
  ACC_FIELDS.forEach(k => $("a-" + k).value = d[k] ?? "");
  $("a-password").value = ""; $("a-smtp_password").value = ""; $("a-password").placeholder = a && a.has_password ? "•••••• (unchanged)" : "";
  $("a-preset").value = "custom"; $("a-note").hidden = true; $("a-test").hidden = true; $("a-del").hidden = !a;
  $("accModal").hidden = false;
}
const accPayload = () => { const p = { id: ACCEDIT ? ACCEDIT.id : undefined }; ACC_FIELDS.forEach(k => p[k] = $("a-" + k).value); ["imap_port", "smtp_port", "sync_limit", "save_sent", "enabled"].forEach(k => p[k] = +p[k]); if ($("a-password").value) p.password = $("a-password").value; if ($("a-smtp_password").value) p.smtp_password = $("a-smtp_password").value; return p; };
$("a-testbtn").addEventListener("click", guard(async () => {
  $("a-test").hidden = false; $("a-test").className = "warnbox"; $("a-test").textContent = "…";
  const r = await api("account/test", accPayload()); const ok = r.imap.startsWith("OK") && r.smtp.startsWith("OK");
  $("a-test").className = ok ? "okbox" : "errbox"; $("a-test").innerHTML = `IMAP: ${esc(r.imap)}<br>SMTP: ${esc(r.smtp)}`;
}));
$("a-save").addEventListener("click", guard(async () => {
  const p = accPayload(); if (!p.email || !p.imap_host) throw new Error(`${t("email")} / ${t("server")}?`);
  if (!p.name) p.name = p.email;
  const r = await api("account/save", p); $("accModal").hidden = true; await loadState(); SETTAB_RENDER.accounts(); renderFolders(); toast(t("edited"));
  if (p.enabled) { await api("sync", { account: r.id }); pollSync(); }
}));
$("a-del").addEventListener("click", guard(async () => { if (!ACCEDIT || !confirm(`${t("delete")} “${ACCEDIT.name}”? (The server mailbox is not touched; the local copy is removed.)`)) return; await api("account/delete", { id: ACCEDIT.id }); $("accModal").hidden = true; CURF = "unified:inbox"; await afterChange(); SETTAB_RENDER.accounts(); }));

/* ===== Settings › Calendars ===== */
SETTAB_RENDER.calendars = () => {
  $("calSetList").innerHTML = `<div class="tw"><table><thead><tr><th></th><th>${esc(t("name"))}</th><th>${esc(t("kind"))}</th><th>${esc(t("lastSync"))}</th><th></th></tr></thead><tbody>${STATE.calendars.map(c => `<tr><td><span class="dot" style="background:${esc(c.color)}"></span></td><td><b>${esc(c.name)}</b></td>
    <td>${c.kind === "caldav" ? `CalDAV<div class="hint mono">${esc(c.url)}</div>` : esc(t("local"))}</td><td>${c.kind === "caldav" ? (c.last_sync ? esc(fmtMsgDate(c.last_sync)) : "—") + (c.last_error ? `<div class="hint" style="color:var(--bad)">${esc(c.last_error)}</div>` : "") : ""}</td>
    <td><button class="btn mini" data-caledit="${c.id}">${esc(t("edit"))}</button></td></tr>`).join("")}</tbody></table></div>`;
};
$("calSetList").addEventListener("click", e => { const b = e.target.closest("[data-caledit]"); if (b) editCalendar(STATE.calendars.find(c => c.id === +b.dataset.caledit)); });
$("calAdd").addEventListener("click", () => editCalendar(null));
function editCalendar(c0) {
  const c = c0 || { name: "", color: "#a86d12", kind: "local", url: "", user: "", enabled: 1 };
  edOpen(t("calendarT"), `<div class="fgrid"><label class="f">${esc(t("name"))}<input id="cl-name" value="${esc(c.name)}"></label><label class="f">${esc(t("color"))}<input id="cl-color" type="color" value="${esc(c.color)}"></label>
    <label class="f wide">${esc(t("kind"))}<select id="cl-kind"><option value="local" ${c.kind === "local" ? "selected" : ""}>${esc(t("local"))}</option><option value="caldav" ${c.kind === "caldav" ? "selected" : ""}>${esc(t("caldav"))}</option></select></label>
    <label class="f wide cl-dav">${esc(t("url"))}<input id="cl-url" value="${esc(c.url || "")}" placeholder="https://cloud.example.com/remote.php/dav/calendars/USER/personal/"></label>
    <label class="f cl-dav">${esc(t("user"))}<input id="cl-user" value="${esc(c.user || "")}" autocomplete="off"></label><label class="f cl-dav">${esc(t("password"))}<input id="cl-pass" type="password" autocomplete="new-password" placeholder="${c0 ? "•••••• (unchanged)" : ""}"></label>
    <p class="hint wide cl-dav">Use the URL of one calendar collection (not the account root). HTTPS strongly recommended.</p></div>`,
  [...(c0 ? [{ label: t("delete"), cls: "danger", run: async () => { if (!confirm(t("delQ"))) return false; await api("calendar/delete", { id: c0.id }); await loadState(); SETTAB_RENDER.calendars(); if (CURVIEW === "cal") renderCal(); } }, "sp"] : []),
    { label: t("cancel"), close: true }, { label: t("save"), cls: "primary", run: async () => {
      const r = await api("calendar/save", { id: c0 ? c0.id : undefined, name: val("cl-name") || "Calendar", color: val("cl-color"), kind: val("cl-kind"), url: val("cl-url").trim(), user: val("cl-user"), password: val("cl-pass") || undefined, enabled: c.enabled });
      toast(val("cl-kind") === "caldav" ? `CalDAV: ${r.synced} events` : t("edited")); await loadState(); SETTAB_RENDER.calendars(); if (CURVIEW === "cal") renderCal(); } }]);
  const sync = () => $$(".cl-dav").forEach(x => x.hidden = $("cl-kind").value !== "caldav"); $("cl-kind").onchange = sync; sync();
}

/* ===== Settings › Filters ===== */
let FILTERS = [];
SETTAB_RENDER.filters = guard(async () => {
  FILTERS = await api("filters");
  $("fltList").innerHTML = FILTERS.length ? `<div class="tw"><table><thead><tr><th>${esc(t("enabled"))}</th><th>${esc(t("name"))}</th><th>${esc(t("conditions"))}</th><th>${esc(t("actions"))}</th><th></th></tr></thead><tbody>${FILTERS.map(f => `<tr>
    <td><input type="checkbox" data-flten="${f.id}" ${f.enabled ? "checked" : ""}></td><td><b>${esc(f.name)}</b></td>
    <td class="hint">${esc(f.conditions.map(c => `${c.field} ${c.op} “${c.value}”`).join(f.match === "all" ? " AND " : " OR "))}</td>
    <td class="hint">${esc(f.actions.map(a => a.type + (a.value ? ` ${a.type === "move" || a.type === "copy" ? FOLDER(+a.value).path || a.value : a.value}` : "")).join(", "))}</td>
    <td style="white-space:nowrap"><button class="btn mini" data-fltedit="${f.id}">${esc(t("edit"))}</button> <button class="btn mini" data-fltrun="${f.id}">${esc(t("runNow"))}</button></td></tr>`).join("")}</tbody></table></div>` : `<div class="empty">${esc(t("noResults"))}</div>`;
});
$("fltList").addEventListener("change", guard(async e => { const f = FILTERS.find(x => x.id === +e.target.dataset.flten); if (f) { await api("filter/save", { ...f, enabled: e.target.checked ? 1 : 0 }); } }));
$("fltList").addEventListener("click", guard(async e => {
  const ed = e.target.closest("[data-fltedit]"); if (ed) return editFilter(FILTERS.find(x => x.id === +ed.dataset.fltedit));
  const rn = e.target.closest("[data-fltrun]"); if (rn) {
    const items = STATE.folders.filter(f => !f.noselect).map(f => ({ label: `${ACC(f.account_id).name} › ${f.path}`, run: guard(async () => { const r = await api("filters/run", { id: +rn.dataset.fltrun, folder: f.id }); toast(`${r.hits} ✓`); await afterChange(); }) }));
    popMenu(rn, items);
  }
}));
$("fltAdd").addEventListener("click", () => editFilter(null));
function folderOptions(sel) { return STATE.folders.filter(f => !f.noselect).map(f => `<option value="${f.id}" ${String(f.id) === String(sel) ? "selected" : ""}>${esc(ACC(f.account_id).name)} › ${esc(f.path)}</option>`).join(""); }
function editFilter(f0) {
  const f = f0 || { name: "", enabled: 1, match: "all", account_id: 0, conditions: [{ field: "from", op: "contains", value: "" }], actions: [{ type: "move", value: "" }], stop: 0 };
  const FIELDS_ = [["from", t("from")], ["to", t("to") + "/Cc"], ["subject", t("subject")], ["body", t("body")], ["any", t("anyField")]];
  const OPS = [["contains", t("contains")], ["not_contains", t("notContains")], ["is", t("is")], ["begins", t("begins")], ["ends", t("ends")], ["regex", t("regex")]];
  const ACTS = [["move", t("actMove")], ["copy", t("actCopy")], ["tag", t("actTag")], ["read", t("actRead")], ["star", t("actStar")], ["junk", t("actJunk")], ["delete", t("actDelete")]];
  const opt = (arr, v) => arr.map(([k, l]) => `<option value="${k}" ${k === v ? "selected" : ""}>${esc(l)}</option>`).join("");
  const condRow = c => `<div class="row fc" style="flex-wrap:nowrap"><select class="fc-f" style="width:auto">${opt(FIELDS_, c.field)}</select><select class="fc-o" style="width:auto">${opt(OPS, c.op)}</select><input class="fc-v" value="${esc(c.value)}"><button class="btn mini" data-rm>✕</button></div>`;
  const actRow = a => `<div class="row fa" style="flex-wrap:nowrap"><select class="fa-t" style="width:auto">${opt(ACTS, a.type)}</select><select class="fa-f" ${["move", "copy"].includes(a.type) ? "" : "hidden"}>${folderOptions(a.value)}</select><select class="fa-g" style="width:auto" ${a.type === "tag" ? "" : "hidden"}>${TAGS().map(tg => `<option value="${esc(tg.key)}" ${tg.key === a.value ? "selected" : ""}>${esc(tg.label)}</option>`).join("")}</select><button class="btn mini" data-rm>✕</button></div>`;
  edOpen(t("filterT"), `<div class="fgrid"><label class="f">${esc(t("name"))}<input id="fl-name" value="${esc(f.name)}"></label>
    <label class="f">${esc(t("accounts"))}<select id="fl-acc"><option value="0">${esc(t("all"))}</option>${STATE.accounts.map(a => `<option value="${a.id}" ${a.id === f.account_id ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
    <label class="f">${esc(t("match"))}<select id="fl-match"><option value="all" ${f.match === "all" ? "selected" : ""}>${esc(t("matchAll"))}</option><option value="any" ${f.match === "any" ? "selected" : ""}>${esc(t("matchAny"))}</option></select></label></div>
    <h3>${esc(t("conditions"))}</h3><div id="fl-conds" style="display:grid;gap:6px">${f.conditions.map(condRow).join("")}</div><div><button class="btn mini" id="fl-addc">＋ ${esc(t("add"))}</button></div>
    <h3>${esc(t("actions"))}</h3><div id="fl-acts" style="display:grid;gap:6px">${f.actions.map(actRow).join("")}</div><div><button class="btn mini" id="fl-adda">＋ ${esc(t("add"))}</button></div>
    <label class="row hint"><input type="checkbox" id="fl-stop" ${f.stop ? "checked" : ""}> ${esc(t("stopAfter"))}</label>`,
  [...(f0 ? [{ label: t("delete"), cls: "danger", run: async () => { await api("filter/delete", { id: f0.id }); SETTAB_RENDER.filters(); } }, "sp"] : []),
    { label: t("cancel"), close: true }, { label: t("save"), cls: "primary", run: async () => {
      const conds = $$("#fl-conds .fc").map(r => ({ field: r.querySelector(".fc-f").value, op: r.querySelector(".fc-o").value, value: r.querySelector(".fc-v").value })).filter(c => c.value);
      const acts = $$("#fl-acts .fa").map(r => { const ty = r.querySelector(".fa-t").value; return { type: ty, value: ["move", "copy"].includes(ty) ? r.querySelector(".fa-f").value : ty === "tag" ? r.querySelector(".fa-g").value : "" }; });
      if (!conds.length || !acts.length) throw new Error(`${t("conditions")} / ${t("actions")}?`);
      await api("filter/save", { id: f0 ? f0.id : undefined, name: val("fl-name") || conds[0].value, enabled: f.enabled, match: val("fl-match"), account_id: +val("fl-acc"), conditions: conds, actions: acts, stop: val("fl-stop") ? 1 : 0, ord: f.ord || 0 });
      SETTAB_RENDER.filters(); } }], "lg");
  $("fl-addc").onclick = () => $("fl-conds").insertAdjacentHTML("beforeend", condRow({ field: "subject", op: "contains", value: "" }));
  $("fl-adda").onclick = () => $("fl-acts").insertAdjacentHTML("beforeend", actRow({ type: "tag", value: "" }));
  $("edBody").onclick = e => { const b = e.target.closest("[data-rm]"); if (b) b.parentElement.remove(); };
  $("edBody").onchange = e => { if (e.target.classList.contains("fa-t")) { const r = e.target.parentElement; r.querySelector(".fa-f").hidden = !["move", "copy"].includes(e.target.value); r.querySelector(".fa-g").hidden = e.target.value !== "tag"; } };
}

/* ===== Settings › Tags ===== */
SETTAB_RENDER.tags = () => { $("tagEdit").innerHTML = TAGS().map(tagRow).join(""); };
const tagRow = tg => `<div class="row tg" style="flex-wrap:nowrap" data-key="${esc(tg.key || "")}"><input type="color" class="tg-c" value="${esc(tg.color)}"><input class="tg-l" value="${esc(tg.label)}"><button class="btn mini" data-rmtag>✕</button></div>`;
$("tagEdit").addEventListener("click", e => { const b = e.target.closest("[data-rmtag]"); if (b) b.parentElement.remove(); });
$("tagAdd").addEventListener("click", () => $("tagEdit").insertAdjacentHTML("beforeend", tagRow({ key: "", label: "", color: "#888888" })));
$("tagSave").addEventListener("click", guard(async () => {
  const tags = $$("#tagEdit .tg").map(r => ({ key: r.dataset.key, label: r.querySelector(".tg-l").value.trim(), color: r.querySelector(".tg-c").value })).filter(x => x.label);
  await api("tags/save", { tags }); await loadState(); SETTAB_RENDER.tags(); renderFolders(); toast(t("edited"));
}));

/* ===== Settings › Import ===== */
let IMPITEMS = [];
$("impScan").addEventListener("click", guard(async () => {
  $("impList").innerHTML = `<p class="hint">${esc(t("scanning"))}</p>`; $("impReport").innerHTML = "";
  IMPITEMS = await api("import/scan");
  $("impRun").disabled = !IMPITEMS.length;
  $("impList").innerHTML = IMPITEMS.length ? `<div class="tw"><table><thead><tr><th><input type="checkbox" id="impAll" checked></th><th>App</th><th>${esc(t("kind"))}</th><th>${esc(t("name"))}</th><th class="n">#</th></tr></thead><tbody>${IMPITEMS.map((x, i) => `<tr>
    <td><input type="checkbox" data-imp="${i}" checked></td><td>${esc(x.app)}</td><td>${esc(x.kind)}</td><td>${esc(x.label)}</td><td class="n">${x.count != null ? x.count : x.size != null ? fmtSize(x.size) : ""}</td></tr>`).join("")}</tbody></table></div>` : `<div class="warnbox">${esc(t("importNothing"))}</div>`;
  const all = $("impAll"); if (all) all.onchange = () => $$("[data-imp]").forEach(c => c.checked = all.checked);
}));
$("impRun").addEventListener("click", guard(async () => {
  const items = $$("[data-imp]").filter(c => c.checked).map(c => IMPITEMS[+c.dataset.imp].id); if (!items.length) return;
  $("impRun").disabled = true; $("impReport").innerHTML = `<p class="hint">${esc(t("importing"))}</p>`;
  try { const r = await api("import/run", { items }); $("impReport").innerHTML = `<div class="okbox"><ul style="margin:0;padding-left:18px">${r.report.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>`; await afterChange(); }
  finally { $("impRun").disabled = false; }
}));
$("impFile").addEventListener("change", guard(async e => {
  const out = [];
  for (const f of e.target.files) { if (f.size > 55 * 1048576) { out.push(`${f.name}: > 55 MB — copy it into ~/.thunderbird or import with Scan`); continue; } try { const r = await api("import/upload", { name: f.name, data: await fileB64(f) }); out.push(`${f.name}: ${r.report}`); } catch (err) { out.push(`${f.name}: ${err.message}`); } }
  $("impReport").innerHTML = `<div class="okbox"><ul style="margin:0;padding-left:18px">${out.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>`; e.target.value = ""; await afterChange();
}));

/* ===== Settings › Data & backup ===== */
SETTAB_RENDER.data = () => {
  $("dataInfo").innerHTML = [[t("dataFolder"), STATE.home], [t("storageUsed"), fmtSize(STATE.db_size)], [t("secretsT"), STATE.secret_backend === "keyring" ? "Desktop keyring (libsecret)" : "secrets.json (0600)"]].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
};
$("btnBackup").addEventListener("click", guard(async () => { const b = await api("backup"); download(`${APP.name}_backup_v${APP.version}_${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(b, null, 1), "application/json"); toast(t("backupDone")); }));
$("fileRestore").addEventListener("change", guard(async e => { const f = e.target.files[0]; if (!f) return; const o = JSON.parse(await f.text()); const r = await api("restore", o); toast(`${t("restored")}: ${r.rows}`); e.target.value = ""; await afterChange(); }));

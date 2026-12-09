/* ===== Settings: local UI prefs (S) + server prefs (SV) ===== */
const DEFAULTS = { lang: "en", resize: "on", layout: "vertical" };
let S = { ...DEFAULTS, ...store.get("settings", {}) };
let SV = { unsub_purge: 1, auto_unsub: "off", spam_threshold: 5, sync_minutes: 5, mark_read_delay: 2, remote_content: "ask", body_max_kb: 2048, week_start: 0, time24: 0, notify: 1, confirm_delete: 1, reply_quote: 1 };
const FIELDS = { // id: [scope, key, type]
  "s-lang": ["S", "lang"], "s-resize": ["S", "resize"], "s-layout": ["S", "layout"],
  "s-sync": ["SV", "sync_minutes", "n"], "s-markread": ["SV", "mark_read_delay", "n"], "s-remote": ["SV", "remote_content"], "s-bodymax": ["SV", "body_max_kb", "n"],
  "s-week": ["SV", "week_start", "n"], "s-clock": ["SV", "time24", "n"], "s-notify": ["SV", "notify", "n"], "s-confirm": ["SV", "confirm_delete", "n"], "s-quote": ["SV", "reply_quote", "n"],
  "s-autounsub": ["SV", "auto_unsub"], "s-unsubpurge": ["SV", "unsub_purge", "n"], "s-spamthr": ["SV", "spam_threshold", "n"] };
function loadFields() { for (const [id, [sc, k]] of Object.entries(FIELDS)) $(id).value = String((sc === "S" ? S : SV)[k]); notifState(); }
const saveFields = guard(async () => {
  const sv = {};
  for (const [id, [sc, k, ty]] of Object.entries(FIELDS)) { const v = ty === "n" ? Number($(id).value) : $(id).value; if (sc === "S") S[k] = v; else { SV[k] = v; sv[k] = v; } }
  store.set("settings", S); applySettings();
  SV = { ...SV, ...(await api("settings", sv)) };
});
function applySettings() {
  applyLang();
  $$(".box[data-b]").forEach(b => b.classList.toggle("resizable", S.resize === "on" && b.dataset.rs === "1"));
  $("mail").classList.toggle("classic", S.layout === "classic");
}
Object.keys(FIELDS).forEach(id => $(id).addEventListener("change", saveFields));
$$("[data-lang-set]").forEach(b => b.addEventListener("click", () => { S.lang = b.dataset.langSet; store.set("settings", S); loadFields(); applySettings(); refreshView(); }));
const resetSettings = guard(async () => {
  S = { ...DEFAULTS }; store.set("settings", S);
  SV = { ...SV, ...(await api("settings", { sync_minutes: 5, mark_read_delay: 2, remote_content: "ask", body_max_kb: 2048, week_start: 0, time24: 0, notify: 1, confirm_delete: 1, reply_quote: 1, auto_unsub: "off", spam_threshold: 5 })) };
  loadFields(); applySettings(); toast(t("settingsReset"));
});
$("btnDefaults").addEventListener("click", resetSettings); $("navReset").addEventListener("click", resetSettings);
function notifState() { $("notifState").textContent = !("Notification" in window) ? "" : Notification.permission === "granted" ? t("notifOn") : t("notifOff"); }
$("btnNotifPerm").addEventListener("click", async () => { if ("Notification" in window) { await Notification.requestPermission(); notifState(); } });

/* Settings tabs */
const SETTAB_RENDER = {};
function setTab(tb) {
  $$("[data-settab]", $("setModal")).forEach(b => b.setAttribute("aria-selected", String(b.dataset.settab === tb)));
  $$("[data-setpane]").forEach(p => p.hidden = p.dataset.setpane !== tb);
  SETTAB_RENDER[tb] && SETTAB_RENDER[tb]();
}
$$("[data-settab]", $("setModal")).forEach(b => b.addEventListener("click", () => setTab(b.dataset.settab)));

/* Export / import layout settings / wipe (template) */
$("btnExport").addEventListener("click", () => download(`${APP.name}_settings_v${APP.version}_${new Date().toISOString().slice(0,10)}.json`, JSON.stringify({ app: APP.slug, version: APP.version, settings: S, server: SV, layout: store.get("layout", null), boxes: store.get("boxes", {}) }, null, 2), "application/json"));
$("fileImport").addEventListener("change", e => { const f = e.target.files[0]; if (!f) return; f.text().then(async tx => { const o = JSON.parse(tx); if (o.app !== APP.slug) throw new Error("This file is from a different app"); S = { ...DEFAULTS, ...o.settings }; store.set("settings", S); if (o.layout) store.set("layout", o.layout); if (o.boxes) store.set("boxes", o.boxes); if (o.server) SV = { ...SV, ...(await api("settings", o.server)) }; loadFields(); applySettings(); renderBoxes(); toast("Settings imported"); }).catch(err => toast("Import failed: " + err.message)); e.target.value = ""; });
$("btnWipe").addEventListener("click", () => { if (confirm(`Erase ${APP.name} layout data stored in this browser? (Mail and other data on this computer are not touched.)`)) { store.wipe(); location.reload(); } });

/* ===== Views + sidebar drawer ===== */
const VIEWS = { dash: ["vDash", "dashboard"], mail: ["vMail", "mail"], cal: ["vCal", "calendar"], tasks: ["vTasks", "tasks"], contacts: ["vContacts", "contacts"], notes: ["vNotes", "notes"], help: ["vHelp", "help"], about: ["vAbout", "about"] };
const VIEW_RENDER = {};
let CURVIEW = null;
function setView(v) {
  if (!VIEWS[v]) v = "dash";
  CURVIEW = v;
  Object.entries(VIEWS).forEach(([k, [id]]) => $(id).hidden = k !== v);
  $$("[data-view]").forEach(b => b.dataset.view === v ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  $("viewTitle").textContent = t(VIEWS[v][1]); store.set("view", v); closeSide();
  $("dashCtl").hidden = v !== "dash";
  if (v === "about") renderSession();
  VIEW_RENDER[v] && VIEW_RENDER[v]();
}
function refreshView() { CURVIEW && VIEW_RENDER[CURVIEW] && VIEW_RENDER[CURVIEW](); }
$$("[data-view]").forEach(b => b.addEventListener("click", () => setView(b.dataset.view)));
const openSide = () => { $("side").classList.add("open"); $("scrimSide").hidden = false; $("menuBtn").setAttribute("aria-expanded", "true"); };
const closeSide = () => { $("side").classList.remove("open"); $("scrimSide").hidden = true; $("menuBtn").setAttribute("aria-expanded", "false"); };
$("menuBtn").addEventListener("click", openSide); $("scrimSide").addEventListener("click", closeSide);

/* ===== Modals: data-open / data-close / Esc / backdrop ===== */
document.addEventListener("click", e => {
  const o = e.target.closest("[data-open]"); if (o) { $(o.dataset.open).hidden = false; if (o.dataset.settab) setTab(o.dataset.settab); closeSide(); }
  if (e.target.closest("[data-close]") || (e.target.classList.contains("modal") && e.target.id !== "cmpModal")) { const m = e.target.closest(".modal"); if (m) m.hidden = true; }
  if (e.target.closest('[data-act="print"]')) printView();
  if (e.target.closest('[data-act="compose"]')) { closeSide(); openCompose({}); }
  if (e.target.closest('[data-act="sync"]')) syncNow();
});

/* ===== Print: clean copy of the current view (or the open message) into #printRoot ===== */
function printHTML() {
  if (CURVIEW === "mail" && CURMSG) {
    const m = CURMSG;
    let body = "";
    try { const d = $("msgFrame").contentDocument; body = d ? d.body.innerHTML : ""; } catch (e) { body = `<pre>${esc(m.text)}</pre>`; }
    return `<h1>${esc(m.subject || t("noSubject"))}</h1><p class="hint">${esc(t("from"))}: ${esc(m.from_name)} &lt;${esc(m.from_addr)}&gt;<br>${esc(t("to"))}: ${esc(m.to.map(x => x.name ? `${x.name} <${x.email}>` : x.email).join(", "))}<br>${esc(fmtFull(m.date))}</p><hr>${body}<p class="hint">${esc(APP.name)} v${APP.version} · © ${new Date().getFullYear()} Gustavo Salazar</p>`;
  }
  const v = Object.values(VIEWS).map(([id]) => $(id)).find(x => !x.hidden);
  const clone = v.cloneNode(true); clone.hidden = false;
  $$(".noprint,.grip,.bb-btn,button,input,select,iframe", clone).forEach(x => x.remove()); $$(".box.col", clone).forEach(x => x.classList.remove("col"));
  return `<h1>${esc(APP.name)} <small style="font-weight:400">v${APP.version}</small></h1><p class="hint">${esc($("viewTitle").textContent)} · ${esc(t("print"))} ${new Date().toLocaleString(LOC())} · © ${new Date().getFullYear()} Gustavo Salazar</p>${clone.outerHTML}`;
}
function printView() {
  closeSide(); const root = $("printRoot"); root.innerHTML = printHTML(); document.body.classList.add("printing");
  const done = () => { document.body.classList.remove("printing"); root.innerHTML = ""; };
  try { window.addEventListener("afterprint", done, { once: true }); window.print(); setTimeout(() => { if (document.body.classList.contains("printing")) done(); }, 60000); }
  catch (e) { done(); savePrintable(); toast("Printing is blocked here — saved a printable file instead."); }
}
function savePrintable() {
  const css = document.querySelector("style").textContent;
  download(`${APP.name}_print_v${APP.version}_${new Date().toISOString().slice(0,10)}.html`, `<!DOCTYPE html><html lang="${S.lang}"><meta charset="utf-8"><title>${esc(APP.name)} print</title><style>${css}</style><body style="padding:16px">${printHTML()}</body></html>`, "text/html");
}

/* ===== About: session facts ===== */
function renderSession() {
  const used = (() => { try { return Object.keys(localStorage).filter(k => k.startsWith(APP.slug + ".")).reduce((a, k) => a + (localStorage.getItem(k) || "").length, 0); } catch (e) { return 0; } })();
  $("aboutSession").innerHTML = [[t("version"), APP.version], [t("theme"), store.get("theme", "auto")], [t("storageUsed"), STATE ? fmtSize(STATE.db_size) : "—"],
    [t("secretsT"), STATE ? STATE.secret_backend : "—"], [t("dataFolder"), STATE ? STATE.home : "—"], ["UI storage", (used / 1024).toFixed(1) + " KB"], ["Opened", new Date(performance.timeOrigin).toLocaleString(LOC())]]
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
}

/* ===== Help ===== */
const HELP = {
  en: [
    ["1 · Getting started", `Settings › Accounts › Add mail account. Pick a provider preset or type the
IMAP and SMTP servers. Test connection, then Save. The first sync starts at once.
Already using Thunderbird or Evolution? Settings › Import › Scan this computer.
Gmail, Yahoo and iCloud need an app password (2-step verification on).`],
    ["2 · Mail (Thunderbird-style)", `Folders on the left, list in the middle, message on the right.
Unified folders: All Inboxes, Unread, Starred, Drafts & Outbox, Tags.
Quick filter: Unread · Starred · Contact · Attachment.
Search operators:  from:ana  to:mike  subject:"patch window"  is:unread
                   is:starred  has:attachment  tag:work  before:2026-12-01  after:2026-11-01
Select several with Ctrl/Shift+click or the checkboxes, then use the bulk bar.
Drag messages onto a folder to move them. Remote images are blocked until you allow them.`],
    ["3 · Keyboard (mail)", `N  write      R  reply      Shift+R  reply all      L  forward
A  archive    J  junk       Shift+J  not junk       S  star      M  read/unread
Del / #  delete             F or ↓  next            B or ↑  previous
/  search      F5  get messages      F1  help      Esc  close dialog / restore box
Compose: Ctrl+Enter send, Ctrl+S save draft, Ctrl+B / I / U formatting`],
    ["4 · Calendar & tasks (Evolution-style)", `Day, Week, Month and Agenda views. Click a day or an hour to add an event.
Events can repeat (daily/weekly/monthly/yearly) and remind you while the app is open.
CalDAV calendars (Nextcloud, Radicale, Fastmail, iCloud) sync both ways.
Tasks: priority, due date, % complete, status, lists. Quick add:
  "Renew passport !3 @2026-12-20 #personal"   (!1-3 priority, @date, #category)
Import or export .ics for events and tasks.`],
    ["5 · Contacts & notes", `Address books with vCard (.vcf) import and export. People you write to are
added to "Collected Addresses" (like Thunderbird). Contacts autocomplete in To/Cc/Bcc.
Notes are plain-text memos with color, tags and pin.`],
    ["6 · Filters, tags and junk", `Settings › Filters: conditions on From, To, Subject, Body; actions move, copy,
tag, star, mark read, junk or delete. Rules run after each sync on new Inbox mail.
"Junk" moves a message to the account's Junk folder and adds a rule for that sender.`],
    ["7 · Dashboard boxes", `Click a box header        collapse / expand
Drag ⠿ onto another box    swap positions
◀ ▶                       move earlier / later
⛶                         maximize (Esc restores)
Bottom-right corner        resize (resizable boxes)
Reset layout               restore default order and sizes`],
    ["8 · Data, privacy and limits", `Data: ~/.config/MyGSMail (SQLite). Passwords: desktop keyring if present.
The server listens on 127.0.0.1 only and requires the launcher's session key.
Not supported in this version: OAuth2 sign-in (Microsoft 365 / Outlook.com and other
providers that require it), POP3, Exchange/EWS, CardDAV, S/MIME and OpenPGP,
recurring-event exceptions (editing changes the whole series).`]],
  es: [
    ["1 · Primeros pasos", `Configuración › Cuentas › Agregar cuenta de correo. Elija un proveedor o escriba
los servidores IMAP y SMTP. Pruebe la conexión y Guarde. La primera sincronización empieza de inmediato.
¿Ya usa Thunderbird o Evolution? Configuración › Importar › Buscar en este equipo.
Gmail, Yahoo e iCloud requieren una contraseña de aplicación (verificación en 2 pasos activada).`],
    ["2 · Correo (estilo Thunderbird)", `Carpetas a la izquierda, lista al centro, mensaje a la derecha.
Carpetas unificadas: Todas las bandejas, No leídos, Destacados, Borradores y Salida, Etiquetas.
Filtro rápido: No leídos · Destacados · Contacto · Adjunto.
Operadores:  from:ana  to:mike  subject:"ventana"  is:unread  is:starred
             has:attachment  tag:work  before:2026-12-01  after:2026-11-01
Seleccione varios con Ctrl/Mayús+clic o las casillas y use la barra de acciones.
Arrastre mensajes a una carpeta para moverlos. Las imágenes remotas se bloquean hasta que las permita.`],
    ["3 · Teclado (correo)", `N  redactar   R  responder   Mayús+R  responder a todos   L  reenviar
A  archivar   J  spam        Mayús+J  no es spam          S  destacar   M  leído/no leído
Supr / #  eliminar           F o ↓  siguiente             B o ↑  anterior
/  buscar     F5  recibir mensajes     F1  ayuda     Esc  cerrar diálogo
Redactar: Ctrl+Intro enviar, Ctrl+S guardar borrador, Ctrl+B / I / U formato`],
    ["4 · Calendario y tareas (estilo Evolution)", `Vistas Día, Semana, Mes y Agenda. Haga clic en un día u hora para crear un evento.
Los eventos pueden repetirse y avisarle mientras la aplicación está abierta.
Los calendarios CalDAV (Nextcloud, Radicale, Fastmail, iCloud) se sincronizan en ambos sentidos.
Tareas: prioridad, vencimiento, % completado, estado, listas. Alta rápida:
  "Renovar pasaporte !3 @2026-12-20 #personal"   (!1-3 prioridad, @fecha, #categoría)
Importe o exporte .ics para eventos y tareas.`],
    ["5 · Contactos y notas", `Libretas con importación y exportación vCard (.vcf). Las personas a quienes escribe
se agregan a "Collected Addresses" (como en Thunderbird). Autocompletado en Para/Cc/Cco.
Las notas son memos de texto con color, etiquetas y fijado.`],
    ["6 · Filtros, etiquetas y spam", `Configuración › Filtros: condiciones en De, Para, Asunto, Cuerpo; acciones mover, copiar,
etiquetar, destacar, marcar leído, spam o eliminar. Se aplican tras cada sincronización.
"Spam" mueve el mensaje a la carpeta Spam de la cuenta y crea una regla para ese remitente.`],
    ["7 · Cuadros del panel", `Clic en el encabezado     contraer / expandir
Arrastre ⠿ a otro cuadro   intercambiar
◀ ▶                       mover antes / después
⛶                         maximizar (Esc restaura)
Esquina inferior derecha   redimensionar
Restablecer diseño         orden y tamaños por defecto`],
    ["8 · Datos, privacidad y límites", `Datos: ~/.config/MyGSMail (SQLite). Contraseñas: llavero del escritorio si existe.
El servidor solo escucha en 127.0.0.1 y requiere la clave de sesión del lanzador.
No incluido en esta versión: inicio de sesión OAuth2 (Microsoft 365 / Outlook.com y otros
que lo exigen), POP3, Exchange/EWS, CardDAV, S/MIME y OpenPGP,
excepciones de eventos repetidos (al editar cambia toda la serie).`]]
};
function renderHelp() { $("vHelp").innerHTML = (HELP[S.lang] || HELP.en).map(([h, p]) => `<section class="box help-sec"><div class="bb"><h2>${esc(h)}</h2><pre>${esc(p)}</pre></div></section>`).join(""); }

/* ===== Calendar (Evolution-style: day / week / month / agenda) ===== */
let CV = store.get("calView", "month"), CDATE = new Date(), EVENTS = [], CALTASKS = [];
const dayNames = () => { const base = new Date(2023, 0, 1 + (SV.week_start ? 1 : 0)); return [...Array(7)].map((_, i) => addDays(base, i).toLocaleDateString(LOC(), { weekday: "short" })); };
function startOfWeek(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); const diff = (x.getDay() - (SV.week_start ? 1 : 0) + 7) % 7; return addDays(x, -diff); }
function rangeFor() {
  const d = new Date(CDATE.getFullYear(), CDATE.getMonth(), CDATE.getDate());
  if (CV === "day") return [d, addDays(d, 1)];
  if (CV === "week") { const s = startOfWeek(d); return [s, addDays(s, 7)]; }
  if (CV === "agenda") return [d, addDays(d, 30)];
  const first = new Date(d.getFullYear(), d.getMonth(), 1), s = startOfWeek(first); return [s, addDays(s, 42)];
}
/* Expand RRULE (FREQ, INTERVAL, COUNT, UNTIL, BYDAY for weekly) for display */
function occurrences(ev, from, to) {
  const s = parseLocal(ev.start), e = parseLocal(ev.end || ev.start); if (!s) return [];
  const dur = Math.max(0, e - s), out = [];
  const push = st => { const en = new Date(st.getTime() + dur); if (st < to && (ev.allday ? addDays(en, 1) : en) > from) out.push({ ...ev, _s: st, _e: en }); };
  if (!ev.rrule) { push(s); return out; }
  const R = Object.fromEntries(ev.rrule.split(";").map(p => p.split("=")));
  const iv = Math.max(1, +R.INTERVAL || 1), count = +R.COUNT || 0;
  const until = R.UNTIL ? parseLocal(R.UNTIL.replace(/^(\d{4})(\d{2})(\d{2}).*$/, "$1-$2-$3") + "T23:59") : null;
  const days = R.BYDAY ? R.BYDAY.split(",").map(x => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].indexOf(x.slice(-2))) : null;
  let n = 0, cur = new Date(s), guardN = 0;
  while (guardN++ < 3000) {
    if (until && cur > until) break; if (cur >= to) break;
    if (R.FREQ === "WEEKLY" && days) {
      const ws = addDays(cur, -cur.getDay());
      for (const wd of days.sort()) { const occ = addDays(ws, wd); occ.setHours(s.getHours(), s.getMinutes()); if (occ < s) continue; if (until && occ > until) break; n++; if (count && n > count) return out; push(occ); }
      cur = addDays(cur, 7 * iv); cur = addDays(cur, -cur.getDay() + s.getDay()); continue;
    }
    n++; if (count && n > count) break; push(new Date(cur));
    if (R.FREQ === "DAILY") cur = addDays(cur, iv);
    else if (R.FREQ === "WEEKLY") cur = addDays(cur, 7 * iv);
    else if (R.FREQ === "MONTHLY") cur = new Date(cur.getFullYear(), cur.getMonth() + iv, s.getDate(), s.getHours(), s.getMinutes());
    else if (R.FREQ === "YEARLY") cur = new Date(cur.getFullYear() + iv, s.getMonth(), s.getDate(), s.getHours(), s.getMinutes());
    else break;
  }
  return out;
}
async function loadCal() {
  const [from, to] = rangeFor();
  const evs = await api(`events?from=${isoDate(from)}&to=${isoDate(to)}`);
  EVENTS = evs.flatMap(ev => occurrences(ev, from, to)).sort((a, b) => a._s - b._s);
  CALTASKS = (await api("tasks")).filter(x => x.due && x.status !== "completed" && x.status !== "cancelled");
}
const evOn = d => EVENTS.filter(e => e.allday ? (d >= new Date(e._s.getFullYear(), e._s.getMonth(), e._s.getDate()) && d <= new Date(e._e.getFullYear(), e._e.getMonth(), e._e.getDate())) : sameDay(e._s, d) || (e._s < d && e._e > d));
const tasksOn = d => CALTASKS.filter(x => sameDay(parseLocal(x.due), d));
const evChip = e => `<div class="ev" data-ev="${e.id}" style="background:${esc(e.color)}" title="${esc(e.title)}${e.location ? " · " + esc(e.location) : ""}">${e.allday ? "" : esc(fmtTime(e._s)) + " "}${esc(e.title)}${e.rrule ? " ↻" : ""}</div>`;
const taskChip = x => `<div class="ev task" data-tk="${x.id}" title="${esc(x.title)}">☐ ${esc(x.title)}</div>`;
function renderCalList() {
  $("calList").innerHTML = STATE.calendars.map(c => `<label class="fi"><input type="checkbox" data-calen="${c.id}" ${c.enabled ? "checked" : ""}><span class="dot" style="background:${esc(c.color)}"></span><span class="nm">${esc(c.name)}</span>${c.kind === "caldav" ? `<span class="hint" title="${esc(c.last_error || "")}">${c.last_error ? "⚠" : "☁"}</span>` : ""}</label>`).join("");
}
$("calList").addEventListener("change", guard(async e => { const c = STATE.calendars.find(x => x.id === +e.target.dataset.calen); if (!c) return; await api("calendar/save", { ...c, enabled: e.target.checked ? 1 : 0, nosync: 1 }); await loadState(); renderCal(); }));
const renderCal = guard(async () => {
  if (!STATE) await loadState();
  renderCalList(); await loadCal();
  $$("#calViews [data-cv]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.cv === CV)));
  const [from] = rangeFor(), today = new Date(), body = $("calBody");
  const opt = { month: "long", year: "numeric" };
  $("calTitle").textContent = CV === "day" ? CDATE.toLocaleDateString(LOC(), { dateStyle: "full" }) : CV === "week" ? `${from.toLocaleDateString(LOC(), { month: "short", day: "numeric" })} – ${addDays(from, 6).toLocaleDateString(LOC(), { month: "short", day: "numeric", year: "numeric" })}` : CV === "agenda" ? `${t("agenda")} · ${from.toLocaleDateString(LOC(), { month: "short", day: "numeric" })} – ${addDays(from, 29).toLocaleDateString(LOC(), { month: "short", day: "numeric" })}` : CDATE.toLocaleDateString(LOC(), opt);
  if (CV === "month") {
    let h = `<div class="mgrid">${dayNames().map(n => `<div class="dh">${esc(n)}</div>`).join("")}`;
    for (let i = 0; i < 42; i++) {
      const d = addDays(from, i), evs = evOn(d), tks = tasksOn(d);
      h += `<div class="dc${d.getMonth() !== CDATE.getMonth() ? " out" : ""}${sameDay(d, today) ? " today" : ""}" data-day="${isoDate(d)}"><span class="dn">${d.getDate()}</span>${evs.slice(0, 4).map(evChip).join("")}${tks.slice(0, 2).map(taskChip).join("")}${evs.length > 4 ? `<span class="hint">+${evs.length - 4}</span>` : ""}</div>`;
    }
    body.innerHTML = h + "</div>";
  } else if (CV === "week" || CV === "day") {
    const n = CV === "day" ? 1 : 7, days = [...Array(n)].map((_, i) => addDays(CV === "day" ? new Date(CDATE.getFullYear(), CDATE.getMonth(), CDATE.getDate()) : from, i));
    let h = `<div class="wk" style="--days:${n}"><div class="hd"></div>${days.map(d => `<div class="hd${sameDay(d, today) ? " today" : ""}">${esc(d.toLocaleDateString(LOC(), { weekday: "short", day: "numeric" }))}</div>`).join("")}
      <div class="ad hint" style="font-size:.65rem">${esc(t("allDay"))}</div>${days.map(d => `<div class="ad" data-day="${isoDate(d)}">${evOn(d).filter(e => e.allday).map(evChip).join("")}${tasksOn(d).map(taskChip).join("")}</div>`).join("")}</div>
      <div class="wkbody" id="wkbody" style="--days:${n}"><div>${[...Array(24)].map((_, hr) => `<div class="hr">${esc(fmtTime(new Date(2000, 0, 1, hr)).replace(":00", ""))}</div>`).join("")}</div>`;
    for (const d of days) {
      const evs = evOn(d).filter(e => !e.allday), lanes = [];
      const placed = evs.map(e => { const st = Math.max(0, (e._s - d) / 6e4), en = Math.min(1440, (e._e - d) / 6e4 || st + 30); let l = lanes.findIndex(x => x <= st); if (l < 0) { l = lanes.length; lanes.push(0); } lanes[l] = en; return { e, st, en, l }; });
      const W = Math.max(1, lanes.length);
      h += `<div class="col" data-day="${isoDate(d)}">${placed.map(p => `<div class="ev" data-ev="${p.e.id}" style="background:${esc(p.e.color)};top:${p.st * 44 / 60}px;height:${Math.max(18, (p.en - p.st) * 44 / 60 - 2)}px;left:calc(${p.l * 100 / W}% + 2px);right:auto;width:calc(${100 / W}% - 4px)"><b>${esc(fmtTime(p.e._s))}</b> ${esc(p.e.title)}${p.e.location ? `<br><span style="opacity:.85">${esc(p.e.location)}</span>` : ""}</div>`).join("")}
        ${sameDay(d, today) ? `<div class="nowline" style="top:${(today.getHours() * 60 + today.getMinutes()) * 44 / 60}px"></div>` : ""}</div>`;
    }
    body.innerHTML = h + "</div>";
    $("wkbody").scrollTop = 7 * 44;
  } else {
    const rows = []; for (let i = 0; i < 30; i++) { const d = addDays(from, i); evOn(d).forEach(e => rows.push([d, e])); tasksOn(d).forEach(x => rows.push([d, null, x])); }
    body.innerHTML = `<div class="agenda">${rows.length ? rows.map(([d, e, x]) => e ? `<div class="ag" data-ev="${e.id}"><span class="mono">${esc(d.toLocaleDateString(LOC(), { weekday: "short", month: "short", day: "numeric" }))}</span><span class="tm mono">${e.allday ? esc(t("allDay")) : esc(fmtTime(e._s) + "–" + fmtTime(e._e))}</span><span><span class="dot" style="background:${esc(e.color)}"></span> <b>${esc(e.title)}</b>${e.location ? ` · <span class="muted">${esc(e.location)}</span>` : ""}</span></div>`
      : `<div class="ag" data-tk="${x.id}"><span class="mono">${esc(d.toLocaleDateString(LOC(), { weekday: "short", month: "short", day: "numeric" }))}</span><span class="tm">☐</span><span>${esc(x.title)}</span></div>`).join("") : `<div class="empty">${esc(t("noResults"))}</div>`}</div>`;
  }
});
$("calBody").addEventListener("click", e => {
  const ev = e.target.closest("[data-ev]"); if (ev) { const o = EVENTS.find(x => x.id === +ev.dataset.ev); if (o) editEvent(o); return; }
  const tk = e.target.closest("[data-tk]"); if (tk) { const o = CALTASKS.find(x => x.id === +tk.dataset.tk); if (o) editTask(o); return; }
  const col = e.target.closest(".col[data-day]");
  if (col) { const y = e.clientY - col.getBoundingClientRect().top; const mins = Math.floor(y / 44 * 2) * 30; const d = parseLocal(col.dataset.day); d.setMinutes(mins); editEvent({ start: isoDT(d), end: isoDT(new Date(d.getTime() + 36e5)) }); return; }
  const day = e.target.closest("[data-day]");
  if (day) { if (CV === "month" && e.target.classList.contains("dn")) { CDATE = parseLocal(day.dataset.day); CV = "day"; renderCal(); return; } const d = parseLocal(day.dataset.day); d.setHours(9); editEvent({ start: isoDT(d), end: isoDT(new Date(d.getTime() + 36e5)) }); }
});
$("calViews").addEventListener("click", e => { const b = e.target.closest("[data-cv]"); if (b) { CV = b.dataset.cv; store.set("calView", CV); renderCal(); } });
$("calToday").addEventListener("click", () => { CDATE = new Date(); renderCal(); });
const calStep = d => { if (CV === "month") CDATE = new Date(CDATE.getFullYear(), CDATE.getMonth() + d, 1); else CDATE = addDays(CDATE, d * (CV === "week" ? 7 : CV === "agenda" ? 30 : 1)); renderCal(); };
$("calPrev").addEventListener("click", () => calStep(-1)); $("calNext").addEventListener("click", () => calStep(1));
$("calNew").addEventListener("click", () => { const d = new Date(); d.setMinutes(0); d.setHours(d.getHours() + 1); editEvent({ start: isoDT(d), end: isoDT(new Date(d.getTime() + 36e5)) }); });
$("calSync").addEventListener("click", guard(async () => { const r = await api("calendar/sync", {}); toast(Object.values(r).join(", ") || "—"); await loadState(); renderCal(); }));
$("icsFile").addEventListener("change", guard(async e => { const f = e.target.files[0]; if (!f) return; const r = await api("ics/import", { text: await f.text() }); toast(`${r.events} events, ${r.tasks} tasks`); e.target.value = ""; renderCal(); }));
$("icsExport").addEventListener("click", () => openUrl(dl("ics")));

function editEvent(ev) {
  const e = { calendar_id: (STATE.calendars.find(c => c.enabled) || STATE.calendars[0]).id, title: "", location: "", description: "", allday: 0, rrule: "", reminder: 15, ...ev };
  const sd = (e.start || "").slice(0, 10), st = (e.start || "").slice(11, 16) || "09:00", ed = (e.end || e.start || "").slice(0, 10), et = (e.end || "").slice(11, 16) || "10:00";
  const freq = (e.rrule.match(/FREQ=(\w+)/) || [])[1] || "";
  edOpen(e.id ? t("eventT") : t("newEvent"), `<div class="fgrid">
    <label class="f wide">${esc(t("title"))}<input id="ev-title" value="${esc(e.title)}"></label>
    <label class="f">${esc(t("calendarT"))}<select id="ev-cal">${STATE.calendars.map(c => `<option value="${c.id}" ${c.id === e.calendar_id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
    <label class="f row" style="align-self:end"><input type="checkbox" id="ev-allday" ${e.allday ? "checked" : ""}> ${esc(t("allDay"))}</label>
    <label class="f">${esc(t("start"))}<input type="date" id="ev-sd" value="${sd}"></label><label class="f ev-tm">&nbsp;<input type="time" id="ev-st" value="${st}"></label>
    <label class="f">${esc(t("end"))}<input type="date" id="ev-ed" value="${ed}"></label><label class="f ev-tm">&nbsp;<input type="time" id="ev-et" value="${et}"></label>
    <label class="f">${esc(t("repeat"))}<select id="ev-rep">${[["", "none"], ["DAILY", "daily"], ["WEEKLY", "weekly"], ["MONTHLY", "monthly"], ["YEARLY", "yearly"]].map(([v, k]) => `<option value="${v}" ${freq === v ? "selected" : ""}>${esc(t(k))}</option>`).join("")}${e.rrule && !/^FREQ=\w+$/.test(e.rrule) ? `<option value="__keep" selected>${esc(e.rrule)}</option>` : ""}</select></label>
    <label class="f">${esc(t("reminder"))}<select id="ev-rem">${[[-1, t("none")], [0, t("atTime")], [5, "5 " + t("minutesBefore")], [10, "10 " + t("minutesBefore")], [15, "15 " + t("minutesBefore")], [30, "30 " + t("minutesBefore")], [60, "60 " + t("minutesBefore")], [1440, "1 d"]].map(([v, l]) => `<option value="${v}" ${+e.reminder === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
    <label class="f wide">${esc(t("location"))}<input id="ev-loc" value="${esc(e.location)}"></label>
    <label class="f wide">${esc(t("description"))}<textarea id="ev-desc" rows="4" style="font-family:var(--font-body);font-size:.85rem">${esc(e.description)}</textarea></label>
    ${e.rrule ? `<p class="hint wide">${esc(t("repeatsHint"))}</p>` : ""}</div>`,
  [...(e.id ? [{ label: t("delete"), cls: "danger", run: async () => { if (!confirm(t("delQ"))) return false; await api("event/delete", { id: e.id }); renderCal(); if (CURVIEW === "dash") renderDash(); } }, "sp"] : []),
    { label: t("cancel"), close: true },
    { label: t("save"), cls: "primary", run: async () => {
      const ad = val("ev-allday"), rep = val("ev-rep");
      const p = { id: e.id, calendar_id: +val("ev-cal"), title: val("ev-title").trim(), allday: ad ? 1 : 0, location: val("ev-loc"), description: val("ev-desc"), reminder: +val("ev-rem"),
        rrule: rep === "__keep" ? e.rrule : rep ? `FREQ=${rep}` : "", start: ad ? val("ev-sd") : `${val("ev-sd")}T${val("ev-st")}`, end: ad ? (val("ev-ed") || val("ev-sd")) : `${val("ev-ed") || val("ev-sd")}T${val("ev-et")}` };
      await api("event/save", p); toast(t("edited")); if (CURVIEW === "cal") renderCal(); if (CURVIEW === "dash") renderDash(); } }]);
  const sync = () => $$(".ev-tm").forEach(x => x.style.visibility = $("ev-allday").checked ? "hidden" : "visible");
  $("ev-allday").onchange = sync; sync();
  $("ev-sd").onchange = () => { if (!$("ev-ed").value || $("ev-ed").value < $("ev-sd").value) $("ev-ed").value = $("ev-sd").value; };
}
VIEW_RENDER.cal = renderCal;

/* ===== Reminders (while the app is open) ===== */
async function checkReminders() {
  try {
    const now = new Date(), fired = store.get("fired", {});
    const evs = await api(`events?from=${isoDate(addDays(now, -1))}&to=${isoDate(addDays(now, 2))}`);
    for (const ev of evs.flatMap(e => occurrences(e, addDays(now, -1), addDays(now, 2)))) {
      if (ev.reminder < 0) continue;
      const at = new Date(ev._s.getTime() - ev.reminder * 6e4), key = `e${ev.id}@${ev._s.getTime()}`;
      if (at <= now && now - at < 36e5 && !fired[key]) { fired[key] = Date.now(); const msg = `${ev.allday ? "" : fmtTime(ev._s) + " · "}${ev.title}`; toast(`⏰ ${msg}`, 8000); notify(t("reminderT"), msg); }
    }
    const tks = await api("tasks");
    for (const x of tks) {
      if (!x.reminder || x.status === "completed") continue; const at = parseLocal(x.reminder), key = `t${x.id}@${x.reminder}`;
      if (at && at <= now && now - at < 36e5 && !fired[key]) { fired[key] = Date.now(); toast(`⏰ ${x.title}`, 8000); notify(t("reminderT"), x.title); }
    }
    for (const k in fired) if (Date.now() - fired[k] > 3 * 864e5) delete fired[k];
    store.set("fired", fired);
  } catch (e) {}
}

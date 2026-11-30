// Espejo con ClickUp: lectura, envío de cambios (web -> ClickUp) y recogida de cambios (ClickUp -> web).
import { ENV, HttpError, CLICKUP_EMAILS, WORKERS, workerId, STATUS, statusId, PRIO, prioId, listAll, updateRecord, getConfig, setConfig, T } from "./common.mjs";

const API = "https://api.clickup.com/api/v2";
export async function cu(path, opts = {}) {
  if (!ENV.clickupToken) throw new HttpError(501, "ClickUp no está configurado (falta CLICKUP_TOKEN en Netlify).");
  const res = await fetch(API + path, {
    method: opts.method || "GET",
    headers: { Authorization: ENV.clickupToken, "content-type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new HttpError(502, "ClickUp rechaza el token. Revisa CLICKUP_TOKEN (empieza por pk_).");
  if (!res.ok) throw new HttpError(502, "ClickUp " + res.status + ": " + (data.err || data.error || ""));
  return data;
}

/* ---------- espacio de trabajo y miembros ---------- */
let teamCache = null;
export async function team() {
  if (teamCache && Date.now() - teamCache.at < 600000) return teamCache;
  const d = await cu("/team");
  const t = (d.teams || []).find(x => !ENV.clickupTeam || String(x.id) === ENV.clickupTeam) || d.teams?.[0];
  if (!t) throw new HttpError(502, "No se encontró el espacio de trabajo de ClickUp");
  teamCache = { at: Date.now(), id: String(t.id), members: (t.members || []).map(m => m.user || m).map(u => ({ id: u.id, email: String(u.email || "").toLowerCase(), name: u.username })) };
  return teamCache;
}
const userForWorker = (tm, w) => tm.members.find(m => CLICKUP_EMAILS[m.email] === w) || null;

/* ---------- conversiones ---------- */
export const dayES = ms => ms ? new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Number(ms))) : null;
// día -> mediodía (hora España aprox.) para que ClickUp lo muestre siempre en el mismo día
export const msFromDay = d => { if (!d) return null; const [y, m, dd] = d.split("-").map(Number); return Date.UTC(y, m - 1, dd, 11, 0); };
export const cuIdFromUrl = u => { const m = String(u || "").match(/\/t\/(?:\d+\/)?([A-Za-z0-9_-]+)/); return m ? m[1] : null; };
export function workersOf(t) {
  const out = [];
  for (const a of t.assignees || []) { const w = CLICKUP_EMAILS[String(a.email || "").toLowerCase()]; if (w && WORKERS[w] && !out.includes(w)) out.push(w); }
  return out;
}
export function workerOf(t) {
  for (const a of t.assignees || []) { const w = CLICKUP_EMAILS[String(a.email || "").toLowerCase()]; if (w && WORKERS[w]) return w; }
  return null;
}
export function statusOf(s) {
  if (!s) return "pend";
  if (s.type === "closed" || s.type === "done") return "hecha";
  if (/incid|bloq|block|problem/i.test(s.status || "")) return "bloq";
  if (s.type === "custom" || /curso|progress|doing|haciendo/i.test(s.status || "")) return "curso";
  return "pend";
}
const prioOf = p => p === "urgent" || p === "high" ? "alta" : p === "low" ? "baja" : "normal";
export function convert(t, full = false) {
  const desc = (t.text_content || (full ? String(t.markdown_description || "").replace(/[*_`#>]+/g, "") : "") || "");
  return {
    id: t.id, url: t.url || `https://app.clickup.com/t/${t.id}`, title: t.name || "Sin título",
    list: t.list?.name || "", folder: t.folder?.hidden ? "" : (t.folder?.name || ""),
    status: statusOf(t.status), statusName: t.status?.status || "", priority: prioOf(t.priority?.priority),
    worker: workerOf(t), workers: workersOf(t), assignees: (t.assignees || []).map(a => a.username || a.email).filter(Boolean),
    dateFrom: dayES(t.start_date), dateTo: dayES(t.due_date),
    hours: t.time_estimate ? Math.round(Number(t.time_estimate) / 36000) / 100 : null,
    description: full ? String(desc).slice(0, 20000) : String(desc).slice(0, 160),
    updated: Number(t.date_updated) || 0, dateDone: t.date_done || t.date_closed || null,
  };
}

/* ---------- web -> ClickUp ---------- */
const statusCache = new Map();
async function listStatuses(listId) {
  const c = statusCache.get(listId);
  if (c && Date.now() - c.at < 600000) return c.s;
  const d = await cu(`/list/${listId}`);
  const s = (d.statuses || []).slice().sort((a, b) => (a.orderindex ?? 0) - (b.orderindex ?? 0));
  statusCache.set(listId, { at: Date.now(), s });
  return s;
}
function pickStatus(statuses, st) {
  const c = statuses.filter(s => statusOf(s) === st);
  if (st === "hecha") return (c.find(s => s.type === "done") || c.find(s => s.type === "closed") || c[0])?.status || null;
  return c[0]?.status || null;
}
// task = tarea en formato web {clickupUrl, title, status, priority, dateFrom, dateTo, hours, worker}
export async function pushToClickUp(task) {
  const id = cuIdFromUrl(task.clickupUrl);
  if (!id || !ENV.clickupToken) return { changed: false };
  const cur = await cu(`/task/${encodeURIComponent(id)}`);
  const p = {};
  if (task.title && cur.name !== task.title) p.name = task.title;
  if (statusOf(cur.status) !== task.status) {
    const ns = pickStatus(await listStatuses(cur.list.id), task.status);
    if (ns) p.status = ns; // si la lista no tiene un estado equivalente (p. ej. «Incidencia»), se deja como está
  }
  if (prioOf(cur.priority?.priority) !== task.priority) p.priority = { alta: 2, normal: 3, baja: 4 }[task.priority] ?? 3;
  if (task.dateFrom && dayES(cur.start_date) !== task.dateFrom) { p.start_date = msFromDay(task.dateFrom); p.start_date_time = false; }
  if (task.dateTo && dayES(cur.due_date) !== task.dateTo) { p.due_date = msFromDay(task.dateTo); p.due_date_time = false; }
  const curH = cur.time_estimate ? Math.round(Number(cur.time_estimate) / 36000) / 100 : null;
  if (task.hours && Math.abs((curH || 0) - task.hours) > 0.009) p.time_estimate = Math.round(task.hours * 3600000);
  if (task.worker) {
    const tm = await team(); const target = userForWorker(tm, task.worker);
    if (target && !(cur.assignees || []).some(a => a.id === target.id)) {
      const rem = (cur.assignees || []).filter(a => CLICKUP_EMAILS[String(a.email || "").toLowerCase()]).map(a => a.id);
      p.assignees = { add: [target.id], rem };
    }
  }
  if (!Object.keys(p).length) return { changed: false };
  await cu(`/task/${encodeURIComponent(id)}`, { method: "PUT", body: p });
  return { changed: true, fields: Object.keys(p) };
}

/* ---------- ClickUp -> web ---------- */
export async function pullFromClickUp({ force = false } = {}) {
  if (!ENV.clickupToken) return { skipped: "no-token" };
  const cfg = await getConfig();
  const last = Number(cfg.clickup_sync?.value?.at) || 0;
  if (!force && Date.now() - last < 45000) return { skipped: "recent" };
  await setConfig(cfg, "clickup_sync", { at: Date.now() }); // se marca antes para no lanzar dos a la vez
  const linked = await listAll(T.tasks, { filterByFormula: "NOT({ClickUp}='')" });
  if (!linked.length) return { updated: 0 };
  const byId = new Map(linked.map(r => [cuIdFromUrl(r.fields.ClickUp), r]).filter(x => x[0]));
  const since = last ? last - 120000 : Date.now() - 30 * 864e5;
  const tm = await team();
  const changed = [];
  for (let page = 0; page < 10; page++) {
    const d = await cu(`/team/${tm.id}/task?page=${page}&include_closed=true&subtasks=true&order_by=updated&date_updated_gt=${since}`);
    changed.push(...(d.tasks || []));
    if (d.last_page || (d.tasks || []).length < 100) break;
  }
  let n = 0;
  for (const t of changed) {
    const r = byId.get(t.id); if (!r) continue;
    const f = r.fields || {};
    const modAt = Date.parse(f.Modificada || r.createdTime || 0) || 0;
    if (Number(t.date_updated) <= modAt) continue; // el último cambio se hizo en la web
    const c = convert(t);
    const upd = {};
    if (c.title && c.title !== f["Título"]) upd["Título"] = c.title;
    const webSt = statusId(f.Estado);
    let st = c.status; if (webSt === "bloq" && st === "curso") st = "bloq"; // ClickUp sin estado «Incidencia»
    if (st !== webSt) { upd.Estado = STATUS[st]; upd["Hecha el"] = st === "hecha" ? (f["Hecha el"] || dayES(c.dateDone || Date.now())) : null; }
    if (c.priority !== prioId(f.Prioridad)) upd.Prioridad = PRIO[c.priority];
    let from = c.dateFrom || f.Desde, to = c.dateTo || f.Hasta;
    if (from && to && from > to) from = to;
    if (from && from !== f.Desde) upd.Desde = from;
    if (to && to !== f.Hasta) upd.Hasta = to;
    if (c.hours && Math.abs(c.hours - (Number(f.Horas) || 0)) > 0.009) upd.Horas = c.hours;
    // solo se cambia la persona si la del calendario ya no está asignada en ClickUp
    if (c.workers.length && !c.workers.includes(workerId(f.Trabajador))) upd.Trabajador = WORKERS[c.worker];
    if (Object.keys(upd).length) { await updateRecord(T.tasks, r.id, upd); n++; }
  }
  return { updated: n, checked: changed.length };
}

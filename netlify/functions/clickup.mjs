// ClickUp (solo administrador).
//   GET ?q=texto&f=filtro&worker=angel|all  -> tareas abiertas (con filtro de vencimiento y persona)
//   GET ?id=xxxx                            -> una tarea completa, en formato de la web
import { handler, json, HttpError, requireAuth } from "../lib/common.mjs";
import { cu, team, convert, dayES } from "../lib/clickup.mjs";

const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
let cache = { at: 0, tasks: [] };
async function allOpen() {
  if (Date.now() - cache.at < 60000) return cache.tasks;
  const tm = await team(); const out = [];
  for (let page = 0; page < 10; page++) {
    const d = await cu(`/team/${tm.id}/task?page=${page}&subtasks=true&include_closed=false&order_by=updated`);
    out.push(...(d.tasks || []));
    if (d.last_page || (d.tasks || []).length < 100) break;
  }
  cache = { at: Date.now(), tasks: out.map(t => convert(t)) };
  return cache.tasks;
}

export default handler(async (req) => {
  requireAuth(req, true);
  const u = new URL(req.url);
  const id = u.searchParams.get("id");
  if (id) {
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(id)) throw new HttpError(400, "Id no válido");
    const t = await cu(`/task/${encodeURIComponent(id)}?include_markdown_description=true`);
    return json({ task: convert(t, true) });
  }
  if (u.searchParams.get("fresh")) cache.at = 0;
  const q = norm(u.searchParams.get("q") || "").trim();
  const words = q.split(/\s+/).filter(Boolean);
  const worker = u.searchParams.get("worker") || "";
  const f = u.searchParams.get("f") || "todas";
  const today = dayES(Date.now());
  const all = (await allOpen())
    .filter(t => !worker || (worker === "all" ? t.workers.length > 0 : t.workers.includes(worker)))
    .filter(t => !words.length || words.every(w => norm([t.title, t.list, t.folder, t.assignees.join(" "), t.description].join(" ")).includes(w)));
  const counts = {
    todas: all.length,
    novencidas: all.filter(t => t.dateTo && t.dateTo >= today).length,
    vencidas: all.filter(t => t.dateTo && t.dateTo < today).length,
    sinfecha: all.filter(t => !t.dateTo).length,
  };
  const byDue = t => f === "vencidas" ? (t.dateTo && t.dateTo < today) : f === "novencidas" ? (t.dateTo && t.dateTo >= today) : f === "sinfecha" ? !t.dateTo : true;
  const list = all.filter(byDue)
    .sort((a, b) => f === "vencidas" || f === "novencidas" ? String(a.dateTo).localeCompare(String(b.dateTo)) : b.updated - a.updated)
    .slice(0, 80)
    .map(t => ({ ...t, overdue: !!(t.dateTo && t.dateTo < today) }));
  return json({ tasks: list, counts });
});

// Función programada: recoge los cambios hechos en ClickUp cada 5 minutos, aunque nadie tenga la web abierta.
import { checkEnv } from "../lib/common.mjs";
import { pullFromClickUp } from "../lib/clickup.mjs";

export default async () => {
  try { checkEnv(); const r = await pullFromClickUp({ force: true }); console.log("clickup-sync", JSON.stringify(r)); }
  catch (e) { console.error("clickup-sync", e.message); }
  return new Response("ok");
};
export const config = { schedule: "*/5 * * * *" };

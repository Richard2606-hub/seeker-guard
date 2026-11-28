// Lists the Gemini model names your LLM_API_KEY can call, so LLM_MODEL in .env can be set to one that exists.
// Usage: npm run models
import "dotenv/config";
import { LLM_BASE_URL } from "./integrations.js";

const key = process.env.LLM_API_KEY;
if (!key) {
  console.error("LLM_API_KEY is empty in agent/.env");
  process.exit(1);
}
const res = await fetch(`${LLM_BASE_URL}/models`, { headers: { Authorization: `Bearer ${key}` } });
if (!res.ok) {
  console.error("Model list failed:", res.status, await res.text());
  process.exit(1);
}
const body: any = await res.json();
const ids: string[] = (body?.data ?? []).map((m: any) => String(m.id).replace(/^models\//, ""));
console.log(ids.filter((id) => id.includes("flash")).join("\n") || ids.join("\n"));

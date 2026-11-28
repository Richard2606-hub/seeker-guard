// LLM, Firecrawl, ElevenLabs and Supabase. Each one degrades gracefully when its key is missing,
// so the core Solana flow always works in a demo.
import { createClient, SupabaseClient } from "@supabase/supabase-js";

const env = (k: string) => process.env[k] ?? "";

// ---------------- LLM: Google Gemini (OpenAI-compatible endpoint) ----------------

export const LLM_BASE_URL = (env("LLM_BASE_URL") || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/+$/, "");
export const LLM_MODEL = env("LLM_MODEL") || "gemini-3.5-flash-lite";
// Tried in order when the main model is overloaded (503/429) or too slow, so a demo never hangs.
export const LLM_FALLBACK_MODELS = (env("LLM_FALLBACK_MODELS") || "gemini-3.1-flash-lite,gemini-3.8-flash")
  .split(",").map((m) => m.trim()).filter(Boolean);
const LLM_TIMEOUT_MS = Number(env("LLM_TIMEOUT_MS")) || 8_000;

async function llmOnce(model: string, system: string, user: string): Promise<string | null> {
  try {
    const res = await fetch(`${LLM_BASE_URL}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env("LLM_API_KEY")}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [
          { role: "system", content: system + "\nReply with ONE JSON object only, no prose." },
          { role: "user", content: user },
        ],
      }),
    });
    if (!res.ok) {
      console.warn(`LLM error (${model})`, res.status, (await res.text()).slice(0, 200));
      return null;
    }
    const body: any = await res.json();
    return body?.choices?.[0]?.message?.content ?? "";
  } catch (e) {
    console.warn(`LLM call failed (${model}):`, (e as Error).name === "TimeoutError" ? `timed out after ${LLM_TIMEOUT_MS} ms` : e);
    return null;
  }
}

export async function llmJson<T>(system: string, user: string): Promise<T | null> {
  if (!env("LLM_API_KEY")) return null;
  for (const model of [LLM_MODEL, ...LLM_FALLBACK_MODELS.filter((m) => m !== LLM_MODEL)]) {
    const text = await llmOnce(model, system, user);
    if (text === null) continue;
    const match = text.match(/\{[\s\S]*\}/);
    try {
      return match ? (JSON.parse(match[0]) as T) : null;
    } catch {
      return null;
    }
  }
  return null;
}

// ---------------- Firecrawl: scam intel ----------------

const BASE58_ADDR = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:com|xyz|io|app|net|org|fun|site|online|live|pro)\b/gi;

let scamCache: { addresses: Set<string>; domains: Set<string>; at: number } = {
  addresses: new Set(),
  domains: new Set(),
  at: 0,
};

export async function scamIntel() {
  const fresh = Date.now() - scamCache.at < 30 * 60_000;
  const sources = (env("SCAM_SOURCES") || "https://raw.githubusercontent.com/phantom/blocklist/master/blocklist.yaml").split(",").map((s) => s.trim()).filter(Boolean);
  if (fresh || !env("FIRECRAWL_API_KEY") || sources.length === 0) return scamCache;

  const addresses = new Set<string>();
  const domains = new Set<string>();
  for (const url of sources) {
    try {
      const res = await fetch("https://api.firecrawl.dev/v2/scrape", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${env("FIRECRAWL_API_KEY")}` },
        body: JSON.stringify({ url, formats: ["markdown"] }),
      });
      const body: any = await res.json();
      const md: string = body?.data?.markdown ?? "";
      md.match(BASE58_ADDR)?.forEach((a) => addresses.add(a));
      md.match(DOMAIN)?.forEach((d) => domains.add(d.toLowerCase()));
    } catch (e) {
      console.warn("Firecrawl failed for", url, e);
    }
  }
  scamCache = { addresses, domains, at: Date.now() };
  console.log(`Scam intel refreshed: ${addresses.size} addresses, ${domains.size} domains`);
  return scamCache;
}

// ---------------- ElevenLabs: spoken verdicts ----------------

export async function speak(text: string): Promise<Buffer | null> {
  if (!env("ELEVENLABS_API_KEY")) return null;
  const voice = env("ELEVENLABS_VOICE_ID") || "21m00Tcm4TlvDq8ikWAM";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "xi-api-key": env("ELEVENLABS_API_KEY"), Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: env("ELEVENLABS_MODEL_ID") || "eleven_flash_v2_5" }),
  });
  if (!res.ok) {
    console.warn("ElevenLabs error", res.status, await res.text());
    return null;
  }
  return Buffer.from(await res.arrayBuffer());
}

// ---------------- Supabase: verdict history ----------------

let supabase: SupabaseClient | null = null;
function db() {
  if (!supabase && env("SUPABASE_URL") && env("SUPABASE_SERVICE_ROLE_KEY")) {
    supabase = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
  }
  return supabase;
}

export async function logVerdict(row: Record<string, unknown>) {
  const client = db();
  if (!client) return;
  const { error } = await client.from("verdicts").insert(row);
  if (error) console.warn("Supabase insert failed", error.message);
}

export async function history(owner: string) {
  const client = db();
  if (!client) return [];
  const { data } = await client.from("verdicts").select("*").eq("owner", owner).order("created_at", { ascending: false }).limit(50);
  return data ?? [];
}

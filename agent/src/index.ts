import "dotenv/config";
import { readFileSync } from "node:fs";
import express from "express";
import cors from "cors";
import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,

} from "@solana/web3.js";
import { agentTransferIx, fetchVault, recordBlockIx, sendAndPoll } from "./vault.js";
import { analyze, REASON } from "./risk.js";
import { history, llmJson, logVerdict, scamIntel, speak } from "./integrations.js";
import { landingHtml } from "./landing.js";

const conn = new Connection(process.env.RPC_URL ?? "https://api.devnet.solana.com", "confirmed");
// Agent key: AGENT_SECRET_KEY (the keypair file's JSON array, for hosts like Render) or a keypair file.
const agent = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(process.env.AGENT_SECRET_KEY || readFileSync(process.env.AGENT_KEYPAIR_PATH ?? "./agent.json", "utf8")))
);

const app = express();
app.use(cors());
app.use(express.json());

const toLamports = (sol: number) => BigInt(Math.round(sol * LAMPORTS_PER_SOL));
const wrap = (fn: express.RequestHandler): express.RequestHandler => async (req, res, next) => {
  try {
    await fn(req, res, next);
  } catch (e: any) {
    console.error(e);
    res.status(400).json({ error: e?.message ?? String(e) });
  }
};

app.get("/", (_req, res) => res.type("html").send(landingHtml));
app.get("/health", (_req, res) => res.json({ ok: true, agent: agent.publicKey.toBase58() }));

app.get("/vault/:owner", wrap(async (req, res) => {
  const v = await fetchVault(conn, new PublicKey(req.params.owner));
  if (!v) return void res.status(404).json({ error: "no vault" });
  res.json({
    address: v.address.toBase58(),
    agent: v.agent.toBase58(),
    dailyCapSol: Number(v.dailyCap) / LAMPORTS_PER_SOL,
    spentTodaySol: Number(v.spentToday) / LAMPORTS_PER_SOL,
    balanceSol: v.lamports / LAMPORTS_PER_SOL,
    allowlist: v.allowlist.map((k) => k.toBase58()),
    verdicts: Number(v.verdicts),
    blocked: Number(v.blocked),
  });
}));

// Natural language -> structured payment request.
app.post("/intent", wrap(async (req, res) => {
  const text: string = req.body.text ?? "";
  const parsed = await llmJson<{ destination: string; amountSol: number }>(
    'Extract a Solana SOL payment from the user text. JSON: {"destination": base58 address or "", "amountSol": number or 0}',
    text
  );
  if (parsed?.destination) return void res.json(parsed);
  // Fallback parser: "send 0.1 SOL to <address>"
  const m = text.match(/([\d.]+)\s*sol.*?([1-9A-HJ-NP-Za-km-z]{32,44})/i);
  res.json(m ? { destination: m[2], amountSol: Number(m[1]) } : { destination: "", amountSol: 0 });
}));

async function evaluate(body: any) {
  const owner = new PublicKey(body.owner);
  const destination = new PublicKey(body.destination);
  const lamports = toLamports(Number(body.amountSol));
  const intent = String(body.intent ?? "");
  const vault = await fetchVault(conn, owner);
  const verdict = await analyze(conn, vault, destination, lamports, intent);
  return { owner, destination, lamports, intent, vault, verdict };
}

app.post("/analyze", wrap(async (req, res) => {
  const { verdict } = await evaluate(req.body);
  res.json(verdict);
}));

// Agent acts: pays if safe, otherwise records the blocked attempt on-chain.
app.post("/execute", wrap(async (req, res) => {
  const { owner, destination, lamports, intent, vault, verdict } = await evaluate(req.body);
  const hash = Buffer.from(verdict.verdictHash, "hex");
  const proceed = verdict.decision === "ALLOW" || (verdict.decision === "WARN" && req.body.confirmWarn === true);

  let signature: string | null = null;
  let action: "paid" | "blocked_recorded" | "needs_confirmation" | "blocked_offchain";
  if (proceed) {
    signature = await sendAndPoll(conn, new Transaction().add(agentTransferIx(owner, agent.publicKey, destination, lamports, hash)), [agent]);
    action = "paid";
  } else if (verdict.decision === "WARN") {
    action = "needs_confirmation";
  } else if (vault) {
    signature = await sendAndPoll(
      conn,
      new Transaction().add(recordBlockIx(owner, agent.publicKey, destination, lamports, hash, verdict.primaryReason || REASON.SUSPICIOUS_INTENT)),
      [agent]
    );
    action = "blocked_recorded";
  } else {
    action = "blocked_offchain";
  }

  await logVerdict({
    owner: owner.toBase58(),
    destination: destination.toBase58(),
    amount_sol: Number(lamports) / LAMPORTS_PER_SOL,
    intent,
    decision: verdict.decision,
    score: verdict.score,
    findings: verdict.findings,
    explanation: verdict.explanation,
    verdict_hash: verdict.verdictHash,
    action,
    signature,
  });

  res.json({ action, signature, verdict, explorer: signature ? `https://explorer.solana.com/tx/${signature}?cluster=devnet` : null });
}));

// Voice: POST {text} or GET ?text= (GET is handy as an audio URI in the mobile app).
const voiceHandler = wrap(async (req, res) => {
  const text = String(req.body?.text ?? req.query.text ?? "").slice(0, 600);
  const audio = await speak(text);
  if (!audio) return void res.status(503).json({ error: "ElevenLabs not configured" });
  res.setHeader("Content-Type", "audio/mpeg");
  res.send(audio);
});
app.post("/speak", voiceHandler);
app.get("/speak", voiceHandler);

app.get("/history/:owner", wrap(async (req, res) => res.json(await history(req.params.owner))));

// On Vercel the platform serves the exported app; locally (and on any plain Node host) we listen.
if (!process.env.VERCEL) {
  const port = Number(process.env.PORT ?? 8787);
  app.listen(port, () => {
    console.log(`SeekerGuard agent on :${port} — agent key ${agent.publicKey.toBase58()}`);
    scamIntel().catch((e) => console.warn("Scam intel warm-up failed", e)); // load Firecrawl lists before the first request
  });
}

export default app;

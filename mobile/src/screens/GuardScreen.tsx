// SeekerGuard main screen: vault setup (owner signs via Mobile Wallet Adapter), the agent request,
// and the verdict card with voice. Uses the template's cached wallet session (useAuthorization),
// so the app remembers the connected wallet across restarts.
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Connection, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAudioPlayer } from "expo-audio";
import { addAllowedIx, depositIx, initializeVaultIx } from "../utils/guardVault";
import { useAuthorization } from "../utils/useAuthorization";
import { useMobileWallet } from "../utils/useMobileWallet";

// Set at build time: EXPO_PUBLIC_BACKEND_URL=https://<deployed backend> for the judges' APK.
// Release builds read it from mobile/.env; for a USB-connected phone use .env.local + `adb reverse tcp:8787 tcp:8787`.
const BACKEND_URL = (process.env.EXPO_PUBLIC_BACKEND_URL ?? "http://localhost:8787").replace(/\/+$/, "");
const RPC_URL = process.env.EXPO_PUBLIC_RPC_URL ?? "https://api.devnet.solana.com";

// Confirm by polling over HTTP: public devnet RPCs often refuse the WebSocket confirmTransaction uses.
async function waitForConfirmation(conn: Connection, sig: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const st = (await conn.getSignatureStatuses([sig])).value[0];
    if (st?.err) throw new Error(`Transaction failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return;
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("Transaction not confirmed in time; check Explorer");
}

const connection = new Connection(RPC_URL, "confirmed");
const api = async (path: string, body?: unknown) => {
  const res = await fetch(`${BACKEND_URL}${path}`, body === undefined ? undefined : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? res.statusText);
  return json;
};

type Verdict = { decision: "ALLOW" | "WARN" | "BLOCK"; score: number; explanation: string; findings: { message: string }[] };

export default function GuardScreen() {
  const { selectedAccount } = useAuthorization();
  const wallet = useMobileWallet();
  const owner: PublicKey | null = selectedAccount?.publicKey ?? null;
  const [vault, setVault] = useState<any>(null);
  const [cap, setCap] = useState("0.5");
  const [deposit, setDeposit] = useState("0.3");
  const [allow, setAllow] = useState("");
  const [request, setRequest] = useState("");
  const [last, setLast] = useState<{ action: string; verdict: Verdict; explorer: string | null; pending?: any } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await fn(); } catch (e: any) { setError(e?.message ?? String(e)); } finally { setBusy(false); }
  };

  const refresh = useCallback(async (pk: PublicKey) => {
    try { setVault(await api(`/vault/${pk.toBase58()}`)); } catch { setVault(null); }
  }, []);

  // Load the vault whenever the connected wallet changes (including the cached one on app start).
  const ownerKey = owner?.toBase58();
  useEffect(() => {
    if (owner) refresh(owner);
    else setVault(null);
  }, [ownerKey]);

  // Mobile Wallet Adapter: the owner signs and sends each policy transaction in their wallet.
  const withWallet = async (build: (owner: PublicKey) => TransactionInstruction[]) => {
    const pk = owner ?? (await wallet.connect()).publicKey;
    const { context: { slot: minContextSlot }, value: { blockhash } } = await connection.getLatestBlockhashAndContext();
    const tx = new Transaction({ feePayer: pk, recentBlockhash: blockhash }).add(...build(pk));
    const sig = await wallet.signAndSendTransaction(tx, minContextSlot);
    await waitForConfirmation(connection, sig);
    return pk;
  };

  const connect = () => run(async () => { await refresh((await wallet.connect()).publicKey); });

  const createVault = () => run(async () => {
    const { agent } = await api("/health");
    const pk = await withWallet((o) => [
      initializeVaultIx(o, new PublicKey(agent), BigInt(Math.round(Number(cap) * LAMPORTS_PER_SOL))),
    ]);
    await refresh(pk);
  });

  const fund = () => run(async () => {
    const pk = await withWallet((o) => [depositIx(o, BigInt(Math.round(Number(deposit) * LAMPORTS_PER_SOL)))]);
    await refresh(pk);
  });

  const addAllowed = () => run(async () => {
    const pk = await withWallet((o) => [addAllowedIx(o, new PublicKey(allow.trim()))]);
    setAllow("");
    await refresh(pk);
  });

  // Ask the agent in plain language. It parses, risk-checks, then pays or records a block on-chain.
  const askAgent = (confirmWarn = false) => run(async () => {
    if (!owner) throw new Error("Connect your wallet first");
    const parsed = last?.pending && confirmWarn ? last.pending : await api("/intent", { text: request });
    if (!parsed.destination) throw new Error("Couldn't find an address and amount in that request");
    const body = { owner: owner.toBase58(), destination: parsed.destination, amountSol: parsed.amountSol, intent: request, confirmWarn };
    const result = await api("/execute", body);
    setLast({ ...result, pending: result.action === "needs_confirmation" ? parsed : undefined });
    await refresh(owner);
    speak(result.verdict.explanation);
  });

  const speak = (text: string) => {
    try {
      createAudioPlayer({ uri: `${BACKEND_URL}/speak?text=${encodeURIComponent(text)}` }).play();
    } catch { /* voice is optional */ }
  };

  const color = last?.verdict.decision === "ALLOW" ? "#1f9d55" : last?.verdict.decision === "WARN" ? "#d69e2e" : "#e53e3e";

  return (
    <ScrollView style={{ backgroundColor: "#fff" }} contentContainerStyle={s.page}>
      <Text style={s.title}>SeekerGuard</Text>
      <Text style={s.sub}>Your AI agent spends only within rules enforced on Solana.</Text>

      {!owner ? (
        <Btn label="Connect wallet" onPress={connect} />
      ) : (
        <View style={s.card}>
          <Text style={s.label}>Owner {owner.toBase58().slice(0, 6)}…</Text>
          {vault ? (
            <>
              <Text style={s.big}>{vault.balanceSol.toFixed(3)} SOL in vault</Text>
              <Text>Spent today {vault.spentTodaySol} / {vault.dailyCapSol} SOL cap</Text>
              <Text>Allowlist: {vault.allowlist.length} · Verdicts on-chain: {vault.verdicts} · Blocked: {vault.blocked}</Text>
            </>
          ) : (
            <>
              <Text>No vault yet. Daily cap (SOL):</Text>
              <TextInput style={s.input} value={cap} onChangeText={setCap} keyboardType="decimal-pad" />
              <Btn label="Create guard vault" onPress={createVault} />
            </>
          )}
        </View>
      )}

      {vault && (
        <View style={s.card}>
          <Text style={s.label}>Fund & policy</Text>
          <TextInput style={s.input} value={deposit} onChangeText={setDeposit} keyboardType="decimal-pad" />
          <Btn label="Deposit SOL" onPress={fund} />
          <TextInput style={s.input} value={allow} onChangeText={setAllow} placeholder="Address to allow" autoCapitalize="none" />
          <Btn label="Add to allowlist" onPress={addAllowed} />
        </View>
      )}

      {vault && (
        <View style={s.card}>
          <Text style={s.label}>Ask your agent</Text>
          <TextInput style={[s.input, { minHeight: 70 }]} multiline value={request} onChangeText={setRequest}
            placeholder="send 0.05 SOL to <address> for the API bill" />
          <Btn label="Run agent" onPress={() => askAgent(false)} />
        </View>
      )}

      {last && (
        <View style={[s.card, { borderColor: color, borderWidth: 2 }]}>
          <Text style={[s.big, { color }]}>{last.verdict.decision} · risk {last.verdict.score}</Text>
          <Text style={{ marginVertical: 6 }}>{last.verdict.explanation}</Text>
          {last.verdict.findings.map((f, i) => <Text key={i}>• {f.message}</Text>)}
          <Text style={s.label}>Action: {last.action}</Text>
          {last.explorer && <Btn label="View on Solana Explorer" onPress={() => Linking.openURL(last.explorer!)} />}
          <Btn label="🔊 Hear explanation" onPress={() => speak(last.verdict.explanation)} />
          {last.action === "needs_confirmation" && <Btn label="I understand — send anyway" onPress={() => askAgent(true)} />}
        </View>
      )}

      {busy && <ActivityIndicator style={{ marginTop: 12 }} />}
      {!!error && <Text style={s.error}>{error}</Text>}
    </ScrollView>
  );
}

const Btn = ({ label, onPress }: { label: string; onPress: () => void }) => (
  <Pressable style={s.btn} onPress={onPress}><Text style={s.btnText}>{label}</Text></Pressable>
);

const s = StyleSheet.create({
  page: { padding: 20, gap: 12 },
  title: { fontSize: 28, fontWeight: "700" },
  sub: { color: "#666", marginBottom: 8 },
  card: { padding: 14, borderRadius: 12, backgroundColor: "#f4f4f6", gap: 6 },
  label: { fontWeight: "600", marginTop: 4 },
  big: { fontSize: 20, fontWeight: "700" },
  input: { backgroundColor: "#fff", borderRadius: 8, padding: 10, borderWidth: 1, borderColor: "#ddd" },
  btn: { backgroundColor: "#512da8", padding: 12, borderRadius: 10, alignItems: "center", marginTop: 4 },
  btnText: { color: "#fff", fontWeight: "600" },
  error: { color: "#e53e3e", marginTop: 8 },
});

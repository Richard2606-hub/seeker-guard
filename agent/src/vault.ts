// Raw client for the guard_vault program (no IDL needed, so it works before `anchor build`).
import { createHash } from "node:crypto";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";

// Sends a transaction and confirms it by polling over HTTP. Public devnet RPCs often refuse the
// WebSocket that sendAndConfirmTransaction relies on (HTTP 429), which would hang the demo.
// Preflight simulation stays on, so a program error (e.g. the daily cap) throws with its logs.
export async function sendAndPoll(conn: Connection, tx: Transaction, signers: Keypair[], timeoutMs = 60_000): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer ??= signers[0].publicKey;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { value } = await conn.getSignatureStatuses([sig]);
    const st = value[0];
    if (st?.err) throw new Error(`Transaction ${sig} failed: ${JSON.stringify(st.err)}`);
    if (st?.confirmationStatus === "confirmed" || st?.confirmationStatus === "finalized") return sig;
    if ((await conn.getBlockHeight("confirmed")) > lastValidBlockHeight) throw new Error(`Transaction ${sig} expired before confirming`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Transaction ${sig} not confirmed within ${timeoutMs / 1000}s`);
}

export const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID ?? "49mzUyvcQJFJjTfTp9GSkhA6X7zTYjLWgm92AaSRuLkw"
);

const disc = (name: string) =>
  createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};

export function vaultPda(owner: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.toBuffer()], PROGRAM_ID)[0];
}

export interface VaultState {
  address: PublicKey;
  owner: PublicKey;
  agent: PublicKey;
  dailyCap: bigint;
  spentToday: bigint;
  dayStart: bigint;
  allowlist: PublicKey[];
  verdicts: bigint;
  blocked: bigint;
  lamports: number;
}

export async function fetchVault(conn: Connection, owner: PublicKey): Promise<VaultState | null> {
  const address = vaultPda(owner);
  const info = await conn.getAccountInfo(address);
  if (!info) return null;
  const d = info.data;
  let o = 8; // skip account discriminator
  const pk = () => { const k = new PublicKey(d.subarray(o, o + 32)); o += 32; return k; };
  const u64r = () => { const v = d.readBigUInt64LE(o); o += 8; return v; };
  const i64r = () => { const v = d.readBigInt64LE(o); o += 8; return v; };
  const ownerKey = pk();
  const agent = pk();
  const dailyCap = u64r();
  const spentToday = u64r();
  const dayStart = i64r();
  const len = d.readUInt32LE(o); o += 4;
  const allowlist: PublicKey[] = [];
  for (let i = 0; i < len; i++) allowlist.push(pk());
  const verdicts = u64r();
  const blocked = u64r();
  return { address, owner: ownerKey, agent, dailyCap, spentToday, dayStart, allowlist, verdicts, blocked, lamports: info.lamports };
}

// ---------- agent-signed instructions ----------

export function agentTransferIx(owner: PublicKey, agent: PublicKey, destination: PublicKey, lamports: bigint, verdictHash: Buffer) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: agent, isSigner: true, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([disc("agent_transfer"), u64(lamports), verdictHash]),
  });
}

export function recordBlockIx(owner: PublicKey, agent: PublicKey, destination: PublicKey, lamports: bigint, verdictHash: Buffer, reasonCode: number) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: agent, isSigner: true, isWritable: false },
    ],
    data: Buffer.concat([disc("record_block"), destination.toBuffer(), u64(lamports), verdictHash, Buffer.from([reasonCode])]),
  });
}

// ---------- owner-signed instructions (the mobile app builds the same ones) ----------

export function initializeVaultIx(owner: PublicKey, agent: PublicKey, dailyCapLamports: bigint) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc("initialize_vault"), agent.toBuffer(), u64(dailyCapLamports)]),
  });
}

export function depositIx(owner: PublicKey, lamports: bigint) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc("deposit"), u64(lamports)]),
  });
}

export function addAllowedIx(owner: PublicKey, destination: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: true },
    ],
    data: Buffer.concat([disc("add_allowed"), destination.toBuffer()]),
  });
}

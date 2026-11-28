// Owner-side instruction builders for the guard_vault program, React Native safe
// (no node:crypto — Anchor discriminators are precomputed).
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

// Keep in sync with Anchor.toml / declare_id! after `anchor keys sync`.
export const PROGRAM_ID = new PublicKey("49mzUyvcQJFJjTfTp9GSkhA6X7zTYjLWgm92AaSRuLkw");

const DISC = {
  initialize_vault: [48, 191, 163, 44, 71, 129, 63, 164],
  deposit: [242, 35, 198, 137, 82, 225, 242, 182],
  add_allowed: [249, 43, 102, 160, 98, 236, 59, 208],
  set_policy: [40, 133, 12, 157, 235, 202, 2, 132],
  remove_allowed: [73, 255, 50, 107, 212, 112, 72, 87],
  withdraw: [183, 18, 70, 156, 148, 109, 161, 34],
} as const;

const u64 = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};

export const vaultPda = (owner: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("vault"), owner.toBuffer()], PROGRAM_ID)[0];

const ownerKeys = (owner: PublicKey, withSystem: boolean) => [
  { pubkey: vaultPda(owner), isSigner: false, isWritable: true },
  { pubkey: owner, isSigner: true, isWritable: true },
  ...(withSystem ? [{ pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] : []),
];

export const initializeVaultIx = (owner: PublicKey, agent: PublicKey, dailyCapLamports: bigint) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: ownerKeys(owner, true),
    data: Buffer.concat([Buffer.from(DISC.initialize_vault), agent.toBuffer(), u64(dailyCapLamports)]),
  });

export const depositIx = (owner: PublicKey, lamports: bigint) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: ownerKeys(owner, true),
    data: Buffer.concat([Buffer.from(DISC.deposit), u64(lamports)]),
  });

export const addAllowedIx = (owner: PublicKey, destination: PublicKey) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: ownerKeys(owner, false),
    data: Buffer.concat([Buffer.from(DISC.add_allowed), destination.toBuffer()]),
  });

export const setPolicyIx = (owner: PublicKey, agent: PublicKey, dailyCapLamports: bigint) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: ownerKeys(owner, false),
    data: Buffer.concat([Buffer.from(DISC.set_policy), agent.toBuffer(), u64(dailyCapLamports)]),
  });

export const withdrawIx = (owner: PublicKey, lamports: bigint) =>
  new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: ownerKeys(owner, false),
    data: Buffer.concat([Buffer.from(DISC.withdraw), u64(lamports)]),
  });

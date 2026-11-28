//! SeekerGuard — guard vault for AI agents on Solana.
//!
//! The owner funds a vault PDA and names one AI agent key. The agent can only
//! move SOL out of the vault to allow-listed destinations, under a daily cap,
//! and every action (allowed or blocked) records the hash of the AI risk
//! verdict on-chain, giving a verifiable audit trail of what the agent did.

use anchor_lang::prelude::*;
use anchor_lang::system_program;

// Replace with your own id: run `anchor keys sync` after the first `anchor build`.
declare_id!("49mzUyvcQJFJjTfTp9GSkhA6X7zTYjLWgm92AaSRuLkw");

pub const MAX_ALLOWLIST: usize = 8;
pub const DAY_SECONDS: i64 = 86_400;

#[program]
pub mod guard_vault {
    use super::*;

    /// Owner creates their vault and names the agent key allowed to spend from it.
    pub fn initialize_vault(ctx: Context<InitializeVault>, agent: Pubkey, daily_cap: u64) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.owner = ctx.accounts.owner.key();
        vault.agent = agent;
        vault.daily_cap = daily_cap;
        vault.spent_today = 0;
        vault.day_start = Clock::get()?.unix_timestamp;
        vault.allowlist = Vec::new();
        vault.verdicts = 0;
        vault.blocked = 0;
        vault.bump = ctx.bumps.vault;
        emit!(VaultInitialized { owner: vault.owner, agent, daily_cap });
        Ok(())
    }

    /// Owner tops up the vault with SOL.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, GuardError::ZeroAmount);
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.owner.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                },
            ),
            amount,
        )?;
        Ok(())
    }

    /// Owner changes the agent key and/or daily cap.
    pub fn set_policy(ctx: Context<OwnerOnly>, agent: Pubkey, daily_cap: u64) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        vault.agent = agent;
        vault.daily_cap = daily_cap;
        emit!(PolicyUpdated { owner: vault.owner, agent, daily_cap });
        Ok(())
    }

    pub fn add_allowed(ctx: Context<OwnerOnly>, destination: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        require!(!vault.allowlist.contains(&destination), GuardError::AlreadyAllowed);
        require!(vault.allowlist.len() < MAX_ALLOWLIST, GuardError::AllowlistFull);
        vault.allowlist.push(destination);
        Ok(())
    }

    pub fn remove_allowed(ctx: Context<OwnerOnly>, destination: Pubkey) -> Result<()> {
        let vault = &mut ctx.accounts.vault;
        let before = vault.allowlist.len();
        vault.allowlist.retain(|d| d != &destination);
        require!(vault.allowlist.len() < before, GuardError::NotAllowed);
        Ok(())
    }

    /// Agent spends from the vault. Enforced on-chain: agent signature,
    /// allow-listed destination, daily cap, rent safety. Records the verdict hash.
    pub fn agent_transfer(ctx: Context<AgentTransfer>, amount: u64, verdict_hash: [u8; 32]) -> Result<()> {
        require!(amount > 0, GuardError::ZeroAmount);
        let now = Clock::get()?.unix_timestamp;
        let destination = ctx.accounts.destination.key();

        {
            let vault = &mut ctx.accounts.vault;
            require!(vault.allowlist.contains(&destination), GuardError::NotAllowed);
            if now - vault.day_start >= DAY_SECONDS {
                vault.day_start = now;
                vault.spent_today = 0;
            }
            let new_spent = vault.spent_today.checked_add(amount).ok_or(GuardError::Overflow)?;
            require!(new_spent <= vault.daily_cap, GuardError::DailyCapExceeded);
            vault.spent_today = new_spent;
            vault.verdicts = vault.verdicts.checked_add(1).ok_or(GuardError::Overflow)?;
        }

        let vault_info = ctx.accounts.vault.to_account_info();
        let rent_min = Rent::get()?.minimum_balance(vault_info.data_len());
        require!(
            vault_info.lamports().saturating_sub(amount) >= rent_min,
            GuardError::InsufficientFunds
        );
        ctx.accounts.vault.sub_lamports(amount)?;
        ctx.accounts.destination.add_lamports(amount)?;

        emit!(VerdictRecorded {
            vault: ctx.accounts.vault.key(),
            agent: ctx.accounts.agent.key(),
            destination,
            amount,
            verdict_hash,
            allowed: true,
            reason_code: 0,
            timestamp: now,
        });
        Ok(())
    }

    /// Agent records an action its risk engine BLOCKED, so the audit trail
    /// includes attacks that were caught, not only payments that went through.
    pub fn record_block(
        ctx: Context<AgentOnly>,
        destination: Pubkey,
        amount: u64,
        verdict_hash: [u8; 32],
        reason_code: u8,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let vault = &mut ctx.accounts.vault;
        vault.verdicts = vault.verdicts.checked_add(1).ok_or(GuardError::Overflow)?;
        vault.blocked = vault.blocked.checked_add(1).ok_or(GuardError::Overflow)?;
        emit!(VerdictRecorded {
            vault: vault.key(),
            agent: ctx.accounts.agent.key(),
            destination,
            amount,
            verdict_hash,
            allowed: false,
            reason_code,
            timestamp: now,
        });
        Ok(())
    }

    /// Owner withdraws SOL (keeps the vault rent-exempt).
    pub fn withdraw(ctx: Context<OwnerOnly>, amount: u64) -> Result<()> {
        require!(amount > 0, GuardError::ZeroAmount);
        let vault_info = ctx.accounts.vault.to_account_info();
        let rent_min = Rent::get()?.minimum_balance(vault_info.data_len());
        require!(
            vault_info.lamports().saturating_sub(amount) >= rent_min,
            GuardError::InsufficientFunds
        );
        ctx.accounts.vault.sub_lamports(amount)?;
        ctx.accounts.owner.add_lamports(amount)?;
        Ok(())
    }
}

// ---------- accounts ----------

#[account]
#[derive(InitSpace)]
pub struct Vault {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub daily_cap: u64,
    pub spent_today: u64,
    pub day_start: i64,
    #[max_len(8)]
    pub allowlist: Vec<Pubkey>,
    pub verdicts: u64,
    pub blocked: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct InitializeVault<'info> {
    #[account(
        init,
        payer = owner,
        space = 8 + Vault::INIT_SPACE,
        seeds = [b"vault", owner.key().as_ref()],
        bump
    )]
    pub vault: Account<'info, Vault>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut, seeds = [b"vault", owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnerOnly<'info> {
    #[account(mut, seeds = [b"vault", owner.key().as_ref()], bump = vault.bump, has_one = owner)]
    pub vault: Account<'info, Vault>,
    #[account(mut)]
    pub owner: Signer<'info>,
}

#[derive(Accounts)]
pub struct AgentTransfer<'info> {
    #[account(mut, seeds = [b"vault", vault.owner.as_ref()], bump = vault.bump, has_one = agent)]
    pub vault: Account<'info, Vault>,
    pub agent: Signer<'info>,
    /// CHECK: only receives lamports; must be on the vault allowlist (checked in handler).
    #[account(mut)]
    pub destination: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct AgentOnly<'info> {
    #[account(mut, seeds = [b"vault", vault.owner.as_ref()], bump = vault.bump, has_one = agent)]
    pub vault: Account<'info, Vault>,
    pub agent: Signer<'info>,
}

// ---------- events & errors ----------

#[event]
pub struct VaultInitialized {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub daily_cap: u64,
}

#[event]
pub struct PolicyUpdated {
    pub owner: Pubkey,
    pub agent: Pubkey,
    pub daily_cap: u64,
}

#[event]
pub struct VerdictRecorded {
    pub vault: Pubkey,
    pub agent: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
    pub verdict_hash: [u8; 32],
    pub allowed: bool,
    pub reason_code: u8,
    pub timestamp: i64,
}

#[error_code]
pub enum GuardError {
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Destination is not on the vault allowlist")]
    NotAllowed,
    #[msg("Destination is already on the allowlist")]
    AlreadyAllowed,
    #[msg("Allowlist is full")]
    AllowlistFull,
    #[msg("Daily spending cap exceeded")]
    DailyCapExceeded,
    #[msg("Vault would drop below rent-exempt minimum")]
    InsufficientFunds,
    #[msg("Arithmetic overflow")]
    Overflow,
}

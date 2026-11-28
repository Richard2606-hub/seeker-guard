# SeekerGuard Android app

Built from the official [Solana Mobile Expo template](https://github.com/solana-mobile/solana-mobile-expo-template) (v3.0.0, Expo SDK 52). The **Guard** tab ([`src/screens/GuardScreen.tsx`](src/screens/GuardScreen.tsx)) is the SeekerGuard UI:

- connect a wallet over Mobile Wallet Adapter (the session is cached, so the app remembers it);
- create the vault, deposit, and allow-list addresses: each is a transaction the owner signs in their wallet ([`src/utils/guardVault.ts`](src/utils/guardVault.ts));
- ask the agent in plain language, then see the verdict card, hear it via ElevenLabs, and open the transaction on Solana Explorer.

Build: see the root [README](../README.md#3-android-app).

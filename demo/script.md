# The Pit: demo video script (about 2.5 minutes)

Each scene is one screen of the app. The text is the voice-over.

| # | Screen | Voice-over |
|---|---|---|
| 0 | Title card | This is The Pit. Every crypto narrative fights in the pit, and you pick the winner. |
| 1 | Home page, top | Crypto doesn't move one coin at a time. It moves in waves: memes, AI agents, real-world assets. But there's no simple way to bet on a whole trend. The Pit turns CoinGecko's category market caps into perpetual futures on Solana, and uses them as a prediction market that never expires. |
| 2 | Market cards | There are thirteen markets, and each one asks a plain question. Will meme coins keep pumping? Will cats finally beat the dogs? The price is the category's total market cap on CoinGecko, and it updates every three minutes. |
| 3 | Wallet connected | To play, connect a Solana wallet on devnet. New wallets get a little devnet SOL for fees, and then grab ten thousand free play chips. Chips are a token minted by our own program, once a day per wallet, and they have no money value. |
| 4 | Chips claimed | That's it. The chips are in the wallet, and the token shows up by name, with its own logo. |
| 5 | Trade panel | Pick a narrative and call it. Long if you think it grows, short if you think it shrinks. Before you trade, The Pit shows what happens in plain numbers: how much you win or lose if the price moves ten percent, and where the position gets closed. |
| 6 | Open position | The position lives on-chain. You see your entry, live profit and loss, funding, and liquidation price. If most players bet the same way, the crowded side pays funding to the other side, so the market itself becomes a live prediction. |
| 7 | Solana Explorer, program | Under the hood, an Anchor program on Solana holds every chip and enforces every rule. A keeper reads CoinGecko's categories endpoint and writes each index on-chain. Only the oracle key can update prices, one update can't move a price more than fifteen percent, and trading stops if prices go stale. |
| 8 | GitHub README, security | All math is checked integer math, and every rounding goes against the trader. Twenty-three tests, including attacks on other people's positions and fake vaults, all pass. The code is open source. |
| 9 | End card | The Pit. Trade crypto narratives with chips. Try it at the pits dot fun. |

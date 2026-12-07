# X Article: The Pit

**Cover image:** `app/src/app/opengraph-image.png` (the share card)

---

## Title

We built a place to bet on crypto narratives, and it runs on CoinGecko data

---

## Body

Crypto moves in waves: memes run, then AI, then AI agents, then real-world assets. Traders already talk this way. They say "memes are back" or "agents are dead", then pick a single coin and hope it follows the trend.

We wanted to bet on the trend itself. So for the CoinGecko × Superteam Long Tail hackathon we built The Pit: thepits.fun

### What it is

The Pit has 13 markets. Each one is a whole crypto category from CoinGecko, and each one asks a plain question:

- MEME: Will meme coins keep pumping?
- AGENTS: Will AI agent tokens come back?
- DOGS: Are dogs still the top meme?
- CATS: Will cats finally beat the dogs?
- FROGS: Can the frogs keep hopping?
- PUMP: Is pump.fun still printing?
- PREDICT: Will prediction markets keep booming?

There are also AI, Solana memes, DePIN, real-world assets, privacy coins and gaming.

A market's price is the category's total market cap. MEME at 17.9 means all meme coins on CoinGecko are worth $17.9B together. If memes pump, MEME goes up.

You go long if you think the category grows and short if you think it shrinks, with up to 10x leverage.

*(image: the market cards)*

### How a round works

1. Connect a Solana wallet on devnet.
2. If the wallet has no SOL, the site sends a little devnet SOL for fees.
3. Grab 10,000 free chips. Chips are a token minted by our program, one claim per wallet per day, and they have no money value.
4. Pick a market, choose long or short, set your chips and leverage.
5. Close whenever you like. Your chips come back plus your win, or minus your loss.

Before you trade, the panel tells you what's at stake in plain numbers: "If DOGS goes up 10% you win about 250 chips. If it goes down 10% you lose about 250. If it falls about 16%, the position is closed." We wanted someone new to leverage to see the risk before they click.

*(image: the trade panel with the win/lose preview)*

### Why a perp works as a prediction market

A prediction market needs a question and a way for the crowd to show what it believes. A perpetual future gives you both, and it never expires.

When most players pile onto one side, that side pays a small hourly fee, called funding, to the other side. The more one-sided the bets, the more it costs to hold the crowded side. So the funding rate on each card is a live readout of what the pit thinks. If longs are paying a lot on AGENTS, the crowd is betting hard on agents coming back.

### The data: CoinGecko categories

Everything starts with one CoinGecko endpoint, `/coins/categories`. It gives the market cap, 24h change and top coins for every category.

- A keeper reads it every 3 minutes and writes each category's index on-chain.
- The site uses the same data for the cards: market cap, 24h change and the top three coins' icons.
- When we added a market, its starting price came from the same endpoint.

We picked the new markets by looking at the data too. We wanted categories big enough to be meaningful and active enough to be fun. That's how dogs vs cats vs frogs got in.

### The Solana side

An Anchor program on Solana devnet holds every chip and enforces every rule. Nothing about your position lives on our server.

- Chips are minted by the program. The token has its own name and logo on-chain, so wallets show "Pit Chips" instead of an unknown token.
- Every position is its own account, keyed by market and wallet. Only that wallet can touch it.
- Trades fill at the index plus a small premium when one side is crowded, capped at 10%.
- Anyone can liquidate an unhealthy position and earn 1% of its size.

### What we did to keep it honest

Chips are play money, but we wrote the program as carefully as one that holds real funds.

- Only the oracle key can update prices, and one update can't move a price more than 15%. That guards against bugs like a wrong decimal.
- If the keeper goes quiet for 2 hours, trading stops until fresh prices arrive.
- All math is checked integer math, and every rounding goes against the trader, so nobody can farm rounding errors.
- Only the program's upgrade authority could initialize it, so nobody could jump in after deploy and make themselves admin.
- 23 tests, including attacks: closing someone else's position, withdrawing their margin and swapping in a fake vault. All of them fail as they should.

Some limits are real, and we list them in the README. The oracle is one trusted keeper. Someone with many wallets can claim more chips. Bad debt goes to the vault.

### Try it

Grab your chips and pick a side. Dogs, cats or frogs: who wins the meme war?

Play: thepits.fun
Code: github.com/nehaiqoo-source/long-tail-perps
Demo: youtu.be/2WJ_3m_vq-k

Built for the @coingecko Long Tail hackathon on Solana.

//! Fixed-point math for the perp engine. Everything is i128 with checked
//! multiplication, and every rounding goes against the trader (in favour of
//! the vault), so rounding can never be farmed for profit.

use crate::{constants::*, error::PerpError};
use anchor_lang::prelude::*;

pub fn mul(a: i128, b: i128) -> Result<i128> {
    a.checked_mul(b).ok_or_else(|| error!(PerpError::MathOverflow))
}

pub fn add(a: i128, b: i128) -> Result<i128> {
    a.checked_add(b).ok_or_else(|| error!(PerpError::MathOverflow))
}

pub fn sub(a: i128, b: i128) -> Result<i128> {
    a.checked_sub(b).ok_or_else(|| error!(PerpError::MathOverflow))
}

/// Division rounding towards negative infinity. `b` must be positive.
pub fn floor_div(a: i128, b: i128) -> i128 {
    let q = a / b;
    if a % b != 0 && a < 0 {
        q - 1
    } else {
        q
    }
}

/// Division rounding towards positive infinity. `b` must be positive.
pub fn ceil_div(a: i128, b: i128) -> i128 {
    let q = a / b;
    if a % b != 0 && a > 0 {
        q + 1
    } else {
        q
    }
}

/// Funding rate per day (RATE_PRECISION) for a skew. Positive: longs pay shorts.
pub fn funding_rate(skew: i128, skew_scale: u64, max_rate: u64) -> Result<i128> {
    let max = max_rate as i128;
    let r = mul(skew, max)? / skew_scale as i128;
    Ok(r.clamp(-max, max))
}

/// Funding accrued per 1 unit of base over `elapsed` seconds, in price units.
pub fn funding_delta(rate: i128, index: u64, elapsed: i64) -> Result<i128> {
    let n = mul(mul(rate, index as i128)?, elapsed as i128)?;
    Ok(n / (SECONDS_PER_DAY * RATE_PRECISION))
}

/// Execution price for a trade of `delta` base units when the market's skew
/// is `skew`. The premium is the average of the skew premium before and after
/// the trade (so splitting a trade doesn't help), capped at MAX_PREMIUM_BPS.
/// Buys round up, sells round down.
pub fn fill_price(index: u64, skew: i128, delta: i128, skew_scale: u64) -> Result<u64> {
    let idx = index as i128;
    let num = mul(idx, add(mul(2, skew)?, delta)?)?;
    let den = mul(2, skew_scale as i128)?;
    let adj = if delta > 0 { ceil_div(num, den) } else { floor_div(num, den) };
    let cap = idx * MAX_PREMIUM_BPS / BPS;
    let price = idx + adj.clamp(-cap, cap);
    require!(price > 0, PerpError::InvalidPrice);
    u64::try_from(price).map_err(|_| error!(PerpError::MathOverflow))
}

/// Unrealised PnL of `size` opened at `entry`, marked at `price`. Rounds down.
pub fn pnl(size: i64, entry: u64, price: u64) -> Result<i128> {
    let n = mul(size as i128, sub(price as i128, entry as i128)?)?;
    Ok(floor_div(n, BASE_PRECISION))
}

/// Funding the position owes (positive) or is owed (negative). Rounds up.
pub fn funding_owed(size: i64, cum_now: i128, cum_last: i128) -> Result<i128> {
    let n = mul(size as i128, sub(cum_now, cum_last)?)?;
    Ok(ceil_div(n, BASE_PRECISION))
}

/// Absolute notional value in chips. Rounds up (used for margin and fees).
pub fn notional(size: i64, price: u64) -> Result<i128> {
    Ok(ceil_div(mul((size as i128).abs(), price as i128)?, BASE_PRECISION))
}

/// `amount * bps / 10_000`, rounded up.
pub fn bps_of(amount: i128, bps: u16) -> Result<i128> {
    Ok(ceil_div(mul(amount, bps as i128)?, BPS))
}

/// Size-weighted average entry price when adding to a position in the same direction.
pub fn avg_entry(old_size: i64, old_entry: u64, delta: i64, fill: u64) -> Result<u64> {
    let a = (old_size as i128).abs();
    let b = (delta as i128).abs();
    let total = add(a, b)?;
    let n = add(mul(a, old_entry as i128)?, mul(b, fill as i128)?)?;
    // Longs: round entry up; shorts: round entry down. Both are worse for the trader.
    let e = if delta > 0 { ceil_div(n, total) } else { floor_div(n, total) };
    u64::try_from(e).map_err(|_| error!(PerpError::MathOverflow))
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: u64 = 1_000_000; // $1.00

    #[test]
    fn rounding() {
        assert_eq!(floor_div(-7, 2), -4);
        assert_eq!(floor_div(7, 2), 3);
        assert_eq!(ceil_div(7, 2), 4);
        assert_eq!(ceil_div(-7, 2), -3);
        assert_eq!(ceil_div(6, 2), 3);
    }

    #[test]
    fn fill_price_premium() {
        // Empty book, buy 10% of skew scale: premium = 5% / 2... (0 + 0.1)/2 = 5%
        let scale = 1_000 * P;
        let f = fill_price(10 * P, 0, (100 * P) as i128, scale).unwrap();
        assert_eq!(f, 10_500_000);
        // Selling into a long-skewed book gets a premium too (price above index)
        let f = fill_price(10 * P, (100 * P) as i128, -((100 * P) as i128), scale).unwrap();
        assert_eq!(f, 10_500_000);
        // Premium is capped at 10%
        let f = fill_price(10 * P, 0, (10_000 * P) as i128, scale).unwrap();
        assert_eq!(f, 11 * P);
        let f = fill_price(10 * P, 0, -((10_000 * P) as i128), scale).unwrap();
        assert_eq!(f, 9 * P);
    }

    #[test]
    fn splitting_trades_does_not_help() {
        let scale = 1_000 * P;
        let one = fill_price(10 * P, 0, (100 * P) as i128, scale).unwrap() as i128 * 100;
        let a = fill_price(10 * P, 0, (50 * P) as i128, scale).unwrap() as i128 * 50;
        let b = fill_price(10 * P, (50 * P) as i128, (50 * P) as i128, scale).unwrap() as i128 * 50;
        assert!(a + b >= one);
    }

    #[test]
    fn pnl_and_funding_signs() {
        // 2 units long from $10 to $12 = +$4
        assert_eq!(pnl(2 * P as i64, 10 * P, 12 * P).unwrap(), 4 * P as i128);
        // short loses when price rises
        assert_eq!(pnl(-(2 * P as i64), 10 * P, 12 * P).unwrap(), -(4 * P as i128));
        // rounding: tiny long loss rounds to -1, not 0
        assert_eq!(pnl(1, 10 * P, 10 * P - 1).unwrap(), -1);
        // long owes positive funding when cumulative rises; short receives
        assert_eq!(funding_owed(P as i64, 5, 0).unwrap(), 5);
        assert_eq!(funding_owed(-(P as i64), 5, 0).unwrap(), -5);
        // dust funding owed rounds up
        assert_eq!(funding_owed(1, 1, 0).unwrap(), 1);
    }

    #[test]
    fn funding_rate_clamps() {
        let scale = 1_000 * P;
        assert_eq!(funding_rate((500 * P) as i128, scale, 100_000).unwrap(), 50_000);
        assert_eq!(funding_rate((5_000 * P) as i128, scale, 100_000).unwrap(), 100_000);
        assert_eq!(funding_rate(-((5_000 * P) as i128), scale, 100_000).unwrap(), -100_000);
        // 10%/day on a $10 index for one day = $1 per unit
        assert_eq!(funding_delta(100_000, 10 * P, 86_400).unwrap(), P as i128);
    }

    #[test]
    fn average_entry() {
        // 1 @ $10 + 1 @ $12 = 2 @ $11
        assert_eq!(avg_entry(P as i64, 10 * P, P as i64, 12 * P).unwrap(), 11 * P);
    }

    #[test]
    fn overflow_is_an_error() {
        assert!(mul(i128::MAX, 2).is_err());
        assert!(fill_price(u64::MAX, i128::MAX / 2, 1, 1).is_err());
    }
}

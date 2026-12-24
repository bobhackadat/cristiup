export type CryptoBotSymbol = 'cryBTCUSD' | 'cryETHUSD';
export type MultiplierSide = 'MULTUP' | 'MULTDOWN';
export type StrategyMode = 'both' | 'zscore' | 'squeeze';
export type SignalStrategy = 'zscore' | 'squeeze';

export interface Candle1m {
  epoch: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface CryptoTick {
  epoch: number;
  quote: number;
}

export interface BotSignal {
  strategy: SignalStrategy;
  symbol: 'cryBTCUSD';
  side: MultiplierSide;
  epoch: number;
  zScore?: number;
  bbCompressionPct?: number;
}

const BAR_SECONDS = 60;
const MAX_CANDLES = 120;

function finitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function mean(values: number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function standardDeviation(values: number[], average: number): number {
  return Math.sqrt(mean(values.map(value => (value - average) ** 2)));
}

function bollingerWidth(values: number[]): number | null {
  if (values.length < 20) return null;
  const closes = values.slice(-20);
  const average = mean(closes);
  if (!finitePositive(average)) return null;
  return (4 * standardDeviation(closes, average) / average) * 100;
}

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const initial = mean(values.slice(0, period));
  const multiplier = 2 / (period + 1);
  return values.slice(period).reduce(
    (current, value) => value * multiplier + current * (1 - multiplier),
    initial
  );
}

function validCandle(candle: Candle1m): boolean {
  return (
    Number.isInteger(candle.epoch) &&
    finitePositive(candle.open) &&
    finitePositive(candle.high) &&
    finitePositive(candle.low) &&
    finitePositive(candle.close)
  );
}

export class BtcEth1mSignalEngine {
  private readonly candles: Record<CryptoBotSymbol, Candle1m[]> = {
    cryBTCUSD: [],
    cryETHUSD: [],
  };
  private readonly lastTick = new Map<CryptoBotSymbol, string>();
  private readonly firedKeys = new Set<string>();

  setHistory(symbol: CryptoBotSymbol, history: Candle1m[]): void {
    const sorted = history.filter(validCandle).sort((a, b) => a.epoch - b.epoch);
    const unique = new Map<number, Candle1m>();
    for (const candle of sorted) unique.set(candle.epoch, { ...candle });

    const priorLive = this.candles[symbol].filter(
      candle => !unique.has(candle.epoch)
    );
    this.candles[symbol] = [...unique.values(), ...priorLive]
      .sort((a, b) => a.epoch - b.epoch)
      .slice(-MAX_CANDLES);
  }

  getCandles(symbol: CryptoBotSymbol): Candle1m[] {
    return this.candles[symbol].map(candle => ({ ...candle }));
  }

  updateTick(symbol: CryptoBotSymbol, tick: CryptoTick): BotSignal[] {
    if (!Number.isInteger(tick.epoch) || !finitePositive(tick.quote)) return [];
    const tickKey = `${tick.epoch}:${tick.quote}`;
    if (this.lastTick.get(symbol) === tickKey) return [];
    this.lastTick.set(symbol, tickKey);

    const epoch = Math.floor(tick.epoch / BAR_SECONDS) * BAR_SECONDS;
    const candles = this.candles[symbol];
    const latest = candles[candles.length - 1];
    if (latest && epoch < latest.epoch) return [];

    if (latest?.epoch === epoch) {
      latest.high = Math.max(latest.high, tick.quote);
      latest.low = Math.min(latest.low, tick.quote);
      latest.close = tick.quote;
    } else {
      candles.push({
        epoch,
        open: tick.quote,
        high: tick.quote,
        low: tick.quote,
        close: tick.quote,
      });
      if (candles.length > MAX_CANDLES) candles.splice(0, candles.length - MAX_CANDLES);
    }

    return this.getSignals(epoch);
  }

  private getSignals(epoch: number): BotSignal[] {
    const signals: BotSignal[] = [];
    const btc = this.candles.cryBTCUSD;
    const eth = this.candles.cryETHUSD;
    const btcCurrent = btc[btc.length - 1];
    const ethCurrent = eth[eth.length - 1];

    if (btcCurrent?.epoch === epoch && ethCurrent?.epoch === epoch) {
      const ethByEpoch = new Map(eth.map(candle => [candle.epoch, candle.close]));
      const spreadValues = btc
        .filter(candle => ethByEpoch.has(candle.epoch))
        .map(candle => Math.log(ethByEpoch.get(candle.epoch)! / candle.close))
        .slice(-20);
      if (spreadValues.length === 20) {
        const average = mean(spreadValues);
        const deviation = standardDeviation(spreadValues, average);
        if (deviation > 0) {
          const zScore = (spreadValues[spreadValues.length - 1] - average) / deviation;
          if (zScore >= 2) {
            const signal = this.oncePerBar('zscore', epoch, 'MULTDOWN', zScore);
            if (signal) signals.push(signal);
          } else if (zScore <= -2) {
            const signal = this.oncePerBar('zscore', epoch, 'MULTUP', zScore);
            if (signal) signals.push(signal);
          }
        }
      }

    }

    if (btcCurrent?.epoch === epoch) {
      const closes = btc.map(candle => candle.close);
      if (closes.length >= 69) {
        const widths: number[] = [];
        for (let end = 19; end < closes.length; end += 1) {
          const width = bollingerWidth(closes.slice(0, end + 1));
          if (width !== null) widths.push(width);
        }
        const compressionRatios = widths.map((barWidth, index) => {
          if (index < 49) return null;
          const averageWidth = mean(widths.slice(index - 49, index + 1));
          return averageWidth > 0 ? (barWidth / averageWidth) * 100 : null;
        });
        const compressionPct = compressionRatios[compressionRatios.length - 1];
        const lastThreeRatios = compressionRatios.slice(-4, -1);
        const consecutiveCompressed =
          lastThreeRatios.length === 3 &&
          lastThreeRatios.every(ratio => ratio !== null && ratio <= 65);
        const average20 = mean(closes.slice(-20));
        const deviation20 = standardDeviation(closes.slice(-20), average20);
        const upperBand = average20 + 2 * deviation20;
        const lowerBand = average20 - 2 * deviation20;
        const ema50 = ema(closes, 50);
        const previousClose = closes[closes.length - 2];
        const previousAverage = mean(closes.slice(-21, -1));
        const previousDeviation = standardDeviation(closes.slice(-21, -1), previousAverage);
        const previousUpper = previousAverage + 2 * previousDeviation;
        const previousLower = previousAverage - 2 * previousDeviation;

        if (consecutiveCompressed && ema50 !== null) {
          if (btcCurrent.close > upperBand && previousClose <= previousUpper && btcCurrent.close > ema50) {
            const signal = this.oncePerBar('squeeze', epoch, 'MULTUP', undefined, compressionPct ?? undefined);
            if (signal) signals.push(signal);
          } else if (btcCurrent.close < lowerBand && previousClose >= previousLower && btcCurrent.close < ema50) {
            const signal = this.oncePerBar('squeeze', epoch, 'MULTDOWN', undefined, compressionPct ?? undefined);
            if (signal) signals.push(signal);
          }
        }
      }
    }

    return signals;
  }

  private oncePerBar(
    strategy: SignalStrategy,
    epoch: number,
    side: MultiplierSide,
    zScore?: number,
    bbCompressionPct?: number
  ): BotSignal | null {
    const key = `${strategy}:${epoch}`;
    if (this.firedKeys.has(key)) return null;
    this.firedKeys.add(key);
    return {
      strategy,
      symbol: 'cryBTCUSD',
      side,
      epoch,
      ...(zScore !== undefined && { zScore }),
      ...(bbCompressionPct !== undefined && { bbCompressionPct }),
    };
  }
}

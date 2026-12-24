'use client';

import { useBtcEth1mBot } from '@/hooks/use-btc-eth-1m-bot';
import type { DerivWS } from '@deriv/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { StrategyMode } from '@/lib/btc-eth-1m-signals';

interface BtcEth1mBotPanelProps {
  ws: DerivWS | null;
  isConnected: boolean;
  isAuthenticated: boolean;
  balance: number | null;
  btcMarketSelected: boolean;
  currentBtcTick: { epoch: number; quote: number } | null;
}

function formatPrice(value: number | undefined): string {
  return value === undefined ? '—' : value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function BtcEth1mBotPanel({
  ws,
  isConnected,
  isAuthenticated,
  balance,
  btcMarketSelected,
  currentBtcTick,
}: BtcEth1mBotPanelProps) {
  const bot = useBtcEth1mBot({
    ws,
    isConnected,
    isAuthenticated,
    balance,
    btcMarketSelected,
    currentBtcTick,
  });
  const btc = bot.candles.cryBTCUSD.at(-1);
  const eth = bot.candles.cryETHUSD.at(-1);

  return (
    <div className="w-full space-y-4">
      <div>
        <h2 className="text-base font-semibold">BTC / ETH 1-minute multiplier bot</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Signals are calculated from live 1-minute candles. Automated orders use BTC/USD.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Label htmlFor="bot-strategy" className="text-xs text-muted-foreground">Strategy</Label>
          <select
            id="bot-strategy"
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={bot.strategyMode}
            onChange={event => bot.setStrategyMode(event.target.value as StrategyMode)}
          >
            <option value="both">Combined (either)</option>
            <option value="zscore">Spread Z-score</option>
            <option value="squeeze">Bollinger squeeze</option>
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="bot-multiplier" className="text-xs text-muted-foreground">Multiplier</Label>
          <select
            id="bot-multiplier"
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={bot.multiplier}
            onChange={event => bot.setMultiplier(Number(event.target.value))}
          >
            <option value={300}>300x</option>
            <option value={200}>200x</option>
            <option value={100}>100x</option>
          </select>
        </div>
      </div>

      <div className="space-y-1">
        <Label htmlFor="bot-stake" className="text-xs text-muted-foreground">Stake per contract (USD, $1–$10)</Label>
        <Input
          id="bot-stake"
          type="number"
          min="1"
          max="10"
          step="0.01"
          value={bot.stake}
          onChange={event => bot.setStake(event.target.value)}
          onKeyDown={event => {
            if (['e', 'E', '+', '-'].includes(event.key)) event.preventDefault();
          }}
          labelRight="USD"
        />
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-md bg-muted/50 p-3 text-sm">
        <span className="text-muted-foreground">BTC/USD</span>
        <span className="text-right tabular-nums">{formatPrice(btc?.close)}</span>
        <span className="text-muted-foreground">ETH/USD</span>
        <span className="text-right tabular-nums">{formatPrice(eth?.close)}</span>
      </div>

      {bot.lastSignal && (
        <div className="rounded-md border p-3 text-sm">
          <div className="font-medium">
            Latest signal: {bot.lastSignal.side === 'MULTUP' ? 'Rise (MULTUP)' : 'Fall (MULTDOWN)'}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {bot.lastSignal.strategy === 'zscore' ? 'BTC/ETH spread Z-score' : 'Bollinger squeeze breakout'}
            {' · '}
            {new Date(bot.lastSignal.epoch * 1000).toLocaleTimeString()}
          </div>
        </div>
      )}

      {bot.openContractId !== null && (
        <p className="text-sm text-amber-600">
          Contract #{bot.openContractId} is open. The bot will wait for settlement before another order.
        </p>
      )}
      {bot.maxHoldAt !== null && (
        <p className="text-sm text-muted-foreground">
          Maximum hold: 60 minutes (until {new Date(bot.maxHoldAt).toLocaleTimeString()}).
        </p>
      )}
      {bot.cooldownUntil !== null && (
        <p className="text-sm text-muted-foreground">5-second post-settlement cooldown.</p>
      )}
      {bot.lowBalance && isAuthenticated && (
        <p className="text-sm text-destructive">
          Paused: a live USD balance at least equal to the selected stake is required.
        </p>
      )}
      {!isAuthenticated && (
        <p className="text-sm text-muted-foreground">Log in to enable automated trading.</p>
      )}
      {!bot.btcMarketSelected && (
        <p className="text-sm text-muted-foreground">Select BTC/USD in the chart to provide the bot&apos;s live BTC tick feed.</p>
      )}
      {bot.btcMarketSelected && !bot.hasLiveBtcTick && bot.historyReady && (
        <p className="text-sm text-muted-foreground">Waiting for the live BTC/USD tick feed.</p>
      )}
      {bot.invalidStake && (
        <p className="text-sm text-destructive">Stake must be between $1.00 and $10.00.</p>
      )}
      {bot.feedError && <p className="text-sm text-destructive">{bot.feedError}</p>}
      {bot.tradeError && <p className="text-sm text-destructive">{bot.tradeError}</p>}

      <Button
        type="button"
        className="w-full"
        variant={bot.isArmed ? 'destructive' : 'default'}
        disabled={
          !bot.isArmed &&
          (!isConnected || !bot.historyReady || !!bot.feedError || !isAuthenticated ||
            !bot.btcMarketSelected || !bot.hasLiveBtcTick || bot.lowBalance || bot.invalidStake)
        }
        onClick={() => bot.setIsArmed(!bot.isArmed)}
      >
        {bot.isArmed ? 'Stop bot' : bot.historyReady ? 'Arm automated trading' : 'Loading 1-minute candles…'}
      </Button>

      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Each order risks the full stake. The 3:1 take-profit/stop-loss limits are sent to Deriv;
        multipliers can still lose money, and historical or displayed signals do not guarantee results.
      </p>
    </div>
  );
}

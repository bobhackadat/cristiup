'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DerivWS } from '@deriv/core';
import {
  BtcEth1mSignalEngine,
  type BotSignal,
  type Candle1m,
  type CryptoBotSymbol,
  type StrategyMode,
} from '@/lib/btc-eth-1m-signals';

export type BotMultiplier = 300 | 200 | 100;

interface UseBtcEth1mBotParams {
  ws: DerivWS | null;
  isConnected: boolean;
  isAuthenticated: boolean;
  balance: number | null;
  btcMarketSelected: boolean;
  currentBtcTick: { epoch: number; quote: number } | null;
}

interface BuyResponse {
  buy?: { contract_id?: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseHistory(response: Record<string, unknown>): Candle1m[] {
  if (!Array.isArray(response.candles)) return [];
  return response.candles.flatMap((item): Candle1m[] => {
    if (!isRecord(item)) return [];
    const candle = {
      epoch: Number(item.epoch),
      open: Number(item.open),
      high: Number(item.high),
      low: Number(item.low),
      close: Number(item.close),
    };
    return Object.values(candle).every(Number.isFinite) && candle.close > 0 ? [candle] : [];
  });
}

function parseTick(message: Record<string, unknown>): { epoch: number; quote: number } | null {
  if (!isRecord(message.tick)) return null;
  const epoch = Number(message.tick.epoch);
  const quote = Number(message.tick.quote);
  return Number.isInteger(epoch) && Number.isFinite(quote) && quote > 0
    ? { epoch, quote }
    : null;
}

function roundStake(value: number): number {
  return Math.round(value * 100) / 100;
}

function getEffectiveTradeTakeProfit(stake: number, tradeTakeProfit: number): number {
  return roundStake(tradeTakeProfit === 0.3 ? stake * 0.3 : tradeTakeProfit);
}

function isValidTradeTakeProfit(value: number): boolean {
  return Number.isFinite(value) && value >= 0.1 &&
    Math.abs(value * 20 - Math.round(value * 20)) < 1e-8;
}

function isMultiplier(value: number): value is BotMultiplier {
  return value === 300 || value === 200 || value === 100;
}

export function useBtcEth1mBot({
  ws,
  isConnected,
  isAuthenticated,
  balance,
  btcMarketSelected,
  currentBtcTick,
}: UseBtcEth1mBotParams) {
  const [strategyMode, setStrategyMode] = useState<StrategyMode>('both');
  const [multiplier, setMultiplier] = useState<BotMultiplier>(300);
  const [stake, setStake] = useState('1.00');
  const [tradeTakeProfit, setTradeTakeProfit] = useState('0.30');
  const [isArmed, setIsArmed] = useState(false);
  const [historyReady, setHistoryReady] = useState(false);
  const [hasLiveBtcTick, setHasLiveBtcTick] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [tradeError, setTradeError] = useState<string | null>(null);
  const [candles, setCandles] = useState<Record<CryptoBotSymbol, Candle1m[]>>({
    cryBTCUSD: [],
    cryETHUSD: [],
  });
  const [lastSignal, setLastSignal] = useState<BotSignal | null>(null);
  const [openContractId, setOpenContractId] = useState<number | null>(null);
  const [maxHoldAt, setMaxHoldAt] = useState<number | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const armedRef = useRef(isArmed);
  const modeRef = useRef(strategyMode);
  const multiplierRef = useRef(multiplier);
  const stakeRef = useRef(stake);
  const tradeTakeProfitRef = useRef(tradeTakeProfit);
  const balanceRef = useRef(balance);
  const authenticatedRef = useRef(isAuthenticated);
  const connectedRef = useRef(isConnected);
  const historyReadyRef = useRef(historyReady);
  const feedErrorRef = useRef(feedError);
  const openContractIdRef = useRef<number | null>(null);
  const openedAtRef = useRef<number | null>(null);
  const bidPriceRef = useRef<number | null>(null);
  const maxHoldSellRequestedRef = useRef(false);
  const fastTakeProfitSellRequestedRef = useRef(false);
  const activeTradeTakeProfitRef = useRef<number | null>(null);
  const buyInFlightRef = useRef(false);
  const cooldownUntilRef = useRef<number | null>(null);
  const executeSignalRef = useRef<(signal: BotSignal) => void>(() => {});
  const processTickRef = useRef<
    (symbol: CryptoBotSymbol, tick: { epoch: number; quote: number }) => void
  >(() => {});
  const lastBtcTickRef = useRef<{ epoch: number; quote: number } | null>(null);

  armedRef.current = isArmed;
  modeRef.current = strategyMode;
  multiplierRef.current = multiplier;
  stakeRef.current = stake;
  tradeTakeProfitRef.current = tradeTakeProfit;
  balanceRef.current = balance;
  authenticatedRef.current = isAuthenticated;
  connectedRef.current = isConnected;
  historyReadyRef.current = historyReady;
  feedErrorRef.current = feedError;

  const setArmed = useCallback((value: boolean) => {
    armedRef.current = value;
    setIsArmed(value);
  }, []);

  const executeSignal = useCallback(async (signal: BotSignal) => {
    if (
      !ws ||
      !connectedRef.current ||
      !authenticatedRef.current ||
      !historyReadyRef.current ||
      feedErrorRef.current !== null ||
      !armedRef.current ||
      buyInFlightRef.current ||
      openContractIdRef.current !== null ||
      (cooldownUntilRef.current !== null && Date.now() < cooldownUntilRef.current)
    ) return;

    const amount = Number(stakeRef.current);
    const roundedStake = roundStake(amount);
    const enteredTradeTakeProfit = Number(tradeTakeProfitRef.current);
    if (!isValidTradeTakeProfit(enteredTradeTakeProfit)) return;
    const effectiveTradeTp = getEffectiveTradeTakeProfit(roundedStake, enteredTradeTakeProfit);
    const currentBalance = balanceRef.current;
    if (
      !Number.isFinite(amount) ||
      roundedStake < 1 ||
      roundedStake > 10 ||
      currentBalance === null ||
      currentBalance < roundedStake
    ) return;

    buyInFlightRef.current = true;
    setTradeError(null);
    try {
      const response = await ws.send<BuyResponse>({
        buy: 1,
        price: roundedStake,
        parameters: {
          amount: roundedStake,
          basis: 'stake',
          contract_type: signal.side,
          currency: 'USD',
          multiplier: multiplierRef.current,
          underlying_symbol: 'cryBTCUSD',
          limit_order: {
            take_profit: roundStake(effectiveTradeTp),
            stop_loss: roundStake(roundedStake),
          },
        },
      });
      const contractId = response.buy?.contract_id;
      if (!Number.isInteger(contractId) || !contractId) {
        setArmed(false);
        throw new Error('The buy response did not include a contract ID.');
      }
      openContractIdRef.current = contractId;
      openedAtRef.current = Date.now();
      bidPriceRef.current = null;
      activeTradeTakeProfitRef.current = effectiveTradeTp;
      maxHoldSellRequestedRef.current = false;
      fastTakeProfitSellRequestedRef.current = false;
      setMaxHoldAt(openedAtRef.current + 60 * 60 * 1000);
      setOpenContractId(contractId);
    } catch (error) {
      setTradeError(error instanceof Error ? error.message : 'Multiplier purchase failed.');
    } finally {
      buyInFlightRef.current = false;
    }
  }, [ws, setArmed]);
  executeSignalRef.current = signal => {
    void executeSignal(signal);
  };

  useEffect(() => {
    if (!ws || !isConnected) {
      historyReadyRef.current = false;
      setHistoryReady(false);
      return;
    }

    let disposed = false;
    let ready = false;
    const engine = new BtcEth1mSignalEngine();
    const waitingTicks: Array<{ symbol: CryptoBotSymbol; tick: { epoch: number; quote: number } }> = [];
    const unsubscribers: Array<() => void> = [];
    historyReadyRef.current = false;
    setHasLiveBtcTick(false);
    setHistoryReady(false);
    setFeedError(null);

    const handleTick = (symbol: CryptoBotSymbol, tick: { epoch: number; quote: number }) => {
      const signals = engine.updateTick(symbol, tick);
      if (symbol === 'cryBTCUSD') setHasLiveBtcTick(true);
      setCandles({
        cryBTCUSD: engine.getCandles('cryBTCUSD'),
        cryETHUSD: engine.getCandles('cryETHUSD'),
      });
      const mode = modeRef.current;
      const selectedSignal = signals.find(signal => mode === 'both' || signal.strategy === mode);
      if (!selectedSignal) return;
      setLastSignal(selectedSignal);
      executeSignalRef.current(selectedSignal);
    };

    processTickRef.current = (symbol, tick) => {
      if (!ready) {
        waitingTicks.push({ symbol, tick });
        return;
      }
      handleTick(symbol, tick);
    };

    const symbol: CryptoBotSymbol = 'cryETHUSD';
    ws.subscribe({ ticks: symbol }, message => {
      const tick = parseTick(message);
      if (!tick || disposed) return;
      processTickRef.current(symbol, tick);
    })
      .then(subscription => {
        if (disposed) {
          void subscription.unsubscribe();
          return;
        }
        unsubscribers.push(subscription.unsubscribe);
      })
      .catch(error => {
        if (!disposed) {
          setFeedError(error instanceof Error ? error.message : `Could not subscribe to ${symbol}.`);
        }
      });

    Promise.allSettled(
      (['cryBTCUSD', 'cryETHUSD'] as const).map(async symbol => {
        const response = await ws.send<Record<string, unknown>>({
          ticks_history: symbol,
          style: 'candles',
          granularity: 60,
          count: 80,
          end: 'latest',
        });
        return { symbol, candles: parseHistory(response) };
      })
    ).then(results => {
      if (disposed) return;
      const failures = results.filter(result => result.status === 'rejected');
      for (const result of results) {
        if (result.status === 'fulfilled') {
          engine.setHistory(result.value.symbol, result.value.candles);
        }
      }
      setCandles({
        cryBTCUSD: engine.getCandles('cryBTCUSD'),
        cryETHUSD: engine.getCandles('cryETHUSD'),
      });
      if (failures.length > 0 || results.some(
        result => result.status === 'fulfilled' && result.value.candles.length === 0
      )) {
        processTickRef.current = () => {};
        waitingTicks.length = 0;
        setFeedError('Unable to load 1-minute candle history for both crypto markets.');
        return;
      }
      ready = true;
      historyReadyRef.current = true;
      setHistoryReady(true);
      for (const item of waitingTicks) handleTick(item.symbol, item.tick);
      waitingTicks.length = 0;
    });

    return () => {
      disposed = true;
      processTickRef.current = () => {};
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [ws, isConnected]);

  useEffect(() => {
    if (!btcMarketSelected) {
      setHasLiveBtcTick(false);
      lastBtcTickRef.current = currentBtcTick;
      return;
    }
    if (currentBtcTick && currentBtcTick !== lastBtcTickRef.current) {
      lastBtcTickRef.current = currentBtcTick;
      processTickRef.current('cryBTCUSD', currentBtcTick);
    }
  }, [btcMarketSelected, currentBtcTick]);

  useEffect(() => {
    if (!ws || !isConnected || openContractId === null) return;

    let disposed = false;
    let unsubscribe: (() => Promise<void>) | null = null;
    let settled = false;
    ws.subscribe(
      { proposal_open_contract: 1, subscribe: 1, contract_id: openContractId },
      message => {
        if (!isRecord(message.proposal_open_contract)) return;
        const contract = message.proposal_open_contract;
        const bidPrice = Number(contract.bid_price);
        if (Number.isFinite(bidPrice) && bidPrice >= 0) bidPriceRef.current = bidPrice;
        const closed =
          Number(contract.is_sold) === 1 ||
          Number(contract.is_expired) === 1 ||
          (typeof contract.status === 'string' && contract.status !== 'open');
        if (closed) {
          if (settled) return;
          settled = true;
          const until = Date.now() + 5000;
          cooldownUntilRef.current = until;
          setCooldownUntil(until);
          openContractIdRef.current = null;
          openedAtRef.current = null;
          bidPriceRef.current = null;
          activeTradeTakeProfitRef.current = null;
          maxHoldSellRequestedRef.current = false;
          fastTakeProfitSellRequestedRef.current = false;
          setMaxHoldAt(null);
          setOpenContractId(null);
          setTradeError(null);
          return;
        }

        const profit = Number(contract.profit);
        const takeProfit = activeTradeTakeProfitRef.current;
        if (
          Number.isFinite(profit) &&
          takeProfit !== null &&
          profit >= takeProfit &&
          !fastTakeProfitSellRequestedRef.current
        ) {
          fastTakeProfitSellRequestedRef.current = true;
          void ws.send({ sell: openContractId, price: 0 }).catch(error => {
            if (disposed || settled) return;
            setTradeError(
              error instanceof Error
                ? `Fast take-profit sell failed for contract ${openContractId}: ${error.message}`
                : `Fast take-profit sell failed for contract ${openContractId}.`
            );
          });
        }
      }
    )
      .then(subscription => {
        if (disposed || settled) {
          void subscription.unsubscribe();
          return;
        }
        unsubscribe = subscription.unsubscribe;
      })
      .catch(error => {
        if (disposed) return;
        setArmed(false);
        setTradeError(
          error instanceof Error
            ? `Could not monitor contract ${openContractId}: ${error.message}`
            : `Could not monitor contract ${openContractId}.`
        );
      });

    const maxHoldTimer = maxHoldAt === null
      ? null
      : setTimeout(() => {
          if (disposed || maxHoldSellRequestedRef.current || !ws.isConnected) return;
          maxHoldSellRequestedRef.current = true;
          void ws.send({ sell: openContractId, price: bidPriceRef.current ?? 0 }).catch(error => {
            if (disposed) return;
            setArmed(false);
            setTradeError(
              error instanceof Error
                ? `60-minute max-hold sell failed for contract ${openContractId}: ${error.message}`
                : `60-minute max-hold sell failed for contract ${openContractId}.`
            );
          });
        }, Math.max(0, maxHoldAt - Date.now()));

    return () => {
      disposed = true;
      if (unsubscribe) void unsubscribe();
      if (maxHoldTimer) clearTimeout(maxHoldTimer);
    };
  }, [ws, isConnected, openContractId, maxHoldAt, setArmed]);

  useEffect(() => {
    if (cooldownUntil === null) return;
    const delay = Math.max(0, cooldownUntil - Date.now());
    const timer = setTimeout(() => {
      cooldownUntilRef.current = null;
      setCooldownUntil(null);
    }, delay);
    return () => clearTimeout(timer);
  }, [cooldownUntil]);

  const numericStake = Number(stake);
  const roundedStake = Number.isFinite(numericStake) ? roundStake(numericStake) : 0;
  const numericTradeTakeProfit = Number(tradeTakeProfit);
  const invalidTradeTakeProfit = !isValidTradeTakeProfit(numericTradeTakeProfit);
  const effectiveTradeTp = invalidTradeTakeProfit
    ? 0
    : getEffectiveTradeTakeProfit(roundedStake, numericTradeTakeProfit);
  const lowBalance = balance === null || balance < roundedStake;
  const invalidStake = roundedStake < 1 || roundedStake > 10;

  useEffect(() => {
    if (!isArmed) return;
    if (
      !isConnected ||
      !isAuthenticated ||
      !btcMarketSelected ||
      lowBalance ||
      invalidStake ||
      invalidTradeTakeProfit ||
      feedError
    ) {
      setArmed(false);
    }
  }, [
    isArmed,
    isConnected,
    isAuthenticated,
    btcMarketSelected,
    lowBalance,
    invalidStake,
    invalidTradeTakeProfit,
    feedError,
    setArmed,
  ]);

  const changeMultiplier = useCallback((value: number) => {
    if (isMultiplier(value)) setMultiplier(value);
  }, []);

  return {
    strategyMode,
    setStrategyMode,
    multiplier,
    setMultiplier: changeMultiplier,
    stake,
    setStake,
    tradeTakeProfit,
    setTradeTakeProfit,
    effectiveTradeTp,
    invalidTradeTakeProfit,
    isArmed,
    setIsArmed: setArmed,
    historyReady,
    hasLiveBtcTick,
    btcMarketSelected,
    feedError,
    tradeError,
    candles,
    lastSignal,
    openContractId,
    maxHoldAt,
    cooldownUntil,
    lowBalance,
    invalidStake,
    isAuthenticated,
    isConnected,
  };
}

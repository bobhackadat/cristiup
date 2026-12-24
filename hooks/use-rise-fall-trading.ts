'use client';

import { useEffect, useRef } from 'react';
import type { DerivWS, ActiveSymbol, Tick } from '@deriv/core';
import { useBaseTrading } from '@/hooks/use-base-trading';
import type { UseBaseTradingParams } from '@/hooks/use-base-trading';
import type { OpenPosition, ClosedPosition } from '../lib/types';

const RISE_FALL_CONTRACT_TYPES = ['CALL', 'PUT'];
const MULTIPLIER_CONTRACT_TYPES = ['MULTUP', 'MULTDOWN'];

interface UseRiseFallTradingReturn {
  ws: DerivWS | null;
  isConnected: boolean;
  isLoading: boolean;
  error: string | null;
  symbols: ActiveSymbol[];
  activeSymbol: ActiveSymbol | null;
  selectSymbol: (symbol: string) => void;
  currentTick: Tick | null;
  prices: number[];
  pipSize: number;
  openPositions: OpenPosition[];
  closedPositions: ClosedPosition[];
  sellContract: (contractId: number, bidPrice: string) => Promise<void>;
  sellingId: number | null;
  sellError: string | null;
  clearSellError: () => void;
}

export type UseRiseFallTradingParams = Pick<
  UseBaseTradingParams,
  'ws' | 'isConnected' | 'isExhausted' | 'isAuthenticated' | 'onAuthWSFailed'
> & {
  useMultiplierContracts?: boolean;
  defaultToBtc?: boolean;
};

export function useRiseFallTrading({
  ws,
  isConnected,
  isExhausted,
  isAuthenticated,
  onAuthWSFailed,
  useMultiplierContracts = false,
  defaultToBtc = false,
}: UseRiseFallTradingParams): UseRiseFallTradingReturn {
  const trading = useBaseTrading({
    ws,
    isConnected,
    isExhausted,
    isAuthenticated,
    onAuthWSFailed,
    contractTypes: useMultiplierContracts
      ? MULTIPLIER_CONTRACT_TYPES
      : RISE_FALL_CONTRACT_TYPES,
  });
  const selectedDefaultMarket = useRef(false);

  useEffect(() => {
    if (
      !defaultToBtc ||
      selectedDefaultMarket.current ||
      !trading.symbols.some(symbol => symbol.underlying_symbol === 'cryBTCUSD')
    ) return;
    selectedDefaultMarket.current = true;
    if (trading.activeSymbol?.underlying_symbol !== 'cryBTCUSD') {
      trading.selectSymbol('cryBTCUSD');
    }
  }, [defaultToBtc, trading.symbols, trading.activeSymbol?.underlying_symbol, trading.selectSymbol]);

  return {
    ws: trading.ws,
    isConnected: trading.isConnected,
    isLoading: trading.isLoading,
    error: trading.error,
    symbols: trading.symbols,
    activeSymbol: trading.activeSymbol,
    selectSymbol: trading.selectSymbol,
    currentTick: trading.currentTick,
    prices: trading.prices,
    pipSize: trading.pipSize,
    openPositions: trading.openPositions,
    closedPositions: trading.closedPositions,
    sellContract: trading.sellContract,
    sellingId: trading.sellingId,
    sellError: trading.sellError,
    clearSellError: trading.clearSellError,
  };
}

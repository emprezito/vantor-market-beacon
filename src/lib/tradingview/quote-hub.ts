import type { MarketQuote, QuoteMap } from "@/lib/market-data";

type QuoteListener = (quote: MarketQuote) => void;

const listeners = new Map<string, Set<QuoteListener>>();
const latest = new Map<string, MarketQuote>();

export function publishQuotes(quotes: QuoteMap): void {
  for (const [symbol, quote] of Object.entries(quotes)) {
    latest.set(symbol, quote);
    const symbolListeners = listeners.get(symbol);
    if (!symbolListeners) continue;
    for (const listener of symbolListeners) listener(quote);
  }
}

export function latestQuote(symbol: string): MarketQuote | undefined {
  return latest.get(symbol);
}

export function subscribeQuote(symbol: string, listener: QuoteListener): () => void {
  let symbolListeners = listeners.get(symbol);
  if (!symbolListeners) {
    symbolListeners = new Set();
    listeners.set(symbol, symbolListeners);
  }
  symbolListeners.add(listener);
  const stored = listeners.get(symbol);
  return () => {
    stored?.delete(listener);
    if (stored && stored.size === 0) listeners.delete(symbol);
  };
}

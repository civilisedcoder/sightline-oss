/** Client-safe currency helpers (no Node / AWS imports). */

export function currencySymbol(currency: string): string {
  return currency === "GBP" ? "£" : "$";
}

/** Locale used for digit grouping: en-GB for GBP, en-US otherwise. */
export function currencyLocale(currency: string): string {
  return currency === "GBP" ? "en-GB" : "en-US";
}

export function formatMoney(amount: number, currency: string): string {
  return `${currencySymbol(currency)}${amount.toFixed(2)}`;
}

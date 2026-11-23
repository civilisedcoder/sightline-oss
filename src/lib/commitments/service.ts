import type { AwsCredentialProvider } from "@/lib/scan-engine/types";
import { fetchCommitments, type CommitmentResult, type Payment, type Term } from "./commitments";

/**
 * Cost Explorer charges per request (~$0.01) and recommendations refresh at
 * most daily, so results are cached in-process for 6 hours per term/payment.
 */
const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: CommitmentResult }>();

export async function getCachedCommitments(opts: { term: Term; payment: Payment; credentials?: AwsCredentialProvider; refresh?: boolean; fetcher?: typeof fetchCommitments }): Promise<CommitmentResult> {
  const key = `${opts.term}|${opts.payment}`;
  const hit = cache.get(key);
  if (hit && !opts.refresh && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await (opts.fetcher ?? fetchCommitments)({ term: opts.term, payment: opts.payment, credentials: opts.credentials });
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function clearCommitmentCache() {
  cache.clear();
}

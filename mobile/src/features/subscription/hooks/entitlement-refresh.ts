import { queryClient } from '@/providers/query-provider';

/**
 * Re-reads everything derived from the member's entitlement (plan, allowance, billing, access requests). Called when
 * a subscription notice arrives or is opened, and when an approval is seen in the request history. The allowance
 * gate clears itself once the refreshed usage shows room.
 */
export function refreshEntitlement(): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ['subscription'] });
}

/**
 * RevenueCat billing: the Test Store (M08-A) and Google Play (M08-C). These are the parts that do not touch the native
 * SDK, so they can be unit tested.
 *
 * The client only starts a store purchase. The plan a member actually has is always read from the FitOnus backend
 * (`/subscriptions/me`), which RevenueCat updates through webhooks (M08-B). Nothing here grants access.
 */
import type {
  Availability,
  BillingPeriod,
  MemberSubscription,
  PlanCode,
} from '../types/subscription';

/** Paid plans sold through the store. Free is never purchased. */
export type PaidPlanCode = Exclude<PlanCode, 'free'>;

/**
 * Package identifiers in the RevenueCat offering (dashboard: Product catalog → Offerings → `default`). Custom package
 * identifiers stay the same across the Test Store and Google Play, unlike product identifiers.
 */
export const REVENUECAT_OFFERING_ID = 'default';
export const REVENUECAT_PACKAGES: Record<PaidPlanCode, Record<BillingPeriod, string>> = {
  plus: { monthly: 'plus_monthly', yearly: 'plus_yearly' },
  pro: { monthly: 'pro_monthly', yearly: 'pro_yearly' },
};
/** Entitlement identifiers in RevenueCat; the backend maps them to plans in M08-B. */
export const REVENUECAT_ENTITLEMENTS: Record<PaidPlanCode, string> = { plus: 'plus', pro: 'pro' };

/** Development and testing only: a Test Store key (`test_…`) in a development build. */
export function revenueCatTestStoreKey(
  key: string | undefined,
  isDevBuild: boolean,
): string | null {
  const trimmed = key?.trim();
  if (!isDevBuild || !trimmed || !trimmed.startsWith('test_')) return null;
  return trimmed;
}

/** The store a build sells through. */
export type BillingStore = 'test_store' | 'play_store';
export type RevenueCatSetup = { store: BillingStore; apiKey: string };

/**
 * Which RevenueCat SDK key this build uses, from its build environment (EAS profile / `.env`):
 *
 * - `EXPO_PUBLIC_REVENUECAT_STORE=play_store`: Google Play, Android only, with the public Google key (`goog_…`). Any
 *   build type: Play Billing needs a build installed from a Play testing track.
 * - `EXPO_PUBLIC_REVENUECAT_STORE=test_store`, or unset (the M08-A behaviour): the Test Store key (`test_…`), in
 *   development builds only. A release build never contains a working Test Store configuration.
 * - `none`, any other value, a missing key, or a key of the wrong kind: billing is off and the app keeps the
 *   access-request flow.
 *
 * Play is never chosen implicitly: a build sells through Google Play only when its environment says so.
 */
export function selectRevenueCatSetup(input: {
  requested: string | undefined;
  platform: string;
  isDevBuild: boolean;
  testStoreKey: string | undefined;
  googleKey: string | undefined;
}): RevenueCatSetup | null {
  const requested = input.requested?.trim().toLowerCase() || 'test_store';
  if (requested === 'play_store') {
    const key = input.googleKey?.trim();
    if (input.platform !== 'android' || !key || !key.startsWith('goog_')) return null;
    return { store: 'play_store', apiKey: key };
  }
  if (requested === 'test_store') {
    const key = revenueCatTestStoreKey(input.testStoreKey, input.isDevBuild);
    return key ? { store: 'test_store', apiKey: key } : null;
  }
  return null;
}

/** The note under a purchase button or the store rows, by store. */
export function storeNote(store: BillingStore | null): string {
  return store === 'play_store'
    ? 'Billed by Google Play. Your plan changes once FitOnus confirms it.'
    : 'Test Store purchases use no real payment. Your plan changes once FitOnus confirms them.';
}

/** Shown when the store has no management page to open. */
export function manageUnavailableMessage(store: BillingStore | null): string {
  return store === 'play_store'
    ? 'Manage your subscription in Google Play → Payments & subscriptions.'
    : 'Test Store subscriptions are cancelled from the RevenueCat dashboard.';
}

// --- Google Play plan changes ---------------------------------------------------------------------------------

/** Google Play replacement modes used here (RevenueCat `STORE_REPLACEMENT_MODE` values). */
export type PlayReplacementMode = 'WITH_TIME_PRORATION' | 'DEFERRED';
export type PlayProductChange = { oldProductIdentifier: string; replacementMode: PlayReplacementMode };

/** `fitonus_plus:monthly` → subscription `fitonus_plus`, base plan `monthly`. */
export function splitPlayProductId(id: string): { subscriptionId: string; basePlanId: string | null } {
  const at = id.indexOf(':');
  return at < 0
    ? { subscriptionId: id, basePlanId: null }
    : { subscriptionId: id.slice(0, at), basePlanId: id.slice(at + 1) || null };
}

const PERIOD_RANK: Record<BillingPeriod, number> = { monthly: 0, yearly: 1 };
const periodOf = (basePlanId: string | null | undefined): BillingPeriod | null =>
  basePlanId === 'monthly' || basePlanId === 'yearly' ? basePlanId : null;

type EntitlementLike = {
  store: string;
  productIdentifier: string;
  productPlanIdentifier?: string | null;
};

/**
 * Google Play keeps one FitOnus subscription per member: buying another plan or period while a Play subscription is
 * active replaces it instead of adding a second one. Returns what to replace and how, or null when there is nothing
 * to replace (no active Play subscription, or the target is the one already owned).
 *
 * Moving up (higher tier, or the same tier for a longer period) takes effect now with the unused time credited;
 * moving down takes effect at the next renewal, so the member keeps what they paid for. The backend applies the
 * change when RevenueCat reports the new purchase.
 */
export function playProductChange(
  activeEntitlements: Record<string, EntitlementLike>,
  target: { plan: PaidPlanCode; period: BillingPeriod; productIdentifier: string },
): PlayProductChange | null {
  let current: { plan: PaidPlanCode; entitlement: EntitlementLike } | null = null;
  for (const [id, entitlement] of Object.entries(activeEntitlements)) {
    if (entitlement.store !== 'PLAY_STORE') continue;
    const plan = (Object.keys(REVENUECAT_ENTITLEMENTS) as PaidPlanCode[]).find(
      (code) => REVENUECAT_ENTITLEMENTS[code] === id,
    );
    if (!plan) continue;
    if (!current || TIER[plan] > TIER[current.plan]) current = { plan, entitlement };
  }
  if (!current) return null;

  const owned = splitPlayProductId(current.entitlement.productIdentifier);
  const ownedBasePlan = current.entitlement.productPlanIdentifier ?? owned.basePlanId;
  const wanted = splitPlayProductId(target.productIdentifier);
  if (owned.subscriptionId === wanted.subscriptionId && ownedBasePlan === wanted.basePlanId) return null;

  const ownedPeriod = periodOf(ownedBasePlan);
  const tierDelta = TIER[target.plan] - TIER[current.plan];
  const down =
    tierDelta < 0 ||
    (tierDelta === 0 && ownedPeriod !== null && PERIOD_RANK[target.period] < PERIOD_RANK[ownedPeriod]);
  return {
    oldProductIdentifier: owned.subscriptionId,
    replacementMode: down ? 'DEFERRED' : 'WITH_TIME_PRORATION',
  };
}

export const isPaidPlan = (code: string | null | undefined): code is PaidPlanCode =>
  code === 'plus' || code === 'pro';

type PackageLike = { identifier: string; product: { priceString: string } };
type OfferingLike = { identifier: string; availablePackages: PackageLike[] };
type OfferingsLike = { current: OfferingLike | null; all: Record<string, OfferingLike> };

/** The FitOnus offering: `default` when it exists, otherwise whatever the dashboard marks current. */
export function pickOffering<O extends OfferingLike>(offerings: {
  current: O | null;
  all: Record<string, O>;
}): O | null {
  return offerings.all[REVENUECAT_OFFERING_ID] ?? offerings.current ?? null;
}

export function findPackage<P extends PackageLike>(
  offering: { availablePackages: P[] } | null | undefined,
  plan: string | null | undefined,
  period: BillingPeriod,
): P | null {
  if (!offering || !isPaidPlan(plan)) return null;
  const id = REVENUECAT_PACKAGES[plan][period];
  return offering.availablePackages.find((p) => p.identifier === id) ?? null;
}

/** Every configured package identifier that the offering is missing (shown in development logs). */
export function missingPackages(offerings: OfferingsLike): string[] {
  const offering = pickOffering(offerings);
  const have = new Set(offering?.availablePackages.map((p) => p.identifier) ?? []);
  return Object.values(REVENUECAT_PACKAGES)
    .flatMap((byPeriod) => Object.values(byPeriod))
    .filter((id) => !have.has(id));
}

// --- errors ----------------------------------------------------------------------------------------------------

export type PurchaseFailureKind =
  | 'cancelled'
  | 'pending'
  | 'already_owned'
  | 'other_account'
  | 'network'
  | 'not_allowed'
  | 'unavailable'
  | 'in_progress'
  | 'configuration'
  | 'unknown';

export type PurchaseFailure = { kind: PurchaseFailureKind; message: string; code: string | null };

/** RevenueCat `PURCHASES_ERROR_CODE` values (strings), kept here so this module does not load the native SDK. */
const CODE_KIND: Record<string, PurchaseFailureKind> = {
  '1': 'cancelled',
  '2': 'unavailable',
  '3': 'not_allowed',
  '5': 'unavailable',
  '6': 'already_owned',
  '7': 'other_account',
  '10': 'network',
  '11': 'configuration',
  '13': 'other_account',
  '15': 'in_progress',
  '20': 'pending',
  '23': 'configuration',
  '32': 'network',
  '35': 'network',
  '40': 'other_account',
  '42': 'unknown',
};

const MESSAGES: Record<PurchaseFailureKind, string> = {
  cancelled: 'Purchase cancelled. You haven’t been charged.',
  pending: 'Your payment is pending. Your plan will update once it’s confirmed.',
  already_owned: 'You already have this subscription. Try Restore Purchases.',
  other_account: 'This purchase belongs to a different FitOnus account.',
  network: 'Couldn’t reach the store. Check your connection and try again.',
  not_allowed: 'Purchases aren’t allowed on this device.',
  unavailable: 'This plan isn’t available to buy right now.',
  in_progress: 'A purchase is already in progress.',
  configuration: 'In-app purchases aren’t set up correctly yet.',
  unknown: 'The purchase didn’t go through. Please try again.',
};

export function classifyPurchaseError(error: unknown): PurchaseFailure {
  const e = (error ?? {}) as { code?: unknown; userCancelled?: unknown };
  const code = e.code == null ? null : String(e.code);
  const kind: PurchaseFailureKind =
    e.userCancelled === true ? 'cancelled' : ((code ? CODE_KIND[code] : undefined) ?? 'unknown');
  return { kind, message: MESSAGES[kind], code };
}

// --- backend confirmation --------------------------------------------------------------------------------------

const TIER: Record<PlanCode, number> = { free: 0, plus: 1, pro: 2 };

/**
 * True once the backend reports a store subscription at or above the purchased tier. Complimentary (manual) grants
 * never count, so an admin grant cannot be mistaken for a confirmed purchase.
 */
export function backendConfirms(
  me: Availability<MemberSubscription> | undefined,
  plan: PaidPlanCode,
): boolean {
  if (!me?.available) return false;
  const { plan: current, subscription } = me.data;
  if (subscription?.provider !== 'revenuecat') return false;
  if (
    subscription.accessState &&
    subscription.accessState !== 'active' &&
    subscription.accessState !== 'grace_period'
  ) {
    return false;
  }
  return (TIER[current.code] ?? current.tierRank) >= TIER[plan];
}

export type ConfirmationOutcome = 'confirmed' | 'awaiting_backend';

/**
 * Re-reads the member's subscription from the backend until it reflects the purchase or the attempts run out. The
 * caller shows "awaiting confirmation" on timeout; the plan updates whenever the backend catches up.
 */
export async function waitForBackendEntitlement(opts: {
  plan: PaidPlanCode;
  read: () => Promise<Availability<MemberSubscription>>;
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<ConfirmationOutcome> {
  const attempts = opts.attempts ?? 5;
  const delayMs = opts.delayMs ?? 2000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(delayMs);
    try {
      if (backendConfirms(await opts.read(), opts.plan)) return 'confirmed';
    } catch {
      // A failed read is not a verdict; try again.
    }
  }
  return 'awaiting_backend';
}

/** The paid plan a RevenueCat customer holds an active entitlement for, highest tier first. Messaging only. */
export function activeStorePlan(customerInfo: {
  entitlements: { active: Record<string, unknown> };
}): PaidPlanCode | null {
  const active = customerInfo.entitlements.active;
  if (active[REVENUECAT_ENTITLEMENTS.pro]) return 'pro';
  if (active[REVENUECAT_ENTITLEMENTS.plus]) return 'plus';
  return null;
}

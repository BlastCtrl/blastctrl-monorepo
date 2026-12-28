import {
  address,
  fetchEncodedAccounts,
  type Address,
  type FetchAccountsConfig,
  type GetMinimumBalanceForRentExemptionApi,
  type GetMultipleAccountsApi,
  type MaybeEncodedAccount,
  type Rpc,
} from "@solana/kit";

const SYSTEM_PROGRAM_ADDRESS = address("11111111111111111111111111111111");
export const FEATURE_PROGRAM_ADDRESS = address(
  "Feature111111111111111111111111111111111111",
);
/** Rent before SIMD-0437, in lamports per byte. */
export const ORIGINAL_LAMPORTS_PER_BYTE = 6960;
/** Every account pays for 128 bytes of metadata on top of its data. */
export const ACCOUNT_STORAGE_OVERHEAD = 128;

/**
 * SIMD-0437's five steps. Each has its own feature gate and sets lamports
 * per byte outright, not relative to the step before it. The gates are the
 * ones Agave's feature set declares. `mainnetDate` is the UTC day the step
 * went live on mainnet, or null if that isn't recorded here yet.
 * @see https://solana.com/upgrades/reduced-rent
 */
export const RENT_REDUCTION_STEPS = [
  {
    step: 1,
    featureId: address("4a6f7o7iTcA8hRDCrPLkSatnt5Ykxiu36wo5p1Tt12wC"),
    lamportsPerByte: 6333,
    mainnetDate: "2026-09-03",
  },
  {
    step: 2,
    featureId: address("61BtM7BkDEE8Yq5fskEVAQT9mYA8qCejJWoLe5apqg81"),
    lamportsPerByte: 5080,
    mainnetDate: "2026-09-11",
  },
  {
    step: 3,
    featureId: address("rntCigrTppP5JdZz7K8TyN9sMzLdAcXp8SejYpVpX6D"),
    lamportsPerByte: 2575,
    mainnetDate: "2026-12-09",
  },
  {
    step: 4,
    featureId: address("4FHGMQnBFgEQWE9YVqPQq1gdNUNJGWUC2xkHRgaiQGx6"),
    lamportsPerByte: 1322,
    mainnetDate: null,
  },
  {
    step: 5,
    featureId: address("4u5Ax8mtSGzGSQsG1cX8XKpizhocnmUTTdZyuxUfKgME"),
    lamportsPerByte: 696,
    mainnetDate: null,
  },
] as const;

/**
 * Where a step's feature gate stands. No feature account means nobody has
 * scheduled the step. An account without a slot means it goes live at the
 * next epoch boundary. An account with a slot went live at that slot.
 * "unknown" is an account that is none of these.
 */
export type RentGateStatus =
  "active" | "scheduled" | "not-scheduled" | "unknown";

export type RentGate = {
  step: number;
  featureId: Address;
  status: RentGateStatus;
  /** The slot the step went live at, once it has. */
  activationSlot: bigint | null;
};

/**
 * How far the cluster is through the rent reduction. Plain numbers and
 * strings only, so a server can hand it to the browser as it is.
 */
export type RentReductionStatus = {
  /** When this was read, in Unix milliseconds. */
  readAt: number;
  /** The live rate: what the cluster charges now, whatever the gates say. */
  lamportsPerByte: number;
  /**
   * One per step of {@link RENT_REDUCTION_STEPS}, in order. Null when the
   * gate accounts couldn't be read; the rate alone still says which step is
   * live, only not what is scheduled next.
   */
  gates: RentGateStatus[] | null;
};

export type RentReductionRpc = Rpc<
  GetMinimumBalanceForRentExemptionApi & GetMultipleAccountsApi
>;

/**
 * A feature account holds a bincode `Option<u64>`: the activation slot once
 * the runtime has activated it at an epoch boundary, `None` until then.
 */
export function decodeFeature(data: Uint8Array): bigint | null {
  if (data.length < 9 || data[0] !== 1) return null;
  return new DataView(data.buffer, data.byteOffset, 9).getBigUint64(1, true);
}

/** Rent-exempt minimum, in lamports, of an account with `dataLength` bytes. */
export function rentExemptMinimum(dataLength: number, lamportsPerByte: number) {
  return (ACCOUNT_STORAGE_OVERHEAD + dataLength) * lamportsPerByte;
}

/**
 * What the account at a gate's address says about the gate. Anyone can send
 * SOL to the address before the gate is submitted, which leaves an ordinary
 * System Program account there.
 */
export function classifyGate(
  account: MaybeEncodedAccount,
): Pick<RentGate, "status" | "activationSlot"> {
  if (!account.exists || account.programAddress === SYSTEM_PROGRAM_ADDRESS) {
    return { status: "not-scheduled", activationSlot: null };
  }
  if (account.programAddress === FEATURE_PROGRAM_ADDRESS) {
    const activationSlot = decodeFeature(account.data);
    if (activationSlot !== null) return { status: "active", activationSlot };
    if (account.data[0] === 0) {
      return { status: "scheduled", activationSlot: null };
    }
  }
  return { status: "unknown", activationSlot: null };
}

/** The five feature gates, in step order, in one `getMultipleAccounts`. */
export async function readRentGates(
  rpc: Rpc<GetMultipleAccountsApi>,
  config?: FetchAccountsConfig,
): Promise<RentGate[]> {
  const accounts = await fetchEncodedAccounts(
    rpc,
    RENT_REDUCTION_STEPS.map((s) => s.featureId),
    config,
  );
  return accounts.map((account, i): RentGate => {
    const { step, featureId } = RENT_REDUCTION_STEPS[i]!;
    return { step, featureId, ...classifyGate(account) };
  });
}

/**
 * The cluster's rent reduction status in two parallel requests. The rate
 * comes from the rent-exempt minimum of a zero-byte account, which is
 * exactly the storage overhead times lamports per byte. The gates only say
 * what is scheduled next, so if they fail the rate is still returned, with
 * `gates` null.
 *
 * A scheduled step goes live at the next epoch boundary. When that is isn't
 * estimated here: it would take a slot time, and that isn't a constant.
 */
export async function readRentReductionStatus(
  rpc: RentReductionRpc,
  {
    abortSignal,
    now = Date.now,
  }: { abortSignal?: AbortSignal; now?: () => number } = {},
): Promise<RentReductionStatus> {
  const [minimum, gates] = await Promise.all([
    rpc.getMinimumBalanceForRentExemption(0n).send({ abortSignal }),
    readRentGates(rpc, { abortSignal }).catch(() => null),
  ]);
  return {
    readAt: now(),
    lamportsPerByte: Number(minimum) / ACCOUNT_STORAGE_OVERHEAD,
    gates: gates && gates.map((gate) => gate.status),
  };
}

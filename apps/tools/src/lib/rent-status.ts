import {
  ACCOUNT_STORAGE_OVERHEAD,
  ORIGINAL_LAMPORTS_PER_BYTE,
  readRentGates,
  RENT_REDUCTION_STEPS,
  type RentGate,
  type RentGateStatus,
  type RentReductionRpc,
} from "@blastctrl/rent-reclaimer";
import type {
  GetBlockTimeApi,
  GetEpochInfoApi,
  GetRecentPerformanceSamplesApi,
  Rpc,
} from "@solana/kit";

/**
 * The body of `GET /status`. The URL is public and read by scripts and
 * chatbots, so don't rename or remove fields.
 */
export type PublicRentStatus = {
  /** The fields below in plain English. Facts only, no instructions. */
  summary: string;
  /** When the chain was read, ISO 8601 UTC. */
  checkedAt: string;
  /** Whether this is an old result, served because a new read failed. */
  stale: boolean;
  /** 0 is the original rate. Null if the rate matches no step. */
  step: number | null;
  totalSteps: number;
  lamportsPerByte: number;
  /** Versus the original rate, rounded to a whole number. */
  reductionPercent: number;
  /** YYYY-MM-DD, UTC. */
  lastChanged: string | null;
  /** Null after the last step, or if `step` is null. */
  nextStep: {
    step: number;
    lamportsPerByte: number;
    gate: string;
    status: PublicGateStatus;
    /** The estimated start of the next epoch, only while pending. */
    expectedAt: string | null;
  } | null;
  epoch: number;
  nextEpochEstimate: string;
  source: typeof SOURCE;
};

type PublicGateStatus = "not_submitted" | "pending" | "active" | "unknown";

/** What {@link buildRentStatus} needs from the chain. */
export type RentReading = {
  /** Unix milliseconds. */
  readAt: number;
  lamportsPerByte: number;
  /** In step order. */
  gates: RentGate[];
  /** The UTC day the current step went live, or null if that isn't known. */
  lastChanged: string | null;
  epoch: number;
  /** Unix milliseconds. */
  nextEpochAt: number;
};

export type RentStatusRpc = RentReductionRpc &
  Rpc<GetBlockTimeApi & GetEpochInfoApi & GetRecentPerformanceSamplesApi>;

const SOURCE = "https://solana.com/upgrades/reduced-rent";

/** One sample a minute, so this averages the slot time over an hour. */
const PERFORMANCE_SAMPLES = 60;
/** How many slots to try for a block time, from the activation slot on. */
const BLOCK_TIME_ATTEMPTS = 5;
const MINUTE_MS = 60_000;

const PUBLIC_GATE_STATUS: Record<RentGateStatus, PublicGateStatus> = {
  "not-scheduled": "not_submitted",
  scheduled: "pending",
  active: "active",
  unknown: "unknown",
};

/** The step whose rate this is exactly, 0 for the original, or null. */
export function stepForRate(lamportsPerByte: number): number | null {
  if (lamportsPerByte === ORIGINAL_LAMPORTS_PER_BYTE) return 0;
  return (
    RENT_REDUCTION_STEPS.find((s) => s.lamportsPerByte === lamportsPerByte)
      ?.step ?? null
  );
}

/**
 * Reads mainnet's rate, gates and epoch. Any failed read rejects, except
 * for the block time: without it only the date of the last change is missing.
 */
export async function readRentStatus(
  rpc: RentStatusRpc,
  {
    abortSignal,
    now = Date.now,
  }: { abortSignal?: AbortSignal; now?: () => number } = {},
): Promise<RentReading> {
  const commitment = "finalized";
  const [minimum, gates, epochInfo, samples] = await Promise.all([
    rpc
      .getMinimumBalanceForRentExemption(0n, { commitment })
      .send({ abortSignal }),
    readRentGates(rpc, { abortSignal, commitment }),
    rpc.getEpochInfo({ commitment }).send({ abortSignal }),
    rpc.getRecentPerformanceSamples(PERFORMANCE_SAMPLES).send({ abortSignal }),
  ]);
  const readAt = now();
  const lamportsPerByte = Number(minimum) / ACCOUNT_STORAGE_OVERHEAD;

  const seconds = samples.reduce((sum, s) => sum + s.samplePeriodSecs, 0);
  const slots = samples.reduce((sum, s) => sum + Number(s.numSlots), 0);
  if (slots === 0) throw new Error("No performance samples");
  const slotsLeft = Number(epochInfo.slotsInEpoch - epochInfo.slotIndex);

  return {
    readAt,
    lamportsPerByte,
    gates,
    lastChanged: await readLastChanged(
      rpc,
      stepForRate(lamportsPerByte),
      gates,
      abortSignal,
    ),
    epoch: Number(epochInfo.epoch),
    nextEpochAt: readAt + (slotsLeft * seconds * 1000) / slots,
  };
}

/**
 * The day the current step went live. The original rate has none: either
 * it never changed, or it was reset by a gate that isn't one of the steps.
 */
async function readLastChanged(
  rpc: Rpc<GetBlockTimeApi>,
  step: number | null,
  gates: RentGate[],
  abortSignal?: AbortSignal,
): Promise<string | null> {
  if (!step) return null;
  const { mainnetDate } = RENT_REDUCTION_STEPS[step - 1]!;
  if (mainnetDate) return mainnetDate;

  const slot = gates[step - 1]!.activationSlot;
  if (slot === null) return null;
  for (let i = 0; i < BLOCK_TIME_ATTEMPTS; i++) {
    try {
      const time = await rpc
        .getBlockTime(slot + BigInt(i))
        .send({ abortSignal });
      if (time) return isoSeconds(Number(time) * 1000).slice(0, 10);
    } catch {
      // Most likely a skipped slot, which has no block. Try the next one.
    }
  }
  return null;
}

/** The public response for a reading. */
export function buildRentStatus(reading: RentReading): PublicRentStatus {
  const { lamportsPerByte, gates } = reading;
  const step = stepForRate(lamportsPerByte);
  // To the minute: the slot time it is estimated from isn't exact.
  const nextEpochEstimate = isoSeconds(
    Math.round(reading.nextEpochAt / MINUTE_MS) * MINUTE_MS,
  );
  const next = nextGate(step, gates);
  const facts = {
    step,
    totalSteps: RENT_REDUCTION_STEPS.length,
    lamportsPerByte,
    reductionPercent: Math.round(
      (1 - lamportsPerByte / ORIGINAL_LAMPORTS_PER_BYTE) * 100,
    ),
    lastChanged: reading.lastChanged,
    nextStep: next && {
      step: next.step,
      lamportsPerByte: RENT_REDUCTION_STEPS[next.step - 1]!.lamportsPerByte,
      gate: next.featureId,
      status: PUBLIC_GATE_STATUS[next.status],
      expectedAt: next.status === "scheduled" ? nextEpochEstimate : null,
    },
  };
  return {
    summary: summarize(facts, isReset(step, gates)),
    checkedAt: isoSeconds(reading.readAt),
    stale: false,
    ...facts,
    epoch: reading.epoch,
    nextEpochEstimate,
    source: SOURCE,
  };
}

/**
 * Whether the rate went back to the original after a cut. SIMD-0438 has a
 * gate for that. It leaves the gates of the earlier steps active.
 */
function isReset(step: number | null, gates: RentGate[]) {
  return step === 0 && gates.some((g) => g.status === "active");
}

/**
 * The gate of the next cut. An active gate can't go live again, so after a
 * reset that is the first one that isn't active. Otherwise it is the step
 * after the current one, even if its gate is already active: around an epoch
 * boundary the gates can be a moment ahead of the rate.
 */
function nextGate(step: number | null, gates: RentGate[]): RentGate | null {
  if (step === null) return null;
  const next = isReset(step, gates)
    ? gates.find((g) => g.status !== "active")
    : gates[step];
  return next ?? null;
}

function summarize(
  {
    step,
    totalSteps,
    lamportsPerByte,
    reductionPercent,
    lastChanged,
    nextStep,
  }: Pick<
    PublicRentStatus,
    | "step"
    | "totalSteps"
    | "lamportsPerByte"
    | "reductionPercent"
    | "lastChanged"
    | "nextStep"
  >,
  reset: boolean,
): string {
  const versusOriginal =
    step === 0
      ? "the original rate"
      : `${Math.abs(reductionPercent)}% ${reductionPercent < 0 ? "above" : "below"} the original`;
  const rate = `Solana rent is ${formatNumber(lamportsPerByte)} lamports per byte`;
  if (step === null) {
    return `${rate} (${versusOriginal}). This matches no step of the planned rent reduction.`;
  }

  const sentences = [
    `${rate} (step ${step} of ${totalSteps}, ${versusOriginal}).`,
  ];
  if (lastChanged) {
    sentences.push(`It last changed on ${lastChanged}.`);
  } else if (reset) {
    sentences.push("Earlier cuts were reversed.");
  } else if (step > 0) {
    sentences.push("The date of the last change is not available.");
  }
  sentences.push(
    nextStep ? describeNextStep(nextStep) : "No further cuts are planned.",
  );
  return sentences.join(" ");
}

function describeNextStep({
  lamportsPerByte,
  status,
  expectedAt,
}: NonNullable<PublicRentStatus["nextStep"]>): string {
  const cut = `The next cut, to ${formatNumber(lamportsPerByte)},`;
  switch (status) {
    case "not_submitted":
      return `${cut} has not been submitted.`;
    case "pending":
      return `${cut} is pending and expected at the start of the next epoch, around ${expectedAt}.`;
    case "active":
      return `${cut} has been activated, but the rate did not show it yet when this was checked.`;
    case "unknown":
      return `${cut} has an unknown status.`;
  }
}

function formatNumber(value: number) {
  return value.toLocaleString("en-US");
}

/** ISO 8601 UTC without milliseconds. */
function isoSeconds(ms: number) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

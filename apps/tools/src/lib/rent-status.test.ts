import {
  FEATURE_PROGRAM_ADDRESS,
  RENT_REDUCTION_STEPS,
} from "@blastctrl/rent-reclaimer";
import { describe, expect, it } from "vitest";
import {
  buildRentStatus,
  readRentStatus,
  type RentStatusRpc,
} from "./rent-status";

const NOW = Date.parse("2026-12-28T12:33:00.123Z");
const SYSTEM_PROGRAM = "11111111111111111111111111111111";

const account = (owner: string, data: string) => ({
  data: [data, "base64"],
  executable: false,
  lamports: 953_520n,
  owner,
  space: 9n,
});
const active = account(FEATURE_PROGRAM_ADDRESS, "AQDllBwAAAAA");
const pending = account(FEATURE_PROGRAM_ADDRESS, "AAAAAAAAAAAA");
const funded = account(SYSTEM_PROGRAM, "");

type Options = {
  minimum?: bigint;
  accounts?: (typeof active | null)[];
  /** Block times by slot. Other slots have no block. */
  blockTimes?: Record<string, bigint>;
  failing?: string[];
};

// Mainnet on 2026-12-28: step 3 live, step 4's address only holds SOL.
function fixture({
  minimum = 329_600n,
  accounts = [active, active, active, funded, null],
  blockTimes = {},
  failing = [],
}: Options = {}) {
  const calls: [method: string, params: unknown[]][] = [];
  const method =
    <T>(name: string, value: (...params: never[]) => T) =>
    (...params: unknown[]) => ({
      send: async () => {
        calls.push([name, params]);
        if (failing.includes(name)) throw new Error(`${name} failed`);
        return value(...(params as never[]));
      },
    });
  const rpc = {
    getMinimumBalanceForRentExemption: method(
      "getMinimumBalanceForRentExemption",
      () => minimum,
    ),
    getMultipleAccounts: method("getMultipleAccounts", () => ({
      context: { slot: 1n },
      value: accounts,
    })),
    getEpochInfo: method("getEpochInfo", () => ({
      epoch: 1127n,
      slotIndex: 132_000n,
      slotsInEpoch: 432_000n,
    })),
    // 200 ms and 240 ms a slot over a minute each: 550 slots in 120 s.
    getRecentPerformanceSamples: method("getRecentPerformanceSamples", () => [
      { numSlots: 300n, samplePeriodSecs: 60 },
      { numSlots: 250n, samplePeriodSecs: 60 },
    ]),
    getBlockTime: method("getBlockTime", (slot: bigint) => {
      const time = blockTimes[String(slot)];
      if (time === undefined) throw new Error("Slot was skipped");
      return time;
    }),
  } as unknown as RentStatusRpc;
  return { rpc, calls };
}

async function status(options?: Options) {
  const { rpc } = fixture(options);
  return buildRentStatus(await readRentStatus(rpc, { now: () => NOW }));
}

// 300,000 slots at 120 / 550 s each is 18:10:55 from NOW.
const NEXT_EPOCH = "2026-12-29T06:44:00Z";

describe("the rent status", () => {
  it("describes mainnet as it was on 2026-12-28", async () => {
    expect(await status()).toEqual({
      summary:
        "Solana rent is 2,575 lamports per byte (step 3 of 5, 63% below the original). It last changed on 2026-12-09. The next cut, to 1,322, has not been submitted.",
      checkedAt: "2026-12-28T12:33:00Z",
      stale: false,
      step: 3,
      totalSteps: 5,
      lamportsPerByte: 2575,
      reductionPercent: 63,
      lastChanged: "2026-12-09",
      nextStep: {
        step: 4,
        lamportsPerByte: 1322,
        gate: RENT_REDUCTION_STEPS[3].featureId,
        status: "not_submitted",
        expectedAt: null,
      },
      epoch: 1127,
      nextEpochEstimate: NEXT_EPOCH,
      source: "https://solana.com/upgrades/reduced-rent",
    });
  });

  it("treats a missing gate like one that only holds SOL", async () => {
    const accounts = [active, active, active, null, null];
    expect(await status({ accounts })).toEqual(await status());
  });

  it("expects a pending cut at the next epoch", async () => {
    const result = await status({
      accounts: [active, active, active, pending, null],
    });
    expect(result.nextStep).toMatchObject({
      step: 4,
      status: "pending",
      expectedAt: NEXT_EPOCH,
    });
    expect(result.summary).toContain(
      `The next cut, to 1,322, is pending and expected at the start of the next epoch, around ${NEXT_EPOCH}.`,
    );
  });

  it("reports a gate it can't make sense of as unknown", async () => {
    const accounts = [active, active, active, account("Stake11111111111111111111111111111111111111", ""), null]; // prettier-ignore
    expect((await status({ accounts })).nextStep?.status).toBe("unknown");
  });

  it("goes by the rate when a gate is ahead of it", async () => {
    const result = await status({
      accounts: [active, active, active, active, null],
    });
    expect(result).toMatchObject({
      step: 3,
      lastChanged: "2026-12-09",
      nextStep: { step: 4, status: "active", expectedAt: null },
    });
  });

  it("has no next step after the last one", async () => {
    const result = await status({
      minimum: 89_088n,
      accounts: [active, active, active, active, active],
      blockTimes: { "479520000": 1_796_845_733n },
    });
    expect(result).toMatchObject({
      step: 5,
      lamportsPerByte: 696,
      reductionPercent: 90,
      nextStep: null,
    });
    expect(result.summary).toMatch(/No further cuts are planned\.$/);
  });

  it("still returns a rate that matches no step", async () => {
    expect(await status({ minimum: 128_000n })).toMatchObject({
      summary:
        "Solana rent is 1,000 lamports per byte (86% below the original). This matches no step of the planned rent reduction.",
      step: null,
      lamportsPerByte: 1000,
      lastChanged: null,
      nextStep: null,
    });
    expect((await status({ minimum: 1_280_000n })).summary).toContain(
      "(44% above the original)",
    );
  });

  it("recognizes a reset to the original rate", async () => {
    expect(await status({ minimum: 890_880n })).toMatchObject({
      summary:
        "Solana rent is 6,960 lamports per byte (step 0 of 5, the original rate). Earlier cuts were reversed. The next cut, to 1,322, has not been submitted.",
      step: 0,
      reductionPercent: 0,
      lastChanged: null,
      // The gates of steps 1 to 3 are used up.
      nextStep: { step: 4, status: "not_submitted" },
    });
  });
});

describe("the date of the last change", () => {
  const stepFour: Options = {
    minimum: 169_216n,
    accounts: [active, active, active, active, null],
  };

  it("comes from the first block at or after the activation slot", async () => {
    const result = await status({
      ...stepFour,
      blockTimes: { "479520002": 1_796_845_733n },
    });
    expect(result).toMatchObject({
      step: 4,
      lamportsPerByte: 1322,
      lastChanged: "2026-12-09",
    });
  });

  it("is null rather than a guess when no block time is found", async () => {
    const result = await status(stepFour);
    expect(result.lastChanged).toBeNull();
    expect(result.summary).toContain(
      "The date of the last change is not available.",
    );
  });
});

describe("readRentStatus", () => {
  it("reads finalized data", async () => {
    const { rpc, calls } = fixture();
    await readRentStatus(rpc);
    expect(Object.fromEntries(calls)).toMatchObject({
      getMinimumBalanceForRentExemption: [0n, { commitment: "finalized" }],
      getMultipleAccounts: [
        RENT_REDUCTION_STEPS.map((s) => s.featureId),
        { commitment: "finalized", encoding: "base64" },
      ],
      getEpochInfo: [{ commitment: "finalized" }],
    });
  });

  it.each([
    "getMinimumBalanceForRentExemption",
    "getMultipleAccounts",
    "getEpochInfo",
    "getRecentPerformanceSamples",
  ])("fails when %s does", async (method) => {
    const { rpc } = fixture({ failing: [method] });
    await expect(readRentStatus(rpc)).rejects.toThrow();
  });
});

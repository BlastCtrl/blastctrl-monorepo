import {
  buildRentStatus,
  type PublicRentStatus,
  type RentReading,
} from "@/lib/rent-status";
import { RENT_REDUCTION_STEPS } from "@blastctrl/rent-reclaimer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const RPC_ENDPOINT = "https://rpc.example.com/?api-key=secret";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  readRentStatus: vi.fn(),
}));
vi.mock("@/env/server", () => ({
  env: { RPC_ENDPOINT: "https://rpc.example.com/?api-key=secret" },
}));
vi.mock("@/lib/redis", () => ({
  redisClient: { get: mocks.get, set: mocks.set },
}));
vi.mock("@/lib/rent-status", async (original) => ({
  ...(await original<object>()),
  readRentStatus: mocks.readRentStatus,
}));

const NOW = Date.parse("2026-12-28T12:33:00Z");

const reading = (readAt: number): RentReading => ({
  readAt,
  lamportsPerByte: 2575,
  gates: RENT_REDUCTION_STEPS.map(({ step, featureId }) => ({
    step,
    featureId,
    status: step <= 3 ? "active" : "not-scheduled",
    activationSlot: step <= 3 ? 479_520_000n : null,
  })),
  lastChanged: "2026-12-09",
  epoch: 1127,
  nextEpochAt: readAt + 3_600_000,
});
const cachedAt = (readAt: number): PublicRentStatus =>
  buildRentStatus(reading(readAt));

const log = vi.spyOn(console, "error");

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  log.mockImplementation(() => {});
  mocks.get.mockResolvedValue(null);
  mocks.set.mockResolvedValue("OK");
  mocks.readRentStatus.mockResolvedValue(reading(NOW));
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe("GET /status", () => {
  it("reads the chain and keeps the result", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    expect(Object.fromEntries(response.headers)).toEqual({
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=300, s-maxage=300",
      "content-type": "application/json; charset=utf-8",
    });
    expect(await response.json()).toEqual(cachedAt(NOW));
    expect(mocks.set).toHaveBeenCalledWith(expect.any(String), cachedAt(NOW));
  });

  it("reuses a result for what is left of its five minutes", async () => {
    mocks.get.mockResolvedValue(cachedAt(NOW - 200_000));
    const response = await GET();
    expect(await response.json()).toEqual(cachedAt(NOW - 200_000));
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=100, s-maxage=100",
    );
    expect(mocks.readRentStatus).not.toHaveBeenCalled();
  });

  it("waits for a new read once the result has expired", async () => {
    mocks.get.mockResolvedValue(cachedAt(NOW - 300_000));
    expect(await (await GET()).json()).toEqual(cachedAt(NOW));
  });

  it("serves the last good result as stale when the RPC fails", async () => {
    const dayOld = cachedAt(NOW - 86_400_000);
    mocks.get.mockResolvedValue(dayOld);
    mocks.readRentStatus.mockRejectedValue(new Error(RPC_ENDPOINT));
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ...dayOld, stale: true });
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("returns 503 without leaking the RPC when there is no result", async () => {
    mocks.readRentStatus.mockRejectedValue(new Error(RPC_ENDPOINT));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ error: expect.any(String) });
    expect(body + JSON.stringify(log.mock.calls)).not.toContain("secret");
  });

  it("works without Redis", async () => {
    mocks.get.mockRejectedValue(new Error("down"));
    mocks.set.mockRejectedValue(new Error("down"));
    expect(await (await GET()).json()).toEqual(cachedAt(NOW));
  });
});

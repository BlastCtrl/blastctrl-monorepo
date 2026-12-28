import { env } from "@/env/server";
import { redisClient } from "@/lib/redis";
import {
  buildRentStatus,
  readRentStatus,
  type PublicRentStatus,
} from "@/lib/rent-status";
import {
  createSolanaRpc,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
} from "@solana/kit";

/** How long a read is reused, in seconds. */
const FRESH_SECONDS = 300;
/** How long a stale result is reused before the RPC is tried again. */
const STALE_SECONDS = 30;
const TIMEOUT_MS = 5_000;
const REDIS_KEY = "rent-status:mainnet";

const rpc = createSolanaRpc(env.RPC_ENDPOINT);

/**
 * Where Solana's rent reduction stands, as JSON for scripts and chatbots.
 *
 * The last good read is kept in Redis rather than in `unstable_cache`, which
 * answers with an expired entry while it refreshes. Someone who asks once a
 * day would then always get yesterday's status.
 */
export async function GET() {
  const cached = await readCache();
  if (cached) {
    const age = (Date.now() - Date.parse(cached.checkedAt)) / 1000;
    if (age < FRESH_SECONDS) {
      return respond(cached, Math.ceil(FRESH_SECONDS - age));
    }
  }

  try {
    const status = buildRentStatus(
      await readRentStatus(rpc, {
        abortSignal: AbortSignal.timeout(TIMEOUT_MS),
      }),
    );
    await writeCache(status);
    return respond(status, FRESH_SECONDS);
  } catch (error) {
    logFailure("read the rent status from the RPC", error);
  }

  if (cached) return respond({ ...cached, stale: true }, STALE_SECONDS);
  return Response.json(
    { error: "The rent status is temporarily unavailable." },
    { status: 503, headers: headers("no-store") },
  );
}

function respond(status: PublicRentStatus, maxAge: number) {
  return Response.json(status, {
    headers: headers(`public, max-age=${maxAge}, s-maxage=${maxAge}`),
  });
}

function headers(cacheControl: string) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": cacheControl,
    "Content-Type": "application/json; charset=utf-8",
  };
}

async function readCache() {
  try {
    return await redisClient.get<PublicRentStatus>(REDIS_KEY);
  } catch (error) {
    logFailure("load the rent status from Redis", error);
    return null;
  }
}

/** No expiry: however old it is, it's what a failed read falls back to. */
async function writeCache(status: PublicRentStatus) {
  try {
    await redisClient.set(REDIS_KEY, status);
  } catch (error) {
    logFailure("save the rent status to Redis", error);
  }
}

function logFailure(action: string, error: unknown) {
  // Not the message: an RPC error can carry the endpoint and its key.
  const reason = isSolanaError(error, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR)
    ? `HTTP ${error.context.statusCode}`
    : error instanceof Error
      ? error.name
      : "unknown error";
  console.error(`Failed to ${action}: ${reason}`);
}

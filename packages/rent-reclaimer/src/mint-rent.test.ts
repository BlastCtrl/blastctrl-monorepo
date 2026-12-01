import { TOKEN_2022_PROGRAM_ADDRESS } from "@blastctrl/kit-extensions";
import {
  getMintEncoder,
  getMultisigEncoder,
  getTokenEncoder,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  address,
  getAddressDecoder,
  getBase64Decoder,
  isOffCurveAddress,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { checkMintRent, type MintRentRpc } from "./mint-rent";

const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const OTHER_PROGRAM = address("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");

// Real addresses, since whether one is on the curve decides the outcome.
const MINT = address("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const WALLET = address("BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG");
const SIGNERS = [
  address("2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9"),
  address("5ZWj7a1f8tWkjBESHKgrLmXshuXxqeY9SYcfbshpAqPG"),
  address("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"),
];
/** The first bump-style address that is off the curve, like a PDA. */
const PDA = (() => {
  for (let i = 0; i < 256; i++) {
    const candidate = getAddressDecoder().decode(new Uint8Array(32).fill(i));
    if (isOffCurveAddress(candidate)) return candidate;
  }
  throw Error("No off-curve address found");
})();

type RpcAccount = {
  data: [string, "base64"];
  executable: boolean;
  lamports: bigint;
  owner: Address;
  space: bigint;
};

function account(
  data: ReadonlyUint8Array,
  owner: Address,
  lamports = 1_461_600n,
): RpcAccount {
  return {
    data: [getBase64Decoder().decode(data), "base64"],
    executable: false,
    lamports,
    owner,
    space: BigInt(data.length),
  };
}

function mint(
  authority: Address | null,
  {
    program = TOKEN_PROGRAM_ADDRESS,
    lamports = 1_461_600n,
    extra = 0,
  }: { program?: Address; lamports?: bigint; extra?: number } = {},
) {
  const base = getMintEncoder().encode({
    mintAuthority: authority,
    supply: 0n,
    decimals: 6,
    isInitialized: true,
    freezeAuthority: null,
  });
  if (!extra) return account(base, program, lamports);
  // Token-2022 with extensions: padded to 165, the mint type, then TLV.
  const data = new Uint8Array(166 + extra);
  data.set(base);
  data[165] = 1;
  return account(data, program, lamports);
}

function tokenAccount(of: Address, program: Address = TOKEN_PROGRAM_ADDRESS) {
  return account(
    getTokenEncoder().encode({
      mint: of,
      owner: WALLET,
      amount: 0n,
      delegate: null,
      state: 1,
      isNative: null,
      delegatedAmount: 0n,
      closeAuthority: null,
    }),
    program,
    2_039_280n,
  );
}

function multisig(m: number, signers: Address[], program: Address) {
  return account(
    getMultisigEncoder().encode({
      m,
      n: signers.length,
      isInitialized: true,
      signers: [
        ...signers,
        ...Array<Address>(11 - signers.length).fill(SYSTEM_PROGRAM),
      ],
    }),
    program,
  );
}

/** An RPC that serves `accounts` by address; anything else doesn't exist. */
function rpcWith(accounts: Record<string, RpcAccount>) {
  const signals: (AbortSignal | undefined)[] = [];
  const requested: string[] = [];
  const request = <T>(value: () => T) => ({
    send: async (options?: { abortSignal?: AbortSignal }) => {
      signals.push(options?.abortSignal);
      return value();
    },
  });
  const rpc = {
    getAccountInfo: (at: Address) =>
      request(() => {
        requested.push(at);
        return { context: { slot: 1n }, value: accounts[at] ?? null };
      }),
    getMinimumBalanceForRentExemption: (size: bigint) =>
      request(() => (size + 128n) * 5080n),
  } as unknown as MintRentRpc;
  return { rpc, signals, requested };
}

describe("checkMintRent", () => {
  it("reports the excess over the live minimum and a wallet authority", async () => {
    const { rpc } = rpcWith({
      [MINT]: mint(WALLET),
      [WALLET]: account(new Uint8Array(0), SYSTEM_PROGRAM, 1n),
    });
    expect(await checkMintRent(rpc, MINT)).toEqual({
      status: "mint",
      address: MINT,
      program: "token",
      dataLength: 82,
      lamports: 1_461_600,
      minimum: 1_066_800,
      excess: 394_800,
      reclaimer: { kind: "wallet", address: WALLET },
    });
  });

  it("treats an authority with no account as a wallet when it is a keypair address", async () => {
    const { rpc } = rpcWith({ [MINT]: mint(WALLET) });
    expect(await checkMintRent(rpc, MINT)).toMatchObject({
      reclaimer: { kind: "wallet", address: WALLET },
    });
  });

  it("never reports a negative excess", async () => {
    const { rpc } = rpcWith({ [MINT]: mint(WALLET, { lamports: 1_000_000n }) });
    expect(await checkMintRent(rpc, MINT)).toMatchObject({
      lamports: 1_000_000,
      minimum: 1_066_800,
      excess: 0,
    });
  });

  it("sizes the minimum to a Token-2022 mint with extensions", async () => {
    const { rpc } = rpcWith({
      [MINT]: mint(WALLET, {
        program: TOKEN_2022_PROGRAM_ADDRESS,
        lamports: 3_000_000n,
        extra: 68,
      }),
    });
    expect(await checkMintRent(rpc, MINT)).toMatchObject({
      program: "token-2022",
      dataLength: 234,
      minimum: (234 + 128) * 5080,
      excess: 3_000_000 - (234 + 128) * 5080,
    });
  });

  it("lists the signers of a multisig owned by the mint's program", async () => {
    const { rpc } = rpcWith({
      [MINT]: mint(SIGNERS[0]!),
      [SIGNERS[0]!]: multisig(2, SIGNERS, TOKEN_PROGRAM_ADDRESS),
    });
    expect(await checkMintRent(rpc, MINT)).toMatchObject({
      reclaimer: {
        kind: "multisig",
        address: SIGNERS[0],
        threshold: 2,
        signers: SIGNERS,
      },
    });
  });

  it("doesn't take the other token program's multisig for one", async () => {
    const { rpc } = rpcWith({
      [MINT]: mint(SIGNERS[0]!),
      [SIGNERS[0]!]: multisig(2, SIGNERS, TOKEN_2022_PROGRAM_ADDRESS),
    });
    expect(await checkMintRent(rpc, MINT)).toMatchObject({
      reclaimer: {
        kind: "program",
        address: SIGNERS[0],
        owner: TOKEN_2022_PROGRAM_ADDRESS,
        offCurve: false,
      },
    });
  });

  it("tells a program-derived authority from a wallet, with or without an account", async () => {
    const empty = rpcWith({ [MINT]: mint(PDA) });
    expect(await checkMintRent(empty.rpc, MINT)).toMatchObject({
      reclaimer: { kind: "program", address: PDA, owner: null, offCurve: true },
    });

    const funded = rpcWith({
      [MINT]: mint(PDA),
      [PDA]: account(new Uint8Array(0), SYSTEM_PROGRAM, 1n),
    });
    expect(await checkMintRent(funded.rpc, MINT)).toMatchObject({
      reclaimer: { kind: "program", address: PDA, owner: null, offCurve: true },
    });

    const owned = rpcWith({
      [MINT]: mint(PDA),
      [PDA]: account(new Uint8Array(8), OTHER_PROGRAM),
    });
    expect(await checkMintRent(owned.rpc, MINT)).toMatchObject({
      reclaimer: {
        kind: "program",
        address: PDA,
        owner: OTHER_PROGRAM,
        offCurve: true,
      },
    });
  });

  it("falls back to the mint's own keypair without a mint authority", async () => {
    const keypair = rpcWith({ [MINT]: mint(null) });
    expect(await checkMintRent(keypair.rpc, MINT)).toMatchObject({
      reclaimer: { kind: "mint-keypair", address: MINT, offCurve: false },
    });
    // Only the mint was read: there is no authority account to look at.
    expect(keypair.requested).toEqual([MINT]);

    const derived = rpcWith({ [PDA]: mint(null) });
    expect(await checkMintRent(derived.rpc, PDA)).toMatchObject({
      reclaimer: { kind: "mint-keypair", address: PDA, offCurve: true },
    });
  });

  it("says what isn't a mint, and names the mint of a token account", async () => {
    const { rpc } = rpcWith({
      [WALLET]: account(new Uint8Array(0), SYSTEM_PROGRAM),
      [SIGNERS[0]!]: tokenAccount(MINT),
      [SIGNERS[1]!]: tokenAccount(MINT, TOKEN_2022_PROGRAM_ADDRESS),
      [SIGNERS[2]!]: multisig(1, [WALLET], TOKEN_PROGRAM_ADDRESS),
      // Mint-shaped data under a program that isn't a token program.
      [PDA]: mint(WALLET, { program: OTHER_PROGRAM }),
    });
    expect(await checkMintRent(rpc, MINT)).toEqual({ status: "not-found" });
    expect(await checkMintRent(rpc, WALLET)).toEqual({ status: "not-a-mint" });
    expect(await checkMintRent(rpc, SIGNERS[0]!)).toEqual({
      status: "not-a-mint",
      tokenAccountMint: MINT,
    });
    expect(await checkMintRent(rpc, SIGNERS[1]!)).toEqual({
      status: "not-a-mint",
      tokenAccountMint: MINT,
    });
    expect(await checkMintRent(rpc, SIGNERS[2]!)).toEqual({
      status: "not-a-mint",
    });
    expect(await checkMintRent(rpc, PDA)).toEqual({ status: "not-a-mint" });
  });

  it("passes the abort signal to every request", async () => {
    const { rpc, signals } = rpcWith({ [MINT]: mint(WALLET) });
    const { signal } = new AbortController();
    await checkMintRent(rpc, MINT, { abortSignal: signal });
    expect(signals).toEqual([signal, signal, signal]);
  });
});

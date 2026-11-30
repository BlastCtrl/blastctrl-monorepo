import {
  isMintAccountData,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@blastctrl/kit-extensions";
import {
  decodeMint,
  decodeMultisig,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import {
  address,
  fetchEncodedAccount,
  getAddressDecoder,
  isOffCurveAddress,
  unwrapOption,
  type Address,
  type EncodedAccount,
  type GetAccountInfoApi,
  type GetMinimumBalanceForRentExemptionApi,
  type MaybeEncodedAccount,
  type Rpc,
} from "@solana/kit";
import type { TokenProgram } from "./accounts";

/** The RPC methods a mint check reads through. */
export type MintRentRpc = Rpc<
  GetAccountInfoApi & GetMinimumBalanceForRentExemptionApi
>;

/**
 * Who has to sign a `WithdrawExcessLamports` for a mint. Both token programs
 * apply the same rule: the mint authority signs, and a mint without one has
 * to sign for itself.
 */
export type MintReclaimer =
  /** The mint authority is a keypair address, so a wallet can sign. */
  | { kind: "wallet"; address: Address }
  /**
   * The mint authority is a multisig of the mint's own token program:
   * `threshold` of its `signers` sign together.
   */
  | {
      kind: "multisig";
      address: Address;
      threshold: number;
      signers: Address[];
    }
  /**
   * The mint authority isn't a plain wallet. Off the curve, it is a
   * program-derived address that only its program can sign for (a multisig
   * vault, a protocol's signer). On the curve, it is an account a program
   * owns, which only signs if somebody kept its keypair. `owner` is the
   * program that owns the account there, or null when nothing exists there.
   */
  | {
      kind: "program";
      address: Address;
      owner: Address | null;
      offCurve: boolean;
    }
  /**
   * No mint authority: the mint signs for itself, which takes the keypair it
   * was created with. An off-curve mint address never had one.
   */
  | { kind: "mint-keypair"; address: Address; offCurve: boolean };

export type MintRentCheck =
  | { status: "not-found" }
  /**
   * Something else lives at the address. A token account is the likely
   * mix-up, so that one comes with the mint it belongs to.
   */
  | { status: "not-a-mint"; tokenAccountMint?: Address }
  | {
      status: "mint";
      address: Address;
      program: TokenProgram;
      dataLength: number;
      /** What the mint account holds. */
      lamports: number;
      /** Rent-exempt minimum for its size, from the RPC. */
      minimum: number;
      /** What a withdrawal would return right now. */
      excess: number;
      reclaimer: MintReclaimer;
    };

const SYSTEM_PROGRAM_ADDRESS = address("11111111111111111111111111111111");
const TOKEN_ACCOUNT_SIZE = 165;
const MULTISIG_SIZE = 355;
/** Token-2022's account type byte, right after the token-account base. */
const ACCOUNT_TYPE_TOKEN_ACCOUNT = 2;

function tokenProgramOf(account: EncodedAccount): TokenProgram | null {
  return account.programAddress === TOKEN_PROGRAM_ADDRESS
    ? "token"
    : account.programAddress === TOKEN_2022_PROGRAM_ADDRESS
      ? "token-2022"
      : null;
}

/**
 * The token program and mint authority of an account, or null for anything
 * that isn't a token program mint (a token account, a wallet).
 */
export function readMint(
  account: EncodedAccount,
): { program: TokenProgram; authority: Address | null } | null {
  const program = tokenProgramOf(account);
  if (!program || !isMintAccountData(account.data)) return null;
  try {
    const { mintAuthority, isInitialized } = decodeMint(account).data;
    if (!isInitialized) return null;
    return { program, authority: unwrapOption(mintAuthority) };
  } catch {
    return null;
  }
}

/**
 * Checks whether `mintAddress` is a mint, how much of what it holds is above the
 * rent-exempt minimum, and who would have to sign to withdraw that. Reads
 * only; it needs no wallet and says nothing about any particular one.
 */
export async function checkMintRent(
  rpc: MintRentRpc,
  mintAddress: Address,
  { abortSignal }: { abortSignal?: AbortSignal } = {},
): Promise<MintRentCheck> {
  const account = await fetchEncodedAccount(rpc, mintAddress, { abortSignal });
  if (!account.exists) return { status: "not-found" };

  const mint = readMint(account);
  if (!mint) {
    const tokenAccountMint = mintOfTokenAccount(account);
    return tokenAccountMint
      ? { status: "not-a-mint", tokenAccountMint }
      : { status: "not-a-mint" };
  }

  const [minimum, authorityAccount] = await Promise.all([
    rpc
      .getMinimumBalanceForRentExemption(BigInt(account.data.length))
      .send({ abortSignal }),
    mint.authority
      ? fetchEncodedAccount(rpc, mint.authority, { abortSignal })
      : null,
  ]);

  const lamports = Number(account.lamports);
  return {
    status: "mint",
    address: account.address,
    program: mint.program,
    dataLength: account.data.length,
    lamports,
    minimum: Number(minimum),
    excess: Math.max(0, lamports - Number(minimum)),
    reclaimer: authorityAccount
      ? classifyAuthority(authorityAccount, account.programAddress)
      : {
          kind: "mint-keypair",
          address: account.address,
          offCurve: isOffCurveAddress(account.address),
        },
  };
}

/**
 * What kind of signer a mint authority is, from the account at its address.
 * The token programs treat an authority as a multisig only when their own
 * program owns it and it has a multisig's exact size; anything else has to
 * sign the transaction directly.
 */
function classifyAuthority(
  authority: MaybeEncodedAccount,
  mintProgram: Address,
): MintReclaimer {
  const at = authority.address;
  const offCurve = isOffCurveAddress(at);

  if (
    !authority.exists ||
    authority.programAddress === SYSTEM_PROGRAM_ADDRESS
  ) {
    return offCurve
      ? { kind: "program", address: at, owner: null, offCurve }
      : { kind: "wallet", address: at };
  }

  if (
    authority.programAddress === mintProgram &&
    authority.data.length === MULTISIG_SIZE
  ) {
    const { m, n, isInitialized, signers } = decodeMultisig(authority).data;
    if (isInitialized) {
      return {
        kind: "multisig",
        address: at,
        threshold: m,
        signers: signers.slice(0, n),
      };
    }
  }

  return {
    kind: "program",
    address: at,
    owner: authority.programAddress,
    offCurve,
  };
}

/** The mint of a token account in either program, or null for anything else. */
function mintOfTokenAccount(account: EncodedAccount): Address | null {
  const { data } = account;
  if (!tokenProgramOf(account)) return null;
  const isTokenAccount =
    data.length === TOKEN_ACCOUNT_SIZE ||
    (data.length > TOKEN_ACCOUNT_SIZE &&
      data[TOKEN_ACCOUNT_SIZE] === ACCOUNT_TYPE_TOKEN_ACCOUNT);
  return isTokenAccount
    ? getAddressDecoder().decode(data.subarray(0, 32))
    : null;
}

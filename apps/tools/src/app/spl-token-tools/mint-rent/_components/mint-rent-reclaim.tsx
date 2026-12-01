import { FEE_PER_TRANSACTION } from "@/app/spl-token-tools/reclaim-rent/_components/rent";
import { useReclaimExcess } from "@/app/spl-token-tools/reclaim-rent/_components/use-reclaim-excess";
import { useAppRpc } from "@/connector/app-rpc";
import { useConnectorDialog } from "@/connector/connector-dialog";
import { WalletRefusedError } from "@/connector/send-batches";
import { compress, lamportsToSolString } from "@/lib/solana/common";
import {
  mintRentKey,
  type MintRentResult,
} from "@/state/queries/use-mint-rent";
import { solBalanceKey } from "@/state/queries/use-sol-balance";
import useQueryContext from "@/state/use-query-context";
import { Button, SpinnerIcon } from "@blastctrl/ui";
import { CheckCircleIcon } from "@heroicons/react/20/solid";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { mintAsReclaimable, type CheckedMint } from "./mint-rent-account";

type State =
  | { step: "idle" | "preparing" | "signing" | "confirming" }
  /** `net` is what the wallet gained, as worked out before sending. */
  | { step: "done"; signature: string; net: number }
  | { step: "failed"; message: string };

const BUSY_LABEL = {
  preparing: "Preparing",
  signing: "Approve in your wallet",
  confirming: "Confirming",
} as const;

const sol = (lamports: number) => `${lamportsToSolString(lamports)} SOL`;

/**
 * The way to take a mint's excess back, for the one case a browser wallet
 * can sign: the mint authority is a regular wallet. Connected as that
 * wallet, it sends the withdrawal; otherwise it says which wallet to
 * connect. Renders nothing for mints only a multisig, a program or the
 * mint's own keypair can withdraw from.
 */
export function MintRentReclaim({
  mint,
  token,
  wallet,
}: {
  mint: CheckedMint;
  token: MintRentResult["token"];
  /** The connected wallet, if any. */
  wallet: string | null;
}) {
  const { setOpen } = useConnectorDialog();
  const { network } = useAppRpc();
  const { fmtUrlWithCluster } = useQueryContext();
  const queryClient = useQueryClient();
  const [state, setState] = useState<State>({ step: "idle" });

  const account = mintAsReclaimable(mint, token);
  // No service fee here: only the transaction's own fee comes off.
  const net = mint.excess - FEE_PER_TRANSACTION;

  const reclaim = useReclaimExcess({
    fee: null,
    onStage: (_, step) => setState({ step }),
    onBatchResult: (result) => {
      if (result.status === "failed") {
        setState({ step: "failed", message: result.error });
        return;
      }
      setState({ step: "done", signature: result.signature, net });
      // A withdrawal leaves exactly the minimum. Said here rather than read
      // back, since the RPC may answer from a node that hasn't seen it yet.
      queryClient.setQueryData<MintRentResult>(
        mintRentKey(mint.address, network),
        (prev) =>
          prev?.check.status === "mint"
            ? {
                ...prev,
                check: {
                  ...prev.check,
                  lamports: prev.check.minimum,
                  excess: 0,
                },
              }
            : prev,
      );
      void queryClient.invalidateQueries({ queryKey: solBalanceKey(wallet) });
    },
  });

  const send = async () => {
    setState({ step: "preparing" });
    try {
      await reclaim.mutateAsync({
        batches: [{ index: 0, accounts: [account] }],
        closeEmpty: false,
      });
    } catch (err) {
      setState({
        step: "failed",
        message:
          err instanceof WalletRefusedError
            ? "Cancelled in the wallet. Nothing was sent."
            : `Nothing was sent. ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  if (state.step === "done") {
    return (
      <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-700">
        <CheckCircleIcon className="size-5 text-green-600" aria-hidden="true" />
        <span>
          Reclaimed. {sol(state.net)} went to your wallet, after the network
          fee.
        </span>
        <a
          href={fmtUrlWithCluster(`https://solscan.io/tx/${state.signature}`)}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-600 hover:text-indigo-800"
        >
          View transaction
        </a>
      </p>
    );
  }

  if (mint.excess === 0 || mint.reclaimer.kind !== "wallet") return null;
  const authority = mint.reclaimer.address;

  if (!wallet) {
    return (
      <div className="mt-4 space-y-2">
        <Button color="indigo" onClick={() => setOpen(true)}>
          Connect wallet to reclaim
        </Button>
        <p className="text-sm text-zinc-600">
          Only the mint authority, {compress(authority, 4)}, can take it back.
        </p>
      </div>
    );
  }

  if (wallet !== authority) {
    return (
      <p className="mt-4 max-w-prose text-sm text-zinc-600">
        Your connected wallet isn&apos;t the mint authority. Switch to{" "}
        {compress(authority, 4)} to reclaim it.
      </p>
    );
  }

  if (net <= 0) {
    return (
      <p className="mt-4 max-w-prose text-sm text-zinc-600">
        Your wallet is the mint authority, but the network fee of a transaction
        is more than this excess, so it isn&apos;t worth taking back yet.
      </p>
    );
  }

  const busyLabel =
    state.step === "idle" || state.step === "failed"
      ? null
      : BUSY_LABEL[state.step];
  return (
    <div className="mt-4 space-y-2">
      <Button color="indigo" disabled={!!busyLabel} onClick={() => void send()}>
        {busyLabel && <SpinnerIcon className="size-4 animate-spin" />}
        {busyLabel ?? `Reclaim ${sol(mint.excess)}`}
      </Button>
      <p className="max-w-prose text-sm text-zinc-600">
        Your wallet receives {sol(net)}, after the network fee.
      </p>
      {state.step === "failed" && (
        <p role="alert" className="max-w-prose text-sm text-red-700">
          {state.message}
        </p>
      )}
    </div>
  );
}

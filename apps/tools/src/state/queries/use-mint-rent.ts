import { useAppRpc } from "@/connector/app-rpc";
import { checkMintRent, type MintRentCheck } from "@blastctrl/rent-reclaimer";
import { address, isAddress } from "@solana/kit";
import { useQuery } from "@tanstack/react-query";

export type MintRentResult = {
  check: MintRentCheck;
  /** What DAS calls the token, where the cluster has DAS and it knows it. */
  token: { name?: string; symbol?: string; image?: string };
};

export const mintRentKey = (mint: string, network: string) =>
  ["mint-rent", mint, network] as const;

/**
 * Whether `mint` is a token mint on the active cluster, how much of what it
 * holds is above the rent-exempt minimum, and who can withdraw that. Reads
 * through the cluster's RPC, so it needs no wallet. Idle until `mint` is a
 * valid address.
 */
export function useMintRent(mint: string) {
  const { rpc, dasAvailable, network } = useAppRpc();

  return useQuery<MintRentResult>({
    queryKey: mintRentKey(mint, network),
    enabled: isAddress(mint) && !!rpc,
    queryFn: async ({ signal }) => {
      if (!rpc) throw Error("RPC not available");
      // The name is cosmetic, so it rides along instead of waiting to hear
      // that the address is a mint, and a failed read of it is no failure.
      const [check, asset] = await Promise.all([
        checkMintRent(rpc, address(mint), { abortSignal: signal }),
        dasAvailable
          ? rpc
              .getAsset({ id: mint, options: { showFungible: true } })
              .send({ abortSignal: signal })
              .catch(() => undefined)
          : undefined,
      ]);
      return {
        check,
        token: {
          name: asset?.content?.metadata?.name || undefined,
          symbol:
            asset?.token_info?.symbol ||
            asset?.content?.metadata?.symbol ||
            undefined,
          image: asset?.content?.links?.image,
        },
      };
    },
    retry: 1,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    // The page shows the failure next to the form.
    meta: { silent: true },
  });
}

/** Real Stellar testnet transactions from `docs/evidence.md` (new factory, 2026-12-23 run). */
export interface Proof {
  label: string;
  hash: string;
  ledger: number;
}

export const PROOFS: Proof[] = [
  {
    label: "Factory deployed",
    hash: "375f2466a2187b5edaeeab1e7ef469ffed4535f90beed152d6d011e581d216a0",
    ledger: 6383502,
  },
  {
    label: "Vault created by wallet",
    hash: "587c313a7f76b2bad3a189a87785639d63c93d3e49285d975499e8c2d06ee044",
    ledger: 6402016,
  },
  {
    label: "Keeper DCA fill",
    hash: "6b7de196ee61866f20e7e9afb2a910c212d6245d43902030c5885f72d1df9a09",
    ledger: 6402036,
  },
  {
    label: "Keeper buy-the-dip fill",
    hash: "5ce7694efe5c774574f3561c410191b4edac6cb2957dab2e99d597194551e015",
    ledger: 6402040,
  },
  {
    label: "Keeper limit sell fill",
    hash: "2bcdfcbc44e89c26334499a252a5039e21d70e2ca1389e99ce2c51600b17f99d",
    ledger: 6402045,
  },
  {
    label: "Keeper stop-loss fill",
    hash: "658a5f07c811234ea548f6425e20aaa9d7348dbc8a2afeff501be7cc4d674f1c",
    ledger: 6402048,
  },
  {
    label: "Order cancelled",
    hash: "7940afa72f5365ccee4c04c1c244d506fe38e00f356eb12a18068e056fd8aeca",
    ledger: 6402037,
  },
  {
    label: "Funds withdrawn",
    hash: "a69d9e4e7a957c044d2a3ca474d394484741b4557ce150d088e0d1f078b948c5",
    ledger: 6402050,
  },
];

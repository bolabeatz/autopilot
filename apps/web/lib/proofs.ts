/** Real Stellar testnet transactions from `docs/evidence.md` (current factory, 2026-12-29 full pass). */
export interface Proof {
  label: string;
  hash: string;
  ledger: number;
}

export const PROOFS: Proof[] = [
  {
    label: "Factory deployed",
    hash: "447093e7b7ace563acee9ecff73968c5e6fcb90203b9a91b2b303ae80b9ba00d",
    ledger: 6500147,
  },
  {
    label: "Vault created by wallet",
    hash: "d49759143771581cad350cdd15f2e21d50c55e5cd533c9adb712d813b780ff3d",
    ledger: 6500378,
  },
  {
    label: "Keeper DCA fill",
    hash: "689a290cf24fca95d2401713cd76960daa5d434838999c0aa4392967043ffc6a",
    ledger: 6500395,
  },
  {
    label: "Order cancelled",
    hash: "d3d3dfff24098ce5c7d2475c6a57b5dae9ac7f2a1b611e55ae00c6bf4b1df1c8",
    ledger: 6500400,
  },
  {
    label: "Keeper buy-the-dip fill",
    hash: "9766cc6babf7c93f4acd1838daf6cfe025126b675cf0c311373adb29bbfa6a18",
    ledger: 6500404,
  },
  {
    label: "Keeper limit sell fill",
    hash: "468da8ecf900ab9a8c7b9f30de62fcdd6a564f52888e4b1b3191c4de2edf69f6",
    ledger: 6500410,
  },
  {
    label: "Keeper stop-loss fill",
    hash: "2cbee4e0563213429bcf7b444ee817f8d833d1233e618402fb6d7feaa770814f",
    ledger: 6500416,
  },
  {
    label: "Funds withdrawn",
    hash: "78483eb81f58aee65914d6b7f32b17f010c2c27dff8b715a45b7548d9585c3d2",
    ledger: 6500419,
  },
];

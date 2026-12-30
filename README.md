# Scrap Godown & Mill Mazdoori

This standalone app tracks copper scrap through the Godown and rolling mill to finished Wire No. 8. It records physical quantities and statuses and uses its own Supabase project.

| Folder | Contents | Deploys to |
| --- | --- | --- |
| [`backend/`](backend/README.md) | Database schema, access rules, workflow, reports, and the staff invitation function | Supabase |
| [`frontend/`](frontend/README.md) | React web app. It reaches the backend only through the Supabase API | Any static HTTPS host |
| `integration/` | Checks that backend reports fit the frontend's PDF export | Not deployed |

Each side has its own dependencies, tests and lockfile. A connected frontend build does not need the backend folder.

## Run the synthetic demo

```sh
npm run install:all
npm run dev
```

Open the local URL printed by Vite and choose **Scrap Unloader** or **Admin** on the sign-in screen. The demo runs the backend's SQL migrations in browser-local PostgreSQL and uses synthetic accounts and data. Use **Reports & ledgers → Reconciliation** to see 100 kg scrap, 40 kg wire sent against scrap, 50 kg wire in stock, 5 kg melting loss, 3 kg rolling loss, 2 kg drawing loss, and a zero weight difference.

## Reports & ledgers

Both roles can download and print every report as a landscape A4 PDF. Exports include all matching rows. The 50-row page size applies only on screen. Dates are inclusive in Asia/Karachi. Account ledgers initially show the current month. Operational reports open with all history through today.

| Report | How to read it |
| --- | --- |
| Ledgers | Choose a supplier, other party or mill. A supplier or party ledger lists net scrap received and Wire No. 8 sent against it, with the running balance between them. Wire sent on a PO is named in the note and never enters the balance. A mill ledger lists Danda sent, Sarya received and wastage, with the Danda still at the mill. |
| Production | Compare scrap melted, Danda produced and sent, Sarya received and wire drawn in the period. Each step has a separate row. |
| Scrap register and Untared loads | Filter by unloading date. Slip status and measurements reflect the latest recorded values. Pending gross weight is excluded from net stock. |
| Godown stock | Read closing balances at the end of the range. The table shows what came in and went out during the range. |
| Mill movements | Filter by mill or batch. Net returns and actual loss are separate deductions. |
| Stage losses | Totals show losses during the period. Each stage's running balance includes earlier periods. |
| Wire POs | Compare what each buyer ordered with what is sent and left. Filter by customer. |
| Wire sent | Every delivery, against scrap or on a PO, with totals by purity. Filter by customer. |
| Reconciliation | Opening stock plus net intake equals closing stock, wire sent and all three actual losses. Stock includes unsent wire. Internal transfers cancel. |

Reports use the operation time, even when a record is saved later. Slip finalizations and corrections update the net weight on the unloading date. Audit history retains the original posting times. New handoffs cannot predate their source operations.

## Opening balances

An Admin enters what existed before the app was used in **Master data & users**. A new supplier, other party or mill can be saved with its opening balance. The **Opening balances** tab holds them all and also takes Godown stock.

| Opening balance for | Effect |
| --- | --- |
| Supplier or other party | Starts their ledger. Choose whether wire is still owed to them or extra wire was already sent. It changes no stock. One per account. |
| Mill | Danda already at the mill. Sarya returns against it like any dispatched batch. |
| Scrap, furnace, Danda, Sarya or Wire No. 8 | Stock that the next step can use. |

An opening applies from the start of its date. An account's opening cannot be later than its first record. Reports show openings as opening balance or opening stock, never as scrap received, Danda sent or production. An Admin can correct an opening with a reason, or enter 0 to remove it. Opening stock is fixed once a later step uses it.

## Wire No. 8 and POs

Every drawing and every opening lot of Wire No. 8 has a purity: **Fail**, **Pass** or **Special**. Stock is kept by purity, and wire leaves from the oldest lot of the chosen purity. **Change purity** on a wire drawing moves the wire still in stock. Wire already sent keeps the purity it left with.

| Wire leaves | Document | Material balance |
| --- | --- | --- |
| Against scrap | `WDS` | Reduces the balance of the supplier, other party or both |
| On a PO, for a buyer who pays a direct rate | `SAL` | Never included |

An Admin creates a PO for one buyer, one purity and a weight. The app records no rate or amount. Each delivery updates the PO's sent and remaining weight and its status: **Open**, **Partly sent**, **Completed** or **Closed**. A delivery may exceed the PO, and the extra weight is shown. An Admin can change the ordered weight, close a PO or reopen it, with a reason. The PO prints as an A4 PDF with the deliveries made so far.

## Access and process

| Role | Permissions |
| --- | --- |
| Admin | Run the full workflow and manage opening balances, POs, user access, master creation, scrap types, and wastage percentages |
| Scrap Unloader | Run the full workflow, correct slips still in the Godown, export ledgers, and edit names and active status for existing suppliers, other parties, and mills |

Scrap moves from **Untared** to **Tared in Godown**, **Sent to Melting**, and **Melted**. A furnace charge snapshots loss rates and moves net scrap to the furnace. Weighing records the actual Danda and loss. Dispatch moves the weighed Danda into the selected mill's custody. Each direct return reduces the dispatched batch by its measured Sarya plus explicitly recorded rolling loss. Drawing uses available Sarya and adds finished wire to stock. The **Wire No. 8** page records wire leaving against scrap or on a PO.

Set expected melting wastage on each scrap type and expected rolling wastage on each mill. Dispatch snapshots the mill's percentage. Record actual rolling wastage in kilograms with each return, which keeps the outstanding Danda balance tied to measured quantities and accounted losses.

Both roles can select inclusive Asia/Karachi dates for mill, supplier, and other-party reports. Other parties can be linked to a scrap slip when applicable. A slip or wire dispatch that names both a supplier and an other party counts in each of their ledgers. Balances compare measured weights and do not deduct process loss. A slip correction requires a reason and is available while the slip remains in the Godown. The audit retains old and new values and signed slip versions. Only Admins see staff and invitation entries in the audit history.

## Verify

`npm test` runs the backend, frontend and integration tests. They never need a live Supabase project.

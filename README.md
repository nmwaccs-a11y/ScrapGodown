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

Open the local URL printed by Vite and choose **Scrap Unloader** or **Admin** on the sign-in screen. The demo runs the backend's SQL migrations in browser-local PostgreSQL and uses synthetic accounts and data. Use **Reports & ledgers → Reconciliation** to see 100 kg scrap, 90 kg finished wire, 5 kg melting loss, 3 kg rolling loss, 2 kg drawing loss, and a zero weight difference.

## Reports & ledgers

Both roles can download and print every report as a landscape A4 PDF. Exports include all matching rows. The 50-row page size applies only on screen. Dates are inclusive in Asia/Karachi. Account ledgers initially show the current month. Operational reports open with all history through today.

| Report | How to read it |
| --- | --- |
| Party & mill PDFs | Choose a mill, supplier or other party. Each mill ledger shows dispatches, returns, rolling loss, and running balances per batch and mill. |
| Production | Compare scrap melted, Danda produced and sent, Sarya received and wire drawn in the period. Each step has a separate row. |
| Scrap register and Untared loads | Filter by unloading date. Slip status and measurements reflect the latest recorded values. Pending gross weight is excluded from net stock. |
| Godown stock | Read closing balances at the end of the range. Melted scrap and finished wire are cumulative. The table shows changes during the range. |
| Mill movements | Filter by mill or batch. Net returns and actual loss are separate deductions. |
| Stage losses | Totals show losses during the period. Each stage's running balance includes earlier periods. |
| Reconciliation | Opening material plus net intake equals closing material, wire drawn and all three actual losses. Internal transfers cancel. |

Reports use the operation time, even when a record is saved later. Slip finalizations and corrections update the net weight on the unloading date. Audit history retains the original posting times. New handoffs cannot predate their source operations.

## Access and process

| Role | Permissions |
| --- | --- |
| Admin | Run the full workflow and manage user access, master creation, scrap types, and wastage percentages |
| Scrap Unloader | Run the full workflow, correct eligible final slips, export ledgers, and edit names and active status for existing suppliers, other parties, and mills |

Scrap moves from **Untared** to **Tared in Godown**, **Sent to Melting**, and **Melted**. A furnace charge snapshots loss rates and moves net scrap to the furnace. Weighing records the actual Danda and loss. Dispatch moves the weighed Danda into the selected mill's custody. Each direct return reduces the dispatched batch by its measured Sarya plus explicitly recorded rolling loss. Drawing uses available Sarya and posts finished wire immediately.

Set expected melting wastage on each scrap type and expected rolling wastage on each mill. Dispatch snapshots the mill's percentage. Record actual rolling wastage in kilograms with each return, which keeps the outstanding Danda balance tied to measured quantities and accounted losses.

Both roles can select inclusive Asia/Karachi dates for mill, supplier, and other-party reports. Other parties can be linked to a scrap slip when applicable. Party reports show contributed scrap and the related batch movements. Weights after melting are measured for the linked batch or return. A final slip correction requires a reason and is available while the slip remains in the Godown. The audit retains old and new values and signed slip versions. Only Admins see staff and invitation entries in the audit history.

## Verify

`npm test` runs the backend, frontend and integration tests. They never need a live Supabase project.

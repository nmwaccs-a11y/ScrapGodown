# Scrap Godown & Mill Mazdoori

This standalone app tracks copper scrap through the Godown and rolling mill to finished Wire No. 8. It records physical quantities and statuses and uses its own Supabase project.

## Run the synthetic demo

```powershell
npm ci
npm run dev
```

Open the local URL printed by Vite and choose **Scrap Unloader** or **Admin** on the sign-in screen. The demo runs the SQL migrations in browser-local PostgreSQL and uses synthetic accounts and data. Use **Reports & ledgers → Reconciliation** to see 100 kg scrap, 90 kg finished wire, 5 kg melting loss, 3 kg rolling loss, 2 kg drawing loss, and a zero weight difference.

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

Both roles can select inclusive Asia/Karachi dates for mill, supplier, and other-party reports. Other parties can be linked to a scrap slip when applicable. Party reports show contributed scrap and the related batch movements. Weights after melting are measured for the linked batch or return. A final slip correction requires a reason and is available while the slip remains in the Godown. The audit retains old and new values and signed slip versions.

## Connect a dedicated Supabase project

1. Use a dedicated Supabase project for this app. Apply all outstanding migrations before deploying the updated UI. The tracking migration preserves operational records and moves prior financial posting history to a private archive. The operation reports migration installs the report function and handoff checks.
2. In Supabase Auth, disable public sign-ups. Set the production HTTPS origin as the Site URL and allow its `/?password=1` redirect. Configure Auth email delivery for invitations and password resets.
3. Sign in to the Supabase CLI and link the new project. Run `supabase db push` to apply the migrations. Keep synthetic seed data out of production. The migrations create the private evidence bucket and enable Realtime for the operational tables.
4. Set the Edge Function secret `CUSTODY_APP_ORIGIN` to the frontend origin and run `supabase functions deploy invite-staff`. The invitation function resolves the caller's Admin role through the database before using Supabase's server-side Auth service credentials.
5. Create the first Auth user from the dedicated project's dashboard. From the project's SQL editor, insert their user UUID into the application staff table. Use the exact Auth UUID and display name for the first Admin.

```sql
insert into public.staff (id, name, role, active)
values ('00000000-0000-0000-0000-000000000000', 'Replace with display name', 'admin', true);
```

6. Copy `.env.example` to `.env.local` and set the dedicated project's URL and publishable key. Keep service credentials on the server. Run `npm ci`, then `npm run build`. Deploy `dist/` to the HTTPS host configured in Auth. Use that origin for live slip QR sharing so authorized staff can open the verification link from another device.
7. Sign in as Admin and add the real master records and staff profiles. Verify that an invited Scrap Unloader can run production and download ledgers, while creation of masters and changes to wastage settings require Admin access.

## Verify

`npm test` applies the migrations to an isolated database and covers the workflow, role restrictions, slips and evidence, reconciliation, race/retry, date-range reporting, and corrections. To exercise the same tests with independent database connections, supply `CUSTODY_TEST_DATABASE_URL` and set `CUSTODY_TEST_DISPOSABLE=yes`. Use an empty, disposable PostgreSQL instance with permission to create the test schemas and roles. The tests never need a live Supabase database.

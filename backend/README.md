# Backend

Supabase project: PostgreSQL schema, row-level security, the workflow, reports, evidence storage and one Edge Function.

## How a request is handled

```
browser ── publishable key + staff login ──> public        read-only tables and views, thin functions
                                               └─> custody_api      checks role, session and input
                                                     └─> custody_private  workflow, signing keys, invitations
```

- **Reads** go to `public` tables and views. Row-level security returns rows only to active staff.
- **Writes** have one entry point, `record_operation(key, operation, body)`. No API role can insert, update or delete a table row directly. Each call is atomic, serialized and safe to retry with the same key.
- **Several sources** fit in one record: `charge` takes `slip_ids`, `issue` takes `source_ids` and `draw` takes `lots` with a weight for each. Every batch and lot keeps its own balance and movements. `issue` and `draw` still accept a single `source_id`.
- **Wire** leaves through `send_wire`, which allocates the oldest drawings available at that time and links to each of them.
- **Opening balances** are documents of kind `opening`, saved through `opening`, `correct_opening` or, for a new account, `master` with `opening_kg`. Opening stock is a normal lot, so `custody_private.source` accepts it wherever its material is used. Movements whose entry starts with `Opening balance` are left out of production and intake.
- **Wire No. 8** leaves as kind `wire` (against scrap, `send_wire`) or kind `sale` (on a PO, `sell_wire`). Only `wire` enters a material balance. A PO is kind `order`, whose `sent` and status `sell_wire` updates. `wire_report` serves both wire reports.
- **Reports** are `operation_report` and `ledger_report`. The register uses `search_documents`. `verify_slip` checks a printed slip's seal.

## Security rules

| Rule | Enforced by |
| --- | --- |
| Nothing is readable or callable without a staff login | No grants to `anon`; RLS on every table |
| Sign-out and deactivation apply at once, before the token expires | `custody_api.staff_role()` checks the staff record and the login session |
| Accounts exist by invitation only, even if public sign-up is enabled in Auth | Trigger on `auth.users`; invitations last ten minutes, work once and are limited to 20 an hour per Admin |
| Only Admins manage staff, create masters, enter opening balances, manage POs or change wastage | `custody_private.apply_operation` |
| Audit entries, stock movements, signed slips and links cannot be edited or deleted | Triggers that apply to every role, including the database owner |
| A leaked service key cannot read or change operational data | All `service_role` grants are revoked |
| Commands accept only known fields, up to 32 KB, dated from 2000 to one hour ahead | `custody_api.record_operation` |
| Evidence photos are private, limited to JPG, PNG or WebP up to 6 MB, and 500 a day per person | Bucket settings and storage policies |
| New tables and functions start closed | Default privileges |

When adding a table or function, grant access explicitly and extend `tests/security.test.mjs`. It fails if an API role gains a privilege, RLS is missing, or a public function runs as its owner.

## Deploy to another project

1. Sign in to the Supabase CLI, run `supabase link` from this folder, then `supabase db push`. Keep `seed.sql` out of production.
2. Deploy the function with `supabase functions deploy invite-staff`.
3. Complete the dashboard settings below.

## Dashboard settings

The SQL cannot set these. In the project's dashboard:

1. **Edge Functions → Secrets:** set `CUSTODY_APP_ORIGIN` to the frontend's exact origin, such as `https://godown.example.com`. Separate several with commas. Invitations are refused until it is set.
2. **Authentication → URL Configuration:** set the Site URL to that origin and allow the redirect `https://godown.example.com/?password=1`.
3. **Authentication → Sign In / Providers:** turn off new user sign-ups and anonymous sign-ins. Under Email, set the minimum password length to 12.
4. **Authentication → Emails:** configure SMTP. The built-in sender is for testing and will not reach most staff addresses.

## First Admin

Run each SQL statement in the SQL editor. Both refuse to run once an active Admin exists.

```sql
select custody_private.allow_first_admin('you@example.com');
```

Within an hour, open **Authentication → Users → Add user**, create that email with a strong password and select auto-confirm. Then:

```sql
select custody_private.grant_first_admin('you@example.com', 'Your name');
```

Sign in to the app and invite everyone else from **Master data & users → Staff users**.

## Test

`npm ci && npm test` applies the migrations to an embedded database and covers the workflow, access rules, abuse cases and invitation function.

To use independent database connections, run one suite at a time against an empty, disposable PostgreSQL server. The tests create roles and schemas there.

```sh
CUSTODY_TEST_DISPOSABLE=yes CUSTODY_TEST_DATABASE_URL=postgres://… node --test tests/security.test.mjs
```

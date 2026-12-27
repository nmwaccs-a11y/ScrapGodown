create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema custody_private;
revoke all on schema custody_private from public, anon, authenticated;

create type public.staff_role as enum ('admin','unloader');
create type public.document_kind as enum ('slip','batch','weigh','issue','sarya','draw');
create type public.stock_account as enum (
  'scrap','furnace_scrap','melted_scrap','godown_danda','mill_danda','godown_sarya','finished_wire',
  'melting_loss','rolling_loss','drawing_loss'
);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(), name text unique not null check (length(btrim(name)) between 1 and 120), active boolean not null default true
);
create table public.scrap_types (
  id uuid primary key default gen_random_uuid(), name text not null check (length(btrim(name)) between 1 and 120),
  loss_pct numeric(6,3) not null check (loss_pct between 0 and 100), active boolean not null default true,
  description text not null default '' check(length(description)<=1000)
);
create unique index scrap_type_name_unique on public.scrap_types(lower(btrim(name)));
create table public.mills (
  id uuid primary key default gen_random_uuid(), name text unique not null check (length(btrim(name)) between 1 and 120), active boolean not null default true
);
create table public.parties (
  id uuid primary key default gen_random_uuid(), name text unique not null check (length(btrim(name)) between 1 and 120), active boolean not null default true
);
create table public.staff (
  id uuid primary key references auth.users(id), name text not null check (length(btrim(name)) between 1 and 120),
  role public.staff_role not null, active boolean not null default true
);
create table custody_private.document_counters (
  prefix text not null, year text not null, last_number bigint not null, primary key(prefix,year)
);
create table public.documents (
  id uuid primary key, number text unique not null, kind public.document_kind not null,
  occurred_at timestamptz not null, created_at timestamptz not null default now(),
  actor uuid not null references auth.users(id), actor_name text not null,
  mill_id uuid references public.mills, supplier_id uuid references public.suppliers, scrap_type_id uuid references public.scrap_types,
  status text not null, data jsonb not null
);
create index document_queue on public.documents(kind, created_at desc);
create index document_mill on public.documents(mill_id, created_at desc);
create table public.document_links (
  document_id uuid not null references public.documents, source_id uuid not null references public.documents,
  primary key (document_id, source_id), check (document_id <> source_id)
);
create index document_links_source on public.document_links(source_id);
create table public.movements (
  id bigint generated always as identity primary key, document_id uuid not null references public.documents,
  lot_id uuid not null references public.documents, mill_id uuid references public.mills,
  account public.stock_account not null, entry text not null default '', kg numeric(18,3) not null check (kg <> 0),
  created_at timestamptz not null default now()
);
create index movement_balance on public.movements(lot_id, account);
create index movement_mill on public.movements(mill_id,id);
create table public.slip_versions (
  slip_id uuid not null references public.documents, version integer not null, payload jsonb not null,
  seal text not null, signed_at timestamptz not null default now(), primary key(slip_id,version)
);
create table public.slip_postings (
  id uuid primary key, slip_id uuid not null unique references public.documents,
  journal_number text not null unique, supplier_id uuid not null references public.suppliers, supplier_name text not null,
  net_kg numeric(18,3) not null check(net_kg>0), rate_pkr numeric(16,2) not null check(rate_pkr>0),
  amount_pkr numeric(30,2) not null check(amount_pkr>0), posted_by uuid not null references auth.users,
  posted_by_name text not null, posted_at timestamptz not null default now()
);
create index posting_supplier on public.slip_postings(supplier_id,posted_at);
create table public.journal_lines (
  posting_id uuid not null references public.slip_postings, line_no smallint not null check(line_no in (1,2)),
  account text not null, debit_pkr numeric(30,2) not null, credit_pkr numeric(30,2) not null,
  primary key(posting_id,line_no),
  check ((line_no=1 and account='Scrap/Toll Inventory' and debit_pkr>0 and credit_pkr=0)
      or (line_no=2 and account='Supplier payable' and debit_pkr=0 and credit_pkr>0))
);
create table public.audit (
  id bigint generated always as identity primary key, occurred_at timestamptz not null default now(),
  actor uuid, action text not null, target_id uuid not null, details jsonb not null
);
create table custody_private.commands (
  id uuid primary key, actor uuid not null, operation text not null, body jsonb not null, result jsonb not null
);
create table custody_private.signing_keys (
  id int primary key, secret bytea not null
);
insert into custody_private.signing_keys values (1, extensions.gen_random_bytes(32));
create table custody_private.slip_signatures (
  slip_id uuid not null, version integer not null, key_id int not null references custody_private.signing_keys,
  mac bytea not null, primary key(slip_id,version), foreign key(slip_id,version) references public.slip_versions
);

create function public.my_role() returns public.staff_role
language sql stable security definer set search_path = '' as $$
  select role from public.staff where id = auth.uid() and active
$$;
create function public.can_read_document(k public.document_kind) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(public.my_role()='admin' or (public.my_role()='unloader' and k='slip'),false)
$$;

do $$
declare t text;
begin
  foreach t in array array['suppliers','scrap_types','mills','parties','staff','documents','document_links','movements','slip_versions','slip_postings','journal_lines','audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
    execute format('grant select on public.%I to authenticated',t);
  end loop;
end
$$;

create policy suppliers_read on public.suppliers for select to authenticated using (public.my_role() is not null);
create policy types_read on public.scrap_types for select to authenticated using (public.my_role() is not null);
create policy mills_read on public.mills for select to authenticated using (public.my_role()='admin');
create policy parties_read on public.parties for select to authenticated using (public.my_role()='admin');
create policy staff_read on public.staff for select to authenticated using (id=auth.uid() or public.my_role()='admin');
create policy documents_read on public.documents for select to authenticated using (public.can_read_document(kind));
create policy links_read on public.document_links for select to authenticated using (public.my_role()='admin');
create policy movements_read on public.movements for select to authenticated using (public.my_role()='admin');
create policy versions_read on public.slip_versions for select to authenticated using (exists(select 1 from public.documents where id=slip_id));
create policy postings_read on public.slip_postings for select to authenticated using (public.my_role()='admin');
create policy journal_read on public.journal_lines for select to authenticated using (public.my_role()='admin');
create policy audit_read on public.audit for select to authenticated using (public.my_role()='admin');

create function custody_private.weight(value jsonb, label text, allow_zero boolean default false) returns numeric
language plpgsql immutable set search_path = '' as $$
declare raw text := value #>> '{}'; result numeric;
begin
  if raw is null or raw !~ '^[0-9]{1,12}(\.[0-9]{1,3})?$' then
    raise exception '% must be entered to at most three decimal places',label;
  end if;
  result := raw::numeric;
  if result < 0 or (result = 0 and not allow_zero) then raise exception '% must be greater than zero',label; end if;
  return result;
end
$$;

create function custody_private.balance(lot uuid, bucket public.stock_account) returns numeric
language sql stable set search_path = '' as $$
  select coalesce(sum(kg),0) from public.movements where lot_id = lot and account = bucket
$$;

create function custody_private.source(target uuid, expected public.document_kind) returns public.documents
language plpgsql set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = target and kind = expected;
  if not found then raise exception 'Source document is unavailable'; end if;
  return d;
end
$$;

create function custody_private.next_number(code text) returns text
language plpgsql set search_path = '' as $$
declare doc_year text := to_char(now() at time zone 'Asia/Karachi','YYYY'); counter bigint;
begin
  insert into custody_private.document_counters(prefix,year,last_number) values(code,doc_year,1)
    on conflict(prefix,year) do update set last_number=custody_private.document_counters.last_number+1
    returning last_number into counter;
  return code || '-' || doc_year || '-' || lpad(counter::text,greatest(4,length(counter::text)),'0');
end
$$;

create function custody_private.add_document(doc_id uuid, k public.document_kind, happened timestamptz, actor_row public.staff,
  state text, fields jsonb, mill uuid default null, supplier uuid default null, scrap_type uuid default null) returns void
language sql set search_path = '' as $$
  insert into public.documents(id,number,kind,occurred_at,actor,actor_name,status,data,mill_id,supplier_id,scrap_type_id)
  values (doc_id,custody_private.next_number(case k when 'slip' then 'SCR' when 'batch' then 'MLT' when 'weigh' then 'DND'
    when 'issue' then 'DIS' when 'sarya' then 'SRY' when 'draw' then 'W08' end),
    k,happened,actor_row.id,actor_row.name,state,fields,mill,supplier,scrap_type)
$$;

create function custody_private.move(doc uuid, lot uuid, bucket public.stock_account, amount numeric,
  mill uuid default null, detail text default '') returns void
language sql set search_path = '' as $$
  insert into public.movements(document_id,lot_id,mill_id,account,entry,kg)
  select doc,lot,mill,bucket,detail,amount where amount <> 0
$$;

create function custody_private.sign_slip(slip uuid, signer public.staff) returns void
language plpgsql set search_path = '' as $$
declare d public.documents; v integer; p jsonb; tag bytea; secret_key custody_private.signing_keys; signed_time timestamptz := now();
begin
  select * into strict d from public.documents where id = slip;
  select coalesce(max(version),0)+1 into v from public.slip_versions where slip_id = slip;
  p := d.data || jsonb_build_object('slip_id',slip,'version',v,'number',d.number,'status',d.status,
    'occurred_at',d.occurred_at,'generated_by',d.actor_name,'generated_by_id',d.actor,'signed_by',signer.name,
    'signed_by_id',signer.id,'signed_at',signed_time);
  select * into strict secret_key from custody_private.signing_keys order by id desc limit 1;
  tag := extensions.hmac(convert_to(p::text,'UTF8'),secret_key.secret,'sha256');
  insert into public.slip_versions values (slip,v,p,upper(substr(encode(tag,'hex'),1,12)),signed_time);
  insert into custody_private.slip_signatures values(slip,v,secret_key.id,tag);
end
$$;

create function public.verify_slip(p_id uuid, p_version integer, p_seal text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare authentic boolean; current_version integer;
begin
  if not public.can_read_document('slip') then raise exception 'Slip access denied'; end if;
  select s.seal = upper(p_seal) and x.mac = extensions.hmac(convert_to(s.payload::text,'UTF8'),k.secret,'sha256')
    into authentic from public.slip_versions s
    join custody_private.slip_signatures x on (x.slip_id,x.version) = (s.slip_id,s.version)
    join custody_private.signing_keys k on k.id = x.key_id
    where s.slip_id = p_id and s.version = p_version;
  if authentic is distinct from true then return 'invalid'; end if;
  select max(version) into current_version from public.slip_versions where slip_id = p_id;

  return case when current_version <> p_version then 'superseded' else 'verified' end;
end
$$;




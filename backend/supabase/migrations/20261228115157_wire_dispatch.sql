-- Wire No. 8 can be sent to a supplier or other party. Their ledgers now hold
-- only the scrap received, the wire sent and the balance between them. The mill
-- ledger has one row per dispatch or return. No stored row changes.
create or replace function custody_private.add_document(doc_id uuid, k public.document_kind, happened timestamptz, actor_row public.staff,
  state text, fields jsonb, mill uuid default null, supplier uuid default null, scrap_type uuid default null) returns void
language sql set search_path = '' as $$
  insert into public.documents(id,number,kind,occurred_at,actor,actor_name,status,data,mill_id,supplier_id,scrap_type_id)
  values (doc_id,custody_private.next_number(case k when 'slip' then 'SCR' when 'batch' then 'MLT' when 'weigh' then 'DND'
    when 'issue' then 'DIS' when 'sarya' then 'SRY' when 'draw' then 'W08' when 'wire' then 'WDS' end),
    k,happened,actor_row.id,actor_row.name,state,fields,mill,supplier,scrap_type)
$$;

-- Runs inside apply_operation, which holds the write lock.
create function custody_private.send_wire(p_key uuid,happened timestamptz,staff_row public.staff,p_body jsonb,fields jsonb) returns void
language plpgsql set search_path='' as $$
declare
  supplier uuid:=nullif(p_body->>'supplier_id','')::uuid; party uuid:=nullif(p_body->>'party_id','')::uuid;
  supplier_name text; party_name text; note text:=btrim(p_body->>'reference');
  amount numeric; remaining numeric; used numeric; items jsonb:='[]'; lot record; item jsonb;
begin
  if supplier is null and party is null then raise exception 'Choose a supplier or other party'; end if;
  if supplier is not null then
    select name into supplier_name from public.suppliers where id=supplier and active;
    if not found then raise exception 'Choose an active supplier'; end if;
  end if;
  if party is not null then
    select name into party_name from public.parties where id=party and active;
    if not found then raise exception 'Choose an active party'; end if;
  end if;
  amount:=custody_private.weight(p_body->'kg','Wire No. 8 sent');
  if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
  -- Use the oldest wire first, and only wire drawn by the time it left.
  remaining:=amount;
  for lot in select d.id,d.number,sum(m.kg) as kg from public.movements m join public.documents d on d.id=m.lot_id
    where m.account='finished_wire' and d.occurred_at<=happened
    group by d.id having sum(m.kg)>0 order by d.occurred_at,d.number loop
    exit when remaining=0;
    used:=least(remaining,lot.kg);
    remaining:=remaining-used;
    items:=items||jsonb_build_array(jsonb_build_object('id',lot.id,'number',lot.number,'kg',used));
  end loop;
  if remaining>0 then raise exception 'Only % kg of Wire No. 8 is available for that date and time',amount-remaining; end if;
  perform custody_private.add_document(p_key,'wire',happened,staff_row,'sent',fields||jsonb_strip_nulls(jsonb_build_object(
    'items',items,'kg',amount,'reference',note,'supplier',supplier_name,'party',party_name)),null,supplier);
  update public.documents set party_id=party where id=p_key;
  for item in select value from jsonb_array_elements(items) loop
    insert into public.document_links values(p_key,(item->>'id')::uuid);
    perform custody_private.move(p_key,(item->>'id')::uuid,'finished_wire',-(item->>'kg')::numeric,null,'Wire No. 8 sent');
  end loop;
end
$$;
revoke all on function custody_private.send_wire(uuid,timestamptz,public.staff,jsonb,jsonb) from public,anon,authenticated,service_role;

-- Add the operation to the two workflow functions and leave the rest of them as they are.
do $patch$
declare
  target regprocedure; source text; edit record;
begin
  for edit in select * from (values
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$'return_sarya','draw','correct_slip','master') then true$a$,
      $a$'return_sarya','draw','send_wire','correct_slip','master') then true$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$  when 'master' then
    if staff_row.role='unloader'$a$,$a$  when 'send_wire' then
    perform custody_private.send_wire(p_key,happened,staff_row,p_body,fields);
  when 'master' then
    if staff_row.role='unloader'$a$),
    ('custody_api.record_operation(uuid,text,jsonb)',$a$    when 'master' then array[$a$,
      $a$    when 'send_wire' then array['occurred_at','notes','supplier_id','party_id','kg','reference']
    when 'master' then array[$a$)
  ) as edits(name,before,after) loop
    target:=edit.name::regprocedure;
    source:=pg_get_functiondef(target);
    if (length(source)-length(replace(source,edit.before,'')))<>length(edit.before) then
      raise exception '% is not the expected version',edit.name;
    end if;
    execute replace(source,edit.before,edit.after);
  end loop;
end
$patch$;

-- Drawings add wire and dispatches remove it, so production counts additions only.
create or replace view public.production_totals with (security_invoker=true) as
  select
    coalesce(sum(kg) filter(where account='melted_scrap'),0) as scrap_melted,
    coalesce(sum(kg) filter(where account='godown_danda' and kg>0),0) as danda_produced,
    coalesce(sum(kg) filter(where account='mill_danda' and kg>0),0) as danda_dispatched,
    coalesce(sum(kg) filter(where account='godown_sarya' and kg>0),0) as sarya_received,
    coalesce(sum(kg) filter(where account='finished_wire' and kg>0),0) as wire_produced
  from public.movements having public.my_role() is not null;
create or replace view public.reconciliation with (security_invoker=true) as
  with physical as (
    select
      coalesce(sum(kg) filter(where account='scrap' and entry in ('Final scrap','Finalized tare','Slip correction')),0) as intake_kg,
      coalesce(sum(kg) filter(where account in ('scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya')),0) as work_in_progress_kg,
      coalesce(sum(kg) filter(where account='finished_wire' and kg>0),0) as finished_kg,
      coalesce(sum(kg) filter(where account='melting_loss'),0) as melting_loss_kg,
      coalesce(sum(kg) filter(where account='rolling_loss'),0) as rolling_loss_kg,
      coalesce(sum(kg) filter(where account='drawing_loss'),0) as drawing_loss_kg
    from public.movements
  )
  select physical.*,intake_kg-work_in_progress_kg-finished_kg-melting_loss_kg-rolling_loss_kg-drawing_loss_kg as difference_kg
  from physical where public.my_role() is not null;

create or replace function public.ledger_report(p_kind text,p_id uuid,p_from date,p_through date)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  start_at timestamptz; end_at timestamptz; entity_name text; configured_pct numeric;
  summaries jsonb; events jsonb;
begin
  if public.my_role() is null then raise exception 'Staff access required'; end if;
  if p_from is null or p_through is null or not isfinite(p_from) or not isfinite(p_through) or p_from>p_through then
    raise exception 'Select a valid date range';
  end if;
  start_at:=p_from::timestamp at time zone 'Asia/Karachi';
  end_at:=(p_through+1)::timestamp at time zone 'Asia/Karachi';
  if p_kind='mill' then
    select name,rolling_wastage_pct into entity_name,configured_pct from public.mills where id=p_id;
    if not found then raise exception 'Select a mill'; end if;
    with base as (
      select d.id,d.occurred_at as at,d.number,d.kind,d.data->>'reference' as vehicle,
        (select min(m.id) from public.movements m where m.document_id=d.id) as seq,
        (select string_agg(b.number,', ' order by b.number) from public.document_links l
          join public.documents b on b.id=l.source_id and b.kind='batch' where l.document_id=d.id) as batches,
        case when d.kind='issue' then (d.data->>'kg')::numeric else 0 end as danda,
        case when d.kind='sarya' then (d.data->>'net')::numeric else 0 end as sarya,
        case when d.kind='sarya' then (d.data->>'rolling_loss')::numeric else 0 end as wastage,
        case when d.kind='issue' then (d.data->>'expected_rolling_loss')::numeric end as expected,
        case when d.kind='issue' then (d.data->>'rolling_wastage_pct')::numeric end as wastage_pct
      from public.documents d where d.kind in ('issue','sarya') and d.mill_id=p_id and d.occurred_at<end_at
    ), running as (
      select *,sum(danda-sarya-wastage) over(order by at,seq) as balance from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(danda-sarya-wastage) filter(where at<start_at),0),
      'danda',coalesce(sum(danda) filter(where at>=start_at),0),
      'sarya',coalesce(sum(sarya) filter(where at>=start_at),0),
      'wastage',coalesce(sum(wastage) filter(where at>=start_at),0),
      'closing',coalesce(sum(danda-sarya-wastage),0)),
    coalesce(jsonb_agg(to_jsonb(running)-'seq' order by at,seq) filter(where at>=start_at),'[]')
    into summaries,events from running;
  elsif p_kind in ('supplier','party') then
    if p_kind='supplier' then select name into entity_name from public.suppliers where id=p_id;
    else select name into entity_name from public.parties where id=p_id; end if;
    if not found then raise exception 'Select a supplier or party'; end if;
    -- A slip or dispatch that names both a supplier and a party counts in each ledger.
    with base as (
      select d.id,d.occurred_at as at,d.number,d.kind,d.data->>'scrap_type' as scrap_type,d.data->>'reference' as vehicle,
        d.data->>case p_kind when 'supplier' then 'party' else 'supplier' end as counterpart,
        (d.data->>'gross')::numeric as gross,(d.data->>'tare')::numeric as tare,
        case when d.kind='slip' then (d.data->>'net')::numeric end as received,
        case when d.kind='wire' then (d.data->>'kg')::numeric end as sent
      from public.documents d where d.kind in ('slip','wire') and d.occurred_at<end_at
        and case p_kind when 'supplier' then d.supplier_id else d.party_id end=p_id
    ), running as (
      select *,sum(coalesce(received,0)-coalesce(sent,0)) over(order by at,kind,number) as balance from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(coalesce(received,0)-coalesce(sent,0)) filter(where at<start_at),0),
      'received',coalesce(sum(received) filter(where at>=start_at),0),
      'sent',coalesce(sum(sent) filter(where at>=start_at),0),
      'pending',coalesce(sum(gross) filter(where at>=start_at and received is null),0),
      'closing',coalesce(sum(coalesce(received,0)-coalesce(sent,0)),0)),
    coalesce(jsonb_agg(to_jsonb(running) order by at,kind,number) filter(where at>=start_at),'[]')
    into summaries,events from running;
  else raise exception 'Choose a ledger type'; end if;
  return jsonb_build_object('kind',p_kind,'id',p_id,'name',entity_name,'from',p_from,'through',p_through,
    'rolling_wastage_pct',configured_pct,'summary',summaries,'rows',events);
end
$$;

-- Reconciliation counts wire in stock as material held and dispatches as material out.
create or replace function public.operation_report(p_kind text, p_from date, p_through date,
  p_account text default null, p_mill uuid default null, p_batch uuid default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  start_at timestamptz; end_at timestamptz; summary jsonb; events jsonb;
  accounts public.stock_account[];
begin
  if public.my_role() is null then raise exception 'Staff access required'; end if;
  if p_through is null or not isfinite(p_through) or not isfinite(p_from) or p_from>p_through then
    raise exception 'Select a valid date range';
  end if;
  start_at:=coalesce(p_from::timestamp at time zone 'Asia/Karachi','-infinity'::timestamptz);
  end_at:=(p_through+1)::timestamp at time zone 'Asia/Karachi';

  if p_kind in ('untared','slips') then
    with slips as (
      select id,number,occurred_at as at,status,data->>'supplier' as supplier,
        data->>'scrap_type' as scrap_type,(data->>'gross')::numeric as gross,
        (data->>'tare')::numeric as tare,(data->>'net')::numeric as net
      from public.documents where kind='slip' and occurred_at>=start_at and occurred_at<end_at
        and (p_kind='slips' or status='pre_tare')
    )
    select jsonb_build_object('gross',coalesce(sum(gross),0),'tare',coalesce(sum(tare),0),
      'pending',coalesce(sum(gross) filter(where status='pre_tare'),0),'net',coalesce(sum(net),0)),
      jsonb_agg(to_jsonb(slips) order by at,number) into summary,events from slips;

  elsif p_kind in ('godown','losses','movements') then
    accounts:=case p_kind
      when 'godown' then array['scrap','furnace_scrap','godown_danda','godown_sarya','finished_wire']::public.stock_account[]
      when 'losses' then array['melting_loss','rolling_loss','drawing_loss']::public.stock_account[]
      else array['mill_danda']::public.stock_account[] end;
    if p_account is not null then
      if not p_account::public.stock_account=any(accounts) then raise exception 'Choose a valid account'; end if;
      accounts:=array[p_account::public.stock_account];
    end if;
    -- Compute opening and closing independently of the visible page. The
    -- mill-wide running column deliberately includes siblings of a selected lot.
    with selected as (
      select m.id as seq,d.id,d.number,m.occurred_at as at,m.lot_id,l.number as lot,m.account,
        m.entry,m.kg,m.running_kg,m.batch_kg,mill.name as mill
      from public.running_ledger m join public.documents d on d.id=m.document_id
      join public.documents l on l.id=m.lot_id left join public.mills mill on mill.id=m.mill_id
      where m.account=any(accounts) and m.occurred_at<end_at
        and (p_mill is null or m.mill_id=p_mill) and (p_batch is null or m.lot_id=p_batch)
    )
    select case when p_kind='movements' then jsonb_build_object(
      'opening',coalesce(sum(kg) filter(where at<start_at),0),
      'danda',coalesce(sum(kg) filter(where at>=start_at and kg>0),0),
      'sarya',coalesce(-sum(kg) filter(where at>=start_at and entry='Net Sarya returned'),0),
      'wastage',coalesce(-sum(kg) filter(where at>=start_at and entry='Rolling loss accounted'),0),
      'closing',coalesce(sum(kg),0))
    else (select jsonb_object_agg(a,coalesce((select sum(s.kg) from selected s
      where s.account=a and (p_kind='godown' or s.at>=start_at)),0)) from unnest(accounts) a) end,
      jsonb_agg(to_jsonb(selected) order by at,seq) filter(where at>=start_at)
      into summary,events from selected;

  elsif p_kind='production' then
    with stages as (
      select d.id,d.number,d.occurred_at as at,d.kind,d.data->>'source_number' as source,
        coalesce(d.data->>'mill_name',m.name) as mill,
        case d.kind when 'weigh' then (b.data->>'input_kg')::numeric
          when 'draw' then (d.data->>'input_kg')::numeric
          when 'sarya' then (d.data->>'net')::numeric+(d.data->>'rolling_loss')::numeric end as input,
        coalesce(d.data->>'actual_danda',d.data->>'kg',d.data->>'net')::numeric as output,
        coalesce(d.data->>'actual_loss',d.data->>'rolling_loss',d.data->>'drawing_loss')::numeric as loss
      from public.documents d left join public.mills m on m.id=d.mill_id
      left join public.document_links l on l.document_id=d.id and d.kind='weigh'
      left join public.documents b on b.id=l.source_id
      where d.kind in ('weigh','issue','sarya','draw') and d.occurred_at>=start_at and d.occurred_at<end_at
    )
    select jsonb_build_object('melted',coalesce(sum(input) filter(where kind='weigh'),0),
      'produced',coalesce(sum(output) filter(where kind='weigh'),0),
      'dispatched',coalesce(sum(output) filter(where kind='issue'),0),
      'received',coalesce(sum(output) filter(where kind='sarya'),0),
      'drawn',coalesce(sum(output) filter(where kind='draw'),0)),
      jsonb_agg(to_jsonb(stages) order by at,kind,number) into summary,events from stages;

  elsif p_kind='reconcile' then
    with balances as (
      select a as account,coalesce(sum(m.kg) filter(where d.occurred_at<start_at),0) as opening,
        coalesce(sum(m.kg) filter(where d.occurred_at>=start_at and m.kg>0),0) as added,
        coalesce(-sum(m.kg) filter(where d.occurred_at>=start_at and m.kg<0),0) as removed,
        coalesce(sum(m.kg),0) as closing
      from unnest(array['scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya','finished_wire']::public.stock_account[]) a
      left join (public.movements m join public.documents d on d.id=m.document_id and d.occurred_at<end_at)
        on m.account=a group by a
    ), period as (
      select coalesce(sum(kg) filter(where account='scrap' and d.kind='slip'),0) as intake,
        coalesce(sum(kg) filter(where account='finished_wire' and d.kind='draw'),0) as wire,
        coalesce(-sum(kg) filter(where account='finished_wire' and d.kind='wire'),0) as sent,
        coalesce(sum(kg) filter(where account='melting_loss'),0) as melting,
        coalesce(sum(kg) filter(where account='rolling_loss'),0) as rolling,
        coalesce(sum(kg) filter(where account='drawing_loss'),0) as drawing,
        (select sum(opening) from balances) as opening,(select sum(closing) from balances) as closing
      from public.movements m join public.documents d on d.id=m.document_id
      where d.occurred_at>=start_at and d.occurred_at<end_at
    )
    select to_jsonb(period)||jsonb_build_object('difference',opening+intake-closing-sent-melting-rolling-drawing),
      (select jsonb_agg(to_jsonb(balances) order by account) from balances)
      into summary,events from period;
  else raise exception 'Choose a valid operational report'; end if;
  return jsonb_build_object('kind',p_kind,'from',p_from,'through',p_through,
    'summary',summary,'rows',coalesce(events,'[]'::jsonb));
end $$;

create or replace function public.search_documents(
  p_kind text default null, p_number text default null, p_supplier uuid default null,
  p_type uuid default null, p_mill uuid default null, p_status text default null,
  p_from timestamptz default null, p_until timestamptz default null, p_offset int default 0,
  p_posting text default null
) returns setof public.documents
language sql stable security invoker set search_path = '' as $$
  -- A return links to its batch and to the dispatch that carried it. The dispatch
  -- can carry other batches, so trace sources through the batch only. Sent wire
  -- belongs to its receiver, not to whoever supplied the scrap.
  with recursive links as (
    select l.document_id,l.source_id from public.document_links l
    where not exists(select 1 from public.documents s where s.id=l.source_id and s.kind='issue')
      and not exists(select 1 from public.documents w where w.id=l.document_id and w.kind='wire')
  ), lineage(child,ancestor) as (
    select document_id,source_id from links
    where p_supplier is not null or p_type is not null or p_mill is not null
    union
    select x.child,l.source_id from lineage x join links l on l.document_id=x.ancestor
  )
  select d.* from public.documents d
  where (p_kind is null or d.kind::text=p_kind)
    and (p_number is null or position(lower(p_number) in lower(d.number))>0)
    and (p_status is null or d.status=p_status)
    and (p_from is null or d.occurred_at>=p_from) and (p_until is null or d.occurred_at<p_until)
    -- Both filters must describe the same source slip in a mixed batch.
    and ((p_supplier is null and p_type is null) or (d.kind='wire' and p_type is null and d.supplier_id=p_supplier) or exists(
      select 1 from public.documents s where s.kind='slip'
        and (p_supplier is null or s.supplier_id=p_supplier)
        and (p_type is null or s.scrap_type_id=p_type)
        and (s.id=d.id or exists(select 1 from lineage x where x.child=d.id and x.ancestor=s.id))))
    and (p_mill is null or d.mill_id=p_mill or exists(
      select 1 from lineage x join public.documents a on a.id=x.child where x.ancestor=d.id and a.mill_id=p_mill)
      or (d.kind='weigh' and exists(
        select 1 from lineage x join public.documents b on b.id=x.ancestor where x.child=d.id and b.kind='batch' and b.mill_id=p_mill))
      -- A drawing from several mills has no single mill of its own.
      or (d.kind='draw' and exists(
        select 1 from lineage x join public.documents s on s.id=x.ancestor where x.child=d.id and s.kind='sarya' and s.mill_id=p_mill)))
    and p_posting is null
  order by d.created_at desc,d.number desc offset greatest(p_offset,0) limit 50
$$;

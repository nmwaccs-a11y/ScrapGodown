-- Opening balances for what existed before the app was used. A supplier's or
-- party's opening is a ledger balance only. A mill's opening is Danda it still
-- holds. Godown openings are stock. Opening stock is a lot like any other, so
-- the furnace, dispatch, return, drawing and wire steps use it unchanged.
-- Reports keep openings apart from scrap received, Danda sent and production.
-- No stored row changes.
create or replace function custody_private.add_document(doc_id uuid, k public.document_kind, happened timestamptz, actor_row public.staff,
  state text, fields jsonb, mill uuid default null, supplier uuid default null, scrap_type uuid default null) returns void
language sql set search_path = '' as $$
  insert into public.documents(id,number,kind,occurred_at,actor,actor_name,status,data,mill_id,supplier_id,scrap_type_id)
  values (doc_id,custody_private.next_number(case k when 'slip' then 'SCR' when 'batch' then 'MLT' when 'weigh' then 'DND'
    when 'issue' then 'DIS' when 'sarya' then 'SRY' when 'draw' then 'W08' when 'wire' then 'WDS' when 'opening' then 'OPN' end),
    k,happened,actor_row.id,actor_row.name,state,fields,mill,supplier,scrap_type)
$$;

-- An opening lot stands in for the document that normally holds its material.
create or replace function custody_private.source(target uuid, expected public.document_kind) returns public.documents
language plpgsql set search_path = '' as $$
declare d public.documents;
begin
  select * into d from public.documents where id = target and (kind = expected or (kind = 'opening' and expected::text =
    case data->>'account' when 'scrap' then 'slip' when 'furnace_scrap' then 'batch' when 'godown_danda' then 'batch'
      when 'mill_danda' then 'batch' when 'godown_sarya' then 'sarya' end));
  if not found then raise exception 'Source document is unavailable'; end if;
  return d;
end
$$;

-- An opening Danda lot has no weighing, so its own date applies.
create or replace function custody_private.check_handoff() returns trigger
language plpgsql set search_path='' as $$
declare child public.documents; parent public.documents; weighed public.documents;
begin
  select * into strict child from public.documents where id=new.document_id;
  select * into strict parent from public.documents where id=new.source_id;
  if child.kind='issue' and parent.kind in ('batch','opening') then
    select d.* into weighed from public.document_links l
      join public.documents d on d.id=l.document_id and d.kind='weigh'
      where l.source_id=new.source_id;
    if found then parent:=weighed; end if;
  end if;
  if child.occurred_at<parent.occurred_at then
    raise exception 'Date and time cannot be before % (% PKT)', parent.number,
      to_char(parent.occurred_at at time zone 'Asia/Karachi','YYYY-MM-DD HH24:MI:SS');
  end if;
  return new;
end $$;

create function custody_private.opening_status(target text,amount numeric) returns text
language sql immutable set search_path='' as $$
  select case when amount=0 then 'removed' else case target when 'scrap' then 'final' when 'furnace_scrap' then 'melting'
    when 'godown_danda' then 'danda_ready' when 'mill_danda' then 'sent_to_mill' when 'godown_sarya' then 'returned'
    when 'finished_wire' then 'finished' else 'recorded' end end
$$;

-- The same weight fields a batch has, so later steps can read them.
create function custody_private.opening_weights(target text,amount numeric,pct numeric) returns jsonb
language sql immutable set search_path='' as $$
  select jsonb_build_object('kg',amount)||case target
    when 'mill_danda' then jsonb_build_object('rolling_wastage_pct',pct,'expected_rolling_loss',round(amount*pct/100,3))
    when 'furnace_scrap' then jsonb_build_object('loss_pct',pct,'input_kg',amount,'expected_loss',round(amount*pct/100,3),
      'expected_danda',amount-round(amount*pct/100,3))
    else '{}'::jsonb end
$$;

-- An account's opening comes before its records, or they would count twice.
create function custody_private.check_opening_date(target text,owner uuid,happened timestamptz) returns void
language plpgsql set search_path='' as $$
declare first_at timestamptz;
begin
  select min(occurred_at) into first_at from public.documents where case target
    when 'supplier' then supplier_id=owner and kind in ('slip','wire')
    when 'party' then party_id=owner and kind in ('slip','wire')
    when 'mill_danda' then mill_id=owner and kind in ('issue','sarya') else false end;
  if happened>first_at then
    raise exception 'This account has a record on %. Date its opening balance that day or earlier',
      to_char(first_at at time zone 'Asia/Karachi','DD Mon YYYY');
  end if;
end
$$;

-- Both run inside apply_operation, which holds the write lock.
create function custody_private.save_opening(doc_id uuid,happened timestamptz,staff_row public.staff,p_body jsonb,fields jsonb) returns void
language plpgsql set search_path='' as $$
declare
  target text:=p_body->>'account'; amount numeric; pct numeric; label text;
  supplier uuid; party uuid; mill uuid; scrap_type uuid;
begin
  if staff_row.role<>'admin' then raise exception 'Only Admin can enter opening balances'; end if;
  case target
    when 'supplier' then
      select id,name into supplier,label from public.suppliers where id=nullif(p_body->>'supplier_id','')::uuid;
      if not found then raise exception 'Choose a supplier'; end if;
      fields:=fields||jsonb_build_object('supplier',label);
    when 'party' then
      select id,name into party,label from public.parties where id=nullif(p_body->>'party_id','')::uuid;
      if not found then raise exception 'Choose an other party'; end if;
      fields:=fields||jsonb_build_object('party',label);
    when 'mill_danda' then
      select id,name,rolling_wastage_pct into mill,label,pct from public.mills where id=nullif(p_body->>'mill_id','')::uuid;
      if not found then raise exception 'Choose a mill'; end if;
      fields:=fields||jsonb_build_object('mill_name',label);
    when 'scrap','furnace_scrap' then
      select id,name,loss_pct into scrap_type,label,pct from public.scrap_types where id=nullif(p_body->>'scrap_type_id','')::uuid;
      if not found then raise exception 'Choose a scrap type'; end if;
      fields:=fields||jsonb_build_object('scrap_type',label);
    when 'godown_danda','godown_sarya','finished_wire' then null;
    else raise exception 'Choose what the opening balance is for';
  end case;
  amount:=custody_private.weight(p_body->'kg','Opening balance');
  if target in ('supplier','party') then
    if exists(select 1 from public.documents where kind='opening' and (supplier_id=supplier or party_id=party)) then
      raise exception '% already has an opening balance. Correct that one instead',label;
    end if;
    -- A minus balance means they already hold more wire than their scrap covers.
    if p_body->'advance'='true'::jsonb then amount:=-amount; end if;
  elsif p_body->'advance'='true'::jsonb then raise exception 'Opening stock cannot be below zero';
  end if;
  perform custody_private.check_opening_date(target,coalesce(supplier,party,mill),happened);
  perform custody_private.add_document(doc_id,'opening',happened,staff_row,custody_private.opening_status(target,amount),
    fields||jsonb_build_object('account',target)||custody_private.opening_weights(target,amount,pct),mill,supplier,scrap_type);
  if party is not null then update public.documents set party_id=party where id=doc_id; end if;
  if target not in ('supplier','party') then
    perform custody_private.move(doc_id,doc_id,target::public.stock_account,amount,mill,'Opening balance');
  end if;
end
$$;

-- Zero removes an opening. Stock that a later step has used stays as it is.
create function custody_private.correct_opening(target_id uuid,staff_row public.staff,p_body jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  d public.documents; target text; amount numeric; previous numeric; happened timestamptz; note text; fields jsonb;
begin
  if staff_row.role<>'admin' then raise exception 'Only Admin can correct opening balances'; end if;
  select * into d from public.documents where id=target_id and kind='opening';
  if not found then raise exception 'Choose an opening balance'; end if;
  target:=d.data->>'account'; previous:=(d.data->>'kg')::numeric;
  if exists(select 1 from public.document_links where source_id=d.id) then
    raise exception 'Some of this opening stock is already used, so it can no longer be corrected';
  end if;
  note:=btrim(p_body->>'reason');
  if note is null or length(note) not between 5 and 1000 then raise exception 'Enter a reason of 5 to 1000 characters'; end if;
  amount:=custody_private.weight(p_body->'kg','Opening balance',true);
  if p_body->'advance'='true'::jsonb then
    if target not in ('supplier','party') then raise exception 'Opening stock cannot be below zero'; end if;
    amount:=-amount;
  end if;
  happened:=coalesce(nullif(p_body->>'occurred_at','')::timestamptz,d.occurred_at);
  perform custody_private.check_opening_date(target,coalesce(d.supplier_id,d.party_id,d.mill_id),happened);
  fields:=d.data||custody_private.opening_weights(target,amount,coalesce(d.data->>'loss_pct',d.data->>'rolling_wastage_pct')::numeric);
  if p_body ? 'notes' then fields:=fields||jsonb_build_object('notes',left(coalesce(p_body->>'notes',''),1000)); end if;
  update public.documents set occurred_at=happened,status=custody_private.opening_status(target,amount),data=fields where id=d.id;
  if target not in ('supplier','party') then
    perform custody_private.move(d.id,d.id,target::public.stock_account,amount-previous,d.mill_id,'Opening balance correction');
  end if;
  return jsonb_build_object('reason',note,'before',jsonb_build_object('occurred_at',d.occurred_at,'values',d.data),
    'after',jsonb_build_object('occurred_at',happened,'values',fields));
end
$$;
revoke all on function custody_private.opening_status(text,numeric),custody_private.opening_weights(text,numeric,numeric),
  custody_private.check_opening_date(text,uuid,timestamptz),custody_private.save_opening(uuid,timestamptz,public.staff,jsonb,jsonb),
  custody_private.correct_opening(uuid,public.staff,jsonb) from public,anon,authenticated,service_role;

-- Change only these lines of the larger functions, and stop if one is not as expected.
do $patch$
declare
  target regprocedure; source text; edit record;
begin
  for edit in select * from (values
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$'draw','send_wire','correct_slip','master') then true$a$,
      $a$'draw','send_wire','correct_slip','opening','correct_opening','master') then true$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$      if d.status not in ('pre_tare','final') then$a$,
      $a$      if d.kind<>'slip' or d.status not in ('pre_tare','final') then$a$),
    -- Danda that was at the mill from the start has no dispatch. The opening takes its place.
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$    select x.* into strict linked from public.documents x join public.document_links l on x.id=l.document_id
      where l.source_id=d.id and x.kind='issue';$a$,$a$    select x.* into linked from public.documents x join public.document_links l on x.id=l.document_id
      where l.source_id=d.id and x.kind='issue';
    if not found then linked:=d; end if;$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$    insert into public.document_links values(p_key,d.id),(p_key,linked.id);$a$,
      $a$    insert into public.document_links select p_key,x.id from (select d.id union select linked.id) x;$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$      then 'partial_return' else 'returned' end where id=linked.id;$a$,
      $a$      then 'partial_return' else 'returned' end where id=linked.id and kind='issue';$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$  when 'master' then
    if staff_row.role='unloader'$a$,$a$  when 'opening' then
    perform custody_private.save_opening(p_key,happened,staff_row,p_body,fields);
  when 'correct_opening' then
    audit_details := custody_private.correct_opening(source_id,staff_row,p_body);
    answer := jsonb_build_object('id',source_id);
  when 'master' then
    if staff_row.role='unloader'$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$    answer := jsonb_build_object('id',item);
  end case;$a$,$a$    if p_body ? 'opening_kg' then
      if source_id is not null or p_body->>'table' not in ('suppliers','parties','mills') then
        raise exception 'Enter this opening balance on its own form';
      end if;
      perform custody_private.save_opening(gen_random_uuid(),happened,staff_row,jsonb_build_object('kg',p_body->'opening_kg',
        'advance',p_body->'advance','supplier_id',item,'party_id',item,'mill_id',item,'account',
        case p_body->>'table' when 'suppliers' then 'supplier' when 'parties' then 'party' else 'mill_danda' end),fields);
    end if;
    answer := jsonb_build_object('id',item);
  end case;$a$),
    ('custody_api.record_operation(uuid,text,jsonb)',$a$    when 'master' then array['source_id',$a$,
      $a$    when 'opening' then array['occurred_at','notes','account','supplier_id','party_id','mill_id','scrap_type_id','kg','advance']
    when 'correct_opening' then array['occurred_at','notes','source_id','kg','advance','reason']
    when 'master' then array['occurred_at','opening_kg','advance','source_id',$a$),
    -- Openings are never Danda sent or stock added, even inside the chosen dates.
    ('public.operation_report(text,date,date,text,uuid,uuid)',$a$      'opening',coalesce(sum(kg) filter(where at<start_at),0),
      'danda',coalesce(sum(kg) filter(where at>=start_at and kg>0),0),$a$,
      $a$      'opening',coalesce(sum(kg) filter(where at<start_at or entry like 'Opening balance%'),0),
      'danda',coalesce(sum(kg) filter(where at>=start_at and kg>0 and entry not like 'Opening balance%'),0),$a$),
    ('public.operation_report(text,date,date,text,uuid,uuid)',$a$coalesce(sum(m.kg) filter(where d.occurred_at<start_at),0) as opening,
        coalesce(sum(m.kg) filter(where d.occurred_at>=start_at and m.kg>0),0) as added,
        coalesce(-sum(m.kg) filter(where d.occurred_at>=start_at and m.kg<0),0) as removed,$a$,
      $a$coalesce(sum(m.kg) filter(where d.occurred_at<start_at or d.kind='opening'),0) as opening,
        coalesce(sum(m.kg) filter(where d.occurred_at>=start_at and d.kind<>'opening' and m.kg>0),0) as added,
        coalesce(-sum(m.kg) filter(where d.occurred_at>=start_at and d.kind<>'opening' and m.kg<0),0) as removed,$a$),
    ('public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text)',
      $a$      select 1 from public.documents s where s.kind='slip'$a$,$a$      select 1 from public.documents s where s.kind in ('slip','opening')$a$),
    ('public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text)',
      $a$x.child=d.id and b.kind='batch' and b.mill_id=p_mill$a$,$a$x.child=d.id and b.kind in ('batch','opening') and b.mill_id=p_mill$a$)
  ) as edits(name,before,after) loop
    target:=edit.name::regprocedure;
    source:=pg_get_functiondef(target);
    if (length(source)-length(replace(source,edit.before,'')))<>length(edit.before) then
      raise exception '% is not the expected version: %',edit.name,edit.before;
    end if;
    execute replace(source,edit.before,edit.after);
  end loop;
end
$patch$;

create or replace view public.production_totals with (security_invoker=true) as
  select
    coalesce(sum(kg) filter(where account='melted_scrap'),0) as scrap_melted,
    coalesce(sum(kg) filter(where account='godown_danda' and kg>0),0) as danda_produced,
    coalesce(sum(kg) filter(where account='mill_danda' and kg>0),0) as danda_dispatched,
    coalesce(sum(kg) filter(where account='godown_sarya' and kg>0),0) as sarya_received,
    coalesce(sum(kg) filter(where account='finished_wire' and kg>0),0) as wire_produced
  from public.movements where entry not like 'Opening balance%' having public.my_role() is not null;
-- Finished wire here is wire drawn, so opening wire is left out of both sides.
create or replace view public.reconciliation with (security_invoker=true) as
  with physical as (
    select
      coalesce(sum(kg) filter(where account='scrap' and entry in ('Final scrap','Finalized tare','Slip correction')),0) as intake_kg,
      coalesce(sum(kg) filter(where account in ('scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya')),0) as work_in_progress_kg,
      coalesce(sum(kg) filter(where account='finished_wire' and kg>0 and entry not like 'Opening balance%'),0) as finished_kg,
      coalesce(sum(kg) filter(where account='melting_loss'),0) as melting_loss_kg,
      coalesce(sum(kg) filter(where account='rolling_loss'),0) as rolling_loss_kg,
      coalesce(sum(kg) filter(where account='drawing_loss'),0) as drawing_loss_kg,
      coalesce(sum(kg) filter(where account<>'finished_wire' and entry like 'Opening balance%'),0) as opening_kg
    from public.movements
  )
  select intake_kg,work_in_progress_kg,finished_kg,melting_loss_kg,rolling_loss_kg,drawing_loss_kg,
    opening_kg+intake_kg-work_in_progress_kg-finished_kg-melting_loss_kg-rolling_loss_kg-drawing_loss_kg as difference_kg,opening_kg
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
  -- An entered opening counts as opening balance, even when it is dated inside the range.
  if p_kind='mill' then
    select name,rolling_wastage_pct into entity_name,configured_pct from public.mills where id=p_id;
    if not found then raise exception 'Select a mill'; end if;
    with base as (
      select d.id,d.occurred_at as at,d.number,d.kind,d.data->>'reference' as vehicle,
        (select min(m.id) from public.movements m where m.document_id=d.id) as seq,
        (select string_agg(b.number,', ' order by b.number) from public.document_links l
          join public.documents b on b.id=l.source_id and b.kind in ('batch','opening') where l.document_id=d.id) as batches,
        case when d.kind='opening' then (d.data->>'kg')::numeric else 0 end as opened,
        case when d.kind='issue' then (d.data->>'kg')::numeric else 0 end as danda,
        case when d.kind='sarya' then (d.data->>'net')::numeric else 0 end as sarya,
        case when d.kind='sarya' then (d.data->>'rolling_loss')::numeric else 0 end as wastage,
        case when d.kind='issue' then (d.data->>'expected_rolling_loss')::numeric end as expected,
        case when d.kind='issue' then (d.data->>'rolling_wastage_pct')::numeric end as wastage_pct
      from public.documents d where d.mill_id=p_id and d.occurred_at<end_at and (d.kind in ('issue','sarya')
        or (d.kind='opening' and d.data->>'account'='mill_danda' and d.status<>'removed'))
    ), running as (
      select *,sum(opened+danda-sarya-wastage) over(order by at,kind<>'opening',seq) as balance from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(opened),0)+coalesce(sum(danda-sarya-wastage) filter(where at<start_at),0),
      'danda',coalesce(sum(danda) filter(where at>=start_at),0),
      'sarya',coalesce(sum(sarya) filter(where at>=start_at),0),
      'wastage',coalesce(sum(wastage) filter(where at>=start_at),0),
      'closing',coalesce(sum(opened+danda-sarya-wastage),0)),
    coalesce(jsonb_agg(to_jsonb(running)-'seq' order by at,kind<>'opening',seq) filter(where at>=start_at),'[]')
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
        case when d.kind='opening' then (d.data->>'kg')::numeric else 0 end as opened,
        case when d.kind='slip' then (d.data->>'net')::numeric end as received,
        case when d.kind='wire' then (d.data->>'kg')::numeric end as sent
      from public.documents d where d.kind in ('slip','wire','opening') and d.status<>'removed' and d.occurred_at<end_at
        and case p_kind when 'supplier' then d.supplier_id else d.party_id end=p_id
    ), running as (
      select *,sum(opened+coalesce(received,0)-coalesce(sent,0)) over(order by at,kind<>'opening',kind,number) as balance from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(opened),0)+coalesce(sum(coalesce(received,0)-coalesce(sent,0)) filter(where at<start_at),0),
      'received',coalesce(sum(received) filter(where at>=start_at),0),
      'sent',coalesce(sum(sent) filter(where at>=start_at),0),
      'pending',coalesce(sum(gross) filter(where at>=start_at and received is null),0),
      'closing',coalesce(sum(opened+coalesce(received,0)-coalesce(sent,0)),0)),
    coalesce(jsonb_agg(to_jsonb(running) order by at,kind<>'opening',kind,number) filter(where at>=start_at),'[]')
    into summaries,events from running;
  else raise exception 'Choose a ledger type'; end if;
  return jsonb_build_object('kind',p_kind,'id',p_id,'name',entity_name,'from',p_from,'through',p_through,
    'rolling_wastage_pct',configured_pct,'summary',summaries,'rows',events);
end
$$;

-- Wire No. 8 has a purity and leaves in two ways. Wire sent against scrap (kind
-- wire) settles the receiver's material balance. Wire sent on a buyer's PO (kind
-- sale) counts only against that PO (kind order). No stored row changes.
create or replace function custody_private.add_document(doc_id uuid, k public.document_kind, happened timestamptz, actor_row public.staff,
  state text, fields jsonb, mill uuid default null, supplier uuid default null, scrap_type uuid default null) returns void
language sql set search_path = '' as $$
  insert into public.documents(id,number,kind,occurred_at,actor,actor_name,status,data,mill_id,supplier_id,scrap_type_id)
  values (doc_id,custody_private.next_number(case k when 'slip' then 'SCR' when 'batch' then 'MLT' when 'weigh' then 'DND'
    when 'issue' then 'DIS' when 'sarya' then 'SRY' when 'draw' then 'W08' when 'wire' then 'WDS' when 'opening' then 'OPN'
    when 'order' then 'PO' when 'sale' then 'SAL' end),
    k,happened,actor_row.id,actor_row.name,state,fields,mill,supplier,scrap_type)
$$;

create function custody_private.purity(p_body jsonb) returns text
language plpgsql immutable set search_path='' as $$
begin
  if p_body->>'purity' is null or p_body->>'purity' not in ('fail','pass','special') then
    raise exception 'Choose the purity: Fail, Pass or Special';
  end if;
  return p_body->>'purity';
end
$$;

create function custody_private.reason(p_body jsonb) returns text
language plpgsql immutable set search_path='' as $$
declare note text:=btrim(p_body->>'reason');
begin
  if note is null or length(note) not between 5 and 1000 then raise exception 'Enter a reason of 5 to 1000 characters'; end if;
  return note;
end
$$;

-- The oldest wire of this purity leaves first, and only wire drawn by then.
create function custody_private.pick_wire(happened timestamptz,grade text,amount numeric) returns jsonb
language plpgsql set search_path='' as $$
declare remaining numeric:=amount; used numeric; items jsonb:='[]'; lot record;
begin
  for lot in select d.id,d.number,sum(m.kg) as kg from public.movements m join public.documents d on d.id=m.lot_id
    where m.account='finished_wire' and d.occurred_at<=happened and d.data->>'purity'=grade
    group by d.id having sum(m.kg)>0 order by d.occurred_at,d.number loop
    exit when remaining=0;
    used:=least(remaining,lot.kg);
    remaining:=remaining-used;
    items:=items||jsonb_build_array(jsonb_build_object('id',lot.id,'number',lot.number,'kg',used));
  end loop;
  if remaining>0 then
    raise exception 'Only % kg of % Wire No. 8 is available for that date and time',amount-remaining,initcap(grade);
  end if;
  return items;
end
$$;

create function custody_private.use_wire(p_key uuid,items jsonb,entry text) returns void
language plpgsql set search_path='' as $$
declare item jsonb;
begin
  for item in select value from jsonb_array_elements(items) loop
    insert into public.document_links values(p_key,(item->>'id')::uuid);
    perform custody_private.move(p_key,(item->>'id')::uuid,'finished_wire',-(item->>'kg')::numeric,null,entry);
  end loop;
end
$$;

-- These run inside apply_operation, which holds the write lock.
create or replace function custody_private.send_wire(p_key uuid,happened timestamptz,staff_row public.staff,p_body jsonb,fields jsonb) returns void
language plpgsql set search_path='' as $$
declare
  supplier uuid:=nullif(p_body->>'supplier_id','')::uuid; party uuid:=nullif(p_body->>'party_id','')::uuid;
  supplier_name text; party_name text; note text:=btrim(p_body->>'reference');
  grade text; amount numeric; items jsonb;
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
  grade:=custody_private.purity(p_body);
  amount:=custody_private.weight(p_body->'kg','Wire No. 8 sent');
  if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
  items:=custody_private.pick_wire(happened,grade,amount);
  perform custody_private.add_document(p_key,'wire',happened,staff_row,'sent',fields||jsonb_strip_nulls(jsonb_build_object(
    'items',items,'purity',grade,'kg',amount,'reference',note,'supplier',supplier_name,'party',party_name)),null,supplier);
  update public.documents set party_id=party where id=p_key;
  perform custody_private.use_wire(p_key,items,'Wire No. 8 sent');
end
$$;

create function custody_private.order_status(ordered numeric,sent numeric) returns text
language sql immutable set search_path='' as $$
  select case when sent=0 then 'open' when sent<ordered then 'partly_sent' else 'completed' end
$$;

create function custody_private.save_order(p_key uuid,happened timestamptz,staff_row public.staff,p_body jsonb,fields jsonb) returns void
language plpgsql set search_path='' as $$
declare
  supplier uuid:=nullif(p_body->>'supplier_id','')::uuid; party uuid:=nullif(p_body->>'party_id','')::uuid;
  supplier_name text; party_name text; buyer_ref text:=nullif(btrim(p_body->>'buyer_ref'),'');
begin
  if staff_row.role<>'admin' then raise exception 'Only Admin can create a PO'; end if;
  if (supplier is null)=(party is null) then raise exception 'Choose one buyer'; end if;
  if supplier is not null then
    select name into supplier_name from public.suppliers where id=supplier and active;
  else
    select name into party_name from public.parties where id=party and active;
  end if;
  if not found then raise exception 'Choose an active buyer'; end if;
  if length(buyer_ref)>120 then raise exception 'Enter a buyer reference of up to 120 characters'; end if;
  perform custody_private.add_document(p_key,'order',happened,staff_row,'open',fields||jsonb_strip_nulls(jsonb_build_object(
    'supplier',supplier_name,'party',party_name,'purity',custody_private.purity(p_body),
    'kg',custody_private.weight(p_body->'kg','PO weight'),'sent',0,'buyer_ref',buyer_ref)),null,supplier);
  update public.documents set party_id=party where id=p_key;
end
$$;

-- A truck can carry a little more than the PO, so extra wire is recorded, not refused.
create function custody_private.sell_wire(p_key uuid,order_id uuid,happened timestamptz,staff_row public.staff,p_body jsonb,fields jsonb) returns void
language plpgsql set search_path='' as $$
declare d public.documents; note text:=btrim(p_body->>'reference'); amount numeric; total numeric; items jsonb;
begin
  select * into d from public.documents where id=order_id and kind='order';
  if not found then raise exception 'Choose a PO'; end if;
  if d.status='closed' then raise exception '% is closed. Reopen it to send more wire',d.number; end if;
  if d.status='completed' then raise exception '% is already complete. Increase its weight to send more wire',d.number; end if;
  amount:=custody_private.weight(p_body->'kg','Wire No. 8 sent');
  if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
  items:=custody_private.pick_wire(happened,d.data->>'purity',amount);
  total:=(d.data->>'sent')::numeric+amount;
  perform custody_private.add_document(p_key,'sale',happened,staff_row,'sent',fields||jsonb_strip_nulls(jsonb_build_object(
    'items',items,'source_number',d.number,'purity',d.data->>'purity','kg',amount,'reference',note,
    'supplier',d.data->>'supplier','party',d.data->>'party')),null,d.supplier_id);
  update public.documents set party_id=d.party_id where id=p_key;
  insert into public.document_links values(p_key,d.id);
  perform custody_private.use_wire(p_key,items,'Wire No. 8 sent on PO');
  update public.documents set status=custody_private.order_status((d.data->>'kg')::numeric,total),
    data=d.data||jsonb_build_object('sent',total) where id=d.id;
end
$$;

create function custody_private.correct_order(target_id uuid,staff_row public.staff,p_body jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare d public.documents; note text; amount numeric; state text;
begin
  if staff_row.role<>'admin' then raise exception 'Only Admin can change a PO'; end if;
  select * into d from public.documents where id=target_id and kind='order';
  if not found then raise exception 'Choose a PO'; end if;
  note:=custody_private.reason(p_body);
  amount:=custody_private.weight(p_body->'kg','PO weight');
  if jsonb_typeof(p_body->'closed') is distinct from 'boolean' then raise exception 'Choose whether the PO is closed'; end if;
  state:=case when (p_body->>'closed')::boolean then 'closed' else custody_private.order_status(amount,(d.data->>'sent')::numeric) end;
  update public.documents set status=state,data=d.data||jsonb_build_object('kg',amount) where id=d.id;
  return jsonb_build_object('reason',note,'before',jsonb_build_object('kg',d.data->'kg','status',d.status),
    'after',jsonb_build_object('kg',amount,'status',state));
end
$$;

-- Changes the wire still in stock. Wire already sent keeps the purity it left with.
create function custody_private.grade_wire(target_id uuid,p_body jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare d public.documents; note text; grade text;
begin
  select * into d from public.documents where id=target_id
    and (kind='draw' or (kind='opening' and data->>'account'='finished_wire'));
  if not found then raise exception 'Choose a Wire No. 8 lot'; end if;
  if custody_private.balance(d.id,'finished_wire')<=0 then raise exception 'No wire from % is left in stock',d.number; end if;
  note:=custody_private.reason(p_body);
  grade:=custody_private.purity(p_body);
  update public.documents set data=d.data||jsonb_build_object('purity',grade) where id=d.id;
  return jsonb_build_object('reason',note,'before',jsonb_build_object('purity',d.data->'purity'),'after',jsonb_build_object('purity',grade));
end
$$;
revoke all on function custody_private.purity(jsonb),custody_private.reason(jsonb),custody_private.pick_wire(timestamptz,text,numeric),
  custody_private.use_wire(uuid,jsonb,text),custody_private.order_status(numeric,numeric),
  custody_private.save_order(uuid,timestamptz,public.staff,jsonb,jsonb),
  custody_private.sell_wire(uuid,uuid,timestamptz,public.staff,jsonb,jsonb),
  custody_private.correct_order(uuid,public.staff,jsonb),custody_private.grade_wire(uuid,jsonb)
  from public,anon,authenticated,service_role;

-- Change only these lines of the larger functions, and stop if one is not as expected.
do $patch$
declare
  target regprocedure; source text; edit record;
begin
  for edit in select * from (values
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$'opening','correct_opening','master') then true$a$,
      $a$'opening','correct_opening','order','sell_wire','correct_order','grade_wire','master') then true$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$    net := custody_private.weight(p_body->'net','Wire No. 8 output');$a$,
      $a$    net := custody_private.weight(p_body->'net','Wire No. 8 output');
    fields := fields || jsonb_build_object('purity',custody_private.purity(p_body));$a$),
    ('custody_private.apply_operation(uuid,text,jsonb)',$a$  when 'opening' then
    perform$a$,$a$  when 'order' then
    perform custody_private.save_order(p_key,happened,staff_row,p_body,fields);
  when 'sell_wire' then
    perform custody_private.sell_wire(p_key,source_id,happened,staff_row,p_body,fields);
  when 'correct_order' then
    audit_details := custody_private.correct_order(source_id,staff_row,p_body);
    answer := jsonb_build_object('id',source_id);
  when 'grade_wire' then
    audit_details := custody_private.grade_wire(source_id,p_body);
    answer := jsonb_build_object('id',source_id);
  when 'opening' then
    perform$a$),
    ('custody_api.record_operation(uuid,text,jsonb)',$a$'input_kg','lots','net','photos']$a$,$a$'input_kg','lots','net','purity','photos']$a$),
    ('custody_api.record_operation(uuid,text,jsonb)',$a$    when 'send_wire' then array['occurred_at','notes','supplier_id','party_id','kg','reference']$a$,
      $a$    when 'send_wire' then array['occurred_at','notes','supplier_id','party_id','purity','kg','reference']
    when 'order' then array['occurred_at','notes','supplier_id','party_id','purity','kg','buyer_ref']
    when 'sell_wire' then array['occurred_at','notes','source_id','kg','reference']
    when 'correct_order' then array['source_id','kg','closed','reason']
    when 'grade_wire' then array['source_id','purity','reason']$a$),
    ('custody_api.record_operation(uuid,text,jsonb)',$a$'mill_id','scrap_type_id','kg','advance']$a$,$a$'mill_id','scrap_type_id','purity','kg','advance']$a$),
    ('custody_private.save_opening(uuid,timestamptz,public.staff,jsonb,jsonb)',$a$    when 'godown_danda','godown_sarya','finished_wire' then null;$a$,
      $a$    when 'finished_wire' then fields:=fields||jsonb_build_object('purity',custody_private.purity(p_body));
    when 'godown_danda','godown_sarya' then null;$a$),
    ('public.operation_report(text,date,date,text,uuid,uuid)',$a$account='finished_wire' and d.kind='wire'$a$,$a$account='finished_wire' and d.kind in ('wire','sale')$a$),
    ('public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text)',
      $a$w.id=l.document_id and w.kind='wire')$a$,$a$w.id=l.document_id and w.kind in ('wire','sale'))$a$),
    ('public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text)',
      $a$(d.kind='wire' and p_type is null$a$,$a$(d.kind in ('wire','sale','order') and p_type is null$a$),
    ('public.ledger_report(text,uuid,date,date)',$a$d.data->>'scrap_type' as scrap_type,d.data->>'reference' as vehicle,$a$,
      $a$d.data->>'scrap_type' as scrap_type,d.data->>'purity' as purity,d.data->>'reference' as vehicle,$a$),
    -- Wire sent on a PO is named beside the balance but never changes it.
    ('public.ledger_report(text,uuid,date,date)',$a$      'pending',coalesce(sum(gross)$a$,
      $a$      'sold',(select coalesce(sum((s.data->>'kg')::numeric),0) from public.documents s where s.kind='sale'
        and case p_kind when 'supplier' then s.supplier_id else s.party_id end=p_id and s.occurred_at>=start_at and s.occurred_at<end_at),
      'pending',coalesce(sum(gross)$a$)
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

-- Every PO with what is sent and left, or every delivery of wire.
create function public.wire_report(p_kind text,p_from date,p_through date,p_buyer uuid default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare start_at timestamptz; end_at timestamptz; summary jsonb; events jsonb;
begin
  if public.my_role() is null then raise exception 'Staff access required'; end if;
  if p_through is null or not isfinite(p_through) or not isfinite(p_from) or p_from>p_through then
    raise exception 'Select a valid date range';
  end if;
  start_at:=coalesce(p_from::timestamp at time zone 'Asia/Karachi','-infinity'::timestamptz);
  end_at:=(p_through+1)::timestamp at time zone 'Asia/Karachi';
  if p_kind='orders' then
    with orders as (
      select d.id,d.number,d.occurred_at as at,d.status,coalesce(d.data->>'supplier',d.data->>'party') as buyer,
        d.data->>'buyer_ref' as buyer_ref,d.data->>'purity' as purity,(d.data->>'kg')::numeric as ordered,
        (select coalesce(sum((s.data->>'kg')::numeric),0) from public.document_links l
          join public.documents s on s.id=l.document_id and s.kind='sale' where l.source_id=d.id and s.occurred_at<end_at) as sent
      from public.documents d where d.kind='order' and d.occurred_at>=start_at and d.occurred_at<end_at
        and (p_buyer is null or p_buyer in (d.supplier_id,d.party_id))
    ), counted as (
      select *,case when status='closed' then 0 else greatest(ordered-sent,0) end as remaining from orders
    )
    select jsonb_build_object('ordered',coalesce(sum(ordered),0),'sent',coalesce(sum(sent),0),'remaining',coalesce(sum(remaining),0)),
      jsonb_agg(to_jsonb(counted) order by at,number) into summary,events from counted;
  elsif p_kind='sent' then
    with sent as (
      select d.id,d.number,d.occurred_at as at,d.kind,concat_ws(' · ',d.data->>'supplier',d.data->>'party') as buyer,
        d.data->>'source_number' as order_number,d.data->>'purity' as purity,d.data->>'reference' as vehicle,(d.data->>'kg')::numeric as kg
      from public.documents d where d.kind in ('wire','sale') and d.occurred_at>=start_at and d.occurred_at<end_at
        and (p_buyer is null or p_buyer in (d.supplier_id,d.party_id))
    )
    select jsonb_build_object('total',coalesce(sum(kg),0),'scrap',coalesce(sum(kg) filter(where kind='wire'),0),
      'direct',coalesce(sum(kg) filter(where kind='sale'),0),'fail',coalesce(sum(kg) filter(where purity='fail'),0),
      'pass',coalesce(sum(kg) filter(where purity='pass'),0),'special',coalesce(sum(kg) filter(where purity='special'),0)),
      jsonb_agg(to_jsonb(sent) order by at,number) into summary,events from sent;
  else raise exception 'Choose a valid wire report'; end if;
  return jsonb_build_object('kind',p_kind,'from',p_from,'through',p_through,'summary',summary,'rows',coalesce(events,'[]'::jsonb));
end
$$;
revoke all on function public.wire_report(text,date,date,uuid) from public,anon,service_role;
grant execute on function public.wire_report(text,date,date,uuid) to authenticated;

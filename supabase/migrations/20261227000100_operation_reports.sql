-- Validate handoff times inside the existing atomic command. The issue and
-- weighing documents are siblings, so also check the weighing for that batch.
create function custody_private.check_handoff() returns trigger
language plpgsql set search_path='' as $$
declare child public.documents; parent public.documents;
begin
  select * into strict child from public.documents where id=new.document_id;
  select * into strict parent from public.documents where id=new.source_id;
  if child.kind='issue' and parent.kind='batch' then
    select d.* into strict parent from public.document_links l
      join public.documents d on d.id=l.document_id and d.kind='weigh'
      where l.source_id=new.source_id;
  end if;
  if child.occurred_at<parent.occurred_at then
    raise exception 'Date and time cannot be before % (% PKT)', parent.number,
      to_char(parent.occurred_at at time zone 'Asia/Karachi','YYYY-MM-DD HH24:MI:SS');
  end if;
  return new;
end $$;
create trigger handoff_time before insert on public.document_links
  for each row execute function custody_private.check_handoff();

-- Operation dates, including corrected slip dates, determine the effective
-- period. Preserve the original posting timestamp and ID for audit purposes.
create or replace view public.running_ledger with (security_invoker=true) as
  select m.*,
    sum(kg) over(partition by account,case when account='mill_danda' then m.mill_id end
      order by d.occurred_at,m.id) as running_kg,
    sum(kg) over(partition by account,m.mill_id,lot_id order by d.occurred_at,m.id) as batch_kg,
    d.occurred_at
  from public.movements m join public.documents d on d.id=m.document_id;

create function public.operation_report(p_kind text, p_from date, p_through date,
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
      when 'godown' then array['scrap','furnace_scrap','melted_scrap','godown_danda','godown_sarya','finished_wire']::public.stock_account[]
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
      from unnest(array['scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya']::public.stock_account[]) a
      left join (public.movements m join public.documents d on d.id=m.document_id and d.occurred_at<end_at)
        on m.account=a group by a
    ), period as (
      select coalesce(sum(kg) filter(where account='scrap' and d.kind='slip'),0) as intake,
        coalesce(sum(kg) filter(where account='finished_wire'),0) as wire,
        coalesce(sum(kg) filter(where account='melting_loss'),0) as melting,
        coalesce(sum(kg) filter(where account='rolling_loss'),0) as rolling,
        coalesce(sum(kg) filter(where account='drawing_loss'),0) as drawing,
        (select sum(opening) from balances) as opening,(select sum(closing) from balances) as closing
      from public.movements m join public.documents d on d.id=m.document_id
      where d.occurred_at>=start_at and d.occurred_at<end_at
    )
    select to_jsonb(period)||jsonb_build_object('difference',opening+intake-closing-wire-melting-rolling-drawing),
      (select jsonb_agg(to_jsonb(balances) order by account) from balances)
      into summary,events from period;
  else raise exception 'Choose a valid operational report'; end if;
  return jsonb_build_object('kind',p_kind,'from',p_from,'through',p_through,
    'summary',summary,'rows',coalesce(events,'[]'::jsonb));
end $$;
revoke execute on function public.operation_report(text,date,date,text,uuid,uuid) from public,anon;
grant execute on function public.operation_report(text,date,date,text,uuid,uuid) to authenticated;

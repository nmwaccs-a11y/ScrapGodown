-- Keep register filters and report traceability aligned for multi-supplier batches.
create index movement_document_order on public.movements(document_id,id);
create or replace function public.search_documents(
  p_kind text default null, p_number text default null, p_supplier uuid default null,
  p_type uuid default null, p_mill uuid default null, p_status text default null,
  p_from timestamptz default null, p_until timestamptz default null, p_offset int default 0,
  p_posting text default null
) returns setof public.documents
language sql stable security invoker set search_path = '' as $$
  with recursive lineage(child,ancestor) as (
    select document_id,source_id from public.document_links
    where p_supplier is not null or p_type is not null or p_mill is not null
    union
    select x.child,l.source_id from lineage x join public.document_links l on l.document_id=x.ancestor
  )
  select d.* from public.documents d
  where (p_kind is null or d.kind::text=p_kind)
    and (p_number is null or position(lower(p_number) in lower(d.number))>0)
    and (p_status is null or d.status=p_status)
    and (p_from is null or d.occurred_at>=p_from) and (p_until is null or d.occurred_at<p_until)
    -- Both filters must describe the same source slip in a mixed batch.
    and ((p_supplier is null and p_type is null) or exists(
      select 1 from public.documents s where s.kind='slip'
        and (p_supplier is null or s.supplier_id=p_supplier)
        and (p_type is null or s.scrap_type_id=p_type)
        and (s.id=d.id or exists(select 1 from lineage x where x.child=d.id and x.ancestor=s.id))))
    and (p_mill is null or d.mill_id=p_mill or exists(
      select 1 from lineage x join public.documents a on a.id=x.child where x.ancestor=d.id and a.mill_id=p_mill)
      or (d.kind='weigh' and exists(
        select 1 from lineage x join public.documents b on b.id=x.ancestor where x.child=d.id and b.kind='batch' and b.mill_id=p_mill)))
    and p_posting is null
  order by d.created_at desc,d.number desc offset greatest(p_offset,0) limit 50
$$;
revoke execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) from public,anon;
grant execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) to authenticated;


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
      select d.id,d.occurred_at as at,d.number,b.number as batch,d.kind,b.id as batch_id,
        (select min(m.id) from public.movements m where m.document_id=d.id and m.account='mill_danda') as seq,
        coalesce(d.data->>'reference','') as vehicle,
        case when d.kind='issue' then (d.data->>'kg')::numeric else 0 end as danda,
        case when d.kind='sarya' then (d.data->>'net')::numeric else 0 end as sarya,
        case when d.kind='sarya' then (d.data->>'rolling_loss')::numeric else 0 end as wastage,
        case when d.kind='issue' then (d.data->>'expected_rolling_loss')::numeric end as expected,
        case when d.kind='issue' then (d.data->>'rolling_wastage_pct')::numeric end as wastage_pct
      from public.documents d join public.document_links l on l.document_id=d.id
      join public.documents b on b.id=l.source_id and b.kind='batch'
      where d.kind in ('issue','sarya') and d.mill_id=p_id and d.occurred_at<end_at
    ), running as (
      select *,sum(danda-sarya-wastage) over(partition by batch_id order by at,seq) as balance,
        sum(danda-sarya-wastage) over(order by at,seq) as mill_balance
      from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(danda-sarya-wastage) filter(where at<start_at),0),
      'danda',coalesce(sum(danda) filter(where at>=start_at),0),
      'sarya',coalesce(sum(sarya) filter(where at>=start_at),0),
      'wastage',coalesce(sum(wastage) filter(where at>=start_at),0),
      'closing',coalesce(sum(danda-sarya-wastage),0)),
    coalesce(jsonb_agg(to_jsonb(running)-'batch_id'-'seq' order by at,seq) filter(where at>=start_at),'[]')
    into summaries,events from running;
  elsif p_kind in ('supplier','party') then
    if p_kind='supplier' then select name into entity_name from public.suppliers where id=p_id;
    else select name into entity_name from public.parties where id=p_id; end if;
    if not found then raise exception 'Select a supplier or party'; end if;
    with slips as (
      select d.id,d.occurred_at as at,d.number,d.status,d.data
      from public.documents d
      where d.kind='slip' and d.occurred_at<end_at
        and ((p_kind='supplier' and d.supplier_id=p_id) or (p_kind='party' and d.party_id=p_id))
    ), batches as (
      select b.id,b.number,b.occurred_at as at,sum((s.data->>'net')::numeric) as contributed
      from slips s join public.document_links l on l.source_id=s.id
      join public.documents b on b.id=l.document_id and b.kind='batch' and b.occurred_at<end_at
      group by b.id,b.number,b.occurred_at
    ), downstream as (
      select d.id,d.occurred_at as at,d.number,b.number as batch,d.kind,d.data,b.contributed
      from batches b join public.document_links l on l.source_id=b.id
      join public.documents d on d.id=l.document_id and d.kind in ('weigh','issue','sarya')
      where d.occurred_at>=start_at and d.occurred_at<end_at
      union all
      select d.id,d.occurred_at,d.number,b.number,d.kind,d.data,b.contributed
      from batches b join public.document_links ret on ret.source_id=b.id
      join public.documents s on s.id=ret.document_id and s.kind='sarya'
      join public.document_links l on l.source_id=s.id
      join public.documents d on d.id=l.document_id and d.kind='draw'
      where d.occurred_at>=start_at and d.occurred_at<end_at
    ), activity as (
      select id,at,number,(select b.number from batches b join public.document_links link
        on link.document_id=b.id where link.source_id=slips.id) as batch,'slip' as kind,
        coalesce((data->>'net')::numeric,(data->>'gross')::numeric) as kg,
        case when status='pre_tare' then 'Gross, awaiting tare' else 'Measured net scrap' end as detail
      from slips where at>=start_at
      union all
      select id,at,number,number,'batch',contributed,'Scrap from this account' from batches where at>=start_at
      union all
      select id,at,number,batch,kind::text,
        case kind when 'weigh' then (data->>'actual_danda')::numeric when 'issue' then (data->>'kg')::numeric
          else (data->>'net')::numeric end,
        case kind when 'weigh' then 'Whole-batch Danda output' when 'issue' then 'Whole-batch Danda dispatched'
          when 'sarya' then 'Received Sarya for the batch' else 'Wire from the linked batch' end
      from downstream
    )
    select jsonb_build_object(
      'unloaded',coalesce((select sum((data->>'gross')::numeric) from slips where at>=start_at),0),
      'tared',coalesce((select sum((data->>'net')::numeric) from slips where at>=start_at),0),
      'charged',coalesce((select sum(contributed) from batches where at>=start_at),0),
      'melted',coalesce((select sum(contributed) from downstream where kind='weigh'),0)),
    coalesce((select jsonb_agg(to_jsonb(a)||jsonb_strip_nulls(jsonb_build_object(
      'scrap_type',d.data->>'scrap_type','gross',d.data->'gross','tare',d.data->'tare',
      'mill',coalesce(d.data->>'mill_name',b.data->>'mill_name'),
      'loss',coalesce(d.data->'rolling_loss',d.data->'drawing_loss',case when a.kind='weigh' then d.data->'actual_loss' end)))
      order by a.at,case a.kind when 'slip' then 1 when 'batch' then 2
      when 'weigh' then 3 when 'issue' then 4 when 'sarya' then 5 else 6 end,a.number) from activity a join public.documents d on d.id=a.id left join public.documents b on b.number=a.batch and a.kind in ('sarya','draw')),'[]')
    into summaries,events;
  else raise exception 'Choose a ledger type'; end if;
  return jsonb_build_object('kind',p_kind,'id',p_id,'name',entity_name,'from',p_from,'through',p_through,
    'rolling_wastage_pct',configured_pct,'summary',summaries,'rows',events);
end
$$;
revoke execute on function public.ledger_report(text,uuid,date,date) from public,anon;
grant execute on function public.ledger_report(text,uuid,date,date) to authenticated;


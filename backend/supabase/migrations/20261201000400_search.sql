create function public.search_documents(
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
    and (p_supplier is null or d.supplier_id=p_supplier or exists(
      select 1 from lineage x join public.documents a on a.id=x.ancestor where x.child=d.id and a.supplier_id=p_supplier))
    and (p_type is null or d.scrap_type_id=p_type or exists(
      select 1 from lineage x join public.documents a on a.id=x.ancestor where x.child=d.id and a.scrap_type_id=p_type))
    and (p_mill is null or d.mill_id=p_mill or exists(
      select 1 from lineage x join public.documents a on a.id=x.child where x.ancestor=d.id and a.mill_id=p_mill))
    and (p_posting is null or (public.my_role()='admin' and d.kind='slip' and
      ((p_posting='posted' and exists(select 1 from public.slip_postings where slip_id=d.id))
       or (p_posting='unposted' and d.status<>'pre_tare' and not exists(select 1 from public.slip_postings where slip_id=d.id))
       or (p_posting='untared' and d.status='pre_tare'))))
  order by d.created_at desc,d.number desc offset greatest(p_offset,0) limit 50
$$;
revoke execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) from public,anon;
grant execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) to authenticated;

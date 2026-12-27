-- Preserve historical financial rows privately and retire application access to posting.
drop view public.financial_journal, public.supplier_ledger, public.slip_posting_register, public.reconciliation;
alter publication supabase_realtime drop table public.slip_postings, public.journal_lines;
drop policy postings_read on public.slip_postings;
drop policy journal_read on public.journal_lines;
revoke all on public.slip_postings,public.journal_lines from public,anon,authenticated;
alter table public.slip_postings set schema custody_private;
alter table public.journal_lines set schema custody_private;
alter table public.mills add column rolling_wastage_pct numeric(6,3) not null default 0 check(rolling_wastage_pct between 0 and 100);
alter table public.documents add column party_id uuid references public.parties;
create index document_party on public.documents(party_id) where party_id is not null;

create or replace function public.can_read_document(k public.document_kind) returns boolean
language sql stable security definer set search_path='' as $$
  select public.my_role() is not null
$$;
alter policy mills_read on public.mills using(public.my_role() is not null);
alter policy parties_read on public.parties using(public.my_role() is not null);
alter policy links_read on public.document_links using(public.my_role() is not null);
alter policy movements_read on public.movements using(public.my_role() is not null);
alter policy audit_read on public.audit using(public.my_role() is not null and action<>'post_slip');
create or replace view public.untared_loads with (security_invoker=true) as
  select id,number,occurred_at,data->>'supplier' as supplier,(data->>'gross')::numeric as gross
  from public.documents where kind='slip' and status='pre_tare' and public.my_role() is not null;
create view public.reconciliation with (security_invoker=true) as
  with physical as (
    select
      coalesce(sum(kg) filter(where account='scrap' and entry in ('Final scrap','Finalized tare','Slip correction')),0) as intake_kg,
      coalesce(sum(kg) filter(where account in ('scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya')),0) as work_in_progress_kg,
      coalesce(sum(kg) filter(where account='finished_wire'),0) as finished_kg,
      coalesce(sum(kg) filter(where account='melting_loss'),0) as melting_loss_kg,
      coalesce(sum(kg) filter(where account='rolling_loss'),0) as rolling_loss_kg,
      coalesce(sum(kg) filter(where account='drawing_loss'),0) as drawing_loss_kg
    from public.movements
  )
  select physical.*,intake_kg-work_in_progress_kg-finished_kg-melting_loss_kg-rolling_loss_kg-drawing_loss_kg as difference_kg
  from physical where public.my_role() is not null;
revoke all on public.reconciliation from public,anon,authenticated;
grant select on public.reconciliation to authenticated;

create or replace function public.record_operation(p_key uuid, p_operation text, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  staff_row public.staff; prior custody_private.commands; d public.documents; linked public.documents;
  source_id uuid; item uuid; mill uuid; supplier uuid; scrap_type uuid; party uuid;
  source_ids uuid[]; photos text[]; photo text; supplier_name text; type_name text; party_name text; mill_name text;
  happened timestamptz; gross numeric; tare numeric; net numeric; amount numeric; total numeric;
  loss numeric; expected numeric; pct numeric; previous_net numeric;
  fields jsonb; items jsonb; answer jsonb; audit_details jsonb; note text;
begin
  if p_key is null or p_operation is null or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'Invalid command'; end if;
  if public.my_role() is null then raise exception 'Staff access required'; end if;
  -- One guard protects idempotency, allocation and the eligibility checks for stock movements.
  update custody_private.write_lock set revision=revision+1 where id;
  select * into staff_row from public.staff where id=auth.uid() and active;
  if not found then raise exception 'Staff access required'; end if;
  select * into prior from custody_private.commands where id=p_key;
  if found then
    if prior.actor<>staff_row.id or prior.operation<>p_operation or prior.body<>p_body then
      raise exception 'Request key is already in use';
    end if;
    return prior.result;
  end if;
  if not (case
    when p_operation in ('unload','finalize','charge','weigh','issue','return_sarya','draw','correct_slip','master') then true
    else false end) then raise exception 'Operation is unavailable for this role'; end if;

  source_id := nullif(p_body->>'source_id','')::uuid;
  happened := coalesce(nullif(p_body->>'occurred_at','')::timestamptz, now());
  if not isfinite(happened) then raise exception 'Invalid operation timestamp'; end if;
  answer := jsonb_build_object('id',p_key);
  audit_details := p_body;
  fields := jsonb_build_object('notes',left(coalesce(p_body->>'notes',''),1000));
  if p_operation in ('unload','weigh','return_sarya','draw') then
    select coalesce(array_agg(value),array[]::text[]) into photos from jsonb_array_elements_text(coalesce(p_body->'photos','[]'));
    if cardinality(photos)>4 or array_position(photos,null) is not null then raise exception 'Attach up to four photos'; end if;
    foreach photo in array photos loop
      if photo !~ ('^' || staff_row.id::text || '/' || p_key::text || '/[0-3]\.(jpg|png|webp)$') or not exists
        (select 1 from storage.objects where bucket_id='custody-evidence' and name=photo) then
        raise exception 'Evidence photo is unavailable';
      end if;
    end loop;
    fields := fields || jsonb_build_object('photos',photos);
  end if;

  case p_operation
  when 'unload','correct_slip' then
    if p_operation='correct_slip' then
      d := custody_private.source(source_id,'slip');
      if d.status<>'final' then
        raise exception 'Only a final slip still in the Godown can be corrected';
      end if;
      note := btrim(p_body->>'reason');
      if note is null or length(note) not between 5 and 1000 then raise exception 'Enter a reason of 5 to 1000 characters'; end if;
      if p_body->>'occurred_at' is null then happened:=d.occurred_at; end if;
    end if;
    supplier := (p_body->>'supplier_id')::uuid;
    scrap_type := (p_body->>'scrap_type_id')::uuid;
    select name into supplier_name from public.suppliers where id=supplier and (active or id=d.supplier_id);
    select name into type_name from public.scrap_types where id=scrap_type and (active or id=d.scrap_type_id);
    if supplier_name is null or type_name is null then raise exception 'Choose an active supplier and scrap type'; end if;
    party := nullif(p_body->>'party_id','')::uuid;
    if party is not null then
      select name into party_name from public.parties where id=party and (active or id=d.party_id);
      if party_name is null then raise exception 'Choose an active party'; end if;
      if party=d.party_id then party_name:=coalesce(d.data->>'party',party_name); end if;
    end if;
    fields:=fields || jsonb_build_object('party',party_name);
    gross := custody_private.weight(p_body->'gross','Gross');
    if p_body->>'tare' is not null or p_operation='correct_slip' then
      tare := custody_private.weight(p_body->'tare','Tare',true);
      if tare>=gross then raise exception 'Tare must be less than gross'; end if;
    elsif (p_body->'confirm_pre_tare') is distinct from 'true'::jsonb then
      raise exception 'Confirm saving a pre-tare slip';
    end if;
    net := gross-tare;
    fields := fields || jsonb_build_object('gross',gross,'tare',tare,'net',net,'supplier',supplier_name,'scrap_type',type_name);
    if p_operation='unload' then
      if tare is not null then fields:=fields || jsonb_build_object('finalized_at',now(),'finalized_by',staff_row.name,'finalized_by_id',staff_row.id); end if;
      perform custody_private.add_document(p_key,'slip',happened,staff_row,case when tare is null then 'pre_tare' else 'final' end,
        fields,null,supplier,scrap_type);
      update public.documents set party_id=party where id=p_key;
      if net is not null then perform custody_private.move(p_key,p_key,'scrap',net,null,'Final scrap'); end if;
      perform custody_private.sign_slip(p_key,staff_row);
    else
      if supplier=d.supplier_id then fields:=fields || jsonb_build_object('supplier',d.data->'supplier'); end if;
      if scrap_type=d.scrap_type_id then fields:=fields || jsonb_build_object('scrap_type',d.data->'scrap_type'); end if;
      fields := d.data || fields;
      previous_net := (d.data->>'net')::numeric;
      update public.documents set occurred_at=happened,supplier_id=supplier,scrap_type_id=scrap_type,party_id=party,data=fields where id=d.id;
      perform custody_private.move(d.id,d.id,'scrap',net-previous_net,null,'Slip correction');
      perform custody_private.sign_slip(d.id,staff_row);
      audit_details := jsonb_build_object('reason',note,'before',jsonb_build_object('occurred_at',d.occurred_at,'supplier_id',d.supplier_id,
        'scrap_type_id',d.scrap_type_id,'party_id',d.party_id,'values',d.data),'after',jsonb_build_object('occurred_at',happened,'supplier_id',supplier,
        'scrap_type_id',scrap_type,'party_id',party,'values',fields));
      answer := jsonb_build_object('id',d.id);
    end if;
  when 'finalize' then
    d := custody_private.source(source_id,'slip');
    if d.status<>'pre_tare' then raise exception 'Slip is already finalized'; end if;
    gross := (d.data->>'gross')::numeric;
    tare := custody_private.weight(p_body->'tare','Tare',true);
    if tare>=gross then raise exception 'Tare must be less than gross'; end if;
    net := gross-tare;
    update public.documents set status='final',data=data || jsonb_build_object('tare',tare,'net',net,
      'finalized_at',now(),'finalized_by',staff_row.name,'finalized_by_id',staff_row.id) where id=d.id;
    perform custody_private.move(d.id,d.id,'scrap',net,null,'Finalized tare');
    perform custody_private.sign_slip(d.id,staff_row);
    answer := jsonb_build_object('id',d.id);
  when 'charge' then
    select array_agg(value::uuid) into source_ids from jsonb_array_elements_text(p_body->'slip_ids');
    if source_ids is null or cardinality(source_ids)>100
      or cardinality(source_ids)<>(select count(distinct x) from unnest(source_ids) x) then
      raise exception 'Choose 1 to 100 distinct finalized slips';
    end if;
    total := 0; loss := 0; items := '[]'::jsonb;
    foreach item in array source_ids loop
      d := custody_private.source(item,'slip');
      net := custody_private.balance(d.id,'scrap');
      if d.status<>'final' or net<=0 then raise exception 'A selected slip is pending tare or already charged'; end if;
      select loss_pct into strict pct from public.scrap_types where id=d.scrap_type_id;
      total := total+net; loss := loss+net*pct/100;
      items := items || jsonb_build_array(jsonb_build_object('id',d.id,'number',d.number,'kg',net,'loss_pct',pct,
        'supplier_id',d.supplier_id,'scrap_type_id',d.scrap_type_id));
    end loop;
    perform custody_private.add_document(p_key,'batch',happened,staff_row,'melting',fields ||
      jsonb_build_object('items',items,'input_kg',total,'expected_loss',round(loss,3),'expected_danda',total-round(loss,3)));
    foreach item in array source_ids loop
      insert into public.document_links values(p_key,item);
      perform custody_private.move(p_key,item,'scrap',-custody_private.balance(item,'scrap'),null,'Charged to furnace');
      update public.documents set status='melting' where id=item;
    end loop;
    perform custody_private.move(p_key,p_key,'furnace_scrap',total,null,'Furnace charge');
  when 'weigh' then
    d := custody_private.source(source_id,'batch');
    if d.status<>'melting' then raise exception 'Batch must be charged and awaiting weighing'; end if;
    amount := custody_private.weight(p_body->'actual_danda','Actual Danda',true);
    total := (d.data->>'input_kg')::numeric;
    expected := (d.data->>'expected_danda')::numeric;
    if amount>total then raise exception 'Danda cannot exceed charged scrap'; end if;
    fields := fields || jsonb_build_object('actual_danda',amount,'actual_loss',total-amount,'yield_variance',amount-expected,'source_number',d.number);
    perform custody_private.add_document(p_key,'weigh',happened,staff_row,'weighed',fields);
    insert into public.document_links values(p_key,d.id);
    update public.documents set status=case when amount>0 then 'danda_ready' else 'melted_no_danda' end,
      data=data || (fields-'photos'-'notes'-'source_number') where id=d.id;
    update public.documents set status='melted' where id in (select l.source_id from public.document_links l where l.document_id=d.id);
    perform custody_private.move(p_key,d.id,'furnace_scrap',-total,null,'Melt completed');
    perform custody_private.move(p_key,d.id,'melted_scrap',total,null,'Scrap melted');
    perform custody_private.move(p_key,d.id,'godown_danda',amount,null,'Weighed Danda');
    perform custody_private.move(p_key,d.id,'melting_loss',total-amount,null,'Melting loss');
  when 'issue' then
    d := custody_private.source(source_id,'batch');
    if d.status<>'danda_ready' then raise exception 'Only a weighed Danda-ready batch can be dispatched'; end if;
    mill := (p_body->>'mill_id')::uuid;
    select name,rolling_wastage_pct into mill_name,pct from public.mills where id=mill and active;
    if not found then raise exception 'Choose an active mill'; end if;
    note := btrim(p_body->>'reference');
    if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
    amount := custody_private.balance(d.id,'godown_danda');
    if amount<=0 then raise exception 'No weighed Danda is available'; end if;
    perform custody_private.add_document(p_key,'issue',happened,staff_row,'sent_to_mill',fields ||
      jsonb_build_object('kg',amount,'reference',note,'source_number',d.number,'mill_name',mill_name,
        'rolling_wastage_pct',pct,'expected_rolling_loss',round(amount*pct/100,3)),mill);
    insert into public.document_links values(p_key,d.id);
    update public.documents set status='sent_to_mill',mill_id=mill,data=data || jsonb_build_object('mill_name',mill_name,
      'rolling_wastage_pct',pct,'expected_rolling_loss',round(amount*pct/100,3)) where id=d.id;
    perform custody_private.move(p_key,d.id,'godown_danda',-amount,null,'Danda dispatched');
    perform custody_private.move(p_key,d.id,'mill_danda',amount,mill,'Danda dispatched');
  when 'return_sarya' then
    d := custody_private.source(source_id,'batch');
    if d.status not in ('sent_to_mill','partial_return') then raise exception 'Select a dispatched batch with outstanding Danda'; end if;
    gross := custody_private.weight(p_body->'gross','Gross',true);
    tare := custody_private.weight(p_body->'tare','Tare',true);
    loss := custody_private.weight(coalesce(p_body->'rolling_loss','0'),'Rolling loss',true);
    net := gross-tare;
    if net<0 or net+loss<=0 then raise exception 'Enter received Sarya or accounted rolling loss'; end if;
    note := btrim(p_body->>'reference');
    if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
    amount := custody_private.balance(d.id,'mill_danda');
    if net+loss>amount then raise exception 'Sarya and rolling loss exceed outstanding Danda on this batch'; end if;
    select x.* into strict linked from public.documents x join public.document_links l on x.id=l.document_id
      where l.source_id=d.id and x.kind='issue';
    if happened<linked.occurred_at then raise exception 'Sarya return cannot be dated before dispatch'; end if;
    perform custody_private.add_document(p_key,'sarya',happened,staff_row,'returned',fields ||
      jsonb_build_object('gross',gross,'tare',tare,'net',net,'rolling_loss',loss,'reference',note,'source_number',d.number),d.mill_id);
    insert into public.document_links values(p_key,d.id),(p_key,linked.id);
    perform custody_private.move(p_key,d.id,'mill_danda',-net,d.mill_id,'Net Sarya returned');
    perform custody_private.move(p_key,d.id,'mill_danda',-loss,d.mill_id,'Rolling loss accounted');
    perform custody_private.move(p_key,p_key,'godown_sarya',net,null,'Sarya available');
    perform custody_private.move(p_key,d.id,'rolling_loss',loss,d.mill_id,'Rolling loss');
    update public.documents set status=case when amount=net+loss then 'returned' else 'partial_return' end where id=d.id;
  when 'draw' then
    d := custody_private.source(source_id,'sarya');
    amount := custody_private.weight(p_body->'input_kg','Sarya used');
    net := custody_private.weight(p_body->'net','Wire No. 8 output');
    total := custody_private.balance(d.id,'godown_sarya');
    if amount>total then raise exception 'Insufficient returned Sarya stock'; end if;
    if net>amount then raise exception 'Wire cannot exceed Sarya used'; end if;
    perform custody_private.add_document(p_key,'draw',happened,staff_row,'finished',fields ||
      jsonb_build_object('input_kg',amount,'net',net,'drawing_loss',amount-net,'source_number',d.number),d.mill_id);
    insert into public.document_links values(p_key,d.id);
    perform custody_private.move(p_key,d.id,'godown_sarya',-amount,null,'Sarya drawn');
    perform custody_private.move(p_key,p_key,'finished_wire',net,null,'Wire No. 8 produced');
    perform custody_private.move(p_key,p_key,'drawing_loss',amount-net,null,'Drawing loss');
    if amount=total then update public.documents set status='used' where id=d.id; end if;
  when 'master' then
    if staff_row.role='unloader' then
      if coalesce(p_body->>'table','') not in ('suppliers','parties','mills') or source_id is null
        or p_body ? 'rolling_wastage_pct' or p_body ? 'loss_pct' then
        raise exception 'Only Admin can create master records or change wastage settings';
      end if;
      case p_body->>'table'
        when 'suppliers' then perform 1 from public.suppliers where id=source_id;
        when 'parties' then perform 1 from public.parties where id=source_id;
        when 'mills' then perform 1 from public.mills where id=source_id;
      end case;
      if not found then raise exception 'Only Admin can create master records'; end if;
    end if;
    item := coalesce(source_id,p_key);
    note := btrim(p_body->>'name');
    if note is null or length(note) not between 1 and 120 then raise exception 'Enter a name of up to 120 characters'; end if;
    if jsonb_typeof(p_body->'active') is distinct from 'boolean' then raise exception 'Choose active or inactive'; end if;
    case p_body->>'table'
      when 'suppliers' then insert into public.suppliers values(item,note,(p_body->>'active')::boolean)
        on conflict(id) do update set name=excluded.name,active=excluded.active;
      when 'parties' then insert into public.parties values(item,note,(p_body->>'active')::boolean)
        on conflict(id) do update set name=excluded.name,active=excluded.active;
      when 'mills' then
        if p_body ? 'rolling_wastage_pct' then
          pct:=custody_private.weight(p_body->'rolling_wastage_pct','Expected rolling wastage percentage',true);
        elsif source_id is not null then
          select rolling_wastage_pct into pct from public.mills where id=source_id;
        end if;
        insert into public.mills(id,name,active,rolling_wastage_pct) values(item,note,(p_body->>'active')::boolean,coalesce(pct,0))
          on conflict(id) do update set name=excluded.name,active=excluded.active,rolling_wastage_pct=excluded.rolling_wastage_pct;
      when 'scrap_types' then
        pct := custody_private.weight(p_body->'loss_pct','Default loss percentage',true);
        insert into public.scrap_types(id,name,loss_pct,active,description)
          values(item,note,pct,(p_body->>'active')::boolean,coalesce(p_body->>'description',''))
          on conflict(id) do update set name=excluded.name,loss_pct=excluded.loss_pct,active=excluded.active,description=excluded.description;
      when 'staff' then
        if source_id is null then raise exception 'An invited Auth user is required'; end if;
        if source_id=staff_row.id and ((p_body->>'role') is distinct from 'admin' or not (p_body->>'active')::boolean) then
          raise exception 'Ask another admin to change your own access';
        end if;
        insert into public.staff(id,name,role,active) values(item,note,(p_body->>'role')::public.staff_role,(p_body->>'active')::boolean)
          on conflict(id) do update set name=excluded.name,role=excluded.role,active=excluded.active;
      else raise exception 'Invalid master data type';
    end case;
    answer := jsonb_build_object('id',item);
  end case;

  if p_operation<>'master' then
    select * into strict d from public.documents where id=(answer->>'id')::uuid;
    answer := answer || jsonb_build_object('number',d.number,'status',d.status);
  end if;
  insert into public.audit(actor,action,target_id,details)
    values(staff_row.id,p_operation,(answer->>'id')::uuid,audit_details || jsonb_build_object('actor_name',staff_row.name));
  insert into custody_private.commands values(p_key,staff_row.id,p_operation,p_body,answer);
  return answer;
end
$$;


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
    and (p_supplier is null or d.supplier_id=p_supplier or exists(
      select 1 from lineage x join public.documents a on a.id=x.ancestor where x.child=d.id and a.supplier_id=p_supplier))
    and (p_type is null or d.scrap_type_id=p_type or exists(
      select 1 from lineage x join public.documents a on a.id=x.ancestor where x.child=d.id and a.scrap_type_id=p_type))
    and (p_mill is null or d.mill_id=p_mill or exists(
      select 1 from lineage x join public.documents a on a.id=x.child where x.ancestor=d.id and a.mill_id=p_mill))
    and p_posting is null
  order by d.created_at desc,d.number desc offset greatest(p_offset,0) limit 50
$$;
revoke execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) from public,anon;
grant execute on function public.search_documents(text,text,uuid,uuid,uuid,text,timestamptz,timestamptz,int,text) to authenticated;


create function public.ledger_report(p_kind text,p_id uuid,p_from date,p_through date)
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
      select *,sum(danda-sarya-wastage) over(partition by batch_id order by at,kind,number) as balance
      from base
    )
    select jsonb_build_object(
      'opening',coalesce(sum(danda-sarya-wastage) filter(where at<start_at),0),
      'danda',coalesce(sum(danda) filter(where at>=start_at),0),
      'sarya',coalesce(sum(sarya) filter(where at>=start_at),0),
      'wastage',coalesce(sum(wastage) filter(where at>=start_at),0),
      'closing',coalesce(sum(danda-sarya-wastage),0)),
    coalesce(jsonb_agg(to_jsonb(running)-'batch_id' order by at,kind,number) filter(where at>=start_at),'[]')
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
      select id,at,number,null::text as batch,'slip' as kind,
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
    coalesce((select jsonb_agg(to_jsonb(activity) order by at,case kind when 'slip' then 1 when 'batch' then 2
      when 'weigh' then 3 when 'issue' then 4 when 'sarya' then 5 else 6 end,number) from activity),'[]')
    into summaries,events;
  else raise exception 'Choose a ledger type'; end if;
  return jsonb_build_object('kind',p_kind,'id',p_id,'name',entity_name,'from',p_from,'through',p_through,
    'rolling_wastage_pct',configured_pct,'summary',summaries,'rows',events);
end
$$;
revoke execute on function public.ledger_report(text,uuid,date,date) from public,anon;
grant execute on function public.ledger_report(text,uuid,date,date) to authenticated;


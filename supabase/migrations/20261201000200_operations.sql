create table custody_private.write_lock (id boolean primary key check(id), revision bigint not null);
insert into custody_private.write_lock values (true,0);

create function public.record_operation(p_key uuid, p_operation text, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  staff_row public.staff; prior custody_private.commands; d public.documents; linked public.documents;
  source_id uuid; item uuid; mill uuid; supplier uuid; scrap_type uuid;
  source_ids uuid[]; photos text[]; photo text; supplier_name text; type_name text;
  happened timestamptz; gross numeric; tare numeric; net numeric; amount numeric; total numeric;
  loss numeric; expected numeric; pct numeric; rate numeric; previous_net numeric;
  fields jsonb; items jsonb; answer jsonb; audit_details jsonb; note text; journal text;
begin
  if p_key is null or p_operation is null or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'Invalid command'; end if;
  if public.my_role() is null then raise exception 'Staff access required'; end if;
  -- One guard protects idempotency, allocation and the eligibility checks shared by corrections and posting.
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
    when p_operation in ('unload','finalize') then staff_row.role='unloader'
    when p_operation in ('charge','weigh','issue','return_sarya','draw','correct_slip','post_slip','master') then staff_row.role='admin'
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
      if d.status<>'final' or exists(select 1 from public.slip_postings where slip_id=d.id) then
        raise exception 'Only an unposted final slip still in the Godown can be corrected';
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
      if net is not null then perform custody_private.move(p_key,p_key,'scrap',net,null,'Final scrap'); end if;
      perform custody_private.sign_slip(p_key,staff_row);
    else
      if supplier=d.supplier_id then fields:=fields || jsonb_build_object('supplier',d.data->'supplier'); end if;
      if scrap_type=d.scrap_type_id then fields:=fields || jsonb_build_object('scrap_type',d.data->'scrap_type'); end if;
      fields := d.data || fields;
      previous_net := (d.data->>'net')::numeric;
      update public.documents set occurred_at=happened,supplier_id=supplier,scrap_type_id=scrap_type,data=fields where id=d.id;
      perform custody_private.move(d.id,d.id,'scrap',net-previous_net,null,'Slip correction');
      perform custody_private.sign_slip(d.id,staff_row);
      audit_details := jsonb_build_object('reason',note,'before',jsonb_build_object('occurred_at',d.occurred_at,'supplier_id',d.supplier_id,
        'scrap_type_id',d.scrap_type_id,'values',d.data),'after',jsonb_build_object('occurred_at',happened,'supplier_id',supplier,
        'scrap_type_id',scrap_type,'values',fields));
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
    if not exists(select 1 from public.mills where id=mill and active) then raise exception 'Choose an active mill'; end if;
    note := btrim(p_body->>'reference');
    if note is null or length(note) not between 1 and 120 then raise exception 'Enter a vehicle number'; end if;
    amount := custody_private.balance(d.id,'godown_danda');
    if amount<=0 then raise exception 'No weighed Danda is available'; end if;
    perform custody_private.add_document(p_key,'issue',happened,staff_row,'sent_to_mill',fields ||
      jsonb_build_object('kg',amount,'reference',note,'source_number',d.number),mill);
    insert into public.document_links values(p_key,d.id);
    update public.documents set status='sent_to_mill',mill_id=mill where id=d.id;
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
  when 'post_slip' then
    d := custody_private.source(source_id,'slip');
    if d.status not in ('final','melting','melted') then raise exception 'Finalize tare before posting'; end if;
    if exists(select 1 from public.slip_postings where slip_id=d.id) then raise exception 'Slip is already posted'; end if;
    note := p_body->>'rate_pkr';
    if note is null or note !~ '^[0-9]{1,12}(\.[0-9]{1,2})?$' then
      raise exception 'Enter a positive PKR/kg rate to two decimal places';
    end if;
    rate := note::numeric;
    if rate<=0 then raise exception 'Rate must be positive'; end if;
    net := (d.data->>'net')::numeric;
    amount := round(net*rate,2);
    if amount<=0 then raise exception 'Posting must round to at least PKR 0.01'; end if;
    journal := custody_private.next_number('JRN');
    insert into public.slip_postings(id,slip_id,journal_number,supplier_id,supplier_name,net_kg,rate_pkr,amount_pkr,posted_by,posted_by_name)
      values(p_key,d.id,journal,d.supplier_id,d.data->>'supplier',net,rate,amount,staff_row.id,staff_row.name);
    insert into public.journal_lines values (p_key,1,'Scrap/Toll Inventory',amount,0),(p_key,2,'Supplier payable',0,amount);
    answer := jsonb_build_object('id',d.id,'number',journal);
    audit_details := jsonb_build_object('journal_number',journal,'net_kg',net,'rate_pkr',rate,'amount_pkr',amount,
      'supplier_id',d.supplier_id,'physical_status',d.status);
  when 'master' then
    item := coalesce(source_id,p_key);
    note := btrim(p_body->>'name');
    if note is null or length(note) not between 1 and 120 then raise exception 'Enter a name of up to 120 characters'; end if;
    if jsonb_typeof(p_body->'active') is distinct from 'boolean' then raise exception 'Choose active or inactive'; end if;
    case p_body->>'table'
      when 'suppliers' then insert into public.suppliers values(item,note,(p_body->>'active')::boolean)
        on conflict(id) do update set name=excluded.name,active=excluded.active;
      when 'parties' then insert into public.parties values(item,note,(p_body->>'active')::boolean)
        on conflict(id) do update set name=excluded.name,active=excluded.active;
      when 'mills' then insert into public.mills values(item,note,(p_body->>'active')::boolean)
        on conflict(id) do update set name=excluded.name,active=excluded.active;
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

  if p_operation not in ('master','post_slip') then
    select * into strict d from public.documents where id=(answer->>'id')::uuid;
    answer := answer || jsonb_build_object('number',d.number,'status',d.status);
  end if;
  insert into public.audit(actor,action,target_id,details)
    values(staff_row.id,p_operation,(answer->>'id')::uuid,audit_details || jsonb_build_object('actor_name',staff_row.name));
  insert into custody_private.commands values(p_key,staff_row.id,p_operation,p_body,answer);
  return answer;
end
$$;

create view public.lot_balances with (security_invoker=true) as
  select lot_id,mill_id,account,sum(kg)::numeric(24,3) as kg from public.movements group by lot_id,mill_id,account;
create view public.stock_totals with (security_invoker=true) as
  select mill_id,account,sum(kg)::numeric(24,3) as kg from public.movements group by mill_id,account;
create view public.running_ledger with (security_invoker=true) as
  select m.*,sum(kg) over(partition by mill_id,account order by id) as running_kg,
    sum(kg) over(partition by mill_id,account,lot_id order by id) as batch_kg
  from public.movements m;
create view public.untared_loads with (security_invoker=true) as
  select id,number,occurred_at,data->>'supplier' as supplier,(data->>'gross')::numeric as gross
  from public.documents where kind='slip' and status='pre_tare' and public.my_role()='admin';
create view public.slip_posting_register with (security_invoker=true) as
  select id,slip_id,journal_number,supplier_id,supplier_name,net_kg,rate_pkr::text,amount_pkr::text,posted_by_name,posted_at
  from public.slip_postings;
create view public.supplier_ledger with (security_invoker=true) as
  select p.*,d.number as slip_number,
    (sum(j.credit_pkr-j.debit_pkr) over(partition by p.supplier_id order by p.posted_at,p.journal_number))::text as balance_pkr
  from public.slip_posting_register p join public.journal_lines j on j.posting_id=p.id and line_no=2
  join public.documents d on d.id=p.slip_id;
create view public.financial_journal with (security_invoker=true) as
  select j.posting_id,j.line_no,j.account,j.debit_pkr::text,j.credit_pkr::text,
    p.journal_number,p.slip_id,d.number as slip_number,p.supplier_id,p.supplier_name,p.net_kg,p.rate_pkr,p.posted_by_name,p.posted_at
    from public.journal_lines j join public.slip_posting_register p on p.id=j.posting_id
    join public.documents d on d.id=p.slip_id;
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
  ), financial as (
    select coalesce(sum(debit_pkr),0) as debits,coalesce(sum(credit_pkr),0) as credits from public.journal_lines
  )
  select physical.*,intake_kg-work_in_progress_kg-finished_kg-melting_loss_kg-rolling_loss_kg-drawing_loss_kg as difference_kg,
    debits::text as debits_pkr,credits::text as credits_pkr,(debits-credits)::text as journal_difference_pkr
  from physical cross join financial where public.my_role()='admin';

revoke all on public.lot_balances,public.stock_totals,public.running_ledger,public.untared_loads,public.slip_posting_register,
  public.supplier_ledger,public.financial_journal,public.reconciliation from public,anon,authenticated;
grant select on public.lot_balances,public.stock_totals,public.running_ledger,public.untared_loads,public.slip_posting_register,
  public.supplier_ledger,public.financial_journal,public.reconciliation to authenticated;
revoke execute on function public.my_role(),public.can_read_document(public.document_kind),
  public.verify_slip(uuid,integer,text),public.record_operation(uuid,text,jsonb) from public,anon;
grant execute on function public.my_role(),public.can_read_document(public.document_kind),
  public.verify_slip(uuid,integer,text),public.record_operation(uuid,text,jsonb) to authenticated;


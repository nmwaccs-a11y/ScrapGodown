-- Privileged code moves out of the API-exposed schema. PostgREST serves only
-- "public", where every function now runs with the caller's own rights.
--   custody_api      callable by signed-in staff through the public wrappers
--   custody_private  never reachable by an API role
create schema custody_api;
revoke all on schema custody_api from public,anon,authenticated,service_role;
grant usage on schema custody_api to authenticated;

-- A role is valid only while the staff record is active and the login session
-- still exists, so sign-out and deactivation take effect before token expiry.
create function custody_api.staff_role() returns public.staff_role
language sql stable security definer set search_path='' as $$
  select s.role from public.staff s
  where s.id=(select auth.uid()) and s.active and exists(
    select 1 from auth.sessions login
    where login.id=nullif(auth.jwt()->>'session_id','')::uuid and login.user_id=s.id
      and (login.not_after is null or login.not_after>now()))
$$;
create or replace function public.my_role() returns public.staff_role
language sql stable security invoker set search_path='' as $$
  select custody_api.staff_role()
$$;

-- The scalar subquery evaluates the role once per statement, not once per row.
alter policy suppliers_read on public.suppliers using((select custody_api.staff_role()) is not null);
alter policy types_read on public.scrap_types using((select custody_api.staff_role()) is not null);
alter policy mills_read on public.mills using((select custody_api.staff_role()) is not null);
alter policy parties_read on public.parties using((select custody_api.staff_role()) is not null);
alter policy documents_read on public.documents using((select custody_api.staff_role()) is not null);
alter policy links_read on public.document_links using((select custody_api.staff_role()) is not null);
alter policy movements_read on public.movements using((select custody_api.staff_role()) is not null);
alter policy versions_read on public.slip_versions using((select custody_api.staff_role()) is not null);
alter policy staff_read on public.staff
  using(id=(select auth.uid()) or (select custody_api.staff_role())='admin');
-- Unloaders cannot read staff profiles, so hide access changes from them here too.
alter policy audit_read on public.audit using(action<>'post_slip' and (
  (select custody_api.staff_role())='admin'
  or ((select custody_api.staff_role()) is not null and details->>'table' is distinct from 'staff')));

-- Uploads stay in the caller's folder, use canonical names and have a daily cap.
create function custody_api.may_upload_evidence(p_name text) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce(custody_api.staff_role() is not null
    and p_name ~ ('^'||auth.uid()::text||'/[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}/[0-3]\.(jpg|png|webp)$')
    and (select count(*) from storage.objects o where o.bucket_id='custody-evidence'
      and starts_with(o.name,auth.uid()::text||'/') and o.created_at>now()-interval '1 day')<500,false)
$$;
drop policy evidence_upload on storage.objects;
drop policy evidence_read on storage.objects;
create policy evidence_upload on storage.objects for insert to authenticated with check(
  bucket_id='custody-evidence' and custody_api.may_upload_evidence(name));
create policy evidence_read on storage.objects for select to authenticated using(
  bucket_id='custody-evidence' and (select custody_api.staff_role()) is not null and (
    (storage.foldername(name))[1]=(select auth.uid())::text
    or exists(select 1 from public.documents d where d.data->'photos' ? objects.name)));

drop function public.verify_slip(uuid,integer,text);
create function custody_api.verify_slip(p_id uuid,p_version integer,p_seal text) returns text
language plpgsql stable security definer set search_path='' as $$
declare authentic boolean; current_version integer;
begin
  if custody_api.staff_role() is null then raise exception 'Slip access denied'; end if;
  select s.seal=upper(p_seal) and x.mac=extensions.hmac(convert_to(s.payload::text,'UTF8'),k.secret,'sha256')
    into authentic from public.slip_versions s
    join custody_private.slip_signatures x on (x.slip_id,x.version)=(s.slip_id,s.version)
    join custody_private.signing_keys k on k.id=x.key_id
    where s.slip_id=p_id and s.version=p_version;
  if authentic is distinct from true then return 'invalid'; end if;
  select max(version) into current_version from public.slip_versions where slip_id=p_id;
  return case when current_version<>p_version then 'superseded' else 'verified' end;
end
$$;
create function public.verify_slip(p_id uuid,p_version integer,p_seal text) returns text
language sql stable security invoker set search_path='' as $$
  select custody_api.verify_slip(p_id,p_version,p_seal)
$$;
drop function public.can_read_document(public.document_kind);

-- The workflow itself is unchanged. Validate the envelope before it runs.
alter function public.record_operation(uuid,text,jsonb) set schema custody_private;
alter function custody_private.record_operation(uuid,text,jsonb) rename to apply_operation;
create function custody_api.record_operation(p_key uuid,p_operation text,p_body jsonb) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare allowed text[]; photos jsonb; happened timestamptz;
begin
  if custody_api.staff_role() is null then raise exception 'Staff access required'; end if;
  if p_key is null or p_operation is null or jsonb_typeof(p_body) is distinct from 'object' then raise exception 'Invalid command'; end if;
  if octet_length(p_body::text)>32768 then raise exception 'This record is too large'; end if;
  allowed:=case p_operation
    when 'unload' then array['occurred_at','notes','supplier_id','scrap_type_id','party_id','gross','tare','confirm_pre_tare','photos']
    when 'correct_slip' then array['occurred_at','notes','supplier_id','scrap_type_id','party_id','gross','tare','source_id','reason']
    when 'finalize' then array['source_id','tare']
    when 'charge' then array['occurred_at','notes','slip_ids']
    when 'weigh' then array['occurred_at','notes','source_id','actual_danda','photos']
    when 'issue' then array['occurred_at','notes','source_id','mill_id','reference']
    when 'return_sarya' then array['occurred_at','notes','source_id','gross','tare','rolling_loss','reference','photos']
    when 'draw' then array['occurred_at','notes','source_id','input_kg','net','photos']
    when 'master' then array['source_id','table','name','active','loss_pct','rolling_wastage_pct','role','description']
  end;
  if allowed is null then raise exception 'Operation is unavailable for this role'; end if;
  if exists(select 1 from jsonb_object_keys(p_body) field where field<>all(allowed)) then
    raise exception 'This record contains an unexpected field';
  end if;
  if exists(select 1 from jsonb_each(p_body) entry where entry.key not in ('photos','slip_ids')
    and jsonb_typeof(entry.value) in ('object','array')) then raise exception 'This record contains an invalid value'; end if;
  photos:=p_body->'photos';
  if photos is not null and (jsonb_typeof(photos)<>'array'
    or jsonb_array_length(photos)<>(select count(distinct photo) from jsonb_array_elements(photos) photo)) then
    raise exception 'Attach each photo once';
  end if;
  -- One hour allows for device clock drift without admitting future stock.
  happened:=nullif(p_body->>'occurred_at','')::timestamptz;
  if happened>now()+interval '1 hour' or happened<'2000-01-01'::timestamptz then
    raise exception 'Date and time cannot be in the future or before 2000';
  end if;
  begin
    return custody_private.apply_operation(p_key,p_operation,p_body);
  exception when unique_violation then
    if p_operation='master' then raise exception 'That name is already in use'; end if;
    raise;
  end;
end
$$;
create function public.record_operation(p_key uuid,p_operation text,p_body jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select custody_api.record_operation(p_key,p_operation,p_body)
$$;

revoke all on function custody_private.apply_operation(uuid,text,jsonb) from public,anon,authenticated,service_role;
revoke all on all functions in schema custody_api from public,anon,service_role;
grant execute on all functions in schema custody_api to authenticated;
revoke all on function public.my_role(),public.verify_slip(uuid,integer,text),public.record_operation(uuid,text,jsonb)
  from public,anon,service_role;
grant execute on function public.my_role(),public.verify_slip(uuid,integer,text),public.record_operation(uuid,text,jsonb)
  to authenticated;

-- Accounts exist by invitation only. This holds even if public sign-up is
-- switched on in the Auth settings, so nobody can pre-register a staff email.
create table custody_private.staff_invites (
  id uuid primary key default gen_random_uuid(),
  email text not null check(email=lower(btrim(email)) and length(email) between 3 and 254),
  invited_by uuid references auth.users(id), created_at timestamptz not null default now(),
  expires_at timestamptz not null, used_at timestamptz, auth_user_id uuid
);
create index staff_invites_pending on custody_private.staff_invites(email) where used_at is null;
create index staff_invites_sender on custody_private.staff_invites(invited_by,created_at);

create function custody_private.require_invitation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update custody_private.staff_invites set used_at=now(),auth_user_id=new.id
    where email=lower(btrim(new.email)) and used_at is null and expires_at>now();
  if not found then raise exception 'Accounts are created by invitation only' using errcode='insufficient_privilege'; end if;
  return new;
end
$$;
create trigger custody_invited_accounts before insert on auth.users
  for each row execute function custody_private.require_invitation();

-- Called by the invite-staff Edge Function with the Admin's own token. Returns
-- an existing account, or opens a ten-minute window to create one.
drop function public.find_staff_auth_user(text);
create function custody_api.begin_staff_invite(p_email text) returns uuid
language plpgsql security definer set search_path='' as $$
declare address text:=lower(btrim(p_email)); account uuid; trusted boolean; invite uuid;
begin
  if custody_api.staff_role() is distinct from 'admin'::public.staff_role then raise exception 'Admin access required'; end if;
  if address is null or length(address)>254 or address !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Enter a valid email address';
  end if;
  perform 1 from custody_private.write_lock where id for update;
  select id,email_confirmed_at is not null or invited_at is not null into account,trusted
    from auth.users where lower(email)=address limit 1;
  if account is not null then
    if not trusted then
      raise exception 'An unverified account already uses this address. Remove it in Supabase Auth, then invite again.';
    end if;
    return account;
  end if;
  if (select count(*) from custody_private.staff_invites
    where invited_by=auth.uid() and created_at>now()-interval '1 hour')>=20 then
    raise exception 'Too many invitations. Try again in an hour.';
  end if;
  insert into custody_private.staff_invites(email,invited_by,expires_at)
    values(address,auth.uid(),now()+interval '10 minutes') returning id into invite;
  insert into public.audit(actor,action,target_id,details)
    select s.id,'invite_staff',invite,jsonb_build_object('table','staff','email',address,'actor_name',s.name)
    from public.staff s where s.id=auth.uid();
  return null;
end
$$;
create function public.begin_staff_invite(p_email text) returns uuid
language sql volatile security invoker set search_path='' as $$
  select custody_api.begin_staff_invite(p_email)
$$;
revoke all on function custody_api.begin_staff_invite(text),public.begin_staff_invite(text) from public,anon,service_role;
grant execute on function custody_api.begin_staff_invite(text),public.begin_staff_invite(text) to authenticated;

-- First Admin, from the SQL editor only: allow the email, create the account in
-- Supabase Auth, then grant. Both steps stop working once an Admin exists.
create function custody_private.allow_first_admin(p_email text) returns void
language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.staff where role='admin' and active) then raise exception 'An Admin already exists'; end if;
  insert into custody_private.staff_invites(email,expires_at) values(lower(btrim(p_email)),now()+interval '1 hour');
end
$$;
create function custody_private.grant_first_admin(p_email text,p_name text) returns uuid
language plpgsql set search_path='' as $$
declare account uuid;
begin
  if exists(select 1 from public.staff where role='admin' and active) then raise exception 'An Admin already exists'; end if;
  select id into account from auth.users where lower(email)=lower(btrim(p_email))
    and (email_confirmed_at is not null or invited_at is not null);
  if not found then raise exception 'Create and confirm this account in Supabase Auth first'; end if;
  insert into public.staff(id,name,role,active) values(account,btrim(p_name),'admin',true);
  insert into public.audit(action,target_id,details)
    values('first_admin',account,jsonb_build_object('table','staff','name',btrim(p_name),'actor_name','Project owner'));
  return account;
end
$$;
revoke all on function custody_private.allow_first_admin(text),custody_private.grant_first_admin(text,text),
  custody_private.require_invitation() from public,anon,authenticated,service_role;

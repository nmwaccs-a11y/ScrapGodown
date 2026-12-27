create function public.find_staff_auth_user(p_email text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare result uuid;
begin
  if public.my_role() is distinct from 'admin'::public.staff_role then raise exception 'Admin access required'; end if;
  select id into result from auth.users where lower(email)=lower(btrim(p_email)) limit 1;
  return result;
end
$$;
revoke execute on function public.find_staff_auth_user(text) from public,anon;
grant execute on function public.find_staff_auth_user(text) to authenticated;

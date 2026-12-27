-- Posted history is append-only for every role, including a leaked service key.
create function custody_private.reject_change() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception '% records are permanent',tg_table_name using errcode='insufficient_privilege';
end
$$;
do $$
declare t text;
begin
  foreach t in array array['public.audit','public.movements','public.slip_versions','public.document_links',
    'custody_private.commands','custody_private.slip_signatures','custody_private.signing_keys',
    'custody_private.slip_postings','custody_private.journal_lines'] loop
    execute format('create trigger permanent_rows before update or delete on %s for each row execute function custody_private.reject_change()',t);
    execute format('create trigger permanent_table before truncate on %s for each statement execute function custody_private.reject_change()',t);
  end loop;
end
$$;
-- Documents advance through statuses, but their identity and author never change.
create function custody_private.guard_document() returns trigger
language plpgsql set search_path='' as $$
begin
  if (new.id,new.number,new.kind,new.actor,new.actor_name,new.created_at)
    is distinct from (old.id,old.number,old.kind,old.actor,old.actor_name,old.created_at) then
    raise exception 'A document cannot change its identity' using errcode='insufficient_privilege';
  end if;
  return new;
end
$$;
create trigger permanent_identity before update on public.documents
  for each row execute function custody_private.guard_document();
create trigger permanent_rows before delete on public.documents
  for each row execute function custody_private.reject_change();
create trigger permanent_table before truncate on public.documents
  for each statement execute function custody_private.reject_change();

-- Only signed-in staff read tables, and only the workflow functions write them.
revoke all on all tables in schema public from public,anon,service_role;
revoke all on all sequences in schema public from public,anon,authenticated,service_role;
revoke all on all functions in schema public from public,anon,service_role;
revoke all on all tables in schema custody_private from public,anon,authenticated,service_role;
revoke all on all functions in schema custody_private from public,anon,authenticated,service_role;
do $$
declare t record;
begin
  for t in select tablename from pg_catalog.pg_tables where schemaname='custody_private' loop
    execute format('alter table custody_private.%I enable row level security',t.tablename);
  end loop;
end
$$;
-- New objects start closed. Supabase otherwise grants them to every API role.
alter default privileges in schema public revoke all on tables from anon,authenticated,service_role;
alter default privileges in schema public revoke all on sequences from anon,authenticated,service_role;
alter default privileges in schema public revoke all on functions from anon,authenticated,service_role;
alter default privileges revoke execute on functions from public;

create index document_supplier on public.documents(supplier_id) where supplier_id is not null;
create index document_scrap_type on public.documents(scrap_type_id) where scrap_type_id is not null;
create index document_occurred on public.documents(kind,occurred_at);
create index document_recent on public.documents(created_at desc,number desc);
create index document_photos on public.documents using gin((data->'photos'));

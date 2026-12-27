insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('custody-evidence','custody-evidence',false,6291456,array['image/jpeg','image/png','image/webp']);

create policy evidence_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'custody-evidence' and public.my_role() in ('admin','unloader')
  and (storage.foldername(name))[1] = auth.uid()::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-3]\.(jpg|png|webp)$'
);
create policy evidence_read on storage.objects for select to authenticated using (
  bucket_id = 'custody-evidence' and (
    (public.my_role() in ('admin','unloader') and (storage.foldername(name))[1] = auth.uid()::text)
    or exists(select 1 from public.documents d where d.data->'photos' ? name)
  )
);
alter publication supabase_realtime add table public.documents, public.movements, public.slip_postings, public.journal_lines, public.staff,
  public.suppliers, public.scrap_types, public.mills, public.parties;


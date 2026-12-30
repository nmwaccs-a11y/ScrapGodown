-- PostgreSQL cannot use a new enum value in the migration that adds it.
alter type public.document_kind add value 'order';
alter type public.document_kind add value 'sale';

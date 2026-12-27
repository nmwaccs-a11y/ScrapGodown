create view public.production_totals with (security_invoker=true) as
  select
    coalesce(sum(kg) filter(where account='melted_scrap'),0) as scrap_melted,
    coalesce(sum(kg) filter(where account='godown_danda' and kg>0),0) as danda_produced,
    coalesce(sum(kg) filter(where account='mill_danda' and kg>0),0) as danda_dispatched,
    coalesce(sum(kg) filter(where account='godown_sarya' and kg>0),0) as sarya_received,
    coalesce(sum(kg) filter(where account='finished_wire'),0) as wire_produced
  from public.movements having public.my_role() is not null;
revoke all on public.production_totals from public,anon,authenticated;
grant select on public.production_totals to authenticated;

begin;

-- Keep the live paging function's filters, grants and configuration. Add only the booking snapshot field.
do $$
declare
  definition text := pg_get_functiondef(
    'public.get_booking_page(text,text,text,text,uuid,boolean,timestamptz,uuid,integer)'::regprocedure
  );
  anchor constant text := '''booking_date'', b.booking_date, ''start_time'', b.start_time,';
begin
  if strpos(definition, '''service_category'', b.service_category') > 0 then return; end if;
  if strpos(definition, anchor) = 0 then
    raise exception 'Booking page projection differs from the expected schema';
  end if;
  execute replace(definition, anchor, '''service_category'', b.service_category, ' || anchor);
end;
$$;

commit;

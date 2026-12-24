-- Four field-guide entries were second entries for another bird and have been
-- removed (DownUnderBirdCollector/Resources/Seeds/merged_AU.json). Move
-- sightings saved under them to the entry that was kept.
--
-- The apps do the same to their own copies and upload them, so this only gets
-- there first. Safe to run before or after the new apps are out (the kept
-- codes are in the old ones too), and more than once.
--
-- client_updated_at goes up by the same millisecond the apps use: enough to
-- reach the other devices, too little to beat a real edit. The stamp trigger
-- sets updated_at.
update public.bird_sightings s
set species_code = m.kept,
    species_common_name = m.common_name,
    species_sci_name = m.sci_name,
    client_updated_at = s.client_updated_at + interval '1 millisecond'
from (values
  ('cargra2', 'cargra1', 'Carpentarian Grasswren', 'Amytornis dorotheae'),
  ('litshr1', 'littern1', 'Little Tern', 'Sternula albifrons'),
  ('spigra1', 'dusgrw1', 'Dusky Grasswren', 'Amytornis purnelli'),
  ('whibros1', 'wbrsw1', 'White-browed Scrubwren', 'Sericornis frontalis')
) as m (removed, kept, common_name, sci_name)
where s.species_code = m.removed;

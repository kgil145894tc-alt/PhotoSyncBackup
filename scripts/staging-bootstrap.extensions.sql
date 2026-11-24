-- Keep extension APIs outside the application's exposed public schema.
-- Existing exclusion constraints retain their operator/index dependencies by OID.
create schema if not exists extensions;
alter extension btree_gist set schema extensions;

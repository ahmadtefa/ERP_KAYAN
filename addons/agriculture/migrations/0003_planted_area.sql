-- How much of the land this cycle actually planted.
--
-- Until now a cycle was the whole land: the area lived on the land record and
-- the cycle inherited it by being the only thing on that land. A farm that
-- plants part of a field, or splits a field between two crops, needs the area
-- on the cycle itself, with its own unit for the same reason the land keeps
-- one - a feddan and a hectare are not the same number.
--
-- The columns are nullable on purpose: a cycle created before this migration, or
-- created without an area, means "the whole land", and the add-on fills it from
-- the land when the cycle is opened.
ALTER TABLE cycles_all ADD COLUMN IF NOT EXISTS planted_area numeric(18, 4)
  CHECK (planted_area IS NULL OR planted_area > 0);
ALTER TABLE cycles_all ADD COLUMN IF NOT EXISTS planted_area_unit text;

-- Every cycle that exists today was the whole land, so it takes the land's own
-- area and unit. Nothing is guessed: the land is the record the cycle was made
-- from.
UPDATE cycles_all c
   SET planted_area = l.area,
       planted_area_unit = l.area_unit
  FROM lands_all l
 WHERE l.id = c.land_id
   AND l.company_id = c.company_id
   AND c.planted_area IS NULL;

-- The view was created with SELECT *, so it is re-created to carry the new
-- columns. Same filter as before: the company in the session, and nothing else.
CREATE OR REPLACE VIEW cycles AS
  SELECT * FROM cycles_all WHERE company_id = current_setting('kayan.company_id')::uuid;

-- Executable files in a mod, and answers that their author can change afterwards.

-- What the zip holds that a computer runs by itself, and why the mod needs it. Such a version goes public only with a reason.
alter table releases add column programs text[] not null default '{}', add column program_reason text not null default '' check (length(program_reason) <= 500);
alter table releases add constraint programs_have_a_reason check (state <> 'public' or programs = '{}' or btrim(program_reason) <> '');

-- When the author last changed the answers of a version that was out already. What they were before is in the log.
alter table ai_disclosures add column changed_at timestamptz;

insert into label_bits (bit, category, method, place) values (48, 'package', 'programs', '');
create or replace function release_labels(r bigint) returns bigint language sql stable as $$
  select coalesce((
    select bit_or(1::bigint << b.bit) from label_bits b
    where (b.category = 'code' and b.method = (select d.code::text from ai_disclosures d where d.release_id = r))
       or (b.category = 'content' and b.method = any (select unnest(x.sexual_content) from releases x where x.release_id = r))
       or (b.category = 'package' and exists (select 1 from releases x where x.release_id = r and x.programs <> '{}'))
       or (b.category = 'provider' and b.method in
            (select unnest(d.providers)::text from ai_disclosures d where d.release_id = r))
       or exists (select 1 from ai_answers a where a.release_id = r and a.category = b.category
                    and b.method = any (a.methods::text[]) and a.place = b.place)), 0)
$$;

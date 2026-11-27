with input as (
  select :ids::json('{"type":"array","items":{"type":"integer"}}') as ids
)
select id, name, email, bio
from users
where id in (select j.value from input, json_each(input.ids) as j)
order by id

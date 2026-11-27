insert into posts (user_id, title)
values (:userId::int, :title)
returning id, user_id as userId, title

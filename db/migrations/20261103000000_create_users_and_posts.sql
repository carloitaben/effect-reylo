-- migrate:up
create table users (
  id integer primary key,
  name text not null,
  email text
) strict;

create table posts (
  id integer primary key,
  user_id integer not null references users (id),
  title text not null
) strict;

-- migrate:down
drop table posts;
drop table users;

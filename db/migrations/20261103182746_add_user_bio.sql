-- migrate:up
-- add column "bio" to table: "users"
ALTER TABLE `users` ADD COLUMN `bio` text NULL;

-- migrate:down
-- reverse: add column "bio" to table: "users"
ALTER TABLE `users` DROP COLUMN `bio`;

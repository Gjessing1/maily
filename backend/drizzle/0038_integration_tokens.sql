-- Integration tokens: bearer credentials for other apps' agents (Termate sessions) to read
-- and send mail without the login. Only the SHA-256 of a token is stored; the plaintext is
-- shown once, when it is created. `scope` names what the token opens (http/integrations.ts).
CREATE TABLE `integration_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`token_hash` text NOT NULL,
	`scope` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000),
	`last_used_at` integer
);--> statement-breakpoint
CREATE UNIQUE INDEX `integration_tokens_token_hash_unique` ON `integration_tokens` (`token_hash`);

-- 0006: two-step sign-in (authenticator-app codes, RFC 6238) with one-time recovery codes.
-- Everything here is read and written only by the sign-in code (superuser connection); app_user has no grant on the new tables.

alter table users add column totp_secret_enc text;                          -- the secret, encrypted (AES-256-GCM, bound to the user id)
alter table users add column totp_pending_enc text;                         -- a secret being set up, not active until the first code is proven
alter table users add column totp_enabled boolean not null default false;
alter table users add column totp_enrolled_at timestamptz;
alter table users add column totp_last_step bigint not null default 0;     -- newest 30-second step already used: a code works once

create table user_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  code_hash text not null,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, code_hash)
);
create index user_recovery_codes_user on user_recovery_codes (user_id) where used_at is null;

-- Between "password correct" and "code correct" there is no session, only this short-lived single-purpose ticket.
create table login_challenges (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid not null references users(id) on delete cascade,
  attempts int not null default 0,
  expires_at timestamptz not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);
create index login_challenges_expiry on login_challenges (expires_at);

-- A company can require everyone who works in it to use two-step sign-in.
alter table companies add column require_2fa boolean not null default false;

revoke all on user_recovery_codes, login_challenges from app_user;

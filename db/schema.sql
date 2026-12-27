-- 룰렛 테이블. 워커가 처음 연결할 때 같은 문장을 실행하므로 직접 돌릴 필요는 없다.
create table if not exists roulette_places(
  id uuid primary key default gen_random_uuid(),
  name text not null,
  at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz);
create table if not exists roulette_spins(
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  names jsonb not null,
  win int not null,
  frac real not null);

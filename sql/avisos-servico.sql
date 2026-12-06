-- Quadro de avisos do serviço (06/12/2026): alterações que passam de um
-- plantão para o outro (viatura baixada, problema resolvido, etc.).
-- Tabela nova; não altera nenhuma tabela existente. Sem exclusão pela API.
create table if not exists public.avisos_servico (
  id uuid primary key default gen_random_uuid(),
  viatura_id uuid references public.viaturas(id) on delete set null,
  viatura_snapshot text,
  texto text not null check (char_length(btrim(texto)) between 1 and 300),
  criado_em timestamptz not null default now(),
  criado_por text,
  plantao_id uuid references public.plantoes(id) on delete set null,
  ciente_plantao_id uuid references public.plantoes(id) on delete set null,
  ciente_por text,
  ciente_em timestamptz,
  resolvido_em timestamptz,
  resolvido_por text,
  resolvido_plantao_id uuid references public.plantoes(id) on delete set null,
  resolucao text check (resolucao is null or char_length(resolucao) <= 300)
);
create index if not exists avisos_servico_abertos on public.avisos_servico (criado_em) where resolvido_em is null;

alter table public.avisos_servico enable row level security;
create policy "autenticados leem avisos_servico" on public.avisos_servico
  for select to authenticated using (true);
create policy "operacao insere avisos_servico" on public.avisos_servico
  for insert to authenticated with check (private.can_operate());
create policy "operacao atualiza avisos_servico" on public.avisos_servico
  for update to authenticated using (private.can_operate()) with check (private.can_operate());
revoke all on public.avisos_servico from anon;
grant select, insert, update on public.avisos_servico to authenticated;

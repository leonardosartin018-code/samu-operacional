-- Patch aditivo para revisão. Não altera nome, código, base ou registros antigos.
begin;
alter table public.viaturas add column if not exists nome_substituta text;
comment on column public.viaturas.nome_substituta is
  'Nome operacional da substituta. Exibição: nome original / nome_substituta; nome e base originais são preservados.';
commit;

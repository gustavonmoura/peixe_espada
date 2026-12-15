-- Adiciona controle de acesso por usuário (user_id + RLS restrito ao dono dos dados)

-- 1. Adicionar coluna user_id nas tabelas existentes
ALTER TABLE public.gastos
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();

ALTER TABLE public.receitas
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();

ALTER TABLE public.investimentos
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid();

-- 2. Índices em user_id para performance das políticas de RLS
CREATE INDEX IF NOT EXISTS idx_gastos_user_id ON public.gastos (user_id);
CREATE INDEX IF NOT EXISTS idx_receitas_user_id ON public.receitas (user_id);
CREATE INDEX IF NOT EXISTS idx_investimentos_user_id ON public.investimentos (user_id);

-- 3. Remover acesso anônimo e manter apenas para usuários autenticados
REVOKE ALL ON public.gastos FROM anon;
REVOKE ALL ON public.receitas FROM anon;
REVOKE ALL ON public.investimentos FROM anon;

GRANT SELECT, INSERT, DELETE ON public.gastos TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.receitas TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.investimentos TO authenticated;

-- 4. Remover políticas públicas antigas
DROP POLICY IF EXISTS "Permitir leitura pública de gastos" ON public.gastos;
DROP POLICY IF EXISTS "Permitir inserção pública de gastos" ON public.gastos;
DROP POLICY IF EXISTS "Permitir exclusão pública de gastos" ON public.gastos;

DROP POLICY IF EXISTS "Permitir leitura pública de receitas" ON public.receitas;
DROP POLICY IF EXISTS "Permitir inserção pública de receitas" ON public.receitas;
DROP POLICY IF EXISTS "Permitir exclusão pública de receitas" ON public.receitas;

DROP POLICY IF EXISTS "Permitir leitura pública de investimentos" ON public.investimentos;
DROP POLICY IF EXISTS "Permitir inserção pública de investimentos" ON public.investimentos;
DROP POLICY IF EXISTS "Permitir exclusão pública de investimentos" ON public.investimentos;

-- 5. Criar políticas privadas por usuário autenticado
CREATE POLICY "Usuário lê apenas seus gastos"
  ON public.gastos
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário insere apenas seus gastos"
  ON public.gastos
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário exclui apenas seus gastos"
  ON public.gastos
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário lê apenas suas receitas"
  ON public.receitas
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário insere apenas suas receitas"
  ON public.receitas
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário exclui apenas suas receitas"
  ON public.receitas
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário lê apenas seus investimentos"
  ON public.investimentos
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário insere apenas seus investimentos"
  ON public.investimentos
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário exclui apenas seus investimentos"
  ON public.investimentos
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- Habilita UPDATE nas quatro tabelas de lançamentos para o usuário dono do registro.

GRANT UPDATE ON public.gastos             TO authenticated;
GRANT UPDATE ON public.receitas           TO authenticated;
GRANT UPDATE ON public.contas_proximo_mes TO authenticated;
GRANT UPDATE ON public.investimentos      TO authenticated;

-- Políticas RLS de UPDATE (apenas o dono altera os próprios registros).
CREATE POLICY "Usuário atualiza apenas seus gastos"
  ON public.gastos
  FOR UPDATE
  TO authenticated
  USING      ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário atualiza apenas suas receitas"
  ON public.receitas
  FOR UPDATE
  TO authenticated
  USING      ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário atualiza apenas suas contas do próximo mês"
  ON public.contas_proximo_mes
  FOR UPDATE
  TO authenticated
  USING      ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário atualiza apenas seus investimentos"
  ON public.investimentos
  FOR UPDATE
  TO authenticated
  USING      ((select auth.uid()) = user_id)
  WITH CHECK ((select auth.uid()) = user_id);

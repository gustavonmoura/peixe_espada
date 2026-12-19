-- Cria tabela de contas do mês seguinte com controle de acesso por usuário (RLS)

CREATE TABLE IF NOT EXISTS public.contas_proximo_mes (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE DEFAULT auth.uid(),
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  forma_pagamento TEXT NOT NULL DEFAULT 'PIX',
  recorrente BOOLEAN NOT NULL DEFAULT FALSE,
  data_vencimento DATE NOT NULL DEFAULT (CURRENT_DATE + INTERVAL '1 month')::DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contas_proximo_mes_data
  ON public.contas_proximo_mes (data_vencimento DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_contas_proximo_mes_categoria
  ON public.contas_proximo_mes (categoria);
CREATE INDEX IF NOT EXISTS idx_contas_proximo_mes_user_id
  ON public.contas_proximo_mes (user_id);

-- Permissões de acesso via Data API apenas para usuários autenticados
REVOKE ALL ON public.contas_proximo_mes FROM anon;
GRANT SELECT, INSERT, DELETE ON public.contas_proximo_mes TO authenticated;

-- Ativar Row Level Security (RLS)
ALTER TABLE public.contas_proximo_mes ENABLE ROW LEVEL SECURITY;

-- Políticas privadas por usuário autenticado
CREATE POLICY "Usuário lê apenas suas contas do próximo mês"
  ON public.contas_proximo_mes
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

CREATE POLICY "Usuário insere apenas suas contas do próximo mês"
  ON public.contas_proximo_mes
  FOR INSERT
  TO authenticated
  WITH CHECK ((select auth.uid()) = user_id);

CREATE POLICY "Usuário exclui apenas suas contas do próximo mês"
  ON public.contas_proximo_mes
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = user_id);

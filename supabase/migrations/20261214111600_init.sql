-- Criação das tabelas iniciais para Controle de Gastos e Investimentos

CREATE TABLE IF NOT EXISTS public.gastos (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  forma_pagamento TEXT NOT NULL DEFAULT 'PIX',
  recorrente BOOLEAN NOT NULL DEFAULT FALSE,
  data_gasto DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gastos_data_gasto ON public.gastos (data_gasto DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_gastos_categoria ON public.gastos (categoria);

CREATE TABLE IF NOT EXISTS public.investimentos (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ativo TEXT NOT NULL,
  tipo TEXT NOT NULL,
  corretora TEXT NOT NULL DEFAULT 'Não informada',
  valor_aportado NUMERIC(12, 2) NOT NULL CHECK (valor_aportado > 0),
  valor_atual NUMERIC(12, 2) NOT NULL CHECK (valor_atual >= 0),
  rentabilidade_anual NUMERIC(6, 2) NOT NULL DEFAULT 0,
  data_aporte DATE NOT NULL DEFAULT CURRENT_DATE,
  observacoes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_investimentos_data_aporte ON public.investimentos (data_aporte DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_investimentos_tipo ON public.investimentos (tipo);

-- Permissões de acesso via Data API (roles anon e authenticated)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT ON public.gastos TO anon, authenticated;
GRANT SELECT, INSERT ON public.investimentos TO anon, authenticated;

-- Ativar Row Level Security (RLS)
ALTER TABLE public.gastos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.investimentos ENABLE ROW LEVEL SECURITY;

-- Políticas públicas de SELECT e INSERT para gastos
CREATE POLICY "Permitir leitura pública de gastos"
  ON public.gastos
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Permitir inserção pública de gastos"
  ON public.gastos
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- Políticas públicas de SELECT e INSERT para investimentos
CREATE POLICY "Permitir leitura pública de investimentos"
  ON public.investimentos
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Permitir inserção pública de investimentos"
  ON public.investimentos
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

-- 3 registros de exemplo para Gastos
INSERT INTO public.gastos (descricao, categoria, valor, forma_pagamento, recorrente, data_gasto)
VALUES
  ('Supermercado do mês', 'Alimentação', 850.40, 'Cartão de Crédito', false, '2026-12-10'),
  ('Aluguel e condomínio', 'Moradia', 1950.00, 'PIX', true, '2026-12-05'),
  ('Conta de energia e internet', 'Contas Fixas', 320.90, 'Boleto', true, '2026-12-08');

-- 3 registros de exemplo para Investimentos
INSERT INTO public.investimentos (ativo, tipo, corretora, valor_aportado, valor_atual, rentabilidade_anual, data_aporte, observacoes)
VALUES
  ('Tesouro Selic 2029', 'Tesouro Direto', 'Nubank', 5000.00, 5340.50, 12.25, '2026-06-15', 'Reserva de emergência'),
  ('CDB Liquidez Diária 110% CDI', 'Renda Fixa', 'Banco Inter', 3000.00, 3185.00, 13.10, '2026-08-20', 'Curto prazo'),
  ('MXRF11 - Maxi Renda FII', 'FIIs', 'XP Investimentos', 2000.00, 2110.80, 11.40, '2026-09-10', 'Dividendos mensais');

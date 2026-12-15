-- Adiciona tabela de receitas (ganhos) e libera DELETE para zerar gastos/investimentos/receitas

CREATE TABLE IF NOT EXISTS public.receitas (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  descricao TEXT NOT NULL,
  categoria TEXT NOT NULL,
  valor NUMERIC(12, 2) NOT NULL CHECK (valor > 0),
  recorrente BOOLEAN NOT NULL DEFAULT FALSE,
  data_receita DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receitas_data_receita ON public.receitas (data_receita DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_receitas_categoria ON public.receitas (categoria);

-- Permissões de acesso via Data API (incluindo DELETE)
GRANT SELECT, INSERT, DELETE ON public.receitas TO anon, authenticated;
GRANT DELETE ON public.gastos TO anon, authenticated;
GRANT DELETE ON public.investimentos TO anon, authenticated;

-- Ativar Row Level Security (RLS) em receitas
ALTER TABLE public.receitas ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Permitir leitura pública de receitas"
  ON public.receitas
  FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "Permitir inserção pública de receitas"
  ON public.receitas
  FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

CREATE POLICY "Permitir exclusão pública de receitas"
  ON public.receitas
  FOR DELETE
  TO anon, authenticated
  USING (true);

-- Políticas de DELETE para gastos e investimentos (opção de zerar/excluir)
CREATE POLICY "Permitir exclusão pública de gastos"
  ON public.gastos
  FOR DELETE
  TO anon, authenticated
  USING (true);

CREATE POLICY "Permitir exclusão pública de investimentos"
  ON public.investimentos
  FOR DELETE
  TO anon, authenticated
  USING (true);

-- Registros de exemplo para Receitas (Ganhos)
INSERT INTO public.receitas (descricao, categoria, valor, recorrente, data_receita)
VALUES
  ('Salário mensal', 'Salário', 5500.00, true, '2026-12-05'),
  ('Projeto freelance', 'Renda Extra', 1200.00, false, '2026-12-12');

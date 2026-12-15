# Regras do Projeto

Sempre que o usuário pedir qualquer criação ou alteração de tabela, coluna ou política no banco de dados, crie um novo arquivo SQL na pasta `supabase/migrations/` com o prefixo de timestamp atual (`YYYYMMDDHHMMSS_descricao.sql`), incluindo políticas de RLS, para que o Supabase aplique a mudança automaticamente após o git push.

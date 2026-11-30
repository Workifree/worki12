-- Despacho automatico de avisos (e-mail via Resend + Web Push) a cada minuto, via pg_cron + pg_net.
--
-- O segredo NUNCA vai no repositorio (que e publico). Ele mora no Vault do Supabase, com o nome
-- 'notice_dispatch_secret', e precisa ser igual ao secret NOTICE_DISPATCH_SECRET da Edge Function.
-- Criar uma vez, fora do git (SQL Editor):
--   select vault.create_secret('<valor aleatorio>', 'notice_dispatch_secret');
-- Sem o segredo no Vault o cabecalho sai vazio e a funcao responde 401 (falha fechada).
CREATE EXTENSION IF NOT EXISTS pg_net;

DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'notice-dispatch-every-minute') THEN
    PERFORM cron.unschedule('notice-dispatch-every-minute');
  END IF;

  PERFORM cron.schedule(
    'notice-dispatch-every-minute',
    '* * * * *',
    $$
    SELECT net.http_post(
      url := 'https://vrklakcbkcsonarmhqhp.supabase.co/functions/v1/notice-dispatch',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-dispatch-secret',
        coalesce((SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'notice_dispatch_secret'), '')
      ),
      body := '{}'::jsonb
    );
    $$
  );
END;
$cron$;

SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'notice-dispatch-every-minute';

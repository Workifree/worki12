-- Camada comportamental e de retencao inteligente (Push + E-mail)
-- Novos momentos estrategicos:
--   1) shift_reminder_2h: 2h antes (deslocamento urbano sem atraso)
--   2) morning_of_shift_brief: 08h..09h de Brasilia no dia do turno (reduz no-show)
--   3) payment_pending_nudge: 24h..48h apos turno sem recibo registrado (empresa) ou sem confirmacao (freela)
--   4) review_reminder: 2h..18h apos pagamento registrado / turno concluido (memoria fresca)
--   5) call_expiring_soon: chamado com vaga aberta faltando 1h..3h para expirar
--   6) onboarding_incomplete_nudge: 24h..48h apos cadastro sem 1o turno (empresa) ou sem PIX (freela)
--   7) reengagement_weekly: quinta-feira 10h..12h SP para empresas/freelas inativos ha 7+ dias (1x/semana)

ALTER TABLE public.notice_outbox DROP CONSTRAINT IF EXISTS notice_outbox_event_kind_check;
ALTER TABLE public.notice_outbox ADD CONSTRAINT notice_outbox_event_kind_check CHECK (
  event_kind = ANY (ARRAY[
    'shift_call_target',
    'sos_call_target',
    'attendance_request',
    'shift_cancelled',
    'payment_recorded',
    'shift_accepted',
    'team_member_waiting',
    'presence_checkin',
    'presence_checkout',
    'attendance_responded',
    'shift_updated',
    'chat_message',
    'team_invite',
    'worker_referral',
    'certification_expiring',
    'shift_reminder_24h',
    'shift_reminder_30m',
    'shift_reminder_10m',
    'shift_started_checkin',
    'shift_ended_checkout',
    'unconfirmed_shift_nudge',
    'shift_reminder_2h',
    'morning_of_shift_brief',
    'payment_pending_nudge',
    'review_reminder',
    'call_expiring_soon',
    'onboarding_incomplete_nudge',
    'reengagement_weekly'
  ])
);

-- Atualiza enqueue_shift_lifecycle_reminders() com todos os momentos comportamentais (100% idempotente)
CREATE OR REPLACE FUNCTION public.enqueue_shift_lifecycle_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now       timestamptz := pg_catalog.now();
  v_sp_now    timestamp   := v_now AT TIME ZONE 'America/Sao_Paulo';
  v_sp_today  date        := v_sp_now::date;
  v_sp_hour   integer     := EXTRACT(HOUR FROM v_sp_now)::integer;
  v_sp_dow    integer     := EXTRACT(ISODOW FROM v_sp_now)::integer; -- 4 = quinta-feira
  v_week_key  text        := to_char(v_sp_now, 'IYYY-IW');
  v_enqueued  integer     := 0;
  r           record;
  v_start     timestamptz;
  v_end       timestamptz;
  v_rcp       uuid;
  v_comp_path text;
BEGIN
  -- =========================================================================
  -- A) Turnos com freelas contratados: 24h, manha do dia, 2h, 30m, 10m, check-in, check-out
  -- =========================================================================
  FOR r IN
    SELECT j.id AS job_id,
           j.company_id,
           j.responsible_id,
           c.name AS company_name,
           c.city AS city,
           j.start_date,
           j.work_start_time,
           j.work_end_time,
           COALESCE(j.estimated_hours, 6) AS est_hours,
           a.id AS app_id,
           a.worker_id,
           a.worker_checkin_at,
           a.worker_checkout_at,
           a.company_checkin_confirmed_at,
           a.company_checkout_confirmed_at
      FROM public.jobs j
      JOIN public.companies c ON c.id = j.company_id
      JOIN public.applications a ON a.job_id = j.id
     WHERE j.status IN ('open', 'in_progress')
       AND a.status IN ('hired', 'in_progress')
       AND j.start_date IS NOT NULL
       AND j.start_date >= v_now - interval '24 hours'
       AND j.start_date <= v_now + interval '30 hours'
       AND c.anonymized_at IS NULL
  LOOP
    IF r.work_start_time ~ '^\d{2}:\d{2}' THEN
      v_start := ((r.start_date AT TIME ZONE 'America/Sao_Paulo')::date::text || ' ' || left(r.work_start_time, 5))::timestamp AT TIME ZONE 'America/Sao_Paulo';
    ELSE
      v_start := r.start_date;
    END IF;

    IF r.work_end_time ~ '^\d{2}:\d{2}' THEN
      v_end := ((r.start_date AT TIME ZONE 'America/Sao_Paulo')::date::text || ' ' || left(r.work_end_time, 5))::timestamp AT TIME ZONE 'America/Sao_Paulo';
      IF v_end <= v_start THEN v_end := v_end + interval '1 day'; END IF;
    ELSE
      v_end := v_start + pg_catalog.make_interval(hours => GREATEST(1, r.est_hours));
    END IF;

    v_comp_path := '/company/jobs/' || r.job_id::text || '/candidates';

    -- 1) 24h antes (janela 23h..25h)
    IF v_start BETWEEN v_now + interval '23 hours' AND v_now + interval '25 hours' THEN
      IF public.internal_enqueue_notice('shift_reminder_24h', r.app_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
         v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
        IF public.internal_enqueue_notice('shift_reminder_24h', r.job_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', v_comp_path),
           v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END LOOP;
    END IF;

    -- 2) Manha do dia do turno (08:00..09:00 SP, para turnos que comecam hoje depois de 10:30)
    IF v_sp_hour = 8 AND (v_start AT TIME ZONE 'America/Sao_Paulo')::date = v_sp_today AND v_start >= v_now + interval '2 hours' THEN
      IF public.internal_enqueue_notice('morning_of_shift_brief', r.app_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
         v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
        IF public.internal_enqueue_notice('morning_of_shift_brief', r.job_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/company/hoje'),
           v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END LOOP;
    END IF;

    -- 3) 2h antes (janela 1h50..2h10 — hora de se arrumar e sair)
    IF v_start BETWEEN v_now + interval '110 minutes' AND v_now + interval '130 minutes' THEN
      IF public.internal_enqueue_notice('shift_reminder_2h', r.app_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
         v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
        IF public.internal_enqueue_notice('shift_reminder_2h', r.job_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/company/hoje'),
           v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END LOOP;
    END IF;

    -- 4) 30 min antes (janela 20m..35m)
    IF v_start BETWEEN v_now + interval '20 minutes' AND v_now + interval '35 minutes' THEN
      IF public.internal_enqueue_notice('shift_reminder_30m', r.app_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
         v_start + interval '30 minutes', 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
        IF public.internal_enqueue_notice('shift_reminder_30m', r.job_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/company/hoje'),
           v_start + interval '30 minutes', 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END LOOP;
    END IF;

    -- 5) 10 min antes (janela 5m..15m)
    IF v_start BETWEEN v_now + interval '5 minutes' AND v_now + interval '15 minutes' THEN
      IF public.internal_enqueue_notice('shift_reminder_10m', r.app_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
         v_start + interval '20 minutes', 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
        IF public.internal_enqueue_notice('shift_reminder_10m', r.job_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/company/hoje'),
           v_start + interval '20 minutes', 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END LOOP;
    END IF;

    -- 6) Turno comecou (10..45 min apos inicio) sem check-in / confirmacao
    IF v_now BETWEEN v_start + interval '10 minutes' AND v_start + interval '45 minutes' THEN
      IF r.worker_checkin_at IS NULL THEN
        IF public.internal_enqueue_notice('shift_started_checkin', r.app_id, r.worker_id,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
           v_end, 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END IF;
      IF r.company_checkin_confirmed_at IS NULL THEN
        FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
          IF public.internal_enqueue_notice('shift_started_checkin', r.job_id, v_rcp,
             pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/company/hoje'),
             v_end, 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
        END LOOP;
      END IF;
    END IF;

    -- 7) Turno terminou (10..90 min apos termino) sem check-out / fechamento
    IF v_now BETWEEN v_end + interval '10 minutes' AND v_end + interval '90 minutes' THEN
      IF r.worker_checkin_at IS NOT NULL AND r.worker_checkout_at IS NULL THEN
        IF public.internal_enqueue_notice('shift_ended_checkout', r.app_id, r.worker_id,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', '/my-jobs'),
           v_end + interval '12 hours', 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END IF;
      IF r.company_checkout_confirmed_at IS NULL THEN
        FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
          IF public.internal_enqueue_notice('shift_ended_checkout', r.job_id, v_rcp,
             pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', v_comp_path),
             v_end + interval '24 hours', 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
        END LOOP;
      END IF;
    END IF;
  END LOOP;

  -- =========================================================================
  -- B) Turno aberto ha >3h, faltando 2h..24h, ainda SEM nenhum freela confirmado
  -- =========================================================================
  FOR r IN
    SELECT j.id AS job_id, j.company_id, j.responsible_id, c.name AS company_name, c.city,
           j.start_date, j.work_start_time
      FROM public.jobs j
      JOIN public.companies c ON c.id = j.company_id
     WHERE j.status = 'open'
       AND j.start_date IS NOT NULL
       AND j.created_at <= v_now - interval '3 hours'
       AND j.start_date BETWEEN v_now + interval '2 hours' AND v_now + interval '24 hours'
       AND c.anonymized_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.applications a
          WHERE a.job_id = j.id AND a.status IN ('hired', 'in_progress', 'completed')
       )
  LOOP
    IF r.work_start_time ~ '^\d{2}:\d{2}' THEN
      v_start := ((r.start_date AT TIME ZONE 'America/Sao_Paulo')::date::text || ' ' || left(r.work_start_time, 5))::timestamp AT TIME ZONE 'America/Sao_Paulo';
    ELSE
      v_start := r.start_date;
    END IF;
    v_comp_path := '/company/jobs/' || r.job_id::text || '/candidates';
    FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
      IF public.internal_enqueue_notice('unconfirmed_shift_nudge', r.job_id, v_rcp,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', v_start, 'path', v_comp_path),
         v_start, 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
  END LOOP;

  -- =========================================================================
  -- C) Chamado perto de expirar (faltando 1h..3h) com vaga ainda aberta
  -- =========================================================================
  FOR r IN
    SELECT sc.id AS call_id, sc.job_id, sc.company_id, sc.expires_at,
           j.responsible_id, j.start_date, c.name AS company_name, c.city
      FROM public.shift_calls sc
      JOIN public.jobs j ON j.id = sc.job_id
      JOIN public.companies c ON c.id = sc.company_id
     WHERE sc.status = 'open'
       AND j.status = 'open'
       AND sc.expires_at BETWEEN v_now + interval '1 hour' AND v_now + interval '3 hours'
       AND c.anonymized_at IS NULL
  LOOP
    v_comp_path := '/company/jobs/' || r.job_id::text || '/candidates';
    FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
      IF public.internal_enqueue_notice('call_expiring_soon', r.call_id, v_rcp,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', r.start_date, 'path', v_comp_path),
         r.expires_at, 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
    -- Tambem lembra freelas convidados que ainda nao responderam
    FOR v_rcp IN
      SELECT t.worker_id FROM public.shift_call_targets t
       WHERE t.call_id = r.call_id AND t.response IS NULL
       LIMIT 30
    LOOP
      IF public.internal_enqueue_notice('call_expiring_soon', r.call_id, v_rcp,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'city', r.city, 'starts_at', r.start_date, 'path', '/my-jobs'),
         r.expires_at, 'urgent') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
  END LOOP;

  -- =========================================================================
  -- D) Recibo/pagamento pendente (24h..48h apos turno ou registro) + Pedido de avaliacao (2h..18h)
  -- =========================================================================
  -- D1) Empresa registrou pagamento ha 24h..48h e freela ainda nao confirmou
  FOR r IN
    SELECT p.id AS pay_id, p.worker_id, p.paid_at, p.created_at, c.name AS company_name, j.start_date
      FROM public.shift_payments p
      JOIN public.companies c ON c.id = p.company_id
      JOIN public.jobs j ON j.id = p.job_id
     WHERE p.status = 'recorded'
       AND p.worker_confirmed_at IS NULL
       AND p.created_at BETWEEN v_now - interval '48 hours' AND v_now - interval '24 hours'
       AND c.anonymized_at IS NULL
  LOOP
    IF public.internal_enqueue_notice('payment_pending_nudge', r.pay_id, r.worker_id,
       pg_catalog.jsonb_build_object('company_name', r.company_name, 'starts_at', r.start_date, 'path', '/recebimentos'),
       v_now + interval '72 hours', 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
  END LOOP;

  -- D2) Turno teve check-in ha 24h..48h e empresa ainda nao registrou pagamento
  FOR r IN
    SELECT a.id AS app_id, a.job_id, j.company_id, j.responsible_id, j.start_date, c.name AS company_name
      FROM public.applications a
      JOIN public.jobs j ON j.id = a.job_id
      JOIN public.companies c ON c.id = j.company_id
     WHERE a.worker_checkin_at BETWEEN v_now - interval '48 hours' AND v_now - interval '24 hours'
       AND c.anonymized_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.shift_payments p
          WHERE p.application_id = a.id AND p.status = 'recorded'
       )
  LOOP
    v_comp_path := '/company/jobs/' || r.job_id::text || '/candidates';
    FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
      IF public.internal_enqueue_notice('payment_pending_nudge', r.app_id, v_rcp,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'starts_at', r.start_date, 'path', v_comp_path),
         v_now + interval '72 hours', 'normal') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
  END LOOP;

  -- D3) Pedido de avaliacao (2h..18h apos pagamento registrado, memoria fresca!)
  FOR r IN
    SELECT p.id AS pay_id, p.job_id, p.company_id, p.worker_id, j.responsible_id, j.start_date, c.name AS company_name
      FROM public.shift_payments p
      JOIN public.jobs j ON j.id = p.job_id
      JOIN public.companies c ON c.id = p.company_id
     WHERE p.status = 'recorded'
       AND p.created_at BETWEEN v_now - interval '18 hours' AND v_now - interval '2 hours'
       AND c.anonymized_at IS NULL
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.reviews rv WHERE rv.job_id = r.job_id AND rv.reviewer_id = r.worker_id) THEN
      IF public.internal_enqueue_notice('review_reminder', r.pay_id, r.worker_id,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'starts_at', r.start_date, 'path', '/my-jobs'),
         v_now + interval '48 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END IF;
    v_comp_path := '/company/jobs/' || r.job_id::text || '/candidates';
    FOR v_rcp IN SELECT u.user_id FROM public.internal_company_job_recipients(r.company_id, r.responsible_id) u LOOP
      IF NOT EXISTS (SELECT 1 FROM public.reviews rv WHERE rv.job_id = r.job_id AND rv.reviewer_id = v_rcp) THEN
        IF public.internal_enqueue_notice('review_reminder', r.pay_id, v_rcp,
           pg_catalog.jsonb_build_object('company_name', r.company_name, 'starts_at', r.start_date, 'path', v_comp_path),
           v_now + interval '48 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
      END IF;
    END LOOP;
  END LOOP;

  -- =========================================================================
  -- E) Ativacao de conta nova (24h..48h apos cadastro sem 1o turno ou sem PIX)
  -- =========================================================================
  IF v_sp_hour BETWEEN 9 AND 19 THEN
    -- Empresas sem nenhum turno criado
    FOR r IN
      SELECT c.id AS company_id, COALESCE(c.owner_id, c.id) AS owner_uid, c.name AS company_name
        FROM public.companies c
        JOIN auth.users u ON u.id = COALESCE(c.owner_id, c.id)
       WHERE c.anonymized_at IS NULL
         AND u.email NOT LIKE '%@demo.worki.test'
         AND c.created_at BETWEEN v_now - interval '48 hours' AND v_now - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.company_id = c.id)
    LOOP
      IF public.internal_enqueue_notice('onboarding_incomplete_nudge', r.company_id, r.owner_uid,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'path', '/company/create'),
         v_now + interval '72 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;

    -- Freelas sem chave PIX cadastrada
    FOR r IN
      SELECT w.id AS worker_id
        FROM public.workers w
        JOIN auth.users u ON u.id = w.id
       WHERE w.anonymized_at IS NULL
         AND u.email NOT LIKE '%@demo.worki.test'
         AND (w.pix_key IS NULL OR btrim(w.pix_key) = '')
         AND w.created_at BETWEEN v_now - interval '48 hours' AND v_now - interval '24 hours'
    LOOP
      IF public.internal_enqueue_notice('onboarding_incomplete_nudge', r.worker_id, r.worker_id,
         pg_catalog.jsonb_build_object('path', '/profile'),
         v_now + interval '72 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
  END IF;

  -- =========================================================================
  -- F) Retencao semanal inteligente (Quinta-feira 10h..12h SP — vespera de fim de semana!)
  -- =========================================================================
  IF v_sp_dow = 4 AND v_sp_hour BETWEEN 10 AND 11 THEN
    -- Empresas com Elenco que nao abriram turno nos ultimos 7 dias
    FOR r IN
      SELECT c.id AS company_id, COALESCE(c.owner_id, c.id) AS owner_uid, c.name AS company_name
        FROM public.companies c
        JOIN auth.users u ON u.id = COALESCE(c.owner_id, c.id)
       WHERE c.anonymized_at IS NULL
         AND u.email NOT LIKE '%@demo.worki.test'
         AND EXISTS (SELECT 1 FROM public.team_connections tc WHERE tc.company_id = c.id)
         AND NOT EXISTS (SELECT 1 FROM public.jobs j WHERE j.company_id = c.id AND j.created_at >= v_now - interval '7 days')
    LOOP
      IF public.internal_enqueue_notice('reengagement_weekly',
         extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8'::uuid, 'reeng:' || r.company_id::text || ':' || v_week_key),
         r.owner_uid,
         pg_catalog.jsonb_build_object('company_name', r.company_name, 'path', '/company/create'),
         v_now + interval '48 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;

    -- Freelas em algum Elenco sem turno nos ultimos 7 dias
    FOR r IN
      SELECT w.id AS worker_id
        FROM public.workers w
        JOIN auth.users u ON u.id = w.id
       WHERE w.anonymized_at IS NULL
         AND u.email NOT LIKE '%@demo.worki.test'
         AND EXISTS (SELECT 1 FROM public.team_connections tc WHERE tc.worker_id = w.id)
         AND NOT EXISTS (SELECT 1 FROM public.applications a WHERE a.worker_id = w.id AND a.created_at >= v_now - interval '7 days')
    LOOP
      IF public.internal_enqueue_notice('reengagement_weekly',
         extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8'::uuid, 'reeng:' || r.worker_id::text || ':' || v_week_key),
         r.worker_id,
         pg_catalog.jsonb_build_object('path', '/profile'),
         v_now + interval '48 hours', 'low') IS NOT NULL THEN v_enqueued := v_enqueued + 1; END IF;
    END LOOP;
  END IF;

  RETURN v_enqueued;
END;
$$;

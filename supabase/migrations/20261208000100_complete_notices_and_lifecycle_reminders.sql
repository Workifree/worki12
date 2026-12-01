-- Motor completo de avisos (Push + E-mail) e lembretes de ciclo de vida do turno
-- 1) Expande notice_outbox_event_kind_check com todas as realidades (eventos + lembretes 24h, 30m, 10m, check-in, check-out, sem confirmacao)
-- 2) chat_message envia SOMENTE Push (sem e-mail)
-- 3) Sobe teto diario (email: 15/dia, push: 30/dia)
-- 4) Cria triggers em tempo real (check-in, check-out, resposta de presenca, turno alterado, chat push-only, convite de elenco, indicacao)
-- 5) Cria funcao enqueue_shift_lifecycle_reminders() + pg_cron a cada 5 minutos

-- 1. Atualizar constraint de event_kind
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
    'unconfirmed_shift_nudge'
  ])
);

-- 2. Subir teto diario anti-spam (para suportar dias movimentados com lembretes)
UPDATE public.notice_channel_settings SET daily_cap = 15 WHERE channel = 'email';
UPDATE public.notice_channel_settings SET daily_cap = 30 WHERE channel = 'push';

-- 3. Ajustar internal_enqueue_notice para chat_message ir SOMENTE por push (sem e-mail)
CREATE OR REPLACE FUNCTION public.internal_enqueue_notice(
    p_event_kind text,
    p_event_id uuid,
    p_recipient_id uuid,
    p_payload jsonb,
    p_expires_at timestamptz,
    p_urgency text DEFAULT 'normal'
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_id    uuid;
    v_notif uuid;
BEGIN
    IF p_recipient_id IS NULL OR p_expires_at IS NULL OR p_expires_at <= pg_catalog.now()
       OR NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_recipient_id) THEN
        RETURN NULL;
    END IF;

    INSERT INTO public.notice_outbox (event_kind, event_id, recipient_id, payload, expires_at, urgency)
    VALUES (p_event_kind, p_event_id, p_recipient_id, p_payload, p_expires_at, p_urgency)
    ON CONFLICT (event_kind, event_id, recipient_id) DO NOTHING
    RETURNING id INTO v_id;

    IF v_id IS NULL THEN
        RETURN NULL;
    END IF;

    BEGIN
        SELECT n.id::text::uuid INTO v_notif FROM public.notifications n
         WHERE n.user_id = p_recipient_id AND n.created_at = pg_catalog.now() LIMIT 1;
        UPDATE public.notice_outbox SET notification_id = v_notif WHERE id = v_id;
    EXCEPTION WHEN invalid_text_representation THEN
        NULL;
    END;

    INSERT INTO public.notice_deliveries (outbox_id, channel, next_attempt_at)
    SELECT v_id, s.channel,
           CASE WHEN s.channel = 'whatsapp'
                THEN pg_catalog.now() + pg_catalog.make_interval(mins => s.whatsapp_delay_min)
                ELSE pg_catalog.now() END
      FROM public.notice_channel_settings s
     WHERE (s.channel <> 'whatsapp' OR p_urgency = 'urgent')
       -- chat_message: SOMENTE push (nunca envia e-mail nem WhatsApp)
       AND (p_event_kind <> 'chat_message' OR s.channel = 'push')
    ON CONFLICT (outbox_id, channel) DO NOTHING;

    RETURN v_id;
END;
$$;

-- Helper: destinatarios da empresa para um turno (dono + responsavel se houver)
CREATE OR REPLACE FUNCTION public.internal_company_job_recipients(p_company_id uuid, p_responsible_id uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT u_id AS user_id
  FROM (
    SELECT COALESCE(c.owner_id, c.id) AS u_id FROM public.companies c WHERE c.id = p_company_id
    UNION ALL
    SELECT p_responsible_id AS u_id WHERE p_responsible_id IS NOT NULL
  ) t
  WHERE u_id IS NOT NULL;
$$;

-- 4a. Trigger: Freela fez check-in ou check-out -> avisa Empresa/Encarregado (Push + E-mail)
CREATE OR REPLACE FUNCTION public.notice_on_application_presence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job record;
  v_rcp uuid;
  v_path text;
BEGIN
  IF NEW.worker_checkin_at IS NOT NULL AND OLD.worker_checkin_at IS NULL THEN
    SELECT * INTO v_job FROM public.internal_notice_job(NEW.job_id);
    v_path := '/company/jobs/' || NEW.job_id::text || '/candidates';
    FOR v_rcp IN
      SELECT r.user_id FROM public.internal_company_job_recipients(
        (SELECT company_id FROM public.jobs WHERE id = NEW.job_id),
        (SELECT responsible_id FROM public.jobs WHERE id = NEW.job_id)
      ) r
    LOOP
      PERFORM public.internal_enqueue_notice(
        'presence_checkin', NEW.id, v_rcp,
        pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', v_path),
        pg_catalog.now() + interval '6 hours', 'urgent'
      );
    END LOOP;
  END IF;

  IF NEW.worker_checkout_at IS NOT NULL AND OLD.worker_checkout_at IS NULL THEN
    SELECT * INTO v_job FROM public.internal_notice_job(NEW.job_id);
    v_path := '/company/jobs/' || NEW.job_id::text || '/candidates';
    FOR v_rcp IN
      SELECT r.user_id FROM public.internal_company_job_recipients(
        (SELECT company_id FROM public.jobs WHERE id = NEW.job_id),
        (SELECT responsible_id FROM public.jobs WHERE id = NEW.job_id)
      ) r
    LOOP
      PERFORM public.internal_enqueue_notice(
        'presence_checkout', NEW.id, v_rcp,
        pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', v_path),
        pg_catalog.now() + interval '24 hours', 'normal'
      );
    END LOOP;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_application_presence: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_application_presence ON public.applications;
CREATE TRIGGER trg_yy_notice_application_presence
  AFTER UPDATE OF worker_checkin_at, worker_checkout_at ON public.applications
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_application_presence();

-- 4b. Trigger: Freela respondeu confirmacao de presenca -> avisa Empresa/Encarregado (Push + E-mail)
CREATE OR REPLACE FUNCTION public.notice_on_attendance_responded()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job record;
  v_rcp uuid;
  v_path text;
BEGIN
  IF NEW.response IS NOT NULL AND OLD.response IS NULL THEN
    SELECT * INTO v_job FROM public.internal_notice_job(NEW.job_id);
    v_path := '/company/jobs/' || NEW.job_id::text || '/candidates';
    FOR v_rcp IN
      SELECT r.user_id FROM public.internal_company_job_recipients(
        (SELECT company_id FROM public.jobs WHERE id = NEW.job_id),
        (SELECT responsible_id FROM public.jobs WHERE id = NEW.job_id)
      ) r
    LOOP
      PERFORM public.internal_enqueue_notice(
        'attendance_responded', NEW.id, v_rcp,
        pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', v_path),
        pg_catalog.now() + interval '24 hours', 'normal'
      );
    END LOOP;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_attendance_responded: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_attendance_responded ON public.shift_attendance_confirmations;
CREATE TRIGGER trg_yy_notice_attendance_responded
  AFTER UPDATE OF response ON public.shift_attendance_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_attendance_responded();

-- 4c. Trigger: Turno alterado (data/horario/local) -> avisa freelas contratados (Push + E-mail)
CREATE OR REPLACE FUNCTION public.notice_on_job_updated()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_job record;
  v_app record;
BEGIN
  IF NEW.status IN ('open', 'in_progress') AND (
       NEW.start_date IS DISTINCT FROM OLD.start_date
    OR NEW.work_start_time IS DISTINCT FROM OLD.work_start_time
    OR NEW.work_end_time IS DISTINCT FROM OLD.work_end_time
    OR NEW.location IS DISTINCT FROM OLD.location
  ) THEN
    SELECT * INTO v_job FROM public.internal_notice_job(NEW.id);
    FOR v_app IN
      SELECT id, worker_id FROM public.applications
       WHERE job_id = NEW.id AND status IN ('hired', 'in_progress')
    LOOP
      PERFORM public.internal_enqueue_notice(
        'shift_updated',
        extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8'::uuid, NEW.id::text || ':' || to_char(pg_catalog.now(), 'YYYYMMDDHH24MI')),
        v_app.worker_id,
        pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', '/my-jobs'),
        pg_catalog.now() + interval '24 hours', 'urgent'
      );
    END LOOP;
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_job_updated: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_job_updated ON public.jobs;
CREATE TRIGGER trg_yy_notice_job_updated
  AFTER UPDATE OF start_date, work_start_time, work_end_time, location ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_job_updated();

-- 4d. Trigger: Nova mensagem no chat do turno -> SOMENTE PUSH para o lado oposto
CREATE OR REPLACE FUNCTION public.notice_on_chat_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_app record;
  v_job record;
  v_rcp uuid;
BEGIN
  SELECT a.id, a.job_id, a.worker_id, j.company_id, j.responsible_id
    INTO v_app
    FROM public."Conversation" c
    JOIN public.applications a ON a.id = c.application_uuid
    JOIN public.jobs j ON j.id = a.job_id
   WHERE c.id = NEW.conversationid
   LIMIT 1;

  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO v_job FROM public.internal_notice_job(v_app.job_id);

  IF NEW.senderid = v_app.worker_id::text THEN
    -- Freela mandou -> Push para empresa/encarregado
    FOR v_rcp IN
      SELECT r.user_id FROM public.internal_company_job_recipients(v_app.company_id, v_app.responsible_id) r
    LOOP
      PERFORM public.internal_enqueue_notice(
        'chat_message',
        extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8'::uuid, 'msg:' || NEW.id::text),
        v_rcp,
        pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', '/company/messages'),
        pg_catalog.now() + interval '2 hours', 'normal'
      );
    END LOOP;
  ELSE
    -- Empresa/encarregado mandou -> Push para freela
    PERFORM public.internal_enqueue_notice(
      'chat_message',
      extensions.uuid_generate_v5('6ba7b810-9dad-11d1-80b4-00c04fd430c8'::uuid, 'msg:' || NEW.id::text),
      v_app.worker_id,
      pg_catalog.jsonb_build_object('company_name', v_job.company_name, 'city', v_job.city, 'starts_at', v_job.starts_at, 'path', '/messages'),
      pg_catalog.now() + interval '2 hours', 'normal'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_chat_message: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_chat_message ON public."Message";
CREATE TRIGGER trg_yy_notice_chat_message
  AFTER INSERT ON public."Message"
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_chat_message();

-- 4e. Trigger: Convite de Elenco / conexao aceita -> Push + E-mail
CREATE OR REPLACE FUNCTION public.notice_on_team_connection()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cname text;
  v_owner uuid;
BEGIN
  SELECT name, COALESCE(owner_id, id) INTO v_cname, v_owner FROM public.companies WHERE id = NEW.company_id;
  IF TG_OP = 'INSERT' AND NEW.status = 'pending' THEN
    PERFORM public.internal_enqueue_notice(
      'team_invite', NEW.id, NEW.worker_id,
      pg_catalog.jsonb_build_object('company_name', v_cname, 'path', '/carteira'),
      pg_catalog.now() + interval '7 days', 'normal'
    );
  ELSIF TG_OP = 'UPDATE' AND NEW.status IN ('accepted', 'active') AND OLD.status = 'pending' AND v_owner IS NOT NULL THEN
    PERFORM public.internal_enqueue_notice(
      'team_invite', NEW.id, v_owner,
      pg_catalog.jsonb_build_object('company_name', v_cname, 'path', '/company/team'),
      pg_catalog.now() + interval '48 hours', 'normal'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_team_connection: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_team_connection ON public.team_connections;
CREATE TRIGGER trg_yy_notice_team_connection
  AFTER INSERT OR UPDATE OF status ON public.team_connections
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_team_connection();

-- 4f. Trigger: Indicacao de freela entre empresas -> Push + E-mail
CREATE OR REPLACE FUNCTION public.notice_on_worker_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cname text;
  v_owner uuid;
BEGIN
  SELECT name INTO v_cname FROM public.companies WHERE id = NEW.referring_company_id;
  SELECT COALESCE(owner_id, id) INTO v_owner FROM public.companies WHERE id = NEW.requesting_company_id;
  IF v_owner IS NOT NULL THEN
    PERFORM public.internal_enqueue_notice(
      'worker_referral', NEW.id, v_owner,
      pg_catalog.jsonb_build_object('company_name', v_cname, 'path', '/company/referrals'),
      pg_catalog.now() + interval '7 days', 'normal'
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notice_on_worker_referral: % %', SQLSTATE, SQLERRM;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_yy_notice_worker_referral ON public.worker_referrals;
CREATE TRIGGER trg_yy_notice_worker_referral
  AFTER INSERT ON public.worker_referrals
  FOR EACH ROW
  EXECUTE FUNCTION public.notice_on_worker_referral();

-- 5. Funcao agendada (a cada 5 min): lembretes automaticos do ciclo de vida do turno
--    24h antes | 30 min antes | 10 min antes | turno comecou sem check-in | turno acabou sem check-out/recibo | turno aberto sem confirmacao
CREATE OR REPLACE FUNCTION public.enqueue_shift_lifecycle_reminders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now      timestamptz := pg_catalog.now();
  v_enqueued integer := 0;
  r          record;
  v_start    timestamptz;
  v_end      timestamptz;
  v_rcp      uuid;
  v_comp_path text;
BEGIN
  -- A) Turnos com freelas contratados (hired/in_progress): 24h, 30m, 10m, check-in pendente, check-out pendente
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
    -- Combina data do turno (SP) + work_start_time (se houver)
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

    -- 2) 30 min antes (janela 20m..35m)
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

    -- 3) 10 min antes (janela 5m..15m)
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

    -- 4) Turno comecou (10..45 min apos inicio) e check-in ainda nao foi feito/confirmado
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

    -- 5) Turno terminou (10..90 min apos termino) e check-out/recibo ainda pendente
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

  -- B) Turno aberto criado ha >3h, faltando entre 2h e 24h para comecar, ainda SEM nenhum freela confirmado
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

  RETURN v_enqueued;
END;
$$;

-- 6. Agendar cron a cada 5 minutos
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'shift-lifecycle-reminders-5m') THEN
    PERFORM cron.unschedule('shift-lifecycle-reminders-5m');
  END IF;

  PERFORM cron.schedule(
    'shift-lifecycle-reminders-5m',
    '*/5 * * * *',
    $$SELECT public.enqueue_shift_lifecycle_reminders();$$
  );
END;
$cron$;

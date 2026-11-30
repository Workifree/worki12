# ADR-20261127 — Mensagens do Encarregado: escopo pelo seam do turno

## Status
PROPOSTO (gate do architect, 27/11/2026). Substitui a exclusão do chat na v1 da spec equipe-encarregados.

## Contexto

Pedido do dono: o Encarregado passa a ter Mensagens, mas só das conversas com freelas dos turnos que ele
opera (responsável ou cobertura). Nunca as de outros turnos nem as do Gestor. Nenhum dado pessoal do freela
além do que o chat já mostra. O Gestor continua vendo tudo.

Fatos conferidos no catálogo de produção em 27/11/2026 (somente leitura):

- **Modelo.** `"Conversation"(id text, createdat, islocked, application_uuid uuid NULL)`. Uma conversa por
  **candidatura** (par freela x turno), sem UNIQUE em `application_uuid` (só índice simples). 0 duplicatas
  hoje. 39 conversas para 9 pares empresa-freela. 16 delas são de candidatura `cancelled` e 11 de turno
  `deleted`. 0 conversas sem `application_uuid`. A repetição por turno vem do modelo, não de bug.
- **Acesso.** As 5 policies (`conversation_select/insert_participants`, `message_select/insert_participants`,
  `message_update_read_receipt`) passam por `can_access_conversation(text)` e `can_access_application(text)`
  (DEFINER, `search_path=''`). O lado empresa é `public.is_company_owner(j.company_id)`, ou seja, só Gestor.
  `can_access_application` só é usada por essas policies e por `can_access_conversation`.
- **Seam.** E2 a E5 já estão aplicadas: `is_job_owner(job)` chama
  `session_can_operate_job(company, responsible_id, data_local)`, que cobre Gestor, Encarregado confirmado
  responsável e cobertura ativa. `notification_recipients_for_job(job)` existe (dono, Gestores, operadores de
  organização e responsável confirmado; **não inclui quem cobre**).
- **Aviso.** `notify_new_message` (20261126000800) avisa só `jobs.company_id` quando o freela escreve.
- **Recibo de leitura.** O UPDATE de `read_at` permite marcar qualquer mensagem de outra pessoa. Com dois
  operadores do lado empresa, o Gestor que abre a conversa marca como "lida" a mensagem que o Encarregado
  mandou ao freela (duplo-check falso). O contador de não lidas do front usa `neq('senderid', eu)` e conta
  as mensagens do colega como não lidas. O defeito já existe com gerente e vira rotina com encarregado.
- **Front.** `/company/messages` está em `GESTOR_ONLY_ROUTES` e o item do menu tem `gestorOnly`.
  `CompanyMessages` filtra a lista por `getMyCompanies()` + `user.id`, que para o Encarregado não contém a
  company (o filtro esvaziaria a lista mesmo com a RLS liberada). O nome e a foto do freela, para o
  Encarregado, já vêm de `fillMissingWorkers` (cartões sem PII).

## Decisão

**Uma regra só: o lado empresa de uma conversa é quem passa em `is_job_owner(job_id da candidatura)`.**
Sem tabela nova, sem coluna nova, sem mudar o modelo de conversa por candidatura.

1. **RLS (migration).** Em `can_access_application`, trocar `public.is_company_owner(j.company_id)` por
   `public.is_job_owner(a.job_id)`. O Gestor continua passando (o primeiro ramo do seam é
   `is_company_owner`). O Encarregado passa só no turno de que é responsável ou que cobre na data. As 5
   policies herdam sem reescrita: ler, enviar, criar conversa a partir do turno e marcar leitura.
   Perder o turno ("Passar para...", fim da cobertura, remoção) corta o acesso ao histórico no próximo
   request. É intencional: o histórico pertence à company, não à pessoa.
2. **Recibo de leitura (mesma migration).** `message_update_read_receipt` passa a exigir lado oposto:
   quem é o freela da conversa só marca mensagem que não é dele; quem é do lado empresa só marca mensagem
   cujo `senderid` é o freela. Helper novo `conversation_worker_id(text)` (DEFINER, devolve só o uuid do
   freela de uma conversa que o chamador já acessa, NULL caso contrário).
3. **Aviso.** Em `notify_new_message`, mensagem do freela vai para
   `notification_recipients_for_job(job_id) ∪ {quem cobre o turno na data}`, menos o remetente, um INSERT
   por destinatário, mesmo link `/company/messages?conversation=<id>`. Mensagem do lado empresa segue indo
   só ao freela, assinada com o nome da EMPRESA (o freela não vê quem é o operador, como hoje).
4. **Front: rota e menu.** Tirar `/company/messages` de `GESTOR_ONLY_ROUTES` e o `gestorOnly` do item
   Mensagens. Encarregado não confirmado vê a lista vazia (o seam devolve zero), sem tela especial.
5. **Front: escopo da lista.** A lista é o que a RLS devolve, restrito a `job.company_id` = empresa corrente
   (`useCurrentCompany`). Remover o filtro por `getMyCompanies()`. Não lidas e "marcar como lida" filtram por
   `senderid = worker_id` da conversa, nunca `neq(eu)`.
6. **Front: agrupar por freela (só UI).** A lista mostra uma linha por freela (`worker_id`), com a prévia e as
   não lidas somadas de todas as conversas visíveis dele. Ao abrir, entra a conversa mais recente e um
   seletor de turno no cabeçalho troca entre as conversas do freela. Conversas de candidatura `cancelled` ou
   turno `deleted` **sem mensagem** não aparecem. Com mensagem, aparecem no seletor com o selo de status.
   O deep-link `?conversation=<id>` continua valendo (abre o freela daquela conversa).

## Consequências

### Positivas
- Um predicado, o mesmo dos turnos, das candidaturas e do pagamento. Nenhuma ancoragem escrita à mão.
- Vazamento entre encarregados fechado no banco, não no client: A não lê conversa de turno de B.
- PII: nada novo. O Encarregado não ganha `can_view_worker_profile`. O embed `workers` volta `null` e o
  nome/foto vêm dos cartões do Elenco ou do turno.
- Corrige o duplo-check falso e o contador errado que já existiam com gerente.

### Negativas / Trade-offs
- Encarregado que perde o turno perde também o histórico daquela conversa.
- Conversa iniciada por perfil (`WorkerPublicProfile`) sem turno operado pelo Encarregado não é criável por
  ele. Correto pela regra, mas o botão precisa avisar em vez de falhar.
- `read_at` continua sendo uma coluna só por mensagem: "lida pelo lado empresa", não por pessoa. Leitura
  individual por operador fica fora (exigiria tabela de leitura).
- O canal de presença `typing:<conversationId>` não passa por RLS (pré-existente, risco baixo: só "digitando").

## Alternativas rejeitadas
- **Filtro só no client.** A RLS do Gestor-only devolveria zero ao Encarregado; e alargar a RLS para a
  company inteira com filtro no front vaza conversa de outro encarregado. RLS é a primeira linha (Art. 4).
- **Alargar `can_access_application` com `is_company_member`.** Daria ao Encarregado todas as conversas da
  company, inclusive as do Gestor.
- **Remodelar a conversa por par empresa-freela.** Resolve a repetição, mas uma conversa única atravessaria
  turnos de encarregados diferentes e precisaria de RLS por mensagem. Migração de dados e mais risco para um
  problema que é de apresentação.
- **Policy nova só para o Encarregado ao lado da atual.** Duas policies permissivas para a mesma pergunta
  repetem o erro que E0 a E3 eliminaram.

## Migration (esboço)

Arquivo: `supabase/migrations/20261205000500_mensagens_do_encarregado.sql` (repo vai até `20261204000300`;
número reservado com folga para os dois agentes em paralelo; confirmar antes de criar).

```sql
BEGIN;
-- 0. Pre-condicao: corpo vigente usa is_company_owner; seam existe.
DO $$ BEGIN
  IF to_regprocedure('public.is_job_owner(uuid)') IS NULL
     OR to_regprocedure('public.notification_recipients_for_job(uuid)') IS NULL
     OR position('is_company_owner(j.company_id)' IN
        pg_get_functiondef('public.can_access_application(text)'::regprocedure)) = 0
  THEN RAISE EXCEPTION 'PRE-CONDICAO: chat difere de 20261126000800. HALT.'; END IF;
END $$;

-- 1. Lado empresa = quem opera o turno.
CREATE OR REPLACE FUNCTION public.can_access_application(p_application_id text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR p_application_id IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.applications a
     WHERE a.id::text = p_application_id
       AND (a.worker_id = v_uid
            OR (a.job_id IS NOT NULL AND public.is_job_owner(a.job_id))));
END; $$;

-- 2. Freela da conversa (so para quem ja acessa a conversa).
CREATE OR REPLACE FUNCTION public.conversation_worker_id(p_conversation_id text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.worker_id FROM public."Conversation" c
    JOIN public.applications a ON a.id = c.application_uuid
   WHERE c.id = p_conversation_id
     AND public.can_access_conversation(p_conversation_id);
$$;
REVOKE ALL ON FUNCTION public.conversation_worker_id(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conversation_worker_id(text) TO authenticated, service_role;

-- 3. Recibo de leitura: so o lado oposto marca.
DROP POLICY IF EXISTS message_update_read_receipt ON public."Message";
CREATE POLICY message_update_read_receipt ON public."Message" FOR UPDATE TO authenticated
  USING (public.can_access_conversation(conversationid)
         AND senderid IS DISTINCT FROM (SELECT auth.uid())::text
         AND ( (public.conversation_worker_id(conversationid) = (SELECT auth.uid())
                AND senderid IS DISTINCT FROM public.conversation_worker_id(conversationid)::text)
            OR (public.conversation_worker_id(conversationid) IS DISTINCT FROM (SELECT auth.uid())
                AND senderid = public.conversation_worker_id(conversationid)::text) ))
  WITH CHECK (public.can_access_conversation(conversationid));
-- trg_message_update_read_only continua garantindo que so read_at muda.

-- 4. Aviso: freela -> quem opera o turno (Gestores, responsavel confirmado, cobertura ativa).
--    CREATE OR REPLACE public.notify_new_message() mantendo DEFINER, search_path, EXCEPTION/RAISE WARNING:
--    ramo do freela:
--      INSERT INTO public.notifications (user_id, type, title, message, link, read_at, created_at)
--      SELECT r, 'message', 'Nova mensagem de '||COALESCE(v_sender_name,'Alguém'), left(NEW.content,100),
--             '/company/messages?conversation='||NEW.conversationid, NULL, now()
--        FROM ( SELECT public.notification_recipients_for_job(v_job_id) AS r
--               UNION
--               SELECT rc.to_user_id FROM public.responsibility_coverages rc
--                 JOIN public.jobs j ON j.id = v_job_id
--                WHERE rc.company_id = j.company_id AND rc.from_user_id = j.responsible_id
--                  AND rc.revoked_at IS NULL
--                  AND (j.start_date AT TIME ZONE 'America/Sao_Paulo')::date BETWEEN rc.starts_on AND rc.ends_on
--                  AND public.internal_company_confirmed_operator(j.company_id, rc.to_user_id) ) d
--       WHERE r IS NOT NULL AND r::text <> NEW.senderid
--      ON CONFLICT DO NOTHING;
--    ramo empresa: inalterado (destinatario = freela, nome = empresa).

-- 5. Verificacao: so as 5 policies de chat; can_access_application cita is_job_owner;
--    notify_new_message cita notification_recipients_for_job; conversation_worker_id sem EXECUTE p/ anon.
COMMIT;
-- DOWN: reexecutar o bloco "2. Chat" de 20261126000800 e o can_access_application vigente
--       (is_company_owner(j.company_id)); recriar message_update_read_receipt com
--       (senderid IS DISTINCT FROM auth.uid()::text AND can_access_conversation(conversationid));
--       DROP FUNCTION IF EXISTS public.conversation_worker_id(text).
```

Sem tabela nova, sem índice, sem `CASCADE`, sem toque em saldo (Article 8 intacto). Reversível.

## Riscos e testes obrigatórios
- **Vazamento entre encarregados:** A e B confirmados, turno de B. A não lê nem insere Message/Conversation,
  não recebe Realtime (postgres_changes respeita RLS) e não recebe aviso.
- **Gestor:** continua lendo tudo da company (regressão).
- **Cobertura:** C cobre B no dia X: acessa só turnos de B com data local em X; no dia seguinte, zero.
- **Não confirmado / removido:** zero conversas, sem erro.
- **Conversa sem `job_id` / candidatura apagada:** lado empresa falha fechado; freela mantém acesso.
- **Recibo:** Gestor abre conversa com mensagem do Encarregado ao freela: `read_at` dela não muda.
- **Aviso:** freela escreve em turno do Encarregado: Encarregado e Gestores recebem um aviso cada; o
  remetente nunca recebe.

## Divisão do trabalho
**Backend (harness-builder):** a migration acima; `types/index.ts` não muda.

**Frontend (harness-builder ou frontend-builder):**
- `frontend/src/lib/navigation.ts` e `navigation.test.ts`: tirar `/company/messages` de `GESTOR_ONLY_ROUTES`
  e o `gestorOnly` do item. **Colide com o agente de Equipe/lojas**, que também edita este arquivo: aplicar
  depois do merge dele, ou limitar a edição a essas duas linhas.
- `frontend/src/pages/company/CompanyMessages.tsx`: escopo por empresa corrente, não lidas por `worker_id`,
  agrupar por freela, esconder canceladas/apagadas sem mensagem, seletor de turno.
- `CompanyJobCandidates.tsx` / `WorkerPublicProfile.tsx`: erro de RLS ao criar conversa vira mensagem clara
  ("este turno não é seu").
- Testes: `GestorRouteGuard.test.tsx`, `tempoRealEmpresa.test.tsx`, copiloto `routes.ts` / guia `rotas.ts`
  (conferir se marcam a rota como só do Gestor).

**Sem colisão** com o agente de relatório (`orderReportService`, `CompanyOrdersReport`).

## Referências
- `supabase/migrations/20261126000800_nivel_chat_gerente_e_elenco.sql` (guarda de pré-condição que esta
  decisão substitui conscientemente)
- `supabase/migrations/20261126000300_aviso_de_chat_rota_da_empresa.sql` (gap de destinatários registrado)
- ADR-20261123-responsavel-efetivo-derivado-no-seam, ADR-20261123-encarregado-confirmado-e-pii

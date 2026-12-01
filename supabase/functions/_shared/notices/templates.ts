// Texto dos avisos (Push + E-mail). Conteudo MINIMO (LGPD): empresa, dia/hora, cidade e link.
// Nunca CPF, PIX, valor, endereco completo ou nome de terceiro.
// Ciencia de push: titulo curto (<45 chars), ate 1 emoji estrategico, linguagem natural e CTA claro.

export type NoticeEventKind =
    | 'shift_call_target'
    | 'sos_call_target'
    | 'attendance_request'
    | 'shift_cancelled'
    | 'payment_recorded'
    | 'shift_accepted'
    | 'team_member_waiting'
    | 'presence_checkin'
    | 'presence_checkout'
    | 'attendance_responded'
    | 'shift_updated'
    | 'chat_message'
    | 'team_invite'
    | 'worker_referral'
    | 'certification_expiring'
    | 'shift_reminder_24h'
    | 'shift_reminder_30m'
    | 'shift_reminder_10m'
    | 'shift_started_checkin'
    | 'shift_ended_checkout'
    | 'unconfirmed_shift_nudge'
    | 'shift_reminder_2h'
    | 'morning_of_shift_brief'
    | 'payment_pending_nudge'
    | 'review_reminder'
    | 'call_expiring_soon'
    | 'onboarding_incomplete_nudge'
    | 'reengagement_weekly';

export interface NoticePayload {
    company_name?: string | null;
    starts_at?: string | null;
    city?: string | null;
    path?: string | null;
}

export interface NoticeText {
    title: string;
    body: string;
    cta: string;
    path: string;
    /** Titulo limpo para assunto de e-mail (sem emoji excessivo). */
    emailSubject?: string;
}

const TZ = 'America/Sao_Paulo';

export function safePath(path: unknown): string {
    return typeof path === 'string' && /^\/([A-Za-z0-9_-][A-Za-z0-9_/-]*)?$/.test(path) ? path : '/';
}

// Caracteres de controle (quebra de linha no assunto etc.) viram espaco.
const clean = (value: string | null | undefined, max: number) =>
    (value ?? '').replace(/\p{Cc}+/gu, ' ').trim().slice(0, max);

export function formatWhen(startsAt: string | null | undefined): { day: string; time: string } {
    const date = startsAt ? new Date(startsAt) : null;
    if (!date || Number.isNaN(date.getTime())) return { day: 'data a confirmar', time: '' };
    const day = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(date);
    const time = new Intl.DateTimeFormat('pt-BR', {
        timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(date);
    return { day, time: time === '00:00' ? '' : time };
}

export function noticeText(kind: NoticeEventKind, payload: NoticePayload): NoticeText {
    const company = clean(payload.company_name, 80) || 'Uma empresa';
    const city = clean(payload.city, 60);
    const { day, time } = formatWhen(payload.starts_at);
    const when = `${day}${time ? ` às ${time}` : ''}`;
    const where = city ? ` (${city})` : '';
    const path = safePath(payload.path);
    const forCompany = path.startsWith('/company/');

    switch (kind) {
        case 'shift_call_target':
            return {
                path,
                cta: 'Ver turno agora',
                title: '🔔 Novo chamado de turno',
                emailSubject: `Novo chamado de turno: ${company}`,
                body: `${company} chamou você para um turno em ${when}${where}. Quem aceitar primeiro garante a vaga — toque para responder.`,
            };
        case 'sos_call_target':
            return {
                path,
                cta: 'Ver turno urgente',
                title: '⚡ Turno urgente disponível',
                emailSubject: `Turno urgente: ${company}`,
                body: `${company} precisa de reforço rápido em ${when}${where}. Abra o Workyn agora para ver e aceitar.`,
            };
        case 'attendance_request':
            return {
                path,
                cta: 'Confirmar presença',
                title: '✅ Confirme sua presença',
                emailSubject: `Confirme sua presença: ${company}`,
                body: `${company} pediu sua confirmação para o turno de ${when}${where}. Leva 1 toque no Workyn.`,
            };
        case 'shift_cancelled':
            return forCompany
                ? {
                    path,
                    cta: 'Ver turno',
                    title: '⚠️ Cancelamento no turno',
                    emailSubject: `Cancelamento no turno de ${when}`,
                    body: `Um freela cancelou a participação no turno de ${when}. Abra o Workyn para chamar outro profissional rapidinho.`,
                }
                : {
                    path,
                    cta: 'Ver meus turnos',
                    title: 'Turno cancelado',
                    emailSubject: `Turno cancelado: ${company}`,
                    body: `O turno de ${when} com ${company} foi cancelado pela empresa. Abra o Workyn para conferir sua agenda.`,
                };
        case 'payment_recorded':
            return {
                path,
                cta: 'Conferir recibo',
                title: '💸 Pagamento registrado',
                emailSubject: `Pagamento registrado: ${company}`,
                body: `${company} registrou o pagamento do seu turno de ${day}. Abra o Workyn para conferir e confirmar seu recibo.`,
            };
        case 'shift_accepted':
            return {
                path,
                cta: 'Ver turno',
                title: '🎉 Vaga preenchida no turno',
                emailSubject: `Vaga preenchida no turno de ${when}`,
                body: `Boa! Um freela aceitou e garantiu presença no turno de ${when}${where}. Confira no Workyn.`,
            };
        case 'team_member_waiting':
            return {
                path,
                cta: 'Liberar na Equipe',
                title: '👤 Novo membro aguardando aprovação',
                emailSubject: `Confirme novo membro da equipe — ${company}`,
                body: `Um encarregado convidado entrou em ${company} e só aguarda sua liberação no Workyn para começar a operar.`,
            };

        // --- Novos eventos em tempo real ---
        case 'presence_checkin':
            return {
                path,
                cta: 'Confirmar chegada',
                title: '📍 Freela chegou no local',
                emailSubject: `Chegada registrada no turno de ${when}`,
                body: `Um freela declarou chegada no turno de ${when}${where}. Abra o painel Hoje no Workyn para confirmar.`,
            };
        case 'presence_checkout':
            return {
                path,
                cta: 'Conferir saída',
                title: '🏁 Saída registrada no turno',
                emailSubject: `Saída registrada no turno de ${day}`,
                body: `Um freela registrou a saída do turno de ${day}. Confira as horas trabalhadas e feche o recibo no Workyn.`,
            };
        case 'attendance_responded':
            return {
                path,
                cta: 'Ver confirmações',
                title: '👍 Presença respondida',
                emailSubject: `Confirmação respondida no turno de ${when}`,
                body: `Um freela respondeu ao pedido de confirmação do turno de ${when}. Veja quem já está garantido no Workyn.`,
            };
        case 'shift_updated':
            return {
                path,
                cta: 'Ver alterações',
                title: '🔄 Turno atualizado',
                emailSubject: `Turno atualizado: ${company}`,
                body: `${company} atualizou informações do turno de ${when}${where}. Dê uma olhada no Workyn antes de sair.`,
            };
        case 'chat_message':
            return {
                path,
                cta: 'Responder no chat',
                title: '💬 Nova mensagem no turno',
                emailSubject: `Nova mensagem no turno`,
                body: forCompany
                    ? `Um freela mandou mensagem sobre o turno de ${when}. Toque para responder direto no Workyn.`
                    : `${company} mandou uma mensagem sobre o turno de ${when}. Toque para responder no Workyn.`,
            };
        case 'team_invite':
            return forCompany
                ? {
                    path,
                    cta: 'Ver Elenco',
                    title: '🤝 Novo freela no seu Elenco',
                    emailSubject: `Novo freela entrou no seu Elenco`,
                    body: `Um profissional aceitou o convite e agora faz parte do seu Elenco de confiança no Workyn.`,
                }
                : {
                    path,
                    cta: 'Ver convite',
                    title: '🤝 Convite para Elenco',
                    emailSubject: `Convite de Elenco: ${company}`,
                    body: `${company} adicionou você ao Elenco de confiança. Abra o Workyn para aceitar e receber chamados primeiro.`,
                };
        case 'worker_referral':
            return {
                path,
                cta: 'Ver indicação',
                title: '⭐ Nova indicação de freela',
                emailSubject: `Você recebeu uma indicação de freela`,
                body: `Uma empresa parceira indicou um profissional de confiança para você. Confira o perfil no Workyn.`,
            };
        case 'certification_expiring':
            return {
                path,
                cta: 'Atualizar perfil',
                title: '📋 Certificação perto de vencer',
                emailSubject: `Sua certificação está perto de vencer`,
                body: `Uma certificação do seu perfil está próxima do vencimento. Atualize no Workyn para continuar sendo chamado.`,
            };

        // --- Lembretes automáticos do ciclo de vida do turno ---
        case 'shift_reminder_24h':
            return forCompany
                ? {
                    path,
                    cta: 'Conferir escala',
                    title: '📅 Turno amanhã — confira sua escala',
                    emailSubject: `Lembrete: turno amanhã (${when})`,
                    body: `Seu turno de amanhã (${when}) está chegando. Entre no Workyn para checar quem já confirmou presença.`,
                }
                : {
                    path,
                    cta: 'Ver meu turno',
                    title: '📅 Seu turno é amanhã!',
                    emailSubject: `Lembrete: seu turno amanhã em ${company}`,
                    body: `Tudo certo para amanhã? Seu turno em ${company} começa em ${when}${where}. Abra o Workyn para conferir os detalhes.`,
                };
        case 'shift_reminder_30m':
            return forCompany
                ? {
                    path,
                    cta: 'Abrir painel Hoje',
                    title: '⏰ Turno começa em 30 minutos',
                    emailSubject: `Seu turno começa em 30 min (${when})`,
                    body: `Falta meia hora para o turno de ${when}. Deixe o painel Hoje aberto no Workyn para acompanhar as chegadas.`,
                }
                : {
                    path,
                    cta: 'Preparar check-in',
                    title: '⏰ Falta 30 min para o seu turno',
                    emailSubject: `Faltam 30 min: turno em ${company}`,
                    body: `Já está a caminho? Seu turno em ${company} começa às ${time || 'horário combinado'}${where}. Deixe o Workyn pronto para o check-in.`,
                };
        case 'shift_reminder_10m':
            return forCompany
                ? {
                    path,
                    cta: 'Acompanhar chegadas',
                    title: '🚀 Turno começa em 10 min',
                    emailSubject: `Faltam 10 min para o turno (${when})`,
                    body: `Tudo pronto? O turno de ${when} começa em 10 minutos. Entre no Workyn para confirmar quem chegar.`,
                }
                : {
                    path,
                    cta: 'Fazer check-in',
                    title: '🚀 Seu turno começa em 10 min!',
                    emailSubject: `Começa em 10 min: turno em ${company}`,
                    body: `Chegando em ${company}? Assim que pisar no local, abra o Workyn e registre seu check-in para garantir suas horas.`,
                };
        case 'shift_started_checkin':
            return forCompany
                ? {
                    path,
                    cta: 'Confirmar presença agora',
                    title: '📍 Turno começou — confirme chegadas',
                    emailSubject: `Turno iniciado (${when}): confirme a presença`,
                    body: `O turno de ${when} já começou e ainda há chegada sem confirmação. Entre no Workyn agora para registrar a presença.`,
                }
                : {
                    path,
                    cta: 'Registrar chegada agora',
                    title: '📍 O turno começou — faça check-in',
                    emailSubject: `Faça seu check-in no turno de ${company}`,
                    body: `Seu turno de ${when} em ${company} já começou e seu check-in ainda não foi registrado. Entre no Workyn agora para marcar chegada.`,
                };
        case 'shift_ended_checkout':
            return forCompany
                ? {
                    path,
                    cta: 'Fechar turno e recibo',
                    title: '🏁 Turno finalizado — feche a saída',
                    emailSubject: `Turno de ${day} finalizado — registre saída e recibo`,
                    body: `O turno de ${day} já terminou. Entre no Workyn para confirmar a saída e registrar o recibo de pagamento.`,
                }
                : {
                    path,
                    cta: 'Registrar saída agora',
                    title: '🏁 Turno terminou — faça check-out',
                    emailSubject: `Registre sua saída do turno em ${company}`,
                    body: `Bom trabalho! Seu turno em ${company} terminou. Registre o check-out no Workyn para fechar suas horas reais.`,
                };
        case 'unconfirmed_shift_nudge':
            return {
                path,
                cta: 'Chamar freelas agora',
                title: '⚡ Turno ainda sem confirmação',
                emailSubject: `Atenção: turno de ${when} ainda sem freela confirmado`,
                body: `Seu turno de ${when} está chegando e ainda tem vaga sem confirmação. Entre no Workyn para chamar mais pessoas do Elenco ou acionar o SOS.`,
            };

        // --- Gatilhos comportamentais e de retenção ---
        case 'shift_reminder_2h':
            return forCompany
                ? {
                    path,
                    cta: 'Abrir painel Hoje',
                    title: '🧭 Turno em 2h — tudo pronto?',
                    emailSubject: `Faltam 2h para o turno (${when})`,
                    body: `Seu turno de ${when} começa em 2 horas. Dê uma olhada rápida no painel Hoje para garantir que o time está fechado.`,
                }
                : {
                    path,
                    cta: 'Ver detalhes do turno',
                    title: '🧭 Faltam 2h para o seu turno',
                    emailSubject: `Faltam 2h: seu turno em ${company}`,
                    body: `Hora de se organizar para sair tranquilo! Seu turno em ${company} começa em ${when}${where}. Confira endereço e briefing no Workyn.`,
                };
        case 'morning_of_shift_brief':
            return forCompany
                ? {
                    path,
                    cta: 'Ver agenda de hoje',
                    title: '☀️ Agenda de hoje pronta',
                    emailSubject: `Bom dia! Você tem turno hoje (${when})`,
                    body: `Bom dia! Seu turno de hoje começa às ${time || 'horário combinado'}. Abra o painel Hoje no Workyn para acompanhar sua equipe.`,
                }
                : {
                    path,
                    cta: 'Ver meu turno de hoje',
                    title: '☀️ Hoje tem turno!',
                    emailSubject: `Bom dia! Seu turno hoje em ${company}`,
                    body: `Bom dia! Lembrete rápido: seu turno em ${company} é hoje às ${time || 'horário combinado'}${where}. Qualquer imprevisto, avise antes pelo Workyn.`,
                };
        case 'payment_pending_nudge':
            return forCompany
                ? {
                    path,
                    cta: 'Registrar recibo',
                    title: '💰 Recibo pendente do turno',
                    emailSubject: `Falta registrar o pagamento do turno de ${day}`,
                    body: `O turno de ${day} já foi concluído e o pagamento ainda não foi registrado. Lance o recibo no Workyn para manter o financeiro em dia.`,
                }
                : {
                    path,
                    cta: 'Confirmar recebimento',
                    title: '💰 Confirme seu recebimento',
                    emailSubject: `Confirme o recibo do turno em ${company}`,
                    body: `${company} já registrou seu pagamento do turno de ${day}. Confirme em 1 toque no Workyn para guardar seu comprovante de renda.`,
                };
        case 'review_reminder':
            return forCompany
                ? {
                    path,
                    cta: 'Avaliar agora',
                    title: '⭐ Como foi o freela no turno?',
                    emailSubject: `Avalie o turno de ${day} no Workyn`,
                    body: `Leva 10 segundos: avalie como foi o trabalho no turno de ${day}. Sua nota ajuda a montar um Elenco cada vez mais forte.`,
                }
                : {
                    path,
                    cta: 'Avaliar empresa',
                    title: '⭐ Como foi o turno?',
                    emailSubject: `Como foi trabalhar em ${company}?`,
                    body: `Leva 10 segundos: avalie sua experiência no turno de ${day} com ${company}. Sua opinião fortalece a comunidade Workyn.`,
                };
        case 'call_expiring_soon':
            return forCompany
                ? {
                    path,
                    cta: 'Ampliar chamado',
                    title: '⏳ Chamado perto de encerrar',
                    emailSubject: `Seu chamado para ${when} está quase vencendo`,
                    body: `O chamado do turno de ${when} está perto de encerrar com vaga ainda aberta. Abra o Workyn para chamar mais pessoas ou acionar o SOS.`,
                }
                : {
                    path,
                    cta: 'Garantir vaga agora',
                    title: '⏳ Última chance para o turno',
                    emailSubject: `Última chance: turno em ${company} (${when})`,
                    body: `O chamado de ${company} para ${when}${where} está quase encerrando. Toque para abrir o Workyn se quiser pegar a vaga.`,
                };
        case 'onboarding_incomplete_nudge':
            return forCompany
                ? {
                    path,
                    cta: 'Criar primeiro turno',
                    title: '✨ Falta só o primeiro turno',
                    emailSubject: `Sua conta no Workyn está pronta para o 1º turno`,
                    body: `Tudo pronto por aqui! Crie seu primeiro turno ou convide seus freelas de confiança em menos de 2 minutos no Workyn.`,
                }
                : {
                    path,
                    cta: 'Completar perfil',
                    title: '✨ Complete seu perfil no Workyn',
                    emailSubject: `Complete seu perfil e comece a receber turnos`,
                    body: `Falta só cadastrar sua chave PIX e sua disponibilidade no Workyn para ficar pronto e ser chamado primeiro pelas empresas.`,
                };
        case 'reengagement_weekly':
            return forCompany
                ? {
                    path,
                    cta: 'Montar escala com IA',
                    title: '🔥 Escala da semana pronta?',
                    emailSubject: `Monte sua escala da semana em segundos no Workyn`,
                    body: `O movimento dos próximos dias está chegando. Peça para a IA do Workyn montar sua escala e avise seu Elenco em 1 toque.`,
                }
                : {
                    path,
                    cta: 'Atualizar dias livres',
                    title: '🔥 Atualize seus dias livres',
                    emailSubject: `Vai poder trabalhar nos próximos dias?`,
                    body: `Marque os dias em que está disponível no Workyn para aparecer no topo quando as empresas chamarem para novos turnos.`,
                };
    }
}

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function renderEmail(
    kind: NoticeEventKind, payload: NoticePayload,
    options: { appUrl: string; unsubscribePageUrl: string; senderAddress?: string },
): { subject: string; html: string; text: string } {
    const t = noticeText(kind, payload);
    const company = clean(payload.company_name, 80);
    const forCompany = t.path.startsWith('/company/');
    const subject = t.emailSubject ?? (company && !forCompany ? `${t.title}: ${company}` : t.title);
    const link = `${options.appUrl.replace(/\/+$/, '')}${t.path}`;
    const accent = forCompany ? '#2563EB' : '#00A651';
    const badgeLabel = forCompany ? 'PARA SUA OPERAÇÃO' : 'SEU TURNO NO WORKYN';
    const address = options.senderAddress ? ` · ${options.senderAddress}` : '';

    const html = `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:24px 12px;background:#F4F4F0;font-family:Arial,Helvetica,sans-serif;color:#0F172A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto">
<tr><td style="background:#0F172A;border:2px solid #000000;border-bottom:none;border-radius:16px 16px 0 0;padding:16px 24px">
<span style="font-size:18px;font-weight:900;letter-spacing:1px;color:#FFFFFF">WORKYN.</span>
<span style="display:inline-block;margin-left:10px;padding:3px 8px;background:${accent};color:#FFFFFF;font-size:10px;font-weight:800;letter-spacing:0.6px;border-radius:999px">${badgeLabel}</span>
</td></tr>
<tr><td style="background:#FFFFFF;border:2px solid #000000;border-radius:0 0 16px 16px;padding:24px">
<h1 style="margin:0 0 12px;font-size:21px;line-height:1.25;font-weight:900;color:#0F172A">${escapeHtml(t.title)}</h1>
<p style="margin:0 0 22px;font-size:15px;line-height:1.6;color:#334155">${escapeHtml(t.body)}</p>
<a href="${escapeHtml(link)}" style="display:inline-block;background:${accent};color:#FFFFFF;border:2px solid #000000;border-radius:12px;padding:13px 24px;font-size:14px;font-weight:900;text-transform:uppercase;text-decoration:none;letter-spacing:0.5px">${escapeHtml(t.cta)}</a>
</td></tr>
<tr><td style="padding:18px 4px 0;font-size:12px;line-height:1.6;color:#64748B">
Você recebeu este aviso por causa de uma atividade no Workyn${escapeHtml(address)}.<br>
<a href="${escapeHtml(options.unsubscribePageUrl)}" style="color:#475569">Não quero mais receber avisos por e-mail</a>
</td></tr></table></body></html>`;

    const text = `${t.title}\n\n${t.body}\n\n${t.cta}: ${link}\n\n` +
        `Não quero mais receber avisos por e-mail: ${options.unsubscribePageUrl}${address}`;
    return { subject, html, text };
}

// Shared email utility using Resend API
// Set RESEND_API_KEY in Supabase secrets

const RESEND_API_URL = 'https://api.resend.com/emails';
const FROM_EMAIL = Deno.env.get('NOTICE_EMAIL_FROM') ?? 'Workyn <avisos@workyn.app>';
const APP_URL = Deno.env.get('APP_URL') ?? 'https://www.workyn.app';

interface EmailPayload {
    to: string;
    subject: string;
    html: string;
}

export async function sendEmail(payload: EmailPayload): Promise<boolean> {
    const apiKey = Deno.env.get('RESEND_API_KEY');
    if (!apiKey) {
        console.warn('RESEND_API_KEY not set, skipping email send');
        return false;
    }

    try {
        const res = await fetch(RESEND_API_URL, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${apiKey}`,
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify({
                from: FROM_EMAIL,
                to: payload.to,
                subject: payload.subject,
                html: payload.html,
            }),
        });

        if (!res.ok) {
            const err = await res.text();
            console.error('Email send failed:', err);
            return false;
        }

        return true;
    } catch (error) {
        console.error('Email send error:', error);
        return false;
    }
}

// HTML escaping to prevent XSS in email clients
export function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function wrapHtml(title: string, body: string): string {
    return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head><body style="margin:0;padding:24px 12px;background:#F4F4F0;font-family:Arial,Helvetica,sans-serif;color:#111111"><div style="max-width:540px;margin:0 auto;background:#ffffff;border:2px solid #111111;border-radius:16px;padding:24px">${body}<p style="color:#666666;margin:24px 0 0;font-size:12px;border-top:1px solid #e5e7eb;padding-top:14px">Workyn — Gestão de freelas, presença e diárias em um só lugar.</p></div></body></html>`;
}

// Email templates

export function hiredEmail(workerName: string, jobTitle: string, companyName: string): EmailPayload {
    const w = escapeHtml(workerName);
    const j = escapeHtml(jobTitle);
    const c = escapeHtml(companyName);
    const subject = `Turno confirmado! — ${j}`;
    return {
        to: '', // filled by caller
        subject,
        html: wrapHtml(
            subject,
            `<h1 style="margin:0 0 12px;color:#00A651;font-size:22px">Parabéns, ${w}!</h1>
             <p style="margin:0 0 12px;font-size:15px;line-height:1.5">Você foi confirmado para o turno <strong>${j}</strong> da empresa <strong>${c}</strong>.</p>
             <p style="margin:0 0 18px;font-size:15px;line-height:1.5">Acesse o Workyn para ver os detalhes e fazer o check-in no dia do turno.</p>
             <a href="${APP_URL}/my-jobs" style="display:inline-block;background:#00A651;color:#ffffff;border:2px solid #111111;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:bold">Ver Meus Turnos</a>`,
        ),
    };
}

export function paymentReceivedEmail(workerName: string, amount: string, jobTitle: string): EmailPayload {
    const w = escapeHtml(workerName);
    const a = escapeHtml(amount);
    const j = escapeHtml(jobTitle);
    const subject = `Pagamento registrado: R$ ${a}`;
    return {
        to: '',
        subject,
        html: wrapHtml(
            subject,
            `<h1 style="margin:0 0 12px;color:#00A651;font-size:22px">Pagamento registrado!</h1>
             <p style="margin:0 0 18px;font-size:15px;line-height:1.5">Olá ${w}, a empresa registrou o pagamento de <strong>R$ ${a}</strong> pelo turno <strong>${j}</strong>. Abra o Workyn para conferir e confirmar o recibo.</p>
             <a href="${APP_URL}/recebimentos" style="display:inline-block;background:#00A651;color:#ffffff;border:2px solid #111111;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:bold">Ver Meus Recebimentos</a>`,
        ),
    };
}

export function depositConfirmedEmail(companyName: string, amount: string): EmailPayload {
    const c = escapeHtml(companyName);
    const a = escapeHtml(amount);
    const subject = `Depósito confirmado: R$ ${a}`;
    return {
        to: '',
        subject,
        html: wrapHtml(
            subject,
            `<h1 style="margin:0 0 12px;color:#2563EB;font-size:22px">Depósito confirmado!</h1>
             <p style="margin:0;font-size:15px;line-height:1.5">Olá ${c}, seu depósito de <strong>R$ ${a}</strong> foi confirmado.</p>`,
        ),
    };
}

export function newApplicationEmail(companyName: string, workerName: string, jobTitle: string): EmailPayload {
    const c = escapeHtml(companyName);
    const w = escapeHtml(workerName);
    const j = escapeHtml(jobTitle);
    const subject = `${w} aceitou seu convite: ${j}`;
    return {
        to: '',
        subject,
        html: wrapHtml(
            subject,
            `<h1 style="margin:0 0 12px;color:#2563EB;font-size:22px">Convite aceito!</h1>
             <p style="margin:0 0 12px;font-size:15px;line-height:1.5">Olá ${c}, <strong>${w}</strong> aceitou o convite para o turno <strong>${j}</strong>.</p>
             <p style="margin:0 0 18px;font-size:15px;line-height:1.5">Acesse o Workyn para ver os detalhes do turno.</p>
             <a href="${APP_URL}/company/jobs" style="display:inline-block;background:#2563EB;color:#ffffff;border:2px solid #111111;padding:12px 24px;border-radius:12px;text-decoration:none;font-weight:bold">Ver Turnos</a>`,
        ),
    };
}

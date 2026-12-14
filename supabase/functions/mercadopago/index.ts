// Edge Function "mercadopago" — assinatura mensal do English Smart
//
// Chamadas do site (com o login do aluno no cabeçalho Authorization):
//   { acao: 'criar', email?, voltar? }  → cria a assinatura no Mercado Pago e devolve o link de pagamento
//   { acao: 'sincronizar' }             → consulta o Mercado Pago e atualiza o acesso do aluno
//   { acao: 'cancelar' }                → cancela a renovação (o acesso continua até o fim do mês pago)
//   { acao: 'criar', plano: 'mensal' | 'anual' } → cartão: cobra todo mês ou todo ano
//   { acao: 'pix', email?, plano?, cupom? }       → gera um Pix que libera 30 dias (mensal) ou 365 dias (anual)
//   { acao: 'pix_status', id }          → confere se o Pix foi pago
//   { acao: 'configuracao' }            → (só admin) o que já está configurado para cobrar
//   { acao: 'fatura_pix', id }          → escola/professor: Pix da fatura da instituição
//   { acao: 'fatura_cartao', id, voltar } → escola/professor: link de pagamento (cartão) da fatura
//   { acao: 'fatura_status', id }       → confere se a fatura foi paga
//   { acao: 'mp_conectar' }             → professor independente: link para conectar a conta Mercado Pago (OAuth)
//   { acao: 'turma_pix', turma }        → aluno: Pix da mensalidade de uma turma em que o aluno paga o professor
//   { acao: 'turma_cartao', turma, voltar } → aluno: link de pagamento (cartão) da mensalidade da turma
//   { acao: 'turma_status', turma }     → confere se a mensalidade da turma foi paga
//
// Repasse ao professor (Split de Pagamentos 1:1): o pagamento é criado com o token da conta do professor
// e a taxa da plataforma vai em application_fee (Pix) ou marketplace_fee (cartão). O Mercado Pago divide na hora.
// Retorno do OAuth: GET nesta mesma URL com ?code=&state= (cadastre-a como Redirect URL da aplicação).
//
// Avisos do Mercado Pago (webhook): subscription_preapproval, subscription_authorized_payment e payment (Pix).
// Nunca confiamos no conteúdo do aviso: sempre buscamos os dados direto na API do Mercado Pago.
//
// Segredos (Supabase → Edge Functions → Secrets):
//   MP_ACCESS_TOKEN    Access Token da sua aplicação no Mercado Pago (obrigatório)
//   MP_WEBHOOK_SECRET  Assinatura secreta dos webhooks (recomendado)
//   PLANO_VALOR        opcional, padrão 29.99
//   PLANO_ANUAL_VALOR  opcional, padrão 299.90
//   MP_CLIENT_ID       Client ID (App ID) da aplicação, para os professores conectarem a conta (repasse)
//   MP_CLIENT_SECRET   Client Secret da aplicação (repasse)

import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const MP = 'https://api.mercadopago.com';
const VALOR = Number(Deno.env.get('PLANO_VALOR') || '29.99');
const TOKEN = Deno.env.get('MP_ACCESS_TOKEN') || '';
const SEGREDO_WEBHOOK = Deno.env.get('MP_WEBHOOK_SECRET') || '';
const CHAVE_SERVICO = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const db = createClient(Deno.env.get('SUPABASE_URL')!, CHAVE_SERVICO, { auth: { persistSession: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (dados: unknown, status = 200) =>
  new Response(JSON.stringify(dados), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function mp(caminho: string, init: RequestInit = {}, token = TOKEN) {
  const r = await fetch(MP + caminho, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Mercado Pago ${r.status}: ${corpo?.message || JSON.stringify(corpo).slice(0, 200)}`);
  return corpo;
}

const PLANOS: Record<string, { valor: number; meses: number; dias: number; nome: string }> = {
  mensal: { valor: VALOR, meses: 1, dias: 30, nome: 'mensal' },
  anual: { valor: Number(Deno.env.get('PLANO_ANUAL_VALOR') || '299.90'), meses: 12, dias: 365, nome: 'anual' },
};
const planoDe = (p: unknown) => PLANOS[String(p)] ? String(p) : 'mensal';
const DIAS_PIX = Number(Deno.env.get('PIX_DIAS') || '30');
const MINUTOS_PIX = 30; // validade do QR Code
const TOLERANCIA = 3 * 864e5; // 3 dias depois do vencimento ainda com acesso
const URL_FUNCAO = `${Deno.env.get('SUPABASE_URL')}/functions/v1/mercadopago`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS: Record<string, string> = { authorized: 'ativa', paused: 'pausada', cancelled: 'cancelada', pending: 'pendente' };
const maisUmMes = (d: string | Date, meses = 1) => { const x = new Date(d); x.setMonth(x.getMonth() + meses); x.setDate(x.getDate() + 3); return x; }; // +3 dias de tolerância
const maior = (a?: string | null, b?: Date | null) => (!a ? b : !b ? new Date(a) : new Date(Math.max(new Date(a).getTime(), b.getTime())));

// Grava no banco o estado de uma assinatura (preapproval) vinda da API do Mercado Pago
async function aplicarAssinatura(pre: any) {
  const aluno = String(pre.external_reference || '');
  if (!UUID.test(aluno)) return null;
  const { data: atual } = await db.from('assinaturas').select('*').eq('aluno_id', aluno).maybeSingle();
  // ignora avisos de uma assinatura antiga que já foi trocada por outra
  if (atual?.mp_id && atual.mp_id !== pre.id && pre.status !== 'authorized') return atual;

  let pagoAte: Date | null = null;
  const meses = Number(pre.auto_recurring?.frequency || 1);
  const ultima = pre.summarized?.last_charged_date;
  if (ultima) pagoAte = maisUmMes(ultima, meses);
  else if (pre.status === 'authorized') { pagoAte = new Date(); pagoAte.setDate(pagoAte.getDate() + 2); } // cartão aprovado, 1ª cobrança a caminho

  const linha = {
    aluno_id: aluno,
    mp_id: pre.id,
    status: STATUS[pre.status] || 'pendente',
    valor: pre.auto_recurring?.transaction_amount ?? VALOR,
    email_pagador: pre.payer_email || atual?.email_pagador || null,
    proxima_cobranca: pre.next_payment_date || null,
    pago_ate: maior(atual?.pago_ate, pagoAte)?.toISOString() ?? null,
    ultimo_metodo: pre.status === 'authorized' ? 'cartao' : atual?.ultimo_metodo ?? null,
    plano: meses >= 12 ? 'anual' : 'mensal',
    atualizada_em: new Date().toISOString(),
  };
  const { data, error } = await db.from('assinaturas').upsert(linha, { onConflict: 'aluno_id' }).select().single();
  if (error) throw error;
  return data;
}

// Grava uma cobrança mensal (authorized_payment)
async function aplicarCobranca(cob: any) {
  const pre = await mp(`/preapproval/${cob.preapproval_id}`);
  const aluno = String(pre.external_reference || '');
  if (!UUID.test(aluno)) return;
  const aprovado = cob.payment?.status === 'approved' || cob.status === 'processed' && cob.payment?.status !== 'rejected' && !!cob.payment?.id;
  await db.from('pagamentos').upsert({
    id: String(cob.id),
    aluno_id: aluno,
    valor: cob.transaction_amount ?? VALOR,
    status: aprovado ? 'aprovado' : (cob.payment?.status || cob.status || 'pendente'),
    pago_em: aprovado ? (cob.date_created || cob.debit_date || new Date().toISOString()) : null,
  }, { onConflict: 'id' });
  await aplicarAssinatura(pre);
  if (aprovado) {
    const { data: atual } = await db.from('assinaturas').select('pago_ate').eq('aluno_id', aluno).maybeSingle();
    const ate = maior(atual?.pago_ate, maisUmMes(cob.debit_date || cob.date_created || new Date(), Number(pre.auto_recurring?.frequency || 1)));
    await db.from('assinaturas').update({ pago_ate: ate?.toISOString(), atualizada_em: new Date().toISOString() }).eq('aluno_id', aluno);
    await bonusIndicacao(aluno);
  }
}

// Indique um amigo: no 1º pagamento aprovado do indicado, quem indicou ganha 30 dias de acesso
async function bonusIndicacao(indicado: string) {
  const { data: a } = await db.from('alunos').select('id, indicado_por').eq('id', indicado).maybeSingle();
  if (!a?.indicado_por) return;
  const { data: quem } = await db.from('alunos').select('id').eq('codigo_indicacao', a.indicado_por).maybeSingle();
  if (!quem || quem.id === indicado) return;
  const { data: inserido } = await db.from('indicacoes_bonus').upsert({ indicado, indicador: quem.id, dias: 30 }, { onConflict: 'indicado', ignoreDuplicates: true }).select('indicado');
  if (!inserido?.length) return; // bônus já concedido
  const { data: s } = await db.from('assinaturas').select('*').eq('aluno_id', quem.id).maybeSingle();
  // mesma regra do Pix: soma aos dias que faltam; quem está sem acesso ganha 30 dias a partir de hoje (+ tolerância)
  const atual = s?.pago_ate ? new Date(s.pago_ate).getTime() : 0;
  const novo = atual > Date.now() ? atual + 30 * 864e5 : Date.now() + 30 * 864e5 + TOLERANCIA;
  await db.from('assinaturas').upsert({
    aluno_id: quem.id, pago_ate: new Date(novo).toISOString(),
    status: s?.status || 'pendente', valor: s?.valor ?? VALOR, atualizada_em: new Date().toISOString(),
  }, { onConflict: 'aluno_id' });
}

// Cupom válido → % de desconto (só para Pix)
async function descontoDoCupom(codigo: string) {
  const c = String(codigo || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{3,20}$/.test(c)) return null;
  const { data } = await db.from('cupons').select('*').eq('codigo', c).maybeSingle();
  if (!data || !data.ativo) return null;
  if (data.valido_ate && new Date(data.valido_ate).getTime() < Date.now()) return null;
  if (data.usos_max && data.usos >= data.usos_max) return null;
  return { codigo: c, desconto: Number(data.desconto) };
}

// ---------- PIX ----------
// Data no formato que o Mercado Pago pede (yyyy-MM-ddTHH:mm:ss.000-03:00), no horário de Brasília
function dataMP(d: Date) {
  const br = new Date(d.getTime() - 3 * 3600e3);
  return br.toISOString().replace('Z', '-03:00');
}
const STATUS_PIX: Record<string, string> = {
  approved: 'aprovado', pending: 'pendente', in_process: 'pendente', authorized: 'pendente',
  cancelled: 'expirado', rejected: 'recusado', refunded: 'estornado', charged_back: 'estornado',
};

// Aplica um pagamento Pix vindo da API: aprovado → +30 dias (+3 de tolerância); estornado → tira os 30 dias
async function aplicarPix(pay: any) {
  const ref = String(pay.external_reference || '');
  if (!ref.startsWith('pix:')) return null;
  const aluno = ref.slice(4);
  if (!UUID.test(aluno)) return null;
  const id = String(pay.id);
  const status = STATUS_PIX[pay.status] || 'pendente';
  const dias = Number(pay.metadata?.dias || DIAS_PIX);
  const plano = planoDe(pay.metadata?.plano);
  // garante a linha do pagamento (sem sobrescrever)
  await db.from('pagamentos').upsert({ id, aluno_id: aluno, valor: pay.transaction_amount ?? VALOR, status: 'pendente', metodo: 'pix', dias }, { onConflict: 'id', ignoreDuplicates: true });

  // pago_ate guarda o vencimento + 3 dias de tolerância (igual ao cartão)
  const ajustarAcesso = async (sinal: 1 | -1) => {
    const { data: a } = await db.from('assinaturas').select('*').eq('aluno_id', aluno).maybeSingle();
    const atual = a?.pago_ate ? new Date(a.pago_ate).getTime() : 0;
    let novo: string;
    if (sinal > 0) {
      const vencimento = atual ? atual - TOLERANCIA : 0;          // renovou antes de vencer: soma aos dias que faltam
      novo = new Date(Math.max(Date.now(), vencimento) + dias * 864e5 + TOLERANCIA).toISOString();
    } else {
      novo = new Date((atual || Date.now()) - dias * 864e5).toISOString();
    }
    await db.from('assinaturas').upsert({
      aluno_id: aluno, pago_ate: novo, ultimo_metodo: sinal > 0 ? 'pix' : a?.ultimo_metodo ?? null, plano: sinal > 0 ? plano : a?.plano ?? 'mensal',
      status: a?.status || 'pendente', valor: a?.valor ?? VALOR, atualizada_em: new Date().toISOString(),
    }, { onConflict: 'aluno_id' });
  };

  if (status === 'aprovado') {
    // só quem "vira" o status para aprovado soma os dias (o aviso e a conferência podem chegar juntos)
    const { data: virou } = await db.from('pagamentos')
      .update({ status: 'aprovado', pago_em: pay.date_approved || new Date().toISOString(), qr_code: null, qr_base64: null })
      .eq('id', id).neq('status', 'aprovado').neq('status', 'estornado').select('id');
    if (virou?.length) {
      await ajustarAcesso(1);
      const cupom = pay.metadata?.cupom;
      if (cupom) {
        const { data: c } = await db.from('cupons').select('usos').eq('codigo', cupom).maybeSingle();
        if (c) await db.from('cupons').update({ usos: (c.usos || 0) + 1 }).eq('codigo', cupom);
      }
      await bonusIndicacao(aluno);
    }
  } else if (status === 'estornado') {
    const { data: virou } = await db.from('pagamentos').update({ status: 'estornado' }).eq('id', id).eq('status', 'aprovado').select('id');
    if (virou?.length) await ajustarAcesso(-1);
    else await db.from('pagamentos').update({ status: 'estornado' }).eq('id', id).neq('status', 'estornado');
  } else {
    await db.from('pagamentos').update({ status }).eq('id', id).eq('status', 'pendente');
  }
  const { data } = await db.from('pagamentos').select('id, status').eq('id', id).maybeSingle();
  return data;
}

// ---------- Faturas de escolas e professores (external_reference = "fatura:<id>") ----------
async function aplicarFatura(pay: any) {
  const ref = String(pay.external_reference || '');
  if (!ref.startsWith('fatura:')) return null;
  const id = ref.slice(7);
  if (!UUID.test(id)) return null;
  const { data: f } = await db.from('faturas').select('*').eq('id', id).maybeSingle();
  if (!f) return null;
  if (pay.status === 'approved' && Number(pay.transaction_amount) >= Number(f.total) - 0.01) {
    const { data: virou } = await db.from('faturas')
      .update({ status: 'paga', paga_em: pay.date_approved || new Date().toISOString(), mp_id: String(pay.id), qr_code: null, qr_base64: null })
      .eq('id', id).eq('status', 'aberta').select('*');
    if (virou?.length && f.tipo === 'ciclo' && f.periodo_fim) {
      const { data: inst } = await db.from('instituicoes').select('pago_ate').eq('id', f.instituicao_id).maybeSingle();
      const novo = new Date(new Date(f.periodo_fim).getTime() + TOLERANCIA);
      const atual = inst?.pago_ate ? new Date(inst.pago_ate) : null;
      await db.from('instituicoes').update({ pago_ate: (!atual || novo > atual ? novo : atual).toISOString() }).eq('id', f.instituicao_id);
    }
  }
  const { data } = await db.from('faturas').select('*').eq('id', id).maybeSingle();
  return data;
}

async function acaoFatura(user: any, corpo: any) {
  const { data: inst } = await db.from('instituicoes').select('*').eq('dono', user.id).maybeSingle();
  if (!inst) return json({ erro: 'Apenas o responsável pela escola ou o professor independente paga as faturas.' }, 403);
  const id = String(corpo.id || '');
  const { data: f } = UUID.test(id) ? await db.from('faturas').select('*').eq('id', id).eq('instituicao_id', inst.id).maybeSingle() : { data: null };
  if (!f) return json({ erro: 'Fatura não encontrada.' }, 404);
  const limpa = (x: any) => ({ id: x.id, status: x.status, total: Number(x.total), qr_code: x.qr_code, qr_base64: x.qr_base64, link: x.link, expira_em: x.expira_em, paga_em: x.paga_em });

  if (corpo.acao === 'fatura_status') {
    if (f.status !== 'aberta') return json({ fatura: limpa(f) });
    const busca = await mp(`/v1/payments/search?external_reference=${encodeURIComponent('fatura:' + f.id)}&sort=date_created&criteria=desc`).catch(() => null);
    let atual = f;
    for (const pay of busca?.results || []) { const r = await aplicarFatura(pay); if (r) atual = r; if (atual.status === 'paga') break; }
    return json({ fatura: limpa(atual) });
  }
  if (f.status !== 'aberta') return json({ erro: 'Esta fatura não está em aberto.' }, 409);
  if (!TOKEN) return json({ erro: 'Pagamentos ainda não configurados. Avise o responsável pela plataforma.' }, 503);
  const descricao = `English Smart - ${inst.tipo === 'escola' ? 'Escola' : 'Professor'} ${inst.nome} - ${f.tipo === 'ciclo' ? `${f.qtd_alunos} aluno(s), plano ${f.ciclo}` : 'alunos que entraram no meio do ciclo'}`.slice(0, 250);

  if (corpo.acao === 'fatura_pix') {
    if (f.qr_code && f.expira_em && new Date(f.expira_em).getTime() - Date.now() > 5 * 60e3) return json({ fatura: limpa(f) });
    const expira = new Date(Date.now() + 60 * 60e3);
    const pay = await mp('/v1/payments', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        transaction_amount: Number(f.total), description: descricao, payment_method_id: 'pix',
        payer: { email: String(user.email || '').toLowerCase() },
        external_reference: `fatura:${f.id}`, notification_url: URL_FUNCAO, date_of_expiration: dataMP(expira),
      }),
    });
    const t = pay.point_of_interaction?.transaction_data || {};
    if (!t.qr_code) return json({ erro: 'O Mercado Pago não gerou o QR Code. Confira se a conta tem uma chave Pix cadastrada.' }, 502);
    const { data: nova } = await db.from('faturas').update({ mp_id: String(pay.id), qr_code: t.qr_code, qr_base64: t.qr_code_base64, link: t.ticket_url || null, expira_em: expira.toISOString() })
      .eq('id', f.id).select('*').single();
    return json({ fatura: limpa(nova) });
  }
  if (corpo.acao === 'fatura_cartao') {
    const voltar = /^https:\/\//.test(corpo.voltar || '') ? corpo.voltar : 'https://englishsmart.app.br/#/escola?aba=financeiro';
    const pref = await mp('/checkout/preferences', {
      method: 'POST',
      body: JSON.stringify({
        items: [{ title: descricao, quantity: 1, unit_price: Number(f.total), currency_id: 'BRL' }],
        external_reference: `fatura:${f.id}`, notification_url: URL_FUNCAO,
        back_urls: { success: voltar, pending: voltar, failure: voltar }, auto_return: 'approved',
        payer: { email: String(user.email || '').toLowerCase() },
        payment_methods: { excluded_payment_types: [{ id: 'ticket' }], installments: f.ciclo === 'anual' ? 12 : 1 },
      }),
    });
    return json({ link: pref.init_point });
  }
  return json({ erro: 'Ação inválida.' }, 400);
}

// ---------- Repasse ao professor independente (Split de Pagamentos 1:1) ----------
const CLIENT_ID = Deno.env.get('MP_CLIENT_ID') || '';
const CLIENT_SECRET = Deno.env.get('MP_CLIENT_SECRET') || '';
const SITE = 'https://englishsmart.app.br';
const DIAS_TURMA = 30;

async function oauthToken(corpo: Record<string, string>) {
  const r = await fetch(`${MP}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...corpo }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`OAuth ${r.status}: ${d?.message || d?.error || 'sem token'}`);
  return d;
}

async function guardarVendedor(inst: string, d: any) {
  const expira = d.expires_in ? new Date(Date.now() + Number(d.expires_in) * 1000).toISOString() : null;
  await db.from('mp_vendedores').upsert({
    instituicao_id: inst, mp_user_id: String(d.user_id || ''), access_token: d.access_token,
    refresh_token: d.refresh_token || null, expira_em: expira, conectado_em: new Date().toISOString(),
  });
}

// Token da conta do professor; renova quando faltam menos de 7 dias para vencer
async function tokenVendedor(inst: string) {
  const { data: v } = await db.from('mp_vendedores').select('*').eq('instituicao_id', inst).maybeSingle();
  if (!v) return null;
  if (v.refresh_token && v.expira_em && new Date(v.expira_em).getTime() - Date.now() < 7 * 864e5 && CLIENT_ID) {
    try {
      const d = await oauthToken({ grant_type: 'refresh_token', refresh_token: v.refresh_token });
      await guardarVendedor(inst, { ...d, user_id: d.user_id || v.mp_user_id });
      return d.access_token as string;
    } catch (e) { console.error('[oauth refresh]', inst, String(e)); }
  }
  return v.access_token as string;
}

// GET ?code=&state= : volta do Mercado Pago depois que o professor autorizou
async function retornoOAuth(url: URL) {
  const volta = (st: string) => Response.redirect(`${SITE}/#/escola?aba=financeiro&mp=${st}`, 302);
  const code = url.searchParams.get('code') || '';
  const estado = url.searchParams.get('state') || '';
  if (!code || !/^[a-f0-9-]{36}$/i.test(estado)) return volta('erro');
  const { data: e } = await db.from('mp_oauth_estados').delete().eq('estado', estado).select('*').maybeSingle();
  if (!e || Date.now() - new Date(e.criado_em).getTime() > 30 * 60e3) return volta('expirou');
  try {
    const d = await oauthToken({ grant_type: 'authorization_code', code, redirect_uri: URL_FUNCAO });
    await guardarVendedor(e.instituicao_id, d);
    return volta('ok');
  } catch (err) {
    console.error('[oauth]', String(err));
    return volta('erro');
  }
}

async function acaoConectar(user: any) {
  const { data: inst } = await db.from('instituicoes').select('id, tipo').eq('dono', user.id).maybeSingle();
  if (!inst || inst.tipo !== 'professor') return json({ erro: 'Apenas professores independentes recebem dos alunos pelo site.' }, 403);
  if (!CLIENT_ID || !CLIENT_SECRET) return json({ erro: 'O recebimento pelo site ainda não foi ativado. Avise o responsável pela plataforma.' }, 503);
  await db.from('mp_oauth_estados').delete().lt('criado_em', new Date(Date.now() - 30 * 60e3).toISOString());
  const estado = crypto.randomUUID();
  await db.from('mp_oauth_estados').insert({ estado, instituicao_id: inst.id });
  const q = new URLSearchParams({ client_id: CLIENT_ID, response_type: 'code', platform_id: 'mp', state: estado, redirect_uri: URL_FUNCAO });
  return json({ link: `https://auth.mercadopago.com.br/authorization?${q}` });
}

// Pagamento da mensalidade da turma (external_reference = "turma:<id do pagamento>")
async function aplicarPagTurma(pay: any) {
  const ref = String(pay.external_reference || '');
  if (!ref.startsWith('turma:')) return null;
  const id = ref.slice(6);
  if (!UUID.test(id)) return null;
  const { data: pg } = await db.from('pagamentos_turma').select('*').eq('id', id).maybeSingle();
  if (!pg) return null;
  if (pay.status === 'approved' && Number(pay.transaction_amount) >= Number(pg.valor) - 0.01) {
    const { data: virou } = await db.from('pagamentos_turma')
      .update({ status: 'pago', pago_em: pay.date_approved || new Date().toISOString(), mp_id: String(pay.id), qr_code: null, qr_base64: null })
      .eq('id', id).eq('status', 'aberto').select('*');
    if (virou?.length && pg.turma_id && pg.aluno_id) {
      const { data: ta } = await db.from('turma_alunos').select('pago_ate').eq('turma_id', pg.turma_id).eq('aluno_id', pg.aluno_id).maybeSingle();
      if (ta) {
        const base = ta.pago_ate && new Date(ta.pago_ate).getTime() > Date.now() ? new Date(ta.pago_ate) : new Date();
        base.setDate(base.getDate() + DIAS_TURMA);
        await db.from('turma_alunos').update({ pago_ate: base.toISOString() }).eq('turma_id', pg.turma_id).eq('aluno_id', pg.aluno_id);
      }
    }
  }
  const { data } = await db.from('pagamentos_turma').select('*').eq('id', id).maybeSingle();
  return data;
}

async function acaoTurma(user: any, corpo: any) {
  const turmaId = String(corpo.turma || '');
  if (!UUID.test(turmaId)) return json({ erro: 'Turma inválida.' }, 400);
  const { data: t } = await db.from('turmas').select('id, nome, cobranca, preco, instituicao_id').eq('id', turmaId).maybeSingle();
  const { data: ta } = await db.from('turma_alunos').select('status, pago_ate').eq('turma_id', turmaId).eq('aluno_id', user.id).maybeSingle();
  if (!t || !ta || ta.status !== 'aprovado') return json({ erro: 'Você ainda não foi aprovado nesta turma.' }, 403);
  if (t.cobranca !== 'aluno' || !t.preco) return json({ erro: 'Nesta turma quem paga é o professor ou a escola.' }, 409);
  const token = await tokenVendedor(t.instituicao_id);
  if (!token) return json({ erro: 'O professor ainda não conectou a conta para receber. Avise o seu professor.' }, 503);
  const limpa = (x: any) => ({ id: x.id, status: x.status, valor: Number(x.valor), qr_code: x.qr_code, qr_base64: x.qr_base64, link: null, expira_em: x.expira_em, pago_em: x.pago_em });
  const aviso = `${URL_FUNCAO}?vendedor=${t.instituicao_id}`;

  const { data: abertos } = await db.from('pagamentos_turma').select('*').eq('turma_id', t.id).eq('aluno_id', user.id).eq('status', 'aberto').order('criado_em', { ascending: false }).limit(1);
  let pg = abertos?.[0] || null;

  if (corpo.acao === 'turma_status') {
    if (!pg) return json({ pagamento: null, pago_ate: ta.pago_ate });
    const busca = await mp(`/v1/payments/search?external_reference=${encodeURIComponent('turma:' + pg.id)}&sort=date_created&criteria=desc`, {}, token).catch(() => null);
    for (const pay of busca?.results || []) { const r = await aplicarPagTurma(pay); if (r) pg = r; if (pg.status === 'pago') break; }
    const { data: ta2 } = await db.from('turma_alunos').select('pago_ate').eq('turma_id', t.id).eq('aluno_id', user.id).maybeSingle();
    return json({ pagamento: limpa(pg), pago_ate: ta2?.pago_ate || null });
  }

  const taxa = Number((await db.rpc('taxa_turma')).data || 28.49);
  const valor = Number(t.preco);
  if (!pg || Number(pg.valor) !== valor) {
    if (pg) await db.from('pagamentos_turma').update({ status: 'cancelado' }).eq('id', pg.id);
    const { data: novo } = await db.from('pagamentos_turma').insert({ turma_id: t.id, aluno_id: user.id, instituicao_id: t.instituicao_id, valor, taxa }).select('*').single();
    pg = novo;
  }
  const descricao = `Mensalidade da turma ${t.nome} (English Smart)`.slice(0, 250);

  if (corpo.acao === 'turma_pix') {
    if (pg.qr_code && pg.expira_em && new Date(pg.expira_em).getTime() - Date.now() > 5 * 60e3) return json({ pagamento: limpa(pg) });
    const expira = new Date(Date.now() + 60 * 60e3);
    const pay = await mp('/v1/payments', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        transaction_amount: valor, application_fee: taxa, description: descricao, payment_method_id: 'pix',
        payer: { email: String(user.email || '').toLowerCase() },
        external_reference: `turma:${pg.id}`, notification_url: aviso, date_of_expiration: dataMP(expira),
      }),
    }, token);
    const d = pay.point_of_interaction?.transaction_data || {};
    if (!d.qr_code) return json({ erro: 'O Mercado Pago não gerou o QR Code. O professor precisa ter uma chave Pix cadastrada na conta.' }, 502);
    const { data: nova } = await db.from('pagamentos_turma').update({ mp_id: String(pay.id), qr_code: d.qr_code, qr_base64: d.qr_code_base64, expira_em: expira.toISOString() })
      .eq('id', pg.id).select('*').single();
    return json({ pagamento: limpa(nova) });
  }
  if (corpo.acao === 'turma_cartao') {
    const voltar = /^https:\/\//.test(corpo.voltar || '') ? corpo.voltar : `${SITE}/#/turma?id=${t.id}`;
    const pref = await mp('/checkout/preferences', {
      method: 'POST',
      body: JSON.stringify({
        items: [{ title: descricao, quantity: 1, unit_price: valor, currency_id: 'BRL' }],
        marketplace_fee: taxa, external_reference: `turma:${pg.id}`, notification_url: aviso,
        back_urls: { success: voltar, pending: voltar, failure: voltar }, auto_return: 'approved',
        payer: { email: String(user.email || '').toLowerCase() },
        payment_methods: { excluded_payment_types: [{ id: 'ticket' }], installments: 1 },
      }),
    }, token);
    return json({ link: pref.init_point });
  }
  return json({ erro: 'Ação inválida.' }, 400);
}

// Confere a assinatura secreta do webhook (x-signature: ts=...,v1=...)
async function assinaturaValida(req: Request, idDado: string) {
  if (!SEGREDO_WEBHOOK) return true; // sem segredo configurado: segue, pois os dados são sempre buscados na API
  const cab = req.headers.get('x-signature') || '';
  const partes = Object.fromEntries(cab.split(',').map((p) => p.trim().split('=')));
  if (!partes.ts || !partes.v1) return false;
  const id = /^[a-z0-9]+$/i.test(idDado) ? idDado.toLowerCase() : idDado;
  const manifesto = `id:${id};request-id:${req.headers.get('x-request-id') || ''};ts:${partes.ts};`;
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(SEGREDO_WEBHOOK), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const assin = await crypto.subtle.sign('HMAC', chave, new TextEncoder().encode(manifesto));
  const hex = [...new Uint8Array(assin)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex === partes.v1;
}

async function webhook(req: Request, url: URL, corpo: any) {
  const tipo = corpo?.type || corpo?.topic || url.searchParams.get('type') || url.searchParams.get('topic') || '';
  const id = String(url.searchParams.get('data.id') || corpo?.data?.id || corpo?.id || '');
  if (!id) return json({ ok: true, ignorado: 'sem id' });
  if (!(await assinaturaValida(req, id))) return json({ erro: 'assinatura inválida' }, 401);
  // Pagamento feito na conta de um professor (repasse): busca com o token dele
  const vendedor = url.searchParams.get('vendedor') || '';
  if (UUID.test(vendedor)) {
    if (!(tipo === 'payment' || String(corpo?.action || '').startsWith('payment.'))) return json({ ok: true, ignorado: tipo });
    const token = await tokenVendedor(vendedor);
    if (!token) return json({ ok: true, ignorado: 'vendedor sem conta conectada' });
    await db.from('mp_eventos').insert({ tipo: 'payment_turma' });
    try {
      await aplicarPagTurma(await mp(`/v1/payments/${id}`, {}, token));
      return json({ ok: true });
    } catch (e) {
      console.error('[webhook turma]', id, String(e));
      return json({ erro: String(e) }, 500);
    }
  }
  if (!TOKEN) return json({ ok: true, ignorado: 'MP_ACCESS_TOKEN não configurado' });
  await db.from('mp_eventos').insert({ tipo: String(tipo || 'desconhecido').slice(0, 60) });
  try {
    if (tipo === 'subscription_preapproval' || tipo === 'preapproval') await aplicarAssinatura(await mp(`/preapproval/${id}`));
    else if (tipo === 'subscription_authorized_payment' || tipo === 'authorized_payment') await aplicarCobranca(await mp(`/authorized_payments/${id}`));
    else if (tipo === 'payment' || String(corpo?.action || '').startsWith('payment.')) {
      const pay = await mp(`/v1/payments/${id}`);
      if (String(pay.external_reference || '').startsWith('fatura:')) await aplicarFatura(pay); else await aplicarPix(pay);
    }
    return json({ ok: true });
  } catch (e) {
    console.error('[webhook]', tipo, id, String(e));
    return json({ erro: String(e) }, 500); // o Mercado Pago tenta de novo mais tarde
  }
}

async function acaoDoAluno(req: Request, corpo: any) {
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await db.auth.getUser(jwt);
  const user = u?.user;
  if (!user) return json({ erro: 'Entre na sua conta para assinar.' }, 401);

  // Checagem de configuração (portal do professor)
  if (corpo.acao === 'configuracao') {
    const { data: adm } = await db.from('admins').select('email').eq('email', String(user.email || '').toLowerCase()).maybeSingle();
    if (!adm) return json({ erro: 'Acesso restrito ao administrador.' }, 403);
    const { data: ev } = await db.from('mp_eventos').select('tipo, recebido_em').order('recebido_em', { ascending: false }).limit(1);
    return json({
      mp_token: !!TOKEN, mp_teste: TOKEN.startsWith('TEST-'), webhook_secret: !!SEGREDO_WEBHOOK,
      resend: !!Deno.env.get('RESEND_API_KEY'), ultimo_evento: ev?.[0] || null, repasse: !!(CLIENT_ID && CLIENT_SECRET),
      valores: { mensal: PLANOS.mensal.valor, anual: PLANOS.anual.valor },
    });
  }
  if (String(corpo.acao).startsWith('fatura_')) return await acaoFatura(user, corpo);
  if (corpo.acao === 'mp_conectar') return await acaoConectar(user);
  if (String(corpo.acao).startsWith('turma_')) return await acaoTurma(user, corpo);
  const { data: aluno } = await db.from('alunos').select('id, nome, email').eq('id', user.id).maybeSingle();
  if (!aluno) return json({ erro: 'Apenas alunos podem assinar.' }, 403);
  if (!TOKEN) return json({ erro: 'Pagamentos ainda não configurados. Avise o responsável pela plataforma.' }, 503);
  const { data: atual } = await db.from('assinaturas').select('*').eq('aluno_id', user.id).maybeSingle();

  if (corpo.acao === 'criar') {
    if (atual?.status === 'ativa' && atual.mp_id) return json({ erro: 'Sua assinatura já está ativa.' }, 409);
    const email = String(corpo.email || user.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ erro: 'Informe um e-mail válido.' }, 400);
    const voltar = /^https:\/\//.test(corpo.voltar || '') ? corpo.voltar : 'https://www.mercadopago.com.br';
    const pl = PLANOS[planoDe(corpo.plano)];
    // assinatura pendente antiga: cancela para não ficar duplicada
    if (atual?.mp_id && atual.status === 'pendente') await mp(`/preapproval/${atual.mp_id}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) }).catch(() => {});
    const pre = await mp('/preapproval', {
      method: 'POST',
      body: JSON.stringify({
        reason: `Assinatura English Smart (${pl.nome})`,
        external_reference: user.id,
        payer_email: email,
        back_url: voltar,
        status: 'pending',
        auto_recurring: { frequency: pl.meses, frequency_type: 'months', transaction_amount: pl.valor, currency_id: 'BRL' },
      }),
    });
    await db.from('assinaturas').upsert({
      aluno_id: user.id, mp_id: pre.id, status: 'pendente', valor: pl.valor, email_pagador: email, plano: pl.nome,
      atualizada_em: new Date().toISOString(),
    }, { onConflict: 'aluno_id' });
    return json({ link: pre.init_point || pre.sandbox_init_point, id: pre.id });
  }

  if (corpo.acao === 'pix') {
    const email = String(corpo.email || user.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ erro: 'Informe um e-mail válido.' }, 400);
    const pl = PLANOS[planoDe(corpo.plano)];
    const cupom = corpo.cupom ? await descontoDoCupom(corpo.cupom) : null;
    if (corpo.cupom && !cupom) return json({ erro: 'Cupom inválido ou expirado.' }, 400);
    const valor = Math.max(1, Math.round(pl.valor * (1 - (cupom?.desconto || 0) / 100) * 100) / 100);
    // reaproveita um QR Code ainda válido do mesmo plano e valor (evita gerar vários)
    const { data: pendentes } = await db.from('pagamentos').select('*').eq('aluno_id', user.id).eq('metodo', 'pix').eq('status', 'pendente');
    const valido = (pendentes || []).find((x: any) => x.qr_code && x.expira_em && new Date(x.expira_em).getTime() - Date.now() > 5 * 60e3
      && (x.plano || 'mensal') === pl.nome && Number(x.valor) === valor);
    if (valido) return json({ id: valido.id, qr_code: valido.qr_code, qr_base64: valido.qr_base64, link: valido.link, expira_em: valido.expira_em, valor: Number(valido.valor), dias: valido.dias, plano: valido.plano || 'mensal', desconto: cupom?.desconto || 0 });

    const expira = new Date(Date.now() + MINUTOS_PIX * 60e3);
    const pay = await mp('/v1/payments', {
      method: 'POST',
      headers: { 'X-Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({
        transaction_amount: valor,
        description: `Assinatura English Smart - ${pl.dias} dias${cupom ? ` (cupom ${cupom.codigo})` : ''}`,
        payment_method_id: 'pix',
        payer: { email, first_name: String(aluno.nome || '').split(' ')[0] || undefined },
        external_reference: `pix:${user.id}`,
        notification_url: URL_FUNCAO,
        date_of_expiration: dataMP(expira),
        metadata: { dias: pl.dias, plano: pl.nome, cupom: cupom?.codigo || null },
      }),
    });
    const t = pay.point_of_interaction?.transaction_data || {};
    if (!t.qr_code) return json({ erro: 'O Mercado Pago não gerou o QR Code. Confira se a sua conta tem uma chave Pix cadastrada.' }, 502);
    await db.from('pagamentos').upsert({
      id: String(pay.id), aluno_id: user.id, valor: pay.transaction_amount ?? valor, status: 'pendente', metodo: 'pix', dias: pl.dias, plano: pl.nome, cupom: cupom?.codigo || null,
      qr_code: t.qr_code, qr_base64: t.qr_code_base64, link: t.ticket_url || null, expira_em: expira.toISOString(),
    }, { onConflict: 'id' });
    return json({ id: String(pay.id), qr_code: t.qr_code, qr_base64: t.qr_code_base64, link: t.ticket_url || null, expira_em: expira.toISOString(), valor, dias: pl.dias, plano: pl.nome, desconto: cupom?.desconto || 0 });
  }

  if (corpo.acao === 'pix_status') {
    const id = String(corpo.id || '');
    const { data: meu } = await db.from('pagamentos').select('id').eq('id', id).eq('aluno_id', user.id).maybeSingle();
    if (!meu) return json({ erro: 'Pagamento não encontrado.' }, 404);
    const r = await aplicarPix(await mp(`/v1/payments/${id}`));
    const { data: assinatura } = await db.from('assinaturas').select('*').eq('aluno_id', user.id).maybeSingle();
    return json({ status: r?.status || 'pendente', assinatura });
  }

  if (corpo.acao === 'sincronizar') {
    if (!atual?.mp_id) return json({ assinatura: atual || null });
    return json({ assinatura: await aplicarAssinatura(await mp(`/preapproval/${atual.mp_id}`)) });
  }

  if (corpo.acao === 'cancelar') {
    if (!atual?.mp_id || atual.status === 'cancelada') return json({ erro: 'Não há assinatura ativa para cancelar.' }, 400);
    const pre = await mp(`/preapproval/${atual.mp_id}`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled' }) });
    return json({ assinatura: await aplicarAssinatura(pre) });
  }

  return json({ erro: 'Ação inválida.' }, 400);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const url = new URL(req.url);
  if (req.method === 'GET' && url.searchParams.has('state')) return await retornoOAuth(url);
  if (req.method !== 'POST') return json({ ok: true, servico: 'English Smart · Mercado Pago' });
  const corpo = await req.json().catch(() => ({}));
  try {
    if (corpo?.acao) return await acaoDoAluno(req, corpo);
    return await webhook(req, url, corpo);
  } catch (e) {
    console.error('[mercadopago]', String(e));
    return json({ erro: 'Não foi possível falar com o Mercado Pago agora. Tente de novo em instantes.', detalhe: String(e) }, 502);
  }
});

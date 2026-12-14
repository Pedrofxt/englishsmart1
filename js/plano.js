// plano.js — Assinatura (único plano): pagamento por cartão ou Pix no Mercado Pago, status e cancelamento
// Sem plano grátis: o aluno cria a conta e faz a prova de nivelamento; para estudar, precisa assinar.

const Planos = (() => {
  const el = (id) => document.getElementById(id);
  const data = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' }) : '—');
  let espera = null;
  let planoEscolhido = 'mensal';
  let cupomAtual = null; // { codigo, desconto }
  const precoPlano = (pl = planoEscolhido) => (pl === 'anual' ? PLANO_ANUAL.preco : PLANO.preco);
  const ECONOMIA_ANUAL = PLANO.preco * 12 - PLANO_ANUAL.preco;
  const comCupom = (v) => (cupomAtual ? Math.max(1, Math.round(v * (1 - cupomAtual.desconto / 100) * 100) / 100) : v);
  const textoBotaoPix = () => `${ICONE_PIX}Gerar QR Code Pix · ${precoBR(comCupom(precoPlano()))}`;
  const textoBotaoCartao = () => (planoEscolhido === 'anual' ? `Assinar por ${precoBR(PLANO_ANUAL.preco)}/ano` : `Assinar por ${precoBR(PLANO.preco)}/mês`);

  const RECURSOS = ['Todas as 160 lições dos 16 níveis, do A1 ao C2, + 8 trilhas extras com 108 lições', 'Teste de cada nível e certificados', 'Revisão inteligente: ditado, escrita, flashcards e desafio', 'Metas, XP, sequência e acompanhamento', 'Cartão (renova sozinho) ou Pix', 'Cancele quando quiser, sem multa'];
  const GRATIS = 'Criar a conta e fazer a prova de nivelamento é grátis.';

  const item = (t, cor) => `<li class="flex gap-3"><span class="${cor} mt-0.5 shrink-0">${Icone('check', 'w-5 h-5')}</span><span>${t}</span></li>`;

  // Cartão do plano (usado aqui e na página inicial)
  function cartoes({ acao = '', compacto = false } = {}) {
    const [reais, centavos] = PLANO.preco.toFixed(2).split('.');
    return `
      <article class="reveal relative overflow-hidden bg-brand-hero text-white rounded-[2rem] p-8 flex flex-col shadow-card ${compacto ? 'h-full' : 'max-w-xl mx-auto'}">
        <div class="absolute inset-0 bg-grid opacity-60"></div>
        <div class="relative flex flex-col flex-1">
          <div class="flex items-center justify-between gap-3">
            <p class="font-display font-bold text-xl">English Smart</p>
            <span class="text-[11px] font-bold uppercase tracking-widest bg-brand-red px-3 py-1 rounded-full">Curso completo</span>
          </div>
          <p class="mt-1 text-white/60 text-sm">Do primeiro "Hello" à fluência</p>
          <p class="mt-6 font-display font-extrabold"><span class="text-2xl align-top">R$</span> <span class="text-6xl">${reais}</span><span class="text-2xl">,${centavos}</span><span class="text-base font-semibold text-white/60"> /mês</span></p>
          <ul class="mt-8 space-y-3 text-white/85 flex-1">${RECURSOS.map((t) => item(t, 'text-brand-red')).join('')}</ul>
          <p class="mt-4 text-sm text-white/70">ou <b class="text-white">${precoBR(PLANO_ANUAL.preco)}/ano</b> no plano anual <span class="text-emerald-300 font-semibold">(economize ${precoBR(ECONOMIA_ANUAL)})</span></p>
          <p class="mt-4 text-sm text-white/60 inline-flex items-center gap-2">${Icone('check', 'w-4 h-4 text-emerald-400')}${GRATIS}</p>
          ${acao}
        </div>
      </article>`;
  }

  // Mensagem de erro que a função do servidor devolveu
  async function erroDaFuncao(error) {
    try { const j = await error.context.json(); return j.erro || error.message; } catch { return App.mensagemDeErro(error); }
  }

  async function chamar(acao, extra = {}) {
    const { data: resp, error } = await sb.functions.invoke('mercadopago', { body: { acao, ...extra } });
    if (error) throw new Error(await erroDaFuncao(error));
    if (resp?.erro) throw new Error(resp.erro);
    return resp;
  }

  function pararEspera() {
    clearInterval(espera?.t);
    if (espera?.foco) window.removeEventListener('focus', espera.foco);
    espera = null;
  }

  // Depois de abrir o Mercado Pago: confere sozinho a cada 6 s (por 15 min) e quando o aluno volta para a aba
  function esperarPagamento() {
    pararEspera();
    const inicio = Date.now();
    const conferir = async (manual = false) => {
      if (!document.querySelector('[data-view="planos"]') || document.querySelector('[data-view="planos"]').classList.contains('hidden')) return pararEspera();
      try {
        const { assinatura } = await chamar('sincronizar');
        if (App.temPremium(assinatura)) {
          pararEspera();
          App.limparPerfil();
          const p = await App.perfil(true);
          render(p, { boasVindas: true });
          return;
        }
        if (manual) App.toast('Ainda não recebemos a confirmação. Se já pagou, aguarde alguns segundos.');
      } catch (err) { if (manual) App.toast(err.message); }
      if (Date.now() - inicio > 15 * 60e3) pararEspera();
    };
    espera = { t: setInterval(conferir, 6000), foco: () => conferir() };
    window.addEventListener('focus', espera.foco);
    el('btnJaPaguei')?.addEventListener('click', () => conferir(true));
  }

  async function assinar(p) {
    const btn = el('btnAssinar');
    const email = el('emailMP').value.trim();
    const msg = el('msgAssinar');
    msg.classList.add('hidden');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = 'Informe um e-mail válido.'; msg.classList.remove('hidden'); return; }
    const site = /^https:$/.test(location.protocol);
    // abre a aba antes de esperar a resposta, senão o navegador bloqueia a janela
    const janela = site ? null : window.open('', '_blank');
    setLoading(btn, true, 'Abrindo o Mercado Pago…');
    try {
      const { link } = await chamar('criar', { email, plano: planoEscolhido, voltar: site ? `${location.href.split('#')[0]}#/planos?retorno=1` : '' });
      if (site) { location.href = link; return; }
      if (janela) janela.location.href = link; else location.href = link;
      el('caixaAssinar').innerHTML = `
        <div class="text-center py-4">
          <span class="spinner spinner-escuro mx-auto" style="width:32px;height:32px"></span>
          <h3 class="mt-5 font-display text-xl font-bold text-navy-900">Aguardando o pagamento</h3>
          <p class="mt-2 text-slate-500 text-sm max-w-sm mx-auto">Conclua a assinatura na aba do Mercado Pago. Assim que o pagamento for aprovado, o acesso é liberado aqui sozinho.</p>
          <div class="mt-5 flex flex-col sm:flex-row justify-center gap-3">
            <button id="btnJaPaguei" class="font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-5 py-3 transition">Já paguei, verificar</button>
            <a href="${App.escapar(link)}" target="_blank" rel="noopener" class="font-semibold border border-slate-200 hover:border-navy-900 text-navy-900 rounded-xl px-5 py-3 transition">Abrir o Mercado Pago de novo</a>
          </div>
        </div>`;
      esperarPagamento();
    } catch (err) {
      janela?.close();
      setLoading(btn, false, textoBotaoCartao());
      msg.textContent = err.message;
      msg.classList.remove('hidden');
    }
  }

  async function cancelar() {
    const a = App.perfil && (await App.perfil()).assinatura;
    const ate = a?.pago_ate ? data(a.pago_ate) : 'o fim do período pago';
    if (!confirm(`Cancelar a assinatura?\n\nNão haverá novas cobranças e você continua com acesso até ${ate}. Seu progresso fica guardado.`)) return;
    const btn = el('btnCancelar');
    setLoading(btn, true, 'Cancelando…');
    try {
      await chamar('cancelar');
      App.limparPerfil();
      App.toast('Assinatura cancelada. Nenhuma nova cobrança será feita.');
      render(await App.perfil(true));
    } catch (err) {
      setLoading(btn, false, 'Cancelar assinatura');
      App.toast(err.message);
    }
  }

  // ----- Situação do aluno -----
  function painelStatus(p, pagamentos) {
    const a = p.assinatura || {};
    const cortesia = a.cortesia_ate && new Date(a.cortesia_ate) > new Date();
    const pago = a.pago_ate && new Date(a.pago_ate) > new Date();
    const ativa = a.status === 'ativa';
    const viaPix = !ativa && pago && a.ultimo_metodo === 'pix';
    const diasRestam = pago ? Math.ceil((new Date(a.pago_ate) - Date.now()) / 864e5) : 0;
    const titulo = ativa ? 'Assinatura ativa' : viaPix ? `Assinatura via Pix · ${diasRestam} ${diasRestam === 1 ? 'dia' : 'dias'}` : pago ? 'Acesso até o fim do período pago' : cortesia ? 'Acesso de cortesia' : 'Assinatura';
    const linhas = [
      ['Plano', a.plano === 'anual' ? 'Anual' : 'Mensal'],
      ativa && a.proxima_cobranca ? ['Próxima cobrança', `${data(a.proxima_cobranca)} · ${precoBR(Number(a.valor || PLANO.preco))}`] : null,
      !ativa && pago ? ['Acesso garantido até', data(a.pago_ate)] : null,
      cortesia ? ['Cortesia até', data(a.cortesia_ate)] : null,
      a.email_pagador ? ['Conta do Mercado Pago', App.escapar(a.email_pagador)] : null,
      viaPix ? ['Renovação', 'Manual, com Pix (cada Pix soma os dias ao que falta)'] : null,
      a.status === 'cancelada' && !viaPix ? ['Renovação', 'Cancelada (sem novas cobranças)'] : null,
      a.status === 'pausada' ? ['Renovação', 'Pausada no Mercado Pago'] : null,
    ].filter(Boolean);
    return `
      <section class="reveal relative overflow-hidden bg-brand-hero text-white rounded-[2rem] p-8 md:p-10">
        <div class="absolute inset-0 bg-grid opacity-60"></div>
        <div class="relative flex flex-col md:flex-row md:items-center gap-6">
          <span class="w-16 h-16 shrink-0 rounded-2xl bg-brand-red grid place-items-center shadow-glow">${Icone('estrela', 'w-8 h-8')}</span>
          <div class="flex-1">
            <p class="text-xs font-semibold uppercase tracking-widest text-white/50">Sua assinatura</p>
            <h2 id="tituloPlano" class="mt-1 text-2xl md:text-3xl font-extrabold">${titulo}</h2>
            <p class="mt-1 text-white/70">Todas as lições, testes, certificados e a revisão inteligente estão liberados.</p>
          </div>
          <a href="#/curso" class="shrink-0 text-center font-semibold bg-white text-navy-900 hover:bg-slate-100 rounded-xl px-6 py-3 transition">Ir para a trilha</a>
        </div>
      </section>
      <section class="reveal mt-6 grid md:grid-cols-2 gap-6">
        <div class="bg-white rounded-2xl border border-slate-200 p-6">
          <h3 class="font-display font-bold text-navy-900">Detalhes</h3>
          <dl class="mt-4 divide-y divide-slate-100 text-sm">
            ${linhas.map(([k, v]) => `<div class="flex justify-between gap-4 py-2.5"><dt class="text-slate-500">${k}</dt><dd class="font-semibold text-navy-900 text-right">${v}</dd></div>`).join('') || '<p class="text-slate-500">—</p>'}
          </dl>
          ${ativa ? '<button id="btnCancelar" class="mt-5 w-full font-semibold border border-red-200 text-red-700 hover:bg-red-50 rounded-xl py-3 transition">Cancelar assinatura</button>' : ''}
          ${!ativa && !cortesia ? `<button id="btnReassinar" data-metodo-inicial="${viaPix ? 'pix' : 'cartao'}" class="mt-5 w-full font-semibold ${viaPix ? 'bg-[#32BCAD] hover:bg-[#2aa598]' : 'bg-brand-red hover:bg-brand-redDark'} text-white rounded-xl py-3 transition">${viaPix ? 'Renovar com Pix' : 'Renovar assinatura'}</button>` : ''}
        </div>
        <div class="bg-white rounded-2xl border border-slate-200 p-6">
          <h3 class="font-display font-bold text-navy-900">Pagamentos</h3>
          ${pagamentos.length ? `<ul id="listaPagamentos" class="mt-4 divide-y divide-slate-100 text-sm">
            ${pagamentos.map((x) => `<li class="flex justify-between gap-4 py-2.5"><span class="text-slate-500">${data(x.pago_em || x.criado_em)}</span>
              <span class="font-semibold ${x.status === 'aprovado' ? 'text-emerald-700' : 'text-amber-700'}">${precoBR(Number(x.valor))} · ${x.metodo === 'pix' ? 'Pix · ' : ''}${x.status === 'aprovado' ? 'aprovado' : App.escapar(x.status)}</span></li>`).join('')}
          </ul>` : `<p class="mt-4 text-sm text-slate-500">${cortesia && !a.mp_id ? 'Acesso liberado pela equipe, sem cobrança.' : 'As cobranças aparecem aqui assim que o Mercado Pago confirmar.'}</p>`}
          <p class="mt-4 text-xs text-slate-400">Os recibos também ficam na sua conta do Mercado Pago, em "Assinaturas".</p>
        </div>
      </section>
      <div id="caixaIndicacao" class="mt-6"></div>`;
  }

  function caixaAssinar(p, metodo = 'cartao', compacta = caixaCompacta) {
    const a = p.assinatura;
    const aba = (m, icone, titulo, sub) => `
      <button data-metodo="${m}" role="tab" aria-selected="${m === metodo}" class="flex-1 text-left rounded-2xl border-2 p-4 transition ${m === metodo ? 'border-navy-900 bg-navy-900/[.03]' : 'border-slate-200 hover:border-slate-300'}">
        <span class="flex items-center gap-2 font-semibold text-navy-900">${icone}${titulo}</span>
        <span class="block mt-1 text-xs text-slate-500">${sub}</span>
      </button>`;
    return `
      <section id="caixaAssinar" class="reveal bg-white rounded-[2rem] border-2 border-brand-red/20 p-6 md:p-8 ${compacta ? 'h-full' : 'mt-8 max-w-2xl mx-auto'}">
        <h2 class="font-display text-2xl font-bold text-navy-900">Assinar o English Smart</h2>
        <p class="mt-1 text-slate-500">Escolha como prefere pagar. Pagamento seguro pelo Mercado Pago.</p>
        <div class="mt-6 grid grid-cols-2 gap-2 bg-slate-100 rounded-2xl p-1.5" role="radiogroup" aria-label="Plano">
          ${['mensal', 'anual'].map((pl) => `<button data-plano="${pl}" role="radio" aria-checked="${pl === planoEscolhido}" class="relative rounded-xl py-2.5 px-3 text-sm font-semibold transition ${pl === planoEscolhido ? 'bg-white text-navy-900 shadow-sm' : 'text-slate-500 hover:text-navy-900'}">
            ${pl === 'mensal' ? `Mensal · ${precoBR(PLANO.preco)}` : `Anual · ${precoBR(PLANO_ANUAL.preco)}`}
            ${pl === 'anual' ? `<span class="absolute -top-2.5 right-2 text-[10px] font-bold bg-emerald-500 text-white rounded-full px-2 py-0.5">-${Math.round((ECONOMIA_ANUAL / (PLANO.preco * 12)) * 100)}%</span>` : ''}</button>`).join('')}
        </div>
        <div class="mt-4 flex flex-col sm:flex-row gap-3" role="tablist">
          ${aba('cartao', Icone('cartao', 'w-5 h-5'), 'Cartão de crédito', planoEscolhido === 'anual' ? `${precoBR(PLANO_ANUAL.preco)} por ano · renova sozinho` : `${precoBR(PLANO.preco)} por mês · renova sozinho`)}
          ${aba('pix', ICONE_PIX, 'Pix', planoEscolhido === 'anual' ? `${precoBR(comCupom(PLANO_ANUAL.preco))} · 365 dias de acesso` : `${precoBR(comCupom(PLANO.preco))} · 30 dias de acesso`)}
        </div>
        <label for="emailMP" class="mt-6 block text-sm font-medium text-slate-600 mb-1.5">E-mail ${metodo === 'pix' ? 'para o comprovante' : 'da sua conta no Mercado Pago'}</label>
        <input id="emailMP" type="email" autocomplete="email" value="${App.escapar(a?.email_pagador || p.email || '')}" class="campo" />
        <p class="mt-2 text-xs text-slate-400">${metodo === 'pix'
          ? 'O QR Code aparece aqui mesmo. Pague pelo app do seu banco e o acesso é liberado na hora. O Pix não renova sozinho: avisamos antes de acabar.'
          : 'Use o mesmo e-mail com que você entra no Mercado Pago (se for diferente do seu login aqui, troque acima).'}</p>
        ${metodo === 'pix' ? `
          <div class="mt-4">
            <label for="cupomPix" class="block text-sm font-medium text-slate-600 mb-1.5">Cupom de desconto <span class="text-slate-400 font-normal">(opcional)</span></label>
            <div class="flex gap-2">
              <input id="cupomPix" maxlength="20" autocapitalize="characters" value="${App.escapar(cupomAtual?.codigo || '')}" class="campo uppercase" placeholder="EX.: BEMVINDO10" />
              <button id="btnCupom" type="button" class="shrink-0 font-semibold border border-slate-200 hover:border-navy-900 text-navy-900 rounded-xl px-4 transition">${cupomAtual ? 'Remover' : 'Aplicar'}</button>
            </div>
            <p id="msgCupom" class="mt-1.5 text-xs ${cupomAtual ? 'text-emerald-700 font-semibold' : 'text-slate-400'}">${cupomAtual ? `Cupom ${App.escapar(cupomAtual.codigo)} aplicado: ${cupomAtual.desconto}% de desconto.` : 'Cupons valem para pagamentos com Pix.'}</p>
          </div>` : ''}
        <p id="msgAssinar" class="hidden mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3" role="alert"></p>
        ${metodo === 'pix'
          ? `<button id="btnGerarPix" class="btn-shine mt-6 w-full bg-[#32BCAD] hover:bg-[#2aa598] disabled:opacity-70 text-white font-display font-semibold text-lg py-4 rounded-2xl transition hover:-translate-y-0.5 inline-flex items-center justify-center gap-2">${textoBotaoPix()}</button>`
          : `<button id="btnAssinar" class="btn-shine mt-6 w-full bg-brand-red hover:bg-brand-redDark disabled:opacity-70 text-white font-display font-semibold text-lg py-4 rounded-2xl shadow-glow transition hover:-translate-y-0.5">${textoBotaoCartao()}</button>`}
        <div id="areaPix"></div>
        <div class="mt-4 flex flex-wrap items-center justify-center gap-x-5 gap-y-1 text-xs text-slate-400">
          <span class="inline-flex items-center gap-1.5">${Icone('cadeado', 'w-3.5 h-3.5')}${metodo === 'pix' ? 'Pagamento processado pelo Mercado Pago' : 'Seus dados de cartão ficam só no Mercado Pago'}</span>
          <span class="inline-flex items-center gap-1.5">${Icone('escudo', 'w-3.5 h-3.5')}7 dias para desistir com reembolso</span>
        </div>
      </section>`;
  }

  // Liga os botões da caixa de assinatura (troca de aba recria a caixa no mesmo lugar)
  function ligarCaixa(p) {
    const caixa = el('caixaAssinar');
    if (!caixa) return;
    const metodoAtual = caixa.querySelector('[data-metodo][aria-selected="true"]')?.dataset.metodo || 'cartao';
    const refazer = (metodo) => {
      const email = el('emailMP').value;
      pararPix();
      caixa.outerHTML = caixaAssinar(p, metodo, caixaCompacta);
      el('caixaAssinar').classList.add('visible', 'is-visible');
      el('emailMP').value = email;
      revelar(el('caixaAssinar').parentElement);
      ligarCaixa(p);
    };
    caixa.querySelectorAll('[data-metodo]').forEach((b) => b.addEventListener('click', () => {
      if (b.getAttribute('aria-selected') !== 'true') refazer(b.dataset.metodo);
    }));
    caixa.querySelectorAll('[data-plano]').forEach((b) => b.addEventListener('click', () => {
      if (b.dataset.plano === planoEscolhido) return;
      planoEscolhido = b.dataset.plano;
      refazer(metodoAtual);
    }));
    el('btnCupom')?.addEventListener('click', async () => {
      if (cupomAtual) { cupomAtual = null; return refazer('pix'); }
      const codigo = el('cupomPix').value.trim().toUpperCase();
      const msg = el('msgCupom');
      if (!/^[A-Z0-9]{3,20}$/.test(codigo)) { msg.className = 'mt-1.5 text-xs text-red-700'; msg.textContent = 'Digite o código do cupom (letras e números).'; return; }
      setLoading(el('btnCupom'), true);
      const { data: desconto, error } = await sb.rpc('validar_cupom', { p_codigo: codigo });
      if (error || !desconto) {
        setLoading(el('btnCupom'), false, 'Aplicar');
        msg.className = 'mt-1.5 text-xs text-red-700';
        msg.textContent = error ? App.mensagemDeErro(error) : 'Cupom inválido ou expirado.';
        return;
      }
      cupomAtual = { codigo, desconto };
      refazer('pix');
    });
    el('btnAssinar')?.addEventListener('click', () => assinar(p));
    el('btnGerarPix')?.addEventListener('click', () => gerarPix(p));
  }

  let caixaCompacta = false;

  // ---------- PIX ----------
  const ICONE_PIX = '<svg class="w-5 h-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5.3 5.3a3.3 3.3 0 0 1 2.4 1l3.3 3.3a1.4 1.4 0 0 0 2 0l3.3-3.3a3.3 3.3 0 0 1 2.4-1h.4L15.9 2.1a5.5 5.5 0 0 0-7.8 0L4.9 5.3h.4Zm13.4 13.4a3.3 3.3 0 0 1-2.4-1L13 14.4a1.4 1.4 0 0 0-2 0l-3.3 3.3a3.3 3.3 0 0 1-2.4 1h-.4l3.2 3.2a5.5 5.5 0 0 0 7.8 0l3.2-3.2h-.4Zm2.2-10.6-2-2h-.2a2.3 2.3 0 0 0-1.6.7l-3.3 3.3a2.4 2.4 0 0 1-3.4 0L7.1 6.8a2.3 2.3 0 0 0-1.6-.7h-.3l-2.1 2a5.5 5.5 0 0 0 0 7.8l2.1 2.1h.3a2.3 2.3 0 0 0 1.6-.7l3.3-3.3a2.4 2.4 0 0 1 3.4 0l3.3 3.3a2.3 2.3 0 0 0 1.6.7h.2l2-2a5.5 5.5 0 0 0 0-7.9Z"/></svg>';
  let pix = null; // { id, t, relogio }
  function pararPix() { clearInterval(pix?.t); clearInterval(pix?.relogio); if (pix?.foco) window.removeEventListener('focus', pix.foco); pix = null; }

  async function gerarPix(p) {
    const btn = el('btnGerarPix');
    const msg = el('msgAssinar');
    const email = el('emailMP').value.trim();
    msg.classList.add('hidden');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { msg.textContent = 'Informe um e-mail válido.'; msg.classList.remove('hidden'); return; }
    setLoading(btn, true);
    try {
      const d = await chamar('pix', { email, plano: planoEscolhido, cupom: cupomAtual?.codigo || undefined });
      btn.classList.add('hidden');
      mostrarPix(p, d);
    } catch (err) {
      if (/cupom/i.test(err.message)) cupomAtual = null;
      setLoading(btn, false, textoBotaoPix());
      msg.textContent = err.message;
      msg.classList.remove('hidden');
    }
  }

  function mostrarPix(p, d) {
    pararPix();
    const img = d.qr_base64 ? `data:image/png;base64,${d.qr_base64}` : '';
    el('areaPix').innerHTML = `
      <div id="painelPix" class="anim-sobe mt-6 grid sm:grid-cols-[auto,1fr] gap-6 items-center bg-slate-50 border border-slate-200 rounded-2xl p-5">
        <div class="mx-auto bg-white p-3 rounded-2xl border border-slate-200">
          ${img ? `<img id="qrPix" src="${img}" alt="QR Code do Pix" class="w-48 h-48" />` : '<div class="w-48 h-48 grid place-items-center text-sm text-slate-400">Use o código ao lado</div>'}
        </div>
        <div class="min-w-0">
          <p class="font-display font-bold text-navy-900">Pague ${precoBR(Number(d.valor || PLANO.preco))} com Pix</p>
          <p class="text-xs text-slate-500">${Number(d.dias) >= 365 ? 'Plano anual · 365 dias de acesso' : '30 dias de acesso'}${d.desconto ? ` · ${d.desconto}% de desconto` : ''}</p>
          <ol class="mt-2 text-sm text-slate-600 space-y-1 list-decimal list-inside">
            <li>Abra o app do seu banco e escolha <b>Pix</b>.</li>
            <li>Escaneie o QR Code ou use o <b>Pix copia e cola</b>.</li>
            <li>Confirme: o acesso é liberado aqui na hora.</li>
          </ol>
          <label for="copiaCola" class="mt-4 block text-xs font-semibold text-slate-500">Pix copia e cola</label>
          <div class="mt-1 flex gap-2">
            <input id="copiaCola" readonly value="${App.escapar(d.qr_code)}" class="campo !py-2.5 text-xs font-mono" onclick="this.select()" />
            <button id="btnCopiarPix" class="shrink-0 font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-4 transition">Copiar</button>
          </div>
          <div class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span id="statusPix" class="inline-flex items-center gap-2 text-slate-500"><span class="spinner spinner-escuro" style="width:14px;height:14px"></span>Aguardando pagamento · <span id="tempoPix">--:--</span></span>
            ${d.link ? `<a href="${App.escapar(d.link)}" target="_blank" rel="noopener" class="font-semibold text-navy-600 hover:text-brand-red underline underline-offset-2">Abrir no Mercado Pago</a>` : ''}
          </div>
        </div>
      </div>`;
    el('btnCopiarPix').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(d.qr_code); } catch { el('copiaCola').select(); document.execCommand?.('copy'); }
      el('btnCopiarPix').textContent = 'Copiado!';
      Som.tocar('pop');
      setTimeout(() => el('btnCopiarPix') && (el('btnCopiarPix').textContent = 'Copiar'), 2000);
    });

    const fim = new Date(d.expira_em).getTime();
    const relogio = () => {
      const resta = Math.max(0, Math.floor((fim - Date.now()) / 1000));
      if (el('tempoPix')) el('tempoPix').textContent = `expira em ${String(Math.floor(resta / 60)).padStart(2, '0')}:${String(resta % 60).padStart(2, '0')}`;
      if (!resta) expirou();
    };
    const expirou = () => {
      pararPix();
      el('painelPix')?.classList.add('opacity-60');
      el('statusPix').innerHTML = '<span class="text-amber-700 font-semibold">Este QR Code expirou.</span>';
      el('btnGerarPix')?.classList.remove('hidden');
      if (el('btnGerarPix')) setLoading(el('btnGerarPix'), false, `${ICONE_PIX}Gerar novo QR Code`);
    };
    const conferir = async () => {
      if (document.querySelector('[data-view="planos"]').classList.contains('hidden')) return pararPix();
      try {
        const r = await chamar('pix_status', { id: d.id });
        if (r.status === 'aprovado' || App.temPremium(r.assinatura) && r.status === 'aprovado') {
          pararPix();
          App.limparPerfil();
          render(await App.perfil(true), { boasVindas: true });
        } else if (['expirado', 'recusado'].includes(r.status)) expirou();
      } catch { /* tenta de novo no próximo ciclo */ }
    };
    pix = { id: d.id, t: setInterval(conferir, 5000), relogio: setInterval(relogio, 1000), foco: conferir };
    window.addEventListener('focus', conferir);
    relogio();
  }

  // ---------- Indique um amigo: +30 dias para quem indica, quando o amigo faz o 1º pagamento ----------
  function linkIndicacao(codigo) {
    const base = location.protocol === 'https:' ? `${location.origin}${location.pathname}` : `${SITE_URL}/`;
    return `${base}#/cadastro?ref=${encodeURIComponent(codigo)}`;
  }

  async function desenharIndicacao(p, caixa) {
    if (!caixa || p?.papel !== 'aluno' || !p.codigo_indicacao) return;
    const { data: bonus } = await sb.from('indicacoes_bonus').select('*').eq('indicador', p.id);
    const lista = bonus || [];
    const link = linkIndicacao(p.codigo_indicacao);
    const texto = `Estou estudando inglês no English Smart: prova de nivelamento grátis e aulas no seu nível. Crie sua conta pelo meu link: ${link}`;
    caixa.innerHTML = `
      <section id="cartaoIndicacao" class="reveal bg-white rounded-2xl border border-slate-200 p-6 flex flex-col md:flex-row gap-6">
        <span class="w-14 h-14 shrink-0 rounded-2xl bg-emerald-100 text-emerald-700 grid place-items-center">${Icone('presente', 'w-7 h-7')}</span>
        <div class="flex-1 min-w-0">
          <h3 class="font-display font-bold text-navy-900 text-lg">Indique um amigo e ganhe 30 dias</h3>
          <p class="mt-1 text-sm text-slate-500">Quando alguém criar a conta pelo seu link e fizer o primeiro pagamento, você ganha <b class="text-navy-900">30 dias de acesso</b>. Sem limite de indicações.</p>
          <div class="mt-4 flex flex-col sm:flex-row gap-2">
            <input id="linkIndicacao" readonly value="${App.escapar(link)}" class="campo !py-2.5 text-sm" onclick="this.select()" />
            <button id="btnCopiarIndicacao" class="shrink-0 font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-4 py-2.5 transition">Copiar link</button>
            <a href="https://wa.me/?text=${encodeURIComponent(texto)}" target="_blank" rel="noopener" class="shrink-0 text-center font-semibold bg-[#25D366] hover:bg-[#1fb857] text-white rounded-xl px-4 py-2.5 transition">WhatsApp</a>
          </div>
          <p class="mt-3 text-xs text-slate-400">Seu código: <b class="font-mono text-slate-600">${App.escapar(p.codigo_indicacao)}</b> · ${lista.length ? `<span id="totalIndicacoes" class="text-emerald-700 font-semibold">${lista.length} ${lista.length === 1 ? 'amigo assinou' : 'amigos assinaram'} · +${lista.reduce((s, x) => s + (x.dias || 30), 0)} dias ganhos</span>` : 'Nenhuma indicação confirmada ainda.'}</p>
        </div>
      </section>`;
    caixa.querySelector('#btnCopiarIndicacao').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link); } catch { caixa.querySelector('#linkIndicacao').select(); document.execCommand?.('copy'); }
      App.toast('Link copiado! Envie para seus amigos.');
    });
    revelar(caixa);
  }

  let verPlanosMesmo = false; // aluno de turma com mensalidade em aberto que escolheu ver a assinatura individual
  async function render(p, { boasVindas = false, motivo = '', metodoInicial = 'cartao' } = {}) {
    const raiz = el('planosConteudo');
    pararEspera();
    pararPix();
    const logado = !!p;
    const aluno = p?.papel === 'aluno';
    const MOTIVOS = {
      assinatura: 'Para acessar as lições, os testes e a revisão, é preciso ter a assinatura ativa.',
    };

    const temNivel = aluno && !!p.nivel_num;
    caixaCompacta = false;
    el('planosTitulo').textContent = aluno && p.premium ? 'Minha assinatura' : temNivel ? 'Falta pouco para começar' : 'Assine o English Smart';
    el('planosSub').textContent = aluno && p.premium ? 'Sua assinatura, cobranças e acesso.'
      : temNivel ? 'Você já sabe o seu nível. Assine para liberar a sua trilha.' : `${precoBR(PLANO.preco)} por mês. ${GRATIS}`;
    // Acesso pago pela escola/professor da turma
    if (aluno && p.premiumTurma) {
      const ts = (p.turmasEdu || []).filter((t) => t.status === 'aprovado' && t.ativa);
      el('planosTitulo').textContent = 'Seu acesso';
      el('planosSub').textContent = 'Liberado pela sua turma.';
      raiz.innerHTML = `
        <section class="max-w-xl mx-auto bg-white rounded-[1.5rem] border border-slate-200 p-6 md:p-8 text-center">
          <span class="w-14 h-14 mx-auto rounded-2xl bg-emerald-700 text-white grid place-items-center">${Icone('grupo', 'w-7 h-7')}</span>
          <h2 class="mt-4 text-xl font-bold text-navy-900">${ts.some((t) => t.cobranca === 'aluno') ? 'Seu acesso vem da mensalidade da sua turma' : `Seu acesso é pago pela sua ${ts[0]?.tipo === 'escola' ? 'escola' : 'turma'}`}</h2>
          <p class="mt-2 text-slate-500">${ts.map((t) => `<b class="text-navy-900">${App.escapar(t.nome)}</b> · ${App.escapar(t.instituicao)}${t.cobranca === 'aluno' && t.pago_ate ? ` · paga até ${new Date(t.pago_ate).toLocaleDateString('pt-BR')}` : ''}`).join('<br>')}</p>
          <p class="mt-2 text-sm text-slate-500">${ts.some((t) => t.cobranca === 'aluno') ? 'Você não precisa assinar. Renove a mensalidade na página da turma para continuar com as lições liberadas.' : 'Você não precisa assinar. Enquanto estiver aprovado na turma, todas as lições ficam liberadas.'}</p>
          <a href="#/curso" class="mt-6 inline-block font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-6 py-3 transition">Ir para a trilha</a>
        </section>`;
      revelar(raiz);
      return;
    }
    // Aluno aprovado numa turma em que ele paga o professor, com a mensalidade em aberto: aponta para a turma
    const devendo = aluno && !p.premium && !App.modoApp() && !verPlanosMesmo ? (p.turmasEdu || []).find((t) => t.status === 'aprovado' && t.cobranca === 'aluno' && !t.ativa) : null;
    if (devendo) {
      el('planosTitulo').textContent = 'Seu acesso';
      el('planosSub').textContent = 'Pela sua turma.';
      raiz.innerHTML = `
        <section class="max-w-xl mx-auto bg-white rounded-[1.5rem] border-2 border-brand-red p-6 md:p-8 text-center">
          <span class="w-14 h-14 mx-auto rounded-2xl bg-brand-red text-white grid place-items-center">${Icone('grupo', 'w-7 h-7')}</span>
          <h2 class="mt-4 text-xl font-bold text-navy-900">Pague a mensalidade da sua turma</h2>
          <p class="mt-2 text-slate-500">Você está na turma <b class="text-navy-900">${App.escapar(devendo.nome)}</b> · ${App.escapar(devendo.instituicao)}. O acesso às lições vem da mensalidade de ${precoBR(devendo.preco)} paga ao professor.</p>
          <a href="#/turma?id=${devendo.id}" class="mt-6 inline-block font-semibold bg-brand-red hover:bg-brand-redDark text-white rounded-xl px-6 py-3 transition">Pagar a mensalidade</a>
          <p class="mt-4 text-sm text-slate-500">Prefere a assinatura individual do English Smart? <button type="button" id="btnVerPlanos" class="font-semibold text-navy-700 hover:underline">Ver planos</button></p>
        </section>`;
      el('btnVerPlanos').addEventListener('click', () => { verPlanosMesmo = true; render(p, { boasVindas, motivo, metodoInicial }); });
      revelar(raiz);
      return;
    }
    // App da Google Play: sem compra nem preço dentro do app (regra de pagamentos da Play)
    if (App.modoApp() && !(aluno && p.premium)) {
      el('planosTitulo').textContent = 'Sua conta';
      el('planosSub').textContent = logado ? 'Situação do seu acesso às lições.' : 'Entre na sua conta para estudar.';
      raiz.innerHTML = `
        <section class="max-w-xl mx-auto bg-white rounded-[1.5rem] border border-slate-200 p-6 md:p-8 text-center">
          <span class="w-14 h-14 mx-auto rounded-2xl bg-navy-900 text-white grid place-items-center">${Icone('capelo', 'w-7 h-7')}</span>
          <h2 class="mt-4 text-xl font-bold text-navy-900">${logado ? 'Sua conta ainda não tem uma assinatura ativa' : 'Entre para continuar'}</h2>
          <p class="mt-2 text-slate-500">${logado
            ? 'Assim que a assinatura da sua conta estiver ativa, as lições, os testes, a revisão e os certificados são liberados aqui no app automaticamente.'
            : 'Use o mesmo e-mail da sua conta English Smart.'}</p>
          ${logado
            ? '<button type="button" id="btnAtualizarAcesso" class="mt-6 font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-6 py-3 transition">Atualizar meu acesso</button>'
            : '<a href="#/entrar" class="mt-6 inline-block font-semibold bg-navy-900 hover:bg-navy-800 text-white rounded-xl px-6 py-3 transition">Entrar</a>'}
          ${aluno && !p.nivel_num ? '<a href="#/prova" class="mt-3 block text-sm font-semibold text-navy-600 hover:text-brand-red">Fazer a prova de nivelamento grátis →</a>' : ''}
        </section>`;
      el('btnAtualizarAcesso')?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        setLoading(b, true);
        try { await chamar('sincronizar'); } catch {}
        App.limparPerfil();
        const novo = await App.perfil(true);
        if (novo?.premium) { location.hash = '#/curso'; return; }
        setLoading(b, false, 'Atualizar meu acesso');
        App.toast('Ainda não encontramos uma assinatura ativa nesta conta.');
      });
      revelar(raiz);
      return;
    }
    if (aluno && p.premium) {
      const { data: pagamentos } = await sb.from('pagamentos').select('*').eq('aluno_id', p.id);
      raiz.innerHTML = painelStatus(p, (pagamentos || []).filter((x) => x.status !== 'pendente' && x.status !== 'expirado').sort((x, y) => new Date(y.criado_em) - new Date(x.criado_em)));
      if (App.modoApp()) raiz.querySelectorAll('#btnReassinar, a[href*="#/planos"], [data-sem-app]').forEach((x) => x.remove());
      el('btnCancelar')?.addEventListener('click', cancelar);
      desenharIndicacao(p, el('caixaIndicacao'));
      el('btnReassinar')?.addEventListener('click', () => { caixaCompacta = false; raiz.insertAdjacentHTML('beforeend', caixaAssinar(p, el('btnReassinar').dataset.metodoInicial, false)); el('btnReassinar').remove(); ligarCaixa(p); revelar(raiz); el('caixaAssinar').scrollIntoView({ behavior: 'smooth' }); });
      if (boasVindas) {
        raiz.insertAdjacentHTML('afterbegin', `<div id="bemVindoPremium" class="anim-pop mb-6 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl px-5 py-4 font-semibold">Pagamento confirmado! Sua trilha está liberada. <a href="#/curso" class="underline underline-offset-2">Começar agora →</a></div>`);
        soltarConfete(raiz.querySelector('section'));
        Som.tocar('conclusao');
      }
      revelar(raiz);
      return;
    }

    const pendente = aluno && p.assinatura?.status === 'pendente' && p.assinatura?.mp_id;
    // já teve acesso e acabou: mensagem própria, com o nível onde parou
    const a = aluno ? p.assinatura : null;
    const fimAcesso = a ? Math.max(a.pago_ate ? new Date(a.pago_ate).getTime() : 0, a.cortesia_ate ? new Date(a.cortesia_ate).getTime() : 0) : 0;
    const vencido = fimAcesso > 0 && fimAcesso <= Date.now();
    if (vencido) {
      el('planosTitulo').textContent = 'Seu acesso terminou';
      el('planosSub').textContent = 'Seu progresso continua guardado. Renove para voltar de onde parou.';
      if (a.ultimo_metodo === 'pix' && metodoInicial === 'cartao') metodoInicial = 'pix';
    }
    caixaCompacta = aluno;
    const info = temNivel ? nivelInfo(p.nivel_num) : null;
    const faixa = temNivel ? faixaDoNivel(p.nivel_num) : '';
    raiz.innerHTML = `
      ${vencido ? `<div id="avisoVencido" class="mb-8 flex flex-col sm:flex-row sm:items-center gap-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-2xl px-5 py-4">${Icone('relogio', 'w-6 h-6 shrink-0')}<span class="flex-1">Seu acesso terminou em <b>${data(fimAcesso)}</b>. Renove para continuar ${p.nivel_num ? `do <b>nível ${p.nivel_num}</b>` : 'de onde parou'}: suas lições, XP, sequência e certificados estão guardados.</span>${Math.floor((p.xp || 0) / 10) >= 1500 ? '<a href="#/loja" class="shrink-0 text-center font-semibold bg-white border border-amber-300 hover:border-amber-500 rounded-xl px-4 py-2 transition">Trocar moedas por 7 dias</a>' : ''}</div>` : ''}
      ${!vencido && motivo && MOTIVOS[motivo] ? `<div id="avisoPlano" class="mb-8 flex items-center gap-3 bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl px-5 py-4">${Icone('cadeado', 'w-5 h-5 shrink-0')}<span><b>${MOTIVOS[motivo]}</b></span></div>` : ''}
      ${temNivel ? `
        <section id="seuNivel" class="reveal mb-8 bg-white rounded-[2rem] border border-slate-200 p-6 md:p-8 flex flex-col md:flex-row md:items-center gap-6">
          <div class="w-24 h-24 shrink-0 rounded-3xl ${FAIXAS[faixa].cor} text-white grid place-items-center">
            <div class="text-center"><p class="text-[10px] font-semibold uppercase tracking-widest text-white/70">Nível</p><p class="font-display text-4xl font-extrabold leading-none">${p.nivel_num}</p></div>
          </div>
          <div class="flex-1">
            <p class="text-xs font-semibold uppercase tracking-widest text-brand-red">${vencido ? 'Onde você parou' : 'Resultado da sua prova'}</p>
            <h2 class="mt-1 text-2xl font-extrabold text-navy-900">Nível ${p.nivel_num} de 16 · ${faixa} ${App.escapar(FAIXAS[faixa].nome)}</h2>
            <p class="mt-1 text-slate-500">Sua trilha começa em <b class="text-navy-900">${App.escapar(info.tema)}</b>: ${App.escapar(info.objetivo || '')}</p>
          </div>
          <span class="shrink-0 inline-flex items-center gap-2 text-sm font-semibold text-slate-500 bg-slate-100 rounded-full px-4 py-2">${Icone('cadeado', 'w-4 h-4')}${vencido ? 'Liberado ao renovar' : 'Liberado ao assinar'}</span>
        </section>` : ''}
      ${aluno && !p.nivel_num ? `<div class="mb-8 flex flex-col sm:flex-row sm:items-center gap-3 bg-white border border-slate-200 rounded-2xl px-5 py-4"><span class="flex-1 text-slate-600">Ainda não fez a prova de nivelamento? Ela é grátis e mostra em qual dos 16 níveis você começa.</span><a href="#/prova" class="shrink-0 text-center font-semibold border border-slate-200 hover:border-navy-900 text-navy-900 rounded-xl px-5 py-2.5 transition">Fazer a prova grátis</a></div>` : ''}
      ${aluno
        ? `<div class="grid lg:grid-cols-2 gap-6 items-stretch">${cartoes({ compacto: true })}${caixaAssinar(p, metodoInicial, true)}</div>`
        : cartoes({
          acao: logado ? '<p class="mt-8 text-center text-sm text-white/60">Administradores já têm acesso completo.</p>'
            : '<a href="#/cadastro" class="btn-shine mt-8 text-center font-display font-semibold bg-brand-red hover:bg-brand-redDark text-white rounded-xl py-3.5 shadow-glow transition">Criar conta e fazer a prova grátis</a>',
        })}
      ${pendente ? '<p class="mt-4 text-center text-sm text-slate-500">Começou uma assinatura e não terminou? <button id="btnVerificarPendente" class="font-semibold text-navy-600 hover:text-brand-red underline">Verificar pagamento</button></p>' : ''}
      <section class="reveal mt-12 max-w-3xl mx-auto grid sm:grid-cols-3 gap-4 text-sm">
        <div class="bg-white rounded-2xl border border-slate-200 p-5"><p class="font-semibold text-navy-900">Cartão ou Pix</p><p class="mt-1 text-slate-500">No cartão renova sozinho; no Pix, cada pagamento libera 30 dias (ou 365 no anual).</p></div>
        <div class="bg-white rounded-2xl border border-slate-200 p-5"><p class="font-semibold text-navy-900">Sem fidelidade</p><p class="mt-1 text-slate-500">Cancele aqui mesmo; o acesso vai até o fim do mês pago.</p></div>
        <div class="bg-white rounded-2xl border border-slate-200 p-5"><p class="font-semibold text-navy-900">Seu progresso fica</p><p class="mt-1 text-slate-500">Se parar de assinar, nada do que você fez é apagado.</p></div>
      </section>`;
    ligarCaixa(p);
    el('btnVerificarPendente')?.addEventListener('click', async (e) => {
      setLoading(e.target, true, 'Verificando…');
      try {
        const { assinatura } = await chamar('sincronizar');
        if (App.temPremium(assinatura)) { App.limparPerfil(); return render(await App.perfil(true), { boasVindas: true }); }
        App.toast('O pagamento ainda não foi concluído no Mercado Pago.');
      } catch (err) { App.toast(err.message); }
      setLoading(e.target, false, 'Verificar pagamento');
    });
    revelar(raiz);
  }

  App.registrar('planos', {
    async iniciar({ params }) {
      const p = await App.perfil(true);
      el('planosVoltar').href = !p ? '#/' : p.papel === 'admin' ? '#/admin' : p.premium ? '#/curso' : '#/';
      // voltou do Mercado Pago (site publicado): confere o pagamento na hora
      if (params.get('retorno') && p?.papel === 'aluno' && !p.premium && p.assinatura?.mp_id) {
        try {
          const { assinatura } = await chamar('sincronizar');
          if (App.temPremium(assinatura)) { App.limparPerfil(); await render(await App.perfil(true), { boasVindas: true }); return; }
        } catch {}
        await render(p);
        if (el('caixaAssinar')) { el('btnAssinar').closest('section').scrollIntoView(); esperarPagamentoComAviso(); }
        return;
      }
      await render(p, { motivo: params.get('motivo') || '', metodoInicial: params.get('metodo') === 'pix' ? 'pix' : 'cartao' });
    },
  });

  function esperarPagamentoComAviso() {
    App.toast('Estamos aguardando a confirmação do Mercado Pago…');
    esperarPagamento();
  }

  return { cartoes, chamar, desenharIndicacao, linkIndicacao };
})();

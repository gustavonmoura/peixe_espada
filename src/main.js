import './style.css';
import { supabase } from './supabaseClient.js';
import { parseStatementFile, parseStatementText, classifyTransaction } from './statementImport.js';

const PRINCIPAIS_GASTOS = [
  { label: 'Aluguel / Condomínio', descricao: 'Aluguel e condomínio', categoria: 'Moradia', pagamento: 'PIX', recorrente: true },
  { label: 'Supermercado', descricao: 'Supermercado', categoria: 'Alimentação', pagamento: 'Cartão de Crédito', recorrente: false },
  { label: 'Luz / Água / Internet', descricao: 'Contas da casa', categoria: 'Contas Fixas', pagamento: 'Boleto', recorrente: true },
  { label: 'Combustível / Transporte', descricao: 'Combustível ou transporte', categoria: 'Transporte', pagamento: 'Cartão de Débito', recorrente: false },
  { label: 'UBER / 99', descricao: 'Corrida UBER / 99', categoria: 'UBER/99', pagamento: 'Cartão de Crédito', recorrente: false },
  { label: 'Farmácia / Saúde', descricao: 'Farmácia e cuidados médicos', categoria: 'Saúde', pagamento: 'PIX', recorrente: false },
  { label: 'Assinaturas / Lazer', descricao: 'Streaming e lazer', categoria: 'Lazer', pagamento: 'Cartão de Crédito', recorrente: true }
];

const PRINCIPAIS_CONTAS = [
  { label: 'Pessoas', descricao: 'Pagamento / ajuda a pessoa', categoria: 'Pessoas', pagamento: 'PIX', recorrente: false },
  { label: 'Cartão de Crédito', descricao: 'Fatura do cartão de crédito', categoria: 'Cartão de Crédito', pagamento: 'Boleto', recorrente: true },
  { label: 'Dízimo', descricao: 'Dízimo mensal', categoria: 'Dízimo', pagamento: 'PIX', recorrente: true },
  { label: 'Streaming', descricao: 'Assinatura de streaming', categoria: 'Streaming', pagamento: 'Cartão de Crédito', recorrente: true },
  { label: 'Sócio (Parque / Clube)', descricao: 'Mensalidade sócio parque aquático / clube', categoria: 'Sócio (Parque Aquático / Clubes)', pagamento: 'Boleto', recorrente: true }
];

const CATEGORIAS_VARIAVEIS = new Set(['UBER/99', 'Lazer', 'Compras', 'Alimentação', 'Outros']);

const DICAS_POR_CATEGORIA = {
  'UBER/99': 'Agrupe compromissos no mesmo trajeto, compare preços entre Uber e 99 antes de pedir e avalie transporte público ou carona em horários de tarifa dinâmica.',
  'Lazer': 'Defina um teto mensal para passeios e revise assinaturas pouco usadas. Troque parte dos programas pagos por opções gratuitas.',
  'Compras': 'Adote a regra das 48 horas antes de compras não essenciais e desative notificações de promoções em aplicativos.',
  'Alimentação': 'Planeje o cardápio semanal antes de ir ao mercado, leve lista fechada e reduza pedidos de delivery nos dias úteis.',
  'Transporte': 'Revise gastos com combustível, evite arrancadas bruscas e avalie alternativas mais econômicas para trajetos curtos.',
  'Moradia': 'Negocie taxas de condomínio/aluguel na renovação e acompanhe oportunidades de reduzir custos fixos residenciais.',
  'Contas Fixas': 'Renegocie planos de internet/celular anualmente e monitore o consumo de energia e água para evitar desperdícios.',
  'Saúde': 'Compare preços de medicamentos genéricos e verifique descontos em farmácias pelo CPF ou plano de saúde.',
  'Educação': 'Priorize cursos com maior retorno prático e aproveite conteúdos gratuitos de qualidade antes de assinar novas plataformas.',
  'Outros': 'Detalhe melhor os gastos em "Outros" para identificar pequenos vazamentos recorrentes no orçamento.'
};

const MESES_PT = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

const now = new Date();
const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

const state = {
  user: null,
  gastos: [],
  receitas: [],
  contasProximoMes: [],
  investimentos: [],
  viewMonth: currentYearMonth, // YYYY-MM usado para desenhar o calendário
  showAllMonths: false,
  selectedDay: null, // YYYY-MM-DD ou null
  market: {
    selic: 13.75,
    cdi: 13.65,
    ipca: 4.82,
    quotes: [],
    searchedQuote: null
  }
};

const formatCurrency = (value) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value) || 0);

const formatDate = (isoDate) => {
  if (!isoDate) return '—';
  const [year, month, day] = String(isoDate).split('-');
  return year && month && day ? `${day}/${month}/${year}` : isoDate;
};

const formatMonthLabel = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return `${MESES_PT[m - 1]} ${y}`;
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const todayIso = () => new Date().toISOString().slice(0, 10);

function nextMonthDefaultIso() {
  const nextYm = shiftYearMonth(currentYearMonth, 1);
  return `${nextYm}-05`;
}

function shiftYearMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function matchesPeriod(isoDate) {
  if (!isoDate) return false;
  if (state.selectedDay) return isoDate === state.selectedDay;
  if (state.showAllMonths) return true;
  return isoDate.startsWith(state.viewMonth);
}

function getScopedData() {
  return {
    gastos: state.gastos.filter((g) => matchesPeriod(g.data_gasto)),
    receitas: state.receitas.filter((r) => matchesPeriod(r.data_receita)),
    investimentos: state.investimentos.filter((i) => matchesPeriod(i.data_aporte))
  };
}

function showBanner(message, type = 'success') {
  const banner = document.getElementById('status-banner');
  banner.textContent = message;
  banner.className = `banner ${type}`;
}

function hideBanner() {
  document.getElementById('status-banner').className = 'banner hidden';
}

function setupTabs() {
  const buttons = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.tab-panel');

  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      buttons.forEach((b) => b.classList.toggle('active', b === btn));
      panels.forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    });
  });
}

function setupQuickExpenses() {
  const container = document.getElementById('quick-expenses');
  container.innerHTML = PRINCIPAIS_GASTOS.map(
    (item, idx) => `<button type="button" class="chip-btn" data-quick-idx="${idx}">${escapeHtml(item.label)}</button>`
  ).join('');

  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-quick-idx]');
    if (!btn) return;
    const item = PRINCIPAIS_GASTOS[Number(btn.dataset.quickIdx)];
    if (!item) return;

    document.getElementById('gasto-descricao').value = item.descricao;
    document.getElementById('gasto-categoria').value = item.categoria;
    document.getElementById('gasto-pagamento').value = item.pagamento;
    document.getElementById('gasto-recorrente').checked = item.recorrente;
    document.getElementById('gasto-valor').focus();
  });
}

function setupQuickContas() {
  const container = document.getElementById('quick-contas');
  container.innerHTML = PRINCIPAIS_CONTAS.map(
    (item, idx) => `<button type="button" class="chip-btn" data-quick-conta-idx="${idx}">${escapeHtml(item.label)}</button>`
  ).join('');

  container.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-quick-conta-idx]');
    if (!btn) return;
    const item = PRINCIPAIS_CONTAS[Number(btn.dataset.quickContaIdx)];
    if (!item) return;

    document.getElementById('conta-descricao').value = item.descricao;
    document.getElementById('conta-categoria').value = item.categoria;
    document.getElementById('conta-pagamento').value = item.pagamento;
    document.getElementById('conta-recorrente').checked = item.recorrente;
    document.getElementById('conta-valor').focus();
  });
}

function renderSummary() {
  const scoped = getScopedData();
  const totalGanhos = scoped.receitas.reduce((acc, r) => acc + Number(r.valor || 0), 0);
  const totalGastos = scoped.gastos.reduce((acc, g) => acc + Number(g.valor || 0), 0);
  const saldo = totalGanhos - totalGastos;

  const totalAportado = scoped.investimentos.reduce((acc, i) => acc + Number(i.valor_aportado || 0), 0);
  const totalAtual = scoped.investimentos.reduce((acc, i) => acc + Number(i.valor_atual || 0), 0);

  const periodLabel = state.selectedDay
    ? `Dia ${formatDate(state.selectedDay)}`
    : state.showAllMonths
      ? 'Todos os meses'
      : formatMonthLabel(state.viewMonth);

  document.getElementById('kpi-total-ganhos').textContent = formatCurrency(totalGanhos);
  document.getElementById('kpi-ganhos-meta').textContent = `${scoped.receitas.length} receita(s)`;

  document.getElementById('kpi-total-gastos').textContent = formatCurrency(totalGastos);
  document.getElementById('kpi-gastos-meta').textContent = `${scoped.gastos.length} lançamento(s)`;

  const saldoEl = document.getElementById('kpi-saldo-mensal');
  saldoEl.textContent = formatCurrency(saldo);
  saldoEl.className = `kpi-value ${saldo >= 0 ? 'positive' : 'negative'}`;

  const comprometimento = totalGanhos > 0 ? (totalGastos / totalGanhos) * 100 : 0;
  document.getElementById('kpi-comprometimento').textContent =
    totalGanhos > 0
      ? `${comprometimento.toFixed(1)}% da renda gasta`
      : 'Cadastre seus ganhos para comparar';

  const diffInv = totalAtual - totalAportado;
  const pctInv = totalAportado > 0 ? (diffInv / totalAportado) * 100 : 0;
  const patrimonioEl = document.getElementById('kpi-patrimonio-atual');
  patrimonioEl.textContent = formatCurrency(totalAtual);
  patrimonioEl.className = `kpi-value ${diffInv >= 0 ? 'positive' : 'negative'}`;

  const signalInv = diffInv >= 0 ? '+' : '';
  document.getElementById('kpi-rentabilidade').textContent =
    `Aportado: ${formatCurrency(totalAportado)} (${signalInv}${pctInv.toFixed(2)}%)`;

  // Barra comparativa Ganhos vs Gastos
  document.getElementById('comparison-subtitle').textContent = `Comparativo em: ${periodLabel}`;

  // Fórmula explícita: Ganhos − Gastos = X
  document.getElementById('formula-ganhos').textContent = formatCurrency(totalGanhos);
  document.getElementById('formula-gastos').textContent = formatCurrency(totalGastos);
  const formulaResEl = document.getElementById('formula-resultado');
  formulaResEl.textContent = formatCurrency(saldo);
  formulaResEl.className = saldo >= 0 ? 'positive' : 'negative';

  const barPct = totalGanhos > 0 ? Math.min((totalGastos / totalGanhos) * 100, 100) : totalGastos > 0 ? 100 : 0;
  document.getElementById('comparison-bar-gastos').style.width = `${barPct}%`;

  const statusBadge = document.getElementById('comparison-status');
  if (totalGanhos === 0 && totalGastos === 0) {
    statusBadge.textContent = 'Sem movimentações';
    statusBadge.className = 'comparison-badge';
  } else if (saldo >= 0) {
    statusBadge.textContent = 'Superávit (no azul)';
    statusBadge.className = 'comparison-badge positive';
  } else {
    statusBadge.textContent = 'Déficit (gastando mais que ganha)';
    statusBadge.className = 'comparison-badge negative';
  }

  document.getElementById('legend-gastos').textContent = `Gastos: ${formatCurrency(totalGastos)}`;
  document.getElementById('legend-sobra').textContent =
    saldo >= 0 ? `Sobra / Economia: ${formatCurrency(saldo)}` : `Excedente gasto: ${formatCurrency(Math.abs(saldo))}`;
}

function renderBreakdown(containerId, itemsMap, total, isInvestment = false) {
  const container = document.getElementById(containerId);
  const entries = Object.entries(itemsMap).sort((a, b) => b[1] - a[1]);

  if (!entries.length) {
    container.innerHTML = '<p class="empty-state">Nenhum registro no período selecionado.</p>';
    return;
  }

  container.innerHTML = entries
    .map(([label, amount]) => {
      const pct = total > 0 ? (amount / total) * 100 : 0;
      return `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <span>${escapeHtml(label)}</span>
            <strong>${formatCurrency(amount)} (${pct.toFixed(1)}%)</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${isInvestment ? 'investment' : ''}" style="width: ${Math.min(pct, 100)}%"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderGastos() {
  const scoped = getScopedData().gastos;
  const filterValue = document.getElementById('filtro-categoria').value;
  const filtered = filterValue === 'Todas' ? scoped : scoped.filter((item) => item.categoria === filterValue);

  const totalGastos = scoped.reduce((acc, g) => acc + Number(g.valor || 0), 0);
  const byCategory = scoped.reduce((acc, g) => {
    acc[g.categoria] = (acc[g.categoria] || 0) + Number(g.valor || 0);
    return acc;
  }, {});
  renderBreakdown('gastos-breakdown', byCategory, totalGastos, false);

  const listEl = document.getElementById('lista-gastos');
  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhum gasto encontrado para este período/filtro.</p>';
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (g) => `
      <div class="record-item">
        <div>
          <div class="record-title">${escapeHtml(g.descricao)}</div>
          <div class="record-meta">
            <span class="badge">${escapeHtml(g.categoria)}</span>
            ${g.recorrente ? '<span class="badge recurring">Recorrente</span>' : ''}
            <span>${escapeHtml(g.forma_pagamento)}</span>
            <span>• ${escapeHtml(formatDate(g.data_gasto))}</span>
          </div>
        </div>
        <div class="record-right">
          <div class="record-amount">
            <strong class="negative">-${formatCurrency(g.valor)}</strong>
          </div>
          <button class="delete-item-btn" data-delete-table="gastos" data-delete-id="${g.id}" title="Excluir gasto" type="button">×</button>
          <button class="edit-item-btn" data-edit-table="gastos" data-edit-id="${g.id}" title="Editar gasto" type="button">✎</button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderReceitas() {
  const scoped = getScopedData().receitas;
  const listEl = document.getElementById('lista-receitas');

  if (!scoped.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhum ganho cadastrado para este período.</p>';
    return;
  }

  listEl.innerHTML = scoped
    .map(
      (r) => `
      <div class="record-item">
        <div>
          <div class="record-title">${escapeHtml(r.descricao)}</div>
          <div class="record-meta">
            <span class="badge income-type">${escapeHtml(r.categoria)}</span>
            ${r.recorrente ? '<span class="badge recurring">Fixo</span>' : ''}
            <span>• ${escapeHtml(formatDate(r.data_receita))}</span>
          </div>
        </div>
        <div class="record-right">
          <div class="record-amount">
            <strong class="positive">+${formatCurrency(r.valor)}</strong>
          </div>
          <button class="delete-item-btn" data-delete-table="receitas" data-delete-id="${r.id}" title="Excluir ganho" type="button">×</button>
          <button class="edit-item-btn" data-edit-table="receitas" data-edit-id="${r.id}" title="Editar ganho" type="button">✎</button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderInvestimentos() {
  const scoped = getScopedData().investimentos;
  const filterValue = document.getElementById('filtro-tipo-inv').value;
  const filtered = filterValue === 'Todos' ? scoped : scoped.filter((item) => item.tipo === filterValue);

  const totalAtual = scoped.reduce((acc, i) => acc + Number(i.valor_atual || 0), 0);
  const byType = scoped.reduce((acc, i) => {
    acc[i.tipo] = (acc[i.tipo] || 0) + Number(i.valor_atual || 0);
    return acc;
  }, {});
  renderBreakdown('investimentos-breakdown', byType, totalAtual, true);

  const listEl = document.getElementById('lista-investimentos');
  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhum investimento encontrado para este período/filtro.</p>';
    return;
  }

  listEl.innerHTML = filtered
    .map((inv) => {
      const aportado = Number(inv.valor_aportado || 0);
      const atual = Number(inv.valor_atual || 0);
      const ganho = atual - aportado;
      const pct = aportado > 0 ? (ganho / aportado) * 100 : 0;
      const signal = ganho >= 0 ? '+' : '';

      return `
        <div class="record-item">
          <div>
            <div class="record-title">${escapeHtml(inv.ativo)}</div>
            <div class="record-meta">
              <span class="badge inv-type">${escapeHtml(inv.tipo)}</span>
              <span>${escapeHtml(inv.corretora)}</span>
              <span>• Aporte em ${escapeHtml(formatDate(inv.data_aporte))}</span>
              ${Number(inv.rentabilidade_anual) > 0 ? `<span>• ${Number(inv.rentabilidade_anual).toFixed(2)}% a.a.</span>` : ''}
            </div>
            ${inv.observacoes ? `<div class="record-meta" style="margin-top:4px">${escapeHtml(inv.observacoes)}</div>` : ''}
          </div>
          <div class="record-right">
            <div class="record-amount">
              <strong class="${ganho >= 0 ? 'positive' : 'negative'}">${formatCurrency(atual)}</strong>
              <small>Aporte: ${formatCurrency(aportado)} (${signal}${pct.toFixed(2)}%)</small>
            </div>
            <button class="delete-item-btn" data-delete-table="investimentos" data-delete-id="${inv.id}" title="Excluir investimento" type="button">×</button>
            <button class="edit-item-btn" data-edit-table="investimentos" data-edit-id="${inv.id}" title="Editar investimento" type="button">✎</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderCalendar() {
  document.getElementById('calendar-month-label').textContent = formatMonthLabel(state.viewMonth);
  document.getElementById('btn-all-months').classList.toggle('active', state.showAllMonths);

  const [year, month] = state.viewMonth.split('-').map(Number);
  const firstWeekday = new Date(year, month - 1, 1).getDay();
  const daysInMonth = new Date(year, month, 0).getDate();
  const today = todayIso();

  const gastoDays = new Set(state.gastos.map((g) => g.data_gasto));
  const ganhoDays = new Set(state.receitas.map((r) => r.data_receita));
  const invDays = new Set(state.investimentos.map((i) => i.data_aporte));

  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push('<span class="cal-day empty"></span>');
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const iso = `${state.viewMonth}-${String(day).padStart(2, '0')}`;
    const isToday = iso === today;
    const isSelected = iso === state.selectedDay;
    const dots = [
      gastoDays.has(iso) ? '<i class="dot dot-gasto"></i>' : '',
      ganhoDays.has(iso) ? '<i class="dot dot-ganho"></i>' : '',
      invDays.has(iso) ? '<i class="dot dot-inv"></i>' : ''
    ].join('');

    cells.push(`
      <button type="button" class="cal-day ${isToday ? 'today' : ''} ${isSelected ? 'selected' : ''}" data-cal-day="${iso}">
        <span>${day}</span>
        <span class="cal-dots">${dots}</span>
      </button>
    `);
  }

  document.getElementById('calendar-grid').innerHTML = cells.join('');

  // Resumo do dia selecionado
  const dayBox = document.getElementById('calendar-day-box');
  if (state.selectedDay) {
    const dayGastos = state.gastos.filter((g) => g.data_gasto === state.selectedDay).reduce((a, b) => a + Number(b.valor || 0), 0);
    const dayGanhos = state.receitas.filter((r) => r.data_receita === state.selectedDay).reduce((a, b) => a + Number(b.valor || 0), 0);
    document.getElementById('day-summary-title').textContent = formatDate(state.selectedDay);
    document.getElementById('day-summary-text').textContent = `Ganhos: ${formatCurrency(dayGanhos)} • Gastos: ${formatCurrency(dayGastos)}`;
    dayBox.classList.remove('hidden');
  } else {
    dayBox.classList.add('hidden');
  }

  // Lista do mês atual + meses anteriores (últimos 12 meses)
  const monthsListEl = document.getElementById('months-list');
  const monthItems = [];
  for (let i = 0; i < 12; i++) {
    const ym = shiftYearMonth(currentYearMonth, -i);
    const totalGastoMes = state.gastos
      .filter((g) => g.data_gasto?.startsWith(ym))
      .reduce((acc, g) => acc + Number(g.valor || 0), 0);
    const isActive = !state.showAllMonths && state.viewMonth === ym;

    monthItems.push(`
      <button type="button" class="month-item ${isActive ? 'active' : ''}" data-select-month="${ym}">
        <span>${escapeHtml(formatMonthLabel(ym))}${i === 0 ? ' (Atual)' : ''}</span>
        <small>${formatCurrency(totalGastoMes)}</small>
      </button>
    `);
  }
  monthsListEl.innerHTML = monthItems.join('');
}

function renderContasProximoMes() {
  const contas = state.contasProximoMes;
  const filterValue = document.getElementById('filtro-categoria-conta').value;
  const filtered = filterValue === 'Todas' ? contas : contas.filter((item) => item.categoria === filterValue);

  const totalContas = contas.reduce((acc, c) => acc + Number(c.valor || 0), 0);
  const nextYm = shiftYearMonth(currentYearMonth, 1);

  document.getElementById('contas-total-badge').textContent = formatCurrency(totalContas);
  document.getElementById('contas-mes-label').textContent = `Referência principal: ${formatMonthLabel(nextYm)} • ${contas.length} conta(s) cadastrada(s)`;

  const byCategory = contas.reduce((acc, c) => {
    acc[c.categoria] = (acc[c.categoria] || 0) + Number(c.valor || 0);
    return acc;
  }, {});
  renderBreakdown('contas-breakdown', byCategory, totalContas, false);

  const listEl = document.getElementById('lista-contas');
  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhuma conta do próximo mês cadastrada para este filtro.</p>';
    return;
  }

  listEl.innerHTML = filtered
    .map(
      (c) => `
      <div class="record-item">
        <div>
          <div class="record-title">${escapeHtml(c.descricao)}</div>
          <div class="record-meta">
            <span class="badge">${escapeHtml(c.categoria)}</span>
            ${c.recorrente ? '<span class="badge recurring">Recorrente</span>' : ''}
            <span>${escapeHtml(c.forma_pagamento)}</span>
            <span>• Vence em ${escapeHtml(formatDate(c.data_vencimento))}</span>
          </div>
        </div>
        <div class="record-right">
          <div class="record-amount">
            <strong class="negative">-${formatCurrency(c.valor)}</strong>
          </div>
          <button class="delete-item-btn" data-delete-table="contas_proximo_mes" data-delete-id="${c.id}" title="Excluir conta" type="button">×</button>
          <button class="edit-item-btn" data-edit-table="contas_proximo_mes" data-edit-id="${c.id}" title="Editar conta" type="button">✎</button>
        </div>
      </div>
    `
    )
    .join('');
}

function renderResumoEDicas() {
  const scoped = getScopedData();
  const totalGanhos = scoped.receitas.reduce((acc, r) => acc + Number(r.valor || 0), 0);
  const totalGastos = scoped.gastos.reduce((acc, g) => acc + Number(g.valor || 0), 0);
  const totalProxMes = state.contasProximoMes.reduce((acc, c) => acc + Number(c.valor || 0), 0);

  const periodLabel = state.selectedDay
    ? `Dia ${formatDate(state.selectedDay)}`
    : state.showAllMonths
      ? 'Todos os meses'
      : formatMonthLabel(state.viewMonth);

  document.getElementById('dicas-subtitle').textContent = `Análise automática em: ${periodLabel}`;
  document.getElementById('dicas-total-gastos').textContent = formatCurrency(totalGastos);

  const pctRenda = totalGanhos > 0 ? (totalGastos / totalGanhos) * 100 : 0;
  document.getElementById('dicas-pct-renda').textContent =
    totalGanhos > 0 ? `${pctRenda.toFixed(1)}% da renda comprometida` : 'Cadastre ganhos para calcular %';

  document.getElementById('dicas-prox-mes').textContent = formatCurrency(totalProxMes);
  document.getElementById('dicas-prox-mes-meta').textContent = `${state.contasProximoMes.length} conta(s) planejada(s)`;

  const byCategory = scoped.gastos.reduce((acc, g) => {
    acc[g.categoria] = (acc[g.categoria] || 0) + Number(g.valor || 0);
    return acc;
  }, {});
  const sorted = Object.entries(byCategory).sort((a, b) => b[1] - a[1]);

  const saudeBadge = document.getElementById('dicas-saude-badge');
  if (totalGastos === 0) {
    saudeBadge.textContent = 'Sem gastos no período';
    saudeBadge.className = 'comparison-badge';
    document.getElementById('dicas-maior-cat').textContent = '—';
    document.getElementById('dicas-maior-cat-valor').textContent = 'R$ 0,00';
    document.getElementById('dicas-economia-potencial').textContent = 'R$ 0,00';
    document.getElementById('dicas-lista').innerHTML =
      '<p class="empty-state">Cadastre seus gastos na aba "Controle de Gastos" para receber dicas sobre onde gastar menos.</p>';
    document.getElementById('dicas-ranking').innerHTML =
      '<p class="empty-state">Nenhum gasto no período selecionado.</p>';
    return;
  }

  const [topCat, topVal] = sorted[0];
  document.getElementById('dicas-maior-cat').textContent = topCat;
  document.getElementById('dicas-maior-cat-valor').textContent =
    `${formatCurrency(topVal)} (${((topVal / totalGastos) * 100).toFixed(1)}%)`;

  const totalVariaveis = sorted
    .filter(([cat]) => CATEGORIAS_VARIAVEIS.has(cat))
    .reduce((acc, [, val]) => acc + val, 0);
  const economiaPotencial = totalVariaveis * 0.2;
  document.getElementById('dicas-economia-potencial').textContent = formatCurrency(economiaPotencial);

  if (totalGanhos > 0) {
    if (pctRenda > 100) {
      saudeBadge.textContent = 'Alerta: gastando mais que ganha';
      saudeBadge.className = 'comparison-badge negative';
    } else if (pctRenda > 80) {
      saudeBadge.textContent = 'Atenção: margem apertada';
      saudeBadge.className = 'comparison-badge warning';
    } else {
      saudeBadge.textContent = 'Saudável: sobrando no mês';
      saudeBadge.className = 'comparison-badge positive';
    }
  } else {
    saudeBadge.textContent = 'Análise por categoria';
    saudeBadge.className = 'comparison-badge';
  }

  // Ranking completo
  document.getElementById('dicas-ranking').innerHTML = sorted
    .map(([cat, amount]) => {
      const pctGasto = (amount / totalGastos) * 100;
      const pctRendaCat = totalGanhos > 0 ? ` • ${((amount / totalGanhos) * 100).toFixed(1)}% da renda` : '';
      return `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <span>${escapeHtml(cat)} ${CATEGORIAS_VARIAVEIS.has(cat) ? '<span class="badge recurring">Variável</span>' : '<span class="badge">Essencial</span>'}</span>
            <strong>${formatCurrency(amount)} (${pctGasto.toFixed(1)}% dos gastos${pctRendaCat})</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${Math.min(pctGasto, 100)}%"></div>
          </div>
        </div>
      `;
    })
    .join('');

  // Dicas priorizando variáveis com maior peso e o maior gasto geral
  const dicas = [];
  const variaveisSorted = sorted.filter(([cat]) => CATEGORIAS_VARIAVEIS.has(cat));

  variaveisSorted.slice(0, 3).forEach(([cat, amount], idx) => {
    const pct = (amount / totalGastos) * 100;
    const economia20 = amount * 0.2;
    const prioridade = idx === 0 ? 'Prioridade alta' : 'Dica de economia';
    dicas.push({
      titulo: `Reduza gastos em ${cat}`,
      badge: prioridade,
      badgeClass: idx === 0 ? 'negative' : 'recurring',
      resumo: `${cat} representa ${pct.toFixed(1)}% dos seus gastos (${formatCurrency(amount)}).`,
      acao: DICAS_POR_CATEGORIA[cat] || 'Estabeleça um limite mensal menor para esta categoria.',
      economia: `Cortando 20%, você economiza cerca de ${formatCurrency(economia20)}/mês.`
    });
  });

  if (!CATEGORIAS_VARIAVEIS.has(topCat)) {
    dicas.unshift({
      titulo: `Seu maior gasto atual é ${topCat}`,
      badge: 'Maior impacto',
      badgeClass: 'negative',
      resumo: `${topCat} soma ${formatCurrency(topVal)} (${((topVal / totalGastos) * 100).toFixed(1)}% do total).`,
      acao: DICAS_POR_CATEGORIA[topCat] || 'Revise os contratos e lançamentos dessa categoria.',
      economia: `Uma redução de 10% aqui libera ${formatCurrency(topVal * 0.1)} no orçamento.`
    });
  }

  if (totalGanhos > 0 && totalProxMes > totalGanhos * 0.6) {
    dicas.push({
      titulo: 'Atenção às Contas do Mês Seguinte',
      badge: 'Planejamento',
      badgeClass: 'warning',
      resumo: `Suas contas previstas para o próximo mês (${formatCurrency(totalProxMes)}) já comprometem ${((totalProxMes / totalGanhos) * 100).toFixed(1)}% dos ganhos do período.`,
      acao: 'Revise faturas de cartão de crédito, streamings e sócios/clubes antes do fechamento do mês.',
      economia: 'Antecipar cortes evita entrar no vermelho no mês seguinte.'
    });
  }

  document.getElementById('dicas-lista').innerHTML = dicas
    .map(
      (d) => `
      <article class="tip-card">
        <div class="opp-meta">
          <span class="badge ${d.badgeClass}">${escapeHtml(d.badge)}</span>
        </div>
        <h3>${escapeHtml(d.titulo)}</h3>
        <p class="hint" style="margin:4px 0 6px">${escapeHtml(d.resumo)}</p>
        <p class="tip-action">${escapeHtml(d.acao)}</p>
        <strong class="positive tip-saving">${escapeHtml(d.economia)}</strong>
      </article>
    `
    )
    .join('');
}

function renderAll() {
  renderSummary();
  renderGastos();
  renderReceitas();
  renderContasProximoMes();
  renderResumoEDicas();
  renderInvestimentos();
  renderCalendar();
}

async function loadAllData() {
  if (!state.user) return;

  const [gastosRes, receitasRes, contasRes, invRes] = await Promise.all([
    supabase.from('gastos').select('*').order('data_gasto', { ascending: false }).order('id', { ascending: false }),
    supabase.from('receitas').select('*').order('data_receita', { ascending: false }).order('id', { ascending: false }),
    supabase.from('contas_proximo_mes').select('*').order('data_vencimento', { ascending: true }).order('id', { ascending: false }),
    supabase.from('investimentos').select('*').order('data_aporte', { ascending: false }).order('id', { ascending: false })
  ]);

  if (gastosRes.error) {
    showBanner(`Erro ao carregar gastos: ${gastosRes.error.message}`, 'error');
    return;
  }
  if (receitasRes.error) {
    showBanner(`Erro ao carregar ganhos: ${receitasRes.error.message}`, 'error');
    return;
  }
  if (contasRes.error) {
    showBanner(`Erro ao carregar contas do próximo mês: ${contasRes.error.message}`, 'error');
    return;
  }
  if (invRes.error) {
    showBanner(`Erro ao carregar investimentos: ${invRes.error.message}`, 'error');
    return;
  }

  state.gastos = gastosRes.data || [];
  state.receitas = receitasRes.data || [];
  state.contasProximoMes = contasRes.data || [];
  state.investimentos = invRes.data || [];
  renderAll();
}

async function resetTable(table, label) {
  if (!state.user) return;
  const confirmed = window.confirm(`Tem certeza que deseja zerar todos os registros de ${label}? Esta ação não pode ser desfeita.`);
  if (!confirmed) return;

  hideBanner();
  const { error } = await supabase.from(table).delete().eq('user_id', state.user.id);
  if (error) {
    showBanner(`Erro ao zerar ${label}: ${error.message}`, 'error');
    return;
  }

  showBanner(`Todos os registros de ${label} foram zerados!`, 'success');
  await loadAllData();
}

function updateAuthUI(session) {
  state.user = session?.user ?? null;

  const authScreen = document.getElementById('auth-screen');
  const appContent = document.getElementById('app-content');
  const refreshBtn = document.getElementById('btn-refresh');
  const logoutBtn = document.getElementById('btn-logout');

  if (state.user) {
    applyProfileToUI(loadSavedProfile(state.user));
    authScreen.classList.add('hidden');
    authScreen.hidden = true;
    appContent.classList.remove('hidden');
    appContent.hidden = false;
    refreshBtn.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
    loadAllData();
  } else {
    state.gastos = [];
    state.receitas = [];
    state.contasProximoMes = [];
    state.investimentos = [];
    authScreen.classList.remove('hidden');
    authScreen.hidden = false;
    appContent.classList.add('hidden');
    appContent.hidden = true;
    refreshBtn.classList.add('hidden');
    logoutBtn.classList.add('hidden');
  }
}

function setupAuth() {
  const tabLogin = document.getElementById('auth-tab-login');
  const tabSignup = document.getElementById('auth-tab-signup');
  const formLogin = document.getElementById('form-login');
  const formSignup = document.getElementById('form-signup');

  tabLogin.addEventListener('click', () => {
    tabLogin.classList.add('active');
    tabSignup.classList.remove('active');
    formLogin.classList.remove('hidden');
    formSignup.classList.add('hidden');
    hideBanner();
  });

  tabSignup.addEventListener('click', () => {
    tabSignup.classList.add('active');
    tabLogin.classList.remove('active');
    formSignup.classList.remove('hidden');
    formLogin.classList.add('hidden');
    hideBanner();
  });

  formLogin.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitBtn = formLogin.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;

    const { error } = await supabase.auth.signInWithPassword({ email, password });
    submitBtn.disabled = false;

    if (error) {
      showBanner(`Erro ao entrar: ${error.message}`, 'error');
      return;
    }

    formLogin.reset();
    showBanner('Login realizado com sucesso!', 'success');
  });

  formSignup.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitBtn = formSignup.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const nome = document.getElementById('signup-nome').value.trim();
    const email = document.getElementById('signup-email').value.trim();
    const password = document.getElementById('signup-password').value;

    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { nome } }
    });

    if (error) {
      submitBtn.disabled = false;
      showBanner(`Erro ao criar conta: ${error.message}`, 'error');
      return;
    }

    if (data.session) {
      submitBtn.disabled = false;
      formSignup.reset();
      updateAuthUI(data.session);
      showBanner('Conta criada! Bem-vindo ao seu painel de controle.', 'success');
      return;
    }

    // Se o projeto não retornou sessão imediata, tenta login direto
    const loginRes = await supabase.auth.signInWithPassword({ email, password });
    submitBtn.disabled = false;

    if (loginRes.data?.session) {
      formSignup.reset();
      updateAuthUI(loginRes.data.session);
      showBanner('Conta criada! Bem-vindo ao seu painel de controle.', 'success');
      return;
    }

    formSignup.reset();
    showBanner(
      'Conta criada, mas o Supabase ainda está exigindo confirmação de e-mail. Confirme no e-mail enviado ou desative "Confirm email" no painel do Supabase (Authentication > Providers > Email) para entrar direto.',
      'error'
    );
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    hideBanner();
    const { error } = await supabase.auth.signOut();
    if (error) {
      showBanner(`Erro ao sair: ${error.message}`, 'error');
      return;
    }
    showBanner('Você saiu da sua conta.', 'success');
  });

  supabase.auth.onAuthStateChange((_event, session) => {
    updateAuthUI(session);
  });
}

function setupActions() {
  document.getElementById('gasto-data').value = todayIso();
  document.getElementById('receita-data').value = todayIso();
  document.getElementById('conta-data').value = nextMonthDefaultIso();
  document.getElementById('inv-data').value = todayIso();

  document.getElementById('form-gasto').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const payload = {
      user_id: state.user.id,
      descricao: document.getElementById('gasto-descricao').value.trim(),
      categoria: document.getElementById('gasto-categoria').value,
      valor: Number(document.getElementById('gasto-valor').value),
      forma_pagamento: document.getElementById('gasto-pagamento').value,
      recorrente: document.getElementById('gasto-recorrente').checked,
      data_gasto: document.getElementById('gasto-data').value
    };

    const { error } = await supabase.from('gastos').insert([payload]);
    submitBtn.disabled = false;

    if (error) {
      showBanner(`Erro ao cadastrar gasto: ${error.message}`, 'error');
      return;
    }

    form.reset();
    document.getElementById('gasto-data').value = todayIso();
    showBanner('Gasto cadastrado com sucesso!', 'success');
    await loadAllData();
  });

  document.getElementById('form-receita').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const payload = {
      user_id: state.user.id,
      descricao: document.getElementById('receita-descricao').value.trim(),
      categoria: document.getElementById('receita-categoria').value,
      valor: Number(document.getElementById('receita-valor').value),
      recorrente: document.getElementById('receita-recorrente').checked,
      data_receita: document.getElementById('receita-data').value
    };

    const { error } = await supabase.from('receitas').insert([payload]);
    submitBtn.disabled = false;

    if (error) {
      showBanner(`Erro ao cadastrar ganho: ${error.message}`, 'error');
      return;
    }

    form.reset();
    document.getElementById('receita-data').value = todayIso();
    showBanner('Ganho cadastrado com sucesso!', 'success');
    await loadAllData();
  });

  document.getElementById('form-conta').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const payload = {
      user_id: state.user.id,
      descricao: document.getElementById('conta-descricao').value.trim(),
      categoria: document.getElementById('conta-categoria').value,
      valor: Number(document.getElementById('conta-valor').value),
      forma_pagamento: document.getElementById('conta-pagamento').value,
      recorrente: document.getElementById('conta-recorrente').checked,
      data_vencimento: document.getElementById('conta-data').value
    };

    const { error } = await supabase.from('contas_proximo_mes').insert([payload]);
    submitBtn.disabled = false;

    if (error) {
      showBanner(`Erro ao cadastrar conta do próximo mês: ${error.message}`, 'error');
      return;
    }

    form.reset();
    document.getElementById('conta-data').value = nextMonthDefaultIso();
    document.getElementById('conta-recorrente').checked = true;
    showBanner('Conta do próximo mês cadastrada com sucesso!', 'success');
    await loadAllData();
  });

  document.getElementById('form-investimento').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const valorAportado = Number(document.getElementById('inv-aportado').value);
    const valorAtualRaw = document.getElementById('inv-atual').value;
    const valorAtual = valorAtualRaw === '' ? valorAportado : Number(valorAtualRaw);

    const payload = {
      user_id: state.user.id,
      ativo: document.getElementById('inv-ativo').value.trim(),
      tipo: document.getElementById('inv-tipo').value,
      corretora: document.getElementById('inv-corretora').value.trim(),
      valor_aportado: valorAportado,
      valor_atual: valorAtual,
      rentabilidade_anual: Number(document.getElementById('inv-rentabilidade').value || 0),
      data_aporte: document.getElementById('inv-data').value,
      observacoes: document.getElementById('inv-obs').value.trim() || null
    };

    const { error } = await supabase.from('investimentos').insert([payload]);
    submitBtn.disabled = false;

    if (error) {
      showBanner(`Erro ao cadastrar investimento: ${error.message}`, 'error');
      return;
    }

    form.reset();
    document.getElementById('inv-rentabilidade').value = '0';
    document.getElementById('inv-data').value = todayIso();
    showBanner('Investimento cadastrado com sucesso!', 'success');
    await loadAllData();
  });

  // Exclusão individual delegada
  document.addEventListener('click', async (event) => {
    const delBtn = event.target.closest('[data-delete-table]');
    if (!delBtn) return;

    const table = delBtn.dataset.deleteTable;
    const id = Number(delBtn.dataset.deleteId);
    delBtn.disabled = true;
    hideBanner();

    const { error } = await supabase.from(table).delete().eq('id', id);
    if (error) {
      delBtn.disabled = false;
      showBanner(`Erro ao excluir registro: ${error.message}`, 'error');
      return;
    }

    showBanner('Registro removido.', 'success');
    await loadAllData();
  });

  // Botões de zerar
  document.getElementById('btn-zerar-gastos').addEventListener('click', () => resetTable('gastos', 'gastos'));
  document.getElementById('btn-zerar-receitas').addEventListener('click', () => resetTable('receitas', 'ganhos'));
  document.getElementById('btn-zerar-contas').addEventListener('click', () => resetTable('contas_proximo_mes', 'contas do próximo mês'));
  document.getElementById('btn-zerar-investimentos').addEventListener('click', () => resetTable('investimentos', 'investimentos'));

  // Filtros e atualização
  document.getElementById('filtro-categoria').addEventListener('change', renderGastos);
  document.getElementById('filtro-categoria-conta').addEventListener('change', renderContasProximoMes);
  document.getElementById('filtro-tipo-inv').addEventListener('change', renderInvestimentos);
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    hideBanner();
    await loadAllData();
    showBanner('Dados atualizados!', 'success');
  });

  // Controles do calendário
  document.getElementById('btn-prev-month').addEventListener('click', () => {
    state.viewMonth = shiftYearMonth(state.viewMonth, -1);
    state.showAllMonths = false;
    state.selectedDay = null;
    renderAll();
  });

  document.getElementById('btn-next-month').addEventListener('click', () => {
    state.viewMonth = shiftYearMonth(state.viewMonth, 1);
    state.showAllMonths = false;
    state.selectedDay = null;
    renderAll();
  });

  document.getElementById('btn-all-months').addEventListener('click', () => {
    state.showAllMonths = !state.showAllMonths;
    state.selectedDay = null;
    renderAll();
  });

  document.getElementById('btn-clear-day').addEventListener('click', () => {
    state.selectedDay = null;
    renderAll();
  });

  document.getElementById('calendar-grid').addEventListener('click', (event) => {
    const dayBtn = event.target.closest('[data-cal-day]');
    if (!dayBtn) return;
    const day = dayBtn.dataset.calDay;
    state.selectedDay = state.selectedDay === day ? null : day;
    state.showAllMonths = false;
    renderAll();
  });

  document.getElementById('months-list').addEventListener('click', (event) => {
    const monthBtn = event.target.closest('[data-select-month]');
    if (!monthBtn) return;
    state.viewMonth = monthBtn.dataset.selectMonth;
    state.showAllMonths = false;
    state.selectedDay = null;
    renderAll();
  });

  const toggleMonthsBtn = document.getElementById('btn-toggle-months');
  const monthsList = document.getElementById('months-list');
  const toggleChevron = document.getElementById('months-toggle-icon');
  toggleMonthsBtn.addEventListener('click', () => {
    const collapsed = monthsList.classList.toggle('hidden');
    toggleMonthsBtn.setAttribute('aria-expanded', String(!collapsed));
    toggleChevron.textContent = collapsed ? '▸' : '▾';
  });

  setupBolsa();
}

function getRateByModalidade(key) {
  const cdi = state.market.cdi || 13.65;
  const ipca = state.market.ipca || 4.82;
  switch (key) {
    case 'cdi100':
      return cdi;
    case 'cdi110':
      return cdi * 1.1;
    case 'ipca65':
      return ((1 + ipca / 100) * 1.065 - 1) * 100;
    case 'fiis':
      return 11.5;
    case 'acoes':
      return 14.0;
    case 'custom':
      return Number(document.getElementById('sim-taxa-custom').value || 0);
    default:
      return cdi;
  }
}

function simulateCompound(inicial, mensal, meses, taxaAnualPct) {
  const taxaMensal = Math.pow(1 + taxaAnualPct / 100, 1 / 12) - 1;
  let total = inicial;
  for (let i = 0; i < meses; i++) {
    total = total * (1 + taxaMensal) + mensal;
  }
  const investido = inicial + mensal * meses;
  return {
    investido,
    total,
    rendimento: total - investido
  };
}

function renderSimulator() {
  const inicial = Number(document.getElementById('sim-inicial').value || 0);
  const mensal = Number(document.getElementById('sim-mensal').value || 0);
  const meses = Number(document.getElementById('sim-meses').value || 12);
  const modalidade = document.getElementById('sim-modalidade').value;

  document.getElementById('sim-taxa-custom-wrap').classList.toggle('hidden', modalidade !== 'custom');

  const taxaAnual = getRateByModalidade(modalidade);
  const res = simulateCompound(inicial, mensal, meses, taxaAnual);

  document.getElementById('sim-total-investido').textContent = formatCurrency(res.investido);
  document.getElementById('sim-rendimento').textContent = `+${formatCurrency(res.rendimento)}`;
  document.getElementById('sim-taxa-efetiva').textContent = `Taxa estimada: ${taxaAnual.toFixed(2)}% a.a.`;
  document.getElementById('sim-total-final').textContent = formatCurrency(res.total);

  const classes = [
    { nome: 'Poupança (~6,17% + TR)', taxa: 7.5 },
    { nome: 'Tesouro Selic / CDB 100% CDI', taxa: state.market.cdi },
    { nome: 'Fundos Imobiliários (~11,5% a.a.)', taxa: 11.5 },
    { nome: 'Ações / ETFs B3 (~14,0% a.a.)', taxa: 14.0 }
  ];
  const maxTotal = Math.max(...classes.map((c) => simulateCompound(inicial, mensal, meses, c.taxa).total), 1);

  document.getElementById('sim-comparativo').innerHTML = classes
    .map((c) => {
      const sim = simulateCompound(inicial, mensal, meses, c.taxa);
      const pctBar = (sim.total / maxTotal) * 100;
      return `
        <div class="breakdown-item">
          <div class="breakdown-top">
            <span>${escapeHtml(c.nome)}</span>
            <strong>${formatCurrency(sim.total)} (+${formatCurrency(sim.rendimento)})</strong>
          </div>
          <div class="progress-track">
            <div class="progress-fill investment" style="width: ${Math.min(pctBar, 100)}%"></div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderOpportunities() {
  const cdi = state.market.cdi;
  const ipca = state.market.ipca;
  const ipca65 = ((1 + ipca / 100) * 1.065 - 1) * 100;

  const oportunidades = [
    {
      titulo: 'Tesouro Selic / CDB 100%–110% CDI',
      risco: 'Baixíssimo',
      liquidez: 'Liquidez diária',
      tipo: 'Reserva de Emergência',
      corretora: 'Tesouro / Banco Digital',
      taxaAnual: cdi * 1.05,
      previsao: `${cdi.toFixed(2)}% a ${(cdi * 1.1).toFixed(2)}% a.a.`,
      desc: 'Ideal para reserva de emergência e objetivos de curto prazo com segurança e resgate rápido.'
    },
    {
      titulo: 'LCI / LCA (92% do CDI isento de IR)',
      risco: 'Baixo (FGC)',
      liquidez: 'Carência 90d+',
      tipo: 'Renda Fixa',
      corretora: 'Banco Inter / XP / BTG',
      taxaAnual: cdi * 0.92,
      previsao: `~${(cdi * 0.92).toFixed(2)}% a.a. líquido (equiv. ~${(cdi * 1.08).toFixed(2)}% bruto)`,
      desc: 'Isenta de Imposto de Renda para pessoa física; costuma superar CDBs tributados no médio prazo.'
    },
    {
      titulo: 'Tesouro IPCA+ (Inflação + 6,5% a.a.)',
      risco: 'Baixo',
      liquidez: 'Longo prazo',
      tipo: 'Tesouro Direto',
      corretora: 'Tesouro Direto',
      taxaAnual: ipca65,
      previsao: `~${ipca65.toFixed(2)}% a.a. bruto (IPCA ${ipca.toFixed(2)}% + 6,5%)`,
      desc: 'Protege seu poder de compra contra a inflação com ganho real garantido no vencimento.'
    },
    {
      titulo: 'Fundos Imobiliários (MXRF11 / HGLG11)',
      risco: 'Médio',
      liquidez: 'Bolsa (D+2)',
      tipo: 'FIIs',
      corretora: 'B3',
      taxaAnual: 11.5,
      previsao: '~10,5% a 12,5% a.a. (dividendos isentos)',
      desc: 'Gera renda passiva mensal isenta de IR com cotas negociadas diretamente na bolsa.'
    },
    {
      titulo: 'Ações Blue Chips B3 (ITUB4, BBAS3, WEGE3, PETR4)',
      risco: 'Alto',
      liquidez: 'Bolsa (D+2)',
      tipo: 'Ações',
      corretora: 'B3',
      taxaAnual: 14.0,
      previsao: '~12% a 16% a.a. (histórico longo prazo)',
      desc: 'Maior potencial de valorização e dividendos no longo prazo, com oscilação no curto prazo.'
    },
    {
      titulo: 'ETFs de Índice (BOVA11 / IVVB11)',
      risco: 'Médio-Alto',
      liquidez: 'Bolsa (D+2)',
      tipo: 'ETFs',
      corretora: 'B3',
      taxaAnual: 12.8,
      previsao: '~11% a 14% a.a. (diversificação automática)',
      desc: 'Investe em dezenas ou centenas de empresas de uma só vez (Ibovespa ou S&P 500 em dólar).'
    }
  ];

  document.getElementById('opportunities-grid').innerHTML = oportunidades
    .map(
      (op, idx) => `
      <article class="opp-card">
        <div>
          <div class="opp-meta">
            <span class="badge inv-type">${escapeHtml(op.risco)}</span>
            <span class="badge">${escapeHtml(op.liquidez)}</span>
          </div>
          <h3>${escapeHtml(op.titulo)}</h3>
          <p class="opp-return">Previsão: ${escapeHtml(op.previsao)}</p>
          <p class="hint" style="margin:6px 0 0">${escapeHtml(op.desc)}</p>
        </div>
        <button type="button" class="btn-secondary" data-use-opp="${idx}">Registrar na minha carteira</button>
      </article>
    `
    )
    .join('');

  document.getElementById('opportunities-grid').onclick = (event) => {
    const btn = event.target.closest('[data-use-opp]');
    if (!btn) return;
    const op = oportunidades[Number(btn.dataset.useOpp)];
    if (!op) return;
    prefillInvestmentForm(op.titulo, op.tipo, op.corretora, op.taxaAnual);
  };
}

function prefillInvestmentForm(ativo, tipo, corretora, rentabilidadeAnual = 0, valorSugerido = '') {
  document.getElementById('inv-ativo').value = ativo;
  document.getElementById('inv-tipo').value = tipo;
  document.getElementById('inv-corretora').value = corretora;
  document.getElementById('inv-rentabilidade').value = Number(rentabilidadeAnual).toFixed(2);
  if (valorSugerido) {
    document.getElementById('inv-aportado').value = Number(valorSugerido).toFixed(2);
    document.getElementById('inv-atual').value = Number(valorSugerido).toFixed(2);
  }
  document.querySelector('.tab-btn[data-tab="investimentos"]').click();
  document.getElementById('inv-aportado').focus();
}

function renderQuoteCard(q) {
  const up = Number(q.changePercent) >= 0;
  const signal = up ? '+' : '';
  const isIndex = q.symbol.startsWith('^');
  const priceText = isIndex
    ? `${Number(q.price).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} pts`
    : formatCurrency(q.price);

  return `
    <article class="quote-card">
      <div class="quote-top">
        <span class="quote-symbol">${escapeHtml(q.symbol)}</span>
        <span class="${up ? 'positive' : 'negative'}" style="font-weight:700;font-size:0.86rem">
          ${signal}${Number(q.changePercent).toFixed(2)}%
        </span>
      </div>
      <div class="quote-name" title="${escapeHtml(q.name)}">${escapeHtml(q.name)}</div>
      <div class="quote-price">${priceText}</div>
      ${q.low52 && q.high52 ? `<div class="quote-range">52 sem: ${formatCurrency(q.low52)} – ${formatCurrency(q.high52)}</div>` : ''}
      ${
        !isIndex
          ? `<button type="button" class="chip-btn" data-invest-symbol="${escapeHtml(q.symbol)}" data-invest-price="${Number(q.price)}">+ Investir em ${escapeHtml(q.symbol)}</button>`
          : ''
      }
    </article>
  `;
}

async function fetchB3Quotes(symbols) {
  try {
    const res = await fetch(`/api/quote?symbols=${encodeURIComponent(symbols.join(','))}`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.results) && data.results.length) {
        return data.results;
      }
    }
  } catch {
    // Fallback abaixo para ambiente local sem Vercel Functions
  }

  const freeSet = new Set(['PETR4', 'MGLU3', 'VALE3', 'ITUB4']);
  const freeSymbols = symbols.filter((s) => freeSet.has(s));
  if (!freeSymbols.length) return [];

  const res = await fetch(`https://brapi.dev/api/quote/${freeSymbols.join(',')}`);
  if (!res.ok) return [];
  const json = await res.json();
  return (json.results || []).map((r) => ({
    symbol: r.symbol,
    name: r.longName || r.shortName || r.symbol,
    currency: r.currency || 'BRL',
    price: Number(r.regularMarketPrice || 0),
    change: Number(r.regularMarketChange || 0),
    changePercent: Number(r.regularMarketChangePercent || 0),
    high52: Number(r.fiftyTwoWeekHigh || 0),
    low52: Number(r.fiftyTwoWeekLow || 0)
  }));
}

async function loadMarketData() {
  try {
    const [taxasRes, quotes] = await Promise.all([
      fetch('https://brasilapi.com.br/api/taxas/v1').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      fetchB3Quotes(['^BVSP', 'PETR4', 'VALE3', 'ITUB4', 'BBAS3', 'WEGE3', 'MXRF11', 'HGLG11', 'BOVA11', 'IVVB11'])
    ]);

    const selicObj = taxasRes.find((t) => t.nome === 'Selic');
    const cdiObj = taxasRes.find((t) => t.nome === 'CDI');
    const ipcaObj = taxasRes.find((t) => t.nome === 'IPCA');

    if (selicObj) state.market.selic = Number(selicObj.valor);
    if (cdiObj) state.market.cdi = Number(cdiObj.valor);
    if (ipcaObj) state.market.ipca = Number(ipcaObj.valor);

    document.getElementById('macro-selic').textContent = `${state.market.selic.toFixed(2)}% a.a.`;
    document.getElementById('macro-cdi').textContent = `${state.market.cdi.toFixed(2)}% a.a.`;
    document.getElementById('macro-ipca').textContent = `${state.market.ipca.toFixed(2)}% a.a.`;

    const ibov = quotes.find((q) => q.symbol === '^BVSP');
    if (ibov) {
      const up = ibov.changePercent >= 0;
      document.getElementById('macro-ibov').textContent = `${Number(ibov.price).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} pts`;
      const varEl = document.getElementById('macro-ibov-var');
      varEl.textContent = `${up ? '+' : ''}${ibov.changePercent.toFixed(2)}% hoje`;
      varEl.className = up ? 'positive' : 'negative';
    } else {
      document.getElementById('macro-ibov').textContent = 'B3 Ativa';
      document.getElementById('macro-ibov-var').textContent = 'Cotações em R$';
    }

    state.market.quotes = quotes.filter((q) => q.symbol !== '^BVSP');
    const grid = document.getElementById('b3-quotes-grid');
    grid.innerHTML = state.market.quotes.length
      ? state.market.quotes.map(renderQuoteCard).join('')
      : '<p class="empty-state">Não foi possível carregar cotações no momento.</p>';

    renderOpportunities();
    renderSimulator();
  } catch {
    renderOpportunities();
    renderSimulator();
  }
}

function setupBolsa() {
  renderOpportunities();
  renderSimulator();

  document.getElementById('btn-refresh-market').addEventListener('click', loadMarketData);

  document.getElementById('form-buscar-ticker').addEventListener('submit', async (event) => {
    event.preventDefault();
    const raw = document.getElementById('input-ticker').value.trim().toUpperCase();
    if (!raw) return;

    const resultBox = document.getElementById('ticker-search-result');
    resultBox.classList.remove('hidden');
    resultBox.innerHTML = '<p class="empty-state">Consultando cotação na B3...</p>';

    const quotes = await fetchB3Quotes([raw]);
    if (!quotes.length) {
      resultBox.innerHTML = `<p class="empty-state">Ativo "${escapeHtml(raw)}" não encontrado na B3.</p>`;
      return;
    }
    resultBox.innerHTML = `<div class="quotes-grid" style="margin-bottom:12px">${renderQuoteCard(quotes[0])}</div>`;
  });

  document.getElementById('tab-bolsa').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-invest-symbol]');
    if (!btn) return;
    const sym = btn.dataset.investSymbol;
    const price = Number(btn.dataset.investPrice || 0);
    const tipo = sym.endsWith('11') ? (sym === 'BOVA11' || sym === 'IVVB11' ? 'ETFs' : 'FIIs') : 'Ações';
    prefillInvestmentForm(sym, tipo, 'B3', tipo === 'FIIs' ? 11.5 : 14.0, price > 0 ? price : '');
  });

  ['sim-inicial', 'sim-mensal', 'sim-meses', 'sim-modalidade', 'sim-taxa-custom'].forEach((id) => {
    document.getElementById(id).addEventListener('input', renderSimulator);
    document.getElementById(id).addEventListener('change', renderSimulator);
  });

  document.getElementById('btn-usar-sobra').addEventListener('click', () => {
    const scoped = getScopedData();
    const ganhos = scoped.receitas.reduce((a, b) => a + Number(b.valor || 0), 0);
    const gastos = scoped.gastos.reduce((a, b) => a + Number(b.valor || 0), 0);
    const sobra = Math.max(ganhos - gastos, 0);
    document.getElementById('sim-mensal').value = sobra.toFixed(0);
    renderSimulator();
  });

  loadMarketData();
}

// ===== Importação de extratos bancários (qualquer formato comum) =====

const IMPORT_GASTO_CATEGORIAS = [
  'Moradia', 'Alimentação', 'Contas Fixas', 'Transporte', 'UBER/99', 'Saúde',
  'Educação', 'Lazer', 'Compras', 'Pessoas', 'Cartão de Crédito', 'Dízimo',
  'Streaming', 'Sócio (Parque Aquático / Clubes)', 'Outros'
];
const IMPORT_RECEITA_CATEGORIAS = ['Salário', 'Renda Extra', 'Rendimentos', 'Reembolso', 'PESSOAS', 'Outros'];
const IMPORT_PAGAMENTOS = ['PIX', 'Cartão de Crédito', 'Cartão de Débito', 'Boleto', 'Débito Automático', 'TED/DOC', 'Dinheiro'];

let importPreviewRows = [];

function normalizeImportKey(descricao) {
  return String(descricao || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function buildHistoryIndex() {
  const index = new Map();
  state.gastos.forEach((g) => {
    const key = normalizeImportKey(g.descricao);
    if (key && !index.has(key)) index.set(key, { tipo: 'gasto', categoria: g.categoria, forma_pagamento: g.forma_pagamento });
  });
  state.receitas.forEach((r) => {
    const key = normalizeImportKey(r.descricao);
    if (key && !index.has(key)) index.set(key, { tipo: 'receita', categoria: r.categoria });
  });
  return index;
}

function buildExistingKeys() {
  const keys = new Set();
  state.gastos.forEach((g) => keys.add(`${g.data_gasto}|${Number(g.valor).toFixed(2)}|${normalizeImportKey(g.descricao)}`));
  state.receitas.forEach((r) => keys.add(`${r.data_receita}|${Number(r.valor).toFixed(2)}|${normalizeImportKey(r.descricao)}`));
  return keys;
}

function prepareImportPreview(parsed, sourceLabel) {
  const history = buildHistoryIndex();
  const existingKeys = buildExistingKeys();

  importPreviewRows = parsed.transactions.map((tx, idx) => {
    const cls = classifyTransaction(tx);
    const learned = history.get(normalizeImportKey(tx.descricao));

    let tipo = cls.tipo;
    let categoria = cls.categoria;
    let formaPagamento = cls.forma_pagamento;

    if (learned) {
      tipo = learned.tipo;
      categoria = learned.categoria;
      formaPagamento = tipo === 'receita' ? '' : learned.forma_pagamento || formaPagamento;
    }

    if (cls.ignore) {
      categoria = 'Outros';
      formaPagamento = '';
    }

    const dupKey = `${tx.data}|${Number(tx.valor).toFixed(2)}|${normalizeImportKey(tx.descricao)}`;
    const duplicate = existingKeys.has(dupKey);

    return {
      idx,
      data: tx.data,
      descricao: tx.descricao,
      valor: tx.valor,
      tipo,
      categoria,
      forma_pagamento: formaPagamento,
      checked: !duplicate && !cls.ignore,
      duplicate,
      ignore: Boolean(cls.ignore),
      motivo: cls.motivo || '',
      uncertain: Boolean(cls.uncertain)
    };
  });

  const statusEl = document.getElementById('import-status');
  const total = parsed.transactions.length;
  if (!total) {
    statusEl.textContent = parsed.warnings?.length
      ? `${sourceLabel}: ${parsed.warnings.join(' ')}`
      : `${sourceLabel}: nenhum lançamento reconhecido no arquivo.`;
  } else {
    const parts = [
      `${total} lançamento(s) lidos`,
      parsed.warnings?.length ? parsed.warnings.join(' ') : ''
    ].filter(Boolean);
    statusEl.textContent = `${sourceLabel}: ${parts.join(' — ')}`;
  }

  renderImportPreview();
}

function renderImportPreview() {
  const summaryEl = document.getElementById('import-summary');
  const emptyEl = document.getElementById('import-empty');
  const columnsEl = document.getElementById('import-columns');
  const confirmBtn = document.getElementById('btn-import-confirm');
  const clearBtn = document.getElementById('btn-import-clear');
  const toggleGastosBtn = document.getElementById('btn-import-toggle-gastos');
  const toggleGanhosBtn = document.getElementById('btn-import-toggle-ganhos');

  const hasRows = importPreviewRows.length > 0;
  columnsEl.classList.toggle('hidden', !hasRows);
  emptyEl.classList.toggle('hidden', hasRows);
  toggleGastosBtn.disabled = !hasRows;
  toggleGanhosBtn.disabled = !hasRows;
  clearBtn.disabled = !hasRows;

  const gastosRows = importPreviewRows
    .filter((r) => r.tipo === 'gasto')
    .slice()
    .sort((a, b) => (a.data || '').localeCompare(b.data || '') || a.idx - b.idx);
  const ganhosRows = importPreviewRows
    .filter((r) => r.tipo === 'receita')
    .slice()
    .sort((a, b) => (a.data || '').localeCompare(b.data || '') || a.idx - b.idx);

  const gastosByDate = {};
  gastosRows.forEach((r) => {
    gastosByDate[r.data] = (gastosByDate[r.data] || 0) + Number(r.valor || 0);
  });
  const ganhosByDate = {};
  ganhosRows.forEach((r) => {
    ganhosByDate[r.data] = (ganhosByDate[r.data] || 0) + Number(r.valor || 0);
  });

  const renderDayHeader = (date) => {
    const saidas = gastosByDate[date] || 0;
    const entradas = ganhosByDate[date] || 0;
    const saldoDia = entradas - saidas;
    return `
      <div class="import-date-group">
        <span class="import-day-title">${escapeHtml(formatDate(date))}</span>
        <span class="import-day-totals">
          Saídas: ${formatCurrency(saidas)} • Entradas: ${formatCurrency(entradas)} • Saldo do dia:
          <strong class="${saldoDia >= 0 ? 'positive' : 'negative'}">${formatCurrency(saldoDia)}</strong>
        </span>
      </div>
    `;
  };

  const renderColumn = (rows, listId) => {
    const listEl = document.getElementById(listId);
    if (!rows.length) {
      listEl.innerHTML = '<p class="empty-state">Nenhum lançamento nesta coluna.</p>';
      return;
    }

    let html = '';
    let lastDate = null;
    rows.forEach((row) => {
      if (row.data !== lastDate) {
        lastDate = row.data;
        html += renderDayHeader(row.data);
      }

      const catList = row.tipo === 'receita' ? IMPORT_RECEITA_CATEGORIAS : IMPORT_GASTO_CATEGORIAS;
      const catOptions = catList
        .map((c) => `<option value="${escapeHtml(c)}" ${c === row.categoria ? 'selected' : ''}>${escapeHtml(c)}</option>`)
        .join('');
      const pgtoOptions = ['', ...IMPORT_PAGAMENTOS]
        .map((p) => `<option value="${escapeHtml(p)}" ${p === row.forma_pagamento ? 'selected' : ''}>${p === '' ? 'Não informado' : escapeHtml(p)}</option>`)
        .join('');

      const badges = [
        row.duplicate ? '<span class="badge recurring">Duplicado (já existe)</span>' : '',
        row.ignore ? `<span class="badge">${escapeHtml(row.motivo || 'Sugestão: não importar')}</span>` : '',
        row.uncertain && !row.ignore ? '<span class="badge">Conferir tipo</span>' : ''
      ].filter(Boolean).join('');

      html += `
        <div class="import-row ${row.checked ? '' : 'unchecked'}" data-import-idx="${row.idx}">
          <div class="import-row-top">
            <label class="import-check" title="${row.checked ? 'Desmarcar lançamento' : 'Marcar lançamento'}">
              <input type="checkbox" data-import-field="checked" ${row.checked ? 'checked' : ''} />
            </label>
            <input class="import-field-date" type="date" data-import-field="data" value="${escapeHtml(row.data)}" title="Data do lançamento" />
            <input class="import-field-valor" type="number" step="0.01" min="0.01" data-import-field="valor" value="${Number(row.valor).toFixed(2)}" title="Valor" />
            <select class="import-field-tipo" data-import-field="tipo" title="Natureza do lançamento">
              <option value="gasto" ${row.tipo === 'gasto' ? 'selected' : ''}>Gasto</option>
              <option value="receita" ${row.tipo === 'receita' ? 'selected' : ''}>Ganho</option>
            </select>
          </div>
          <input class="import-field-desc" type="text" data-import-field="descricao" value="${escapeHtml(row.descricao)}" title="Nome da transferência / lançamento" />
          <div class="import-row-bottom">
            <select class="import-field-cat" data-import-field="categoria" title="Categoria">${catOptions}</select>
            ${row.tipo === 'receita'
              ? ''
              : `<select class="import-field-pgto" data-import-field="forma_pagamento" title="Forma de pagamento">${pgtoOptions}</select>`}
          </div>
          ${badges ? `<div class="import-row-badges">${badges}</div>` : ''}
        </div>
      `;
    });

    listEl.innerHTML = html;
  };

  renderColumn(gastosRows, 'import-list-gastos');
  renderColumn(ganhosRows, 'import-list-ganhos');

  const checkedRows = importPreviewRows.filter((r) => r.checked);
  const totalGasto = gastosRows.filter((r) => r.checked).reduce((acc, r) => acc + Number(r.valor || 0), 0);
  const totalGanho = ganhosRows.filter((r) => r.checked).reduce((acc, r) => acc + Number(r.valor || 0), 0);

  document.getElementById('import-total-gastos').textContent = formatCurrency(totalGasto);
  document.getElementById('import-total-ganhos').textContent = formatCurrency(totalGanho);
  document.getElementById('import-count-gastos').textContent = `(${gastosRows.length})`;
  document.getElementById('import-count-ganhos').textContent = `(${ganhosRows.length})`;

  const gastosAllChecked = gastosRows.length > 0 && gastosRows.every((r) => r.checked);
  const ganhosAllChecked = ganhosRows.length > 0 && ganhosRows.every((r) => r.checked);
  toggleGastosBtn.textContent = gastosAllChecked ? 'Desmarcar todos' : 'Marcar todos';
  toggleGanhosBtn.textContent = ganhosAllChecked ? 'Desmarcar todos' : 'Marcar todos';

  confirmBtn.disabled = !checkedRows.length;

  summaryEl.textContent = hasRows
    ? `${importPreviewRows.length} lançamento(s) lidos • Selecionados: ${checkedRows.length} • Gastos: ${formatCurrency(totalGasto)} • Ganhos: ${formatCurrency(totalGanho)}`
    : 'Nenhum extrato interpretado ainda.';
}

async function handleImportFile(file) {
  if (!file) return;
  const statusEl = document.getElementById('import-status');
  document.getElementById('import-file-label').textContent = `${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
  statusEl.textContent = `Lendo ${file.name}...`;

  try {
    const parsed = await parseStatementFile(file);
    prepareImportPreview(parsed, file.name);
  } catch (err) {
    statusEl.textContent = `Não foi possível ler ${file.name}: ${err?.message || err}. Tente exportar em CSV/OFX ou colar o texto abaixo.`;
  }
}

function setupImportExtrato() {
  const fileInput = document.getElementById('import-file');
  const dropzone = document.getElementById('import-dropzone');
  const previewEl = document.getElementById('import-preview');

  fileInput.addEventListener('change', () => handleImportFile(fileInput.files?.[0]));

  ['dragenter', 'dragover'].forEach((evt) =>
    dropzone.addEventListener(evt, (event) => {
      event.preventDefault();
      dropzone.classList.add('dragging');
    })
  );
  ['dragleave', 'drop'].forEach((evt) =>
    dropzone.addEventListener(evt, (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragging');
    })
  );
  dropzone.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    handleImportFile(file);
  });

  document.getElementById('btn-import-parse-text').addEventListener('click', () => {
    const text = document.getElementById('import-paste').value;
    if (!text.trim()) {
      document.getElementById('import-status').textContent = 'Cole ao menos uma linha do extrato antes de interpretar.';
      return;
    }
    const parsed = parseStatementText(text);
    prepareImportPreview(parsed, 'Texto colado');
  });

  previewEl.addEventListener('change', (event) => {
    const fieldEl = event.target.closest('[data-import-field]');
    if (!fieldEl) return;
    const rowEl = fieldEl.closest('[data-import-idx]');
    if (!rowEl) return;

    const row = importPreviewRows.find((r) => r.idx === Number(rowEl.dataset.importIdx));
    if (!row) return;

    const field = fieldEl.dataset.importField;
    if (field === 'checked') row.checked = fieldEl.checked;
    else if (field === 'data') row.data = fieldEl.value;
    else if (field === 'descricao') row.descricao = fieldEl.value.trim() || 'Lançamento importado';
    else if (field === 'valor') row.valor = Number(fieldEl.value) || 0;
    else if (field === 'tipo') {
      row.tipo = fieldEl.value;
      row.categoria = (row.tipo === 'receita' ? IMPORT_RECEITA_CATEGORIAS : IMPORT_GASTO_CATEGORIAS).includes(row.categoria)
        ? row.categoria
        : row.tipo === 'receita'
          ? 'Outros'
          : 'Outros';
      if (row.tipo === 'receita') row.forma_pagamento = '';
    } else if (field === 'categoria') row.categoria = fieldEl.value;
    else if (field === 'forma_pagamento') row.forma_pagamento = fieldEl.value;

    renderImportPreview();
  });

  const toggleImportColumn = (tipo) => {
    const rows = importPreviewRows.filter((r) => r.tipo === tipo);
    if (!rows.length) return;
    const target = !rows.every((r) => r.checked);
    rows.forEach((r) => {
      r.checked = target && !r.ignore;
    });
    renderImportPreview();
  };
  document.getElementById('btn-import-toggle-gastos').addEventListener('click', () => toggleImportColumn('gasto'));
  document.getElementById('btn-import-toggle-ganhos').addEventListener('click', () => toggleImportColumn('receita'));

  document.getElementById('btn-import-clear').addEventListener('click', () => {
    importPreviewRows = [];
    document.getElementById('import-file-label').textContent = 'Nenhum arquivo selecionado.';
    document.getElementById('import-status').textContent = '';
    document.getElementById('import-paste').value = '';
    fileInput.value = '';
    renderImportPreview();
  });

  document.getElementById('btn-import-confirm').addEventListener('click', async () => {
    if (!state.user) return;
    const selected = importPreviewRows.filter((r) => r.checked);
    if (!selected.length) return;

    const confirmBtn = document.getElementById('btn-import-confirm');
    confirmBtn.disabled = true;
    hideBanner();

    const gastoRows = selected
      .filter((r) => r.tipo === 'gasto')
      .map((r) => ({
        user_id: state.user.id,
        descricao: r.descricao,
        categoria: r.categoria,
        valor: Number(r.valor),
        forma_pagamento: r.forma_pagamento || 'Não informado',
        recorrente: false,
        data_gasto: r.data
      }));

    const receitaRows = selected
      .filter((r) => r.tipo === 'receita')
      .map((r) => ({
        user_id: state.user.id,
        descricao: r.descricao,
        categoria: r.categoria,
        valor: Number(r.valor),
        recorrente: false,
        data_receita: r.data
      }));

    if (gastoRows.length) {
      const { error } = await supabase.from('gastos').insert(gastoRows);
      if (error) {
        confirmBtn.disabled = false;
        showBanner(`Erro ao importar gastos do extrato: ${error.message}`, 'error');
        return;
      }
    }

    if (receitaRows.length) {
      const { error } = await supabase.from('receitas').insert(receitaRows);
      if (error) {
        confirmBtn.disabled = false;
        showBanner(`Erro ao importar ganhos do extrato: ${error.message}`, 'error');
        return;
      }
    }

    importPreviewRows = [];
    renderImportPreview();
    document.getElementById('import-status').textContent = '';
    showBanner(`Extrato importado: ${gastoRows.length} gasto(s) e ${receitaRows.length} ganho(s) registrados.`, 'success');
    await loadAllData();
  });
}

// ===== Edição inline de registros =====

const EDIT_GASTO_CATEGORIAS = [
  'Moradia', 'Alimentação', 'Contas Fixas', 'Transporte', 'UBER/99', 'Saúde',
  'Educação', 'Lazer', 'Compras', 'Pessoas', 'Cartão de Crédito', 'Dízimo',
  'Streaming', 'Sócio (Parque Aquático / Clubes)', 'Outros'
];
const EDIT_RECEITA_CATEGORIAS = ['Salário', 'Renda Extra', 'Rendimentos', 'Reembolso', 'PESSOAS', 'Outros'];
const EDIT_CONTA_CATEGORIAS   = ['Pessoas', 'Cartão de Crédito', 'Dízimo', 'Streaming', 'Sócio (Parque Aquático / Clubes)', 'Outros'];
const EDIT_PAGAMENTOS = ['PIX', 'Cartão de Crédito', 'Cartão de Débito', 'Boleto', 'Débito Automático', 'TED/DOC', 'Dinheiro', 'Não informado'];
const EDIT_INV_TIPOS  = ['Tesouro Direto', 'Renda Fixa', 'Reserva de Emergência', 'FIIs', 'Ações', 'ETFs', 'Cripto', 'Outros'];

function selOpts(list, current) {
  return list.map((v) => `<option value="${escapeHtml(v)}" ${v === current ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('');
}

function buildEditModal(table, record) {
  const id = record.id;
  if (table === 'gastos') {
    return `
      <form class="edit-inline-form stack-form" data-edit-table="gastos" data-edit-id="${id}">
        <div class="row-2">
          <label>Descrição<input name="descricao" type="text" value="${escapeHtml(record.descricao)}" required /></label>
          <label>Valor (R$)<input name="valor" type="number" step="0.01" min="0.01" value="${Number(record.valor).toFixed(2)}" required /></label>
        </div>
        <div class="row-2">
          <label>Categoria<select name="categoria">${selOpts(EDIT_GASTO_CATEGORIAS, record.categoria)}</select></label>
          <label>Forma de Pagamento<select name="forma_pagamento">${selOpts(EDIT_PAGAMENTOS, record.forma_pagamento)}</select></label>
        </div>
        <div class="row-2">
          <label>Data<input name="data_gasto" type="date" value="${escapeHtml(record.data_gasto)}" required /></label>
          <label class="checkbox-row" style="align-self:flex-end;padding-bottom:6px">
            <input name="recorrente" type="checkbox" ${record.recorrente ? 'checked' : ''} />
            <span>Recorrente</span>
          </label>
        </div>
        <div class="edit-actions">
          <button type="submit" class="btn-primary">Salvar</button>
          <button type="button" class="btn-secondary edit-cancel-btn">Cancelar</button>
        </div>
      </form>`;
  }
  if (table === 'receitas') {
    return `
      <form class="edit-inline-form stack-form" data-edit-table="receitas" data-edit-id="${id}">
        <div class="row-2">
          <label>Descrição<input name="descricao" type="text" value="${escapeHtml(record.descricao)}" required /></label>
          <label>Valor (R$)<input name="valor" type="number" step="0.01" min="0.01" value="${Number(record.valor).toFixed(2)}" required /></label>
        </div>
        <div class="row-2">
          <label>Categoria<select name="categoria">${selOpts(EDIT_RECEITA_CATEGORIAS, record.categoria)}</select></label>
          <label>Data<input name="data_receita" type="date" value="${escapeHtml(record.data_receita)}" required /></label>
        </div>
        <label class="checkbox-row">
          <input name="recorrente" type="checkbox" ${record.recorrente ? 'checked' : ''} />
          <span>Ganho fixo / mensal</span>
        </label>
        <div class="edit-actions">
          <button type="submit" class="btn-primary">Salvar</button>
          <button type="button" class="btn-secondary edit-cancel-btn">Cancelar</button>
        </div>
      </form>`;
  }
  if (table === 'contas_proximo_mes') {
    return `
      <form class="edit-inline-form stack-form" data-edit-table="contas_proximo_mes" data-edit-id="${id}">
        <div class="row-2">
          <label>Descrição<input name="descricao" type="text" value="${escapeHtml(record.descricao)}" required /></label>
          <label>Valor (R$)<input name="valor" type="number" step="0.01" min="0.01" value="${Number(record.valor).toFixed(2)}" required /></label>
        </div>
        <div class="row-2">
          <label>Categoria<select name="categoria">${selOpts(EDIT_CONTA_CATEGORIAS, record.categoria)}</select></label>
          <label>Forma de Pagamento<select name="forma_pagamento">${selOpts(EDIT_PAGAMENTOS, record.forma_pagamento)}</select></label>
        </div>
        <div class="row-2">
          <label>Vencimento<input name="data_vencimento" type="date" value="${escapeHtml(record.data_vencimento)}" required /></label>
          <label class="checkbox-row" style="align-self:flex-end;padding-bottom:6px">
            <input name="recorrente" type="checkbox" ${record.recorrente ? 'checked' : ''} />
            <span>Recorrente</span>
          </label>
        </div>
        <div class="edit-actions">
          <button type="submit" class="btn-primary">Salvar</button>
          <button type="button" class="btn-secondary edit-cancel-btn">Cancelar</button>
        </div>
      </form>`;
  }
  if (table === 'investimentos') {
    return `
      <form class="edit-inline-form stack-form" data-edit-table="investimentos" data-edit-id="${id}">
        <div class="row-2">
          <label>Ativo<input name="ativo" type="text" value="${escapeHtml(record.ativo)}" required /></label>
          <label>Corretora<input name="corretora" type="text" value="${escapeHtml(record.corretora)}" required /></label>
        </div>
        <div class="row-2">
          <label>Tipo<select name="tipo">${selOpts(EDIT_INV_TIPOS, record.tipo)}</select></label>
          <label>Data do Aporte<input name="data_aporte" type="date" value="${escapeHtml(record.data_aporte)}" required /></label>
        </div>
        <div class="row-2">
          <label>Valor Aportado (R$)<input name="valor_aportado" type="number" step="0.01" min="0.01" value="${Number(record.valor_aportado).toFixed(2)}" required /></label>
          <label>Valor Atual (R$)<input name="valor_atual" type="number" step="0.01" min="0" value="${Number(record.valor_atual).toFixed(2)}" required /></label>
        </div>
        <div class="row-2">
          <label>Rentabilidade % a.a.<input name="rentabilidade_anual" type="number" step="0.01" value="${Number(record.rentabilidade_anual || 0).toFixed(2)}" /></label>
          <label>Observações<input name="observacoes" type="text" value="${escapeHtml(record.observacoes || '')}" /></label>
        </div>
        <div class="edit-actions">
          <button type="submit" class="btn-primary">Salvar</button>
          <button type="button" class="btn-secondary edit-cancel-btn">Cancelar</button>
        </div>
      </form>`;
  }
  return '';
}

function setupEditHandlers() {
  // Abre o form de edição inline no item clicado.
  document.addEventListener('click', (e) => {
    const editBtn = e.target.closest('[data-edit-table]');
    if (!editBtn || editBtn.tagName !== 'BUTTON') return;

    const table = editBtn.dataset.editTable;
    const id    = Number(editBtn.dataset.editId);
    const row   = editBtn.closest('.record-item');
    if (!row) return;

    // Se já tem um form aberto neste item, fecha (toggle).
    const existing = row.querySelector('.edit-inline-form');
    if (existing) { existing.closest('.edit-inline-wrap')?.remove(); return; }

    // Fecha qualquer outro form aberto na página.
    document.querySelectorAll('.edit-inline-wrap').forEach((el) => el.remove());

    let record = null;
    if (table === 'gastos')             record = state.gastos.find((r) => r.id === id);
    if (table === 'receitas')           record = state.receitas.find((r) => r.id === id);
    if (table === 'contas_proximo_mes') record = state.contasProximoMes.find((r) => r.id === id);
    if (table === 'investimentos')      record = state.investimentos.find((r) => r.id === id);
    if (!record) return;

    const wrap = document.createElement('div');
    wrap.className = 'edit-inline-wrap';
    wrap.innerHTML = buildEditModal(table, record);
    row.after(wrap);
    wrap.querySelector('input, select')?.focus();
  });

  // Cancela com o botão Cancelar.
  document.addEventListener('click', (e) => {
    if (e.target.closest('.edit-cancel-btn')) {
      e.target.closest('.edit-inline-wrap')?.remove();
    }
  });

  // Salva via submit do form.
  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('.edit-inline-form');
    if (!form) return;
    e.preventDefault();

    const table = form.dataset.editTable;
    const id    = Number(form.dataset.editId);
    const data  = Object.fromEntries(new FormData(form).entries());

    // Converte tipos.
    const payload = {};
    if (table === 'gastos') {
      payload.descricao       = data.descricao.trim();
      payload.categoria       = data.categoria;
      payload.valor           = Number(data.valor);
      payload.forma_pagamento = data.forma_pagamento;
      payload.data_gasto      = data.data_gasto;
      payload.recorrente      = !!data.recorrente;
    } else if (table === 'receitas') {
      payload.descricao    = data.descricao.trim();
      payload.categoria    = data.categoria;
      payload.valor        = Number(data.valor);
      payload.data_receita = data.data_receita;
      payload.recorrente   = !!data.recorrente;
    } else if (table === 'contas_proximo_mes') {
      payload.descricao       = data.descricao.trim();
      payload.categoria       = data.categoria;
      payload.valor           = Number(data.valor);
      payload.forma_pagamento = data.forma_pagamento;
      payload.data_vencimento = data.data_vencimento;
      payload.recorrente      = !!data.recorrente;
    } else if (table === 'investimentos') {
      payload.ativo               = data.ativo.trim();
      payload.corretora           = data.corretora.trim();
      payload.tipo                = data.tipo;
      payload.data_aporte         = data.data_aporte;
      payload.valor_aportado      = Number(data.valor_aportado);
      payload.valor_atual         = Number(data.valor_atual);
      payload.rentabilidade_anual = Number(data.rentabilidade_anual || 0);
      payload.observacoes         = data.observacoes?.trim() || null;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const { error } = await supabase.from(table).update(payload).eq('id', id).eq('user_id', state.user.id);

    if (error) {
      submitBtn.disabled = false;
      showBanner(`Erro ao salvar: ${error.message}`, 'error');
      return;
    }

    form.closest('.edit-inline-wrap')?.remove();
    showBanner('Registro atualizado!', 'success');
    await loadAllData();
  });
}

const BG_COLORS = [
  '#0284c7', '#2563eb', '#7c3aed', '#db2777', '#e11d48',
  '#ea580c', '#d97706', '#059669', '#0d9488', '#334155', '#111827', '#facc15'
];

const TEXT_COLORS = [
  '#ffffff', '#0f172a', '#fde047', '#7dd3fc', '#6ee7b7',
  '#fda4af', '#f9a8d4', '#cbd5e1'
];

const PAGE_THEMES = [
  { id: 'sky', label: 'Azul', accent: '#38bdf8', strong: '#0284c7' },
  { id: 'emerald', label: 'Esmeralda', accent: '#34d399', strong: '#059669' },
  { id: 'violet', label: 'Roxo', accent: '#a78bfa', strong: '#7c3aed' },
  { id: 'rose', label: 'Rosa', accent: '#fb7185', strong: '#e11d48' },
  { id: 'amber', label: 'Dourado', accent: '#fbbf24', strong: '#d97706' }
];

const DEFAULT_PROFILE = {
  nome: '',
  letra: '',
  bgColor: '#0284c7',
  textColor: '#ffffff',
  themeId: 'sky'
};

function loadSavedProfile(user) {
  const key = user ? `peixe_profile_${user.id}` : 'peixe_profile_guest';
  let local = {};
  try {
    local = JSON.parse(localStorage.getItem(key) || '{}');
  } catch {
    local = {};
  }
  const meta = user?.user_metadata || {};
  return {
    nome: local.nome || meta.nome || '',
    letra: local.letra || meta.avatar_letra || '',
    bgColor: local.bgColor || meta.avatar_bg || DEFAULT_PROFILE.bgColor,
    textColor: local.textColor || meta.avatar_text || DEFAULT_PROFILE.textColor,
    themeId: local.themeId || meta.theme_id || DEFAULT_PROFILE.themeId
  };
}

function applyProfileToUI(profile) {
  const displayName = profile.nome || state.user?.email?.split('@')[0] || 'Seu Perfil';
  const letter = (profile.letra || displayName.charAt(0) || 'P').slice(0, 2).toUpperCase();

  const avatarEl = document.getElementById('profile-avatar');
  avatarEl.textContent = letter;
  avatarEl.style.backgroundColor = profile.bgColor;
  avatarEl.style.color = profile.textColor;
  document.getElementById('profile-display-name').textContent = displayName;

  const previewAvatar = document.getElementById('preview-avatar');
  previewAvatar.textContent = letter;
  previewAvatar.style.backgroundColor = profile.bgColor;
  previewAvatar.style.color = profile.textColor;
  document.getElementById('preview-name').textContent = displayName;

  const theme = PAGE_THEMES.find((t) => t.id === profile.themeId) || PAGE_THEMES[0];
  document.documentElement.style.setProperty('--accent', theme.accent);
  document.documentElement.style.setProperty('--accent-strong', theme.strong);
}

function renderSwatches(containerId, colors, activeColor, onSelect) {
  const container = document.getElementById(containerId);
  container.innerHTML = colors
    .map(
      (c) =>
        `<button type="button" class="swatch-btn ${c.toLowerCase() === String(activeColor).toLowerCase() ? 'active' : ''}" data-color="${c}" style="background:${c}" aria-label="Cor ${c}"></button>`
    )
    .join('');

  container.onclick = (event) => {
    const btn = event.target.closest('[data-color]');
    if (!btn) return;
    onSelect(btn.dataset.color);
  };
}

function setupProfileCustomizer() {
  let draft = loadSavedProfile(state.user);
  applyProfileToUI(draft);

  const modal = document.getElementById('profile-modal');
  const openBtn = document.getElementById('profile-box-btn');
  const closeBtn = document.getElementById('btn-close-profile');

  const syncModalFields = () => {
    document.getElementById('prof-nome').value = draft.nome;
    document.getElementById('prof-letra').value = draft.letra;
    document.getElementById('prof-bg-color').value = draft.bgColor;
    document.getElementById('prof-text-color').value = draft.textColor;

    renderSwatches('swatches-bg', BG_COLORS, draft.bgColor, (color) => {
      draft.bgColor = color;
      document.getElementById('prof-bg-color').value = color;
      applyProfileToUI(draft);
      syncModalFields();
    });

    renderSwatches('swatches-text', TEXT_COLORS, draft.textColor, (color) => {
      draft.textColor = color;
      document.getElementById('prof-text-color').value = color;
      applyProfileToUI(draft);
      syncModalFields();
    });

    const themeRow = document.getElementById('swatches-theme');
    themeRow.innerHTML = PAGE_THEMES.map(
      (t) =>
        `<button type="button" class="chip-btn ${t.id === draft.themeId ? 'active' : ''}" data-theme-id="${t.id}" style="border-color:${t.accent}">${escapeHtml(t.label)}</button>`
    ).join('');
    themeRow.onclick = (event) => {
      const btn = event.target.closest('[data-theme-id]');
      if (!btn) return;
      draft.themeId = btn.dataset.themeId;
      applyProfileToUI(draft);
      syncModalFields();
    };
  };

  openBtn.addEventListener('click', () => {
    draft = loadSavedProfile(state.user);
    syncModalFields();
    modal.classList.remove('hidden');
  });

  closeBtn.addEventListener('click', () => {
    applyProfileToUI(loadSavedProfile(state.user));
    modal.classList.add('hidden');
  });

  modal.addEventListener('click', (event) => {
    if (event.target === modal) {
      applyProfileToUI(loadSavedProfile(state.user));
      modal.classList.add('hidden');
    }
  });

  document.getElementById('prof-nome').addEventListener('input', (e) => {
    draft.nome = e.target.value;
    applyProfileToUI(draft);
  });

  document.getElementById('prof-letra').addEventListener('input', (e) => {
    draft.letra = e.target.value.toUpperCase();
    applyProfileToUI(draft);
  });

  document.getElementById('prof-bg-color').addEventListener('input', (e) => {
    draft.bgColor = e.target.value;
    applyProfileToUI(draft);
    syncModalFields();
  });

  document.getElementById('prof-text-color').addEventListener('input', (e) => {
    draft.textColor = e.target.value;
    applyProfileToUI(draft);
    syncModalFields();
  });

  document.getElementById('btn-reset-profile').addEventListener('click', () => {
    draft = { ...DEFAULT_PROFILE, nome: state.user?.user_metadata?.nome || '' };
    applyProfileToUI(draft);
    syncModalFields();
  });

  document.getElementById('form-profile').addEventListener('submit', async (event) => {
    event.preventDefault();
    const key = state.user ? `peixe_profile_${state.user.id}` : 'peixe_profile_guest';
    localStorage.setItem(key, JSON.stringify(draft));
    applyProfileToUI(draft);

    if (state.user) {
      await supabase.auth.updateUser({
        data: {
          nome: draft.nome || state.user.user_metadata?.nome || '',
          avatar_letra: draft.letra,
          avatar_bg: draft.bgColor,
          avatar_text: draft.textColor,
          theme_id: draft.themeId
        }
      });
    }

    modal.classList.add('hidden');
    showBanner('Personalização do perfil salva!', 'success');
  });
}

setupTabs();
setupQuickExpenses();
setupQuickContas();
setupImportExtrato();
setupEditHandlers();
setupActions();
setupAuth();
setupProfileCustomizer();

supabase.auth.getSession().then(({ data }) => {
  updateAuthUI(data.session);
  applyProfileToUI(loadSavedProfile(data.session?.user));
});

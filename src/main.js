import './style.css';
import { supabase } from './supabaseClient.js';

const PRINCIPAIS_GASTOS = [
  { label: 'Aluguel / Condomínio', descricao: 'Aluguel e condomínio', categoria: 'Moradia', pagamento: 'PIX', recorrente: true },
  { label: 'Supermercado', descricao: 'Supermercado', categoria: 'Alimentação', pagamento: 'Cartão de Crédito', recorrente: false },
  { label: 'Luz / Água / Internet', descricao: 'Contas da casa', categoria: 'Contas Fixas', pagamento: 'Boleto', recorrente: true },
  { label: 'Combustível / Transporte', descricao: 'Combustível ou transporte', categoria: 'Transporte', pagamento: 'Cartão de Débito', recorrente: false },
  { label: 'Farmácia / Saúde', descricao: 'Farmácia e cuidados médicos', categoria: 'Saúde', pagamento: 'PIX', recorrente: false },
  { label: 'Assinaturas / Lazer', descricao: 'Streaming e lazer', categoria: 'Lazer', pagamento: 'Cartão de Crédito', recorrente: true }
];

const state = {
  gastos: [],
  investimentos: []
};

const formatCurrency = (value) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(value) || 0);

const formatDate = (isoDate) => {
  if (!isoDate) return '—';
  const [year, month, day] = String(isoDate).split('-');
  return year && month && day ? `${day}/${month}/${year}` : isoDate;
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const todayIso = () => new Date().toISOString().slice(0, 10);

function showBanner(message, type = 'success') {
  const banner = document.getElementById('status-banner');
  banner.textContent = message;
  banner.className = `banner ${type}`;
}

function hideBanner() {
  const banner = document.getElementById('status-banner');
  banner.className = 'banner hidden';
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

function renderSummary() {
  const totalGastos = state.gastos.reduce((acc, g) => acc + Number(g.valor || 0), 0);
  const totalAportado = state.investimentos.reduce((acc, i) => acc + Number(i.valor_aportado || 0), 0);
  const totalAtual = state.investimentos.reduce((acc, i) => acc + Number(i.valor_atual || 0), 0);

  document.getElementById('kpi-total-gastos').textContent = formatCurrency(totalGastos);
  document.getElementById('kpi-gastos-meta').textContent = `${state.gastos.length} lançamento(s)`;

  const byCategory = state.gastos.reduce((acc, g) => {
    acc[g.categoria] = (acc[g.categoria] || 0) + Number(g.valor || 0);
    return acc;
  }, {});
  const topCategory = Object.entries(byCategory).sort((a, b) => b[1] - a[1])[0];

  document.getElementById('kpi-top-categoria').textContent = topCategory ? topCategory[0] : '—';
  document.getElementById('kpi-top-categoria-valor').textContent = topCategory
    ? `${formatCurrency(topCategory[1])} (${totalGastos > 0 ? ((topCategory[1] / totalGastos) * 100).toFixed(1) : 0}%)`
    : 'Sem registros ainda';

  document.getElementById('kpi-total-aportado').textContent = formatCurrency(totalAportado);
  document.getElementById('kpi-investimentos-meta').textContent = `${state.investimentos.length} ativo(s)`;

  const diff = totalAtual - totalAportado;
  const pct = totalAportado > 0 ? (diff / totalAportado) * 100 : 0;
  const patrimonioEl = document.getElementById('kpi-patrimonio-atual');
  patrimonioEl.textContent = formatCurrency(totalAtual);
  patrimonioEl.className = `kpi-value ${diff >= 0 ? 'positive' : 'negative'}`;

  const signal = diff >= 0 ? '+' : '';
  document.getElementById('kpi-rentabilidade').textContent = `Resultado: ${signal}${formatCurrency(diff)} (${signal}${pct.toFixed(2)}%)`;
}

function renderBreakdown(containerId, itemsMap, total, isInvestment = false) {
  const container = document.getElementById(containerId);
  const entries = Object.entries(itemsMap).sort((a, b) => b[1] - a[1]);

  if (!entries.length) {
    container.innerHTML = '<p class="empty-state">Nenhum registro cadastrado ainda.</p>';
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
  const filterValue = document.getElementById('filtro-categoria').value;
  const filtered =
    filterValue === 'Todas'
      ? state.gastos
      : state.gastos.filter((item) => item.categoria === filterValue);

  const totalGastos = state.gastos.reduce((acc, g) => acc + Number(g.valor || 0), 0);
  const byCategory = state.gastos.reduce((acc, g) => {
    acc[g.categoria] = (acc[g.categoria] || 0) + Number(g.valor || 0);
    return acc;
  }, {});
  renderBreakdown('gastos-breakdown', byCategory, totalGastos, false);

  const listEl = document.getElementById('lista-gastos');
  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhum gasto encontrado para este filtro.</p>';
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
        <div class="record-amount">
          <strong class="negative">-${formatCurrency(g.valor)}</strong>
        </div>
      </div>
    `
    )
    .join('');
}

function renderInvestimentos() {
  const filterValue = document.getElementById('filtro-tipo-inv').value;
  const filtered =
    filterValue === 'Todos'
      ? state.investimentos
      : state.investimentos.filter((item) => item.tipo === filterValue);

  const totalAtual = state.investimentos.reduce((acc, i) => acc + Number(i.valor_atual || 0), 0);
  const byType = state.investimentos.reduce((acc, i) => {
    acc[i.tipo] = (acc[i.tipo] || 0) + Number(i.valor_atual || 0);
    return acc;
  }, {});
  renderBreakdown('investimentos-breakdown', byType, totalAtual, true);

  const listEl = document.getElementById('lista-investimentos');
  if (!filtered.length) {
    listEl.innerHTML = '<p class="empty-state">Nenhum investimento encontrado para este filtro.</p>';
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
          <div class="record-amount">
            <strong class="${ganho >= 0 ? 'positive' : 'negative'}">${formatCurrency(atual)}</strong>
            <small>Aporte: ${formatCurrency(aportado)} (${signal}${pct.toFixed(2)}%)</small>
          </div>
        </div>
      `;
    })
    .join('');
}

async function loadAllData() {
  const [gastosRes, invRes] = await Promise.all([
    supabase.from('gastos').select('*').order('data_gasto', { ascending: false }).order('id', { ascending: false }),
    supabase.from('investimentos').select('*').order('data_aporte', { ascending: false }).order('id', { ascending: false })
  ]);

  if (gastosRes.error) {
    showBanner(`Erro ao carregar gastos: ${gastosRes.error.message}`, 'error');
    return;
  }

  if (invRes.error) {
    showBanner(`Erro ao carregar investimentos: ${invRes.error.message}`, 'error');
    return;
  }

  state.gastos = gastosRes.data || [];
  state.investimentos = invRes.data || [];

  renderSummary();
  renderGastos();
  renderInvestimentos();
}

function setupForms() {
  document.getElementById('gasto-data').value = todayIso();
  document.getElementById('inv-data').value = todayIso();

  document.getElementById('form-gasto').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submitBtn = form.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    hideBanner();

    const payload = {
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
    showBanner('Gasto cadastrado com sucesso no Supabase!', 'success');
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
    showBanner('Investimento cadastrado com sucesso no Supabase!', 'success');
    await loadAllData();
  });

  document.getElementById('filtro-categoria').addEventListener('change', renderGastos);
  document.getElementById('filtro-tipo-inv').addEventListener('change', renderInvestimentos);
  document.getElementById('btn-refresh').addEventListener('click', async () => {
    hideBanner();
    await loadAllData();
    showBanner('Dados atualizados!', 'success');
  });
}

setupTabs();
setupQuickExpenses();
setupForms();
loadAllData();

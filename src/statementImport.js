// Leitura e interpretação de extratos bancários em qualquer formato comum:
// PDF, OFX, QIF, CSV, TXT, HTML e planilhas (XLS/XLSX/ODS).
// Converte o arquivo em transações normalizadas: data ISO, descrição (nome da
// transferência), valor positivo e natureza gasto/receita, usando cabeçalhos
// quando existem e heurísticas linha a linha quando não existem.

const DATE_PATTERNS = [
  // 12/09/2025, 12.09.2025, 12-09-2025, 5/9/25 (ano com 2 ou 4 dígitos)
  { re: /(^|\D)(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?=\D|$)/, kind: 'dmy' },
  // 2025-09-12
  { re: /(^|\D)(\d{4})-(\d{2})-(\d{2})(?=\D|$)/, kind: 'iso' },
  // 12 Set 2025 / 12 Sep 25
  {
    re: /(^|\D)(\d{1,2})[ ./-]?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*[ ./-](\d{2}|\d{4})(?=\D|$)/i,
    kind: 'dmp'
  }
];

// Data só com dia/mês (sem ano): comum em PDFs e em alguns CSVs.
const DATE_SHORT_RE = /(^|\D)(\d{1,2})\/(\d{1,2})(?=\D|$)/;

const MESES_PT_CURTO = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

// Tokens de dinheiro, incluindo sinal negativo no fim (padrão de mainframes
// bancários: 1.234,56-) e valores entre parênteses.
const MONEY_TOKEN_RE =
  /R\$\s*[-(]?\s*\d[\d.,]*\)?|\(?-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?\)?|\(?-?\d+,\d{1,2}\)?|\(?-?\d+\.\d{1,2}\)?|\(?-?\d+,-?/g;

function stripAccents(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeText(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeBuffer(buffer) {
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  const badUtf8 = (utf8.match(/\ufffd/g) || []).length;
  if (badUtf8 === 0) return utf8;

  let latin = '';
  try {
    latin = new TextDecoder('windows-1252').decode(buffer);
  } catch {
    latin = utf8;
  }
  return latin;
}

function splitCsvLine(line, delimiter) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        quoted = !quoted;
      }
      continue;
    }
    if (!quoted && ch === delimiter) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function sniffCsvDelimiter(text) {
  const sample = text.split(/\r?\n/).filter((l) => l.trim().length).slice(0, 40);
  if (!sample.length) return null;

  // Valores no padrão brasileiro (1.250,00): a vírgula é decimal, nunca coluna.
  const brMoneyCount = (text.match(/\d,\d{1,2}/g) || []).length;

  let best = null;
  let bestScore = 0;
  for (const d of [';', '\t', '|', ',']) {
    if (d === ',' && brMoneyCount > 0) continue;
    const counts = sample.map((line) => line.split(d).length - 1);
    const linesWithColumns = counts.filter((c) => c >= 1).length;
    if (linesWithColumns < Math.max(2, Math.ceil(sample.length * 0.5))) continue;
    const score = counts.reduce((acc, c) => acc + c, 0);
    if (score > bestScore) {
      bestScore = score;
      best = d;
    }
  }
  return best;
}

function csvToRows(text) {
  const delimiter = sniffCsvDelimiter(text);
  if (!delimiter) return null;
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim().length)
    .map((l) => splitCsvLine(l, delimiter));
}

function htmlToRows(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const rows = [];
  doc.querySelectorAll('tr').forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll('th,td')).map((c) => normalizeText(c.textContent));
    if (cells.some((c) => c.length)) rows.push(cells);
  });
  return rows.length ? rows : null;
}

function parseMoneyToken(token) {
  let raw = String(token ?? '');
  if (!raw.trim() || !/\d/.test(raw)) return null;

  const parenthesized = /^\(.*\)$/.test(raw.trim());
  raw = raw.replace(/R\$/gi, '').replace(/\s+/g, '');
  const hasMinus = raw.includes('-');
  raw = raw.replace(/[-()]/g, '');
  raw = raw.replace(/[^\d.,]/g, '');
  if (!raw) return null;

  const bare = !/[.,]/.test(raw);

  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) raw = raw.replace(/\./g, '').replace(',', '.');
    else raw = raw.replace(/,/g, '');
  } else if (lastComma > -1) {
    if (/,\d{1,2}$/.test(raw)) raw = raw.replace(',', '.');
    else raw = raw.replace(/,/g, '');
  } else if (lastDot > -1) {
    if (!/\.\d{1,2}$/.test(raw)) raw = raw.replace(/\./g, '');
  }

  // Documentos, códigos de boleto, agências e contas não são valores:
  // limita a 9 dígitos significativos e exige formato monetário no chamador.
  if (raw.replace(/[.,]/g, '').length > 9) return null;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value: Math.round(value * 100) / 100, negative: parenthesized || hasMinus, bare };
}

function collectMoneyTokens(source) {
  const matches = String(source ?? '').match(MONEY_TOKEN_RE) || [];
  return matches.map((m) => parseMoneyToken(m)).filter(Boolean);
}

// Escolhe o valor da movimentação entre os candidatos: um número só vale como
// valor quando tem centavos (separador decimal). Inteiros puros são agência,
// conta, documento ou código e são descartados; a exceção é quando a coluna em
// si é uma coluna de valor/entrada/saída do banco (allowBare).
function chooseMoneyToken(source, allowBare = false) {
  const text = normalizeText(source);
  if (!text || !/\d/.test(text)) return null;
  const tokens = collectMoneyTokens(text);
  if (!tokens.length) return null;
  const withDecimals = tokens.filter((t) => !t.bare);
  if (withDecimals.length) return withDecimals[withDecimals.length - 1];
  if (!allowBare) return null;
  const pureNumber = /^-?\(?\d[\d.,]*\)?$/.test(text);
  return pureNumber ? tokens[tokens.length - 1] : null;
}

function expandYear(yearRaw) {
  let year = Number(yearRaw);
  if (String(yearRaw).length === 2) year = year <= 49 ? 2000 + year : 1900 + year;
  return String(year);
}

function buildIso(year, month, day) {
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  return `${year}-${m}-${d}`;
}

function parseDateToken(token) {
  const raw = normalizeText(token);
  for (const { re, kind } of DATE_PATTERNS) {
    const m = raw.match(re);
    if (!m) continue;
    if (kind === 'iso') return buildIso(m[2], m[3], m[4]);
    if (kind === 'dmp') return buildIso(expandYear(m[4]), MESES_PT_CURTO[m[3].toLowerCase()] || 1, m[2]);
    return buildIso(expandYear(m[4]), m[3], m[2]);
  }
  const short = raw.match(DATE_SHORT_RE);
  if (short) return buildIso('0000', short[3], short[2]);
  return null;
}

function findDateInText(text) {
  return parseDateToken(text);
}

function cellToDate(cell) {
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    return buildIso(cell.getFullYear(), cell.getMonth() + 1, cell.getDate());
  }
  return findDateInText(String(cell ?? ''));
}

// Extratos sem ano nas linhas: preenche com o ano dominante do arquivo.
function fillMissingYears(txs) {
  const years = txs
    .map((t) => t.data?.slice(0, 4))
    .filter((y) => y && y !== '0000');
  const dominant = years.length ? years.sort((a, b) => years.filter((v) => v === b).length - years.filter((v) => v === a).length)[0] : String(new Date().getFullYear());
  txs.forEach((t) => {
    if (t.data?.startsWith('0000')) t.data = dominant + t.data.slice(4);
  });
}

function cleanDescription(text) {
  return normalizeText(text)
    .replace(/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/\d{1,2}\/\d{1,2}(?=\D|$)/g, ' ')
    .replace(/R\$\s?[-(]?\d[\d.,]*/g, ' ')
    .replace(/-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?/g, ' ')
    .replace(/-?\d+,\d{1,2}/g, ' ')
    .replace(/-?\d+\.\d{1,2}/g, ' ')
    .replace(/\b\d{6,}\b/g, ' ')
    .replace(/\b\d{1,5}\b/g, ' ')
    .replace(/\s+[DC]\s*$/i, ' ')
    .replace(/\s*[-|,;]\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[-|,;:\s]+/, '')
    .slice(0, 140)
    .trim();
}

const RECEITA_KEYWORDS =
  /(pix recebid|recebid[oa]|recebiment|sal[áa]rio|salario|venciment|dep[óo]sito|rendimento|dividend|juros|estorno|reembolso|resgate recebid|ted recebid|doc recebid|transfer[eê]ncia recebid|cr[ée]dito (em conta|recebid)|entrada|boleto recebid|pagament[oa] recebid|cashback|devolu[çc][ãa]o|comiss[ãa]o|adiantament|remunera[çc][ãa]o|mesada|venda\b)/i;

const GASTO_KEYWORDS =
  /(pix enviad|enviad[oa]|pagament[oa] (realizad|efetuad|de)|compra|d[ée]bito|debito|sa[íi]da|transfer[eê]ncia enviad|ted enviad|doc enviad|fatura|tarifa|mensalidade|assinatura|saque|presta[çc][ãa]o|parcela|compra em loja|loja\b)/i;

const IGNORE_KEYWORDS =
  /(aporte|aplica[çc][ãa]o (financeira|em invest|cdb|tesouro)|resgate autom[áa]tico|tesouro direto|cdb\b|lci\b|lca\b|fundo de invest|fundos de invest|cofrinho|guardadinho|transfer[eê]ncia entre contas pr[óo]prias|transfer[eê]ncia entre contas|para conta poupan[çc]a|da conta poupan[çc]a|rendimento creditado automaticamente)/i;

const CATEGORY_RULES = [
  [/uber\s*eats|ifood|rappi|99food|mcdonald|burger|subway|pizza|sushi|restaurante|lanchonete|padaria|cafeteria|caf[eé]\b|a[çc]a[íi]\b/i, 'Alimentação'],
  [/assa[ií]|atacad|carrefour|extra hiper|p[ãa]o de a[çc][úu]car|hortifruti|supermercado|mercadinho|mercado\b|sacol[ãa]o|hipermercado|distribuidora|horta\b|peixaria|acougue|a[çc]ougue/i, 'Alimentação'],
  [/aluguel|condom[íi]nio|condominio|imobili[áa]ria|iptu|taxa de ocupa[çc][ãa]o/i, 'Moradia'],
  [/energia|el[ée]trica|eletrica|cemig|copel|enel|eletropaulo|light\b|ambev|sabesp|sanepar|embasa|copasa|[áa]gua e esgoto|saneamento|internet|banda larga|virtua|claro\b|vivo\b|tim\b|oi\b|telefon|g[áa]s natural|comg[áa]s|coleta de lixo/i, 'Contas Fixas'],
  [/uber\b|99pop|99app|99\.com|corrida|t[áa]xi\b|taxi\b/i, 'UBER/99'],
  [/posto|combust[íi]vel|combustivel|gasolina|etanol|diesel|shell|petrobras|ipiranga|graal|autobahn|estacionamento|ped[áa]gio|pedagio|sem parar|semparar|conectcar|onibus|[ôo]nibus|metr[ôo]|trem\b|vale transporte|vt\b/i, 'Transporte'],
  [/farm[áa]cia|drogaria|raia|drogasil|pague menos|s[ãa]o jo[ãa]o|sao joao|popular\b|unimed|amil|bradesco sa[úu]de|porto seguro|plano de sa[úu]de|dentista|odonto|hospital|cl[íi]nica|clinica|m[ée]dico|medico|exame|laborat[óo]rio|laboratorio|oftalmo|psic[óo]log/i, 'Saúde'],
  [/escola|faculdade|universidade|unip|est[áa]cio|anhanguera|unopar|kroton|curso|udemy|alura|origamid|coursera|livraria|livro|escolar|mensalidade escolar/i, 'Educação'],
  [/d[íi]zimo|dizimo|oferta\b|igreja|batista|assembleia|presbiterian|apost[óo]lic|templo/i, 'Dízimo'],
  [/netflix|spotify|disney|hbo|max\b|prime video|amazon prime|youtube|globoplay|deezer|apple\.tv|paramount|star\+|crunchyroll|steam\b|playstation|xbox|cinema|teatro|show\b|ingresso|game\b|games\b|gamepass/i, 'Lazer'],
  [/amazon\.|mercadolivre|mercado livre|americanas|submarino|casas bahia|magalu|magazine|shopee|aliexpress|shein|temu\b|renner|riachuelo|c&a|zara|arezzo|netshoes|kabum|fast shop|elo7|petshop|constru[çc][ãa]o|leroy|madeira ?madeira/i, 'Compras'],
  [/fatura|fechamento/i, 'Cartão de Crédito'],
  [/academia|smart fit|clube|s[óo]cio|parque aqu[áa]tico/i, 'Lazer'],
  [/pessoas|ajuda|mesada|presente|m[ãa]e\b|pai\b|irm[ãa]|fam[íi]lia/i, 'Pessoas']
];

const RECEITA_CATEGORY_RULES = [
  [/sal[áa]rio|salario|folha de pagamento|vencimento|remunera|adiantament/i, 'Salário'],
  [/freela|renda extra|comiss[ãa]o|projeto/i, 'Renda Extra'],
  [/rendimento|dividend|juros|cdb|tesouro|fii|etf|poupan[çc]a/i, 'Rendimentos'],
  [/estorno|reembolso|cashback|devolu[çc][ãa]o/i, 'Reembolso'],
  [/ajuda|mesada|presente|pessoa/i, 'PESSOAS'],
  [/pix|ted|doc|transfer[eê]ncia|recebiment|recebid|venda|dep[óo]sito/i, 'Renda Extra']
];

const PAGAMENTO_RULES = [
  [/\bpix\b/i, 'PIX'],
  [/cart[ãa]o de cr[ée]dito|compra no cr[ée]dito|cr[ée]dito parcelado|credito parcelado/i, 'Cartão de Crédito'],
  [/d[ée]bito autom[áa]tico|debito automatico/i, 'Débito Automático'],
  [/cart[ãa]o de d[ée]bito|compra no d[ée]bito|compra debito/i, 'Cartão de Débito'],
  [/fatura|fechamento/i, 'Cartão de Crédito'],
  [/boleto|pagamento de t[íi]tulo|t[íi]tulo|linha digit|c[óo]digo de barras/i, 'Boleto'],
  [/\bted\b|\bdoc\b|transfer[eê]ncia/i, 'TED/DOC'],
  [/saque|dinheiro|esp[ée]cie/i, 'Dinheiro'],
  [/cart[ãa]o/i, 'Cartão de Crédito']
];

function detectPagamento(descricao) {
  for (const [re, forma] of PAGAMENTO_RULES) {
    if (re.test(descricao)) return forma;
  }
  return '';
}

function detectCategoria(descricao, tipo) {
  const rules = tipo === 'receita' ? RECEITA_CATEGORY_RULES : CATEGORY_RULES;
  for (const [re, categoria] of rules) {
    if (re.test(descricao)) return categoria;
  }
  return 'Outros';
}

// Classificação final: tipo, categoria, forma de pagamento e sugestões.
export function classifyTransaction({ descricao, natureza }) {
  const desc = descricao || '';

  if (IGNORE_KEYWORDS.test(desc)) {
    return {
      tipo: 'gasto',
      categoria: 'Outros',
      forma_pagamento: '',
      ignore: true,
      motivo: 'Aporte/resgate ou movimentação interna entre contas',
      uncertain: false
    };
  }

  let tipo = natureza === 'credito' ? 'receita' : natureza === 'debito' ? 'gasto' : null;
  if (!tipo) {
    if (RECEITA_KEYWORDS.test(desc)) tipo = 'receita';
    else if (GASTO_KEYWORDS.test(desc)) tipo = 'gasto';
    else tipo = 'gasto';
  }

  const uncertain =
    natureza === null && !RECEITA_KEYWORDS.test(desc) && !GASTO_KEYWORDS.test(desc);

  return {
    tipo,
    categoria: detectCategoria(desc, tipo),
    forma_pagamento: tipo === 'receita' ? '' : detectPagamento(desc),
    uncertain
  };
}

// Linhas de saldo/limite/resumo não são movimentações.
function looksLikeSkipRow(text) {
  const t = stripAccents(text).toLowerCase();
  return (
    /\bsaldo\b/.test(t) ||
    /^total/.test(normalizeText(text)) ||
    /posicao do dia/.test(t) ||
    /extrato de/.test(t) ||
    /resumo das movimenta/.test(t) ||
    /periodo de/.test(t) ||
    /\bagencia\b/.test(t) ||
    /\bconta\b.*\d{4,}/.test(t) ||
    /cnpj|cpf|endereco|telefone|titular|cliente\b/.test(t)
  );
}

// ---- Cabeçalhos (CSV/Excel/HTML) ----

function detectHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 8); i++) {
    const norm = (rows[i] || []).map((c) => stripAccents(normalizeText(c)).toLowerCase());
    if (norm.filter(Boolean).length < 2) continue;

    const find = (re) => norm.findIndex((n) => n && re.test(n));
    const map = {
      dateIdx: find(/^(data|dt\b|data\b)/),
      descIdx: find(/^(descricao|historico|lancamento|memo|estabelecimento|titulo|detalhe|movimenta|operacao|conceito)/),
      entradaIdx: find(/(entrada|credito|receita|deposito)/),
      saidaIdx: find(/(saida|debito|despesa|pagamento(?!.*forma))/),
      valorIdx: find(/^valor/),
      tipoIdx: find(/^(tipo|natureza|d\/c|dc\b)/)
    };

    const hasValueColumn = map.entradaIdx > -1 || map.saidaIdx > -1 || map.valorIdx > -1;
    if (map.dateIdx > -1 && hasValueColumn) {
      return { index: i, map };
    }
  }
  return null;
}

function tokenFromCell(cell, allowBare = false) {
  if (cell == null || cell instanceof Date) return null;
  const text = normalizeText(cell);
  return chooseMoneyToken(text, allowBare);
}

function rowToTransactionMapped(cells, map) {
  const get = (idx) => (idx == null || idx < 0 || idx >= cells.length ? '' : cells[idx]);
  const texts = cells.map((c) => (c instanceof Date ? cellToDate(c) : normalizeText(c)));
  const joined = texts.join(' | ');
  if (!joined || looksLikeSkipRow(joined)) return null;

  const date = cellToDate(get(map.dateIdx)) || findDateInText(joined);
  if (!date) return null;

  let valor = null;
  let natureza = null;

  const entTok = tokenFromCell(get(map.entradaIdx), true);
  const saiTok = tokenFromCell(get(map.saidaIdx), true);
  if (entTok) {
    valor = entTok.value;
    natureza = 'credito';
  } else if (saiTok) {
    valor = saiTok.value;
    natureza = 'debito';
  }

  if (valor == null && map.valorIdx > -1) {
    const tok = tokenFromCell(get(map.valorIdx), true);
    if (tok) {
      valor = tok.value;
      natureza = tok.negative ? 'debito' : null;
    }
  }

  if (valor == null) {
    const tok = chooseMoneyToken(joined);
    if (tok) {
      valor = tok.value;
      natureza = tok.negative ? 'debito' : null;
    }
  }
  if (valor == null) return null;

  const tipoCell = stripAccents(normalizeText(get(map.tipoIdx))).toLowerCase();
  if (tipoCell) {
    if (/^(d|deb|debito)/.test(tipoCell)) natureza = 'debito';
    else if (/^(c|cre|credito|cr)/.test(tipoCell)) natureza = 'credito';
  }

  const excluded = new Set(
    [map.dateIdx, map.entradaIdx, map.saidaIdx, map.valorIdx, map.tipoIdx].filter((i) => i > -1)
  );
  let descSource;
  if (map.descIdx > -1) {
    // Descrição pode estar quebrada em várias colunas a partir da de histórico.
    const parts = [];
    cells.forEach((c, idx) => {
      if (idx === map.descIdx) parts.push(normalizeText(c instanceof Date ? '' : c));
      else if (idx > map.descIdx && !excluded.has(idx)) parts.push(normalizeText(c instanceof Date ? '' : c));
    });
    descSource = parts.filter(Boolean).join(' ');
  } else {
    descSource = texts.filter((_, idx) => !excluded.has(idx)).join(' ');
  }

  const descricao =
    cleanDescription(descSource) || cleanDescription(joined) || 'Lançamento importado';
  return { data: date, descricao, valor, natureza };
}

function rowToTransactionGeneric(cells) {
  const texts = cells.map((c) => (c instanceof Date ? cellToDate(c) : normalizeText(c)));
  const joined = texts.join(' | ');
  if (!joined || looksLikeSkipRow(joined)) return null;

  const dateCellIndex = texts.findIndex((t) => t && /^\d{4}-\d{2}-\d{2}$/.test(t));
  const date = dateCellIndex > -1 ? texts[dateCellIndex] : findDateInText(joined);
  if (!date) return null;

  let moneyText = '';
  for (let i = texts.length - 1; i >= 0; i--) {
    if (i === dateCellIndex) continue;
    if (chooseMoneyToken(texts[i])) {
      moneyText = texts[i];
      break;
    }
  }
  if (!moneyText) return null;

  const token = chooseMoneyToken(moneyText);
  if (!token) return null;

  let natureza = token.negative ? 'debito' : null;
  const tipoCell = texts.find((t) => /^(d|c|dr|cr|debito|d[ée]bito|credito|cr[ée]dito)$/i.test(t));
  if (tipoCell) natureza = tipoCell.trim().toLowerCase().startsWith('d') ? 'debito' : 'credito';

  const descParts = texts.filter(
    (t, idx) => idx !== dateCellIndex && t !== moneyText && !/^(d|c|dr|cr)$/i.test(t)
  );
  let descricao = cleanDescription(descParts.join(' '));
  if (!descricao || descricao.length < 3) {
    descricao = cleanDescription(joined.replace(moneyText, ' ')) || 'Lançamento importado';
  }

  return { data: date, descricao, valor: token.value, natureza };
}

function extractFromRows(rows) {
  const header = detectHeader(rows);
  const out = [];
  rows.forEach((cells, i) => {
    if (!Array.isArray(cells) || !cells.length) return;
    if (header && i <= header.index) return;
    const tx = header ? rowToTransactionMapped(cells, header.map) : rowToTransactionGeneric(cells);
    if (tx) out.push(tx);
  });
  fillMissingYears(out);
  return out;
}

// ---- Nubank / extrato estruturado por blocos de dia ----
// O pdfjs extrai cada coluna visual como uma linha de texto separada.
// Estrutura real após extração linha a linha:
//   "01 DEZ 2026"
//   "Total de entradas"          → define natureza do bloco (credito)
//   "+ 30,00"                    → totalizador do bloco — IGNORAR
//   "Transferência recebida pelo Pix"   → tipo do lançamento
//   "ISABELLY PEGO ALVES - •••.657.407-••"  → nome (pode vir em múltiplas linhas)
//   "30,00"                      → valor isolado — fecha o lançamento

const NUBANK_DATE_RE    = /^(\d{1,2})\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s+(\d{4})\b/i;
const NUBANK_TOTAL_RE   = /^Total de (entradas|sa[íi]das)\b/i;
const NUBANK_TOTAL_VAL_RE = /^[+\-]\s*\d[\d.,]*$/; // "+30,00" ou "- 12,00" (totalizador)
const NUBANK_VALUE_RE   = /^(\d{1,3}(?:\.\d{3})*,\d{2})$/; // valor sozinho na linha

const NUBANK_TX_TYPE_RE =
  /^(Transfer\u00eancia\s+(recebida|enviada|Recebida)\b|Reembolso\s+recebido\b|Resgate\s+RDB\b|Aplica\u00e7\u00e3o\s+RDB\b|Pagamento\s+de\s+(parcela|fatura)\b|D\u00e9bito\s+em\s+conta\b|Estorno\b|Compra\s+no\s+d\u00e9bito\b)/i;

// Linhas de dados bancários (agência, conta solta, rodapé, número longo).
const NUBANK_JUNK_RE =
  /^(Ag[e\u00ea]ncia[:\s]|Conta[:\s]|\d{1,4}-\d|^\d{5,}$|\d{2}\.\d{3}\.\d{3}\/|CNPJ|CPF|Tem alguma|Mande uma|Atendimento|Caso a solu|fale com|Extrato gerado|Nu Financeira|Nu Pagamentos|Asseguramos|N\u00e3o nos|O saldo l\u00edquido|\(\d{3,4}\)|^\d{4,}-\d)/i;

function extractNameOnly(raw) {
  let s = normalizeText(raw);
  // Remove prefixo do tipo de transação.
  s = s
    .replace(/^Transfer\u00eancia\s+(recebida|enviada|Recebida)\s+(pelo\s+Pix|por\s+Pix)?\s*/i, '')
    .replace(/^Reembolso\s+recebido\s+(pelo\s+Pix)?\s*/i, '')
    .replace(/^Compra\s+no\s+d\u00e9bito\s+via\s+NuPay\s*/i, 'NuPay ')
    .replace(/^Pagamento\s+de\s+parcela\s+de\s+empr\u00e9stimo\s*/i, 'Parcela de Empr\u00e9stimo')
    .replace(/^Pagamento\s+de\s+fatura\s*/i, 'Pagamento de Fatura')
    .replace(/^D\u00e9bito\s+em\s+conta\s*/i, 'D\u00e9bito em conta')
    .replace(/^Resgate\s+RDB\s*/i, 'Resgate RDB')
    .replace(/^Aplica\u00e7\u00e3o\s+RDB\s*/i, 'Aplica\u00e7\u00e3o RDB')
    .replace(/^Estorno\s*-?\s*/i, 'Estorno ')
    .trim();
  // Corta no CNPJ ou CPF mascarado.
  const cnpjIdx = s.search(/\s+-\s+[\d\u2022]{2,3}[.\d\u2022]{5,}[\/\d\u2022]{0,8}-[\d\u2022]{2,}/);
  if (cnpjIdx > 0) return s.slice(0, cnpjIdx).trim();
  // Corta no nome do banco.
  const bankIdx = s.search(/\s+-\s+(BCO\b|BANCO\b|IT\u00c1U|CAIXA|BRADESCO|STONE\s|MERCADO PAGO|NU PAG|NEON\b|PICPAY|CLOUDWALK|FISERV|99PAY|INTER\b|SANTANDER|\w+\s+IP\s+S\.A\.|\w+\s+IP\s+LTDA)/i);
  if (bankIdx > 0) return s.slice(0, bankIdx).trim();
  return s;
}

function inferNaturezaFromType(txType) {
  if (!txType) return null;
  if (/recebid|Recebida|Reembolso recebido|Resgate RDB/i.test(txType)) return 'credito';
  if (/enviad|Aplica\u00e7\u00e3o RDB|Pagamento|D\u00e9bito|Compra/i.test(txType)) return 'debito';
  return null;
}

function parseNubankLines(lines) {
  const out = [];
  let currentDate = null;
  let blockNat    = null;   // natureza do bloco (Total de entradas/saídas)
  let txType      = null;   // tipo do lançamento atual
  let nameParts   = [];     // partes do nome antes do valor

  const flush = (valor) => {
    if (!currentDate || !valor) { nameParts = []; txType = null; return; }
    const rawName = nameParts.join(' ').trim() || txType || 'Lan\u00e7amento importado';
    const name = extractNameOnly(rawName);
    if (!name || name.length < 2) { nameParts = []; txType = null; return; }
    const natureza = blockNat || inferNaturezaFromType(txType) || inferNaturezaFromType(rawName);
    out.push({ data: currentDate, descricao: name, valor, natureza });
    nameParts = [];
    txType    = null;
  };

  for (const rawLine of lines) {
    const line = normalizeText(rawLine);
    if (!line) continue;

    // Junk: agência, conta solta, rodapé, número longo.
    if (NUBANK_JUNK_RE.test(line)) continue;

    // Nova data.
    const dm = line.match(NUBANK_DATE_RE);
    if (dm) {
      flush(null);
      const month = String(MESES_PT_CURTO[dm[2].toLowerCase()] || 1).padStart(2, '0');
      currentDate = `${dm[3]}-${month}-${dm[1].padStart(2, '0')}`;
      blockNat = null; txType = null; nameParts = [];
      continue;
    }

    if (!currentDate) continue;

    // Totalizador de bloco.
    if (NUBANK_TOTAL_RE.test(line)) {
      flush(null);
      blockNat = /entradas/i.test(line) ? 'credito' : 'debito';
      txType = null; nameParts = [];
      continue;
    }

    // Valor do totalizador "+30,00" ou "- 12,00": descarta.
    if (NUBANK_TOTAL_VAL_RE.test(line)) continue;

    // Valor isolado: fecha o lançamento pendente.
    const vm = line.match(NUBANK_VALUE_RE);
    if (vm) {
      const tok = parseMoneyToken(vm[1]);
      if (tok && tok.value > 0) { flush(tok.value); continue; }
    }

    // Tipo de transação: inicia novo lançamento.
    if (NUBANK_TX_TYPE_RE.test(line)) {
      flush(null);
      txType    = line;
      nameParts = [];
      continue;
    }

    // Qualquer linha com letras: parte do nome/empresa.
    if (/[a-zA-Z\u00C0-\u00FA]{2,}/.test(line) && !/^\d{3,}/.test(line)) {
      nameParts.push(line);
    }
  }

  flush(null);
  return out;
}

function looksLikeNubank(lines) {
  const sample = lines.slice(0, 60).join(' ');
  return (
    /Total de entradas|Total de sa[íi]das/i.test(sample) &&
    /\d{1,2}\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s+\d{4}/i.test(sample)
  );
}

// ---- Itaú / extrato conta corrente PDF ----
// Formato: tabela com colunas Data | Lançamentos | Descrição | Valor(R$) | Saldo(R$)
// O pdfjs entrega cada linha da tabela como uma linha de texto, onde as colunas
// estão separadas por espaço. Padrão real extraído:
//   "23/12/2026 PIX RECEBIDO ANA TEREZA DE ANDRADE GOUVEA 1.000,00"
//   "23/12/2026 PIX ENVIADO JOAO VITOR SIQUEIRA -15,00"
//   "22/12/2026 159,06"   ← linha só de saldo, ignorar
// Parar quando encontrar "Posição consolidada" ou "Posição Consolidada".

const ITAU_DATE_RE  = /^(\d{2}\/\d{2}\/\d{4})\s+/;
const ITAU_STOP_RE  = /posi[çc][ãa]o consolidada|limites|informações adicionais|aviso\b/i;
// Tipos de lançamento conhecidos do Itaú (segunda coluna).
const ITAU_TYPE_RE  = /^(PIX RECEBIDO|PIX ENVIADO|PIX DEVOLVIDO|COMPRA D[ÉE]BITO|PAGAMENTO DE PIX QR CODE|PAGAMENTO DE PIX|PAGAMENTO DE IMPOSTO|PAGAMENTO DE SEGURO|SAL[ÁA]RIO|ENTRADA DE PARCELAMENTO|ENTRADA|SA[ÍI]DA|RESGATE|SAÍDA|ENTRADA DE PARCELAMENTO|D[ÉE]BITO EM CONTA)\b/i;
// Lançamentos que são aportes internos (cofrinhos/poupança automática) → ignorar.
const ITAU_IGNORE_DESC_RE = /cofrinhos|aplic[\s.]?aut|poupan[çc]a autom[áa]tica/i;
// Natureza pelo tipo de lançamento.
const ITAU_CREDITO_TYPE_RE = /^(PIX RECEBIDO|PIX DEVOLVIDO|ENTRADA|SAL[ÁA]RIO|RESGATE)\b/i;
const ITAU_DEBITO_TYPE_RE  = /^(PIX ENVIADO|COMPRA D[ÉE]BITO|PAGAMENTO|SA[ÍI]DA|SAÍDA|ENTRADA DE PARCELAMENTO|D[ÉE]BITO)\b/i;

function parseItauLines(lines) {
  const out = [];
  let inMovimentacoes = false;

  for (let i = 0; i < lines.length; i++) {
    const line = normalizeText(lines[i]);
    if (!line) continue;

    // Para completamente em "Posição consolidada" e seções depois.
    if (ITAU_STOP_RE.test(line)) break;

    // Começa a capturar depois do cabeçalho "Lançamentos".
    if (/^Lan[çc]amentos\s*$/.test(line) || /^Data\s+Lan[çc]amentos/.test(line)) {
      inMovimentacoes = true;
      continue;
    }
    // Ignora "Lançamentos futuros" e "Saídas futuras".
    if (/futuros|futuras/i.test(line)) { inMovimentacoes = false; continue; }

    if (!inMovimentacoes) continue;

    // Linha só com data e saldo (sem tipo nem descrição): ignorar.
    if (/^\d{2}\/\d{2}\/\d{4}\s+[\d.,]+$/.test(line)) continue;
    // Linha de cabeçalho da tabela.
    if (/^Data\s+Lan[çc]amentos/i.test(line)) continue;

    const dm = line.match(ITAU_DATE_RE);
    if (!dm) continue;

    const date = (() => {
      const [d, m, y] = dm[1].split('/');
      return `${y}-${m}-${d}`;
    })();

    const rest = line.slice(dm[0].length).trim();
    if (!rest) continue;

    // Extrai tipo de lançamento do início do rest.
    const typeMatch = rest.match(ITAU_TYPE_RE);
    const txType = typeMatch ? typeMatch[0] : '';
    const afterType = txType ? rest.slice(txType.length).trim() : rest;

    // Extrai valor: último token que seja -?número,decimais
    const valueMatch = afterType.match(/(-?\d{1,3}(?:\.\d{3})*,\d{2})$/);
    if (!valueMatch) continue;

    const rawValor = valueMatch[1];
    const isNegative = rawValor.startsWith('-');
    const valor = parseMoneyToken(rawValor.replace('-', ''));
    if (!valor || valor.value <= 0) continue;

    // Descrição: tudo entre o tipo e o valor, mais continuações de linha seguinte.
    let descRaw = afterType.slice(0, afterType.lastIndexOf(rawValor)).trim();

    // Se o tipo consumiu parte da descrição (ex: "ENTRADA DE PARCELAMENTO"),
    // o afterType pode estar vazio. Nesse caso, usa o rest completo sem o valor.
    if (!descRaw && txType) {
      descRaw = rest.slice(0, rest.lastIndexOf(rawValor)).replace(txType, '').trim();
    }
    const descricao = cleanDescription(descRaw) || cleanDescription(txType) || 'Lançamento importado';
    if (!descricao || descricao.length < 2) continue;

    // Ignora aportes internos (cofrinhos, aplicação automática).
    if (ITAU_IGNORE_DESC_RE.test(descricao)) continue;

    // Natureza: sinal do valor tem prioridade; fallback pelo tipo.
    let natureza;
    if (isNegative) {
      natureza = 'debito';
    } else if (ITAU_CREDITO_TYPE_RE.test(txType)) {
      natureza = 'credito';
    } else if (ITAU_DEBITO_TYPE_RE.test(txType)) {
      natureza = 'debito';
    } else {
      natureza = null;
    }

    out.push({ data: date, descricao, valor: valor.value, natureza });
  }

  return out;
}

function looksLikeItau(lines) {
  const sample = lines.slice(0, 40).join(' ');
  return /Extrato conta corrente/i.test(sample) ||
         (/Lan[çc]amentos/i.test(sample) && /PIX RECEBIDO|PIX ENVIADO|COMPRA D[ÉE]BITO/i.test(sample));
}

// ---- Caixa Econômica Federal / extrato por período ----
// Formato: tabela com colunas
//   Data+Hora | Nr.Doc | Histórico/Complemento | Favorecido | CPF/CNPJ | Valor | Saldo
// Padrão real extraído pelo pdfjs (linha única por transação):
//   "02/02/2026 - 06:38:04 020638 PIX RECEBIDO Gustavo Nascimento ***.596.547*** 100,80 C 1141,50 C"
//   "01/02/2026 - 23:18:54 012318 COMPRA CARTAO DEBITO Mp *anaclaralageme 100,80 D 1.040,70 C"
// O sinal da transação é a letra C (crédito) ou D (débito) imediatamente após o valor.
// Parar quando não houver mais datas no formato DD/MM/AAAA - HH:MM:SS.
// Ignorar: SALDO DIA, CREDITO JUROS, CORRECAO MONETARIA, rodapé de telefones.

const CAIXA_DATE_RE  = /^(\d{2})\/(\d{2})\/(\d{4})\s*[-–]\s*\d{2}:\d{2}/;
// Valor seguido imediatamente de C ou D (crédito/débito).
const CAIXA_VAL_RE   = /(\d{1,3}(?:\.\d{3})*,\d{2})\s+([CD])\b/g;
const CAIXA_IGNORE_RE = /^(SALDO DIA|CREDITO JUROS|CORRECAO MONETARIA|ALO CAIXA|SAC CAIXA|OUVIDORIA|Pessoas com defici|JUROS$)/i;

function parseCaixaLines(lines) {
  const out = [];

  for (const rawLine of lines) {
    const line = normalizeText(rawLine);
    if (!line) continue;

    const dm = line.match(CAIXA_DATE_RE);
    if (!dm) continue;

    const date = `${dm[3]}-${dm[2]}-${dm[1]}`;

    // Pega todos os pares valor+C/D da linha; o penúltimo é o valor da transação,
    // o último é o saldo (que não nos interessa).
    const valMatches = [...line.matchAll(CAIXA_VAL_RE)];
    if (valMatches.length < 1) continue;

    // O valor da transação é o penúltimo par (o último é o saldo do dia).
    const txMatch = valMatches.length >= 2 ? valMatches[valMatches.length - 2] : valMatches[0];
    const rawValor = txMatch[1];
    const cdSign   = txMatch[2];

    // "0,00 C" é linha de saldo do dia — ignora.
    if (rawValor === '0,00') continue;

    const tok = parseMoneyToken(rawValor);
    if (!tok || tok.value <= 0) continue;

    const natureza = cdSign === 'C' ? 'credito' : 'debito';

    // Descrição: texto entre a data+nr.doc e o primeiro valor.
    // Remove a data, horário e nr.doc do início.
    const afterDate = line.replace(/^\d{2}\/\d{2}\/\d{4}\s*[-–]\s*\d{2}:\d{2}:\d{2}\s*/, '').trim();
    const afterDoc  = afterDate.replace(/^\d{6}\s*/, '').trim();

    // Histórico: texto até o início do par valor+CD.
    const txStart = line.indexOf(txMatch[0]);
    const rawFull = line.slice(0, txStart).trim();
    const descFull = rawFull.replace(/^\d{2}\/\d{2}\/\d{4}\s*[-–]\s*\d{2}:\d{2}:\d{2}\s*\d*\s*/, '').trim();

    // Histórico/Complemento é a primeira palavra-chave; Favorecido vem depois.
    // Extrai o tipo (histórico) como o trecho até o próximo campo alfanumérico longo.
    // Padrão: "PIX RECEBIDO Gustavo Nascimento ***..." → desc = "Gustavo Nascimento"
    // Padrão: "COMPRA CARTAO DEBITO Mp *anaclaralageme" → desc = "Mp *anaclaralageme"
    const historicos = /^(PIX RECEBIDO|PIX ENVIADO|PIX DEVOLVIDO|COMPRA CARTAO DEBITO|PAG BOLETO IBC|PAGAMENTO BOLETO|SAL[ÁA]RIO|ENTRADA|SA[ÍI]DA|CREDITO|DEBITO|RESGATE|APLICACAO|TED RECEBIDA|TED ENVIADA|TRANSFERENCIA)/i;
    const histMatch = descFull.match(historicos);
    let descricao;
    if (histMatch) {
      const afterHist = descFull.slice(histMatch[0].length).trim();
      // Remove CPF/CNPJ mascarado.
      descricao = cleanDescription(afterHist.replace(/\*{3}\.\d{3}\.\d{3}\*{3,}|\*{2}\d{3}\.\d{3}\/\d{4}-\*{3}/g, '').trim());
    }
    if (!descricao || descricao.length < 2) {
      descricao = cleanDescription(descFull);
    }
    if (!descricao || descricao.length < 2) continue;

    if (CAIXA_IGNORE_RE.test(descricao)) continue;

    out.push({ data: date, descricao, valor: tok.value, natureza });
  }

  return out;
}

function looksLikeCaixa(lines) {
  const sample = lines.slice(0, 20).join(' ');
  return /Extrato por per[íi]odo/i.test(sample) ||
    (/PIX RECEBIDO|PIX ENVIADO|COMPRA CARTAO DEBITO/i.test(sample) &&
     /\d{2}\/\d{2}\/\d{4}\s*-\s*\d{2}:\d{2}/.test(sample));
}


function extractFromLines(lines) {
  const out = [];
  let pendingDate = null;
  let pendingDesc = '';
  let lastDate = null;

  const pushTx = (date, descricao, token, extraText) => {
    const desc = cleanDescription(`${pendingDesc} ${descricao}`.trim()) || cleanDescription(extraText) || 'Lançamento importado';
    out.push({ data: date || pendingDate || lastDate, descricao: desc, valor: token.value, natureza: token.negative ? 'debito' : null });
    pendingDate = null;
    pendingDesc = '';
  };

  for (const rawLine of lines) {
    const text = normalizeText(rawLine);
    if (!text) continue;
    if (looksLikeSkipRow(text)) {
      pendingDesc = '';
      pendingDate = null;
      continue;
    }

    const date = findDateInText(text);
    const token = chooseMoneyToken(text);

    if (date && token) {
      lastDate = date;
      pushTx(date, cleanDescription(text), token, text);
      continue;
    }

    if (date && !token) {
      lastDate = date;
      pendingDate = date;
      pendingDesc = cleanDescription(`${pendingDesc} ${cleanDescription(text)}`.trim()).slice(0, 140);
      continue;
    }

    if (!date && token && (pendingDate || lastDate)) {
      pushTx(pendingDate || lastDate, cleanDescription(text), token, text);
      continue;
    }

    // Continuação da descrição do lançamento anterior.
    if (!date && !token && out.length) {
      const continuation = cleanDescription(text);
      if (continuation.length >= 3 && text.length <= 90) {
        const last = out[out.length - 1];
        last.descricao = cleanDescription(`${last.descricao} ${continuation}`).slice(0, 140);
      }
    }
  }

  fillMissingYears(out);
  return out;
}

// ---- OFX / QIF ----

function ofxToTransactions(text) {
  const txs = [];
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?:<\/STMTTRN>|(?=<STMTTRN>)|$)/g) || [];
  const pick = (block, tag) => {
    const m = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i'));
    return m ? normalizeText(m[1]) : '';
  };
  for (const block of blocks) {
    const tipoTag = pick(block, 'TRNTYPE').toUpperCase();
    const rawDate = pick(block, 'DTPOSTED');
    const amountRaw = pick(block, 'TRNAMT');
    const name = pick(block, 'NAME');
    const memo = pick(block, 'MEMO');

    const dateMatch = rawDate.match(/(\d{4})(\d{2})(\d{2})/);
    const token = parseMoneyToken(amountRaw);
    if (!dateMatch || !token) continue;

    const natureza = /CREDIT/.test(tipoTag) ? 'credito' : /DEBIT/.test(tipoTag) ? 'debito' : token.negative ? 'debito' : null;
    const descricao = cleanDescription([name, memo].filter(Boolean).join(' ')) || 'Lançamento importado';

    txs.push({
      data: buildIso(dateMatch[1], dateMatch[2], dateMatch[3]),
      descricao,
      valor: token.value,
      natureza
    });
  }
  return txs;
}

function qifToTransactions(text) {
  const txs = [];
  let cur = null;
  const finish = () => {
    if (cur && cur.date && cur.amount != null) {
      txs.push({
        data: cur.date,
        descricao: cleanDescription(cur.payee || cur.memo || '') || 'Lançamento importado',
        valor: cur.amount,
        natureza: cur.negative ? 'debito' : null
      });
    }
    cur = null;
  };
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith('^')) {
      finish();
      continue;
    }
    if (!line) continue;
    const code = line[0];
    const rest = line.slice(1).trim();
    if (!cur) cur = { date: null, amount: null, payee: '', memo: '', negative: false };
    if (code === 'D') cur.date = findDateInText(rest);
    else if (code === 'T') {
      const token = parseMoneyToken(rest);
      if (token) {
        cur.amount = token.value;
        cur.negative = token.negative;
      }
    } else if (code === 'P') cur.payee = rest;
    else if (code === 'M') cur.memo = rest;
  }
  finish();
  return txs;
}

// ---- PDF / Planilhas ----

async function pdfToLines(buffer) {
  const [pdfjsLib, workerModule] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url')
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerModule.default;

  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
  const allItems = [];   // todos os itens de todas as páginas com posição
  const lines    = [];   // linhas simples (Y agrupado)

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page    = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const items   = (content.items || [])
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({
        str:  it.str,
        x:    Math.round(it.transform[4]),
        y:    Math.round(it.transform[5]),
        page: pageNum
      }));

    // Agrupa por Y (tolerância 3px) → linhas simples ordenadas topo→baixo.
    const byY = new Map();
    items.forEach((it) => {
      const key = [...byY.keys()].find((k) => Math.abs(k - it.y) <= 3) ?? it.y;
      if (!byY.has(key)) byY.set(key, []);
      byY.get(key).push(it);
    });

    [...byY.entries()]
      .sort((a, b) => b[0] - a[0])   // y decrescente = topo→baixo
      .forEach(([, bucket]) => {
        const text = bucket.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ').trim();
        if (text) lines.push(text);
      });

    allItems.push(...items);
  }

  return { lines, rawItems: allItems };
}

// Extração alternativa para PDFs multi-coluna (como Nubank):
// separa as colunas horizontais por X e ordena cada coluna de cima para baixo.
function pdfItemsToColumnLines(items) {
  if (!items.length) return [];

  // Encontra a largura da página aproximada.
  const maxX = Math.max(...items.map((i) => i.x));

  // Divide em 3 faixas de X: col1 (data/tipo), col2 (nome), col3 (valor).
  // Nubank: col1 ≈ 0–22% da largura, col2 ≈ 22–75%, col3 ≈ 75–100%.
  const c1Max = maxX * 0.22;
  const c2Max = maxX * 0.75;

  // Agrupa por página+Y (tolerância 4px) para montar linhas lógicas por coluna.
  const rows = new Map();
  items.forEach((it) => {
    const rowKey = `${it.page}:${Math.round(it.y / 4) * 4}`;
    if (!rows.has(rowKey)) rows.set(rowKey, { y: it.y, page: it.page, c1: [], c2: [], c3: [] });
    const row = rows.get(rowKey);
    if (it.x <= c1Max)      row.c1.push(it);
    else if (it.x <= c2Max) row.c2.push(it);
    else                    row.c3.push(it);
  });

  // Ordena as linhas por página e y decrescente.
  const sorted = [...rows.values()].sort((a, b) =>
    a.page !== b.page ? a.page - b.page : b.y - a.y
  );

  // Para cada linha lógica, emite cada coluna não vazia como linha separada.
  const lines = [];
  sorted.forEach((row) => {
    const toStr = (cells) => cells.sort((a, b) => a.x - b.x).map((i) => i.str).join(' ').trim();
    const t1 = toStr(row.c1);
    const t2 = toStr(row.c2);
    const t3 = toStr(row.c3);
    if (t1) lines.push(t1);
    if (t2) lines.push(t2);
    if (t3) lines.push(t3);
  });

  return lines;
}

async function spreadsheetToRows(buffer) {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
  const rows = [];
  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    rows.push(...XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' }));
  }
  return rows;
}

function dedupeTransactions(txs) {
  const seen = new Map();
  const out = [];
  for (const tx of txs) {
    const key = `${tx.data}|${tx.valor.toFixed(2)}|${tx.descricao.toLowerCase().slice(0, 60)}`;
    const count = seen.get(key) || 0;
    // Permite duplicatas reais (mesmo dia, mesmo valor, mesmo nome) até 5 ocorrências.
    if (count >= 5) continue;
    seen.set(key, count + 1);
    out.push(tx);
  }
  return out;
}

function looksLikeQif(text) {
  return /^\^\s*$/m.test(text) && /^D\d{1,2}[./-]/m.test(text);
}

// Ponto de entrada: converte um File (qualquer formato suportado) em transações.
export async function parseStatementFile(file) {
  const warnings = [];
  const buffer = await file.arrayBuffer();
  const name = (file.name || '').toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';

  let transactions = [];

  if (ext === 'pdf' || file.type === 'application/pdf') {
    const { lines, rawItems } = await pdfToLines(buffer);
    if (looksLikeNubank(lines)) {
      transactions = parseNubankLines(lines);
    } else if (looksLikeCaixa(lines)) {
      transactions = parseCaixaLines(lines);
    } else if (looksLikeItau(lines)) {
      transactions = parseItauLines(lines);
    }
    if (!transactions.length) {
      const colLines = pdfItemsToColumnLines(rawItems);
      if (looksLikeNubank(colLines)) {
        transactions = parseNubankLines(colLines);
      } else if (looksLikeCaixa(colLines)) {
        transactions = parseCaixaLines(colLines);
      } else if (looksLikeItau(colLines)) {
        transactions = parseItauLines(colLines);
      }
    }
    if (!transactions.length) {
      transactions = extractFromLines(lines);
    }
    if (!transactions.length) {
      warnings.push('Nenhuma transação reconhecida no PDF. Tente exportar o extrato em CSV/OFX ou cole o texto na área abaixo.');
      // Debug: imprime as 60 primeiras linhas extraídas para diagnóstico.
      if (typeof console !== 'undefined') {
        console.group('[Importar Extrato] Linhas brutas do PDF (primeiras 60):');
        lines.slice(0, 60).forEach((l, i) => console.log(i, JSON.stringify(l)));
        console.groupEnd();
      }
    }
  } else if (['xlsx', 'xls', 'xlsm', 'ods'].includes(ext)) {
    const rows = await spreadsheetToRows(buffer);
    transactions = extractFromRows(rows);
    if (!transactions.length) transactions = extractFromLines(rows.map((r) => r.join(' ')));
  } else if (ext === 'ofx' || ext === 'qfx') {
    transactions = ofxToTransactions(decodeBuffer(buffer));
  } else if (ext === 'qif') {
    transactions = qifToTransactions(decodeBuffer(buffer));
  } else {
    const text = decodeBuffer(buffer);
    if (/<\s*(html|table)/i.test(text)) {
      const rows = htmlToRows(text);
      transactions = rows ? extractFromRows(rows) : extractFromLines(text.split(/\r?\n/));
    } else if (/<OFX>|<STMTTRN>/i.test(text)) {
      transactions = ofxToTransactions(text);
    } else if (looksLikeQif(text)) {
      transactions = qifToTransactions(text);
    } else {
      const rows = csvToRows(text);
      transactions = rows ? extractFromRows(rows) : extractFromLines(text.split(/\r?\n/));
      if (!transactions.length) transactions = extractFromLines(text.split(/\r?\n/));
      if (!transactions.length && looksLikeQif(text)) transactions = qifToTransactions(text);
    }
  }

  return { transactions: dedupeTransactions(transactions), warnings, fileName: file.name };
}

// Alternativa: texto colado manualmente (cobre qualquer formato quando o
// arquivo não puder ser lido automaticamente).
export function parseStatementText(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return { transactions: [], warnings: ['Cole ao menos uma linha do extrato.'], fileName: 'Texto colado' };

  if (/<\s*(html|table)/i.test(trimmed)) {
    const rows = htmlToRows(trimmed);
    return { transactions: dedupeTransactions(rows ? extractFromRows(rows) : []), warnings: [], fileName: 'Texto colado' };
  }
  if (/<OFX>|<STMTTRN>/i.test(trimmed)) {
    return { transactions: dedupeTransactions(ofxToTransactions(trimmed)), warnings: [], fileName: 'Texto colado' };
  }
  if (looksLikeQif(trimmed)) {
    return { transactions: dedupeTransactions(qifToTransactions(trimmed)), warnings: [], fileName: 'Texto colado' };
  }
  // Detecta texto colado de PDF Nubank (ex: copiar/colar do leitor de PDF).
  const pastedLines = trimmed.split(/\r?\n/);
  if (looksLikeNubank(pastedLines)) {
    return { transactions: dedupeTransactions(parseNubankLines(pastedLines)), warnings: [], fileName: 'Texto colado' };
  }
  if (looksLikeCaixa(pastedLines)) {
    return { transactions: dedupeTransactions(parseCaixaLines(pastedLines)), warnings: [], fileName: 'Texto colado' };
  }
  if (looksLikeItau(pastedLines)) {
    return { transactions: dedupeTransactions(parseItauLines(pastedLines)), warnings: [], fileName: 'Texto colado' };
  }

  const rows = csvToRows(trimmed);
  let transactions = rows ? extractFromRows(rows) : [];
  if (!transactions.length) transactions = extractFromLines(trimmed.split(/\r?\n/));
  return { transactions: dedupeTransactions(transactions), warnings: [], fileName: 'Texto colado' };
}

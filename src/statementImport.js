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
// Padrão: "DD MMM AAAA  Total de entradas/saídas  +/- VALOR"
//         seguido de N linhas: "Tipo de transação   NOME - dados bancários   VALOR"
// Queremos: dia, nome (até o primeiro " - " ou até fim), valor, natureza.
const NUBANK_DATE_RE = /^(\d{1,2})\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s+(\d{4})/i;
const NUBANK_DAY_TOTAL_RE = /Total de (entradas|sa[íi]das)/i;
const NUBANK_TX_TYPE_RE =
  /^(Transfer[eê]ncia\s+(recebida|enviada|Recebida)\s+(pelo\s+Pix|por\s+Pix)?|Compra\s+no\s+d[ée]bito\s+via\s+NuPay|Reembolso\s+recebido|Resgate\s+RDB|Aplica[çc][ãa]o\s+RDB|Pagamento\s+de\s+(parcela\s+de\s+empr[ée]stimo|fatura)|D[ée]bito\s+em\s+conta|Estorno\b)/i;
const NUBANK_JUNK_RE =
  /^(Ag[eê]ncia|Conta[:\s]|CNPJ|CPF|\d{2}\.\d{3}\.\d{3}\/|Tem alguma d[úu]vida|Mande uma mensagem|Atendimento|Caso a solu|fale com|Extrato gerado|Nu Financeira|Nu Pagamentos|Asseguramos|N[ãa]o nos responsabili|O saldo l[íi]quido|\d{4,}-\d|^\d{1,4}-\d$|^\d{5,}$)/i;

// Remove o prefixo do tipo de transação do nome (ex: "Transferência enviada pelo Pix NOME...")
// e remove tudo a partir do primeiro " - " que inicia dados bancários.
function extractNameFromDesc(raw) {
  let stripped = normalizeText(raw);

  // Remove prefixo de tipo de transação do início (quando vem junto com o nome na mesma linha).
  stripped = stripped
    .replace(/^Transfer[eê]ncia\s+(recebida|enviada|Recebida)\s+(pelo\s+Pix|por\s+Pix)?\s*/i, '')
    .replace(/^Reembolso\s+recebido\s+(pelo\s+Pix)?\s*/i, '')
    .replace(/^Compra\s+no\s+d[ée]bito\s+via\s+NuPay\s*/i, 'NuPay ')
    .replace(/^Pagamento\s+de\s+parcela\s+de\s+empr[ée]stimo\s*/i, 'Parcela de Empréstimo ')
    .replace(/^Pagamento\s+de\s+fatura\s*/i, 'Pagamento de Fatura ')
    .replace(/^D[ée]bito\s+em\s+conta\s*/i, 'Débito em Conta ')
    .replace(/^Resgate\s+RDB\s*/i, 'Resgate RDB ')
    .replace(/^Aplica[çc][ãa]o\s+RDB\s*/i, 'Aplicação RDB ')
    .replace(/^Estorno\s*/i, 'Estorno ')
    .trim();

  // Remove CNPJ embutido: "NOME - 12.345.678/0001-90 - BANCO ..."
  const cnpjIdx = stripped.search(/\s+-\s+[\d•]{2,3}[.\d•]{5,}[/\d•]{0,8}-[\d•]{2,}/);
  if (cnpjIdx > 0) return stripped.slice(0, cnpjIdx).trim();

  // Sem CNPJ: corta no primeiro " - BANCO"
  const bankIdx = stripped.search(/\s+-\s+(BCO|BANCO|ITAÚ|CAIXA|BRADESCO|STONE|MERCADO|NU PAG|NEON|PICPAY|CLOUDWALK|FISERV|99PAY|INTER|SANTANDER|\w+ IP\s+S\.A\.)/i);
  if (bankIdx > 0) return stripped.slice(0, bankIdx).trim();

  return stripped || raw.trim();
}

function parseNubankLines(lines) {
  const out = [];
  let currentDate = null;
  let currentNatureza = null;
  let currentTxType = null;
  let pendingName = null;

  const pushIfValid = (name, valor, natureza, date) => {
    if (!name || !valor || !date) return;
    // Natureza pode ser deduzida do tipo de transação mesmo sem bloco de total:
    // "recebida/Recebida" → entrada; "enviada" → saída.
    let nat = natureza;
    if (!nat) {
      if (/recebid|recebida/i.test(name)) nat = 'credito';
      else if (/enviad|enviada/i.test(name)) nat = 'debito';
    }
    const descricao = extractNameFromDesc(name);
    if (!descricao || descricao.length < 2) return;
    out.push({ data: date, descricao, valor, natureza: nat });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = normalizeText(lines[i]);
    if (!line) continue;

    if (NUBANK_JUNK_RE.test(line)) { currentTxType = null; pendingName = null; continue; }

    const dateMatch = line.match(NUBANK_DATE_RE);
    if (dateMatch) {
      const day = dateMatch[1].padStart(2, '0');
      const month = String(MESES_PT_CURTO[dateMatch[2].toLowerCase()] || 1).padStart(2, '0');
      currentDate = `${dateMatch[3]}-${month}-${day}`;
      currentNatureza = null; currentTxType = null; pendingName = null;
      continue;
    }

    if (!currentDate) continue;

    if (NUBANK_DAY_TOTAL_RE.test(line)) {
      currentNatureza = /entradas/i.test(line) ? 'credito' : 'debito';
      currentTxType = null; pendingName = null;
      continue;
    }

    if (NUBANK_TX_TYPE_RE.test(line)) {
      pendingName = null;
      currentTxType = line; // guarda original para detectar natureza depois se necessário
      continue;
    }

    const valueMatch = line.match(/(\d{1,3}(?:\.\d{3})*,\d{2})\s*$/);
    if (valueMatch) {
      const valor = parseMoneyToken(valueMatch[1]);
      if (valor && valor.value > 0) {
        const beforeValue = line.slice(0, line.lastIndexOf(valueMatch[1])).trim();
        let name = pendingName
          ? `${pendingName} ${beforeValue}`.trim()
          : beforeValue || currentTxType || 'Lançamento importado';
        if (!beforeValue && !pendingName) name = currentTxType || 'Lançamento importado';
        pushIfValid(name, valor.value, currentNatureza, currentDate);
        pendingName = null; currentTxType = null;
        continue;
      }
    }

    if (/[a-zA-ZÀ-ú]{3,}/.test(line) && !/^\d{3,}/.test(line) && !NUBANK_JUNK_RE.test(line)) {
      pendingName = pendingName ? `${pendingName} ${line}`.trim().slice(0, 120) : line;
    }
  }

  return out;
}

function looksLikeNubank(lines) {
  const sample = lines.slice(0, 40).join(' ');
  return (
    /Total de entradas|Total de sa[íi]das/i.test(sample) &&
    /\d{1,2}\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\s+\d{4}/i.test(sample)
  );
}

// ---- Linhas genéricas de texto / PDF ----
// Cobre extratos em que a data vem numa linha e o valor em outra, além de
// descrições que continuam na linha seguinte (comum em PDF de banco).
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
  const lines = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const items = (content.items || [])
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5] }))
      .sort((a, b) => b.y - a.y || a.x - b.x);

    let bucket = [];
    let bucketY = null;
    const flush = () => {
      if (bucket.length) {
        lines.push(bucket.sort((a, b) => a.x - b.x).map((i) => i.str).join(' '));
      }
      bucket = [];
    };
    for (const item of items) {
      if (bucketY === null || Math.abs(item.y - bucketY) < 2.5) {
        bucket.push(item);
        bucketY = bucketY === null ? item.y : bucketY;
      } else {
        flush();
        bucket = [item];
        bucketY = item.y;
      }
    }
    flush();
  }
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
    const lines = await pdfToLines(buffer);
    if (looksLikeNubank(lines)) {
      transactions = parseNubankLines(lines);
    } else {
      transactions = extractFromLines(lines);
    }
    if (!transactions.length) {
      warnings.push('Nenhuma transação reconhecida no PDF. Tente exportar o extrato em CSV/OFX ou cole o texto na área abaixo.');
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

  const rows = csvToRows(trimmed);
  let transactions = rows ? extractFromRows(rows) : [];
  if (!transactions.length) transactions = extractFromLines(trimmed.split(/\r?\n/));
  return { transactions: dedupeTransactions(transactions), warnings: [], fileName: 'Texto colado' };
}

// Leitura e interpretação de extratos bancários em qualquer formato comum:
// PDF, OFX, QIF, CSV, TXT, HTML e planilhas (XLS/XLSX).
// O objetivo é transformar o arquivo em uma lista de transações normalizadas
// (data ISO, descrição limpa, valor positivo e natureza gasto/receita).

const DATE_PATTERNS = [
  // 12/09/2025 ou 12.09.2025 ou 12-09-2025 (ano com 2 ou 4 dígitos)
  { re: /(^|\D)(\d{2})[./-](\d{2})[./-](\d{2}|\d{4})(?=\D|$)/, kind: 'dmy' },
  // 2025-09-12
  { re: /(^|\D)(\d{4})-(\d{2})-(\d{2})(?=\D|$)/, kind: 'iso' },
  // 12 Set 2025 / 12 Sep 25
  {
    re: /(^|\D)(\d{1,2})[ \/.-]?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*[ \/.-](\d{2}|\d{4})(?=\D|$)/i,
    kind: 'dmp'
  }
];

const MESES_PT_CURTO = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

const MONEY_TOKEN_RE =
  /R\$\s*[-(]?\s*\d[\d.,]*\)?|\(?-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?\)?|\(?-?\d+,\d{1,2}\)?|\(?-?\d+\.\d{2}\)?/g;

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

  // Se o texto tem valores no padrão brasileiro (1.250,00), a vírgula é decimal,
  // nunca separador de colunas.
  const brMoneyCount = (text.match(/\d,\d{1,2}/g) || []).length;

  let best = null;
  let bestScore = 0;
  for (const d of [';', '\t', '|', ',']) {
    if (d === ',' && brMoneyCount > 0) continue;
    const counts = sample.map((line) => line.split(d).length - 1);
    const linesWithColumns = counts.filter((c) => c >= 1).length;
    // Só é CSV de verdade se a maioria das linhas tiver múltiplas colunas.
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

  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    // O separador que aparece por último é o decimal (padrão br e us).
    if (lastComma > lastDot) raw = raw.replace(/\./g, '').replace(',', '.');
    else raw = raw.replace(/,/g, '');
  } else if (lastComma > -1) {
    if (/,\d{1,2}$/.test(raw)) raw = raw.replace(',', '.');
    else raw = raw.replace(/,/g, '');
  } else if (lastDot > -1) {
    if (!/\.\d{1,2}$/.test(raw)) raw = raw.replace(/\./g, '');
  }

  // Documentos, códigos de boleto e agências não são valores.
  if (raw.replace(/[.,]/g, '').length > 12) return null;

  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value: Math.round(value * 100) / 100, negative: parenthesized || hasMinus };
}

function collectMoneyTokens(source) {
  const matches = String(source).match(MONEY_TOKEN_RE) || [];
  const tokens = matches
    .map((m) => parseMoneyToken(m))
    .filter(Boolean);
  return tokens;
}

function parseDateToken(token) {
  const raw = normalizeText(token);
  for (const { re, kind } of DATE_PATTERNS) {
    const m = raw.match(re);
    if (!m) continue;
    if (kind === 'iso') {
      return `${m[2]}-${m[3]}-${m[4]}`;
    }
    if (kind === 'dmp') {
      const day = String(m[2]).padStart(2, '0');
      const month = String(MESES_PT_CURTO[m[3].toLowerCase()] || 1).padStart(2, '0');
      const year = expandYear(m[4]);
      return `${year}-${month}-${day}`;
    }
    const day = String(m[2]).padStart(2, '0');
    const month = String(m[3]).padStart(2, '0');
    const year = expandYear(m[4]);
    return `${year}-${month}-${day}`;
  }
  return null;
}

function expandYear(yearRaw) {
  let year = Number(yearRaw);
  if (yearRaw.length === 2) year = year <= 49 ? 2000 + year : 1900 + year;
  return String(year);
}

function findDateInText(text) {
  const direct = parseDateToken(text);
  if (direct) return direct;
  for (const { re, kind } of DATE_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    if (kind === 'iso') return `${m[2]}-${m[3]}-${m[4]}`;
    if (kind === 'dmp') {
      return `${expandYear(m[4])}-${String(MESES_PT_CURTO[m[3].toLowerCase()] || 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
    }
    return `${expandYear(m[4])}-${String(m[3]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  }
  return null;
}

function cellToDate(cell) {
  if (cell instanceof Date && !Number.isNaN(cell.getTime())) {
    return `${cell.getFullYear()}-${String(cell.getMonth() + 1).padStart(2, '0')}-${String(cell.getDate()).padStart(2, '0')}`;
  }
  return findDateInText(String(cell));
}

function cleanDescription(text) {
  return normalizeText(text)
    .replace(/\d{2}[./-]\d{2}[./-]\d{2,4}/g, ' ')
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/R\$\s?[-(]?\d[\d.,]*/g, ' ')
    // Remove também valores sem o R$ (1.250,00 / 423,67 / 423.67).
    .replace(/-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?/g, ' ')
    .replace(/-?\d+,\d{1,2}/g, ' ')
    .replace(/-?\d+\.\d{2}/g, ' ')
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
  /(pix recebid|recebiment|recebid[oa] via pix|sal[áa]rio|salario|vencimento recebid|dep[óo]sito|rendimento|dividend|juros credit|estorno|reembolso|resgate recebid|ted recebid|doc recebid|transfer[eê]ncia recebid|cr[ée]dito recebid|entrada|boleto recebid|pagament[oa] recebid|cashback|m[eé]dia venda|venda recebid)/i;

const GASTO_KEYWORDS =
  /(pix enviad|enviad[oa] via pix|pagament[oa] (realizad|efetuad)|compra|d[ée]bito|sa[íi]da|transfer[eê]ncia enviad|ted enviad|doc enviad|pagamento de fatura|tarifa|mensalidade|assinatura|presta[çc][ãa]o)/i;

const IGNORE_KEYWORDS =
  /(aporte|aplica[çc][ãa]o|resgate autom[áa]tico|tesouro direto|cdb |lci |lca |fundos? de invest|cofrinho|guardadinho|transfer[eê]ncia entre contas|transfer[eê]ncia para conta poupan[çc]a|poupan[çc]a|rendimento creditado automaticamente)/i;

const CATEGORY_RULES = [
  [/uber\s*eats|ifood|rappi|99food|mcdonald|burger|subway|pizza|sushi|restaurante|lanchonete|padaria|caf[eé]teria|cafeteria/i, 'Alimentação'],
  [/assa[ií]|atacad|carrefour|extra hiper|p[ãa]o de a[çc][úu]car|hortifruti|supermercado|mercadinho|mercado|sacol[ãa]o|hipermercado|distribuidora de alimentos/i, 'Alimentação'],
  [/aluguel|condom[íi]nio|condominio|imobili[áa]ria|iptu|taxa de ocupa[çc][ãa]o/i, 'Moradia'],
  [/energia|el[ée]trica|eletrica|cemig|copel|enel|eletropaulo|light\s|ambergs|sabesp|sanepar|embasa|copasa|[áa]gua e esgoto|saneamento|internet|banda larga|virtua|claro\s|vivo\s|tim\s|oi\s|telef[ôo]nico|telefonico|g[áa]s natural|comg[áa]s|lixeira|coleta de lixo/i, 'Contas Fixas'],
  [/uber\b|99pop|99app|99\.com|corrida de app|t[áa]xi|taxi/i, 'UBER/99'],
  [/posto|combust[íi]vel|combustivel|gasolina|etanol|diesel|shell|petrobras|ipiranga|ale\s|rede graal|graaal|autobahn|estacionamento|ped[áa]gio|pedagio|sem parar|semparar|conectcar|onibus|[ôo]nibus|metr[ôo]|trem |vt\s|vale transporte/i, 'Transporte'],
  [/farm[áa]cia|drogaria|raia|drogasil|pague menos|s[ãa]o jo[ãa]o|sao joao|popular|unimed|amil|bradesco sa[úu]de|porto seguro sa[úu]de|plano de sa[úu]de|plano de saude|dentista|odonto|hospital|cl[íi]nica|clinica|m[ée]dico|medico|exame|laborat[óo]rio|laboratorio|oftalmo/i, 'Saúde'],
  [/escola|faculdade|universidade|unip|est[áa]cio|anhanguera|unopar|kroton|coc|curso|udemy|alura|origamid|coursera|livraria|livro|materia(l|is) escolar|mensalidade escolar/i, 'Educação'],
  [/d[íi]zimo|dizimo|oferta|igreja|batista|assembleia|presbiterian|cat[óo]lic|apost[óo]lic|templo/i, 'Dízimo'],
  [/netflix|spotify|disney|hbo|max\b|prime video|amazon prime|youtube premium|globoplay|deezer|apple\.tv|paramount|star\+|crunchyroll|steam |playstation|xbox|cinema|teatro|show\b|ingresso|games|game pass/i, 'Lazer'],
  [/amazon\.|mercadolivre|mercado livre|americanas|submarino|casas bahia|magalu|magazine luiza|shopee|aliexpress|shein|temu\b|renner|riachuelo|c&a|zara|arezzo|netshoes|kabum|netshopp|fast shop|elo7|petshop|casas? e constru[çc][ãa]o|leroy|castorama|madeira madeira|madeiramadeira/i, 'Compras'],
  [/pagamento de fatura|fatura do cart[ãa]o|fatura cart[ãa]o|pagamento fatura|fechamento fatura|nubank fatura|fatura nubank|itau fatura|fatura itau|cart[ãa]o de cr[ée]dito pagamento/i, 'Cartão de Crédito'],
  [/streaming|assinatura mensal/i, 'Lazer'],
  [/academia|smart fit|clube|s[óo]cio|parque aqu[áa]tico|clube de campo/i, 'Lazer']
];

const RECEITA_CATEGORY_RULES = [
  [/sal[áa]rio|salario|folha de pagamento|vencimento/i, 'Salário'],
  [/freela|renda extra|comiss[ãa]o|projeto/i, 'Renda Extra'],
  [/rendimento|dividend|juros|cdb|tesouro|fii|etf|poupan[çc]a/i, 'Rendimentos'],
  [/estorno|reembolso|cashback|devolu[çc][ãa]o/i, 'Reembolso'],
  [/ajuda|mesada|presente|pessoa/i, 'PESSOAS'],
  [/pix|ted|doc|transfer[eê]ncia|recebiment|recebid/i, 'Renda Extra']
];

const PAGAMENTO_RULES = [
  [/\bpix\b/i, 'PIX'],
  [/cart[ãa]o de cr[ée]dito|compra no cr[ée]dito|cr[ée]dito parcelado|credito parcelado/i, 'Cartão de Crédito'],
  [/d[ée]bito autom[áa]tico|debito automatico/i, 'Débito Automático'],
  [/cart[ãa]o de d[ée]bito|compra no d[ée]bito|compra debito/i, 'Cartão de Débito'],
  [/fatura|fechamento/i, 'Cartão de Crédito'],
  [/boleto|pagamento de t[íi]tulo|t[íi]tulo|linha digit|c[óo]digo de barras/i, 'Boleto'],
  [/\bted\b|\bdoc\b|transfer[eê]ncia (enviad|realizada)/i, 'TED/DOC'],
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
  return tipo === 'receita' ? 'Outros' : 'Outros';
}

// Classificação final: define tipo, categoria e sugestões de desconto/ignorar.
export function classifyTransaction({ data, descricao, valor, natureza }) {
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
    else tipo = valor < 0 ? 'receita' : 'gasto';
  }

  // Sem indício claro nem de entrada nem de saída, pedimos conferência na tela.
  const uncertain = natureza === null && !RECEITA_KEYWORDS.test(desc) && !GASTO_KEYWORDS.test(desc);

  return {
    tipo,
    categoria: detectCategoria(desc, tipo),
    forma_pagamento: tipo === 'receita' ? '' : detectPagamento(desc),
    uncertain
  };
}

function looksLikeSkipRow(text) {
  return /(saldo anterior|saldo do dia|saldo final|saldo em|dispon[íi]vel|limite|total do per[íi]odo|posi[çc][ãa]o do dia|extrato de|resumo das movimenta)/i.test(text);
}

function rowToTransaction(cells) {
  const texts = cells.map((c) => (c instanceof Date ? cellToDate(c) : normalizeText(c)));
  const joined = texts.join(' | ');
  if (!joined) return null;
  if (looksLikeSkipRow(joined)) return null;

  const dateCellIndex = texts.findIndex((t) => t && /^\d{4}-\d{2}-\d{2}$/.test(t));
  const date = dateCellIndex > -1 ? texts[dateCellIndex] : findDateInText(joined);
  if (!date) return null;

  let moneyText = '';
  for (let i = texts.length - 1; i >= 0; i--) {
    if (i === dateCellIndex) continue;
    const tokens = collectMoneyTokens(texts[i]);
    if (tokens.length) {
      moneyText = texts[i];
      break;
    }
  }
  if (!moneyText) return null;

  const token = collectMoneyTokens(moneyText)[0];
  if (!token) return null;

  let natureza = null;
  if (token.negative) natureza = 'debito';
  const tipoCell = texts.find((t) => /^(d|c|dr|cr|debito|d[ée]bito|credito|cr[ée]dito)$/i.test(t));
  if (tipoCell) {
    natureza = tipoCell.trim().toLowerCase().startsWith('d') ? 'debito' : 'credito';
  }

  const descParts = texts.filter((t, idx) => idx !== dateCellIndex && t !== moneyText && !/^(d|c|dr|cr)$/i.test(t));
  let descricao = cleanDescription(descParts.join(' '));
  if (!descricao || descricao.length < 3) descricao = cleanDescription(joined.replace(moneyText, ' ')) || 'Lançamento importado';

  return { data: date, descricao, valor: token.value, natureza };
}

function lineToTransaction(line) {
  const text = normalizeText(line);
  if (!text || looksLikeSkipRow(text)) return null;

  const date = findDateInText(text);
  if (!date) return null;

  const moneyMatches = text.match(MONEY_TOKEN_RE) || [];
  if (!moneyMatches.length) return null;

  // Usa o último valor da linha: extratos colocam o valor da movimentação ao final.
  const token = parseMoneyToken(moneyMatches[moneyMatches.length - 1]);
  if (!token) return null;

  let natureza = null;
  if (token.negative) natureza = 'debito';
  const trailingDC = text.match(/\b([DC])\s*$/);
  if (trailingDC) natureza = trailingDC[1] === 'C' ? 'credito' : 'debito';
  if (/\bentrada\b|\bcr[ée]dito\b/i.test(text)) natureza = 'credito';
  if (/\bsa[íi]da\b|\bd[ée]bito\b/i.test(text)) natureza = 'debito';

  let descricao = cleanDescription(text);
  if (!descricao || descricao.length < 3) descricao = 'Lançamento importado';

  return { data: date, descricao, valor: token.value, natureza };
}

function extractFromRows(rows) {
  const out = [];
  for (const cells of rows) {
    if (!Array.isArray(cells) || !cells.length) continue;
    const tx = rowToTransaction(cells);
    if (tx) out.push(tx);
  }
  return out;
}

function extractFromLines(lines) {
  const out = [];
  for (const line of lines) {
    const tx = lineToTransaction(line);
    if (tx) out.push(tx);
  }
  return out;
}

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
      data: `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`,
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
    const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
    rows.push(...matrix);
  }
  return rows;
}

function looksLikeQif(text) {
  return /^\^\s*$/m.test(text) && /^D\d{1,2}[./-]/m.test(text);
}

function dedupeTransactions(txs) {
  const seen = new Set();
  const out = [];
  for (const tx of txs) {
    const key = `${tx.data}|${tx.valor.toFixed(2)}|${tx.descricao.toLowerCase().slice(0, 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tx);
  }
  return out;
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
    transactions = extractFromLines(lines);
    if (!transactions.length) warnings.push('Nenhuma transação reconhecida no PDF. Tente exportar o extrato em CSV/OFX ou cole o texto na área abaixo.');
  } else if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm' || ext === 'ods') {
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

  const rows = csvToRows(trimmed);
  let transactions = rows ? extractFromRows(rows) : [];
  if (!transactions.length) transactions = extractFromLines(trimmed.split(/\r?\n/));
  return { transactions: dedupeTransactions(transactions), warnings: [], fileName: 'Texto colado' };
}

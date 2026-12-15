export default async function handler(req, res) {
  const rawSymbols = String(req.query?.symbols || 'PETR4,VALE3,ITUB4,BBAS3,WEGE3,MXRF11,HGLG11,BOVA11,IVVB11,^BVSP');
  const symbols = rawSymbols
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 15);

  const normalizeYahooSymbol = (sym) => {
    if (sym.startsWith('^') || sym.includes('.')) return sym;
    return `${sym}.SA`;
  };

  try {
    const quotes = await Promise.all(
      symbols.map(async (sym) => {
        const yahooSym = normalizeYahooSymbol(sym);
        const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSym)}?interval=1d&range=5d`;
        const response = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        if (!response.ok) return null;

        const data = await response.json();
        const result = data?.chart?.result?.[0];
        const meta = result?.meta;
        if (!meta) return null;

        const price = Number(meta.regularMarketPrice ?? 0);
        const prevClose = Number(meta.chartPreviousClose ?? meta.previousClose ?? price);
        const change = prevClose > 0 ? price - prevClose : 0;
        const changePercent = Number(
          meta.regularMarketChangePercent ?? (prevClose > 0 ? (change / prevClose) * 100 : 0)
        );

        return {
          symbol: sym.replace('.SA', ''),
          name: meta.shortName || meta.longName || sym,
          currency: meta.currency || 'BRL',
          price,
          change,
          changePercent,
          high52: Number(meta.fiftyTwoWeekHigh ?? 0),
          low52: Number(meta.fiftyTwoWeekLow ?? 0),
          marketTime: meta.regularMarketTime || null
        };
      })
    );

    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
    return res.status(200).json({ results: quotes.filter(Boolean) });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Erro ao consultar cotações da B3' });
  }
}

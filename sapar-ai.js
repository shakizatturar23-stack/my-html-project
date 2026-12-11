// Vercel serverless function: /api/sapar-ai  (Google Gemini, бесплатный тариф)
// Сайт жібереді: { message, language, context }  -> күтеді: { reply }
// Кілт тек серверде: Environment Variable GEMINI_API_KEY

// Модельдер тізімі: біріншісі табылмаса (404) немесе лимит бітсе (429), келесісін байқайды
const MODELS = [
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash'
];

const ATTEMPT_TIMEOUT_MS = 8000;   // бір модельге күту уақыты
const TOTAL_BUDGET_MS = 16000;     // осыдан кейін жаңа модель байқамаймыз (сайт 30 с күтеді)

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function toSafeHtml(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br>');
}

async function askGemini(model, system, userText) {
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: userText }] }],
        generationConfig: { maxOutputTokens: 2000 }
      }),
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)
    }
  );
  const data = await r.json().catch(() => ({}));
  return { status: r.status, ok: r.ok, data };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { message, context } = req.body || {};
  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Empty message' });
  }
  const userText = message.trim().slice(0, 1000);

  let ctxText = '';
  if (context && typeof context === 'object') {
    ctxText =
      `\n\nПайдаланушының ағымдағы сапар жоспары: ` +
      `${String(context.originCity || '')} → ${String(context.destination || '')}, ` +
      `${Number(context.days) || ''} күн, ${Number(context.travelers) || ''} адам, ` +
      `бюджет деңгейі: ${String(context.budgetLevel || '')}, ` +
      `есептелген шығын: ${Number(context.estimatedTotalKzt) || ''} ₸.`;
  }

  const system =
    'Сен — Sapar AI Көмекшісі, Қазақстан табиғаты бойынша саяхат сайтының көмекшісісің. ' +
    'Пайдаланушы қандай тілде жазса, сол тілде жауап бер (әдетте қазақша). ' +
    'Кез келген сұраққа түсінікті және достық үнмен жауап бер; саяхат туралы сұрақтарда нақты кеңес бер. ' +
    'Жауапты қысқа ұста: 6–8 сөйлемнен аспасын. Тізім қажет болса, жолдың басына "•" қой. ' +
    'Қалың мәтін үшін **осылай** жаз. HTML немесе Markdown тақырыптарын қолданба. ' +
    'Нақты бағаны, ауа райын немесе жұмыс уақытын білмесең, болжам екенін ескерт.' +
    ctxText;

  try {
    const startedAt = Date.now();
    for (const model of MODELS) {
      if (Date.now() - startedAt > TOTAL_BUDGET_MS) break;

      let result;
      try {
        result = await askGemini(model, system, userText);
      } catch (err) {
        console.error(`Gemini timeout/network (${model}):`, String(err));
        continue; // таймаут немесе желі қатесі -> келесі модель
      }
      const { status, ok, data } = result;

      if (ok) {
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map(p => p.text || '').join('').trim();
        if (text) return res.status(200).json({ reply: toSafeHtml(text) });
        console.error(`Empty reply from ${model}:`, JSON.stringify(data));
        continue;
      }

      console.error(`Gemini error (${model}, ${status}):`, JSON.stringify(data));
      // 404 (модель жоқ), 429 (лимит), 500/503 (Google бос емес) -> келесі модель
      if (![400, 403, 404, 429, 500, 503].includes(status)) break;
    }
    return res.status(502).json({ error: 'AI service error' });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Server error' });
  }
}

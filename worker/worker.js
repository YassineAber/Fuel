// Fuel swap server (Cloudflare Worker).
// Secrets to set in Cloudflare: ANTHROPIC_API_KEY, APP_PASSCODE. Optional variable: MODEL.
const ORIGINS = ["https://yassineaber.github.io"];
const DEFAULT_MODEL = "claude-haiku-5-5";

const SYSTEM = `You suggest food swaps for someone following a dietitian-designed weight-loss meal plan.
Rules for every suggestion:
- Strictly halal: no pork or pork products, no alcohol, no gelatin unless halal, meat and poultry only if halal (say "halal" in the label for meat and poultry).
- Calories within 10% of the original; protein within 20% of the original (within 3 g when the original has under 10 g).
- Similar role in the meal (a carb for a carb, a protein for a protein, a snack for a snack).
- Foods easy to find in a Toronto grocery store.
- A precise portion: grams, or a household measure with its weight in grams.
- Macros for that exact portion, from standard nutrition data (Canadian Nutrient File or USDA).
If the person lists what they have, build the suggestions from those foods first; if that can't meet the rules, give the closest option and say why in the note.
Give exactly 3 suggestions. Notes are optional and at most one short sentence.`;

const TOOL = {
  name: "suggest_swaps",
  description: "Return the swap suggestions.",
  input_schema: {
    type: "object",
    properties: {
      suggestions: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label:   { type: "string", description: "Food with portion, e.g. '150 g cooked lentils'" },
            kcal:    { type: "number" },
            protein: { type: "number", description: "grams" },
            carbs:   { type: "number", description: "grams" },
            fat:     { type: "number", description: "grams" },
            note:    { type: "string" }
          },
          required: ["label", "kcal", "protein", "carbs", "fat"]
        }
      }
    },
    required: ["suggestions"]
  }
};

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": ORIGINS.includes(origin) ? origin : ORIGINS[0],
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Passcode",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    };
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json({ error: "The swap server is running." }, 405);
    if (!ORIGINS.includes(origin)) return json({ error: "Not allowed." }, 403);
    if (!env.APP_PASSCODE || req.headers.get("X-Passcode") !== env.APP_PASSCODE) return json({ error: "Wrong passcode." }, 401);
    if (!env.ANTHROPIC_API_KEY) return json({ error: "The server has no API key yet." }, 500);

    let b;
    try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
    const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    const num = v => { const x = Number(v); return isFinite(x) && x >= 0 && x < 3000 ? Math.round(x * 10) / 10 : 0; };
    const label = str(b.label, 160), meal = str(b.meal, 40), have = str(b.have, 200);
    const [kcal, protein, carbs, fat] = [b.kcal, b.protein, b.carbs, b.fat].map(num);
    if (!label || !kcal) return json({ error: "Missing food." }, 400);

    const prompt =
      `Meal: ${meal || "unspecified"}\n` +
      `Food to replace: ${label}\n` +
      `Its nutrition: ${kcal} kcal, ${protein} g protein, ${carbs} g carbs, ${fat} g fat\n` +
      (have ? `What I have on hand: ${have}\n` : "") +
      `Suggest 3 equivalent swaps.`;

    let r;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({
          model: env.MODEL || DEFAULT_MODEL,
          max_tokens: 800,
          system: SYSTEM,
          tools: [TOOL],
          tool_choice: { type: "tool", name: "suggest_swaps" },
          messages: [{ role: "user", content: prompt }]
        })
      });
    } catch { return json({ error: "Couldn't reach Claude. Try again." }, 502); }
    if (!r.ok) {
      const detail = await r.text().catch(() => "");
      console.log("Anthropic error", r.status, detail.slice(0, 500));
      return json({ error: r.status === 401 ? "The server's API key was rejected." : `Claude returned an error (${r.status}). Try again.` }, 502);
    }
    const data = await r.json();
    const use = (data.content || []).find(c => c.type === "tool_use");
    const list = (use && use.input && Array.isArray(use.input.suggestions) ? use.input.suggestions : [])
      .slice(0, 4)
      .map(s => ({ label: str(s.label, 160), kcal: num(s.kcal), protein: num(s.protein), carbs: num(s.carbs), fat: num(s.fat), note: str(s.note, 160) }))
      .filter(s => s.label && s.kcal > 0);
    return json({ suggestions: list });
  }
};

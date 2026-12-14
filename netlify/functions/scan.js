// Netlify Serverless Function: /.netlify/functions/scan
// Upgraded v2 Engine: Gemini 4 Hydrogen (HD Vision + Thinking) + Auto-Fallback Cascade

const DAILY_IP_LIMIT = 20; // Max API scans per IP per 24h window
const WINDOW_MS = 24 * 60 * 60 * 1000;
const ipUsageMap = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const record = ipUsageMap.get(ip);

  if (!record || now > record.resetAt) {
    ipUsageMap.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return { allowed: true, remaining: DAILY_IP_LIMIT - 1 };
  }

  if (record.count >= DAILY_IP_LIMIT) {
    return { allowed: false, remaining: 0, resetAt: record.resetAt };
  }

  record.count += 1;
  ipUsageMap.set(ip, record);
  return { allowed: true, remaining: DAILY_IP_LIMIT - record.count };
}

async function callGeminiModel({ apiKey, model, prompt, imageBase64, mimeType, deepScan, useAdvancedConfig }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

  const generationConfig = {
    responseMimeType: "application/json",
  };

  if (useAdvancedConfig) {
    generationConfig.mediaResolution = "MEDIA_RESOLUTION_HIGH";
    if (model.startsWith("gemini-4")) {
      generationConfig.thinkingConfig = {
        thinkingLevel: deepScan ? "MEDIUM" : "LOW",
      };
    } else if (model.startsWith("gemini-3")) {
      generationConfig.thinkingConfig = {
        thinkingLevel: "LOW",
      };
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8500);

  try {
    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType,
                  data: imageBase64,
                },
              },
            ],
          },
        ],
        generationConfig,
      }),
    });

    const textBody = await res.text();
    let jsonBody = null;
    try {
      jsonBody = JSON.parse(textBody);
    } catch (_) {}

    return { ok: res.ok, status: res.status, data: jsonBody, rawError: textBody };
  } catch (err) {
    return { ok: false, status: 504, data: null, rawError: err.message };
  } finally {
    clearTimeout(timeout);
  }
}

exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Server missing GEMINI_API_KEY environment variable." }),
    };
  }

  const clientIp =
    event.headers["x-nf-client-connection-ip"] ||
    (event.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    "unknown";

  const rate = checkRateLimit(clientIp);
  if (!rate.allowed) {
    return {
      statusCode: 429,
      headers,
      body: JSON.stringify({
        error: "Daily server scan limit reached for your network. Try again tomorrow or join Pro!",
        quotaExceeded: true,
      }),
    };
  }

  try {
    const {
      imageBase64,
      mimeType = "image/jpeg",
      mode = "coach",
      contextHint = "",
      deepScan = true,
    } = JSON.parse(event.body || "{}");

    if (!imageBase64) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "No meal image provided." }) };
    }

    const toneInstruction =
      mode === "roast"
        ? `Write "headline" and "verdict" in hilarious, savage-yet-friendly HINGLISH (Roman Hindi + English mix, like a witty Delhi gym bro roasting a friend's meal). Keep it punchy and Reels-worthy.`
        : `Write "headline" and "verdict" as an elite, sharp sports nutritionist in clear, motivating English with practical portion & macro insight.`;

    const hintLine = contextHint.trim()
      ? `User hint about this meal (trust this for ambiguous/blurry items): "${contextHint.trim().slice(0, 140)}"`
      : "No extra user hint provided.";

    const prompt = `You are ThaliScore AI Ultra — a world-class forensic food vision engine and certified nutritionist capable of recognizing EVERY type of food worldwide (North/South/East/West Indian home meals, street food, regional curries, breads, rice dishes, Italian, Chinese, Japanese, Mexican, Continental, fast food, bakery items, fruits, drinks, shakes, packaged snacks, gym meals, and mixed or half-eaten plates).

FORENSIC LOW-QUALITY PHOTO PROTOCOL:
- Even if the photo is blurry, dark, noisy, low-resolution, angled, cropped, or partially eaten, DO NOT give up or hallucinate random items.
- Use visual forensic cues: color/gloss (oil/ghee sheen vs dry roasted), texture (dal vs gravy vs curd vs chutney), vessel/container scale (katori, steel thali, paper plate, burger wrapper, bowl, mug), and culinary co-occurrence (e.g., sambar + coconut chutney beside a crispy disc).
- Inspect EVERY corner of the plate, side bowls, dips, drinks, toppings, and hidden oils/butter/cheese/sugar.
- For each detected item, assign realistic portion weight/count, calories, protein, and a confidence level ("high", "medium", or "low" if obscured/blurry).
- Only set "isFood": false if the image clearly contains ZERO food or drinks.

${hintLine}
${toneInstruction}

Return ONLY valid JSON matching this exact schema:
{
  "isFood": true,
  "cuisine": "e.g. North Indian / South Indian / Italian / Fast Food / Street Food / Gym Meal",
  "photoQuality": "Clear | Low-Light | Blurry-Recovered",
  "mealName": "Catchy specific meal name (max 32 chars)",
  "score": 78,
  "grade": "B+",
  "headline": "Short 5-9 word punchy hook",
  "verdict": "2-3 sentence sharp nutrition breakdown or Hinglish roast referencing specific visible items",
  "macros": {
    "calories": 640,
    "protein": 24,
    "carbs": 74,
    "fat": 25,
    "fiber": 9
  },
  "items": [
    {
      "name": "Specific dish/item name",
      "portion": "e.g. 2 medium rotis / 1 katori (~150g)",
      "calories": 210,
      "protein": 6,
      "confidence": "high"
    }
  ],
  "hiddenCalories": [
    "Hidden calorie source spotted (e.g. ~1.5 tbsp oil/tadka sheen on gravy: ~180 kcal)",
    "Another hidden factor or 'None — very clean preparation!'"
  ],
  "swaps": [
    "Specific upgrade swap #1 tailored to this exact meal",
    "Specific upgrade swap #2",
    "Specific upgrade swap #3"
  ]
}

Make sure the sum of item calories approximately matches macros.calories.
Scoring scale: 85-100 (S/A: high protein, whole foods, controlled oil/sugar), 65-84 (B: solid meal, minor macro tweak needed), 40-64 (C: heavy refined carbs/oil/fat), 0-39 (D: deep-fried/ultra-processed/sugar bomb).`;

    // Model Cascade: Optional Env Override -> Gemini 4 Hydrogen (Free) -> Gemini 3.8 Flash (Free) -> Gemini 3.6 Flash
    const modelQueue = [
      process.env.GEMINI_MODEL,
      "gemini-4-hydrogen",
      "gemini-3.8-flash",
      "gemini-3.6-flash",
    ].filter((m, idx, arr) => Boolean(m) && arr.indexOf(m) === idx);

    let finalResponse = null;
    let modelUsed = null;
    let hitRateLimit = false;
    let lastErrorDetail = "";

    for (const model of modelQueue) {
      let attempt = await callGeminiModel({
        apiKey,
        model,
        prompt,
        imageBase64,
        mimeType,
        deepScan,
        useAdvancedConfig: true,
      });

      // If strict config rejected with 400, retry same model with clean JSON-only config
      if (!attempt.ok && attempt.status === 400) {
        attempt = await callGeminiModel({
          apiKey,
          model,
          prompt,
          imageBase64,
          mimeType,
          deepScan: false,
          useAdvancedConfig: false,
        });
      }

      if (attempt.ok && attempt.data) {
        finalResponse = attempt.data;
        modelUsed = model;
        break;
      }

      if (attempt.status === 429) hitRateLimit = true;
      lastErrorDetail = `${model} (${attempt.status}): ${(attempt.rawError || "").slice(0, 180)}`;
      console.warn("Model attempt failed, trying fallback:", lastErrorDetail);
    }

    if (!finalResponse) {
      return {
        statusCode: hitRateLimit ? 429 : 502,
        headers,
        body: JSON.stringify({
          error: hitRateLimit
            ? "AI servers are busy (API quota hit). Try a Sample Plate or retry in 30 seconds!"
            : "Could not analyze image right now. Please try again.",
          quotaExceeded: hitRateLimit,
        }),
      };
    }

    // Safely extract non-thought text parts (important for Gemini 4 reasoning models)
    const parts = finalResponse?.candidates?.[0]?.content?.parts || [];
    const rawText = parts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();

    if (!rawText) {
      throw new Error("Empty model output");
    }

    const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
    const parsed = JSON.parse(cleaned);

    const friendlyModelName = modelUsed
      .replace("gemini-4-carbon", "Gemini 4 Carbon")
      .replace("gemini-4-neon", "Gemini 4 Neon")
      .replace("gemini-4-hydrogen", "Gemini 4 Hydrogen")
      .replace("gemini-3.8-flash", "Gemini 3.8 Flash")
      .replace("gemini-3.6-flash", "Gemini 3.6 Flash");

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ...parsed,
        modelUsed: friendlyModelName,
        serverRemaining: rate.remaining,
      }),
    };
  } catch (err) {
    console.error("Scan function error:", err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Something went wrong analyzing your meal. Please retry!" }),
    };
  }
};

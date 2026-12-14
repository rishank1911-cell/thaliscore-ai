// Netlify Serverless Function: /.netlify/functions/scan
// Uses Node 18+ built-in fetch (no package.json dependencies needed)

const DAILY_IP_LIMIT = 15; // Max API scans per IP per 24h window
const WINDOW_MS = 24 * 60 * 60 * 1000;

// In-memory IP tracker (persists across warm function invocations)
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
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method Not Allowed" }),
    };
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({
        error: "Server missing GEMINI_API_KEY environment variable.",
      }),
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
    const { imageBase64, mimeType = "image/jpeg", mode = "coach" } = JSON.parse(
      event.body || "{}"
    );

    if (!imageBase64) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "No meal image provided." }),
      };
    }

    const toneInstruction =
      mode === "roast"
        ? `Write "headline" and "verdict" in funny, witty, savage-yet-friendly HINGLISH (Roman Hindi + English mix, like a Delhi gym bro roasting a friend's diet). Keep it punchy and Reels-worthy.`
        : `Write "headline" and "verdict" as an encouraging, sharp Indian nutrition coach in clear English with relatable Indian food context.`;

    const prompt = `You are ThaliScore AI, an expert Indian nutritionist and vision scanner.
Analyze the food in this image carefully (recognize Indian dishes, rotis, rice, dal, sabzi, paneer, street food, hidden ghee/oil/butter, portion sizes).
If the image is NOT food, set "isFood" to false and explain briefly in "verdict".

${toneInstruction}

Return ONLY valid JSON matching this exact schema:
{
  "isFood": true,
  "mealName": "Short catchy Indian meal name (e.g., Ghar Ki Dal-Roti Thali)",
  "score": 78,
  "grade": "B+",
  "headline": "Short 5-8 word punchy title",
  "verdict": "2-sentence nutrition breakdown or Hinglish roast",
  "macros": {
    "calories": 620,
    "protein": 22,
    "carbs": 78,
    "fat": 21,
    "fiber": 9
  },
  "items": ["Item 1 (est. portion)", "Item 2 (est. portion)"],
  "swaps": [
    "Actionable desi upgrade #1",
    "Actionable desi upgrade #2",
    "Actionable desi upgrade #3"
  ]
}
Scoring guide: 85-100 (S/A: high protein, balanced fiber, low oil), 65-84 (B: decent home meal, needs protein/fiber tweak), 40-64 (C: carb/oil heavy), 0-39 (D: deep-fried/sugar bomb).`;

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

    const response = await fetch(geminiUrl, {
      method: "POST",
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
        generationConfig: {
          temperature: 0.5,
          responseMimeType: "application/json",
        },
      }),
    });

    if (response.status === 429) {
      return {
        statusCode: 429,
        headers,
        body: JSON.stringify({
          error: "AI servers are busy right now (API quota hit). Try a Sample Plate or retry in a minute!",
          quotaExceeded: true,
        }),
      };
    }

    if (!response.ok) {
      const errText = await response.text();
      console.error("Gemini API Error:", errText);
      return {
        statusCode: 502,
        headers,
        body: JSON.stringify({ error: "Failed to analyze meal. Please try again." }),
      };
    }

    const data = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!rawText) {
      throw new Error("Empty response from Gemini");
    }

    const cleaned = rawText.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(cleaned);

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        ...parsed,
        serverRemaining: rate.remaining,
      }),
    };
  } catch (err) {
    console.error("Scan function error:", err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Something went wrong analyzing your thali." }),
    };
  }
};

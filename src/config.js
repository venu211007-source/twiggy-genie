// All settings come from environment variables so nothing secret lives in the code.
const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  llm: {
    baseUrl: (process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/').replace(/\/?$/, '/'),
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || 'gemini-3.5-flash-lite',
    // Tried in order when the main model is out of quota or not available. Free tiers count quota per model.
    fallbackModels: (process.env.LLM_FALLBACK_MODELS ?? 'gemini-3-flash-lite,gemini-2.5-flash-lite,gemini-3-flash')
      .split(',').map((m) => m.trim()).filter(Boolean),
    priceInputPerM: num(process.env.LLM_PRICE_INPUT_PER_M, 0.3),
    priceOutputPerM: num(process.env.LLM_PRICE_OUTPUT_PER_M, 2.5),
  },
  simTimeScale: num(process.env.SIM_TIME_SCALE, 0.1),
  // Business rules. Kept here so they are easy to find and explain.
  rules: {
    highValueThreshold: 2000, // rupees: above this the user must confirm a second time
    confirmationTtlMs: 10 * 60 * 1000, // preview_order confirmation ids expire after 10 minutes
    deliveryFee: num(process.env.DELIVERY_FEE, 0), // rupees; 0 = free delivery, so a "under ₹300" limit means ₹300 of food
    riderSpeedKmh: 25, // average rider speed in city traffic
    pickupBufferMin: 3, // minutes to hand the food to the rider
  },
};

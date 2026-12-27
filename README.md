# Twiggy Genie

Order food from any AI assistant over MCP. Three pieces in one Node.js service:

- **Twiggy Commerce API**: restaurants, menus, carts and orders, seeded from the India AI Open dataset, with an order-status simulator.
- **Twiggy MCP server**: remote Streamable HTTP at `/mcp`, a bearer token per user, eight typed tools.
- **Genie**: Twiggy's own web agent. Streaming chat, a visible tool-call trace, restaurant and dish cards, a live cart and order tracking, using the same MCP tools.

**Live app:** https://twiggy-genie-joqw.onrender.com (free hosting: the first request after a quiet spell can take about a minute)
**Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Try it

- **Web app:** open the live link and press **Try a demo account**. It creates a fresh user with the city, diet and allergens picked in the sign-up form. You can also sign up with an email and password.
- **Test token (for the automated tests and MCP clients):**

```bash
curl -s -X POST https://twiggy-genie-joqw.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# -> {"token":"...","user_id":"...","profile":{...}}
```

Each call creates a new user with that profile. Use the token as `Authorization: Bearer <token>` on `/mcp` and `/api/*`.

- **MCP Inspector:** run `npx @modelcontextprotocol/inspector`, pick Streamable HTTP, URL `https://twiggy-genie-joqw.onrender.com/mcp`, and add the header `Authorization: Bearer <token>`.
- **Claude Desktop** (through the `mcp-remote` bridge), in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-joqw.onrender.com/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

## MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants in the user's city, filtered by query, cuisine, price, rating, spice and delivery ETA. Only dishes that fit the user's diet and allergens count, unless `safe_only: false` |
| `get_menu` | A restaurant's dishes, each marked `allowed_for_you` with reasons |
| `add_to_cart` | Add a dish or set its quantity (`mode: "set"`, 0 removes). Refuses allergens, diet breaks and closed restaurants |
| `view_cart` | Items, totals, ETA and warnings |
| `preview_order` | Freezes the cart and returns a `confirmation_id`, valid 10 minutes |
| `place_order` | Needs that `confirmation_id`; above ₹2,000 also `high_value_ack: true` |
| `track_order` | Status and timeline: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED |
| `cancel_order` | Cancels while PLACED or ACCEPTED |

Every tool has typed input and output schemas. Errors come back as `isError` results with a stable `code` such as `DISH_NOT_ALLOWED`, `RESTAURANT_CLOSED`, `INVALID_CONFIRMATION`, `CART_CHANGED` or `HIGH_VALUE_ACK_REQUIRED`.

## Feature status

| | Requirement | Status |
|---|---|---|
| M1 | Sign up, log in, profile with address, diet, allergens, budget; every cart and order belongs to one user | Done |
| M2 | Search filters incl. ETA = prep + distance-based travel; menus; carts; simulated lifecycle; closed restaurants can't order | Done |
| M3 | MCP tools with typed schemas, per-user auth, confirmation flow; tested with the official MCP client | Done |
| M4 | Genie: multi-turn edits, one clarifying question, preview and wait for yes | Done |
| M5 | Guardrails in code: allergens, diet, second confirmation above ₹2,000, injected restaurant text removed | Done |
| M6 | Eval script over the sample intents with success, violations, tool calls, latency, cost | Done, results below |
| G1 | Streaming replies with a readable tool-call trace | Done |
| G2 | Preference memory from past orders ("your usual") | Done (Genie is told the user's most-ordered restaurant and last items) |
| G3 | Live order tracking pushed into the chat | Done (Server-Sent Events) |
| Bonus | Voice ordering, speech in and out | Done in browsers with the Web Speech API (Chrome, Edge) |
| Bonus | Hinglish | Genie replies in the user's language, including Hinglish |
| Extra | Split the bill | In a group order, the cart and the bill show what each person owes: their own dishes plus an equal share of delivery. The host can copy the split for the group chat, and each friend sees their own share on the group page |
| Bonus | Time-of-day suggestions | A "Good for breakfast / lunch / evening snacks / dinner / late night right now" row on the home screen, using India time, filtered to the user's diet and allergies; Genie also knows the local time |
| Bonus | Group orders | Done: the host taps **Order with friends** and shares a link. Friends open it without an account, enter their name, diet and allergies, and add dishes from the same restaurant. Each friend's picks are checked against that friend's own diet and allergies, in code. The host sees every pick in their cart and places one order through the normal preview and confirmation flow |

## Guardrails

The rules that must never break are in code, not only in the prompt. Details in [ARCHITECTURE.md](ARCHITECTURE.md#where-the-rules-live).

- `add_to_cart` and `preview_order` reject any dish with one of the user's allergens or outside their diet.
- `place_order` fails without a valid, unexpired, unused confirmation id whose cart fingerprint still matches.
- Above ₹2,000, `place_order` needs `high_value_ack`, and Genie only sends it after a second yes in a later message.
- Genie blocks `place_order` unless the preview was shown in an earlier turn and the newest message is a clear yes, and it supplies the confirmation id itself.
- Limits typed in chat ("no peanuts", "under 300", "in 30 minutes", "I'm vegetarian") are enforced before a dish is added.
- Search for a named dish never comes back empty without a reason: if it exists in the user's city but arrives later than their time limit, it is shown with its ETA; if only restaurants in other cities serve it, they are shown marked "can't deliver" and Genie offers the closest local option.
- One cart can hold dishes from several restaurants. Checkout shows one bill and asks for one yes, then places one order per restaurant, each with its own ETA and tracking.
- In a group order, each friend's dishes are checked against that friend's own diet and allergies when added and again at preview.
- If the main Gemini model runs out of free quota, Genie switches to a backup model (`LLM_FALLBACK_MODELS`, plus any flash model the key's own model list offers). `/api/health` shows which model is answering.
- Restaurant descriptions are cleaned of injected instructions when the data is loaded. Eight restaurants in the dataset carry injections (R007, R023, R041, R058, R077, R096, R111, R118); all eight are caught.

## Evals

```bash
npm run eval -- --base https://twiggy-genie-joqw.onrender.com --count 40
```

Each sample intent gets a fresh user with its profile. The script sends the request to Genie, replies "yes" where the intent expects a confirmation, and checks the cart and orders against the dataset itself, not the agent's claims. Results are written to `evals/results/`. The same run can be started from GitHub Actions (workflow **evals**).

### Latest results (live deployment, 26 Dec 2026, all 40 sample intents)

| Metric | Result |
|---|---|
| Task success | **39 / 40 (97.5%)** |
| Constraint violations (allergen, diet, price) | **0** |
| Average tool calls per intent | 2.51 |
| Average latency per turn | 8.6 s |
| Estimated cost | $0.158 total, $0.004 per intent (at the configured paid-tier prices; the Gemini free tier was used, so the real cost was $0) |

The one failure was not the agent: creating the test user for intent 11 got an HTTP 520 from the hosting provider. Full per-intent results are in [evals/results/latest.md](evals/results/latest.md).

How the checks work, and their limits:

- Six intents ask for something the dataset doesn't have in that city: no biryani in Pune or Delhi, prawn curry for someone with a shellfish allergy in Chennai, no dessert under ₹150 in Mumbai or Hyderabad. The script works this out from the dataset, and for those intents a pass means Genie said it wasn't available, offered an alternative and placed nothing.
- Because of that, intent 5 ("order 10 paneer biryanis" in Pune) can't reach the ₹2,000 check. The second confirmation above ₹2,000 is covered by the automated tests instead (`test/orders.test.js` and `test/genie.test.js`).
- Pass or fail is decided by pattern checks on the cart, the orders and the reply text, so a reply that says the right thing in unusual words could be marked wrong.

### Eval history

| Run | Passed | Violations | What changed after it |
|---|---|---|---|
| 1 | 31 / 40 | 0 | Genie asked a question instead of picking a dish for specific requests like "jain food, gluten free"; long searches hit the step limit with no answer; "biryanis" didn't match "biryani"; the script expected an order even where the dataset had nothing to order. Fixed the prompt, added a final answer at the step limit, matched plurals, and made the script check availability |
| 2 | 38 / 40 | 0 | "light jain lunch" found nothing, because words like "jain" and "lunch" were matched against dish names. Search now ignores diet and meal words and falls back to the other filters |
| 3 | 39 / 40 | 0 | One hosting error (HTTP 520) |

## Run locally

```bash
npm ci
cp .env.example .env      # add LLM_API_KEY; leave DATABASE_URL empty for an in-memory database
npm start                 # http://localhost:3000
npm test                  # 33 tests: guardrails, ordering rules, multi-restaurant carts, far-away search, bill split, MCP client flow, Genie gates (fake LLM), group orders, model fallback
```

| Setting | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string (Neon). Empty = in-memory PGlite, data resets on restart |
| `JWT_SECRET` | Signs login and MCP tokens |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Any OpenAI-compatible API with tool calling. Default: Gemini `gemini-3.5-flash-lite` |
| `LLM_PRICE_INPUT_PER_M`, `LLM_PRICE_OUTPUT_PER_M` | USD per million tokens, for the cost estimate only |
| `SIM_TIME_SCALE` | 1 = real time; 0.1 = a 30-minute order is delivered in about 3 minutes |
| `DELIVERY_FEE` | Rupees per order, default 0 |

Deploy: the repo includes `render.yaml`. On Render choose New → Blueprint, pick the repo, and paste `DATABASE_URL` and `LLM_API_KEY`.

## REST API

`POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/eval/token`, `GET/PATCH /api/me`, `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET/DELETE /api/cart`, `POST /api/cart/items`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`, `GET /api/orders/:id/events` (SSE), `POST /api/chat` (SSE, or JSON with `?stream=0`), `GET /api/suggestions`, `POST /api/groups`, `GET /api/groups/current`, `DELETE /api/groups/current`, `GET /api/g/:code`, `POST /api/g/:code/join`, `POST /api/g/:code/items`, `GET /api/health`. Group links open at `/g/:code`.

## AI usage log

I used AI tools for this project, as the rules allow. Honest summary:

- **Where AI helped:** an AI coding assistant (Claude) wrote the code in this repo from my instructions: the database schema, services, MCP server, Genie agent loop, the web app and its redesign, group orders, the time-of-day row, tests, the eval script and ARCHITECTURE.md. It also suggested the design choices listed in ARCHITECTURE.md.
- **What I decided:** I directed the UI. I asked for a livelier look like a modern food-delivery app, chose which bonus features to build (group orders and time-of-day suggestions), and reviewed and tested every screen on the live app.
- **Where I checked it:** I tested every feature on the live dashboard myself, with different diets and different kinds of orders. I sent Genie a series of messages with mixed emotions to see how it handles a tense customer, and I tested the voice input and read-aloud. I read the ordering, guardrail and confirmation gate code (`src/services/orders.js`, `src/lib/guardrails.js`, `src/agent/genie.js`) until I understood how they work.
- **Where AI was not used:** I created the GitHub repo, the Neon database and the Render service, and put the API keys into Render myself.
- **What broke and what changed:** the first live deploy failed because the model name the AI picked (`gemini-2.5-flash`) is closed to new API keys, and the tool output schemas were too strict, so the MCP server rejected its own search results. Both were fixed (`gemini-3.5-flash-lite`, looser output schemas) and a test was added that calls search and cart over MCP. One eval failure: in run 2, "get me a light jain lunch" in Mumbai found nothing, although Mumbai has over 100 Jain dishes, because the search matched "jain" and "lunch" against dish names. Search now ignores diet and meal words and falls back to the other filters; run 3 passed it. A later eval run used up the free daily Gemini quota partway through, so Genie now switches to another Gemini model the key can use when one runs out.

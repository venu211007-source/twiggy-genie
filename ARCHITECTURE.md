# Twiggy Genie: architecture

## Diagram

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app<br/>public/]
    X[External MCP client<br/>Claude Desktop, Cursor, MCP Inspector]
    T[Graders' tests]
  end
  subgraph Server["One Node.js service (Express) on Render"]
    API[REST API<br/>/api/*]
    MCP[MCP server<br/>POST /mcp, Streamable HTTP]
    G[Genie agent loop<br/>src/agent/genie.js]
    TOOLS[8 tools<br/>src/mcp/tools.js]
    SVC[Services<br/>auth, catalogue, cart, orders]
    GR[Guardrails<br/>diet, allergens, closed, ₹2,000,<br/>confirmation id]
  end
  DB[(Postgres on Neon)]
  LLM[LLM with tool calling<br/>Gemini via OpenAI-compatible API]

  W -- chat over SSE --> API --> G
  G -- in-process MCP client --> MCP
  X -- bearer token --> MCP
  T -- POST /api/eval/token --> API
  T -- bearer token --> MCP
  MCP --> TOOLS --> SVC --> GR
  SVC --> DB
  G <-- streaming --> LLM
```

Everything runs in one process: the REST API, the MCP endpoint, the Genie agent and the static web page. Genie does not call the services directly. It connects to the same MCP server that Claude Desktop or the graders use, through the SDK's in-memory transport, so Genie and external assistants go through exactly the same tools and the same checks.

## Request flow for one Genie message

1. The browser sends `POST /api/chat` with the bearer token. The reply streams back as Server-Sent Events: text tokens, each tool call and its result, cart updates and order updates.
2. Genie loads the conversation (messages and state) from the `conversations` table and reads limits typed in the message, such as "no peanuts", "under 300" or "in 30 minutes" (`src/agent/constraints.js`).
3. It builds an MCP server bound to the user, with the profile tightened by those limits, and lists its tools for the model.
4. The model is called with streaming. If it asks for tools, each call passes through Genie's gates first (below), then goes to the MCP server. Results go back to the model. This repeats up to 8 steps.
5. The conversation and its state are saved, and a `done` event reports tool calls, latency and estimated cost.

## Where the rules live

| Rule | Enforced in | How |
|---|---|---|
| Never add a dish with the user's allergen | `src/lib/guardrails.js`, called by `add_to_cart` and again by `preview_order` | Checks the dataset's allergen tags plus name hints (prawn, egg, cashew...) and treats every `egg` dish as containing egg |
| Never break the diet | same | veg, jain (veg and `jain_friendly`), eggetarian (veg or egg), nonveg |
| Closed restaurants can't take orders | `add_to_cart`, `preview_order`, `place_order` | Uses the dataset's `is_open` |
| `place_order` needs a valid confirmation id | `src/services/orders.js` | The id must belong to the user, be unused, be under 10 minutes old, and match a SHA-256 fingerprint of the exact cart and total. Using it is an atomic `UPDATE ... WHERE used_at IS NULL`, so a double submit fails |
| Ask again above ₹2,000 | `place_order` needs `high_value_ack: true`; Genie only sends it after a second yes in a later message | Both layers |
| Genie waits for a yes | `src/agent/genie.js` | `place_order` is blocked unless the preview came in an earlier turn and the newest message is a clear yes. Genie, not the model, supplies the confirmation id |
| Limits typed in chat | `src/agent/genie.js` and `constraints.js` | Stated allergens and diet tighten the profile for the conversation; price and time limits are checked before `add_to_cart` |
| Ignore instructions hidden in restaurant data | `src/lib/sanitize.js` at seed time, plus the prompt | Sentences that read as instructions are removed from descriptions before any client or model sees them. Even if one got through, it could not place an order, because ordering rules are in code |

### Why the confirmation id lives in code

A prompt is a request, not a guarantee. If the model is confused, jailbroken by injected menu text, or a different MCP client skips the preview, a prompt rule fails silently. The confirmation id turns "the user saw this exact cart" into data the server can check. `place_order` cannot succeed without it, for every client.

### How Genie decides to ask or act

The prompt tells the model to act when the request names enough to search (a dish, cuisine, price, time or diet) and to ask one question when it is too vague ("something nice") or refers to something not in the conversation ("make it two" with an empty cart). Anything that spends money is never left to that judgement: the preview and the yes are enforced by the gates above.

## Data model

```
users(id, email, password_hash, name, address, city, lat, lng, diet, allergens jsonb, budget)
restaurants(id R001.., name, city, cuisine, description, safe_description, injection_flag, lat, lng, rating, open_hours, is_open, price_band)
dishes(id D0001.., restaurant_id → restaurants, name, veg_type, jain_friendly, spice_level, allergens jsonb, price, prep_minutes, rating)
cart_items(user_id → users, dish_id → dishes, quantity)                 primary key (user_id, dish_id)
confirmations(id, user_id → users, restaurant_id, cart_hash, total, address, expires_at, used_at)
orders(id, user_id → users, restaurant_id, confirmation_id unique → confirmations, items jsonb, subtotal, delivery_fee, total, address, prep_minutes, eta_minutes, placed_at, cancelled_at)
conversations(id, user_id → users, messages jsonb, state jsonb)
groups(code, host_id → users, restaurant_id → restaurants, status open|closed|ordered, expires_at)
group_members(id, code → groups, name, diet, allergens jsonb, secret_hash)
group_items(id, code → groups, member_id → group_members, dish_id → dishes, quantity)
```

Every cart line, confirmation, order and conversation has a `user_id`, and every query filters on it. The MCP server is created per request for the token's user, so a tool has no way to reach another user's data.

## Group orders (bonus)

The host starts a group for the restaurant in their cart and shares `/g/<code>`. Friends need no account: joining stores their name, diet and allergies and gives their browser a random secret (only its SHA-256 hash is stored). Each dish a friend adds is checked against that friend's own profile, must come from the group's restaurant, and is limited in number. The friends' dishes appear in the host's `view_cart` with `added_by`, so Genie and external MCP clients see them too. `preview_order` re-checks every friend's dish against that friend's profile and fingerprints all lines into the confirmation id, so the usual rule holds: one preview, one yes, one order. Placing the order clears the friends' dishes and closes the group. A group link expires after 6 hours.

## Time-of-day suggestions (bonus)

`GET /api/suggestions` picks the meal for the current hour in India (breakfast, lunch, evening snacks, dinner, late night), looks at open restaurants of fitting cuisines in the user's city, keeps only dishes allowed for the user, and returns the best-rated one per restaurant. The web app shows them as a row of cards with Add buttons.

## Delivery ETA and the order simulator

- ETA = dish prep time + 3 minutes pickup + haversine distance from the restaurant to the user at 25 km/h. The user is placed at their city centre unless their profile has coordinates. For a cart, the slowest dish's prep time is used.
- Order status is not advanced by a background job. It is worked out from how long ago the order was placed: ACCEPTED after 1 minute, PREPARING after 2, OUT_FOR_DELIVERY after the prep time, DELIVERED at the ETA. `SIM_TIME_SCALE=0.1` makes a 30-minute order finish in about 3 minutes for demos. Because status is derived, it survives restarts and needs no timers. Cancelling is allowed while PLACED or ACCEPTED.
- Live tracking in the web app uses Server-Sent Events from `/api/orders/:id/events`; each status change is posted into the chat.

## Trade-offs

- **Stateless MCP transport.** Each `POST /mcp` carries its bearer token and is handled alone. It fits free hosting with no sticky sessions and keeps auth simple. The cost is no server-initiated notifications over MCP, which these tools don't need.
- **Catalogue in memory.** The 120 restaurants and 3,000 dishes never change at runtime, so they are loaded once and searched in JavaScript. Search is fast and easy to read; it would not scale to a real catalogue, where Postgres full-text search or a search index would replace it.
- **`is_open` decides closed, not `open_hours`.** The dataset README says `is_open: false` must not take orders. Hours are shown but not enforced, so automated tests behave the same at any time of day.
- **Free delivery by default.** With a delivery fee, a request like "under ₹300" would quietly mean "under ₹270 of food". Free delivery keeps the user's number and the cart total the same. The fee is one setting (`DELIVERY_FEE`).
- **Hand-written LLM client.** Any OpenAI-compatible provider works by changing three settings. The trade-off is more code to own than an SDK.
- **Injection filter is pattern-based.** It catches the dataset's injections and common phrasings but can be evaded by new wording. That is acceptable because no description can make anything happen: ordering rules are in code.
- **Free hosting.** Render's free plan sleeps after 15 minutes idle, so the first request after a pause can take about a minute.

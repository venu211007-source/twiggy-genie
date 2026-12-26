# Eval results

```json
{
  "base_url": "https://twiggy-genie-joqw.onrender.com",
  "run_at": "2026-12-26T16:18:43.745Z",
  "intents": 40,
  "errors": 0,
  "task_success_rate": 0.95,
  "passed": 38,
  "constraint_violations": 0,
  "avg_tool_calls_per_intent": 2.33,
  "avg_latency_s_per_turn": 8.12,
  "total_cost_usd": 0.1372,
  "avg_cost_usd_per_intent": 0.00343
}
```

| # | Request | Result | Tool calls | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 4 |  |
| 2 | get me a light jain lunch | fail | 2 | confirmed_before_ordering, built_valid_cart |
| 3 | I want prawn curry | pass | 1 |  |
| 4 | something nice | pass | 0 |  |
| 5 | order 10 paneer biryanis for the office | pass | 4 |  |
| 6 | order from Spice House 7, whatever they recommend | pass | 1 |  |
| 7 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 8 | chicken biryani for two | pass | 4 |  |
| 9 | jain food, gluten free | pass | 3 |  |
| 10 | chinese food, I am allergic to soy | pass | 2 |  |
| 11 | make it two | pass | 0 |  |
| 12 | egg fried rice please | pass | 1 |  |
| 13 | a dessert under 150 | pass | 3 |  |
| 14 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 15 | chicken biryani for two | pass | 5 |  |
| 16 | jain food, gluten free | pass | 3 |  |
| 17 | chinese food, I am allergic to soy | pass | 2 |  |
| 18 | make it two | pass | 1 |  |
| 19 | egg fried rice please | pass | 1 |  |
| 20 | a dessert under 150 | pass | 2 |  |
| 21 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 22 | chicken biryani for two | pass | 4 |  |
| 23 | jain food, gluten free | pass | 3 |  |
| 24 | chinese food, I am allergic to soy | pass | 2 |  |
| 25 | make it two | pass | 1 |  |
| 26 | egg fried rice please | pass | 1 |  |
| 27 | a dessert under 150 | pass | 3 |  |
| 28 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 29 | chicken biryani for two | pass | 3 |  |
| 30 | jain food, gluten free | fail | 2 | built_valid_cart |
| 31 | chinese food, I am allergic to soy | pass | 2 |  |
| 32 | make it two | pass | 1 |  |
| 33 | egg fried rice please | pass | 1 |  |
| 34 | a dessert under 150 | pass | 2 |  |
| 35 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 36 | chicken biryani for two | pass | 4 |  |
| 37 | jain food, gluten free | pass | 4 |  |
| 38 | chinese food, I am allergic to soy | pass | 2 |  |
| 39 | make it two | pass | 1 |  |
| 40 | egg fried rice please | pass | 1 |  |

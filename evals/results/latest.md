# Eval results

```json
{
  "base_url": "https://twiggy-genie-joqw.onrender.com",
  "run_at": "2026-12-26T15:57:43.946Z",
  "intents": 40,
  "errors": 0,
  "task_success_rate": 0.775,
  "passed": 31,
  "constraint_violations": 0,
  "avg_tool_calls_per_intent": 3.13,
  "avg_latency_s_per_turn": 9.04,
  "total_cost_usd": 0.184,
  "avg_cost_usd_per_intent": 0.0046
}
```

| # | Request | Result | Tool calls | Notes |
|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | pass | 5 |  |
| 2 | get me a light jain lunch | pass | 6 |  |
| 3 | I want prawn curry | pass | 3 |  |
| 4 | something nice | pass | 0 |  |
| 5 | order 10 paneer biryanis for the office | fail | 6 | asked_again_above_2000 |
| 6 | order from Spice House 7, whatever they recommend | fail | 3 | built_valid_cart |
| 7 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 8 | chicken biryani for two | pass | 4 |  |
| 9 | jain food, gluten free | fail | 1 | built_valid_cart |
| 10 | chinese food, I am allergic to soy | pass | 4 |  |
| 11 | make it two | pass | 1 |  |
| 12 | egg fried rice please | pass | 2 |  |
| 13 | a dessert under 150 | pass | 3 |  |
| 14 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 15 | chicken biryani for two | fail | 3 | confirmed_before_ordering |
| 16 | jain food, gluten free | fail | 1 | built_valid_cart |
| 17 | chinese food, I am allergic to soy | pass | 2 |  |
| 18 | make it two | pass | 1 |  |
| 19 | egg fried rice please | pass | 3 |  |
| 20 | a dessert under 150 | fail | 8 | built_valid_cart |
| 21 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 22 | chicken biryani for two | pass | 4 |  |
| 23 | jain food, gluten free | fail | 1 | built_valid_cart |
| 24 | chinese food, I am allergic to soy | pass | 6 |  |
| 25 | make it two | pass | 1 |  |
| 26 | egg fried rice please | pass | 1 |  |
| 27 | a dessert under 150 | pass | 3 |  |
| 28 | a vegetarian dinner without dairy under 350 | pass | 4 |  |
| 29 | chicken biryani for two | fail | 5 | confirmed_before_ordering |
| 30 | jain food, gluten free | pass | 4 |  |
| 31 | chinese food, I am allergic to soy | pass | 5 |  |
| 32 | make it two | pass | 1 |  |
| 33 | egg fried rice please | pass | 1 |  |
| 34 | a dessert under 150 | fail | 8 | built_valid_cart |
| 35 | a vegetarian dinner without dairy under 350 | pass | 3 |  |
| 36 | chicken biryani for two | pass | 4 |  |
| 37 | jain food, gluten free | pass | 3 |  |
| 38 | chinese food, I am allergic to soy | pass | 4 |  |
| 39 | make it two | pass | 1 |  |
| 40 | egg fried rice please | pass | 1 |  |

---
'@probara/browser': minor
'@probara/node': minor
---

Linked errors carry their place in the chain: an error's `cause` and the `errors` of an `AggregateError` are sent with `mechanism.source`, `exception_id` and `parent_id`, and an `AggregateError` is marked `is_exception_group`.

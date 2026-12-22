---
"@semantask/web": patch
---

Stop retrying a page's data request that the server refused with a 4xx.

React Query was set to retry every failed query once, so a 401, 403 or 404
went out twice, logged a second error and showed its error state a second
later. A query is now retried once only after a network error, a 5xx or a
429.

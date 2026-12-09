# Recipes

Recipes are small modules built on the public API of `@thinkly/tabula-js` 0.7. They
are not part of the package: copy one into your app and adapt it. Each is written for
a consumer that uses it. Each is tested in lanes 1 and 2, and the leader connection
also in lane 3 (see [docs/CONTRACT-v2.md](../CONTRACT-v2.md) for the lanes).

| Recipe | Source | Use it when |
|---|---|---|
| [One server connection through the leader](./leader-connection.md) | [leader-connection.ts](./leader-connection.ts) | every tab opens the same server stream today |
| [Deploy version skew](./version-skew.md) | [version-skew.ts](./version-skew.ts) | one tab notices a new deploy and the others should too |
| [Logout everywhere](./logout-everywhere.md) | [logout-everywhere.ts](./logout-everywhere.ts) | logging out in one tab should end the session in all of them |

Every recipe's channel message names are prefixed (`feed:`, `app:`, `session:`).
Include the recipe's message type in your app's message map:

    type Messages = AppMessages & FeedMessages & SkewMessages & LogoutMessages
    const tabs = createTabula<Messages>({ namespace: 'my-app', freeze: 'release-leader' })

Lane 1 tests for all three are in [recipes.test.ts](./recipes.test.ts).

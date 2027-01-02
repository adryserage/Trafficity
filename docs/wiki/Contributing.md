[Version française](fr-Contribuer)

<!-- Suggest an idea, report a wrong result, share a local count or fix the code of Trafficity: where to start and how a change is accepted. -->

# Contributing

You can help with an idea, a result that looks wrong, a local count or a code fix.

## 1. Start with a discussion

An idea, a question or a surprising result is first discussed in the project's [Discussions](https://github.com/adryserage/Trafficity/discussions). Choose the matching category ([Ideas](https://github.com/adryserage/Trafficity/discussions/categories/ideas), [Q&A](https://github.com/adryserage/Trafficity/discussions/categories/q-a) for questions, [Show and tell](https://github.com/adryserage/Trafficity/discussions/categories/show-and-tell) to present a study) and describe:

- the sector (city, streets) and what you tried;
- what you expected and what Trafficity gave;
- for an idea, the problem it solves and for whom.

The discussion checks that the idea fits the project before someone spends time on it.

## 2. Open an issue

Once an idea is accepted in the discussion, or for a clear bug, open an [issue](https://github.com/adryserage/Trafficity/issues/new/choose) with the matching template:

- Bug: what happens, the steps to reproduce it, the version or demo used.
- Idea: the need and the proposed solution, with the link to the discussion.
- Local data: counts, signal plans, Origin-Destination survey or municipal rules. Say where the data comes from and under which licence it is published.

## 3. Propose a PR

Once the issue is open, you can propose the change yourself:

1. Fork the repository and work on a branch.
2. Before sending, run the checks (`npm run verifier`).
3. Open a PR against `main` that cites the issue.
4. Sign the contributor agreement once: a bot asks for it on your first PR.

A small fix (typo, broken link, obvious one-line error) can come directly as a PR, without a discussion or an issue.

Details (model rules, PR path, contributor agreement, licence) are in [`CONTRIBUTING.md`](https://github.com/adryserage/Trafficity/blob/main/CONTRIBUTING.md). Participation follows the [code of conduct](https://github.com/adryserage/Trafficity/blob/main/CODE_OF_CONDUCT.md).

## Improve this guide

The pages of this guide are files of the source code, in the `docs/wiki/` folder. Each page is in English, with a French twin whose name starts with `fr-`. To fix a page, propose a PR that changes the page's file, and its twin if the change applies to both. Once the PR is merged, the [website](https://adryserage.github.io/Trafficity/en/guide/) and the [GitHub wiki](https://github.com/adryserage/Trafficity/wiki) update on their own. An edit made in the wiki itself is replaced by the content of `docs/wiki/`.

## Improve OpenStreetMap

Trafficity reads streets from OpenStreetMap. A speed limit, a number of lanes, a one-way street or a bike path fixed in [OpenStreetMap](https://www.openstreetmap.org) improves the results of every user, from the next import of the sector.

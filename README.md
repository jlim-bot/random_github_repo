# Repo Walk

A static site that browses a random, endless stream of public GitHub repositories. Filter by a minimum star count and keep scrolling; new repositories are sampled in the browser from GitHub's public search API. There is no backend and no token.

The live site is [https://jlim-bot.github.io/random_github_repo/](https://jlim-bot.github.io/random_github_repo/). GitHub Pages serves the repository root from `main`, so a push to `main` publishes the site on its own.

## Local preview

```bash
python3 -m http.server 8765
```

Open http://127.0.0.1:8765/. Module scripts need a local server; opening the file directly will not load the app.

```bash
npm test
```

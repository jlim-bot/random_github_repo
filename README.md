# Repo Walk

A static site that browses a random, endless stream of public GitHub repositories. Filter by a minimum star count and keep scrolling; new repositories are sampled in the browser from GitHub's public search API. There is no backend and no token.

The live site is intended to be [https://jlim-bot.github.io/random_github_repo/](https://jlim-bot.github.io/random_github_repo/). Deployment is the GitHub Actions workflow on `main`, which publishes the static files with GitHub Pages.

## Local preview

```bash
python3 -m http.server 8765
```

Open http://127.0.0.1:8765/. Module scripts need a local server; opening the file directly will not load the app.

```bash
npm test
```

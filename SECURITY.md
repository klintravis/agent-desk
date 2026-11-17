# Security policy

## Reporting a vulnerability

Report it privately through GitHub private vulnerability reporting: open the repository's **Security**
tab and choose **Report a vulnerability**. Please do not open a public issue or pull request for it.

Include:

- the version (or commit), your OS and your Node version;
- what you did, what you expected and what happened;
- the smallest steps or files that reproduce it, and what an attacker gains.

What to expect: the maintainer reads the report and replies on the report itself. This is a small
project, so no response time is promised.

## Supported versions

Only the latest release gets fixes.

## Known limit: agents and branch protection

Agents run under your own `gh` login and git credentials. If that login is an admin of the repo,
branch protection does not bind your agents: they can merge with `gh pr merge --admin`, push
straight to a branch protected on the server, or change the rule. This is a known, accepted limit.
The remedy is to have agents push with a credential that has no admin rights on the repo. See
[Merge control](docs/security.md#merge-control).

## More

How the kit resists misuse, what leaves your machine and what is still open is in
[docs/security.md](docs/security.md).
